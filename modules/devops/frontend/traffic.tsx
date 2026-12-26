"use client";

import Link from "next/link";
import { FormEvent, Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Ban,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsLeft,
  ChevronsRight,
  CloudDownload,
  Copy,
  Download,
  Filter,
  Globe,
  Laptop,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, formatDate, getToken } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace-context";
import { useDevOpsTopBar } from "./devops-topbar";

interface TrafficLogItem {
  id: number;
  ip: string;
  country_code: string;
  geo_location: string;
  method: string;
  url: string;
  status: number;
  headers: Record<string, string>;
  latency_ms: number;
  created_at: string;
}

interface IPBanItem {
  id: number;
  ip: string;
  reason: string;
  duration_min: number;
  expires_at: string | null;
  created_at: string;
}

interface CollectorSnapshot {
  status: string; // idle | connecting | streaming | stopped | error
  source: string;
  mode: string;
  log_path: string;
  error: string;
}

interface TrafficLogsResp {
  items: TrafficLogItem[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  active_bans_count: number;
  banned_map: Record<string, IPBanItem>;
  collector?: CollectorSnapshot | null;
}

/** Crisp inline SVG flags (works cleanly on Windows where emoji flags render as letters) */
function CountryFlagIcon({ code }: { code: string }) {
  const cc = (code || "").toUpperCase();
  if (cc === "CN") {
    return (
      <svg viewBox="0 0 30 20" className="h-4 w-6 shrink-0 rounded-[2px] shadow-xs" aria-label="中国">
        <rect width="30" height="20" fill="#DE2910" />
        <polygon points="5,2.5 5.9,5.3 8.8,5.3 6.5,7 7.4,9.8 5,8.1 2.6,9.8 3.5,7 1.2,5.3 4.1,5.3" fill="#FFDE00" />
        <circle cx="10.2" cy="2.6" r="0.85" fill="#FFDE00" />
        <circle cx="11.8" cy="4.4" r="0.85" fill="#FFDE00" />
        <circle cx="11.8" cy="6.8" r="0.85" fill="#FFDE00" />
        <circle cx="10.2" cy="8.6" r="0.85" fill="#FFDE00" />
      </svg>
    );
  }
  if (cc === "US") {
    return (
      <svg viewBox="0 0 30 20" className="h-4 w-6 shrink-0 rounded-[2px] shadow-xs" aria-label="美国">
        <rect width="30" height="20" fill="#FFFFFF" />
        {[0, 3.1, 6.2, 9.3, 12.4, 15.5, 18.5].map((y, i) => (
          <rect key={i} y={y} width="30" height="1.6" fill="#B22234" />
        ))}
        <rect width="13" height="10.8" fill="#3C3B6E" />
        <circle cx="3.2" cy="3" r="0.9" fill="#FFFFFF" />
        <circle cx="6.5" cy="3" r="0.9" fill="#FFFFFF" />
        <circle cx="9.8" cy="3" r="0.9" fill="#FFFFFF" />
        <circle cx="4.8" cy="5.5" r="0.9" fill="#FFFFFF" />
        <circle cx="8.2" cy="5.5" r="0.9" fill="#FFFFFF" />
        <circle cx="3.2" cy="8" r="0.9" fill="#FFFFFF" />
        <circle cx="6.5" cy="8" r="0.9" fill="#FFFFFF" />
        <circle cx="9.8" cy="8" r="0.9" fill="#FFFFFF" />
      </svg>
    );
  }
  if (cc === "JP") {
    return (
      <svg viewBox="0 0 30 20" className="h-4 w-6 shrink-0 rounded-[2px] border border-black/15" aria-label="日本">
        <rect width="30" height="20" fill="#FFFFFF" />
        <circle cx="15" cy="10" r="5.5" fill="#BC002D" />
      </svg>
    );
  }
  if (cc === "HK") {
    return (
      <svg viewBox="0 0 30 20" className="h-4 w-6 shrink-0 rounded-[2px] shadow-xs" aria-label="中国香港">
        <rect width="30" height="20" fill="#DE2910" />
        <circle cx="15" cy="10" r="4.2" fill="#FFFFFF" opacity="0.9" />
        <circle cx="15" cy="10" r="1.5" fill="#DE2910" />
      </svg>
    );
  }
  if (cc === "SG") {
    return (
      <svg viewBox="0 0 30 20" className="h-4 w-6 shrink-0 rounded-[2px] border border-black/10" aria-label="新加坡">
        <rect width="30" height="10" fill="#EF3340" />
        <rect y="10" width="30" height="10" fill="#FFFFFF" />
        <circle cx="7" cy="5" r="3" fill="#FFFFFF" />
        <circle cx="8.2" cy="5" r="2.5" fill="#EF3340" />
      </svg>
    );
  }
  if (cc === "DE") {
    return (
      <svg viewBox="0 0 30 20" className="h-4 w-6 shrink-0 rounded-[2px]" aria-label="德国">
        <rect width="30" height="6.7" fill="#000000" />
        <rect y="6.7" width="30" height="6.7" fill="#DD0000" />
        <rect y="13.4" width="30" height="6.6" fill="#FFCE00" />
      </svg>
    );
  }
  if (cc === "FR") {
    return (
      <svg viewBox="0 0 30 20" className="h-4 w-6 shrink-0 rounded-[2px] border border-black/10" aria-label="法国">
        <rect width="10" height="20" fill="#002395" />
        <rect x="10" width="10" height="20" fill="#FFFFFF" />
        <rect x="20" width="10" height="20" fill="#ED2939" />
      </svg>
    );
  }
  if (cc === "KR") {
    return (
      <svg viewBox="0 0 30 20" className="h-4 w-6 shrink-0 rounded-[2px] border border-black/15" aria-label="韩国">
        <rect width="30" height="20" fill="#FFFFFF" />
        <circle cx="15" cy="10" r="4.5" fill="#CD2E3A" />
        <path d="M10.5,10 A4.5,4.5 0 0,0 19.5,10 Z" fill="#0047A0" />
      </svg>
    );
  }
  if (cc === "LOCAL") {
    return (
      <span className="inline-flex h-4 w-6 shrink-0 items-center justify-center rounded-[3px] bg-[var(--accent-soft)] text-[var(--accent)]">
        <Laptop className="h-3 w-3" />
      </span>
    );
  }
  if (cc && cc !== "UN") {
    return (
      <span className="inline-flex h-4 w-6 shrink-0 items-center justify-center rounded-[3px] border border-[var(--border)] bg-[var(--surface-2)] font-mono text-[9px] font-bold text-[var(--text-strong)]">
        {cc.slice(0, 2)}
      </span>
    );
  }
  return (
    <span className="inline-flex h-4 w-6 shrink-0 items-center justify-center rounded-[3px] bg-[var(--surface-2)] text-[var(--muted)]">
      <Globe className="h-3 w-3" />
    </span>
  );
}

function formatGeoDisplay(code: string, geo: string): string {
  const clean = (geo || "未知地区").trim();
  if (code.toUpperCase() === "CN") {
    if (clean.startsWith("中国-")) return clean.slice(2); // "-浙江-湖州" right next to CN flag!
    if (clean === "中国") return "-中国";
  }
  return clean;
}

function statusBadgeClass(code: number): string {
  if (code >= 200 && code < 300) {
    return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30";
  }
  if (code >= 300 && code < 400) {
    return "bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/30";
  }
  if (code >= 400 && code < 500) {
    return "bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30";
  }
  return "bg-rose-500/15 text-rose-700 dark:text-rose-400 border-rose-500/30";
}

function methodBadgeClass(m: string): string {
  switch (m.toUpperCase()) {
    case "GET":
      return "bg-sky-500/15 text-sky-700 dark:text-sky-300";
    case "POST":
      return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300";
    case "PUT":
    case "PATCH":
      return "bg-amber-500/15 text-amber-700 dark:text-amber-300";
    case "DELETE":
      return "bg-rose-500/15 text-rose-700 dark:text-rose-300";
    case "CONN":
      return "bg-purple-500/15 text-purple-700 dark:text-purple-300";
    default:
      return "bg-[var(--surface-2)] text-[var(--muted)]";
  }
}

function formatRemaining(expiresAt: string | null): string {
  if (!expiresAt) return "永久封禁";
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return "即将过期";
  const mins = Math.ceil(ms / 60000);
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `剩余 ${h}h ${m}m`;
  }
  return `剩余 ${mins} 分钟`;
}

export default function DevOpsTrafficPage() {
  useDevOpsTopBar("流量日志");
  const { selectedDevice, showToast, currentUser } = useWorkspace();
  const isLocal = Boolean(selectedDevice.is_local || selectedDevice.id === 0);
  const isAdmin = currentUser?.role === "admin";
  const blockedLocal = isLocal && !isAdmin;
  const targetDeviceId = isLocal ? 0 : selectedDevice.id;

  // Table & pagination state
  const [items, setItems] = useState<TrafficLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalPages, setTotalPages] = useState(1);
  const [jumpInput, setJumpInput] = useState("");
  const [loading, setLoading] = useState(false);

  // Active bans
  const [bannedMap, setBannedMap] = useState<Record<string, IPBanItem>>({});
  const [activeBansCount, setActiveBansCount] = useState(0);
  const [showBansDrawer, setShowBansDrawer] = useState(false);

  // Filter inputs (draft vs applied for 1-click filter)
  const [ipFilter, setIpFilter] = useState("");
  const [geoFilter, setGeoFilter] = useState("");
  const [urlFilter, setUrlFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [methodFilter, setMethodFilter] = useState("ALL");
  const [headerFilter, setHeaderFilter] = useState("");

  // Expanded header details per row ID
  const [expandedRows, setExpandedRows] = useState<Record<number, boolean>>({});
  const [copiedKey, setCopiedKey] = useState("");

  // Multi-IP selection & 1-second live auto-refresh + Remote Live SSH Collector
  const [selectedIps, setSelectedIps] = useState<Record<string, boolean>>({});
  const [liveRefresh, setLiveRefresh] = useState(true);
  const [collectMode, setCollectMode] = useState<"auto" | "conn" | "file">("auto");
  const [customLogPath, setCustomLogPath] = useState("");
  const [appliedLogPath, setAppliedLogPath] = useState("");
  const [collector, setCollector] = useState<CollectorSnapshot | null>(null);
  const fetchingRef = useRef(false);

  // Ban IP modal (supports single or multi-IP separated by newline/comma/space, default 10 minutes)
  const [banModal, setBanModal] = useState<{
    ipsText: string;
    geo?: string;
    durationMin: number;
    reason: string;
  } | null>(null);
  const [banning, setBanning] = useState(false);
  const [syncingRemote, setSyncingRemote] = useState(false);

  const buildQueryParams = useCallback(
    (overrides?: {
      page?: number;
      pageSize?: number;
      ip?: string;
      geo?: string;
      url?: string;
      status?: string;
      method?: string;
      header_q?: string;
    }) => {
      const sp = new URLSearchParams();
      sp.set("device_id", String(targetDeviceId));
      sp.set("page", String(overrides?.page ?? page));
      sp.set("page_size", String(overrides?.pageSize ?? pageSize));
      if (targetDeviceId > 0 && liveRefresh) {
        sp.set("live", "1");
        sp.set("mode", collectMode);
        if (collectMode === "file" && appliedLogPath.trim()) {
          sp.set("log_path", appliedLogPath.trim());
        }
      }
      const vIp = overrides?.ip ?? ipFilter;
      const vGeo = overrides?.geo ?? geoFilter;
      const vUrl = overrides?.url ?? urlFilter;
      const vStatus = overrides?.status ?? statusFilter;
      const vMethod = overrides?.method ?? methodFilter;
      const vHdr = overrides?.header_q ?? headerFilter;
      if (vIp.trim()) sp.set("ip", vIp.trim());
      if (vGeo.trim()) sp.set("geo", vGeo.trim());
      if (vUrl.trim()) sp.set("url", vUrl.trim());
      if (vStatus && vStatus !== "all") sp.set("status", vStatus);
      if (vMethod && vMethod !== "ALL") sp.set("method", vMethod);
      if (vHdr.trim()) sp.set("header_q", vHdr.trim());
      return sp;
    },
    [targetDeviceId, liveRefresh, collectMode, appliedLogPath, page, pageSize, ipFilter, geoFilter, urlFilter, statusFilter, methodFilter, headerFilter]
  );

  const loadLogs = useCallback(
    async (
      overrides?: Parameters<typeof buildQueryParams>[0],
      silent = false
    ) => {
      if (blockedLocal) return;
      if (silent && fetchingRef.current) return;
      fetchingRef.current = true;
      if (!silent) setLoading(true);
      try {
        const sp = buildQueryParams(overrides);
        const res = await apiFetch<TrafficLogsResp>(`/api/devops/traffic/logs?${sp.toString()}`);
        setItems(res.items || []);
        setTotal(res.total || 0);
        setPage(res.page || 1);
        setPageSize(res.page_size || 20);
        setTotalPages(res.total_pages || 1);
        setBannedMap(res.banned_map || {});
        setActiveBansCount(res.active_bans_count || 0);
        setCollector(res.collector ?? null);
      } catch (err) {
        if (!silent) {
          showToast(err instanceof Error ? err.message : "加载流量日志失败");
        }
      } finally {
        fetchingRef.current = false;
        if (!silent) setLoading(false);
      }
    },
    [buildQueryParams, showToast, blockedLocal]
  );

  useEffect(() => {
    if (blockedLocal) return;
    setPage(1);
    setExpandedRows({});
    setSelectedIps({});
    setCollector(null);
    loadLogs({ page: 1 });
    return () => {
      if (targetDeviceId > 0) {
        apiFetch(`/api/devops/traffic/collector/stop?device_id=${targetDeviceId}`, {
          method: "POST",
        }).catch(() => {});
      }
    };
  }, [targetDeviceId, collectMode, appliedLogPath, blockedLocal]); // eslint-disable-line react-hooks/exhaustive-deps

  // 1-second real-time silent polling (automatically drives remote SSH live collector too)
  useEffect(() => {
    if (blockedLocal) return;
    if (!liveRefresh) {
      if (targetDeviceId > 0) {
        apiFetch(`/api/devops/traffic/collector/stop?device_id=${targetDeviceId}`, {
          method: "POST",
        }).catch(() => {});
      }
      return;
    }
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (banModal) return;
      loadLogs(undefined, true);
    }, 1000);
    return () => clearInterval(timer);
  }, [liveRefresh, targetDeviceId, banModal, loadLogs, blockedLocal]);

  function applyFilter(e?: FormEvent) {
    e?.preventDefault();
    setPage(1);
    loadLogs({ page: 1 });
  }

  function resetFilters() {
    setIpFilter("");
    setGeoFilter("");
    setUrlFilter("");
    setStatusFilter("all");
    setMethodFilter("ALL");
    setHeaderFilter("");
    setPage(1);
    loadLogs({
      page: 1,
      ip: "",
      geo: "",
      url: "",
      status: "all",
      method: "ALL",
      header_q: "",
    });
  }

  function handleExport(format: "csv" | "json") {
    const token = getToken() || "";
    const sp = buildQueryParams();
    sp.set("format", format);
    sp.set("token", token);
    window.open(`${API_BASE}/api/devops/traffic/export?${sp.toString()}`, "_blank");
    showToast(`正在导出当前筛选结果 (${format.toUpperCase()})`);
  }

  async function handleClearLogs() {
    if (!window.confirm(`确定清空「${selectedDevice.name}」的所有历史流量日志吗？`)) return;
    try {
      await apiFetch(`/api/devops/traffic/logs?device_id=${targetDeviceId}`, { method: "DELETE" });
      showToast(`已清空 ${selectedDevice.name} 的流量日志`);
      setPage(1);
      loadLogs({ page: 1 });
    } catch (err) {
      showToast(err instanceof Error ? err.message : "清空失败");
    }
  }

  const parsedModalIps = useMemo(() => {
    if (!banModal) return [];
    const set = new Set<string>();
    banModal.ipsText
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((s) => set.add(s));
    return Array.from(set);
  }, [banModal]);

  const selectedIpList = useMemo(
    () => Object.entries(selectedIps).filter(([, v]) => v).map(([ip]) => ip),
    [selectedIps]
  );

  const pageUniqueIps = useMemo(
    () => Array.from(new Set(items.map((it) => it.ip))),
    [items]
  );

  const allPageSelected =
    pageUniqueIps.length > 0 && pageUniqueIps.every((ip) => Boolean(selectedIps[ip]));

  async function handleConfirmBan(e: FormEvent) {
    e.preventDefault();
    if (!banModal || parsedModalIps.length === 0) {
      showToast("请至少输入一个有效 IP 地址");
      return;
    }
    setBanning(true);
    try {
      const durText = banModal.durationMin === 0 ? "永久" : `${banModal.durationMin} 分钟`;
      if (parsedModalIps.length === 1) {
        const res = await apiFetch<{ ok: boolean; remote_msg?: string }>("/api/devops/traffic/bans", {
          method: "POST",
          body: JSON.stringify({
            device_id: targetDeviceId,
            ip: parsedModalIps[0],
            duration_min: banModal.durationMin,
            reason: banModal.reason.trim() || "流量日志一键封禁",
          }),
        });
        showToast(
          `已在 ${selectedDevice.name} 封禁 IP ${parsedModalIps[0]}（时长：${durText}）${res.remote_msg || ""}`
        );
      } else {
        const res = await apiFetch<{
          ok: boolean;
          count: number;
          invalid_ips?: string[];
          remote_msg?: string;
        }>("/api/devops/traffic/bans/batch", {
          method: "POST",
          body: JSON.stringify({
            device_id: targetDeviceId,
            ips: parsedModalIps,
            duration_min: banModal.durationMin,
            reason: banModal.reason.trim() || "流量日志多IP批量封禁",
          }),
        });
        const invNote =
          res.invalid_ips && res.invalid_ips.length > 0
            ? `，已跳过无效项: ${res.invalid_ips.join(",")}`
            : "";
        showToast(
          `已在 ${selectedDevice.name} 批量封禁 ${res.count} 个 IP（时长：${durText}${invNote}）${res.remote_msg || ""}`
        );
      }
      setBanModal(null);
      setSelectedIps({});
      loadLogs();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "封禁失败");
    } finally {
      setBanning(false);
    }
  }

  async function handleUnban(ip: string) {
    try {
      await apiFetch(
        `/api/devops/traffic/bans/${encodeURIComponent(ip)}?device_id=${targetDeviceId}`,
        { method: "DELETE" }
      );
      showToast(`已在 ${selectedDevice.name} 解除 IP ${ip} 的封禁`);
      loadLogs();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "解封失败");
    }
  }

  async function handleSyncRemoteNginx() {
    if (isLocal) return;
    setSyncingRemote(true);
    try {
      const res = await apiFetch<{ imported: number; message?: string }>(
        `/api/devops/traffic/sync-remote/${selectedDevice.id}`,
        { method: "POST" }
      );
      if (res.imported > 0) {
        showToast(`已从 ${selectedDevice.name} 拉取并解析 ${res.imported} 条访问日志`);
        setPage(1);
        loadLogs({ page: 1 });
      } else {
        showToast(res.message || "未读取到新日志");
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "同步远端日志失败");
    } finally {
      setSyncingRemote(false);
    }
  }

  function handleJumpPage(e: FormEvent) {
    e.preventDefault();
    const target = Number(jumpInput);
    if (!Number.isInteger(target) || target < 1 || target > totalPages) {
      showToast(`请输入 1 到 ${totalPages} 之间的有效页码`);
      return;
    }
    setPage(target);
    setJumpInput("");
    loadLogs({ page: target });
  }

  function copyText(key: string, text: string) {
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(""), 1500);
    });
  }

  // Compute smart visible page buttons
  const pageNumbers: (number | "...")[] = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pageNumbers.push(i);
  } else {
    pageNumbers.push(1);
    if (page > 3) pageNumbers.push("...");
    const start = Math.max(2, page - 1);
    const end = Math.min(totalPages - 1, page + 1);
    for (let i = start; i <= end; i++) pageNumbers.push(i);
    if (page < totalPages - 2) pageNumbers.push("...");
    pageNumbers.push(totalPages);
  }

  const activeBansList = Object.values(bannedMap);

  if (blockedLocal) {
    return (
      <div className="mx-auto max-w-2xl rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center shadow-sm">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-sky-500/15 text-sky-500">
          <Activity className="h-7 w-7" />
        </div>
        <h2 className="mt-4 text-lg font-bold text-[var(--text-strong)]">
          请先选择一台远程服务器
        </h2>
        <p className="mt-1.5 text-sm text-[var(--muted)]">
          宿主机本机流量日志与封禁规则仅管理员可见。请前往「设备总览」添加或选择您自己的远程服务器，即可实时采集并分析其独立流量日志。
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

  return (
    <div className="space-y-4">
      {/* Top Header & Global Actions */}
      <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-bold text-[var(--text-strong)]">
                流量日志 · {selectedDevice.name} ({selectedDevice.host})
              </h1>
              <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-xs font-semibold text-[var(--accent-text)]">
                独立机器日志 · 随设备总览联动切换
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[var(--muted)]">
              当前展示「{selectedDevice.name}」的独立全 URL 访问流量与 IP 封禁记录，在「设备总览」切换设备时自动同步切换防火墙与流量日志
            </p>
          </div>
        </div>

        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {/* Left-side buttons: smoothly shift right when the adjacent Live + Sync buttons fuse into one */}
          <button
            type="button"
            onClick={() =>
              setBanModal({
                ipsText: selectedIpList.join("\n"),
                durationMin: 10,
                reason:
                  selectedIpList.length > 0
                    ? `流量日志批量封禁 (${selectedIpList.length} 个 IP)`
                    : "多 IP 手动批量封禁",
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/45 bg-rose-500/12 px-3 py-1.5 text-xs font-semibold text-rose-700 transition-all duration-300 hover:bg-rose-500/20 dark:text-rose-300"
          >
            <Ban className="h-3.5 w-3.5" />
            {selectedIpList.length > 0
              ? `批量封禁已选 (${selectedIpList.length} IP)`
              : "多 IP 封禁"}
          </button>

          <button
            type="button"
            onClick={() => setShowBansDrawer((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-all duration-300 ${
              activeBansCount > 0
                ? "border-rose-500/40 bg-rose-500/12 text-rose-700 hover:bg-rose-500/20 dark:text-rose-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] hover:border-[var(--accent)]"
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            封禁名单 ({activeBansCount})
          </button>

          {/* Adjacent Morphing Fusion Pair: [实时刷新] + [同步 *** 日志] */}
          <div
            className={`inline-flex items-center transition-all duration-300 ease-out ${
              !isLocal && !liveRefresh ? "gap-1.5" : "gap-0"
            }`}
          >
            {/* Primary Live Refresh / Fused Pill */}
            <button
              type="button"
              onClick={() => setLiveRefresh((v) => !v)}
              style={
                liveRefresh
                  ? !isLocal
                    ? {
                        // Blended fusion of Theme Primary (--accent) + Theme Inverse (--accent-inv) in HSL color space
                        background:
                          "linear-gradient(125deg, color-mix(in hsl, var(--accent) 54%, var(--accent-inv)), color-mix(in hsl, var(--accent) 34%, var(--accent-inv)))",
                        borderColor: "color-mix(in hsl, var(--accent) 50%, var(--accent-inv))",
                        color: "#ffffff",
                        boxShadow:
                          "0 3px 14px -2px color-mix(in srgb, color-mix(in hsl, var(--accent) 50%, var(--accent-inv)) 55%, transparent)",
                      }
                    : {
                        background: "var(--accent)",
                        borderColor: "var(--accent)",
                        color: "var(--accent-fg)",
                        boxShadow: "0 2px 10px -2px var(--accent-ring)",
                      }
                  : {
                      background: "color-mix(in srgb, var(--accent) 14%, var(--surface))",
                      borderColor: "var(--accent-ring)",
                      color: "var(--accent-text)",
                    }
              }
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-semibold transition-all duration-300 ease-out hover:brightness-110"
              title={
                liveRefresh
                  ? !isLocal
                    ? `已融合开启 ${selectedDevice.name} 实时同步（1s），点击暂停并拆分为手动同步`
                    : "已开启每秒实时刷新，点击暂停"
                  : "点击开启每秒实时刷新（自动融合远端同步）"
              }
            >
              <span
                className={`h-2 w-2 rounded-full transition-colors duration-300 ${
                  liveRefresh ? "animate-pulse bg-white" : "bg-[var(--accent)] opacity-70"
                }`}
              />
              {liveRefresh ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              <span>
                {liveRefresh
                  ? !isLocal
                    ? `实时同步 ${selectedDevice.name} · 1s`
                    : "实时刷新 1s"
                  : "开启实时刷新"}
              </span>
            </button>

            {/* Remote Manual Sync Button: adjacent on the right when paused, smoothly fuses into Live button when active */}
            {!isLocal && (
              <button
                type="button"
                onClick={handleSyncRemoteNginx}
                disabled={syncingRemote || liveRefresh}
                tabIndex={liveRefresh ? -1 : 0}
                style={{
                  background: "color-mix(in srgb, var(--accent-inv) 14%, var(--surface))",
                  borderColor: liveRefresh ? "transparent" : "var(--accent-inv-ring)",
                  color: "var(--accent-inv)",
                }}
                className={`inline-flex items-center overflow-hidden whitespace-nowrap rounded-lg border text-xs font-semibold transition-all duration-300 ease-out ${
                  liveRefresh
                    ? "pointer-events-none max-w-0 scale-90 border-0 px-0 py-1.5 opacity-0"
                    : "max-w-[220px] scale-100 gap-1.5 px-3 py-1.5 opacity-100 hover:brightness-110 disabled:opacity-60"
                }`}
                title={`手动拉取一次 ${selectedDevice.name} 日志`}
              >
                <CloudDownload
                  className={`h-3.5 w-3.5 shrink-0 ${syncingRemote ? "animate-bounce" : ""}`}
                />
                <span>{syncingRemote ? "拉取中..." : `同步 ${selectedDevice.name} 日志`}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => handleExport("csv")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/12 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
          >
            <Download className="h-3.5 w-3.5" /> 一键导出 CSV
          </button>
          <button
            type="button"
            onClick={() => handleExport("json")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
          >
            JSON
          </button>
          <button
            type="button"
            onClick={() => loadLogs()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
          </button>
          <button
            type="button"
            onClick={handleClearLogs}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--muted)] hover:border-rose-500/50 hover:text-rose-500"
            title="清空日志"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Remote Live Collector Status & Mode Bar */}
      {!isLocal && (
        <div className="glass-card flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-semibold ${
                collector?.status === "streaming"
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                  : collector?.status === "connecting"
                  ? "bg-sky-500/15 text-sky-700 dark:text-sky-400"
                  : collector?.status === "error"
                  ? "bg-rose-500/15 text-rose-700 dark:text-rose-400"
                  : "bg-[var(--surface-2)] text-[var(--muted)]"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  collector?.status === "streaming"
                    ? "animate-pulse bg-emerald-500"
                    : collector?.status === "connecting"
                    ? "animate-ping bg-sky-500"
                    : collector?.status === "error"
                    ? "bg-rose-500"
                    : "bg-slate-400"
                }`}
              />
              {collector?.status === "streaming"
                ? "远端持久 SSH 实时采集中"
                : collector?.status === "connecting"
                ? "正在建立远端 SSH 采集通道..."
                : collector?.status === "error"
                ? "远端采集异常"
                : liveRefresh
                ? "准备拉取远端日志..."
                : "已暂停远端实时采集"}
            </span>
            <span className="font-mono text-[var(--text)]">
              {collector?.error || collector?.source || "自动探测 Web 日志 / 实时入站连接"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[var(--muted)]">采集模式：</span>
            {(
              [
                ["auto", "自动探测"],
                ["conn", "入站连接(ss)"],
                ["file", "自定义日志"],
              ] as const
            ).map(([m, label]) => (
              <button
                key={m}
                type="button"
                onClick={() => setCollectMode(m)}
                className={`rounded-md border px-2 py-1 text-xs font-medium transition ${
                  collectMode === m
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                    : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)]"
                }`}
              >
                {label}
              </button>
            ))}
            {collectMode === "file" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setAppliedLogPath(customLogPath.trim());
                }}
                className="flex items-center gap-1"
              >
                <input
                  value={customLogPath}
                  onChange={(e) => setCustomLogPath(e.target.value)}
                  placeholder="/var/log/nginx/access.log"
                  className="w-52 rounded-md border border-[var(--border)] bg-[var(--input-bg)] px-2 py-1 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="submit"
                  className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-xs font-semibold text-[var(--accent-fg)]"
                >
                  应用
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Active IP Bans Management Drawer */}
      {showBansDrawer && (
        <div className="rounded-2xl border border-rose-500/35 bg-[var(--surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Ban className="h-4 w-4 text-rose-500" />
              <h2 className="text-sm font-bold text-[var(--text-strong)]">
                当前生效封禁 IP 列表（拦截返回 403 Forbidden）
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setBanModal({
                    ipsText: "",
                    durationMin: 10,
                    reason: "手动批量封禁",
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-500"
              >
                <Ban className="h-3 w-3" /> 手动 / 多 IP 封禁
              </button>
              <button
                type="button"
                onClick={() => setShowBansDrawer(false)}
                className="rounded p-1 text-[var(--muted)] hover:text-[var(--text-strong)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {activeBansList.length === 0 ? (
            <p className="mt-3 text-xs text-[var(--muted)]">当前没有正在封禁中的 IP。</p>
          ) : (
            <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {activeBansList.map((b) => (
                <div
                  key={b.ip}
                  className="flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-mono font-bold text-[var(--text-strong)]">{b.ip}</div>
                    <div className="truncate text-[11px] text-[var(--muted)]">
                      {formatRemaining(b.expires_at)} · {b.reason}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleUnban(b.ip)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-500/25 dark:text-emerald-300"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" /> 解封
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* One-Click Filter Bar */}
      <form
        onSubmit={applyFilter}
        className="glass-card space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4"
      >
        {/* Quick status filter pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--muted)]">
            <Filter className="h-3.5 w-3.5" /> 状态快筛：
          </span>
          {[
            { v: "all", label: "全部" },
            { v: "200", label: "200 正常" },
            { v: "2xx", label: "2xx" },
            { v: "3xx", label: "3xx" },
            { v: "403", label: "403 封禁/拒绝" },
            { v: "404", label: "404 未找到" },
            { v: "4xx", label: "4xx 异常" },
            { v: "5xx", label: "5xx 服务端错" },
          ].map((st) => (
            <button
              key={st.v}
              type="button"
              onClick={() => {
                setStatusFilter(st.v);
                setPage(1);
                loadLogs({ page: 1, status: st.v });
              }}
              className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition ${
                statusFilter === st.v
                  ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                  : "bg-[var(--surface-2)] text-[var(--text)] hover:border-[var(--accent)]"
              }`}
            >
              {st.label}
            </button>
          ))}
        </div>

        {/* Multi-field filter row */}
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
          <input
            value={ipFilter}
            onChange={(e) => setIpFilter(e.target.value)}
            placeholder="请求 IP（如 192.168.0.10）"
            className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-1.5 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
          />
          <input
            value={geoFilter}
            onChange={(e) => setGeoFilter(e.target.value)}
            placeholder="物理地址（如 浙江 / 湖州 / CN）"
            className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-1.5 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
          />
          <input
            value={urlFilter}
            onChange={(e) => setUrlFilter(e.target.value)}
            placeholder="完整请求 URL（如 http://localhost:3001/devops/firewall）"
            className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-1.5 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
          />
          <input
            value={headerFilter}
            onChange={(e) => setHeaderFilter(e.target.value)}
            placeholder="请求头关键词（如 Chrome / Mobile）"
            className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-1.5 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
          />
          <select
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value)}
            className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-strong)]"
          >
            <option value="ALL">全部方法</option>
            <option value="GET">GET</option>
            <option value="POST">POST</option>
            <option value="PUT">PUT</option>
            <option value="DELETE">DELETE</option>
          </select>
          <div className="flex items-center gap-1.5">
            <button
              type="submit"
              className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-[var(--accent-fg)] hover:opacity-90"
            >
              <Search className="h-3.5 w-3.5" /> 一键筛选
            </button>
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text)] hover:border-[var(--accent)]"
              title="重置全部筛选条件"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </form>

      {/* Traffic Log Table Card */}
      <div className="glass-card overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
        {/* Table Top Small Record Count Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--surface-2)]/50 px-4 py-2 text-xs text-[var(--muted)]">
          <span>
            共 <strong className="font-mono text-[var(--text-strong)]">{total}</strong> 条记录
            {total > 0 && (
              <span className="ml-2">
                （当前展示第 {(page - 1) * pageSize + 1} - {Math.min(page * pageSize, total)} 条）
              </span>
            )}
          </span>
          <span className="text-[11px]">
            点击任意行「展开详情」可按行查看完整 HTTP 请求头（Header : Value）
          </span>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--surface-2)]/70 text-xs font-semibold text-[var(--muted)]">
              <tr>
                <th className="w-10 px-3 py-3 text-center">
                  <input
                    type="checkbox"
                    checked={allPageSelected}
                    onChange={(e) => {
                      const next = { ...selectedIps };
                      pageUniqueIps.forEach((ip) => {
                        if (e.target.checked) next[ip] = true;
                        else delete next[ip];
                      });
                      setSelectedIps(next);
                    }}
                    title="全选/取消全选本页 IP"
                  />
                </th>
                <th className="px-4 py-3">请求 IP</th>
                <th className="px-4 py-3">IP 物理地址</th>
                <th className="px-4 py-3">请求完整 URL</th>
                <th className="px-4 py-3">访问状态</th>
                <th className="px-4 py-3">请求头 (HTTP Headers)</th>
                <th className="px-4 py-3 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-xs text-[var(--muted)]">
                    {loading ? (
                      "正在读取流量日志..."
                    ) : !isLocal ? (
                      <div className="space-y-2.5">
                        <p>
                          当前设备「{selectedDevice.name}」暂无本地缓存的流量日志。
                        </p>
                        <button
                          type="button"
                          onClick={handleSyncRemoteNginx}
                          disabled={syncingRemote}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-[var(--accent-fg)]"
                        >
                          <CloudDownload className="h-3.5 w-3.5" />
                          {syncingRemote ? "正在同步..." : `立即同步 ${selectedDevice.name} 远端访问日志`}
                        </button>
                      </div>
                    ) : (
                      "暂无匹配的流量访问记录"
                    )}
                  </td>
                </tr>
              ) : (
                items.map((row) => {
                  const isExpanded = Boolean(expandedRows[row.id]);
                  const headerEntries = Object.entries(row.headers || {}).sort(([a], [b]) =>
                    a.localeCompare(b)
                  );
                  const banInfo = bannedMap[row.ip];
                  return (
                    <Fragment key={row.id}>
                      <tr className="transition hover:bg-[var(--surface-2)]/40">
                        {/* 0. Multi-select Checkbox */}
                        <td className="px-3 py-3 text-center align-middle">
                          <input
                            type="checkbox"
                            checked={Boolean(selectedIps[row.ip])}
                            onChange={(e) => {
                              setSelectedIps((prev) => {
                                const next = { ...prev };
                                if (e.target.checked) next[row.ip] = true;
                                else delete next[row.ip];
                                return next;
                              });
                            }}
                          />
                        </td>
                        {/* 1. Request IP */}
                        <td className="px-4 py-3 align-middle">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setIpFilter(row.ip);
                                setPage(1);
                                loadLogs({ page: 1, ip: row.ip });
                              }}
                              title="点击按此 IP 快速筛选"
                              className="font-mono text-[13px] font-bold text-[var(--text-strong)] hover:text-[var(--accent)] hover:underline"
                            >
                              {row.ip}
                            </button>
                            {banInfo && (
                              <span
                                className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-600 dark:text-rose-400"
                                title={formatRemaining(banInfo.expires_at)}
                              >
                                已封禁
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
                            {formatDate(row.created_at)}
                          </div>
                        </td>

                        {/* 2. IP Geo Location with Flag Icon */}
                        <td className="px-4 py-3 align-middle">
                          <div className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-strong)]">
                            <CountryFlagIcon code={row.country_code} />
                            <span>{formatGeoDisplay(row.country_code, row.geo_location)}</span>
                          </div>
                        </td>

                        {/* 3. Full Request URL */}
                        <td className="max-w-[440px] px-4 py-3 align-middle">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-bold ${methodBadgeClass(
                                row.method
                              )}`}
                            >
                              {row.method}
                            </span>
                            <span
                              className="truncate font-mono text-[13px] text-[var(--text-strong)]"
                              title={row.url}
                            >
                              {row.url}
                            </span>
                          </div>
                          {row.latency_ms > 0 && (
                            <div className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">
                              耗时 {row.latency_ms}ms
                            </div>
                          )}
                        </td>

                        {/* 4. Access Status */}
                        <td className="px-4 py-3 align-middle">
                          <span
                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 font-mono text-xs font-bold ${statusBadgeClass(
                              row.status
                            )}`}
                          >
                            {row.status}
                          </span>
                        </td>

                        {/* 5. HTTP Request Headers Preview + Expand Button */}
                        <td className="px-4 py-3 align-middle">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedRows((prev) => ({ ...prev, [row.id]: !prev[row.id] }))
                            }
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                              isExpanded
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-strong)] hover:border-[var(--accent)]"
                            }`}
                          >
                            <span>详情 ({headerEntries.length} 项)</span>
                            {isExpanded ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </td>

                        {/* 6. One-Click Ban / Unban IP */}
                        <td className="px-4 py-3 text-right align-middle">
                          {banInfo ? (
                            <button
                              type="button"
                              onClick={() => handleUnban(row.ip)}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/12 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                            >
                              <ShieldCheck className="h-3.5 w-3.5" /> 解封 IP
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setBanModal({
                                  ipsText: row.ip,
                                  geo: row.geo_location,
                                  durationMin: 10,
                                  reason: `访问 ${row.url} (${row.status})`,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-500/20 dark:text-rose-300"
                            >
                              <Ban className="h-3.5 w-3.5" /> 一键封禁
                            </button>
                          )}
                        </td>
                      </tr>

                      {/* Expanded HTTP Request Headers: Strictly 1 Variable : Value per row */}
                      {isExpanded && (
                        <tr className="bg-[var(--surface-2)]/35">
                          <td colSpan={7} className="px-4 py-3">
                            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                              <div className="mb-2 flex items-center justify-between border-b border-[var(--border)] pb-2">
                                <span className="text-xs font-bold text-[var(--text-strong)]">
                                  HTTP 请求头详情（Request Headers · 共 {headerEntries.length} 个字段）
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    copyText(
                                      `all-${row.id}`,
                                      headerEntries.map(([k, v]) => `${k}: ${v}`).join("\n")
                                    )
                                  }
                                  className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-strong)] hover:border-[var(--accent)]"
                                >
                                  {copiedKey === `all-${row.id}` ? (
                                    <>
                                      <Check className="h-3 w-3 text-emerald-500" /> 已复制全部
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="h-3 w-3" /> 复制全部请求头
                                    </>
                                  )}
                                </button>
                              </div>

                              {headerEntries.length === 0 ? (
                                <div className="py-2 text-xs text-[var(--muted)]">
                                  该记录无请求头字段
                                </div>
                              ) : (
                                <div className="divide-y divide-[var(--border)]/60 font-mono text-xs">
                                  {headerEntries.map(([k, v]) => {
                                    const cKey = `${row.id}-${k}`;
                                    return (
                                      <div
                                        key={k}
                                        className="group flex items-start justify-between gap-3 py-1.5 hover:bg-[var(--surface-2)]/50"
                                      >
                                        <div className="min-w-0 flex-1 break-all">
                                          <span className="font-semibold text-[var(--accent-text)]">
                                            {k}
                                          </span>
                                          <span className="mx-1.5 text-[var(--muted)]">:</span>
                                          <span className="text-[var(--text-strong)]">{v}</span>
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() => copyText(cKey, `${k}: ${v}`)}
                                          className="shrink-0 rounded p-1 text-[var(--muted)] opacity-60 hover:text-[var(--accent)] group-hover:opacity-100"
                                          title="复制该行"
                                        >
                                          {copiedKey === cKey ? (
                                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                                          ) : (
                                            <Copy className="h-3.5 w-3.5" />
                                          )}
                                        </button>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Table Bottom Pagination Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border)] bg-[var(--surface-2)]/40 px-4 py-3 text-xs text-[var(--text)]">
          {/* Page Size Selector + Total Pages */}
          <div className="flex flex-wrap items-center gap-2">
            <span>每页</span>
            <select
              value={pageSize}
              onChange={(e) => {
                const nextSize = Number(e.target.value);
                setPageSize(nextSize);
                setPage(1);
                loadLogs({ page: 1, pageSize: nextSize });
              }}
              className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 font-mono text-xs text-[var(--text-strong)]"
            >
              {[10, 20, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <span>
              条记录，共 <strong className="font-mono text-[var(--text-strong)]">{totalPages}</strong> 页
            </span>
          </div>

          {/* Prev / Page Numbers / Next / Jump To X */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => loadLogs({ page: 1 })}
              className="inline-flex items-center rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs disabled:opacity-40 hover:border-[var(--accent)]"
              title="首页"
            >
              <ChevronsLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => loadLogs({ page: page - 1 })}
              className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs disabled:opacity-40 hover:border-[var(--accent)]"
            >
              <ChevronLeft className="h-3.5 w-3.5" /> 上一页
            </button>

            {pageNumbers.map((pn, idx) =>
              pn === "..." ? (
                <span key={`dots-${idx}`} className="px-1.5 text-[var(--muted)]">
                  ...
                </span>
              ) : (
                <button
                  key={pn}
                  type="button"
                  onClick={() => loadLogs({ page: pn })}
                  className={`min-w-[28px] rounded-md border px-2 py-1 font-mono text-xs font-semibold transition ${
                    pn === page
                      ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                      : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-strong)] hover:border-[var(--accent)]"
                  }`}
                >
                  {pn}
                </button>
              )
            )}

            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => loadLogs({ page: page + 1 })}
              className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs disabled:opacity-40 hover:border-[var(--accent)]"
            >
              下一页 <ChevronRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => loadLogs({ page: totalPages })}
              className="inline-flex items-center rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs disabled:opacity-40 hover:border-[var(--accent)]"
              title="末页"
            >
              <ChevronsRight className="h-3.5 w-3.5" />
            </button>

            {/* Jump to page X */}
            <form onSubmit={handleJumpPage} className="ml-2 flex items-center gap-1.5">
              <span>跳转第</span>
              <input
                type="number"
                min={1}
                max={totalPages}
                value={jumpInput}
                onChange={(e) => setJumpInput(e.target.value)}
                placeholder={String(page)}
                className="w-14 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-center font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
              />
              <span>页</span>
              <button
                type="submit"
                className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--text-strong)] hover:border-[var(--accent)]"
              >
                跳转
              </button>
            </form>
          </div>
        </div>
      </div>

      {/* One-Click Ban IP Modal (Default 10 Minutes + Custom Duration) */}
      {banModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleConfirmBan}
            className="w-full max-w-md rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Ban className="h-4 w-4 text-rose-500" />
                <h3 className="text-sm font-bold text-[var(--text-strong)]">
                  {parsedModalIps.length > 1
                    ? `多 IP 批量封禁（已识别 ${parsedModalIps.length} 个 IP）`
                    : "一键 / 多 IP 封禁"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setBanModal(null)}
                className="text-[var(--muted)] hover:text-[var(--text-strong)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="font-medium text-[var(--muted)]">
                    目标 IP 地址（支持多个，换行 / 逗号 / 空格分隔）
                  </label>
                  <span className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--accent-text)]">
                    共 {parsedModalIps.length} 个 IP
                  </span>
                </div>
                <textarea
                  rows={4}
                  value={banModal.ipsText}
                  onChange={(e) => setBanModal({ ...banModal, ipsText: e.target.value })}
                  required
                  placeholder={"192.168.0.10\n192.168.0.11\n或逗号分隔：10.0.0.1, 10.0.0.2"}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
                />
                {banModal.geo && parsedModalIps.length === 1 && (
                  <p className="mt-1 text-[11px] text-[var(--muted)]">
                    物理归属：{banModal.geo}
                  </p>
                )}
              </div>

              <div>
                <label className="mb-1.5 block font-medium text-[var(--muted)]">
                  封禁时长（分钟，0 表示永久封禁，默认 10 分钟）
                </label>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {[
                    { m: 5, label: "5 分钟" },
                    { m: 10, label: "10 分钟 (默认)" },
                    { m: 30, label: "30 分钟" },
                    { m: 60, label: "1 小时" },
                    { m: 1440, label: "24 小时" },
                    { m: 0, label: "永久" },
                  ].map((opt) => (
                    <button
                      key={opt.m}
                      type="button"
                      onClick={() => setBanModal({ ...banModal, durationMin: opt.m })}
                      className={`rounded-md border px-2 py-1 text-xs font-medium transition ${
                        banModal.durationMin === opt.m
                          ? "border-rose-500 bg-rose-500/15 text-rose-600 dark:text-rose-300"
                          : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  min={0}
                  max={525600}
                  value={banModal.durationMin}
                  onChange={(e) =>
                    setBanModal({
                      ...banModal,
                      durationMin: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium text-[var(--muted)]">封禁备注</label>
                <input
                  value={banModal.reason}
                  onChange={(e) => setBanModal({ ...banModal, reason: e.target.value })}
                  placeholder="如：高频扫描 / 异常请求"
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
                />
              </div>

              {!isLocal && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
                  封禁将直接作用于当前选中的远程设备（{selectedDevice.name} / {selectedDevice.host}），自动下发 UFW/iptables 拦截规则并在到期后自动解除。
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setBanModal(null)}
                className="rounded-lg border border-[var(--border)] px-3.5 py-1.5 text-xs text-[var(--muted)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={banning}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-60"
              >
                <Ban className="h-3.5 w-3.5" />
                {banning ? "封禁中..." : "确认封禁"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
