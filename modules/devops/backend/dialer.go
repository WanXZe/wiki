package backend

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	xproxy "golang.org/x/net/proxy"
)

type ProxyConfig struct {
	Type     string `json:"type"` // none | socks5 | http
	Host     string `json:"host"`
	Port     int    `json:"port"`
	Addr     string `json:"addr,omitempty"` // legacy "host:port" compatibility
	Username string `json:"username"`
	Password string `json:"password"`
}

func (p ProxyConfig) resolvedHostPort() (string, int) {
	host := strings.TrimSpace(p.Host)
	port := p.Port
	if (host == "" || port <= 0) && strings.TrimSpace(p.Addr) != "" {
		if h, ps, err := net.SplitHostPort(strings.TrimSpace(p.Addr)); err == nil {
			host = strings.Trim(h, "[]")
			var pn int
			if _, serr := fmt.Sscanf(ps, "%d", &pn); serr == nil && pn > 0 && pn <= 65535 {
				port = pn
			}
		}
	}
	return host, port
}

type KnockStep struct {
	Port     int    `json:"port"`
	Protocol string `json:"protocol"` // tcp | udp
	Proto    string `json:"proto,omitempty"` // legacy compatibility
	DelayMs  int    `json:"delay_ms"`
}

// bufferedConn preserves bytes already buffered by bufio.Reader after HTTP CONNECT.
type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (b *bufferedConn) Read(p []byte) (int, error) {
	return b.r.Read(p)
}

// performPortKnocking sends the configured TCP/UDP knock sequence before SSH dial (capped at 10 steps)
func performPortKnocking(host string, steps []KnockStep) {
	if len(steps) > 10 {
		steps = steps[:10]
	}
	for _, st := range steps {
		if st.Port <= 0 || st.Port > 65535 {
			continue
		}
		proto := strings.ToLower(strings.TrimSpace(st.Protocol))
		if proto == "" {
			proto = strings.ToLower(strings.TrimSpace(st.Proto))
		}
		if proto != "udp" {
			proto = "tcp"
		}
		addr := net.JoinHostPort(host, fmt.Sprintf("%d", st.Port))
		conn, err := net.DialTimeout(proto, addr, 400*time.Millisecond)
		if err == nil {
			if proto == "udp" {
				_, _ = conn.Write([]byte("knock"))
			}
			_ = conn.Close()
		}
		delay := st.DelayMs
		if delay <= 0 {
			delay = 150
		}
		if delay > 3000 {
			delay = 3000
		}
		time.Sleep(time.Duration(delay) * time.Millisecond)
	}
}

func dialTCPWithProxy(targetAddr string, pcfg ProxyConfig, timeout time.Duration) (net.Conn, error) {
	baseDialer := &net.Dialer{
		Timeout:   timeout,
		KeepAlive: 25 * time.Second,
	}

	pType := strings.ToLower(strings.TrimSpace(pcfg.Type))
	pHost, pPort := pcfg.resolvedHostPort()
	if pType == "" || pType == "none" || pHost == "" || pPort <= 0 {
		return baseDialer.Dial("tcp", targetAddr)
	}

	proxyAddr := net.JoinHostPort(pHost, fmt.Sprintf("%d", pPort))
	switch pType {
	case "socks5":
		var auth *xproxy.Auth
		if pcfg.Username != "" {
			auth = &xproxy.Auth{User: pcfg.Username, Password: pcfg.Password}
		}
		d, err := xproxy.SOCKS5("tcp", proxyAddr, auth, baseDialer)
		if err != nil {
			return nil, fmt.Errorf("SOCKS5 代理初始化失败: %w", err)
		}
		return d.Dial("tcp", targetAddr)

	case "http", "https":
		conn, err := baseDialer.Dial("tcp", proxyAddr)
		if err != nil {
			return nil, fmt.Errorf("HTTP 代理连接失败: %w", err)
		}
		_ = conn.SetDeadline(time.Now().Add(timeout))
		req := fmt.Sprintf("CONNECT %s HTTP/1.1\r\nHost: %s\r\n", targetAddr, targetAddr)
		if pcfg.Username != "" {
			cred := base64.StdEncoding.EncodeToString([]byte(pcfg.Username + ":" + pcfg.Password))
			req += "Proxy-Authorization: Basic " + cred + "\r\n"
		}
		req += "\r\n"
		if _, err := conn.Write([]byte(req)); err != nil {
			_ = conn.Close()
			return nil, err
		}
		br := bufio.NewReader(conn)
		resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodConnect})
		if err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("HTTP 代理握手失败: %w", err)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != 200 {
			_ = conn.Close()
			return nil, fmt.Errorf("HTTP 代理拒绝 CONNECT: %s", resp.Status)
		}
		_ = conn.SetDeadline(time.Time{})
		if br.Buffered() > 0 {
			return &bufferedConn{Conn: conn, r: br}, nil
		}
		return conn, nil

	default:
		return baseDialer.Dial("tcp", targetAddr)
	}
}

func (h *handler) buildSSHClientConfig(d *Device) (*ssh.ClientConfig, error) {
	username := d.Username
	authType := d.AuthType
	password := h.vault.Decrypt(d.Password)
	privateKey := h.vault.Decrypt(d.PrivateKey)
	passphrase := h.vault.Decrypt(d.Passphrase)

	// If device references a shared encrypted credential in devops_credentials, enforce same-user ownership
	if d.CredentialID > 0 {
		var cUser, cType, cSecret, cPass string
		err := h.db.QueryRow(`SELECT username, auth_type, enc_secret, enc_passphrase FROM devops_credentials WHERE id = ? AND user_id = ?`, d.CredentialID, d.UserID).
			Scan(&cUser, &cType, &cSecret, &cPass)
		if err == nil {
			if cUser != "" {
				username = cUser
			}
			authType = cType
			if cType == "key" {
				privateKey = h.vault.Decrypt(cSecret)
				passphrase = h.vault.Decrypt(cPass)
			} else {
				password = h.vault.Decrypt(cSecret)
			}
		}
	}

	var authMethods []ssh.AuthMethod
	if authType == "key" && strings.TrimSpace(privateKey) != "" {
		var signer ssh.Signer
		var err error
		if passphrase != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase([]byte(privateKey), []byte(passphrase))
		} else {
			signer, err = ssh.ParsePrivateKey([]byte(privateKey))
		}
		if err != nil {
			return nil, fmt.Errorf("SSH 私钥解析失败: %w", err)
		}
		authMethods = append(authMethods, ssh.PublicKeys(signer))
	}
	if password != "" {
		authMethods = append(authMethods, ssh.Password(password))
		authMethods = append(authMethods, ssh.KeyboardInteractive(func(user, instruction string, questions []string, echos []bool) ([]string, error) {
			ans := make([]string, len(questions))
			for i := range questions {
				ans[i] = password
			}
			return ans, nil
		}))
	}

	return &ssh.ClientConfig{
		User:            username,
		Auth:            authMethods,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         10 * time.Second,
	}, nil
}

// dialSSHAdvanced supports Port Knocking + SOCKS5/HTTP Proxy + Multi-hop Jump Host Chain + Shared Vault Credentials.
// Returns the final SSH client plus a cleanup function that closes all intermediate jump clients too.
func (h *handler) dialSSHAdvanced(d *Device) (*ssh.Client, func(), error) {
	isAdmin := isAdminUserID(h.db, d.UserID)
	if !isAdmin && isRestrictedHost(d.Host) {
		return nil, nil, fmt.Errorf("安全拦截：普通成员禁止连接回环、内网或云元数据主机 (%s)", d.Host)
	}

	// 1. Optional Port Knocking
	if strings.TrimSpace(d.KnockJSON) != "" && d.KnockJSON != "[]" {
		var steps []KnockStep
		if json.Unmarshal([]byte(d.KnockJSON), &steps) == nil && len(steps) > 0 {
			performPortKnocking(d.Host, steps)
		}
	}

	// 2. Parse optional proxy
	var pcfg ProxyConfig
	if strings.TrimSpace(d.ProxyJSON) != "" && d.ProxyJSON != "{}" {
		_ = json.Unmarshal([]byte(d.ProxyJSON), &pcfg)
	}
	if !isAdmin && strings.TrimSpace(pcfg.Host) != "" && isRestrictedHost(pcfg.Host) {
		return nil, nil, fmt.Errorf("安全拦截：普通成员禁止通过内网或回环代理连接")
	}

	// 3. Parse optional jump host chain (array of device IDs)
	var jumpIDs []int64
	if strings.TrimSpace(d.JumpChainJSON) != "" && d.JumpChainJSON != "[]" {
		_ = json.Unmarshal([]byte(d.JumpChainJSON), &jumpIDs)
	}

	// Build full hop sequence: [jump1, jump2, ..., target]
	hops := make([]*Device, 0, len(jumpIDs)+1)
	seen := map[int64]bool{d.ID: true}
	for _, jid := range jumpIDs {
		if jid <= 0 || seen[jid] {
			continue
		}
		seen[jid] = true
		if jd, err := h.getDevice(jid); err == nil && jd.UserID == d.UserID {
			hops = append(hops, jd)
		}
	}
	hops = append(hops, d)

	var openedClients []*ssh.Client
	cleanup := func() {
		for i := len(openedClients) - 1; i >= 0; i-- {
			_ = openedClients[i].Close()
		}
	}

	var prevClient *ssh.Client
	for idx, hop := range hops {
		if !isAdmin && isRestrictedHost(hop.Host) {
			cleanup()
			return nil, nil, fmt.Errorf("安全拦截：节点 %s 指向受限内网或回环地址", hop.Name)
		}
		cfg, err := h.buildSSHClientConfig(hop)
		if err != nil {
			cleanup()
			return nil, nil, fmt.Errorf("节点 %s 认证配置错误: %w", hop.Name, err)
		}
		addr := net.JoinHostPort(hop.Host, fmt.Sprintf("%d", hop.Port))

		var rawConn net.Conn
		if idx == 0 {
			rawConn, err = dialTCPWithProxy(addr, pcfg, 10*time.Second)
		} else {
			rawConn, err = prevClient.Dial("tcp", addr)
		}
		if err != nil {
			cleanup()
			return nil, nil, fmt.Errorf("连接节点 %s (%s) 失败: %w", hop.Name, addr, err)
		}

		c, chans, reqs, err := ssh.NewClientConn(rawConn, addr, cfg)
		if err != nil {
			_ = rawConn.Close()
			cleanup()
			return nil, nil, fmt.Errorf("SSH 握手 %s 失败: %w", hop.Name, err)
		}
		client := ssh.NewClient(c, chans, reqs)
		openedClients = append(openedClients, client)
		prevClient = client
	}

	// Application-layer SSH keepalive heartbeat goroutine on the final client
	finalClient := prevClient
	stopHB := make(chan struct{})
	go func() {
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				_, _, err := finalClient.SendRequest("keepalive@openssh.com", true, nil)
				if err != nil {
					return
				}
			case <-stopHB:
				return
			}
		}
	}()

	var cleanupOnce sync.Once
	fullCleanup := func() {
		cleanupOnce.Do(func() {
			close(stopHB)
			cleanup()
		})
	}

	return finalClient, fullCleanup, nil
}
