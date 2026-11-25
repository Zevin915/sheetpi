#!/usr/bin/env python3
"""QA 验收探针 3：未保存标记 / 关闭确认 / 撤销分组（回归重点）。

运行：.venv/bin/python3 audit-tools/.work/qa/probe_qa3.py
"""
import os, sys, time, json
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "probes"))
from harness import probe, PROBES, run, js  # noqa: E402


def click(send, x, y, clicks=1):
    for _ in range(clicks):
        send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": clicks})
        send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": clicks})
        time.sleep(0.25)


def type_text(send, text):
    for ch in text:
        code = "Digit" + ch if ch.isdigit() else ("Minus" if ch == "-" else ("Equal" if ch == "=" else "Key" + ch.upper()))
        vk = ord(ch)
        send("Input.dispatchKeyEvent", {"type": "keyDown", "text": ch, "unmodifiedText": ch, "key": ch, "code": code, "windowsVirtualKeyCode": vk})
        send("Input.dispatchKeyEvent", {"type": "keyUp", "key": ch, "code": code, "windowsVirtualKeyCode": vk})
        time.sleep(0.08)


def enter(send, meta=False):
    mods = 4 if meta else 0
    send("Input.dispatchKeyEvent", {"type": "keyDown", "key": "Enter", "code": "Enter", "modifiers": mods, "windowsVirtualKeyCode": 13})
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": "Enter", "code": "Enter", "modifiers": mods, "windowsVirtualKeyCode": 13})
    time.sleep(0.7)


def grid_point(ev, col=0, row=0):
    rect = ev("(() => { const r = document.querySelector('.univer-container').getBoundingClientRect(); return {left:r.left, top:r.top}; })()")
    return rect["left"] + 46 + 44 + col * 88, rect["top"] + 24 + 12 + row * 24


@probe("Q20_dirty_semantics")
def _(send, ev):
    out = {}

    def step(label, expr):
        try:
            out[label] = ev(expr)
        except Exception as e:
            out[label] = {"ERROR": str(e)[:400]}

    ev(js(r"""
const cells = {};
for (let r = 0; r < 200; r++) cells[r] = { 0: C('r' + r), 1: C(r) };
const sh = await load(cells, 'DirtySem', { rows: 400, extraSheets: [{ id: 's2', name: '第二表' }] });
sh.setActiveRange(sh.getRange(4, 0, 1, 1)); await sleep(400);
return { dirtySelect: lastDoc().dirty, status: document.querySelector('.status')?.textContent };
"""))
    step("selectOnly", "JSON.stringify({ dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, status: document.querySelector('.status')?.textContent })")
    x, y = grid_point(ev, 2, 5)
    send("Input.dispatchMouseEvent", {"type": "mouseWheel", "x": x, "y": y, "deltaX": 0, "deltaY": 240})
    time.sleep(0.8)
    step("afterWheel", "JSON.stringify({ dirty: window.__SHEETX__.docs().slice(-1)[0].dirty })")
    ev("(() => { const S = window.__SHEETX__; const wb = S.api.getActiveWorkbook(); wb.setActiveSheet(wb.getSheetByName('第二表')); return true; })()")
    time.sleep(0.8)
    step("afterSwitchSheet", "JSON.stringify({ dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, activeSheet: window.__SHEETX__.api.getActiveWorkbook().getActiveSheet().getSheetName() })")
    ev("(() => { const S = window.__SHEETX__; const wb = S.api.getActiveWorkbook(); wb.setActiveSheet(wb.getSheetByName('Sheet1')); return true; })()")
    time.sleep(0.7)
    # 在网格里输入（真实编辑路径）
    x, y = grid_point(ev, 0, 0)
    click(send, x, y)
    type_text(send, "abc")
    enter(send)
    step("afterGridTyping", "JSON.stringify({ dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, A1: window.__SHEETX__.api.getActiveWorkbook().getActiveSheet().getRange('A1').getValue(), status: document.querySelector('.status')?.textContent })")
    # 公式直接键入
    ev(js(r"""
const sh2 = await load({ 0: { 0: C(1) }, 1: { 0: C(2) } }, 'FormulaTyping');
sh2.setActiveRange(sh2.getRange(0, 1, 1, 1));
await sleep(500);
return true;
"""))
    x, y = grid_point(ev, 1, 0)
    click(send, x, y)
    type_text(send, "=A1*10")
    enter(send)
    step("afterFormulaTyping", "JSON.stringify({ dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, B1f: window.__SHEETX__.api.getActiveWorkbook().getActiveSheet().getRange('B1').getFormula(), B1v: window.__SHEETX__.api.getActiveWorkbook().getActiveSheet().getRange('B1').getDisplayValue() })")
    # 公式栏输入
    ev(js(r"""
const sh3 = await load({ 0: { 0: C('旧') } }, 'FormulaBarType');
sh3.setActiveRange(sh3.getRange(0, 0, 1, 1));
await sleep(500);
const input = document.querySelector('.fb-formula-input');
input.focus();
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
setter.call(input, '公式栏输入');
input.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(300);
input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
await sleep(800);
return true;
"""))
    step("afterFormulaBar", "JSON.stringify({ dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, A1: window.__SHEETX__.api.getActiveWorkbook().getActiveSheet().getRange('A1').getValue() })")
    # 改列宽
    ev(js(r"""
const sh4 = await load({ 0: { 0: C('x') } }, 'ColWidth');
await sleep(500);
sh4.setColumnWidth(0, 160);
await sleep(600);
return true;
"""))
    step("afterColWidth", "JSON.stringify({ dirty: window.__SHEETX__.docs().slice(-1)[0].dirty, width: window.__SHEETX__.api.getActiveWorkbook().getActiveSheet().getColumnWidth(0) })")
    ev("window.__SHEETX__.api.undo()"); time.sleep(0.8)
    step("colWidthAfterUndo", "JSON.stringify({ width: window.__SHEETX__.api.getActiveWorkbook().getActiveSheet().getColumnWidth(0) })")
    return out


@probe("Q21_close_confirms")
def _(send, ev):
    body = r"""
const results = {};
const closeWith = async (doc, answer) => {
  let confirms = 0; const orig = window.confirm;
  window.confirm = () => { confirms++; return answer; };
  const n0 = S.docs().length;
  await S.closeDoc(doc.key);
  window.confirm = orig;
  await sleep(500);
  return { confirms, tabsBefore: n0, tabsAfter: S.docs().length, stillOpen: S.docs().some(d => d.key === doc.key) };
};
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'CleanClose'), 'CleanClose.xlsx', null); await sleep(700);
results.clean = await closeWith(lastDoc(), false);
await S.loadSnapshot(mk({ 0: { 0: C('v') } }, 'DirtyActive'), 'DirtyActive.xlsx', null); await sleep(700);
api.getActiveWorkbook().getActiveSheet().getRange('B2').setValue('改动');
await sleep(500);
const dirtyDoc = lastDoc();
results.dirtyActiveCancel = await closeWith(dirtyDoc, false);
results.dirtyActiveConfirm = await closeWith(dirtyDoc, true);
await S.loadSnapshot(mk({ 0: { 0: C('a') } }, 'BgDirty'), 'BgDirty.xlsx', null); await sleep(700);
api.getActiveWorkbook().getActiveSheet().getRange(2, 0).setValue('后台改动');
await sleep(500);
const bg = lastDoc();
await S.loadSnapshot(mk({ 0: { 0: C('b') } }, 'Foreground'), 'Foreground.xlsx', null); await sleep(700);
results.bgCancel = await closeWith(bg, false);
results.bgConfirm = await closeWith(bg, true);
await S.loadSnapshot(mk({ 0: { 0: C('c') } }, 'SelectOnly'), 'SelectOnly.xlsx', null); await sleep(700);
const sh = api.getActiveWorkbook().getActiveSheet();
sh.setActiveRange(sh.getRange(2, 2, 3, 3)); await sleep(600);
results.selectOnly = await closeWith(lastDoc(), false);
await S.loadSnapshot(mk({ 0: { 0: C('d') } }, 'WidthClose'), 'WidthClose.xlsx', null); await sleep(700);
api.getActiveWorkbook().getActiveSheet().setColumnWidth(0, 150); await sleep(600);
results.colWidthClose = await closeWith(lastDoc(), false);
return results;
"""
    return ev(js(body))


@probe("Q22_undo_grouping")
def _(send, ev):
    body = r"""
const out = {};
const cells = {}; for (let r = 0; r < 20; r++) cells[r] = { 0: C('1,234.5') };
const sh = await load(cells, 'UndoGroup', { rows: 300 });
sh.setActiveRange(sh.getRange(0, 0, 20, 1)); await sleep(400);
S.textToNumbers(); await sleep(700);
const numCount = () => sh.getRange(0, 0, 20, 1).getValues().filter(r => { const v = r[0] && typeof r[0] === 'object' ? r[0].v : r[0]; return typeof v === 'number'; }).length;
out.converted = numCount();
api.undo(); await sleep(700);
out.afterOneUndo = numCount();
sh.getRange('A1').setValue('普通编辑'); await sleep(500);
const a1Edited = sh.getRange('A1').getValue();
api.undo(); await sleep(700);
out.normalEditUndo = { a1Edited, a1AfterUndo: sh.getRange('A1').getDisplayValue(), numericCount: numCount() };
const sh2 = await load({ 0: { 0: C(5) }, 1: { 0: C(3) }, 2: { 0: C(1) }, 3: { 0: C(9) }, 4: { 0: C(7) } }, 'UndoGroup2');
sh2.setActiveRange(sh2.getRange(0, 0, 5, 1)); await sleep(400);
await S.runTask('conditional-format', { action: 'highRed' }); await sleep(800);
const bgCount = () => [0,1,2,3,4].filter(r => { const c = sh2.getRange(r, 0).getCellStyle?.() ?? {}; return !!(c.bg && c.bg.rgb); }).length;
out.bgAfterColorScale = bgCount();
api.undo(); await sleep(800);
out.bgAfterOneUndo = bgCount();
sh2.getRange('B1').setValue(42); await sleep(500);
api.undo(); await sleep(700);
out.secondGroupEditUndo = { B1: sh2.getRange('B1').getDisplayValue(), bgStillCleared: bgCount() };
return out;
"""
    return ev(js(body))


if __name__ == "__main__":
    run(PROBES)
