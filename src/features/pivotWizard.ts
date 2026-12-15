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
  type PivotGrid,
  type PivotSpec,
} from "../pivot/model";
import { pivotValueFieldCapabilities } from "../pivot/compute";
import { createPivotTable, readPivotSourceGrid } from "../pivot/pivotStore";

/** 弹窗里的配置：四个投放区的字段下标（对应 pivotFieldsState）+ 值字段聚合 */
export interface PivotCfg {
  filters: number[];
  rows: number[];
  cols: number[];
  values: { field: number; agg: PivotAgg }[];
}

/** 打开弹窗时从选区读到的源：工作表名 + A1 区域（含表头行）+ 源网格 */
export interface PivotSourceState {
  sheet: string;
  ref: string;
  grid: PivotGrid;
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
  setPivotFieldMenu: Dispatch<SetStateAction<{ anchor: HTMLElement; index: number } | null>>;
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

/** 由弹窗配置组装 PivotSpec（纯函数；caption 用 defaultValueCaption，布局固定紧凑） */
export function buildPivotSpec(
  cfg: PivotCfg,
  fields: string[],
  source: { sheet: string; ref: string },
  name: string,
  lang: Lang = getLang(),
): PivotSpec {
  const at = (i: number): string => fields[i] ?? `#${i}`;
  return {
    name,
    source: { sheet: source.sheet, ref: source.ref },
    // 占位宿主：validatePivotSpec（computePivot / 能力校验 / 预览都过它）要求非空；
    // createPivotTable 会把 host.sheet 替换成新表名、cell 缺省 A1，这个值永远不会被写出去
    host: { sheet: "__preview__", cell: "A1" },
    filters: cfg.filters.map(at),
    rows: cfg.rows.map(at),
    cols: cfg.cols.map(at),
    values: cfg.values.map((v) => ({ field: at(v.field), agg: v.agg, caption: defaultValueCaption(at(v.field), v.agg, lang) })),
    layout: "compact",
    rowSubtotals: true,
    rowGrandTotals: true,
    colGrandTotals: true,
  };
}

/** 打开透视弹窗（工具栏「数据透视表」按钮）。稀疏模式不创建，转「汇总表」并提示。 */
export async function onOpenPivotWith(ctx: PivotWizardCtx) {
  const { activeDocIsSparse, ensureSummarySelection, onOpenSummary, setPivotCfg, setPivotFieldMenu, setPivotFieldTypes, setPivotFieldsState, setPivotSource, setShowPivot, showToast } = ctx;
  setPivotFieldMenu(null);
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
    const grid = readPivotSourceGrid(wb, { sheet: sheetName, ref }, getLang());
    const fields = pivotFieldNames(grid);
    setPivotFieldsState(fields);
    setPivotFieldTypes(pivotFieldNumFlags(grid));
    setPivotSource({ sheet: sheetName, ref, grid });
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
  if (pivotCfg.values.length > 3) { showToast(t("pivot.err.tooManyValues")); return; }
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
