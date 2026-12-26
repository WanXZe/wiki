"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  MessageSquare,
  Pencil,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, formatBytes, formatDate, getToken } from "@/lib/api";
import { MarkdownView } from "@/components/MarkdownView";
import { useWorkspace, type BlogWallConfig } from "@/lib/workspace-context";

export interface BlogNote {
  id: number;
  space: string;
  category: string;
  slug: string;
  title: string;
  summary: string;
  content: string;
  tags: string[];
  published: boolean;
  created_at: string;
  updated_at: string;
}

interface BlogComment {
  id: number;
  note_slug: string;
  author: string;
  content: string;
  created_at: string;
}

interface SpaceUsage {
  space: string;
  notes_bytes: number;
  media_bytes: number;
  used_bytes: number;
  quota_bytes: number;
  percent: number;
  files: { name: string; size: number; url: string; mod_time: string }[];
}

interface TreeNode {
  path: string;
  name: string;
  children: TreeNode[];
  notes: { id: number; slug: string; title: string; category: string }[];
}

function buildCategoryTree(notes: BlogNote[], extraCats: string[]): TreeNode[] {
  const rootMap = new Map<string, TreeNode>();

  const ensureNode = (fullPath: string): TreeNode => {
    const clean = fullPath.trim().replace(/^\/+|\/+$/g, "") || "默认分类";
    if (rootMap.has(clean)) return rootMap.get(clean)!;
    const segs = clean.split("/").filter(Boolean);
    let acc = "";
    let last: TreeNode | null = null;
    for (const seg of segs) {
      acc = acc ? `${acc}/${seg}` : seg;
      let node = rootMap.get(acc);
      if (!node) {
        node = { path: acc, name: seg, children: [], notes: [] };
        rootMap.set(acc, node);
        if (last) last.children.push(node);
      }
      last = node;
    }
    return last!;
  };

  extraCats.forEach((c) => ensureNode(c));
  notes.forEach((n) => {
    const node = ensureNode(n.category || "默认分类");
    node.notes.push({ id: n.id, slug: n.slug, title: n.title, category: n.category });
  });

  const roots: TreeNode[] = [];
  rootMap.forEach((node, key) => {
    if (!key.includes("/")) roots.push(node);
  });
  return roots.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}

function DirectoryTreeBranch({
  node,
  activeSlug,
  canWrite,
  onSelectNote,
  onCreateNote,
  onCreateCategory,
}: {
  node: TreeNode;
  activeSlug: string;
  canWrite: boolean;
  onSelectNote: (slug: string) => void;
  onCreateNote: (cat: string) => void;
  onCreateCategory: (parent: string) => void;
}) {
  const [open, setOpen] = useState(true);

  return (
    <div className="select-none">
      <div className="group flex items-center gap-1 rounded-md px-2 py-1 text-xs text-[var(--text)] hover:bg-[var(--surface-2)]">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          {open ? (
            <ChevronDown className="h-3 w-3 shrink-0 text-[var(--muted)]" />
          ) : (
            <ChevronRight className="h-3 w-3 shrink-0 text-[var(--muted)]" />
          )}
          {open ? (
            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          ) : (
            <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          )}
          <span className="truncate font-medium">{node.name}</span>
          <span className="ml-auto font-mono text-[10px] text-[var(--muted)]">
            {node.notes.length}
          </span>
        </button>

        {canWrite && (
          <div className="hidden items-center gap-0.5 group-hover:flex">
            <button
              type="button"
              onClick={() => onCreateNote(node.path)}
              title="在此分类下新建笔记"
              className="rounded p-0.5 text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--accent)]"
            >
              <FilePlus2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => onCreateCategory(node.path)}
              title="新建子分类"
              className="rounded p-0.5 text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--accent)]"
            >
              <FolderPlus className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>

      {open && (
        <div className="ml-3 space-y-0.5 border-l border-[var(--border)] pl-2 pt-0.5">
          {node.children.map((ch) => (
            <DirectoryTreeBranch
              key={ch.path}
              node={ch}
              activeSlug={activeSlug}
              canWrite={canWrite}
              onSelectNote={onSelectNote}
              onCreateNote={onCreateNote}
              onCreateCategory={onCreateCategory}
            />
          ))}
          {node.notes.map((n) => {
            const active = n.slug === activeSlug;
            return (
              <button
                key={n.slug}
                type="button"
                onClick={() => onSelectNote(n.slug)}
                className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs transition ${
                  active
                    ? "bg-[var(--accent-soft)] font-medium text-[var(--accent-text)]"
                    : "text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text-strong)]"
                }`}
              >
                <FileText className="h-3 w-3 shrink-0 opacity-75" />
                <span className="truncate">{n.title}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function BlogWorkspace({
  initialSpace = "admin",
  initialSlug = "",
  headerSlot,
}: {
  initialSpace?: string;
  initialSlug?: string;
  headerSlot?: React.ReactNode;
}) {
  const { setModuleSidebar, setTopBarContent, wall, setWall, showToast } =
    useWorkspace();

  const [spaces, setSpaces] = useState<string[]>(["admin"]);
  const [space, setSpace] = useState(initialSpace);
  const [notes, setNotes] = useState<BlogNote[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [usage, setUsage] = useState<SpaceUsage | null>(null);
  const [activeNote, setActiveNote] = useState<BlogNote | null>(null);
  const [query, setQuery] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);

  // Panels
  const [wallOpen, setWallOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [quotaInputMB, setQuotaInputMB] = useState("200");
  const [wallDraft, setWallDraft] = useState<BlogWallConfig>(wall);

  // Editor state
  const [editing, setEditing] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [fTitle, setFTitle] = useState("");
  const [fSlug, setFSlug] = useState("");
  const [fCategory, setFCategory] = useState("默认分类");
  const [fSummary, setFSummary] = useState("");
  const [fTags, setFTags] = useState("");
  const [fContent, setFContent] = useState("");
  const [fPublished, setFPublished] = useState(true);

  // Comments
  const [comments, setComments] = useState<BlogComment[]>([]);
  const [commentText, setCommentText] = useState("");

  const mdImportRef = useRef<HTMLInputElement>(null);
  const imgUploadRef = useRef<HTMLInputElement>(null);
  const wallUploadRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setIsAdmin(Boolean(getToken()));
  }, []);

  useEffect(() => {
    setSpace(initialSpace);
  }, [initialSpace]);

  useEffect(() => {
    setWallDraft(wall);
  }, [wall]);

  const loadSpaceData = useCallback(
    async (targetSpace: string, selectSlug?: string) => {
      const [spRes, notesRes, catsRes, usageRes] = await Promise.all([
        apiFetch<{ spaces: string[] }>("/api/blog/spaces").catch(() => ({
          spaces: ["admin"],
        })),
        apiFetch<{ items: BlogNote[] }>(
          `/api/blog/notes?space=${encodeURIComponent(targetSpace)}${
            getToken() ? "&all=1" : ""
          }`
        ).catch(() => ({ items: [] })),
        apiFetch<{ items: string[] }>(
          `/api/blog/categories?space=${encodeURIComponent(targetSpace)}`
        ).catch(() => ({ items: [] })),
        apiFetch<SpaceUsage>(
          `/api/blog/usage?space=${encodeURIComponent(targetSpace)}`
        ).catch(() => null),
      ]);

      setSpaces(spRes.spaces);
      setNotes(notesRes.items);
      setCategories(catsRes.items);
      setUsage(usageRes);
      if (usageRes) {
        setQuotaInputMB(String(Math.round(usageRes.quota_bytes / (1024 * 1024))));
      }

      if (selectSlug) {
        const hit = notesRes.items.find((n) => n.slug === selectSlug);
        if (hit) {
          setActiveNote(hit);
          return;
        }
        try {
          const single = await apiFetch<BlogNote>(
            `/api/blog/notes/${encodeURIComponent(selectSlug)}`
          );
          if (single && single.space !== targetSpace) {
            setSpace(single.space);
          }
          setActiveNote(single);
          return;
        } catch {
          // ignore
        }
      }
      setActiveNote(notesRes.items[0] || null);
    },
    []
  );

  useEffect(() => {
    loadSpaceData(space, initialSlug);
  }, [space, initialSlug, loadSpaceData]);

  useEffect(() => {
    if (!activeNote?.slug) {
      setComments([]);
      return;
    }
    apiFetch<{ items: BlogComment[] }>(
      `/api/blog/comments?slug=${encodeURIComponent(activeNote.slug)}`
    )
      .then((r) => setComments(r.items))
      .catch(() => setComments([]));
  }, [activeNote?.slug]);

  const tree = useMemo(
    () => buildCategoryTree(notes, categories),
    [notes, categories]
  );

  const openCreateNote = useCallback(
    (cat: string) => {
      if (!getToken()) {
        showToast("请先登录管理员账号再新建或编辑文章");
        return;
      }
      setEditingId(null);
      setFTitle("");
      setFSlug("");
      setFCategory(cat || "默认分类");
      setFSummary("");
      setFTags("");
      setFContent("# 新笔记\n\n记录你的思路与代码...");
      setFPublished(true);
      setEditing(true);
    },
    [showToast]
  );

  const openCreateCategory = useCallback(
    async (parent: string) => {
      if (!getToken()) {
        showToast("请先登录管理员账号");
        return;
      }
      const name = window.prompt(
        parent ? `在「${parent}」下新建子分类名称：` : "新建分类名称（支持多级如 Web/SQL）："
      );
      if (!name || !name.trim()) return;
      const fullPath = parent ? `${parent}/${name.trim()}` : name.trim();
      try {
        await apiFetch("/api/blog/categories", {
          method: "POST",
          body: JSON.stringify({ space, path: fullPath }),
        });
        showToast(`分类「${fullPath}」已创建`);
        await loadSpaceData(space, activeNote?.slug);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "创建分类失败");
      }
    },
    [space, activeNote?.slug, loadSpaceData, showToast]
  );

  // Register Blog's own directory tree into the left Sidebar's second slot ("博客目录")
  useEffect(() => {
    setModuleSidebar({
      id: "blog",
      label: "博客目录",
      content: (
        <div className="flex flex-1 flex-col overflow-hidden">
          <div className="mb-2.5 flex items-center gap-1.5">
            <select
              value={space}
              onChange={(e) => {
                setEditing(false);
                setSpace(e.target.value);
              }}
              className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-2 py-1 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            >
              {spaces.map((sp) => (
                <option key={sp} value={sp}>
                  空间: {sp}
                </option>
              ))}
            </select>
            {isAdmin && (
              <>
                <button
                  type="button"
                  onClick={() => openCreateNote("")}
                  title="新建笔记"
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  <FilePlus2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => openCreateCategory("")}
                  title="新建根目录分类"
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                >
                  <FolderPlus className="h-3.5 w-3.5" />
                </button>
              </>
            )}
          </div>

          <div className="flex-1 space-y-1 overflow-y-auto pr-1">
            {tree.length === 0 ? (
              <p className="py-6 text-center text-xs text-[var(--muted)]">暂无目录</p>
            ) : (
              tree.map((node) => (
                <DirectoryTreeBranch
                  key={node.path}
                  node={node}
                  activeSlug={activeNote?.slug || ""}
                  canWrite={isAdmin}
                  onSelectNote={(slug) => {
                    const hit = notes.find((n) => n.slug === slug);
                    if (hit) {
                      setActiveNote(hit);
                      setEditing(false);
                    }
                  }}
                  onCreateNote={openCreateNote}
                  onCreateCategory={openCreateCategory}
                />
              ))
            )}
          </div>
        </div>
      ),
    });
    return () => setModuleSidebar(null);
  }, [
    space,
    spaces,
    tree,
    activeNote?.slug,
    isAdmin,
    notes,
    openCreateNote,
    openCreateCategory,
    setModuleSidebar,
  ]);

  // Register Blog's own top navigation bar into TopModuleNav (at top of page)
  useEffect(() => {
    setTopBarContent(
      <>
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-2.5 py-1 font-mono text-xs font-semibold text-[var(--accent-text)]">
            <FolderOpen className="h-3.5 w-3.5" />
            空间: {space}
          </span>
          <span className="hidden text-xs text-[var(--muted)] sm:inline">
            {notes.length} 篇 · {categories.length} 分类
          </span>

          {/* Storage Space Usage Pill (from DSH blog /api/usage) */}
          <button
            type="button"
            onClick={() => {
              setUsageOpen((v) => !v);
              setWallOpen(false);
            }}
            className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 font-mono text-[11px] transition ${
              usageOpen
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)]"
            }`}
            title="点击查看或管理空间存储用量"
          >
            <HardDrive className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>
              {usage
                ? `${formatBytes(usage.used_bytes)} / ${formatBytes(usage.quota_bytes)}`
                : "空间用量"}
            </span>
            {usage && (
              <span className="hidden h-1.5 w-12 overflow-hidden rounded-full bg-[var(--surface-2)] md:inline-block">
                <span
                  className="block h-full rounded-full bg-[var(--accent)]"
                  style={{ width: `${Math.max(4, Math.min(100, usage.percent))}%` }}
                />
              </span>
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--muted)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索笔记..."
              className="w-36 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] py-1.5 pl-8 pr-2.5 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none sm:w-48"
            />
          </div>

          <button
            type="button"
            onClick={() => {
              setWallOpen((v) => !v);
              setUsageOpen(false);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
              wallOpen
                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)]"
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
            壁纸与外观
          </button>

          {isAdmin && (
            <>
              <button
                type="button"
                onClick={() => mdImportRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--text)] hover:border-[var(--accent)]"
              >
                <Upload className="h-3.5 w-3.5" />
                导入 .md
              </button>
              <button
                type="button"
                onClick={() => openCreateNote(activeNote?.category || "默认分类")}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
              >
                <Plus className="h-3.5 w-3.5" />
                新建笔记
              </button>
            </>
          )}
        </div>
      </>
    );
    return () => setTopBarContent(null);
  }, [
    space,
    notes.length,
    categories.length,
    usage,
    usageOpen,
    wallOpen,
    query,
    isAdmin,
    activeNote?.category,
    openCreateNote,
    setTopBarContent,
  ]);

  const filteredNotes = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return notes;
    return notes.filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        n.summary.toLowerCase().includes(q) ||
        n.category.toLowerCase().includes(q) ||
        n.content.toLowerCase().includes(q)
    );
  }, [notes, query]);

  function startEditNote(note: BlogNote) {
    setEditingId(note.id);
    setFTitle(note.title);
    setFSlug(note.slug);
    setFCategory(note.category || "默认分类");
    setFSummary(note.summary);
    setFTags(note.tags.join(", "));
    setFContent(note.content);
    setFPublished(note.published);
    setEditing(true);
  }

  async function saveNote(e: FormEvent) {
    e.preventDefault();
    const tags = fTags
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      let targetSlug = fSlug;
      if (editingId) {
        await apiFetch(`/api/blog/notes/${editingId}`, {
          method: "PUT",
          body: JSON.stringify({
            space,
            category: fCategory || "默认分类",
            slug: fSlug,
            title: fTitle,
            summary: fSummary,
            content: fContent,
            tags,
            published: fPublished,
          }),
        });
      } else {
        const res = await apiFetch<{ slug: string }>("/api/blog/notes", {
          method: "POST",
          body: JSON.stringify({
            space,
            category: fCategory || "默认分类",
            slug: fSlug,
            title: fTitle,
            summary: fSummary,
            content: fContent,
            tags,
            published: fPublished,
          }),
        });
        targetSlug = res.slug;
      }
      setEditing(false);
      showToast("文章已保存");
      await loadSpaceData(space, targetSlug);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存失败");
    }
  }

  async function deleteActiveNote() {
    if (!activeNote) return;
    if (!window.confirm(`确定删除文章「${activeNote.title}」吗？`)) return;
    await apiFetch(`/api/blog/notes/${activeNote.id}`, { method: "DELETE" });
    showToast("文章已删除");
    await loadSpaceData(space);
  }

  async function handleImportMarkdownFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    if (!getToken()) {
      showToast("请先登录管理员账号再导入 Markdown");
      return;
    }
    let ok = 0;
    for (const file of Array.from(files)) {
      if (!file.name.toLowerCase().endsWith(".md")) continue;
      const text = await file.text();
      const baseTitle = file.name.replace(/\.md$/i, "");
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || "";
      const parts = rel.split("/").filter(Boolean);
      const cat = parts.length > 2 ? parts.slice(1, -1).join("/") : "导入笔记";
      try {
        await apiFetch("/api/blog/notes", {
          method: "POST",
          body: JSON.stringify({
            space,
            category: cat,
            title: baseTitle,
            summary: text.slice(0, 110).replace(/[#>*`\n]/g, " ").trim(),
            content: text,
            tags: ["导入"],
            published: true,
          }),
        });
        ok += 1;
      } catch {
        // skip duplicates
      }
    }
    showToast(`成功导入 ${ok} 篇 Markdown 笔记`);
    await loadSpaceData(space);
  }

  async function uploadFileToServer(file: File): Promise<string | null> {
    const token = getToken();
    if (!token) {
      showToast("请先登录管理员账号再上传文件");
      return null;
    }
    if (usage && usage.used_bytes + file.size > usage.quota_bytes) {
      showToast("空间存储配额不足，请先清理附件或调大空间配额");
      return null;
    }
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`${API_BASE}/api/blog/upload`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: fd,
    });
    if (!res.ok) {
      showToast("上传失败，请检查文件格式或大小");
      return null;
    }
    const data = await res.json();
    await loadSpaceData(space, activeNote?.slug);
    return data.url as string;
  }

  async function handleInsertMedia(file: File | undefined) {
    if (!file) return;
    const url = await uploadFileToServer(file);
    if (!url) return;
    const full = `${API_BASE}${url}`;
    const ext = file.name.toLowerCase();
    const snippet = /\.(png|jpe?g|webp|gif)$/i.test(ext)
      ? `\n![${file.name}](${full})\n`
      : `\n[${file.name}](${full})\n`;
    setFContent((prev) => prev + snippet);
    showToast("媒体已上传并插入正文");
  }

  async function handleWallFileUpload(file: File | undefined) {
    if (!file) return;
    const url = await uploadFileToServer(file);
    if (!url) return;
    const next = { ...wallDraft, url };
    setWallDraft(next);
    setWall(next);
    showToast("壁纸图片已上传，点击「保存壁纸」持久化");
  }

  async function saveWallpaperSettings() {
    setWall(wallDraft);
    if (getToken()) {
      try {
        await apiFetch("/api/blog/settings", {
          method: "POST",
          body: JSON.stringify(wallDraft),
        });
        showToast("壁纸与外观配置已保存到服务端");
      } catch {
        showToast("已应用到本地预览（服务端保存失败）");
      }
    } else {
      showToast("已应用到本地预览（登录后可同步到服务端）");
    }
    setWallOpen(false);
  }

  async function saveSpaceQuota(e: FormEvent) {
    e.preventDefault();
    if (!getToken()) {
      showToast("请先登录管理员账号");
      return;
    }
    await apiFetch("/api/blog/quota", {
      method: "POST",
      body: JSON.stringify({ space, mb: Number(quotaInputMB) || 0 }),
    });
    showToast("空间配额已更新");
    await loadSpaceData(space, activeNote?.slug);
  }

  async function deleteUploadedFile(filename: string) {
    if (!window.confirm(`确定删除上传文件 ${filename} 吗？`)) return;
    await apiFetch(`/api/blog/uploads/${encodeURIComponent(filename)}`, {
      method: "DELETE",
    });
    showToast(`已删除 ${filename} 并释放空间`);
    await loadSpaceData(space, activeNote?.slug);
  }

  async function submitComment(e: FormEvent) {
    e.preventDefault();
    if (!activeNote || !commentText.trim()) return;
    if (!getToken()) {
      showToast("请先登录后发表评论");
      return;
    }
    await apiFetch("/api/blog/comments", {
      method: "POST",
      body: JSON.stringify({ note_slug: activeNote.slug, content: commentText.trim() }),
    });
    setCommentText("");
    const r = await apiFetch<{ items: BlogComment[] }>(
      `/api/blog/comments?slug=${encodeURIComponent(activeNote.slug)}`
    );
    setComments(r.items);
  }

  async function deleteComment(id: number) {
    await apiFetch(`/api/blog/comments/${id}`, { method: "DELETE" });
    setComments((prev) => prev.filter((c) => c.id !== id));
  }

  return (
    <div className="space-y-5">
      <input
        ref={mdImportRef}
        type="file"
        accept=".md"
        multiple
        className="hidden"
        onChange={(e) => handleImportMarkdownFiles(e.target.files)}
      />

      {headerSlot}

      {/* Space Storage & Quota Panel (migrated from DSH blog /api/usage + /api/quota) */}
      {usageOpen && usage && (
        <div className="glass-card space-y-4 rounded-2xl border border-[var(--accent-ring)] bg-[var(--surface)] p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-strong)]">
              <HardDrive className="h-4 w-4 text-[var(--accent)]" />
              空间存储用量与配额管理（{usage.space}）
            </div>
            <button
              type="button"
              onClick={() => setUsageOpen(false)}
              className="rounded p-1 text-[var(--muted)] hover:text-[var(--text-strong)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid gap-4 md:grid-cols-[1.5fr_1fr]">
            <div className="space-y-2 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4">
              <div className="flex items-center justify-between font-mono text-xs">
                <span className="text-[var(--text-strong)] font-semibold">
                  已用 {formatBytes(usage.used_bytes)} / 配额 {formatBytes(usage.quota_bytes)}
                </span>
                <span className="text-[var(--accent-text)]">
                  {usage.percent.toFixed(1)}%
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all"
                  style={{ width: `${Math.max(2, Math.min(100, usage.percent))}%` }}
                />
              </div>
              <div className="flex flex-wrap gap-4 pt-1 font-mono text-[11px] text-[var(--muted)]">
                <span>Markdown 笔记：{formatBytes(usage.notes_bytes)}</span>
                <span>图片/音频/附件：{formatBytes(usage.media_bytes)}（{usage.files.length} 个文件）</span>
              </div>
            </div>

            {isAdmin && (
              <form
                onSubmit={saveSpaceQuota}
                className="flex flex-col justify-between gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4"
              >
                <label className="text-xs text-[var(--muted)]">
                  修改空间配额（MB，填 0 恢复默认 200MB）
                </label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={0}
                    max={10240}
                    value={quotaInputMB}
                    onChange={(e) => setQuotaInputMB(e.target.value)}
                    className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-1.5 font-mono text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                  >
                    保存配额
                  </button>
                </div>
              </form>
            )}
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-[var(--muted)]">
              已上传媒体与附件文件（{usage.files.length}）
            </div>
            {usage.files.length === 0 ? (
              <p className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-4 text-center text-xs text-[var(--muted)]">
                暂无上传的壁纸、图片或附件文件
              </p>
            ) : (
              <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                {usage.files.map((f) => (
                  <div
                    key={f.name}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 font-mono text-xs"
                  >
                    <a
                      href={`${API_BASE}${f.url}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-w-0 items-center gap-1.5 truncate text-[var(--accent-text)] hover:underline"
                    >
                      <span className="truncate">{f.name}</span>
                      <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                    <div className="flex shrink-0 items-center gap-3 text-[11px] text-[var(--muted)]">
                      <span>{formatBytes(f.size)}</span>
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => deleteUploadedFile(f.name)}
                          className="text-[var(--muted)] hover:text-rose-400"
                          title="删除释放空间"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Wallpaper & Appearance Config Panel */}
      {wallOpen && (
        <div className="glass-card space-y-4 rounded-2xl border border-[var(--accent-ring)] bg-[var(--surface)] p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-strong)]">
              <Sparkles className="h-4 w-4 text-[var(--accent)]" />
              壁纸、毛玻璃与点击特效设置
            </div>
            <button
              type="button"
              onClick={() => setWallOpen(false)}
              className="rounded p-1 text-[var(--muted)] hover:text-[var(--text-strong)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <label className="block text-xs font-medium text-[var(--muted)]">
                壁纸图片 URL（留空恢复纯色背景）
              </label>
              <div className="flex gap-2">
                <input
                  value={wallDraft.url}
                  onChange={(e) => {
                    const next = { ...wallDraft, url: e.target.value };
                    setWallDraft(next);
                    setWall(next);
                  }}
                  placeholder="https://... 或点击右侧上传本地壁纸"
                  className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                />
                <input
                  ref={wallUploadRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => handleWallFileUpload(e.target.files?.[0])}
                />
                <button
                  type="button"
                  onClick={() => wallUploadRef.current?.click()}
                  className="shrink-0 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] hover:border-[var(--accent)]"
                >
                  上传图片
                </button>
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const next = { ...wallDraft, url: "" };
                    setWallDraft(next);
                    setWall(next);
                  }}
                  className="rounded border border-[var(--border)] px-2 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--text-strong)]"
                >
                  清除壁纸
                </button>
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={wallDraft.glass}
                    onChange={(e) => {
                      const next = { ...wallDraft, glass: e.target.checked };
                      setWallDraft(next);
                      setWall(next);
                    }}
                  />
                  启用毛玻璃卡片
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={wallDraft.clickEnabled}
                    onChange={(e) => {
                      const next = { ...wallDraft, clickEnabled: e.target.checked };
                      setWallDraft(next);
                      setWall(next);
                    }}
                  />
                  鼠标点击涟漪特效
                </label>
              </div>
            </div>

            <div className="space-y-3">
              <label className="block text-xs text-[var(--muted)]">
                壁纸透明度（越大越透）：<span className="font-mono text-[var(--text)]">{wallDraft.opacity}%</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={wallDraft.opacity}
                  onChange={(e) => {
                    const next = { ...wallDraft, opacity: Number(e.target.value) };
                    setWallDraft(next);
                    setWall(next);
                  }}
                  className="mt-1 w-full accent-[var(--accent)]"
                />
              </label>

              <label className="block text-xs text-[var(--muted)]">
                高斯模糊度：<span className="font-mono text-[var(--text)]">{wallDraft.blur}px</span>
                <input
                  type="range"
                  min={0}
                  max={24}
                  value={wallDraft.blur}
                  onChange={(e) => {
                    const next = { ...wallDraft, blur: Number(e.target.value) };
                    setWallDraft(next);
                    setWall(next);
                  }}
                  className="mt-1 w-full accent-[var(--accent)]"
                />
              </label>
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-[var(--border)] pt-3">
            <button
              type="button"
              onClick={() => setWallOpen(false)}
              className="rounded-lg border border-[var(--border)] px-3.5 py-1.5 text-xs text-[var(--muted)]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={saveWallpaperSettings}
              className="rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
            >
              保存壁纸配置
            </button>
          </div>
        </div>
      )}

      {/* Main Canvas: Editor OR Article List + Reader */}
      {editing ? (
        <form
          onSubmit={saveNote}
          className="glass-card space-y-4 rounded-2xl border border-[var(--accent-ring)] bg-[var(--surface)] p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-strong)]">
              {editingId ? `编辑笔记 · ${fTitle}` : "新建 Markdown 笔记"}
            </h2>
            <div className="flex items-center gap-2">
              <input
                ref={imgUploadRef}
                type="file"
                accept="image/*,audio/*,.pdf,.zip,.txt"
                className="hidden"
                onChange={(e) => handleInsertMedia(e.target.files?.[0])}
              />
              <button
                type="button"
                onClick={() => imgUploadRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--text)] hover:border-[var(--accent)]"
              >
                <Upload className="h-3.5 w-3.5" /> 插入图片/附件
              </button>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs text-[var(--muted)]"
              >
                取消
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1 rounded-lg bg-sky-500 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
              >
                <Save className="h-3.5 w-3.5" /> 保存发布
              </button>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <input
              required
              value={fTitle}
              onChange={(e) => setFTitle(e.target.value)}
              placeholder="文章标题"
              className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-sm text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
            <input
              value={fCategory}
              onChange={(e) => setFCategory(e.target.value)}
              placeholder="分类路径，如：DevOps/Linux"
              className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
            <input
              value={fSlug}
              onChange={(e) => setFSlug(e.target.value)}
              placeholder="URL Slug（新建可留空自动生成）"
              className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 font-mono text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-[1.5fr_1fr_auto]">
            <input
              value={fSummary}
              onChange={(e) => setFSummary(e.target.value)}
              placeholder="文章摘要（可选）"
              className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
            <input
              value={fTags}
              onChange={(e) => setFTags(e.target.value)}
              placeholder="标签，逗号分隔"
              className="rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
            <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-xs text-[var(--text)]">
              <input
                type="checkbox"
                checked={fPublished}
                onChange={(e) => setFPublished(e.target.checked)}
              />
              公开
            </label>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <textarea
              rows={18}
              value={fContent}
              onChange={(e) => setFContent(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--input-bg)] p-3.5 font-mono text-xs leading-relaxed text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
            />
            <div className="max-h-[430px] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--bg)] p-5">
              <MarkdownView content={fContent} />
            </div>
          </div>
        </form>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[260px_1fr]">
          {/* Quick Article List */}
          <div className="glass-card flex max-h-[75vh] flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="mb-2 flex items-center justify-between px-1 text-xs font-medium text-[var(--muted)]">
              <span className="inline-flex items-center gap-1.5">
                <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
                空间文章 ({filteredNotes.length})
              </span>
            </div>
            <div className="flex-1 space-y-1.5 overflow-y-auto pr-0.5">
              {filteredNotes.length === 0 ? (
                <p className="py-10 text-center text-xs text-[var(--muted)]">暂无匹配笔记</p>
              ) : (
                filteredNotes.map((n) => {
                  const selected = activeNote?.slug === n.slug;
                  return (
                    <button
                      key={n.slug}
                      type="button"
                      onClick={() => setActiveNote(n)}
                      className={`w-full rounded-xl border p-3 text-left transition ${
                        selected
                          ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                          : "border-transparent bg-[var(--bg)]/60 hover:border-[var(--border)]"
                      }`}
                    >
                      <div className="line-clamp-1 text-sm font-semibold text-[var(--text-strong)]">
                        {n.title}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
                        <span className="truncate font-mono">{n.category}</span>
                        <span className="shrink-0 font-mono">
                          {formatDate(n.updated_at).slice(0, 10)}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Reading & Comment Panel */}
          <div className="min-w-0 space-y-5">
            {activeNote ? (
              <>
                <article className="glass-card rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-8">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border)] pb-5">
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[var(--accent-text)]">
                          {activeNote.space} / {activeNote.category}
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono text-[var(--muted)]">
                          <Calendar className="h-3 w-3" />
                          {formatDate(activeNote.updated_at)}
                        </span>
                      </div>
                      <h1 className="text-2xl font-bold tracking-tight text-[var(--text-strong)] sm:text-3xl">
                        {activeNote.title}
                      </h1>
                      {activeNote.summary && (
                        <p className="text-sm text-[var(--muted)]">{activeNote.summary}</p>
                      )}
                      {activeNote.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {activeNote.tags.map((t) => (
                            <span
                              key={t}
                              className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {isAdmin && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => startEditNote(activeNote)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] hover:text-[var(--accent-text)]"
                        >
                          <Pencil className="h-3.5 w-3.5" /> 编辑
                        </button>
                        <button
                          type="button"
                          onClick={deleteActiveNote}
                          className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-1.5 text-[var(--muted)] hover:border-rose-500/40 hover:text-rose-400"
                          title="删除文章"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="mt-6">
                    <MarkdownView content={activeNote.content} />
                  </div>
                </article>

                {/* Comments */}
                <div className="glass-card rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5">
                  <h3 className="flex items-center gap-2 text-sm font-semibold text-[var(--text-strong)]">
                    <MessageSquare className="h-4 w-4 text-[var(--accent)]" />
                    笔记评论 ({comments.length})
                  </h3>

                  <form onSubmit={submitComment} className="mt-3 flex gap-2">
                    <input
                      value={commentText}
                      onChange={(e) => setCommentText(e.target.value)}
                      placeholder={
                        isAdmin ? "写下你的想法或补充记录..." : "登录后可发表评论"
                      }
                      className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--input-bg)] px-3 py-2 text-xs text-[var(--text)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="shrink-0 rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                    >
                      发送
                    </button>
                  </form>

                  <div className="mt-4 space-y-2.5">
                    {comments.length === 0 ? (
                      <p className="text-xs text-[var(--muted)]">暂无评论</p>
                    ) : (
                      comments.map((cm) => (
                        <div
                          key={cm.id}
                          className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg)]/60 p-3 text-xs"
                        >
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-[var(--text-strong)]">
                                {cm.author}
                              </span>
                              <span className="font-mono text-[10px] text-[var(--muted)]">
                                {formatDate(cm.created_at)}
                              </span>
                            </div>
                            <p className="mt-1 text-[var(--text)]">{cm.content}</p>
                          </div>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => deleteComment(cm.id)}
                              className="text-[var(--muted)] hover:text-rose-400"
                              title="删除评论"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="glass-card rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-12 text-center text-sm text-[var(--muted)]">
                当前空间还没有文章，点击顶部栏「新建笔记」或「导入 .md」开始记录。
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
