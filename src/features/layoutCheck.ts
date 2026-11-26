/**
 * 版面自检：找出“文字放不下”的格子，给 AI 在交付前核对（只读，不改表）。
 *
 * 两种放不下：
 *  - 行高不够：开了自动换行的格子折成了多行，行高却只够更少的行（文字被裁掉下面几行）。
 *    常见于“先把行设成固定高度，之后又写入更长的文字”——固定行高不会随内容变高。
 *  - 列宽不够：没开自动换行，文字比格子宽，右边又紧挨着有内容的格子（文字被截断）。
 *
 * 判定用画布量文字宽度 + 行高 / 列宽推算，是个估计；只用来“找可疑的格子”，
 * 修的时候交给引擎的自适应（sheet.command.set-row-is-auto-height），那里是精确的。
 */
import { colLetter } from "../cellRef";

const letterOf = colLetter;

/** 文字的样式信息（相对 cells 的下标由外层负责） */
export type LayoutCellInfo = { text: string; wrap: boolean; size: number; bold: boolean };
/** 合并区域（相对 cells 左上角的 0 基下标） */
export type LayoutMerge = { row: number; col: number; rows: number; cols: number };

export type LayoutIssue =
  | { kind: "row"; row: number; cell: string; height: number; needed: number; lines: number; sample: string }
  | { kind: "col"; col: number; cell: string; width: number; needed: number; sample: string };

export type LayoutInput = {
  /** [行][列]；从 (r0, c0) 起；空格子为 null */
  cells: (LayoutCellInfo | null)[][];
  r0: number;
  c0: number;
  /** 与 cells 的列一一对应（像素）；0 表示隐藏列 */
  colWidths: number[];
  /** 与 cells 的行一一对应（像素）；0 表示隐藏行 */
  rowHeights: number[];
  merges?: LayoutMerge[];
};

export type TextMeasure = (text: string, size: number, bold: boolean) => number;

let measureCtx: CanvasRenderingContext2D | null | undefined;

/** 文字宽度（像素）：有画布就实际量，没有（Node 测试）就按字号粗估 */
export const measureText: TextMeasure = (text, size, bold) => {
  if (typeof document !== "undefined") {
    try {
      measureCtx ??= document.createElement("canvas").getContext("2d");
      if (measureCtx) {
        measureCtx.font = `${bold ? "bold " : ""}${size}px Arial, "PingFang SC", "Microsoft YaHei", sans-serif`;
        return measureCtx.measureText(text).width;
      }
    } catch { /* 量不了就粗估 */ }
  }
  let w = 0;
  for (const ch of String(text ?? "")) w += ch.charCodeAt(0) > 255 ? size : size * 0.55;
  return w;
};

/** 一行文字需要的行高（11 号字约 18 像素，与引擎的自动行高一致） */
export function lineHeight(size: number): number {
  return Math.max(12, Math.round(size * 1.64));
}

/** 单元格里的文字折成几行（按可用宽度算；显式换行符各算一行） */
export function wrappedLines(text: string, size: number, bold: boolean, innerWidth: number, measure: TextMeasure = measureText): number {
  const inner = Math.max(10, innerWidth);
  let lines = 0;
  for (const seg of String(text ?? "").split("\n")) {
    const w = measure(seg, size, bold);
    lines += Math.max(1, Math.ceil(w / inner));
  }
  return Math.max(1, lines);
}

/** 把升序的行号合并成紧凑区间：[38, 39, 45] → ["38:39", "45:45"]（1 基，给 resize 的 range 用） */
export function rowSpans(rows: number[]): string[] {
  const sorted = [...new Set(rows)].sort((a, b) => a - b);
  const out: string[] = [];
  let start = -1, prev = -1;
  for (const r of sorted) {
    if (start < 0) { start = prev = r; continue; }
    if (r === prev + 1) { prev = r; continue; }
    out.push(`${start}:${prev}`); start = prev = r;
  }
  if (start >= 0) out.push(`${start}:${prev}`);
  return out;
}

/**
 * 找出放不下文字的格子（纯逻辑，可在 Node 里测）。
 * 返回的 row / col 是工作表里的 0 基下标；cell 是 A1 写法。
 */
export function findLayoutIssues(input: LayoutInput, measure: TextMeasure = measureText): LayoutIssue[] {
  const { cells, r0, c0, colWidths, rowHeights } = input;
  const rows = cells.length;
  if (!rows) return [];
  let cols = colWidths.length;
  for (const r of cells) if (r.length > cols) cols = r.length;
  const mergeStart = new Map<string, LayoutMerge>();
  const mergeInside = new Set<string>();
  for (const m of input.merges ?? []) {
    for (let r = m.row; r < m.row + m.rows; r++) {
      for (let c = m.col; c < m.col + m.cols; c++) {
        if (r === m.row && c === m.col) mergeStart.set(`${r},${c}`, m);
        else mergeInside.add(`${r},${c}`);
      }
    }
  }
  const textAt = (r: number, c: number) => cells[r]?.[c]?.text ?? "";
  const widthOf = (c: number, n: number) => { let w = 0; for (let i = c; i < c + n && i < cols; i++) w += Math.max(0, Number(colWidths[i]) || 0); return w; };
  const heightOf = (r: number, n: number) => { let h = 0; for (let i = r; i < r + n && i < rows; i++) h += Math.max(0, Number(rowHeights[i]) || 0); return h; };
  const sample = (t: string) => (t.length > 24 ? t.slice(0, 24) + "…" : t);
  const pad = 8; // 格子左右留白
  const issues: LayoutIssue[] = [];

  for (let r = 0; r < rows; r++) {
    if (!(Number(rowHeights[r]) > 0)) continue; // 隐藏行：看不到也无所谓裁不裁
    for (let c = 0; c < cols; c++) {
      const cell = cells[r]?.[c];
      if (!cell || !String(cell.text ?? "").trim()) continue;
      const key = `${r},${c}`;
      if (mergeInside.has(key)) continue; // 合并区域里只有左上角那格放文字
      if (!(Number(colWidths[c]) > 0)) continue; // 隐藏列
      const m = mergeStart.get(key);
      const boxW = widthOf(c, m?.cols ?? 1);
      const boxH = heightOf(r, m?.rows ?? 1);
      const size = cell.size > 0 ? cell.size : 11;
      const a1 = `${letterOf(c0 + c)}${r0 + r + 1}`;
      if (cell.wrap) {
        const lines = wrappedLines(cell.text, size, cell.bold, boxW - pad, measure);
        const needed = lines * lineHeight(size) + 4;
        if (boxH < needed - 2) issues.push({ kind: "row", row: r0 + r, cell: a1, height: boxH, needed, lines, sample: sample(cell.text) });
        continue;
      }
      const textW = measure(cell.text, size, cell.bold);
      if (textW <= boxW - 4) continue;
      // 不换行时文字会往右“溢出”到连续的空白格；碰到有内容的格子（或合并区域）为止
      let avail = boxW;
      for (let cc = c + (m?.cols ?? 1); cc < cols && avail < textW + 4; cc++) {
        const k = `${r},${cc}`;
        if (textAt(r, cc) || mergeInside.has(k) || mergeStart.has(k)) break;
        avail += Math.max(0, Number(colWidths[cc]) || 0);
      }
      if (textW > avail - 4) issues.push({ kind: "col", col: c0 + c, cell: a1, width: boxW, needed: Math.ceil(textW + pad), sample: sample(cell.text) });
    }
  }
  return issues;
}

/** 一次最多看多少：再大的表截掉并在 note 里说明，免得自检本身变慢 */
export const LAYOUT_CHECK_MAX_ROWS = 3000;
export const LAYOUT_CHECK_MAX_COLS = 60;
/** 最多对多少个“文字比格子宽”的格子查真实样式（换行 / 字号 / 加粗） */
const MAX_STYLE_LOOKUPS = 600;
const MAX_LISTED = 40;

/**
 * 对一张工作表做版面自检（只读）。range 省略时看已用区域。
 * 返回给 AI 的结构里带上“怎么修”：rowFix / colFix 可以直接当 resize 的 range 用。
 */
export function runLayoutCheck(sheet: any, range?: { row: number; col: number; rows: number; cols: number } | null) {
  const sheetName = String(sheet?.getSheetName?.() ?? "");
  const used = (() => { try { return sheet?.getDataRange?.()?.getRange?.() ?? null; } catch { return null; } })();
  if (!used && !range) return { sheet: sheetName, ok: true, checkedCells: 0, clippedRows: [], truncated: [], note: "这张表没有数据" };
  let r0 = range ? range.row : Number(used.startRow ?? 0);
  let c0 = range ? range.col : Number(used.startColumn ?? 0);
  let rows = range ? range.rows : Number(used.endRow ?? 0) - r0 + 1;
  let cols = range ? range.cols : Number(used.endColumn ?? 0) - c0 + 1;
  if (!(rows > 0) || !(cols > 0)) return { sheet: sheetName, ok: true, checkedCells: 0, clippedRows: [], truncated: [], note: "这张表没有数据" };
  const cut = rows > LAYOUT_CHECK_MAX_ROWS || cols > LAYOUT_CHECK_MAX_COLS;
  rows = Math.min(rows, LAYOUT_CHECK_MAX_ROWS);
  cols = Math.min(cols, LAYOUT_CHECK_MAX_COLS);
  let values: any[][] = [];
  try { values = sheet.getRange(r0, c0, rows, cols).getDisplayValues?.() ?? []; } catch { values = []; }
  const colWidths = Array.from({ length: cols }, (_, i) => Number(sheet.getColumnWidth?.(c0 + i) ?? 88));
  const rowHeights = Array.from({ length: rows }, (_, i) => Number(sheet.getRowHeight?.(r0 + i) ?? 24));
  const merges: LayoutMerge[] = [];
  try {
    for (const mr of sheet.getMergeData?.() ?? []) {
      const rg = mr?.getRange?.();
      if (!rg) continue;
      const row = Number(rg.startRow) - r0, col = Number(rg.startColumn) - c0;
      const mRows = Number(rg.endRow) - Number(rg.startRow) + 1, mCols = Number(rg.endColumn) - Number(rg.startColumn) + 1;
      if (row + mRows <= 0 || col + mCols <= 0 || row >= rows || col >= cols) continue;
      merges.push({ row, col, rows: mRows, cols: mCols });
    }
  } catch { /* 没有合并信息就当没有合并 */ }

  let lookups = 0, checked = 0;
  const cells = values.map((row, r) => (row ?? []).map((raw, c) => {
    const text = raw == null ? "" : String(raw);
    if (!text.trim()) return null;
    checked++;
    const info: LayoutCellInfo = { text, wrap: false, size: 11, bold: false };
    // 放得下的格子不可能被裁，不用查样式；只对“文字比格子宽”的格子查换行 / 字号 / 加粗
    if (measureText(text, 11, false) <= Math.max(0, colWidths[c] ?? 0) - 4 || lookups >= MAX_STYLE_LOOKUPS) return info;
    lookups++;
    try {
      const rng = sheet.getRange(r0 + r, c0 + c, 1, 1);
      info.wrap = !!rng.getWrap?.();
      const fs = Number(rng.getFontSize?.());
      if (fs > 0) info.size = fs;
      const fw = rng.getFontWeight?.();
      info.bold = fw === "bold" || Number(fw) >= 600;
    } catch { /* 查不到就按默认字体算 */ }
    return info;
  }));
  const issues = findLayoutIssues({ cells, r0, c0, colWidths, rowHeights, merges }, measureText);
  const clippedRows = issues.filter((i): i is Extract<LayoutIssue, { kind: "row" }> => i.kind === "row");
  const truncated = issues.filter((i): i is Extract<LayoutIssue, { kind: "col" }> => i.kind === "col");
  const rangeText = `${letterOf(c0)}${r0 + 1}:${letterOf(c0 + cols - 1)}${r0 + rows}`;
  const out: Record<string, any> = {
    sheet: sheetName,
    range: rangeText,
    checkedCells: checked,
    ok: issues.length === 0,
    clippedRows: clippedRows.slice(0, MAX_LISTED).map(({ row, ...rest }) => ({ row: row + 1, ...rest })),
    truncated: truncated.slice(0, MAX_LISTED).map(({ col, ...rest }) => ({ col: col + 1, ...rest })),
  };
  if (clippedRows.length > MAX_LISTED) out.clippedRowsOmitted = clippedRows.length - MAX_LISTED;
  if (truncated.length > MAX_LISTED) out.truncatedOmitted = truncated.length - MAX_LISTED;
  if (clippedRows.length) {
    out.rowFix = rowSpans(clippedRows.map((i) => i.row + 1)).join(",");
    out.rowFixHint = "行高不够（文字被裁）。修：task resize target=row range=<rowFix> auto=true，让行高按内容自适应；不要给固定 size。";
  }
  if (truncated.length) {
    out.colFix = [...new Set(truncated.map((i) => letterOf(i.col)))];
    out.colFixHint = "列宽不够且没开自动换行，文字被右边的格子挡住。修（二选一）：task format-style 给这些格子设 wrap=true；或 task resize target=col range=<列>:<列> auto=true。";
  }
  if (cut) out.note = `区域太大，只检查了左上角 ${rangeText}（最多 ${LAYOUT_CHECK_MAX_ROWS} 行 × ${LAYOUT_CHECK_MAX_COLS} 列）`;
  if (out.ok) out.note = "没有发现被裁的行或被截的列（按文字宽度和行高列宽估算）";
  return out;
}
