"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Cpu,
  FileText,
  HardDrive,
  ListTree,
  MemoryStick,
  Network,
  RefreshCw,
  Save,
  Server,
  Skull,
} from "lucide-react";
import { apiFetch, formatBytes, formatUptime } from "@/lib/api";

interface RemoteMetrics {
  hostname: string;
  host: string;
  os: string;
  platform: string;
  timezone: string;
  uptime_sec: number;
  load_avg: string;
  proc_count: number;
  cpu_cores: number;
  cpu_percent: number;
  cpu_per_core: number[];
  gpu?: {
    available: boolean;
    name: string;
    util_percent: number;
    mem_used_mb: number;
    mem_total_mb: number;
    temp_c: number;
  };
  mem_total_bytes: number;
  mem_used_bytes: number;
  mem_cached_bytes: number;
  mem_free_bytes: number;
  net_up_bps: number;
  net_down_bps: number;
  net_total_sent: number;
  net_total_recv: number;
  disks: { mount: string; fs_type: string; total_bytes: number; used_bytes: number; percent: number }[];
}

interface ProcessItem {
  pid: number;
  user: string;
  cpu_percent: number;
  mem_percent: number;
  rss_kb: number;
  state: string;
  command: string;
}

export function MonitorAndProcPane({
  deviceId,
  host,
  initialNotes = "",
  onNotesSaved,
  onToast,
}: {
  deviceId: number;
  host: string;
  initialNotes?: string;
  onNotesSaved?: (notes: string) => void;
  onToast?: (msg: string) => void;
}) {
  const [tab, setTab] = useState<"monitor" | "procs" | "notes">("monitor");
  const [metrics, setMetrics] = useState<RemoteMetrics | null>(null);
  const [cpuHistory, setCpuHistory] = useState<number[]>([]);

  // Processes
  const [procs, setProcs] = useState<ProcessItem[]>([]);
  const [procSearch, setProcSearch] = useState("");
  const [procSort, setProcSort] = useState<"cpu_percent" | "mem_percent">("cpu_percent");
  const [procLoading, setProcLoading] = useState(false);

  // Device Notes
  const [notes, setNotes] = useState(initialNotes);

  useEffect(() => {
    setNotes(initialNotes);
  }, [initialNotes, deviceId]);

  const loadMetrics = useCallback(async () => {
    if (!deviceId) return;
    try {
      const m = await apiFetch<RemoteMetrics>(`/api/devops/devices/${deviceId}/metrics`);
      setMetrics(m);
      setCpuHistory((prev) => [...prev.slice(-24), m.cpu_percent || 0]);
    } catch {
      // ignore transient error
    }
  }, [deviceId]);

  const loadProcs = useCallback(async () => {
    if (!deviceId) return;
    setProcLoading(true);
    try {
      const res = await apiFetch<{ items: ProcessItem[] }>(
        `/api/devops/devices/${deviceId}/processes`
      );
      setProcs(res.items);
    } catch {
      // ignore
    } finally {
      setProcLoading(false);
    }
  }, [deviceId]);

  useEffect(() => {
    loadMetrics();
    const timer = setInterval(loadMetrics, 5000);
    return () => clearInterval(timer);
  }, [loadMetrics]);

  useEffect(() => {
    if (tab === "procs") loadProcs();
  }, [tab, loadProcs]);

  const filteredProcs = useMemo(() => {
    const q = procSearch.trim().toLowerCase();
    return [...procs]
      .filter(
        (p) =>
          !q ||
          String(p.pid).includes(q) ||
          p.user.toLowerCase().includes(q) ||
          p.command.toLowerCase().includes(q)
      )
      .sort((a, b) => b[procSort] - a[procSort]);
  }, [procs, procSearch, procSort]);

  async function killProc(pid: number, sig: 15 | 9) {
    if (!window.confirm(`确定向进程 PID=${pid} 发送信号 -${sig} 吗？`)) return;
    try {
      await apiFetch(`/api/devops/devices/${deviceId}/processes/kill`, {
        method: "POST",
        body: JSON.stringify({ pid, signal: sig }),
      });
      onToast?.(`已向 PID=${pid} 发送 kill -${sig}`);
      loadProcs();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "结束进程失败");
    }
  }

  async function saveNotes() {
    try {
      await apiFetch(`/api/devops/devices/${deviceId}/notes`, {
        method: "POST",
        body: JSON.stringify({ notes_md: notes }),
      });
      onNotesSaved?.(notes);
      onToast?.("设备运维笔记已保存");
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "保存笔记失败");
    }
  }

  const memTotal = metrics?.mem_total_bytes || 1;
  const memUsedPct = Math.min(100, ((metrics?.mem_used_bytes || 0) * 100) / memTotal);
  const memCachePct = Math.min(
    100 - memUsedPct,
    ((metrics?.mem_cached_bytes || 0) * 100) / memTotal
  );
  const R = 24;
  const C = 2 * Math.PI * R;

  // CPU Sparkline SVG path
  const sparkPoints = cpuHistory
    .map((v, i) => {
      const x = cpuHistory.length > 1 ? (i / (cpuHistory.length - 1)) * 100 : 100;
      const y = 26 - (Math.min(100, Math.max(0, v)) / 100) * 24;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <div className="dark-surface flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-[#2a313a] bg-[#14171c] text-[#e6edf3] shadow-lg">
      {/* Right Pane Tabs */}
      <div className="grid shrink-0 grid-cols-3 border-b border-[#2a313a] bg-[#1b2028] p-1 text-xs">
        {(
          [
            ["monitor", "监控", Activity],
            ["procs", "进程", ListTree],
            ["notes", "笔记", FileText],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex items-center justify-center gap-1 rounded-md py-1 font-medium transition ${
              tab === id
                ? "bg-[#34d399]/20 text-[#34d399]"
                : "text-[#94a3b8] hover:text-white"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* Tab 1: Real-time Monitor */}
      {tab === "monitor" && (
        <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3 text-xs">
          {/* System Info */}
          <div className="rounded-lg border border-[#2a313a] bg-[#1b2028] p-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[#94a3b8]">
                <Server className="h-3.5 w-3.5 text-[#34d399]" /> 系统
              </span>
              <span className="font-mono font-semibold text-[#f8fafc]">{host}</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5 font-mono text-[11px]">
              <span className="rounded bg-[#262e3a] px-2 py-0.5 text-[#6ee7b7]">
                {metrics?.os || "Linux"}
              </span>
              <span className="truncate rounded bg-[#262e3a] px-2 py-0.5 text-[#e2e8f0]">
                {metrics?.platform || "采集中..."}
              </span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-1 font-mono text-[11px] text-[#94a3b8]">
              <span>负载: {metrics?.load_avg || "-"}</span>
              <span className="text-right">进程: {metrics?.proc_count || "-"}</span>
              <span>时区: {metrics?.timezone || "-"}</span>
              <span className="text-right text-[#34d399]">
                运行 {formatUptime(metrics?.uptime_sec || 0)}
              </span>
            </div>
          </div>

          {/* CPU Trend + Per Core */}
          <div className="rounded-lg border border-[#2a313a] bg-[#1b2028] p-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[#94a3b8]">
                <Cpu className="h-3.5 w-3.5 text-[#34d399]" /> CPU
              </span>
              <span className="font-mono font-semibold text-[#34d399]">
                {(metrics?.cpu_percent || 0).toFixed(1)}%
              </span>
            </div>
            {cpuHistory.length > 1 && (
              <svg viewBox="0 0 100 28" className="mt-2 h-7 w-full overflow-visible">
                <polyline
                  fill="none"
                  stroke="#34d399"
                  strokeWidth="1.6"
                  points={sparkPoints}
                />
              </svg>
            )}
            <div className="mt-2 space-y-1.5 font-mono text-[11px]">
              {(metrics?.cpu_per_core || []).slice(0, 8).map((val, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <span className="w-3 text-[#94a3b8]">{idx}</span>
                  <div className="h-1.5 flex-1 overflow-hidden rounded bg-[#2a323e]">
                    <div
                      className="h-full rounded bg-[#34d399] transition-all"
                      style={{ width: `${Math.max(2, Math.min(100, val))}%` }}
                    />
                  </div>
                  <span className="w-10 text-right text-[#e2e8f0]">{val.toFixed(1)}%</span>
                </div>
              ))}
            </div>
          </div>

          {/* GPU if present */}
          {metrics?.gpu?.available && (
            <div className="rounded-lg border border-[#2a313a] bg-[#1b2028] p-3 font-mono text-[11px]">
              <div className="flex items-center justify-between">
                <span className="text-[#c084fc]">GPU · {metrics.gpu.name}</span>
                <span className="font-semibold text-[#e879f9]">
                  {metrics.gpu.util_percent.toFixed(0)}% · {metrics.gpu.temp_c}°C
                </span>
              </div>
              <div className="mt-1.5 text-[#94a3b8]">
                显存: {Math.round(metrics.gpu.mem_used_mb)} / {Math.round(metrics.gpu.mem_total_mb)} MB
              </div>
            </div>
          )}

          {/* Memory Donut */}
          <div className="rounded-lg border border-[#2a313a] bg-[#1b2028] p-3">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[#94a3b8]">
                <MemoryStick className="h-3.5 w-3.5 text-[#34d399]" /> 内存
              </span>
              <span className="rounded bg-[#262e3a] px-2 py-0.5 font-mono text-[11px] text-[#f8fafc]">
                {formatBytes(metrics?.mem_total_bytes || 0)}
              </span>
            </div>
            <div className="mt-2.5 flex items-center gap-3">
              <svg viewBox="0 0 64 64" className="h-14 w-14 shrink-0 -rotate-90">
                <circle cx="32" cy="32" r={R} fill="none" stroke="#2a323e" strokeWidth="7" />
                <circle
                  cx="32"
                  cy="32"
                  r={R}
                  fill="none"
                  stroke="#f43f5e"
                  strokeWidth="7"
                  strokeDasharray={`${(memUsedPct / 100) * C} ${C}`}
                />
                <circle
                  cx="32"
                  cy="32"
                  r={R}
                  fill="none"
                  stroke="#34d399"
                  strokeWidth="7"
                  strokeDasharray={`${(memCachePct / 100) * C} ${C}`}
                  strokeDashoffset={-((memUsedPct / 100) * C)}
                />
              </svg>
              <div className="grid flex-1 grid-cols-3 gap-1 font-mono text-[11px]">
                <div>
                  <div className="text-[#fb7185]">● 已用</div>
                  <div className="mt-0.5 text-[#f8fafc]">
                    {formatBytes(metrics?.mem_used_bytes || 0)}
                  </div>
                </div>
                <div>
                  <div className="text-[#34d399]">● 缓存</div>
                  <div className="mt-0.5 text-[#f8fafc]">
                    {formatBytes(metrics?.mem_cached_bytes || 0)}
                  </div>
                </div>
                <div>
                  <div className="text-[#94a3b8]">● 空闲</div>
                  <div className="mt-0.5 text-[#f8fafc]">
                    {formatBytes(metrics?.mem_free_bytes || 0)}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Network */}
          <div className="rounded-lg border border-[#2a313a] bg-[#1b2028] p-3">
            <div className="flex items-center gap-1.5 text-[#94a3b8]">
              <Network className="h-3.5 w-3.5 text-[#34d399]" /> 网络
            </div>
            <div className="mt-2 grid grid-cols-3 gap-1 font-mono text-[11px]">
              <span className="text-[#94a3b8]">方向</span>
              <span className="text-[#94a3b8]">速度</span>
              <span className="text-right text-[#94a3b8]">累计</span>
              <span className="text-[#34d399]">● 上传</span>
              <span className="text-[#f8fafc]">{formatBytes(metrics?.net_up_bps || 0)}/s</span>
              <span className="text-right text-[#f8fafc]">
                {formatBytes(metrics?.net_total_sent || 0)}
              </span>
              <span className="text-[#38bdf8]">● 下载</span>
              <span className="text-[#f8fafc]">{formatBytes(metrics?.net_down_bps || 0)}/s</span>
              <span className="text-right text-[#f8fafc]">
                {formatBytes(metrics?.net_total_recv || 0)}
              </span>
            </div>
          </div>

          {/* Disks */}
          <div className="rounded-lg border border-[#2a313a] bg-[#1b2028] p-3">
            <div className="flex items-center gap-1.5 text-[#94a3b8]">
              <HardDrive className="h-3.5 w-3.5 text-[#34d399]" /> 磁盘
            </div>
            <div className="mt-2 space-y-2 font-mono text-[11px]">
              {(metrics?.disks || []).slice(0, 4).map((d) => (
                <div key={d.mount}>
                  <div className="flex items-center justify-between text-[#e2e8f0]">
                    <span className="truncate">
                      {d.mount} ({d.fs_type})
                    </span>
                    <span>
                      {formatBytes(d.used_bytes)} / {formatBytes(d.total_bytes)}
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded bg-[#2a323e]">
                    <div
                      className="h-full rounded bg-[#34d399]"
                      style={{ width: `${Math.min(100, d.percent)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Process Manager */}
      {tab === "procs" && (
        <div className="flex min-h-0 flex-1 flex-col p-2.5 text-xs">
          <div className="mb-2 flex items-center gap-1.5">
            <input
              value={procSearch}
              onChange={(e) => setProcSearch(e.target.value)}
              placeholder="搜 PID / 命令..."
              className="min-w-0 flex-1 rounded border border-[#334155] bg-[#0c0f13] px-2 py-1 font-mono text-[11px] text-[#f8fafc] focus:border-[#34d399] focus:outline-none"
            />
            <select
              value={procSort}
              onChange={(e) =>
                setProcSort(e.target.value as "cpu_percent" | "mem_percent")
              }
              className="rounded border border-[#334155] bg-[#0c0f13] px-1.5 py-1 text-[11px] text-[#cbd5e1]"
            >
              <option value="cpu_percent">按 CPU</option>
              <option value="mem_percent">按内存</option>
            </select>
            <button
              type="button"
              onClick={loadProcs}
              className="rounded border border-[#334155] bg-[#1b2028] p-1 text-[#cbd5e1] hover:text-white"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${procLoading ? "animate-spin" : ""}`} />
            </button>
          </div>

          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto font-mono text-[11px]">
            {filteredProcs.slice(0, 60).map((p) => (
              <div
                key={p.pid}
                className="rounded-lg border border-[#2a313a] bg-[#1b2028] p-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#34d399]">PID {p.pid}</span>
                  <span className="text-[#94a3b8]">
                    CPU {p.cpu_percent.toFixed(1)}% · MEM {p.mem_percent.toFixed(1)}%
                  </span>
                </div>
                <p className="mt-1 truncate text-[#e2e8f0]" title={p.command}>
                  {p.command}
                </p>
                <div className="mt-1.5 flex items-center justify-between text-[10px]">
                  <span className="text-[#94a3b8]">user: {p.user}</span>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => killProc(p.pid, 15)}
                      className="rounded bg-amber-500/20 px-1.5 py-0.5 text-amber-300 hover:bg-amber-500/30"
                    >
                      TERM
                    </button>
                    <button
                      type="button"
                      onClick={() => killProc(p.pid, 9)}
                      className="inline-flex items-center gap-0.5 rounded bg-rose-500/20 px-1.5 py-0.5 text-rose-300 hover:bg-rose-500/30"
                    >
                      <Skull className="h-2.5 w-2.5" /> KILL
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab 3: Associated Server Notes */}
      {tab === "notes" && (
        <div className="flex min-h-0 flex-1 flex-col gap-2 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-[#94a3b8]">主机关联运维笔记 (Markdown)</span>
            <button
              type="button"
              onClick={saveNotes}
              className="inline-flex items-center gap-1 rounded bg-[#10b981] px-2.5 py-1 text-[11px] font-semibold text-[#022c22]"
            >
              <Save className="h-3 w-3" /> 保存
            </button>
          </div>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="记录该服务器的部署路径、端口分配、排障备忘..."
            className="min-h-0 flex-1 resize-none rounded-lg border border-[#2a313a] bg-[#0c0f13] p-3 font-mono text-xs leading-relaxed text-[#e6edf3] focus:border-[#34d399] focus:outline-none"
          />
        </div>
      )}
    </div>
  );
}
