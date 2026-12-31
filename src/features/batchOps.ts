/**
 * 助手「区域批量操作」五条指令的实现（docs/plan-20261215-batch-ops.md）：
 *   clear-range / copy-range / move-region / shift-range / autofill-range
 *
 * 分两段：
 *  - 纯函数段（不依赖 Univer / DOM，Node 里可由 scripts/test-batch-ops.ts 直接 import 测试）；
 *  - 执行器段（接 api，由 src/agent/toolRunner.ts 的 range_batch_op 分支调用）。
 *
 * 说明：这里不静态 import ../appHelpers、../meta、../commands、../univer —— 它们顶层会把
 * Univer 和 CSS 带进来，导致 Node 测试无法加载本模块（同 src/mergeDiscard.ts 的做法）。
 * 工作表名解析、整行整列展开按现有实现（meta.resolveSheet / appHelpers.expandWholeRange）的
 * 口径在本模块内实现，执行器与确认卡附注共用同一套函数，保证「确认卡上写的 = 实际会执行的」。
 */
import { t, tf, getLang } from "../i18n";
import { colLetter, parseColSpan, parseRowSpan } from "../cellRef";
import { filterHiddenRows } from "../cellRead";
import { ISheetClipboardService } from "@univerjs/preset-sheets-core";

const MAX_CELLS = 20000;

/* ========================================================================== */
/* 纯函数段                                                                    */
/* ========================================================================== */

export interface Rect { r1: number; c1: number; r2: number; c2: number } // 0 基、闭区间

function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** 按最后一个 "!" 拆工作表前缀，去掉成对引号（'a!b'!A1 → sheet="a!b", a1="A1"）。 */
export function splitSheetA1(text: string): { sheet?: string; a1: string } | null {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  const idx = raw.lastIndexOf("!");
  if (idx < 0) return { a1: raw };
  const a1 = raw.slice(idx + 1).trim();
  let sheet = raw.slice(0, idx).trim();
  if (!a1 || !sheet) return null;
  const q = sheet[0];
  if ((q === "'" || q === "\"") && sheet.length >= 2 && sheet[sheet.length - 1] === q) {
    sheet = sheet.slice(1, -1);
    sheet = q === "'" ? sheet.replace(/''/g, "'") : sheet.replace(/""/g, "\"");
  }
  if (!sheet) return null;
  return { sheet, a1 };
}

/** 解析普通 A1 区域（单格 / 区间；倒序区间按小的在前；去空白和 $）。不支持整行整列（需先展开）。 */
export function rectOf(a1: string): Rect | null {
  const text = String(a1 ?? "").replace(/\$/g, "").replace(/\s+/g, "").toUpperCase();
  if (!text) return null;
  const m = text.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
  if (!m) return null;
  const c1 = colIndex(m[1]);
  const r1 = Number(m[2]) - 1;
  const c2 = m[3] ? colIndex(m[3]) : c1;
  const r2 = m[4] ? Number(m[4]) - 1 : r1;
  if (![c1, r1, c2, r2].every(Number.isFinite) || r1 < 0 || r2 < 0 || c1 < 0 || c2 < 0) return null;
  return {
    r1: Math.min(r1, r2), c1: Math.min(c1, c2),
    r2: Math.max(r1, r2), c2: Math.max(c1, c2),
  };
}

export function a1Of(r: Rect): string {
  const a = `${colLetter(r.c1)}${r.r1 + 1}`;
  const b = `${colLetter(r.c2)}${r.r2 + 1}`;
  return a === b ? a : `${a}:${b}`;
}

export function cellsOf(r: Rect): number {
  if (r.r2 < r.r1 || r.c2 < r.c1) return 0;
  return (r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1);
}

export function classifyMerges(merges: Rect[], r: Rect): { inside: Rect[]; straddle: Rect[] } {
  const inside: Rect[] = [];
  const straddle: Rect[] = [];
  for (const m of merges) {
    const insideR = m.r1 >= r.r1 && m.r2 <= r.r2 && m.c1 >= r.c1 && m.c2 <= r.c2;
    if (insideR) { inside.push(m); continue; }
    const hits = !(m.r2 < r.r1 || m.r1 > r.r2 || m.c2 < r.c1 || m.c1 > r.c2);
    if (hits) straddle.push(m);
  }
  return { inside, straddle };
}

/** target 必须等于「source 加上单侧的一条带」；返回延伸方向，否则 null。 */
export function fillDirection(src: Rect, dst: Rect): "down" | "up" | "right" | "left" | null {
  const sameCols = src.c1 === dst.c1 && src.c2 === dst.c2;
  const sameRows = src.r1 === dst.r1 && src.r2 === dst.r2;
  if (sameCols && src.r1 === dst.r1 && dst.r2 > src.r2) return "down";
  if (sameCols && src.r2 === dst.r2 && dst.r1 < src.r1) return "up";
  if (sameRows && src.c1 === dst.c1 && dst.c2 > src.c2) return "right";
  if (sameRows && src.c2 === dst.c2 && dst.c1 < src.c1) return "left";
  return null;
}

/** 整行/整列移动到目标 start 后，源块的新起点（0 基）。 */
export function moveFinalStart(s: number, n: number, t: number): number {
  return t <= s ? t : t - n;
}

/**
 * Y1（验证报告 docs/verify-20261215-batch-ops.md）：整行/整列移动（引擎 mutation
 * `sheet.mutation.move-rows` / `move-columns`，AI、手动拖动、撤销/重做都走它）之后，
 * 大纲分组区间跟着数据重映射。引擎口径：把 [s, s+n) 挪到插入位置 t（「移到它前面」），
 * 落点 f = moveFinalStart(s, n, t)；夹在源和落点之间的行/列整体 ± n。
 *
 * 语义（glm-5.4 复验 2026-12-16 给出的参照实现 + N9 修正，穷举 14 行/组 1-5/带 1-3/全落点
 * 共 30540 种里 22244 种有唯一正确答案，正向反向可回原区间）：
 * 把分组每一行按行置换映射后排序——
 *  1) 映射后仍连续 → 直接用（组内换位、落点在组内自然覆盖，count 不变）；
 *  2) 不连续且被挪带原位置不在组内（= 落点插进了组里）→ 按插行语义把组撑大 count+n；
 *  3) 否则取最长的一段连续区间（N9：被带走的小段不该顶掉原处大头）；并列取含「组原首行
 *     映射位置」的那段；再并列取最靠上。
 * 分组的单区间模型表达不了「拆成两段」的真实落位，2) / 3) 是与插行 / 删行分支同风格的取舍。
 */
export function remapGroupForLineMove(
  kind: "row" | "col", start: number, count: number, s: number, n: number, t: number,
): { start: number; count: number } | null {
  if ((kind !== "row" && kind !== "col") || count <= 0) return { start, count };
  if (![start, count, s, n, t].every(Number.isFinite) || n <= 0) return { start, count };
  if (t === s || t === s + n) return { start, count }; // 同位（runMove 已拦，这里兜底）
  if (t > s && t < s + n) return { start, count };     // 落点在被挪带内部：引擎不会发这种参数
  const f = t <= s ? t : t - n;
  // 行置换：被挪带内的行平移到落点；夹在源和落点之间的行整体 ± n；其余不动
  const map = (r: number): number =>
    r >= s && r < s + n ? r - s + f
      : t <= s ? (r >= t && r < s ? r + n : r)
      : (r >= s + n && r < t ? r - n : r);
  const mapped: number[] = [];
  for (let r = start; r < start + count; r++) mapped.push(map(r));
  mapped.sort((a, b) => a - b);
  const contiguous = mapped.every((x, i) => i === 0 || x === mapped[i - 1] + 1);
  if (contiguous) return { start: mapped[0], count };
  const bandWasInGroup = start < s + n && start + count > s;
  if (!bandWasInGroup) return { start: Math.min(mapped[0], f), count: count + n }; // 落点插进组里：撑大
  // 带原位置在组内、映射后拆成多段（N9）：取最长的一段——被带走的小段不该顶掉原处大头；
  // 并列取含「组原首行映射位置」的那段；再并列取最靠上（防御，前两条已能定唯一）
  const firstMapped = map(start);
  const runs: Array<{ start: number; count: number }> = [];
  let rs = mapped[0], rk = 1;
  for (let i = 1; i < mapped.length; i++) {
    if (mapped[i] === rs + rk) rk++;
    else { runs.push({ start: rs, count: rk }); rs = mapped[i]; rk = 1; }
  }
  runs.push({ start: rs, count: rk });
  const inRun = (r: { start: number; count: number }, x: number) => x >= r.start && x < r.start + r.count;
  const best = runs.reduce((a, b) => {
    if (b.count !== a.count) return b.count > a.count ? b : a;
    const ia = inRun(a, firstMapped), ib = inRun(b, firstMapped);
    if (ia !== ib) return ia ? a : b;
    return b.start < a.start ? b : a;
  });
  return { start: best.start, count: best.count };
}

/**
 * 邻移的受影响的带。
 *  - insert down：range 下方（同列）会被推下去的带；insert right：range 右方（同行）的带
 *  - delete up：range 同列从 range 首行到已用区域末行的带；delete left：同理按列
 *  - delete 时 dropped = range 本身（被删掉的格子）
 */
export function shiftBand(
  r: Rect, used: Rect, op: "insert" | "delete", dir: "down" | "right" | "up" | "left",
): { band: Rect; dropped?: Rect } {
  let band: Rect;
  if (dir === "down") band = { r1: r.r2 + 1, c1: r.c1, r2: Math.max(r.r2, used.r2), c2: r.c2 };
  else if (dir === "right") band = { r1: r.r1, c1: r.c2 + 1, r2: r.r2, c2: Math.max(r.c2, used.c2) };
  else if (dir === "up") band = { r1: r.r1, c1: r.c1, r2: Math.max(r.r2, used.r2), c2: r.c2 };
  else band = { r1: r.r1, c1: r.c1, r2: r.r2, c2: Math.max(r.c2, used.c2) };
  return op === "delete" ? { band, dropped: r } : { band };
}

/** 有内容：v 非空（空串/纯空白不算），或有公式 f。 */
export function hasContent(cell: any): boolean {
  if (!cell) return false;
  const f = cell.f;
  if (f !== null && f !== undefined && String(f).trim() !== "") return true;
  const v = cell.v;
  if (v === null || v === undefined) return false;
  if (typeof v === "string" && v.trim() === "") return false;
  return true;
}

export function cellList(cells: string[], limit: number): { total: number; shown: string[] } {
  return { total: cells.length, shown: cells.slice(0, Math.max(0, limit)) };
}

/** copy-range 的目标落点：target 是单格时按 source 形状向右下展开；是区间时必须同尺寸，否则 null。 */
export function copyTargetRect(src: Rect, target: Rect): Rect | null {
  const sh = src.r2 - src.r1 + 1, sw = src.c2 - src.c1 + 1;
  if (target.r1 === target.r2 && target.c1 === target.c2) {
    return { r1: target.r1, c1: target.c1, r2: target.r1 + sh - 1, c2: target.c1 + sw - 1 };
  }
  if ((target.r2 - target.r1 + 1) === sh && (target.c2 - target.c1 + 1) === sw) return { ...target };
  return null;
}

export function sameRect(a: Rect, b: Rect): boolean {
  return a.r1 === b.r1 && a.c1 === b.c1 && a.r2 === b.r2 && a.c2 === b.c2;
}

/* ========================================================================== */
/* 执行器段                                                                    */
/* ========================================================================== */

export interface BatchEnv {
  api: any;
  mark(): void;
  /** 写入预查谓词（round 9；由调用方注入 sheetWriteBlocked——本模块刻意不静态依赖 appHelpers/univer）。
   *  rect 省略时按表级（工作表保护/工作簿只读）判定。返回三态：true=拒 / false=可写 / null=状态不可读
   *  （真值判断下 null 按「可写」放行，与 F3 口径一致）。 */
  writeBlocked?(sheet: any, rect?: Rect): boolean | null;
}

function listSep(): string {
  return t("common.listSeparator");
}

function normalizeSheetName(s: any): string {
  return String(s ?? "").replace(/\s+/g, "").replace(/[「」"'‘’“”]/g, "").toLowerCase();
}

function stripSheetSuffix(s: string): string {
  return s.replace(/(工作表|sheet|表)$/i, "");
}

/** 取工作表：没给表名取活动表；给了按 meta.resolveSheet 的口径模糊匹配（错误文案沿用 commands.*）。 */
function sheetOf(api: any, name?: any): any {
  const wb = api?.getActiveWorkbook?.();
  if (!wb) throw new Error(t("commands.noWorkbook"));
  if (name === undefined || name === null || String(name).trim() === "") {
    const active = wb.getActiveSheet?.();
    if (!active) throw new Error(t("commands.noActiveSheet"));
    return active;
  }
  const q = String(name);
  const sheets: any[] = wb.getSheets?.() ?? [];
  const entries = sheets.map((sh: any) => {
    const nm = String(sh?.getSheetName?.() ?? "");
    return { sh, name: nm, norm: normalizeSheetName(nm) };
  });
  const nq = normalizeSheetName(q);
  const exact = entries.filter((e) => e.norm === nq);
  if (exact.length === 1) return exact[0].sh;
  if (exact.length > 1) throw new Error(tf("commands.sheetAmbiguous", { name: q, list: exact.map((e) => e.name).join(listSep()) }));
  const includes = entries.filter((e) => e.norm.includes(nq) || nq.includes(e.norm));
  if (includes.length === 1) return includes[0].sh;
  if (includes.length > 1) throw new Error(tf("commands.sheetAmbiguous", { name: q, list: includes.map((e) => e.name).join(listSep()) }));
  const target = stripSheetSuffix(nq);
  const fuzzy = entries.filter((e) => stripSheetSuffix(e.norm) === target);
  if (fuzzy.length === 1) return fuzzy[0].sh;
  throw new Error(tf("commands.sheetNotFound", { name: q, list: entries.map((e) => e.name).join(listSep()) }));
}

function usedRect(sheet: any): Rect | null {
  try {
    const r = sheet?.getDataRange?.()?.getRange?.();
    if (!r) return null;
    return {
      r1: Number(r.startRow ?? 0), c1: Number(r.startColumn ?? 0),
      r2: Number(r.endRow ?? 0), c2: Number(r.endColumn ?? 0),
    };
  } catch {
    return null;
  }
}

/** 整行/整列写法（C:C、A:B、3:5）→ 已用区域内的 A1 区域；其它写法原样返回。
 *  口径同 appHelpers.expandWholeRange（这里内联一份，原因见文件头注释）。 */
function expandWholeRange(text: string, sheet: any): string {
  const raw = String(text ?? "").replace(/\$/g, "").replace(/\s+/g, "").trim();
  if (!raw) return raw;
  const used = usedRect(sheet);
  const maxRow = Math.max(0, Number(sheet?.getMaxRows?.() ?? 0) - 1);
  const maxCol = Math.max(0, Number(sheet?.getMaxColumns?.() ?? 0) - 1);
  const r1 = used ? Math.max(0, used.r1) : 0;
  const r2 = used ? Math.max(r1, used.r2) : Math.min(maxRow || 999, 999);
  const c1 = used ? Math.max(0, used.c1) : 0;
  const c2 = used ? Math.max(c1, used.c2) : Math.min(maxCol || 25, 25);
  const colSpan = raw.match(/^([A-Z]+):([A-Z]+)$/i);
  if (colSpan) {
    const span = parseColSpan(raw);
    if (!span) return raw;
    return `${colLetter(span[0])}${r1 + 1}:${colLetter(span[1])}${r2 + 1}`;
  }
  const rowSpan = parseRowSpan(raw);
  if (rowSpan) return `${colLetter(c1)}${rowSpan[0] + 1}:${colLetter(c2)}${rowSpan[1] + 1}`;
  return raw;
}

/** 整行/整列写法归一成 "C:C" / "C:E" / "3:5"；不是整行整列返回 undefined（回执里保留整列写法用）。 */
function wholeFormOf(a1: string): string | undefined {
  const raw = String(a1 ?? "").replace(/\$/g, "").replace(/\s+/g, "").trim();
  if (/^[A-Za-z]+:[A-Za-z]+$/.test(raw)) {
    const span = parseColSpan(raw);
    if (span) return `${colLetter(span[0])}:${colLetter(span[1])}`;
  }
  if (/^\d+:\d+$/.test(raw)) {
    const span = parseRowSpan(raw);
    if (span) return `${span[0] + 1}:${span[1] + 1}`;
  }
  return undefined;
}

interface Area { sheet: any; sheetName: string; rect: Rect; rangeA1: string; raw: string; wholeForm?: string }

/** 解析单表区域的参数：必填检查 → 表名解析 → 前缀校验 → 整行整列展开 → A1 解析 → 上限/越界。 */
function resolveArea(api: any, sheetParam: any, rawArg: any, argName: string): Area {
  if (rawArg === undefined || rawArg === null || String(rawArg).trim() === "") {
    throw new Error(tf("bo.needArg", { name: argName }));
  }
  const raw = String(rawArg);
  const parts = splitSheetA1(raw);
  if (!parts) throw new Error(tf("bo.badRange", { r: raw }));
  const sheet = sheetOf(api, sheetParam);
  const sheetName = String(sheet?.getSheetName?.() ?? "");
  if (parts.sheet !== undefined && normalizeSheetName(parts.sheet) !== normalizeSheetName(sheetName)) {
    throw new Error(tf("bo.sheetPrefix", { r: raw, a: parts.sheet, b: String(sheetParam ?? sheetName) }));
  }
  const wholeForm = wholeFormOf(parts.a1);
  const expanded = expandWholeRange(parts.a1, sheet);
  const rect = rectOf(expanded);
  if (!rect) throw new Error(tf("bo.badRange", { r: raw }));
  const rangeA1 = a1Of(rect);
  const n = cellsOf(rect);
  if (n > MAX_CELLS) throw new Error(tf("bo.tooLarge", { r: rangeA1, n, max: MAX_CELLS }));
  const rows = Number(sheet?.getMaxRows?.() ?? 0);
  const cols = Number(sheet?.getMaxColumns?.() ?? 0);
  if (rows <= 0 || cols <= 0 || rect.r2 >= rows || rect.c2 >= cols) {
    throw new Error(tf("bo.outOfBounds", { r: rangeA1, rows, cols }));
  }
  return { sheet, sheetName, rect, rangeA1, raw, wholeForm };
}

function cellShow(cell: any): string {
  if (!cell) return "";
  if (cell.v !== null && cell.v !== undefined && String(cell.v).trim() !== "") return String(cell.v);
  if (cell.f !== null && cell.f !== undefined && String(cell.f).trim() !== "") {
    const s = String(cell.f);
    return s.startsWith("=") ? s : `=${s}`;
  }
  return "";
}

interface CellScan { content: number; styled: number; either: number; styledOrCovered: number; eitherOrCovered: number; contentCells: string[]; formulas: number; formulaNoValue: number }

/** extraCover：额外算「受影响」的格子集合（键 "行:列" 0 基）——clear formats/all 时把完整在内的合并格算进去（Y4b）。 */
function scanCells(sheet: any, rect: Rect, extraCover?: Set<string>): CellScan {
  const h = Math.max(0, rect.r2 - rect.r1 + 1);
  const w = Math.max(0, rect.c2 - rect.c1 + 1);
  let matrix: any[][] = [];
  if (h > 0 && w > 0) {
    try { matrix = sheet.getRange(rect.r1, rect.c1, h, w).getCellDatas?.() ?? []; } catch { matrix = []; }
  }
  let content = 0, styled = 0, either = 0, styledOrCovered = 0, eitherOrCovered = 0, formulas = 0, formulaNoValue = 0;
  const contentCells: string[] = [];
  for (let i = 0; i < h; i++) {
    for (let j = 0; j < w; j++) {
      const cell = matrix?.[i]?.[j] ?? null;
      const hc = hasContent(cell);
      const hs = !!cell && cell.s !== undefined && cell.s !== null && cell.s !== "";
      const cov = extraCover ? extraCover.has(`${rect.r1 + i}:${rect.c1 + j}`) : false;
      if (cell && cell.f !== null && cell.f !== undefined && String(cell.f).trim() !== "") {
        formulas++;
        if (cell.v === null || cell.v === undefined) formulaNoValue++;
      }
      if (hc) {
        content++;
        contentCells.push(`${colLetter(rect.c1 + j)}${rect.r1 + i + 1}=${cellShow(cell)}`);
      }
      if (hs) styled++;
      if (hc || hs) either++;
      if (hs || cov) styledOrCovered++;
      if (hc || hs || cov) eitherOrCovered++;
    }
  }
  return { content, styled, either, styledOrCovered, eitherOrCovered, contentCells, formulas, formulaNoValue };
}

function mergeRects(sheet: any): Rect[] {
  try {
    const arr = sheet?.getMergeData?.() ?? [];
    return arr.map((m: any) => {
      let x: any = m;
      try { x = m?.getRange?.() ?? m?.range ?? m; } catch { /* 保持原对象 */ }
      return {
        r1: Number(x?.startRow ?? 0), c1: Number(x?.startColumn ?? 0),
        r2: Number(x?.endRow ?? 0), c2: Number(x?.endColumn ?? 0),
      };
    });
  } catch {
    return [];
  }
}

function hiddenRowsIn(sheet: any, rects: Rect[]): number[] {
  const hidden = filterHiddenRows(sheet);
  const out = new Set<number>();
  for (const r of rects) {
    for (const row of hidden) if (row >= r.r1 && row <= r.r2) out.add(row);
  }
  return [...out].sort((a, b) => a - b);
}

function joinCellTexts(cells: string[], limit: number): string {
  const { total, shown } = cellList(cells, limit);
  return shown.join(listSep()) + (total > shown.length ? "…" : "");
}

// --------------------------------------------------------------------------
// clear-range
// --------------------------------------------------------------------------

async function runClear(args: any, env: BatchEnv): Promise<Record<string, unknown>> {
  const api = env.api;
  const whatRaw = args?.what;
  const what = whatRaw === undefined || whatRaw === null ? "content" : String(whatRaw);
  if (what !== "content" && what !== "formats" && what !== "all") {
    throw new Error(tf("bo.badClearWhat", {}));
  }
  const area = resolveArea(api, args?.sheet, args?.range, "range");
  const { sheet, rect, rangeA1, sheetName } = area;

  // round 9：受保护表的清除先如实报保护原因——否则引擎的拒绝被吞成 res===false，
  // 落到下面的 bo.engineRefused，用户看到的是通用文案而不是「保护拦截」
  if (env.writeBlocked?.(sheet, rect)) {
    throw new Error(tf("tr.sheetProtectedWriteBlocked", { sheet: sheetName }));
  }

  const hidden = hiddenRowsIn(sheet, [rect]);
  if (hidden.length) {
    throw new Error(tf("bo.hiddenRows", {
      r: rangeA1, n: hidden.length, rows: hidden.map((i) => i + 1).join(listSep()),
    }));
  }

  const beforeMerges = mergeRects(sheet);
  const cls = classifyMerges(beforeMerges, rect);
  if ((what === "formats" || what === "all") && cls.straddle.length) {
    throw new Error(tf("bo.mergeStraddle", {
      r: rangeA1, cells: joinCellTexts(cls.straddle.map(a1Of), 20),
    }));
  }

  // Y4(b)（验证报告）：formats/all 遇到「只有无样式合并」的区域也要照常执行——
  // 清格式会拆掉这些合并，clearedCells 把完整在内的合并格算进去，确认卡说的才是实际会发生的
  const mergeCover: Set<string> | undefined = what === "content" ? undefined : (() => {
    const s = new Set<string>();
    for (const m of cls.inside) {
      for (let i = m.r1; i <= m.r2; i++) for (let j = m.c1; j <= m.c2; j++) s.add(`${i}:${j}`);
    }
    return s.size ? s : undefined;
  })();
  const scan = scanCells(sheet, rect, mergeCover);
  const clearedCells = what === "content" ? scan.content : what === "formats" ? scan.styledOrCovered : scan.eitherOrCovered;
  if (clearedCells === 0) {
    return { sheet: sheetName, range: rangeA1, what, changed: false, note: tf("bo.nothingToClear", {}) };
  }

  const wb = api.getActiveWorkbook();
  const cmd = what === "content"
    ? "sheet.command.clear-selection-content"
    : what === "formats"
      ? "sheet.command.clear-selection-format"
      : "sheet.command.clear-selection-all";
  let res: any;
  try {
    res = await api.executeCommand(cmd, {
      unitId: wb.getId(),
      subUnitId: sheet.getSheetId(),
      ranges: [{ startRow: rect.r1, endRow: rect.r2, startColumn: rect.c1, endColumn: rect.c2 }],
    });
  } catch (e: any) {
    throw new Error(tf("bo.engineThrew", { msg: String(e?.message ?? e) }));
  }
  if (res === false) throw new Error(tf("bo.engineRefused", {}));

  const mergesRemoved = what === "content" ? 0 : Math.max(0, beforeMerges.length - mergeRects(sheet).length);
  return {
    sheet: sheetName,
    range: rangeA1,
    what,
    clearedCells,
    ...(mergesRemoved > 0 ? { mergesRemoved } : {}),
    undoable: true,
  };
}

// --------------------------------------------------------------------------
// copy-range
// --------------------------------------------------------------------------

const PASTE_TYPE = {
  all: "default-paste",
  values: "special-paste-value",
  formulas: "special-paste-formula",
  formats: "special-paste-format",
  colWidths: "special-paste-col-width",
} as const;

export type CopyWhat = keyof typeof PASTE_TYPE;

// J1（验证报告）：枚举校验不能用 `in`——原型链上的 "constructor" / "toString" 会被放行；
// tsconfig 的 lib 还没有 Object.hasOwn，用 Set 挡
const PASTE_WHAT_KEYS: ReadonlySet<string> = new Set(Object.keys(PASTE_TYPE));

const toIrange = (r: Rect) => ({ startRow: r.r1, endRow: r.r2, startColumn: r.c1, endColumn: r.c2 });

/** 复制的源列被引擎的离散范围挖掉（通常是筛选隐藏行）时内部抛这个，不包成 engineThrew。 */
class CoverageError extends Error {}

/** K2：必须用 import 的标识符取服务；injector.get("sheet.clipboard-service") 会抛错。 */
export function clipboard(api: any): ISheetClipboardService {
  return api._injector.get(ISheetClipboardService) as ISheetClipboardService;
}

export async function paste(
  clip: ISheetClipboardService,
  from: { unitId: string; subUnitId: string },
  src: Rect,
  what: CopyWhat,
  to: { unitId: string; subUnitId: string },
  dst: Rect,
): Promise<boolean> {
  const anyClip = clip as any;
  const cc = anyClip.generateCopyContent(from.unitId, from.subUnitId, toIrange(src), { copyType: "COPY" });
  anyClip.copyContentCache().set(cc.copyId, {
    unitId: to.unitId,
    subUnitId: from.subUnitId, // 缓存条目记的是源表
    range: cc.discreteRange,
    matrix: cc.matrixFragment,
    copyType: "COPY",
    skipCellCopy: false,
  });
  try {
    // 兜底：筛选隐藏行可能被引擎从离散范围里挖掉；没覆盖整个 source 就按 hiddenRows 报
    const rowSet = new Set<number>((cc?.discreteRange?.rows ?? []).map(Number));
    const missing: number[] = [];
    for (let rr = src.r1; rr <= src.r2; rr++) if (!rowSet.has(rr)) missing.push(rr);
    if (missing.length) {
      throw new CoverageError(tf("bo.hiddenRows", {
        r: a1Of(src), n: missing.length, rows: missing.map((i) => i + 1).join(listSep()),
      }));
    }
    return await anyClip.pasteByCopyId(cc.copyId, PASTE_TYPE[what], {
      unitId: to.unitId,
      subUnitId: to.subUnitId, // 贴的目标表（跨表时和源表不同）
      range: toIrange(dst),
    });
  } finally {
    try { anyClip.setShowMenu(false); } catch { /* ignore */ }
    try { anyClip.copyContentCache().del(cc.copyId); } catch { /* ignore */ }
  }
}

/** 贴值前等公式缓存值就绪：每 20ms 轮询，最多 2000ms。 */
export async function waitValuesReady(sheet: any, rect: Rect): Promise<boolean> {
  const deadline = Date.now() + 2000;
  while (true) {
    if (scanCells(sheet, rect).formulaNoValue === 0) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 20));
  }
}

function restoreActiveSheet(wb: any, prev: any): void {
  try {
    if (!prev) return;
    const cur = wb?.getActiveSheet?.();
    if (cur && String(cur.getSheetId?.()) === String(prev.getSheetId?.())) return;
    prev.activate?.();
  } catch { /* 切回失败不影响结果 */ }
}

function countRefErrors(sheet: any, rect: Rect): number {
  const h = Math.max(0, rect.r2 - rect.r1 + 1);
  const w = Math.max(0, rect.c2 - rect.c1 + 1);
  if (!h || !w) return 0;
  let matrix: any[][] = [];
  try { matrix = sheet.getRange(rect.r1, rect.c1, h, w).getCellDatas?.() ?? []; } catch { return 0; }
  let n = 0;
  for (let i = 0; i < h; i++) {
    for (let j = 0; j < w; j++) {
      const cell = matrix?.[i]?.[j];
      if (cell && cell.f !== null && cell.f !== undefined && String(cell.f).includes("#REF!")) n++;
    }
  }
  return n;
}

/**
 * Y2（验证报告 docs/verify-20261215-batch-ops.md）：shift delete 的 refErrors 口径。
 * 全簿扫各表已用区域里含 #REF! 的公式，按「表名 + 公式文本」聚合出格子列表。
 * 用公式文本做身份：操作只是把原有断链公式挪位时，前后文本集合对得上，不会误报成新断链。
 */
function workbookRefErrors(api: any): Map<string, string[]> {
  const out = new Map<string, string[]>();
  try {
    const wb = api?.getActiveWorkbook?.();
    const sheets: any[] = wb?.getSheets?.() ?? [];
    for (const sheet of sheets) {
      const used = usedRect(sheet);
      if (!used) continue;
      const h = used.r2 - used.r1 + 1, w = used.c2 - used.c1 + 1;
      if (h <= 0 || w <= 0) continue;
      let matrix: any[][] = [];
      try { matrix = sheet.getRange(used.r1, used.c1, h, w).getCellDatas?.() ?? []; } catch { continue; }
      const name = String(sheet?.getSheetName?.() ?? "");
      for (let i = 0; i < h; i++) {
        for (let j = 0; j < w; j++) {
          const cell = matrix?.[i]?.[j];
          if (cell && cell.f !== null && cell.f !== undefined && String(cell.f).includes("#REF!")) {
            const key = `${name}!${colLetter(used.c1 + j)}${used.r1 + i + 1}`;
            const k = `${name}\u0000${String(cell.f)}`;
            const arr = out.get(k);
            if (arr) arr.push(key); else out.set(k, [key]);
          }
        }
      }
    }
  } catch { /* 扫不出来就当没有（与 countRefErrors 的兜底口径一致） */ }
  return out;
}

/** 前后做差：真正新产生的断引用（同文本格子数变多的才是新的）。 */
function diffRefErrors(before: Map<string, string[]>, after: Map<string, string[]>): { total: number; cells: string[] } {
  let total = 0;
  const cells: string[] = [];
  for (const [k, arr] of after) {
    const b = before.get(k)?.length ?? 0;
    if (arr.length > b) { total += arr.length - b; cells.push(...arr); }
  }
  return { total, cells };
}

async function runCopy(args: any, env: BatchEnv): Promise<Record<string, unknown>> {
  const api = env.api;
  const whatRaw = args?.what;
  const what = whatRaw === undefined || whatRaw === null ? "all" : String(whatRaw);
  // J1（验证报告）：不能用 `in`——原型链上的 "constructor" / "toString" 会被放行
  if (!PASTE_WHAT_KEYS.has(what)) throw new Error(tf("bo.badWhat", {}));
  const copyWhat = what as CopyWhat;

  const sourceSheetParam = (args?.sourceSheet !== undefined && args?.sourceSheet !== null && String(args.sourceSheet).trim() !== "")
    ? args.sourceSheet : args?.sheet;
  const srcArea = resolveArea(api, sourceSheetParam, args?.source, "source");
  const tgtArea = resolveArea(api, args?.sheet, args?.target, "target");
  // round 10（复审 residual）：copy 只写目标——源表只读不拦，目标表受保护即如实拒
  if (env.writeBlocked?.(tgtArea.sheet, tgtArea.rect) === true) {
    throw new Error(tf("tr.sheetProtectedWriteBlocked", { sheet: tgtArea.sheetName }));
  }
  const srcRect = srcArea.rect;
  const srcW = srcRect.c2 - srcRect.c1 + 1;
  const sourceDisplay = srcArea.wholeForm ?? srcArea.rangeA1;
  const tgt = tgtArea.rect;

  let dstRect: Rect;
  if (copyWhat === "colWidths") {
    // 列宽只看列：source 有几列，就从 target 的左上列开始贴几列
    dstRect = { r1: tgt.r1, c1: tgt.c1, r2: tgt.r2, c2: tgt.c1 + srcW - 1 };
  } else {
    const shaped = copyTargetRect(srcRect, tgt);
    if (!shaped) {
      throw new Error(tf("bo.shapeMismatch", { t: tgtArea.wholeForm ?? tgtArea.rangeA1, s: sourceDisplay }));
    }
    dstRect = shaped;
  }
  const rangeDisplay = tgtArea.wholeForm ?? a1Of(dstRect);

  // 目标越界（单格 target 按 source 形状展开后可能超出表边界）
  const tRows = Number(tgtArea.sheet?.getMaxRows?.() ?? 0);
  const tCols = Number(tgtArea.sheet?.getMaxColumns?.() ?? 0);
  if (dstRect.r2 >= tRows || dstRect.c2 >= tCols) {
    throw new Error(tf("bo.outOfBounds", { r: a1Of(dstRect), rows: tRows, cols: tCols }));
  }

  // 筛选隐藏行：源在 sourceSheet 上的行、目标在 sheet 上的行
  const srcHidden = hiddenRowsIn(srcArea.sheet, [srcRect]);
  if (srcHidden.length) {
    throw new Error(tf("bo.hiddenRows", {
      r: sourceDisplay, n: srcHidden.length, rows: srcHidden.map((i) => i + 1).join(listSep()),
    }));
  }
  const tgtHidden = hiddenRowsIn(tgtArea.sheet, [dstRect]);
  if (tgtHidden.length) {
    throw new Error(tf("bo.hiddenRows", {
      r: rangeDisplay, n: tgtHidden.length, rows: tgtHidden.map((i) => i + 1).join(listSep()),
    }));
  }

  // 合并检查
  let srcInsideMerges = 0;
  if (copyWhat !== "colWidths") {
    const sCls = classifyMerges(mergeRects(srcArea.sheet), srcRect);
    const tCls = classifyMerges(mergeRects(tgtArea.sheet), dstRect);
    if (sCls.straddle.length) {
      throw new Error(tf("bo.mergeStraddle", { r: sourceDisplay, cells: joinCellTexts(sCls.straddle.map(a1Of), 20) }));
    }
    if (tCls.straddle.length) {
      throw new Error(tf("bo.mergeStraddle", { r: rangeDisplay, cells: joinCellTexts(tCls.straddle.map(a1Of), 20) }));
    }
    if (copyWhat === "values" || copyWhat === "formulas") {
      if (sCls.inside.length) {
        throw new Error(tf("bo.mergeInSource", { r: sourceDisplay, cells: joinCellTexts(sCls.inside.map(a1Of), 20) }));
      }
      if (tCls.inside.length) {
        throw new Error(tf("bo.mergeInTarget", { r: rangeDisplay, cells: joinCellTexts(tCls.inside.map(a1Of), 20) }));
      }
    }
    if (copyWhat === "all" || copyWhat === "formats") srcInsideMerges = sCls.inside.length;
  }

  const samePos = String(srcArea.sheet?.getSheetId?.()) === String(tgtArea.sheet?.getSheetId?.())
    && sameRect(srcRect, dstRect);
  if (samePos && copyWhat !== "values") {
    return {
      sheet: tgtArea.sheetName, source: sourceDisplay, range: rangeDisplay, what: copyWhat,
      changed: false, note: tf("bo.samePositionNote", {}),
    };
  }

  const srcScan = scanCells(srcArea.sheet, srcRect);
  if (copyWhat === "values") {
    if (samePos && srcScan.formulas === 0) {
      return {
        sheet: tgtArea.sheetName, source: sourceDisplay, range: rangeDisplay, what: copyWhat,
        changed: false, note: tf("bo.noFormulasNote", {}),
      };
    }
    if (srcScan.formulas > 0) {
      const ready = await waitValuesReady(srcArea.sheet, srcRect);
      if (!ready) throw new Error(tf("bo.valuesNotReady", {}));
    }
  }

  const tgtScan = scanCells(tgtArea.sheet, dstRect);

  // Y3（验证报告）：源和目标都没有内容/样式/合并时，贴了也是空对空——按「什么都不会改就不执行」：
  // 回 changed:false、不进撤销栈、不置脏（colWidths 看不到列宽，不在判断内，照常执行）
  if (copyWhat !== "colWidths" && srcScan.either === 0 && srcInsideMerges === 0
    && tgtScan.either === 0
    && classifyMerges(mergeRects(tgtArea.sheet), dstRect).inside.length === 0) {
    return {
      sheet: tgtArea.sheetName, source: sourceDisplay, range: rangeDisplay, what: copyWhat,
      changed: false, note: tf("bo.nothingToCopy", {}),
    };
  }

  const clip = clipboard(api);
  const wb = api.getActiveWorkbook();
  const unitId = String(wb.getId());
  const prevActive = wb.getActiveSheet?.();
  const from = { unitId, subUnitId: String(srcArea.sheet.getSheetId()) };
  const to = { unitId, subUnitId: String(tgtArea.sheet.getSheetId()) };
  let ok = false;
  try {
    ok = await paste(clip, from, srcRect, copyWhat, to, dstRect);
  } catch (e: any) {
    if (e instanceof CoverageError) throw e;
    throw new Error(tf("bo.engineThrew", { msg: String(e?.message ?? e) }));
  } finally {
    restoreActiveSheet(wb, prevActive);
  }
  if (!ok) throw new Error(tf("bo.engineRefused", {}));

  const refErrors = (copyWhat === "formulas" || copyWhat === "all") ? countRefErrors(tgtArea.sheet, dstRect) : 0;
  const cross = String(srcArea.sheet?.getSheetId?.()) !== String(tgtArea.sheet?.getSheetId?.());
  return {
    sheet: tgtArea.sheetName,
    source: sourceDisplay,
    range: rangeDisplay,
    what: copyWhat,
    ...(copyWhat !== "colWidths" ? { cells: srcScan.content } : {}),
    ...(copyWhat === "values" ? { formulasReplaced: srcScan.formulas } : {}),
    ...(copyWhat !== "colWidths" && !samePos ? { overwrittenCells: tgtScan.content } : {}),
    ...(copyWhat === "colWidths" ? { colWidths: srcW } : {}),
    ...(srcInsideMerges > 0 ? { mergesSet: srcInsideMerges } : {}),
    ...(cross ? { sourceSheet: srcArea.sheetName } : {}),
    ...(refErrors > 0 ? { refErrors } : {}),
    undoable: true,
  };
}

// --------------------------------------------------------------------------
// move-region
// --------------------------------------------------------------------------

function intersectRect(a: Rect, b: Rect): Rect | null {
  const r1 = Math.max(a.r1, b.r1), c1 = Math.max(a.c1, b.c1);
  const r2 = Math.min(a.r2, b.r2), c2 = Math.min(a.c2, b.c2);
  return r1 <= r2 && c1 <= c2 ? { r1, c1, r2, c2 } : null;
}

/** 碰撞扫描的纯函数部分：矩阵（相对 dst 起点）+ 重叠矩形 → 有内容的格子列表（行优先）。 */
export function collisionCellsFrom(matrix: any[][], dst: Rect, overlap: Rect | null): string[] {
  const h = Math.max(0, dst.r2 - dst.r1 + 1), w = Math.max(0, dst.c2 - dst.c1 + 1);
  const out: string[] = [];
  for (let i = 0; i < h; i++) {
    for (let j = 0; j < w; j++) {
      const rr = dst.r1 + i, cc = dst.c1 + j;
      if (overlap && rr >= overlap.r1 && rr <= overlap.r2 && cc >= overlap.c1 && cc <= overlap.c2) continue;
      const cell = matrix?.[i]?.[j] ?? null;
      if (hasContent(cell)) out.push(`${colLetter(cc)}${rr + 1}=${cellShow(cell)}`);
    }
  }
  return out;
}

/** 落点里除了和 source 重叠的部分（同表）之外，有内容的格子 → "E2=old1" 列表（行优先）。 */
function collisionCells(tgtSheet: any, dst: Rect, srcSheetId: string, srcRect: Rect, tgtSheetId: string): string[] {
  const h = Math.max(0, dst.r2 - dst.r1 + 1), w = Math.max(0, dst.c2 - dst.c1 + 1);
  if (!h || !w) return [];
  let matrix: any[][] = [];
  try { matrix = tgtSheet.getRange(dst.r1, dst.c1, h, w).getCellDatas?.() ?? []; } catch { matrix = []; }
  const overlap = srcSheetId === tgtSheetId ? intersectRect(srcRect, dst) : null;
  return collisionCellsFrom(matrix, dst, overlap);
}

function moveCellsContext(api: any, args: any) {
  const srcArea = resolveArea(api, args?.sheet, args?.source, "source");
  const targetSheetParam = (args?.targetSheet !== undefined && args?.targetSheet !== null && String(args.targetSheet).trim() !== "")
    ? args.targetSheet : args?.sheet;
  const tgtArea = resolveArea(api, targetSheetParam, args?.target, "target");
  const srcRect = srcArea.rect;
  const sourceDisplay = srcArea.wholeForm ?? srcArea.rangeA1;
  const shaped = copyTargetRect(srcRect, tgtArea.rect);
  if (!shaped) {
    throw new Error(tf("bo.shapeMismatch", { t: tgtArea.wholeForm ?? tgtArea.rangeA1, s: sourceDisplay }));
  }
  const dstRect = shaped;
  const rangeDisplay = tgtArea.wholeForm ?? a1Of(dstRect);
  const tRows = Number(tgtArea.sheet?.getMaxRows?.() ?? 0);
  const tCols = Number(tgtArea.sheet?.getMaxColumns?.() ?? 0);
  if (dstRect.r2 >= tRows || dstRect.c2 >= tCols) {
    throw new Error(tf("bo.outOfBounds", { r: a1Of(dstRect), rows: tRows, cols: tCols }));
  }
  const samePos = String(srcArea.sheet?.getSheetId?.()) === String(tgtArea.sheet?.getSheetId?.())
    && sameRect(srcRect, dstRect);
  return { srcArea, tgtArea, srcRect, dstRect, sourceDisplay, rangeDisplay, samePos };
}

interface LineSpan { start: number; count: number; display: string }

function parseLineArg(rawArg: any, argName: string, by: "rows" | "cols", sheetName: string): LineSpan {
  if (rawArg === undefined || rawArg === null || String(rawArg).trim() === "") {
    throw new Error(tf("bo.needArg", { name: argName }));
  }
  const raw = String(rawArg);
  const parts = splitSheetA1(raw);
  if (!parts) throw new Error(tf("bo.badRange", { r: raw }));
  if (parts.sheet !== undefined && normalizeSheetName(parts.sheet) !== normalizeSheetName(sheetName)) {
    throw new Error(tf("bo.sheetPrefix", { r: raw, a: parts.sheet, b: sheetName }));
  }
  const a1 = parts.a1.replace(/\$/g, "").replace(/\s+/g, "").trim();
  if (by === "rows") {
    if (!/^\d+:\d+$/.test(a1)) throw new Error(tf("bo.needWholeForm", { by }));
    const span = parseRowSpan(a1);
    if (!span) throw new Error(tf("bo.badRange", { r: raw }));
    return { start: span[0], count: span[1] - span[0] + 1, display: `${span[0] + 1}:${span[1] + 1}` };
  }
  if (!/^[A-Za-z]+:[A-Za-z]+$/.test(a1)) throw new Error(tf("bo.needWholeForm", { by }));
  const span = parseColSpan(a1);
  if (!span) throw new Error(tf("bo.badRange", { r: raw }));
  return { start: span[0], count: span[1] - span[0] + 1, display: `${colLetter(span[0])}:${colLetter(span[1])}` };
}

function countHiddenRows(entries: { sheet: any; rect: Rect }[]): number {
  const seen = new Set<string>();
  for (const { sheet, rect } of entries) {
    const sid = String(sheet?.getSheetId?.() ?? "");
    for (const row of filterHiddenRows(sheet)) {
      if (row >= rect.r1 && row <= rect.r2) seen.add(`${sid}:${row}`);
    }
  }
  return seen.size;
}

async function runMove(args: any, env: BatchEnv): Promise<Record<string, unknown>> {
  const api = env.api;
  const byRaw = args?.by;
  const by = byRaw === undefined || byRaw === null ? "cells" : String(byRaw);
  if (by !== "cells" && by !== "rows" && by !== "cols") throw new Error(tf("bo.badBy", {}));

  if (by === "cells") {
    const ctx = moveCellsContext(api, args);
    const { srcArea, tgtArea, srcRect, dstRect, sourceDisplay, rangeDisplay, samePos } = ctx;
    // round 10（复审 residual）：move 双端都写（源清空 + 目标落格）——源或目标受保护即如实拒。
    // round 11（复审 finding 1）：报错点名**实际**受保护的那张表（跨表移动时源被拦不能再报目标名）
    const blockedMoveArea = env.writeBlocked?.(srcArea.sheet, srcArea.rect) === true
      ? srcArea
      : (env.writeBlocked?.(tgtArea.sheet, tgtArea.rect) === true ? tgtArea : null);
    if (blockedMoveArea) {
      throw new Error(tf("tr.sheetProtectedWriteBlocked", { sheet: blockedMoveArea.sheetName }));
    }
    const srcId = String(srcArea.sheet.getSheetId());
    const tgtId = String(tgtArea.sheet.getSheetId());
    if (samePos) {
      return { sheet: tgtArea.sheetName, source: sourceDisplay, range: rangeDisplay, by: "cells", changed: false, note: tf("bo.samePositionNote", {}) };
    }
    const sCls = classifyMerges(mergeRects(srcArea.sheet), srcRect);
    if (sCls.straddle.length) {
      throw new Error(tf("bo.mergeStraddle", { r: sourceDisplay, cells: joinCellTexts(sCls.straddle.map(a1Of), 20) }));
    }
    const tCls = classifyMerges(mergeRects(tgtArea.sheet), dstRect);
    const tHits = [...tCls.inside, ...tCls.straddle];
    if (tHits.length) {
      throw new Error(tf("bo.mergeInTarget", { r: rangeDisplay, cells: joinCellTexts(tHits.map(a1Of), 20) }));
    }
    const collision = collisionCells(tgtArea.sheet, dstRect, srcId, srcRect, tgtId);
    if (collision.length && args?.overwrite !== true) {
      throw new Error(tf("bo.moveCollision", { n: collision.length, cells: joinCellTexts(collision, 20) }));
    }
    const overwrite = collision.length > 0 && args?.overwrite === true;
    const srcScan = scanCells(srcArea.sheet, srcRect);
    // Y3：源没有内容/样式/合并、落点上也没有东西时，挪了也是空对空——不算改动（不进撤销栈、不置脏）
    if (srcScan.either === 0 && sCls.inside.length === 0 && collision.length === 0) {
      return {
        sheet: tgtArea.sheetName, source: sourceDisplay, range: rangeDisplay, by: "cells",
        changed: false, note: tf("bo.nothingToMove", {}),
      };
    }
    const hiddenCount = countHiddenRows([
      { sheet: srcArea.sheet, rect: srcRect },
      { sheet: tgtArea.sheet, rect: dstRect },
    ]);

    const wb = api.getActiveWorkbook();
    const unitId = String(wb.getId());
    const prevActive = wb.getActiveSheet?.();
    let res: any;
    try {
      res = await api.executeCommand("sheet.command.move-range", {
        fromUnitId: unitId, fromSubUnitId: srcId,
        toUnitId: unitId, toSubUnitId: tgtId,
        fromRange: toIrange(srcRect), toRange: toIrange(dstRect),
      });
    } catch (e: any) {
      throw new Error(tf("bo.engineThrew", { msg: String(e?.message ?? e) }));
    } finally {
      restoreActiveSheet(wb, prevActive);
    }
    if (res === false) throw new Error(tf("bo.engineRefused", {}));
    return {
      sheet: tgtArea.sheetName,
      source: sourceDisplay,
      range: rangeDisplay,
      by: "cells",
      movedCells: srcScan.content,
      ...(overwrite ? { overwrittenTotal: collision.length, overwritten: cellList(collision, 20).shown } : {}),
      ...(sCls.inside.length > 0 ? { mergesMoved: sCls.inside.length } : {}),
      ...(hiddenCount > 0 ? { hiddenRows: hiddenCount } : {}),
      ...(srcId !== tgtId ? { sourceSheet: srcArea.sheetName } : {}),
      undoable: true,
    };
  }

  // by=rows / cols：整行 / 整列换位置
  const sheet = sheetOf(api, args?.sheet);
  const sheetName = String(sheet?.getSheetName?.() ?? "");
  // round 10（复审 residual）：整行/整列移动会清源带 + 写目标带，受保护即如实拒
  if (env.writeBlocked?.(sheet) === true) {
    throw new Error(tf("tr.sheetProtectedWriteBlocked", { sheet: sheetName }));
  }
  const s = parseLineArg(args?.source, "source", by, sheetName);
  const tgtSpan = parseLineArg(args?.target, "target", by, sheetName);
  const maxRows = Number(sheet?.getMaxRows?.() ?? 0);
  const maxCols = Number(sheet?.getMaxColumns?.() ?? 0);
  const maxLines = by === "rows" ? maxRows : maxCols;
  const oob = () => new Error(tf("bo.outOfBounds", { r: s.display, rows: maxRows, cols: maxCols }));
  if (s.start + s.count - 1 >= maxLines) throw oob();
  const t = tgtSpan.start;
  if (t < 0 || t >= maxLines) throw oob();
  if (t === s.start || t === s.start + s.count) {
    return { sheet: sheetName, source: s.display, range: s.display, by, changed: false, note: tf("bo.samePositionNote", {}) };
  }
  if (t > s.start && t < s.start + s.count) {
    throw new Error(tf("bo.targetInsideSource", { s: s.display }));
  }
  const finalStart = moveFinalStart(s.start, s.count, t);
  const finalEnd = finalStart + s.count - 1;
  if (finalStart < 0 || finalEnd >= maxLines) throw oob();
  const finalDisplay = by === "rows"
    ? `${finalStart + 1}:${finalEnd + 1}`
    : `${colLetter(finalStart)}:${colLetter(finalEnd)}`;

  const band: Rect = by === "rows"
    ? { r1: s.start, c1: 0, r2: s.start + s.count - 1, c2: Math.max(0, maxCols - 1) }
    : { r1: 0, c1: s.start, r2: Math.max(0, maxRows - 1), c2: s.start + s.count - 1 };
  const movedCells = scanCells(sheet, band).content;

  const wb = api.getActiveWorkbook();
  const unitId = String(wb.getId());
  const subUnitId = String(sheet.getSheetId());
  let params: any;
  let cmd: string;
  if (by === "rows") {
    cmd = "sheet.command.move-rows";
    const range = { startRow: s.start, endRow: s.start + s.count - 1, startColumn: 0, endColumn: Math.max(0, maxCols - 1), rangeType: 1 };
    params = {
      unitId, subUnitId, range, fromRange: range,
      toRange: { startRow: t, endRow: t, startColumn: 0, endColumn: Math.max(0, maxCols - 1), rangeType: 1 },
    };
  } else {
    cmd = "sheet.command.move-cols";
    const range = { startRow: 0, endRow: Math.max(0, maxRows - 1), startColumn: s.start, endColumn: s.start + s.count - 1, rangeType: 2 };
    params = {
      unitId, subUnitId, range, fromRange: range,
      toRange: { startRow: 0, endRow: Math.max(0, maxRows - 1), startColumn: t, endColumn: t, rangeType: 2 },
    };
  }
  let res: any;
  try {
    res = await api.executeCommand(cmd, params);
  } catch (e: any) {
    throw new Error(tf("bo.engineThrew", { msg: String(e?.message ?? e) }));
  }
  if (res === false) throw new Error(tf("bo.engineRefused", {}));
  return { sheet: sheetName, source: s.display, range: finalDisplay, by, movedCells, undoable: true };
}

// --------------------------------------------------------------------------
// shift-range
// --------------------------------------------------------------------------

function resolveShiftArea(api: any, sheetParam: any, rawArg: any): Area {
  if (rawArg === undefined || rawArg === null || String(rawArg).trim() === "") {
    throw new Error(tf("bo.needArg", { name: "range" }));
  }
  const raw = String(rawArg);
  const parts = splitSheetA1(raw);
  if (!parts) throw new Error(tf("bo.badRange", { r: raw }));
  const sheet = sheetOf(api, sheetParam);
  const sheetName = String(sheet?.getSheetName?.() ?? "");
  if (parts.sheet !== undefined && normalizeSheetName(parts.sheet) !== normalizeSheetName(sheetName)) {
    throw new Error(tf("bo.sheetPrefix", { r: raw, a: parts.sheet, b: String(sheetParam ?? sheetName) }));
  }
  const a1 = parts.a1.replace(/\$/g, "").replace(/\s+/g, "").trim();
  if (/^[A-Za-z]+:[A-Za-z]+$/.test(a1) || /^\d+:\d+$/.test(a1)) {
    throw new Error(tf("bo.useRowsCols", {}));
  }
  const rect = rectOf(a1);
  if (!rect) throw new Error(tf("bo.badRange", { r: raw }));
  const rangeA1 = a1Of(rect);
  const n = cellsOf(rect);
  if (n > MAX_CELLS) throw new Error(tf("bo.tooLarge", { r: rangeA1, n, max: MAX_CELLS }));
  const rows = Number(sheet?.getMaxRows?.() ?? 0);
  const cols = Number(sheet?.getMaxColumns?.() ?? 0);
  if (rows <= 0 || cols <= 0 || rect.r2 >= rows || rect.c2 >= cols) {
    throw new Error(tf("bo.outOfBounds", { r: rangeA1, rows, cols }));
  }
  return { sheet, sheetName, rect, rangeA1, raw };
}

/** 邻移只认活动表：先激活目标表（即使已是活动表也 activate，注册快照 mergeData），执行完立刻切回。 */
async function withActiveSheet(wb: any, target: any, fn: () => Promise<any>): Promise<any> {
  const prev = wb?.getActiveSheet?.();
  try {
    target?.activate?.();
    return await fn();
  } finally {
    try {
      if (prev) {
        const cur = wb?.getActiveSheet?.();
        if (!cur || String(cur.getSheetId?.()) !== String(prev.getSheetId?.())) prev.activate?.();
      }
    } catch { /* 切回失败不影响结果 */ }
  }
}

async function runShift(args: any, env: BatchEnv): Promise<Record<string, unknown>> {
  const api = env.api;
  const area = resolveShiftArea(api, args?.sheet, args?.range);
  const { sheet, sheetName, rect, rangeA1 } = area;
  // round 10（复审 residual）：插入/删除单元格会推移区域内外的数据，受保护即如实拒
  if (env.writeBlocked?.(sheet, rect) === true) {
    throw new Error(tf("tr.sheetProtectedWriteBlocked", { sheet: sheetName }));
  }

  const opRaw = args?.op;
  if (opRaw === undefined || opRaw === null || String(opRaw).trim() === "") {
    throw new Error(tf("bo.needArg", { name: "op" }));
  }
  const op = String(opRaw);
  if (op !== "insert" && op !== "delete") throw new Error(tf("bo.badOp", {}));
  const allowed = op === "insert" ? ["down", "right"] as const : ["up", "left"] as const;
  const dirRaw = args?.direction;
  const direction = (dirRaw === undefined || dirRaw === null || String(dirRaw).trim() === ""
    ? (op === "insert" ? "down" : "up")
    : String(dirRaw)) as "down" | "right" | "up" | "left";
  if (!(allowed as readonly string[]).includes(direction)) {
    throw new Error(tf("bo.badDirection", { op, allowed: allowed.join(listSep()) }));
  }

  const merges = mergeRects(sheet);
  const intersects = (m: Rect, r: Rect) => !(m.r2 < r.r1 || m.r1 > r.r2 || m.c2 < r.c1 || m.c1 > r.c2);
  const used = usedRect(sheet) ?? { r1: rect.r1, c1: rect.c1, r2: rect.r2, c2: rect.c2 };

  let mergesMoved = 0;
  if (op === "delete") {
    const hits = merges.filter((m) => intersects(m, rect));
    if (hits.length) {
      throw new Error(tf("bo.mergeInDelete", { r: rangeA1, cells: joinCellTexts(hits.map(a1Of), 20) }));
    }
  } else {
    const zone: Rect = direction === "down"
      ? { r1: rect.r1, c1: rect.c1, r2: Math.max(rect.r2, used.r2), c2: rect.c2 }
      : { r1: rect.r1, c1: rect.c1, r2: rect.r2, c2: Math.max(rect.c2, used.c2) };
    const zCls = classifyMerges(merges, zone);
    if (zCls.straddle.length) {
      throw new Error(tf("bo.mergeStraddle", { r: rangeA1, cells: joinCellTexts(zCls.straddle.map(a1Of), 20) }));
    }
    mergesMoved = zCls.inside.length;
  }

  const { band, dropped } = shiftBand(rect, used, op, direction);
  const bandScan = scanCells(sheet, band);
  let discardedCells: string[] = [];
  let discardedTotal = 0;
  let shiftedCells = 0;
  if (op === "delete") {
    const droppedScan = scanCells(sheet, dropped ?? rect);
    discardedCells = droppedScan.contentCells;
    discardedTotal = droppedScan.content;
    const droppedInsideBand = intersectRect(band, dropped ?? rect);
    const droppedInBand = droppedInsideBand ? scanCells(sheet, droppedInsideBand).content : 0;
    shiftedCells = Math.max(0, bandScan.content - droppedInBand);
    if (discardedTotal === 0 && shiftedCells === 0) {
      return {
        sheet: sheetName, range: rangeA1, op, direction,
        changed: false, note: tf("bo.nothingToShiftNote", {}),
      };
    }
  } else {
    shiftedCells = bandScan.content;
  }

  const wb = api.getActiveWorkbook();
  const unitId = String(wb.getId());
  const subUnitId = String(sheet.getSheetId());
  const beforeRows = Number(sheet.getMaxRows?.() ?? 0);
  const beforeCols = Number(sheet.getMaxColumns?.() ?? 0);
  const cmd = op === "insert"
    ? (direction === "down" ? "sheet.command.insert-range-move-down" : "sheet.command.insert-range-move-right")
    : (direction === "up" ? "sheet.command.delete-range-move-up" : "sheet.command.delete-range-move-left");
  // Y2：delete 前把全簿 #REF! 公式记下来，执行后做差——只报真正新产生的断引用（原有 #REF! 挪位/被删不算，跨表也数）
  const refErrorsBefore = op === "delete" ? workbookRefErrors(api) : null;
  let res: any;
  try {
    res = await withActiveSheet(wb, sheet, () => api.executeCommand(cmd, {
      unitId, subUnitId, range: toIrange(rect),
    }));
  } catch (e: any) {
    throw new Error(tf("bo.engineThrew", { msg: String(e?.message ?? e) }));
  }
  if (res === false) throw new Error(tf("bo.engineRefused", {}));

  const afterRows = Number(sheet.getMaxRows?.() ?? 0);
  const afterCols = Number(sheet.getMaxColumns?.() ?? 0);
  const rowsAdded = Math.max(0, afterRows - beforeRows);
  const colsAdded = Math.max(0, afterCols - beforeCols);

  if (op === "insert") {
    return {
      sheet: sheetName,
      range: rangeA1,
      op,
      direction,
      shiftedCells,
      ...(rowsAdded > 0 ? { rowsAdded } : {}),
      ...(colsAdded > 0 ? { colsAdded } : {}),
      ...(mergesMoved > 0 ? { mergesMoved } : {}),
      undoable: true,
    };
  }
  const refErrorDiff = refErrorsBefore ? diffRefErrors(refErrorsBefore, workbookRefErrors(api)) : { total: 0, cells: [] };
  return {
    sheet: sheetName,
    range: rangeA1,
    op,
    direction,
    discardedTotal,
    discarded: cellList(discardedCells, 20).shown,
    shiftedCells,
    ...(refErrorDiff.total > 0 ? { refErrors: refErrorDiff.total, refErrorCells: cellList(refErrorDiff.cells, 20).shown } : {}),
    undoable: true,
  };
}

// --------------------------------------------------------------------------
// autofill-range
// --------------------------------------------------------------------------

const ENGINE_APPLY_TYPE = {
  series: "SERIES",
  copy: "COPY",
  formats: "ONLY_FORMAT",
  values: "NO_FORMAT",
} as const;

type AutofillApply = keyof typeof ENGINE_APPLY_TYPE;

const AUTOFILL_APPLY_KEYS: ReadonlySet<string> = new Set(Object.keys(ENGINE_APPLY_TYPE));

function autofillOutsideRect(src: Rect, tgt: Rect, dir: "down" | "up" | "right" | "left"): Rect {
  if (dir === "down") return { r1: src.r2 + 1, c1: src.c1, r2: tgt.r2, c2: src.c2 };
  if (dir === "up") return { r1: tgt.r1, c1: src.c1, r2: src.r1 - 1, c2: src.c2 };
  if (dir === "right") return { r1: src.r1, c1: src.c2 + 1, r2: src.r2, c2: tgt.c2 };
  return { r1: src.r1, c1: tgt.c1, r2: src.r2, c2: src.c1 - 1 };
}

async function runAutofill(args: any, env: BatchEnv): Promise<Record<string, unknown>> {
  const api = env.api;
  const applyRaw = args?.applyType;
  const applyType = applyRaw === undefined || applyRaw === null ? "series" : String(applyRaw);
  // J1（验证报告）：不能用 `in`——原型链上的 "toString" 会被放行
  if (!AUTOFILL_APPLY_KEYS.has(applyType)) throw new Error(tf("bo.badApplyType", {}));
  const apply = applyType as AutofillApply;

  const srcArea = resolveArea(api, args?.sheet, args?.source, "source");
  const tgtArea = resolveArea(api, args?.sheet, args?.target, "target");
  // round 10（复审 residual）：autofill 向目标带写内容/格式，源或目标受保护即如实拒
  if (env.writeBlocked?.(srcArea.sheet, srcArea.rect) === true || env.writeBlocked?.(tgtArea.sheet, tgtArea.rect) === true) {
    throw new Error(tf("tr.sheetProtectedWriteBlocked", { sheet: tgtArea.sheetName }));
  }
  const { sheet, sheetName } = srcArea;
  const srcRect = srcArea.rect;
  const tgtRect = tgtArea.rect;
  const sourceDisplay = srcArea.wholeForm ?? srcArea.rangeA1;
  const targetDisplay = tgtArea.wholeForm ?? tgtArea.rangeA1;

  if (sameRect(srcRect, tgtRect)) {
    return {
      sheet: sheetName, source: sourceDisplay, range: targetDisplay, applyType: apply,
      changed: false, note: tf("bo.samePositionNote", {}),
    };
  }
  const direction = fillDirection(srcRect, tgtRect);
  if (!direction) {
    throw new Error(tf("bo.badFillTarget", { s: sourceDisplay, t: targetDisplay }));
  }
  const outside = autofillOutsideRect(srcRect, tgtRect, direction);
  const intersects = (m: Rect, r: Rect) => !(m.r2 < r.r1 || m.r1 > r.r2 || m.c2 < r.c1 || m.c1 > r.c2);

  const merges = mergeRects(sheet);
  const sCls = classifyMerges(merges, srcRect);
  if (sCls.straddle.length) {
    throw new Error(tf("bo.mergeStraddle", { r: sourceDisplay, cells: joinCellTexts(sCls.straddle.map(a1Of), 20) }));
  }
  const outsideMergesBefore = merges.filter((m) => intersects(m, outside));
  if (outsideMergesBefore.length) {
    throw new Error(tf("bo.mergeInFill", { r: targetDisplay, cells: joinCellTexts(outsideMergesBefore.map(a1Of), 20) }));
  }

  const hidden = hiddenRowsIn(sheet, [tgtRect]);
  if (hidden.length) {
    throw new Error(tf("bo.hiddenRows", {
      r: targetDisplay, n: hidden.length, rows: hidden.map((i) => i + 1).join(listSep()),
    }));
  }

  const srcScan = scanCells(sheet, srcRect);
  const outBefore = scanCells(sheet, outside);
  // Y3：源没有内容/样式/合并、延伸区里也没有东西时，填了也是空对空——不算改动（不进撤销栈、不置脏）
  if (srcScan.either === 0 && sCls.inside.length === 0 && outBefore.either === 0) {
    return {
      sheet: sheetName, source: sourceDisplay, range: targetDisplay, applyType: apply,
      changed: false, note: tf("bo.nothingToFill", {}),
    };
  }
  const overwritten = apply === "formats" ? 0 : outBefore.content;

  const wb = api.getActiveWorkbook();
  const unitId = String(wb.getId());
  const prevActive = wb.getActiveSheet?.();
  let res: any;
  try {
    res = await api.executeCommand("sheet.command.auto-fill", {
      unitId,
      subUnitId: String(sheet.getSheetId()),
      sourceRange: toIrange(srcRect),
      targetRange: toIrange(tgtRect),
      applyType: ENGINE_APPLY_TYPE[apply],
    });
  } catch (e: any) {
    throw new Error(tf("bo.engineThrew", { msg: String(e?.message ?? e) }));
  } finally {
    restoreActiveSheet(wb, prevActive);
  }
  if (res === false) throw new Error(tf("bo.engineRefused", {}));

  const outScan = scanCells(sheet, outside);
  const filledCells = apply === "formats" ? outScan.styled : outScan.content;
  const mergesSet = mergeRects(sheet).filter((m) => intersects(m, outside)).length;
  return {
    sheet: sheetName,
    source: sourceDisplay,
    range: targetDisplay,
    applyType: apply,
    filledCells,
    ...(overwritten > 0 ? { overwrittenCells: overwritten } : {}),
    ...(mergesSet > 0 ? { mergesSet } : {}),
    undoable: true,
  };
}

export async function runBatchOp(
  action: string,
  args: any,
  env: BatchEnv,
): Promise<Record<string, unknown>> {
  if (action === "clear") return runClear(args, env);
  if (action === "copy") return runCopy(args, env);
  if (action === "move") return runMove(args, env);
  if (action === "shift") return runShift(args, env);
  if (action === "autofill") return runAutofill(args, env);
  throw new Error(tf("tr.unsupportedRangeOp", { action: String(action) }));
}

/**
 * 确认卡附注（AgentSidebar 的 taskConfirmNote 调用）。算不出来返回 undefined，
 * 确认卡照常弹。api 由调用方传入（AgentSidebar 已有 getAPI），本模块不静态依赖 univer。
 */
export function batchOpConfirmNote(task: string, params: any, api?: any): string | undefined {
  if (!api) return undefined;
  const p = params ?? {};
  if (task === "move-region") {
    const by = p.by === undefined || p.by === null ? "cells" : String(p.by);
    if (by !== "cells" || p.overwrite !== true) return undefined;
    try {
      const ctx = moveCellsContext(api, p);
      if (ctx.samePos) return undefined;
      const sCls = classifyMerges(mergeRects(ctx.srcArea.sheet), ctx.srcRect);
      if (sCls.straddle.length) return undefined;
      const tCls = classifyMerges(mergeRects(ctx.tgtArea.sheet), ctx.dstRect);
      if (tCls.inside.length || tCls.straddle.length) return undefined;
      const collision = collisionCells(
        ctx.tgtArea.sheet, ctx.dstRect,
        String(ctx.srcArea.sheet.getSheetId()), ctx.srcRect, String(ctx.tgtArea.sheet.getSheetId()),
      );
      if (!collision.length) return undefined;
      return tf("sb.moveOverwriteNote", { n: collision.length, cells: joinCellTexts(collision, 5) });
    } catch {
      return undefined;
    }
  }
  if (task === "shift-range") {
    const op = String(p.op ?? "");
    if (op !== "delete") return undefined;
    const dirRaw = p.direction;
    const direction = dirRaw === undefined || dirRaw === null || String(dirRaw).trim() === "" ? "up" : String(dirRaw);
    if (direction !== "up" && direction !== "left") return undefined;
    try {
      const area = resolveShiftArea(api, p.sheet, p.range);
      const hits = mergeRects(area.sheet).filter((m) =>
        !(m.r2 < area.rect.r1 || m.r1 > area.rect.r2 || m.c2 < area.rect.c1 || m.c1 > area.rect.c2));
      if (hits.length) return undefined;
      const used = usedRect(area.sheet) ?? { r1: area.rect.r1, c1: area.rect.c1, r2: area.rect.r2, c2: area.rect.c2 };
      const { band, dropped } = shiftBand(area.rect, used, "delete", direction as "up" | "left");
      const droppedScan = scanCells(area.sheet, dropped ?? area.rect);
      if (droppedScan.content === 0) return undefined;
      const overlap = intersectRect(band, dropped ?? area.rect);
      const droppedInBand = overlap ? scanCells(area.sheet, overlap).content : 0;
      const shifted = Math.max(0, scanCells(area.sheet, band).content - droppedInBand);
      if (droppedScan.content + shifted === 0) return undefined;
      return tf("sb.shiftDiscardNote", { n: droppedScan.content, cells: joinCellTexts(droppedScan.contentCells, 5) });
    } catch {
      return undefined;
    }
  }
  if (task !== "clear-range") return undefined;
  const whatRaw = p.what;
  const what = whatRaw === undefined || whatRaw === null ? "content" : String(whatRaw);
  if (what !== "content" && what !== "formats" && what !== "all") return undefined;
  try {
    const area = resolveArea(api, p.sheet, p.range, "range");
    const hidden = hiddenRowsIn(area.sheet, [area.rect]);
    if (hidden.length) return undefined;
    const cls = classifyMerges(mergeRects(area.sheet), area.rect);
    if ((what === "formats" || what === "all") && cls.straddle.length) return undefined;
    const scan = scanCells(area.sheet, area.rect);
    const parts: string[] = [];
    if ((what === "content" || what === "all") && scan.content > 0) {
      parts.push(tf("sb.clearNote", { n: scan.content, cells: joinCellTexts(scan.contentCells, 5) }));
    }
    if ((what === "formats" || what === "all") && cls.inside.length > 0) {
      // 没有首句时用不带「并」的独立文案（J4）；Y4(b) 后「只有无样式合并」会真的执行，这句是常见路径
      parts.push(tf(parts.length ? "sb.clearMergeNote" : "sb.clearMergeOnlyNote", { n: cls.inside.length, cells: joinCellTexts(cls.inside.map(a1Of), 5) }));
    }
    if (!parts.length) return undefined;
    return parts.join(getLang() === "en-US" ? " " : "");
  } catch {
    return undefined;
  }
}
