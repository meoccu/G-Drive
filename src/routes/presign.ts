import { Hono } from "hono";
import { checkCredential, type AppEnv, type CredentialRow } from "../auth";
import { HttpError, clientIp, verifyToken } from "../lib/util";
import { FsOps } from "../ops";
import { audit } from "../sync";
import { presignSecret, type PresignPayload } from "./fs";

/** 预签名直链路由 /p/:token/*（支持图床直链嵌入、边缘缓存与自定义有效期/永久有效） */
export const presignRoutes = new Hono<AppEnv>();

const MAX_EDGE_CACHE_BYTES = 20 * 1024 * 1024; // <= 20MB 的图片/静态资源自动写入 Cloudflare 边缘缓存

presignRoutes.all("/:token/*", async (c) => {
	const payload = await verifyToken<PresignPayload>(presignSecret(c.env), c.req.param("token"));
	if (!payload) throw new HttpError(403, "预签名链接无效或已过期");

	const method = c.req.method.toUpperCase();
	const effective = method === "HEAD" ? "GET" : method;
	if (effective !== payload.m) throw new HttpError(405, `该链接仅允许 ${payload.m} 请求`);

	// 若由外部凭证签发，实时检查该凭证是否已被吊销或过期
	if (payload.c !== "admin") {
		const row = await c.env.DB.prepare("SELECT * FROM credentials WHERE id = ?").bind(payload.c).first<CredentialRow>();
		if (!row) throw new HttpError(403, "签发该链接的凭证已不存在");
		await checkCredential(row, c.req.raw, c.env, c.executionCtx);
	}

	const ops = new FsOps(c.env);
	if (effective === "GET") {
		const forceDownload = c.req.query("download") === "1";
		const hasRange = !!c.req.header("Range");
		const cacheable = method === "GET" && !forceDownload && !hasRange;
		const edgeCache = (caches as unknown as { default: Cache }).default;
		const cacheKey = new Request(new URL(c.req.url).origin + new URL(c.req.url).pathname);

		// 命中 Cloudflare 边缘缓存直接返回（~15ms，零 Google API 调用）
		if (cacheable) {
			const hit = await edgeCache.match(cacheKey);
			if (hit) {
				const res = new Response(hit.body, hit);
				res.headers.set("X-NAS-Cache", "HIT");
				return res;
			}
		}

		// 默认 inline 渲染，支持直接作为网站 <img> / <video> / <audio> URL 使用；传 ?download=1 时强制下载
		const res = await ops.download(payload.p, c.req.raw, {
			inline: !forceDownload,
			head: method === "HEAD",
		});

		const headers = new Headers(res.headers);
		// 允许任意网站通过 <img> / <video> / fetch 跨域加载
		headers.set("Cross-Origin-Resource-Policy", "cross-origin");
		headers.set("Access-Control-Allow-Origin", "*");

		const contentLen = Number(headers.get("Content-Length") ?? 0);
		const remainingSec = payload.exp ? Math.max(0, payload.exp - Math.floor(Date.now() / 1000)) : 86400;
		const ttl = Math.min(remainingSec, 86400);

		if (cacheable && res.status === 200 && ttl >= 60 && contentLen > 0 && contentLen <= MAX_EDGE_CACHE_BYTES) {
			headers.set("Cache-Control", `public, max-age=${Math.min(ttl, 3600)}, s-maxage=${ttl}`);
			headers.set("X-NAS-Cache", "MISS");
			const [bodyForClient, bodyForCache] = res.body ? res.body.tee() : [null, null];
			if (bodyForCache) {
				c.executionCtx.waitUntil(
					edgeCache.put(cacheKey, new Response(bodyForCache, { status: 200, headers })).catch(() => undefined),
				);
			}
			return new Response(bodyForClient, { status: 200, headers });
		}

		headers.set("X-NAS-Cache", "BYPASS");
		return new Response(res.body, { status: res.status, headers });
	}

	const lenH = c.req.header("Content-Length");
	const length = lenH !== undefined && lenH !== "" && !Number.isNaN(Number(lenH)) ? Number(lenH) : null;
	const res = await ops.uploadStream(payload.p, c.req.raw.body, length, c.req.header("Content-Type") ?? null, true);
	audit(c.env, c.executionCtx, `presign:${payload.c}`, "upload", payload.p, clientIp(c.req.raw), { size: res.entry.size });
	return c.json(res.entry, res.created ? 201 : 200);
});
