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
        <div className="glass-card relative flex flex-wrap items-center justify-between gap-4 overflow-hidden rounded-2xl border border-[var(--accent-ring)] bg-gradient-to-r from-[var(--accent-soft)] via-[var(--surface)] to-[var(--surface)] p-5 shadow-sm sm:p-6">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -right-12 -top-12 h-44 w-44 rounded-full bg-[var(--accent)] opacity-10 blur-3xl"
          />
          <div className="relative space-y-1.5">
            <div className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-[var(--accent-text)]">
              <Sparkles className="h-3.5 w-3.5" />
              RANDOM SPACE EXPLORER
            </div>
            <h1 className="text-lg font-bold tracking-tight text-[var(--text-strong)] sm:text-xl">
              随机主页 · 正在漫游「{picked?.space || "admin"}」空间
            </h1>
            <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs text-[var(--muted)]">
              <span>全站空间：</span>
              {spaces.map((sp) => (
                <span
                  key={sp}
                  className={`rounded-full px-2 py-0.5 font-mono text-[11px] transition-colors ${
                    sp === picked?.space
                      ? "bg-[var(--accent)] font-semibold text-[var(--accent-fg)] shadow-sm"
                      : "border border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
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
            className="relative inline-flex items-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-xs font-semibold text-[var(--accent-fg)] shadow-md transition-all hover:brightness-110 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] disabled:cursor-not-allowed disabled:opacity-60"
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
