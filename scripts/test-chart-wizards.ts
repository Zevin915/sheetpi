// 图表 / 汇总向导的标题行识别回归：选区上方的合并大标题不算表头
// 写法照 scripts/test-regressions.ts；跑法：pnpm exec tsx scripts/test-chart-wizards.ts
import { buildChartModel, detectTitleRow } from "../src/charts";
import { chartOption } from "../src/chartView";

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

function main() {
  testDetectTitleRow();
  testBuildChartModelTitleRow();
  testComboLabelLayout();
  console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
  if (fail) process.exit(1);
}
main();
