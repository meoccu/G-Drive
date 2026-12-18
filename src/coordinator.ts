import { DurableObject } from "cloudflare:workers";
import { refreshAccessToken } from "./drive";
import { decryptText, errMsg, log } from "./lib/util";

type CachedToken = { token: string; exp: number };

const today = () => new Date().toISOString().slice(0, 10);

/**
 * 强一致性协调器（每个存储源 / 凭证一个实例）：
 * - OAuth Access Token 单飞刷新，避免并发请求重复刷新被 Google 风控
 * - 按天计数：上传字节数（750GB/天预警）、凭证请求次数（限流）
 */
export class Coordinator extends DurableObject<Env> {
	private inflight: Promise<CachedToken> | null = null;

	async getAccessToken(accountId: string, force = false): Promise<string> {
		if (!force) {
			const t = await this.ctx.storage.get<CachedToken>("tok");
			if (t && t.exp - Date.now() > 120_000) return t.token;
		}
		if (!this.inflight) {
			this.inflight = this.refresh(accountId).finally(() => {
				this.inflight = null;
			});
		}
		return (await this.inflight).token;
	}

	async invalidateToken(): Promise<void> {
		await this.ctx.storage.delete("tok");
	}

	private async refresh(accountId: string): Promise<CachedToken> {
		const row = await this.env.DB.prepare("SELECT refresh_token_enc FROM accounts WHERE id = ?")
			.bind(accountId)
			.first<{ refresh_token_enc: string }>();
		if (!row) throw new Error("存储源不存在");
		const refreshToken = await decryptText(this.env.MASTER_KEY, row.refresh_token_enc);
		try {
			const r = await refreshAccessToken(this.env, refreshToken);
			const tok = { token: r.access_token, exp: Date.now() + r.expires_in * 1000 };
			await this.ctx.storage.put("tok", tok);
			await this.env.DB.prepare(
				"UPDATE accounts SET status = 'active', last_error = NULL WHERE id = ? AND status = 'error'",
			)
				.bind(accountId)
				.run();
			return tok;
		} catch (e) {
			log("error", "token_refresh_failed", { accountId, error: errMsg(e) });
			await this.env.DB.prepare("UPDATE accounts SET status = 'error', last_error = ? WHERE id = ? AND status != 'disabled'")
				.bind(`授权刷新失败：${errMsg(e)}`, accountId)
				.run();
			throw e;
		}
	}

	async incr(counter: string, by = 1): Promise<number> {
		const key = `${counter}:${today()}`;
		const v = ((await this.ctx.storage.get<number>(key)) ?? 0) + by;
		await this.ctx.storage.put(key, v);
		return v;
	}

	async peek(counter: string): Promise<number> {
		return (await this.ctx.storage.get<number>(`${counter}:${today()}`)) ?? 0;
	}

	async hit(counter: string, limit: number): Promise<{ allowed: boolean; count: number }> {
		const cur = await this.peek(counter);
		if (limit > 0 && cur >= limit) return { allowed: false, count: cur };
		return { allowed: true, count: await this.incr(counter) };
	}

	async reset(counter: string): Promise<void> {
		await this.ctx.storage.delete(`${counter}:${today()}`);
	}
}
