import { Hono } from "hono";
import { hashSecret, type AppEnv } from "../auth";
import { HttpError, clientIp, safeEqual } from "../lib/util";
import { FsOps } from "../ops";
import { audit } from "../sync";

export interface ShareRow {
	id: string;
	path: string;
	name: string;
	size: number;
	mime: string;
	password_hash: string | null;
	max_downloads: number;
	downloads: number;
	expires_at: number | null;
	created_at: number;
}

/** 公开外链分享路由 /api/share（无需管理员登录，支持提取码、有效期、下载次数限制） */
export const shareRoutes = new Hono<AppEnv>();

async function loadActiveShare(db: D1Database, id: string): Promise<ShareRow> {
	const row = await db.prepare("SELECT * FROM shares WHERE id = ?").bind(id).first<ShareRow>();
	if (!row) throw new HttpError(404, "分享链接不存在或已被撤销");
	if (row.expires_at && row.expires_at < Date.now()) throw new HttpError(410, "该分享链接已过期");
	if (row.max_downloads > 0 && row.downloads >= row.max_downloads) throw new HttpError(410, "该分享链接已达到最大下载次数");
	return row;
}

shareRoutes.get("/:id", async (c) => {
	const row = await loadActiveShare(c.env.DB, c.req.param("id"));
	return c.json({
		id: row.id,
		name: row.name,
		size: row.size,
		mime: row.mime,
		needPassword: !!row.password_hash,
		downloads: row.downloads,
		maxDownloads: row.max_downloads,
		expiresAt: row.expires_at,
		createdAt: row.created_at,
	});
});

shareRoutes.get("/:id/download", async (c) => {
	const row = await loadActiveShare(c.env.DB, c.req.param("id"));
	if (row.password_hash) {
		const pwd = c.req.query("pwd") ?? c.req.header("X-Share-Password") ?? "";
		if (!pwd || !safeEqual(await hashSecret(c.env, pwd), row.password_hash)) {
			throw new HttpError(403, "提取码错误");
		}
	}
	const inline = c.req.query("inline") === "1";
	const res = await new FsOps(c.env).download(row.path, c.req.raw, { inline });
	if (!inline && res.ok) {
		c.executionCtx.waitUntil(
			c.env.DB.prepare("UPDATE shares SET downloads = downloads + 1 WHERE id = ?")
				.bind(row.id)
				.run()
				.catch(() => undefined),
		);
		audit(c.env, c.executionCtx, `share:${row.id}`, "share_download", row.path, clientIp(c.req.raw));
	}
	return res;
});
