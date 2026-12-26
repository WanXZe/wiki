"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRightLeft,
  Code2,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { apiFetch, formatBytes } from "@/lib/api";

export interface TunnelItem {
  id: number;
  device_id: number;
  name: string;
  mode: "local" | "remote" | "dynamic";
  local_addr: string;
  remote_addr: string;
  auto_start: boolean;
  running: boolean;
  active_conn: number;
  bytes_in: number;
  bytes_out: number;
  last_error: string;
}

export interface SnippetItem {
  id: number;
  title: string;
  group_name: string;
  command: string;
  tags: string;
  is_quick_action: boolean;
}

export function extractSnippetParams(command: string): string[] {
  const regex = /\{\{([a-zA-Z0-9_\u4e00-\u9fa5-]+)\}\}/g;
  const set = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = regex.exec(command)) !== null) {
    set.add(m[1]);
  }
  return Array.from(set);
}

export function fillSnippetParams(command: string, values: Record<string, string>): string {
  return command.replace(/\{\{([a-zA-Z0-9_\u4e00-\u9fa5-]+)\}\}/g, (_, k) => values[k] ?? "");
}

export function TunnelAndSnippetDrawer({
  deviceId,
  defaultTab = "snippets",
  allowTunnels = true,
  onClose,
  onSendActive,
  onBroadcastAll,
  onSnippetsChanged,
  onToast,
}: {
  deviceId: number;
  defaultTab?: "tunnels" | "snippets";
  allowTunnels?: boolean;
  onClose: () => void;
  onSendActive: (cmd: string) => void;
  onBroadcastAll: (cmd: string) => void;
  onSnippetsChanged?: (items: SnippetItem[]) => void;
  onToast?: (msg: string) => void;
}) {
  const [tab, setTab] = useState<"tunnels" | "snippets">(allowTunnels ? defaultTab : "snippets");

  // Tunnels
  const [tunnels, setTunnels] = useState<TunnelItem[]>([]);
  const [showAddTunnel, setShowAddTunnel] = useState(false);
  const [tName, setTName] = useState("");
  const [tMode, setTMode] = useState<"local" | "remote" | "dynamic">("local");
  const [tLocal, setTLocal] = useState("127.0.0.1:13306");
  const [tRemote, setTRemote] = useState("127.0.0.1:3306");
  const [tBusyId, setTBusyId] = useState<number | null>(null);

  // Snippets
  const [snippets, setSnippets] = useState<SnippetItem[]>([]);
  const [snipSearch, setSnipSearch] = useState("");
  const [snipGroup, setSnipGroup] = useState("全部");
  const [showAddSnip, setShowAddSnip] = useState(false);
  const [sTitle, setSTitle] = useState("");
  const [sGroup, setSGroup] = useState("常用运维");
  const [sCommand, setSCommand] = useState("");
  const [sTags, setSTags] = useState("");

  // Param prompt modal
  const [paramModal, setParamModal] = useState<{
    snippet: SnippetItem;
    params: string[];
    values: Record<string, string>;
    broadcast: boolean;
  } | null>(null);

  const loadTunnels = useCallback(async () => {
    if (!deviceId || deviceId <= 0) {
      setTunnels([]);
      return;
    }
    try {
      const data = await apiFetch<{ items: TunnelItem[] }>(
        `/api/devops/tunnels?device_id=${deviceId}`
      );
      setTunnels(data.items || []);
    } catch {
      /* ignore */
    }
  }, [deviceId]);

  const loadSnippets = useCallback(async () => {
    try {
      const data = await apiFetch<{ items: SnippetItem[] }>("/api/devops/snippets");
      const list = data.items || [];
      setSnippets(list);
      onSnippetsChanged?.(list);
    } catch {
      /* ignore */
    }
  }, [onSnippetsChanged]);

  useEffect(() => {
    loadSnippets();
  }, [loadSnippets]);

  useEffect(() => {
    if (!allowTunnels) return;
    loadTunnels();
    const timer = setInterval(() => {
      if (tab === "tunnels" && deviceId > 0) loadTunnels();
    }, 3000);
    return () => clearInterval(timer);
  }, [loadTunnels, tab, deviceId, allowTunnels]);

  async function handleCreateTunnel(e: FormEvent) {
    e.preventDefault();
    if (!deviceId || deviceId <= 0) {
      onToast?.("请先选择一个远程设备再创建隧道");
      return;
    }
    try {
      await apiFetch("/api/devops/tunnels", {
        method: "POST",
        body: JSON.stringify({
          device_id: deviceId,
          name: tName.trim(),
          mode: tMode,
          local_addr: tLocal.trim(),
          remote_addr: tMode === "dynamic" ? "" : tRemote.trim(),
        }),
      });
      setTName("");
      setShowAddTunnel(false);
      onToast?.("隧道规则已添加");
      loadTunnels();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "创建失败");
    }
  }

  async function toggleTunnel(t: TunnelItem) {
    setTBusyId(t.id);
    try {
      await apiFetch(`/api/devops/tunnels/${t.id}/${t.running ? "stop" : "start"}`, {
        method: "POST",
      });
      onToast?.(t.running ? `已停止隧道 ${t.name}` : `隧道 ${t.name} 已启动`);
      await loadTunnels();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "隧道操作失败");
    } finally {
      setTBusyId(null);
    }
  }

  async function removeTunnel(id: number) {
    try {
      await apiFetch(`/api/devops/tunnels/${id}`, { method: "DELETE" });
      loadTunnels();
    } catch {
      /* ignore */
    }
  }

  async function handleCreateSnippet(e: FormEvent) {
    e.preventDefault();
    try {
      await apiFetch("/api/devops/snippets", {
        method: "POST",
        body: JSON.stringify({
          title: sTitle.trim(),
          group_name: sGroup.trim() || "常用运维",
          command: sCommand,
          tags: sTags.trim(),
          is_quick_action: false,
        }),
      });
      setSTitle("");
      setSCommand("");
      setSTags("");
      setShowAddSnip(false);
      onToast?.("命令片段已保存");
      loadSnippets();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "保存失败");
    }
  }

  async function removeSnippet(id: number) {
    try {
      await apiFetch(`/api/devops/snippets/${id}`, { method: "DELETE" });
      loadSnippets();
    } catch {
      /* ignore */
    }
  }

  function triggerSnippet(s: SnippetItem, broadcast: boolean) {
    const params = extractSnippetParams(s.command);
    if (params.length > 0) {
      const init: Record<string, string> = {};
      params.forEach((p) => {
        init[p] = "";
      });
      setParamModal({ snippet: s, params, values: init, broadcast });
      return;
    }
    if (broadcast) {
      onBroadcastAll(s.command + "\r");
    } else {
      onSendActive(s.command + "\r");
    }
  }

  function submitParamModal(e: FormEvent) {
    e.preventDefault();
    if (!paramModal) return;
    const cmd = fillSnippetParams(paramModal.snippet.command, paramModal.values);
    if (paramModal.broadcast) {
      onBroadcastAll(cmd + "\r");
    } else {
      onSendActive(cmd + "\r");
    }
    setParamModal(null);
  }

  const snippetGroups = useMemo(() => {
    const set = new Set<string>(["全部"]);
    snippets.forEach((s) => set.add(s.group_name || "常用运维"));
    return Array.from(set);
  }, [snippets]);

  const filteredSnippets = useMemo(() => {
    const q = snipSearch.trim().toLowerCase();
    return snippets.filter((s) => {
      if (snipGroup !== "全部" && (s.group_name || "常用运维") !== snipGroup) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.command.toLowerCase().includes(q) ||
        s.tags.toLowerCase().includes(q)
      );
    });
  }, [snippets, snipGroup, snipSearch]);

  return (
    <div className="dark-surface flex h-full min-h-0 flex-col border-t border-[#222834] bg-[#0e1117] text-[#e6edf3]">
      {/* Drawer Header */}
      <div className="flex items-center justify-between border-b border-[#222834] bg-[#131720] px-3 py-1.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTab("snippets")}
            className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium ${
              tab === "snippets"
                ? "bg-[#1e2636] text-[#34d399]"
                : "text-[#8b949e] hover:text-[#e6edf3]"
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            命令片段与广播 ({snippets.length})
          </button>
          {allowTunnels && (
            <button
              type="button"
              onClick={() => setTab("tunnels")}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium ${
                tab === "tunnels"
                  ? "bg-[#1e2636] text-[#38bdf8]"
                  : "text-[#8b949e] hover:text-[#e6edf3]"
              }`}
            >
              <ArrowRightLeft className="h-3.5 w-3.5" />
              SSH 端口转发隧道 ({tunnels.filter((t) => t.running).length}/{tunnels.length})
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {tab === "snippets" ? (
            <button
              type="button"
              onClick={() => setShowAddSnip((v) => !v)}
              className="inline-flex items-center gap-1 rounded border border-[#2a3140] bg-[#161b26] px-2 py-1 text-[11px] text-[#34d399] hover:border-[#34d399]"
            >
              <Plus className="h-3 w-3" /> 新建片段
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={loadTunnels}
                className="rounded p-1 text-[#8b949e] hover:bg-[#1f2633] hover:text-[#e6edf3]"
                title="刷新隧道状态"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setShowAddTunnel((v) => !v)}
                disabled={!deviceId || deviceId <= 0}
                className="inline-flex items-center gap-1 rounded border border-[#2a3140] bg-[#161b26] px-2 py-1 text-[11px] text-[#38bdf8] hover:border-[#38bdf8] disabled:opacity-40"
              >
                <Plus className="h-3 w-3" /> 新建隧道
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[#8b949e] hover:bg-[#1f2633] hover:text-[#e6edf3]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Tab 1: Snippets */}
      {tab === "snippets" && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-2.5">
          {showAddSnip ? (
            <form onSubmit={handleCreateSnippet} className="grid gap-2 md:grid-cols-6">
              <input
                value={sTitle}
                onChange={(e) => setSTitle(e.target.value)}
                required
                placeholder="片段标题，如: 重启 Nginx"
                className="rounded border border-[#2a3140] bg-[#0c0f14] px-2.5 py-1.5 text-xs text-[#e6edf3] outline-none focus:border-[#34d399] md:col-span-2"
              />
              <input
                value={sGroup}
                onChange={(e) => setSGroup(e.target.value)}
                placeholder="分组"
                className="rounded border border-[#2a3140] bg-[#0c0f14] px-2.5 py-1.5 text-xs text-[#e6edf3] outline-none focus:border-[#34d399]"
              />
              <input
                value={sTags}
                onChange={(e) => setSTags(e.target.value)}
                placeholder="标签(逗号隔开)"
                className="rounded border border-[#2a3140] bg-[#0c0f14] px-2.5 py-1.5 text-xs text-[#e6edf3] outline-none focus:border-[#34d399] md:col-span-2"
              />
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowAddSnip(false)}
                  className="rounded border border-[#2a3140] px-2.5 py-1 text-xs text-[#8b949e]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="rounded bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-500"
                >
                  保存
                </button>
              </div>
              <input
                value={sCommand}
                onChange={(e) => setSCommand(e.target.value)}
                required
                placeholder="命令内容（支持 {{参数名}} 占位符，例如：tail -n {{lines}} /var/log/{{file}}）"
                className="rounded border border-[#2a3140] bg-[#0c0f14] px-2.5 py-1.5 font-mono text-xs text-[#e6edf3] outline-none focus:border-[#34d399] md:col-span-6"
              />
            </form>
          ) : (
            <>
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <div className="relative w-52">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[#8b949e]" />
                  <input
                    value={snipSearch}
                    onChange={(e) => setSnipSearch(e.target.value)}
                    placeholder="搜索命令 / 标题 / 标签..."
                    className="w-full rounded border border-[#2a3140] bg-[#0c0f14] py-1 pl-7 pr-2 text-xs text-[#e6edf3] outline-none focus:border-[#34d399]"
                  />
                </div>
                <div className="flex flex-wrap gap-1">
                  {snippetGroups.map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setSnipGroup(g)}
                      className={`rounded px-2 py-0.5 text-[11px] ${
                        snipGroup === g
                          ? "bg-[#1e2636] text-[#34d399]"
                          : "text-[#8b949e] hover:bg-[#161b26] hover:text-[#e6edf3]"
                      }`}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid flex-1 gap-2 overflow-y-auto md:grid-cols-2 lg:grid-cols-3">
                {filteredSnippets.map((s) => (
                  <div
                    key={s.id}
                    className="flex flex-col justify-between rounded-lg border border-[#222834] bg-[#131720] p-2"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-[#e6edf3]">
                          {s.title}
                        </span>
                        <span className="rounded bg-[#1e2636] px-1.5 py-0.5 text-[10px] text-[#8b949e]">
                          {s.group_name}
                        </span>
                      </div>
                      <pre className="mt-1 truncate rounded bg-[#0c0f14] px-2 py-1 font-mono text-[11px] text-[#93c5fd]">
                        {s.command}
                      </pre>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => triggerSnippet(s, false)}
                          className="inline-flex items-center gap-1 rounded bg-emerald-600/20 px-2 py-0.5 text-[11px] text-[#34d399] hover:bg-emerald-600/35"
                        >
                          <Send className="h-3 w-3" /> 执行
                        </button>
                        <button
                          type="button"
                          onClick={() => triggerSnippet(s, true)}
                          className="inline-flex items-center gap-1 rounded bg-sky-600/20 px-2 py-0.5 text-[11px] text-[#38bdf8] hover:bg-sky-600/35"
                          title="同时发送到所有已打开的分屏终端"
                        >
                          <Radio className="h-3 w-3" /> 广播全屏
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeSnippet(s.id)}
                        className="rounded p-1 text-[#8b949e] hover:text-red-400"
                        title="删除片段"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {/* Tab 2: SSH Tunnels */}
      {tab === "tunnels" && (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-2.5">
          {!deviceId || deviceId <= 0 ? (
            <div className="flex flex-1 items-center justify-center text-xs text-[#8b949e]">
              SSH 端口转发隧道仅适用于远程 SSH 设备标签页（当前为本地终端）
            </div>
          ) : showAddTunnel ? (
            <form onSubmit={handleCreateTunnel} className="grid gap-2 md:grid-cols-6">
              <input
                value={tName}
                onChange={(e) => setTName(e.target.value)}
                required
                placeholder="隧道名称，如 MySQL 映射"
                className="rounded border border-[#2a3140] bg-[#0c0f14] px-2.5 py-1.5 text-xs text-[#e6edf3] outline-none focus:border-[#38bdf8]"
              />
              <select
                value={tMode}
                onChange={(e) => {
                  const m = e.target.value as "local" | "remote" | "dynamic";
                  setTMode(m);
                  if (m === "dynamic") {
                    setTLocal("127.0.0.1:10808");
                    setTRemote("");
                  } else if (m === "local") {
                    setTLocal("127.0.0.1:13306");
                    setTRemote("127.0.0.1:3306");
                  } else {
                    setTLocal("127.0.0.1:3000");
                    setTRemote("0.0.0.0:18080");
                  }
                }}
                className="rounded border border-[#2a3140] bg-[#0c0f14] px-2 py-1.5 text-xs text-[#e6edf3]"
              >
                <option value="local">本地转发 (-L)</option>
                <option value="remote">远程转发 (-R)</option>
                <option value="dynamic">动态 SOCKS5 (-D)</option>
              </select>
              <input
                value={tLocal}
                onChange={(e) => setTLocal(e.target.value)}
                required
                placeholder={tMode === "dynamic" ? "本地 SOCKS5 监听 127.0.0.1:10808" : "本地地址 127.0.0.1:13306"}
                className="rounded border border-[#2a3140] bg-[#0c0f14] px-2.5 py-1.5 font-mono text-xs text-[#e6edf3] outline-none focus:border-[#38bdf8]"
              />
              {tMode !== "dynamic" ? (
                <input
                  value={tRemote}
                  onChange={(e) => setTRemote(e.target.value)}
                  required
                  placeholder={tMode === "local" ? "远端目标 127.0.0.1:3306" : "远端监听 0.0.0.0:18080"}
                  className="rounded border border-[#2a3140] bg-[#0c0f14] px-2.5 py-1.5 font-mono text-xs text-[#e6edf3] outline-none focus:border-[#38bdf8] md:col-span-2"
                />
              ) : (
                <div className="flex items-center px-2 text-[11px] text-[#8b949e] md:col-span-2">
                  动态模式将在本机启动纯 Go SOCKS5 代理，经由远端 SSH 转发流量
                </div>
              )}
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowAddTunnel(false)}
                  className="rounded border border-[#2a3140] px-2 py-1 text-xs text-[#8b949e]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="rounded bg-sky-600 px-3 py-1 text-xs font-medium text-white hover:bg-sky-500"
                >
                  添加
                </button>
              </div>
            </form>
          ) : tunnels.length === 0 ? (
            <div className="flex flex-1 items-center justify-center text-xs text-[#8b949e]">
              当前设备尚未配置 SSH 隧道，点击右上角「新建隧道」支持 -L 本地 / -R 远程 / -D 动态 SOCKS5
            </div>
          ) : (
            <div className="flex-1 space-y-1.5 overflow-y-auto">
              {tunnels.map((t) => (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#222834] bg-[#131720] px-3 py-2 text-xs"
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        t.running ? "bg-emerald-400" : "bg-slate-600"
                      }`}
                    />
                    <span className="font-semibold text-[#e6edf3]">{t.name}</span>
                    <span className="rounded bg-[#1e2636] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[#38bdf8]">
                      {t.mode === "local" ? "-L 本地" : t.mode === "remote" ? "-R 远程" : "-D SOCKS5"}
                    </span>
                    <span className="font-mono text-[11px] text-[#c9d1d9]">
                      {t.local_addr} {t.mode !== "dynamic" ? `⇄ ${t.remote_addr}` : "(SOCKS5 代理)"}
                    </span>
                  </div>
                  <div className="flex items-center gap-3">
                    {t.running && (
                      <span className="font-mono text-[11px] text-[#34d399]">
                        连接:{t.active_conn} · ↑{formatBytes(t.bytes_out)} ↓{formatBytes(t.bytes_in)}
                      </span>
                    )}
                    {t.last_error && !t.running && (
                      <span className="max-w-xs truncate text-[11px] text-amber-400" title={t.last_error}>
                        {t.last_error}
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={tBusyId === t.id}
                      onClick={() => toggleTunnel(t)}
                      className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${
                        t.running
                          ? "bg-red-500/20 text-red-300 hover:bg-red-500/35"
                          : "bg-emerald-600/25 text-emerald-300 hover:bg-emerald-600/40"
                      }`}
                    >
                      {t.running ? <Square className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                      {t.running ? "停止" : "启动"}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeTunnel(t.id)}
                      className="rounded p-1 text-[#8b949e] hover:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Param Substitution Modal */}
      {paramModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={submitParamModal}
            className="dark-surface w-full max-w-md rounded-xl border border-[#2a3140] bg-[#131720] p-4 text-[#e6edf3] shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">
                填写命令参数 · {paramModal.snippet.title}
              </h3>
              <button
                type="button"
                onClick={() => setParamModal(null)}
                className="text-[#8b949e] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <pre className="mt-2 overflow-x-auto rounded bg-[#0c0f14] p-2 font-mono text-xs text-[#93c5fd]">
              {paramModal.snippet.command}
            </pre>
            <div className="mt-3 space-y-2.5">
              {paramModal.params.map((p) => (
                <div key={p}>
                  <label className="mb-1 block font-mono text-xs text-[#8b949e]">
                    {`{{${p}}}`}
                  </label>
                  <input
                    value={paramModal.values[p] || ""}
                    onChange={(e) =>
                      setParamModal((prev) =>
                        prev
                          ? { ...prev, values: { ...prev.values, [p]: e.target.value } }
                          : null
                      )
                    }
                    required
                    autoFocus={paramModal.params[0] === p}
                    className="w-full rounded border border-[#2a3140] bg-[#0c0f14] px-2.5 py-1.5 font-mono text-xs text-[#e6edf3] outline-none focus:border-[#34d399]"
                  />
                </div>
              ))}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setParamModal(null)}
                className="rounded border border-[#2a3140] px-3 py-1.5 text-xs text-[#8b949e]"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                {paramModal.broadcast ? "广播到全部分屏终端" : "立即执行"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
