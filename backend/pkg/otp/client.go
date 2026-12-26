package otp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/mail"
	"regexp"
	"strings"
	"sync"
	"time"
)

const (
	PurposeRegister      = "register"
	PurposeResetPassword = "reset_password"
	PurposeBindEmail     = "bind_email"
)

var (
	reSimpleEmail = regexp.MustCompile(`^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$`)
	ErrNotEnabled = errors.New("邮箱验证码服务未启用")
	ErrCooldown   = errors.New("发送过于频繁，请稍后再试")
)

// Client calls the local / remote Mail OTP HTTP API:
//   - POST {OTP_BASE}/v1/otp/send   {"email": "...", "purpose": "..."}
//   - POST {OTP_BASE}/v1/otp/verify {"email": "...", "purpose": "...", "code": "..."}
// Authenticated via "Authorization: Bearer {OTP_KEY}".
type Client struct {
	baseURL    string
	apiKey     string
	httpClient *http.Client
	cooldown   time.Duration

	mu       sync.Mutex
	lastSent map[string]time.Time
}

func NewClient(baseURL, apiKey string) *Client {
	return &Client{
		baseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		apiKey:  strings.TrimSpace(apiKey),
		httpClient: &http.Client{
			Timeout: 15 * time.Second,
		},
		cooldown: 60 * time.Second,
		lastSent: make(map[string]time.Time),
	}
}

func (c *Client) Enabled() bool {
	return c != nil && c.baseURL != "" && c.apiKey != ""
}

func NormalizeEmail(raw string) (string, error) {
	email := strings.ToLower(strings.TrimSpace(raw))
	if len(email) < 5 || len(email) > 128 {
		return "", errors.New("邮箱格式不正确")
	}
	parsed, err := mail.ParseAddress(email)
	if err != nil || strings.ToLower(parsed.Address) != email || !reSimpleEmail.MatchString(email) {
		return "", errors.New("邮箱格式不正确")
	}
	return email, nil
}

func IsValidPurpose(purpose string) bool {
	switch purpose {
	case PurposeRegister, PurposeResetPassword, PurposeBindEmail:
		return true
	default:
		return false
	}
}

const maxCooldownEntries = 4096

// reserveCooldown checks and reserves the per-(email, purpose) send cooldown window.
func (c *Client) reserveCooldown(email, purpose string) (time.Duration, bool) {
	key := purpose + ":" + email
	now := time.Now()

	c.mu.Lock()
	defer c.mu.Unlock()

	if prev, ok := c.lastSent[key]; ok {
		if elapsed := now.Sub(prev); elapsed < c.cooldown {
			return c.cooldown - elapsed, false
		}
	}
	if len(c.lastSent) >= maxCooldownEntries {
		for k, ts := range c.lastSent {
			if now.Sub(ts) >= c.cooldown {
				delete(c.lastSent, k)
			}
		}
		if len(c.lastSent) >= maxCooldownEntries {
			return c.cooldown, false
		}
	}
	c.lastSent[key] = now
	return 0, true
}

func (c *Client) releaseCooldown(email, purpose string) {
	c.mu.Lock()
	delete(c.lastSent, purpose+":"+email)
	c.mu.Unlock()
}

func (c *Client) doRequest(ctx context.Context, path string, payload map[string]any) (map[string]any, int, error) {
	if !c.Enabled() {
		return nil, 0, ErrNotEnabled
	}
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return nil, 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Authorization", "Bearer "+c.apiKey)
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, 0, fmt.Errorf("连接邮箱验证码服务失败: %w", err)
	}
	defer resp.Body.Close()

	rawResp, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, resp.StatusCode, fmt.Errorf("读取验证码服务响应失败: %w", err)
	}

	var decoded map[string]any
	if len(bytes.TrimSpace(rawResp)) > 0 {
		_ = json.Unmarshal(rawResp, &decoded)
	}
	if decoded == nil {
		decoded = map[string]any{}
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := extractUpstreamError(decoded, string(bytes.TrimSpace(rawResp)))
		if msg == "" {
			msg = fmt.Sprintf("HTTP %d", resp.StatusCode)
		}
		return decoded, resp.StatusCode, fmt.Errorf("邮箱验证码服务返回错误: %s", msg)
	}
	return decoded, resp.StatusCode, nil
}

func extractUpstreamError(m map[string]any, fallback string) string {
	for _, key := range []string{"error", "detail", "message", "msg"} {
		if v, ok := m[key]; ok {
			if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
	}
	if len(fallback) > 160 {
		fallback = fallback[:160]
	}
	return fallback
}

// Send dispatches an email verification code via POST /v1/otp/send.
func (c *Client) Send(ctx context.Context, email, purpose string) (int, error) {
	if !c.Enabled() {
		return 0, ErrNotEnabled
	}
	normEmail, err := NormalizeEmail(email)
	if err != nil {
		return 0, err
	}
	if !IsValidPurpose(purpose) {
		return 0, errors.New("无效的验证码用途")
	}
	if wait, ok := c.reserveCooldown(normEmail, purpose); !ok {
		return int(wait.Seconds()) + 1, ErrCooldown
	}

	_, status, err := c.doRequest(ctx, "/v1/otp/send", map[string]any{
		"email":   normEmail,
		"purpose": purpose,
	})
	if err != nil {
		// Preserve local cooldown on upstream 429 so callers cannot hammer upstream
		if status != http.StatusTooManyRequests {
			c.releaseCooldown(normEmail, purpose)
		}
		return 0, err
	}
	return int(c.cooldown.Seconds()), nil
}

// Verify checks an email verification code via POST /v1/otp/verify and inspects res["valid"] == true.
func (c *Client) Verify(ctx context.Context, email, purpose, code string) (bool, error) {
	if !c.Enabled() {
		return false, ErrNotEnabled
	}
	normEmail, err := NormalizeEmail(email)
	if err != nil {
		return false, err
	}
	if !IsValidPurpose(purpose) {
		return false, errors.New("无效的验证码用途")
	}
	trimmedCode := strings.TrimSpace(code)
	if len(trimmedCode) < 4 || len(trimmedCode) > 16 {
		return false, nil
	}

	res, status, err := c.doRequest(ctx, "/v1/otp/verify", map[string]any{
		"email":   normEmail,
		"purpose": purpose,
		"code":    trimmedCode,
	})
	if err != nil {
		// Treat upstream 400/422 verification rejection as invalid/expired OTP rather than 502
		if status == http.StatusBadRequest || status == http.StatusUnprocessableEntity {
			return false, nil
		}
		return false, err
	}
	valid, _ := res["valid"].(bool)
	return valid, nil
}
