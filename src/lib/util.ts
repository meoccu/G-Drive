export const enc = new TextEncoder();
const dec = new TextDecoder();

/** 携带 HTTP 状态码的业务错误 */
export class HttpError extends Error {
	constructor(
		public status: number,
		message: string,
		public code?: string,
	) {
		super(message);
	}
}

// ---------------------------------------------------------------------------
// 编码与随机数
// ---------------------------------------------------------------------------
export function b64url(input: ArrayBuffer | Uint8Array): string {
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(s: string): Uint8Array {
	let t = s.replace(/-/g, "+").replace(/_/g, "/");
	while (t.length % 4) t += "=";
	const bin = atob(t);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

export function decodeUtf8(bytes: Uint8Array): string {
	return dec.decode(bytes);
}

export function randomToken(bytes = 24): string {
	return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function randomId(prefix = "", bytes = 9): string {
	return prefix + randomToken(bytes);
}

// ---------------------------------------------------------------------------
// HMAC / AES-GCM / 签名令牌
// ---------------------------------------------------------------------------
const hmacKeys = new Map<string, Promise<CryptoKey>>();
function hmacKey(secret: string): Promise<CryptoKey> {
	let k = hmacKeys.get(secret);
	if (!k) {
		k = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
			"sign",
		]);
		hmacKeys.set(secret, k);
	}
	return k;
}

export async function hmac(secret: string, data: string): Promise<string> {
	const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(data));
	return b64url(sig);
}

/** 常量时间比较，防止时序攻击 */
export function safeEqual(a: string, b: string): boolean {
	const ab = enc.encode(a);
	const bb = enc.encode(b);
	if (ab.byteLength !== bb.byteLength) return false;
	let diff = 0;
	for (let i = 0; i < ab.byteLength; i++) diff |= ab[i]! ^ bb[i]!;
	return diff === 0;
}

const aesKeys = new Map<string, Promise<CryptoKey>>();
function aesKey(master: string): Promise<CryptoKey> {
	let k = aesKeys.get(master);
	if (!k) {
		k = crypto.subtle
			.digest("SHA-256", enc.encode(`${master}:aes-gcm`))
			.then((raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]));
		aesKeys.set(master, k);
	}
	return k;
}

export async function encryptText(master: string, text: string): Promise<string> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(master), enc.encode(text));
	const out = new Uint8Array(12 + ct.byteLength);
	out.set(iv);
	out.set(new Uint8Array(ct), 12);
	return b64url(out);
}

export async function decryptText(master: string, data: string): Promise<string> {
	const raw = b64urlDecode(data);
	const pt = await crypto.subtle.decrypt(
		{ name: "AES-GCM", iv: raw.slice(0, 12) },
		await aesKey(master),
		raw.slice(12),
	);
	return dec.decode(pt);
}

export async function signToken(secret: string, payload: object): Promise<string> {
	const body = b64url(enc.encode(JSON.stringify(payload)));
	return `${body}.${await hmac(secret, body)}`;
}

export async function verifyToken<T extends { exp?: number }>(secret: string, token: string): Promise<T | null> {
	const i = token.lastIndexOf(".");
	if (i < 1) return null;
	const body = token.slice(0, i);
	const sig = token.slice(i + 1);
	if (!safeEqual(sig, await hmac(secret, body))) return null;
	try {
		const p = JSON.parse(dec.decode(b64urlDecode(body))) as T;
		if (p.exp && p.exp < Math.floor(Date.now() / 1000)) return null;
		return p;
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// 路径工具（所有虚拟路径均为以 / 开头的规范化路径）
// ---------------------------------------------------------------------------
export function normalizePath(p: string | null | undefined): string {
	const parts: string[] = [];
	for (const seg of (p ?? "/").replace(/\\/g, "/").split("/")) {
		if (!seg || seg === ".") continue;
		if (seg === "..") {
			parts.pop();
			continue;
		}
		parts.push(seg);
	}
	return `/${parts.join("/")}`;
}

export const joinPath = (...parts: string[]) => normalizePath(parts.join("/"));
export const splitPath = (p: string) => normalizePath(p).split("/").filter(Boolean);

export function parentOf(p: string): string {
	const s = splitPath(p);
	s.pop();
	return `/${s.join("/")}`;
}

export function baseName(p: string): string {
	const s = splitPath(p);
	return s[s.length - 1] ?? "";
}

/** 将客户端路径映射到凭证的沙箱根目录内（.. 无法逃逸） */
export const chroot = (root: string, clientPath: string | null | undefined) =>
	joinPath(root, normalizePath(clientPath));

/** 将完整虚拟路径还原为相对沙箱根目录的路径 */
export function unchroot(root: string, full: string): string {
	const r = normalizePath(root);
	if (r === "/") return full;
	if (full === r) return "/";
	if (full.startsWith(`${r}/`)) return full.slice(r.length);
	return full;
}

export function isWithin(root: string, full: string): boolean {
	const r = normalizePath(root);
	return r === "/" || full === r || full.startsWith(`${r}/`);
}

export function contentDisposition(name: string, inline = false): string {
	const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
	return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export function encodePath(p: string): string {
	return p
		.split("/")
		.map((s) => encodeURIComponent(s))
		.join("/");
}

// ---------------------------------------------------------------------------
// 网络与杂项
// ---------------------------------------------------------------------------
export const clientIp = (req: Request) => req.headers.get("cf-connecting-ip") ?? "";

function ipv4ToInt(ip: string): number | null {
	const m = ip.split(".");
	if (m.length !== 4) return null;
	let n = 0;
	for (const part of m) {
		const v = Number(part);
		if (!Number.isInteger(v) || v < 0 || v > 255) return null;
		n = n * 256 + v;
	}
	return n;
}

/** 支持精确 IP 与 IPv4 CIDR，多个条目以逗号/空白分隔 */
export function ipAllowed(ip: string, list: string): boolean {
	const entries = list.split(/[\s,]+/).filter(Boolean);
	if (!entries.length) return true;
	for (const e of entries) {
		if (e === ip) return true;
		const [net, bitsStr] = e.split("/");
		if (bitsStr !== undefined) {
			const a = ipv4ToInt(ip);
			const b = ipv4ToInt(net ?? "");
			const bits = Number(bitsStr);
			if (a === null || b === null || !(bits >= 0 && bits <= 32)) continue;
			const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
			if (((a & mask) >>> 0) === ((b & mask) >>> 0)) return true;
		}
	}
	return false;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function log(level: "info" | "warn" | "error", msg: string, data: Record<string, unknown> = {}) {
	const line = JSON.stringify({ level, msg, ...data });
	if (level === "error") console.error(line);
	else if (level === "warn") console.warn(line);
	else console.log(line);
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

const MIME: Record<string, string> = {
	txt: "text/plain",
	md: "text/markdown",
	html: "text/html",
	htm: "text/html",
	css: "text/css",
	js: "text/javascript",
	json: "application/json",
	xml: "application/xml",
	csv: "text/csv",
	pdf: "application/pdf",
	zip: "application/zip",
	rar: "application/vnd.rar",
	"7z": "application/x-7z-compressed",
	gz: "application/gzip",
	tar: "application/x-tar",
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	gif: "image/gif",
	webp: "image/webp",
	svg: "image/svg+xml",
	bmp: "image/bmp",
	heic: "image/heic",
	avif: "image/avif",
	ico: "image/x-icon",
	mp3: "audio/mpeg",
	flac: "audio/flac",
	wav: "audio/wav",
	m4a: "audio/mp4",
	ogg: "audio/ogg",
	aac: "audio/aac",
	mp4: "video/mp4",
	m4v: "video/mp4",
	mkv: "video/x-matroska",
	webm: "video/webm",
	mov: "video/quicktime",
	avi: "video/x-msvideo",
	ts: "video/mp2t",
	srt: "application/x-subrip",
	vtt: "text/vtt",
	ass: "text/x-ssa",
	doc: "application/msword",
	docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	xls: "application/vnd.ms-excel",
	xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	ppt: "application/vnd.ms-powerpoint",
	pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	apk: "application/vnd.android.package-archive",
	iso: "application/x-iso9660-image",
};

export function guessMime(name: string): string {
	const ext = name.split(".").pop()?.toLowerCase() ?? "";
	return MIME[ext] ?? "application/octet-stream";
}
