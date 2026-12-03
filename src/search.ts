/** 查找替换的纯匹配逻辑：不依赖 React / Univer。
 *  查找（collectSearchHits）和替换共用这里，保证「查得到的就是能替换的」。 */
import { numberFormatToDisplay } from "./files";

/* ---------- 查找选项（持久化到 localStorage） ---------- */

export interface SearchOptions {
  /** 区分大小写（默认不区分） */
  caseSensitive: boolean;
  /** 整个单元格匹配（默认包含即命中） */
  wholeCell: boolean;
  /** 通配符：* 任意多个字符、? 单个字符（默认关闭，* ? 按普通字符处理） */
  wildcard: boolean;
}

export const DEFAULT_SEARCH_OPTIONS: SearchOptions = { caseSensitive: false, wholeCell: false, wildcard: false };

export const SEARCH_OPTS_KEY = "sheetpi.search.opts.v1";

/** 命中数上限（按单元格计）；全部替换按这个上限执行，达到时提示可能还有没替换到的 */
export const SEARCH_HIT_LIMIT = 2000;

export function normalizeSearchOptions(raw: unknown): SearchOptions {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    caseSensitive: o.caseSensitive === true,
    wholeCell: o.wholeCell === true,
    wildcard: o.wildcard === true,
  };
}

export function loadSearchOptions(): SearchOptions {
  try {
    if (typeof localStorage === "undefined") return { ...DEFAULT_SEARCH_OPTIONS };
    return normalizeSearchOptions(JSON.parse(localStorage.getItem(SEARCH_OPTS_KEY) ?? "{}"));
  } catch {
    return { ...DEFAULT_SEARCH_OPTIONS };
  }
}

export function saveSearchOptions(opts: SearchOptions): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(SEARCH_OPTS_KEY, JSON.stringify(normalizeSearchOptions(opts)));
  } catch { /* 配额/隐私模式等失败静默 */ }
}

/* ---------- 关键字编译 ---------- */

export interface CompiledQuery {
  /** 去掉首尾空白后的关键字 */
  query: string;
  opts: SearchOptions;
  /** false = 空关键字，不命中任何内容 */
  ok: boolean;
  test(text: string): boolean;
  /** 把 text 里所有命中替换为 replacement；replacement 按字面处理，$ 等没有特殊含义 */
  replaceAll(text: string, replacement: string): string;
}

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

/** 关键字 → 正则模式串：通配符开时 * ? 转成模式，其余字符（包括 . ( ) 等）一律按字面转义 */
function compilePattern(query: string, opts: SearchOptions): string {
  let out = "";
  for (const ch of query) {
    if (opts.wildcard && ch === "*") out += "[\\s\\S]*";
    else if (opts.wildcard && ch === "?") out += "[\\s\\S]";
    else out += ch.replace(REGEX_SPECIAL, "\\$&");
  }
  return opts.wholeCell ? `^(?:${out})$` : out;
}

export function compileQuery(query: string, opts: SearchOptions): CompiledQuery {
  const q = query.trim();
  const merged = normalizeSearchOptions(opts);
  if (!q) {
    return { query: q, opts: merged, ok: false, test: () => false, replaceAll: (t) => t };
  }
  let re: RegExp;
  let reG: RegExp;
  try {
    const flags = merged.caseSensitive ? "" : "i";
    const pattern = compilePattern(q, merged);
    re = new RegExp(pattern, flags);
    reG = new RegExp(pattern, flags + "g");
  } catch {
    return { query: q, opts: merged, ok: false, test: () => false, replaceAll: (t) => t };
  }
  return {
    query: q,
    opts: merged,
    ok: true,
    // reG 带 g 标志，用前归零 lastIndex，避免 test 连续调用时跳过命中
    test: (text) => { reG.lastIndex = 0; return re.test(text); },
    // 手写循环：跳过零宽匹配（如单独 * 也能匹配空串，会在结尾多插一次）；
    // 用回调拼接而不是 replace 的字符串参数，保证 $&、$1 等按字面写回
    replaceAll: (text, replacement) => {
      reG.lastIndex = 0;
      let out = "";
      let last = 0;
      let m: RegExpExecArray | null;
      while ((m = reG.exec(text)) !== null) {
        if (m[0].length === 0) { reG.lastIndex++; continue; }
        out += text.slice(last, m.index) + replacement;
        last = m.index + m[0].length;
      }
      return out + text.slice(last);
    },
  };
}

/* ---------- 单元格文本 ---------- */

/** 单元格原始值的文本（与 App 原 cellText 一致：富文本取 text，其余 String 化） */
export function cellValueText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v === "object") {
    if (typeof (v as { text?: unknown }).text === "string") return (v as { text: string }).text;
    try { return JSON.stringify(v); } catch { return ""; }
  }
  return String(v);
}

export interface CellLike { v?: unknown; f?: string; s?: unknown }

/** 单元格按数字格式的显示文本（与 App 原 cellDisplayText 一致；非数字/无格式/不支持时返回空串）。
 *  查找时用来同时命中 12.5%、2024-01-01、1,234,567.50 这类显示值。 */
export function cellDisplayText(cell: unknown, styles: unknown): string {
  if (!cell || typeof cell !== "object") return "";
  const v = (cell as CellLike).v;
  if (typeof v !== "number" || !isFinite(v)) return "";
  const s = (cell as CellLike).s;
  let st: any = null;
  if (s && typeof s === "object") st = s;
  else if (typeof s === "string") {
    if (Array.isArray(styles)) {
      const m = /^default(\d+)$/.exec(s);
      st = m ? (styles as any[])[Number(m[1])] ?? null : null;
    } else st = (styles as Record<string, any>)?.[s] ?? null;
  } else if (typeof s === "number") st = Array.isArray(styles) ? (styles as any[])[s] ?? null : null;
  const p = st?.n?.pattern ?? st?.numberFormat?.pattern;
  if (typeof p !== "string" || !p) return "";
  try { return numberFormatToDisplay(v, p) ?? ""; } catch { return ""; }
}

/* ---------- 命中判断 ---------- */

export interface MatchResult {
  hit: boolean;
  /** false = 命中来自公式计算结果或数字格式的显示值，单元格原文里没有关键词，替换会跳过 */
  replaceable: boolean;
  /** 命中在公式文本里（写回时按公式处理） */
  inFormula: boolean;
}

const NO_MATCH: MatchResult = { hit: false, replaceable: false, inFormula: false };

export interface MatchContext {
  /** 是否同时搜索公式文本（App 的「同时搜索公式文本」开关） */
  includeFormula?: boolean;
  displayTextOf?: (cell: CellLike, styles: unknown) => string;
}

export function matchCell(
  cell: CellLike | null | undefined,
  cq: CompiledQuery,
  styles: unknown,
  ctx: MatchContext = {},
): MatchResult {
  if (!cq.ok || !cell || typeof cell !== "object") return NO_MATCH;
  const val = cellValueText(cell.v);
  const f = typeof cell.f === "string" ? cell.f : "";
  if (f) {
    if (ctx.includeFormula && cq.test(f)) return { hit: true, replaceable: true, inFormula: true };
    // 公式单元格：计算结果命中只能看不能换（内容由公式决定，改了会被重算盖掉）
    if (val && cq.test(val)) return { hit: true, replaceable: false, inFormula: false };
  } else if (val && cq.test(val)) {
    return { hit: true, replaceable: true, inFormula: false };
  }
  const disp = ctx.displayTextOf ? ctx.displayTextOf(cell, styles) : "";
  if (disp && cq.test(disp)) return { hit: true, replaceable: false, inFormula: false };
  return NO_MATCH;
}

/* ---------- 替换计算 ---------- */

export interface ReplacementPlan {
  /** 公式命中：替换后的完整公式文本（以 = 开头），写回时按公式处理 */
  formula?: string;
  /** 普通值命中：数值单元格且替换后的完整内容是合法数字时写数字，其余写文本；null = 清空单元格 */
  value?: string | number | null;
}

/** 计算一个单元格的替换写回内容；返回 null 表示这一处不可替换（与 matchCell 的 replaceable 对应）。
 *  原单元格的样式/数字格式由调用方保留（只写回 v 或 f，不碰 s）。 */
export function computeReplacement(
  cell: CellLike | null | undefined,
  cq: CompiledQuery,
  replacement: string,
  includeFormula?: boolean,
): ReplacementPlan | null {
  if (!cq.ok || !cell || typeof cell !== "object") return null;
  const f = typeof cell.f === "string" ? cell.f : "";
  if (f) {
    if (!includeFormula || !cq.test(f)) return null;
    const nf = cq.replaceAll(f, replacement);
    // 写回的必须仍是公式；替换把 "=" 抹掉的（例如把「=A1」里的「=A」替换成空）放弃这一处
    if (!nf.startsWith("=")) return null;
    return { formula: nf };
  }
  const val = cellValueText(cell.v);
  if (!val || !cq.test(val)) return null;
  const next = cq.replaceAll(val, replacement);
  if (typeof cell.v === "number" && next !== "" && isFinite(Number(next))) return { value: Number(next) };
  return { value: next === "" ? null : next };
}
