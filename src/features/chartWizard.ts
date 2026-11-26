import type { Dispatch, RefObject, SetStateAction } from "react";
import { getAPI } from "../univer";
import { CHART_PALETTES } from "../chartView";
import { buildChartModel, columnNumberFormat, detectTitleRow, isDateNumberFormat, rangeRawValues, type ChartStyle, type ChartValueFormat } from "../charts";
import { buildSummary, summaryFields, type Agg, type SummaryResult } from "../summary";
import { type InsertOptions } from "../DataQueryModal";
import { colLetter, expandWholeRange, parseA1Range, parseColSpan, rangeText, type ChartField, type Doc } from "../appHelpers";

type SparseDoc = { path: string; sheet: string; rows: number; cols: number; loading: boolean; loaded?: { row: number; col: number; rows: number; cols: number }; original?: (string | null)[][]; journal: Map<string, string | null>; headers?: (string | null)[]; wheelRow?: number; wheelCol?: number; wheelMoved?: boolean };
type NativeSummaryState = { headers: (string | null)[]; path: string; sheet: string; sourceName: string };
type DataQueryState = { headers: any[]; totalRows: number; getChunk: (start: number, count: number) => Promise<any[][]>; sourceSheetName: string; sheets: { id: string; name: string; active?: boolean }[]; getSheetPreview: (id: string, name: string) => Promise<{ rows: any[][]; totalRows: number; totalCols: number }>; onInsert: (columns: string[], rows: any[][], opts: InsertOptions) => Promise<string | void> };
type SumCfg = { rowFields: number[]; colFields: number[]; values: { field: number; agg: Agg }[]; unit: "yuan" | "wan" | "yi"; decimals: number; split: boolean };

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

  /** 新图表的锚点：先放数据区右侧；不压这张表上任何有内容的格子（图浮在单元格上面，压住了就看不见），
   *  也不压同一张表上已有的图表（含用户拖过的位置）。同一列被占就往下排，下方排不开再往右挪一列。
   *  避免连续建图时后一张盖住前一张，也避免盖住数据区右边的别处数据。 */
export function placeChartAnchorWith(ctx: ChartWizardCtx, sheet: any, base: { col: number; row: number }, width: number, height: number) {
  const { activeKeyRef, chartsRef } = ctx;

    const sid = String(sheet?.getSheetId?.() ?? "");
    const spanRows = (startRow: number, h: number) => {
      let rows = 1, acc = 0;
      while (acc < h && rows < 500) {
        try { acc += Number(sheet.getRowHeight(startRow + rows - 1) ?? 24); } catch { acc += 24; }
        rows++;
      }
      return Math.max(1, rows - 1);
    };
    const spanCols = (startCol: number, w: number) => {
      let cols = 1, acc = 0;
      while (acc < w && cols < 200) {
        try { acc += Number(sheet.getColumnWidth(startCol + cols - 1) ?? 88); } catch { acc += 88; }
        cols++;
      }
      return Math.max(1, cols - 1);
    };
    // 这块矩形里有没有有内容的格子（只读这一小块，大表也不慢）
    const occupied = (c0: number, r0: number, c1: number, r1: number) => {
      try {
        const vals = sheet.getRange(r0, c0, r1 - r0 + 1, c1 - c0 + 1).getValues?.() ?? [];
        for (const row of vals) for (const cell of row ?? []) {
          const raw = cell && typeof cell === "object" ? cell.v : cell;
          if (raw !== null && raw !== undefined && raw !== "") return true;
        }
      } catch { /* 读不到就当空的 */ }
      return false;
    };
    const rects = (chartsRef.current[activeKeyRef.current] ?? [])
      .filter((c: any) => !c?.sheetId || c.sheetId === sid)
      .map((c: any) => {
        const a = c?.anchor;
        if (!a || !Number.isFinite(Number(a.col)) || !Number.isFinite(Number(a.row))) return null;
        const c0 = Math.max(0, Number(a.col)), r0 = Math.max(0, Number(a.row));
        const w = Math.max(120, Number(a.width ?? 420)), h = Math.max(80, Number(a.height ?? 260));
        return { c0, r0, c1: c0 + spanCols(c0, w) - 1, r1: r0 + spanRows(r0, h) - 1 };
      })
      .filter(Boolean) as { c0: number; r0: number; c1: number; r1: number }[];
    const hitOf = (c0: number, r0: number, c1: number, r1: number) =>
      rects.find((r) => c0 <= r.c1 && r.c0 <= c1 && r0 <= r.r1 && r.r0 <= r1) ?? null;
    let col = Math.max(0, base.col), row = Math.max(0, base.row);
    const maxBottom = Math.max(row + 400, Number(sheet?.getLastRow?.() ?? 0) + 50);
    for (let i = 0; i < 400; i++) {
      const c1 = col + spanCols(col, width) - 1;
      const r1 = row + spanRows(row, height) - 1;
      const hit = hitOf(col, row, c1, r1);
      if (hit) {
        const below = hit.r1 + 1;
        if (below + spanRows(below, height) - 1 <= maxBottom) { row = Math.max(row, below); continue; }
        col = Math.max(col, hit.c1 + 1); // 下方放不下：往右挪
        row = Math.max(0, base.row);
        continue;
      }
      if (occupied(col, row, c1, r1)) {
        // 这块有数据。两个候选位置：往下（这一列下方的空档）、往右（越过图所占那几行里的数据）；取离原位近的
        const hRows = r1 - row + 1;
        let below: number | null = null;
        for (let r = row + hRows; r + hRows - 1 <= maxBottom; r += hRows) {
          const rr1 = r + spanRows(r, height) - 1;
          if (!hitOf(col, r, c1, rr1) && !occupied(col, r, c1, rr1)) { below = r; break; }
        }
        let right: number | null = null;
        // 从紧挨着的下一列开始找（不是从图的右边缘之外）：右边只有一小块数据时，图落在它旁边，而不是掉到下面很远
        for (let cc = col + 1; cc < col + 200; cc++) {
          const cc1 = cc + spanCols(cc, width) - 1;
          if (!hitOf(cc, row, cc1, r1) && !occupied(cc, row, cc1, r1)) { right = cc; break; }
        }
        const dBelow = below === null ? Infinity : (below - row) * 24;
        const dRight = right === null ? Infinity : (right - col) * 88;
        if (dBelow === Infinity && dRight === Infinity) break;
        if (dRight <= dBelow) { col = right as number; row = Math.max(0, base.row); continue; }
        row = below as number;
        continue;
      }
      return { col, row, width, height };
    }
    return { col, row, width, height };
  }

  /** 图表任务：直接构建图表模型并加入当前工作簿（不经过 UI 弹窗） */
export function aiCreateChartWith(ctx: ChartWizardCtx, params: any) {
  const { activeKey, chartsRef, markUserEdited, placeChartAnchor, setChartVersion } = ctx;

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
    const model = buildChartModel(sheet, {
      kind: kind as any,
      grouping,
      horizontal: kind === "bar" ? !!params.horizontal : false,
      // 标题留空 = 用户没给标题：默认名（“图表”或标题行文字）由 buildChartModel 决定
      title: params.title ? String(params.title) : undefined,
      range: rg,
      categoryCol,
      valueCols,
      aggregate: params.aggregate ?? "sum",
      secondaryAxis: !!params.secondaryAxis,
    } as any);
    if (!model) throw new Error(`没有可用的数值系列：当前区域有 ${availableCols()}${headerHint()}；可以指定 valueCols（列名/列字母/序号），或省略让它自动选数值列`);
    model.style = {
      palette: String(params.palette || "office"),
      legend: (params.legend as any) ?? "right",
      dataLabels: !!params.dataLabels,
      subtitle: params.subtitle ? String(params.subtitle) : undefined,
    };
    if (params.smooth || params.dashed || params.area) {
      for (const s of model.series) {
        if (params.smooth) s.smooth = true;
        if (params.dashed) s.dashed = true;
        if (params.area) s.area = true;
      }
    }
    if (params.secondaryAxis) model.secondaryAxis = true;
    model.sheetId = sheet.getSheetId?.() ?? model.sheetId;
    model.sheetName = sheet.getSheetName?.() ?? model.sheetName;
    // 图的大小（和界面里新建的图一致）
    const CHART_W = 720, CHART_H = 420;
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

export function readChartFieldsWith(ctx: ChartWizardCtx, text: string, sourceName?: string, autoSelect = true) {
  const { setChartAggregate, setChartCategoryCol, setChartFields, setChartRangeObj, setChartRangeText, setChartValueCols, showToast } = ctx;

    const rg = parseA1Range(text);
    if (!rg) { showToast("数据范围格式应为 A1:C5"); return false; }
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
        const name = headerRow ? String(bodyDisplay[0]?.[c] ?? `第${colLetter(rg.col + c)}列`) : `第${colLetter(rg.col + c)}列`;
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
      showToast("读取数据区失败");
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
      if (!rg) { showToast("数据范围格式应为 A1:C5"); return; }
      if (!chartRangeObj || rg.row !== chartRangeObj.row || rg.col !== chartRangeObj.col || rg.rows !== chartRangeObj.rows || rg.cols !== chartRangeObj.cols) {
        showToast("数据范围已修改，请先点「读取」");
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
      if (!model) { showToast("请至少选择一个数值系列"); return; }
      model.series = model.series.map((s, i) => chartSeriesLabels[i]?.trim() ? { ...s, name: chartSeriesLabels[i].trim() } : s);
      model.style = chartStyle();
      // 新建（非编辑、非单独 Sheet）：避让同一张表上已有的图表；编辑时保留用户拖动的位置
      if (!editingChartId && !chartSeparateSheet) {
        const base = model.anchor ?? { col: rg.col + rg.cols + 1, row: rg.row, width: 480, height: 300 };
        model.anchor = placeChartAnchor(sheet, { col: Number(base.col), row: Number(base.row) }, Number(base.width ?? 480), Number(base.height ?? 300));
      }
      if (editingChartId) {
        const list = chartsRef.current[activeKey] ?? [];
        const old = list.find((c) => c.id === editingChartId);
        if (!old) { showToast("图表已不存在"); setShowChart(false); return; }
        let hostInfo = "";
        let targetSheet: any = null;
        if (chartSeparateSheet) {
          let name = "图表";
          if (wb.getSheetByName?.(name)) { let i = 1; while (wb.getSheetByName?.(`图表_${i}`)) i++; name = `图表_${i}`; }
          targetSheet = wb.insertSheet?.(name);
          if (!targetSheet) { showToast("创建图表 Sheet 失败"); return; }
          hostInfo = `「${name}」`;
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
          anchor: targetSheet ? { col: 0, row: 0, width: 720, height: 420 } : old.anchor,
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
        showToast(hostInfo ? `图表已移到${hostInfo}` : "已更新图表");
        return;
      }
      let hostInfo = "";
      if (chartSeparateSheet && !editingChartId) {
        let name = "图表";
        if (wb.getSheetByName?.(name)) { let i = 1; while (wb.getSheetByName?.(`图表_${i}`)) i++; name = `图表_${i}`; }
        const target = wb.insertSheet?.(name);
        if (!target) { showToast("创建图表 Sheet 失败"); return; }
        model.sheetId = target.getSheetId?.() ?? model.sheetId;
        model.sheetName = name;
        model.anchor = { col: 0, row: 0, width: 720, height: 420 };
        try { target.setActiveRange?.(target.getRange(0, 0)); } catch { /* ignore */ }
        wb.setActiveSheet?.(target);
        hostInfo = `「${name}」`;
      }
      chartsRef.current[activeKey] = [...(chartsRef.current[activeKey] ?? []), model];
      setChartVersion((v) => v + 1);
      setShowChart(false);
      markUserEdited();
      showToast(hostInfo ? `已在${hostInfo}插入图表` : `已插入图表（${colLetter(model.anchor.col)}${model.anchor.row + 1}）`);
    } catch {
      showToast("插入图表失败");
    }
}

export function openChartModalWith(ctx: ChartWizardCtx, ) {
  const { activeDocIsSparse, computeExpandedChartRange, readChartFields, setChartAggregate, setChartAxis2Decimals, setChartAxis2Format, setChartAxisDecimals, setChartAxisFormat, setChartAxisX, setChartAxisY, setChartAxisY2, setChartBarDataLabels, setChartBarLabelDecimals, setChartBarLabelFormat, setChartBarLabelPos, setChartCategoryCol, setChartComboSwap, setChartDataLabelPos, setChartDataLabels, setChartFields, setChartGrouping, setChartHorizontal, setChartKind, setChartLabelDecimals, setChartLabelFormat, setChartLegend, setChartLegendBorder, setChartLineDataLabels, setChartLineLabelDecimals, setChartLineLabelFormat, setChartLineLabelPos, setChartLinkFormat, setChartPalette, setChartRangeObj, setChartRangeText, setChartSeparateSheet, setChartSeriesLabels, setChartShowAxisTitles, setChartShowAxisX, setChartShowAxisXTitle, setChartShowAxisY, setChartShowAxisY2, setChartShowAxisY2Title, setChartShowAxisYTitle, setChartSourceSheetName, setChartSubtitle, setChartTab, setChartTitle, setChartValueCols, setEditingChartId, setShowChart, showToast } = ctx;

    if (activeDocIsSparse()) {
      showToast("稀疏模式暂不支持图表：图表需要完整数据范围；大文件图表应走原生计算");
      return;
    }
    const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
    const rng = sheet?.getSelection?.()?.getActiveRange?.();
    if (!rng) { showToast("请先选中数据区"); return; }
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

  /** 把所有图表复制到「图表集合」：按来源表从上到下，同表图表从左到右 */
export function collectChartsWith(ctx: ChartWizardCtx, ) {
  const { activeKey, chartsRef, markUserEdited, setChartVersion, showToast } = ctx;

    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      if (!wb) return;
      const collectionName = "图表集合";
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
          .sort((a, b) => (a.anchor.col - b.anchor.col) || (a.anchor.row - b.anchor.row));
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
      if (!clones.length) { showToast("当前工作簿没有可整理的图表"); return; }
      if (existing && !wb.deleteSheet(existing)) { showToast("替换「图表集合」失败"); return; }
      const target = wb.insertSheet?.(collectionName);
      if (!target) { showToast("创建「图表集合」失败"); return; }
      target.setHiddenGridlines?.(true);
      target.setColumnWidth?.(0, 40);
      target.setColumnWidth?.(1, 200);
      target.setRowHeight?.(0, 20);
      let titleRow = 1, no = 0;
      for (const sh of sheets) {
        const sid = sh.getSheetId?.();
        const list = sourceCharts
          .filter((c) => c.sheetId === sid)
          .sort((a, b) => (a.anchor.col - b.anchor.col) || (a.anchor.row - b.anchor.row));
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
      showToast(`已整理 ${clones.length} 个图表到「${collectionName}」`);
    } catch {
      showToast("整理图表失败");
    }
}

export function onOpenSummaryWith(ctx: ChartWizardCtx, ) {
  const { activeDocIsSparse, activeKeyRef, docsRef, ensureSummarySelection, setNativeSummary, setShowSummary, setSumCfg, setSummaryFieldTypes, setSummaryFieldsState, setSummaryHeaderLooksData, setSummarySourceData, setTypeOverrides, showToast, sparseRef } = ctx;

    if (activeDocIsSparse()) {
      const doc = docsRef.current.find((x) => x.key === activeKeyRef.current);
      const ctx = doc ? sparseRef.current[doc.key] : null;
      if (!doc?.sparse || !ctx?.headers) { showToast("请先滚动加载表头，再打开汇总"); return; }
      setNativeSummary({ headers: ctx.headers, path: ctx.path, sheet: ctx.sheet, sourceName: doc.name });
      return;
    }
    if (!ensureSummarySelection()) { showToast("当前没有可汇总的数据区域"); return; }
    const info = summaryFields();
    if (!info) { showToast("请先选中数据区域（第一行是表头）"); return; }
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
    if (!wb) throw new Error("没有活动工作簿");
    let target: any = null;
    let row = 0;
    let col = 0;
    let name = "";
    if (opts.mode === "newSheet") {
      name = "查询";
      if (wb.getSheetByName?.(name)) {
        let i = 1;
        while (wb.getSheetByName?.(`查询_${i}`)) i++;
        name = `查询_${i}`;
      }
      target = wb.insertSheet?.(name);
      if (!target) throw new Error("创建查询工作表失败");
    } else {
      const pos = parseA1Range(opts.cell);
      if (!pos) throw new Error("单元格格式无效，请使用 A1 形式");
      target = wb.getActiveSheet?.();
      if (!target) throw new Error("没有活动工作表");
      row = pos.row;
      col = pos.col;
      name = target.getSheetName?.() ?? "当前工作表";
    }
    const table = opts.includeHeader ? [columns, ...rows] : rows;
    const width = Math.max(columns.length, ...table.map((r) => r.length));
    if (!table.length || width < 1) throw new Error("没有可写入的数据");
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
    dirtyRef.current = true; setDirty(true); setStatus("未保存");
    showToast(opts.mode === "newSheet" ? `已保存到「${name}」` : `已写入 ${name}!${opts.cell}`);
    return name;
}

export function openDataQueryWith(ctx: ChartWizardCtx, ) {
  const { insertQueryResult, setDataQuery, showToast } = ctx;

    try {
      const wb = (getAPI() as any).getActiveWorkbook?.();
      const sheet = wb?.getActiveSheet?.();
      if (!sheet || !wb) { showToast("没有活动工作表"); return; }
      const sel = sheet.getSelection?.();
      let rng = sel?.getActiveRangeList?.()?.getRanges?.()?.[0] ?? sel?.getActiveRange?.();
      if (!rng || (rng.getHeight?.() ?? 1) < 2) {
        // 大表不要 getDataRange（可能构造百万行 Range）；用 lastRow/lastColumn 的轻量边界
        const lastRow = Number(sheet.getLastRow?.() ?? -1);
        const lastCol = Number(sheet.getLastColumn?.() ?? -1);
        if (lastRow >= 1 && lastCol >= 0) rng = sheet.getRange(0, 0, lastRow + 1, lastCol + 1);
      }
      if (!rng) { showToast("请先选中包含表头的数据区"); return; }
      const row0 = Number(rng.getRow?.() ?? 0);
      const col0 = Number(rng.getColumn?.() ?? 0);
      const rows = Number(rng.getHeight?.() ?? 0);
      const cols = Number(rng.getWidth?.() ?? 0);
      if (rows < 2 || cols < 1) { showToast("选区太小：至少需要表头和一行数据"); return; }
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
        sourceSheetName: String(sheet.getSheetName?.() ?? "当前选区"),
      });
    } catch (e: any) {
      showToast("打开数据窗口失败：" + (e?.message ?? e));
    }
}

export function onBuildSummaryWith(ctx: ChartWizardCtx, ) {
  const { dirtyRef, setDirty, setShowSummary, setStatus, showToast, sumCfg, summaryColEstimate } = ctx;

    try {
      if (!sumCfg.rowFields.length) { showToast("请先选择行字段"); return; }
      if (!sumCfg.values.length) { showToast("请至少选择一个值字段"); return; }
      if (summaryColEstimate > 50) {
        showToast("预计输出超过 50 列，生成会中止；请减少列字段");
        return;
      }
      if (summaryColEstimate > 20) {
        if (!window.confirm(`预计输出 ${summaryColEstimate} 列，可能选错了列字段。仍要生成吗？`)) return;
      }
      const r: SummaryResult = buildSummary({
        rowFields: sumCfg.rowFields,
        colFields: sumCfg.colFields,
        values: sumCfg.values,
        unit: sumCfg.unit,
        decimals: sumCfg.decimals,
        split: sumCfg.split,
      });
      dirtyRef.current = true; setDirty(true); setStatus("未保存");
      setShowSummary(false);
      showToast(`已生成 ${r.sheets.length > 1 ? `${r.sheets.length} 张汇总表` : "汇总表"}：${r.rowKeys} 行 × ${r.colKeys || 1} 列分组（${r.rows} 条数据）`);
    } catch (e: any) {
      showToast(e?.message ?? String(e));
    }
}
