/**
 * 图表在工作表上的位置与大小（像素），以及新图表的摆放。
 * 渲染图层（ChartOverlay）和摆放避让（chartWizard 的 placeChartAnchor）共用这里：
 * 以前两边各算一套——渲染按“从哪格到哪格”（导入的图），避让只看图自带的 width（没有就按 420 算），
 * 导入的图实际跨 8 列（704 像素）、避让却以为它只有 420，新图就压了上去。
 *
 * 纯逻辑：行高、列宽通过 sizeOf 传入，可以在 Node 里测。
 */
import type { ChartAnchor } from "./charts";

export type SizeOf = (kind: "row" | "col", index: number) => number;

/** 行头高、列头宽（与 ChartOverlay 一致） */
export const HEADER_W = 50;
export const HEADER_H = 24;
/** 图表挨着别的图表放时留的间距（像素）：自动摆放和拖动吸附都用它，不让两张图贴在一起 */
export const CHART_GAP_PX = 24;

/** 图表能缩到的最小尺寸（像素，表上坐标）：太小看不清里面的内容，拖动时夹住不翻转 */
export const CHART_MIN_W = 240;
export const CHART_MIN_H = 160;

export type SheetRect = { left: number; top: number; width: number; height: number };

/** 拖缩放手柄：n/s/e/w 四条边 + ne/nw/se/sw 四个角 */
export type ResizeHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/**
 * 拖手柄缩放：rect 是拖动前的图表矩形，(dx, dy) 是指针在表上的位移（已除以缩放）。
 * 被拖的边 / 角跟随指针，对边 / 角固定；宽高夹在最小尺寸内——指针越过对边时图不再变小、
 * 也不翻转（左 / 上边缘贴着固定下来的对边）。纯函数，可在 Node 里测。
 */
export function resizeRect(rect: SheetRect, handle: ResizeHandle, dx: number, dy: number, minW = CHART_MIN_W, minH = CHART_MIN_H): SheetRect {
  const east = handle.includes("e"), west = handle.includes("w");
  const south = handle.includes("s"), north = handle.includes("n");
  let width = rect.width, height = rect.height;
  if (east) width = Math.max(minW, rect.width + dx);
  if (west) width = Math.max(minW, rect.width - dx);
  if (south) height = Math.max(minH, rect.height + dy);
  if (north) height = Math.max(minH, rect.height - dy);
  return {
    left: west ? rect.left + rect.width - width : rect.left,
    top: north ? rect.top + rect.height - height : rect.top,
    width, height,
  };
}

/** 从第 0 行 / 列起，累加 count 个的高度 / 宽度 */
export function prefixSize(kind: "row" | "col", count: number, sizeOf: SizeOf): number {
  let n = 0;
  for (let i = 0; i < count; i++) n += sizeOf(kind, i);
  return n;
}

/**
 * 图在表上的矩形：相对网格左上角（含行头列头）。
 * 有 toCol / toRow（导入的两格锚定）时按“从哪格到哪格”算大小，否则用 width / height。
 * offX / offY 是拖动对齐时留在格子里的像素偏移（自动对齐用）。
 */
export function chartRect(anchor: ChartAnchor, sizeOf: SizeOf): SheetRect {
  let w = anchor.width ?? 420;
  let h = anchor.height ?? 260;
  if (anchor.toCol != null) w = Math.max(120, prefixSize("col", anchor.toCol, sizeOf) - prefixSize("col", anchor.col, sizeOf));
  if (anchor.toRow != null) h = Math.max(80, prefixSize("row", anchor.toRow, sizeOf) - prefixSize("row", anchor.row, sizeOf));
  return {
    left: HEADER_W + prefixSize("col", anchor.col, sizeOf) + (anchor.offX ?? 0),
    top: HEADER_H + prefixSize("row", anchor.row, sizeOf) + (anchor.offY ?? 0),
    width: Math.max(120, w),
    height: Math.max(80, h),
  };
}

/**
 * 新建图表的默认大小（返回表上像素 = 100% 缩放时的逻辑像素）。
 * 以前各处写死（AI 建图 720×420、界面向导 480×300、单独工作表 720×420）：用户屏幕偏小
 * （表格可视区域约 1280×533），720×420 占了可视高度近八成，太大；换大屏又显得小。
 * 规则：
 *  1) 先算“屏幕上希望它占多大”：宽 = 可视宽 × 42%（其余留给数据区）、高 = 可视高 × 58%（图偏高一点好看），
 *     并夹在 320×210 ~ 900×540 之间——可视区域特别小 / 特别大时不走极端；
 *  2) 除以工作表缩放换算成表上像素：这样任何缩放比例下图在屏幕上占的比例都差不多；
 *  3) 表上像素再夹在 240×160 ~ 1400×900：缩放很大时图不至于小到看不清里面的字，
 *     缩放很小时也不至于盖住太多格子；四舍五入成整数。
 * 入参不合法（宽高 ≤ 0、NaN、缩放 ≤ 0 或 NaN，比如量不到可视区域）时返回 640×380（保守的中间值）。
 * 纯函数，可在 Node 里测；可视区域 / 缩放的取值在 chartWizard.visibleGridSize 和各调用点。
 */
export function defaultChartSize(viewW: number, viewH: number, zoom: number): { width: number; height: number } {
  const ok = [viewW, viewH, zoom].every((n) => Number.isFinite(n)) && viewW > 0 && viewH > 0 && zoom > 0;
  if (!ok) return { width: 640, height: 380 };
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const screenW = clamp(viewW * 0.42, 320, 900);   // 屏幕上希望占的宽
  const screenH = clamp(viewH * 0.58, 210, 540);   // 屏幕上希望占的高
  return {
    width: Math.round(clamp(screenW / zoom, 240, 1400)),
    height: Math.round(clamp(screenH / zoom, 160, 900)),
  };
}

export function intersects(a: SheetRect, b: SheetRect): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

/** 第一个“上边缘 / 左边缘不小于 offset 像素”的行 / 列（最多看到 limit，防止死循环） */
export function indexAt(kind: "row" | "col", offset: number, sizeOf: SizeOf, limit = kind === "row" ? 1_048_576 : 16_384): number {
  const head = kind === "row" ? HEADER_H : HEADER_W;
  let i = 0, acc = head;
  while (acc < offset && i < limit) { acc += sizeOf(kind, i); i++; }
  return i;
}

/** 从 start 起，要盖住 px 像素需要多少行 / 列（至少 1） */
export function spanCount(kind: "row" | "col", start: number, px: number, sizeOf: SizeOf, limit = 2000): number {
  let n = 1, acc = 0;
  while (acc < px && n < limit) { acc += sizeOf(kind, start + n - 1); n++; }
  return Math.max(1, n - 1);
}

export type FindFreeSpotArgs = {
  /** 想放的位置（0 基行列） */
  col: number;
  row: number;
  width: number;
  height: number;
  sizeOf: SizeOf;
  /** 这张表上已有的图表在表上的矩形 */
  charts: SheetRect[];
  /** 这块行列范围里有没有有内容的格子 */
  filledRect: (row: number, col: number, rows: number, cols: number) => boolean;
  /** 往下排时最多排到这一行 */
  maxBottomRow: number;
};

/**
 * 给新图表找一块既不压已有图表、也不压数据的位置。
 * 从想放的位置起：压到图表就排到它下面，下面放不下就挪到它右边；
 * 压到数据就找“下面的空档”和“右边第一块空位”里离原位近的那个。
 */
export function findFreeSpot(a: FindFreeSpotArgs): { col: number; row: number } {
  const baseCol = Math.max(0, a.col), baseRow = Math.max(0, a.row);
  let col = baseCol, row = baseRow;
  const rectAt = (c: number, r: number): SheetRect => ({
    left: HEADER_W + prefixSize("col", c, a.sizeOf), top: HEADER_H + prefixSize("row", r, a.sizeOf), width: a.width, height: a.height,
  });
  const coversData = (c: number, r: number) => a.filledRect(r, c, spanCount("row", r, a.height, a.sizeOf), spanCount("col", c, a.width, a.sizeOf));
  const hitsChart = (c: number, r: number) => a.charts.some((o) => intersects(rectAt(c, r), o));
  const isFree = (c: number, r: number) => !hitsChart(c, r) && !coversData(c, r);
  for (let i = 0; i < 400; i++) {
    const hit = a.charts.find((o) => intersects(rectAt(col, row), o));
    if (hit) {
      const below = indexAt("row", hit.top + hit.height + CHART_GAP_PX, a.sizeOf);
      if (below + spanCount("row", below, a.height, a.sizeOf) - 1 <= a.maxBottomRow) { row = Math.max(row, below); continue; }
      col = Math.max(col, indexAt("col", hit.left + hit.width + CHART_GAP_PX, a.sizeOf));
      row = baseRow;
      continue;
    }
    if (coversData(col, row)) {
      let below: number | null = null;
      for (let r = row + spanCount("row", row, a.height, a.sizeOf); r + spanCount("row", r, a.height, a.sizeOf) - 1 <= a.maxBottomRow; r += spanCount("row", r, a.height, a.sizeOf)) {
        if (isFree(col, r)) { below = r; break; }
      }
      let right: number | null = null;
      for (let cc = col + 1; cc < col + 200; cc++) {
        if (isFree(cc, row)) { right = cc; break; }
      }
      const dBelow = below === null ? Infinity : (below - row) * 24;
      const dRight = right === null ? Infinity : (right - col) * 88;
      if (dBelow === Infinity && dRight === Infinity) break;
      if (dRight <= dBelow) { col = right as number; row = baseRow; continue; }
      row = below as number;
      continue;
    }
    return { col, row };
  }
  return { col, row };
}

/**
 * 拖动图表时的吸附（阈值以内最近的那个）：
 *  - 排整齐：左边 / 右边 / 中线对齐别的图表的边 / 中线；
 *  - 紧挨着放：贴到别的图表旁边，但留 CHART_GAP_PX 的间距（不贴边）；
 *  - 网格线：左边 / 上边落在附近的列 / 行分界线上。
 * 返回吸附后的位置和要画的参考线（guideX：竖线的横坐标；guideY：横线的纵坐标），都不吸附时为原位置、没有线。
 */
export function snapRect(moving: SheetRect, peers: SheetRect[], threshold = 8, grid: { xs?: number[]; ys?: number[] } = {}): { left: number; top: number; guideX: number | null; guideY: number | null } {
  const pick = (targets: { at: number; line: number }[], value: number): { at: number; line: number } | null => {
    let best: { at: number; line: number } | null = null;
    for (const t of targets) {
      const d = Math.abs(t.at - value);
      if (d <= threshold && (!best || d < Math.abs(best.at - value))) best = t;
    }
    return best;
  };
  const xs: { at: number; line: number }[] = [];
  const ys: { at: number; line: number }[] = [];
  for (const p of peers) {
    xs.push({ at: p.left, line: p.left }, { at: p.left + p.width - moving.width, line: p.left + p.width },
      { at: p.left + p.width + CHART_GAP_PX, line: p.left + p.width }, { at: p.left - moving.width - CHART_GAP_PX, line: p.left },
      { at: p.left + (p.width - moving.width) / 2, line: p.left + p.width / 2 });
    ys.push({ at: p.top, line: p.top }, { at: p.top + p.height - moving.height, line: p.top + p.height },
      { at: p.top + p.height + CHART_GAP_PX, line: p.top + p.height }, { at: p.top - moving.height - CHART_GAP_PX, line: p.top },
      { at: p.top + (p.height - moving.height) / 2, line: p.top + p.height / 2 });
  }
  for (const x of grid.xs ?? []) xs.push({ at: x, line: x });
  for (const y of grid.ys ?? []) ys.push({ at: y, line: y });
  const sx = pick(xs, moving.left), sy = pick(ys, moving.top);
  return { left: sx ? sx.at : moving.left, top: sy ? sy.at : moving.top, guideX: sx ? sx.line : null, guideY: sy ? sy.line : null };
}
