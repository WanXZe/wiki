//go:build ignore

// 私有模块独立仓库同步工具（push / pull）
//
// 仅同步 modules/* 下 module.json 中声明 "visibility": "private" 的模块目录，
// 保持仓库内路径结构为 modules/<folder>/...，方便在新机器一键拉取并与主站无缝合并。
//
// 用法：
//   推送本地全部 private 模块到私有仓库：
//     go run ./scripts/sync_private_modules.go -repo <PRIVATE_REPO_URL> -mode push
//   从私有仓库拉取 private 模块到本地并自动同步注册表：
//     go run ./scripts/sync_private_modules.go -repo <PRIVATE_REPO_URL> -mode pull
//
// 也支持通过环境变量 PRIVATE_MODULES_REPO 指定仓库地址。
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
)

type minimalManifest struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Path        string `json:"path"`
	Visibility  string `json:"visibility"`
}

type privMod struct {
	Folder      string
	ID          string
	Name        string
	Description string
	Path        string
}

func resolveRoot() string {
	if _, file, _, ok := runtime.Caller(0); ok {
		return filepath.Dir(filepath.Dir(file))
	}
	wd, _ := os.Getwd()
	return wd
}

func discoverPrivateModules(modulesDir string) []privMod {
	entries, err := os.ReadDir(modulesDir)
	if err != nil {
		return nil
	}
	var out []privMod
	for _, e := range entries {
		if !e.IsDir() || strings.HasPrefix(e.Name(), "_") || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		manifestPath := filepath.Join(modulesDir, e.Name(), "module.json")
		raw, err := os.ReadFile(manifestPath)
		if err != nil {
			continue
		}
		raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
		var m minimalManifest
		if err := json.Unmarshal(raw, &m); err != nil {
			fmt.Fprintf(os.Stderr, "invalid JSON in %s: %v\n", manifestPath, err)
			os.Exit(1)
		}
		if strings.EqualFold(strings.TrimSpace(m.Visibility), "private") {
			id := m.ID
			if id == "" {
				id = e.Name()
			}
			name := m.Name
			if name == "" {
				name = e.Name()
			}
			p := m.Path
			if p == "" {
				p = "/" + e.Name()
			}
			out = append(out, privMod{
				Folder:      e.Name(),
				ID:          id,
				Name:        name,
				Description: m.Description,
				Path:        p,
			})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Folder < out[j].Folder })
	return out
}

func shouldSkipFile(name string) bool {
	lower := strings.ToLower(name)
	if lower == ".ds_store" || lower == "thumbs.db" || lower == "node_modules" || lower == ".next" || lower == ".git" ||
		lower == ".env" || strings.HasPrefix(lower, ".env.") || lower == ".vault_key" || lower == ".jwt_secret" {
		return true
	}
	for _, suffix := range []string{".db", ".db-wal", ".db-shm", ".exe", ".key", ".pem"} {
		if strings.HasSuffix(lower, suffix) {
			return true
		}
	}
	return false
}

func copyDir(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		if rel == "." {
			return os.MkdirAll(dst, 0o755)
		}
		if shouldSkipFile(info.Name()) {
			if info.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return err
		}
		in, err := os.Open(path)
		if err != nil {
			return err
		}
		defer in.Close()
		out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, info.Mode())
		if err != nil {
			return err
		}
		defer out.Close()
		_, err = io.Copy(out, in)
		return err
	})
}

func runGit(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	var buf bytes.Buffer
	cmd.Stdout = &buf
	cmd.Stderr = &buf
	err := cmd.Run()
	return buf.String(), err
}

func gitConfigValue(root, key string) string {
	out, err := runGit(root, "config", "--get", key)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

func pushPrivateModules(root, repo, branch, message string) error {
	mods := discoverPrivateModules(filepath.Join(root, "modules"))
	if len(mods) == 0 {
		return fmt.Errorf("未发现任何 visibility=private 的模块")
	}

	tmpDir, err := os.MkdirTemp("", "devhub-privmod-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmpDir)

	// Check remote branch state via ls-remote before deciding clone vs fresh init
	lsOut, lsErr := runGit(tmpDir, "ls-remote", "--heads", repo, branch)
	if lsErr != nil {
		return fmt.Errorf("无法访问私有模块仓库 %s: %v (%s)", repo, lsErr, strings.TrimSpace(lsOut))
	}
	if strings.TrimSpace(lsOut) != "" {
		if out, err := runGit(tmpDir, "clone", "--branch", branch, "--single-branch", repo, "."); err != nil {
			return fmt.Errorf("git clone failed: %v (%s)", err, strings.TrimSpace(out))
		}
	} else {
		if _, err := runGit(tmpDir, "init", "-b", branch); err != nil {
			return fmt.Errorf("git init failed: %w", err)
		}
		if _, err := runGit(tmpDir, "remote", "add", "origin", repo); err != nil {
			return fmt.Errorf("git remote add failed: %w", err)
		}
	}

	if name := gitConfigValue(root, "user.name"); name != "" {
		_, _ = runGit(tmpDir, "config", "user.name", name)
	}
	if email := gitConfigValue(root, "user.email"); email != "" {
		_, _ = runGit(tmpDir, "config", "user.email", email)
	}

	// Replace modules/ cleanly with current local private modules
	dstModules := filepath.Join(tmpDir, "modules")
	_ = os.RemoveAll(dstModules)
	if err := os.MkdirAll(dstModules, 0o755); err != nil {
		return err
	}

	var readme strings.Builder
	readme.WriteString("# DevHub Private Modules\n\n")
	readme.WriteString("本仓库仅存放主站 `visibility: \"private\"` 私有模块（不提交至公开主仓库，站点运行期仅管理员可访问）。\n\n")
	readme.WriteString("| 模块目录 | 名称 | 入口路由 | 说明 |\n|---|---|---|---|\n")

	names := make([]string, 0, len(mods))
	for _, m := range mods {
		src := filepath.Join(root, "modules", m.Folder)
		dst := filepath.Join(dstModules, m.Folder)
		if err := copyDir(src, dst); err != nil {
			return fmt.Errorf("copy module %s: %w", m.Folder, err)
		}
		names = append(names, m.Folder)
		readme.WriteString(fmt.Sprintf("| `%s` | %s | `%s` | %s |\n", m.Folder, m.Name, m.Path, m.Description))
	}
	readme.WriteString("\n## 拉取到本地主站\n\n```bash\ngo run ./scripts/sync_private_modules.go -repo <本仓库地址> -mode pull\n```\n")
	if err := os.WriteFile(filepath.Join(tmpDir, "README.md"), []byte(readme.String()), 0o644); err != nil {
		return err
	}

	if out, err := runGit(tmpDir, "add", "-A"); err != nil {
		return fmt.Errorf("git add failed: %v (%s)", err, out)
	}
	statusOut, _ := runGit(tmpDir, "status", "--porcelain")
	if strings.TrimSpace(statusOut) == "" {
		fmt.Printf("[sync-private] 私有仓库已是最新（%s）\n", strings.Join(names, ", "))
		return nil
	}

	if message == "" {
		message = fmt.Sprintf("chore: sync private module(s): %s", strings.Join(names, ", "))
	}
	if out, err := runGit(tmpDir, "commit", "-m", message); err != nil {
		return fmt.Errorf("git commit failed: %v (%s)", err, out)
	}
	if out, err := runGit(tmpDir, "push", "-u", "origin", branch); err != nil {
		return fmt.Errorf("git push failed: %v (%s)", err, out)
	}
	fmt.Printf("[sync-private] 已推送私有模块 [%s] -> %s (%s)\n", strings.Join(names, ", "), repo, branch)
	return nil
}

func pullPrivateModules(root, repo, branch string) error {
	tmpDir, err := os.MkdirTemp("", "devhub-privmod-pull-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmpDir)

	if out, err := runGit(tmpDir, "clone", "--depth", "1", "--branch", branch, repo, "."); err != nil {
		return fmt.Errorf("git clone failed: %v (%s)", err, out)
	}

	srcModules := filepath.Join(tmpDir, "modules")
	entries, err := os.ReadDir(srcModules)
	if err != nil {
		return fmt.Errorf("私有仓库中未找到 modules/ 目录: %w", err)
	}

	var pulled []string
	for _, e := range entries {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") || strings.HasPrefix(e.Name(), "_") {
			continue
		}
		srcDir := filepath.Join(srcModules, e.Name())
		// Validate pulled module explicitly declares visibility="private" before touching local modules/
		rawManifest, err := os.ReadFile(filepath.Join(srcDir, "module.json"))
		if err != nil {
			return fmt.Errorf("拒绝拉取 %s：缺少 module.json", e.Name())
		}
		rawManifest = bytes.TrimPrefix(rawManifest, []byte{0xEF, 0xBB, 0xBF})
		var m minimalManifest
		if err := json.Unmarshal(rawManifest, &m); err != nil || !strings.EqualFold(strings.TrimSpace(m.Visibility), "private") {
			return fmt.Errorf("拒绝覆盖 %s：远端 module.json 未声明 visibility=\"private\"", e.Name())
		}
		dst := filepath.Join(root, "modules", e.Name())
		if existingRaw, err := os.ReadFile(filepath.Join(dst, "module.json")); err == nil {
			existingRaw = bytes.TrimPrefix(existingRaw, []byte{0xEF, 0xBB, 0xBF})
			var existingM minimalManifest
			if json.Unmarshal(existingRaw, &existingM) == nil && !strings.EqualFold(strings.TrimSpace(existingM.Visibility), "private") {
				return fmt.Errorf("拒绝覆盖本地非私有模块 modules/%s (visibility=%q)", e.Name(), existingM.Visibility)
			}
		}
		_ = os.RemoveAll(dst)
		if err := copyDir(srcDir, dst); err != nil {
			return fmt.Errorf("restore module %s: %w", e.Name(), err)
		}
		pulled = append(pulled, e.Name())
	}
	fmt.Printf("[sync-private] 已拉取私有模块 [%s] 到本地 modules/\n", strings.Join(pulled, ", "))

	syncCmd := exec.Command("go", "run", "./scripts/sync_modules.go")
	syncCmd.Dir = root
	syncCmd.Stdout = os.Stdout
	syncCmd.Stderr = os.Stderr
	return syncCmd.Run()
}

func main() {
	repo := flag.String("repo", strings.TrimSpace(os.Getenv("PRIVATE_MODULES_REPO")), "私有模块 Git 仓库地址")
	mode := flag.String("mode", "push", "同步方向：push 或 pull")
	branch := flag.String("branch", "main", "目标分支")
	message := flag.String("m", "", "提交说明（仅 push 模式生效）")
	flag.Parse()

	if strings.TrimSpace(*repo) == "" {
		fmt.Fprintln(os.Stderr, "请通过 -repo 或环境变量 PRIVATE_MODULES_REPO 指定私有模块仓库地址")
		os.Exit(1)
	}

	root := resolveRoot()
	var err error
	switch strings.ToLower(strings.TrimSpace(*mode)) {
	case "push":
		err = pushPrivateModules(root, *repo, *branch, *message)
	case "pull":
		err = pullPrivateModules(root, *repo, *branch)
	default:
		err = fmt.Errorf("不支持的 mode: %q（仅支持 push 或 pull）", *mode)
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "[sync-private] error: %v\n", err)
		os.Exit(1)
	}
}
