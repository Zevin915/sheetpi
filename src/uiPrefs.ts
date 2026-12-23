export type HoverSpeed = "slow" | "normal" | "fast";

/* ---------- 界面偏好：图标大小 / 风格 ---------- */
export type IconSizeKey = "small" | "normal" | "large" | "xlarge";
import { t } from "./i18n";

export const ICON_SIZES: { key: IconSizeKey; label: string; icon: number; btn: number }[] = [
  { key: "small", get label() { return t("iconSize.small"); }, icon: 14, btn: 26 },
  { key: "normal", get label() { return t("iconSize.normal"); }, icon: 16, btn: 30 },
  { key: "large", get label() { return t("iconSize.large"); }, icon: 19, btn: 34 },
  { key: "xlarge", get label() { return t("iconSize.xlarge"); }, icon: 22, btn: 38 },
];
export type ThemeKey = "light" | "dark" | "spring" | "summer" | "autumn" | "winter";
export const THEMES: { key: ThemeKey; label: string; color: string }[] = [
  { key: "light", get label() { return t("theme.light"); }, color: "#f5f6f8" },
  { key: "dark", get label() { return t("theme.dark"); }, color: "#1e2126" },
  { key: "spring", get label() { return t("theme.spring"); }, color: "#4f9d69" },
  { key: "summer", get label() { return t("theme.summer"); }, color: "#1f8a9e" },
  { key: "autumn", get label() { return t("theme.autumn"); }, color: "#b7791f" },
  { key: "winter", get label() { return t("theme.winter"); }, color: "#4a7bd1" },
];
export const THEME_KEYS = THEMES.map((t) => t.key);

/** 工具栏放不下时的行为：折叠（尾部进「更多」）/ 滚动（横向滚动，隐藏滚动条） */
export type ToolbarOverflow = "collapse" | "scroll";
export interface UiPrefs { iconSize: IconSizeKey; theme: ThemeKey; defaultOpen: boolean; minimal: boolean; hoverSpeed: HoverSpeed; hideNavWhenAgent: boolean; logEnabled: boolean; toolbarOverflow: ToolbarOverflow }
export const HOVER_SPEEDS: { key: HoverSpeed; label: string }[] = [
  { key: "slow", get label() { return t("hover.slow"); } },
  { key: "normal", get label() { return t("hover.normal"); } },
  { key: "fast", get label() { return t("hover.fast"); } },
];
export const DEFAULT_UI: UiPrefs = { iconSize: "normal", theme: "light", defaultOpen: false, minimal: false, hoverSpeed: "normal", hideNavWhenAgent: true, logEnabled: true, toolbarOverflow: "collapse" };
export function loadUiPrefs(): UiPrefs {
  try {
    const prefs = { ...DEFAULT_UI, ...JSON.parse(localStorage.getItem("sheetpi.ui") ?? "{}") };
    if (!THEME_KEYS.includes(prefs.theme)) prefs.theme = "light";
    if (!["slow", "normal", "fast"].includes(prefs.hoverSpeed)) prefs.hoverSpeed = "normal";
    // 工具栏溢出是后加字段：非法/缺省（旧存档）回到默认「折叠」
    if (prefs.toolbarOverflow !== "collapse" && prefs.toolbarOverflow !== "scroll") prefs.toolbarOverflow = "collapse";
    return prefs;
  }
  catch { return { ...DEFAULT_UI }; }
}
