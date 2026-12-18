import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { HttpError, b64urlDecode, clientIp, decodeUtf8, hmac, ipAllowed, normalizePath, safeEqual, signToken, verifyToken } from "./lib/util";
import { coordinator } from "./vfs";

export const ALL_SCOPES = ["read", "write", "delete", "share"] as const;
export const ALL_PROTOCOLS = ["api", "webdav"] as const;

export interface Principal {
	kind: "admin" | "credential";
	id: string;
	name: string;
	root: string;
	scopes: Set<string>;
}

export type AppEnv = { Bindings: Env; Variables: { principal: Principal } };

export interface CredentialRow {
	id: string;
	name: string;
	key_id: string;
	secret_hash: string;
	secret_hint: string | null;
	protocols: string;
	root_path: string;
	scopes: string;
	expires_at: number | null;
	ip_allowlist: string | null;
	daily_limit: number;
	revoked: number;
	note: string | null;
	created_at: number;
	last_used_at: number | null;
	last_used_ip: string | null;
	request_count: number;
}

export const adminPrincipal = (): Principal => ({
	kind: "admin",
	id: "admin",
	name: "管理员",
	root: "/",
	scopes: new Set(ALL_SCOPES),
});

export const actorOf = (p: Principal) => (p.kind === "admin" ? "admin" : `cred:${p.name}`);

export const REQUIRED_SECRETS = ["ADMIN_PASSWORD", "MASTER_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] as const;

export function missingSecrets(env: Env): string[] {
	return REQUIRED_SECRETS.filter((k) => !env[k]);
}

// ---------------------------------------------------------------------------
// 管理员会话（HMAC 签名 Cookie）
// ---------------------------------------------------------------------------
export const SESSION_COOKIE = "nas_session";
const sessionSecret = (env: Env) => `${env.MASTER_KEY}:session`;

export const createSessionToken = (env: Env) =>
	signToken(sessionSecret(env), { sub: "admin", exp: Math.floor(Date.now() / 1000) + 7 * 86400 });

export async function isAdmin(c: Context<AppEnv>): Promise<boolean> {
	const tok = getCookie(c, SESSION_COOKIE);
	if (!tok || !c.env.MASTER_KEY) return false;
	return !!(await verifyToken<{ sub: string; exp: number }>(sessionSecret(c.env), tok));
}

/** 管理端中间件：校验会话 + 非 GET 请求需带自定义头（CSRF 防护） */
export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
	if (!(await isAdmin(c))) throw new HttpError(401, "未登录或会话已过期");
	if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.req.header("x-nas-csrf") !== "1") {
		throw new HttpError(403, "缺少 CSRF 校验头");
	}
	c.set("principal", adminPrincipal());
	await next();
};

// ---------------------------------------------------------------------------
// 外部凭证（AK/SK、Bearer Token、WebDAV 账密）
// ---------------------------------------------------------------------------
export const hashSecret = (env: Env, secret: string) => hmac(`${env.MASTER_KEY}:credential`, secret);

function parseAuth(req: Request): { key: string; secret: string } | null {
	const h = req.headers.get("Authorization") ?? "";
	if (/^Bearer\s+/i.test(h)) {
		const t = h.replace(/^Bearer\s+/i, "").trim();
		const i = t.lastIndexOf(".");
		return i > 0 ? { key: t.slice(0, i), secret: t.slice(i + 1) } : null;
	}
	if (/^Basic\s+/i.test(h)) {
		try {
			const d = decodeUtf8(b64urlDecode(h.replace(/^Basic\s+/i, "").trim()));
			const i = d.indexOf(":");
			return i > 0 ? { key: d.slice(0, i), secret: d.slice(i + 1) } : null;
		} catch {
			return null;
		}
	}
	const ak = req.headers.get("X-Access-Key");
	const sk = req.headers.get("X-Secret-Key");
	return ak && sk ? { key: ak, secret: sk } : null;
}

export interface WaitUntilCtx {
	waitUntil(promise: Promise<unknown>): void;
}

export async function authenticate(
	req: Request,
	env: Env,
	ctx: WaitUntilCtx,
	protocol: "api" | "webdav",
): Promise<Principal> {
	const cred = parseAuth(req);
	if (!cred) throw new HttpError(401, "缺少认证信息");
	if (protocol === "webdav" && cred.key === "admin") {
		if (env.ADMIN_PASSWORD && safeEqual(cred.secret, env.ADMIN_PASSWORD)) return adminPrincipal();
		throw new HttpError(401, "账号或密码错误");
	}
	const row = await env.DB.prepare("SELECT * FROM credentials WHERE key_id = ?").bind(cred.key).first<CredentialRow>();
	if (!row || !safeEqual(await hashSecret(env, cred.secret), row.secret_hash)) throw new HttpError(401, "凭证无效");
	return checkCredential(row, req, env, ctx, protocol);
}

export async function checkCredential(
	row: CredentialRow,
	req: Request,
	env: Env,
	ctx: WaitUntilCtx,
	protocol?: "api" | "webdav",
): Promise<Principal> {
	if (row.revoked) throw new HttpError(401, "凭证已被吊销");
	if (row.expires_at && row.expires_at < Date.now()) throw new HttpError(401, "凭证已过期");
	if (protocol && !row.protocols.split(",").includes(protocol)) {
		throw new HttpError(403, `该凭证未开通 ${protocol === "api" ? "Open API" : "WebDAV"} 访问`);
	}
	const ip = clientIp(req);
	if (row.ip_allowlist && !ipAllowed(ip, row.ip_allowlist)) throw new HttpError(403, `IP ${ip} 不在白名单内`);
	if (row.daily_limit > 0) {
		const r = await coordinator(env, `cred:${row.id}`).hit("req", row.daily_limit);
		if (!r.allowed) throw new HttpError(429, "已超出该凭证的每日请求配额");
	}
	ctx.waitUntil(
		env.DB.prepare("UPDATE credentials SET last_used_at = ?, last_used_ip = ?, request_count = request_count + 1 WHERE id = ?")
			.bind(Date.now(), ip, row.id)
			.run()
			.catch(() => undefined),
	);
	return {
		kind: "credential",
		id: row.id,
		name: row.name,
		root: normalizePath(row.root_path),
		scopes: new Set(row.scopes.split(",").filter(Boolean)),
	};
}

export function requireScope(p: Principal, scope: string) {
	if (!p.scopes.has(scope)) throw new HttpError(403, `当前凭证缺少 ${scope} 权限`);
}

/** Open API 中间件 */
export const requireCredential: MiddlewareHandler<AppEnv> = async (c, next) => {
	c.set("principal", await authenticate(c.req.raw, c.env, c.executionCtx, "api"));
	await next();
};
