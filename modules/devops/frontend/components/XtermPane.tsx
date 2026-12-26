"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Clock, PowerOff, RefreshCw, Search, Sparkles, Terminal as TerminalIcon, X } from "lucide-react";
import { API_BASE, apiFetch, getToken } from "@/lib/api";
import "@xterm/xterm/css/xterm.css";

export interface TermThemePreset {
  id: string;
  label: string;
  theme: Record<string, string>;
}

export const TERM_THEMES: TermThemePreset[] = [
  {
    id: "night-2024",
    label: "Night 2024",
    theme: {
      background: "#0c0f14",
      foreground: "#e6edf3",
      cursor: "#34d399",
      selectionBackground: "rgba(56, 189, 248, 0.3)",
      black: "#1e2430",
      red: "#f87171",
      green: "#34d399",
      yellow: "#fbbf24",
      blue: "#60a5fa",
      magenta: "#c084fc",
      cyan: "#22d3ee",
      white: "#e2e8f0",
    },
  },
  {
    id: "adventure-time",
    label: "AdventureTime",
    theme: {
      background: "#1f1d45",
      foreground: "#f8dcc0",
      cursor: "#efbf38",
      selectionBackground: "rgba(112, 107, 78, 0.45)",
      black: "#050404",
      red: "#bd0013",
      green: "#4ab118",
      yellow: "#e7741e",
      blue: "#0f4ac6",
      magenta: "#665993",
      cyan: "#70a598",
      white: "#f8dcc0",
    },
  },
  {
    id: "afterglow",
    label: "Afterglow",
    theme: {
      background: "#212121",
      foreground: "#d0d0d0",
      cursor: "#d0d0d0",
      selectionBackground: "rgba(165, 194, 97, 0.25)",
      black: "#151515",
      red: "#ac4142",
      green: "#7e8e50",
      yellow: "#e5b567",
      blue: "#6c99bb",
      magenta: "#9f4e85",
      cyan: "#7dd6cf",
      white: "#d0d0d0",
    },
  },
  {
    id: "dracula",
    label: "Dracula",
    theme: {
      background: "#1e1f29",
      foreground: "#f8f8f2",
      cursor: "#50fa7b",
      selectionBackground: "rgba(68, 71, 90, 0.65)",
      black: "#21222c",
      red: "#ff5555",
      green: "#50fa7b",
      yellow: "#f1fa8c",
      blue: "#bd93f9",
      magenta: "#ff79c6",
      cyan: "#8be9fd",
      white: "#f8f8f2",
    },
  },
  {
    id: "tokyo-night",
    label: "Tokyo Night",
    theme: {
      background: "#1a1b26",
      foreground: "#c0caf5",
      cursor: "#7aa2f7",
      selectionBackground: "rgba(122, 162, 247, 0.28)",
      black: "#15161e",
      red: "#f7768e",
      green: "#9ece6a",
      yellow: "#e0af68",
      blue: "#7aa2f7",
      magenta: "#bb9af7",
      cyan: "#7dcfff",
      white: "#a9b1d6",
    },
  },
  {
    id: "solarized-dark",
    label: "Solarized Dark",
    theme: {
      background: "#002b36",
      foreground: "#93a1a1",
      cursor: "#2aa198",
      selectionBackground: "rgba(38, 139, 210, 0.3)",
      black: "#073642",
      red: "#dc322f",
      green: "#859900",
      yellow: "#b58900",
      blue: "#268bd2",
      magenta: "#d33682",
      cyan: "#2aa198",
      white: "#eee8d5",
    },
  },
  {
    id: "one-dark",
    label: "One Dark",
    theme: {
      background: "#1e2127",
      foreground: "#abb2bf",
      cursor: "#528bff",
      selectionBackground: "rgba(82, 139, 255, 0.28)",
      black: "#282c34",
      red: "#e06c75",
      green: "#98c379",
      yellow: "#e5c07b",
      blue: "#61afef",
      magenta: "#c678dd",
      cyan: "#56b6c2",
      white: "#dcdfe4",
    },
  },
  {
    id: "github-light",
    label: "GitHub Light",
    theme: {
      background: "#ffffff",
      foreground: "#24292f",
      cursor: "#0969da",
      selectionBackground: "rgba(9, 105, 218, 0.18)",
      black: "#24292f",
      red: "#cf222e",
      green: "#116329",
      yellow: "#9a6700",
      blue: "#0969da",
      magenta: "#8250df",
      cyan: "#1b7c83",
      white: "#6e7781",
    },
  },
];

export interface TermAppearance {
  themeId: string;
  fontSize: number;
  lineHeight: number;
  cursorStyle: "block" | "underline" | "bar";
  cursorBlink: boolean;
  fontFamily: string;
  colorizeLogs: boolean;
  autoReconnect: boolean;
}

export const DEFAULT_TERM_APPEARANCE: TermAppearance = {
  themeId: "night-2024",
  fontSize: 13,
  lineHeight: 1.3,
  cursorStyle: "bar",
  cursorBlink: true,
  fontFamily: 'Consolas, "Cascadia Code", "JetBrains Mono", Menlo, monospace',
  colorizeLogs: false,
  autoReconnect: true,
};

function colorizeOutput(chunk: string): string {
  // Only highlight plain log keywords when chunk doesn't already carry heavy ANSI control sequences
  if (chunk.includes("\x1b[")) return chunk;
  return chunk
    .replace(/\b(ERROR|FATAL|CRITICAL|FAILED|Exception)\b/g, "\x1b[1;31m$1\x1b[0m")
    .replace(/\b(WARN|WARNING)\b/g, "\x1b[1;33m$1\x1b[0m")
    .replace(/\b(INFO|OK|SUCCESS|READY|ACTIVE)\b/g, "\x1b[1;32m$1\x1b[0m")
    .replace(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/g, "\x1b[36m$1\x1b[0m");
}

export interface XtermPaneProps {
  sessionKey: string;
  deviceId: number; // 0 = Local Terminal
  title: string;
  localShell?: string; // powershell | cmd | wsl | bash
  appearance: TermAppearance;
  keepAliveMin: number;
  onChangeKeepAlive: (m: number) => void;
  onRegisterSender?: (key: string, fn: ((cmd: string) => void) | null) => void;
  onToast?: (msg: string) => void;
}

export function XtermPane({
  sessionKey,
  deviceId,
  title,
  localShell = "default",
  appearance,
  keepAliveMin,
  onChangeKeepAlive,
  onRegisterSender,
  onToast,
}: XtermPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const termRef = useRef<import("@xterm/xterm").Terminal | null>(null);
  const fitRef = useRef<import("@xterm/addon-fit").FitAddon | null>(null);
  const searchRef = useRef<import("@xterm/addon-search").SearchAddon | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const manualClosedRef = useRef(false);

  const [connected, setConnected] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const keepAliveRef = useRef(keepAliveMin);
  keepAliveRef.current = keepAliveMin;
  const colorizeRef = useRef(appearance.colorizeLogs);
  colorizeRef.current = appearance.colorizeLogs;
  const autoReconnectRef = useRef(appearance.autoReconnect);
  autoReconnectRef.current = appearance.autoReconnect;

  const isLocal = deviceId === 0;

  const openWS = useCallback(
    (forceFresh = false) => {
      const token = getToken();
      if (!token) return;
      manualClosedRef.current = false;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (wsRef.current) {
        const old = wsRef.current;
        wsRef.current = null;
        old.onopen = null;
        old.onmessage = null;
        old.onclose = null;
        old.onerror = null;
        old.close();
      }

      const wsBase = API_BASE
        ? API_BASE.replace(/^http/, "ws")
        : typeof window !== "undefined"
        ? window.location.origin.replace(/^http/, "ws")
        : "ws://localhost:8080";
      const url = isLocal
        ? `${wsBase}/api/devops/local/ws/terminal?token=${encodeURIComponent(
            token
          )}&shell=${encodeURIComponent(localShell)}`
        : `${wsBase}/api/devops/devices/${deviceId}/ws/terminal?token=${encodeURIComponent(
            token
          )}&keepalive=${keepAliveRef.current}${forceFresh ? "&fresh=1" : ""}`;

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (wsRef.current !== ws) return;
        setConnected(true);
        const t = termRef.current;
        if (t && fitRef.current) {
          fitRef.current.fit();
          ws.send(JSON.stringify({ type: "resize", cols: t.cols, rows: t.rows }));
        }
      };

      ws.onmessage = (ev) => {
        if (wsRef.current !== ws) return;
        const text = String(ev.data);
        termRef.current?.write(colorizeRef.current ? colorizeOutput(text) : text);
      };

      ws.onclose = () => {
        if (wsRef.current !== ws) return;
        wsRef.current = null;
        setConnected(false);
        if (!manualClosedRef.current && autoReconnectRef.current && !isLocal) {
          termRef.current?.writeln("\r\n\x1b[33m[连接中断，3 秒后自动尝试重连...]\x1b[0m");
          reconnectTimerRef.current = setTimeout(() => {
            if (!manualClosedRef.current) openWS(false);
          }, 3000);
        }
      };

      ws.onerror = () => {
        if (wsRef.current !== ws) return;
        setConnected(false);
      };
    },
    [deviceId, isLocal, localShell]
  );

  // Boot xterm.js dynamically (client-only)
  useEffect(() => {
    let disposed = false;
    let resizeObs: ResizeObserver | null = null;
    let cleanupContextMenu: (() => void) | null = null;

    async function mount() {
      const [{ Terminal }, { FitAddon }, { WebLinksAddon }, { SearchAddon }] =
        await Promise.all([
          import("@xterm/xterm"),
          import("@xterm/addon-fit"),
          import("@xterm/addon-web-links"),
          import("@xterm/addon-search"),
        ]);

      if (disposed || !containerRef.current) return;

      const themePreset =
        TERM_THEMES.find((t) => t.id === appearance.themeId) || TERM_THEMES[0];

      const term = new Terminal({
        cursorBlink: appearance.cursorBlink,
        cursorStyle: appearance.cursorStyle,
        fontSize: appearance.fontSize,
        lineHeight: appearance.lineHeight,
        fontFamily: appearance.fontFamily,
        scrollback: 5000,
        convertEol: false,
        allowProposedApi: true,
        theme: themePreset.theme,
      });

      const fit = new FitAddon();
      const search = new SearchAddon();
      term.loadAddon(fit);
      term.loadAddon(search);
      term.loadAddon(new WebLinksAddon());
      term.open(containerRef.current);
      fit.fit();

      termRef.current = term;
      fitRef.current = fit;
      searchRef.current = search;

      // Keystrokes -> WebSocket
      term.onData((data) => {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: "input", data }));
        }
      });

      // Selection auto-copy (Xterminal style)
      term.onSelectionChange(() => {
        const sel = term.getSelection();
        if (sel && sel.length > 0) {
          navigator.clipboard?.writeText(sel).catch(() => {});
        }
      });

      // Right-click paste
      const el = containerRef.current;
      const onContextMenu = async (e: MouseEvent) => {
        e.preventDefault();
        try {
          const clip = await navigator.clipboard.readText();
          if (clip && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(JSON.stringify({ type: "input", data: clip }));
          }
        } catch {
          // clipboard permission denied
        }
      };
      el.addEventListener("contextmenu", onContextMenu);
      cleanupContextMenu = () => el.removeEventListener("contextmenu", onContextMenu);

      // Ctrl+F search shortcut inside terminal
      term.attachCustomKeyEventHandler((ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "f") {
          setSearchOpen(true);
          return false;
        }
        return true;
      });

      // Auto-fit on container resize
      resizeObs = new ResizeObserver(() => {
        try {
          fit.fit();
          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
            wsRef.current.send(
              JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows })
            );
          }
        } catch {
          // ignore resize race
        }
      });
      resizeObs.observe(containerRef.current);

      // Register sender for Snippets / Broadcast
      onRegisterSender?.(sessionKey, (cmd: string) => {
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: "input", data: cmd }));
          term.focus();
        }
      });

      openWS(false);
    }

    mount();

    return () => {
      disposed = true;
      manualClosedRef.current = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      onRegisterSender?.(sessionKey, null);
      cleanupContextMenu?.();
      resizeObs?.disconnect();
      if (wsRef.current) {
        const old = wsRef.current;
        wsRef.current = null;
        old.onopen = null;
        old.onmessage = null;
        old.onclose = null;
        old.onerror = null;
        old.close();
      }
      termRef.current?.dispose();
      termRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, deviceId, localShell]);

  // Live update appearance without disconnecting SSH
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const preset =
      TERM_THEMES.find((t) => t.id === appearance.themeId) || TERM_THEMES[0];
    term.options.theme = preset.theme;
    term.options.fontSize = appearance.fontSize;
    term.options.lineHeight = appearance.lineHeight;
    term.options.cursorStyle = appearance.cursorStyle;
    term.options.cursorBlink = appearance.cursorBlink;
    term.options.fontFamily = appearance.fontFamily;
    fitRef.current?.fit();
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
    }
  }, [appearance]);

  async function handleKeepAliveChange(mins: number) {
    onChangeKeepAlive(mins);
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: "keepalive", minutes: mins }));
    }
    if (!isLocal) {
      await apiFetch(`/api/devops/devices/${deviceId}/terminal/keepalive`, {
        method: "POST",
        body: JSON.stringify({ minutes: mins }),
      }).catch(() => {});
    }
  }

  async function handleForceDisconnect() {
    manualClosedRef.current = true;
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    if (!isLocal) {
      await apiFetch(`/api/devops/devices/${deviceId}/terminal/disconnect`, {
        method: "POST",
      }).catch(() => {});
    }
    setConnected(false);
    termRef.current?.writeln("\r\n\x1b[31m[已主动彻底断开后台会话]\x1b[0m");
    onToast?.("已彻底断开 SSH 会话");
  }

  const preset =
    TERM_THEMES.find((t) => t.id === appearance.themeId) || TERM_THEMES[0];

  return (
    <div
      className="dark-surface flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-[#2a313a] shadow-lg"
      style={{ backgroundColor: preset.theme.background }}
    >
      {/* Terminal Top Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[#2a313a] bg-[#1b2028] px-3 py-1.5 text-xs">
        <div className="flex items-center gap-2">
          <TerminalIcon className="h-3.5 w-3.5 text-[#34d399]" />
          <span className="font-semibold text-[#f8fafc]">{title}</span>
          <span
            className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-medium ${
              connected
                ? "bg-[#10b981]/20 text-[#34d399]"
                : "bg-[#f43f5e]/20 text-[#fb7185]"
            }`}
          >
            {connected ? "已连接" : "未连接"}
          </span>
          {appearance.colorizeLogs && (
            <span className="inline-flex items-center gap-0.5 rounded bg-violet-500/20 px-1.5 py-0.5 font-mono text-[10px] text-violet-300">
              <Sparkles className="h-2.5 w-2.5" /> 炫彩
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!isLocal && (
            <label
              className="inline-flex items-center gap-1 rounded border border-[#334155] bg-[#141920] px-2 py-0.5 font-mono text-[11px] text-[#cbd5e1]"
              title="切到其他页面后，SSH 连接在后台持续保持的时间"
            >
              <Clock className="h-3 w-3 text-[#34d399]" />
              <span>保活</span>
              <select
                value={keepAliveMin}
                onChange={(e) => handleKeepAliveChange(Number(e.target.value))}
                className="bg-transparent font-mono text-[11px] font-semibold text-[#34d399] focus:outline-none"
              >
                <option value={0} className="bg-[#141920] text-[#e2e8f0]">关闭</option>
                <option value={5} className="bg-[#141920] text-[#e2e8f0]">5m</option>
                <option value={10} className="bg-[#141920] text-[#e2e8f0]">10m</option>
                <option value={30} className="bg-[#141920] text-[#e2e8f0]">30m</option>
                <option value={60} className="bg-[#141920] text-[#e2e8f0]">60m</option>
                <option value={120} className="bg-[#141920] text-[#e2e8f0]">120m</option>
              </select>
            </label>
          )}
          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            title="搜索终端输出 (Ctrl+F)"
            className="rounded border border-[#334155] bg-[#141920] p-1 text-[#cbd5e1] hover:text-white"
          >
            <Search className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => termRef.current?.clear()}
            className="rounded border border-[#334155] bg-[#141920] px-2 py-0.5 font-mono text-[11px] text-[#cbd5e1] hover:text-white"
          >
            清屏
          </button>
          <button
            type="button"
            onClick={() => openWS(true)}
            title="强制新建全新会话"
            className="inline-flex items-center gap-1 rounded bg-[#10b981]/25 px-2 py-0.5 font-mono text-[11px] font-medium text-[#6ee7b7] hover:bg-[#10b981]/35"
          >
            <RefreshCw className="h-3 w-3" /> 重连
          </button>
          <button
            type="button"
            onClick={handleForceDisconnect}
            title="彻底断开当前会话"
            className="inline-flex items-center gap-1 rounded border border-[#f43f5e]/40 bg-[#f43f5e]/15 px-2 py-0.5 font-mono text-[11px] text-[#fb7185] hover:bg-[#f43f5e]/25"
          >
            <PowerOff className="h-3 w-3" /> 断开
          </button>
        </div>
      </div>

      {/* Inline Search Bar */}
      {searchOpen && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[#2a313a] bg-[#14181f] px-3 py-1.5 text-xs">
          <Search className="h-3.5 w-3.5 text-[#94a3b8]" />
          <input
            autoFocus
            value={searchTerm}
            onChange={(e) => {
              setSearchTerm(e.target.value);
              if (e.target.value) searchRef.current?.findNext(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                if (e.shiftKey) searchRef.current?.findPrevious(searchTerm);
                else searchRef.current?.findNext(searchTerm);
              } else if (e.key === "Escape") {
                setSearchOpen(false);
              }
            }}
            placeholder="搜索终端历史输出 (Enter 下一个 / Shift+Enter 上一个)..."
            className="min-w-0 flex-1 bg-transparent font-mono text-xs text-[#f8fafc] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => searchRef.current?.findPrevious(searchTerm)}
            className="rounded bg-[#222933] px-2 py-0.5 text-[11px] text-[#e2e8f0]"
          >
            上一个
          </button>
          <button
            type="button"
            onClick={() => searchRef.current?.findNext(searchTerm)}
            className="rounded bg-[#222933] px-2 py-0.5 text-[11px] text-[#e2e8f0]"
          >
            下一个
          </button>
          <button
            type="button"
            onClick={() => setSearchOpen(false)}
            className="text-[#94a3b8] hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* xterm.js Canvas Mount */}
      <div
        ref={containerRef}
        className="min-h-0 flex-1 overflow-hidden p-1.5"
        title="提示：鼠标选中文本即自动复制，右键点击直接粘贴"
      />
    </div>
  );
}
