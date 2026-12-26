package backend

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/pkg/sftp"
)

// ==================== Transfer Queue (Async Background Worker) ====================

type TransferJob struct {
	ID         string    `json:"id"`
	UserID     int64     `json:"user_id"`
	DeviceID   int64     `json:"device_id"`
	Direction  string    `json:"direction"` // upload | download
	LocalPath  string    `json:"local_path"`
	RemotePath string    `json:"remote_path"`
	FileName   string    `json:"file_name"`
	TotalBytes int64     `json:"total_bytes"`
	DoneBytes  int64     `json:"done_bytes"`
	SpeedBps   float64   `json:"speed_bps"`
	Status     string    `json:"status"` // queued | running | done | failed | canceled
	Error      string    `json:"error"`
	CreatedAt  time.Time `json:"created_at"`
	UpdatedAt  time.Time `json:"updated_at"`
	cancelCh   chan struct{}
	cancelOnce sync.Once
	abortFn    func()
}

type transferQueue struct {
	mu   sync.Mutex
	jobs []*TransferJob
	byID map[string]*TransferJob
}

func newTransferQueue() *transferQueue {
	return &transferQueue{byID: make(map[string]*TransferJob)}
}

func (q *transferQueue) add(j *TransferJob) {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.jobs = append([]*TransferJob{j}, q.jobs...)
	if len(q.jobs) > 80 {
		for _, evicted := range q.jobs[80:] {
			delete(q.byID, evicted.ID)
		}
		q.jobs = q.jobs[:80]
	}
	q.byID[j.ID] = j
}

func (q *transferQueue) list(userID int64) []TransferJob {
	q.mu.Lock()
	defer q.mu.Unlock()
	out := make([]TransferJob, 0, len(q.jobs))
	for _, j := range q.jobs {
		if j.UserID != userID {
			continue
		}
		out = append(out, TransferJob{
			ID:         j.ID,
			UserID:     j.UserID,
			DeviceID:   j.DeviceID,
			Direction:  j.Direction,
			LocalPath:  j.LocalPath,
			RemotePath: j.RemotePath,
			FileName:   j.FileName,
			TotalBytes: j.TotalBytes,
			DoneBytes:  j.DoneBytes,
			SpeedBps:   j.SpeedBps,
			Status:     j.Status,
			Error:      j.Error,
			CreatedAt:  j.CreatedAt,
			UpdatedAt:  j.UpdatedAt,
		})
	}
	return out
}

func (q *transferQueue) update(j *TransferJob, fn func(*TransferJob)) {
	q.mu.Lock()
	fn(j)
	j.UpdatedAt = time.Now().UTC()
	q.mu.Unlock()
}

func (q *transferQueue) isCanceled(j *TransferJob) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return j.Status == "canceled"
}

func (q *transferQueue) cancel(userID int64, id string) bool {
	q.mu.Lock()
	j := q.byID[id]
	if j == nil || j.UserID != userID {
		q.mu.Unlock()
		return false
	}
	var abortFn func()
	if j.Status == "queued" || j.Status == "running" {
		j.Status = "canceled"
		j.UpdatedAt = time.Now().UTC()
		j.cancelOnce.Do(func() { close(j.cancelCh) })
		abortFn = j.abortFn
	}
	q.mu.Unlock()
	if abortFn != nil {
		abortFn()
	}
	return true
}

func (h *handler) openSFTP(dev *Device) (*sftp.Client, func(), error) {
	sshClient, cleanupSSH, err := h.dialSSHAdvanced(dev)
	if err != nil {
		return nil, nil, err
	}
	sc, err := sftp.NewClient(sshClient)
	if err != nil {
		cleanupSSH()
		return nil, nil, fmt.Errorf("SFTP 初始化失败: %w", err)
	}
	return sc, func() {
		_ = sc.Close()
		cleanupSSH()
	}, nil
}

// ==================== Native SFTP Operations ====================

type SFTPFileItem struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	IsDir   bool   `json:"is_dir"`
	Size    int64  `json:"size"`
	Mode    string `json:"mode"`
	PermOct string `json:"perm_oct"` // e.g. "0755"
	ModTime string `json:"mod_time"`
}

func (h *handler) listSFTPFiles(c *gin.Context) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid id"})
		return
	}
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	dir := cleanRemotePath(c.DefaultQuery("path", "/root"))
	showHidden := c.Query("hidden") == "1"

	sc, cleanup, err := h.openSFTP(dev)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	defer cleanup()

	infos, err := sc.ReadDir(dir)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": "读取目录失败: " + err.Error()})
		return
	}

	items := make([]SFTPFileItem, 0, len(infos))
	for _, info := range infos {
		if !showHidden && strings.HasPrefix(info.Name(), ".") {
			continue
		}
		items = append(items, SFTPFileItem{
			Name:    info.Name(),
			Path:    path.Join(dir, info.Name()),
			IsDir:   info.IsDir(),
			Size:    info.Size(),
			Mode:    info.Mode().String(),
			PermOct: fmt.Sprintf("%04o", info.Mode().Perm()),
			ModTime: info.ModTime().Format("2006-01-02 15:04"),
		})
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].IsDir != items[j].IsDir {
			return items[i].IsDir
		}
		return strings.ToLower(items[i].Name) < strings.ToLower(items[j].Name)
	})

	c.JSON(http.StatusOK, gin.H{"path": dir, "items": items})
}

func (h *handler) readSFTPFile(c *gin.Context) {
	id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	target := cleanRemotePath(c.Query("path"))
	sc, cleanup, err := h.openSFTP(dev)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	defer cleanup()

	st, err := sc.Stat(target)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": "读取文件信息失败: " + err.Error()})
		return
	}
	if st.IsDir() {
		c.JSON(http.StatusBadRequest, gin.H{"error": "不能用文本编辑器打开目录"})
		return
	}
	const maxEditableBytes int64 = 1 << 20 // 1 MB
	if st.Size() > maxEditableBytes {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": fmt.Sprintf("文件过大（%.2f MB），在线编辑器仅支持 1 MB 以下文本文件以避免截断损坏", float64(st.Size())/(1024*1024))})
		return
	}

	f, err := sc.Open(target)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": "打开文件失败: " + err.Error()})
		return
	}
	defer f.Close()

	data, err := io.ReadAll(io.LimitReader(f, maxEditableBytes+1))
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	if int64(len(data)) > maxEditableBytes {
		c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "文件超过 1 MB 在线编辑上限"})
		return
	}
	// Reject binary files (containing NUL bytes in first 8 KB) to prevent silent corruption
	sampleLen := len(data)
	if sampleLen > 8192 {
		sampleLen = 8192
	}
	for i := 0; i < sampleLen; i++ {
		if data[i] == 0 {
			c.JSON(http.StatusBadRequest, gin.H{"error": "检测到二进制文件，请使用下载功能而非在线文本编辑"})
			return
		}
	}
	c.JSON(http.StatusOK, gin.H{"path": target, "content": string(data)})
}

func (h *handler) writeSFTPFile(c *gin.Context) {
	id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	var req struct {
		Path    string `json:"path" binding:"required"`
		Content string `json:"content"`
		Backup  bool   `json:"backup"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	target := cleanRemotePath(req.Path)
	sc, cleanup, err := h.openSFTP(dev)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	defer cleanup()

	if req.Backup {
		if old, err := sc.Open(target); err == nil {
			if bak, err := sc.Create(target + ".bak"); err == nil {
				_, _ = io.Copy(bak, old)
				_ = bak.Close()
			}
			_ = old.Close()
		}
	}

	f, err := sc.Create(target)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": "写入失败: " + err.Error()})
		return
	}
	defer f.Close()
	if _, err := f.Write([]byte(req.Content)); err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) renameSFTPFile(c *gin.Context) {
	id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	var req struct {
		OldPath string `json:"old_path" binding:"required"`
		NewPath string `json:"new_path" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	sc, cleanup, err := h.openSFTP(dev)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	defer cleanup()

	if err := sc.Rename(cleanRemotePath(req.OldPath), cleanRemotePath(req.NewPath)); err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) chmodSFTPFile(c *gin.Context) {
	id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	var req struct {
		Path      string `json:"path" binding:"required"`
		ModeOctal string `json:"mode_octal" binding:"required"` // e.g. "0755" or "755"
		Recursive bool   `json:"recursive"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	parsed, err := strconv.ParseUint(strings.TrimSpace(req.ModeOctal), 8, 32)
	if err != nil || parsed > 0o7777 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "无效的八进制权限值"})
		return
	}
	target := cleanRemotePath(req.Path)
	if req.Recursive {
		if _, err := h.runSSHCommandAdv(dev, fmt.Sprintf("chmod -R %04o %s", parsed, shellQuote(target)), 15*time.Second); err != nil {
			c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
			return
		}
		c.JSON(http.StatusOK, gin.H{"ok": true})
		return
	}

	sc, cleanup, err := h.openSFTP(dev)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	defer cleanup()

	if err := sc.Chmod(target, os.FileMode(parsed)); err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *handler) downloadSFTPFile(c *gin.Context) {
	id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	target := cleanRemotePath(c.Query("path"))
	sc, cleanup, err := h.openSFTP(dev)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	defer cleanup()

	f, err := sc.Open(target)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	defer f.Close()

	c.Header("Content-Disposition", fmt.Sprintf("attachment; filename=%q", path.Base(target)))
	c.Header("Content-Type", "application/octet-stream")
	_, _ = io.Copy(c.Writer, f)
}

func (h *handler) uploadSFTPFile(c *gin.Context) {
	id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	dir := cleanRemotePath(c.DefaultQuery("dir", "/root"))
	file, header, err := c.Request.FormFile("file")
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "missing file"})
		return
	}
	defer file.Close()

	sc, cleanup, err := h.openSFTP(dev)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	defer cleanup()

	target := path.Join(dir, path.Base(header.Filename))
	dst, err := sc.Create(target)
	if err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	defer dst.Close()

	if _, err := io.Copy(dst, file); err != nil {
		c.JSON(http.StatusBadGateway, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true, "path": target})
}

// ==================== Local Filesystem API (For Dual-Pane SFTP) ====================

func (h *handler) listLocalFiles(c *gin.Context) {
	dir := strings.TrimSpace(c.Query("path"))
	if dir == "" {
		if home, err := os.UserHomeDir(); err == nil {
			dir = home
		} else if runtime.GOOS == "windows" {
			dir = "C:\\"
		} else {
			dir = "/"
		}
	}
	dir = filepath.Clean(dir)
	entries, err := os.ReadDir(dir)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "无法读取本机目录: " + err.Error()})
		return
	}

	items := make([]SFTPFileItem, 0, len(entries))
	for _, e := range entries {
		info, err := e.Info()
		if err != nil {
			continue
		}
		items = append(items, SFTPFileItem{
			Name:    e.Name(),
			Path:    filepath.Join(dir, e.Name()),
			IsDir:   e.IsDir(),
			Size:    info.Size(),
			Mode:    info.Mode().String(),
			PermOct: fmt.Sprintf("%04o", info.Mode().Perm()),
			ModTime: info.ModTime().Format("2006-01-02 15:04"),
		})
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].IsDir != items[j].IsDir {
			return items[i].IsDir
		}
		return strings.ToLower(items[i].Name) < strings.ToLower(items[j].Name)
	})

	// List Windows drives if applicable
	drives := []string{}
	if runtime.GOOS == "windows" {
		for ch := 'C'; ch <= 'Z'; ch++ {
			root := fmt.Sprintf("%c:\\", ch)
			if _, err := os.Stat(root); err == nil {
				drives = append(drives, root)
			}
		}
	} else {
		drives = []string{"/"}
	}

	c.JSON(http.StatusOK, gin.H{"path": dir, "drives": drives, "items": items})
}

// ==================== Background Dual-Pane Async Transfer ====================

func (h *handler) enqueueTransfer(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	// Dual-pane local<->remote transfer reads/writes host filesystem paths directly -> Admin only
	if claims.Role != "admin" {
		c.JSON(http.StatusForbidden, gin.H{"error": "仅管理员可执行宿主机本地文件传输，普通用户请使用浏览器上传/下载"})
		return
	}
	id, _ := strconv.ParseInt(c.Param("id"), 10, 64)
	dev, ok := h.getOwnedDevice(c, id)
	if !ok {
		return
	}
	var req struct {
		Direction  string `json:"direction" binding:"required"` // upload (local->remote) | download (remote->local)
		LocalPath  string `json:"local_path" binding:"required"`
		RemotePath string `json:"remote_path" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	req.Direction = strings.ToLower(strings.TrimSpace(req.Direction))
	if req.Direction != "upload" && req.Direction != "download" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "direction 必须为 upload 或 download"})
		return
	}

	buf := make([]byte, 6)
	_, _ = rand.Read(buf)
	job := &TransferJob{
		ID:         hex.EncodeToString(buf),
		UserID:     claims.UserID,
		DeviceID:   dev.ID,
		Direction:  req.Direction,
		LocalPath:  filepath.Clean(req.LocalPath),
		RemotePath: cleanRemotePath(req.RemotePath),
		FileName:   filepath.Base(req.LocalPath),
		Status:     "queued",
		CreatedAt:  time.Now().UTC(),
		UpdatedAt:  time.Now().UTC(),
		cancelCh:   make(chan struct{}),
	}
	if req.Direction == "download" {
		job.FileName = path.Base(job.RemotePath)
	}
	h.transfers.add(job)

	go h.runTransferJob(dev, job)
	c.JSON(http.StatusAccepted, job)
}

func (h *handler) runTransferJob(dev *Device, job *TransferJob) {
	if h.transfers.isCanceled(job) {
		return
	}
	h.transfers.update(job, func(j *TransferJob) {
		if j.Status != "canceled" {
			j.Status = "running"
		}
	})

	failJob := func(errMsg string) {
		h.transfers.update(job, func(j *TransferJob) {
			if j.Status != "canceled" {
				j.Status = "failed"
				j.Error = errMsg
			}
		})
	}

	sc, cleanup, err := h.openSFTP(dev)
	if err != nil {
		failJob(err.Error())
		return
	}
	var cleanupOnce sync.Once
	safeCleanup := func() { cleanupOnce.Do(cleanup) }
	defer safeCleanup()

	h.transfers.update(job, func(j *TransferJob) {
		j.abortFn = safeCleanup
	})
	if h.transfers.isCanceled(job) {
		return
	}

	var src io.Reader
	var dst io.WriteCloser

	if job.Direction == "upload" {
		st, err := os.Stat(job.LocalPath)
		if err != nil {
			failJob(err.Error())
			return
		}
		if st.IsDir() {
			failJob("暂不支持直接传输目录")
			return
		}
		lf, err := os.Open(job.LocalPath)
		if err != nil {
			failJob(err.Error())
			return
		}
		defer lf.Close()
		h.transfers.update(job, func(j *TransferJob) { j.TotalBytes = st.Size() })
		rf, err := sc.Create(job.RemotePath)
		if err != nil {
			failJob(err.Error())
			return
		}
		src, dst = lf, rf
	} else {
		st, err := sc.Stat(job.RemotePath)
		if err != nil {
			failJob(err.Error())
			return
		}
		if st.IsDir() {
			failJob("暂不支持直接传输目录")
			return
		}
		rf, err := sc.Open(job.RemotePath)
		if err != nil {
			failJob(err.Error())
			return
		}
		defer rf.Close()
		h.transfers.update(job, func(j *TransferJob) { j.TotalBytes = st.Size() })
		_ = os.MkdirAll(filepath.Dir(job.LocalPath), 0o755)
		lf, err := os.Create(job.LocalPath)
		if err != nil {
			failJob(err.Error())
			return
		}
		src, dst = rf, lf
	}
	defer dst.Close()

	chunk := make([]byte, 64*1024)
	start := time.Now()
	var doneBytes int64
	for {
		select {
		case <-job.cancelCh:
			h.transfers.update(job, func(j *TransferJob) { j.Status = "canceled" })
			return
		default:
		}
		n, rErr := src.Read(chunk)
		if n > 0 {
			if _, wErr := dst.Write(chunk[:n]); wErr != nil {
				failJob(wErr.Error())
				return
			}
			doneBytes += int64(n)
			dt := time.Since(start).Seconds()
			speed := 0.0
			if dt > 0.05 {
				speed = float64(doneBytes) / dt
			}
			h.transfers.update(job, func(j *TransferJob) {
				j.DoneBytes = doneBytes
				j.SpeedBps = speed
			})
		}
		if rErr == io.EOF {
			break
		}
		if rErr != nil {
			failJob(rErr.Error())
			return
		}
	}

	h.transfers.update(job, func(j *TransferJob) {
		if j.Status != "canceled" {
			j.Status = "done"
		}
	})
}

func (h *handler) listTransfers(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	c.JSON(http.StatusOK, gin.H{"items": h.transfers.list(claims.UserID)})
}

func (h *handler) cancelTransfer(c *gin.Context) {
	claims, ok := h.mustCurrentUser(c)
	if !ok {
		return
	}
	if !h.transfers.cancel(claims.UserID, c.Param("jid")) {
		c.JSON(http.StatusNotFound, gin.H{"error": "transfer not found"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}
