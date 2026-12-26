package backend

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"golang.org/x/crypto/ssh"
)

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func cleanRemotePath(p string) string {
	p = strings.TrimSpace(p)
	if p == "" {
		return "/"
	}
	return path.Clean("/" + strings.TrimPrefix(p, "/"))
}

func (h *handler) mkdirRemote(c *gin.Context) {
	id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	var req struct {
		Path string `json:"path" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	target := cleanRemotePath(req.Path)
	if _, err := h.runSSHCommandAdv(dev, fmt.Sprintf(`mkdir -p %s`, shellQuote(target)), 8*time.Second); err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) deleteRemoteFile(c *gin.Context) {
	id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	target := cleanRemotePath(c.Query("path"))
	if target == "/" || target == "/root" || target == "/etc" || target == "/usr" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "禁止删除关键系统根目录"})
		return
	}
	if _, err := h.runSSHCommandAdv(dev, fmt.Sprintf(`rm -rf %s`, shellQuote(target)), 10*time.Second); err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

type wsTermMsg struct {
	Type    string `json:"type"` // input | resize | keepalive
	Data    string `json:"data"`
	Cols    int    `json:"cols"`
	Rows    int    `json:"rows"`
	Minutes int    `json:"minutes"`
}

const maxRingBufferBytes = 128 * 1024

type poolKey struct {
	UserID   int64
	DeviceID int64
}

type managedSSHSession struct {
	pool         *sshSessionPool
	userID       int64
	deviceID     int64
	client       *ssh.Client
	cleanupSSH   func()
	session      *ssh.Session
	stdin        io.WriteCloser
	mu           sync.Mutex
	writeMu      sync.Mutex
	ws           *websocket.Conn
	ring         []byte
	keepAliveMin int
	idleTimer    *time.Timer
	expiresAt    *time.Time
	closed       bool
}

type sshSessionPool struct {
	mu       sync.Mutex
	sessions map[poolKey]*managedSSHSession
}

func newSSHSessionPool() *sshSessionPool {
	return &sshSessionPool{sessions: make(map[poolKey]*managedSSHSession)}
}

func (p *sshSessionPool) get(key poolKey) *managedSSHSession {
	p.mu.Lock()
	defer p.mu.Unlock()
	s := p.sessions[key]
	if s != nil && s.isClosed() {
		delete(p.sessions, key)
		return nil
	}
	return s
}

func (p *sshSessionPool) set(key poolKey, s *managedSSHSession) {
	p.mu.Lock()
	old := p.sessions[key]
	p.sessions[key] = s
	p.mu.Unlock()
	if old != nil && old != s {
		old.close()
	}
}

func (p *sshSessionPool) remove(key poolKey, target *managedSSHSession) {
	p.mu.Lock()
	if p.sessions[key] == target {
		delete(p.sessions, key)
	}
	p.mu.Unlock()
}

func (s *managedSSHSession) isClosed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closed
}

func (s *managedSSHSession) appendOutput(chunk []byte) {
	if len(chunk) == 0 {
		return
	}
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	s.mu.Lock()
	s.ring = append(s.ring, chunk...)
	if len(s.ring) > maxRingBufferBytes {
		s.ring = append([]byte(nil), s.ring[len(s.ring)-maxRingBufferBytes:]...)
	}
	ws := s.ws
	s.mu.Unlock()

	if ws != nil {
		_ = ws.WriteMessage(websocket.TextMessage, chunk)
	}
}

func (s *managedSSHSession) attach(ws *websocket.Conn, keepAliveMin int) (reattached bool) {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()

	s.mu.Lock()
	if s.idleTimer != nil {
		s.idleTimer.Stop()
		s.idleTimer = nil
	}
	s.expiresAt = nil
	if keepAliveMin >= 0 && keepAliveMin <= 120 {
		s.keepAliveMin = keepAliveMin
	}
	oldWS := s.ws
	s.ws = ws
	replay := append([]byte(nil), s.ring...)
	reattached = len(replay) > 0
	s.mu.Unlock()

	if oldWS != nil && oldWS != ws {
		_ = oldWS.Close()
	}
	if len(replay) > 0 {
		_ = ws.WriteMessage(websocket.TextMessage, replay)
	}
	return reattached
}

func (s *managedSSHSession) detach(ws *websocket.Conn) {
	s.mu.Lock()
	if s.ws != ws {
		s.mu.Unlock()
		return
	}
	s.ws = nil
	if s.closed {
		s.mu.Unlock()
		return
	}
	mins := s.keepAliveMin
	if mins <= 0 {
		s.mu.Unlock()
		s.close()
		return
	}
	if s.idleTimer != nil {
		s.idleTimer.Stop()
	}
	exp := time.Now().Add(time.Duration(mins) * time.Minute)
	s.expiresAt = &exp
	s.idleTimer = time.AfterFunc(time.Duration(mins)*time.Minute, func() {
		s.mu.Lock()
		stillDetached := s.ws == nil && !s.closed
		s.mu.Unlock()
		if stillDetached {
			s.close()
		}
	})
	s.mu.Unlock()
}

func (s *managedSSHSession) setKeepAlive(minutes int) {
	if minutes < 0 {
		minutes = 0
	}
	if minutes > 120 {
		minutes = 120
	}
	s.mu.Lock()
	s.keepAliveMin = minutes
	detached := s.ws == nil && !s.closed
	if detached {
		if s.idleTimer != nil {
			s.idleTimer.Stop()
			s.idleTimer = nil
		}
		if minutes == 0 {
			s.mu.Unlock()
			s.close()
			return
		}
		exp := time.Now().Add(time.Duration(minutes) * time.Minute)
		s.expiresAt = &exp
		s.idleTimer = time.AfterFunc(time.Duration(minutes)*time.Minute, func() {
			s.mu.Lock()
			stillDetached := s.ws == nil && !s.closed
			s.mu.Unlock()
			if stillDetached {
				s.close()
			}
		})
	}
	s.mu.Unlock()
}

func (s *managedSSHSession) close() {
	s.writeMu.Lock()
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		s.writeMu.Unlock()
		return
	}
	s.closed = true
	if s.idleTimer != nil {
		s.idleTimer.Stop()
		s.idleTimer = nil
	}
	ws := s.ws
	s.ws = nil
	s.mu.Unlock()

	if ws != nil {
		_ = ws.WriteMessage(websocket.TextMessage, []byte("\r\n[SSH 会话已关闭]\r\n"))
		_ = ws.Close()
	}
	s.writeMu.Unlock()
	if s.stdin != nil {
		_ = s.stdin.Close()
	}
	if s.session != nil {
		_ = s.session.Close()
	}
	if s.cleanupSSH != nil {
		s.cleanupSSH()
	} else if s.client != nil {
		_ = s.client.Close()
	}
	s.pool.remove(poolKey{UserID: s.userID, DeviceID: s.deviceID}, s)
}

func (h *handler) startManagedSession(dev *Device, keepAliveMin int) (*managedSSHSession, error) {
	client, cleanupSSH, err := h.dialSSHAdvanced(dev)
	if err != nil {
		return nil, err
	}
	sess, err := client.NewSession()
	if err != nil {
		cleanupSSH()
		return nil, err
	}
	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}
	if err := sess.RequestPty("xterm-256color", 32, 110, modes); err != nil {
		_ = sess.Close()
		cleanupSSH()
		return nil, err
	}
	stdin, err := sess.StdinPipe()
	if err != nil {
		_ = sess.Close()
		cleanupSSH()
		return nil, err
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		_ = sess.Close()
		cleanupSSH()
		return nil, err
	}
	stderr, err := sess.StderrPipe()
	if err != nil {
		_ = sess.Close()
		cleanupSSH()
		return nil, err
	}
	if err := sess.Shell(); err != nil {
		_ = sess.Close()
		cleanupSSH()
		return nil, err
	}

	ms := &managedSSHSession{
		pool:         h.sshPool,
		userID:       dev.UserID,
		deviceID:     dev.ID,
		client:       client,
		cleanupSSH:   cleanupSSH,
		session:      sess,
		stdin:        stdin,
		keepAliveMin: keepAliveMin,
	}
	h.sshPool.set(poolKey{UserID: dev.UserID, DeviceID: dev.ID}, ms)

	pump := func(r io.Reader) {
		buf := make([]byte, 4096)
		for {
			n, err := r.Read(buf)
			if n > 0 {
				ms.appendOutput(buf[:n])
			}
			if err != nil {
				return
			}
		}
	}
	go pump(stdout)
	go pump(stderr)
	go func() {
		_ = sess.Wait()
		ms.close()
	}()

	return ms, nil
}

func (h *handler) wsTerminal(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}

	keepAliveMin := 10
	if raw := strings.TrimSpace(c.Query("keepalive")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 && n <= 120 {
			keepAliveMin = n
		}
	}
	forceFresh := c.Query("fresh") == "1"

	ws, err := h.upgradeWS(c)
	if err != nil {
		return
	}
	defer ws.Close()

	sendText := func(msg string) {
		_ = ws.WriteMessage(websocket.TextMessage, []byte(msg))
	}

	var ms *managedSSHSession
	key := poolKey{UserID: dev.UserID, DeviceID: dev.ID}
	if !forceFresh {
		ms = h.sshPool.get(key)
	}
	if ms == nil {
		sendText(fmt.Sprintf("Connecting to %s@%s:%d...\r\n", dev.Username, dev.Host, dev.Port))
		ms, err = h.startManagedSession(dev, keepAliveMin)
		if err != nil {
			sendText("\r\n[SSH 连接失败] " + err.Error() + "\r\n")
			return
		}
	}

	ms.attach(ws, keepAliveMin)
	defer ms.detach(ws)

	for {
		_, payload, err := ws.ReadMessage()
		if err != nil {
			break
		}
		if ms.isClosed() {
			break
		}
		var msg wsTermMsg
		if json.Unmarshal(payload, &msg) == nil && msg.Type != "" {
			switch msg.Type {
			case "input":
				_, _ = ms.stdin.Write([]byte(msg.Data))
			case "resize":
				if msg.Cols > 0 && msg.Rows > 0 {
					_ = ms.session.WindowChange(msg.Rows, msg.Cols)
				}
			case "keepalive":
				ms.setKeepAlive(msg.Minutes)
			}
		} else {
			_, _ = ms.stdin.Write(payload)
		}
	}
}

func (h *handler) terminalStatus(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	ms := h.sshPool.get(poolKey{UserID: dev.UserID, DeviceID: dev.ID})
	if ms == nil {
		c.JSON(http.StatusOK, gin.H{"active": false, "attached": false, "keepalive_min": 10})
		return
	}
	ms.mu.Lock()
	resp := gin.H{
		"active":        !ms.closed,
		"attached":      ms.ws != nil,
		"keepalive_min": ms.keepAliveMin,
		"expires_at":    ms.expiresAt,
	}
	ms.mu.Unlock()
	c.JSON(http.StatusOK, resp)
}

func (h *handler) setTerminalKeepAlive(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	var req struct {
		Minutes int `json:"minutes"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if req.Minutes < 0 {
		req.Minutes = 0
	}
	if req.Minutes > 120 {
		req.Minutes = 120
	}
	if ms := h.sshPool.get(poolKey{UserID: dev.UserID, DeviceID: dev.ID}); ms != nil {
		ms.setKeepAlive(req.Minutes)
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "keepalive_min": req.Minutes})
}

func (h *handler) disconnectTerminal(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	if ms := h.sshPool.get(poolKey{UserID: dev.UserID, DeviceID: dev.ID}); ms != nil {
		ms.close()
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}
