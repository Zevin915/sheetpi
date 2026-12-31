// 透视表字段面板（透视 v2 PV2-3，蓝本 §5.1-B / §5.2）：会话创建的透视表的改档 UI。
// 非模态浮层（画布保持可交互，没有遮罩；点面板外面 = 丢弃草稿关闭，Esc 同效——
// Esc 走 App 的模态统一 Esc 链）。草稿 + 「应用」（蓝本 R8/R9）：
//  - 草稿期只更新面板内的 cfg；预览 200ms 尾缘去抖后重算（蓝本 §3.1「仅预览」）——
//    用 effect 清理函数丢弃过期定时器，等价于「代际戳丢弃过期结果」；
//  - 「应用」：applyCfgToSpec(base, 草稿cfg, fields)（cfg→spec 不走 buildPivotSpec，R9）
//    → applyPivotRespec（校验 → 重算重绘静态区 → 一个撤销批次 → 更新会话 def）；
//  - 「取消」/点外面/Esc：丢弃草稿，画布不动。
// 字段回填用 cfgFromSpec（以源表头字段名为准；打开前 App 已校验字段都能解析）。
// 计算字段管理（PV2-7，蓝本 §7.7）：新建/编辑/删除 + 公式即时校验（checkCalcFields，
// 与 validatePivotSpec 同一份口径；不支持范围在提示里明示）；计算字段芯片出现在字段云、
// 只能加入值区（点选，不做拖放——R10）。
import { useEffect, useMemo, useRef, useState } from "react";
import { useT, getLang, type Lang } from "../i18n";
import type { PivotDateOrder, PivotGrid, PivotSpec } from "../pivot/model";
import { checkCalcFields } from "../pivot/calcField";
import { applyCfgToSpec, cfgFromSpec, pivotCombinedFields, type PivotCfg } from "../features/pivotWizard";
import { applyPivotRespec, withPivotWriteLock, type ImportedOriginInfo } from "../pivot/pivotStore";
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
  /** 补修⑤（终验 §16.3 Z8）：读源按列格式回报的月/日读序——预览与应用 / 静态区同口径 */
  dateOrders?: Record<number, PivotDateOrder>;
  /** 源区域展示串（"订单明细!A1:D121"） */
  sourceLine: string;
  unitId: string;
  /** PV2-4：导入表第一次改档的登记信息（会话表没有这一项） */
  importedOrigin?: ImportedOriginInfo;
}

interface CalcEditorState {
  mode: "add" | "edit";
  index: number;
  name: string;
  formula: string;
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
  const lang: Lang = getLang();
  const [cfg, setCfg] = useState<PivotCfg>(() => cfgFromSpec(data.baseSpec, data.fields, data.baseSpec.calcFields ?? []));
  const [fieldMenu, setFieldMenu] = useState<{ anchor: HTMLElement; index: number } | null>(null);
  const [calcEditor, setCalcEditor] = useState<CalcEditorState | null>(null);
  const [applying, setApplying] = useState(false);
  /** 主人反馈（2026-12-18）：自动应用勾选——勾上后草稿变更 0.8s 去抖自动重排 */
  const [autoApply, setAutoApply] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const draftCalc = cfg.calcFields ?? [];
  // 组合字段表：源字段 + 计算字段（值条目下标在它上面；芯片与菜单共用）
  const allFields = useMemo(() => pivotCombinedFields(data.fields, draftCalc), [data.fields, draftCalc]);
  const allFieldTypes = useMemo(() => [...data.fieldTypes, ...draftCalc.map(() => true)], [data.fieldTypes, draftCalc]);

  // 预览的草稿 cfg：200ms 尾缘去抖（蓝本 §3.1「仅预览」）；清理函数保证过期结果不落地
  const [deferredCfg, setDeferredCfg] = useState<PivotCfg>(cfg);
  useEffect(() => {
    const timer = window.setTimeout(() => setDeferredCfg(cfg), 200);
    return () => window.clearTimeout(timer);
  }, [cfg]);

  const spec = useMemo(
    // applyCfgToSpec 内部自己拼组合字段表（源 + cfg.calcFields）；这里传源表头即可
    () => applyCfgToSpec(data.baseSpec, deferredCfg, data.fields, lang),
    [data.baseSpec, data.fields, deferredCfg, lang],
  );
  // PV2-8c：草稿带日期分组时预览走类型化网格（与应用通道一致，ISO 桶标签才对得上）；
  // 补修⑤（Z8）：预览带读源列口径，d/m 列 + ISO 选中项不再读到缺省 m/d 的镜像行上
  const previewGrid = deferredCfg.grouping?.some((g) => g.kind === "date") && data.typedGrid ? data.typedGrid : data.grid;
  const st = usePivotDraftState(spec, previewGrid, deferredCfg, data.dateOrders);

  // 计算字段编辑器的即时校验：候补清单过 checkCalcFields（与 validatePivotSpec 同一份口径）
  const calcError = useMemo(() => {
    if (!calcEditor) return "";
    const list = [...draftCalc];
    const entry = { name: calcEditor.name.trim(), formula: calcEditor.formula };
    if (calcEditor.mode === "edit") list[calcEditor.index] = entry;
    else list.push(entry);
    return checkCalcFields(list, data.fields, lang) ?? "";
  }, [calcEditor, draftCalc, data.fields, lang]);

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

  const saveCalcField = () => {
    if (!calcEditor || calcError) return;
    const name = calcEditor.name.trim();
    // XML 的 cacheField@formula 不带前导 =（Excel 口径）；编辑器接受 = 开头的输入
    const formula = calcEditor.formula.trim().replace(/^=/, "").trim();
    setCfg((p) => {
      const list = [...(p.calcFields ?? [])];
      const entry = { name, formula };
      if (calcEditor.mode === "edit") list[calcEditor.index] = entry;
      else list.push(entry);
      return { ...p, calcFields: list };
    });
    setCalcEditor(null);
  };

  /** 删除计算字段：连带删除它的值条目，并整体平移后续计算字段的下标 */
  const removeCalcField = (idx: number) => {
    setCfg((p) => {
      const list = p.calcFields ?? [];
      if (!list[idx]) return p;
      const removedIdx = data.fields.length + idx;
      const shift = (fi: number): number => (fi === removedIdx ? -1 : fi > removedIdx ? fi - 1 : fi);
      return {
        ...p,
        calcFields: list.filter((_, i) => i !== idx),
        values: p.values
          .map((v) => ({ ...v, field: shift(v.field) }))
          .filter((v) => v.field >= 0),
      };
    });
    // 编辑器开着时删除任何一条都会让下标漂移，直接收起编辑器（草稿里删掉的行不再展示）
    if (calcEditor) setCalcEditor(null);
  };

  // 应用（不退出）：重排静态区 + 更新会话记录；成功返回 true
  const doApply = async (): Promise<boolean> => {
    try {
      // 用草稿的当前值（不是去抖后的）组装 spec；store 里会再过一次校验与重算
      const nextSpec = applyCfgToSpec(data.baseSpec, cfg, data.fields, lang);
      // 与②动态刷新/④画布操作共用写互斥：应用期间来的自动刷新排队，不交叠写静态区
      const r = await withPivotWriteLock(() => applyPivotRespec({ unitId: data.unitId, name: data.name, nextSpec, lang, ...(data.importedOrigin ? { importedOrigin: data.importedOrigin } : {}) }));
      if (r.ok) {
        onDirty();
        lastAppliedSigRef.current = JSON.stringify(cfg);
        showToast(tf("pivot.pv2.applied", { name: r.sheet ?? data.name, rows: r.rows ?? 0, cols: r.cols ?? 0 }));
        return true;
      }
      showToast(r.reason ?? t("pivot.modal.errSpec"));
      return false;
    } catch (e: any) {
      showToast(e?.message ?? String(e));
      return false;
    }
  };
  const onApply = async () => {
    if (applying) return;
    setApplying(true);
    try {
      await doApply();  // 点「应用」：应用但不退出（主人反馈 2026-12-18）
    } finally {
      setApplying(false);
    }
  };
  // 点「确定」：应用并退出
  const onConfirm = async () => {
    if (applying) return;
    setApplying(true);
    try {
      const ok = await doApply();
      if (ok) onClose();
    } finally {
      setApplying(false);
    }
  };
  // 点「取消」：什么都不干直接退出（草稿丢弃，画布不动）
  const onCancelDiscard = () => onClose();
  // 「自动应用」勾选：cfg 变更 → 0.8s 去抖自动应用（与草稿预览去抖独立；内容未变则跳过）
  const lastAppliedSigRef = useRef<string>("");
  useEffect(() => {
    if (!autoApply) return;
    const t = window.setTimeout(() => {
      const sig = JSON.stringify(cfg);
      if (sig === lastAppliedSigRef.current) return;
      if (cfg.values.length === 0 || cfg.values.length > 10) return;
      void (async () => {
        if (applying) return;
        setApplying(true);
        try {
          await doApply();
        } finally {
          setApplying(false);
        }
      })();
    }, 800);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg, autoApply]);

  // 主人反馈（2026-12-20）：点修改/新增后编辑器在面板底部，视口没滚下去看起来像没反应——
  // 编辑器一打开就把面板滚动区滚到底，让编辑器进入视野
  useEffect(() => {
    if (!calcEditor) return;
    // 等 React 提交编辑器 DOM 后再滚：scrollIntoView 让浏览器自己找真正的滚动祖先（split 布局里可能是内层列）
    const t = window.setTimeout(() => {
      const ed = rootRef.current?.querySelector(".pivot-calc-editor");
      ed?.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior });
      const body = rootRef.current?.querySelector(".pivot-panel-body");
      if (body) body.scrollTop = body.scrollHeight;
    }, 80);
    return () => window.clearTimeout(t);
  }, [calcEditor]);

  const calcBlock = (
    <div className="pivot-calc-block">
      <div className="pivot-calc-title">{t("pivot.pv2.calcTitle")}</div>
      {/* 主人反馈（2026-12-18）：计算字段与「+ 计算字段」并排流式排列——加一个，+ 按钮往后挪一位 */}
      <div className="pivot-calc-flow">
        {draftCalc.map((c, i) => (
          <span className="pivot-calc-tag" key={`${c.name}:${i}`} data-calc-row={c.name}
            title={`${c.name} = ${c.formula}`}>
            <span className="pivot-calc-tag-name">{c.name}</span>
            <span className="pivot-calc-tag-formula" title={c.formula}>{c.formula}</span>
            <button className="pivot-calc-tag-btn" title="编辑"
              onClick={() => setCalcEditor({ mode: "edit", index: i, name: c.name, formula: c.formula })}>✎</button>
            <button className="pivot-calc-tag-btn danger" title="删除"
              onClick={() => removeCalcField(i)}>×</button>
          </span>
        ))}
        {!calcEditor && (
          <button className="pivot-calc-add" onClick={() => setCalcEditor({ mode: "add", index: -1, name: "", formula: "" })}>
            {t("pivot.pv2.calcAdd")}
          </button>
        )}
      </div>
      {draftCalc.length === 0 && !calcEditor && <div className="pivot-calc-empty">{t("pivot.pv2.calcEmpty")}</div>}
      {calcEditor && (
        <div className="pivot-calc-editor">
          <div className="pivot-calc-editor-row">
            <label>{t("pivot.pv2.calcName")}</label>
            <input className="pivot-calc-input" data-calc-input="name" value={calcEditor.name}
              placeholder={t("pivot.pv2.calcNamePlaceholder")}
              onChange={(e) => setCalcEditor({ ...calcEditor, name: e.target.value })} />
          </div>
          <div className="pivot-calc-editor-row">
            <label>{t("pivot.pv2.calcFormula")}</label>
            <input className="pivot-calc-input" data-calc-input="formula" value={calcEditor.formula}
              placeholder={t("pivot.pv2.calcFormulaPlaceholder")}
              onChange={(e) => setCalcEditor({ ...calcEditor, formula: e.target.value })} />
          </div>
          {calcError && <div className="pivot-calc-error">{calcError}</div>}
          <div className="pivot-calc-hint">{t("pivot.pv2.calcHint")}</div>
          <div className="pivot-calc-editor-actions">
            <button onClick={() => setCalcEditor(null)}>{t("common.cancel")}</button>
            <button className="primary" disabled={!!calcError} onClick={saveCalcField}>{t("pivot.pv2.calcSave")}</button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div ref={rootRef} className="pivot-field-panel" data-pivot={data.name}>
      <div className="pivot-panel-head">
        <span className="pivot-panel-title">{t("pivot.pv2.panelTitle")}</span>
        <span className="pivot-panel-name">{data.name}</span>
        <button className="pivot-panel-close" title={t("common.close")} aria-label={t("common.close")}
          onClick={onClose}>×</button>
      </div>
      {/* 主人反馈（2026-12-18）：三行提示并一行 */}
      <div className="pivot-panel-hint">{data.sourceLine} · {t("pivot.pv2.panelHintShort")}</div>

      <div className="pivot-panel-body">
        <PivotZoneEditor
          fields={allFields}
          fieldTypes={allFieldTypes}
          cfg={cfg}
          onChange={setCfg}
          state={st}
          grid={data.grid}
          showPreview
          split
          extraLeft={calcBlock}
          onFieldMenu={(anchor, index) => setFieldMenu({ anchor, index })}
          calcFields={draftCalc}
        />
      </div>

      {/* 字段菜单 portal 到 body：DOM 上在面板外，所以上面的点外关闭要放行 .popover；
          key=字段下标：换字段重挂菜单，分组表单的本地参数随字段重置（PV2-8 分组入口只在面板开放） */}
      {fieldMenu && (
        <PivotFieldMenu
          key={fieldMenu.index}
          anchor={fieldMenu.anchor}
          index={fieldMenu.index}
          fields={allFields}
          grid={previewGrid}
          state={st}
          cfg={cfg}
          onChange={setCfg}
          allowGrouping
          dateFields={data.dateFields}
          onClose={() => setFieldMenu(null)}
          calcCount={draftCalc.length}
        />
      )}

      <div className="pivot-panel-actions">
        <label className="pivot-auto-apply" title="勾选后：调整停约 1 秒自动重排静态区">
          <input type="checkbox" checked={autoApply} onChange={(e) => setAutoApply(e.target.checked)} />
          自动应用
        </label>
        <span className="pivot-panel-actions-btns">
          <button className="pp-btn" onClick={onCancelDiscard}>取消</button>
          <button className="pp-btn pp-btn-primary" disabled={st.blocked || applying} onClick={() => void onConfirm()}>
            确定
          </button>
          <button className="pp-btn" disabled={st.blocked || applying} onClick={() => void onApply()}>
            应用
          </button>
        </span>
      </div>
    </div>
  );
}
