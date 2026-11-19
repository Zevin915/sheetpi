/// <reference lib="webworker" />
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";

type InMsg =
  | { type: "start"; id: number; headers: string[] }
  | { type: "append"; id: number; rows: any[][] }
  | { type: "finish"; id: number }
  | { type: "query"; id: number; sql: string; page: number; pageSize: number }
  | { type: "close"; id: number };

let SQL: any = null;
let db: any = null;
let colCount = 0;
let rowCount = 0;
let columns: string[] = [];
let aliases: string[] = [];
const pendingRows: any[][] = [];

function quoteId(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function uniqueColumns(headers: string[]): string[] {
  const used = new Set<string>();
  const out: string[] = [];
  headers.forEach((h, i) => {
    let base = String(h ?? "").trim() || `列${i + 1}`;
    let name = base;
    let n = 2;
    while (used.has(name.toLowerCase())) name = `${base}_${n++}`;
    used.add(name.toLowerCase());
    out.push(name);
  });
  return out;
}

/** 把 SQL 里未加引号的 c0/c1 别名替换为真实列名；跳过字符串/注释。 */
function rewriteAliases(sql: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < sql.length) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === quote) {
        if (sql[i + 1] === quote) { out += sql[i + 1]; i += 2; continue; }
        quote = null;
      }
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; out += ch; i++; continue; }
    if (ch === "-" && sql[i + 1] === "-") {
      const end = sql.indexOf("\n", i);
      if (end < 0) { out += sql.slice(i); break; }
      out += sql.slice(i, end); i = end; continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      if (end < 0) { out += sql.slice(i); break; }
      out += sql.slice(i, end + 2); i = end + 2; continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < sql.length && /[A-Za-z0-9_$]/.test(sql[j])) j++;
      const token = sql.slice(i, j);
      const m = /^c(\d+)$/i.exec(token);
      const idx = m ? Number(m[1]) : -1;
      out += idx >= 0 && idx < columns.length ? quoteId(columns[idx]) : token;
      i = j;
      continue;
    }
    out += ch; i++;
  }
  return out;
}

function bindValue(v: any): any {
  if (v && typeof v === "object") v = v.v;
  if (typeof v === "string") {
    const t = v.trim();
    // Excel 报表常见 4,689.00 / 1,234,567.89：SQLite 会把带逗号的文本当字符串，SUM 得 0。
    // 注意只转换带千分位且格式完整的值，金额 ID/贷款号仍按文本保留。
    if (/^-?\d{1,3}(,\d{3})*(\.\d+)?$/.test(t) && t.includes(",")) {
      const n = Number(t.replace(/,/g, ""));
      if (Number.isFinite(n)) return n;
    }
  }
  return v ?? null;
}

async function ensureSql() {
  if (!SQL) SQL = await initSqlJs({ locateFile: () => wasmUrl });
  return SQL;
}

function reply(id: number, payload: any) {
  (self as any).postMessage({ id, ...payload });
}

self.onmessage = async (ev: MessageEvent<InMsg>) => {
  const msg = ev.data;
  try {
    if (msg.type === "start") {
      const sql = await ensureSql();
      if (db) db.close();
      db = new sql.Database();
      colCount = Math.max(1, msg.headers.length);
      columns = uniqueColumns(msg.headers.slice(0, colCount));
      aliases = Array.from({ length: colCount }, (_, i) => `c${i}`);
      db.run(`CREATE TABLE data (${columns.map(quoteId).join(",")})`);
      rowCount = 0;
      pendingRows.length = 0;
      reply(msg.id, { ok: true, headers: msg.headers, columns, aliases });
      return;
    }
    if (msg.type === "append") {
      if (!db) throw new Error("数据表尚未初始化");
      pendingRows.push(...msg.rows);
      if (pendingRows.length >= 2000) flush();
      reply(msg.id, { ok: true });
      return;
    }
    if (msg.type === "finish") {
      flush();
      reply(msg.id, { ok: true, rows: rowCount });
      return;
    }
    if (msg.type === "query") {
      if (!db) throw new Error("数据表尚未初始化");
      const raw = String(msg.sql ?? "").trim().replace(/;+\s*$/, "");
      if (!/^(select|with|pragma|explain)\b/i.test(raw)) throw new Error("只允许只读查询（SELECT / WITH / PRAGMA / EXPLAIN）");
      const page = Math.max(0, Math.floor(msg.page));
      const size = Math.max(1, Math.min(1000, Math.floor(msg.pageSize)));
      const rewritten = rewriteAliases(raw);
      const wrapped = `SELECT * FROM (${rewritten}) LIMIT ${size + 1} OFFSET ${page * size}`;
      const res = db.exec(wrapped);
      const resultColumns: string[] = res[0]?.columns ?? [];
      const allRows: any[][] = res[0]?.values ?? [];
      rowCount = Math.max(rowCount, 0);
      reply(msg.id, { ok: true, columns: resultColumns, rows: allRows.slice(0, size), hasMore: allRows.length > size });
      return;
    }
    if (msg.type === "close") {
      if (db) db.close();
      db = null;
      reply(msg.id, { ok: true });
    }
  } catch (e: any) {
    reply(msg.id, { ok: false, error: e?.message ?? String(e) });
  }
};

function flush() {
  if (!db || !pendingRows.length) return;
  const cols = colCount;
  db.run("BEGIN");
  const stmt = db.prepare(`INSERT INTO data VALUES (${Array.from({ length: cols }, () => "?").join(",")})`);
  try {
    for (const row of pendingRows) {
      const vals = Array.from({ length: cols }, (_, i) => bindValue(row[i]));
      stmt.run(vals);
      rowCount++;
    }
  } finally {
    stmt.free();
    db.run("COMMIT");
    pendingRows.length = 0;
  }
}
