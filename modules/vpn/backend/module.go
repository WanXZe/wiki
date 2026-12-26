package backend

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/load"
	"github.com/shirou/gopsutil/v4/mem"
	_ "modernc.org/sqlite"
	"personal-hub/backend/pkg/core"
)

type config struct {
	dbPath         string
	xuiDBPath      string
	xuiBase        string
	tokenFile      string
	publicBase     string
	subPath        string
	subClashPath   string
	defaultInbound int64
}

type module struct {
	cfg        config
	dbMu       sync.Mutex
	db         *sql.DB
	xuiMu      sync.Mutex
	shaper     *speedShaper
	tokenMu    sync.Mutex
	token      string
	tokenRead  time.Time
	httpClient *http.Client
}

type apiEnvelope struct {
	Success bool            `json:"success"`
	Msg     string          `json:"msg"`
	Obj     json.RawMessage `json:"obj"`
}

type xuiClient struct {
	ID         int64           `json:"id"`
	Email      string          `json:"email"`
	UUID       string          `json:"uuid"`
	SubID      string          `json:"subId"`
	Flow       string          `json:"flow"`
	Enable     bool            `json:"enable"`
	Up         int64           `json:"up"`
	Down       int64           `json:"down"`
	TotalGB    json.RawMessage `json:"totalGB"`
	Total      json.RawMessage `json:"total"`
	ExpiryTime int64           `json:"expiryTime"`
	LimitIP    int             `json:"limitIp"`
	Comment    string          `json:"comment"`
	InboundIDs []int64         `json:"inboundIds"`
	Inbounds   []int64         `json:"inbounds"`
}

type xuiInbound struct {
	ID             int64          `json:"id"`
	Remark         string         `json:"remark"`
	Tag            string         `json:"tag"`
	Listen         string         `json:"listen"`
	Port           int            `json:"port"`
	Protocol       string         `json:"protocol"`
	Enable         bool           `json:"enable"`
	Up             int64          `json:"up"`
	Down           int64          `json:"down"`
	StreamSettings map[string]any `json:"streamSettings,omitempty"`
}

func envOr(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

func newModule() *module {
	inbound, err := strconv.ParseInt(envOr("VPN_DEFAULT_INBOUND_ID", "1"), 10, 64)
	if err != nil {
		inbound = 1
	}
	base := strings.TrimRight(envOr("VPN_XUI_BASE", "http://127.0.0.1:30265/flfc8a94cd"), "/")
	return &module{
		cfg: config{
			dbPath:         envOr("VPN_SHOP_DB", "/opt/3x-ui-flclash/db/shop.db"),
			xuiDBPath:      envOr("VPN_XUI_DB", "/opt/3x-ui-flclash/db/x-ui.db"),
			xuiBase:        base,
			tokenFile:      envOr("VPN_XUI_TOKEN_FILE", "/opt/3x-ui-flclash/orders/xui_token.env"),
			publicBase:     strings.TrimRight(envOr("VPN_PUBLIC_BASE", "https://vpn.wanxze.space"), "/"),
			subPath:        envOr("VPN_SUB_PATH", "/o8xme4mg8yhxq6qb"),
			subClashPath:   envOr("VPN_SUB_CLASH_PATH", "/lw8iu6gmcfqh5s2c"),
			defaultInbound: inbound,
		},
		shaper:     newSpeedShaper(),
		httpClient: &http.Client{Timeout: 15 * time.Second},
	}
}

func Register(app *core.App) error {
	if app == nil || app.Admin == nil {
		return errors.New("VPN module requires an app with an admin router")
	}
	m := newModule()
	r := app.Admin
	r.GET("/vpn-admin/overview", m.overview)
	r.POST("/vpn-admin/orders/:id/approve", m.approveOrder)
	r.DELETE("/vpn-admin/orders/:id", m.deleteOrder)
	r.POST("/vpn-admin/packages", m.createPackage)
	r.PUT("/vpn-admin/packages/:id", m.updatePackage)
	r.DELETE("/vpn-admin/packages/:id", m.deletePackage)
	r.POST("/vpn-admin/coupons", m.createCoupon)
	r.PUT("/vpn-admin/coupons/:id", m.updateCoupon)
	r.DELETE("/vpn-admin/coupons/:id", m.deleteCoupon)
	r.POST("/vpn-admin/settings", m.saveSettings)
	r.POST("/vpn-admin/users/:id/grant", m.grantUser)
	r.POST("/vpn-admin/clients", m.createClient)
	r.POST("/vpn-admin/clients/:email/toggle", m.toggleClient)
	r.POST("/vpn-admin/clients/:email/reset-traffic", m.resetClientTraffic)
	r.DELETE("/vpn-admin/clients/:email", m.deleteClient)
	r.POST("/vpn-admin/xray/restart", m.restartXray)
	m.registerOutboundRoutes(r)
	m.registerInboundRoutes(r)
	m.registerSpeedRoutes(r)
	if app.Ctx != nil {
		m.startSpeedReconciler(app.Ctx)
	} else {
		m.startSpeedReconciler(context.Background())
	}
	return nil
}

func (m *module) openShopDB() (*sql.DB, error) {
	m.dbMu.Lock()
	defer m.dbMu.Unlock()
	if m.db != nil {
		if err := m.db.Ping(); err == nil {
			return m.db, nil
		}
		_ = m.db.Close()
		m.db = nil
	}
	db, err := sql.Open("sqlite", m.cfg.dbPath)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if _, err = db.Exec("PRAGMA busy_timeout=5000"); err != nil {
		_ = db.Close()
		return nil, err
	}
	if err = db.Ping(); err != nil {
		_ = db.Close()
		return nil, err
	}
	m.db = db
	return db, nil
}

func (m *module) apiToken() (string, error) {
	m.tokenMu.Lock()
	defer m.tokenMu.Unlock()
	if m.token != "" && time.Since(m.tokenRead) < time.Minute {
		return m.token, nil
	}
	data, err := os.ReadFile(m.cfg.tokenFile)
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(string(data), "\n") {
		key, value, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok || strings.TrimSpace(key) != "XUI_API_TOKEN" {
			continue
		}
		value = strings.TrimSpace(value)
		value = strings.Trim(value, `"'`)
		value = strings.TrimSpace(value)
		if value != "" {
			m.token, m.tokenRead = value, time.Now()
			return value, nil
		}
	}
	return "", errors.New("XUI_API_TOKEN not found in token file")
}

func (m *module) xuiRequest(method, endpoint string, body any, out any) error {
	token, err := m.apiToken()
	if err != nil {
		return err
	}
	var reader io.Reader
	if body != nil {
		data, marshalErr := json.Marshal(body)
		if marshalErr != nil {
			return marshalErr
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(context.Background(), method, m.cfg.xuiBase+endpoint, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("3x-ui returned HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(data)))
	}
	var envelope apiEnvelope
	if err := json.Unmarshal(data, &envelope); err != nil {
		if out == nil {
			return nil
		}
		return err
	}
	if !envelope.Success {
		return fmt.Errorf("3x-ui request failed: %s", envelope.Msg)
	}
	if out != nil && len(envelope.Obj) > 0 && string(envelope.Obj) != "null" {
		if err := json.Unmarshal(envelope.Obj, out); err != nil {
			return err
		}
	}
	return nil
}

func (m *module) clients() ([]xuiClient, error) {
	var clients []xuiClient
	if err := m.xuiRequest(http.MethodGet, "/panel/api/clients/list", nil, &clients); err != nil {
		return nil, err
	}
	if clients == nil {
		clients = []xuiClient{}
	}
	return clients, nil
}

func (m *module) inbounds() ([]xuiInbound, error) {
	var inbounds []xuiInbound
	if err := m.xuiRequest(http.MethodGet, "/panel/api/inbounds/list", nil, &inbounds); err != nil {
		return nil, err
	}
	if inbounds == nil {
		inbounds = []xuiInbound{}
	}
	return inbounds, nil
}

func (c xuiClient) totalBytes() int64 {
	value := parseNumber(c.TotalGB)
	if value == 0 {
		value = parseNumber(c.Total)
	}
	return int64(value)
}

func parseNumber(raw json.RawMessage) float64 {
	if len(raw) == 0 || string(raw) == "null" {
		return 0
	}
	var number float64
	if json.Unmarshal(raw, &number) == nil {
		return number
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		number, _ = strconv.ParseFloat(text, 64)
	}
	return number
}

func (m *module) provisionUserTraffic(db *sql.DB, userID int64, addGB float64, addDays int, limitIP int, applyLimitIP bool) error {
	var userEmail, clientEmail, subID string
	err := db.QueryRow(`SELECT COALESCE(email,''), COALESCE(xui_client_email,''), COALESCE(xui_sub_id,'')
		FROM users WHERE id = ?`, userID).Scan(&userEmail, &clientEmail, &subID)
	if err != nil {
		return err
	}
	clients, err := m.clients()
	if err != nil {
		return err
	}
	var existing *xuiClient
	for i := range clients {
		if clients[i].Email == clientEmail && clientEmail != "" {
			existing = &clients[i]
			break
		}
	}
	addBytes := int64(addGB * 1024 * 1024 * 1024)
	now := time.Now()
	nowMS := now.UnixMilli()
	if existing == nil {
		if clientEmail == "" {
			clientEmail = fmt.Sprintf("u%d_%s", userID, safePrefix(userEmail))
		}
		if subID == "" {
			subID, err = randomHex(8)
			if err != nil {
				return err
			}
		}
		expiryMS := int64(0)
		if addDays > 0 {
			expiryMS = now.Add(time.Duration(addDays) * 24 * time.Hour).UnixMilli()
		}
		initLimitIP := 0
		if applyLimitIP && limitIP > 0 {
			initLimitIP = limitIP
		}
		payload := map[string]any{
			"client": map[string]any{
				"email": clientEmail, "uuid": uuid.NewString(), "subId": subID,
				"flow": "xtls-rprx-vision", "totalGB": addBytes,
				"expiryTime": expiryMS, "enable": true, "limitIp": initLimitIP,
				"comment": "shop:" + userEmail,
			},
			"inboundIds": []int64{m.cfg.defaultInbound},
		}
		if err := m.xuiRequest(http.MethodPost, "/panel/api/clients/add", payload, nil); err != nil {
			return err
		}
		_, err = db.Exec("UPDATE users SET xui_client_email = ?, xui_sub_id = ? WHERE id = ?", clientEmail, subID, userID)
		return err
	}

	total := existing.totalBytes() + addBytes
	expiry := existing.ExpiryTime
	if addDays > 0 {
		base := expiry
		if base < nowMS {
			base = nowMS
		}
		expiry = base + int64(addDays)*86400*1000
	} else if expiry <= nowMS {
		expiry = 0
	}
	ids := existing.InboundIDs
	if len(ids) == 0 {
		ids = existing.Inbounds
	}
	if len(ids) == 0 {
		ids = []int64{m.cfg.defaultInbound}
	}
	finalLimitIP := existing.LimitIP
	if applyLimitIP {
		if limitIP < 0 {
			finalLimitIP = 0
		} else {
			finalLimitIP = limitIP
		}
	}
	payload := map[string]any{
		"client": map[string]any{
			"id": existing.ID, "email": existing.Email, "uuid": existing.UUID,
			"subId": existing.SubID, "flow": existing.Flow, "totalGB": total,
			"expiryTime": expiry, "enable": true, "limitIp": finalLimitIP,
			"comment": existing.Comment,
		},
		"inboundIds": ids,
	}
	endpoint := "/panel/api/clients/update/" + url.PathEscape(existing.Email)
	if err := m.xuiRequest(http.MethodPost, endpoint, payload, nil); err != nil {
		return err
	}
	if existing.SubID != "" {
		subID = existing.SubID
	}
	_, err = db.Exec("UPDATE users SET xui_client_email = ?, xui_sub_id = ? WHERE id = ?", existing.Email, subID, userID)
	return err
}

func safePrefix(value string) string {
	var b strings.Builder
	for _, r := range value {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') ||
			(r >= '0' && r <= '9') || strings.ContainsRune("._-", r) {
			b.WriteRune(r)
		}
		if b.Len() >= 20 {
			break
		}
	}
	return b.String()
}

func randomHex(bytesCount int) (string, error) {
	b := make([]byte, bytesCount)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func (m *module) overview(c *gin.Context) {
	db, err := m.openShopDB()
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	var totalOrders, reviewCount, deliveredCount, userCount, activeCoupons int64
	var paidAmount float64
	_ = db.QueryRow(`SELECT COUNT(*), COALESCE(SUM(CASE WHEN lower(status) IN ('paid','delivered','completed','success') THEN amount ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN lower(status) IN ('pending','paid_review','review','paid') THEN 1 ELSE 0 END),0),
		COALESCE(SUM(CASE WHEN lower(status) = 'delivered' THEN 1 ELSE 0 END),0) FROM orders`).Scan(
		&totalOrders, &paidAmount, &reviewCount, &deliveredCount)
	_ = db.QueryRow("SELECT COUNT(*) FROM users").Scan(&userCount)
	_ = db.QueryRow("SELECT COUNT(*) FROM coupons WHERE enabled = 1").Scan(&activeCoupons)

	stats := map[string]any{
		"total_orders": totalOrders, "paid_amount": paidAmount, "review_count": reviewCount,
		"delivered_count": deliveredCount, "user_count": userCount, "client_count": 0,
		"online_count": 0, "active_coupons": activeCoupons,
	}

	orders := queryRows(db, `SELECT id, COALESCE(order_no,''), COALESCE(user_id,0), COALESCE(user_email,''),
		COALESCE(package_id,0), COALESCE(package_name,''), COALESCE(traffic_gb,0), COALESCE(duration_days,0), COALESCE(limit_ip,0), COALESCE(speed_limit_mbps,0),
		COALESCE(amount,0), COALESCE(original_amount,0), COALESCE(discount_amount,0), COALESCE(coupon_code,''),
		COALESCE(status,''), COALESCE(pay_note,''), COALESCE(admin_note,''), COALESCE(delivered_at,''),
		COALESCE(created_at,''), COALESCE(updated_at,'') FROM orders WHERE (? = '' OR status = ?)
		AND (? = '' OR order_no LIKE ? OR user_email LIKE ? OR package_name LIKE ?)
		ORDER BY id DESC LIMIT 500`,
		[]string{"id", "order_no", "user_id", "user_email", "package_id", "package_name", "traffic_gb", "duration_days", "limit_ip", "speed_limit_mbps", "amount", "original_amount", "discount_amount", "coupon_code", "status", "pay_note", "admin_note", "delivered_at", "created_at", "updated_at"},
		c.Query("status"), c.Query("status"), c.Query("q"), "%"+c.Query("q")+"%", "%"+c.Query("q")+"%", "%"+c.Query("q")+"%")
	packages := queryRows(db, `SELECT id, COALESCE(name,''), COALESCE(category,''), COALESCE(traffic_gb,0),
		COALESCE(duration_days,0), COALESCE(limit_ip,0), COALESCE(speed_limit_mbps,0), COALESCE(price,0), COALESCE(badge,''), COALESCE(description,''),
		COALESCE(enabled,0), COALESCE(sort_order,0), COALESCE(created_at,'') FROM packages ORDER BY sort_order,id`,
		[]string{"id", "name", "category", "traffic_gb", "duration_days", "limit_ip", "speed_limit_mbps", "price", "badge", "description", "enabled", "sort_order", "created_at"})
	coupons := queryRows(db, `SELECT id, COALESCE(code,''), COALESCE(discount_type,''), COALESCE(discount_value,0),
		COALESCE(min_amount,0), COALESCE(max_uses,0), COALESCE(used_count,0), COALESCE(expires_at,''),
		COALESCE(enabled,0), COALESCE(note,''), COALESCE(created_at,'') FROM coupons ORDER BY id DESC`,
		[]string{"id", "code", "discount_type", "discount_value", "min_amount", "max_uses", "used_count", "expires_at", "enabled", "note", "created_at"})
	users := queryRows(db, `SELECT id, COALESCE(email,''), COALESCE(nickname,''), COALESCE(xui_client_email,''),
		COALESCE(xui_sub_id,''), COALESCE(created_at,'') FROM users ORDER BY id DESC LIMIT 500`,
		[]string{"id", "email", "nickname", "xui_client_email", "xui_sub_id", "created_at"})
	settings := make(map[string]string)
	rows, err := db.Query("SELECT COALESCE(key,''), COALESCE(value,'') FROM shop_settings")
	if err == nil {
		for rows.Next() {
			var key, value string
			if rows.Scan(&key, &value) == nil {
				settings[key] = value
			}
		}
		_ = rows.Close()
	}

	rawClients := []xuiClient{}
	inbounds := []xuiInbound{}
	online := []string{}
	if list, e := m.clients(); e == nil {
		rawClients = list
		stats["client_count"] = len(list)
	}
	if list, e := m.inbounds(); e == nil {
		inbounds = list
	}
	if m.xuiRequest(http.MethodPost, "/panel/api/clients/onlines", map[string]any{}, &online) == nil {
		stats["online_count"] = len(online)
	}
	onlineSet := make(map[string]bool, len(online))
	for _, em := range online {
		onlineSet[em] = true
	}

	speedMap, _ := loadClientSpeedMap(db)
	if speedMap == nil {
		speedMap = map[string]int{}
	}
	clientMap := make(map[string]xuiClient, len(rawClients))
	enrichedClients := make([]gin.H, 0, len(rawClients))
	for _, cl := range rawClients {
		clientMap[cl.Email] = cl
		subURL := ""
		subClashURL := ""
		if cl.SubID != "" {
			subURL = m.cfg.publicBase + m.cfg.subPath + "/" + cl.SubID
			subClashURL = m.cfg.publicBase + m.cfg.subClashPath + "/" + cl.SubID
		}
		ids := cl.InboundIDs
		if len(ids) == 0 {
			ids = cl.Inbounds
		}
		if ids == nil {
			ids = []int64{}
		}
		enrichedClients = append(enrichedClients, gin.H{
			"id": cl.ID, "email": cl.Email, "uuid": cl.UUID, "subId": cl.SubID,
			"sub_url": subURL, "sub_clash_url": subClashURL, "flow": cl.Flow,
			"enable": cl.Enable, "online": onlineSet[cl.Email],
			"up": cl.Up, "down": cl.Down, "total": cl.totalBytes(),
			"expiryTime": cl.ExpiryTime, "limitIp": cl.LimitIP,
			"speed_limit_mbps": speedMap[cl.Email],
			"comment": cl.Comment, "inboundIds": ids,
		})
	}

	for _, u := range users {
		cEmail, _ := u["xui_client_email"].(string)
		subID, _ := u["xui_sub_id"].(string)
		var usedBytes, totalBytes, expiryMS int64
		if cl, ok := clientMap[cEmail]; ok && cEmail != "" {
			usedBytes = cl.Up + cl.Down
			totalBytes = cl.totalBytes()
			expiryMS = cl.ExpiryTime
			if subID == "" {
				subID = cl.SubID
			}
		}
		u["used_bytes"] = usedBytes
		u["total_bytes"] = totalBytes
		u["expiry_ms"] = expiryMS
		u["speed_limit_mbps"] = speedMap[cEmail]
		if subID != "" {
			u["sub_url"] = m.cfg.publicBase + m.cfg.subPath + "/" + subID
			u["sub_clash_url"] = m.cfg.publicBase + m.cfg.subClashPath + "/" + subID
		} else {
			u["sub_url"] = ""
			u["sub_clash_url"] = ""
		}
	}

	outbounds, defaultOutbound, _ := m.loadOutboundViews()
	c.Header("Cache-Control", "no-store")
	c.JSON(http.StatusOK, gin.H{
		"success": true, "stats": stats, "system": systemInfo(),
		"orders": orders, "packages": packages, "coupons": coupons,
		"users": users, "clients": enrichedClients, "inbounds": m.sanitizeInbounds(inbounds),
		"outbounds": outbounds, "default_outbound": defaultOutbound,
		"speed_engine": m.getSpeedEngineStatus(),
		"settings": settings, "xui_panel_url": m.cfg.publicBase + "/flfc8a94cd/panel",
	})
}

func queryRows(db *sql.DB, query string, keys []string, args ...any) []map[string]any {
	result := []map[string]any{}
	rows, err := db.Query(query, args...)
	if err != nil {
		return result
	}
	defer rows.Close()
	for rows.Next() {
		values := make([]any, len(keys))
		dest := make([]any, len(keys))
		for i := range values {
			dest[i] = &values[i]
		}
		if rows.Scan(dest...) != nil {
			continue
		}
		record := make(map[string]any, len(keys))
		for i, key := range keys {
			if data, ok := values[i].([]byte); ok {
				record[key] = string(data)
			} else {
				record[key] = values[i]
			}
		}
		result = append(result, record)
	}
	return result
}

func systemInfo() gin.H {
	cpuPct := 0.0
	if values, err := cpu.Percent(200*time.Millisecond, false); err == nil && len(values) > 0 {
		cpuPct = values[0]
	}
	cores, _ := cpu.Counts(true)
	loads := []float64{0, 0, 0}
	if avg, err := load.Avg(); err == nil {
		loads = []float64{avg.Load1, avg.Load5, avg.Load15}
	}
	var memUsed, memTotal uint64
	memPct := 0.0
	if vm, err := mem.VirtualMemory(); err == nil {
		memUsed, memTotal, memPct = vm.Used, vm.Total, vm.UsedPercent
	}
	var diskUsed, diskTotal uint64
	diskPct := 0.0
	if usage, err := disk.Usage("/"); err == nil {
		diskUsed, diskTotal, diskPct = usage.Used, usage.Total, usage.UsedPercent
	}
	var uptime uint64
	if value, err := host.Uptime(); err == nil {
		uptime = value
	}
	congestion := "unknown"
	if data, err := os.ReadFile("/proc/sys/net/ipv4/tcp_congestion_control"); err == nil {
		if value := strings.TrimSpace(string(data)); value != "" {
			congestion = value
		}
	}
	services := map[string]bool{
		"3x-ui-flclash": serviceActive("3x-ui-flclash"),
		"hysteria-flclash": serviceActive("hysteria-flclash"),
		"fl-orders": serviceActive("fl-orders"),
		"vpn-web": serviceActive("vpn-web"),
		"nginx": serviceActive("nginx"),
	}
	return gin.H{
		"cpu_pct": cpuPct, "cpu_cores": cores, "load": loads,
		"mem_used": memUsed, "mem_total": memTotal, "mem_pct": memPct,
		"disk_used": diskUsed, "disk_total": diskTotal, "disk_pct": diskPct,
		"uptime_seconds": uptime, "congestion": congestion, "services": services,
	}
}

func serviceActive(service string) bool {
	if runtime.GOOS != "linux" {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	return exec.CommandContext(ctx, "systemctl", "is-active", "--quiet", service).Run() == nil
}

func fail(c *gin.Context, status int, err error) {
	message := "request failed"
	if err != nil {
		message = err.Error()
	}
	c.JSON(status, gin.H{"success": false, "msg": message, "error": message})
}

func success(c *gin.Context, message string, extra gin.H) {
	result := gin.H{"success": true, "msg": message}
	for key, value := range extra {
		result[key] = value
	}
	c.JSON(http.StatusOK, result)
}

func parseID(c *gin.Context) (int64, error) {
	return strconv.ParseInt(c.Param("id"), 10, 64)
}

func bindMap(c *gin.Context) (map[string]any, error) {
	var data map[string]any
	if err := c.ShouldBindJSON(&data); err != nil {
		return nil, err
	}
	if data == nil {
		data = make(map[string]any)
	}
	return data, nil
}

func (m *module) approveOrder(c *gin.Context) {
	id, err := parseID(c)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	db, err := m.openShopDB()
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	var userID int64
	var traffic float64
	var days, limitIP, speedMbps int
	if err = db.QueryRow("SELECT COALESCE(user_id,0), COALESCE(traffic_gb,0), COALESCE(duration_days,0), COALESCE(limit_ip,0), COALESCE(speed_limit_mbps,0) FROM orders WHERE id=?", id).Scan(&userID, &traffic, &days, &limitIP, &speedMbps); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	if err = m.provisionUserTraffic(db, userID, traffic, days, limitIP, true); err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	var cEmail string
	if db.QueryRow("SELECT COALESCE(xui_client_email,'') FROM users WHERE id=?", userID).Scan(&cEmail) == nil && cEmail != "" {
		_ = upsertClientSpeedLimit(db, cEmail, speedMbps)
		m.triggerSpeedReconcile()
	}
	_, err = db.Exec("UPDATE orders SET status='delivered', delivered_at=?, updated_at=? WHERE id=?", time.Now().Format(time.RFC3339), time.Now().Format(time.RFC3339), id)
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	success(c, "order approved", nil)
}

func (m *module) deleteOrder(c *gin.Context) {
	m.deleteByID(c, "orders", "order deleted")
}

func (m *module) deleteByID(c *gin.Context, table, message string) {
	id, err := parseID(c)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	db, err := m.openShopDB()
	if err == nil {
		_, err = db.Exec("DELETE FROM "+table+" WHERE id=?", id)
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	success(c, message, nil)
}

func (m *module) createPackage(c *gin.Context) {
	m.savePackage(c, false)
}

func (m *module) updatePackage(c *gin.Context) {
	m.savePackage(c, true)
}

func (m *module) savePackage(c *gin.Context, update bool) {
	data, err := bindMap(c)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	db, err := m.openShopDB()
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	limitIPVal, _ := numberValue(data["limit_ip"])
	if limitIPVal < 0 {
		limitIPVal = 0
	}
	speedVal, _ := numberValue(data["speed_limit_mbps"])
	if speedVal < 0 {
		speedVal = 0
	}
	if speedVal > maxSpeedLimitMbps {
		speedVal = maxSpeedLimitMbps
	}
	enabledVal := 0
	switch v := data["enabled"].(type) {
	case bool:
		if v {
			enabledVal = 1
		}
	default:
		if n, _ := numberValue(v); n != 0 {
			enabledVal = 1
		}
	}
	args := []any{data["name"], data["category"], data["traffic_gb"], data["duration_days"], int(limitIPVal), int(speedVal), data["price"], data["badge"], data["description"], enabledVal, data["sort_order"]}
	var result sql.Result
	if update {
		id, parseErr := parseID(c)
		if parseErr != nil {
			fail(c, http.StatusBadRequest, parseErr)
			return
		}
		args = append(args, id)
		result, err = db.Exec(`UPDATE packages SET name=?,category=?,traffic_gb=?,duration_days=?,limit_ip=?,speed_limit_mbps=?,price=?,badge=?,description=?,enabled=?,sort_order=? WHERE id=?`, args...)
	} else {
		result, err = db.Exec(`INSERT INTO packages(name,category,traffic_gb,duration_days,limit_ip,speed_limit_mbps,price,badge,description,enabled,sort_order,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, append(args, time.Now().Format(time.RFC3339))...)
	}
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	id, _ := result.LastInsertId()
	if update {
		id, _ = parseID(c)
	}
	success(c, "package saved", gin.H{"package": gin.H{"id": id, "name": data["name"], "category": data["category"], "traffic_gb": data["traffic_gb"], "duration_days": data["duration_days"], "limit_ip": int(limitIPVal), "speed_limit_mbps": int(speedVal), "price": data["price"], "badge": data["badge"], "description": data["description"], "enabled": enabledVal, "sort_order": data["sort_order"]}})
}

func (m *module) deletePackage(c *gin.Context) {
	m.deleteByID(c, "packages", "package deleted")
}

func randomCouponCode() (string, error) {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	data := make([]byte, 8)
	random := make([]byte, 8)
	if _, err := rand.Read(random); err != nil {
		return "", err
	}
	for i, value := range random {
		data[i] = alphabet[int(value)%len(alphabet)]
	}
	return string(data), nil
}

func (m *module) createCoupon(c *gin.Context) {
	m.saveCoupon(c, false)
}

func (m *module) updateCoupon(c *gin.Context) {
	m.saveCoupon(c, true)
}

func (m *module) saveCoupon(c *gin.Context, update bool) {
	data, err := bindMap(c)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	code, _ := data["code"].(string)
	code = strings.TrimSpace(code)
	if code == "" && !update {
		code, err = randomCouponCode()
		if err != nil {
			fail(c, http.StatusInternalServerError, err)
			return
		}
	}
	db, err := m.openShopDB()
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	args := []any{code, data["discount_type"], data["discount_value"], data["min_amount"], data["max_uses"], data["used_count"], data["expires_at"], data["enabled"], data["note"]}
	var result sql.Result
	if update {
		id, parseErr := parseID(c)
		if parseErr != nil {
			fail(c, http.StatusBadRequest, parseErr)
			return
		}
		args = append(args, id)
		result, err = db.Exec(`UPDATE coupons SET code=?,discount_type=?,discount_value=?,min_amount=?,max_uses=?,used_count=?,expires_at=?,enabled=?,note=? WHERE id=?`, args...)
	} else {
		result, err = db.Exec(`INSERT INTO coupons(code,discount_type,discount_value,min_amount,max_uses,used_count,expires_at,enabled,note,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`, append(args, time.Now().Format(time.RFC3339))...)
	}
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	id, _ := result.LastInsertId()
	if update {
		id, _ = parseID(c)
	}
	success(c, "coupon saved", gin.H{"coupon": gin.H{"id": id, "code": code, "discount_type": data["discount_type"], "discount_value": data["discount_value"], "min_amount": data["min_amount"], "max_uses": data["max_uses"], "used_count": data["used_count"], "expires_at": data["expires_at"], "enabled": data["enabled"], "note": data["note"]}})
}

func (m *module) deleteCoupon(c *gin.Context) {
	m.deleteByID(c, "coupons", "coupon deleted")
}

func (m *module) saveSettings(c *gin.Context) {
	data, err := bindMap(c)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	db, err := m.openShopDB()
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	tx, err := db.Begin()
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	for key, value := range data {
		if _, err = tx.Exec("INSERT INTO shop_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key, fmt.Sprint(value)); err != nil {
			_ = tx.Rollback()
			fail(c, http.StatusInternalServerError, err)
			return
		}
	}
	if err = tx.Commit(); err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	success(c, "settings saved", nil)
}

func (m *module) grantUser(c *gin.Context) {
	id, err := parseID(c)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	data, err := bindMap(c)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	traffic, _ := numberValue(data["traffic_gb"])
	days, _ := numberValue(data["duration_days"])
	applyLimit := false
	limitIP := 0
	if rawLim, ok := data["limit_ip"]; ok && rawLim != nil && fmt.Sprint(rawLim) != "" {
		if lv, lerr := numberValue(rawLim); lerr == nil && lv >= 0 {
			applyLimit = true
			limitIP = int(lv)
		}
	}
	db, err := m.openShopDB()
	if err == nil {
		err = m.provisionUserTraffic(db, id, traffic, int(days), limitIP, applyLimit)
	}
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	if rawSpd, ok := data["speed_limit_mbps"]; ok && rawSpd != nil && fmt.Sprint(rawSpd) != "" {
		if sv, serr := numberValue(rawSpd); serr == nil && sv >= 0 && sv <= maxSpeedLimitMbps {
			var cEmail string
			if db.QueryRow("SELECT COALESCE(xui_client_email,'') FROM users WHERE id=?", id).Scan(&cEmail) == nil && cEmail != "" {
				_ = upsertClientSpeedLimit(db, cEmail, int(sv))
				m.triggerSpeedReconcile()
			}
		}
	}
	success(c, "traffic granted", nil)
}

func numberValue(value any) (float64, error) {
	switch v := value.(type) {
	case float64:
		return v, nil
	case int:
		return float64(v), nil
	case string:
		return strconv.ParseFloat(v, 64)
	default:
		return 0, fmt.Errorf("invalid numeric value")
	}
}

func (m *module) createClient(c *gin.Context) {
	data, err := bindMap(c)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	email, _ := data["email"].(string)
	if strings.TrimSpace(email) == "" {
		email = "client-" + uuid.NewString()[:8]
	}
	clientUUID, _ := data["uuid"].(string)
	if clientUUID == "" {
		clientUUID = uuid.NewString()
	}
	subID, _ := data["subId"].(string)
	if subID == "" {
		subID, err = randomHex(8)
		if err != nil {
			fail(c, http.StatusInternalServerError, err)
			return
		}
	}
	total, _ := numberValue(data["totalGB"])
	if total == 0 {
		if gb, errGB := numberValue(data["traffic_gb"]); errGB == nil && gb > 0 {
			total = gb * 1024 * 1024 * 1024
		}
	}
	expiry, _ := numberValue(data["expiryTime"])
	if expiry == 0 {
		if d, errD := numberValue(data["duration_days"]); errD == nil && d > 0 {
			expiry = float64(time.Now().Add(time.Duration(d) * 24 * time.Hour).UnixMilli())
		}
	}
	limitIP, errLim := numberValue(data["limitIp"])
	if errLim != nil {
		limitIP, _ = numberValue(data["limit_ip"])
	}
	inboundIDs := []int64{m.cfg.defaultInbound}
	if configured, ok := data["inboundIds"].([]any); ok && len(configured) > 0 {
		inboundIDs = make([]int64, 0, len(configured))
		for _, item := range configured {
			value, _ := numberValue(item)
			inboundIDs = append(inboundIDs, int64(value))
		}
	}
	client := map[string]any{
		"email": email, "uuid": clientUUID, "subId": subID, "flow": "xtls-rprx-vision",
		"totalGB": int64(total), "expiryTime": int64(expiry), "enable": true,
		"limitIp": int(limitIP), "comment": data["comment"],
	}
	err = m.xuiRequest(http.MethodPost, "/panel/api/clients/add", map[string]any{"client": client, "inboundIds": inboundIDs}, nil)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	if sv, serr := numberValue(data["speed_limit_mbps"]); serr == nil && sv > 0 && sv <= maxSpeedLimitMbps {
		if db, derr := m.openShopDB(); derr == nil {
			_ = upsertClientSpeedLimit(db, email, int(sv))
			m.triggerSpeedReconcile()
		}
	}
	success(c, "client created", gin.H{"client": client})
}

func (m *module) toggleClient(c *gin.Context) {
	clients, err := m.clients()
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	email := c.Param("email")
	var selected *xuiClient
	for i := range clients {
		if clients[i].Email == email {
			selected = &clients[i]
			break
		}
	}
	if selected == nil {
		fail(c, http.StatusBadRequest, errors.New("client not found"))
		return
	}
	endpoint := "/panel/api/clients/bulkDisable"
	message := "client disabled"
	if !selected.Enable {
		endpoint = "/panel/api/clients/bulkEnable"
		message = "client enabled"
	}
	if err := m.xuiRequest(http.MethodPost, endpoint, map[string]any{"emails": []string{email}}, nil); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	success(c, message, nil)
}

func (m *module) resetClientTraffic(c *gin.Context) {
	err := m.xuiRequest(http.MethodPost, "/panel/api/clients/resetTraffic/"+url.PathEscape(c.Param("email")), nil, nil)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	success(c, "client traffic reset", nil)
}

func (m *module) deleteClient(c *gin.Context) {
	err := m.xuiRequest(http.MethodPost, "/panel/api/clients/bulkDel", map[string]any{"emails": []string{c.Param("email")}}, nil)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	success(c, "client deleted", nil)
}

func (m *module) restartXray(c *gin.Context) {
	err := m.xuiRequest(http.MethodPost, "/panel/api/server/restartXrayService", map[string]any{}, nil)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	success(c, "Xray service restarted", nil)
}

var _ = math.MaxFloat64
var _ net.IP
