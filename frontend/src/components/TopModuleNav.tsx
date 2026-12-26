"use client";

import { useWorkspace } from "@/lib/workspace-context";

/**
 * TopModuleNav renders each active module's own full-width top navigation / toolbar.
 */
export function TopModuleNav() {
  const { topBarContent } = useWorkspace();

  if (!topBarContent) {
    return null;
  }

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border)] bg-[var(--sidebar-bg)]/95 backdrop-blur-md">
      <div className="flex min-h-13 w-full flex-wrap items-center justify-between gap-2.5 px-3 py-2 sm:px-5">
        {topBarContent}
      </div>
    </header>
  );
}
