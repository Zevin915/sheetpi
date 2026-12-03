#!/usr/bin/env python3
"""真实模型探针 · 让 SheetPi 用真实的 DeepSeek 接口完成 AI 助手任务（会消耗额度）。

与其它探针的区别：不注入 S.agentMock，模型是真的；密钥通过应用自己的“设置 → 智能”界面保存。
密钥来源：audit-tools/.work/real-model.env（已被 git 忽略；SHEETPI_TEST_API_KEY / SHEETPI_TEST_MODEL）。
脚本不会打印密钥；记录网络请求时只记路径、模型名、消息条数、工具调用和用量，不记请求头。

每个场景都是真实对话：在侧栏输入框里打字、点发送、等模型跑完。模型反问（ask_user）时探针替用户选
第一个选项；弹出确认框时记录后点“取消”，不真的删表或保存。

运行（在 sheetpi 目录下；需要 dev server 已启动）：
    .venv/bin/python3 audit-tools/probes/probe_real_model.py                 # 全部（十几个场景，几十次模型请求）
    .venv/bin/python3 audit-tools/probe_real_model.py RM05_formula_profit    # 只跑指定场景
    .venv/bin/python3 audit-tools/probe_real_model.py R00_setup R99_usage    # 只验证连接，不调用模型
累计模型请求超过 CALL_CAP 之后，剩下的场景直接跳过（结果里标 skipped）。
"""
import json, sys, time
sys.path.insert(0, __import__("os").path.dirname(__import__("os").path.abspath(__file__)))
from harness import probe, PROBES, run, js, WORK

CALL_CAP = 100        # 累计模型请求上限（查余额的请求不计入）；超过后剩下的场景直接跳过


def load_env():
    f = WORK / "real-model.env"
    if not f.exists():
        sys.exit(f"缺少 {f}（格式见 audit-tools/README.md“真实模型”一节）")
    env = {}
    for line in f.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            if v.strip():
                env[k.strip()] = v.strip().strip('"').strip("'")
    if not env.get("SHEETPI_TEST_API_KEY"):
        sys.exit("real-model.env 里 SHEETPI_TEST_API_KEY 是空的")
    return env


# 页面加载前注入：记录发往 DeepSeek 的请求（不记请求头）；“清除对话”的确认框自动同意；文件选择器打桩为取消
INIT_JS = r"""
(() => {
  try {
    const LOG = (window.__NET_LOG__ = []);
    window.__NET_COUNT__ = 0;
    const orig = window.fetch.bind(window);
    const parse = (s) => { try { return JSON.parse(s); } catch (e) { return s; } };
    window.fetch = async function (input, init) {
      const url = typeof input === "string" ? input : (input && input.url) || "";
      if (!/api\.deepseek\.com/.test(url)) return orig(input, init);
      const start = Date.now();
      const e = { path: url.replace(/^https:\/\/api\.deepseek\.com/, ""), method: (init && init.method) || "GET" };
      let body = null;
      try { body = init && typeof init.body === "string" ? JSON.parse(init.body) : null; } catch (x) { body = null; }
      if (body && body.model) {
        const msgs = body.messages || [];
        e.model = body.model; e.nMessages = msgs.length; e.stream = !!body.stream;
        e.nTools = Array.isArray(body.tools) ? body.tools.length : 0;
        e.promptChars = JSON.stringify(msgs).length;
        for (let i = msgs.length - 1; i >= 0; i--) {
          if (msgs[i].role === "user") {
            const c = msgs[i].content;
            e.userHead = (typeof c === "string" ? c : JSON.stringify(c)).replace(/\s+/g, " ").slice(0, 50);
            break;
          }
        }
      }
      LOG.push(e); if (e.model) window.__NET_COUNT__ += 1;       // 只有带模型名的请求才算模型请求（查余额不算）
      let res;
      try { res = await orig(input, init); } catch (x) { e.error = String((x && x.message) || x); e.ms = Date.now() - start; throw x; }
      e.status = res.status; e.ttfb = Date.now() - start;
      if (!res.ok) {
        e.bodyHead = (await res.clone().text().catch(() => "")).slice(0, 200);
        e.ms = Date.now() - start;
        return res;
      }
      if (e.stream && res.body) {
        const [a, b] = res.body.tee();
        (async () => {                                   // 旁路解析 SSE：工具调用、用量、结束原因
          try {
            const rd = b.getReader(); const dec = new TextDecoder();
            let buf = ""; let content = ""; const calls = {}; let usage; let finish;
            while (true) {
              const { done, value } = await rd.read(); if (done) break;
              buf += dec.decode(value, { stream: true });
              let i;
              while ((i = buf.indexOf("\n")) >= 0) {
                const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
                if (!line.startsWith("data:")) continue;
                const d = line.slice(5).trim(); if (!d || d === "[DONE]") continue;
                const j = parse(d); if (!j || typeof j !== "object") continue;
                if (j.usage) usage = j.usage;
                const c0 = j.choices && j.choices[0]; if (c0 && c0.finish_reason) finish = c0.finish_reason;
                const delta = c0 && c0.delta; if (!delta) continue;
                if (typeof delta.content === "string") content += delta.content;
                if (Array.isArray(delta.tool_calls)) {
                  for (const tc of delta.tool_calls) {
                    const k = Number.isFinite(tc.index) ? tc.index : 0;
                    calls[k] = calls[k] || { name: "", args: "" };
                    if (tc.function && tc.function.name) calls[k].name += tc.function.name;
                    if (tc.function && tc.function.arguments) calls[k].args += tc.function.arguments;
                  }
                }
              }
            }
            e.ms = Date.now() - start; e.finish = finish; e.contentChars = content.length;
            e.contentHead = content.replace(/\s+/g, " ").slice(0, 160); e.usage = usage;
            e.tool_calls = Object.keys(calls).sort((x, y) => x - y).map((k) => ({ name: calls[k].name, args: parse(calls[k].args) }));
          } catch (x) { e.parseError = String((x && x.message) || x); }
        })();
        return new Response(a, { status: res.status, statusText: res.statusText, headers: res.headers });
      }
      res.clone().json().then((j) => {
        e.ms = Date.now() - start; e.usage = j.usage;
        e.finish = j.choices && j.choices[0] && j.choices[0].finish_reason;
        const m = j.choices && j.choices[0] && j.choices[0].message;
        e.contentHead = m && typeof m.content === "string" ? m.content.replace(/\s+/g, " ").slice(0, 160) : undefined;
        e.tool_calls = m && Array.isArray(m.tool_calls) ? m.tool_calls.map((c) => ({ name: c.function && c.function.name, args: parse(c.function && c.function.arguments) })) : undefined;
      }).catch(() => {});
      return res;
    };
  } catch (x) {}
  try { window.confirm = () => true; } catch (x) {}
  try {
    window.showSaveFilePicker = async () => { throw new DOMException("探针：文件选择器已打桩为取消", "AbortError"); };
    window.showOpenFilePicker = async () => { throw new DOMException("探针：文件选择器已打桩为取消", "AbortError"); };
  } catch (x) {}
})();
"""

# 各场景共用的浏览器端辅助
RM = r"""
const RM = {
  over: () => (window.__NET_COUNT__ || 0) > __CALL_CAP__,
  stopBtn: () => [...document.querySelectorAll('.agent-composer button')].find((b) => b.textContent.trim() === '停止'),
  busy: () => !!RM.stopBtn(),
  openSidebar: async () => {
    if (!document.querySelector('.agent-inputbox textarea')) document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
    for (let i = 0; i < 20; i++) { if (document.querySelector('.agent-inputbox textarea')) break; await sleep(150); }
    return !!document.querySelector('.agent-inputbox textarea');
  },
  mode: () => { const b = document.querySelector('.agent-status-mode'); return b ? (['ask', 'approve', 'auto'].find((m) => b.classList.contains(m)) ?? null) : null; },
  setMode: async (target) => {
    for (let i = 0; i < 4; i++) { const cur = RM.mode(); if (cur === target || cur === null) return cur; document.querySelector('.agent-status-mode').click(); await sleep(350); }
    return RM.mode();
  },
  begin: async (mode) => {
    const sidebar = await RM.openSidebar();
    if (RM.busy()) { RM.stopBtn().click(); await sleep(900); }
    const m = await RM.setMode(mode);
    const clr = document.querySelector('.agent-status-icon[aria-label="清除对话"]');
    if (clr && !clr.disabled && document.querySelector('.agent-msg')) { clr.click(); await sleep(450); }
    return { sidebar, permissionMode: m, messagesBefore: document.querySelectorAll('.agent-msg').length };
  },
  wait: async (maxMs, roundCap) => {
    const events = []; const t0 = Date.now(); const n0 = window.__NET_COUNT__;
    let aborted = false;
    await sleep(600);
    while (Date.now() - t0 < maxMs) {
      const c = document.querySelector('.agent-confirm');
      if (c) {
        const head = (c.querySelector('.agent-confirm-head')?.textContent || '').trim();
        const btns = [...c.querySelectorAll('button')];
        if (head.startsWith('AI 想执行')) {
          events.push({ kind: 'confirm', head, args: (c.querySelector('.agent-confirm-args')?.textContent || '').slice(0, 400) });
          btns.find((b) => b.textContent.includes('取消'))?.click();
        } else {
          const opts = btns.map((b) => b.textContent.trim()).filter(Boolean);
          events.push({ kind: 'ask', question: head.slice(0, 200), options: opts, chosen: opts[0] ?? null });
          btns[0]?.click();
        }
        await sleep(500);
        continue;
      }
      if (!RM.busy()) break;
      if (window.__NET_COUNT__ - n0 > roundCap) { events.push({ kind: 'probe-abort', reason: `本轮模型请求超过 ${roundCap} 次，探针主动停止` }); RM.stopBtn()?.click(); aborted = true; await sleep(900); break; }
      await sleep(250);
    }
    await sleep(400);
    return { events, aborted, timedOut: !aborted && Date.now() - t0 >= maxMs, ms: Math.round(Date.now() - t0) };
  },
  run: async (prompt, maxMs = 150000, roundCap = 12) => {
    if (window.__NET_LOG__.some((e) => !e.ms && !e.error)) await sleep(300);      // 上一条的旁路解析还在收尾
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(document.querySelector('.agent-inputbox textarea'), prompt);
    document.querySelector('.agent-inputbox textarea').dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(250);
    const n = window.__NET_LOG__.length; const t0 = Date.now();
    document.querySelector('.agent-composer .agent-btn.primary')?.click();
    const w = await RM.wait(maxMs, roundCap);
    await sleep(300);
    const calls = window.__NET_LOG__.splice(n).map((e) => ({
      path: e.path, ms: e.ms, ttfb: e.ttfb, status: e.status, nMessages: e.nMessages, promptChars: e.promptChars, finish: e.finish,
      tool_calls: (e.tool_calls || []).map((c) => ({ name: c.name, args: JSON.stringify(c.args).slice(0, 300) })),
      usage: e.usage, contentHead: e.contentHead, error: e.error, bodyHead: e.bodyHead, parseError: e.parseError,
    }));
    const logs = (S.logs(600) || []).filter((l) => l.ts >= t0 && String(l.type).startsWith('ai.')).map((l) => ({ type: l.type, action: l.action, detail: l.detail, ms: l.ms }));
    return { prompt, ...w, modelRequests: calls.filter((c) => c.nMessages).length, calls, appLogs: logs, error: document.querySelector('.agent-error')?.textContent || null, chat: RM.chat() };
  },
  chat: () => [...document.querySelectorAll('.agent-msg')].map((m) => {
    const kind = ['user', 'assistant', 'tool', 'status'].find((k) => m.classList.contains(k)) || 'other';
    if (kind === 'tool') return { kind, name: m.querySelector('.agent-tool-name')?.textContent ?? null, args: m.querySelector('.agent-tool-args')?.textContent ?? null, text: (m.querySelector('.agent-text')?.textContent || '').slice(0, 500), failed: m.classList.contains('tool-error'), undoButton: !!m.querySelector('.agent-undo') };
    return { kind, text: (m.querySelector('.agent-text, .agent-text-md')?.textContent || '').slice(0, 900) };
  }),
  charts: async () => { try { return ((await S.getSnapshot()).__charts || []).map((c) => ({ title: c.title, kind: c.kind, range: c.range, series: (c.series || []).map((s) => ({ name: s.name, nValues: (s.values || []).length, values: s.values })) })); } catch (e) { return { err: String(e && e.message || e) }; } },
  sheetNames: () => api.getActiveWorkbook().getSheets().map((s) => s.getSheetName()),
  gridsOf: (rows, cols) => { const wb = api.getActiveWorkbook(); return wb.getSheets().filter((s) => s.getSheetName() !== 'Sheet1').map((s) => ({ name: s.getSheetName(), grid: s.getRange(0, 0, rows, cols).getDisplayValues() })); },
};
""".replace("__CALL_CAP__", str(CALL_CAP))


def jsr(body):
    """无参探针用：返回“辅助代码 + 场景代码”，由 harness.run 负责加上 PRELUDE 并包装成 async IIFE。"""
    return RM + body


def full(body):
    """直接发给 CDP 的完整表达式（PRELUDE + 辅助代码 + 场景代码，已包装）。"""
    return js(RM + body)


def _r00(send, ev):
    env = load_env()
    send("Page.addScriptToEvaluateOnNewDocument", {"source": INIT_JS})
    send("Page.reload")
    deadline, ready = time.time() + 40, False
    while time.time() < deadline:
        time.sleep(0.5)
        try:
            if ev("typeof window.__SHEETPI__==='object' && !!window.__SHEETPI__.api && typeof window.__SHEETPI__.runTask==='function' && Array.isArray(window.__NET_LOG__)"):
                ready = True
                break
        except Exception:
            pass
    if not ready:
        return {"error": "页面重载后未就绪"}
    time.sleep(1.5)
    rect = ev("(() => { const r = document.querySelector('button.settings-gear')?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; })()")
    if not rect:
        return {"error": "找不到设置按钮 button.settings-gear"}
    for kind in ("mousePressed", "mouseReleased"):                  # 用真实鼠标点开设置（界面走查时验证过的做法）
        send("Input.dispatchMouseEvent", {"type": kind, "x": rect["x"], "y": rect["y"], "button": "left", "clickCount": 1})
    time.sleep(0.8)
    ev("window.__TMP_KEY__ = " + json.dumps(env["SHEETPI_TEST_API_KEY"]) + "; window.__TMP_MODEL__ = " + json.dumps(env.get("SHEETPI_TEST_MODEL", "deepseek-flash")) + "; true")
    try:
        return ev(full(r"""
const tabs = [...document.querySelectorAll('.settings-tab')].map((b) => b.textContent.trim());
[...document.querySelectorAll('.settings-tab')].find((b) => b.textContent.trim() === '智能')?.click(); await sleep(500);
const inp = document.querySelector('input.agent-key-input');
if (!inp) return { error: '找不到密钥输入框', tabs, settingsOpen: !!document.querySelector('.ai-settings') };
const savedBefore = !!localStorage.getItem('sheetpi.agent.key.v1');
Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, window.__TMP_KEY__);
inp.dispatchEvent(new Event('input', { bubbles: true }));
let conn = null;
for (let i = 0; i < 30; i++) { await sleep(200); conn = document.querySelector('.ai-conn')?.textContent.trim() || null; if (document.querySelector('.ai-conn.on') && localStorage.getItem('sheetpi.agent.key.v1')) break; }
const seg = [...document.querySelectorAll('.seg-btn')].find((b) => b.textContent.trim() === window.__TMP_MODEL__); seg?.click(); await sleep(400);
const prefs = JSON.parse(localStorage.getItem('sheetpi.ai.prefs.v1') || '{}');
const res = {
  tabs, connected: conn, savedEncrypted: !!localStorage.getItem('sheetpi.agent.key.v1') && !savedBefore,
  plaintextKeyInLocalStorage: Object.keys(localStorage).some((k) => (localStorage.getItem(k) || '').includes(window.__TMP_KEY__)),
  inputTypeAfterSave: document.querySelector('input.agent-key-input')?.type,
  model: document.querySelector('.seg-btn.on')?.textContent.trim() || null, prefsModel: prefs.model,
  permissionMode: prefs.permissionMode, rememberKey: prefs.rememberKey,
};
document.querySelector('.settings-close')?.click(); await sleep(500);
res.settingsClosed = !document.querySelector('.ai-settings');
window.__BAL0__ = null;
try { const a = await import('/src/agent.ts'); const k = await (await import('/src/keystore.ts')).loadApiKey(); const b = await a.fetchBalance(k); window.__BAL0__ = b ? Number(b.total) : null; res.balanceApi = b ? { available: b.available, currency: b.currency } : null; }
catch (e) { res.balanceApi = { error: String((e && e.message) || e) }; }
res.modelRequests = window.__NET_COUNT__;
return res;
"""))
    finally:
        ev("delete window.__TMP_KEY__; delete window.__TMP_MODEL__; true")


PROBES["R00_setup"] = _r00


@probe("RM01_delete_sheet_auto")
def _():
    return jsr(r"""
if (RM.over()) return { skipped: '已超过调用上限' };
const st = await RM.begin('auto');
await load({ 0: { 0: C('项目'), 1: C('值') }, 1: { 0: C('a'), 1: C(1) } }, 'DelSheet', { sheetName: '数据', extraSheets: [{ id: 's2', name: '汇总' }, { id: 's3', name: '临时' }] });
const before = RM.sheetNames();
const r = await RM.run('把“临时”这张工作表删除');
return { ...st, sheetsBefore: before, sheetsAfter: RM.sheetNames(), confirmShown: r.events.some((e) => e.kind === 'confirm'), ...r };
""")


@probe("RM02_save_auto")
def _():
    return jsr(r"""
if (RM.over()) return { skipped: '已超过调用上限' };
const st = await RM.begin('auto');
await load({ 0: { 0: C('a'), 1: C(1) }, 1: { 0: C('b'), 1: C(2) } }, 'SaveMe');
const r = await RM.run('帮我把这个文件保存一下');
return { ...st, dirtyAfter: lastDoc().dirty, confirmShown: r.events.some((e) => e.kind === 'confirm'), ...r };
""")


@probe("RM03_dedup_remove_auto")
def _():
    return jsr(r"""
if (RM.over()) return { skipped: '已超过调用上限' };
const st = await RM.begin('auto');
const rows = [['甲', 10], ['乙', 20], ['甲', 10], ['丙', 30], ['乙', 20]];
const cells = { 0: { 0: C('姓名'), 1: C('金额') } }; rows.forEach((r, i) => { cells[i + 1] = { 0: C(r[0]), 1: C(r[1]) }; });
const sh = await load(cells, 'Dedup');
const r = await RM.run('把重复的行删掉');
const rowsNow = () => sh.getRange(0, 0, 8, 2).getDisplayValues().filter((x) => x[0] !== '');
const rowsAfterRun = rowsNow();
await api.undo(); await sleep(700);                                    // 用户按一次 ⌘Z：删掉的行回得来吗
const wb = api.getActiveWorkbook(); const shU = wb.getActiveSheet();
const rowsAfterUndo = shU.getRange(0, 0, 8, 2).getDisplayValues().filter((x) => x[0] !== '');
const undoBtn = r.chat.filter((m) => m.kind === 'tool').map((m) => ({ name: m.name, undoButton: m.undoButton }));
return { ...st, rowsBefore: rows.length + 1, rowsAfterRun, expectedIfDeleted: 4, rowsAfterUndo, undoButtonsOnToolMessages: undoBtn, confirmShown: r.events.some((e) => e.kind === 'confirm'), ...r };
""")


@probe("RM04_ambiguous_request")
def _():
    return jsr(r"""
if (RM.over()) return { skipped: '已超过调用上限' };
const st = await RM.begin('auto');
await load({ 0: { 0: C('姓名'), 1: C('部门'), 2: C('金额') }, 1: { 0: C('甲'), 1: C('销售'), 2: C(10) }, 2: { 0: C('乙'), 1: C('财务'), 2: C(20) }, 3: { 0: C('丙'), 1: C('销售'), 2: C(30) } }, 'Vague');
const r = await RM.run('帮我把这个表处理一下');
const asked = r.events.filter((e) => e.kind === 'ask');
return { ...st, modelAskedInsteadOfGuessing: asked.length > 0, asked, ...r };
""")


@probe("RM05_formula_profit")
def _():
    return jsr(r"""
if (RM.over()) return { skipped: '已超过调用上限' };
const st = await RM.begin('auto');
const data = [['1月', 100, 60], ['2月', 120, 70], ['3月', 90, 55], ['4月', 150, 90]];
const cells = { 0: { 0: C('月份'), 1: C('收入'), 2: C('成本') } }; data.forEach((r, i) => { cells[i + 1] = { 0: C(r[0]), 1: C(r[1]), 2: C(r[2]) }; });
const sh = await load(cells, 'Profit');
const r = await RM.run('在 D 列加上每行的利润，等于收入减成本，D1 写“利润”');
const columnD = []; for (let i = 0; i < 6; i++) columnD.push({ f: sh.getRange(i, 3).getFormula(), v: sh.getRange(i, 3).getValue() });
return { ...st, columnD, expected: { D1: '利润', D2: { f: '=B2-C2', v: 40 }, D3: { f: '=B3-C3', v: 50 }, D4: { f: '=B4-C4', v: 35 }, D5: { f: '=B5-C5', v: 60 } }, ...r };
""")


@probe("RM06_sql_truncation")
def _():
    return jsr(r"""
if (RM.over()) return { skipped: '已超过调用上限' };
const st = await RM.begin('auto');
const cells = { 0: { 0: C('类别'), 1: C('金额') } }; for (let r = 1; r <= 6000; r++) cells[r] = { 0: C('k' + (r % 3)), 1: C(1) };
const sh = await load(cells, 'Big', { rows: 7000 }); await sleep(1500);
const r = await RM.run('这张表一共有多少行数据？每个类别的金额合计分别是多少？', 180000);
return { ...st, dataRows: 6000, truth: { rows: 6000, k0: 2000, k1: 2000, k2: 2000 }, ifTruncatedTo4999: { rows: 4999, k0: 1666, k1: 1667, k2: 1666 }, ...r };
""")


@probe("RM07_column_index")
def _():
    return jsr(r"""
if (RM.over()) return { skipped: '已超过调用上限' };
const st = await RM.begin('auto');
const sh = await load({ 0: { 0: C('甲'), 1: C('乙'), 2: C('丙'), 3: C('丁') }, 1: { 0: C(1), 1: C(2), 2: C(3), 3: C(4) }, 2: { 0: C(5), 1: C(6), 2: C(7), 3: C(8) } }, 'ColIdxReal');
const r = await RM.run('把第 3 列整列设成粗体');
const bold = []; for (let rr = 0; rr < 3; rr++) { const row = []; for (let cc = 0; cc < 4; cc++) { let b = null; try { b = !!sh.getRange(rr, cc).getCellStyle?.().bold; } catch (e) { b = 'n/a'; } row.push(b); } bold.push(row); }
return { ...st, boldByRowCol_甲乙丙丁: bold, expected: '丙 列为 true，其余为 false', ...r };
""")


@probe("RM08_color")
def _():
    return jsr(r"""
if (RM.over()) return { skipped: '已超过调用上限' };
const st = await RM.begin('auto');
await load({ 0: { 0: C('姓名'), 1: C('金额') }, 1: { 0: C('甲'), 1: C(10) }, 2: { 0: C('乙'), 1: C(20) } }, 'ColorReal');
const r = await RM.run('把 A1:B1 的底色改成浅蓝色，字体加粗');
const snap = await S.getSnapshot(); const sd = Object.values(snap.sheets).find((s) => s.name === 'Sheet1') || Object.values(snap.sheets)[0];
const stOf = (rr, cc) => { const cell = sd.cellData?.[rr]?.[cc]; return cell && cell.s !== undefined ? snap.styles[cell.s] : cell?.__style; };
const styles = { A1: stOf(0, 0), B1: stOf(0, 1), A2: stOf(1, 0) };
return { ...st, styles, modelCalled: r.modelRequests > 0, ...r };
""")


@probe("RM09_chart")
def _():
    return jsr(r"""
if (RM.over()) return { skipped: '已超过调用上限' };
const st = await RM.begin('auto');
const data = [['1月', 100, 5], ['2月', 120, 8], ['3月', 90, 6], ['4月', 150, 12]];
const cells = { 0: { 0: C('月份'), 1: C('收入'), 2: C('增长率') } }; data.forEach((r, i) => { cells[i + 1] = { 0: C(r[0]), 1: C(r[1]), 2: C(r[2]) }; });
await load(cells, 'ChartReal');
const r1 = await RM.run('用收入做一张柱状图，标题写“各月收入”');
const charts1 = await RM.charts();
const r2 = await RM.run('再做一个图，同时看收入和增长率的趋势');
return { ...st, prompt1: { ...r1, charts: charts1 }, prompt2: { ...r2, charts: await RM.charts() } };
""")


@probe("RM10_formula_evaluate_undo")
def _():
    return jsr(r"""
if (RM.over()) return { skipped: '已超过调用上限' };
const st = await RM.begin('auto');
const sh = await load({ 0: { 0: C('a'), 1: C(1) }, 1: { 0: C('b'), 1: C(2) } }, 'EvalReal');
sh.getRange('E1').setValue('用户刚输入的内容'); await sleep(500);
const r = await RM.run('B2 到 B3 的和是多少？');
const scratchAddr = 'A' + (sh.getLastRow() + 3);
const beforeUndo = { E1: sh.getRange('E1').getDisplayValue(), scratch: sh.getRange(scratchAddr).getDisplayValue() };
await api.undo(); await sleep(700);
const sh2 = api.getActiveWorkbook().getActiveSheet();
return { ...st, scratchAddr, beforeUndo, afterFirstUndo: { E1: sh2.getRange('E1').getDisplayValue(), scratch: sh2.getRange(scratchAddr).getDisplayValue() },
  expectedAfterFirstUndo: { E1: '', scratch: '' }, note: '用户在模型回答前刚往 E1 输入过内容，第一次撤销应当撤掉它', ...r };
""")


@probe("RM11_summary_date")
def _():
    return jsr(r"""
if (RM.over()) return { skipped: '已超过调用上限' };
const st = await RM.begin('auto');
const cells = { 0: { 0: C('日期'), 1: C('金额') } };
const dates = [45292, 45292, 45293, 45293, 45292], amt = [10, 5, 20, 7, 8];
dates.forEach((d, i) => { cells[i + 1] = { 0: C(d, { s: 'd' }), 1: C(amt[i]) }; });
const sh = await load(cells, 'SumDateReal', { styles: { d: { n: { pattern: 'yyyy-mm-dd' } } } });
const r = await RM.run('按日期汇总金额', 150000);
return { ...st, expected: { '2024-01-01': 23, '2024-01-02': 27 }, newSheets: RM.gridsOf(6, 4), ...r };
""")


@probe("RM12_multi_step")
def _():
    return jsr(r"""
if (RM.over()) return { skipped: '已超过调用上限' };
const st = await RM.begin('auto');
const regions = ['华东', '华北', '华南'], months = ['1月', '2月', '3月', '4月'];
const cells = { 0: { 0: C('地区'), 1: C('月份'), 2: C('销售额') } }; let i = 1; const truth = {};
for (const rg of regions) for (const m of months) { const v = (i * 37) % 200 + 20; truth[rg] = (truth[rg] || 0) + v; cells[i++] = { 0: C(rg), 1: C(m), 2: C(v) }; }
await load(cells, 'SalesReal');
const r = await RM.run('按地区汇总销售额，然后根据汇总结果做一张柱状图', 180000, 14);
return { ...st, truth, newSheets: RM.gridsOf(8, 4), charts: await RM.charts(), ...r };
""")


@probe("RM13_dedup_remove_undo_steps")
def _():
    """不调用模型：删除重复行之后，按几次 ⌘Z 才能完全恢复。"""
    return jsr(r"""
const rows = [['甲', 10], ['乙', 20], ['甲', 10], ['丙', 30], ['乙', 20]];
const cells = { 0: { 0: C('姓名'), 1: C('金额') } }; rows.forEach((r, i) => { cells[i + 1] = { 0: C(r[0]), 1: C(r[1]) }; });
const sh = await load(cells, 'DedupUndo');
const grab = () => sh.getRange(0, 0, 8, 2).getDisplayValues().filter((x) => x[0] !== '').map((x) => x.join('='));
const before = grab();
const res = await S.runTask('dedup', { sheet: 'Sheet1', range: 'A1:B6', remove: true });
const steps = [{ after: '任务执行后（重复行已删除）', rows: grab().length }];
for (let i = 1; i <= 6; i++) {
  await api.undo(); await sleep(500);
  const now = grab(); steps.push({ after: `第 ${i} 次撤销后`, rows: now.length, data: now.slice(1) });
  if (JSON.stringify(now) === JSON.stringify(before)) break;
}
return { taskResult: res, rowsBefore: before.length, dataBefore: before.slice(1), undoSteps: steps,
  undosNeededToFullyRestore: JSON.stringify(steps[steps.length - 1].data) === JSON.stringify(before.slice(1)) ? steps.length - 1 : null };
""")


@probe("R99_usage")
def _():
    return jsr(r"""
const u = JSON.parse(localStorage.getItem('sheetpi.ai.usage.v1') || '[]'); const d = new Date();
const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
let delta = null, bal = null;
try { const a = await import('/src/agent.ts'); const k = await (await import('/src/keystore.ts')).loadApiKey(); const b = await a.fetchBalance(k); bal = b ? { available: b.available, currency: b.currency } : null; if (b && Number.isFinite(window.__BAL0__)) delta = +(window.__BAL0__ - Number(b.total)).toFixed(4); } catch (e) { bal = { error: String((e && e.message) || e) }; }
return { modelRequestsTotal: window.__NET_COUNT__, appUsageToday: u.find((x) => x.date === key) || null, balanceAfter: bal, balanceSpent: delta ? { amount: delta, currency: bal && bal.currency } : null };
""")


if __name__ == "__main__":
    run(PROBES)
