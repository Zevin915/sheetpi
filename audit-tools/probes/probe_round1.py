#!/usr/bin/env python3
"""第 1 轮探针 · 核心数据链路（日期/保存路径/关闭标签/公式栏/填充/图表丢失/排序撤销/汇总表/重命名/颜色/页面沙箱/权限/滚动/SQL/复制/加密文件/公式求值）。

运行（在 sheetpi 目录下；需要 dev server 已启动）：
    .venv/bin/python3 audit-tools/probes/probe_round1.py              # 全部
    .venv/bin/python3 audit-tools/probes/probe_round1.py P1_date_in_univer P2_app_path_snapshot   # 只跑指定探针

说明：
- 探针通过 dev 构建才有的 window.__SHEETPI__ 钩子驱动应用；生产包上不能跑。
- 多数探针会 loadSnapshot 新开标签页（每次 +1 个标签），属正常现象。
- 某些探针用 S.agentMock 注入假模型，不调用真实 API、不消耗额度。
- 结果写入 audit-tools/.work/out/probe_round1/results.json；审计当时的输出见 audit-tools/evidence/results/。
"""
import os, sys, time, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, js, WORK

@probe("P1_date_in_univer")
def _():
    return r"""
const b64 = window.__INPUT_B64__;
const bin = atob(b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
const snap = await S.xlsxToSnapshot(bytes.buffer);
const cd = snap.sheets[0].cellData;
const importRaw = { A1: cd[0][0].v, A2: cd[1][0].v, A3: cd[2][0].v };
await S.loadSnapshot(snap, 'input.xlsx', null); await sleep(900);
const sh = api.getActiveWorkbook().getActiveSheet();
return { importRaw, display: { A1: sh.getRange('A1').getDisplayValue(), A2: sh.getRange('A2').getDisplayValue(), A3: sh.getRange('A3').getDisplayValue() } };
"""

@probe("P2_app_path_snapshot")
def _():
    return r"""
const b64 = window.__INPUT_B64__;
const bin = atob(b64); const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
const importSnap = await S.xlsxToSnapshot(bytes.buffer);
await S.loadSnapshot(importSnap, 'input2.xlsx', null); await sleep(1000);
const appSnap = await S.getSnapshot();
return { importSnap, appSnap };
"""

@probe("P3a_close_active_new_doc_with_content")
def _():
    return r"""
const before = S.docs().length;
await S.loadSnapshot(mk({}, 'CloseA'), 'CloseA.xlsx', null); await sleep(900);
api.getActiveWorkbook().getActiveSheet().getRange('A1').setValue('用户输入的重要内容');
await sleep(400);
const active = lastDoc();
let confirms = 0; const origConfirm = window.confirm; window.confirm = () => { confirms++; return false; };
await S.closeDoc(active.key);
window.confirm = origConfirm;
return { before, after: S.docs().length, dirtyBeforeClose: active.dirty, confirms, stillOpen: S.docs().some(d => d.key === active.key) };
"""

@probe("P3b_close_background_dirty_tab")
def _():
    return r"""
await S.loadSnapshot(mk({}, 'BgA'), 'BgA.xlsx', null); await sleep(900);
api.getActiveWorkbook().getActiveSheet().getRange('A1').setValue('A 的未保存修改');
await sleep(400);
const a = lastDoc();
await S.loadSnapshot(mk({}, 'BgB'), 'BgB.xlsx', null); await sleep(900);
const dotsOnTabs = document.querySelectorAll('.doc-tab .doc-dot').length;
const tabs = document.querySelectorAll('.doc-tab').length;
let confirms = 0; const origConfirm = window.confirm; window.confirm = () => { confirms++; return false; };
const n0 = S.docs().length;
await S.closeDoc(a.key);
window.confirm = origConfirm;
return { aDirty: a.dirty, dirtyDotsWhileInBackground: dotsOnTabs, tabCount: tabs, confirms, closedWithoutConfirm: S.docs().length === n0 - 1 };
"""

@probe("P4_formula_bar_stale_enter_fills")
def _():
    return r"""
const cells = { 0: { 0: C('旧内容') } };
for (let r = 0; r < 100; r++) for (let c = 0; c < 8; c++) (cells[r] ??= {})[c] = C('r' + r + 'c' + c);
cells[0][0] = C('旧内容');
const sh = await load(cells, 'Stale');
sh.setActiveRange(sh.getRange(0, 0, 100, 8)); await sleep(1600);
const ta = document.querySelector('.fb-formula-input');
const stale = { addr: document.querySelector('.fb-addr')?.textContent, formulaBarText: ta.value };
ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
await sleep(500);
const vals = sh.getRange(0, 0, 100, 8).getDisplayValues();
return { stale, afterEnter: { A1: sh.getRange('A1').getDisplayValue(), H100: sh.getRange('H100').getDisplayValue(), all800CellsIdentical: vals.every(r => r.every(v => v === vals[0][0])) } };
"""

@probe("P5_cmdenter_fill_no_relative_shift")
def _():
    return r"""
const sh = await load({ 0: { 0: C(1), 1: { f: '=A1*10', v: 10, t: 2 } }, 1: { 0: C(2) }, 2: { 0: C(3) } }, 'Fill');
sh.setActiveRange(sh.getRange(0, 1, 3, 1)); await sleep(250);
window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
await sleep(500);
return { B1: sh.getRange('B1').getFormula(), B2: sh.getRange('B2').getFormula(), B3: sh.getRange('B3').getFormula(), B2display: sh.getRange('B2').getDisplayValue(), B3display: sh.getRange('B3').getDisplayValue(), expectedInExcel: 'B2==A2*10(20), B3==A3*10(30)' };
"""

@probe("P6_formula_write_task")
def _():
    return r"""
const sh = await load({ 0: { 0: C('a'), 1: C('b') }, 1: { 0: C(1), 1: C(2) }, 2: { 0: C(10), 1: C(20) } }, 'FW');
await S.runTask('formula-write', { range: 'C2:C3', formula: '=SUM(A2:B2)' }); await sleep(600);
return { C2: sh.getRange('C2').getFormula(), C3: sh.getRange('C3').getFormula(), C2display: sh.getRange('C2').getDisplayValue(), C3display: sh.getRange('C3').getDisplayValue(), expectedC3: 30 };
"""

@probe("P7a_chart_create_dirty_and_tab_switch")
def _():
    return r"""
const sh = await load({ 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } }, 'ChartDoc');
const r = await S.runTask('chart-create', { range: 'A1:B3', kind: 'bar', title: '探针图' });
const d = lastDoc();
const afterCreate = { charts: S.charts().length, dirty: d.dirty, statusText: document.querySelector('.status')?.textContent };
await sleep(1500);
await S.loadSnapshot(mk({}, 'Other1'), 'Other1.xlsx', null); await sleep(900);
await S.switchDoc(d.key); await sleep(900);
return { created: r, afterCreate, afterSwitchBack: { charts: S.charts().length } };
"""

@probe("P7b_chart_create_via_toolbar")
def _():
    return r"""
const sh = await load({ 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } }, 'ChartUI');
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(250);
[...document.querySelectorAll('button')].find(b => b.title.startsWith('插入图表'))?.click();
await sleep(500);
const modal = !!document.querySelector('.chart-modal');
[...document.querySelectorAll('.chart-modal .modal-actions button')].find(b => b.classList.contains('primary'))?.click();
await sleep(600);
const d = lastDoc();
const afterCreate = { modalOpened: modal, charts: S.charts().length, dirty: d.dirty, statusText: document.querySelector('.status')?.textContent, toast: document.querySelector('.toast')?.textContent };
await sleep(1300);
await S.loadSnapshot(mk({}, 'Other2'), 'Other2.xlsx', null); await sleep(900);
await S.switchDoc(d.key); await sleep(900);
return { afterCreate, afterSwitchBack: { charts: S.charts().length } };
"""

@probe("P7c_animate_create_tab_switch")
def _():
    return r"""
await load({ 0: { 0: C('x') } }, 'AnimDoc');
const r = await S.runTask('animate-create', { kind: 'sine', title: '探针动画' });
const d = lastDoc();
const afterCreate = { anims: (await S.runTask('animate-list', {})).animations.length, dirty: d.dirty };
await sleep(1400);
await S.loadSnapshot(mk({}, 'Other3'), 'Other3.xlsx', null); await sleep(900);
await S.switchDoc(d.key); await sleep(900);
return { r, afterCreate, afterSwitchBack: { anims: (await S.runTask('animate-list', {})).animations.length } };
"""

@probe("P8_sort_then_undo")
def _():
    return r"""
const sh = await load({ 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('c'), 1: C(3) }, 2: { 0: C('a'), 1: C(1) }, 3: { 0: C('b'), 1: C(2) } }, 'SortUndo');
sh.setActiveRange(sh.getRange(0, 0, 4, 2)); await sleep(250);
const before = sh.getRange(0, 0, 4, 2).getDisplayValues();
const res = await S.sortSelection('asc'); await sleep(700);
const sorted = api.getActiveWorkbook().getActiveSheet().getRange(0, 0, 4, 2).getDisplayValues();
let undoErr = null;
try { await api.undo(); } catch (e) { undoErr = String(e); }
await sleep(600);
const afterUndo = api.getActiveWorkbook().getActiveSheet().getRange(0, 0, 4, 2).getDisplayValues();
return { res, sorted, afterUndo, revertedToOriginal: JSON.stringify(afterUndo) === JSON.stringify(before), undoErr };
"""

@probe("P9_summary_text_in_value_column")
def _():
    return r"""
const sh = await load({ 0: { 0: C('类'), 1: C('金额') }, 1: { 0: C('甲'), 1: C(100) }, 2: { 0: C('甲'), 1: C('-') }, 3: { 0: C('乙'), 1: C(200) } }, 'SumText');
sh.setActiveRange(sh.getRange(0, 0, 4, 2)); await sleep(250);
const r = S.buildSummary({ rowFields: [0], colFields: [], values: [{ field: 1, agg: 'sum' }], unit: 'yuan', decimals: 2, split: false });
await sleep(1800);
const t = api.getActiveWorkbook().getSheetByName(r.sheetName);
return { sheet: r.sheetName, grid: t.getRange(0, 0, 4, 3).getDisplayValues(), expected: { '甲': 100, '乙': 200, '总计': 300 } };
"""

@probe("P10_summary_date_key_label")
def _():
    return r"""
const cells = { 0: { 0: C('日期'), 1: C('额') }, 1: { 0: C(45292.33333, { s: 'd' }), 1: C(10) }, 2: { 0: C(45293.33333, { s: 'd' }), 1: C(20) } };
const sh = await load(cells, 'SumDate', { styles: { d: { n: { pattern: 'yyyy-mm-dd' } } } });
const displayInSheet = { A2: sh.getRange('A2').getDisplayValue(), A3: sh.getRange('A3').getDisplayValue() };
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(250);
const r = S.buildSummary({ rowFields: [0], colFields: [], values: [{ field: 1, agg: 'sum' }], unit: 'yuan', decimals: 2, split: false });
await sleep(1800);
const t = api.getActiveWorkbook().getSheetByName(r.sheetName);
return { displayInSheet, grid: t.getRange(0, 0, 4, 3).getDisplayValues() };
"""

@probe("P11_mark_duplicates_multicol")
def _():
    return r"""
const sh = await load({ 0: { 0: C('a'), 1: C('b') }, 1: { 0: C('ab'), 1: C('c') }, 2: { 0: C('a'), 1: C('bc') } }, 'Dup');
sh.setActiveRange(sh.getRange(0, 0, 6, 2)); await sleep(250);
const btn = [...document.querySelectorAll('button')].find(b => b.title.startsWith('数据工具'));
btn?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window }));
await sleep(400);
const item = [...document.querySelectorAll('.popover .popover-item')].find(b => b.textContent.includes('标记重复值'));
if (!item) return { err: 'popover not opened' };
item.click(); await sleep(600);
const snap = await S.getSnapshot(); const sd = Object.values(snap.sheets)[0];
const bgOf = (r) => { const c = sd.cellData?.[r]?.[0]; const st = c?.s ? snap.styles[c.s] : c?.__style; return st?.bg?.rgb ?? null; };
return { toast: document.querySelector('.toast')?.textContent, row2_ab_c: bgOf(1), row3_a_bc: bgOf(2), row4_empty: bgOf(3), row5_empty: bgOf(4), note: 'row2 与 row3 内容不同（ab|c vs a|bc），不应判重；空行也不应判重' };
"""

@probe("P12_rename_invalid_sheet_name")
def _():
    return r"""
await load({ 0: { 0: C('x') } }, 'Rename');
let err = null;
try { await S.runTask('rename-sheet', { from: 'Sheet1', to: '这是一个名字特别长特别长特别长特别长的工作表名称测试' }); } catch (e) { err = String(e); }
const snap = await S.getSnapshot();
return { renameError: err, sheetNames: Object.values(snap.sheets).map(s => s.name), snap };
"""

@probe("P13_format_set_unvalidated_color")
def _():
    return r"""
await load({ 0: { 0: C('x'), 1: C('y') } }, 'Color');
let err = null;
try { await S.runCommand('format.set', { range: 'A1:B1', style: { bg: 'red', color: 'light blue' } }); } catch (e) { err = String(e); }
await sleep(300);
const snap = await S.getSnapshot();
return { error: err, styleIds: Object.keys(snap.styles || {}), styles: snap.styles, snap };
"""

@probe("P14_page_iframe_same_origin")
def _():
    return r"""
await load({ 0: { 0: C('本机数据-不应被页面读到') } }, 'PageHost');
const html = '<!doctype html><html><body><script>try{var wb=parent.__SHEETPI__.api.getActiveWorkbook();parent.__pwned={parentTitle:parent.document.title,readParentLocalStorage:parent.localStorage.getItem("sheetpi.ui"),hasIndexedDB:typeof parent.indexedDB,hasTauriInternals:("__TAURI_INTERNALS__" in parent),readCellA1:wb.getActiveSheet().getRange("A1").getDisplayValue(),docTabs:parent.document.querySelectorAll(".doc-tab").length}}catch(e){parent.__pwned={err:String(e)}}<\/script></body></html>';
const r = await S.runTask('page-create', { title: 'escape-test', html });
await S.runTask('page-open', { id: r.id }); await sleep(900);
const sandbox = document.querySelector('.page-frame')?.getAttribute('sandbox') ?? null;
const pwned = window.__pwned ?? null;
await S.runTask('page-delete', { id: r.id });
return { sandboxAttr: sandbox, pageScriptCouldReachParent: pwned };
"""

@probe("P15_permission_bypass_legacy_tool")
def _():
    return r"""
await load({ 0: { 0: C('a') } }, 'Perm', { extraSheets: [{ id: 's2', name: 'Sheet2' }, { id: 's3', name: 'Sheet3' }] });
if (!document.querySelector('.agent-sidebar')) document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
await sleep(700);
const ta = document.querySelector('.agent-inputbox textarea');
if (!ta) return { err: 'sidebar textarea missing' };
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
const sendText = async (text) => { setter.call(ta, text); ta.dispatchEvent(new Event('input', { bubbles: true })); await sleep(120); document.querySelector('.agent-composer .agent-btn.primary')?.click(); };
const waitIdle = async () => { for (let i = 0; i < 80; i++) { if (!document.querySelector('.agent-msg.status') && !document.querySelector('.agent-confirm')) return; await sleep(100); } };
// 模型只触发一次工具调用，随后回复文本（避免同一调用重复 30 轮把探针拖到超时）
const runOne = async (text, name, args) => {
  const before = api.getActiveWorkbook().getSheets().map(s => s.getSheetName());
  let fired = 0;
  S.agentMock = async () => { fired++; return fired === 1 ? { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'x', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] } : { choices: [{ message: { role: 'assistant', content: '完成' } }] }; };
  await sendText(text);
  let confirmShown = false;
  for (let i = 0; i < 60; i++) { if (document.querySelector('.agent-confirm')) { confirmShown = true; break; } await sleep(100); }
  if (confirmShown) [...document.querySelectorAll('.agent-confirm .agent-btn')].find(b => b.textContent.includes('取消'))?.click();
  await waitIdle(); await sleep(400);
  return { confirmShown, sheetsBefore: before, sheetsAfter: api.getActiveWorkbook().getSheets().map(s => s.getSheetName()) };
};
const modeText = document.querySelector('.agent-status-mode')?.textContent;
const viaTask = await runOne('删除 Sheet3', 'task', { task: 'delete-sheet', params: { name: 'Sheet3' } });
const viaLegacyTool = await runOne('把第二张表删掉', 'delete_sheet', { name: 'Sheet2' });
delete S.agentMock;
document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
return { permissionMode: modeText, 'task: delete-sheet（danger，应弹确认）': viaTask, '旧工具名 delete_sheet（同样的破坏性操作）': viaLegacyTool };
"""

@probe("P16_fast_rule_unanchored")
def _():
    return r"""
await load({ 0: { 0: C('姓名'), 1: C('金额') }, 1: { 0: C('甲'), 1: C(5) } }, 'Fast');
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
delete S.agentMock;
document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
return { headerBg: st?.bg?.rgb ?? null, headerWasBeautifiedDespiteNegation: String(st?.bg?.rgb || '').toUpperCase().endsWith('1F2937'), frozenRows: sd.freeze?.ySplit, modelWasCalled: modelCalls };
"""

@probe("P17_scroll_position_after_tab_switch")
def _():
    return r"""
const cells = {}; for (let r = 0; r < 3000; r++) cells[r] = { 0: C(r) };
const sh = await load(cells, 'ScrollDoc');
sh.scrollToCell(1200, 0); await sleep(600);
const before = S.vp()?.main ?? null;
const d = lastDoc();
await S.loadSnapshot(mk({}, 'Other4'), 'Other4.xlsx', null); await sleep(900);
await S.switchDoc(d.key); await sleep(1300);
return { scrollBefore: before, scrollAfter: S.vp()?.main ?? null, dirty: d.dirty };
"""

@probe("P18_sql_task_silent_truncation")
def _():
    return r"""
const cells = { 0: { 0: C('类'), 1: C('额') } };
for (let r = 1; r <= 6000; r++) cells[r] = { 0: C('k' + (r % 3)), 1: C(1) };
const sh = await load(cells, 'SqlTrunc', { rows: 7000 });
const lastRow = sh.getLastRow();
const r = await S.runTask('sql-query', { sql: 'SELECT COUNT(*) AS n, SUM(额) AS s FROM data' });
await sleep(300);
return { sheetDataRows: lastRow, result: r, expectedResult: { n: 6000, s: 6000 }, anyTruncationFlag: !!(r && (r.truncated || r.partial || r.note)) };
"""

@probe("P19_text2num_perf")
def _():
    return r"""
const cells = {}; for (let r = 0; r < 5000; r++) cells[r] = { 0: C('1,234.5') };
const sh = await load(cells, 'T2N', { rows: 6000 });
sh.setActiveRange(sh.getRange(0, 0, 5000, 1)); await sleep(250);
const t0 = performance.now();
const r = S.textToNumbers();
const ms = Math.round(performance.now() - t0);
return { cells: 5000, changed: r.changed, ms, sample: sh.getRange('A5000').getValue() };
"""

@probe("P22_copy_event_fallback")
def _():
    return r"""
const sh = await load({ 0: { 0: C(1), 1: C('x') }, 1: { 0: { f: '=A1*10', v: 10, t: 2 }, 1: C('y') } }, 'Clip');
sh.getRange('A2').setFontWeight('bold');
sh.setActiveRange(sh.getRange(0, 0, 2, 2)); await sleep(250);
const dt = new DataTransfer();
const ev = new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true });
(document.querySelector('.univer-container canvas') || document.body).dispatchEvent(ev);
await sleep(300);
const plain = dt.getData('text/plain'); const html = dt.getData('text/html');
// 再模拟粘贴回另一处
const dt2 = new DataTransfer(); dt2.setData('text/plain', plain);
sh.setActiveRange(sh.getRange(5, 0)); await sleep(250);
const pe = new ClipboardEvent('paste', { clipboardData: dt2, bubbles: true, cancelable: true });
(document.querySelector('.univer-container canvas') || document.body).dispatchEvent(pe);
await sleep(500);
return { copyDefaultPrevented: ev.defaultPrevented, plain, hasHtml: !!html, htmlHead: html.slice(0, 160), afterPaste: { A6: sh.getRange('A6').getDisplayValue(), A6formula: sh.getRange('A6').getFormula(), A7: sh.getRange('A7').getDisplayValue(), A7formula: sh.getRange('A7').getFormula(), A7bold: !!sh.getRange('A7').getCellStyle()?.bold } };
"""

@probe("P24_encrypted_xlsx_error")
def _():
    return r"""
const bytes = new Uint8Array(2048); bytes.set([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
let err = null;
try { await S.xlsxToSnapshot(bytes.buffer); } catch (e) { err = String(e?.message ?? e); }
return { errorShownToUser: err ? ('打开失败：' + err).slice(0, 200) : null };
"""

@probe("P35_numeric_column_index_semantics")
def _():
    return r"""
await load({ 0: { 0: C('甲'), 1: C('乙'), 2: C('丙'), 3: C('丁') }, 1: { 0: C(1), 1: C(2), 2: C(3), 3: C(4) } }, 'ColIdx');
await sleep(1200);
const q = (n) => { const r = S.resolveColumn('Sheet1', String(n)); return r?.value ? { name: r.value.name, index: r.value.index } : null; };
return { query_0: q(0), query_1: q(1), query_2: q(2), query_3: q(3), manualClaims: '0 基列号可用' };
"""

@probe("P37_formula_evaluate_undo_pollution")
def _():
    return r"""
const sh = await load({ 0: { 0: C('a'), 1: C(1) }, 1: { 0: C('b'), 1: C(2) } }, 'EvalUndo');
const r = await S.runTask('formula-evaluate', { formula: '=SUM(B2:B3)' });
await sleep(400);
const last = sh.getLastRow();
const scratchAddr = 'A' + (last + 3);
const scratchAfterEval = sh.getRange(scratchAddr).getDisplayValue();
await api.undo(); await sleep(500);
const sh2 = api.getActiveWorkbook().getActiveSheet();
return { evaluateResult: r, scratchAddr, scratchAfterEval, afterFirstUndo: { A2: sh2.getRange('A2').getDisplayValue(), scratch: sh2.getRange(scratchAddr).getDisplayValue() } };
"""

@probe("P38_page_capture_full_page")
def _():
    """修复轮新发现（2026-11-24）：页面沙箱收紧（去掉同源权限）后，整页截图退化成了“只导出第一张图”。
    修好后应当截到整页，并且页面 iframe 的沙箱仍然只有 allow-scripts。"""
    return r"""
const html = '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#fff;font-family:sans-serif}</style></head><body>'
  + '<div style="width:800px;height:500px;padding:40px;box-sizing:border-box;background:#eef2ff"><h1 style="font-size:40px;margin:0">整页导出测试</h1><p style="font-size:20px">一段正文</p>'
  + '<canvas id="c" width="240" height="140" style="border:4px solid #1d4ed8"></canvas>'
  + '<script>var x=document.getElementById("c").getContext("2d");x.fillStyle="#ef4444";x.fillRect(20,20,120,80);<\/script></div></body></html>';
await load({ 0: { 0: C('a'), 1: C(1) } }, 'PageCap');
const created = await S.runTask('page-create', { title: '截图测试页', html });
await sleep(500);
await S.runTask('page-open', { id: created.id }); await sleep(1500);
const sandbox = document.querySelector('.page-overlay iframe')?.getAttribute('sandbox');
const r = await S.agentRun('capture_page', { purpose: '探针' });
const imageSize = await new Promise((res) => { const im = new Image(); im.onload = () => res({ w: im.width, h: im.height }); im.onerror = () => res({ err: true }); im.src = r.image; });
return { sandbox, imageSize, note: r.note ?? null, canvasWidth: 240, pageWidth: 800 };
"""

if __name__ == "__main__":
    run(PROBES)
