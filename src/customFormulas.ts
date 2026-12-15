/**
 * SheetPi 自定义公式：PIVOT / WHERE
 *
 * 公式签名：
 *   =PIVOT(data, rowField, colField, valueField, agg, asNumber)
 *   =WHERE(data, field, operator, value, asNumber)
 *
 * data 必须包含首行表头。asNumber 默认 FALSE，保留千分位/文本格式；
 * TRUE 时聚合结果和筛选结果中的数值会转成真正的数字，方便继续计算。
 */

import { splitArgs } from "./formulaNormalize";
import { t, tf, getLang } from "./i18n";
import { registerSheetPiPivotData } from "./pivot/getpivotdata";

type Matrix = any[][];
type Agg = "sum" | "count" | "avg" | "min" | "max";

const MAX_ROWS = 5000;
const MAX_COLS = 100;

function unwrap(v: any): any {
  if (v && typeof v === "object") {
    if (typeof v.getArrayValue === "function") return v.getArrayValue();
    if (typeof v.getValue === "function") return v.getValue();
    if ("v" in v) return v.v;
  }
  return v;
}

function toMatrix(arg: any): Matrix {
  const v = unwrap(arg);
  if (!Array.isArray(v)) return [[v]];
  if (v.length && Array.isArray(v[0])) return v as Matrix;
  return [v];
}

function text(v: any): string {
  const x = unwrap(v);
  return x === null || x === undefined ? "" : String(x);
}

function headerIndex(header: any[], field: any): number {
  const raw = text(field).trim();
  if (!raw) return -1;
  const lower = raw.toLowerCase();
  let i = header.findIndex((h) => text(h).trim().toLowerCase() === lower);
  if (i >= 0) return i;
  const m = /^c(\d+)$/i.exec(raw);
  if (m) {
    const idx = Number(m[1]);
    if (idx >= 0 && idx < header.length) return idx;
  }
  // 兼容数字字段：1 表示第一列（不是 0）
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 1 && n <= header.length) return n - 1;
  return -1;
}

function num(v: any): number | null {
  const x = unwrap(v);
  if (typeof x === "number") return Number.isFinite(x) ? x : null;
  if (typeof x !== "string") return null;
  const s = x.trim().replace(/[,\s¥￥]/g, "");
  if (!s || !/^-?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?$/i.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function isTrue(v: any): boolean {
  const x = unwrap(v);
  if (typeof x === "boolean") return x;
  if (typeof x === "number") return x !== 0;
  return /^(true|1|yes|是|数值)$/i.test(text(x).trim());
}

function fmt(n: number, decimals = 2): string {
  if (!Number.isFinite(n)) return "";
  return n.toLocaleString(getLang(), { minimumFractionDigits: 0, maximumFractionDigits: decimals });
}

function preserve(v: any): any {
  // 不数值化：数字只做显示格式化，文本原样保留；需要参与后续计算请 asNumber=TRUE
  if (typeof v === "number") return fmt(v, 2);
  return v;
}

function parseAgg(v: any): Agg {
  // 公式参数的取值：英文关键字 + 中文别名都是用户/AI 写在公式里的字面量，不跟界面语言走
  const s = text(v).trim().toLowerCase();
  if (s === "count" || s === "计数") return "count";
  if (s === "avg" || s === "average" || s === "平均") return "avg";
  if (s === "min" || s === "最小") return "min";
  if (s === "max" || s === "最大") return "max";
  return "sum";
}


export function pivotFormula(...args: any[]): any[][] {
  const data = toMatrix(args[0]);
  if (data.length < 2) return [["#VALUE!"], [t("formulas.pivot.needsHeader")]];
  const header = data[0].map(text);
  const rowField = headerIndex(header, args[1]);
  const colField = text(args[2]).trim() ? headerIndex(header, args[2]) : -1;
  const valueField = headerIndex(header, args[3]);
  if (rowField < 0) return [["#VALUE!"], [tf("formulas.pivot.rowFieldMissing", { field: text(args[1]) })]];
  if (colField < 0 && text(args[2]).trim()) return [["#VALUE!"], [tf("formulas.pivot.colFieldMissing", { field: text(args[2]) })]];
  if (valueField < 0) return [["#VALUE!"], [tf("formulas.pivot.valueFieldMissing", { field: text(args[3]) })]];
  const agg = parseAgg(args[4]);
  const numeric = isTrue(args[5]);

  const rows = data.slice(1).filter((r) => r.some((v) => text(v).trim() !== ""));
  const rowKeys: string[] = [];
  const colKeys: string[] = [];
  const rowSeen = new Set<string>();
  const colSeen = new Set<string>();
  const cells = new Map<string, { sum: number; count: number; ncount: number; min: number; max: number }>();

  for (const row of rows) {
    const rv = text(row[rowField]).trim() || t("formulas.blankLabel");
    const cv = colField >= 0 ? (text(row[colField]).trim() || t("formulas.blankLabel")) : "";
    if (!rowSeen.has(rv)) { rowSeen.add(rv); rowKeys.push(rv); }
    if (colField >= 0 && !colSeen.has(cv)) { colSeen.add(cv); colKeys.push(cv); }
    const key = `${rv}\u0001${cv}`;
    const x = num(row[valueField]);
    const g = cells.get(key) ?? { sum: 0, count: 0, ncount: 0, min: Infinity, max: -Infinity };
    g.count++;
    if (x !== null) { g.sum += x; g.ncount++; g.min = Math.min(g.min, x); g.max = Math.max(g.max, x); }
    cells.set(key, g);
  }
  if (rowKeys.length > MAX_ROWS || colKeys.length > MAX_COLS) {
    return [["#VALUE!"], [tf("formulas.pivot.tooLarge", { rows: MAX_ROWS, cols: MAX_COLS })]];
  }
  // 分组键排序的 locale 跟界面语言走（中文按拼音、英文按字母）
  const sortLocale = getLang() === "zh-CN" ? "zh-CN" : "en";
  rowKeys.sort((a, b) => a.localeCompare(b, sortLocale, { numeric: true }));
  colKeys.sort((a, b) => a.localeCompare(b, sortLocale, { numeric: true }));
  const outCols = colField >= 0 ? colKeys : [""];
  const out: any[][] = [[header[rowField], ...(colField >= 0 ? colKeys : [header[valueField]])]];
  for (const rv of rowKeys) {
    const line: any[] = [rv];
    for (const cv of outCols) {
      const g = cells.get(`${rv}\u0001${cv}`);
      if (!g) { line.push(numeric ? 0 : "0"); continue; }
      const value = agg === "count" ? g.count : agg === "avg" ? g.sum / Math.max(1, g.ncount) : agg === "min" ? g.min : agg === "max" ? g.max : g.sum;
      line.push(numeric ? value : fmt(value, agg === "count" ? 0 : 2));
    }
    out.push(line);
  }
  return out;
}

function compare(a: any, b: any, op: string): boolean {
  const left = text(a).trim();
  const right = text(b).trim();
  // 操作符：英文 + 中文别名都是公式参数字面量，不跟界面语言走
  if (op === "contains" || op === "包含") return left.includes(right);
  if (op === "startsWith" || op === "开头") return left.startsWith(right);
  if (op === "endsWith" || op === "结尾") return left.endsWith(right);
  if (op === "!=" || op === "<>") return left !== right;
  if (op === ">" || op === ">=" || op === "<" || op === "<=") {
    const x = num(a), y = num(b);
    if (x === null || y === null) return false;
    if (op === ">") return x > y;
    if (op === ">=") return x >= y;
    if (op === "<") return x < y;
    return x <= y;
  }
  return left === right;
}

export function whereFormula(...args: any[]): any[][] {
  const data = toMatrix(args[0]);
  if (data.length < 2) return [["#VALUE!"], [t("formulas.where.needsHeader")]];
  const header = data[0].map(text);
  const field = headerIndex(header, args[1]);
  if (field < 0) return [["#VALUE!"], [tf("formulas.where.fieldMissing", { field: text(args[1]) })]];
  // 支持 WHERE(data, field, value) 的等值简写
  let op = "=";
  let value: any = args[2];
  let numeric = false;
  if (args.length >= 5) {
    op = text(args[2]).trim() || "="; value = args[3]; numeric = isTrue(args[4]);
  } else if (args.length === 4) {
    // WHERE(data, field, value, asNumber) 简写；operator 版必须传 5 个参数
    if (typeof unwrap(args[3]) === "boolean") { value = args[2]; numeric = isTrue(args[3]); }
    else { op = text(args[2]).trim() || "="; value = args[3]; }
  } else if (args.length >= 3 && /^(=|<>|!=|>|>=|<|<=|contains|包含|startsWith|开头|endsWith|结尾)$/i.test(text(args[2]).trim())) {
    op = text(args[2]).trim(); value = "";
  }
  const out: any[][] = [header];
  for (const row of data.slice(1)) {
    if (out.length > MAX_ROWS) return [...out.slice(0, 2), ["#VALUE!"], [tf("formulas.where.tooManyRows", { rows: MAX_ROWS })]];
    if (!row.some((v) => text(v).trim() !== "")) continue;
    if (!compare(row[field], value, op)) continue;
    out.push(row.map((v) => {
      if (!numeric) return preserve(v);
      const n = num(v);
      return n === null ? v : n;
    }));
  }
  return out;
}

function unquote(s: string): string {
  const t = s.trim();
  if (/^"[\s\S]*"$/.test(t)) return t.slice(1, -1).replace(/""/g, '"');
  return t;
}

function isRangeRef(s: string): boolean {
  return /^(?:(?:'[^']+'|[A-Za-z0-9_一-龥]+)!)?\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?$/.test(s.trim());
}

function isBool(s: string): boolean { return /^(TRUE|FALSE)$/i.test(s.trim()); }

/** 把已经规范化的 PIVOT/WHERE 公式直接算成值，用于“不保留公式”写入。 */
export function evaluateCustomFormula(formula: string, resolveRange: (ref: string) => Matrix | null): Matrix | null {
  const m = /^=\s*(PIVOT|WHERE)\s*\(([\s\S]*)\)\s*$/i.exec(formula.trim());
  if (!m) return null;
  const name = m[1].toUpperCase();
  const args = splitArgs(m[2]);
  const evalArg = (s: string): any => {
    const t = s.trim();
    if (/^(PIVOT|WHERE)\s*\(/i.test(t)) return evaluateCustomFormula("=" + t, resolveRange);
    if (isRangeRef(t)) return resolveRange(t);
    if (isBool(t)) return /^TRUE$/i.test(t);
    if (/^-?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?$/i.test(t)) return Number(t);
    return unquote(t);
  };
  const values = args.map(evalArg);
  if (name === "PIVOT") return pivotFormula(...values);
  return whereFormula(...values);
}

/** 在 Univer 初始化后调用一次。 */
export function registerSheetPiFormulas(api: any): boolean {
  try {
    const formula = api?.getFormula?.();
    if (!formula?.registerFunction) return false;
    formula.registerFunction("PIVOT", (...args: any[]) => pivotFormula(...args), t("formulas.pivot.desc"));
    formula.registerFunction("WHERE", (...args: any[]) => whereFormula(...args), t("formulas.where.desc"));
    // GETPIVOTDATA 中文标签层（PB-6）：覆盖 Univer 自带的英文标签执行器；失败只告警不影响 PIVOT/WHERE
    registerSheetPiPivotData(api);
    return true;
  } catch (e) {
    console.warn("[SheetPi] 自定义公式注册失败", e);
    return false;
  }
}
