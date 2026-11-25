import type { Dispatch, SetStateAction } from "react";
import { AGG_LABEL, type Agg } from "../summary";
import { Popover } from "../ui/Popover";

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
  const { fieldMenu, setFieldMenu, setSumCfg, setTypeOverrides, sumCfg, summaryFieldsState, summaryFieldTypes, typeOverrides } = ctx;
  return (
        <Popover anchor={fieldMenu.anchor} onClose={() => setFieldMenu(null)} width={230} anchorLeaveClose={false} closeOutside>
          <div className="field-menu-head">{summaryFieldsState?.[fieldMenu.index] || "字段"}</div>

          <div className="field-menu-section">
            <div className="field-menu-label">角色</div>
            <div className="field-menu-grid">
              <button className={"field-menu-btn" + (sumCfg.rowFields.includes(fieldMenu.index) ? " on" : "")}
                onClick={() => {
                  const i = fieldMenu.index;
                  setSumCfg((p) => ({ ...p, rowFields: p.rowFields.includes(i) ? p.rowFields.filter((x) => x !== i) : [...p.rowFields, i].sort((a, b) => a - b) }));
                  setFieldMenu(null);
                }}>行字段</button>
              <button className={"field-menu-btn" + (sumCfg.colFields.includes(fieldMenu.index) ? " on" : "")}
                onClick={() => {
                  const i = fieldMenu.index;
                  setSumCfg((p) => ({ ...p, colFields: p.colFields.includes(i) ? p.colFields.filter((x) => x !== i) : [...p.colFields, i].sort((a, b) => a - b) }));
                  setFieldMenu(null);
                }}>列字段</button>
            </div>
          </div>

          <div className="field-menu-section">
            <div className="field-menu-label">作为值</div>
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
            <div className="field-menu-label">字段类型</div>
            <div className="field-menu-grid cols2">
              <button className={"field-menu-btn" + ((typeOverrides[fieldMenu.index] ?? summaryFieldTypes[fieldMenu.index]) === true ? " on" : "")}
                onClick={() => {
                  setTypeOverrides((o) => ({ ...o, [fieldMenu.index]: true }));
                  setFieldMenu(null);
                }}>视为数值</button>
              <button className={"field-menu-btn" + ((typeOverrides[fieldMenu.index] ?? summaryFieldTypes[fieldMenu.index]) === false ? " on" : "")}
                onClick={() => {
                  setTypeOverrides((o) => ({ ...o, [fieldMenu.index]: false }));
                  setFieldMenu(null);
                }}>视为文本</button>
              <button className={"field-menu-btn" + (typeOverrides[fieldMenu.index] === undefined ? " on" : "")}
                onClick={() => {
                  setTypeOverrides((o) => { const n = { ...o }; delete n[fieldMenu.index]; return n; });
                  setFieldMenu(null);
                }}>恢复自动识别</button>
              <button className="field-menu-btn danger"
                onClick={() => {
                  const i = fieldMenu.index;
                  setSumCfg((p) => ({ ...p, rowFields: p.rowFields.filter((x) => x !== i), colFields: p.colFields.filter((x) => x !== i), values: p.values.filter((x) => x.field !== i) }));
                  setFieldMenu(null);
                }}>清除该字段</button>
            </div>
          </div>
        </Popover>
  );
}
