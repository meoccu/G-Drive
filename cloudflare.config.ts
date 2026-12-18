import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const customDomain = (
	globalThis as { process?: { env?: Record<string, string | undefined> } }
).process?.env?.CF_DOMAIN?.trim();

export default defineConfig({
	worker: {
		name: "gdrive-nas",
		compatibilityDate: "2026-11-30",
		compatibilityFlags: ["nodejs_compat"],
		...(customDomain ? { domains: [customDomain] } : {}),
		placement: { mode: "smart" },
		entrypoint,
		assets: {
			notFoundHandling: "single-page-application",
			// API、WebDAV、OAuth 回调与预签名直链必须先进入 Worker
			runWorkerFirst: ["/api/*", "/dav", "/dav/*", "/oauth/*", "/p/*"],
		},
		observability: {
			enabled: true,
			logs: { enabled: true, invocationLogs: true },
			traces: { enabled: true },
		},
		env: {
			DB: bindings.d1({ name: "gdrive-nas-db" }),
			COORDINATOR: bindings.durableObject({ worker: "gdrive-nas", exportName: "Coordinator" }),
			// 机密配置：管理员密码、主密钥（用于加密 Refresh Token 与签名）、Google OAuth 凭证
			ADMIN_PASSWORD: bindings.secret(),
			MASTER_KEY: bindings.secret(),
			GOOGLE_CLIENT_ID: bindings.secret(),
			GOOGLE_CLIENT_SECRET: bindings.secret(),
		},
		exports: {
			Coordinator: exports.durableObject({ storage: "sqlite" }),
		},
		triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })],
	},
});
