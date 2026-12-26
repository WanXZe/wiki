package backend

import (
	"database/sql"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"personal-hub/backend/pkg/core"
	"personal-hub/backend/pkg/middleware"
)

// ==================== Traffic Log & Per-Device IP Ban Engine ====================

type TrafficLogItem struct {
	ID          int64             `json:"id"`
	DeviceID    int64             `json:"device_id"`
	IP          string            `json:"ip"`
	CountryCode string            `json:"country_code"`
	GeoLocation string            `json:"geo_location"`
	Method      string            `json:"method"`
	URL         string            `json:"url"`
	Status      int               `json:"status"`
	Headers     map[string]string `json:"headers"`
	LatencyMs   int64             `json:"latency_ms"`
	CreatedAt   time.Time         `json:"created_at"`
}

type IPBanItem struct {
	ID          int64      `json:"id"`
	DeviceID    int64      `json:"device_id"`
	IP          string     `json:"ip"`
	Reason      string     `json:"reason"`
	DurationMin int        `json:"duration_min"` // 0 = permanent
	ExpiresAt   *time.Time `json:"expires_at"`
	CreatedAt   time.Time  `json:"created_at"`
}

type geoInfo struct {
	CountryCode string
	Location    string
}

type trafficManager struct {
	db         *sql.DB
	banMu      sync.RWMutex
	bans       map[string]IPBanItem // key: "<deviceID>|<ip>"
	geoMu      sync.RWMutex
	geoMem     map[string]geoInfo
	geoHTTP    *http.Client
	remoteMu   sync.Mutex
	collectors map[int64]*remoteTrafficRunner
	insertCnt  atomic.Int64
}

func banKey(deviceID int64, ip string) string {
	return fmt.Sprintf("%d|%s", deviceID, ip)
}

func newTrafficManager(db *sql.DB) (*trafficManager, error) {
	if err := migrateTrafficTables(db); err != nil {
		return nil, err
	}
	tm := &trafficManager{
		db:         db,
		bans:       make(map[string]IPBanItem),
		geoMem:     make(map[string]geoInfo),
		geoHTTP:    &http.Client{Timeout: 2500 * time.Millisecond},
		collectors: make(map[int64]*remoteTrafficRunner),
	}
	tm.loadBansFromDB()
	tm.loadGeoCacheFromDB()
	return tm, nil
}

func migrateTrafficTables(db *sql.DB) error {
	schema := `
CREATE TABLE IF NOT EXISTS devops_traffic_logs (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	device_id INTEGER NOT NULL DEFAULT 0,
	ip TEXT NOT NULL,
	country_code TEXT NOT NULL DEFAULT '',
	geo_location TEXT NOT NULL DEFAULT '',
	method TEXT NOT NULL DEFAULT 'GET',
	url TEXT NOT NULL,
	status INTEGER NOT NULL DEFAULT 200,
	headers_json TEXT NOT NULL DEFAULT '{}',
	latency_ms INTEGER NOT NULL DEFAULT 0,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_traffic_created ON devops_traffic_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_ip ON devops_traffic_logs(ip);
CREATE INDEX IF NOT EXISTS idx_traffic_status ON devops_traffic_logs(status);

CREATE TABLE IF NOT EXISTS devops_traffic_bans (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	device_id INTEGER NOT NULL DEFAULT 0,
	ip TEXT NOT NULL,
	reason TEXT NOT NULL DEFAULT '',
	duration_min INTEGER NOT NULL DEFAULT 10,
	expires_at DATETIME,
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
	UNIQUE(device_id, ip)
);

CREATE TABLE IF NOT EXISTS devops_ip_geo_cache (
	ip TEXT PRIMARY KEY,
	country_code TEXT NOT NULL DEFAULT '',
	geo_location TEXT NOT NULL DEFAULT '',
	updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`
	if _, err := db.Exec(schema); err != nil {
		return err
	}
	// Safe incremental migration for pre-existing tables
	_, _ = db.Exec(`ALTER TABLE devops_traffic_logs ADD COLUMN device_id INTEGER NOT NULL DEFAULT 0`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_traffic_device ON devops_traffic_logs(device_id, id DESC)`)
	return nil
}

func (tm *trafficManager) loadBansFromDB() {
	rows, err := tm.db.Query(`SELECT id, device_id, ip, reason, duration_min, expires_at, created_at FROM devops_traffic_bans`)
	if err != nil {
		return
	}
	defer rows.Close()
	now := time.Now().UTC()
	tm.banMu.Lock()
	defer tm.banMu.Unlock()
	tm.bans = make(map[string]IPBanItem)
	for rows.Next() {
		var b IPBanItem
		var exp sql.NullTime
		if err := rows.Scan(&b.ID, &b.DeviceID, &b.IP, &b.Reason, &b.DurationMin, &exp, &b.CreatedAt); err == nil {
			if exp.Valid {
				t := exp.Time.UTC()
				if t.Before(now) {
					continue
				}
				b.ExpiresAt = &t
			}
			tm.bans[banKey(b.DeviceID, b.IP)] = b
		}
	}
}

func (tm *trafficManager) loadGeoCacheFromDB() {
	rows, err := tm.db.Query(`SELECT ip, country_code, geo_location FROM devops_ip_geo_cache`)
	if err != nil {
		return
	}
	defer rows.Close()
	tm.geoMu.Lock()
	defer tm.geoMu.Unlock()
	for rows.Next() {
		var ip, cc, loc string
		if err := rows.Scan(&ip, &cc, &loc); err == nil {
			tm.geoMem[ip] = geoInfo{CountryCode: cc, Location: loc}
		}
	}
}

func normalizeIP(raw string) string {
	ip := strings.TrimSpace(raw)
	if idx := strings.Index(ip, ","); idx > 0 {
		ip = strings.TrimSpace(ip[:idx])
	}
	if host, _, err := net.SplitHostPort(ip); err == nil && host != "" {
		ip = host
	}
	ip = strings.TrimPrefix(ip, "::ffff:")
	if ip == "" {
		return ""
	}
	if ip == "::1" {
		return "127.0.0.1"
	}
	return ip
}

func extractClientIP(c *gin.Context) string {
	return middleware.TrustedClientIP(c)
}

func sanitizeURIQuery(rawURI string) string {
	idx := strings.IndexByte(rawURI, '?')
	if idx < 0 {
		return rawURI
	}
	q, err := url.ParseQuery(rawURI[idx+1:])
	if err != nil {
		return rawURI[:idx]
	}
	changed := false
	for _, key := range []string{"token", "access_token", "jwt", "password", "secret", "key"} {
		if q.Has(key) {
			q.Set(key, "***")
			changed = true
		}
	}
	if !changed {
		return rawURI
	}
	return rawURI[:idx+1] + q.Encode()
}

func buildFullRequestURL(c *gin.Context) string {
	scheme := "http"
	if proto := strings.ToLower(strings.TrimSpace(strings.Split(c.GetHeader("X-Forwarded-Proto"), ",")[0])); proto == "http" || proto == "https" {
		scheme = proto
	} else if c.Request.TLS != nil {
		scheme = "https"
	}
	host := c.Request.Host
	if host == "" {
		host = "localhost:8080"
	}
	return fmt.Sprintf("%s://%s%s", scheme, host, sanitizeURIQuery(c.Request.URL.RequestURI()))
}

func isPrivateIP(ipStr string) (bool, string) {
	ip := net.ParseIP(ipStr)
	if ip == nil {
		return true, "未知地址"
	}
	if ip.IsLoopback() {
		return true, "本地回环 (Localhost)"
	}
	if ip.IsPrivate() || ip.IsLinkLocalUnicast() {
		return true, "内网-局域网"
	}
	return false, ""
}

func (tm *trafficManager) resolveGeo(ip string, asyncFallback bool) geoInfo {
	if priv, label := isPrivateIP(ip); priv {
		return geoInfo{CountryCode: "LOCAL", Location: label}
	}
	tm.geoMu.RLock()
	if cached, ok := tm.geoMem[ip]; ok {
		tm.geoMu.RUnlock()
		return cached
	}
	tm.geoMu.RUnlock()

	if asyncFallback {
		go tm.fetchAndCacheGeo(ip)
		return geoInfo{CountryCode: "UN", Location: "解析中..."}
	}
	return tm.fetchAndCacheGeo(ip)
}

func (tm *trafficManager) fetchAndCacheGeo(ip string) geoInfo {
	fallback := geoInfo{CountryCode: "UN", Location: "未知地区"}
	endpoint := fmt.Sprintf("http://ip-api.com/json/%s?lang=zh-CN&fields=status,countryCode,country,regionName,city", url.PathEscape(ip))
	resp, err := tm.geoHTTP.Get(endpoint)
	if err != nil {
		return fallback
	}
	defer resp.Body.Close()

	var payload struct {
		Status      string `json:"status"`
		CountryCode string `json:"countryCode"`
		Country     string `json:"country"`
		RegionName  string `json:"regionName"`
		City        string `json:"city"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil || payload.Status != "success" {
		return fallback
	}
	parts := make([]string, 0, 3)
	if payload.Country != "" {
		parts = append(parts, payload.Country)
	}
	if payload.RegionName != "" && payload.RegionName != payload.Country {
		parts = append(parts, payload.RegionName)
	}
	if payload.City != "" && payload.City != payload.RegionName {
		parts = append(parts, payload.City)
	}
	loc := strings.Join(parts, "-")
	if loc == "" {
		loc = "未知地区"
	}
	cc := strings.ToUpper(strings.TrimSpace(payload.CountryCode))
	if cc == "" {
		cc = "UN"
	}
	info := geoInfo{CountryCode: cc, Location: loc}

	tm.geoMu.Lock()
	tm.geoMem[ip] = info
	tm.geoMu.Unlock()

	_, _ = tm.db.Exec(`
		INSERT INTO devops_ip_geo_cache (ip, country_code, geo_location, updated_at) VALUES (?, ?, ?, ?)
		ON CONFLICT(ip) DO UPDATE SET country_code=excluded.country_code, geo_location=excluded.geo_location, updated_at=excluded.updated_at`,
		ip, cc, loc, time.Now().UTC(),
	)
	_, _ = tm.db.Exec(`UPDATE devops_traffic_logs SET country_code = ?, geo_location = ? WHERE ip = ? AND (geo_location = '解析中...' OR geo_location = '')`, cc, loc, ip)
	return info
}

func (tm *trafficManager) checkBan(deviceID int64, ip string) (IPBanItem, bool) {
	key := banKey(deviceID, ip)
	tm.banMu.RLock()
	b, ok := tm.bans[key]
	tm.banMu.RUnlock()
	if !ok {
		return IPBanItem{}, false
	}
	if b.ExpiresAt != nil && b.ExpiresAt.Before(time.Now().UTC()) {
		tm.banMu.Lock()
		delete(tm.bans, key)
		tm.banMu.Unlock()
		_, _ = tm.db.Exec(`DELETE FROM devops_traffic_bans WHERE device_id = ? AND ip = ?`, deviceID, ip)
		return IPBanItem{}, false
	}
	return b, true
}

func (tm *trafficManager) listActiveBans(deviceID int64) []IPBanItem {
	now := time.Now().UTC()
	var expired []string
	out := make([]IPBanItem, 0)
	tm.banMu.Lock()
	for key, b := range tm.bans {
		if b.DeviceID != deviceID {
			continue
		}
		if b.ExpiresAt != nil && b.ExpiresAt.Before(now) {
			delete(tm.bans, key)
			expired = append(expired, b.IP)
			continue
		}
		out = append(out, b)
	}
	tm.banMu.Unlock()
	for _, ip := range expired {
		_, _ = tm.db.Exec(`DELETE FROM devops_traffic_bans WHERE device_id = ? AND ip = ?`, deviceID, ip)
	}
	return out
}

func collectHeadersMap(h http.Header) map[string]string {
	out := make(map[string]string, len(h))
	for k, vals := range h {
		joined := strings.Join(vals, ", ")
		low := strings.ToLower(k)
		if low == "authorization" || low == "proxy-authorization" || low == "cookie" || low == "set-cookie" {
			joined = "[REDACTED]"
		}
		out[k] = joined
	}
	return out
}

func (tm *trafficManager) recordHit(deviceID int64, ip, method, reqURL string, status int, headers map[string]string, latencyMs int64, at time.Time) {
	geo := tm.resolveGeo(ip, true)
	hb, _ := json.Marshal(headers)
	_, _ = tm.db.Exec(`
		INSERT INTO devops_traffic_logs (device_id, ip, country_code, geo_location, method, url, status, headers_json, latency_ms, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		deviceID, ip, geo.CountryCode, geo.Location, method, reqURL, status, string(hb), latencyMs, at.UTC(),
	)
	// Automatic retention cap: keep latest 50,000 rows so public scanners cannot fill SQLite disk
	if tm.insertCnt.Add(1)%200 == 0 {
		_, _ = tm.db.Exec(`DELETE FROM devops_traffic_logs WHERE id <= (SELECT id FROM devops_traffic_logs ORDER BY id DESC LIMIT 1 OFFSET 50000)`)
	}
}

// Middleware intercepts local site requests (device_id = 0) to enforce local bans and log full URLs.
func (tm *trafficManager) middleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		path := c.Request.URL.Path
		if c.Request.Method == http.MethodOptions {
			c.Next()
			return
		}

		isTrafficAdminAPI := strings.HasPrefix(path, "/api/devops/traffic/logs") ||
			strings.HasPrefix(path, "/api/devops/traffic/bans") ||
			strings.HasPrefix(path, "/api/devops/traffic/export") ||
			strings.HasPrefix(path, "/api/devops/traffic/sync-remote")
		isAuthAPI := strings.HasPrefix(path, "/api/auth/")
		isHealth := path == "/api/health"

		ip := extractClientIP(c)
		headers := collectHeadersMap(c.Request.Header)
		if c.Request.Host != "" {
			headers["Host"] = c.Request.Host
		}
		fullURL := buildFullRequestURL(c)
		start := time.Now()

		// Enforce local (device_id = 0) active IP ban
		if !isTrafficAdminAPI && !isAuthAPI && !isHealth {
			if ban, banned := tm.checkBan(0, ip); banned {
				c.AbortWithStatusJSON(http.StatusForbidden, gin.H{
					"error":      fmt.Sprintf("IP %s 已被封禁", ip),
					"reason":     ban.Reason,
					"expires_at": ban.ExpiresAt,
				})
				go tm.recordHit(0, ip, c.Request.Method, fullURL, http.StatusForbidden, headers, time.Since(start).Milliseconds(), time.Now())
				return
			}
		}

		c.Next()

		if isTrafficAdminAPI || path == "/api/devops/traffic/beacon" || strings.Contains(path, "/ws/") {
			return
		}

		status := c.Writer.Status()
		latency := time.Since(start).Milliseconds()
		go tm.recordHit(0, ip, c.Request.Method, fullURL, status, headers, latency, time.Now())
	}
}

// ==================== Route Registration ====================

func (h *handler) registerTraffic(app *core.App) error {
	tm, err := newTrafficManager(app.DB)
	if err != nil {
		return err
	}
	h.traffic = tm
	app.AddGlobalMiddleware(tm.middleware())

	app.Public.POST("/devops/traffic/beacon", h.trafficBeacon)

	g := app.User.Group("/devops/traffic")
	g.GET("/logs", h.listTrafficLogs)
	g.DELETE("/logs", h.clearTrafficLogs)
	g.GET("/export", h.exportTrafficLogs)
	g.GET("/bans", h.listIPBans)
	g.POST("/bans", h.banIP)
	g.POST("/bans/batch", h.batchBanIPs)
	g.DELETE("/bans/:ip", h.unbanIP)
	g.POST("/sync-remote/:id", h.syncRemoteNginxLogs)
	g.POST("/collector/stop", h.stopRemoteTrafficCollector)
	return nil
}

func (h *handler) stopRemoteTrafficCollector(c *gin.Context) {
	deviceID := parseDeviceIDQuery(c)
	if _, ok := h.requireDeviceOrHostAdmin(c, deviceID); !ok {
		return
	}
	if deviceID > 0 {
		h.stopRemoteCollector(deviceID)
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// ==================== HTTP Handlers ====================

func (h *handler) trafficBeacon(c *gin.Context) {
	var req struct {
		URL    string `json:"url"`
		Status int    `json:"status"`
	}
	_ = c.ShouldBindJSON(&req)
	targetURL := strings.TrimSpace(req.URL)
	if targetURL == "" || strings.Contains(targetURL, "/devops/traffic") {
		c.JSON(http.StatusOK, gin.H{"ok": true})
		return
	}
	// Ensure full URL format even if client sent relative path
	if !strings.HasPrefix(targetURL, "http://") && !strings.HasPrefix(targetURL, "https://") {
		origin := strings.TrimRight(c.GetHeader("Origin"), "/")
		if origin == "" {
			origin = "http://localhost:3001"
		}
		if !strings.HasPrefix(targetURL, "/") {
			targetURL = "/" + targetURL
		}
		targetURL = origin + targetURL
	}
	ip := extractClientIP(c)
	headers := collectHeadersMap(c.Request.Header)
	if c.Request.Host != "" {
		headers["Host"] = c.Request.Host
	}
	status := req.Status
	if status <= 0 {
		status = http.StatusOK
	}
	if _, banned := h.traffic.checkBan(0, ip); banned {
		status = http.StatusForbidden
	}
	go h.traffic.recordHit(0, ip, "GET", targetURL, status, headers, 1, time.Now())
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func parseDeviceIDQuery(c *gin.Context) int64 {
	raw := strings.TrimSpace(c.DefaultQuery("device_id", "0"))
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id < 0 {
		return 0
	}
	return id
}

func buildTrafficFilterWhere(c *gin.Context, deviceID int64) (string, []any) {
	conds := []string{`device_id = ?`}
	args := []any{deviceID}

	if ip := strings.TrimSpace(c.Query("ip")); ip != "" {
		conds = append(conds, `ip LIKE ?`)
		args = append(args, "%"+ip+"%")
	}
	if geo := strings.TrimSpace(c.Query("geo")); geo != "" {
		conds = append(conds, `(geo_location LIKE ? OR country_code LIKE ?)`)
		args = append(args, "%"+geo+"%", "%"+geo+"%")
	}
	if u := strings.TrimSpace(c.Query("url")); u != "" {
		conds = append(conds, `url LIKE ?`)
		args = append(args, "%"+u+"%")
	}
	if method := strings.ToUpper(strings.TrimSpace(c.Query("method"))); method != "" && method != "ALL" {
		conds = append(conds, `method = ?`)
		args = append(args, method)
	}
	if st := strings.ToLower(strings.TrimSpace(c.Query("status"))); st != "" && st != "all" {
		switch st {
		case "2xx":
			conds = append(conds, `status >= 200 AND status < 300`)
		case "3xx":
			conds = append(conds, `status >= 300 AND status < 400`)
		case "4xx":
			conds = append(conds, `status >= 400 AND status < 500`)
		case "5xx":
			conds = append(conds, `status >= 500 AND status < 600`)
		default:
			if code, err := strconv.Atoi(st); err == nil {
				conds = append(conds, `status = ?`)
				args = append(args, code)
			}
		}
	}
	if hq := strings.TrimSpace(c.Query("header_q")); hq != "" {
		conds = append(conds, `headers_json LIKE ?`)
		args = append(args, "%"+hq+"%")
	}
	if start := strings.TrimSpace(c.Query("start_time")); start != "" {
		conds = append(conds, `created_at >= ?`)
		args = append(args, start)
	}
	if end := strings.TrimSpace(c.Query("end_time")); end != "" {
		conds = append(conds, `created_at <= ?`)
		args = append(args, end)
	}

	return " WHERE " + strings.Join(conds, " AND "), args
}

func (h *handler) listTrafficLogs(c *gin.Context) {
	deviceID := parseDeviceIDQuery(c)
	dev, ok := h.requireDeviceOrHostAdmin(c, deviceID)
	if !ok {
		return
	}

	var collectorSnap *RemoteCollectorSnapshot
	if deviceID > 0 {
		if c.Query("live") == "1" && dev != nil {
			snap := h.ensureRemoteCollector(dev, c.DefaultQuery("mode", "auto"), c.Query("log_path"))
			collectorSnap = &snap
		} else {
			collectorSnap = h.getRemoteCollectorSnapshot(deviceID)
		}
	}

	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	if page < 1 {
		page = 1
	}
	pageSize, _ := strconv.Atoi(c.DefaultQuery("page_size", "20"))
	if pageSize < 1 {
		pageSize = 20
	}
	if pageSize > 200 {
		pageSize = 200
	}

	where, args := buildTrafficFilterWhere(c, deviceID)

	var total int64
	if err := h.db.QueryRow(`SELECT COUNT(*) FROM devops_traffic_logs`+where, args...).Scan(&total); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	offset := (page - 1) * pageSize
	queryArgs := append(append([]any{}, args...), pageSize, offset)
	rows, err := h.db.Query(
		`SELECT id, device_id, ip, country_code, geo_location, method, url, status, headers_json, latency_ms, created_at
		 FROM devops_traffic_logs`+where+` ORDER BY id DESC LIMIT ? OFFSET ?`,
		queryArgs...,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()

	items := make([]TrafficLogItem, 0, pageSize)
	for rows.Next() {
		var it TrafficLogItem
		var headersRaw string
		if err := rows.Scan(&it.ID, &it.DeviceID, &it.IP, &it.CountryCode, &it.GeoLocation, &it.Method, &it.URL, &it.Status, &headersRaw, &it.LatencyMs, &it.CreatedAt); err == nil {
			hdrMap := map[string]string{}
			_ = json.Unmarshal([]byte(headersRaw), &hdrMap)
			it.Headers = hdrMap
			items = append(items, it)
		}
	}

	totalPages := int((total + int64(pageSize) - 1) / int64(pageSize))
	if totalPages < 1 {
		totalPages = 1
	}

	activeBans := h.traffic.listActiveBans(deviceID)
	bannedMap := make(map[string]IPBanItem, len(activeBans))
	for _, b := range activeBans {
		bannedMap[b.IP] = b
	}

	c.JSON(http.StatusOK, gin.H{
		"device_id":         deviceID,
		"items":             items,
		"total":             total,
		"page":              page,
		"page_size":         pageSize,
		"total_pages":       totalPages,
		"active_bans_count": len(activeBans),
		"banned_map":        bannedMap,
		"collector":         collectorSnap,
	})
}

func (h *handler) clearTrafficLogs(c *gin.Context) {
	deviceID := parseDeviceIDQuery(c)
	if _, ok := h.requireDeviceOrHostAdmin(c, deviceID); !ok {
		return
	}
	_, err := h.db.Exec(`DELETE FROM devops_traffic_logs WHERE device_id = ?`, deviceID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) exportTrafficLogs(c *gin.Context) {
	deviceID := parseDeviceIDQuery(c)
	if _, ok := h.requireDeviceOrHostAdmin(c, deviceID); !ok {
		return
	}
	format := strings.ToLower(c.DefaultQuery("format", "csv"))
	where, args := buildTrafficFilterWhere(c, deviceID)

	rows, err := h.db.Query(
		`SELECT id, device_id, ip, country_code, geo_location, method, url, status, headers_json, latency_ms, created_at
		 FROM devops_traffic_logs`+where+` ORDER BY id DESC LIMIT 5000`,
		args...,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()

	items := make([]TrafficLogItem, 0)
	for rows.Next() {
		var it TrafficLogItem
		var headersRaw string
		if err := rows.Scan(&it.ID, &it.DeviceID, &it.IP, &it.CountryCode, &it.GeoLocation, &it.Method, &it.URL, &it.Status, &headersRaw, &it.LatencyMs, &it.CreatedAt); err == nil {
			hdrMap := map[string]string{}
			_ = json.Unmarshal([]byte(headersRaw), &hdrMap)
			it.Headers = hdrMap
			items = append(items, it)
		}
	}

	ts := time.Now().Format("20060102-150405")
	if format == "json" {
		c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="traffic-dev%d-%s.json"`, deviceID, ts))
		c.JSON(http.StatusOK, gin.H{"device_id": deviceID, "exported_at": time.Now().UTC(), "total": len(items), "items": items})
		return
	}

	c.Header("Content-Type", "text/csv; charset=utf-8")
	c.Header("Content-Disposition", fmt.Sprintf(`attachment; filename="traffic-dev%d-%s.csv"`, deviceID, ts))
	_, _ = c.Writer.Write([]byte{0xEF, 0xBB, 0xBF})
	w := csv.NewWriter(c.Writer)
	_ = w.Write([]string{"ID", "设备ID", "时间", "请求IP", "国家/地区码", "IP物理地址", "方法", "完整请求URL", "访问状态", "耗时(ms)", "请求头(Headers JSON)"})
	csvSafe := func(s string) string {
		if len(s) > 0 {
			switch s[0] {
			case '=', '+', '-', '@', '\t', '\r':
				return "'" + s
			}
		}
		return s
	}
	for _, it := range items {
		hb, _ := json.Marshal(it.Headers)
		_ = w.Write([]string{
			strconv.FormatInt(it.ID, 10),
			strconv.FormatInt(it.DeviceID, 10),
			it.CreatedAt.Local().Format("2006-01-02 15:04:05"),
			csvSafe(it.IP),
			csvSafe(it.CountryCode),
			csvSafe(it.GeoLocation),
			csvSafe(it.Method),
			csvSafe(it.URL),
			strconv.Itoa(it.Status),
			strconv.FormatInt(it.LatencyMs, 10),
			csvSafe(string(hb)),
		})
	}
	w.Flush()
}

func (h *handler) listIPBans(c *gin.Context) {
	deviceID := parseDeviceIDQuery(c)
	if _, ok := h.requireDeviceOrHostAdmin(c, deviceID); !ok {
		return
	}
	items := h.traffic.listActiveBans(deviceID)
	c.JSON(http.StatusOK, gin.H{"device_id": deviceID, "items": items})
}

func (h *handler) applyRemoteIPBan(dev *Device, ip string, ban bool) error {
	parsed := net.ParseIP(ip)
	if parsed == nil {
		return fmt.Errorf("无效 IP: %s", ip)
	}
	iptCmd := "iptables"
	fam := "ipv4"
	if parsed.To4() == nil {
		iptCmd = "ip6tables"
		fam = "ipv6"
	}
	var cmd string
	if ban {
		cmd = fmt.Sprintf(
			`sh -c 'if command -v ufw >/dev/null 2>&1; then ufw insert 1 deny from %s; elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then firewall-cmd --add-rich-rule="rule family=%s source address=%s drop"; elif command -v %s >/dev/null 2>&1; then %s -C INPUT -s %s -j DROP 2>/dev/null || %s -I INPUT -s %s -j DROP; else echo "__NO_FW__"; exit 1; fi'`,
			ip, fam, ip, iptCmd, iptCmd, ip, iptCmd, ip,
		)
	} else {
		cmd = fmt.Sprintf(
			`sh -c 'if command -v ufw >/dev/null 2>&1; then ufw delete deny from %s 2>/dev/null; elif command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then firewall-cmd --remove-rich-rule="rule family=%s source address=%s drop" 2>/dev/null; elif command -v %s >/dev/null 2>&1; then %s -D INPUT -s %s -j DROP 2>/dev/null; fi; true'`,
			ip, fam, ip, iptCmd, iptCmd, ip,
		)
	}
	out, err := h.runSSHCommandAdv(dev, cmd, 10*time.Second)
	if err != nil {
		if strings.Contains(out, "__NO_FW__") {
			return fmt.Errorf("远端未检测到可用防火墙工具（ufw/firewalld/%s）", iptCmd)
		}
		return err
	}
	return nil
}

func (h *handler) banIP(c *gin.Context) {
	var req struct {
		DeviceID    int64  `json:"device_id"`
		IP          string `json:"ip" binding:"required"`
		DurationMin *int   `json:"duration_min"` // nil -> default 10 min; 0 -> permanent
		Reason      string `json:"reason"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	ip := normalizeIP(req.IP)
	if net.ParseIP(ip) == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "无效的 IP 地址"})
		return
	}
	if req.DeviceID < 0 {
		req.DeviceID = 0
	}
	dev, ok := h.requireDeviceOrHostAdmin(c, req.DeviceID)
	if !ok {
		return
	}

	dur := 10
	if req.DurationMin != nil {
		dur = *req.DurationMin
	}
	if dur < 0 {
		dur = 10
	}

	now := time.Now().UTC()
	var exp *time.Time
	var expVal any = nil
	if dur > 0 {
		t := now.Add(time.Duration(dur) * time.Minute)
		exp = &t
		expVal = t
	}
	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		reason = "流量日志一键封禁"
	}

	_, err := h.db.Exec(`
		INSERT INTO devops_traffic_bans (device_id, ip, reason, duration_min, expires_at, created_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(device_id, ip) DO UPDATE SET reason=excluded.reason, duration_min=excluded.duration_min, expires_at=excluded.expires_at, created_at=excluded.created_at`,
		req.DeviceID, ip, reason, dur, expVal, now,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	var id int64
	_ = h.db.QueryRow(`SELECT id FROM devops_traffic_bans WHERE device_id = ? AND ip = ?`, req.DeviceID, ip).Scan(&id)
	item := IPBanItem{
		ID:          id,
		DeviceID:    req.DeviceID,
		IP:          ip,
		Reason:      reason,
		DurationMin: dur,
		ExpiresAt:   exp,
		CreatedAt:   now,
	}

	h.traffic.banMu.Lock()
	h.traffic.bans[banKey(req.DeviceID, ip)] = item
	h.traffic.banMu.Unlock()

	remoteMsg := ""
	if req.DeviceID > 0 && dev != nil {
		if err := h.applyRemoteIPBan(dev, ip, true); err != nil {
			remoteMsg = "（远端防火墙下发失败: " + err.Error() + "）"
		} else {
			remoteMsg = fmt.Sprintf("（已写入 %s 防火墙拦截规则）", dev.Name)
			if dur > 0 {
				devCopy := *dev
				ipCopy := ip
				devID := req.DeviceID
				time.AfterFunc(time.Duration(dur)*time.Minute, func() {
					// Only auto-unban on remote if ban has expired
					if _, stillBanned := h.traffic.checkBan(devID, ipCopy); !stillBanned {
						_ = h.applyRemoteIPBan(&devCopy, ipCopy, false)
					}
				})
			}
		}
	}

	c.JSON(http.StatusOK, gin.H{"ok": true, "item": item, "remote_msg": remoteMsg})
}

func (h *handler) batchBanIPs(c *gin.Context) {
	var req struct {
		DeviceID    int64    `json:"device_id"`
		IPs         []string `json:"ips" binding:"required"`
		DurationMin *int     `json:"duration_min"` // nil -> default 10 min; 0 -> permanent
		Reason      string   `json:"reason"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if req.DeviceID < 0 {
		req.DeviceID = 0
	}
	dev, ok := h.requireDeviceOrHostAdmin(c, req.DeviceID)
	if !ok {
		return
	}
	dur := 10
	if req.DurationMin != nil {
		dur = *req.DurationMin
	}
	if dur < 0 {
		dur = 10
	}
	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		reason = "流量日志批量封禁"
	}

	// Normalize, split any comma/whitespace entries, deduplicate & validate
	seen := make(map[string]bool)
	validIPs := make([]string, 0, len(req.IPs))
	invalidIPs := make([]string, 0)
	for _, raw := range req.IPs {
		for _, tok := range strings.FieldsFunc(raw, func(r rune) bool {
			return r == ',' || r == ';' || r == '\n' || r == '\r' || r == '\t' || r == ' '
		}) {
			ip := normalizeIP(tok)
			if ip == "" || seen[ip] {
				continue
			}
			if net.ParseIP(ip) == nil {
				invalidIPs = append(invalidIPs, tok)
				continue
			}
			seen[ip] = true
			validIPs = append(validIPs, ip)
		}
	}
	if len(validIPs) == 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "未提供有效的 IP 地址", "invalid_ips": invalidIPs})
		return
	}

	now := time.Now().UTC()
	var exp *time.Time
	var expVal any = nil
	if dur > 0 {
		t := now.Add(time.Duration(dur) * time.Minute)
		exp = &t
		expVal = t
	}

	for _, ip := range validIPs {
		_, err := h.db.Exec(`
			INSERT INTO devops_traffic_bans (device_id, ip, reason, duration_min, expires_at, created_at)
			VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT(device_id, ip) DO UPDATE SET reason=excluded.reason, duration_min=excluded.duration_min, expires_at=excluded.expires_at, created_at=excluded.created_at`,
			req.DeviceID, ip, reason, dur, expVal, now,
		)
		if err != nil {
			continue
		}
		var id int64
		_ = h.db.QueryRow(`SELECT id FROM devops_traffic_bans WHERE device_id = ? AND ip = ?`, req.DeviceID, ip).Scan(&id)
		h.traffic.banMu.Lock()
		h.traffic.bans[banKey(req.DeviceID, ip)] = IPBanItem{
			ID:          id,
			DeviceID:    req.DeviceID,
			IP:          ip,
			Reason:      reason,
			DurationMin: dur,
			ExpiresAt:   exp,
			CreatedAt:   now,
		}
		h.traffic.banMu.Unlock()
	}

	remoteMsg := ""
	if req.DeviceID > 0 && dev != nil {
		cmds := make([]string, 0, len(validIPs))
		for _, ip := range validIPs {
			cmds = append(cmds, fmt.Sprintf(`(if command -v ufw >/dev/null 2>&1; then ufw insert 1 deny from %s; elif command -v iptables >/dev/null 2>&1; then iptables -C INPUT -s %s -j DROP 2>/dev/null || iptables -I INPUT -s %s -j DROP; fi)`, ip, ip, ip))
		}
		if _, err := h.runSSHCommandAdv(dev, "sh -c '"+strings.Join(cmds, "; ")+"'", 15*time.Second); err != nil {
			remoteMsg = "（远端防火墙批量下发失败: " + err.Error() + "）"
		} else {
			remoteMsg = fmt.Sprintf("（已批量写入 %s 防火墙）", dev.Name)
			if dur > 0 {
				devCopy := *dev
				ipsCopy := append([]string(nil), validIPs...)
				devID := req.DeviceID
				time.AfterFunc(time.Duration(dur)*time.Minute, func() {
					for _, ipCopy := range ipsCopy {
						if _, stillBanned := h.traffic.checkBan(devID, ipCopy); !stillBanned {
							_ = h.applyRemoteIPBan(&devCopy, ipCopy, false)
						}
					}
				})
			}
		}
	}

	c.JSON(http.StatusOK, gin.H{
		"ok":          true,
		"count":       len(validIPs),
		"banned_ips":  validIPs,
		"invalid_ips": invalidIPs,
		"remote_msg":  remoteMsg,
	})
}

func (h *handler) unbanIP(c *gin.Context) {
	deviceID := parseDeviceIDQuery(c)
	dev, ok := h.requireDeviceOrHostAdmin(c, deviceID)
	if !ok {
		return
	}
	ip := normalizeIP(c.Param("ip"))
	if net.ParseIP(ip) == nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "无效的 IP 地址"})
		return
	}
	_, _ = h.db.Exec(`DELETE FROM devops_traffic_bans WHERE device_id = ? AND ip = ?`, deviceID, ip)
	h.traffic.banMu.Lock()
	delete(h.traffic.bans, banKey(deviceID, ip))
	h.traffic.banMu.Unlock()

	if deviceID > 0 && dev != nil {
		_ = h.applyRemoteIPBan(dev, ip, false)
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// Pull recent Nginx / Apache / Caddy access logs from a selected remote SSH server into its own isolated device_id bucket
var nginxCombinedRe = regexp.MustCompile(`^(\S+)\s+\S+\s+\S+\s+\[([^\]]+)\]\s+"([A-Z]+)\s+(\S+)\s+([^"]+)"\s+(\d{3})\s+(\d+)\s+"([^"]*)"\s+"([^"]*)"`)

func (h *handler) syncRemoteNginxLogs(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "请选择一台远程设备"})
		return
	}
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	script := `sh -c 'for f in /var/log/nginx/access.log /var/log/apache2/access.log /var/log/httpd/access_log /var/log/caddy/access.log; do if [ -r "$f" ]; then tail -n 100 "$f"; exit 0; fi; done; echo "__NO_LOG__"'`
	out, err := h.runSSHCommandAdv(dev, script, 12*time.Second)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": "读取远端日志失败: " + err.Error()})
		return
	}
	if strings.Contains(out, "__NO_LOG__") {
		c.JSON(http.StatusOK, gin.H{"ok": true, "imported": 0, "message": "未在远端检测到标准 Nginx/Apache/Caddy 访问日志"})
		return
	}

	imported := 0
	for _, line := range strings.Split(out, "\n") {
		m := nginxCombinedRe.FindStringSubmatch(strings.TrimSpace(line))
		if len(m) < 10 {
			continue
		}
		ip := normalizeIP(m[1])
		rawTime := m[2]
		method := m[3]
		reqPath := m[4]
		proto := m[5]
		status, _ := strconv.Atoi(m[6])
		respBytes := m[7]
		referer := m[8]
		ua := m[9]

		// Construct Full URL for remote server
		fullURL := reqPath
		if !strings.HasPrefix(reqPath, "http://") && !strings.HasPrefix(reqPath, "https://") {
			if !strings.HasPrefix(reqPath, "/") {
				reqPath = "/" + reqPath
			}
			fullURL = fmt.Sprintf("http://%s%s", dev.Host, reqPath)
		}

		// Parse CLF timestamp if possible so dedup & sorting stay accurate
		ts := time.Now().UTC()
		if parsedT, err := time.Parse("02/Jan/2006:15:04:05 -0700", rawTime); err == nil {
			ts = parsedT.UTC()
		}

		// Deduplicate already-imported remote log lines
		var exists int
		_ = h.db.QueryRow(
			`SELECT COUNT(*) FROM devops_traffic_logs WHERE device_id = ? AND ip = ? AND url = ? AND status = ? AND created_at = ?`,
			dev.ID, ip, fullURL, status, ts,
		).Scan(&exists)
		if exists > 0 {
			continue
		}

		headers := map[string]string{
			"Host":            dev.Host,
			"Protocol":        proto,
			"Referer":         referer,
			"User-Agent":      ua,
			"X-Source-Server": dev.Name,
			"Response-Bytes":  respBytes,
		}
		geo := h.traffic.resolveGeo(ip, false)
		hb, _ := json.Marshal(headers)
		_, err := h.db.Exec(`
			INSERT INTO devops_traffic_logs (device_id, ip, country_code, geo_location, method, url, status, headers_json, latency_ms, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
			dev.ID, ip, geo.CountryCode, geo.Location, method, fullURL, status, string(hb), ts,
		)
		if err == nil {
			imported++
		}
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "imported": imported})
}
