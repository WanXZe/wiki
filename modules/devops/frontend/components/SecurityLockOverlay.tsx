"use client";

import { FormEvent, useEffect, useState } from "react";
import { Fingerprint, KeyRound, Lock, ShieldCheck, Unlock, X } from "lucide-react";
import { apiFetch } from "@/lib/api";

const PASSKEY_ID_KEY = "devhub_applock_passkey_id";

function randomBytes(len: number): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(new ArrayBuffer(len));
  crypto.getRandomValues(buf);
  return buf;
}

function toBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function SecurityLockOverlay({
  locked,
  onUnlock,
  onLockNow,
  showSettings,
  onCloseSettings,
  onToast,
}: {
  locked: boolean;
  onUnlock: () => void;
  onLockNow: () => void;
  showSettings: boolean;
  onCloseSettings: () => void;
  onToast?: (msg: string) => void;
}) {
  const [pinInput, setPinInput] = useState("");
  const [unlockErr, setUnlockErr] = useState("");
  const [newPin, setNewPin] = useState("");
  const [hasPasskey, setHasPasskey] = useState(false);
  const [webAuthnSupported, setWebAuthnSupported] = useState(false);

  useEffect(() => {
    setWebAuthnSupported(typeof window !== "undefined" && Boolean(window.PublicKeyCredential));
    try {
      setHasPasskey(Boolean(localStorage.getItem(PASSKEY_ID_KEY)));
    } catch {
      /* ignore */
    }
  }, [showSettings, locked]);

  async function handleEnrollPasskey() {
    if (!window.PublicKeyCredential) {
      onToast?.("当前浏览器不支持 WebAuthn / Windows Hello");
      return;
    }
    try {
      const cred = (await navigator.credentials.create({
        publicKey: {
          challenge: randomBytes(32),
          rp: { name: "DevHub SSH Workbench", id: window.location.hostname },
          user: {
            id: randomBytes(16),
            name: "admin@devhub.local",
            displayName: "DevHub Admin",
          },
          pubKeyCredParams: [
            { type: "public-key", alg: -7 },
            { type: "public-key", alg: -257 },
          ],
          authenticatorSelection: {
            authenticatorAttachment: "platform",
            userVerification: "required",
          },
          timeout: 60000,
        },
      })) as PublicKeyCredential | null;
      if (cred) {
        localStorage.setItem(PASSKEY_ID_KEY, toBase64Url(cred.rawId));
        setHasPasskey(true);
        onToast?.("已绑定本机生物识别（Windows Hello / Touch ID）");
      }
    } catch (err) {
      onToast?.(err instanceof Error ? `绑定取消或失败: ${err.message}` : "生物识别绑定失败");
    }
  }

  async function handleBiometricUnlock() {
    setUnlockErr("");
    try {
      const storedId = localStorage.getItem(PASSKEY_ID_KEY);
      if (!storedId || !window.PublicKeyCredential) {
        setUnlockErr("未绑定本机生物识别凭证，请使用 PIN 解锁");
        return;
      }
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge: randomBytes(32),
          rpId: window.location.hostname,
          allowCredentials: [
            {
              type: "public-key",
              id: fromBase64Url(storedId),
            },
          ],
          userVerification: "required",
          timeout: 60000,
        },
      });
      if (assertion) {
        onUnlock();
        onToast?.("生物识别验证通过，工作台已解锁");
      }
    } catch (err) {
      setUnlockErr(err instanceof Error ? err.message : "生物识别验证失败");
    }
  }

  async function handlePinUnlock(e: FormEvent) {
    e.preventDefault();
    setUnlockErr("");
    try {
      await apiFetch("/api/devops/applock/verify", {
        method: "POST",
        body: JSON.stringify({ pin: pinInput }),
      });
      setPinInput("");
      onUnlock();
    } catch (err) {
      setUnlockErr(err instanceof Error ? err.message : "PIN 码验证失败");
    }
  }

  async function handleSavePin(e: FormEvent) {
    e.preventDefault();
    if (newPin.trim().length < 4) {
      onToast?.("PIN 码至少 4 位");
      return;
    }
    try {
      await apiFetch("/api/devops/applock/set", {
        method: "POST",
        body: JSON.stringify({ pin: newPin.trim(), enabled: true }),
      });
      setNewPin("");
      onToast?.("应用安全锁 PIN 已更新");
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "保存 PIN 失败");
    }
  }

  return (
    <>
      {/* Lock Screen Overlay */}
      {locked && (
        <div className="dark-surface fixed inset-0 z-[100] flex items-center justify-center bg-[#090c10]/95 backdrop-blur-md">
          <div className="w-full max-w-sm rounded-2xl border border-[#2a3140] bg-[#131720] p-6 text-center text-[#e6edf3] shadow-2xl">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/15 text-[#34d399]">
              <Lock className="h-6 w-6" />
            </div>
            <h2 className="mt-3 text-base font-bold">SSH 工作台已安全锁定</h2>
            <p className="mt-1 text-xs text-[#8b949e]">
              后台 SSH 会话保持存活，解锁后即可恢复交互
            </p>

            {hasPasskey && webAuthnSupported && (
              <button
                type="button"
                onClick={handleBiometricUnlock}
                className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500"
              >
                <Fingerprint className="h-4 w-4" />
                使用 Windows Hello / Touch ID 解锁
              </button>
            )}

            <form onSubmit={handlePinUnlock} className="mt-4 space-y-2.5">
              <input
                type="password"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="输入安全锁 PIN 码（未设置可输入任意 4 位）"
                className="w-full rounded-lg border border-[#2a3140] bg-[#0c0f14] px-3 py-2 text-center font-mono text-sm tracking-widest text-[#e6edf3] outline-none focus:border-[#34d399]"
              />
              {unlockErr && <p className="text-xs text-red-400">{unlockErr}</p>}
              <button
                type="submit"
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#2a3140] bg-[#1a2230] px-4 py-2 text-xs font-medium text-[#e6edf3] hover:border-[#34d399]"
              >
                <Unlock className="h-3.5 w-3.5" /> PIN 码解锁
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Security Lock Settings Modal */}
      {showSettings && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="dark-surface w-full max-w-md rounded-xl border border-[#2a3140] bg-[#131720] p-5 text-[#e6edf3] shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#34d399]" />
                <h3 className="text-sm font-bold">工作台安全锁 (WebAuthn + PIN)</h3>
              </div>
              <button
                type="button"
                onClick={onCloseSettings}
                className="text-[#8b949e] hover:text-[#e6edf3]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {/* Biometric Passkey */}
              <div className="rounded-lg border border-[#222834] bg-[#0c0f14] p-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="flex items-center gap-1.5 text-xs font-semibold">
                      <Fingerprint className="h-4 w-4 text-[#38bdf8]" />
                      本机生物识别 (Windows Hello / Touch ID)
                    </div>
                    <p className="mt-0.5 text-[11px] text-[#8b949e]">
                      {hasPasskey
                        ? "已绑定本机平台认证器，锁屏后支持一键指纹/面容解锁"
                        : "调用浏览器 WebAuthn 绑定本机硬件生物识别"}
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    {hasPasskey && (
                      <button
                        type="button"
                        onClick={() => {
                          localStorage.removeItem(PASSKEY_ID_KEY);
                          setHasPasskey(false);
                          onToast?.("已解除生物识别绑定");
                        }}
                        className="rounded border border-[#2a3140] px-2 py-1 text-[11px] text-red-300"
                      >
                        解绑
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleEnrollPasskey}
                      disabled={!webAuthnSupported}
                      className="rounded bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-40"
                    >
                      {hasPasskey ? "重新绑定" : "立即绑定"}
                    </button>
                  </div>
                </div>
              </div>

              {/* PIN Setting */}
              <form
                onSubmit={handleSavePin}
                className="rounded-lg border border-[#222834] bg-[#0c0f14] p-3"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <KeyRound className="h-4 w-4 text-[#fbbf24]" />
                  备用 PIN 解锁码 (SHA-256 本地哈希)
                </div>
                <div className="mt-2 flex gap-2">
                  <input
                    type="password"
                    value={newPin}
                    onChange={(e) => setNewPin(e.target.value)}
                    placeholder="输入 4~16 位新 PIN 码"
                    className="flex-1 rounded border border-[#2a3140] bg-[#131720] px-2.5 py-1.5 font-mono text-xs text-[#e6edf3] outline-none focus:border-[#34d399]"
                  />
                  <button
                    type="submit"
                    className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    保存 PIN
                  </button>
                </div>
              </form>
            </div>

            <div className="mt-5 flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  onCloseSettings();
                  onLockNow();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600/20 px-3 py-1.5 text-xs font-semibold text-amber-300 hover:bg-amber-600/35"
              >
                <Lock className="h-3.5 w-3.5" /> 立即锁定工作台
              </button>
              <button
                type="button"
                onClick={onCloseSettings}
                className="rounded border border-[#2a3140] px-3 py-1.5 text-xs text-[#8b949e]"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
