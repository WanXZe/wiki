"use client";

import { useEffect } from "react";
import { useWorkspace } from "@/lib/workspace-context";
import { API_BASE, apiFetch } from "@/lib/api";

export function WallpaperLayer() {
  const { currentUser, wall, setWall } = useWorkspace();

  // Sync saved wallpaper config from backend once authenticated
  useEffect(() => {
    if (!currentUser) return;
    let cancelled = false;
    apiFetch<{ wall?: Partial<typeof wall> }>("/api/blog/settings")
      .then((res) => {
        if (cancelled) return;
        if (res?.wall) {
          setWall({ ...wall, ...res.wall });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser?.uid]);

  // Toggle glass & wallpaper classes on html
  useEffect(() => {
    const html = document.documentElement;
    if (wall.url) {
      html.classList.add("has-wall");
      html.classList.toggle("wall-glass", wall.glass);
    } else {
      html.classList.remove("has-wall", "wall-glass");
    }
  }, [wall.url, wall.glass]);

  // Global click ripple effect (migrated from KBLook)
  useEffect(() => {
    if (!wall.clickEnabled) return;
    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const ring = document.createElement("span");
      ring.className = "kb-fx-ring";
      const size = Math.max(12, Math.min(64, wall.clickSize || 26));
      ring.style.width = `${size}px`;
      ring.style.height = `${size}px`;
      ring.style.left = `${e.clientX}px`;
      ring.style.top = `${e.clientY}px`;
      if (wall.clickColor) {
        ring.style.borderColor = wall.clickColor;
      }
      document.body.appendChild(ring);
      window.setTimeout(() => {
        ring.remove();
      }, 620);
    };
    document.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, { capture: true });
    };
  }, [wall.clickEnabled, wall.clickColor, wall.clickSize]);

  if (!wall.url) return null;

  const resolvedUrl = wall.url.startsWith("/api/")
    ? `${API_BASE}${wall.url}`
    : wall.url;
  const cssOpacity = Math.max(0, Math.min(1, (100 - wall.opacity) / 100));

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 bg-cover bg-center bg-no-repeat transition-all duration-300"
      style={{
        backgroundImage: `url("${resolvedUrl.replace(/["\\]/g, "\\$&")}")`,
        opacity: cssOpacity,
        filter: wall.blur > 0 ? `blur(${wall.blur}px)` : undefined,
        transform: wall.blur > 0 ? "scale(1.04)" : undefined,
      }}
    />
  );
}
