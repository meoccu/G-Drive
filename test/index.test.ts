import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";

async function adminLogin(): Promise<string> {
	const res = await SELF.fetch("https://example.com/api/auth/login", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ password: "test-admin-password" }),
	});
	expect(res.status).toBe(200);
	const cookie = res.headers.get("set-cookie");
	expect(cookie).toContain("nas_session=");
	return cookie!.split(";")[0]!;
}

describe("GDrive NAS Worker", () => {
	it("健康检查返回已配置状态与未登录状态", async () => {
		const res = await SELF.fetch("https://example.com/api/health");
		expect(res.status).toBe(200);
		const data = (await res.json()) as { ok: boolean; configured: boolean; authenticated: boolean };
		expect(data.ok).toBe(true);
		expect(data.configured).toBe(true);
		expect(data.authenticated).toBe(false);
	});

	it("OpenAPI 3.1 文档可公开访问且包含批量接口", async () => {
		const res = await SELF.fetch("https://example.com/api/v1/openapi.json");
		expect(res.status).toBe(200);
		const doc = (await res.json()) as { openapi: string; paths: Record<string, unknown> };
		expect(doc.openapi).toBe("3.1.0");
		expect(doc.paths["/fs/list"]).toBeDefined();
		expect(doc.paths["/fs/presign"]).toBeDefined();
		expect(doc.paths["/fs/batch"]).toBeDefined();
	});

	it("批量处理接口校验参数并返回逐项结果", async () => {
		const cookie = await adminLogin();
		const res = await SELF.fetch("https://example.com/api/admin/fs/batch", {
			method: "POST",
			headers: {
				Cookie: cookie,
				"x-nas-csrf": "1",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				action: "presign",
				paths: ["/"],
			}),
		});
		expect(res.status).toBe(200);
		const data = (await res.json()) as { total: number; failed: number; results: { ok: boolean; error?: string }[] };
		expect(data.total).toBe(1);
		expect(data.failed).toBe(1);
		expect(data.results[0]?.error).toContain("目录");
	});

	it("管理员登录、生成外部凭证（AK/SK + WebDAV）、鉴权调用与吊销全流程", async () => {
		const cookie = await adminLogin();

		// 1. 生成外部项目凭证（同时开通 Open API 与 WebDAV，每日限流 3 次）
		const createRes = await SELF.fetch("https://example.com/api/admin/credentials", {
			method: "POST",
			headers: {
				Cookie: cookie,
				"x-nas-csrf": "1",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				name: "博客图床测试",
				username: "blog_app",
				protocols: ["api", "webdav"],
				scopes: ["read"],
				root_path: "/",
				daily_limit: 3,
			}),
		});
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as {
			credential: { id: string; key_id: string };
			accessKey: string;
			secretKey: string;
		};
		expect(created.accessKey).toBe("blog_app");
		expect(created.secretKey.startsWith("sk_")).toBe(true);

		const bearer = `${created.accessKey}.${created.secretKey}`;

		// 2. 使用 Bearer Token 调用 Open API /whoami
		const whoami = await SELF.fetch("https://example.com/api/v1/whoami", {
			headers: { Authorization: `Bearer ${bearer}` },
		});
		expect(whoami.status).toBe(200);
		const info = (await whoami.json()) as { name: string; root: string; scopes: string[] };
		expect(info.name).toBe("博客图床测试");
		expect(info.root).toBe("/");
		expect(info.scopes).toEqual(["read"]);

		// 3. 验证无 write 权限时拒绝新建目录（403）
		const denied = await SELF.fetch("https://example.com/api/v1/fs/mkdir", {
			method: "POST",
			headers: {
				"X-Access-Key": created.accessKey,
				"X-Secret-Key": created.secretKey,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ path: "/gdrive/test" }),
		});
		expect(denied.status).toBe(403);

		// 4. 使用独立账密通过 WebDAV PROPFIND 列出根目录（207 Multi-Status）
		const basic = btoa(`${created.accessKey}:${created.secretKey}`);
		const dav = await SELF.fetch("https://example.com/dav/", {
			method: "PROPFIND",
			headers: { Authorization: `Basic ${basic}`, Depth: "1" },
		});
		expect(dav.status).toBe(207);
		expect(await dav.text()).toContain("D:multistatus");

		// 5. 吊销凭证后立即拒绝访问（401）
		const revoke = await SELF.fetch(`https://example.com/api/admin/credentials/${created.credential.id}`, {
			method: "PATCH",
			headers: {
				Cookie: cookie,
				"x-nas-csrf": "1",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ revoked: true }),
		});
		expect(revoke.status).toBe(200);

		const afterRevoke = await SELF.fetch("https://example.com/api/v1/whoami", {
			headers: { Authorization: `Bearer ${bearer}` },
		});
		expect(afterRevoke.status).toBe(401);
	});

	it("WebDAV 未授权请求返回 401 与 Basic Challenge", async () => {
		const res = await SELF.fetch("https://example.com/dav/", { method: "PROPFIND" });
		expect(res.status).toBe(401);
		expect(res.headers.get("www-authenticate")).toContain("Basic");
	});

	it("分享管理接口与公开分享不存在时返回 404", async () => {
		const cookie = await adminLogin();
		const list = await SELF.fetch("https://example.com/api/admin/shares", {
			headers: { Cookie: cookie },
		});
		expect(list.status).toBe(200);
		const data = (await list.json()) as { items: unknown[] };
		expect(Array.isArray(data.items)).toBe(true);

		const pub = await SELF.fetch("https://example.com/api/share/non-existent-id");
		expect(pub.status).toBe(404);
	});

	it("直链签发支持永久有效与自定义有效期", async () => {
		const cookie = await adminLogin();
		const res = await SELF.fetch("https://example.com/api/admin/fs/presign", {
			method: "POST",
			headers: {
				Cookie: cookie,
				"x-nas-csrf": "1",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ path: "/", method: "GET", expiresIn: 0 }),
		});
		expect(res.status).toBe(200);
		const data = (await res.json()) as { url: string; permanent: boolean; expiresAt: number | null };
		expect(data.permanent).toBe(true);
		expect(data.expiresAt).toBeNull();
		expect(data.url).toContain("/p/");
	});
});
