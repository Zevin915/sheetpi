// 透视表字段面板（透视 v2 PV2-3，蓝本 §5.1-B / §5.2）：会话创建的透视表的改档 UI。
// 非模态浮层（画布保持可交互，没有遮罩；点面板外面 = 丢弃草稿关闭，Esc 同效——
// Esc 走 App 的模态统一 Esc 链）。草稿 + 「应用」（蓝本 R8/R9）：
//  - 草稿期只更新面板内的 cfg；预览 200ms 尾缘去抖后重算（蓝本 §3.1「仅预览」）——
//    用 effect 清理函数丢弃过期定时器，等价于「代际戳丢弃过期结果」；
//  - 「应用」：applyCfgToSpec(base, 草稿cfg, fields)（cfg→spec 不走 buildPivotSpec，R9）
//    → applyPivotRespec（校验 → 重算重绘静态区 → 一个撤销批次 → 更新会话 def）；
//  - 「取消」/点外面/Esc：丢弃草稿，画布不动。
// 字段回填用 cfgFromSpec（以源表头字段名为准；打开前 App 已校验字段都能解析）。
import { useEffect, useMemo, useRef, useState } from "react";
import { useT, getLang } from "../i18n";
import type { PivotGrid, PivotSpec } from "../pivot/model";
import { applyCfgToSpec, cfgFromSpec, type PivotCfg } from "../features/pivotWizard";
import { applyPivotRespec, type ImportedOriginInfo } from "../pivot/pivotStore";
import { PivotFieldMenu, PivotZoneEditor, usePivotDraftState } from "./PivotZoneEditor";

/** 面板打开时由 App 准备好的数据（全部是打开那一刻的快照拷贝） */
export interface PivotFieldPanelData {
  /** 透视表名（spec.name） */
  name: string;
  /** 原表 spec（applyCfgToSpec 的 base：source/host/布局/总计小计/值标题都沿用） */
  baseSpec: PivotSpec;
  /** 源网格首行字段名（打开时从当前源表读） */
  fields: string[];
  fieldTypes: boolean[];
  /** 源网格（预览用；应用时 applyPivotRespec 会重读最新源） */
  grid: PivotGrid;
  /** PV2-8c：类型化源网格（日期列保留 ISO 日期；草稿带日期分组时预览与走通道都换它） */
  typedGrid?: PivotGrid;
  /** PV2-8c：日期列标记（typedGrid 的 dateCols；字段菜单的「日期分组」档位入口按它放行） */
  dateFields?: boolean[];
  /** 源区域展示串（"订单明细!A1:D121"） */
  sourceLine: string;
  unitId: string;
  /** PV2-4：导入表第一次改档的登记信息（会话表没有这一项） */
  importedOrigin?: ImportedOriginInfo;
}

export interface PivotFieldPanelProps {
  data: PivotFieldPanelData;
  onClose: () => void;
  /** 应用成功后由面板回调：App 标 dirty + 状态栏 */
  onDirty: () => void;
  showToast: (msg: string) => void;
}

export function PivotFieldPanel({ data, onClose, onDirty, showToast }: PivotFieldPanelProps) {
  const { t, tf } = useT();
  const lang = getLang();
  const [cfg, setCfg] = useState<PivotCfg>(() => cfgFromSpec(data.baseSpec, data.fields));
  const [fieldMenu, setFieldMenu] = useState<{ anchor: HTMLElement; index: number } | null>(null);
  const [applying, setApplying] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // 预览的草稿 cfg：200ms 尾缘去抖（蓝本 §3.1「仅预览」）；清理函数保证过期结果不落地
  const [deferredCfg, setDeferredCfg] = useState<PivotCfg>(cfg);
  useEffect(() => {
    const timer = window.setTimeout(() => setDeferredCfg(cfg), 200);
    return () => window.clearTimeout(timer);
  }, [cfg]);

  const spec = useMemo(
    () => applyCfgToSpec(data.baseSpec, deferredCfg, data.fields, lang),
    [data.baseSpec, data.fields, deferredCfg, lang],
  );
  // PV2-8c：草稿带日期分组时预览走类型化网格（与应用通道一致，ISO 桶标签才对得上）
  const previewGrid = deferredCfg.grouping?.some((g) => g.kind === "date") && data.typedGrid ? data.typedGrid : data.grid;
  const st = usePivotDraftState(spec, previewGrid, deferredCfg);

  // 点面板外面关闭（丢弃草稿）；字段菜单 portal 在 body 上，不算「外面」；
  // 打开面板的那次点击在下一拍才挂监听，不会立刻把自己关掉
  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (rootRef.current?.contains(target)) return;
      if (target.closest(".popover")) return;
      onClose();
    };
    const timer = window.setTimeout(() => document.addEventListener("mousedown", onDocDown), 0);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onDocDown);
    };
  }, [onClose]);

  const onApply = async () => {
    if (applying) return;
    setApplying(true);
    try {
      // 用草稿的当前值（不是去抖后的）组装 spec；store 里会再过一次校验与重算
      const nextSpec = applyCfgToSpec(data.baseSpec, cfg, data.fields, lang);
      const r = await applyPivotRespec({ unitId: data.unitId, name: data.name, nextSpec, lang, ...(data.importedOrigin ? { importedOrigin: data.importedOrigin } : {}) });
      if (r.ok) {
        onDirty();
        showToast(tf("pivot.pv2.applied", { name: r.sheet ?? data.name, rows: r.rows ?? 0, cols: r.cols ?? 0 }));
        onClose();
      } else {
        showToast(r.reason ?? t("pivot.modal.errSpec"));
      }
    } catch (e: any) {
      showToast(e?.message ?? String(e));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div ref={rootRef} className="pivot-field-panel" data-pivot={data.name}>
      <div className="pivot-panel-head">
        <span className="pivot-panel-title">{t("pivot.pv2.panelTitle")}</span>
        <span className="pivot-panel-name">{data.name}</span>
        <button className="pivot-panel-close" title={t("common.close")} aria-label={t("common.close")}
          onClick={onClose}>×</button>
      </div>
      <div className="pivot-panel-hint">{t("pivot.pv2.panelHint")}</div>
      <div className="pivot-panel-source">{data.sourceLine}</div>

      <PivotZoneEditor
        fields={data.fields}
        fieldTypes={data.fieldTypes}
        cfg={cfg}
        onChange={setCfg}
        state={st}
        showPreview
        onFieldMenu={(anchor, index) => setFieldMenu({ anchor, index })}
      />

      {/* 字段菜单 portal 到 body：DOM 上在面板外，所以上面的点外关闭要放行 .popover；
          key=字段下标：换字段重挂菜单，分组表单的本地参数随字段重置（PV2-8 分组入口只在面板开放） */}
      {fieldMenu && (
        <PivotFieldMenu
          key={fieldMenu.index}
          anchor={fieldMenu.anchor}
          index={fieldMenu.index}
          fields={data.fields}
          grid={previewGrid}
          state={st}
          cfg={cfg}
          onChange={setCfg}
          allowGrouping
          dateFields={data.dateFields}
          onClose={() => setFieldMenu(null)}
        />
      )}

      <div className="pivot-panel-actions">
        <button onClick={onClose}>{t("common.cancel")}</button>
        <button className="primary" disabled={st.blocked || applying} onClick={() => void onApply()}>
          {t("pivot.pv2.apply")}
        </button>
      </div>
    </div>
  );
}
