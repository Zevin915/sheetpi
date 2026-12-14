import type { Dispatch, RefObject, SetStateAction } from "react";
import { chartRect, defaultChartSize, findFreeSpot } from "../chartLayout";
import { GEOMETRY_KEYS, STRUCTURAL_KEYS, applyChartGeometry, chartCreateSize, chartSheetBox, chartSizePx, splitChartUpdateKeys } from "../chartGeometry";
import { getAPI } from "../univer";
import { CHART_PALETTES } from "../chartView";
import { t, tf } from "../i18n";
import { appConfirm } from "../appConfirm";
import { buildChartModel, columnNumberFormat, detectTitleRow, isDateNumberFormat, rangeRawValues, type ChartStyle, type ChartValueFormat } from "../charts";
import { buildSummary, summaryFields, type Agg, type SummaryResult } from "../summary";
import { type InsertOptions } from "../DataQueryModal";
import { colLetter, expandWholeRange, parseA1Range, parseColSpan, rangeText, type ChartField, type Doc } from "../appHelpers";

type SparseDoc = { path: string; sheet: string; rows: number; cols: number; loading: boolean; loaded?: { row: number; col: number; rows: number; cols: number }; original?: (string | null)[][]; journal: Map<string, string | null>; headers?: (string | null)[]; wheelRow?: number; wheelCol?: number; wheelMoved?: boolean };
type NativeSummaryState = { headers: (string | null)[]; path: string; sheet: string; sourceName: string };
type DataQueryState = { headers: any[]; totalRows: number; getChunk: (start: number, count: number) => Promise<any[][]>; sourceSheetName: string; sheets: { id: string; name: string; active?: boolean }[]; getSheetPreview: (id: string, name: string) => Promise<{ rows: any[][]; totalRows: number; totalCols: number }>; onInsert: (columns: string[], rows: any[][], opts: InsertOptions) => Promise<string | void> };
type SumCfg = { rowFields: number[]; colFields: number[]; values: { field: number; agg: Agg }[]; unit: "yuan" | "wan" | "yi"; decimals: number; split: boolean };

  /** 表格可视区域（逻辑像素）：新建图表的默认大小按它算（chartLayout.defaultChartSize）。
   *  优先量 #univer-container，量不到退回 .grid-wrap，都没有（测试环境 / 页面还没挂载）用 1280×533——反馈“图太大”时的典型小屏 */
function visibleGridSize(): { width: number; height: number } {
  try {
    const el = document.getElementById("univer-container") ?? document.querySelector(".grid-wrap");
    const r = el?.getBoundingClientRect?.();
    if (r && Number.isFinite(r.width) && Number.isFinite(r.height) && r.width > 0 && r.height > 0) return { width: r.width, height: r.height };
  } catch { /* 没有 document（Node 测试）时走兜底 */ }
  return { width: 1280, height: 533 };
}

export type ChartWizardCtx = {
  activeDocIsSparse: () => boolean;
  activeKey: string;
  activeKeyRef: RefObject<string>;
  /** App 里的包装（建完会切表、滚动，返回 Promise）；本文件里不调用它，建图逻辑在下面的 aiCreateChartWith */
  aiCreateChart: (params: any) => any;
  chartAggregate: boolean;
  chartCategoryCol: number | null;
  chartComboSwap: boolean;
  chartGrouping: "clustered" | "stacked" | "percentStacked" | "standard";
  chartHorizontal: boolean;
  chartKind: "bar" | "line" | "pie" | "doughnut" | "area" | "combo" | "heatmap" | "bubble";
  chartRangeObj: { row: number; col: number; rows: number; cols: number } | null;
  chartRangeText: string;
  chartSeparateSheet: boolean;
  chartSeriesLabels: string[];
  chartSourceSheetName: string;
  chartStyle: () => ChartStyle;
  chartTitle: string;
  chartValueCols: number[];
  chartsRef: RefObject<Record<string, any[]>>;
  computeExpandedChartRange: () => string | null;
  dirtyRef: RefObject<boolean>;
  docsRef: RefObject<Doc[]>;
  editingChartId: string | null;
  ensureSummarySelection: () => boolean;
  insertQueryResult: (columns: string[], rows: any[][], opts: InsertOptions) => Promise<string>;
  markUserEdited: () => void;
  placeChartAnchor: (sheet: any, base: { col: number; row: number }, width: number, height: number) => { col: number; row: number; width: number; height: number };
  readChartFields: (text: string, sourceName?: string, autoSelect?: boolean) => boolean;
  setChartAggregate: Dispatch<SetStateAction<boolean>>;
  setChartAxis2Decimals: Dispatch<SetStateAction<number>>;
  setChartAxis2Format: Dispatch<SetStateAction<ChartValueFormat>>;
  setChartAxisDecimals: Dispatch<SetStateAction<number>>;
  setChartAxisFormat: Dispatch<SetStateAction<ChartValueFormat>>;
  setChartAxisX: Dispatch<SetStateAction<string>>;
  setChartAxisY: Dispatch<SetStateAction<string>>;
  setChartAxisY2: Dispatch<SetStateAction<string>>;
  setChartBarDataLabels: Dispatch<SetStateAction<boolean>>;
  setChartBarLabelDecimals: Dispatch<SetStateAction<number>>;
  setChartBarLabelFormat: Dispatch<SetStateAction<ChartValueFormat>>;
  setChartBarLabelPos: Dispatch<SetStateAction<"center" | "top">>;
  setChartCategoryCol: Dispatch<SetStateAction<number | null>>;
  setChartComboSwap: Dispatch<SetStateAction<boolean>>;
  setChartDataLabelPos: Dispatch<SetStateAction<"center" | "top">>;
  setChartDataLabels: Dispatch<SetStateAction<boolean>>;
  setChartFields: Dispatch<SetStateAction<ChartField[]>>;
  setChartGrouping: Dispatch<SetStateAction<"clustered" | "stacked" | "percentStacked" | "standard">>;
  setChartHorizontal: Dispatch<SetStateAction<boolean>>;
  setChartKind: Dispatch<SetStateAction<"bar" | "line" | "pie" | "doughnut" | "area" | "combo" | "heatmap" | "bubble">>;
  setChartLabelDecimals: Dispatch<SetStateAction<number>>;
  setChartLabelFormat: Dispatch<SetStateAction<ChartValueFormat>>;
  setChartLegend: Dispatch<SetStateAction<"top" | "bottom" | "right" | "leftTop" | "rightTop" | "none">>;
  setChartLegendBorder: Dispatch<SetStateAction<boolean>>;
  setChartLineDataLabels: Dispatch<SetStateAction<boolean>>;
  setChartLineLabelDecimals: Dispatch<SetStateAction<number>>;
  setChartLineLabelFormat: Dispatch<SetStateAction<ChartValueFormat>>;
  setChartLineLabelPos: Dispatch<SetStateAction<"center" | "top">>;
  setChartLinkFormat: Dispatch<SetStateAction<boolean>>;
  setChartPalette: Dispatch<SetStateAction<keyof typeof CHART_PALETTES>>;
  setChartRangeObj: Dispatch<SetStateAction<{ row: number; col: number; rows: number; cols: number } | null>>;
  setChartRangeText: Dispatch<SetStateAction<string>>;
  setChartSeparateSheet: Dispatch<SetStateAction<boolean>>;
  setChartSeriesLabels: Dispatch<SetStateAction<string[]>>;
  setChartShowAxisTitles: Dispatch<SetStateAction<boolean>>;
  setChartShowAxisX: Dispatch<SetStateAction<boolean>>;
  setChartShowAxisXTitle: Dispatch<SetStateAction<boolean>>;
  setChartShowAxisY: Dispatch<SetStateAction<boolean>>;
  setChartShowAxisY2: Dispatch<SetStateAction<boolean>>;
  setChartShowAxisY2Title: Dispatch<SetStateAction<boolean>>;
  setChartShowAxisYTitle: Dispatch<SetStateAction<boolean>>;
  setChartSourceSheetName: Dispatch<SetStateAction<string>>;
  setChartSubtitle: Dispatch<SetStateAction<string>>;
  setChartTab: Dispatch<SetStateAction<"data" | "labels" | "axes" | "legend">>;
  setChartTitle: Dispatch<SetStateAction<string>>;
  setChartValueCols: Dispatch<SetStateAction<number[]>>;
  setChartVersion: Dispatch<SetStateAction<number>>;
  setDataQuery: Dispatch<SetStateAction<DataQueryState | null>>;
  setDirty: Dispatch<SetStateAction<boolean>>;
  setEditingChartId: Dispatch<SetStateAction<string | null>>;
  setNativeSummary: Dispatch<SetStateAction<NativeSummaryState | null>>;
  setShowChart: Dispatch<SetStateAction<boolean>>;
  setShowSummary: Dispatch<SetStateAction<boolean>>;
  setSumCfg: Dispatch<SetStateAction<SumCfg>>;
  setSummaryFieldTypes: Dispatch<SetStateAction<boolean[]>>;
  setSummaryFieldsState: Dispatch<SetStateAction<string[] | null>>;
  setSummaryHeaderLooksData: Dispatch<SetStateAction<boolean>>;
  setSummarySourceData: Dispatch<SetStateAction<any[][]>>;
  setStatus: Dispatch<SetStateAction<string>>;
  setTypeOverrides: Dispatch<SetStateAction<Record<number, boolean>>>;
  showToast: (msg: string) => void;
  sparseRef: RefObject<Record<string, SparseDoc>>;
  sumCfg: SumCfg;
  summaryColEstimate: number;
};

  /** 新图表的锚点：先放数据区右侧；不压这张表上已有的图表，也不压有内容的格子。
   *  已有图表的大小用和渲染同一个函数算（chartLayout.chartRect）——导入的图是“从哪格到哪格”，大小和它自带的 width 不是一回事，
   *  以前避让按 width 算，新图会压在导入的图上（实测重叠 616×168 像素） */
export function placeChartAnchorWith(ctx: ChartWizardCtx, sheet: any, base: { col: number; row: number }, width: number, height: number) {
  const { activeKeyRef, chartsRef } = ctx;
    const sid = String(sheet?.getSheetId?.() ?? "");
    const sizeOf = (kind: "row" | "col", i: number) => {
      try { return Number(kind === "row" ? sheet.getRowHeight(i) ?? 24 : sheet.getColumnWidth(i) ?? 88); } catch { return kind === "row" ? 24 : 88; }
    };
    const charts = (chartsRef.current[activeKeyRef.current] ?? [])
      .filter((c: any) => !c?.sheetId || c.sheetId === sid)
      .map((c: any) => c?.anchor)
      .filter((a: any) => a && Number.isFinite(Number(a.col)) && Number.isFinite(Number(a.row)))
      .map((a: any) => chartRect({ ...a, col: Math.max(0, Number(a.col)), row: Math.max(0, Number(a.row)) }, sizeOf));
    // 这块行列范围里有没有有内容的格子（只读这一小块，大表也不慢）
    const filledRect = (row: number, col: number, rows: number, cols: number) => {
      try {
        const vals = sheet.getRange(row, col, rows, cols).getValues?.() ?? [];
        for (const r of vals) for (const cell of r ?? []) {
          const raw = cell && typeof cell === "object" ? cell.v : cell;
          if (raw !== null && raw !== undefined && raw !== "") return true;
        }
      } catch { /* 读不到就当空的 */ }
      return false;
    };
    const spot = findFreeSpot({
      col: base.col, row: base.row, width, height, sizeOf, charts, filledRect,
      maxBottomRow: Math.max(base.row + 400, Number(sheet?.getLastRow?.() ?? 0) + 50),
    });
    return { col: spot.col, row: spot.row, width, height };
  }

  const AGG_FUNCS = ["sum", "count", "avg", "min", "max"];

/** 配色：名字和颜色表一起写。渲染用的是颜色表（chartView 只看 style.colors），
 *  以前 AI 这条路只写了名字，模型设了配色却看不出变化 */
export function applyPalette(style: any, name: any) {
  const key = String(name ?? "").trim().toLowerCase();
  if (!CHART_PALETTES[key]) throw new Error(`配色「${name}」不存在，可选：${Object.keys(CHART_PALETTES).join(" | ")}（默认 office）`);
  style.palette = key;
  style.colors = [...CHART_PALETTES[key]];
  return key;
}

/** 按 AI 给的参数构建图表模型（建新图和原地更新共用）：只负责“画什么”，不摆放、不入列表 */
function buildAiChartModel(params: any) {
    const wb = (getAPI() as any).getActiveWorkbook();
    if (!wb) throw new Error("没有打开的工作簿");
    const sheet = params.sheet ? wb.getSheetByName?.(String(params.sheet)) : wb.getActiveSheet?.();
    if (!sheet) throw new Error(`找不到工作表「${params.sheet ?? ""}」`);
    const rg = params.range
      ? parseA1Range(expandWholeRange(String(params.range), sheet))
      : (() => {
          const dr = sheet.getDataRange?.();
          const ir = dr?.getRange?.();
          if (!ir) return null;
          return { row: ir.startRow, col: ir.startColumn, rows: ir.endRow - ir.startRow + 1, cols: ir.endColumn - ir.startColumn + 1 };
        })();
    if (!rg) throw new Error("需要 range，例如 A1:C10；或让工作表有数据区");
    if (rg.rows < 2 || rg.cols < 2) throw new Error("图表区域至少 2 行 2 列（第一行表头、第一列分类）");
    const requestedKind = ["bar", "line", "area", "pie", "doughnut", "scatter", "combo", "heatmap", "bubble"].includes(String(params.kind)) ? String(params.kind) : "bar";
    // 散点图用气泡样式绘制（chartView 里 scatter 会落到柱状图分支）
    const kind = requestedKind === "scatter" ? "bubble" : requestedKind;
    const grouping = params.stack ? "stacked" : (kind === "line" && params.grouping === "clustered" ? "standard" : (params.grouping ?? "clustered"));
    // 列引用统一解析：列名、列字母、1 基序号、0 基序号都接受（相对图表区域的第一列）
    const table = sheet.getRange(rg.row, rg.col, rg.rows, rg.cols).getValues?.() ?? [];
    const headerCells = table[0] ?? [];
    const dataCells = table.slice(1);
    const cellRaw = (v: any) => (v && typeof v === "object" ? v.v : v);
    const colTitle = (rel: number) => String(cellRaw(headerCells[rel]) ?? "").trim();
    const colLetters = Array.from({ length: rg.cols }, (_, i) => colLetter(rg.col + i));
    const colHasNumber = (rel: number) => dataCells.some((row: any[]) => {
      const v = cellRaw(row?.[rel]);
      if (typeof v === "number") return Number.isFinite(v);
      return typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v.replace(/,/g, "")));
    });
    const colCandidates = (ref: any): number[] => {
      if (typeof ref === "number" && Number.isFinite(ref)) {
        const n = Math.round(ref);
        // 0 基相对（原有约定）→ 1 基相对 → 0 基绝对列号 → 1 基绝对列号
        return [n, n - 1, n - rg.col, n - rg.col - 1];
      }
      const text = String(ref ?? "").trim();
      if (!text) return [];
      const out: number[] = [];
      const letters = text.match(/^([A-Za-z]{1,3})列?$/);
      if (letters) {
        const span = parseColSpan(letters[1]);
        if (span) out.push(span[0] - rg.col);
      }
      const low = text.toLowerCase();
      for (let i = 0; i < rg.cols; i++) if (colTitle(i).toLowerCase() === low) out.push(i);
      return out;
    };
    const availableCols = () => Array.from({ length: rg.cols }, (_, i) => `${colLetters[i]}${colTitle(i) ? `（${colTitle(i)}）` : ""}`).join("、");
    // 第一行不像表头（有列没有列名）时，多半是 range 没盖住标题行、或数据整体错位了：
    // 把第一行的实际值告诉模型，它才查得出原因（真实模型实测：数据写偏了一行一列，只报“可用列有 A、B、C”它查不出来）
    const headerHint = () => {
      // 列名得是文字：第一行是数字（10、20、30）不算有列名
      const isName = (h: any) => { const t = String(cellRaw(h) ?? "").trim(); return t !== "" && !Number.isFinite(Number(t.replace(/,/g, ""))); };
      const named = headerCells.filter(isName).length;
      if (named >= rg.cols) return "";
      const first = headerCells.map((h: any) => String(cellRaw(h) ?? "")).join(" | ");
      return `。注意：这个区域的第一行是「${first}」，${named ? `有 ${rg.cols - named} 列没有列名` : "一列都没有列名、不像表头"}——range 可能没盖住标题行，或数据实际在别的行 / 列（用 task(describe_sheet) 看表的结构）`;
    };
    const resolveRel = (ref: any, preferNumeric: boolean): number | null => {
      const inRange = [...new Set(colCandidates(ref))].filter((n) => n >= 0 && n < rg.cols);
      if (!inRange.length) return null;
      if (preferNumeric) {
        const numeric = inRange.find((n) => colHasNumber(n));
        if (numeric !== undefined) return numeric;
      }
      return inRange[0];
    };
    const catRaw = params.categoryCol;
    let categoryCol: number | undefined;
    if (catRaw !== undefined && catRaw !== null && String(catRaw).trim() !== "") {
      const rel = resolveRel(catRaw, false);
      if (rel === null) throw new Error(`无法识别分类列「${catRaw}」：可用列名、列字母或序号；当前区域有 ${availableCols()}${headerHint()}`);
      categoryCol = rel;
    }
    const rawVals = params.valueCols === undefined || params.valueCols === null || params.valueCols === ""
      ? []
      : (Array.isArray(params.valueCols) ? params.valueCols : [params.valueCols]);
    let valueCols: number[] | undefined;
    if (rawVals.length) {
      const rels = rawVals.map((x: any) => {
        const rel = resolveRel(x, true);
        if (rel === null) throw new Error(`无法识别数值列「${x}」：可用列名、列字母或序号；当前区域有 ${availableCols()}${headerHint()}`);
        return rel;
      }).filter((rel: number) => rel !== categoryCol);
      if (!rels.length) throw new Error(`指定的数值列就是分类列（${categoryCol !== undefined ? colLetters[categoryCol] : "?"}）：请另选一列，或省略 valueCols 自动选数值列`);
      valueCols = rels;
    }
    // aggregate 可以是 true / false，也可以直接给聚合方式（sum|count|avg|min|max）。
    // 以前只认 true：模型照着参数名写 "avg" 会被悄悄当成“不聚合”
    const aggText = typeof params.aggregate === "string" ? params.aggregate.trim().toLowerCase() : "";
    const isAgg = (x: any) => AGG_FUNCS.includes(String(x ?? "").trim().toLowerCase());
    const aggregateOn = params.aggregate === true || ["true", "yes", "on"].includes(aggText) || isAgg(aggText);
    const aggregateFunc = isAgg(params.aggregateFunc) ? String(params.aggregateFunc).trim().toLowerCase() : (isAgg(aggText) ? aggText : "sum");
    const model = buildChartModel(sheet, {
      kind: kind as any,
      grouping,
      horizontal: kind === "bar" ? !!params.horizontal : false,
      // 标题留空 = 用户没给标题：默认名（“图表”或标题行文字）由 buildChartModel 决定
      title: params.title ? String(params.title) : undefined,
      range: rg,
      categoryCol,
      valueCols,
      aggregate: aggregateOn,
      aggregateFunc: aggregateFunc as any,
      secondaryAxis: !!params.secondaryAxis,
    } as any);
    if (!model) throw new Error(`没有可用的数值系列：当前区域有 ${availableCols()}${headerHint()}；可以指定 valueCols（列名/列字母/序号），或省略让它自动选数值列`);
    // 区域里一个数都没有时不建图：以前会建出一张只有坐标轴的空图（系列叫“系列1”，值全是空），模型接着就去“修”这张图
    const hasNumber = model.series.some((sr: any) => (sr?.values ?? []).some((v: any) => typeof v === "number" && Number.isFinite(v)));
    if (!hasNumber) {
      const rangeText = params.range ? String(params.range) : "工作表的数据区";
      const firstRow = (table[0] ?? []).map((h: any) => String(cellRaw(h) ?? "").trim());
      throw new Error(`区域 ${rangeText} 里没有可画的数值${firstRow.some((t: string) => t !== "") ? `（第一行是「${firstRow.join(" | ")}」）` : "（是空的）"}。用 task(describe_sheet) 看表的结构，或用 read-range 确认数据实际在哪几行几列`);
    }
    const style: any = {
      legend: (params.legend as any) ?? "right",
      dataLabels: !!params.dataLabels,
      subtitle: params.subtitle ? String(params.subtitle) : undefined,
    };
    applyPalette(style, params.palette || "office");
    applyAxisStyle(style, params);
    model.style = style;
    if (params.smooth || params.dashed || params.area) {
      for (const s of model.series) {
        if (params.smooth) s.smooth = true;
        if (params.dashed) s.dashed = true;
        if (params.area) s.area = true;
      }
    }
    if (params.secondaryAxis) model.secondaryAxis = true;
    return { model, requestedKind, rg, sheet };
  }

  /** 图表任务：建新图并加入当前工作簿（不经过 UI 弹窗）。摆放避让见 placeChartAnchorWith */
export function aiCreateChartWith(ctx: ChartWizardCtx, params: any) {
  const { activeKey, chartsRef, markUserEdited, placeChartAnchor, setChartVersion } = ctx;
    const { model, requestedKind, rg, sheet } = buildAiChartModel(params);
    model.sheetId = sheet.getSheetId?.() ?? model.sheetId;
    model.sheetName = sheet.getSheetName?.() ?? model.sheetName;
    // 图的大小：没给 width / height 用按可视区域算的默认大小；给了就用给的（表上像素，夹到最小尺寸）。
    // 以前这两个参数被悄悄忽略，模型传了也总是默认尺寸（2026-12 QA 13）。参数不合法在这里就报错，图还没加进去
    const view = visibleGridSize();
    const { width: CHART_W, height: CHART_H } = chartCreateSize(params, defaultChartSize(view.width, view.height, sheet.getZoom?.() ?? 1));
    // 默认放数据区右侧。右侧剩下的列放不下一张图时（图会超出这张表的列数，往下滚也滚不到头），放到数据区下方
    const colsFor = (start: number) => {
      let n = 0, acc = 0;
      while (acc < CHART_W && n < 200) {
        try { acc += Number(sheet.getColumnWidth(start + n) ?? 88); } catch { acc += 88; }
        n++;
      }
      return n;
    };
    const rightCol = rg.col + rg.cols + 1;
    const maxCols = Number(sheet.getMaxColumns?.() ?? 26);
    const fitsRight = rightCol + colsFor(rightCol) <= maxCols;
    const base = fitsRight ? { col: rightCol, row: rg.row } : { col: rg.col, row: rg.row + rg.rows + 1 };
    model.anchor = placeChartAnchor(sheet, base, CHART_W, CHART_H);
    model.anchor.placement = fitsRight ? "right" : "below";
    chartsRef.current[activeKey] = [...(chartsRef.current[activeKey] ?? []), model];
    setChartVersion((v) => v + 1);
    markUserEdited();
    return {
      id: model.id,
      title: model.title,
      kind: requestedKind,
      ...(requestedKind === "scatter" ? { note: "散点图按气泡图样式绘制（点大小随数值大小）" } : {}),
      sheet: model.sheetName,
      range: `${colLetter(rg.col)}${rg.row + 1}:${colLetter(rg.col + rg.cols - 1)}${rg.row + rg.rows}`,
      anchor: `${colLetter(model.anchor.col)}${model.anchor.row + 1}`,
      anchorRow: model.anchor.row,   // 0 基，给“切表 + 滚动到图”用
      anchorCol: model.anchor.col,
      width: model.anchor.width,
      height: model.anchor.height,
      placement: model.anchor.placement ?? "right",   // right=数据区右侧；below=右侧放不下，放数据区下方
    };
  }

  /**
   * AI 原地修改图表：类型、数据范围、系列、堆叠、平滑这些都能改，位置和大小也能改（anchor / width / height）；id 不变。
   * 位置 / 大小的算法在 src/chartGeometry.ts（这个文件顶层 import 了 univer，进不了 Node 测试）。
   * 以前这个任务只能改标题 / 图例 / 配色，模型想改类型或数据只能删除重建（删除还不可撤销、要确认）。
   * 没给的项沿用原图的设置：只改类型时，原来的堆叠 / 平滑 / 配色都还在。
   */
/** AI 给的轴参数 → 图表 style（2026-12-03 第一批：轴标题 / 轴单位 / 图例边框 / 系列名）。建图和改图共用 */
export function applyAxisStyle(style: any, p: any): void {
  if (p.xAxisTitle != null) { style.axisX = String(p.xAxisTitle); style.showAxisXTitle = !!p.xAxisTitle; }
  if (p.yAxisTitle != null) { style.axisY = String(p.yAxisTitle); style.showAxisYTitle = !!p.yAxisTitle; }
  if (p.yAxis2Title != null) { style.axisY2 = String(p.yAxis2Title); style.showAxisY2Title = !!p.yAxis2Title; }
  if (p.axisTitles === false) style.showAxisTitles = false;
  if (p.axisTitles === true) style.showAxisTitles = true;
  // 轴单位：口语（元 / 万 / 万元 / 亿 / 百分比）或枚举（raw / wan / yi / percent）
  if (p.axisUnit != null) {
    const u = String(p.axisUnit).toLowerCase().replace(/\s+/g, "");
    const map: Record<string, ChartValueFormat> = { raw: "raw", 元: "raw", "": "raw", wan: "wan", 万: "wan", 万元: "wan", "万 ": "wan", yi: "yi", 亿: "yi", 亿元: "yi", percent: "percent", "%": "percent", 百分比: "percent", 百分数: "percent" };
    const key = Object.keys(map).find((k) => k === u) ?? (u.includes("万") ? "万" : u.includes("亿") ? "亿" : u.includes("%") || u.includes("百分") ? "%" : "");
    if (map[key] != null) { style.axisFormat = map[key]; if (p.axisDecimals != null) style.axisDecimals = Number(p.axisDecimals); }
  }
  if (p.axisDecimals != null && Number.isFinite(Number(p.axisDecimals))) style.axisDecimals = Number(p.axisDecimals);
  if (typeof p.legendBorder === "boolean") style.legendBorder = p.legendBorder;
  if (Array.isArray(p.seriesNames)) style.seriesNames = p.seriesNames.map((x: any) => String(x));
}

export function aiUpdateChartWith(ctx: ChartWizardCtx, params: any) {
  const { activeKey, chartsRef, markUserEdited, setChartVersion } = ctx;
  const list = chartsRef.current[activeKey] ?? [];
  const id = String(params?.id ?? "");
  const old = id ? list.find((c: any) => c.id === id) : list[list.length - 1];
  if (!old) throw new Error(id ? `找不到图表「${id}」` : "当前没有图表");
  const p = params ?? {};
  const given = Object.keys(p).filter((k) => k !== "id" && p[k] !== undefined && p[k] !== null && p[k] !== "");
  const structural = given.some((k) => STRUCTURAL_KEYS.includes(k));
  // 回执只列真正生效的参数，不认识的单独报。以前是把传进来的键原样回显：anchor / width / height 被列成“已改”，
  // 其实从没人消费，模型以为改了（2026-12 QA 13 的“假成功”）。
  const { applied, ignored } = splitChartUpdateKeys(given, structural);
  if (given.length && !applied.length) {
    throw new Error(`chart-update 没有可应用的参数：${ignored.join("、")} 不是它的参数（可用参数见任务目录；sheet / aggregateFunc 要和 range / aggregate 一起给）`);
  }
  // 位置 / 大小：纯几何修改，不重画。参数不合法在这里就报错——下面的写入一行都不会执行。
  // 图所在的表按 sheetId 找（表改名后模型里的 sheetName 可能还是旧的）：导入的两格锚定图要先量出现在多大
  const box = chartSheetBox((getAPI() as any)?.getActiveWorkbook?.(), old);
  const geo = GEOMETRY_KEYS.some((k) => given.includes(k)) ? applyChartGeometry(old.anchor ?? {}, p, box) : null;
  // 位置 / 大小之外还改了别的（标题、外观、画什么）
  const contentTouched = applied.some((k) => !GEOMETRY_KEYS.includes(k));
  // 外观：给了哪项改哪项，其余沿用
  const style = { ...(old.style ?? {}) };
  if (p.palette) applyPalette(style, p.palette);
  if (p.legend) style.legend = String(p.legend);
  if (typeof p.dataLabels === "boolean") style.dataLabels = p.dataLabels;
  if (p.subtitle) style.subtitle = String(p.subtitle);
  applyAxisStyle(style, p);
  let next: any;
  let built: ReturnType<typeof buildAiChartModel> | null = null;
  if (structural) {
    // 按新参数重画；没给的项从原图带过去
    const r = old.range ?? {};
    const a1 = Number.isFinite(Number(r.startRow)) && Number.isFinite(Number(r.endRow)) && Number.isFinite(Number(r.startCol)) && Number.isFinite(Number(r.endCol))
      ? `${colLetter(Number(r.startCol))}${Number(r.startRow) + 1}:${colLetter(Number(r.endCol))}${Number(r.endRow) + 1}` : undefined;
    const series: any[] = Array.isArray(old.series) ? old.series : [];
    // 没换范围时，分类列 / 数值列沿用原图的（相对范围起点的列号）；换了范围就按新范围自动选
    const keepCols = !!a1 && !given.includes("range");
    const startCol = Number(r.startCol);
    const relCols = (cols: any[] | undefined) => (Array.isArray(cols) ? cols.map((c) => Number(c) - startCol).filter((c) => c >= 0 && c <= Number(r.endCol) - startCol) : []);
    const targetKind = ["bar", "line", "area", "pie", "doughnut", "scatter", "combo", "heatmap", "bubble"].includes(String(p.kind)) ? String(p.kind) : old.kind;
    // 堆叠：这次给了 stack 就听这次的；没给就沿用（饼图 / 环形图没有堆叠，改成这两种时不带过去）。
    // 注意 grouping 和 stack 是同一件事的两种说法：给了 stack 就不要再把旧的 grouping 传下去（探针实测：stack:false 被旧的 stacked 压了回去）
    const pieLike = targetKind === "pie" || targetKind === "doughnut";     // 这两种图没有堆叠
    const merged: any = {
      kind: old.kind, range: a1, stack: !pieLike && old.grouping === "stacked",
      horizontal: !!old.horizontal,
      smooth: series.some((x) => x?.smooth), dashed: series.some((x) => x?.dashed), area: series.some((x) => x?.area),
      secondaryAxis: !!old.secondaryAxis, aggregate: !!old.aggregate,
      sheet: old.sourceSheetName ?? old.sheetName,
    };
    if (!pieLike && old.grouping !== "stacked") merged.grouping = old.grouping;             // 百分比堆叠、标准线图等原样沿用
    if (old.aggregate && old.aggregateFunc) merged.aggregateFunc = old.aggregateFunc;       // 聚合方式沿用（这次给了 aggregate 就以这次的为准）
    if (keepCols && r.categoriesCol != null) merged.categoryCol = Number(r.categoriesCol) - startCol;
    if (keepCols && Array.isArray(r.valueCols) && r.valueCols.length) merged.valueCols = relCols(r.valueCols);
    for (const k of given) if (!GEOMETRY_KEYS.includes(k)) merged[k] = p[k];     // 位置 / 大小的参数不进重画
    if (!given.includes("grouping") && (given.includes("stack") || pieLike)) delete merged.grouping;
    if (given.includes("aggregate") && !given.includes("aggregateFunc")) delete merged.aggregateFunc;
    built = buildAiChartModel(merged);
    next = {
      ...old,
      title: p.title ? String(p.title) : old.title,
      kind: built.model.kind, horizontal: built.model.horizontal, grouping: built.model.grouping,
      series: built.model.series, range: built.model.range, secondaryAxis: built.model.secondaryAxis,
      aggregate: built.model.aggregate, aggregateFunc: built.model.aggregateFunc,
      sourceSheetName: built.model.sourceSheetName, sourceSheetId: built.model.sourceSheetId ?? old.sourceSheetId,
      style,
      edited: old.source === "imported" ? true : old.edited,
    };
  } else {
    // 只挪位置 / 改大小时不算“编辑过”导入的图：edited 一旦是 true，存盘时会用应用自己的画法重写原图表 XML，原图的样式就丢了
    next = { ...old, style, ...(p.title ? { title: String(p.title) } : {}), edited: old.source === "imported" && contentTouched ? true : old.edited };
  }
  // 位置 / 大小真的变了才写回模型、才置 anchorMoved（存盘时靠它决定要不要改写导入图的 drawing；和手动拖动一样）
  if (geo?.changed) next = { ...next, anchor: geo.anchor, anchorMoved: true };
  chartsRef.current[activeKey] = list.map((c) => (c.id === old.id ? next : c));
  setChartVersion((v) => v + 1);
  markUserEdited();
  const a = next.anchor ?? {};
  const nr = next.range ?? {};
  const st = next.style ?? {};
  return {
    id: next.id,
    title: next.title,
    kind: p.kind && built ? built.requestedKind : next.kind,
    // 改完之后的实际状态（模型据此核对，不必靠截图）
    state: {
      series: (next.series ?? []).map((x: any) => x?.name),
      stacked: next.grouping === "stacked", horizontal: !!next.horizontal, secondaryAxis: !!next.secondaryAxis,
      aggregate: next.aggregate ? next.aggregateFunc ?? "sum" : "off",
      style: { palette: st.palette, legend: st.legend, dataLabels: !!st.dataLabels, subtitle: st.subtitle ?? "" },
      seriesStyle: { smooth: (next.series ?? []).some((x: any) => x?.smooth), dashed: (next.series ?? []).some((x: any) => x?.dashed), area: (next.series ?? []).some((x: any) => x?.area) },
    },
    sheet: next.sheetName,
    range: Number.isFinite(Number(nr.startRow)) ? `${colLetter(Number(nr.startCol))}${Number(nr.startRow) + 1}:${colLetter(Number(nr.endCol))}${Number(nr.endRow) + 1}` : null,
    anchor: Number.isFinite(Number(a.col)) ? `${colLetter(Number(a.col))}${Number(a.row) + 1}` : null,
    anchorRow: Number.isFinite(Number(a.row)) ? Number(a.row) : 0,   // 0 基，给“切表 + 滚动到图”用
    anchorCol: Number.isFinite(Number(a.col)) ? Number(a.col) : 0,
    // 表上像素（导入的「从哪格到哪格」的图没有记大小，按格子量）。和 chart-create 的回执、chart-list 用同一套词
    ...chartSizePx(next.anchor, box),
    changed: applied,   // 只列真正生效的参数
    geometryChanged: !!geo?.changed,   // 位置 / 大小是不是真的变了（App 的包装据此先等图层重画，再滚动、量可见占比）
    ...(ignored.length ? { ignored } : {}),   // 传了、但 chart-update 不认识的参数：没有生效
    style: next.style,   // 旧字段，保留给已有的调用方；新的看 state
    hint: "已原地更新：id 不变，没有删除重建。" + (geo?.changed ? "位置 / 大小已改，以返回的 anchor、width、height 为准。" : "")
      + (geo?.notes ?? []).join("")
      + (ignored.length ? `这些参数 chart-update 不认识、没有生效：${ignored.join("、")}（可用参数见任务目录）。` : "")
      + "还要改就用同一个 id 继续调 task(chart-update)。",
  };
}

export function readChartFieldsWith(ctx: ChartWizardCtx, text: string, sourceName?: string, autoSelect = true) {
  const { setChartAggregate, setChartCategoryCol, setChartFields, setChartRangeObj, setChartRangeText, setChartValueCols, showToast } = ctx;

    const rg = parseA1Range(text);
    if (!rg) { showToast(t("chartWizard.rangeFormat")); return false; }
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const sheet = (sourceName ? wb?.getSheetByName?.(sourceName) : null) ?? wb?.getActiveSheet?.();
      const rng = sheet.getRange(rg.row, rg.col, rg.rows, rg.cols);
      // 用原始数值判断字段类型：带百分比 / 日期 / 时长格式的列也是数值列（显示文本判断不了）
      const values = rangeRawValues(rng);
      const display = rng.getDisplayValues?.() ?? values;
      const rows = values.length, cols = values[0]?.length ?? 0;
      // 和 buildChartModel 同一套标题行判定：选区上方是合并大标题时，字段名取真正的表头行
      const title = detectTitleRow(values);
      const titleStart = title.titleRow ? 1 : 0;
      const body = titleStart ? values.slice(1) : values;
      const bodyDisplay = titleStart ? display.slice(1) : display;
      const isText = (v: any) => v !== null && v !== undefined && v !== "" && !Number.isFinite(Number(v));
      const headerRow = body.length > 1 && body[0].some((v: any) => v !== null && v !== "") && body[0].every(isText);
      const dataStart = titleStart + (headerRow ? 1 : 0);
      const fields: ChartField[] = Array.from({ length: cols }, (_, c) => {
        const fallbackCol = tf("chartWizard.colField", { col: colLetter(rg.col + c) });
        const name = headerRow ? String(bodyDisplay[0]?.[c] ?? fallbackCol) : fallbackCol;
        const hasNumbers = Array.from({ length: rows - dataStart }, (_, r) => values[r + dataStart]?.[c]).some((v) => {
          if (typeof v === "number") return Number.isFinite(v);
          if (typeof v === "string" && v.trim() !== "") return Number.isFinite(Number(v.replace(/,/g, "")));
          return false;
        });
        // 日期格式的列能取到数值，但默认不当数值系列（画出来是序列号），和建图时的自动选列保持一致
        const numeric = hasNumbers && !isDateNumberFormat(columnNumberFormat(sheet, rg.row, rg.col, dataStart, rows, c));
        return { name, numeric };
      });
      const cat = fields.findIndex((f) => !f.numeric);
      const catIndex = cat >= 0 ? cat : null;
      const vals = fields.map((f, i) => f.numeric && i !== catIndex ? i : -1).filter((i) => i >= 0);
      setChartRangeObj(rg);
      setChartRangeText(text);
      setChartFields(fields);
      if (autoSelect) {
        const selected = vals.length ? vals : fields.map((_, i) => i).filter((i) => i !== catIndex);
        setChartCategoryCol(catIndex);
        setChartValueCols(selected);
        // 全是文本/分类值时聚合会自动降级为计数，直接开启聚合更符合预期
        if (catIndex != null && selected.length && selected.every((i) => !fields[i]?.numeric)) setChartAggregate(true);
      } else {
        setChartCategoryCol(null);
        setChartValueCols([]);
      }
      return true;
    } catch {
      showToast(t("chartWizard.readFailed"));
      return false;
    }
}

export function computeExpandedChartRangeWith(_ctx: ChartWizardCtx, ): string | null {

    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      const sel = sheet?.getSelection?.()?.getActiveRange?.();
      const data = sheet?.getDataRange?.();
      if (!sel || !data) return null;
      const values: any[][] = data.getValues?.() ?? [];
      const rows = values.length, cols = values[0]?.length ?? 0;
      if (!rows || !cols) return null;
      const dr = data.getRow?.() ?? 0, dc = data.getColumn?.() ?? 0;
      const empty = (v: any) => v === null || v === undefined || String(v).trim() === "";
      const anyInRow = (r: number, c0: number, c1: number) => {
        for (let c = Math.max(0, c0); c <= Math.min(cols - 1, c1); c++) if (!empty(values[r]?.[c])) return true;
        return false;
      };
      const anyInCol = (c: number, r0: number, r1: number) => {
        for (let r = Math.max(0, r0); r <= Math.min(rows - 1, r1); r++) if (!empty(values[r]?.[c])) return true;
        return false;
      };
      let r0 = Math.max(0, sel.getRow() - dr);
      let c0 = Math.max(0, sel.getColumn() - dc);
      let r1 = Math.min(rows - 1, r0 + Math.max(1, sel.getHeight?.() ?? 1) - 1);
      let c1 = Math.min(cols - 1, c0 + Math.max(1, sel.getWidth?.() ?? 1) - 1);
      if (!anyInRow(r0, c0, c1) && !anyInCol(c0, r0, r1)) { r0 = 0; c0 = 0; r1 = rows - 1; c1 = cols - 1; }
      let changed = true;
      while (changed) {
        changed = false;
        if (r0 > 0 && anyInRow(r0 - 1, c0, c1)) { r0--; changed = true; }
        if (r1 < rows - 1 && anyInRow(r1 + 1, c0, c1)) { r1++; changed = true; }
        if (c0 > 0 && anyInCol(c0 - 1, r0, r1)) { c0--; changed = true; }
        if (c1 < cols - 1 && anyInCol(c1 + 1, r0, r1)) { c1++; changed = true; }
      }
      return `${colLetter(dc + c0)}${dr + r0 + 1}:${colLetter(dc + c1)}${dr + r1 + 1}`;
    } catch { return null; }
}

export function insertChartWith(ctx: ChartWizardCtx, ) {
  const { activeKey, chartAggregate, chartCategoryCol, chartComboSwap, chartGrouping, chartHorizontal, chartKind, chartRangeObj, chartRangeText, chartSeparateSheet, chartSeriesLabels, chartSourceSheetName, chartStyle, chartTitle, chartValueCols, chartsRef, editingChartId, markUserEdited, placeChartAnchor, setChartVersion, setEditingChartId, setShowChart, showToast } = ctx;

    try {
      const rg = parseA1Range(chartRangeText);
      if (!rg) { showToast(t("chartWizard.rangeFormat")); return; }
      if (!chartRangeObj || rg.row !== chartRangeObj.row || rg.col !== chartRangeObj.col || rg.rows !== chartRangeObj.rows || rg.cols !== chartRangeObj.cols) {
        showToast(t("chartWizard.rangeChanged"));
        return;
      }
      const wb = (getAPI() as any).getActiveWorkbook();
      const sheet = (chartSourceSheetName ? wb?.getSheetByName?.(chartSourceSheetName) : null) ?? wb?.getActiveSheet?.();
      const model = buildChartModel(sheet, {
        kind: chartKind,
        grouping: chartKind === "line" && chartGrouping === "clustered" ? "standard" : chartGrouping,
        horizontal: chartKind === "bar" ? chartHorizontal : false,
        // 标题留空 = 用户没给标题：默认名（“图表”或标题行文字）由 buildChartModel 决定
        title: chartTitle.trim() || undefined,
        range: rg,
        categoryCol: chartCategoryCol,
        valueCols: chartKind === "combo" ? chartValueCols.slice(0, 2) : chartValueCols,
        aggregate: chartAggregate,
        secondaryAxis: chartKind === "combo" && chartValueCols.length > 1,
        comboSwap: chartKind === "combo" ? chartComboSwap : undefined,
      });
      if (!model) { showToast(t("chartWizard.needValueSeries")); return; }
      model.series = model.series.map((s, i) => chartSeriesLabels[i]?.trim() ? { ...s, name: chartSeriesLabels[i].trim() } : s);
      model.style = chartStyle();
      const view = visibleGridSize();
      // 新建（非编辑、非单独 Sheet）：避让同一张表上已有的图表；编辑时保留用户拖动的位置
      if (!editingChartId && !chartSeparateSheet) {
        const base = model.anchor ?? { col: rg.col + rg.cols + 1, row: rg.row, width: 480, height: 300 };
        // 大小按可视区域算（buildChartModel 里的 480×300 锚点在这里只当位置用，大小覆盖掉）
        const size = defaultChartSize(view.width, view.height, sheet.getZoom?.() ?? 1);
        model.anchor = placeChartAnchor(sheet, { col: Number(base.col), row: Number(base.row) }, size.width, size.height);
      }
      if (editingChartId) {
        const list = chartsRef.current[activeKey] ?? [];
        const old = list.find((c) => c.id === editingChartId);
        if (!old) { showToast(t("chartWizard.chartGone")); setShowChart(false); return; }
        let hostInfo = "";
        let targetSheet: any = null;
        if (chartSeparateSheet) {
          let name = t("chartWizard.chartSheetName");
          if (wb.getSheetByName?.(name)) { let i = 1; while (wb.getSheetByName?.(tf("chartWizard.chartSheetNameN", { n: i }))) i++; name = tf("chartWizard.chartSheetNameN", { n: i }); }
          targetSheet = wb.insertSheet?.(name);
          if (!targetSheet) { showToast(t("chartWizard.createChartSheetFailed")); return; }
          hostInfo = tf("chartWizard.sheetQuoted", { name });
        }
        const updated = {
          ...old, title: model.title, kind: model.kind, horizontal: model.horizontal,
          grouping: model.grouping, series: model.series, range: model.range, style: model.style,
          secondaryAxis: model.secondaryAxis,
          aggregateFunc: model.aggregateFunc,
          sourceSheetName: model.sourceSheetName,
          sourceSheetId: model.sourceSheetId ?? old.sourceSheetId,
          sheetId: targetSheet ? targetSheet.getSheetId?.() ?? old.sheetId : old.sheetId,
          sheetName: targetSheet ? targetSheet.getSheetName?.() ?? old.sheetName : old.sheetName,
          // 移到单独工作表：大小也按可视区域算（新表的缩放通常是 100%，仍按它的 getZoom 取）
          anchor: targetSheet ? { col: 0, row: 0, ...defaultChartSize(view.width, view.height, targetSheet.getZoom?.() ?? 1) } : old.anchor,
          edited: old.source === "imported" ? true : old.edited,
        };
        chartsRef.current[activeKey] = list.map((c) => c.id === editingChartId ? updated : c);
        if (targetSheet) {
          try { targetSheet.setActiveRange?.(targetSheet.getRange(0, 0)); } catch { /* ignore */ }
          wb.setActiveSheet?.(targetSheet);
        }
        setChartVersion((v) => v + 1);
        setShowChart(false);
        setEditingChartId(null);
        markUserEdited();
        showToast(hostInfo ? tf("chartWizard.chartMoved", { where: hostInfo }) : t("chartWizard.chartUpdated"));
        return;
      }
      let hostInfo = "";
      if (chartSeparateSheet && !editingChartId) {
        let name = t("chartWizard.chartSheetName");
        if (wb.getSheetByName?.(name)) { let i = 1; while (wb.getSheetByName?.(tf("chartWizard.chartSheetNameN", { n: i }))) i++; name = tf("chartWizard.chartSheetNameN", { n: i }); }
        const target = wb.insertSheet?.(name);
        if (!target) { showToast(t("chartWizard.createChartSheetFailed")); return; }
        model.sheetId = target.getSheetId?.() ?? model.sheetId;
        model.sheetName = name;
        // 放到单独工作表：大小按可视区域算（不再写死 720×420）
        const sz = defaultChartSize(view.width, view.height, target.getZoom?.() ?? 1);
        model.anchor = { col: 0, row: 0, width: sz.width, height: sz.height };
        try { target.setActiveRange?.(target.getRange(0, 0)); } catch { /* ignore */ }
        wb.setActiveSheet?.(target);
        hostInfo = tf("chartWizard.sheetQuoted", { name });
      }
      chartsRef.current[activeKey] = [...(chartsRef.current[activeKey] ?? []), model];
      setChartVersion((v) => v + 1);
      setShowChart(false);
      markUserEdited();
      showToast(hostInfo ? tf("chartWizard.chartInsertedAt", { where: hostInfo }) : tf("chartWizard.chartInsertedAtCell", { cell: `${colLetter(model.anchor.col)}${model.anchor.row + 1}` }));
    } catch {
      showToast(t("chartWizard.insertFailed"));
    }
}

export function openChartModalWith(ctx: ChartWizardCtx, ) {
  const { activeDocIsSparse, computeExpandedChartRange, readChartFields, setChartAggregate, setChartAxis2Decimals, setChartAxis2Format, setChartAxisDecimals, setChartAxisFormat, setChartAxisX, setChartAxisY, setChartAxisY2, setChartBarDataLabels, setChartBarLabelDecimals, setChartBarLabelFormat, setChartBarLabelPos, setChartCategoryCol, setChartComboSwap, setChartDataLabelPos, setChartDataLabels, setChartFields, setChartGrouping, setChartHorizontal, setChartKind, setChartLabelDecimals, setChartLabelFormat, setChartLegend, setChartLegendBorder, setChartLineDataLabels, setChartLineLabelDecimals, setChartLineLabelFormat, setChartLineLabelPos, setChartLinkFormat, setChartPalette, setChartRangeObj, setChartRangeText, setChartSeparateSheet, setChartSeriesLabels, setChartShowAxisTitles, setChartShowAxisX, setChartShowAxisXTitle, setChartShowAxisY, setChartShowAxisY2, setChartShowAxisY2Title, setChartShowAxisYTitle, setChartSourceSheetName, setChartSubtitle, setChartTab, setChartTitle, setChartValueCols, setEditingChartId, setShowChart, showToast } = ctx;

    if (activeDocIsSparse()) {
      showToast(t("chartWizard.sparseUnsupported"));
      return;
    }
    const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
    const rng = sheet?.getSelection?.()?.getActiveRange?.();
    if (!rng) { showToast(t("chartWizard.selectDataArea")); return; }
    setEditingChartId(null);
    setChartKind("bar");
    setChartGrouping("clustered");
    setChartHorizontal(false);
    // 标题留空 = 用户没给标题（输入框有 placeholder 兜底）；默认名“图表”由 buildChartModel 决定
    setChartTitle("");
    setChartSubtitle("");
    setChartSeriesLabels([]);
    setChartPalette("office");
    setChartLegend("right");
    setChartDataLabels(false);
    setChartDataLabelPos("top");
    setChartLabelDecimals(2);
    setChartLabelFormat("raw");
    setChartBarDataLabels(false);
    setChartBarLabelPos("top");
    setChartBarLabelDecimals(2);
    setChartBarLabelFormat("raw");
    setChartLineDataLabels(false);
    setChartLineLabelPos("top");
    setChartLineLabelDecimals(2);
    setChartLineLabelFormat("raw");
    setChartAxisFormat("raw");
    setChartAxisDecimals(2);
    setChartAxis2Format("raw");
    setChartAxis2Decimals(2);
    setChartShowAxisX(true);
    setChartShowAxisY(true);
    setChartShowAxisY2(true);
    setChartShowAxisTitles(true);
    setChartLinkFormat(true);
    setChartShowAxisXTitle(true);
    setChartShowAxisYTitle(true);
    setChartShowAxisY2Title(true);
    setChartLegendBorder(false);
    setChartTab("data");
    setChartAxisX("");
    setChartAxisY("");
    setChartAxisY2("");
    setChartComboSwap(false);
    setChartRangeText("");
    setChartRangeObj(null);
    setChartFields([]);
    setChartCategoryCol(null);
    setChartValueCols([]);
    setChartAggregate(true);
    setChartSeparateSheet(false);
    try {
      setChartSourceSheetName(sheet.getSheetName?.() ?? "");
      const vals = rng.getValues?.() ?? [];
      const rows = vals.length, cols = vals[0]?.length ?? 1;
      let text = `${colLetter(rng.getColumn())}${rng.getRow() + 1}:${colLetter(rng.getColumn() + cols - 1)}${rng.getRow() + rows}`;
      if ((rng.getHeight?.() ?? rows) === 1 && (rng.getWidth?.() ?? cols) === 1) {
        text = computeExpandedChartRange() ?? text;
      }
      readChartFields(text);
    } catch { /* ignore */ }
    setShowChart(true);
}

export function openEditChartWith(ctx: ChartWizardCtx, chart: any) {
  const { readChartFields, setChartAggregate, setChartAxis2Decimals, setChartAxis2Format, setChartAxisDecimals, setChartAxisFormat, setChartAxisX, setChartAxisY, setChartAxisY2, setChartBarDataLabels, setChartBarLabelDecimals, setChartBarLabelFormat, setChartBarLabelPos, setChartCategoryCol, setChartComboSwap, setChartDataLabelPos, setChartDataLabels, setChartGrouping, setChartHorizontal, setChartKind, setChartLabelDecimals, setChartLabelFormat, setChartLegend, setChartLegendBorder, setChartLineDataLabels, setChartLineLabelDecimals, setChartLineLabelFormat, setChartLineLabelPos, setChartLinkFormat, setChartPalette, setChartRangeText, setChartSeparateSheet, setChartSeriesLabels, setChartShowAxisTitles, setChartShowAxisX, setChartShowAxisXTitle, setChartShowAxisY, setChartShowAxisY2, setChartShowAxisY2Title, setChartShowAxisYTitle, setChartSourceSheetName, setChartSubtitle, setChartTab, setChartTitle, setChartValueCols, setEditingChartId, setShowChart } = ctx;

    setEditingChartId(chart.id);
    setChartKind(chart.kind);
    setChartGrouping(chart.grouping === "standard" ? "clustered" : chart.grouping || "clustered");
    setChartHorizontal(!!chart.horizontal);
    setChartTitle(chart.title || "");
    setChartSubtitle(chart.style?.subtitle ?? "");
    setChartSeriesLabels(chart.style?.seriesNames?.length ? [...chart.style.seriesNames] : (chart.series ?? []).map((x: any) => x.name || ""));
    setChartPalette((chart.style?.palette as any) ?? "office");
    setChartLegend((chart.style?.legend as any) ?? "right");
    setChartDataLabels(!!chart.style?.dataLabels);
    setChartDataLabelPos(chart.style?.dataLabelPosition ?? "top");
    setChartLabelDecimals(Number(chart.style?.dataLabelDecimals ?? 2));
    setChartLabelFormat(chart.style?.dataLabelFormat ?? "raw");
    setChartBarDataLabels(!!(chart.style?.barDataLabels ?? chart.style?.dataLabels));
    setChartBarLabelPos(chart.style?.barDataLabelPosition ?? chart.style?.dataLabelPosition ?? "top");
    setChartBarLabelDecimals(Number(chart.style?.barDataLabelDecimals ?? chart.style?.dataLabelDecimals ?? 2));
    setChartBarLabelFormat(chart.style?.barDataLabelFormat ?? chart.style?.dataLabelFormat ?? "raw");
    setChartLineDataLabels(!!(chart.style?.lineDataLabels ?? chart.style?.dataLabels));
    setChartLineLabelPos(chart.style?.lineDataLabelPosition ?? chart.style?.dataLabelPosition ?? "top");
    setChartLineLabelDecimals(Number(chart.style?.lineDataLabelDecimals ?? chart.style?.dataLabelDecimals ?? 2));
    setChartLineLabelFormat(chart.style?.lineDataLabelFormat ?? chart.style?.dataLabelFormat ?? "raw");
    setChartAxisFormat(chart.style?.axisFormat ?? "raw");
    setChartAxisDecimals(Number(chart.style?.axisDecimals ?? 2));
    setChartAxis2Format(chart.style?.axis2Format ?? "raw");
    setChartAxis2Decimals(Number(chart.style?.axis2Decimals ?? 2));
    setChartShowAxisX(chart.style?.showAxisXValues !== false);
    setChartShowAxisY(chart.style?.showAxisYValues !== false);
    setChartShowAxisY2(chart.style?.showAxisY2Values !== false);
    setChartShowAxisTitles(chart.style?.showAxisTitles !== false);
    setChartLinkFormat(chart.style?.linkLabelAxisFormat !== false);
    setChartShowAxisXTitle(chart.style?.showAxisXTitle !== false);
    setChartShowAxisYTitle(chart.style?.showAxisYTitle !== false);
    setChartShowAxisY2Title(chart.style?.showAxisY2Title !== false);
    setChartLegendBorder(!!chart.style?.legendBorder);
    setChartComboSwap(chart.kind === "combo" && (
      chart.series?.[0]?.axis === "secondary" || (chart.series?.[0]?.type === "line" && chart.series?.[1]?.type === "bar")
    ));
    setChartTab("data");
    setChartAggregate(!!chart.aggregate);
    setChartAxisX(chart.style?.axisX ?? "");
    setChartAxisY(chart.style?.axisY ?? "");
    setChartAxisY2(chart.style?.axisY2 ?? "");
    // 数据来源表：优先按 sourceSheetId 解析当前名字（记录万一过期也不至于读错表），没有 id 再用缓存的名字
    let srcName = chart.sourceSheetName || "";
    if (chart.sourceSheetId) {
      try {
        const srcSheet = (getAPI() as any).getActiveWorkbook()?.getSheetBySheetId?.(chart.sourceSheetId);
        if (srcSheet) srcName = String(srcSheet.getSheetName?.() ?? srcName);
      } catch { /* ignore */ }
    }
    setChartSourceSheetName(srcName);
    setChartSeparateSheet(false);
    const text = chart.range ? rangeText(chart.range) : "";
    if (text) readChartFields(text, srcName);
    else setChartRangeText("");
    if (chart.range) {
      setChartCategoryCol(chart.range.categoriesCol != null ? chart.range.categoriesCol - chart.range.startCol : null);
      const relCols = chart.range.valueCols.map((c: number) => c - chart.range.startCol);
      setChartValueCols(chart.kind === "combo" ? relCols.slice(0, 2) : relCols);
    }
    setShowChart(true);
}

  /** chart-collection 的回执（QA 01）：每个分支都带值返回，聊天层不能再收到 undefined */
export type CollectChartsResult =
  | { ok: true; collected: number; sheet: string; chartIds: string[] }
  | { ok: false; collected: 0; reason: "noWorkbook" | "noCharts" | "cancelled" | "replaceFailed" | "createFailed" | "error"; message?: string };

  /** 把所有图表复制到「图表集合」：按来源表从上到下，同表图表从左到右（async：覆盖已有集合要过应用内确认弹窗，⑨） */
export async function collectChartsWith(ctx: ChartWizardCtx, ): Promise<CollectChartsResult> {
  const { activeKey, chartsRef, markUserEdited, setChartVersion, showToast } = ctx;
  let target: any = null;   // 集合表建出来后如果走 catch，要先删掉，不留半张表

    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      if (!wb) return { ok: false, collected: 0, reason: "noWorkbook" };
      const collectionName = t("chartWizard.collectionName");
      const existing = wb.getSheetByName?.(collectionName);
      const existingId = existing?.getSheetId?.();
      const all = chartsRef.current[activeKey] ?? [];
      const sourceCharts = all.filter((c) => c.sheetId !== existingId);
      const sheets = (wb.getSheets?.() ?? []).filter((s: any) => s.getSheetId?.() !== existingId);

      const clones: any[] = [];
      let cursor = 1, section = 0;
      for (const sh of sheets) {
        const sid = sh.getSheetId?.();
        const list = sourceCharts
          .filter((c) => c.sheetId === sid)
          // anchor 缺失时不抛错（QA 01：首轮「只写了分节标题就崩」最可能是这里被 catch 吞掉）
          .sort((a, b) => (a.anchor?.col ?? 0) - (b.anchor?.col ?? 0) || (a.anchor?.row ?? 0) - (b.anchor?.row ?? 0));
        if (!list.length) continue;
        section++;
        const chartRow = cursor + 2;
        const rows = Math.ceil(list.length / 2);
        list.forEach((c, i) => {
          const clone = JSON.parse(JSON.stringify(c));
          clone.id = `collection-${Date.now().toString(36)}-${section}-${i}-${Math.random().toString(36).slice(2, 5)}`;
          clone.sheetId = "";
          clone.sheetName = collectionName;
          clone.sourceSheetName = c.sourceSheetName || sh.getSheetName?.() || "";
          clone.source = "created";
          clone.rawPath = undefined;
          clone.edited = undefined;
          clone.anchorMoved = undefined;
          clone.anchor = {
            col: 1 + (i % 2) * 5,
            row: chartRow + Math.floor(i / 2) * 14,
            width: 480, height: 300,
          };
          if (!clone.range) clone.aggregate = true;
          clones.push(clone);
        });
        cursor = chartRow + rows * 14;
      }
      if (!clones.length) { showToast(t("chartWizard.noChartsToCollect")); return { ok: false, collected: 0, reason: "noCharts" }; }
      if (existing && !(await appConfirm(t("chart.confirmReplaceCollection"), { danger: true }))) return { ok: false, collected: 0, reason: "cancelled" };
      if (existing && !wb.deleteSheet(existing)) {
        showToast(t("chartWizard.replaceCollectionFailed"));
        return { ok: false, collected: 0, reason: "replaceFailed", message: t("chartWizard.replaceCollectionFailed") };
      }
      target = wb.insertSheet?.(collectionName);
      if (!target) {
        showToast(t("chartWizard.createCollectionFailed"));
        return { ok: false, collected: 0, reason: "createFailed", message: t("chartWizard.createCollectionFailed") };
      }
      target.setHiddenGridlines?.(true);
      target.setColumnWidth?.(0, 40);
      target.setColumnWidth?.(1, 200);
      target.setRowHeight?.(0, 20);
      let titleRow = 1, no = 0;
      for (const sh of sheets) {
        const sid = sh.getSheetId?.();
        const list = sourceCharts
          .filter((c) => c.sheetId === sid)
          .sort((a, b) => (a.anchor?.col ?? 0) - (b.anchor?.col ?? 0) || (a.anchor?.row ?? 0) - (b.anchor?.row ?? 0));
        if (!list.length) continue;
        no++;
        target.getRange(titleRow, 1).setValue?.(`${no}. ${sh.getSheetName?.() ?? "Sheet"}`)
          .setFontWeight?.("bold").setFontSize?.(12).setBackgroundColor?.("#1f2937").setFontColor?.("#ffffff");
        target.setRowHeight?.(titleRow, 28);
        titleRow += 2 + Math.ceil(list.length / 2) * 14;
      }
      const tid = target.getSheetId?.() ?? "";
      for (const c of clones) c.sheetId = tid;
      chartsRef.current[activeKey] = [...sourceCharts, ...clones];
      setChartVersion((v) => v + 1);
      wb.setActiveSheet?.(target);
      markUserEdited();
      showToast(tf("chartWizard.collected", { n: clones.length, name: collectionName }));
      return { ok: true, collected: clones.length, sheet: collectionName, chartIds: clones.map((c: any) => c.id) };
    } catch (e: any) {
      showToast(t("chartWizard.collectFailed"));
      // 集合表已经建出来又失败：删掉半成品（删不掉也继续返回，别把异常再抛出去）
      try { if (target) (getAPI() as any).getActiveWorkbook()?.deleteSheet?.(target); } catch { /* ignore */ }
      return { ok: false, collected: 0, reason: "error", message: e?.message ?? String(e) };
    }
}

export function onOpenSummaryWith(ctx: ChartWizardCtx, ) {
  const { activeDocIsSparse, activeKeyRef, docsRef, ensureSummarySelection, setNativeSummary, setShowSummary, setSumCfg, setSummaryFieldTypes, setSummaryFieldsState, setSummaryHeaderLooksData, setSummarySourceData, setTypeOverrides, showToast, sparseRef } = ctx;

    if (activeDocIsSparse()) {
      const doc = docsRef.current.find((x) => x.key === activeKeyRef.current);
      const ctx = doc ? sparseRef.current[doc.key] : null;
      if (!doc?.sparse || !ctx?.headers) { showToast(t("chartWizard.scrollHeaderFirst")); return; }
      setNativeSummary({ headers: ctx.headers, path: ctx.path, sheet: ctx.sheet, sourceName: doc.name });
      return;
    }
    if (!ensureSummarySelection()) { showToast(t("chartWizard.noSummaryArea")); return; }
    const info = summaryFields();
    if (!info) { showToast(t("chartWizard.selectHeaderArea")); return; }
    setSummaryFieldsState(info.headers);
    setSummarySourceData([]);
    let typeFlags: boolean[] = [];
    let firstRowLooksLikeData = false;
    try {
      const api = getAPI() as any;
      const sheet = api.getActiveWorkbook().getActiveSheet();
      const sel = sheet.getSelection();
      const range = sel?.getActiveRangeList?.()?.getRanges?.()?.[0] ?? sel?.getActiveRange?.();
      const values = range?.getValues?.();
      if (Array.isArray(values)) setSummarySourceData(values);
      // 和 summaryFields() 同一套标题行判定：合并大标题行不算表头
      const titleSkip = Array.isArray(values) && detectTitleRow(values).titleRow ? 1 : 0;
      // 表头行不像表头时（大多是数字/日期）提示用户，避免把数据行当字段名
      if (Array.isArray(values) && values.length > 1) {
        const rawOf = (c: any) => (c && typeof c === "object" ? c.v : c);
        const first = (values[titleSkip] ?? []).map(rawOf).filter((v: any) => v !== null && v !== undefined && String(v).trim() !== "");
        if (first.length) {
          const numericLike = first.filter((v: any) => {
            if (typeof v === "number") return true;
            const t = String(v).trim();
            return !!t && !isNaN(Number(t.replace(/[,%¥$€£\s]/g, "")));
          }).length;
          firstRowLooksLikeData = numericLike >= Math.max(1, Math.ceil(first.length / 2));
        }
      }
      if (Array.isArray(values) && values.length > 1) {
        const body = values.slice(1 + titleSkip);
        const isNumericCell = (v: any): boolean => {
          if (typeof v === "number") {
            // 年月（YYYYMM）/日期（YYYYMMDD）整数视为分类/期间，不是数值
            if (Number.isInteger(v)) {
              const s6 = String(v);
              if (/^(19|20|21)\d{2}(0[1-9]|1[0-2])$/.test(s6)) return false;
              if (/^(19|20|21)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(s6)) return false;
            }
            return true;
          }
          if (typeof v !== "string") return false;
          const t = v.trim();
          if (!t) return false;
          // 纯整数编号（如 202601、订单号）视为文本
          if (/^-?\d+$/.test(t)) return false;
          // 带小数点 / 千分位 / 百分号 / 货币符号的数字字符串视为数值
          if (/^-?[\d,]+(\.\d+)?%?$/.test(t)) return true;
          if (/^[-+]?[¥$€£]?\s*-?[\d,]+(\.\d+)?%?$/.test(t)) return true;
          return false;
        };
        typeFlags = info.headers.map((_, c) => {
          let nums = 0, nonEmpty = 0;
          for (const row of body) {
            const v = row[c]?.v ?? row[c];
            if (v === null || v === undefined || v === "") continue;
            nonEmpty++;
            if (isNumericCell(v)) nums++;
          }
          return nonEmpty > 0 && nums / nonEmpty >= 0.8;
        });
      }
    } catch { /* ignore */ }
    setSummaryFieldTypes(typeFlags);
    setSummaryHeaderLooksData(firstRowLooksLikeData);
    setTypeOverrides({});
    setSumCfg((prev) => ({
      ...prev,
      rowFields: [],
      colFields: [],
      values: [],
      unit: "yuan", decimals: 2, split: false,
    }));
    setShowSummary(true);
}

export async function insertQueryResultWith(ctx: ChartWizardCtx, columns: string[], rows: any[][], opts: InsertOptions): Promise<string> {
  const { dirtyRef, setDirty, setStatus, showToast } = ctx;

    const wb = (getAPI() as any).getActiveWorkbook?.();
    if (!wb) throw new Error(t("chartWizard.noActiveWorkbook"));
    let target: any = null;
    let row = 0;
    let col = 0;
    let name = "";
    if (opts.mode === "newSheet") {
      name = t("chartWizard.querySheetName");
      if (wb.getSheetByName?.(name)) {
        let i = 1;
        while (wb.getSheetByName?.(tf("chartWizard.querySheetNameN", { n: i }))) i++;
        name = tf("chartWizard.querySheetNameN", { n: i });
      }
      target = wb.insertSheet?.(name);
      if (!target) throw new Error(t("chartWizard.createQuerySheetFailed"));
    } else {
      const pos = parseA1Range(opts.cell);
      if (!pos) throw new Error(t("chartWizard.invalidCell"));
      target = wb.getActiveSheet?.();
      if (!target) throw new Error(t("chartWizard.noActiveSheet"));
      row = pos.row;
      col = pos.col;
      name = target.getSheetName?.() ?? t("chartWizard.currentSheetName");
    }
    const table = opts.includeHeader ? [columns, ...rows] : rows;
    // 不能写 Math.max(...table.map(...))：查询结果行数一大就会撑爆调用栈
    let width = columns.length;
    for (const r of table) if (r.length > width) width = r.length;
    if (!table.length || width < 1) throw new Error(t("chartWizard.noDataToWrite"));
    const padded = table.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? null));
    target.getRange(row, col, padded.length, width).setValues(padded);
    if (opts.includeHeader) {
      const head = target.getRange(row, col, 1, width);
      head.setFontWeight("bold").setBackgroundColor("#1f2937").setFontColor("#ffffff");
      if (opts.mode === "newSheet") target.setFrozenRows?.(1);
    }
    // 简单格式化：按前 200 行内容估算列宽，数字列右对齐
    for (let c = 0; c < width; c++) {
      let maxLen = String(columns[c] ?? "").length;
      let allNumeric = rows.length > 0;
      for (let r = 0; r < Math.min(rows.length, 200); r++) {
        const v = rows[r]?.[c];
        if (v === null || v === undefined || v === "") continue;
        const s = String(v);
        maxLen = Math.max(maxLen, s.length);
        if (!/^-?\d+(\.\d+)?$/.test(s.trim())) allNumeric = false;
      }
      target.setColumnWidth?.(col + c, Math.min(260, Math.max(72, maxLen * 7 + 18)));
      if (allNumeric && rows.length) {
        try { target.getRange(row + (opts.includeHeader ? 1 : 0), col + c, rows.length, 1).setNumberFormat("#,##0.00"); } catch { /* ignore */ }
      }
    }
    if (opts.mode === "newSheet") target.setFrozenRows?.(1);
    wb.setActiveSheet?.(target);
    try { target.setActiveRange?.(target.getRange(row, col, Math.min(padded.length, 200), width)); } catch { /* ignore */ }
    dirtyRef.current = true; setDirty(true); setStatus(t("common.unsaved"));
    showToast(opts.mode === "newSheet" ? tf("chartWizard.savedTo", { name }) : tf("chartWizard.writtenTo", { name, cell: opts.cell }));
    return name;
}

export function openDataQueryWith(ctx: ChartWizardCtx, ) {
  const { insertQueryResult, setDataQuery, showToast } = ctx;

    try {
      const wb = (getAPI() as any).getActiveWorkbook?.();
      const sheet = wb?.getActiveSheet?.();
      if (!sheet || !wb) { showToast(t("chartWizard.noActiveSheet")); return; }
      const sel = sheet.getSelection?.();
      let rng = sel?.getActiveRangeList?.()?.getRanges?.()?.[0] ?? sel?.getActiveRange?.();
      if (!rng || (rng.getHeight?.() ?? 1) < 2) {
        // 大表不要 getDataRange（可能构造百万行 Range）；用 lastRow/lastColumn 的轻量边界
        const lastRow = Number(sheet.getLastRow?.() ?? -1);
        const lastCol = Number(sheet.getLastColumn?.() ?? -1);
        if (lastRow >= 1 && lastCol >= 0) rng = sheet.getRange(0, 0, lastRow + 1, lastCol + 1);
      }
      if (!rng) { showToast(t("chartWizard.selectHeaderData")); return; }
      const row0 = Number(rng.getRow?.() ?? 0);
      const col0 = Number(rng.getColumn?.() ?? 0);
      const rows = Number(rng.getHeight?.() ?? 0);
      const cols = Number(rng.getWidth?.() ?? 0);
      if (rows < 2 || cols < 1) { showToast(t("chartWizard.selectionTooSmall")); return; }
      const headers = sheet.getRange(row0, col0, 1, cols).getValues()[0] ?? [];
      const totalRows = rows - 1;
      const getChunk = async (start: number, count: number) => {
        const values = sheet.getRange(row0 + 1 + start, col0, count, cols).getValues();
        return Array.isArray(values) ? values : [];
      };
      const activeSheetId = String(sheet.getSheetId?.() ?? "");
      const sheets = (wb.getSheets?.() ?? []).filter((s: any) => Number(s.getHiddenState?.() ?? 0) === 0).map((s: any) => ({
        // 用 name 作为稳定 key：不同 Univer 版本 getSheetId 可能返回空/数字，空 id 会让点击全部失效
        id: String(s.getSheetName?.() ?? s.getSheetId?.() ?? ""),
        name: String(s.getSheetName?.() ?? ""),
        active: String(s.getSheetId?.() ?? "") === activeSheetId || s.getSheetName?.() === sheet.getSheetName?.(),
      }));
      const getSheetPreview = async (id: string, name: string) => {
        const sh = wb.getSheetByName?.(id) ?? wb.getSheetByName?.(name) ?? wb.getSheetBySheetId?.(id);
        if (!sh) return { rows: [], totalRows: 0, totalCols: 0 };
        const lastRow = Number(sh.getLastRow?.() ?? -1);
        const lastCol = Number(sh.getLastColumn?.() ?? -1);
        const totalRows = Math.max(0, lastRow + 1);
        const totalCols = Math.max(0, lastCol + 1);
        if (!totalRows || !totalCols) return { rows: [], totalRows, totalCols };
        const rows = sh.getRange(0, 0, Math.min(10, totalRows), Math.min(14, totalCols)).getValues();
        return { rows: Array.isArray(rows) ? rows : [], totalRows, totalCols };
      };
      setDataQuery({
        headers, totalRows, getChunk, sheets, getSheetPreview, onInsert: insertQueryResult,
        sourceSheetName: String(sheet.getSheetName?.() ?? t("chartWizard.currentSelection")),
      });
    } catch (e: any) {
      showToast(tf("chartWizard.openDataWindowFailed", { msg: e?.message ?? e }));
    }
}

/** 生成汇总表（async：列数超 20 要过应用内确认弹窗，⑨ 同类调用点） */
export async function onBuildSummaryWith(ctx: ChartWizardCtx, ) {
  const { dirtyRef, setDirty, setShowSummary, setStatus, showToast, sumCfg, summaryColEstimate } = ctx;

    try {
      if (!sumCfg.rowFields.length) { showToast(t("chartWizard.selectRowField")); return; }
      if (!sumCfg.values.length) { showToast(t("chartWizard.selectValueField")); return; }
      if (summaryColEstimate > 50) {
        showToast(t("chartWizard.tooManyCols"));
        return;
      }
      if (summaryColEstimate > 20) {
        if (!(await appConfirm(tf("chartWizard.tooManyColsConfirm", { n: summaryColEstimate })))) return;
      }
      const r: SummaryResult = buildSummary({
        rowFields: sumCfg.rowFields,
        colFields: sumCfg.colFields,
        values: sumCfg.values,
        unit: sumCfg.unit,
        decimals: sumCfg.decimals,
        split: sumCfg.split,
      });
      dirtyRef.current = true; setDirty(true); setStatus(t("common.unsaved"));
      setShowSummary(false);
      showToast(tf("chartWizard.summaryCreated", { sheets: r.sheets.length > 1 ? tf("chartWizard.summarySheetsN", { n: r.sheets.length }) : t("chartWizard.summarySheet"), rows: r.rowKeys, cols: r.colKeys || 1, n: r.rows }));
    } catch (e: any) {
      showToast(e?.message ?? String(e));
    }
}
