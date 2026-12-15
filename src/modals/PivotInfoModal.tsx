// 透视表只读结构视图（PB-2，规划 §5.2.6）。
// 逐张列出从 snapshot.__pivotRaw 解析出的透视表：名称、宿主表、源区域、四区字段、总计/小计、重算支持情况。
// 不做创建/编辑（四区编辑在 PB-4 的 PivotModal）。
import { useEffect } from "react";
import type { ParsedPivot, PivotRecalcIssue } from "../pivot/parse";
import { useT } from "../i18n";

export interface PivotInfoModalCtx {
  pivots: ParsedPivot[];
  docName?: string;
  onClose: () => void;
}

const AGG_KEY = {
  sum: "pivot.info.agg.sum",
  count: "pivot.info.agg.count",
  avg: "pivot.info.agg.avg",
  max: "pivot.info.agg.max",
  min: "pivot.info.agg.min",
} as const;

const GROUP_KEY = {
  date: "pivot.info.group.date",
  numeric: "pivot.info.group.numeric",
  other: "pivot.info.group.other",
} as const;

export function PivotInfoModal({ ctx }: { ctx: PivotInfoModalCtx }) {
  const { t, tf } = useT();
  const { pivots, docName, onClose } = ctx;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const aggText = (v: ParsedPivot["values"][number]): string =>
    v.agg ? t(AGG_KEY[v.agg]) : (v.rawSubtotal || "—");

  const formatValue = (v: ParsedPivot["values"][number]): string => {
    const agg = aggText(v);
    return v.caption
      ? tf("pivot.info.valueWithCaption", { caption: v.caption, field: v.field, agg })
      : tf("pivot.info.valueWithoutCaption", { field: v.field, agg });
  };

  const zoneText = (fields: string[]): string =>
    fields.length ? fields.join(t("common.listSeparator")) : t("pivot.info.none");

  const formatHost = (p: ParsedPivot): string =>
    p.host.sheet + (p.host.cell ? `!${p.host.cell}` : "");

  const formatSource = (p: ParsedPivot): string => {
    if (p.source.sheet && p.source.ref) return `${p.source.sheet}!${p.source.ref}`;
    if (p.source.sheet) return p.source.sheet;
    return t("pivot.info.noSource");
  };

  const onOff = (on: boolean): string => t(on ? "pivot.info.on" : "pivot.info.off");

  const layoutText = (p: ParsedPivot): string => {
    const f = p.layoutFlags;
    return [
      `${t("pivot.info.layoutCompact")} ${onOff(f.compact)}`,
      `${t("pivot.info.layoutCompactData")} ${onOff(f.compactData)}`,
      `${t("pivot.info.layoutOutline")} ${onOff(f.outline)}`,
      `${t("pivot.info.layoutOutlineData")} ${onOff(f.outlineData)}`,
      tf("pivot.info.indent", { n: f.indent }),
    ].join(" · ");
  };

  const totalsText = (p: ParsedPivot): string => [
    `${t("pivot.info.rowGrandTotals")} ${onOff(p.rowGrandTotals)}`,
    `${t("pivot.info.colGrandTotals")} ${onOff(p.colGrandTotals)}`,
    `${t("pivot.info.rowSubtotals")} ${onOff(p.rowSubtotals)}`,
    `${t("pivot.info.colSubtotals")} ${onOff(p.colSubtotals)}`,
  ].join(" · ");

  const reasonText = (r: PivotRecalcIssue): string => {
    switch (r.kind) {
      case "groupedField": {
        const group = t(r.groupKind ? GROUP_KEY[r.groupKind] : "pivot.info.group.other");
        return tf("pivot.info.reason.groupedField", {
          field: r.field ?? "—",
          group,
          detail: r.detail ?? "—",
        });
      }
      case "showDataAs":
        return tf("pivot.info.reason.showDataAs", { field: r.field ?? "—", detail: r.detail ?? "—" });
      case "calculatedField":
        return tf("pivot.info.reason.calculatedField", { field: r.field ?? "—" });
      case "unsupportedAggregation":
        return tf("pivot.info.reason.unsupportedAggregation", { field: r.field ?? "—", detail: r.detail ?? "—" });
      case "externalSource":
        return t("pivot.info.reason.externalSource");
      default:
        return r.kind;
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div
        className="modal pivot-info-modal"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(640px, calc(100vw - 48px))",
          maxHeight: "calc(100vh - 80px)",
          overflowY: "auto",
          padding: "18px 22px 14px",
        }}
      >
        <div className="modal-title">
          {t("pivot.info.title")}{docName ? ` · ${docName}` : ""}
        </div>
        <div className="modal-hint">{t("pivot.info.hint")}</div>

        {pivots.length === 0 && (
          <div style={{ fontSize: 12.5, color: "var(--text-3)", padding: "8px 0 4px" }}>
            {t("pivot.info.empty")}
          </div>
        )}

        {pivots.map((p, idx) => (
          <section
            key={`${p.partPath ?? p.name}-${idx}`}
            style={{
              border: "1px solid var(--border)",
              borderRadius: 8,
              padding: "10px 12px",
              marginBottom: 10,
              background: "var(--surface-2)",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                marginBottom: 6,
              }}
            >
              <strong style={{ fontSize: 13.5 }}>{p.name}</strong>
              <span
                style={{
                  fontSize: 11,
                  padding: "1px 7px",
                  borderRadius: 999,
                  border: `1px solid ${p.recalc.supported ? "var(--border)" : "#e0b878"}`,
                  color: p.recalc.supported ? "var(--text-2)" : "#8a4b00",
                  whiteSpace: "nowrap",
                }}
              >
                {t(p.recalc.supported ? "pivot.info.recalcSupported" : "pivot.info.recalcUnsupported")}
              </span>
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "86px 1fr",
                rowGap: 4,
                columnGap: 8,
                fontSize: 12.5,
                lineHeight: 1.55,
              }}
            >
              <span style={{ color: "var(--text-3)" }}>{t("pivot.info.host")}</span>
              <span>{formatHost(p)}</span>

              <span style={{ color: "var(--text-3)" }}>{t("pivot.info.source")}</span>
              <span>{formatSource(p)}</span>

              <span style={{ color: "var(--text-3)" }}>{t("pivot.info.filters")}</span>
              <span>{zoneText(p.filters)}</span>

              <span style={{ color: "var(--text-3)" }}>{t("pivot.info.columns")}</span>
              <span>{zoneText(p.cols)}</span>

              <span style={{ color: "var(--text-3)" }}>{t("pivot.info.rows")}</span>
              <span>{zoneText(p.rows)}</span>

              <span style={{ color: "var(--text-3)" }}>{t("pivot.info.values")}</span>
              <span>{p.values.length ? p.values.map(formatValue).join(t("common.listSeparator")) : t("pivot.info.none")}</span>

              <span style={{ color: "var(--text-3)" }}>{t("pivot.info.layout")}</span>
              <span>{layoutText(p)}</span>

              <span style={{ color: "var(--text-3)" }}>{t("pivot.info.totals")}</span>
              <span>{totalsText(p)}</span>

              <span style={{ color: "var(--text-3)" }}>{t("pivot.info.recalc")}</span>
              <span style={{ color: p.recalc.supported ? "var(--text-1)" : "#8a4b00" }}>
                {t(p.recalc.supported ? "pivot.info.recalcSupported" : "pivot.info.recalcUnsupported")}
                {!p.recalc.supported && p.recalc.reasons.length > 0 && (
                  <ul style={{ margin: "3px 0 0", paddingLeft: 16 }}>
                    {p.recalc.reasons.map((r, i) => (
                      <li key={i}>{reasonText(r)}</li>
                    ))}
                  </ul>
                )}
              </span>
            </div>
          </section>
        ))}

        <div className="modal-actions">
          <button className="primary" onClick={onClose}>{t("common.close")}</button>
        </div>
      </div>
    </div>
  );
}
