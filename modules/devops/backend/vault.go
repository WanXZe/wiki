package backend

import (
	"bufio"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

// ==================== AES-256-GCM Local Vault ====================

type vaultCrypto struct {
	key []byte // 32 bytes AES-256
}

func newVaultCrypto(dbPath string) (*vaultCrypto, error) {
	keyFile := filepath.Join(filepath.Dir(dbPath), ".vault_key")
	if raw, err := os.ReadFile(keyFile); err == nil {
		if decoded, err := hex.DecodeString(strings.TrimSpace(string(raw))); err == nil && len(decoded) == 32 {
			return &vaultCrypto{key: decoded}, nil
		}
	}
	_ = os.MkdirAll(filepath.Dir(keyFile), 0o755)
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return nil, err
	}
	_ = os.WriteFile(keyFile, []byte(hex.EncodeToString(buf)), 0o600)
	return &vaultCrypto{key: buf}, nil
}

func (v *vaultCrypto) Encrypt(plain string) string {
	if plain == "" {
		return ""
	}
	block, err := aes.NewCipher(v.key)
	if err != nil {
		return plain
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return plain
	}
	nonce := make([]byte, gcm.NonceSize())
	_, _ = io.ReadFull(rand.Reader, nonce)
	sealed := gcm.Seal(nonce, nonce, []byte(plain), nil)
	return "enc:v1:" + base64.StdEncoding.EncodeToString(sealed)
}

func (v *vaultCrypto) Decrypt(stored string) string {
	if stored == "" {
		return ""
	}
	if !strings.HasPrefix(stored, "enc:v1:") {
		// Backward compatible with legacy plaintext rows
		return stored
	}
	data, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(stored, "enc:v1:"))
	if err != nil {
		return ""
	}
	block, err := aes.NewCipher(v.key)
	if err != nil {
		return ""
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil || len(data) < gcm.NonceSize() {
		return ""
	}
	nonce, ct := data[:gcm.NonceSize()], data[gcm.NonceSize():]
	pt, err := gcm.Open(nil, nonce, ct, nil)
	if err != nil {
		return ""
	}
	return string(pt)
}

func hashPin(pin string) string {
	sum := sha256.Sum256([]byte("devhub-lock-v1:" + pin))
	return hex.EncodeToString(sum[:])
}

// ==================== Models ====================

type AssetGroup struct {
	ID        int64     `json:"id"`
	UserID    int64     `json:"user_id"`
	ParentID  int64     `json:"parent_id"`
	Name      string    `json:"name"`
	SortOrder int       `json:"sort_order"`
	CreatedAt time.Time `json:"created_at"`
}

type Credential struct {
	ID         int64     `json:"id"`
	UserID     int64     `json:"user_id"`
	Name       string    `json:"name"`
	GroupName  string    `json:"group_name"`
	Username   string    `json:"username"`
	AuthType   string    `json:"auth_type"` // password | key
	Secret     string    `json:"-"`
	Passphrase string    `json:"-"`
	HasSecret  bool      `json:"has_secret"`
	CreatedAt  time.Time `json:"created_at"`
	UpdatedAt  time.Time `json:"updated_at"`
}

type Snippet struct {
	ID            int64     `json:"id"`
	UserID        int64     `json:"user_id"`
	Title         string    `json:"title"`
	GroupName     string    `json:"group_name"`
	Command       string    `json:"command"`
	Tags          string    `json:"tags"`
	IsQuickAction bool      `json:"is_quick_action"`
	CreatedAt     time.Time `json:"created_at"`
}

type Bookmark struct {
	ID         int64     `json:"id"`
	UserID     int64     `json:"user_id"`
	DeviceID   int64     `json:"device_id"`
	Label      string    `json:"label"`
	RemotePath string    `json:"remote_path"`
	CreatedAt  time.Time `json:"created_at"`
}

// ==================== Migrations ====================

func tableHasColumn(db *sql.DB, table, col string) bool {
	rows, err := db.Query("PRAGMA table_info(" + table + ")")
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull int
		var dflt sql.NullString
		var pk int
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err == nil {
			if strings.EqualFold(name, col) {
				return true
			}
		}
	}
	return false
}

func migrateExtendedTables(db *sql.DB) error {
	schema := `
CREATE TABLE IF NOT EXISTS devops_groups (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id INTEGER NOT NULL DEFAULT 1,
	parent_id INTEGER NOT NULL DEFAULT 0,
	name TEXT NOT NULL,
	sort_order INTEGER NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS devops_credentials (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id INTEGER NOT NULL DEFAULT 1,
	name TEXT NOT NULL,
	group_name TEXT NOT NULL DEFAULT '默认分组',
	username TEXT NOT NULL DEFAULT 'root',
	auth_type TEXT NOT NULL DEFAULT 'password',
	enc_secret TEXT NOT NULL DEFAULT '',
	enc_passphrase TEXT NOT NULL DEFAULT '',
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS devops_tunnels (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id INTEGER NOT NULL DEFAULT 1,
	device_id INTEGER NOT NULL,
	name TEXT NOT NULL,
	mode TEXT NOT NULL DEFAULT 'local', -- local | remote | dynamic
	local_addr TEXT NOT NULL DEFAULT '127.0.0.1:1080',
	remote_addr TEXT NOT NULL DEFAULT '',
	auto_start INTEGER NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS devops_snippets (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id INTEGER NOT NULL DEFAULT 1,
	title TEXT NOT NULL,
	group_name TEXT NOT NULL DEFAULT '常用运维',
	command TEXT NOT NULL,
	tags TEXT NOT NULL DEFAULT '',
	is_quick_action INTEGER NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS devops_bookmarks (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id INTEGER NOT NULL DEFAULT 1,
	device_id INTEGER NOT NULL,
	label TEXT NOT NULL,
	remote_path TEXT NOT NULL,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS devops_prefs (
	user_id INTEGER NOT NULL DEFAULT 1,
	key TEXT NOT NULL,
	value TEXT NOT NULL,
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	PRIMARY KEY (user_id, key)
);
`
	if _, err := db.Exec(schema); err != nil {
		return err
	}

	// Safely migrate legacy single-user devops_prefs (key PRIMARY KEY -> (user_id, key) composite PK)
	if !tableHasColumn(db, "devops_prefs", "user_id") {
		_, _ = db.Exec(`ALTER TABLE devops_prefs RENAME TO devops_prefs_legacy_v1`)
		_, _ = db.Exec(`
			CREATE TABLE IF NOT EXISTS devops_prefs (
				user_id INTEGER NOT NULL DEFAULT 1,
				key TEXT NOT NULL,
				value TEXT NOT NULL,
				updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
				PRIMARY KEY (user_id, key)
			)`)
		_, _ = db.Exec(`
			INSERT OR IGNORE INTO devops_prefs (user_id, key, value, updated_at)
			SELECT 1, key, value, updated_at FROM devops_prefs_legacy_v1`)
		_, _ = db.Exec(`DROP TABLE IF EXISTS devops_prefs_legacy_v1`)
	}

	// Incremental safe ALTER TABLE on legacy tables (existing rows backfill to user_id = 1)
	alters := []string{
		`ALTER TABLE devops_devices ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1`,
		`ALTER TABLE devops_devices ADD COLUMN group_id INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE devops_devices ADD COLUMN credential_id INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE devops_devices ADD COLUMN passphrase TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE devops_devices ADD COLUMN jump_chain_json TEXT NOT NULL DEFAULT '[]'`,
		`ALTER TABLE devops_devices ADD COLUMN proxy_json TEXT NOT NULL DEFAULT '{}'`,
		`ALTER TABLE devops_devices ADD COLUMN knock_json TEXT NOT NULL DEFAULT '[]'`,
		`ALTER TABLE devops_devices ADD COLUMN notes_md TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE devops_groups ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1`,
		`ALTER TABLE devops_credentials ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1`,
		`ALTER TABLE devops_tunnels ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1`,
		`ALTER TABLE devops_snippets ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1`,
		`ALTER TABLE devops_bookmarks ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1`,
		`CREATE INDEX IF NOT EXISTS idx_devops_groups_user ON devops_groups(user_id)`,
		`CREATE INDEX IF NOT EXISTS idx_devops_creds_user ON devops_credentials(user_id)`,
		`CREATE INDEX IF NOT EXISTS idx_devops_tunnels_user ON devops_tunnels(user_id)`,
		`CREATE INDEX IF NOT EXISTS idx_devops_snippets_user ON devops_snippets(user_id)`,
		`CREATE INDEX IF NOT EXISTS idx_devops_bookmarks_user ON devops_bookmarks(user_id)`,
	}
	for _, stmt := range alters {
		_, _ = db.Exec(stmt)
	}

	// Remove deprecated default quick-action snippets if present
	_, _ = db.Exec(`DELETE FROM devops_snippets WHERE title IN ('查看磁盘与挂载', '内存与交换分区', '实时监听端口', 'Docker 容器状态')`)

	// Seed minimal parameterized global snippets (user_id = 0) if empty
	var snipCount int
	if err := db.QueryRow(`SELECT COUNT(*) FROM devops_snippets`).Scan(&snipCount); err == nil && snipCount == 0 {
		now := time.Now().UTC()
		seeds := []struct {
			title, group, cmd, tags string
			quick                   int
		}{
			{"查看容器日志(带参数)", "容器运维", "docker logs --tail {{lines}} -f {{container}}", "docker,logs", 0},
			{"重启 Systemd 服务", "服务控制", "systemctl restart {{service}} && systemctl status {{service}} --no-pager", "systemd", 0},
		}
		for _, s := range seeds {
			_, _ = db.Exec(`INSERT INTO devops_snippets (user_id, title, group_name, command, tags, is_quick_action, created_at) VALUES (0, ?, ?, ?, ?, ?, ?)`,
				s.title, s.group, s.cmd, s.tags, s.quick, now)
		}
	}

	return nil
}

// ==================== Group Handlers ====================

func (h *handler) listGroups(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	rows, err := h.db.Query(`SELECT id, user_id, parent_id, name, sort_order, created_at FROM devops_groups WHERE user_id = ? ORDER BY sort_order ASC, id ASC`, claims.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()
	items := make([]AssetGroup, 0)
	for rows.Next() {
		var g AssetGroup
		if err := rows.Scan(&g.ID, &g.UserID, &g.ParentID, &g.Name, &g.SortOrder, &g.CreatedAt); err == nil {
			items = append(items, g)
		}
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handler) createGroup(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	var req struct {
		ParentID  int64  `json:"parent_id"`
		Name      string `json:"name" binding:"required"`
		SortOrder int    `json:"sort_order"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	res, err := h.db.Exec(`INSERT INTO devops_groups (user_id, parent_id, name, sort_order, created_at) VALUES (?, ?, ?, ?, ?)`,
		claims.UserID, req.ParentID, strings.TrimSpace(req.Name), req.SortOrder, time.Now().UTC())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	id, _ := res.LastInsertId()
	c.JSON(http.StatusCreated, gin.H{"id": id})
}

func (h *handler) deleteGroup(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	id := c.Param("id")
	var ownerID int64
	if err := h.db.QueryRow(`SELECT user_id FROM devops_groups WHERE id = ?`, id).Scan(&ownerID); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "group not found"})
		return
	}
	if ownerID != claims.UserID {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权删除他人分组"})
		return
	}
	_, _ = h.db.Exec(`UPDATE devops_devices SET group_id = 0 WHERE group_id = ? AND user_id = ?`, id, claims.UserID)
	_, _ = h.db.Exec(`UPDATE devops_groups SET parent_id = 0 WHERE parent_id = ? AND user_id = ?`, id, claims.UserID)
	_, _ = h.db.Exec(`DELETE FROM devops_groups WHERE id = ? AND user_id = ?`, id, claims.UserID)
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// ==================== Credential Vault Handlers ====================

func (h *handler) listCredentials(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	rows, err := h.db.Query(`SELECT id, user_id, name, group_name, username, auth_type, enc_secret, created_at, updated_at FROM devops_credentials WHERE user_id = ? ORDER BY id DESC`, claims.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()
	items := make([]Credential, 0)
	for rows.Next() {
		var cr Credential
		var encSecret string
		if err := rows.Scan(&cr.ID, &cr.UserID, &cr.Name, &cr.GroupName, &cr.Username, &cr.AuthType, &encSecret, &cr.CreatedAt, &cr.UpdatedAt); err == nil {
			cr.HasSecret = encSecret != ""
			items = append(items, cr)
		}
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handler) createCredential(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	var req struct {
		Name       string `json:"name" binding:"required"`
		GroupName  string `json:"group_name"`
		Username   string `json:"username"`
		AuthType   string `json:"auth_type"`
		Secret     string `json:"secret" binding:"required"`
		Passphrase string `json:"passphrase"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if strings.TrimSpace(req.GroupName) == "" {
		req.GroupName = "默认分组"
	}
	if strings.TrimSpace(req.Username) == "" {
		req.Username = "root"
	}
	if req.AuthType != "key" {
		req.AuthType = "password"
	}
	now := time.Now().UTC()
	res, err := h.db.Exec(`
		INSERT INTO devops_credentials (user_id, name, group_name, username, auth_type, enc_secret, enc_passphrase, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		claims.UserID, strings.TrimSpace(req.Name), strings.TrimSpace(req.GroupName), strings.TrimSpace(req.Username),
		req.AuthType, h.vault.Encrypt(req.Secret), h.vault.Encrypt(req.Passphrase), now, now,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	id, _ := res.LastInsertId()
	c.JSON(http.StatusCreated, gin.H{"id": id})
}

func (h *handler) updateCredential(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	id := c.Param("id")
	var ownerID int64
	if err := h.db.QueryRow(`SELECT user_id FROM devops_credentials WHERE id = ?`, id).Scan(&ownerID); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "credential not found"})
		return
	}
	if ownerID != claims.UserID {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权修改他人凭证"})
		return
	}
	var req struct {
		Name       string `json:"name" binding:"required"`
		GroupName  string `json:"group_name"`
		Username   string `json:"username"`
		AuthType   string `json:"auth_type"`
		Secret     string `json:"secret"`
		Passphrase string `json:"passphrase"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	now := time.Now().UTC()
	if req.Secret != "" {
		_, err := h.db.Exec(`
			UPDATE devops_credentials SET name=?, group_name=?, username=?, auth_type=?, enc_secret=?, enc_passphrase=?, updated_at=? WHERE id=? AND user_id=?`,
			req.Name, req.GroupName, req.Username, req.AuthType, h.vault.Encrypt(req.Secret), h.vault.Encrypt(req.Passphrase), now, id, claims.UserID)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
	} else {
		_, err := h.db.Exec(`
			UPDATE devops_credentials SET name=?, group_name=?, username=?, auth_type=?, updated_at=? WHERE id=? AND user_id=?`,
			req.Name, req.GroupName, req.Username, req.AuthType, now, id, claims.UserID)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) deleteCredential(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	id := c.Param("id")
	var ownerID int64
	if err := h.db.QueryRow(`SELECT user_id FROM devops_credentials WHERE id = ?`, id).Scan(&ownerID); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "credential not found"})
		return
	}
	if ownerID != claims.UserID {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权删除他人凭证"})
		return
	}
	_, _ = h.db.Exec(`UPDATE devops_devices SET credential_id = 0 WHERE credential_id = ? AND user_id = ?`, id, claims.UserID)
	_, _ = h.db.Exec(`DELETE FROM devops_credentials WHERE id = ? AND user_id = ?`, id, claims.UserID)
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// ==================== Snippets & Bookmarks ====================

func (h *handler) listSnippets(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	rows, err := h.db.Query(`SELECT id, user_id, title, group_name, command, tags, is_quick_action, created_at FROM devops_snippets WHERE user_id = ? OR user_id = 0 ORDER BY is_quick_action DESC, id DESC`, claims.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()
	items := make([]Snippet, 0)
	for rows.Next() {
		var s Snippet
		var q int
		if err := rows.Scan(&s.ID, &s.UserID, &s.Title, &s.GroupName, &s.Command, &s.Tags, &q, &s.CreatedAt); err == nil {
			s.IsQuickAction = q == 1
			items = append(items, s)
		}
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handler) createSnippet(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	var req struct {
		Title         string `json:"title" binding:"required"`
		GroupName     string `json:"group_name"`
		Command       string `json:"command" binding:"required"`
		Tags          string `json:"tags"`
		IsQuickAction bool   `json:"is_quick_action"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if strings.TrimSpace(req.GroupName) == "" {
		req.GroupName = "常用运维"
	}
	q := 0
	if req.IsQuickAction {
		q = 1
	}
	res, err := h.db.Exec(`INSERT INTO devops_snippets (user_id, title, group_name, command, tags, is_quick_action, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		claims.UserID, strings.TrimSpace(req.Title), strings.TrimSpace(req.GroupName), req.Command, strings.TrimSpace(req.Tags), q, time.Now().UTC())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	id, _ := res.LastInsertId()
	c.JSON(http.StatusCreated, gin.H{"id": id})
}

func (h *handler) deleteSnippet(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	id := c.Param("id")
	var ownerID int64
	if err := h.db.QueryRow(`SELECT user_id FROM devops_snippets WHERE id = ?`, id).Scan(&ownerID); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "snippet not found"})
		return
	}
	if ownerID != claims.UserID && !(ownerID == 0 && claims.Role == "admin") {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权删除他人命令片段"})
		return
	}
	_, _ = h.db.Exec(`DELETE FROM devops_snippets WHERE id = ?`, id)
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) listBookmarks(c *gin.Context) {
	devID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.getOwnedDevice(c, devID)
	if !ok {
		return
	}
	rows, err := h.db.Query(`SELECT id, user_id, device_id, label, remote_path, created_at FROM devops_bookmarks WHERE device_id = ? AND user_id = ? ORDER BY id DESC`, dev.ID, dev.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()
	items := make([]Bookmark, 0)
	for rows.Next() {
		var b Bookmark
		if err := rows.Scan(&b.ID, &b.UserID, &b.DeviceID, &b.Label, &b.RemotePath, &b.CreatedAt); err == nil {
			items = append(items, b)
		}
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handler) createBookmark(c *gin.Context) {
	devID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.getOwnedDevice(c, devID)
	if !ok {
		return
	}
	var req struct {
		Label      string `json:"label" binding:"required"`
		RemotePath string `json:"remote_path" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	res, err := h.db.Exec(`INSERT INTO devops_bookmarks (user_id, device_id, label, remote_path, created_at) VALUES (?, ?, ?, ?, ?)`,
		dev.UserID, dev.ID, strings.TrimSpace(req.Label), cleanRemotePath(req.RemotePath), time.Now().UTC())
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	id, _ := res.LastInsertId()
	c.JSON(http.StatusCreated, gin.H{"id": id})
}

func (h *handler) deleteBookmark(c *gin.Context) {
	devID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.getOwnedDevice(c, devID)
	if !ok {
		return
	}
	_, _ = h.db.Exec(`DELETE FROM devops_bookmarks WHERE id = ? AND device_id = ? AND user_id = ?`, c.Param("bid"), dev.ID, dev.UserID)
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// ==================== Batch Import / Export (OpenSSH, FinalShell, Xshell, PuTTY, JSON) ====================

type importedHost struct {
	Name     string `json:"name"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Username string `json:"username"`
	Password string `json:"password,omitempty"`
	Tags     string `json:"tags,omitempty"`
}

func parseOpenSSHConfig(raw string) []importedHost {
	var out []importedHost
	var cur *importedHost
	scanner := bufio.NewScanner(strings.NewReader(raw))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		key := strings.ToLower(fields[0])
		val := strings.Join(fields[1:], " ")
		switch key {
		case "host":
			if cur != nil && cur.Host != "" {
				out = append(out, *cur)
			}
			if val == "*" {
				cur = nil
				continue
			}
			cur = &importedHost{Name: val, Host: val, Port: 22, Username: "root", Tags: "OpenSSH"}
		case "hostname":
			if cur != nil {
				cur.Host = val
			}
		case "user":
			if cur != nil {
				cur.Username = val
			}
		case "port":
			if cur != nil {
				if p, err := strconv.Atoi(val); err == nil && p > 0 {
					cur.Port = p
				}
			}
		}
	}
	if cur != nil && cur.Host != "" {
		out = append(out, *cur)
	}
	return out
}

func parseXshellOrPutty(raw string, format string) []importedHost {
	var out []importedHost
	cur := importedHost{Port: 22, Username: "root", Tags: format}
	scanner := bufio.NewScanner(strings.NewReader(raw))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			if cur.Host != "" {
				out = append(out, cur)
				cur = importedHost{Port: 22, Username: "root", Tags: format}
			}
			sect := strings.Trim(line, "[]")
			if idx := strings.LastIndex(sect, "\\"); idx >= 0 {
				sect = sect[idx+1:]
			}
			if sect != "" && !strings.EqualFold(sect, "CONNECTION") && !strings.EqualFold(sect, "CONNECTION:AUTHENTICATION") {
				cur.Name = sect
			}
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k = strings.ToLower(strings.Trim(strings.TrimSpace(k), `"`))
		v = strings.Trim(strings.TrimSpace(v), `"`)
		switch k {
		case "host", "hostname":
			cur.Host = v
			if cur.Name == "" {
				cur.Name = v
			}
		case "port", "portnumber":
			v = strings.TrimPrefix(v, "dword:")
			if p, err := strconv.ParseInt(v, 16, 32); err == nil && strings.Contains(line, "dword:") && p > 0 {
				cur.Port = int(p)
			} else if p, err := strconv.Atoi(v); err == nil && p > 0 {
				cur.Port = p
			}
		case "username":
			if v != "" {
				cur.Username = v
			}
		}
	}
	if cur.Host != "" {
		out = append(out, cur)
	}
	return out
}

func (h *handler) importDevices(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	var req struct {
		Format  string `json:"format" binding:"required"` // openssh | finalshell | xshell | putty | json
		Content string `json:"content" binding:"required"`
		GroupID int64  `json:"group_id"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	var parsed []importedHost
	switch strings.ToLower(req.Format) {
	case "openssh":
		parsed = parseOpenSSHConfig(req.Content)
	case "xshell", "putty":
		parsed = parseXshellOrPutty(req.Content, strings.ToUpper(req.Format))
	case "finalshell", "json":
		// Accept JSON array or single object (FinalShell / DevHub export format)
		var arr []map[string]any
		if err := json.Unmarshal([]byte(req.Content), &arr); err != nil {
			var single map[string]any
			if err2 := json.Unmarshal([]byte(req.Content), &single); err2 == nil {
				arr = []map[string]any{single}
			}
		}
		strVal := func(m map[string]any, keys ...string) string {
			for _, k := range keys {
				if v, ok := m[k]; ok {
					if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
						return strings.TrimSpace(s)
					}
				}
			}
			return ""
		}
		intVal := func(m map[string]any, def int, keys ...string) int {
			for _, k := range keys {
				if v, ok := m[k]; ok {
					switch x := v.(type) {
					case float64:
						if x > 0 {
							return int(x)
						}
					case string:
						if n, err := strconv.Atoi(x); err == nil && n > 0 {
							return n
						}
					}
				}
			}
			return def
		}
		for _, m := range arr {
			host := strVal(m, "host", "Host", "hostname", "ip")
			if host == "" {
				continue
			}
			name := strVal(m, "name", "Name", "title")
			if name == "" {
				name = host
			}
			user := strVal(m, "username", "user_name", "user")
			if user == "" {
				user = "root"
			}
			parsed = append(parsed, importedHost{
				Name:     name,
				Host:     host,
				Port:     intVal(m, 22, "port", "Port"),
				Username: user,
				Password: strVal(m, "password"),
				Tags:     strVal(m, "tags"),
			})
		}
	default:
		c.JSON(http.StatusBadRequest, gin.H{"error": "unsupported import format"})
		return
	}

	inserted := 0
	skippedRestricted := 0
	now := time.Now().UTC()
	for _, it := range parsed {
		if it.Host == "" {
			continue
		}
		if claims.Role != "admin" && isRestrictedHost(it.Host) {
			skippedRestricted++
			continue
		}
		if it.Port <= 0 {
			it.Port = 22
		}
		if it.Username == "" {
			it.Username = "root"
		}
		_, err := h.db.Exec(`
			INSERT INTO devops_devices (user_id, name, host, port, username, auth_type, password, tags, group_id, created_at)
			VALUES (?, ?, ?, ?, ?, 'password', ?, ?, ?, ?)`,
			claims.UserID, it.Name, it.Host, it.Port, it.Username, h.vault.Encrypt(it.Password), it.Tags, req.GroupID, now,
		)
		if err == nil {
			inserted++
		}
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "imported": inserted, "parsed": len(parsed), "skipped_restricted": skippedRestricted})
}

func (h *handler) exportDevices(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	rows, err := h.db.Query(`SELECT name, host, port, username, auth_type, tags, group_id, notes_md FROM devops_devices WHERE user_id = ? ORDER BY id ASC`, claims.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()
	list := make([]gin.H, 0)
	for rows.Next() {
		var name, host, user, authType, tags, notes string
		var port int
		var gid int64
		if err := rows.Scan(&name, &host, &port, &user, &authType, &tags, &gid, &notes); err == nil {
			list = append(list, gin.H{
				"name":      name,
				"host":      host,
				"port":      port,
				"username":  user,
				"auth_type": authType,
				"tags":      tags,
				"group_id":  gid,
				"notes_md":  notes,
			})
		}
	}
	c.JSON(http.StatusOK, gin.H{"exported_at": time.Now().UTC(), "items": list})
}

// ==================== Device Notes & Preferences / App Lock ====================

func (h *handler) saveDeviceNotes(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	var req struct {
		NotesMD string `json:"notes_md"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	_, err = h.db.Exec(`UPDATE devops_devices SET notes_md = ? WHERE id = ? AND user_id = ?`, req.NotesMD, dev.ID, dev.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) getPrefs(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	key := strings.TrimSpace(c.DefaultQuery("key", "terminal"))
	if strings.EqualFold(key, "applock") {
		c.JSON(http.StatusForbidden, gin.H{"error": "保留配置键不可直接读取"})
		return
	}
	var raw string
	if err := h.db.QueryRow(`SELECT value FROM devops_prefs WHERE user_id = ? AND key = ?`, claims.UserID, key).Scan(&raw); err != nil {
		c.JSON(http.StatusOK, gin.H{"key": key, "value": nil})
		return
	}
	var parsed any
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		c.JSON(http.StatusOK, gin.H{"key": key, "value": raw})
		return
	}
	c.JSON(http.StatusOK, gin.H{"key": key, "value": parsed})
}

func (h *handler) savePrefs(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	var req struct {
		Key   string `json:"key" binding:"required"`
		Value any    `json:"value"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	cleanKey := strings.TrimSpace(req.Key)
	if strings.EqualFold(cleanKey, "applock") {
		c.JSON(http.StatusForbidden, gin.H{"error": "请通过专用应用锁接口设置 PIN"})
		return
	}
	b, _ := json.Marshal(req.Value)
	_, err := h.db.Exec(`
		INSERT INTO devops_prefs (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(user_id, key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
		claims.UserID, cleanKey, string(b), time.Now().UTC(),
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) setAppLockPin(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	var req struct {
		Pin     string `json:"pin"`
		Enabled bool   `json:"enabled"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	payload := gin.H{"enabled": req.Enabled}
	if req.Pin != "" {
		payload["pin_hash"] = hashPin(req.Pin)
	}
	b, _ := json.Marshal(payload)
	_, _ = h.db.Exec(`
		INSERT INTO devops_prefs (user_id, key, value, updated_at) VALUES (?, 'applock', ?, ?)
		ON CONFLICT(user_id, key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
		claims.UserID, string(b), time.Now().UTC())
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) verifyAppLockPin(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	var req struct {
		Pin string `json:"pin" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	var raw string
	if err := h.db.QueryRow(`SELECT value FROM devops_prefs WHERE user_id = ? AND key = 'applock'`, claims.UserID).Scan(&raw); err != nil {
		c.JSON(http.StatusOK, gin.H{"ok": true})
		return
	}
	var cfg struct {
		PinHash string `json:"pin_hash"`
	}
	_ = json.Unmarshal([]byte(raw), &cfg)
	if cfg.PinHash == "" || cfg.PinHash == hashPin(req.Pin) {
		c.JSON(http.StatusOK, gin.H{"ok": true})
		return
	}
	c.JSON(http.StatusUnauthorized, gin.H{"ok": false, "error": "PIN 码错误"})
}
