package backend

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"personal-hub/backend/pkg/core"
	"personal-hub/backend/pkg/middleware"
)

type BlogNote struct {
	ID        int64     `json:"id"`
	UserID    int64     `json:"user_id"`
	Space     string    `json:"space"`
	Category  string    `json:"category"`
	Slug      string    `json:"slug"`
	Title     string    `json:"title"`
	Summary   string    `json:"summary"`
	Content   string    `json:"content"`
	Tags      []string  `json:"tags"`
	Published bool      `json:"published"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

type BlogComment struct {
	ID        int64     `json:"id"`
	UserID    int64     `json:"user_id"`
	NoteSlug  string    `json:"note_slug"`
	Author    string    `json:"author"`
	Content   string    `json:"content"`
	CreatedAt time.Time `json:"created_at"`
}

type WallSettings struct {
	URL          string `json:"url"`
	Opacity      int    `json:"opacity"`
	Blur         int    `json:"blur"`
	Glass        bool   `json:"glass"`
	ClickEnabled bool   `json:"clickEnabled"`
	ClickColor   string `json:"clickColor"`
	ClickSize    int    `json:"clickSize"`
}

func Register(app *core.App) error {
	if err := migrate(app.DB); err != nil {
		return err
	}
	if err := seed(app.DB); err != nil {
		return err
	}

	uploadDir := filepath.Join(filepath.Dir(app.Config.DBPath), "blog_uploads")
	_ = os.MkdirAll(uploadDir, 0o755)

	h := &handler{db: app.DB, uploadDir: uploadDir}

	// Legacy compatible + new space-aware blog APIs
	app.Public.GET("/posts", h.listNotes)
	app.Public.GET("/blog/spaces", h.listSpaces)
	app.Public.GET("/blog/notes", h.listNotes)
	app.Public.GET("/blog/notes/:slug", h.getNoteBySlug)
	app.Public.GET("/blog/random", h.randomHome)
	app.Public.GET("/blog/categories", h.listCategories)
	app.Public.GET("/blog/comments", h.listComments)
	app.Public.GET("/blog/settings", h.getSettings)
	app.Public.GET("/blog/usage", h.getUsage)
	app.API.GET("/blog/uploads/*filepath", h.serveUpload)

	// Protected write APIs (any authenticated user; ownership enforced per handler)
	app.User.POST("/blog/notes", h.createNote)
	app.User.PUT("/blog/notes/:id", h.updateNote)
	app.User.DELETE("/blog/notes/:id", h.deleteNote)
	app.User.POST("/blog/categories", h.createCategory)
	app.User.DELETE("/blog/categories", h.deleteCategory)
	app.User.POST("/blog/comments", h.createComment)
	app.User.DELETE("/blog/comments/:id", h.deleteComment)
	app.User.POST("/blog/settings", h.saveSettings)
	app.User.POST("/blog/upload", h.uploadMedia)
	app.User.DELETE("/blog/uploads/*filepath", h.deleteUpload)

	// Admin-only blog quota allocation
	app.Admin.POST("/blog/quota", h.setQuota)

	return nil
}

func migrate(db *sql.DB) error {
	_, err := db.Exec(`
CREATE TABLE IF NOT EXISTS blog_notes (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id INTEGER NOT NULL DEFAULT 1,
	space TEXT NOT NULL DEFAULT 'admin',
	category TEXT NOT NULL DEFAULT '默认分类',
	slug TEXT UNIQUE NOT NULL,
	title TEXT NOT NULL,
	summary TEXT NOT NULL DEFAULT '',
	content TEXT NOT NULL DEFAULT '',
	tags TEXT NOT NULL DEFAULT '[]',
	published INTEGER NOT NULL DEFAULT 1,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS blog_categories (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id INTEGER NOT NULL DEFAULT 1,
	space TEXT NOT NULL DEFAULT 'admin',
	path TEXT NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	UNIQUE(space, path)
);

CREATE TABLE IF NOT EXISTS blog_comments (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id INTEGER NOT NULL DEFAULT 1,
	note_slug TEXT NOT NULL,
	author TEXT NOT NULL,
	content TEXT NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS blog_settings (
	key TEXT PRIMARY KEY,
	user_id INTEGER NOT NULL DEFAULT 1,
	value TEXT NOT NULL,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);`)
	if err != nil {
		return err
	}
	// Idempotent incremental columns for legacy single-user DBs (backfilled to user_id = 1)
	_, _ = db.Exec(`ALTER TABLE blog_notes ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1`)
	_, _ = db.Exec(`ALTER TABLE blog_categories ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1`)
	_, _ = db.Exec(`ALTER TABLE blog_comments ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1`)
	_, _ = db.Exec(`ALTER TABLE blog_settings ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_blog_notes_user ON blog_notes(user_id)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_blog_categories_user ON blog_categories(user_id)`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_blog_comments_user ON blog_comments(user_id)`)
	return nil
}

func seed(db *sql.DB) error {
	var count int
	if err := db.QueryRow("SELECT COUNT(*) FROM blog_notes").Scan(&count); err != nil || count > 0 {
		return err
	}
	now := time.Now().UTC()

	type seedItem struct {
		space    string
		category string
		slug     string
		title    string
		summary  string
		tags     []string
		content  string
		offsetH  time.Duration
	}

	items := []seedItem{
		{
			space:    "admin",
			category: "架构/工程实践",
			slug:     "modular-devops-blog-architecture",
			title:    "DevHub 模块化博客与壁纸外观体系说明",
			summary:  "重构自原独立 CTF/笔记知识库：支持多空间、多级目录树、Markdown 实时编辑、批量导入、媒体上传、评论与三层毛玻璃壁纸。",
			tags:     []string{"架构", "博客", "Markdown"},
			offsetH:  2,
			content: `# 欢迎来到个人中心

本站博客模块完整融合了「多空间 + 多级目录树 + 壁纸毛玻璃 + Markdown 实时创作」体验：

## 核心能力
- **左侧目录与主站导航二选一**：点击顶部「展开博客目录」或左侧「博客目录」即可浏览完整多级分类树，不浪费横向阅读空间。
- **动态壁纸与毛玻璃**：点击右上角「壁纸与外观」，支持粘贴壁纸链接或直接上传本地壁纸，自由调节透明度、模糊度、毛玻璃效果与鼠标点击涟漪特效。
- **高效创作**：支持分屏实时预览、单篇/批量导入 ` + "`.md`" + ` 文件、上传图片/音频自动嵌入正文。

` + "```bash" + `
# 博客模块目录结构
modules/blog/
├── module.json
├── backend/module.go
└── frontend/{personal.tsx, random.tsx, blog-workspace.tsx}
` + "```" + `

> 切换到顶部的「随机主页」，可以随机漫游不同主题空间的笔记！`,
		},
		{
			space:    "admin",
			category: "使用说明",
			slug:     "markdown-and-media-guide",
			title:    "Markdown 语法与图片/壁纸上传速查",
			summary:  "常用标题、代码块、表格、引用块以及本地图片上传与壁纸调节指南。",
			tags:     []string{"使用说明", "排版"},
			offsetH:  12,
			content: `# Markdown 速查

| 语法 | 效果 |
| --- | --- |
| ` + "`**加粗**`" + ` | **加粗** |
| ` + "`行内代码`" + ` | ` + "`go build`" + ` |
| ` + "`> 引用`" + ` | 主题强调色高亮引用块 |

## 壁纸透明度说明
透明度滑块遵循原版语义：**0% = 完全清晰不透明，100% = 完全透明不可见**；推荐设置在 ` + "`65% ~ 80%`" + ` 并开启毛玻璃质感，文字可读性最佳。`,
		},
		{
			space:    "crypto",
			category: "Crypto/密码学",
			slug:     "lcg-predictable-prng",
			title:    "LCG 线性同余与可预测随机数分析",
			summary:  "记录 LCG 参数恢复思路：已知连续输出时利用差分求模数与乘数。",
			tags:     []string{"Crypto", "LCG", "PRNG"},
			offsetH:  24,
			content: `# LCG 与可预测随机数

线性同余生成器递推形式为：

` + "```python" + `
state = (a * state + c) % m
` + "```" + `

## 参数恢复步骤
1. 令 ` + "`t_n = s_{n+1} - s_n`" + `，则 ` + "`t_{n+2} * t_n - t_{n+1}^2`" + ` 为模数 ` + "`m`" + ` 的整数倍。
2. 对多组三元组求最大公约数 ` + "`gcd`" + ` 即可高精度恢复模数 ` + "`m`" + `。
3. 再通过模逆元求解 ` + "`a = t_1 * inv(t_0, m) % m`" + ` 与 ` + "`c = (s_1 - a * s_0) % m`" + `。`,
		},
		{
			space:    "forensics",
			category: "Forensics/应急排查",
			slug:     "linux-incident-triage-checklist",
			title:    "Linux 服务器应急与入侵排查清单",
			summary:  "高频排查命令汇总：异常进程、网络连接、定时任务、SSH 密钥与启动项核查。",
			tags:     []string{"Linux", "Forensics", "Ops"},
			offsetH:  36,
			content: `# Linux 入侵排查清单

1. **检查监听端口与外连会话**：
   ` + "```bash" + `
   ss -tulnp
   ss -antp state established
   ` + "```" + `
2. **检查定时任务与持久化入口**：
   ` + "```bash" + `
   crontab -l
   ls -la /etc/cron.* /var/spool/cron/crontabs/
   ` + "```" + `
3. **核对 SSH 公钥与最近登录记录**：
   ` + "```bash" + `
   last -n 20
   cat ~/.ssh/authorized_keys
   ` + "```" + ``,
		},
		{
			space:    "websec",
			category: "Web/安全研究",
			slug:     "http-har-replay-notes",
			title:    "HTTP 抓包 HAR 分析与请求重放笔记",
			summary:  "通过浏览器导出 HAR 文件快速提取关键请求链路、鉴权头与参数签名逻辑。",
			tags:     []string{"Web", "HAR", "Debug"},
			offsetH:  48,
			content: `# HAR 分析与重放

当排查复杂前端异步接口链路时，导出完整的 ` + "`.har`" + ` 文件可以完整保留：

- 每次请求的完整 Header、Cookie 与 Timing 瀑布图
- 重定向跳转链与响应体快照
- 配合脚本快速筛选耗时超过 500ms 或状态码非 2xx 的异常接口。`,
		},
	}

	for _, it := range items {
		tagsJSON, _ := json.Marshal(it.tags)
		ts := now.Add(-it.offsetH * time.Hour)
		_, _ = db.Exec(`
			INSERT INTO blog_notes (space, category, slug, title, summary, content, tags, published, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
			it.space, it.category, it.slug, it.title, it.summary, it.content, string(tagsJSON), ts, ts,
		)
		_, _ = db.Exec(`INSERT OR IGNORE INTO blog_categories (space, path) VALUES (?, ?)`, it.space, it.category)
	}

	return nil
}

type handler struct {
	db        *sql.DB
	uploadDir string
}

// canManageSpace enforces that admins can manage any space while regular users
// can only create/modify/delete content within their own personal space (matching username).
func (h *handler) canManageSpace(claims *middleware.Claims, space string) bool {
	if claims == nil {
		return false
	}
	if claims.Role == "admin" {
		return true
	}
	return strings.TrimSpace(space) == claims.Username
}

func (h *handler) resolveSpaceOwnerID(space string) int64 {
	space = strings.TrimSpace(space)
	if space == "" {
		return 1
	}
	var uid int64
	if err := h.db.QueryRow(`SELECT id FROM users WHERE username = ?`, space).Scan(&uid); err == nil && uid > 0 {
		return uid
	}
	if err := h.db.QueryRow(`SELECT user_id FROM blog_notes WHERE space = ? LIMIT 1`, space).Scan(&uid); err == nil && uid > 0 {
		return uid
	}
	return 1
}

func (h *handler) listSpaces(c *gin.Context) {
	rows, err := h.db.Query(`
		SELECT DISTINCT space FROM (
			SELECT space FROM blog_notes
			UNION
			SELECT space FROM blog_categories
		) ORDER BY CASE WHEN space = 'admin' THEN 0 ELSE 1 END, space ASC`)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()
	spaces := make([]string, 0)
	seen := make(map[string]bool)
	if claims, ok := middleware.CurrentUser(c); ok && claims.Username != "" {
		spaces = append(spaces, claims.Username)
		seen[claims.Username] = true
	}
	for rows.Next() {
		var sp string
		if err := rows.Scan(&sp); err == nil && sp != "" && !seen[sp] {
			spaces = append(spaces, sp)
			seen[sp] = true
		}
	}
	if len(spaces) == 0 {
		spaces = []string{"admin"}
	}
	c.JSON(http.StatusOK, gin.H{"spaces": spaces})
}

func (h *handler) listNotes(c *gin.Context) {
	claims, authed := middleware.CurrentUser(c)
	space := strings.TrimSpace(c.Query("space"))
	q := strings.TrimSpace(strings.ToLower(c.Query("q")))
	cat := strings.TrimSpace(c.Query("category"))
	includeDrafts := authed && c.Query("all") == "1"

	var conds []string
	var args []any
	if includeDrafts {
		if claims.Role != "admin" {
			conds = append(conds, "(published = 1 OR user_id = ?)")
			args = append(args, claims.UserID)
		}
	} else {
		conds = append(conds, "published = 1")
	}
	if space != "" {
		conds = append(conds, "space = ?")
		args = append(args, space)
	}
	if cat != "" {
		conds = append(conds, "(category = ? OR category LIKE ?)")
		args = append(args, cat, cat+"/%")
	}

	query := `SELECT id, user_id, space, category, slug, title, summary, content, tags, published, created_at, updated_at FROM blog_notes`
	if len(conds) > 0 {
		query += " WHERE " + strings.Join(conds, " AND ")
	}
	query += ` ORDER BY updated_at DESC`

	rows, err := h.db.Query(query, args...)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()

	notes := make([]BlogNote, 0)
	for rows.Next() {
		var n BlogNote
		var tagsRaw string
		var published int
		if err := rows.Scan(&n.ID, &n.UserID, &n.Space, &n.Category, &n.Slug, &n.Title, &n.Summary, &n.Content, &tagsRaw, &published, &n.CreatedAt, &n.UpdatedAt); err != nil {
			continue
		}
		n.Published = published == 1
		_ = json.Unmarshal([]byte(tagsRaw), &n.Tags)
		if n.Tags == nil {
			n.Tags = []string{}
		}
		if q != "" {
			hay := strings.ToLower(n.Title + " " + n.Summary + " " + n.Content + " " + n.Category + " " + strings.Join(n.Tags, " "))
			if !strings.Contains(hay, q) {
				continue
			}
		}
		notes = append(notes, n)
	}
	c.JSON(http.StatusOK, gin.H{"items": notes})
}

func (h *handler) getNoteBySlug(c *gin.Context) {
	slug := c.Param("slug")
	claims, authed := middleware.CurrentUser(c)

	var n BlogNote
	var tagsRaw string
	var published int
	err := h.db.QueryRow(`
		SELECT id, user_id, space, category, slug, title, summary, content, tags, published, created_at, updated_at
		FROM blog_notes WHERE slug = ?`, slug,
	).Scan(&n.ID, &n.UserID, &n.Space, &n.Category, &n.Slug, &n.Title, &n.Summary, &n.Content, &tagsRaw, &published, &n.CreatedAt, &n.UpdatedAt)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "note not found"})
		return
	}
	n.Published = published == 1
	if !n.Published && (!authed || (claims.Role != "admin" && claims.UserID != n.UserID)) {
		c.JSON(http.StatusNotFound, gin.H{"error": "note not found"})
		return
	}
	_ = json.Unmarshal([]byte(tagsRaw), &n.Tags)
	if n.Tags == nil {
		n.Tags = []string{}
	}
	c.JSON(http.StatusOK, n)
}

func (h *handler) randomHome(c *gin.Context) {
	exclude := strings.TrimSpace(c.Query("exclude_slug"))
	rows, err := h.db.Query(`
		SELECT id, user_id, space, category, slug, title, summary, content, tags, published, created_at, updated_at
		FROM blog_notes WHERE published = 1`)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()

	var all []BlogNote
	for rows.Next() {
		var n BlogNote
		var tagsRaw string
		var published int
		if err := rows.Scan(&n.ID, &n.UserID, &n.Space, &n.Category, &n.Slug, &n.Title, &n.Summary, &n.Content, &tagsRaw, &published, &n.CreatedAt, &n.UpdatedAt); err != nil {
			continue
		}
		n.Published = published == 1
		_ = json.Unmarshal([]byte(tagsRaw), &n.Tags)
		if n.Tags == nil {
			n.Tags = []string{}
		}
		all = append(all, n)
	}
	if len(all) == 0 {
		c.JSON(http.StatusOK, gin.H{"note": nil, "space": "admin"})
		return
	}

	candidates := all
	if exclude != "" && len(all) > 1 {
		filtered := make([]BlogNote, 0, len(all))
		for _, n := range all {
			if n.Slug != exclude {
				filtered = append(filtered, n)
			}
		}
		if len(filtered) > 0 {
			candidates = filtered
		}
	}

	idxBig, _ := rand.Int(rand.Reader, big.NewInt(int64(len(candidates))))
	picked := candidates[idxBig.Int64()]
	c.JSON(http.StatusOK, gin.H{"note": picked, "space": picked.Space, "total": len(all)})
}

func (h *handler) createNote(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
		return
	}
	var req struct {
		Space     string   `json:"space"`
		Category  string   `json:"category"`
		Slug      string   `json:"slug"`
		Title     string   `json:"title" binding:"required"`
		Summary   string   `json:"summary"`
		Content   string   `json:"content"`
		Tags      []string `json:"tags"`
		Published *bool    `json:"published"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	space := strings.TrimSpace(req.Space)
	if space == "" {
		space = claims.Username
	}
	if !h.canManageSpace(claims, space) {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权在他人空间下创建文章"})
		return
	}
	if len(req.Content) > 2<<20 {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "单篇笔记大小不能超过 2 MB"})
		return
	}
	usedNotes, usedMedia := h.calcSpaceBytes(space, claims.UserID)
	quota := h.getSpaceQuota(space)
	if usedNotes+usedMedia+int64(len(req.Content)+len(req.Title)) > quota {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "空间存储配额不足，请先清理附件或联系管理员扩容"})
		return
	}
	if strings.TrimSpace(req.Category) == "" {
		req.Category = "默认分类"
	}
	slug := strings.TrimSpace(req.Slug)
	if slug == "" {
		buf := make([]byte, 4)
		_, _ = rand.Read(buf)
		slug = fmt.Sprintf("note-%d-%s", time.Now().Unix(), hex.EncodeToString(buf))
	}
	if req.Tags == nil {
		req.Tags = []string{}
	}
	published := 1
	if req.Published != nil && !*req.Published {
		published = 0
	}
	tagsJSON, _ := json.Marshal(req.Tags)
	now := time.Now().UTC()

	res, err := h.db.Exec(`
		INSERT INTO blog_notes (user_id, space, category, slug, title, summary, content, tags, published, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		claims.UserID, space, strings.TrimSpace(req.Category), slug, strings.TrimSpace(req.Title),
		req.Summary, req.Content, string(tagsJSON), published, now, now,
	)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "创建失败（slug 可能已存在）"})
		return
	}
	_, _ = h.db.Exec(`INSERT OR IGNORE INTO blog_categories (user_id, space, path) VALUES (?, ?, ?)`, claims.UserID, space, strings.TrimSpace(req.Category))
	id, _ := res.LastInsertId()
	c.JSON(http.StatusCreated, gin.H{"id": id, "slug": slug, "space": space})
}

func escapeLike(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	s = strings.ReplaceAll(s, `_`, `\_`)
	return s
}

var reValidBlogSlug = regexp.MustCompile(`^[a-zA-Z0-9._\-\x{4e00}-\x{9fff}]{1,128}$`)

func (h *handler) updateNote(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
		return
	}
	id := c.Param("id")
	var ownerID int64
	var existingSpace, existingSlug string
	var existingPublished int
	var oldNoteBytes int64
	if err := h.db.QueryRow(`SELECT user_id, space, slug, published, LENGTH(CAST(content AS BLOB)) + LENGTH(CAST(title AS BLOB)) FROM blog_notes WHERE id = ?`, id).Scan(&ownerID, &existingSpace, &existingSlug, &existingPublished, &oldNoteBytes); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "note not found"})
		return
	}
	if ownerID != claims.UserID && claims.Role != "admin" {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权修改他人文章"})
		return
	}

	var req struct {
		Space     string   `json:"space"`
		Category  string   `json:"category"`
		Slug      string   `json:"slug" binding:"required"`
		Title     string   `json:"title" binding:"required"`
		Summary   string   `json:"summary"`
		Content   string   `json:"content"`
		Tags      []string `json:"tags"`
		Published *bool    `json:"published"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	newSlug := strings.TrimSpace(req.Slug)
	newTitle := strings.TrimSpace(req.Title)
	if newSlug == "" || strings.ContainsAny(newSlug, "/\\?#") || !reValidBlogSlug.MatchString(newSlug) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "无效的 slug（不能包含斜杠或特殊 URL 字符）"})
		return
	}
	if newTitle == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "标题不能为空"})
		return
	}
	space := strings.TrimSpace(req.Space)
	if space == "" {
		space = existingSpace
	}
	if !h.canManageSpace(claims, space) {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权将文章移动到他人空间"})
		return
	}
	if len(req.Content) > 2<<20 {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "单篇笔记大小不能超过 2 MB"})
		return
	}
	newNoteBytes := int64(len(req.Content) + len(newTitle))
	if newNoteBytes > oldNoteBytes {
		spaceOwner := h.resolveSpaceOwnerID(space)
		usedNotes, usedMedia := h.calcSpaceBytes(space, spaceOwner)
		quota := h.getSpaceQuota(space)
		if usedNotes-oldNoteBytes+usedMedia+newNoteBytes > quota {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "空间存储配额不足，无法保存更多内容"})
			return
		}
	}
	cat := strings.TrimSpace(req.Category)
	if cat == "" {
		cat = "默认分类"
	}
	if req.Tags == nil {
		req.Tags = []string{}
	}
	tagsJSON, _ := json.Marshal(req.Tags)
	pub := existingPublished
	if req.Published != nil {
		if *req.Published {
			pub = 1
		} else {
			pub = 0
		}
	}

	tx, err := h.db.Begin()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer tx.Rollback()

	res, err := tx.Exec(`
		UPDATE blog_notes SET space=?, category=?, slug=?, title=?, summary=?, content=?, tags=?, published=?, updated_at=?
		WHERE id=?`,
		space, cat, newSlug, newTitle, req.Summary, req.Content, string(tagsJSON), pub, time.Now().UTC(), id,
	)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		c.JSON(http.StatusNotFound, gin.H{"error": "note not found"})
		return
	}
	if newSlug != existingSlug {
		if _, err := tx.Exec(`UPDATE blog_comments SET note_slug = ? WHERE note_slug = ?`, newSlug, existingSlug); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
	}
	_, _ = tx.Exec(`INSERT OR IGNORE INTO blog_categories (user_id, space, path) VALUES (?, ?, ?)`, ownerID, space, cat)
	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "slug": newSlug})
}

func (h *handler) deleteNote(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
		return
	}
	id := c.Param("id")
	var ownerID int64
	var slug string
	if err := h.db.QueryRow(`SELECT user_id, slug FROM blog_notes WHERE id = ?`, id).Scan(&ownerID, &slug); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "note not found"})
		return
	}
	if ownerID != claims.UserID && claims.Role != "admin" {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权删除他人文章"})
		return
	}
	tx, err := h.db.Begin()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM blog_comments WHERE note_slug = ?`, slug); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	if _, err := tx.Exec(`DELETE FROM blog_notes WHERE id = ?`, id); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) listCategories(c *gin.Context) {
	space := strings.TrimSpace(c.Query("space"))
	var rows *sql.Rows
	var err error
	if space != "" {
		rows, err = h.db.Query(`SELECT path FROM blog_categories WHERE space = ? ORDER BY path ASC`, space)
	} else {
		rows, err = h.db.Query(`SELECT DISTINCT path FROM blog_categories ORDER BY path ASC`)
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()
	items := make([]string, 0)
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err == nil {
			items = append(items, p)
		}
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handler) createCategory(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
		return
	}
	var req struct {
		Space string `json:"space"`
		Path  string `json:"path" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	space := strings.TrimSpace(req.Space)
	if space == "" {
		space = claims.Username
	}
	if !h.canManageSpace(claims, space) {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权在他人空间创建分类"})
		return
	}
	clean := strings.Trim(strings.ReplaceAll(strings.TrimSpace(req.Path), "\\", "/"), "/")
	if clean == "" || strings.Contains(clean, "..") {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid category path"})
		return
	}
	_, err := h.db.Exec(`INSERT OR IGNORE INTO blog_categories (user_id, space, path) VALUES (?, ?, ?)`, claims.UserID, space, clean)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusCreated, gin.H{"ok": true, "path": clean})
}

func (h *handler) deleteCategory(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
		return
	}
	space := strings.TrimSpace(c.Query("space"))
	cat := strings.TrimSpace(c.Query("path"))
	cat = strings.Trim(strings.ReplaceAll(cat, `\`, "/"), "/")
	if space == "" || cat == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "space and path are required"})
		return
	}
	if !h.canManageSpace(claims, space) {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权删除他人空间的分类"})
		return
	}
	likePrefix := escapeLike(cat) + "/%"
	if _, err := h.db.Exec(`DELETE FROM blog_categories WHERE space = ? AND (path = ? OR path LIKE ? ESCAPE '\')`, space, cat, likePrefix); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) canAccessNoteSlug(c *gin.Context, slug string) bool {
	var ownerID int64
	var published int
	if err := h.db.QueryRow(`SELECT user_id, published FROM blog_notes WHERE slug = ?`, slug).Scan(&ownerID, &published); err != nil {
		return false
	}
	if published == 1 {
		return true
	}
	claims, ok := middleware.CurrentUser(c)
	return ok && (claims.Role == "admin" || claims.UserID == ownerID)
}

func (h *handler) listComments(c *gin.Context) {
	slug := strings.TrimSpace(c.Query("slug"))
	if slug == "" || !h.canAccessNoteSlug(c, slug) {
		c.JSON(http.StatusOK, gin.H{"items": []BlogComment{}})
		return
	}
	rows, err := h.db.Query(`SELECT id, user_id, note_slug, author, content, created_at FROM blog_comments WHERE note_slug = ? ORDER BY id DESC`, slug)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()
	items := make([]BlogComment, 0)
	for rows.Next() {
		var cm BlogComment
		if err := rows.Scan(&cm.ID, &cm.UserID, &cm.NoteSlug, &cm.Author, &cm.Content, &cm.CreatedAt); err == nil {
			items = append(items, cm)
		}
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handler) createComment(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
		return
	}
	var req struct {
		NoteSlug string `json:"note_slug" binding:"required"`
		Content  string `json:"content" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	slug := strings.TrimSpace(req.NoteSlug)
	content := strings.TrimSpace(req.Content)
	if slug == "" || content == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "评论内容不能为空"})
		return
	}
	if !h.canAccessNoteSlug(c, slug) {
		c.JSON(http.StatusNotFound, gin.H{"error": "文章不存在或未发布"})
		return
	}
	res, err := h.db.Exec(`INSERT INTO blog_comments (user_id, note_slug, author, content, created_at) VALUES (?, ?, ?, ?, ?)`,
		claims.UserID, slug, claims.Username, content, time.Now().UTC())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	id, _ := res.LastInsertId()
	c.JSON(http.StatusCreated, gin.H{"id": id})
}

func (h *handler) deleteComment(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
		return
	}
	id := c.Param("id")
	var commentUserID int64
	var noteSlug string
	if err := h.db.QueryRow(`SELECT user_id, note_slug FROM blog_comments WHERE id = ?`, id).Scan(&commentUserID, &noteSlug); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "comment not found"})
		return
	}
	var noteOwnerID int64
	_ = h.db.QueryRow(`SELECT user_id FROM blog_notes WHERE slug = ?`, noteSlug).Scan(&noteOwnerID)

	if claims.Role != "admin" && commentUserID != claims.UserID && noteOwnerID != claims.UserID {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权删除该评论"})
		return
	}
	_, _ = h.db.Exec(`DELETE FROM blog_comments WHERE id = ?`, id)
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) getSettings(c *gin.Context) {
	def := WallSettings{
		URL:          "",
		Opacity:      72,
		Blur:         6,
		Glass:        true,
		ClickEnabled: true,
		ClickColor:   "",
		ClickSize:    26,
	}
	var raw string
	found := false
	if claims, ok := middleware.CurrentUser(c); ok {
		key := fmt.Sprintf("wall:%d", claims.UserID)
		if err := h.db.QueryRow(`SELECT value FROM blog_settings WHERE key = ?`, key).Scan(&raw); err == nil {
			_ = json.Unmarshal([]byte(raw), &def)
			found = true
		}
	}
	if !found {
		if err := h.db.QueryRow(`SELECT value FROM blog_settings WHERE key = 'wall'`).Scan(&raw); err == nil {
			_ = json.Unmarshal([]byte(raw), &def)
		}
	}
	c.JSON(http.StatusOK, gin.H{"wall": def})
}

func (h *handler) saveSettings(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
		return
	}
	var req WallSettings
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if req.Opacity < 0 {
		req.Opacity = 0
	}
	if req.Opacity > 100 {
		req.Opacity = 100
	}
	if req.Blur < 0 {
		req.Blur = 0
	}
	if req.Blur > 24 {
		req.Blur = 24
	}
	if req.ClickSize < 12 || req.ClickSize > 64 {
		req.ClickSize = 26
	}
	cleanWallURL := strings.TrimSpace(req.URL)
	lowWallURL := strings.ToLower(cleanWallURL)
	if cleanWallURL != "" &&
		!strings.HasPrefix(lowWallURL, "http://") &&
		!strings.HasPrefix(lowWallURL, "https://") &&
		!strings.HasPrefix(cleanWallURL, "/api/blog/uploads/") {
		req.URL = ""
	} else {
		req.URL = cleanWallURL
	}
	b, _ := json.Marshal(req)
	key := fmt.Sprintf("wall:%d", claims.UserID)
	_, err := h.db.Exec(`
		INSERT INTO blog_settings (key, user_id, value, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET user_id=excluded.user_id, value=excluded.value, updated_at=excluded.updated_at`,
		key, claims.UserID, string(b), time.Now().UTC(),
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "wall": req})
}

func (h *handler) uploadMedia(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
		return
	}
	// Cap raw request body before FormFile spools multipart payload to disk/memory
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 32<<20)
	file, header, err := c.Request.FormFile("file")
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "missing file"})
		return
	}
	defer file.Close()

	ext := strings.ToLower(filepath.Ext(header.Filename))
	allowed := map[string]bool{
		".png": true, ".jpg": true, ".jpeg": true, ".webp": true, ".gif": true,
		".mp3": true, ".m4a": true, ".wav": true, ".ogg": true, ".flac": true,
		".pdf": true, ".txt": true, ".zip": true, ".md": true,
	}
	if !allowed[ext] {
		c.JSON(http.StatusBadRequest, gin.H{"error": "unsupported file extension"})
		return
	}

	// Hard server-side quota enforcement before writing to disk
	space := claims.Username
	if space == "" {
		space = "admin"
	}
	usedNotes, usedMedia := h.calcSpaceBytes(space, claims.UserID)
	quota := h.getSpaceQuota(space)
	remaining := quota - (usedNotes + usedMedia)
	if remaining <= 0 || (header.Size > 0 && header.Size > remaining) {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "空间存储配额不足，上传已被服务端拦截"})
		return
	}
	maxWrite := int64(30 << 20)
	if remaining < maxWrite {
		maxWrite = remaining
	}

	userDir := filepath.Join(h.uploadDir, strconv.FormatInt(claims.UserID, 10))
	if err := os.MkdirAll(userDir, 0o755); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	buf := make([]byte, 6)
	_, _ = rand.Read(buf)
	savedName := fmt.Sprintf("%d-%s%s", time.Now().Unix(), hex.EncodeToString(buf), ext)
	dstPath := filepath.Join(userDir, savedName)
	dst, err := os.Create(dstPath)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer dst.Close()

	written, err := io.Copy(dst, io.LimitReader(file, maxWrite+1))
	if err != nil {
		_ = os.Remove(dstPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	if written > maxWrite {
		_ = dst.Close()
		_ = os.Remove(dstPath)
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "文件超过单文件 30MB 或剩余空间配额限制"})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"ok":       true,
		"filename": savedName,
		"url":      fmt.Sprintf("/api/blog/uploads/%d/%s", claims.UserID, savedName),
	})
}

func (h *handler) serveUpload(c *gin.Context) {
	rel := strings.Trim(strings.TrimPrefix(c.Param("filepath"), "/"), "/")
	if rel == "" || strings.Contains(rel, "..") {
		c.Status(http.StatusNotFound)
		return
	}
	parts := strings.Split(rel, "/")
	var full string
	switch len(parts) {
	case 2:
		uid, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil || uid <= 0 {
			c.Status(http.StatusNotFound)
			return
		}
		full = filepath.Join(h.uploadDir, strconv.FormatInt(uid, 10), filepath.Base(parts[1]))
	case 1:
		// Legacy flat upload compatibility
		full = filepath.Join(h.uploadDir, filepath.Base(parts[0]))
	default:
		c.Status(http.StatusNotFound)
		return
	}
	fi, err := os.Stat(full)
	if err != nil || fi.IsDir() {
		c.Status(http.StatusNotFound)
		return
	}
	ext := strings.ToLower(filepath.Ext(full))
	switch ext {
	case ".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp3", ".m4a", ".wav", ".ogg", ".flac":
		// Inline safe media rendering
	default:
		// Force download for .md/.txt/.pdf/.zip to prevent same-origin HTML/XSS sniffing
		c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, filepath.Base(full)))
	}
	c.File(full)
}

func (h *handler) deleteUpload(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
		return
	}
	rel := strings.Trim(strings.TrimPrefix(c.Param("filepath"), "/"), "/")
	if rel == "" || strings.Contains(rel, "..") {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid path"})
		return
	}
	parts := strings.Split(rel, "/")
	switch len(parts) {
	case 2:
		uid, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil || uid <= 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid uid"})
			return
		}
		if uid != claims.UserID && claims.Role != "admin" {
			c.JSON(http.StatusForbidden, gin.H{"error": "无权删除他人上传的文件"})
			return
		}
		full := filepath.Join(h.uploadDir, strconv.FormatInt(uid, 10), filepath.Base(parts[1]))
		if err := os.Remove(full); err != nil && !os.IsNotExist(err) {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true})
	case 1:
		name := filepath.Base(parts[0])
		userFull := filepath.Join(h.uploadDir, strconv.FormatInt(claims.UserID, 10), name)
		if _, err := os.Stat(userFull); err == nil {
			if err := os.Remove(userFull); err != nil && !os.IsNotExist(err) {
				c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
				return
			}
			c.JSON(http.StatusOK, gin.H{"ok": true})
			return
		}
		// Legacy flat files belong to admin (user_id = 1)
		if claims.Role != "admin" {
			c.JSON(http.StatusForbidden, gin.H{"error": "无权删除他人上传的文件"})
			return
		}
		full := filepath.Join(h.uploadDir, name)
		if err := os.Remove(full); err != nil && !os.IsNotExist(err) {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true})
	default:
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid path"})
	}
}

const defaultQuotaBytes int64 = 200 * 1024 * 1024 // 200 MB

func (h *handler) calcSpaceBytes(space string, ownerUID int64) (notesBytes, mediaBytes int64) {
	_ = h.db.QueryRow(`SELECT COALESCE(SUM(LENGTH(CAST(content AS BLOB)) + LENGTH(CAST(title AS BLOB))), 0) FROM blog_notes WHERE space = ?`, space).Scan(&notesBytes)
	userDir := filepath.Join(h.uploadDir, strconv.FormatInt(ownerUID, 10))
	if entries, err := os.ReadDir(userDir); err == nil {
		for _, e := range entries {
			if !e.IsDir() {
				if info, err := e.Info(); err == nil {
					mediaBytes += info.Size()
				}
			}
		}
	}
	if ownerUID == 1 {
		if entries, err := os.ReadDir(h.uploadDir); err == nil {
			for _, e := range entries {
				if !e.IsDir() {
					if info, err := e.Info(); err == nil {
						mediaBytes += info.Size()
					}
				}
			}
		}
	}
	return notesBytes, mediaBytes
}

func (h *handler) getSpaceQuota(space string) int64 {
	var raw string
	if err := h.db.QueryRow(`SELECT value FROM blog_settings WHERE key = ?`, "quota:"+space).Scan(&raw); err == nil {
		var mb int64
		if _, err := fmt.Sscanf(raw, "%d", &mb); err == nil && mb > 0 {
			return mb * 1024 * 1024
		}
	}
	return defaultQuotaBytes
}

func (h *handler) getUsage(c *gin.Context) {
	space := strings.TrimSpace(c.DefaultQuery("space", "admin"))
	var notesBytes int64
	_ = h.db.QueryRow(`SELECT COALESCE(SUM(LENGTH(CAST(content AS BLOB)) + LENGTH(CAST(title AS BLOB))), 0) FROM blog_notes WHERE space = ?`, space).Scan(&notesBytes)

	ownerUID := h.resolveSpaceOwnerID(space)
	type mediaFile struct {
		Name    string    `json:"name"`
		Size    int64     `json:"size"`
		URL     string    `json:"url"`
		ModTime time.Time `json:"mod_time"`
	}
	files := make([]mediaFile, 0)
	var mediaBytes int64
	claims, hasUser := middleware.CurrentUser(c)
	canViewFiles := hasUser && h.canManageSpace(claims, space)

	userDir := filepath.Join(h.uploadDir, strconv.FormatInt(ownerUID, 10))
	if entries, err := os.ReadDir(userDir); err == nil {
		for _, e := range entries {
			if e.IsDir() {
				continue
			}
			if info, err := e.Info(); err == nil {
				mediaBytes += info.Size()
				if canViewFiles {
					files = append(files, mediaFile{
						Name:    e.Name(),
						Size:    info.Size(),
						URL:     fmt.Sprintf("/api/blog/uploads/%d/%s", ownerUID, url.PathEscape(e.Name())),
						ModTime: info.ModTime(),
					})
				}
			}
		}
	}
	// Legacy flat files belong to user_id = 1 (admin)
	if ownerUID == 1 {
		if entries, err := os.ReadDir(h.uploadDir); err == nil {
			for _, e := range entries {
				if e.IsDir() {
					continue
				}
				if info, err := e.Info(); err == nil {
					mediaBytes += info.Size()
					if canViewFiles {
						files = append(files, mediaFile{
							Name:    e.Name(),
							Size:    info.Size(),
							URL:     "/api/blog/uploads/" + url.PathEscape(e.Name()),
							ModTime: info.ModTime(),
						})
					}
				}
			}
		}
	}

	used := notesBytes + mediaBytes
	quota := h.getSpaceQuota(space)
	pct := float64(used) * 100 / float64(quota)
	if pct > 100 {
		pct = 100
	}
	c.JSON(http.StatusOK, gin.H{
		"space":       space,
		"owner_uid":   ownerUID,
		"notes_bytes": notesBytes,
		"media_bytes": mediaBytes,
		"used_bytes":  used,
		"quota_bytes": quota,
		"percent":     pct,
		"files":       files,
	})
}

func (h *handler) setQuota(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录"})
		return
	}
	var req struct {
		Space string `json:"space"`
		MB    int64  `json:"mb"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	space := strings.TrimSpace(req.Space)
	if space == "" {
		space = claims.Username
	}
	if !h.canManageSpace(claims, space) {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权修改他人空间的配额"})
		return
	}
	if req.MB <= 0 {
		_, _ = h.db.Exec(`DELETE FROM blog_settings WHERE key = ?`, "quota:"+space)
		c.JSON(http.StatusOK, gin.H{"ok": true, "quota_bytes": defaultQuotaBytes})
		return
	}
	if req.MB > 10240 {
		req.MB = 10240
	}
	ownerUID := h.resolveSpaceOwnerID(space)
	_, err := h.db.Exec(`
		INSERT INTO blog_settings (key, user_id, value, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(key) DO UPDATE SET user_id=excluded.user_id, value=excluded.value, updated_at=excluded.updated_at`,
		"quota:"+space, ownerUID, fmt.Sprintf("%d", req.MB), time.Now().UTC(),
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "quota_bytes": req.MB * 1024 * 1024})
}
