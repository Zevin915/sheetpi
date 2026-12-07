import type { Dispatch, SetStateAction } from "react";
import { AGG_LABEL, type Agg } from "../summary";
import { useT } from "../i18n";

export type SummaryModalCtx = {
  fieldMenu: { anchor: HTMLElement; index: number; } | null;
  moveField: (kind: "row" | "col" | "value", index: number, dir: 1 | -1) => void;
  onBuildSummary: () => void;
  setFieldMenu: Dispatch<SetStateAction<{ anchor: HTMLElement; index: number; } | null>>;
  setShowSummary: Dispatch<SetStateAction<boolean>>;
  setSumCfg: Dispatch<SetStateAction<{ rowFields: number[]; colFields: number[]; values: { field: number; agg: Agg; }[]; unit: "wan" | "yi" | "yuan"; decimals: number; split: boolean; }>>;
  sumCfg: { rowFields: number[]; colFields: number[]; values: { field: number; agg: Agg; }[]; unit: "wan" | "yi" | "yuan"; decimals: number; split: boolean; };
  summaryColEstimate: number;
  summaryFieldsState: string[];
  summaryFieldTypes: boolean[];
  summaryHeaderLooksData: boolean;
  typeOverrides: Record<number, boolean>;
};

export function SummaryModal({ ctx }: { ctx: SummaryModalCtx }) {
  const { t, tf } = useT();
  const { fieldMenu, moveField, onBuildSummary, setFieldMenu, setShowSummary, setSumCfg, sumCfg, summaryColEstimate, summaryFieldsState, summaryFieldTypes, summaryHeaderLooksData, typeOverrides } = ctx;
  return (
        <div className="modal-mask" onClick={() => setShowSummary(false)}>
          <div className="modal summary-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">{t("summaryModal.title")}</div>
            <div className="modal-hint">{t("summaryModal.hint")}</div>
            {summaryHeaderLooksData && (
              <div className="summary-count-warning">
                <strong>{t("summaryModal.headerWarnBold")}</strong>{t("summaryModal.headerWarnRest")}
              </div>
            )}
            {summaryColEstimate > 20 && (
              <div className={"summary-count-warning" + (summaryColEstimate > 50 ? " danger" : "")}>
                <strong>{tf("summaryModal.colEstimate", { n: summaryColEstimate > 50 ? t("sumModal.over50") : summaryColEstimate })}</strong>{t("summaryModal.colEstimateWarn")}
                {summaryColEstimate > 50 ? t("sumModal.over50Abort") : t("sumModal.confirmContinue")}
              </div>
            )}
            <div className="pivot-preview">
              <div className="pv-corner">{t("summaryModal.pivotLayout")}</div>
              <div className="pv-cell pv-col">
                <span className="pv-label">{t("summaryModal.col")}</span>
                <div className="assign-tags">
                  {sumCfg.colFields.length === 0 && <span className="assign-empty">{t("summaryModal.none")}</span>}
                  {sumCfg.colFields.map((i, idx) => (
                    <span key={i} className="assign-tag">
                      {summaryFieldsState[i] || tf("sumModal.colN", { n: i + 1 })}
                      <button className="tag-move" title={t("sumModal.moveUp")} onClick={() => moveField("col", idx, -1)}>↑</button>
                      <button className="tag-move" title={t("sumModal.moveDown")} onClick={() => moveField("col", idx, 1)}>↓</button>
                      <button className="tag-x" title={t("sumModal.remove")}
                        onClick={() => setSumCfg((p) => ({ ...p, colFields: p.colFields.filter((x) => x !== i) }))}>×</button>
                    </span>
                  ))}
                </div>
              </div>
              <div className="pv-cell pv-row">
                <span className="pv-label">{t("summaryModal.row")}</span>
                <div className="assign-tags">
                  {sumCfg.rowFields.length === 0 && <span className="assign-empty">{t("summaryModal.none")}</span>}
                  {sumCfg.rowFields.map((i, idx) => (
                    <span key={i} className="assign-tag">
                      {summaryFieldsState[i] || tf("sumModal.colN", { n: i + 1 })}
                      <button className="tag-move" title={t("sumModal.moveUp")} onClick={() => moveField("row", idx, -1)}>↑</button>
                      <button className="tag-move" title={t("sumModal.moveDown")} onClick={() => moveField("row", idx, 1)}>↓</button>
                      <button className="tag-x" title={t("sumModal.remove")}
                        onClick={() => setSumCfg((p) => ({ ...p, rowFields: p.rowFields.filter((x) => x !== i) }))}>×</button>
                    </span>
                  ))}
                </div>
              </div>
              <div className="pv-cell pv-value">
                <span className="pv-label">{t("summaryModal.value")}</span>
                <div className="assign-tags">
                  {sumCfg.values.length === 0 && <span className="assign-empty">{t("summaryModal.none")}</span>}
                  {sumCfg.values.map((v, idx) => (
                    <span key={v.field} className="assign-tag value-tag">
                      {summaryFieldsState[v.field] || tf("sumModal.colN", { n: v.field + 1 })}
                      <span className="tag-agg">{AGG_LABEL[v.agg]}</span>
                      <button className="tag-move" title={t("sumModal.moveUp")} onClick={() => moveField("value", idx, -1)}>↑</button>
                      <button className="tag-move" title={t("sumModal.moveDown")} onClick={() => moveField("value", idx, 1)}>↓</button>
                      <button className="tag-x" title={t("sumModal.remove")}
                        onClick={() => setSumCfg((p) => ({ ...p, values: p.values.filter((x) => x.field !== v.field) }))}>×</button>
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="field-cloud">
              <div className="field-cloud-title">{t("summaryModal.fieldsTitle")}</div>
              <div className="field-cloud-chips"
                onPointerMove={(e) => {
                  const el = (e.target as HTMLElement)?.closest?.(".field-chip-btn") as HTMLElement | null;
                  const idx = Number(el?.dataset.fieldIndex);
                  if (!el || !Number.isInteger(idx)) return;
                  if (fieldMenu?.index !== idx) setFieldMenu({ anchor: el, index: idx });
                }}>
                {summaryFieldsState.map((h, i) => {
                  const isNum = typeOverrides[i] ?? !!summaryFieldTypes[i];
                  const v = sumCfg.values.find((x) => x.field === i);
                  const badges = [
                    sumCfg.rowFields.includes(i) ? t("sumModal.rows") : "",
                    sumCfg.colFields.includes(i) ? t("sumModal.cols") : "",
                    v ? tf("sumModal.valueWith", { agg: AGG_LABEL[v.agg] }) : "",
                  ].filter(Boolean);
                  return (
                    <button key={i} data-field-index={i}
                      className={"field-chip-btn" + (isNum ? " num" : " txt") + (badges.length ? " used" : "")}
                      title={h || tf("sumModal.colN", { n: i + 1 })}
                      onMouseEnter={(e) => setFieldMenu({ anchor: e.currentTarget, index: i })}
                      onClick={(e) => setFieldMenu({ anchor: e.currentTarget, index: i })}>
                      {h || tf("sumModal.colN", { n: i + 1 })}
                      {badges.length > 0 && <span className="chip-badges">{badges.join("·")}</span>}
                    </button>
                  );
                })}
              </div>
              <div className="field-cloud-hint">
                <span className="type-dot txt" /> {t("summaryModal.typeHintText")}　<span className="type-dot num" /> {t("summaryModal.typeHintNum")}
              </div>
            </div>
            <div className="modal-row">
              <label>{t("summaryModal.amountUnit")}</label>
              <select className="unit-select" value={sumCfg.unit} onChange={(e) => setSumCfg((p) => ({ ...p, unit: e.target.value as "yuan" | "wan" | "yi" }))}>
                <option value="yuan">{t("summaryModal.unitYuan")}</option>
                <option value="wan">{t("summaryModal.unitWan")}</option>
                <option value="yi">{t("summaryModal.unitYi")}</option>
              </select>
              <span className="inline-label">{t("summaryModal.decimals")}</span>
              <select className="decimal-select" value={sumCfg.decimals} onChange={(e) => setSumCfg((p) => ({ ...p, decimals: Number(e.target.value) }))}>
                {[0, 1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
            {sumCfg.values.length > 1 && (
              <div className="modal-row split-row">
                <label>{t("summaryModal.multiValue")}</label>
                <label className="pref-check split-check">
                  <input type="checkbox" checked={sumCfg.split}
                    onChange={(e) => setSumCfg((p) => ({ ...p, split: e.target.checked }))} />
                  <span>{t("summaryModal.split")}</span>
                </label>
              </div>
            )}
            <div className="modal-actions">
              <button onClick={() => setShowSummary(false)}>{t("common.cancel")}</button>
              <button className="primary" onClick={onBuildSummary}>{t("summaryModal.create")}</button>
            </div>
          </div>
        </div>
  );
}
