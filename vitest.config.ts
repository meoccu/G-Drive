import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
			miniflare: {
				bindings: {
					ADMIN_PASSWORD: "test-admin-password",
					MASTER_KEY: "test-master-key-32-bytes-minimum-secret",
					GOOGLE_CLIENT_ID: "test-client-id.apps.googleusercontent.com",
					GOOGLE_CLIENT_SECRET: "test-client-secret",
				},
			},
		}),
	],
});
