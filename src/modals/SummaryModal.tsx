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
            <div className="modal-title">生成汇总表</div>
            <div className="modal-hint">对当前选中的数据区（含表头行）按字段分组汇总，结果写入「汇总表」sheet，公式随数据联动。</div>
            {summaryHeaderLooksData && (
              <div className="summary-count-warning">
                <strong>第一行看起来不是表头</strong>（大多是数字/日期）。现在会把这一行数据当成字段名；如果选错了，请取消后从表头行开始重新选择。
              </div>
            )}
            {summaryColEstimate > 20 && (
              <div className={"summary-count-warning" + (summaryColEstimate > 50 ? " danger" : "")}>
                <strong>预计输出 {summaryColEstimate > 50 ? t("sumModal.over50") : summaryColEstimate} 列</strong>，列数较多，可能选错了列字段（例如把唯一编号、随机序列当成了分类字段）。
                {summaryColEstimate > 50 ? t("sumModal.over50Abort") : t("sumModal.confirmContinue")}
              </div>
            )}
            <div className="pivot-preview">
              <div className="pv-corner">透视布局</div>
              <div className="pv-cell pv-col">
                <span className="pv-label">列</span>
                <div className="assign-tags">
                  {sumCfg.colFields.length === 0 && <span className="assign-empty">未选择</span>}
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
                <span className="pv-label">行</span>
                <div className="assign-tags">
                  {sumCfg.rowFields.length === 0 && <span className="assign-empty">未选择</span>}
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
                <span className="pv-label">值</span>
                <div className="assign-tags">
                  {sumCfg.values.length === 0 && <span className="assign-empty">未选择</span>}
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
              <div className="field-cloud-title">字段（点击选择角色）</div>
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
                <span className="type-dot txt" /> 文本型（默认计数）　<span className="type-dot num" /> 数值型（默认求和）
              </div>
            </div>
            <div className="modal-row">
              <label>金额单位</label>
              <select className="unit-select" value={sumCfg.unit} onChange={(e) => setSumCfg((p) => ({ ...p, unit: e.target.value as "yuan" | "wan" | "yi" }))}>
                <option value="yuan">元</option>
                <option value="wan">万元</option>
                <option value="yi">亿元</option>
              </select>
              <span className="inline-label">小数位</span>
              <select className="decimal-select" value={sumCfg.decimals} onChange={(e) => setSumCfg((p) => ({ ...p, decimals: Number(e.target.value) }))}>
                {[0, 1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
            {sumCfg.values.length > 1 && (
              <div className="modal-row split-row">
                <label>多值</label>
                <label className="pref-check split-check">
                  <input type="checkbox" checked={sumCfg.split}
                    onChange={(e) => setSumCfg((p) => ({ ...p, split: e.target.checked }))} />
                  <span>拆分为多个汇总表（每个值字段一张）</span>
                </label>
              </div>
            )}
            <div className="modal-actions">
              <button onClick={() => setShowSummary(false)}>取消</button>
              <button className="primary" onClick={onBuildSummary}>生成</button>
            </div>
          </div>
        </div>
  );
}
