import { lazy, Suspense, useEffect, useState } from "react";
import { api, type HealthInfo } from "./api";
import { IconClock, IconCloud, IconFolder, IconGitHub, IconHome, IconKey, IconLogout, IconMoon, IconShare, IconSun } from "./components/Icons";

const REPO_URL = "https://github.com/meoccu/G-Drive";

const Accounts = lazy(() => import("./pages/Accounts").then((m) => ({ default: m.Accounts })));
const Audit = lazy(() => import("./pages/Audit").then((m) => ({ default: m.Audit })));
const Credentials = lazy(() => import("./pages/Credentials").then((m) => ({ default: m.Credentials })));
const Dashboard = lazy(() => import("./pages/Dashboard").then((m) => ({ default: m.Dashboard })));
const Files = lazy(() => import("./pages/Files").then((m) => ({ default: m.Files })));
const SharePublic = lazy(() => import("./pages/SharePublic").then((m) => ({ default: m.SharePublic })));
const Shares = lazy(() => import("./pages/Shares").then((m) => ({ default: m.Shares })));

const NAV = [
	{ id: "dashboard", label: "概览", Icon: IconHome },
	{ id: "files", label: "文件", Icon: IconFolder },
	{ id: "shares", label: "分享", Icon: IconShare },
	{ id: "accounts", label: "云盘", Icon: IconCloud },
	{ id: "credentials", label: "访问凭证", Icon: IconKey },
	{ id: "audit", label: "操作记录", Icon: IconClock },
] as const;

type TabId = (typeof NAV)[number]["id"];

function tabFromLocation(): TabId {
	const p = window.location.pathname.replace(/^\//, "").split("/")[0] ?? "";
	if (NAV.some((n) => n.id === p)) return p as TabId;
	return "dashboard";
}

function getPublicShareId(): string | null {
	const m = window.location.pathname.match(/^\/s\/([^/]+)/);
	return m ? decodeURIComponent(m[1]!) : null;
}

function initialTheme(): "light" | "dark" {
	const saved = localStorage.getItem("nas_theme");
	if (saved === "light" || saved === "dark") return saved;
	return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function App() {
	const [theme, setTheme] = useState<"light" | "dark">(initialTheme);
	const [health, setHealth] = useState<HealthInfo | null>(null);
	const [tab, setTab] = useState<TabId>(tabFromLocation);
	const [password, setPassword] = useState("");
	const [loginErr, setLoginErr] = useState("");
	const [loggingIn, setLoggingIn] = useState(false);

	const shareId = getPublicShareId();

	useEffect(() => {
		document.documentElement.setAttribute("data-theme", theme);
		localStorage.setItem("nas_theme", theme);
	}, [theme]);

	useEffect(() => {
		const onPop = () => setTab(tabFromLocation());
		window.addEventListener("popstate", onPop);
		return () => window.removeEventListener("popstate", onPop);
	}, []);

	const toggleTheme = () => setTheme((t) => (t === "dark" ? "light" : "dark"));

	const checkHealth = async () => {
		try {
			setHealth(await api<HealthInfo>("/api/health"));
		} catch (e) {
			setLoginErr(e instanceof Error ? e.message : String(e));
		}
	};

	useEffect(() => {
		if (!shareId) void checkHealth();
	}, [shareId]);

	const navigate = (next: string) => {
		const id = (NAV.some((n) => n.id === next) ? next : "dashboard") as TabId;
		setTab(id);
		const url = id === "dashboard" ? "/" : `/${id}`;
		if (window.location.pathname !== url) window.history.pushState({}, "", url);
	};

	const onLogin = async (e: React.FormEvent) => {
		e.preventDefault();
		setLoggingIn(true);
		setLoginErr("");
		try {
			await api("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) });
			setPassword("");
			await checkHealth();
		} catch (e2) {
			setLoginErr(e2 instanceof Error ? e2.message : String(e2));
		} finally {
			setLoggingIn(false);
		}
	};

	const onLogout = async () => {
		await api("/api/auth/logout", { method: "POST" });
		await checkHealth();
	};

	if (shareId) {
		return (
			<Suspense fallback={<div className="auth-wrap"><div className="auth-box">正在加载…</div></div>}>
				<SharePublic shareId={shareId} theme={theme} onToggleTheme={toggleTheme} />
			</Suspense>
		);
	}

	if (!health) {
		return (
			<div className="auth-wrap">
				<div className="auth-box" style={{ textAlign: "center", color: "var(--muted)" }}>
					正在加载…
				</div>
			</div>
		);
	}

	if (!health.authenticated) {
		return (
			<div className="auth-wrap">
				<div className="auth-box">
					<div className="row" style={{ justifyContent: "space-between", marginBottom: 22 }}>
						<div className="row" style={{ gap: 10 }}>
							<div className="brand-mark">
								<IconCloud size={16} />
							</div>
							<div>
								<div className="brand-title">GDrive NAS</div>
								<div className="brand-sub">私有文件管理</div>
							</div>
						</div>
						<button className="icon-btn" onClick={toggleTheme} title={theme === "dark" ? "切换浅色模式" : "切换深色模式"}>
							{theme === "dark" ? <IconSun size={16} /> : <IconMoon size={16} />}
						</button>
					</div>

					{!health.configured && (
						<div className="alert alert-warn">
							尚未完成初始化配置，缺少：<code>{health.missing.join(", ")}</code>
						</div>
					)}

					{loginErr && <div className="alert alert-err">{loginErr}</div>}

					<form onSubmit={(e) => void onLogin(e)}>
						<div className="field">
							<label>管理员密码</label>
							<input
								className="input"
								type="password"
								autoFocus
								required
								value={password}
								onChange={(e) => setPassword(e.target.value)}
								placeholder="输入密码"
							/>
						</div>
						<button
							className="btn btn-primary"
							type="submit"
							style={{ width: "100%" }}
							disabled={loggingIn || !health.configured}
						>
							{loggingIn ? "正在验证…" : "登录"}
						</button>
					</form>
					<div style={{ marginTop: 18, paddingTop: 14, borderTop: "1px solid var(--sep)", textAlign: "center" }}>
						<a
							href={REPO_URL}
							target="_blank"
							rel="noreferrer"
							className="row"
							style={{ justifyContent: "center", gap: 6, fontSize: 12, color: "var(--muted)" }}
						>
							<IconGitHub size={14} />
							<span>meoccu/G-Drive</span>
						</a>
					</div>
				</div>
			</div>
		);
	}

	const currentNav = NAV.find((n) => n.id === tab) ?? NAV[0];

	return (
		<div className="layout">
			<aside className="sidebar">
				<div className="brand">
					<div className="brand-mark">
						<IconCloud size={15} />
					</div>
					<div>
						<div className="brand-title">GDrive NAS</div>
						<div className="brand-sub">文件管理</div>
					</div>
				</div>
				<nav className="nav">
					{NAV.map(({ id, label, Icon }) => (
						<button key={id} className={`nav-item ${tab === id ? "active" : ""}`} onClick={() => navigate(id)}>
							<Icon size={16} />
							<span>{label}</span>
						</button>
					))}
				</nav>
				<div className="sidebar-footer">
					<a className="nav-item" href={REPO_URL} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
						<IconGitHub size={16} />
						<span>GitHub</span>
					</a>
					<button className="nav-item" onClick={() => void onLogout()}>
						<IconLogout size={16} />
						<span>退出登录</span>
					</button>
				</div>
			</aside>
			<div className="main-col">
				<header className="topbar">
					<h2 className="topbar-title">{currentNav.label}</h2>
					<div className="row">
						<button className="icon-btn" onClick={toggleTheme} title={theme === "dark" ? "切换浅色模式" : "切换深色模式"}>
							{theme === "dark" ? <IconSun size={16} /> : <IconMoon size={16} />}
						</button>
					</div>
				</header>
				<main className="main">
					<Suspense fallback={<div style={{ color: "var(--muted)", padding: "24px 0" }}>正在加载…</div>}>
						{tab === "dashboard" && <Dashboard onNavigate={navigate} />}
						{tab === "files" && <Files />}
						{tab === "shares" && <Shares />}
						{tab === "accounts" && <Accounts />}
						{tab === "credentials" && <Credentials />}
						{tab === "audit" && <Audit />}
					</Suspense>
				</main>
			</div>
		</div>
	);
}
