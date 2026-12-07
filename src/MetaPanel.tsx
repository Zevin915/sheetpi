import { useEffect, useRef, useState } from "react";
import { getMeta, describeSheet, type WorkbookMeta } from "./meta";
import { useT, t as tl } from "./i18n";

interface Props {
  onSelectSheet: (sheetId: string) => void;
  onClose: () => void;
}

/** 元数据面板：结构 / 字段 / AI 视角（AI能力设计.md §6.7） */
export function MetaPanel({ onSelectSheet, onClose }: Props) {
  const { t, tf } = useT();
  const [meta, setMeta] = useState<WorkbookMeta | null>(() => getMeta(true));
  const [selected, setSelected] = useState<string>("");
  const [tab, setTab] = useState<"fields" | "ai">("fields");
  const timer = useRef<number | null>(null);

  useEffect(() => {
    const tick = () => setMeta(getMeta());
    tick();
    timer.current = window.setInterval(tick, 700);
    return () => { if (timer.current) window.clearInterval(timer.current); };
  }, []);

  useEffect(() => {
    if (!meta) return;
    if (!selected || !meta.sheets.some((s) => s.id === selected)) {
      setSelected(meta.activeSheetId || meta.sheets[0]?.id || "");
    }
  }, [meta, selected]);

  const sheet = meta?.sheets.find((s) => s.id === selected) ?? null;
  const desc = sheet ? describeSheet(sheet) : null;

  return (
    <aside className="meta-panel" aria-label={t("meta.title")}>
      <div className="meta-head">
        <div>
          <div className="meta-title">{t("meta.title")}</div>
          <div className="meta-sub">{meta?.name || t("meta.notOpen")} · v{meta?.version ?? 0} · {t("meta.autoUpdate")}</div>
        </div>
        <button className="meta-close" title={t("meta.close")} onClick={onClose}>×</button>
      </div>

      <div className="meta-sheets">
        {(meta?.sheets ?? []).map((s) => (
          <button key={s.id} className={"meta-sheet" + (s.id === selected ? " on" : "")} onClick={() => setSelected(s.id)}>
            <span className="meta-sheet-name">{s.name}</span>
            <span className="meta-sheet-meta">{s.rows}×{s.cols}{s.hidden ? t("meta.hidden") : ""}</span>
          </button>
        ))}
        {!meta?.sheets?.length && <div className="meta-empty">{t("meta.emptyWorkbook")}</div>}
      </div>

      {sheet && (
        <>
          <div className="meta-summary">
            <div><span>{t("meta.region")}</span><b>{sheet.primary?.range ?? "—"}</b></div>
            <div><span>{t("meta.headerRow")}</span><b>{sheet.primary?.headerRow != null ? tf("meta.headerConfidence", { row: sheet.primary.headerRow + 1, pct: Math.round((sheet.primary.confidence ?? 0) * 100) }) : t("meta.unrecognized")}</b></div>
            <div><span>{t("meta.typeLabel")}</span><b>{kindLabel(sheet.primary?.kind)}</b></div>
            <div><span>{t("meta.fields")}</span><b>{sheet.primary?.columns.length ?? 0}</b></div>
            {sheet.primary?.source && <div className="meta-source">{tf("meta.source", { v: `${sheet.primary.source.type}${sheet.primary.source.from ? ` · ${sheet.primary.source.from}` : ""}` })}</div>}
          </div>

          <div className="meta-tabs">
            <button className={"meta-tab" + (tab === "fields" ? " on" : "")} onClick={() => setTab("fields")}>{t("meta.fieldsTab")}</button>
            <button className={"meta-tab" + (tab === "ai" ? " on" : "")} onClick={() => setTab("ai")}>{t("meta.aiTab")}</button>
            <button className="meta-goto" onClick={() => onSelectSheet(sheet.id)}>{t("meta.locate")}</button>
          </div>

          {tab === "fields" ? (
            <div className="meta-fields">
              <div className="meta-row head">
                <span>{t("meta.colLetter")}</span><span>{t("meta.fieldName")}</span><span>{t("meta.typeLabel")}</span><span>{t("meta.nonEmpty")}</span><span>{t("meta.sample")}</span>
              </div>
              {(sheet.primary?.columns ?? []).map((c) => (
                <div key={c.index} className={"meta-row" + (c.name ? "" : " unnamed")}>
                  <span className="meta-letter">{c.letter}</span>
                  <span className="meta-name" title={c.name ?? t("meta.noHeader")}>{c.name ?? "—"}</span>
                  <span className="meta-type">{typeLabel(c.type)}</span>
                  <span className="meta-rate">{Math.round((c.nonEmptyRate ?? 0) * 100)}%</span>
                  <span className="meta-samples" title={c.samples.join(" · ")}>{c.samples.slice(0, 2).join(" · ") || "—"}</span>
                </div>
              ))}
              {!sheet.primary?.columns.length && <div className="meta-empty">{t("meta.noData")}</div>}
            </div>
          ) : (
            <pre className="meta-ai">{JSON.stringify(desc, null, 2)}</pre>
          )}

          <div className="meta-foot">
            {t("meta.foot")}
          </div>
        </>
      )}
    </aside>
  );
}

function kindLabel(kind?: string): string {
  return kind === "table" ? tl("meta.kind.table") : kind === "matrix" ? tl("meta.kind.block") : kind === "summary" ? tl("meta.kind.summary") : kind === "chart-page" ? tl("meta.kind.chartsheet") : "—";
}

function typeLabel(type: string): string {
  return type === "number" ? tl("meta.type.number") : type === "date" ? tl("meta.type.date") : type === "text" ? tl("meta.type.text") : type === "bool" ? tl("meta.type.bool") : type === "mixed" ? tl("meta.type.mixed") : tl("meta.type.empty");
}
