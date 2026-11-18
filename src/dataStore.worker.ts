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
const pendingRows: any[][] = [];

function bindValue(v: any): any {
  if (v && typeof v === "object") return v.v ?? null;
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
      const cols = Array.from({ length: colCount }, (_, i) => `c${i}`).join(",");
      db.run(`CREATE TABLE data (${cols})`);
      rowCount = 0;
      pendingRows.length = 0;
      reply(msg.id, { ok: true, headers: msg.headers });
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
      const wrapped = `SELECT * FROM (${raw}) LIMIT ${size + 1} OFFSET ${page * size}`;
      const res = db.exec(wrapped);
      const columns: string[] = res[0]?.columns ?? [];
      const allRows: any[][] = res[0]?.values ?? [];
      rowCount = Math.max(rowCount, 0);
      reply(msg.id, { ok: true, columns, rows: allRows.slice(0, size), hasMore: allRows.length > size });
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
