// 助手本地 API 的 TS 侧单测：
//   ① assistantApiStore 纯逻辑：消息流水发号/续号/换会话重开、条目映射与回执、确认卡 id、按 docId 找会话；
//   ② 接线约束（源码断言，与 test-regress-assistant / test-confirm-undo 同一做法）：
//      面板暴露 apiBus、App 安装桥、设置页显示指引行、Rust 侧只听回环 + Bearer 鉴权。
// 运行：pnpm exec tsx scripts/test-assistant-api.ts
import { readFileSync } from "node:fs";
import { setLangPref } from "../src/i18n";
import {
  buildEntries,
  confirmIdFor,
  emptyTrack,
  fnv1a,
  mergeTranscript,
  pathResetMark,
  pendingConfirmView,
  pickConversationForDoc,
  type ApiSnapshotInput,
} from "../src/assistantApiStore";

setLangPref("zh-CN");

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

function snap(overrides: Partial<ApiSnapshotInput> = {}): ApiSnapshotInput {
  return {
    conversationId: "conv-1",
    busy: false,
    messages: [],
    pendingConfirm: null,
    pendingAsk: null,
    ...overrides,
  };
}

/* ---------- mergeTranscript：发号、续号、换会话重开 ---------- */

function testTrackSequencing() {
  let track = emptyTrack();
  let r = mergeTranscript(track, snap({ messages: [{ id: 1, kind: "user", text: "a" }, { id: 2, kind: "assistant", text: "b" }] }));
  track = r.track;
  assert(!r.reset, "首账不算换会话（reset=false）");
  assert(track.seqByItem[1].seq === 1 && track.seqByItem[2].seq === 2, "新条目按出现顺序领号");

  // 条目更新（流式正文变长）不换号；新条目接着排
  r = mergeTranscript(track, snap({ messages: [{ id: 1, kind: "user", text: "a" }, { id: 2, kind: "assistant", text: "b（说完了）" }, { id: 3, kind: "tool", name: "task", args: {} }] }));
  track = r.track;
  assert(track.seqByItem[2].seq === 2, "已有条目保持原号");
  assert(track.seqByItem[3].seq === 3, "新条目接着号尾");

  // 面板消息列表截断（slice(-80)）会丢老条目：账本不回收号，游标永不回退
  const pruned = mergeTranscript(track, snap({ messages: [{ id: 80, kind: "user", text: "new" }] }));
  assert(pruned.track.seqByItem[80].seq === 4, "被裁掉的老条目不回收号，新条目继续用 4");
  // 被裁掉的老条目也不会再产出条目（应答按面板当前列表走，账本里留号只是为了不重发号）
  const prunedEntries = buildEntries(pruned.track, snap({ messages: [{ id: 80, kind: "user", text: "new" }] }));
  assert(prunedEntries.length === 1 && prunedEntries[0].seq === 4, "应答只包含面板当前列表里的条目");

  // 换会话：重开一本账，reset=true（账本原本空着、第一次挂上去不算）
  const switched = mergeTranscript(track, snap({ conversationId: "conv-2", messages: [{ id: 1, kind: "user", text: "另一本" }] }));
  assert(switched.reset === true, "会话换了要 reset=true");
  assert(switched.track.seqByItem[1].seq === 1 && switched.track.nextSeq === 2, "新账本从 1 重新发号");
  assert(switched.track.conversationId === "conv-2", "账本挂到新会话");
  // 空会话 id（面板还没挂好）不触发重开，账本保持原样
  const blank = mergeTranscript(track, snap({ conversationId: "", messages: [] }));
  assert(blank.reset === false && blank.track.conversationId === "conv-1", "空 conversationId 不动账本");
  // 账本空着时第一次并账：挂上去，不算换
  const fresh = mergeTranscript(emptyTrack(), snap({ messages: [{ id: 1, kind: "user", text: "x" }] }));
  assert(fresh.reset === false && fresh.track.conversationId === "conv-1", "空账本第一次并账不是换会话");
}

/* ---------- buildEntries：角色/回执映射、messageId 附加 ---------- */

function testEntryMapping() {
  let track = emptyTrack();
  track = mergeTranscript(track, snap({
    messages: [
      { id: 1, kind: "user", text: "在 A1 写入 123" },
      { id: 2, kind: "assistant", text: "" },
      { id: 3, kind: "tool", name: "task", args: { task: "write-range", params: { range: "A1", values: [[123]] } }, result: JSON.stringify({ ok: true, range: "A1:A1" }), undoable: true },
      { id: 4, kind: "assistant", text: "写好了。" },
    ],
  })).track;
  const entries = buildEntries(track, snap({
    messages: [
      { id: 1, kind: "user", text: "在 A1 写入 123" },
      { id: 2, kind: "assistant", text: "" },
      { id: 3, kind: "tool", name: "task", args: { task: "write-range" }, result: JSON.stringify({ ok: true, range: "A1:A1" }), undoable: true },
      { id: 4, kind: "assistant", text: "写好了。" },
    ],
  }));
  assert(entries.length === 4, "四条面板消息 → 四条 API 条目");
  assert(entries[0].role === "user" && entries[0].text === "在 A1 写入 123", "user 条目带原文");
  assert(entries[2].role === "tool" && entries[2].text === "", "tool 条目正文为空，内容在 receipt");
  assert(entries[2].receipt?.name === "task" && entries[2].receipt?.result?.ok === true, "回执 JSON 解析成对象原样带上");
  assert(entries[2].receipt?.undoable === true, "可撤销标记带上");
  assert(entries[3].role === "assistant" && entries[3].text === "写好了。", "assistant 条目带正文");
  assert(entries.every((e, i) => e.seq === i + 1), "seq 严格递增");

  // result 不是合法 JSON：保留原串（信息不能丢）
  let t2 = mergeTranscript(emptyTrack(), snap({ messages: [{ id: 1, kind: "tool", name: "x", args: {}, result: "乱字符串" }] })).track;
  const e2 = buildEntries(t2, snap({ messages: [{ id: 1, kind: "tool", name: "x", args: {}, result: "乱字符串" }] }));
  assert(e2[0].receipt?.result === "乱字符串", "非 JSON 回执保留原串");

  // error 回执
  let t3 = mergeTranscript(emptyTrack(), snap({ messages: [{ id: 1, kind: "tool", name: "x", args: {}, error: "boom" }] })).track;
  const e3 = buildEntries(t3, snap({ messages: [{ id: 1, kind: "tool", name: "x", args: {}, error: "boom" }] }));
  assert(e3[0].receipt?.error === "boom" && e3[0].receipt?.result === undefined, "失败回执带 error、不带 result");

  // messageId 来自消息自己的 apiId 章（POST 随消息入列、随会话持久化）：实况/持久层都天然带
  const t4 = mergeTranscript(emptyTrack(), snap({ messages: [{ id: 1, kind: "user", text: "在 A1 写入 123", apiId: "api-1" }] })).track;
  const first = buildEntries(t4, snap({ messages: [{ id: 1, kind: "user", text: "在 A1 写入 123", apiId: "api-1" }] }));
  assert(first[0].messageId === "api-1", "带 apiId 章的 user 条目挂上 messageId");
  const again = buildEntries(t4, snap({ messages: [{ id: 1, kind: "user", text: "在 A1 写入 123", apiId: "api-1" }] }));
  assert(again[0].messageId === "api-1", "重刷应答 messageId 不丢（章在消息上，不在账本里）");
  const plain = buildEntries(mergeTranscript(emptyTrack(), snap({ messages: [{ id: 1, kind: "user", text: "手打的" }] })).track, snap({ messages: [{ id: 1, kind: "user", text: "手打的" }] }));
  assert(plain[0].messageId === undefined, "面板手打的 user 消息不带 messageId");
  const mismatch = buildEntries(mergeTranscript(emptyTrack(), snap({ messages: [{ id: 1, kind: "user", text: "别的话" }] })).track, snap({ messages: [{ id: 1, kind: "user", text: "别的话" }] }), { messageId: "api-2", text: "在 A1 写入 123" });
  assert(mismatch[0].messageId === undefined, "文本对不上不乱挂 messageId（面板用户插话抢先的情况）");

  // since 过滤由调用方做（filter seq > since）——这里只保证 seq 可比
  const since2 = entries.filter((e) => e.seq > 2);
  assert(since2.length === 2, "since 语义成立（seq > since）");

  // Y7：模型调用失败的一轮在流水里是 status 条目（带本地化错误文案），API 可判读
  let t7 = mergeTranscript(emptyTrack(), snap({ messages: [{ id: 1, kind: "user", text: "hi" }, { id: 2, kind: "status", text: "这轮没跑完：DeepSeek API 502" }] })).track;
  const e7 = buildEntries(t7, snap({ messages: [{ id: 1, kind: "user", text: "hi" }, { id: 2, kind: "status", text: "这轮没跑完：DeepSeek API 502" }] }));
  assert(e7.length === 2 && e7[1].role === "status" && e7[1].text.includes("502"), "失败轮的 status 条目进流水（role=status 带错误文案）");
}

/* ---------- 游标口径切换（Y3）：live ↔ 持久层 / 换会话都要给 reset ---------- */

function testPathResetMark() {
  assert(pathResetMark(null, "c1", true) === false, "第一次应答不算口径切换");
  assert(pathResetMark({ conversationId: "c1", live: true }, "c1", true) === false, "同会话同口径：不 reset");
  assert(pathResetMark({ conversationId: "c1", live: true }, "c1", false) === true, "面板关掉转持久层（live→stored）：要 reset");
  assert(pathResetMark({ conversationId: "c1", live: false }, "c1", true) === true, "面板打开转实况（stored→live）：要 reset");
  assert(pathResetMark({ conversationId: "c1", live: true }, "c2", true) === true, "换会话：要 reset");
  // G2 场景：重启后第一次是 stored 读（known:false 不记口径），再发消息转 live —— 第一条 live 应答要 reset
  assert(pathResetMark({ conversationId: "c1", live: false }, "c1", true) === true, "重启后 stored→live 也要 reset（G2）");
}

/* ---------- 确认卡可见性 ---------- */

function testConfirmVisibility() {
  const view = pendingConfirmView({ name: "task", args: { task: "write-range", params: { range: "A1" } }, note: "会覆盖 1 格" });
  assert(!!view?.confirmId && view.confirmId.startsWith("task-"), "确认卡有稳定 confirmId（工具名开头）");
  assert(view?.args?.task === "write-range" && view?.note === "会覆盖 1 格", "确认卡带原参数与附注");
  assert(pendingConfirmView(null) === null, "没有确认卡时是 null");
  // 同一张卡 id 稳定；参数变了 id 变
  const args = { task: "write-range", params: { range: "A1" } };
  assert(confirmIdFor("task", args) === confirmIdFor("task", args), "同卡同 id");
  assert(confirmIdFor("task", args) !== confirmIdFor("task", { ...args, params: { range: "B2" } }), "参数变了 id 变");
  assert(confirmIdFor("task", args) !== confirmIdFor("clear-range", args), "工具名不同 id 不同");
  assert(fnv1a("abc").length === 8, "指纹是 8 位十六进制");
  // 循环引用的参数也不能把桥搞挂
  const cyc: any = { a: 1 }; cyc.self = cyc;
  assert(!!confirmIdFor("task", cyc), "循环引用参数不炸（fallback {}）");
}

/* ---------- 按文档 id 找会话（隔离性） ---------- */

function testPickConversationForDoc() {
  const list = [
    { id: "c1", docId: "unit-a", archived: false, updatedAt: 100 },
    { id: "c2", docId: "unit-b", archived: false, updatedAt: 200 },
    { id: "c3", docId: "unit-a", archived: false, updatedAt: 300 },
    { id: "c4", docId: "unit-a", archived: true, updatedAt: 999 },
    { id: "c5", archived: false, updatedAt: 50 }, // 老记录：没有 docId
  ];
  const hit = pickConversationForDoc(list, "unit-a");
  assert(hit?.id === "c3", "按 docId 找到该文档最新的未归档会话（不是别的文档的，不是已归档的）");
  assert(pickConversationForDoc(list, "unit-b")?.id === "c2", "不同文档找到自己的会话（隔离性）");
  assert(pickConversationForDoc(list, "unit-zz") === null, "没有归属会话时返回 null（调用方退回旧行为）");
  assert(pickConversationForDoc(list, "") === null, "空 docId 不匹配任何会话");
  // 撞名场景：两个同名工作簿 unit id 不同 → 各归各的会话
  const colliding = [
    { id: "old", docId: "unit-old-1", archived: false, updatedAt: 10 },
    { id: "new", docId: "unit-new-2", archived: false, updatedAt: 20 },
  ];
  assert(pickConversationForDoc(colliding, "unit-new-2")?.id === "new", "同名不同 id：新工作簿不继承旧会话");
}

/* ---------- 接线约束（源码断言） ---------- */

function testWiring() {
  const sidebar = src("../src/AgentSidebar.tsx");
  assert(sidebar.includes("apiBus?: AgentApiBus"), "侧栏有 apiBus prop");
  assert(/apiBus\.send = \(text: string, apiId\?: string\) => sendRef\.current\(text, undefined, false, apiId\)/.test(sidebar), "侧栏把 sendRef 挂到桥上（messageId 作为 apiId 章随消息入列）");
  assert(sidebar.includes("bus.send = null; bus.answerAsk = null; bus.snapshot = null;"), "侧栏卸载时清空桥钩子（防旧闭包继续发消息/答卡）");
  assert(/ready: connected \|\| !!\(window as any\).__SHEETPI__\?\.agentMock/.test(sidebar), "快照的 ready 口径与 send() 的放行条件一致");
  // Y2：会话真实按文档 id 归属——切换换会话、忙时顺延、归属跟着会话走
  assert(sidebar.includes("docId: convDocRef.current || activeDocId() || undefined"), "保存会话带 docId（撞名修复的落点）");
  assert(sidebar.includes("const convDocRef = useRef(\"\")"), "会话绑定当前文档（convDocRef）");
  assert(sidebar.includes("recent = pickConversationForDoc(list as any, docId) as StoredConversation | undefined"), "恢复复用 pickConversationForDoc 纯函数（与 API 同一套判定）");
  assert(sidebar.includes("convDocRef.current = c.docId || activeDocId() || convDocRef.current"), "手动挑历史会话时重新绑定归属");
  assert(sidebar.includes("settled: historyReady && !convSwitching"), "settled 包含「会话切换进行中」（桥在此窗口排队）");

  const app = src("../src/App.tsx");
  assert(app.includes("installAssistantApi({"), "App 安装桥");
  assert(app.includes("ensureAgentPanel: () => { setShowVoice(false); setShowAgent(true); }"), "面板没开时桥会先打开智能面板（不走暗道）");
  assert(app.includes("apiBus={agentApiBusRef.current}"), "App 把桥传给侧栏");

  const bridge = src("../src/assistantApi.ts");
  assert(bridge.includes('invoke("sheetpi_assistant_api_status"'), "桥向 Rust 推活动文档状态");
  assert(bridge.includes('invoke("sheetpi_assistant_api_respond"'), "桥经命令回帖");
  assert(bridge.includes('"sheetpi://assistant-api"'), "桥监听约定事件名");
  assert(bridge.includes('error: "confirm_pending"'), "确认卡挂着时非确认话术回 409（不静默吞）");
  // Y1：澄清卡的文本就是回答（与面板输入框同一条 answerAsk 路），不再有 409 ask_pending 死锁
  assert(bridge.includes("opts.getBus()?.answerAsk?.(hit ?? text)"), "澄清卡：命中选项用选项原文，其余文本原样作答");
  assert(bridge.includes("askAnswered: true"), "澄清卡回答回 askAnswered:true（可判读的确定性回执）");
  assert(bridge.includes('error: "doc_not_active"'), "docId 不是活动文档时回 409（不越文档操作）");
  assert(bridge.includes('error: "busy"'), "管线忙时普通消息回 409（不丢消息）");
  // Y7：失败轮对 API 可见——快照带 error、应答带 lastError，流水里 status 条目留痕
  assert(sidebar.includes("error: error || \"\""), "快照带当前错误态（send 开始清空、失败置上）");
  assert(sidebar.includes('kind: "status", text: tf("agent.roundFailed"'), "失败轮在流水里加 status 条目（面板与 API 都看得到）");
  assert(bridge.includes("lastError: live!.error || null"), "messages 应答带 lastError 字段");
  // Y3：口径切换（live ↔ 持久层 / 换会话）给确定性 reset 信号
  assert(bridge.includes("const switched = pathResetMark(lastServed, live!.conversationId, true);"), "live 应答前先算口径切换");
  assert(bridge.includes("pathResetMark(lastServed, storedConvId, false)"), "持久层应答同样算口径切换");
  assert(bridge.includes("let lastServed: { conversationId: string; live: boolean } | null = null;"), "桥记住上一次的记账口径");
  assert(bridge.includes("const usableLive = !!live && !!live.conversationId"), "会话未恢复完（空 convId）不当作 live 口径");
  // messageId 在持久层口径同样挂账（lastApi 跨面板开关存活，按文本对上第一条未挂账的 user 条目）
  assert(bridge.includes("if (m.apiId) u.messageId = String(m.apiId);"), "stored 路径映射消息上的 apiId 章（messageId 跨口径一致）");
  // B1：恢复完成前不发消息——快照带 settled，桥排队等待
  const apiStore = src("../src/assistantApiStore.ts");
  assert(sidebar.includes("settled: historyReady"), "快照暴露 settled（恢复未完成时为 false）");
  assert(bridge.includes("waitForSettled(opts, snap)"), "桥发消息前等 settled（顺序确定，不被恢复整体替换）");
  assert(apiStore.includes("settled?: boolean"), "快照类型带 settled 字段");
  assert(bridge.includes('if (!isTauri) return () => {}'), "浏览器 dev 页无桥（no-op）");
  assert(sidebar.includes("apiBus.answerAsk = (text: string)"), "侧栏把 answerAsk 挂到桥上（免选项也能答）");
  assert(sidebar.includes("answerAsk(v || { skipped: true })"), "空文本按「跳过」语义（与面板 Enter 路径一致）");
  assert(sidebar.includes("bus.answerAsk = null;"), "侧栏卸载时清空 answerAsk 钩子");

  const store = src("../src/chatStore.ts");
  assert(store.includes("docId?: string"), "会话存储带 docId 字段");

  const settings = src("../src/AiSettings.tsx");
  assert(settings.includes("aiSettings.assistantApiLine"), "设置页显示「助手 API：127.0.0.1:port · token 见配置文件」");
  assert(settings.includes("isTauri && <AssistantApiLine />"), "设置页这行只在桌面端显示");
  assert(settings.includes('invoke<any>("sheetpi_assistant_api_info")'), "设置页从 Rust 拿端口（token 不进前端）");

  const rust = src("../src-tauri/src/assistant_api.rs");
  assert(rust.includes('"127.0.0.1"'), "Rust 侧只绑 127.0.0.1");
  // 绑定只允许 127.0.0.1：0.0.0.0 只准出现在注释里（文档说明「绝不」绑它）
  const rustCode = rust.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
  assert(!rustCode.includes("0.0.0.0"), "绑定代码里不出现 0.0.0.0");
  assert(rust.includes('("GET", "/v1/health") => Route::Health'), "health 免鉴权");
  assert(rust.includes('if !ok {\n                return (401,'), "写/读接口一律 Bearer 校验");
  assert(rust.includes('assistant-api.json'), "端口与 token 写进 assistant-api.json");
}

function testI18nParity() {
  const zh = src("../src/i18n/zh-CN.ts");
  const en = src("../src/i18n/en-US.ts");
  for (const key of ["assistantApi", "assistantApiLine", "assistantApiDown", "assistantApiPurpose"]) {
    assert(zh.includes(`${key}: "`) && en.includes(`${key}: "`), `i18n 双语都有 aiSettings.${key}`);
  }
  assert(zh.includes("assistantApiLine: \"127.0.0.1:{port} · token 见配置文件（{config}）\""), "中文文案含端口与 token 指引");
}

function main() {
  testTrackSequencing();
  testEntryMapping();
  testPathResetMark();
  testConfirmVisibility();
  testPickConversationForDoc();
  testWiring();
  testI18nParity();
  console.log(`\n${ok} ok, ${fail} fail`);
  if (fail) process.exit(1);
}
main();
