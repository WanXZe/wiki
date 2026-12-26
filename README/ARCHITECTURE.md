# 技术架构详解（用 Python 建站经验看懂 DevHub 底层原理）

整套系统由 **「极简前后端底座」 + 「`modules/*` 业务插件目录」** 组成。下面用你熟悉的 Python Web 架构做类比，把每个核心机制讲透。

---

## 一、模块自动发现机制（相当于 Python 的插件自动注册）

如果你用 Python 写过插件化网站，通常会在启动时用 `os.listdir("modules")` + `importlib.import_module()` 扫描目录并把每个模块的 `APIRouter` / `Blueprint` 注册进主应用。

因为 Go 和 TypeScript 是**静态编译语言**（不能像 Python 那样运行时随意 `importlib` 动态加载代码），本项目用纯 Go 脚本 [sync_modules.go](file:///d:/Code/AiCode/Options/个人网站/scripts/sync_modules.go)（仅用 Go 标准库，零外部依赖）在**启动/编译前**做了同样的事：

1. 扫描根目录 `modules/*`（跳过 `_` 开头的模板文件夹），解析每个模块的 `module.json`；
2. 自动生成 **3 份注册代码（不要手改）**：
   - `backend/internal/registry/generated_modules.go`：自动 `import` 所有模块的 Go 后端并调用 `Register(app)`；
   - `frontend/src/generated/modules.ts`：生成左侧导航树的数据结构；
   - `frontend/src/generated/module-routes.tsx`：生成 `URL → 前端组件` 的路由表。

**好处**：你扩展业务时只需要往 `modules/` 里加文件夹，像 Python 插件一样省心，同时享受 Go/TS 的编译期报错保护。

---

## 二、后端架构详解（Go + Gin + SQLite）

### 1. 底座如何把能力交给模块？

在 Python FastAPI 里，你常通过 `Depends()` 或全局对象把 `db`、`app` 传给子路由。本项目把公共能力统一打包在 [backend/pkg/core/app.go](file:///d:/Code/AiCode/Options/个人网站/backend/pkg/core/app.go) 的 `core.App` 结构体里传给每个模块：

- `app.DB`：SQLite 连接池（等价于 Python `sqlite3.connect` + WAL 并发读模式，零外部数据库依赖）；
- `app.API` / `app.Public` / `app.User` / `app.Admin`：四个鉴权级别的路由前缀（分别对应：无鉴权公开接口、可选鉴权、已登录成员 `RequireAuth`、超级管理员专属 `RequireAuth + RequireAdmin()`）；
- `app.GlobalHooks`：全局中间件链（等价于 FastAPI `@app.middleware("http")`），允许 `devops` 模块在不改 `main.go` 的前提下，统一拦截全站 HTTP 请求做**流量日志采集与 IP 封禁**。

### 1.5 多用户（多租户）与宿主机权限收口架构

系统将角色划分为 **超级管理员 (`admin`)** 与 **普通成员 (`user`)**，公开注册接口 `POST /api/auth/register` 服务端硬编码 `role='user'`，彻底杜绝越权注册；所有增量 SQLite 迁移均自动回填存量数据至 `user_id = 1`，保证历史单用户库平滑无损升级：

| 模块 | 数据隔离边界 | 权限与防越权规则 |
|---|---|---|
| **用户体系** | `users.status`（`active`/`disabled`）、JWT + 实时状态检查 | 超管通过 `GET /api/admin/users` 与 `PATCH /api/admin/users/:id/status` 管理成员；禁用账号立刻拦截登录与 `/api/auth/me` |
| **个人 Skill** | `skills(user_id, author_name)` | 访客仅见 `is_public=1`；成员可见全站公开 + 本人私有 Skill；编辑/删除仅限作者本人或超管 |
| **博客模块** | `blog_notes/categories/comments/settings` 加 `user_id`；媒体按 `blog_uploads/<userID>/` 物理分目录；壁纸按键 `wall:<userID>` 隔离 | 成员默认进入同名个人空间，只能改删自己空间的文章/分类/配额/媒体（兼容读取旧版扁平附件）；他人公开空间自动隐藏编辑与上传控件 |
| **DevOps 资产** | `devops_devices/groups/credentials/tunnels/snippets/bookmarks` 加 `user_id`；`devops_prefs` 升级联合主键 `(user_id, key)`；SSH 会话池按 `poolKey{UserID, DeviceID}` 隔离；传输队列按 `TransferJob.UserID` 过滤 | 所有远程设备、凭证、跳板机链、隧道、SFTP、防火墙、流量日志均通过 `getOwnedDevice` / `ownsCredential` 校验归属，跨账号操作一律 `403` |
| **宿主机控制面 (`id=0`)** | 仅 `admin` 角色可见与调用 | `/devops/metrics/local`、`/devops/local/ws/terminal`、`/devops/local/files`、`/devops/net/scan`、宿主机双栏传输 `enqueueTransfer`、`device_id=0` 本机防火墙与全站流量日志/封禁均强锁 `admin`（普通成员请求一律 `403`，前端自动隐藏并引导选择自己的远程服务器） |

### 2. DevOps 9 大后端子引擎（对应 Python 生态实现思路）

| 模块/文件 | 用 Python 思维理解它干了什么 | 关键工程细节 |
|---|---|---|
| **凭证库与导入导出**<br>`vault.go` | 类似用 `cryptography` 把密码加密存 `sqlite3`，再写几个文本解析器 | 首次启动在 `backend/data/.vault_key` 生成 32 字节本地主密钥，用 **AES-256-GCM** 加密所有密码和 SSH 私钥（不上传云端）；支持解析 OpenSSH / FinalShell / Xshell / PuTTY / JSON 批量导入 |
| **高级 SSH 拨号器**<br>`dialer.go` | 升级版 `paramiko.SSHClient().connect()` | 统一负责所有 SSH 连接：先按序发 TCP/UDP **端口敲门** → 可选走 **SOCKS5/HTTP 代理** → 可选递归连 **多级跳板机** → 从凭证库解密密码/私钥/口令 → 开后台协程每 30 秒发心跳保活 |
| **SSH 终端与后台保活池**<br>`remote.go` | `websockets` + `paramiko.invoke_shell()` + 内存字典缓存会话 | 用内存 `map[poolKey{UserID, DeviceID}]session` 按用户与设备双键隔离保存活跃 SSH 和最近 128KB 输出缓冲；你切到别的页面时不断开 SSH，而是启动 `N 分钟` 倒计时，切回来秒接管原命令行 |
| **本机终端**<br>`local_pty.go` | `subprocess.Popen(["powershell"])` 管道接到 WebSocket | 在网页里直接打开本机 PowerShell / CMD / WSL / Bash |
| **SSH 端口转发隧道**<br>`tunnel.go` | 类似 `sshtunnel` 库 + 自写了一个纯代码 SOCKS5 代理 | 支持 `-L` 本地映射、`-R` 远程穿透、`-D` 动态 SOCKS5 代理，用原子计数器实时统计活跃连接数和上下行流量 |
| **原生 SFTP 与异步队列**<br>`sftp_mgr.go` | 类似 `paramiko.SFTPClient` + 后台任务队列（类似简化版 Celery） | 走原生 SFTP 二进制协议列目录、在线编辑（可选自动生成 `.bak` 备份）、修改 `chmod` 权限、枚举本机磁盘盘符，以及可取消的后台并发上传/下载队列 |
| **智能设备防火墙**<br>`firewall.go` | 本机调用 `subprocess` 执行 PowerShell/`netsh`；远程通过 SSH 跑探测脚本 | `device_id=0`（本机）读取 Windows Defender 防火墙和监听端口/进程；远程或 Linux 自动识别 `ufw` / `firewalld` / `iptables` / `nftables` 并统计端口流量 |
| **流量日志与多 IP 封禁**<br>`traffic.go` | FastAPI 全局中间件 + 内存黑名单字典 + 异步调 IP 地理接口 | 拦截请求先查内存黑名单（按 `device_id` 隔离），命中直接回 `403`；放行后异步落库完整 URL、状态码、完整 HTTP 请求头及带缓存的物理归属地（`ip-api.com`）；支持单 IP/多 IP 批量限时封禁（默认 10 分钟，远程设备同步下发 UFW/iptables 并在到期自动解封） |
| **巡检与网络工具**<br>`nettools.go` | `ThreadPoolExecutor` 并发巡检/扫网段 + `StreamingResponse` 实时推 Ping | 8 并发多机巡检、64 并发局域网 CIDR 扫描、TCP 批量端口探测、SSE 流式实时推送 Ping 延迟与远程 `ps aux` 进程管理 |

---

## 三、前端架构详解（Next.js + React + TypeScript）

1. **统一 API 请求层（`frontend/src/lib/api.ts`）**：
   - 封装了 `apiFetch()`（就像你在 Python 里封装一个带全局 Token 的 `requests.Session`），自动从浏览器 `localStorage` 取出登录 JWT 放进 `Authorization: Bearer ...` 请求头。
2. **跨页面共享状态与多账号缓存隔离（`frontend/src/lib/workspace-context.tsx`）**：
   - 维护全局 `currentUser`（`uid`/`username`/`role`）与 `selectedDevice`；所有 `localStorage` 键（如 `devhub_selected_device_u<uid>`、`devhub_wall_config_u<uid>`）均按 `uid` 隔离，登出或切换账号不会串用他人设备 ID 或壁纸；在「设备总览」点选某台服务器后，「设备防火墙」和「流量日志」实时联动切换。
3. **动态路由分发与角色守卫（`frontend/src/app/[...slug]/page.tsx`）**：
   - 类似 Flask 的通配路由 `/<path:slug>`：所有访问 `/blog/*`、`/devops/*`、`/skills/*` 的地址都先到这里查表，支持 `requireAuth: true`（未登录跳 `/login`）与 `requireRole: "admin"`（角色不匹配返回 `403 FORBIDDEN` 提示）。
4. **真终端与拖拽缩放（`XtermPane.tsx` + `remote.tsx`）**：
   - 前端用 `@xterm/xterm` 渲染 24 位真彩终端，通过浏览器自带的 `ResizeObserver` 监听容器宽高变化；拖动页面上的分割线时，终端自动重算行列数并通过 WebSocket 通知 Go 后端调整远程 Linux PTY 窗口大小。
5. **主题与反色系统（`globals.css` + `ThemeSwitcher.tsx`）**：
   - 主题色存成 CSS 变量 `--accent`，并自动计算补色 `--accent-inv`；设备卡片默认采用主题色调，选中后边框自动切为反色高亮；终端/监控等深色专业区域用 `.dark-surface` 保护，不受浅色主题影响。
6. **页面路由静默上报（`Sidebar.tsx`）**：
   - 每次你在浏览器切换页面（如打开 `/devops/firewall`），前端会顺手发一个轻量级 `POST /api/devops/traffic/beacon` 把完整页面 URL（如 `http://localhost:3001/devops/firewall`）记入本机流量日志，与后端 API 日志合并展示。

---

## 四、内置防误操作与安全保护

1. **密码永不落明文**：所有远程主机密码、SSH 私钥经本地 `.vault_key` 做 AES-256-GCM 加密后才写入 SQLite；
2. **防 SSH 锁死**：防火墙批量关闭端口自动跳过并保护 `22` 端口；
3. **防误封锁后台**：流量封禁中间件自动放行 `/api/devops/traffic/bans*` 与 `/api/auth/*`，就算误封本机 `127.0.0.1` 也能随时进后台解封；
4. **防误删系统**：SFTP 删除接口硬编码拦截 `/`、`/root`、`/etc`、`/usr`；进程管理禁止杀 `PID <= 1`。
