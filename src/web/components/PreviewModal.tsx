import { useEffect, useMemo, useRef, useState } from "react";
import { api, fmtBytes, type FileEntry } from "../api";
import { IconChevronLeft, IconChevronRight, IconClose, IconCopy, IconDownload, IconEdit } from "./Icons";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/i;
const VIDEO_EXT = /\.(mp4|m4v|webm|mov|ogg)$/i;
const AUDIO_EXT = /\.(mp3|wav|flac|m4a|aac|ogg)$/i;
const PDF_EXT = /\.pdf$/i;
const MD_EXT = /\.(md|markdown)$/i;
const CSV_EXT = /\.csv$/i;
const JSON_EXT = /\.json$/i;
const OFFICE_EXT = /\.(docx?|xlsx?|pptx?)$/i;
const TEXT_EXT =
	/\.(txt|log|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|kt|c|cpp|h|hpp|cs|php|rb|swift|css|scss|less|html?|xml|svg|ya?ml|toml|ini|conf|cfg|env|sh|bash|zsh|ps1|bat|sql|dockerfile|gitignore|srt|vtt|ass)$/i;

const GOOGLE_DOC_MIMES = new Set([
	"application/vnd.google-apps.document",
	"application/vnd.google-apps.spreadsheet",
	"application/vnd.google-apps.presentation",
]);

export function isImageEntry(e: FileEntry): boolean {
	return !e.isDir && (e.mimeType.startsWith("image/") || IMAGE_EXT.test(e.name));
}

type PreviewKind = "image" | "video" | "audio" | "pdf" | "markdown" | "json" | "csv" | "text" | "office" | "unknown";

function detectKind(e: FileEntry): PreviewKind {
	if (isImageEntry(e)) return "image";
	if (e.mimeType.startsWith("video/") || VIDEO_EXT.test(e.name)) return "video";
	if (e.mimeType.startsWith("audio/") || AUDIO_EXT.test(e.name)) return "audio";
	if (e.mimeType === "application/pdf" || PDF_EXT.test(e.name)) return "pdf";
	if (OFFICE_EXT.test(e.name) || GOOGLE_DOC_MIMES.has(e.mimeType)) return "office";
	if (MD_EXT.test(e.name) || e.mimeType === "text/markdown") return "markdown";
	if (JSON_EXT.test(e.name) || e.mimeType === "application/json") return "json";
	if (CSV_EXT.test(e.name) || e.mimeType === "text/csv") return "csv";
	if (e.mimeType.startsWith("text/") || TEXT_EXT.test(e.name)) return "text";
	return "unknown";
}

function escapeHtml(s: string): string {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function renderMarkdown(md: string): string {
	const blocks: string[] = [];
	const codeSaved: string[] = [];
	const stripped = md.replace(/```([\w-]*)\n([\s\S]*?)```/g, (_m, _lang, code: string) => {
		const idx = codeSaved.length;
		codeSaved.push(`<pre class="md-pre"><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`);
		return `\u0000CODE${idx}\u0000`;
	});

	const inline = (line: string) =>
		escapeHtml(line)
			.replace(/`([^`]+)`/g, '<code class="md-inline-code">$1</code>')
			.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
			.replace(/\*([^*]+)\*/g, "<em>$1</em>")
			.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');

	const lines = stripped.split(/\r?\n/);
	let inUl = false;
	const closeUl = () => {
		if (inUl) {
			blocks.push("</ul>");
			inUl = false;
		}
	};

	for (const raw of lines) {
		const trimmed = raw.trim();
		const codeMatch = trimmed.match(/^\u0000CODE(\d+)\u0000$/);
		if (codeMatch) {
			closeUl();
			blocks.push(codeSaved[Number(codeMatch[1])] ?? "");
			continue;
		}
		if (!trimmed) {
			closeUl();
			continue;
		}
		const h = trimmed.match(/^(#{1,4})\s+(.*)$/);
		if (h) {
			closeUl();
			const lvl = h[1]!.length;
			blocks.push(`<h${lvl}>${inline(h[2]!)}</h${lvl}>`);
			continue;
		}
		if (/^[-*_]{3,}$/.test(trimmed)) {
			closeUl();
			blocks.push("<hr/>");
			continue;
		}
		if (trimmed.startsWith("> ")) {
			closeUl();
			blocks.push(`<blockquote>${inline(trimmed.slice(2))}</blockquote>`);
			continue;
		}
		const li = trimmed.match(/^[-*+]\s+(.*)$/);
		if (li) {
			if (!inUl) {
				blocks.push("<ul>");
				inUl = true;
			}
			blocks.push(`<li>${inline(li[1]!)}</li>`);
			continue;
		}
		closeUl();
		blocks.push(`<p>${inline(trimmed)}</p>`);
	}
	closeUl();
	return blocks.join("\n");
}

function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let inQuotes = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (inQuotes) {
			if (ch === '"' && text[i + 1] === '"') {
				field += '"';
				i++;
			} else if (ch === '"') {
				inQuotes = false;
			} else {
				field += ch;
			}
		} else if (ch === '"') {
			inQuotes = true;
		} else if (ch === ",") {
			row.push(field);
			field = "";
		} else if (ch === "\n" || ch === "\r") {
			if (ch === "\r" && text[i + 1] === "\n") i++;
			row.push(field);
			if (row.some((c) => c !== "")) rows.push(row);
			row = [];
			field = "";
			if (rows.length >= 300) break;
		} else {
			field += ch;
		}
	}
	if (field || row.length) {
		row.push(field);
		rows.push(row);
	}
	return rows;
}

export function PreviewModal({
	file,
	images,
	onSelect,
	onClose,
	onSaved,
}: {
	file: FileEntry;
	images: FileEntry[];
	onSelect: (next: FileEntry) => void;
	onClose: () => void;
	onSaved?: () => void;
}) {
	const kind = detectKind(file);
	const [zoom, setZoom] = useState(1);
	const [rotate, setRotate] = useState(0);
	const [text, setText] = useState<string | null>(null);
	const [textErr, setTextErr] = useState("");
	const [loadingText, setLoadingText] = useState(false);
	const [mdRaw, setMdRaw] = useState(false);
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	const [saving, setSaving] = useState(false);
	const [saveMsg, setSaveMsg] = useState("");
	const [officeUrl, setOfficeUrl] = useState("");
	const [officeEngine, setOfficeEngine] = useState<"microsoft" | "google">("microsoft");
	const [officeErr, setOfficeErr] = useState("");
	const [copied, setCopied] = useState(false);
	const stageRef = useRef<HTMLDivElement>(null);

	const editable = ["markdown", "json", "csv", "text"].includes(kind) && file.size <= 2 * 1024 * 1024;
	const imgIdx = useMemo(() => images.findIndex((i) => i.path === file.path), [images, file.path]);
	const hasPrev = kind === "image" && imgIdx > 0;
	const hasNext = kind === "image" && imgIdx >= 0 && imgIdx < images.length - 1;

	const downloadUrl = (p: string, inline = false) =>
		`/api/admin/fs/download?path=${encodeURIComponent(p)}${inline ? "&inline=1" : ""}`;

	useEffect(() => {
		setZoom(1);
		setRotate(0);
		setCopied(false);
		setMdRaw(false);
		setEditing(false);
		setSaveMsg("");
	}, [file.path]);

	const onSaveText = async () => {
		setSaving(true);
		setTextErr("");
		setSaveMsg("");
		try {
			const res = await fetch(`/api/admin/fs/upload?path=${encodeURIComponent(file.path)}&overwrite=1`, {
				method: "PUT",
				headers: {
					"x-nas-csrf": "1",
					"Content-Type": file.mimeType || "text/plain; charset=utf-8",
				},
				body: draft,
				credentials: "same-origin",
			});
			const d = (await res.json().catch(() => ({}))) as { error?: string };
			if (!res.ok) throw new Error(d.error ?? `保存失败 (${res.status})`);
			setText(draft);
			setEditing(false);
			setSaveMsg("已保存");
			setTimeout(() => setSaveMsg(""), 2500);
			onSaved?.();
		} catch (e) {
			setTextErr(e instanceof Error ? e.message : String(e));
		} finally {
			setSaving(false);
		}
	};

	// 原生非 passive wheel 监听，彻底消除滚轮缩放警告与页面穿透滚动
	useEffect(() => {
		const el = stageRef.current;
		if (!el || kind !== "image") return;
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			setZoom((z) => Math.min(4, Math.max(0.25, +(z + (e.deltaY < 0 ? 0.15 : -0.15)).toFixed(2))));
		};
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}, [kind]);

	// 预加载相邻图片
	useEffect(() => {
		if (kind !== "image" || imgIdx < 0) return;
		for (const idx of [imgIdx + 1, imgIdx - 1]) {
			const target = images[idx];
			if (!target) continue;
			const img = new Image();
			img.src = downloadUrl(target.path, true);
		}
	}, [kind, imgIdx, images]);

	// 键盘快捷键：编辑态禁用 Esc 防止误丢草稿，支持 Cmd/Ctrl+S 保存
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (editing) {
				if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
					e.preventDefault();
					void onSaveText();
				}
				return;
			}
			if (e.key === "Escape") onClose();
			else if (e.key === "ArrowLeft" && hasPrev) onSelect(images[imgIdx - 1]!);
			else if (e.key === "ArrowRight" && hasNext) onSelect(images[imgIdx + 1]!);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [editing, draft, onClose, onSelect, hasPrev, hasNext, images, imgIdx]);

	useEffect(() => {
		if (!["markdown", "json", "csv", "text"].includes(kind)) {
			setText(null);
			setTextErr("");
			return;
		}
		const ctrl = new AbortController();
		setLoadingText(true);
		setTextErr("");
		setText(null);
		fetch(downloadUrl(file.path, true), {
			headers: file.size > 2 * 1024 * 1024 ? { Range: "bytes=0-2097151" } : undefined,
			credentials: "same-origin",
			signal: ctrl.signal,
		})
			.then(async (res) => {
				if (!res.ok) throw new Error(`读取文件失败 (${res.status})`);
				const raw = await res.text();
				if (kind === "json") {
					try {
						setText(JSON.stringify(JSON.parse(raw), null, 2));
					} catch {
						setText(raw);
					}
				} else {
					setText(raw);
				}
			})
			.catch((e) => {
				if (e instanceof Error && e.name === "AbortError") return;
				setTextErr(e instanceof Error ? e.message : String(e));
			})
			.finally(() => setLoadingText(false));
		return () => ctrl.abort();
	}, [file.path, file.size, kind]);

	useEffect(() => {
		if (kind !== "office") {
			setOfficeUrl("");
			setOfficeErr("");
			return;
		}
		setOfficeUrl("");
		setOfficeErr("");
		api<{ url: string }>("/api/admin/fs/presign", {
			method: "POST",
			body: JSON.stringify({ path: file.path, method: "GET", expiresIn: 900 }),
		})
			.then((r) => setOfficeUrl(r.url))
			.catch((e) => setOfficeErr(e instanceof Error ? e.message : String(e)));
	}, [file.path, kind]);

	const csvRows = useMemo(() => (kind === "csv" && text ? parseCsv(text) : []), [kind, text]);
	const mdHtml = useMemo(() => (kind === "markdown" && text ? renderMarkdown(text) : ""), [kind, text]);

	const officeEmbed = officeUrl
		? officeEngine === "microsoft"
			? `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(officeUrl)}`
			: `https://docs.google.com/gview?embedded=true&url=${encodeURIComponent(officeUrl)}`
		: "";

	return (
		<div className="modal-mask" onClick={() => (!editing ? onClose() : undefined)}>
			<div className="modal modal-xl" onClick={(e) => e.stopPropagation()}>
				<div className="modal-head">
					<div style={{ minWidth: 0 }}>
						<h3 className="modal-title" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
							{file.name}
						</h3>
						<div style={{ fontSize: 12, color: "var(--muted)", marginTop: 2 }}>
							{file.mimeType} · {fmtBytes(file.size)}
							{kind === "image" && imgIdx >= 0 ? ` · ${imgIdx + 1} / ${images.length}` : ""}
						</div>
					</div>
					<div className="row">
						{kind === "image" && (
							<>
								<button className="btn btn-sm" onClick={() => setZoom((z) => Math.max(0.25, +(z - 0.25).toFixed(2)))}>
									缩小
								</button>
								<button className="btn btn-sm" onClick={() => setZoom(1)}>
									{Math.round(zoom * 100)}%
								</button>
								<button className="btn btn-sm" onClick={() => setZoom((z) => Math.min(4, +(z + 0.25).toFixed(2)))}>
									放大
								</button>
								<button className="btn btn-sm" onClick={() => setRotate((r) => (r + 90) % 360)}>
									旋转
								</button>
							</>
						)}
						{kind === "markdown" && text !== null && !editing && (
							<button className="btn btn-sm" onClick={() => setMdRaw((v) => !v)}>
								{mdRaw ? "渲染视图" : "源码"}
							</button>
						)}
						{editable && text !== null && !editing && (
							<button
								className="btn btn-sm"
								onClick={() => {
									setDraft(text);
									setEditing(true);
									setSaveMsg("");
								}}
							>
								<IconEdit size={13} />
								编辑
							</button>
						)}
						{editing && (
							<>
								<button className="btn btn-sm" onClick={() => setEditing(false)} disabled={saving}>
									取消
								</button>
								<button className="btn btn-sm btn-primary" onClick={() => void onSaveText()} disabled={saving}>
									{saving ? "保存中…" : "保存"}
								</button>
							</>
						)}
						{kind === "office" && (
							<button className="btn btn-sm" onClick={() => setOfficeEngine((v) => (v === "microsoft" ? "google" : "microsoft"))}>
								切换：{officeEngine === "microsoft" ? "Google 预览" : "Office 预览"}
							</button>
						)}
						{text !== null && !editing && (
							<button
								className="btn btn-sm"
								onClick={() => {
									void navigator.clipboard.writeText(text);
									setCopied(true);
									setTimeout(() => setCopied(false), 1800);
								}}
							>
								<IconCopy size={13} />
								{copied ? "已复制" : "复制"}
							</button>
						)}
						<a className="btn btn-sm btn-primary" href={downloadUrl(file.path)}>
							<IconDownload size={13} />
							下载
						</a>
						<button className="icon-btn" onClick={onClose} title="关闭">
							<IconClose size={16} />
						</button>
					</div>
				</div>

				{kind === "image" && (
					<div ref={stageRef} className="lightbox-stage">
						{hasPrev && (
							<button className="lightbox-nav lightbox-prev" onClick={() => onSelect(images[imgIdx - 1]!)} title="上一张">
								<IconChevronLeft size={20} />
							</button>
						)}
						<img
							src={downloadUrl(file.path, true)}
							alt={file.name}
							style={{
								maxWidth: "100%",
								maxHeight: "68vh",
								transform: `scale(${zoom}) rotate(${rotate}deg)`,
								transition: "transform 0.12s ease",
							}}
						/>
						{hasNext && (
							<button className="lightbox-nav lightbox-next" onClick={() => onSelect(images[imgIdx + 1]!)} title="下一张">
								<IconChevronRight size={20} />
							</button>
						)}
					</div>
				)}

				{kind === "video" && (
					<video src={downloadUrl(file.path, true)} controls autoPlay style={{ width: "100%", maxHeight: "70vh", borderRadius: 8, background: "#000" }} />
				)}

				{kind === "audio" && (
					<div style={{ padding: "36px 12px", textAlign: "center" }}>
						<audio src={downloadUrl(file.path, true)} controls autoPlay style={{ width: "100%" }} />
					</div>
				)}

				{kind === "pdf" && (
					<iframe
						src={downloadUrl(file.path, true)}
						title={file.name}
						style={{ width: "100%", height: "72vh", border: "1px solid var(--sep)", borderRadius: 8, background: "#fff" }}
					/>
				)}

				{kind === "office" && (
					<div>
						{officeErr ? (
							<div className="alert alert-err">{officeErr}</div>
						) : !officeEmbed ? (
							<div style={{ padding: 32, textAlign: "center", color: "var(--muted)" }}>正在加载文档预览…</div>
						) : (
							<iframe
								key={officeEmbed}
								src={officeEmbed}
								title={file.name}
								style={{ width: "100%", height: "72vh", border: "1px solid var(--sep)", borderRadius: 8, background: "#fff" }}
							/>
						)}
					</div>
				)}

				{["markdown", "json", "csv", "text"].includes(kind) && (
					<div>
						{file.size > 2 * 1024 * 1024 && (
							<div className="alert alert-warn">文件超过 2 MB，当前仅预览前 2 MB 内容。</div>
						)}
						{loadingText && <div style={{ padding: 24, color: "var(--muted)" }}>正在读取…</div>}
						{saveMsg && <div className="alert">{saveMsg}</div>}
						{textErr && <div className="alert alert-err">{textErr}</div>}
						{!loadingText && !textErr && text !== null && (
							<>
								{editing ? (
									<textarea className="code-editor" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} />
								) : kind === "markdown" && !mdRaw ? (
									<div className="md-body" dangerouslySetInnerHTML={{ __html: mdHtml }} />
								) : kind === "csv" && csvRows.length > 0 ? (
									<div className="doc-scroll">
										<table className="table">
											<thead>
												<tr>
													{csvRows[0]!.map((h, i) => (
														<th key={i}>{h}</th>
													))}
												</tr>
											</thead>
											<tbody>
												{csvRows.slice(1).map((r, ri) => (
													<tr key={ri}>
														{r.map((cell, ci) => (
															<td key={ci} style={{ fontSize: 12.5 }}>
																{cell}
															</td>
														))}
													</tr>
												))}
											</tbody>
										</table>
									</div>
								) : (
									<div className="code-viewer">
										{text.split(/\r?\n/).map((line, idx) => (
											<div key={idx} className="code-line">
												<span className="code-ln">{idx + 1}</span>
												<span className="code-txt">{line || " "}</span>
											</div>
										))}
									</div>
								)}
							</>
						)}
					</div>
				)}

				{kind === "unknown" && (
					<div style={{ padding: "32px 12px", textAlign: "center", color: "var(--muted)" }}>
						暂不支持在线预览此格式，请点击右上角下载。
					</div>
				)}
			</div>
		</div>
	);
}
