// 透视表字段面板（透视 v2 PV2-3 → ③ 改版 2026-12-18）：嵌入式右侧边栏 + 实时生效。
// 旧口径（草稿 + 应用两段式、面板内预览）已废：画布上的透视表就是实时预览——
//  - 嵌入式右侧边栏（与画布左右分栏，沿 agent-open / meta-open 的 margin-right 分栏模式），
//    左缘把手可拖宽窄（宽度记 localStorage）；窗口 < 1000px 回退「覆盖」模式（画布不被挤）；
//    可折叠成细条（细条点一下展开回来）。
//  - 面板内「预览」区整个删掉；「应用 / 取消」按钮删掉：cfg 变更 → 1s 尾缘防抖 →
//    applyPivotRespec 既有通道直接重算重绘（一个撤销批次；连续调整在防抖窗内合并成一步，
//    Ctrl+Z 一次回一拍）。上一条应用还在跑时来了新 cfg：记 pending，跑完立刻补一拍最新值，
//    不丢调整、不并行写。
//  - Esc / × 关闭面板（画布保持当前已应用的形态）；点画布不再关面板（没有草稿可丢）。
// 字段回填用 cfgFromSpec（以源表头字段名为准；打开前 App 已校验字段都能解析）。
// 计算字段管理（PV2-7）与字段菜单（角色/聚合/分组/清除）沿用 PV2 的交互。
import { useEffect, useMemo, useRef, useState } from "react";
import { useT, getLang, type Lang } from "../i18n";
import type { PivotDateOrder, PivotGrid, PivotSpec } from "../pivot/model";
import { checkCalcFields } from "../pivot/calcField";
import { applyCfgToSpec, cfgFromSpec, pivotCombinedFields, type PivotCfg } from "../features/pivotWizard";
import { applyPivotRespec, getPivotDefs, withPivotWriteLock, type ImportedOriginInfo } from "../pivot/pivotStore";
import { PivotFieldMenu, PivotZoneEditor, usePivotDraftState } from "./PivotZoneEditor";

/** 面板打开时由 App 准备好的数据（全部是打开那一刻的快照拷贝） */
export interface PivotFieldPanelData {
  /** 透视表名（spec.name） */
  name: string;
  /** 原表 spec（applyCfgToSpec 的 base：source/host/布局/总计小计/值标题都沿用；应用成功后换登记表最新 spec） */
  baseSpec: PivotSpec;
  /** 源网格首行字段名（打开时从当前源表读） */
  fields: string[];
  fieldTypes: boolean[];
  /** 源网格（能力警示/字段菜单用；不再做面板内预览） */
  grid: PivotGrid;
  /** PV2-8c：类型化源网格（日期列保留 ISO 日期；草稿带日期分组时引擎走它——面板预览已删，仅能力口径备用） */
  typedGrid?: PivotGrid;
  /** PV2-8c：日期列标记（typedGrid 的 dateCols；字段菜单的「日期分组」档位入口按它放行） */
  dateFields?: boolean[];
  /** 补修⑤（终验 §16.3 Z8）：读源按列格式回报的月/日读序 */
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

/** cfg 变更 → 实时应用的尾缘防抖（③ 口径「debounce 1 秒左右」） */
export const PIVOT_PANEL_APPLY_DEBOUNCE_MS = 1000;
/** 窗口窄于该值时面板回退「覆盖」模式（画布不被挤，临时浮在右侧） */
const PIVOT_DOCK_OVERLAY_BELOW = 1000;
const PIVOT_DOCK_WIDTH_KEY = "sheetpi.pivotDockW";
const PIVOT_DOCK_MIN_W = 300;
const PIVOT_DOCK_MAX_W = 720;

function readStoredDockWidth(): number {
  try {
    const n = Number(localStorage.getItem(PIVOT_DOCK_WIDTH_KEY));
    if (Number.isFinite(n) && n >= PIVOT_DOCK_MIN_W && n <= PIVOT_DOCK_MAX_W) return Math.round(n);
  } catch { /* localStorage 不可用就用默认 */ }
  return 400;
}

export function PivotFieldPanel({ data, onClose, onDirty }: PivotFieldPanelProps) {
  const { t } = useT();
  const lang: Lang = getLang();
  const [cfg, setCfg] = useState<PivotCfg>(() => cfgFromSpec(data.baseSpec, data.fields, data.baseSpec.calcFields ?? []));
  const [fieldMenu, setFieldMenu] = useState<{ anchor: HTMLElement; index: number } | null>(null);
  const [calcEditor, setCalcEditor] = useState<CalcEditorState | null>(null);
  const [applyError, setApplyError] = useState("");
  const [applying, setApplying] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // ---- dock 形态：宽 / 折叠 / 覆盖（窄窗）——面板自己管，CSS 变量 + body class，卸载时清理 ----
  const [collapsed, setCollapsed] = useState(false);
  const [overlay, setOverlay] = useState(() => window.innerWidth < PIVOT_DOCK_OVERLAY_BELOW);
  const [width, setWidth] = useState<number>(() => readStoredDockWidth());
  useEffect(() => {
    document.body.classList.toggle("pivot-dock-collapsed", collapsed);
    document.body.classList.toggle("pivot-dock-overlay", overlay);
    document.documentElement.style.setProperty("--pivot-dock-w", `${width}px`);
    return () => {
      document.body.classList.remove("pivot-dock-collapsed", "pivot-dock-overlay");
      document.documentElement.style.removeProperty("--pivot-dock-w");
    };
  }, [collapsed, overlay, width]);
  useEffect(() => {
    const onResize = () => setOverlay(window.innerWidth < PIVOT_DOCK_OVERLAY_BELOW);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // 左缘把手拖宽窄（pointer 拖拽，松手记 localStorage）
  const onDividerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    const move = (ev: PointerEvent) => {
      const w = Math.min(PIVOT_DOCK_MAX_W, Math.max(PIVOT_DOCK_MIN_W, window.innerWidth - ev.clientX));
      setWidth(w);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      try {
        const cur = Number(document.documentElement.style.getPropertyValue("--pivot-dock-w").replace("px", ""));
        if (Number.isFinite(cur)) localStorage.setItem(PIVOT_DOCK_WIDTH_KEY, String(Math.round(cur)));
      } catch { /* 存不了就算了 */ }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const draftCalc = cfg.calcFields ?? [];
  // 组合字段表：源字段 + 计算字段（值条目下标在它上面；芯片与菜单共用）
  const allFields = useMemo(() => pivotCombinedFields(data.fields, draftCalc), [data.fields, draftCalc]);
  const allFieldTypes = useMemo(() => [...data.fieldTypes, ...draftCalc.map(() => true)], [data.fieldTypes, draftCalc]);

  // 求值草稿：只服务能力警示条 / 字段菜单（面板内预览已删，画布就是预览）
  const spec = useMemo(
    () => applyCfgToSpec(data.baseSpec, cfg, data.fields, lang),
    [data.baseSpec, data.fields, cfg, lang],
  );
  const st = usePivotDraftState(spec, data.grid, cfg, data.dateOrders);

  // ---- 实时应用（③）：cfg 变更 → 1s 尾缘防抖 → applyPivotRespec 既有通道（同一重算管线） ----
  const baseSpecRef = useRef<PivotSpec>(data.baseSpec);
  // ④：画布排序/筛选改了登记表里的 spec 时，App 会把新的 baseSpec 推进来——跟进，别拿旧 base 回退
  useEffect(() => {
    baseSpecRef.current = data.baseSpec;
  }, [data.baseSpec]);
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;
  const applyingRef = useRef(false);
  const pendingRef = useRef(false);
  const firstCfgRef = useRef(true);
  const runApply = async () => {
    if (applyingRef.current) {
      pendingRef.current = true;
      return;
    }
    applyingRef.current = true;
    setApplying(true);
    try {
      let again = true;
      while (again) {
        again = false;
        const c = cfgRef.current;
        // 空值区 / 值超 3 个是纯草稿态（用户清空重建），不往引擎送——画布保持上一拍已应用形态
        if (c.values.length === 0 || c.values.length > 3) {
          setApplyError("");
          if (pendingRef.current) {
            pendingRef.current = false;
            again = true;
          }
          continue;
        }
        const nextSpec = applyCfgToSpec(baseSpecRef.current, c, data.fields, lang);
        // 与动态刷新（②）共用同一写互斥：应用期间来的自动刷新排队，不交叠写静态区
        const r = await withPivotWriteLock(() =>
          applyPivotRespec({ unitId: data.unitId, name: data.name, nextSpec, lang, ...(data.importedOrigin ? { importedOrigin: data.importedOrigin } : {}) }),
        );
        if (r.ok) {
          setApplyError("");
          onDirty();
          // base 换成登记表里的最新 spec（页字段清洗等归一结果），下一次应用不回退旧值
          const fresh = getPivotDefs(data.unitId).find((d) => d.spec?.name === data.name)?.spec;
          if (fresh) baseSpecRef.current = fresh;
        } else {
          setApplyError(r.reason ?? t("pivot.modal.errSpec"));
        }
        if (pendingRef.current) {
          pendingRef.current = false;
          again = true;
        }
      }
    } catch (e: any) {
      setApplyError(e?.message ?? String(e));
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  };
  useEffect(() => {
    // 挂载那拍跳过（cfg 是打开时的原 spec，再应用一遍只会白写一个撤销步骤）
    if (firstCfgRef.current) {
      firstCfgRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => void runApply(), PIVOT_PANEL_APPLY_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg]);

  // 计算字段编辑器的即时校验：候补清单过 checkCalcFields（与 validatePivotSpec 同一份口径）
  const calcError = useMemo(() => {
    if (!calcEditor) return "";
    const list = [...draftCalc];
    const entry = { name: calcEditor.name.trim(), formula: calcEditor.formula };
    if (calcEditor.mode === "edit") list[calcEditor.index] = entry;
    else list.push(entry);
    return checkCalcFields(list, data.fields, lang) ?? "";
  }, [calcEditor, draftCalc, data.fields, lang]);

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

  // 折叠态：细条（点一下展开回来；cfg 状态保留，展开后继续调）
  if (collapsed) {
    return (
      <div ref={rootRef} className="pivot-dock pivot-dock-strip" data-pivot={data.name}>
        <button className="pivot-dock-strip-btn" title={t("pivot.pv2.panelExpand")} aria-label={t("pivot.pv2.panelExpand")}
          onClick={() => setCollapsed(false)}>‹</button>
        <span className="pivot-dock-strip-title">{t("pivot.pv2.panelTitle")} · {data.name}</span>
        <button className="pivot-dock-strip-btn" title={t("common.close")} aria-label={t("common.close")} onClick={onClose}>×</button>
      </div>
    );
  }

  return (
    <div ref={rootRef} className={"pivot-dock pivot-field-panel" + (overlay ? " pivot-dock-float" : "")} data-pivot={data.name}>
      <div className="pivot-dock-divider" onPointerDown={onDividerDown} title={t("pivot.pv2.panelResize")} />
      <div className="pivot-panel-head">
        <span className="pivot-panel-title">{t("pivot.pv2.panelTitle")}</span>
        <span className="pivot-panel-name">{data.name}</span>
        <button className="pivot-panel-close" title={t("pivot.pv2.panelCollapse")} aria-label={t("pivot.pv2.panelCollapse")}
          onClick={() => setCollapsed(true)}>‹</button>
        <button className="pivot-panel-close" title={t("common.close")} aria-label={t("common.close")}
          onClick={onClose}>×</button>
      </div>
      <div className="pivot-panel-hint">{t("pivot.pv2.panelHintLive")}</div>
      <div className="pivot-panel-source">{data.sourceLine}</div>

      <PivotZoneEditor
        fields={allFields}
        fieldTypes={allFieldTypes}
        cfg={cfg}
        onChange={setCfg}
        state={st}
        grid={data.grid}
        showPreview={false}
        onFieldMenu={(anchor, index) => setFieldMenu({ anchor, index })}
        calcFields={draftCalc}
      />

      {/* 字段菜单 portal 到 body：DOM 上在面板外；key=字段下标：换字段重挂菜单，分组表单的本地参数随字段重置 */}
      {fieldMenu && (
        <PivotFieldMenu
          key={fieldMenu.index}
          anchor={fieldMenu.anchor}
          index={fieldMenu.index}
          fields={allFields}
          grid={data.grid}
          state={st}
          cfg={cfg}
          onChange={setCfg}
          allowGrouping
          dateFields={data.dateFields}
          onClose={() => setFieldMenu(null)}
          calcCount={draftCalc.length}
        />
      )}

      {/* 实时应用状态：应用中一闪；失败（值区校验不过、源表头对不上等）给原因——画布保持上一拍形态 */}
      {(applying || applyError || st.badCaps.length > 0 || st.specInvalid || st.noValue || st.tooManyValues) && (
        <div className="pivot-dock-status">
          {applying && <div className="pivot-dock-status-applying">{t("pivot.pv2.applying")}</div>}
          {applyError && <div className="pivot-dock-status-error">{applyError}</div>}
          {st.noValue && <div className="pivot-dock-status-note">{t("pivot.err.needValue")}</div>}
          {st.tooManyValues && <div className="pivot-dock-status-note">{t("pivot.err.tooManyValues")}</div>}
        </div>
      )}

      {/* 计算字段管理（PV2-7）：新建 / 编辑 / 删除 + 公式即时校验（不支持范围明示） */}
      <div className="pivot-calc-block">
        <div className="pivot-calc-head">
          <span className="pivot-calc-title">{t("pivot.pv2.calcTitle")}</span>
          {!calcEditor && (
            <button className="pivot-calc-add" onClick={() => setCalcEditor({ mode: "add", index: -1, name: "", formula: "" })}>
              {t("pivot.pv2.calcAdd")}
            </button>
          )}
        </div>
        {draftCalc.length === 0 && !calcEditor && <div className="pivot-calc-empty">{t("pivot.pv2.calcEmpty")}</div>}
        {draftCalc.map((c, i) => (
          <div className="pivot-calc-row" key={`${c.name}:${i}`} data-calc-row={c.name}>
            <span className="pivot-calc-name">{c.name}</span>
            <span className="pivot-calc-formula" title={c.formula}>{c.formula}</span>
            <button className="pivot-calc-btn"
              onClick={() => setCalcEditor({ mode: "edit", index: i, name: c.name, formula: c.formula })}>
              {t("pivot.pv2.calcEdit")}
            </button>
            <button className="pivot-calc-btn danger" onClick={() => removeCalcField(i)}>{t("pivot.pv2.calcDelete")}</button>
          </div>
        ))}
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
    </div>
  );
}
