#!/usr/bin/env python3
"""QA 验收探针 4：P3 界面/交互条目（3.1/3.3/3.6/3.8/3.9/3.10/3.11/3.16/3.20）。

运行：.venv/bin/python3 audit-tools/.work/qa/probe_qa4.py
"""
import os, sys, time, json
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "probes"))
from harness import probe, PROBES, run, js  # noqa: E402


def click(send, x, y, clicks=1):
    for _ in range(clicks):
        send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": clicks})
        send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": clicks})
        time.sleep(0.25)


def key(send, k, code=None, meta=False, shift=False):
    mods = (4 if meta else 0) | (8 if shift else 0)
    code = code or ("Key" + k.upper() if len(k) == 1 else k)
    send("Input.dispatchKeyEvent", {"type": "keyDown", "key": k, "code": code, "modifiers": mods, "windowsVirtualKeyCode": ord(k.upper()) if len(k) == 1 else 13})
    send("Input.dispatchKeyEvent", {"type": "keyUp", "key": k, "code": code, "modifiers": mods, "windowsVirtualKeyCode": ord(k.upper()) if len(k) == 1 else 13})
    time.sleep(0.6)


def cell_point(ev, col=0, row=0, widths=(88,)):
    rect = ev("(() => { const r = document.querySelector('.univer-container').getBoundingClientRect(); return {left:r.left, top:r.top}; })()")
    xoff = 46 + sum(widths[:col]) + (widths[col] if col < len(widths) else 88) / 2
    return rect["left"] + xoff, rect["top"] + 24 + 24 * row + 12


@probe("Q30_footer_sum")
def _(send, ev):
    ev(js(r"""
const cells = { 0: { 0: C(100) }, 1: { 0: C(200) }, 2: { 0: C(300) } };
const sh = await load(cells, 'FooterSum');
sh.setActiveRange(sh.getRange(0, 0, 3, 1)); await sleep(1500);
return true;
"""))
    out = {}
    out["numberSelection"] = ev("""(() => {
      const footer = document.querySelector('.univer-container footer');
      const spans = [...(footer?.querySelectorAll('span') ?? [])].filter(sp => sp.children.length === 0 && /求和[:：]/.test(sp.textContent.trim()));
      return { nativeSumCount: spans.length, nativeVisible: spans.filter(sp => sp.style.display !== 'none').length, nativeTexts: spans.map(sp => sp.textContent.trim()), pill: document.querySelector('.footer-sum')?.textContent ?? null };
    })()""")
    # 日期格式选择：只应有原生求和（不能被两个不同的和同时显示）
    ev(js(r"""
const sh = api.getActiveWorkbook().getActiveSheet();
sh.getRange(0, 2, 3, 1).setValues([[45292], [45293], [45294]]);
sh.getRange(0, 2, 3, 1).setNumberFormat('yyyy-mm-dd');
sh.setActiveRange(sh.getRange(0, 2, 3, 1)); await sleep(1600);
return true;
"""))
    out["dateSelection"] = ev("""(() => {
      const footer = document.querySelector('.univer-container footer');
      const spans = [...(footer?.querySelectorAll('span') ?? [])].filter(sp => sp.children.length === 0 && /求和[:：]/.test(sp.textContent.trim()));
      return { nativeSumCount: spans.length, nativeVisible: spans.filter(sp => sp.style.display !== 'none').length, nativeTexts: spans.map(sp => sp.textContent.trim()), pill: document.querySelector('.footer-sum')?.textContent ?? null };
    })()""")
    return out


@probe("Q31_chart_types_in_modal")
def _(send, ev):
    ev(js(r"""
const sh = await load({ 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(1) }, 2: { 0: C('2月'), 1: C(2) } }, 'ChartTypes');
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(500);
document.querySelector('button[title^="插入图表"]')?.click();
await sleep(900);
return true;
"""))
    out = ev("""(() => {
      const modal = document.querySelector('.modal');
      if (!modal) return { err: 'modal missing' };
      const kinds = [...modal.querySelectorAll('.chart-kind-btn')].map(b => b.getAttribute('aria-label') || b.title || '');
      const texts = [...modal.querySelectorAll('button')].map(b => b.textContent.trim()).filter(Boolean);
      return { hasPie: kinds.some(t => t === '饼图'), hasArea: kinds.some(t => t === '面积图'), kinds, typeButtons: texts.slice(0, 60) };
    })()""")
    ev("document.querySelector('.modal-mask')?.click(); true")
    return out


@probe("Q32_date_extract_rejects_plain_numbers")
def _(send, ev):
    body = r"""
const out = {};
const cells = { 0: { 0: C('金额') }, 1: { 0: C(45000) }, 2: { 0: C(50000) }, 3: { 0: C(55000) } };
const sh = await load(cells, 'DateExtract');
sh.setActiveRange(sh.getRange(1, 0, 3, 1)); await sleep(500);
const before = { lastCol: sh.getLastColumn(), vals: sh.getRange(1, 0, 3, 3).getDisplayValues() };
let err = null, res = null;
try { res = await S.runTask('date-extract', { mode: 'year' }); } catch (e) { err = String(e && e.message || e); }
await sleep(700);
const toast = document.querySelector('.toast')?.textContent ?? null;
out.plain = { before, res, err, toast, lastColAfter: sh.getLastColumn(), valsAfter: sh.getRange(1, 0, 3, 3).getDisplayValues() };
// 对照：改成日期格式后应成功
sh.getRange(1, 0, 3, 1).setNumberFormat('yyyy-mm-dd'); await sleep(500);
let err2 = null, res2 = null;
try { res2 = await S.runTask('date-extract', { mode: 'year' }); } catch (e) { err2 = String(e && e.message || e); }
await sleep(700);
out.formatted = { res2, err2, toast: document.querySelector('.toast')?.textContent ?? null, lastColAfter: sh.getLastColumn(), B2: sh.getRange('B2').getDisplayValue() };
return out;
"""
    return ev(js(body))


@probe("Q33_shortcuts")
def _(send, ev):
    ev(js(r"""
const sh = await load({ 0: { 0: C('查找目标') }, 1: { 0: C('abc') } }, 'Shortcuts');
window.__voiceBefore = !!document.querySelector('.voice-panel');
return true;
"""))
    out = {}
    key(send, "f", "KeyF", meta=True)
    out["cmdF"] = ev("JSON.stringify({ searchModal: !!document.querySelector('.search-modal'), sidebar: !!document.querySelector('.agent-sidebar'), voice: !!document.querySelector('.voice-panel') })")
    key(send, "Escape")
    time.sleep(0.4)
    out["afterEsc"] = ev("JSON.stringify({ searchModal: !!document.querySelector('.search-modal') })")
    key(send, "j", "KeyJ", meta=True)
    time.sleep(1.0)
    out["cmdJ"] = ev("JSON.stringify({ sidebar: !!document.querySelector('.agent-sidebar'), voicePanel: !!document.querySelector('.voice-panel'), voiceBefore: window.__voiceBefore, statusMode: document.querySelector('.agent-status-mode')?.textContent })")
    key(send, "j", "KeyJ", meta=True)
    time.sleep(0.8)
    out["cmdJAgain"] = ev("JSON.stringify({ sidebar: !!document.querySelector('.agent-sidebar'), voicePanel: !!document.querySelector('.voice-panel') })")
    return out


@probe("Q34_clear_color_scale_keeps_manual")
def _(send, ev):
    body = r"""
const out = {};
const cells = {}; for (let r = 0; r < 6; r++) cells[r] = { 0: C((r + 1) * 10) };
const sh = await load(cells, 'ColorScale');
sh.setActiveRange(sh.getRange(0, 0, 6, 1)); await sleep(500);
await S.runTask('conditional-format', { action: 'highRed' }); await sleep(900);
const bgOf = (r) => { try { return String(sh.getRange(r, 0).getBackground?.() ?? ''); } catch (e) { return 'ERR:' + e; } };
out.afterColorScale = [0,1,2,3,4,5].map(bgOf);
// 手工把 A3 改成红色（用户自己的底色），A1 保持色阶色
sh.getRange(2, 0).setBackgroundColor('#FF0000'); await sleep(600);
out.afterManual = [0,1,2,3,4,5].map(bgOf);
await S.runTask('conditional-format', { action: 'clear' }); await sleep(900);
out.afterClear = [0,1,2,3,4,5].map(bgOf);
out.toast = document.querySelector('.toast')?.textContent ?? null;
return out;
"""
    return ev(js(body))


@probe("Q35_expand_current_sheet_groups")
def _(send, ev):
    # 快照里带两个已折叠的行分组（s1 / 第二表），加载后手动隐藏对应行（隐藏状态不随快照保存）
    ev(js(r"""
const snap = mk({ 0: { 0: C('a') }, 1: { 0: C('b') }, 2: { 0: C('c') }, 3: { 0: C('d') } }, 'Groups', { extraSheets: [{ id: 's2', name: '第二表' }] });
snap.__groups = [
  { id: 'g1', kind: 'row', start: 1, count: 2, label: '第 2-3 行', collapsed: true, sheetId: 's1' },
  { id: 'g2', kind: 'row', start: 1, count: 2, label: '第 2-3 行', collapsed: true, sheetId: 's2' },
];
const s2cells = { 0: { 0: C('x') }, 1: { 0: C('y') }, 2: { 0: C('z') }, 3: { 0: C('w') } };
snap.sheets = { ...snap.sheets, s2: { ...snap.sheets.s2, cellData: s2cells } };
await S.loadSnapshot(snap, 'Groups.xlsx', null); await sleep(900);
const wb = api.getActiveWorkbook();
wb.getSheetByName('Sheet1').hideRows(1, 2);
wb.getSheetByName('第二表').hideRows(1, 2);
await sleep(600);
wb.setActiveSheet(wb.getSheetByName('Sheet1')); await sleep(500);
return true;
"""))
    out = {}
    out["before"] = ev("""(async () => {
      const snap = await window.__SHEETX__.getSnapshot();
      const sheets = Object.values(snap.sheets);
      const pick = (name) => { const s = sheets.find(x => x.name === name); const rd = s?.rowData ?? {}; return { r2hd: rd[1]?.hd ?? 0, r3hd: rd[2]?.hd ?? 0 }; };
      return { groups: (snap.__groups ?? []).map(g => ({ sheetId: g.sheetId, collapsed: g.collapsed })), sheet1: pick('Sheet1'), sheet2: pick('第二表') };
    })()""")
    # 打开分组 popover 并点“展开当前表分组”
    ev("document.querySelector('.fb-btn[title^=\"分组\"]')?.click(); true")
    time.sleep(0.7)
    out["popoverItems"] = ev("JSON.stringify([...document.querySelectorAll('.popover .popover-item')].map(b => b.textContent.trim()))")
    clicked = ev("""(() => { const b = [...document.querySelectorAll('.popover .popover-item')].find(x => x.textContent.includes('展开当前表分组')); if (!b) return false; b.click(); return true; })()""")
    time.sleep(1.2)
    out["clickedExpand"] = clicked
    out["toast"] = ev("document.querySelector('.toast')?.textContent ?? null")
    out["after"] = ev("""(async () => {
      const snap = await window.__SHEETX__.getSnapshot();
      const sheets = Object.values(snap.sheets);
      const pick = (name) => { const s = sheets.find(x => x.name === name); const rd = s?.rowData ?? {}; return { r2hd: rd[1]?.hd ?? 0, r3hd: rd[2]?.hd ?? 0 }; };
      return { groups: (snap.__groups ?? []).map(g => ({ sheetId: g.sheetId, collapsed: g.collapsed })), sheet1: pick('Sheet1'), sheet2: pick('第二表') };
    })()""")
    return out


@probe("Q36_toc_two_tables")
def _(send, ev):
    ev(js(r"""
const snap = mk({ 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('a'), 1: C(1) }, 2: { 0: C('b'), 1: C(2) } },
  'TocDoc', { extraSheets: [{ id: 's2', name: '表二' }, { id: 's3', name: '表三' }] });
await S.loadSnapshot(snap, 'TocDoc.xlsx', null); await sleep(900);
const r1 = await S.runTask('toc-create', {});
const r2 = await S.runTask('toc-create', {});
await sleep(700);
const wb = api.getActiveWorkbook();
return { r1, r2, sheets: wb.getSheets().map(s => s.getSheetName()) };
"""))
    out = {}
    out["created"] = ev("JSON.stringify({ sheets: window.__SHEETX__.api.getActiveWorkbook().getSheets().map(s => s.getSheetName()) })")
    # 第一张目录：点 C2（第 2 行链接列）
    def toc_click(sheet_name):
        ev("(() => { const wb = window.__SHEETX__.api.getActiveWorkbook(); const s = wb.getSheetByName(%s); wb.setActiveSheet(s); return s.getSheetId(); })()" % json.dumps(sheet_name))
        time.sleep(0.7)
        # 目录列宽：A60 B220 C80；行高 24，表头 24
        rect = ev("(() => { const r = document.querySelector('.univer-container').getBoundingClientRect(); return {left:r.left, top:r.top}; })()")
        x = rect["left"] + 46 + 60 + 220 + 40
        y = rect["top"] + 24 + 24 + 12
        click(send, x, y)
        time.sleep(0.8)
        return ev("(() => { const wb = window.__SHEETX__.api.getActiveWorkbook(); return { active: wb.getActiveSheet().getSheetName(), toast: document.querySelector('.toast')?.textContent ?? null }; })()")

    out["clickFirstToc"] = toc_click("目录")
    out["clickSecondToc"] = toc_click("目录_1")
    return out


@probe("Q37_drop_multiple_files")
def _(send, ev):
    body = r"""
const conv = await import('/src/convert.ts');
const snap1 = mk({ 0: { 0: C('drop1') } }, 'DropA');
const snap2 = { sheetOrder: ['c'], sheets: [{ id: 'c', name: 'CSV', cellData: { 0: { 0: C('drop2') } } }], styles: {} };
const buf1 = await conv.snapshotToXlsx(snap1);
const f1 = new File([new Uint8Array(buf1)], '拖入甲.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
const f2 = new File(['姓名,值\n乙,2\n'], '拖入乙.csv', { type: 'text/csv' });
const dt = new DataTransfer();
dt.items.add(f1); dt.items.add(f2);
const before = S.docs().map(d => d.name);
window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
for (let i = 0; i < 40; i++) { await sleep(200); const names = S.docs().map(d => d.name); if (names.includes('拖入甲.xlsx') && names.includes('拖入乙.csv')) break; }
await sleep(600);
return { before, after: S.docs().map(d => d.name), opened: ['拖入甲.xlsx', '拖入乙.csv'].filter(n => S.docs().some(d => d.name === n)) };
"""
    return ev(js(body))


@probe("Q38_summary_header_warning")
def _(send, ev):
    body = r"""
const out = {};
const sh = await load({ 0: { 0: C(1), 1: C(2) }, 1: { 0: C(3), 1: C(4) }, 2: { 0: C(5), 1: C(6) } }, 'SumWarn');
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(500);
document.querySelector('button[title^="汇总表"]')?.click();
await sleep(900);
out.noHeader = { modal: !!document.querySelector('.summary-modal'), warning: !!document.querySelector('.summary-count-warning'), warningText: document.querySelector('.summary-count-warning')?.textContent?.slice(0, 80) ?? null };
document.querySelector('.modal-mask')?.click(); await sleep(400);
// 有表头：不应提示
sh.getRange(0, 0).setValue('字段A'); sh.getRange(0, 1).setValue('字段B');
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(500);
document.querySelector('button[title^="汇总表"]')?.click();
await sleep(900);
out.withHeader = { modal: !!document.querySelector('.summary-modal'), warning: !!document.querySelector('.summary-count-warning') };
document.querySelector('.modal-mask')?.click();
return out;
"""
    return ev(js(body))


if __name__ == "__main__":
    run(PROBES)
