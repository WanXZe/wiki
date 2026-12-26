"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, Suspense, useEffect, useState } from "react";
import { KeyRound, Lock, Mail, Send, UserPlus } from "lucide-react";
import { ApiError, apiFetch, setToken } from "@/lib/api";
import { useWorkspace } from "@/lib/workspace-context";

type AuthMode = "login" | "register" | "reset";

interface AuthConfigResp {
  otp_enabled: boolean;
  disable_register: boolean;
}

function AuthForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = searchParams.get("next") || "/blog";
  const { refreshUser, showToast } = useWorkspace();

  const [mode, setMode] = useState<AuthMode>("login");
  const [otpEnabled, setOtpEnabled] = useState(false);
  const [disableRegister, setDisableRegister] = useState(false);

  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPwd, setConfirmPwd] = useState("");

  const [sendingOtp, setSendingOtp] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState("");
  const [infoMsg, setInfoMsg] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    apiFetch<AuthConfigResp>("/api/auth/config")
      .then((res) => {
        setOtpEnabled(Boolean(res?.otp_enabled));
        setDisableRegister(Boolean(res?.disable_register));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  function switchMode(next: AuthMode) {
    setMode(next);
    setError("");
    setInfoMsg("");
    setOtpCode("");
    setCooldown(0);
  }

  function utf8ByteLen(s: string) {
    return new TextEncoder().encode(s).length;
  }

  function resolveSafeNext(raw: string): string {
    if (!raw || raw.startsWith("//") || raw.startsWith("/\\")) return "/blog";
    try {
      const u = new URL(raw, window.location.origin);
      if (u.origin !== window.location.origin || u.pathname === "/login") return "/blog";
      return `${u.pathname}${u.search}${u.hash}`;
    } catch {
      return "/blog";
    }
  }

  async function handleSendOtp() {
    setError("");
    setInfoMsg("");
    const trimmedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError("请先输入有效的邮箱地址");
      return;
    }
    const purpose = mode === "reset" ? "reset_password" : "register";
    setSendingOtp(true);
    try {
      const res = await apiFetch<{ ok: boolean; cooldown_sec?: number }>("/api/auth/otp/send", {
        method: "POST",
        body: JSON.stringify({ email: trimmedEmail, purpose }),
      });
      const sec = res?.cooldown_sec && res.cooldown_sec > 0 ? res.cooldown_sec : 60;
      setCooldown(sec);
      setInfoMsg(`验证码已发送至 ${trimmedEmail}，请查收邮件（含垃圾箱）`);
      showToast("邮箱验证码已发送");
    } catch (err) {
      if (err instanceof ApiError && typeof err.data?.retry_after === "number" && err.data.retry_after > 0) {
        setCooldown(Math.ceil(err.data.retry_after));
      }
      setError(err instanceof Error ? err.message : "发送验证码失败");
    } finally {
      setSendingOtp(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setInfoMsg("");

    if (mode === "register") {
      if (!/^[a-zA-Z0-9_]{3,32}$/.test(username.trim())) {
        setError("用户名仅支持 3~32 位字母、数字或下划线");
        return;
      }
      if (otpEnabled) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
          setError("请输入有效的邮箱地址");
          return;
        }
        if (otpCode.trim().length < 4) {
          setError("请输入邮箱收到的验证码");
          return;
        }
      }
      if (password.length < 6 || utf8ByteLen(password) > 72) {
        setError("密码长度须在 6 位以上且不超过 72 字节");
        return;
      }
      if (password !== confirmPwd) {
        setError("两次输入的密码不一致");
        return;
      }
    }

    if (mode === "reset") {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        setError("请输入已绑定的邮箱地址");
        return;
      }
      if (otpCode.trim().length < 4) {
        setError("请输入邮箱验证码");
        return;
      }
      if (password.length < 6 || utf8ByteLen(password) > 72) {
        setError("新密码长度须在 6 位以上且不超过 72 字节");
        return;
      }
      if (password !== confirmPwd) {
        setError("两次输入的新密码不一致");
        return;
      }
    }

    setLoading(true);
    try {
      if (mode === "reset") {
        await apiFetch<{ ok: boolean }>("/api/auth/reset-password", {
          method: "POST",
          body: JSON.stringify({
            email: email.trim().toLowerCase(),
            otp_code: otpCode.trim(),
            new_password: password,
          }),
        });
        showToast("密码重置成功，请使用新密码登录");
        setPassword("");
        setConfirmPwd("");
        setOtpCode("");
        setUsername(email.trim().toLowerCase());
        setMode("login");
        setInfoMsg("密码已重置，请登录");
        return;
      }

      const endpoint = mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const payload =
        mode === "login"
          ? { username: username.trim(), password }
          : {
              username: username.trim(),
              password,
              email: email.trim().toLowerCase(),
              otp_code: otpCode.trim(),
            };
      const res = await apiFetch<{ token: string }>(endpoint, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setToken(res.token);
      const user = await refreshUser();
      if (!user) {
        setError("登录态校验失败，请重试");
        return;
      }
      showToast(mode === "login" ? "登录成功" : "注册成功，已自动登录");
      router.push(resolveSafeNext(nextPath));
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : mode === "login"
          ? "登录失败"
          : mode === "register"
          ? "注册失败"
          : "重置密码失败"
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto mt-12 max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 shadow-xl sm:p-8">
      <div className="flex items-center gap-2.5">
        <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent-ring)]">
          {mode === "login" ? (
            <Lock className="h-4 w-4" />
          ) : mode === "register" ? (
            <UserPlus className="h-4 w-4" />
          ) : (
            <KeyRound className="h-4 w-4" />
          )}
        </span>
        <div>
          <h1 className="text-lg font-bold text-[var(--text-strong)]">
            {mode === "login" ? "账号登录" : mode === "register" ? "注册新账号" : "邮箱找回密码"}
          </h1>
          <p className="text-xs text-[var(--muted)]">
            {mode === "login"
              ? "登录进入你的个人空间、Skill 与 DevOps 工作台"
              : mode === "register"
              ? otpEnabled
                ? "通过邮箱验证码完成注册，自动分配独立空间"
                : "注册普通成员账号，自动分配独立空间与资产隔离"
              : "验证已绑定邮箱后即可设置新密码"}
          </p>
        </div>
      </div>

      {/* Mode Switcher */}
      <div
        className={`mt-5 grid rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0.5 text-xs font-semibold ${
          otpEnabled && !disableRegister
            ? "grid-cols-3"
            : disableRegister && !otpEnabled
            ? "grid-cols-1"
            : "grid-cols-2"
        }`}
      >
        <button
          type="button"
          onClick={() => switchMode("login")}
          className={`rounded-md py-1.5 transition ${
            mode === "login"
              ? "bg-[var(--accent)] text-[var(--accent-fg)]"
              : "text-[var(--muted)] hover:text-[var(--text-strong)]"
          }`}
        >
          登录
        </button>
        {!disableRegister && (
          <button
            type="button"
            onClick={() => switchMode("register")}
            className={`rounded-md py-1.5 transition ${
              mode === "register"
                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                : "text-[var(--muted)] hover:text-[var(--text-strong)]"
            }`}
          >
            注册
          </button>
        )}
        {otpEnabled && (
          <button
            type="button"
            onClick={() => switchMode("reset")}
            className={`rounded-md py-1.5 transition ${
              mode === "reset"
                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                : "text-[var(--muted)] hover:text-[var(--text-strong)]"
            }`}
          >
            找回密码
          </button>
        )}
      </div>

      <form onSubmit={onSubmit} className="mt-5 space-y-4">
        {mode !== "reset" && (
          <div>
            <label className="block text-xs font-medium text-[var(--text)]">
              {mode === "login" ? "用户名 / 邮箱" : "用户名"}
            </label>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              autoComplete="username"
              placeholder={
                mode === "register" ? "3~32 位字母/数字/下划线" : "请输入用户名或已绑定邮箱"
              }
              className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text-strong)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>
        )}

        {(mode === "reset" || (mode === "register" && otpEnabled)) && (
          <>
            <div>
              <label className="flex items-center gap-1 text-xs font-medium text-[var(--text)]">
                <Mail className="h-3.5 w-3.5 text-[var(--accent)]" />
                邮箱地址
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoComplete="email"
                placeholder="name@example.com"
                className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text-strong)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[var(--text)]">邮箱验证码</label>
              <div className="mt-1 flex gap-2">
                <input
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  required
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  placeholder="输入 6 位验证码"
                  className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono text-sm text-[var(--text-strong)] focus:border-[var(--accent)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleSendOtp}
                  disabled={sendingOtp || cooldown > 0}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-xs font-semibold text-[var(--text-strong)] transition hover:border-[var(--accent)] hover:text-[var(--accent-text)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />
                  {sendingOtp ? "发送中..." : cooldown > 0 ? `${cooldown}s` : "发送验证码"}
                </button>
              </div>
            </div>
          </>
        )}

        <div>
          <label className="block text-xs font-medium text-[var(--text)]">
            {mode === "reset" ? "新密码" : "密码"}
          </label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            placeholder={mode === "login" ? "请输入密码" : "至少 6 位字符"}
            className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text-strong)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        {(mode === "register" || mode === "reset") && (
          <div>
            <label className="block text-xs font-medium text-[var(--text)]">
              {mode === "reset" ? "确认新密码" : "确认密码"}
            </label>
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

        {infoMsg && (
          <p className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-600 dark:text-emerald-300">
            {infoMsg}
          </p>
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
              : mode === "register"
              ? "注册中..."
              : "重置中..."
            : mode === "login"
            ? "登录"
            : mode === "register"
            ? "注册并登录"
            : "确认重置密码"}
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
