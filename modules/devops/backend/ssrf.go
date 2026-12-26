package backend

import (
	"database/sql"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

var extraRestrictedCIDRs []*net.IPNet

func init() {
	for _, cidr := range []string{
		"0.0.0.0/8",       // "This" network (routes to localhost on Linux)
		"100.64.0.0/10",   // CGNAT & Alibaba Cloud metadata (100.100.100.200)
		"192.0.0.0/24",    // IETF Protocol Assignments
		"198.18.0.0/15",   // Benchmarking
		"240.0.0.0/4",     // Reserved
		"255.255.255.255/32",
		"64:ff9b::/96",    // NAT64
	} {
		if _, ipNet, err := net.ParseCIDR(cidr); err == nil {
			extraRestrictedCIDRs = append(extraRestrictedCIDRs, ipNet)
		}
	}
}

var reAltIPv4Notation = regexp.MustCompile(`^(?:0x[0-9a-f]+|0[0-7]+|[0-9]+(?:\.[0-9]+){0,2})$`)

func isRestrictedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if ip.IsLoopback() ||
		ip.IsPrivate() ||
		ip.IsLinkLocalUnicast() ||
		ip.IsLinkLocalMulticast() ||
		ip.IsMulticast() ||
		ip.IsUnspecified() {
		return true
	}
	for _, n := range extraRestrictedCIDRs {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

// isRestrictedHost blocks loopback, RFC1918 private networks, CGNAT/Alibaba metadata (100.64.0.0/10),
// IPv6 ULA/zone-IDs, link-local (169.254.169.254), alternate IPv4 encodings (127.1, 0x7f000001, 2130706433),
// and hostnames resolving to any restricted IP (or failing to resolve). Used to prevent SSRF by non-admin users.
func isRestrictedHost(rawHost string) bool {
	h := strings.ToLower(strings.TrimSpace(rawHost))
	if h == "" {
		return true
	}
	if hostOnly, _, err := net.SplitHostPort(h); err == nil && hostOnly != "" {
		h = hostOnly
	}
	h = strings.Trim(h, "[]")
	// Strip IPv6 zone identifier (e.g. fe80::1%eth0) before ParseIP
	if pct := strings.IndexByte(h, '%'); pct >= 0 {
		h = h[:pct]
	}
	if h == "" || h == "localhost" || strings.HasSuffix(h, ".localhost") || strings.HasSuffix(h, ".local") || strings.HasSuffix(h, ".internal") {
		return true
	}
	if ip := net.ParseIP(h); ip != nil {
		return isRestrictedIP(ip)
	}
	// Block non-canonical IPv4 encodings (decimal/hex/octal/shorthand like 127.1, 2130706433, 0x7f000001)
	if reAltIPv4Notation.MatchString(h) {
		return true
	}
	ips, err := net.LookupIP(h)
	if err != nil || len(ips) == 0 {
		// Fail closed on unresolvable hostnames to prevent alternate encoding / DNS bypasses
		return true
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
		return false
	}
	host, _ := pcfg.resolvedHostPort()
	if host != "" && isRestrictedHost(host) {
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
