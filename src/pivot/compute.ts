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
import {
  PIVOT_AGGS,
  isPivotErrorCell,
  validatePivotSpec,
  type PivotAgg,
  type PivotCellValue,
  type PivotGrid,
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
}

export interface PivotComputedLabels {
  rowLabels: string;
  columnLabels: string;
  grandTotal: string;
  blank: string;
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

function compareAxis(a: AxisCell, b: AxisCell, lang: Lang): number {
  const rank: Record<AxisKind, number> = { n: 0, s: 1, b: 2, e: 3, m: 4 };
  if (a.kind !== b.kind) return rank[a.kind] - rank[b.kind];
  if (a.kind === "n") {
    const d = (a.num ?? 0) - (b.num ?? 0);
    if (d !== 0) return d;
  } else if (a.kind === "s" || a.kind === "e") {
    const d = String(a.value ?? "").localeCompare(String(b.value ?? ""), lang, { numeric: true, sensitivity: "base" });
    if (d !== 0) return d;
  } else if (a.kind === "b") {
    const d = Number(a.value) - Number(b.value);
    if (d !== 0) return d;
  }
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function compareCombos(a: AxisCell[], b: AxisCell[], lang: Lang): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = compareAxis(a[i], b[i], lang);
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

function addToAcc(acc: Acc, v: PivotCellValue): void {
  if (!isNonEmptyCell(v)) return;
  acc.count++;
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

function buildCapabilities(
  spec: PivotSpec,
  fieldIndex: Map<string, number>,
  dataRows: PivotCellValue[][],
  lang: Lang,
): PivotValueCapability[] {
  const stats = new Map<string, { numericCells: number; nonEmptyCells: number }>();
  for (const v of spec.values) {
    if (stats.has(v.field)) continue;
    const col = fieldIndex.get(v.field);
    let numericCells = 0;
    let nonEmptyCells = 0;
    if (col !== undefined) {
      for (const row of dataRows) {
        const value = col < row.length ? row[col] : undefined;
        if (!isNonEmptyCell(value)) continue;
        nonEmptyCells++;
        if (isNumericCell(value)) numericCells++;
      }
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
  return buildCapabilities(spec, validated.fieldIndex, rawGrid.slice(1), lang);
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
  const capabilities = buildCapabilities(spec, validated.fieldIndex, dataRows, lang);
  const bad = capabilities.find((c) => !c.allowed);
  if (bad?.reason) throw new Error(bad.reason);

  const idx = (field: string): number => {
    const i = validated.fieldIndex.get(field);
    if (i === undefined) throw new Error(`未知字段：${field}`);
    return i;
  };
  const rowIdx = spec.rows.map(idx);
  const colIdx = spec.cols.map(idx);
  const valueIdx = spec.values.map((v) => idx(v.field));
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

  for (let r = 0; r < dataRows.length; r++) {
    const row = dataRows[r];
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
          const ci = valueIdx[vi];
          addToAcc(list[vi], ci < row.length ? row[ci] : undefined);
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
  const sortedColCombos = [...colCombos.values()].sort((a, b) => compareCombos(a, b, lang));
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
    const sorted = [...groups.values()].sort((a, b) => compareAxis(a.cell, b.cell, lang));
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
          rows.push({
            kind: "subtotal",
            path: pathLabels,
            label: node.cell.label,
            level,
            values: rowValues(pKey),
            rowTotals: rowTotals(pKey),
          });
        }
        visit(node.children, level + 1);
      } else {
        rows.push({
          kind: "leaf",
          path: pathLabels,
          label: node.cell.label,
          level,
          values: rowValues(pKey),
          rowTotals: rowTotals(pKey),
        });
      }
    }
  };
  if (R === 0) {
    const emptyKey = pathKeyOf([]);
    rows.push({
      kind: "leaf",
      path: [],
      label: "",
      level: 0,
      values: rowValues(emptyKey),
      rowTotals: rowTotals(emptyKey),
    });
  } else {
    const sortedCombos = [...rowCombos.values()].sort((a, b) => compareCombos(a, b, lang));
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

  return {
    fields: validated.fields,
    dataRows: dataRows.length,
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
    },
  };
}

/** 对比两个聚合值的辅助（测试/对拍用）：数值允许微小浮点误差。 */
export function pivotValuesEqual(a: PivotComputedValue, b: PivotComputedValue, eps = 1e-9): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= eps;
  return a === b;
}

/** 规划 §5.2.3 里的简写接口名：compute(spec, rawGrid) 等同于 computePivot */
export const compute = computePivot;
