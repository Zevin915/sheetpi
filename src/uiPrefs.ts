export type HoverSpeed = "slow" | "normal" | "fast";

/* ---------- 界面偏好：图标大小 / 风格 ---------- */
export type IconSizeKey = "small" | "normal" | "large" | "xlarge";
export const ICON_SIZES: { key: IconSizeKey; label: string; icon: number; btn: number }[] = [
  { key: "small", label: "小", icon: 14, btn: 26 },
  { key: "normal", label: "标准", icon: 16, btn: 30 },
  { key: "large", label: "大", icon: 19, btn: 34 },
  { key: "xlarge", label: "特大", icon: 22, btn: 38 },
];
export type ThemeKey = "light" | "dark" | "spring" | "summer" | "autumn" | "winter";
export const THEMES: { key: ThemeKey; label: string; color: string }[] = [
  { key: "light", label: "浅色", color: "#f5f6f8" },
  { key: "dark", label: "深色", color: "#1e2126" },
  { key: "spring", label: "春·青芽", color: "#4f9d69" },
  { key: "summer", label: "夏·碧波", color: "#1f8a9e" },
  { key: "autumn", label: "秋·琥珀", color: "#b7791f" },
  { key: "winter", label: "冬·雪松", color: "#4a7bd1" },
];
export const THEME_KEYS = THEMES.map((t) => t.key);

export interface UiPrefs { iconSize: IconSizeKey; theme: ThemeKey; defaultOpen: boolean; minimal: boolean; hoverSpeed: HoverSpeed; hideNavWhenAgent: boolean; logEnabled: boolean }
export const HOVER_SPEEDS: { key: HoverSpeed; label: string }[] = [
  { key: "slow", label: "慢" },
  { key: "normal", label: "正常" },
  { key: "fast", label: "快" },
];
export const DEFAULT_UI: UiPrefs = { iconSize: "normal", theme: "light", defaultOpen: false, minimal: false, hoverSpeed: "normal", hideNavWhenAgent: true, logEnabled: true };
export function loadUiPrefs(): UiPrefs {
  try {
    const prefs = { ...DEFAULT_UI, ...JSON.parse(localStorage.getItem("sheetpi.ui") ?? "{}") };
    if (!THEME_KEYS.includes(prefs.theme)) prefs.theme = "light";
    if (!["slow", "normal", "fast"].includes(prefs.hoverSpeed)) prefs.hoverSpeed = "normal";
    return prefs;
  }
  catch { return { ...DEFAULT_UI }; }
}
