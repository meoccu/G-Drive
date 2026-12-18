import { useEffect, useMemo, useRef, useState } from "react";
import { api, fmtBytes, fmtTime, uploadFileToNas, type FileEntry } from "../api";
import {
	IconChevronLeft,
	IconCopy,
	IconDownload,
	IconFile,
	IconFolder,
	IconGrid,
	IconList,
	IconPlus,
	IconRefresh,
	IconSearch,
	IconTrash,
	IconUpload,
} from "../components/Icons";
import { isImageEntry, PreviewModal } from "../components/PreviewModal";

interface BatchResult {
	ok: boolean;
	total: number;
	succeeded: number;
	failed: number;
	results: { path: string; ok: boolean; error?: string; url?: string; expiresAt?: number | null }[];
}

interface TrashItem {
	accountId: string;
	mount: string;
	id: string;
	name: string;
	mimeType: string;
	isDir: boolean;
	size: number;
	modified: string | null;
}

const DIRECT_TTL_OPTIONS = [
	{ label: "1 小时", value: 3600 },
	{ label: "24 小时", value: 86400 },
	{ label: "7 天", value: 7 * 86400 },
	{ label: "30 天", value: 30 * 86400 },
	{ label: "1 年", value: 365 * 86400 },
	{ label: "永久有效", value: 0 },
] as const;

const dirCache = new Map<string, FileEntry[]>();

function initialDirFromUrl(): string {
	const dir = new URLSearchParams(window.location.search).get("dir");
	return dir && dir.startsWith("/") ? dir : "/";
}

export function Files() {
	const [path, setPath] = useState<string>(initialDirFromUrl);
	const [items, setItems] = useState<FileEntry[]>([]);
	const [loading, setLoading] = useState(false);
	const [err, setErr] = useState("");
	const [toast, setToast] = useState("");
	const [search, setSearch] = useState("");
	const [searching, setSearching] = useState(false);
	const [viewMode, setViewMode] = useState<"list" | "grid">("list");
	const [sortKey, setSortKey] = useState<"name" | "size" | "modified">("name");
	const [sortAsc, setSortAsc] = useState(true);
	const [dragging, setDragging] = useState(false);
	const [trashMode, setTrashMode] = useState(false);
	const [trashItems, setTrashItems] = useState<TrashItem[]>([]);
	const [uploadPct, setUploadPct] = useState<number | null>(null);
	const [uploadingName, setUploadingName] = useState("");
	const [preview, setPreview] = useState<FileEntry | null>(null);

	// 各类内置模态框（替代原生 prompt / confirm）
	const [mkdirOpen, setMkdirOpen] = useState(false);
	const [mkdirName, setMkdirName] = useState("");
	const [renameTarget, setRenameTarget] = useState<{ item: FileEntry; name: string } | null>(null);
	const [confirmDialog, setConfirmDialog] = useState<{ title: string; message: string; danger?: boolean; onConfirm: () => Promise<void> } | null>(null);
	const [shareLinks, setShareLinks] = useState<{
		title: string;
		links: { name: string; url: string; isImg?: boolean }[];
		presignPaths?: string[];
		expiresIn?: number;
		expiresAt?: number | null;
	} | null>(null);
	const [linkFormat, setLinkFormat] = useState<"url" | "md" | "html" | "download">("url");
	const [regenerating, setRegenerating] = useState(false);
	const [shareModal, setShareModal] = useState<{
		item: FileEntry;
		password: string;
		expiresInDays: string;
		maxDownloads: string;
	} | null>(null);

	// 批量选择状态
	const [selected, setSelected] = useState<Set<string>>(new Set());
	const [lastIdx, setLastIdx] = useState<number | null>(null);
	const [batchBusy, setBatchBusy] = useState(false);
	const [transferModal, setTransferModal] = useState<{
		action: "move" | "copy";
		paths: string[];
		targetDir: string;
		overwrite: boolean;
	} | null>(null);

	const fileInput = useRef<HTMLInputElement>(null);

	const showToast = (t: string) => {
		setToast(t);
		setTimeout(() => setToast((prev) => (prev === t ? "" : prev)), 3000);
	};

	const syncDirUrl = (dir: string) => {
		const url = dir === "/" ? "/files" : `/files?dir=${encodeURIComponent(dir)}`;
		if (window.location.pathname + window.location.search !== url) {
			window.history.replaceState({}, "", url);
		}
	};

	const load = async (targetPath: string, refresh = false) => {
		const cached = !refresh ? dirCache.get(targetPath) : undefined;
		setErr("");
		setSearching(false);
		setSelected(new Set());
		setLastIdx(null);
		syncDirUrl(targetPath);
		if (cached) {
			setPath(targetPath);
			setItems(cached);
			setLoading(false);
		} else {
			setLoading(true);
		}
		try {
			const q = `/api/admin/fs/list?path=${encodeURIComponent(targetPath)}${refresh ? "&refresh=1" : ""}`;
			const r = await api<{ path: string; items: FileEntry[] }>(q);
			dirCache.set(r.path, r.items);
			setPath(r.path);
			setItems(r.items);
		} catch (e) {
			if (!cached) setErr(e instanceof Error ? e.message : String(e));
		} finally {
			setLoading(false);
		}
	};

	useEffect(() => {
		void load(initialDirFromUrl());
	}, []);

	const sortedItems = useMemo(() => {
		const arr = [...items];
		arr.sort((a, b) => {
			if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
			let cmp = 0;
			if (sortKey === "name") cmp = a.name.localeCompare(b.name, "zh-CN");
			else if (sortKey === "size") cmp = a.size - b.size;
			else cmp = (a.modified ?? "").localeCompare(b.modified ?? "");
			return sortAsc ? cmp : -cmp;
		});
		return arr;
	}, [items, sortKey, sortAsc]);

	const toggleSort = (key: "name" | "size" | "modified") => {
		if (sortKey === key) setSortAsc((v) => !v);
		else {
			setSortKey(key);
			setSortAsc(key === "name");
		}
	};

	const selectableItems = useMemo(() => sortedItems.filter((i) => i.path.split("/").filter(Boolean).length > 1), [sortedItems]);
	const imageItems = useMemo(() => sortedItems.filter(isImageEntry), [sortedItems]);
	const selectedEntries = useMemo(() => sortedItems.filter((i) => selected.has(i.path)), [sortedItems, selected]);
	const allSelected = selectableItems.length > 0 && selectableItems.every((i) => selected.has(i.path));

	const toggleSelect = (item: FileEntry, idx: number, shiftKey: boolean) => {
		if (item.path.split("/").filter(Boolean).length <= 1) return;
		setSelected((prev) => {
			const next = new Set(prev);
			if (shiftKey && lastIdx !== null) {
				const [start, end] = lastIdx < idx ? [lastIdx, idx] : [idx, lastIdx];
				for (let i = start; i <= end; i++) {
					const it = sortedItems[i];
					if (it && it.path.split("/").filter(Boolean).length > 1) next.add(it.path);
				}
			} else if (next.has(item.path)) {
				next.delete(item.path);
			} else {
				next.add(item.path);
			}
			return next;
		});
		setLastIdx(idx);
	};

	const toggleAll = () => {
		if (allSelected) setSelected(new Set());
		else setSelected(new Set(selectableItems.map((i) => i.path)));
	};

	const doSearch = async (e: React.FormEvent) => {
		e.preventDefault();
		const q = search.trim();
		if (!q) return void load(path);
		setLoading(true);
		setErr("");
		setSearching(true);
		setSelected(new Set());
		try {
			const r = await api<{ items: FileEntry[] }>(`/api/admin/fs/search?q=${encodeURIComponent(q)}`);
			setItems(r.items);
		} catch (e2) {
			setErr(e2 instanceof Error ? e2.message : String(e2));
		} finally {
			setLoading(false);
		}
	};

	const uploadList = async (files: File[]) => {
		if (!files.length) return;
		if (path === "/") {
			setErr("请先进入某个云盘目录后再上传");
			return;
		}
		setErr("");
		try {
			for (const file of files) {
				setUploadingName(file.name);
				setUploadPct(0);
				const target = `${path.replace(/\/$/, "")}/${file.name}`;
				await uploadFileToNas(target, file, setUploadPct);
			}
			showToast(`已上传 ${files.length} 个文件`);
			await load(path, true);
		} catch (e2) {
			setErr(e2 instanceof Error ? e2.message : String(e2));
		} finally {
			setUploadPct(null);
			setUploadingName("");
		}
	};

	const onMkdirSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		const name = mkdirName.trim();
		if (!name) return;
		try {
			const target = `${path.replace(/\/$/, "")}/${name}`;
			await api("/api/admin/fs/mkdir", { method: "POST", body: JSON.stringify({ path: target }) });
			setMkdirOpen(false);
			setMkdirName("");
			showToast(`已新建文件夹：${name}`);
			await load(path, true);
		} catch (e2) {
			setErr(e2 instanceof Error ? e2.message : String(e2));
		}
	};

	const onRenameSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!renameTarget) return;
		const name = renameTarget.name.trim();
		if (!name || name === renameTarget.item.name) {
			setRenameTarget(null);
			return;
		}
		try {
			await api("/api/admin/fs/rename", { method: "POST", body: JSON.stringify({ path: renameTarget.item.path, name }) });
			setRenameTarget(null);
			showToast("重命名成功");
			await load(path, true);
		} catch (e2) {
			setErr(e2 instanceof Error ? e2.message : String(e2));
		}
	};

	const askDelete = (item: FileEntry) => {
		setConfirmDialog({
			title: "移入回收站",
			message: `确定将「${item.name}」移入回收站吗？`,
			danger: true,
			onConfirm: async () => {
				await api(`/api/admin/fs/delete?path=${encodeURIComponent(item.path)}`, { method: "DELETE" });
				showToast(`已删除：${item.name}`);
				await load(path, true);
			},
		});
	};

	const issueDirectLinks = async (targetItems: FileEntry[], expiresIn: number) => {
		setRegenerating(true);
		setErr("");
		try {
			if (targetItems.length === 1) {
				const item = targetItems[0]!;
				const r = await api<{ url: string; expiresAt: number | null }>("/api/admin/fs/presign", {
					method: "POST",
					body: JSON.stringify({ path: item.path, method: "GET", expiresIn }),
				});
				setLinkFormat("url");
				setShareLinks({
					title: `直链：${item.name}`,
					links: [{ name: item.name, url: r.url, isImg: isImageEntry(item) }],
					presignPaths: [item.path],
					expiresIn,
					expiresAt: r.expiresAt,
				});
			} else {
				const res = await api<BatchResult>("/api/admin/fs/batch", {
					method: "POST",
					body: JSON.stringify({ action: "presign", paths: targetItems.map((i) => i.path), expiresIn }),
				});
				const byPath = new Map(targetItems.map((i) => [i.path, i]));
				const okLinks = res.results
					.filter((r) => r.ok && r.url)
					.map((r) => {
						const entry = byPath.get(r.path);
						return { name: r.path.split("/").pop() ?? r.path, url: r.url!, isImg: entry ? isImageEntry(entry) : false };
					});
				if (!okLinks.length) setErr("所选项均不支持生成直链");
				else {
					setLinkFormat("url");
					setShareLinks({
						title: `批量直链（${okLinks.length} 项）`,
						links: okLinks,
						presignPaths: targetItems.map((i) => i.path),
						expiresIn,
						expiresAt: res.results.find((r) => r.ok)?.expiresAt ?? null,
					});
				}
			}
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		} finally {
			setRegenerating(false);
		}
	};

	const onCreateShare = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!shareModal) return;
		setErr("");
		try {
			const r = await api<{ url: string }>("/api/admin/shares", {
				method: "POST",
				body: JSON.stringify({
					path: shareModal.item.path,
					password: shareModal.password.trim() || undefined,
					expiresInDays: Number(shareModal.expiresInDays) || 0,
					maxDownloads: Number(shareModal.maxDownloads) || 0,
				}),
			});
			const info = shareModal.password.trim() ? `${r.url}\n提取码：${shareModal.password.trim()}` : r.url;
			setShareLinks({ title: `分享链接：${shareModal.item.name}`, links: [{ name: shareModal.item.name, url: info }] });
			setShareModal(null);
		} catch (e2) {
			setErr(e2 instanceof Error ? e2.message : String(e2));
		}
	};

	const loadTrash = async () => {
		setLoading(true);
		setErr("");
		setTrashMode(true);
		setSelected(new Set());
		try {
			const r = await api<{ items: TrashItem[] }>("/api/admin/trash");
			setTrashItems(r.items);
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		} finally {
			setLoading(false);
		}
	};

	const onRestoreTrash = async (t: TrashItem) => {
		try {
			await api("/api/admin/trash/restore", { method: "POST", body: JSON.stringify({ accountId: t.accountId, fileId: t.id }) });
			showToast(`已还原：${t.name}`);
			await loadTrash();
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		}
	};

	const askDeleteTrashPermanent = (t: TrashItem) => {
		setConfirmDialog({
			title: "彻底删除",
			message: `确定彻底永久删除「${t.name}」吗？此操作无法撤销。`,
			danger: true,
			onConfirm: async () => {
				await api(`/api/admin/trash/permanent?accountId=${encodeURIComponent(t.accountId)}&fileId=${encodeURIComponent(t.id)}`, {
					method: "DELETE",
				});
				showToast(`已彻底删除：${t.name}`);
				await loadTrash();
			},
		});
	};

	const runBatch = async (
		action: "delete" | "move" | "copy" | "presign",
		paths: string[],
		opts: { targetDir?: string; overwrite?: boolean } = {},
	) => {
		if (!paths.length) return;
		if (action === "presign") {
			const files = selectedEntries.filter((e) => !e.isDir);
			if (!files.length) return setErr("请至少选择一个文件");
			await issueDirectLinks(files, 0);
			return;
		}
		setBatchBusy(true);
		setErr("");
		try {
			const res = await api<BatchResult>("/api/admin/fs/batch", {
				method: "POST",
				body: JSON.stringify({ action, paths, ...opts }),
			});
			const label = action === "delete" ? "删除" : action === "move" ? "移动" : "复制";
			if (res.failed > 0) {
				const firstErr = res.results.find((r) => !r.ok)?.error ?? "";
				setErr(`批量${label}：成功 ${res.succeeded}，失败 ${res.failed}${firstErr ? `（${firstErr}）` : ""}`);
			} else {
				showToast(`已${label} ${res.succeeded} 项`);
			}
			setTransferModal(null);
			await load(path, true);
		} catch (e) {
			setErr(e instanceof Error ? e.message : String(e));
		} finally {
			setBatchBusy(false);
		}
	};

	const onBatchDownload = () => {
		const files = selectedEntries.filter((e) => !e.isDir);
		if (!files.length) return setErr("请至少选择一个文件");
		files.forEach((f, idx) => {
			setTimeout(() => {
				const a = document.createElement("a");
				a.href = `/api/admin/fs/download?path=${encodeURIComponent(f.path)}`;
				a.download = f.name;
				document.body.appendChild(a);
				a.click();
				a.remove();
			}, idx * 350);
		});
		showToast(`开始下载 ${files.length} 个文件`);
	};

	const segs = path.split("/").filter(Boolean);
	const downloadUrl = (p: string) => `/api/admin/fs/download?path=${encodeURIComponent(p)}`;
	const thumbUrl = (p: string) => `/api/admin/fs/thumb?path=${encodeURIComponent(p)}&size=360`;
	const sortMark = (k: "name" | "size" | "modified") => (sortKey === k ? (sortAsc ? " ↑" : " ↓") : "");

	return (
		<div>
			<div className="page-header">
				<div>
					<h1 className="page-title">{trashMode ? "回收站" : "文件"}</h1>
					<div className="page-desc">
						{trashMode ? "30 天内可一键还原至原目录" : "支持拖拽上传、批量处理与在线预览编辑"}
					</div>
				</div>
				<div className="row">
					<input
						ref={fileInput}
						type="file"
						multiple
						style={{ display: "none" }}
						onChange={(e) => {
							const list = e.target.files ? Array.from(e.target.files) : [];
							e.target.value = "";
							void uploadList(list);
						}}
					/>
					<button
						className="btn"
						onClick={() => {
							if (trashMode) {
								setTrashMode(false);
								void load(path);
							} else {
								void loadTrash();
							}
						}}
					>
						{trashMode ? (
							<>
								<IconChevronLeft size={14} />
								返回文件
							</>
						) : (
							<>
								<IconTrash size={14} />
								回收站
							</>
						)}
					</button>
					{!trashMode && (
						<>
							<button className="btn" onClick={() => setViewMode((v) => (v === "list" ? "grid" : "list"))}>
								{viewMode === "list" ? <IconGrid size={14} /> : <IconList size={14} />}
								{viewMode === "list" ? "网格" : "列表"}
							</button>
							<button className="btn" onClick={() => void load(path, true)} disabled={loading}>
								<IconRefresh size={14} />
								刷新
							</button>
							<button className="btn" onClick={() => { setMkdirName(""); setMkdirOpen(true); }} disabled={path === "/"}>
								<IconPlus size={14} />
								新建文件夹
							</button>
							<button
								className="btn btn-primary"
								onClick={() => fileInput.current?.click()}
								disabled={path === "/" || uploadPct !== null}
							>
								<IconUpload size={14} />
								上传
							</button>
						</>
					)}
				</div>
			</div>

			{err && <div className="alert alert-err">{err}</div>}

			{uploadPct !== null && (
				<div className="panel" style={{ padding: "12px 16px" }}>
					<div className="row" style={{ justifyContent: "space-between", fontSize: 13 }}>
						<span>正在上传：{uploadingName}</span>
						<span>{uploadPct}%</span>
					</div>
					<div className="progress">
						<div className="progress-bar" style={{ width: `${uploadPct}%` }} />
					</div>
				</div>
			)}

			{selected.size > 0 && !trashMode && (
				<div className="batch-bar">
					<div className="row">
						<span style={{ fontWeight: 600, fontSize: 13 }}>已选 {selected.size} 项</span>
						<button className="btn btn-sm" onClick={toggleAll}>
							{allSelected ? "取消全选" : "全选"}
						</button>
					</div>
					<div className="row">
						<button
							className="btn btn-sm"
							disabled={batchBusy}
							onClick={() => setTransferModal({ action: "move", paths: [...selected], targetDir: path, overwrite: false })}
						>
							移动
						</button>
						<button
							className="btn btn-sm"
							disabled={batchBusy}
							onClick={() => setTransferModal({ action: "copy", paths: [...selected], targetDir: path, overwrite: false })}
						>
							复制
						</button>
						<button className="btn btn-sm" disabled={batchBusy} onClick={onBatchDownload}>
							<IconDownload size={13} />
							下载
						</button>
						<button className="btn btn-sm" disabled={batchBusy} onClick={() => void runBatch("presign", [...selected])}>
							直链
						</button>
						<button
							className="btn btn-sm btn-danger"
							disabled={batchBusy}
							onClick={() =>
								setConfirmDialog({
									title: "批量删除",
									message: `确定将选中的 ${selected.size} 项移入回收站吗？`,
									danger: true,
									onConfirm: () => runBatch("delete", [...selected]),
								})
							}
						>
							<IconTrash size={13} />
							删除
						</button>
						<button className="btn btn-sm btn-ghost" onClick={() => setSelected(new Set())}>
							取消
						</button>
					</div>
				</div>
			)}

			{trashMode ? (
				<div>
					{loading ? (
						<div style={{ padding: "24px 0", color: "var(--muted)" }}>正在加载…</div>
					) : trashItems.length === 0 ? (
						<div style={{ padding: "24px 0", color: "var(--muted)" }}>回收站为空</div>
					) : (
						<table className="table">
							<thead>
								<tr>
									<th>名称</th>
									<th>所属云盘</th>
									<th>大小</th>
									<th>修改时间</th>
									<th style={{ textAlign: "right" }}>操作</th>
								</tr>
							</thead>
							<tbody>
								{trashItems.map((t) => (
									<tr key={`${t.accountId}:${t.id}`}>
										<td>
											<div className="row" style={{ gap: 8 }}>
												{t.isDir ? <IconFolder size={16} /> : <IconFile size={16} />}
												<span>{t.name}</span>
											</div>
										</td>
										<td>
											<span className="tag">/{t.mount}</span>
										</td>
										<td style={{ fontSize: 12.5, color: "var(--muted)" }}>{t.isDir ? "—" : fmtBytes(t.size)}</td>
										<td style={{ fontSize: 12.5, color: "var(--muted)" }}>{fmtTime(t.modified)}</td>
										<td style={{ textAlign: "right" }}>
											<div className="row" style={{ justifyContent: "flex-end" }}>
												<button className="btn btn-sm btn-primary" onClick={() => void onRestoreTrash(t)}>
													还原
												</button>
												<button className="btn btn-sm btn-danger" onClick={() => askDeleteTrashPermanent(t)}>
													彻底删除
												</button>
											</div>
										</td>
									</tr>
								))}
							</tbody>
						</table>
					)}
				</div>
			) : (
				<div
					className={`drop-zone ${dragging ? "dragging" : ""}`}
					onDragOver={(e) => {
						if (path === "/") return;
						e.preventDefault();
						setDragging(true);
					}}
					onDragLeave={(e) => {
						if (e.currentTarget === e.target) setDragging(false);
					}}
					onDrop={(e) => {
						e.preventDefault();
						setDragging(false);
						if (path === "/") return;
						const list = Array.from(e.dataTransfer.files);
						void uploadList(list);
					}}
				>
					{dragging && <div className="drop-hint">松开鼠标上传至 {path}</div>}

					<div className="row" style={{ justifyContent: "space-between", paddingBottom: 12, marginBottom: 4, borderBottom: "1px solid var(--sep)" }}>
						<div className="breadcrumb">
							<button onClick={() => void load("/")}>全部云盘</button>
							{segs.map((s, i) => {
								const p = `/${segs.slice(0, i + 1).join("/")}`;
								return (
									<span key={p} className="row" style={{ gap: 2 }}>
										<span>/</span>
										<button onClick={() => void load(p)}>{s}</button>
									</span>
								);
							})}
						</div>
						<form className="row" onSubmit={(e) => void doSearch(e)} style={{ width: 260, flexWrap: "nowrap" }}>
							<input
								className="input"
								placeholder="搜索文件名…"
								value={search}
								onChange={(e) => setSearch(e.target.value)}
							/>
							<button className="btn" type="submit" aria-label="搜索">
								<IconSearch size={14} />
							</button>
						</form>
					</div>

					{searching && (
						<div className="row" style={{ padding: "8px 0", fontSize: 12.5, color: "var(--muted)" }}>
							<span>
								搜索「{search}」，共 {sortedItems.length} 项
							</span>
							<button
								className="btn btn-sm"
								onClick={() => {
									setSearch("");
									void load(path);
								}}
							>
								返回目录
							</button>
						</div>
					)}

					{loading ? (
						<div style={{ padding: "28px 0", color: "var(--muted)" }}>正在加载…</div>
					) : sortedItems.length === 0 ? (
						<div style={{ padding: "36px 0", color: "var(--muted)", textAlign: "center" }}>
							{path === "/" ? "尚未连接云盘，请前往「云盘」页面授权添加。" : "此目录为空，可直接拖拽文件到此处上传。"}
						</div>
					) : viewMode === "grid" ? (
						<div className="file-grid" style={{ paddingTop: 12 }}>
							{sortedItems.map((item, idx) => {
								const isMount = item.path.split("/").filter(Boolean).length === 1;
								const isSel = selected.has(item.path);
								const img = isImageEntry(item);
								return (
									<div key={item.path} className={`file-tile ${isSel ? "selected" : ""}`}>
										{!isMount && (
											<input
												type="checkbox"
												className="file-tile-check"
												checked={isSel}
												onChange={() => undefined}
												onClick={(e) => {
													e.stopPropagation();
													toggleSelect(item, idx, e.shiftKey);
												}}
											/>
										)}
										<div className="file-tile-thumb" onClick={() => (item.isDir ? void load(item.path) : setPreview(item))}>
											{img ? (
												<img
													src={thumbUrl(item.path)}
													alt={item.name}
													loading="lazy"
													onError={(e) => {
														(e.currentTarget as HTMLImageElement).src = `/api/admin/fs/download?path=${encodeURIComponent(item.path)}&inline=1`;
													}}
												/>
											) : item.isDir ? (
												<IconFolder size={30} />
											) : (
												<IconFile size={30} />
											)}
										</div>
										<div className="file-tile-name" title={item.name} onClick={() => (item.isDir ? void load(item.path) : setPreview(item))}>
											{item.name}
										</div>
										<div className="file-tile-meta">
											<span>{item.isDir ? "文件夹" : fmtBytes(item.size)}</span>
											{!item.isDir && (
												<button className="btn btn-sm btn-ghost" style={{ height: 22, padding: "0 6px" }} onClick={() => setPreview(item)}>
													预览
												</button>
											)}
										</div>
									</div>
								);
							})}
						</div>
					) : (
						<table className="table">
							<thead>
								<tr>
									<th style={{ width: 32 }}>
										{selectableItems.length > 0 && <input type="checkbox" checked={allSelected} onChange={toggleAll} title="全选" />}
									</th>
									<th className="sortable" onClick={() => toggleSort("name")}>
										名称{sortMark("name")}
									</th>
									<th className="sortable" onClick={() => toggleSort("size")}>
										大小{sortMark("size")}
									</th>
									<th className="sortable" onClick={() => toggleSort("modified")}>
										修改时间{sortMark("modified")}
									</th>
									<th style={{ textAlign: "right" }}>操作</th>
								</tr>
							</thead>
							<tbody>
								{sortedItems.map((item, idx) => {
									const isMount = item.path.split("/").filter(Boolean).length === 1;
									const isSel = selected.has(item.path);
									const img = isImageEntry(item);
									return (
										<tr key={item.path} className={isSel ? "row-selected" : undefined}>
											<td>
												{!isMount && (
													<input
														type="checkbox"
														checked={isSel}
														onChange={() => undefined}
														onClick={(e) => toggleSelect(item, idx, e.shiftKey)}
													/>
												)}
											</td>
											<td>
												<div className="row" style={{ gap: 9, flexWrap: "nowrap" }}>
													{img ? (
														<img
															src={thumbUrl(item.path)}
															alt=""
															loading="lazy"
															className="list-thumb"
															onClick={() => setPreview(item)}
															onError={(e) => {
																(e.currentTarget as HTMLImageElement).style.display = "none";
															}}
														/>
													) : (
														<span style={{ color: "var(--muted)", display: "inline-flex" }}>
															{item.isDir ? <IconFolder size={16} /> : <IconFile size={16} />}
														</span>
													)}
													<div>
														{item.isDir ? (
															<button
																style={{ background: "none", border: "none", color: "var(--text)", cursor: "pointer", padding: 0, fontWeight: 500, textAlign: "left" }}
																onClick={() => void load(item.path)}
															>
																{item.name}
															</button>
														) : (
															<button
																style={{ background: "none", border: "none", color: "var(--text)", cursor: "pointer", padding: 0, textAlign: "left" }}
																onClick={() => setPreview(item)}
															>
																{item.name}
															</button>
														)}
														{searching && <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{item.path}</div>}
													</div>
												</div>
											</td>
											<td style={{ fontSize: 12.5, color: "var(--muted)" }}>{item.isDir ? "—" : fmtBytes(item.size)}</td>
											<td style={{ fontSize: 12.5, color: "var(--muted)" }}>{fmtTime(item.modified)}</td>
											<td style={{ textAlign: "right" }}>
												<div className="row" style={{ justifyContent: "flex-end", gap: 4 }}>
													{!item.isDir && (
														<>
															<button className="btn btn-sm btn-ghost" onClick={() => setPreview(item)}>
																预览
															</button>
															<a className="btn btn-sm btn-ghost" href={downloadUrl(item.path)}>
																下载
															</a>
															<button
																className="btn btn-sm btn-ghost"
																onClick={() => setShareModal({ item, password: "", expiresInDays: "7", maxDownloads: "0" })}
															>
																分享
															</button>
															<button className="btn btn-sm btn-ghost" onClick={() => void issueDirectLinks([item], 0)}>
																直链
															</button>
														</>
													)}
													{!isMount && (
														<>
															<button
																className="btn btn-sm btn-ghost"
																onClick={() => setTransferModal({ action: "move", paths: [item.path], targetDir: path, overwrite: false })}
															>
																移动
															</button>
															<button className="btn btn-sm btn-ghost" onClick={() => setRenameTarget({ item, name: item.name })}>
																重命名
															</button>
															<button className="btn btn-sm btn-ghost" style={{ color: "var(--danger)" }} onClick={() => askDelete(item)}>
																删除
															</button>
														</>
													)}
												</div>
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					)}
				</div>
			)}

			{preview && (
				<PreviewModal
					file={preview}
					images={imageItems}
					onSelect={setPreview}
					onClose={() => setPreview(null)}
					onSaved={() => void load(path, true)}
				/>
			)}

			{mkdirOpen && (
				<div className="modal-mask" onClick={() => setMkdirOpen(false)}>
					<div className="modal" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="modal-title">新建文件夹</h3>
							<button className="btn btn-sm btn-ghost" onClick={() => setMkdirOpen(false)}>
								关闭
							</button>
						</div>
						<form onSubmit={(e) => void onMkdirSubmit(e)}>
							<div className="field">
								<label>文件夹名称</label>
								<input className="input" autoFocus required value={mkdirName} onChange={(e) => setMkdirName(e.target.value)} />
							</div>
							<div className="row" style={{ justifyContent: "flex-end", marginTop: 16 }}>
								<button className="btn" type="button" onClick={() => setMkdirOpen(false)}>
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

			{renameTarget && (
				<div className="modal-mask" onClick={() => setRenameTarget(null)}>
					<div className="modal" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="modal-title">重命名</h3>
							<button className="btn btn-sm btn-ghost" onClick={() => setRenameTarget(null)}>
								关闭
							</button>
						</div>
						<form onSubmit={(e) => void onRenameSubmit(e)}>
							<div className="field">
								<label>新名称</label>
								<input
									className="input"
									autoFocus
									required
									value={renameTarget.name}
									onChange={(e) => setRenameTarget({ ...renameTarget, name: e.target.value })}
								/>
							</div>
							<div className="row" style={{ justifyContent: "flex-end", marginTop: 16 }}>
								<button className="btn" type="button" onClick={() => setRenameTarget(null)}>
									取消
								</button>
								<button className="btn btn-primary" type="submit">
									保存
								</button>
							</div>
						</form>
					</div>
				</div>
			)}

			{confirmDialog && (
				<div className="modal-mask" onClick={() => setConfirmDialog(null)}>
					<div className="modal" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="modal-title">{confirmDialog.title}</h3>
						</div>
						<p style={{ margin: "0 0 18px", color: "var(--muted)", fontSize: 13.5 }}>{confirmDialog.message}</p>
						<div className="row" style={{ justifyContent: "flex-end" }}>
							<button className="btn" onClick={() => setConfirmDialog(null)}>
								取消
							</button>
							<button
								className={`btn ${confirmDialog.danger ? "btn-danger" : "btn-primary"}`}
								onClick={() => {
									const fn = confirmDialog.onConfirm;
									setConfirmDialog(null);
									void fn();
								}}
							>
								确认
							</button>
						</div>
					</div>
				</div>
			)}

			{shareModal && (
				<div className="modal-mask" onClick={() => setShareModal(null)}>
					<div className="modal" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="modal-title">分享：{shareModal.item.name}</h3>
							<button className="btn btn-sm btn-ghost" onClick={() => setShareModal(null)}>
								关闭
							</button>
						</div>
						<form onSubmit={(e) => void onCreateShare(e)}>
							<div className="field">
								<label>提取码（留空表示免密访问）</label>
								<input
									className="input"
									autoFocus
									value={shareModal.password}
									onChange={(e) => setShareModal({ ...shareModal, password: e.target.value })}
									placeholder="可选"
								/>
							</div>
							<div className="row">
								<div className="field" style={{ flex: 1 }}>
									<label>有效期（天，0 为永久）</label>
									<input
										className="input"
										type="number"
										min="0"
										value={shareModal.expiresInDays}
										onChange={(e) => setShareModal({ ...shareModal, expiresInDays: e.target.value })}
									/>
								</div>
								<div className="field" style={{ flex: 1 }}>
									<label>下载次数上限（0 为不限）</label>
									<input
										className="input"
										type="number"
										min="0"
										value={shareModal.maxDownloads}
										onChange={(e) => setShareModal({ ...shareModal, maxDownloads: e.target.value })}
									/>
								</div>
							</div>
							<div className="row" style={{ justifyContent: "flex-end", marginTop: 16 }}>
								<button className="btn" type="button" onClick={() => setShareModal(null)}>
									取消
								</button>
								<button className="btn btn-primary" type="submit">
									生成链接
								</button>
							</div>
						</form>
					</div>
				</div>
			)}

			{transferModal && (
				<div className="modal-mask" onClick={() => setTransferModal(null)}>
					<div className="modal" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="modal-title">
								{transferModal.action === "move" ? "移动" : "复制"}（{transferModal.paths.length} 项）
							</h3>
							<button className="btn btn-sm btn-ghost" onClick={() => setTransferModal(null)}>
								关闭
							</button>
						</div>
						<div className="field">
							<label>目标目录路径（同一云盘内）</label>
							<input
								className="input"
								autoFocus
								value={transferModal.targetDir}
								onChange={(e) => setTransferModal({ ...transferModal, targetDir: e.target.value })}
								placeholder="/gdrive/photos"
							/>
						</div>
						<div className="field">
							<label style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "var(--text)" }}>
								<input
									type="checkbox"
									checked={transferModal.overwrite}
									onChange={(e) => setTransferModal({ ...transferModal, overwrite: e.target.checked })}
								/>
								覆盖同名文件
							</label>
						</div>
						<div className="row" style={{ justifyContent: "flex-end", marginTop: 16 }}>
							<button className="btn" onClick={() => setTransferModal(null)}>
								取消
							</button>
							<button
								className="btn btn-primary"
								disabled={batchBusy || !transferModal.targetDir.trim()}
								onClick={() =>
									void runBatch(transferModal.action, transferModal.paths, {
										targetDir: transferModal.targetDir.trim(),
										overwrite: transferModal.overwrite,
									})
								}
							>
								{batchBusy ? "处理中…" : "确认"}
							</button>
						</div>
					</div>
				</div>
			)}

			{shareLinks && (
				<div className="modal-mask" onClick={() => setShareLinks(null)}>
					<div className="modal modal-lg" onClick={(e) => e.stopPropagation()}>
						<div className="modal-head">
							<h3 className="modal-title">{shareLinks.title}</h3>
							<button className="btn btn-sm btn-ghost" onClick={() => setShareLinks(null)}>
								关闭
							</button>
						</div>

						{shareLinks.presignPaths && (
							<div className="row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
								<div className="row">
									<span style={{ fontSize: 12.5, color: "var(--muted)" }}>有效期</span>
									<select
										className="select"
										style={{ width: 160 }}
										disabled={regenerating}
										value={shareLinks.expiresIn ?? 0}
										onChange={(e) => {
											const ttl = Number(e.target.value);
											const targets = items.filter((i) => shareLinks.presignPaths!.includes(i.path));
											if (targets.length) void issueDirectLinks(targets, ttl);
										}}
									>
										{DIRECT_TTL_OPTIONS.map((o) => (
											<option key={o.value} value={o.value}>
												{o.label}
											</option>
										))}
									</select>
								</div>
								<span style={{ fontSize: 12, color: "var(--muted)" }}>
									{regenerating ? "正在更新…" : shareLinks.expiresAt ? `过期时间：${fmtTime(shareLinks.expiresAt)}` : "永久有效"}
								</span>
							</div>
						)}

						{shareLinks.presignPaths && (
							<div className="tabs">
								{(
									[
										["url", "图片 / 直链 URL"],
										["md", "Markdown"],
										["html", "HTML"],
										["download", "强制下载"],
									] as const
								).map(([k, label]) => (
									<button key={k} className={`tab ${linkFormat === k ? "active" : ""}`} onClick={() => setLinkFormat(k)}>
										{label}
									</button>
								))}
							</div>
						)}

						{shareLinks.links.length === 1 && shareLinks.links[0]?.isImg && shareLinks.presignPaths && (
							<div style={{ marginBottom: 12, textAlign: "center", background: "var(--bg-subtle)", borderRadius: 8, padding: 10 }}>
								<img
									src={shareLinks.links[0].url}
									alt={shareLinks.links[0].name}
									style={{ maxWidth: "100%", maxHeight: 180, borderRadius: 6 }}
								/>
							</div>
						)}

						<div className="code-block" style={{ maxHeight: "48vh", overflowY: "auto" }}>
							{shareLinks.links
								.map((l) => {
									if (!shareLinks.presignPaths || linkFormat === "url") return l.url;
									if (linkFormat === "md") return `![${l.name}](${l.url})`;
									if (linkFormat === "html") return `<img src="${l.url}" alt="${l.name}" />`;
									return `${l.url}?download=1`;
								})
								.join("\n")}
						</div>
						<div className="row" style={{ marginTop: 14, justifyContent: "flex-end" }}>
							<button
								className="btn btn-primary"
								onClick={() => {
									const text = shareLinks.links
										.map((l) => {
											if (!shareLinks.presignPaths || linkFormat === "url") return l.url;
											if (linkFormat === "md") return `![${l.name}](${l.url})`;
											if (linkFormat === "html") return `<img src="${l.url}" alt="${l.name}" />`;
											return `${l.url}?download=1`;
										})
										.join("\n");
									void navigator.clipboard.writeText(text);
									showToast("已复制到剪贴板");
								}}
							>
								<IconCopy size={14} />
								复制链接
							</button>
						</div>
					</div>
				</div>
			)}

			{toast && <div className="toast">{toast}</div>}
		</div>
	);
}
