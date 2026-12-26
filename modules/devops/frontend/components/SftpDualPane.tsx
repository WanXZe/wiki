"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  Bookmark,
  Columns2,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FilePlus2,
  FileText,
  Folder,
  FolderPlus,
  Home,
  Lock,
  RefreshCw,
  Save,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, formatBytes, getToken } from "@/lib/api";

interface SFTPFileItem {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  mode: string;
  perm_oct: string;
  mod_time: string;
}

interface BookmarkItem {
  id: number;
  label: string;
  remote_path: string;
}

interface TransferJob {
  id: string;
  device_id: number;
  direction: "upload" | "download";
  file_name: string;
  total_bytes: number;
  done_bytes: number;
  speed_bps: number;
  status: string;
  error: string;
}

export function SftpDualPane({
  deviceId,
  allowLocalDual = false,
  onToast,
}: {
  deviceId: number;
  allowLocalDual?: boolean;
  onToast?: (msg: string) => void;
}) {
  const [dualMode, setDualMode] = useState(false);

  // Remote SFTP state
  const [cwd, setCwd] = useState("/root");
  const [showHidden, setShowHidden] = useState(true);
  const [files, setFiles] = useState<SFTPFileItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [errMsg, setErrMsg] = useState("");
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [showBookmarks, setShowBookmarks] = useState(false);

  // Local FS state (when dualMode=true)
  const [localDir, setLocalDir] = useState("");
  const [localDrives, setLocalDrives] = useState<string[]>([]);
  const [localFiles, setLocalFiles] = useState<SFTPFileItem[]>([]);

  // Modals: Online Code Editor & Visual Chmod
  const [editor, setEditor] = useState<{
    path: string;
    content: string;
    backup: boolean;
  } | null>(null);
  const [chmodModal, setChmodModal] = useState<{
    path: string;
    octal: string;
    recursive: boolean;
  } | null>(null);

  // Async Transfer Queue
  const [transfers, setTransfers] = useState<TransferJob[]>([]);
  const [showQueue, setShowQueue] = useState(false);
  const uploadRef = useRef<HTMLInputElement>(null);

  const loadRemote = useCallback(
    async (dirPath: string, hidden: boolean) => {
      if (!deviceId) return;
      setLoading(true);
      setErrMsg("");
      try {
        const res = await apiFetch<{ path: string; items: SFTPFileItem[] }>(
          `/api/devops/devices/${deviceId}/files?path=${encodeURIComponent(
            dirPath
          )}&hidden=${hidden ? "1" : "0"}`
        );
        setCwd(res.path);
        setFiles(res.items);
      } catch (err) {
        setErrMsg(err instanceof Error ? err.message : "SFTP 读取失败");
      } finally {
        setLoading(false);
      }
    },
    [deviceId]
  );

  const loadLocal = useCallback(async (dirPath = "") => {
    try {
      const res = await apiFetch<{
        path: string;
        drives: string[];
        items: SFTPFileItem[];
      }>(`/api/devops/local/files?path=${encodeURIComponent(dirPath)}`);
      setLocalDir(res.path);
      setLocalDrives(res.drives || []);
      setLocalFiles(res.items);
    } catch {
      // ignore
    }
  }, []);

  const loadBookmarks = useCallback(async () => {
    if (!deviceId) return;
    const res = await apiFetch<{ items: BookmarkItem[] }>(
      `/api/devops/devices/${deviceId}/bookmarks`
    ).catch(() => ({ items: [] }));
    setBookmarks(res.items);
  }, [deviceId]);

  const loadTransfers = useCallback(async () => {
    const res = await apiFetch<{ items: TransferJob[] }>("/api/devops/transfers").catch(
      () => ({ items: [] })
    );
    setTransfers(res.items);
  }, []);

  useEffect(() => {
    loadRemote("/root", showHidden);
    loadBookmarks();
    loadTransfers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId]);

  useEffect(() => {
    if (!allowLocalDual && dualMode) {
      setDualMode(false);
      return;
    }
    if (allowLocalDual && dualMode && !localDir) loadLocal("");
  }, [allowLocalDual, dualMode, localDir, loadLocal]);

  useEffect(() => {
    const active = transfers.some((t) => t.status === "running" || t.status === "queued");
    if (!active && !showQueue) return;
    const timer = setInterval(loadTransfers, 1500);
    return () => clearInterval(timer);
  }, [transfers, showQueue, loadTransfers]);

  function goParentRemote() {
    if (cwd === "/") return;
    const parts = cwd.split("/").filter(Boolean);
    parts.pop();
    loadRemote("/" + parts.join("/"), showHidden);
  }

  function goParentLocal() {
    if (!localDir) return;
    const sep = localDir.includes("\\") ? "\\" : "/";
    const trimmed = localDir.replace(/[\\/]+$/, "");
    const idx = trimmed.lastIndexOf(sep);
    if (idx < 0) return;
    if (idx === 0) {
      loadLocal("/");
      return;
    }
    const parent = trimmed.slice(0, idx) + (idx === 2 && sep === "\\" ? "\\" : "");
    loadLocal(parent);
  }

  async function openEditor(f: SFTPFileItem) {
    try {
      const res = await apiFetch<{ path: string; content: string }>(
        `/api/devops/devices/${deviceId}/files/read?path=${encodeURIComponent(f.path)}`
      );
      setEditor({ path: res.path, content: res.content, backup: true });
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "读取失败");
    }
  }

  async function saveEditor() {
    if (!editor) return;
    try {
      await apiFetch(`/api/devops/devices/${deviceId}/files/write`, {
        method: "POST",
        body: JSON.stringify(editor),
      });
      onToast?.(`已保存 ${editor.path}${editor.backup ? "（已自动生成 .bak 备份）" : ""}`);
      setEditor(null);
      loadRemote(cwd, showHidden);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : "保存失败");
    }
  }

  async function createNewFile() {
    const name = window.prompt(`在 ${cwd} 下新建文件名：`);
    if (!name || !name.trim()) return;
    const full = (cwd === "/" ? "" : cwd) + "/" + name.trim();
    setEditor({ path: full, content: "", backup: false });
  }

  async function createNewDir() {
    const name = window.prompt(`在 ${cwd} 下新建文件夹名：`);
    if (!name || !name.trim()) return;
    const full = (cwd === "/" ? "" : cwd) + "/" + name.trim();
    await apiFetch(`/api/devops/devices/${deviceId}/files/mkdir`, {
      method: "POST",
      body: JSON.stringify({ path: full }),
    });
    loadRemote(cwd, showHidden);
  }

  async function renameItem(f: SFTPFileItem) {
    const nextName = window.prompt("重命名为：", f.name);
    if (!nextName || !nextName.trim() || nextName === f.name) return;
    const newPath = (cwd === "/" ? "" : cwd) + "/" + nextName.trim();
    await apiFetch(`/api/devops/devices/${deviceId}/files/rename`, {
      method: "POST",
      body: JSON.stringify({ old_path: f.path, new_path: newPath }),
    });
    onToast?.(`已重命名为 ${nextName}`);
    loadRemote(cwd, showHidden);
  }

  async function deleteItem(f: SFTPFileItem) {
    if (!window.confirm(`确定删除远端 ${f.path} 吗？`)) return;
    await apiFetch(
      `/api/devops/devices/${deviceId}/files?path=${encodeURIComponent(f.path)}`,
      { method: "DELETE" }
    );
    loadRemote(cwd, showHidden);
  }

  async function applyChmod() {
    if (!chmodModal) return;
    await apiFetch(`/api/devops/devices/${deviceId}/files/chmod`, {
      method: "POST",
      body: JSON.stringify({
        path: chmodModal.path,
        mode_octal: chmodModal.octal,
        recursive: chmodModal.recursive,
      }),
    });
    onToast?.(`权限已更新为 ${chmodModal.octal}`);
    setChmodModal(null);
    loadRemote(cwd, showHidden);
  }

  async function uploadBrowserFile(file: File | undefined) {
    if (!file) return;
    const token = getToken();
    if (!token) return;
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(
      `${API_BASE}/api/devops/devices/${deviceId}/files/upload?dir=${encodeURIComponent(cwd)}`,
      { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd }
    );
    if (res.ok) {
      onToast?.(`已上传 ${file.name}`);
      loadRemote(cwd, showHidden);
    } else {
      onToast?.("上传失败");
    }
  }

  async function enqueueLocalToRemote(f: SFTPFileItem) {
    if (f.is_dir) return;
    const remoteTarget = (cwd === "/" ? "" : cwd) + "/" + f.name;
    await apiFetch(`/api/devops/devices/${deviceId}/transfers`, {
      method: "POST",
      body: JSON.stringify({
        direction: "upload",
        local_path: f.path,
        remote_path: remoteTarget,
      }),
    });
    setShowQueue(true);
    onToast?.(`已加入后台上传队列: ${f.name}`);
    loadTransfers();
  }

  async function enqueueRemoteToLocal(f: SFTPFileItem) {
    if (f.is_dir) return;
    if (!dualMode || !localDir) {
      const token = getToken() || "";
      window.open(
        `${API_BASE}/api/devops/devices/${deviceId}/files/download?path=${encodeURIComponent(
          f.path
        )}&token=${encodeURIComponent(token)}`,
        "_blank"
      );
      return;
    }
    const sep = localDir.includes("\\") ? "\\" : "/";
    const localTarget = localDir.replace(/[\\/]+$/, "") + sep + f.name;
    await apiFetch(`/api/devops/devices/${deviceId}/transfers`, {
      method: "POST",
      body: JSON.stringify({
        direction: "download",
        local_path: localTarget,
        remote_path: f.path,
      }),
    });
    setShowQueue(true);
    onToast?.(`已加入后台下载队列: ${f.name}`);
    loadTransfers();
  }

  async function addCurrentBookmark() {
    const label = window.prompt("书签名称：", cwd.split("/").filter(Boolean).pop() || "/");
    if (!label || !label.trim()) return;
    await apiFetch(`/api/devops/devices/${deviceId}/bookmarks`, {
      method: "POST",
      body: JSON.stringify({ label: label.trim(), remote_path: cwd }),
    });
    onToast?.(`已收藏目录 ${cwd}`);
    loadBookmarks();
  }

  // Visual rwx bit helper for Chmod modal
  const octNum = parseInt(chmodModal?.octal || "0644", 8) || 0;
  function togglePermBit(bit: number) {
    if (!chmodModal) return;
    const next = octNum ^ bit;
    setChmodModal({ ...chmodModal, octal: next.toString(8).padStart(4, "0") });
  }

  const runningCount = transfers.filter(
    (t) => t.status === "running" || t.status === "queued"
  ).length;

  return (
    <div className="dark-surface flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-[#2a313a] bg-[#14171c] text-[#e6edf3] shadow-lg">
      {/* Header Toolbar */}
      <div className="flex shrink-0 items-center justify-between border-b border-[#2a313a] bg-[#1b2028] px-2.5 py-1.5 text-xs">
        <div className="flex items-center gap-1.5">
          <span className="font-semibold text-[#34d399]">SFTP</span>
          {allowLocalDual && (
            <>
              <button
                type="button"
                onClick={() => setDualMode((v) => !v)}
                title="切换单栏远端 / 双栏（本机+远端）"
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] ${
                  dualMode
                    ? "bg-[#34d399]/20 text-[#34d399]"
                    : "bg-[#262e3a] text-[#cbd5e1] hover:text-white"
                }`}
              >
                <Columns2 className="h-3 w-3" />
                {dualMode ? "双栏" : "单栏"}
              </button>
              <button
                type="button"
                onClick={() => setShowQueue((v) => !v)}
                title="后台传输队列"
                className="inline-flex items-center gap-1 rounded bg-[#262e3a] px-1.5 py-0.5 font-mono text-[10px] text-[#cbd5e1] hover:text-white"
              >
                <ArrowLeftRight className="h-3 w-3 text-[#38bdf8]" />
                队列{runningCount > 0 ? `(${runningCount})` : ""}
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setShowBookmarks((v) => !v)}
            title="目录书签"
            className={`rounded p-1 hover:bg-[#2a313a] ${
              showBookmarks ? "text-[#fbbf24]" : "text-[#94a3b8] hover:text-white"
            }`}
          >
            <Bookmark className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => loadRemote("/", showHidden)}
            title="根目录"
            className="rounded p-1 text-[#94a3b8] hover:bg-[#2a313a] hover:text-white"
          >
            <Home className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={goParentRemote}
            title="上级目录"
            className="rounded p-1 text-[#94a3b8] hover:bg-[#2a313a] hover:text-white"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              const next = !showHidden;
              setShowHidden(next);
              loadRemote(cwd, next);
            }}
            title={showHidden ? "隐藏点文件" : "显示隐藏文件"}
            className="rounded p-1 text-[#94a3b8] hover:bg-[#2a313a] hover:text-white"
          >
            {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
          </button>
          <input
            ref={uploadRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              uploadBrowserFile(e.target.files?.[0]);
              e.currentTarget.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => uploadRef.current?.click()}
            title="从浏览器上传文件"
            className="rounded p-1 text-[#94a3b8] hover:bg-[#2a313a] hover:text-white"
          >
            <Upload className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={createNewFile}
            title="新建文件"
            className="rounded p-1 text-[#94a3b8] hover:bg-[#2a313a] hover:text-white"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={createNewDir}
            title="新建文件夹"
            className="rounded p-1 text-[#94a3b8] hover:bg-[#2a313a] hover:text-white"
          >
            <FolderPlus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => loadRemote(cwd, showHidden)}
            title="刷新"
            className="rounded p-1 text-[#94a3b8] hover:bg-[#2a313a] hover:text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Bookmarks Bar */}
      {showBookmarks && (
        <div className="shrink-0 space-y-1.5 border-b border-[#2a313a] bg-[#101419] p-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#fbbf24]">目录书签</span>
            <button
              type="button"
              onClick={addCurrentBookmark}
              className="inline-flex items-center gap-1 rounded bg-[#fbbf24]/20 px-2 py-0.5 text-[10px] text-[#fbbf24]"
            >
              <Star className="h-3 w-3" /> 收藏当前目录
            </button>
          </div>
          {bookmarks.length === 0 ? (
            <p className="text-[11px] text-[#94a3b8]">暂无书签</p>
          ) : (
            <div className="flex flex-wrap gap-1">
              {bookmarks.map((b) => (
                <span
                  key={b.id}
                  className="inline-flex items-center gap-1 rounded bg-[#222933] px-2 py-0.5 font-mono text-[11px] text-[#e2e8f0]"
                >
                  <button
                    type="button"
                    onClick={() => loadRemote(b.remote_path, showHidden)}
                    className="hover:text-[#34d399]"
                  >
                    {b.label}
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch(`/api/devops/devices/${deviceId}/bookmarks/${b.id}`, {
                        method: "DELETE",
                      });
                      loadBookmarks();
                    }}
                    className="text-[#94a3b8] hover:text-[#fb7185]"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Dual or Single File Lists */}
      <div
        className={`grid min-h-0 flex-1 ${
          dualMode ? "grid-cols-2 divide-x divide-[#2a313a]" : "grid-cols-1"
        }`}
      >
        {/* Local Pane (Dual Mode) */}
        {dualMode && (
          <div className="flex min-h-0 flex-col">
            <div className="flex shrink-0 items-center gap-1 border-b border-[#2a313a] bg-[#0f1216] px-2 py-1 font-mono text-[11px] text-[#94a3b8]">
              <span className="shrink-0 text-[#38bdf8]">本机</span>
              {localDrives.length > 1 && (
                <select
                  value={localDir.slice(0, 3)}
                  onChange={(e) => loadLocal(e.target.value)}
                  className="rounded bg-[#1e242d] px-1 text-[10px] text-[#e2e8f0]"
                >
                  {localDrives.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              )}
              <span className="min-w-0 flex-1 truncate">{localDir}</span>
              <button
                type="button"
                onClick={goParentLocal}
                className="rounded p-0.5 hover:bg-[#2a313a] hover:text-white"
              >
                <ArrowUp className="h-3 w-3" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-1 font-mono text-xs">
              {localFiles.map((f) => (
                <div
                  key={f.path}
                  className="group flex items-center gap-1 rounded px-1.5 py-1 hover:bg-[#222933]"
                >
                  <button
                    type="button"
                    onClick={() => f.is_dir && loadLocal(f.path)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                  >
                    {f.is_dir ? (
                      <Folder className="h-3.5 w-3.5 shrink-0 text-[#fbbf24]" />
                    ) : (
                      <FileText className="h-3.5 w-3.5 shrink-0 text-[#94a3b8]" />
                    )}
                    <span className="truncate text-[#e6edf3]">{f.name}</span>
                  </button>
                  {!f.is_dir && (
                    <button
                      type="button"
                      onClick={() => enqueueLocalToRemote(f)}
                      title="后台上传到远端当前目录"
                      className="hidden rounded bg-[#34d399]/20 px-1.5 py-0.5 text-[10px] text-[#34d399] group-hover:inline-flex items-center gap-0.5"
                    >
                      传 <ArrowRight className="h-2.5 w-2.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Remote SFTP Pane */}
        <div className="flex min-h-0 flex-col">
          <div className="shrink-0 truncate border-b border-[#2a313a] bg-[#0f1216] px-2.5 py-1.5 font-mono text-xs text-[#94a3b8]">
            {cwd}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5 font-mono text-[13px]">
            {errMsg ? (
              <p className="p-3 text-xs text-[#fb7185]">{errMsg}</p>
            ) : files.length === 0 ? (
              <p className="p-4 text-center text-xs text-[#94a3b8]">空目录</p>
            ) : (
              files.map((f) => (
                <div
                  key={f.path}
                  className="group flex items-center gap-1 rounded-md px-2 py-1 hover:bg-[#222933]"
                >
                  <button
                    type="button"
                    onClick={() =>
                      f.is_dir ? loadRemote(f.path, showHidden) : openEditor(f)
                    }
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    {f.is_dir ? (
                      <Folder className="h-4 w-4 shrink-0 text-[#fbbf24]" />
                    ) : (
                      <FileText className="h-4 w-4 shrink-0 text-[#38bdf8]" />
                    )}
                    <span className="truncate text-[#e6edf3]">{f.name}</span>
                  </button>

                  <span className="hidden shrink-0 text-[10px] text-[#64748b] group-hover:hidden sm:inline">
                    {f.perm_oct}
                  </span>

                  <div className="hidden shrink-0 items-center gap-1 group-hover:flex">
                    <button
                      type="button"
                      onClick={() =>
                        setChmodModal({ path: f.path, octal: f.perm_oct || "0644", recursive: false })
                      }
                      title={`修改权限 (${f.perm_oct})`}
                      className="text-[#94a3b8] hover:text-[#fbbf24]"
                    >
                      <Lock className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => renameItem(f)}
                      title="重命名"
                      className="text-[#94a3b8] hover:text-[#38bdf8]"
                    >
                      <Edit3 className="h-3 w-3" />
                    </button>
                    {!f.is_dir && (
                      <button
                        type="button"
                        onClick={() => enqueueRemoteToLocal(f)}
                        title={dualMode ? "下载到左栏本机目录" : "浏览器下载"}
                        className="text-[#94a3b8] hover:text-[#34d399]"
                      >
                        <Download className="h-3 w-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => deleteItem(f)}
                      title="删除"
                      className="text-[#94a3b8] hover:text-[#fb7185]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Background Async Transfer Queue Drawer */}
      {showQueue && (
        <div className="max-h-40 shrink-0 overflow-y-auto border-t border-[#2a313a] bg-[#0e1116] p-2 font-mono text-[11px]">
          <div className="mb-1 flex items-center justify-between text-[#94a3b8]">
            <span>后台传输队列 ({transfers.length})</span>
            <button type="button" onClick={() => setShowQueue(false)} className="hover:text-white">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          {transfers.length === 0 ? (
            <p className="py-2 text-center text-[#64748b]">暂无传输任务</p>
          ) : (
            transfers.slice(0, 8).map((j) => {
              const pct =
                j.total_bytes > 0 ? Math.min(100, (j.done_bytes * 100) / j.total_bytes) : j.status === "done" ? 100 : 0;
              return (
                <div key={j.id} className="mb-1.5 rounded bg-[#181d24] p-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[#e6edf3]">
                      [{j.direction === "upload" ? "上传" : "下载"}] {j.file_name}
                    </span>
                    <span className="shrink-0 text-[#34d399]">
                      {j.status === "running"
                        ? `${pct.toFixed(0)}% · ${formatBytes(j.speed_bps)}/s`
                        : j.status}
                    </span>
                  </div>
                  <div className="mt-1 h-1 overflow-hidden rounded bg-[#2a313a]">
                    <div
                      className={`h-full ${j.status === "failed" ? "bg-[#fb7185]" : "bg-[#34d399]"}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Online Code/Config Editor Modal */}
      {editor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="flex h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#2a313a] bg-[#14171c] text-[#e6edf3] shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#2a313a] bg-[#1b2028] px-4 py-2.5">
              <span className="font-mono text-xs font-semibold text-[#f8fafc]">
                在线编辑 · {editor.path}
              </span>
              <div className="flex items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-xs text-[#cbd5e1]">
                  <input
                    type="checkbox"
                    checked={editor.backup}
                    onChange={(e) => setEditor({ ...editor, backup: e.target.checked })}
                  />
                  保存前自动备份 .bak
                </label>
                <button
                  type="button"
                  onClick={saveEditor}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#10b981] px-3 py-1 text-xs font-semibold text-[#022c22] hover:bg-[#34d399]"
                >
                  <Save className="h-3.5 w-3.5" /> 保存同步远端
                </button>
                <button
                  type="button"
                  onClick={() => setEditor(null)}
                  className="text-[#94a3b8] hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <textarea
              value={editor.content}
              onChange={(e) => setEditor({ ...editor, content: e.target.value })}
              spellCheck={false}
              className="min-h-0 flex-1 resize-none bg-[#0c0f13] p-4 font-mono text-[13px] leading-relaxed text-[#e6edf3] focus:outline-none"
            />
          </div>
        </div>
      )}

      {/* Visual Chmod Permission Modal */}
      {chmodModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-[#2a313a] bg-[#14171c] p-5 text-[#e6edf3] shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#f8fafc]">可视化权限管理 (chmod)</h3>
              <button
                type="button"
                onClick={() => setChmodModal(null)}
                className="text-[#94a3b8] hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="truncate font-mono text-xs text-[#94a3b8]">{chmodModal.path}</p>

            <div className="grid grid-cols-4 gap-2 rounded-xl border border-[#2a313a] bg-[#0f1216] p-3 text-center text-xs">
              <div className="text-left text-[#94a3b8]">角色</div>
              <div>读 (4)</div>
              <div>写 (2)</div>
              <div>执行 (1)</div>
              {(
                [
                  ["所有者 (Owner)", 0o400, 0o200, 0o100],
                  ["用户组 (Group)", 0o040, 0o020, 0o010],
                  ["其他 (Other)", 0o004, 0o002, 0o001],
                ] as const
              ).map(([label, rBit, wBit, xBit]) => (
                <div key={label} className="contents">
                  <div className="text-left text-[#cbd5e1]">{label}</div>
                  <input
                    type="checkbox"
                    checked={(octNum & rBit) !== 0}
                    onChange={() => togglePermBit(rBit)}
                  />
                  <input
                    type="checkbox"
                    checked={(octNum & wBit) !== 0}
                    onChange={() => togglePermBit(wBit)}
                  />
                  <input
                    type="checkbox"
                    checked={(octNum & xBit) !== 0}
                    onChange={() => togglePermBit(xBit)}
                  />
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between gap-3">
              <label className="flex items-center gap-2 font-mono text-xs">
                <span>八进制值：</span>
                <input
                  value={chmodModal.octal}
                  onChange={(e) => setChmodModal({ ...chmodModal, octal: e.target.value })}
                  className="w-20 rounded border border-[#334155] bg-[#0b0e12] px-2 py-1 text-center text-[#34d399]"
                />
              </label>
              <label className="inline-flex items-center gap-1.5 text-xs text-[#cbd5e1]">
                <input
                  type="checkbox"
                  checked={chmodModal.recursive}
                  onChange={(e) =>
                    setChmodModal({ ...chmodModal, recursive: e.target.checked })
                  }
                />
                递归应用子目录 (-R)
              </label>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setChmodModal(null)}
                className="rounded-lg border border-[#334155] px-3 py-1.5 text-xs text-[#94a3b8]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={applyChmod}
                className="rounded-lg bg-[#10b981] px-4 py-1.5 text-xs font-semibold text-[#022c22]"
              >
                应用权限
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
