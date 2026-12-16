// 图表 / 汇总向导的标题行识别回归：选区上方的合并大标题不算表头
// 写法照 scripts/test-regressions.ts；跑法：pnpm exec tsx scripts/test-chart-wizards.ts
import { buildChartModel, detectTitleRow, type ChartAnchor } from "../src/charts";
import { applyChartGeometry, chartCreateSize, chartPx, chartSizePx, chartSheetBox, sameChartAnchor, splitChartUpdateKeys, CHART_UPDATE_KEYS, GEOMETRY_KEYS, STRUCTURAL_KEYS } from "../src/chartGeometry";
import JSZip from "jszip";
import { chartOption, CHART_PALETTES } from "../src/chartView";
import { chartRect, defaultChartSize, findFreeSpot, indexAt, intersects, resizeRect, snapRect, spanCount, CHART_GAP_PX, CHART_MIN_H, CHART_MIN_W, type SheetRect } from "../src/chartLayout";
import { buildChartAnchor, patchDrawingAnchors } from "../src/chartWrite";
import { readFileSync } from "node:fs";
import { xlsxToSnapshot, snapshotToXlsx } from "../src/convert";
import { setLangPref, type Lang } from "../src/i18n";
import { applyCfgToSpec, buildPivotSpec, cfgFromSpec, pivotFieldNumFlags } from "../src/features/pivotWizard";
import { validatePivotSpec } from "../src/pivot/model";
import { pivotValueFieldCapabilities } from "../src/pivot/compute";

// 本套件断言的默认文案是中文（例如没标题行时默认叫「图表」）。Node 里 navigator.language 是 en-US，
// 不显式指定的话语言会跟着环境走、断言中文就会挂。这里固定成中文：测的是中文界面的行为。
setLangPref("zh-CN");

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}

type FakeCell = { v: any; t?: number; fmt?: string; display?: string };
/** 假的 Univer 工作表，模仿真实接口：带数字格式的单元格 getValues() 返回显示文本，getCellDatas() 返回原始值。 */
function fakeSheet(rows: FakeCell[][]) {
  const at = (r: number, c: number) => rows[r]?.[c] ?? null;
  const box = (r0: number, c0: number, nRows: number, nCols: number) => {
    const pick = (r: number, c: number) => at(r0 + r, c0 + c);
    return {
      getRow: () => r0, getColumn: () => c0,
      getValues: () => Array.from({ length: nRows }, (_, r) => Array.from({ length: nCols }, (_, c) => { const x = pick(r, c); return x ? (x.display ?? x.v) : null; })),
      getDisplayValues: () => Array.from({ length: nRows }, (_, r) => Array.from({ length: nCols }, (_, c) => { const x = pick(r, c); return x ? (x.display ?? String(x.v)) : null; })),
      getCellDatas: () => Array.from({ length: nRows }, (_, r) => Array.from({ length: nCols }, (_, c) => { const x = pick(r, c); return x ? { v: x.v, t: x.t ?? 2 } : null; })),
      getCellStyle: () => ({ n: { pattern: pick(0, 0)?.fmt } }),
    };
  };
  const sheet: any = { getSheetId: () => "s1", getSheetName: () => "Sheet1", getRange: box };
  return sheet;
}
const T = (v: string): FakeCell => ({ v, t: 1 });
const D = (v: any, display: string, fmt = "#,##0"): FakeCell => ({ v, fmt, display });

function testDetectTitleRow() {
  // 单标题：第一行只有一个文字单元格，第二行两个及以上
  const r1 = detectTitleRow([["2024 年销售汇总"], ["月份", "销售额"], ["1月", 120]]);
  assert(r1.titleRow === true && r1.title === "2024 年销售汇总", "标题行判定：单标题（第一行一个文字格）算标题行");
  // 合并标题：A1:D1 合并，值只在左上角（其余格读到空）
  const r2 = detectTitleRow([["2024 年销售汇总", null, null, null], ["月份", "销售额", "利润", "备注"], ["1月", 120, 30, ""]]);
  assert(r2.titleRow === true && r2.title === "2024 年销售汇总", "标题行判定：合并标题（只有左上角有值）算标题行");
  // 多行标题不算：两行都只有一个文字格，太含糊，不跳
  const r3 = detectTitleRow([["2024 年销售汇总"], ["一季度"], ["月份", "销售额"], ["1月", 120]]);
  assert(r3.titleRow === false, "标题行判定：多行标题（前两行都只有一个格）不算");
  // 第一行就有多列数据不算
  const r4 = detectTitleRow([["月份", "销售额"], ["1月", 120]]);
  assert(r4.titleRow === false, "标题行判定：第一行有两个非空格（多列数据）不算");
  // 第二行只有一列不算
  const r5 = detectTitleRow([["2024 年销售汇总"], ["只有一列"], ["1月", 120]]);
  assert(r5.titleRow === false, "标题行判定：第二行只有一个非空格不算");
  // 标题格是数字不算（更像漏填的数据行）
  const r6 = detectTitleRow([[2024], ["1月", 120], ["2月", 130]]);
  assert(r6.titleRow === false, "标题行判定：唯一的非空格是数字不算标题行");
  // 第一行全空不算
  const r7 = detectTitleRow([[null, null], ["月份", "销售额"]]);
  assert(r7.titleRow === false, "标题行判定：第一行全空不算");
  // 不足两行不算
  const r8 = detectTitleRow([["只有一行"]]);
  assert(r8.titleRow === false, "标题行判定：只有一行不算");
}

function testBuildChartModelTitleRow() {
  // 带合并大标题的选区：标题行 + 真表头 + 数据
  const titled = fakeSheet([
    [T("2024 年销售汇总"), null, null],
    [T("月份"), T("销售额"), T("利润")],
    [T("1月"), D(120, "120"), D(30, "30")],
    [T("2月"), D(200, "200"), D(60, "60")],
    [T("3月"), D(150, "150"), D(45, "45")],
  ]);
  const opt = { kind: "bar" as const, grouping: "grouped" as const, horizontal: false, range: { row: 0, col: 0, rows: 5, cols: 3 } };
  const m = buildChartModel(titled, { ...opt });
  assert(!!m && m.range.headerRow === true && m.range.dataStartRow === 2, "带标题行建图：表头识别为第 2 行，数据从第 3 行起");
  assert(!!m && m.series.length === 2 && m.series.map((s) => s.name).join() === "销售额,利润", "带标题行建图：系列名是真正的表头（销售额、利润），不是大标题");
  assert(!!m && m.series[0].categories.join() === "1月,2月,3月", "带标题行建图：分类里没有「月份」这根多出来的柱子");
  assert(!!m && m.series[0].values.join() === "120,200,150" && m.series[1].values.join() === "30,60,45", "带标题行建图：数值不掺表头行（没有 null 开头）");
  // 没有手动给标题（undefined 和空串都算没给，向导 / AI 调用点现在传 undefined）：标题取标题行的文字
  const m2 = buildChartModel(titled, { ...opt, title: undefined });
  assert(!!m2 && m2.title === "2024 年销售汇总", "带标题行建图：没给标题时标题取标题行文字");
  const m2b = buildChartModel(titled, { ...opt, title: "" });
  assert(!!m2b && m2b.title === "2024 年销售汇总", "带标题行建图：空串标题等同没给，取标题行文字");
  // 用户手动指定了标题（包括就叫「图表」）：以用户的为准，不被标题行覆盖
  const m3 = buildChartModel(titled, { ...opt, title: "图表" });
  assert(!!m3 && m3.title === "图表", "带标题行建图：显式给标题「图表」不被标题行覆盖");
  const m4 = buildChartModel(titled, { ...opt, title: "自定义标题" });
  assert(!!m4 && m4.title === "自定义标题", "带标题行建图：手动指定的标题不被覆盖");
  // 标题 + 无表头数据（第二行就是数字）：跳过标题行，但不把数据行当表头
  const noHeader = fakeSheet([
    [T("2024 年销售汇总"), null],
    [T("1月"), D(120, "120")],
    [T("2月"), D(200, "200")],
  ]);
  const m5 = buildChartModel(noHeader, { ...opt, range: { row: 0, col: 0, rows: 3, cols: 2 } });
  assert(!!m5 && m5.range.headerRow === false && m5.range.dataStartRow === 1, "标题 + 无表头数据：跳过标题行、不再把数据行当表头");
  assert(!!m5 && m5.series[0].categories.join() === "1月,2月" && m5.series[0].values.join() === "120,200", "标题 + 无表头数据：分类和数值从数据行起");
  assert(!!m5 && m5.title === "2024 年销售汇总", "标题 + 无表头数据：标题仍取标题行文字");

  // 普通选区（第一行就是表头）：结果与改动前完全一致
  const plain = fakeSheet([
    [T("月份"), T("销售额"), T("利润")],
    [T("1月"), D(120, "120"), D(30, "30")],
    [T("2月"), D(200, "200"), D(60, "60")],
  ]);
  const p1 = buildChartModel(plain, { ...opt, range: { row: 0, col: 0, rows: 3, cols: 3 } });
  assert(!!p1 && p1.range.headerRow === true && p1.range.dataStartRow === 1 && p1.series.map((s) => s.name).join() === "销售额,利润", "普通选区回归：表头/数据起点和改动前一致");
  assert(!!p1 && p1.title === "图表", "普通选区回归：没有标题行时标题仍是默认「图表」");
  const p2 = buildChartModel(plain, { ...opt, range: { row: 0, col: 0, rows: 3, cols: 3 }, title: "自定义" });
  assert(!!p2 && p2.title === "自定义", "普通选区回归：手动标题照常生效");
  // 第一行是数字的普通数据（可能被误判成标题的形状）：行为与改动前一致，不跳行
  const numericFirst = fakeSheet([
    [D(5, "5"), null],
    [T("华东"), D(10, "10")],
    [T("华南"), D(20, "20")],
  ]);
  const p3 = buildChartModel(numericFirst, { ...opt, range: { row: 0, col: 0, rows: 3, cols: 2 } });
  assert(!!p3 && p3.range.dataStartRow === 0 && p3.range.headerRow === false, "第一行是数字的选区：不当标题行（回归，行为与改动前一致）");
  // 标题行 + 表头行、总共只有 2 行（没有数据行）：建出的是「分类=表头行、数值全空」的模型，不是 null——
  // 这是 2 行选区 body.length=1 → headerRow 恒 false 的固有行为（改动前同样画出空图，只是系列名取的是大标题）。
  // 三个调用点对 null 都有各自处理（AI 抛错 / 向导 toast / 预览置空），这种形状走的是空数值分支。
  const twoRows = fakeSheet([[T("2024 年销售汇总")], [T("月份"), T("销售额")]]);
  const m6 = buildChartModel(twoRows, { ...opt, range: { row: 0, col: 0, rows: 2, cols: 2 }, title: undefined });
  assert(!!m6 && m6.range.dataStartRow === 1 && m6.series[0].categories.join() === "月份" && m6.series.every((s) => s.values.every((v) => v === null)), "标题+表头共 2 行、无数据行：建出空数值模型（非 null），分类=「月份」、数值全空（行为如实锁定）");
}

function testComboLabelLayout() {
  const mk = (kind: "bar" | "line" | "pie" | "combo") => {
    const sheet = fakeSheet([
      [T("月份"), T("销售额"), T("利润")],
      [T("1月"), D(120, "120"), D(30, "30")],
      [T("2月"), D(200, "200"), D(60, "60")],
    ]);
    return buildChartModel(sheet, { kind, grouping: "grouped" as const, horizontal: false, range: { row: 0, col: 0, rows: 3, cols: 3 } });
  };
  const combo = chartOption(mk("combo")!, false);
  assert(combo.series.length === 2 && combo.series.every((s: any) => s.labelLayout?.hideOverlap === true), "组合图：所有系列带 labelLayout.hideOverlap（标签避让）");
  for (const kind of ["bar", "line", "pie"] as const) {
    const opt = chartOption(mk(kind)!, false);
    assert(opt.series.every((s: any) => s.labelLayout === undefined), `${kind} 图：不加 labelLayout（其他图表类型一个字都不变）`);
  }
}

/**
 * 图表在表上的位置：渲染和摆放避让共用一套计算（2026-11-26 用户实测：第二张图压在第一张上）。
 * 根因是导入的图按“从哪格到哪格”画（704 像素宽），避让却按它自带的 width（420）算。
 * 这里全部用“行高 24、列宽 88”的假表，数字能手算。
 */
function testChartLayout() {
  const sizeOf = (kind: "row" | "col") => (kind === "row" ? 24 : 88);
  const noData = () => false;
  const W = 720, H = 420;

  // 矩形：有 width 用 width；有“到哪格”按格子算；格内偏移加上
  const d = chartRect({ col: 5, row: 0 }, sizeOf);
  assert(d.left === 490 && d.top === 24 && d.width === 420 && d.height === 260, "图表位置：没给大小时的默认值 420×260");
  const imported = chartRect({ col: 4, row: 0, colOff: 0, rowOff: 0, toCol: 12, toRow: 18 }, sizeOf);
  assert(imported.left === 402 && imported.width === 704 && imported.height === 432, "图表位置：导入的两格锚定按跨 8 列 × 18 行算（704×432）");
  const withExt = chartRect({ col: 4, row: 0, toCol: 12, toRow: 18, width: 480, height: 300 }, sizeOf);
  assert(withExt.width === 704 && withExt.height === 432, "图表位置：既有“到哪格”又有 ext 时，以“到哪格”为准（渲染一直是这样）");
  const off = chartRect({ col: 5, row: 0, width: W, height: H, offX: 30, offY: 6 }, sizeOf);
  assert(off.left === 520 && off.top === 30, "图表位置：格内偏移 offX / offY");
  const tiny = chartRect({ col: 0, row: 0, width: 10, height: 10 }, sizeOf);
  assert(tiny.width === 120 && tiny.height === 80, "图表位置：最小 120×80");

  assert(indexAt("row", 324, sizeOf) === 13 && indexAt("row", 324 + CHART_GAP_PX, sizeOf) === 14, "图表位置：第 13 行上边缘在 336，第 14 行在 360");
  assert(spanCount("row", 0, H, sizeOf) === 18 && spanCount("col", 0, W, sizeOf) === 9, "图表位置：720×420 的图占 9 列 × 18 行");
  assert(intersects(d, imported) && !intersects(d, { left: 0, top: 0, width: 100, height: 100 }), "图表位置：矩形相交判断");

  // 摆放：空表原样放；压到已有图表就排到它下面并留间距
  const base = { col: 5, row: 0 };
  assert(JSON.stringify(findFreeSpot({ ...base, width: W, height: H, sizeOf, charts: [], filledRect: noData, maxBottomRow: 400 })) === JSON.stringify({ col: 5, row: 0 }), "摆放：空表放在原位");
  const first = chartRect({ col: 5, row: 0, width: W, height: H }, sizeOf);
  const second = findFreeSpot({ ...base, width: W, height: H, sizeOf, charts: [first], filledRect: noData, maxBottomRow: 400 });
  const secondRect = chartRect({ col: second.col, row: second.row, width: W, height: H }, sizeOf);
  // 图落在整行上，所以间距是“至少 24 像素，向上取整到行边界”（这里第一张底边在 444，第二张顶边在 480）
  const gap = secondRect.top - (first.top + first.height);
  assert(second.col === 5 && second.row === 19 && gap >= CHART_GAP_PX && gap < CHART_GAP_PX + 24 && !intersects(secondRect, first), "摆放：第二张排到第一张下面，留至少 24 像素间距");
  const importedRect = chartRect({ col: 4, row: 0, toCol: 12, toRow: 18 }, sizeOf);
  const beside = findFreeSpot({ ...base, width: W, height: H, sizeOf, charts: [importedRect], filledRect: noData, maxBottomRow: 400 });
  const besideRect = chartRect({ col: beside.col, row: beside.row, width: W, height: H }, sizeOf);
  assert(!intersects(besideRect, importedRect) && beside.col === 5 && beside.row === 19, "摆放：表上是导入的图时不再压上去（以前会重叠 616×168）");
  // 原位有数据：下面的空档和右边第一块空位里取近的
  const dataAt = (row: number, col: number, rows: number, cols: number) => { for (let r = row; r < row + rows; r++) for (let c = col; c < col + cols; c++) if (r >= 2 && r <= 4 && c >= 4 && c <= 5) return true; return false; };
  assert(JSON.stringify(findFreeSpot({ ...base, width: W, height: H, sizeOf, charts: [], filledRect: dataAt, maxBottomRow: 400 })) === JSON.stringify({ col: 6, row: 0 }), "摆放：原位压到 E3:F5 的数据，右边近就往右挪一列");
  const allFilled = () => true;
  const nowhere = findFreeSpot({ ...base, width: W, height: H, sizeOf, charts: [first], filledRect: allFilled, maxBottomRow: 0 });
  assert(nowhere.col > 5 && nowhere.row === 0, "摆放：下面排不开时挪到已有图表的右边");
  const placed: SheetRect[] = [first];
  const stack: number[] = [];
  for (let i = 0; i < 3; i++) {
    const spot = findFreeSpot({ ...base, width: W, height: H, sizeOf, charts: placed, filledRect: noData, maxBottomRow: 400 });
    placed.push(chartRect({ col: spot.col, row: spot.row, width: W, height: H }, sizeOf));
    stack.push(spot.row);
  }
  assert(stack[0] === 19 && stack[1] === 38 && stack[2] === 57 && placed.every((a, i) => placed.every((b, j) => i === j || !intersects(a, b))), "摆放：连着建四张，依次排在下面，互不重叠");

  // 拖动吸附：对齐到边 / 中线；紧挨着放留间距；太远不吸
  const peer = { left: 490, top: 24, width: 480, height: 300 };
  let s = snapRect({ left: 493, top: 100, width: 480, height: 300 }, [peer]);
  assert(s.left === 490 && s.top === 100 && s.guideX === 490 && s.guideY === null, "吸附：左边离 3 像素，吸到同一条左边，画竖参考线");
  s = snapRect({ left: 490 + 480 + CHART_GAP_PX - 5, top: 24, width: 480, height: 300 }, [peer]);
  assert(s.left === 994 && s.guideX === 970, "吸附：紧挨着放时留 24 像素间距，不贴边");
  s = snapRect({ left: 971, top: 24, width: 480, height: 300 }, [peer]);
  assert(s.left === 971 && s.guideX === null, "吸附：贴边放不会吸到“留间距”的位置上（离得太远）");
  s = snapRect({ left: 612, top: 24, width: 240, height: 300 }, [peer]);
  assert(s.left === 610 && s.guideX === 730, "吸附：中线对齐");
  s = snapRect({ left: 141, top: 24, width: 480, height: 300 }, [], 8, { xs: [138], ys: [] });
  assert(s.left === 138 && s.guideX === 138, "吸附：附近的网格线");
  s = snapRect({ left: 600, top: 100, width: 480, height: 300 }, [peer]);
  assert(s.left === 600 && s.guideX === null && s.guideY === null, "吸附：超出吸附距离就不动");

  // 存回 xlsx：格内偏移写进 colOff / rowOff（EMU），导入的图挪动后原 drawing 也改
  const xml = buildChartAnchor({ id: "x", title: "t", kind: "bar", style: {}, series: [], anchor: { col: 5, row: 0, width: 720, height: 420, offX: 10, offY: 5 } } as any, "rId9", 2);
  assert(xml.includes("<xdr:col>5</xdr:col><xdr:colOff>95250</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>47625</xdr:rowOff>") && xml.includes(`cx="${720 * 9525}"`), "存回文件：格内偏移 10 / 5 像素写成 95250 / 47625 EMU");
  const drawing = '<xdr:wsDr><xdr:oneCellAnchor><xdr:from><xdr:col>4</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="1" cy="1"/><xdr:graphicFrame><a:graphicData><c:chart xmlns:c="x" r:id="rId1"/></a:graphicData></xdr:graphicFrame></xdr:oneCellAnchor>' +
    '<xdr:twoCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>9</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>19</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><a:graphicData><c:chart xmlns:c="x" r:id="rId2"/></a:graphicData></xdr:graphicFrame></xdr:twoCellAnchor></xdr:wsDr>';
  const rels = '<Relationships><Relationship Id="rId1" Type="x/chart" Target="../charts/chart1.xml"/><Relationship Id="rId2" Type="x/chart" Target="../charts/chart2.xml"/></Relationships>';
  const moved = patchDrawingAnchors(drawing, rels, [
    { anchorMoved: true, rawPath: "xl/charts/chart1.xml", anchor: { col: 6, row: 3, offX: 12, offY: 7 } } as any,
    { anchorMoved: true, rawPath: "xl/charts/chart2.xml", anchor: { col: 3, row: 5, width: 700, height: 430 } } as any,
  ]);
  assert(moved.includes('<xdr:col>6</xdr:col><xdr:colOff>114300</xdr:colOff><xdr:row>3</xdr:row><xdr:rowOff>66675</xdr:rowOff>'), "存回文件：导入的图拖动对齐后，起点和格内偏移都写回原 drawing");
  // 挪动 / 缩放过的两格图：应用内改按大小记后，存盘也跟着换成单格锚定 + ext——
  // 重开时的尺寸就是保存时看到的像素大小，不再从「跨几列几行」反推（列宽行高变了也不走样）
  assert(!moved.includes("<xdr:to>") && moved.includes(`<xdr:ext cx="${700 * 9525}" cy="${430 * 9525}"/>`), "存回文件：两格锚定的图挪动 / 缩放后改按大小存（单格锚定 + ext，尺寸固定）");
}

/**
 * 新建图表的默认大小：随表格可视区域和缩放变（2026-11-27 用户反馈 720×420 在小屏上占了可视高度近八成）。
 * 期望值是设计时定死的（1440×900 窗口可视区域约 1440×636 → 605×369）；夹在屏幕 320×210~900×540、表上 240×160~1400×900。
 */
function testDefaultChartSize() {
  let r = defaultChartSize(1440, 636, 1);
  assert(r.width === 605 && r.height === 369, `默认大小：1440×636 @100% → 605×369（实际 ${r.width}×${r.height}）`);
  r = defaultChartSize(1280, 533, 1);
  assert(r.width === 538 && r.height === 309, `默认大小：1280×533 @100% → 538×309（反馈时的小屏，实际 ${r.width}×${r.height}）`);
  r = defaultChartSize(1920, 800, 1);
  assert(r.width === 806 && r.height === 464, `默认大小：1920×800 @100% → 806×464（实际 ${r.width}×${r.height}）`);
  r = defaultChartSize(960, 400, 1);
  assert(r.width === 403 && r.height === 232, `默认大小：960×400 @100% → 403×232（实际 ${r.width}×${r.height}）`);
  r = defaultChartSize(1280, 533, 2);
  assert(r.width === 269 && r.height === 160, `默认大小：1280×533 @200% → 269×160（表上像素下限 160 生效，实际 ${r.width}×${r.height}）`);
  r = defaultChartSize(1920, 800, 0.5);
  assert(r.width === 1400 && r.height === 900, `默认大小：1920×800 @50% → 1400×900（表上像素上限生效，实际 ${r.width}×${r.height}）`);
  r = defaultChartSize(0, 0, 1);
  assert(r.width === 640 && r.height === 380, `默认大小：宽高 0 → 兜底 640×380（实际 ${r.width}×${r.height}）`);
  r = defaultChartSize(Number.NaN, Number.NaN, Number.NaN);
  assert(r.width === 640 && r.height === 380, `默认大小：NaN → 兜底 640×380（实际 ${r.width}×${r.height}）`);
  // 屏幕尺寸的夹取：可视区域特别小 / 特别大时不到 42% / 58% 算出来的极端值
  r = defaultChartSize(600, 300, 1);
  assert(r.width === 320 && r.height === 210, `默认大小：可视区域很小（600×300）→ 屏幕下限 320×210（实际 ${r.width}×${r.height}）`);
  r = defaultChartSize(3000, 1500, 1);
  assert(r.width === 900 && r.height === 540, `默认大小：可视区域很大（3000×1500）→ 屏幕上限 900×540（实际 ${r.width}×${r.height}）`);
}

/**
 * 暖色系：最常用的前几个系列要分得开、看得见（真实模型核对截图时指出两条线颜色偏近）。
 * 原来是 珊瑚红 / 浅沙橙 / 芥末黄：前两色色差只有 25（ΔE76），芥末黄当折线画在白底上几乎看不见（对比度 1.67）。
 */
function testWarmPalette() {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const rgb = (h: string) => [1, 3, 5].map((i) => lin(parseInt(h.slice(i, i + 2), 16) / 255));
  const lum = (h: string) => { const [r, g, b] = rgb(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (a: string, bg: string) => { const [hi, lo] = [lum(a), lum(bg)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const lab = (h: string) => {
    const [r, g, b] = rgb(h);
    const X = r * 0.4124564 + g * 0.3575761 + b * 0.1804375, Y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b, Z = 0.0193339 * r + 0.119192 * g + 0.9503041 * b;
    const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const fx = f(X / 0.95047), fy = f(Y), fz = f(Z / 1.08883);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
  };
  const d76 = (a: string, b: string) => { const p = lab(a), q = lab(b); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
  const warm = CHART_PALETTES.warm;
  assert(warm.length === 8 && warm[0] === "#E76F51" && new Set(warm).size === 8, "暖色系：还是 8 种不重复的颜色，第 1 色不变（珊瑚红）");
  assert(d76(warm[0], warm[1]) >= 35 && d76(warm[1], warm[2]) >= 35, `暖色系：前 3 色两两相邻都分得开（色差 ${d76(warm[0], warm[1]).toFixed(0)}、${d76(warm[1], warm[2]).toFixed(0)}，原来前两色只有 25）`);
  assert(warm.slice(0, 3).every((c) => contrast(c, "#ffffff") >= 2.5), `暖色系：前 3 色当折线画在白底上都看得见（对比度 ${warm.slice(0, 3).map((c) => contrast(c, "#ffffff").toFixed(2)).join(" / ")}，原来第 3 色只有 1.67）`);
  assert(warm.slice(0, 3).every((c) => contrast(c, "#1f2329") >= 2.5), "暖色系：前 3 色在深色主题上也看得见");
}

/** 聚合方式：不指定时保持原来的规则（数值列求和、文本列按非空计数）；指定 avg / min / max 时按它算 */
function testAggregateFuncs() {
  const rows = [[T("部门"), T("人数"), T("备注")], [T("甲"), D(10, "10"), T("x")], [T("乙"), D(20, "20"), null], [T("甲"), D(30, "30"), T("y")], [T("乙"), D(40, "40"), T("z")]];
  const build = (aggregateFunc?: "sum" | "count" | "avg" | "min" | "max") => buildChartModel(fakeSheet(rows as any), {
    // 文本列不会被自动选成数值系列，这里明确指定（它的“聚合”是按非空计数）
    kind: "bar", grouping: "clustered", horizontal: false, range: { row: 0, col: 0, rows: 5, cols: 3 }, valueCols: [1, 2], aggregate: true, aggregateFunc,
  })!;
  const vals = (m: any) => m.series.map((x: any) => x.values.join(","));
  assert(JSON.stringify(build().series[0].categories) === JSON.stringify(["甲", "乙"]), "聚合：分类按第一次出现的顺序合并");
  assert(vals(build()).join("|") === "40,60|2,1", "聚合：不指定方式时数值列求和、文本列按非空计数（界面原来的规则）");
  assert(vals(build("sum")).join("|") === "40,60|2,1", "聚合：sum 和不指定一样");
  assert(vals(build("avg"))[0] === "20,30" && vals(build("avg"))[1] === "2,1", "聚合：avg 求平均，文本列仍按计数");
  assert(vals(build("min"))[0] === "10,20" && vals(build("max"))[0] === "30,40", "聚合：min / max");
}

/** 拖动对齐后的位置：保存成 xlsx 再打开还在（应用内新建的图、导入的图各一张） */
async function testChartAnchorRoundTrip() {
  const b = readFileSync(new URL("fixtures/charts.xlsx", import.meta.url));
  const snap: any = await xlsxToSnapshot(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
  const imported = snap.__charts[0];
  const importedTitle = imported.title;
  const wasTwoCell = imported.anchor.toCol != null;
  // 导入的图挪动后：改按“大小 + 格内偏移”记（和 ChartOverlay 放下时写的一样）
  imported.anchor = { col: 6, row: 3, width: 700, height: 430, offX: 12, offY: 7 };
  imported.anchorMoved = true;
  snap.__charts.push({
    id: "created-off", sheetId: snap.__charts[0].sheetId, sheetName: snap.__charts[0].sheetName, title: "带偏移的新建图",
    kind: "bar", horizontal: false, grouping: "clustered",
    series: [{ name: "收入", categories: ["1月", "2月"], values: [100, 120], type: "bar" }],
    anchor: { col: 2, row: 40, width: 480, height: 300, offX: 5, offY: 9 }, source: "created",
    range: { startRow: 0, startCol: 0, endRow: 2, endCol: 1, headerRow: true, headerCol: true, dataStartRow: 1, dataStartCol: 1, categoriesCol: 0, valueCols: [1] },
  });
  const back: any = await xlsxToSnapshot(await snapshotToXlsx(snap));
  const a1 = back.__charts?.find((c: any) => c.title === importedTitle)?.anchor ?? {};
  const a2 = back.__charts?.find((c: any) => c.title === "带偏移的新建图")?.anchor ?? {};
  assert(a1.col === 6 && a1.row === 3 && a1.offX === 12 && a1.offY === 7, `存回再打开：导入的图（原锚定方式${wasTwoCell ? "两格" : "单格"}）挪动后的位置和格内偏移都在（${JSON.stringify(a1)}）`);
  assert(a1.width === 700 && a1.height === 430, `存回再打开：挪动 / 缩放后的大小 700×430 保留（实际 ${a1.width}×${a1.height}）`);
  assert(a1.toCol == null && a1.toRow == null, "存回再打开：改按大小记的图不再有「到哪格」（尺寸不会随格子弹回）");
  assert(a2.col === 2 && a2.row === 40 && a2.offX === 5 && a2.offY === 9, `存回再打开：新建图的格内偏移还在（${JSON.stringify(a2)}）`);
}

/** 拖手柄缩放的纯逻辑：被拖的边 / 角跟随指针，对边固定；最小尺寸夹住不翻转 */
function testResizeRect() {
  const base: SheetRect = { left: 100, top: 80, width: 480, height: 300 };
  const se = resizeRect(base, "se", 70, 40);
  assert(se.left === 100 && se.top === 80 && se.width === 550 && se.height === 340, `缩放：拖 se 角左上固定，宽高跟随指针（实际 ${JSON.stringify(se)}）`);
  const nw = resizeRect(base, "nw", -50, -30);
  assert(nw.left === 50 && nw.top === 50 && nw.width === 530 && nw.height === 330, `缩放：拖 nw 角右下固定，左上跟随指针（实际 ${JSON.stringify(nw)}）`);
  const w = resizeRect(base, "w", 100, 0);
  assert(w.left === 200 && w.top === 80 && w.width === 380 && w.height === 300, `缩放：拖 w 边左边缘跟随、右边固定（实际 ${JSON.stringify(w)}）`);
  const n = resizeRect(base, "n", 0, -20);
  assert(n.left === 100 && n.top === 60 && n.height === 320, `缩放：拖 n 边上边缘跟随、下边固定（实际 ${JSON.stringify(n)}）`);
  const e = resizeRect(base, "e", -60, 0);
  assert(e.left === 100 && e.width === 420, `缩放：拖 e 边往回缩，左边缘不动（实际 ${JSON.stringify(e)}）`);
  const flipW = resizeRect(base, "w", 10000, 0);
  assert(flipW.width === CHART_MIN_W && flipW.left === base.left + base.width - CHART_MIN_W && flipW.left + flipW.width === base.left + base.width, `缩放：拖 w 边越过右边，夹在最小宽 ${CHART_MIN_W}、不翻转（实际 ${JSON.stringify(flipW)}）`);
  const flipSe = resizeRect(base, "se", -10000, -10000);
  assert(flipSe.width === CHART_MIN_W && flipSe.height === CHART_MIN_H && flipSe.left === 100 && flipSe.top === 80, `缩放：往回缩过头，夹在最小 ${CHART_MIN_W}×${CHART_MIN_H}、不翻转（实际 ${JSON.stringify(flipSe)}）`);
  const flipN = resizeRect(base, "n", 0, 10000);
  assert(flipN.height === CHART_MIN_H && flipN.top === base.top + base.height - CHART_MIN_H, `缩放：拖 n 边越过下边，夹在最小高、不翻转（实际 ${JSON.stringify(flipN)}）`);
}

/** 缩放后的导入图存回 xlsx：两格锚定换成单格 + ext（大小固定），单格直接改 ext，宽高不丢 */
function testPatchResizedAnchor() {
  const drawing =
    `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>2</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>1</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
    `<xdr:to><xdr:col>8</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>12</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>` +
    `<xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="Chart 2"/></xdr:nvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>` +
    `<xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>20</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
    `<xdr:ext cx="4572000" cy="2857500"/>` +
    `<xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="3" name="Chart 3"/></xdr:nvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId2"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:oneCellAnchor>` +
    `</xdr:wsDr>`;
  const rels =
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart2.xml"/>` +
    `</Relationships>`;
  // 缩放后的模型和 ChartOverlay 放下时写的一样：width / height 记大小，toCol / toRow 已删
  const models: any[] = [
    { rawPath: "xl/charts/chart1.xml", anchorMoved: true, anchor: { col: 2, row: 1, offX: 0, offY: 0, width: 320, height: 200 } },
    { rawPath: "xl/charts/chart2.xml", anchorMoved: true, anchor: { col: 0, row: 20, offX: 4, offY: 6, width: 500, height: 360 } },
  ];
  const out = patchDrawingAnchors(drawing, rels, models);
  const two = out.match(/<xdr:oneCellAnchor[^>]*>[\s\S]*?<\/xdr:oneCellAnchor>/g) ?? [];
  assert((out.match(/twoCellAnchor/g) ?? []).length === 0, `缩存放盘：两格锚定已换成单格锚定（实际还有 ${(out.match(/twoCellAnchor/g) ?? []).length} 处）`);
  assert(two.length === 2, `缩存放盘：两个锚点都是单格（实际 ${two.length} 个 oneCellAnchor）`);
  const first = two[0] ?? "";
  assert(!first.includes("editAs") && !first.includes("<xdr:to>"), "缩存放盘：换锚点后 editAs / to 元素已清掉");
  assert(first.includes(`<xdr:ext cx="${320 * 9525}" cy="${200 * 9525}"/>`), `缩存放盘：两格锚定的图写入了新尺寸 320×200（EMU，实际 ${first.match(/<xdr:ext[^>]*>/)?.[0] ?? "无 ext"}）`);
  assert(first.indexOf("<xdr:ext") > first.indexOf("</xdr:from>") && first.indexOf("<xdr:ext") < first.indexOf("<xdr:graphicFrame"), "缩存放盘：ext 紧跟 from 之后（CT_OneCellAnchor 的元素顺序）");
  const second = two[1] ?? "";
  assert(second.includes(`<xdr:ext cx="${500 * 9525}" cy="${360 * 9525}"/>`), `缩存放盘：原本单格的图 ext 改成 500×360（实际 ${second.match(/<xdr:ext[^>]*>/)?.[0] ?? "无 ext"}）`);
  assert(second.includes("<xdr:colOff>38100</xdr:colOff>") && second.includes("<xdr:rowOff>57150</xdr:rowOff>"), "缩存放盘：格内偏移同时写回（4px / 6px → EMU）");
}

/**
 * AI 改图的位置 / 大小（2026-12 QA 13）：anchor / width / height 以前被回执列成“已改”，其实从没生效。
 * 纯逻辑在 src/chartGeometry.ts——chartWizard.ts 顶层 import 了 univer（带进引擎的 CSS 和浏览器依赖），进不了 Node，
 * 所以 aiUpdateChartWith 只把参数交给这里的纯函数；接线本身由 scripts/test-regress-assistant.ts 的源码断言和 dev 页面核对把关。
 * 假表：行高 24、列宽 88，26 列 × 1000 行，数字能手算（跨 8 列 × 18 行 = 704×432）。
 */
function testChartGeometry() {
  const J = JSON.stringify;
  const box = { sizeOf: (k: "row" | "col") => (k === "row" ? 24 : 88), maxCol: 26, maxRow: 1000 };
  const throws = (fn: () => any, has: string, msg: string) => {
    try { fn(); assert(false, `${msg}（没有报错）`); }
    catch (e: any) { assert(String(e?.message ?? e).includes(has), `${msg}（实际：${String(e?.message ?? e).slice(0, 70)}）`); }
  };
  // 夹具：应用内建的图（chart-create 的典型结果）、带格内偏移的、导入的两格锚定图（从 E1 到 M19）、导入的单格图
  const created: ChartAnchor = { col: 5, row: 0, width: 605, height: 369, offX: 0, offY: 0, placement: "right" };
  const createdOff: ChartAnchor = { col: 5, row: 0, width: 605, height: 369, offX: 30, offY: 6 };
  const importedTwo: ChartAnchor = { col: 4, row: 0, colOff: 0, rowOff: 0, toCol: 12, toRow: 18, offX: 0, offY: 0 };
  const importedTwoOff: ChartAnchor = { col: 4, row: 0, colOff: 190500, rowOff: 0, toCol: 12, toRow: 18, offX: 20, offY: 0 };
  const importedOne: ChartAnchor = { col: 4, row: 0, colOff: 95250, rowOff: 0, width: 480, height: 300, offX: 10, offY: 0 };
  let r = applyChartGeometry(created, { anchor: "A16", width: 900, height: 500 }, box);
  assert(r.anchor.col === 0 && r.anchor.row === 15 && r.anchor.width === 900 && r.anchor.height === 500 && r.anchor.offX === 0 && r.anchor.offY === 0, `位置：移到 A16、900×500（实际 ${J(r.anchor)}）`);
  assert(J(r.applied) === J(["anchor", "width", "height"]) && r.changed === true && r.notes.length === 0, "位置：applied=[anchor,width,height]，算改动，没有说明");
  assert(created.col === 5 && created.width === 605, "位置：不改动传进来的旧锚点");
  r = applyChartGeometry(createdOff, { anchor: "B3" });
  assert(r.anchor.col === 1 && r.anchor.row === 2 && r.anchor.offX === 0 && r.anchor.offY === 0 && r.anchor.width === 605 && r.anchor.height === 369, "位置：只给 anchor：换格子、格内偏移清 0、宽高不动");
  assert(J(r.applied) === J(["anchor"]), "位置：只给 anchor 时 applied=[anchor]");
  r = applyChartGeometry(created, { width: 100, height: 50 });
  assert(r.anchor.width === CHART_MIN_W && r.anchor.height === CHART_MIN_H && r.anchor.col === 5 && r.anchor.row === 0, "位置：100×50 夹到 240×160，格子不动");
  assert(J(r.notes) === J(["width 小于最小宽度，已按 240 像素放。", "height 小于最小高度，已按 160 像素放。"]), "位置：被夹了要给模型一句说明");
  r = applyChartGeometry(created, { width: 900 });
  assert(r.anchor.width === 900 && r.anchor.height === 369, "位置：只给 width，height 沿用");
  r = applyChartGeometry(created, { width: "900px", height: "500" });
  assert(r.anchor.width === 900 && r.anchor.height === 500, "位置：数字串（可带 px）也认");
  r = applyChartGeometry(created, { anchor: "a16" });
  assert(r.anchor.col === 0 && r.anchor.row === 15, "位置：小写 a16 也认");

  // 导入的「从哪格到哪格」的图：位置或大小一改，就改按大小记（和手动拖动一样），不然大小会随起点格变
  r = applyChartGeometry(importedTwo, { anchor: "A16" }, box);
  assert(r.anchor.col === 0 && r.anchor.row === 15 && r.anchor.offX === 0 && r.anchor.width === 704 && r.anchor.height === 432 && r.anchor.toCol === undefined && r.anchor.toRow === undefined, `位置：两格锚定的图只挪：改按大小记 704×432（实际 ${J(r.anchor)}）`);
  r = applyChartGeometry(importedTwo, { width: 900, height: 500 });
  assert(r.anchor.width === 900 && r.anchor.height === 500 && r.anchor.toCol === undefined && r.anchor.col === 4, "位置：两格图宽高都给了：不用量当前大小，格子不动");
  throws(() => applyChartGeometry(importedTwo, { width: 900 }), "量不到", "位置：两格图只给宽、又量不到行列大小：报错");
  r = applyChartGeometry(importedTwo, { width: 900 }, box);
  assert(r.anchor.width === 900 && r.anchor.height === 432 && r.anchor.toCol === undefined, "位置：两格图只给宽：高取量出来的 432");
  r = applyChartGeometry(importedOne, { width: 900, height: 500 }, box);
  assert(r.anchor.col === 4 && r.anchor.row === 0 && r.anchor.offX === 10 && r.anchor.offY === 0 && r.anchor.width === 900 && r.anchor.height === 500, "位置：单格的导入图只改大小：位置和格内偏移不动");

  // anchorRow / anchorCol：anchor 的 0 基写法（建图回执里就这么返回，真实模型会照着回传）
  r = applyChartGeometry(created, { anchorRow: 15, anchorCol: 0 });
  assert(r.anchor.col === 0 && r.anchor.row === 15 && J(r.applied) === J(["anchorRow", "anchorCol"]), "位置：anchorRow / anchorCol（0 基）等同 anchor");
  r = applyChartGeometry(created, { anchor: "A16", anchorRow: 15, anchorCol: 0 });
  assert(r.anchor.col === 0 && r.anchor.row === 15 && J(r.applied) === J(["anchor", "anchorRow", "anchorCol"]), "位置：两种写法一致时都算生效");
  throws(() => applyChartGeometry(created, { anchor: "A16", anchorRow: 3, anchorCol: 0 }), "对不上", "位置：两种写法对不上：报错");
  throws(() => applyChartGeometry(created, { anchorRow: 15 }), "要一起给", "位置：只给 anchorRow：报错");
  throws(() => applyChartGeometry(created, { anchorRow: -1, anchorCol: 0 }), "非负整数", "位置：anchorRow=-1：报错");
  throws(() => applyChartGeometry(created, { anchorRow: 1.5, anchorCol: 0 }), "非负整数", "位置：anchorRow=1.5：报错");

  // 不合法的值：都报错，不悄悄按别的值放
  throws(() => applyChartGeometry(created, { anchor: 16 }), "无法识别", "位置：anchor 是数字：报错");
  throws(() => applyChartGeometry(created, { anchor: "A16:H30" }), "是一个区域", "位置：anchor 是区域：报错");
  throws(() => applyChartGeometry(created, { anchor: "Sheet2!A16" }), "不能带工作表名", "位置：anchor 带工作表名：报错");
  throws(() => applyChartGeometry(created, { anchor: "A0" }), "无法识别", "位置：anchor=A0：报错");
  for (const bad of ["abc", 0, -5, NaN, Infinity, true]) throws(() => applyChartGeometry(created, { width: bad as any }), "要是正数", `位置：width=${String(bad)}：报错`);
  throws(() => applyChartGeometry(created, { anchor: "AA16" }, box), "超出了这张表的范围", "位置：超出这张表的列数（新表默认只有 A–Z 26 列）：报错");
  r = applyChartGeometry(created, { anchor: "Z1000" }, box);
  assert(r.anchor.col === 25 && r.anchor.row === 999, "位置：表内最后一格 Z1000 可以");
  r = applyChartGeometry(created, { anchor: "AA16" });
  assert(r.anchor.col === 26, "位置：没给表的行列数时不查越界（由调用方决定要不要查）");
  const frozen = J(importedTwo);
  try { applyChartGeometry(importedTwo, { anchor: "A16", width: -1 }, box); } catch { /* 预期报错 */ }
  assert(J(importedTwo) === frozen, "位置：参数不合法时不改动旧锚点");

  // 空操作：要的和现在完全一样，就不算改动（不置 anchorMoved，两格锚定的图也不会被改成按大小记）
  r = applyChartGeometry({ ...created, col: 0, row: 15, width: 900, height: 500 }, { anchor: "A16", width: 900, height: 500 });
  assert(r.changed === false && r.anchor.col === 0, "位置：建的图要的和现在一样：不算改动");
  r = applyChartGeometry(importedTwo, { anchor: "E1" }, box);
  assert(r.changed === false && r.anchor === importedTwo && r.anchor.toCol === 12, "位置：两格图放回原格（本来就没有格内偏移）：什么都不变");
  r = applyChartGeometry(importedTwoOff, { anchor: "E1" }, box);
  assert(r.changed === true && r.anchor.offX === 0 && r.anchor.toCol === undefined && r.anchor.width === 704, "位置：两格图原来有格内偏移，放回格子左上角：算改动");
  r = applyChartGeometry(importedTwo, { width: 704, height: 432 }, box);
  assert(r.changed === true && r.anchor.toCol === undefined, "位置：两格图明确给了大小（哪怕等于现在的大小）：转按大小记");
  r = applyChartGeometry({ ...createdOff, col: 1, row: 2 }, { anchor: "B3" });
  assert(r.changed === true && r.anchor.offX === 0 && r.anchor.offY === 0, "位置：原来有格内偏移，放回格子左上角：算改动");
  r = applyChartGeometry(created, {});
  assert(r.changed === false && r.applied.length === 0 && r.anchor === created, "位置：什么都没给：原样返回");
  r = applyChartGeometry(created, { anchor: "", width: null, height: undefined });
  assert(r.changed === false && r.applied.length === 0, "位置：空串 / null / undefined 算没给（和收集 given 的口径一致）");
  assert(sameChartAnchor(created, { ...created }) && !sameChartAnchor(created, createdOff) && !sameChartAnchor(importedTwo, { col: 4, row: 0, width: 704, height: 432 }), "位置：sameChartAnchor 比格子、偏移、宽高、「到哪格」");

  // 回执只列生效的参数
  let s = splitChartUpdateKeys(["range", "width", "height", "foo"], true);
  assert(J(s) === J({ applied: ["range", "width", "height"], ignored: ["foo"] }), "参数清单：结构分支 + 几何，不认识的 foo 分出去");
  s = splitChartUpdateKeys(["sheet", "title", "bar"], false);
  assert(J(s) === J({ applied: ["title"], ignored: ["sheet", "bar"] }), "参数清单：不重画时 sheet 用不上");
  s = splitChartUpdateKeys(["sheet", "range", "aggregateFunc"], true);
  assert(J(s) === J({ applied: ["sheet", "range", "aggregateFunc"], ignored: [] }), "参数清单：重画时 sheet / aggregateFunc 生效");
  s = splitChartUpdateKeys(["foo", "left"], false);
  assert(s.applied.length === 0 && J(s.ignored) === J(["foo", "left"]), "参数清单：全不认识");
  assert(J(CHART_UPDATE_KEYS) === J(["kind", "range", "categoryCol", "valueCols", "stack", "horizontal", "smooth", "dashed", "area", "secondaryAxis", "aggregate", "grouping", "sheet", "aggregateFunc", "title", "palette", "legend", "dataLabels", "subtitle", "xAxisTitle", "yAxisTitle", "yAxis2Title", "axisTitles", "axisUnit", "axisDecimals", "legendBorder", "seriesNames", "anchor", "anchorRow", "anchorCol", "width", "height"]), "参数清单：chart-update 认识的 33 个参数（多一个少一个都要在这里和任务目录两边一起改）");
  assert(GEOMETRY_KEYS.length === 5 && STRUCTURAL_KEYS.length === 12, "参数清单：几何 5 个、结构 12 个");

  // 像素解析、建图尺寸
  assert(chartPx(undefined, "width") === undefined && chartPx(null, "width") === undefined && chartPx("", "width") === undefined, "像素：没给 → undefined");
  assert(chartPx(900.4, "width") === 900 && chartPx("900.6", "width") === 901, "像素：四舍五入成整数");
  let c = chartCreateSize({ width: 900, height: 340 }, { width: 605, height: 369 });
  assert(c.width === 900 && c.height === 340, "建图尺寸：给了就用给的");
  c = chartCreateSize({ width: 900 }, { width: 605, height: 369 });
  assert(c.width === 900 && c.height === 369, "建图尺寸：只给 width，height 用默认");
  c = chartCreateSize({}, { width: 605, height: 369 });
  assert(c.width === 605 && c.height === 369, "建图尺寸：都不给就是默认大小（以前的行为）");
  c = chartCreateSize({ width: 100, height: 50 }, { width: 605, height: 369 });
  assert(c.width === 240 && c.height === 160, "建图尺寸：夹到 240×160");
  throws(() => chartCreateSize({ width: -1 }, { width: 605, height: 369 }), "要是正数", "建图尺寸：负数报错");

  // 图现在的表上大小；从工作簿门面量出图所在的表
  assert(J(chartSizePx(created)) === J({ width: 605, height: 369 }) && J(chartSizePx(undefined)) === J({ width: null, height: null }), "大小回显：按大小记的图直接读；没有锚点为 null");
  assert(J(chartSizePx(importedTwo)) === J({ width: null, height: null }) && J(chartSizePx(importedTwo, box)) === J({ width: 704, height: 432 }), "大小回显：两格图量不到为 null，有表就按格子量出 704×432");
  const fakeWb: any = {
    getSheetBySheetId: (id: string) => (id === "s1" ? { getRowHeight: () => 24, getColumnWidth: (i: number) => (i < 2 ? 120 : 88), getMaxColumns: () => 26, getMaxRows: () => 1000 } : null),
    getSheetByName: (name: string) => (name === "旧名" ? { getRowHeight: () => 24, getColumnWidth: () => 88, getMaxColumns: () => 12, getMaxRows: () => 200 } : null),
  };
  const bx = chartSheetBox(fakeWb, { sheetId: "s1" });
  assert(!!bx && bx.maxCol === 26 && bx.maxRow === 1000 && bx.sizeOf("row", 3) === 24 && bx.sizeOf("col", 0) === 120 && bx.sizeOf("col", 5) === 88, "量表：按 sheetId 找到表，量出行高列宽和行列数");
  const byName = chartSheetBox(fakeWb, { sheetName: "旧名" });
  assert(!!byName && byName.maxCol === 12 && byName.maxRow === 200, "量表：老记录没有 sheetId 时按表名找");
  assert(chartSheetBox(fakeWb, { sheetId: "nope" }) === undefined && chartSheetBox(null, { sheetId: "s1" }) === undefined, "量表：找不到表、没有工作簿 → undefined");
  assert(chartSheetBox({ getSheetBySheetId: () => { throw new Error("boom"); } }, { sheetId: "s1" }) === undefined, "量表：引擎抛错 → undefined");
}
/** 改过位置 / 大小的图存回 xlsx：drawing 里的 ext 就是新的像素大小 × 9525（EMU）；没动的图原样；重新打开读得回来 */
async function testChartGeometryRoundTrip() {
  const bytes = readFileSync(new URL("fixtures/charts.xlsx", import.meta.url));
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const anchorsOf = async (b: ArrayBuffer) => {
    const xml = (await (await JSZip.loadAsync(b)).file("xl/drawings/drawing1.xml")?.async("string")) ?? "";
    // drawing XML 有两种写法：Excel 存的多用默认命名空间（<oneCellAnchor>、<ext …>），应用自己建的是带 xdr: 前缀的。前缀可有可无
    return [...xml.matchAll(/<(?:\w+:)?(oneCellAnchor|twoCellAnchor)>[\s\S]*?<\/(?:\w+:)?\1>/g)].map((m) => ({
      col: m[0].match(/<(?:\w+:)?col>(\d+)<\/(?:\w+:)?col>/)?.[1], row: m[0].match(/<(?:\w+:)?row>(\d+)<\/(?:\w+:)?row>/)?.[1],
      ext: m[0].match(/<(?:\w+:)?ext cx="(\d+)" cy="(\d+)"/)?.slice(1).join("x") ?? null,
    }));
  };
  const snap: any = await xlsxToSnapshot(buf);
  const imported = snap.__charts[0];
  const before = await anchorsOf(buf);
  // 导入的图：AI 挪到 A16、放大到 900×500。和修复后的 aiUpdateChartWith 写模型的方式一样——换锚点、置 anchorMoved，不碰 edited
  imported.anchor = applyChartGeometry(imported.anchor, { anchor: "A16", width: 900, height: 500 }, { sizeOf: () => 24, maxCol: 26, maxRow: 1000 }).anchor;
  imported.anchorMoved = true;
  // 应用内建的图：锚在 A16、900×500
  snap.__charts.push({
    id: "created-a16", sheetId: imported.sheetId, sheetName: imported.sheetName, title: "建图后挪到 A16", kind: "bar", horizontal: false, grouping: "clustered",
    series: [{ name: "收入", categories: ["1月", "2月"], values: [100, 120], type: "bar" }],
    anchor: { col: 0, row: 15, width: 900, height: 500 }, source: "created",
    range: { startRow: 0, startCol: 0, endRow: 2, endCol: 1, headerRow: true, headerCol: true, dataStartRow: 1, dataStartCol: 1, categoriesCol: 0, valueCols: [1] },
  });
  const out = await snapshotToXlsx(snap);
  const after = await anchorsOf(out);
  const want = `${900 * 9525}x${500 * 9525}`;     // 1 像素 = 9525 EMU
  const atA16 = after.filter((a) => a.col === "0" && a.row === "15");
  assert(atA16.length === 2 && atA16.every((a) => a.ext === want), `存回文件：在 A16、900×500 的两张图（一张导入后挪的、一张新建的）ext 都是 ${want} EMU（实际 ${JSON.stringify(atA16)}）`);
  assert(after.length === before.length + 1 && JSON.stringify(after.slice(1, before.length)) === JSON.stringify(before.slice(1)), `存回文件：没动的导入图锚点原样，新建的那张追加在最后（改前 ${JSON.stringify(before)}，改后 ${JSON.stringify(after)}）`);
  const back: any = await xlsxToSnapshot(out);
  const a1 = back.__charts?.find((c: any) => c.title === imported.title)?.anchor ?? {};
  const a2 = back.__charts?.find((c: any) => c.title === "建图后挪到 A16")?.anchor ?? {};
  assert(a1.col === 0 && a1.row === 15 && a1.width === 900 && a1.height === 500, `存回再打开：导入后挪的图在 A16、900×500（实际 ${JSON.stringify(a1)}）`);
  assert(a2.col === 0 && a2.row === 15 && a2.width === 900 && a2.height === 500, `存回再打开：新建的图在 A16、900×500（实际 ${JSON.stringify(a2)}）`);
}

/* ===== 透视表创建向导（PB-4）：纯函数部分与汇总向导共用这套标题行判定思路，一起在这里回归 ===== */
function testPivotWizardSpec() {
  const fields = ["区域", "产品", "季度", "销售额", "订单号", "促销"];
  const grid: any[][] = [
    fields,
    ["东区", "甲", "Q1", 100, "20260101", "是"],
    ["东区", "乙", "Q2", 200, "20260102", "否"],
    ["西区", "甲", "Q1", "1,200", "202601", "是"],
    ["西区", "乙", "Q2", "", "202602", "否"],
    ["东区", "甲", "Q2", 50, "20260103", "否"],
  ];
  // 数值列启发式（与 onOpenSummaryWith 的 typeFlags 同口径）：销售额是数值列；订单号（纯整数编号 / YYYYMM）是文本列
  const flags = pivotFieldNumFlags(grid);
  assert(flags[3] === true, "透视数值启发式：销售额（含千分位串）算数值列");
  assert(flags[4] === false, "透视数值启发式：订单号（纯整数 / YYYYMM）不算数值列");
  assert(flags[0] === false && flags[1] === false && flags[2] === false && flags[5] === false, "透视数值启发式：区域 / 产品 / 季度 / 促销是文本列");

  const cfg = { filters: [5], rows: [0, 1], cols: [2], values: [{ id: "v1", field: 3, agg: "sum" as const }, { id: "v2", field: 4, agg: "count" as const }] };
  const spec = buildPivotSpec(cfg, fields, { sheet: "订单明细", ref: "A1:F6" }, "PivotTable1");
  assert(spec.rows.join("|") === "区域|产品" && spec.cols[0] === "季度" && spec.filters[0] === "促销", "buildPivotSpec：下标按 pivotFieldsState 映射成字段名");
  assert(spec.values.map((v) => `${v.field}:${v.agg}:${v.caption}`).join(" / ") === "销售额:sum:求和项:销售额 / 订单号:count:计数项:订单号", `buildPivotSpec：值字段 caption 用 defaultValueCaption（实际 ${spec.values.map((v) => v.caption).join(" / ")}）`);
  assert(spec.layout === "compact" && spec.rowSubtotals === true && spec.rowGrandTotals === true && spec.colGrandTotals === true, "buildPivotSpec：布局固定紧凑、总计/小计默认全开");
  assert(spec.source.sheet === "订单明细" && spec.source.ref === "A1:F6", "buildPivotSpec：源表与区域原样带入（host 由 createPivotTable 替换）");
  // 组装出来的 spec 必须过模型校验（区域 6 列 × 7 行与网格一致；createPivotTable 会替换 host）
  const inWorkbook: any = { ...spec, host: { sheet: "数据透视表", cell: "A1" } };
  let validated = true;
  try { validatePivotSpec(inWorkbook, grid); } catch { validated = false; }
  assert(validated, "buildPivotSpec：组装的 spec 过 validatePivotSpec（含行列数与源区域一致）");
  // 同一字段进两个区：模型校验要拦（UI 由芯片互斥保证，这里防纯函数退化）
  let dupRejected = false;
  try { validatePivotSpec({ ...inWorkbook, filters: [2] }, grid); } catch { dupRejected = true; }
  assert(dupRejected, "模型校验：同一字段同时进筛选区和列区被拦");

  // 能力校验（UI 侧拦截与引擎一致）：非数值列只能计数
  const caps = pivotValueFieldCapabilities(inWorkbook, grid);
  const sumCap = caps.find((c) => c.field === "销售额");
  const countCap = caps.find((c) => c.field === "订单号");
  assert(!!sumCap?.allowed && sumCap.allowedAggs.length === 5, "能力校验：销售额（数值列）五种聚合都允许");
  assert(!!countCap && countCap.allowed && countCap.allowedAggs.join(",") === "count", "能力校验：订单号（文本列）的计数被允许、可选聚合只有计数");
  // 同一文本列配非计数聚合 → 不允许，且原因带字段名（UI 靠它拦创建）
  const capsBad = pivotValueFieldCapabilities({ ...inWorkbook, values: [{ field: "订单号", agg: "sum", caption: "求和项:订单号" }] }, grid);
  const badCap = capsBad[0];
  assert(!badCap.allowed && !!badCap.reason && badCap.reason.includes("订单号"), `能力校验：文本列求和不允许并给带字段名的原因（实际 ${badCap.reason}）`);
}

/* ===== 透视 v2 PV2-3：字段面板的改档纯函数（applyCfgToSpec / cfgFromSpec / 值字段条目化） ===== */
function testPivotApplyCfgToSpec() {
  const fields = ["区域", "产品", "季度", "销售额"];
  const grid: any[][] = [
    fields,
    ["东区", "甲", "Q1", 100],
    ["东区", "乙", "Q2", 200],
    ["西区", "甲", "Q1", 70],
    ["西区", "乙", "Q2", 80],
  ];
  // base 模拟「导入后在 Excel 里改过」的表：自定义值标题 + 关掉两个总计（蓝本 R9：这些不能被面板冲掉）
  const base: any = {
    name: "PivotTableX",
    source: { sheet: "订单明细", ref: "A1:D5" },
    host: { sheet: "数据透视表", cell: "A3" },
    filters: [],
    rows: ["区域"],
    cols: ["季度"],
    values: [{ field: "销售额", agg: "sum", caption: "Summe von 销售额" }],
    layout: "compact",
    rowSubtotals: true,
    rowGrandTotals: false,
    colGrandTotals: false,
  };

  // 反解：spec → cfg（字段名 → 下标）
  const cfg0 = cfgFromSpec(base, fields);
  assert(cfg0.rows.join("|") === "0" && cfg0.cols.join("|") === "2" && cfg0.filters.length === 0, `cfgFromSpec：四区按源表头反解成下标（rows=${cfg0.rows} cols=${cfg0.cols}）`);
  assert(cfg0.values.length === 1 && cfg0.values[0].field === 3 && cfg0.values[0].agg === "sum" && !!cfg0.values[0].id, "cfgFromSpec：值条目带 id（条目化）");

  // 反解遇到源表头里没有的字段：直接抛错（判不可改档，App 侧拿这个原因提示）
  let goneRejected = false;
  try { cfgFromSpec({ ...base, rows: ["不在表头"], cols: ["季度"] }, fields); } catch (e: any) { goneRejected = String(e?.message ?? "").includes("不在表头"); }
  assert(goneRejected, "cfgFromSpec：源表头找不到的字段抛错并带字段名");

  // 改档 1：只换四区——季度从列区挪到行区，其余沿用 base
  const cfg1 = { filters: [] as number[], rows: [0, 2], cols: [] as number[], values: cfg0.values };
  const spec1 = applyCfgToSpec(base, cfg1, fields);
  assert(spec1.rows.join("|") === "区域|季度" && spec1.cols.length === 0 && spec1.filters.length === 0, `applyCfgToSpec：只换四区（rows=${spec1.rows} cols=${spec1.cols}）`);
  assert(spec1.name === "PivotTableX" && spec1.source.sheet === "订单明细" && spec1.source.ref === "A1:D5" && spec1.host.sheet === "数据透视表" && spec1.host.cell === "A3", "applyCfgToSpec：name/source/host 沿用 base");
  assert(spec1.layout === "compact" && spec1.rowSubtotals === true && spec1.rowGrandTotals === false && spec1.colGrandTotals === false, "applyCfgToSpec：布局与总计/小计开关沿用 base（关掉的总计不被打开）");
  assert(spec1.values[0]?.caption === "Summe von 销售额", `applyCfgToSpec：没改聚合的值标题沿用 base（实际 ${spec1.values[0]?.caption}）`);
  // 改档结果过模型校验
  let validated = true;
  try { validatePivotSpec(spec1, grid); } catch { validated = false; }
  assert(validated, "applyCfgToSpec：改档后的 spec 过 validatePivotSpec");

  // 改档 2：换了聚合 → 标题按界面语言重生成
  const cfg2 = { filters: [], rows: [0], cols: [2], values: [{ id: "w1", field: 3, agg: "count" as const }] };
  const spec2 = applyCfgToSpec(base, cfg2, fields);
  assert(spec2.values[0]?.agg === "count" && spec2.values[0]?.caption === "计数项:销售额", `applyCfgToSpec：改了聚合的值标题重生成（实际 ${spec2.values[0]?.caption}）`);

  // 入参不被修改（纯函数；保存链路对「原地改」零容忍，蓝本 R4/风险 13 同口径）
  assert(base.rows.join("|") === "区域" && base.cols.join("|") === "季度" && base.values[0].caption === "Summe von 销售额", "applyCfgToSpec：入参 base 未被修改");

  // 值字段条目化（R6）：同一字段两条值记录（求和 + 计数），改档往返不丢
  const cfg3 = { filters: [], rows: [0], cols: [2], values: [{ id: "a1", field: 3, agg: "sum" as const }, { id: "a2", field: 3, agg: "count" as const }] };
  const spec3 = applyCfgToSpec(base, cfg3, fields);
  assert(spec3.values.length === 2 && spec3.values[0].agg === "sum" && spec3.values[1].agg === "count", "值字段条目化：同一字段可挂两条值记录（求和 + 计数）");
  assert(spec3.values[0].caption === "Summe von 销售额" && spec3.values[1].caption === "计数项:销售额", `值字段条目化：求和条目沿用原标题、计数条目新生成（${spec3.values[0].caption} / ${spec3.values[1].caption}）`);
  let validated3 = true;
  try { validatePivotSpec(spec3, grid); } catch { validated3 = false; }
  assert(validated3, "值字段条目化：双值记录的 spec 过 validatePivotSpec");
  const back3 = cfgFromSpec(spec3, fields);
  assert(back3.values.length === 2 && back3.values[0].agg === "sum" && back3.values[1].agg === "count" && back3.values.every((v) => v.field === 3), "cfg↔spec 往返：双值条目反解不丢（不再按 field 去重）");

  // 往返：cfg → spec → cfg 的四区一致
  const back1 = cfgFromSpec(spec1, fields);
  assert(back1.rows.join("|") === cfg1.rows.join("|") && back1.cols.join("|") === cfg1.cols.join("|"), "cfg↔spec 往返：四区一致");
  // PV2-8 分组：cfg.grouping → spec.grouping（名字化）→ cfg 往返；字段退出轴时分组随之丢弃
  const cfgG = { ...cfg1, rows: [3], grouping: [{ field: 3, kind: "numeric" as const, start: 0, end: 10000, interval: 1000 }] };
  const specG = applyCfgToSpec(base, cfgG, fields, "zh-CN" as Lang);
  assert(
    Array.isArray(specG.grouping) && specG.grouping.length === 1 && specG.grouping[0].field === "销售额" &&
      specG.grouping[0].kind === "numeric" && specG.grouping[0].start === 0 && specG.grouping[0].interval === 1000,
    "分组映射：cfg.grouping → spec.grouping（字段名 + 参数）",
  );
  const backG = cfgFromSpec(specG, fields);
  assert(
    backG.grouping?.length === 1 && backG.grouping[0].field === 3 && backG.grouping[0].kind === "numeric" && backG.grouping[0].interval === 1000,
    "分组映射：spec.grouping → cfg.grouping 往返不丢",
  );
  const cfgGOff = { ...cfgG, rows: [0], grouping: [{ field: 3, kind: "numeric" as const, start: 0, end: 100, interval: 10 }] };
  const specGOff = applyCfgToSpec(base, cfgGOff, fields, "zh-CN" as Lang);
  assert(!specGOff.grouping?.length, "分组映射：字段退出行/列轴后分组丢弃");
  const cfgDate = { ...cfg1, rows: [3], grouping: [{ field: 3, kind: "date" as const, by: "months" as const }] };
  const specDate = applyCfgToSpec(base, cfgDate, fields, "zh-CN" as Lang);
  assert(specDate.grouping?.[0]?.by === "months" && specDate.grouping?.[0]?.kind === "date", "分组映射：日期档位（by）写入 spec");
  // 清除分组：cfg.grouping 空 → spec.grouping 必须抹掉（不能从 base 透传——e2e 15.8c1 抓过这个 bug）
  const specCleared = applyCfgToSpec(specG, { ...cfg1, rows: [3] }, fields, "zh-CN" as Lang);
  assert(specCleared.grouping === undefined, "分组映射：清除分组后 spec.grouping 抹掉（不从 base 透传）");

  // ---- PV2-5：页字段选中项的 cfg↔spec 往返 ----
  const basePage: any = {
    ...base,
    filters: ["季度"],
    filterSelections: { 季度: "Q1" },
  };
  const cfgP = cfgFromSpec(basePage, fields);
  assert(cfgP.filters.join("|") === "2", `cfgFromSpec：页字段反解（filters=${cfgP.filters}）`);
  assert(cfgP.filterSelections?.["2"] === "Q1", `cfgFromSpec：选中项换键到下标字符串（${JSON.stringify(cfgP.filterSelections)}）`);
  const specP = applyCfgToSpec(basePage, cfgP, fields);
  assert(specP.filterSelections?.["季度"] === "Q1", "applyCfgToSpec：选中项换键回字段名");
  const cfgP2 = cfgFromSpec(specP, fields);
  assert(cfgP2.filterSelections?.["2"] === "Q1", "cfg↔spec 往返：选中项不丢");
  // 字段换区后旧选中作废（不在 filters 区的条目丢弃）
  const cfgMoved = { ...cfgP, filters: [], filterSelections: { "2": "Q1" } };
  const specMoved = applyCfgToSpec(basePage, cfgMoved, fields);
  assert(specMoved.filterSelections === undefined, `applyCfgToSpec：字段移出筛选区后旧选中作废（${JSON.stringify(specMoved.filterSelections)}）`);
  // 多选数组往返
  const specMulti = applyCfgToSpec(basePage, { ...cfgP, filterSelections: { "2": ["Q1", "Q2"] } }, fields);
  assert(JSON.stringify(specMulti.filterSelections?.["季度"]) === JSON.stringify(["Q1", "Q2"]), "applyCfgToSpec：多选数组原样映射");
  const cfgMulti = cfgFromSpec(specMulti, fields);
  assert(JSON.stringify(cfgMulti.filterSelections?.["2"]) === JSON.stringify(["Q1", "Q2"]), "cfgFromSpec：多选数组反解");
  // 无选中的 base：applyCfgToSpec 不带键（与旧 spec 同形）
  const specNoSel = applyCfgToSpec(base, { ...cfg0, filters: [2] }, fields);
  assert(specNoSel.filterSelections === undefined, "applyCfgToSpec：无选中的 spec 不带 filterSelections 键");
  // buildPivotSpec（创建弹窗）也带选中项
  const specCreate = buildPivotSpec({ ...cfg0, filters: [2], filterSelections: { "2": "Q1" } }, fields, { sheet: "订单明细", ref: "A1:D5" }, "PivotTableCreate");
  assert(specCreate.filterSelections?.["季度"] === "Q1" && specCreate.filters[0] === "季度", "buildPivotSpec：创建弹窗的选中项进 spec");
  // ===== PV2-7：计算字段（cfg.calcFields ↔ spec.calcFields；值条目下标在组合字段表上） =====
  // 草稿：加一个计算字段「提成」并把值条目指向它（下标 = 源字段数 4 + 0 = 4）
  const cfgCalc = {
    filters: [] as number[], rows: [0], cols: [] as number[],
    values: [{ id: "c1", field: 4, agg: "sum" as const }],
    calcFields: [{ name: "提成", formula: "销售额*0.1" }],
  };
  const specCalc = applyCfgToSpec(base, cfgCalc, fields);
  assert(
    (specCalc.calcFields ?? []).length === 1 && specCalc.calcFields?.[0]?.name === "提成" && specCalc.calcFields?.[0]?.formula === "销售额*0.1",
    `PV2-7：cfg.calcFields 带进 spec（${JSON.stringify(specCalc.calcFields)}）`,
  );
  assert(specCalc.values[0]?.field === "提成" && specCalc.values[0]?.agg === "sum", "PV2-7：值条目下标 4 反解成计算字段名（组合字段表）");
  assert(specCalc.rows.join("|") === "区域" && specCalc.rowGrandTotals === false, "PV2-7：其余沿用 base 不受影响");

  // 反解：带计算字段的 spec → cfg（计算字段落在源字段数 + 序号）
  const backCalc = cfgFromSpec(specCalc, fields, specCalc.calcFields ?? []);
  assert((backCalc.calcFields ?? []).length === 1 && backCalc.calcFields?.[0]?.name === "提成", "PV2-7：cfgFromSpec 回填 calcFields");
  assert(backCalc.values.length === 1 && backCalc.values[0].field === 4, "PV2-7：值条目反解回下标 4（源字段数 + 序号）");

  // 草稿删除全部计算字段（空数组也要覆盖 base，不能让 ...base 把旧值带回来）
  const cfgNoCalc = { ...cfgCalc, values: [{ id: "c2", field: 3, agg: "sum" as const }], calcFields: [] };
  const specNoCalc = applyCfgToSpec(specCalc, cfgNoCalc, fields);
  assert(!specNoCalc.calcFields, `PV2-7：calcFields 删光后 spec 不带（实际 ${JSON.stringify(specNoCalc.calcFields ?? null)}）`);
  assert(specNoCalc.values[0]?.field === "销售额", "PV2-7：删光计算字段后值条目回到源字段");

  // cfg 不带 calcFields（undefined，创建弹窗路径）：沿用 base 的 calcFields
  const cfgLegacy = { filters: [] as number[], rows: [0], cols: [] as number[], values: [{ id: "c3", field: 4, agg: "sum" as const }] };
  const specLegacy = applyCfgToSpec(specCalc, cfgLegacy, fields);
  assert((specLegacy.calcFields ?? []).length === 1 && specLegacy.calcFields?.[0]?.name === "提成", "PV2-7：cfg 无 calcFields 时沿用 base（创建弹窗路径不丢）");

  // buildPivotSpec：带 calcFields 的 cfg → spec（创建弹窗当前不带；带上时同口径）
  const built = buildPivotSpec(cfgCalc, fields, { sheet: "订单明细", ref: "A1:D5" }, "PivotTableB", "zh-CN");
  assert((built.calcFields ?? []).length === 1 && built.values[0]?.field === "提成", "PV2-7：buildPivotSpec 同样处理 calcFields");
  const builtPlain = buildPivotSpec({ filters: [], rows: [0], cols: [], values: [{ id: "c4", field: 3, agg: "sum" }] }, fields, { sheet: "订单明细", ref: "A1:D5" }, "PivotTableB", "zh-CN");
  assert(!builtPlain.calcFields, "PV2-7：buildPivotSpec 无 calcFields 的 cfg 不带（创建路径零变化）");

  // 往返：cfg → spec → cfg 计算字段不丢
  const backCalc2 = cfgFromSpec(specCalc, fields, specCalc.calcFields ?? []);
  const specCalc2 = applyCfgToSpec(base, backCalc2, fields);
  assert(
    JSON.stringify(specCalc2.calcFields) === JSON.stringify(specCalc.calcFields) &&
      specCalc2.values.map((v) => `${v.field}:${v.agg}`).join("|") === specCalc.values.map((v) => `${v.field}:${v.agg}`).join("|"),
    "PV2-7：cfg↔spec 往返计算字段与值引用不丢",
  );
  // ===== PV2-6：值显示方式——cfg 带档位 → spec（字段名/项标签）→ cfg 往返 =====
  const cfgSda = {
    filters: [] as number[], rows: [0], cols: [2],
    values: [
      { id: "s1", field: 3, agg: "sum" as const, showDataAs: "percentOfTotal" as const },
      { id: "s2", field: 3, agg: "sum" as const, showDataAs: "difference" as const, baseField: 0, baseItem: "西区" },
    ],
  };
  const specSda = applyCfgToSpec(base, cfgSda, fields);
  assert(specSda.values[0]?.showDataAs === "percentOfTotal" && specSda.values[0]?.baseField === undefined, "applyCfgToSpec：percent 档带档位、不带基准键");
  assert(specSda.values[1]?.showDataAs === "difference" && specSda.values[1]?.baseField === "区域" && specSda.values[1]?.baseItem === "西区", `applyCfgToSpec：差异档基准字段下标 → 字段名（${specSda.values[1]?.baseField}）`);
  let sdaValid = true;
  try { validatePivotSpec(specSda, grid); } catch { sdaValid = false; }
  assert(sdaValid, "applyCfgToSpec：带档位 spec 过 validatePivotSpec");
  const backSda = cfgFromSpec(specSda, fields);
  assert(backSda.values[0]?.showDataAs === "percentOfTotal" && backSda.values[0]?.baseField === undefined, "cfg↔spec 往返：percent 档不丢");
  assert(backSda.values[1]?.showDataAs === "difference" && backSda.values[1]?.baseField === 0 && backSda.values[1]?.baseItem === "西区", "cfg↔spec 往返：差异档基准（下标 0 / 西区）不丢");
  // cfg 没带档位（面板没动它）→ 沿用 base 的档位（含差异档的基准）
  const baseWithSda = { ...base, values: [{ field: "销售额", agg: "sum", caption: "Summe von 销售额", showDataAs: "difference" as const, baseField: "区域", baseItem: "东区" }] };
  const specKeepSda = applyCfgToSpec(baseWithSda, cfg1, fields);
  assert(specKeepSda.values[0]?.showDataAs === "difference" && specKeepSda.values[0]?.baseField === "区域" && specKeepSda.values[0]?.baseItem === "东区", "applyCfgToSpec：cfg 无档位沿用 base 的档位与基准");
  // buildPivotSpec（创建弹窗）也带档位
  const builtSda = buildPivotSpec(cfgSda, fields, { sheet: "订单明细", ref: "A1:D5" }, "T1", "zh-CN");
  assert(builtSda.values[1]?.showDataAs === "difference" && builtSda.values[1]?.baseField === "区域" && builtSda.values[1]?.baseItem === "西区", "buildPivotSpec：创建弹窗的档位映射一致");
}

async function main() {
  testDetectTitleRow();
  testBuildChartModelTitleRow();
  testComboLabelLayout();
  testChartLayout();
  testDefaultChartSize();
  testResizeRect();
  testPatchResizedAnchor();
  testChartGeometry();                       // 新增
  testPivotWizardSpec();                     // PB-4：透视创建向导纯函数
  testPivotApplyCfgToSpec();                 // PV2-3：字段面板改档纯函数（applyCfgToSpec / cfgFromSpec / 条目化）
  testAggregateFuncs();
  testWarmPalette();
  await testChartAnchorRoundTrip();
  await testChartGeometryRoundTrip();        // 新增
  console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
  if (fail) process.exit(1);
}
main();
