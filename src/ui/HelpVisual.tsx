import { useT } from "../i18n";

export function HelpVisual({ kind }: { kind: string }) {
  const { t } = useT();
  if (kind === "pivot" || kind === "table") {
    return (
      <div className="help-visual hv-table">
        <div className="hv-table-row hv-head"><span>{t("helpVisual.dept")}</span><span>{t("helpVisual.jan")}</span><span>{t("helpVisual.feb")}</span></div>
        <div className="hv-table-row"><span>A</span><span className="num">1,200</span><span className="num">980</span></div>
        <div className="hv-table-row"><span>B</span><span className="num">760</span><span className="num">1,050</span></div>
        <div className="hv-caption">{kind === "pivot" ? t("helpVisual.pivotCaption") : t("helpVisual.tableCaption")}</div>
      </div>
    );
  }
  if (kind === "chart") {
    return (
      <div className="help-visual hv-chart">
        <svg viewBox="0 0 220 110" aria-hidden="true">
          <line x1="16" y1="94" x2="210" y2="94" />
          <rect x="34" y="58" width="22" height="36" rx="3" />
          <rect x="72" y="36" width="22" height="58" rx="3" />
          <rect x="110" y="48" width="22" height="46" rx="3" />
          <rect x="148" y="22" width="22" height="72" rx="3" />
          <polyline points="45,55 83,33 121,45 159,19" />
        </svg>
        <div className="hv-caption">{t("helpVisual.chartCaption")}</div>
      </div>
    );
  }
  if (kind === "format") {
    return (
      <div className="help-visual hv-format">
        <span className="hv-chip strong">B</span><span className="hv-chip italic">I</span><span className="hv-chip underline">U</span>
        <span className="hv-swatch" style={{ background: "#1f2937" }} /><span className="hv-swatch" style={{ background: "#2f6bff" }} /><span className="hv-swatch" style={{ background: "#f59e0b" }} />
        <div className="hv-caption">{t("helpVisual.formatCaption")}</div>
      </div>
    );
  }
  if (kind === "merge") {
    return (
      <div className="help-visual hv-grid">
        <div className="hv-merge-box">{t("helpVisual.mergeBox")}</div><div className="hv-grid-side">{t("helpVisual.gridSide")}</div>
        <div className="hv-caption">{t("helpVisual.mergeCaption")}</div>
      </div>
    );
  }
  if (kind === "grid") {
    return (
      <div className="help-visual hv-gridline">
        <div className="hv-lines"><span /><span /><span /><span /><span /><span /><span /><span /><span /></div>
        <div className="hv-caption">{t("helpVisual.gridCaption")}</div>
      </div>
    );
  }
  if (kind === "split") {
    return (
      <div className="help-visual hv-split">
        <div className="hv-mini"><b>{t("helpVisual.principalReduced")}</b><span /><span /></div>
        <div className="hv-mini"><b>{t("helpVisual.principalOverdue")}</b><span /><span /></div>
        <div className="hv-mini"><b>{t("helpVisual.principalRemaining")}</b><span /><span /></div>
        <div className="hv-caption">{t("helpVisual.splitCaption")}</div>
      </div>
    );
  }
  if (kind === "keys") {
    return (
      <div className="help-visual hv-keys">
        <kbd>⌘</kbd><kbd>S</kbd><span>{t("helpVisual.keysSave")}</span><kbd>⌘</kbd><kbd>O</kbd><span>{t("helpVisual.keysOpen")}</span><kbd>⌘</kbd><kbd>Enter</kbd><span>{t("helpVisual.keysFill")}</span>
        <div className="hv-caption">{t("helpVisual.keysCaption")}</div>
      </div>
    );
  }
  if (kind === "sql") {
    return (
      <div className="help-visual hv-sql">
        <code>SELECT 部门, SUM(金额)<br />FROM data<br />GROUP BY 部门</code>
        <div className="hv-caption">{t("helpVisual.sqlCaption")}</div>
      </div>
    );
  }
  if (kind === "native") {
    return (
      <div className="help-visual hv-native">
        <span className="hv-chip strong">Rust</span><span className="hv-arrow">→</span><span className="hv-chip">DuckDB</span><span className="hv-arrow">→</span><span className="hv-chip">{t("helpVisual.nativeReadonly")}</span>
        <div className="hv-caption">{t("helpVisual.nativeCaption")}</div>
      </div>
    );
  }
  return null;
}
