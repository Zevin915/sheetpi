/**
 * 设置类工具（铺开 R1，2026-12-24）的纯逻辑：把模型给的参数整理成 aiPrefs / uiPrefs 的 patch，
 * 全部走白名单校验，绝不透传任意字段。AgentSidebar 的工具分支负责落回 updateAiPrefs / updateUiPrefs。
 *
 * 永不开放（NEVER_OPEN）护栏：API Key、模型/提供方、权限模式、退出应用、默认打开方式、UI 语言等
 * 敏感项不提供任何工具字段；执行层在套用 patch 前再查一遍（防后续重构把敏感键带进来）。
 */
import type { UiPrefs } from "./uiPrefs";

/** 永不开放：任何设置类工具的 patch 里出现这些键一律拒绝 */
export const NEVER_OPEN_KEYS = [
  "agentKey", "rememberKey", "provider", "model", "localBaseUrl", "localModel", "localVision",
  "permissionMode", "defaultOpen", "uiLanguage", "resetAllSettings", "confirmMode",
] as const;

/** 返回 patch 里命中的永不开放键（空数组 = 放行） */
export function findNeverKeys(patch: object | null | undefined): string[] {
  return NEVER_OPEN_KEYS.filter((k) => k in ((patch ?? {}) as Record<string, unknown>));
}

// 浮点感知夹取：不取整（语速 0.8 就存 0.8；e2e bug #1——round 把 0.6–1.4 全塌缩成 1）
function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function pickEnum<T extends string>(v: unknown, allowed: readonly T[]): T | null {
  const s = String(v ?? "").trim().toLowerCase();
  return (allowed as readonly string[]).includes(s) ? (s as T) : null;
}

// ---- voice_settings 扩参（aiPrefs 语音字段；在既有 realtimeRequireWake/wakeWord 之上）----

export interface VoiceExtrasPatch {
  voiceName?: string;
  voiceRate?: number;
  voicePitch?: number;
  ttsVoice?: "stella" | "tide";
  voiceSensitivity?: "high" | "standard" | "low";
  voicePanelMinimized?: boolean;
}

export function voiceExtrasPatch(args: Record<string, any>): VoiceExtrasPatch | null {
  const p: VoiceExtrasPatch = {};
  if (typeof args.voiceName === "string") p.voiceName = args.voiceName.trim().slice(0, 60);   // 空串 = 回退自动
  if (args.voiceRate !== undefined && args.voiceRate !== null && args.voiceRate !== "") {
    p.voiceRate = clampNum(args.voiceRate, 0.6, 1.4, 1);
  }
  if (args.voicePitch !== undefined && args.voicePitch !== null && args.voicePitch !== "") {
    p.voicePitch = clampNum(args.voicePitch, 0.7, 1.3, 1);
  }
  const tts = pickEnum(args.ttsVoice, ["stella", "tide"] as const);
  if (tts) p.ttsVoice = tts;
  const sens = pickEnum(args.voiceSensitivity, ["high", "standard", "low"] as const);
  if (sens) p.voiceSensitivity = sens;
  if (typeof args.voicePanelMinimized === "boolean") p.voicePanelMinimized = args.voicePanelMinimized;
  return Object.keys(p).length ? p : null;
}

// ---- appearance_settings（uiPrefs + agentWidthPx）----

export interface AppearancePatch {
  ui: Partial<UiPrefs>;
  agentWidthPx?: number;
}

const ICON_SIZES = ["small", "normal", "large", "xlarge"] as const;
const THEMES = ["light", "dark", "spring", "summer", "autumn", "winter"] as const;
const HOVER_SPEEDS = ["slow", "normal", "fast"] as const;

export function appearancePatch(args: Record<string, any>): AppearancePatch | null {
  const ui: Partial<UiPrefs> = {};
  const size = pickEnum(args.iconSize, ICON_SIZES);
  if (size) ui.iconSize = size;
  const theme = pickEnum(args.theme, THEMES);
  if (theme) ui.theme = theme;
  const speed = pickEnum(args.hoverSpeed, HOVER_SPEEDS);
  if (speed) ui.hoverSpeed = speed;
  const p: AppearancePatch = { ui };
  const w = Number(args.agentWidthPx);
  if (Number.isFinite(w) && w > 0) p.agentWidthPx = Math.min(560, Math.max(280, Math.round(w)));
  return (Object.keys(ui).length || p.agentWidthPx !== undefined) ? p : null;
}

// ---- reply_settings（aiPrefs：回答风格/回答语言/工具过程显示；下一轮生效）----

export interface ReplyPatch {
  replyStyle?: "concise" | "detailed";
  language?: "auto" | "zh" | "en";
  showToolCalls?: boolean;
}

export function replyPatch(args: Record<string, any>): ReplyPatch | null {
  const p: ReplyPatch = {};
  const style = pickEnum(args.replyStyle, ["concise", "detailed"] as const);
  if (style) p.replyStyle = style;
  const lang = pickEnum(args.language, ["auto", "zh", "en"] as const);
  if (lang) p.language = lang;
  if (typeof args.showToolCalls === "boolean") p.showToolCalls = args.showToolCalls;
  return Object.keys(p).length ? p : null;
}

// ---- companion_settings（aiPrefs.companion 整组合法化；未给的字段保持现值，由调用方合并）----

export interface CompanionPatch {
  trigger?: "off" | "instant" | "2s" | "5s";
  objects?: Partial<Record<"chart" | "image" | "page" | "range" | "header" | "button", boolean>>;
  tellAi?: boolean;
}

const COMPANION_OBJECT_KEYS = ["chart", "image", "page", "range", "header", "button"] as const;

export function companionPatch(args: Record<string, any>): CompanionPatch | null {
  const p: CompanionPatch = {};
  const trigger = pickEnum(args.trigger, ["off", "instant", "2s", "5s"] as const);
  if (trigger) p.trigger = trigger;
  const objects = (args as any)?.objects;
  if (objects && typeof objects === "object") {
    const o: CompanionPatch["objects"] = {};
    for (const k of COMPANION_OBJECT_KEYS) {
      if (typeof objects[k] === "boolean") o[k] = objects[k];
    }
    if (Object.keys(o).length) p.objects = o;
  }
  if (typeof args.tellAi === "boolean") p.tellAi = args.tellAi;
  return Object.keys(p).length ? p : null;
}

// ---- autosave_settings（autoSave 是 App 状态、logEnabled 是 uiPrefs）----

export interface AutosavePatch {
  autoSave?: boolean;
  logEnabled?: boolean;
}

export function autosavePatch(args: Record<string, any>): AutosavePatch | null {
  const p: AutosavePatch = {};
  if (typeof args.autoSave === "boolean") p.autoSave = args.autoSave;
  if (typeof args.logEnabled === "boolean") p.logEnabled = args.logEnabled;
  return Object.keys(p).length ? p : null;
}

// ---- 铺开 R2（2026-12-24）：conversation_settings / allowWholeSheet 特殊通道 / feature_toggles ----

export interface ConversationPatch {
  autoCompact?: boolean;
  compactPercent?: 50 | 65 | 80;
  summaryMaxChars?: 3000 | 5000 | 8000;
  compactKeep?: number;
  contextScope?: "selection" | "focus" | "sheet";
  allowWholeSheet?: boolean;
}

export function conversationPatch(args: Record<string, any>): ConversationPatch | null {
  const p: ConversationPatch = {};
  if (typeof args.autoCompact === "boolean") p.autoCompact = args.autoCompact;
  const pct = Number(args.compactPercent);
  if (pct === 50 || pct === 65 || pct === 80) p.compactPercent = pct;
  const smc = Number(args.summaryMaxChars);
  if (smc === 3000 || smc === 5000 || smc === 8000) p.summaryMaxChars = smc;
  const keep = Number(args.compactKeep);
  if (Number.isFinite(keep)) p.compactKeep = Math.min(50, Math.max(2, Math.round(keep)));
  const scope = pickEnum(args.contextScope, ["selection", "focus", "sheet"] as const);
  if (scope) p.contextScope = scope;
  if (typeof args.allowWholeSheet === "boolean") p.allowWholeSheet = args.allowWholeSheet;
  return Object.keys(p).length ? p : null;
}

/** 读取范围是否被放宽（收窄/不变 = false）：宽范围要在确认卡里显式标注 */
export function scopeWidened(oldScope: string, newScope: string): boolean {
  const rank: Record<string, number> = { selection: 0, focus: 1, sheet: 2 };
  return (rank[newScope] ?? 0) > (rank[oldScope] ?? 0);
}

/** 纯显示类开关白名单（feature_toggles 只能改这些；只隐藏按钮，任务仍可用） */
export const FEATURE_TOGGLE_WHITELIST = [
  "formulaBar", "footerSum", "zoomCtl", "status", "gridlineBtn", "edgeNav", "navBall", "helpBtn", "fullscreenBtn", "minimalBtn",
] as const;

/** 硬排除：这些开关绝不允许助手自己关（关了等于自残——工具管线会跟着消失） */
export const FEATURE_TOGGLE_HARD_EXCLUDE = ["ai", "voice", "skills", "meta", "pages"] as const;

export interface FeatureToggleRequest { key: string; enabled: boolean; excluded: boolean }

export function featureToggleRequest(key: string, enabled: boolean): FeatureToggleRequest | null {
  const k = String(key ?? "").trim();
  if (!k) return null;
  if ((FEATURE_TOGGLE_HARD_EXCLUDE as readonly string[]).includes(k)) return { key: k, enabled, excluded: true };
  if (!(FEATURE_TOGGLE_WHITELIST as readonly string[]).includes(k)) return null;
  return { key: k, enabled, excluded: false };
}
