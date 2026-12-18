import { Hono, type Context } from "hono";
import { actorOf, requireScope, type AppEnv, type Principal } from "../auth";
import { HttpError, baseName, chroot, clientIp, isWithin, joinPath, parentOf, signToken, unchroot } from "../lib/util";
import { FsOps } from "../ops";
import { audit } from "../sync";
import type { Entry } from "../vfs";

export const presignSecret = (env: Env) => `${env.MASTER_KEY}:presign`;

export interface PresignPayload {
	c: string; // "admin" 或凭证 ID
	p: string; // 完整虚拟路径
	m: "GET" | "PUT";
	exp?: number; // 省略表示永久有效
}

const MAX_EXPIRES = 10 * 365 * 86400; // 最长 10 年；0 表示永久

export async function createPresignedUrl(
	env: Env,
	origin: string,
	p: Principal,
	fullPath: string,
	method: "GET" | "PUT",
	expiresIn?: number | null,
) {
	const raw = expiresIn === undefined || expiresIn === null ? 3600 : Number(expiresIn);
	const permanent = raw === 0;
	const exp = permanent ? undefined : Math.floor(Date.now() / 1000) + Math.max(60, Math.min(raw || 3600, MAX_EXPIRES));
	const payload: PresignPayload = { c: p.kind === "admin" ? "admin" : p.id, p: fullPath, m: method, ...(exp ? { exp } : {}) };
	const token = await signToken(presignSecret(env), payload);
	return {
		url: `${origin}/p/${token}/${encodeURIComponent(baseName(fullPath))}`,
		method,
		expiresAt: exp ? exp * 1000 : null,
		permanent,
	};
}

async function body<T>(c: Context<AppEnv>): Promise<Partial<T>> {
	return ((await c.req.json().catch(() => ({}))) ?? {}) as Partial<T>;
}

function need(v: string | undefined | null, name: string): string {
	if (!v) throw new HttpError(400, `缺少参数 ${name}`);
	return v;
}

/** 文件系统路由：管理端（/api/admin/fs）与开放接口（/api/v1/fs）共用，权限与沙箱由 principal 决定 */
export function fsRouter() {
	const r = new Hono<AppEnv>();
	const P = (c: Context<AppEnv>) => c.get("principal");
	const ops = (c: Context<AppEnv>) => new FsOps(c.env);
	const full = (c: Context<AppEnv>, p: string | undefined | null) => chroot(P(c).root, p ?? "/");
	const rel = (c: Context<AppEnv>, e: Entry) => ({ ...e, path: unchroot(P(c).root, e.path) });
	const log = (c: Context<AppEnv>, action: string, target: string, detail?: unknown) =>
		audit(c.env, c.executionCtx, actorOf(P(c)), action, target, clientIp(c.req.raw), detail);

	r.get("/list", async (c) => {
		requireScope(P(c), "read");
		const path = full(c, c.req.query("path"));
		const items = await ops(c).list(path, c.req.query("refresh") === "1", c.executionCtx);
		return c.json({ path: unchroot(P(c).root, path), items: items.map((e) => rel(c, e)) });
	});

	r.get("/stat", async (c) => {
		requireScope(P(c), "read");
		return c.json(rel(c, await ops(c).stat(full(c, c.req.query("path")))));
	});

	r.get("/download", async (c) => {
		requireScope(P(c), "read");
		return ops(c).download(full(c, need(c.req.query("path"), "path")), c.req.raw, {
			inline: c.req.query("inline") === "1",
			head: c.req.method === "HEAD",
		});
	});

	r.get("/thumb", async (c) => {
		requireScope(P(c), "read");
		return ops(c).thumbnail(full(c, need(c.req.query("path"), "path")), Number(c.req.query("size") ?? 400) || 400);
	});

	r.get("/search", async (c) => {
		requireScope(P(c), "read");
		const q = need(c.req.query("q")?.trim(), "q");
		const root = P(c).root;
		const items = (await ops(c).vfs.search(q, 300)).filter((e) => isWithin(root, e.path)).slice(0, 100);
		return c.json({ q, items: items.map((e) => rel(c, e)) });
	});

	r.put("/upload", async (c) => {
		requireScope(P(c), "write");
		const path = full(c, need(c.req.query("path"), "path"));
		const lenH = c.req.header("X-Expected-Entity-Length") ?? c.req.header("Content-Length");
		const length = lenH !== undefined && lenH !== "" && !Number.isNaN(Number(lenH)) ? Number(lenH) : null;
		const res = await ops(c).uploadStream(path, c.req.raw.body, length, c.req.header("Content-Type") ?? null, c.req.query("overwrite") !== "0");
		log(c, "upload", path, { size: res.entry.size });
		return c.json(rel(c, res.entry), res.created ? 201 : 200);
	});

	r.post("/upload-session", async (c) => {
		requireScope(P(c), "write");
		const b = await body<{ path: string; size: number; mimeType: string; overwrite: boolean; origin: string }>(c);
		const path = full(c, need(b.path, "path"));
		const origin = b.origin ?? c.req.header("Origin") ?? null;
		const s = await ops(c).createSession(path, typeof b.size === "number" ? b.size : null, b.mimeType ?? null, origin, b.overwrite !== false);
		return c.json({
			uploadUrl: s.uploadUrl,
			path: unchroot(P(c).root, path),
			replacing: s.replacing,
			next: "将文件内容 PUT 到 uploadUrl（支持 Content-Range 分片，分片需为 256KB 整数倍），完成后以返回的 id 调用 upload-complete",
		});
	});

	r.post("/upload-complete", async (c) => {
		requireScope(P(c), "write");
		const b = await body<{ path: string; fileId: string }>(c);
		const path = full(c, need(b.path, "path"));
		const entry = await ops(c).completeUpload(path, need(b.fileId, "fileId"));
		log(c, "upload", path, { size: entry.size, direct: true });
		return c.json(rel(c, entry));
	});

	r.post("/mkdir", async (c) => {
		requireScope(P(c), "write");
		const b = await body<{ path: string; recursive: boolean }>(c);
		const path = full(c, need(b.path, "path"));
		const res = await ops(c).mkdir(path, !!b.recursive);
		if (res.created) log(c, "mkdir", path);
		return c.json(rel(c, res.entry), res.created ? 201 : 200);
	});

	r.post("/move", async (c) => {
		requireScope(P(c), "write");
		const b = await body<{ from: string; to: string; overwrite: boolean }>(c);
		const from = full(c, need(b.from, "from"));
		const to = full(c, need(b.to, "to"));
		const res = await ops(c).move(from, to, !!b.overwrite);
		log(c, "move", from, { to });
		return c.json(rel(c, res.entry));
	});

	r.post("/rename", async (c) => {
		requireScope(P(c), "write");
		const b = await body<{ path: string; name: string }>(c);
		const name = need(b.name?.trim(), "name");
		if (/[/\\]/.test(name)) throw new HttpError(400, "文件名不能包含斜杠");
		const from = full(c, need(b.path, "path"));
		const to = joinPath(parentOf(from), name);
		const res = await ops(c).move(from, to, false);
		log(c, "rename", from, { to });
		return c.json(rel(c, res.entry));
	});

	r.post("/copy", async (c) => {
		requireScope(P(c), "write");
		const b = await body<{ from: string; to: string; overwrite: boolean }>(c);
		const from = full(c, need(b.from, "from"));
		const to = full(c, need(b.to, "to"));
		const res = await ops(c).copy(from, to, !!b.overwrite);
		log(c, "copy", from, { to });
		return c.json(rel(c, res.entry), 201);
	});

	r.delete("/delete", async (c) => {
		requireScope(P(c), "delete");
		const path = full(c, need(c.req.query("path"), "path"));
		await ops(c).remove(path);
		log(c, "delete", path);
		return c.json({ ok: true });
	});

	r.post("/presign", async (c) => {
		const b = await body<{ path: string; method: "GET" | "PUT"; expiresIn: number | null }>(c);
		const method = b.method === "PUT" ? "PUT" : "GET";
		requireScope(P(c), "share");
		if (method === "PUT") requireScope(P(c), "write");
		const path = full(c, need(b.path, "path"));
		if (method === "GET") await ops(c).stat(path);
		else await ops(c).target(path);
		const res = await createPresignedUrl(
			c.env,
			new URL(c.req.url).origin,
			P(c),
			path,
			method,
			b.expiresIn === undefined ? 86400 : b.expiresIn,
		);
		log(c, "presign", path, { method, expiresAt: res.expiresAt, permanent: res.permanent });
		return c.json(res);
	});

	r.post("/batch", async (c) => {
		const b = await body<{
			action: "delete" | "move" | "copy" | "presign";
			paths: string[];
			targetDir?: string;
			overwrite?: boolean;
			expiresIn?: number;
		}>(c);
		const action = b.action;
		if (!action || !["delete", "move", "copy", "presign"].includes(action)) {
			throw new HttpError(400, "不支持的批量操作类型");
		}
		const rawPaths = Array.isArray(b.paths) ? b.paths.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
		if (!rawPaths.length) throw new HttpError(400, "请至少选择一项");
		if (rawPaths.length > 100) throw new HttpError(400, "单次批量操作最多支持 100 项");

		if (action === "delete") requireScope(P(c), "delete");
		else if (action === "presign") requireScope(P(c), "share");
		else requireScope(P(c), "write");

		const targetDir = action === "move" || action === "copy" ? full(c, need(b.targetDir, "targetDir")) : "";
		const origin = new URL(c.req.url).origin;
		const fsOps = ops(c);

		const results: { path: string; ok: boolean; error?: string; url?: string; expiresAt?: number | null }[] = [];
		const CONCURRENCY = 4;
		for (let i = 0; i < rawPaths.length; i += CONCURRENCY) {
			const slice = rawPaths.slice(i, i + CONCURRENCY);
			const batchRes = await Promise.all(
				slice.map(async (raw) => {
					const src = full(c, raw);
					try {
						if (action === "delete") {
							await fsOps.remove(src);
							return { path: raw, ok: true };
						}
						if (action === "move") {
							await fsOps.move(src, joinPath(targetDir, baseName(src)), !!b.overwrite);
							return { path: raw, ok: true };
						}
						if (action === "copy") {
							await fsOps.copy(src, joinPath(targetDir, baseName(src)), !!b.overwrite);
							return { path: raw, ok: true };
						}
						const st = await fsOps.stat(src);
						if (st.isDir) return { path: raw, ok: false, error: "目录不支持生成直链" };
						const link = await createPresignedUrl(
							c.env,
							origin,
							P(c),
							src,
							"GET",
							b.expiresIn === undefined ? 86400 : b.expiresIn,
						);
						return { path: raw, ok: true, url: link.url, expiresAt: link.expiresAt };
					} catch (e) {
						return { path: raw, ok: false, error: e instanceof Error ? e.message : String(e) };
					}
				}),
			);
			results.push(...batchRes);
		}
		const succeeded = results.filter((x) => x.ok).length;
		log(c, `batch_${action}`, targetDir || `${rawPaths.length} items`, { total: rawPaths.length, succeeded });
		return c.json({ ok: succeeded === results.length, total: results.length, succeeded, failed: results.length - succeeded, results });
	});

	return r;
}
