/**
 * 纯自研 Google Drive API v3 驱动（gdrive-core）
 * 仅依赖 Web 标准 API：fetch / ReadableStream / FixedLengthStream
 */
import { HttpError, log, sleep } from "./lib/util";

export const FOLDER_MIME = "application/vnd.google-apps.folder";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const OAUTH_SCOPE = "https://www.googleapis.com/auth/drive";
export const FILE_FIELDS = "id,name,mimeType,size,modifiedTime,parents,trashed,md5Checksum";

export interface DriveFile {
	id: string;
	name: string;
	mimeType: string;
	size?: string;
	modifiedTime?: string;
	parents?: string[];
	trashed?: boolean;
	md5Checksum?: string;
	thumbnailLink?: string;
	driveId?: string;
}

export interface DriveChange {
	fileId: string;
	removed?: boolean;
	file?: DriveFile;
}

const EXPORT_MAP: Record<string, [string, string]> = {
	"application/vnd.google-apps.document": [
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		".docx",
	],
	"application/vnd.google-apps.spreadsheet": [
		"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		".xlsx",
	],
	"application/vnd.google-apps.presentation": [
		"application/vnd.openxmlformats-officedocument.presentationml.presentation",
		".pptx",
	],
	"application/vnd.google-apps.drawing": ["image/png", ".png"],
};

/** Google 原生文档无法直接下载，需导出为 Office/PDF 格式 */
export function exportInfo(mime: string): [string, string] | null {
	if (!mime.startsWith("application/vnd.google-apps.") || mime === FOLDER_MIME) return null;
	if (mime === "application/vnd.google-apps.shortcut") return null;
	return EXPORT_MAP[mime] ?? ["application/pdf", ".pdf"];
}

export const escapeQ = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

export class DriveError extends HttpError {}

async function toDriveError(res: Response, text?: string): Promise<DriveError> {
	const body = text ?? (await res.text().catch(() => ""));
	let message = `Google Drive API 错误 (${res.status})`;
	let reason: string | undefined;
	try {
		const j = JSON.parse(body) as { error?: { message?: string; errors?: { reason?: string }[] } | string };
		if (typeof j.error === "object") {
			message = j.error.message ?? message;
			reason = j.error.errors?.[0]?.reason;
		} else if (typeof j.error === "string") message = j.error;
	} catch {
		/* 非 JSON 响应 */
	}
	const rate = res.status === 429 || (res.status === 403 && /rateLimit|quota/i.test(reason ?? ""));
	const status = rate ? 429 : res.status === 401 ? 502 : res.status;
	return new DriveError(status, `Google Drive: ${message}`, reason);
}

export type TokenProvider = (force?: boolean) => Promise<string>;

type Params = Record<string, string | number | boolean | undefined | null>;

export class DriveClient {
	constructor(
		private token: TokenProvider,
		private driveId: string | null = null,
	) {}

	private url(base: string, params: Params = {}, allDrives = true): string {
		const u = new URL(base);
		if (allDrives) u.searchParams.set("supportsAllDrives", "true");
		for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
		return u.toString();
	}

	/**
	 * 统一请求入口：自动注入 Access Token、401 强制刷新一次、
	 * 429/403 限流与 5xx 采用指数退避 + 抖动重试（仅限可重放的请求体）。
	 */
	async fetch(url: string, init: RequestInit = {}, opts: { retries?: number; raw?: boolean } = {}): Promise<Response> {
		const retries = opts.retries ?? 4;
		const replayable = init.body === undefined || init.body === null || typeof init.body === "string";
		let forced = false;
		for (let attempt = 0; ; attempt++) {
			const headers = new Headers(init.headers);
			headers.set("Authorization", `Bearer ${await this.token(forced)}`);
			const res = await fetch(url, { ...init, headers });
			if (res.ok || res.status === 308 || (opts.raw && (res.status === 416 || res.status === 304))) return res;
			const text = await res.text().catch(() => "");
			if (res.status === 401 && !forced) {
				forced = true;
				continue;
			}
			const err = await toDriveError(res, text);
			const retryable = res.status >= 500 || err.status === 429;
			if (retryable && replayable && attempt < retries) {
				const wait = Math.min(2 ** attempt * 500, 8000) + Math.random() * 500;
				log("warn", "drive_retry", { status: res.status, attempt, wait, reason: err.code });
				await sleep(wait);
				continue;
			}
			throw err;
		}
	}

	private async json<T>(url: string, init?: RequestInit): Promise<T> {
		const r = await this.fetch(url, init);
		return (await r.json()) as T;
	}

	private listParams(): Params {
		return this.driveId
			? { corpora: "drive", driveId: this.driveId, includeItemsFromAllDrives: true }
			: { includeItemsFromAllDrives: true };
	}

	listQuery(q: string, pageToken?: string | null, pageSize = 1000) {
		return this.json<{ files: DriveFile[]; nextPageToken?: string }>(
			this.url(`${API}/files`, {
				q,
				pageSize,
				pageToken,
				fields: `nextPageToken,files(${FILE_FIELDS})`,
				...this.listParams(),
			}),
		);
	}

	async listChildren(folderId: string): Promise<DriveFile[]> {
		const out: DriveFile[] = [];
		let token: string | undefined;
		do {
			const r = await this.listQuery(`'${escapeQ(folderId)}' in parents and trashed=false`, token);
			out.push(...r.files);
			token = r.nextPageToken;
		} while (token);
		return out;
	}

	async findChild(parentId: string, name: string): Promise<DriveFile | null> {
		const r = await this.listQuery(
			`'${escapeQ(parentId)}' in parents and name='${escapeQ(name)}' and trashed=false`,
			null,
			10,
		);
		return r.files[0] ?? null;
	}

	get(id: string, fields = FILE_FIELDS) {
		return this.json<DriveFile>(this.url(`${API}/files/${encodeURIComponent(id)}`, { fields }));
	}

	createFolder(parentId: string, name: string) {
		return this.json<DriveFile>(this.url(`${API}/files`, { fields: FILE_FIELDS }), {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] }),
		});
	}

	update(id: string, meta: Record<string, unknown>, params: { addParents?: string; removeParents?: string } = {}) {
		return this.json<DriveFile>(this.url(`${API}/files/${encodeURIComponent(id)}`, { fields: FILE_FIELDS, ...params }), {
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(meta),
		});
	}

	copy(id: string, parentId: string, name: string) {
		return this.json<DriveFile>(this.url(`${API}/files/${encodeURIComponent(id)}/copy`, { fields: FILE_FIELDS }), {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name, parents: [parentId] }),
		});
	}

	trash(id: string) {
		return this.update(id, { trashed: true });
	}

	restore(id: string) {
		return this.update(id, { trashed: false });
	}

	async deletePermanently(id: string): Promise<void> {
		const res = await this.fetch(this.url(`${API}/files/${encodeURIComponent(id)}`), { method: "DELETE" });
		await res.body?.cancel();
	}

	listTrashed(pageSize = 100) {
		return this.listQuery("trashed=true", null, pageSize);
	}

	about() {
		return this.json<{
			user?: { displayName?: string; emailAddress?: string };
			storageQuota?: { limit?: string; usage?: string };
		}>(this.url(`${API}/about`, { fields: "user(displayName,emailAddress),storageQuota(limit,usage)" }, false));
	}

	sharedDrives() {
		return this.json<{ drives?: { id: string; name: string }[] }>(
			this.url(`${API}/drives`, { pageSize: 100, fields: "drives(id,name)" }, false),
		);
	}

	/** 下载/导出文件内容，透传 Range 头实现流式随机读取 */
	media(file: { id: string; mimeType: string }, range?: string | null): Promise<Response> {
		const ex = exportInfo(file.mimeType);
		const id = encodeURIComponent(file.id);
		if (ex) return this.fetch(this.url(`${API}/files/${id}/export`, { mimeType: ex[0] }, false), {}, { raw: true });
		const headers: Record<string, string> = {};
		if (range) headers.Range = range;
		return this.fetch(this.url(`${API}/files/${id}`, { alt: "media" }), { headers }, { raw: true });
	}

	async thumbnail(id: string, size = 400): Promise<Response | null> {
		const f = await this.get(id, "thumbnailLink");
		if (!f.thumbnailLink) return null;
		const link = f.thumbnailLink.replace(/=s\d+$/, `=s${size}`);
		return this.fetch(link, {}, { raw: true, retries: 1 });
	}

	/**
	 * 初始化 Resumable Upload 会话，返回会话 URL。
	 * 传入 origin 时，浏览器可直接向该 URL 分片上传（Google 会返回对应 CORS 头）。
	 */
	async initUpload(opts: {
		name?: string;
		parentId?: string;
		mimeType?: string;
		size?: number | null;
		fileId?: string;
		origin?: string | null;
	}): Promise<string> {
		const headers: Record<string, string> = { "Content-Type": "application/json; charset=UTF-8" };
		if (opts.mimeType) headers["X-Upload-Content-Type"] = opts.mimeType;
		if (opts.size !== undefined && opts.size !== null) headers["X-Upload-Content-Length"] = String(opts.size);
		if (opts.origin) headers.Origin = opts.origin;
		const url = opts.fileId
			? this.url(`${UPLOAD_API}/files/${encodeURIComponent(opts.fileId)}`, { uploadType: "resumable", fields: FILE_FIELDS })
			: this.url(`${UPLOAD_API}/files`, { uploadType: "resumable", fields: FILE_FIELDS });
		const meta = opts.fileId ? {} : { name: opts.name, parents: [opts.parentId], mimeType: opts.mimeType };
		const res = await this.fetch(url, { method: opts.fileId ? "PATCH" : "POST", headers, body: JSON.stringify(meta) });
		await res.body?.cancel();
		const loc = res.headers.get("Location");
		if (!loc) throw new HttpError(502, "Google Drive 未返回上传会话地址");
		return loc;
	}

	private async finish(res: Response): Promise<DriveFile> {
		if (!res.ok) throw await toDriveError(res);
		return (await res.json()) as DriveFile;
	}

	/**
	 * 将流写入上传会话。
	 * - 已知长度：通过 FixedLengthStream 单次流式 PUT（零内存缓冲）
	 * - 未知长度：按 16MB 分片（256KB 整数倍）续传
	 */
	async uploadStream(sessionUrl: string, body: ReadableStream<Uint8Array> | null, length: number | null): Promise<DriveFile> {
		if (length !== null) {
			let stream: ReadableStream<Uint8Array> | string = "";
			if (length > 0 && body) {
				const fl = new FixedLengthStream(length);
				body.pipeTo(fl.writable).catch((e) => log("warn", "upload_pipe_error", { error: String(e) }));
				stream = fl.readable;
			}
			const res = await fetch(sessionUrl, {
				method: "PUT",
				headers: { "Content-Length": String(length) },
				body: stream,
				redirect: "manual",
			});
			return this.finish(res);
		}

		const CHUNK = 16 * 1024 * 1024;
		const reader = body ? body.getReader() : null;
		const pending: Uint8Array[] = [];
		let pendingLen = 0;
		let offset = 0;
		let done = !reader;
		const take = (n: number) => {
			const out = new Uint8Array(n);
			let o = 0;
			while (o < n) {
				const p = pending[0]!;
				const k = Math.min(p.length, n - o);
				out.set(p.subarray(0, k), o);
				o += k;
				if (k === p.length) pending.shift();
				else pending[0] = p.subarray(k);
			}
			pendingLen -= n;
			return out;
		};
		for (;;) {
			while (!done && pendingLen < CHUNK) {
				const r = await reader!.read();
				if (r.done) done = true;
				else {
					pending.push(r.value);
					pendingLen += r.value.length;
				}
			}
			if (done && pendingLen <= CHUNK) {
				const total = offset + pendingLen;
				const chunk = take(pendingLen);
				const range = chunk.length ? `bytes ${offset}-${total - 1}/${total}` : `bytes */${total}`;
				const res = await fetch(sessionUrl, {
					method: "PUT",
					headers: { "Content-Range": range },
					body: chunk,
					redirect: "manual",
				});
				return this.finish(res);
			}
			const chunk = take(CHUNK);
			const res = await fetch(sessionUrl, {
				method: "PUT",
				headers: { "Content-Range": `bytes ${offset}-${offset + CHUNK - 1}/*` },
				body: chunk,
				redirect: "manual",
			});
			if (res.status !== 308) return this.finish(res);
			await res.body?.cancel();
			offset += CHUNK;
		}
	}

	async startPageToken(): Promise<string> {
		const r = await this.json<{ startPageToken: string }>(
			this.url(`${API}/changes/startPageToken`, { driveId: this.driveId }),
		);
		return r.startPageToken;
	}

	changes(pageToken: string) {
		return this.json<{ changes: DriveChange[]; nextPageToken?: string; newStartPageToken?: string }>(
			this.url(`${API}/changes`, {
				pageToken,
				pageSize: 1000,
				includeItemsFromAllDrives: true,
				includeRemoved: true,
				driveId: this.driveId,
				fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FILE_FIELDS}))`,
			}),
		);
	}
}

// ---------------------------------------------------------------------------
// OAuth 2.0
// ---------------------------------------------------------------------------
export function buildAuthUrl(env: Env, redirectUri: string, state: string): string {
	const u = new URL("https://accounts.google.com/o/oauth2/v2/auth");
	u.searchParams.set("client_id", env.GOOGLE_CLIENT_ID);
	u.searchParams.set("redirect_uri", redirectUri);
	u.searchParams.set("response_type", "code");
	u.searchParams.set("scope", OAUTH_SCOPE);
	u.searchParams.set("access_type", "offline");
	u.searchParams.set("prompt", "consent");
	u.searchParams.set("include_granted_scopes", "true");
	u.searchParams.set("state", state);
	return u.toString();
}

interface TokenResponse {
	access_token: string;
	expires_in: number;
	refresh_token?: string;
	error?: string;
	error_description?: string;
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
	const res = await fetch(TOKEN_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(params).toString(),
	});
	const data = (await res.json().catch(() => ({}))) as TokenResponse;
	if (!res.ok || data.error) {
		throw new HttpError(res.status === 400 ? 400 : 502, `Google OAuth: ${data.error_description ?? data.error ?? res.status}`, data.error);
	}
	return data;
}

export const exchangeCode = (env: Env, code: string, redirectUri: string) =>
	tokenRequest({
		code,
		client_id: env.GOOGLE_CLIENT_ID,
		client_secret: env.GOOGLE_CLIENT_SECRET,
		redirect_uri: redirectUri,
		grant_type: "authorization_code",
	});

export const refreshAccessToken = (env: Env, refreshToken: string) =>
	tokenRequest({
		refresh_token: refreshToken,
		client_id: env.GOOGLE_CLIENT_ID,
		client_secret: env.GOOGLE_CLIENT_SECRET,
		grant_type: "refresh_token",
	});
