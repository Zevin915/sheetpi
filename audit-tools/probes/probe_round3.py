#!/usr/bin/env python3
"""第 3 轮探针 · 调试与对照（初始标签页键盘路径、重复值判定运行时调试、权限矩阵、排序引用对照）。

运行（在 sheetpi 目录下；需要 dev server 已启动）：
    .venv/bin/python3 audit-tools/probes/probe_round3.py              # 全部
    .venv/bin/python3 audit-tools/probes/probe_round3.py R01_initial_tab_keyboard_then_close R02_mark_duplicates_debug   # 只跑指定探针

说明：
- 探针通过 dev 构建才有的 window.__SHEETPI__ 钩子驱动应用；生产包上不能跑。
- 多数探针会 loadSnapshot 新开标签页（每次 +1 个标签），属正常现象。
- 某些探针用 S.agentMock 注入假模型，不调用真实 API、不消耗额度。
- 结果写入 audit-tools/.work/out/probe_round3/results.json；审计当时的输出见 audit-tools/evidence/results/。
"""
import os, sys, time, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, js, WORK

@probe("R01_initial_tab_keyboard_then_close")
def _():
    return r"""
const d0 = S.docs()[0];
const sh = api.getActiveWorkbook().getActiveSheet();
await sleep(2500); // 等启动加载窗口结束，模拟正常使用节奏
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true }));
sh.getRange('A1').setValue('键盘输入的内容');
await sleep(900);
const statusText = document.querySelector('.status')?.textContent;
const dirtyNow = S.docs()[0].dirty;
let confirms = 0; const o = window.confirm; window.confirm = () => { confirms++; return false; };
await S.closeDoc(d0.key);
window.confirm = o;
return { statusTextBeforeClose: statusText, dirtyBeforeClose: dirtyNow, confirms, stillOpen: S.docs().some(d => d.key === d0.key), tabsAfter: S.docs().map(d => d.name) };
"""

@probe("R02_mark_duplicates_debug")
def _():
    return r"""
const sh = await load({ 0: { 0: C('ab'), 1: C('c') }, 1: { 0: C('a'), 1: C('bc') }, 2: { 0: C('x'), 1: C('y') }, 3: { 0: C('x'), 1: C('y') } }, 'DupDbg');
sh.setActiveRange(sh.getRange(0, 0, 4, 2)); await sleep(300);
const vals = sh.getRange(0, 0, 4, 2).getValues();
const keysSameExpression = vals.map((row) => row.map((c) => String(c && typeof c === "object" ? (c.v ?? "") : (c ?? ""))).join(""));
const rawFirstCell = vals[0][0];
[...document.querySelectorAll('button')].find(b => b.title.startsWith('数据工具'))?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window }));
await sleep(400);
const selAtClick = (() => { const s = sh.getSelection?.(); const list = s?.getActiveRangeList?.()?.getRanges?.() ?? []; return { count: list.length, first: list[0]?.getRange?.() ?? null }; })();
const item = [...document.querySelectorAll('.popover .popover-item')].find(b => b.textContent.includes('标记重复值'));
item?.click(); await sleep(700);
const snap = await S.getSnapshot(); const sd = Object.values(snap.sheets)[0];
const bg = (r, c) => { const x = sd.cellData?.[r]?.[c]; const st = x?.s ? snap.styles[x.s] : x?.__style; return st?.bg?.rgb ?? null; };
return { keysSameExpression, rawFirstCell, selAtClick, toast: document.querySelector('.toast')?.textContent, bgColA: [0, 1, 2, 3].map(r => bg(r, 0)), expectedIfJoinNoSeparator: 'row2(ab|c) 与 row3(a|bc) 会撞键 → 4 行全部标黄；正确行为：只有 row3/row4（x|y）标黄' };
"""

@probe("R03_permission_model_matrix")
def _():
    return r"""
window.showSaveFilePicker = async () => { throw new DOMException('stub cancel', 'AbortError'); };
window.showOpenFilePicker = async () => { throw new DOMException('stub cancel', 'AbortError'); };
await load({ 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('a'), 1: C(1) }, 2: { 0: C('a'), 1: C(1) }, 3: { 0: C('b'), 1: C(2) } }, 'PermM2', { extraSheets: [{ id: 's2', name: 'Sheet2' }, { id: 's3', name: 'Sheet3' }] });
if (!document.querySelector('.agent-sidebar')) document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
await sleep(700);
const ta = document.querySelector('.agent-inputbox textarea');
if (!ta) return { err: 'sidebar textarea missing' };
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
const sendText = async (text) => { setter.call(ta, text); ta.dispatchEvent(new Event('input', { bubbles: true })); await sleep(120); document.querySelector('.agent-composer .agent-btn.primary')?.click(); };
const waitIdle = async (maxMs) => { const t0 = Date.now(); while (Date.now() - t0 < maxMs) { const busy = document.querySelector('.agent-msg.status'); const conf = document.querySelector('.agent-confirm'); if (!busy && !conf) return 'idle'; if (conf) return 'confirm'; await sleep(100); } return 'timeout'; };
const runOne = async (label, name, args) => {
  const stateBefore = { sheets: api.getActiveWorkbook().getSheets().map(s => s.getSheetName()), colA: api.getActiveWorkbook().getActiveSheet().getRange(0, 0, 5, 1).getDisplayValues().map(r => r[0]) };
  let fired = 0;
  S.agentMock = async () => { fired++; return fired === 1 ? { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'x', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] } : { choices: [{ message: { role: 'assistant', content: '完成' } }] }; };
  await sendText(label);
  const st = await waitIdle(8000);
  if (st === 'confirm') { [...document.querySelectorAll('.agent-confirm .agent-btn')].find(b => b.textContent.includes('取消'))?.click(); await sleep(600); await waitIdle(4000); }
  await sleep(300);
  const stateAfter = { sheets: api.getActiveWorkbook().getSheets().map(s => s.getSheetName()), colA: api.getActiveWorkbook().getActiveSheet().getRange(0, 0, 5, 1).getDisplayValues().map(r => r[0]) };
  return { confirmDialog: st === 'confirm', executed: fired >= 2, changed: JSON.stringify(stateBefore) !== JSON.stringify(stateAfter), sheetsAfter: stateAfter.sheets, colAAfter: stateAfter.colA };
};
const out = { permissionMode: document.querySelector('.agent-status-mode')?.textContent };
out['task: delete-sheet (danger)'] = await runOne('删除 Sheet3', 'task', { task: 'delete-sheet', params: { name: 'Sheet3' } });
out['legacy tool: delete_sheet'] = await runOne('把第二张表删掉', 'delete_sheet', { name: 'Sheet2' });
out['task: dedup remove=true (write)'] = await runOne('删除重复行', 'task', { task: 'dedup', params: { remove: true, range: 'A2:B4' } });
out['task: rows-cols delete-rows (write)'] = await runOne('删掉前两行', 'task', { task: 'rows-cols', params: { action: 'delete-rows', range: 'A1:A2' } });
out['task: save (danger)'] = await runOne('保存', 'task', { task: 'save', params: {} });
out['legacy tool: save'] = await runOne('保存一下', 'save', {});
delete S.agentMock;
document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
return out;
"""

@probe("R04_sort_unquoted_sheet_ref_numeric")
def _():
    return r"""
const sh = await load({ 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('b'), 1: C(20) }, 2: { 0: C('a'), 1: C(10) } }, 'Q1Num', { sheetName: 'Q1', extraSheets: [{ id: 's2', name: '汇总' }] });
const s2 = api.getActiveWorkbook().getSheetByName('汇总');
s2.getRange(0, 0, 2, 1).setValues([{ f: '=Q1!B2*10', v: 200, t: 2 }, { f: '=Q1!B3*10', v: 100, t: 2 }]);
s2.getRange(0, 0, 2, 1).setFormulas([['=Q1!B2*10'], ['=Q1!B3*10']]);
await sleep(800);
const beforeSort = { A1v: s2.getRange('A1').getDisplayValue(), A2v: s2.getRange('A2').getDisplayValue(), A1f: s2.getRange('A1').getFormula() };
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(250);
api.getActiveWorkbook().setActiveSheet(sh); await sleep(200);
await S.sortSelection('desc'); await sleep(1800);
const s2b = api.getActiveWorkbook().getSheetByName('汇总');
const afterSort = { A1f: s2b.getRange('A1').getFormula(), A1v: s2b.getRange('A1').getDisplayValue(), A2f: s2b.getRange('A2').getFormula(), A2v: s2b.getRange('A2').getDisplayValue(), sourceB2: sh.getRange('B2').getDisplayValue(), sourceB3: sh.getRange('B3').getDisplayValue() };
return { beforeSort, afterSort, expectedAfterSort: 'A1=200, A2=100（引用仍指向 Q1 的 B2/B3）' };
"""

if __name__ == "__main__":
    run(PROBES)
