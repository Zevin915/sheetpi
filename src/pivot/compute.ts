// 透视表创建（B-b / PB-3）：聚合引擎（规划 §5.2.3）。
// 纯函数，不依赖 DOM / Univer，Node 测试与 PB-4 预览直接复用。
//
// 规则（与 src/summary.ts 同口径）：
//  - 计数：数非空单元格（null / undefined / "" 之外的都算，含文本、布尔、错误值）；
//  - 求和 / 平均 / 最大 / 最小：只统计数值单元格（typeof number 且有限），文本与空白忽略；
//  - 求和无数值时为 0；平均 / 最大 / 最小无数值时为空（null，写进表里是空白）；
//  - 计数对任意列可用；其余聚合要求值字段是数值列（列里至少有一个数值单元格），
//    否则 capability 校验不允许（UI / AI 应先用 pivotValueFieldCapabilities 拦）；
//  - 行 / 列标签按字段值升序排列（数值按大小、文本按当前语言 localeCompare，空白排最后）；
//  - 外层行字段每组带小计行（小计落在分组标签那一行，位于子项之前），末尾总计单独返回，
//    由 render 按 spec.rowGrandTotals 决定是否输出；
//  - 列字段展开顺序：列组合升序 → 每个列组合内按 spec.values 顺序 → 末尾列总计（按 spec.values 顺序）。
import { getLang, tIn, type Lang } from "../i18n";
import { evaluateCalcColumns } from "./calcField";
import {
  PIVOT_AGGS,
  isPivotErrorCell,
  pivotLabelMatchesItem,
  validatePivotSpec,
  type PivotAgg,
  type PivotCellValue,
  type PivotDateOrder,
  type PivotFilterSelection,
  type PivotGrid,
  type PivotShowDataAs,
  type PivotSpec,
  type PivotValueSpec,
} from "./model";
import {
  dateBucketKey,
  numericBinIndexOf,
  parseIsoDateText,
  resolveGrouping,
  type NumericGroupParams,
  type PivotDateGroupBy,
  type PivotGroupBucket,
} from "./grouping";

export type PivotComputedValue = string | number | boolean | null;

export interface PivotComputeOptions {
  /** 界面语言：只影响空白标签 / 大幅标签等文案；不传读当前语言 */
  lang?: Lang;
  /** 覆盖空白标签文案 */
  blankLabel?: string;
  /** 覆盖总计标签文案 */
  grandTotalLabel?: string;
  /**
   * 源列下标 → 月/日读序（补修④，终验 §14.6-1）：读源按列的数字格式回报（与写出侧
   * dateOrderOfPattern 同一口径），页字段过滤 / 差异档基准用它解析歧义标签，不再靠
   * columnDateOrder 的标签证据缺省猜口径。拿不到（列没有格式或调用方没传）才走兜底扫描。
   */
  dateOrders?: Record<number, PivotDateOrder>;
}

export interface PivotValueCapability {
  field: string;
  agg: PivotAgg;
  /** 列里至少有一个有限数值单元格 */
  numericField: boolean;
  numericCells: number;
  nonEmptyCells: number;
  /** 当前 agg 是否被允许 */
  allowed: boolean;
  allowedAggs: PivotAgg[];
  /** 不允许时的原因（中文/英文按语言） */
  reason?: string;
}

/** 展开后的数据列（与行对象的 values 数组一一对应） */
export interface PivotComputedColumn {
  /** 列组合标签（多个列字段时按 spec.cols 顺序；无列字段 / 列总计列为空数组） */
  colLabels: string[];
  /** 该列对应的值字段规格 */
  value: PivotValueSpec;
  /** 值字段在 spec.values 中的下标 */
  valueIndex: number;
  /** true = 列总计列（仅 cols 非空且 spec.colGrandTotals 为真时出现） */
  isTotal: boolean;
  /** 所属列组合下标（按升序）；列总计列为 -1；无列字段时为 -1 */
  groupIndex: number;
}

export interface PivotComputedRow {
  kind: "leaf" | "subtotal" | "grandTotal";
  /** 行字段标签路径：小计行为到当前层的前缀；叶行为完整路径；总计行为空 */
  path: string[];
  /** 该行首列显示的标签（叶行是最内层字段的标签；小计行是当前层标签） */
  label: string;
  /** 缩进级别（0 起；外层 0，内层逐级 +1） */
  level: number;
  /** 与 columns 对齐的聚合值（长度 = columns.length；空白为 null） */
  values: PivotComputedValue[];
  /** 本行行总计（按 spec.values 顺序；列总计开关关闭时也提供） */
  rowTotals: PivotComputedValue[];
  /**
   * 与 columns 对齐的显示值（透视 v2 PV2-6：值显示方式在聚合结果矩阵上的二次计算结果，
   * 蓝本 §4「聚合值保留、显示值另出」）。没有任何值条目开值显示方式时省略，渲染用 values。
   * 除零（分母 0 / null）显示 "#DIV/0!"；空白聚合格仍为 null；差异档找不到基准格时为 null（空白）。
   */
  displayValues?: PivotComputedValue[];
}

export interface PivotComputedLabels {
  rowLabels: string;
  columnLabels: string;
  grandTotal: string;
  blank: string;
  /** 页字段行的「全部」指示符（PV2-5；zh "(全部)" / en "(All)"） */
  pageAll: string;
  /** 页字段行的「多项」指示符（PV2-5；zh "(多项)" / en "(Multiple Items)"） */
  pageMulti: string;
}

export interface PivotComputeResult {
  /** 源表头字段（顺序同网格） */
  fields: string[];
  /** 数据行数（不含表头） */
  dataRows: number;
  rowFields: string[];
  colFields: string[];
  /** 展开后的数据列（列组合 × 值字段 + 列总计） */
  columns: PivotComputedColumn[];
  /** 行（小计行 + 叶行，深度优先，按标签升序；不含末尾总计行） */
  rows: PivotComputedRow[];
  /** 末尾总计行（始终计算；是否输出由 render 按 spec.rowGrandTotals 决定） */
  grandTotal: PivotComputedRow;
  /** 各值字段的能力分析（与 spec.values 对齐） */
  capabilities: PivotValueCapability[];
  labels: PivotComputedLabels;
}

type AxisKind = "n" | "s" | "b" | "e" | "m";

interface AxisCell {
  kind: AxisKind;
  /** 数值 / 布尔 / 字符串值（错误值为错误码字符串） */
  value?: string | number | boolean;
  num?: number;
  label: string;
  key: string;
}

interface Acc {
  count: number;
  numCount: number;
  sum: number;
  min: number;
  max: number;
  /** PV2-7：计算字段虚拟列里的错误值（#DIV/0! 等）；sum/avg/max/min 传错误、count 照常计数 */
  err?: string;
}

function tfIn(lang: Lang, key: Parameters<typeof tIn>[1], args: Record<string, string | number>): string {
  return tIn(lang, key).replace(/\{(\w+)\}/g, (m, name: string) => (name in args ? String(args[name]) : m));
}

function isNonEmptyCell(v: PivotCellValue): boolean {
  return v !== null && v !== undefined && v !== "";
}

function isNumericCell(v: PivotCellValue): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function axisCell(v: PivotCellValue, blankLabel: string, where: string): AxisCell {
  if (v === null || v === undefined || v === "") {
    return { kind: "m", label: blankLabel, key: "m\u0000" };
  }
  if (isPivotErrorCell(v)) {
    const text = v.error;
    return { kind: "e", value: text, label: text, key: `e\u0000${text}` };
  }
  if (typeof v === "boolean") {
    return { kind: "b", value: v, label: v ? "TRUE" : "FALSE", key: `b\u0000${v ? "1" : "0"}` };
  }
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`${where}: 数值不是有限数（${String(v)}）`);
    const text = String(v);
    return { kind: "n", value: v, num: v, label: text, key: `n\u0000${text}` };
  }
  if (typeof v === "string") {
    return { kind: "s", value: v, label: v, key: `s\u0000${v}` };
  }
  const text = String(v);
  return { kind: "s", value: text, label: text, key: `s\u0000${text}` };
}

/* ---------- PV2-8 字段分组：分桶后的轴格（有序标签——桶按桶序排，不走标签升序） ---------- */

interface GroupAxisPlan {
  kind: "numeric" | "date";
  buckets: PivotGroupBucket[];
  /** 数值：分桶参数与边界桶有无（resolveGrouping 已扫过） */
  params?: NumericGroupParams;
  /** 数值：越界桶偏移（hasUnder 时内桶整体 +1） */
  underOffset: number;
  hasUnder: boolean;
  hasOver: boolean;
  /** 日期：桶键 → 桶序 */
  dateIndex?: Map<string, number>;
  by?: PivotDateGroupBy;
  fieldName: string;
}

function buildGroupAxisPlans(spec: PivotSpec, rawGrid: PivotGrid, groupFieldIdxs: Map<string, number>): Map<number, GroupAxisPlan> {
  const plans = new Map<number, GroupAxisPlan>();
  const resolved = resolveGrouping(spec, rawGrid);
  if (!resolved) return plans;
  for (const g of resolved.fields) {
    const fieldIdx = groupFieldIdxs.get(g.field);
    if (fieldIdx === undefined) continue;
    if (g.kind === "numeric") {
      const start = spec.grouping?.find((x) => x.field === g.field);
      const params: NumericGroupParams = { start: start?.start ?? 0, end: start?.end ?? 0, interval: start?.interval ?? 1 };
      const hasUnder = g.buckets.some((b) => b.key === "<");
      const hasOver = g.buckets.some((b) => b.key === ">");
      plans.set(fieldIdx, {
        kind: "numeric",
        buckets: g.buckets,
        params,
        underOffset: hasUnder ? 1 : 0,
        hasUnder,
        hasOver,
        fieldName: g.field,
      });
    } else {
      const by = (spec.grouping?.find((x) => x.field === g.field)?.by ?? "months") as PivotDateGroupBy;
      const dateIndex = new Map<string, number>();
      g.buckets.forEach((b, i) => dateIndex.set(b.key, i));
      plans.set(fieldIdx, { kind: "date", buckets: g.buckets, dateIndex, by, underOffset: 0, hasUnder: false, hasOver: false, fieldName: g.field });
    }
  }
  return plans;
}

/** 分组轴格：空白照旧；数值/日期进桶（kind=n、num=桶序——compareAxis 按桶序排，label=桶标签）；
 *  数值列的非数值文本自成一项（s 类，排在全部桶之后）。 */
function groupAxisCell(raw: PivotCellValue, plan: GroupAxisPlan, blankLabel: string, where: string): AxisCell {
  if (raw === null || raw === undefined || raw === "") {
    return { kind: "m", label: blankLabel, key: "m\u0000" };
  }
  if (plan.kind === "numeric") {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      const b = numericBinIndexOf(raw, plan.params!);
      const idx = b === -1 ? 0 : b === -2 ? plan.buckets.length - 1 : b + plan.underOffset;
      const bucket = plan.buckets[idx];
      if (!bucket) throw new Error(`${where}: 数值 ${raw} 不在任何分组桶里`);
      return { kind: "n", value: raw, num: idx, label: bucket.label, key: `g\u0000${bucket.key}` };
    }
    const text = String(raw);
    return { kind: "s", value: text, label: text, key: `s\u0000${text}` };
  }
  const d = parseIsoDateText(raw);
  if (!d) throw new Error(`${where}: 不是日期值（${String(raw)}）；日期分组需要日期格式的源列`);
  const bucketKey = dateBucketKey(d, plan.by!);
  const idx = plan.dateIndex!.get(bucketKey);
  const bucket = idx !== undefined ? plan.buckets[idx] : undefined;
  if (!bucket) throw new Error(`${where}: 日期 ${bucketKey} 不在任何分组桶里`);
  return { kind: "n", value: bucketKey, num: idx, label: bucket.label, key: `g\u0000${bucket.key}` };
}

/**
 * 轴单元比较（④1 起带方向）：数值 < 文本 < 布尔 < 错误 < 空白的类别序恒为升序
 * （Excel 口径：降序只反「同类别内部」的次序，空白/错误仍排最后）；同类别内部按
 * dir（+1 升 / -1 降）。
 */
function compareAxis(a: AxisCell, b: AxisCell, lang: Lang, dir: 1 | -1 = 1): number {
  const rank: Record<AxisKind, number> = { n: 0, s: 1, b: 2, e: 3, m: 4 };
  if (a.kind !== b.kind) return rank[a.kind] - rank[b.kind];
  let d = 0;
  if (a.kind === "n") {
    d = (a.num ?? 0) - (b.num ?? 0);
  } else if (a.kind === "s" || a.kind === "e") {
    d = String(a.value ?? "").localeCompare(String(b.value ?? ""), lang, { numeric: true, sensitivity: "base" });
  } else if (a.kind === "b") {
    d = Number(a.value) - Number(b.value);
  }
  if (d !== 0) return d * dir;
  const kd = a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  return kd * dir;
}

/**
 * 轴字段的方向表（④1）：spec.sorts 里 desc 的字段 → -1，其余 +1。
 * key 按字段名（轴层对应 spec.rows / spec.cols 的位置）。
 */
function sortDirsOf(spec: PivotSpec): (field: string) => 1 | -1 {
  const desc = new Set<string>(
    (Array.isArray(spec.sorts) ? spec.sorts : []).filter((s) => s && s.dir === "desc").map((s) => s.field),
  );
  return (field: string): 1 | -1 => (desc.has(field) ? -1 : 1);
}

function compareCombos(a: AxisCell[], b: AxisCell[], lang: Lang, dirAt: (level: number) => 1 | -1 = () => 1): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = compareAxis(a[i], b[i], lang, dirAt(i));
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

function pathKeyOf(cells: AxisCell[]): string {
  return JSON.stringify(cells.map((c) => c.key));
}

function aggKeyOf(rowPathKey: string, colPathKey: string): string {
  return `${rowPathKey}\u0002${colPathKey}`;
}

function newAcc(): Acc {
  return { count: 0, numCount: 0, sum: 0, min: Infinity, max: -Infinity };
}

function addToAcc(acc: Acc, v: PivotCellValue, propagateError = false): void {
  if (!isNonEmptyCell(v)) return;
  acc.count++;
  // PV2-7：计算字段虚拟列的错误值（Excel 口径——sum/avg/max/min 遇错误传错误，count 照常计数）。
  // 只对计算字段开（propagateError）：源列错误值维持既有口径（计数、不进数值聚合）。
  if (propagateError && acc.err === undefined && isPivotErrorCell(v)) {
    acc.err = v.error;
    return;
  }
  if (isNumericCell(v)) {
    acc.numCount++;
    acc.sum += v;
    if (v < acc.min) acc.min = v;
    if (v > acc.max) acc.max = v;
  }
}

function finishAcc(acc: Acc | undefined, agg: PivotAgg): PivotComputedValue {
  if (!acc) {
    if (agg === "sum") return 0;
    if (agg === "count") return 0;
    return null;
  }
  if (acc.err !== undefined && agg !== "count") return acc.err;
  switch (agg) {
    case "count":
      return acc.count;
    case "sum":
      return acc.numCount > 0 ? acc.sum : 0;
    case "avg":
      return acc.numCount > 0 ? acc.sum / acc.numCount : null;
    case "max":
      return acc.numCount > 0 ? acc.max : null;
    case "min":
      return acc.numCount > 0 ? acc.min : null;
  }
}

/** 计算字段虚拟列（PV2-7）：name → 列（与 dataRows 等长） */
type CalcColumnMap = Map<string, PivotCellValue[]>;

function calcColumnsOf(spec: PivotSpec, fieldIndex: Map<string, number>, dataRows: PivotCellValue[][]): CalcColumnMap {
  const map: CalcColumnMap = new Map();
  if (!Array.isArray(spec.calcFields) || spec.calcFields.length === 0) return map;
  const cols = evaluateCalcColumns(spec.calcFields, fieldIndex, dataRows);
  spec.calcFields.forEach((c, i) => map.set(c.name, cols[i] ?? []));
  return map;
}

function buildCapabilities(
  spec: PivotSpec,
  fieldIndex: Map<string, number>,
  dataRows: PivotCellValue[][],
  lang: Lang,
  calcCols: CalcColumnMap = new Map(),
): PivotValueCapability[] {
  const stats = new Map<string, { numericCells: number; nonEmptyCells: number }>();
  const columnOf = (v: PivotValueSpec): PivotCellValue[] => {
    const calc = calcCols.get(v.field);
    if (calc) return calc;
    const col = fieldIndex.get(v.field);
    if (col === undefined) return [];
    return dataRows.map((row) => (col < row.length ? row[col] : undefined));
  };
  for (const v of spec.values) {
    if (stats.has(v.field)) continue;
    let numericCells = 0;
    let nonEmptyCells = 0;
    for (const value of columnOf(v)) {
      if (!isNonEmptyCell(value)) continue;
      nonEmptyCells++;
      if (isNumericCell(value)) numericCells++;
    }
    stats.set(v.field, { numericCells, nonEmptyCells });
  }
  return spec.values.map((vs) => {
    const st = stats.get(vs.field) ?? { numericCells: 0, nonEmptyCells: 0 };
    const numericField = st.numericCells > 0;
    const allowedAggs: PivotAgg[] = numericField ? [...PIVOT_AGGS] : ["count"];
    const allowed = vs.agg === "count" || numericField;
    return {
      field: vs.field,
      agg: vs.agg,
      numericField,
      numericCells: st.numericCells,
      nonEmptyCells: st.nonEmptyCells,
      allowed,
      allowedAggs,
      ...(allowed ? {} : { reason: tfIn(lang, "pivot.err.nonNumericField", { field: vs.field }) }),
    };
  });
}

/** 值字段能力分析（与 spec.values 对齐）：UI / AI 在调用 compute 前检查。 */
export function pivotValueFieldCapabilities(spec: PivotSpec, rawGrid: PivotGrid, options: PivotComputeOptions = {}): PivotValueCapability[] {
  const lang = options.lang ?? getLang();
  const validated = validatePivotSpec(spec, rawGrid);
  const dataRows = rawGrid.slice(1);
  const calcCols = calcColumnsOf(spec, validated.fieldIndex, dataRows);
  return buildCapabilities(spec, validated.fieldIndex, dataRows, lang, calcCols);
}

/**
 * 页字段选中项的行匹配（PV2-5，蓝本 §7.5「compute 先过滤数据行」）：
 * 选中的是轴单元的显示标签——字符串单选 / 数组多选按「包含」匹配；空白项与轴单元的
 * 空白键一致（比较 blankLabel 文案）。selection 为 null / undefined / 空数组时不过滤。
 */
function filterSelectionActive(sel: PivotFilterSelection | undefined): sel is string | string[] {
  if (sel === undefined || sel === null) return false;
  if (Array.isArray(sel)) return sel.length > 0;
  return true;
}

/**
 * 页字段选中项的行匹配（PV2-5，蓝本 §7.5「compute 先过滤数据行」）：
 * 选中的是轴单元的显示标签——字符串单选 / 数组多选按「包含」匹配；空白项与轴单元的
 * 空白键一致（比较 blankLabel 文案）。selection 为 null / undefined / 空数组时不过滤。
 * 补修③：两边同源同列，精确相等优先；日期桥只在选中项是读回的 ISO / 序列数形状时才需要，
 * 且月/日在前的歧义标签按列口径（order）解析唯一解——镜像日期不再互认（终验 Z1/Z2/Z3）。
 */
function rowMatchesSelection(cell: AxisCell, sel: string | string[], order: PivotDateOrder = "md"): boolean {
  if (Array.isArray(sel)) return sel.some((s) => pivotLabelMatchesItem(cell.label, s, order));
  return pivotLabelMatchesItem(cell.label, sel, order);
}

/**
 * 列的月/日读序（补修③，终验 §12.6-2「按整列定口径」；补修④按 §14.6-2 放宽兜底）：
 * 扫文本标签里的 a/b/yyyy 形状（尾部允许带时刻——日期时间列的标签也提供证据），出现
 * 「第一位 > 12」→ 日在先（dm），「第二位 > 12」→ 月在先（md）；都没有返回 undefined
 * （调用方有 PivotComputeOptions.dateOrders 时优先用列口径，没有才缺省 md）。
 * 补修④起扫整列不再只看前 40 个标签（证据在第 41 行之后的 d/m 列照样定口径）——
 * 数值格的口径由读源按列格式回报（dateOrders），这里只是拿不到格式信息时的兜底。
 */
export function columnDateOrder(values: PivotCellValue[]): PivotDateOrder | undefined {
  const rx = /^\s*(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{4})(?:[ T]\d{1,2}:\d{2}.*)?$/;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (typeof v !== "string") continue;
    const m = rx.exec(v);
    if (!m) continue;
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12 && b <= 12) return "dm";
    if (b > 12 && a <= 12) return "md";
  }
  return undefined;
}

/** 校验值字段能力：非数值列只能计数，否则抛出带原因的错误。 */
export function assertPivotValueCapabilities(spec: PivotSpec, rawGrid: PivotGrid, options: PivotComputeOptions = {}): void {
  const caps = pivotValueFieldCapabilities(spec, rawGrid, options);
  const bad = caps.find((c) => !c.allowed);
  if (bad?.reason) throw new Error(bad.reason);
}

/**
 * 聚合入口：按 spec 对 rawGrid（首行表头）做行/列分组聚合。
 * 不合法（字段缺失、区域行列不符、值字段非数值列做非计数聚合）时抛中文/英文 Error。
 */
export function computePivot(spec: PivotSpec, rawGrid: PivotGrid, options: PivotComputeOptions = {}): PivotComputeResult {
  const lang = options.lang ?? getLang();
  const blankLabel = options.blankLabel ?? tIn(lang, "pivot.blankLabel");
  const grandTotalLabel = options.grandTotalLabel ?? tIn(lang, "pivot.grandTotal");
  const validated = validatePivotSpec(spec, rawGrid);
  const dataRows = rawGrid.slice(1);
  // PV2-7：虚拟列算一次，能力校验与聚合共用（12 万格源下求值是毫秒级，但没必要算两遍）
  const calcColMap = calcColumnsOf(spec, validated.fieldIndex, dataRows);
  const capabilities = buildCapabilities(spec, validated.fieldIndex, dataRows, lang, calcColMap);
  const bad = capabilities.find((c) => !c.allowed);
  if (bad?.reason) throw new Error(bad.reason);

  // ---- 页字段过滤（PV2-5）：按 filterSelections 的标签匹配先筛数据行，再进聚合 ----
  // 补修③：每个筛选字段先按整列定月/日读序（同列显示口径一致），匹配不再双候选互认；
  // 补修④（终验 §14.6-1）：读源按列格式回报的口径（options.dateOrders）优先——应用内刷新
  // 这条路 d/m/yyyy 列不再落到缺省 md 上（读回的 ISO 选中项不取镜像日期、不筛成空）。
  const selEntries = spec.filters
    .map((f) => {
      const col = validated.fieldIndex.get(f)!;
      const order = options.dateOrders?.[col] ?? columnDateOrder(dataRows.map((row) => (col < row.length ? row[col] : undefined)));
      return { field: f, sel: spec.filterSelections?.[f], order };
    })
    .filter((e) => filterSelectionActive(e.sel));
  // ④2 行/列字段的项筛选：键在行/列轴上、带非空选中清单的条目。过滤在聚合前对数据行生效
  // （Excel 手动筛选同款：筛掉的项不再出现在轴上）；标签匹配与页字段同一套口径（含日期桥与列读序）。
  const itemFilterEntries = [...spec.rows, ...spec.cols]
    .map((field) => {
      const col = validated.fieldIndex.get(field)!;
      const sel = spec.fieldFilters?.[field];
      const order = options.dateOrders?.[col] ?? columnDateOrder(dataRows.map((row) => (col < row.length ? row[col] : undefined)));
      return { field, col, sel, order };
    })
    .filter((e) => Array.isArray(e.sel) && e.sel.length > 0);
  let effectiveRows = dataRows;
  // PV2-5×PV2-7 集成：虚拟列（calcColMap）按**全量** dataRows 的行下标对位，过滤后
  // effectiveRows[r] 的原行号是 effectiveIdx[r]——聚合循环取虚拟列值必须用原行号，
  // 否则「页字段筛选 + 计算字段」组合时求值结果整体错位。
  let effectiveIdx: number[] | null = null;
  if (selEntries.length > 0 || itemFilterEntries.length > 0) {
    const kept: number[] = [];
    effectiveRows = dataRows.filter((row, i) => {
      const pageOk = selEntries.every((e) => {
        const col = validated.fieldIndex.get(e.field)!;
        const cell = axisCell(col < row.length ? row[col] : undefined, blankLabel, `筛选字段「${e.field}」`);
        return rowMatchesSelection(cell, e.sel as string | string[], e.order);
      });
      if (!pageOk) return false;
      const itemOk = itemFilterEntries.every((e) => {
        const raw = e.col < row.length ? row[e.col] : undefined;
        const cell = axisCell(raw, blankLabel, `项筛选字段「${e.field}」`);
        return (e.sel as string[]).some((s) => pivotLabelMatchesItem(cell.label, s, e.order));
      });
      if (!itemOk) return false;
      kept.push(i);
      return true;
    });
    effectiveIdx = kept;
  }

  const idx = (field: string): number => {
    const i = validated.fieldIndex.get(field);
    if (i === undefined) throw new Error(`未知字段：${field}`);
    return i;
  };
  const rowIdx = spec.rows.map(idx);
  const colIdx = spec.cols.map(idx);
  // ④1 标签排序方向：字段名 → 升/降（spec.sorts）
  const sortDirOf = sortDirsOf(spec);
  const rowDirAt = (level: number): 1 | -1 => sortDirOf(spec.rows[level] ?? "");
  const colDirAt = (level: number): 1 | -1 => sortDirOf(spec.cols[level] ?? "");
  // PV2-7：值字段可以是源字段（源列下标）或计算字段（虚拟列）；虚拟列在聚合前逐行算好
  const valueSources: ({ src: number } | { calc: PivotCellValue[] })[] = spec.values.map((v) => {
    const calc = calcColMap.get(v.field);
    if (calc) return { calc };
    return { src: idx(v.field) };
  });
  const R = rowIdx.length;
  const C = colIdx.length;

  const rowCombos = new Map<string, AxisCell[]>();
  const colCombos = new Map<string, AxisCell[]>();
  const agg = new Map<string, Acc[]>();

  const rowFieldNames = spec.rows;
  const colFieldNames = spec.cols;
  // PV2-8：分组字段的分桶计划（字段名 → 源列下标）
  const groupPlans = buildGroupAxisPlans(
    spec,
    rawGrid,
    new Map([...spec.rows, ...spec.cols].map((n) => [n, idx(n)] as const)),
  );
  const ensureAccList = (key: string): Acc[] => {
    let list = agg.get(key);
    if (!list) {
      list = spec.values.map(() => newAcc());
      agg.set(key, list);
    }
    return list;
  };

  for (let r = 0; r < effectiveRows.length; r++) {
    const row = effectiveRows[r];
    const rowCells = rowIdx.map((ci, k) => {
      const raw = ci < row.length ? row[ci] : undefined;
      const plan = groupPlans.get(ci);
      return plan
        ? groupAxisCell(raw, plan, blankLabel, `行字段「${rowFieldNames[k]}」第 ${r + 2} 行`)
        : axisCell(raw, blankLabel, `行字段「${rowFieldNames[k]}」第 ${r + 2} 行`);
    });
    const colCells = colIdx.map((ci, k) => {
      const raw = ci < row.length ? row[ci] : undefined;
      const plan = groupPlans.get(ci);
      return plan
        ? groupAxisCell(raw, plan, blankLabel, `列字段「${colFieldNames[k]}」第 ${r + 2} 行`)
        : axisCell(raw, blankLabel, `列字段「${colFieldNames[k]}」第 ${r + 2} 行`);
    });
    const fullRowKey = pathKeyOf(rowCells);
    const fullColKey = pathKeyOf(colCells);
    if (!rowCombos.has(fullRowKey)) rowCombos.set(fullRowKey, rowCells);
    if (C > 0 && !colCombos.has(fullColKey)) colCombos.set(fullColKey, colCells);

    // 该数据行要更新的行路径：各层小计前缀（开启 rowSubtotals 时）、叶子路径、行总计空路径
    const rowPaths: string[] = [];
    if (R === 0) {
      rowPaths.push(pathKeyOf([]));
    } else {
      if (spec.rowSubtotals) {
        for (let k = 1; k < R; k++) rowPaths.push(pathKeyOf(rowCells.slice(0, k)));
      }
      rowPaths.push(fullRowKey);
      rowPaths.push(pathKeyOf([]));
    }
    // 列路径：完整列组合（有列字段时）+ 全列汇总空路径（行总计 / 总计行）
    const colPaths = C > 0 ? [fullColKey, pathKeyOf([])] : [pathKeyOf([])];

    for (const rp of rowPaths) {
      for (const cp of colPaths) {
        const key = aggKeyOf(rp, cp);
        const list = ensureAccList(key);
        for (let vi = 0; vi < spec.values.length; vi++) {
          const vs = valueSources[vi];
          addToAcc(
            list[vi],
            "calc" in vs ? (vs.calc[effectiveIdx ? effectiveIdx[r] : r] ?? null) : vs.src < row.length ? row[vs.src] : undefined,
            "calc" in vs,
          );
        }
      }
    }
  }

  // PV2-8：分组字段补空桶（数据里没有的桶也要出空行/空列——Excel 日期分组同款；值取 finishAcc 的空累加器语义：count 0 / sum 0 / 其余 null）
  if (groupPlans.size) {
    const bucketCell = (plan: GroupAxisPlan, bi: number): AxisCell =>
      ({ kind: "n", value: plan.buckets[bi].label, num: bi, label: plan.buckets[bi].label, key: `g\u0000${plan.buckets[bi].key}` });
    const inject = (combos: Map<string, AxisCell[]>, idxAtLevel: number[]): void => {
      const seen = new Set(combos.keys());
      const synthetic: AxisCell[][] = [];
      for (const combo of combos.values()) {
        for (let level = 0; level < idxAtLevel.length; level++) {
          const plan = groupPlans.get(idxAtLevel[level]);
          if (!plan) continue;
          for (let bi = 0; bi < plan.buckets.length; bi++) {
            const cell = bucketCell(plan, bi);
            if (cell.key === combo[level]?.key) continue;
            const cand = [...combo.slice(0, level), cell, ...combo.slice(level + 1)];
            const k = pathKeyOf(cand);
            if (!seen.has(k)) {
              seen.add(k);
              synthetic.push(cand);
            }
          }
        }
      }
      for (const s of synthetic) combos.set(pathKeyOf(s), s);
    };
    if (R > 0) inject(rowCombos, rowIdx);
    if (C > 0) inject(colCombos, colIdx);
  }

  // ---- 列展开 ----
  const sortedColCombos = [...colCombos.values()].sort((a, b) => compareCombos(a, b, lang, colDirAt));
  const columns: PivotComputedColumn[] = [];
  const columnLookupKeys: string[] = [];
  const allColKey = pathKeyOf([]);
  if (C === 0) {
    spec.values.forEach((vs, vi) => {
      columns.push({ colLabels: [], value: vs, valueIndex: vi, isTotal: false, groupIndex: -1 });
      columnLookupKeys.push(allColKey);
    });
  } else {
    sortedColCombos.forEach((combo, gi) => {
      const labels = combo.map((c) => c.label);
      const ck = pathKeyOf(combo);
      spec.values.forEach((vs, vi) => {
        columns.push({ colLabels: labels, value: vs, valueIndex: vi, isTotal: false, groupIndex: gi });
        columnLookupKeys.push(ck);
      });
    });
    if (spec.colGrandTotals) {
      spec.values.forEach((vs, vi) => {
        columns.push({ colLabels: [], value: vs, valueIndex: vi, isTotal: true, groupIndex: -1 });
        columnLookupKeys.push(allColKey);
      });
    }
  }

  const rowValues = (rowPathKey: string): PivotComputedValue[] =>
    columns.map((col, ci) => {
      const list = agg.get(aggKeyOf(rowPathKey, columnLookupKeys[ci]));
      return finishAcc(list?.[col.valueIndex], col.value.agg);
    });
  const rowTotals = (rowPathKey: string): PivotComputedValue[] =>
    spec.values.map((vs, vi) => {
      const list = agg.get(aggKeyOf(rowPathKey, allColKey));
      return finishAcc(list?.[vi], vs.agg);
    });

  // ---- 行树与展开顺序 ----
  const rows: PivotComputedRow[] = [];
  // 值显示方式（PV2-6）要按行路径找基准格：记录每行的路径键与轴格子（前缀），
  // 并按层维护「标签 → 键」映射（差异档按基准项标签替换对应层的格子）。
  const rowEntries: { row: PivotComputedRow; pKey: string; prefix: AxisCell[] }[] = [];
  const levelKeyMaps = new Map<number, Map<string, string>>();
  const noteLevelKeys = (prefix: AxisCell[]): void => {
    prefix.forEach((cell, level) => {
      let m = levelKeyMaps.get(level);
      if (!m) {
        m = new Map<string, string>();
        levelKeyMaps.set(level, m);
      }
      const prev = m.get(cell.label);
      if (prev === undefined) m.set(cell.label, cell.key);
      else if (prev !== cell.key) m.set(cell.label, ""); // 同层同标签不同键（数值 1 与文本 "1"）：判歧义，差异档不找基准
    });
  };
  interface BuildNode {
    cell: AxisCell;
    prefix: AxisCell[];
    children: BuildNode[];
  }
  const buildLevel = (combos: AxisCell[][], level: number, prefix: AxisCell[]): BuildNode[] => {
    const groups = new Map<string, { cell: AxisCell; combos: AxisCell[][] }>();
    for (const combo of combos) {
      const cell = combo[level];
      let g = groups.get(cell.key);
      if (!g) {
        g = { cell, combos: [] };
        groups.set(cell.key, g);
      }
      g.combos.push(combo);
    }
    // ④1：本层字段的方向（spec.rows[level] 降序时反同类别内部的次序）
    const dir = rowDirAt(level);
    const sorted = [...groups.values()].sort((a, b) => compareAxis(a.cell, b.cell, lang, dir));
    return sorted.map((g) => {
      const nextPrefix = [...prefix, g.cell];
      return {
        cell: g.cell,
        prefix: nextPrefix,
        children: level + 1 < R ? buildLevel(g.combos, level + 1, nextPrefix) : [],
      };
    });
  };
  const visit = (nodes: BuildNode[], level: number): void => {
    for (const node of nodes) {
      const pathLabels = node.prefix.map((c) => c.label);
      const pKey = pathKeyOf(node.prefix);
      if (level < R - 1) {
        if (spec.rowSubtotals) {
          const r: PivotComputedRow = {
            kind: "subtotal",
            path: pathLabels,
            label: node.cell.label,
            level,
            values: rowValues(pKey),
            rowTotals: rowTotals(pKey),
          };
          rows.push(r);
          rowEntries.push({ row: r, pKey, prefix: node.prefix });
          noteLevelKeys(node.prefix);
        }
        visit(node.children, level + 1);
      } else {
        const r: PivotComputedRow = {
          kind: "leaf",
          path: pathLabels,
          label: node.cell.label,
          level,
          values: rowValues(pKey),
          rowTotals: rowTotals(pKey),
        };
        rows.push(r);
        rowEntries.push({ row: r, pKey, prefix: node.prefix });
        noteLevelKeys(node.prefix);
      }
    }
  };
  if (R === 0) {
    const emptyKey = pathKeyOf([]);
    const r: PivotComputedRow = {
      kind: "leaf",
      path: [],
      label: "",
      level: 0,
      values: rowValues(emptyKey),
      rowTotals: rowTotals(emptyKey),
    };
    rows.push(r);
    rowEntries.push({ row: r, pKey: emptyKey, prefix: [] });
  } else {
    const sortedCombos = [...rowCombos.values()].sort((a, b) => compareCombos(a, b, lang, rowDirAt));
    visit(buildLevel(sortedCombos, 0, []), 0);
  }

  const grandTotalKey = pathKeyOf([]);
  const grandTotal: PivotComputedRow = {
    kind: "grandTotal",
    path: [],
    label: grandTotalLabel,
    level: 0,
    values: rowValues(grandTotalKey),
    rowTotals: rowTotals(grandTotalKey),
  };
  rowEntries.push({ row: grandTotal, pKey: grandTotalKey, prefix: [] });

  // ---- 值显示方式（PV2-6，蓝本 §4：聚合值保留、显示值另出的纯函数后处理） ----
  const sdaPlans = spec.values.map((vs, vi) => {
    const mode: PivotShowDataAs | null = vs.showDataAs && vs.showDataAs !== "normal" ? vs.showDataAs : null;
    const plan: {
      vi: number;
      mode: PivotShowDataAs | null;
      /** difference：基准项标签 */
      baseItem: string;
      /** difference：基准字段的月/日读序（补修③：按列口径解析，读回 ISO 基准项不再取到镜像日期） */
      baseOrder?: PivotDateOrder;
      rowLevel: number;
      colPos: number;
      baseCol?: number;
    } = { vi, mode, baseItem: String(vs.baseItem ?? ""), rowLevel: -1, colPos: -1 };
    if (mode === "difference") {
      plan.rowLevel = vs.baseField !== undefined ? spec.rows.indexOf(vs.baseField) : -1;
      plan.colPos = vs.baseField !== undefined ? spec.cols.indexOf(vs.baseField) : -1;
      const bfCol = vs.baseField !== undefined ? validated.fieldIndex.get(vs.baseField) : undefined;
      if (bfCol !== undefined) {
        // 补修④：读源回报的列口径优先，columnDateOrder 只作兜底（§14.6-1，三处调用点之二）
        plan.baseOrder = options.dateOrders?.[bfCol] ?? columnDateOrder(dataRows.map((row) => (bfCol < row.length ? row[bfCol] : undefined)));
      }
      if (plan.colPos >= 0) {
        // 基准列：同一值字段的非总计列里找列标签 = 基准项的那一列（值显示方式按条目独立计算）；
        // 精确命中优先，桥只在基准项是读回的 ISO / 序列数形状时才用（补修③：按列口径，单解）
        const ci = columns.findIndex(
          (col) => !col.isTotal && col.valueIndex === vi && pivotLabelMatchesItem(col.colLabels[plan.colPos] ?? "", vs.baseItem ?? "", plan.baseOrder),
        );
        if (ci >= 0) plan.baseCol = ci;
      }
    }
    return plan;
  });
  if (sdaPlans.some((p) => p.mode)) {
    const ratio = (num: PivotComputedValue, den: PivotComputedValue): PivotComputedValue => {
      if (typeof num !== "number") return null;
      if (typeof den !== "number" || den === 0) return "#DIV/0!";
      return num / den;
    };
    for (const { row, prefix } of rowEntries) {
      row.displayValues = columns.map((col, ci) => {
        const plan = sdaPlans[col.valueIndex];
        if (!plan.mode) return row.values[ci];
        const v = row.values[ci];
        if (v === null) return null;
        switch (plan.mode) {
          case "percentOfTotal":
            // 分母=「总计行 × 总计列」的合计（grand 行的行总计，按值字段取；列总计开关关闭也存在）
            return ratio(v, grandTotal.rowTotals[col.valueIndex]);
          case "percentOfCol":
            // 分母=本列的列总计（总计行里该列的值）
            return ratio(v, grandTotal.values[ci]);
          case "percentOfRow":
            return ratio(v, row.rowTotals[col.valueIndex]);
          case "difference": {
            // 沿基准字段找基准格：行轴按「该层标签替换为基准项」找行键；列轴直接换基准列。
            // 精确命中（m.has）优先；桥只在基准项是读回的 ISO / 序列数形状时才走，且按列口径单解
            // （补修③：显示文本行的读序来自基准字段所在源列，镜像日期不再取到基准）
            if (plan.rowLevel >= 0 && prefix.length > plan.rowLevel) {
              const m = levelKeyMaps.get(plan.rowLevel);
              let baseKey: string | undefined;
              if (m) {
                if (m.has(plan.baseItem)) baseKey = m.get(plan.baseItem) || undefined;
                else {
                  for (const [lbl, key] of m) {
                    if (key && pivotLabelMatchesItem(lbl, plan.baseItem, plan.baseOrder)) {
                      baseKey = key;
                      break;
                    }
                  }
                }
              }
              if (baseKey) {
                const newPrefix = prefix.slice();
                newPrefix[plan.rowLevel] = { ...prefix[plan.rowLevel], key: baseKey };
                const list = agg.get(aggKeyOf(pathKeyOf(newPrefix), columnLookupKeys[ci]));
                if (list) {
                  const base = finishAcc(list[col.valueIndex], col.value.agg);
                  return typeof v === "number" && typeof base === "number" ? v - base : null;
                }
              }
              return null;
            }
            if (plan.colPos >= 0 && plan.baseCol !== undefined) {
              const base = row.values[plan.baseCol];
              return typeof v === "number" && typeof base === "number" ? v - base : null;
            }
            return null;
          }
          default:
            return v;
        }
      });
    }
  }

  return {
    fields: validated.fields,
    dataRows: effectiveRows.length,
    rowFields: spec.rows.slice(),
    colFields: spec.cols.slice(),
    columns,
    rows,
    grandTotal,
    capabilities,
    labels: {
      rowLabels: tIn(lang, "pivot.rowLabels"),
      columnLabels: tIn(lang, "pivot.columnLabels"),
      grandTotal: grandTotalLabel,
      blank: blankLabel,
      pageAll: tIn(lang, "pivot.pageAll"),
      pageMulti: tIn(lang, "pivot.pageMulti"),
    },
  };
}

/**
 * 字段列的去重标签清单（PV2-5，页字段下拉选项用）：与 computePivot 的轴单元同一套
 * 归一（数值 String(v)、布尔 TRUE/FALSE、空白取 pivot.blankLabel）与同一比较器排序。
 */
export function pivotAxisLabels(grid: PivotGrid, colIndex: number, options: PivotComputeOptions = {}): string[] {
  const lang = options.lang ?? getLang();
  const blankLabel = options.blankLabel ?? tIn(lang, "pivot.blankLabel");
  const byKey = new Map<string, AxisCell>();
  for (let r = 1; r < grid.length; r++) {
    const row = grid[r] ?? [];
    const cell = axisCell(colIndex < row.length ? row[colIndex] : undefined, blankLabel, `第 ${r + 1} 行`);
    if (!byKey.has(cell.key)) byKey.set(cell.key, cell);
  }
  return [...byKey.values()].sort((a, b) => compareAxis(a, b, lang)).map((c) => c.label);
}

/** 对比两个聚合值的辅助（测试/对拍用）：数值允许微小浮点误差。 */
export function pivotValuesEqual(a: PivotComputedValue, b: PivotComputedValue, eps = 1e-9): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= eps;
  return a === b;
}

/** 规划 §5.2.3 里的简写接口名：compute(spec, rawGrid) 等同于 computePivot */
export const compute = computePivot;

/**
 * 源网格某列的去重标签（PV2-6：差异档基准项下拉用；与 PV2-5 的 pivotAxisLabels 并存——
 * 语义不同：这里排除空白项、排序只服务下拉展示（数值升序在前、文本 localeCompare），
 * 不影响聚合与基准匹配。标签口径与 axisCell 一致（数值/布尔/错误码取 String）。
 */
export function pivotDistinctLabels(grid: PivotGrid, fieldIndex: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (let r = 1; r < grid.length; r++) {
    const row = grid[r];
    const v = fieldIndex >= 0 && fieldIndex < row.length ? row[fieldIndex] : undefined;
    if (v === null || v === undefined || v === "") continue;
    if (isPivotErrorCell(v)) {
      if (!seen.has(v.error)) {
        seen.add(v.error);
        out.push(v.error);
      }
      continue;
    }
    const s = typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : String(v);
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  }
  out.sort((a, b) => {
    const na = Number(a);
    const nb = Number(b);
    const aNum = a !== "" && Number.isFinite(na);
    const bNum = b !== "" && Number.isFinite(nb);
    if (aNum !== bNum) return aNum ? -1 : 1;
    if (aNum) return na - nb;
    return a.localeCompare(b, undefined, { numeric: true });
  });
  return out;
}
