"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUpDown,
  Flame,
  Plus,
  Power,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { apiFetch, formatBytes } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace-context";
import { useDevOpsTopBar } from "./devops-topbar";

interface FirewallPortItem {
  port: number;
  protocol: string;
  open: boolean;
  listening: boolean;
  process: string;
  is_system: boolean;
  rule_action: string;
  rx_bytes: number;
  tx_bytes: number;
  total_bytes: number;
}

interface FirewallStatus {
  engine: string;
  enabled: boolean;
  raw_info: string;
  ports: FirewallPortItem[];
}

type SortField = "port" | "rx_bytes" | "tx_bytes" | "total_bytes";

export default function DevOpsFirewallPage() {
  useDevOpsTopBar("设备防火墙");
  const { selectedDevice, showToast, currentUser } = useWorkspace();
  const isLocal = Boolean(selectedDevice.is_local || selectedDevice.id === 0);
  const isAdmin = currentUser?.role === "admin";
  const blockedLocal = isLocal && !isAdmin;
  const targetDeviceId = isLocal ? 0 : selectedDevice.id;

  const [status, setStatus] = useState<FirewallStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [errMsg, setErrMsg] = useState("");
  const [busy, setBusy] = useState(false);

  // Filters & Sort
  const [openFilter, setOpenFilter] = useState<"all" | "open" | "closed">("all");
  const [sysFilter, setSysFilter] = useState<"all" | "system" | "app">("all");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortField>("total_bytes");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>({});

  // Add Port Form
  const [newPort, setNewPort] = useState("");
  const [newProto, setNewProto] = useState<"tcp" | "udp">("tcp");
  const [newAction, setNewAction] = useState<"open" | "close">("open");

  const fwReqSeqRef = useRef(0);
  const sshPort = !selectedDevice.is_local && selectedDevice.port > 0 ? selectedDevice.port : 22;

  const loadFirewall = useCallback(async () => {
    if (blockedLocal) return;
    const seq = ++fwReqSeqRef.current;
    setLoading(true);
    setErrMsg("");
    try {
      const res = await apiFetch<FirewallStatus>(
        `/api/devops/devices/${targetDeviceId}/firewall`
      );
      if (seq !== fwReqSeqRef.current) return;
      setStatus(res);
    } catch (err) {
      if (seq !== fwReqSeqRef.current) return;
      setStatus(null);
      setErrMsg(err instanceof Error ? err.message : "读取防火墙状态失败");
    } finally {
      if (seq === fwReqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [targetDeviceId, blockedLocal]);

  useEffect(() => {
    setStatus(null);
    setSelectedKeys({});
    if (blockedLocal) return;
    loadFirewall();
    const timer = setInterval(loadFirewall, 10000);
    return () => {
      fwReqSeqRef.current++;
      clearInterval(timer);
    };
  }, [loadFirewall, blockedLocal]);

  const filteredPorts = useMemo(() => {
    const list = status?.ports || [];
    const q = search.trim().toLowerCase();
    return list
      .filter((p) => {
        if (openFilter === "open" && !p.open) return false;
        if (openFilter === "closed" && p.open) return false;
        if (sysFilter === "system" && !p.is_system) return false;
        if (sysFilter === "app" && p.is_system) return false;
        if (q) {
          const hay = `${p.port} ${p.protocol} ${p.process} ${p.rule_action}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const diff = a[sortBy] - b[sortBy];
        return sortDir === "asc" ? diff : -diff;
      });
  }, [status?.ports, openFilter, sysFilter, search, sortBy, sortDir]);

  function toggleSort(field: SortField) {
    if (sortBy === field) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(field);
      setSortDir("desc");
    }
  }

  async function toggleEngine() {
    if (!status) return;
    setBusy(true);
    try {
      await apiFetch(`/api/devops/devices/${targetDeviceId}/firewall/toggle`, {
        method: "POST",
        body: JSON.stringify({ engine: status.engine, enabled: !status.enabled }),
      });
      showToast(status.enabled ? "已关闭防火墙" : "已开启防火墙");
      await loadFirewall();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  async function handlePortAction(port: number, protocol: string, action: "open" | "close" | "delete"): Promise<boolean> {
    if (!status) return false;
    if ((port === 22 || port === sshPort) && action !== "open") {
      if (!window.confirm(`警告：关闭或删除 SSH 端口 ${port} 可能导致远程断连！确定继续吗？`)) {
        return false;
      }
    }
    setBusy(true);
    try {
      await apiFetch(`/api/devops/devices/${targetDeviceId}/firewall/port`, {
        method: "POST",
        body: JSON.stringify({ engine: status.engine, port, protocol, action }),
      });
      showToast(`端口 ${port}/${protocol} 操作成功 (${action})`);
      await loadFirewall();
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : "端口操作失败");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function onAddPortRule(e: FormEvent) {
    e.preventDefault();
    const p = Number(newPort);
    if (!p || p < 1 || p > 65535) {
      showToast("请输入有效端口号 (1-65535)");
      return;
    }
    const ok = await handlePortAction(p, newProto, newAction);
    if (ok) setNewPort("");
  }

  async function batchAction(action: "open" | "close") {
    if (!status) return;
    const picked = filteredPorts.filter((p) => selectedKeys[`${p.port}/${p.protocol}`]);
    const targets = picked.length > 0 ? picked : filteredPorts;
    if (targets.length === 0) {
      showToast("当前没有可批量操作的端口");
      return;
    }
    if (
      !window.confirm(
        `确定一键${action === "open" ? "放行开启" : "关闭封禁"} ${targets.length} 个端口吗？（前后端自动保护 SSH 端口 ${sshPort}${sshPort !== 22 ? " 与 22" : ""}）`
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await apiFetch<{ count: number }>(
        `/api/devops/devices/${targetDeviceId}/firewall/batch`,
        {
          method: "POST",
          body: JSON.stringify({
            engine: status.engine,
            action,
            ports: targets.map((t) => ({ port: t.port, protocol: t.protocol })),
          }),
        }
      );
      showToast(`批量执行完成，已处理 ${res.count} 个端口`);
      setSelectedKeys({});
      await loadFirewall();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "批量操作失败");
    } finally {
      setBusy(false);
    }
  }

  if (blockedLocal) {
    return (
      <div className="mx-auto max-w-2xl rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center shadow-sm">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-500/15 text-amber-500">
          <Flame className="h-7 w-7" />
        </div>
        <h2 className="mt-4 text-lg font-bold text-[var(--text-strong)]">
          请先选择一台远程服务器
        </h2>
        <p className="mt-1.5 text-sm text-[var(--muted)]">
          宿主机本机防火墙仅管理员可操作。请前往「设备总览」添加或选择您自己的远程 SSH 服务器后管理其防火墙规则。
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
    <div className="space-y-5">
      {/* Top Engine Banner */}
      <div className="glass-card flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <Flame className="h-5 w-5 text-amber-400" />
            <h1 className="text-lg font-bold text-[var(--text-strong)]">
              设备防火墙 · {selectedDevice.name} ({selectedDevice.host})
            </h1>
            <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 font-mono text-xs font-semibold text-[var(--accent-text)]">
              自动识别引擎: {(status?.engine || "探测中").toUpperCase()}
            </span>
            {status && (
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  status.enabled
                    ? "bg-emerald-500/15 text-emerald-400"
                    : "bg-rose-500/15 text-rose-400"
                }`}
              >
                {status.enabled ? (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" /> 已启用
                  </>
                ) : (
                  <>
                    <ShieldAlert className="h-3.5 w-3.5" /> 未启用
                  </>
                )}
              </span>
            )}
          </div>
          <p className="text-xs text-[var(--muted)]">
            智能识别本机 Windows 防火墙及 Linux UFW / Firewalld / iptables / nftables，支持一键批量开关与单端口控制，实时统计端口流量（10s 自动刷新）
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {status && (status.engine === "ufw" || status.engine === "firewalld" || status.engine === "windows-firewall") && (
            <button
              type="button"
              disabled={busy}
              onClick={toggleEngine}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                status.enabled
                  ? "border border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
                  : "bg-emerald-500 text-slate-950 hover:bg-emerald-400"
              }`}
            >
              <Power className="h-3.5 w-3.5" />
              {status.enabled ? "关闭防火墙总开关" : "开启防火墙总开关"}
            </button>
          )}
          <button
            type="button"
            onClick={loadFirewall}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] hover:border-[var(--accent)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            刷新
          </button>
        </div>
      </div>

      {errMsg && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
          {errMsg}
        </div>
      )}

      {/* Add Single Port Rule + Batch Actions */}
      <div className="glass-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <form onSubmit={onAddPortRule} className="flex flex-wrap items-center gap-2">
          <input
            type="number"
            min={1}
            max={65535}
            required
            value={newPort}
            onChange={(e) => setNewPort(e.target.value)}
            placeholder="端口号，如 443"
            className="w-36 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-1.5 font-mono text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          />
          <select
            value={newProto}
            onChange={(e) => setNewProto(e.target.value as "tcp" | "udp")}
            className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-1.5 font-mono text-xs text-[var(--text)]"
          >
            <option value="tcp">TCP</option>
            <option value="udp">UDP</option>
          </select>
          <select
            value={newAction}
            onChange={(e) => setNewAction(e.target.value as "open" | "close")}
            className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-1.5 text-xs text-[var(--text)]"
          >
            <option value="open">放行开启</option>
            <option value="close">拒绝关闭</option>
          </select>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
          >
            <Plus className="h-3.5 w-3.5" /> 添加规则
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => batchAction("open")}
            className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-400 hover:bg-emerald-500/20"
          >
            一键开启所选/筛选端口
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => batchAction("close")}
            className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-400 hover:bg-rose-500/20"
          >
            一键关闭所选/筛选端口
          </button>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5">
            {(
              [
                ["all", "全部状态"],
                ["open", "已开启"],
                ["closed", "已关闭"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setOpenFilter(val)}
                className={`rounded-md px-2.5 py-1 transition ${
                  openFilter === val
                    ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent-text)]"
                    : "text-[var(--muted)] hover:text-[var(--text-strong)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5">
            {(
              [
                ["all", "全部应用"],
                ["system", "系统应用"],
                ["app", "非系统/业务应用"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setSysFilter(val)}
                className={`rounded-md px-2.5 py-1 transition ${
                  sysFilter === val
                    ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent-text)]"
                    : "text-[var(--muted)] hover:text-[var(--text-strong)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--muted)]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="筛选端口或进程名..."
            className="w-52 rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-8 pr-3 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>
      </div>

      {/* Ports & Real-time Traffic Table */}
      <div className="glass-card overflow-x-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--border)] bg-[var(--surface-2)]/60 font-mono text-[11px] text-[var(--muted)]">
            <tr>
              <th className="w-9 px-3 py-3">选</th>
              <th className="px-3 py-3">
                <button
                  type="button"
                  onClick={() => toggleSort("port")}
                  className="inline-flex items-center gap-1 hover:text-[var(--text-strong)]"
                >
                  端口 / 协议 <ArrowUpDown className="h-3 w-3" />
                </button>
              </th>
              <th className="px-3 py-3">进程 / 类型</th>
              <th className="px-3 py-3">状态</th>
              <th className="px-3 py-3">
                <button
                  type="button"
                  onClick={() => toggleSort("rx_bytes")}
                  className="inline-flex items-center gap-1 hover:text-[var(--text-strong)]"
                >
                  入站流量 <ArrowUpDown className="h-3 w-3" />
                </button>
              </th>
              <th className="px-3 py-3">
                <button
                  type="button"
                  onClick={() => toggleSort("tx_bytes")}
                  className="inline-flex items-center gap-1 hover:text-[var(--text-strong)]"
                >
                  出站流量 <ArrowUpDown className="h-3 w-3" />
                </button>
              </th>
              <th className="px-3 py-3">
                <button
                  type="button"
                  onClick={() => toggleSort("total_bytes")}
                  className="inline-flex items-center gap-1 hover:text-[var(--text-strong)]"
                >
                  总流量 <ArrowUpDown className="h-3 w-3" />
                </button>
              </th>
              <th className="px-3 py-3 text-right">单独控制</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {filteredPorts.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-10 text-center text-[var(--muted)]">
                  {loading ? "正在读取远程服务器端口与流量..." : "没有匹配的端口记录"}
                </td>
              </tr>
            ) : (
              filteredPorts.map((p) => {
                const key = `${p.port}/${p.protocol}`;
                return (
                  <tr key={key} className="hover:bg-[var(--surface-2)]/40">
                    <td className="px-3 py-2.5">
                      <input
                        type="checkbox"
                        checked={Boolean(selectedKeys[key])}
                        onChange={(e) =>
                          setSelectedKeys((prev) => ({
                            ...prev,
                            [key]: e.target.checked,
                          }))
                        }
                      />
                    </td>
                    <td className="px-3 py-2.5 font-mono font-semibold text-[var(--text-strong)]">
                      {p.port}
                      <span className="ml-1.5 rounded bg-[var(--surface-2)] px-1.5 py-0.5 text-[10px] font-normal uppercase text-[var(--muted)]">
                        {p.protocol}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[var(--text)]">
                          {p.process || "-"}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] ${
                            p.is_system
                              ? "bg-amber-500/15 text-amber-400"
                              : "bg-sky-500/15 text-sky-400"
                          }`}
                        >
                          {p.is_system ? "系统" : "业务"}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          p.open
                            ? "bg-emerald-500/15 text-emerald-400"
                            : "bg-rose-500/15 text-rose-400"
                        }`}
                      >
                        {p.open ? "已开启" : "已关闭"}
                        {p.listening ? " · 监听中" : ""}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[var(--text)]">
                      {formatBytes(p.rx_bytes)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[var(--text)]">
                      {formatBytes(p.tx_bytes)}
                    </td>
                    <td className="px-3 py-2.5 font-mono font-semibold text-[var(--accent-text)]">
                      {formatBytes(p.total_bytes)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            handlePortAction(p.port, p.protocol, p.open ? "close" : "open")
                          }
                          className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                            p.open
                              ? "border border-rose-500/40 bg-rose-500/10 text-rose-400 hover:bg-rose-500/20"
                              : "border border-emerald-500/40 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20"
                          }`}
                        >
                          {p.open ? "关闭端口" : "开启端口"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handlePortAction(p.port, p.protocol, "delete")}
                          className="rounded p-1 text-[var(--muted)] hover:text-rose-400"
                          title="删除规则"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
