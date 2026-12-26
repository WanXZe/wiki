"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  ExternalLink,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, getToken, Skill } from "@/lib/api";
import { CopyButton } from "@/components/CopyButton";
import { useWorkspace } from "@/lib/workspace-context";

export default function SkillsUnifiedPage() {
  const { currentUser, showToast, setTopBarContent } = useWorkspace();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  const [loading, setLoading] = useState(true);

  // Integrated inline manager/editor state
  const [showEditor, setShowEditor] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [fSlug, setFSlug] = useState("");
  const [fName, setFName] = useState("");
  const [fCategory, setFCategory] = useState("DevOps");
  const [fVersion, setFVersion] = useState("1.0.0");
  const [fDesc, setFDesc] = useState("");
  const [fTags, setFTags] = useState("");
  const [fContent, setFContent] = useState("");
  const [fPublic, setFPublic] = useState(true);
  const [formErr, setFormErr] = useState("");

  async function load() {
    setLoading(true);
    try {
      const res = await apiFetch<{ items: Skill[] }>("/api/skills");
      setSkills(res.items);
    } catch {
      setSkills([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, [currentUser?.uid]);

  const categories = useMemo(
    () => Array.from(new Set(skills.map((s) => s.category))).sort(),
    [skills]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return skills.filter((s) => {
      if (category && s.category !== category) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.slug.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.content.toLowerCase().includes(q)
      );
    });
  }, [skills, query, category]);

  const openNew = useCallback(() => {
    if (!getToken()) {
      showToast("请先登录账号再新建 Skill");
      return;
    }
    setEditingId(null);
    setFSlug("");
    setFName("");
    setFCategory("DevOps");
    setFVersion("1.0.0");
    setFDesc("");
    setFTags("");
    setFContent(
      "---\nname: my-skill\ndescription: 一句话说明触发条件与适用场景\n---\n\n# 执行步骤\n\n1. ...\n"
    );
    setFPublic(true);
    setFormErr("");
    setShowEditor(true);
  }, [showToast]);

  useEffect(() => {
    setTopBarContent(
      <>
        <div className="flex items-center gap-2.5">
          <span className="text-sm font-semibold text-[var(--text-strong)]">
            个人 Skill 仓库
          </span>
          <span className="font-mono text-xs text-[var(--muted)]">
            共 {skills.length} 项
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--muted)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索 Skill 名称、slug 或内容..."
              className="w-44 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] py-1.5 pl-8 pr-3 text-xs text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--accent)] focus:outline-none sm:w-60"
            />
          </div>
          <button
            type="button"
            onClick={openNew}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
          >
            <Plus className="h-3.5 w-3.5" /> 新建 Skill
          </button>
        </div>
      </>
    );
    return () => setTopBarContent(null);
  }, [skills.length, query, openNew, setTopBarContent]);

  function openEdit(s: Skill) {
    if (!getToken()) {
      showToast("请先登录账号再编辑 Skill");
      return;
    }
    setEditingId(s.id);
    setFSlug(s.slug);
    setFName(s.name);
    setFCategory(s.category);
    setFVersion(s.version);
    setFDesc(s.description);
    setFTags(s.tags.join(", "));
    setFContent(s.content);
    setFPublic(s.is_public);
    setFormErr("");
    setShowEditor(true);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setFormErr("");
    const tags = fTags
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    const payload = {
      slug: fSlug,
      name: fName,
      category: fCategory,
      version: fVersion,
      description: fDesc,
      content: fContent,
      tags,
      is_public: fPublic,
    };
    try {
      if (editingId) {
        await apiFetch(`/api/skills/${editingId}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        showToast("Skill 已更新");
      } else {
        await apiFetch("/api/skills", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        showToast("Skill 已创建");
      }
      setShowEditor(false);
      await load();
    } catch (err) {
      setFormErr(err instanceof Error ? err.message : "保存失败");
    }
  }

  async function removeSkill(s: Skill) {
    if (!window.confirm(`确定删除 Skill「${s.name}」吗？`)) return;
    try {
      await apiFetch(`/api/skills/${s.id}`, { method: "DELETE" });
      showToast("Skill 已删除");
      await load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败");
    }
  }

  return (
    <div className="space-y-6">
      {/* Integrated Inline Editor Panel */}
      {showEditor && (
        <form
          onSubmit={onSubmit}
          className="glass-card space-y-4 rounded-2xl border border-[var(--accent-ring)] bg-[var(--surface)] p-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[var(--text-strong)]">
              {editingId ? `编辑 Skill #${editingId}` : "新建 Skill"}
            </h2>
            <button
              type="button"
              onClick={() => setShowEditor(false)}
              className="rounded p-1 text-[var(--muted)] hover:text-[var(--text-strong)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input
              required
              value={fName}
              onChange={(e) => setFName(e.target.value)}
              placeholder="Skill 名称"
              className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
            <input
              required
              value={fSlug}
              onChange={(e) => setFSlug(e.target.value)}
              placeholder="slug，如：linux-tuning"
              className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
            <input
              value={fCategory}
              onChange={(e) => setFCategory(e.target.value)}
              placeholder="分类，如：DevOps"
              className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
            <input
              value={fVersion}
              onChange={(e) => setFVersion(e.target.value)}
              placeholder="版本号，如：1.0.0"
              className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-[1.5fr_1fr_auto]">
            <input
              value={fDesc}
              onChange={(e) => setFDesc(e.target.value)}
              placeholder="简短描述适用场景"
              className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
            <input
              value={fTags}
              onChange={(e) => setFTags(e.target.value)}
              placeholder="标签，逗号分隔"
              className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
            <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-xs text-[var(--text)]">
              <input
                type="checkbox"
                checked={fPublic}
                onChange={(e) => setFPublic(e.target.checked)}
              />
              公开可见
            </label>
          </div>

          <textarea
            rows={12}
            value={fContent}
            onChange={(e) => setFContent(e.target.value)}
            placeholder="完整 SKILL.md 内容..."
            className="w-full rounded-xl border border-[var(--border)] bg-[var(--input-bg)] p-3 font-mono text-xs leading-relaxed text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
          />

          {formErr && <p className="text-xs text-rose-400">{formErr}</p>}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowEditor(false)}
              className="rounded-lg border border-[var(--border)] px-4 py-2 text-xs text-[var(--muted)]"
            >
              取消
            </button>
            <button
              type="submit"
              className="rounded-lg bg-sky-500 px-5 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
            >
              保存 Skill
            </button>
          </div>
        </form>
      )}

      {/* Category Filter Pills */}
      {categories.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setCategory("")}
            className={`rounded-full px-3 py-1 text-xs transition ${
              category === ""
                ? "bg-sky-500 font-medium text-slate-950"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text-strong)]"
            }`}
          >
            全部分类
          </button>
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCategory(category === c ? "" : c)}
              className={`rounded-full px-3 py-1 text-xs transition ${
                category === c
                  ? "bg-sky-500 font-medium text-slate-950"
                  : "border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text-strong)]"
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      )}

      {/* Skill Cards Grid (Browse + Manage Unified) */}
      <div className="grid gap-4 md:grid-cols-2">
        {loading ? (
          <div className="col-span-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center text-sm text-[var(--muted)]">
            加载 Skill 仓库中...
          </div>
        ) : filtered.length === 0 ? (
          <div className="col-span-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center text-sm text-[var(--muted)]">
            暂无匹配的 Skill
          </div>
        ) : (
          filtered.map((skill) => {
            const encodedSlug = encodeURIComponent(skill.slug);
            const origin =
              API_BASE || (typeof window !== "undefined" ? window.location.origin : "");
            const rawUrl = `${origin}/api/raw/skills/${encodedSlug}`;
            const curlCmd = skill.is_public
              ? `curl -fsSL "${rawUrl}"`
              : `curl -fsSL -H "Authorization: Bearer <YOUR_TOKEN>" "${rawUrl}"`;
            return (
              <div
                key={skill.id}
                className="glass-card flex flex-col justify-between rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 transition hover:border-[var(--accent)]"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <Link
                      href={`/skills/${encodedSlug}`}
                      className="text-base font-semibold text-[var(--text-strong)] hover:text-[var(--accent-text)]"
                    >
                      {skill.name}
                    </Link>
                    <div className="flex items-center gap-1.5">
                      {skill.author_name && (
                        <span className="rounded bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[11px] text-[var(--muted)]">
                          @{skill.author_name}
                        </span>
                      )}
                      {!skill.is_public && (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-400">
                          <ShieldCheck className="h-3 w-3" /> 私有
                        </span>
                      )}
                      <span className="rounded bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[11px] text-[var(--muted)]">
                        v{skill.version}
                      </span>
                    </div>
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[var(--muted)]">
                    {skill.description}
                  </p>
                </div>

                <div className="mt-4 space-y-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded border border-[var(--accent-ring)] bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] text-[var(--accent-text)]">
                      {skill.category}
                    </span>
                    {skill.tags.map((t) => (
                      <span
                        key={t}
                        className="rounded bg-[var(--surface-2)] px-2 py-0.5 text-[11px] text-[var(--muted)]"
                      >
                        #{t}
                      </span>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-3">
                    <Link
                      href={`/skills/${encodedSlug}`}
                      className="rounded-md bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)] hover:opacity-85"
                    >
                      详情
                    </Link>
                    <CopyButton text={skill.content} label="复制" />
                    <CopyButton text={curlCmd} label="curl" />
                    <a
                      href={rawUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-[var(--muted)] hover:text-[var(--accent-text)]"
                    >
                      Raw <ExternalLink className="h-3 w-3" />
                    </a>

                    {Boolean(
                      currentUser &&
                        (currentUser.uid === skill.user_id || currentUser.role === "admin")
                    ) && (
                      <div className="ml-auto flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEdit(skill)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                        >
                          <Pencil className="h-3 w-3" /> 编辑
                        </button>
                        <button
                          type="button"
                          onClick={() => removeSkill(skill)}
                          className="rounded-md border border-[var(--border)] p-1 text-[var(--muted)] hover:border-rose-500/40 hover:text-rose-400"
                          title="删除 Skill"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
