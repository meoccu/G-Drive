import { Hono } from "hono";
import { cors } from "hono/cors";
import { isAdmin, missingSecrets, type AppEnv } from "./auth";
import { HttpError, errMsg, log } from "./lib/util";
import { adminRoutes, authRoutes, oauthRoutes } from "./routes/admin";
import { openRoutes } from "./routes/open";
import { presignRoutes } from "./routes/presign";
import { shareRoutes } from "./routes/share";
import { webdavRoutes } from "./routes/webdav";
import { ensureSchema } from "./schema";
import { runScheduled } from "./sync";

export { Coordinator } from "./coordinator";

const app = new Hono<AppEnv>();

// 开放接口与预签名直链允许外部项目跨域调用
app.use(
	"/api/v1/*",
	cors({
		origin: "*",
		allowMethods: ["GET", "POST", "PUT", "DELETE", "HEAD", "OPTIONS"],
		allowHeaders: ["Authorization", "Content-Type", "X-Access-Key", "X-Secret-Key", "Range", "X-Expected-Entity-Length"],
	}),
);
app.use(
	"/p/*",
	cors({
		origin: "*",
		allowMethods: ["GET", "PUT", "HEAD", "OPTIONS"],
		allowHeaders: ["Content-Type", "Range"],
	}),
);

// 确保 D1 表结构已就绪
app.use("*", async (c, next) => {
	await ensureSchema(c.env.DB);
	await next();
});

app.get("/api/health", async (c) => {
	const missing = missingSecrets(c.env);
	return c.json({
		ok: missing.length === 0,
		configured: missing.length === 0,
		missing,
		authenticated: missing.length === 0 ? await isAdmin(c) : false,
		time: new Date().toISOString(),
	});
});

app.route("/api/auth", authRoutes);
app.route("/api/admin", adminRoutes);
app.route("/api/v1", openRoutes);
app.route("/api/share", shareRoutes);
app.route("/oauth", oauthRoutes);
app.route("/p", presignRoutes);
app.route("/dav", webdavRoutes);

app.onError((err, c) => {
	if (err instanceof HttpError) {
		return c.json({ error: err.message, code: err.code }, err.status as 400);
	}
	log("error", "unhandled_error", { path: c.req.path, method: c.req.method, error: errMsg(err) });
	return c.json({ error: "服务器内部错误" }, 500);
});

app.notFound((c) => c.json({ error: "接口不存在" }, 404));

export default {
	fetch: app.fetch,
	async scheduled(_controller, env, ctx) {
		await ensureSchema(env.DB);
		ctx.waitUntil(runScheduled(env));
	},
} satisfies ExportedHandler<Env>;
