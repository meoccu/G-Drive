import { useEffect, useState } from "react";
import { fmtBytes, fmtTime } from "../api";
import { IconDownload, IconFile, IconGitHub, IconMoon, IconSun } from "../components/Icons";

interface PublicShareInfo {
	id: string;
	name: string;
	size: number;
	mime: string;
	needPassword: boolean;
	downloads: number;
	maxDownloads: number;
	expiresAt: number | null;
	createdAt: number;
}

export function SharePublic({
	shareId,
	theme,
	onToggleTheme,
}: {
	shareId: string;
	theme: "light" | "dark";
	onToggleTheme: () => void;
}) {
	const [info, setInfo] = useState<PublicShareInfo | null>(null);
	const [err, setErr] = useState("");
	const [pwd, setPwd] = useState("");
	const [pwdErr, setPwdErr] = useState("");
	const [verified, setVerified] = useState(false);

	useEffect(() => {
		fetch(`/api/share/${encodeURIComponent(shareId)}`)
			.then(async (r) => {
				const d = (await r.json().catch(() => ({}))) as PublicShareInfo & { error?: string };
				if (!r.ok) throw new Error(d.error ?? "分享链接无效");
				setInfo(d);
				if (!d.needPassword) setVerified(true);
			})
			.catch((e) => setErr(e instanceof Error ? e.message : String(e)));
	}, [shareId]);

	const downloadUrl = (inline = false) =>
		`/api/share/${encodeURIComponent(shareId)}/download?${new URLSearchParams({
			...(pwd ? { pwd } : {}),
			...(inline ? { inline: "1" } : {}),
		}).toString()}`;

	const verifyAndDownload = async (e: React.FormEvent) => {
		e.preventDefault();
		setPwdErr("");
		const res = await fetch(downloadUrl(true), { method: "GET", headers: { Range: "bytes=0-0" } });
		if (res.status === 403) {
			setPwdErr("提取码错误，请重新输入");
			return;
		}
		if (!res.ok && res.status !== 206) {
			const d = (await res.json().catch(() => ({}))) as { error?: string };
			setPwdErr(d.error ?? `访问失败 (${res.status})`);
			return;
		}
		setVerified(true);
	};

	const isImg = info?.mime.startsWith("image/");
	const isVideo = info?.mime.startsWith("video/");
	const isAudio = info?.mime.startsWith("audio/");

	return (
		<div className="auth-wrap">
			<div className="auth-box" style={{ maxWidth: 480 }}>
				<div className="row" style={{ justifyContent: "space-between", marginBottom: 18 }}>
					<div className="row" style={{ gap: 8 }}>
						<IconFile size={18} />
						<span style={{ fontWeight: 600, fontSize: 15 }}>文件分享</span>
					</div>
					<button className="icon-btn" onClick={onToggleTheme} title={theme === "dark" ? "切换浅色模式" : "切换深色模式"}>
						{theme === "dark" ? <IconSun size={16} /> : <IconMoon size={16} />}
					</button>
				</div>

				{err ? (
					<div className="alert alert-err">{err}</div>
				) : !info ? (
					<div style={{ color: "var(--muted)", padding: "20px 0", textAlign: "center" }}>正在加载…</div>
				) : (
					<div>
						<div style={{ paddingBottom: 14, marginBottom: 16, borderBottom: "1px solid var(--sep)" }}>
							<div style={{ fontSize: 16, fontWeight: 600, wordBreak: "break-all" }}>{info.name}</div>
							<div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 6 }}>
								{fmtBytes(info.size)} · {info.mime}
							</div>
							<div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 2 }}>
								已下载 {info.downloads}
								{info.maxDownloads > 0 ? ` / ${info.maxDownloads}` : ""} 次 · 有效期：
								{info.expiresAt ? fmtTime(info.expiresAt) : "永久"}
							</div>
						</div>

						{!verified ? (
							<form onSubmit={(e) => void verifyAndDownload(e)}>
								{pwdErr && <div className="alert alert-err">{pwdErr}</div>}
								<div className="field">
									<label>请输入提取码</label>
									<input
										className="input"
										type="password"
										autoFocus
										required
										value={pwd}
										onChange={(e) => setPwd(e.target.value)}
										placeholder="输入提取码"
									/>
								</div>
								<button className="btn btn-primary" type="submit" style={{ width: "100%" }}>
									继续
								</button>
							</form>
						) : (
							<div>
								{isImg && (
									<div style={{ marginBottom: 14, textAlign: "center" }}>
										<img src={downloadUrl(true)} alt={info.name} style={{ maxWidth: "100%", maxHeight: "48vh", borderRadius: 8 }} />
									</div>
								)}
								{isVideo && (
									<video src={downloadUrl(true)} controls style={{ width: "100%", maxHeight: "48vh", borderRadius: 8, marginBottom: 14 }} />
								)}
								{isAudio && <audio src={downloadUrl(true)} controls style={{ width: "100%", marginBottom: 14 }} />}
								<a className="btn btn-primary" href={downloadUrl(false)} style={{ width: "100%" }}>
									<IconDownload size={15} />
									下载文件 ({fmtBytes(info.size)})
								</a>
							</div>
						)}
					</div>
				)}
				<div style={{ marginTop: 18, paddingTop: 12, borderTop: "1px solid var(--sep)", textAlign: "center" }}>
					<a
						href="https://github.com/meoccu/G-Drive"
						target="_blank"
						rel="noreferrer"
						className="row"
						style={{ justifyContent: "center", gap: 6, fontSize: 12, color: "var(--muted)" }}
					>
						<IconGitHub size={13} />
						<span>meoccu/G-Drive</span>
					</a>
				</div>
			</div>
		</div>
	);
}
