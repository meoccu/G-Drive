/**
 * 虚拟文件系统：将多个 Google Drive 存储源挂载为统一目录树
 *   /                    -> 虚拟根，列出所有挂载点
 *   /<mount>/a/b.txt     -> 对应存储源根目录下的 a/b.txt
 * 目录元数据缓存在 D1，短 TTL + Changes API 增量同步保证新鲜度。
 */
import type { Coordinator } from "./coordinator";
import { DriveClient, FOLDER_MIME, type DriveFile } from "./drive";
import { HttpError, joinPath, splitPath } from "./lib/util";

export interface Account {
	id: string;
	email: string | null;
	display_name: string | null;
	mount_name: string;
	root_type: string;
	root_folder_id: string;
	drive_id: string | null;
	refresh_token_enc?: string;
	status: string;
	last_error: string | null;
	change_token: string | null;
	index_token: string | null;
	indexed_at: number | null;
	quota_total: number | null;
	quota_used: number | null;
	last_sync_at: number | null;
	created_at: number;
}

export interface FileRow {
	account_id: string;
	id: string;
	parent_id: string | null;
	name: string;
	mime: string;
	size: number;
	modified: string | null;
	md5: string | null;
}

export type Node =
	| { kind: "root"; path: string }
	| { kind: "mount"; path: string; account: Account }
	| { kind: "file"; path: string; account: Account; file: FileRow };

export interface Entry {
	name: string;
	path: string;
	isDir: boolean;
	size: number;
	mimeType: string;
	modified: string | null;
	id: string | null;
	mount: string | null;
}

const FRESH_MS = 120_000;
const STALE_MS = 30 * 60_000; // 30 分钟内采用 SWR：秒返 D1 缓存，后台静默向 Google Drive 刷新

// Worker 实例级账号列表短缓存（减少高频请求对 D1 的重复查询）
let accountsMem: { list: Account[]; exp: number } | null = null;
export function invalidateAccountsCache() {
	accountsMem = null;
}

export const isDirNode = (n: Node) => n.kind !== "file" || n.file.mime === FOLDER_MIME;

export function coordinator(env: Env, name: string) {
	const ns = env.COORDINATOR as unknown as DurableObjectNamespace<Coordinator>;
	return ns.get(ns.idFromName(name));
}

export function driveFor(env: Env, a: Pick<Account, "id" | "drive_id">): DriveClient {
	const stub = coordinator(env, `acct:${a.id}`);
	return new DriveClient((force) => stub.getAccessToken(a.id, force ?? false), a.drive_id);
}

export function rowFromDrive(accountId: string, f: DriveFile, parentId?: string): FileRow {
	return {
		account_id: accountId,
		id: f.id,
		parent_id: parentId ?? f.parents?.[0] ?? null,
		name: f.name,
		mime: f.mimeType,
		size: Number(f.size ?? 0),
		modified: f.modifiedTime ?? null,
		md5: f.md5Checksum ?? null,
	};
}

export function rowEntry(path: string, a: Account, r: FileRow): Entry {
	return {
		name: r.name,
		path,
		isDir: r.mime === FOLDER_MIME,
		size: r.size,
		mimeType: r.mime,
		modified: r.modified,
		id: r.id,
		mount: a.mount_name,
	};
}

export function nodeEntry(n: Node): Entry {
	if (n.kind === "file") return rowEntry(n.path, n.account, n.file);
	return {
		name: n.kind === "mount" ? n.account.mount_name : "/",
		path: n.path,
		isDir: true,
		size: 0,
		mimeType: FOLDER_MIME,
		modified: null,
		id: n.kind === "mount" ? n.account.root_folder_id : null,
		mount: n.kind === "mount" ? n.account.mount_name : null,
	};
}

export class VFS {
	private accts: Promise<Account[]> | null = null;

	constructor(private env: Env) {}

	get db() {
		return this.env.DB;
	}

	accounts(): Promise<Account[]> {
		if (accountsMem && accountsMem.exp > Date.now()) {
			return Promise.resolve(accountsMem.list);
		}
		this.accts ??= this.db
			.prepare("SELECT * FROM accounts WHERE status != 'disabled' ORDER BY mount_name")
			.all<Account>()
			.then((r) => {
				accountsMem = { list: r.results, exp: Date.now() + 15_000 };
				return r.results;
			});
		return this.accts;
	}

	drive(a: Account): DriveClient {
		return driveFor(this.env, a);
	}

	async resolve(path: string): Promise<Node | null> {
		const segs = splitPath(path);
		if (!segs.length) return { kind: "root", path: "/" };
		const account = (await this.accounts()).find((a) => a.mount_name === segs[0]);
		if (!account) return null;
		let node: Node = { kind: "mount", path: `/${segs[0]}`, account };
		let parentId = account.root_folder_id;
		for (let i = 1; i < segs.length; i++) {
			if (!isDirNode(node)) return null;
			const row = await this.child(account, parentId, segs[i]!);
			if (!row) return null;
			node = { kind: "file", path: `/${segs.slice(0, i + 1).join("/")}`, account, file: row };
			parentId = row.id;
		}
		return node;
	}

	folderId(node: Node): string | null {
		if (node.kind === "mount") return node.account.root_folder_id;
		if (node.kind === "file" && node.file.mime === FOLDER_MIME) return node.file.id;
		return null;
	}

	async child(a: Account, parentId: string, name: string): Promise<FileRow | null> {
		const row = await this.db
			.prepare("SELECT * FROM files WHERE account_id = ? AND parent_id = ? AND name = ? LIMIT 1")
			.bind(a.id, parentId, name)
			.first<FileRow>();
		if (row) return row;
		if (await this.isFresh(a, parentId)) return null;
		const f = await this.drive(a).findChild(parentId, name);
		if (!f) return null;
		const r = rowFromDrive(a.id, f, parentId);
		await this.upsert([r]);
		return r;
	}

	async cacheAge(a: Account, folderId: string): Promise<number | null> {
		const r = await this.db
			.prepare("SELECT listed_at FROM folder_cache WHERE account_id = ? AND folder_id = ?")
			.bind(a.id, folderId)
			.first<{ listed_at: number }>();
		return r ? Date.now() - r.listed_at : null;
	}

	async isFresh(a: Account, folderId: string): Promise<boolean> {
		const age = await this.cacheAge(a, folderId);
		return age !== null && age < FRESH_MS;
	}

	private async refreshFolder(a: Account, folderId: string): Promise<FileRow[]> {
		const files = await this.drive(a).listChildren(folderId);
		const rows = files.map((f) => rowFromDrive(a.id, f, folderId));
		await this.batch([
			this.db.prepare("DELETE FROM files WHERE account_id = ? AND parent_id = ?").bind(a.id, folderId),
			...this.upsertStmts(rows),
			this.db
				.prepare("INSERT OR REPLACE INTO folder_cache (account_id, folder_id, listed_at) VALUES (?, ?, ?)")
				.bind(a.id, folderId, Date.now()),
		]);
		return rows.sort((x, y) => x.name.localeCompare(y.name));
	}

	async list(
		a: Account,
		folderId: string,
		force = false,
		ctx?: { waitUntil(p: Promise<unknown>): void },
	): Promise<FileRow[]> {
		if (!force) {
			const age = await this.cacheAge(a, folderId);
			if (age !== null && age < STALE_MS) {
				const r = await this.db
					.prepare("SELECT * FROM files WHERE account_id = ? AND parent_id = ? ORDER BY name")
					.bind(a.id, folderId)
					.all<FileRow>();
				// 超过 2 分钟但在 30 分钟内：立即返回 D1 缓存，同时后台静默向 Google Drive 刷新
				if (age >= FRESH_MS && ctx) {
					ctx.waitUntil(this.refreshFolder(a, folderId).catch(() => undefined));
				}
				return r.results;
			}
		}
		return this.refreshFolder(a, folderId);
	}

	upsertStmts(rows: FileRow[]): D1PreparedStatement[] {
		const now = Date.now();
		return rows.map((r) =>
			this.db
				.prepare(
					"INSERT OR REPLACE INTO files (account_id, id, parent_id, name, mime, size, modified, md5, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
				)
				.bind(r.account_id, r.id, r.parent_id, r.name, r.mime, r.size, r.modified, r.md5, now),
		);
	}

	async upsert(rows: FileRow[]): Promise<void> {
		await this.batch(this.upsertStmts(rows));
	}

	async batch(stmts: D1PreparedStatement[]): Promise<void> {
		for (let i = 0; i < stmts.length; i += 100) await this.db.batch(stmts.slice(i, i + 100));
	}

	async removeRow(a: Account, id: string): Promise<void> {
		await this.db.batch([
			this.db.prepare("DELETE FROM files WHERE account_id = ? AND id = ?").bind(a.id, id),
			this.db.prepare("DELETE FROM folder_cache WHERE account_id = ? AND folder_id = ?").bind(a.id, id),
		]);
	}

	async listDir(path: string, force = false, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Entry[]> {
		const node = await this.resolve(path);
		if (!node) throw new HttpError(404, "路径不存在");
		if (!isDirNode(node)) throw new HttpError(400, "目标不是目录");
		if (node.kind === "root") {
			return (await this.accounts()).map((a) => nodeEntry({ kind: "mount", path: `/${a.mount_name}`, account: a }));
		}
		const rows = await this.list(node.account, this.folderId(node)!, force, ctx);
		return rows.map((r) => rowEntry(joinPath(node.path, r.name), node.account, r));
	}

	/** 基于 D1 索引的跨盘文件名搜索 */
	async search(q: string, limit = 100): Promise<Entry[]> {
		const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
		const rows = await this.db
			.prepare("SELECT * FROM files WHERE name LIKE ? ESCAPE '\\' ORDER BY modified DESC LIMIT 400")
			.bind(like)
			.all<FileRow>();
		const accounts = new Map((await this.accounts()).map((a) => [a.id, a]));
		const memo = new Map<string, string | null>();
		const out: Entry[] = [];
		for (const r of rows.results) {
			const a = accounts.get(r.account_id);
			if (!a || !r.parent_id) continue;
			const dir = await this.folderPath(a, r.parent_id, memo, 0);
			if (dir) out.push(rowEntry(joinPath(dir, r.name), a, r));
			if (out.length >= limit) break;
		}
		return out;
	}

	private async folderPath(a: Account, folderId: string, memo: Map<string, string | null>, depth: number): Promise<string | null> {
		if (folderId === a.root_folder_id) return `/${a.mount_name}`;
		const key = `${a.id}:${folderId}`;
		if (memo.has(key)) return memo.get(key)!;
		let result: string | null = null;
		if (depth < 40) {
			const p = await this.db
				.prepare("SELECT name, parent_id FROM files WHERE account_id = ? AND id = ?")
				.bind(a.id, folderId)
				.first<{ name: string; parent_id: string | null }>();
			if (p?.parent_id) {
				const parent = await this.folderPath(a, p.parent_id, memo, depth + 1);
				if (parent) result = joinPath(parent, p.name);
			}
		}
		memo.set(key, result);
		return result;
	}
}
