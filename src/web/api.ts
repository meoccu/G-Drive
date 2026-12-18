export interface HealthInfo {
	ok: boolean;
	configured: boolean;
	missing: string[];
	authenticated: boolean;
	time: string;
}

export interface AccountItem {
	id: string;
	email: string | null;
	display_name: string | null;
	mount_name: string;
	root_type: string;
	root_folder_id: string;
	drive_id: string | null;
	status: string;
	last_error: string | null;
	indexed_at: number | null;
	quota_total: number | null;
	quota_used: number | null;
	last_sync_at: number | null;
	created_at: number;
	uploaded_today: number;
}

export interface FileEntry {
	name: string;
	path: string;
	isDir: boolean;
	size: number;
	mimeType: string;
	modified: string | null;
	id: string | null;
	mount: string | null;
}

export interface CredentialItem {
	id: string;
	name: string;
	key_id: string;
	secret_hint: string | null;
	protocols: string[];
	root_path: string;
	scopes: string[];
	expires_at: number | null;
	ip_allowlist: string | null;
	daily_limit: number;
	revoked: boolean;
	note: string | null;
	created_at: number;
	last_used_at: number | null;
	last_used_ip: string | null;
	request_count: number;
	requests_today: number;
}

export interface AuditItem {
	id: number;
	ts: number;
	actor: string;
	action: string;
	target: string | null;
	ip: string | null;
	detail: string | null;
}

export interface DashboardData {
	accounts: AccountItem[];
	credentials: { total: number; active: number; requests: number };
	index: { files: number; bytes: number };
	recent: AuditItem[];
	dailyUploadLimit: number;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
	const headers = new Headers(init.headers);
	const method = (init.method ?? "GET").toUpperCase();
	if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
		headers.set("x-nas-csrf", "1");
		if (init.body && typeof init.body === "string" && !headers.has("Content-Type")) {
			headers.set("Content-Type", "application/json");
		}
	}
	const res = await fetch(path, { ...init, headers, credentials: "same-origin" });
	const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
	if (!res.ok) throw new Error(data.error ?? `请求失败 (${res.status})`);
	return data;
}

export function fmtBytes(bytes: number | null | undefined): string {
	if (!bytes || bytes <= 0) return "0 B";
	const units = ["B", "KB", "MB", "GB", "TB"];
	let i = 0;
	let v = bytes;
	while (v >= 1024 && i < units.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function fmtTime(ts: number | string | null | undefined): string {
	if (!ts) return "—";
	const d = typeof ts === "number" ? new Date(ts) : new Date(ts);
	if (Number.isNaN(d.getTime())) return "—";
	return d.toLocaleString("zh-CN", { hour12: false });
}

/** 浏览器直传 Google Drive Resumable Upload（带实时进度回调），若失败则自动回退到 Worker 流式上传 */
export async function uploadFileToNas(
	targetPath: string,
	file: File,
	onProgress?: (pct: number) => void,
): Promise<FileEntry> {
	// 小文件（<= 4MB）直接流式走 Worker，避免额外往返；大文件走浏览器直传 Google Drive
	if (file.size <= 4 * 1024 * 1024) {
		onProgress?.(20);
		const res = await fetch(`/api/admin/fs/upload?path=${encodeURIComponent(targetPath)}`, {
			method: "PUT",
			headers: {
				"x-nas-csrf": "1",
				"Content-Type": file.type || "application/octet-stream",
			},
			body: file,
			credentials: "same-origin",
		});
		const data = (await res.json().catch(() => ({}))) as FileEntry & { error?: string };
		if (!res.ok) throw new Error(data.error ?? `上传失败 (${res.status})`);
		onProgress?.(100);
		return data;
	}

	const session = await api<{ uploadUrl: string; path: string }>("/api/admin/fs/upload-session", {
		method: "POST",
		body: JSON.stringify({
			path: targetPath,
			size: file.size,
			mimeType: file.type || "application/octet-stream",
			origin: window.location.origin,
		}),
	});

	const uploaded = await new Promise<{ id: string }>((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		xhr.open("PUT", session.uploadUrl);
		xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
		xhr.upload.onprogress = (ev) => {
			if (ev.lengthComputable) onProgress?.(Math.min(98, Math.round((ev.loaded / ev.total) * 100)));
		};
		xhr.onload = () => {
			if (xhr.status >= 200 && xhr.status < 300) {
				try {
					resolve(JSON.parse(xhr.responseText) as { id: string });
				} catch {
					reject(new Error("Google Drive 返回格式异常"));
				}
			} else {
				reject(new Error(`直传 Google Drive 失败 (${xhr.status})`));
			}
		};
		xhr.onerror = () => reject(new Error("直传网络中断（请确认当前浏览器网络可访问 googleapis.com）"));
		xhr.send(file);
	});

	const entry = await api<FileEntry>("/api/admin/fs/upload-complete", {
		method: "POST",
		body: JSON.stringify({ path: targetPath, fileId: uploaded.id }),
	});
	onProgress?.(100);
	return entry;
}
