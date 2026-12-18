import { Hono } from "hono";
import { requireCredential, type AppEnv } from "../auth";
import { fsRouter } from "./fs";

/** 外部项目开放接口 /api/v1 */
export const openRoutes = new Hono<AppEnv>();

openRoutes.get("/openapi.json", (c) => {
	const origin = new URL(c.req.url).origin;
	return c.json({
		openapi: "3.1.0",
		info: {
			title: "GDrive NAS Open API",
			version: "1.0.0",
			description:
				"基于 Cloudflare Workers 与纯自研 Google Drive API v3 驱动的云原生 NAS 开放接口。所有路径均相对于凭证绑定的沙箱根目录。",
		},
		servers: [{ url: `${origin}/api/v1` }],
		components: {
			securitySchemes: {
				bearerAuth: { type: "http", scheme: "bearer", description: "格式: Bearer <AccessKey>.<SecretKey>" },
				accessKey: { type: "apiKey", in: "header", name: "X-Access-Key" },
				secretKey: { type: "apiKey", in: "header", name: "X-Secret-Key" },
			},
		},
		security: [{ bearerAuth: [] }, { accessKey: [], secretKey: [] }],
		paths: {
			"/whoami": { get: { summary: "查看当前凭证信息与权限范围" } },
			"/fs/list": { get: { summary: "列出目录内容（query: path, refresh=1）" } },
			"/fs/stat": { get: { summary: "获取文件或目录元信息（query: path）" } },
			"/fs/search": { get: { summary: "在沙箱目录内搜索文件（query: q）" } },
			"/fs/download": { get: { summary: "流式下载文件，支持 HTTP Range（query: path, inline=1）" } },
			"/fs/thumb": { get: { summary: "获取图片/视频缩略图（query: path, size=400）" } },
			"/fs/upload": { put: { summary: "流式上传文件（query: path, overwrite=1，请求体为文件二进制）" } },
			"/fs/upload-session": { post: { summary: "初始化 Google Drive Resumable Upload 直传会话" } },
			"/fs/upload-complete": { post: { summary: "直传完成后登记 D1 元数据索引" } },
			"/fs/mkdir": { post: { summary: "创建目录（body: { path, recursive }）" } },
			"/fs/move": { post: { summary: "移动/重命名（body: { from, to, overwrite }）" } },
			"/fs/rename": { post: { summary: "重命名（body: { path, name }）" } },
			"/fs/copy": { post: { summary: "复制文件或目录（body: { from, to, overwrite }）" } },
			"/fs/delete": { delete: { summary: "删除文件或目录至回收站（query: path）" } },
			"/fs/presign": { post: { summary: "签发有时效的 HMAC 预签名上传/下载直链（body: { path, method, expiresIn }）" } },
			"/fs/batch": { post: { summary: "批量处理（body: { action: delete|move|copy|presign, paths, targetDir?, overwrite?, expiresIn? }）" } },
		},
	});
});

openRoutes.use("*", requireCredential);

openRoutes.get("/whoami", (c) => {
	const p = c.get("principal");
	return c.json({
		id: p.id,
		name: p.name,
		root: p.root,
		scopes: [...p.scopes],
	});
});

openRoutes.route("/fs", fsRouter());
