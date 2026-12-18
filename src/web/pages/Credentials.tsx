import { useEffect, useState } from "react";
import { api, fmtTime, type CredentialItem } from "../api";
import { IconCopy, IconPlus, IconTrash } from "../components/Icons";

interface SecretBundle {
	name: string;
	accessKey: string;
	secretKey: string;
	protocols: string[];
	rootPath: string;
}

const SCOPE_LABEL: Record<string, string> = {
	read: "读取",
	write: "写入",
	delete: "删除",
	share: "生成直链",
};

export function Credentials() {
	const [items, setItems] = useState<CredentialItem[]>([]);
	const [err, setErr] = useState("");
	const [toast, setToast] = useState("");
	const [showCreate, setShowCreate] = useState(false);
	const [secretModal, setSecretModal] = useState<SecretBundle | null>(null);
	const [exportTab, setExportTab] = useState<"env" | "curl" | "webdav" | "json">("env");
	const [confirmAction, setConfirmAction] = useState<{ kind: "rotate" | "delete"; item: CredentialItem } | null>(null);

	const [name, setName] = useState("");
	const [username, setUsername] = useState("");
	const [protocols, setProtocols] = useState<string[]>(["api", "webdav"]);
	const [scopes, setScopes] = useState<string[]>(["read", "write"]);
	const [rootPath, setRootPath] = useState("/");
	const [createRoot, setCreateRoot] = useState(true);
	const [expiresDays, setExpiresDays] = useState("0");
	const [dailyLimit, setDailyLimit] = useState("0");
	const [ipAllowlist, setIpAllowlist] = useState("");
	const [note, setNote] = useState("");

	const showToast = (t: string) => {
		setToast(t);
		setTimeout(() => setToast((prev) => (prev === t ? "" : prev)), 3000);
	};

	const load = async () => {
		setErr("");
		try {
			const r = await api<{ items: CredentialItem[] }>("/api/admin/credentials");
			setItems(r.items);
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		}
	};

	useEffect(() => {
		void load();
	}, []);

	const toggle = (list: string[], val: string, setter: (v: string[]) => void) => {
		setter(list.includes(val) ? list.filter((x) => x !== val) : [...list, val]);
	};

	const onCreate = async (e: React.FormEvent) => {
		e.preventDefault();
		setErr("");
		try {
			const r = await api<{ credential: CredentialItem; accessKey: string; secretKey: string }>("/api/admin/credentials", {
				method: "POST",
				body: JSON.stringify({
					name,
					username: username.trim() || undefined,
					protocols,
					scopes,
					root_path: rootPath.trim() || "/",
					create_root: createRoot,
					expires_in_days: Number(expiresDays) || 0,
					daily_limit: Number(dailyLimit) || 0,
					ip_allowlist: ipAllowlist.trim(),
					note: note.trim(),
				}),
			});
			setShowCreate(false);
			setSecretModal({
				name: r.credential.name,
				accessKey: r.accessKey,
				secretKey: r.secretKey,
				protocols: r.credential.protocols,
				rootPath: r.credential.root_path,
			});
			setExportTab("env");
			setName("");
			setUsername("");
			setNote("");
			await load();
		} catch (e2) {
			setErr(e2 instanceof Error ? e2.message : String(e2));
		}
	};

	const executeConfirm = async () => {
		if (!confirmAction) return;
		const { kind, item } = confirmAction;
		setConfirmAction(null);
		try {
			if (kind === "rotate") {
				const r = await api<{ accessKey: string; secretKey: string }>(`/api/admin/credentials/${item.id}/rotate`, {
					method: "POST",
				});
				setSecretModal({
					name: item.name,
					accessKey: r.accessKey,
					secretKey: r.secretKey,
					protocols: item.protocols,
					rootPath: item.root_path,
				});
			} else {
				await api(`/api/admin/credentials/${item.id}`, { method: "DELETE" });
				showToast(`已删除凭证：${item.name}`);
			}
			await load();
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		}
	};

	const onToggleRevoke = async (c: CredentialItem) => {
		try {
			await api(`/api/admin/credentials/${c.id}`, {
				method: "PATCH",
				body: JSON.stringify({ revoked: !c.revoked }),
			});
			showToast(c.revoked ? `已恢复：${c.name}` : `已吊销：${c.name}`);
			await load();
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		}
	};

	const origin = window.location.origin;

	const exportSnippet = (b: SecretBundle) => {
		const bearer = `${b.accessKey}.${b.secretKey}`;
		if (exportTab === "env") {
			return [
				`# ${b.name} (${b.rootPath})`,
				`NAS_ENDPOINT=${origin}/api/v1`,
				`NAS_ACCESS_KEY=${b.accessKey}`,
				`NAS_SECRET_KEY=${b.secretKey}`,
				`NAS_BEARER_TOKEN=${bearer}`,
				`NAS_WEBDAV_URL=${origin}/dav/`,
				`NAS_WEBDAV_USER=${b.accessKey}`,
				`NAS_WEBDAV_PASS=${b.secretKey}`,
			].join("\n");
		}
		if (exportTab === "curl") {
			return [
				`curl -H "Authorization: Bearer ${bearer}" "${origin}/api/v1/whoami"`,
				`curl -H "X-Access-Key: ${b.accessKey}" -H "X-Secret-Key: ${b.secretKey}" "${origin}/api/v1/fs/list?path=/"`,
				`curl -X PUT -H "Authorization: Bearer ${bearer}" --data-binary @./demo.txt "${origin}/api/v1/fs/upload?path=/demo.txt"`,
			].join("\n\n");
		}
		if (exportTab === "webdav") {
			return [
				`服务器地址：${origin}/dav/`,
				`用户名：${b.accessKey}`,
				`密码：${b.secretKey}`,
				`根目录：${b.rootPath}`,
			].join("\n");
		}
		return JSON.stringify(
			{
				name: b.name,
				apiEndpoint: `${origin}/api/v1`,
				webdavUrl: `${origin}/dav/`,
				accessKey: b.accessKey,
				secretKey: b.secretKey,
				bearerToken: bearer,
				rootPath: b.rootPath,
				protocols: b.protocols,
			},
			null,
			2,
		);
	};

	return (
		<div>
			<div className="page-header">
				<div>
					<h1 className="page-title">访问凭证</h1>
					<div className="page-desc">为其他应用或 WebDAV 客户端生成独立账密与目录隔离权限</div>
				</div>
				<div className="row">
					<a className="btn" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
						接口文档 (OpenAPI)
					</a>
					<button className="btn btn-primary" onClick={() => setShowCreate(true)}>
						<IconPlus size={14} />
						新建凭证
					</button>
				</div>
			</div>

			{err && <div className="alert alert-err">{err}</div>}

			<div className="section">
				<div className="section-head">
					<h2 className="section-title">已签发凭证（{items.length}）</h2>
				</div>
				{items.length === 0 ? (
					<div style={{ color: "var(--muted)", padding: "12px 0" }}>暂无凭证，点击右上角「新建凭证」创建。</div>
				) : (
					<table className="table">
						<thead>
							<tr>
								<th>名称 / 账号</th>
								<th>协议与权限</th>
								<th>目录范围</th>
								<th>调用统计</th>
								<th>有效期</th>
								<th style={{ textAlign: "right" }}>操作</th>
							</tr>
						</thead>
						<tbody>
							{items.map((c) => {
								const expired = !!(c.expires_at && c.expires_at < Date.now());
								return (
									<tr key={c.id}>
										<td>
											<div className="row" style={{ gap: 6 }}>
												<strong>{c.name}</strong>
												{c.revoked && <span className="tag tag-err">已吊销</span>}
												{!c.revoked && expired && <span className="tag tag-err">已过期</span>}
											</div>
											<div style={{ fontSize: 12, color: "var(--muted)", fontFamily: "monospace" }}>
												{c.key_id} · {c.secret_hint}
											</div>
											{c.note && <div style={{ fontSize: 12, color: "var(--muted)" }}>{c.note}</div>}
										</td>
										<td>
											<div className="row" style={{ gap: 4 }}>
												{c.protocols.map((p) => (
													<span key={p} className="tag">
														{p === "api" ? "API" : "WebDAV"}
													</span>
												))}
												{c.scopes.map((s) => (
													<span key={s} className="tag">
														{SCOPE_LABEL[s] ?? s}
													</span>
												))}
											</div>
										</td>
										<td style={{ fontFamily: "monospace", fontSize: 12.5 }}>{c.root_path}</td>
										<td style={{ fontSize: 12.5 }}>
											<div>
												今日 {c.requests_today}
												{c.daily_limit > 0 ? ` / ${c.daily_limit}` : ""}
											</div>
											<div style={{ color: "var(--muted)" }}>累计 {c.request_count}</div>
										</td>
										<td style={{ fontSize: 12.5, color: "var(--muted)" }}>{c.expires_at ? fmtTime(c.expires_at) : "永久"}</td>
										<td style={{ textAlign: "right" }}>
											<div className="row" style={{ justifyContent: "flex-end" }}>
												<button className="btn btn-sm" onClick={() => setConfirmAction({ kind: "rotate", item: c })}>
													轮换密钥
												</button>
												<button className="btn btn-sm" onClick={() => void onToggleRevoke(c)}>
													{c.revoked ? "恢复" : "吊销"}
												</button>
												<button className="btn btn-sm btn-danger" onClick={() => setConfirmAction({ kind: "delete", item: c })}>
													<IconTrash size={13} />
													删除
												</button>
											</div>
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				)}
			</div>

			{showCreate && (
				<div className="modal-mask" onClick={() => setShowCreate(false)}>
					<div className="modal" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="modal-title">新建访问凭证</h3>
							<button className="btn btn-sm btn-ghost" onClick={() => setShowCreate(false)}>
								关闭
							</button>
						</div>
						<form onSubmit={(e) => void onCreate(e)}>
							<div className="field">
								<label>名称</label>
								<input
									className="input"
									required
									autoFocus
									value={name}
									onChange={(e) => setName(e.target.value)}
									placeholder="例如：博客图床 / Infuse / 备份脚本"
								/>
							</div>
							<div className="field">
								<label>自定义用户名（可选，留空自动生成）</label>
								<input
									className="input"
									value={username}
									onChange={(e) => setUsername(e.target.value)}
									placeholder="3-64 位字母、数字或 _-@"
								/>
							</div>
							<div className="field">
								<label>开放协议</label>
								<div className="checkbox-group">
									<label>
										<input type="checkbox" checked={protocols.includes("api")} onChange={() => toggle(protocols, "api", setProtocols)} />
										REST API
									</label>
									<label>
										<input type="checkbox" checked={protocols.includes("webdav")} onChange={() => toggle(protocols, "webdav", setProtocols)} />
										WebDAV
									</label>
								</div>
							</div>
							<div className="field">
								<label>权限</label>
								<div className="checkbox-group">
									{Object.entries(SCOPE_LABEL).map(([k, label]) => (
										<label key={k}>
											<input type="checkbox" checked={scopes.includes(k)} onChange={() => toggle(scopes, k, setScopes)} />
											{label}
										</label>
									))}
								</div>
							</div>
							<div className="field">
								<label>沙箱根目录</label>
								<input className="input" value={rootPath} onChange={(e) => setRootPath(e.target.value)} placeholder="/ 或 /gdrive/apps" />
								<label style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 6, color: "var(--text)" }}>
									<input type="checkbox" checked={createRoot} onChange={(e) => setCreateRoot(e.target.checked)} />
									目录不存在时自动创建
								</label>
							</div>
							<div className="row">
								<div className="field" style={{ flex: 1 }}>
									<label>有效期（天，0 为永久）</label>
									<input className="input" type="number" min="0" value={expiresDays} onChange={(e) => setExpiresDays(e.target.value)} />
								</div>
								<div className="field" style={{ flex: 1 }}>
									<label>日请求上限（0 为不限）</label>
									<input className="input" type="number" min="0" value={dailyLimit} onChange={(e) => setDailyLimit(e.target.value)} />
								</div>
							</div>
							<div className="field">
								<label>IP 白名单（可选，逗号分隔）</label>
								<input className="input" value={ipAllowlist} onChange={(e) => setIpAllowlist(e.target.value)} placeholder="1.2.3.4, 10.0.0.0/24" />
							</div>
							<div className="field">
								<label>备注（可选）</label>
								<input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
							</div>
							<div className="row" style={{ justifyContent: "flex-end", marginTop: 16 }}>
								<button className="btn" type="button" onClick={() => setShowCreate(false)}>
									取消
								</button>
								<button className="btn btn-primary" type="submit">
									生成凭证
								</button>
							</div>
						</form>
					</div>
				</div>
			)}

			{confirmAction && (
				<div className="modal-mask" onClick={() => setConfirmAction(null)}>
					<div className="modal" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="modal-title">{confirmAction.kind === "rotate" ? "轮换密钥" : "删除凭证"}</h3>
						</div>
						<p style={{ margin: "0 0 18px", color: "var(--muted)", fontSize: 13.5 }}>
							{confirmAction.kind === "rotate"
								? `确定为「${confirmAction.item.name}」重新生成 Secret Key 吗？旧密钥将立即失效。`
								: `确定永久删除凭证「${confirmAction.item.name}」吗？`}
						</p>
						<div className="row" style={{ justifyContent: "flex-end" }}>
							<button className="btn" onClick={() => setConfirmAction(null)}>
								取消
							</button>
							<button className="btn btn-danger" onClick={() => void executeConfirm()}>
								确认
							</button>
						</div>
					</div>
				</div>
			)}

			{secretModal && (
				<div className="modal-mask">
					<div className="modal modal-lg">
						<div className="modal-head">
							<h3 className="modal-title">凭证已生成：{secretModal.name}</h3>
							<button className="btn btn-sm" onClick={() => setSecretModal(null)}>
								完成
							</button>
						</div>
						<div className="alert alert-warn">Secret Key 仅展示这一次，请立即保存。</div>

						<div className="tabs">
							{(
								[
									["env", ".env"],
									["curl", "cURL"],
									["webdav", "WebDAV"],
									["json", "JSON"],
								] as const
							).map(([k, label]) => (
								<button key={k} className={`tab ${exportTab === k ? "active" : ""}`} onClick={() => setExportTab(k)}>
									{label}
								</button>
							))}
						</div>

						<div className="code-block">{exportSnippet(secretModal)}</div>

						<div className="row" style={{ justifyContent: "flex-end", marginTop: 14 }}>
							<button
								className="btn btn-primary"
								onClick={() => {
									void navigator.clipboard.writeText(exportSnippet(secretModal));
									showToast("已复制到剪贴板");
								}}
							>
								<IconCopy size={14} />
								复制配置
							</button>
						</div>
					</div>
				</div>
			)}

			{toast && <div className="toast">{toast}</div>}
		</div>
	);
}
