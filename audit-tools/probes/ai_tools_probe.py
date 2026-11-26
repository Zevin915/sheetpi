#!/usr/bin/env python3
"""AI 工具反馈探针：行高列宽 / 版面自检 / 建图可见性（2026-11-26 用户实测暴露的三类问题）。

背景（都是 SheetX 工具侧的问题，不是模型的）：
    - 模型用 range=17:17 调第 17 行，工具没收到 target 就默认按列处理，把 A–C 的列宽改了还回“成功”；
    - 模型先把行设成固定高度、再写入长文本，文字被裁，没有任何一步发现；工具里的 auto 只是按第一列字数粗估；
    - 模型靠视口截图判断图在不在；图建在别的表上、或落在屏幕范围之外时截不到，于是反复删了重建。

运行（dev server 在 5188；浏览器经静音 harness 启动，不开语音）：
    SHEETX_URL=http://localhost:5188/ .venv/bin/python3 audit-tools/probes/ai_tools_probe.py
结果里每个布尔值都是断言（true = 通过）；有 false 或 PROBE_ERROR 时退出码为 1。以 _ 开头的键是原始数据。

覆盖：
    resize_target      不传 target 也按写法判断行 / 列（17:17 是行、A:C 是列）；判断不了的报错说清收到了什么；
                       界面对话框用的“A1 + target”写法、index、同义写法照常；不再悄悄改列宽
    resize_auto        被裁的行用 auto=true 按内容撑开（引擎的自适应）；放不下的列用 auto 加宽；前后都用 layout-check 核对
    layout_check       只读（不把文档标成“未保存”）；报出被裁的行、被截的列并给出修法；整行写法、空表、合并单元格
    chart_placement    图不压表上的数据（E3:F5 有数据时不会锚在 E1）；连续两张图不互相覆盖
    chart_visibility   建在别的表上 → 自动切过去；建在屏幕范围外 → 自动滚到图；返回值和 chart-list 如实报告位置与可见性
    screenshot_by_id   按 id 截指定的图；id 的图不在当前页面时报错指路；没有可见的图时回退视口并说明“截不到 ≠ 不存在”
    write_and_read     写入的左上角支持 A1 写法，返回实际写入的区域（数字起点是 0 基）；新增只读的 read-range；
                       建图遇到第一行不是表头时报错里带第一行的实际值（真实模型实测暴露的三个问题）
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run  # noqa: E402

TRY = "const tryIt = (p) => Promise.resolve().then(() => p()).then((r) => ({ ok: true, r }), (e) => ({ ok: false, e: String(e?.message ?? e) }));"


@probe("resize_target")
def _():
    return TRY + r"""
const sh = await load({ 0: { 0: C("a", { t: 1 }), 1: C("b", { t: 1 }), 2: C("c", { t: 1 }) }, 1: { 0: C(1), 1: C(2), 2: C(3) } }, "行高工具");
const call = (p) => tryIt(() => S.runTask("resize", p));
const colW = () => [0, 1, 2].map((c) => Number(sh.getColumnWidth(c)));
const rowH = (r) => Number(sh.getRowHeight(r));
const w0 = colW();
const a = await call({ range: "17:17", size: 44 });                        // 用户截图里失败的写法：不传 target
const aCols = colW();
const b = await call({ range: "A:C", size: 60 });                          // 不传 target：字母写法是列
const bCols = colW();
const c = await call({ range: "A5:C5", size: 44 });                        // 两种都说得通
const d = await call({ range: "all", size: 30 });                          // 全部行还是全部列
const e = await call({ range: "17:17", target: "banana", size: 44 });      // 不认识的 target
const f = await call({ index: 17, target: "row", size: 36 });              // index 是 0 基：第 18 行
const g = await call({ target: "height", range: "15:15", size: 40 });      // 同义写法
const h = await call({ target: "row", range: "A5:A5", size: 30 });         // 界面对话框的写法（A1 + target）
const hRow = rowH(4);
const i = await call({ range: "3:5", size: 28 });                          // 多行
const j = await call({ target: "col", range: "all", size: 70 });           // 明说 target 的 all 照常（放最后：会改列宽）
return {
  numericRange_isRow: a.ok && a.r.target === "row" && a.r.from === 16 && a.r.to === 16,
  numericRange_rowIs44: rowH(16) === 44,
  numericRange_didNotTouchColumns: JSON.stringify(aCols) === JSON.stringify(w0),
  numericRange_returnsActualHeights: a.ok && a.r.after?.["17"] === 44,
  numericRange_remindsAboutFixedHeight: a.ok && typeof a.r.note === "string" && a.r.note.includes("layout-check"),
  letters_isCol: b.ok && b.r.target === "col" && bCols[0] === 60 && bCols[2] === 60,
  ambiguousA1_asksForTarget: !c.ok && c.e.includes("不确定要改行高还是列宽") && c.e.includes("target=row|col") && c.e.includes("A5:C5"),
  ambiguousAll_asksForTarget: !d.ok && d.e.includes("range=all") && d.e.includes("target=row|col"),
  unknownTarget_refuses: !e.ok && e.e.includes("target=banana"),
  explicitRowWithIndex: f.ok && f.r.target === "row" && rowH(17) === 36,
  synonymHeight_isRow: g.ok && g.r.target === "row" && rowH(14) === 40,
  dialogNotationStillWorks: h.ok && hRow === 30,
  multiRow: i.ok && i.r.count === 3 && rowH(2) === 28 && rowH(4) === 28,
  allWithTarget_stillWorks: j.ok && j.r.target === "col" && colW()[1] === 70,
  _raw: { a: a.ok ? a.r : a, b: b.ok ? b.r : b.e, c: c.ok ? c.r : c.e, d: d.ok ? d.r : d.e, e: e.ok ? e.r : e.e },
};
"""


@probe("resize_auto_layout")
def _():
    return TRY + r"""
await load({}, "版面自检", { sheetName: "说明", extraSheets: [{ id: "s2", name: "空表" }] });
const sh = api.getActiveWorkbook().getSheetByName("说明");
await sleep(300);
const dirtyAtStart = lastDoc().dirty;
const lc0 = await S.runTask("layout-check", {});
await sleep(200);
const dirtyAfterCheck = lastDoc().dirty;
const long1 = "残差应无规律地围绕 0 波动；若呈现漏斗/喇叭形特征，需改用对数或多项式模型，并改用加权最小二乘重新估计";
const long2 = "因为用了平方，单个极端点会显著拉动回归线，建议用 LINEST 检查或剔除后重算";
await S.runTask("write-range", { startRow: 35, startCol: 0, values: [["六、注意事项", ""], ["1. 相关不包含因果", "X 与 Y 高度相关，不代表 X 导致 Y，可能存在共同驱动因素"], ["2. 注意外推风险", long1], ["3. 关注残差图", long2]] });
await S.runTask("format-style", { range: "A36:B39", style: { wrap: true } });
await S.runTask("resize", { target: "row", range: "36:39", size: 24 });       // 复现：先把行固定成 24 → 文字被裁
const heightsBefore = [35, 36, 37, 38].map((r) => Number(sh.getRowHeight(r)));
const lc1 = await S.runTask("layout-check", {});
const fix = await S.runTask("resize", { target: "row", range: lc1.rowFix, auto: true });   // 按自检给的修法修
await sleep(300);
const heightsAfter = [35, 36, 37, 38].map((r) => Number(sh.getRowHeight(r)));
const lc2 = await S.runTask("layout-check", {});
// 列：C1 一段不换行的长文本，D1 紧挨着有内容 → 文字被挡住
await S.runTask("write-range", { startRow: 0, startCol: 2, values: [["这是一段没有开自动换行的长文本，右边紧挨着有内容"], ["x"]] });
const lc3 = await S.runTask("layout-check", { range: "C1:D2" });
const cw0 = Number(sh.getColumnWidth(2));
const ca = await tryIt(() => S.runTask("resize", { range: "C:C", auto: true }));
const cw1 = Number(sh.getColumnWidth(2));
const lc4 = await S.runTask("layout-check", { range: "C1:D2" });
const lcRow = await S.runTask("layout-check", { range: "37:37" });
const lcEmpty = await S.runTask("layout-check", { sheet: "空表" });
// 合并单元格：A1:C1 合并 + 换行 + 长文本，行高固定成 12 → 报 A1
await S.runTask("write-range", { startRow: 0, startCol: 0, values: [[long1]] });
await S.runTask("merge", { range: "A1:C1" });
await S.runTask("format-style", { range: "A1:C1", style: { wrap: true } });
await S.runTask("resize", { target: "row", range: "1:1", size: 12 });
const lcMerge = await S.runTask("layout-check", { range: "A1:C1" });
return {
  checkIsReadOnly: dirtyAtStart === false && dirtyAfterCheck === false && lc0.ok === true,
  detectedClippedRows: lc1.ok === false && lc1.rowFix === "37:39" && new Set(lc1.clippedRows.map((r) => r.row)).size === 3,
  clippedRowsCarryNumbers: lc1.clippedRows.every((r) => r.needed > r.height && r.cell && r.lines >= 2 && r.row >= 37) && typeof lc1.rowFixHint === "string",
  autoFixUsesGivenRange: fix.auto === true && fix.target === "row" && fix.count === 3 && Object.keys(fix.after || {}).length === 3,
  rowsNowFitContent: heightsAfter[1] > 24 && heightsAfter[2] >= 150 && heightsAfter[3] > 24 && heightsAfter[0] === 24,   // 只有被裁的行变高
  checkPassesAfterFix: lc2.ok === true && lc2.clippedRows.length === 0 && String(lc2.note).includes("没有发现"),
  detectedTruncatedColumn: lc3.ok === false && lc3.truncated.length === 1 && lc3.truncated[0].cell === "C1" && lc3.colFix?.[0] === "C" && typeof lc3.colFixHint === "string",
  colAutoWidensToFit: ca.ok && ca.r.auto === true && ca.r.target === "col" && cw1 > cw0 && cw1 >= lc3.truncated[0].needed,
  truncatedGoneAfterAuto: lc4.ok === true && lc4.truncated.length === 0,
  wholeRowNotation: /^A37:[A-Z]+37$/.test(lcRow.range),
  emptySheet: lcEmpty.ok === true && lcEmpty.checkedCells === 0,
  mergedCellReported: lcMerge.ok === false && lcMerge.clippedRows.some((r) => r.cell === "A1"),
  _raw: {
    heightsBefore, heightsAfter,
    clipped: lc1.clippedRows.map((r) => `${r.row}:${r.height}→${r.needed}(${r.lines}行)`),
    truncated: lc3.truncated, cw0, cw1, ca: ca.ok ? ca.r : ca,
    merged: lcMerge.clippedRows.map((r) => `${r.cell}:${r.height}→${r.needed}`),
  },
};
"""


@probe("chart_placement")
def _():
    return TRY + r"""
const cells = {};
const put = (r, c, v) => { (cells[r] = cells[r] || {})[c] = C(v, typeof v === "string" ? { t: 1 } : {}); };
put(0, 0, "月份"); put(0, 1, "广告投入"); put(0, 2, "销售额");
for (let i = 1; i <= 5; i++) { put(i, 0, i + "月"); put(i, 1, 10 + i * 3); put(i, 2, 50 + i * 7); }
put(2, 4, "E3 这里已经有数据了"); put(2, 5, "F3 也有"); put(3, 4, "E4 数据"); put(3, 5, "F4 数据"); put(4, 4, "E5 数据"); put(4, 5, "F5 数据");
await S.loadSnapshot(mk(cells, "图表摆放", { sheetName: "数据" }), "图表摆放.xlsx", null);
await sleep(900);
const boxOf = (id) => document.querySelector(`.chart-box[data-chart-id="${id}"]`);
const c1 = await S.runTask("chart-create", { range: "A1:C6", kind: "bar", title: "柱形" });
const c2 = await S.runTask("chart-create", { range: "A1:C6", kind: "line", title: "折线" });
await sleep(900);
// 第二张图在第一张下方，建完会自动滚下去；比对“图框有没有压住 E3”之前先把页面滚回左上角
api.getActiveWorkbook().getActiveSheet().scrollToCell(0, 0, 0);
await sleep(700);
// 图所占的行列范围（按返回的锚点和像素尺寸粗算：列宽 88、行高 24）
const covers = (c, r0, c0, r1, c1_) => !(c.anchorCol + 9 <= c0 || c0 + 1 < c.anchorCol || c.anchorRow + 18 <= r0 || r1 < c.anchorRow);
const b1 = boxOf(c1.id)?.getBoundingClientRect(), b2 = boxOf(c2.id)?.getBoundingClientRect();
const boxesOverlap = !!b1 && !!b2 && !(b1.right <= b2.left || b2.right <= b1.left || b1.bottom <= b2.top || b2.bottom <= b1.top);
// 图框有没有压住 E3（单元格 E3 的屏幕位置：按列宽、行高累加，加上表头）
const sh = api.getActiveWorkbook().getActiveSheet();
const leftOf = (col) => 50 + Array.from({ length: col }, (_, i) => Number(sh.getColumnWidth(i))).reduce((a, b) => a + b, 0);
const topOf = (row) => 24 + Array.from({ length: row }, (_, i) => Number(sh.getRowHeight(i))).reduce((a, b) => a + b, 0);
const wrap = document.querySelector(".grid-wrap")?.getBoundingClientRect();
const e3 = { left: (wrap?.left ?? 0) + leftOf(4), top: (wrap?.top ?? 0) + topOf(2), right: (wrap?.left ?? 0) + leftOf(6), bottom: (wrap?.top ?? 0) + topOf(5) };
const hitsE3 = (b) => !!b && !(b.right <= e3.left || e3.right <= b.left || b.bottom <= e3.top || e3.bottom <= b.top);
return {
  firstNotAtE1: c1.anchor !== "E1",
  firstDoesNotCoverE3F5: !covers(c1, 2, 4, 4, 5) && !hitsE3(b1),
  firstStaysNextToData: c1.anchorCol <= 8 && c1.anchorRow === 0,          // 期望 G1：越过 E、F 两列的数据，仍在数据旁边
  firstRendered: !!b1,
  secondDoesNotOverlapFirst: !boxesOverlap,
  secondDoesNotCoverE3F5: !covers(c2, 2, 4, 4, 5) && !hitsE3(b2),
  secondRendered: !!b2,
  _raw: { c1: { anchor: c1.anchor, visible: c1.visibleInViewport }, c2: { anchor: c2.anchor, visible: c2.visibleInViewport }, boxesOverlap, e3 },
};
"""


@probe("chart_visibility")
def _():
    return TRY + r"""
const cells = {};
const put = (r, c, v) => { (cells[r] = cells[r] || {})[c] = C(v, typeof v === "string" ? { t: 1 } : {}); };
put(0, 0, "月份"); put(0, 1, "广告投入"); put(0, 2, "销售额");
for (let i = 1; i <= 6; i++) { put(i, 0, i + "月"); put(i, 1, 10 + i * 3); put(i, 2, 50 + i * 7); }
await S.loadSnapshot(mk(cells, "图表可见性", { sheetName: "数据", extraSheets: [{ id: "s2", name: "分析" }, { id: "s3", name: "宽表", cols: 60 }, { id: "s4", name: "窄表" }] }), "图表可见性.xlsx", null);
await sleep(900);
const boxOf = (id) => document.querySelector(`.chart-box[data-chart-id="${id}"]`);
const grid = () => document.querySelector("#univer-container").getBoundingClientRect();
const visiblePct = (id) => { const el = boxOf(id); if (!el) return 0; const r = el.getBoundingClientRect(), g = grid();
  const w = Math.max(0, Math.min(r.right, g.right) - Math.max(r.left, g.left)), h = Math.max(0, Math.min(r.bottom, g.bottom) - Math.max(r.top, g.top));
  return Math.round(w * h / (r.width * r.height) * 100); };
const sheetNow = () => api.getActiveWorkbook().getActiveSheet().getSheetName();
const data = [["月份", "广告投入", "销售额"], ...Array.from({ length: 6 }, (_, i) => [`${i + 1}月`, 10 + (i + 1) * 3, 50 + (i + 1) * 7])];
await S.runTask("write-range", { sheet: "分析", startRow: 0, startCol: 0, values: data });
// 1) 建在“不是当前表”的表上 → 自动切过去
const before = sheetNow();
const c3 = await S.runTask("chart-create", { sheet: "分析", range: "A1:C7", kind: "bubble", title: "气泡" });
await sleep(700);
const other = { sheetBefore: before, sheetAfter: sheetNow(), switched: c3.switchedToSheet, visible: c3.visibleInViewport, rendered: c3.rendered, pct: visiblePct(c3.id) };
// 2) 右侧放得下、但落在屏幕范围之外（60 列的宽表：图锚在 Z1，当前只显示到 P 列）→ 自动滚到图
const wide = Array.from({ length: 9 }, (_, r) => Array.from({ length: 24 }, (_, c) => r === 0 ? `列${c + 1}` : r * (c + 1)));
await S.runTask("write-range", { sheet: "宽表", startRow: 0, startCol: 0, values: wide });
const c4 = await S.runTask("chart-create", { sheet: "宽表", range: "A1:X9", kind: "line", title: "宽表折线" });
await sleep(700);
const off = { anchor: c4.anchor, placement: c4.placement, scrolled: c4.scrolledIntoView, visible: c4.visibleInViewport, rendered: c4.rendered, pct: visiblePct(c4.id), percent: c4.visiblePercent, sheet: sheetNow() };
// 3) 这张表只有 26 列、数据占了 24 列：右侧放不下一张图 → 放到数据下方，不用滚就能看到
await S.runTask("write-range", { sheet: "窄表", startRow: 0, startCol: 0, values: wide });
const c5 = await S.runTask("chart-create", { sheet: "窄表", range: "A1:X9", kind: "line", title: "窄表折线" });
await sleep(700);
const narrow = { anchor: c5.anchor, placement: c5.placement, scrolled: c5.scrolledIntoView, visible: c5.visibleInViewport, pct: visiblePct(c5.id), hint: String(c5.hint) };
// 4) chart-list：当前是“窄表”，另外两张都不在当前表
const l1 = await S.runTask("chart-list", {});
const v5 = l1.charts.find((c) => c.id === c5.id);
const pct5 = visiblePct(c5.id);
const others = l1.charts.filter((c) => c.id !== c5.id);
// 5) 切到“分析”：气泡图可见，另外两张不可见
await S.runTask("switch-sheet", { name: "分析" });
await sleep(700);
const l2 = await S.runTask("chart-list", {});
const onAna = l2.charts.filter((c) => c.sheet === "分析");
const rest = l2.charts.filter((c) => c.sheet !== "分析");
return {
  builtOnOtherSheet_switchesToIt: before === "数据" && other.sheetAfter === "分析" && other.switched === true,
  builtOnOtherSheet_isVisible: other.visible === true && other.rendered === true && other.pct === 100,
  resultCarriesPositionFacts: c3.anchor === "E1" && c3.activeSheet === "分析" && typeof c3.hint === "string" && c3.hint.includes("chart-list"),
  builtOffScreen_goesRight: off.anchor === "Z1" && off.placement === "right" && off.sheet === "宽表",
  builtOffScreen_scrollsToIt: off.scrolled === true,
  builtOffScreen_isFullyVisible: off.visible === true && off.rendered === true && off.pct === 100 && off.percent === 100,   // 按图框实际在屏幕里的占比算，不是只看锚点
  narrowSheet_goesBelowData: narrow.anchor === "A11" && narrow.placement === "below",     // 数据在第 9 行结束，空一行
  narrowSheet_visibleWithoutScrolling: narrow.scrolled === false && narrow.visible === true && narrow.pct === 100 && narrow.hint.includes("数据区下方"),
  listKeepsChartsKey: Array.isArray(l1.charts) && l1.charts.length === 3 && l1.activeSheet === "窄表",
  listReportsEachChart: l1.charts.every((c) => typeof c.anchor === "string" && typeof c.onActiveSheet === "boolean" && typeof c.visibleInViewport === "boolean" && typeof c.visiblePercent === "number" && typeof c.rendered === "boolean"),
  listPercentMatchesScreen: v5?.visiblePercent === pct5 && pct5 === 100,
  listMarksOnlyVisibleOne: v5?.visibleInViewport === true && others.length === 2 && others.every((c) => c.visibleInViewport === false && c.onActiveSheet === false),
  listExplainsInvisible: Array.isArray(l1.notVisible) && l1.notVisible.length === 2 && String(l1.note).includes("视口截图里看不到") && String(l1.note).includes("不要因此重建"),
  listUpdatesAfterSwitch: l2.activeSheet === "分析" && onAna.length === 1 && onAna.every((c) => c.visibleInViewport === true && c.onActiveSheet === true) && rest.length === 2 && rest.every((c) => c.visibleInViewport === false),
  _raw: { other, off, narrow, anchors: l1.charts.map((c) => `${c.title}@${c.sheet}!${c.anchor}:${c.visiblePercent}%`), anchors2: l2.charts.map((c) => `${c.title}@${c.sheet}!${c.anchor}:${c.visiblePercent}%`) },
};
"""


@probe("screenshot_by_id")
def _():
    return TRY + r"""
const cells = { 0: { 0: C("a", { t: 1 }), 1: C("b", { t: 1 }) }, 1: { 0: C(1), 1: C(2) }, 2: { 0: C(3), 1: C(4) }, 3: { 0: C(5), 1: C(6) } };
await S.loadSnapshot(mk(cells, "按图截图", { sheetName: "甲", extraSheets: [{ id: "s2", name: "乙" }] }), "按图截图.xlsx", null);
await sleep(900);
const c1 = await S.runTask("chart-create", { range: "A1:B4", kind: "bar", title: "甲的图" });
await S.runTask("switch-sheet", { name: "乙" });
await sleep(600);
const errOther = await tryIt(() => S.agentRun("screenshot", { target: "chart", id: c1.id }));     // 图在“甲”，当前是“乙”
const errNone = await tryIt(() => S.agentRun("screenshot", { target: "chart" }));                 // 乙没有任何图 → 应回退视口并说明
await S.runTask("switch-sheet", { name: "甲" });
await sleep(700);
const ok1 = await tryIt(() => S.agentRun("screenshot", { target: "chart", id: c1.id }));
const ok2 = await tryIt(() => S.agentRun("screenshot", { id: c1.id }));                           // 只给 id：默认截这张图
const errBad = await tryIt(() => S.agentRun("screenshot", { target: "chart", id: "no-such-chart" }));
return {
  idOnOtherSheet_givesGuidance: !errOther.ok && errOther.e.includes("当前页面上没有 id=") && errOther.e.includes("chart-list") && errOther.e.includes("switch-sheet"),
  noChart_fallsBackWithNote: errNone.ok && errNone.r.target === "viewport" && String(errNone.r.note).includes("以 chart-list 为准"),
  byId_returnsThatChart: ok1.ok && ok1.r.target === "chart" && typeof ok1.r.image === "string" && ok1.r.width > 200 && ok1.r.height > 200,
  idAloneDefaultsToChart: ok2.ok && ok2.r.target === "chart" && ok2.r.width === ok1.r?.width,
  unknownId_refuses: !errBad.ok && errBad.e.includes("no-such-chart"),
  _raw: { errOther: errOther.ok ? "ok" : errOther.e, note: errNone.ok ? errNone.r.note : errNone.e, size: ok1.ok ? [ok1.r.width, ok1.r.height] : ok1.e },
};
"""


@probe("write_and_read")
def _():
    return TRY + r"""
await load({}, "读写", { sheetName: "S", extraSheets: [{ id: "s2", name: "乙" }] });
const sh = api.getActiveWorkbook().getActiveSheet();
const v = (r, c) => String(sh.getRange(r, c, 1, 1).getDisplayValue?.() ?? "");
const sel = () => { const a = sh.getSelection?.()?.getActiveRange?.(); const ir = a?.getRange?.(); return ir ? `${String.fromCharCode(65 + ir.startColumn)}${ir.startRow + 1}:${String.fromCharCode(65 + ir.endColumn)}${ir.endRow + 1}` : null; };
// 写入：左上角用 A1 写法；返回实际写入的区域。每写一步立刻核对，免得被后面的写入盖住
const w1 = await S.runTask("write-range", { range: "A1", values: [["月份", "销量"], ["1月", 3]] });
const w1Cells = [v(0, 0), v(0, 1), v(1, 0), v(1, 1)];
// 读取：默认设置「允许读取整表」是关的 → 读取前把选区移过去，然后读得到
const selBefore = sel();
const r1 = await S.runTask("read-range", { range: "A1:B2" });
const selAfter = sel();
const r2 = await S.runTask("read-range", { range: "A1:B2" });
const w2 = await S.runTask("write-range", { startRow: 1, startCol: 1, values: [["x"]] });          // 0 基：第 2 行第 2 列
const w2Cell = v(1, 1);
const w3 = await S.runTask("write-range", { cell: "D4", values: [["y"]] });
const w3Cell = v(3, 3);
const w4 = await tryIt(() => S.runTask("write-range", { range: "not-a1", values: [["z"]] }));
const w5 = await S.runTask("write-range", { sheet: "乙", range: "A1", values: [["乙的数据"]] });
const r3 = await S.runTask("read-range", { sheet: "乙", range: "A1:A1" });
const r4 = await tryIt(() => S.runTask("read-range", { range: "第 3 行" }));
const r5 = await tryIt(() => S.runTask("read-range", { range: "A1:Z200" }));
// 建图：第一行是数字（不是表头）时，报错里带上第一行的实际值
await S.runTask("write-range", { range: "F1", values: [[10, 20, 30], [1, 2, 3], [4, 5, 6]] });
const c1 = await tryIt(() => S.runTask("chart-create", { range: "F1:H3", categoryCol: "月份", kind: "bar" }));
await S.runTask("write-range", { range: "F10", values: [["月份", "销量", ""], ["1月", 3, 7], ["2月", 5, 9]] });
const c2 = await tryIt(() => S.runTask("chart-create", { range: "F10:H12", valueCols: ["利润"], kind: "bar" }));
await S.runTask("write-range", { range: "F16", values: [["月份", "销量"], ["1月", 3], ["2月", 5]] });
const c3 = await S.runTask("chart-create", { range: "F16:H18", kind: "bar", title: "正常表头" });     // 表头齐全：照常建得出图
return {
  writeByA1_landsThere: w1.range === "A1:B2" && w1.sheet === "S" && JSON.stringify(w1Cells) === JSON.stringify(["月份", "销量", "1月", "3"]),
  writeByIndex_isZeroBasedAndSaysSo: w2.range === "B2:B2" && w2Cell === "x",
  writeByCellAlias: w3.range === "D4:D4" && w3Cell === "y",
  writeBadRange_refuses: !w4.ok && w4.e.includes("看不懂 range") && v(0, 0) === "月份",
  writeOtherSheet_reportsSheet: w5.sheet === "乙",
  readReturnsValues: JSON.stringify(r1.values) === JSON.stringify([["月份", "销量"], ["1月", 3]]) && r1.range === "A1:B2",
  readMovesSelectionWhenRestricted: selBefore !== "A1:B2" && r1.selectionMoved === true && r1.clamped !== true && String(r1.note).includes("把选区移到了 A1:B2") && selAfter === "A1:B2",
  readAgainNoNote: r2.note === undefined && JSON.stringify(r2.values) === JSON.stringify(r1.values),
  readOtherSheet: JSON.stringify(r3.values) === JSON.stringify([["乙的数据"]]),
  readBadRange_refuses: !r4.ok && r4.e.includes("看不懂 range"),
  readTooLarge_refuses: !r5.ok && r5.e.includes("一次最多读 5000 格"),
  chart_headerlessHint: !c1.ok && c1.e.includes("不像表头") && c1.e.includes("10 | 20 | 30") && c1.e.includes("describe_sheet"),
  chart_partlyNamedHint: !c2.ok && c2.e.includes("有 1 列没有列名"),
  chart_fullHeaderStillWorks: c3.anchor === "J16",     // 数据在 F–H，空一列，图锚在 J
  _raw: { w1, w2: w2.range, w4: w4.ok ? w4.r : w4.e, r1, selBefore, selAfter, r4: r4.ok ? r4.r : r4.e, r5: r5.ok ? r5.r : r5.e, c1: c1.ok ? c1.r : c1.e, c2: c2.ok ? c2.r : c2.e, c3: c3.anchor },
};
"""


def failed_flags(results):
    """结果里所有为假的布尔值 + 探针错误（以 _ 开头的键是原始数据，不计）。"""
    bad, total = [], 0

    def walk(x, path):
        if isinstance(x, dict):
            for k, v in x.items():
                if str(k).startswith("_"):
                    continue
                walk(v, f"{path}.{k}" if path else k)
        elif isinstance(x, list):
            for i, v in enumerate(x):
                walk(v, f"{path}[{i}]")
        elif x is True:
            nonlocal total
            total += 1
        elif x is False:
            bad.append(path)

    for name, res in results.items():
        if isinstance(res, dict) and "PROBE_ERROR" in res:
            bad.append(f"{name}: PROBE_ERROR {str(res['PROBE_ERROR'])[:160]}")
        else:
            walk(res, name)
    return bad, total


if __name__ == "__main__":
    results = run(PROBES)
    bad, total = failed_flags(results)
    print(f"\n===== {total} 项断言通过，{len(bad)} 项失败 =====")
    for b in bad:
        print("  ✗", b)
    sys.exit(1 if bad else 0)
