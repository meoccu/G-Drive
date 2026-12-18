/**
 * 文件操作层：Web 管理端、开放接口、WebDAV、预签名直链共用
 * 所有入参均为「完整虚拟路径」（已经过凭证沙箱映射）
 */
import { DriveClient, DriveError, exportInfo, FOLDER_MIME } from "./drive";
import { HttpError, baseName, contentDisposition, guessMime, joinPath, log, parentOf, splitPath } from "./lib/util";
import { coordinator, nodeEntry, rowEntry, rowFromDrive, VFS, type Account, type Entry, type FileRow, type Node } from "./vfs";

interface Target {
	account: Account;
	parentId: string;
	parentPath: string;
	name: string;
	existing: FileRow | null;
}

export interface WriteResult {
	entry: Entry;
	created: boolean;
}

const RISKY_INLINE = /^(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml|text\/javascript|application\/javascript)/i;

const cleanMime = (m: string | null | undefined) => (m ? m.split(";")[0]!.trim() : "");

export class FsOps {
	readonly vfs: VFS;

	constructor(private env: Env) {
		this.vfs = new VFS(env);
	}

	async node(path: string): Promise<Node> {
		const n = await this.vfs.resolve(path);
		if (!n) throw new HttpError(404, `路径不存在：${path}`);
		return n;
	}

	async stat(path: string): Promise<Entry> {
		return nodeEntry(await this.node(path));
	}

	list(path: string, force = false, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Entry[]> {
		return this.vfs.listDir(path, force, ctx);
	}

	/** 解析写操作的目标位置（父目录必须存在） */
	async target(path: string): Promise<Target> {
		const segs = splitPath(path);
		if (segs.length < 2) throw new HttpError(403, "不能在虚拟根目录或挂载点本身执行该操作");
		const name = baseName(path);
		if (name.length > 255) throw new HttpError(400, "文件名过长");
		const parentPath = parentOf(path);
		const parent = await this.vfs.resolve(parentPath);
		if (!parent || parent.kind === "root") throw new HttpError(409, `父目录不存在：${parentPath}`);
		const parentId = this.vfs.folderId(parent);
		if (!parentId) throw new HttpError(409, "父路径不是目录");
		const existing = await this.vfs.child(parent.account, parentId, name);
		return { account: parent.account, parentId, parentPath, name, existing };
	}

	private async track(a: Account, bytes: number) {
		if (bytes <= 0) return;
		try {
			await coordinator(this.env, `acct:${a.id}`).incr("upload", bytes);
		} catch (e) {
			log("warn", "track_upload_failed", { error: String(e) });
		}
	}

	private async mkdirOne(path: string): Promise<WriteResult> {
		const t = await this.target(path);
		if (t.existing) {
			if (t.existing.mime === FOLDER_MIME) return { entry: rowEntry(path, t.account, t.existing), created: false };
			throw new HttpError(409, "同名文件已存在");
		}
		const f = await this.vfs.drive(t.account).createFolder(t.parentId, t.name);
		const row = rowFromDrive(t.account.id, f, t.parentId);
		await this.vfs.upsert([row]);
		return { entry: rowEntry(path, t.account, row), created: true };
	}

	async mkdir(path: string, recursive = false): Promise<WriteResult> {
		if (!recursive) return this.mkdirOne(path);
		const segs = splitPath(path);
		if (segs.length < 2) return { entry: await this.stat(path), created: false };
		let r: WriteResult | null = null;
		for (let i = 2; i <= segs.length; i++) r = await this.mkdirOne(`/${segs.slice(0, i).join("/")}`);
		return r!;
	}

	async download(path: string, req: Request, opts: { inline?: boolean; head?: boolean } = {}): Promise<Response> {
		const n = await this.node(path);
		if (n.kind !== "file" || n.file.mime === FOLDER_MIME) throw new HttpError(400, "目录无法下载");
		const f = n.file;
		const ex = exportInfo(f.mime);
		const name = ex ? f.name + ex[1] : f.name;
		const etag = f.md5 ? `"${f.md5}"` : `"${f.id}-${f.modified ?? ""}"`;
		const type = ex ? ex[0] : f.mime && !f.mime.startsWith("application/vnd.google-apps") ? f.mime : guessMime(f.name);
		const headers = new Headers({
			"Content-Disposition": contentDisposition(name, opts.inline),
			ETag: etag,
			"Cache-Control": "private, max-age=0, must-revalidate",
			"X-Content-Type-Options": "nosniff",
		});
		// 防止用户上传的 HTML/SVG 在本站同源执行脚本
		if (RISKY_INLINE.test(type)) headers.set("Content-Security-Policy", "sandbox");
		if (f.modified) headers.set("Last-Modified", new Date(f.modified).toUTCString());
		if (!ex) headers.set("Accept-Ranges", "bytes");
		if (req.headers.get("If-None-Match") === etag) return new Response(null, { status: 304, headers });
		if (opts.head) {
			headers.set("Content-Type", type);
			if (!ex) headers.set("Content-Length", String(f.size));
			return new Response(null, { status: 200, headers });
		}
		let up: Response;
		try {
			up = await this.vfs.drive(n.account).media({ id: f.id, mimeType: f.mime }, ex ? null : req.headers.get("Range"));
		} catch (e) {
			if (e instanceof DriveError && e.status === 404) await this.vfs.removeRow(n.account, f.id);
			throw e;
		}
		for (const k of ["Content-Length", "Content-Range"]) {
			const v = up.headers.get(k);
			if (v) headers.set(k, v);
		}
		const upType = cleanMime(up.headers.get("Content-Type"));
		headers.set("Content-Type", upType && upType !== "application/octet-stream" ? up.headers.get("Content-Type")! : type);
		return new Response(up.body, { status: up.status, headers });
	}

	async uploadStream(
		path: string,
		body: ReadableStream<Uint8Array> | null,
		length: number | null,
		mime: string | null,
		overwrite = true,
	): Promise<WriteResult> {
		const t = await this.target(path);
		if (t.existing?.mime === FOLDER_MIME) throw new HttpError(409, "同名目录已存在");
		if (t.existing && !overwrite) throw new HttpError(412, "文件已存在");
		const m = cleanMime(mime);
		const contentType = m && m !== "application/octet-stream" ? m : guessMime(t.name);
		const drive = this.vfs.drive(t.account);
		const session = await drive.initUpload(
			t.existing
				? { fileId: t.existing.id, mimeType: contentType, size: length }
				: { name: t.name, parentId: t.parentId, mimeType: contentType, size: length },
		);
		const f = await drive.uploadStream(session, body, length);
		const row = rowFromDrive(t.account.id, f, t.parentId);
		await this.vfs.upsert([row]);
		await this.track(t.account, row.size);
		return { entry: rowEntry(path, t.account, row), created: !t.existing };
	}

	/** 申请可由客户端直传 Google 的 Resumable Upload 会话（数据面不经过 Worker） */
	async createSession(path: string, size: number | null, mime: string | null, origin: string | null, overwrite = true) {
		const t = await this.target(path);
		if (t.existing?.mime === FOLDER_MIME) throw new HttpError(409, "同名目录已存在");
		if (t.existing && !overwrite) throw new HttpError(412, "文件已存在");
		const m = cleanMime(mime);
		const contentType = m && m !== "application/octet-stream" ? m : guessMime(t.name);
		const uploadUrl = await this.vfs.drive(t.account).initUpload(
			t.existing
				? { fileId: t.existing.id, mimeType: contentType, size, origin }
				: { name: t.name, parentId: t.parentId, mimeType: contentType, size, origin },
		);
		return { uploadUrl, replacing: !!t.existing };
	}

	async completeUpload(path: string, fileId: string): Promise<Entry> {
		const t = await this.target(path);
		const f = await this.vfs.drive(t.account).get(fileId);
		if (!f.parents?.includes(t.parentId) || f.name !== t.name) throw new HttpError(400, "文件与目标路径不匹配");
		const row = rowFromDrive(t.account.id, f, t.parentId);
		await this.vfs.upsert([row]);
		await this.track(t.account, row.size);
		return rowEntry(path, t.account, row);
	}

	private async clearTarget(drive: DriveClient, t: Target, srcId: string, overwrite: boolean): Promise<boolean> {
		if (!t.existing || t.existing.id === srcId) return false;
		if (!overwrite) throw new HttpError(412, "目标已存在");
		await drive.trash(t.existing.id);
		await this.vfs.removeRow(t.account, t.existing.id);
		return true;
	}

	async move(from: string, to: string, overwrite = false): Promise<WriteResult> {
		const src = await this.node(from);
		if (src.kind !== "file") throw new HttpError(403, "不能移动挂载点或根目录");
		if (to === from) return { entry: nodeEntry(src), created: false };
		if (to.startsWith(`${from}/`)) throw new HttpError(400, "不能移动到自身的子目录");
		const t = await this.target(to);
		if (t.account.id !== src.account.id) throw new HttpError(501, "暂不支持跨存储源移动，请使用下载后再上传");
		const drive = this.vfs.drive(t.account);
		const replaced = await this.clearTarget(drive, t, src.file.id, overwrite);
		const params: { addParents?: string; removeParents?: string } = {};
		if (src.file.parent_id !== t.parentId) {
			params.addParents = t.parentId;
			if (src.file.parent_id) params.removeParents = src.file.parent_id;
		}
		const f = await drive.update(src.file.id, src.file.name !== t.name ? { name: t.name } : {}, params);
		const row = rowFromDrive(t.account.id, f, t.parentId);
		await this.vfs.upsert([row]);
		return { entry: rowEntry(to, t.account, row), created: !replaced };
	}

	async copy(from: string, to: string, overwrite = false): Promise<WriteResult> {
		const src = await this.node(from);
		if (src.kind !== "file") throw new HttpError(403, "不能复制挂载点或根目录");
		if (to === from || to.startsWith(`${from}/`)) throw new HttpError(400, "不能复制到自身或其子目录");
		const t = await this.target(to);
		if (t.account.id !== src.account.id) throw new HttpError(501, "暂不支持跨存储源复制");
		const drive = this.vfs.drive(t.account);
		const replaced = await this.clearTarget(drive, t, "", overwrite);
		const row = await this.copyTree(drive, t.account, src.file, t.parentId, t.name, 0);
		return { entry: rowEntry(to, t.account, row), created: !replaced };
	}

	private async copyTree(drive: DriveClient, a: Account, file: FileRow, parentId: string, name: string, depth: number): Promise<FileRow> {
		if (file.mime !== FOLDER_MIME) {
			const f = await drive.copy(file.id, parentId, name);
			const r = rowFromDrive(a.id, f, parentId);
			await this.vfs.upsert([r]);
			return r;
		}
		if (depth > 20) throw new HttpError(400, "目录层级过深");
		const folder = await drive.createFolder(parentId, name);
		const r = rowFromDrive(a.id, folder, parentId);
		await this.vfs.upsert([r]);
		for (const c of await this.vfs.list(a, file.id)) await this.copyTree(drive, a, c, folder.id, c.name, depth + 1);
		return r;
	}

	/** 删除 = 移入 Google Drive 回收站（30 天内可恢复） */
	async remove(path: string): Promise<void> {
		const n = await this.node(path);
		if (n.kind !== "file") throw new HttpError(403, "不能删除挂载点或根目录");
		await this.vfs.drive(n.account).trash(n.file.id);
		await this.vfs.removeRow(n.account, n.file.id);
	}

	async thumbnail(path: string, size = 400): Promise<Response> {
		const n = await this.node(path);
		if (n.kind !== "file" || n.file.mime === FOLDER_MIME) throw new HttpError(404, "没有缩略图");
		const cache = (caches as unknown as { default: Cache }).default;
		const key = new Request(
			`https://thumb.cache/${n.account.id}/${encodeURIComponent(n.file.id)}/${size}/${encodeURIComponent(n.file.modified ?? "")}`,
		);
		const hit = await cache.match(key);
		if (hit) {
			const res = new Response(hit.body, hit);
			res.headers.set("Cache-Control", "private, max-age=86400");
			return res;
		}
		const up = await this.vfs.drive(n.account).thumbnail(n.file.id, size);
		if (!up || !up.ok) throw new HttpError(404, "该文件没有缩略图");
		const buf = await up.arrayBuffer();
		const type = up.headers.get("Content-Type") ?? "image/jpeg";
		await cache.put(key, new Response(buf, { headers: { "Content-Type": type, "Cache-Control": "public, max-age=86400" } }));
		return new Response(buf, { headers: { "Content-Type": type, "Cache-Control": "private, max-age=86400" } });
	}
}

export { joinPath };
