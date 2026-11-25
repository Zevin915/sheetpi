#!/usr/bin/env python3
"""QA 验收探针 7：编辑路径发出的内核命令（dirty 判定风险）+ 切标签保留 + 筛选 + 格式刷撤销。"""
import os, sys, time, json
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "probes"))
from harness import probe, PROBES, run, js  # noqa: E402


def click(send, x, y):
    send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1})
    send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1})
    time.sleep(0.25)


def type_keys(send, text):
    for ch in text:
        code = "Digit" + ch if ch.isdigit() else ("Minus" if ch == "-" else ("Equal" if ch == "=" else "Key" + ch.upper()))
        send("Input.dispatchKeyEvent", {"type": "keyDown", "text": ch, "unmodifiedText": ch, "key": ch, "code": code, "windowsVirtualKeyCode": ord(ch)})
        send("Input.dispatchKeyEvent", {"type": "keyUp", "key": ch, "code": code, "windowsVirtualKeyCode": ord(ch)})
        time.sleep(0.08)


def key(send, k, code, meta=False, shift=False):
    mods = (4 if meta else 0) | (8 if shift else 0)
    send("Input.dispatchKeyEvent", {"type": "keyDown", "key": k, "code": code, "modifiers": mods, "windowsVirtualKeyCode": ord(k.upper()) if len(k) == 1 else 13})
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": k, "code": code, "modifiers": mods, "windowsVirtualKeyCode": ord(k.upper()) if len(k) == 1 else 13})
    time.sleep(0.6)


@probe("Q60_edit_command_ids")
def _(send, ev):
    ev(js(r"""
const cells = { 0: { 0: C('旧值'), 1: C(1) }, 1: { 0: C('b'), 1: C(2) } };
const sh = await load(cells, 'CmdIds');
window.__cmdLog = [];
try {
  const svc = api._commandService;
  if (svc?.onCommandExecuted) svc.onCommandExecuted((info) => { window.__cmdLog.push({ id: info?.id, type: info?.type }); });
} catch (e) { window.__cmdLog.push({ hookErr: String(e) }); }
sh.setActiveRange(sh.getRange(0, 0, 1, 1)); await sleep(500);
return true;
"""))
    # 在 A1 键入
    rect = ev("(() => { const r = document.querySelector('.univer-container').getBoundingClientRect(); return {left:r.left, top:r.top}; })()")
    x, y = rect["left"] + 46 + 44, rect["top"] + 24 + 12
    click(send, x, y)
    ev("window.__cmdLog.length = 0; true")
    type_keys(send, "abc")
    key(send, "Enter", "Enter")
    time.sleep(0.6)
    out = {}
    out["typing"] = ev("JSON.stringify({ ids: window.__cmdLog.map(x => x.id), A1: window.__SHEETX__.api.getActiveWorkbook().getActiveSheet().getRange('A1').getValue(), dirty: window.__SHEETX__.docs().slice(-1)[0].dirty })")
    # Delete 清空 A1
    ev("window.__cmdLog.length = 0; true")
    key(send, "Backspace", "Backspace")
    time.sleep(0.6)
    out["clear"] = ev("JSON.stringify({ ids: window.__cmdLog.map(x => x.id), A1: window.__SHEETX__.api.getActiveWorkbook().getActiveSheet().getRange('A1').getValue(), dirty: window.__SHEETX__.docs().slice(-1)[0].dirty })")
    # 公式栏输入公式
    ev("window.__cmdLog.length = 0; true")
    ev(js(r"""
const ta = document.querySelector('.fb-formula-input');
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
ta.focus(); setter.call(ta, '=B1+1'); ta.dispatchEvent(new Event('input', { bubbles: true }));
await sleep(200);
ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
await sleep(800);
return true;
"""))
    out["formulaBar"] = ev("JSON.stringify({ ids: window.__cmdLog.map(x => x.id), A1f: window.__SHEETX__.api.getActiveWorkbook().getActiveSheet().getRange('A1').getFormula(), A1v: window.__SHEETX__.api.getActiveWorkbook().getActiveSheet().getRange('A1').getDisplayValue() })")
    return out


@probe("Q61_tab_switch_preserves")
def _(send, ev):
    ev(js(r"""
const cells = {}; for (let r = 0; r < 300; r++) cells[r] = { 0: C('r' + r) };
const sh = await load(cells, 'SwitchDoc', { rows: 400 });
sh.getRange('A1').setValue('已改内容');
sh.setActiveRange(sh.getRange(100, 0, 1, 1));
await sleep(400);
window.__firstKey = lastDoc().key;
await S.loadSnapshot(mk({ 0: { 0: C('other') } }, 'OtherTab'), 'OtherTab.xlsx', null);
await sleep(800);
return { firstKey: window.__firstKey };
"""))
    ev(js(r"""
await S.switchDoc(window.__firstKey); await sleep(1000);
const sh = api.getActiveWorkbook().getActiveSheet();
return true;
"""))
    out = ev("""JSON.stringify((() => { const S = window.__SHEETX__; const d = S.docs().find(x => x.key === window.__firstKey); const sh = S.api.getActiveWorkbook().getActiveSheet(); return { activeName: d?.name, dirty: d?.dirty, A1: sh.getRange('A1').getValue(), activeRow: sh.getSelection().getActiveRange().getRange().startRow, scroll: S.vp ? S.vp() : null }; })())""")
    return out


@probe("Q62_filter_flow")
def _(send, ev):
    body = r"""
const out = {};
const cells = { 0: { 0: C('城市'), 1: C('金额') }, 1: { 0: C('上海'), 1: C(10) }, 2: { 0: C('北京'), 1: C(20) }, 3: { 0: C('上海'), 1: C(30) } };
const sh = await load(cells, 'FilterFlow');
sh.setActiveRange(sh.getRange(0, 0, 4, 2)); await sleep(400);
let e1 = null, r1 = null;
try { r1 = await S.runTask('filter-on', {}); } catch (e) { e1 = String(e.message || e); }
await sleep(600);
let e2 = null, r2 = null;
try { r2 = await S.runTask('filter-set', { column: '城市', values: ['上海'] }); } catch (e) { e2 = String(e.message || e); }
await sleep(900);
const vis = () => [0,1,2,3].map(r => { try { return sh.getRange(r, 0).getDisplayValue(); } catch (e) { return 'ERR'; } });
out.on = { r1, e1, r2, e2, rows: vis() };
let e3 = null, r3 = null;
try { r3 = await S.runTask('filter-clear', {}); } catch (e) { e3 = String(e.message || e); }
await sleep(800);
out.clear = { r3, e3, rows: vis() };
let e4 = null, r4 = null;
try { r4 = await S.runTask('filter-off', {}); } catch (e) { e4 = String(e.message || e); }
out.off = { r4, e4, dirty: lastDoc().dirty };
// 导出后用 schema 校验（确认筛选结构不破坏文件）
const conv = await import('/src/convert.ts');
const snap = await S.getSnapshot();
const buf = await conv.snapshotToXlsx(snap);
let s = ''; const bytes = new Uint8Array(buf);
for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
out.b64 = btoa(s);
return out;
"""
    out = ev(js(body))
    b64 = out.pop("b64", None)
    if b64:
        p = os.path.join(os.path.dirname(os.path.abspath(__file__)), "exports", "filter_off.xlsx")
        with open(p, "wb") as f:
            import base64
            f.write(base64.b64decode(b64))
        out["exportPath"] = p
    return out


@probe("Q63_format_paint_undo")
def _(send, ev):
    body = r"""
const cells = { 0: { 0: C('源'), 1: C('目标') }, 1: { 0: C('A'), 1: C('B') } };
const sh = await load(cells, 'PaintUndo');
sh.getRange('A1').setFontWeight('bold'); sh.getRange('A1').setBackgroundColor('#FFCC00');
await sleep(500);
const res = await S.runTask('format-paint', { source: 'A1', target: 'B2' });
await sleep(700);
const st = sh.getRange('B2').getCellStyle?.() ?? {};
const bg = String(sh.getRange('B2').getBackground?.() ?? '');
api.undo(); await sleep(700);
const st2 = sh.getRange('B2').getCellStyle?.() ?? {};
const bg2 = String(sh.getRange('B2').getBackground?.() ?? '');
return { res, painted: { bold: !!st.bold, bg }, afterUndo: { bold: !!st2.bold, bg: bg2 } };
"""
    return ev(js(body))


if __name__ == "__main__":
    run(PROBES)
