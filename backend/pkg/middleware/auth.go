package middleware

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
)

type Claims struct {
	UserID       int64  `json:"uid"`
	Username     string `json:"username"`
	Role         string `json:"role"`
	TokenVersion int    `json:"tv,omitempty"`
	jwt.RegisteredClaims
}

func GenerateToken(secret string, userID int64, username, role string, tokenVersion ...int) (string, error) {
	tv := 1
	if len(tokenVersion) > 0 && tokenVersion[0] > 0 {
		tv = tokenVersion[0]
	}
	claims := Claims{
		UserID:       userID,
		Username:     username,
		Role:         role,
		TokenVersion: tv,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(7 * 24 * time.Hour)),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString([]byte(secret))
}

func ParseToken(secret, tokenStr string) (*Claims, error) {
	token, err := jwt.ParseWithClaims(
		tokenStr,
		&Claims{},
		func(t *jwt.Token) (any, error) {
			return []byte(secret), nil
		},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
	)
	if err != nil {
		return nil, err
	}
	if claims, ok := token.Claims.(*Claims); ok && token.Valid {
		return claims, nil
	}
	return nil, jwt.ErrTokenInvalidClaims
}

func allowQueryToken(c *gin.Context) bool {
	if strings.EqualFold(c.GetHeader("Upgrade"), "websocket") {
		return true
	}
	p := c.Request.URL.Path
	// Only allow ?token= on EventSource/SSE and direct file download routes where browsers cannot send Authorization headers
	return strings.HasSuffix(p, "/net/ping") ||
		strings.HasSuffix(p, "/files/download") ||
		strings.Contains(p, "/ws/")
}

func ExtractToken(c *gin.Context) string {
	authHeader := c.GetHeader("Authorization")
	if strings.HasPrefix(authHeader, "Bearer ") {
		return strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
	}
	if allowQueryToken(c) {
		if q := strings.TrimSpace(c.Query("token")); q != "" {
			return q
		}
	}
	if cookie, err := c.Cookie("hub_token"); err == nil && cookie != "" {
		return cookie
	}
	return ""
}

func verifyActiveUser(db *sql.DB, claims *Claims) (int, string, bool) {
	if db == nil || claims == nil {
		return 0, "", true
	}
	var role, status string
	var tokenVersion int
	err := db.QueryRow(`SELECT role, status, COALESCE(token_version, 1) FROM users WHERE id = ?`, claims.UserID).Scan(&role, &status, &tokenVersion)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return http.StatusUnauthorized, "账号不存在或已被删除", false
		}
		return http.StatusInternalServerError, "校验账号状态失败，请稍后重试", false
	}
	if status == "disabled" {
		return http.StatusForbidden, "该账号已被管理员禁用", false
	}
	if tokenVersion <= 0 {
		tokenVersion = 1
	}
	claimTV := claims.TokenVersion
	if claimTV <= 0 {
		claimTV = 1
	}
	if claimTV != tokenVersion {
		return http.StatusUnauthorized, "登录状态已失效，请重新登录", false
	}
	claims.Role = role
	return 0, "", true
}

func RequireAuth(secret string, db ...*sql.DB) gin.HandlerFunc {
	var conn *sql.DB
	if len(db) > 0 {
		conn = db[0]
	}
	return func(c *gin.Context) {
		tokenStr := ExtractToken(c)
		if tokenStr == "" {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
			return
		}
		claims, err := ParseToken(secret, tokenStr)
		if err != nil {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "invalid token"})
			return
		}
		if code, msg, ok := verifyActiveUser(conn, claims); !ok {
			c.AbortWithStatusJSON(code, gin.H{"error": msg})
			return
		}
		c.Set("user", claims)
		c.Next()
	}
}

func OptionalAuth(secret string, db ...*sql.DB) gin.HandlerFunc {
	var conn *sql.DB
	if len(db) > 0 {
		conn = db[0]
	}
	return func(c *gin.Context) {
		if tokenStr := ExtractToken(c); tokenStr != "" {
			if claims, err := ParseToken(secret, tokenStr); err == nil {
				if _, _, ok := verifyActiveUser(conn, claims); ok {
					c.Set("user", claims)
				}
			}
		}
		c.Next()
	}
}

func CurrentUser(c *gin.Context) (*Claims, bool) {
	val, exists := c.Get("user")
	if !exists {
		return nil, false
	}
	claims, ok := val.(*Claims)
	if !ok || claims == nil {
		return nil, false
	}
	return claims, true
}

func RequireAdmin() gin.HandlerFunc {
	return func(c *gin.Context) {
		claims, ok := CurrentUser(c)
		if !ok {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
			return
		}
		if claims.Role != "admin" {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": "仅管理员可访问此功能"})
			return
		}
		c.Next()
	}
}
