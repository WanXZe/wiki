//go:build ignore

// 自动扫描根目录 modules/*，生成：
// 1. backend/internal/registry/generated_modules.go   (Go 后端自动挂载各模块 backend/*.go，并强制注入模块可见性路由隔离)
// 2. frontend/src/generated/modules.ts                (左侧树形导航：一级严格对应 modules/<folder>，子项归属该模块)
// 3. frontend/src/generated/module-routes.tsx         (动态路由与页面组件映射)
// 4. 自动维护 .gitignore 中的私有模块忽略区块，并安装本地 Git pre-commit 防误提交钩子
//
// 模块可见性三态（module.json -> "visibility"）：
//   - "public"   : 上传 GitHub，网站仅注册/登录用户可访问（未登录跳登录页，后端拦截未登录请求）
//   - "personal" : 上传 GitHub，网站仅管理员 (role == "admin") 可访问
//   - "private"  : 不上传 GitHub（自动写入 .gitignore + pre-commit 拦截），网站仅管理员 (role == "admin") 可访问
//
// 运行方式（在项目根目录或 frontend/ 目录下均可）：
//
//	go run ./scripts/sync_modules.go
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
)

const (
	VisibilityPublic   = "public"
	VisibilityPersonal = "personal"
	VisibilityPrivate  = "private"

	gitignoreBeginMarker = "# BEGIN MANAGED PRIVATE MODULES (auto-maintained by scripts/sync_modules.go)"
	gitignoreEndMarker   = "# END MANAGED PRIVATE MODULES"
	preCommitMarker      = "# managed by devhub scripts/sync_modules.go"
)

type rawChild struct {
	Label          string `json:"label"`
	Path           string `json:"path"`
	Icon           string `json:"icon"`
	RequireAuth    *bool  `json:"requireAuth"`
	RequiresRemote bool   `json:"requiresRemote"`
}

type rawRoute struct {
	Path        string `json:"path"`
	Component   string `json:"component"`
	RequireAuth bool   `json:"requireAuth"`
	RequireRole string `json:"requireRole"`
}

type rawManifest struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	Title       string     `json:"title"`
	Description string     `json:"description"`
	Icon        string     `json:"icon"`
	Path        string     `json:"path"`
	Order       *int       `json:"order"`
	Enabled     *bool      `json:"enabled"`
	Visibility  string     `json:"visibility"`
	RequireAuth bool       `json:"requireAuth"`
	RequireRole string     `json:"requireRole"`
	Children    []rawChild `json:"children"`
	Routes      []rawRoute `json:"routes"`
}

type SubNavItem struct {
	Label          string `json:"label"`
	Path           string `json:"path"`
	Icon           string `json:"icon"`
	RequireAuth    bool   `json:"requireAuth"`
	RequiresRemote bool   `json:"requiresRemote"`
}

type RouteDef struct {
	ModuleID    string
	Visibility  string
	Path        string
	Component   string
	RequireAuth bool
	RequireRole string
}

type ModuleNode struct {
	ID          string       `json:"id"`
	Folder      string       `json:"folder"`
	Name        string       `json:"name"`
	Description string       `json:"description"`
	Icon        string       `json:"icon"`
	Path        string       `json:"path"`
	Order       int          `json:"order"`
	Visibility  string       `json:"visibility"`
	RequireAuth bool         `json:"requireAuth"`
	RequireRole string       `json:"requireRole,omitempty"`
	HasBackend  bool         `json:"hasBackend"`
	Children    []SubNavItem `json:"children"`
	Routes      []RouteDef   `json:"-"`
}

var (
	reNonIdent   = regexp.MustCompile(`[^a-zA-Z0-9]`)
	reLeadDigit  = regexp.MustCompile(`^(\d)`)
	reStripTsExt = regexp.MustCompile(`\.tsx?$`)
)

func toSafeIdent(s string) string {
	s = reNonIdent.ReplaceAllString(s, "_")
	return reLeadDigit.ReplaceAllString(s, "_$1")
}

func resolveRoot() string {
	if _, file, _, ok := runtime.Caller(0); ok {
		return filepath.Dir(filepath.Dir(file))
	}
	wd, _ := os.Getwd()
	if _, err := os.Stat(filepath.Join(wd, "modules")); err == nil {
		return wd
	}
	return filepath.Dir(wd)
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

func hasGoBackend(modDir string) bool {
	entries, err := os.ReadDir(filepath.Join(modDir, "backend"))
	if err != nil {
		return false
	}
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".go") && !strings.HasSuffix(e.Name(), "_test.go") {
			return true
		}
	}
	return false
}

func mustWriteFile(outPath, content string) {
	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "mkdir failed for %s: %v\n", outPath, err)
		os.Exit(1)
	}
	if err := os.WriteFile(outPath, []byte(content), 0o644); err != nil {
		fmt.Fprintf(os.Stderr, "write failed for %s: %v\n", outPath, err)
		os.Exit(1)
	}
}

func marshalPrettyJSON(v any) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(v); err != nil {
		fmt.Fprintf(os.Stderr, "json marshal failed: %v\n", err)
		os.Exit(1)
	}
	return strings.TrimRight(buf.String(), "\n")
}

func normalizeVisibility(raw rawManifest, manifestPath string) string {
	vis := strings.ToLower(strings.TrimSpace(raw.Visibility))
	isAdminRole := strings.EqualFold(strings.TrimSpace(raw.RequireRole), "admin")
	if vis == "" {
		if isAdminRole {
			return VisibilityPersonal
		}
		return VisibilityPublic
	}
	switch vis {
	case VisibilityPublic:
		// Guard against desync: requireRole="admin" with visibility="public" must enforce admin on backend too
		if isAdminRole {
			return VisibilityPersonal
		}
		return vis
	case VisibilityPersonal, VisibilityPrivate:
		return vis
	default:
		fmt.Fprintf(os.Stderr, "invalid visibility %q in %s (must be one of: public, personal, private)\n", raw.Visibility, manifestPath)
		os.Exit(1)
		return ""
	}
}

func discoverModules(modulesDir string) ([]ModuleNode, []string) {
	entries, err := os.ReadDir(modulesDir)
	if err != nil {
		return nil, nil
	}

	var modules []ModuleNode
	var privateFolders []string
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		folder := entry.Name()
		if strings.HasPrefix(folder, "_") || strings.HasPrefix(folder, ".") {
			continue
		}

		modDir := filepath.Join(modulesDir, folder)
		manifestPath := filepath.Join(modDir, "module.json")

		var raw rawManifest
		if b, err := os.ReadFile(manifestPath); err == nil {
			b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
			if err := json.Unmarshal(b, &raw); err != nil {
				fmt.Fprintf(os.Stderr, "invalid JSON in %s: %v\n", manifestPath, err)
				os.Exit(1)
			}
		}

		visibility := normalizeVisibility(raw, manifestPath)
		if visibility == VisibilityPrivate {
			privateFolders = append(privateFolders, folder)
		}

		if raw.Enabled != nil && !*raw.Enabled {
			continue
		}

		// 三态可见性映射到统一的访问控制策略：
		// - public   : 严格仅限注册/登录用户 (requireAuth=true)
		// - personal : 仅管理员 (requireAuth=true, requireRole="admin")
		// - private  : 仅管理员 (requireAuth=true, requireRole="admin") 且不上传 GitHub
		effectiveRequireAuth := true
		effectiveRequireRole := strings.TrimSpace(raw.RequireRole)
		if visibility == VisibilityPersonal || visibility == VisibilityPrivate {
			effectiveRequireRole = "admin"
		}

		// 设置默认参数
		id := raw.ID
		if id == "" {
			id = folder
		}
		name := raw.Name
		if name == "" {
			name = raw.Title
		}
		if name == "" {
			name = folder
		}
		icon := raw.Icon
		if icon == "" {
			icon = "Box"
		}
		order := 100
		if raw.Order != nil {
			order = *raw.Order
		}
		defaultPath := raw.Path
		if defaultPath == "" {
			defaultPath = "/" + folder
		}

		routes := make([]RouteDef, 0, len(raw.Routes))
		for _, r := range raw.Routes {
			role := strings.TrimSpace(r.RequireRole)
			if effectiveRequireRole != "" {
				role = effectiveRequireRole
			}
			routes = append(routes, RouteDef{
				ModuleID:    id,
				Visibility:  visibility,
				Path:        r.Path,
				Component:   strings.ReplaceAll(r.Component, "\\", "/"),
				RequireAuth: effectiveRequireAuth || r.RequireAuth || raw.RequireAuth,
				RequireRole: role,
			})
		}
		if len(routes) == 0 && fileExists(filepath.Join(modDir, "frontend", "page.tsx")) {
			routes = append(routes, RouteDef{
				ModuleID:    id,
				Visibility:  visibility,
				Path:        defaultPath,
				Component:   "frontend/page.tsx",
				RequireAuth: effectiveRequireAuth,
				RequireRole: effectiveRequireRole,
			})
		}

		entryPath := raw.Path
		if entryPath == "" {
			if len(routes) > 0 {
				entryPath = routes[0].Path
			} else {
				entryPath = "/" + folder
			}
		}

		children := make([]SubNavItem, 0, len(raw.Children))
		for _, ch := range raw.Children {
			lbl := ch.Label
			if lbl == "" {
				lbl = name
			}
			ic := ch.Icon
			if ic == "" {
				ic = icon
			}
			children = append(children, SubNavItem{
				Label:          lbl,
				Path:           ch.Path,
				Icon:           ic,
				RequireAuth:    effectiveRequireAuth,
				RequiresRemote: ch.RequiresRemote,
			})
		}

		modules = append(modules, ModuleNode{
			ID:          id,
			Folder:      folder,
			Name:        name,
			Description: raw.Description,
			Icon:        icon,
			Path:        entryPath,
			Order:       order,
			Visibility:  visibility,
			RequireAuth: effectiveRequireAuth,
			RequireRole: effectiveRequireRole,
			HasBackend:  hasGoBackend(modDir),
			Children:    children,
			Routes:      routes,
		})
	}

	sort.Strings(privateFolders)
	sort.Slice(modules, func(i, j int) bool {
		if modules[i].Order != modules[j].Order {
			return modules[i].Order < modules[j].Order
		}
		return modules[i].ID < modules[j].ID
	})
	return modules, privateFolders
}

func generateGoRegistry(outPath string, modules []ModuleNode) {
	var imports, calls []string
	for _, m := range modules {
		if !m.HasBackend {
			continue
		}
		alias := "mod_" + toSafeIdent(m.Folder)
		imports = append(imports, fmt.Sprintf("\t%s \"personal-hub/modules/%s/backend\"", alias, m.Folder))

		calls = append(calls, fmt.Sprintf(
			"\tif err := %s.Register(app.ForVisibility(%q)); err != nil {\n\t\treturn fmt.Errorf(\"module %%s: %%w\", %q, err)\n\t}",
			alias, m.Visibility, m.ID,
		))
	}

	var b strings.Builder
	b.WriteString("// Code generated by scripts/sync_modules.go; DO NOT EDIT.\n")
	b.WriteString("package registry\n\n")
	b.WriteString("import (\n")
	if len(calls) > 0 {
		b.WriteString("\t\"fmt\"\n\n")
	}
	b.WriteString("\t\"personal-hub/backend/pkg/core\"\n")
	if len(imports) > 0 {
		b.WriteString("\n")
		b.WriteString(strings.Join(imports, "\n"))
		b.WriteString("\n")
	}
	b.WriteString(")\n\n")
	b.WriteString("func RegisterAll(app *core.App) error {\n")
	if len(calls) > 0 {
		b.WriteString(strings.Join(calls, "\n"))
		b.WriteString("\n")
	} else {
		b.WriteString("\t_ = app\n")
	}
	b.WriteString("\treturn nil\n}\n")

	mustWriteFile(outPath, b.String())
}

func generateFrontendModules(outPath string, modules []ModuleNode) {
	if modules == nil {
		modules = []ModuleNode{}
	}
	content := fmt.Sprintf(`// Code generated by scripts/sync_modules.go; DO NOT EDIT.

export type ModuleVisibility = "public" | "personal" | "private";

export interface SubNavItem {
  label: string;
  path: string;
  icon: string;
  requireAuth: boolean;
  requiresRemote?: boolean;
}

export interface ModuleNode {
  id: string;
  folder: string;
  name: string;
  description: string;
  icon: string;
  path: string;
  order: number;
  visibility: ModuleVisibility;
  requireAuth: boolean;
  requireRole?: string;
  hasBackend: boolean;
  children: SubNavItem[];
}

export const MODULES: ModuleNode[] = %s;
`, marshalPrettyJSON(modules))

	mustWriteFile(outPath, content)
}

func generateFrontendRoutes(outPath string, modules []ModuleNode) {
	var imports, entries []string
	idx := 0
	for _, m := range modules {
		for _, r := range m.Routes {
			idx++
			compName := fmt.Sprintf("ModPage_%d_%s", idx, toSafeIdent(m.Folder))
			importPath := fmt.Sprintf("@modules/%s/%s", m.Folder, reStripTsExt.ReplaceAllString(r.Component, ""))
			imports = append(imports, fmt.Sprintf("import %s from %q;", compName, importPath))
			if r.RequireRole != "" {
				entries = append(entries, fmt.Sprintf(
					"  { moduleId: %q, visibility: %q, pattern: %q, requireAuth: %t, requireRole: %q, Component: %s },",
					m.ID, r.Visibility, r.Path, r.RequireAuth, r.RequireRole, compName,
				))
			} else {
				entries = append(entries, fmt.Sprintf(
					"  { moduleId: %q, visibility: %q, pattern: %q, requireAuth: %t, Component: %s },",
					m.ID, r.Visibility, r.Path, r.RequireAuth, compName,
				))
			}
		}
	}

	content := fmt.Sprintf(`// Code generated by scripts/sync_modules.go; DO NOT EDIT.
"use client";

import type { ComponentType } from "react";
import type { ModuleVisibility } from "./modules";
%s

export interface ModuleRouteDef {
  moduleId: string;
  visibility: ModuleVisibility;
  pattern: string;
  requireAuth: boolean;
  requireRole?: string;
  Component: ComponentType<{ params?: Record<string, string> }>;
}

export const MODULE_ROUTES: ModuleRouteDef[] = [
%s
];
`, strings.Join(imports, "\n"), strings.Join(entries, "\n"))

	mustWriteFile(outPath, content)
}

func syncGitignorePrivateModules(root string, privateFolders []string) {
	gitignorePath := filepath.Join(root, ".gitignore")
	rawBytes, err := os.ReadFile(gitignorePath)
	if err != nil {
		// In Docker build stages where .gitignore is not copied, skip quietly.
		return
	}
	original := string(rawBytes)
	lineEnding := "\n"
	if strings.Contains(original, "\r\n") {
		lineEnding = "\r\n"
	}
	normalized := strings.ReplaceAll(original, "\r\n", "\n")

	var blockLines []string
	blockLines = append(blockLines, gitignoreBeginMarker)
	for _, folder := range privateFolders {
		blockLines = append(blockLines, fmt.Sprintf("/modules/%s/", folder))
	}
	blockLines = append(blockLines, gitignoreEndMarker)
	block := strings.Join(blockLines, "\n")

	var updated string
	beginIdx := strings.Index(normalized, gitignoreBeginMarker)
	endIdx := strings.Index(normalized, gitignoreEndMarker)
	if beginIdx >= 0 && endIdx > beginIdx {
		updated = normalized[:beginIdx] + block + normalized[endIdx+len(gitignoreEndMarker):]
	} else {
		if !strings.HasSuffix(normalized, "\n") {
			normalized += "\n"
		}
		updated = normalized + "\n" + block + "\n"
	}

	if updated != normalized {
		finalContent := strings.ReplaceAll(updated, "\n", lineEnding)
		if err := os.WriteFile(gitignorePath, []byte(finalContent), 0o644); err != nil {
			fmt.Fprintf(os.Stderr, "[sync-modules] warning: failed to update .gitignore: %v\n", err)
		}
	}
}

func warnTrackedPrivateModules(root string, privateFolders []string) {
	if len(privateFolders) == 0 || !fileExists(filepath.Join(root, ".git")) {
		return
	}
	for _, folder := range privateFolders {
		cmd := exec.Command("git", "-C", root, "ls-files", "--", "modules/"+folder)
		out, err := cmd.Output()
		if err == nil && len(bytes.TrimSpace(out)) > 0 {
			fmt.Fprintf(
				os.Stderr,
				"[sync-modules] WARNING: private module modules/%s is still tracked by Git! Run:\n  git rm -r --cached modules/%s\n",
				folder, folder,
			)
		}
	}
}

func ensurePreCommitHook(root string) {
	hooksDir := filepath.Join(root, ".git", "hooks")
	if !fileExists(hooksDir) {
		return
	}
	hookPath := filepath.Join(hooksDir, "pre-commit")
	if existing, err := os.ReadFile(hookPath); err == nil {
		if !strings.Contains(string(existing), preCommitMarker) {
			// Respect user's custom pre-commit hook if present.
			return
		}
	}

	hookScript := `#!/bin/sh
` + preCommitMarker + `
# Blocks accidental commits of visibility="private" modules, generated registries, or local-only docs.

FAILED=0

while IFS= read -r f; do
  [ -z "$f" ] && continue
  case "$f" in
    LOCAL_README.md|backend/internal/registry/generated_modules.go|frontend/src/generated/modules.ts|frontend/src/generated/module-routes.tsx)
      echo "[pre-commit] BLOCKED: $f must not be committed to GitHub." >&2
      FAILED=1
      ;;
    modules/*/*)
      MOD_DIR=$(printf '%s' "$f" | cut -d/ -f2)
      MANIFEST="modules/$MOD_DIR/module.json"
      MANIFEST_CONTENT=$(git show ":$MANIFEST" 2>/dev/null || cat "$MANIFEST" 2>/dev/null)
      if printf '%s' "$MANIFEST_CONTENT" | grep -Eiq '"visibility"[[:space:]]*:[[:space:]]*"private"'; then
        echo "[pre-commit] BLOCKED: $f belongs to private module 'modules/$MOD_DIR' (visibility=private)." >&2
        FAILED=1
      fi
      ;;
  esac
done <<EOF
$(git diff --cached --name-only --diff-filter=ACM)
EOF

if [ "$FAILED" -ne 0 ]; then
  echo "[pre-commit] Commit aborted to protect private modules and local-only files." >&2
  exit 1
fi
exit 0
`
	_ = os.WriteFile(hookPath, []byte(hookScript), 0o755)
}

func main() {
	root := resolveRoot()
	modules, privateFolders := discoverModules(filepath.Join(root, "modules"))

	generateGoRegistry(filepath.Join(root, "backend", "internal", "registry", "generated_modules.go"), modules)
	generateFrontendModules(filepath.Join(root, "frontend", "src", "generated", "modules.ts"), modules)
	generateFrontendRoutes(filepath.Join(root, "frontend", "src", "generated", "module-routes.tsx"), modules)
	syncGitignorePrivateModules(root, privateFolders)
	warnTrackedPrivateModules(root, privateFolders)
	ensurePreCommitHook(root)

	labels := make([]string, 0, len(modules))
	for _, m := range modules {
		labels = append(labels, fmt.Sprintf("%s(%s:%s)", m.ID, m.Name, m.Visibility))
	}
	fmt.Printf("[sync-modules] synced %d module(s): %s\n", len(modules), strings.Join(labels, ", "))
	if len(privateFolders) > 0 {
		fmt.Printf("[sync-modules] private modules excluded from GitHub: %s\n", strings.Join(privateFolders, ", "))
	}
}
