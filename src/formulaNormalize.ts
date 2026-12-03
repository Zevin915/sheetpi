/**
 * 公式输入修正：
 * - 中英文逗号/括号
 * - PIVOT / WHERE 的字段名、聚合方式、操作符、文本值自动补双引号
 * - 保留区域引用、数字、TRUE/FALSE、嵌套公式
 *
 * 只修 SheetPi 自定义函数，避免误改 SUM/IF 等标准公式的参数语义。
 */

export interface FormulaFix {
  formula: string;
  warnings: string[];
}

function mapPunct(s: string): { text: string; warnings: string[] } {
  let out = "";
  let quote = false;
  let changedPunct = false;
  let changedQuote = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"') {
      if (quote && s[i + 1] === '"') { out += '""'; i++; continue; }
      quote = !quote;
      out += ch;
      continue;
    }
    if (ch === "“" || ch === "”" || ch === "‘" || ch === "’") {
      if (quote && s[i + 1] === ch) { out += '""'; i++; continue; }
      quote = !quote;
      out += '"';
      changedQuote = true;
      continue;
    }
    if (!quote) {
      if (ch === "，") { out += ","; changedPunct = true; continue; }
      if (ch === "（") { out += "("; changedPunct = true; continue; }
      if (ch === "）") { out += ")"; changedPunct = true; continue; }
      if (ch === "；") { out += ";"; changedPunct = true; continue; }
      if (ch === "：") { out += ":"; changedPunct = true; continue; }
    }
    out += ch;
  }
  const warnings: string[] = [];
  if (changedPunct) warnings.push("已把中文逗号/括号/分号统一为英文符号");
  if (changedQuote) warnings.push("已把中文引号转换为英文双引号");
  if (quote) {
    // 末尾未闭合的引号自动补齐，避免公式解析失败
    out += '"';
    warnings.push("检测到未闭合的双引号，已自动补齐");
  }
  // 括号也做一次轻量修正；只补右括号，不猜测左括号位置
  let depth = 0;
  let q = false;
  for (let i = 0; i < out.length; i++) {
    const ch = out[i];
    if (ch === '"') { q = !q; continue; }
    if (q) continue;
    if (ch === "(") depth++;
    if (ch === ")") depth--;
  }
  if (depth > 0) {
    out += ")".repeat(depth);
    warnings.push("检测到未闭合的括号，已自动补齐");
  }
  return { text: out, warnings };
}

export function splitArgs(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let depth = 0;
  let quote = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"') {
      cur += ch;
      if (quote && s[i + 1] === '"') { cur += s[i + 1]; i++; continue; }
      quote = !quote;
      continue;
    }
    if (!quote) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function isQuoted(s: string): boolean { return /^"[\s\S]*"$/.test(s.trim()); }
function isNumberOrBool(s: string): boolean { return /^(?:-?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?%?|TRUE|FALSE)$/i.test(s.trim()); }
function isCellOrRange(s: string): boolean {
  return /^(?:(?:'[^']+'|[A-Za-z0-9_\u4e00-\u9fa5]+)!)?\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?$/.test(s.trim());
}
function isFormulaCall(s: string): boolean { return /^[A-Za-z_][\w.]*\s*\([\s\S]*\)$/.test(s.trim()); }

function normalizeNested(s: string): string {
  const t = s.trim();
  if (/^=(?:PIVOT|WHERE)\s*\(/i.test(t)) return normalizeFormula(t).slice(1);
  if (/^(?:PIVOT|WHERE)\s*\(/i.test(t)) return normalizeFormula("=" + t).slice(1);
  return s;
}

function quoteText(s: string): string {
  const t = s.trim();
  if (!t) return '""';
  if (isQuoted(t) || isNumberOrBool(t) || isCellOrRange(t) || isFormulaCall(t)) return t;
  return `"${t.replace(/"/g, '""')}"`;
}

function quoteOperator(s: string): string {
  const t = s.trim();
  if (!t) return '""';
  if (isQuoted(t)) return t;
  return `"${t.replace(/"/g, '""')}"`;
}

function normalizeCall(name: string, args: string[]): string {
  const fn = name.toUpperCase();
  const out = [...args];
  for (let i = 0; i < out.length; i++) out[i] = normalizeNested(out[i]);
  if (fn === "PIVOT") {
    for (const i of [1, 2, 3]) if (i < out.length) out[i] = quoteText(out[i]);
    if (out.length > 4) out[4] = quoteText(out[4]);
    return `PIVOT(${out.join(",")})`;
  }
  if (fn === "WHERE") {
    if (out.length > 1) out[1] = quoteText(out[1]);
    const op = (out[2] ?? "").trim();
    const isOperator = /^(?:=|<>|!=|>|>=|<|<=|contains|包含|startsWith|开头|endsWith|结尾)$/i.test(op);
    if (out.length >= 5 || (out.length === 4 && isOperator)) {
      if (out.length > 2) out[2] = quoteOperator(out[2]);
      if (out.length > 3) out[3] = quoteText(out[3]);
    } else if (out.length > 2) {
      out[2] = quoteText(out[2]);
    }
    return `WHERE(${out.join(",")})`;
  }
  return `${name}(${out.join(",")})`;
}

export function normalizeFormulaWithIssues(raw: string): FormulaFix {
  const mapped = mapPunct(raw);
  const s = mapped.text.trim();
  if (!s.startsWith("=")) return { formula: s, warnings: mapped.warnings };
  const m = /^=\s*(PIVOT|WHERE)\s*\(([\s\S]*)\)\s*$/i.exec(s);
  if (!m) return { formula: s, warnings: mapped.warnings };
  const normalized = "=" + normalizeCall(m[1], splitArgs(m[2]));
  if (normalized !== s) mapped.warnings.push("已为 PIVOT/WHERE 的字段、聚合方式或文本值补引号");
  return { formula: normalized, warnings: mapped.warnings };
}

export function normalizeFormula(raw: string): string {
  return normalizeFormulaWithIssues(raw).formula;
}
