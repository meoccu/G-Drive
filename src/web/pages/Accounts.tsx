import { useEffect, useState } from "react";
import { api, fmtBytes, fmtTime, type AccountItem } from "../api";
import { IconCloud, IconCopy, IconRefresh, IconTrash } from "../components/Icons";

export function Accounts() {
	const [items, setItems] = useState<AccountItem[]>([]);
	const [redirectUri, setRedirectUri] = useState("");
	const [mountName, setMountName] = useState("gdrive");
	const [err, setErr] = useState("");
	const [toast, setToast] = useState("");
	const [busyId, setBusyId] = useState<string | null>(null);
	const [rootModal, setRootModal] = useState<{
		account: AccountItem;
		drives: { id: string; name: string }[];
		type: "mydrive" | "shared" | "folder";
		id: string;
	} | null>(null);
	const [cloneModal, setCloneModal] = useState<{ account: AccountItem; name: string } | null>(null);
	const [deleteModal, setDeleteModal] = useState<AccountItem | null>(null);

	const showToast = (t: string) => {
		setToast(t);
		setTimeout(() => setToast((prev) => (prev === t ? "" : prev)), 3000);
	};

	const load = async () => {
		setErr("");
		try {
			const r = await api<{ items: AccountItem[]; redirectUri: string }>("/api/admin/accounts");
			setItems(r.items);
			setRedirectUri(r.redirectUri);
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		}
	};

	useEffect(() => {
		const params = new URLSearchParams(window.location.search);
		const e = params.get("error");
		const ok = params.get("connected");
		if (e) setErr(e);
		if (ok) showToast(ok === "reauth" ? "已重新授权" : `已连接 /${ok}`);
		if (e || ok) window.history.replaceState({}, "", "/accounts");
		void load();
	}, []);

	const startOAuth = async (reauth?: string) => {
		setErr("");
		try {
			const r = await api<{ url: string }>("/api/admin/oauth/start", {
				method: "POST",
				body: JSON.stringify({ mount: mountName.trim() || "gdrive", reauth }),
			});
			window.location.href = r.url;
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		}
	};

	const openRootModal = async (a: AccountItem) => {
		setBusyId(a.id);
		try {
			const r = await api<{ items: { id: string; name: string }[] }>(`/api/admin/accounts/${a.id}/shared-drives`);
			setRootModal({
				account: a,
				drives: r.items,
				type: (a.root_type as "mydrive" | "shared" | "folder") || "mydrive",
				id: a.drive_id ?? a.root_folder_id,
			});
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		} finally {
			setBusyId(null);
		}
	};

	const saveRoot = async () => {
		if (!rootModal) return;
		try {
			await api(`/api/admin/accounts/${rootModal.account.id}/root`, {
				method: "POST",
				body: JSON.stringify({ type: rootModal.type, id: rootModal.id }),
			});
			showToast(`已更新 /${rootModal.account.mount_name} 的挂载根目录`);
			setRootModal(null);
			await load();
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		}
	};

	const doAction = async (id: string, path: string, label: string, body?: object, method = "POST") => {
		setBusyId(id);
		setErr("");
		try {
			await api(path, { method, body: body ? JSON.stringify(body) : undefined });
			showToast(label);
			await load();
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		} finally {
			setBusyId(null);
		}
	};

	return (
		<div>
			<div className="page-header">
				<div>
					<h1 className="page-title">云盘管理</h1>
					<div className="page-desc">连接 Google Drive 个人盘、团队盘或指定目录</div>
				</div>
			</div>

			{err && <div className="alert alert-err">{err}</div>}

			<div className="panel">
				<div className="section-head" style={{ borderBottom: "none", marginBottom: 8, paddingBottom: 0 }}>
					<h2 className="section-title">连接新云盘</h2>
				</div>
				<div className="row" style={{ alignItems: "flex-end" }}>
					<div style={{ width: 220 }}>
						<label style={{ display: "block", fontSize: 12, color: "var(--muted)", marginBottom: 4 }}>
							挂载名称（路径为 /&lt;名称&gt;）
						</label>
						<input className="input" value={mountName} onChange={(e) => setMountName(e.target.value)} placeholder="gdrive" />
					</div>
					<button className="btn btn-primary" onClick={() => void startOAuth()}>
						<IconCloud size={15} />
						授权连接 Google Drive
					</button>
				</div>
				{redirectUri && (
					<div style={{ marginTop: 12, fontSize: 12, color: "var(--muted)" }}>
						<div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
							<span>OAuth 重定向 URI（在 Google Cloud Console 填写）</span>
							<button
								className="btn btn-ghost btn-sm"
								onClick={() => {
									void navigator.clipboard.writeText(redirectUri);
									showToast("已复制重定向 URI");
								}}
							>
								<IconCopy size={13} />
								复制
							</button>
						</div>
						<div className="code-block">{redirectUri}</div>
					</div>
				)}
			</div>

			<div className="section">
				<div className="section-head">
					<h2 className="section-title">已连接云盘（{items.length}）</h2>
				</div>
				{items.length === 0 ? (
					<div style={{ color: "var(--muted)", padding: "12px 0" }}>暂无已连接的云盘</div>
				) : (
					<table className="table">
						<thead>
							<tr>
								<th>挂载路径</th>
								<th>账号 / 类型</th>
								<th>空间</th>
								<th>同步时间</th>
								<th style={{ textAlign: "right" }}>操作</th>
							</tr>
						</thead>
						<tbody>
							{items.map((a) => (
								<tr key={a.id}>
									<td>
										<div className="row" style={{ gap: 6 }}>
											<strong>/{a.mount_name}</strong>
											{a.status === "error" && <span className="tag tag-err">异常</span>}
											{a.status === "disabled" && <span className="tag tag-warn">已停用</span>}
										</div>
										{a.last_error && <div style={{ fontSize: 12, color: "var(--danger)", marginTop: 3 }}>{a.last_error}</div>}
									</td>
									<td>
										<div>{a.email ?? "—"}</div>
										<div style={{ fontSize: 12, color: "var(--muted)" }}>
											{a.root_type === "shared"
												? `团队盘 (${a.drive_id})`
												: a.root_type === "folder"
													? `目录 (${a.root_folder_id})`
													: "我的云端硬盘"}
										</div>
									</td>
									<td style={{ fontSize: 12.5, color: "var(--muted)" }}>
										{a.quota_total ? `${fmtBytes(a.quota_used)} / ${fmtBytes(a.quota_total)}` : "团队盘"}
									</td>
									<td style={{ fontSize: 12.5, color: "var(--muted)" }}>{fmtTime(a.last_sync_at)}</td>
									<td style={{ textAlign: "right" }}>
										<div className="row" style={{ justifyContent: "flex-end" }}>
											<button
												className="btn btn-sm"
												disabled={busyId === a.id}
												onClick={() => void doAction(a.id, `/api/admin/accounts/${a.id}/sync`, `已同步 /${a.mount_name}`)}
											>
												<IconRefresh size={13} />
												同步
											</button>
											<button className="btn btn-sm" disabled={busyId === a.id} onClick={() => void openRootModal(a)}>
												切换目录
											</button>
											<button
												className="btn btn-sm"
												disabled={busyId === a.id}
												onClick={() => setCloneModal({ account: a, name: `${a.mount_name}-team` })}
											>
												克隆挂载
											</button>
											<button className="btn btn-sm" onClick={() => void startOAuth(a.id)}>
												重新授权
											</button>
											<button className="btn btn-sm btn-danger" disabled={busyId === a.id} onClick={() => setDeleteModal(a)}>
												<IconTrash size={13} />
												移除
											</button>
										</div>
									</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
			</div>

			{rootModal && (
				<div className="modal-mask" onClick={() => setRootModal(null)}>
					<div className="modal" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="modal-title">切换 /{rootModal.account.mount_name} 挂载目录</h3>
							<button className="btn btn-sm btn-ghost" onClick={() => setRootModal(null)}>
								关闭
							</button>
						</div>
						<div className="field">
							<label>挂载类型</label>
							<select
								className="select"
								value={rootModal.type}
								onChange={(e) => setRootModal({ ...rootModal, type: e.target.value as "mydrive" | "shared" | "folder" })}
							>
								<option value="mydrive">我的云端硬盘</option>
								<option value="shared">共享团队盘</option>
								<option value="folder">指定文件夹 ID</option>
							</select>
						</div>
						{rootModal.type === "shared" && (
							<div className="field">
								<label>选择团队盘</label>
								<select className="select" value={rootModal.id} onChange={(e) => setRootModal({ ...rootModal, id: e.target.value })}>
									<option value="">请选择…</option>
									{rootModal.drives.map((d) => (
										<option key={d.id} value={d.id}>
											{d.name} ({d.id})
										</option>
									))}
								</select>
							</div>
						)}
						{rootModal.type === "folder" && (
							<div className="field">
								<label>Google Drive 文件夹 ID</label>
								<input
									className="input"
									value={rootModal.id}
									onChange={(e) => setRootModal({ ...rootModal, id: e.target.value })}
									placeholder="输入文件夹 ID"
								/>
							</div>
						)}
						<div className="row" style={{ justifyContent: "flex-end", marginTop: 16 }}>
							<button className="btn" onClick={() => setRootModal(null)}>
								取消
							</button>
							<button className="btn btn-primary" onClick={() => void saveRoot()}>
								保存
							</button>
						</div>
					</div>
				</div>
			)}

			{cloneModal && (
				<div className="modal-mask" onClick={() => setCloneModal(null)}>
					<div className="modal" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="modal-title">克隆挂载点</h3>
							<button className="btn btn-sm btn-ghost" onClick={() => setCloneModal(null)}>
								关闭
							</button>
						</div>
						<form
							onSubmit={(e) => {
								e.preventDefault();
								const n = cloneModal.name.trim();
								if (!n) return;
								const acc = cloneModal.account;
								setCloneModal(null);
								void doAction(acc.id, `/api/admin/accounts/${acc.id}/clone`, `已创建 /${n}`, { mount_name: n });
							}}
						>
							<div className="field">
								<label>新挂载点名称（复用同一账号授权，创建后可切换为团队盘或子目录）</label>
								<input
									className="input"
									autoFocus
									required
									value={cloneModal.name}
									onChange={(e) => setCloneModal({ ...cloneModal, name: e.target.value })}
								/>
							</div>
							<div className="row" style={{ justifyContent: "flex-end", marginTop: 16 }}>
								<button className="btn" type="button" onClick={() => setCloneModal(null)}>
									取消
								</button>
								<button className="btn btn-primary" type="submit">
									创建
								</button>
							</div>
						</form>
					</div>
				</div>
			)}

			{deleteModal && (
				<div className="modal-mask" onClick={() => setDeleteModal(null)}>
					<div className="modal" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="modal-title">移除云盘</h3>
						</div>
						<p style={{ margin: "0 0 18px", color: "var(--muted)", fontSize: 13.5 }}>
							确定移除挂载点 <strong>/{deleteModal.mount_name}</strong> 吗？该操作仅解除连接，不会删除 Google Drive 中的任何文件。
						</p>
						<div className="row" style={{ justifyContent: "flex-end" }}>
							<button className="btn" onClick={() => setDeleteModal(null)}>
								取消
							</button>
							<button
								className="btn btn-danger"
								onClick={() => {
									const acc = deleteModal;
									setDeleteModal(null);
									void doAction(acc.id, `/api/admin/accounts/${acc.id}`, `已移除 /${acc.mount_name}`, undefined, "DELETE");
								}}
							>
								确认移除
							</button>
						</div>
					</div>
				</div>
			)}

			{toast && <div className="toast">{toast}</div>}
		</div>
	);
}
