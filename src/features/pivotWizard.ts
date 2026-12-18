// 数据透视表创建向导（B-b / PB-4，规划 §5.2.4）。
// 入口照 chartWizard.ts 的 onOpenSummaryWith：稀疏（大文件）模式不创建、转「汇总表」；
// 选区表头识别沿用它的做法（ensureSummarySelection 扩选 + summaryFields 同款标题行判定）。
// 纯函数部分（buildPivotSpec / pivotFieldNumFlags）不依赖 DOM，Node 测试可直接 import。
import type { Dispatch, RefObject, SetStateAction } from "react";
import { getLang, t, tf, type Lang } from "../i18n";
import { detectTitleRow } from "../charts";
import type { Doc } from "../appHelpers";
import {
  defaultValueCaption,
  pivotFieldNames,
  rangeRefFromSize,
  type PivotAgg,
  type PivotDateOrder,
  type PivotGrid,
  type PivotShowDataAs,
  type PivotSpec,
} from "../pivot/model";
import type { PivotDateGroupBy } from "../pivot/grouping";
import { pivotValueFieldCapabilities } from "../pivot/compute";
import { createPivotTable, readPivotSourceGrid } from "../pivot/pivotStore";

/** 弹窗里的配置：四个投放区的字段下标（对应 pivotFieldsState）+ 值字段聚合 + 页字段选中项 */
export interface PivotCfg {
  filters: number[];
  rows: number[];
  cols: number[];
  /**
   * 值字段以「条目」为单位（透视 v2 PV2-3，蓝本 §5.2 R6）：id 是条目唯一键，
   * 同一字段可以出现多条（不同聚合），不再按 field 去重。
   * PV2-6：showDataAs 值显示方式（常用五档，缺省 normal）；difference 档带
   * baseField（行/列字段的下标）与 baseItem（基准项标签）。
   */
  values: { id: string; field: number; agg: PivotAgg; showDataAs?: PivotShowDataAs; baseField?: number; baseItem?: string }[];
  /**
   * 页字段选中项（透视 v2 PV2-5）：键 = 字段下标的字符串（JSON 键只能字符串），
   * 值与 PivotSpec.filterSelections 同语义（标签 / 标签数组 / null=全部）。
   * 只对 filters 区里出现的字段生效；字段换区时留下的旧条目在 applyCfgToSpec 里被丢弃。
   */
  filterSelections?: Record<string, import("../pivot/model").PivotFilterSelection>;
  /**
   * 计算字段草稿（PV2-7，字段面板专用）：下标序 = spec.calcFields 序；
   * 值条目里的 field 下标在「源字段 + 计算字段」的组合字段表上（计算字段 = 源字段数 + 此处序号）。
   * 创建弹窗不带（undefined）；字段面板草稿总是带数组（可能为空）。
   */
  calcFields?: { name: string; formula: string }[];
  /** 字段分组（透视 v2 PV2-8）：字段下标 + 参数；只在行/列轴上的字段生效 */
  grouping?: { field: number; kind: "numeric" | "date"; start?: number; end?: number; interval?: number; by?: PivotDateGroupBy }[];
}

/** 组合字段表：源表头字段 + 计算字段名（PV2-7；值条目下标在它上面） */
export function pivotCombinedFields(fields: string[], calcFields?: { name: string; formula: string }[] | null): string[] {
  return [...fields, ...(calcFields ?? []).map((c) => c.name)];
}

let pivotValueSeq = 0;
/** 值字段条目 id（条目化后同一字段可多条值记录，key 用条目 id 而不是字段下标） */
export function nextPivotValueId(): string {
  pivotValueSeq += 1;
  return `pv${pivotValueSeq}`;
}

/** 打开弹窗时从选区读到的源：工作表名 + A1 区域（含表头行）+ 源网格。
 *  补修⑤（终验 §16.3 Z8）：dateOrders 是读源按列格式回报的月/日读序——预览与应用同口径。 */
export interface PivotSourceState {
  sheet: string;
  ref: string;
  grid: PivotGrid;
  dateOrders?: Record<number, PivotDateOrder>;
}

/** v1 限制源区域不超过 20 万格（规划 §5.6），超出提示改用汇总表 */
export const PIVOT_MAX_SOURCE_CELLS = 200000;

export const EMPTY_PIVOT_CFG: PivotCfg = { filters: [], rows: [], cols: [], values: [] };

export interface PivotWizardCtx {
  activeDocIsSparse: () => boolean;
  activeKeyRef: RefObject<string>;
  dirtyRef: RefObject<boolean>;
  docsRef: RefObject<Doc[]>;
  ensureSummarySelection: () => boolean;
  /** 下一个透视表名（PivotTable{n}；App 侧结合导入透视表名与会话记录取未用的号） */
  nextPivotName: () => string;
  /** 稀疏模式回退：转「汇总表」入口（App 的 onOpenSummary） */
  onOpenSummary: () => void;
  pivotCfg: PivotCfg;
  pivotFieldTypes: boolean[];
  pivotFieldsState: string[] | null;
  pivotSource: PivotSourceState | null;
  setDirty: Dispatch<SetStateAction<boolean>>;
  setPivotCfg: Dispatch<SetStateAction<PivotCfg>>;
  setPivotFieldTypes: Dispatch<SetStateAction<boolean[]>>;
  setPivotFieldsState: Dispatch<SetStateAction<string[] | null>>;
  setPivotSource: Dispatch<SetStateAction<PivotSourceState | null>>;
  setShowPivot: Dispatch<SetStateAction<boolean>>;
  setStatus: Dispatch<SetStateAction<string>>;
  showToast: (msg: string) => void;
}

/** 数值列启发式（与 chartWizard 的 onOpenSummaryWith 同一套口径，那里不导出、这里照抄一份） */
function isNumericLikeCell(v: unknown): boolean {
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
  const s = v.trim();
  if (!s) return false;
  // 纯整数编号（如 202601、订单号）视为文本
  if (/^-?\d+$/.test(s)) return false;
  if (/^-?[\d,]+(\.\d+)?%?$/.test(s)) return true;
  if (/^[-+]?[¥$€£]?\s*-?[\d,]+(\.\d+)?%?$/.test(s)) return true;
  return false;
}

/** 每列 ≥80% 非空格是数值才算数值列（与 onOpenSummaryWith 的 typeFlags 同口径） */
export function pivotFieldNumFlags(grid: PivotGrid): boolean[] {
  const header = grid[0] ?? [];
  return header.map((_, c) => {
    let nums = 0, nonEmpty = 0;
    for (let r = 1; r < grid.length; r++) {
      const v = grid[r][c];
      if (v === null || v === undefined || v === "") continue;
      nonEmpty++;
      if (isNumericLikeCell(v)) nums++;
    }
    return nonEmpty > 0 && nums / nonEmpty >= 0.8;
  });
}

/**
 * 由弹窗配置组装 PivotSpec（纯函数；caption 用 defaultValueCaption，布局固定紧凑）
 * 说明：创建弹窗的预览 / 确认用它；字段面板的改档不走它（会把小计/总计写死为开、
 * 按界面语言重生成值标题），面板用 applyCfgToSpec 只换四区、其余沿用原 spec。
 */
export function buildPivotSpec(
  cfg: PivotCfg,
  fields: string[],
  source: { sheet: string; ref: string },
  name: string,
  lang: Lang = getLang(),
): PivotSpec {
  // PV2-7：cfg 可带计算字段（创建弹窗当前不带；带上时下标在组合字段表上解析）
  const calc = Array.isArray(cfg.calcFields) ? cfg.calcFields : [];
  const all = pivotCombinedFields(fields, calc);
  const at = (i: number): string => all[i] ?? `#${i}`;
  // PV2-5：页字段选中项只保留仍在 filters 区的字段
  const filterSelections = collectCfgFilterSelections(cfg, fields);
  return {
    name,
    source: { sheet: source.sheet, ref: source.ref },
    // 占位宿主：validatePivotSpec（computePivot / 能力校验 / 预览都过它）要求非空；
    // createPivotTable 会把 host.sheet 替换成新表名、cell 缺省 A1，这个值永远不会被写出去
    host: { sheet: "__preview__", cell: "A1" },
    filters: cfg.filters.map(at),
    rows: cfg.rows.map(at),
    cols: cfg.cols.map(at),
    values: cfg.values.map((v) => ({
      field: at(v.field),
      agg: v.agg,
      caption: defaultValueCaption(at(v.field), v.agg, lang),
      ...(v.showDataAs && v.showDataAs !== "normal" ? { showDataAs: v.showDataAs } : {}),
      ...(v.showDataAs === "difference" && v.baseField !== undefined ? { baseField: at(v.baseField) } : {}),
      ...(v.showDataAs === "difference" && v.baseItem ? { baseItem: v.baseItem } : {}),
    })),
    ...(filterSelections ? { filterSelections } : {}),
    ...(calc.length ? { calcFields: calc.map((c) => ({ ...c })) } : {}),
    layout: "compact",
    rowSubtotals: true,
    rowGrandTotals: true,
    colGrandTotals: true,
  };
}

/** cfg.filterSelections → spec.filterSelections（键换回字段名；只留仍在 filters 区的字段；空则 undefined） */
function collectCfgFilterSelections(cfg: PivotCfg, fields: string[]): Record<string, import("../pivot/model").PivotFilterSelection> | undefined {
  const out: Record<string, import("../pivot/model").PivotFilterSelection> = {};
  for (const i of cfg.filters) {
    const sel = cfg.filterSelections?.[String(i)];
    if (sel !== undefined) out[fields[i] ?? `#${i}`] = sel;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * 字段面板的改档组装（透视 v2 PV2-3，蓝本 §5.2 R9）：只换四区，
 * source / name / host / layout / rowSubtotals / rowGrandTotals / colGrandTotals 沿用 base；
 * 值字段条目化——同一字段可多条值记录；没改聚合的条目沿用 base 的标题
 * （导入表在 Excel 里改过名的标题不被界面语言冲掉），改了聚合的才按界面语言重生成。
 */
export function applyCfgToSpec(
  base: PivotSpec,
  cfg: PivotCfg,
  fields: string[],
  lang: Lang = getLang(),
): PivotSpec {
  // PV2-7：fields 传组合字段表（源 + 计算字段）；面板草稿的 cfg.calcFields 总是有定义
  // （可能为空数组 = 删光），此时必须覆盖 base 的 calcFields，不能让 `...base` 把旧值带回来
  const calc = Array.isArray(cfg.calcFields) ? cfg.calcFields : [];
  const all = pivotCombinedFields(fields, calc);
  const at = (i: number): string => all[i] ?? `#${i}`;
  const baseValues = Array.isArray(base.values) ? base.values : [];
  const values = cfg.values.map((v) => {
    const name = at(v.field);
    const kept = baseValues.find((b) => b.field === name && b.agg === v.agg);
    return {
      field: name,
      agg: v.agg,
      caption: kept?.caption ?? defaultValueCaption(name, v.agg, lang),
      // 值显示方式（PV2-6）：草稿条目带了档位就换上（含差异档的基准字段/项），
      // 没带的沿用 base 同字段同聚合条目的档位（面板没动它就不改）
      ...(v.showDataAs !== undefined
        ? {
            showDataAs: v.showDataAs,
            ...(v.showDataAs === "difference" && v.baseField !== undefined
              ? { baseField: at(v.baseField), ...(v.baseItem ? { baseItem: v.baseItem } : {}) }
              : {}),
          }
        : kept?.showDataAs !== undefined
          ? {
              showDataAs: kept.showDataAs,
              ...(kept.baseField !== undefined ? { baseField: kept.baseField } : {}),
              ...(kept.baseItem !== undefined ? { baseItem: kept.baseItem } : {}),
            }
          : {}),
    };
  });
  // PV2-5：页字段选中项只保留仍在 filters 区的字段（字段换区后旧选中作废，与四区一致）；
  // 显式覆盖（含 undefined）——避免 base 里遗留的选中项透过 ...base 漏进新 spec
  const filterSelections = collectCfgFilterSelections(cfg, fields);
  const nextCalc = cfg.calcFields !== undefined
    ? cfg.calcFields.map((c) => ({ ...c }))
    : base.calcFields
      ? base.calcFields.map((c) => ({ ...c }))
      : undefined;
  // PV2-8：只保留仍在行/列轴上的分组（字段退出轴时分组随之失效，与 Excel 行为一致）
  const grouping = (cfg.grouping ?? [])
    .filter((g) => cfg.rows.includes(g.field) || cfg.cols.includes(g.field))
    .map((g) => ({
      field: at(g.field),
      kind: g.kind,
      ...(g.kind === "numeric"
        ? { start: g.start, end: g.end, interval: g.interval }
        : { by: g.by }),
    }));
  const out: PivotSpec = {
    ...base,
    filters: cfg.filters.map(at),
    rows: cfg.rows.map(at),
    cols: cfg.cols.map(at),
    values,
    filterSelections,
    // 分组显式覆盖 base（清空时必须抹掉 base.grouping——spread 会把它带回来，清除分组就不生效了）
    grouping: grouping.length ? grouping : undefined,
  };
  // ④（2026-12-18）：画布原生排序/筛选落在 spec.sorts / spec.fieldFilters 上——面板改档
  // 「只换四区」的约定要覆盖它们：只保留仍在行/列轴上的条目（字段退出轴随之失效，同分组的口径）
  const axisNames = new Set<string>([...out.rows, ...out.cols]);
  const sorts = (Array.isArray(base.sorts) ? base.sorts : []).filter((s) => axisNames.has(s.field));
  if (sorts.length) out.sorts = sorts.map((s) => ({ ...s }));
  else delete out.sorts;
  const fieldFilters: Record<string, string[]> = {};
  for (const [field, sel] of Object.entries(base.fieldFilters ?? {})) {
    if (axisNames.has(field) && Array.isArray(sel) && sel.length) fieldFilters[field] = [...sel];
  }
  if (Object.keys(fieldFilters).length) out.fieldFilters = fieldFilters;
  else delete out.fieldFilters;
  if (nextCalc && nextCalc.length) out.calcFields = nextCalc;
  else delete out.calcFields;
  return out;
}

/**
 * spec → cfg 反解（字段面板打开时回填当前四区；蓝本 §5.2）：
 * 以源表头字段名为准建「字段名 → 下标」映射；spec 里引用的字段在源表头找不到时抛错
 * （调用方据此判「不可改档」并提示，与蓝本 §2.1 第 12 条同口径）。
 * PV2-5：spec.filterSelections（字段名键）随 filters 区一起反解回 cfg（下标字符串键）。
 * PV2-7：计算字段按「源字段数 + 序号」落在组合字段表上，与 calcFields 一并回填草稿。
 */
export function cfgFromSpec(
  spec: PivotSpec,
  fields: string[],
  calcFields: { name: string; formula: string }[] = [],
): PivotCfg {
  const all = pivotCombinedFields(fields, calcFields);
  const idx = new Map<string, number>(all.map((n, i) => [n, i]));
  const at = (name: string): number => {
    const i = idx.get(name);
    if (i === undefined || i < 0) throw new Error(tf("pivot.pv2.fieldGone", { field: name }));
    return i;
  };
  const filters = (Array.isArray(spec.filters) ? spec.filters : []).map(at);
  const filterSelections: Record<string, import("../pivot/model").PivotFilterSelection> = {};
  for (const i of filters) {
    const sel = spec.filterSelections?.[fields[i] ?? ""];
    if (sel !== undefined) filterSelections[String(i)] = sel;
  }
  return {
    filters,
    rows: (Array.isArray(spec.rows) ? spec.rows : []).map(at),
    cols: (Array.isArray(spec.cols) ? spec.cols : []).map(at),
    values: (Array.isArray(spec.values) ? spec.values : []).map((v) => ({
      id: nextPivotValueId(),
      field: at(v.field),
      agg: v.agg,
      ...(v.showDataAs !== undefined ? { showDataAs: v.showDataAs } : {}),
      ...(v.showDataAs === "difference" && v.baseField !== undefined ? { baseField: at(v.baseField) } : {}),
      ...(v.showDataAs === "difference" && v.baseItem !== undefined ? { baseItem: v.baseItem } : {}),
    })),
    ...(Object.keys(filterSelections).length ? { filterSelections } : {}),
    calcFields: calcFields.map((c) => ({ ...c })),
    grouping: (Array.isArray(spec.grouping) ? spec.grouping : []).map((g) => ({
      field: at(g.field),
      kind: g.kind,
      ...(g.kind === "numeric" ? { start: g.start, end: g.end, interval: g.interval } : { by: g.by }),
    })),
  };
}

/** 打开透视弹窗（工具栏「数据透视表」按钮）。稀疏模式不创建，转「汇总表」并提示。 */
export async function onOpenPivotWith(ctx: PivotWizardCtx) {
  const { activeDocIsSparse, ensureSummarySelection, onOpenSummary, setPivotCfg, setPivotFieldTypes, setPivotFieldsState, setPivotSource, setShowPivot, showToast } = ctx;
  if (activeDocIsSparse()) {
    // 规划 v1 边界：大文件（稀疏）模式不支持创建透视表，转「汇总表」
    showToast(t("pivot.sparseFallback"));
    setShowPivot(false);
    onOpenSummary();
    return;
  }
  if (!ensureSummarySelection()) { showToast(t("chartWizard.noSummaryArea")); return; }
  // 动态 import：Node 测试只引本文件的纯函数，不该拉进 univer 的 CSS（summary → univer）
  const { summaryFields } = await import("../summary");
  // 与 onOpenSummaryWith 同款表头识别：合并大标题行不算表头（summaryFields 内部用 detectTitleRow）
  const info = summaryFields();
  if (!info) { showToast(t("chartWizard.selectHeaderArea")); return; }

  try {
    const { getAPI } = await import("../univer");
    const wb = (getAPI() as any).getActiveWorkbook();
    const sheet = wb?.getActiveSheet?.();
    if (!wb || !sheet) { showToast(t("pivot.err.noWorkbook")); return; }
    const sel = sheet.getSelection?.();
    const range = sel?.getActiveRangeList?.()?.getRanges?.()?.[0] ?? sel?.getActiveRange?.();
    if (!range) { showToast(t("chartWizard.selectHeaderArea")); return; }
    const values = range.getValues?.();
    const titleSkip = Array.isArray(values) && detectTitleRow(values).titleRow ? 1 : 0;
    const height = (range.getHeight?.() ?? 0) - titleSkip;
    const width = range.getWidth?.() ?? 0;
    if (height < 2 || width < 1) { showToast(t("pivot.err.needTwoRows")); return; }
    if (height * width > PIVOT_MAX_SOURCE_CELLS) { showToast(t("pivot.err.tooLarge")); return; }
    const startRow = range.getRow() + titleSkip; // 0 起（FRange 口径）
    const startCol = range.getColumn();
    const ref = rangeRefFromSize({ col: startCol + 1, row: startRow + 1 }, width, height);
    const sheetName = String(sheet.getSheetName?.() ?? "");
    // 补修⑤（Z8）：读源连列口径一起带回，预览与建表后的静态区一致
    const src = readPivotSourceGrid(wb, { sheet: sheetName, ref }, getLang());
    const grid = src.grid;
    const fields = pivotFieldNames(grid);
    setPivotFieldsState(fields);
    setPivotFieldTypes(pivotFieldNumFlags(grid));
    setPivotSource({ sheet: sheetName, ref, grid, ...(Object.keys(src.dateOrders).length ? { dateOrders: src.dateOrders } : {}) });
    setPivotCfg({ filters: [], rows: [], cols: [], values: [] });
    setShowPivot(true);
  } catch (e: any) {
    showToast(e?.message ?? String(e));
  }
}

/** 确认创建：校验 → createPivotTable → dirty + toast（PB-3 不管 dirty/toast，这里补） */
export async function onBuildPivotWith(ctx: PivotWizardCtx) {
  const { dirtyRef, nextPivotName, pivotCfg, pivotFieldsState, pivotSource, setDirty, setShowPivot, setStatus, showToast } = ctx;
  if (!pivotSource || !pivotFieldsState) { showToast(t("chartWizard.selectHeaderArea")); return; }
  if (!pivotCfg.values.length) { showToast(t("pivot.err.needValue")); return; }
  if (pivotCfg.values.length > 10) { showToast(t("pivot.err.tooManyValues")); return; }
  try {
    const lang = getLang();
    const spec = buildPivotSpec(pivotCfg, pivotFieldsState, pivotSource, nextPivotName(), lang);
    // 与引擎能力校验一致的 UI 侧拦截：非数值列只允许计数
    const caps = pivotValueFieldCapabilities(spec, pivotSource.grid, { lang });
    const bad = caps.find((c) => !c.allowed);
    if (bad?.reason) { showToast(bad.reason); return; }
    const r = await createPivotTable(spec, pivotSource.grid, { lang });
    dirtyRef.current = true; setDirty(true); setStatus(t("common.unsaved"));
    setShowPivot(false);
    showToast(tf("pivot.toast.created", { name: r.sheetName, rows: r.render.rows, cols: r.render.cols }));
  } catch (e: any) {
    showToast(e?.message ?? String(e));
  }
}
