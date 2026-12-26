<div align="center">

# DevHub

**模块化多用户全栈个人平台：博客知识库 · Xterminal 级 DevOps 远控工作台 · 个人 Skill 仓库 · 管理员后台**

**Modular Multi-Tenant Personal Platform: Multi-Space Markdown Blog · Xterminal-Grade DevOps Workbench · Personal Skill Registry · Admin Console**

[中文介绍](#-中文介绍) · [English Documentation](#-english-documentation)

</div>

---

## 🇨🇳 中文介绍

### 项目简介

**DevHub** 是一个采用**垂直模块化架构（Vertical Modular Architecture）**构建的多用户全栈平台。后端基于 **Go 1.24 + Gin + SQLite (WAL)**，前端基于 **Next.js 15 + React 19 + TypeScript + Tailwind CSS v4**。

核心设计理念是「**极简核心底座 + `modules/*` 业务插件目录**」：新增任意业务页面或完整前后端功能时，只需在 `modules/<模块名>/` 下放置 `module.json`、`backend/` 与 `frontend/`，运行零依赖纯 Go 脚本 `go run ./scripts/sync_modules.go` 即可自动完成 Go 路由挂载与 Next.js 导航/页面注册。

### 核心功能模块

1. **博客知识库 (`modules/blog`)**
   - 多用户个人空间与多级目录树（左侧「主站导航 / 博客目录」动态切换）
   - 分屏 Markdown 实时编辑器、批量导入 `.md` 文件、随机主页漫游、评论系统
   - 按用户目录物理隔离的媒体上传（`blog_uploads/<uid>/`）与服务端硬配额校验
   - 全局动态壁纸、毛玻璃质感、透明度/模糊度调节与鼠标点击涟漪动效

2. **DevOps 运维工作台 (`modules/devops`)**
   - **设备总览与资产中心**：多级资产分组、批量导入/导出（OpenSSH / FinalShell / Xshell / PuTTY / JSON）、卡片内嵌多机并发实时巡检、AES-256-GCM 本地加密凭证库
   - **Xterminal 级设备远控**：真 `@xterm/xterm` 24-bit 终端、N 分钟切页后台保活池、多标签/左右上下分屏与全组件鼠标拖拽缩放、多级跳板机（Jump Host）+ SOCKS5/HTTP 代理 + 端口敲门（Port Knocking）、原生 SFTP 文件管理（在线代码编辑、可视化 `chmod`）、实时性能监控/进程管理/运维笔记、命令片段与全分屏广播
   - **智能设备防火墙**：自动识别 UFW / Firewalld / iptables / nftables / Windows Defender 防火墙，支持一键总开关、单端口/批量放行与封禁、端口流量统计与排序
   - **独立流量日志与 IP 封禁**：按设备独立隔离的全 URL 访问日志、国旗与物理归属地解析、可展开 HTTP 请求头、1 秒实时自动刷新（远程持久 SSH 流式采集，无 Nginx 日志自动降级为 `ss` 入站捕获）、单 IP/多 IP 批量限时封禁与 CSV/JSON 导出

3. **个人 Skill 仓库 (`modules/skills`)**
   - 公开 / 私有 Skill 隔离管理、按标签与分类检索、Markdown 渲染/源码切换
   - 原生 `/api/raw/skills/:slug` 纯文本直拉接口与一键 `curl` 复制

4. **管理员后台 (`modules/Admin`)**
   - 全站系统概览（用户数、文章/Skill/托管设备/流量日志/封禁与磁盘占用）
   - 成员生命周期管理：实时禁用/启用（JWT 即时失效）、强制重置密码（支持一键生成随机 UUID 强密码）、调整用户博客配额、级联删除普通账号

5. **模块可见性三态控制 (`module.json` -> `visibility`)**

   | 标记 | 上传 GitHub | 网站访问权限 | 说明 |
   |---|---|---|---|
   | `public` | 是 | 仅注册/登录用户 | 未登录访问自动跳转登录页，后端拦截未登录请求 |
   | `personal` | 是 | 仅管理员 (`admin`) | 源码公开在仓库，站点运行期仅管理员可见与调用 |
   | `private` | **否** | 仅管理员 (`admin`) | `sync_modules.go` 自动写入 `.gitignore` 并通过本地 `pre-commit` 钩子禁止误提交，站点仅管理员可访问 |

   > 所有自动生成的注册表文件（`backend/internal/registry/generated_modules.go`、`frontend/src/generated/modules.ts`、`frontend/src/generated/module-routes.tsx`）均不进入 Git 追踪，克隆仓库后执行 `go run ./scripts/sync_modules.go`（`dev.ps1`、`npm run dev/build` 与 `Dockerfile` 均已自动执行）即可生成。

6. **多租户与公网安全加固**
   - 四层路由鉴权体系：`API`（公开）/ `Public`（可选鉴权）/ `User`（登录成员）/ `Admin`（仅超管）
   - 宿主机控制面（`id=0` 本机监控、本机终端、本机文件系统、本机防火墙、全站流量、局域网扫描、SSH 隧道）严格锁定 `admin`
   - 非超管全链路 SSRF 防护（拦截回环、RFC1918 私网、云元数据 `169.254.169.254`）、登录/注册 IP 限流、WebSocket `Origin` 校验、反代可信 IP 识别、安全响应头与流量日志自动滚动清理

### 架构总览

```mermaid
flowchart LR
    U[Browser / Client] --> P[Nginx / Caddy HTTPS]
    P -->|/api/* & WS| GO[Go 1.24 + Gin Backend :8080]
    P -->|/*| FE[Next.js 15 Frontend :3001]
    GO --> DB[(SQLite WAL + AES-256 Vault)]
    GO -->|SSH / SFTP / Tail| VPS[Managed Remote Servers]
    SYNC[scripts/sync_modules.go] -.->|Auto-Register| GO
    SYNC -.->|Auto-Register| FE
```

### 快速开始

#### 1. 环境要求
- Go `1.24+`（纯 Go SQLite `modernc.org/sqlite`，无需 CGo / GCC）
- Node.js `20+` & npm `10+`

#### 2. 本地开发启动
```bash
# 1. 同步 modules/* 注册表
go run ./scripts/sync_modules.go

# 2. 启动 Go 后端 (默认 :8080)
go run ./backend/cmd/server

# 3. 启动 Next.js 前端 (默认 :3001)
cd frontend && npm install && npm run dev
```
Windows 用户可直接运行根目录 `./dev.ps1`。

#### 3. 生产环境变量说明
| 变量名 | 说明 | 示例 |
|---|---|---|
| `GIN_MODE` | 生产请设为 `release` | `release` |
| `BIND_ADDR` | 监听地址（反代后建议 `127.0.0.1`） | `127.0.0.1` |
| `PORT` | 后端端口 | `8080` |
| `DB_PATH` | SQLite 数据库路径 | `/opt/devhub/data/hub.db` |
| `JWT_SECRET` | 32 位以上随机签名密钥 | `<random-hex-secret>` |
| `ADMIN_USERNAME` | 初始管理员用户名 | `admin` |
| `ADMIN_PASSWORD` | 初始管理员强密码 | `<strong-password>` |
| `ALLOWED_ORIGINS` | 允许跨域与 WebSocket 的域名列表 | `https://example.com` |
| `DISABLE_REGISTER` | 设为 `1` 可关闭公开注册 | `0` |
| `OTP_BASE` | 邮箱验证码服务地址（同机 `127.0.0.1:8025`） | `http://127.0.0.1:8025` |
| `OTP_KEY` | 邮箱验证码服务 Bearer 密钥（配置后自动开启注册/找回密码邮箱验证） | `<your-otp-key>` |
| `NEXT_PUBLIC_API_BASE` | 前端 API 前缀（同域反代留空即可） | *(empty for same-origin)* |

---

## 🇬🇧 English Documentation

### Overview

**DevHub** is a **vertically modular, multi-tenant full-stack platform** combining a multi-space Markdown blog, an Xterminal-grade web DevOps workbench, a personal Skill/prompt registry, and an administrator control console.

- **Backend**: Go 1.24 · Gin · pure-Go SQLite (`modernc.org/sqlite`, WAL mode) · native `x/crypto/ssh` & `pkg/sftp` · AES-256-GCM local credential vault
- **Frontend**: Next.js 15 (App Router) · React 19 · TypeScript · Tailwind CSS v4 · `@xterm/xterm` · custom RGB & complementary-color theme engine
- **Zero-Dependency Module Sync**: Drop any new feature folder into `modules/<name>/` with a `module.json` manifest and run `go run ./scripts/sync_modules.go` to auto-generate both Go backend registrations and Next.js navigation/routes.

### Key Capabilities

| Module | Highlights |
|---|---|
| **Blog (`modules/blog`)** | Per-user personal spaces, nested directory tree, split-pane Markdown editor, batch `.md` import, random space explorer, isolated per-user uploads (`blog_uploads/<uid>/`) with hard server-side quota enforcement, glassmorphism wallpapers & click-ripple effects. |
| **DevOps (`modules/devops`)** | Multi-tier server asset groups, 5-format host import/export (OpenSSH, FinalShell, Xshell, PuTTY, JSON), AES-256-GCM encrypted credential vault, concurrent multi-server health inspection, full `@xterm/xterm` 24-bit terminal with N-minute background keep-alive pool, split panes with drag-to-resize, Jump Host chains / SOCKS5·HTTP proxy / Port Knocking, native SFTP file manager & inline editor, smart firewall manager (UFW / Firewalld / iptables / nftables / Windows Defender), and per-device real-time traffic logs with single/batch IP banning. |
| **Skills (`modules/skills`)** | Public & private prompt/playbook registry with author attribution, tag/category search, Markdown/raw toggle, and `/api/raw/skills/:slug` direct `curl` endpoint. |
| **Admin (`modules/Admin`)** | Site-wide telemetry dashboard and member management: instant disable/enable (real-time JWT revocation), forced password reset with UUID generator, per-user blog quota control, and cascading account deletion. |

### Module Visibility Tiers (`module.json` -> `visibility`)

| Tier | Pushed to GitHub | Runtime Access | Mechanism |
|---|---|---|---|
| `public` | Yes | Registered / logged-in users | Redirects unauthenticated visitors to `/login`; backend upgrades module `Public` routes to `RequireAuth` |
| `personal` | Yes | Admins (`role == "admin"`) only | Source tracked in Git; hidden from non-admin sidebar, `403` on routes, backend locks all groups to `Admin` |
| `private` | **No** | Admins (`role == "admin"`) only | Auto-added to `.gitignore` by `scripts/sync_modules.go`, blocked by local `pre-commit` hook, and backend-locked to `Admin` |

> Generated registries (`backend/internal/registry/generated_modules.go`, `frontend/src/generated/modules.ts`, `frontend/src/generated/module-routes.tsx`) are gitignored and regenerated automatically by `go run ./scripts/sync_modules.go` (wired into `dev.ps1`, `frontend/package.json`, and Dockerfiles).

### Security Architecture

- **4-Tier Route Groups**: `API` (unauthenticated) · `Public` (optional auth) · `User` (authenticated + live DB active status check) · `Admin` (`RequireAuth` + `RequireAdmin`).
- **Host Lockdown (`device_id = 0`)**: Localhost metrics, local PTY shell, local filesystem SFTP dual-pane, LAN scanner, SSH port-forwarding tunnels, localhost firewall, and global traffic logs/bans are strictly restricted to `admin`.
- **Public Exposure Hardening**: Non-admin SSRF defense (blocks loopback, RFC1918 private ranges, and cloud metadata `169.254.169.254`), per-IP sliding-window rate limiting on login/register, WebSocket `Origin` validation, trusted-proxy IP extraction, security HTTP headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`), and automatic 50,000-row retention cap for traffic logs.

### Quick Start

```bash
# 1. Sync modular routes & Go registry
go run ./scripts/sync_modules.go

# 2. Start Go backend (http://localhost:8080)
go run ./backend/cmd/server

# 3. Start Next.js frontend (http://localhost:3001)
cd frontend && npm install && npm run dev
```

### Project Layout

```text
.
├── backend/                # Go core runtime (config, SQLite WAL, JWT/rate-limit middleware, auth & user admin)
├── frontend/               # Next.js 15 shell (Sidebar, TopModuleNav, RGB ThemeSwitcher, dynamic [...slug] router)
├── modules/
│   ├── blog/               # Multi-space Markdown blog + isolated uploads + wallpaper engine
│   ├── devops/             # Xterminal SSH/SFTP/Monitor/Firewall/Traffic/Vault workbench
│   ├── skills/             # Personal & public Skill registry + raw curl endpoint
│   ├── Admin/              # Admin-only overview & user management console
│   └── _template/          # Starter template for adding new vertical modules
├── scripts/sync_modules.go # Pure-Go zero-dependency module auto-discovery generator
└── docker-compose.yml      # Containerized production stack
```

### License

MIT
