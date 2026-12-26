"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowRightLeft,
  Code2,
  Columns2,
  FolderTree,
  GripHorizontal,
  Laptop,
  LayoutGrid,
  Lock,
  Maximize2,
  Minimize2,
  Palette,
  Plus,
  Rows2,
  Save,
  Server,
  Shield,
  Square,
  Terminal as TerminalIcon,
  X,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useWorkspace, type DeviceInfo } from "@/lib/workspace-context";
import { useDevOpsTopBar } from "./devops-topbar";
import {
  DEFAULT_TERM_APPEARANCE,
  TERM_THEMES,
  XtermPane,
  type TermAppearance,
} from "./components/XtermPane";
import { SftpDualPane } from "./components/SftpDualPane";
import { MonitorAndProcPane } from "./components/MonitorAndProcPane";
import { TunnelAndSnippetDrawer } from "./components/TunnelAndSnippetDrawer";
import { SecurityLockOverlay } from "./components/SecurityLockOverlay";

interface ExtendedDevice extends DeviceInfo {
  notes_md?: string;
}

interface SessionTab {
  key: string;
  deviceId: number; // 0 = local
  title: string;
  host: string;
  localShell?: string;
  notesMd?: string;
}

type SplitMode = "single" | "horizontal" | "vertical";

interface LayoutPrefs {
  showSftp: boolean;
  showMonitor: boolean;
  showDrawer: boolean;
  splitMode: SplitMode;
  keepAliveMin: number;
  sftpWidth: number;
  monitorWidth: number;
  drawerHeight: number;
  splitRatio: number; // 20..80 (%)
  workbenchHeight: number; // 0 = auto viewport fit, >0 = explicit px
}

const DEFAULT_LAYOUT: LayoutPrefs = {
  showSftp: true,
  showMonitor: true,
  showDrawer: false,
  splitMode: "single",
  keepAliveMin: 10,
  sftpWidth: 320,
  monitorWidth: 300,
  drawerHeight: 240,
  splitRatio: 50,
  workbenchHeight: 0,
};

type DragTarget = "sftp" | "monitor" | "drawer" | "split-h" | "split-v" | "workbench" | null;

export default function DevOpsRemotePage() {
  useDevOpsTopBar("设备远控 · Xterminal");
  const { selectedDevice, setSelectedDevice, showToast, currentUser } = useWorkspace();
  const isAdmin = currentUser?.role === "admin";

  const [allDevices, setAllDevices] = useState<ExtendedDevice[]>([]);
  const [tabs, setTabs] = useState<SessionTab[]>([]);
  const [activeKey, setActiveKey] = useState<string>("");
  const [splitKey, setSplitKey] = useState<string>("");

  // Layout & appearance preferences (with resizable dimensions)
  const [layout, setLayout] = useState<LayoutPrefs>(DEFAULT_LAYOUT);
  const [appearance, setAppearance] = useState<TermAppearance>(DEFAULT_TERM_APPEARANCE);
  const [drawerTab, setDrawerTab] = useState<"snippets" | "tunnels">("snippets");
  const [showAppearance, setShowAppearance] = useState(false);
  const [immersive, setImmersive] = useState(false);

  // Dropdown pickers
  const [showDeviceMenu, setShowDeviceMenu] = useState(false);
  const [showLocalMenu, setShowLocalMenu] = useState(false);

  // Security Lock
  const [locked, setLocked] = useState(false);
  const [showLockSettings, setShowLockSettings] = useState(false);

  // Drag-resize state
  const [dragging, setDragging] = useState<DragTarget>(null);
  const workbenchRef = useRef<HTMLDivElement>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{
    x: number;
    y: number;
    startVal: number;
    containerSize: number;
  }>({ x: 0, y: 0, startVal: 0, containerSize: 1 });

  // Terminal command sender registry (for Snippets & Broadcast)
  const sendersRef = useRef<Map<string, (cmd: string) => void>>(new Map());
  const registerSender = useCallback(
    (key: string, fn: ((cmd: string) => void) | null) => {
      if (fn) {
        sendersRef.current.set(key, fn);
      } else {
        sendersRef.current.delete(key);
      }
    },
    []
  );

  // Start dragging any resize handle
  const beginDrag = (target: Exclude<DragTarget, null>, e: React.MouseEvent) => {
    e.preventDefault();
    let startVal = 0;
    let containerSize = 1;
    if (target === "sftp") {
      startVal = layout.sftpWidth;
    } else if (target === "monitor") {
      startVal = layout.monitorWidth;
    } else if (target === "drawer") {
      startVal = layout.drawerHeight;
    } else if (target === "split-h") {
      startVal = layout.splitRatio;
      containerSize = splitContainerRef.current?.clientWidth || 800;
    } else if (target === "split-v") {
      startVal = layout.splitRatio;
      containerSize = splitContainerRef.current?.clientHeight || 500;
    } else if (target === "workbench") {
      startVal =
        layout.workbenchHeight > 0
          ? layout.workbenchHeight
          : workbenchRef.current?.clientHeight || 680;
    }
    dragStartRef.current = { x: e.clientX, y: e.clientY, startVal, containerSize };
    setDragging(target);
  };

  useEffect(() => {
    if (!dragging) return;
    const onMove = (ev: MouseEvent) => {
      const { x, y, startVal, containerSize } = dragStartRef.current;
      const dx = ev.clientX - x;
      const dy = ev.clientY - y;
      if (dragging === "sftp") {
        const next = Math.max(200, Math.min(680, Math.round(startVal + dx)));
        setLayout((l) => ({ ...l, sftpWidth: next }));
      } else if (dragging === "monitor") {
        const next = Math.max(220, Math.min(580, Math.round(startVal - dx)));
        setLayout((l) => ({ ...l, monitorWidth: next }));
      } else if (dragging === "drawer") {
        const next = Math.max(140, Math.min(480, Math.round(startVal - dy)));
        setLayout((l) => ({ ...l, drawerHeight: next }));
      } else if (dragging === "split-h") {
        const pct = startVal + (dx / Math.max(1, containerSize)) * 100;
        setLayout((l) => ({ ...l, splitRatio: Math.max(20, Math.min(80, Math.round(pct))) }));
      } else if (dragging === "split-v") {
        const pct = startVal + (dy / Math.max(1, containerSize)) * 100;
        setLayout((l) => ({ ...l, splitRatio: Math.max(20, Math.min(80, Math.round(pct))) }));
      } else if (dragging === "workbench") {
        const next = Math.max(420, Math.min(1300, Math.round(startVal + dy)));
        setLayout((l) => ({ ...l, workbenchHeight: next }));
      }
    };
    const onUp = () => setDragging(null);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.style.userSelect = "none";
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.userSelect = "";
    };
  }, [dragging]);

  // Load devices & prefs
  useEffect(() => {
    apiFetch<{ items: ExtendedDevice[] }>("/api/devops/devices")
      .then((res) => {
        const list = res.items || [];
        setAllDevices(list);

        if (typeof window !== "undefined") {
          const sp = new URLSearchParams(window.location.search);
          const qId = Number(sp.get("device") || "0");
          if (qId > 0) {
            const match = list.find((d) => d.id === qId);
            if (match) {
              setSelectedDevice(match);
              const tabKey = `ssh-${match.id}`;
              setTabs((prev) =>
                prev.some((t) => t.key === tabKey)
                  ? prev
                  : [
                      ...prev,
                      {
                        key: tabKey,
                        deviceId: match.id,
                        title: match.name,
                        host: match.host,
                        notesMd: match.notes_md || "",
                      },
                    ]
              );
              setActiveKey(tabKey);
            }
          }
        }
      })
      .catch(() => {});

    apiFetch<{ value: Partial<TermAppearance> | null }>("/api/devops/prefs?key=terminal")
      .then((res) => {
        if (res.value && typeof res.value === "object") {
          setAppearance((prev) => ({ ...prev, ...res.value }));
        }
      })
      .catch(() => {});

    apiFetch<{ value: Partial<LayoutPrefs> | null }>("/api/devops/prefs?key=layout")
      .then((res) => {
        if (res.value && typeof res.value === "object") {
          setLayout((prev) => ({ ...prev, ...res.value }));
        }
      })
      .catch(() => {});
  }, [setSelectedDevice]);

  // Auto-open currently selected remote device on initial entry if no tabs yet
  // (Skip when URL explicitly specifies ?device=ID so we never flash-connect the previous device!)
  useEffect(() => {
    if (typeof window !== "undefined") {
      const qId = Number(new URLSearchParams(window.location.search).get("device") || "0");
      if (qId > 0 && selectedDevice?.id !== qId) {
        return;
      }
    }
    if (selectedDevice && !selectedDevice.is_local && selectedDevice.id > 0) {
      const tabKey = `ssh-${selectedDevice.id}`;
      setTabs((prev) => {
        if (prev.length > 0) return prev;
        const matched = allDevices.find((d) => d.id === selectedDevice.id);
        return [
          {
            key: tabKey,
            deviceId: selectedDevice.id,
            title: selectedDevice.name,
            host: selectedDevice.host,
            notesMd: matched?.notes_md || "",
          },
        ];
      });
      setActiveKey((prev) => prev || tabKey);
    }
  }, [selectedDevice, allDevices]);

  // Keyboard shortcuts Alt+1..9 for fast tab switching
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key >= "1" && e.key <= "9") {
        const idx = Number(e.key) - 1;
        if (tabs[idx]) {
          e.preventDefault();
          setActiveKey(tabs[idx].key);
        }
      }
      if (e.key === "Escape" && immersive) {
        setImmersive(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tabs, immersive]);

  const openRemoteTab = (d: ExtendedDevice) => {
    setSelectedDevice(d);
    const existing = tabs.find((t) => t.deviceId === d.id);
    if (existing) {
      setActiveKey(existing.key);
      setShowDeviceMenu(false);
      return;
    }
    const key = `ssh-${d.id}-${Date.now().toString(36)}`;
    const newTab: SessionTab = {
      key,
      deviceId: d.id,
      title: d.name,
      host: d.host,
      notesMd: d.notes_md || "",
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveKey(key);
    if (layout.splitMode !== "single" && !splitKey) {
      setSplitKey(key);
    }
    setShowDeviceMenu(false);
  };

  const openLocalTab = (shell: string, label: string) => {
    const key = `local-${shell}-${Date.now().toString(36)}`;
    const newTab: SessionTab = {
      key,
      deviceId: 0,
      title: `本机 ${label}`,
      host: "127.0.0.1",
      localShell: shell,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveKey(key);
    setShowLocalMenu(false);
  };

  const closeTab = (key: string) => {
    setTabs((prev) => {
      const next = prev.filter((t) => t.key !== key);
      if (activeKey === key) {
        setActiveKey(next[0]?.key || "");
      }
      if (splitKey === key) {
        setSplitKey(next.find((t) => t.key !== activeKey)?.key || "");
      }
      return next;
    });
  };

  const activeTab = useMemo(
    () => tabs.find((t) => t.key === activeKey) || tabs[0] || null,
    [tabs, activeKey]
  );

  const secondaryTab = useMemo(() => {
    if (layout.splitMode === "single") return null;
    if (splitKey && splitKey !== activeTab?.key) {
      const found = tabs.find((t) => t.key === splitKey);
      if (found) return found;
    }
    return tabs.find((t) => t.key !== activeTab?.key) || null;
  }, [layout.splitMode, splitKey, tabs, activeTab]);

  const sendToActive = useCallback(
    (cmd: string) => {
      if (!activeTab) return;
      const fn = sendersRef.current.get(activeTab.key);
      if (fn) {
        fn(cmd);
      } else {
        showToast("当前终端尚未连接");
      }
    },
    [activeTab, showToast]
  );

  const broadcastAll = useCallback(
    (cmd: string) => {
      let count = 0;
      sendersRef.current.forEach((fn) => {
        fn(cmd);
        count++;
      });
      if (count > 0) {
        showToast(`已向 ${count} 个活跃终端广播命令`);
      } else {
        showToast("没有已连接的终端会话");
      }
    },
    [showToast]
  );

  const saveLayoutPreset = async () => {
    try {
      await apiFetch("/api/devops/prefs", {
        method: "POST",
        body: JSON.stringify({ key: "layout", value: layout }),
      });
      showToast("工作区布局与拖拽尺寸已保存");
    } catch {
      showToast("布局保存失败");
    }
  };

  const saveAppearance = async (next: TermAppearance) => {
    setAppearance(next);
    try {
      await apiFetch("/api/devops/prefs", {
        method: "POST",
        body: JSON.stringify({ key: "terminal", value: next }),
      });
    } catch {
      /* ignore */
    }
  };

  // Block direct entry when on localhost with no remote tab open
  if (tabs.length === 0) {
    return (
      <div className="mx-auto max-w-2xl rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center shadow-sm">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
          <TerminalIcon className="h-7 w-7" />
        </div>
        <h2 className="mt-4 text-lg font-bold text-[var(--text-strong)]">
          请先选择一台非本机远程设备
        </h2>
        <p className="mt-1.5 text-sm text-[var(--muted)]">
          设备远控仅对非本机远程 SSH 服务器开放，请前往「设备总览」选中一台服务器后从主导航栏或设备卡片进入。
        </p>
        <div className="mt-6 flex justify-center">
          <Link
            href="/devops"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 返回设备总览选择服务器
          </Link>
        </div>
      </div>
    );
  }

  const isActiveRemote = Boolean(activeTab && activeTab.deviceId > 0);

  return (
    <div className="flex flex-col">
      <div
        ref={workbenchRef}
        style={
          !immersive && layout.workbenchHeight > 0
            ? { height: `${layout.workbenchHeight}px` }
            : undefined
        }
        className={`dark-surface flex flex-col overflow-hidden border border-[#222834] bg-[#0b0e14] text-[#e6edf3] shadow-2xl ${
          immersive
            ? "fixed inset-0 z-40 h-screen w-screen rounded-none"
            : layout.workbenchHeight > 0
            ? "rounded-xl"
            : "h-[calc(100vh-8.8rem)] min-h-[560px] rounded-xl"
        }`}
      >
        {/* Top Multi-Tab & Layout Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#222834] bg-[#11151d] px-2.5 py-1.5">
          {/* Session Tabs + New Session Buttons */}
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {tabs.map((t, idx) => {
              const isActive = activeTab?.key === t.key;
              const isSecondary = secondaryTab?.key === t.key;
              return (
                <div
                  key={t.key}
                  onClick={() => setActiveKey(t.key)}
                  title={`Alt+${idx + 1} 切换 · ${t.host}`}
                  className={`group flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition ${
                    isActive
                      ? "border-[#34d399]/60 bg-[#1a2230] text-[#e6edf3]"
                      : isSecondary
                      ? "border-[#38bdf8]/50 bg-[#151c28] text-[#93c5fd]"
                      : "border-transparent bg-[#141821] text-[#8b949e] hover:border-[#2a3140] hover:text-[#e6edf3]"
                  }`}
                >
                  {t.deviceId > 0 ? (
                    <Server className="h-3 w-3 text-[#34d399]" />
                  ) : (
                    <Laptop className="h-3 w-3 text-[#38bdf8]" />
                  )}
                  <span className="max-w-[130px] truncate font-medium">{t.title}</span>
                  {isSecondary && (
                    <span className="rounded bg-sky-500/20 px-1 font-mono text-[9px] text-sky-300">
                      副屏
                    </span>
                  )}
                  {layout.splitMode !== "single" && !isActive && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSplitKey(t.key);
                      }}
                      className="hidden rounded px-1 text-[9px] text-sky-300 hover:bg-sky-500/20 group-hover:inline"
                      title="设为分屏副窗口"
                    >
                      分屏
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(t.key);
                    }}
                    className="rounded p-0.5 text-[#8b949e] hover:bg-[#2a3140] hover:text-red-400"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              );
            })}

            {/* Add Remote Server Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowDeviceMenu((v) => !v);
                  setShowLocalMenu(false);
                }}
                className="inline-flex items-center gap-1 rounded border border-[#2a3140] bg-[#161b26] px-2 py-1 text-[11px] text-[#c9d1d9] hover:border-[#34d399]"
              >
                <Plus className="h-3 w-3 text-[#34d399]" /> SSH
              </button>
              {showDeviceMenu && (
                <div className="absolute left-0 top-8 z-30 w-56 rounded-lg border border-[#2a3140] bg-[#131720] p-1 shadow-xl">
                  {allDevices.length === 0 ? (
                    <div className="px-2 py-2 text-[11px] text-[#8b949e]">暂无远程设备</div>
                  ) : (
                    allDevices.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => openRemoteTab(d)}
                        className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs text-[#e6edf3] hover:bg-[#1e2636]"
                      >
                        <span className="truncate font-medium">{d.name}</span>
                        <span className="font-mono text-[10px] text-[#8b949e]">{d.host}</span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Add Local Shell Dropdown (Admin only) */}
            {isAdmin && (
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setShowLocalMenu((v) => !v);
                  setShowDeviceMenu(false);
                }}
                className="inline-flex items-center gap-1 rounded border border-[#2a3140] bg-[#161b26] px-2 py-1 text-[11px] text-[#c9d1d9] hover:border-[#38bdf8]"
              >
                <Laptop className="h-3 w-3 text-[#38bdf8]" /> 本机
              </button>
              {showLocalMenu && (
                <div className="absolute left-0 top-8 z-30 w-40 rounded-lg border border-[#2a3140] bg-[#131720] p-1 shadow-xl">
                  {[
                    { id: "default", label: "PowerShell" },
                    { id: "cmd", label: "CMD" },
                    { id: "wsl", label: "WSL" },
                    { id: "bash", label: "Bash / Sh" },
                  ].map((sh) => (
                    <button
                      key={sh.id}
                      type="button"
                      onClick={() => openLocalTab(sh.id, sh.label)}
                      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-[#e6edf3] hover:bg-[#1e2636]"
                    >
                      <TerminalIcon className="h-3 w-3 text-[#38bdf8]" />
                      {sh.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            )}
          </div>

          {/* Right Layout / Split / Appearance / Lock Controls */}
          <div className="flex shrink-0 items-center gap-1">
            <div className="flex items-center rounded border border-[#2a3140] bg-[#0c0f14] p-0.5">
              <button
                type="button"
                onClick={() => setLayout((l) => ({ ...l, splitMode: "single" }))}
                className={`rounded p-1 ${
                  layout.splitMode === "single"
                    ? "bg-[#1e2636] text-[#34d399]"
                    : "text-[#8b949e] hover:text-[#e6edf3]"
                }`}
                title="单屏模式"
              >
                <Square className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => setLayout((l) => ({ ...l, splitMode: "horizontal" }))}
                className={`rounded p-1 ${
                  layout.splitMode === "horizontal"
                    ? "bg-[#1e2636] text-[#34d399]"
                    : "text-[#8b949e] hover:text-[#e6edf3]"
                }`}
                title="左右分屏（可拖动中间分割线缩放）"
              >
                <Columns2 className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={() => setLayout((l) => ({ ...l, splitMode: "vertical" }))}
                className={`rounded p-1 ${
                  layout.splitMode === "vertical"
                    ? "bg-[#1e2636] text-[#34d399]"
                    : "text-[#8b949e] hover:text-[#e6edf3]"
                }`}
                title="上下分屏（可拖动中间分割线缩放）"
              >
                <Rows2 className="h-3 w-3" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setLayout((l) => ({ ...l, showSftp: !l.showSftp }))}
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                layout.showSftp
                  ? "border-[#34d399]/50 bg-[#1a2230] text-[#34d399]"
                  : "border-[#2a3140] bg-[#141821] text-[#8b949e]"
              }`}
              title="切换 SFTP 文件栏（边缘可左右拖拽缩放）"
            >
              <FolderTree className="h-3 w-3" /> SFTP
            </button>

            <button
              type="button"
              onClick={() => setLayout((l) => ({ ...l, showMonitor: !l.showMonitor }))}
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                layout.showMonitor
                  ? "border-[#34d399]/50 bg-[#1a2230] text-[#34d399]"
                  : "border-[#2a3140] bg-[#141821] text-[#8b949e]"
              }`}
              title="切换监控/进程/笔记栏（边缘可左右拖拽缩放）"
            >
              <Activity className="h-3 w-3" /> 监控
            </button>

            <button
              type="button"
              onClick={() => {
                setDrawerTab("snippets");
                setLayout((l) => ({
                  ...l,
                  showDrawer: l.showDrawer && drawerTab === "snippets" ? false : true,
                }));
              }}
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                layout.showDrawer && drawerTab === "snippets"
                  ? "border-[#34d399]/50 bg-[#1a2230] text-[#34d399]"
                  : "border-[#2a3140] bg-[#141821] text-[#8b949e]"
              }`}
              title="命令片段与广播"
            >
              <Code2 className="h-3 w-3" /> 片段
            </button>

            {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setDrawerTab("tunnels");
                setLayout((l) => ({
                  ...l,
                  showDrawer: l.showDrawer && drawerTab === "tunnels" ? false : true,
                }));
              }}
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                layout.showDrawer && drawerTab === "tunnels"
                  ? "border-[#38bdf8]/50 bg-[#1a2230] text-[#38bdf8]"
                  : "border-[#2a3140] bg-[#141821] text-[#8b949e]"
              }`}
              title="SSH 端口转发隧道（仅管理员）"
            >
              <ArrowRightLeft className="h-3 w-3" /> 隧道
            </button>
            )}

            <button
              type="button"
              onClick={saveLayoutPreset}
              className="rounded border border-[#2a3140] bg-[#141821] p-1 text-[#8b949e] hover:border-[#34d399] hover:text-[#34d399]"
              title="保存当前布局与拖拽尺寸"
            >
              <Save className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setShowAppearance(true)}
              className="rounded border border-[#2a3140] bg-[#141821] p-1 text-[#8b949e] hover:border-[#38bdf8] hover:text-[#38bdf8]"
              title="终端主题与外观设置"
            >
              <Palette className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setShowLockSettings(true)}
              className="rounded border border-[#2a3140] bg-[#141821] p-1 text-[#8b949e] hover:border-[#fbbf24] hover:text-[#fbbf24]"
              title="应用安全锁设置"
            >
              <Shield className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setLocked(true)}
              className="rounded border border-[#2a3140] bg-[#141821] p-1 text-[#8b949e] hover:border-[#fbbf24] hover:text-[#fbbf24]"
              title="立即锁定工作台"
            >
              <Lock className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setImmersive((v) => !v)}
              className="rounded border border-[#2a3140] bg-[#141821] p-1 text-[#8b949e] hover:border-[#e6edf3] hover:text-[#e6edf3]"
              title={immersive ? "退出全屏沉浸模式 (Esc)" : "进入全屏沉浸模式"}
            >
              {immersive ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* Main 3-Column Resizable Workbench Body */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left: Resizable Native SFTP Dual-Pane File Manager */}
          {layout.showSftp && isActiveRemote && activeTab && (
            <>
              <div
                style={{ width: `${layout.sftpWidth}px` }}
                className="h-full shrink-0 overflow-hidden"
              >
                <SftpDualPane key={activeTab.deviceId} deviceId={activeTab.deviceId} allowLocalDual={isAdmin} onToast={showToast} />
              </div>
              <div
                onMouseDown={(e) => beginDrag("sftp", e)}
                onDoubleClick={() => setLayout((l) => ({ ...l, sftpWidth: 320 }))}
                title="左右拖动调整 SFTP 宽度（双击恢复默认）"
                className={`w-1.5 shrink-0 cursor-col-resize border-x border-[#222834] transition-colors ${
                  dragging === "sftp"
                    ? "bg-[#34d399]"
                    : "bg-[#131720] hover:bg-[#34d399]/60"
                }`}
              />
            </>
          )}

          {/* Center: Resizable Terminal Split Container + Resizable Bottom Drawer */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {/* Split-Screen Terminals */}
            <div
              ref={splitContainerRef}
              className={`relative flex min-h-0 flex-1 overflow-hidden ${
                layout.splitMode === "vertical" ? "flex-col" : "flex-row"
              }`}
            >
              {tabs.map((t) => {
                const isPrimary = activeTab?.key === t.key;
                const isSecond = secondaryTab?.key === t.key;
                const visible = isPrimary || isSecond;

                const style: React.CSSProperties | undefined =
                  visible && layout.splitMode !== "single" && secondaryTab
                    ? layout.splitMode === "horizontal"
                      ? {
                          width: `${isPrimary ? layout.splitRatio : 100 - layout.splitRatio}%`,
                        }
                      : {
                          height: `${isPrimary ? layout.splitRatio : 100 - layout.splitRatio}%`,
                        }
                    : undefined;

                return (
                  <div
                    key={t.key}
                    style={style}
                    className={`${
                      visible
                        ? layout.splitMode === "single" || !secondaryTab
                          ? "flex h-full w-full flex-col"
                          : layout.splitMode === "horizontal"
                          ? "flex h-full shrink-0 flex-col"
                          : "flex w-full shrink-0 flex-col"
                        : "hidden"
                    }`}
                  >
                    <XtermPane
                      sessionKey={t.key}
                      deviceId={t.deviceId}
                      title={t.title}
                      localShell={t.localShell}
                      appearance={appearance}
                      keepAliveMin={layout.keepAliveMin}
                      onChangeKeepAlive={(m) =>
                        setLayout((l) => ({ ...l, keepAliveMin: m }))
                      }
                      onRegisterSender={registerSender}
                      onToast={showToast}
                    />
                  </div>
                );
              })}

              {/* Draggable Split Divider when 2 split panes are visible */}
              {layout.splitMode !== "single" && secondaryTab && (
                <div
                  onMouseDown={(e) =>
                    beginDrag(layout.splitMode === "horizontal" ? "split-h" : "split-v", e)
                  }
                  onDoubleClick={() => setLayout((l) => ({ ...l, splitRatio: 50 }))}
                  title="拖动调整分屏比例（双击恢复 50/50）"
                  style={
                    layout.splitMode === "horizontal"
                      ? { left: `calc(${layout.splitRatio}% - 3px)` }
                      : { top: `calc(${layout.splitRatio}% - 3px)` }
                  }
                  className={`absolute z-20 transition-colors ${
                    layout.splitMode === "horizontal"
                      ? "inset-y-0 w-1.5 cursor-col-resize"
                      : "inset-x-0 h-1.5 cursor-row-resize"
                  } ${
                    dragging === "split-h" || dragging === "split-v"
                      ? "bg-[#34d399]"
                      : "bg-[#222834]/80 hover:bg-[#34d399]/70"
                  }`}
                />
              )}

              {layout.splitMode !== "single" && !secondaryTab && (
                <div className="flex flex-1 flex-col items-center justify-center border-l border-[#222834] bg-[#0c0f14] p-4 text-center text-xs text-[#8b949e]">
                  <LayoutGrid className="mb-2 h-6 w-6 opacity-50" />
                  <p>分屏副窗口待命：请点击左上角「+ SSH」{isAdmin ? "或「+ 本机」" : ""}再打开一个会话标签</p>
                </div>
              )}
            </div>

            {/* Resizable Bottom Drawer: Snippets & SSH Tunnels */}
            {layout.showDrawer && (
              <>
                <div
                  onMouseDown={(e) => beginDrag("drawer", e)}
                  onDoubleClick={() => setLayout((l) => ({ ...l, drawerHeight: 240 }))}
                  title="上下拖动调整底部面板高度（双击恢复默认）"
                  className={`h-1.5 shrink-0 cursor-row-resize border-y border-[#222834] transition-colors ${
                    dragging === "drawer"
                      ? "bg-[#34d399]"
                      : "bg-[#131720] hover:bg-[#34d399]/60"
                  }`}
                />
                <div
                  style={{ height: `${layout.drawerHeight}px` }}
                  className="shrink-0 overflow-hidden"
                >
                  <TunnelAndSnippetDrawer
                    key={drawerTab}
                    deviceId={activeTab?.deviceId || 0}
                    defaultTab={isAdmin ? drawerTab : "snippets"}
                    allowTunnels={isAdmin}
                    onClose={() => setLayout((l) => ({ ...l, showDrawer: false }))}
                    onSendActive={sendToActive}
                    onBroadcastAll={broadcastAll}
                    onToast={showToast}
                  />
                </div>
              </>
            )}
          </div>

          {/* Right: Resizable Realtime Monitor + Process Manager + Device Notes */}
          {layout.showMonitor && isActiveRemote && activeTab && (
            <>
              <div
                onMouseDown={(e) => beginDrag("monitor", e)}
                onDoubleClick={() => setLayout((l) => ({ ...l, monitorWidth: 300 }))}
                title="左右拖动调整监控面板宽度（双击恢复默认）"
                className={`w-1.5 shrink-0 cursor-col-resize border-x border-[#222834] transition-colors ${
                  dragging === "monitor"
                    ? "bg-[#34d399]"
                    : "bg-[#131720] hover:bg-[#34d399]/60"
                }`}
              />
              <div
                style={{ width: `${layout.monitorWidth}px` }}
                className="h-full shrink-0 overflow-hidden"
              >
                <MonitorAndProcPane
                  key={activeTab.deviceId}
                  deviceId={activeTab.deviceId}
                  host={activeTab.host}
                  initialNotes={activeTab.notesMd}
                  onNotesSaved={(md) =>
                    setTabs((prev) =>
                      prev.map((t) => (t.deviceId === activeTab.deviceId ? { ...t, notesMd: md } : t))
                    )
                  }
                  onToast={showToast}
                />
              </div>
            </>
          )}
        </div>

        {/* Terminal Appearance Settings Modal */}
        {showAppearance && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
            <div className="dark-surface w-full max-w-lg rounded-xl border border-[#2a3140] bg-[#131720] p-5 text-[#e6edf3] shadow-2xl">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Palette className="h-4 w-4 text-[#38bdf8]" />
                  <h3 className="text-sm font-bold">终端配色方案与外观自定义</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAppearance(false)}
                  className="text-[#8b949e] hover:text-[#e6edf3]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 space-y-4">
                <div>
                  <div className="mb-2 text-xs text-[#8b949e]">终端配色主题 (8 套内置)</div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {TERM_THEMES.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => saveAppearance({ ...appearance, themeId: preset.id })}
                        className={`rounded-lg border p-2 text-left transition ${
                          appearance.themeId === preset.id
                            ? "border-[#34d399] ring-1 ring-[#34d399]"
                            : "border-[#2a3140] hover:border-[#4b5563]"
                        }`}
                        style={{ backgroundColor: preset.theme.background }}
                      >
                        <div
                          className="truncate text-[11px] font-semibold"
                          style={{ color: preset.theme.foreground }}
                        >
                          {preset.label}
                        </div>
                        <div className="mt-1.5 flex gap-1">
                          {["red", "green", "yellow", "blue", "cyan"].map((c) => (
                            <span
                              key={c}
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: preset.theme[c] }}
                            />
                          ))}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="text-xs text-[#c9d1d9]">
                    字号: <span className="font-mono text-[#34d399]">{appearance.fontSize}px</span>
                    <input
                      type="range"
                      min={11}
                      max={20}
                      value={appearance.fontSize}
                      onChange={(e) =>
                        saveAppearance({ ...appearance, fontSize: Number(e.target.value) })
                      }
                      className="mt-1 w-full accent-emerald-500"
                    />
                  </label>
                  <label className="text-xs text-[#c9d1d9]">
                    行高:{" "}
                    <span className="font-mono text-[#34d399]">
                      {appearance.lineHeight.toFixed(1)}
                    </span>
                    <input
                      type="range"
                      min={1.0}
                      max={1.8}
                      step={0.1}
                      value={appearance.lineHeight}
                      onChange={(e) =>
                        saveAppearance({ ...appearance, lineHeight: Number(e.target.value) })
                      }
                      className="mt-1 w-full accent-emerald-500"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="mb-1 text-xs text-[#8b949e]">光标样式</div>
                    <div className="flex gap-1.5">
                      {(["bar", "block", "underline"] as const).map((cs) => (
                        <button
                          key={cs}
                          type="button"
                          onClick={() => saveAppearance({ ...appearance, cursorStyle: cs })}
                          className={`rounded border px-2.5 py-1 text-xs ${
                            appearance.cursorStyle === cs
                              ? "border-[#34d399] bg-[#1a2230] text-[#34d399]"
                              : "border-[#2a3140] text-[#8b949e]"
                          }`}
                        >
                          {cs === "bar" ? "竖线" : cs === "block" ? "方块" : "下划线"}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-1.5 pt-1 text-xs text-[#c9d1d9]">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={appearance.cursorBlink}
                        onChange={(e) =>
                          saveAppearance({ ...appearance, cursorBlink: e.target.checked })
                        }
                      />
                      光标闪烁
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={appearance.colorizeLogs}
                        onChange={(e) =>
                          saveAppearance({ ...appearance, colorizeLogs: e.target.checked })
                        }
                      />
                      智能日志关键字高亮 (ERROR/WARN/IP)
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={appearance.autoReconnect}
                        onChange={(e) =>
                          saveAppearance({ ...appearance, autoReconnect: e.target.checked })
                        }
                      />
                      网络波动自动重连
                    </label>
                  </div>
                </div>
              </div>

              <div className="mt-5 flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowAppearance(false)}
                  className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  完成
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Security App Lock Overlay & Settings */}
        <SecurityLockOverlay
          locked={locked}
          onUnlock={() => setLocked(false)}
          onLockNow={() => setLocked(true)}
          showSettings={showLockSettings}
          onCloseSettings={() => setShowLockSettings(false)}
          onToast={showToast}
        />
      </div>

      {/* Bottom Workbench Overall Height Drag Handle */}
      {!immersive && (
        <div
          onMouseDown={(e) => beginDrag("workbench", e)}
          onDoubleClick={() => setLayout((l) => ({ ...l, workbenchHeight: 0 }))}
          title="上下拖动放大/缩小整个 SSH 工作台高度（双击恢复自适应窗口）"
          className={`mt-1 flex h-3 cursor-row-resize items-center justify-center rounded-b-lg transition-colors ${
            dragging === "workbench"
              ? "bg-[var(--accent)]/40 text-[var(--accent)]"
              : "bg-transparent text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--accent)]"
          }`}
        >
          <GripHorizontal className="h-3.5 w-3.5" />
        </div>
      )}
    </div>
  );
}
