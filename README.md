# G-Drive

基于 **Cloudflare Workers + D1 + Durable Objects** 与 **纯自研 Google Drive API v3 驱动** 构建的轻量化私有云盘 / NAS 管理器。

- 无需自购 VPS，直接部署在 Cloudflare 全球边缘网络，天然直连 Google Drive API。
- 原生 macOS / iCloud 极简风格界面，支持浅色 / 深色双主题自适应切换。
- 支持多盘挂载、WebDAV 协议、外部项目独立账密凭证生成、图床直链、密码外链分享与回收站还原。

> **开源协议**：本项目采用 **CC BY-NC-SA 4.0（署名-非商业性使用-相同方式共享 4.0 国际）** 协议开源，个人学习与自用免费，禁止商业用途。详见 [LICENSE](LICENSE)。

---

## 界面预览

### 存储概览（浅色模式）
![存储概览](https://raw.githubusercontent.com/meoccu/G-Drive/main/docs/screenshots/dashboard-light.png)

### 登录页（浅色模式）
![登录页](https://raw.githubusercontent.com/meoccu/G-Drive/main/docs/screenshots/login-light.png)

### 文件管理（深色模式）
![文件管理](https://raw.githubusercontent.com/meoccu/G-Drive/main/docs/screenshots/files-dark.png)

### 开放访问凭证中心（为其他项目生成独立账密）
![访问凭证中心](https://raw.githubusercontent.com/meoccu/G-Drive/main/docs/screenshots/credentials-light.png)

### 外链分享管理
![外链分享](https://raw.githubusercontent.com/meoccu/G-Drive/main/docs/screenshots/shares-light.png)

---

## 核心特性

1. **纯自研 Google Drive API v3 驱动 (`src/drive.ts`)**
   - 仅依赖标准 Web APIs（`fetch` / `ReadableStream` / `FixedLengthStream`），无 Node 私有依赖。
   - 支持 OAuth 2.0 授权、Durable Object 单飞 Token 刷新锁、Resumable Upload 大文件直传、HTTP Range 流式播放与 Changes API 增量同步。
2. **完整文件管理与在线预览**
   - 支持列表 / 缩略图网格视图、拖拽上传、表头排序、跨盘快速搜索、批量移动/复制/下载/生成直链/删除。
   - 支持图片灯箱画廊（缩放/旋转/键盘翻页/相邻预加载）、Markdown 渲染、CSV 表格、JSON/代码行号阅读与**在线编辑保存**、PDF 及 Office 文档在线预览。
   - 支持 Google Drive 回收站查看、一键还原与彻底删除。
3. **直链图床与密码外链分享**
   - 直链支持自定义有效期（1 小时 ~ 1 年 / 永久有效），自动附带跨站图片响应头与 Cloudflare 边缘缓存，可直接作为网站 `<img>` 或 Markdown 图床 URL。
   - 支持创建带提取码、有效期和下载次数上限的独立公开分享页 (`/s/:id`)。
4. **开放接口与外部项目凭证中心 (`/api/v1` & `/dav`)**
   - 一键为博客、图床、备份脚本或影音客户端（Infuse / Kodi / Finder / RaiDrive）生成独立 **AK/SK、Bearer Token 与 WebDAV 账密**。
   - 支持目录沙箱隔离（Chroot）、细粒度权限（`read`/`write`/`delete`/`share`）、IP 白名单、日请求限流、密钥轮换与一键吊销。
   - 内置 OpenAPI 3.1 文档 (`/api/v1/openapi.json`) 与操作审计日志 CSV 导出。

---

## 快速部署（Cloudflare）

### 1. 克隆并安装依赖
```bash
git clone https://github.com/meoccu/G-Drive.git
cd G-Drive
npm install
```

### 2. 登录 Cloudflare 并部署
```bash
# 登录 Cloudflare
npx cf auth login

# 如需绑定自定义域名，通过 CF_DOMAIN 环境变量传入（不传则使用默认 workers.dev）
# PowerShell: $env:CF_DOMAIN="drive.example.com"
# Bash: export CF_DOMAIN=drive.example.com

# 准备首次部署所需的 Secrets JSON（切勿提交到 Git）
# {
#   "ADMIN_PASSWORD": "你的管理后台强密码",
#   "MASTER_KEY": "随机32字节密钥",
#   "GOOGLE_CLIENT_ID": "your-google-client-id.apps.googleusercontent.com",
#   "GOOGLE_CLIENT_SECRET": "your-google-client-secret"
# }
npx cf deploy --secrets-file ./secrets.json
```

### 3. Google Cloud OAuth 配置
1. 在 [Google Cloud Console](https://console.cloud.google.com/) 启用 **Google Drive API**。
2. 在 **Google Auth Platform → 目标群体** 将应用发布为 **生产环境**（避免测试模式下 Refresh Token 7 天过期）。
3. 创建 **OAuth 2.0 Web 应用客户端**：
   - 已获授权的 JavaScript 来源：`https://<你的域名>`
   - 已获授权的重定向 URI：`https://<你的域名>/oauth/google/callback`
4. 将客户端 ID 与密钥填入 Secrets 后，登录管理后台 → **云盘** 授权连接即可使用。

---

## 本地开发

```bash
cp .dev.vars.example .dev.vars
# 编辑 .dev.vars 填入测试用密钥
npm run dev
```

常用命令：
```bash
npm run typecheck  # 类型生成与检查
npm test           # 运行 Cloudflare Workers 集成测试
npm run build      # 构建前端静态资源与 Worker
```

---

## 协议声明

本项目基于 [CC BY-NC-SA 4.0](LICENSE) 开源，仅供个人学习、研究与非商业用途使用。
