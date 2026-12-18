import { useEffect, useState } from "react";
import { api, fmtBytes, fmtTime, type DashboardData } from "../api";
import { IconPlus, IconRefresh } from "../components/Icons";

export function Dashboard({ onNavigate }: { onNavigate: (tab: string) => void }) {
	const [data, setData] = useState<DashboardData | null>(null);
	const [err, setErr] = useState("");
	const [loading, setLoading] = useState(true);

	const load = async () => {
		setLoading(true);
		setErr("");
		try {
			setData(await api<DashboardData>("/api/admin/dashboard"));
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		void load();
	}, []);

	if (loading && !data) return <div style={{ color: "var(--muted)" }}>正在加载…</div>;
	if (err) return <div className="alert alert-err">{err}</div>;
	if (!data) return null;

	const totalQuota = data.accounts.reduce((s, a) => s + (a.quota_total ?? 0), 0);
	const totalUsed = data.accounts.reduce((s, a) => s + (a.quota_used ?? 0), 0);
	const totalToday = data.accounts.reduce((s, a) => s + (a.uploaded_today ?? 0), 0);

	return (
		<div>
			<div className="page-header">
				<div>
					<h1 className="page-title">存储概览</h1>
					<div className="page-desc">已挂载云盘空间、索引文件与外部访问摘要</div>
				</div>
				<div className="row">
					<button className="btn" onClick={() => void load()} disabled={loading}>
						<IconRefresh size={14} />
						刷新
					</button>
					<button className="btn btn-primary" onClick={() => onNavigate("credentials")}>
						<IconPlus size={14} />
						新建凭证
					</button>
				</div>
			</div>

			<div className="metrics-strip">
				<div className="metric-cell">
					<div className="metric-label">已挂载云盘</div>
					<div className="metric-value">{data.accounts.length}</div>
					<div className="metric-sub">
						已用 {fmtBytes(totalUsed)} / {totalQuota ? fmtBytes(totalQuota) : "团队盘"}
					</div>
				</div>
				<div className="metric-cell">
					<div className="metric-label">已索引文件</div>
					<div className="metric-value">{data.index.files.toLocaleString()}</div>
					<div className="metric-sub">总计 {fmtBytes(data.index.bytes)}</div>
				</div>
				<div className="metric-cell">
					<div className="metric-label">今日上传</div>
					<div className="metric-value">{fmtBytes(totalToday)}</div>
					<div className="metric-sub">单盘日上限 {fmtBytes(data.dailyUploadLimit)}</div>
				</div>
				<div className="metric-cell">
					<div className="metric-label">访问凭证</div>
					<div className="metric-value">
						{data.credentials.active} / {data.credentials.total}
					</div>
					<div className="metric-sub">累计调用 {data.credentials.requests.toLocaleString()} 次</div>
				</div>
			</div>

			<div className="section">
				<div className="section-head">
					<h2 className="section-title">云盘状态</h2>
					<button className="btn btn-sm" onClick={() => onNavigate("accounts")}>
						管理云盘
					</button>
				</div>
				{data.accounts.length === 0 ? (
					<div style={{ color: "var(--muted)", padding: "12px 0" }}>
						尚未连接 Google Drive，请前往「云盘」页面授权添加。
					</div>
				) : (
					<table className="table">
						<thead>
							<tr>
								<th>挂载路径</th>
								<th>账号</th>
								<th>空间使用</th>
								<th>今日上传</th>
								<th>上次同步</th>
							</tr>
						</thead>
						<tbody>
							{data.accounts.map((a) => {
								const qPct = a.quota_total ? Math.min(100, Math.round(((a.quota_used ?? 0) / a.quota_total) * 100)) : 0;
								const upPct = Math.min(100, Math.round((a.uploaded_today / data.dailyUploadLimit) * 100));
								return (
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
												{a.root_type === "shared" ? "团队盘" : a.root_type === "folder" ? "指定目录" : "我的云端硬盘"}
											</div>
										</td>
										<td style={{ minWidth: 160 }}>
											<div style={{ fontSize: 12.5 }}>
												{a.quota_total ? `${fmtBytes(a.quota_used)} / ${fmtBytes(a.quota_total)}` : "团队盘"}
											</div>
											{a.quota_total ? (
												<div className="progress">
													<div className={`progress-bar ${qPct > 90 ? "danger" : ""}`} style={{ width: `${qPct}%` }} />
												</div>
											) : null}
										</td>
										<td style={{ minWidth: 150 }}>
											<div style={{ fontSize: 12.5 }}>
												{fmtBytes(a.uploaded_today)} ({upPct}%)
											</div>
											<div className="progress">
												<div className={`progress-bar ${upPct > 85 ? "danger" : ""}`} style={{ width: `${upPct}%` }} />
											</div>
										</td>
										<td style={{ fontSize: 12.5, color: "var(--muted)" }}>{fmtTime(a.last_sync_at)}</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				)}
			</div>

			<div className="section">
				<div className="section-head">
					<h2 className="section-title">最近操作</h2>
					<button className="btn btn-sm" onClick={() => onNavigate("audit")}>
						查看全部
					</button>
				</div>
				{data.recent.length === 0 ? (
					<div style={{ color: "var(--muted)", padding: "8px 0" }}>暂无记录</div>
				) : (
					<table className="table">
						<thead>
							<tr>
								<th>时间</th>
								<th>操作者</th>
								<th>动作</th>
								<th>目标</th>
								<th>来源 IP</th>
							</tr>
						</thead>
						<tbody>
							{data.recent.map((l) => (
								<tr key={l.id}>
									<td style={{ fontSize: 12.5, color: "var(--muted)" }}>{fmtTime(l.ts)}</td>
									<td>{l.actor}</td>
									<td>{l.action}</td>
									<td style={{ fontSize: 12.5 }}>{l.target ?? "—"}</td>
									<td style={{ fontSize: 12.5, color: "var(--muted)" }}>{l.ip ?? "—"}</td>
								</tr>
							))}
						</tbody>
					</table>
				)}
			</div>
		</div>
	);
}
