#!/usr/bin/env python3
"""联网搜索探针：DeepSeek 服务端工具（deepseek_web_search 联网搜索、deepseek_read_url 阅读链接）在聊天侧栏里的完整链路。

背景：用户让 AI “搜一下最近的 AI 新闻”，AI 回答“我连不上网”。2026-11-26 接入 DeepSeek 服务端的联网工具：
在对话请求的 tools 里加两项声明，模型自己决定什么时候搜；搜索由服务端完成，不另收搜索费。

做法：不调真实接口。页面里把 /chat/completions 的请求拦下来，按真实接口录下来的结构回放一段流式响应
（搜索事件 server_tool_event、最后的 server_tool_calls 与 annotations），同时记下每次请求的请求体。

运行（dev server 在跑；浏览器经静音 harness 启动；解释器用主仓库的 .venv）：
    SHEETPI_URL=http://localhost:5190/ /Users/hz/project/xlsx/sheetpi/.venv/bin/python3 audit-tools/probes/web_search_probe.py
结果里每个布尔值都是断言（true = 通过）；有 false 或 PROBE_ERROR 时退出码为 1。以 _ 开头的键是原始数据。

覆盖：
    开关打开时          请求的 tools 里有联网搜索、阅读链接两项，且和应用自己的函数工具并存；能力手册说明“已开启”
    过程卡片            搜索卡片插在回复前面：搜过的关键词、来源链接（新标签页打开）、搜索 / 打开次数、引用条数
    多轮回传            下一轮请求的历史里，上一条回复带着 server_tool_calls（含 signature）和 annotations
    工具调用那一轮      回复是函数调用（没有正文）时，搜索记录照样跟着进历史，卡片留着
    输入框上方的开关    点一下关闭：按钮状态、偏好落盘、之后的请求不再声明、手册说明“未开启”
    设置页的开关        设置 → 智能 → 联网搜索与阅读链接：勾上后侧栏按钮同步、请求重新声明
    不支持的模型        deepseek-v4-pro：不声明（免得整条请求被拒），按钮提示“不支持”
    普通回答            没有搜索过程时不出现卡片
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import harness  # noqa: E402
from harness import probe, PROBES, run, js  # noqa: E402
import voice_probe as vp  # noqa: E402

FAKE_KEY = "sk-web-probe-fake-0000000000000000"

# 页面里的桩：拦下 /chat/completions，按脚本回放流式响应。结构照真实接口录下来的样子（2026-11-26）
STUB = r"""
window.__WS__ = { requests: [], scripts: [] };
(() => {
  const realFetch = window.fetch.bind(window);
  const SRC = [
    { type: "url", url: "https://news.example.com/ai-1", title: "国内 AI 新进展", snippet: "摘要一", site_name: "示例新闻", published_at: "2026-11-23T00:00:00+00:00" },
    { type: "url", url: "https://news.example.com/ai-2", title: "国外模型发布", site_name: "Example News", published_at: null },
  ];
  const QUERIES = ["AI 新闻 2026年11月 国内", "AI news November 2026"];
  const SEARCH_EVENTS = [
    { type: "step_reasoning_done", step: 0 },
    { type: "call_started", step: 0, call: { index: 0, id: "srvtoolu_00", type: "deepseek_web_search", kind: "deep_search", action: { type: "search", queries: QUERIES } } },
    { type: "call_completed", step: 0, call: { index: 0, id: "srvtoolu_00", status: "completed", sources: SRC } },
    { type: "call_started", step: 1, call: { index: 0, id: "srvtoolu_01", type: "deepseek_web_search", kind: "deep_search", action: { type: "open_page", url: "https://news.example.com/ai-1" } } },
    { type: "call_completed", step: 1, call: { index: 0, id: "srvtoolu_01", status: "completed", page: { url: "https://news.example.com/ai-1", title: "国内 AI 新进展", published_at: null } } },
  ];
  const SEARCH_CALLS = [
    { index: 0, reasoning_content: "", calls: [{ index: 0, id: "srvtoolu_00", type: "deepseek_web_search", kind: "deep_search", action: { type: "search", queries: QUERIES }, status: "completed", sources: SRC, signature: "sig-0" }] },
    { index: 1, reasoning_content: "", calls: [{ index: 0, id: "srvtoolu_01", type: "deepseek_web_search", kind: "deep_search", action: { type: "open_page", url: "https://news.example.com/ai-1" }, status: "completed", page: { url: "https://news.example.com/ai-1", title: "国内 AI 新进展" }, signature: "sig-1" }] },
  ];
  const ANNOTATIONS = [
    { type: "url_citation", url_citation: { url: "https://news.example.com/ai-1", title: "国内 AI 新进展", start_index: 0, end_index: 20 } },
    { type: "url_citation", url_citation: { url: "https://news.example.com/ai-2", title: "国外模型发布", start_index: 21, end_index: 40 } },
  ];
  const GAP = 40;   // 数据块之间隔一会儿，让“忙碌中”的状态看得见
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    if (!url.includes("/chat/completions")) return realFetch(input, init);
    const body = JSON.parse(init.body);
    window.__WS__.requests.push(body);
    const script = window.__WS__.scripts.shift() || { type: "plain", text: "好的。" };
    const lines = [];
    const chunk = (obj) => lines.push("data: " + JSON.stringify(obj));
    const base = { id: "c", object: "chat.completion.chunk", created: 1, model: body.model };
    chunk({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: null, reasoning_content: "" }, finish_reason: null }] });
    if (script.type === "search" || script.type === "tool") {
      for (const ev of SEARCH_EVENTS) chunk({ ...base, choices: [{ index: 0, delta: {}, server_tool_event: ev, finish_reason: null }] });
    }
    if (script.type === "tool") {
      const args = JSON.stringify({ task: "chart-list", params: {} });
      chunk({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_probe_1", type: "function", function: { name: "task", arguments: args.slice(0, 12) } }] }, finish_reason: null }] });
      chunk({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(12) } }] }, finish_reason: null }] });
      // 完整的搜索记录和引用只在最后一个数据块里发一次
      chunk({ ...base, choices: [{ index: 0, delta: { server_tool_calls: SEARCH_CALLS, annotations: [] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 100, completion_tokens: 30 } });
    } else {
      const text = script.text ?? "最近的 AI 新闻有两条。";
      const third = Math.ceil(text.length / 3);
      for (const piece of [text.slice(0, third), text.slice(third, third * 2), text.slice(third * 2)]) {
        if (piece) chunk({ ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] });
      }
      chunk({ ...base, choices: [{ index: 0, delta: script.type === "search" ? { server_tool_calls: SEARCH_CALLS, annotations: ANNOTATIONS } : {}, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } });
    }
    lines.push("data: [DONE]");
    const stream = new ReadableStream({
      start(c) {
        const enc = new TextEncoder();
        lines.forEach((l, i) => setTimeout(() => c.enqueue(enc.encode(l + "\n\n")), i * GAP));
        setTimeout(() => c.close(), lines.length * GAP + 20);
      },
    });
    return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  };
})();
"""

HELPERS = r"""
const WS = window.__WS__;
const q = (s) => document.querySelector(s);
const qa = (s) => [...document.querySelectorAll(s)];
const prefs = () => { try { return JSON.parse(localStorage.getItem("sheetpi.ai.prefs.v1") || "{}"); } catch { return {}; } };
const serverTypes = (body) => (body.tools || []).map((t) => t.type).filter((t) => t !== "function");
const fnToolNames = (body) => (body.tools || []).filter((t) => t.type === "function").map((t) => t.function?.name);
const openSidebar = async () => {
  if (!q(".agent-sidebar")) qa("button").find((b) => (b.getAttribute("aria-label") || "").includes("打开智能侧边栏"))?.click();
  for (let i = 0; i < 30; i++) { await sleep(150); if (q('textarea[placeholder^="做什么"]')) break; }
  return !!q('textarea[placeholder^="做什么"]');
};
const busy = () => { const b = qa("button").find((x) => x.getAttribute("aria-label") === "压缩历史"); return b ? b.disabled : null; };
// 在聊天输入框里发一句话，等请求发出、做完
const send = async (text) => {
  const inp = q('textarea[placeholder^="做什么"]');
  if (!inp) return { error: "没找到聊天输入框" };
  const n0 = WS.requests.length;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(inp, text);
  inp.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(120);
  inp.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  for (let i = 0; i < 60 && WS.requests.length === n0; i++) await sleep(100);
  let idle = 0;
  for (let i = 0; i < 200; i++) { idle = busy() ? 0 : idle + 1; if (idle >= 4 && WS.requests.length > n0) break; await sleep(100); }
  await sleep(300);
  return { requests: WS.requests.length - n0 };
};
const webCards = () => qa(".agent-msg.web");
const toggle = () => q(".agent-web-toggle");
const lastAssistant = () => { const a = qa(".agent-msg.assistant"); return a[a.length - 1]?.querySelector(".agent-text-md")?.textContent?.trim() ?? ""; };
const msgs = (body) => body.messages;
const assistantWithSearch = (body) => msgs(body).filter((m) => m.role === "assistant" && Array.isArray(m.server_tool_calls) && m.server_tool_calls.length);
const systemText = (body) => msgs(body).filter((m) => m.role === "system").map((m) => String(m.content ?? "")).join("\n");
// 卡片是否紧挨在一条回复前面
const cardBeforeReply = (cardIndex) => { const all = qa(".agent-msg"); const i = all.indexOf(webCards()[cardIndex]); return i >= 0 && !!all[i + 1] && all[i + 1].classList.contains("assistant"); };
"""

FLOW = r"""
const out = {};
out.opened = await openSidebar();
// A. 开关打开：搜索后作答
WS.scripts.push({ type: "search", text: "最近的 AI 新闻有两条：国内新进展、国外模型发布。" });
out.a = await send("搜一下最近的 AI 新闻");
const r0 = WS.requests[0];
out.on_requestDeclaresServerTools = serverTypes(r0).join() === "deepseek_web_search,deepseek_read_url";
out.on_functionToolsStillThere = fnToolNames(r0).includes("task") && fnToolNames(r0).length >= 5;
out.on_manualSaysEnabled = systemText(r0).includes("联网：已开启") && systemText(r0).includes("不要说“连不上网”");
out.card_oneBeforeReply = webCards().length === 1 && cardBeforeReply(0);
out.card_queries = qa(".agent-msg.web .agent-web-query").map((e) => e.textContent).join("|") === "AI 新闻 2026年11月 国内|AI news November 2026";
out.card_sources = qa(".agent-msg.web .agent-web-sources a").map((e) => e.getAttribute("href")).join("|") === "https://news.example.com/ai-1|https://news.example.com/ai-2";
out.card_linksOpenSafely = qa(".agent-msg.web .agent-web-sources a").length === 2 && qa(".agent-msg.web .agent-web-sources a").every((e) => e.target === "_blank" && (e.rel || "").includes("noopener"));
const head = q(".agent-msg.web .agent-web-count")?.textContent ?? "";
out.card_header = head.includes("搜索 1 次") && head.includes("打开 1 个网页") && head.includes("2 处引用") && !head.includes("正在");
out.replyRendered = lastAssistant().includes("最近的 AI 新闻有两条");
out.toggleShownOn = toggle()?.classList.contains("on") === true && toggle()?.getAttribute("aria-pressed") === "true";
// B. 下一轮：历史里带着搜索记录
WS.scripts.push({ type: "plain", text: "不客气。" });
await send("谢谢");
const r1 = WS.requests[1];
const kept = assistantWithSearch(r1);
out.history_carriesServerToolCalls = kept.length === 1 && kept[0].server_tool_calls.length === 2 && kept[0].server_tool_calls[0].calls[0].signature === "sig-0";   // signature 在每次调用那一层
out.history_carriesAnnotations = Array.isArray(kept[0]?.annotations) && kept[0].annotations.length === 2;
out.history_stillDeclares = serverTypes(r1).join() === "deepseek_web_search,deepseek_read_url";
out.noCardForPlainAnswer = webCards().length === 1;
// C. 点输入框上方的按钮关闭
toggle()?.click(); await sleep(400);
out.toggleOff_button = toggle()?.classList.contains("on") === false && toggle()?.getAttribute("aria-pressed") === "false";
out.toggleOff_saved = prefs().webSearch === false;
WS.scripts.push({ type: "plain", text: "再见。" });
await send("下次见");
const r2 = WS.requests[2];
out.toggleOff_notDeclared = serverTypes(r2).length === 0 && fnToolNames(r2).includes("task");
out.toggleOff_manualSaysDisabled = systemText(r2).includes("联网：未开启") && systemText(r2).includes("不要凭记忆编造");
// D. 设置页的开关
q("button.settings-gear")?.click(); await sleep(500);
[...document.querySelectorAll(".settings-tab")].find((b) => b.textContent.trim() === "智能")?.click(); await sleep(300);
const label = [...document.querySelectorAll(".settings-group label")].find((l) => l.textContent.includes("联网搜索与阅读链接"));
const box = label?.querySelector('input[type="checkbox"]');
out.settings_checkboxExistsUnchecked = !!box && box.checked === false;
box?.click(); await sleep(400);
out.settings_checkSaves = box?.checked === true && prefs().webSearch === true;
[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "完成")?.click(); await sleep(500);
out.settings_syncsToggleButton = toggle()?.classList.contains("on") === true;
// E. 回复是函数调用的那一轮：搜索记录也要进历史
WS.scripts.push({ type: "tool" }); WS.scripts.push({ type: "plain", text: "现在没有图表。" });
await send("有哪些图表？");
const rAfter = WS.requests[4];
const keptTool = assistantWithSearch(rAfter).find((m) => Array.isArray(m.tool_calls) && m.tool_calls.length);
out.toolRound_historyKeepsSearch = !!keptTool && keptTool.server_tool_calls.length === 2 && msgs(rAfter).some((m) => m.role === "tool" && m.tool_call_id === keptTool.tool_calls[0].id);
// 第二张卡片后面紧跟的是工具消息（这一轮模型先搜索、再调用函数），再后面才是最终回答
out.toolRound_cardKept = webCards().length === 2 && (() => { const all = qa(".agent-msg"); const i = all.indexOf(webCards()[1]); const j = all.map((m) => m.classList.contains("assistant")).lastIndexOf(true); return i >= 0 && i < j; })();
out.toolRound_finalAnswer = lastAssistant().includes("现在没有图表");
out._raw = {
  serverTypes0: serverTypes(r0), fnTools0: fnToolNames(r0).length, head,
  cards: webCards().map((c) => c.querySelector(".agent-web-count")?.textContent),
  kept: kept.map((m) => ({ calls: m.server_tool_calls.length, ann: (m.annotations ?? []).length })),
  toggleTitle: toggle()?.getAttribute("title"),
};
return out;
"""


def prepare(send, ev, patch_prefs):
    """种入假 Key、改偏好、刷新。刷新后页面里的桩没了，由调用方重新装。"""
    # PLANT_KEY_JS 的末尾自带 return：改偏好要插在它前面，不然永远执行不到
    plant = vp.PLANT_KEY_JS.rstrip()
    assert plant.endswith("return true;"), "PLANT_KEY_JS 的结尾变了，检查这里的拼接"
    plant = plant[: -len("return true;")] + patch_prefs + "\nreturn true;\n"
    ev(js("window.__TMP_KEY__ = " + json.dumps(FAKE_KEY) + ";\n" + plant))
    vp.reload_and_wait(send, ev)


@probe("web_search_flow")
def _(send, ev):
    """开关打开 → 搜索过程卡片 → 多轮回传 → 按钮关闭 → 设置页开关 → 函数调用那一轮"""
    prepare(send, ev, r"""const p0 = JSON.parse(localStorage.getItem("sheetpi.ai.prefs.v1")); p0.webSearch = true; localStorage.setItem("sheetpi.ai.prefs.v1", JSON.stringify(p0));""")
    return ev(js(STUB + HELPERS + FLOW))


@probe("web_search_unsupported_model")
def _(send, ev):
    """deepseek-v4-pro 不声明服务端工具；按钮提示不支持；手册按“未开启”说明"""
    prepare(send, ev, r"""const p0 = JSON.parse(localStorage.getItem("sheetpi.ai.prefs.v1")); p0.webSearch = true; p0.model = "deepseek-v4-pro"; localStorage.setItem("sheetpi.ai.prefs.v1", JSON.stringify(p0));""")
    return ev(js(STUB + HELPERS + r"""
const out = {};
out.opened = await openSidebar();
out.prefIsOn = prefs().webSearch === true;
out.buttonNotOn = toggle()?.classList.contains("on") === false;
out.buttonExplains = (toggle()?.getAttribute("title") ?? "").includes("不支持");
WS.scripts.push({ type: "plain", text: "好的。" });
await send("你好");
const r0 = WS.requests[0];
out.notDeclared = serverTypes(r0).length === 0 && fnToolNames(r0).includes("task");
out.manualSaysDisabled = systemText(r0).includes("联网：未开启");
out.noCard = webCards().length === 0;
out._raw = { serverTypes: serverTypes(r0), title: toggle()?.getAttribute("title") };
return out;
"""))


def failed_flags(results):
    bad, total = [], 0

    def walk(x, path):
        nonlocal total
        if isinstance(x, dict):
            for k, v in x.items():
                if str(k).startswith("_"):
                    continue
                walk(v, f"{path}.{k}" if path else k)
        elif isinstance(x, list):
            for i, v in enumerate(x):
                walk(v, f"{path}[{i}]")
        elif x is True:
            total += 1
        elif x is False:
            bad.append(path)

    for name, res in results.items():
        if isinstance(res, dict) and "PROBE_ERROR" in res:
            bad.append(f"{name}: PROBE_ERROR {str(res['PROBE_ERROR'])[:200]}")
        else:
            walk(res, name)
    return bad, total


if __name__ == "__main__":
    results = run(PROBES)
    bad, total = failed_flags(results)
    print(f"\n===== {total} 项断言通过，{len(bad)} 项失败 =====")
    for b in bad:
        print("  ✗", b)
    sys.exit(1 if bad else 0)
