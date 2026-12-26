"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  Edit3,
  Flame,
  FolderPlus,
  FolderTree,
  Gauge,
  HardDrive,
  KeyRound,
  MemoryStick,
  Monitor,
  Network,
  Plus,
  RefreshCw,
  Search,
  Server,
  Shield,
  Terminal,
  Trash2,
  Upload,
  Wifi,
  X,
  XCircle,
} from "lucide-react";
import { apiFetch, formatBytes, formatUptime } from "@/lib/api";
import {
  LOCAL_DEVICE,
  useWorkspace,
  type DeviceInfo,
} from "@/lib/workspace-context";
import { useDevOpsTopBar } from "./devops-topbar";
import {
  CredentialVaultView,
  NetworkToolsView,
  type CredentialItem,
} from "./components/VaultAndNetTools";

interface ExtendedDevice extends DeviceInfo {
  group_id?: number;
  credential_id?: number;
  jump_chain_json?: string;
  proxy_json?: string;
  knock_json?: string;
  notes_md?: string;
}

interface AssetGroup {
  id: number;
  parent_id: number;
  name: string;
  sort_order: number;
}

interface InspectItem {
  device_id: number;
  name: string;
  host: string;
  online: boolean;
  latency_ms: number;
  cpu_percent: number;
  mem_percent: number;
  disk_percent: number;
  load_avg: string;
  proc_count: number;
  os_info: string;
  error?: string;
}

interface GPUInfo {
  available: boolean;
  name: string;
  util_percent: number;
  mem_used_mb: number;
  mem_total_mb: number;
  temp_c: number;
}

interface DiskPartition {
  mount: string;
  fs_type: string;
  total_bytes: number;
  used_bytes: number;
  percent: number;
}

interface DeviceMetrics {
  device_id: number;
  device_name: string;
  host: string;
  is_local: boolean;
  hostname: string;
  os: string;
  platform: string;
  arch: string;
  timezone: string;
  uptime_sec: number;
  load_avg?: string;
  proc_count?: number;
  cpu_cores: number;
  cpu_percent: number;
  cpu_per_core: number[];
  gpu: GPUInfo;
  mem_total_bytes: number;
  mem_used_bytes: number;
  mem_cached_bytes: number;
  mem_free_bytes: number;
  mem_percent: number;
  disk_total_bytes: number;
  disk_used_bytes: number;
  disk_percent: number;
  disks: DiskPartition[];
  net_up_bps: number;
  net_down_bps: number;
  net_total_sent: number;
  net_total_recv: number;
}

type MainTab = "assets" | "vault";

export default function DevOpsDevicesPage() {
  useDevOpsTopBar("设备总览与资产中心");
  const { selectedDevice, setSelectedDevice, showToast, currentUser } = useWorkspace();
  const isAdmin = currentUser?.role === "admin";

  const [activeView, setActiveView] = useState<MainTab>("assets");
  const [devices, setDevices] = useState<ExtendedDevice[]>([]);
  const [groups, setGroups] = useState<AssetGroup[]>([]);
  const [credentials, setCredentials] = useState<CredentialItem[]>([]);
  const [metrics, setMetrics] = useState<DeviceMetrics | null>(null);
  const [metricsErr, setMetricsErr] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  // Batch inspection integrated directly into device cards
  const [inspectMap, setInspectMap] = useState<Record<number, InspectItem>>({});
  const [inspecting, setInspecting] = useState(false);
  const [lastInspectAt, setLastInspectAt] = useState("");

  // Filters & search
  const [selectedGroupId, setSelectedGroupId] = useState<number>(-1); // -1 = all, 0 = ungrouped
  const [searchQuery, setSearchQuery] = useState("");
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupParent, setNewGroupParent] = useState(0);
  const [showGroupAdd, setShowGroupAdd] = useState(false);

  // Add/Edit device form
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState(22);
  const [username, setUsername] = useState("root");
  const [groupId, setGroupId] = useState(0);
  const [credentialId, setCredentialId] = useState(0);
  const [authType, setAuthType] = useState<"password" | "key">("password");
  const [password, setPassword] = useState("");
  const [privateKey, setPrivateKey] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [tags, setTags] = useState("");

  // Advanced SSH networking fields
  const [showAdvNet, setShowAdvNet] = useState(false);
  const [jumpIds, setJumpIds] = useState<number[]>([]);
  const [proxyType, setProxyType] = useState<"" | "socks5" | "http">("");
  const [proxyAddr, setProxyAddr] = useState("");
  const [proxyUser, setProxyUser] = useState("");
  const [proxyPass, setProxyPass] = useState("");
  const [knockStr, setKnockStr] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [testingId, setTestingId] = useState<number | null>(null);

  // Batch Import Modal
  const [showImport, setShowImport] = useState(false);
  const [importFormat, setImportFormat] = useState<
    "openssh" | "finalshell" | "xshell" | "putty" | "json"
  >("openssh");
  const [importContent, setImportContent] = useState("");
  const [importGroupId, setImportGroupId] = useState(0);
  const [importing, setImporting] = useState(false);

  const loadAllAssets = useCallback(async () => {
    const [devRes, grpRes, credRes] = await Promise.allSettled([
      apiFetch<{ items: ExtendedDevice[] }>("/api/devops/devices"),
      apiFetch<{ items: AssetGroup[] }>("/api/devops/groups"),
      apiFetch<{ items: CredentialItem[] }>("/api/devops/credentials"),
    ]);
    if (devRes.status === "fulfilled") setDevices(devRes.value.items || []);
    else showToast("加载设备列表失败：" + (devRes.reason instanceof Error ? devRes.reason.message : "网络错误"));
    if (grpRes.status === "fulfilled") setGroups(grpRes.value.items || []);
    if (credRes.status === "fulfilled") setCredentials(credRes.value.items || []);
  }, [showToast]);

  const runBatchInspect = useCallback(async () => {
    setInspecting(true);
    try {
      const data = await apiFetch<{ items: InspectItem[] }>("/api/devops/inspect");
      const nextMap: Record<number, InspectItem> = {};
      (data.items || []).forEach((it) => {
        nextMap[it.device_id] = it;
      });
      setInspectMap(nextMap);
      setLastInspectAt(new Date().toLocaleTimeString("zh-CN"));
    } catch (err) {
      showToast(err instanceof Error ? err.message : "全量巡检失败");
    } finally {
      setInspecting(false);
    }
  }, [showToast]);

  const metricsReqSeqRef = useRef(0);

  const loadMetrics = useCallback(async () => {
    const seq = ++metricsReqSeqRef.current;
    const selectingLocal = Boolean(selectedDevice.is_local || selectedDevice.id === 0);
    if (selectingLocal && !isAdmin) {
      setMetrics(null);
      setMetricsErr("");
      return;
    }
    setRefreshing(true);
    setMetricsErr("");
    try {
      const url = selectingLocal
        ? "/api/devops/metrics/local"
        : `/api/devops/devices/${selectedDevice.id}/metrics`;
      const data = await apiFetch<DeviceMetrics>(url);
      if (seq !== metricsReqSeqRef.current) return;
      setMetrics(data);
    } catch (err) {
      if (seq !== metricsReqSeqRef.current) return;
      setMetricsErr(err instanceof Error ? err.message : "指标采集失败");
    } finally {
      if (seq === metricsReqSeqRef.current) {
        setRefreshing(false);
      }
    }
  }, [selectedDevice, isAdmin]);

  // For non-admin users, automatically switch away from Localhost to their first remote server (wait for currentUser)
  useEffect(() => {
    if (!currentUser) return;
    if (!isAdmin && (selectedDevice.is_local || selectedDevice.id === 0) && devices.length > 0) {
      setSelectedDevice(devices[0]);
    }
  }, [currentUser, isAdmin, selectedDevice.is_local, selectedDevice.id, devices, setSelectedDevice]);

  useEffect(() => {
    loadAllAssets();
    runBatchInspect();
  }, [loadAllAssets, runBatchInspect]);

  useEffect(() => {
    if (activeView !== "assets") return;
    if (!isAdmin && (selectedDevice.is_local || selectedDevice.id === 0)) return;
    setMetrics(null);
    loadMetrics();
    const timer = setInterval(loadMetrics, 4000);
    return () => {
      metricsReqSeqRef.current++;
      clearInterval(timer);
    };
  }, [loadMetrics, activeView, isAdmin, selectedDevice.is_local, selectedDevice.id]);

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setHost("");
    setPort(22);
    setUsername("root");
    setGroupId(selectedGroupId > 0 ? selectedGroupId : 0);
    setCredentialId(0);
    setAuthType("password");
    setPassword("");
    setPrivateKey("");
    setPassphrase("");
    setTags("");
    setJumpIds([]);
    setProxyType("");
    setProxyAddr("");
    setProxyUser("");
    setProxyPass("");
    setKnockStr("");
    setShowAdvNet(false);
  };

  const openEditDevice = (d: ExtendedDevice) => {
    setEditingId(d.id);
    setName(d.name);
    setHost(d.host);
    setPort(d.port || 22);
    setUsername(d.username || "root");
    setGroupId(d.group_id || 0);
    setCredentialId(d.credential_id || 0);
    setAuthType(d.auth_type === "key" ? "key" : "password");
    setPassword("");
    setPrivateKey("");
    setPassphrase("");
    setTags(d.tags || "");
    try {
      const jc = JSON.parse(d.jump_chain_json || "[]");
      setJumpIds(Array.isArray(jc) ? jc : []);
    } catch {
      setJumpIds([]);
    }
    try {
      const px = JSON.parse(d.proxy_json || "{}");
      setProxyType(px.type || "");
      const formattedAddr = px.host && px.port ? `${px.host}:${px.port}` : px.addr || "";
      setProxyAddr(formattedAddr);
      setProxyUser(px.username || "");
      setProxyPass(px.password || "");
    } catch {
      setProxyType("");
      setProxyAddr("");
    }
    try {
      const kn = JSON.parse(d.knock_json || "[]") as { protocol?: string; proto?: string; port: number }[];
      setKnockStr(
        Array.isArray(kn) ? kn.map((k) => `${k.protocol || k.proto || "tcp"}:${k.port}`).join(",") : ""
      );
    } catch {
      setKnockStr("");
    }
    setShowAdvNet(
      Boolean(
        (d.jump_chain_json && d.jump_chain_json !== "[]") ||
          (d.proxy_json && d.proxy_json !== "{}") ||
          (d.knock_json && d.knock_json !== "[]")
      )
    );
    setShowForm(true);
  };

  async function handleSaveDevice(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const knockSteps = knockStr
        .split(/[,\s]+/)
        .map((tok) => tok.trim())
        .filter(Boolean)
        .map((tok) => {
          const [p1, p2] = tok.includes(":") ? tok.split(":") : ["tcp", tok];
          return {
            protocol: p1.toLowerCase() === "udp" ? "udp" : "tcp",
            port: Number(p2),
            delay_ms: 150,
          };
        })
        .filter((s) => s.port > 0 && s.port <= 65535);

      let proxyObj: Record<string, unknown> = {};
      if (proxyType && proxyAddr.trim()) {
        const rawAddr = proxyAddr.trim();
        let pHost = rawAddr;
        let pPort = proxyType === "socks5" ? 1080 : 8080;
        const ipv6Match = rawAddr.match(/^\[([^\]]+)\]:(\d+)$/);
        if (ipv6Match) {
          pHost = ipv6Match[1];
          pPort = Number(ipv6Match[2]);
        } else {
          const lastColon = rawAddr.lastIndexOf(":");
          if (lastColon > 0) {
            pHost = rawAddr.slice(0, lastColon);
            pPort = Number(rawAddr.slice(lastColon + 1));
          }
        }
        proxyObj = {
          type: proxyType,
          host: pHost,
          port: pPort > 0 && pPort <= 65535 ? pPort : 1080,
          username: proxyUser.trim(),
          password: proxyPass,
        };
      }

      const payload = {
        name: name.trim(),
        host: host.trim(),
        port: Number(port) || 22,
        username: username.trim() || "root",
        auth_type: authType,
        password,
        private_key: privateKey,
        passphrase,
        tags: tags.trim(),
        group_id: groupId,
        credential_id: credentialId,
        jump_chain_json: JSON.stringify(jumpIds),
        proxy_json: JSON.stringify(proxyObj),
        knock_json: JSON.stringify(knockSteps),
      };

      if (editingId) {
        await apiFetch(`/api/devops/devices/${editingId}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        showToast("设备配置已更新");
      } else {
        await apiFetch("/api/devops/devices", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        showToast("远程设备已加密保存");
      }
      resetForm();
      setShowForm(false);
      await loadAllAssets();
      runBatchInspect();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteDevice(d: ExtendedDevice) {
    if (!confirm(`确定删除设备「${d.name}」吗？`)) return;
    try {
      await apiFetch(`/api/devops/devices/${d.id}`, { method: "DELETE" });
      if (selectedDevice.id === d.id) setSelectedDevice(LOCAL_DEVICE);
      showToast("设备已删除");
      loadAllAssets();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败");
    }
  }

  async function handleTestDevice(d: ExtendedDevice) {
    setTestingId(d.id);
    try {
      const res = await apiFetch<{
        ok: boolean;
        latency_ms: number;
        os_info?: string;
        error?: string;
      }>(`/api/devops/devices/${d.id}/test`, { method: "POST" });
      if (res.ok) {
        showToast(`SSH 连接成功（${res.latency_ms}ms）`);
        loadAllAssets();
        runBatchInspect();
      } else {
        showToast(`连接失败: ${res.error || "未知错误"}`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "测试失败");
    } finally {
      setTestingId(null);
    }
  }

  async function handleAddGroup(e: FormEvent) {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    try {
      await apiFetch("/api/devops/groups", {
        method: "POST",
        body: JSON.stringify({ name: newGroupName.trim(), parent_id: newGroupParent }),
      });
      setNewGroupName("");
      setNewGroupParent(0);
      setShowGroupAdd(false);
      showToast("分组已创建");
      loadAllAssets();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "创建分组失败");
    }
  }

  async function handleDeleteGroup(id: number) {
    if (!confirm("删除该分组？（分组下的设备将移至未分组）")) return;
    try {
      await apiFetch(`/api/devops/groups/${id}`, { method: "DELETE" });
      if (selectedGroupId === id) setSelectedGroupId(-1);
      loadAllAssets();
    } catch {
      /* ignore */
    }
  }

  async function handleImport(e: FormEvent) {
    e.preventDefault();
    setImporting(true);
    try {
      const res = await apiFetch<{ imported: number; parsed: number }>(
        "/api/devops/devices/import",
        {
          method: "POST",
          body: JSON.stringify({
            format: importFormat,
            content: importContent,
            group_id: importGroupId,
          }),
        }
      );
      showToast(`导入成功：解析 ${res.parsed} 条，新增 ${res.imported} 台设备`);
      setImportContent("");
      setShowImport(false);
      loadAllAssets();
      runBatchInspect();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "导入失败");
    } finally {
      setImporting(false);
    }
  }

  async function handleExport() {
    try {
      const data = await apiFetch<{ items: unknown[] }>("/api/devops/devices/export");
      const blob = new Blob([JSON.stringify(data.items || [], null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `devhub-devices-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`已导出 ${(data.items || []).length} 台主机配置`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "导出失败");
    }
  }

  // Helpers
  const groupNameMap = useMemo(() => {
    const map: Record<number, string> = {};
    groups.forEach((g) => (map[g.id] = g.name));
    return map;
  }, [groups]);

  const credNameMap = useMemo(() => {
    const map: Record<number, string> = {};
    credentials.forEach((c) => (map[c.id] = c.name));
    return map;
  }, [credentials]);

  const deviceRefCounts = useMemo(() => {
    const counts: Record<number, number> = {};
    devices.forEach((d) => {
      if (d.credential_id) {
        counts[d.credential_id] = (counts[d.credential_id] || 0) + 1;
      }
    });
    return counts;
  }, [devices]);

  const inspectStats = useMemo(() => {
    const vals = Object.values(inspectMap);
    const online = vals.filter((v) => v.online).length;
    const alerts = vals.filter(
      (v) => v.online && (v.cpu_percent >= 80 || v.mem_percent >= 85 || v.disk_percent >= 85)
    ).length;
    return { total: vals.length, online, alerts };
  }, [inspectMap]);

  const filteredDevices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const validGroupIds = new Set<number>();
    if (selectedGroupId > 0) {
      validGroupIds.add(selectedGroupId);
      groups.forEach((g) => {
        if (g.parent_id === selectedGroupId) validGroupIds.add(g.id);
      });
    }
    return devices.filter((d) => {
      if (selectedGroupId === 0 && (d.group_id || 0) !== 0) return false;
      if (selectedGroupId > 0 && !validGroupIds.has(d.group_id || 0)) return false;
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        d.host.toLowerCase().includes(q) ||
        (d.tags || "").toLowerCase().includes(q) ||
        (d.os_info || "").toLowerCase().includes(q)
      );
    });
  }, [devices, groups, selectedGroupId, searchQuery]);

  const isLocal = Boolean(selectedDevice.is_local || selectedDevice.id === 0);

  return (
    <div className="space-y-5">
      {/* Top 2-Mode View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: "assets", label: "设备总览与资产", icon: Server, count: isAdmin ? devices.length + 1 : devices.length },
            { id: "vault", label: "AES-256 凭证库", icon: Shield, count: credentials.length },
          ].map((item) => {
            const Icon = item.icon;
            const active = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id as MainTab)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "bg-[var(--accent)] text-white shadow-sm"
                    : "text-[var(--text)] hover:bg-[var(--surface-2)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
                <span
                  className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] ${
                    active
                      ? "bg-white/20 text-white"
                      : "bg-[var(--surface-2)] text-[var(--muted)]"
                  }`}
                >
                  {item.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* View 2: Credential Vault */}
      {activeView === "vault" && (
        <CredentialVaultView
          credentials={credentials}
          deviceRefCounts={deviceRefCounts}
          onRefresh={loadAllAssets}
          onToast={showToast}
        />
      )}

      {/* View 1: Assets + Realtime Resource Overview + Integrated Batch Inspect + Network Tools */}
      {activeView === "assets" && (
        <>
          {/* Non-admin onboarding banner when no remote device is selected */}
          {!isAdmin && isLocal ? (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-dashed border-[var(--accent-ring)] bg-[var(--surface)] p-6">
              <div className="flex items-center gap-3.5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                  <Server className="h-6 w-6" />
                </div>
                <div>
                  <h1 className="text-base font-bold text-[var(--text-strong)]">
                    请先添加或选择一台远程 SSH 服务器
                  </h1>
                  <p className="mt-0.5 text-xs text-[var(--muted)]">
                    您当前以普通成员身份登录，拥有独立的远程服务器资产库、加密凭证库、SSH 远控、防火墙与流量日志空间。
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  resetForm();
                  setShowForm(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white"
              >
                <Plus className="h-3.5 w-3.5" /> 添加我的第一台服务器
              </button>
            </div>
          ) : (
            <>
          {/* Current Device Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex items-center gap-3">
              <div
                className={`flex h-11 w-11 items-center justify-center rounded-xl ${
                  isLocal
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "bg-emerald-500/15 text-emerald-500"
                }`}
              >
                {isLocal ? <Monitor className="h-5 w-5" /> : <Server className="h-5 w-5" />}
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-base font-bold text-[var(--text-strong)]">
                    {selectedDevice.name}
                  </h1>
                  <span className="rounded bg-[var(--surface-2)] px-2 py-0.5 font-mono text-xs text-[var(--muted)]">
                    {selectedDevice.host}
                  </span>
                  {metrics?.platform && (
                    <span className="rounded bg-[var(--surface-2)] px-2 py-0.5 text-xs text-[var(--muted)]">
                      {metrics.platform}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-[var(--muted)]">
                  {metrics
                    ? `主机名 ${metrics.hostname || "-"} · ${metrics.cpu_cores} 核 · 运行 ${formatUptime(
                        metrics.uptime_sec
                      )}${metrics.load_avg ? ` · Load ${metrics.load_avg}` : ""} · ↑${formatBytes(
                        metrics.net_up_bps
                      )}/s ↓${formatBytes(metrics.net_down_bps)}/s`
                    : "正在采集实时性能指标..."}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={loadMetrics}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} /> 刷新
              </button>
              <Link
                href="/devops/firewall"
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
              >
                <Flame className="h-3.5 w-3.5" /> 管理防火墙
              </Link>
              <Link
                href="/devops/traffic"
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
              >
                <Activity className="h-3.5 w-3.5" /> 流量日志
              </Link>
            </div>
          </div>

          {metricsErr && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-500">
              采集错误：{metricsErr}
            </div>
          )}

          {/* 4 Metric Cards: CPU, GPU, Memory, Disk */}
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {/* CPU */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text)]">
                  <Cpu className="h-4 w-4 text-sky-500" /> CPU 使用率
                </span>
                <span className="font-mono">{metrics?.cpu_cores ?? "-"} 核</span>
              </div>
              <div className="mt-2 font-mono text-2xl font-bold text-[var(--text-strong)]">
                {metrics ? `${metrics.cpu_percent.toFixed(1)}%` : "--"}
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                <div
                  className="h-full rounded-full bg-sky-500 transition-all duration-300"
                  style={{ width: `${Math.min(100, metrics?.cpu_percent ?? 0)}%` }}
                />
              </div>
              {metrics?.cpu_per_core && metrics.cpu_per_core.length > 0 && (
                <div className="mt-3 grid grid-cols-4 gap-1">
                  {metrics.cpu_per_core.slice(0, 8).map((v, idx) => (
                    <div
                      key={idx}
                      className="rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-center font-mono text-[10px] text-[var(--muted)]"
                    >
                      C{idx}: {v.toFixed(0)}%
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* GPU */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text)]">
                  <Gauge className="h-4 w-4 text-purple-500" /> GPU 使用率
                </span>
                {metrics?.gpu?.available && (
                  <span className="font-mono text-amber-500">{metrics.gpu.temp_c}°C</span>
                )}
              </div>
              {metrics?.gpu?.available ? (
                <>
                  <div className="mt-2 font-mono text-2xl font-bold text-[var(--text-strong)]">
                    {metrics.gpu.util_percent.toFixed(1)}%
                  </div>
                  <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                    <div
                      className="h-full rounded-full bg-purple-500 transition-all duration-300"
                      style={{ width: `${Math.min(100, metrics.gpu.util_percent)}%` }}
                    />
                  </div>
                  <p
                    className="mt-2 truncate text-[11px] text-[var(--muted)]"
                    title={metrics.gpu.name}
                  >
                    {metrics.gpu.name} · 显存 {metrics.gpu.mem_used_mb.toFixed(0)}/
                    {metrics.gpu.mem_total_mb.toFixed(0)} MB
                  </p>
                </>
              ) : (
                <div className="mt-3 text-xs text-[var(--muted)]">
                  {metrics?.gpu?.name || "未检测到独立 NVIDIA GPU"}
                </div>
              )}
            </div>

            {/* Memory */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text)]">
                  <MemoryStick className="h-4 w-4 text-emerald-500" /> 内存使用
                </span>
                <span className="font-mono">
                  {metrics ? formatBytes(metrics.mem_total_bytes) : "--"}
                </span>
              </div>
              <div className="mt-2 font-mono text-2xl font-bold text-[var(--text-strong)]">
                {metrics ? `${metrics.mem_percent.toFixed(1)}%` : "--"}
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                  style={{ width: `${Math.min(100, metrics?.mem_percent ?? 0)}%` }}
                />
              </div>
              <div className="mt-2 flex justify-between font-mono text-[11px] text-[var(--muted)]">
                <span>已用 {metrics ? formatBytes(metrics.mem_used_bytes) : "-"}</span>
                <span>可用 {metrics ? formatBytes(metrics.mem_free_bytes) : "-"}</span>
              </div>
            </div>

            {/* Disk */}
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex items-center justify-between text-xs text-[var(--muted)]">
                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text)]">
                  <HardDrive className="h-4 w-4 text-amber-500" /> 磁盘占用
                </span>
                <span className="font-mono">
                  {metrics ? formatBytes(metrics.disk_total_bytes) : "--"}
                </span>
              </div>
              <div className="mt-2 font-mono text-2xl font-bold text-[var(--text-strong)]">
                {metrics ? `${metrics.disk_percent.toFixed(1)}%` : "--"}
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                <div
                  className="h-full rounded-full bg-amber-500 transition-all duration-300"
                  style={{ width: `${Math.min(100, metrics?.disk_percent ?? 0)}%` }}
                />
              </div>
              <div className="mt-2 space-y-0.5 text-[11px] text-[var(--muted)]">
                {(metrics?.disks || []).slice(0, 2).map((d) => (
                  <div key={d.mount} className="flex justify-between font-mono">
                    <span className="truncate">{d.mount}</span>
                    <span>
                      {formatBytes(d.used_bytes)}/{formatBytes(d.total_bytes)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
            </>
          )}

          {/* Device Asset Manager with Integrated Multi-Server Batch Inspection */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <FolderTree className="h-4 w-4 text-[var(--accent)]" />
                <h2 className="text-sm font-bold text-[var(--text-strong)]">
                  服务器资产分组与切换（内置多机实时巡检）
                </h2>
                {devices.length > 0 && (
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                    在线 {inspectStats.online} / {devices.length}
                  </span>
                )}
                {inspectStats.alerts > 0 && (
                  <span className="rounded-full bg-red-500/15 px-2.5 py-0.5 font-mono text-[11px] text-red-500">
                    高负载告警 {inspectStats.alerts}
                  </span>
                )}
                {lastInspectAt && (
                  <span className="text-[11px] text-[var(--muted)]">
                    巡检于 {lastInspectAt}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={runBatchInspect}
                  disabled={inspecting}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-600 hover:bg-emerald-500/20 disabled:opacity-60 dark:text-emerald-400"
                >
                  <Activity className={`h-3.5 w-3.5 ${inspecting ? "animate-spin" : ""}`} />
                  {inspecting ? "巡检中..." : "全量巡检"}
                </button>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="全局搜索名称 / IP / 标签..."
                    className="w-48 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] py-1.5 pl-8 pr-2.5 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setShowGroupAdd((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
                >
                  <FolderPlus className="h-3.5 w-3.5" /> 新建分组
                </button>
                <button
                  type="button"
                  onClick={() => setShowImport(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
                >
                  <Upload className="h-3.5 w-3.5" /> 批量导入
                </button>
                <button
                  type="button"
                  onClick={handleExport}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
                >
                  <Download className="h-3.5 w-3.5" /> 导出
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (showForm && !editingId) {
                      setShowForm(false);
                    } else {
                      resetForm();
                      setShowForm(true);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white"
                >
                  <Plus className="h-3.5 w-3.5" /> 添加远程设备
                </button>
              </div>
            </div>

            {/* Multi-level Group Pills */}
            <div className="mt-3 flex flex-wrap items-center gap-1.5 border-b border-[var(--border)] pb-3">
              <button
                type="button"
                onClick={() => setSelectedGroupId(-1)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  selectedGroupId === -1
                    ? "bg-[var(--accent)] text-white"
                    : "bg-[var(--surface-2)] text-[var(--text)] hover:border-[var(--accent)]"
                }`}
              >
                全部 ({devices.length})
              </button>
              <button
                type="button"
                onClick={() => setSelectedGroupId(0)}
                className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                  selectedGroupId === 0
                    ? "bg-[var(--accent)] text-white"
                    : "bg-[var(--surface-2)] text-[var(--text)]"
                }`}
              >
                未分组 ({devices.filter((d) => !d.group_id).length})
              </button>
              {groups.map((g) => {
                const parentLabel = g.parent_id ? `${groupNameMap[g.parent_id] || ""} / ` : "";
                return (
                  <div key={g.id} className="group/grp inline-flex items-center">
                    <button
                      type="button"
                      onClick={() => setSelectedGroupId(g.id)}
                      className={`rounded-l-full px-3 py-1 text-xs font-medium transition ${
                        selectedGroupId === g.id
                          ? "bg-[var(--accent)] text-white"
                          : "bg-[var(--surface-2)] text-[var(--text)]"
                      }`}
                    >
                      {parentLabel}
                      {g.name} ({devices.filter((d) => d.group_id === g.id).length})
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteGroup(g.id)}
                      className={`rounded-r-full px-1.5 py-1 text-xs ${
                        selectedGroupId === g.id
                          ? "bg-[var(--accent)] text-white/80 hover:text-white"
                          : "bg-[var(--surface-2)] text-[var(--muted)] hover:text-red-500"
                      }`}
                      title="删除分组"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Inline Add Group Form */}
            {showGroupAdd && (
              <form
                onSubmit={handleAddGroup}
                className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2.5"
              >
                <input
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  required
                  placeholder="分组名称，如 生产环境 / 华东集群"
                  className="w-56 rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs text-[var(--text-strong)]"
                />
                <select
                  value={newGroupParent}
                  onChange={(e) => setNewGroupParent(Number(e.target.value))}
                  className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text-strong)]"
                >
                  <option value={0}>作为顶级分组</option>
                  {groups
                    .filter((g) => g.parent_id === 0)
                    .map((g) => (
                      <option key={g.id} value={g.id}>
                        父分组：{g.name}
                      </option>
                    ))}
                </select>
                <button
                  type="submit"
                  className="rounded bg-[var(--accent)] px-3 py-1 text-xs font-semibold text-white"
                >
                  创建
                </button>
                <button
                  type="button"
                  onClick={() => setShowGroupAdd(false)}
                  className="rounded border border-[var(--border)] px-2.5 py-1 text-xs text-[var(--muted)]"
                >
                  取消
                </button>
              </form>
            )}

            {/* Add / Edit Device Form */}
            {showForm && (
              <form
                onSubmit={handleSaveDevice}
                className="mt-4 grid gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-4 md:grid-cols-3"
              >
                <div className="flex items-center justify-between md:col-span-3">
                  <span className="text-xs font-bold text-[var(--text-strong)]">
                    {editingId ? `编辑远程设备 #${editingId}` : "添加远程 SSH 服务器"}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      resetForm();
                      setShowForm(false);
                    }}
                    className="text-[var(--muted)] hover:text-[var(--text-strong)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  placeholder="设备名称（如 ZgoCloud-HK）"
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
                />
                <input
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  required
                  placeholder="主机 IP 或域名"
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    value={port}
                    onChange={(e) => setPort(Number(e.target.value))}
                    placeholder="端口 22"
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
                  />
                  <input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="用户名 root"
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
                  />
                </div>

                <select
                  value={groupId}
                  onChange={(e) => setGroupId(Number(e.target.value))}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text-strong)]"
                >
                  <option value={0}>未分组</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      分组：{g.parent_id ? `${groupNameMap[g.parent_id]}/` : ""}
                      {g.name}
                    </option>
                  ))}
                </select>

                <select
                  value={credentialId}
                  onChange={(e) => setCredentialId(Number(e.target.value))}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text-strong)]"
                >
                  <option value={0}>独立填写密码 / 私钥</option>
                  {credentials.map((c) => (
                    <option key={c.id} value={c.id}>
                      复用加密凭证：{c.name} ({c.username} · {c.auth_type})
                    </option>
                  ))}
                </select>

                <input
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  placeholder="标签（逗号分隔，如 生产,HK,GPU）"
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
                />

                {credentialId === 0 && (
                  <>
                    <div className="flex items-center gap-4 text-xs text-[var(--text)]">
                      <label className="flex items-center gap-1.5">
                        <input
                          type="radio"
                          checked={authType === "password"}
                          onChange={() => setAuthType("password")}
                        />
                        密码认证
                      </label>
                      <label className="flex items-center gap-1.5">
                        <input
                          type="radio"
                          checked={authType === "key"}
                          onChange={() => setAuthType("key")}
                        />
                        SSH 私钥
                      </label>
                    </div>
                    {authType === "password" ? (
                      <input
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        required={!editingId}
                        placeholder={
                          editingId ? "留空保持原密码不变" : "SSH 登录密码 (AES-256 加密)"
                        }
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)] md:col-span-2"
                      />
                    ) : (
                      <>
                        <input
                          type="password"
                          value={passphrase}
                          onChange={(e) => setPassphrase(e.target.value)}
                          placeholder="私钥口令 Passphrase（可选）"
                          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)] md:col-span-2"
                        />
                        <textarea
                          rows={3}
                          value={privateKey}
                          onChange={(e) => setPrivateKey(e.target.value)}
                          required={!editingId}
                          placeholder={editingId ? "留空保持原私钥不变" : "粘贴 SSH 私钥内容"}
                          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)] md:col-span-3"
                        />
                      </>
                    )}
                  </>
                )}

                <div className="md:col-span-3">
                  <button
                    type="button"
                    onClick={() => setShowAdvNet((v) => !v)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]"
                  >
                    {showAdvNet ? (
                      <ChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" />
                    )}
                    高级网络路由（多级跳板机 Jump Host / SOCKS5·HTTP 代理 / 端口敲门 Port Knocking）
                  </button>

                  {showAdvNet && (
                    <div className="mt-2.5 grid gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 md:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-[var(--text)]">
                          跳板机链 (按跳转顺序勾选)
                        </label>
                        <div className="max-h-24 space-y-1 overflow-y-auto rounded border border-[var(--border)] bg-[var(--surface-2)] p-1.5 text-xs">
                          {devices
                            .filter((d) => d.id !== editingId)
                            .map((d) => {
                              const idx = jumpIds.indexOf(d.id);
                              return (
                                <label key={d.id} className="flex cursor-pointer items-center gap-1.5">
                                  <input
                                    type="checkbox"
                                    checked={idx >= 0}
                                    onChange={(e) => {
                                      if (e.target.checked) {
                                        setJumpIds((prev) => [...prev, d.id]);
                                      } else {
                                        setJumpIds((prev) => prev.filter((x) => x !== d.id));
                                      }
                                    }}
                                  />
                                  <span className="truncate">{d.name}</span>
                                  {idx >= 0 && (
                                    <span className="ml-auto rounded bg-[var(--accent-soft)] px-1 font-mono text-[10px] text-[var(--accent)]">
                                      #{idx + 1}
                                    </span>
                                  )}
                                </label>
                              );
                            })}
                          {devices.length === 0 && (
                            <span className="text-[11px] text-[var(--muted)]">暂无可选跳板机</span>
                          )}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <label className="block text-[11px] font-semibold text-[var(--text)]">
                          代理服务器 (SOCKS5 / HTTP)
                        </label>
                        <div className="flex gap-1.5">
                          <select
                            value={proxyType}
                            onChange={(e) =>
                              setProxyType(e.target.value as "" | "socks5" | "http")
                            }
                            className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-xs text-[var(--text-strong)]"
                          >
                            <option value="">直连</option>
                            <option value="socks5">SOCKS5</option>
                            <option value="http">HTTP</option>
                          </select>
                          <input
                            value={proxyAddr}
                            onChange={(e) => setProxyAddr(e.target.value)}
                            disabled={!proxyType}
                            placeholder="127.0.0.1:7890"
                            className="flex-1 rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 font-mono text-xs text-[var(--text-strong)] disabled:opacity-50"
                          />
                        </div>
                        {proxyType && (
                          <div className="grid grid-cols-2 gap-1.5">
                            <input
                              value={proxyUser}
                              onChange={(e) => setProxyUser(e.target.value)}
                              placeholder="代理用户(可选)"
                              className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-xs text-[var(--text-strong)]"
                            />
                            <input
                              type="password"
                              value={proxyPass}
                              onChange={(e) => setProxyPass(e.target.value)}
                              placeholder="代理密码(可选)"
                              className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-xs text-[var(--text-strong)]"
                            />
                          </div>
                        )}
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-semibold text-[var(--text)]">
                          端口敲门序列 (Port Knocking)
                        </label>
                        <input
                          value={knockStr}
                          onChange={(e) => setKnockStr(e.target.value)}
                          placeholder="如 tcp:7000,udp:8000,tcp:9000"
                          className="w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-strong)]"
                        />
                        <p className="mt-1 text-[10px] text-[var(--muted)]">
                          SSH 拨号前自动按序敲击上述端口，留空表示不启用
                        </p>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex justify-end gap-2 md:col-span-3">
                  <button
                    type="button"
                    onClick={() => {
                      resetForm();
                      setShowForm(false);
                    }}
                    className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--muted)]"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-white"
                  >
                    {submitting ? "保存中..." : editingId ? "更新配置" : "保存设备"}
                  </button>
                </div>
              </form>
            )}

            {/* Device Cards Grid (with integrated Batch Inspection telemetry!) */}
            <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {/* Localhost card (Admin only) */}
              {isAdmin &&
                selectedGroupId === -1 &&
                (!searchQuery.trim() ||
                  "本机 localhost 127.0.0.1".includes(searchQuery.trim().toLowerCase())) && (
                  <div
                    onClick={() => setSelectedDevice(LOCAL_DEVICE)}
                    style={{
                      background:
                        "linear-gradient(135deg, color-mix(in srgb, var(--accent) 14%, var(--surface)), color-mix(in srgb, var(--accent) 6%, var(--surface-2)))",
                    }}
                    className={`flex cursor-pointer flex-col justify-between rounded-2xl p-4 transition-all ${
                      isLocal
                        ? "border-2 border-[var(--accent-inv)] shadow-lg ring-2 ring-[var(--accent-inv-ring)]"
                        : "border border-[var(--accent-ring)] hover:border-[var(--accent)] hover:shadow-md"
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Monitor className="h-4 w-4" />
                          </span>
                          <span className="text-base font-bold tracking-tight text-[var(--text-strong)]">
                            本机 (Localhost)
                          </span>
                        </div>
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" /> 本地在线
                        </span>
                      </div>
                      <p className="mt-2 font-mono text-[13px] text-[var(--text)]/80">
                        127.0.0.1 · 实时资源监控与本机防火墙管理
                      </p>
                    </div>
                    <div className="mt-4 flex items-center justify-between border-t border-[var(--border)]/70 pt-3">
                      <span className="text-xs font-medium text-[var(--text)]/75">
                        {isLocal ? "当前已选中" : "点击切换回本机"}
                      </span>
                      <Link
                        href="/devops/firewall"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedDevice(LOCAL_DEVICE);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-xs font-semibold text-amber-700 transition hover:bg-amber-500/20 dark:text-amber-300"
                      >
                        <Flame className="h-3.5 w-3.5" /> 防火墙
                      </Link>
                    </div>
                  </div>
                )}

              {/* Remote Devices with embedded Inspection Metrics */}
              {filteredDevices.map((d) => {
                const active = selectedDevice.id === d.id && !isLocal;
                const ins = inspectMap[d.id];
                const hasJump = Boolean(d.jump_chain_json && d.jump_chain_json !== "[]");
                const hasProxy = Boolean(d.proxy_json && d.proxy_json !== "{}");
                const hasKnock = Boolean(d.knock_json && d.knock_json !== "[]");
                return (
                  <div
                    key={d.id}
                    onClick={() => setSelectedDevice(d)}
                    style={{
                      background:
                        "linear-gradient(135deg, color-mix(in srgb, var(--accent) 14%, var(--surface)), color-mix(in srgb, var(--accent) 6%, var(--surface-2)))",
                    }}
                    className={`flex cursor-pointer flex-col justify-between rounded-2xl p-4 transition-all ${
                      active
                        ? "border-2 border-[var(--accent-inv)] shadow-lg ring-2 ring-[var(--accent-inv-ring)]"
                        : "border border-[var(--accent-ring)] hover:border-[var(--accent)] hover:shadow-md"
                    }`}
                  >
                    <div>
                      {/* Card Header */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent-ring)]">
                            <Server className="h-4 w-4" />
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-base font-bold tracking-tight text-[var(--text-strong)]">
                              {d.name}
                            </div>
                            <div className="truncate font-mono text-xs text-[var(--text)]/75">
                              {d.username}@{d.host}:{d.port}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          {ins ? (
                            ins.online ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                                <CheckCircle2 className="h-3 w-3" /> {ins.latency_ms}ms
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-red-600 dark:text-red-400"
                                title={ins.error || "连接失败"}
                              >
                                <XCircle className="h-3 w-3" /> 离线
                              </span>
                            )
                          ) : null}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditDevice(d);
                            }}
                            className="rounded-md p-1.5 text-[var(--muted)] hover:bg-black/5 hover:text-[var(--accent)] dark:hover:bg-white/10"
                            title="编辑设备与跳板/代理配置"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleTestDevice(d);
                            }}
                            className="rounded-md p-1.5 text-[var(--muted)] hover:bg-black/5 hover:text-emerald-500 dark:hover:bg-white/10"
                            title="测试 SSH 连通性"
                          >
                            <Wifi
                              className={`h-3.5 w-3.5 ${testingId === d.id ? "animate-pulse" : ""}`}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteDevice(d);
                            }}
                            className="rounded-md p-1.5 text-[var(--muted)] hover:bg-black/5 hover:text-red-500 dark:hover:bg-white/10"
                            title="删除设备"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Embedded Multi-Server Inspection Telemetry (harmonious soft recessed panel, crisp larger typography) */}
                      {ins && ins.online ? (
                        <div className="mt-3 rounded-xl border border-[var(--border)]/70 bg-black/[0.035] p-3 dark:bg-white/[0.04]">
                          <div className="grid grid-cols-4 gap-2 text-center font-mono">
                            <div>
                              <div className="text-xs font-medium text-[var(--muted)]">CPU</div>
                              <div
                                className={`mt-0.5 text-sm font-bold ${
                                  ins.cpu_percent >= 80
                                    ? "text-red-600 dark:text-red-400"
                                    : ins.cpu_percent >= 60
                                    ? "text-amber-600 dark:text-amber-400"
                                    : "text-emerald-700 dark:text-emerald-400"
                                }`}
                              >
                                {ins.cpu_percent.toFixed(1)}%
                              </div>
                              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                                <div
                                  className={`h-full rounded-full ${
                                    ins.cpu_percent >= 80
                                      ? "bg-red-500"
                                      : ins.cpu_percent >= 60
                                      ? "bg-amber-500"
                                      : "bg-emerald-500"
                                  }`}
                                  style={{ width: `${Math.min(100, Math.max(2, ins.cpu_percent))}%` }}
                                />
                              </div>
                            </div>
                            <div>
                              <div className="text-xs font-medium text-[var(--muted)]">内存</div>
                              <div
                                className={`mt-0.5 text-sm font-bold ${
                                  ins.mem_percent >= 85
                                    ? "text-red-600 dark:text-red-400"
                                    : "text-[var(--text-strong)]"
                                }`}
                              >
                                {ins.mem_percent.toFixed(1)}%
                              </div>
                              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                                <div
                                  className={`h-full rounded-full ${
                                    ins.mem_percent >= 85 ? "bg-red-500" : "bg-sky-500"
                                  }`}
                                  style={{ width: `${Math.min(100, Math.max(2, ins.mem_percent))}%` }}
                                />
                              </div>
                            </div>
                            <div>
                              <div className="text-xs font-medium text-[var(--muted)]">磁盘</div>
                              <div
                                className={`mt-0.5 text-sm font-bold ${
                                  ins.disk_percent >= 85
                                    ? "text-red-600 dark:text-red-400"
                                    : "text-[var(--text-strong)]"
                                }`}
                              >
                                {ins.disk_percent.toFixed(0)}%
                              </div>
                              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                                <div
                                  className={`h-full rounded-full ${
                                    ins.disk_percent >= 85 ? "bg-red-500" : "bg-amber-500"
                                  }`}
                                  style={{ width: `${Math.min(100, Math.max(2, ins.disk_percent))}%` }}
                                />
                              </div>
                            </div>
                            <div>
                              <div className="text-xs font-medium text-[var(--muted)]">进程</div>
                              <div className="mt-0.5 text-sm font-bold text-[var(--text-strong)]">
                                {ins.proc_count}
                              </div>
                              <div className="mt-1 text-[11px] text-[var(--muted)]">procs</div>
                            </div>
                          </div>
                          {ins.load_avg && (
                            <div className="mt-2.5 flex items-center justify-between border-t border-[var(--border)]/60 pt-2 font-mono text-xs text-[var(--text)]/80">
                              <span className="text-[var(--muted)]">系统负载 (1/5/15m)</span>
                              <span className="font-semibold">{ins.load_avg}</span>
                            </div>
                          )}
                        </div>
                      ) : ins && !ins.online ? (
                        <div
                          className="mt-3 truncate rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400"
                          title={ins.error}
                        >
                          巡检离线：{ins.error || "连接超时"}
                        </div>
                      ) : null}

                      {/* Feature badges */}
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {d.group_id ? (
                          <span className="rounded-md border border-[var(--border)]/60 bg-black/[0.03] px-2 py-0.5 text-xs font-medium text-[var(--text)] dark:bg-white/[0.05]">
                            {groupNameMap[d.group_id] || "分组"}
                          </span>
                        ) : null}
                        {d.credential_id ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                            <KeyRound className="h-3 w-3" />{" "}
                            {credNameMap[d.credential_id] || "凭证库"}
                          </span>
                        ) : null}
                        {hasJump && (
                          <span className="rounded-md bg-sky-500/15 px-2 py-0.5 text-xs font-medium text-sky-700 dark:text-sky-400">
                            跳板机
                          </span>
                        )}
                        {hasProxy && (
                          <span className="rounded-md bg-purple-500/15 px-2 py-0.5 text-xs font-medium text-purple-700 dark:text-purple-400">
                            代理
                          </span>
                        )}
                        {hasKnock && (
                          <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">
                            端口敲门
                          </span>
                        )}
                        {d.tags &&
                          d.tags
                            .split(",")
                            .filter(Boolean)
                            .slice(0, 3)
                            .map((tg) => (
                              <span
                                key={tg}
                                className="rounded-md border border-[var(--border)]/60 bg-black/[0.03] px-2 py-0.5 text-xs font-medium text-[var(--text)] dark:bg-white/[0.05]"
                              >
                                #{tg.trim()}
                              </span>
                            ))}
                      </div>
                    </div>

                    <div className="mt-3.5 flex items-center justify-between gap-2 border-t border-[var(--border)]/70 pt-3">
                      <span
                        className="max-w-[175px] truncate text-xs font-medium text-[var(--text)]/80"
                        title={ins?.os_info || d.os_info || ""}
                      >
                        {ins?.os_info || d.os_info || "点击巡检获取 OS"}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Link
                          href="/devops/firewall"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedDevice(d);
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-xs font-semibold text-amber-700 transition hover:bg-amber-500/20 dark:text-amber-300"
                        >
                          <Flame className="h-3.5 w-3.5" /> 防火墙
                        </Link>
                        <div className="group/card-remote relative inline-flex">
                          <Link
                            href={`/devops/remote?device=${d.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (e.ctrlKey || e.metaKey) {
                                e.preventDefault();
                                window.open(`/devops/remote?device=${d.id}`, "_blank", "noopener");
                              } else {
                                setSelectedDevice(d);
                              }
                            }}
                            title="打开 SSH 远控（Ctrl + 左键新页面打开）"
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-500/25 dark:text-emerald-300"
                          >
                            <Terminal className="h-3.5 w-3.5" /> 远控
                          </Link>
                          <span className="pointer-events-none absolute -top-8 right-0 z-30 hidden whitespace-nowrap rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[11px] font-medium text-[var(--text-strong)] shadow-lg group-hover/card-remote:block">
                            Ctrl+左键新页面
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Integrated Network Tools inside Device Overview */}
          <div className="space-y-3">
            <div className="flex items-center gap-2 px-1">
              <Network className="h-4 w-4 text-[var(--accent)]" />
              <h2 className="text-sm font-bold text-[var(--text-strong)]">
                网络诊断工具箱（实时 Ping{isAdmin ? " / 局域网扫描" : ""} / 端口探测）
              </h2>
            </div>
            <NetworkToolsView
              allowLanScan={isAdmin}
              onQuickAddHost={(ip, p) => {
                resetForm();
                setName(`LAN-${ip.split(".").pop()}`);
                setHost(ip);
                setPort(p || 22);
                setShowForm(true);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              onToast={showToast}
            />
          </div>
        </>
      )}

      {/* Batch Import Modal */}
      {showImport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleImport}
            className="w-full max-w-xl rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[var(--text-strong)]">
                批量导入主机配置 (OpenSSH / FinalShell / Xshell / PuTTY / JSON)
              </h3>
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="text-[var(--muted)] hover:text-[var(--text-strong)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2.5">
              <select
                value={importFormat}
                onChange={(e) =>
                  setImportFormat(
                    e.target.value as "openssh" | "finalshell" | "xshell" | "putty" | "json"
                  )
                }
                className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 text-xs text-[var(--text-strong)]"
              >
                <option value="openssh">OpenSSH (~/.ssh/config)</option>
                <option value="finalshell">FinalShell (JSON)</option>
                <option value="xshell">Xshell (.xsh 会话文件)</option>
                <option value="putty">PuTTY (.reg 注册表导出)</option>
                <option value="json">DevHub 标准 JSON 备份</option>
              </select>
              <select
                value={importGroupId}
                onChange={(e) => setImportGroupId(Number(e.target.value))}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 text-xs text-[var(--text-strong)]"
              >
                <option value={0}>导入到：未分组</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    导入到分组：{g.name}
                  </option>
                ))}
              </select>
            </div>
            <textarea
              rows={9}
              value={importContent}
              onChange={(e) => setImportContent(e.target.value)}
              required
              placeholder={
                importFormat === "openssh"
                  ? "Host prod-hk\n  HostName 1.2.3.4\n  User root\n  Port 22"
                  : importFormat === "xshell" || importFormat === "putty"
                  ? "[CONNECTION]\nHost=1.2.3.4\nPort=22\nUserName=root"
                  : '[{"name":"node-1","host":"10.0.0.1","port":22,"username":"root"}]'
              }
              className="mt-3 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowImport(false)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--muted)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={importing}
                className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-white"
              >
                {importing ? "解析导入中..." : "开始批量导入"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
