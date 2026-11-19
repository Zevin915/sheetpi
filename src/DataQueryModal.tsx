import { useEffect, useRef, useState } from "react";
import { DataStore, type DataQueryResult } from "./dataStore";
import { LIMITS } from "./limits";

interface Props {
  headers: any[];
  totalRows: number;
  getChunk: (start: number, count: number) => Promise<any[][]>;
  onClose: () => void;
}

const PAGE_SIZE = 100;
const CHUNK = 5000;
/** 超过此规模不建全量 SQLite 索引，改用按页直读窗口，避免百万行插入卡死。 */
const MAX_INDEX_ROWS = LIMITS.sqlIndexMaxRows;

function displayHeaders(headers: any[]): string[] {
  return headers.map((h, i) => {
    const v = h && typeof h === "object" ? h.v : h;
    const s = v === null || v === undefined ? "" : String(v).trim();
    return s || `列${i + 1}`;
  });
}

export function DataQueryModal({ headers, totalRows, getChunk, onClose }: Props) {
  const storeRef = useRef<DataStore | null>(null);
  const cancelledRef = useRef(false);
  const names = useRef(displayHeaders(headers)).current;
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [direct] = useState(totalRows > MAX_INDEX_ROWS);
  const directRef = useRef(totalRows > MAX_INDEX_ROWS);
  const [loaded, setLoaded] = useState(0);
  const [error, setError] = useState("");
  const [sql, setSql] = useState("SELECT * FROM data");
  const [result, setResult] = useState<DataQueryResult>({ columns: [], rows: [], hasMore: false });
  const [page, setPage] = useState(0);
  const [running, setRunning] = useState(false);

  const useResult = (r: DataQueryResult) => setResult(r);

  async function loadDirect(p: number) {
    setRunning(true);
    setError("");
    try {
      const rows = await getChunk(p * PAGE_SIZE, Math.min(PAGE_SIZE, Math.max(0, totalRows - p * PAGE_SIZE)));
      setResult({ columns: names, rows: rows.map((r) => r.map((v: any) => v && typeof v === "object" ? v.v ?? null : v ?? null)), hasMore: (p + 1) * PAGE_SIZE < totalRows });
      setPage(p);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setRunning(false);
    }
  }

  async function run(store: DataStore, query: string, p: number) {
    setRunning(true);
    setError("");
    try {
      const r = await store.query(query, p, PAGE_SIZE);
      useResult(r);
      setPage(p);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setRunning(false);
    }
  }

  useEffect(() => {
    let store: DataStore | null = null;
    (async () => {
      try {
        if (directRef.current) {
          setPhase("ready");
          await loadDirect(0);
          return;
        }
        store = new DataStore();
        storeRef.current = store;
        await store.start(names);
        for (let start = 0; start < totalRows; start += CHUNK) {
          if (cancelledRef.current) return;
          const rows = await getChunk(start, Math.min(CHUNK, totalRows - start));
          await store.append(rows);
          setLoaded((n) => n + rows.length);
          await new Promise((r) => setTimeout(r, 0));
        }
        if (cancelledRef.current) return;
        await store.finish();
        setPhase("ready");
        await run(store, "SELECT * FROM data", 0);
      } catch (e: any) {
        if (!cancelledRef.current) { setError(e?.message ?? String(e)); setPhase("error"); }
      }
    })();
    return () => {
      cancelledRef.current = true;
      store?.close();
      storeRef.current = null;
    };
    // 只打开一次；关闭时销毁 Worker
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const label = (c: string) => {
    if (/^c\d+$/.test(c)) {
      const i = Number(c.slice(1));
      return names[i] ?? c;
    }
    return c;
  };
  const columnAlias = (c: string): string => {
    const i = storeRef.current?.columns.indexOf(c) ?? names.indexOf(c);
    return i >= 0 ? `c${i}` : "";
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal data-query-modal" onClick={(e) => e.stopPropagation()}>
        <div className="dq-head">
          <div>
            <div className="dq-title">只读数据窗口 <span className="dq-badge">SQLite</span></div>
            <div className="dq-sub">数据在独立 Worker 中查询；结果只读、分页显示，不改动原表。</div>
          </div>
          <button className="settings-close" title="关闭" onClick={onClose}>×</button>
        </div>

        {phase === "loading" && (
          <div className="dq-loading">
            <div className="dq-spinner" />
            <div>正在建立本地查询索引…</div>
            <div className="dq-progress">{loaded.toLocaleString()} / {totalRows.toLocaleString()} 行</div>
            <div className="dq-hint">大数据首次建立索引会占用时间；查询阶段不会扫描主线程。</div>
          </div>
        )}
        {phase === "error" && <div className="dq-error">数据层失败：{error}</div>}

        {phase === "ready" && (
          <>
            {direct ? (
              <div className="dq-hint dq-direct-hint">超大表直接窗口模式：不建立全量索引，按页读取 {PAGE_SIZE} 行；支持只读浏览，不支持 SQL。SQLite 索引上限 {MAX_INDEX_ROWS.toLocaleString()} 行。</div>
            ) : (
              <>
                <div className="dq-toolbar">
                  <input className="input dq-sql" value={sql} spellCheck={false}
                    onChange={(e) => setSql(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); if (storeRef.current) void run(storeRef.current, sql, 0); } }}
                    placeholder="SELECT * FROM data WHERE …" />
                  <button className="primary dq-run" disabled={running}
                    onClick={() => { if (storeRef.current) void run(storeRef.current, sql, 0); }}>{running ? "查询中…" : "运行"}</button>
                </div>
                <div className="dq-hint">只允许 SELECT / WITH / PRAGMA / EXPLAIN；表名固定为 <code>data</code>。支持原列名（含中文/空格请用双引号）或 <code>c0</code>…<code>cN</code> 别名；表头下方标注对应别名。</div>
              </>
            )}
            {error && <div className="dq-error">{error}</div>}
            <div className="dq-table-wrap">
              <table className="dq-table">
                <thead><tr>{result.columns.map((c) => {
                  const alias = columnAlias(c);
                  return <th key={c}>{label(c)}{alias && <small className="dq-col-alias">{alias}</small>}</th>;
                })}</tr></thead>
                <tbody>
                  {result.rows.map((row, ri) => (
                    <tr key={ri}>{row.map((v, ci) => <td key={ci}>{v === null || v === undefined ? "" : String(v)}</td>)}</tr>
                  ))}
                  {!result.rows.length && <tr><td colSpan={Math.max(1, result.columns.length)} className="dq-empty">没有结果</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="dq-foot">
              <span>第 {page + 1} 页 · 每页 {PAGE_SIZE} 行</span>
              <span className="grow" />
              <button disabled={page === 0 || running} onClick={() => direct ? void loadDirect(page - 1) : (storeRef.current && void run(storeRef.current, sql, page - 1))}>上一页</button>
              <button disabled={!result.hasMore || running} onClick={() => direct ? void loadDirect(page + 1) : (storeRef.current && void run(storeRef.current, sql, page + 1))}>下一页</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
