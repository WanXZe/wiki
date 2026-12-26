"use client";

import { useCallback, useEffect, useState } from "react";
import { Dices, RefreshCw, Sparkles } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { BlogWorkspace, type BlogNote } from "./blog-workspace";

export default function BlogRandomHomePage() {
  const [picked, setPicked] = useState<BlogNote | null>(null);
  const [spaces, setSpaces] = useState<string[]>([]);
  const [rolling, setRolling] = useState(false);

  const rollRandom = useCallback(async (excludeSlug?: string) => {
    setRolling(true);
    try {
      const [randRes, spRes] = await Promise.all([
        apiFetch<{ note: BlogNote | null; space: string }>(
          `/api/blog/random${excludeSlug ? `?exclude_slug=${encodeURIComponent(excludeSlug)}` : ""}`
        ),
        apiFetch<{ spaces: string[] }>("/api/blog/spaces").catch(() => ({ spaces: [] })),
      ]);
      setPicked(randRes.note);
      setSpaces(spRes.spaces);
    } finally {
      setRolling(false);
    }
  }, []);

  useEffect(() => {
    rollRandom();
  }, [rollRandom]);

  return (
    <BlogWorkspace
      initialSpace={picked?.space || "admin"}
      initialSlug={picked?.slug || ""}
      headerSlot={
        <div className="glass-card flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--accent-ring)] bg-gradient-to-r from-[var(--accent-soft)] via-[var(--surface)] to-[var(--surface)] p-5">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-mono text-[var(--accent-text)]">
              <Sparkles className="h-3.5 w-3.5" />
              RANDOM SPACE EXPLORER
            </div>
            <h1 className="text-lg font-bold text-[var(--text-strong)]">
              随机主页 · 正在漫游「{picked?.space || "admin"}」空间
            </h1>
            <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs text-[var(--muted)]">
              <span>全站空间：</span>
              {spaces.map((sp) => (
                <span
                  key={sp}
                  className={`rounded-full px-2 py-0.5 font-mono text-[11px] ${
                    sp === picked?.space
                      ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                      : "border border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]"
                  }`}
                >
                  {sp}
                </span>
              ))}
            </div>
          </div>

          <button
            type="button"
            disabled={rolling}
            onClick={() => rollRandom(picked?.slug)}
            className="inline-flex items-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-xs font-semibold text-slate-950 shadow-lg transition hover:bg-sky-400 disabled:opacity-60"
          >
            {rolling ? (
              <RefreshCw className="h-4 w-4 animate-spin" />
            ) : (
              <Dices className="h-4 w-4" />
            )}
            换一个随机主页
          </button>
        </div>
      }
    />
  );
}
