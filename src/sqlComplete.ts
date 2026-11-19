export type SqlCandidateKind = "column" | "keyword" | "table" | "function";

export interface SqlCandidate {
  label: string;
  insert: string;
  kind: SqlCandidateKind;
  detail?: string;
}

export interface SqlCompletion {
  start: number;
  end: number;
  items: SqlCandidate[];
}

const KEYWORDS = [
  "SELECT", "FROM", "WHERE", "GROUP BY", "ORDER BY", "HAVING", "LIMIT",
  "AND", "OR", "NOT", "NULL", "AS", "DISTINCT", "COUNT", "SUM", "AVG", "MIN", "MAX",
  "CASE", "WHEN", "THEN", "ELSE", "END", "LIKE", "IN", "BETWEEN", "IS",
];

const FUNCTIONS: SqlCandidate[] = [
  { label: "COUNT(*)", insert: "COUNT(*)", kind: "function", detail: "计数" },
  { label: "SUM(", insert: "SUM(", kind: "function", detail: "求和" },
  { label: "AVG(", insert: "AVG(", kind: "function", detail: "平均" },
  { label: "MIN(", insert: "MIN(", kind: "function", detail: "最小" },
  { label: "MAX(", insert: "MAX(", kind: "function", detail: "最大" },
];

function quoteIdent(name: string): string {
  return /[\s"]/g.test(name) ? `"${name.replace(/"/g, '""')}"` : name;
}

function clauseBefore(sql: string, caret: number): string {
  const before = sql.slice(0, caret)
    .replace(/'(?:[^']|'')*'/g, " '' ")
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
  const re = /\b(SELECT|FROM|WHERE|GROUP\s+BY|ORDER\s+BY|HAVING|AND|OR|ON|LIMIT)\b/gi;
  let last = "";
  let m: RegExpExecArray | null;
  while ((m = re.exec(before))) last = m[1].toUpperCase().replace(/\s+/g, " ");
  return last;
}

/** 计算当前光标处的 SQL 联想；columns 是预览表原始列名（c0..cN 另加）。 */
export function completeSql(sql: string, caret: number, columns: string[]): SqlCompletion | null {
  const left = sql.slice(0, Math.max(0, caret));
  const tokenMatch = /[A-Za-z0-9_\u4e00-\u9fff]*$/.exec(left);
  if (!tokenMatch) return null;
  const token = tokenMatch[0];
  const start = Math.max(0, caret - token.length);
  const end = caret;
  const prefix = token.toLowerCase();
  const clause = clauseBefore(sql, caret);
  const items: SqlCandidate[] = [];

  if (clause === "FROM") {
    items.push({ label: "data", insert: "data", kind: "table", detail: "当前选区表" });
  } else {
    // 字段优先；SELECT / WHERE / GROUP BY / ORDER BY / HAVING / ON 都有意义
    columns.forEach((name, i) => {
      const v = String(name ?? "").trim();
      if (!v) return;
      items.push({ label: v, insert: quoteIdent(v), kind: "column", detail: `c${i}` });
      items.push({ label: `c${i}`, insert: `c${i}`, kind: "column", detail: v });
    });
    if (clause === "SELECT" || clause === "WHERE" || clause === "HAVING" || clause === "ON") {
      items.push(...FUNCTIONS);
    }
    if (clause === "FROM") items.push({ label: "data", insert: "data", kind: "table" });
  }

  // 关键字始终可选，但前缀匹配后放后面
  for (const k of KEYWORDS) {
    items.push({ label: k, insert: k, kind: "keyword" });
  }

  const seen = new Set<string>();
  const filtered = items.filter((it) => {
    const key = it.label.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return !prefix || key.startsWith(prefix) || it.detail?.toLowerCase().startsWith(prefix);
  }).slice(0, 12);
  return { start, end, items: filtered };
}

export function applyCompletion(sql: string, completion: SqlCompletion, item: SqlCandidate): { value: string; caret: number } {
  const value = sql.slice(0, completion.start) + item.insert + sql.slice(completion.end);
  return { value, caret: completion.start + item.insert.length };
}
