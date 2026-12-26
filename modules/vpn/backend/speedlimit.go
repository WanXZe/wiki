package backend

import (
	"bufio"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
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

const (
	maxSpeedLimitMbps = 10000
	defaultAccessLog  = "/opt/3x-ui-flclash/log/access.log"
	htbRootHandle     = "1:"
	htbParentClass    = "1:1"
	htbDefaultClass   = "999"
	flowerPrefV4      = "10"
	flowerPrefV6      = "11"
)

var (
	accessLogLineRe = regexp.MustCompile(`^(\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2})[^ ]* from (?:tcp:|udp:)?(?:\[([0-9a-fA-F:]+)\]|(\d{1,3}(?:\.\d{1,3}){3})):\d+ .* email:\s*(\S+)`)
	routeDevRe      = regexp.MustCompile(`\bdev\s+([a-zA-Z0-9._-]+)`)
)

type speedEngineStatus struct {
	Enabled         bool   `json:"enabled"`
	Interface       string `json:"interface"`
	LimitedClients  int    `json:"limited_clients"`
	ActiveShapedIPs int    `json:"active_shaped_ips"`
	LastSync        string `json:"last_sync"`
	LastError       string `json:"last_error,omitempty"`
}

type speedShaper struct {
	reconcileMu   sync.Mutex
	statusMu      sync.RWMutex
	iface         string
	accessLog     string
	rootReady     bool
	lastHash      string
	classAlloc    map[string]int // client_email -> stable class minor id (10..980)
	appliedRates  map[int]int    // class minor id -> last applied Mbps
	status        speedEngineStatus
	reconcileCh   chan struct{}
}

func newSpeedShaper() *speedShaper {
	return &speedShaper{
		iface:        envOr("VPN_EGRESS_IFACE", ""),
		accessLog:    envOr("VPN_XRAY_ACCESS_LOG", defaultAccessLog),
		classAlloc:   map[string]int{},
		appliedRates: map[int]int{},
		reconcileCh:  make(chan struct{}, 1),
	}
}

func (m *module) registerSpeedRoutes(r *gin.RouterGroup) {
	r.POST("/vpn-admin/clients/:email/speed-limit", m.setClientSpeedLimitHandler)
	r.POST("/vpn-admin/clients/bulk-speed-limit", m.bulkSetClientSpeedLimitHandler)
}

func (m *module) startSpeedReconciler(ctx context.Context) {
	if runtime.GOOS != "linux" {
		return
	}
	go func() {
		select {
		case <-ctx.Done():
			return
		case <-time.After(3 * time.Second):
		}
		m.reconcileSpeedLimits(ctx)

		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				m.reconcileSpeedLimits(ctx)
			case <-m.shaper.reconcileCh:
				m.reconcileSpeedLimits(ctx)
			}
		}
	}()
}

func (m *module) triggerSpeedReconcile() {
	if m.shaper == nil || runtime.GOOS != "linux" {
		return
	}
	select {
	case m.shaper.reconcileCh <- struct{}{}:
	default:
	}
}

func ensureSpeedLimitTable(db *sql.DB) error {
	_, err := db.Exec(`CREATE TABLE IF NOT EXISTS client_speed_limits (
		client_email TEXT PRIMARY KEY,
		speed_limit_mbps INTEGER NOT NULL DEFAULT 0,
		updated_at TEXT NOT NULL
	)`)
	return err
}

func loadClientSpeedMap(db *sql.DB) (map[string]int, error) {
	if err := ensureSpeedLimitTable(db); err != nil {
		return nil, err
	}
	rows, err := db.Query("SELECT COALESCE(client_email,''), COALESCE(speed_limit_mbps,0) FROM client_speed_limits")
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	res := map[string]int{}
	for rows.Next() {
		var em string
		var mbps int
		if err := rows.Scan(&em, &mbps); err != nil {
			return nil, err
		}
		if em != "" && mbps > 0 {
			res[em] = mbps
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return res, nil
}

func upsertClientSpeedLimit(db *sql.DB, email string, mbps int) error {
	email = strings.TrimSpace(email)
	if email == "" {
		return nil
	}
	if err := ensureSpeedLimitTable(db); err != nil {
		return err
	}
	if mbps <= 0 {
		_, err := db.Exec("DELETE FROM client_speed_limits WHERE client_email = ?", email)
		return err
	}
	_, err := db.Exec(
		`INSERT INTO client_speed_limits (client_email, speed_limit_mbps, updated_at)
		 VALUES (?, ?, ?)
		 ON CONFLICT(client_email) DO UPDATE SET speed_limit_mbps = excluded.speed_limit_mbps, updated_at = excluded.updated_at`,
		email, mbps, time.Now().Format("2006-01-02 15:04:05"),
	)
	return err
}

func validateSpeedMbps(v int) error {
	if v < 0 || v > maxSpeedLimitMbps {
		return fmt.Errorf("限速值必须在 0-%d Mbps 之间（0 表示不限速）", maxSpeedLimitMbps)
	}
	return nil
}

func (m *module) setClientSpeedLimitHandler(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4<<10)
	email := strings.TrimSpace(c.Param("email"))
	if email == "" {
		fail(c, http.StatusBadRequest, errors.New("客户端标识不能为空"))
		return
	}

	var body struct {
		SpeedLimitMbps *int `json:"speed_limit_mbps" binding:"required"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	mbps := *body.SpeedLimitMbps
	if err := validateSpeedMbps(mbps); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}

	db, err := m.openShopDB()
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	if err := upsertClientSpeedLimit(db, email, mbps); err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	m.triggerSpeedReconcile()
	if mbps == 0 {
		success(c, fmt.Sprintf("已取消 %s 的限速", email), gin.H{"email": email, "speed_limit_mbps": 0})
	} else {
		success(c, fmt.Sprintf("已将 %s 限速设为 %d Mbps", email, mbps), gin.H{"email": email, "speed_limit_mbps": mbps})
	}
}

func (m *module) bulkSetClientSpeedLimitHandler(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 64<<10)
	var body struct {
		Emails         []string `json:"emails" binding:"required"`
		SpeedLimitMbps *int     `json:"speed_limit_mbps" binding:"required"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}
	if len(body.Emails) == 0 || len(body.Emails) > 500 {
		fail(c, http.StatusBadRequest, errors.New("请至少选择 1 个客户端（单次最多 500 个）"))
		return
	}
	mbps := *body.SpeedLimitMbps
	if err := validateSpeedMbps(mbps); err != nil {
		fail(c, http.StatusBadRequest, err)
		return
	}

	db, err := m.openShopDB()
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	if err := ensureSpeedLimitTable(db); err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}

	tx, err := db.Begin()
	if err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	nowStr := time.Now().Format("2006-01-02 15:04:05")
	updated := 0
	seen := map[string]bool{}
	for _, em := range body.Emails {
		em = strings.TrimSpace(em)
		if em == "" || seen[em] {
			continue
		}
		seen[em] = true
		if mbps <= 0 {
			_, err = tx.Exec("DELETE FROM client_speed_limits WHERE client_email = ?", em)
		} else {
			_, err = tx.Exec(
				`INSERT INTO client_speed_limits (client_email, speed_limit_mbps, updated_at)
				 VALUES (?, ?, ?)
				 ON CONFLICT(client_email) DO UPDATE SET speed_limit_mbps = excluded.speed_limit_mbps, updated_at = excluded.updated_at`,
				em, mbps, nowStr,
			)
		}
		if err != nil {
			_ = tx.Rollback()
			fail(c, http.StatusInternalServerError, err)
			return
		}
		updated++
	}
	if err := tx.Commit(); err != nil {
		fail(c, http.StatusInternalServerError, err)
		return
	}
	m.triggerSpeedReconcile()

	msg := fmt.Sprintf("已批量取消 %d 个客户端限速", updated)
	if mbps > 0 {
		msg = fmt.Sprintf("已将 %d 个客户端批量限速为 %d Mbps", updated, mbps)
	}
	success(c, msg, gin.H{"updated": updated, "speed_limit_mbps": mbps})
}

func (m *module) setSpeedStatus(st speedEngineStatus) {
	m.shaper.statusMu.Lock()
	m.shaper.status = st
	m.shaper.statusMu.Unlock()
}

func (m *module) getSpeedEngineStatus() speedEngineStatus {
	if m.shaper == nil {
		return speedEngineStatus{}
	}
	m.shaper.statusMu.RLock()
	defer m.shaper.statusMu.RUnlock()
	return m.shaper.status
}

func detectEgressInterface(ctx context.Context) string {
	cctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(cctx, "ip", "route", "get", "1.1.1.1").Output()
	if err == nil {
		if match := routeDevRe.FindStringSubmatch(string(out)); len(match) == 2 {
			return match[1]
		}
	}
	return "eth0"
}

func readActiveClientIPs(ctx context.Context, xuiDBPath, accessLogPath string) (map[string][]string, error) {
	ipSets := map[string]map[string]bool{}
	addIP := func(email, ipStr string) {
		email = strings.TrimSpace(email)
		ip := net.ParseIP(strings.TrimSpace(ipStr))
		if email == "" || ip == nil || ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() {
			return
		}
		if ipSets[email] == nil {
			ipSets[email] = map[string]bool{}
		}
		ipSets[email][ip.String()] = true
	}

	// 1. Read 3x-ui inbound_client_ips table
	db, err := sql.Open("sqlite", xuiDBPath)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if conn, cerr := db.Conn(ctx); cerr == nil {
		_, _ = conn.ExecContext(ctx, "PRAGMA busy_timeout=2000")
		if rows, qerr := conn.QueryContext(ctx, "SELECT COALESCE(client_email,''), COALESCE(ips,'') FROM inbound_client_ips"); qerr == nil {
			for rows.Next() {
				var em, rawIPs string
				if rows.Scan(&em, &rawIPs) == nil && em != "" && rawIPs != "" {
					for _, tok := range strings.FieldsFunc(rawIPs, func(r rune) bool {
						return r == ',' || r == ' ' || r == '\n' || r == '"' || r == '[' || r == ']'
					}) {
						addIP(em, tok)
					}
				}
			}
			_ = rows.Close()
		}
		_ = conn.Close()
	}
	_ = db.Close()

	// 2. Tail recent Xray access.log (last 512 KB, entries within 30 minutes)
	if f, oerr := os.Open(accessLogPath); oerr == nil {
		defer f.Close()
		if st, serr := f.Stat(); serr == nil {
			const maxTail int64 = 512 * 1024
			if st.Size() > maxTail {
				_, _ = f.Seek(st.Size()-maxTail, io.SeekStart)
			}
		}
		cutoff := time.Now().Add(-30 * time.Minute)
		scanner := bufio.NewScanner(f)
		for scanner.Scan() {
			line := scanner.Text()
			match := accessLogLineRe.FindStringSubmatch(line)
			if len(match) != 5 {
				continue
			}
			if ts, terr := time.ParseInLocation("2006/01/02 15:04:05", match[1], time.Local); terr == nil {
				if ts.Before(cutoff) {
					continue
				}
			}
			ipStr := match[3]
			if ipStr == "" {
				ipStr = match[2]
			}
			addIP(match[4], ipStr)
		}
	}

	out := make(map[string][]string, len(ipSets))
	for em, set := range ipSets {
		list := make([]string, 0, len(set))
		for ip := range set {
			list = append(list, ip)
		}
		sort.Strings(list)
		out[em] = list
	}
	return out, nil
}

func runCmdCtx(ctx context.Context, name string, args ...string) (string, error) {
	cctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	out, err := exec.CommandContext(cctx, name, args...).CombinedOutput()
	if err != nil {
		return string(out), fmt.Errorf("%s %v: %w (%s)", name, args, err, strings.TrimSpace(string(out)))
	}
	return string(out), nil
}

func (s *speedShaper) ensureHTBRoot(ctx context.Context, iface string) error {
	if s.rootReady {
		out, err := runCmdCtx(ctx, "tc", "qdisc", "show", "dev", iface)
		if err == nil && strings.Contains(out, "qdisc htb 1:") {
			return nil
		}
		s.rootReady = false
	}
	// Install persistent HTB root once (non-destructive if already HTB 1:)
	out, err := runCmdCtx(ctx, "tc", "qdisc", "show", "dev", iface)
	if err != nil {
		return err
	}
	if !strings.Contains(out, "qdisc htb 1:") {
		if _, err := runCmdCtx(ctx, "tc", "qdisc", "replace", "dev", iface, "root", "handle", htbRootHandle, "htb", "default", htbDefaultClass); err != nil {
			return err
		}
	}
	if _, err := runCmdCtx(ctx, "tc", "class", "replace", "dev", iface, "parent", htbRootHandle, "classid", htbParentClass, "htb", "rate", "1000mbit", "ceil", "1000mbit"); err != nil {
		return err
	}
	if _, err := runCmdCtx(ctx, "tc", "class", "replace", "dev", iface, "parent", htbParentClass, "classid", "1:"+htbDefaultClass, "htb", "rate", "500mbit", "ceil", "1000mbit"); err != nil {
		return err
	}
	_, _ = runCmdCtx(ctx, "tc", "qdisc", "replace", "dev", iface, "parent", "1:"+htbDefaultClass, "handle", htbDefaultClass+":", "fq_codel")
	s.rootReady = true
	return nil
}

func (s *speedShaper) allocClassID(email string) int {
	if id, ok := s.classAlloc[email]; ok {
		return id
	}
	used := map[int]bool{}
	for _, id := range s.classAlloc {
		used[id] = true
	}
	for id := 10; id < 980; id++ {
		if !used[id] {
			s.classAlloc[email] = id
			return id
		}
	}
	return 0
}

func (m *module) reconcileSpeedLimits(parentCtx context.Context) {
	if m.shaper == nil || runtime.GOOS != "linux" {
		return
	}
	ctx, cancel := context.WithTimeout(parentCtx, 25*time.Second)
	defer cancel()

	m.shaper.reconcileMu.Lock()
	defer m.shaper.reconcileMu.Unlock()

	if m.shaper.iface == "" {
		m.shaper.iface = detectEgressInterface(ctx)
	}
	iface := m.shaper.iface

	db, err := m.openShopDB()
	if err != nil {
		st := m.getSpeedEngineStatus()
		st.Interface = iface
		st.LastSync = time.Now().Format("15:04:05")
		st.LastError = "openShopDB: " + err.Error()
		m.setSpeedStatus(st)
		return
	}
	limits, err := loadClientSpeedMap(db)
	if err != nil {
		// Preserve last applied kernel rules on transient SQLite error (never fail-open).
		st := m.getSpeedEngineStatus()
		st.Interface = iface
		st.LastSync = time.Now().Format("15:04:05")
		st.LastError = "loadClientSpeedMap: " + err.Error()
		m.setSpeedStatus(st)
		return
	}

	inbs, ierr := m.inbounds()
	if ierr != nil {
		st := m.getSpeedEngineStatus()
		st.Interface = iface
		st.LimitedClients = len(limits)
		st.LastSync = time.Now().Format("15:04:05")
		st.LastError = "inbounds: " + ierr.Error()
		m.setSpeedStatus(st)
		return
	}
	portSet := map[int]bool{34433: true}
	for _, ib := range inbs {
		if ib.Enable && ib.Port >= 1024 && ib.Port <= 65535 {
			portSet[ib.Port] = true
		}
	}
	ports := make([]int, 0, len(portSet))
	for p := range portSet {
		ports = append(ports, p)
	}
	sort.Ints(ports)

	clientIPs, err := readActiveClientIPs(ctx, m.cfg.xuiDBPath, m.shaper.accessLog)
	if err != nil {
		st := m.getSpeedEngineStatus()
		st.Interface = iface
		st.LimitedClients = len(limits)
		st.LastSync = time.Now().Format("15:04:05")
		st.LastError = "readActiveClientIPs: " + err.Error()
		m.setSpeedStatus(st)
		return
	}

	// Build per-account independent HTB assignments (each limited account gets its own leaf class).
	// If multiple limited accounts share a public IP (NAT), assign that IP to the strictest account class.
	type ipAssignment struct {
		ip      string
		classID int
		mbps    int
	}
	desiredAccounts := map[string]int{} // email -> mbps (only accounts with >=1 active IP)
	ipBest := map[string]ipAssignment{}

	emailsSorted := make([]string, 0, len(limits))
	for em := range limits {
		emailsSorted = append(emailsSorted, em)
	}
	sort.Strings(emailsSorted)

	for _, em := range emailsSorted {
		mbps := limits[em]
		if mbps <= 0 {
			continue
		}
		ips := clientIPs[em]
		if len(ips) == 0 {
			continue
		}
		cid := m.shaper.allocClassID(em)
		if cid == 0 {
			continue
		}
		desiredAccounts[em] = mbps
		for _, ip := range ips {
			if cur, ok := ipBest[ip]; !ok || mbps < cur.mbps {
				ipBest[ip] = ipAssignment{ip: ip, classID: cid, mbps: mbps}
			}
		}
	}

	// Release class allocations for accounts no longer rate-limited.
	for em := range m.shaper.classAlloc {
		if _, active := limits[em]; !active {
			delete(m.shaper.classAlloc, em)
		}
	}

	// Build deterministic state hash to skip tc commands when nothing changed.
	var hashParts []string
	hashParts = append(hashParts, "iface="+iface)
	for _, p := range ports {
		hashParts = append(hashParts, "port="+strconv.Itoa(p))
	}
	ipsSorted := make([]string, 0, len(ipBest))
	for ip := range ipBest {
		ipsSorted = append(ipsSorted, ip)
	}
	sort.Strings(ipsSorted)
	for _, ip := range ipsSorted {
		a := ipBest[ip]
		hashParts = append(hashParts, fmt.Sprintf("%s->1:%d=%d", ip, a.classID, a.mbps))
	}
	sum := sha256.Sum256([]byte(strings.Join(hashParts, "\n")))
	stateHash := hex.EncodeToString(sum[:])

	if stateHash == m.shaper.lastHash && m.shaper.rootReady {
		m.setSpeedStatus(speedEngineStatus{
			Enabled:         true,
			Interface:       iface,
			LimitedClients:  len(limits),
			ActiveShapedIPs: len(ipBest),
			LastSync:        time.Now().Format("15:04:05"),
		})
		return
	}

	// Only touch kernel HTB root once we either have shaped IPs OR already installed root.
	if len(ipBest) == 0 && !m.shaper.rootReady {
		m.shaper.lastHash = stateHash
		m.setSpeedStatus(speedEngineStatus{
			Enabled:         true,
			Interface:       iface,
			LimitedClients:  len(limits),
			ActiveShapedIPs: 0,
			LastSync:        time.Now().Format("15:04:05"),
		})
		return
	}

	if err := m.shaper.ensureHTBRoot(ctx, iface); err != nil {
		m.setSpeedStatus(speedEngineStatus{
			Enabled:         false,
			Interface:       iface,
			LimitedClients:  len(limits),
			ActiveShapedIPs: len(ipBest),
			LastSync:        time.Now().Format("15:04:05"),
			LastError:       err.Error(),
		})
		return
	}

	// 1. Incrementally create/update needed per-account HTB classes (never delete root!).
	neededClasses := map[int]int{} // classID -> mbps
	for _, a := range ipBest {
		neededClasses[a.classID] = a.mbps
	}
	for cid, mbps := range neededClasses {
		if prev, ok := m.shaper.appliedRates[cid]; ok && prev == mbps {
			continue
		}
		classStr := fmt.Sprintf("1:%d", cid)
		rateFloor := "1mbit"
		if mbps < 1 {
			rateFloor = "512kbit"
		}
		ceilStr := fmt.Sprintf("%dmbit", mbps)
		if _, err := runCmdCtx(ctx, "tc", "class", "replace", "dev", iface, "parent", htbParentClass, "classid", classStr, "htb", "rate", rateFloor, "ceil", ceilStr); err != nil {
			m.setSpeedStatus(speedEngineStatus{
				Enabled:         false,
				Interface:       iface,
				LimitedClients:  len(limits),
				ActiveShapedIPs: len(ipBest),
				LastSync:        time.Now().Format("15:04:05"),
				LastError:       err.Error(),
			})
			return
		}
		_, _ = runCmdCtx(ctx, "tc", "qdisc", "replace", "dev", iface, "parent", classStr, "handle", fmt.Sprintf("%d:", cid), "fq_codel")
		m.shaper.appliedRates[cid] = mbps
	}

	// 2. Refresh tc flower filters (owned preferences 10 & 11 only — never touches root qdisc or other filters).
	_, _ = runCmdCtx(ctx, "tc", "filter", "del", "dev", iface, "parent", htbRootHandle, "pref", flowerPrefV4)
	_, _ = runCmdCtx(ctx, "tc", "filter", "del", "dev", iface, "parent", htbRootHandle, "pref", flowerPrefV6)

	for _, ipStr := range ipsSorted {
		a := ipBest[ipStr]
		parsedIP := net.ParseIP(ipStr)
		if parsedIP == nil {
			continue
		}
		isV4 := parsedIP.To4() != nil
		protoName := "ip"
		pref := flowerPrefV4
		if !isV4 {
			protoName = "ipv6"
			pref = flowerPrefV6
		}
		flowID := fmt.Sprintf("1:%d", a.classID)
		for _, port := range ports {
			portStr := strconv.Itoa(port)
			if _, err := runCmdCtx(ctx, "tc", "filter", "add", "dev", iface, "parent", htbRootHandle, "protocol", protoName, "pref", pref, "flower", "dst_ip", ipStr, "ip_proto", "tcp", "src_port", portStr, "flowid", flowID); err != nil {
				m.setSpeedStatus(speedEngineStatus{
					Enabled:         false,
					Interface:       iface,
					LimitedClients:  len(limits),
					ActiveShapedIPs: len(ipBest),
					LastSync:        time.Now().Format("15:04:05"),
					LastError:       err.Error(),
				})
				return
			}
			_, _ = runCmdCtx(ctx, "tc", "filter", "add", "dev", iface, "parent", htbRootHandle, "protocol", protoName, "pref", pref, "flower", "dst_ip", ipStr, "ip_proto", "udp", "src_port", portStr, "flowid", flowID)
		}
	}

	// 3. Remove obsolete leaf classes AFTER their filters have been detached.
	for cid := range m.shaper.appliedRates {
		if _, keep := neededClasses[cid]; !keep {
			classStr := fmt.Sprintf("1:%d", cid)
			_, _ = runCmdCtx(ctx, "tc", "qdisc", "del", "dev", iface, "parent", classStr)
			_, _ = runCmdCtx(ctx, "tc", "class", "del", "dev", iface, "classid", classStr)
			delete(m.shaper.appliedRates, cid)
		}
	}

	m.shaper.lastHash = stateHash
	m.setSpeedStatus(speedEngineStatus{
		Enabled:         true,
		Interface:       iface,
		LimitedClients:  len(limits),
		ActiveShapedIPs: len(ipBest),
		LastSync:        time.Now().Format("15:04:05"),
	})
}
