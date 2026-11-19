import { useState } from "react";
import { nativeSummary } from "./native";

interface Props {
  headers: (string | null)[];
  path: string;
  sheet: string;
  sourceName: string;
  onClose: () => void;
  onCreate: (title: string, table: (string | number | null)[][]) => void;
}

const AGG = [
  { id: "sum", label: "求和" },
  { id: "count", label: "计数" },
  { id: "avg", label: "平均" },
  { id: "max", label: "最大" },
  { id: "min", label: "最小" },
];

export function NativeSummaryModal({ headers, path, sheet, sourceName, onClose, onCreate }: Props) {
  const names = headers.map((h, i) => h || `列${i + 1}`);
  const [rowField, setRowField] = useState(0);
  const [selected, setSelected] = useState<number[]>([]);
  const [agg, setAgg] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function build() {
    if (!selected.length) { setError("至少选择一个值字段"); return; }
    setBusy(true); setError("");
    try {
      const r = await nativeSummary(path, sheet, [Number(rowField)], selected.map((field) => ({ field, agg: agg[field] ?? "sum" })));
      const table: (string | number | null)[][] = [];
      table.push([names[rowField] ?? "行", ...selected.map((f) => names[f])]);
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
        const total: (string | number | null)[] = ["总计"];
        for (let i = 1; i <= selected.length; i++) {
          let n = 0;
          for (const row of r.rows) n += Number(row[i] ?? 0) || 0;
          total.push(Math.round(n * 100) / 100);
        }
        table.push(total);
      }
      onCreate(`${sourceName.replace(/\.xlsx$/i, "")}_汇总.xlsx`, table);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally { setBusy(false); }
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal native-summary-modal" onClick={(e) => e.stopPropagation()}>
        <div className="native-head">
          <div>
            <div className="native-title">原生汇总 <span className="native-badge">DuckDB</span></div>
            <div className="native-sub">在完整 sheet 上计算，不依赖 Univer 视口；结果生成新的静态汇总表</div>
          </div>
          <button className="settings-close" title="关闭" onClick={onClose}>×</button>
        </div>
        <div className="ns-row">
          <label>行字段</label>
          <select className="input" value={rowField} onChange={(e) => setRowField(Number(e.target.value))}>
            {names.map((n, i) => <option key={i} value={i}>{n}</option>)}
          </select>
        </div>
        <div className="ns-values">
          <div className="ns-label">值字段（可多选）</div>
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
          <span className="ns-hint">大文件在 Rust 侧计算；生成后是一个独立静态表，可另存为 xlsx。</span>
          <button onClick={onClose}>取消</button>
          <button className="primary" disabled={busy} onClick={() => void build()}>{busy ? "计算中…" : "生成汇总"}</button>
        </div>
      </div>
    </div>
  );
}
