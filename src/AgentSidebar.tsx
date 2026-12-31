import { taskLabel } from "./tasks";
import { addMemoryEntry, listMemoryEntries, removeMemoryEntry, voiceSettingsPatch } from "./memoryTool";
import { appearancePatch, autosavePatch, companionPatch, conversationPatch, featureToggleRequest, findNeverKeys, replyPatch, scopeWidened, voiceExtrasPatch } from "./assistantTools";
import { appConfirm, gateWatchdog } from "./appConfirm";
import { getMeta, resolveSheet } from "./meta";
import { getAPI } from "./univer";
import { correctByPinyin } from "./homophone";
import { useEffect, useMemo, useRef, useState } from "react";
import { deepseekChatStream, deepseekComplete, deepseekSummarize, deepseekTTS, deepseekASR, fetchBalance, AGENT_DESTRUCTIVE, isAgentToolName, classifyVoiceConfirm, matchVoiceOption, type AgentChatMessage, type AgentContentPart, type UsageInfo } from "./agent";
import { addUsage, formatCost, formatTokens, getTodayUsage, type UsageRow } from "./usage";
import { taskRisk, taskUndoable, truncateToolResult, quoteUnsafeBigInts } from "./tasks";
import { parseA1Range } from "./appHelpers";
import { scanMergeDiscards } from "./mergeDiscard";
import { batchOpConfirmNote } from "./features/batchOps";
import { loadBalanceCache, saveBalanceCache, type BalanceCache } from "./balance";
import { VoiceListener, MIC_ONE_SHOT_TIMEOUT_MS } from "./voiceListener";
import { gateRealtimeHeard, isVoiceNoise, matchVoiceUiCommand, matchWakeWord, parseWakeVariants } from "./voiceGateway";
import { cleanForSpeech, nextSpokenSentence, spokenSummary, SPEAK_MAX_CHARS, SPEAK_MAX_SENTENCES } from "./voiceSpeech";
import { loadSkills, skillsPrompt, skillByName, upsertSkill, saveSkills } from "./skillStore";
import { loadAiPrefs, type AiPrefs, type PermissionMode , defaultWakeWord } from "./aiPrefs";
import type { UiPrefs } from "./uiPrefs";
import type { CompanionAction } from "./companion";
import { listConversations, getConversation, putConversation, deleteConversation, type StoredConversation } from "./chatStore";
import { buildAiManual } from "./aiManual";
import { logEvent } from "./logger";
import { Markdown, CopyBtn } from "./Markdown";
import { IconArrowsMinimize, IconTrash, IconScreenshot, IconPaperclip, IconMicrophone, IconMicrophone2, IconWaveSine, IconRepeat, IconEar, IconWorld } from "@tabler/icons-react";
import { foldServerEvents, summarizeServerTools, webSearchMode, withCitations, withServerTools, type ServerToolEvent, type WebSource } from "./webSearch";
import { nativeReadUrl, nativeWebSearch } from "./native";
import type { AiProviderConfig } from "./provider";
import type { AgentApiBus } from "./assistantApi";
import { pickConversationForDoc } from "./assistantApiStore";
import { t, tf, useT, getLang, type MessageKey } from "./i18n";

export type AgentConfirmMode = "confirm" | "danger" | "silent";

/** 当前工作簿的名字目录：由 App 传入（生产包没有 window.__SHEETPI__ 调试钩子） */
export interface AgentCatalog {
  sheets: string[];
  workbooks: string[];
  charts: string[];
  pages: string[];
}

export interface AgentContextInfo {
  workbookName: string;
  sheetCount: number;
  sheetNames: string[];
  sheetName: string;
  range: string;
  rows: number;
  cols: number;
  metaVersion: number;
  fields: string[];
  pageTitle?: string | null;
  pageCount?: number;
  /** AI 伴随：鼠标最近停留的对象描述（tellAi 开且有过停留时才有） */
  focus?: string | null;
}

interface Props {
  /** 助手侧栏宽度（px）：设置档位或拖左缘调整 */
  agentWidth?: number;
  onAgentWidthResize?: (px: number) => void;
  apiKey: string;
  /** 当前提供方：DeepSeek 云端 / OpenAI 兼容本地服务。所有真实模型调用都要带上 */
  provider: AiProviderConfig;
  prefsSummary: string;
  customInstructions: string;
  connected: boolean;
  onOpenSettings: () => void;
  onSkillsChanged?: () => void;
  model: string;
  mode: PermissionMode;
  onMode: (m: PermissionMode) => void;
  voiceMode?: boolean;
  onSwitchMode?: (voice: boolean) => void;
  onStatus?: (s: "idle" | "working" | "asking" | "speaking") => void;
  wakeWord?: string;
  /** 唤醒词的同音写法（模型生成一次后存下来的） */
  wakeVariants?: { word: string; list: string[] };
  onWakeVariants?: (word: string, list: string[]) => void;
  voiceName?: string;
  voiceRate?: number;
  voicePitch?: number;
  ttsVoice?: "stella" | "tide";
  voiceSensitivity?: "high" | "standard" | "low";
  /** 语音面板最小化（右下角只显示状态圆点；确认/选项卡出现时自动展开） */
  voicePanelMinimized?: boolean;
  /** 实时对话需先叫唤醒词（人多/嘈杂不误触发；每句heard即时生效） */
  realtimeRequireWake?: boolean;
  /** 设置类工具（voice_settings / memory）写 aiPrefs 的回调（= App 的 updateAiPrefs） */
  onPrefsChange?: (patch: Partial<AiPrefs>) => void;
  /** 设置类工具写 uiPrefs 的回调（= App 的 updateUiPrefs） */
  onUiPrefsChange?: (patch: Partial<UiPrefs>) => void;
  /** 自动保存开关的回调（= App 的 updateAutoSave） */
  onAutoSaveChange?: (v: boolean) => void;
  /** 当前自动保存状态（autosave_settings 的 get/回执用） */
  autoSave?: boolean;
  /** feature_toggles：切换功能显示开关（= App 的 toggleFeature） */
  toggleFeature?: (k: string) => void;
  /** 当前功能显示快照（feature_toggles 的 get 用） */
  featuresSnapshot?: Record<string, boolean>;
  /** 设置类工具的当前值快照（get / 回执 old→new 用） */
  aiPrefsSnapshot?: AiPrefs;
  uiPrefsSnapshot?: UiPrefs;
  autoCompact: boolean;
  compactPercent: number;
  summaryMaxChars: number;
  maxToolRounds: number;
  compactKeep: number;
  runTool: (name: string, args: any) => Promise<any>;
  runTask: (taskId: string, params: any) => Promise<any>;
  locateTool: (name: string, args: any) => void;
  getContext: () => AgentContextInfo;
  onUndo: () => void;
  onClose: () => void;
  /** 工作表/工作簿/图表/页面名字（生产包必需；缺省时退回调试钩子） */
  catalog?: AgentCatalog;
  /** 显示工具调用过程（关闭时折叠） */
  showToolCalls?: boolean;
  /** 关闭侧栏后保留对话；关闭时不恢复上次对话、不持久化 */
  keepHistory?: boolean;
  /** 允许读取整表；关闭时在环境说明里写明限制 */
  allowWholeSheet?: boolean;
  /** 联网搜索（DeepSeek 服务端的联网搜索 + 阅读链接）；未传时读本机偏好 */
  webSearch?: boolean;
  /** 输入框上方的「联网」按钮切换时通知 App 保存 */
  onWebSearchChange?: (on: boolean) => void;
  /** AI 伴随浮条投递的动作（send=替用户发一条话 / insert=把引用塞进输入框）；按 seq 去重 */
  companionAction?: CompanionAction | null;
  /** 助手本地 API 的钩子（桌面端 App 传入）：桥靠它发消息、读快照；缺省（纯浏览器 dev）没有 API */
  apiBus?: AgentApiBus;
}

type UIMessage =
  | { id: number; kind: "user"; text: string; /** 助手本地 API 的 messageId（apiBus.send 带入）：流水/持久层里都能对账 */ apiId?: string }
  | { id: number; kind: "assistant"; text: string }
  | { id: number; kind: "tool"; name: string; args: any; result?: string; error?: string; undoable?: boolean }
  | { id: number; kind: "status"; text: string }
  /** 联网搜索过程：搜了哪些关键词、带回了哪些来源。插在对应的那条回复前面 */
  | { id: number; kind: "web"; queries: string[]; sources: WebSource[]; pages: WebSource[]; searches: number; opens: number; citations: number; searching: string | null };

interface PendingConfirm {
  name: string;
  args: any;
  /** 合并等操作在确认卡上补的一句说明（如「将丢弃 2 个非空单元格：B2=120…」）；算不出来就不带（QA 03） */
  note?: string;
}

const READ_ONLY = new Set(["get_context", "describe_sheet", "read_range", "select_range", "screenshot", "list_formulas", "switch_sheet"]);

/** 录音识别单次上限（DeepSeek ASR 接口 120 秒），到点自动停止并识别 */
export const MAX_RECORD_MS = 120_000;

/** 本地快速指令：不调模型、不确认，直接执行高频只读/可逆操作。
 *  re 只认中文说法（语音识别 / 中文输入的整句），不随界面语言变；label 是文案键，显示时再 t() */
const FAST_RULES: { re: RegExp; label: MessageKey; name: string; args: () => any; describe?: (out: any) => string }[] = [
  {
    re: /^(描述统计|数据描述统计|统计一下|做个描述统计|当前表描述统计)$/,
    label: "agent.fast.describeStats",
    name: "data_op",
    args: () => ({ action: "describe" }),
    describe: (o) => tf("agent.fast.describeStatsDone", { sheet: o?.sheet ?? t("agent.fast.describeStats"), n: o?.columns ?? "?" }),
  },
  { re: /^美化(表头|标题)[。！!]?$/, label: "agent.fast.beautifyHeader", name: "format_op", args: () => ({ action: "beautify" }) },
  { re: /^冻结表头$/, label: "agent.fast.freezeHeader", name: "view_op", args: () => ({ action: "freeze", rows: 1 }) },
  { re: /^冻结(首行首列|第一列和第一行)$/, label: "agent.fast.freezeFirstRowCol", name: "view_op", args: () => ({ action: "freeze", rows: 1, cols: 1 }) },
  { re: /^冻结(首列|第一列)$/, label: "agent.fast.freezeFirstCol", name: "view_op", args: () => ({ action: "freeze", cols: 1 }) },
  { re: /^(取消冻结|解除冻结)$/, label: "agent.fast.unfreeze", name: "view_op", args: () => ({ action: "freeze", mode: "none" }) },
];

/** 整句匹配本地快速指令：不做子串匹配，带否定（不要/别/先不）或后文的请求交给模型 */
export function matchFastRule(text: string) {
  const t = String(text ?? "").trim();
  return FAST_RULES.find((r) => r.re.test(t)) || null;
}

/** 名字来源：优先用 App 传入的 catalog（生产包也能用），缺省退回 window.__SHEETPI__ 调试钩子（仅开发版） */
function nameSources(catalog?: AgentCatalog, activeSheet?: string): {
  sheetNames: string[]; docNames: string[]; chartNames: string[]; pageNames: string[]; active: string;
} {
  if (catalog) {
    const sheetNames = (catalog.sheets ?? []).map(String);
    return {
      sheetNames,
      docNames: (catalog.workbooks ?? []).map(String),
      chartNames: (catalog.charts ?? []).map(String),
      pageNames: (catalog.pages ?? []).map(String),
      active: String(activeSheet ?? sheetNames[0] ?? ""),
    };
  }
  const S = (window as any).__SHEETPI__;
  const wb = S?.api?.getActiveWorkbook?.();
  const sheetNames: string[] = (wb?.getSheets?.() ?? []).map((x: any) => String(x.getSheetName?.() ?? ""));
  return {
    sheetNames,
    docNames: (S?.docs?.() ?? []).map((d: any) => String(d.name ?? "")),
    chartNames: (S?.charts?.() ?? []).map((x: any) => String(x.title ?? "")),
    pageNames: (S?.pages?.() ?? []).map((x: any) => String(x.title ?? "")),
    active: String(wb?.getActiveSheet?.()?.getSheetName?.() ?? sheetNames[0] ?? ""),
  };
}

/** 当前活动工作簿的唯一 id（Univer unit id）；拿不到时返回空串 */
function activeDocId(): string {
  try { return String((getAPI() as any).getActiveWorkbook?.()?.getId?.() ?? ""); } catch { return ""; }
}

/** 等引擎就绪给出活动工作簿 id（恢复会话要按它归位）；超时拿不到返回空串，调用方走旧行为 */
async function waitForDocId(timeoutMs: number): Promise<string> {
  const first = activeDocId();
  if (first) return first;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    const id = activeDocId();
    if (id) return id;
  }
  return "";
}

/** ask_user 选项解析：数组直接取；字符串按 /、换行、; 拆分；其余给空数组 */
function parseAskOptions(raw: any): string[] {
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  if (typeof raw === "string") return raw.split(/[/\n;]/).map((s) => s.trim()).filter(Boolean);
  return [];
}

/** 这些任务用 name/names 指“已有工作表”，执行层走 resolveSheet 模糊命中（模型说 temp 实际命中 template） */
const NAME_SHEET_TASKS = new Set(["delete-sheet", "sheet-copy", "sheet-move", "switch-sheet", "delete-sheets"]);

/** 确认卡显示用：把 name/names 解析成真实表名，和执行层的 resolveSheet 结果保持一致 */
function resolvedDisplayArgs(args: any): any {
  try {
    if (!args || typeof args !== "object") return args;
    const p = args.params;
    if (!p || typeof p !== "object") return args;
    if (!NAME_SHEET_TASKS.has(String(args.task ?? ""))) return args;
    const resolve = (v: string) => { const hit = resolveSheet(getMeta(), v); return hit.value ? hit.value.name : v; };
    if (typeof p.name === "string" && p.name.trim()) {
      const r = resolve(p.name.trim());
      if (r !== p.name) return { ...args, params: { ...p, name: r } };
    }
    if (Array.isArray(p.names)) {
      const resolved = p.names.map((n: any) => resolve(String(n ?? "").trim()));
      if (resolved.some((r: string, i: number) => r !== String(p.names[i] ?? "").trim())) {
        return { ...args, params: { ...p, names: resolved } };
      }
    }
    return args;
  } catch { return args; }
}

/** 解析引用：/技能名、@工作表或工作簿、#表!区域 或 #区域（当前表） */
export function parseRefs(text: string, catalog?: AgentCatalog, activeSheet?: string): string[] {
  const refs: string[] = [];
  const skills = loadSkills();
  const { sheetNames, docNames, chartNames: chartTitles, pageNames: pageTitles, active } = nameSources(catalog, activeSheet);
  text.replace(/(^|[\s，。])\/([^\s/，。]+)/g, (m, _pre, name) => {
    const sk = skillByName(skills, name);
    if (sk) refs.push(`[引用技能] ${sk.name}${sk.enabled ? "" : "（未启用，仅参考内容）"}`);
    return m;
  });
  text.replace(/#([^\s#，。]+)/g, (m, raw) => {
    const bang = raw.match(/^([^!]+)!(.+)$/);
    if (bang) { refs.push(`[引用区域] ${bang[1]}!${bang[2]}（只引用位置，不要读整块原始数据）`); return m; }
    if (/^[A-Za-z]+\d+(?::[A-Za-z]+\d+)?$/.test(raw) && active) {
      refs.push(`[引用区域] ${active}!${raw}（只引用位置，不要读整块原始数据）`);
      return m;
    }
    if (sheetNames.includes(raw)) { refs.push(`[引用整表] ${raw}`); return m; }
    return m;
  });
  text.replace(/@([^\s@，。]+)/g, (m, name) => {
    if (sheetNames.includes(name)) { refs.push(`[引用工作表] ${name}`); return m; }
    const hit = docNames.find((d) => d === name || d.replace(/\.(xlsx|xls|csv)$/i, "") === name);
    if (hit) { refs.push(`[引用工作簿] ${hit}`); return m; }
    if (chartTitles.includes(name)) { refs.push(`[引用图表] ${name}`); return m; }
    if (pageTitles.includes(name)) { refs.push(`[引用页面] ${name}`); return m; }
    return m;
  });
  return refs;
}

/** 清洗历史：移除没有完整 tool 结果的 assistant(tool_calls) 与孤立 tool 消息，避免 API 400 */
function sanitizeToolHistory(msgs: AgentChatMessage[]): AgentChatMessage[] {
  const out: AgentChatMessage[] = [];
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === "assistant" && Array.isArray((m as any).tool_calls) && (m as any).tool_calls.length) {
      const ids: string[] = (m as any).tool_calls.map((c: any) => String(c?.id ?? ""));
      let j = i + 1;
      const got = new Set<string>();
      while (j < msgs.length && msgs[j].role === "tool") {
        const id = String((msgs[j] as any).tool_call_id ?? "");
        if (id) got.add(id);
        j++;
      }
      if (ids.length && ids.every((id) => got.has(id))) {
        out.push(m);
        for (let k = i + 1; k < j; k++) out.push(msgs[k]);
      }
      i = j - 1;
      continue;
    }
    if (m.role === "tool") continue; // 孤立 tool
    out.push(m);
  }
  return out;
}

function stripImages(msgs: AgentChatMessage[]): AgentChatMessage[] {
  return msgs.map((m) => (Array.isArray(m.content)
    ? { ...m, content: m.content.map((p: any) => (p?.type === "image_url" ? { type: "text", text: "[截图]" } : p)) }
    : m));
}

/** 按句先播的队列：一条正在输出的回复里要念的句子。seq 是正在念那一句的编号，念完靠它找回自己的队列 */
interface SpeakPlan {
  seq: number;
  sentences: string[];
  /** 这条回复已经排了几句、几个字（上限和整段念一样） */
  count: number;
  chars: number;
  speaking: boolean;
  /** 这条回复的播报被打断了（用户插话 / 别的播报取代了它）：后面再写出来的句子不念 */
  dead: boolean;
}

/** 一条回复在输出过程中的朗读进度 */
interface StreamSpeech {
  /** 已经检查到第几个字 */
  cursor: number;
  plan: SpeakPlan | null;
}

/** 实时对话里，停播之后这么短时间内收到的“语音段”多半是扬声器漏进来的 */
const ECHO_TAIL_MS = 900;
/** 播报看门狗：一句最多念这么久（按字数放宽；朗读大约每秒 3–4 个字），过了还没结束就当念完了 */
const SPEAK_WATCHDOG_MIN_MS = 15000;
const SPEAK_WATCHDOG_MS_PER_CHAR = 600;
/** Ask1（2026-12-24）：同一条消息里念过 ≥N 种任务后，本条消息内停止语音进度播报（气泡继续、每步 beep("step")），danger 类不受此限 */
const VOICE_ANNOUNCE_MAX_KINDS = 3;

export function AgentSidebar(props: Props) {
  const { apiKey, provider, model, mode, onMode, voiceMode, onSwitchMode, onStatus, wakeWord, wakeVariants, onWakeVariants, voiceName, voiceRate, voicePitch, ttsVoice, voiceSensitivity, voicePanelMinimized, realtimeRequireWake, onPrefsChange, onUiPrefsChange, onAutoSaveChange, aiPrefsSnapshot, uiPrefsSnapshot, autoCompact, compactPercent, summaryMaxChars, maxToolRounds, compactKeep, runTool, runTask, locateTool, getContext, onUndo, onClose, prefsSummary, customInstructions, connected, onOpenSettings, onSkillsChanged, catalog, apiBus, agentWidth, onAgentWidthResize, autoSave, toggleFeature, featuresSnapshot } = props;
  // 语音（识别/合成）、余额、服务端联网是 DeepSeek 服务端能力：本地提供方一律不可用
  const isDeepSeek = provider.kind === "deepseek";
  // 组件里的 t：这个文件里很多局部变量也叫 t（定时器、归一化后的文本），取个别名免得互相遮蔽
  const { t: tr, tf, lang } = useT();
  // 设置项优先用 App 传入的 prop；未传时读本机偏好（效果与设置页一致）
  const storedPrefs = useMemo(() => { try { return loadAiPrefs(); } catch { return null; } }, []);
  const showToolCalls = props.showToolCalls ?? storedPrefs?.showToolCalls ?? true;
  const keepHistory = props.keepHistory ?? storedPrefs?.keepHistory ?? true;
  const allowWholeSheet = props.allowWholeSheet ?? storedPrefs?.allowWholeSheet ?? false;
  // 联网开关：以 App 传来的偏好为准（App 保存后马上重渲染，按钮即时更新），这样设置页里的改动也会同步过来。
  // App 没接保存回调时才退回本组件的状态。只有 deepseek-flash 支持这两个服务端工具；本地提供方没有服务端工具，强制关闭
  const [webLocal, setWebLocal] = useState<boolean>(false);
  const webSearch = props.onWebSearchChange ? !!props.webSearch : (webLocal || !!props.webSearch || !!storedPrefs?.webSearch);
  // 联网可用性（Ask 2026-12-24）：server=DeepSeek 服务端工具（仅 deepseek-flash）；client=应用内置搜索（本地 provider / 其他模型）；off=都不开
  const webMode = webSearchMode(webSearch, provider.kind, model);
  const webOn = webMode === "server";
  const clientSearch = webMode === "client";
  const toggleWeb = () => {
    const next = !webSearch;
    if (props.onWebSearchChange) props.onWebSearchChange(next);
    else setWebLocal(next);
  };
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [pendingAsk, setPendingAsk] = useState<{ question: string; options: string[] } | null>(null);
  const [askText, setAskText] = useState("");
  const [refChips, setRefChips] = useState<string[]>([]);
  const [suggest, setSuggest] = useState<{ kind: "@" | "#" | "/"; start: number; query: string; items: { label: string; insert: string }[]; index: number } | null>(null);
  const [pendingImages, setPendingImages] = useState<string[]>([]);
  const [pendingFiles, setPendingFiles] = useState<{ name: string; size: number; type: string; text?: string; dataUrl?: string }[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // 主人反馈（2026-12-20）：助手宽度拖拽——hook 必须在 voiceMode 早退之前声明（否则 hook 数量随模式变化，React 崩树）
  const dragBaseRef = useRef(0);
  const [capturing, setCapturing] = useState(false);
  const [captureRect, setCaptureRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const captureStartRef = useRef<{ x: number; y: number } | null>(null);
  const [ctx, setCtx] = useState<AgentContextInfo | null>(null);
  const [convId, setConvId] = useState("");
  const [conversations, setConversations] = useState<StoredConversation[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Y2：会话真实按文档 id 归属——convDocRef 是「当前会话属于哪个工作簿」。
  // 活动文档变了就切到该文档名下的会话（没有就新开一本），保存时盖的也是这个章，
  // 不再是「存盘那一刻的活动文档」（那是 600ms 防抖后的文档，归属会随机漂移）。
  const convDocRef = useRef("");
  // 会话切换进行中（读 IndexedDB / 换 messages 引用）：桥的 settled 要看到它，别在这窗口里发消息
  const [convSwitching, setConvSwitching] = useState(false);
  const switchingRef = useRef(false);
  // 600ms tick 闭包要用到的实时值：走 ref 镜像（与 sendRef 同一套模式），不吃 state 旧闭包
  const convIdRef = useRef(convId);
  const messagesRef = useRef<UIMessage[]>([]);
  const historyReadyRef = useRef(false);
  const [compactInfo, setCompactInfo] = useState<{ summaryChars: number; kept: number } | null>(null);
  const [usageToday, setUsageToday] = useState<UsageRow>(() => getTodayUsage());
  const [balance, setBalance] = useState<BalanceCache | null>(() => loadBalanceCache());
  const [balanceBusy, setBalanceBusy] = useState(false);

  // 余额：启动时若缓存超过 30 分钟立即刷新；之后每 30 分钟自动刷新（余额是 DeepSeek 账号能力，本地提供方不查）
  useEffect(() => {
    const key = apiKey.trim();
    if (!isDeepSeek || !key) return;
    const cached = loadBalanceCache();
    if (!cached || Date.now() - cached.updatedAt > 30 * 60 * 1000) void refreshBalance();
    const t = window.setInterval(() => { void refreshBalance(); }, 30 * 60 * 1000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, isDeepSeek]);
  const historyRef = useRef<AgentChatMessage[]>([]);
  const imageRef = useRef<string[]>([]);
  const createdRef = useRef(Date.now());
  const abortRef = useRef<AbortController | null>(null);
  const confirmRef = useRef<((ok: boolean) => void) | null>(null);
  /** 确认卡诞生时所在工作簿（round 9：跨簿残留治理——切走后这张卡就作废） */
  const confirmDocIdRef = useRef<string>("");
  /** 确认卡是否因「切换工作簿」被自动作废（round 10 nit 4：取消原因如实区分，不再一律「用户取消」） */
  const confirmDiscardSwitchRef = useRef(false);
  /** 确认卡看门狗的超时原因（round 13：工具回执如实区分「没弹出来」和「用户没响应」，不再一律「用户取消」） */
  const confirmTimeoutRef = useRef<string | null>(null);
  /** 确认卡看门狗取消函数（answer/卸载时取消，避免误触发） */
  const confirmWatchdogCancelRef = useRef<(() => void) | null>(null);
  // 选项卡（ask_user）挂着时的选项列表：handleHeard 要在 busy 期间也能看到它，state 闭包会旧
  const askOptionsRef = useRef<string[] | null>(null);
  const askRef = useRef<((v: any) => void) | null>(null);
  const lastTaskRef = useRef<{ task: string; sheet?: string; range?: string } | null>(null);
  const seqRef = useRef(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const nextId = () => seqRef.current++;

  // 语音识别不再用浏览器自带的接口（Chrome 里它背后是厂商的云端服务，桌面 WebView 里没有）：
  // 唤醒监听、自动对话、麦克风按钮都走页面内的监听 + DeepSeek 识别，只需要麦克风可用
  const voiceSupported = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
  const [listening, setListening] = useState(false);
  const [voiceText, setVoiceText] = useState("");
  /** 当前的页面内监听器；唤醒监听 / 自动对话 / 实时对话 / 麦克风按钮互斥，同一时刻只有一个 */
  const listenerRef = useRef<VoiceListener | null>(null);
  const listenModeRef = useRef<null | "auto" | "wake" | "mic" | "realtime">(null);
  /** 刚听到的一段还在识别或处理：这期间暂停监听 */
  const hearingBusyRef = useRef(false);
  /** 监听器的回调是在它启动那一轮渲染里创建的；处理识别文字必须用最新一轮渲染的处理函数，
   *  否则看不到之后才弹出来的确认卡，语音说“确定 / 取消”会被当成普通消息丢掉 */
  const handleHeardRef = useRef<(mode: "auto" | "wake" | "mic" | "realtime", text: string) => void>(() => {});
  /** 最新一轮渲染的 send。等了一段时间之后（比如等 AI 收尾）再发消息必须用它：
   *  旧闭包里的 busy 还是旧值，会在 send() 开头的忙碌检查处被静默挡掉 */
  const sendRef = useRef<(text?: string, images?: string[], viaVoice?: boolean, apiTag?: string) => Promise<void>>(async () => {});
  const micTimerRef = useRef<number | null>(null);
  const lastSpokenRef = useRef("");
  const [wakeMode, setWakeMode] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [autoDialog, setAutoDialog] = useState(false);
  const autoRef = useRef(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const beepCtxRef = useRef<AudioContext | null>(null);
  const voiceBaselineRef = useRef(0);
  const voiceBaselineReadyRef = useRef(false);
  const [historyReady, setHistoryReady] = useState(false);

  const [recording, setRecording] = useState(false);
  const [recBusy, setRecBusy] = useState(false);
  const [realtimeOn, setRealtimeOn] = useState(false);
  const [micInfo, setMicInfo] = useState("");
  /** 语音面板里的非错误提示（“我理解为…”这类），几秒后自动消失 */
  const [voiceNote, setVoiceNote] = useState("");
  // 语音面板最小化（Ask3，2026-12-24）：pref 关掉时永远全面板；开着时确认/选项卡自动展开（自动回合），
  // 手动展开钉住到手动收起或下一个自动回合，回合中手动收起则本回合保持收起
  const [manualPanelOpen, setManualPanelOpen] = useState(false);
  // 设置类工具（R1/⑥）：set 过的值在本回合 get 时立即读回——不依赖下一渲染的 props 快照
  const lastSetRef = useRef<{ voice?: Record<string, any>; appearance?: Record<string, any>; reply?: Record<string, any>; companion?: Record<string, any>; conversation?: Record<string, any>; autosave?: Record<string, any> }>({});
  const [episodeDismissed, setEpisodeDismissed] = useState(false);
  const episodeActive = !!(pending || pendingAsk);
  const prevEpisodeRef = useRef(false);
  useEffect(() => {
    if (episodeActive && !prevEpisodeRef.current) setManualPanelOpen(false);   // 新的自动回合：清掉手动展开
    if (!episodeActive && prevEpisodeRef.current) setEpisodeDismissed(false);  // 回合结束：清掉本回合收起
    prevEpisodeRef.current = episodeActive;
  }, [episodeActive]);
  /** 面板开合（Ask3）：orb 点击与语音口令共用。hide 在自动回合里=本回合保持收起（回合结束自动恢复自动行为） */
  function applyVoiceUiCommand(cmd: "hide" | "show") {
    if (cmd === "show") { setManualPanelOpen(true); setEpisodeDismissed(false); return; }
    if (episodeActive) setEpisodeDismissed(true);
    else setManualPanelOpen(false);
  }
  // Ask2（2026-12-24）：本地提供方下语音不可用——localUnsupported/引导置顶并放宽到 4 条，面板里给「去设置」按钮
  const tipList = [
    error,
    voiceNote,
    !isDeepSeek ? tr("voiceErrors.localUnsupported") : "",
    !isDeepSeek ? tr("voiceErrors.localVoiceHint") : "",
    !connected ? tr("agent.notConnectedShort") : "",
    mode === "ask" ? tr("agent.askModeTip") : "",
    micInfo,
    wakeMode ? tf("voice.tipSayWake", { word: wakeWord || "呱呱" }) : "",
  ].filter(Boolean);
  const voiceTips = Array.from(new Set(tipList)).slice(0, !isDeepSeek ? 4 : 3);
  /** 用户开口打断了当前这条播报：他这句话由监听器接着收，收完送去识别 */
  const bargeFiredRef = useRef(false);
  /** 上一次播报是什么时候停的：刚停播的一小段里收到的“语音段”多半是扬声器漏进来的 */
  const speakStoppedAtRef = useRef(0);
  /** 按句先播的队列（实时对话）；整段念、或者被打断之后为空 */
  const speakPlanRef = useRef<SpeakPlan | null>(null);
  /** 这一句播报的看门狗：系统语音在某些环境里既不报开始也不报结束（没有可用音色时就是这样），
   *  不兜底的话“说话中”会一直挂着，监听再也不恢复 */
  const speakWatchdogRef = useRef<number | null>(null);
  const recMediaRef = useRef<{ stream: MediaStream; ctx: AudioContext; proc: ScriptProcessorNode; chunks: Float32Array[] } | null>(null);
  /** 录音启动的批次号：等麦克风授权期间被停掉时作废（stopRecordingSilently 会加一） */
  const recStartSeqRef = useRef(0);
  const recTimerRef = useRef<number | null>(null);
  const recPeakRef = useRef(0);
  const busyRef = useRef(false);
  const speakingRef = useRef(false);

  /* AI 伴随浮条投递：send=替用户发一条带引用的话（走现有流程）；insert=把引用塞进输入框不发消息。按 seq 去重 */
  const lastCompanionSeqRef = useRef(0);
  useEffect(() => {
    const a = props.companionAction;
    if (!a || a.seq === lastCompanionSeqRef.current) return;
    lastCompanionSeqRef.current = a.seq;
    if (a.type === "send") {
      if (busyRef.current || speakingRef.current) {
        setError(tr("agent.error.companionBusy"));
        return;
      }
      void send(a.text, a.images);
    } else if (a.type === "insert") {
      const next = a.text ? (input ? input + " " : "") + a.text : input;
      if (a.text) setInput(next);
      if (a.images?.length) setPendingImages((prev) => [...prev, ...a.images!]);
      try { setRefChips(parseRefs(next, catalog, ctx?.sheetName)); } catch { setRefChips([]); }
      inputRef.current?.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.companionAction]);

  function beep(kind: "done" | "ask" | "step") {
    try {
      const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!Ctx) return;
      // 复用同一个 AudioContext：每次新建不关闭会让可用的上下文耗尽，影响录音
      const existing = beepCtxRef.current;
      const ctx: AudioContext = existing && existing.state !== "closed" ? existing : new Ctx();
      beepCtxRef.current = ctx;
      if (ctx.state === "suspended") void ctx.resume?.();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      o.type = "sine";
      o.frequency.value = kind === "ask" ? 880 : kind === "step" ? 520 : 660;
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.18);
      o.start();
      o.stop(ctx.currentTime + 0.2);
    } catch { /* ignore */ }
  }

  /** 播报结束后稍等一下再恢复监听（给音频设备一点释放时间） */
  function resumeAuto() {
    window.setTimeout(() => syncListenerPause(), 350);
  }

  /** 唤醒词的同音写法；和当前唤醒词对不上的缓存不用 */
  const wakeVariantsRefWord = wakeVariants && wakeVariants.word === (wakeWord ?? "").trim() ? wakeVariants : null;
  const wakeVariantsRef = useRef<string[]>([]);
  wakeVariantsRef.current = wakeVariantsRefWord?.list ?? [];
  const wakeVariantsBusyRef = useRef("");

  /** AI 是否正在等用户回答（确认卡 / 选项卡挂着）。只保存在这一处，谁都从这里读，
   *  免得播报结束后的“恢复监听”拿不到最新的值 */
  const waitingRef = useRef(false);

  /** 监听器该不该暂停，避免听到自己。有了这一处，不再需要反复新建 / 重启识别实例。
   *  AI 在等用户回答时虽然也算“忙”，但必须听着——用户就是要在这种时候用语音说“确定 / 取消”或选项。
   *  麦克风按钮是用户主动按下的：只在它自己那一句还在识别时暂停。 */
  function syncListenerPause() {
    const l = listenerRef.current;
    if (!l) return;
    if (listenModeRef.current === "mic") { l.setPaused(hearingBusyRef.current); return; }
    if (listenModeRef.current === "realtime") {
      // 实时对话：只在识别进行中暂停（同一段时间不能收两句话）。播报期间不闭麦，改为布防打断检测；
      // AI 写回复、跑工具期间也听着——用户这时插话，识别出来再让它停下（见 handleHeard）
      l.setPaused(hearingBusyRef.current);
      l.setBargeGuard(speakingRef.current);
      return;
    }
    l.setPaused(hearingBusyRef.current || speakingRef.current || (busyRef.current && !waitingRef.current));
  }

  useEffect(() => { busyRef.current = busy; }, [busy]);
  useEffect(() => {
    waitingRef.current = !!(pending || pendingAsk);
    syncListenerPause();
  }, [busy, speaking, pending, pendingAsk]);

  // 确认卡跨簿残留治理（round 9 / re-pass #3b）：挂起确认卡期间用户切走工作簿 → 卡已不属于当前簿，
  // 自动作废（等同取消），运行中的工具循环按「切换工作簿中止」收尾、busy 归零——下一次发送不再被
  // 吃掉。与 lastSetRef 每条消息重置同一「状态随上下文失效」的思路。轮询只在挂起期间跑，空闲零开销。
  useEffect(() => {
    if (!pending) return;
    const born = confirmDocIdRef.current;
    if (!born) return;
    const timer = window.setInterval(() => {
      const now = activeDocId();
      if (now && now !== born) {
        confirmDiscardSwitchRef.current = true;   // round 10 nit 4：工具回执的取消原因按真实原因给
        add({ id: nextId(), kind: "status", text: tr("sb.confirmDiscardedWorkbookSwitched") });
        answer(false);
      }
    }, 400);
    return () => window.clearInterval(timer);
  }, [pending]);

  const speakSeqRef = useRef(0);

  /** 停掉当前播报：正在放的和队列里排着的都不要了，还在路上的合成请求回来时也会作废 */
  function stopSpeaking() {
    clearSpeakWatchdog();
    speakSeqRef.current += 1;
    if (speakPlanRef.current) speakPlanRef.current.dead = true;
    speakPlanRef.current = null;
    try { audioRef.current?.pause?.(); } catch { /* ignore */ }
    audioRef.current = null;
    try { window.speechSynthesis?.cancel?.(); } catch { /* ignore */ }
    setSpeaking(false);
    speakingRef.current = false;
    speakStoppedAtRef.current = Date.now();
  }

  function fallbackSpeak(text: string, seq: number) {
    try {
      const synth = window.speechSynthesis;
      if (!synth) { if (seq === speakSeqRef.current) { speakPlanRef.current = null; finishSpeaking(); } return; }
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text.slice(0, 200));
      u.lang = getLang();          // 播报语言跟界面语言：中文 zh-CN、英文 en-US
      u.rate = voiceRate ?? 1;
      u.pitch = voicePitch ?? 1;
      // 只用系统本地的声音：浏览器给的声音列表里有一部分要联网（桌面 WebView 里也没有），
      // 语音不能再依赖任何第三方服务。本地声音一个都没有时才退回完整列表
      const all = synth.getVoices?.() ?? [];
      const local = all.filter((v) => (v as SpeechSynthesisVoice).localService !== false);
      const voices = local.length ? local : all;
      const preferred = voiceName ? voices.find((v) => v.name === voiceName) : null;
      const zh = preferred ?? voices.find((v) => /zh/i.test(v.lang));
      if (zh) u.voice = zh;
      u.onend = () => {
        if (seq !== speakSeqRef.current) return;
        if (!speakNextSentence(seq)) finishSpeaking();
      };
      u.onerror = () => {
        if (seq !== speakSeqRef.current) return;
        speakPlanRef.current = null;
        finishSpeaking();
      };
      synth.speak(u);
    } catch {
      if (seq === speakSeqRef.current) { speakPlanRef.current = null; finishSpeaking(); }
    }
  }

  /** 播报结束：这条回复念完了 */
  function finishSpeaking() {
    clearSpeakWatchdog();
    setSpeaking(false);
    speakingRef.current = false;
    resumeAuto();
  }

  function clearSpeakWatchdog() {
    if (speakWatchdogRef.current !== null) { window.clearTimeout(speakWatchdogRef.current); speakWatchdogRef.current = null; }
  }

  /** 一句念完：队列里还有句子就接着念（同一条回复），返回 true；没有了返回 false */
  function speakNextSentence(seq: number): boolean {
    const plan = speakPlanRef.current;
    if (!plan || plan.seq !== seq) return false;
    const next = plan.sentences.shift();
    if (next === undefined) { speakPlanRef.current = null; return false; }
    void speakSentence(next, plan);
    return true;
  }

  /** 念一句。plan 是这句所属的那条回复（按句先播时才有）：念完从它的队列里取下一句 */
  async function speakSentence(text: string, plan: SpeakPlan | null) {
    const seq = ++speakSeqRef.current;
    if (plan) plan.seq = seq;
    clearSpeakWatchdog();
    // 念完、念错了都会走 finishSpeaking；万一两者都不来（见 speakWatchdogRef），到点按“念完了”处理
    speakWatchdogRef.current = window.setTimeout(() => {
      if (seq !== speakSeqRef.current) return;
      try { audioRef.current?.pause?.(); } catch { /* ignore */ }
      audioRef.current = null;
      try { window.speechSynthesis?.cancel?.(); } catch { /* ignore */ }
      speakPlanRef.current = null;
      finishSpeaking();
    }, Math.max(SPEAK_WATCHDOG_MIN_MS, text.length * SPEAK_WATCHDOG_MS_PER_CHAR));
    // 播报期间：自动对话暂停监听；实时对话不闭麦，改为布防打断检测（speaking 变化后 syncListenerPause 也会再确认一次）
    speakingRef.current = true;
    setSpeaking(true);
    syncListenerPause();
    // DeepSeek TTS 只在 DeepSeek 提供方可用；本地提供方回退系统语音
    if (isDeepSeek && apiKey.trim()) {
      try {
        const blob = await deepseekTTS({ apiKey: apiKey.trim(), text, voice: ttsVoice ?? "stella" });
        if (seq !== speakSeqRef.current) return; // 已被更新的播报取代
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => {
          URL.revokeObjectURL(url);
          if (seq !== speakSeqRef.current) return;
          if (!speakNextSentence(seq)) finishSpeaking();
        };
        audio.onerror = () => {
          URL.revokeObjectURL(url);
          if (seq !== speakSeqRef.current) return;
          fallbackSpeak(text, seq);
        };
        await audio.play();
        return;
      } catch { /* fallback */ }
    }
    if (seq !== speakSeqRef.current) return;
    fallbackSpeak(text, seq);
  }

  /** 整段念一条已经写完的回复：只念前两句、最多 120 字 */
  async function speak(text: string) {
    stopSpeaking();
    const summary = spokenSummary(text);
    if (!summary) return;
    await speakSentence(summary, null);
  }

  /** 进度播报（“正在汇总。”）：不等它念完、不占 speaking 状态；念的时候麦克风照常听着 */
  function speakProgress(text: string) {
    try {
      if (!voiceMode || speakingRef.current) return;   // 正在念别的就不抢
      const synth = window.speechSynthesis;
      if (!synth) return;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = getLang(); u.rate = (voiceRate ?? 1) * 1.05;
      const voices = synth.getVoices();
      // 按界面语言挑本地声音：中文 /zh|中文|Chinese/，英文 /^en|English/
      const want = getLang() === "en-US" ? /^en|English/i : /zh|中文|Chinese/i;
      const hit = voices.find((v) => want.test(v.lang + v.name) && (v as SpeechSynthesisVoice).localService !== false);
      if (hit) u.voice = hit;
      synth.speak(u);
    } catch { /* ignore */ }
  }

  /** 实时对话按句先播：一句进队列。这条回复还没开始念就立刻念；正在念的，等它念完（speakNextSentence 会来取） */
  function queueSpeech(plan: SpeakPlan, text: string) {
    plan.count += 1;
    plan.chars += text.length;
    if (plan === speakPlanRef.current && plan.speaking) { plan.sentences.push(text); return; }
    stopSpeaking();
    bargeFiredRef.current = false; // 上一条播报的打断标记不带到这一条
    speakPlanRef.current = plan;
    plan.speaking = true;
    beep("done");
    void speakSentence(text, plan);
  }

  /** 实时对话：模型还在写，第一句一出来就先念。一条消息最多念两句、120 字（和整段念一样），超出的只留在屏幕上 */
  function speakWhileStreaming(speech: StreamSpeech, text: string) {
    if (speech.plan?.dead) return;
    for (;;) {
      const s = nextSpokenSentence(text, speech.cursor);
      if (!s) return;
      speech.cursor = s.end;
      const plan = speech.plan ?? (speech.plan = { seq: 0, sentences: [], count: 0, chars: 0, speaking: false, dead: false });
      if (plan.count >= SPEAK_MAX_SENTENCES || plan.chars + s.text.length > SPEAK_MAX_CHARS) { speech.cursor = text.length; return; }
      queueSpeech(plan, s.text);
    }
  }

  /** 实时对话：这条回复写完了，把没赶上句末标点的尾巴也念了 */
  function finishStreamSpeech(speech: StreamSpeech, text: string) {
    if (listenModeRef.current !== "realtime" || speech.plan?.dead) return;
    const tail = cleanForSpeech(text.slice(speech.cursor));
    if (!tail) return;
    const plan = speech.plan ?? (speech.plan = { seq: 0, sentences: [], count: 0, chars: 0, speaking: false, dead: false });
    if (plan.count >= SPEAK_MAX_SENTENCES || plan.chars + tail.length > SPEAK_MAX_CHARS) return;
    queueSpeech(plan, tail);
  }

  // 进入语音模式：播报“我在”
  useEffect(() => {
    if (!voiceMode) return;
    const t = window.setTimeout(() => { beep("done"); void speak(tr("voice.greeting")); }, 600);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceMode]);

  /** 停掉当前的页面内监听器并释放麦克风 */
  function stopListener() {
    if (micTimerRef.current) { window.clearTimeout(micTimerRef.current); micTimerRef.current = null; }
    // 被停掉的是实时对话时，按钮也要灭（比如从「实时」直接切到「自动」：那一路的启动会走到这里）
    if (listenModeRef.current === "realtime") setRealtimeOn(false);
    listenModeRef.current = null;
    hearingBusyRef.current = false;
    const l = listenerRef.current;
    listenerRef.current = null;
    l?.stop();
  }

  /**
   * 启动页面内的语音监听（取代浏览器自带的识别接口）：每听到一段就去 DeepSeek 识别。
   * mode：auto=自动对话（持续听）、realtime=实时对话（持续听，播报期间可以插话）、wake=唤醒监听（持续听）、mic=麦克风按钮（只听一句）
   * 成功返回这个监听器；失败、或等麦克风授权的那段时间里被停掉 / 被别的模式取代，返回 null。
   */
  async function startListening(mode: "auto" | "wake" | "mic" | "realtime"): Promise<VoiceListener | null> {
    if (!voiceSupported) { setError(tr("voiceErrors.micUnsupportedShort")); return null; }
    // 语音识别（ASR）走 DeepSeek：本地提供方不提供
    if (!isDeepSeek) { setError(tr("voiceErrors.localUnsupported")); return null; }
    if (!apiKey.trim()) { setError(tr("voiceErrors.needApiKey")); return null; }
    stopListener();
    const listener = new VoiceListener(voiceSensitivity ?? "standard", {
      onSegment: (wav) => { void hearSegment(listener, mode, wav) },
      // 只有实时对话会在播报期间布防：用户一开口就停播，他这句话由监听器接着收
      onSpeechStart: () => {
        if (listenerRef.current !== listener || mode !== "realtime") return;
        bargeFiredRef.current = true;
        stopSpeaking();
      },
    });
    // 先登记再等授权：等待期间关面板 / 切模式时，stopListener 才找得到它
    listenerRef.current = listener;
    listenModeRef.current = mode;
    try {
      await listener.start();
    } catch (e: any) {
      // 被停掉的那个（listenerRef 已经不是它）不提示；用户自己的操作不算错误
      if (listenerRef.current === listener) { stopListener(); setError(mediaErrorText(e)); }
      return null;
    }
    syncListenerPause();
    return listener;
  }

  /** 一段语音结束 → 送去 DeepSeek 识别 → 交给对应入口的处理；这段时间暂停监听 */
  async function hearSegment(listener: VoiceListener, mode: "auto" | "wake" | "mic" | "realtime", wav: Blob) {
    if (listenerRef.current !== listener) return; // 已经被停掉，或者换成了别的模式
    if (mode === "realtime") {
      const barged = bargeFiredRef.current;
      bargeFiredRef.current = false;
      // 没打断过、却在播报期间或刚停播时收到的“语音段”：多半是扬声器漏进来的，不送去识别
      if (!barged && (speakingRef.current || Date.now() - speakStoppedAtRef.current < ECHO_TAIL_MS)) return;
    }
    hearingBusyRef.current = true;
    syncListenerPause();
    if (micTimerRef.current) { window.clearTimeout(micTimerRef.current); micTimerRef.current = null; }
    try {
      const text = (await deepseekASR({ apiKey: apiKey.trim(), blob: wav })).trim();
      if (listenerRef.current !== listener) return;
      if (text) void handleHeardRef.current(mode, text);
      else if (mode === "mic") { setError(tr("voiceErrors.noSpeech")); armMicTimer(); }
    } catch (e: any) {
      if (listenerRef.current !== listener) return;
      setError(tf("voiceErrors.recognizeFailed", { msg: e?.message ?? String(e) }));
      if (mode === "mic") armMicTimer();
    } finally {
      // 只有自己还是当前监听器时才动这两个状态：被取代的那个回来时，不能把新监听器的“识别中”清掉
      if (listenerRef.current === listener) { hearingBusyRef.current = false; syncListenerPause(); }
    }
  }

  /** 麦克风按钮只听一句：这么久还没听到话就自动放弃（识别结果为空 / 失败后重新计时） */
  function armMicTimer() {
    if (micTimerRef.current) window.clearTimeout(micTimerRef.current);
    micTimerRef.current = window.setTimeout(() => {
      micTimerRef.current = null;
      if (listenModeRef.current !== "mic") return;
      stopListener();
      setListening(false);
      setMicInfo(tr("voiceErrors.nothingHeard"));
    }, MIC_ONE_SHOT_TIMEOUT_MS);
  }

  /** 各入口拿到识别文字后的处理（与原来用浏览器识别时一致）。每一轮渲染都把它记到 handleHeardRef */
  /** 语音近音纠正：只纠正有把握的（唯一命中），返回纠正后的文本；有改动时把说明留给 send 用 */
  const heardFixRef = useRef<string | null>(null);
  /** 最近一次发出的指令（去重用） */
  const lastSendRef = useRef<{ key: string; at: number } | null>(null);
  /** 本轮对话里已经跑过的工具数（进度播报用） */
  const toolCountRef = useRef(0);
  /** Ask1（2026-12-24）：进度播报去重——本条消息内已念过语音的任务种类；每条消息随 toolCountRef 一起清零 */
  const announcedKindsRef = useRef<Set<string>>(new Set());
  function correctHeard(text: string): string {
    heardFixRef.current = null;
    try {
      const ctx = getContext();
      const names = [...(ctx.fields ?? []), ...(ctx.sheetNames ?? [])].filter((n) => n && n.length >= 2);
      if (!names.length) return text;
      const r = correctByPinyin(text, names);
      if (r.fixes.length) {
        heardFixRef.current = r.fixes.map((f) => tf("voice.heardAs", { from: f.from, to: f.to })).join(tr("common.listSep"));
        // 日志里的 action 名是标识符（不随界面语言变，便于按名字检索）
        logEvent?.({ type: "ai.voiceFix", actor: "user", action: "近音纠正", detail: r.fixes.map((f) => `${f.from}→${f.to}`).join(" ") });
      }
      return r.text;
    } catch { return text; }
  }

  async function handleHeard(mode: "auto" | "wake" | "mic" | "realtime", text: string) {
    // 语音面板口令（Ask3）：命中直接本地开合面板，不进模型上下文
    const uiCmd = matchVoiceUiCommand(text);
    if (uiCmd) { applyVoiceUiCommand(uiCmd); return; }
    // 近音纠正（2026-12-03 V2）：语音识别把字段名写成同音字（“账龄段”→“藏林段 / 降临段”）。
    // 用当前表的字段名 + 表名当词典按拼音纠正；改了就记一笔，发出去时附一句“我理解为 X”，回复里也会念出来
    text = correctHeard(text);
    if (mode === "mic") {
      setVoiceText("");
      stopListener();
      setListening(false);
      void send(text, undefined, true);
      return;
    }
    if (mode === "wake") {
      // 宽容匹配：识别偶尔会把唤醒词写错（同音字、叠字变一个字、多出语气词）
      const rest = matchWakeWord(text, (wakeWord || "呱呱").trim(), wakeVariantsRef.current);
      // 唤醒词是一问一答：每句都带唤醒词，说两遍就是想做两遍，不去重
      if (rest) void send(rest);
      return;
    }
    // 自动对话的最低限度过滤（审计 5.7 无争议部分）：空白 / 纯语气词 / 只有唤醒词的不发；
    // 有待确认的操作挂着时只放行确认 / 取消，其余不当指令发
    if (confirmRef.current) {
      if (classifyVoiceConfirm(text) === "unclear") return;
    } else if (askOptionsRef.current) {
      // AI 在等用户选一项（ask_user）：说序号或选项里的字都算选；判断不了就提示，不能当新消息发出去
      // （2026-11-30 用户实测：说“选第二个”被静默吞掉，界面一直停在“等待确认”）
      const opts = askOptionsRef.current;
      const hit = matchVoiceOption(text, opts);
      if (hit) { void answerAsk(hit); return; }
      if (!isVoiceNoise(text, wakeWord)) setError(tf("voiceErrors.optionNotHeard", { n: opts.length }));
      return;
    } else if (isVoiceNoise(text, wakeWord)) return;
    // Ask（2026-12-24）：实时对话唤醒门控——人多/嘈杂时不叫名字就不响应（确认/选项分支在前，不受门控）。
    // 每句 heard 现读 pref（props 实时更新），设置改动无需重启监听
    if (mode === "realtime") {
      const gated = gateRealtimeHeard(text, realtimeRequireWake === true, (wakeWord || defaultWakeWord()).trim(), wakeVariantsRef.current);
      if (!gated.send) return;
      text = gated.text;
    }
    if (mode === "realtime" && busyRef.current && !waitingRef.current) {
      // AI 还在写回复、或在跑工具（这时没有出声）：先让它停下（和点「停止」一样），停了再发这一句
      abortRef.current?.abort();
      if (!(await waitIdle())) { setError(tr("voiceErrors.stillBusy")); return; }
      void sendRef.current(text);
      return;
    }
    void send(text, undefined, true);
  }

  /** 等 AI 把手头的活收尾：点了「停止」之后，在写的那段立刻停，正在跑的工具跑完才停 */
  async function waitIdle(ms = 8000): Promise<boolean> {
    const until = Date.now() + ms;
    while (busyRef.current) {
      if (Date.now() > until) return false;
      await new Promise<void>((r) => window.setTimeout(r, 50));
    }
    return true;
  }

  function startAutoListen() {
    autoRef.current = true;
    void startListening("auto").then((l) => {
      // 没启动成、而且不是被别的语音模式取代（等待期间用户又开了别的）：把开关拨回“关”
      if (!l && !listenerRef.current) { autoRef.current = false; setAutoDialog(false); }
    });
  }

  function stopAutoListen() {
    autoRef.current = false;
    if (listenModeRef.current === "auto") stopListener();
  }

  useEffect(() => {
    if (voiceMode && autoDialog) startAutoListen();
    else stopAutoListen();
    return () => stopAutoListen();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceMode, autoDialog]);

  // 关闭语音面板时停止所有音频输入（避免后台反复启停麦克风）
  useEffect(() => {
    if (voiceMode) return;
    stopAutoListen();
    stopWake();
    // 麦克风按钮那一路（只听一句的）没有自己的开关函数，关面板时也要停：否则面板关了它还在听
    stopListener();
    setListening(false);
    stopRecordingSilently();
    setRealtimeOn(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceMode]);

  async function startWake() {
    stopOtherVoiceModes("wake");
    // 请求一发出就算打开：等麦克风授权的那几秒里按钮是“开”的，再点一下 = 关掉。
    // 否则第二次点击会被当成再启动一次，授权通过后照样打开
    setWakeMode(true);
    const l = await startListening("wake");
    // 等授权期间被关掉（或切到了别的模式）：保持关闭，不提示
    if (!l) { if (!listenerRef.current) setWakeMode(false); return; }
    setError("");
    void ensureWakeVariants();
  }

  /** 让模型列一次“唤醒词可能被识别成哪些写法”，存进偏好。失败或没有 Key 就只按字面匹配，不影响监听 */
  async function ensureWakeVariants() {
    const word = (wakeWord || "呱呱").trim();
    if (!word || !apiKey.trim()) return;
    if (wakeVariantsRefWord?.list?.length) return;
    if (wakeVariantsBusyRef.current === word) return;
    wakeVariantsBusyRef.current = word;
    try {
      const text = await deepseekComplete({
        apiKey: apiKey.trim(), model, temperature: 0.2, provider,
        // 按识别出错的几种形态分类要：只说“同音字、近音字”时，模型很少给出“换过字的叠字再塌成一个字”（呱呱 → 卦）
        messages: [{ role: "user", content: `语音识别偶尔把唤醒词写错。唤醒词：「${word}」。\n请列出语音识别可能把这个唤醒词写成的其他文本，按下面三种情况各给 2 到 4 个：\n一、把其中的字换成同音字或近音字（声调不同也算），字数不变；\n二、叠字只写出一个字，包括第一类里换过字之后的叠字；\n三、在第一类或第二类的基础上，后面多出一个语气字（啊、呀、嗯）。\n把三类合在一起，只输出一个 JSON 字符串数组，不要解释，不要出现原词本身。` }],
      });
      if (wakeVariantsBusyRef.current !== word) return;
      const list = parseWakeVariants(text, word);
      wakeVariantsRef.current = list;
      onWakeVariants?.(word, list);
    } catch { /* 拿不到就只按字面匹配 */ } finally {
      if (wakeVariantsBusyRef.current === word) wakeVariantsBusyRef.current = "";
    }
  }

  function stopWake() {
    if (listenModeRef.current === "wake") stopListener();
    setWakeMode(false);
  }

  useEffect(() => () => stopListener(), []);

  async function toggleVoiceListening() {
    try { window.speechSynthesis?.resume?.(); } catch { /* ignore */ }
    if (listening) { stopListener(); setListening(false); return; }
    // 主动说话时先打断当前播报：免得听到自己
    stopSpeaking();
    stopOtherVoiceModes("mic");
    setError("");
    // 请求一发出就算在听：等麦克风授权的那几秒里按钮是“开”的，再点一下 = 取消
    // （与唤醒监听一致；否则第二次点击会被当成再启动一次）
    setListening(true);
    const l = await startListening("mic");
    // 连点两下时前一次会被后一次取代：只有确实没在听才把按钮拨回去
    if (!l) { if (!listenerRef.current) setListening(false); return; }
    armMicTimer();
  }

  useEffect(() => {
    // 等待确认优先于“工作中”：确认卡挂着时 busy 必为 true，若先判 busy，
    // 状态灯永远不会出现“等待确认”（运行验证 V11 发现的缺陷）
    const st = (pending || pendingAsk) ? "asking" : speaking ? "speaking" : busy ? "working" : "idle";
    onStatus?.(st);
  }, [speaking, busy, pending, pendingAsk, onStatus]);

  // 浏览器要求用户手势后解锁语音合成
  useEffect(() => {
    const unlock = () => {
      try { window.speechSynthesis?.resume?.(); } catch { /* ignore */ }
      window.removeEventListener("pointerdown", unlock);
    };
    window.addEventListener("pointerdown", unlock);
    return () => window.removeEventListener("pointerdown", unlock);
  }, []);

  useEffect(() => {
    if (voiceMode && (pending || pendingAsk)) beep("ask");
  }, [pending, pendingAsk, voiceMode]);

  // 进入语音模式且历史加载完成后记录基线：只朗读之后新增的回复，历史一律不念
  useEffect(() => {
    if (!voiceMode || !historyReady) return;
    voiceBaselineReadyRef.current = false;
    // 给历史加载/渲染留足时间：进入语音后 1.5 秒再记基线，之前一律不朗读
    const t = window.setTimeout(() => {
      voiceBaselineRef.current = Math.max(0, ...messages.map((m) => Number(m.id) || 0));
      voiceBaselineReadyRef.current = true;
    }, 1500);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceMode, historyReady]);

  useEffect(() => {
    if (!voiceMode || !historyReady || !voiceBaselineReadyRef.current) return;
    const last = [...messages].reverse().find((m) => m.kind === "assistant") as any;
    if (!last?.text || busy) return;
    if ((Number(last.id) || 0) <= voiceBaselineRef.current) return;
    if (last.text !== lastSpokenRef.current) {
      lastSpokenRef.current = last.text;
      beep("done");
      speak(last.text);
    }
  }, [messages, busy, voiceMode]);

  handleHeardRef.current = handleHeard;
  sendRef.current = send;

  // 助手本地 API 钩子：与上面 sendRef 同一套「渲染期重挂」模式。快照每次渲染重算（闭包里的
  // state 是新的）；卸载时清空，防止面板关掉后桥还拿着旧的 send 往一个已卸载的组件里塞消息。
  // ready 的口径与 send() 自己的放行条件一致：连得上（或挂着 agentMock）才收外部消息。
  if (apiBus) {
    apiBus.send = (text: string, apiId?: string) => sendRef.current(text, undefined, false, apiId);
    // 澄清卡的回答与面板输入框同一条路（answerAsk）：非空文本就是回答，空串按「跳过」
    // （与 Enter 路径 v || { skipped: true } 一致）。免选项的卡外部代理也能答，不再死锁（Y1）
    apiBus.answerAsk = (text: string) => { const v = text.trim(); answerAsk(v || { skipped: true }); };
    apiBus.snapshot = () => ({
      conversationId: convId,
      busy: busyRef.current,
      ready: connected || !!(window as any).__SHEETPI__?.agentMock,
      // B1/Y2：面板状态就绪（恢复完成、没有正在进行的会话切换）才发——桥在 settled=false 期间排队
      settled: historyReady && !convSwitching,
      // Y7：当前错误态（send 开始时清空、失败时置上）——API 靠它区分「模型挂了」和「模型没话说」
      error: error || "",
      messages,
      pendingConfirm: pending ? { name: pending.name, args: pending.args, note: pending.note } : null,
      pendingAsk: pendingAsk ? { question: pendingAsk.question, options: pendingAsk.options } : null,
    });
  }
  // 600ms tick / 切会话用的实时镜像（与上面 sendRef 同一模式：渲染期重挂）
  convIdRef.current = convId;
  messagesRef.current = messages;
  useEffect(() => {
    const bus = apiBus;
    return () => {
      if (bus) { bus.send = null; bus.answerAsk = null; bus.snapshot = null; }
    };
  }, [apiBus]);

  const manualText = useMemo(() => buildAiManual(prefsSummary, customInstructions, maxToolRounds), [prefsSummary, customInstructions, maxToolRounds]);
  const usage = useMemo(() => {
    const sys = Math.ceil(manualText.length / 1.6);
    const hist = historyRef.current.reduce((n, m) => n + Math.ceil(String(m.content ?? "").length / 1.6) + 24, 0);
    const total = sys + hist;
    return { pct: Math.min(100, (total / 1_000_000) * 100), sysK: Math.round(sys / 1000), histK: Math.round(hist / 1000) };
  }, [manualText, messages]);
  const currentTitle = useMemo(() => {
    const c = conversations.find((x) => x.id === convId);
    const firstUser = messages.find((m) => m.kind === "user") as any;
    return c?.title || String(firstUser?.text ?? "").slice(0, 20) || tr("agent.currentConversation");
  }, [conversations, convId, messages, lang]);

  useEffect(() => {
    const tick = () => {
      try { setCtx(getContext()); } catch { /* ignore */ }
      // Y2：活动文档变了 → 会话切到该文档名下的那本（忙时函数内部顺延到下一个 tick）
      try { const did = activeDocId(); if (did) void switchDocConvRef.current?.(did); } catch { /* ignore */ }
    };
    tick();
    const t = window.setInterval(tick, 600);
    return () => window.clearInterval(t);
  }, [getContext]);

  // Y2：把会话切到指定文档名下的那本（有归属就恢复，没有就新开一本）。
  // 恢复完成前不动作（和恢复抢 messages 引用没意义）、管线忙/卡挂着时顺延——
  // 切换会整体换掉 messages，不能和进行中的一轮互相踩。
  const switchDocConvRef = useRef<(docId: string) => Promise<void>>(async () => {});
  {
    const switchDocConv = async (docId: string) => {
      if (!docId || convDocRef.current === docId || switchingRef.current) return;
      if (!historyReadyRef.current) return;                      // 初始恢复还没完：让它先落定
      if (busyRef.current || confirmRef.current || askRef.current) return;   // 忙：下一个 tick 再来
      switchingRef.current = true;
      setConvSwitching(true);
      try {
        const curId = convIdRef.current;
        const curMessages = messagesRef.current;
        // 当前会话有内容就立刻落盘：防抖可能还没到点，换掉 messages 引用后旧数据就存不成了
        if (keepHistory && curId && curMessages.length) {
          const firstUser = curMessages.find((m) => m.kind === "user") as any;
          void putConversation({
            id: curId,
            title: String(firstUser?.text ?? "").slice(0, 24) || tr("agent.untitledConversation"),
            createdAt: createdRef.current,
            updatedAt: Date.now(),
            archived: false,
            messages: curMessages,
            history: stripImages(sanitizeToolHistory(historyRef.current)),
            docId: convDocRef.current || docId,
            docName: (() => { try { return getContext().workbookName || undefined; } catch { return undefined; } })(),
          });
        }
        const list = keepHistory ? await listConversations() : [];
        if (list.length) setConversations(list);
        const match = keepHistory ? pickConversationForDoc(list as any, docId) as StoredConversation | undefined : undefined;
        convDocRef.current = docId;
        if (match) {
          setConvId(match.id);
          setMessages((match.messages ?? []) as UIMessage[]);
          historyRef.current = (match.history ?? []) as AgentChatMessage[];
          createdRef.current = match.createdAt;
          seqRef.current = Math.max(1, ...(match.messages ?? []).map((m: any) => Number(m?.id) || 0)) + 1;
        } else {
          // 这个文档从没聊过：新开一本，不继承别的文档的旧会话
          setConvId(crypto.randomUUID());
          setMessages([]);
          historyRef.current = [];
          imageRef.current = [];
          createdRef.current = Date.now();
          setError("");
        }
      } finally {
        switchingRef.current = false;
        setConvSwitching(false);
      }
    };
    switchDocConvRef.current = switchDocConv;
  }

  // 加载会话：只认「当前文档自己的那本」。文档 id 拿得到就按它归位，找不到从新对话开始——
  // 不再继承别的文档的旧会话（撞名问题 docs/smoke-20261216-batch-ops.md §10 的根治）；
  // 引擎迟迟给不出 unit id（极端环境）才退回旧行为「最近未归档」。
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const list = await listConversations();
        if (!alive) return;
        setConversations(list);
        let recent: StoredConversation | undefined;
        if (keepHistory) {
          const docId = await waitForDocId(5000);
          if (docId) {
            convDocRef.current = docId;
            recent = pickConversationForDoc(list as any, docId) as StoredConversation | undefined;
          } else {
            recent = list.find((c) => !c.archived);
          }
        }
        if (recent) {
          setConvId(recent.id);
          setMessages((recent.messages ?? []) as UIMessage[]);
          historyRef.current = (recent.history ?? []) as AgentChatMessage[];
          createdRef.current = recent.createdAt;
          seqRef.current = Math.max(1, ...(recent.messages ?? []).map((m: any) => Number(m?.id) || 0)) + 1;
          convDocRef.current = recent.docId || convDocRef.current;
        } else {
          setConvId(crypto.randomUUID());
          createdRef.current = Date.now();
        }
      } catch { /* ignore */ }
      if (alive) { historyReadyRef.current = true; setHistoryReady(true); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 自动保存对话（debounce）；关闭“保留对话”时不落盘。
  // docId/docName 记下会话归属的工作簿：恢复时优先按它归位，API 也按它寻址。
  useEffect(() => {
    if (!keepHistory || !convId || !messages.length) return;
    const t = window.setTimeout(() => {
      const firstUser = messages.find((m) => m.kind === "user") as any;
      const title = String(firstUser?.text ?? "").slice(0, 24) || tr("agent.untitledConversation");
      const conv: StoredConversation = {
        id: convId,
        title,
        createdAt: createdRef.current,
        updatedAt: Date.now(),
        archived: false,
        messages,
        history: stripImages(sanitizeToolHistory(historyRef.current)),
        // Y2：归属是会话自己的属性（绑定跟着会话走），不是存盘那一刻的活动文档
        docId: convDocRef.current || activeDocId() || undefined,
        docName: (() => { try { return getContext().workbookName || undefined; } catch { return ctx?.workbookName || undefined; } })(),
      };
      void putConversation(conv);
      setConversations((prev) => [conv, ...prev.filter((c) => c.id !== convId)]);
    }, 600);
    return () => window.clearTimeout(t);
  }, [messages, convId, keepHistory]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, pending]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pending) { /* 侧栏不因 Esc 关闭，避免误触 */ }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending]);

  const add = (m: UIMessage) => setMessages((prev) => [...prev, m].slice(-80));

  function askConfirm(name: string, args: any, note?: string): Promise<boolean> {
    return new Promise((resolve) => {
      confirmRef.current = resolve;
      confirmDocIdRef.current = activeDocId();   // 记下确认卡所在的工作簿（跨簿作废用）
      confirmDiscardSwitchRef.current = false;   // round 10 nit 4：每次新卡重置取消原因
      confirmTimeoutRef.current = null;          // round 13：每次新卡重置超时原因
      setPending({ name, args, note });
      // round 13（polish e2e 严重观察）：确认卡挂死治理——「保护这张表」曾 14 分钟无卡无回执无错。
      // 45s 内从未渲染 ⇒ 卡没弹出来，如实超时；渲染后 10 分钟无响应 ⇒ 等用户的宽限到顶，如实超时。
      // 两类都按取消收尾，原因写进工具回执（confirmTimeoutRef）。覆盖 sheet-protect/unprotect、
      // clear-range、delete 等所有 danger/confirm 任务；close-workbook/saveAs 另有各自的 45s 守卫。
      confirmWatchdogCancelRef.current?.();
      confirmWatchdogCancelRef.current = gateWatchdog({
        isRendered: () => {
          try { return !!document.querySelector(".agent-confirm"); } catch { return false; }
        },
        onNeverRendered: () => {
          confirmTimeoutRef.current = tr("sb.confirmNeverRenderedTimeout");
          add({ id: nextId(), kind: "status", text: confirmTimeoutRef.current });
          answer(false);
        },
        onUserWaitTimeout: () => {
          confirmTimeoutRef.current = tr("sb.confirmWaitTimeout");
          add({ id: nextId(), kind: "status", text: confirmTimeoutRef.current });
          answer(false);
        },
      });
    });
  }

  /**
   * QA 03：合并确认卡的丢弃说明。输入 task(merge) 的 params，解析表和区域后
   * 用与界面合并 / 执行层共用的扫描（src/mergeDiscard.ts）算丢弃清单。
   * 任何一步失败都返回 undefined——确认卡不能因为算说明而挂掉或不弹。
   */
  function mergeDiscardNote(params: any): string | undefined {
    try {
      const wb = (getAPI() as any).getActiveWorkbook?.();
      if (!wb) return undefined;
      const sheet = params?.sheet ? wb.getSheetByName?.(String(params.sheet)) : wb.getActiveSheet?.();
      if (!sheet) return undefined;
      let r0: number, c0: number, rows: number, cols: number;
      const a1 = params?.range ? parseA1Range(String(params.range)) : null;
      if (a1) {
        r0 = a1.row; c0 = a1.col; rows = a1.rows; cols = a1.cols;
      } else {
        const rg = sheet.getSelection?.()?.getActiveRange?.();
        if (!rg) return undefined;
        r0 = Number(rg.getRow?.() ?? 0); c0 = Number(rg.getColumn?.() ?? 0);
        rows = Number(rg.getHeight?.() ?? 1); cols = Number(rg.getWidth?.() ?? 1);
      }
      const d = scanMergeDiscards(sheet, r0, c0, rows, cols);
      if (!d.length) return undefined;
      const cells = d.slice(0, 5).map((x) => `${x.cell}=${String(x.value)}`).join(tr("common.listSeparator")) + (d.length > 5 ? "…" : "");
      return tf("sb.mergeDiscardNote", { n: d.length, cells });
    } catch {
      return undefined;
    }
  }

  /** 确认卡附注：merge 沿用 mergeDiscardNote，区域批量操作走 batchOpConfirmNote（src/features/batchOps.ts）。算不出来就不带附注，确认卡照常弹。 */
  function taskConfirmNote(task: string, params: any): string | undefined {
    try {
      if (task === "merge") return mergeDiscardNote(params);
      return batchOpConfirmNote(task, params, getAPI() as any);
    } catch {
      return undefined;
    }
  }

  function answer(ok: boolean) {
    confirmWatchdogCancelRef.current?.();   // round 13：卡被正常应答/作废即撤看门狗
    confirmWatchdogCancelRef.current = null;
    confirmRef.current?.(ok);
    confirmRef.current = null;
    setPending(null);
  }

  function askUser(question: string, options: string[]): Promise<any> {
    return new Promise((resolve) => {
      askRef.current = resolve;
      askOptionsRef.current = options;
      setPendingAsk({ question, options });
    });
  }

  function answerAsk(v: any) {
    askRef.current?.(v);
    askRef.current = null;
    askOptionsRef.current = null;
    setPendingAsk(null);
    setAskText("");
  }

  /** 调用的风险等级：task 按任务目录（含参数），旧原子工具名一律按 danger，其余写操作按 write */
  function callRisk(name: string, args: any): "read" | "write" | "danger" {
    if (name === "task") return taskRisk(String(args?.task ?? ""), args?.params ?? {});
    if (AGENT_DESTRUCTIVE.has(name)) return "danger";
    return "write";
  }

  function isWriteCall(name: string, args: any): boolean {
    if (name === "ask_user" || name === "screenshot" || name === "get_context" || name === "describe_sheet" || name === "read_page_image" || name === "capture_page") return false;
    // 设置类/联网类工具不改表格：问答模式下也可用（voice_settings/memory 的写入自带确认或即时生效）
    if (name === "voice_settings" || name === "memory" || name === "web_search" || name === "read_url" || name === "appearance_settings" || name === "reply_settings" || name === "companion_settings" || name === "autosave_settings" || name === "conversation_settings" || name === "feature_toggles" || name === "fullscreen" || name === "open-recent") return false;
    if (name === "task") return taskRisk(String(args?.task ?? ""), args?.params ?? {}) !== "read";
    if (name === "skill_op") return String(args?.action ?? "") !== "list";
    if (READ_ONLY.has(name)) return false;
    // 兼容旧工具名（e2e/历史调用）
    const action = String(args?.action ?? "");
    if (name === "formula_op" && (action === "list" || action === "evaluate")) return false;
    if (name === "data_op" && (action === "find" || action === "filter-info")) return false;
    return true;
  }

  function needConfirm(name: string, args: any): boolean {
    if (!isWriteCall(name, args)) return false;
    const risk = callRisk(name, args);
    if (mode === "ask") return false; // 问答：不弹，直接拒绝
    if (mode === "approve") return true; // 审批：写前确认
    return risk === "danger"; // 自主：仅会丢数据的操作确认
  }

  /** 统一模型调用：真实流式；e2e 可注入 __SHEETPI__.agentMock（非流式） */
  type ModelOut = { content: string; tool_calls: any[] | null; usage?: UsageInfo; server_tool_calls?: any[]; annotations?: any[] };
  async function callModel(list: AgentChatMessage[], onDelta: (t: string) => void, web = false, onServerTool?: (ev: ServerToolEvent) => void, clientSearch = false): Promise<ModelOut> {
    const mock = (window as any).__SHEETPI__?.agentMock;
    if (mock) {
      const res = await mock({ apiKey: apiKey.trim(), model, messages: list, signal: abortRef.current?.signal, webSearch: web });
      const msg = res?.choices?.[0]?.message ?? {};
      return {
        content: String(msg.content ?? ""),
        tool_calls: Array.isArray(msg.tool_calls) && msg.tool_calls.length ? msg.tool_calls : null,
        usage: (res as any)?.usage,
        ...(Array.isArray(msg.server_tool_calls) && msg.server_tool_calls.length ? { server_tool_calls: msg.server_tool_calls } : {}),
        ...(Array.isArray(msg.annotations) && msg.annotations.length ? { annotations: msg.annotations } : {}),
      };
    }
    return deepseekChatStream({ apiKey: apiKey.trim(), model, messages: list, signal: abortRef.current?.signal, onDelta, webSearch: web, clientWebSearch: clientSearch, onServerTool, provider });
  }

  function updateSuggest(value: string, pos: number) {
    const before = value.slice(0, pos);
    const m = before.match(/([@#/])([^\s@#/]*)$/);
    if (!m) { setSuggest(null); return; }
    const kind = m[1] as "@" | "#" | "/";
    const query = m[2];
    const start = pos - m[0].length;
    const { sheetNames, docNames, chartNames, pageNames } = nameSources(catalog, ctx?.sheetName);
    let items: { label: string; insert: string }[] = [];
    if (kind === "@") {
      items = [
        ...sheetNames.map((n) => ({ label: tf("agent.suggest.sheet", { name: n }), insert: `@${n}` })),
        ...docNames.map((n) => ({ label: tf("agent.suggest.workbook", { name: n }), insert: `@${n}` })),
        ...chartNames.map((n) => ({ label: tf("agent.suggest.chart", { name: n }), insert: `@${n}` })),
        ...pageNames.map((n) => ({ label: tf("agent.suggest.page", { name: n }), insert: `@${n}` })),
      ];
    } else if (kind === "#") {
      try {
        const c = getContext();
        items = [{ label: tf("agent.suggest.currentRange", { sheet: c.sheetName, range: c.range }), insert: `#${c.sheetName}!${c.range}` }];
      } catch { items = []; }
      items.push(...sheetNames.map((n) => ({ label: tf("agent.suggest.wholeSheet", { name: n }), insert: `#${n}` })));
    } else {
      items = loadSkills().map((sk) => ({ label: sk.enabled ? tf("agent.suggest.skill", { name: sk.name }) : tf("agent.suggest.skillDisabled", { name: sk.name }), insert: `/${sk.name}` }));
    }
    const q = query.toLowerCase();
    const filtered = items.filter((i) => !q || i.label.toLowerCase().includes(q) || i.insert.toLowerCase().includes(q));
    if (!filtered.length) { setSuggest(null); return; }
    setSuggest({ kind, start, query, items: filtered, index: 0 });
  }

  function applySuggest(item: { label: string; insert: string }) {
    if (!suggest) return;
    const el = inputRef.current;
    const pos = el?.selectionStart ?? input.length;
    const next = input.slice(0, suggest.start) + item.insert + input.slice(pos);
    setInput(next);
    setSuggest(null);
    requestAnimationFrame(() => {
      if (el) {
        const p = suggest.start + item.insert.length;
        el.focus();
        el.setSelectionRange(p, p);
      }
    });
  }

  function readAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(file);
    });
  }

  function readAsText(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = () => reject(r.error);
      r.readAsText(file);
    });
  }

  async function handleFiles(files: FileList | null) {
    if (!files?.length) return;
    const next: { name: string; size: number; type: string; text?: string; dataUrl?: string }[] = [];
    for (const f of Array.from(files)) {
      if (f.size > 8 * 1024 * 1024) { setError(tf("agent.error.fileTooBig", { name: f.name })); continue; }
      const isImg = f.type.startsWith("image/");
      const isText = f.type.startsWith("text/") || /\.(txt|md|csv|tsv|json|log)$/i.test(f.name) || f.type === "application/json";
      try {
        if (isImg) {
          next.push({ name: f.name, size: f.size, type: f.type, dataUrl: await readAsDataUrl(f) });
        } else if (isText) {
          const text = (await readAsText(f)).slice(0, 120000);
          next.push({ name: f.name, size: f.size, type: f.type, text });
        } else {
          setError(tf("agent.error.fileUnsupported", { name: f.name, type: f.type || tr("agent.error.unknownType") }));
        }
      } catch (e: any) {
        setError(tf("agent.error.fileReadFailed", { name: f.name, msg: e?.message ?? String(e) }));
      }
    }
    if (next.length) setPendingFiles((prev) => [...prev, ...next]);
  }

  function mediaErrorText(e: any): string {
    const name = String(e?.name ?? "");
    const msg = String(e?.message ?? e ?? "");
    if (name === "NotFoundError" || /Requested device not found|no device|device not found/i.test(msg)) {
      return tr("voiceErrors.micNotFound");
    }
    if (name === "NotAllowedError" || /permission|denied/i.test(msg)) {
      return tr("voiceErrors.micDenied");
    }
    if (name === "NotReadableError") return tr("voiceErrors.micBusy");
    return tf("voiceErrors.recordFailed", { msg });
  }

  function encodeWav(samples: Int16Array, sampleRate: number): Blob {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const v = new DataView(buffer);
    const w = (o: number, str: string) => { for (let i = 0; i < str.length; i++) v.setUint8(o + i, str.charCodeAt(i)); };
    w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVE");
    w(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, "data"); v.setUint32(40, samples.length * 2, true);
    new Int16Array(buffer, 44).set(samples);
    return new Blob([buffer], { type: "audio/wav" });
  }

  async function checkMic() {
    try {
      const secure = window.isSecureContext;
      const hasMedia = !!navigator.mediaDevices?.getUserMedia;
      if (!hasMedia) {
        setMicInfo(`${secure ? "" : tr("voice.micCheck.notSecurePrefix")}${tr("voice.micCheck.noApi")}`);
        return;
      }
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === "audioinput");
      const head = tr(secure ? "voice.micCheck.secureHead" : "voice.micCheck.insecureHead") + " · ";
      setMicInfo(head + (inputs.length
        ? tf("voice.micCheck.inputsFound", { n: inputs.length, label: inputs[0]?.label ? `：${inputs[0].label.slice(0, 16)}` : "" })
        : tr("voice.micCheck.noInput")));
    } catch (e: any) {
      setMicInfo(tf("voice.micCheck.failed", { msg: e?.message ?? String(e) }));
    }
  }

  /** 实时对话：持续听，播报期间也不闭麦——用户一开口就停播，听他说完再处理；回复按句先播 */
  async function toggleRealtime() {
    if (realtimeOn) { stopRealtime(); return; }
    // 开始听之前先停掉当前播报，免得把自己的声音听进去
    stopSpeaking();
    stopOtherVoiceModes("realtime");
    setError("");
    // 请求一发出就算打开：等麦克风授权的那几秒里按钮是“开”的，再点一下 = 关掉
    setRealtimeOn(true);
    const l = await startListening("realtime");
    if (l) setRealtimeOn(true); // startListening 开头会走 stopListener，把上一次的“开”清掉
    // 没启动成、而且不是被别的语音模式取代（等待期间用户又开了别的）：把开关拨回去
    else if (!listenerRef.current) setRealtimeOn(false);
  }

  function stopRealtime() {
    if (listenModeRef.current === "realtime") stopListener();
    bargeFiredRef.current = false;
    setRealtimeOn(false);
  }

  useEffect(() => {
    return () => {
      stopAutoListen();
      stopWake();
      stopListener();
      stopRecordingSilently();
      // 关闭侧栏：中止还在跑的 AI 任务，并解开挂起的确认/提问，防止后台继续改表、Promise 永久挂起
      abortRef.current?.abort();
      confirmWatchdogCancelRef.current?.();   // round 13：撤确认卡看门狗
      confirmWatchdogCancelRef.current = null;
      confirmRef.current?.(false);
      confirmRef.current = null;
      askRef.current?.(null);
      askRef.current = null;
      askOptionsRef.current = null;
      try { audioRef.current?.pause?.(); } catch { /* ignore */ }
      try { window.speechSynthesis?.cancel?.(); } catch { /* ignore */ }
      try { void beepCtxRef.current?.close?.(); } catch { /* ignore */ }
      beepCtxRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function stopRecordingSilently() {
    recStartSeqRef.current += 1; // 还在等麦克风的那次启动作废
    const m = recMediaRef.current;
    recMediaRef.current = null;
    if (recTimerRef.current) { window.clearTimeout(recTimerRef.current); recTimerRef.current = null; }
    setRecording(false);
    if (!m) return;
    try { m.proc.disconnect(); m.stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    try { void m.ctx.close(); } catch { /* ignore */ }
  }

  /** 切换语音模式时把其余的都停掉。判断一律看“现在有没有东西挂着”（ref），不看界面状态：
   *  等麦克风授权的那几秒里，界面状态还没变，但东西已经在等了 */
  function stopOtherVoiceModes(keep: "record" | "realtime" | "wake" | "auto" | "mic") {
    // 还没拿到麦克风的录音请求也在这里作废
    if (keep !== "record") stopRecordingSilently();
    if (keep !== "realtime" && listenModeRef.current === "realtime") {
      stopListener();
      bargeFiredRef.current = false;
      setRealtimeOn(false);
    }
    if (keep !== "wake") stopWake();
    if (keep !== "auto") stopAutoListen();
    if (keep !== "mic" && listenModeRef.current === "mic") { stopListener(); setListening(false); }
  }

  async function startRecording() {
    // 录音识别（ASR）走 DeepSeek：本地提供方不提供
    if (!isDeepSeek) {
      setError(tr("voiceErrors.localUnsupported"));
      return;
    }
    if (!apiKey.trim()) {
      setError(tr("voiceErrors.recordNeedApiKey"));

      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(tr("voiceErrors.recordUnsupported"));
      setMicInfo("");
      return;
    }
    setRecBusy(true);
    setError("");
    setMicInfo(tr("voice.micCheck.requesting"));
    try {
      stopOtherVoiceModes("record");
      const seq = recStartSeqRef.current;
      // 打断当前朗读
      try { audioRef.current?.pause?.(); } catch { /* ignore */ }
      try { window.speechSynthesis?.cancel(); } catch { /* ignore */ }
      // 回声消除 + 噪声抑制；不开自动增益（保持零增益外放设计，审计 5.3）
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      // 等用户点授权的那段时间里被停掉了（关面板 / 切到别的语音模式）：把刚拿到的麦克风放掉
      if (seq !== recStartSeqRef.current) { stream.getTracks().forEach((t) => t.stop()); setMicInfo(""); return; }
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const chunks: Float32Array[] = [];
      recPeakRef.current = 0;
      proc.onaudioprocess = (e) => {
        const data = e.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(data));
        let peak = 0;
        for (let i = 0; i < data.length; i++) {
          const v = Math.abs(data[i]);
          if (v > peak) peak = v;
        }
        if (peak > recPeakRef.current) recPeakRef.current = peak;
      };
      src.connect(proc);
      // 不把录音节点直接连到扬声器（会听到自己的声音甚至啸叫）；用零增益节点保证 ScriptProcessor 持续回调
      const sink = ctx.createGain();
      sink.gain.value = 0;
      proc.connect(sink);
      sink.connect(ctx.destination);
      recMediaRef.current = { stream, ctx, proc, chunks };
      setRecording(true);
      setMicInfo(tr("voice.recordingInProgress"));
      if (recTimerRef.current) window.clearTimeout(recTimerRef.current);
      recTimerRef.current = window.setTimeout(() => {
        recTimerRef.current = null;
        setMicInfo(tr("voice.recordingAutoStop"));
        void stopRecording();
      }, MAX_RECORD_MS);
    } catch (e: any) {
      setError(mediaErrorText(e));
      setMicInfo("");
    } finally {
      setRecBusy(false);
    }
  }

  async function stopRecording() {
    const m = recMediaRef.current;
    recMediaRef.current = null;
    if (recTimerRef.current) { window.clearTimeout(recTimerRef.current); recTimerRef.current = null; }
    setRecording(false);
    if (!m) return;
    try { m.proc.disconnect(); m.stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    const sampleRate = m.ctx.sampleRate;
    try { await m.ctx.close(); } catch { /* ignore */ }
    const total = m.chunks.reduce((n, c) => n + c.length, 0);
    if (!total) { setError(tr("voiceErrors.noSound")); return; }
    const minPeak = voiceSensitivity === "high" ? 0.02 : voiceSensitivity === "low" ? 0.12 : 0.05;
    if (recPeakRef.current < minPeak) {
      setError(tr("voiceErrors.tooQuiet"));
      return;
    }
    const merged = new Float32Array(total);
    let off = 0;
    for (const c of m.chunks) { merged.set(c, off); off += c.length; }
    const targetRate = 16000;
    const ratio = sampleRate / targetRate;
    const outLen = Math.max(1, Math.floor(total / ratio));
    const pcm16 = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const si = i * ratio;
      const i0 = Math.floor(si);
      const i1 = Math.min(total - 1, i0 + 1);
      const frac = si - i0;
      const v = merged[i0] * (1 - frac) + merged[i1] * frac;
      pcm16[i] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
    }
    try {
      const bundle = encodeWav(pcm16, targetRate);
      const text = await deepseekASR({ apiKey: apiKey.trim(), blob: bundle });
      if (text) void send(text);
      else setError(tr("voiceErrors.noSpeech"));
    } catch (e: any) {
      setError(tf("voiceErrors.recognizeFailed", { msg: e?.message ?? String(e) }));
    }
  }

  async function doCaptureRect(rect: { x: number; y: number; w: number; h: number }) {
    try {
      const { default: html2canvas } = await import("html2canvas");
      const app = (document.querySelector(".app") as HTMLElement | null) ?? document.body;
      const bounding = app.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const full = await html2canvas(app, {
        useCORS: true,
        scale: dpr,
        logging: false,
        backgroundColor: "#ffffff",
        ignoreElements: (el) => (el as HTMLElement)?.classList?.contains?.("capture-overlay"),
      });
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(rect.w * dpr));
      c.height = Math.max(1, Math.round(rect.h * dpr));
      const sx = Math.max(0, (rect.x - bounding.left) * dpr);
      const sy = Math.max(0, (rect.y - bounding.top) * dpr);
      c.getContext("2d")?.drawImage(full, sx, sy, c.width, c.height, 0, 0, c.width, c.height);
      setPendingImages((prev) => [...prev, c.toDataURL("image/png")]);
      logEvent({ type: "ai.capture", actor: "user", action: "截图", detail: `${c.width}x${c.height}` });
    } catch (e: any) {
      setError(tf("agent.error.captureFailed", { msg: e?.message ?? String(e) }));
    }
  }

  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setCapturing(false); setCaptureRect(null); captureStartRef.current = null; }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [capturing]);

  function handleVoiceCommand(text: string): boolean {
    const t = text.trim().replace(/[。！!.？?，,、；;：:\s]/g, "");
    if (!t) return false;
    if (pending) {
      const verdict = classifyVoiceConfirm(t);
      if (verdict === "cancel") { void answer(false); return true; }
      if (verdict === "confirm") { void answer(true); return true; }
      return false;
    }
    if (pendingAsk) {
      // 序号 / 整句 / 选项里的字都算（判定逻辑在 matchVoiceOption，有单测）
      const hit = matchVoiceOption(text, pendingAsk.options);
      if (hit) { void answerAsk(hit); return true; }
    }
    return false;
  }

  async function send(textOverride?: string, imagesOverride?: string[], viaVoice = false, apiTag?: string) {
    const text = (textOverride ?? input).trim();
    if (!text) return;
    // 等待确认/选项时 busy 仍为 true，必须先处理“确认/取消/序号/选项名”
    if (handleVoiceCommand(text)) return;
    if (busy || busyRef.current) return;
    if (!textOverride) setInput("");
    // 重复指令去重（2026-12-03 V11）：语音识别重复、或用户以为没听到而把同一句说了两遍。
    // 只管实时 / 自动对话（viaVoice：handleHeard 的 realtime / auto 分支传入）；唤醒词是一问一答不去重；
    // 键盘输入是明确动作，不拦——语音面板里的输入框也是键盘，别按 textOverride 判断
    // （第一版按 textOverride 判断，把 V5 里键盘重发的句子也拦了，整套语音探针从 V5 起全挂）。
    // 上一条还在跑 → 忽略；刚跑完（8 秒内）→ 回“这一句刚才已经做过了”，不重复建表建图
    if (viaVoice) {
      const norm = (t: string) => t.replace(/[\s，。！？,.!?、]/g, "").toLowerCase();
      const key = norm(text);
      const now = Date.now();
      const last = lastSendRef.current;
      const isRedo = /^(重做|再来一次|再执行|再跑)/.test(key);
      if (!isRedo && key.length >= 2 && last && last.key === key && now - last.at < 8000) {
        if (busyRef.current) return;   // 还在跑：静默忽略
        const dup = tr("voice.dupAgain");
        setVoiceNote(dup);
        window.setTimeout(() => setVoiceNote((v) => (v === dup ? "" : v)), 8000);
        add({ id: nextId(), kind: "status", text: dup });
        if (voiceMode) void speak(tr("voice.dupAgainSpoken"));
        return;
      }
      lastSendRef.current = { key, at: now };
    }

    // 近音纠正的说明（correctHeard 记下的）：语音模式下念一句“我理解为…”，并作为一条提示显示在对话里
    const fixNote = heardFixRef.current; heardFixRef.current = null;
    if (fixNote) {
      // 语音模式下侧栏是关着的，提示要显示在语音面板里（voiceNote）；侧栏消息列表里也留一条
      setVoiceNote(fixNote);
      window.setTimeout(() => setVoiceNote((v) => (v === fixNote ? "" : v)), 8000);
      add({ id: nextId(), kind: "status", text: fixNote });
      if (voiceMode) void speak(fixNote);
    }
    const fast = matchFastRule(text);
    if (fast && mode === "ask") {
      add({ id: nextId(), kind: "user", text });
      add({ id: nextId(), kind: "assistant", text: tr("agent.askMode.skipped") });
      return;
    }
    if (fast) {
      setInput("");
      setError("");
      add({ id: nextId(), kind: "user", text });
      add({ id: nextId(), kind: "status", text: tf("agent.fast.status", { label: tr(fast.label) }) });
      try {
        const out = await runTool(fast.name, fast.args());
        add({ id: nextId(), kind: "assistant", text: fast.describe ? fast.describe(out) : tf("agent.fast.done", { label: tr(fast.label) }) });
        logEvent({ type: "ai.fastpath", actor: "user", action: fast.label, detail: JSON.stringify(fast.args()).slice(0, 160) });
      } catch (e: any) {
        add({ id: nextId(), kind: "assistant", text: tf("agent.fast.failed", { msg: e?.message ?? String(e) }) });
      }
      return;
    }
    const hasMock = !!(window as any).__SHEETPI__?.agentMock;
    if (!connected && !hasMock) { setError(tr("agent.notConnectedSettings")); return; }
    setInput("");
    setError("");
    setBusy(true);
    busyRef.current = true;
    syncListenerPause();   // AI 开始干活：直接同步一次，不靠界面状态的变化（瞬间完成的往返不会触发副作用）
    abortRef.current = new AbortController();
    if (autoCompact && historyRef.current.length > 8 && estimateTokens(historyRef.current) > 1_000_000 * (compactPercent / 100)) {
      await compactHistory();
    }
    add(apiTag ? { id: nextId(), kind: "user", text, apiId: apiTag } : { id: nextId(), kind: "user", text });
    // L2 动态上下文：放在本轮 user 末尾，保持 system 前缀稳定（缓存友好）
    const env = (() => {
      try {
        const c = getContext();
        const fields = c.fields.length ? `；字段=${c.fields.join("、")}` : "";
        const pref = prefsSummary ? `；偏好=${prefsSummary}` : "";
        const d = new Date();
        const pad = (n: number) => String(n).padStart(2, "0");
        const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
        const perm = mode === "ask" ? "问答（只读，不能修改）" : mode === "approve" ? "审批（写前会确认）" : "自主（自动执行，删除/保存等不可逆操作仍确认）";
        const whole = allowWholeSheet ? "；读表=允许整表（单次≤5000格）" : "；读表=只读元数据/选区，不要读整表（单次≤5000格）";
        const pageText = c.pageTitle ? `；当前页面=${c.pageTitle}（HTML 页面视图，用户正在看这个页面）` : (c.pageCount ? `；页面数=${c.pageCount}` : "");
        const last = lastTaskRef.current;
        const lastText = last ? `；上一步=${last.task}→${last.sheet ?? "?"}${last.range ? " " + last.range : ""}` : "";
        const wbText = `工作簿=${c.workbookName}（${c.sheetCount}张表${c.sheetNames.length ? "：" + c.sheetNames.slice(0, 8).join("、") + (c.sheetCount > 8 ? " 等" : "") : ""}）`;
        const focus = c.focus ? `；鼠标最近停留=${c.focus}` : "";
        return `\n\n[环境] 时间=${stamp}；权限=${perm}；${wbText}；焦点工作表=${c.sheetName}${pageText}；选区=${c.range}；${c.rows}行×${c.cols}列${fields}；metaVersion=${c.metaVersion}${focus}${whole}${lastText}${pref}；提醒：当前工作簿/表以本环境与 get_context 为准，历史里其他工作簿的内容不要当成当前；先 get_context；只读元数据；写操作确认；失败修正一次。`;
      } catch { return ""; }
    })();
    const activeSheetName = (() => { try { return getContext().sheetName; } catch { return ctx?.sheetName; } })();
    const refs = parseRefs(text, catalog, activeSheetName);
    const refText = refs.length ? `\n\n${refs.join("\n")}` : "";
    // 伴随浮条/截图等调用方直接把图片传进来：闭包里的 pendingImages 可能还没更新，不能依赖它
    const imgs = [...pendingImages, ...(imagesOverride ?? []), ...pendingFiles.filter((f) => f.dataUrl).map((f) => f.dataUrl!)];
    if (pendingImages.length) setPendingImages([]);
    const fileTexts = pendingFiles.filter((f) => f.text).map((f) => `\n\n[附件] ${f.name}\n${f.text}`);
    if (pendingFiles.length) setPendingFiles([]);
    const textContent = text + refText + fileTexts.join("") + env;
    const userContent: any = imgs.length
      ? [{ type: "text", text: textContent }, ...imgs.map((url): AgentContentPart => ({ type: "image_url", image_url: { url } }))]
      : textContent;
    let list: AgentChatMessage[] = sanitizeToolHistory([...historyRef.current, { role: "user", content: userContent }]);
    historyRef.current = list;
    try {
      toolCountRef.current = 0;   // 每轮对话重新数（进度播报：第一个任务不念，之后每个都念）
      announcedKindsRef.current = new Set();   // Ask1：播报去重状态随消息一起重置
      lastSetRef.current = {};   // ⑥ 重置策略（2026-12-25）：每条用户消息清空——设置类工具的 get 回落实时快照，面板改动不被影子化
      let runDocId = activeDocId();   // 本轮绑定的工作簿：运行中切换标签后中止，防止工具作用到别的表
      const roundLimit = Math.max(4, Math.min(999, Number(maxToolRounds) || 30));
      for (let round = 0; round < roundLimit; round++) {
        const reqAt = Date.now();
        logEvent({ type: "ai.request", actor: "ai", action: model, detail: `round=${round}` });
        if (imageRef.current.length) {
          const imgs = imageRef.current.splice(0);
          const parts: AgentContentPart[] = [
            { type: "text", text: "这是刚才的截图，请据此判断样式、颜色、对齐或遮挡。" },
            ...imgs.map((url): AgentContentPart => ({ type: "image_url", image_url: { url } })),
          ];
          list = [...list, { role: "user", content: parts }];
          historyRef.current = list;
        }
        const streamId = nextId();
        let streamed = "";
        // 实时对话：这条回复一边写一边按句念（见 speakWhileStreaming）
        const speech: StreamSpeech = { cursor: 0, plan: null };
        setMessages((prev) => [...prev, { id: streamId, kind: "assistant", text: "" }]);
        let out: ModelOut;
        // 联网搜索的过程卡片：插在正在输出的这条回复前面。第一条搜索事件到来时建卡片，之后不断更新
        const webEvents: ServerToolEvent[] = [];
        let webCardId = 0;
        const webCard = (fold: { queries: string[]; sources: WebSource[]; pages: WebSource[]; searching: string | null }, citations = 0): UIMessage => ({
          id: webCardId, kind: "web", queries: fold.queries, sources: fold.sources, pages: fold.pages,
          searches: webEvents.filter((e) => e.type === "call_started" && e.call?.action?.type === "search").length,
          opens: webEvents.filter((e) => e.type === "call_started" && e.call?.action?.type !== "search").length,
          citations, searching: fold.searching,
        });
        const onServerTool = webOn ? (ev: ServerToolEvent) => {
          webEvents.push(ev);
          const fold = foldServerEvents(webEvents);
          if (!webCardId) {
            webCardId = nextId();
            const card = webCard(fold);
            setMessages((prev) => {
              const at = prev.findIndex((m) => m.id === streamId);
              return at < 0 ? [...prev, card] : [...prev.slice(0, at), card, ...prev.slice(at)];
            });
            return;
          }
          setMessages((prev) => prev.map((m) => (m.id === webCardId && m.kind === "web" ? webCard(fold) : m)));
        } : undefined;
        try {
          // 稳定 system 前缀：能力手册 + 偏好（同会话内不变，可命中缓存）
          const manual = buildAiManual(prefsSummary, customInstructions, maxToolRounds, webMode === "server" ? true : webMode === "client");
          const skillText = skillsPrompt(loadSkills());
          const voiceHint = voiceMode
            ? "\n\n[语音模式] 用户在用语音对话。回答必须简短、口语化，只给结论和关键信息，不超过 80 字；不要 Markdown/表格/代码/列表符号；详细结果留在屏幕上，不要逐条念。"
            : "";
          const systemText = (skillText ? `${manual}\n\n## 已启用技能\n${skillText}` : manual) + voiceHint;
          const withManual: AgentChatMessage[] = [{ role: "system", content: systemText }, ...list];
          out = await callModel(withManual, (t) => {
            streamed += t;
            setMessages((prev) => prev.map((m) => (m.id === streamId && m.kind === "assistant" ? { id: streamId, kind: "assistant", text: streamed } : m)));
            if (voiceMode && listenModeRef.current === "realtime") speakWhileStreaming(speech, streamed);
          }, webOn, onServerTool, clientSearch);
        } catch (e) {
          setMessages((prev) => prev.filter((m) => m.id !== streamId));
          throw e;
        }
        // 实时对话：这条回复写完了，没赶上句末标点的尾巴也念掉；按句念过的这条不再整段念一遍
        finishStreamSpeech(speech, streamed);
        if (speech.plan) lastSpokenRef.current = out.content || tr("sb.noTextReply");
        if (out.usage) {
          addUsage(model, out.usage);
          setUsageToday(getTodayUsage());
        }
        logEvent({ type: "ai.response", actor: "ai", action: model, detail: `round=${round}${out.tool_calls ? " tool" : ""}${webEvents.length ? " web" : ""}`, ms: Date.now() - reqAt });
        // 这条回复用到了联网：用完整记录补全过程卡片（引用数只在最后一个数据块里有）
        if (webCardId) {
          const final = withCitations(summarizeServerTools(out.server_tool_calls, webEvents), out.annotations);
          setMessages((prev) => prev.map((m) => (m.id === webCardId && m.kind === "web"
            ? { ...webCard({ queries: final.queries, sources: final.sources, pages: final.pages, searching: null }, final.citations),
                searches: final.searches, opens: final.opens }
            : m)));
        }
        if (out.tool_calls && out.tool_calls.length) {
          if (!streamed) setMessages((prev) => prev.filter((m) => m.id !== streamId));
          // 搜索记录要跟着这条回复进历史：下一轮原样回传，读过的网页才留在上下文里
          list = [...list, withServerTools({ role: "assistant" as const, content: out.content || null, tool_calls: out.tool_calls }, out)];
          historyRef.current = list;
          const calls = out.tool_calls;
          for (const call of calls) {
            const name = call?.function?.name ?? "unknown";
            let args: any = {};
            // QA 01：参数解析失败不再静默当成 {}（模型会拿空参数继续跑）。把错误作为工具结果写回历史，让它重发。
            // QA 05：解析前先过 JSON 大整数护栏——模型把 19 位卡号不加引号写进参数时，
            // JSON.parse 当场丢精度，护栏把超范围的纯整数 token 加引号（写成文本不丢信息）
            try { args = JSON.parse(quoteUnsafeBigInts(call?.function?.arguments || "{}")); } catch {
              const content = JSON.stringify({ error: tr("sb.badToolArgs") });
              list = [...list, { role: "tool" as const, tool_call_id: call.id, content }];
              historyRef.current = list;
              add({ id: nextId(), kind: "tool", name, args: {}, error: tr("sb.badToolArgs") });
              logEvent({ type: "ai.tool", actor: "ai", action: name, detail: "err=bad JSON arguments" });
              continue;
            }
            // 中止 / 切换工作簿：剩余工具不再执行，逐个补取消结果写回历史，保证下一轮历史完整
            const docChanged = !!runDocId && activeDocId() !== runDocId;
            if (abortRef.current?.signal.aborted || docChanged) {
              const reason = docChanged ? tr("sb.stoppedWorkbookSwitched") : tr("sb.stoppedByUser");
              const cancelled = calls.slice(calls.indexOf(call)).map((c: any) => ({
                role: "tool" as const, tool_call_id: c.id, content: JSON.stringify({ cancelled: true, reason }),
              }));
              list = [...list, ...cancelled];
              historyRef.current = list;
              add({ id: nextId(), kind: "status", text: reason });
              return;
            }
            // 执行层白名单：只接受 AGENT_TOOLS 里声明过的工具名（含 task），其它一律拒绝且不执行
            if (!isAgentToolName(name)) {
              const blocked = { error: tf("sb.toolCallBlocked", { name }) };
              list = [...list, { role: "tool", tool_call_id: call.id, content: JSON.stringify(blocked) }];
              historyRef.current = list;
              add({ id: nextId(), kind: "tool", name, args, error: blocked.error });
              setError(tf("sb.toolMissing", { name }));
              logEvent({ type: "ai.tool", actor: "ai", action: name, detail: "err=unknown tool（已拒绝执行）" });
              return;
            }
            if (mode === "ask" && isWriteCall(name, args)) {
              const blocked = { error: tr("sb.askModeBlocked") };
              list = [...list, { role: "tool", tool_call_id: call.id, content: JSON.stringify(blocked) }];
              historyRef.current = list;
              add({ id: nextId(), kind: "tool", name, args, error: blocked.error });
              continue;
            }
            if (needConfirm(name, args)) {
              // QA 03：合并的确认卡列出将丢弃的格；区域批量操作走 taskConfirmNote（内部 try/catch），算不出来就不带 note，确认卡照常弹
              const confirmNote = name === "task" ? taskConfirmNote(String(args?.task ?? ""), args?.params) : undefined;
              const ok = await askConfirm(name, resolvedDisplayArgs(args), confirmNote);
              if (!ok) {
                // round 10 nit 4 + round 13：跨簿自动作废 / 看门狗超时 / 用户取消——原因如实区分
                const cancelReason = confirmDiscardSwitchRef.current
                  ? tr("sb.stoppedWorkbookSwitched")
                  : (confirmTimeoutRef.current ?? "用户取消");
                list = [...list, { role: "tool", tool_call_id: call.id, content: JSON.stringify({ cancelled: true, reason: cancelReason }) }];
                historyRef.current = list;
                add({ id: nextId(), kind: "tool", name, args, result: tr("sb.cancelledShort") });
                continue;
              }
            }
            let out: any;
            const toolAt = Date.now();
            try {
              if (name === "skill_op") {
                const action = String(args.action ?? "");
                let list2 = loadSkills();
                if (action === "create") {
                  const nm = String(args.name ?? "").trim();
                  if (!nm) throw new Error(tr("sb.needSkillName"));
                  list2 = upsertSkill(list2, { name: nm, summary: String(args.summary ?? ""), body: String(args.body ?? ""), enabled: false });
                  saveSkills(list2);
                  onSkillsChanged?.();
                  out = { created: nm, enabled: false, note: "已创建但未启用；问用户是否启用" };
                } else if (action === "list") {
                  out = { skills: list2.map((x) => ({ name: x.name, enabled: x.enabled, summary: x.summary })) };
                } else if (action === "enable" || action === "disable") {
                  const sk = skillByName(list2, String(args.name ?? ""));
                  if (!sk) throw new Error(tf("sb.skillNotFound", { name: String(args.name ?? "") }));
                  list2 = list2.map((x) => (x.id === sk.id ? { ...x, enabled: action === "enable", updatedAt: Date.now() } : x));
                  saveSkills(list2);
                  onSkillsChanged?.();
                  out = { [action]: sk.name };
                } else {
                  throw new Error(tf("sb.unknownSkillAction", { action }));
                }
              } else if (name === "task") {
                // 长任务进度播报（2026-12-03 V7；2026-12-24 Ask1 去重改版）：语音模式下每个任务开始前念一句“正在…”，
                // 普通任务每条消息内每种只念第一次；danger 类每步都念；念满 VOICE_ANNOUNCE_MAX_KINDS 种后本条消息转静默——
                // 屏幕气泡每次都留，静默期每步 beep("step") 心跳，最终回复照常整段念
                const taskId = String(args.task ?? "");
                const say = tf("sb.workingOn", { label: taskLabel(taskId) });
                add({ id: nextId(), kind: "status", text: say });
                const risk = taskRisk(taskId, args.params ?? {});
                const silenced = announcedKindsRef.current.size >= VOICE_ANNOUNCE_MAX_KINDS;
                const announce = voiceMode && (round > 0 || toolCountRef.current > 0)
                  && (risk === "danger" || (!announcedKindsRef.current.has(taskId) && !silenced));
                if (announce) {
                  setVoiceNote(say);
                  announcedKindsRef.current.add(taskId);
                  void speakProgress(say);
                } else if (voiceMode && silenced && (round > 0 || toolCountRef.current > 0)) {
                  beep("step");   // 静默期心跳：不用语音也能感到“还在一步步做”
                }
                toolCountRef.current += 1;
                out = await runTask(taskId, args.params ?? {});
                // AI 自己切换/新建了工作簿：绑定跟着走，后续工具不误判为用户切换
                if (taskId === "switch-workbook" || taskId === "new-workbook") {
                  runDocId = activeDocId();
                }
                if (out && typeof out === "object" && !out.error) {
                  const target = {
                    task: String(args.task ?? ""),
                    sheet: out.sheet ?? out.sheetName,
                    range: out.range ?? out.expanded ?? out.cleared ?? out.anchor,
                  };
                  lastTaskRef.current = target;
                  out = { ...out, _hint: `上一步=${target.task}→${target.sheet ?? "?"}${target.range ? " " + target.range : ""}；后续“这个表/这个描述统计”指它` };
                }
              }
              else if (name === "ask_user") out = { chosen: await askUser(String(args.question ?? ""), parseAskOptions(args.options)) };
              else if (name === "voice_settings") {
                // 设置类工具（Ask：助手可自己改语音设置；语音/侧栏同一管线）。get 只读；set 即时生效（同一 aiPrefs 管线）
                const action = String(args.action ?? "get");
                if (action === "get") {
                  // ⑥：set 过的值本回合 get 立即读回（lastSetRef 不依赖渲染时序）
                  const lv = lastSetRef.current.voice ?? {};
                  out = {
                    realtimeRequireWake: lv.realtimeRequireWake ?? (realtimeRequireWake === true),
                    wakeWord: lv.wakeWord ?? (wakeWord || defaultWakeWord()).trim(),
                    voiceRate: lv.voiceRate ?? aiPrefsSnapshot?.voiceRate,
                    voicePitch: lv.voicePitch ?? aiPrefsSnapshot?.voicePitch,
                    ttsVoice: lv.ttsVoice ?? aiPrefsSnapshot?.ttsVoice,
                    voiceSensitivity: lv.voiceSensitivity ?? aiPrefsSnapshot?.voiceSensitivity,
                    voicePanelMinimized: lv.voicePanelMinimized ?? aiPrefsSnapshot?.voicePanelMinimized,
                    realtimeListening: listening,
                    voiceMode,
                    providerClass: provider.kind === "openai" ? "local" : "cloud",
                  };
                } else if (action === "set") {
                  const patch = { ...(voiceSettingsPatch(args as any) ?? {}), ...(voiceExtrasPatch(args as any) ?? {}) };
                  const blocked = findNeverKeys(patch);
                  if (blocked.length) out = { error: tf("settingsTools.blockedKeys", { keys: blocked.join(", ") }) };
                  else if (!Object.keys(patch).length) out = { error: tf("voiceSettings.noFields", {}) };
                  else {
                    const old = {
                      realtimeRequireWake: realtimeRequireWake === true,
                      wakeWord: (wakeWord || defaultWakeWord()).trim(),
                      voiceRate: aiPrefsSnapshot?.voiceRate, voicePitch: aiPrefsSnapshot?.voicePitch, ttsVoice: aiPrefsSnapshot?.ttsVoice,
                      voiceSensitivity: aiPrefsSnapshot?.voiceSensitivity, voicePanelMinimized: aiPrefsSnapshot?.voicePanelMinimized,
                    };
                    onPrefsChange?.(patch);
                    lastSetRef.current.voice = { ...lastSetRef.current.voice, ...patch };
                    out = {
                      ok: true,
                      realtimeRequireWake: patch.realtimeRequireWake ?? old.realtimeRequireWake,
                      wakeWord: patch.wakeWord ?? old.wakeWord,
                      voiceRate: patch.voiceRate ?? old.voiceRate,
                      voicePitch: patch.voicePitch ?? old.voicePitch,
                      ttsVoice: patch.ttsVoice ?? old.ttsVoice,
                      voiceSensitivity: patch.voiceSensitivity ?? old.voiceSensitivity,
                      voicePanelMinimized: patch.voicePanelMinimized ?? old.voicePanelMinimized,
                      note: tr("voiceSettings.applied"),
                    };
                  }
                } else out = { error: tf("voiceSettings.unknownAction", {}) };
              }
              else if (name === "memory") {
                // 记忆工具（Ask：长期偏好/指令写进 customInstructions，每行一条，下一轮生效；删除有确认卡）
                const action = String(args.action ?? "list");
                const ci = customInstructions ?? "";
                if (action === "list") {
                  const entries = listMemoryEntries(ci);
                  out = { count: entries.length, entries: entries.map((e, i) => ({ index: i + 1, entry: e })), note: entries.length ? "" : tr("memory.empty") };
                } else if (action === "add") {
                  const r = addMemoryEntry(ci, String(args.entry ?? ""));
                  if (!r.ok) out = { error: r.note };
                  else {
                    onPrefsChange?.({ customInstructions: r.text });
                    out = { ok: true, entry: String(args.entry ?? "").trim().replace(/\r?\n+/g, " "), total: listMemoryEntries(r.text).length, note: tr("memory.effectiveNextRound") };
                  }
                } else if (action === "remove") {
                  const entries = listMemoryEntries(ci);
                  const idx = Math.trunc(Number(args.index));
                  if (!(idx >= 1 && idx <= entries.length)) {
                    out = { error: tf("memory.badIndex", { n: entries.length }) };
                  } else {
                    const ok = await askConfirm("memory", { action: "remove", index: idx, entry: entries[idx - 1] }, tf("memory.removeConfirm", { entry: entries[idx - 1] }));
                    if (!ok) out = { cancelled: true, reason: tr("sb.cancelledShort") };
                    else {
                      const r = removeMemoryEntry(ci, idx);
                      onPrefsChange?.({ customInstructions: r.text });
                      out = { ok: true, removed: r.removed, total: listMemoryEntries(r.text).length };
                    }
                  }
                } else out = { error: tf("memory.unknownAction", {}) };
              }
              else if (name === "appearance_settings") {
                const action = String(args.action ?? "get");
                if (action === "get") {
                  const la = lastSetRef.current.appearance ?? {};
                  out = { iconSize: la.iconSize ?? uiPrefsSnapshot?.iconSize, theme: la.theme ?? uiPrefsSnapshot?.theme, hoverSpeed: la.hoverSpeed ?? uiPrefsSnapshot?.hoverSpeed, agentWidthPx: la.agentWidthPx ?? agentWidth ?? aiPrefsSnapshot?.agentWidthPx };
                } else {
                  const patch = appearancePatch(args as any);
                  const blocked = patch ? findNeverKeys({ ...patch.ui, agentWidthPx: patch.agentWidthPx }) : [];
                  if (!patch) out = { error: tf("settingsTools.noFields", {}) };
                  else if (blocked.length) out = { error: tf("settingsTools.blockedKeys", { keys: blocked.join(", ") }) };
                  else {
                    const old = { iconSize: uiPrefsSnapshot?.iconSize, theme: uiPrefsSnapshot?.theme, hoverSpeed: uiPrefsSnapshot?.hoverSpeed, agentWidthPx: agentWidth ?? aiPrefsSnapshot?.agentWidthPx };
                    if (Object.keys(patch.ui).length) onUiPrefsChange?.(patch.ui);
                    if (patch.agentWidthPx !== undefined) onPrefsChange?.({ agentWidthPx: patch.agentWidthPx });
                    lastSetRef.current.appearance = { ...lastSetRef.current.appearance, ...patch.ui, agentWidthPx: patch.agentWidthPx ?? old.agentWidthPx };
                    out = { ok: true, ...old, agentWidthPx: patch.agentWidthPx ?? old.agentWidthPx, note: tr("settingsTools.applied") };
                  }
                }
              }
              else if (name === "reply_settings") {
                const action = String(args.action ?? "get");
                if (action === "get") {
                  const lr = lastSetRef.current.reply ?? {};
                  out = { replyStyle: lr.replyStyle ?? aiPrefsSnapshot?.replyStyle, language: lr.language ?? aiPrefsSnapshot?.language, showToolCalls: lr.showToolCalls ?? aiPrefsSnapshot?.showToolCalls };
                } else {
                  const patch = replyPatch(args as any);
                  const blocked = patch ? findNeverKeys(patch) : [];
                  if (!patch) out = { error: tf("settingsTools.noFields", {}) };
                  else if (blocked.length) out = { error: tf("settingsTools.blockedKeys", { keys: blocked.join(", ") }) };
                  else {
                    const old = { replyStyle: aiPrefsSnapshot?.replyStyle, language: aiPrefsSnapshot?.language, showToolCalls: aiPrefsSnapshot?.showToolCalls };
                    onPrefsChange?.(patch);
                    lastSetRef.current.reply = { ...lastSetRef.current.reply, ...patch };
                    out = { ok: true, ...old, ...patch, note: tr("settingsTools.nextRound") };
                  }
                }
              }
              else if (name === "companion_settings") {
                const action = String(args.action ?? "get");
                if (action === "get") {
                  const lc = lastSetRef.current.companion ?? {};
                  out = { trigger: lc.trigger ?? aiPrefsSnapshot?.companion.trigger, objects: lc.objects ?? aiPrefsSnapshot?.companion.objects, tellAi: lc.tellAi ?? aiPrefsSnapshot?.companion.tellAi };
                } else {
                  const cur = aiPrefsSnapshot?.companion;
                  if (!cur) { out = { error: tf("settingsTools.noSnapshot", {}) }; }
                  else {
                  const patch = companionPatch(args as any);
                  const blocked = patch ? findNeverKeys(patch) : [];
                  if (!patch) out = { error: tf("settingsTools.noFields", {}) };
                  else if (blocked.length) out = { error: tf("settingsTools.blockedKeys", { keys: blocked.join(", ") }) };
                  else {
                    const old = { trigger: cur.trigger, objects: cur.objects, tellAi: cur.tellAi };
                    const merged = {
                      trigger: patch.trigger ?? old.trigger,
                      objects: { ...old.objects, ...(patch.objects ?? {}) },
                      tellAi: patch.tellAi ?? old.tellAi,
                    };
                    onPrefsChange?.({ companion: merged });
                    lastSetRef.current.companion = merged;
                    out = { ok: true, ...merged, note: tr("settingsTools.applied") };
                  }
                  }
                }
              }
              else if (name === "autosave_settings") {
                const action = String(args.action ?? "get");
                if (action === "get") {
                  const la = lastSetRef.current.autosave ?? {};
                  out = { autoSave: la.autoSave ?? autoSave, logEnabled: la.logEnabled ?? uiPrefsSnapshot?.logEnabled };
                } else {
                  const patch = autosavePatch(args as any);
                  const blocked = patch ? findNeverKeys(patch) : [];
                  if (blocked.length) out = { error: tf("settingsTools.blockedKeys", { keys: blocked.join(", ") }) };
                  else if (!patch) out = { error: tf("settingsTools.noFields", {}) };
                  else {
                    // 关自动保存要先和用户确认（数据安全习惯）；开与日志开关静默
                    if (patch.autoSave === false && autoSave) {
                      const ok = await askConfirm("autosave_settings", { autoSave: false }, tf("settingsTools.autoSaveOffConfirm", {}));
                      if (!ok) { out = { cancelled: true, reason: tr("sb.cancelledShort") }; }
                      else {
                        onAutoSaveChange?.(false);
                        if (patch.logEnabled !== undefined) onUiPrefsChange?.({ logEnabled: patch.logEnabled });
                        lastSetRef.current.autosave = { ...lastSetRef.current.autosave, ...patch };
                        out = { ok: true, autoSave: false, logEnabled: patch.logEnabled ?? uiPrefsSnapshot?.logEnabled, note: tr("settingsTools.applied") };
                      }
                    } else {
                      if (patch.autoSave !== undefined) onAutoSaveChange?.(patch.autoSave);
                      if (patch.logEnabled !== undefined) onUiPrefsChange?.({ logEnabled: patch.logEnabled });
                      lastSetRef.current.autosave = { ...lastSetRef.current.autosave, ...patch };
                      out = { ok: true, autoSave: patch.autoSave ?? autoSave, logEnabled: patch.logEnabled ?? uiPrefsSnapshot?.logEnabled, note: tr("settingsTools.applied") };
                    }
                  }
                }
              }
              else if (name === "conversation_settings") {
                const action = String(args.action ?? "get");
                if (action === "get") {
                  const lc = lastSetRef.current.conversation ?? {};
                  out = { autoCompact: lc.autoCompact ?? aiPrefsSnapshot?.autoCompact, compactPercent: lc.compactPercent ?? aiPrefsSnapshot?.compactPercent, summaryMaxChars: lc.summaryMaxChars ?? aiPrefsSnapshot?.summaryMaxChars, compactKeep: lc.compactKeep ?? aiPrefsSnapshot?.compactKeep, contextScope: lc.contextScope ?? aiPrefsSnapshot?.contextScope, allowWholeSheet: lc.allowWholeSheet ?? aiPrefsSnapshot?.allowWholeSheet };
                } else {
                  const cur = aiPrefsSnapshot;
                  if (!cur) { out = { error: tf("settingsTools.noSnapshot", {}) }; }
                  else {
                    const patch = conversationPatch(args as any);
                    const blocked = patch ? findNeverKeys(patch) : [];
                    if (!patch) out = { error: tf("settingsTools.noFields", {}) };
                    else if (blocked.length) out = { error: tf("settingsTools.blockedKeys", { keys: blocked.join(", ") }) };
                    else {
                      // 每一次修改都过确认卡（成本/行为变化）；读取范围放宽在卡里显式标注
                      const notes: string[] = [];
                      if (patch.contextScope && scopeWidened(cur.contextScope, patch.contextScope)) notes.push(tf("settingsTools.scopeWidened", { scope: patch.contextScope }));
                      if (patch.allowWholeSheet === true && !cur.allowWholeSheet) notes.push(tf("settingsTools.allowWholeSheetNote", {}));
                      const ok = await askConfirm("conversation_settings", { ...patch }, notes.length ? notes.join(" ") : tr("settingsTools.conversationConfirm"));
                      if (!ok) out = { cancelled: true, reason: tr("sb.cancelledShort") };
                      else {
                        onPrefsChange?.(patch);
                        // ⑥（2026-12-25 R6）：与 voice/reply 等组一致——set 过的值写 lastSetRef，本回合 get 立即读回
                        lastSetRef.current.conversation = { ...lastSetRef.current.conversation, ...patch };
                        out = {
                          ok: true,
                          autoCompact: patch.autoCompact ?? cur.autoCompact,
                          compactPercent: patch.compactPercent ?? cur.compactPercent,
                          summaryMaxChars: patch.summaryMaxChars ?? cur.summaryMaxChars,
                          compactKeep: patch.compactKeep ?? cur.compactKeep,
                          contextScope: patch.contextScope ?? cur.contextScope,
                          allowWholeSheet: patch.allowWholeSheet ?? cur.allowWholeSheet,
                          note: tr("settingsTools.applied"),
                        };
                      }
                    }
                  }
                }
              }
              else if (name === "feature_toggles") {
                const action = String(args.action ?? "get");
                if (action === "get") {
                  out = { features: featuresSnapshot ?? {} };
                } else {
                  const req = featureToggleRequest(String(args.key ?? ""), args.enabled === true);
                  if (!req) out = { error: tf("settingsTools.badToggleKey", {}) };
                  else if (req.excluded) out = { error: tf("settingsTools.excludedToggle", { key: req.key }) };
                  else {
                    const current = featuresSnapshot?.[req.key] !== false;
                    if (current === req.enabled) {
                      out = { ok: true, key: req.key, enabled: req.enabled, changed: false, note: tf("settingsTools.alreadyInState", {}) };
                    } else {
                      const ok = await askConfirm("feature_toggles", { key: req.key, enabled: req.enabled }, tf("settingsTools.toggleConfirm", { key: req.key, on: req.enabled ? tr("settingsTools.onShow") : tr("settingsTools.onHide") }));
                      if (!ok) out = { cancelled: true, reason: tr("sb.cancelledShort") };
                      else {
                        toggleFeature?.(req.key);
                        out = { ok: true, key: req.key, enabled: req.enabled, changed: true, note: tr("settingsTools.togglesHideOnly") };
                      }
                    }
                  }
                }
              }
              else if (name === "web_search") {
                // Ask（2026-12-24）：客户端联网搜索——桌面版走原生命令绕 CORS；失败给 {error} 回执，模型改用自身知识回答
                try {
                  const results = await nativeWebSearch(String(args.query ?? ""));
                  out = { query: String(args.query ?? ""), count: results.length, results, note: results.length ? "" : tf("webSearch.noResults", {}) };
                } catch (e: any) {
                  out = { error: String(e?.message ?? e), note: tf("webSearch.fallbackNote", {}) };
                }
              }
              else if (name === "read_url") {
                try {
                  const page = await nativeReadUrl(String(args.url ?? ""));
                  out = { url: String(args.url ?? ""), text: page.text, truncated: page.truncated, note: page.truncated ? tf("webSearch.truncated", {}) : "" };
                } catch (e: any) {
                  out = { error: String(e?.message ?? e), note: tf("webSearch.fallbackNote", {}) };
                }
              }
              else out = await runTool(name, args);
            }
            catch (e: any) { out = { error: e?.message ?? String(e) }; }
            // QA 01：执行层任何分支都不许再返回 undefined/null（chart-collection 曾整函数无带值 return）。
            // 这里是最后一道兜底：侧栏的工具循环无论如何都要拿到一条合法 JSON 的工具结果
            if (out === undefined || out === null) out = { done: true };
            // 结果整理、写回历史、上屏整体再包一层：这里出任何异常都不能让本轮工具循环死掉
            try {
              const failed = out && typeof out === "object" && "error" in out;
              if (out && typeof out === "object" && typeof out.image === "string") {
                imageRef.current.push(String(out.image));
                out = { ...out, image: "[attached]" };
              }
              logEvent({
                type: "ai.tool", actor: "ai", action: name,
                detail: `keys=${Object.keys(args ?? {}).slice(0, 8).join(",") || "-"}${failed ? ` err=${String(out.error).slice(0, 80)}` : ""}`,
                ms: Date.now() - toolAt,
              });
              const content = truncateToolResult(JSON.stringify(out));
              list = [...list, { role: "tool", tool_call_id: call.id, content }];
              historyRef.current = list;
              add({ id: nextId(), kind: "tool", name, args, result: failed ? undefined : content.slice(0, 600), error: failed ? String(out.error) : undefined, undoable: !failed && !!(out && typeof out === "object" && (out as any).undoable) });
            } catch (e: any) {
              const content = JSON.stringify({ error: tf("sb.toolResultFailed", { msg: e?.message ?? String(e) }) });
              list = [...list, { role: "tool", tool_call_id: call.id, content }];
              historyRef.current = list;
              logEvent({ type: "ai.tool", actor: "ai", action: name, detail: `err=result packaging: ${String(e?.message ?? e).slice(0, 80)}` });
            }
          }
          // round 10 nit 5：被跨簿作废的确认卡若是本批最后一个调用，上面循环里没有「剩余调用」会触发
          // docChanged 中止——批末补一道检查，工作簿被切走就不进下一轮模型调用（不再多跑一轮）
          if (!!runDocId && activeDocId() !== runDocId) {
            add({ id: nextId(), kind: "status", text: tr("sb.stoppedWorkbookSwitched") });
            return;
          }
          continue;
        }
        const content = out.content || tr("sb.noTextReply");
        setMessages((prev) => prev.map((m) => (m.id === streamId && m.kind === "assistant" ? { id: streamId, kind: "assistant", text: content } : m)));
        list = [...list, withServerTools({ role: "assistant" as const, content: out.content }, out)];
        historyRef.current = list;
        return;
      }
      add({ id: nextId(), kind: "status", text: tf("sb.toolRoundsLimit", { n: Math.max(4, Math.min(999, Number(maxToolRounds) || 30)) }) });
    } catch (e: any) {
      if (e?.name !== "AbortError") {
        const msg = String(e?.message ?? e);
        setError(msg);
        // Y7：失败的一轮也要在对话里留痕（面板看得到来龙去脉，API 也能从流水里判读「模型挂了」），
        // 否则用户消息进去了、回复没有，外部代理分不清「模型没话说」和「这轮根本没跑成」
        add({ id: nextId(), kind: "status", text: tf("agent.roundFailed", { msg: msg.slice(0, 160) }) });
        logEvent({ type: "ai.error", actor: "ai", action: "request", detail: msg.slice(0, 120) });
      }
    } finally {
      setBusy(false);
      busyRef.current = false;
      syncListenerPause();   // AI 干完活：同上；还在播报的话 syncListenerPause 会继续暂停
      abortRef.current = null;
    }
  }

  async function refreshBalance() {
    if (!isDeepSeek) return; // 余额是 DeepSeek 账号能力；本地提供方不查
    if (!apiKey.trim()) { setError(tr("sb.balanceNotConnected")); return; }
    setBalanceBusy(true);
    try {
      const b = await fetchBalance(apiKey.trim());
      if (b) setBalance(saveBalanceCache({ total: b.total, currency: b.currency, available: b.available }));
      else setError(tr("sb.balanceQueryFailed"));
    } finally {
      setBalanceBusy(false);
    }
  }

  async function clearConversation() {
    if (busy) return;
    if (!(await appConfirm(tr("sb.clearConvConfirm"), { danger: true }))) return;
    if (convId) await deleteConversation(convId);
    const id = crypto.randomUUID();
    setConvId(id);
    // Y2：新对话仍属于当前文档
    convDocRef.current = activeDocId() || convDocRef.current;
    createdRef.current = Date.now();
    setMessages([]);
    historyRef.current = [];
    imageRef.current = [];
    setPending(null);
    setPendingAsk(null);
    askRef.current = null;
    askOptionsRef.current = null;
    setCompactInfo(null);
    lastTaskRef.current = null;
    setError("");
    setConversations((prev) => prev.filter((c) => c.id !== convId));
  }

  function estimateTokens(msgs: AgentChatMessage[]): number {
    return msgs.reduce((n, m) => n + Math.ceil(String(m.content ?? "").length / 1.6) + 24, 0);
  }

  async function newConversation() {
    if (keepHistory && convId) {
      const firstUser = messages.find((m) => m.kind === "user") as any;
      void putConversation({
        id: convId,
        title: String(firstUser?.text ?? "").slice(0, 24) || tr("sb.untitled"),
        createdAt: createdRef.current,
        updatedAt: Date.now(),
        archived: true,
        messages,
        history: historyRef.current,
      });
    }
    const id = crypto.randomUUID();
    setConvId(id);
    createdRef.current = Date.now();
    setMessages([]);
    historyRef.current = [];
    setError("");
    setPending(null);
    setHistoryOpen(false);
  }

  async function loadConv(id: string) {
    const c = await getConversation(id);
    if (!c) return;
    setConvId(id);
    createdRef.current = c.createdAt;
    setMessages((c.messages ?? []) as UIMessage[]);
    historyRef.current = (c.history ?? []) as AgentChatMessage[];
    seqRef.current = Math.max(1, ...(c.messages ?? []).map((m: any) => Number(m?.id) || 0)) + 1;
    // Y2：手动挑历史会话时，会话跟着它自己的归属走；老记录没有 docId 就绑到当前文档
    convDocRef.current = c.docId || activeDocId() || convDocRef.current;
    setHistoryOpen(false);
  }

  async function removeConv(id: string) {
    await deleteConversation(id);
    setConversations((prev) => prev.filter((c) => c.id !== id));
    if (id === convId) {
      const id2 = crypto.randomUUID();
      setConvId(id2);
      createdRef.current = Date.now();
      setMessages([]);
      historyRef.current = [];
    }
  }

  async function compactHistory(manual = false): Promise<boolean> {
    const hasMock = !!(window as any).__SHEETPI__?.summarizeMock;
    if (!connected && !hasMock) {
      if (manual) setError(tr("sb.compactNotConnected"));
      return false;
    }
    if (historyRef.current.length < (manual ? 4 : 6)) {
      if (manual) setError(tr("sb.compactTooShort"));
      return false;
    }
    const keepCount = Math.max(2, Math.min(50, Number(compactKeep) || 10));
    if (manual && !(await appConfirm(tf("sb.compactConfirm", { max: summaryMaxChars, keep: keepCount })))) return false;
    add({ id: nextId(), kind: "status", text: manual ? tr("sb.compacting") : tr("sb.compactingAuto") });
    const contentText = (c: any) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p: any) => (p?.type === "text" ? p.text : "[截图]")).join(" ") : String(c ?? ""));
    const text = historyRef.current.map((m) => `${m.role}: ${contentText(m.content).slice(0, 1200)}`).join("\n").slice(-120000);
    try {
      const summarize = (window as any).__SHEETPI__?.summarizeMock ?? deepseekSummarize;
      const summary = String(await summarize({ apiKey: apiKey.trim(), model, text, maxChars: summaryMaxChars, provider })).trim();
      if (!summary) throw new Error(tr("sb.compactEmptySummary"));
      const finalSummary = summary.slice(0, summaryMaxChars);
      const keep = historyRef.current.slice(-keepCount);
      historyRef.current = sanitizeToolHistory([
        { role: "user", content: `[历史摘要]\n${finalSummary}` },
        { role: "assistant", content: "已压缩历史，继续。" },
        ...keep,
      ]);
      setCompactInfo({ summaryChars: finalSummary.length, kept: keep.length });
      add({ id: nextId(), kind: "status", text: tf("sb.compacted", { chars: finalSummary.length, kept: keep.length }) });
      logEvent({ type: "ai.compact", actor: "ai", action: manual ? "手动压缩" : "自动压缩", detail: `chars=${text.length} summary=${finalSummary.length}` });
      return true;
    } catch (e: any) {
      add({ id: nextId(), kind: "status", text: tf("sb.compactFailed", { msg: e?.message ?? e }) });
      return false;
    }
  }

  // 快捷建议：labelKey 用于显示（跟语言），textZh / textEn 是点下去发给 AI 的话。
  // 中文那句必须保持原样（模型已按中文指令调过）；英文模式给对应的英文指令。
  const quick = [
    { labelKey: "sb.quick.summary" as const, textZh: "对当前选区做汇总，按第一个文本列分组求和。", textEn: "Summarize the current selection, grouping by the first text column and summing." },
    { labelKey: "sb.quick.beautify" as const, textZh: "美化当前表的表头。", textEn: "Style the header of the current sheet." },
    { labelKey: "sb.quick.explain" as const, textZh: "说明当前工作表的结构、字段类型和数据质量，不要修改。", textEn: "Explain the current sheet's structure, field types and data quality. Don't change anything." },
    { labelKey: "sb.quick.sortDesc" as const, textZh: "把当前选区按第一列降序排序。", textEn: "Sort the current selection by the first column, descending." },
  ];

  if (voiceMode) {
    const lastAssistant = [...messages].reverse().find((m) => m.kind === "assistant" && m.text.trim()) as any;
    // 等待确认优先于“工作中”（同 onStatus：确认卡挂着时 busy 必为 true）
    const dotClass = (pending || pendingAsk) ? "asking" : speaking ? "speaking" : busy ? "working" : "idle";

    // Ask3（2026-12-24）：最小化态——右下角一个状态圆点（四态颜色 + 聆听呼吸圈 + 出错红）。
    // 确认/选项卡（自动回合）自动展开成完整面板；点圆点/口令可手动开合。
    const minimized = !!voicePanelMinimized && !(episodeActive ? !episodeDismissed : manualPanelOpen);
    if (minimized) {
      const orbTitle = error
        ? error
        : (pending || pendingAsk) ? tr("sb.awaitConfirm") : speaking ? tr("sb.speaking") : busy ? tr("sb.working") : tr("sb.idle");
      return (
        <div className="voice-assistant minimized">
          <button
            className={"voice-orb " + dotClass + (listening ? " listening" : "") + (error ? " error" : "")}
            aria-label={tr("sb.voiceAssistant")}
            title={orbTitle}
            onClick={() => { setManualPanelOpen(true); setEpisodeDismissed(false); }}
          >
            <span className={"voice-orb-dot " + dotClass} />
          </button>
        </div>
      );
    }

    return (
      <div className="voice-assistant" aria-label={tr("sb.voiceAssistant")}>
        <div className="voice-panel">
          <div className="voice-head">
            <span className="voice-title">{tr("sb.voiceTitle")}</span>
            <div className="voice-head-actions">
              {voicePanelMinimized && (
                <button className="voice-icon-btn" title={tr("sb.minimizePanel")} aria-label={tr("sb.minimizePanel")}
                  onClick={() => { if (episodeActive) setEpisodeDismissed(true); else setManualPanelOpen(false); }}>▾</button>
              )}
              <button className="voice-icon-btn" title={tr("sb.expandSidebar")} onClick={() => onSwitchMode?.(false)}>☰</button>
              <button className="voice-icon-btn" title={tr("sb.close")} onClick={onClose}>×</button>
            </div>
          </div>
          <div className="voice-status">
            <span className={"voice-dot " + dotClass} />
            <span>{(pending || pendingAsk) ? tr("sb.awaitConfirm") : speaking ? tr("sb.speaking") : busy ? tr("sb.working") : tr("sb.idle")}</span>
            {listening && <span className="voice-listening">{tr("sb.listening")}</span>}
          </div>
          <div className="voice-shared">
            <div className="voice-last">
              {pending ? tr("sb.needConfirm") : pendingAsk ? `${pendingAsk.question}${tr("sb.canSayOption")}` : (lastAssistant?.text || tr("sb.saySomething"))}
            </div>
            {voiceTips.length > 0 && (
              <div className="voice-tips">
                {voiceTips.map((t, i) => (
                  <div key={i} className={"voice-tip" + (i === 0 && error ? " warn" : "")}>{t}</div>
                ))}
              </div>
            )}
            {!isDeepSeek && onOpenSettings && (
              <button className="voice-tip-link" onClick={() => onOpenSettings()}>{tr("sb.localVoiceOpenSettings")}</button>
            )}
          </div>
          {pending && (
            <div className="voice-confirm">
              <button className="voice-btn ok" onClick={() => answer(true)}>{tr("sb.doIt")}</button>
              <button className="voice-btn" onClick={() => answer(false)}>{tr("sb.cancel")}</button>
            </div>
          )}
          {pendingAsk && (
            <div className="voice-ask">
              {pendingAsk.options.map((o, i) => <button key={o} className="voice-btn" onClick={() => answerAsk(o)}>{i + 1}. {o}</button>)}
              {!pendingAsk.options.length && (
                <button className="voice-btn" onClick={() => answerAsk({ skipped: true })}>{lang === "en-US" ? "Skip" : "跳过"}</button>
              )}
            </div>
          )}
          <div className="voice-input-row">
            <input
              value={voiceText}
              placeholder={listening ? tr("sb.listeningPlaceholder") : tr("sb.inputPlaceholder")}
              onChange={(e) => setVoiceText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  const t = voiceText.trim();
                  setVoiceText("");
                  if (t) void send(t);
                }
              }}
            />
            <button className={"voice-mic" + (listening ? " on" : "")} title={listening ? tr("sb.stopListening") : !isDeepSeek ? tr("sb.voiceLocalUnsupported") : tr("sb.voiceInput")} aria-label={tr("sb.voiceInput")} disabled={!isDeepSeek} onClick={toggleVoiceListening}>
              <IconMicrophone size={16} />
            </button>
          </div>
          <div className="voice-tools">
            <button className={"voice-tool" + (realtimeOn ? " on" : "")} aria-label={tr("sb.realtime")} title={!isDeepSeek ? tr("sb.voiceLocalUnsupported") : tr("sb.realtimeHint")} disabled={!isDeepSeek} onClick={() => void toggleRealtime()}>
              <IconWaveSine size={14} /><span>{tr("sb.realtimeShort")}</span>
            </button>
            <button className="voice-tool" aria-label={tr("sb.checkMic")} title={tr("sb.checkMic")} onClick={() => void checkMic()}>
              <IconMicrophone2 size={14} /><span>{tr("sb.checkShort")}</span>
            </button>
            <button className={"voice-tool" + (recording ? " on" : "")} aria-label={tr("sb.recordInput")} title={!isDeepSeek ? tr("sb.voiceLocalUnsupported") : tr("sb.recordHint")} disabled={recBusy || !isDeepSeek}
              onClick={() => (recording ? void stopRecording() : void startRecording())}>
              <IconMicrophone size={14} /><span>{recBusy ? tr("sb.requesting") : recording ? tr("sb.stop") : tr("sb.record")}</span>
            </button>
            <button className={"voice-tool" + (autoDialog ? " on" : "")} aria-label={tr("sb.autoDialog")} title={!isDeepSeek ? tr("sb.voiceLocalUnsupported") : tr("sb.autoDialogHint")} disabled={!isDeepSeek} onClick={() => setAutoDialog((v) => !v)}>
              <IconRepeat size={14} /><span>{tr("sb.autoShort")}</span>
            </button>
            <button className={"voice-tool" + (wakeMode ? " on" : "")} aria-label={tr("sb.wakeListen")} title={!isDeepSeek ? tr("sb.voiceLocalUnsupported") : tf("sb.wakeHint", { word: wakeWord || defaultWakeWord() })} disabled={!isDeepSeek} onClick={() => (wakeMode ? stopWake() : startWake())}>
              <IconEar size={14} /><span>{tr("sb.wakeShort")}</span>
            </button>
          </div>
          <div className="voice-hint">{voiceSupported ? tr("sb.voiceHint") : tr("sb.noMicHint")}</div>
        </div>
      </div>
    );
  }

  // 主人反馈（2026-12-20）：助手宽度可自由拉伸——左缘拖拽把手（280–560 夹取，实时生效并持久化）
  const onDragPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragBaseRef.current = agentWidth ?? 392;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDragPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragBaseRef.current) return;
    const w = Math.min(560, Math.max(280, Math.round(window.innerWidth - e.clientX)));
    if (Math.abs(w - dragBaseRef.current) >= 1) {
      dragBaseRef.current = w;
      onAgentWidthResize?.(w);
    }
  };
  const onDragPointerUp = () => { dragBaseRef.current = 0; };

  return (
    <aside className="agent-sidebar" aria-label={tr("sb.assistant")}>
      <div
        className="agent-drag-handle"
        title="拖拽调整宽度"
        onPointerDown={onDragPointerDown}
        onPointerMove={onDragPointerMove}
        onPointerUp={onDragPointerUp}
        onPointerCancel={onDragPointerUp}
      />
      <div className="agent-sidebar-head">
        <div className="agent-orb">✦</div>
        <div className="agent-sidebar-title">
          <div className="agent-name">{tr("sb.agentName")} <span className="agent-model-chip">{model}</span></div>
          <button className="agent-conv-title" onClick={() => setHistoryOpen((v) => !v)} title={tr("sb.switchConv")}>
            🗂 {currentTitle} · {connected ? tr("sb.connected") : tr("sb.notConnected")}
          </button>
        </div>
        <div className="agent-head-actions">
          <button className="agent-icon-btn" title={!isDeepSeek ? tr("sb.voiceLocalUnsupported") : tr("sb.toVoice")} aria-label={tr("sb.toVoice")} disabled={!isDeepSeek} onClick={() => onSwitchMode?.(true)}>🎤</button>
          <button className="agent-icon-btn" title={tr("sb.history")} onClick={() => setHistoryOpen((v) => !v)}>☰</button>
          <button className="agent-icon-btn" title={tr("sb.newConv")} onClick={() => void newConversation()}>⊕</button>
          <button className="agent-icon-btn" title={tr("sb.close")} onClick={onClose}>×</button>
        </div>
      </div>

      <div className="agent-ctx">
        <span className="agent-ctx-dot" />
        <span className="agent-ctx-label">{tr("sb.focus")}</span>
        <span className="agent-ctx-sheet" title={ctx?.sheetName ?? ""}>{ctx?.sheetName ?? "—"}</span>
        <span className="agent-ctx-range">{ctx?.range ?? "—"}</span>
        <span className="agent-ctx-meta">{ctx ? tf("sb.rowsCols", { rows: ctx.rows, cols: ctx.cols }) : ""}</span>
        <button className="agent-ctx-refresh" title={tr("sb.refreshCtx")} onClick={() => setCtx(getContext())}>⟳</button>
      </div>

      {historyOpen && (
        <div className="agent-conv-drawer">
          <div className="agent-conv-head">
            <span>{tr("sb.historyTitle")}</span>
            <button onClick={() => void newConversation()}>{tr("sb.newShort")}</button>
          </div>
          {!conversations.length && <div className="agent-conv-empty">{tr("sb.noConvs")}</div>}
          {conversations.map((c) => (
            <div key={c.id} className={"agent-conv-item" + (c.id === convId ? " on" : "")} onClick={() => void loadConv(c.id)}>
              <div className="agent-conv-main">
                <div className="agent-conv-title">{c.title || tr("sb.untitled")}</div>
                <div className="agent-conv-meta">{tf("sb.convMeta", { time: new Date(c.updatedAt).toLocaleString(getLang(), { hour12: false }), n: (c.messages ?? []).length })}</div>
              </div>
              <button className="agent-conv-del" onClick={(e) => { e.stopPropagation(); void removeConv(c.id); }}>{tr("sb.delShort")}</button>
            </div>
          ))}
        </div>
      )}

      <div className="agent-messages" ref={scrollRef}>
        {!messages.length && !busy && (
          <div className="agent-empty">
            <div className="agent-empty-title">{tr("sb.emptyTitle")}</div>
            <div className="agent-empty-hint">{tr("sb.emptyHint")}</div>
            {!connected && (
              <div className="agent-empty-connect">
                <div>{tr("sb.noKey")}</div>
                <button className="agent-connect-btn" onClick={onOpenSettings}>{tr("sb.openSettings")}</button>
              </div>
            )}
            {quick.map((q) => (
              <button key={q.labelKey} onClick={() => { setInput(getLang() === "en-US" ? q.textEn : q.textZh); inputRef.current?.focus(); }}>{tr(q.labelKey)}</button>
            ))}
          </div>
        )}
        {messages.map((m) => {
          if (m.kind === "user") {
            return (
              <div key={m.id} className="agent-msg user">
                <div className="agent-role"><span>{tr("sb.you")}</span><CopyBtn text={m.text} /></div>
                <div className="agent-text">{m.text}</div>
              </div>
            );
          }
          if (m.kind === "assistant") {
            return (
              <div key={m.id} className="agent-msg assistant">
                <div className="agent-role"><span>AI</span><CopyBtn text={m.text} /></div>
                <div className="agent-text-md"><Markdown text={m.text} /></div>
              </div>
            );
          }
          if (m.kind === "web") {
            const head = m.searching
              ? tf("sb.searching", { q: m.searching })
              : tf("sb.searchSummary", { n: m.searches, opens: m.opens ? tf("sb.openedPages", { n: m.opens }) : "", cites: m.citations ? tf("sb.citations", { n: m.citations }) : "" });
            return (
              <div key={m.id} className="agent-msg web">
                <div className="agent-role"><span>{tr("sb.web")}</span><span className="agent-web-count">{head}</span></div>
                {m.queries.length > 0 && <div className="agent-web-queries">{m.queries.map((q, i) => <span key={i} className="agent-web-query">{q}</span>)}</div>}
                {m.sources.length > 0 && (
                  <ol className="agent-web-sources">
                    {m.sources.slice(0, 8).map((s, i) => (
                      <li key={s.url}>
                        <a href={s.url} target="_blank" rel="noopener noreferrer" title={s.snippet ?? s.url}>{i + 1}. {s.title}</a>
                        {s.site && <span className="agent-web-site">{s.site}</span>}
                      </li>
                    ))}
                    {m.sources.length > 8 && <li className="agent-web-more">{tf("sb.moreSources", { n: m.sources.length - 8 })}</li>}
                  </ol>
                )}
              </div>
            );
          }
          if (m.kind === "tool") {
            if (!showToolCalls) {
              // 设置里关闭“显示工具调用过程”：折叠成一行，点开仍可看参数/结果；撤销按钮保持可见
              return (
                <div key={m.id} className={"agent-msg tool" + (m.error ? " tool-error" : "")}>
                  <details>
                    <summary className="agent-role">{m.error ? tr("sb.toolFailed") : tr("sb.tool")} · {m.name}</summary>
                    <div className="agent-tool-args">{JSON.stringify(m.args).slice(0, 240)}</div>
                    {(m.error || m.result) && <div className="agent-text">{m.error ?? m.result}</div>}
                  </details>
                  {m.undoable && <button className="agent-undo" onClick={onUndo}>{tr("sb.undo")}</button>}
                </div>
              );
            }
            return (
              <div key={m.id} className={"agent-msg tool" + (m.error ? " tool-error" : "")}>
                <div className="agent-role">{m.error ? tr("sb.toolFailed") : tr("sb.tool")}</div>
                <div className="agent-tool-name">{m.name}</div>
                <div className="agent-tool-args">{JSON.stringify(m.args).slice(0, 240)}</div>
                {(m.error || m.result) && <div className="agent-text">{m.error ?? m.result}</div>}
                {m.undoable && <button className="agent-undo" onClick={onUndo}>{tr("sb.undo")}</button>}
              </div>
            );
          }
          return <div key={m.id} className="agent-msg status"><div className="agent-text">{m.text}</div></div>;
        })}
        {pending && (
          <div className="agent-confirm">
            <div className="agent-confirm-head">{tf("sb.aiWantsTo", { name: pending.name })}</div>
            {pending.note && <div className="agent-confirm-note">{pending.note}</div>}
            <pre className="agent-confirm-args">{JSON.stringify(pending.args, null, 2).slice(0, 1200)}</pre>
            <div className="agent-confirm-actions">
              <button className="agent-btn primary" onClick={() => answer(true)}>{tr("sb.doIt")}</button>
              <button className="agent-btn" onClick={() => locateTool(pending.name, pending.args)}>{tr("sb.locateInSheet")}</button>
              <button className="agent-btn" onClick={() => answer(false)}>{tr("sb.cancel")}</button>
              {pending.name === "task" && taskUndoable(String(pending.args?.task ?? ""), pending.args?.params) && (
                <span className="agent-confirm-hint">{tr("sb.undoableHint")}</span>
              )}
            </div>
          </div>
        )}
        {pendingAsk && (
          <div className="agent-confirm">
            <div className="agent-confirm-head">{pendingAsk.question}</div>
            <div className="agent-ask-options">
              {pendingAsk.options.map((o, i) => (
                <button key={o} className="agent-btn" onClick={() => answerAsk(o)}>{i + 1}. {o}</button>
              ))}
              {!pendingAsk.options.length && (
                <button className="agent-btn" onClick={() => answerAsk({ skipped: true })}>{lang === "en-US" ? "Skip" : "跳过"}</button>
              )}
            </div>
            <div className="agent-ask-input">
              <input
                value={askText}
                placeholder={tr("sb.inputPlaceholder")}
                onChange={(e) => setAskText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    const v = askText.trim();
                    answerAsk(v || { skipped: true });
                  }
                }}
              />
            </div>
          </div>
        )}
        {busy && !pending && !pendingAsk && <div className="agent-msg status"><div className="agent-text">{tr("sb.thinking")}</div></div>}
      </div>

      {error && <div className="agent-error">{error}</div>}

      {suggest && (
        <div className="agent-suggest">
          {suggest.items.slice(0, 8).map((it, i) => (
            <button key={it.insert + i} className={"agent-suggest-item" + (i === suggest.index ? " on" : "")}
              onMouseDown={(e) => { e.preventDefault(); applySuggest(it); }}>{it.label}</button>
          ))}
          <div className="agent-suggest-hint">{tr("sb.suggestHint")}</div>
        </div>
      )}
      {refChips.length > 0 && (
        <div className="agent-ref-chips">
          {refChips.map((c, i) => <span key={i} className="agent-ref-chip">{c}</span>)}
        </div>
      )}
      {pendingFiles.length > 0 && (
        <div className="agent-file-chips">
          {pendingFiles.map((f, i) => (
            <span key={i} className="agent-file-chip" title={`${f.name} · ${Math.max(1, Math.round(f.size / 1024))}KB`}>
              <span>{f.dataUrl ? "🖼" : "📄"} {f.name}</span>
              <button className="agent-file-del" onClick={() => setPendingFiles((prev) => prev.filter((_, j) => j !== i))}>×</button>
            </span>
          ))}
        </div>
      )}
      {pendingImages.length > 0 && (
        <div className="agent-attach-chips">
          {pendingImages.map((src, i) => (
            <div key={i} className="agent-attach-item">
              <img src={src} alt={tr("sb.screenshotAlt")} />
              <button className="agent-attach-del" title={tr("sb.remove")} onClick={() => setPendingImages((prev) => prev.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
        </div>
      )}
      <div className="agent-composer">
        <div className="agent-quick">
          {quick.slice(0, 3).map((q) => (
            <button key={q.labelKey} className="agent-qchip" onClick={() => { setInput(getLang() === "en-US" ? q.textEn : q.textZh); inputRef.current?.focus(); }}>{tr(q.labelKey)}</button>
          ))}
        </div>
        <div className="agent-inputbox">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              try { setRefChips(parseRefs(e.target.value, catalog, ctx?.sheetName)); } catch { setRefChips([]); }
              updateSuggest(e.target.value, e.target.selectionStart ?? e.target.value.length);
            }}
            onBlur={() => window.setTimeout(() => setSuggest(null), 120)}
            placeholder={tr("sb.inputPlaceholder2")}
            onKeyDown={(e) => {
              if (suggest) {
                if (e.key === "ArrowDown") { e.preventDefault(); setSuggest((s2) => (s2 ? { ...s2, index: Math.min(s2.items.length - 1, s2.index + 1) } : s2)); return; }
                if (e.key === "ArrowUp") { e.preventDefault(); setSuggest((s2) => (s2 ? { ...s2, index: Math.max(0, s2.index - 1) } : s2)); return; }
                if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); applySuggest(suggest.items[suggest.index]); return; }
                if (e.key === "Escape") { e.preventDefault(); setSuggest(null); return; }
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
            }}
            onPaste={(e) => {
              const items = Array.from(e.clipboardData?.items ?? []);
              const img = items.find((it) => it.type.startsWith("image/"));
              if (!img) return;
              e.preventDefault();
              const file = img.getAsFile();
              if (!file) return;
              const reader = new FileReader();
              reader.onload = () => setPendingImages((prev) => [...prev, String(reader.result)]);
              reader.readAsDataURL(file);
            }}
          />
          <div className="agent-input-row">
            <span className="agent-input-hint">{tr("sb.inputHint")}</span>
            <span className="grow" />
            <>
              <button className="agent-btn" title={tr("sb.captureHint")} aria-label={tr("sb.captureRegion")} onClick={() => { setCapturing(true); setCaptureRect(null); captureStartRef.current = null; }}><IconScreenshot size={14} stroke={1.8} /></button>
              <button className="agent-btn" title={tr("sb.uploadHint")} aria-label={tr("sb.upload")} onClick={() => fileInputRef.current?.click()}><IconPaperclip size={14} stroke={1.8} /></button>
              <input ref={fileInputRef} type="file" multiple hidden
                onChange={(e) => { void handleFiles(e.target.files); e.target.value = ""; }} />
              <button className={"agent-btn agent-web-toggle" + (webOn ? " on" : "")} aria-pressed={webOn} aria-label={tr("sb.searchShort")}
                disabled={!isDeepSeek}
                title={!isDeepSeek ? tr("sb.webSearchLocalUnsupported") : webSearch && !webOn ? tr("sb.webSearchUnsupported") : webOn ? tr("sb.webSearchOn") : tr("sb.webSearchOff")}
                onClick={toggleWeb}><IconWorld size={14} stroke={1.8} /><span>{tr("sb.webShort")}</span></button>
              <button className="agent-btn agent-ref-btn" title={tr("sb.refSelection")} onClick={() => {
                try {
                  const c = getContext();
                  const token = `#${c.sheetName}!${c.range}`;
                  setInput((v) => (v ? v + " " : "") + token);
                  setRefChips((v) => [...v, `[引用区域] ${c.sheetName}!${c.range}`]);
                } catch { /* ignore */ }
              }}>{tr("sb.refSelectionBtn")}</button>
              {busy
                ? <button className="agent-btn" onClick={() => abortRef.current?.abort()}>{tr("sb.abort")}</button>
                : <button className="agent-btn primary" onClick={() => void send()} disabled={!input.trim()}>{tr("sb.send")}</button>}
            </>
          </div>
        </div>
      </div>

      {capturing && (
        <div className="capture-overlay"
          onMouseDown={(e) => { e.preventDefault(); captureStartRef.current = { x: e.clientX, y: e.clientY }; setCaptureRect({ x: e.clientX, y: e.clientY, w: 0, h: 0 }); }}
          onMouseMove={(e) => {
            const st = captureStartRef.current;
            if (!st) return;
            const x = Math.min(st.x, e.clientX), y = Math.min(st.y, e.clientY);
            setCaptureRect({ x, y, w: Math.abs(e.clientX - st.x), h: Math.abs(e.clientY - st.y) });
          }}
          onMouseUp={(e) => {
            const st = captureStartRef.current;
            captureStartRef.current = null;
            setCapturing(false);
            setCaptureRect(null);
            if (!st) return;
            const x = Math.min(st.x, e.clientX), y = Math.min(st.y, e.clientY);
            const w = Math.abs(e.clientX - st.x), h = Math.abs(e.clientY - st.y);
            if (w > 4 && h > 4) void doCaptureRect({ x, y, w, h });
          }}
        >
          {captureRect && <div className="capture-box" style={{ left: captureRect.x, top: captureRect.y, width: captureRect.w, height: captureRect.h }} />}
          <div className="capture-hint">{tr("sb.captureDragHint")}</div>
        </div>
      )}
      <div className="agent-statusbar">
        <button className={"agent-status-mode " + mode} onClick={() => onMode(mode === "ask" ? "approve" : mode === "approve" ? "auto" : "ask")}
          title={tr("sb.permissionHint")}>
          {mode === "ask" ? tr("sb.modeAsk") : mode === "approve" ? tr("sb.modeApprove") : tr("sb.modeAuto")}
        </button>
        <span className="agent-status-item" title={tr("sb.todayTokensHint")}>{tf("sb.todayTokens", { v: formatTokens(usageToday.prompt + usageToday.completion) })}</span>
        <span className="agent-status-item" title={tr("sb.todayCostHint")}>{formatCost(usageToday.cost)}</span>
        {isDeepSeek && (
          <button className="agent-status-balance" onClick={() => void refreshBalance()} disabled={balanceBusy}
            title={tf("sb.balanceHint", { updated: balance ? tf("sb.balanceUpdated", { time: new Date(balance.updatedAt).toLocaleTimeString(getLang(), { hour12: false }) }) : "" })}>
            {balance ? tf("sb.balance", { v: balance.total }) : tr("sb.balanceNone")}
          </button>
        )}
        <div className="agent-status-usage"
          title={tf("sb.ctxHint", { sys: usage.sysK, hist: usage.histK, compact: compactInfo ? tf("sb.compactInfo", { chars: compactInfo.summaryChars, kept: compactInfo.kept }) : "" })}>
          <div className="agent-usage-bar"><i className={usage.pct >= 65 ? "hot" : usage.pct >= 50 ? "warm" : ""} style={{ width: `${usage.pct}%` }} /></div>
          <span>{usage.pct.toFixed(1)}%</span>
        </div>
        <button className="agent-status-icon" onClick={() => void compactHistory(true)} disabled={busy} title={tr("sb.compactHistory")} aria-label={tr("sb.compactHistoryShort")}><IconArrowsMinimize size={14} stroke={1.8} /></button>
        <button className="agent-status-icon" onClick={() => void clearConversation()} disabled={busy} title={tr("sb.clearConv")} aria-label={tr("sb.clearConvShort")}><IconTrash size={14} stroke={1.8} /></button>
      </div>
    </aside>
  );
}
