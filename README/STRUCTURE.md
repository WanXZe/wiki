# 文件夹与文件作用清单

本文档逐项列出全仓库所有目录与源码文件的职责，方便快速定位代码位置。

---

## 1. 顶层目录与关键文件

| 路径 | 作用 |
|---|---|
| `modules/` | **业务模块总目录**：每个非 `_` 前缀的子目录对应左侧一个一级导航模块，前后端代码同目录维护 |
| `backend/` | **Go 核心底座**：入口 `main.go`、环境配置、SQLite 初始化、JWT 鉴权、自动生成的模块注册表 |
| `frontend/` | **Next.js 核心底座**：全局布局壳、左侧主站导航、顶部模块工具栏、RGB 主题系统、壁纸层、统一动态路由分发 |
| `scripts/sync_modules.go` | **纯 Go 模块同步脚本**：零依赖扫描 `modules/*` 并生成前后端 3 份静态注册表（`go run ./scripts/sync_modules.go`） |
| `README/` | 项目文档目录（开发指南、技术架构、本文件清单） |
| `README.md` | 根目录快速入口总览 |
| `go.mod` / `go.sum` | 根目录统一 Go 模块定义（`module personal-hub`）与依赖锁定文件 |
| `dev.ps1` | Windows 一键开发启动脚本（清残留端口与缓存 → 同步模块 → 编译启动 Go 后端 → 启动 Next.js 前端） |
| `docker-compose.yml` | Docker 容器化生产编排文件 |

---

## 2. `modules/` — 业务模块源码

### 2.1 `modules/blog/` — 博客模块
| 文件 | 作用 |
|---|---|
| `module.json` | 声明一级菜单「博客」及子导航「个人中心 (`/blog`)」「随机主页 (`/blog/random`)」 |
| `backend/module.go` | 管理 `blog_notes` / `blog_categories` / `blog_comments` / `blog_settings`（均含 `user_id` 归属）；提供多空间文章 CRUD、权限校验、随机主页、按用户隔离的壁纸配置（`wall:<uid>`）、空间存储用量/配额管理、按 `blog_uploads/<uid>/` 物理隔离的媒体上传/删除（兼容旧扁平文件） |
| `frontend/blog-workspace.tsx` | 博客核心工作台：登录后默认打开个人空间，访问他人公开空间自动隐藏编辑/导入/删附件控件；支持左侧多级目录树插槽、存储用量/配额弹窗、全文搜索、Markdown 分屏实时编辑、`.md` 批量导入、评论区、壁纸毛玻璃与点击涟漪设置 |
| `frontend/personal.tsx` | 「个人中心」页面入口 |
| `frontend/random.tsx` | 「随机主页」页面入口（随机漫游空间与笔记） |

### 2.2 `modules/devops/` — DevOps 模块（Xterminal 级全栈运维）
| 文件 | 作用 |
|---|---|
| `module.json` | 声明一级菜单「DevOps」及 4 个子模块：「设备总览 (`/devops`)」「设备远控 (`/devops/remote`, 需非本机)」「设备防火墙 (`/devops/firewall`)」「流量日志 (`/devops/traffic`)」 |
| `backend/module.go` | 按 `app.User`（成员自有远程资产）与 `app.Admin`（宿主机监控/终端/本地文件/局域网扫描）双组挂载 `/api/devops/*`；提供 `getOwnedDevice` / `requireDeviceOrHostAdmin` 统一防越权校验、SSH 连通测试、本机与远程资源采集 |
| `backend/vault.go` | **AES-256-GCM 本地加密引擎**（主密钥 `backend/data/.vault_key`）；按 `user_id` 隔离的资产分组、共享凭证库、命令片段、SFTP 书签、联合主键 `(user_id, key)` 工作区偏好与 App Lock PIN，以及 5 种主机配置批量导入导出 |
| `backend/dialer.go` | **高级 SSH 拨号器**：Port Knocking 端口敲门 → SOCKS5/HTTP 代理 → 同属用户校验的多级 Jump Host 跳板机链 → 同属用户校验的凭证/Passphrase 解析 → 30s `keepalive@openssh.com` 应用层心跳 |
| `backend/remote.go` | 远程 SSH PTY WebSocket 交互终端与按 `poolKey{UserID, DeviceID}` 隔离的 **N 分钟后台保活会话池**（含 128KB 断线重连输出缓冲与窗口动态 Resize） |
| `backend/local_pty.go` | **内置本机终端（仅 `admin`）**：通过 WebSocket 桥接宿主机 PowerShell / CMD / WSL / Bash |
| `backend/tunnel.go` | **SSH 端口转发隧道管理器**：按 `user_id` 隔离与设备归属校验，支持 `-L` 本地、`-R` 远程与纯 Go SOCKS5 服务端 `-D` 动态转发，实时统计连接数与字节流量 |
| `backend/sftp_mgr.go` | **原生 Go `pkg/sftp` 文件管理与异步传输队列**：远端 SFTP 按设备归属校验；宿主机本地文件浏览与双栏本地传输队列严格锁定 `admin`，传输任务按 `UserID` 隔离 |
| `backend/nettools.go` | 远程进程管理、仅巡检本人名下设备的并发批量巡检 (`/api/devops/inspect`)、实时 Ping SSE 流、批量 TCP 端口探测（非超管禁止探测回环地址）与仅 `admin` 可用的局域网网段扫描器 |
| `backend/firewall.go` | **智能设备防火墙**：`id=0` 宿主机防火墙严格锁定 `admin`（Windows Defender / 本机 Linux）；`id>0` 远程服务器按设备归属校验并自动识别 `ufw`/`firewalld`/`iptables`/`nftables` |
| `backend/traffic.go` | **全站流量日志与限时封禁引擎**：全局 Gin 中间件采集完整 URL、状态码、完整 HTTP 请求头及异步 IP 地理归属；`device_id=0` 全站流量与全局封禁仅 `admin` 可访问，`device_id>0` 按设备归属隔离 |
| `backend/traffic_remote.go` | **远程持久 SSH 实时流量采集器**：前端切到远程服务器并开启实时刷新时，维持单条持久 SSH 管道自动流式采集（自动探测 Nginx/宝塔/Apache/Caddy/OpenResty 日志 `tail -F`，无 Web 日志时自动降级为 1 秒 `ss` 实时入站连接捕获，闲置 25s 自动断开释放） |
| `frontend/devices.tsx` | 「设备总览与资产中心」：实时资源仪表 + 主题色调设备卡片（非超管自动隐藏本机卡片并默认选中本人首台远程服务器）+ 多级分组/导入导出 + 网络工具箱 + AES-256 凭证库 |
| `frontend/devops-topbar.tsx` | DevOps 模块顶部状态栏：展示当前选中设备（非超管未选远程时提示“未选择远程设备”）并提供快捷跳转 |
| `frontend/remote.tsx` | 「设备远控 · Xterminal 工作台」：多标签会话（非超管隐藏本机终端入口）、单屏/左右/上下分屏、**全组件鼠标拖拽缩放**、8 套终端配色自定义、全屏沉浸模式与安全锁 |
| `frontend/firewall.tsx` | 「设备防火墙」页：随设备总览联动切换，非超管未选远程设备时展示选择引导页 |
| `frontend/traffic.tsx` | 「流量日志」页：按设备独立隔离，非超管未选远程设备时展示选择引导页；支持每秒实时自动刷新、融合式实时+同步按钮、SVG 国旗+物理归属、完整 URL、逐行展开 HTTP 请求头、一键筛选/导出、单 IP/多 IP 批量封禁及分页 |
| `frontend/components/XtermPane.tsx` | 真 `@xterm/xterm` 终端组件（24-bit 真彩、`Ctrl+F` 搜索、选中自动复制、右键粘贴、日志智能着色、防抖动自动重连与 N 分钟保活选择） |
| `frontend/components/SftpDualPane.tsx` | 原生 SFTP 单/双栏文件管理器（本机+远端、盘符切换、书签、在线代码编辑器、可视化 `rwx` 权限弹窗、后台传输队列） |
| `frontend/components/MonitorAndProcPane.tsx` | 远控右侧三合一面板：实时系统监控（CPU 折线/每核、GPU、内存环图、网络速率、磁盘）+ 进程管理 + 设备 Markdown 笔记 |
| `frontend/components/TunnelAndSnippetDrawer.tsx` | 远控底部抽屉：SSH `-L/-R/-D` 隧道控制与命令片段（`{{参数}}` 填充、单终端执行与全分屏广播） |
| `frontend/components/SecurityLockOverlay.tsx` | 工作台安全锁弹窗与锁屏遮罩（WebAuthn Windows Hello / Touch ID + SHA-256 PIN） |
| `frontend/components/VaultAndNetTools.tsx` | 设备总览子组件：AES-256 加密凭证库 CRUD 与网络工具箱（实时 Ping SSE 折线图、局域网扫描、批量 TCP 端口探测） |

### 2.3 `modules/skills/` — 个人 Skill 模块
| 文件 | 作用 |
|---|---|
| `module.json` | 声明一级菜单「个人Skill」及路由 `/skills`、`/skills/:slug` |
| `backend/module.go` | 管理 `skills` 表（含 `user_id`、`author_name`）、公开/个人私有权限隔离、作者/超管写校验与 `/api/raw/skills/:slug` 纯文本直拉接口 |
| `frontend/list.tsx` | Skill 仓库与管理合一页：展示作者名、搜索、分类筛选、一键复制、curl 命令、Raw 直链及仅对作者/超管开放的内联增删改 |
| `frontend/detail.tsx` | Skill 详情页：Markdown 渲染/源码双视图切换、一键下载 `.md` |

### 2.4 `modules/_template/` — 新模块模板
- 复制并移除 `_` 前缀，即可按 [README.md](./README.md) 3 步快速扩展为新的独立业务模块。

---

## 3. `frontend/` — Next.js 前端底座

| 路径 | 作用 |
|---|---|
| `frontend/src/app/layout.tsx` | 根 HTML 布局：注入防闪烁主题脚本、挂载 `WorkspaceProvider`、壁纸层、左侧 `Sidebar`、顶部 `TopModuleNav` 与全宽主内容区 |
| `frontend/src/app/[...slug]/page.tsx` | 统一动态路由分发器：匹配 `module-routes.tsx` 并执行 `requireAuth` 登录守卫与 `requireRole` 角色权限守卫 |
| `frontend/src/app/login/page.tsx` | 「登录 / 注册」双 Tab 认证页（对接 `/api/auth/login` 与 `/api/auth/register`，支持主题自适应并移除明文默认密码提示） |
| `frontend/src/app/globals.css` | 4 套经典主题变量与反色令牌 (`--accent-inv`)、`.dark-surface` 浅色模式保护规则、壁纸毛玻璃与 Markdown 排版样式 |
| `frontend/src/lib/api.ts` | 统一 HTTP 客户端 `apiFetch`（自动携带 JWT Token、解析报错）、`AuthUser` 类型及字节/时长/日期格式化工具 |
| `frontend/src/lib/workspace-context.tsx` | 全局工作区状态总线：维护 `currentUser` 身份与按 `uid` 隔离的 `localStorage` 缓存、当前选中设备（驱动防火墙与流量日志联动）、左侧模块侧边栏插槽、顶部模块工具栏插槽、壁纸配置与 Toast |
| `frontend/src/components/Sidebar.tsx` | 左侧主站导航栏：模块树展开、动态切换槽（主站导航 vs 模块侧边栏）、路由访问流量静默上报、当前用户身份与角色徽章展示及底部主题切换器 |
| `frontend/src/components/TopModuleNav.tsx` | 顶部模块功能栏容器：渲染当前模块注册的顶部工具栏 |
| `frontend/src/components/ThemeSwitcher.tsx` | 可折叠主题面板：4 套经典预设 + RGB 调色盘自定义（实时计算反色 `--accent-inv`） |
| `frontend/src/components/WallpaperLayer.tsx` | 全站壁纸层（透明度/模糊度/毛玻璃联动）与全局鼠标点击涟漪动效 |
| `frontend/src/generated/` | 由 `sync_modules.go` 自动生成的 `modules.ts` 与 `module-routes.tsx`（勿手改） |
| `frontend/next.config.ts` / `tsconfig.json` | 启用 `experimental.externalDir` 支持编译根目录 `modules/*`，配置精确依赖路径别名 |

---

## 4. `backend/` — Go 后端底座

| 路径 | 作用 |
|---|---|
| `backend/cmd/server/main.go` | Go 服务主入口：加载配置、初始化 SQLite、挂载 CORS 与 `GlobalHooks`、区分 `API`/`Public`/`User`/`Admin` 四层路由组并注册认证、成员管理与 `registry.RegisterAll(app)` |
| `backend/pkg/core/app.go` | 暴露给所有业务模块的 `core.App` 结构体（含 `API`/`Public`/`User`/`Admin` 路由组）与 `GlobalHookChain` 全局中间件挂载器 |
| `backend/pkg/config/config.go` | 环境变量配置加载（端口、DB 路径、JWT 密钥、CORS 白名单、默认管理员） |
| `backend/pkg/middleware/auth.go` | JWT 生成/解析、`CurrentUser` 身份提取、`RequireAuth` / `OptionalAuth` / `RequireAdmin` 中间件（支持 Header、Query `?token=`、Cookie） |
| `backend/internal/db/db.go` | SQLite WAL 模式初始化、`users` 表（含 `status` 列增量迁移）与默认管理员账号自动建表 |
| `backend/internal/handler/auth.go` | 注册 `/api/auth/register`（强写 `role='user'`）、登录 `/api/auth/login`（含禁用状态拦截）、用户信息 `/api/auth/me`、改密 `/api/auth/password` 及超管成员管理 `/api/admin/users*` |
| `backend/internal/registry/generated_modules.go` | 自动生成的模块总注册入口（由 `sync_modules.go` 维护，勿手改） |
| `backend/data/` | 运行时本地数据目录：`hub.db`（SQLite 主库）、`.vault_key`（AES-256 本地主密钥）、`blog_uploads/<userID>/`（按用户隔离的博客媒体目录） |
