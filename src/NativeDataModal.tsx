import { useEffect, useState } from "react";
import { nativeOpen, nativePage, nativeXlsxQuery, type NativeInfo, type NativeQuery } from "./native";
import { useT } from "./i18n";

interface Props { path: string; onClose: () => void; }
const PAGE = 100;

export function NativeDataModal({ path, onClose }: Props) {
  const { t, tf } = useT();
  const [info, setInfo] = useState<NativeInfo | null>(null);
  const [sheet, setSheet] = useState("");
  const [headers, setHeaders] = useState<(string | null)[]>([]);
  const [rows, setRows] = useState<(string | null)[][]>([]);
  const [page, setPage] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [sql, setSql] = useState("");
  const [query, setQuery] = useState<NativeQuery | null>(null);
  const [busy, setBusy] = useState(false);
  // 解析大文件要好几秒：显示已用秒数让用户知道还在跑、不是卡死（2026-11-30）
  const [elapsedS, setElapsedS] = useState(0);

  useEffect(() => {
    if (phase !== "loading") return;
    const t0 = Date.now();
    setElapsedS(0);
    const id = window.setInterval(() => setElapsedS((Date.now() - t0) / 1000), 100);
    return () => window.clearInterval(id);
  }, [phase]);

  useEffect(() => {
    (async () => {
      try {
        const open = await nativeOpen(path);
        setInfo(open.info);
        setHeaders(open.headers);
        setRows(open.rows);
        setHasMore(open.has_more);
        setSheet(open.info.sheets[0]?.name ?? "");
        setPhase("ready");
      } catch (e: any) {
        setError(e?.message ?? String(e)); setPhase("error");
      }
    })();
  }, [path]);

  async function loadPage(p: number, name = sheet) {
    if (!name) return;
    setBusy(true);
    try {
      const r = await nativePage(path, name, p * PAGE, PAGE);
      setRows(r.rows); setHasMore(r.has_more); setPage(p); setQuery(null);
    } catch (e: any) { setError(e?.message ?? String(e)); }
    finally { setBusy(false); }
  }

  async function switchSheet(name: string) {
    setSheet(name); setHeaders([]); setRows([]); setPage(0); setQuery(null); setBusy(true);
    try {
      const r = await nativePage(path, name, 0, PAGE);
      setRows(r.rows); setHasMore(r.has_more);
    } catch (e: any) { setError(e?.message ?? String(e)); }
    finally { setBusy(false); }
  }

  async function runQuery(p = 0) {
    if (!sheet) return;
    setBusy(true); setError("");
    try {
      const q = await nativeXlsxQuery(path, sheet, sql || `SELECT * FROM data`, p, PAGE);
      setQuery(q); setPage(p);
    } catch (e: any) { setError(e?.message ?? String(e)); }
    finally { setBusy(false); }
  }

  const fileName = path.split(/[\\/]/).pop() || path;
  const columns = query ? query.columns : headers.map((h, i) => h ?? tf("dq.colN", { n: i + 1 }));
  const displayRows = query ? query.rows : rows;
  const more = query ? query.has_more : hasMore;

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal native-modal" onClick={(e) => e.stopPropagation()}>
        <div className="native-head">
          <div>
            <div className="native-title">{t("nativeData.title")} <span className="native-badge">Rust + DuckDB</span></div>
            <div className="native-sub">{t("nativeData.sub")}</div>
          </div>
          <button className="settings-close" title={t("nativeData.close")} onClick={onClose}>×</button>
        </div>
        {phase === "loading" && (
          <div className="dq-loading">
            <div className="dq-spinner" />
            <div>
              <div>{tf("nativeData.parsing", { name: fileName })}</div>
              <div className="native-sub" style={{ marginTop: 6 }}>
                {tf("nativeData.elapsed", { s: elapsedS.toFixed(1) })}
                {elapsedS > 2 ? t("nativeData.note") : ""}
              </div>
            </div>
          </div>
        )}
        {phase === "error" && <div className="dq-error">{error}</div>}
        {phase === "ready" && info && (
          <>
            <div className="native-bar">
              <select className="input" value={sheet} onChange={(e) => void switchSheet(e.target.value)}>
                {info.sheets.map((s) => <option key={s.name} value={s.name}>{tf("nativeData.sheetOption", { name: s.name, rows: s.rows, cols: s.cols })}</option>)}
              </select>
              <span className="native-meta">{query ? `SQL ${query.elapsed_ms}ms` : tf("nativeData.nativeMs", { ms: info.elapsed_ms })}</span>
              <input className="input native-sql" value={sql} onChange={(e) => setSql(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void runQuery(0); } }}
                placeholder={t("nativeData.placeholder")} />
              <button className="primary" disabled={busy} onClick={() => void runQuery(0)}>{t("nativeData.query")}</button>
            </div>
            {error && <div className="dq-error">{error}</div>}
            <div className="dq-hint">{t("nativeData.hint1")}<code>data</code>{t("nativeData.hint2")}<code>c0</code>{t("nativeData.hint3")}</div>
            <div className="dq-table-wrap">
              <table className="dq-table">
                <thead><tr>{columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
                <tbody>
                  {displayRows.slice(0, PAGE).map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{v ?? ""}</td>)}</tr>)}
                  {!displayRows.length && <tr><td colSpan={Math.max(1, columns.length)} className="dq-empty">{t("nativeData.noData")}</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="dq-foot">
              <span>{tf("dq.pageFoot", { p: page + 1, n: PAGE })}</span>
              <span className="grow" />
              <button disabled={page === 0 || busy} onClick={() => query ? void runQuery(page - 1) : void loadPage(page - 1)}>{t("dq.prev")}</button>
              <button disabled={!more || busy} onClick={() => query ? void runQuery(page + 1) : void loadPage(page + 1)}>{t("dq.next")}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
