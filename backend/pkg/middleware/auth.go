package middleware

import (
	"database/sql"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
)

type Claims struct {
	UserID   int64  `json:"uid"`
	Username string `json:"username"`
	Role     string `json:"role"`
	jwt.RegisteredClaims
}

func GenerateToken(secret string, userID int64, username, role string) (string, error) {
	claims := Claims{
		UserID:   userID,
		Username: username,
		Role:     role,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(7 * 24 * time.Hour)),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString([]byte(secret))
}

func ParseToken(secret, tokenStr string) (*Claims, error) {
	token, err := jwt.ParseWithClaims(tokenStr, &Claims{}, func(t *jwt.Token) (any, error) {
		return []byte(secret), nil
	})
	if err != nil {
		return nil, err
	}
	if claims, ok := token.Claims.(*Claims); ok && token.Valid {
		return claims, nil
	}
	return nil, jwt.ErrTokenInvalidClaims
}

func extractToken(c *gin.Context) string {
	authHeader := c.GetHeader("Authorization")
	if strings.HasPrefix(authHeader, "Bearer ") {
		return strings.TrimSpace(strings.TrimPrefix(authHeader, "Bearer "))
	}
	if q := strings.TrimSpace(c.Query("token")); q != "" {
		return q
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
	err := db.QueryRow(`SELECT role, status FROM users WHERE id = ?`, claims.UserID).Scan(&role, &status)
	if err != nil {
		return http.StatusUnauthorized, "账号不存在或已被删除", false
	}
	if status == "disabled" {
		return http.StatusForbidden, "该账号已被管理员禁用", false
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
		tokenStr := extractToken(c)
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
		if tokenStr := extractToken(c); tokenStr != "" {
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

func IsAuthenticated(c *gin.Context) bool {
	_, ok := CurrentUser(c)
	return ok
}
