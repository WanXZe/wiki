package backend

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/shirou/gopsutil/v4/cpu"
	"github.com/shirou/gopsutil/v4/disk"
	"github.com/shirou/gopsutil/v4/host"
	"github.com/shirou/gopsutil/v4/mem"
	gnet "github.com/shirou/gopsutil/v4/net"

	"personal-hub/backend/pkg/core"
	"personal-hub/backend/pkg/middleware"
)

type Device struct {
	ID            int64     `json:"id"`
	UserID        int64     `json:"user_id"`
	Name          string    `json:"name"`
	Host          string    `json:"host"`
	Port          int       `json:"port"`
	Username      string    `json:"username"`
	AuthType      string    `json:"auth_type"` // password | key
	Password      string    `json:"-"`
	PrivateKey    string    `json:"-"`
	Passphrase    string    `json:"-"`
	OSInfo        string    `json:"os_info"`
	Tags          string    `json:"tags"`
	GroupID       int64     `json:"group_id"`
	CredentialID  int64     `json:"credential_id"`
	JumpChainJSON string    `json:"jump_chain_json"`
	ProxyJSON     string    `json:"proxy_json"`
	KnockJSON     string    `json:"knock_json"`
	NotesMD       string    `json:"notes_md"`
	CreatedAt     time.Time `json:"created_at"`
}

type GPUInfo struct {
	Available  bool    `json:"available"`
	Name       string  `json:"name"`
	UtilPct    float64 `json:"util_percent"`
	MemUsedMB  float64 `json:"mem_used_mb"`
	MemTotalMB float64 `json:"mem_total_mb"`
	TempC      float64 `json:"temp_c"`
}

type DiskPartition struct {
	Mount   string  `json:"mount"`
	FSType  string  `json:"fs_type"`
	Total   uint64  `json:"total_bytes"`
	Used    uint64  `json:"used_bytes"`
	Percent float64 `json:"percent"`
}

type DeviceMetrics struct {
	DeviceID       int64           `json:"device_id"`
	DeviceName     string          `json:"device_name"`
	Host           string          `json:"host"`
	IsLocal        bool            `json:"is_local"`
	Hostname       string          `json:"hostname"`
	OS             string          `json:"os"`
	Platform       string          `json:"platform"`
	Arch           string          `json:"arch"`
	Timezone       string          `json:"timezone"`
	UptimeSec      uint64          `json:"uptime_sec"`
	LoadAvg        string          `json:"load_avg"`
	ProcCount      int             `json:"proc_count"`
	CPUCores       int             `json:"cpu_cores"`
	CPUPercent     float64         `json:"cpu_percent"`
	CPUPerCore     []float64       `json:"cpu_per_core"`
	GPU            GPUInfo         `json:"gpu"`
	MemTotalBytes  uint64          `json:"mem_total_bytes"`
	MemUsedBytes   uint64          `json:"mem_used_bytes"`
	MemCachedBytes uint64          `json:"mem_cached_bytes"`
	MemFreeBytes   uint64          `json:"mem_free_bytes"`
	MemPercent     float64         `json:"mem_percent"`
	DiskTotalBytes uint64          `json:"disk_total_bytes"`
	DiskUsedBytes  uint64          `json:"disk_used_bytes"`
	DiskPercent    float64         `json:"disk_percent"`
	Disks          []DiskPartition `json:"disks"`
	NetUpBps       float64         `json:"net_up_bps"`
	NetDownBps     float64         `json:"net_down_bps"`
	NetTotalSent   uint64          `json:"net_total_sent"`
	NetTotalRecv   uint64          `json:"net_total_recv"`
	Timestamp      int64           `json:"timestamp"`
}

type netSample struct {
	sent uint64
	recv uint64
	at   time.Time
}

type handler struct {
	db             *sql.DB
	allowedOrigins []string
	netMu          sync.Mutex
	lastNetMap     map[int64]netSample
	sshPool        *sshSessionPool
	vault          *vaultCrypto
	tunnels        *tunnelManager
	transfers      *transferQueue
	traffic        *trafficManager
}

func Register(app *core.App) error {
	if err := migrate(app.DB); err != nil {
		return err
	}
	if err := migrateExtendedTables(app.DB); err != nil {
		return err
	}
	vc, err := newVaultCrypto(app.Config.DBPath)
	if err != nil {
		return err
	}

	h := &handler{
		db:             app.DB,
		allowedOrigins: app.Config.AllowedOrigins,
		lastNetMap:     make(map[int64]netSample),
		sshPool:        newSSHSessionPool(),
		vault:          vc,
		tunnels:        newTunnelManager(),
		transfers:      newTransferQueue(),
	}

	// Authenticated user routes (strict per-user ownership enforced inside handlers)
	u := app.User.Group("/devops")
	// Admin-only host-machine routes (strictly blocked for regular users with 403)
	adm := app.Admin.Group("/devops")

	// Devices, Groups, Vault Credentials, Import/Export & Batch Inspection
	u.GET("/devices", h.listDevices)
	u.POST("/devices", h.createDevice)
	u.PUT("/devices/:id", h.updateDevice)
	u.DELETE("/devices/:id", h.deleteDevice)
	u.POST("/devices/:id/test", h.testDeviceSSH)
	u.POST("/devices/:id/notes", h.saveDeviceNotes)
	u.POST("/devices/import", h.importDevices)
	u.GET("/devices/export", h.exportDevices)
	u.GET("/inspect", h.inspectAllDevices)

	u.GET("/groups", h.listGroups)
	u.POST("/groups", h.createGroup)
	u.DELETE("/groups/:id", h.deleteGroup)

	u.GET("/credentials", h.listCredentials)
	u.POST("/credentials", h.createCredential)
	u.PUT("/credentials/:id", h.updateCredential)
	u.DELETE("/credentials/:id", h.deleteCredential)

	u.GET("/snippets", h.listSnippets)
	u.POST("/snippets", h.createSnippet)
	u.DELETE("/snippets/:id", h.deleteSnippet)

	// Metrics & Process Management (host local metrics strictly Admin-only)
	adm.GET("/metrics/local", h.localMetrics)
	u.GET("/devices/:id/metrics", h.remoteMetrics)
	u.GET("/devices/:id/processes", h.listRemoteProcesses)
	u.POST("/devices/:id/processes/kill", h.killRemoteProcess)

	// Built-in Local Terminal & Local Filesystem (strictly Admin-only)
	adm.GET("/local/ws/terminal", h.wsLocalTerminal)
	adm.GET("/local/files", h.listLocalFiles)
	u.GET("/transfers", h.listTransfers)
	u.POST("/transfers/:jid/cancel", h.cancelTransfer)

	u.GET("/devices/:id/files", h.listSFTPFiles)
	u.GET("/devices/:id/files/read", h.readSFTPFile)
	u.POST("/devices/:id/files/write", h.writeSFTPFile)
	u.POST("/devices/:id/files/rename", h.renameSFTPFile)
	u.POST("/devices/:id/files/chmod", h.chmodSFTPFile)
	u.POST("/devices/:id/files/upload", h.uploadSFTPFile)
	u.GET("/devices/:id/files/download", h.downloadSFTPFile)
	u.POST("/devices/:id/files/mkdir", h.mkdirRemote)
	u.DELETE("/devices/:id/files", h.deleteRemoteFile)
	u.POST("/devices/:id/transfers", h.enqueueTransfer)
	u.GET("/devices/:id/bookmarks", h.listBookmarks)
	u.POST("/devices/:id/bookmarks", h.createBookmark)
	u.DELETE("/devices/:id/bookmarks/:bid", h.deleteBookmark)

	// Persistent SSH Terminal (WebSocket + N-min KeepAlive Pool)
	u.GET("/devices/:id/ws/terminal", h.wsTerminal)
	u.GET("/devices/:id/terminal/status", h.terminalStatus)
	u.POST("/devices/:id/terminal/keepalive", h.setTerminalKeepAlive)
	u.POST("/devices/:id/terminal/disconnect", h.disconnectTerminal)

	// SSH Port Forwarding Tunnels (strictly Admin-only: binds/dials host network sockets)
	adm.GET("/tunnels", h.listTunnels)
	adm.POST("/tunnels", h.createTunnel)
	adm.DELETE("/tunnels/:tid", h.deleteTunnel)
	adm.POST("/tunnels/:tid/start", h.startTunnel)
	adm.POST("/tunnels/:tid/stop", h.stopTunnel)

	// Smart Firewall & Port Traffic (id=0 host firewall strictly Admin-only inside handlers)
	u.GET("/devices/:id/firewall", h.getFirewallStatus)
	u.POST("/devices/:id/firewall/toggle", h.toggleFirewall)
	u.POST("/devices/:id/firewall/port", h.manageFirewallPort)
	u.POST("/devices/:id/firewall/batch", h.batchFirewallPorts)

	// Network Tools & Preferences / App Lock (LAN scan strictly Admin-only)
	u.GET("/net/ping", h.livePingSSE)
	adm.POST("/net/scan", h.scanLAN)
	u.POST("/net/probe", h.probePorts)
	u.GET("/prefs", h.getPrefs)
	u.POST("/prefs", h.savePrefs)
	u.POST("/applock/set", h.setAppLockPin)
	u.POST("/applock/verify", h.verifyAppLockPin)

	// Traffic Logs & IP Ban Engine (device_id=0 host traffic strictly Admin-only)
	if err := h.registerTraffic(app); err != nil {
		return err
	}

	return nil
}

func migrate(db *sql.DB) error {
	_, err := db.Exec(`
CREATE TABLE IF NOT EXISTS devops_devices (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id INTEGER NOT NULL DEFAULT 1,
	name TEXT NOT NULL,
	host TEXT NOT NULL,
	port INTEGER NOT NULL DEFAULT 22,
	username TEXT NOT NULL DEFAULT 'root',
	auth_type TEXT NOT NULL DEFAULT 'password',
	password TEXT NOT NULL DEFAULT '',
	private_key TEXT NOT NULL DEFAULT '',
	os_info TEXT NOT NULL DEFAULT '',
	tags TEXT NOT NULL DEFAULT '',
	created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);`)
	if err != nil {
		return err
	}
	_, _ = db.Exec(`ALTER TABLE devops_devices ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1`)
	_, _ = db.Exec(`CREATE INDEX IF NOT EXISTS idx_devops_devices_user ON devops_devices(user_id)`)
	return nil
}

func (h *handler) mustCurrentUser(c *gin.Context) (*middleware.Claims, bool) {
	claims, ok := middleware.CurrentUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "未登录或令牌无效"})
		return nil, false
	}
	return claims, true
}

func (h *handler) getDevice(id int64) (*Device, error) {
	var d Device
	err := h.db.QueryRow(`
		SELECT id, user_id, name, host, port, username, auth_type, password, private_key, passphrase, os_info, tags, group_id, credential_id, jump_chain_json, proxy_json, knock_json, notes_md, created_at
		FROM devops_devices WHERE id = ?`, id,
	).Scan(
		&d.ID, &d.UserID, &d.Name, &d.Host, &d.Port, &d.Username, &d.AuthType, &d.Password, &d.PrivateKey, &d.Passphrase,
		&d.OSInfo, &d.Tags, &d.GroupID, &d.CredentialID, &d.JumpChainJSON, &d.ProxyJSON, &d.KnockJSON, &d.NotesMD, &d.CreatedAt,
	)
	if err != nil {
		return nil, err
	}
	return &d, nil
}

// getOwnedDevice verifies that device `id` exists and belongs to the authenticated caller.
func (h *handler) getOwnedDevice(c *gin.Context, id int64) (*Device, bool) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return nil, false
	}
	if id <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid device id"})
		return nil, false
	}
	dev, err := h.getDevice(id)
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "device not found"})
		return nil, false
	}
	if dev.UserID != claims.UserID {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权访问他人设备"})
		return nil, false
	}
	return dev, true
}

// requireDeviceOrHostAdmin enforces admin-only access for host resources (deviceID == 0)
// and strict per-user ownership for remote devices (deviceID > 0).
func (h *handler) requireDeviceOrHostAdmin(c *gin.Context, deviceID int64) (*Device, bool) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return nil, false
	}
	if deviceID == 0 {
		if claims.Role != "admin" {
			c.JSON(http.StatusForbidden, gin.H{"error": "仅管理员可访问宿主机本机资源"})
			return nil, false
		}
		return nil, true
	}
	return h.getOwnedDevice(c, deviceID)
}

func (h *handler) ownsCredential(userID, credID int64) bool {
	if credID <= 0 {
		return true
	}
	var ownerID int64
	if err := h.db.QueryRow(`SELECT user_id FROM devops_credentials WHERE id = ?`, credID).Scan(&ownerID); err != nil {
		return false
	}
	return ownerID == userID
}

func (h *handler) runSSHCommandAdv(d *Device, command string, timeout time.Duration) (string, error) {
	client, cleanup, err := h.dialSSHAdvanced(d)
	if err != nil {
		return "", err
	}
	defer cleanup()

	sess, err := client.NewSession()
	if err != nil {
		return "", err
	}
	defer sess.Close()

	var stdout, stderr bytes.Buffer
	sess.Stdout = &stdout
	sess.Stderr = &stderr

	done := make(chan error, 1)
	go func() {
		done <- sess.Run(command)
	}()

	select {
	case err := <-done:
		out := stdout.String()
		if err != nil && out == "" {
			return stderr.String(), fmt.Errorf("%v: %s", err, strings.TrimSpace(stderr.String()))
		}
		return out, err
	case <-time.After(timeout):
		_ = sess.Close()
		return "", fmt.Errorf("SSH 命令超时 (%s)", timeout)
	}
}

func (h *handler) listDevices(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	rows, err := h.db.Query(`
		SELECT id, user_id, name, host, port, username, auth_type, os_info, tags, group_id, credential_id, jump_chain_json, proxy_json, knock_json, notes_md, created_at
		FROM devops_devices WHERE user_id = ? ORDER BY id DESC`, claims.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()
	items := make([]Device, 0)
	for rows.Next() {
		var d Device
		if err := rows.Scan(&d.ID, &d.UserID, &d.Name, &d.Host, &d.Port, &d.Username, &d.AuthType, &d.OSInfo, &d.Tags, &d.GroupID, &d.CredentialID, &d.JumpChainJSON, &d.ProxyJSON, &d.KnockJSON, &d.NotesMD, &d.CreatedAt); err == nil {
			items = append(items, d)
		}
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handler) createDevice(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	var req struct {
		Name          string `json:"name" binding:"required"`
		Host          string `json:"host" binding:"required"`
		Port          int    `json:"port"`
		Username      string `json:"username"`
		AuthType      string `json:"auth_type"`
		Password      string `json:"password"`
		PrivateKey    string `json:"private_key"`
		Passphrase    string `json:"passphrase"`
		Tags          string `json:"tags"`
		GroupID       int64  `json:"group_id"`
		CredentialID  int64  `json:"credential_id"`
		JumpChainJSON string `json:"jump_chain_json"`
		ProxyJSON     string `json:"proxy_json"`
		KnockJSON     string `json:"knock_json"`
		NotesMD       string `json:"notes_md"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if !h.ownsCredential(claims.UserID, req.CredentialID) {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权引用他人的凭证"})
		return
	}
	if claims.Role != "admin" {
		if isRestrictedHost(req.Host) {
			c.JSON(http.StatusForbidden, gin.H{"error": "普通成员禁止添加本机回环、局域网或云元数据地址"})
			return
		}
		if !validateProxyJSONForUser(req.ProxyJSON, false) {
			c.JSON(http.StatusForbidden, gin.H{"error": "普通成员禁止将代理指向本机或内网地址"})
			return
		}
	}
	if req.Port <= 0 {
		req.Port = 22
	}
	if strings.TrimSpace(req.Username) == "" {
		req.Username = "root"
	}
	if req.AuthType != "key" {
		req.AuthType = "password"
	}
	if strings.TrimSpace(req.JumpChainJSON) == "" {
		req.JumpChainJSON = "[]"
	}
	if strings.TrimSpace(req.ProxyJSON) == "" {
		req.ProxyJSON = "{}"
	}
	if strings.TrimSpace(req.KnockJSON) == "" {
		req.KnockJSON = "[]"
	}
	res, err := h.db.Exec(`
		INSERT INTO devops_devices (user_id, name, host, port, username, auth_type, password, private_key, passphrase, tags, group_id, credential_id, jump_chain_json, proxy_json, knock_json, notes_md, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		claims.UserID, strings.TrimSpace(req.Name), strings.TrimSpace(req.Host), req.Port,
		strings.TrimSpace(req.Username), req.AuthType,
		h.vault.Encrypt(req.Password), h.vault.Encrypt(req.PrivateKey), h.vault.Encrypt(req.Passphrase),
		strings.TrimSpace(req.Tags), req.GroupID, req.CredentialID,
		req.JumpChainJSON, req.ProxyJSON, req.KnockJSON, req.NotesMD, time.Now().UTC(),
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	id, _ := res.LastInsertId()
	c.JSON(http.StatusCreated, gin.H{"id": id})
}

func (h *handler) updateDevice(c *gin.Context) {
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
		Name          string `json:"name" binding:"required"`
		Host          string `json:"host" binding:"required"`
		Port          int    `json:"port"`
		Username      string `json:"username"`
		AuthType      string `json:"auth_type"`
		Password      string `json:"password"`
		PrivateKey    string `json:"private_key"`
		Passphrase    string `json:"passphrase"`
		Tags          string `json:"tags"`
		GroupID       int64  `json:"group_id"`
		CredentialID  int64  `json:"credential_id"`
		JumpChainJSON string `json:"jump_chain_json"`
		ProxyJSON     string `json:"proxy_json"`
		KnockJSON     string `json:"knock_json"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if !h.ownsCredential(dev.UserID, req.CredentialID) {
		c.JSON(http.StatusForbidden, gin.H{"error": "无权引用他人的凭证"})
		return
	}
	if claims, ok := middleware.CurrentUser(c); ok && claims.Role != "admin" {
		if isRestrictedHost(req.Host) {
			c.JSON(http.StatusForbidden, gin.H{"error": "普通成员禁止指向本机回环、局域网或云元数据地址"})
			return
		}
		if !validateProxyJSONForUser(req.ProxyJSON, false) {
			c.JSON(http.StatusForbidden, gin.H{"error": "普通成员禁止将代理指向本机或内网地址"})
			return
		}
	}
	if req.Port <= 0 {
		req.Port = 22
	}
	if req.JumpChainJSON == "" {
		req.JumpChainJSON = "[]"
	}
	if req.ProxyJSON == "" {
		req.ProxyJSON = "{}"
	}
	if req.KnockJSON == "" {
		req.KnockJSON = "[]"
	}
	if req.Password != "" || req.PrivateKey != "" {
		_, err := h.db.Exec(`
			UPDATE devops_devices SET name=?, host=?, port=?, username=?, auth_type=?, password=?, private_key=?, passphrase=?, tags=?, group_id=?, credential_id=?, jump_chain_json=?, proxy_json=?, knock_json=? WHERE id=? AND user_id=?`,
			req.Name, req.Host, req.Port, req.Username, req.AuthType,
			h.vault.Encrypt(req.Password), h.vault.Encrypt(req.PrivateKey), h.vault.Encrypt(req.Passphrase),
			req.Tags, req.GroupID, req.CredentialID, req.JumpChainJSON, req.ProxyJSON, req.KnockJSON, dev.ID, dev.UserID)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
	} else {
		_, err := h.db.Exec(`
			UPDATE devops_devices SET name=?, host=?, port=?, username=?, auth_type=?, tags=?, group_id=?, credential_id=?, jump_chain_json=?, proxy_json=?, knock_json=? WHERE id=? AND user_id=?`,
			req.Name, req.Host, req.Port, req.Username, req.AuthType,
			req.Tags, req.GroupID, req.CredentialID, req.JumpChainJSON, req.ProxyJSON, req.KnockJSON, dev.ID, dev.UserID)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) deleteDevice(c *gin.Context) {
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
	h.stopRemoteCollector(dev.ID)
	// Stop any active tunnels belonging to this device
	if rows, qerr := h.db.Query(`SELECT id FROM devops_tunnels WHERE device_id = ?`, dev.ID); qerr == nil {
		var tidList []int64
		for rows.Next() {
			var tid int64
			if rows.Scan(&tid) == nil {
				tidList = append(tidList, tid)
			}
		}
		rows.Close()
		for _, tid := range tidList {
			h.tunnels.stop(tid)
		}
	}
	h.netMu.Lock()
	delete(h.lastNetMap, dev.ID)
	h.netMu.Unlock()
	_, _ = h.db.Exec(`DELETE FROM devops_tunnels WHERE device_id = ?`, dev.ID)
	_, _ = h.db.Exec(`DELETE FROM devops_bookmarks WHERE device_id = ?`, dev.ID)
	_, _ = h.db.Exec(`DELETE FROM devops_traffic_logs WHERE device_id = ?`, dev.ID)
	_, _ = h.db.Exec(`DELETE FROM devops_traffic_bans WHERE device_id = ?`, dev.ID)
	_, _ = h.db.Exec(`DELETE FROM devops_devices WHERE id = ? AND user_id = ?`, dev.ID, dev.UserID)
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) testDeviceSSH(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	start := time.Now()
	out, err := h.runSSHCommandAdv(dev, `uname -srm; grep PRETTY_NAME /etc/os-release 2>/dev/null | cut -d= -f2 | tr -d '"'`, 10*time.Second)
	latency := time.Since(start).Milliseconds()
	if err != nil {
		c.JSON(http.StatusOK, gin.H{"ok": false, "latency_ms": latency, "error": err.Error()})
		return
	}
	osInfo := strings.Join(strings.Fields(out), " ")
	_, _ = h.db.Exec(`UPDATE devops_devices SET os_info = ? WHERE id = ? AND user_id = ?`, osInfo, dev.ID, dev.UserID)
	c.JSON(http.StatusOK, gin.H{"ok": true, "latency_ms": latency, "os_info": osInfo})
}

func collectLocalGPU() GPUInfo {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "nvidia-smi", "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu", "--format=csv,noheader,nounits")
	out, err := cmd.Output()
	if err != nil {
		return GPUInfo{Available: false, Name: "未检测到独立 NVIDIA GPU"}
	}
	line := strings.TrimSpace(strings.Split(strings.TrimSpace(string(out)), "\n")[0])
	parts := strings.Split(line, ",")
	if len(parts) < 5 {
		return GPUInfo{Available: false, Name: "GPU 数据解析失败"}
	}
	util, _ := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
	used, _ := strconv.ParseFloat(strings.TrimSpace(parts[2]), 64)
	total, _ := strconv.ParseFloat(strings.TrimSpace(parts[3]), 64)
	temp, _ := strconv.ParseFloat(strings.TrimSpace(parts[4]), 64)
	return GPUInfo{
		Available:  true,
		Name:       strings.TrimSpace(parts[0]),
		UtilPct:    util,
		MemUsedMB:  used,
		MemTotalMB: total,
		TempC:      temp,
	}
}

func (h *handler) calcNetRate(devID int64, sent, recv uint64) (upBps, downBps float64) {
	h.netMu.Lock()
	defer h.netMu.Unlock()
	now := time.Now()
	if prev, ok := h.lastNetMap[devID]; ok {
		dt := now.Sub(prev.at).Seconds()
		if dt > 0.2 {
			if sent >= prev.sent {
				upBps = float64(sent-prev.sent) / dt
			}
			if recv >= prev.recv {
				downBps = float64(recv-prev.recv) / dt
			}
		}
	}
	h.lastNetMap[devID] = netSample{sent: sent, recv: recv, at: now}
	return upBps, downBps
}

func (h *handler) localMetrics(c *gin.Context) {
	tz, _ := time.Now().Zone()
	m := DeviceMetrics{
		DeviceID:   0,
		DeviceName: "本机 (Localhost)",
		Host:       "127.0.0.1",
		IsLocal:    true,
		OS:         runtime.GOOS,
		Arch:       runtime.GOARCH,
		Timezone:   tz,
		CPUCores:   runtime.NumCPU(),
		GPU:        collectLocalGPU(),
		Disks:      []DiskPartition{},
		Timestamp:  time.Now().Unix(),
	}

	if hi, err := host.Info(); err == nil {
		m.Hostname = hi.Hostname
		m.Platform = strings.TrimSpace(hi.Platform + " " + hi.PlatformVersion)
		m.UptimeSec = hi.Uptime
	}
	if totalPct, err := cpu.Percent(150*time.Millisecond, false); err == nil && len(totalPct) > 0 {
		m.CPUPercent = totalPct[0]
	}
	if perCore, err := cpu.Percent(0, true); err == nil {
		m.CPUPerCore = perCore
	}
	if vm, err := mem.VirtualMemory(); err == nil {
		m.MemTotalBytes = vm.Total
		m.MemUsedBytes = vm.Used
		m.MemCachedBytes = vm.Cached + vm.Buffers
		m.MemFreeBytes = vm.Available
		m.MemPercent = vm.UsedPercent
	}

	if parts, err := disk.Partitions(false); err == nil {
		var sumTotal, sumUsed uint64
		for _, p := range parts {
			if du, err := disk.Usage(p.Mountpoint); err == nil && du.Total > 0 {
				m.Disks = append(m.Disks, DiskPartition{
					Mount:   p.Mountpoint,
					FSType:  p.Fstype,
					Total:   du.Total,
					Used:    du.Used,
					Percent: du.UsedPercent,
				})
				sumTotal += du.Total
				sumUsed += du.Used
			}
		}
		m.DiskTotalBytes = sumTotal
		m.DiskUsedBytes = sumUsed
		if sumTotal > 0 {
			m.DiskPercent = float64(sumUsed) * 100 / float64(sumTotal)
		}
	}

	if counters, err := gnet.IOCounters(false); err == nil && len(counters) > 0 {
		m.NetTotalSent = counters[0].BytesSent
		m.NetTotalRecv = counters[0].BytesRecv
		m.NetUpBps, m.NetDownBps = h.calcNetRate(0, counters[0].BytesSent, counters[0].BytesRecv)
	}

	c.JSON(http.StatusOK, m)
}

func (h *handler) remoteMetrics(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid device id"})
		return
	}
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}

	// Single compact shell probe to collect OS, uptime, per-core CPU, GPU, Mem, Disks, Net in 1 SSH RTT
	script := `sh -c '
echo "HOST=$(hostname 2>/dev/null)"
echo "OS=$(uname -s 2>/dev/null)"
echo "ARCH=$(uname -m 2>/dev/null)"
echo "PLATFORM=$(grep PRETTY_NAME /etc/os-release 2>/dev/null | cut -d= -f2 | tr -d "\"")"
echo "TZ=$(date +%Z 2>/dev/null)"
echo "UPTIME=$(cut -d. -f1 /proc/uptime 2>/dev/null || echo 0)"
echo "LOAD=$(awk "{print \$1,\$2,\$3}" /proc/loadavg 2>/dev/null)"
echo "PROCS=$(ps -e 2>/dev/null | tail -n +2 | wc -l | tr -d " ")"
echo "CORES=$(nproc 2>/dev/null || echo 1)"
echo "MEM=$(free -b 2>/dev/null | awk "/^Mem:/{avail=\$7; if(avail==\"\") avail=\$4; print \$2,\$3,\$6,avail}")"
echo "NET=$(awk "NR>2 && \$1!~/lo:/{rx+=\$2; tx+=\$10} END{printf \"%.0f %.0f\", tx, rx}" /proc/net/dev 2>/dev/null)"
if command -v nvidia-smi >/dev/null 2>&1; then
  echo "GPU=$(nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>/dev/null | head -n1)"
else
  echo "GPU=NONE"
fi
echo "---CPU1---"
grep "^cpu" /proc/stat 2>/dev/null
sleep 0.25
echo "---CPU2---"
grep "^cpu" /proc/stat 2>/dev/null
echo "---DISKS---"
df -P -B1 -T -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null | tail -n +2 | awk "{print \$7\"|\"\$2\"|\"\$3\"|\"\$4}"
'`

	out, err := h.runSSHCommandAdv(dev, script, 12*time.Second)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": "SSH 采集失败: " + err.Error()})
		return
	}

	m := DeviceMetrics{
		DeviceID:   dev.ID,
		DeviceName: dev.Name,
		Host:       dev.Host,
		IsLocal:    false,
		GPU:        GPUInfo{Available: false, Name: "未检测到独立 GPU"},
		Disks:      []DiskPartition{},
		Timestamp:  time.Now().Unix(),
	}

	var section string
	cpu1 := map[string][]uint64{}
	cpu2 := map[string][]uint64{}
	var cpuOrder []string

	for _, rawLine := range strings.Split(out, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if line == "---CPU1---" || line == "---CPU2---" || line == "---DISKS---" {
			section = line
			continue
		}
		switch section {
		case "":
			k, v, ok := strings.Cut(line, "=")
			if !ok {
				continue
			}
			switch k {
			case "HOST":
				m.Hostname = v
			case "OS":
				m.OS = v
			case "ARCH":
				m.Arch = v
			case "PLATFORM":
				m.Platform = v
			case "TZ":
				m.Timezone = v
			case "UPTIME":
				m.UptimeSec, _ = strconv.ParseUint(v, 10, 64)
			case "LOAD":
				m.LoadAvg = v
			case "PROCS":
				m.ProcCount, _ = strconv.Atoi(strings.TrimSpace(v))
			case "CORES":
				m.CPUCores, _ = strconv.Atoi(v)
			case "MEM":
				fs := strings.Fields(v)
				if len(fs) >= 4 {
					m.MemTotalBytes, _ = strconv.ParseUint(fs[0], 10, 64)
					m.MemUsedBytes, _ = strconv.ParseUint(fs[1], 10, 64)
					m.MemCachedBytes, _ = strconv.ParseUint(fs[2], 10, 64)
					m.MemFreeBytes, _ = strconv.ParseUint(fs[3], 10, 64)
					if m.MemTotalBytes > 0 {
						m.MemPercent = float64(m.MemUsedBytes) * 100 / float64(m.MemTotalBytes)
					}
				}
			case "NET":
				fs := strings.Fields(v)
				if len(fs) >= 2 {
					m.NetTotalSent, _ = strconv.ParseUint(fs[0], 10, 64)
					m.NetTotalRecv, _ = strconv.ParseUint(fs[1], 10, 64)
					m.NetUpBps, m.NetDownBps = h.calcNetRate(dev.ID, m.NetTotalSent, m.NetTotalRecv)
				}
			case "GPU":
				if v != "" && v != "NONE" {
					parts := strings.Split(v, ",")
					if len(parts) >= 5 {
						util, _ := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
						used, _ := strconv.ParseFloat(strings.TrimSpace(parts[2]), 64)
						total, _ := strconv.ParseFloat(strings.TrimSpace(parts[3]), 64)
						temp, _ := strconv.ParseFloat(strings.TrimSpace(parts[4]), 64)
						m.GPU = GPUInfo{
							Available:  true,
							Name:       strings.TrimSpace(parts[0]),
							UtilPct:    util,
							MemUsedMB:  used,
							MemTotalMB: total,
							TempC:      temp,
						}
					}
				}
			}
		case "---CPU1---":
			fs := strings.Fields(line)
			if len(fs) >= 5 {
				vals := make([]uint64, 0, len(fs)-1)
				for _, f := range fs[1:] {
					n, _ := strconv.ParseUint(f, 10, 64)
					vals = append(vals, n)
				}
				cpu1[fs[0]] = vals
				cpuOrder = append(cpuOrder, fs[0])
			}
		case "---CPU2---":
			fs := strings.Fields(line)
			if len(fs) >= 5 {
				vals := make([]uint64, 0, len(fs)-1)
				for _, f := range fs[1:] {
					n, _ := strconv.ParseUint(f, 10, 64)
					vals = append(vals, n)
				}
				cpu2[fs[0]] = vals
			}
		case "---DISKS---":
			parts := strings.Split(line, "|")
			if len(parts) == 4 {
				total, _ := strconv.ParseUint(parts[2], 10, 64)
				used, _ := strconv.ParseUint(parts[3], 10, 64)
				if total > 0 {
					pct := float64(used) * 100 / float64(total)
					m.Disks = append(m.Disks, DiskPartition{
						Mount:   parts[0],
						FSType:  parts[1],
						Total:   total,
						Used:    used,
						Percent: pct,
					})
					if parts[0] == "/" || m.DiskTotalBytes == 0 {
						m.DiskTotalBytes = total
						m.DiskUsedBytes = used
						m.DiskPercent = pct
					}
				}
			}
		}
	}

	calcUsage := func(a, b []uint64) float64 {
		if len(a) < 4 || len(b) < 4 {
			return 0
		}
		var sumA, sumB uint64
		for _, x := range a {
			sumA += x
		}
		for _, x := range b {
			sumB += x
		}
		idleA := a[3]
		idleB := b[3]
		if len(a) > 4 && len(b) > 4 {
			idleA += a[4]
			idleB += b[4]
		}
		dt := float64(sumB - sumA)
		if dt <= 0 {
			return 0
		}
		di := float64(idleB - idleA)
		pct := (dt - di) * 100 / dt
		if pct < 0 {
			return 0
		}
		if pct > 100 {
			return 100
		}
		return pct
	}

	for _, name := range cpuOrder {
		pct := calcUsage(cpu1[name], cpu2[name])
		if name == "cpu" {
			m.CPUPercent = pct
		} else {
			m.CPUPerCore = append(m.CPUPerCore, pct)
		}
	}

	c.JSON(http.StatusOK, m)
}
