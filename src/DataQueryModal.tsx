import { useEffect, useRef, useState } from "react";
import { DataStore, type DataQueryResult } from "./dataStore";
import { LIMITS } from "./limits";
import { applyCompletion, completeSql, type SqlCompletion } from "./sqlComplete";
import { useT, tf } from "./i18n";

export interface QuerySheet {
  id: string;
  name: string;
  active?: boolean;
}

export interface SheetPreview {
  rows: any[][];
  totalRows: number;
  totalCols: number;
}

export interface InsertOptions {
  mode: "newSheet" | "cell";
  cell: string;
  includeHeader: boolean;
}

interface Props {
  headers: any[];
  totalRows: number;
  getChunk: (start: number, count: number) => Promise<any[][]>;
  onClose: () => void;
  sourceSheetName?: string;
  sheets?: QuerySheet[];
  getSheetPreview?: (id: string, name: string) => Promise<SheetPreview>;
  onInsert?: (columns: string[], rows: any[][], opts: InsertOptions) => Promise<string | void> | string | void;
}

const PAGE_SIZE = 100;
const CHUNK = 5000;
const PREVIEW_ROWS = 10;
const PREVIEW_COLS = 14;
const INSERT_MAX_ROWS = 5000;
/** 超过此规模不建全量 SQLite 索引，改用按页直读窗口，避免百万行插入卡死。 */
const MAX_INDEX_ROWS = LIMITS.sqlIndexMaxRows;

function displayHeaders(headers: any[]): string[] {
  // 模块级函数：直接用 import 的 t（hook 只能在组件里用）

  return headers.map((h, i) => {
    const v = h && typeof h === "object" ? h.v : h;
    const s = v === null || v === undefined ? "" : String(v).trim();
    return s || tf("dq.colN", { n: i + 1 });
  });
}

function normCell(v: any): any {
  return v && typeof v === "object" ? v.v ?? null : v ?? null;
}


function parseCell(text: string): { row: number; col: number } | null {
  const m = text.trim().replace(/\$/g, "").match(/^([A-Za-z]+)(\d+)$/);
  if (!m) return null;
  const col = [...m[1].toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const row = Number(m[2]) - 1;
  return row >= 0 && col >= 0 ? { row, col } : null;
}

export function DataQueryModal({ headers, totalRows, getChunk, onClose, sourceSheetName, sheets = [], getSheetPreview, onInsert }: Props) {
  const { t, tf } = useT();
  const storeRef = useRef<DataStore | null>(null);
  const cancelledRef = useRef(false);
  const names = useRef(displayHeaders(headers)).current;
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [direct] = useState(totalRows > MAX_INDEX_ROWS);
  const directRef = useRef(totalRows > MAX_INDEX_ROWS);
  const [loaded, setLoaded] = useState(0);
  const [error, setError] = useState("");
  const [sql, setSql] = useState("SELECT * FROM data");
  const [suggestion, setSuggestion] = useState<SqlCompletion | null>(null);
  const [suggestIndex, setSuggestIndex] = useState(0);
  const sqlRef = useRef<HTMLTextAreaElement | null>(null);
  const [result, setResult] = useState<DataQueryResult>({ columns: [], rows: [], hasMore: false });
  const [page, setPage] = useState(0);
  const [running, setRunning] = useState(false);
  const [previewSheet, setPreviewSheet] = useState<string>(() => sheets.find((s) => s.active)?.id ?? sheets[0]?.id ?? "");
  const [preview, setPreview] = useState<SheetPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveMode, setSaveMode] = useState<"newSheet" | "cell">("newSheet");
  const [saveCell, setSaveCell] = useState("A1");
  const [includeHeader, setIncludeHeader] = useState(true);
  const [saveAll, setSaveAll] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const useResult = (r: DataQueryResult) => setResult(r);

  async function loadDirect(p: number) {
    setRunning(true);
    setError("");
    try {
      const rows = await getChunk(p * PAGE_SIZE, Math.min(PAGE_SIZE, Math.max(0, totalRows - p * PAGE_SIZE)));
      setResult({ columns: names, rows: rows.map((r) => r.map(normCell)), hasMore: (p + 1) * PAGE_SIZE < totalRows });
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

  async function loadPreview(sheetId: string) {
    if (!getSheetPreview || !sheetId) return;
    const sh = sheets.find((s) => s.id === sheetId);
    if (!sh) return;
    setPreviewLoading(true);
    try {
      setPreview(await getSheetPreview(sheetId, sh.name));
    } catch (e: any) {
      setPreview({ rows: [], totalRows: 0, totalCols: 0 });
    } finally {
      setPreviewLoading(false);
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

  useEffect(() => {
    if (phase === "ready" && previewSheet) void loadPreview(previewSheet);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, previewSheet]);

  // Esc 关闭保存浮层
  useEffect(() => {
    if (!saveOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setSaveOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saveOpen]);

  const label = (c: string) => {
    if (/^c\d+$/.test(c)) {
      const i = Number(c.slice(1));
      return names[i] ?? c;
    }
    return c;
  };
  function refreshSuggestions(force = false, value = sql, caretOverride?: number) {
    const el = sqlRef.current;
    if (!el) return;
    const caret = caretOverride ?? el.selectionStart ?? value.length;
    const next = completeSql(value, caret, names);
    if (!next || (!force && !next.items.length)) { setSuggestion(null); return; }
    // 光标前没有正在输入的词，也没有按 Ctrl+Space 时，不强行弹出
    const token = value.slice(next.start, next.end);
    if (!force && !token && !/\s$/.test(value.slice(0, caret))) { setSuggestion(null); return; }
    setSuggestion(next);
    setSuggestIndex(0);
  }

  function chooseSuggestion(item: any) {
    if (!suggestion) return;
    const next = applyCompletion(sql, suggestion, item);
    setSql(next.value);
    setSuggestion(null);
    requestAnimationFrame(() => {
      const el = sqlRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    });
  }

  async function collectAllRows(): Promise<any[][]> {
    const out: any[][] = [];
    if (direct) {
      for (let start = 0; start < totalRows && out.length < INSERT_MAX_ROWS; start += 500) {
        const chunk = await getChunk(start, Math.min(500, totalRows - start));
        out.push(...chunk.map((r) => r.map(normCell)));
      }
    } else if (storeRef.current) {
      for (let p = 0; out.length < INSERT_MAX_ROWS; p++) {
        const r = await storeRef.current.query(sql, p, 500);
        out.push(...r.rows);
        if (!r.hasMore || !r.rows.length) break;
      }
    }
    return out.slice(0, INSERT_MAX_ROWS);
  }

  async function saveResult() {
    if (!onInsert) return;
    const cell = parseCell(saveCell);
    if (saveMode === "cell" && !cell) { setSaveError(t("dq.badCell")); return; }
    setSaving(true); setSaveError("");
    try {
      const rows = saveAll ? await collectAllRows() : result.rows;
      if (!rows.length) throw new Error(t("dq.noResultToSave"));
      const cols = result.columns.map(label);
      await onInsert(cols, rows, { mode: saveMode, cell: saveCell.trim().toUpperCase(), includeHeader });
      setSaveOpen(false);
    } catch (e: any) {
      setSaveError(e?.message ?? String(e));
    } finally {
      setSaving(false);
    }
  }

  const previewRows = (preview?.rows ?? []).slice(0, PREVIEW_ROWS).map((r) => r.slice(0, PREVIEW_COLS));
  const previewCols = Math.max(1, ...previewRows.map((r) => r.length));
  const currentSheet = sheets.find((s) => s.id === previewSheet);

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal data-query-modal" onClick={(e) => e.stopPropagation()}>
        <div className="dq-head">
          <div>
            <div className="dq-title">{t("dq.title")} <span className="dq-badge">SQLite</span></div>
            <div className="dq-sub">{t("dq.sub")}</div>
          </div>
          <button className="settings-close" title={t("dq.close")} onClick={onClose}>×</button>
        </div>

        {phase === "loading" && (
          <div className="dq-loading">
            <div className="dq-spinner" />
            <div>{t("dq.buildingIndex")}</div>
            <div className="dq-progress">{tf("dq.rowsProgress", { done: loaded.toLocaleString(), total: totalRows.toLocaleString() })}</div>
            <div className="dq-hint">{t("dq.indexNote")}</div>
          </div>
        )}
        {phase === "error" && <div className="dq-error">{tf("dq.dataFailed", { msg: error })}</div>}

        {phase === "ready" && (
          <div className="dq-body">
            <aside className="dq-side">
              <div className="dq-side-head">{t("dq.sheetsHead")} <span>{sheets.length}</span></div>
              <div className="dq-sheet-list">
                {sheets.map((s) => (
                  <button key={s.id} className={"dq-sheet" + (s.id === previewSheet ? " on" : "")}
                    onClick={() => setPreviewSheet(s.id)} title={s.name}>
                    <span className="dq-sheet-dot" />
                    <span className="dq-sheet-name">{s.name}</span>
                    {s.active && <span className="dq-sheet-active">{t("dq.current")}</span>}
                  </button>
                ))}
                {!sheets.length && <div className="dq-side-empty">{t("dq.noSheets")}</div>}
              </div>
              <div className="dq-side-foot">{t("dq.sqlSource")}<br /><b>{sourceSheetName || t("dq.currentSelection")}</b></div>
            </aside>

            <section className="dq-main">
              <div className="dq-preview-card">
                <div className="dq-preview-head">
                  <span>{t("dq.preview")} <b>{currentSheet?.name ?? "—"}</b></span>
                  <span className="dq-preview-meta">
                    {preview ? tf("dq.size", { rows: preview.totalRows.toLocaleString(), cols: preview.totalCols.toLocaleString() }) : ""}
                    {previewLoading ? t("dq.reading") : ""}
                  </span>
                </div>
                <div className="dq-preview-wrap">
                  <table className="dq-preview-table">
                    <thead>
                      <tr className="dq-preview-alias-row">
                        {Array.from({ length: previewCols }, (_, ci) => <td key={ci}>c{ci}</td>)}
                      </tr>
                    </thead>
                    <tbody>
                      {previewRows.map((row, ri) => (
                        <tr key={ri}>{Array.from({ length: previewCols }, (_, ci) => (
                          <td key={ci} className={ri === 0 ? "head" : ""}>{row[ci] === null || row[ci] === undefined ? "" : String(row[ci])}</td>
                        ))}</tr>
                      ))}
                      {!previewRows.length && <tr><td className="dq-preview-empty">{t("dq.noPreview")}</td></tr>}
                    </tbody>
                  </table>
                </div>
              </div>

              {direct ? (
                <div className="dq-hint dq-direct-hint">{tf("dq.directHint", { size: PAGE_SIZE, max: MAX_INDEX_ROWS.toLocaleString() })}</div>
              ) : (
                <div className="dq-query-card">
                  <div className="dq-source-line">
                    <span>{t("dq.sqlSource")}</span>
                    <b>{sourceSheetName || t("dq.currentSelection")}</b>
                    <em>{tf("dq.rowsLine", { n: totalRows.toLocaleString() })}</em>
                  </div>
                  <div className="dq-editor-wrap">
                    <textarea ref={sqlRef} className="input dq-sql" rows={3} value={sql} spellCheck={false}
                      onChange={(e) => { const v = e.target.value; setSql(v); refreshSuggestions(false, v, e.target.selectionStart ?? v.length); }}
                      onBlur={() => window.setTimeout(() => setSuggestion(null), 120)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          setSuggestion(null);
                          if (storeRef.current) void run(storeRef.current, sql, 0);
                          return;
                        }
                        if ((e.metaKey || e.ctrlKey) && e.key === " ") {
                          e.preventDefault();
                          refreshSuggestions(true);
                          return;
                        }
                        if (!suggestion) return;
                        if (e.key === "ArrowDown") { e.preventDefault(); setSuggestIndex((i) => (i + 1) % suggestion.items.length); return; }
                        if (e.key === "ArrowUp") { e.preventDefault(); setSuggestIndex((i) => (i - 1 + suggestion.items.length) % suggestion.items.length); return; }
                        if (e.key === "Enter" || e.key === "Tab") {
                          e.preventDefault();
                          chooseSuggestion(suggestion.items[suggestIndex] ?? suggestion.items[0]);
                          return;
                        }
                        if (e.key === "Escape") { e.preventDefault(); setSuggestion(null); }
                      }}
                      placeholder={t("dq.placeholder")} />
                    {suggestion && (
                      <div className="dq-suggest" onMouseDown={(e) => e.preventDefault()}>
                        <div className="dq-suggest-head"><span>{t("dq.suggestHead")}</span><span>{t("dq.suggestHint")}</span></div>
                        <div className="dq-suggest-list">
                          {suggestion.items.map((item, i) => (
                            <button key={item.kind + item.label} className={"dq-suggest-item" + (i === suggestIndex ? " on" : "")}
                              onMouseEnter={() => setSuggestIndex(i)}
                              onClick={() => chooseSuggestion(item)}>
                              <span className={"dq-suggest-kind " + item.kind}>{item.kind === "column" ? t("dq.label.field") : item.kind === "function" ? t("dq.label.function") : item.kind === "table" ? t("dq.label.table") : t("dq.label.keyword")}</span>
                              <span className="dq-suggest-label">{item.label}</span>
                              {item.detail && <span className="dq-suggest-detail">{item.detail}</span>}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="dq-toolbar">
                    <span className="dq-kbd">{t("dq.kbdHint")}</span>
                    <button className="primary dq-run" disabled={running}
                      onClick={() => { if (storeRef.current) void run(storeRef.current, sql, 0); }}>{running ? t("dq.querying") : t("dq.run")}</button>
                  </div>
                </div>
              )}
              <div className="dq-hint">{t("dq.hint1")}<code>data</code>{t("dq.hint2")}<code>c0</code>…<code>cN</code>{t("dq.hint3")}<code>'医疗'</code>{t("dq.hint4")}</div>
              {error && <div className="dq-error">{error}</div>}

              <div className="dq-result-head">
                <span>{t("dq.queryResult")}</span>
                <span className="dq-result-meta">{tf("dq.resultMeta", { n: result.rows.length, p: page + 1 })}</span>
                {onInsert && <button className="dq-save-btn" onClick={() => { setSaveError(""); setSaveOpen((v) => !v); }}>{t("dq.saveResult")}</button>}
              </div>
              <div className="dq-table-wrap">
                <table className="dq-table">
                  <thead><tr>{result.columns.map((c) => <th key={c}>{label(c)}</th>)}</tr></thead>
                  <tbody>
                    {result.rows.map((row, ri) => (
                      <tr key={ri}>{row.map((v, ci) => <td key={ci}>{v === null || v === undefined ? "" : String(v)}</td>)}</tr>
                    ))}
                    {!result.rows.length && <tr><td colSpan={Math.max(1, result.columns.length)} className="dq-empty">{t("dq.noResult")}</td></tr>}
                  </tbody>
                </table>
              </div>
              {!running && !error && result.rows.length === 0 && (
                <div className="dq-zero-hint">
                  {t("dq.zeroHint1")}
                  <code>SELECT fee_name, length(fee_name) FROM data WHERE fee_name LIKE '%医疗%' LIMIT 5</code>
                  {t("dq.zeroHint2")}
                </div>
              )}

              {saveOpen && onInsert && (
                <div className="dq-save-panel">
                  <div className="dq-save-head">{t("dq.saveHead")} <button onClick={() => setSaveOpen(false)}>×</button></div>
                  <div className="dq-save-row">
                    <label><input type="radio" checked={saveMode === "newSheet"} onChange={() => setSaveMode("newSheet")} /> {t("dq.newSheet")}</label>
                    <label><input type="radio" checked={saveMode === "cell"} onChange={() => setSaveMode("cell")} /> {t("dq.currentCell")}</label>
                  </div>
                  <div className="dq-save-row">
                    <span className="dq-save-label">{t("dq.position")}</span>
                    <input className="input dq-cell-input" value={saveCell} disabled={saveMode === "newSheet"}
                      onChange={(e) => setSaveCell(e.target.value)} placeholder="A1" />
                    <span className="dq-save-tip">{saveMode === "newSheet" ? t("dq.autoName") : t("dq.writeFromCell")}</span>
                  </div>
                  <div className="dq-save-row">
                    <label><input type="checkbox" checked={includeHeader} onChange={(e) => setIncludeHeader(e.target.checked)} /> {t("dq.includeHeader")}</label>
                    <label><input type="checkbox" checked={saveAll} onChange={(e) => setSaveAll(e.target.checked)} /> {tf("dq.saveAll", { n: INSERT_MAX_ROWS.toLocaleString() })}</label>
                  </div>
                  {saveError && <div className="dq-error">{saveError}</div>}
                  <div className="dq-save-foot">
                    <span className="dq-save-note">{t("dq.saveNote")}</span>
                    <button onClick={() => setSaveOpen(false)}>{t("common.cancel")}</button>
                    <button className="primary" disabled={saving} onClick={() => void saveResult()}>{saving ? t("dq.saving") : t("dq.save")}</button>
                  </div>
                </div>
              )}

              <div className="dq-foot">
                <span>{tf("dq.pageFoot", { p: page + 1, n: PAGE_SIZE })}</span>
                <span className="grow" />
                <button disabled={page === 0 || running} onClick={() => direct ? void loadDirect(page - 1) : (storeRef.current && void run(storeRef.current, sql, page - 1))}>{t("dq.prev")}</button>
                <button disabled={!result.hasMore || running} onClick={() => direct ? void loadDirect(page + 1) : (storeRef.current && void run(storeRef.current, sql, page + 1))}>{t("dq.next")}</button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
