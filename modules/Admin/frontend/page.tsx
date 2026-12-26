"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Ban,
  BookOpen,
  Check,
  Copy,
  HardDrive,
  KeyRound,
  LayoutDashboard,
  RefreshCw,
  Search,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  UserX,
  Users,
  X,
} from "lucide-react";
import { apiFetch, formatBytes, formatDate } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace-context";

interface AdminOverview {
  users: {
    total: number;
    active: number;
    disabled: number;
    admins: number;
  };
  content: {
    notes: number;
    comments: number;
    skills: number;
    devices: number;
    traffic_logs: number;
    active_bans: number;
    upload_bytes: number;
  };
  server_time: string;
}

interface AdminUserDetail {
  id: number;
  username: string;
  email?: string;
  role: string;
  status: string;
  created_at: string;
  notes_count: number;
  skills_count: number;
  devices_count: number;
  used_bytes: number;
  quota_bytes: number;
}

function generateStrongPassword(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint32Array(16);
    crypto.getRandomValues(buf);
    return Array.from(buf, (n) => chars[n % chars.length]).join("");
  }
  let out = "";
  for (let i = 0; i < 16; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export default function AdminDashboardPage() {
  const pathname = usePathname();
  const { currentUser, setTopBarContent, showToast } = useWorkspace();
  const isUsersTab = pathname.includes("/HowManyUsers");

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [users, setUsers] = useState<AdminUserDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);

  // Filters
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "disabled">("all");

  // Reset Password Modal
  const [pwdModal, setPwdModal] = useState<{
    user: AdminUserDetail;
    newPassword: string;
    copied: boolean;
  } | null>(null);
  const [savingPwd, setSavingPwd] = useState(false);

  // Quota Modal
  const [quotaModal, setQuotaModal] = useState<{
    user: AdminUserDetail;
    mb: string;
  } | null>(null);
  const [savingQuota, setSavingQuota] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, us] = await Promise.all([
        apiFetch<AdminOverview>("/api/admin/overview"),
        apiFetch<{ items: AdminUserDetail[] }>("/api/admin/users/detail"),
      ]);
      setOverview(ov);
      setUsers(us.items || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "加载后台数据失败");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    setTopBarContent(
      <>
        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-ring)] bg-[var(--accent-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--accent-text)]">
            <Shield className="h-3.5 w-3.5" />
            管理员后台
          </span>
          <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0.5 text-xs">
            <Link
              href="/OnlyAdminCanAccess"
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                !isUsersTab
                  ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                  : "text-[var(--muted)] hover:text-[var(--text-strong)]"
              }`}
            >
              <LayoutDashboard className="h-3.5 w-3.5" />
              系统总览
            </Link>
            <Link
              href="/OnlyAdminCanAccess/HowManyUsers"
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition ${
                isUsersTab
                  ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                  : "text-[var(--muted)] hover:text-[var(--text-strong)]"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              网站所有用户 ({users.length})
            </Link>
          </div>
        </div>
        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:text-[var(--accent-text)] disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          刷新数据
        </button>
      </>
    );
    return () => setTopBarContent(null);
  }, [isUsersTab, users.length, loading, loadData, setTopBarContent]);

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (statusFilter !== "all" && u.status !== statusFilter) return false;
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        (u.email || "").toLowerCase().includes(q) ||
        u.role.toLowerCase().includes(q) ||
        String(u.id).includes(q)
      );
    });
  }, [users, search, statusFilter]);

  async function toggleStatus(u: AdminUserDetail) {
    const nextStatus = u.status === "disabled" ? "active" : "disabled";
    if (
      nextStatus === "disabled" &&
      !window.confirm(`确定禁用用户「${u.username}」吗？禁用后其当前令牌将立即失效。`)
    ) {
      return;
    }
    setBusyId(u.id);
    try {
      await apiFetch(`/api/admin/users/${u.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status: nextStatus }),
      });
      showToast(
        nextStatus === "disabled"
          ? `已禁用用户 ${u.username}（令牌已即时失效）`
          : `已恢复启用用户 ${u.username}`
      );
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "更新状态失败");
    } finally {
      setBusyId(null);
    }
  }

  async function handleResetPassword(e: FormEvent) {
    e.preventDefault();
    if (!pwdModal) return;
    if (pwdModal.newPassword.length < 6 || new TextEncoder().encode(pwdModal.newPassword).length > 72) {
      showToast("新密码长度须为 6 位以上且不超过 72 字节");
      return;
    }
    setSavingPwd(true);
    try {
      await apiFetch(`/api/admin/users/${pwdModal.user.id}/password`, {
        method: "PATCH",
        body: JSON.stringify({ new_password: pwdModal.newPassword }),
      });
      showToast(`已重置用户「${pwdModal.user.username}」的登录密码`);
      setPwdModal(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "修改密码失败");
    } finally {
      setSavingPwd(false);
    }
  }

  async function handleSaveQuota(e: FormEvent) {
    e.preventDefault();
    if (!quotaModal) return;
    setSavingQuota(true);
    try {
      await apiFetch("/api/blog/quota", {
        method: "POST",
        body: JSON.stringify({
          space: quotaModal.user.username,
          mb: Math.max(0, Math.floor(Number(quotaModal.mb) || 0)),
        }),
      });
      showToast(`已更新「${quotaModal.user.username}」博客空间配额`);
      setQuotaModal(null);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "配额修改失败");
    } finally {
      setSavingQuota(false);
    }
  }

  async function handleDeleteUser(u: AdminUserDetail) {
    const confirmInput = window.prompt(
      `高危操作：删除用户「${u.username}」将同时清理其所有博客文章、上传附件、Skill 与 DevOps 远程资产！\n\n请输入该用户名 "${u.username}" 确认永久删除：`
    );
    if (confirmInput !== u.username) {
      if (confirmInput !== null) showToast("输入的用户名不匹配，已取消删除");
      return;
    }
    setBusyId(u.id);
    try {
      await apiFetch(`/api/admin/users/${u.id}`, { method: "DELETE" });
      showToast(`已永久删除用户「${u.username}」及其名下数据`);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除用户失败");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="glass-card rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between text-xs text-[var(--muted)]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text)]">
              <Users className="h-4 w-4 text-[var(--accent)]" /> 全站用户数
            </span>
            <span className="font-mono text-[11px] text-emerald-500">
              活跃 {overview?.users.active ?? "-"}
            </span>
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-[var(--text-strong)]">
            {overview?.users.total ?? "--"}
          </div>
          <div className="mt-1.5 flex items-center gap-3 text-[11px] text-[var(--muted)]">
            <span>管理员 {overview?.users.admins ?? 0}</span>
            <span>禁用 {overview?.users.disabled ?? 0}</span>
          </div>
        </div>

        <div className="glass-card rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between text-xs text-[var(--muted)]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text)]">
              <BookOpen className="h-4 w-4 text-sky-500" /> 博客与 Skill
            </span>
            <span className="font-mono text-[11px]">评论 {overview?.content.comments ?? 0}</span>
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-[var(--text-strong)]">
            {overview ? `${overview.content.notes} 篇 / ${overview.content.skills} 个` : "--"}
          </div>
          <div className="mt-1.5 text-[11px] text-[var(--muted)]">
            全站博客附件占用 {formatBytes(overview?.content.upload_bytes ?? 0)}
          </div>
        </div>

        <div className="glass-card rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between text-xs text-[var(--muted)]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text)]">
              <Server className="h-4 w-4 text-emerald-500" /> 托管远程设备
            </span>
            <span className="font-mono text-[11px]">AES-256 加密</span>
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-[var(--text-strong)]">
            {overview?.content.devices ?? "--"}
          </div>
          <div className="mt-1.5 text-[11px] text-[var(--muted)]">
            所有成员独立隔离的 SSH 服务器资产总数
          </div>
        </div>

        <div className="glass-card rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex items-center justify-between text-xs text-[var(--muted)]">
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text)]">
              <Activity className="h-4 w-4 text-amber-500" /> 流量日志与封禁
            </span>
            <span className="inline-flex items-center gap-1 font-mono text-[11px] text-rose-500">
              <Ban className="h-3 w-3" /> 封禁 {overview?.content.active_bans ?? 0}
            </span>
          </div>
          <div className="mt-2 font-mono text-2xl font-bold text-[var(--text-strong)]">
            {overview?.content.traffic_logs ?? "--"}
          </div>
          <div className="mt-1.5 text-[11px] text-[var(--muted)]">
            已启用 50,000 条自动滚动清理保护
          </div>
        </div>
      </div>

      {/* User Management Table */}
      <div className="glass-card rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
          <div>
            <h1 className="flex items-center gap-2 text-base font-bold text-[var(--text-strong)]">
              <Users className="h-4 w-4 text-[var(--accent)]" />
              全站成员账号与权限管理
            </h1>
            <p className="mt-0.5 text-xs text-[var(--muted)]">
              支持启用/禁用账号（令牌实时失效）、管理员强制修改密码、分配博客配额以及级联删除普通账号。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索用户名 / ID..."
                className="w-44 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] py-1.5 pl-8 pr-2.5 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as "all" | "active" | "disabled")}
              className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2.5 py-1.5 text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
            >
              <option value="all">全部状态</option>
              <option value="active">仅正常</option>
              <option value="disabled">仅已禁用</option>
            </select>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border)] bg-[var(--surface-2)] text-[11px] uppercase text-[var(--muted)]">
              <tr>
                <th className="px-3 py-2.5">ID / 用户名</th>
                <th className="px-3 py-2.5">角色</th>
                <th className="px-3 py-2.5">状态</th>
                <th className="px-3 py-2.5">文章 / Skill / 设备</th>
                <th className="px-3 py-2.5">博客空间用量 / 配额</th>
                <th className="px-3 py-2.5">注册时间</th>
                <th className="px-3 py-2.5 text-right">管理操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {filteredUsers.map((u) => {
                const isSelf = currentUser?.uid === u.id;
                const isAdmin = u.role === "admin";
                const pct = u.quota_bytes > 0 ? Math.min(100, (u.used_bytes * 100) / u.quota_bytes) : 0;
                return (
                  <tr key={u.id} className="hover:bg-[var(--surface-2)]/50">
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] text-[var(--muted)]">#{u.id}</span>
                        <span className="font-semibold text-[var(--text-strong)]">{u.username}</span>
                        {isSelf && (
                          <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-text)]">
                            当前登录
                          </span>
                        )}
                      </div>
                      {u.email && (
                        <div className="mt-0.5 font-mono text-[11px] text-[var(--muted)]">{u.email}</div>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      {isAdmin ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                          <ShieldCheck className="h-3 w-3" /> 管理员
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-[11px] text-[var(--text)]">
                          普通成员
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3">
                      {u.status === "disabled" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold text-rose-500">
                          <ShieldAlert className="h-3 w-3" /> 已禁用
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                          正常
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-3 font-mono text-[11px] text-[var(--text)]">
                      {u.notes_count} 篇 · {u.skills_count} Skill · {u.devices_count} 台
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center gap-2 font-mono text-[11px]">
                        <span className="text-[var(--text)]">
                          {formatBytes(u.used_bytes)} / {formatBytes(u.quota_bytes)}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setQuotaModal({
                              user: u,
                              mb: String(Math.round(u.quota_bytes / (1024 * 1024))),
                            })
                          }
                          className="rounded border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--accent-text)] hover:border-[var(--accent)]"
                          title="调整空间配额"
                        >
                          调额
                        </button>
                      </div>
                      <div className="mt-1 h-1.5 w-32 overflow-hidden rounded-full bg-[var(--surface-2)]">
                        <div
                          className={`h-full rounded-full ${
                            pct >= 90 ? "bg-rose-500" : pct >= 75 ? "bg-amber-500" : "bg-[var(--accent)]"
                          }`}
                          style={{ width: `${Math.max(2, pct)}%` }}
                        />
                      </div>
                    </td>
                    <td className="px-3 py-3 font-mono text-[11px] text-[var(--muted)]">
                      {formatDate(u.created_at)}
                    </td>
                    <td className="px-3 py-3">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={busyId === u.id}
                          onClick={() =>
                            setPwdModal({
                              user: u,
                              newPassword: "",
                              copied: false,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px] font-medium text-[var(--text-strong)] transition hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                          title="修改该用户登录密码"
                        >
                          <KeyRound className="h-3 w-3" /> 改密码
                        </button>

                        {!isAdmin && !isSelf && (
                          <>
                            <button
                              type="button"
                              disabled={busyId === u.id}
                              onClick={() => toggleStatus(u)}
                              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium transition ${
                                u.status === "disabled"
                                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-400"
                                  : "border-amber-500/40 bg-amber-500/10 text-amber-600 hover:bg-amber-500/20 dark:text-amber-400"
                              }`}
                            >
                              {u.status === "disabled" ? (
                                <>
                                  <UserCheck className="h-3 w-3" /> 启用
                                </>
                              ) : (
                                <>
                                  <UserX className="h-3 w-3" /> 禁用
                                </>
                              )}
                            </button>

                            <button
                              type="button"
                              disabled={busyId === u.id}
                              onClick={() => handleDeleteUser(u)}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-500 transition hover:bg-rose-500/20"
                              title="永久删除用户及其数据"
                            >
                              <Trash2 className="h-3 w-3" /> 删除
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filteredUsers.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-xs text-[var(--muted)]">
                    暂无匹配的用户记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Reset Password Modal */}
      {pwdModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <form
            onSubmit={handleResetPassword}
            className="w-full max-w-md space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-bold text-[var(--text-strong)]">
                <KeyRound className="h-4 w-4 text-[var(--accent)]" />
                修改用户密码 · {pwdModal.user.username}
              </h3>
              <button
                type="button"
                onClick={() => setPwdModal(null)}
                className="rounded p-1 text-[var(--muted)] hover:text-[var(--text-strong)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-[var(--muted)]">
                新密码（6~72 字节，支持点击右侧一键生成随机 UUID 强密码）
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  required
                  minLength={6}
                  maxLength={72}
                  value={pwdModal.newPassword}
                  onChange={(e) =>
                    setPwdModal({ ...pwdModal, newPassword: e.target.value, copied: false })
                  }
                  placeholder="输入新密码..."
                  className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  onClick={() =>
                    setPwdModal({
                      ...pwdModal,
                      newPassword: generateStrongPassword(),
                      copied: false,
                    })
                  }
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 text-xs text-[var(--text)] hover:border-[var(--accent)]"
                  title="随机生成 UUID 强密码"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" /> 生成
                </button>
                {pwdModal.newPassword && (
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(pwdModal.newPassword);
                      setPwdModal({ ...pwdModal, copied: true });
                    }}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2 text-xs text-[var(--text)] hover:border-[var(--accent)]"
                    title="复制新密码"
                  >
                    {pwdModal.copied ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPwdModal(null)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--muted)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingPwd}
                className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-fg)] disabled:opacity-60"
              >
                {savingPwd ? "保存中..." : "确认修改密码"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Quota Modal */}
      {quotaModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <form
            onSubmit={handleSaveQuota}
            className="w-full max-w-sm space-y-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-sm font-bold text-[var(--text-strong)]">
                <HardDrive className="h-4 w-4 text-[var(--accent)]" />
                调整博客配额 · {quotaModal.user.username}
              </h3>
              <button
                type="button"
                onClick={() => setQuotaModal(null)}
                className="rounded p-1 text-[var(--muted)] hover:text-[var(--text-strong)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-2">
              <label className="block text-xs text-[var(--muted)]">
                空间配额（MB，填 0 恢复默认 200 MB，上限 10240 MB）
              </label>
              <input
                type="number"
                step={1}
                min={0}
                max={10240}
                value={quotaModal.mb}
                onChange={(e) => setQuotaModal({ ...quotaModal, mb: e.target.value })}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono text-xs text-[var(--text-strong)] outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setQuotaModal(null)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--muted)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingQuota}
                className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-xs font-semibold text-[var(--accent-fg)] disabled:opacity-60"
              >
                {savingQuota ? "保存中..." : "保存配额"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
