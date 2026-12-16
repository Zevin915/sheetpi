/**
 * 助手 API 的纯逻辑层：消息流水（序号/时间戳）、确认卡 id、按文档 id 找会话。
 *
 * 不 import 组件、不碰 Tauri、不碰 DOM——Node（pnpm tsx scripts/test-assistant-api.ts）里可以直接单测。
 * 面板的消息结构（UIMessage）按 kind 分派而不按类型引用，保持这一层零依赖。
 *
 * 为什么需要「流水」这层：面板的消息 id 是会话内自增的数字，跨会话会重号；外部代理需要一个
 * 稳定的游标（since=seq 增量拉取）。桥在 webview 里维护一本账（ApiTrack）：
 *   - 新出现在面板消息列表里的条目，按出现顺序领一个全局递增的 seq，首次领号的时间就是 ts；
 *   - 条目更新（流式正文变长）不换号，文本每次应答时按面板当前值现取；
 *   - 会话切换（新对话/恢复旧对话）就重开一本账，seq 从 1 重新数——应答里带 reset:true，
 *     外部代理看到后应当丢弃旧游标全量拉一遍。
 */

/** 一条 API 消息（GET /v1/messages 的数组元素） */
export interface ApiEntry {
  /** 游标：会话内单调递增；since 语义 =「给我 seq 大于它的」 */
  seq: number;
  role: "user" | "assistant" | "tool" | "status" | "web";
  /** 正文；tool/web 条目是空串，内容在 receipt */
  text: string;
  /** 首次被 API 观察到的时间（毫秒）；不是面板消息自己的时间——面板消息没有时间戳 */
  ts: number;
  /** 工具回执原样（assistant 每步工具执行的入参与结果） */
  receipt?: {
    name: string;
    args: any;
    /** 面板里回执是 JSON 字符串，这里尽量解析成对象；解析不了保留原串 */
    result?: any;
    error?: string;
    undoable?: boolean;
  };
  /** 只挂在这条是「API 发进去的那条用户消息」时：POST /v1/message 返回的 messageId */
  messageId?: string;
}

/** 桥的一本账：conversationId → 已领号的条目表 */
export interface ApiTrack {
  conversationId: string;
  /** 面板消息 id（数字）→ (seq, ts) */
  seqByItem: Record<number, { seq: number; ts: number }>;
  /** 已经附带过 messageId 的条目（seq → messageId），重刷应答时不重复attach */
  messageIds: Record<number, string>;
  nextSeq: number;
}

export function emptyTrack(): ApiTrack {
  return { conversationId: "", seqByItem: {}, messageIds: {}, nextSeq: 1 };
}

/** 桥从面板读到的实时快照（AgentSidebar 每次渲染刷新） */
export interface ApiSnapshotInput {
  /** 当前会话 id（面板的 convId） */
  conversationId: string;
  /** 管线是否在跑（busy=true 时普通新消息会被拒 409） */
  busy: boolean;
  /**
   * B1：面板状态是否就绪（会话恢复完成、没有正在进行的会话切换）。
   * false 期间桥要排队等，不能发——恢复的 setMessages 会把先发进去的消息整体替换掉。
   * undefined（旧桥实现没这个字段）按就绪处理，不阻塞。
   */
  settled?: boolean;
  /** Y7：当前错误态（send 开始清空、模型调用失败置上）；空串 = 最近一轮没出错 */
  error?: string;
  /** 面板消息列表（UIMessage 结构：kind = user/assistant/tool/status/web） */
  messages: any[];
  /** 确认卡挂着时的内容；没有则 null */
  pendingConfirm: { name: string; args: any; note?: string } | null;
  /** 澄清卡（ask_user）挂着时的问题与选项；没有则 null */
  pendingAsk: { question: string; options: string[] } | null;
}

/**
 * 把面板消息并进账本：只负责发号（新条目按出现顺序领号），不产出应答。
 * 返回 reset=true 表示会话换了、账本已重开——外部代理要全量重拉。
 *
 * 注意两处「不算换会话」：
 *   - 账本还空着（prev.conversationId === ""）：第一次并账，挂上去就行，reset=false；
 *   - snap.conversationId === ""（面板刚挂载、会话还没恢复完）：账本保持原样不动。
 * 否则账本会在「空 ↔ 实」之间反复重开，seq 永远从 1 数，游标就废了。
 */
export function mergeTranscript(prev: ApiTrack, snap: ApiSnapshotInput): { track: ApiTrack; reset: boolean } {
  if (!snap.conversationId) {
    return { track: { conversationId: prev.conversationId, seqByItem: { ...prev.seqByItem }, messageIds: { ...prev.messageIds }, nextSeq: prev.nextSeq }, reset: false };
  }
  const switched = prev.conversationId !== "" && prev.conversationId !== snap.conversationId;
  const track: ApiTrack = switched
    ? { ...emptyTrack(), conversationId: snap.conversationId }
    : { conversationId: snap.conversationId, seqByItem: { ...prev.seqByItem }, messageIds: { ...prev.messageIds }, nextSeq: prev.nextSeq };
  for (const m of snap.messages ?? []) {
    const id = Number(m?.id);
    if (!Number.isFinite(id) || track.seqByItem[id]) continue;
    track.seqByItem[id] = { seq: track.nextSeq++, ts: Date.now() };
  }
  return { track, reset: switched };
}

/** 面板回执里的 result 是 JSON 字符串：解析成对象；不是合法 JSON 就原样保留字符串 */
function tryParseResult(raw: unknown): any {
  const s = String(raw ?? "");
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** 面板消息 → API 条目；认不出的 kind 返回 null（账本里也不会有它的号） */
export function entryFor(msg: any, seq: number, ts: number): ApiEntry | null {
  const kind = String(msg?.kind ?? "");
  if (kind === "user") return { seq, role: "user", text: String(msg.text ?? ""), ts };
  if (kind === "assistant") return { seq, role: "assistant", text: String(msg.text ?? ""), ts };
  if (kind === "status") return { seq, role: "status", text: String(msg.text ?? ""), ts };
  if (kind === "tool") {
    const receipt: ApiEntry["receipt"] = {
      name: String(msg.name ?? ""),
      args: msg.args ?? {},
    };
    if (msg.result !== undefined) receipt.result = tryParseResult(msg.result);
    if (msg.error) receipt.error = String(msg.error);
    if (msg.undoable) receipt.undoable = true;
    return { seq, role: "tool", text: "", ts, receipt };
  }
  if (kind === "web") {
    return {
      seq,
      role: "web",
      text: "",
      ts,
      receipt: {
        name: "web_search",
        args: {},
        result: {
          queries: msg.queries ?? [],
          sources: msg.sources ?? [],
          pages: msg.pages ?? [],
          searches: msg.searches ?? 0,
          opens: msg.opens ?? 0,
          citations: msg.citations ?? 0,
        },
      },
    };
  }
  return null;
}

/**
 * 产出 GET /v1/messages 的应答数组：按面板当前顺序取账本里的号，正文现取。
 * attach: POST 时记下的 {messageId, text}——第一条还没挂 messageId、文本对得上的 user 条目
 * 挂上它（挂过就记进账本，之后每次重刷都带上）。对不上就不挂：面板用户插话抢了先，
 * messageId 不能乱安到别人头上，外部代理按返回顺序对齐即可。
 */
export function buildEntries(track: ApiTrack, snap: ApiSnapshotInput, attach?: { messageId: string; text: string } | null): ApiEntry[] {
  const entries: ApiEntry[] = [];
  for (const m of snap.messages ?? []) {
    const id = Number(m?.id);
    const hit = Number.isFinite(id) ? track.seqByItem[id] : undefined;
    if (!hit) continue;
    const e = entryFor(m, hit.seq, hit.ts);
    if (!e) continue;
    const already = track.messageIds[e.seq];
    if (already) e.messageId = already;
    else if (attach && e.role === "user" && e.text === attach.text.trim()) {
      // 两边都 trim：面板 send() 会先去掉文本两端空白（Y6），桥记下的原文带着空白就永远对不上
      e.messageId = attach.messageId;
      track.messageIds[e.seq] = attach.messageId;
    }
    entries.push(e);
  }
  return entries.sort((a, b) => a.seq - b.seq);
}

/* ---------------------------------------------------------------- 确认卡 */

/** FNV-1a 32 位：确认卡 id 的稳定指纹（同一张卡的 name+args 算出同一个 id） */
export function fnv1a(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * 确认卡对外暴露的 id：`<工具名>-<参数指纹>`。卡片挂着的整个生命周期里 id 不变；
 * 消失后再出现同名任务（参数不同）id 不同。外部代理据此核对「我确认的是这张卡」。
 */
export function confirmIdFor(name: string, args: any): string {
  let json: string;
  try {
    json = JSON.stringify(args ?? {});
  } catch {
    json = "{}";
  }
  return `${name}-${fnv1a(json)}`;
}

/** 快照里的确认卡 → 应答里的 pendingConfirm；null 透传 null */
export function pendingConfirmView(p: ApiSnapshotInput["pendingConfirm"]) {
  if (!p) return null;
  const out: any = { confirmId: confirmIdFor(p.name, p.args), name: p.name, args: p.args };
  if (p.note) out.note = p.note;
  return out;
}

/**
 * 换了「记账口径」就要让外部代理作废游标（Y3）：同一本会话，面板开着走内存账本
 * （流式占位条目也领号）、面板关着走持久层（按位置编号），两套 seq 对不上——
 * 切换时不带 reset 的话，代理拿旧游标增量拉取会静默漏掉/重背景消息。
 * 会话 id 变化同样算切换。last 为 null（本轮是第一次应答）不算切换。
 */
export function pathResetMark(last: { conversationId: string; live: boolean } | null, conversationId: string, live: boolean): boolean {
  if (!last) return false;
  return last.live !== live || last.conversationId !== conversationId;
}

/* ---------------------------------------------------------------- 按文档 id 找会话 */

export interface ConvLike {
  id: string;
  docId?: string;
  archived: boolean;
  updatedAt: number;
}

/**
 * 会话按文档 id 归位（docs/smoke-20261216-batch-ops.md §10 的撞名问题）：
 * 优先取「当前文档自己的会话」；没有再由调用方退回旧行为（最近未归档）。
 * 老记录没有 docId 字段，永远匹配不上——不会改变它们的行为。
 */
export function pickConversationForDoc(list: ConvLike[], docId: string): ConvLike | null {
  if (!docId) return null;
  let hit: ConvLike | null = null;
  for (const c of list) {
    if (c.archived || c.docId !== docId) continue;
    if (!hit || c.updatedAt > hit.updatedAt) hit = c;
  }
  return hit;
}
