import { useEffect, useState } from "react";
import { api, fmtTime, type AuditItem } from "../api";
import { IconDownload, IconSearch } from "../components/Icons";

function csvCell(v: string | number | null | undefined): string {
	const s = v === null || v === undefined ? "" : String(v);
	return `"${s.replace(/"/g, '""')}"`;
}

export function Audit() {
	const [items, setItems] = useState<AuditItem[]>([]);
	const [actor, setActor] = useState("");
	const [err, setErr] = useState("");
	const [loading, setLoading] = useState(false);

	const load = async (filterActor = actor) => {
		setLoading(true);
		setErr("");
		try {
			const q = `/api/admin/audit?limit=300${filterActor ? `&actor=${encodeURIComponent(filterActor)}` : ""}`;
			const r = await api<{ items: AuditItem[] }>(q);
			setItems(r.items);
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		void load("");
	}, []);

	const exportCsv = () => {
		const header = ["ID", "时间", "操作者", "动作", "目标", "IP", "详情"];
		const lines = [
			header.join(","),
			...items.map((l) =>
				[l.id, fmtTime(l.ts), l.actor, l.action, l.target ?? "", l.ip ?? "", l.detail ?? ""].map(csvCell).join(","),
			),
		];
		const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = `nas-audit-${new Date().toISOString().slice(0, 10)}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	};

	return (
		<div>
			<div className="page-header">
				<div>
					<h1 className="page-title">操作记录</h1>
					<div className="page-desc">登录、文件变更、分享与凭证调用的审计历史</div>
				</div>
				<form
					className="row"
					onSubmit={(e) => {
						e.preventDefault();
						void load(actor.trim());
					}}
				>
					<input
						className="input"
						style={{ width: 200 }}
						placeholder="按操作者筛选"
						value={actor}
						onChange={(e) => setActor(e.target.value)}
					/>
					<button className="btn" type="submit" disabled={loading}>
						<IconSearch size={14} />
						筛选
					</button>
					<button className="btn btn-primary" type="button" onClick={exportCsv} disabled={items.length === 0}>
						<IconDownload size={14} />
						导出 CSV
					</button>
				</form>
			</div>

			{err && <div className="alert alert-err">{err}</div>}

			<table className="table">
				<thead>
					<tr>
						<th>时间</th>
						<th>操作者</th>
						<th>动作</th>
						<th>目标</th>
						<th>来源 IP</th>
						<th>详情</th>
					</tr>
				</thead>
				<tbody>
					{items.map((l) => (
						<tr key={l.id}>
							<td style={{ fontSize: 12.5, color: "var(--muted)", whiteSpace: "nowrap" }}>{fmtTime(l.ts)}</td>
							<td>{l.actor}</td>
							<td>{l.action}</td>
							<td style={{ fontSize: 12.5 }}>{l.target ?? "—"}</td>
							<td style={{ fontSize: 12.5, color: "var(--muted)" }}>{l.ip ?? "—"}</td>
							<td style={{ fontSize: 12, color: "var(--muted)", maxWidth: 260, wordBreak: "break-all" }}>{l.detail ?? "—"}</td>
						</tr>
					))}
					{items.length === 0 && (
						<tr>
							<td colSpan={6} style={{ color: "var(--muted)", textAlign: "center", padding: 24 }}>
								暂无操作记录
							</td>
						</tr>
					)}
				</tbody>
			</table>
		</div>
	);
}
