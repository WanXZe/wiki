package backend

import (
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"golang.org/x/crypto/ssh"
)

type TunnelConfig struct {
	ID         int64     `json:"id"`
	UserID     int64     `json:"user_id"`
	DeviceID   int64     `json:"device_id"`
	Name       string    `json:"name"`
	Mode       string    `json:"mode"` // local | remote | dynamic
	LocalAddr  string    `json:"local_addr"`
	RemoteAddr string    `json:"remote_addr"`
	AutoStart  bool      `json:"auto_start"`
	Running    bool      `json:"running"`
	ActiveConn int64     `json:"active_conn"`
	BytesIn    int64     `json:"bytes_in"`
	BytesOut   int64     `json:"bytes_out"`
	LastError  string    `json:"last_error"`
	CreatedAt  time.Time `json:"created_at"`
}

type activeTunnel struct {
	id         int64
	listener   net.Listener
	cleanupSSH func()
	activeConn atomic.Int64
	bytesIn    atomic.Int64
	bytesOut   atomic.Int64
	errMu      sync.RWMutex
	lastErr    string
	stopOnce   sync.Once
}

func (a *activeTunnel) setErr(msg string) {
	a.errMu.Lock()
	a.lastErr = msg
	a.errMu.Unlock()
}

func (a *activeTunnel) getErr() string {
	a.errMu.RLock()
	defer a.errMu.RUnlock()
	return a.lastErr
}

func (a *activeTunnel) stop() {
	a.stopOnce.Do(func() {
		if a.listener != nil {
			_ = a.listener.Close()
		}
		if a.cleanupSSH != nil {
			a.cleanupSSH()
		}
	})
}

type tunnelManager struct {
	mu      sync.Mutex
	running map[int64]*activeTunnel
}

func newTunnelManager() *tunnelManager {
	return &tunnelManager{running: make(map[int64]*activeTunnel)}
}

func (m *tunnelManager) get(id int64) *activeTunnel {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.running[id]
}

func (m *tunnelManager) stop(id int64) {
	m.mu.Lock()
	a := m.running[id]
	delete(m.running, id)
	m.mu.Unlock()
	if a != nil {
		a.stop()
	}
}

func (m *tunnelManager) stopIfMatch(id int64, target *activeTunnel) {
	m.mu.Lock()
	if m.running[id] == target {
		delete(m.running, id)
	}
	m.mu.Unlock()
	if target != nil {
		target.stop()
	}
}

func (m *tunnelManager) put(id int64, a *activeTunnel) {
	m.mu.Lock()
	old := m.running[id]
	m.running[id] = a
	m.mu.Unlock()
	if old != nil {
		old.stop()
	}
}

func pipeBiDir(c1, c2 net.Conn, a *activeTunnel) {
	a.activeConn.Add(1)
	defer a.activeConn.Add(-1)
	defer c1.Close()
	defer c2.Close()

	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		n, _ := io.Copy(c2, c1)
		a.bytesOut.Add(n)
	}()
	go func() {
		defer wg.Done()
		n, _ := io.Copy(c1, c2)
		a.bytesIn.Add(n)
	}()
	wg.Wait()
}

// Minimal pure-Go SOCKS5 server over SSH client for Dynamic Port Forwarding (-D)
func handleSocks5Conn(local net.Conn, sshClient *ssh.Client, a *activeTunnel) {
	defer local.Close()
	buf := make([]byte, 260)
	if _, err := io.ReadFull(local, buf[:2]); err != nil || buf[0] != 0x05 {
		return
	}
	nMethods := int(buf[1])
	if _, err := io.ReadFull(local, buf[:nMethods]); err != nil {
		return
	}
	// No authentication required
	_, _ = local.Write([]byte{0x05, 0x00})

	// Request header: VER CMD RSV ATYP
	if _, err := io.ReadFull(local, buf[:4]); err != nil || buf[0] != 0x05 || buf[1] != 0x01 {
		_, _ = local.Write([]byte{0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0})
		return
	}
	var host string
	switch buf[3] {
	case 0x01: // IPv4
		if _, err := io.ReadFull(local, buf[:4]); err != nil {
			return
		}
		host = net.IP(buf[:4]).String()
	case 0x03: // Domain
		if _, err := io.ReadFull(local, buf[:1]); err != nil {
			return
		}
		dlen := int(buf[0])
		if _, err := io.ReadFull(local, buf[:dlen]); err != nil {
			return
		}
		host = string(buf[:dlen])
	case 0x04: // IPv6
		if _, err := io.ReadFull(local, buf[:16]); err != nil {
			return
		}
		host = net.IP(buf[:16]).String()
	default:
		return
	}
	if _, err := io.ReadFull(local, buf[:2]); err != nil {
		return
	}
	port := binary.BigEndian.Uint16(buf[:2])
	target := net.JoinHostPort(host, fmt.Sprintf("%d", port))

	remote, err := sshClient.Dial("tcp", target)
	if err != nil {
		_, _ = local.Write([]byte{0x05, 0x04, 0x00, 0x01, 0, 0, 0, 0, 0, 0})
		return
	}
	_, _ = local.Write([]byte{0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0})
	pipeBiDir(local, remote, a)
}

func (h *handler) listTunnels(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	devID := strings.TrimSpace(c.Query("device_id"))
	query := `SELECT id, user_id, device_id, name, mode, local_addr, remote_addr, auto_start, created_at FROM devops_tunnels WHERE user_id = ?`
	args := []any{claims.UserID}
	if devID != "" {
		query += ` AND device_id = ?`
		args = append(args, devID)
	}
	query += ` ORDER BY id DESC`
	rows, err := h.db.Query(query, args...)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()

	items := make([]TunnelConfig, 0)
	for rows.Next() {
		var t TunnelConfig
		var autoStart int
		if err := rows.Scan(&t.ID, &t.UserID, &t.DeviceID, &t.Name, &t.Mode, &t.LocalAddr, &t.RemoteAddr, &autoStart, &t.CreatedAt); err == nil {
			t.AutoStart = autoStart == 1
			if act := h.tunnels.get(t.ID); act != nil {
				t.Running = true
				t.ActiveConn = act.activeConn.Load()
				t.BytesIn = act.bytesIn.Load()
				t.BytesOut = act.bytesOut.Load()
				t.LastError = act.getErr()
			}
			items = append(items, t)
		}
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handler) createTunnel(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	var req struct {
		DeviceID   int64  `json:"device_id" binding:"required"`
		Name       string `json:"name" binding:"required"`
		Mode       string `json:"mode" binding:"required"` // local | remote | dynamic
		LocalAddr  string `json:"local_addr" binding:"required"`
		RemoteAddr string `json:"remote_addr"`
		AutoStart  bool   `json:"auto_start"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if _, ok := h.getOwnedDevice(c, req.DeviceID); !ok {
		return
	}
	mode := strings.ToLower(req.Mode)
	if mode != "local" && mode != "remote" && mode != "dynamic" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "mode must be local, remote, or dynamic"})
		return
	}
	auto := 0
	if req.AutoStart {
		auto = 1
	}
	res, err := h.db.Exec(`
		INSERT INTO devops_tunnels (user_id, device_id, name, mode, local_addr, remote_addr, auto_start, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		claims.UserID, req.DeviceID, strings.TrimSpace(req.Name), mode, strings.TrimSpace(req.LocalAddr), strings.TrimSpace(req.RemoteAddr), auto, time.Now().UTC(),
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	id, _ := res.LastInsertId()
	c.JSON(http.StatusCreated, gin.H{"id": id})
}

func (h *handler) deleteTunnel(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	id, err := strconv.ParseInt(c.Param("tid"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid tunnel id"})
		return
	}
	var ownerID int64
	if err := h.db.QueryRow(`SELECT user_id FROM devops_tunnels WHERE id = ?`, id).Scan(&ownerID); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "tunnel not found"})
		return
	}
	if ownerID != claims.UserID {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权删除他人隧道"})
		return
	}
	h.tunnels.stop(id)
	_, _ = h.db.Exec(`DELETE FROM devops_tunnels WHERE id = ? AND user_id = ?`, id, claims.UserID)
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) startTunnel(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	tid, err := strconv.ParseInt(c.Param("tid"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid tunnel id"})
		return
	}
	var t TunnelConfig
	if err := h.db.QueryRow(`SELECT id, user_id, device_id, name, mode, local_addr, remote_addr FROM devops_tunnels WHERE id = ?`, tid).
		Scan(&t.ID, &t.UserID, &t.DeviceID, &t.Name, &t.Mode, &t.LocalAddr, &t.RemoteAddr); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "tunnel not found"})
		return
	}
	if t.UserID != claims.UserID {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权启动他人隧道"})
		return
	}
	dev, ok := h.getOwnedDevice(c, t.DeviceID)
	if !ok {
		return
	}

	sshClient, cleanup, err := h.dialSSHAdvanced(dev)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": "SSH 隧道连接失败: " + err.Error()})
		return
	}

	var ln net.Listener
	switch t.Mode {
	case "local":
		ln, err = net.Listen("tcp", t.LocalAddr)
	case "dynamic":
		// Unauthenticated SOCKS5 proxy must only bind to loopback
		lHost, _, splitErr := net.SplitHostPort(t.LocalAddr)
		ip := net.ParseIP(strings.Trim(lHost, "[]"))
		if splitErr != nil || (lHost != "localhost" && (ip == nil || !ip.IsLoopback())) {
			cleanup()
			c.JSON(http.StatusBadRequest, gin.H{"error": "Dynamic SOCKS5 隧道仅允许绑定回环地址（127.0.0.1 或 [::1]）"})
			return
		}
		ln, err = net.Listen("tcp", t.LocalAddr)
	case "remote":
		ln, err = sshClient.Listen("tcp", t.RemoteAddr)
	}
	if err != nil {
		cleanup()
		c.JSON(http.StatusBadGateway, gin.H{"error": "监听端口失败: " + err.Error()})
		return
	}

	act := &activeTunnel{id: t.ID, listener: ln, cleanupSSH: cleanup}
	h.tunnels.put(t.ID, act)

	go func() {
		defer h.tunnels.stopIfMatch(t.ID, act)
		for {
			inConn, err := ln.Accept()
			if err != nil {
				act.setErr(err.Error())
				return
			}
			switch t.Mode {
			case "local":
				go func(local net.Conn) {
					remote, err := sshClient.Dial("tcp", t.RemoteAddr)
					if err != nil {
						act.setErr(err.Error())
						_ = local.Close()
						return
					}
					pipeBiDir(local, remote, act)
				}(inConn)
			case "remote":
				go func(remote net.Conn) {
					local, err := net.DialTimeout("tcp", t.LocalAddr, 6*time.Second)
					if err != nil {
						act.setErr(err.Error())
						_ = remote.Close()
						return
					}
					pipeBiDir(local, remote, act)
				}(inConn)
			case "dynamic":
				go handleSocks5Conn(inConn, sshClient, act)
			}
		}
	}()

	c.JSON(http.StatusOK, gin.H{"ok": true, "running": true})
}

func (h *handler) stopTunnel(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	tid, err := strconv.ParseInt(c.Param("tid"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid tunnel id"})
		return
	}
	var ownerID int64
	if err := h.db.QueryRow(`SELECT user_id FROM devops_tunnels WHERE id = ?`, tid).Scan(&ownerID); err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "tunnel not found"})
		return
	}
	if ownerID != claims.UserID {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权停止他人隧道"})
		return
	}
	h.tunnels.stop(tid)
	c.JSON(http.StatusOK, gin.H{"ok": true, "running": false})
}
