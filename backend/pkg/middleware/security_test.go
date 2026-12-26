package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestTrustedClientIPIgnoresSpoofedCFHeaderByDefault(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Setenv("TRUST_CF_HEADER", "")

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.RemoteAddr = "127.0.0.1:54321"
	req.Header.Set("CF-Connecting-IP", "1.2.3.4")
	req.Header.Set("X-Real-IP", "8.8.8.8")
	c.Request = req

	if got := TrustedClientIP(c); got != "8.8.8.8" {
		t.Fatalf("TrustedClientIP = %q, want 8.8.8.8 (CF header must be ignored unless TRUST_CF_HEADER=1)", got)
	}

	t.Setenv("TRUST_CF_HEADER", "true")
	if got := TrustedClientIP(c); got != "1.2.3.4" {
		t.Fatalf("TrustedClientIP with TRUST_CF_HEADER=true = %q, want 1.2.3.4", got)
	}
}

func TestExtractTokenQueryRestrictedToSafeRoutes(t *testing.T) {
	gin.SetMode(gin.TestMode)

	w1 := httptest.NewRecorder()
	c1, _ := gin.CreateTestContext(w1)
	c1.Request = httptest.NewRequest(http.MethodGet, "/api/auth/me?token=leaked-jwt", nil)
	if got := ExtractToken(c1); got != "" {
		t.Fatalf("normal REST route should reject ?token=, got %q", got)
	}

	w2 := httptest.NewRecorder()
	c2, _ := gin.CreateTestContext(w2)
	c2.Request = httptest.NewRequest(http.MethodGet, "/api/devops/net/ping?token=sse-jwt", nil)
	if got := ExtractToken(c2); got != "sse-jwt" {
		t.Fatalf("SSE ping route should accept ?token=, got %q", got)
	}
}
