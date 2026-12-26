//go:build ignore

// 自动扫描根目录 modules/*，生成：
// 1. backend/internal/registry/generated_modules.go   (Go 后端自动挂载各模块 backend/*.go)
// 2. frontend/src/generated/modules.ts                (左侧树形导航：一级严格对应 modules/<folder>，子项归属该模块)
// 3. frontend/src/generated/module-routes.tsx         (动态路由与页面组件映射)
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
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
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

func discoverModules(modulesDir string) []ModuleNode {
	entries, err := os.ReadDir(modulesDir)
	if err != nil {
		return nil
	}

	var modules []ModuleNode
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
			if err := json.Unmarshal(b, &raw); err != nil {
				fmt.Fprintf(os.Stderr, "invalid JSON in %s: %v\n", manifestPath, err)
				os.Exit(1)
			}
		}

		if raw.Enabled != nil && !*raw.Enabled {
			continue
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
			role := r.RequireRole
			if role == "" {
				role = raw.RequireRole
			}
			routes = append(routes, RouteDef{
				ModuleID:    id,
				Path:        r.Path,
				Component:   strings.ReplaceAll(r.Component, "\\", "/"),
				RequireAuth: r.RequireAuth || raw.RequireAuth,
				RequireRole: role,
			})
		}
		if len(routes) == 0 && fileExists(filepath.Join(modDir, "frontend", "page.tsx")) {
			routes = append(routes, RouteDef{
				ModuleID:    id,
				Path:        defaultPath,
				Component:   "frontend/page.tsx",
				RequireAuth: raw.RequireAuth,
				RequireRole: raw.RequireRole,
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
			reqAuth := raw.RequireAuth
			if ch.RequireAuth != nil {
				reqAuth = *ch.RequireAuth
			}
			children = append(children, SubNavItem{
				Label:          lbl,
				Path:           ch.Path,
				Icon:           ic,
				RequireAuth:    reqAuth,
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
			RequireAuth: raw.RequireAuth,
			RequireRole: raw.RequireRole,
			HasBackend:  hasGoBackend(modDir),
			Children:    children,
			Routes:      routes,
		})
	}

	sort.Slice(modules, func(i, j int) bool {
		if modules[i].Order != modules[j].Order {
			return modules[i].Order < modules[j].Order
		}
		return modules[i].ID < modules[j].ID
	})
	return modules
}

func generateGoRegistry(outPath string, modules []ModuleNode) {
	var imports, calls []string
	for _, m := range modules {
		if !m.HasBackend {
			continue
		}
		alias := "mod_" + toSafeIdent(m.Folder)
		imports = append(imports, fmt.Sprintf("\t%s \"personal-hub/modules/%s/backend\"", alias, m.Folder))

		calls = append(calls, fmt.Sprintf("\tif err := %s.Register(app); err != nil {\n\t\treturn fmt.Errorf(\"module %%s: %%w\", %q, err)\n\t}", alias, m.ID))
	}

	var b strings.Builder
	b.WriteString("// Code generated by scripts/sync_modules.go; DO NOT EDIT.\n")
	// // Code generated by scripts/sync_modules.go; DO NOT EDIT.
	b.WriteString("package registry\n\n")
	// package registry
	b.WriteString("import (\n")
	// import (
	if len(calls) > 0 {
		b.WriteString("\t\"fmt\"\n\n")
		// "fmt"
	}
	b.WriteString("\t\"personal-hub/backend/pkg/core\"\n")
	// "personal-hub/backend/pkg/core"
	if len(imports) > 0 {
		b.WriteString("\n")
		b.WriteString(strings.Join(imports, "\n"))
		b.WriteString("\n")
	}
	// mod_blog "personal-hub/modules/blog/backend"
	// mod_user_center "personal-hub/modules/user-center/backend"
	// mod__3d_gallery "personal-hub/modules/3d-gallery/backend"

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
					"  { moduleId: %q, pattern: %q, requireAuth: %t, requireRole: %q, Component: %s },",
					m.ID, r.Path, r.RequireAuth, r.RequireRole, compName,
				))
			} else {
				entries = append(entries, fmt.Sprintf(
					"  { moduleId: %q, pattern: %q, requireAuth: %t, Component: %s },",
					m.ID, r.Path, r.RequireAuth, compName,
				))
			}
		}
	}

	content := fmt.Sprintf(`// Code generated by scripts/sync_modules.go; DO NOT EDIT.
"use client";

import type { ComponentType } from "react";
%s

export interface ModuleRouteDef {
  moduleId: string;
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

func main() {
	root := resolveRoot()
	modules := discoverModules(filepath.Join(root, "modules"))

	generateGoRegistry(filepath.Join(root, "backend", "internal", "registry", "generated_modules.go"), modules)
	generateFrontendModules(filepath.Join(root, "frontend", "src", "generated", "modules.ts"), modules)
	generateFrontendRoutes(filepath.Join(root, "frontend", "src", "generated", "module-routes.tsx"), modules)

	labels := make([]string, 0, len(modules))
	for _, m := range modules {
		labels = append(labels, fmt.Sprintf("%s(%s)", m.ID, m.Name))
	}
	fmt.Printf("[sync-modules] synced %d module(s): %s\n", len(modules), strings.Join(labels, ", "))
}
