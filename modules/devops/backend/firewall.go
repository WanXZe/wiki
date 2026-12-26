package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os/exec"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

type FirewallPortItem struct {
	Port       int    `json:"port"`
	Protocol   string `json:"protocol"` // tcp | udp
	Open       bool   `json:"open"`
	Listening  bool   `json:"listening"`
	Process    string `json:"process"`
	IsSystem   bool   `json:"is_system"`
	RuleAction string `json:"rule_action"` // allow | deny | listening
	RxBytes    uint64 `json:"rx_bytes"`
	TxBytes    uint64 `json:"tx_bytes"`
	TotalBytes uint64 `json:"total_bytes"`
}

type FirewallStatus struct {
	Engine  string             `json:"engine"` // ufw | firewalld | iptables | nftables | windows-firewall | none
	Enabled bool               `json:"enabled"`
	RawInfo string             `json:"raw_info"`
	Ports   []FirewallPortItem `json:"ports"`
}

var systemProcessNames = map[string]bool{
	"sshd": true, "systemd": true, "systemd-resolve": true, "systemd-timesyn": true,
	"systemd-network": true, "dbus-daemon": true, "dnsmasq": true, "chronyd": true,
	"ntpd": true, "rpcbind": true, "avahi-daemon": true, "cupsd": true, "rsyslogd": true,
	"dhclient": true, "NetworkManager": true, "master": true, "cron": true,
	// Windows system processes
	"system": true, "svchost": true, "svchost.exe": true, "lsass": true, "lsass.exe": true,
	"services": true, "services.exe": true, "wininit": true, "wininit.exe": true,
	"spoolsv": true, "spoolsv.exe": true, "idle": true, "registry": true,
	"dns": true, "dashost": true, "msdtc": true,
}

func isSystemPortOrProcess(port int, proc string) bool {
	low := strings.ToLower(strings.TrimSpace(proc))
	if systemProcessNames[low] || systemProcessNames[proc] {
		return true
	}
	if strings.HasPrefix(low, "systemd") {
		return true
	}
	if low == "" && (port == 22 || port == 53 || port == 123 || port == 135 || port == 139 || port == 445 || port == 5353 || port == 111) {
		return true
	}
	return false
}

func runLocalShell(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func runLocalPS(timeout time.Duration, psScript string) (string, error) {
	return runLocalShell(timeout, "powershell", "-NoProfile", "-NonInteractive", "-Command", psScript)
}

// ==================== Windows Local Firewall ====================

func getLocalFirewallWindows() (FirewallStatus, error) {
	st := FirewallStatus{Engine: "windows-firewall", Ports: []FirewallPortItem{}}
	portMap := map[string]*FirewallPortItem{}
	getOrCreate := func(port int, proto string) *FirewallPortItem {
		proto = strings.ToLower(proto)
		if proto != "udp" {
			proto = "tcp"
		}
		key := fmt.Sprintf("%d/%s", port, proto)
		if it, ok := portMap[key]; ok {
			return it
		}
		it := &FirewallPortItem{Port: port, Protocol: proto}
		portMap[key] = it
		return it
	}

	ps := `
$ErrorActionPreference = 'SilentlyContinue'
$profiles = @(Get-NetFirewallProfile | Select-Object Name, Enabled)
$enabled = ($profiles | Where-Object { $_.Enabled -eq $true }).Count -gt 0
$procs = @{}
Get-Process | ForEach-Object { $procs[$_.Id] = $_.ProcessName }
$tcp = @(Get-NetTCPConnection -State Listen | ForEach-Object {
  [PSCustomObject]@{ port = [int]$_.LocalPort; proto = 'tcp'; proc = ($procs[$_.OwningProcess] -as [string]) }
})
$udp = @(Get-NetUDPEndpoint | Select-Object -First 80 | ForEach-Object {
  [PSCustomObject]@{ port = [int]$_.LocalPort; proto = 'udp'; proc = ($procs[$_.OwningProcess] -as [string]) }
})
$rules = @()
Get-NetFirewallRule -Direction Inbound -Enabled True | Where-Object { $_.DisplayName -like 'DevHub-*' } | ForEach-Object {
  $pf = $_ | Get-NetFirewallPortFilter
  $rules += [PSCustomObject]@{ name = $_.DisplayName; action = $_.Action.ToString(); proto = ($pf.Protocol -as [string]); port = (@($pf.LocalPort) -join ',') }
}
[PSCustomObject]@{
  enabled = $enabled
  profiles = ($profiles | ForEach-Object { "$($_.Name):$($_.Enabled)" }) -join ', '
  tcp = @($tcp)
  udp = @($udp)
  rules = @($rules)
} | ConvertTo-Json -Depth 4 -Compress
`
	out, err := runLocalPS(10*time.Second, ps)
	if err != nil {
		return st, fmt.Errorf("读取本机 Windows 防火墙失败: %v", err)
	}
	raw := strings.TrimSpace(out)
	if idx := strings.Index(raw, "{"); idx >= 0 {
		raw = raw[idx:]
	}

	var parsed struct {
		Enabled  bool   `json:"enabled"`
		Profiles string `json:"profiles"`
		TCP      []struct {
			Port  int    `json:"port"`
			Proto string `json:"proto"`
			Proc  string `json:"proc"`
		} `json:"tcp"`
		UDP []struct {
			Port  int    `json:"port"`
			Proto string `json:"proto"`
			Proc  string `json:"proc"`
		} `json:"udp"`
		Rules []struct {
			Name   string `json:"name"`
			Action string `json:"action"`
			Proto  string `json:"proto"`
			Port   string `json:"port"`
		} `json:"rules"`
	}
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return st, fmt.Errorf("解析 Windows 防火墙 JSON 失败: %w", err)
	}
	st.Enabled = parsed.Enabled
	st.RawInfo = parsed.Profiles
	for _, r := range parsed.Rules {
		for _, tok := range strings.Split(r.Port, ",") {
			if p, err := strconv.Atoi(strings.TrimSpace(tok)); err == nil && p > 0 {
				it := getOrCreate(p, r.Proto)
				act := strings.ToLower(r.Action)
				if act == "allow" {
					it.Open = true
					it.RuleAction = "allow"
				} else if act == "block" {
					it.Open = false
					it.RuleAction = "deny"
				}
			}
		}
	}
	for _, t := range parsed.TCP {
		if t.Port <= 0 {
			continue
		}
		it := getOrCreate(t.Port, "tcp")
		it.Listening = true
		if t.Proc != "" && it.Process == "" {
			it.Process = t.Proc
		}
		if it.RuleAction == "" {
			it.RuleAction = "listening"
			it.Open = !st.Enabled
		}
	}
	for _, u := range parsed.UDP {
		if u.Port <= 0 {
			continue
		}
		it := getOrCreate(u.Port, "udp")
		it.Listening = true
		if u.Proc != "" && it.Process == "" {
			it.Process = u.Proc
		}
		if it.RuleAction == "" {
			it.RuleAction = "listening"
			it.Open = !st.Enabled
		}
	}

	for _, it := range portMap {
		it.IsSystem = isSystemPortOrProcess(it.Port, it.Process)
		it.TotalBytes = it.RxBytes + it.TxBytes
		st.Ports = append(st.Ports, *it)
	}
	sort.Slice(st.Ports, func(i, j int) bool {
		if st.Ports[i].Port == st.Ports[j].Port {
			return st.Ports[i].Protocol < st.Ports[j].Protocol
		}
		return st.Ports[i].Port < st.Ports[j].Port
	})
	return st, nil
}

func manageLocalWindowsPort(port int, proto, action string) (string, error) {
	if port < 1 || port > 65535 {
		return "", fmt.Errorf("无效端口号 %d", port)
	}
	protoUp := "TCP"
	if strings.EqualFold(proto, "udp") {
		protoUp = "UDP"
	}
	allowName := fmt.Sprintf("DevHub-Allow-%d-%s", port, protoUp)
	blockName := fmt.Sprintf("DevHub-Block-%d-%s", port, protoUp)

	// Always clean previous DevHub rules for this port/proto first
	_, _ = runLocalShell(6*time.Second, "netsh", "advfirewall", "firewall", "delete", "rule", "name="+allowName)
	_, _ = runLocalShell(6*time.Second, "netsh", "advfirewall", "firewall", "delete", "rule", "name="+blockName)

	switch action {
	case "open":
		out, err := runLocalShell(8*time.Second, "netsh", "advfirewall", "firewall", "add", "rule",
			"name="+allowName, "dir=in", "action=allow", "protocol="+protoUp, fmt.Sprintf("localport=%d", port))
		if err != nil {
			return out, fmt.Errorf("放行本机端口失败（修改 Windows 防火墙需要管理员权限）: %s", strings.TrimSpace(out))
		}
		return out, nil
	case "close":
		out, err := runLocalShell(8*time.Second, "netsh", "advfirewall", "firewall", "add", "rule",
			"name="+blockName, "dir=in", "action=block", "protocol="+protoUp, fmt.Sprintf("localport=%d", port))
		if err != nil {
			return out, fmt.Errorf("封禁本机端口失败（修改 Windows 防火墙需要管理员权限）: %s", strings.TrimSpace(out))
		}
		return out, nil
	case "delete":
		return "deleted", nil
	default:
		return "", fmt.Errorf("unsupported action %s", action)
	}
}

// ==================== Linux Firewall Parser ====================

const linuxFirewallProbeScript = `sh -c '
ENGINE="none"
ENABLED="0"
if command -v ufw >/dev/null 2>&1; then
  ENGINE="ufw"
  UFW_ST=$(ufw status 2>/dev/null)
  echo "$UFW_ST" | grep -qi "Status: active" && ENABLED="1"
elif command -v firewall-cmd >/dev/null 2>&1; then
  ENGINE="firewalld"
  firewall-cmd --state 2>/dev/null | grep -qi "running" && ENABLED="1"
elif command -v nft >/dev/null 2>&1 && nft list ruleset 2>/dev/null | grep -q "table"; then
  ENGINE="nftables"
  ENABLED="1"
elif command -v iptables >/dev/null 2>&1; then
  ENGINE="iptables"
  ENABLED="1"
fi
echo "ENGINE=$ENGINE"
echo "ENABLED=$ENABLED"
echo "---RULES---"
if [ "$ENGINE" = "ufw" ]; then
  ufw status 2>/dev/null
elif [ "$ENGINE" = "firewalld" ]; then
  firewall-cmd --list-ports 2>/dev/null
  firewall-cmd --list-services 2>/dev/null
elif [ "$ENGINE" = "iptables" ]; then
  iptables -L INPUT -n -v -x 2>/dev/null
fi
echo "---LISTEN---"
ss -tulnpH 2>/dev/null || netstat -tulnp 2>/dev/null | tail -n +3
echo "---IPT_IN---"
iptables -L INPUT -n -v -x 2>/dev/null
echo "---IPT_OUT---"
iptables -L OUTPUT -n -v -x 2>/dev/null
'`

func parseLinuxFirewallOutput(out string) FirewallStatus {
	st := FirewallStatus{Engine: "none", Ports: []FirewallPortItem{}}
	portMap := map[string]*FirewallPortItem{}
	getOrCreate := func(port int, proto string) *FirewallPortItem {
		if proto == "" {
			proto = "tcp"
		}
		key := fmt.Sprintf("%d/%s", port, proto)
		if it, ok := portMap[key]; ok {
			return it
		}
		it := &FirewallPortItem{Port: port, Protocol: proto}
		portMap[key] = it
		return it
	}

	var section string
	var rawRules strings.Builder
	reProc := regexp.MustCompile(`"([^"]+)"`)
	rePortProto := regexp.MustCompile(`^(\d+)/(tcp|udp)`)
	reDpt := regexp.MustCompile(`dpt:(\d+)`)
	reSpt := regexp.MustCompile(`spt:(\d+)`)

	for _, rawLine := range strings.Split(out, "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if line == "---RULES---" || line == "---LISTEN---" || line == "---IPT_IN---" || line == "---IPT_OUT---" {
			section = line
			continue
		}
		switch section {
		case "":
			if strings.HasPrefix(line, "ENGINE=") {
				st.Engine = strings.TrimPrefix(line, "ENGINE=")
			} else if strings.HasPrefix(line, "ENABLED=") {
				st.Enabled = strings.TrimPrefix(line, "ENABLED=") == "1"
			}
		case "---RULES---":
			rawRules.WriteString(line + "\n")
			if st.Engine == "ufw" {
				fs := strings.Fields(line)
				if len(fs) >= 2 {
					target := fs[0]
					action := strings.ToUpper(fs[1])
					if action != "ALLOW" && action != "DENY" && action != "REJECT" {
						continue
					}
					if m := rePortProto.FindStringSubmatch(target); len(m) == 3 {
						p, _ := strconv.Atoi(m[1])
						it := getOrCreate(p, m[2])
						it.Open = action == "ALLOW"
						it.RuleAction = strings.ToLower(action)
					} else if p, err := strconv.Atoi(target); err == nil && p > 0 {
						it := getOrCreate(p, "tcp")
						it.Open = action == "ALLOW"
						it.RuleAction = strings.ToLower(action)
					}
				}
			} else if st.Engine == "firewalld" {
				for _, tok := range strings.Fields(line) {
					if m := rePortProto.FindStringSubmatch(tok); len(m) == 3 {
						p, _ := strconv.Atoi(m[1])
						it := getOrCreate(p, m[2])
						it.Open = true
						it.RuleAction = "allow"
					}
				}
			}
		case "---LISTEN---":
			fs := strings.Fields(line)
			if len(fs) < 5 {
				continue
			}
			proto := "tcp"
			if strings.HasPrefix(strings.ToLower(fs[0]), "u") {
				proto = "udp"
			}
			localAddr := fs[4]
			idx := strings.LastIndex(localAddr, ":")
			if idx < 0 {
				continue
			}
			p, err := strconv.Atoi(localAddr[idx+1:])
			if err != nil || p <= 0 {
				continue
			}
			proc := ""
			if m := reProc.FindStringSubmatch(line); len(m) >= 2 {
				proc = m[1]
			}
			it := getOrCreate(p, proto)
			it.Listening = true
			if proc != "" {
				it.Process = proc
			}
			if it.RuleAction == "" {
				it.RuleAction = "listening"
				if !st.Enabled {
					it.Open = true
				}
			}
		case "---IPT_IN---":
			fs := strings.Fields(line)
			if len(fs) < 8 {
				continue
			}
			bytesVal, err := strconv.ParseUint(fs[1], 10, 64)
			if err != nil {
				continue
			}
			proto := strings.ToLower(fs[3])
			if proto != "tcp" && proto != "udp" {
				proto = "tcp"
			}
			if m := reDpt.FindStringSubmatch(line); len(m) == 2 {
				p, _ := strconv.Atoi(m[1])
				it := getOrCreate(p, proto)
				it.RxBytes += bytesVal
				if st.Engine == "iptables" && it.RuleAction == "" {
					target := strings.ToUpper(fs[2])
					if target == "ACCEPT" {
						it.Open = true
						it.RuleAction = "allow"
					} else if target == "DROP" || target == "REJECT" {
						it.Open = false
						it.RuleAction = "deny"
					}
				}
			}
		case "---IPT_OUT---":
			fs := strings.Fields(line)
			if len(fs) < 8 {
				continue
			}
			bytesVal, err := strconv.ParseUint(fs[1], 10, 64)
			if err != nil {
				continue
			}
			proto := strings.ToLower(fs[3])
			if proto != "tcp" && proto != "udp" {
				proto = "tcp"
			}
			if m := reSpt.FindStringSubmatch(line); len(m) == 2 {
				p, _ := strconv.Atoi(m[1])
				it := getOrCreate(p, proto)
				it.TxBytes += bytesVal
			}
		}
	}

	st.RawInfo = strings.TrimSpace(rawRules.String())
	for _, it := range portMap {
		it.IsSystem = isSystemPortOrProcess(it.Port, it.Process)
		it.TotalBytes = it.RxBytes + it.TxBytes
		st.Ports = append(st.Ports, *it)
	}
	sort.Slice(st.Ports, func(i, j int) bool {
		if st.Ports[i].Port == st.Ports[j].Port {
			return st.Ports[i].Protocol < st.Ports[j].Protocol
		}
		return st.Ports[i].Port < st.Ports[j].Port
	})
	return st
}

// ==================== HTTP Handlers (Supports id=0 Localhost & id>0 Remote) ====================

func (h *handler) getFirewallStatus(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.requireDeviceOrHostAdmin(c, id)
	if !ok {
		return
	}

	// id == 0: Localhost firewall (Admin only, verified above)
	if id == 0 {
		if runtime.GOOS == "windows" {
			st, err := getLocalFirewallWindows()
			if err != nil {
				c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
				return
			}
			c.JSON(http.StatusOK, st)
			return
		}
		out, err := runLocalShell(10*time.Second, "sh", "-c", strings.TrimSuffix(strings.TrimPrefix(linuxFirewallProbeScript, "sh -c '"), "'"))
		if err != nil && out == "" {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "读取本机防火墙失败: " + err.Error()})
			return
		}
		c.JSON(http.StatusOK, parseLinuxFirewallOutput(out))
		return
	}

	out, err := h.runSSHCommandAdv(dev, linuxFirewallProbeScript, 14*time.Second)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": "读取防火墙失败: " + err.Error()})
		return
	}
	c.JSON(http.StatusOK, parseLinuxFirewallOutput(out))
}

func (h *handler) toggleFirewall(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.requireDeviceOrHostAdmin(c, id)
	if !ok {
		return
	}
	var req struct {
		Engine  string `json:"engine" binding:"required"`
		Enabled bool   `json:"enabled"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// Localhost toggle
	if id == 0 && runtime.GOOS == "windows" {
		state := "off"
		if req.Enabled {
			state = "on"
		}
		out, err := runLocalShell(10*time.Second, "netsh", "advfirewall", "set", "allprofiles", "state", state)
		if err != nil {
			c.JSON(http.StatusForbidden, gin.H{"error": "切换本机 Windows 防火墙总开关需要管理员权限: " + strings.TrimSpace(out)})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "output": out})
		return
	}

	var cmd string
	switch req.Engine {
	case "ufw":
		if req.Enabled {
			cmd = "ufw --force enable"
		} else {
			cmd = "ufw disable"
		}
	case "firewalld":
		if req.Enabled {
			cmd = "systemctl start firewalld"
		} else {
			cmd = "systemctl stop firewalld"
		}
	default:
		c.JSON(http.StatusBadRequest, gin.H{"error": "当前引擎暂不支持总开关切换: " + req.Engine})
		return
	}

	if id == 0 {
		out, err := runLocalShell(12*time.Second, "sh", "-c", cmd)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "本机操作失败: " + err.Error(), "output": out})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "output": out})
		return
	}

	out, err := h.runSSHCommandAdv(dev, cmd, 12*time.Second)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": "操作失败: " + err.Error(), "output": out})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "output": out})
}

func buildPortCmd(engine string, port int, proto string, action string) (string, error) {
	if port < 1 || port > 65535 {
		return "", fmt.Errorf("invalid port %d", port)
	}
	if strings.ToLower(strings.TrimSpace(proto)) != "udp" {
		proto = "tcp"
	} else {
		proto = "udp"
	}
	switch engine {
	case "ufw":
		switch action {
		case "open":
			return fmt.Sprintf("ufw allow %d/%s", port, proto), nil
		case "close":
			return fmt.Sprintf("ufw deny %d/%s", port, proto), nil
		case "delete":
			return fmt.Sprintf("ufw --force delete allow %d/%s; ufw --force delete deny %d/%s", port, proto, port, proto), nil
		}
	case "firewalld":
		switch action {
		case "open":
			return fmt.Sprintf("firewall-cmd --permanent --add-port=%d/%s && firewall-cmd --reload", port, proto), nil
		case "close", "delete":
			return fmt.Sprintf("firewall-cmd --permanent --remove-port=%d/%s && firewall-cmd --reload", port, proto), nil
		}
	case "iptables":
		switch action {
		case "open":
			return fmt.Sprintf("iptables -D INPUT -p %s --dport %d -j DROP 2>/dev/null; iptables -C INPUT -p %s --dport %d -j ACCEPT 2>/dev/null || iptables -I INPUT -p %s --dport %d -j ACCEPT", proto, port, proto, port, proto, port), nil
		case "close":
			return fmt.Sprintf("iptables -D INPUT -p %s --dport %d -j ACCEPT 2>/dev/null; iptables -C INPUT -p %s --dport %d -j DROP 2>/dev/null || iptables -I INPUT -p %s --dport %d -j DROP", proto, port, proto, port, proto, port), nil
		case "delete":
			return fmt.Sprintf("iptables -D INPUT -p %s --dport %d -j ACCEPT 2>/dev/null; iptables -D INPUT -p %s --dport %d -j DROP 2>/dev/null; true", proto, port, proto, port), nil
		}
	}
	return "", fmt.Errorf("unsupported engine=%s action=%s", engine, action)
}

func (h *handler) manageFirewallPort(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.requireDeviceOrHostAdmin(c, id)
	if !ok {
		return
	}
	var req struct {
		Engine   string `json:"engine" binding:"required"`
		Port     int    `json:"port" binding:"required"`
		Protocol string `json:"protocol"`
		Action   string `json:"action" binding:"required"` // open | close | delete
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	if id == 0 && runtime.GOOS == "windows" {
		out, err := manageLocalWindowsPort(req.Port, req.Protocol, req.Action)
		if err != nil {
			c.JSON(http.StatusForbidden, gin.H{"error": err.Error(), "output": out})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "output": out})
		return
	}

	cmd, err := buildPortCmd(req.Engine, req.Port, req.Protocol, req.Action)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if id == 0 {
		out, err := runLocalShell(12*time.Second, "sh", "-c", cmd)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error(), "output": out})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "output": out})
		return
	}

	out, err := h.runSSHCommandAdv(dev, cmd, 14*time.Second)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error(), "output": out})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "output": out})
}

func (h *handler) batchFirewallPorts(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.requireDeviceOrHostAdmin(c, id)
	if !ok {
		return
	}
	var req struct {
		Engine string `json:"engine" binding:"required"`
		Action string `json:"action" binding:"required"` // open | close
		Ports  []struct {
			Port     int    `json:"port"`
			Protocol string `json:"protocol"`
		} `json:"ports" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	protectedSSHPort := 22
	if dev != nil && dev.Port > 0 && dev.Port <= 65535 {
		protectedSSHPort = dev.Port
	}
	isProtectedPort := func(port int) bool {
		return port == 22 || port == protectedSSHPort
	}

	if id == 0 && runtime.GOOS == "windows" {
		count := 0
		for _, p := range req.Ports {
			if isProtectedPort(p.Port) && req.Action == "close" {
				continue
			}
			if _, err := manageLocalWindowsPort(p.Port, p.Protocol, req.Action); err != nil {
				c.JSON(http.StatusForbidden, gin.H{"error": err.Error(), "count": count})
				return
			}
			count++
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "count": count})
		return
	}

	var cmds []string
	var lastUnsupportedErr error
	for _, p := range req.Ports {
		if isProtectedPort(p.Port) && req.Action == "close" {
			continue
		}
		cmd, err := buildPortCmd(req.Engine, p.Port, p.Protocol, req.Action)
		if err != nil {
			lastUnsupportedErr = err
			continue
		}
		cmds = append(cmds, cmd)
	}
	if len(cmds) == 0 {
		if lastUnsupportedErr != nil {
			c.JSON(http.StatusBadRequest, gin.H{"error": lastUnsupportedErr.Error()})
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": fmt.Sprintf("没有可执行的端口规则（已自动保护 SSH 端口 %d）", protectedSSHPort)})
		return
	}

	if id == 0 {
		out, err := runLocalShell(20*time.Second, "sh", "-c", strings.Join(cmds, " ; "))
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error(), "output": out})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true, "count": len(cmds), "output": out})
		return
	}

	out, err := h.runSSHCommandAdv(dev, strings.Join(cmds, " ; "), 20*time.Second)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error(), "output": out})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "count": len(cmds), "output": out})
}
