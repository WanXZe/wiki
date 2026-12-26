"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowLeft, Code, Eye, ExternalLink, Download, ShieldCheck } from "lucide-react";
import { API_BASE, apiFetch, Skill } from "@/lib/api";
import { MarkdownView } from "@/components/MarkdownView";
import { CopyButton } from "@/components/CopyButton";

export default function SkillDetailPage({
  params,
}: {
  params?: Record<string, string>;
}) {
  const slug = params?.slug;
  const [skill, setSkill] = useState<Skill | null>(null);
  const [mode, setMode] = useState<"preview" | "raw">("preview");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    setError("");
    setSkill(null);
    apiFetch<Skill>(`/api/skills/${encodeURIComponent(slug)}`)
      .then((res) => {
        if (!cancelled) setSkill(res);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message || "加载失败");
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  function downloadMd() {
    if (!skill) return;
    const blob = new Blob([skill.content], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${skill.slug}.md`;
    document.body.appendChild(a);
    a.click();
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 100);
  }

  if (error) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center">
        <p className="text-sm text-rose-500">{error}</p>
        <Link href="/skills" className="mt-4 inline-block text-sm text-[var(--accent-text)] hover:underline">
          返回 Skill 仓库
        </Link>
      </div>
    );
  }

  if (!skill) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center text-sm text-[var(--muted)]">
        加载 Skill 中...
      </div>
    );
  }

  const origin = API_BASE || (typeof window !== "undefined" ? window.location.origin : "");
  const rawUrl = `${origin}/api/raw/skills/${encodeURIComponent(skill.slug)}`;

  return (
    <div className="w-full space-y-5">
      <Link
        href="/skills"
        className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)] hover:text-[var(--accent-text)]"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        返回 Skill 仓库
      </Link>

      <div className="glass-card rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold text-[var(--text-strong)]">{skill.name}</h1>
              <span className="rounded bg-[var(--surface-2)] px-2 py-0.5 font-mono text-xs text-[var(--text)]">
                v{skill.version}
              </span>
              {skill.author_name && (
                <span className="rounded bg-[var(--surface-2)] px-2 py-0.5 font-mono text-xs text-[var(--muted)]">
                  作者 @{skill.author_name}
                </span>
              )}
              {!skill.is_public && (
                <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-xs text-amber-500">
                  <ShieldCheck className="h-3.5 w-3.5" /> 私有
                </span>
              )}
            </div>
            <p className="mt-2 text-sm text-[var(--muted)]">{skill.description}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <CopyButton text={skill.content} label="复制完整内容" />
            <button
              type="button"
              onClick={downloadMd}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-strong)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
            >
              <Download className="h-3.5 w-3.5" />
              下载 .md
            </button>
            <a
              href={rawUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-strong)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
            >
              Raw <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono text-xs text-[var(--text)]">
          <span className="truncate">
            {skill.is_public
              ? `curl -fsSL "${rawUrl}" -o SKILL.md`
              : `curl -fsSL -H "Authorization: Bearer <TOKEN>" "${rawUrl}" -o SKILL.md`}
          </span>
          <CopyButton
            text={
              skill.is_public
                ? `curl -fsSL "${rawUrl}" -o SKILL.md`
                : `curl -fsSL -H "Authorization: Bearer <TOKEN>" "${rawUrl}" -o SKILL.md`
            }
            label="复制命令"
          />
        </div>
      </div>

      <div className="glass-card rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-2.5">
          <span className="font-mono text-xs text-[var(--muted)]">{skill.slug}.md</span>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => setMode("preview")}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs ${
                mode === "preview"
                  ? "bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]"
                  : "text-[var(--muted)] hover:text-[var(--text-strong)]"
              }`}
            >
              <Eye className="h-3.5 w-3.5" /> 渲染视图
            </button>
            <button
              type="button"
              onClick={() => setMode("raw")}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs ${
                mode === "raw"
                  ? "bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]"
                  : "text-[var(--muted)] hover:text-[var(--text-strong)]"
              }`}
            >
              <Code className="h-3.5 w-3.5" /> 源码
            </button>
          </div>
        </div>

        <div className="p-6">
          {mode === "preview" ? (
            <MarkdownView content={skill.content} />
          ) : (
            <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-xs leading-relaxed text-[var(--text)]">
              {skill.content}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
}
