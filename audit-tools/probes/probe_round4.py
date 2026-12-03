#!/usr/bin/env python3
"""第 4 轮探针 · 权限模型矩阵（文件选择器打桩）、排序引用对照、重复值判定运行时日志。

运行（在 sheetpi 目录下；需要 dev server 已启动）：
    .venv/bin/python3 audit-tools/probes/probe_round4.py              # 全部
    .venv/bin/python3 audit-tools/probes/probe_round4.py S01_permission_model_matrix S02_sort_unquoted_sheet_ref_numeric   # 只跑指定探针

说明：
- 探针通过 dev 构建才有的 window.__SHEETPI__ 钩子驱动应用；生产包上不能跑。
- 多数探针会 loadSnapshot 新开标签页（每次 +1 个标签），属正常现象。
- 某些探针用 S.agentMock 注入假模型，不调用真实 API、不消耗额度。
- 结果写入 audit-tools/.work/out/probe_round4/results.json；审计当时的输出见 audit-tools/evidence/results/。
"""
import os, sys, time, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, js, WORK

def poll(send, ev, start_expr, var, max_s=200):
    """在页面里启动一个不 await 的 async 任务（结果写到 window.<var>），然后轮询取回。
    适合步骤多、总耗时可能超过单次 CDP 调用超时时间的探针。"""
    ev(start_expr)
    t0 = time.time()
    while time.time() - t0 < max_s:
        time.sleep(1.0)
        v = ev(f"window.{var} === undefined ? null : JSON.stringify(window.{var})")
        if v:
            return json.loads(v)
    return {"PROBE_TIMEOUT": True}

@probe("S01_permission_model_matrix")
def _(send, ev):
    start = r"""
(async () => {
const S = window.__SHEETPI__; const sleep = (ms) => new Promise(r => setTimeout(r, ms)); const api = S.api;
const C = (v) => typeof v === 'number' ? { v, t: 2 } : { v, t: 1 };
window.__s01 = undefined; const steps = []; window.__s01steps = steps;
// 文件选择器打桩：模拟用户取消（避免原生对话框卡住无头页面）
window.showSaveFilePicker = async () => { steps.push('showSaveFilePicker 被调用（已打桩为取消）'); throw new DOMException('stub cancel', 'AbortError'); };
window.showOpenFilePicker = async () => { throw new DOMException('stub cancel', 'AbortError'); };
try {
  const sid = 's1';
  const mk = () => ({ id: 'p' + Math.random().toString(36).slice(2, 8), name: 'PermS', sheetOrder: [sid, 's2', 's3'], styles: {},
    sheets: { [sid]: { id: sid, name: 'Sheet1', rowCount: 4000, columnCount: 26, cellData: { 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('a'), 1: C(1) }, 2: { 0: C('a'), 1: C(1) }, 3: { 0: C('b'), 1: C(2) } }, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } },
      s2: { id: 's2', name: 'Sheet2', rowCount: 100, columnCount: 26, cellData: {}, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } },
      s3: { id: 's3', name: 'Sheet3', rowCount: 100, columnCount: 26, cellData: {}, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } } } });
  await S.loadSnapshot(mk(), 'PermS.xlsx', null); await sleep(1000);
  if (!document.querySelector('.agent-sidebar')) document.querySelector('button[aria-label="打开智能侧边栏"]')?.click();
  await sleep(700);
  const ta = document.querySelector('.agent-inputbox textarea');
  if (!ta) { window.__s01 = { err: 'sidebar textarea missing' }; return; }
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  const sendText = async (text) => { setter.call(ta, text); ta.dispatchEvent(new Event('input', { bubbles: true })); await sleep(120); document.querySelector('.agent-composer .agent-btn.primary')?.click(); };
  const waitIdle = async (maxMs) => { const t0 = Date.now(); while (Date.now() - t0 < maxMs) { const busy = document.querySelector('.agent-msg.status'); const conf = document.querySelector('.agent-confirm'); if (!busy && !conf) return 'idle'; if (conf) return 'confirm'; await sleep(100); } return 'timeout'; };
  const state = () => { const wb = api.getActiveWorkbook(); return { sheets: wb.getSheets().map(s => s.getSheetName()), colA: wb.getActiveSheet().getRange(0, 0, 5, 1).getDisplayValues().map(r => r[0]) }; };
  const runOne = async (label, name, args) => {
    const before = JSON.stringify(state()); let fired = 0;
    S.agentMock = async () => { fired++; return fired === 1 ? { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'x', type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] } : { choices: [{ message: { role: 'assistant', content: '完成' } }] }; };
    await sendText(label);
    const st = await waitIdle(8000);
    if (st === 'confirm') { [...document.querySelectorAll('.agent-confirm .agent-btn')].find(b => b.textContent.includes('取消'))?.click(); await sleep(600); await waitIdle(4000); }
    await sleep(300);
    return { 结果: st, 执行了: fired >= 2, 文档被改动: before !== JSON.stringify(state()), 改动后: state() };
  };
  const out = { 当前权限模式: document.querySelector('.agent-status-mode')?.textContent };
  steps.push('task delete-sheet'); out['task: delete-sheet（标为 danger）'] = await runOne('删除 Sheet3', 'task', { task: 'delete-sheet', params: { name: 'Sheet3' } });
  steps.push('legacy delete_sheet'); out['旧工具名: delete_sheet'] = await runOne('把第二张表删掉', 'delete_sheet', { name: 'Sheet2' });
  steps.push('task dedup remove'); out['task: dedup remove=true（标为 write）'] = await runOne('删除重复行', 'task', { task: 'dedup', params: { remove: true, range: 'A2:B4' } });
  steps.push('task rows-cols delete'); out['task: rows-cols delete-rows（标为 write）'] = await runOne('删掉前两行', 'task', { task: 'rows-cols', params: { action: 'delete-rows', range: 'A1:A2' } });
  steps.push('task save'); out['task: save（标为 danger）'] = await runOne('保存', 'task', { task: 'save', params: {} });
  steps.push('legacy save'); out['旧工具名: save'] = await runOne('保存一下', 'save', {});
  delete S.agentMock;
  document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click();
  window.__s01 = out;
} catch (e) { window.__s01 = { err: String(e && e.stack || e) }; }
})();
"""
    out = poll(send, ev, start, "__s01", 220)
    out["steps"] = ev("JSON.stringify(window.__s01steps)")
    return out


@probe("S02_sort_unquoted_sheet_ref_numeric")
def _():
    return r"""
const sh = await load({ 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('b'), 1: C(20) }, 2: { 0: C('a'), 1: C(10) } }, 'Q1Num', { sheetName: 'Q1', extraSheets: [{ id: 's2', name: '汇总' }] });
const s2 = api.getActiveWorkbook().getSheetByName('汇总');
s2.getRange(0, 0, 2, 1).setFormulas([['=Q1!B2*10'], ['=Q1!B3*10']]);
await sleep(1200);
const beforeSort = { A1f: s2.getRange('A1').getFormula(), A1v: s2.getRange('A1').getDisplayValue(), A2v: s2.getRange('A2').getDisplayValue() };
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(250);
api.getActiveWorkbook().setActiveSheet(sh); await sleep(300);
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(250);
await S.sortSelection('desc'); await sleep(1800);
const s2b = api.getActiveWorkbook().getSheetByName('汇总');
return { beforeSort, afterSort: { A1f: s2b.getRange('A1').getFormula(), A1v: s2b.getRange('A1').getDisplayValue(), A2f: s2b.getRange('A2').getFormula(), A2v: s2b.getRange('A2').getDisplayValue() }, expectedAfterSort: 'A1=200, A2=100（引用仍指向 Q1 的 B2/B3）' };
"""

@probe("S03_mark_duplicates_runtime_log")
def _():
    return r"""
const sh = await load({ 0: { 0: C('ab'), 1: C('c') }, 1: { 0: C('a'), 1: C('bc') }, 2: { 0: C('x'), 1: C('y') }, 3: { 0: C('x'), 1: C('y') } }, 'DupLog');
sh.setActiveRange(sh.getRange(0, 0, 4, 2)); await sleep(300);
const proto = Object.getPrototypeOf(sh.getRange(0, 0, 1, 1));
const log = []; window.__dupLog = log;
const origGetValues = proto.getValues;
proto.getValues = function (...a) { const out = origGetValues.apply(this, a); try { log.push({ fn: 'getValues', range: this.getRange?.(), out }); } catch (e) {} return out; };
const origSetBg = proto.setBackgroundColor;
proto.setBackgroundColor = function (...a) { try { log.push({ fn: 'setBackgroundColor', range: this.getRange?.() }); } catch (e) {} return origSetBg.apply(this, a); };
[...document.querySelectorAll('button')].find(b => b.title.startsWith('数据工具'))?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window }));
await sleep(400);
[...document.querySelectorAll('.popover .popover-item')].find(b => b.textContent.includes('标记重复值'))?.click(); await sleep(700);
proto.getValues = origGetValues; proto.setBackgroundColor = origSetBg;
const bigGets = log.filter(x => x.fn === 'getValues' && x.range && (x.range.endRow - x.range.startRow >= 3));
return { toast: document.querySelector('.toast')?.textContent, getValuesCallsOnBigRange: bigGets, setBackgroundColorCalls: log.filter(x => x.fn === 'setBackgroundColor').map(x => x.range) };
"""

if __name__ == "__main__":
    run(PROBES)
