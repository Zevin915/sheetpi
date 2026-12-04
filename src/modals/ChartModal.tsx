import type { Dispatch, SetStateAction } from "react";
import { IconArrowsUpDown } from "@tabler/icons-react";
import type { ChartValueFormat } from "../charts";
import { ChartPreview } from "../ChartPreview";
import { CHART_PALETTES } from "../chartView";
import type { ChartField } from "../appHelpers";
import { ChartTypeGlyph, LegendPosGlyph } from "../ui/ChartTypeGlyph";
import { useT } from "../i18n";

export type ChartModalCtx = {
  chartAggregate: boolean;
  chartAxis2Decimals: number;
  chartAxis2Format: ChartValueFormat;
  chartAxisDecimals: number;
  chartAxisFormat: ChartValueFormat;
  chartAxisX: string;
  chartAxisY: string;
  chartAxisY2: string;
  chartBarDataLabels: boolean;
  chartBarLabelDecimals: number;
  chartBarLabelFormat: ChartValueFormat;
  chartBarLabelPos: "center" | "top";
  chartCategoryCol: number | null;
  chartComboSwap: boolean;
  chartDataLabelPos: "center" | "top";
  chartDataLabels: boolean;
  chartFields: ChartField[];
  chartGrouping: "clustered" | "stacked" | "percentStacked" | "standard";
  chartHorizontal: boolean;
  chartKind: "bar" | "line" | "pie" | "doughnut" | "area" | "combo" | "heatmap" | "bubble";
  chartLabelDecimals: number;
  chartLabelFormat: ChartValueFormat;
  chartLegend: "top" | "bottom" | "right" | "leftTop" | "rightTop" | "none";
  chartLegendBorder: boolean;
  chartLineDataLabels: boolean;
  chartLineLabelDecimals: number;
  chartLineLabelFormat: ChartValueFormat;
  chartLineLabelPos: "center" | "top";
  chartLinkFormat: boolean;
  chartPalette: string;
  chartPreviewModel: any;
  chartRangeText: string;
  chartSeparateSheet: boolean;
  chartSeriesLabels: string[];
  chartShowAxisTitles: boolean;
  chartShowAxisX: boolean;
  chartShowAxisXTitle: boolean;
  chartShowAxisY: boolean;
  chartShowAxisY2: boolean;
  chartShowAxisY2Title: boolean;
  chartShowAxisYTitle: boolean;
  chartSubtitle: string;
  chartTab: "data" | "labels" | "axes" | "legend";
  chartTitle: string;
  chartValueCols: number[];
  editingChartId: string | null;
  expandChartRange: () => void;
  insertChart: () => void;
  readChartFields: (text: string, sourceName?: string | undefined, autoSelect?: boolean) => boolean;
  setChartAggregate: Dispatch<SetStateAction<boolean>>;
  setChartAxis2Decimals: Dispatch<SetStateAction<number>>;
  setChartAxis2Format: Dispatch<SetStateAction<ChartValueFormat>>;
  setChartAxisDecimals: Dispatch<SetStateAction<number>>;
  setChartAxisFormat: Dispatch<SetStateAction<ChartValueFormat>>;
  setChartAxisX: Dispatch<SetStateAction<string>>;
  setChartAxisY: Dispatch<SetStateAction<string>>;
  setChartAxisY2: Dispatch<SetStateAction<string>>;
  setChartBarDataLabels: Dispatch<SetStateAction<boolean>>;
  setChartBarLabelDecimals: Dispatch<SetStateAction<number>>;
  setChartBarLabelFormat: Dispatch<SetStateAction<ChartValueFormat>>;
  setChartBarLabelPos: Dispatch<SetStateAction<"center" | "top">>;
  setChartCategoryCol: Dispatch<SetStateAction<number | null>>;
  setChartComboSwap: Dispatch<SetStateAction<boolean>>;
  setChartDataLabelPos: Dispatch<SetStateAction<"center" | "top">>;
  setChartDataLabels: Dispatch<SetStateAction<boolean>>;
  setChartGrouping: Dispatch<SetStateAction<"clustered" | "stacked" | "percentStacked" | "standard">>;
  setChartHorizontal: Dispatch<SetStateAction<boolean>>;
  setChartKind: Dispatch<SetStateAction<"bar" | "line" | "pie" | "doughnut" | "area" | "combo" | "heatmap" | "bubble">>;
  setChartLabelDecimals: Dispatch<SetStateAction<number>>;
  setChartLabelFormat: Dispatch<SetStateAction<ChartValueFormat>>;
  setChartLegend: Dispatch<SetStateAction<"top" | "bottom" | "right" | "leftTop" | "rightTop" | "none">>;
  setChartLegendBorder: Dispatch<SetStateAction<boolean>>;
  setChartLineDataLabels: Dispatch<SetStateAction<boolean>>;
  setChartLineLabelDecimals: Dispatch<SetStateAction<number>>;
  setChartLineLabelFormat: Dispatch<SetStateAction<ChartValueFormat>>;
  setChartLineLabelPos: Dispatch<SetStateAction<"center" | "top">>;
  setChartLinkFormat: Dispatch<SetStateAction<boolean>>;
  setChartPalette: Dispatch<SetStateAction<string>>;
  setChartRangeText: Dispatch<SetStateAction<string>>;
  setChartSeparateSheet: Dispatch<SetStateAction<boolean>>;
  setChartSeriesLabels: Dispatch<SetStateAction<string[]>>;
  setChartShowAxisTitles: Dispatch<SetStateAction<boolean>>;
  setChartShowAxisX: Dispatch<SetStateAction<boolean>>;
  setChartShowAxisXTitle: Dispatch<SetStateAction<boolean>>;
  setChartShowAxisY: Dispatch<SetStateAction<boolean>>;
  setChartShowAxisY2: Dispatch<SetStateAction<boolean>>;
  setChartShowAxisY2Title: Dispatch<SetStateAction<boolean>>;
  setChartShowAxisYTitle: Dispatch<SetStateAction<boolean>>;
  setChartSubtitle: Dispatch<SetStateAction<string>>;
  setChartTab: Dispatch<SetStateAction<"data" | "labels" | "axes" | "legend">>;
  setChartTitle: Dispatch<SetStateAction<string>>;
  setChartValueCols: Dispatch<SetStateAction<number[]>>;
  setEditingChartId: Dispatch<SetStateAction<string | null>>;
  setShowChart: Dispatch<SetStateAction<boolean>>;
  showToast: (msg: string) => void;
  toggleComboAxes: () => void;
};

export function ChartModal({ ctx }: { ctx: ChartModalCtx }) {
  const { t } = useT();
  const { chartAggregate, chartAxis2Decimals, chartAxis2Format, chartAxisDecimals, chartAxisFormat, chartAxisX, chartAxisY, chartAxisY2, chartBarDataLabels, chartBarLabelDecimals, chartBarLabelFormat, chartBarLabelPos, chartCategoryCol, chartComboSwap, chartDataLabelPos, chartDataLabels, chartFields, chartGrouping, chartHorizontal, chartKind, chartLabelDecimals, chartLabelFormat, chartLegend, chartLegendBorder, chartLineDataLabels, chartLineLabelDecimals, chartLineLabelFormat, chartLineLabelPos, chartLinkFormat, chartPalette, chartPreviewModel, chartRangeText, chartSeparateSheet, chartSeriesLabels, chartShowAxisTitles, chartShowAxisX, chartShowAxisXTitle, chartShowAxisY, chartShowAxisY2, chartShowAxisY2Title, chartShowAxisYTitle, chartSubtitle, chartTab, chartTitle, chartValueCols, editingChartId, expandChartRange, insertChart, readChartFields, setChartAggregate, setChartAxis2Decimals, setChartAxis2Format, setChartAxisDecimals, setChartAxisFormat, setChartAxisX, setChartAxisY, setChartAxisY2, setChartBarDataLabels, setChartBarLabelDecimals, setChartBarLabelFormat, setChartBarLabelPos, setChartCategoryCol, setChartComboSwap, setChartDataLabelPos, setChartDataLabels, setChartGrouping, setChartHorizontal, setChartKind, setChartLabelDecimals, setChartLabelFormat, setChartLegend, setChartLegendBorder, setChartLineDataLabels, setChartLineLabelDecimals, setChartLineLabelFormat, setChartLineLabelPos, setChartLinkFormat, setChartPalette, setChartRangeText, setChartSeparateSheet, setChartSeriesLabels, setChartShowAxisTitles, setChartShowAxisX, setChartShowAxisXTitle, setChartShowAxisY, setChartShowAxisY2, setChartShowAxisY2Title, setChartShowAxisYTitle, setChartSubtitle, setChartTab, setChartTitle, setChartValueCols, setEditingChartId, setShowChart, showToast, toggleComboAxes } = ctx;
  return (
        <div className="modal-mask" onClick={() => { setShowChart(false); setEditingChartId(null); }}>
          <div className="modal chart-modal chart-modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">{editingChartId ? t("chartModal.edit") : t("chartModal.insert")}</div>
            <div className="modal-hint">先确认数据范围，再手动选择分类轴（单选）和数值系列（可多选）；右侧实时预览。首行文本自动作为系列名。</div>
            <div className="chart-config-layout">
              <div className="chart-config-left">
                <input id="chart-title-input" className="input chart-title-input" value={chartTitle}
                  onChange={(e) => setChartTitle(e.target.value)} placeholder={t("chartModal.title")} />
                <input className="input chart-title-input chart-subtitle-input" value={chartSubtitle}
                  onChange={(e) => setChartSubtitle(e.target.value)} placeholder={t("chartModal.subtitle")} />

                <div className="chart-kind-grid compact">
                  {([
                    ["bar", t("chartType.bar"), false],
                    ["line", t("chartType.line"), false],
                    ["pie", t("chartType.pie"), false],
                    ["doughnut", t("chartType.doughnut"), false],
                    ["area", t("chartType.area"), false],
                    ["heatmap", t("chartType.heatmap"), false],
                    ["bubble", t("chartType.bubble2"), false],
                    ["combo", t("chartType.combo"), false],
                  ] as const).map(([k, label, h]) => (
                    <button key={label}
                      className={"chart-kind-btn" + (chartKind === k ? " on" : "")}
                      title={label} aria-label={label}
                      onClick={() => {
                        setChartKind(k);
                        if (k !== "bar") setChartHorizontal(false);
                        if (k === "combo") {
                          if (chartValueCols.length > 2) {
                            setChartValueCols(chartValueCols.slice(0, 2));
                            showToast(t("chartModal.comboMax2Kept"));
                          }
                          setChartComboSwap(false);
                        }
                        setChartGrouping(k === "line" ? "standard" : "clustered");
                      }}><ChartTypeGlyph kind={k} horizontal={h} /></button>
                  ))}
                </div>
                <div className="chart-option-row chart-grouping-row">
                  {chartKind === "bar" || chartKind === "line" || chartKind === "area" || chartKind === "combo" ? (
                    <>
                      <span className="chart-option-label">排列方式：</span>
                      {([["clustered", t("chartModal.stackGroup")], ["stacked", t("chartModal.stackStacked")], ["percentStacked", t("chartModal.stackPercent")]] as const).map(([g, label]) => (
                        <button key={g} className={"seg-btn" + (chartGrouping === g ? " on" : "")}
                          onClick={() => setChartGrouping(g)}>{label}</button>
                      ))}
                      {chartKind === "bar" && (
                        <label className="chart-check inline">
                          <input type="checkbox" checked={chartHorizontal} onChange={(e) => setChartHorizontal(e.target.checked)} />
                          横向
                        </label>
                      )}
                    </>
                  ) : <span className="chart-field-hint">圆环图 / 热力图 / 气泡图无分组排列</span>}
                </div>

                <div className="chart-tabs">
                  {([["data", t("chartTab.data")], ["labels", t("chartTab.labels")], ["axes", t("chartTab.axis")], ["legend", t("chartTab.legend")]] as const).map(([k, label]) => (
                    <button key={k} role="tab" aria-selected={chartTab === k}
                      className={"chart-tab" + (chartTab === k ? " on" : "")} onClick={() => setChartTab(k)}>{label}</button>
                  ))}
                </div>

                <div className="chart-scroll-body">
                {chartTab === "data" && (
                  <div className="chart-tab-panel">
                    <div className="chart-option-card">
                      <div className="chart-card-title">数据范围</div>
                      <div className="chart-range-row">
                        <input className="input" value={chartRangeText} onChange={(e) => setChartRangeText(e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") readChartFields(chartRangeText); }} placeholder="A1:C10" />
                        <button className="seg-btn" onClick={() => readChartFields(chartRangeText)}>读取</button>
                        <button className="seg-btn" title={t("chartModal.expandToRange")} onClick={expandChartRange}>扩展</button>
                      </div>
                      <div className="chart-option-row">
                        <label className="chart-check inline">
                          <input type="checkbox" checked={chartAggregate} disabled={chartCategoryCol == null}
                            onChange={(e) => setChartAggregate(e.target.checked)} />
                          重复分类聚合
                        </label>
                        <label className="chart-check inline">
                          <input type="checkbox" checked={chartSeparateSheet} onChange={(e) => setChartSeparateSheet(e.target.checked)} />
                          放入单独 Sheet
                        </label>
                      </div>
                    </div>
                    <div className="chart-option-card">
                      <div className="chart-card-title">分类轴（单选）</div>
                      <div className="chart-field-chips">
                        {chartFields.length === 0 && <span className="assign-empty">先读取数据范围</span>}
                        {chartFields.map((f, i) => (
                          <button key={i} className={"chart-field-chip" + (f.numeric ? " num" : " txt") + (chartCategoryCol === i ? " on" : "")}
                            title={f.name}
                            onClick={() => { setChartCategoryCol(i); setChartValueCols((p) => p.filter((x) => x !== i)); }}>
                            {f.name}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="chart-option-card">
                      <div className="chart-card-title">数值系列（可多选）</div>
                      <div className="chart-field-chips">
                        {chartFields.map((f, i) => (
                          <button key={i} className={"chart-field-chip" + (f.numeric ? " num" : " txt") + (chartValueCols.includes(i) ? " on" : "")}
                            title={f.name}
                            onClick={() => {
                              if (chartKind === "combo" && !chartValueCols.includes(i) && chartValueCols.length >= 2) {
                                showToast(t("chartModal.comboMax2"));
                                return;
                              }
                              if (!chartFields[i]?.numeric) setChartAggregate(true);
                              setChartValueCols(chartValueCols.includes(i)
                                ? chartValueCols.filter((x) => x !== i)
                                : [...chartValueCols, i].sort((a, b) => a - b));
                            }}>
                            {f.name}
                          </button>
                        ))}
                      </div>
                      <div className="chart-field-hint">虚线框为数值字段；圆环图只取第一个系列。</div>
                      {chartKind === "bubble" && <div className="chart-field-hint">气泡图：第一个数值字段作 Y 轴，第二个数值字段作气泡大小。</div>}
                      <div className="chart-field-type-legend">
                        <span className="type-dot txt" /> 文本型（默认计数）
                        <span className="type-dot num" /> 数值型（默认求和）
                      </div>
                    </div>
                    {chartKind === "combo" && (
                      <div className="chart-option-card">
                        <div className="chart-card-title">组合图主次轴</div>
                        {chartValueCols.length < 2 ? (
                          <span className="assign-empty">请选择 2 个数值系列：主轴柱状，次轴折线</span>
                        ) : (
                          <div className="chart-combo-summary">
                            <div className="chart-combo-lines">
                              <span className="chart-combo-label">主轴：</span>
                              <span className="chart-combo-value">{chartFields[chartComboSwap ? chartValueCols[1] : chartValueCols[0]]?.name ?? t("chartModal.series1")}（柱状）</span>
                              <span className="chart-combo-label">次轴：</span>
                              <span className="chart-combo-value">{chartFields[chartComboSwap ? chartValueCols[0] : chartValueCols[1]]?.name ?? t("chartModal.series2")}（折线）</span>
                            </div>
                            <button className="chart-swap-btn" title={t("chartModal.swapAxis")} aria-label={t("chartModal.swapAxis")}
                              onClick={toggleComboAxes}>
                              <IconArrowsUpDown size={16} />
                            </button>
                          </div>
                        )}
                        <div className="chart-field-hint">组合图最多 2 个数值系列；主轴固定柱状，次轴固定折线。</div>
                      </div>
                    )}
                  </div>
                )}

                {chartTab === "labels" && (
                  <div className="chart-tab-panel">
                    {chartKind === "combo" ? (
                      <>
                        <div className="chart-option-card">
                          <div className="chart-card-title">柱状系列标签</div>
                          <label className="chart-check">
                            <input type="checkbox" checked={chartBarDataLabels} onChange={(e) => setChartBarDataLabels(e.target.checked)} />
                            显示柱状数据标签
                          </label>
                          <div className="chart-compact-row">
                            <span className="chart-option-label">位置</span>
                            {([["center", t("chartModal.center")], ["top", t("chartModal.top")]] as const).map(([k, label]) => (
                              <button key={k} className={"seg-btn" + (chartBarLabelPos === k ? " on" : "")} onClick={() => setChartBarLabelPos(k)}>{label}</button>
                            ))}
                          </div>
                          <div className="chart-compact-row">
                            <span className="chart-option-label">格式</span>
                            <select className="unit-select" value={chartBarLabelFormat} onChange={(e) => setChartBarLabelFormat(e.target.value as ChartValueFormat)}>
                              <option value="raw">原值</option><option value="wan">万</option><option value="yi">亿</option><option value="percent">百分比</option>
                            </select>
                            <span className="chart-option-label">小数</span>
                            <input className="input chart-num-input" type="number" min={0} max={4} value={chartBarLabelDecimals}
                              onChange={(e) => setChartBarLabelDecimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                          </div>
                        </div>
                        <div className="chart-option-card">
                          <div className="chart-card-title">折线系列标签</div>
                          <label className="chart-check">
                            <input type="checkbox" checked={chartLineDataLabels} onChange={(e) => setChartLineDataLabels(e.target.checked)} />
                            显示折线数据标签
                          </label>
                          <div className="chart-compact-row">
                            <span className="chart-option-label">位置</span>
                            {([["center", t("chartModal.center")], ["top", t("chartModal.top")]] as const).map(([k, label]) => (
                              <button key={k} className={"seg-btn" + (chartLineLabelPos === k ? " on" : "")} onClick={() => setChartLineLabelPos(k)}>{label}</button>
                            ))}
                          </div>
                          <div className="chart-compact-row">
                            <span className="chart-option-label">格式</span>
                            <select className="unit-select" value={chartLineLabelFormat} onChange={(e) => setChartLineLabelFormat(e.target.value as ChartValueFormat)}>
                              <option value="raw">原值</option><option value="wan">万</option><option value="yi">亿</option><option value="percent">百分比</option>
                            </select>
                            <span className="chart-option-label">小数</span>
                            <input className="input chart-num-input" type="number" min={0} max={4} value={chartLineLabelDecimals}
                              onChange={(e) => setChartLineLabelDecimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                          </div>
                        </div>
                        <div className="chart-field-hint" style={{ marginTop: 0 }}>组合图的柱状与折线标签分别生效。</div>
                      </>
                    ) : (
                    <div className="chart-option-card">
                      <div className="chart-card-title">数据标签</div>
                    <label className="chart-check">
                      <input type="checkbox" checked={chartDataLabels} onChange={(e) => setChartDataLabels(e.target.checked)} />
                      显示数据标签
                    </label>
                    <div className="chart-compact-row">
                      <span className="chart-option-label">位置</span>
                      {([["center", t("chartModal.center")], ["top", t("chartModal.top")]] as const).map(([k, label]) => (
                        <button key={k} className={"seg-btn" + (chartDataLabelPos === k ? " on" : "")} onClick={() => setChartDataLabelPos(k)}>{label}</button>
                      ))}
                    </div>
                    <div className="chart-compact-row">
                      <span className="chart-option-label">格式</span>
                      <select className="unit-select" value={chartLabelFormat} onChange={(e) => setChartLabelFormat(e.target.value as ChartValueFormat)}>
                        <option value="raw">原值</option><option value="wan">万</option><option value="yi">亿</option><option value="percent">百分比</option>
                      </select>
                      <span className="chart-option-label">小数</span>
                      <input className="input chart-num-input" type="number" min={0} max={4} value={chartLabelDecimals}
                        onChange={(e) => setChartLabelDecimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                    </div>
                    </div>
                    )}
                    {chartPreviewModel?.series?.length > 0 && (
                      <div className="chart-option-card">
                        <div className="chart-card-title">图例标签</div>
                        {chartPreviewModel.series.map((s: any, i: number) => (
                          <div className="chart-labeled-row" key={i}>
                            <span title={s.name || `系列${i + 1}`}>{s.name || `系列${i + 1}`}</span>
                            <input className="input" value={chartSeriesLabels[i] ?? s.name ?? ""}
                              placeholder={s.name ?? `系列${i + 1}`}
                              onChange={(e) => setChartSeriesLabels((prev) => {
                                const next = [...prev];
                                next[i] = e.target.value;
                                return next;
                              })} />
                          </div>
                        ))}
                        <div className="chart-field-hint">修改后图例和悬停提示同步显示。</div>
                      </div>
                    )}
                  </div>
                )}

                {chartTab === "axes" && (
                  <div className="chart-tab-panel">
                    <div className="chart-option-card">
                      <div className="chart-card-title">轴标题</div>
                      <label className="chart-check">
                        <input type="checkbox" checked={chartShowAxisTitles} onChange={(e) => setChartShowAxisTitles(e.target.checked)} />
                        显示轴标题
                      </label>
                    <div className="chart-labeled-row">
                      <span>横轴标题</span>
                      <input className="input" value={chartAxisX} onChange={(e) => setChartAxisX(e.target.value)} placeholder="可选" />
                      <label className="chart-axis-title-check" title="显示横轴标题">
                        <input type="checkbox" checked={chartShowAxisXTitle} onChange={(e) => setChartShowAxisXTitle(e.target.checked)} />
                      </label>
                    </div>
                    <div className="chart-labeled-row">
                      <span>纵轴（左）标题</span>
                      <input className="input" value={chartAxisY} onChange={(e) => setChartAxisY(e.target.value)} placeholder="可选" />
                      <label className="chart-axis-title-check" title="显示纵轴（左）标题">
                        <input type="checkbox" checked={chartShowAxisYTitle} onChange={(e) => setChartShowAxisYTitle(e.target.checked)} />
                      </label>
                    </div>
                    {chartKind === "combo" && (
                      <div className="chart-labeled-row">
                        <span>纵轴（右）标题</span>
                        <input className="input" value={chartAxisY2} onChange={(e) => setChartAxisY2(e.target.value)} placeholder="可选，次坐标轴" />
                        <label className="chart-axis-title-check" title="显示纵轴（右）标题">
                          <input type="checkbox" checked={chartShowAxisY2Title} onChange={(e) => setChartShowAxisY2Title(e.target.checked)} />
                        </label>
                      </div>
                    )}
                    </div>
                    <div className="chart-option-card">
                      <div className="chart-card-title">刻度与数值</div>
                    <label className="chart-check">
                      <input type="checkbox" checked={chartLinkFormat} onChange={(e) => setChartLinkFormat(e.target.checked)} />
                      刻度单位与标签单位一致
                    </label>
                    <div className="chart-format-row">
                      <span>纵轴</span>
                      <select className="unit-select" disabled={chartLinkFormat}
                        value={chartLinkFormat ? (chartKind === "combo" ? chartBarLabelFormat : chartLabelFormat) : chartAxisFormat}
                        onChange={(e) => setChartAxisFormat(e.target.value as ChartValueFormat)}>
                        <option value="raw">原值</option><option value="wan">万</option><option value="yi">亿</option><option value="percent">百分比</option>
                      </select>
                      <span className="chart-format-unit">小数</span>
                      <input className="input chart-num-input" type="number" min={0} max={4} value={chartAxisDecimals}
                        onChange={(e) => setChartAxisDecimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                    </div>
                    {chartKind === "combo" && (
                      <div className="chart-field-hint" style={{ marginTop: 0 }}>主轴/次轴在「数据 → 组合图主次轴」中切换。</div>
                    )}
                    {chartKind === "combo" && chartValueCols.length > 1 && (
                      <div className="chart-format-row">
                        <span>右轴</span>
                        <select className="unit-select" disabled={chartLinkFormat}
                          value={chartLinkFormat ? (chartKind === "combo" ? chartLineLabelFormat : chartLabelFormat) : chartAxis2Format}
                          onChange={(e) => setChartAxis2Format(e.target.value as ChartValueFormat)}>
                          <option value="raw">原值</option><option value="wan">万</option><option value="yi">亿</option><option value="percent">百分比</option>
                        </select>
                        <span className="chart-format-unit">小数</span>
                        <input className="input chart-num-input" type="number" min={0} max={4} value={chartAxis2Decimals}
                          onChange={(e) => setChartAxis2Decimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                      </div>
                    )}
                    <div className="chart-compact-row chart-scale-row">
                      <span className="chart-option-label">显示刻度</span>
                      <label className="chart-check inline">
                        <input type="checkbox" checked={chartShowAxisX} onChange={(e) => setChartShowAxisX(e.target.checked)} />
                        横轴
                      </label>
                      <label className="chart-check inline">
                        <input type="checkbox" checked={chartShowAxisY} onChange={(e) => setChartShowAxisY(e.target.checked)} />
                        纵轴
                      </label>
                      {chartKind === "combo" && chartValueCols.length > 1 && (
                        <label className="chart-check inline">
                          <input type="checkbox" checked={chartShowAxisY2} onChange={(e) => setChartShowAxisY2(e.target.checked)} />
                          右轴
                        </label>
                      )}
                    </div>
                    <div className="chart-field-hint">轴标题居中，坐标轴默认加粗。{chartLinkFormat ? " 刻度单位跟随标签单位。" : ""}</div>
                    </div>
                  </div>
                )}

                {chartTab === "legend" && (
                  <div className="chart-tab-panel">
                    {chartKind === "heatmap" && <div className="chart-field-hint" style={{ marginTop: 0 }}>热力图用底部色阶表示数值，图例位置不适用。</div>}
                    {chartKind === "bubble" && <div className="chart-field-hint" style={{ marginTop: 0 }}>气泡图为单系列，图例自动隐藏。</div>}
                    <div className="chart-option-card">
                      <div className="chart-card-title">图例位置</div>
                    <div className="legend-pos-grid">
                      {([["top", "上（图表外）"], ["bottom", "下（图表外）"], ["right", "右（图表外）"], ["leftTop", "左上（图表内）"], ["rightTop", "右上（图表内）"], ["none", "不显示"]] as const).map(([k, label]) => (
                        <button key={k} className={"legend-pos-btn" + (chartLegend === k ? " on" : "")}
                          title={label} aria-label={label} onClick={() => setChartLegend(k)}>
                          <LegendPosGlyph pos={k} />
                        </button>
                      ))}
                    </div>
                    <div className="chart-field-hint">上/下/右在图表外；左上/右上在图表内。</div>
                    <label className="chart-check">
                      <input type="checkbox" checked={chartLegendBorder} onChange={(e) => setChartLegendBorder(e.target.checked)} />
                      显示图例边框
                    </label>
                    </div>
                    <div className="chart-option-card">
                      <div className="chart-card-title">配色</div>
                      <div className="chart-palette-grid">
                        {Object.entries(CHART_PALETTES).map(([k, colors]) => (
                          <button key={k} className={"chart-palette-item" + (chartPalette === k ? " on" : "")}
                            onClick={() => setChartPalette(k as any)}>
                            <span className="chart-palette-swatch" style={{ background: `linear-gradient(90deg, ${colors[0]} 0 34%, ${colors[1] ?? colors[0]} 34% 67%, ${colors[2] ?? colors[0]} 67%)` }} />
                            <span>{({ office: "办公", warm: "暖色", cool: "冷色", mono: "黑白" } as any)[k]}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                </div>
              </div>
              <div className="chart-config-right">
                <div className="field-cloud-title">实时预览</div>
                <ChartPreview model={chartPreviewModel} />
                <div className="chart-field-hint">保存时写入 Excel 原生图表；导入图表也可按此修改。</div>
              </div>
            </div>
            <div className="modal-actions">
              <button onClick={() => { setShowChart(false); setEditingChartId(null); }}>取消</button>
              <button className="primary" onClick={insertChart}>{editingChartId ? "保存图表" : t("chartModal.insert")}</button>
            </div>
          </div>
        </div>
  );
}
