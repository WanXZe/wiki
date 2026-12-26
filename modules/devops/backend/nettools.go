package backend

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os/exec"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
)

// ==================== Process Manager ====================

type ProcessItem struct {
	PID     int     `json:"pid"`
	User    string  `json:"user"`
	CPUPct  float64 `json:"cpu_percent"`
	MemPct  float64 `json:"mem_percent"`
	RSSKB   int64   `json:"rss_kb"`
	State   string  `json:"state"`
	Command string  `json:"command"`
}

func (h *handler) listRemoteProcesses(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}

	out, err := h.runSSHCommandAdv(dev, `ps aux --sort=-%cpu 2>/dev/null | head -n 121`, 10*time.Second)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": "获取进程列表失败: " + err.Error()})
		return
	}

	items := make([]ProcessItem, 0)
	lines := strings.Split(out, "\n")
	for i, raw := range lines {
		if i == 0 {
			continue
		}
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		fs := strings.Fields(line)
		if len(fs) < 11 {
			continue
		}
		pid, _ := strconv.Atoi(fs[1])
		cpuPct, _ := strconv.ParseFloat(fs[2], 64)
		memPct, _ := strconv.ParseFloat(fs[3], 64)
		rss, _ := strconv.ParseInt(fs[5], 10, 64)
		items = append(items, ProcessItem{
			PID:     pid,
			User:    fs[0],
			CPUPct:  cpuPct,
			MemPct:  memPct,
			RSSKB:   rss,
			State:   fs[7],
			Command: strings.Join(fs[10:], " "),
		})
	}
	c.JSON(http.StatusOK, gin.H{"items": items})
}

func (h *handler) killRemoteProcess(c *gin.Context) {
	id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	var req struct {
		PID    int `json:"pid" binding:"required"`
		Signal int `json:"signal"` // 15 (TERM) or 9 (KILL)
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if req.PID <= 1 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "禁止结束 PID <= 1 的系统核心进程"})
		return
	}
	sig := 15
	if req.Signal == 9 {
		sig = 9
	}
	if _, err := h.runSSHCommandAdv(dev, fmt.Sprintf("kill -%d %d", sig, req.PID), 8*time.Second); err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// ==================== Multi-Server Batch Inspection ====================

type InspectResult struct {
	DeviceID    int64   `json:"device_id"`
	Name        string  `json:"name"`
	Host        string  `json:"host"`
	Online      bool    `json:"online"`
	LatencyMs   int64   `json:"latency_ms"`
	CPUPercent  float64 `json:"cpu_percent"`
	MemPercent  float64 `json:"mem_percent"`
	DiskPercent float64 `json:"disk_percent"`
	LoadAvg     string  `json:"load_avg"`
	ProcCount   int     `json:"proc_count"`
	OSInfo      string  `json:"os_info"`
	Error       string  `json:"error,omitempty"`
}

func (h *handler) inspectAllDevices(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	rows, err := h.db.Query(`SELECT id FROM devops_devices WHERE user_id = ? ORDER BY id DESC`, claims.UserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()

	results := make([]InspectResult, len(ids))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)

	script := `sh -c '
LOAD=$(awk "{print \$1\" \"\$2\" \"\$3}" /proc/loadavg 2>/dev/null)
MEM=$(free 2>/dev/null | awk "/^Mem:/{printf \"%.1f\", \$3*100/\$2}")
DISK=$(df / 2>/dev/null | awk "NR==2{gsub(/%/,\"\",\$5); print \$5}")
PROCS=$(ps -e --no-headers 2>/dev/null | wc -l)
CPU=$(top -bn1 2>/dev/null | awk "/Cpu\(s\)/{print 100-\$8}" | head -n1)
OS=$(grep PRETTY_NAME /etc/os-release 2>/dev/null | cut -d= -f2 | tr -d "\"")
echo "$LOAD|$MEM|$DISK|$PROCS|$CPU|$OS"
'`

	for idx, id := range ids {
		wg.Add(1)
		go func(i int, devID int64) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			dev, err := h.getDevice(devID)
			if err != nil {
				return
			}
			res := InspectResult{DeviceID: dev.ID, Name: dev.Name, Host: dev.Host}
			start := time.Now()
			out, err := h.runSSHCommandAdv(dev, script, 8*time.Second)
			res.LatencyMs = time.Since(start).Milliseconds()
			if err != nil {
				res.Online = false
				res.Error = err.Error()
				results[i] = res
				return
			}
			res.Online = true
			parts := strings.Split(strings.TrimSpace(out), "|")
			if len(parts) >= 6 {
				res.LoadAvg = strings.TrimSpace(parts[0])
				res.MemPercent, _ = strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
				res.DiskPercent, _ = strconv.ParseFloat(strings.TrimSpace(parts[2]), 64)
				res.ProcCount, _ = strconv.Atoi(strings.TrimSpace(parts[3]))
				res.CPUPercent, _ = strconv.ParseFloat(strings.TrimSpace(parts[4]), 64)
				res.OSInfo = strings.TrimSpace(parts[5])
			}
			results[i] = res
		}(idx, id)
	}
	wg.Wait()
	c.JSON(http.StatusOK, gin.H{"items": results, "timestamp": time.Now().Unix()})
}

// ==================== Network Tools: Live Ping SSE / LAN Scan / Port Probe ====================

func (h *handler) livePingSSE(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	target := strings.TrimSpace(c.Query("host"))
	if target == "" || strings.HasPrefix(target, "-") || !regexp.MustCompile(`^[a-zA-Z0-9._:-]{1,253}$`).MatchString(target) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid host"})
		return
	}
	if claims.Role != "admin" && isRestrictedHost(target) {
		c.JSON(http.StatusForbidden, gin.H{"error": "普通成员禁止探测回环、内网或云元数据地址"})
		return
	}
	count := 10
	maxCount := 60
	if claims.Role != "admin" {
		maxCount = 20
	}
	if raw := c.Query("count"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 1 && n <= maxCount {
			count = n
		}
	}

	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-cache")
	c.Header("Connection", "keep-alive")
	flusher, ok := c.Writer.(http.Flusher)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(c.Request.Context(), time.Duration(count+5)*time.Second)
	defer cancel()

	var cmd *exec.Cmd
	if runtime.GOOS == "windows" {
		cmd = exec.CommandContext(ctx, "ping", "-n", strconv.Itoa(count), target)
	} else {
		cmd = exec.CommandContext(ctx, "ping", "-c", strconv.Itoa(count), target)
	}

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return
	}
	if err := cmd.Start(); err != nil {
		return
	}

	reTime := regexp.MustCompile(`(?i)(?:time|时间)[=<]?\s*([0-9.]+)\s*ms`)
	reTTL := regexp.MustCompile(`(?i)ttl[=:](\d+)`)
	seq := 0

	scanner := bufio.NewScanner(stdout)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var latency float64 = -1
		var ttl int
		if m := reTime.FindStringSubmatch(line); len(m) == 2 {
			latency, _ = strconv.ParseFloat(m[1], 64)
			seq++
		}
		if m := reTTL.FindStringSubmatch(line); len(m) == 2 {
			ttl, _ = strconv.Atoi(m[1])
		}
		if latency >= 0 || strings.Contains(strings.ToLower(line), "timed out") || strings.Contains(line, "超时") {
			if latency < 0 {
				seq++
			}
			b, _ := json.Marshal(gin.H{
				"seq":        seq,
				"latency_ms": latency,
				"ttl":        ttl,
				"raw":        line,
			})
			_, _ = fmt.Fprintf(c.Writer, "event: ping\ndata: %s\n\n", string(b))
			flusher.Flush()
		}
	}
	_ = cmd.Wait()
	_, _ = fmt.Fprintf(c.Writer, "event: done\ndata: {\"done\":true}\n\n")
	flusher.Flush()
}

type LANHost struct {
	IP        string `json:"ip"`
	OpenPorts []int  `json:"open_ports"`
	LatencyMs int64  `json:"latency_ms"`
}

func (h *handler) scanLAN(c *gin.Context) {
	var req struct {
		CIDR  string `json:"cidr"` // e.g. 192.168.1.0/24
		Ports []int  `json:"ports"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if len(req.Ports) == 0 {
		req.Ports = []int{22, 80, 443, 3389}
	}
	cidr := strings.TrimSpace(req.CIDR)
	if cidr == "" {
		cidr = detectLocalSubnet()
	}

	ip, ipnet, err := net.ParseCIDR(cidr)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "无效的 CIDR 网段，示例: 192.168.1.0/24"})
		return
	}

	// Collect up to 254 IPs
	var ips []string
	for cur := ip.Mask(ipnet.Mask); ipnet.Contains(cur) && len(ips) < 256; incIP(cur) {
		ips = append(ips, cur.String())
	}
	if len(ips) > 2 {
		ips = ips[1 : len(ips)-1]
	}

	var mu sync.Mutex
	found := make([]LANHost, 0)
	var wg sync.WaitGroup
	sem := make(chan struct{}, 64)

	for _, targetIP := range ips {
		wg.Add(1)
		go func(hostIP string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			var open []int
			var minLat int64 = -1
			for _, p := range req.Ports {
				st := time.Now()
				conn, err := net.DialTimeout("tcp", net.JoinHostPort(hostIP, strconv.Itoa(p)), 350*time.Millisecond)
				if err == nil {
					lat := time.Since(st).Milliseconds()
					if minLat < 0 || lat < minLat {
						minLat = lat
					}
					open = append(open, p)
					_ = conn.Close()
				}
			}
			if len(open) > 0 {
				mu.Lock()
				found = append(found, LANHost{IP: hostIP, OpenPorts: open, LatencyMs: minLat})
				mu.Unlock()
			}
		}(targetIP)
	}
	wg.Wait()

	sort.Slice(found, func(i, j int) bool { return found[i].IP < found[j].IP })
	c.JSON(http.StatusOK, gin.H{"cidr": cidr, "items": found})
}

func incIP(ip net.IP) {
	for j := len(ip) - 1; j >= 0; j-- {
		ip[j]++
		if ip[j] > 0 {
			break
		}
	}
}

func detectLocalSubnet() string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return "192.168.1.0/24"
	}
	for _, a := range addrs {
		if ipnet, ok := a.(*net.IPNet); ok && !ipnet.IP.IsLoopback() {
			if ip4 := ipnet.IP.To4(); ip4 != nil {
				return fmt.Sprintf("%d.%d.%d.0/24", ip4[0], ip4[1], ip4[2])
			}
		}
	}
	return "192.168.1.0/24"
}

func (h *handler) probePorts(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	var req struct {
		Host  string `json:"host" binding:"required"`
		Ports []int  `json:"ports" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if claims.Role != "admin" && isRestrictedHost(req.Host) {
		c.JSON(http.StatusForbidden, gin.H{"error": "普通成员禁止探测回环、内网或云元数据端口"})
		return
	}
	if len(req.Ports) > 32 {
		req.Ports = req.Ports[:32]
	}
	type probeItem struct {
		Port      int   `json:"port"`
		Open      bool  `json:"open"`
		LatencyMs int64 `json:"latency_ms"`
	}
	res := make([]probeItem, len(req.Ports))
	var wg sync.WaitGroup
	for i, p := range req.Ports {
		wg.Add(1)
		go func(idx, port int) {
			defer wg.Done()
			st := time.Now()
			conn, err := net.DialTimeout("tcp", net.JoinHostPort(strings.TrimSpace(req.Host), strconv.Itoa(port)), 1500*time.Millisecond)
			lat := time.Since(st).Milliseconds()
			if err == nil {
				_ = conn.Close()
				res[idx] = probeItem{Port: port, Open: true, LatencyMs: lat}
			} else {
				res[idx] = probeItem{Port: port, Open: false, LatencyMs: lat}
			}
		}(i, p)
	}
	wg.Wait()
	c.JSON(http.StatusOK, gin.H{"host": req.Host, "items": res})
}
