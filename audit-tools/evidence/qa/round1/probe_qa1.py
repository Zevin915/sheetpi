#!/usr/bin/env python3
"""QA 验收探针 1：纯逻辑（手册/CSV/图表/确认词/列号）+ read_range 限制 + 写回冲突。

运行：
    .venv/bin/python3 audit-tools/.work/qa/probe_qa1.py
"""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "probes"))
from harness import probe, PROBES, run  # noqa: E402


@probe("Q01_manual_consistency")
def _():
    return r"""
const manMod = await import('/src/aiManual.ts');
const agentMod = await import('/src/agent.ts');
const taskMod = await import('/src/tasks.ts');
const man7 = manMod.buildAiManual('prefs', '', 7);
const manDefault = manMod.buildAiManual('prefs', '');
const oldNames = ['create_summary','format_range','evaluate_formula','list_formulas','read_range','write_range','clear_range','sort_range','delete_sheet','switch_sheet'];
const taskIds = taskMod.TASKS.map(t => t.id);
const catLine = (manDefault.match(/任务目录[\s\S]{0,400}/) || [''])[0];
return {
  hasRounds7: /≤7 轮/.test(man7),
  hasRoundsDefault30: /≤30 轮/.test(manDefault),
  roundLine: (manDefault.match(/工具循环[^\n]*/) || [''])[0],
  oneBased: manDefault.includes('按 1 基，1 = 第一列'),
  permissionText: (manDefault.match(/是否弹确认[^\n]*/) || [''])[0],
  oldNamesInManual: oldNames.filter(n => new RegExp('(^|[^A-Za-z_])' + n + '([^A-Za-z_]|$)').test(manDefault)),
  tools: agentMod.AGENT_TOOLS.map(t => t.function.name),
  toolNamesWhitelist: [...agentMod.AGENT_TOOL_NAMES],
  taskIdsExposedInEnum: (agentMod.AGENT_TOOLS.find(t => t.function.name === 'task')?.function?.parameters?.properties?.task?.enum || []).length === taskIds.length,
  taskCount: taskIds.length,
  manualMentionsFormulaEvaluate: manDefault.includes('formula-evaluate'),
  manualMentionsOldSummary: /create_summary/.test(manDefault),
  catalogSnippet: catLine.slice(0, 300),
};
"""


@probe("Q02_read_range_limited_to_selection")
def _():
    return r"""
// 默认设置“允许读取整表”为关闭（全新浏览器配置）
const cells = { 0: { 0: C('a'), 1: C(1) }, 1: { 0: C('b'), 1: C(2) }, 2: { 0: C('c'), 1: C(3) }, 3: { 0: C('d'), 1: C(4) } };
const sh = await load(cells, 'ReadRange');
sh.setActiveRange(sh.getRange(0, 0, 2, 1)); await sleep(500);
let over = null, overErr = null;
try { over = await S.agentRun('read_range', { startRow: 0, startCol: 0, rows: 4, cols: 2 }); }
catch (e) { overErr = String(e && e.message || e); }
let outside = null, outsideErr = null;
try { outside = await S.agentRun('read_range', { startRow: 5, startCol: 0, rows: 2, cols: 1 }); }
catch (e) { outsideErr = String(e && e.message || e); }
return { over, overErr, outside, outsideErr: outsideErr ? outsideErr.slice(0, 200) : null };
"""


@probe("Q03_csv_display_values")
def _():
    return r"""
const files = await import('/src/files.ts');
const snap = {
  sheetOrder: ['s1'],
  sheets: [{ id: 's1', name: 'S', cellData: {
    0: { 0: { v: 45292, t: 2, s: 'd1' }, 1: { v: 0.125, t: 2, s: 'p1' }, 2: { v: 1234567.5, t: 2, s: 't1' }, 3: { v: '文字', t: 1 } },
    1: { 0: { v: 45292.5, t: 2, s: 'd2' } },
  } }],
  styles: { d1: { n: { pattern: 'yyyy-mm-dd' } }, d2: { n: { pattern: 'yyyy-mm-dd hh:mm' } }, p1: { n: { pattern: '0.00%' } }, t1: { n: { pattern: '#,##0.00' } } },
};
let err = null, csv = null;
try { csv = files.snapshotToCsv(snap); } catch (e) { err = String(e); }
return { csv, err };
"""


@probe("Q04_write_file_changed")
def _():
    return r"""
const files = await import('/src/files.ts');
const snap = { sheetOrder: ['s1'], sheets: [{ id: 's1', name: 'S', cellData: { 0: { 0: { v: '新内容', t: 1 } } } }], styles: {} };
let fileState = { lastModified: 9999, size: 100 };
const writes = [];
const handle = {
  getFile: async () => ({ lastModified: fileState.lastModified, size: fileState.size }),
  createWritable: async () => ({ write: async (b) => { writes.push(new TextDecoder().decode(b)); }, close: async () => {} }),
};
const ref = { name: 'x.csv', handle, stamp: { mtime: 1000, size: 100 } };
let err = null; let ok = null;
try { ok = await files.writeFileRef(ref, snap); } catch (e) { err = { message: String(e && e.message), code: e && e.code }; }
const wroteAfterConflict = writes.length;
let forced = null; let forcedErr = null;
try { forced = await files.writeFileRef(ref, snap, { force: true }); } catch (e) { forcedErr = String(e && e.message || e); }
const stampAfter = ref.stamp;
const unchangedOk = files.stampChanged({ mtime: 1, size: 5 }, { mtime: 1, size: 5 });
const changedMtime = files.stampChanged({ mtime: 1, size: 5 }, { mtime: 2, size: 5 });
const changedSize = files.stampChanged({ mtime: 1, size: 5 }, { mtime: 1, size: 6 });
const bothNull = files.stampChanged(null, { mtime: 1, size: 5 });
return { err, ok, wroteAfterConflict, forced, forcedErr, stampAfter, writes, unchangedOk, changedMtime, changedSize, bothNull, codeConst: files.FILE_CHANGED_CODE, msgIsChinese: /文件已被其它程序修改/.test(files.FILE_CHANGED_MESSAGE) };
"""


@probe("Q05_voice_confirm_cases")
def _():
    return r"""
const { classifyVoiceConfirm } = await import('/src/agent.ts');
const cases = ['确认','确定','执行','同意','可以','好的','好','是的','是','继续','开始','没问题','就这么办','行',
  '好 的','确认执行吧','是的执行吧','继续吧',
  '好的不要执行','不行','不可以','不要','不用','别','取消','确认取消','取消确认','算了','再想想','不确定','我不确定','好像不对','不太对','不太行','不对','不好说','拒绝','停止','等等','否','退回',
  '可以吗','嗯','嗯嗯','好的吗','行吗','好的确认','可以可以','确认不执行','好不好','行不行','确认一下'];
return Object.fromEntries(cases.map(c => [c, classifyVoiceConfirm(c)]));
"""


@probe("Q06_chart_header_and_formats")
def _():
    return r"""
const charts = await import('/src/charts.ts');
const view = await import('/src/chartView.ts');
function makeSheet(vals, disp, formats) {
  const sel = {
    getRow: () => 0, getColumn: () => 0,
    getValues: () => vals, getDisplayValues: () => disp ?? vals,
  };
  return {
    getSheetId: () => 's1', getSheetName: () => 'S',
    getSelection: () => ({ getActiveRange: () => sel }),
    getRange: (row, col, rows, cols) => (rows === 1 && cols === 1)
      ? { getCellStyle: () => ({ numberFormat: { pattern: formats?.[row]?.[col] } }) }
      : sel,
  };
}
// 3.2：5 行纯数字、没有表头
const noHeaderVals = [[100],[120],[90],[110],[130]];
const m1 = charts.buildChartModel(makeSheet(noHeaderVals), { kind: 'bar', grouping: 'clustered', horizontal: false, title: 't' });
// 有表头
const withHeader = [['月份','金额'],['1月',100],['2月',120]];
const m2 = charts.buildChartModel(makeSheet(withHeader), { kind: 'bar', grouping: 'clustered', horizontal: false, title: 't' });
// 3.14：百分比 / 千分位
const pctVals = [[0.125],[0.25]];
const pctFmts = [[null],[ '0.00%'],[ '0.00%']];
const m3 = charts.buildChartModel(makeSheet(pctVals, pctVals, pctFmts), { kind: 'bar', grouping: 'clustered', horizontal: false, title: 't' });
const opt3 = m3 ? view.chartOption({ ...m3, style: { ...m3.style, dataLabels: true, legend: 'none' } }) : null;
const yOf = (o) => !o ? null : (Array.isArray(o.yAxis) ? o.yAxis[0] : o.yAxis);
const axisFmt = yOf(opt3)?.axisLabel?.formatter;
const seriesFmt = opt3?.series?.[0]?.label?.formatter;
const thousandOpt = view.chartOption({ kind: 'bar', horizontal: false, title: 't', categories: ['a'], series: [{ name: 'S', values: [1234567.5], categories: ['a'], type: 'bar', numberFormat: '#,##0.00' }], style: { legend: 'none', axisDecimals: 2 } });
return {
  noHeaderRows: m1?.series?.[0]?.values?.length,
  noHeaderHeaderFlag: m1?.range?.headerRow,
  withHeaderHeaderFlag: m2?.range?.headerRow,
  withHeaderValues: m2?.series?.[0]?.values?.length,
  pctFormat: m3?.series?.[0]?.numberFormat,
  yAxisIsArray: Array.isArray(opt3?.yAxis),
  axisLabel125: axisFmt ? axisFmt(0.125) : null,
  axisLabel1250: axisFmt ? axisFmt(0.125) + ' / ' + axisFmt(1.25) : null,
  seriesLabel125: seriesFmt ? seriesFmt({ name: 'x', value: 0.125 }) : null,
  thousandAxis: yOf(thousandOpt)?.axisLabel?.formatter ? yOf(thousandOpt).axisLabel.formatter(1234567.5) : null,
};
"""


@probe("Q07_tint_math")
def _():
    return r"""
const conv = await import('/src/convert.ts');
return {
  e1: conv.applyTint('ED7D31', 0.4),
  e2: conv.applyTint('4472C4', 0.4),
  e3: conv.applyTint('4472C4', -0.5),
  e4: conv.applyTint('4472C4', 0),
  e5: conv.applyTint('FFFFFF', 0.5),
  e6: conv.applyTint('000000', -0.5),
};
"""


if __name__ == "__main__":
    run(PROBES)
