// 数据透视表创建弹窗（B-b / PB-4，规划 §5.2.4；透视 v2 PV2-3 起四区交互复用 PivotZoneEditor）。
// 照 SummaryModal 的模式：字段云 + 字段菜单 + 四个投放区（筛选/列/行/值），
// 值字段芯片带聚合下拉；确认前给前 8 行 × 6 列的实时预览——引擎是纯函数，
// 直接调 renderPivotFromGrid，与写进工作表的 render 同源（表头、缩进、留空一致）。
// 校验：值字段不是数值列时只允许计数（与引擎 pivotValueFieldCapabilities 一致，UI 侧拦）。
// 本文件只留弹窗外壳（标题 / 源区域行 / 取消 / 创建按钮），四区、字段云、菜单、预览、
// 能力警示条都在 PivotZoneEditor / PivotFieldMenu（与字段面板共用，DOM 结构与类名不变）。
import { useMemo, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { useT, getLang } from "../i18n";
import type { PivotGrid } from "../pivot/model";
import { buildPivotSpec, type PivotCfg, type PivotSourceState } from "../features/pivotWizard";
import { PivotFieldMenu, PivotZoneEditor, usePivotDraftState } from "./PivotZoneEditor";

export interface PivotModalCtx {
  pivotCfg: PivotCfg;
  pivotFieldTypes: boolean[];
  pivotFieldsState: string[];
  pivotSource: PivotSourceState | null;
  setPivotCfg: Dispatch<SetStateAction<PivotCfg>>;
  setShowPivot: (v: boolean) => void;
  onBuildPivot: () => void;
}

export function PivotModal({ ctx }: { ctx: PivotModalCtx }) {
  const { t } = useT();
  const { pivotCfg, pivotFieldTypes, pivotFieldsState, pivotSource, setPivotCfg, setShowPivot, onBuildPivot } = ctx;
  const lang = getLang();
  // 字段菜单状态归弹窗自己（菜单浮层是 mask 的兄弟节点，见 PivotFieldMenu 的摆放说明）
  const [fieldMenu, setFieldMenu] = useState<{ anchor: HTMLElement; index: number } | null>(null);

  const spec = useMemo(
    () => pivotSource && pivotFieldsState.length ? buildPivotSpec(pivotCfg, pivotFieldsState, pivotSource, "preview", lang) : null,
    [pivotCfg, pivotFieldsState, pivotSource, lang],
  );
  const grid: PivotGrid | null = pivotSource?.grid ?? null;
  // 补修⑤（终验 §16.3 Z8）：创建弹窗预览也带读源列口径（与应用后写进表的静态区一致）
  const st = usePivotDraftState(spec, grid, pivotCfg, pivotSource?.dateOrders);

  const closeModal = () => { setFieldMenu(null); setShowPivot(false); };

  return (
    <>
    <div className="modal-mask" onClick={closeModal}>
      <div className="modal pivot-modal pivot-modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">{t("pivot.modal.title")}</div>
        <div className="modal-hint">{t("pivot.modal.hint")}</div>
        {pivotSource && (
          <div className="pivot-source-line">{pivotSource.sheet}!{pivotSource.ref}</div>
        )}

        <PivotZoneEditor
          fields={pivotFieldsState}
          fieldTypes={pivotFieldTypes}
          cfg={pivotCfg}
          onChange={setPivotCfg}
          state={st}
          grid={grid}
          showPreview
          split
          onFieldMenu={(anchor, index) => setFieldMenu({ anchor, index })}
        />

        <div className="modal-actions">
          <button onClick={closeModal}>{t("common.cancel")}</button>
          <button className="primary" disabled={st.blocked} onClick={onBuildPivot}>{t("pivot.modal.create")}</button>
        </div>
      </div>
    </div>

    {/* 字段菜单是 modal-mask 的兄弟节点（React 里 portal 事件沿 React 树冒泡，
        放在 mask 里面会把菜单点击冒泡成「关闭弹窗」——与 App 顶层 FieldMenu 同款摆放） */}
    {fieldMenu && (
      <PivotFieldMenu
        key={fieldMenu.index}
        anchor={fieldMenu.anchor}
        index={fieldMenu.index}
        fields={pivotFieldsState}
        grid={grid}
        state={st}
        cfg={pivotCfg}
        onChange={setPivotCfg}
        onClose={() => setFieldMenu(null)}
      />
    )}
    </>
  );
}
