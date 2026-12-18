import { Hono, type Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import {
	ALL_PROTOCOLS,
	ALL_SCOPES,
	SESSION_COOKIE,
	createSessionToken,
	hashSecret,
	isAdmin,
	missingSecrets,
	requireAdmin,
	type AppEnv,
	type CredentialRow,
} from "../auth";
import { DriveClient, FOLDER_MIME, buildAuthUrl, exchangeCode } from "../drive";
import { HttpError, clientIp, encryptText, errMsg, normalizePath, randomId, randomToken, safeEqual, signToken, splitPath, verifyToken } from "../lib/util";
import { FsOps } from "../ops";
import { audit, syncAccount, uploadedToday } from "../sync";
import { coordinator, invalidateAccountsCache, rowFromDrive, type Account } from "../vfs";
import { fsRouter } from "./fs";
import type { ShareRow } from "./share";

const oauthSecret = (env: Env) => `${env.MASTER_KEY}:oauth`;
const MOUNT_RE = /^[^/\\:*?"<>|]{1,64}$/;
const USERNAME_RE = /^[A-Za-z0-9_\-@]{3,64}$/;

async function body<T>(c: Context<AppEnv>): Promise<Partial<T>> {
	return ((await c.req.json().catch(() => ({}))) ?? {}) as Partial<T>;
}

const ip = (c: Context<AppEnv>) => clientIp(c.req.raw);
const log = (c: Context<AppEnv>, action: string, target?: string | null, detail?: unknown) =>
	audit(c.env, c.executionCtx, "admin", action, target, ip(c), detail);

function publicAccount(a: Account) {
	const { refresh_token_enc: _, ...rest } = a;
	return rest;
}

function publicCredential(r: CredentialRow) {
	const { secret_hash: _, ...rest } = r;
	return { ...rest, revoked: !!r.revoked, protocols: r.protocols.split(","), scopes: r.scopes.split(",").filter(Boolean) };
}

async function uniqueMount(db: D1Database, name: string): Promise<string> {
	let candidate = name;
	for (let i = 2; i < 100; i++) {
		const hit = await db.prepare("SELECT 1 FROM accounts WHERE mount_name = ?").bind(candidate).first();
		if (!hit) return candidate;
		candidate = `${name}-${i}`;
	}
	throw new HttpError(409, "挂载点名称冲突");
}

// ---------------------------------------------------------------------------
// 认证路由 /api/auth
// ---------------------------------------------------------------------------
export const authRoutes = new Hono<AppEnv>();

authRoutes.post("/login", async (c) => {
	const missing = missingSecrets(c.env);
	if (missing.length) throw new HttpError(503, `系统未完成配置，缺少机密：${missing.join(", ")}`);
	const limiter = coordinator(c.env, `login:${ip(c)}`);
	if ((await limiter.peek("fail")) >= 20) throw new HttpError(429, "登录失败次数过多，请明天再试");
	const b = await body<{ password: string }>(c);
	if (!b.password || !safeEqual(b.password, c.env.ADMIN_PASSWORD)) {
		await limiter.incr("fail");
		log(c, "login_failed");
		throw new HttpError(401, "密码错误");
	}
	setCookie(c, SESSION_COOKIE, await createSessionToken(c.env), {
		httpOnly: true,
		secure: new URL(c.req.url).protocol === "https:",
		sameSite: "Lax",
		path: "/",
		maxAge: 7 * 86400,
	});
	log(c, "login");
	return c.json({ ok: true });
});

authRoutes.post("/logout", (c) => {
	deleteCookie(c, SESSION_COOKIE, { path: "/" });
	return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// OAuth 回调 /oauth/google/callback
// ---------------------------------------------------------------------------
export const oauthRoutes = new Hono<AppEnv>();

oauthRoutes.get("/google/callback", async (c) => {
	const fail = (msg: string) => c.redirect(`/accounts?error=${encodeURIComponent(msg)}`);
	if (!(await isAdmin(c))) return fail("请先登录管理后台");
	const err = c.req.query("error");
	if (err) return fail(`Google 授权被拒绝：${err}`);
	const state = await verifyToken<{ mount: string; reauth?: string; exp: number }>(oauthSecret(c.env), c.req.query("state") ?? "");
	if (!state) return fail("授权状态无效或已过期，请重试");
	const redirectUri = `${new URL(c.req.url).origin}/oauth/google/callback`;
	try {
		const tok = await exchangeCode(c.env, c.req.query("code") ?? "", redirectUri);
		if (!tok.refresh_token) return fail("Google 未返回 Refresh Token，请在 Google 账号中移除本应用授权后重试");
		const drive = new DriveClient(async () => tok.access_token);
		const about = await drive.about();
		const root = await drive.get("root", "id");
		const enc = await encryptText(c.env.MASTER_KEY, tok.refresh_token);
		const db = c.env.DB;
		if (state.reauth) {
			await db
				.prepare("UPDATE accounts SET refresh_token_enc = ?, status = 'active', last_error = NULL, email = ?, display_name = ? WHERE id = ?")
				.bind(enc, about.user?.emailAddress ?? null, about.user?.displayName ?? null, state.reauth)
				.run();
			await coordinator(c.env, `acct:${state.reauth}`).invalidateToken();
			log(c, "account_reauth", state.reauth, { email: about.user?.emailAddress });
			return c.redirect(`/accounts?connected=reauth`);
		}
		const mount = await uniqueMount(db, state.mount);
		const id = randomId("acc_", 8);
		await db
			.prepare(
				"INSERT INTO accounts (id, email, display_name, mount_name, root_type, root_folder_id, drive_id, refresh_token_enc, status, quota_total, quota_used, created_at) VALUES (?, ?, ?, ?, 'mydrive', ?, NULL, ?, 'active', ?, ?, ?)",
			)
			.bind(
				id,
				about.user?.emailAddress ?? null,
				about.user?.displayName ?? null,
				mount,
				root.id,
				enc,
				about.storageQuota?.limit ? Number(about.storageQuota.limit) : null,
				about.storageQuota?.usage ? Number(about.storageQuota.usage) : null,
				Date.now(),
			)
			.run();
		invalidateAccountsCache();
		log(c, "account_connect", mount, { email: about.user?.emailAddress });
		return c.redirect(`/accounts?connected=${encodeURIComponent(mount)}`);
	} catch (e) {
		return fail(errMsg(e));
	}
});

// ---------------------------------------------------------------------------
// 管理路由 /api/admin
// ---------------------------------------------------------------------------
export const adminRoutes = new Hono<AppEnv>();
adminRoutes.use("*", requireAdmin);
adminRoutes.route("/fs", fsRouter());

const getAccount = async (c: Context<AppEnv>) => {
	const a = await c.env.DB.prepare("SELECT * FROM accounts WHERE id = ?").bind(c.req.param("id")).first<Account>();
	if (!a) throw new HttpError(404, "存储源不存在");
	return a;
};

adminRoutes.get("/dashboard", async (c) => {
	const db = c.env.DB;
	const [accounts, creds, files, logs] = await Promise.all([
		db.prepare("SELECT * FROM accounts ORDER BY created_at").all<Account>(),
		db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN revoked = 0 THEN 1 ELSE 0 END) AS active, SUM(request_count) AS requests FROM credentials").first<{ total: number; active: number; requests: number }>(),
		db.prepare("SELECT COUNT(*) AS n, SUM(size) AS bytes FROM files").first<{ n: number; bytes: number }>(),
		db.prepare("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 12").all(),
	]);
	const items = await Promise.all(
		accounts.results.map(async (a) => ({ ...publicAccount(a), uploaded_today: await uploadedToday(c.env, a.id).catch(() => 0) })),
	);
	return c.json({
		accounts: items,
		credentials: { total: creds?.total ?? 0, active: creds?.active ?? 0, requests: creds?.requests ?? 0 },
		index: { files: files?.n ?? 0, bytes: files?.bytes ?? 0 },
		recent: logs.results,
		dailyUploadLimit: 750 * 1024 ** 3,
	});
});

// ---- 存储源 ----
adminRoutes.get("/accounts", async (c) => {
	const { results } = await c.env.DB.prepare("SELECT * FROM accounts ORDER BY created_at").all<Account>();
	const items = await Promise.all(
		results.map(async (a) => ({ ...publicAccount(a), uploaded_today: await uploadedToday(c.env, a.id).catch(() => 0) })),
	);
	return c.json({ items, redirectUri: `${new URL(c.req.url).origin}/oauth/google/callback` });
});

adminRoutes.post("/oauth/start", async (c) => {
	const b = await body<{ mount: string; reauth: string }>(c);
	const mount = (b.mount ?? "gdrive").trim();
	if (!MOUNT_RE.test(mount)) throw new HttpError(400, "挂载点名称不合法");
	const state = await signToken(oauthSecret(c.env), { mount, reauth: b.reauth, n: randomToken(6), exp: Math.floor(Date.now() / 1000) + 600 });
	return c.json({ url: buildAuthUrl(c.env, `${new URL(c.req.url).origin}/oauth/google/callback`, state) });
});

adminRoutes.patch("/accounts/:id", async (c) => {
	const a = await getAccount(c);
	const b = await body<{ mount_name: string; status: string }>(c);
	if (b.mount_name !== undefined && b.mount_name !== a.mount_name) {
		if (!MOUNT_RE.test(b.mount_name)) throw new HttpError(400, "挂载点名称不合法");
		const dup = await c.env.DB.prepare("SELECT 1 FROM accounts WHERE mount_name = ?").bind(b.mount_name).first();
		if (dup) throw new HttpError(409, "挂载点名称已存在");
		await c.env.DB.prepare("UPDATE accounts SET mount_name = ? WHERE id = ?").bind(b.mount_name, a.id).run();
	}
	if (b.status !== undefined) {
		if (!["active", "disabled"].includes(b.status)) throw new HttpError(400, "状态不合法");
		await c.env.DB.prepare("UPDATE accounts SET status = ? WHERE id = ?").bind(b.status, a.id).run();
	}
	invalidateAccountsCache();
	log(c, "account_update", a.mount_name, b);
	return c.json({ ok: true });
});

adminRoutes.get("/accounts/:id/shared-drives", async (c) => {
	const a = await getAccount(c);
	const drive = new FsOps(c.env).vfs.drive(a);
	return c.json({ items: (await drive.sharedDrives()).drives ?? [] });
});

adminRoutes.post("/accounts/:id/root", async (c) => {
	const a = await getAccount(c);
	const b = await body<{ type: "mydrive" | "shared" | "folder"; id: string }>(c);
	const drive = new FsOps(c.env).vfs.drive({ ...a, drive_id: null });
	let rootId: string;
	let driveId: string | null = null;
	if (b.type === "shared") {
		if (!b.id) throw new HttpError(400, "请选择共享云端硬盘");
		rootId = b.id;
		driveId = b.id;
	} else if (b.type === "folder") {
		if (!b.id) throw new HttpError(400, "请输入文件夹 ID");
		const f = await drive.get(b.id, "id,mimeType,driveId");
		if (f.mimeType !== FOLDER_MIME) throw new HttpError(400, "该 ID 不是文件夹");
		rootId = f.id;
		driveId = f.driveId ?? null;
	} else {
		rootId = (await drive.get("root", "id")).id;
	}
	const db = c.env.DB;
	await db.batch([
		db
			.prepare("UPDATE accounts SET root_type = ?, root_folder_id = ?, drive_id = ?, change_token = NULL, index_token = NULL, indexed_at = NULL WHERE id = ?")
			.bind(b.type ?? "mydrive", rootId, driveId, a.id),
		db.prepare("DELETE FROM files WHERE account_id = ?").bind(a.id),
		db.prepare("DELETE FROM folder_cache WHERE account_id = ?").bind(a.id),
	]);
	log(c, "account_root", a.mount_name, { type: b.type, rootId });
	return c.json({ ok: true });
});

adminRoutes.post("/accounts/:id/clone", async (c) => {
	const a = await getAccount(c);
	const b = await body<{ mount_name: string }>(c);
	const name = (b.mount_name ?? "").trim();
	if (!MOUNT_RE.test(name)) throw new HttpError(400, "挂载点名称不合法");
	const mount = await uniqueMount(c.env.DB, name);
	const id = randomId("acc_", 8);
	await c.env.DB.prepare(
		"INSERT INTO accounts (id, email, display_name, mount_name, root_type, root_folder_id, drive_id, refresh_token_enc, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)",
	)
		.bind(id, a.email, a.display_name, mount, a.root_type, a.root_folder_id, a.drive_id, a.refresh_token_enc, Date.now())
		.run();
	log(c, "account_clone", mount, { from: a.mount_name });
	return c.json({ id, mount_name: mount });
});

adminRoutes.post("/accounts/:id/sync", async (c) => {
	const a = await getAccount(c);
	const r = await syncAccount(c.env, a, 3);
	return c.json({ ok: true, ...r });
});

adminRoutes.post("/accounts/:id/reindex", async (c) => {
	const a = await getAccount(c);
	await c.env.DB.prepare("UPDATE accounts SET index_token = NULL, indexed_at = NULL WHERE id = ?").bind(a.id).run();
	const r = await syncAccount(c.env, { ...a, index_token: null, indexed_at: null }, 3);
	log(c, "account_reindex", a.mount_name);
	return c.json({ ok: true, ...r });
});

adminRoutes.delete("/accounts/:id", async (c) => {
	const a = await getAccount(c);
	const db = c.env.DB;
	await db.batch([
		db.prepare("DELETE FROM files WHERE account_id = ?").bind(a.id),
		db.prepare("DELETE FROM folder_cache WHERE account_id = ?").bind(a.id),
		db.prepare("DELETE FROM accounts WHERE id = ?").bind(a.id),
	]);
	await coordinator(c.env, `acct:${a.id}`).invalidateToken();
	invalidateAccountsCache();
	log(c, "account_delete", a.mount_name);
	return c.json({ ok: true });
});

// ---- 开放接口凭证 ----
interface CredInput {
	name: string;
	username: string;
	protocols: string[];
	root_path: string;
	scopes: string[];
	expires_in_days: number;
	expires_at: number | null;
	ip_allowlist: string;
	daily_limit: number;
	note: string;
	revoked: boolean;
	create_root: boolean;
}

function cleanList(input: unknown, allowed: readonly string[], field: string): string {
	const list = Array.isArray(input) ? input.filter((x): x is string => typeof x === "string" && allowed.includes(x)) : [];
	if (!list.length) throw new HttpError(400, `${field} 至少选择一项`);
	return [...new Set(list)].join(",");
}

async function ensureRoot(c: Context<AppEnv>, root: string, create: boolean) {
	if (root === "/") return;
	const ops = new FsOps(c.env);
	if (await ops.vfs.resolve(root)) return;
	if (!create || splitPath(root).length < 2) throw new HttpError(400, `沙箱根目录不存在：${root}`);
	await ops.mkdir(root, true);
}

adminRoutes.get("/credentials", async (c) => {
	const { results } = await c.env.DB.prepare("SELECT * FROM credentials ORDER BY created_at DESC").all<CredentialRow>();
	const items = await Promise.all(
		results.map(async (r) => ({
			...publicCredential(r),
			requests_today: await coordinator(c.env, `cred:${r.id}`).peek("req").catch(() => 0),
		})),
	);
	return c.json({ items, scopes: ALL_SCOPES, protocols: ALL_PROTOCOLS });
});

adminRoutes.post("/credentials", async (c) => {
	const b = await body<CredInput>(c);
	const name = (b.name ?? "").trim();
	if (!name || name.length > 64) throw new HttpError(400, "请填写 1-64 字符的应用名称");
	let keyId = (b.username ?? "").trim();
	if (keyId) {
		if (!USERNAME_RE.test(keyId) || keyId.toLowerCase() === "admin") throw new HttpError(400, "用户名需为 3-64 位字母、数字或 _-@，且不能为 admin");
		if (await c.env.DB.prepare("SELECT 1 FROM credentials WHERE key_id = ?").bind(keyId).first()) throw new HttpError(409, "用户名已存在");
	} else keyId = `ak_${randomToken(12)}`;
	const protocols = cleanList(b.protocols ?? ["api"], ALL_PROTOCOLS, "协议");
	const scopes = cleanList(b.scopes ?? ["read"], ALL_SCOPES, "权限");
	const root = normalizePath(b.root_path);
	await ensureRoot(c, root, b.create_root !== false);
	const secret = `sk_${randomToken(24)}`;
	const id = randomId("cred_", 8);
	const days = Number(b.expires_in_days) || 0;
	const expiresAt = days > 0 ? Date.now() + days * 86400_000 : null;
	await c.env.DB.prepare(
		"INSERT INTO credentials (id, name, key_id, secret_hash, secret_hint, protocols, root_path, scopes, expires_at, ip_allowlist, daily_limit, revoked, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
	)
		.bind(
			id,
			name,
			keyId,
			await hashSecret(c.env, secret),
			`${secret.slice(0, 6)}…${secret.slice(-4)}`,
			protocols,
			root,
			scopes,
			expiresAt,
			(b.ip_allowlist ?? "").trim() || null,
			Math.max(0, Math.floor(Number(b.daily_limit) || 0)),
			(b.note ?? "").trim() || null,
			Date.now(),
		)
		.run();
	const row = await c.env.DB.prepare("SELECT * FROM credentials WHERE id = ?").bind(id).first<CredentialRow>();
	log(c, "credential_create", name, { keyId, root, scopes, protocols });
	return c.json({ credential: publicCredential(row!), accessKey: keyId, secretKey: secret }, 201);
});

const getCred = async (c: Context<AppEnv>) => {
	const r = await c.env.DB.prepare("SELECT * FROM credentials WHERE id = ?").bind(c.req.param("id")).first<CredentialRow>();
	if (!r) throw new HttpError(404, "凭证不存在");
	return r;
};

adminRoutes.patch("/credentials/:id", async (c) => {
	const r = await getCred(c);
	const b = await body<CredInput>(c);
	const sets: string[] = [];
	const vals: unknown[] = [];
	const set = (col: string, v: unknown) => {
		sets.push(`${col} = ?`);
		vals.push(v);
	};
	if (b.name !== undefined) set("name", b.name.trim() || r.name);
	if (b.protocols !== undefined) set("protocols", cleanList(b.protocols, ALL_PROTOCOLS, "协议"));
	if (b.scopes !== undefined) set("scopes", cleanList(b.scopes, ALL_SCOPES, "权限"));
	if (b.root_path !== undefined) {
		const root = normalizePath(b.root_path);
		await ensureRoot(c, root, b.create_root !== false);
		set("root_path", root);
	}
	if (b.ip_allowlist !== undefined) set("ip_allowlist", b.ip_allowlist.trim() || null);
	if (b.daily_limit !== undefined) set("daily_limit", Math.max(0, Math.floor(Number(b.daily_limit) || 0)));
	if (b.expires_at !== undefined) set("expires_at", b.expires_at);
	if (b.expires_in_days !== undefined) set("expires_at", Number(b.expires_in_days) > 0 ? Date.now() + Number(b.expires_in_days) * 86400_000 : null);
	if (b.note !== undefined) set("note", b.note.trim() || null);
	if (b.revoked !== undefined) set("revoked", b.revoked ? 1 : 0);
	if (sets.length) await c.env.DB.prepare(`UPDATE credentials SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, r.id).run();
	log(c, b.revoked === true ? "credential_revoke" : "credential_update", r.name, b);
	const row = await c.env.DB.prepare("SELECT * FROM credentials WHERE id = ?").bind(r.id).first<CredentialRow>();
	return c.json(publicCredential(row!));
});

adminRoutes.post("/credentials/:id/rotate", async (c) => {
	const r = await getCred(c);
	const secret = `sk_${randomToken(24)}`;
	await c.env.DB.prepare("UPDATE credentials SET secret_hash = ?, secret_hint = ? WHERE id = ?")
		.bind(await hashSecret(c.env, secret), `${secret.slice(0, 6)}…${secret.slice(-4)}`, r.id)
		.run();
	log(c, "credential_rotate", r.name);
	return c.json({ accessKey: r.key_id, secretKey: secret });
});

adminRoutes.post("/credentials/:id/reset-usage", async (c) => {
	const r = await getCred(c);
	await coordinator(c.env, `cred:${r.id}`).reset("req");
	return c.json({ ok: true });
});

adminRoutes.delete("/credentials/:id", async (c) => {
	const r = await getCred(c);
	await c.env.DB.prepare("DELETE FROM credentials WHERE id = ?").bind(r.id).run();
	log(c, "credential_delete", r.name);
	return c.json({ ok: true });
});

// ---- 审计日志 ----
adminRoutes.get("/audit", async (c) => {
	const limit = Math.min(500, Number(c.req.query("limit") ?? 100) || 100);
	const before = Number(c.req.query("before") ?? 0);
	const actor = c.req.query("actor");
	let sql = "SELECT * FROM audit_logs WHERE 1 = 1";
	const vals: unknown[] = [];
	if (before) {
		sql += " AND id < ?";
		vals.push(before);
	}
	if (actor) {
		sql += " AND actor = ?";
		vals.push(actor);
	}
	sql += " ORDER BY id DESC LIMIT ?";
	vals.push(limit);
	const { results } = await c.env.DB.prepare(sql).bind(...vals).all();
	return c.json({ items: results });
});

// ---- 密码外链分享管理 ----
adminRoutes.get("/shares", async (c) => {
	const { results } = await c.env.DB.prepare("SELECT * FROM shares ORDER BY created_at DESC").all<ShareRow>();
	const origin = new URL(c.req.url).origin;
	return c.json({
		items: results.map(({ password_hash, ...rest }) => ({
			...rest,
			hasPassword: !!password_hash,
			url: `${origin}/s/${rest.id}`,
		})),
	});
});

adminRoutes.post("/shares", async (c) => {
	const b = await body<{ path: string; password?: string; expiresInDays?: number; maxDownloads?: number }>(c);
	const path = normalizePath(b.path);
	const st = await new FsOps(c.env).stat(path);
	if (st.isDir) throw new HttpError(400, "暂仅支持对单个文件创建外链分享");
	const id = randomToken(8);
	const pwd = (b.password ?? "").trim();
	const days = Number(b.expiresInDays) || 0;
	const maxDownloads = Math.max(0, Math.floor(Number(b.maxDownloads) || 0));
	const expiresAt = days > 0 ? Date.now() + days * 86400_000 : null;
	await c.env.DB.prepare(
		"INSERT INTO shares (id, path, name, size, mime, password_hash, max_downloads, downloads, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)",
	)
		.bind(
			id,
			path,
			st.name,
			st.size,
			st.mimeType,
			pwd ? await hashSecret(c.env, pwd) : null,
			maxDownloads,
			expiresAt,
			Date.now(),
		)
		.run();
	log(c, "share_create", path, { id, hasPassword: !!pwd, maxDownloads, expiresAt });
	return c.json(
		{
			id,
			url: `${new URL(c.req.url).origin}/s/${id}`,
			hasPassword: !!pwd,
			expiresAt,
			maxDownloads,
		},
		201,
	);
});

adminRoutes.delete("/shares/:id", async (c) => {
	const id = c.req.param("id");
	await c.env.DB.prepare("DELETE FROM shares WHERE id = ?").bind(id).run();
	log(c, "share_delete", id);
	return c.json({ ok: true });
});

// ---- 回收站（查看 / 还原 / 彻底删除） ----
adminRoutes.get("/trash", async (c) => {
	const ops = new FsOps(c.env);
	const accounts = await ops.vfs.accounts();
	const items: {
		accountId: string;
		mount: string;
		id: string;
		name: string;
		mimeType: string;
		isDir: boolean;
		size: number;
		modified: string | null;
	}[] = [];
	for (const a of accounts) {
		try {
			const res = await ops.vfs.drive(a).listTrashed(100);
			for (const f of res.files) {
				items.push({
					accountId: a.id,
					mount: a.mount_name,
					id: f.id,
					name: f.name,
					mimeType: f.mimeType,
					isDir: f.mimeType === FOLDER_MIME,
					size: Number(f.size ?? 0),
					modified: f.modifiedTime ?? null,
				});
			}
		} catch (e) {
			log(c, "trash_list_error", a.mount_name, errMsg(e));
		}
	}
	return c.json({ items });
});

adminRoutes.post("/trash/restore", async (c) => {
	const b = await body<{ accountId: string; fileId: string }>(c);
	if (!b.accountId || !b.fileId) throw new HttpError(400, "缺少 accountId 或 fileId");
	const a = await c.env.DB.prepare("SELECT * FROM accounts WHERE id = ?").bind(b.accountId).first<Account>();
	if (!a) throw new HttpError(404, "存储源不存在");
	const ops = new FsOps(c.env);
	const restored = await ops.vfs.drive(a).restore(b.fileId);
	await ops.vfs.upsert([rowFromDrive(a.id, restored)]);
	log(c, "trash_restore", `/${a.mount_name}/${restored.name}`);
	return c.json({ ok: true, name: restored.name });
});

adminRoutes.delete("/trash/permanent", async (c) => {
	const accountId = c.req.query("accountId");
	const fileId = c.req.query("fileId");
	if (!accountId || !fileId) throw new HttpError(400, "缺少 accountId 或 fileId");
	const a = await c.env.DB.prepare("SELECT * FROM accounts WHERE id = ?").bind(accountId).first<Account>();
	if (!a) throw new HttpError(404, "存储源不存在");
	await new FsOps(c.env).vfs.drive(a).deletePermanently(fileId);
	log(c, "trash_delete_permanent", `${a.mount_name}:${fileId}`);
	return c.json({ ok: true });
});
