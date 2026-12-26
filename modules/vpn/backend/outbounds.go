package backend

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"golang.org/x/net/proxy"
)

var (
	validOutboundTagRe  = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$`)
	errTemplateConflict = errors.New("Xray 配置已被并发修改，请刷新后重试")
)

const managedRulePrefix = "wiki-ob:"

// OutboundView is the public/admin API DTO (never exposes stored passwords or raw UUIDs).
type OutboundView struct {
	Tag         string   `json:"tag"`
	Protocol    string   `json:"protocol"`
	IsDefault   bool     `json:"is_default"`
	Builtin     bool     `json:"builtin"`
	Address     string   `json:"address"`
	Port        int      `json:"port"`
	Username    string   `json:"username"`
	HasPassword bool     `json:"has_password"`
	HasUUID     bool     `json:"has_uuid"`
	Flow        string   `json:"flow"`
	Security    string   `json:"security"`
	SNI         string   `json:"sni"`
	PublicKey   string   `json:"public_key"`
	ShortID     string   `json:"short_id"`
	Network     string   `json:"network"`
	Path        string   `json:"path"`
	Method      string   `json:"method"`
	Domains     []string `json:"domains"`
	RawSummary  string   `json:"raw_summary"`
}

// outboundRecord holds internal credentials for probing and credential-preserving updates.
type outboundRecord struct {
	View     OutboundView
	Password string
	UUID     string
}

type outboundPayload struct {
	Tag        string    `json:"tag"`
	Protocol   string    `json:"protocol"`
	Address    string    `json:"address"`
	Port       int       `json:"port"`
	Username   string    `json:"username"`
	Password   string    `json:"password"`
	UUID       string    `json:"uuid"`
	Flow       string    `json:"flow"`
	Security   string    `json:"security"`
	SNI        string    `json:"sni"`
	PublicKey  string    `json:"public_key"`
	ShortID    string    `json:"short_id"`
	Network    string    `json:"network"`
	Path       string    `json:"path"`
	Method     string    `json:"method"`
	Domains    *[]string `json:"domains"`
	SetDefault bool      `json:"set_default"`
}

func (m *module) registerOutboundRoutes(r *gin.RouterGroup) {
	r.GET("/vpn-admin/outbounds", m.listOutboundsHandler)
	r.POST("/vpn-admin/outbounds", m.createOutboundHandler)
	r.PUT("/vpn-admin/outbounds/:tag", m.updateOutboundHandler)
	r.DELETE("/vpn-admin/outbounds/:tag", m.deleteOutboundHandler)
	r.POST("/vpn-admin/outbounds/:tag/default", m.setDefaultOutboundHandler)
	r.POST("/vpn-admin/outbounds/:tag/test", m.testOutboundHandler)
}

func isBuiltinOutboundTag(tag string) bool {
	switch strings.ToLower(strings.TrimSpace(tag)) {
	case "direct", "blocked", "api":
		return true
	default:
		return false
	}
}

func isIneligibleDefaultTag(tag string) bool {
	switch strings.ToLower(strings.TrimSpace(tag)) {
	case "blocked", "api":
		return true
	default:
		return false
	}
}

func (m *module) openXuiDBConn(ctx context.Context) (*sql.DB, *sql.Conn, error) {
	db, err := sql.Open("sqlite", m.cfg.xuiDBPath)
	if err != nil {
		return nil, nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	conn, err := db.Conn(ctx)
	if err != nil {
		_ = db.Close()
		return nil, nil, err
	}
	if _, err := conn.ExecContext(ctx, "PRAGMA busy_timeout=5000"); err != nil {
		_ = conn.Close()
		_ = db.Close()
		return nil, nil, err
	}
	return db, conn, nil
}

func (m *module) readXrayTemplate(ctx context.Context) (map[string]any, string, error) {
	db, conn, err := m.openXuiDBConn(ctx)
	if err != nil {
		return nil, "", err
	}
	defer func() {
		_ = conn.Close()
		_ = db.Close()
	}()

	var raw string
	if err := conn.QueryRowContext(ctx, "SELECT value FROM settings WHERE key = 'xrayTemplateConfig'").Scan(&raw); err != nil {
		return nil, "", fmt.Errorf("read xrayTemplateConfig: %w", err)
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.UseNumber()
	var tpl map[string]any
	if err := dec.Decode(&tpl); err != nil {
		return nil, "", fmt.Errorf("parse xrayTemplateConfig: %w", err)
	}
	if tpl == nil {
		return nil, "", errors.New("xrayTemplateConfig is empty or malformed")
	}
	return tpl, raw, nil
}

func (m *module) casUpdateXrayTemplate(ctx context.Context, expectedRaw, nextRaw string) error {
	db, conn, err := m.openXuiDBConn(ctx)
	if err != nil {
		return err
	}
	defer func() {
		_ = conn.Close()
		_ = db.Close()
	}()

	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	res, err := tx.ExecContext(
		ctx,
		"UPDATE settings SET value = ? WHERE key = 'xrayTemplateConfig' AND value = ?",
		nextRaw, expectedRaw,
	)
	if err != nil {
		_ = tx.Rollback()
		return err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		_ = tx.Rollback()
		return err
	}
	if affected != 1 {
		_ = tx.Rollback()
		return errTemplateConflict
	}
	return tx.Commit()
}

func (m *module) writeXrayTemplateAndRestart(ctx context.Context, originalRaw string, tpl map[string]any) error {
	encodedBytes, err := json.MarshalIndent(tpl, "", "  ")
	if err != nil {
		return err
	}
	candidateRaw := string(encodedBytes)
	if err := m.casUpdateXrayTemplate(ctx, originalRaw, candidateRaw); err != nil {
		return err
	}

	if err := m.xuiRequest(http.MethodPost, "/panel/api/server/restartXrayService", nil, nil); err != nil {
		// Attempt compensating CAS rollback so rejected configuration does not leave Xray broken.
		rbCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		rbErr := m.casUpdateXrayTemplate(rbCtx, candidateRaw, originalRaw)
		if rbErr == nil {
			_ = m.xuiRequest(http.MethodPost, "/panel/api/server/restartXrayService", nil, nil)
			return fmt.Errorf("Xray 拒绝该配置，已自动回滚原配置: %w", err)
		}
		return fmt.Errorf("Xray 重载失败(%v)，回滚也失败(%v)", err, rbErr)
	}
	return nil
}

func asMap(v any) map[string]any {
	if mp, ok := v.(map[string]any); ok && mp != nil {
		return mp
	}
	return map[string]any{}
}

func asSlice(v any) []any {
	if sl, ok := v.([]any); ok && sl != nil {
		return sl
	}
	return []any{}
}

func strField(mp map[string]any, key string) string {
	if mp == nil {
		return ""
	}
	if s, ok := mp[key].(string); ok {
		return s
	}
	return ""
}

func intField(mp map[string]any, key string) int {
	if mp == nil {
		return 0
	}
	switch v := mp[key].(type) {
	case json.Number:
		n, _ := v.Int64()
		return int(n)
	case float64:
		return int(v)
	case int:
		return v
	case string:
		n, _ := strconv.Atoi(v)
		return n
	default:
		return 0
	}
}

func managedRuleTag(tag string) string {
	return managedRulePrefix + tag
}

func collectManagedDomains(tpl map[string]any) map[string][]string {
	res := map[string][]string{}
	routing := asMap(tpl["routing"])
	for _, item := range asSlice(routing["rules"]) {
		rule := asMap(item)
		tag := strField(rule, "outboundTag")
		if tag == "" || isBuiltinOutboundTag(tag) {
			continue
		}
		if strField(rule, "ruleTag") != managedRuleTag(tag) {
			continue
		}
		for _, d := range asSlice(rule["domain"]) {
			if ds, ok := d.(string); ok && strings.TrimSpace(ds) != "" {
				res[tag] = append(res[tag], strings.TrimSpace(ds))
			}
		}
	}
	return res
}

func hasUnmanagedRuleReferences(tpl map[string]any, tag string) bool {
	routing := asMap(tpl["routing"])
	expectedRuleTag := managedRuleTag(tag)
	for _, item := range asSlice(routing["rules"]) {
		rule := asMap(item)
		if strField(rule, "outboundTag") == tag && strField(rule, "ruleTag") != expectedRuleTag {
			return true
		}
	}
	return false
}

func setManagedDomainRule(tpl map[string]any, tag string, domains []string) {
	routing := asMap(tpl["routing"])
	if routing["domainStrategy"] == nil {
		routing["domainStrategy"] = "AsIs"
	}
	oldRules := asSlice(routing["rules"])
	expectedRuleTag := managedRuleTag(tag)
	kept := make([]any, 0, len(oldRules)+1)
	for _, item := range oldRules {
		rule := asMap(item)
		if strField(rule, "ruleTag") == expectedRuleTag {
			continue
		}
		kept = append(kept, item)
	}

	cleaned := make([]any, 0, len(domains))
	seen := map[string]bool{}
	for _, d := range domains {
		d = strings.TrimSpace(d)
		if d != "" && !seen[d] {
			seen[d] = true
			cleaned = append(cleaned, d)
		}
	}

	if len(cleaned) > 0 {
		newRule := map[string]any{
			"type":        "field",
			"ruleTag":     expectedRuleTag,
			"domain":      cleaned,
			"outboundTag": tag,
		}
		// Place managed domain rules after system rules (api / blocked) without disturbing unmanaged rules.
		insertAt := 0
		for i, item := range kept {
			rule := asMap(item)
			ot := strField(rule, "outboundTag")
			if ot == "api" || ot == "blocked" {
				insertAt = i + 1
			} else {
				break
			}
		}
		updated := make([]any, 0, len(kept)+1)
		updated = append(updated, kept[:insertAt]...)
		updated = append(updated, newRule)
		updated = append(updated, kept[insertAt:]...)
		routing["rules"] = updated
	} else {
		routing["rules"] = kept
	}
	tpl["routing"] = routing
}

func removeManagedRuleForTag(tpl map[string]any, tag string) {
	routing := asMap(tpl["routing"])
	oldRules := asSlice(routing["rules"])
	expectedRuleTag := managedRuleTag(tag)
	kept := make([]any, 0, len(oldRules))
	for _, item := range oldRules {
		rule := asMap(item)
		if strField(rule, "ruleTag") == expectedRuleTag {
			continue
		}
		kept = append(kept, item)
	}
	routing["rules"] = kept
	tpl["routing"] = routing
}

func parseOutboundRecord(raw map[string]any, idx int, domainMap map[string][]string) outboundRecord {
	tag := strField(raw, "tag")
	proto := strings.ToLower(strField(raw, "protocol"))
	settings := asMap(raw["settings"])
	stream := asMap(raw["streamSettings"])

	rec := outboundRecord{
		View: OutboundView{
			Tag:       tag,
			Protocol:  proto,
			IsDefault: idx == 0,
			Builtin:   isBuiltinOutboundTag(tag),
			Domains:   domainMap[tag],
		},
	}
	if rec.View.Domains == nil {
		rec.View.Domains = []string{}
	}

	switch proto {
	case "socks", "http":
		servers := asSlice(settings["servers"])
		if len(servers) > 0 {
			srv := asMap(servers[0])
			rec.View.Address = strField(srv, "address")
			rec.View.Port = intField(srv, "port")
			users := asSlice(srv["users"])
			if len(users) > 0 {
				u := asMap(users[0])
				rec.View.Username = strField(u, "user")
				rec.Password = strField(u, "pass")
				rec.View.HasPassword = rec.Password != ""
			}
		}
		rec.View.RawSummary = fmt.Sprintf("%s://%s:%d", proto, rec.View.Address, rec.View.Port)
	case "vless":
		vnext := asSlice(settings["vnext"])
		if len(vnext) > 0 {
			srv := asMap(vnext[0])
			rec.View.Address = strField(srv, "address")
			rec.View.Port = intField(srv, "port")
			users := asSlice(srv["users"])
			if len(users) > 0 {
				u := asMap(users[0])
				rec.UUID = strField(u, "id")
				rec.View.HasUUID = rec.UUID != ""
				rec.View.Flow = strField(u, "flow")
			}
		}
		rec.View.Network = strField(stream, "network")
		if rec.View.Network == "" {
			rec.View.Network = "tcp"
		}
		rec.View.Security = strField(stream, "security")
		if rec.View.Security == "" {
			rec.View.Security = "none"
		}
		if rec.View.Security == "tls" {
			rec.View.SNI = strField(asMap(stream["tlsSettings"]), "serverName")
		} else if rec.View.Security == "reality" {
			rs := asMap(stream["realitySettings"])
			rec.View.SNI = strField(rs, "serverName")
			rec.View.PublicKey = strField(rs, "publicKey")
			if rec.View.PublicKey == "" {
				rec.View.PublicKey = strField(rs, "password")
			}
			rec.View.ShortID = strField(rs, "shortId")
		}
		switch rec.View.Network {
		case "ws":
			rec.View.Path = strField(asMap(stream["wsSettings"]), "path")
		case "xhttp":
			rec.View.Path = strField(asMap(stream["xhttpSettings"]), "path")
		case "grpc":
			rec.View.Path = strField(asMap(stream["grpcSettings"]), "serviceName")
		}
		rec.View.RawSummary = fmt.Sprintf("vless://%s:%d (%s/%s)", rec.View.Address, rec.View.Port, rec.View.Network, rec.View.Security)
	case "shadowsocks":
		servers := asSlice(settings["servers"])
		if len(servers) > 0 {
			srv := asMap(servers[0])
			rec.View.Address = strField(srv, "address")
			rec.View.Port = intField(srv, "port")
			rec.View.Method = strField(srv, "method")
			rec.Password = strField(srv, "password")
			rec.View.HasPassword = rec.Password != ""
		}
		rec.View.RawSummary = fmt.Sprintf("ss://%s:%d (%s)", rec.View.Address, rec.View.Port, rec.View.Method)
	case "trojan":
		servers := asSlice(settings["servers"])
		if len(servers) > 0 {
			srv := asMap(servers[0])
			rec.View.Address = strField(srv, "address")
			rec.View.Port = intField(srv, "port")
			rec.Password = strField(srv, "password")
			rec.View.HasPassword = rec.Password != ""
		}
		rec.View.Security = strField(stream, "security")
		if rec.View.Security == "" {
			rec.View.Security = "tls"
		}
		rec.View.SNI = strField(asMap(stream["tlsSettings"]), "serverName")
		rec.View.RawSummary = fmt.Sprintf("trojan://%s:%d", rec.View.Address, rec.View.Port)
	case "freedom":
		rec.View.RawSummary = "本机 VPS 直连出网"
	case "blackhole":
		rec.View.RawSummary = "拦截 / 丢弃流量"
	default:
		rec.View.RawSummary = proto
	}
	return rec
}

func buildXrayOutboundObject(p outboundPayload, existing *outboundRecord) (map[string]any, error) {
	tag := strings.TrimSpace(p.Tag)
	if !validOutboundTagRe.MatchString(tag) {
		return nil, errors.New("节点标识仅允许字母、数字、点、横杠或下划线，长度 1-48")
	}
	if isBuiltinOutboundTag(tag) {
		return nil, errors.New("不能使用系统保留标识 direct / blocked / api")
	}
	proto := strings.ToLower(strings.TrimSpace(p.Protocol))
	addr := strings.TrimSpace(p.Address)
	if addr == "" || p.Port <= 0 || p.Port > 65535 {
		return nil, errors.New("请填写有效的服务器地址与端口 (1-65535)")
	}

	effectivePassword := p.Password
	if effectivePassword == "" && existing != nil && existing.View.Protocol == proto {
		effectivePassword = existing.Password
	}
	effectiveUUID := strings.TrimSpace(p.UUID)
	if effectiveUUID == "" && existing != nil && existing.View.Protocol == proto {
		effectiveUUID = existing.UUID
	}

	switch proto {
	case "socks", "http":
		srv := map[string]any{
			"address": addr,
			"port":    p.Port,
		}
		if strings.TrimSpace(p.Username) != "" || effectivePassword != "" {
			srv["users"] = []any{
				map[string]any{"user": strings.TrimSpace(p.Username), "pass": effectivePassword},
			}
		}
		return map[string]any{
			"tag":      tag,
			"protocol": proto,
			"settings": map[string]any{"servers": []any{srv}},
		}, nil

	case "vless":
		if effectiveUUID == "" {
			return nil, errors.New("VLESS 节点必须填写 UUID")
		}
		user := map[string]any{
			"id":         effectiveUUID,
			"encryption": "none",
		}
		if strings.TrimSpace(p.Flow) != "" {
			user["flow"] = strings.TrimSpace(p.Flow)
		}
		network := strings.ToLower(strings.TrimSpace(p.Network))
		if network == "" {
			network = "tcp"
		}
		switch network {
		case "tcp", "ws", "xhttp", "grpc":
		default:
			return nil, fmt.Errorf("不支持的 VLESS 传输协议: %s", network)
		}
		security := strings.ToLower(strings.TrimSpace(p.Security))
		if security == "" {
			security = "reality"
		}
		switch security {
		case "none", "tls", "reality":
		default:
			return nil, fmt.Errorf("不支持的 VLESS 安全传输: %s", security)
		}
		stream := map[string]any{
			"network":  network,
			"security": security,
		}
		sni := strings.TrimSpace(p.SNI)
		if sni == "" {
			sni = addr
		}
		switch security {
		case "tls":
			stream["tlsSettings"] = map[string]any{
				"serverName":    sni,
				"allowInsecure": false,
				"fingerprint":   "chrome",
			}
		case "reality":
			if strings.TrimSpace(p.PublicKey) == "" {
				return nil, errors.New("VLESS Reality 节点必须填写 PublicKey")
			}
			stream["realitySettings"] = map[string]any{
				"serverName":  sni,
				"fingerprint": "chrome",
				"publicKey":   strings.TrimSpace(p.PublicKey),
				"shortId":     strings.TrimSpace(p.ShortID),
				"spiderX":     "/",
			}
		}
		switch network {
		case "ws":
			path := strings.TrimSpace(p.Path)
			if path == "" {
				path = "/"
			}
			stream["wsSettings"] = map[string]any{"path": path}
		case "xhttp":
			path := strings.TrimSpace(p.Path)
			if path == "" {
				path = "/"
			}
			stream["xhttpSettings"] = map[string]any{"path": path}
		case "grpc":
			stream["grpcSettings"] = map[string]any{"serviceName": strings.TrimSpace(p.Path)}
		}
		return map[string]any{
			"tag":      tag,
			"protocol": "vless",
			"settings": map[string]any{
				"vnext": []any{
					map[string]any{
						"address": addr,
						"port":    p.Port,
						"users":   []any{user},
					},
				},
			},
			"streamSettings": stream,
		}, nil

	case "shadowsocks":
		method := strings.TrimSpace(p.Method)
		if method == "" {
			method = "aes-256-gcm"
		}
		switch method {
		case "aes-256-gcm", "aes-128-gcm", "chacha20-ietf-poly1305", "2022-blake3-aes-128-gcm", "2022-blake3-aes-256-gcm", "2022-blake3-chacha20-poly1305":
		default:
			return nil, fmt.Errorf("不支持的 Shadowsocks 加密方式: %s", method)
		}
		if effectivePassword == "" {
			return nil, errors.New("Shadowsocks 节点必须填写密码")
		}
		return map[string]any{
			"tag":      tag,
			"protocol": "shadowsocks",
			"settings": map[string]any{
				"servers": []any{
					map[string]any{
						"address":  addr,
						"port":     p.Port,
						"method":   method,
						"password": effectivePassword,
					},
				},
			},
		}, nil

	case "trojan":
		if effectivePassword == "" {
			return nil, errors.New("Trojan 节点必须填写密码")
		}
		sni := strings.TrimSpace(p.SNI)
		if sni == "" {
			sni = addr
		}
		return map[string]any{
			"tag":      tag,
			"protocol": "trojan",
			"settings": map[string]any{
				"servers": []any{
					map[string]any{
						"address":  addr,
						"port":     p.Port,
						"password": effectivePassword,
					},
				},
			},
			"streamSettings": map[string]any{
				"network":  "tcp",
				"security": "tls",
				"tlsSettings": map[string]any{
					"serverName":  sni,
					"fingerprint": "chrome",
				},
			},
		}, nil

	default:
		return nil, fmt.Errorf("不支持的出口协议: %s（支持 socks / http / vless / shadowsocks / trojan）", proto)
	}
}

func (m *module) loadOutboundRecords(ctx context.Context) ([]outboundRecord, string, error) {
	tpl, _, err := m.readXrayTemplate(ctx)
	if err != nil {
		return []outboundRecord{}, "", err
	}
	domainMap := collectManagedDomains(tpl)
	rawList := asSlice(tpl["outbounds"])
	records := make([]outboundRecord, 0, len(rawList))
	defaultTag := ""
	for i, item := range rawList {
		rec := parseOutboundRecord(asMap(item), i, domainMap)
		if i == 0 {
			defaultTag = rec.View.Tag
		}
		records = append(records, rec)
	}
	return records, defaultTag, nil
}

func (m *module) loadOutboundViews() ([]OutboundView, string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	records, defaultTag, err := m.loadOutboundRecords(ctx)
	if err != nil {
		return []OutboundView{}, "", err
	}
	views := make([]OutboundView, 0, len(records))
	for _, r := range records {
		views = append(views, r.View)
	}
	return views, defaultTag, nil
}

func (m *module) listOutboundsHandler(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	records, defaultTag, err := m.loadOutboundRecords(c.Request.Context())
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	views := make([]OutboundView, 0, len(records))
	for _, r := range records {
		views = append(views, r.View)
	}
	c.JSON(http.StatusOK, gin.H{
		"success":     true,
		"default_tag": defaultTag,
		"outbounds":   views,
	})
}

func (m *module) createOutboundHandler(c *gin.Context) {
	var p outboundPayload
	if err := c.ShouldBindJSON(&p); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	obj, err := buildXrayOutboundObject(p, nil)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	tag := strField(obj, "tag")

	m.xuiMu.Lock()
	defer m.xuiMu.Unlock()

	ctx := c.Request.Context()
	tpl, originalRaw, err := m.readXrayTemplate(ctx)
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	list := asSlice(tpl["outbounds"])
	for _, item := range list {
		if strField(asMap(item), "tag") == tag {
			fail(c, http.StatusConflict, fmt.Errorf("出口节点标识 %s 已存在", tag))
			return
		}
	}
	if p.SetDefault {
		list = append([]any{obj}, list...)
	} else {
		list = append(list, obj)
	}
	tpl["outbounds"] = list
	if p.Domains != nil {
		setManagedDomainRule(tpl, tag, *p.Domains)
	}

	if err := m.writeXrayTemplateAndRestart(ctx, originalRaw, tpl); err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, errTemplateConflict) {
			status = http.StatusConflict
		}
		fail(c, status, err)
		return
	}
	success(c, "出口节点已添加并重载 Xray", gin.H{"tag": tag})
}

func (m *module) updateOutboundHandler(c *gin.Context) {
	targetTag := strings.TrimSpace(c.Param("tag"))
	if isBuiltinOutboundTag(targetTag) {
		fail(c, http.StatusBadRequest, errors.New("内置节点 direct / blocked 不允许修改"))
		return
	}
	var p outboundPayload
	if err := c.ShouldBindJSON(&p); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	p.Tag = targetTag

	m.xuiMu.Lock()
	defer m.xuiMu.Unlock()

	ctx := c.Request.Context()
	tpl, originalRaw, err := m.readXrayTemplate(ctx)
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	list := asSlice(tpl["outbounds"])
	idx := -1
	for i, item := range list {
		if strField(asMap(item), "tag") == targetTag {
			idx = i
			break
		}
	}
	if idx < 0 {
		fail(c, http.StatusNotFound, fmt.Errorf("出口节点 %s 不存在", targetTag))
		return
	}
	existingRec := parseOutboundRecord(asMap(list[idx]), idx, collectManagedDomains(tpl))
	obj, err := buildXrayOutboundObject(p, &existingRec)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}

	list[idx] = obj
	if p.SetDefault && idx != 0 {
		reordered := make([]any, 0, len(list))
		reordered = append(reordered, obj)
		reordered = append(reordered, list[:idx]...)
		reordered = append(reordered, list[idx+1:]...)
		list = reordered
	}
	tpl["outbounds"] = list
	if p.Domains != nil {
		setManagedDomainRule(tpl, targetTag, *p.Domains)
	}

	if err := m.writeXrayTemplateAndRestart(ctx, originalRaw, tpl); err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, errTemplateConflict) {
			status = http.StatusConflict
		}
		fail(c, status, err)
		return
	}
	success(c, "出口节点已更新并重载 Xray", gin.H{"tag": targetTag})
}

func (m *module) deleteOutboundHandler(c *gin.Context) {
	targetTag := strings.TrimSpace(c.Param("tag"))
	if isBuiltinOutboundTag(targetTag) {
		fail(c, http.StatusBadRequest, errors.New("内置节点 direct / blocked 不允许删除"))
		return
	}

	m.xuiMu.Lock()
	defer m.xuiMu.Unlock()

	ctx := c.Request.Context()
	tpl, originalRaw, err := m.readXrayTemplate(ctx)
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	if hasUnmanagedRuleReferences(tpl, targetTag) {
		fail(c, http.StatusConflict, fmt.Errorf("存在手动配置的路由规则引用了 %s，请先解除引用再删除", targetTag))
		return
	}

	list := asSlice(tpl["outbounds"])
	next := make([]any, 0, len(list))
	found := false
	for _, item := range list {
		if strField(asMap(item), "tag") == targetTag {
			found = true
			continue
		}
		next = append(next, item)
	}
	if !found {
		fail(c, http.StatusNotFound, fmt.Errorf("出口节点 %s 不存在", targetTag))
		return
	}
	if len(next) == 0 {
		fail(c, http.StatusBadRequest, errors.New("至少保留一个出站节点"))
		return
	}

	// Ensure deleting the current default never promotes an ineligible outbound (blocked/api) to index 0.
	if isIneligibleDefaultTag(strField(asMap(next[0]), "tag")) {
		directIdx := -1
		for i, item := range next {
			if !isIneligibleDefaultTag(strField(asMap(item), "tag")) {
				directIdx = i
				break
			}
		}
		if directIdx > 0 {
			chosen := next[directIdx]
			reordered := make([]any, 0, len(next))
			reordered = append(reordered, chosen)
			reordered = append(reordered, next[:directIdx]...)
			reordered = append(reordered, next[directIdx+1:]...)
			next = reordered
		}
	}

	tpl["outbounds"] = next
	removeManagedRuleForTag(tpl, targetTag)

	if err := m.writeXrayTemplateAndRestart(ctx, originalRaw, tpl); err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, errTemplateConflict) {
			status = http.StatusConflict
		}
		fail(c, status, err)
		return
	}
	success(c, "出口节点已删除并重载 Xray", nil)
}

func (m *module) setDefaultOutboundHandler(c *gin.Context) {
	targetTag := strings.TrimSpace(c.Param("tag"))
	if isIneligibleDefaultTag(targetTag) {
		fail(c, http.StatusBadRequest, errors.New("不能将 blocked / api 设为默认出口"))
		return
	}

	m.xuiMu.Lock()
	defer m.xuiMu.Unlock()

	ctx := c.Request.Context()
	tpl, originalRaw, err := m.readXrayTemplate(ctx)
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	list := asSlice(tpl["outbounds"])
	idx := -1
	for i, item := range list {
		if strField(asMap(item), "tag") == targetTag {
			idx = i
			break
		}
	}
	if idx < 0 {
		fail(c, http.StatusNotFound, fmt.Errorf("出口节点 %s 不存在", targetTag))
		return
	}
	if idx > 0 {
		chosen := list[idx]
		reordered := make([]any, 0, len(list))
		reordered = append(reordered, chosen)
		reordered = append(reordered, list[:idx]...)
		reordered = append(reordered, list[idx+1:]...)
		tpl["outbounds"] = reordered
		if err := m.writeXrayTemplateAndRestart(ctx, originalRaw, tpl); err != nil {
			status := http.StatusInternalServerError
			if errors.Is(err, errTemplateConflict) {
				status = http.StatusConflict
			}
			fail(c, status, err)
			return
		}
	}
	success(c, fmt.Sprintf("已将 %s 设为全局默认出口并重载 Xray", targetTag), gin.H{"default_tag": targetTag})
}

func (m *module) testOutboundHandler(c *gin.Context) {
	targetTag := strings.TrimSpace(c.Param("tag"))
	ctx, cancel := context.WithTimeout(c.Request.Context(), 10*time.Second)
	defer cancel()

	records, _, err := m.loadOutboundRecords(ctx)
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	var target *outboundRecord
	for i := range records {
		if records[i].View.Tag == targetTag {
			target = &records[i]
			break
		}
	}
	if target == nil {
		fail(c, http.StatusNotFound, fmt.Errorf("出口节点 %s 不存在", targetTag))
		return
	}

	start := time.Now()
	switch target.View.Protocol {
	case "freedom":
		ip, loc, err := probeExitIP(ctx, &http.Client{
			Timeout: 6 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		})
		if err != nil {
			fail(c, http.StatusBadGateway, fmt.Errorf("直连探测失败: %w", err))
			return
		}
		ms := time.Since(start).Milliseconds()
		success(c, fmt.Sprintf("直连可用 · 出口 IP %s (%s) · %dms", ip, loc, ms), gin.H{
			"test_type":         "direct_exit_ip",
			"reachable":         true,
			"protocol_verified": true,
			"latency_ms":        ms,
			"exit_ip":           ip,
			"location":          loc,
		})
	case "socks":
		var auth *proxy.Auth
		if target.View.Username != "" || target.Password != "" {
			auth = &proxy.Auth{User: target.View.Username, Password: target.Password}
		}
		dialer, err := proxy.SOCKS5("tcp", net.JoinHostPort(target.View.Address, strconv.Itoa(target.View.Port)), auth, &net.Dialer{Timeout: 6 * time.Second})
		if err != nil {
			fail(c, http.StatusBadGateway, errors.New("SOCKS5 代理初始化失败"))
			return
		}
		transport := &http.Transport{
			DialContext: func(dctx context.Context, network, addr string) (net.Conn, error) {
				if cd, ok := dialer.(proxy.ContextDialer); ok {
					return cd.DialContext(dctx, network, addr)
				}
				return dialer.Dial(network, addr)
			},
		}
		defer transport.CloseIdleConnections()
		ip, loc, err := probeExitIP(ctx, &http.Client{
			Transport: transport,
			Timeout:   8 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		})
		if err != nil {
			fail(c, http.StatusBadGateway, fmt.Errorf("SOCKS5 代理连通失败: %w", err))
			return
		}
		ms := time.Since(start).Milliseconds()
		success(c, fmt.Sprintf("SOCKS5 可用 · 出口 IP %s (%s) · %dms", ip, loc, ms), gin.H{
			"test_type":         "socks5_exit_ip",
			"reachable":         true,
			"protocol_verified": true,
			"latency_ms":        ms,
			"exit_ip":           ip,
			"location":          loc,
		})
	case "http":
		u := &url.URL{
			Scheme: "http",
			Host:   net.JoinHostPort(target.View.Address, strconv.Itoa(target.View.Port)),
		}
		if target.View.Username != "" || target.Password != "" {
			u.User = url.UserPassword(target.View.Username, target.Password)
		}
		transport := &http.Transport{Proxy: http.ProxyURL(u)}
		defer transport.CloseIdleConnections()
		ip, loc, err := probeExitIP(ctx, &http.Client{
			Transport: transport,
			Timeout:   8 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		})
		if err != nil {
			fail(c, http.StatusBadGateway, fmt.Errorf("HTTP 代理连通失败: %w", err))
			return
		}
		ms := time.Since(start).Milliseconds()
		success(c, fmt.Sprintf("HTTP 代理可用 · 出口 IP %s (%s) · %dms", ip, loc, ms), gin.H{
			"test_type":         "http_exit_ip",
			"reachable":         true,
			"protocol_verified": true,
			"latency_ms":        ms,
			"exit_ip":           ip,
			"location":          loc,
		})
	case "vless", "shadowsocks", "trojan":
		var d net.Dialer
		conn, err := d.DialContext(ctx, "tcp", net.JoinHostPort(target.View.Address, strconv.Itoa(target.View.Port)))
		if err != nil {
			fail(c, http.StatusBadGateway, fmt.Errorf("TCP 握手失败: %w", err))
			return
		}
		_ = conn.Close()
		ms := time.Since(start).Milliseconds()
		success(c, fmt.Sprintf("TCP 连通正常 · %s:%d · %dms", target.View.Address, target.View.Port, ms), gin.H{
			"test_type":         "tcp_handshake",
			"reachable":         true,
			"protocol_verified": false,
			"latency_ms":        ms,
		})
	default:
		fail(c, http.StatusBadRequest, fmt.Errorf("协议 %s 不支持连通测试", target.View.Protocol))
	}
}

func probeExitIP(ctx context.Context, client *http.Client) (string, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://ip-api.com/json/?fields=status,country,city,isp,query", nil)
	if err != nil {
		return "", "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", "", fmt.Errorf("出口探测服务返回 HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if err != nil {
		return "", "", err
	}
	var parsed struct {
		Status  string `json:"status"`
		Country string `json:"country"`
		City    string `json:"city"`
		ISP     string `json:"isp"`
		Query   string `json:"query"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil || parsed.Status != "success" || net.ParseIP(parsed.Query) == nil {
		return "", "", errors.New("出口 IP 探测返回无效响应")
	}
	loc := strings.TrimSpace(strings.Join([]string{parsed.Country, parsed.City, parsed.ISP}, " "))
	return parsed.Query, loc, nil
}
