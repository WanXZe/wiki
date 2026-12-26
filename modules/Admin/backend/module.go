package backend

import (
	"database/sql"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"

	"personal-hub/backend/pkg/core"
)

type adminHandler struct {
	db        *sql.DB
	uploadDir string
}

func Register(app *core.App) error {
	h := &adminHandler{
		db:        app.DB,
		uploadDir: filepath.Join(filepath.Dir(app.Config.DBPath), "blog_uploads"),
	}
	// Strictly Admin-only routes (RequireAuth + RequireAdmin)
	app.Admin.GET("/admin/overview", h.overview)
	app.Admin.GET("/admin/users/detail", h.usersDetail)
	return nil
}

func dirSizeBytes(dir string) int64 {
	var total int64
	_ = filepath.Walk(dir, func(_ string, info os.FileInfo, err error) error {
		if err == nil && info != nil && !info.IsDir() {
			total += info.Size()
		}
		return nil
	})
	return total
}

func flatDirSizeBytes(dir string) int64 {
	var total int64
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	for _, e := range entries {
		if !e.IsDir() {
			if info, err := e.Info(); err == nil {
				total += info.Size()
			}
		}
	}
	return total
}

func (h *adminHandler) queryInt(query string, args ...any) int64 {
	var v int64
	_ = h.db.QueryRow(query, args...).Scan(&v)
	return v
}

func (h *adminHandler) overview(c *gin.Context) {
	totalUsers := h.queryInt(`SELECT COUNT(*) FROM users`)
	activeUsers := h.queryInt(`SELECT COUNT(*) FROM users WHERE status = 'active'`)
	disabledUsers := h.queryInt(`SELECT COUNT(*) FROM users WHERE status = 'disabled'`)
	adminUsers := h.queryInt(`SELECT COUNT(*) FROM users WHERE role = 'admin'`)

	totalNotes := h.queryInt(`SELECT COUNT(*) FROM blog_notes`)
	totalComments := h.queryInt(`SELECT COUNT(*) FROM blog_comments`)
	totalSkills := h.queryInt(`SELECT COUNT(*) FROM skills`)
	totalDevices := h.queryInt(`SELECT COUNT(*) FROM devops_devices`)
	totalTraffic := h.queryInt(`SELECT COUNT(*) FROM devops_traffic_logs`)
	activeBans := h.queryInt(`SELECT COUNT(*) FROM devops_traffic_bans WHERE expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP`)
	uploadBytes := dirSizeBytes(h.uploadDir)

	c.JSON(http.StatusOK, gin.H{
		"users": gin.H{
			"total":    totalUsers,
			"active":   activeUsers,
			"disabled": disabledUsers,
			"admins":   adminUsers,
		},
		"content": gin.H{
			"notes":        totalNotes,
			"comments":     totalComments,
			"skills":       totalSkills,
			"devices":      totalDevices,
			"traffic_logs": totalTraffic,
			"active_bans":  activeBans,
			"upload_bytes": uploadBytes,
		},
		"server_time": time.Now().UTC(),
	})
}

func (h *adminHandler) usersDetail(c *gin.Context) {
	rows, err := h.db.Query(`SELECT id, username, COALESCE(email, ''), role, status, created_at FROM users ORDER BY id ASC`)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()

	type userRow struct {
		ID           int64     `json:"id"`
		Username     string    `json:"username"`
		Email        string    `json:"email"`
		Role         string    `json:"role"`
		Status       string    `json:"status"`
		CreatedAt    time.Time `json:"created_at"`
		NotesCount   int64     `json:"notes_count"`
		SkillsCount  int64     `json:"skills_count"`
		DevicesCount int64     `json:"devices_count"`
		UsedBytes    int64     `json:"used_bytes"`
		QuotaBytes   int64     `json:"quota_bytes"`
	}

	const defaultQuotaBytes int64 = 200 * 1024 * 1024
	items := make([]userRow, 0)
	for rows.Next() {
		var u userRow
		if err := rows.Scan(&u.ID, &u.Username, &u.Email, &u.Role, &u.Status, &u.CreatedAt); err == nil {
			items = append(items, u)
		}
	}
	rows.Close()

	// Populate per-user stats AFTER closing rows (SQLite MaxOpenConns(1) safety)
	for i := range items {
		u := &items[i]
		u.NotesCount = h.queryInt(`SELECT COUNT(*) FROM blog_notes WHERE space = ?`, u.Username)
		u.SkillsCount = h.queryInt(`SELECT COUNT(*) FROM skills WHERE user_id = ?`, u.ID)
		u.DevicesCount = h.queryInt(`SELECT COUNT(*) FROM devops_devices WHERE user_id = ?`, u.ID)

		notesBytes := h.queryInt(`SELECT COALESCE(SUM(LENGTH(CAST(content AS BLOB)) + LENGTH(CAST(title AS BLOB))), 0) FROM blog_notes WHERE space = ?`, u.Username)
		mediaBytes := flatDirSizeBytes(filepath.Join(h.uploadDir, strconv.FormatInt(u.ID, 10)))
		if u.ID == 1 {
			mediaBytes += flatDirSizeBytes(h.uploadDir)
		}
		u.UsedBytes = notesBytes + mediaBytes

		u.QuotaBytes = defaultQuotaBytes
		var rawQuota string
		if err := h.db.QueryRow(`SELECT value FROM blog_settings WHERE key = ?`, "quota:"+u.Username).Scan(&rawQuota); err == nil {
			var mb int64
			if _, err := fmt.Sscanf(rawQuota, "%d", &mb); err == nil && mb > 0 {
				u.QuotaBytes = mb * 1024 * 1024
			}
		}
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}
