package backend

import (
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
)

var validHostnameRe = regexp.MustCompile(`^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$`)

type inboundCreatePayload struct {
	Remark   string `json:"remark"`
	Protocol string `json:"protocol"`
	Listen   string `json:"listen"`
	Port     int    `json:"port"`
	Network  string `json:"network"`
	Security string `json:"security"`
	SNI      string `json:"sni"`
	Path     string `json:"path"`
	Method   string `json:"method"`
	Username string `json:"username"`
	Password string `json:"password"`
	Enable   *bool  `json:"enable"`
}

// InboundPublicView is the secret-safe inbound DTO returned to the UI (never includes private keys or passwords).
type InboundPublicView struct {
	ID        int64  `json:"id"`
	Remark    string `json:"remark"`
	Tag       string `json:"tag"`
	Listen    string `json:"listen"`
	Port      int    `json:"port"`
	Protocol  string `json:"protocol"`
	Network   string `json:"network"`
	Security  string `json:"security"`
	IsDefault bool   `json:"is_default"`
	Enable    bool   `json:"enable"`
	Up        int64  `json:"up"`
	Down      int64  `json:"down"`
}

func (m *module) registerInboundRoutes(r *gin.RouterGroup) {
	r.POST("/vpn-admin/inbounds", m.createInboundHandler)
	r.POST("/vpn-admin/inbounds/:id/toggle", m.toggleInboundHandler)
	r.DELETE("/vpn-admin/inbounds/:id", m.deleteInboundHandler)
}

func (m *module) sanitizeInbounds(raw []xuiInbound) []InboundPublicView {
	out := make([]InboundPublicView, 0, len(raw))
	for _, ib := range raw {
		netName := strField(ib.StreamSettings, "network")
		if netName == "" {
			netName = "tcp"
		}
		secName := strField(ib.StreamSettings, "security")
		if secName == "" {
			secName = "none"
		}
		out = append(out, InboundPublicView{
			ID:        ib.ID,
			Remark:    ib.Remark,
			Tag:       ib.Tag,
			Listen:    ib.Listen,
			Port:      ib.Port,
			Protocol:  ib.Protocol,
			Network:   netName,
			Security:  secName,
			IsDefault: ib.ID == m.cfg.defaultInbound,
			Enable:    ib.Enable,
			Up:        ib.Up,
			Down:      ib.Down,
		})
	}
	return out
}

func isReservedSystemPort(port int) bool {
	switch port {
	case 22, 25, 53, 80, 443, 465, 587, 993, 3001, 18080, 20265, 24989, 25082, 30265, 30266, 30268, 30269, 62799:
		return true
	default:
		return false
	}
}

func generateX25519Pair() (string, string, error) {
	priv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return "", "", err
	}
	privB64 := base64.RawURLEncoding.EncodeToString(priv.Bytes())
	pubB64 := base64.RawURLEncoding.EncodeToString(priv.PublicKey().Bytes())
	return privB64, pubB64, nil
}

func buildInboundAddPayload(p inboundCreatePayload) (map[string]any, error) {
	remark := strings.TrimSpace(p.Remark)
	if remark == "" {
		return nil, errors.New("请填写入站备注名称")
	}
	if len([]rune(remark)) > 48 {
		return nil, errors.New("入站备注长度不能超过 48 字符")
	}
	if p.Port < 1024 || p.Port > 65535 {
		return nil, errors.New("入站端口必须在 1024-65535 之间")
	}
	if isReservedSystemPort(p.Port) {
		return nil, fmt.Errorf("端口 %d 为系统/面板保留端口，请换用其他端口", p.Port)
	}
	listen := strings.TrimSpace(p.Listen)
	if listen != "" && listen != "0.0.0.0" && listen != "::" && listen != "127.0.0.1" {
		return nil, errors.New("监听地址仅支持留空(全网卡) / 0.0.0.0 / 127.0.0.1 / ::")
	}
	proto := strings.ToLower(strings.TrimSpace(p.Protocol))
	enable := true
	if p.Enable != nil {
		enable = *p.Enable
	}

	// Fail-closed proxy auth policy: non-loopback SOCKS/HTTP inbounds must enable username/password auth.
	if proto == "socks" || proto == "http" {
		user := strings.TrimSpace(p.Username)
		pass := p.Password
		if (user == "") != (pass == "") {
			return nil, errors.New("代理认证模式下用户名和密码必须同时填写")
		}
		if listen != "127.0.0.1" && (user == "" || pass == "") {
			return nil, errors.New("非本地监听的 SOCKS5 / HTTP 代理必须启用用户名密码认证，禁止暴露开放代理")
		}
	}

	var settings map[string]any
	var stream map[string]any

	switch proto {
	case "vless":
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
		case "reality", "none":
		default:
			return nil, fmt.Errorf("入站 VLESS 安全模式仅支持 reality 或 none（当前: %s）", security)
		}
		if security == "reality" && network == "ws" {
			return nil, errors.New("Xray 不支持 WebSocket + Reality 组合，请改用 TCP / XHTTP / gRPC")
		}

		settings = map[string]any{
			"clients":    []any{},
			"decryption": "none",
			"encryption": "none",
		}
		stream = map[string]any{
			"network":       network,
			"security":      security,
			"externalProxy": []any{},
		}
		switch network {
		case "tcp":
			stream["tcpSettings"] = map[string]any{
				"acceptProxyProtocol": false,
				"header":              map[string]any{"type": "none"},
			}
		case "ws":
			path := strings.TrimSpace(p.Path)
			if path == "" {
				path = "/"
			}
			stream["wsSettings"] = map[string]any{"path": path, "headers": map[string]any{}}
		case "xhttp":
			path := strings.TrimSpace(p.Path)
			if path == "" {
				path = "/"
			}
			stream["xhttpSettings"] = map[string]any{"path": path}
		case "grpc":
			svc := strings.TrimSpace(p.Path)
			if svc == "" {
				svc = "grpc"
			}
			stream["grpcSettings"] = map[string]any{"serviceName": svc}
		}
		if security == "reality" {
			sni := strings.TrimSpace(p.SNI)
			if sni == "" {
				sni = "www.bing.com"
			}
			if len(sni) > 253 || !validHostnameRe.MatchString(sni) {
				return nil, errors.New("Reality SNI 请填写合法的纯域名（例如 www.bing.com）")
			}
			privKey, pubKey, err := generateX25519Pair()
			if err != nil {
				return nil, fmt.Errorf("生成 X25519 密钥对失败: %w", err)
			}
			shortID, err := randomHex(8)
			if err != nil {
				return nil, fmt.Errorf("生成 ShortId 失败: %w", err)
			}
			stream["realitySettings"] = map[string]any{
				"show":         false,
				"xver":         0,
				"target":       sni + ":443",
				"serverNames":  []any{sni},
				"privateKey":   privKey,
				"minClientVer": "",
				"maxClientVer": "",
				"maxTimediff":  0,
				"shortIds":     []any{shortID},
				"mldsa65Seed":  "",
				"settings": map[string]any{
					"publicKey":     pubKey,
					"fingerprint":   "chrome",
					"serverName":    "",
					"spiderX":       "/",
					"mldsa65Verify": "",
				},
			}
		}

	case "shadowsocks":
		method := strings.TrimSpace(p.Method)
		if method == "" {
			method = "aes-256-gcm"
		}
		switch method {
		case "aes-256-gcm", "aes-128-gcm", "chacha20-ietf-poly1305", "2022-blake3-aes-128-gcm", "2022-blake3-aes-256-gcm":
		default:
			return nil, fmt.Errorf("不支持的 Shadowsocks 加密方式: %s", method)
		}
		pw := p.Password
		if pw == "" {
			rawLen := 16
			if method == "2022-blake3-aes-256-gcm" {
				rawLen = 32
			}
			b := make([]byte, rawLen)
			if _, err := rand.Read(b); err != nil {
				return nil, err
			}
			pw = base64.StdEncoding.EncodeToString(b)
		} else if strings.HasPrefix(method, "2022-") {
			want := 16
			if method == "2022-blake3-aes-256-gcm" {
				want = 32
			}
			raw, err := base64.StdEncoding.Strict().DecodeString(pw)
			if err != nil || len(raw) != want || base64.StdEncoding.EncodeToString(raw) != pw {
				return nil, fmt.Errorf("Shadowsocks 2022 密钥必须为 %d 字节的标准 Base64（留空可自动生成）", want)
			}
		}
		settings = map[string]any{
			"method":   method,
			"password": pw,
			"network":  "tcp,udp",
			"clients":  []any{},
		}
		stream = map[string]any{
			"network":       "tcp",
			"security":      "none",
			"externalProxy": []any{},
		}

	case "socks":
		accounts := []any{}
		authMode := "noauth"
		user := strings.TrimSpace(p.Username)
		if user != "" {
			authMode = "password"
			accounts = append(accounts, map[string]any{
				"user": user,
				"pass": p.Password,
			})
		}
		settings = map[string]any{
			"auth":     authMode,
			"accounts": accounts,
			"udp":      true,
			"ip":       "127.0.0.1",
		}
		stream = map[string]any{
			"network":       "tcp",
			"security":      "none",
			"externalProxy": []any{},
		}

	case "http":
		accounts := []any{}
		user := strings.TrimSpace(p.Username)
		if user != "" {
			accounts = append(accounts, map[string]any{
				"user": user,
				"pass": p.Password,
			})
		}
		settings = map[string]any{
			"accounts":         accounts,
			"allowTransparent": false,
		}
		stream = map[string]any{
			"network":       "tcp",
			"security":      "none",
			"externalProxy": []any{},
		}

	default:
		return nil, fmt.Errorf("不支持的入站协议: %s（支持 vless / shadowsocks / socks / http）", proto)
	}

	return map[string]any{
		"remark":         remark,
		"enable":         enable,
		"expiryTime":     int64(0),
		"total":          int64(0),
		"listen":         listen,
		"port":           p.Port,
		"protocol":       proto,
		"settings":       settings,
		"streamSettings": stream,
		"sniffing": map[string]any{
			"enabled":      true,
			"destOverride": []any{"http", "tls", "quic", "fakedns"},
		},
	}, nil
}

func (m *module) createInboundHandler(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 16<<10)
	var p inboundCreatePayload
	if err := c.ShouldBindJSON(&p); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	payload, err := buildInboundAddPayload(p)
	if err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}

	m.xuiMu.Lock()
	existing, listErr := m.inbounds()
	if listErr != nil {
		m.xuiMu.Unlock()
		fail(c, http.StatusBadGateway, errors.New("无法读取当前入站列表以校验端口冲突，请稍后重试"))
		return
	}
	for _, ib := range existing {
		if ib.Port == p.Port {
			m.xuiMu.Unlock()
			fail(c, http.StatusConflict, fmt.Errorf("端口 %d 已被入站 #%d (%s) 占用", p.Port, ib.ID, ib.Remark))
			return
		}
	}
	addErr := m.xuiRequest(http.MethodPost, "/panel/api/inbounds/add", payload, nil)
	m.xuiMu.Unlock()

	if addErr != nil {
		fail(c, http.StatusBadGateway, fmt.Errorf("创建入站失败: %w", addErr))
		return
	}
	success(c, fmt.Sprintf("入站 %s (%s:%d) 已创建，请确保防火墙放行端口 %d", p.Remark, strings.ToUpper(p.Protocol), p.Port, p.Port), nil)
}

func (m *module) toggleInboundHandler(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4<<10)
	id, err := parseID(c)
	if err != nil || id <= 0 {
		fail(c, http.StatusBadRequest, errors.New("无效的入站 ID"))
		return
	}
	var body struct {
		Enable *bool `json:"enable" binding:"required"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	enable := *body.Enable
	if id == m.cfg.defaultInbound && !enable {
		fail(c, http.StatusConflict, fmt.Errorf("入站 #%d 为商城默认主入站，禁止停用以免中断全部客户连接", id))
		return
	}

	m.xuiMu.Lock()
	endpoint := "/panel/api/inbounds/setEnable/" + strconv.FormatInt(id, 10)
	reqErr := m.xuiRequest(http.MethodPost, endpoint, map[string]any{"enable": enable}, nil)
	m.xuiMu.Unlock()

	if reqErr != nil {
		fail(c, http.StatusBadGateway, fmt.Errorf("切换入站状态失败: %w", reqErr))
		return
	}
	if enable {
		success(c, fmt.Sprintf("入站 #%d 已启用", id), nil)
	} else {
		success(c, fmt.Sprintf("入站 #%d 已停用", id), nil)
	}
}

func (m *module) deleteInboundHandler(c *gin.Context) {
	id, err := parseID(c)
	if err != nil || id <= 0 {
		fail(c, http.StatusBadRequest, errors.New("无效的入站 ID"))
		return
	}
	if id == m.cfg.defaultInbound {
		fail(c, http.StatusConflict, fmt.Errorf("入站 #%d 为商城默认主入站，禁止删除以免中断全部客户连接", id))
		return
	}

	m.xuiMu.Lock()
	endpoint := "/panel/api/inbounds/del/" + strconv.FormatInt(id, 10)
	reqErr := m.xuiRequest(http.MethodPost, endpoint, map[string]any{}, nil)
	m.xuiMu.Unlock()

	if reqErr != nil {
		fail(c, http.StatusBadGateway, fmt.Errorf("删除入站失败: %w", reqErr))
		return
	}
	success(c, fmt.Sprintf("入站 #%d 已删除", id), nil)
}
