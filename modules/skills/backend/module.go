package backend

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"personal-hub/backend/pkg/core"
	"personal-hub/backend/pkg/middleware"
)

var reValidSkillSlug = regexp.MustCompile(`^[a-zA-Z0-9._-]{1,128}$`)

type Skill struct {
	ID          int64     `json:"id"`
	UserID      int64     `json:"user_id"`
	AuthorName  string    `json:"author_name"`
	Slug        string    `json:"slug"`
	Name        string    `json:"name"`
	Category    string    `json:"category"`
	Description string    `json:"description"`
	Content     string    `json:"content"`
	Version     string    `json:"version"`
	Tags        []string  `json:"tags"`
	IsPublic    bool      `json:"is_public"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

func Register(app *core.App) error {
	if err := migrate(app.DB); err != nil {
		return err
	}
	if err := seed(app.DB); err != nil {
		return err
	}

	h := &handler{db: app.DB}
	app.Public.GET("/skills", h.list)
	app.Public.GET("/skills/:slug", h.getBySlug)
	// Raw endpoint allows anonymous curl/browser fetch for is_public=1 skills while enforcing JWT for private skills
	app.API.GET("/raw/skills/:slug", middleware.OptionalAuth(app.Config.JWTSecret, app.DB), h.rawBySlug)
	app.User.POST("/skills", h.create)
	app.User.PUT("/skills/:id", h.update)
	app.User.DELETE("/skills/:id", h.delete)
	return nil
}

func migrate(db *sql.DB) error {
	_, err := db.Exec(`
CREATE TABLE IF NOT EXISTS skills (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id INTEGER NOT NULL DEFAULT 1,
	author_name TEXT NOT NULL DEFAULT 'admin',
	slug TEXT UNIQUE NOT NULL,
	name TEXT NOT NULL,
	category TEXT NOT NULL DEFAULT 'general',
	description TEXT NOT NULL DEFAULT '',
	content TEXT NOT NULL DEFAULT '',
	version TEXT NOT NULL DEFAULT '1.0.0',
	tags TEXT NOT NULL DEFAULT '[]',
	is_public INTEGER NOT NULL DEFAULT 1,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);`)
	if err != nil {
		return err
	}
	_, _ = db.Exec(`ALTER TABLE skills ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1`)
	_, _ = db.Exec(`ALTER TABLE skills ADD COLUMN author_name TEXT NOT NULL DEFAULT 'admin'`)
	return nil
}

func seed(db *sql.DB) error {
	var count int
	if err := db.QueryRow("SELECT COUNT(*) FROM skills").Scan(&count); err != nil || count > 0 {
		return err
	}
	tags1, _ := json.Marshal([]string{"Git", "发布", "Checklist"})
	tags2, _ := json.Marshal([]string{"Docker", "排障", "Linux"})
	tags3, _ := json.Marshal([]string{"Server", "私有", "安全"})
	now := time.Now().UTC()

	_, _ = db.Exec(`
		INSERT INTO skills (slug, name, category, description, content, version, tags, is_public, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
		"git-release-checklist",
		"Git 生产发布检查清单",
		"DevOps",
		"发版前自动化核对分支状态、环境变量、数据库迁移与回滚预案的标准化 Skill。",
		`---
name: git-release-checklist
description: 生产发布前执行标准检查，避免脏工作区、漏配环境变量与不可回滚上线。
---

# 生产发布检查步骤

1. 检查当前分支与未提交变更：
   `+"```bash"+`
   git status -sb
   git log -n 5 --oneline
   `+"```"+`
2. 核对 .env 新增配置项是否已同步到目标服务器。
3. 确认构建产物可独立启动并通过健康检查 /api/health。
4. 记录当前正在运行的镜像 Tag 或 Commit SHA，确保 30 秒内可回滚。`,
		"1.2.0", string(tags1), now.Add(-12*time.Hour), now.Add(-12*time.Hour),
	)

	_, _ = db.Exec(`
		INSERT INTO skills (slug, name, category, description, content, version, tags, is_public, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
		"docker-triage-kit",
		"Docker 容器故障速查 Skill",
		"Ops",
		"快速定位容器重启循环、OOM、端口占用与日志异常的一套命令模板。",
		`---
name: docker-triage-kit
description: 容器异常退出或响应超时时的标准排障流程。
---

# 容器排障流程

1. 查看容器状态与退出码（137 通常为 OOMKilled）：
   `+"```bash"+`
   docker ps -a --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
   docker inspect <container> --format '{{.State.OOMKilled}} {{.State.ExitCode}}'
   `+"```"+`
2. 查看最近 200 行带时间戳日志：
   `+"```bash"+`
   docker logs --tail 200 -t <container>
   `+"```"+``,
		"1.0.0", string(tags2), now.Add(-6*time.Hour), now.Add(-6*time.Hour),
	)

	_, _ = db.Exec(`
		INSERT INTO skills (slug, name, category, description, content, version, tags, is_public, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
		"server-bootstrap-private",
		"私有服务器初始化基线（仅本人可见）",
		"Security",
		"新购 VPS 初始化 SSH 加固、UFW 防火墙、Swap 与 Caddy 反向代理的私有操作剧本。",
		`---
name: server-bootstrap-private
description: 私有服务器初始化标准流程（仅管理员登录后可见）。
---

# 服务器初始化

- 关闭密码登录，仅允许 Ed25519 公钥登录
- 开启 UFW 仅放行 22 / 80 / 443
- 安装 Docker + Compose 插件与 Caddy 自动 HTTPS`,
		"1.0.0", string(tags3), now.Add(-1*time.Hour), now.Add(-1*time.Hour),
	)
	return nil
}

type handler struct {
	db *sql.DB
}

func (h *handler) list(c *gin.Context) {
	claims, loggedIn := middleware.CurrentUser(c)
	q := strings.TrimSpace(strings.ToLower(c.Query("q")))
	cat := strings.TrimSpace(strings.ToLower(c.Query("category")))

	query := `SELECT id, user_id, author_name, slug, name, category, description, content, version, tags, is_public, created_at, updated_at FROM skills`
	var args []any
	if !loggedIn {
		query += ` WHERE is_public = 1`
	} else if claims.Role != "admin" {
		query += ` WHERE is_public = 1 OR user_id = ?`
		args = append(args, claims.UserID)
	}
	query += ` ORDER BY updated_at DESC`

	rows, err := h.db.Query(query, args...)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()

	skills := make([]Skill, 0)
	for rows.Next() {
		var s Skill
		var tagsRaw string
		var isPublic int
		if err := rows.Scan(&s.ID, &s.UserID, &s.AuthorName, &s.Slug, &s.Name, &s.Category, &s.Description, &s.Content, &s.Version, &tagsRaw, &isPublic, &s.CreatedAt, &s.UpdatedAt); err != nil {
			continue
		}
		s.IsPublic = isPublic == 1
		_ = json.Unmarshal([]byte(tagsRaw), &s.Tags)
		if s.Tags == nil {
			s.Tags = []string{}
		}
		if cat != "" && strings.ToLower(s.Category) != cat {
			continue
		}
		if q != "" {
			haystack := strings.ToLower(s.Name + " " + s.Slug + " " + s.Category + " " + s.Description + " " + s.Content + " " + s.AuthorName + " " + strings.Join(s.Tags, " "))
			if !strings.Contains(haystack, q) {
				continue
			}
		}
		skills = append(skills, s)
	}
	c.JSON(http.StatusOK, gin.H{"items": skills})
}

func (h *handler) getBySlug(c *gin.Context) {
	slug := c.Param("slug")
	claims, loggedIn := middleware.CurrentUser(c)

	var s Skill
	var tagsRaw string
	var isPublic int
	err := h.db.QueryRow(
		`SELECT id, user_id, author_name, slug, name, category, description, content, version, tags, is_public, created_at, updated_at FROM skills WHERE slug = ?`,
		slug,
	).Scan(&s.ID, &s.UserID, &s.AuthorName, &s.Slug, &s.Name, &s.Category, &s.Description, &s.Content, &s.Version, &tagsRaw, &isPublic, &s.CreatedAt, &s.UpdatedAt)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "skill not found"})
		return
	}
	s.IsPublic = isPublic == 1
	if !s.IsPublic {
		if !loggedIn || (claims.Role != "admin" && s.UserID != claims.UserID) {
			c.JSON(http.StatusNotFound, gin.H{"error": "skill not found"})
			return
		}
	}
	_ = json.Unmarshal([]byte(tagsRaw), &s.Tags)
	if s.Tags == nil {
		s.Tags = []string{}
	}
	c.JSON(http.StatusOK, s)
}

func (h *handler) rawBySlug(c *gin.Context) {
	slug := c.Param("slug")
	claims, loggedIn := middleware.CurrentUser(c)

	var content string
	var isPublic int
	var ownerID int64
	err := h.db.QueryRow(`SELECT content, is_public, user_id FROM skills WHERE slug = ?`, slug).Scan(&content, &isPublic, &ownerID)
	if err != nil {
		c.String(http.StatusNotFound, "skill not found")
		return
	}
	if isPublic == 0 && (!loggedIn || (claims.Role != "admin" && ownerID != claims.UserID)) {
		c.String(http.StatusNotFound, "skill not found")
		return
	}
	c.Header("Content-Disposition", "inline; filename=\""+slug+".md\"")
	c.Data(http.StatusOK, "text/markdown; charset=utf-8", []byte(content))
}

func (h *handler) create(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return
	}
	var req struct {
		Slug        string   `json:"slug" binding:"required"`
		Name        string   `json:"name" binding:"required"`
		Category    string   `json:"category"`
		Description string   `json:"description"`
		Content     string   `json:"content"`
		Version     string   `json:"version"`
		Tags        []string `json:"tags"`
		IsPublic    *bool    `json:"is_public"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	slug := strings.TrimSpace(req.Slug)
	name := strings.TrimSpace(req.Name)
	if !reValidSkillSlug.MatchString(slug) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "slug 仅支持字母、数字、点、下划线或横杠"})
		return
	}
	if name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Skill 名称不能为空"})
		return
	}
	req.Category = strings.TrimSpace(req.Category)
	if req.Category == "" {
		req.Category = "General"
	}
	req.Version = strings.TrimSpace(req.Version)
	if req.Version == "" {
		req.Version = "1.0.0"
	}
	if req.Tags == nil {
		req.Tags = []string{}
	}
	isPublic := 1
	if req.IsPublic != nil && !*req.IsPublic {
		isPublic = 0
	}
	tagsJSON, _ := json.Marshal(req.Tags)
	now := time.Now().UTC()

	res, err := h.db.Exec(
		`INSERT INTO skills (user_id, author_name, slug, name, category, description, content, version, tags, is_public, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		claims.UserID, claims.Username, slug, name, req.Category, req.Description, req.Content, req.Version, string(tagsJSON), isPublic, now, now,
	)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "failed to create skill (slug may already exist)"})
		return
	}
	id, _ := res.LastInsertId()
	c.JSON(http.StatusCreated, gin.H{"id": id, "slug": slug})
}

func (h *handler) update(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return
	}
	id := c.Param("id")
	var ownerID int64
	var existingPublic int
	if err := h.db.QueryRow(`SELECT user_id, is_public FROM skills WHERE id = ?`, id).Scan(&ownerID, &existingPublic); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "skill not found"})
		return
	}
	if ownerID != claims.UserID && claims.Role != "admin" {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权修改他人的 Skill"})
		return
	}

	var req struct {
		Slug        string   `json:"slug" binding:"required"`
		Name        string   `json:"name" binding:"required"`
		Category    string   `json:"category"`
		Description string   `json:"description"`
		Content     string   `json:"content"`
		Version     string   `json:"version"`
		Tags        []string `json:"tags"`
		IsPublic    *bool    `json:"is_public"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	slug := strings.TrimSpace(req.Slug)
	name := strings.TrimSpace(req.Name)
	if !reValidSkillSlug.MatchString(slug) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "slug 仅支持字母、数字、点、下划线或横杠"})
		return
	}
	if name == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Skill 名称不能为空"})
		return
	}
	req.Category = strings.TrimSpace(req.Category)
	if req.Category == "" {
		req.Category = "General"
	}
	req.Version = strings.TrimSpace(req.Version)
	if req.Version == "" {
		req.Version = "1.0.0"
	}
	if req.Tags == nil {
		req.Tags = []string{}
	}
	tagsJSON, _ := json.Marshal(req.Tags)
	isPublic := existingPublic
	if req.IsPublic != nil {
		if *req.IsPublic {
			isPublic = 1
		} else {
			isPublic = 0
		}
	}

	_, err := h.db.Exec(
		`UPDATE skills SET slug=?, name=?, category=?, description=?, content=?, version=?, tags=?, is_public=?, updated_at=? WHERE id=?`,
		slug, name, req.Category, req.Description, req.Content, req.Version, string(tagsJSON), isPublic, time.Now().UTC(), id,
	)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) delete(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return
	}
	id := c.Param("id")
	var ownerID int64
	if err := h.db.QueryRow(`SELECT user_id FROM skills WHERE id = ?`, id).Scan(&ownerID); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "skill not found"})
		return
	}
	if ownerID != claims.UserID && claims.Role != "admin" {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权删除他人的 Skill"})
		return
	}
	if _, err := h.db.Exec(`DELETE FROM skills WHERE id = ?`, id); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}
