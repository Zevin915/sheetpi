/**
 * 助手 API 的 webview 侧桥：Rust 把 HTTP 请求经 `sheetpi://assistant-api` 事件转进来，
 * 这里驱动现有助手面板（发消息 / 读快照），再经 `sheetpi_assistant_api_respond` 命令回帖。
 *
 * 只在桌面端（isTauri）安装；浏览器 dev 页没有 Rust 服务，install 直接 no-op。
 * 面板没开时：读消息走 IndexedDB 持久层（只读、不动界面）；发消息先把面板打开
 * （用户能看到外部代理正在让助手干活，和真人用面板同一条链路，不另起暗道）。
 *
 * 语义与面板严格一致（API 侧不绕过任何确认）：
 *   - 确认卡挂着时，只有确认/取消类的话会送进管线（classifyVoiceConfirm，与语音确认同一个判定）；
 *   - 澄清卡（ask_user）挂着时，只有命中选项的话会送进去（matchVoiceOption，同上）；
 *   - 其余情况下管线忙（busy）就回 409，外部代理轮询 messages 等空闲再发。
 */
import { isTauri } from "./files";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { listConversations } from "./chatStore";
import { classifyVoiceConfirm, matchVoiceOption } from "./agent";
import {
  buildEntries,
  emptyTrack,
  mergeTranscript,
  pathResetMark,
  pendingConfirmView,
  pickConversationForDoc,
  type ApiEntry,
  type ApiSnapshotInput,
  type ApiTrack,
} from "./assistantApiStore";

/** Rust → webview 的请求事件名（与 src-tauri/src/assistant_api.rs 约定） */
const EVENT_NAME = "sheetpi://assistant-api";

/** 面板挂载期间暴露给桥的钩子（AgentSidebar 每次渲染刷新，卸载时清空） */
export interface AgentApiBus {
  send: ((text: string) => Promise<void>) | null;
  /** 澄清卡的回答：与面板输入框同一条 answerAsk 路（Y1 免选项死锁的解法） */
  answerAsk: ((text: string) => void) | null;
  snapshot: (() => ApiSnapshotInput & { ready: boolean }) | null;
}

export interface AssistantApiOptions {
  getBus: () => AgentApiBus | null;
  /** 面板没开时先打开它（App 里 setShowAgent(true)） */
  ensureAgentPanel: () => void;
  /** 当前活动文档（id/名字）；拿不到返回 null */
  getActiveDoc: () => { id: string; name: string } | null;
}

interface Responder {
  ok(status: number, body: any): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 发消息前等面板挂好：正常毫秒级，最坏等 4 秒（React 提交 + 侧栏 effect） */
async function snapshotWithPanel(opts: AssistantApiOptions): Promise<(ApiSnapshotInput & { ready: boolean }) | null> {
  const immediate = opts.getBus()?.snapshot?.() ?? null;
  if (immediate) return immediate;
  opts.ensureAgentPanel();
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    await sleep(100);
    const snap = opts.getBus()?.snapshot?.() ?? null;
    if (snap) return snap;
  }
  return null;
}

/**
 * B1：等面板状态就绪（settled）再发消息。面板挂载后会异步恢复上次会话（IndexedDB 读取
 * + 等引擎给出工作簿 id），期间 send 进去的消息会被恢复的 setMessages 整体替换掉——
 * 外部代理的第一条消息正好踩在面板关着、恢复未完成的窗口上。恢复最多等 5 秒（waitForDocId）
 * + IndexedDB 读取，这里给 12 秒上限；超时（恢复卡死的病态情况）按旧路径放行，不把 API 挂死。
 */
async function waitForSettled(opts: AssistantApiOptions, snap: ApiSnapshotInput & { ready: boolean }, timeoutMs = 12000): Promise<ApiSnapshotInput & { ready: boolean }> {
  const deadline = Date.now() + timeoutMs;
  let current = snap;
  while (current.settled === false && Date.now() < deadline) {
    await sleep(100);
    current = opts.getBus()?.snapshot?.() ?? current;
  }
  return current;
}

/**
 * 安装桥。返回清理函数（App 卸载时用；普通生命周期里不会走到）。
 */
export function installAssistantApi(opts: AssistantApiOptions): () => void {
  if (!isTauri) return () => {};

  // 活动文档缓存：变化才推，别每秒空转一次 IPC
  let lastDocKey = "";
  const pushStatus = () => {
    const doc = opts.getActiveDoc();
    const key = doc ? `${doc.id}\n${doc.name}` : "";
    if (key === lastDocKey) return;
    lastDocKey = key;
    void invoke("sheetpi_assistant_api_status", {
      activeDocId: doc?.id ?? null,
      activeDocName: doc?.name ?? null,
    }).catch(() => { /* 服务没起（降级）时命令照样存在，忽略即可 */ });
  };
  pushStatus();
  const statusTimer = window.setInterval(pushStatus, 500);

  // 活动文档的实况账本：发号只在这里发生
  let track: ApiTrack = emptyTrack();
  // POST 刚收下、还没在面板里看到对应 user 消息时，先记在这（见 buildEntries 的 attach）
  let lastApi: { messageId: string; text: string } | null = null;
  // Y3：上一次 messages 应答的「记账口径」（会话 × live/持久层）——切换时要给 reset 信号
  let lastServed: { conversationId: string; live: boolean } | null = null;

  const respond = (id: string, status: number, body: any) => {
    void invoke("sheetpi_assistant_api_respond", { id, status, body: JSON.stringify(body) }).catch(() => { /* 回帖通道没了：等桥超时兜底 */ });
  };

  const readFromStore = async (docId: string | null, since: number) => {
    const list = await listConversations();
    const doc = opts.getActiveDoc();
    const want = docId ?? doc?.id ?? "";
    const conv = pickConversationForDoc(list as any, want) as (typeof list[number] & { messages?: any[] }) | null;
    if (!conv) {
      return { known: false, conversationId: "", messages: [] as ApiEntry[], cursor: 0 };
    }
    const entries: ApiEntry[] = (conv.messages ?? [])
      .map((m: any, i: number) => entryFromStored(m, i + 1, Number(conv.updatedAt) || 0))
      .filter(Boolean) as ApiEntry[];
    return {
      known: true,
      conversationId: conv.id,
      messages: entries.filter((e) => e.seq > since),
      cursor: entries.length,
    };
  };

  const onRequest = async (payload: any, responder: Responder) => {
    const id = String(payload?.id ?? "");
    if (!id) return;
    const fail = (status: number, body: any) => responder.ok(status, { ok: false, ...body });
    try {
      if (payload.kind === "message") {
        const text = String(payload.text ?? "");
        if (!text.trim()) return fail(400, { error: "invalid_text" });
        const doc = opts.getActiveDoc();
        if (payload.docId && payload.docId !== doc?.id) {
          return fail(409, { error: "doc_not_active", activeDocId: doc?.id ?? null });
        }
        const snap = await snapshotWithPanel(opts);
        if (!snap) return fail(503, { error: "panel_unavailable" });
        if (!snap.ready) return fail(503, { error: "assistant_not_configured" });
        // B1：恢复/切换会话完成前不发——顺序确定，消息不会被恢复整体替换
        const s = await waitForSettled(opts, snap);
        // 与面板完全一致的「等待中的话该说什么」：确认卡只收确认/取消（classifyVoiceConfirm 同判定）
        if (s.pendingConfirm) {
          const verdict = classifyVoiceConfirm(text.trim());
          if (verdict === "unclear") {
            return fail(409, { error: "confirm_pending", pendingConfirm: pendingConfirmView(s.pendingConfirm) });
          }
        } else if (s.pendingAsk) {
          // 澄清卡：文本就是回答，与面板输入框同一条 answerAsk 路（Y1）。命中选项用选项原文，
          // 其余原样带给模型——免选项的卡（options: []）也能答，外部代理不再死锁
          const hit = matchVoiceOption(text, s.pendingAsk.options);
          opts.getBus()?.answerAsk?.(hit ?? text);
          return responder.ok(200, {
            ok: true,
            messageId: null,
            askAnswered: true,
            docId: doc?.id ?? "",
            docName: doc?.name ?? "",
            conversationId: s.conversationId,
          });
        } else if (s.busy) {
          return fail(409, { error: "busy", pendingConfirm: null, pendingAsk: null });
        }
        const messageId = crypto.randomUUID();
        // 存 trim 后的文本：send() 先 trim 再上屏，流水里的 user 条目是去掉两端空白的（Y6）
        lastApi = { messageId, text: text.trim() };
        void opts.getBus()?.send?.(text);
        return responder.ok(200, {
          ok: true,
          messageId,
          docId: doc?.id ?? "",
          docName: doc?.name ?? "",
          conversationId: s.conversationId,
        });
      }

      if (payload.kind === "messages") {
        const since = Math.max(0, Number(payload.since ?? 0) || 0);
        const doc = opts.getActiveDoc();
        const docId = typeof payload.docId === "string" && payload.docId ? payload.docId : doc?.id ?? "";
        const live = opts.getBus()?.snapshot?.() ?? null;
        // 面板刚挂载、会话还没恢复完时 conversationId 是空串：这时的面板数据不可用作口径，
        // 落到持久层读（Y3——否则空 convId 会把口径标记搅乱）
        const usableLive = !!live && !!live.conversationId && (!docId || docId === doc?.id);
        if (usableLive) {
          const { track: next, reset } = mergeTranscript(track, live!);
          track = next;
          const entries = buildEntries(track, live!, lastApi);
          if (entries.some((e) => e.messageId)) lastApi = null;
          const cursor = entries.length ? entries[entries.length - 1].seq : track.nextSeq - 1;
          const switched = pathResetMark(lastServed, live!.conversationId, true);
          lastServed = { conversationId: live!.conversationId, live: true };
          return responder.ok(200, {
            ok: true,
            live: true,
            known: true,
            reset: reset || switched || undefined,
            docId,
            docName: doc?.name ?? "",
            conversationId: live!.conversationId,
            busy: live!.busy,
            // Y7：最近一轮的失败原因（成功轮为空串 → null）；配合流水里的 status 条目一起看
            lastError: live!.error || null,
            pendingConfirm: pendingConfirmView(live!.pendingConfirm),
            pendingAsk: live!.pendingAsk,
            cursor,
            messages: entries.filter((e) => e.seq > since),
          });
        }
        // 面板没开（或指名要别的文档）：读持久层，只读、不开面板。
        // 持久层是按位置编号的另一套口径：与上次应答口径不同就给 reset（Y3）
        const stored = await readFromStore(docId || null, since);
        const storedConvId = stored.conversationId;
        const switchedStored = storedConvId ? pathResetMark(lastServed, storedConvId, false) : false;
        if (storedConvId) lastServed = { conversationId: storedConvId, live: false };
        return responder.ok(200, {
          ok: true,
          live: false,
          ...stored,
          reset: switchedStored || undefined,
          docId,
          docName: "",
          busy: false,
          lastError: null,
          pendingConfirm: null,
          pendingAsk: null,
        });
      }

      return fail(404, { error: "bad_kind" });
    } catch (e: any) {
      return fail(500, { error: String(e?.message ?? e).slice(0, 200) });
    }
  };

  let disposed = false;
  let unlisten: (() => void) | null = null;
  void listen(EVENT_NAME, (ev: any) => {
    void onRequest(ev?.payload, {
      ok: (status, body) => respond(String(ev?.payload?.id ?? ""), status, body),
    });
  }).then((off) => {
    if (disposed) off();
    else unlisten = off;
  });

  return () => {
    disposed = true;
    window.clearInterval(statusTimer);
    unlisten?.();
  };
}

/** 持久层里的 UIMessage → API 条目（seq=位置序号；会话级游标，读旧对话够用） */
function entryFromStored(m: any, seq: number, ts: number): ApiEntry | null {
  const kind = String(m?.kind ?? "");
  const e = { seq, ts };
  if (kind === "user") return { ...e, role: "user", text: String(m.text ?? "") };
  if (kind === "assistant") return { ...e, role: "assistant", text: String(m.text ?? "") };
  if (kind === "status") return { ...e, role: "status", text: String(m.text ?? "") };
  if (kind === "tool") {
    const receipt: any = { name: String(m.name ?? ""), args: m.args ?? {} };
    if (m.result !== undefined) receipt.result = safeParse(String(m.result));
    if (m.error) receipt.error = String(m.error);
    if (m.undoable) receipt.undoable = true;
    return { ...e, role: "tool", text: "", receipt };
  }
  return null;
}

function safeParse(raw: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
