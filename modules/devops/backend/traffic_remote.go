package backend

import (
	"bufio"
	"encoding/json"
	"fmt"
	"net"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ==================== Persistent Real-Time Remote Traffic Collector ====================

type RemoteCollectorSnapshot struct {
	Status  string `json:"status"` // idle | connecting | streaming | error
	Source  string `json:"source"`
	Mode    string `json:"mode"` // auto | conn | file
	LogPath string `json:"log_path"`
	Error   string `json:"error"`
}

type remoteTrafficRunner struct {
	deviceID  int64
	mode      string
	logPath   string
	mu        sync.Mutex
	status    string
	source    string
	lastErr   string
	lastTouch time.Time
	stopCh    chan struct{}
	stopOnce  sync.Once
}

func (r *remoteTrafficRunner) stop() {
	r.stopOnce.Do(func() {
		close(r.stopCh)
	})
}

func (r *remoteTrafficRunner) touch() {
	r.mu.Lock()
	r.lastTouch = time.Now()
	r.mu.Unlock()
}

func (r *remoteTrafficRunner) snapshot() RemoteCollectorSnapshot {
	r.mu.Lock()
	defer r.mu.Unlock()
	return RemoteCollectorSnapshot{
		Status:  r.status,
		Source:  r.source,
		Mode:    r.mode,
		LogPath: r.logPath,
		Error:   r.lastErr,
	}
}

func (r *remoteTrafficRunner) setState(status, source, errMsg string) {
	r.mu.Lock()
	r.status = status
	if source != "" {
		r.source = source
	}
	r.lastErr = errMsg
	r.mu.Unlock()
}

// Multi-format HTTP access log regexes
var (
	// Common / Combined Nginx & Apache format (with optional vhost prefix)
	reCLFLog = regexp.MustCompile(`(\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]+)\s+\S+\s+\S+\s+\[([^\]]+)\]\s+"([A-Z]+)\s+(\S+)\s+([^"]+)"\s+(\d{3})\s+(\d+|-)(?:\s+"([^"]*)"\s+"([^"]*)")?`)
	// Python Uvicorn / Gunicorn / Flask Werkzeug format: 1.2.3.4:54321 - "GET /path HTTP/1.1" 200
	rePythonHTTP = regexp.MustCompile(`(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?\s+-\s+(?:\[[^\]]+\]\s+)?"([A-Z]+)\s+(\S+)\s+([^"]+)"\s+(\d{3})`)
	// Go Gin log format: [GIN] ... | 200 | 1.2ms | 1.2.3.4 | GET "/path"
	reGinLog = regexp.MustCompile(`\|\s*(\d{3})\s*\|\s*[^|]+\|\s*(\S+)\s*\|\s*([A-Z]+)\s+"([^"]+)"`)
	reProcSS = regexp.MustCompile(`"([^"]+)"`)
)

func (h *handler) ensureRemoteCollector(dev *Device, mode, logPath string) RemoteCollectorSnapshot {
	if mode != "conn" && mode != "file" {
		mode = "auto"
	}
	logPath = strings.TrimSpace(logPath)

	h.traffic.remoteMu.Lock()
	cur := h.traffic.collectors[dev.ID]
	if cur != nil {
		snap := cur.snapshot()
		sameCfg := cur.mode == mode && cur.logPath == logPath
		alive := snap.Status == "connecting" || snap.Status == "streaming"
		if sameCfg && alive {
			cur.touch()
			h.traffic.remoteMu.Unlock()
			return cur.snapshot()
		}
		// Restart if config changed or previous stream errored/stopped
		cur.stop()
		delete(h.traffic.collectors, dev.ID)
	}

	runner := &remoteTrafficRunner{
		deviceID:  dev.ID,
		mode:      mode,
		logPath:   logPath,
		status:    "connecting",
		source:    "正在建立持久 SSH 采集通道...",
		lastTouch: time.Now(),
		stopCh:    make(chan struct{}),
	}
	h.traffic.collectors[dev.ID] = runner
	h.traffic.remoteMu.Unlock()

	devCopy := *dev
	go h.runRemoteCollectorLoop(&devCopy, runner)
	return runner.snapshot()
}

func (h *handler) getRemoteCollectorSnapshot(deviceID int64) *RemoteCollectorSnapshot {
	h.traffic.remoteMu.Lock()
	cur := h.traffic.collectors[deviceID]
	h.traffic.remoteMu.Unlock()
	if cur == nil {
		return nil
	}
	s := cur.snapshot()
	return &s
}

func (h *handler) stopRemoteCollector(deviceID int64) {
	h.traffic.remoteMu.Lock()
	cur := h.traffic.collectors[deviceID]
	delete(h.traffic.collectors, deviceID)
	h.traffic.remoteMu.Unlock()
	if cur != nil {
		cur.stop()
	}
}

func buildRemoteCollectorScript(mode, customPath string) string {
	// Always safe POSIX sh script; uses single-quote-safe shellQuote for customPath
	if mode == "file" && customPath != "" {
		quoted := shellQuote(customPath)
		return fmt.Sprintf(`sh -c '
F=%s
if [ ! -r "$F" ]; then
  echo "__ERR__=无法读取日志文件: $F"
  exit 1
fi
echo "__SRC__=指定日志: $F"
tail -n 60 -F "$F" 2>/dev/null | while IFS= read -r line; do
  printf "LOG|%%s\n" "$line"
done
'`, quoted)
	}

	if mode == "conn" {
		return `sh -c '
echo "__SRC__=实时入站连接捕获 (ss 1s)"
while true; do
  PORTS=$(ss -tlH 2>/dev/null | awk "{print \$4}" | sed "s/.*://" | sort -nu | tr "\n" ",")
  printf "TICK|%s\n" "$PORTS"
  ss -tnpH state established 2>/dev/null | while IFS= read -r l; do
    printf "CONN|%s\n" "$l"
  done
  sleep 1
done
'`
	}

	// Default "auto" mode:
	// 1) Look for most recently modified readable Nginx/OpenResty/BT/Apache/Caddy/Traefik access log
	// 2) If found, stream tail -n 60 -F live
	// 3) If not found, automatically fall back to 1-second live inbound TCP connection capture (ss)
	return `sh -c '
CAND=""
for p in /var/log/nginx/access.log /var/log/nginx/*access*.log /www/wwwlogs/*access*.log /www/wwwlogs/*.log /var/log/openresty/access.log /var/log/apache2/access.log /var/log/httpd/access_log /var/log/caddy/access.log /var/log/traefik/access.log; do
  case "$p" in *error.log|*error_log) continue ;; esac
  if [ -f "$p" ] && [ -r "$p" ] && [ -s "$p" ]; then
    CAND="$p"
    break
  fi
done
if [ -n "$CAND" ]; then
  echo "__SRC__=Web访问日志: $CAND"
  tail -n 60 -F "$CAND" 2>/dev/null | while IFS= read -r line; do
    printf "LOG|%s\n" "$line"
  done
else
  echo "__SRC__=实时入站连接捕获 (ss 1s · 未检测到 Nginx/Apache 日志)"
  while true; do
    PORTS=$(ss -tlH 2>/dev/null | awk "{print \$4}" | sed "s/.*://" | sort -nu | tr "\n" ",")
    printf "TICK|%s\n" "$PORTS"
    ss -tnpH state established 2>/dev/null | while IFS= read -r l; do
      printf "CONN|%s\n" "$l"
    done
    sleep 1
  done
fi
'`
}

func (h *handler) runRemoteCollectorLoop(dev *Device, runner *remoteTrafficRunner) {
	defer func() {
		h.traffic.remoteMu.Lock()
		if h.traffic.collectors[dev.ID] == runner {
			delete(h.traffic.collectors, dev.ID)
		}
		h.traffic.remoteMu.Unlock()
	}()

	client, cleanupSSH, err := h.dialSSHAdvanced(dev)
	if err != nil {
		runner.setState("error", "", "SSH 采集连接失败: "+err.Error())
		return
	}
	defer cleanupSSH()

	sess, err := client.NewSession()
	if err != nil {
		runner.setState("error", "", "创建 SSH 会话失败: "+err.Error())
		return
	}
	defer sess.Close()

	stdout, err := sess.StdoutPipe()
	if err != nil {
		runner.setState("error", "", "读取管道失败: "+err.Error())
		return
	}

	script := buildRemoteCollectorScript(runner.mode, runner.logPath)
	if err := sess.Start(script); err != nil {
		runner.setState("error", "", "启动远端采集脚本失败: "+err.Error())
		return
	}
	defer runner.stop()

	// Idle watchdog: close SSH stream automatically if frontend stopped polling for > 25s
	go func() {
		ticker := time.NewTicker(4 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-runner.stopCh:
				_ = sess.Close()
				return
			case <-ticker.C:
				runner.mu.Lock()
				idle := time.Since(runner.lastTouch)
				runner.mu.Unlock()
				if idle > 25*time.Second {
					runner.setState("stopped", "", "")
					runner.stop()
					_ = sess.Close()
					return
				}
			}
		}
	}()

	// Connection tracker state for `ss` 1-second mode
	listenPorts := map[int]bool{}
	activeConns := map[string]bool{}
	currentTickConns := map[string]bool{}
	firstTick := true

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 64*1024), 512*1024)

	for scanner.Scan() {
		select {
		case <-runner.stopCh:
			return
		default:
		}
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}

		if strings.HasPrefix(line, "__ERR__=") {
			runner.setState("error", "", strings.TrimPrefix(line, "__ERR__="))
			return
		}
		if strings.HasPrefix(line, "__SRC__=") {
			runner.setState("streaming", strings.TrimPrefix(line, "__SRC__="), "")
			continue
		}

		if strings.HasPrefix(line, "LOG|") {
			rawLog := strings.TrimPrefix(line, "LOG|")
			h.ingestRemoteLogLine(dev, rawLog)
			continue
		}

		if strings.HasPrefix(line, "TICK|") {
			if !firstTick {
				// Replace activeConns with last completed tick so closed connections can be re-recorded if client reconnects
				activeConns = currentTickConns
			}
			firstTick = false
			currentTickConns = map[string]bool{}
			listenPorts = map[int]bool{}
			for _, tok := range strings.Split(strings.TrimPrefix(line, "TICK|"), ",") {
				if p, err := strconv.Atoi(strings.TrimSpace(tok)); err == nil && p > 0 {
					listenPorts[p] = true
				}
			}
			continue
		}

		if strings.HasPrefix(line, "CONN|") {
			rawConn := strings.TrimPrefix(line, "CONN|")
			h.ingestRemoteConnLine(dev, rawConn, listenPorts, activeConns, currentTickConns)
		}
	}

	_ = sess.Wait()
	snap := runner.snapshot()
	if snap.Status != "stopped" && snap.Status != "error" {
		runner.setState("stopped", snap.Source, "")
	}
}

func (h *handler) ingestRemoteLogLine(dev *Device, raw string) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return
	}

	var ip, method, reqPath string
	var status int
	var ts = time.Now().UTC()
	headers := map[string]string{
		"Host":            dev.Host,
		"X-Source-Server": dev.Name,
	}

	// 1. Caddy / Nginx JSON access log
	if strings.HasPrefix(raw, "{") {
		var obj map[string]any
		if json.Unmarshal([]byte(raw), &obj) == nil {
			if reqObj, ok := obj["request"].(map[string]any); ok {
				if v, ok := reqObj["remote_ip"].(string); ok {
					ip = normalizeIP(v)
				} else if v, ok := reqObj["client_ip"].(string); ok {
					ip = normalizeIP(v)
				}
				if v, ok := reqObj["method"].(string); ok {
					method = v
				}
				if v, ok := reqObj["uri"].(string); ok {
					reqPath = v
				}
				if v, ok := reqObj["host"].(string); ok && v != "" {
					headers["Host"] = v
				}
				if hdrs, ok := reqObj["headers"].(map[string]any); ok {
					for hk, hv := range hdrs {
						if arr, ok := hv.([]any); ok {
							parts := make([]string, 0, len(arr))
							for _, a := range arr {
								parts = append(parts, fmt.Sprint(a))
							}
							headers[hk] = strings.Join(parts, ", ")
						} else {
							headers[hk] = fmt.Sprint(hv)
						}
					}
				}
			}
			if st, ok := obj["status"].(float64); ok {
				status = int(st)
			}
		}
	}

	// 2. Nginx / Apache / OpenResty / BT Combined Log Format
	if ip == "" {
		if m := reCLFLog.FindStringSubmatch(raw); len(m) >= 8 {
			ip = normalizeIP(m[1])
			if parsedT, err := time.Parse("02/Jan/2006:15:04:05 -0700", m[2]); err == nil {
				ts = parsedT.UTC()
			}
			method = m[3]
			reqPath = m[4]
			headers["Protocol"] = m[5]
			status, _ = strconv.Atoi(m[6])
			headers["Response-Bytes"] = m[7]
			if len(m) >= 10 {
				if m[8] != "" && m[8] != "-" {
					headers["Referer"] = m[8]
				}
				if m[9] != "" && m[9] != "-" {
					headers["User-Agent"] = m[9]
				}
			}
		}
	}

	// 3. Python Uvicorn / Flask / Werkzeug log line
	if ip == "" {
		if m := rePythonHTTP.FindStringSubmatch(raw); len(m) >= 6 {
			ip = normalizeIP(m[1])
			method = m[2]
			reqPath = m[3]
			headers["Protocol"] = m[4]
			status, _ = strconv.Atoi(m[5])
		}
	}

	// 4. Go Gin log line
	if ip == "" {
		if m := reGinLog.FindStringSubmatch(raw); len(m) >= 5 {
			status, _ = strconv.Atoi(m[1])
			ip = normalizeIP(m[2])
			method = m[3]
			reqPath = m[4]
		}
	}

	if ip == "" || reqPath == "" {
		return
	}
	if method == "" {
		method = "GET"
	}
	if status <= 0 {
		status = 200
	}

	fullURL := reqPath
	if !strings.HasPrefix(reqPath, "http://") && !strings.HasPrefix(reqPath, "https://") {
		if !strings.HasPrefix(reqPath, "/") {
			reqPath = "/" + reqPath
		}
		host := headers["Host"]
		if host == "" {
			host = dev.Host
		}
		fullURL = fmt.Sprintf("http://%s%s", host, reqPath)
	}

	// Deduplicate on initial tail backfill
	var exists int
	_ = h.db.QueryRow(
		`SELECT COUNT(*) FROM devops_traffic_logs WHERE device_id = ? AND ip = ? AND url = ? AND status = ? AND created_at = ?`,
		dev.ID, ip, fullURL, status, ts,
	).Scan(&exists)
	if exists > 0 {
		return
	}

	h.traffic.recordHit(dev.ID, ip, method, fullURL, status, headers, 0, ts)
}

func splitHostPortLoose(addr string) (string, int) {
	idx := strings.LastIndex(addr, ":")
	if idx < 0 {
		return addr, 0
	}
	host := strings.Trim(addr[:idx], "[]")
	port, _ := strconv.Atoi(addr[idx+1:])
	return normalizeIP(host), port
}

func (h *handler) ingestRemoteConnLine(
	dev *Device,
	raw string,
	listenPorts map[int]bool,
	prevActive map[string]bool,
	currActive map[string]bool,
) {
	// ss -tnpH state established output columns:
	// Recv-Q Send-Q Local-Address:Port Peer-Address:Port Process...
	fs := strings.Fields(raw)
	if len(fs) < 4 {
		return
	}
	localIP, localPort := splitHostPortLoose(fs[2])
	peerIP, peerPort := splitHostPortLoose(fs[3])
	if localPort <= 0 || peerPort <= 0 || peerIP == "" {
		return
	}
	// Only record INBOUND connections targeting a local listening port (ignore outbound noise & loopback)
	if len(listenPorts) > 0 && !listenPorts[localPort] {
		return
	}
	if ipParsed := net.ParseIP(peerIP); ipParsed == nil || ipParsed.IsLoopback() {
		return
	}

	connKey := fmt.Sprintf("%s:%d->%d", peerIP, peerPort, localPort)
	currActive[connKey] = true
	if prevActive[connKey] {
		// Already logged while connection remains established
		return
	}
	prevActive[connKey] = true

	proc := ""
	if m := reProcSS.FindStringSubmatch(raw); len(m) >= 2 {
		proc = m[1]
	}

	displayPort := localPort
	if strings.Contains(strings.ToLower(proc), "sshd") && localPort == 22 && dev.Port > 0 && dev.Port != 22 {
		// NAT-mapped VPS: external port dev.Port is DNAT'd to internal VM port 22
		displayPort = dev.Port
	}

	scheme := "tcp"
	switch displayPort {
	case 80, 8080, 8000, 3000, 3001:
		scheme = "http"
	case 443, 8443:
		scheme = "https"
	case 22:
		scheme = "ssh"
	default:
		if strings.Contains(strings.ToLower(proc), "sshd") {
			scheme = "ssh"
		}
	}
	fullURL := fmt.Sprintf("%s://%s:%d/", scheme, dev.Host, displayPort)
	headers := map[string]string{
		"Host":             fmt.Sprintf("%s:%d", dev.Host, displayPort),
		"Internal-Address": fmt.Sprintf("%s:%d", localIP, localPort),
		"External-Port":    strconv.Itoa(displayPort),
		"Remote-Address":   fmt.Sprintf("%s:%d", peerIP, peerPort),
		"Target-Port":      strconv.Itoa(localPort),
		"Process":          proc,
		"Protocol":         strings.ToUpper(scheme),
		"X-Source-Server":  dev.Name,
		"Capture-Mode":     "ss 实时入站连接",
	}
	h.traffic.recordHit(dev.ID, peerIP, "CONN", fullURL, 200, headers, 0, time.Now().UTC())
}
