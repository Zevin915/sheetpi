import { getLang } from "./i18n";
/**
 * AI 偏好（账号、模型、交互、上下文、隐私）。
 *
 * 存放：localStorage（不含 Key；Key 由 keystore 单独加密保存）。
 * 用途：设置页读写 + 注入 system prompt（回答风格/语言/确认级别）。
 * 迁移：首次加载读取旧键 sheetpi.agent.model / mode / remember，之后以本结构为准。
 */
export type AiConfirmMode = "confirm" | "danger" | "silent";
export type PermissionMode = "ask" | "approve" | "auto";
export type AiReplyStyle = "concise" | "detailed";
export type AiLanguage = "auto" | "zh" | "en";
export type AiContextScope = "selection" | "focus" | "sheet";

export interface AiPrefs {
  /** 偏好结构版本，用于迁移 */
  __v?: number;
  /** AI 入口是否显示（顶栏 AI/结构） */
  enabled: boolean;
  /** 提供方：DeepSeek 云端 / OpenAI 兼容本地服务 */
  provider: "deepseek" | "openai";
  model: string;
  /** 本地 OpenAI 兼容服务的根地址（如 http://127.0.0.1:8901/v1） */
  localBaseUrl: string;
  /** 本地模型名（如 local/qwen4） */
  localModel: string;
  /** 本地模型是否支持视觉（带 mmproj）；关闭后不向它提供截图/看图工具 */
  localVision: boolean;
  /** 权限模式：ask=问答只读 / approve=审批 / auto=自主 */
  permissionMode: PermissionMode;
  /** @deprecated 旧字段，仅迁移用 */
  confirmMode: AiConfirmMode;
  rememberKey: boolean;
  /** 本地显示名（不做账号注册） */
  nickname: string;
  /** 头像色相 0–360 */
  avatarHue: number;
  replyStyle: AiReplyStyle;
  language: AiLanguage;
  showToolCalls: boolean;
  /** 默认操作域：选区 / 焦点表 / 整表 */
  contextScope: AiContextScope;
  /** 允许 AI 读取整表（大表仍受工具上限约束） */
  allowWholeSheet: boolean;
  /** 关闭侧栏后是否保留对话（sessionStorage） */
  keepHistory: boolean;
  /** 联网搜索：在对话请求里打开 DeepSeek 服务端的联网搜索和阅读链接（模型自己决定什么时候用；仅 deepseek-flash 支持）。
   *  后加的字段：旧存档里没有，按关闭处理 */
  webSearch?: boolean;
  /** 自动压缩历史（达到阈值时摘要旧消息） */
  autoCompact: boolean;
  /** 压缩阈值：上下文窗口百分比 */
  compactPercent: number;
  /** 压缩摘要字数上限 */
  summaryMaxChars: number;
  /** 语音唤醒词（默认“呱呱”，可在设置修改） */
  wakeWord: string;
  /** 语音声音名称（空=自动选中文自然声音） */
  voiceName: string;
  /** 语速 0.6–1.4（设置页滑条范围） */
  voiceRate: number;
  /** 音调 0.7–1.3（设置页滑条范围） */
  voicePitch: number;
  /** DeepSeek TTS 音色：stella 女声 / tide 男声 */
  ttsVoice: "stella" | "tide";
  /** 语音识别敏感度：high 轻声也收 / standard 标准 / low 过滤远处与环境声 */
  voiceSensitivity: "high" | "standard" | "low";
  /** 语音面板最小化（右下角只显示状态圆点；确认/选项卡出现时自动展开） */
  voicePanelMinimized: boolean;
  /** 实时对话需要先叫唤醒词（人多/嘈杂不误触发；只影响实时模式） */
  realtimeRequireWake: boolean;
  /** 单次任务工具轮数上限 */
  maxToolRounds: number;
  /** 压缩后保留的最近消息条数 */
  compactKeep: number;
  /** 用户追加指令，拼进系统提示词（≤500 字） */
  customInstructions: string;
  /** AI 伴随：鼠标停着不动时，在对象旁给一排可点的建议 */
  companion: CompanionPrefs;
  /** 助手侧栏宽度（px，280–560；设置预设或拖左缘调整） */
  agentWidthPx: number;
  /** 语音唤醒词的“同音写法”：模型生成一次后存下来（语音识别偶尔会把唤醒词写错），同一个唤醒词不重复请求 */
  wakeVariants?: { word: string; list: string[] };
}

/** AI 伴随的触发时机：关 / 立即 / 停留 2 秒 / 停留 5 秒 */
export type CompanionTrigger = "off" | "instant" | "2s" | "5s";
/** AI 伴随能识别的对象 */
export type CompanionKind = "chart" | "image" | "page" | "range" | "header" | "button";
export interface CompanionPrefs {
  trigger: CompanionTrigger;
  /** 对哪些对象生效 */
  objects: Record<CompanionKind, boolean>;
  /** 把停留位置写进 AI 的环境上下文（关了浮条照常出现，只是不告诉 AI） */
  tellAi: boolean;
}

/** 默认：停留 2 秒、全部对象、告诉 AI */
export const DEFAULT_COMPANION: CompanionPrefs = {
  trigger: "2s",
  objects: { chart: true, image: true, page: true, range: true, header: true, button: true },
  tellAi: true,
};

const LS_KEY = "sheetpi.ai.prefs.v1";

export const DEFAULT_AI_PREFS: AiPrefs = {
  enabled: true,
  provider: "deepseek",
  model: "deepseek-flash",
  localBaseUrl: "http://127.0.0.1:8901/v1",
  localModel: "local/qwen4",
  localVision: true,
  permissionMode: "auto",
  confirmMode: "danger",
  rememberKey: true,
  nickname: "我",
  avatarHue: 222,
  replyStyle: "concise",
  language: "auto",
  showToolCalls: true,
  contextScope: "selection",
  allowWholeSheet: false,
  agentWidthPx: 392,
  keepHistory: true,
  webSearch: false,
  autoCompact: true,
  compactPercent: 65,
  summaryMaxChars: 3000,
  wakeWord: "",             // 空 = 按当前语言取默认（中文「呱呱」/ 英文 "Hey Pi"），见 defaultWakeWord()
  voiceName: "",
  voiceRate: 1,
  voicePitch: 1,
  ttsVoice: "stella",
  voiceSensitivity: "standard",
  voicePanelMinimized: true,
  realtimeRequireWake: false,
  maxToolRounds: 30,
  compactKeep: 10,
  customInstructions: "",
  companion: DEFAULT_COMPANION,
  __v: 5,
};

/** 当前语言的默认唤醒词：中文「呱呱」（两个叠字，中文 ASR 容易听准），英文 "Hey Pi"。 */
export function defaultWakeWord(): string {
  return getLang() === "en-US" ? "Hey Pi" : "呱呱";
}

export function loadAiPrefs(): AiPrefs {
  let prefs: AiPrefs = { ...DEFAULT_AI_PREFS };
  let stored: any = null;
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) { stored = JSON.parse(raw); prefs = { ...prefs, ...stored }; }
  } catch { /* ignore */ }
  // 没存过唤醒词（或存了空串）就用当前语言的默认值；老用户存过的值原样保留
  if (!String(prefs.wakeWord ?? "").trim()) prefs.wakeWord = defaultWakeWord();
  // 联网搜索是后加的字段：旧存档里没有、或者存了非布尔的值，一律按关闭处理
  prefs.webSearch = prefs.webSearch === true;
  // 本地提供方是后加字段：老存档默认 DeepSeek；空地址/模型回到默认值。
  // 不认识的 provider 值（含已移除的 "zhipu"）一律回落 DeepSeek，残留的 zhipu* 字段不影响读取
  prefs.provider = prefs.provider === "openai" ? "openai" : "deepseek";
  prefs.localBaseUrl = String(prefs.localBaseUrl ?? "").trim() || DEFAULT_AI_PREFS.localBaseUrl;
  prefs.localModel = String(prefs.localModel ?? "").trim() || DEFAULT_AI_PREFS.localModel;
  prefs.localVision = prefs.localVision !== false;
  // 语音面板最小化是后加字段：旧存档缺省=开启（新默认）；存过 false 的尊重用户选择
  prefs.voicePanelMinimized = prefs.voicePanelMinimized !== false;
  // 实时对话唤醒门控是后加字段：旧存档缺省=关（保持现状）
  prefs.realtimeRequireWake = prefs.realtimeRequireWake === true;
  // 助手栏宽度是后加字段：非法/缺省回到 392（宽），夹取 280–560
  {
    const w = Number(prefs.agentWidthPx);
    prefs.agentWidthPx = Number.isFinite(w) && w > 0 ? Math.min(560, Math.max(280, Math.round(w))) : DEFAULT_AI_PREFS.agentWidthPx;
  }
  // AI 伴随是后加的字段：旧存档里没有，或者只有一部分，都按默认值补齐
  const storedCompanion: any = prefs.companion || {};
  const storedObjects: any = storedCompanion.objects || {};
  const isTrigger = (v: unknown): v is CompanionTrigger => v === "off" || v === "instant" || v === "2s" || v === "5s";
  prefs.companion = {
    // 非法的触发时机、非布尔的开关一律回到默认，不让坏存档的值流进界面
    trigger: isTrigger(storedCompanion.trigger) ? storedCompanion.trigger : DEFAULT_COMPANION.trigger,
    objects: {
      chart: typeof storedObjects.chart === "boolean" ? storedObjects.chart : DEFAULT_COMPANION.objects.chart,
      image: typeof storedObjects.image === "boolean" ? storedObjects.image : DEFAULT_COMPANION.objects.image,
      page: typeof storedObjects.page === "boolean" ? storedObjects.page : DEFAULT_COMPANION.objects.page,
      range: typeof storedObjects.range === "boolean" ? storedObjects.range : DEFAULT_COMPANION.objects.range,
      header: typeof storedObjects.header === "boolean" ? storedObjects.header : DEFAULT_COMPANION.objects.header,
      button: typeof storedObjects.button === "boolean" ? storedObjects.button : DEFAULT_COMPANION.objects.button,
    },
    tellAi: typeof storedCompanion.tellAi === "boolean" ? storedCompanion.tellAi : DEFAULT_COMPANION.tellAi,
  };
  // 旧版本迁移：过去默认“每次确认”导致每个工具都弹，改为“仅危险”
  if (!stored || Number(stored.__v ?? 0) < 3) {
    // 旧版：confirm→审批，danger/silent→自主
    if (!prefs.permissionMode) prefs.permissionMode = prefs.confirmMode === "confirm" ? "approve" : "auto";
  }
  if (!stored || Number(stored.__v ?? 0) < 4) {
    // 旧默认 12 偏保守；未被自定义（<=12）时提升到 30
    if (Number(prefs.maxToolRounds) <= 12) prefs.maxToolRounds = 30;
  }
  if (!stored || Number(stored.__v ?? 0) < 5) {
    // 旧默认唤醒词不好发音，改为“呱呱”
    // 旧品牌的默认唤醒词（改名前存的）→ 换成“呱呱”。这个字符串故意保留旧名，批量改名不要动
    if (!prefs.wakeWord || prefs.wakeWord === "你好 SheetX") prefs.wakeWord = "呱呱";
  }
  // 迁移全部跑完，写回当前结构版本（与 DEFAULT_AI_PREFS.__v 一致；之前写成 4 会让 v5 迁移每次加载重跑）
  prefs.__v = 5;
  if (!stored || Number(stored.__v ?? 0) < 4) {
    try { saveAiPrefs(prefs); } catch { /* ignore */ }
  }
  // 旧键迁移（2026-11 之前）
  try {
    const oldModel = localStorage.getItem("sheetpi.agent.model");
    const oldMode = localStorage.getItem("sheetpi.agent.mode");
    const oldRemember = localStorage.getItem("sheetpi.agent.remember");
    if (!localStorage.getItem(LS_KEY)) {
      if (oldModel) prefs.model = oldModel;
      if (oldMode === "confirm" || oldMode === "danger" || oldMode === "silent") prefs.confirmMode = oldMode;
      if (oldRemember === "0") prefs.rememberKey = false;
    }
  } catch { /* ignore */ }
  return prefs;
}

export function saveAiPrefs(prefs: AiPrefs): void {
  try { localStorage.setItem(LS_KEY, JSON.stringify(prefs)); } catch { /* ignore */ }
}

/** 生成注入 system 的简短偏好描述（控制 token） */
export function prefsPrompt(prefs: AiPrefs): string {
  const lang = prefs.language === "zh" ? "中文" : prefs.language === "en" ? "英文" : "跟随用户语言";
  const style = prefs.replyStyle === "detailed" ? "详细（可分段解释）" : "简洁（先结论，必要时再展开）";
  const scope = prefs.contextScope === "sheet" ? "整表" : prefs.contextScope === "focus" ? "焦点工作表" : "当前选区";
  return [
    `回答语言：${lang}`,
    `回答风格：${style}`,
    `默认操作域：${scope}`,
    prefs.allowWholeSheet ? "允许读取整表（仍受单次上限约束）" : "不要主动读取整表，先看摘要/选区",
    prefs.showToolCalls ? "用户可见工具过程" : "工具过程默认折叠",
  ].join("；");
}
