import { useState } from "react";
import { nativeSummary } from "./native";
import { t, useT } from "./i18n";

interface Props {
  headers: (string | null)[];
  path: string;
  sheet: string;
  sourceName: string;
  onClose: () => void;
  onCreate: (title: string, table: (string | number | null)[][]) => void;
}

// 每次读时按当前语言取（模块级常量里的 t() 只会在加载时算一次）
const AGG = [
  { id: "sum", get label() { return t("nativeSummary.sum"); } },
  { id: "count", get label() { return t("nativeSummary.count"); } },
  { id: "avg", get label() { return t("nativeSummary.avg"); } },
  { id: "max", get label() { return t("nativeSummary.max"); } },
  { id: "min", get label() { return t("nativeSummary.min"); } },
];

export function NativeSummaryModal({ headers, path, sheet, sourceName, onClose, onCreate }: Props) {
  const { t, tf } = useT();
  const names = headers.map((h, i) => h || tf("nativeSummary.colN", { n: i + 1 }));
  const [rowField, setRowField] = useState(0);
  const [selected, setSelected] = useState<number[]>([]);
  const [agg, setAgg] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function build() {
    if (!selected.length) { setError(t("nativeSummary.needValue")); return; }
    setBusy(true); setError("");
    try {
      const r = await nativeSummary(path, sheet, [Number(rowField)], selected.map((field) => ({ field, agg: agg[field] ?? "sum" })));
      const table: (string | number | null)[][] = [];
      table.push([names[rowField] ?? t("nativeSummary.rows"), ...selected.map((f) => names[f])]);
      for (const row of r.rows) {
        table.push(row.map((v, i) => {
          if (v === null) return null;
          if (i === 0) return v;
          const n = Number(v);
          return Number.isFinite(n) ? Math.round(n * 100) / 100 : v;
        }));
      }
      // 汇总总计行（仅对数值列求和；count 也相加）
      if (r.rows.length) {
        const total: (string | number | null)[] = [t("nativeSummary.total")];
        for (let i = 1; i <= selected.length; i++) {
          let n = 0;
          for (const row of r.rows) n += Number(row[i] ?? 0) || 0;
          total.push(Math.round(n * 100) / 100);
        }
        table.push(total);
      }
      onCreate(tf("nativeSummary.fileName", { name: sourceName.replace(/\.xlsx$/i, "") }), table);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally { setBusy(false); }
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal native-summary-modal" onClick={(e) => e.stopPropagation()}>
        <div className="native-head">
          <div>
            <div className="native-title">{t("nativeSummary.title")} <span className="native-badge">DuckDB</span></div>
            <div className="native-sub">{t("nativeSummary.sub")}</div>
          </div>
          <button className="settings-close" title={t("nativeSummary.close")} onClick={onClose}>×</button>
        </div>
        <div className="ns-row">
          <label>{t("nativeSummary.rowField")}</label>
          <select className="input" value={rowField} onChange={(e) => setRowField(Number(e.target.value))}>
            {names.map((n, i) => <option key={i} value={i}>{n}</option>)}
          </select>
        </div>
        <div className="ns-values">
          <div className="ns-label">{t("nativeSummary.valueFields")}</div>
          <div className="ns-grid">
            {names.map((n, i) => (
              <label key={i} className={"ns-item" + (selected.includes(i) ? " on" : "")}>
                <input type="checkbox" checked={selected.includes(i)} onChange={(e) => {
                  setSelected((prev) => e.target.checked ? [...prev, i] : prev.filter((x) => x !== i));
                  if (e.target.checked) setAgg((p) => ({ ...p, [i]: p[i] ?? "sum" }));
                }} />
                <span className="ns-name" title={n}>{n}</span>
                {selected.includes(i) && (
                  <select className="ns-agg" value={agg[i] ?? "sum"} onChange={(e) => setAgg((p) => ({ ...p, [i]: e.target.value }))}
                    onClick={(e) => e.stopPropagation()}>
                    {AGG.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                  </select>
                )}
              </label>
            ))}
          </div>
        </div>
        {error && <div className="dq-error">{error}</div>}
        <div className="ns-foot">
          <span className="ns-hint">{t("nativeSummary.hint")}</span>
          <button onClick={onClose}>{t("common.cancel")}</button>
          <button className="primary" disabled={busy} onClick={() => void build()}>{busy ? t("nativeSummary.computing") : t("nativeSummary.generate")}</button>
        </div>
      </div>
    </div>
  );
}
