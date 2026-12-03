#!/usr/bin/env python3
"""第 2 轮探针 · 测试方法改进后的复核（初始标签页关闭、公式栏过期内容、汇总表日期键、权限矩阵、快速指令、撤销粒度、图表静态、分组、查找、日期提取、页面归属、排序引用、真实剪贴板）。

运行（在 sheetpi 目录下；需要 dev server 已启动）：
    .venv/bin/python3 audit-tools/probes/probe_round2.py              # 全部
    .venv/bin/python3 audit-tools/probes/probe_round2.py Q01_initial_blank_tab_close_no_confirm Q02_close_after_search_detaches_snapshot   # 只跑指定探针

说明：
- 探针通过 dev 构建才有的 window.__SHEETPI__ 钩子驱动应用；生产包上不能跑。
- 多数探针会 loadSnapshot 新开标签页（每次 +1 个标签），属正常现象。
- 某些探针用 S.agentMock 注入假模型，不调用真实 API、不消耗额度。
- 结果写入 audit-tools/.work/out/probe_round2/results.json；审计当时的输出见 audit-tools/evidence/results/。
"""
import os, sys, time, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, js, WORK

@probe("Q01_initial_blank_tab_close_no_confirm")
def _():
    return r"""
const d0 = S.docs()[0];
api.getActiveWorkbook().getActiveSheet().getRange('A1').setValue('刚打开应用就输入的内容');
await sleep(600);
let confirms = 0; const o = window.confirm; window.confirm = () => { confirms++; return false; };
await S.closeDoc(d0.key);
window.confirm = o;
return { initialDocName: d0.name, dirtyBeforeClose: d0.dirty, confirms, stillOpen: S.docs().some(d => d.key === d0.key) };
"""

@probe("Q02_close_after_search_detaches_snapshot")
def _():
    return r"""
await S.loadSnapshot(mk({}, 'SearchDetach'), 'SearchDetach.xlsx', null); await sleep(900);
const d = lastDoc();
[...document.querySelectorAll('button')].find(b => b.title.startsWith('查找：'))?.click(); await sleep(300);
const inp = document.querySelector('.search-input');
const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
setter.call(inp, '随便搜个词'); inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
await sleep(700);
const toastAfterSearch = document.querySelector('.toast')?.textContent ?? null;
window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(200);
api.getActiveWorkbook().getActiveSheet().getRange('A1').setValue('搜索之后输入的内容');
await sleep(500);
let confirms = 0; const o = window.confirm; window.confirm = () => { confirms++; return false; };
await S.closeDoc(d.key);
window.confirm = o;
return { toastAfterSearch, dirtyBeforeClose: d.dirty, confirms, stillOpen: S.docs().some(x => x.key === d.key) };
"""

@probe("Q03_formula_bar_shows_stale_cell")
def _():
    return r"""
const cells = {};
for (let r = 0; r < 100; r++) for (let c = 0; c < 8; c++) (cells[r] ??= {})[c] = C('r' + r + 'c' + c);
cells[4][3] = C('活动过的单元格内容');
const sh = await load(cells, 'Stale2');
sh.setActiveRange(sh.getRange(4, 3)); await sleep(1600);
const ta = document.querySelector('.fb-formula-input');
const whenOnD5 = { addr: document.querySelector('.fb-addr')?.textContent, formulaBar: ta.value };
sh.setActiveRange(sh.getRange(0, 0, 100, 8)); await sleep(1800);
const whenOnA1H100 = { addr: document.querySelector('.fb-addr')?.textContent, formulaBar: ta.value, topLeftCellActual: sh.getRange('A1').getDisplayValue() };
ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
await sleep(600);
const vals = sh.getRange(0, 0, 100, 8).getDisplayValues();
return { whenOnD5, whenOnA1H100, afterEnter: { A1: sh.getRange('A1').getDisplayValue(), all800CellsIdentical: vals.every(r => r.every(v => v === vals[0][0])) } };
"""

@probe("Q04a_summary_plain_numeric_key")
def _():
    return r"""
const sh = await load({ 0: { 0: C('k'), 1: C('v') }, 1: { 0: C(100), 1: C(10) }, 2: { 0: C(200), 1: C(20) }, 3: { 0: C(100), 1: C(5) } }, 'SumNum');
sh.setActiveRange(sh.getRange(0, 0, 4, 2)); await sleep(250);
const r = S.buildSummary({ rowFields: [0], colFields: [], values: [{ field: 1, agg: 'sum' }], unit: 'yuan', decimals: 2, split: false });
await sleep(1800);
return { grid: api.getActiveWorkbook().getSheetByName(r.sheetName).getRange(0, 0, 4, 2).getDisplayValues(), expected: { 100: 15, 200: 20 } };
"""

@probe("Q04b_summary_date_formatted_key")
def _():
    return r"""
const cells = { 0: { 0: C('日期'), 1: C('额') }, 1: { 0: C(45292, { s: 'd' }), 1: C(10) }, 2: { 0: C(45293, { s: 'd' }), 1: C(20) }, 3: { 0: C(45292, { s: 'd' }), 1: C(5) } };
const sh = await load(cells, 'SumDate2', { styles: { d: { n: { pattern: 'yyyy-mm-dd' } } } });
const src = sh.getRange(0, 0, 4, 2).getDisplayValues();
sh.setActiveRange(sh.getRange(0, 0, 4, 2)); await sleep(250);
const r = S.buildSummary({ rowFields: [0], colFields: [], values: [{ field: 1, agg: 'sum' }], unit: 'yuan', decimals: 2, split: false });
await sleep(1800);
const t = api.getActiveWorkbook().getSheetByName(r.sheetName);
return { sourceDisplay: src, grid: t.getRange(0, 0, 4, 2).getDisplayValues(), formulaOfFirstSum: t.getRange(1, 1).getFormula(), expected: { '2024-01-01': 15, '2024-01-02': 20 } };
"""

@probe("Q04c_summary_text_date_key")
def _():
    return r"""
const sh = await load({ 0: { 0: C('日期'), 1: C('额') }, 1: { 0: C('2024-01-01'), 1: C(10) }, 2: { 0: C('2024-01-02'), 1: C(20) }, 3: { 0: C('2024-01-01'), 1: C(5) } }, 'SumDate3');
sh.setActiveRange(sh.getRange(0, 0, 4, 2)); await sleep(250);
const r = S.buildSummary({ rowFields: [0], colFields: [], values: [{ field: 1, agg: 'sum' }], unit: 'yuan', decimals: 2, split: false });
await sleep(1800);
return { grid: api.getActiveWorkbook().getSheetByName(r.sheetName).getRange(0, 0, 4, 2).getDisplayValues(), expected: { '2024-01-01': 15, '2024-01-02': 20 } };
"""

@probe("Q05a_mark_duplicates_collision_only")
def _():
    return r"""
const sh = await load({ 0: { 0: C('a'), 1: C('b') }, 1: { 0: C('ab'), 1: C('c') }, 2: { 0: C('a'), 1: C('bc') } }, 'Dup2');
const vals = sh.getRange(0, 0, 3, 2).getValues().map(r => r.map(c => c && typeof c === 'object' ? c.v : c));
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(250);
[...document.querySelectorAll('button')].find(b => b.title.startsWith('数据工具'))?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window }));
await sleep(400);
[...document.querySelectorAll('.popover .popover-item')].find(b => b.textContent.includes('标记重复值'))?.click(); await sleep(600);
const snap = await S.getSnapshot(); const sd = Object.values(snap.sheets)[0];
const bg = (r, c) => { const x = sd.cellData?.[r]?.[c]; const st = x?.s ? snap.styles[x.s] : x?.__style; return st?.bg?.rgb ?? null; };
return { sourceValues: vals, toast: document.querySelector('.toast')?.textContent, bgMatrix: [0, 1, 2].map(r => [bg(r, 0), bg(r, 1)]), note: 'row2=ab|c 与 row3=a|bc 内容不同，不应判重' };
"""

# Q06（权限矩阵的首个版本）已被 probe_round4.py 的 S01 取代：那一版的假模型会重复触发同一个工具调用，
# 跑满 30 轮后超时；此处不再保留。
@probe("Q07_fast_rule_unanchored")
def _():
    return r"""
await load({ 0: { 0: C('姓名'), 1: C('金额') }, 1: { 0: C('甲'), 1: C(5) } }, 'Fast2');
if (!document.querySelector('.agent-sidebar')) document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
await sleep(700);
const ta = document.querySelector('.agent-inputbox textarea');
if (!ta) return { err: 'sidebar textarea missing' };
let modelCalls = 0;
S.agentMock = async () => { modelCalls++; return { choices: [{ message: { role: 'assistant', content: '（模型回复）' } }] }; };
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
setter.call(ta, '先不要美化表头，只帮我看一下这列金额有没有异常'); ta.dispatchEvent(new Event('input', { bubbles: true })); await sleep(120);
document.querySelector('.agent-composer .agent-btn.primary')?.click();
await sleep(1500);
const snap = await S.getSnapshot(); const sd = Object.values(snap.sheets)[0];
const c = sd.cellData?.[0]?.[0]; const st = c?.s ? snap.styles[c.s] : c?.__style;
const messages = [...document.querySelectorAll('.agent-msg')].map(m => m.textContent.slice(0, 70));
delete S.agentMock;
document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
return { headerBg: st?.bg?.rgb ?? null, headerWasBeautifiedDespiteNegation: String(st?.bg?.rgb || '').toUpperCase().endsWith('1F2937'), frozenRows: sd.freeze?.ySplit, modelWasCalled: modelCalls, messages };
"""

@probe("Q08_text2num_undo_granularity")
def _():
    return r"""
const cells = {}; for (let r = 0; r < 300; r++) cells[r] = { 0: C('1,234.5') };
const sh = await load(cells, 'T2NUndo', { rows: 400 });
sh.setActiveRange(sh.getRange(0, 0, 300, 1)); await sleep(250);
S.textToNumbers();
const numericAfter = sh.getRange(0, 0, 300, 1).getValues().filter(r => typeof r[0] === 'number' || typeof (r[0] && r[0].v) === 'number').length;
await api.undo(); await sleep(400);
const numericAfterOneUndo = api.getActiveWorkbook().getActiveSheet().getRange(0, 0, 300, 1).getValues().filter(r => typeof r[0] === 'number' || typeof (r[0] && r[0].v) === 'number').length;
return { cellsConverted: numericAfter, numericAfterOneUndo, undoneInOneStep: numericAfterOneUndo === 0 };
"""

@probe("Q09_chart_is_static_snapshot")
def _():
    return r"""
const sh = await load({ 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } }, 'ChartStatic');
await S.runTask('chart-create', { range: 'A1:B3', kind: 'bar', title: '静态图' });
await sleep(1200);
const canvas = document.querySelector('.chart-box canvas');
if (!canvas) return { err: 'chart canvas missing' };
const before = canvas.toDataURL();
sh.getRange('B2').setValue(5); sh.getRange('B3').setValue(9000);
await sleep(1500);
const after = canvas.toDataURL();
return { chartPixelIdenticalAfterDataChange: before === after, dataNow: sh.getRange(0, 0, 3, 2).getDisplayValues() };
"""

@probe("Q10_group_not_shifted_by_insert_rows")
def _():
    return r"""
const cells = { 0: { 0: C('r1') }, 1: { 0: C('r2') }, 2: { 0: C('r3') }, 3: { 0: C('r4') }, 4: { 0: C('r5') }, 5: { 0: C('r6') } };
const sh = await load(cells, 'GrpIns');
const g = await S.runTask('group', { action: 'create', kind: 'row', range: 'A3:A5' });
await sleep(300);
await S.runTask('rows-cols', { action: 'insert-rows', index: 0, count: 1 });
await sleep(500);
const snap = await S.getSnapshot();
const whereIsR3 = sh.getRange(0, 0, 8, 1).getDisplayValues().map((r, i) => [i + 1, r[0]]).filter(x => x[1]);
return { groupCreated: g, groupAfterInsert: snap.__groups?.map(x => ({ start: x.start, count: x.count, label: x.label })), rowNumbersNow: whereIsR3, note: '插入 1 行后 r3-r5 应在第 4-6 行；分组应同步下移到 start=3' };
"""

@probe("Q11_search_uses_raw_not_displayed_value")
def _():
    return r"""
const cells = { 0: { 0: C('比例'), 1: C('日期'), 2: C('金额') }, 1: { 0: C(0.125, { s: 'p' }), 1: C(45292, { s: 'd' }), 2: C(1234567.5, { s: 'n' }) } };
const sh = await load(cells, 'SearchDisp', { styles: { p: { n: { pattern: '0.00%' } }, d: { n: { pattern: 'yyyy-mm-dd' } }, n: { n: { pattern: '#,##0.00' } } } });
const shown = sh.getRange(0, 0, 2, 3).getDisplayValues();
const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
const trySearch = async (q) => {
  if (!document.querySelector('.search-modal')) [...document.querySelectorAll('button')].find(b => b.title.startsWith('查找：'))?.click();
  await sleep(300);
  const inp = document.querySelector('.search-input');
  setter.call(inp, q); inp.dispatchEvent(new Event('input', { bubbles: true })); await sleep(80);
  inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await sleep(900);
  const found = !!document.querySelector('.search-nav');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(150);
  document.body.click();
  return { q, found, toast: found ? null : (document.querySelector('.toast')?.textContent ?? null) };
};
const res = [];
res.push(await trySearch('12.50%'));
res.push(await trySearch('0.125'));
res.push(await trySearch('2024-01-01'));
res.push(await trySearch('45292'));
res.push(await trySearch('1,234,567.50'));
return { displayedAs: shown, searches: res };
"""

@probe("Q12_date_extract_on_plain_amounts")
def _():
    return r"""
const sh = await load({ 0: { 0: C('金额') }, 1: { 0: C(45000) }, 2: { 0: C(25000) }, 3: { 0: C(30000) } }, 'DateAmt');
let err = null; let r = null;
try { r = await S.runTask('date-extract', { column: 'A', mode: 'year', position: 'right' }); } catch (e) { err = String(e?.message ?? e); }
await sleep(400);
return { result: r, error: err, newColumn: { B2: sh.getRange('B2').getDisplayValue(), B3: sh.getRange('B3').getDisplayValue(), B4: sh.getRange('B4').getDisplayValue() }, sourceIs: '一列普通金额' };
"""

@probe("Q13_pages_leak_across_same_named_workbook")
def _():
    return r"""
await load({ 0: { 0: C('旧文档') } }, 'Report');
const p = await S.runTask('page-create', { title: '旧文档里的页面', html: '<p>old</p>' });
await sleep(600);
const old = lastDoc();
const pagesInOldDoc = S.pages().map(x => x.title);
await S.closeDoc(old.key); await sleep(600);
await load({ 0: { 0: C('全新的另一个文档') } }, 'Report');
await sleep(500);
return { pagesInOldDoc, pagesSeenByNewSameNamedDoc: S.pages().map(x => x.title) };
"""

@probe("Q14_sort_corrupts_unquoted_sheet_refs")
def _():
    return r"""
const sh = await load({ 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('b'), 1: { f: '=Q1!A2*10', v: 20, t: 2 } }, 2: { 0: C('a'), 1: { f: '=Q1!A3*10', v: 10, t: 2 } } }, 'Q1Sort', { sheetName: 'Q1' });
const beforeSort = { B2: sh.getRange('B2').getFormula(), B2v: sh.getRange('B2').getDisplayValue(), B3: sh.getRange('B3').getFormula(), B3v: sh.getRange('B3').getDisplayValue() };
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(250);
await S.sortSelection('asc'); await sleep(1500);
const sh2 = api.getActiveWorkbook().getActiveSheet();
const afterSort = { A2: sh2.getRange('A2').getDisplayValue(), B2: sh2.getRange('B2').getFormula(), B2v: sh2.getRange('B2').getDisplayValue(), B3: sh2.getRange('B3').getFormula(), B3v: sh2.getRange('B3').getDisplayValue() };
return { beforeSort, afterSort, expectedAfterSort: { B2: '=Q1!A2*10', B2v: 10, B3: '=Q1!A3*10', B3v: 20 } };
"""

@probe("Q15_same_sort_with_quoted_sheet_refs")
def _():
    return r"""
const sh = await load({ 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('b'), 1: { f: "='数据表'!A2*10", v: 20, t: 2 } }, 2: { 0: C('a'), 1: { f: "='数据表'!A3*10", v: 10, t: 2 } } }, 'Q1SortC', { sheetName: '数据表' });
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(250);
await S.sortSelection('asc'); await sleep(1500);
const sh2 = api.getActiveWorkbook().getActiveSheet();
return { afterSort: { B2: sh2.getRange('B2').getFormula(), B2v: sh2.getRange('B2').getDisplayValue(), B3: sh2.getRange('B3').getFormula(), B3v: sh2.getRange('B3').getDisplayValue() }, note: '对照组：表名带引号的写法' };
"""

def q16_real_clipboard(send, ev):
    """用 CDP 的真实编辑命令走系统剪贴板（copy / paste），验证应用内复制粘贴是否保留公式与格式"""
    ev(js(r"""
const sh = await load({ 0: { 0: C(1), 1: C('x') }, 1: { 0: { f: '=A1*10', v: 10, t: 2 }, 1: C('y') } }, 'RealClip');
sh.getRange('A2').setFontWeight('bold');
sh.setActiveRange(sh.getRange(0, 0, 2, 2));
return true;
"""))
    time.sleep(0.3)
    send("Browser.grantPermissions", {"permissions": ["clipboardReadWrite", "clipboardSanitizedWrite"]})
    # 点击画布让它获得焦点：要点的不是“第一张”画布——那是 0×0、移到屏幕外的测量画布，点了表格不会获得焦点，复制根本不会发生。
    # 2026-11-24 修正：改点显示尺寸最大的那张（真正的表格画布）。
    rect = ev("(()=>{const cs=[...document.querySelectorAll('.univer-container canvas')];const c=cs.sort((a,b)=>b.getBoundingClientRect().width-a.getBoundingClientRect().width)[0];const r=c.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2];})()")
    send("Input.dispatchMouseEvent", {"type": "mousePressed", "x": rect[0], "y": rect[1], "button": "left", "clickCount": 1})
    send("Input.dispatchMouseEvent", {"type": "mouseReleased", "x": rect[0], "y": rect[1], "button": "left", "clickCount": 1})
    ev("(()=>{const s=window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet(); s.setActiveRange(s.getRange(0,0,2,2)); return true;})()")
    time.sleep(0.3)
    for t in ("keyDown", "keyUp"):
        send("Input.dispatchKeyEvent", {"type": t, "key": "c", "code": "KeyC", "modifiers": 4, "commands": ["copy"], "windowsVirtualKeyCode": 67, "nativeVirtualKeyCode": 67})
    time.sleep(0.5)
    clip = ev("navigator.clipboard.readText().then(t => t).catch(e => 'ERR:' + e)")
    ev("(()=>{const s=window.__SHEETPI__.api.getActiveWorkbook().getActiveSheet(); s.setActiveRange(s.getRange(6,0)); return true;})()")
    time.sleep(0.3)
    for t in ("keyDown", "keyUp"):
        send("Input.dispatchKeyEvent", {"type": t, "key": "v", "code": "KeyV", "modifiers": 4, "commands": ["paste"], "windowsVirtualKeyCode": 86, "nativeVirtualKeyCode": 86})
    time.sleep(0.8)
    out = ev(js(r"""
const sh = api.getActiveWorkbook().getActiveSheet();
return { pasted: { A7: sh.getRange('A7').getDisplayValue(), A7formula: sh.getRange('A7').getFormula(), A7bold: !!sh.getRange('A7').getCellStyle()?.bold, A8: sh.getRange('A8').getDisplayValue(), A8formula: sh.getRange('A8').getFormula(), A8bold: !!sh.getRange('A8').getCellStyle()?.bold, B8: sh.getRange('B8').getDisplayValue() }, note: '选区 A1:B2 粘贴到 A7：A7 应为 1 且加粗，A8 应为公式 =A8*10（引用随位置平移，显示 10）' };
"""))
    out["clipboardText"] = clip
    out["clipboardTextHead"] = (clip or "")[:200]
    out.pop("clipboardText", None)
    return out

PROBES["Q16_real_clipboard_copy_paste"] = q16_real_clipboard


@probe("Q17_selection_does_not_mark_dirty")
def _():
    """修复轮新发现（2026-11-24）：只改变选区、滚动、切换工作表，文档不应被标成“未保存”；改列宽这类会写进文件的操作仍然要标。"""
    return r"""
const cells = { 0: { 0: C('a'), 1: C('b') }, 1: { 0: C(1), 1: C(2), 2: { f: '=A2*10', v: 10, t: 2 } } };
const sh = await load(cells, 'DirtySel', { extraSheets: [{ id: 's2', name: 'Sheet2' }] });
const st = () => !!lastDoc().dirty;
const out = { 刚打开: st() };
sh.setActiveRange(sh.getRange('B2')); await sleep(500); out.点选B2后 = st();
sh.setActiveRange(sh.getRange('A1')); await sleep(500); out.点选A1后 = st();
sh.scrollToCell(5, 0); await sleep(400); out.滚动后 = st();
const wb = api.getActiveWorkbook(); wb.setActiveSheet(wb.getSheetByName('Sheet2')); await sleep(900); wb.setActiveSheet(wb.getSheetByName('Sheet1')); await sleep(900); out.切换工作表再切回 = st();
sh.setColumnWidth(0, 200); await sleep(500); out.改列宽后 = st();
return out;
"""

if __name__ == "__main__":
    run(PROBES)
