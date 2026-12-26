"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Palette, RotateCcw, Sliders } from "lucide-react";

export type PresetThemeId =
  | "dark-sky"
  | "dark-emerald"
  | "light-indigo"
  | "light-amber"
  | "custom";

export interface CustomRgbTheme {
  mode: "dark" | "light";
  accent: [number, number, number]; // R, G, B
  bg: [number, number, number]; // R, G, B
}

export const PRESET_THEMES: {
  id: Exclude<PresetThemeId, "custom">;
  label: string;
  dot: string;
  bg: string;
}[] = [
  { id: "dark-sky", label: "深海蓝", dot: "#38bdf8", bg: "#090b10" },
  { id: "dark-emerald", label: "暗夜绿", dot: "#10b981", bg: "#070d0b" },
  { id: "light-indigo", label: "极简白", dot: "#4f46e5", bg: "#f8fafc" },
  { id: "light-amber", label: "暖纸读", dot: "#d97706", bg: "#faf7f2" },
];

const DEFAULT_CUSTOM: CustomRgbTheme = {
  mode: "dark",
  accent: [99, 102, 241],
  bg: [11, 15, 25],
};

const THEME_KEY = "devhub_theme";
const CUSTOM_KEY = "devhub_custom_rgb";

function rgbToHex(r: number, g: number, b: number): string {
  return (
    "#" +
    [r, g, b]
      .map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0"))
      .join("")
  );
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return [56, 189, 248];
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function clamp(v: number, lo = 0, hi = 255) {
  return Math.max(lo, Math.min(hi, Math.round(v)));
}

function clearCustomVars() {
  const root = document.documentElement;
  [
    "--bg",
    "--sidebar-bg",
    "--surface",
    "--surface-2",
    "--input-bg",
    "--border",
    "--text-strong",
    "--text",
    "--muted",
    "--accent",
    "--accent-hover",
    "--accent-soft",
    "--accent-ring",
    "--accent-text",
    "--accent-fg",
    "--accent-inv",
    "--accent-inv-soft",
    "--accent-inv-ring",
  ].forEach((k) => root.style.removeProperty(k));
}

export function applyCustomRgb(cfg: CustomRgbTheme) {
  const root = document.documentElement;
  const [ar, ag, ab] = cfg.accent;
  const [br, bg, bb] = cfg.bg;
  const isLight = cfg.mode === "light";

  root.setAttribute("data-theme", isLight ? "light-custom" : "dark-custom");

  const delta = (d: number) =>
    `rgb(${clamp(br + d)}, ${clamp(bg + d)}, ${clamp(bb + d)})`;

  root.style.setProperty("--bg", `rgb(${br}, ${bg}, ${bb})`);
  root.style.setProperty("--sidebar-bg", isLight ? delta(8) : delta(5));
  root.style.setProperty("--surface", isLight ? delta(12) : delta(11));
  root.style.setProperty("--surface-2", isLight ? delta(-10) : delta(20));
  root.style.setProperty("--input-bg", isLight ? delta(5) : delta(-3));
  root.style.setProperty("--border", isLight ? delta(-28) : delta(34));

  root.style.setProperty("--text-strong", isLight ? "#0f172a" : "#f8fafc");
  root.style.setProperty("--text", isLight ? "#1e293b" : "#e2e8f0");
  root.style.setProperty("--muted", isLight ? "#64748b" : "#94a3b8");

  const accentHex = rgbToHex(ar, ag, ab);
  const hoverHex = rgbToHex(
    clamp(ar + (isLight ? -20 : 28)),
    clamp(ag + (isLight ? -20 : 28)),
    clamp(ab + (isLight ? -20 : 28))
  );
  const luminance = 0.299 * ar + 0.587 * ag + 0.114 * ab;

  root.style.setProperty("--accent", accentHex);
  root.style.setProperty("--accent-hover", hoverHex);
  root.style.setProperty("--accent-soft", `rgba(${ar}, ${ag}, ${ab}, ${isLight ? 0.12 : 0.16})`);
  root.style.setProperty("--accent-ring", `rgba(${ar}, ${ag}, ${ab}, 0.42)`);
  root.style.setProperty("--accent-text", isLight ? rgbToHex(clamp(ar - 25), clamp(ag - 25), clamp(ab - 25)) : rgbToHex(clamp(ar + 45), clamp(ag + 45), clamp(ab + 45)));
  root.style.setProperty("--accent-fg", luminance > 155 ? "#0f172a" : "#ffffff");

  // Complementary (inverse) accent for selected borders/highlights
  const ir = clamp(255 - ar, isLight ? 20 : 60, isLight ? 215 : 245);
  const ig = clamp(255 - ag, isLight ? 20 : 60, isLight ? 215 : 245);
  const ib = clamp(255 - ab, isLight ? 20 : 60, isLight ? 215 : 245);
  root.style.setProperty("--accent-inv", rgbToHex(ir, ig, ib));
  root.style.setProperty("--accent-inv-soft", `rgba(${ir}, ${ig}, ${ib}, ${isLight ? 0.12 : 0.16})`);
  root.style.setProperty("--accent-inv-ring", `rgba(${ir}, ${ig}, ${ib}, 0.45)`);
}

export function applyPresetTheme(id: Exclude<PresetThemeId, "custom">) {
  if (typeof document === "undefined") return;
  clearCustomVars();
  document.documentElement.setAttribute("data-theme", id);
  try {
    localStorage.setItem(THEME_KEY, id);
  } catch {
    // ignore
  }
}

export function ThemeSwitcher({ collapsed = false }: { collapsed?: boolean }) {
  const [current, setCurrent] = useState<PresetThemeId>("dark-sky");
  const [expanded, setExpanded] = useState(false);
  const [showRgb, setShowRgb] = useState(false);
  const [custom, setCustom] = useState<CustomRgbTheme>(DEFAULT_CUSTOM);

  useEffect(() => {
    try {
      const savedCustom = localStorage.getItem(CUSTOM_KEY);
      const parsedCustom: CustomRgbTheme = savedCustom
        ? { ...DEFAULT_CUSTOM, ...JSON.parse(savedCustom) }
        : DEFAULT_CUSTOM;
      setCustom(parsedCustom);

      const savedTheme = localStorage.getItem(THEME_KEY) as PresetThemeId | null;
      if (savedTheme === "custom") {
        setCurrent("custom");
        applyCustomRgb(parsedCustom);
      } else if (savedTheme && PRESET_THEMES.some((p) => p.id === savedTheme)) {
        setCurrent(savedTheme);
        applyPresetTheme(savedTheme);
      } else {
        setCurrent("dark-sky");
        applyPresetTheme("dark-sky");
      }
    } catch {
      applyPresetTheme("dark-sky");
    }
  }, []);

  function pickPreset(id: Exclude<PresetThemeId, "custom">) {
    setCurrent(id);
    applyPresetTheme(id);
  }

  function updateCustom(next: CustomRgbTheme) {
    setCustom(next);
    setCurrent("custom");
    applyCustomRgb(next);
    try {
      localStorage.setItem(THEME_KEY, "custom");
      localStorage.setItem(CUSTOM_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }

  function cyclePreset() {
    const idx = PRESET_THEMES.findIndex((p) => p.id === current);
    const next = PRESET_THEMES[(idx + 1) % PRESET_THEMES.length].id;
    pickPreset(next);
  }

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={cyclePreset}
        title="切换主题颜色"
        className="flex w-full items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text-strong)]"
      >
        <Palette className="h-4 w-4" />
      </button>
    );
  }

  const currentLabel =
    current === "custom"
      ? `RGB ${rgbToHex(...custom.accent)}`
      : PRESET_THEMES.find((t) => t.id === current)?.label || "深海蓝";

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] transition-all">
      {/* Collapsible Header Bar */}
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between px-3 py-2.5 text-xs text-[var(--text-strong)] hover:opacity-90"
      >
        <span className="inline-flex items-center gap-2 font-semibold">
          <span
            className="h-3.5 w-3.5 rounded-full ring-2 ring-[var(--accent-ring)]"
            style={{ backgroundColor: "var(--accent)" }}
          />
          主题配色
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-md bg-[var(--surface-2)] px-2 py-0.5 font-sans text-xs font-semibold text-[var(--text-strong)]">
          {currentLabel}
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 text-[var(--muted)]" />
          ) : (
            <ChevronUp className="h-3.5 w-3.5 text-[var(--muted)]" />
          )}
        </span>
      </button>

      {/* Expandable Panel */}
      {expanded && (
        <div className="space-y-3 border-t border-[var(--border)] p-2.5">
          {/* Classic 4 Presets */}
          <div>
            <div className="mb-1.5 text-xs font-medium text-[var(--muted)]">
              经典配色
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {PRESET_THEMES.map((t) => {
                const active = current === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => pickPreset(t.id)}
                    title={t.label}
                    className={`flex flex-col items-center gap-1 rounded-md border px-1 py-1.5 text-xs transition ${
                      active
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--text-strong)]"
                        : "border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--accent)]"
                    }`}
                  >
                    <span
                      className="flex h-4 w-4 items-center justify-center rounded-full border border-black/25"
                      style={{ backgroundColor: t.bg }}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: t.dot }}
                      />
                    </span>
                    <span className="truncate">{t.label.slice(0, 2)}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* RGB Customizer Toggle */}
          <div className="flex items-center justify-between pt-0.5">
            <button
              type="button"
              onClick={() => setShowRgb((v) => !v)}
              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[var(--accent-text)] hover:underline"
            >
              <Sliders className="h-3 w-3" />
              {showRgb ? "收起 RGB 调色盘" : "RGB 自定义调色盘"}
            </button>
            {current === "custom" && (
              <button
                type="button"
                onClick={() => pickPreset("dark-sky")}
                title="恢复默认"
                className="inline-flex items-center gap-1 text-[10px] text-[var(--muted)] hover:text-[var(--text-strong)]"
              >
                <RotateCcw className="h-3 w-3" /> 重置
              </button>
            )}
          </div>

          {showRgb && (
            <div className="space-y-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 text-[11px]">
              {/* Base Light/Dark Mode */}
              <div className="flex items-center justify-between">
                <span className="text-[var(--muted)]">基础明暗</span>
                <div className="flex gap-1">
                  {(["dark", "light"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() =>
                        updateCustom({
                          ...custom,
                          mode: m,
                          bg: m === "light" ? [245, 247, 251] : [11, 15, 25],
                        })
                      }
                      className={`rounded px-2 py-0.5 text-[10px] ${
                        custom.mode === m && current === "custom"
                          ? "bg-[var(--accent)] text-[var(--accent-fg)] font-semibold"
                          : "bg-[var(--surface-2)] text-[var(--muted)]"
                      }`}
                    >
                      {m === "dark" ? "暗色" : "浅色"}
                    </button>
                  ))}
                </div>
              </div>

              {/* Accent RGB */}
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">强调色 RGB</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[10px] text-[var(--text)]">
                      {rgbToHex(...custom.accent)}
                    </span>
                    <input
                      type="color"
                      value={rgbToHex(...custom.accent)}
                      onChange={(e) =>
                        updateCustom({ ...custom, accent: hexToRgb(e.target.value) })
                      }
                      className="h-4 w-5 cursor-pointer rounded border-0 bg-transparent p-0"
                    />
                  </div>
                </div>
                {(["R", "G", "B"] as const).map((ch, idx) => (
                  <label key={ch} className="flex items-center gap-2 font-mono text-[10px]">
                    <span className="w-3 text-[var(--muted)]">{ch}</span>
                    <input
                      type="range"
                      min={0}
                      max={255}
                      value={custom.accent[idx]}
                      onChange={(e) => {
                        const nextAccent: [number, number, number] = [...custom.accent];
                        nextAccent[idx] = Number(e.target.value);
                        updateCustom({ ...custom, accent: nextAccent });
                      }}
                      className="h-1 flex-1 accent-[var(--accent)]"
                    />
                    <span className="w-6 text-right text-[var(--muted)]">
                      {custom.accent[idx]}
                    </span>
                  </label>
                ))}
              </div>

              {/* Background RGB */}
              <div className="space-y-1 border-t border-[var(--border)] pt-2">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--muted)]">背景底色 RGB</span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[10px] text-[var(--text)]">
                      {rgbToHex(...custom.bg)}
                    </span>
                    <input
                      type="color"
                      value={rgbToHex(...custom.bg)}
                      onChange={(e) =>
                        updateCustom({ ...custom, bg: hexToRgb(e.target.value) })
                      }
                      className="h-4 w-5 cursor-pointer rounded border-0 bg-transparent p-0"
                    />
                  </div>
                </div>
                {(["R", "G", "B"] as const).map((ch, idx) => (
                  <label key={ch} className="flex items-center gap-2 font-mono text-[10px]">
                    <span className="w-3 text-[var(--muted)]">{ch}</span>
                    <input
                      type="range"
                      min={0}
                      max={255}
                      value={custom.bg[idx]}
                      onChange={(e) => {
                        const nextBg: [number, number, number] = [...custom.bg];
                        nextBg[idx] = Number(e.target.value);
                        updateCustom({ ...custom, bg: nextBg });
                      }}
                      className="h-1 flex-1 accent-[var(--accent)]"
                    />
                    <span className="w-6 text-right text-[var(--muted)]">
                      {custom.bg[idx]}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
