import { useEffect, useRef, useState } from "react";
import { getMeta, describeSheet, type WorkbookMeta } from "./meta";
import { useT, t as tl } from "./i18n";

interface Props {
  onSelectSheet: (sheetId: string) => void;
  onClose: () => void;
}

/** 元数据面板：结构 / 字段 / AI 视角（AI能力设计.md §6.7） */
export function MetaPanel({ onSelectSheet, onClose }: Props) {
  const { t } = useT();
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
          <div className="meta-title">工作簿结构</div>
          <div className="meta-sub">{meta?.name || t("meta.notOpen")} · v{meta?.version ?? 0} · 自动更新</div>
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
        {!meta?.sheets?.length && <div className="meta-empty">没有打开的工作簿</div>}
      </div>

      {sheet && (
        <>
          <div className="meta-summary">
            <div><span>区域</span><b>{sheet.primary?.range ?? "—"}</b></div>
            <div><span>表头行</span><b>{sheet.primary?.headerRow != null ? `${sheet.primary.headerRow + 1}（${Math.round((sheet.primary.confidence ?? 0) * 100)}%）` : t("meta.unrecognized")}</b></div>
            <div><span>类型</span><b>{kindLabel(sheet.primary?.kind)}</b></div>
            <div><span>字段</span><b>{sheet.primary?.columns.length ?? 0}</b></div>
            {sheet.primary?.source && <div className="meta-source">来源：{sheet.primary.source.type}{sheet.primary.source.from ? ` · ${sheet.primary.source.from}` : ""}</div>}
          </div>

          <div className="meta-tabs">
            <button className={"meta-tab" + (tab === "fields" ? " on" : "")} onClick={() => setTab("fields")}>字段</button>
            <button className={"meta-tab" + (tab === "ai" ? " on" : "")} onClick={() => setTab("ai")}>AI 看到的结构</button>
            <button className="meta-goto" onClick={() => onSelectSheet(sheet.id)}>在表格中定位</button>
          </div>

          {tab === "fields" ? (
            <div className="meta-fields">
              <div className="meta-row head">
                <span>列</span><span>字段名</span><span>类型</span><span>非空</span><span>样本</span>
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
              {!sheet.primary?.columns.length && <div className="meta-empty">没有可识别的数据区域</div>}
            </div>
          ) : (
            <pre className="meta-ai">{JSON.stringify(desc, null, 2)}</pre>
          )}

          <div className="meta-foot">
            这里只读；修改表头行、命名区域在后续版本开放。元数据不会写进 xlsx。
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
  useT();
  return type === "number" ? tl("meta.type.number") : type === "date" ? tl("meta.type.date") : type === "text" ? tl("meta.type.text") : type === "bool" ? tl("meta.type.bool") : type === "mixed" ? tl("meta.type.mixed") : tl("meta.type.empty");
}
