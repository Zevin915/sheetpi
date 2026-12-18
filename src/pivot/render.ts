// 透视表创建（B-b / PB-3）：紧凑布局静态渲染（规划 §5.2.3，C7 结论）。
// 纯函数，不依赖 DOM / Univer；PB-4 预览直接复用同一份 cells / dims / header。
//
// 布局约定（与 src/pivot/xml.ts 的 pivotHeaderRowCount / estimatePivotLayout 对齐）：
//  - 有列字段：两行表头 —— 第一行左格=值标题、右格=列标签；第二行左格=行标签、
//    右边=列项（多列字段用 " / " 连接）+ 总计；多个值字段时再有一行值字段标题（共三行）。
//  - 无列字段：一个值字段时一行表头（行标签 | 值标题）；多个值字段时两行
//    （值标题 | 列标签；行标签 | 值标题们）。
//  - 行标签并成一列：小计行（外层字段标签）只写一次、带小计值；子行只写本级标签、
//    每级缩进一次（style.indent，单位 px，对应 Univer 的 pd.l；每级 PIVOT_INDENT_PX）。
//  - 末尾总计行按 spec.rowGrandTotals 输出；列总计列按 spec.colGrandTotals 输出。
//  - 表头加粗 + 底色；小计行与总计行加粗。数值格式 v1 不继承源列格式（默认 General）；
//    PV2-6 起：值显示方式百分比档的显示格带 numFmt 0.00%（与 dataField@numFmtId=10 同口径）。
import { parseCellRef, pivotHeaderRowCount, PIVOT_PERCENT_NUMFMT, type PivotSpec } from "./model";
import { computePivot, type PivotComputeOptions, type PivotComputeResult, type PivotComputedRow, type PivotComputedValue } from "./compute";
import type { PivotGrid } from "./model";

/** 每级缩进对应的左内边距 px，也是与 Excel alignment.indent 的换算单位（1 级 = 12px） */
export const PIVOT_INDENT_PX = 12;

/** 静态渲染配色（PB-4 预览与导出共用） */
export const PIVOT_RENDER_COLORS = {
  headerBg: "#D9E1F2",
} as const;

export interface PivotRenderStyle {
  bold?: boolean;
  bg?: string;
  /** 左内边距 px（对应 Univer style.pd.l；0 省略） */
  indent?: number;
  /** 预留：数值格式；v1 不继承源列格式，默认不设置（General） */
  numFmt?: string;
}

export type PivotRenderValue = string | number | boolean | null;

export type PivotRenderRole =
  | "header"
  | "pageFieldName"
  | "pageFieldValue"
  | "subtotalLabel"
  | "leafLabel"
  | "grandTotalLabel"
  | "subtotalValue"
  | "leafValue"
  | "grandTotalValue";

/** 一个静态单元格（相对透视表左上角，r/c 从 0 起） */
export interface PivotRenderCell {
  r: number;
  c: number;
  v: PivotRenderValue;
  role: PivotRenderRole;
  style?: PivotRenderStyle;
}

export interface PivotRenderHeaderInfo {
  /** 第一行左格：有列字段或多值字段时是值标题，单值无列字段时是行标签 */
  topLeft: string;
  valueTitle: string;
  rowLabels: string;
  columnLabels: string;
  valueCaptions: string[];
  grandTotal: string;
  /** 表头区文本矩阵（headerRows × cols） */
  grid: PivotRenderValue[][];
}

export interface PivotRenderBodyRow {
  kind: "leaf" | "subtotal" | "grandTotal";
  level: number;
  label: string;
  values: PivotComputedValue[];
}

export interface PivotRenderDimensions {
  headerRows: number;
  /** 数据行数（含小计行，不含总计行；与 estimatePivotLayout.dataRows 对齐） */
  dataRows: number;
  /** 含表头与总计行的总行数 */
  totalRows: number;
  /** 含首列行标签的总列数 */
  totalCols: number;
}

export interface PivotRenderResult {
  /** 表内全部单元格（行优先，包含空白格），相对左上角 */
  cells: PivotRenderCell[];
  /** 总行数 */
  rows: number;
  /** 总列数（含首列行标签） */
  cols: number;
  headerRows: number;
  /** 建议列宽（px，按列下标；首列已含缩进宽度） */
  colWidths: number[];
  header: PivotRenderHeaderInfo;
  dimensions: PivotRenderDimensions;
  /** 渲染出的数据行（不含表头；含小计/叶行，若开启总计则末尾含总计行） */
  body: PivotRenderBodyRow[];
  /** dimensions 的简称（rows/cols/headerRows + 与 estimatePivotLayout 对齐的 dataRows/totalRows/totalCols） */
  dims: PivotRenderDimensions & { rows: number; cols: number };
  /** 宿主左上角（来自 spec.host.cell） */
  anchor: { cell: string; row: number; col: number };
  /**
   * 页字段行（PV2-5，蓝本 §7.5 / R14）：一行横排、每个页字段占「字段名、当前值」两格，
   * 在 location.ref 之外（相对结果区 r=-2；r=-1 是空行）。spec 没有 filters 时为空数组。
   * location / firstHeaderRow / headerRows 等几何全部不动——调用方把宿主锚点下移两行后，
   * 由 writePivotRenderToSheet 的 pageCells 选项把这排写进 ref 上方。
   */
  pageCells: PivotRenderCell[];
}

export interface PivotRenderOptions {
  /** 仅用于 renderPivotFromGrid 的 compute 文案 */
  lang?: PivotComputeOptions["lang"];
  /** 源列下标 → 月/日读序（补修④，终验 §14.6-1）：读源按列格式回报，转交 compute——
   *  应用内刷新 / 改档这条路上页字段与差异档基准按列口径解析，不再缺省猜 md。 */
  dateOrders?: PivotComputeOptions["dateOrders"];
}

/** 表头区指纹（用于保存时撤销联动校验）：表头行全部单元格的值 */
export interface PivotHeaderCellSnapshot {
  r: number;
  c: number;
  v: PivotRenderValue;
}

function normalizeValue(v: PivotComputedValue): PivotRenderValue {
  if (v === undefined || v === null) return null;
  return v as PivotRenderValue;
}

/**
 * 页字段行的当前值文案（PV2-5）：无选中 =「(全部)」；多选 =「(多项)」；单选 = 选中标签。
 * 工具条下拉与面板下拉共用同一口径。
 */
export function pivotPageFieldDisplayText(
  sel: string | string[] | null | undefined,
  pageAll: string,
  pageMulti: string,
): string {
  if (sel === undefined || sel === null) return pageAll;
  if (Array.isArray(sel)) return pageMulti;
  return sel;
}

function textMeasurePx(v: PivotRenderValue): number {
  if (v === null || v === undefined) return 0;
  const s = String(v);
  let units = 0;
  for (const ch of s) {
    units += /[⺀-鿿豈-﫿＀-￯]/.test(ch) ? 2 : 1;
  }
  return units * 7 + 16;
}

/**
 * 渲染紧凑布局静态结果。
 * 需要复用预览时直接读 cells（r/c/v/style）、dimensions、header、colWidths。
 */
export function renderPivot(spec: PivotSpec, computed: PivotComputeResult): PivotRenderResult {
  if (spec.rows.length !== computed.rowFields.length || spec.cols.length !== computed.colFields.length) {
    throw new Error("renderPivot: spec 与 compute 结果的行/列字段不一致");
  }
  const values = spec.values;
  const headerRows = pivotHeaderRowCount(spec);
  const dataCols = computed.columns.length;
  const cols = 1 + dataCols;
  const bodyRows: PivotComputedRow[] = [...computed.rows];
  if (spec.rowGrandTotals) bodyRows.push(computed.grandTotal);
  const rows = headerRows + bodyRows.length;

  const anchorCell = parseCellRef(spec.host.cell);
  const headerStyle: PivotRenderStyle = { bold: true, bg: PIVOT_RENDER_COLORS.headerBg };
  const boldStyle: PivotRenderStyle = { bold: true };

  const cellMap = new Map<string, PivotRenderCell>();
  const put = (
    r: number,
    c: number,
    v: PivotRenderValue,
    role: PivotRenderRole,
    style?: PivotRenderStyle,
  ): void => {
    const key = `${r}:${c}`;
    const cleanStyle = style && Object.keys(style).length ? style : undefined;
    cellMap.set(key, { r, c, v, role, ...(cleanStyle ? { style: cleanStyle } : {}) });
  };

  // ---------- 表头 ----------
  const headerGrid: PivotRenderValue[][] = Array.from({ length: headerRows }, () => Array<PivotRenderValue>(cols).fill(null));
  const setHeader = (r: number, c: number, v: PivotRenderValue): void => {
    if (r >= 0 && r < headerRows && c >= 0 && c < cols) headerGrid[r][c] = v;
  };
  const valueTitle = values[0]?.caption ?? "";
  const rowLabels = computed.labels.rowLabels;
  const columnLabels = computed.labels.columnLabels;
  const grandTotal = computed.labels.grandTotal;

  if (spec.cols.length > 0) {
    // 第一行：值标题 | 列标签
    setHeader(0, 0, valueTitle);
    setHeader(0, 1, columnLabels);
    // 第二行：行标签 | 列项组（写在每组首列）+ 总计（写在列总计首列）
    setHeader(1, 0, rowLabels);
    let totalStart = -1;
    let lastGroup = -2;
    computed.columns.forEach((col, ci) => {
      if (col.isTotal) {
        if (totalStart < 0) totalStart = ci;
        return;
      }
      if (col.groupIndex !== lastGroup) {
        lastGroup = col.groupIndex;
        setHeader(1, 1 + ci, col.colLabels.join(" / "));
      }
    });
    if (totalStart >= 0) setHeader(1, 1 + totalStart, computed.labels.grandTotal);
    // 多值字段第三行：每个数据列写对应值标题
    if (values.length > 1) {
      for (let ci = 0; ci < dataCols; ci++) {
        setHeader(2, 1 + ci, computed.columns[ci].value.caption);
      }
    }
  } else if (values.length > 1) {
    // 无列字段 + 多值：两行表头（与 xml.ts 的 firstDataRow 对齐）
    setHeader(0, 0, valueTitle);
    setHeader(0, 1, columnLabels);
    setHeader(1, 0, rowLabels);
    for (let ci = 0; ci < dataCols; ci++) setHeader(1, 1 + ci, computed.columns[ci].value.caption);
  } else {
    // 无列字段 + 单值：一行表头
    setHeader(0, 0, rowLabels);
    for (let ci = 0; ci < dataCols; ci++) setHeader(0, 1 + ci, computed.columns[ci].value.caption);
  }
  for (let r = 0; r < headerRows; r++) {
    for (let c = 0; c < cols; c++) {
      put(r, c, headerGrid[r][c], "header", headerStyle);
    }
  }

  // ---------- 行数据 ----------
  // 值显示方式（PV2-6）：显示值优先（无档位的条目与聚合值一致）；百分比档的数字格式 0.00%
  // （与 XML dataField@numFmtId=10 同口径，Excel 刷新后仍按百分比显示，终审 R11）。
  const pctValueIndexes = new Set<number>(
    spec.values
      .map((v, vi) => (v.showDataAs === "percentOfTotal" || v.showDataAs === "percentOfRow" || v.showDataAs === "percentOfCol" ? vi : -1))
      .filter((vi) => vi >= 0),
  );
  const renderBody: PivotRenderBodyRow[] = [];
  bodyRows.forEach((row, bi) => {
    const r = headerRows + bi;
    const isGrand = row.kind === "grandTotal";
    const isSubtotal = row.kind === "subtotal";
    const bold = isGrand || isSubtotal;
    const baseStyle: PivotRenderStyle | undefined = bold ? boldStyle : undefined;
    const indent = !isGrand && row.level > 0 ? row.level * PIVOT_INDENT_PX : 0;
    const labelStyle: PivotRenderStyle | undefined =
      indent > 0
        ? { ...(baseStyle ?? {}), indent }
        : baseStyle;
    const labelRole: PivotRenderRole = isGrand ? "grandTotalLabel" : isSubtotal ? "subtotalLabel" : "leafLabel";
    const valueRole: PivotRenderRole = isGrand ? "grandTotalValue" : isSubtotal ? "subtotalValue" : "leafValue";
    const label = row.label === "" ? null : row.label;
    put(r, 0, label, labelRole, labelStyle);
    const shown = row.displayValues ?? row.values;
    for (let ci = 0; ci < dataCols; ci++) {
      const pctStyle = pctValueIndexes.has(computed.columns[ci].valueIndex) ? { numFmt: PIVOT_PERCENT_NUMFMT } : undefined;
      const cellStyle = pctStyle ? { ...(baseStyle ?? {}), ...pctStyle } : baseStyle;
      put(r, 1 + ci, normalizeValue(shown[ci] ?? null), valueRole, cellStyle);
    }
    renderBody.push({
      kind: row.kind,
      level: row.level,
      label: row.label,
      values: shown.map(normalizeValue),
    });
  });

  // ---------- 扁平化为行优先 cells + 列宽 ----------
  const cells: PivotRenderCell[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = cellMap.get(`${r}:${c}`);
      if (cell) cells.push(cell);
      else cells.push({ r, c, v: null, role: "leafValue" });
    }
  }

  const colWidths = Array<number>(cols).fill(0);
  for (const cell of cells) {
    // 值显示方式（PV2-6）：百分比格的显示文本是「24.53%」这类格式化串，按它量宽
    //（cell.v 是 0.2452… 小数，按裸值量会把列拉得过宽）
    let measure: PivotRenderValue = cell.v;
    if (cell.style?.numFmt === PIVOT_PERCENT_NUMFMT && typeof measure === "number") {
      measure = `${(measure * 100).toFixed(2)}%`;
    }
    const w = textMeasurePx(measure) + (cell.style?.indent ?? 0);
    if (w > colWidths[cell.c]) colWidths[cell.c] = w;
  }
  for (let c = 0; c < cols; c++) {
    colWidths[c] = Math.min(320, Math.max(c === 0 ? 88 : 72, Math.round(colWidths[c])));
  }

  const topLeft = headerGrid[0]?.[0] ?? "";
  const header: PivotRenderHeaderInfo = {
    topLeft: topLeft === null ? "" : String(topLeft),
    valueTitle,
    rowLabels,
    columnLabels,
    valueCaptions: values.map((v) => v.caption),
    grandTotal,
    grid: headerGrid,
  };

  // ---------- 页字段行（PV2-5）：location.ref 外、结果区上方两行，一行横排 ----------
  // ⑥（2026-12-18 主人反馈）：页字段格带表头底色（与「行标签/求和项」同一套表头样式），
  // 字段名格加粗，静态区写出与保存的 xlsx 同款观感
  const pageFieldStyle: PivotRenderStyle = { bold: true, bg: PIVOT_RENDER_COLORS.headerBg };
  const pageValueStyle: PivotRenderStyle = { bg: PIVOT_RENDER_COLORS.headerBg };
  const pageCells: PivotRenderCell[] = [];
  if (spec.filters.length > 0) {
    const pageAll = computed.labels.pageAll;
    const pageMulti = computed.labels.pageMulti;
    spec.filters.forEach((f, i) => {
      pageCells.push({ r: -2, c: 2 * i, v: f, role: "pageFieldName", style: pageFieldStyle });
      pageCells.push({
        r: -2,
        c: 2 * i + 1,
        v: pivotPageFieldDisplayText(spec.filterSelections?.[f], pageAll, pageMulti),
        role: "pageFieldValue",
        style: pageValueStyle,
      });
    });
  }

  return {
    cells,
    rows,
    cols,
    headerRows,
    colWidths,
    header,
    dimensions: {
      headerRows,
      dataRows: computed.rows.length,
      totalRows: rows,
      totalCols: cols,
    },
    dims: {
      rows,
      cols,
      headerRows,
      dataRows: computed.rows.length,
      totalRows: rows,
      totalCols: cols,
    },
    body: renderBody,
    anchor: { cell: spec.host.cell, row: anchorCell.row, col: anchorCell.col },
    pageCells,
  };
}

/** 一步完成 compute + render（PB-4 预览 / 应用内创建共用） */
export function renderPivotFromGrid(
  spec: PivotSpec,
  rawGrid: PivotGrid,
  options: PivotRenderOptions = {},
): { computed: PivotComputeResult; render: PivotRenderResult } {
  const computed = computePivot(spec, rawGrid, { lang: options.lang, ...(options.dateOrders ? { dateOrders: options.dateOrders } : {}) });
  const render = renderPivot(spec, computed);
  return { computed, render };
}

/** 提取表头区指纹（保存时撤销联动校验用；左到右、上到下） */
export function pivotHeaderSignature(render: PivotRenderResult): PivotHeaderCellSnapshot[] {
  const out: PivotHeaderCellSnapshot[] = [];
  for (let r = 0; r < render.headerRows; r++) {
    for (let c = 0; c < render.cols; c++) {
      const cell = render.cells.find((x) => x.r === r && x.c === c);
      out.push({ r, c, v: cell ? cell.v : null });
    }
  }
  return out;
}

/** 提取整区指纹（PV2-4：导入表改档 def 用——改档只动四区时表头区可能与原表相同，
 *  撤销后表头指纹无法识别，需要整区比对才能判「静态区被撤销」；左到右、上到下） */
export function pivotAreaSignature(render: PivotRenderResult): PivotHeaderCellSnapshot[] {
  const out: PivotHeaderCellSnapshot[] = [];
  for (let r = 0; r < render.rows; r++) {
    for (let c = 0; c < render.cols; c++) {
      const cell = render.cells.find((x) => x.r === r && x.c === c);
      out.push({ r, c, v: cell ? cell.v : null });
    }
  }
  return out;
}

/** 渲染结果查找单元格（测试 / 预览辅助） */
export function renderCellAt(render: PivotRenderResult, r: number, c: number): PivotRenderCell | undefined {
  return render.cells.find((x) => x.r === r && x.c === c);
}

/** 简写接口名：render(spec, computed) 等同于 renderPivot */
export const render = renderPivot;
