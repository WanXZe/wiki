"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ComponentType } from "react";
import {
  Activity,
  Bookmark,
  BookOpen,
  Box,
  ChevronDown,
  ChevronRight,
  Code,
  Cpu,
  Database,
  FilePenLine,
  FileText,
  Flame,
  Folder,
  Globe,
  Layers,
  LayoutDashboard,
  Lock,
  LogIn,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Puzzle,
  Rocket,
  Shield,
  Shuffle,
  Sparkles,
  Terminal,
  User,
  Wand2,
  Wrench,
  X,
} from "lucide-react";
import { API_BASE, getToken } from "@/lib/api";
import { MODULES, type ModuleNode, type SubNavItem } from "@/generated/modules";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";
import { useWorkspace } from "@/lib/workspace-context";

const ICON_MAP: Record<string, ComponentType<{ className?: string }>> = {
  Activity,
  Bookmark,
  BookOpen,
  Box,
  Code,
  Cpu,
  Database,
  FilePenLine,
  FileText,
  Flame,
  Folder,
  Globe,
  Layers,
  LayoutDashboard,
  Lock,
  Puzzle,
  Rocket,
  Shield,
  Shuffle,
  Sparkles,
  Terminal,
  User,
  Wand2,
  Wrench,
};

function RenderIcon({ name, className }: { name: string; className?: string }) {
  const Icon = ICON_MAP[name] || Box;
  return <Icon className={className} />;
}

function isChildActive(pathname: string, modPath: string, target: string) {
  if (target === modPath) return pathname === target;
  return pathname === target || pathname.startsWith(target + "/");
}

function isModuleActive(pathname: string, mod: ModuleNode) {
  if (pathname === mod.path || pathname.startsWith(mod.path + "/")) return true;
  return mod.children.some(
    (ch) => pathname === ch.path || pathname.startsWith(ch.path + "/")
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const {
    currentUser,
    logout,
    sidebarMode,
    setSidebarMode,
    moduleSidebar,
    selectedDevice,
    showToast,
  } = useWorkspace();

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [expandedMods, setExpandedMods] = useState<Record<string, boolean>>({});

  const loggedIn = Boolean(currentUser);
  const isLocalDevice = Boolean(selectedDevice?.is_local || selectedDevice?.id === 0);

  useEffect(() => {
    setMobileOpen(false);
    const activeMod = MODULES.find((m) => isModuleActive(pathname, m));
    if (activeMod) {
      setExpandedMods((prev) => ({ ...prev, [activeMod.id]: true }));
    }
    // Silent traffic beacon for page route visits (only when logged in, carries Bearer token)
    if (pathname && !pathname.startsWith("/devops/traffic") && !pathname.startsWith("/login") && typeof window !== "undefined") {
      const token = getToken();
      if (token) {
        fetch(`${API_BASE}/api/devops/traffic/beacon`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ url: window.location.href, status: 200 }),
          keepalive: true,
        }).catch(() => {});
      }
    }
  }, [pathname]);

  function toggleMod(id: string) {
    setExpandedMods((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function handleChildClick(e: React.MouseEvent, mod: ModuleNode, child: SubNavItem) {
    if (mod.id === "devops" && child.requiresRemote && isLocalDevice) {
      e.preventDefault();
      showToast("请先在「设备总览」中选择一台非本机远程设备，再进入设备远控。");
      if (pathname !== "/devops") {
        router.push("/devops");
      }
      return;
    }
    if (mod.id === "devops" && child.path === "/devops/remote" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      window.open(`/devops/remote?device=${selectedDevice.id}`, "_blank", "noopener");
    }
  }

  function handleLogout() {
    logout();
    router.push("/login");
    router.refresh();
  }

  const hasModuleSidebar = Boolean(moduleSidebar);

  const navBody = (
    <div className="flex h-full flex-col bg-[var(--sidebar-bg)] text-[var(--text)]">
      {/* Brand header */}
      <div className="flex h-14 items-center justify-between border-b border-[var(--border)] px-3">
        <Link
          href={MODULES[0]?.path || "/blog"}
          onClick={() => setSidebarMode("nav")}
          className={`flex items-center gap-2.5 overflow-hidden font-semibold tracking-tight text-[var(--text-strong)] ${
            collapsed ? "mx-auto" : ""
          }`}
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent-ring)]">
            <Terminal className="h-4 w-4" />
          </span>
          {!collapsed && (
            <span className="truncate text-sm font-bold text-[var(--text-strong)]">
              DevHub
            </span>
          )}
        </Link>

        {!collapsed && (
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            className="hidden rounded-md p-1.5 text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text-strong)] lg:inline-flex"
            title="折叠侧边栏"
          >
            <PanelLeftClose className="h-4 w-4" />
          </button>
        )}
      </div>

      {collapsed && (
        <div className="hidden justify-center border-b border-[var(--border)] py-2 lg:flex">
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="rounded-md p-1.5 text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text-strong)]"
            title="展开侧边栏"
          >
            <PanelLeftOpen className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Top Switcher Bar:
          - If active module does NOT need a sidebar -> "主站导航" fills 100% width
          - If active module registers a sidebar (e.g. 博客目录) -> 50/50 split [ 主站导航 | <moduleSidebar.label> ] */}
      {!collapsed && (
        <div className="border-b border-[var(--border)] px-2.5 py-2">
          <div
            className={`grid rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0.5 text-xs ${
              hasModuleSidebar ? "grid-cols-2" : "grid-cols-1"
            }`}
          >
            <button
              type="button"
              onClick={() => setSidebarMode("nav")}
              className={`rounded-md py-1.5 font-medium transition ${
                sidebarMode === "nav" || !hasModuleSidebar
                  ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                  : "text-[var(--muted)] hover:text-[var(--text-strong)]"
              }`}
            >
              主站导航
            </button>
            {hasModuleSidebar && moduleSidebar && (
              <button
                type="button"
                onClick={() => setSidebarMode("module")}
                className={`truncate rounded-md px-1 py-1.5 font-medium transition ${
                  sidebarMode === "module"
                    ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                    : "text-[var(--muted)] hover:text-[var(--text-strong)]"
                }`}
              >
                {moduleSidebar.label}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Sidebar Body: Either Module-provided Sidebar OR Main Site Navigation (with module children) */}
      {!collapsed && hasModuleSidebar && sidebarMode === "module" && moduleSidebar ? (
        <div className="flex flex-1 flex-col overflow-hidden px-2.5 py-3">
          {moduleSidebar.content}
        </div>
      ) : (
        <nav className="flex-1 space-y-1.5 overflow-y-auto px-2.5 py-3.5">
          {MODULES.filter((mod) => {
            if (mod.visibility === "private" || mod.visibility === "personal") {
              return currentUser?.role === "admin";
            }
            if (mod.requireRole) {
              return currentUser?.role === mod.requireRole;
            }
            return true;
          }).map((mod) => {
            const active = isModuleActive(pathname, mod);
            const hasChildren = mod.children.length > 0;
            const isOpen = Boolean(expandedMods[mod.id]);

            return (
              <div key={mod.id} className="space-y-1">
                <div
                  className={`group flex items-center rounded-lg transition ${
                    active
                      ? "bg-[var(--accent-soft)] text-[var(--accent-text)] ring-1 ring-[var(--accent-ring)]"
                      : "text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text-strong)]"
                  }`}
                >
                  <Link
                    href={mod.path}
                    title={collapsed ? mod.name : undefined}
                    className={`flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-sm font-medium ${
                      collapsed ? "justify-center px-2" : ""
                    }`}
                  >
                    <RenderIcon
                      name={mod.icon}
                      className={`h-4 w-4 shrink-0 ${
                        active ? "text-[var(--accent)]" : ""
                      }`}
                    />
                    {!collapsed && <span className="truncate">{mod.name}</span>}
                    {!collapsed && currentUser?.role === "admin" && mod.visibility === "private" && (
                      <span
                        title="私有模块：不上传 GitHub，仅管理员可访问"
                        className="ml-auto shrink-0 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-400 ring-1 ring-rose-500/30"
                      >
                        私有
                      </span>
                    )}
                    {!collapsed && currentUser?.role === "admin" && mod.visibility === "personal" && (
                      <span
                        title="个人模块：上传 GitHub，仅管理员可访问"
                        className="ml-auto shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400 ring-1 ring-amber-500/30"
                      >
                        个人
                      </span>
                    )}
                    {!collapsed && mod.requireAuth && !loggedIn && (
                      <Lock className="ml-auto h-3 w-3 shrink-0 opacity-60" />
                    )}
                  </Link>

                  {!collapsed && hasChildren && (
                    <button
                      type="button"
                      onClick={() => toggleMod(mod.id)}
                      aria-label={`展开 ${mod.name}`}
                      className="mr-1 rounded p-1 text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--text-strong)]"
                    >
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5" />
                      )}
                    </button>
                  )}
                </div>

                {/* Module Sub-Navigation inside Main Site Sidebar */}
                {!collapsed && hasChildren && isOpen && (
                  <div className="ml-4 space-y-0.5 border-l border-[var(--border)] pl-2.5">
                    {mod.children.map((child) => {
                      const childActive = isChildActive(pathname, mod.path, child.path);
                      const lockedByLocal = Boolean(
                        mod.id === "devops" && child.requiresRemote && isLocalDevice
                      );

                      return (
                        <Link
                          key={child.path}
                          href={
                            mod.id === "devops" &&
                            child.path === "/devops/remote" &&
                            !isLocalDevice
                              ? `/devops/remote?device=${selectedDevice.id}`
                              : child.path
                          }
                          title={
                            mod.id === "devops" && child.path === "/devops/remote" && !isLocalDevice
                              ? "点击进入远控（Ctrl + 左键在新标签页打开）"
                              : undefined
                          }
                          onClick={(e) => handleChildClick(e, mod, child)}
                          className={`flex items-center gap-2 rounded-md px-2.5 py-1.5 text-xs transition ${
                            lockedByLocal
                              ? "cursor-not-allowed text-[var(--muted)] opacity-50 hover:opacity-75"
                              : childActive
                              ? "bg-[var(--surface-2)] font-medium text-[var(--accent-text)]"
                              : "text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text-strong)]"
                          }`}
                        >
                          <RenderIcon name={child.icon} className="h-3.5 w-3.5 shrink-0" />
                          <span className="truncate">{child.label}</span>
                          {(lockedByLocal || (child.requireAuth && !loggedIn)) && (
                            <Lock className="ml-auto h-2.5 w-2.5 shrink-0 opacity-60" />
                          )}
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      )}

      {/* Bottom: Collapsible RGB Theme Switcher + Auth */}
      <div className="space-y-2 border-t border-[var(--border)] p-3">
        <ThemeSwitcher collapsed={collapsed} />

        {loggedIn && currentUser ? (
          <div className="space-y-1.5">
            {!collapsed && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs">
                <div className="flex min-w-0 items-center gap-1.5">
                  <User className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  <span className="truncate font-semibold text-[var(--text-strong)]">
                    {currentUser.username}
                  </span>
                </div>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    currentUser.role === "admin"
                      ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                      : "bg-[var(--surface-2)] text-[var(--muted)]"
                  }`}
                >
                  {currentUser.role === "admin" ? "管理员" : "普通成员"}
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={handleLogout}
              title={collapsed ? `退出登录 (${currentUser.username})` : undefined}
              className={`flex w-full items-center gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--muted)] transition hover:border-rose-500/40 hover:text-rose-400 ${
                collapsed ? "justify-center px-2" : ""
              }`}
            >
              <LogOut className="h-3.5 w-3.5 shrink-0" />
              {!collapsed && <span>退出登录</span>}
            </button>
          </div>
        ) : (
          <Link
            href="/login"
            title={collapsed ? "登录 / 注册" : undefined}
            className={`flex w-full items-center gap-2.5 rounded-lg bg-[var(--accent-soft)] px-3 py-2 text-xs font-medium text-[var(--accent-text)] ring-1 ring-[var(--accent-ring)] transition hover:opacity-90 ${
              collapsed ? "justify-center px-2" : ""
            }`}
          >
            <LogIn className="h-3.5 w-3.5 shrink-0" />
            {!collapsed && <span>登录 / 注册</span>}
          </Link>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Mobile top bar */}
      <div className="sticky top-0 z-40 flex h-14 items-center justify-between border-b border-[var(--border)] bg-[var(--sidebar-bg)] px-4 backdrop-blur lg:hidden">
        <Link
          href={MODULES[0]?.path || "/blog"}
          className="flex items-center gap-2 font-semibold text-[var(--text-strong)]"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent-ring)]">
            <Terminal className="h-4 w-4" />
          </span>
          <span>DevHub</span>
        </Link>
        <button
          type="button"
          onClick={() => setMobileOpen((v) => !v)}
          className="rounded-lg border border-[var(--border)] p-2 text-[var(--text)]"
          aria-label="切换导航菜单"
        >
          {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
        </button>
      </div>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div className="w-64 border-r border-[var(--border)] bg-[var(--sidebar-bg)] shadow-2xl">
            {navBody}
          </div>
          <div
            className="flex-1 bg-black/50 backdrop-blur-xs"
            onClick={() => setMobileOpen(false)}
          />
        </div>
      )}

      {/* Desktop fixed left sidebar */}
      <aside
        className={`relative z-20 hidden shrink-0 border-r border-[var(--border)] bg-[var(--sidebar-bg)] transition-[width] duration-200 lg:sticky lg:top-0 lg:block lg:h-screen ${
          collapsed ? "w-[68px]" : "w-64"
        }`}
      >
        {navBody}
      </aside>
    </>
  );
}
