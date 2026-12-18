import { useEffect, useState } from "react";
import { api, fmtBytes, fmtTime } from "../api";
import { IconCopy, IconLock, IconRefresh, IconTrash } from "../components/Icons";

interface ShareItem {
	id: string;
	path: string;
	name: string;
	size: number;
	mime: string;
	hasPassword: boolean;
	max_downloads: number;
	downloads: number;
	expires_at: number | null;
	created_at: number;
	url: string;
}

export function Shares() {
	const [items, setItems] = useState<ShareItem[]>([]);
	const [err, setErr] = useState("");
	const [toast, setToast] = useState("");
	const [loading, setLoading] = useState(false);
	const [revokeTarget, setRevokeTarget] = useState<ShareItem | null>(null);

	const showToast = (t: string) => {
		setToast(t);
		setTimeout(() => setToast((prev) => (prev === t ? "" : prev)), 3000);
	};

	const load = async () => {
		setLoading(true);
		setErr("");
		try {
			const r = await api<{ items: ShareItem[] }>("/api/admin/shares");
			setItems(r.items);
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		void load();
	}, []);

	const confirmRevoke = async () => {
		if (!revokeTarget) return;
		const target = revokeTarget;
		setRevokeTarget(null);
		try {
			await api(`/api/admin/shares/${target.id}`, { method: "DELETE" });
			showToast(`已撤销：${target.name}`);
			await load();
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		}
	};

	return (
		<div>
			<div className="page-header">
				<div>
					<h1 className="page-title">外链分享</h1>
					<div className="page-desc">管理已创建的公开文件链接，可在「文件」页面为任意文件创建分享</div>
				</div>
				<button className="btn" onClick={() => void load()} disabled={loading}>
					<IconRefresh size={14} />
					刷新
				</button>
			</div>

			{err && <div className="alert alert-err">{err}</div>}

			<div className="section">
				<div className="section-head">
					<h2 className="section-title">分享列表（{items.length}）</h2>
				</div>
				{items.length === 0 ? (
					<div style={{ color: "var(--muted)", padding: "12px 0" }}>暂无外链分享</div>
				) : (
					<table className="table">
						<thead>
							<tr>
								<th>文件</th>
								<th>访问方式</th>
								<th>下载次数</th>
								<th>过期时间</th>
								<th style={{ textAlign: "right" }}>操作</th>
							</tr>
						</thead>
						<tbody>
							{items.map((s) => {
								const expired = !!(s.expires_at && s.expires_at < Date.now());
								const exhausted = s.max_downloads > 0 && s.downloads >= s.max_downloads;
								return (
									<tr key={s.id}>
										<td>
											<div className="row" style={{ gap: 6 }}>
												<strong>{s.name}</strong>
												{expired && <span className="tag tag-err">已过期</span>}
												{exhausted && <span className="tag tag-err">次数用尽</span>}
											</div>
											<div style={{ fontSize: 12, color: "var(--muted)" }}>
												{s.path} · {fmtBytes(s.size)}
											</div>
										</td>
										<td style={{ fontSize: 12.5, color: "var(--muted)" }}>
											{s.hasPassword ? (
												<span className="row" style={{ gap: 4 }}>
													<IconLock size={13} />
													提取码保护
												</span>
											) : (
												"免密访问"
											)}
										</td>
										<td style={{ fontSize: 13 }}>
											{s.downloads}
											{s.max_downloads > 0 ? ` / ${s.max_downloads}` : ""}
										</td>
										<td style={{ fontSize: 12.5, color: "var(--muted)" }}>{s.expires_at ? fmtTime(s.expires_at) : "永久"}</td>
										<td style={{ textAlign: "right" }}>
											<div className="row" style={{ justifyContent: "flex-end" }}>
												<button
													className="btn btn-sm"
													onClick={() => {
														void navigator.clipboard.writeText(s.url);
														showToast("已复制链接");
													}}
												>
													<IconCopy size={13} />
													复制
												</button>
												<a className="btn btn-sm" href={s.url} target="_blank" rel="noreferrer">
													打开
												</a>
												<button className="btn btn-sm btn-danger" onClick={() => setRevokeTarget(s)}>
													<IconTrash size={13} />
													撤销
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

			{revokeTarget && (
				<div className="modal-mask" onClick={() => setRevokeTarget(null)}>
					<div className="modal" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="modal-title">撤销分享</h3>
						</div>
						<p style={{ margin: "0 0 18px", color: "var(--muted)", fontSize: 13.5 }}>
							确定撤销「{revokeTarget.name}」的分享链接吗？撤销后访客将无法继续访问。
						</p>
						<div className="row" style={{ justifyContent: "flex-end" }}>
							<button className="btn" onClick={() => setRevokeTarget(null)}>
								取消
							</button>
							<button className="btn btn-danger" onClick={() => void confirmRevoke()}>
								确认撤销
							</button>
						</div>
					</div>
				</div>
			)}

			{toast && <div className="toast">{toast}</div>}
		</div>
	);
}
