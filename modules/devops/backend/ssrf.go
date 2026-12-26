package backend

import (
	"database/sql"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

func isRestrictedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	return ip.IsLoopback() ||
		ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() ||
		ip.IsUnspecified()
}

// isRestrictedHost blocks loopback, RFC1918 private networks, IPv6 ULA, link-local (including cloud metadata 169.254.169.254),
// and hostnames resolving to any restricted IP. Used to prevent SSRF by non-admin users.
func isRestrictedHost(rawHost string) bool {
	h := strings.ToLower(strings.TrimSpace(rawHost))
	if h == "" {
		return true
	}
	if hostOnly, _, err := net.SplitHostPort(h); err == nil && hostOnly != "" {
		h = hostOnly
	}
	h = strings.Trim(h, "[]")
	if h == "localhost" || strings.HasSuffix(h, ".localhost") || strings.HasSuffix(h, ".local") || strings.HasSuffix(h, ".internal") {
		return true
	}
	if ip := net.ParseIP(h); ip != nil {
		return isRestrictedIP(ip)
	}
	ips, err := net.LookupIP(h)
	if err != nil || len(ips) == 0 {
		// Cannot resolve: do not block public typo hostnames at save time,
		// dial time will fail safely if unresolvable.
		return false
	}
	for _, ip := range ips {
		if isRestrictedIP(ip) {
			return true
		}
	}
	return false
}

func isAdminUserID(db *sql.DB, uid int64) bool {
	if db == nil || uid <= 0 {
		return false
	}
	var role string
	if err := db.QueryRow(`SELECT role FROM users WHERE id = ?`, uid).Scan(&role); err != nil {
		return false
	}
	return role == "admin"
}

func validateProxyJSONForUser(raw string, isAdmin bool) bool {
	if isAdmin || strings.TrimSpace(raw) == "" || strings.TrimSpace(raw) == "{}" {
		return true
	}
	var pcfg ProxyConfig
	if err := json.Unmarshal([]byte(raw), &pcfg); err != nil {
		return true
	}
	if strings.TrimSpace(pcfg.Host) != "" && isRestrictedHost(pcfg.Host) {
		return false
	}
	return true
}

func (h *handler) upgradeWS(c *gin.Context) (*websocket.Conn, error) {
	upgrader := websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool {
			origin := strings.TrimSpace(r.Header.Get("Origin"))
			if origin == "" {
				return true
			}
			u, err := url.Parse(origin)
			if err != nil || u.Host == "" {
				return false
			}
			if strings.EqualFold(u.Host, r.Host) {
				return true
			}
			for _, allowed := range h.allowedOrigins {
				if strings.EqualFold(strings.TrimRight(allowed, "/"), strings.TrimRight(origin, "/")) {
					return true
				}
			}
			return false
		},
	}
	return upgrader.Upgrade(c.Writer, c.Request, nil)
}
