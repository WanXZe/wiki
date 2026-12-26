"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  CheckCircle2,
  KeyRound,
  Lock,
  Network,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Search,
  Server,
  Shield,
  Square,
  Terminal,
  Trash2,
  Wifi,
  XCircle,
} from "lucide-react";
import { API_BASE, apiFetch, getToken } from "@/lib/api";

export interface CredentialItem {
  id: number;
  name: string;
  group_name: string;
  username: string;
  auth_type: "password" | "key";
  has_secret: boolean;
  created_at: string;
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

interface PingSample {
  seq: number;
  latency_ms: number;
  ttl: number;
  raw: string;
}

interface LANHost {
  ip: string;
  open_ports: number[];
  latency_ms: number;
}

interface ProbeItem {
  port: number;
  open: boolean;
  latency_ms: number;
}

// ==================== 1. Multi-Server Batch Inspection ====================

export function BatchInspectView({
  onSelectDeviceId,
  onToast,
}: {
  onSelectDeviceId?: (id: number) => void;
  onToast?: (msg: string) => void;
}) {
  const [items, setItems] = useState<InspectItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [lastAt, setLastAt] = useState("");

  const runInspect = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<{ items: InspectItem[] }>("/api/devops/inspect");
      setItems(data.items || []);
      setLastAt(new Date().toLocaleTimeString("zh-CN"));
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "巡检失败");
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    runInspect();
  }, [runInspect]);

  const onlineCount = items.filter((i) => i.online).length;
  const alertCount = items.filter(
    (i) => i.online && (i.cpu_percent >= 80 || i.mem_percent >= 85 || i.disk_percent >= 85)
  ).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-[var(--accent)]" />
            <span className="text-sm font-bold text-[var(--text-strong)]">
              多服务器并发批量巡检大盘
            </span>
          </div>
          <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 font-mono text-emerald-600 dark:text-emerald-400">
            在线 {onlineCount} / {items.length}
          </span>
          {alertCount > 0 && (
            <span className="rounded-full bg-red-500/15 px-2.5 py-0.5 font-mono text-red-500">
              高负载告警 {alertCount}
            </span>
          )}
          {lastAt && <span className="text-[var(--muted)]">上次巡检: {lastAt}</span>}
        </div>
        <button
          type="button"
          onClick={runInspect}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          {loading ? "并发采集中..." : "立即全量巡检"}
        </button>
      </div>

      {items.length === 0 && !loading ? (
        <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-10 text-center text-xs text-[var(--muted)]">
          暂无远程设备可巡检，请先在「设备资产」中添加服务器。
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[var(--border)] bg-[var(--surface)]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--surface-2)] text-[11px] uppercase text-[var(--muted)]">
              <tr>
                <th className="px-4 py-2.5">状态</th>
                <th className="px-4 py-2.5">节点名称 / IP</th>
                <th className="px-4 py-2.5">延迟</th>
                <th className="px-4 py-2.5">CPU</th>
                <th className="px-4 py-2.5">内存</th>
                <th className="px-4 py-2.5">根磁盘</th>
                <th className="px-4 py-2.5">Load / 进程</th>
                <th className="px-4 py-2.5">系统 / 信息</th>
                <th className="px-4 py-2.5 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {items.map((it) => (
                <tr key={it.device_id} className="hover:bg-[var(--surface-2)]/60">
                  <td className="px-4 py-2.5">
                    {it.online ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-3 w-3" /> 在线
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 font-medium text-red-500">
                        <XCircle className="h-3 w-3" /> 离线
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-2.5">
                    <div className="font-semibold text-[var(--text-strong)]">{it.name}</div>
                    <div className="font-mono text-[11px] text-[var(--muted)]">{it.host}</div>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[var(--text)]">{it.latency_ms}ms</td>
                  <td className="px-4 py-2.5 font-mono">
                    {it.online ? (
                      <span
                        className={
                          it.cpu_percent >= 80
                            ? "font-bold text-red-500"
                            : it.cpu_percent >= 60
                            ? "text-amber-500"
                            : "text-emerald-600 dark:text-emerald-400"
                        }
                      >
                        {it.cpu_percent.toFixed(1)}%
                      </span>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td className="px-4 py-2.5 font-mono">
                    {it.online ? (
                      <span
                        className={
                          it.mem_percent >= 85 ? "font-bold text-red-500" : "text-[var(--text)]"
                        }
                      >
                        {it.mem_percent.toFixed(1)}%
                      </span>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td className="px-4 py-2.5 font-mono">
                    {it.online ? (
                      <span
                        className={
                          it.disk_percent >= 85 ? "font-bold text-red-500" : "text-[var(--text)]"
                        }
                      >
                        {it.disk_percent.toFixed(0)}%
                      </span>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[11px] text-[var(--muted)]">
                    {it.online ? `${it.load_avg || "-"} · ${it.proc_count}p` : "-"}
                  </td>
                  <td className="max-w-[220px] truncate px-4 py-2.5 text-[11px] text-[var(--muted)]" title={it.error || it.os_info}>
                    {it.online ? it.os_info || "-" : it.error || "连接超时"}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <Link
                      href={`/devops/remote?device=${it.device_id}`}
                      onClick={(e) => {
                        if (e.ctrlKey || e.metaKey) {
                          e.preventDefault();
                          window.open(`/devops/remote?device=${it.device_id}`, "_blank", "noopener");
                        } else {
                          onSelectDeviceId?.(it.device_id);
                        }
                      }}
                      title="进入远控（Ctrl+左键新标签页打开）"
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-strong)] hover:border-[var(--accent)]"
                    >
                      <Terminal className="h-3 w-3 text-emerald-500" /> 远控
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ==================== 2. AES-256 Encrypted Credential Vault ====================

export function CredentialVaultView({
  credentials,
  deviceRefCounts,
  onRefresh,
  onToast,
}: {
  credentials: CredentialItem[];
  deviceRefCounts: Record<number, number>;
  onRefresh: () => void;
  onToast?: (msg: string) => void;
}) {
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [groupName, setGroupName] = useState("生产集群");
  const [username, setUsername] = useState("root");
  const [authType, setAuthType] = useState<"password" | "key">("password");
  const [secret, setSecret] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await apiFetch("/api/devops/credentials", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          group_name: groupName.trim() || "默认分组",
          username: username.trim() || "root",
          auth_type: authType,
          secret,
          passphrase,
        }),
      });
      setName("");
      setSecret("");
      setPassphrase("");
      setShowForm(false);
      onToast?.("凭证已 AES-256-GCM 加密存入本地凭证库");
      onRefresh();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(id: number) {
    if (!confirm("确认删除此凭证？已绑定该凭证的设备将取消关联。")) return;
    try {
      await apiFetch(`/api/devops/credentials/${id}`, { method: "DELETE" });
      onToast?.("凭证已删除");
      onRefresh();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "删除失败");
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div>
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-emerald-500" />
            <h3 className="text-sm font-bold text-[var(--text-strong)]">
              本地加密凭证库 (AES-256-GCM)
            </h3>
          </div>
          <p className="mt-0.5 text-xs text-[var(--muted)]">
            所有密码与 SSH 私钥均经本机独立主密钥 AES-256-GCM 加密落盘，不上传云端，可供多台服务器复用。
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-xs font-semibold text-white"
        >
          <Plus className="h-3.5 w-3.5" /> 新建共享凭证
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={handleCreate}
          className="grid gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 md:grid-cols-3"
        >
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            placeholder="凭证名称，如: 阿里云通用密钥"
            className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
          />
          <input
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
            placeholder="分组名"
            className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
          />
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            placeholder="SSH 用户名 (如 root / ubuntu)"
            className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
          />
          <div className="flex items-center gap-3 text-xs text-[var(--text)]">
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
              SSH 私钥 (PEM/OpenSSH)
            </label>
          </div>
          {authType === "key" && (
            <input
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              placeholder="私钥口令 Passphrase（可选）"
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)] md:col-span-2"
            />
          )}
          <div className="md:col-span-3">
            {authType === "password" ? (
              <input
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                required
                placeholder="输入 SSH 登录密码（保存后自动 AES-256 加密）"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
              />
            ) : (
              <textarea
                rows={4}
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                required
                placeholder="粘贴完整 SSH 私钥内容 (-----BEGIN OPENSSH PRIVATE KEY----- ...)"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
              />
            )}
          </div>
          <div className="flex justify-end gap-2 md:col-span-3">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--muted)]"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-white"
            >
              加密保存
            </button>
          </div>
        </form>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {credentials.map((cr) => (
          <div
            key={cr.id}
            className="flex flex-col justify-between rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-[var(--accent)]" />
                  <span className="text-sm font-bold text-[var(--text-strong)]">{cr.name}</span>
                </div>
                <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
                  {cr.group_name}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-xs text-[var(--muted)]">
                <span>用户: {cr.username}</span>
                <span>·</span>
                <span>{cr.auth_type === "key" ? "SSH 私钥" : "密码认证"}</span>
                <span>·</span>
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <Lock className="h-3 w-3" /> 已加密
                </span>
              </div>
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2.5 text-xs">
              <span className="text-[var(--muted)]">
                复用设备数: <b className="text-[var(--text-strong)]">{deviceRefCounts[cr.id] || 0}</b>
              </span>
              <button
                type="button"
                onClick={() => handleDelete(cr.id)}
                className="rounded p-1 text-[var(--muted)] hover:text-red-500"
                title="删除凭证"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ))}
        {credentials.length === 0 && (
          <div className="col-span-full rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-10 text-center text-xs text-[var(--muted)]">
            凭证库为空，点击「新建共享凭证」后可在添加服务器时直接勾选复用。
          </div>
        )}
      </div>
    </div>
  );
}

// ==================== 3. Network Tools (Live Ping SSE + LAN Scanner + Port Probe) ====================

export function NetworkToolsView({
  onQuickAddHost,
  onToast,
  allowLanScan = false,
}: {
  onQuickAddHost: (ip: string, port?: number) => void;
  onToast?: (msg: string) => void;
  allowLanScan?: boolean;
}) {
  // Live Ping SSE
  const [pingHost, setPingHost] = useState("223.5.5.5");
  const [pingCount, setPingCount] = useState(15);
  const [pinging, setPinging] = useState(false);
  const [samples, setSamples] = useState<PingSample[]>([]);
  const esRef = useRef<EventSource | null>(null);

  // LAN Scanner
  const [cidr, setCidr] = useState("");
  const [scanPorts, setScanPorts] = useState("22,80,443,3389");
  const [scanning, setScanning] = useState(false);
  const [lanResult, setLanResult] = useState<{ cidr: string; items: LANHost[] } | null>(null);

  // Batch Port Probe
  const [probeHost, setProbeHost] = useState(allowLanScan ? "127.0.0.1" : "");
  const [probePorts, setProbePorts] = useState("22,80,443,3001,3306,6379,8080");
  const [probing, setProbing] = useState(false);
  const [probeItems, setProbeItems] = useState<ProbeItem[]>([]);

  useEffect(() => {
    return () => {
      esRef.current?.close();
    };
  }, []);

  function startPing(e: FormEvent) {
    e.preventDefault();
    esRef.current?.close();
    setSamples([]);
    setPinging(true);
    const token = getToken() || "";
    const url = `${API_BASE}/api/devops/net/ping?host=${encodeURIComponent(
      pingHost.trim()
    )}&count=${pingCount}&token=${encodeURIComponent(token)}`;
    const es = new EventSource(url);
    esRef.current = es;
    es.addEventListener("ping", (ev) => {
      try {
        const d = JSON.parse((ev as MessageEvent).data) as PingSample;
        setSamples((prev) => [...prev, d]);
      } catch {
        /* ignore */
      }
    });
    es.addEventListener("done", () => {
      es.close();
      setPinging(false);
    });
    es.onerror = () => {
      es.close();
      setPinging(false);
    };
  }

  function stopPing() {
    esRef.current?.close();
    setPinging(false);
  }

  async function runLanScan(e: FormEvent) {
    e.preventDefault();
    setScanning(true);
    try {
      const ports = scanPorts
        .split(/[,\s]+/)
        .map((x) => Number(x.trim()))
        .filter((n) => n > 0 && n <= 65535);
      const data = await apiFetch<{ cidr: string; items: LANHost[] }>("/api/devops/net/scan", {
        method: "POST",
        body: JSON.stringify({ cidr: cidr.trim(), ports }),
      });
      setLanResult(data);
      if (!cidr.trim() && data.cidr) setCidr(data.cidr);
      onToast?.(`扫描 ${data.cidr} 完成，发现 ${data.items.length} 台活跃主机`);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "局域网扫描失败");
    } finally {
      setScanning(false);
    }
  }

  async function runPortProbe(e: FormEvent) {
    e.preventDefault();
    setProbing(true);
    try {
      const ports = probePorts
        .split(/[,\s]+/)
        .map((x) => Number(x.trim()))
        .filter((n) => n > 0 && n <= 65535);
      const data = await apiFetch<{ items: ProbeItem[] }>("/api/devops/net/probe", {
        method: "POST",
        body: JSON.stringify({ host: probeHost.trim(), ports }),
      });
      setProbeItems(data.items || []);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "端口探测失败");
    } finally {
      setProbing(false);
    }
  }

  const validLatencies = samples.filter((s) => s.latency_ms >= 0).map((s) => s.latency_ms);
  const minLat = validLatencies.length ? Math.min(...validLatencies) : 0;
  const maxLat = validLatencies.length ? Math.max(...validLatencies) : 0;
  const avgLat = validLatencies.length
    ? validLatencies.reduce((a, b) => a + b, 0) / validLatencies.length
    : 0;
  const lossPct = samples.length
    ? ((samples.length - validLatencies.length) * 100) / samples.length
    : 0;

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {/* 1. Live Ping SSE Curve */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:col-span-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Wifi className="h-4 w-4 text-emerald-500" />
            <h3 className="text-sm font-bold text-[var(--text-strong)]">
              实时 Ping 延迟监控曲线 (SSE)
            </h3>
          </div>
          <form onSubmit={startPing} className="flex flex-wrap items-center gap-2">
            <input
              value={pingHost}
              onChange={(e) => setPingHost(e.target.value)}
              required
              placeholder="目标 IP 或域名"
              className="w-44 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
            />
            <input
              type="number"
              min={1}
              max={60}
              value={pingCount}
              onChange={(e) => setPingCount(Number(e.target.value))}
              className="w-16 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 font-mono text-xs text-[var(--text-strong)]"
            />
            {pinging ? (
              <button
                type="button"
                onClick={stopPing}
                className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white"
              >
                <Square className="h-3 w-3" /> 停止
              </button>
            ) : (
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white"
              >
                <Play className="h-3 w-3" /> 开始 Ping
              </button>
            )}
          </form>
        </div>

        {/* Summary stats + SVG chart */}
        <div className="mt-3 grid gap-3 md:grid-cols-4">
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2.5 text-center">
            <div className="text-[11px] text-[var(--muted)]">平均延迟</div>
            <div className="font-mono text-base font-bold text-[var(--text-strong)]">
              {avgLat.toFixed(1)} ms
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2.5 text-center">
            <div className="text-[11px] text-[var(--muted)]">最小 / 最大</div>
            <div className="font-mono text-base font-bold text-[var(--text-strong)]">
              {minLat.toFixed(1)} / {maxLat.toFixed(1)} ms
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2.5 text-center">
            <div className="text-[11px] text-[var(--muted)]">丢包率</div>
            <div
              className={`font-mono text-base font-bold ${
                lossPct > 0 ? "text-red-500" : "text-emerald-600 dark:text-emerald-400"
              }`}
            >
              {lossPct.toFixed(1)}%
            </div>
          </div>
          <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2.5 text-center">
            <div className="text-[11px] text-[var(--muted)]">已采样</div>
            <div className="font-mono text-base font-bold text-[var(--text-strong)]">
              {samples.length} / {pingCount}
            </div>
          </div>
        </div>

        {samples.length > 0 && (
          <div className="dark-surface mt-3 rounded-lg border border-[#222834] bg-[#0c0f14] p-3">
            <svg viewBox="0 0 600 90" className="h-24 w-full">
              {(() => {
                const ceiling = Math.max(maxLat * 1.2, 10);
                const pts = samples.map((s, idx) => {
                  const x = samples.length === 1 ? 300 : (idx / (samples.length - 1)) * 580 + 10;
                  const y =
                    s.latency_ms < 0 ? 85 : 80 - (Math.min(s.latency_ms, ceiling) / ceiling) * 70;
                  return { x, y, lost: s.latency_ms < 0, val: s.latency_ms };
                });
                const lineStr = pts
                  .filter((p) => !p.lost)
                  .map((p) => `${p.x},${p.y}`)
                  .join(" ");
                return (
                  <>
                    <polyline
                      fill="none"
                      stroke="#34d399"
                      strokeWidth="2"
                      points={lineStr}
                    />
                    {pts.map((p, i) => (
                      <circle
                        key={i}
                        cx={p.x}
                        cy={p.y}
                        r={3.2}
                        fill={p.lost ? "#ef4444" : "#38bdf8"}
                      >
                        <title>{p.lost ? "超时" : `${p.val}ms`}</title>
                      </circle>
                    ))}
                  </>
                );
              })()}
            </svg>
            <div className="mt-2 max-h-28 overflow-y-auto font-mono text-[11px] text-[#93c5fd]">
              {samples.map((s) => (
                <div key={s.seq}>
                  #{s.seq} {s.latency_ms < 0 ? "[TIMEOUT]" : `${s.latency_ms}ms`} · {s.raw}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 2. LAN Device Discovery (Admin only) */}
      {allowLanScan && (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <div className="flex items-center gap-2">
          <Radar className="h-4 w-4 text-sky-500" />
          <h3 className="text-sm font-bold text-[var(--text-strong)]">局域网主机发现扫描器</h3>
        </div>
        <form onSubmit={runLanScan} className="mt-3 flex flex-wrap gap-2">
          <input
            value={cidr}
            onChange={(e) => setCidr(e.target.value)}
            placeholder="CIDR 留空自动识别本机网段，如 192.168.1.0/24"
            className="min-w-[180px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-strong)]"
          />
          <input
            value={scanPorts}
            onChange={(e) => setScanPorts(e.target.value)}
            placeholder="探测端口"
            className="w-32 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-strong)]"
          />
          <button
            type="submit"
            disabled={scanning}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
          >
            <Search className="h-3.5 w-3.5" /> {scanning ? "扫描中..." : "开始扫描"}
          </button>
        </form>
        <div className="mt-3 max-h-64 space-y-1.5 overflow-y-auto">
          {lanResult?.items.map((h) => (
            <div
              key={h.ip}
              className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-xs"
            >
              <div>
                <div className="font-mono font-semibold text-[var(--text-strong)]">{h.ip}</div>
                <div className="mt-0.5 flex flex-wrap gap-1">
                  {h.open_ports.map((p) => (
                    <span
                      key={p}
                      className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-600 dark:text-emerald-400"
                    >
                      :{p}
                    </span>
                  ))}
                  <span className="font-mono text-[10px] text-[var(--muted)]">
                    {h.latency_ms}ms
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onQuickAddHost(h.ip, h.open_ports.includes(22) ? 22 : h.open_ports[0])}
                className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-strong)] hover:border-[var(--accent)]"
              >
                <Plus className="h-3 w-3" /> 添加到资产库
              </button>
            </div>
          ))}
          {lanResult && lanResult.items.length === 0 && (
            <div className="py-6 text-center text-xs text-[var(--muted)]">
              网段 {lanResult.cidr} 未发现开放指定端口的主机
            </div>
          )}
        </div>
      </div>
      )}

      {/* 3. Batch Port Probe */}
      <div className={`rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 ${allowLanScan ? "" : "lg:col-span-2"}`}>
        <div className="flex items-center gap-2">
          <Network className="h-4 w-4 text-amber-500" />
          <h3 className="text-sm font-bold text-[var(--text-strong)]">TCP 批量端口连通探测</h3>
        </div>
        <form onSubmit={runPortProbe} className="mt-3 flex flex-wrap gap-2">
          <input
            value={probeHost}
            onChange={(e) => setProbeHost(e.target.value)}
            required
            placeholder="目标主机/IP"
            className="w-36 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-strong)]"
          />
          <input
            value={probePorts}
            onChange={(e) => setProbePorts(e.target.value)}
            required
            placeholder="端口列表，逗号分隔"
            className="min-w-[160px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 font-mono text-xs text-[var(--text-strong)]"
          />
          <button
            type="submit"
            disabled={probing}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
          >
            {probing ? "探测中..." : "立即探测"}
          </button>
        </form>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {probeItems.map((it) => (
            <div
              key={it.port}
              className={`flex items-center justify-between rounded-lg border px-3 py-2 font-mono text-xs ${
                it.open
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                  : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--muted)]"
              }`}
            >
              <span className="font-bold">:{it.port}</span>
              <span className="text-[11px]">{it.open ? `OPEN ${it.latency_ms}ms` : "CLOSED"}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
