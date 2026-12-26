package handler

import (
	"database/sql"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"golang.org/x/crypto/bcrypt"

	"personal-hub/backend/internal/model"
	"personal-hub/backend/pkg/config"
	"personal-hub/backend/pkg/middleware"
	"personal-hub/backend/pkg/otp"
)

var reValidUsername = regexp.MustCompile(`^[a-zA-Z0-9_]{3,32}$`)

type AuthHandler struct {
	db        *sql.DB
	cfg       *config.Config
	otpClient *otp.Client
}

func NewAuthHandler(db *sql.DB, cfg *config.Config) *AuthHandler {
	return &AuthHandler{
		db:        db,
		cfg:       cfg,
		otpClient: otp.NewClient(cfg.OTPBase, cfg.OTPKey),
	}
}

// AuthConfig exposes non-sensitive authentication policy flags for the login/register UI.
func (h *AuthHandler) AuthConfig(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{
		"otp_enabled":      h.otpClient.Enabled(),
		"disable_register": h.cfg.DisableRegister,
	})
}

// SendOTP dispatches an email verification code through the configured local/remote OTP service.
func (h *AuthHandler) SendOTP(c *gin.Context) {
	if !h.otpClient.Enabled() {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "邮箱验证码服务未启用"})
		return
	}
	var req struct {
		Email   string `json:"email" binding:"required"`
		Purpose string `json:"purpose"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "请输入有效的邮箱地址"})
		return
	}
	purpose := strings.ToLower(strings.TrimSpace(req.Purpose))
	if purpose == "" {
		purpose = otp.PurposeRegister
	}
	if !otp.IsValidPurpose(purpose) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "无效的验证码用途"})
		return
	}
	email, err := otp.NormalizeEmail(req.Email)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	switch purpose {
	case otp.PurposeRegister:
		if h.cfg.DisableRegister {
			c.JSON(http.StatusForbidden, gin.H{"error": "管理员已关闭公开注册"})
			return
		}
		var exists int
		if err := h.db.QueryRow(`SELECT COUNT(*) FROM users WHERE LOWER(email) = LOWER(?)`, email).Scan(&exists); err == nil && exists > 0 {
			c.JSON(http.StatusConflict, gin.H{"error": "该邮箱已被注册"})
			return
		}
	case otp.PurposeBindEmail:
		claims, ok := middleware.CurrentUser(c)
		if !ok {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "请先登录后再绑定邮箱"})
			return
		}
		var exists int
		if err := h.db.QueryRow(`SELECT COUNT(*) FROM users WHERE LOWER(email) = LOWER(?) AND id != ?`, email, claims.UserID).Scan(&exists); err == nil && exists > 0 {
			c.JSON(http.StatusConflict, gin.H{"error": "该邮箱已被其他账号绑定"})
			return
		}
	case otp.PurposeResetPassword:
		var status string
		err := h.db.QueryRow(`SELECT status FROM users WHERE LOWER(email) = LOWER(?)`, email).Scan(&status)
		if err != nil {
			c.JSON(http.StatusNotFound, gin.H{"error": "该邮箱未绑定任何账号"})
			return
		}
		if status == "disabled" {
			c.JSON(http.StatusForbidden, gin.H{"error": "该账号已被管理员禁用"})
			return
		}
	}

	cooldownSec, err := h.otpClient.Send(c.Request.Context(), email, purpose)
	if err != nil {
		if errors.Is(err, otp.ErrCooldown) {
			c.JSON(http.StatusTooManyRequests, gin.H{
				"error":        "发送过于频繁，请稍后再试",
				"retry_after":  cooldownSec,
			})
			return
		}
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"ok":           true,
		"cooldown_sec": cooldownSec,
	})
}

func (h *AuthHandler) Register(c *gin.Context) {
	if h.cfg.DisableRegister {
		c.JSON(http.StatusForbidden, gin.H{"error": "管理员已关闭公开注册"})
		return
	}
	var req struct {
		Username string `json:"username" binding:"required"`
		Password string `json:"password" binding:"required"`
		Email    string `json:"email"`
		OTPCode  string `json:"otp_code"`
		Code     string `json:"code"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "请输入用户名和密码"})
		return
	}
	username := strings.TrimSpace(req.Username)
	if !reValidUsername.MatchString(username) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "用户名仅支持 3~32 位字母、数字或下划线"})
		return
	}
	if len(req.Password) < 6 || len(req.Password) > 72 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "密码长度须为 6~72 字节"})
		return
	}

	var normEmail string
	if strings.TrimSpace(req.Email) != "" || h.otpClient.Enabled() {
		var err error
		normEmail, err = otp.NormalizeEmail(req.Email)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": "请输入有效的邮箱地址"})
			return
		}
	}

	var exists int
	if err := h.db.QueryRow(`SELECT COUNT(*) FROM users WHERE LOWER(username) = LOWER(?)`, username).Scan(&exists); err == nil && exists > 0 {
		c.JSON(http.StatusConflict, gin.H{"error": "用户名已被注册"})
		return
	}
	if normEmail != "" {
		if err := h.db.QueryRow(`SELECT COUNT(*) FROM users WHERE LOWER(email) = LOWER(?)`, normEmail).Scan(&exists); err == nil && exists > 0 {
			c.JSON(http.StatusConflict, gin.H{"error": "该邮箱已被注册"})
			return
		}
	}

	if h.otpClient.Enabled() {
		code := strings.TrimSpace(req.OTPCode)
		if code == "" {
			code = strings.TrimSpace(req.Code)
		}
		if code == "" {
			c.JSON(http.StatusBadRequest, gin.H{"error": "请输入邮箱验证码"})
			return
		}
		valid, err := h.otpClient.Verify(c.Request.Context(), normEmail, otp.PurposeRegister, code)
		if err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
			return
		}
		if !valid {
			c.JSON(http.StatusBadRequest, gin.H{"error": "邮箱验证码无效或已过期"})
			return
		}
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "密码加密失败"})
		return
	}

	now := time.Now().UTC()
	// Hardcode role = 'user' and status = 'active' so callers can never self-escalate
	res, err := h.db.Exec(
		`INSERT INTO users (username, email, password_hash, role, status, created_at) VALUES (?, ?, ?, 'user', 'active', ?)`,
		username, normEmail, string(hash), now,
	)
	if err != nil {
		c.JSON(http.StatusConflict, gin.H{"error": "注册失败，用户名或邮箱可能已存在"})
		return
	}
	uid, _ := res.LastInsertId()
	u := model.User{
		ID:        uid,
		Username:  username,
		Email:     normEmail,
		Role:      "user",
		Status:    "active",
		CreatedAt: now,
	}

	token, err := middleware.GenerateToken(h.cfg.JWTSecret, u.ID, u.Username, u.Role, 1)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "签发令牌失败"})
		return
	}

	c.JSON(http.StatusCreated, gin.H{
		"token": token,
		"user": gin.H{
			"uid":        u.ID,
			"id":         u.ID,
			"username":   u.Username,
			"email":      u.Email,
			"role":       u.Role,
			"status":     u.Status,
			"created_at": u.CreatedAt,
		},
	})
}

func (h *AuthHandler) Login(c *gin.Context) {
	var req struct {
		Username string `json:"username" binding:"required"`
		Password string `json:"password" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "请输入用户名和密码"})
		return
	}

	identifier := strings.TrimSpace(req.Username)
	var u model.User
	var tokenVersion int
	err := h.db.QueryRow(
		`SELECT id, username, COALESCE(email, ''), password_hash, role, status, COALESCE(token_version, 1), created_at FROM users WHERE LOWER(username) = LOWER(?) OR (email != '' AND LOWER(email) = LOWER(?))`,
		identifier, identifier,
	).Scan(&u.ID, &u.Username, &u.Email, &u.PasswordHash, &u.Role, &u.Status, &tokenVersion, &u.CreatedAt)
	if err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "用户名或密码错误"})
		return
	}

	if err := bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(req.Password)); err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "用户名或密码错误"})
		return
	}

	if u.Status == "disabled" {
		c.JSON(http.StatusForbidden, gin.H{"error": "该账号已被管理员禁用"})
		return
	}

	token, err := middleware.GenerateToken(h.cfg.JWTSecret, u.ID, u.Username, u.Role, tokenVersion)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "签发令牌失败"})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"token": token,
		"user": gin.H{
			"uid":        u.ID,
			"id":         u.ID,
			"username":   u.Username,
			"email":      u.Email,
			"role":       u.Role,
			"status":     u.Status,
			"created_at": u.CreatedAt,
		},
	})
}

// ResetPasswordByOTP resets a user's password after verifying an email OTP with purpose="reset_password".
func (h *AuthHandler) ResetPasswordByOTP(c *gin.Context) {
	if !h.otpClient.Enabled() {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "邮箱验证码服务未启用"})
		return
	}
	var req struct {
		Email       string `json:"email" binding:"required"`
		OTPCode     string `json:"otp_code"`
		Code        string `json:"code"`
		NewPassword string `json:"new_password" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "请完整填写邮箱、验证码与新密码"})
		return
	}
	email, err := otp.NormalizeEmail(req.Email)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if len(req.NewPassword) < 6 || len(req.NewPassword) > 72 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "新密码长度须为 6~72 字节"})
		return
	}
	code := strings.TrimSpace(req.OTPCode)
	if code == "" {
		code = strings.TrimSpace(req.Code)
	}
	if code == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "请输入邮箱验证码"})
		return
	}

	var uid int64
	var status string
	if err := h.db.QueryRow(`SELECT id, status FROM users WHERE LOWER(email) = LOWER(?)`, email).Scan(&uid, &status); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "该邮箱未绑定任何账号"})
		return
	}
	if status == "disabled" {
		c.JSON(http.StatusForbidden, gin.H{"error": "该账号已被管理员禁用"})
		return
	}

	valid, err := h.otpClient.Verify(c.Request.Context(), email, otp.PurposeResetPassword, code)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	if !valid {
		c.JSON(http.StatusBadRequest, gin.H{"error": "邮箱验证码无效或已过期"})
		return
	}

	newHash, err := bcrypt.GenerateFromPassword([]byte(req.NewPassword), bcrypt.DefaultCost)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "密码加密失败"})
		return
	}
	if _, err := h.db.Exec(`UPDATE users SET password_hash = ?, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?`, string(newHash), uid); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "更新密码失败"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// BindEmail lets a logged-in user bind or change their verified email address via OTP.
func (h *AuthHandler) BindEmail(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return
	}
	if !h.otpClient.Enabled() {
		c.JSON(http.StatusServiceUnavailable, gin.H{"error": "邮箱验证码服务未启用"})
		return
	}
	var req struct {
		Email   string `json:"email" binding:"required"`
		OTPCode string `json:"otp_code"`
		Code    string `json:"code"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "请输入邮箱与验证码"})
		return
	}
	email, err := otp.NormalizeEmail(req.Email)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	code := strings.TrimSpace(req.OTPCode)
	if code == "" {
		code = strings.TrimSpace(req.Code)
	}
	if code == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "请输入邮箱验证码"})
		return
	}

	var exists int
	if err := h.db.QueryRow(`SELECT COUNT(*) FROM users WHERE LOWER(email) = LOWER(?) AND id != ?`, email, claims.UserID).Scan(&exists); err == nil && exists > 0 {
		c.JSON(http.StatusConflict, gin.H{"error": "该邮箱已被其他账号绑定"})
		return
	}

	valid, err := h.otpClient.Verify(c.Request.Context(), email, otp.PurposeBindEmail, code)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	if !valid {
		c.JSON(http.StatusBadRequest, gin.H{"error": "邮箱验证码无效或已过期"})
		return
	}

	if _, err := h.db.Exec(`UPDATE users SET email = ? WHERE id = ?`, email, claims.UserID); err != nil {
		c.JSON(http.StatusConflict, gin.H{"error": "绑定邮箱失败"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "email": email})
}

func (h *AuthHandler) Me(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return
	}
	var u model.User
	if err := h.db.QueryRow(
		`SELECT id, username, COALESCE(email, ''), role, status, created_at FROM users WHERE id = ?`,
		claims.UserID,
	).Scan(&u.ID, &u.Username, &u.Email, &u.Role, &u.Status, &u.CreatedAt); err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "user not found"})
		return
	}
	if u.Status == "disabled" {
		c.JSON(http.StatusForbidden, gin.H{"error": "该账号已被禁用"})
		return
	}
	c.JSON(http.StatusOK, gin.H{
		"user": gin.H{
			"uid":        u.ID,
			"id":         u.ID,
			"username":   u.Username,
			"email":      u.Email,
			"role":       u.Role,
			"status":     u.Status,
			"created_at": u.CreatedAt,
		},
	})
}

func (h *AuthHandler) ChangePassword(c *gin.Context) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return
	}

	var req struct {
		OldPassword string `json:"old_password" binding:"required"`
		NewPassword string `json:"new_password" binding:"required,min=6"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "old_password and new_password (min 6 chars) are required"})
		return
	}

	if len(req.NewPassword) < 6 || len(req.NewPassword) > 72 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "新密码长度须为 6~72 字节"})
		return
	}

	var hash string
	if err := h.db.QueryRow(`SELECT password_hash FROM users WHERE id = ?`, claims.UserID).Scan(&hash); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "user not found"})
		return
	}
	if err := bcrypt.CompareHashAndPassword([]byte(hash), []byte(req.OldPassword)); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "old password incorrect"})
		return
	}
	newHash, err := bcrypt.GenerateFromPassword([]byte(req.NewPassword), bcrypt.DefaultCost)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "failed to hash password"})
		return
	}
	if _, err := h.db.Exec(`UPDATE users SET password_hash = ?, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?`, string(newHash), claims.UserID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "failed to update password"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// ==================== Admin User Management ====================

func (h *AuthHandler) ListUsers(c *gin.Context) {
	rows, err := h.db.Query(`SELECT id, username, COALESCE(email, ''), role, status, created_at FROM users ORDER BY id ASC`)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()

	items := make([]model.User, 0)
	for rows.Next() {
		var u model.User
		if err := rows.Scan(&u.ID, &u.Username, &u.Email, &u.Role, &u.Status, &u.CreatedAt); err == nil {
			items = append(items, u)
		}
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *AuthHandler) UpdateUserStatus(c *gin.Context) {
	targetID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || targetID <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "无效用户 ID"})
		return
	}
	claims, _ := middleware.CurrentUser(c)
	if claims != nil && targetID == claims.UserID {
		c.JSON(http.StatusBadRequest, gin.H{"error": "不能禁用当前登录的管理员账号"})
		return
	}
	var req struct {
		Status string `json:"status" binding:"required"` // active | disabled
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	st := strings.ToLower(strings.TrimSpace(req.Status))
	if st != "active" && st != "disabled" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "status 仅支持 active 或 disabled"})
		return
	}
	var role string
	if err := h.db.QueryRow(`SELECT role FROM users WHERE id = ?`, targetID).Scan(&role); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "用户不存在"})
		return
	}
	if role == "admin" && st == "disabled" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "不能禁用管理员账号"})
		return
	}
	if st == "disabled" {
		if _, err := h.db.Exec(`UPDATE users SET status = ?, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?`, st, targetID); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
	} else {
		if _, err := h.db.Exec(`UPDATE users SET status = ? WHERE id = ?`, st, targetID); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "id": targetID, "status": st})
}

func (h *AuthHandler) AdminResetPassword(c *gin.Context) {
	targetID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || targetID <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "无效用户 ID"})
		return
	}
	var req struct {
		NewPassword string `json:"new_password" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "请输入新密码"})
		return
	}
	if len(req.NewPassword) < 6 || len(req.NewPassword) > 72 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "密码长度须为 6~72 字节"})
		return
	}
	var username string
	if err := h.db.QueryRow(`SELECT username FROM users WHERE id = ?`, targetID).Scan(&username); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "用户不存在"})
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(req.NewPassword), bcrypt.DefaultCost)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "密码加密失败"})
		return
	}
	if _, err := h.db.Exec(`UPDATE users SET password_hash = ?, token_version = COALESCE(token_version, 1) + 1 WHERE id = ?`, string(hash), targetID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "id": targetID, "username": username})
}

func (h *AuthHandler) AdminDeleteUser(c *gin.Context) {
	targetID, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || targetID <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "无效用户 ID"})
		return
	}
	claims, _ := middleware.CurrentUser(c)
	if claims != nil && targetID == claims.UserID {
		c.JSON(http.StatusBadRequest, gin.H{"error": "不能删除当前登录的管理员账号"})
		return
	}
	var username, role string
	if err := h.db.QueryRow(`SELECT username, role FROM users WHERE id = ?`, targetID).Scan(&username, &role); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "用户不存在"})
		return
	}
	if role == "admin" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "不能删除管理员账号"})
		return
	}

	tx, err := h.db.Begin()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer tx.Rollback()

	stmts := []struct {
		q    string
		args []any
	}{
		{`DELETE FROM devops_traffic_logs WHERE device_id IN (SELECT id FROM devops_devices WHERE user_id = ?)`, []any{targetID}},
		{`DELETE FROM devops_traffic_bans WHERE device_id IN (SELECT id FROM devops_devices WHERE user_id = ?)`, []any{targetID}},
		{`DELETE FROM devops_bookmarks WHERE user_id = ?`, []any{targetID}},
		{`DELETE FROM devops_tunnels WHERE user_id = ?`, []any{targetID}},
		{`DELETE FROM devops_snippets WHERE user_id = ?`, []any{targetID}},
		{`DELETE FROM devops_credentials WHERE user_id = ?`, []any{targetID}},
		{`DELETE FROM devops_groups WHERE user_id = ?`, []any{targetID}},
		{`DELETE FROM devops_prefs WHERE user_id = ?`, []any{targetID}},
		{`DELETE FROM devops_devices WHERE user_id = ?`, []any{targetID}},
		{`DELETE FROM blog_comments WHERE user_id = ? OR note_slug IN (SELECT slug FROM blog_notes WHERE user_id = ? OR space = ?)`, []any{targetID, targetID, username}},
		{`DELETE FROM blog_notes WHERE user_id = ? OR space = ?`, []any{targetID, username}},
		{`DELETE FROM blog_categories WHERE user_id = ? OR space = ?`, []any{targetID, username}},
		{`DELETE FROM blog_settings WHERE user_id = ? OR key = ? OR key = ?`, []any{targetID, "wall:" + strconv.FormatInt(targetID, 10), "quota:" + username}},
		{`DELETE FROM skills WHERE user_id = ?`, []any{targetID}},
	}
	for _, s := range stmts {
		if _, err := tx.Exec(s.q, s.args...); err != nil && !strings.Contains(strings.ToLower(err.Error()), "no such table") {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
	}

	if _, err := tx.Exec(`DELETE FROM users WHERE id = ?`, targetID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	userUploadDir := filepath.Join(filepath.Dir(h.cfg.DBPath), "blog_uploads", strconv.FormatInt(targetID, 10))
	_ = os.RemoveAll(userUploadDir)

	c.JSON(http.StatusOK, gin.H{"ok": true, "id": targetID, "username": username})
}
