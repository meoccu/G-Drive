import { errMsg, log } from "./lib/util";
import { coordinator, rowFromDrive, VFS, type Account } from "./vfs";

export function audit(
	env: Env,
	ctx: { waitUntil(promise: Promise<unknown>): void },
	actor: string,
	action: string,
	target?: string | null,
	ip?: string | null,
	detail?: unknown,
) {
	ctx.waitUntil(
		env.DB.prepare("INSERT INTO audit_logs (ts, actor, action, target, ip, detail) VALUES (?, ?, ?, ?, ?, ?)")
			.bind(
				Date.now(),
				actor,
				action,
				target ?? null,
				ip ?? null,
				detail === undefined ? null : typeof detail === "string" ? detail : JSON.stringify(detail),
			)
			.run()
			.catch(() => undefined),
	);
}

/**
 * 单个存储源的后台同步：
 * 1. 刷新容量信息
 * 2. 首次挂载时分页建立全量索引（断点续跑，每次最多 maxPages 页）
 * 3. 基于 Changes API 拉取增量变更
 */
export async function syncAccount(env: Env, account: Account, maxPages = 5): Promise<{ indexed: number; changes: number }> {
	const vfs = new VFS(env);
	const drive = vfs.drive(account);
	const db = env.DB;
	let indexed = 0;
	let changes = 0;

	if (!account.drive_id) {
		try {
			const ab = await drive.about();
			await db
				.prepare("UPDATE accounts SET quota_total = ?, quota_used = ? WHERE id = ?")
				.bind(
					ab.storageQuota?.limit ? Number(ab.storageQuota.limit) : null,
					ab.storageQuota?.usage ? Number(ab.storageQuota.usage) : null,
					account.id,
				)
				.run();
		} catch (e) {
			log("warn", "quota_refresh_failed", { account: account.mount_name, error: errMsg(e) });
		}
	}

	// 先记录变更起点，确保建索引期间的改动不会遗漏
	let token = account.change_token;
	if (!token) {
		token = await drive.startPageToken();
		await db.prepare("UPDATE accounts SET change_token = ? WHERE id = ?").bind(token, account.id).run();
	}

	if (!account.indexed_at) {
		let pageToken = account.index_token;
		for (let i = 0; i < maxPages; i++) {
			const r = await drive.listQuery("trashed=false", pageToken);
			await vfs.upsert(r.files.map((f) => rowFromDrive(account.id, f)));
			indexed += r.files.length;
			pageToken = r.nextPageToken ?? null;
			if (!pageToken) break;
		}
		await db
			.prepare("UPDATE accounts SET index_token = ?, indexed_at = ? WHERE id = ?")
			.bind(pageToken, pageToken ? null : Date.now(), account.id)
			.run();
	}

	for (let i = 0; i < maxPages * 2; i++) {
		const r = await drive.changes(token);
		const stmts: D1PreparedStatement[] = [];
		for (const ch of r.changes) {
			if (ch.removed || !ch.file || ch.file.trashed) {
				stmts.push(db.prepare("DELETE FROM files WHERE account_id = ? AND id = ?").bind(account.id, ch.fileId));
				stmts.push(db.prepare("DELETE FROM folder_cache WHERE account_id = ? AND folder_id = ?").bind(account.id, ch.fileId));
			} else {
				stmts.push(...vfs.upsertStmts([rowFromDrive(account.id, ch.file)]));
				// 父目录列表发生变化，令其缓存失效
				for (const p of ch.file.parents ?? []) {
					stmts.push(db.prepare("DELETE FROM folder_cache WHERE account_id = ? AND folder_id = ?").bind(account.id, p));
				}
			}
		}
		await vfs.batch(stmts);
		changes += r.changes.length;
		token = r.nextPageToken ?? r.newStartPageToken ?? token;
		await db.prepare("UPDATE accounts SET change_token = ? WHERE id = ?").bind(token, account.id).run();
		if (!r.nextPageToken) break;
	}

	await db.prepare("UPDATE accounts SET last_sync_at = ? WHERE id = ?").bind(Date.now(), account.id).run();
	return { indexed, changes };
}

export async function runScheduled(env: Env): Promise<void> {
	const { results } = await env.DB.prepare("SELECT * FROM accounts WHERE status = 'active'").all<Account>();
	for (const a of results) {
		try {
			const r = await syncAccount(env, a);
			log("info", "sync_done", { account: a.mount_name, ...r });
		} catch (e) {
			log("error", "sync_failed", { account: a.mount_name, error: errMsg(e) });
			await env.DB.prepare("UPDATE accounts SET last_error = ? WHERE id = ?").bind(`同步失败：${errMsg(e)}`, a.id).run();
		}
	}
}

export const uploadedToday = (env: Env, accountId: string) => coordinator(env, `acct:${accountId}`).peek("upload");
