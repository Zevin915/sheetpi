/**
 * 工作簿元数据索引（区域级）：工作表、数据区域、字段、类型、表头推断。
 *
 * 设计约定：
 * - 以字段名为稳定键，列索引易变；AI 工具传名称，这里解析。
 * - 只读数据区前 3 行做推断，不遍历全表（90k 行也是毫秒级）。
 * - 缓存 TTL 400ms；写操作后可调用 invalidateMeta() 立即失效。
 * - 多工作簿：以 Univer workbook id 为缓存键，切换标签自动重建。
 *
 * 详细的方案见 AI能力设计.md §6。
 */
import { matchByPinyin } from "./homophone";
import { getAPI } from "./univer";

export type ColumnType = "text" | "number" | "date" | "bool" | "mixed" | "empty";
export type RegionKind = "table" | "matrix" | "summary" | "chart-page" | "unknown";

export interface ColumnMeta {
  index: number;
  letter: string;
  name: string | null;
  type: ColumnType;
  /** 抽样估算的非空率（0–1），不是全表统计 */
  nonEmptyRate: number;
  samples: string[];
}

export interface RegionSource {
  type: "summary" | "find" | "sql" | "toc" | "chart" | "paste";
  from?: string;
  note?: string;
}

export interface RegionMeta {
  id: string;
  sheetId: string;
  range: string; // "A1:CJ90744"
  bounds: { r1: number; c1: number; r2: number; c2: number };
  rows: number;
  cols: number;
  kind: RegionKind;
  headerRow: number | null;
  confidence: number;
  columns: ColumnMeta[];
  source?: RegionSource;
  /** 字段是否因列数超过上限被截断 */
  truncated: boolean;
}

export interface SheetMeta {
  id: string;
  name: string;
  hidden: boolean;
  index: number;
  rows: number;
  cols: number;
  primary: RegionMeta | null;
  charts: number;
  isSparse: boolean;
}

export interface WorkbookMeta {
  key: string;
  name: string;
  version: number;
  activeSheetId: string;
  activeSheetName: string;
  sheets: SheetMeta[];
  builtAt: number;
}

/** 列元数据统一上限：探测、AI 列列表、近音纠错共用；超出部分靠 RegionMeta.truncated 标记 */
export const META_MAX_COLS = 1000;

/** 区域来源登记（生成表时由生成逻辑写入，比事后扫描准） */
const sourceRegistry = new Map<string, RegionSource>();

let cache: WorkbookMeta | null = null;
let revision = 0;

export function invalidateMeta(): void {
  cache = null;
  revision += 1;
}

export function getMeta(force = false): WorkbookMeta | null {
  let wb: any;
  try {
    wb = (getAPI() as any).getActiveWorkbook?.();
  } catch {
    return null;
  }
  if (!wb) return null;
  const key = String(wb.getId?.() ?? "active");
  if (!force && cache && cache.key === key && Date.now() - cache.builtAt < 400) return cache;

  let sheets: any[] = [];
  try {
    sheets = wb.getSheets?.() ?? [];
  } catch {
    /* ignore */
  }
  const active = wb.getActiveSheet?.();
  const built: WorkbookMeta = {
    key,
    name: String(wb.getName?.() ?? ""),
    version: ++revision,
    activeSheetId: String(active?.getSheetId?.() ?? ""),
    activeSheetName: String(active?.getSheetName?.() ?? ""),
    sheets: [],
    builtAt: Date.now(),
  };
  sheets.forEach((sh: any, i: number) => {
    try {
      built.sheets.push(buildSheet(sh, i));
    } catch {
      /* 单个表构建失败不影响其它表 */
    }
  });
  cache = built;
  return built;
}

export function getCachedMeta(): WorkbookMeta | null {
  return cache;
}

/** 把某个区域登记为“生成表”，供 AI 理解来历 */
export function registerRegionSource(key: string, source: RegionSource): void {
  sourceRegistry.set(key, source);
  invalidateMeta();
}

export function sheetMetaById(meta: WorkbookMeta | null, id: string): SheetMeta | null {
  if (!meta) return null;
  return meta.sheets.find((s) => s.id === id) ?? null;
}

export function sheetMetaByName(meta: WorkbookMeta | null, name: string): SheetMeta | null {
  if (!meta) return null;
  const q = normalizeName(name);
  return meta.sheets.find((s) => normalizeName(s.name) === q) ?? null;
}

export interface ResolveResult<T> {
  value: T | null;
  candidates: T[];
  confidence: number;
}

/**
 * 解析工作表：精确名 → 去空白/大小写 → 包含 → 去掉“表/工作表”后缀。
 * 多个同样匹配时返回候选而不是随便挑一个。
 */
export function resolveSheet(meta: WorkbookMeta | null, query: string): ResolveResult<SheetMeta> {
  if (!meta) return { value: null, candidates: [], confidence: 0 };
  const q = normalizeName(query);
  if (!q) return { value: null, candidates: meta.sheets, confidence: 0 };

  const exact = meta.sheets.filter((s) => normalizeName(s.name) === q);
  if (exact.length === 1) return { value: exact[0], candidates: exact, confidence: 1 };
  if (exact.length > 1) return { value: null, candidates: exact, confidence: 0.9 };

  const includes = meta.sheets.filter((s) => normalizeName(s.name).includes(q) || q.includes(normalizeName(s.name)));
  if (includes.length === 1) return { value: includes[0], candidates: includes, confidence: 0.8 };
  if (includes.length > 1) return { value: null, candidates: includes, confidence: 0.5 };

  const stripped = stripSuffix(q);
  const fuzzy = meta.sheets.filter((s) => stripSuffix(normalizeName(s.name)) === stripped);
  if (fuzzy.length === 1) return { value: fuzzy[0], candidates: fuzzy, confidence: 0.6 };
  return { value: null, candidates: [], confidence: 0 };
}

/**
 * 解析字段：字段名 → 列字母（A/AA）→ 数字列号（0 基或 1 基都接受）。
 * 重名列返回候选，不静默取第一个。
 */
export function resolveColumn(sheet: SheetMeta | null, query: string): ResolveResult<ColumnMeta> {
  const cols = sheet?.primary?.columns ?? [];
  if (!sheet || !cols.length) return { value: null, candidates: [], confidence: 0 };
  const q = String(query ?? "").trim();
  if (!q) return { value: null, candidates: cols, confidence: 0 };

  const byName = cols.filter((c) => c.name && normalizeName(c.name) === normalizeName(q));
  if (byName.length === 1) return { value: byName[0], candidates: byName, confidence: 1 };
  if (byName.length > 1) return { value: null, candidates: byName, confidence: 0.9 };

  const byLetter = cols.filter((c) => c.letter.toUpperCase() === q.toUpperCase());
  if (byLetter.length === 1) return { value: byLetter[0], candidates: byLetter, confidence: 0.95 };

  if (/^\d+$/.test(q)) {
    const n = Number(q);
    // 人话里的“第 2 列”是 1 基；找不到再按 0 基兜底（AI 工具另有 columnIndex 参数，不走这里）
    const oneBased = cols.find((c) => c.index === n - 1);
    const zeroBased = cols.find((c) => c.index === n);
    const hit = oneBased ?? zeroBased;
    if (hit) return { value: hit, candidates: [hit], confidence: 0.7 };
  }

  const fuzzy = cols.filter((c) => c.name && (normalizeName(c.name).includes(normalizeName(q)) || normalizeName(q).includes(normalizeName(c.name))));
  if (fuzzy.length === 1) return { value: fuzzy[0], candidates: fuzzy, confidence: 0.6 };
  if (fuzzy.length > 1) return { value: null, candidates: fuzzy, confidence: 0.4 };
  // 近音（2026-12-03 V2）：语音识别把“账龄段”写成“藏林段 / 降临段”——字不对但读音对。用表头当词典按拼音比
  if (cols.length <= META_MAX_COLS) {
    const homo = matchByPinyin(q, cols.map((c) => String(c.name ?? "")).filter(Boolean));
    if (homo.length === 1) {
      const hit = cols.find((c) => c.name === homo[0].name) ?? null;
      if (hit) return { value: hit, candidates: [hit], confidence: 0.55, homophone: true, heard: q, corrected: homo[0].name } as any;
    }
  }
  return { value: null, candidates: [], confidence: 0 };
}

/** A1 区域名 → 0 基边界；支持 "A1"、"A1:H1"、"销售明细!A1:H1" */
export function parseA1(ref: string): { r1: number; c1: number; r2: number; c2: number } | null {
  const text = String(ref ?? "").split("!").pop()?.replace(/\$/g, "").trim().toUpperCase() ?? "";
  if (!text) return null;
  const m = text.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
  if (!m) return null;
  const c1 = colIndex(m[1]);
  const r1 = Number(m[2]) - 1;
  const c2 = m[3] ? colIndex(m[3]) : c1;
  const r2 = m[4] ? Number(m[4]) - 1 : r1;
  if (!Number.isFinite(c1) || !Number.isFinite(r1) || !Number.isFinite(c2) || !Number.isFinite(r2)) return null;
  return { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
}

export function toA1(bounds: { r1: number; c1: number; r2: number; c2: number }): string {
  const a = `${colLetter(bounds.c1)}${bounds.r1 + 1}`;
  const b = `${colLetter(bounds.c2)}${bounds.r2 + 1}`;
  return a === b ? a : `${a}:${b}`;
}

export function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function colLetter(n: number): string {
  let s = "";
  let x = Math.round(n);
  while (x >= 0) {
    s = String.fromCharCode(65 + (x % 26)) + s;
    x = Math.floor(x / 26) - 1;
  }
  return s;
}

/** 元数据摘要（供上下文/面板展示，不含全部字段值） */
export function describeSheet(sheet: SheetMeta): Record<string, any> {
  const p = sheet.primary;
  return {
    id: sheet.id,
    name: sheet.name,
    hidden: sheet.hidden || undefined,
    rows: sheet.rows,
    cols: sheet.cols,
    kind: p?.kind,
    headerRow: p?.headerRow ?? null,
    range: p?.range,
    fieldCount: p?.columns.length ?? 0,
    fields: p ? p.columns.slice(0, 40).map((c) => ({ letter: c.letter, name: c.name, type: c.type })) : [],
    fieldsTruncated: (p?.columns.length ?? 0) > 40,
    source: p?.source ? `${p.source.type}${p.source.from ? `(${p.source.from})` : ""}` : undefined,
  };
}

/* ------------------------------ 内部实现 ------------------------------ */

const MAX_COLS = META_MAX_COLS;
const PROBE_ROWS = 3;

function buildSheet(sheet: any, index: number): SheetMeta {
  const id = String(sheet.getSheetId?.() ?? `sheet-${index}`);
  const name = String(sheet.getSheetName?.() ?? "");
  const hidden = Number(sheet.getHiddenState?.() ?? 0) !== 0;
  const isSparse = false; // 稀疏模式由 App 注入；P0 先按普通处理

  let bounds: { r1: number; c1: number; r2: number; c2: number } | null = null;
  try {
    const dr = sheet.getDataRange?.()?.getRange?.();
    if (dr && dr.endRow >= dr.startRow && dr.endColumn >= dr.startColumn) {
      bounds = { r1: dr.startRow, c1: dr.startColumn, r2: dr.endRow, c2: dr.endColumn };
    }
  } catch {
    /* ignore */
  }

  const rows = bounds ? bounds.r2 - bounds.r1 + 1 : 0;
  const cols = bounds ? bounds.c2 - bounds.c1 + 1 : 0;
  const sheetMeta: SheetMeta = {
    id,
    name,
    hidden,
    index,
    rows,
    cols,
    primary: null,
    charts: 0,
    isSparse,
  };
  if (!bounds || rows < 1 || cols < 1) return sheetMeta;

  const probeCols = Math.min(cols, MAX_COLS);
  let values: any[][] = [];
  try {
    values = sheet.getRange(bounds.r1, bounds.c1, Math.min(PROBE_ROWS, rows), probeCols).getValues?.() ?? [];
  } catch {
    values = [];
  }
  const matrix = values.map((row: any[]) => row.map(cellValue));

  const style = readHeaderStyle(sheet, bounds, probeCols);
  const frozenRows = readFrozenRows(sheet);
  const detected = detectHeader(matrix, probeCols, style, frozenRows);

  const dataStart = detected.headerRow === null ? 0 : detected.headerRow + 1;
  const columns: ColumnMeta[] = [];
  for (let c = 0; c < probeCols; c++) {
    const headerVal = detected.headerRow === null ? null : matrix[detected.headerRow]?.[c];
    const nameText = headerVal == null ? "" : String(headerVal).trim();
    const dataVals: any[] = [];
    for (let r = dataStart; r < matrix.length; r++) {
      const v = matrix[r]?.[c];
      if (v !== null && v !== undefined && String(v).trim() !== "") dataVals.push(v);
    }
    const type = classifyColumn(dataVals);
    const nonEmptyRate = matrix.length > dataStart ? dataVals.length / Math.max(1, matrix.length - dataStart) : 0;
    columns.push({
      index: c,
      letter: colLetter(bounds.c1 + c),
      name: nameText || null,
      type,
      nonEmptyRate: Math.round(nonEmptyRate * 100) / 100,
      samples: dataVals.slice(0, 3).map((v) => String(v).slice(0, 24)),
    });
  }

  const range = toA1(bounds);
  const registered = sourceRegistry.get(`${id}:${range}`);
  const kind: RegionKind = registered
    ? registered.type === "summary" ? "summary" : registered.type === "chart" ? "chart-page" : "table"
    : /图表|chart/i.test(name) ? "chart-page"
      : detected.headerRow !== null ? "table" : "matrix";

  sheetMeta.primary = {
    id: `${id}:${range}`,
    sheetId: id,
    range,
    bounds,
    rows,
    cols,
    kind,
    headerRow: detected.headerRow,
    confidence: detected.confidence,
    columns,
    source: registered,
    truncated: cols > probeCols,
  };
  return sheetMeta;
}

function cellValue(cell: any): any {
  if (cell && typeof cell === "object" && "v" in cell) return cell.v;
  return cell;
}

interface HeaderStyle {
  bold: boolean;
  filled: boolean;
  merged?: boolean;
}

function readHeaderStyle(sheet: any, bounds: any, cols: number): HeaderStyle {
  try {
    const rng = sheet.getRange(bounds.r1, bounds.c1, 1, cols);
    const st = rng.getCellStyle?.() ?? {};
    const bg = st.background?.rgb ?? st.bg?.rgb ?? null;
    return { bold: !!st.bold, filled: !!bg && !/^#?(ffffff|fff)$/i.test(String(bg).replace(/^#/, "")) };
  } catch {
    return { bold: false, filled: false };
  }
}

function readFrozenRows(sheet: any): number {
  try {
    const fr = sheet.getFrozenRowRange?.();
    if (fr && typeof fr.endRow === "number") return fr.endRow + 1;
  } catch {
    /* ignore */
  }
  return 0;
}

/**
 * 表头推断：置信度 0–1。
 * ≥0.6 认作表头；0.35–0.6 存疑（面板标黄）；<0.35 视为无表头。
 */
function detectHeader(matrix: any[][], cols: number, style: HeaderStyle, frozenRows: number): { headerRow: number | null; confidence: number } {
  if (!matrix.length) return { headerRow: null, confidence: 0 };
  const first = matrix[0] ?? [];
  const nonEmpty = first.filter((v) => v !== null && v !== undefined && String(v).trim() !== "").length;
  const rate = nonEmpty / Math.max(1, cols);
  if (rate < 0.5) return { headerRow: null, confidence: 0 };

  const allText = first.every((v) => v === null || v === undefined || String(v).trim() === "" || isTextLike(v));
  let score = 0;
  if (rate >= 0.9) score += 0.3;
  else score += 0.15;
  if (allText) score += 0.25;

  const second = matrix[1] ?? [];
  const secondHasData = second.some((v) => v !== null && v !== undefined && String(v).trim() !== "");
  const secondHasNumeric = second.some((v) => v !== null && v !== undefined && String(v).trim() !== "" && !isTextLike(v));
  if (secondHasData && secondHasNumeric) score += 0.2;
  if (style.bold) score += 0.1;
  if (style.filled) score += 0.08;
  if (frozenRows >= 1) score += 0.07;

  // 第一行就全是数字/日期，通常不是表头
  if (!allText) score -= 0.35;
  // 只有一行且有内容：可能是表头也可能是一条数据，存疑
  if (matrix.length === 1) score -= 0.15;

  const confidence = Math.max(0, Math.min(1, Math.round(score * 100) / 100));
  if (confidence >= 0.35) return { headerRow: confidence >= 0.6 ? 0 : null, confidence };
  return { headerRow: null, confidence };
}

function classifyColumn(values: any[]): ColumnType {
  if (!values.length) return "empty";
  const kinds = values.map((v) => classifyValue(v));
  const set = new Set(kinds.filter((k) => k !== "empty"));
  if (!set.size) return "empty";
  if (set.size === 1) return set.values().next().value as ColumnType;
  // 数字 + 文本混排 → mixed；纯数字为主时仍算 number 更实用
  if (set.has("number") && set.has("text")) return "mixed";
  return "mixed";
}

function classifyValue(v: any): ColumnType {
  if (v === null || v === undefined || String(v).trim() === "") return "empty";
  if (typeof v === "number") return "number";
  if (typeof v === "boolean") return "bool";
  if (v instanceof Date) return "date";
  const s = String(v).trim();
  if (/^-?\d{4}[-/年]\d{1,2}[-/月]\d{1,2}/.test(s) || /^\d{4}年\d{1,2}月$/.test(s)) return "date";
  if (/^[-+]?[\d,]+(\.\d+)?%?$/.test(s) || /^[¥$€£]\s?[\d,]+(\.\d+)?$/.test(s)) return "number";
  return "text";
}

function isTextLike(v: any): boolean {
  if (typeof v === "number" || typeof v === "boolean" || v instanceof Date) return false;
  const s = String(v).trim();
  if (!s) return true;
  if (/^[-+]?[\d,]+(\.\d+)?%?$/.test(s)) return false;
  if (/^[¥$€£]\s?[\d,]+(\.\d+)?$/.test(s)) return false;
  return true;
}

function normalizeName(s: string): string {
  return String(s ?? "").replace(/\s+/g, "").replace(/[「」"'‘’“”]/g, "").toLowerCase();
}

function stripSuffix(s: string): string {
  return s.replace(/(工作表|sheet|表)$/i, "");
}
