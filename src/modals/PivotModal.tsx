// 数据透视表创建弹窗（B-b / PB-4，规划 §5.2.4）。
// 照 SummaryModal 的模式：字段云 + FieldMenu + 四个投放区（筛选/列/行/值），
// 值字段芯片带聚合下拉；确认前给前 8 行 × 6 列的实时预览——引擎是纯函数，
// 直接调 renderPivotFromGrid，与写进工作表的 render 同源（表头、缩进、留空一致）。
// 校验：值字段不是数值列时只允许计数（与引擎 pivotValueFieldCapabilities 一致，UI 侧拦）。
import { useEffect, useMemo } from "react";
import type { Dispatch, SetStateAction } from "react";
import { AGG_LABEL } from "../summary";
import { Popover } from "../ui/Popover";
import { useT, getLang } from "../i18n";
import { PIVOT_AGGS, validatePivotSpec, type PivotAgg } from "../pivot/model";
import { pivotValueFieldCapabilities } from "../pivot/compute";
import { PIVOT_RENDER_COLORS, renderPivotFromGrid } from "../pivot/render";
import { buildPivotSpec, type PivotCfg, type PivotSourceState } from "../features/pivotWizard";

/** 预览窗口：前 8 行 × 6 列（规划 §5.2.4） */
const PREVIEW_ROWS = 8;
const PREVIEW_COLS = 6;

export interface PivotModalCtx {
  pivotCfg: PivotCfg;
  pivotFieldTypes: boolean[];
  pivotFieldsState: string[];
  pivotSource: PivotSourceState | null;
  fieldMenu: { anchor: HTMLElement; index: number } | null;
  setFieldMenu: Dispatch<SetStateAction<{ anchor: HTMLElement; index: number } | null>>;
  setPivotCfg: Dispatch<SetStateAction<PivotCfg>>;
  setShowPivot: Dispatch<SetStateAction<boolean>>;
  onBuildPivot: () => void;
}

export function PivotModal({ ctx }: { ctx: PivotModalCtx }) {
  const { t, tf } = useT();
  const { pivotCfg, pivotFieldTypes, pivotFieldsState, pivotSource, fieldMenu, setFieldMenu, setPivotCfg, setShowPivot, onBuildPivot } = ctx;
  const lang = getLang();

  const zoneAdd = (zone: "filters" | "rows" | "cols", i: number) =>
    setPivotCfg((p) => ({ ...p, [zone]: p[zone].includes(i) ? p[zone].filter((x) => x !== i) : [...p[zone], i].sort((a, b) => a - b) }));
  const zoneMove = (zone: "filters" | "rows" | "cols", index: number, dir: -1 | 1) =>
    setPivotCfg((p) => {
      const arr = [...p[zone]];
      const j = index + dir;
      if (j < 0 || j >= arr.length) return p;
      [arr[index], arr[j]] = [arr[j], arr[index]];
      return { ...p, [zone]: arr };
    });
  const valueMove = (index: number, dir: -1 | 1) =>
    setPivotCfg((p) => {
      const arr = [...p.values];
      const j = index + dir;
      if (j < 0 || j >= arr.length) return p;
      [arr[index], arr[j]] = [arr[j], arr[index]];
      return { ...p, values: arr };
    });
  const clearField = (i: number) =>
    setPivotCfg((p) => ({
      filters: p.filters.filter((x) => x !== i),
      rows: p.rows.filter((x) => x !== i),
      cols: p.cols.filter((x) => x !== i),
      values: p.values.filter((x) => x.field !== i),
    }));

  const spec = useMemo(
    () => pivotSource && pivotFieldsState.length ? buildPivotSpec(pivotCfg, pivotFieldsState, pivotSource, "preview", lang) : null,
    [pivotCfg, pivotFieldsState, pivotSource, lang],
  );
  const caps = useMemo(() => {
    if (!spec || !pivotSource) return null;
    try { return pivotValueFieldCapabilities(spec, pivotSource.grid, { lang }); } catch { return null; }
  }, [spec, pivotSource, lang]);
  const preview = useMemo(() => {
    if (!spec || !pivotSource) return null;
    try { return renderPivotFromGrid(spec, pivotSource.grid, { lang }); } catch { return null; }
  }, [spec, pivotSource, lang]);

  // spec 不合法（字段/区域对不上）时显式标出，别让用户对着空预览猜
  const specInvalid = useMemo(() => {
    if (!spec || !pivotSource) return false;
    try { validatePivotSpec(spec, pivotSource.grid); return false; } catch { return true; }
  }, [spec, pivotSource]);

  const badCaps = (caps ?? []).filter((c) => !c.allowed);
  const tooManyValues = pivotCfg.values.length > 3;
  const noValue = pivotCfg.values.length === 0;
  const createBlocked = noValue || tooManyValues || badCaps.length > 0 || specInvalid || !preview;

  // 预览网格：render.cells 是行优先扁平数组（含空白格），截前 8 行 × 6 列
  const previewGrid = useMemo(() => {
    if (!preview) return null;
    const { render } = preview;
    const rows = Math.min(render.rows, PREVIEW_ROWS);
    const cols = Math.min(render.cols, PREVIEW_COLS);
    const at = new Map<string, typeof render.cells[number]>();
    for (const cell of render.cells) at.set(`${cell.r}:${cell.c}`, cell);
    const grid: (typeof render.cells[number] | undefined)[][] = [];
    for (let r = 0; r < rows; r++) {
      const row: (typeof render.cells[number] | undefined)[] = [];
      for (let c = 0; c < cols; c++) row.push(at.get(`${r}:${c}`));
      grid.push(row);
    }
    return { grid, rows, cols, render };
  }, [preview]);

  useEffect(() => {
    if (!fieldMenu) return;
    // 弹窗重开时清掉残留的菜单锚点
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setFieldMenu(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fieldMenu, setFieldMenu]);

  const fieldName = (i: number) => pivotFieldsState[i] || tf("sumModal.colN", { n: i + 1 });
  const menuFieldNum = fieldMenu?.index ?? 0;
  const menuCap = (caps ?? []).find((c) => c.field === pivotFieldsState[menuFieldNum]);
  const fieldTypeOf = (i: number) => pivotFieldTypes[i] ?? false;
  // 与引擎 buildCapabilities 同口径：列里至少一个有限数值即数值列（不限于是不是已选的值字段）
  const engineNumericField = (i: number): boolean => {
    const grid = pivotSource?.grid;
    if (!grid) return false;
    for (let r = 1; r < grid.length; r++) {
      const v = grid[r][i];
      if (typeof v === "number" && Number.isFinite(v)) return true;
    }
    return false;
  };
  const menuAggAllowed = (a: PivotAgg): boolean => {
    if (a === "count") return true;
    if (menuCap) return menuCap.allowedAggs.includes(a);
    return engineNumericField(menuFieldNum);
  };
  const closeModal = () => { setFieldMenu(null); setShowPivot(false); };

  const renderZoneChips = (zone: "filters" | "rows" | "cols") => (
    <div className="assign-tags">
      {pivotCfg[zone].length === 0 && <span className="assign-empty">{t("pivot.info.none")}</span>}
      {pivotCfg[zone].map((i, idx) => (
        <span key={i} className="assign-tag">
          {fieldName(i)}
          <button className="tag-move" title={t("sumModal.moveUp")} onClick={() => zoneMove(zone, idx, -1)}>↑</button>
          <button className="tag-move" title={t("sumModal.moveDown")} onClick={() => zoneMove(zone, idx, 1)}>↓</button>
          <button className="tag-x" title={t("sumModal.remove")}
            onClick={() => setPivotCfg((p) => ({ ...p, [zone]: p[zone].filter((x) => x !== i) }))}>×</button>
        </span>
      ))}
    </div>
  );

  return (
    <>
    <div className="modal-mask" onClick={closeModal}>
      <div className="modal pivot-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">{t("pivot.modal.title")}</div>
        <div className="modal-hint">{t("pivot.modal.hint")}</div>
        {pivotSource && (
          <div className="pivot-source-line">{pivotSource.sheet}!{pivotSource.ref}</div>
        )}

        {/* 四个投放区：筛选 / 列 / 行 / 值 */}
        <div className="pivot-zones">
          <div className="pivot-zone pv-span2">
            <span className="pivot-zone-label">{t("pivot.info.filters")}</span>
            {renderZoneChips("filters")}
            <span className="pivot-zone-note">{t("pivot.modal.filterHint")}</span>
          </div>
          <div className="pivot-zone pv-span2">
            <span className="pivot-zone-label">{t("pivot.info.columns")}</span>
            {renderZoneChips("cols")}
          </div>
          <div className="pivot-zone">
            <span className="pivot-zone-label">{t("pivot.info.rows")}</span>
            {renderZoneChips("rows")}
          </div>
          <div className="pivot-zone">
            <span className="pivot-zone-label">{t("pivot.info.values")}</span>
            <div className="assign-tags">
              {pivotCfg.values.length === 0 && <span className="assign-empty">{t("pivot.info.none")}</span>}
              {pivotCfg.values.map((v, idx) => {
                const cap = (caps ?? []).find((c) => c.field === pivotFieldsState[v.field]);
                const allowedAggs = cap?.allowedAggs ?? [...PIVOT_AGGS];
                return (
                  <span key={v.field} className="assign-tag value-tag">
                    {fieldName(v.field)}
                    <select
                      className="pivot-agg-select"
                      value={v.agg}
                      title={t("pivot.modal.aggTitle")}
                      onChange={(e) => setPivotCfg((p) => ({
                        ...p,
                        values: p.values.map((x) => (x.field === v.field ? { ...x, agg: e.target.value as PivotAgg } : x)),
                      }))}
                    >
                      {PIVOT_AGGS.map((a) => (
                        <option key={a} value={a} disabled={!allowedAggs.includes(a)}>{AGG_LABEL[a]}</option>
                      ))}
                    </select>
                    <button className="tag-move" title={t("sumModal.moveUp")} onClick={() => valueMove(idx, -1)}>↑</button>
                    <button className="tag-move" title={t("sumModal.moveDown")} onClick={() => valueMove(idx, 1)}>↓</button>
                    <button className="tag-x" title={t("sumModal.remove")}
                      onClick={() => setPivotCfg((p) => ({ ...p, values: p.values.filter((x) => x.field !== v.field) }))}>×</button>
                  </span>
                );
              })}
            </div>
          </div>
        </div>

        {badCaps.length > 0 && (
          <div className="pivot-warning">
            {badCaps.map((c, i) => <div key={i}>{c.reason}</div>)}
          </div>
        )}
        {tooManyValues && <div className="pivot-warning">{t("pivot.err.tooManyValues")}</div>}
        {specInvalid && <div className="pivot-warning">{t("pivot.modal.errSpec")}</div>}

        {/* 实时预览：前 8 行 × 6 列，与写入工作表的 render 同源 */}
        <div className="pivot-preview-title">
          {t("pivot.modal.previewTitle")}
          {previewGrid && (previewGrid.render.rows > PREVIEW_ROWS || previewGrid.render.cols > PREVIEW_COLS) && ` · ${t("pivot.modal.previewTrunc")}`}
        </div>
        {previewGrid ? (
          <div className="pivot-live-preview">
            <table>
              <tbody>
                {previewGrid.grid.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => {
                      const v = cell?.v ?? null;
                      const indent = cell?.style?.indent ?? 0;
                      const bg = cell?.style?.bg ?? (cell?.role === "header" ? PIVOT_RENDER_COLORS.headerBg : undefined);
                      return (
                        <td key={c} style={{
                          fontWeight: cell?.style?.bold ? 600 : undefined,
                          background: bg,
                          paddingLeft: indent > 0 ? 6 + indent : undefined,
                          color: v === null ? "transparent" : undefined,
                        }}>{v === null ? "·" : String(v)}</td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="pivot-preview-empty">
            {specInvalid ? t("pivot.modal.errSpec") : t("pivot.modal.previewEmpty")}
          </div>
        )}
        <div className="pivot-preview-foot">
          <span>{noValue ? t("pivot.err.needValue") : preview?.render ? tf("pivot.modal.previewDims", { rows: preview.render.rows, cols: preview.render.cols }) : ""}</span>
        </div>

        {/* 字段云 + 菜单（照 SummaryModal / FieldMenu 的模式；菜单是本弹窗私有的，不动汇总的 FieldMenu） */}
        <div className="field-cloud">
          <div className="field-cloud-title">{t("pivot.modal.fieldsTitle")}</div>
          <div className="field-cloud-chips"
            onPointerMove={(e) => {
              const el = (e.target as HTMLElement)?.closest?.(".field-chip-btn") as HTMLElement | null;
              const idx = Number(el?.dataset.fieldIndex);
              if (!el || !Number.isInteger(idx)) return;
              if (fieldMenu?.index !== idx) setFieldMenu({ anchor: el, index: idx });
            }}>
            {pivotFieldsState.map((h, i) => {
              const isNum = fieldTypeOf(i);
              const badges = [
                pivotCfg.filters.includes(i) ? t("pivot.info.filters") : "",
                pivotCfg.rows.includes(i) ? t("sumModal.rows") : "",
                pivotCfg.cols.includes(i) ? t("sumModal.cols") : "",
                pivotCfg.values.find((x) => x.field === i) ? tf("sumModal.valueWith", { agg: AGG_LABEL[pivotCfg.values.find((x) => x.field === i)!.agg] }) : "",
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

        <div className="modal-actions">
          <button onClick={closeModal}>{t("common.cancel")}</button>
          <button className="primary" disabled={createBlocked} onClick={onBuildPivot}>{t("pivot.modal.create")}</button>
        </div>
      </div>
    </div>

    {/* 字段菜单是 modal-mask 的兄弟节点（React 里 portal 事件沿 React 树冒泡，
        放在 mask 里面会把菜单点击冒泡成「关闭弹窗」——与 App 顶层 FieldMenu 同款摆放） */}
    {fieldMenu && (
      <Popover anchor={fieldMenu.anchor} onClose={() => setFieldMenu(null)} width={230} anchorLeaveClose={false} closeOutside>
        <div className="field-menu-head">{fieldName(menuFieldNum)}</div>
        <div className="field-menu-section">
          <div className="field-menu-label">{t("fieldMenu.role")}</div>
          <div className="field-menu-grid">
            <button className={"field-menu-btn" + (pivotCfg.filters.includes(menuFieldNum) ? " on" : "")}
              onClick={() => { zoneAdd("filters", menuFieldNum); setFieldMenu(null); }}>{t("pivot.info.filters")}</button>
            <button className={"field-menu-btn" + (pivotCfg.cols.includes(menuFieldNum) ? " on" : "")}
              onClick={() => { zoneAdd("cols", menuFieldNum); setFieldMenu(null); }}>{t("fieldMenu.colField")}</button>
            <button className={"field-menu-btn" + (pivotCfg.rows.includes(menuFieldNum) ? " on" : "")}
              onClick={() => { zoneAdd("rows", menuFieldNum); setFieldMenu(null); }}>{t("fieldMenu.rowField")}</button>
          </div>
        </div>
        <div className="field-menu-section">
          <div className="field-menu-label">{t("fieldMenu.asValue")}</div>
          <div className="field-menu-grid">
            {PIVOT_AGGS.map((a) => {
              const active = pivotCfg.values.find((x) => x.field === menuFieldNum)?.agg === a;
              const allowed = menuAggAllowed(a);
              return (
                <button key={a} className={"field-menu-btn" + (active ? " on" : "")} disabled={!allowed}
                  title={allowed ? undefined : t("pivot.err.nonNumericFieldDisabled")}
                  onClick={() => {
                    const i = menuFieldNum;
                    // 非数值列的非计数项是禁用的（menuAggAllowed），能点到说明引擎允许
                    setPivotCfg((p) => ({ ...p, values: [...p.values.filter((x) => x.field !== i), { field: i, agg: a }] }));
                    setFieldMenu(null);
                  }}>{AGG_LABEL[a]}</button>
              );
            })}
          </div>
        </div>
        <div className="field-menu-section">
          <div className="field-menu-grid">
            <button className="field-menu-btn danger"
              onClick={() => { clearField(menuFieldNum); setFieldMenu(null); }}>{t("fieldMenu.clear")}</button>
          </div>
        </div>
      </Popover>
    )}
    </>
  );
}
