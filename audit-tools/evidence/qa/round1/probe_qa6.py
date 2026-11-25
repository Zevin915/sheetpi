#!/usr/bin/env python3
"""QA 验收探针 6：AI 三类权限模式 / 撤销按钮 / @# 引用 / 2.28 定位按钮（全部用 S.agentMock，不出声、不连模型）。

运行：.venv/bin/python3 audit-tools/.work/qa/probe_qa6.py
"""
import json, os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "probes"))
from harness import probe, PROBES, run, js, WORK  # noqa: E402


def poll(send, ev, start_expr, var, max_s=120):
    ev(start_expr)
    t0 = time.time()
    while time.time() - t0 < max_s:
        time.sleep(0.8)
        v = ev(f"window.{var} === undefined ? null : JSON.stringify(window.{var})")
        if v:
            return json.loads(v)
    return {"PROBE_TIMEOUT": True}


@probe("Q50_ai_mode_matrix")
def _(send, ev):
    start = r"""
(async () => {
const S = window.__SHEETX__; const sleep = (ms) => new Promise(r => setTimeout(r, ms)); const api = S.api;
window.__q50 = undefined; const log = []; window.__q50log = log;
try {
  const snap = mk({ 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('a'), 1: C(5) }, 2: { 0: C('b'), 1: C(7) } }, 'AIModes',
    { extraSheets: [{ id: 's2', name: 'Sheet2' }] });
  await S.loadSnapshot(snap, 'AIModes.xlsx', null); await sleep(1000);
  if (!document.querySelector('.agent-sidebar')) document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
  await sleep(800);
  const ta = document.querySelector('.agent-inputbox textarea');
  if (!ta) { window.__q50 = { err: 'sidebar textarea missing' }; return; }
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  const sendText = async (text) => { setter.call(ta, text); ta.dispatchEvent(new Event('input', { bubbles: true })); await sleep(150); document.querySelector('.agent-composer .agent-btn.primary')?.click(); };
  const modeBtn = () => document.querySelector('.agent-status-mode');
  const setMode = async (want) => { for (let i = 0; i < 4 && modeBtn()?.textContent.trim() !== want; i++) { modeBtn().click(); await sleep(400); } return modeBtn()?.textContent.trim(); };
  const waitIdle = async (ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const conf = document.querySelector('.agent-confirm'); if (conf) return 'confirm'; if (!document.querySelector('.agent-msg.status')) return 'idle'; await sleep(120); } return 'timeout'; };
  const sh = () => api.getActiveWorkbook().getActiveSheet();
  const bold = (addr) => { try { const cs = sh().getRange(addr).getCellStyle?.() ?? {}; return { bold: !!cs.bold, inCell: cs }; } catch (e) { return { ERR: String(e) }; } };
  const runOne = async (label, name, args, act) => {
    let fired = 0;
    S.agentMock = async () => { fired++; return fired === 1
      ? { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'x', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] }
      : { choices: [{ message: { role: 'assistant', content: '完成' } }] }; };
    await sendText(label);
    const st = await waitIdle(5000);
    let clicked = null;
    if (st === 'confirm') {
      const btns = [...document.querySelectorAll('.agent-confirm .agent-btn')];
      const b = act === 'execute' ? btns.find(x => x.textContent.includes('执行')) : btns.find(x => x.textContent.includes('取消'));
      if (b) { b.click(); clicked = b.textContent.trim(); }
      await sleep(500); await waitIdle(4000);
    }
    await sleep(300);
    return { state: st, clicked, boldB2: bold('B2'), sheets: api.getActiveWorkbook().getSheets().map(s => s.getSheetName()), lastMsg: [...document.querySelectorAll('.agent-msg.assistant .agent-text')].slice(-1)[0]?.textContent?.slice(0, 80) ?? null };
  };
  const out = { modes: {} };
  // ask：写操作应被拒绝、不弹确认
  out.modes.current = await setMode('问答');
  out.ask = await runOne('把 B2 加粗', 'task', { task: 'format-style', params: { range: 'B2', style: { bold: true } } }, null);
  // approve：取消 → 不改；执行 → 改
  out.modes.approve = await setMode('审批');
  out.approveCancel = await runOne('把 B2 加粗', 'task', { task: 'format-style', params: { range: 'B2', style: { bold: true } } }, 'cancel');
  out.approveExecute = await runOne('把 B2 加粗', 'task', { task: 'format-style', params: { range: 'B2', style: { bold: true } } }, 'execute');
  // auto：写操作不确认；删除表要确认
  out.modes.auto = await setMode('自主');
  out.autoWrite = await runOne('把 B2 加粗', 'task', { task: 'format-style', params: { range: 'B2', style: { bold: true } } }, null);
  out.autoDanger = await runOne('删除 Sheet2', 'task', { task: 'delete-sheet', params: { name: 'Sheet2' } }, 'cancel');
  delete S.agentMock;
  window.__q50 = out;
} catch (e) { window.__q50 = { err: String(e && e.stack || e) }; }
})();
"""
    out = poll(send, ev, "void (" + js(start) + ")", "__q50", 150)
    out["steps"] = ev("JSON.stringify(window.__q50log)")
    return out


@probe("Q51_locate_and_undo_and_refs")
def _(send, ev):
    ev(js(r"""
const cells = { 0: { 0: C('名'), 1: C('值') } };
for (let r = 1; r < 300; r++) cells[r] = { 0: C('r' + r), 1: C(r) };
const sh = await load(cells, 'LocateUndo', { rows: 400 });
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(500);
if (!document.querySelector('.agent-sidebar')) document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
await sleep(800);
return true;
"""))
    out = {}
    # 权限模式 → 审批（点击循环，等 React 更新后再判断）
    for _ in range(5):
        if ev("document.querySelector('.agent-status-mode')?.textContent?.trim()") == "审批":
            break
        ev("document.querySelector('.agent-status-mode')?.click(); true")
        time.sleep(0.6)
    out["mode"] = ev("document.querySelector('.agent-status-mode')?.textContent?.trim()")
    # 发一个带 range 的写任务，确认框里点“在表中定位”
    out["locate"] = ev(js(r"""
const ta = document.querySelector('.agent-inputbox textarea');
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
setter.call(ta, '把 A60:C61 加粗'); ta.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(200);
let fired = 0;
S.agentMock = async () => { fired++; return fired === 1
  ? { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'x', type: 'function', function: { name: 'task', arguments: JSON.stringify({ task: 'format-style', params: { range: 'A60:C61', style: { bold: true } } }) } }] } }] }
  : { choices: [{ message: { role: 'assistant', content: '完成' } }] }; };
document.querySelector('.agent-composer .agent-btn.primary')?.click();
for (let i = 0; i < 50; i++) { if (document.querySelector('.agent-confirm')) break; await sleep(120); }
const btn = [...document.querySelectorAll('.agent-confirm .agent-btn')].find(b => b.textContent.includes('在表中定位'));
const shown = !!btn;
if (btn) btn.click();
await sleep(1000);
const sh = api.getActiveWorkbook().getActiveSheet();
const ir = sh.getSelection().getActiveRange().getRange();
const vr = sh.getVisibleRange?.();
const cancel = [...document.querySelectorAll('.agent-confirm .agent-btn')].find(b => b.textContent.includes('取消'));
if (cancel) cancel.click();
await sleep(500);
delete S.agentMock;
return { confirmShown: shown, selection: { startRow: ir.startRow, startCol: ir.startColumn, endRow: ir.endRow, endCol: ir.endColumn }, visible: vr ? { startRow: vr.startRow, endRow: vr.endRow } : null, toast: document.querySelector('.toast')?.textContent ?? null };
"""))
    # 撤销按钮：色阶任务返回 undoable，点消息里的“撤销”（先切到自主，避免等确认）
    for _ in range(5):
        if ev("document.querySelector('.agent-status-mode')?.textContent?.trim()") == "自主":
            break
        ev("document.querySelector('.agent-status-mode')?.click(); true")
        time.sleep(0.6)
    out["undoMode"] = ev("document.querySelector('.agent-status-mode')?.textContent?.trim()")
    out["undo"] = ev(js(r"""
const sh = api.getActiveWorkbook().getActiveSheet();
sh.setActiveRange(sh.getRange(1, 1, 4, 1)); await sleep(400);
const ta = document.querySelector('.agent-inputbox textarea');
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
setter.call(ta, '把这几格上色阶'); ta.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(200);
let fired = 0;
S.agentMock = async () => { fired++; return fired === 1
  ? { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'x', type: 'function', function: { name: 'task', arguments: JSON.stringify({ task: 'conditional-format', params: { action: 'highRed' } }) } }] } }] }
  : { choices: [{ message: { role: 'assistant', content: '完成' } }] }; };
document.querySelector('.agent-composer .agent-btn.primary')?.click();
for (let i = 0; i < 60; i++) { if (document.querySelector('.agent-undo')) break; await sleep(120); }
const undoBtn = document.querySelector('.agent-undo');
const undoShown = !!undoBtn;
const bgBefore = [1,2,3,4].map(r => String(sh.getRange(r, 1).getBackground?.() ?? ''));
if (undoBtn) undoBtn.click();
await sleep(1000);
const bgAfter = [1,2,3,4].map(r => String(sh.getRange(r, 1).getBackground?.() ?? ''));
delete S.agentMock;
return { undoShown, bgBefore, bgAfter, toast: document.querySelector('.toast')?.textContent ?? null };
"""))
    # @/# 引用的纯函数 + 输入建议
    out["parseRefs"] = ev(js(r"""
const { parseRefs } = await import('/src/AgentSidebar.tsx');
const cat = { sheets: ['Sheet1', 'Sheet2'], workbooks: ['LocateUndo.xlsx'], charts: [], pages: [] };
return { at: parseRefs('@Sheet1 看一下', cat, 'Sheet1'), hashRange: parseRefs('对比 #A1:B2', cat, 'Sheet1'), hashSheetRange: parseRefs('#Sheet2!A1:B2', cat, 'Sheet1'), doc: parseRefs('@LocateUndo', cat, 'Sheet1') };
"""))
    out["suggest"] = ev(js(r"""
const ta = document.querySelector('.agent-inputbox textarea');
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
ta.focus();
setter.call(ta, '@Sheet'); ta.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(400);
return { items: [...document.querySelectorAll('.agent-suggest-item')].map(b => b.textContent.trim()), hint: document.querySelector('.agent-suggest-hint')?.textContent ?? null };
"""))
    return out


if __name__ == "__main__":
    run(PROBES)
