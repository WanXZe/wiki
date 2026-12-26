# DevHub 开发与上手指南（Python 建站视角版）

如果你之前用 **Python（FastAPI / Flask / Django）** 搭过网站，这份文档会把本项目里所有 Go 和前端概念直接翻译成你最熟悉的 Python 建站语言。

---

## 一、Python 建站 → 本项目 1:1 速懂对照表

### 1. 后端对照（Go `8080` 端口）

| 本项目用的技术 | 你熟悉的 Python 对应物 | 一句话理解 |
|---|---|---|
| **Go + Gin** | **FastAPI / Flask + Uvicorn** | Web 框架：定义路由、解析 JSON、返回响应；区别是 Go 会编译成单个 `.exe`，启动极快、省内存 |
| **`go.mod` / `go.sum`** | `requirements.txt` / `pyproject.toml` | 依赖清单，相当于 `pip install` 的配置 |
| **`app.Admin.Group("/devops")`** | FastAPI `APIRouter(prefix="/devops", dependencies=[Depends(auth)])` / Flask `Blueprint` | 带登录鉴权的路由分组 |
| **`GlobalHooks` 全局中间件** | FastAPI `@app.middleware("http")` / Flask `before_request` | 拦截所有进入后端的 HTTP 请求，本项目拿它做**IP 封禁拦截 + 流量日志落库** |
| **`modernc.org/sqlite`** | Python 内置 **`sqlite3`** | 单文件关系型数据库，数据全在 `backend/data/hub.db`，无需装 MySQL |
| **`gopsutil/v4`** | Python **`psutil`** | 连名字都几乎一样，用来读本机 CPU、内存、磁盘、网卡流量 |
| **`x/crypto/ssh` + `pkg/sftp`** | Python **`paramiko`** | 纯代码连远程 Linux SSH、开交互式终端 PTY、走 SFTP 传文件 |
| **`gorilla/websocket`** | FastAPI `WebSocket` / `websockets` | 浏览器和后端的长连接通道，用来跑实时 SSH 终端与本机 PowerShell |
| **`go func(){...}()` (Goroutine)** | `asyncio.create_task()` / `threading.Thread` | 开一个后台并发任务，但比 Python 线程轻百倍且**没有 GIL 锁**，能跑满多核 |
| **`make(chan struct{}, 8)`** | `asyncio.Semaphore(8)` / `ThreadPoolExecutor(8)` | 限制并发数（如最多同时 SSH 巡检 8 台服务器、同时扫描 64 个局域网 IP） |
| **AES-256-GCM (`crypto/aes`)** | Python `cryptography` / `Fernet` | 加密存在 SQLite 里的服务器密码和私钥，密钥保存在本地 `backend/data/.vault_key` |

### 2. 前端对照（Next.js `3001` 端口）

如果你以前主要用 Flask/Django 的 **Jinja2 模板**直接吐 HTML，这里只需要抓住 4 个核心差异：

| 本项目前端概念 | Python 建站视角怎么理解 |
|---|---|
| **Next.js (`3001` 端口)** | 专门负责页面展示的前端服务（不直接查数据库），所有数据都发 HTTP 请求找 `8080` 后端拿 JSON |
| **TypeScript (`interface`)** | 就像 Python 的 **`pydantic.BaseModel` / `dataclass` + 类型注解**，在运行前就帮你查出字段名拼错、类型不匹配 |
| **React 组件 (`.tsx`)** | 像“会自己局部刷新的动态 Jinja2 模板”：`useState` 定义的变量一改，界面对应那一块自动更新，不用刷新整页；`useEffect` 相当于“页面打开时自动调接口拉数据” |
| **Tailwind CSS (`className="flex p-4"`)** | 不用单独写 CSS 文件，直接用简写类名排版；配色通过 `var(--accent)` 这种全局变量控制，实现一键换主题与反色边框 |

---

## 二、直观对比：写一个接口，Python vs 本项目 Go

你会发现代码结构几乎一模一样：

**如果你用 Python FastAPI 写：**
```python
@router.get("/devops/groups")
def list_groups(db=Depends(get_db)):
    rows = db.execute("SELECT id, name FROM devops_groups").fetchall()
    return {"items": [{"id": r[0], "name": r[1]} for r in rows]}
```

**本项目 Go + Gin 写法（`modules/devops/backend/vault.go`）：**
```go
g.GET("/groups", h.listGroups) // 挂在 /api/devops/groups 下

func (h *handler) listGroups(c *gin.Context) {
    rows, _ := h.db.Query(`SELECT id, name FROM devops_groups`)
    defer rows.Close() // 类似 Python 的 with 语句，函数结束自动释放资源
    items := make([]AssetGroup, 0)
    for rows.Next() {
        var g AssetGroup
        rows.Scan(&g.ID, &g.Name)
        items = append(items, g)
    }
    c.JSON(http.StatusOK, gin.H{"items": items}) // 相当于 return JSONResponse({"items": items})
}
```

---

## 三、一次用户操作的数据流向

```text
你在浏览器打开 http://localhost:3001/devops/traffic
  │
  ├─ 1. Next.js (3001) 把 modules/devops/frontend/traffic.tsx 渲染成网页
  │
  ├─ 2. 页面里的 apiFetch() 每秒发 GET http://localhost:8080/api/devops/traffic/logs?device_id=...
  │     （自动在请求头带上 Authorization: Bearer <JWT>）
  │
  └─ 3. Go 后端 (8080) 收到请求：
        ├─ ① CORS 允许跨域（3001 访问 8080）
        ├─ ② GlobalHooks 全局中间件（等价于 FastAPI @app.middleware("http")）
        │      ├─ 检查来访 IP 是否在封禁表里 → 命中直接返回 403 并记一条 403 日志
        │      └─ 未封禁则继续执行，结束后后台开协程记录完整 URL、请求头、IP 归属地
        ├─ ③ JWT 中间件校验管理员身份
        └─ ④ 具体业务函数执行：查 SQLite / 连远程 SSH / 调本机系统命令 → 返回 JSON
```

---

## 四、本地启动与日常调试命令

### 1. 一键启动（平时只用这一个命令）
```powershell
cd D:\Code\AiCode\Options\个人网站
.\dev.ps1
```
它相当于一个自动化脚本，帮你做了 4 件事：
1. 清理残留占用的 `8080` / `3001` 端口和损坏的前端缓存；
2. 跑 `go run ./scripts/sync_modules.go` 扫描 `modules/` 目录自动生成路由注册表；
3. 编译并启动 Go 后端（`8080`）；
4. 启动 Next.js 前端热更新服务（`3001`，改前端 `.tsx` 保存后浏览器自动刷新）；按 `Ctrl+C` 一键全停。

> **注意和 Python 最大的开发习惯差异**：
> - 改了**前端 `.tsx` 文件**：Next.js 会自动热重载，直接刷新浏览器就生效（类似 `uvicorn --reload`）。
> - 改了**后端 `.go` 文件**：Go 是编译型语言，必须 `Ctrl+C` 后重新执行 `.\dev.ps1` 重新编译 `hub-server.exe` 才会生效。
> - 修改**本机 Windows 防火墙**：需右键用**管理员身份**运行 PowerShell 启动 `.\dev.ps1`。

### 2. 改完代码如何单独做语法/类型体检？
```powershell
# 新增/修改 module.json 后必须跑一次，自动更新路由表
go run ./scripts/sync_modules.go

# 体检后端 Go 代码（有拼写或类型错直接报错）
go build -o backend/bin/hub-server.exe ./backend/cmd/server

# 体检前端 TypeScript 代码（相当于 Python 的 mypy 类型检查）
cd frontend
npx tsc --noEmit
```

---

## 五、如何 3 步自己新增一个网页模块

类似你在 Flask/FastAPI 里新建一个独立的 Blueprint 文件夹：

1. **复制模板**：把 `modules/_template/` 复制一份，重命名为 `modules/你的模块名/`（去掉开头的 `_`，`_` 开头会被脚本忽略）。
2. **写 3 个文件**：
   - `module.json`：配左侧导航名称、图标、URL 路径（如 `/memo`）；
   - `backend/module.go`：在 `Register(app *core.App)` 里建自己的 SQLite 表、挂自己的接口；
   - `frontend/page.tsx`：写前端页面，用 `apiFetch("/api/...")` 调你刚写的接口。
3. **重启 `.\dev.ps1`**：脚本自动把新模块挂到左侧导航和后端路由里，**完全不用改 `backend/` 或 `frontend/` 主工程代码**。

---

## 六、常见问题速查

| 问题现象 | 原因 | 怎么解决 |
|---|---|---|
| 改了 `.go` 文件但接口还是旧的或报 404 | `8080` 端口还在跑之前编译好的旧 `.exe` | 按 `Ctrl+C` 停止，再运行 `.\dev.ps1` |
| 开关本机 Windows 防火墙报错提示权限不足 | `netsh advfirewall` 需要系统管理员权限 | 用管理员身份打开 PowerShell 再跑 `.\dev.ps1` |
| 点侧边栏「设备远控」提示先选非本机设备 | 远控只针对远程 SSH 服务器（本机可直接用「设备防火墙」和「流量日志」） | 先在「设备总览」点一下你要连的远程服务器卡片（边框变反色即选中） |
| 忘记管理员密码 | 密码以 bcrypt 哈希存在 SQLite `users` 表 | 可用 SQLite 工具改 `users` 表，或备份后删 `backend/data/hub.db` 重置为 `admin / admin123` |
