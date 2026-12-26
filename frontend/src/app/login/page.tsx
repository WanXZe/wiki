"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useState } from "react";
import { Lock, UserPlus } from "lucide-react";
import { apiFetch, setToken } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace-context";

function AuthForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = searchParams.get("next") || "/blog";
  const { refreshUser, showToast } = useWorkspace();

  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPwd, setConfirmPwd] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");

    if (mode === "register") {
      if (!/^[a-zA-Z0-9_]{3,32}$/.test(username.trim())) {
        setError("用户名仅支持 3~32 位字母、数字或下划线");
        return;
      }
      if (password.length < 6) {
        setError("密码长度至少 6 位");
        return;
      }
      if (password !== confirmPwd) {
        setError("两次输入的密码不一致");
        return;
      }
    }

    setLoading(true);
    try {
      const endpoint = mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const res = await apiFetch<{ token: string }>(endpoint, {
        method: "POST",
        body: JSON.stringify({ username: username.trim(), password }),
      });
      setToken(res.token);
      await refreshUser();
      showToast(mode === "login" ? "登录成功" : "注册成功，已自动登录");
      router.push(nextPath.startsWith("/") ? nextPath : "/blog");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : mode === "login" ? "登录失败" : "注册失败");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto mt-12 max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-xl sm:p-8">
      <div className="flex items-center gap-2.5">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent-ring)]">
          {mode === "login" ? <Lock className="h-4 w-4" /> : <UserPlus className="h-4 w-4" />}
        </span>
        <div>
          <h1 className="text-lg font-bold text-[var(--text-strong)]">
            {mode === "login" ? "账号登录" : "注册新账号"}
          </h1>
          <p className="text-xs text-[var(--muted)]">
            {mode === "login"
              ? "登录进入你的个人空间、Skill 与 DevOps 工作台"
              : "注册普通成员账号，自动分配独立空间与资产隔离"}
          </p>
        </div>
      </div>

      {/* Dual Tab Switcher */}
      <div className="mt-5 grid grid-cols-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0.5 text-xs font-semibold">
        <button
          type="button"
          onClick={() => {
            setMode("login");
            setError("");
          }}
          className={`rounded-md py-1.5 transition ${
            mode === "login"
              ? "bg-[var(--accent)] text-[var(--accent-fg)]"
              : "text-[var(--muted)] hover:text-[var(--text-strong)]"
          }`}
        >
          登录
        </button>
        <button
          type="button"
          onClick={() => {
            setMode("register");
            setError("");
          }}
          className={`rounded-md py-1.5 transition ${
            mode === "register"
              ? "bg-[var(--accent)] text-[var(--accent-fg)]"
              : "text-[var(--muted)] hover:text-[var(--text-strong)]"
          }`}
        >
          注册
        </button>
      </div>

      <form onSubmit={onSubmit} className="mt-5 space-y-4">
        <div>
          <label className="block text-xs font-medium text-[var(--text)]">用户名</label>
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            autoComplete="username"
            placeholder={mode === "register" ? "3~32 位字母/数字/下划线" : "请输入用户名"}
            className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text-strong)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-[var(--text)]">密码</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            placeholder={mode === "register" ? "至少 6 位字符" : "请输入密码"}
            className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text-strong)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        {mode === "register" && (
          <div>
            <label className="block text-xs font-medium text-[var(--text)]">确认密码</label>
            <input
              type="password"
              value={confirmPwd}
              onChange={(e) => setConfirmPwd(e.target.value)}
              required
              autoComplete="new-password"
              placeholder="再次输入密码"
              className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text-strong)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        )}

        {error && (
          <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-500 dark:text-rose-300">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-lg bg-[var(--accent)] py-2 text-sm font-semibold text-[var(--accent-fg)] transition hover:opacity-90 disabled:opacity-50"
        >
          {loading
            ? mode === "login"
              ? "验证中..."
              : "注册中..."
            : mode === "login"
            ? "登录"
            : "注册并登录"}
        </button>
      </form>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-xs text-[var(--muted)]">加载中...</div>}>
      <AuthForm />
    </Suspense>
  );
}
