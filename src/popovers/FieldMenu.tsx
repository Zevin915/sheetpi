import type { Dispatch, SetStateAction } from "react";
import { AGG_LABEL, type Agg } from "../summary";
import { Popover } from "../ui/Popover";
import { useT } from "../i18n";

export type FieldMenuCtx = {
  fieldMenu: { anchor: HTMLElement; index: number };
  setFieldMenu: Dispatch<SetStateAction<{ anchor: HTMLElement; index: number; } | null>>;
  setSumCfg: Dispatch<SetStateAction<{ rowFields: number[]; colFields: number[]; values: { field: number; agg: Agg; }[]; unit: "wan" | "yi" | "yuan"; decimals: number; split: boolean; }>>;
  setTypeOverrides: Dispatch<SetStateAction<Record<number, boolean>>>;
  sumCfg: { rowFields: number[]; colFields: number[]; values: { field: number; agg: Agg; }[]; unit: "wan" | "yi" | "yuan"; decimals: number; split: boolean; };
  summaryFieldsState: string[] | null;
  summaryFieldTypes: boolean[];
  typeOverrides: Record<number, boolean>;
};

export function FieldMenu({ ctx }: { ctx: FieldMenuCtx }) {
  const { t } = useT();
  const { fieldMenu, setFieldMenu, setSumCfg, setTypeOverrides, sumCfg, summaryFieldsState, summaryFieldTypes, typeOverrides } = ctx;
  return (
        <Popover anchor={fieldMenu.anchor} onClose={() => setFieldMenu(null)} width={230} anchorLeaveClose={false} closeOutside>
          <div className="field-menu-head">{summaryFieldsState?.[fieldMenu.index] || t("fieldMenu.fallback")}</div>

          <div className="field-menu-section">
            <div className="field-menu-label">{t("fieldMenu.role")}</div>
            <div className="field-menu-grid">
              <button className={"field-menu-btn" + (sumCfg.rowFields.includes(fieldMenu.index) ? " on" : "")}
                onClick={() => {
                  const i = fieldMenu.index;
                  setSumCfg((p) => ({ ...p, rowFields: p.rowFields.includes(i) ? p.rowFields.filter((x) => x !== i) : [...p.rowFields, i].sort((a, b) => a - b) }));
                  setFieldMenu(null);
                }}>{t("fieldMenu.rowField")}</button>
              <button className={"field-menu-btn" + (sumCfg.colFields.includes(fieldMenu.index) ? " on" : "")}
                onClick={() => {
                  const i = fieldMenu.index;
                  setSumCfg((p) => ({ ...p, colFields: p.colFields.includes(i) ? p.colFields.filter((x) => x !== i) : [...p.colFields, i].sort((a, b) => a - b) }));
                  setFieldMenu(null);
                }}>{t("fieldMenu.colField")}</button>
            </div>
          </div>

          <div className="field-menu-section">
            <div className="field-menu-label">{t("fieldMenu.asValue")}</div>
            <div className="field-menu-grid">
              {(Object.keys(AGG_LABEL) as Agg[]).map((a) => {
                const active = sumCfg.values.find((x) => x.field === fieldMenu.index)?.agg === a;
                return (
                  <button key={a} className={"field-menu-btn" + (active ? " on" : "")}
                    onClick={() => {
                      const i = fieldMenu.index;
                      setSumCfg((p) => ({ ...p, values: [...p.values.filter((x) => x.field !== i), { field: i, agg: a }] }));
                      setFieldMenu(null);
                    }}>{AGG_LABEL[a]}</button>
                );
              })}
            </div>
          </div>

          <div className="field-menu-section">
            <div className="field-menu-label">{t("fieldMenu.fieldType")}</div>
            <div className="field-menu-grid cols2">
              <button className={"field-menu-btn" + ((typeOverrides[fieldMenu.index] ?? summaryFieldTypes[fieldMenu.index]) === true ? " on" : "")}
                onClick={() => {
                  setTypeOverrides((o) => ({ ...o, [fieldMenu.index]: true }));
                  setFieldMenu(null);
                }}>{t("fieldMenu.asNumber")}</button>
              <button className={"field-menu-btn" + ((typeOverrides[fieldMenu.index] ?? summaryFieldTypes[fieldMenu.index]) === false ? " on" : "")}
                onClick={() => {
                  setTypeOverrides((o) => ({ ...o, [fieldMenu.index]: false }));
                  setFieldMenu(null);
                }}>{t("fieldMenu.asText")}</button>
              <button className={"field-menu-btn" + (typeOverrides[fieldMenu.index] === undefined ? " on" : "")}
                onClick={() => {
                  setTypeOverrides((o) => { const n = { ...o }; delete n[fieldMenu.index]; return n; });
                  setFieldMenu(null);
                }}>{t("fieldMenu.autoDetect")}</button>
              <button className="field-menu-btn danger"
                onClick={() => {
                  const i = fieldMenu.index;
                  setSumCfg((p) => ({ ...p, rowFields: p.rowFields.filter((x) => x !== i), colFields: p.colFields.filter((x) => x !== i), values: p.values.filter((x) => x.field !== i) }));
                  setFieldMenu(null);
                }}>{t("fieldMenu.clear")}</button>
            </div>
          </div>
        </Popover>
  );
}
