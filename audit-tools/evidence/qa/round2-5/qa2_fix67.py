#!/usr/bin/env python3
"""QA2 独立复核 · 修6（多张目录/查找表重新导入）+ 修7（连续建图重叠）。

修6 与开发方不同：两张目录表故意“内容不同”（第二张建之前新增了一张数据表），
导出成 xlsx 再读回来，逐行核对目标表，并在应用里真实点击“打开”列验证跳转；
查找结果表也做同样的事（开发方的 Node 测试只覆盖 __tocs）。
修7 与开发方不同：25 张连续 AI 建图（超过一列往下排的上限，必须换列）、
宽数据区、工具栏建图、编辑已有图表不改锚点、图表集合、切标签再切回。
运行：NO_PROXY='*' .venv/bin/python3 audit-tools/.work/qa2/qa2_fix67.py
"""
import sys

sys.path.insert(0, "/Users/hz/project/xlsx/sheetx/audit-tools/probes")
from harness import probe, PROBES, run  # noqa: E402

CHART_HELPERS = r"""
const rectOf = (sheet, c) => {
  const a = c.anchor || {};
  let x = 0, y = 0;
  for (let i = 0; i < Number(a.col ?? 0); i++) x += Number(sheet.getColumnWidth(i));
  for (let i = 0; i < Number(a.row ?? 0); i++) y += Number(sheet.getRowHeight(i));
  return { title: c.title, id: c.id, sheetId: c.sheetId ?? '', col: Number(a.col ?? 0), row: Number(a.row ?? 0),
    x, y, x2: x + Number(a.width ?? 0), y2: y + Number(a.height ?? 0) };
};
const overlaps = (list) => {
  const out = [];
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j];
    if (a.x < b.x2 && b.x < a.x2 && a.y < b.y2 && b.y < a.y2) out.push(`${a.title || a.id} × ${b.title || b.id}`);
  }
  return out;
};
const mkWB = (specs) => {
  const sheets = {}; const order = [];
  for (const s of specs) {
    sheets[s.id] = { id: s.id, name: s.name, rowCount: s.rows || 2000, columnCount: 26, cellData: s.cells || {},
      freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } };
    order.push(s.id);
  }
  return { id: 'p' + Math.random().toString(36).slice(2, 8), name: 'wb', sheetOrder: order, sheets, styles: {} };
};
"""


@probe("F6A_toc_export_reimport_click")
def _():
    return CHART_HELPERS + r"""
try {
const conv = await import('/src/convert.ts');
// 两张目录表内容不同：第一张建完后再新增一张数据表，第二张目录会多一行
const snap = mkWB([
  { id: 's1', name: '数据一', cells: { 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('Alice'), 1: C(10) } } },
  { id: 's2', name: '数据二', cells: { 0: { 0: C('名'), 1: C('值') }, 1: { 0: C('Bob'), 1: C(20) } } },
]);
await S.loadSnapshot(snap, 'TocWB.xlsx', null); await sleep(900);
await S.runTask('toc-create', {}); await sleep(900);
// 新增第三张表（第二张目录会把它也列进去，这样两张目录内容不同，能验证“各自保留”而不是互相覆盖）
const wb = api.getActiveWorkbook();
const third = wb.create('数据三', 100, 26);
third.getRange(0, 0, 2, 2).setValues([['名', '值'], ['Carol', 30]]);
await sleep(500);
await S.runTask('toc-create', {}); await sleep(1200);
const sheetNamesBefore = wb.getSheets().map(s => s.getSheetName());
const sheetCountBefore = wb.getSheets().length;
const snapOut = await S.getSnapshot();
const buf = await conv.snapshotToXlsx(snapOut);
const back = await conv.xlsxToSnapshot(buf);
const nameById = new Map(back.sheets.map(s => [s.id, s.name]));
const tocSummary = Object.values(back.__tocs ?? {}).map(t => ({
  sheet: nameById.get(t.sheetId),
  targets: Object.entries(t.rows ?? {}).map(([r, id]) => [Number(r), nameById.get(id)]).sort((a, b) => a[0] - b[0]),
}));
tocSummary.sort((a, b) => String(a.sheet).localeCompare(String(b.sheet)));
// 把导出的文件读回应用，真实点击“打开”列
await S.loadSnapshot(back, 'TocReload.xlsx', null); await sleep(1400);
const wb2 = api.getActiveWorkbook();
const canvas = document.querySelector('#univer-container canvas');
const clickCell = async (sheetName, row, col) => {
  const sh = wb2.getSheetByName(sheetName);
  await wb2.setActiveSheet(sh); await sleep(250);
  sh.setActiveRange(sh.getRange(row, col)); await sleep(250);
  canvas.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  await sleep(700);
  return wb2.getActiveSheet()?.getSheetName();
};
const clickResults = {};
clickResults['目录!C2'] = await clickCell('目录', 1, 2);
clickResults['目录!C3'] = await clickCell('目录', 2, 2);
clickResults['目录_1!C4'] = await clickCell('目录_1', 3, 2);
return { sheetNamesBefore, sheetCountBefore, bytes: buf.byteLength, tocSummary,
  tocCount: Object.keys(back.__tocs ?? {}).length, clickResults };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("F6B_search_export_reimport_click")
def _():
    return CHART_HELPERS + r"""
try {
const conv = await import('/src/convert.ts');
const snap = mkWB([
  { id: 's1', name: '数据一', cells: { 0: { 0: C('名'), 1: C('城市') }, 1: { 0: C('Alice'), 1: C('上海') } } },
  { id: 's2', name: '数据二', cells: { 0: { 0: C('名'), 1: C('城市') }, 1: { 0: C('Bob'), 1: C('北京') } } },
]);
await S.loadSnapshot(snap, 'SearchWB.xlsx', null); await sleep(900);
const wb = api.getActiveWorkbook();
const setInput = (v) => {
  const input = document.querySelector('.search-modal .search-input');
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(input, v); input.dispatchEvent(new Event('input', { bubbles: true }));
};
const openSearch = async (sheetName) => {
  await wb.setActiveSheet(wb.getSheetByName(sheetName)); await sleep(250);
  document.querySelector('button[title^="查找"]')?.click(); await sleep(350);
};
const runAll = async (q) => {
  setInput(q); await sleep(250);
  [...document.querySelectorAll('.search-actions button')].find(b => (b.textContent || '').includes('查找全部'))?.click();
  let meta = '';
  for (let i = 0; i < 12; i++) { await sleep(300); meta = document.querySelector('.search-meta')?.textContent ?? ''; if (/共 \d+ 条结果/.test(meta)) break; }
  [...document.querySelectorAll('.search-actions button')].find(b => (b.textContent || '').includes('生成结果表'))?.click();
  await sleep(900);
  return meta;
};
await openSearch('数据一'); const meta1 = await runAll('Alice');
await openSearch('数据二'); const meta2 = await runAll('Bob');
const sheetNames = wb.getSheets().map(s => s.getSheetName());
const snapOut = await S.getSnapshot();
const buf = await conv.snapshotToXlsx(snapOut);
const back = await conv.xlsxToSnapshot(buf);
const nameById = new Map(back.sheets.map(s => [s.id, s.name]));
const searchSummary = Object.values(back.__searchLinksAll ?? {}).map(l => ({
  sheet: nameById.get(l.sheetId),
  rows: Object.entries(l.rows ?? {}).map(([r, h]) => [Number(r), nameById.get(h.sheetId), h.row, h.col]).sort((a, b) => a[0] - b[0]),
}));
searchSummary.sort((a, b) => String(a.sheet).localeCompare(String(b.sheet)));
await S.loadSnapshot(back, 'SearchReload.xlsx', null); await sleep(1400);
const wb2 = api.getActiveWorkbook();
const canvas = document.querySelector('#univer-container canvas');
const clickOpen = async (sheetName, row, col) => {
  const sh = wb2.getSheetByName(sheetName);
  await wb2.setActiveSheet(sh); await sleep(250);
  sh.setActiveRange(sh.getRange(row, col)); await sleep(250);
  canvas.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  await sleep(1100);
  const cur = wb2.getActiveSheet();
  const sel = cur?.getSelection?.()?.getActiveRange?.();
  return { to: cur?.getSheetName(), row: sel?.getRange?.()?.startRow ?? sel?.getRow?.(), col: sel?.getRange?.()?.startColumn ?? sel?.getColumn?.(),
    status: document.querySelector('.status')?.textContent ?? null };
};
const clickResults = { '查找!E2': await clickOpen('查找', 1, 4), '查找_1!E2': await clickOpen('查找_1', 1, 4) };
return { meta1, meta2, sheetNames, searchCount: Object.keys(back.__searchLinksAll ?? {}).length,
  searchSummary, clickResults };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("F7A_25_charts_no_overlap")
def _():
    return CHART_HELPERS + r"""
try {
const data = { 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } };
await S.loadSnapshot(mkWB([{ id: 's1', name: '一', rows: 2000, cells: data }]), 'ManyCharts.xlsx', null); await sleep(900);
const wb = api.getActiveWorkbook(); const sh = wb.getSheetByName('一');
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(300);
let err = null;
for (let i = 0; i < 25; i++) {
  try { await S.runTask('chart-create', { range: 'A1:B3', kind: 'bar', title: '连续图' + i }); }
  catch (e) { err = String(e?.message ?? e); break; }
  await sleep(120);
}
await sleep(500);
const out = await S.getSnapshot();
const rects = (out.__charts ?? []).filter(c => !c.sheetId || c.sheetId === 's1').map(c => rectOf(sh, c));
const rowsUsed = rects.map(r => r.row), colsUsed = rects.map(r => r.col);
return { created: rects.length, err, overlaps: overlaps(rects),
  minRow: Math.min(...rowsUsed), maxRow: Math.max(...rowsUsed), minCol: Math.min(...colsUsed), maxCol: Math.max(...colsUsed),
  movedToNewColumn: colsUsed.some(c => c > 3), uniquePositions: new Set(rects.map(r => r.col + ',' + r.row)).size };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("F7B_toolbar_charts_wide_data")
def _():
    return CHART_HELPERS + r"""
try {
const cells = { 0: {}, 1: {}, 2: {}, 3: {} };
for (let c = 0; c < 10; c++) { cells[0][c] = C('列' + c); }
for (let r = 1; r <= 3; r++) for (let c = 0; c < 10; c++) cells[r][c] = C(r * 10 + c);
await S.loadSnapshot(mkWB([{ id: 's1', name: '宽表', rows: 1000, cells }]), 'WideCharts.xlsx', null); await sleep(900);
const wb = api.getActiveWorkbook(); const sh = wb.getSheetByName('宽表');
sh.setActiveRange(sh.getRange(0, 0, 4, 10)); await sleep(300);
for (let i = 0; i < 8; i++) {
  [...document.querySelectorAll('button')].find(b => (b.title || '').startsWith('插入图表'))?.click();
  await sleep(600);
  [...document.querySelectorAll('.chart-modal .modal-actions button')].find(b => b.classList.contains('primary'))?.click();
  await sleep(900);
}
await sleep(500);
const out = await S.getSnapshot();
const rects = (out.__charts ?? []).filter(c => !c.sheetId || c.sheetId === 's1').map(c => rectOf(sh, c));
return { created: rects.length, overlaps: overlaps(rects), baseColOfData: 11,
  positions: rects.map(r => [r.col, r.row]),
  allAtOrRightOfData: rects.every(r => r.col >= 11) };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("F7C_edit_keeps_anchor")
def _():
    return CHART_HELPERS + r"""
try {
const data = { 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } };
await S.loadSnapshot(mkWB([{ id: 's1', name: '一', rows: 2000, cells: data }]), 'EditCharts.xlsx', null); await sleep(900);
const wb = api.getActiveWorkbook(); const sh = wb.getSheetByName('一');
sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(300);
const created = [];
for (let i = 0; i < 3; i++) { const r = await S.runTask('chart-create', { range: 'A1:B3', kind: 'bar', title: '编辑前' + i }); created.push(r.id); await sleep(200); }
let snap = await S.getSnapshot();
const before = (snap.__charts ?? []).map(c => ({ id: c.id, title: c.title, col: c.anchor?.col, row: c.anchor?.row, w: c.anchor?.width, h: c.anchor?.height }));
for (const id of created) { await S.runTask('chart-update', { id, title: '改过-' + id.slice(-3), legend: 'bottom', dataLabels: true }); await sleep(200); }
await sleep(400);
snap = await S.getSnapshot();
const after = (snap.__charts ?? []).map(c => ({ id: c.id, title: c.title, col: c.anchor?.col, row: c.anchor?.row, w: c.anchor?.width, h: c.anchor?.height }));
const anchorsUnchanged = before.every(b => { const a = after.find(x => x.id === b.id); return a && a.col === b.col && a.row === b.row && a.w === b.w && a.h === b.h; });
const titlesChanged = after.filter(a => String(a.title).startsWith('改过-')).length;
// 编辑后再建一张：新图不能压到已编辑的图上
await S.runTask('chart-create', { range: 'A1:B3', kind: 'bar', title: '编辑后新建' }); await sleep(400);
snap = await S.getSnapshot();
const rects = (snap.__charts ?? []).filter(c => !c.sheetId || c.sheetId === 's1').map(c => rectOf(sh, c));
return { created: created.length, anchorsUnchanged, titlesChanged, overlapsAfterEdit: overlaps(rects), totalCharts: rects.length };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


@probe("F7D_chart_collection_and_switch")
def _():
    return CHART_HELPERS + r"""
try {
const d1 = { 0: { 0: C('月'), 1: C('额') }, 1: { 0: C('1月'), 1: C(100) }, 2: { 0: C('2月'), 1: C(120) } };
const d2 = { 0: { 0: C('季'), 1: C('数') }, 1: { 0: C('Q1'), 1: C(7) }, 2: { 0: C('Q2'), 1: C(9) } };
await S.loadSnapshot(mkWB([{ id: 's1', name: '甲', rows: 2000, cells: d1 }, { id: 's2', name: '乙', rows: 2000, cells: d2 }]), 'CollectCharts.xlsx', null); await sleep(900);
const wb = api.getActiveWorkbook();
await wb.setActiveSheet(wb.getSheetByName('甲'));
let sh = wb.getSheetByName('甲'); sh.setActiveRange(sh.getRange(0, 0, 3, 2)); await sleep(250);
await S.runTask('chart-create', { range: 'A1:B3', kind: 'bar', title: '甲图1' }); await sleep(200);
await S.runTask('chart-create', { range: 'A1:B3', kind: 'line', title: '甲图2' }); await sleep(200);
await S.runTask('chart-create', { sheet: '乙', range: 'A1:B3', kind: 'pie', title: '乙图1' }); await sleep(400);
// 其他标签，用于切换回归
await S.loadSnapshot(mk({ 0: { 0: C('other') } }, 'Other'), 'Other.xlsx', null); await sleep(800);
const key = S.docs().slice(-2)[0].key;   // 图表所属标签（倒数第二个，最后一个 Other 是活动）
await S.switchDoc(key); await sleep(1000);
const beforeCollect = (await S.getSnapshot()).__charts?.length ?? 0;
[...document.querySelectorAll('button')].find(b => (b.title || '').includes('图表集合'))?.click();
await sleep(1500);
let snap = await S.getSnapshot();
const sheetsNow = api.getActiveWorkbook().getSheets().map(s => s.getSheetName());
const coll = api.getActiveWorkbook().getSheetByName('图表集合');
const collId = coll?.getSheetId?.();
const clones = (snap.__charts ?? []).filter(c => c.sheetId === collId);
const cloneRects = clones.map(c => rectOf(coll, c));
const clonesOverlap = overlaps(cloneRects);
// 切到别的标签再切回来，图表数量与位置不应变化
const anchorsBefore = (snap.__charts ?? []).map(c => [c.id, c.anchor?.col, c.anchor?.row]);
await S.switchDoc(S.docs().find(d => d.name === 'Other.xlsx').key); await sleep(800);
await S.switchDoc(key); await sleep(1200);
const snap2 = await S.getSnapshot();
const anchorsAfter = (snap2.__charts ?? []).map(c => [c.id, c.anchor?.col, c.anchor?.row]);
return { beforeCollect, totalAfterCollect: snap.__charts?.length ?? 0, sheetsNow, hasCollectionSheet: !!coll,
  clones: clones.length, cloneTitles: clones.map(c => c.title), clonesOverlap,
  anchorsSurviveTabSwitch: JSON.stringify(anchorsBefore) === JSON.stringify(anchorsAfter),
  countAfterSwitch: anchorsAfter.length };
} catch (e) { return { PROBE_ERROR_JS: String(e && e.stack || e) }; }
"""


if __name__ == "__main__":
    run(PROBES)
