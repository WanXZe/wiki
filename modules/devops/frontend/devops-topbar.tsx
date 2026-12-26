"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { Activity, Cpu, Flame, Monitor, Server } from "lucide-react";
import { useWorkspace } from "@/lib/workspace-context";

export function useDevOpsTopBar(sectionTitle: string) {
  const pathname = usePathname();
  const { selectedDevice, setTopBarContent, currentUser } = useWorkspace();
  const isLocal = Boolean(selectedDevice.is_local || selectedDevice.id === 0);
  const isAdmin = currentUser?.role === "admin";

  useEffect(() => {
    setTopBarContent(
      <>
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-sm font-bold text-[var(--text-strong)]">
            DevOps · {sectionTitle}
          </span>
          <Link
            href="/devops"
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-xs font-medium transition ${
              isLocal
                ? "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]"
                : "border-emerald-600/40 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
            }`}
            title="点击返回设备总览切换设备"
          >
            {isLocal ? <Monitor className="h-3.5 w-3.5" /> : <Server className="h-3.5 w-3.5" />}
            <span>
              {isLocal
                ? isAdmin
                  ? "当前设备：本机"
                  : "未选择远程设备"
                : `当前设备：${selectedDevice.name} (${selectedDevice.host})`}
            </span>
          </Link>
        </div>

        <div className="flex items-center gap-2">
          {pathname !== "/devops" && (
            <Link
              href="/devops"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
            >
              <Cpu className="h-3.5 w-3.5 text-[var(--accent)]" />
              切换设备
            </Link>
          )}
          {pathname !== "/devops/firewall" && (
            <Link
              href="/devops/firewall"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
            >
              <Flame className="h-3.5 w-3.5 text-amber-500" />
              防火墙
            </Link>
          )}
          {pathname !== "/devops/traffic" && (
            <Link
              href="/devops/traffic"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)]"
            >
              <Activity className="h-3.5 w-3.5 text-sky-500" />
              流量日志
            </Link>
          )}
        </div>
      </>
    );
    return () => setTopBarContent(null);
  }, [sectionTitle, pathname, isLocal, isAdmin, selectedDevice.name, selectedDevice.host, setTopBarContent]);
}
