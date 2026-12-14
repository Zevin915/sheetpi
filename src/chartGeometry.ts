/**
 * AI 改图表的位置 / 大小（chart-update 的 anchor / width / height，chart-create 的 width / height），以及 chart-update 认识哪些参数。
 * 纯逻辑：不碰表格引擎、不碰文档。行高列宽和表的行列数由调用方从工作簿门面量出来（chartSheetBox），再用 box 传进来。
 * 单独成模块的原因：chartWizard.ts 顶层 import 了 univer（会带进引擎的 CSS 和浏览器依赖），在 Node 里导入不了，
 * 这段要能在 scripts/test-chart-wizards.ts 里直接测。
 */
import type { ChartAnchor } from "./charts";
import { CHART_MIN_H, CHART_MIN_W, chartRect, type SizeOf } from "./chartLayout";
import { colLetter, parseA1Range } from "./cellRef";

/** 改动图表「画什么」的参数（给了其中任何一个就按新参数重画）。aiUpdateChartWith 的结构分支用它判断 */
export const STRUCTURAL_KEYS = ["kind", "range", "categoryCol", "valueCols", "stack", "horizontal", "smooth", "dashed", "area", "secondaryAxis", "aggregate", "grouping"];

/** 管位置 / 大小的参数 */
export const GEOMETRY_KEYS: string[] = ["anchor", "anchorRow", "anchorCol", "width", "height"];
/** 外观参数（给了哪项改哪项） */
const STYLE_KEYS = ["title", "palette", "legend", "dataLabels", "subtitle", "xAxisTitle", "yAxisTitle", "yAxis2Title", "axisTitles", "axisUnit", "axisDecimals", "legendBorder", "seriesNames"];
/** 只有结构分支（按新参数重画）才用得上的两个 */
const STRUCTURAL_ONLY_KEYS = ["sheet", "aggregateFunc"];
/** chart-update 认识的全部参数（不含 id）。任务目录里 chart-update 声明的参数必须都在这里 */
export const CHART_UPDATE_KEYS: string[] = [...STRUCTURAL_KEYS, ...STRUCTURAL_ONLY_KEYS, ...STYLE_KEYS, ...GEOMETRY_KEYS];

/** 传进来的参数分成「会生效的」和「不认识的」。structural = 这次是否按新参数重画（只有那时 sheet / aggregateFunc 才有用） */
export function splitChartUpdateKeys(given: string[], structural: boolean): { applied: string[]; ignored: string[] } {
  const known = new Set<string>(structural ? CHART_UPDATE_KEYS : [...STYLE_KEYS, ...GEOMETRY_KEYS]);
  return { applied: given.filter((k) => known.has(k)), ignored: given.filter((k) => !known.has(k)) };
}

/** 「传了」的口径，和 aiUpdateChartWith 收集 given 的一致 */
const given_ = (v: unknown) => v !== undefined && v !== null && v !== "";

/** width / height 参数 → 整数像素。数字或数字串（可带 px）；不是正数就报错；没给返回 undefined */
export function chartPx(v: unknown, name: "width" | "height"): number | undefined {
  if (!given_(v)) return undefined;
  const n = typeof v === "number" ? v
    : typeof v === "string" && /^\d+(\.\d+)?\s*(px)?$/i.test(v.trim()) ? Number(v.trim().replace(/px/i, ""))
    : NaN;
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name}「${String(v)}」要是正数（像素），如 900`);
  return Math.round(n);
}

/** 夹到图表能缩到的最小尺寸；被夹了就带一句给模型看的说明 */
function atLeast(name: "width" | "height", px: number): { px: number; note: string | null } {
  const min = name === "width" ? CHART_MIN_W : CHART_MIN_H;
  return px < min ? { px: min, note: `${name} 小于最小${name === "width" ? "宽度" : "高度"}，已按 ${min} 像素放。` } : { px, note: null };
}

/** 图所在的表：量行列大小用 sizeOf，maxCol / maxRow 是这张表的列数 / 行数 */
export type ChartSheetBox = { sizeOf: SizeOf; maxCol: number; maxRow: number };

export type GeometryInput = { anchor?: unknown; anchorRow?: unknown; anchorCol?: unknown; width?: unknown; height?: unknown };

/** anchor 参数 → 左上角的格子（0 基）。只收一个格子：带工作表名、写成区域、超出这张表的范围都报错；没给返回 null */
function targetCell(p: GeometryInput, box?: ChartSheetBox): { col: number; row: number } | null {
  let cell: { col: number; row: number } | null = null;
  if (given_(p.anchor)) {
    const raw = String(p.anchor).trim();
    if (raw.includes("!")) throw new Error(`anchor 不能带工作表名（chart-update 不能把图移到别的表）：只给格子，如 A16（收到「${raw}」）`);
    const rg = parseA1Range(raw);
    if (!rg || rg.row < 0) throw new Error(`无法识别 anchor「${raw}」：要一个格子，如 A16`);
    if (rg.rows > 1 || rg.cols > 1) throw new Error(`anchor「${raw}」是一个区域：只给左上角那一格（${colLetter(rg.col)}${rg.row + 1}），大小用 width / height`);
    cell = { col: rg.col, row: rg.row };
  }
  const hasRow = given_(p.anchorRow), hasCol = given_(p.anchorCol);
  if (hasRow || hasCol) {
    // anchorRow / anchorCol 是 anchor 的 0 基写法（建图回执里就这么返回）。不带 anchor 时两个要一起给
    if (!cell && !(hasRow && hasCol)) throw new Error("anchorRow / anchorCol 要一起给（0 基），或者直接给 anchor（如 A16）");
    const num = (k: "anchorRow" | "anchorCol") => {
      const v = p[k], n = typeof v === "number" || (typeof v === "string" && v.trim() !== "") ? Number(v) : NaN;
      if (!Number.isInteger(n) || n < 0) throw new Error(`${k} 要是 0 基的非负整数（收到 ${k}=${String(v)}）`);
      return n;
    };
    const row = hasRow ? num("anchorRow") : cell!.row, col = hasCol ? num("anchorCol") : cell!.col;
    if (cell && (row !== cell.row || col !== cell.col)) throw new Error(`anchor「${String(p.anchor).trim()}」和 anchorRow=${String(p.anchorRow)} / anchorCol=${String(p.anchorCol)} 对不上：只传其中一种`);
    cell = { col, row };
  }
  if (cell && box && (cell.col >= box.maxCol || cell.row >= box.maxRow)) {
    throw new Error(`「${colLetter(cell.col)}${cell.row + 1}」超出了这张表的范围（这张表有 ${box.maxCol} 列、${box.maxRow} 行）：换一个表里的格子`);
  }
  return cell;
}

/** 两个锚点在表上是不是同一块地方（格子、格内偏移、宽高、「到哪格」都相同） */
export function sameChartAnchor(a: ChartAnchor, b: ChartAnchor): boolean {
  const f = (x: ChartAnchor) => [x.col, x.row, x.offX ?? 0, x.offY ?? 0, x.width ?? null, x.height ?? null, x.toCol ?? null, x.toRow ?? null]
    .map((v) => (v == null ? null : Number(v))).join(",");
  return f(a) === f(b);
}

export type ChartGeometryResult = {
  /** 新锚点（不改动入参）；没变时就是原来的对象 */
  anchor: ChartAnchor;
  /** 用到的参数：anchor / anchorRow / anchorCol / width / height */
  applied: string[];
  /** 给模型看的说明（被夹到最小尺寸时） */
  notes: string[];
  /** 和原来比是不是真的变了。没变就不要置 anchorMoved（存盘时不必改写导入图的 drawing） */
  changed: boolean;
};

/**
 * chart-update 的位置 / 大小参数 → 新锚点。
 *  - anchor：图左上角落在哪一格（A1 写法）；格内偏移 offX / offY 清 0（贴那一格的左上角）。没给就留在原来的格子。
 *  - width / height：表上像素（100% 缩放时的大小），四舍五入，夹到最小 240×160；没给的那一维不动。
 *  - 导入的「从哪格到哪格」的图（toCol / toRow）：位置或大小一改就改按大小记（和手动拖动一样），不然大小会随起点格变；
 *    这时没给的那一维要先量出现在的大小（box.sizeOf）。
 * 参数不合法都在这里抛错；调用方要在写模型之前调它。
 */
export function applyChartGeometry(old: ChartAnchor, p: GeometryInput, box?: ChartSheetBox): ChartGeometryResult {
  const cell = targetCell(p, box);
  const width = chartPx(p.width, "width"), height = chartPx(p.height, "height");
  const applied = GEOMETRY_KEYS.filter((k) => given_((p as Record<string, unknown>)[k]));
  // 什么都没变：左上角还在原来那一格的左上角，也没给大小。原样返回——导入的两格锚定图不会因此被改成按大小记（和手动拖动放回原处一样）
  if (width == null && height == null && cell && cell.col === Number(old.col) && cell.row === Number(old.row) && !(old.offX ?? 0) && !(old.offY ?? 0)) {
    return { anchor: old, applied, notes: [], changed: false };
  }
  const a: ChartAnchor = { ...old };
  if (a.toCol != null || a.toRow != null) {
    if (width == null || height == null) {
      if (!box) throw new Error("量不到这张图所在工作表的行列大小，改不了这张图的位置 / 大小");
      const cur = chartRect(old, box.sizeOf);     // 和渲染用的是同一个函数：量出来的就是现在看到的大小
      a.width = cur.width; a.height = cur.height;
    }
    delete a.toCol; delete a.toRow;
  }
  const notes: string[] = [];
  if (width != null) { const r = atLeast("width", width); a.width = r.px; if (r.note) notes.push(r.note); }
  if (height != null) { const r = atLeast("height", height); a.height = r.px; if (r.note) notes.push(r.note); }
  if (cell) { a.col = cell.col; a.row = cell.row; a.offX = 0; a.offY = 0; }
  const changed = !sameChartAnchor(a, old);
  return { anchor: changed ? a : old, applied, notes, changed };
}

/** chart-create 的大小：没给 width / height 用 fallback（按表格可视区域算出来的默认大小）；给了就夹到最小尺寸 */
export function chartCreateSize(p: { width?: unknown; height?: unknown }, fallback: { width: number; height: number }): { width: number; height: number } {
  const width = chartPx(p.width, "width"), height = chartPx(p.height, "height");
  return { width: atLeast("width", width ?? fallback.width).px, height: atLeast("height", height ?? fallback.height).px };
}

/** 图现在的表上大小（整数像素）。导入的「从哪格到哪格」的图没有记大小：给了 box 就按格子量，量不到为 null */
export function chartSizePx(anchor: ChartAnchor | undefined, box?: ChartSheetBox): { width: number | null; height: number | null } {
  const a = (anchor ?? {}) as ChartAnchor;
  if (a.toCol != null || a.toRow != null) {
    if (!box) return { width: null, height: null };
    const r = chartRect(a, box.sizeOf);
    return { width: Math.round(r.width), height: Math.round(r.height) };
  }
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
  return { width: n(a.width), height: n(a.height) };
}

/**
 * 从工作簿门面量出图所在的那张表：行高列宽、列数行数。按 sheetId 找（表改名后模型里的 sheetName 可能还是旧的）。
 * 找不到、或引擎抛错时返回 undefined：这时不查越界；非要量大小的改动会由 applyChartGeometry 报错。
 */
export function chartSheetBox(wb: any, chart: { sheetId?: string; sheetName?: string }): ChartSheetBox | undefined {
  try {
    const sid = String(chart?.sheetId ?? ""), name = String(chart?.sheetName ?? "");
    const sh = (sid && wb?.getSheetBySheetId?.(sid)) || (name && wb?.getSheetByName?.(name)) || null;
    if (!sh) return undefined;
    return {
      sizeOf: (kind, i) => Number(kind === "row" ? sh.getRowHeight(i) ?? 24 : sh.getColumnWidth(i) ?? 88),
      maxCol: Math.max(1, Number(sh.getMaxColumns?.() ?? 16384)),
      maxRow: Math.max(1, Number(sh.getMaxRows?.() ?? 1048576)),
    };
  } catch { return undefined; }
}
