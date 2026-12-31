// 透视四区编辑器（透视 v2 PV2-3，蓝本 §5.2）：从 PivotModal 抽出的可复用受控组件。
// 组成（DOM 结构与类名和抽取前完全一致，e2e 15.7c3 靠这些选择器）：
//  - usePivotDraftState：spec + 源网格 + cfg → 能力校验 / 预览 / spec 校验 / 拦截条件的求值 hook；
//  - PivotZoneEditor：字段云 + 四个投放区（筛选/列/行/值）+ 能力警示条 + 实时预览（不含弹窗外壳与按钮）；
//  - PivotFieldMenu：字段私有菜单（角色 / 聚合 / 清除），Popover 是 mask 的兄弟节点
//    （React 里 portal 事件沿 React 树冒泡，放进 mask 会把菜单点击冒泡成「关闭弹窗」——沿用原摆放）。
// 交互是点选，不做拖放（蓝本 R10）：字段云悬停/点开菜单选角色，区里用 ↑/↓/×。
// 值字段以「条目」为单位（R6）：同一字段可多条值记录（不同聚合），key 用条目 id。
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Dispatch, SetStateAction } from "react";
import { AGG_LABEL } from "../summary";
import { Popover } from "../ui/Popover";
import { useT, getLang, type MessageKey } from "../i18n";
import { PIVOT_AGGS, PIVOT_PERCENT_NUMFMT, validatePivotSpec, type PivotAgg, type PivotDateOrder, type PivotGrid, type PivotShowDataAs, type PivotSpec } from "../pivot/model";
import { pivotAxisLabels, pivotDistinctLabels, pivotValueFieldCapabilities, type PivotComputeResult, type PivotValueCapability } from "../pivot/compute";
import { PIVOT_RENDER_COLORS, renderPivotFromGrid, type PivotRenderCell, type PivotRenderResult } from "../pivot/render";
import { defaultNumericGroupParams, type PivotDateGroupBy } from "../pivot/grouping";
import { nextPivotValueId, type PivotCfg } from "../features/pivotWizard";

/** 预览窗口：前 8 行 × 6 列（规划 §5.2.4） */
export const PREVIEW_ROWS = 12;
export const PREVIEW_COLS = 6;

export interface PivotPreviewGrid {
  grid: (PivotRenderCell | undefined)[][];
  rows: number;
  cols: number;
  render: PivotRenderResult;
}

/** 草稿求值结果（usePivotDraftState）：创建弹窗与字段面板共用同一份口径 */
export interface PivotDraftState {
  caps: PivotValueCapability[] | null;
  badCaps: PivotValueCapability[];
  preview: { computed: PivotComputeResult; render: PivotRenderResult } | null;
  previewGrid: PivotPreviewGrid | null;
  specInvalid: boolean;
  noValue: boolean;
  tooManyValues: boolean;
  /** 创建按钮 / 面板「应用」按钮的置灰条件（与 v1 创建弹窗同口径） */
  blocked: boolean;
}

/**
 * 求值草稿：spec 不合法（字段/区域对不上）时显式标出，别让用户对着空预览猜。
 * 与抽取前 PivotModal 的四个 useMemo 逐条等价，只是搬进一个 hook。
 * 补修⑤（终验 §16.3 Z8）：预览带上读源按列格式回报的月/日读序（dateOrders）——
 * d/m 列 + ISO 选中项时预览不再落到缺省 m/d 的镜像行上，与应用 / 建表的静态区同口径。
 */
export function usePivotDraftState(
  spec: PivotSpec | null,
  grid: PivotGrid | null,
  cfg: PivotCfg,
  dateOrders?: Record<number, PivotDateOrder>,
): PivotDraftState {
  const lang = getLang();
  return useMemo(() => {
    const caps = spec && grid
      ? (() => { try { return pivotValueFieldCapabilities(spec, grid, { lang }); } catch { return null; } })()
      : null;
    const preview = spec && grid
      ? (() => {
          try {
            return renderPivotFromGrid(spec, grid, { lang, ...(dateOrders && Object.keys(dateOrders).length ? { dateOrders } : {}) });
          } catch { return null; }
        })()
      : null;
    const specInvalid = spec && grid
      ? (() => { try { validatePivotSpec(spec, grid); return false; } catch { return true; } })()
      : false;

    const badCaps = (caps ?? []).filter((c) => !c.allowed);
    const noValue = cfg.values.length === 0;
    const tooManyValues = cfg.values.length > 10;
    const blocked = noValue || tooManyValues || badCaps.length > 0 || specInvalid || !preview;

    // 预览网格：render.cells 是行优先扁平数组（含空白格），截前 8 行 × 6 列
    let previewGrid: PivotPreviewGrid | null = null;
    if (preview) {
      const { render } = preview;
      const rows = Math.min(render.rows, PREVIEW_ROWS);
      const cols = Math.min(render.cols, PREVIEW_COLS);
      const at = new Map<string, PivotRenderCell>();
      for (const cell of render.cells) at.set(`${cell.r}:${cell.c}`, cell);
      const gridOut: (PivotRenderCell | undefined)[][] = [];
      for (let r = 0; r < rows; r++) {
        const row: (PivotRenderCell | undefined)[] = [];
        for (let c = 0; c < cols; c++) row.push(at.get(`${r}:${c}`));
        gridOut.push(row);
      }
      previewGrid = { grid: gridOut, rows, cols, render };
    }
    return { caps, badCaps, preview, previewGrid, specInvalid, noValue, tooManyValues, blocked };
  }, [spec, grid, cfg, lang, dateOrders]);
}

/** cfg 的四区操作（PivotZoneEditor 与 PivotFieldMenu 共用；setCfg 是受控更新入口） */
export function pivotCfgOps(setCfg: Dispatch<SetStateAction<PivotCfg>>) {
  const zones = ["filters", "rows", "cols"] as const;
  return {
    /**
     * 加进 / 移出一个区。加进时从其余两区移走（换区语义：同一字段同时进两个区
     * 永远过不了 validatePivotSpec，v1 会留下无效草稿；这里改成直接换区）。
     */
    zoneAdd(zone: "filters" | "rows" | "cols", i: number) {
      setCfg((p) => {
        if (p[zone].includes(i)) return { ...p, [zone]: p[zone].filter((x) => x !== i) };
        const next = { ...p };
        for (const z of zones) if (z !== zone) next[z] = next[z].filter((x) => x !== i);
        next[zone] = [...next[zone], i].sort((a, b) => a - b);
        return next;
      });
    },
    zoneMove(zone: "filters" | "rows" | "cols", index: number, dir: -1 | 1) {
      setCfg((p) => {
        const arr = [...p[zone]];
        const j = index + dir;
        if (j < 0 || j >= arr.length) return p;
        [arr[index], arr[j]] = [arr[j], arr[index]];
        return { ...p, [zone]: arr };
      });
    },
    valueMove(index: number, dir: -1 | 1) {
      setCfg((p) => {
        const arr = [...p.values];
        const j = index + dir;
        if (j < 0 || j >= arr.length) return p;
        [arr[index], arr[j]] = [arr[j], arr[index]];
        return { ...p, values: arr };
      });
    },
    /** 值条目的聚合改档：按条目 id（条目化后同一字段可多条，不再按 field 定位） */
    setValueAgg(id: string, agg: PivotAgg) {
      setCfg((p) => ({ ...p, values: p.values.map((x) => (x.id === id ? { ...x, agg } : x)) }));
    },
    /** 移除单个值条目（芯片 ×；只动这一条，不动同字段的其他条目） */
    removeValue(id: string) {
      setCfg((p) => ({ ...p, values: p.values.filter((x) => x.id !== id) }));
    },
    /** 菜单「值」区点聚合：已有同字段同聚合的条目则移除（开关语义），否则追加一条 */
    toggleValueEntry(field: number, agg: PivotAgg) {
      setCfg((p) => {
        const existing = p.values.find((x) => x.field === field && x.agg === agg);
        if (existing) return { ...p, values: p.values.filter((x) => x.id !== existing.id) };
        return { ...p, values: [...p.values, { id: nextPivotValueId(), field, agg }] };
      });
    },
    /** 菜单「清除」：把字段从所有区拿掉（含它的全部值条目）。
     *  Y4（验收 2026-12-17）：必须带 ...p 保留 filterSelections / calcFields / grouping 三个 PV2-5/7/8 后加的可选键——
     *  字面量重建会把它们整体丢掉，对一个不在任何区的字段「清除」就连带清空页字段选中、计算字段与分组。 */
    clearField(i: number) {
      setCfg((p) => ({
        ...p,
        filters: p.filters.filter((x) => x !== i),
        rows: p.rows.filter((x) => x !== i),
        cols: p.cols.filter((x) => x !== i),
        values: p.values.filter((x) => x.field !== i),
      }));
    },
  };
}

export interface PivotZoneEditorProps {
  /** 组合字段表：源表头字段名 + 计算字段名（PV2-7；值条目下标在它上面） */
  fields: string[];
  /** 每列是否数值列（字段云的 num/txt 标识；与 fields 对齐） */
  fieldTypes: boolean[];
  cfg: PivotCfg;
  onChange: Dispatch<SetStateAction<PivotCfg>>;
  /** 源网格（字段云徽标与预览用；抽进 state 的 preview 已按它算好） */
  state: PivotDraftState;
  /** 源网格（PV2-5：页字段下拉选项按它取去重标签；PV2-6：差异档基准项下拉的项标签也从源列取；创建弹窗与面板都有） */
  grid?: PivotGrid | null;
  /** 是否渲染预览块（字段面板与创建弹窗都渲染；留开关给后续窄面板用） */
  showPreview?: boolean;
  /** 左右分栏（2026-12-18 主人反馈：左=四区/字段云，右=实时预览，类似图表弹窗的分栏） */
  split?: boolean;
  /** split 左栏尾部的附加内容（字段面板的计算字段块挂这里，不落在分栏容器外） */
  extraLeft?: ReactNode;
  /** 点字段云芯片时上抛菜单锚点（菜单浮层由调用方持有状态并渲染 PivotFieldMenu） */
  onFieldMenu?: (anchor: HTMLElement, index: number) => void;
  /** 计算字段草稿（PV2-7，字段面板专用；跟随在源字段后面，字段云给 fx 徽标） */
  calcFields?: { name: string; formula: string }[];
}

/** 四区 + 字段云 + 警示条 + 预览（不含弹窗外壳、按钮与字段菜单；菜单归 PivotFieldMenu） */
export function PivotZoneEditor({ fields, fieldTypes, cfg, onChange, state, grid, showPreview = true, split = false, extraLeft, onFieldMenu, calcFields }: PivotZoneEditorProps) {
  const { t, tf } = useT();
  const ops = useMemo(() => pivotCfgOps(onChange), [onChange]);
  const fieldName = (i: number) => fields[i] || tf("sumModal.colN", { n: i + 1 });
  const fieldTypeOf = (i: number) => fieldTypes[i] ?? false;
  // 页字段下拉选项（PV2-5）：与 compute 同一套标签归一与排序；grid 没有就只给「全部」
  const pageOptions = useMemo(() => {
    const map = new Map<number, string[]>();
    if (grid) for (const i of cfg.filters) map.set(i, pivotAxisLabels(grid, i, { lang: getLang() }));
    return map;
  }, [grid, cfg.filters]);
  const calcCount = calcFields?.length ?? 0;
  const sourceCount = fields.length - calcCount;
  // 值显示方式（PV2-6）：差异档的基准字段限定行/列字段；基准项标签按源列去重
  const axisFieldIdxs = useMemo(() => [...cfg.rows, ...cfg.cols], [cfg.rows, cfg.cols]);
  const baseItemsOf = (fieldIdx: number): string[] => pivotDistinctLabels(grid ?? [], fieldIdx);
  const sdaIncomplete = cfg.values.some(
    (v) => v.showDataAs === "difference" && ((v.baseField === undefined && axisFieldIdxs.length === 0) || !v.baseItem),
  );

  const renderZoneChips = (zone: "filters" | "rows" | "cols") => (
    <div className="assign-tags">
      {cfg[zone].length === 0 && <span className="assign-empty">{t("pivot.info.none")}</span>}
      {cfg[zone].map((i, idx) => {
        const isFilter = zone === "filters";
        const sel = cfg.filterSelections?.[String(i)];
        const selValue = sel === undefined || sel === null ? "" : Array.isArray(sel) ? "__multi__" : sel;
        const options = pageOptions.get(i) ?? [];
        return (
          <span key={i} className="assign-tag">
            {fieldName(i)}
            {isFilter && (
              <select
                className="pivot-filter-select"
                data-field-index={i}
                title={t("pivot.pv2.pageField")}
                value={selValue}
                onChange={(e) => {
                  const v = e.target.value;
                  onChange((p) => ({
                    ...p,
                    filterSelections: { ...p.filterSelections, [String(i)]: v === "" ? null : v },
                  }));
                }}
              >
                <option value="">{t("pivot.pageAll")}</option>
                {options.map((o) => <option key={o} value={o}>{o}</option>)}
                {selValue === "__multi__" && <option value="__multi__" disabled>{t("pivot.pageMulti")}</option>}
              </select>
            )}
            <button className="tag-move" title={t("sumModal.moveUp")} onClick={() => ops.zoneMove(zone, idx, -1)}>↑</button>
            <button className="tag-move" title={t("sumModal.moveDown")} onClick={() => ops.zoneMove(zone, idx, 1)}>↓</button>
            <button className="tag-x" title={t("sumModal.remove")}
              onClick={() => onChange((p) => ({ ...p, [zone]: p[zone].filter((x) => x !== i) }))}>×</button>
          </span>
        );
      })}
    </div>
  );

  const zonesBlock = (
    <>
      {/* 四个投放区：筛选 / 列 / 行 / 值 */}
      {/* 主人反馈（2026-12-20）：四区区域上面补一个小标题 */}
      <div className="pivot-zones-title">{t("pivot.pv2.zonesTitle")}</div>
      <div className="pivot-zones">
        <div className="pivot-zone">
          <span className="pivot-zone-label">{t("pivot.info.filters")}</span>
          {renderZoneChips("filters")}
        </div>
        <div className="pivot-zone">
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
            {cfg.values.length === 0 && <span className="assign-empty">{t("pivot.info.none")}</span>}
            {cfg.values.map((v, idx) => {
              const cap = (state.caps ?? []).find((c) => c.field === fields[v.field]);
              const allowedAggs = cap?.allowedAggs ?? [...PIVOT_AGGS];
              const sda = v.showDataAs ?? "normal";
              const baseFieldIdx = v.baseField ?? axisFieldIdxs[0];
              const baseItems = baseFieldIdx !== undefined ? baseItemsOf(baseFieldIdx) : [];
              const baseItemVal = v.baseItem !== undefined && baseItems.includes(v.baseItem) ? v.baseItem : baseItems[0];
              return (
                <span key={v.id} className="assign-tag value-tag">
                  {fieldName(v.field)}
                  <select
                    className="pivot-agg-select"
                    value={v.agg}
                    title={t("pivot.modal.aggTitle")}
                    onChange={(e) => ops.setValueAgg(v.id, e.target.value as PivotAgg)}
                  >
                    {PIVOT_AGGS.map((a) => (
                      <option key={a} value={a} disabled={!allowedAggs.includes(a)}>{AGG_LABEL[a]}</option>
                    ))}
                  </select>
                  {/* 值显示方式（PV2-6）：常用五档 + 不支持档明示（禁用项，不静默错算） */}
                  <select
                    className="pivot-agg-select pivot-sda-select"
                    value={sda}
                    title={t("pivot.pv2.sda")}
                    onChange={(e) => {
                      const mode = e.target.value as PivotShowDataAs;
                      if (mode === "difference") {
                        // 选中差异档时立即落默认基准（第一个行列字段的第一个项），预览即刻可算；
                        // 基准字段/项再由下面两个下拉调整
                        const bf = baseFieldIdx;
                        const items = bf !== undefined ? baseItemsOf(bf) : [];
                        const bi = items[0];
                        onChange((p) => ({
                          ...p,
                          values: p.values.map((x) => (
                            x.id === v.id
                              ? { ...x, showDataAs: mode, ...(bf !== undefined ? { baseField: bf } : {}), ...(bi !== undefined ? { baseItem: bi } : {}) }
                              : x
                          )),
                        }));
                      } else {
                        onChange((p) => ({
                          ...p,
                          values: p.values.map((x) => {
                            if (x.id !== v.id) return x;
                            const { showDataAs: _s, baseField: _b, baseItem: _i, ...rest } = x;
                            void _s; void _b; void _i;
                            return mode === "normal" ? rest : { ...rest, showDataAs: mode };
                          }),
                        }));
                      }
                    }}
                  >
                    <option value="normal">{t("pivot.pv2.sdaNormal")}</option>
                    <option value="percentOfTotal">{t("pivot.pv2.sdaTotal")}</option>
                    <option value="percentOfRow">{t("pivot.pv2.sdaRow")}</option>
                    <option value="percentOfCol">{t("pivot.pv2.sdaCol")}</option>
                    <option value="difference" disabled={axisFieldIdxs.length === 0}>{t("pivot.pv2.sdaDiff")}</option>
                    <option disabled>{t("pivot.pv2.sdaUnsupported")}</option>
                  </select>
                  {sda === "difference" && axisFieldIdxs.length > 0 && (
                    <>
                      <select
                        className="pivot-agg-select pivot-sda-basefield"
                        title={t("pivot.pv2.sdaBaseField")}
                        value={String(baseFieldIdx)}
                        onChange={(e) => {
                          const bf = Number(e.target.value);
                          const items = baseItemsOf(bf);
                          const bi = items.includes(v.baseItem ?? "") ? v.baseItem : items[0];
                          onChange((p) => ({
                            ...p,
                            values: p.values.map((x) => (
                              x.id === v.id ? { ...x, baseField: bf, ...(bi !== undefined ? { baseItem: bi } : { baseItem: undefined }) } : x
                            )),
                          }));
                        }}
                      >
                        {axisFieldIdxs.map((i) => (
                          <option key={i} value={String(i)}>{fieldName(i)}</option>
                        ))}
                      </select>
                      <select
                        className="pivot-agg-select pivot-sda-baseitem"
                        title={t("pivot.pv2.sdaBaseItem")}
                        value={baseItemVal ?? ""}
                        onChange={(e) => {
                          const bi = e.target.value;
                          onChange((p) => ({ ...p, values: p.values.map((x) => (x.id === v.id ? { ...x, baseItem: bi } : x)) }));
                        }}
                      >
                        {baseItems.map((lbl) => (
                          <option key={lbl} value={lbl}>{lbl}</option>
                        ))}
                      </select>
                    </>
                  )}
                  <button className="tag-move" title={t("sumModal.moveUp")} onClick={() => ops.valueMove(idx, -1)}>↑</button>
                  <button className="tag-move" title={t("sumModal.moveDown")} onClick={() => ops.valueMove(idx, 1)}>↓</button>
                  <button className="tag-x" title={t("sumModal.remove")}
                    onClick={() => ops.removeValue(v.id)}>×</button>
                </span>
              );
            })}
          </div>
        </div>
      </div>
      </>
  );

  const warningsBlock = (
      <>
            {state.badCaps.length > 0 && (
        <div className="pivot-warning">
          {state.badCaps.map((c, i) => <div key={i}>{c.reason}</div>)}
        </div>
      )}
      {state.tooManyValues && <div className="pivot-warning">{t("pivot.err.tooManyValues")}</div>}
      {state.specInvalid && <div className="pivot-warning">{t("pivot.modal.errSpec")}</div>}
      {sdaIncomplete && <div className="pivot-warning">{t("pivot.pv2.sdaNeedBase")}</div>}
      </>
  );

  const previewBlock = showPreview ? (
        <>
          {/* 实时预览：前 8 行 × 6 列，与写入工作表的 render 同源 */}
          <div className="pivot-preview-title">
            {t("pivot.modal.previewTitle")}
            {state.previewGrid && (state.previewGrid.render.rows > PREVIEW_ROWS || state.previewGrid.render.cols > PREVIEW_COLS) && ` · ${t("pivot.modal.previewTrunc")}`}
          </div>
          {state.previewGrid ? (
            <div className="pivot-live-preview">
              <table>
                <tbody>
                  {state.previewGrid.grid.map((row, r) => (
                    <tr key={r}>
                      {row.map((cell, c) => {
                        const v = cell?.v ?? null;
                        const indent = cell?.style?.indent ?? 0;
                        const bg = cell?.style?.bg ?? (cell?.role === "header" ? PIVOT_RENDER_COLORS.headerBg : undefined);
                        // 值显示方式（PV2-6）：预览与静态区一致——百分比格按 0.00% 格式化显示
                        const text = v === null
                          ? "·"
                          : cell?.style?.numFmt === PIVOT_PERCENT_NUMFMT && typeof v === "number"
                            ? `${(v * 100).toFixed(2)}%`
                            : typeof v === "number"
                              ? // 主人反馈（2026-12-20）：预览别裸吐浮点尾巴（1453426.59999999999）——按 2 位小数千分位展示
                                v.toLocaleString("zh-CN", { maximumFractionDigits: 2 })
                              : String(v);
                        return (
                          <td key={c} style={{
                            fontWeight: cell?.style?.bold ? 600 : undefined,
                            background: bg,
                            paddingLeft: indent > 0 ? 6 + indent : undefined,
                            color: v === null ? "transparent" : undefined,
                          }}>{text}</td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="pivot-preview-empty">
              {state.specInvalid ? t("pivot.modal.errSpec") : t("pivot.modal.previewEmpty")}
            </div>
          )}
          <div className="pivot-preview-foot">
            <span>{state.noValue ? t("pivot.err.needValue") : state.preview?.render ? tf("pivot.modal.previewDims", { rows: state.preview.render.rows, cols: state.preview.render.cols }) : ""}</span>
          </div>
      </>
    ) : null;

  const cloudBlock = (
      <>
            {/* 字段云（照 SummaryModal / FieldMenu 的模式；菜单归 PivotFieldMenu，由调用方摆在浮层兄弟位置） */}
      <div className="field-cloud">
        <div className="field-cloud-title">{t("pivot.modal.fieldsTitle")}</div>
        <div className="field-cloud-chips">
          {fields.slice(0, sourceCount).map((h, i) => {
            const isNum = fieldTypeOf(i);
            const valueEntries = cfg.values.filter((x) => x.field === i);
            const badges = [
              cfg.filters.includes(i) ? t("pivot.info.filters") : "",
              cfg.rows.includes(i) ? t("sumModal.rows") : "",
              cfg.cols.includes(i) ? t("sumModal.cols") : "",
              valueEntries.length === 1
                ? tf("sumModal.valueWith", { agg: AGG_LABEL[valueEntries[0].agg] })
                : valueEntries.length > 1
                  ? valueEntries.map((x) => AGG_LABEL[x.agg]).join("·")
                  : "",
            ].filter(Boolean);
            return (
              <button key={i} data-field-index={i}
                className={"field-chip-btn" + (isNum ? " num" : " txt") + (badges.length ? " used" : "")}
                title={h || tf("sumModal.colN", { n: i + 1 })}
                onMouseEnter={(e) => onFieldMenu?.(e.currentTarget, i)}
                onClick={(e) => onFieldMenu?.(e.currentTarget, i)}>
                {h || tf("sumModal.colN", { n: i + 1 })}
                {badges.length > 0 && <span className="chip-badges">{badges.join("·")}</span>}
              </button>
            );
          })}
          {/* PV2-7：计算字段芯片（fx 徽标；点开菜单只给值区角色） */}
          {(calcFields ?? []).map((c, k) => {
            const i = sourceCount + k;
            const valueEntries = cfg.values.filter((x) => x.field === i);
            const badges = [
              valueEntries.length === 1
                ? tf("sumModal.valueWith", { agg: AGG_LABEL[valueEntries[0].agg] })
                : valueEntries.length > 1
                  ? valueEntries.map((x) => AGG_LABEL[x.agg]).join("·")
                  : "",
            ].filter(Boolean);
            return (
              <button key={`calc-${k}`} data-field-index={i} data-calc-field={c.name}
                className={"field-chip-btn num calc" + (badges.length ? " used" : "")}
                title={`${c.name} = ${c.formula}`}
                onMouseEnter={(e) => onFieldMenu?.(e.currentTarget, i)}
                onClick={(e) => onFieldMenu?.(e.currentTarget, i)}>
                {c.name}
                <span className="chip-badges">fx{badges.length ? `·${badges.join("·")}` : ""}</span>
              </button>
            );
          })}
        </div>
        <div className="field-cloud-hint">
          <span className="type-dot txt" /> {t("summaryModal.typeHintText")}　<span className="type-dot num" /> {t("summaryModal.typeHintNum")}
        </div>
      </div>
    </>
  );

  // ②/⑥（2026-12-18 主人反馈）：split = 左右分栏——左：四区/警示/字段云；右：实时预览
  // （对齐图表弹窗 chart-config-layout 的分栏模式；窄窗口 CSS 回退上下排）
  if (split) {
    // 上下布局（2026-12-18 主人反馈）：预览在上（整幅宽度，宽表更好读），四区/字段云/计算字段在下
    return (
      <div className="pivot-split-layout">
        <div className="pivot-split-top">
          {previewBlock}
        </div>
        <div className="pivot-split-bottom">
          {zonesBlock}
          {warningsBlock}
          {cloudBlock}
          {extraLeft}
        </div>
      </div>
    );
  }
  return (
    <>
      {zonesBlock}
      {warningsBlock}
      {previewBlock}
      {cloudBlock}
    </>
  );

}

export interface PivotFieldMenuProps {
  anchor: HTMLElement;
  index: number;
  /** 组合字段表（源 + 计算字段） */
  fields: string[];
  /** 源网格（非数值列只有计数可用的引擎同口径判断用） */
  grid: PivotGrid | null;
  state: PivotDraftState;
  cfg: PivotCfg;
  onChange: Dispatch<SetStateAction<PivotCfg>>;
  onClose: () => void;
  /** 计算字段个数（PV2-7）：下标 ≥ fields.length - calcCount 的字段是计算字段——
   *  只给值区角色（行/列/筛选菜单不出现），聚合不限数值列 */
  calcCount?: number;
  /** PV2-8：开放「分组」入口（只有字段面板给；创建弹窗不带——创建时分组不在本包范围） */
  allowGrouping?: boolean;
  /** PV2-8c：日期列下标集合（App 按类型化读源的数字格式判定；只有这些字段给「日期分组」档位） */
  dateFields?: boolean[];
}

const GROUP_BY_KEYS: { by: PivotDateGroupBy; key: MessageKey }[] = [
  { by: "years", key: "pivot.pv2.groupByYear" },
  { by: "quarters", key: "pivot.pv2.groupByQuarter" },
  { by: "months", key: "pivot.pv2.groupByMonth" },
];

/** 字段私有菜单：角色 / 聚合 / 分组（PV2-8，仅字段面板开放）/ 清除（摆放在浮层根节点的兄弟位置） */
export function PivotFieldMenu({ anchor, index, fields, grid, state, cfg, onChange, onClose, calcCount, allowGrouping = false, dateFields }: PivotFieldMenuProps) {
  const { t, tf } = useT();
  const ops = useMemo(() => pivotCfgOps(onChange), [onChange]);
  // PV2-8：数值分组参数表单的本地状态（菜单按字段 key 重挂，state 随字段重置）
  const [groupFormOpen, setGroupFormOpen] = useState(false);
  const [numParams, setNumParams] = useState<{ start: number; interval: number; end: number }>(() => {
    const col = grid ? grid.map((row) => row[index]) : [];
    return defaultNumericGroupParams(col.slice(1)) ?? { start: 0, interval: 10, end: 100 };
  });

  useEffect(() => {
    // 浮层重开时清掉残留的菜单锚点
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const fieldName = (i: number) => fields[i] || tf("sumModal.colN", { n: i + 1 });
  const isCalc = index >= fields.length - (calcCount ?? 0);
  const menuCap = (state.caps ?? []).find((c) => c.field === fields[index]);
  // 与引擎 buildCapabilities 同口径：列里至少一个有限数值即数值列（不限于是不是已选的值字段）
  const engineNumericField = (i: number): boolean => {
    if (!grid) return false;
    for (let r = 1; r < grid.length; r++) {
      const v = grid[r]?.[i];
      if (typeof v === "number" && Number.isFinite(v)) return true;
    }
    return false;
  };
  const menuAggAllowed = (a: PivotAgg): boolean => {
    if (a === "count") return true;
    // 计算字段的结果是数值 / 错误值：不在值区时没有 caps 条目，按数值列给全部聚合（引擎仍是最终拦截）
    if (isCalc) return menuCap ? menuCap.allowedAggs.includes(a) : true;
    if (menuCap) return menuCap.allowedAggs.includes(a);
    return engineNumericField(index);
  };

  // PV2-8 分组：只对行/列轴上的字段开放；数值列给参数表单，日期列（App 按数字格式判定）给档位
  const curGroup = cfg.grouping?.find((g) => g.field === index);
  const onAxis = cfg.rows.includes(index) || cfg.cols.includes(index);
  const isDateCol = dateFields?.[index] ?? false;
  const groupingEligible = allowGrouping && onAxis && !curGroup && (engineNumericField(index) || isDateCol);

  return (
    <Popover anchor={anchor} onClose={onClose} width={230} anchorLeaveClose={false} closeOutside>
      <div className="field-menu-head">{fieldName(index)}</div>
      {!isCalc && (
        <div className="field-menu-section">
          <div className="field-menu-label">{t("fieldMenu.role")}</div>
          <div className="field-menu-grid">
            <button className={"field-menu-btn" + (cfg.filters.includes(index) ? " on" : "")}
              onClick={() => { ops.zoneAdd("filters", index); onClose(); }}>{t("pivot.info.filters")}</button>
            <button className={"field-menu-btn" + (cfg.cols.includes(index) ? " on" : "")}
              onClick={() => { ops.zoneAdd("cols", index); onClose(); }}>{t("fieldMenu.colField")}</button>
            <button className={"field-menu-btn" + (cfg.rows.includes(index) ? " on" : "")}
              onClick={() => { ops.zoneAdd("rows", index); onClose(); }}>{t("fieldMenu.rowField")}</button>
          </div>
        </div>
      )}
      <div className="field-menu-section">
        <div className="field-menu-label">{t("fieldMenu.asValue")}</div>
        <div className="field-menu-grid">
          {PIVOT_AGGS.map((a) => {
            const active = cfg.values.some((x) => x.field === index && x.agg === a);
            const allowed = menuAggAllowed(a);
            return (
              <button key={a} className={"field-menu-btn" + (active ? " on" : "")} disabled={!allowed}
                title={allowed ? undefined : t("pivot.err.nonNumericFieldDisabled")}
                onClick={() => {
                  // 非数值列的非计数项是禁用的（menuAggAllowed），能点到说明引擎允许；
                  // 条目化（R6）：同字段同聚合再点一次=移除该条，不同聚合=追加一条
                  ops.toggleValueEntry(index, a);
                  onClose();
                }}>{AGG_LABEL[a]}</button>
            );
          })}
        </div>
      </div>
      {/* PV2-8 分组：数值列出参数表单（起点/步长/上限），日期列出档位（年/季/月）；已分组给摘要 + 清除 */}
      {allowGrouping && onAxis && (curGroup || groupingEligible) && (
        <div className="field-menu-section" data-testid="pivot-group-section">
          <div className="field-menu-label">{t("pivot.pv2.group")}</div>
          {curGroup ? (
            <div className="field-menu-grid">
              <span className="pivot-group-summary">
                {curGroup.kind === "numeric"
                  ? tf("pivot.pv2.groupSummaryNumeric", { start: curGroup.start ?? 0, end: curGroup.end ?? 0, interval: curGroup.interval ?? 0 })
                  : tf("pivot.pv2.groupSummaryDate", { by: t(`pivot.pv2.groupByLabel.${curGroup.by ?? "months"}` as MessageKey) })}
              </span>
              <button className="field-menu-btn danger" data-testid="pivot-group-clear"
                onClick={() => {
                  onChange((p) => ({ ...p, grouping: (p.grouping ?? []).filter((g) => g.field !== index) }));
                  onClose();
                }}>{t("pivot.pv2.groupClear")}</button>
            </div>
          ) : isDateCol ? (
            <div className="field-menu-grid">
              {GROUP_BY_KEYS.map(({ by, key }) => (
                <button key={by} className="field-menu-btn" data-testid={`pivot-group-${by}`}
                  onClick={() => {
                    onChange((p) => ({
                      ...p,
                      grouping: [...(p.grouping ?? []).filter((g) => g.field !== index), { field: index, kind: "date" as const, by }],
                    }));
                    onClose();
                  }}>{t(key)}</button>
              ))}
            </div>
          ) : groupFormOpen ? (
            <div className="pivot-group-form">
              <label>{t("pivot.pv2.groupStart")}<input type="number" step="any" data-testid="pivot-group-start"
                value={numParams.start}
                onChange={(e) => setNumParams((p) => ({ ...p, start: Number(e.target.value) }))} /></label>
              <label>{t("pivot.pv2.groupStep")}<input type="number" step="any" data-testid="pivot-group-step"
                value={numParams.interval}
                onChange={(e) => setNumParams((p) => ({ ...p, interval: Number(e.target.value) }))} /></label>
              <label>{t("pivot.pv2.groupEnd")}<input type="number" step="any" data-testid="pivot-group-end"
                value={numParams.end}
                onChange={(e) => setNumParams((p) => ({ ...p, end: Number(e.target.value) }))} /></label>
              <button className="field-menu-btn primary" data-testid="pivot-group-apply"
                onClick={() => {
                  if (!Number.isFinite(numParams.start) || !Number.isFinite(numParams.end) || !Number.isFinite(numParams.interval) || numParams.interval <= 0 || numParams.end < numParams.start) return;
                  onChange((p) => ({
                    ...p,
                    grouping: [...(p.grouping ?? []).filter((g) => g.field !== index), {
                      field: index, kind: "numeric" as const,
                      start: numParams.start, interval: numParams.interval, end: numParams.end,
                    }],
                  }));
                  onClose();
                }}>{t("pivot.pv2.groupOk")}</button>
            </div>
          ) : (
            <div className="field-menu-grid">
              <button className="field-menu-btn" data-testid="pivot-group-numeric-open"
                onClick={() => setGroupFormOpen(true)}>{t("pivot.pv2.groupNumeric")}</button>
            </div>
          )}
        </div>
      )}
      <div className="field-menu-section">
        <div className="field-menu-grid">
          <button className="field-menu-btn danger"
            onClick={() => { ops.clearField(index); onClose(); }}>{t("fieldMenu.clear")}</button>
        </div>
      </div>
    </Popover>
  );
}
