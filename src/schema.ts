/**
 * D1 表结构。与 migrations/0001_init.sql 保持一致；
 * Worker 首次处理请求时也会幂等执行，保证零手动迁移即可运行。
 */
export const SCHEMA: string[] = [
	`CREATE TABLE IF NOT EXISTS accounts (
		id TEXT PRIMARY KEY,
		email TEXT,
		display_name TEXT,
		mount_name TEXT UNIQUE NOT NULL,
		root_type TEXT NOT NULL DEFAULT 'mydrive',
		root_folder_id TEXT NOT NULL,
		drive_id TEXT,
		refresh_token_enc TEXT NOT NULL,
		status TEXT NOT NULL DEFAULT 'active',
		last_error TEXT,
		change_token TEXT,
		index_token TEXT,
		indexed_at INTEGER,
		quota_total INTEGER,
		quota_used INTEGER,
		last_sync_at INTEGER,
		created_at INTEGER NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS files (
		account_id TEXT NOT NULL,
		id TEXT NOT NULL,
		parent_id TEXT,
		name TEXT NOT NULL,
		mime TEXT NOT NULL,
		size INTEGER NOT NULL DEFAULT 0,
		modified TEXT,
		md5 TEXT,
		updated_at INTEGER NOT NULL,
		PRIMARY KEY (account_id, id)
	)`,
	`CREATE INDEX IF NOT EXISTS idx_files_parent ON files (account_id, parent_id, name)`,
	`CREATE INDEX IF NOT EXISTS idx_files_name ON files (name)`,
	`CREATE TABLE IF NOT EXISTS folder_cache (
		account_id TEXT NOT NULL,
		folder_id TEXT NOT NULL,
		listed_at INTEGER NOT NULL,
		PRIMARY KEY (account_id, folder_id)
	)`,
	`CREATE TABLE IF NOT EXISTS credentials (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		key_id TEXT UNIQUE NOT NULL,
		secret_hash TEXT NOT NULL,
		secret_hint TEXT,
		protocols TEXT NOT NULL,
		root_path TEXT NOT NULL DEFAULT '/',
		scopes TEXT NOT NULL,
		expires_at INTEGER,
		ip_allowlist TEXT,
		daily_limit INTEGER NOT NULL DEFAULT 0,
		revoked INTEGER NOT NULL DEFAULT 0,
		note TEXT,
		created_at INTEGER NOT NULL,
		last_used_at INTEGER,
		last_used_ip TEXT,
		request_count INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE IF NOT EXISTS audit_logs (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		ts INTEGER NOT NULL,
		actor TEXT NOT NULL,
		action TEXT NOT NULL,
		target TEXT,
		ip TEXT,
		detail TEXT
	)`,
	`CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs (ts)`,
	`CREATE TABLE IF NOT EXISTS shares (
		id TEXT PRIMARY KEY,
		path TEXT NOT NULL,
		name TEXT NOT NULL,
		size INTEGER NOT NULL DEFAULT 0,
		mime TEXT NOT NULL DEFAULT 'application/octet-stream',
		password_hash TEXT,
		max_downloads INTEGER NOT NULL DEFAULT 0,
		downloads INTEGER NOT NULL DEFAULT 0,
		expires_at INTEGER,
		created_at INTEGER NOT NULL
	)`,
];

let ready: Promise<void> | null = null;

export function ensureSchema(db: D1Database): Promise<void> {
	if (!ready) {
		ready = db
			.batch(SCHEMA.map((s) => db.prepare(s)))
			.then(() => undefined)
			.catch((e) => {
				ready = null;
				throw e;
			});
	}
	return ready;
}
