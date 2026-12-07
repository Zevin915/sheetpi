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
  const { t, tf } = useT();
  const { chartAggregate, chartAxis2Decimals, chartAxis2Format, chartAxisDecimals, chartAxisFormat, chartAxisX, chartAxisY, chartAxisY2, chartBarDataLabels, chartBarLabelDecimals, chartBarLabelFormat, chartBarLabelPos, chartCategoryCol, chartComboSwap, chartDataLabelPos, chartDataLabels, chartFields, chartGrouping, chartHorizontal, chartKind, chartLabelDecimals, chartLabelFormat, chartLegend, chartLegendBorder, chartLineDataLabels, chartLineLabelDecimals, chartLineLabelFormat, chartLineLabelPos, chartLinkFormat, chartPalette, chartPreviewModel, chartRangeText, chartSeparateSheet, chartSeriesLabels, chartShowAxisTitles, chartShowAxisX, chartShowAxisXTitle, chartShowAxisY, chartShowAxisY2, chartShowAxisY2Title, chartShowAxisYTitle, chartSubtitle, chartTab, chartTitle, chartValueCols, editingChartId, expandChartRange, insertChart, readChartFields, setChartAggregate, setChartAxis2Decimals, setChartAxis2Format, setChartAxisDecimals, setChartAxisFormat, setChartAxisX, setChartAxisY, setChartAxisY2, setChartBarDataLabels, setChartBarLabelDecimals, setChartBarLabelFormat, setChartBarLabelPos, setChartCategoryCol, setChartComboSwap, setChartDataLabelPos, setChartDataLabels, setChartGrouping, setChartHorizontal, setChartKind, setChartLabelDecimals, setChartLabelFormat, setChartLegend, setChartLegendBorder, setChartLineDataLabels, setChartLineLabelDecimals, setChartLineLabelFormat, setChartLineLabelPos, setChartLinkFormat, setChartPalette, setChartRangeText, setChartSeparateSheet, setChartSeriesLabels, setChartShowAxisTitles, setChartShowAxisX, setChartShowAxisXTitle, setChartShowAxisY, setChartShowAxisY2, setChartShowAxisY2Title, setChartShowAxisYTitle, setChartSubtitle, setChartTab, setChartTitle, setChartValueCols, setEditingChartId, setShowChart, showToast, toggleComboAxes } = ctx;
  return (
        <div className="modal-mask" onClick={() => { setShowChart(false); setEditingChartId(null); }}>
          <div className="modal chart-modal chart-modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">{editingChartId ? t("chartModal.edit") : t("chartModal.insert")}</div>
            <div className="modal-hint">{t("cm.hint")}</div>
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
                      <span className="chart-option-label">{t("cm.arrangement")}</span>
                      {([["clustered", t("chartModal.stackGroup")], ["stacked", t("chartModal.stackStacked")], ["percentStacked", t("chartModal.stackPercent")]] as const).map(([g, label]) => (
                        <button key={g} className={"seg-btn" + (chartGrouping === g ? " on" : "")}
                          onClick={() => setChartGrouping(g)}>{label}</button>
                      ))}
                      {chartKind === "bar" && (
                        <label className="chart-check inline">
                          <input type="checkbox" checked={chartHorizontal} onChange={(e) => setChartHorizontal(e.target.checked)} />
                          {t("cm.horizontal")}
                        </label>
                      )}
                    </>
                  ) : <span className="chart-field-hint">{t("cm.noGrouping")}</span>}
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
                      <div className="chart-card-title">{t("cm.dataRange")}</div>
                      <div className="chart-range-row">
                        <input className="input" value={chartRangeText} onChange={(e) => setChartRangeText(e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") readChartFields(chartRangeText); }} placeholder="A1:C10" />
                        <button className="seg-btn" onClick={() => readChartFields(chartRangeText)}>{t("cm.read")}</button>
                        <button className="seg-btn" title={t("chartModal.expandToRange")} onClick={expandChartRange}>{t("cm.expand")}</button>
                      </div>
                      <div className="chart-option-row">
                        <label className="chart-check inline">
                          <input type="checkbox" checked={chartAggregate} disabled={chartCategoryCol == null}
                            onChange={(e) => setChartAggregate(e.target.checked)} />
                          {t("cm.dupAggregate")}
                        </label>
                        <label className="chart-check inline">
                          <input type="checkbox" checked={chartSeparateSheet} onChange={(e) => setChartSeparateSheet(e.target.checked)} />
                          {t("cm.separateSheet")}
                        </label>
                      </div>
                    </div>
                    <div className="chart-option-card">
                      <div className="chart-card-title">{t("cm.categoryAxis")}</div>
                      <div className="chart-field-chips">
                        {chartFields.length === 0 && <span className="assign-empty">{t("cm.readFirst")}</span>}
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
                      <div className="chart-card-title">{t("cm.valueSeries")}</div>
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
                      <div className="chart-field-hint">{t("cm.dashedHint")}</div>
                      {chartKind === "bubble" && <div className="chart-field-hint">{t("cm.bubbleHint")}</div>}
                      <div className="chart-field-type-legend">
                        <span className="type-dot txt" /> {t("cm.textDefault")}
                        <span className="type-dot num" /> {t("cm.numDefault")}
                      </div>
                    </div>
                    {chartKind === "combo" && (
                      <div className="chart-option-card">
                        <div className="chart-card-title">{t("cm.comboAxes")}</div>
                        {chartValueCols.length < 2 ? (
                          <span className="assign-empty">{t("cm.comboPick2")}</span>
                        ) : (
                          <div className="chart-combo-summary">
                            <div className="chart-combo-lines">
                              <span className="chart-combo-label">{t("cm.primary")}</span>
                              <span className="chart-combo-value">{chartFields[chartComboSwap ? chartValueCols[1] : chartValueCols[0]]?.name ?? t("chartModal.series1")}{t("chartModal.comboBar")}</span>
                              <span className="chart-combo-label">{t("cm.secondary")}</span>
                              <span className="chart-combo-value">{chartFields[chartComboSwap ? chartValueCols[0] : chartValueCols[1]]?.name ?? t("chartModal.series2")}{t("chartModal.comboLine")}</span>
                            </div>
                            <button className="chart-swap-btn" title={t("chartModal.swapAxis")} aria-label={t("chartModal.swapAxis")}
                              onClick={toggleComboAxes}>
                              <IconArrowsUpDown size={16} />
                            </button>
                          </div>
                        )}
                        <div className="chart-field-hint">{t("cm.comboHint")}</div>
                      </div>
                    )}
                  </div>
                )}

                {chartTab === "labels" && (
                  <div className="chart-tab-panel">
                    {chartKind === "combo" ? (
                      <>
                        <div className="chart-option-card">
                          <div className="chart-card-title">{t("cm.barLabels")}</div>
                          <label className="chart-check">
                            <input type="checkbox" checked={chartBarDataLabels} onChange={(e) => setChartBarDataLabels(e.target.checked)} />
                            {t("cm.showBarLabels")}
                          </label>
                          <div className="chart-compact-row">
                            <span className="chart-option-label">{t("cm.position")}</span>
                            {([["center", t("chartModal.center")], ["top", t("chartModal.top")]] as const).map(([k, label]) => (
                              <button key={k} className={"seg-btn" + (chartBarLabelPos === k ? " on" : "")} onClick={() => setChartBarLabelPos(k)}>{label}</button>
                            ))}
                          </div>
                          <div className="chart-compact-row">
                            <span className="chart-option-label">{t("cm.format")}</span>
                            <select className="unit-select" value={chartBarLabelFormat} onChange={(e) => setChartBarLabelFormat(e.target.value as ChartValueFormat)}>
                              <option value="raw">{t("cm.raw")}</option><option value="wan">{t("cm.wan")}</option><option value="yi">{t("cm.yi")}</option><option value="percent">{t("cm.percent")}</option>
                            </select>
                            <span className="chart-option-label">{t("cm.decimals")}</span>
                            <input className="input chart-num-input" type="number" min={0} max={4} value={chartBarLabelDecimals}
                              onChange={(e) => setChartBarLabelDecimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                          </div>
                        </div>
                        <div className="chart-option-card">
                          <div className="chart-card-title">{t("cm.lineLabels")}</div>
                          <label className="chart-check">
                            <input type="checkbox" checked={chartLineDataLabels} onChange={(e) => setChartLineDataLabels(e.target.checked)} />
                            {t("cm.showLineLabels")}
                          </label>
                          <div className="chart-compact-row">
                            <span className="chart-option-label">{t("cm.position")}</span>
                            {([["center", t("chartModal.center")], ["top", t("chartModal.top")]] as const).map(([k, label]) => (
                              <button key={k} className={"seg-btn" + (chartLineLabelPos === k ? " on" : "")} onClick={() => setChartLineLabelPos(k)}>{label}</button>
                            ))}
                          </div>
                          <div className="chart-compact-row">
                            <span className="chart-option-label">{t("cm.format")}</span>
                            <select className="unit-select" value={chartLineLabelFormat} onChange={(e) => setChartLineLabelFormat(e.target.value as ChartValueFormat)}>
                              <option value="raw">{t("cm.raw")}</option><option value="wan">{t("cm.wan")}</option><option value="yi">{t("cm.yi")}</option><option value="percent">{t("cm.percent")}</option>
                            </select>
                            <span className="chart-option-label">{t("cm.decimals")}</span>
                            <input className="input chart-num-input" type="number" min={0} max={4} value={chartLineLabelDecimals}
                              onChange={(e) => setChartLineLabelDecimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                          </div>
                        </div>
                        <div className="chart-field-hint" style={{ marginTop: 0 }}>{t("cm.comboLabelsHint")}</div>
                      </>
                    ) : (
                    <div className="chart-option-card">
                      <div className="chart-card-title">{t("cm.dataLabels")}</div>
                    <label className="chart-check">
                      <input type="checkbox" checked={chartDataLabels} onChange={(e) => setChartDataLabels(e.target.checked)} />
                      {t("cm.showDataLabels")}
                    </label>
                    <div className="chart-compact-row">
                      <span className="chart-option-label">{t("cm.position")}</span>
                      {([["center", t("chartModal.center")], ["top", t("chartModal.top")]] as const).map(([k, label]) => (
                        <button key={k} className={"seg-btn" + (chartDataLabelPos === k ? " on" : "")} onClick={() => setChartDataLabelPos(k)}>{label}</button>
                      ))}
                    </div>
                    <div className="chart-compact-row">
                      <span className="chart-option-label">{t("cm.format")}</span>
                      <select className="unit-select" value={chartLabelFormat} onChange={(e) => setChartLabelFormat(e.target.value as ChartValueFormat)}>
                        <option value="raw">{t("cm.raw")}</option><option value="wan">{t("cm.wan")}</option><option value="yi">{t("cm.yi")}</option><option value="percent">{t("cm.percent")}</option>
                      </select>
                      <span className="chart-option-label">{t("cm.decimals")}</span>
                      <input className="input chart-num-input" type="number" min={0} max={4} value={chartLabelDecimals}
                        onChange={(e) => setChartLabelDecimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                    </div>
                    </div>
                    )}
                    {chartPreviewModel?.series?.length > 0 && (
                      <div className="chart-option-card">
                        <div className="chart-card-title">{t("cm.legendLabels")}</div>
                        {chartPreviewModel.series.map((s: any, i: number) => (
                          <div className="chart-labeled-row" key={i}>
                            <span title={s.name || tf("cm.seriesN", { n: i + 1 })}>{s.name || tf("cm.seriesN", { n: i + 1 })}</span>
                            <input className="input" value={chartSeriesLabels[i] ?? s.name ?? ""}
                              placeholder={s.name ?? tf("cm.seriesN", { n: i + 1 })}
                              onChange={(e) => setChartSeriesLabels((prev) => {
                                const next = [...prev];
                                next[i] = e.target.value;
                                return next;
                              })} />
                          </div>
                        ))}
                        <div className="chart-field-hint">{t("cm.legendLabelHint")}</div>
                      </div>
                    )}
                  </div>
                )}

                {chartTab === "axes" && (
                  <div className="chart-tab-panel">
                    <div className="chart-option-card">
                      <div className="chart-card-title">{t("cm.axisTitles")}</div>
                      <label className="chart-check">
                        <input type="checkbox" checked={chartShowAxisTitles} onChange={(e) => setChartShowAxisTitles(e.target.checked)} />
                        {t("cm.showAxisTitles")}
                      </label>
                    <div className="chart-labeled-row">
                      <span>{t("cm.xTitle")}</span>
                      <input className="input" value={chartAxisX} onChange={(e) => setChartAxisX(e.target.value)} placeholder={t("cm.optional")} />
                      <label className="chart-axis-title-check" title={t("cm.showXTitle")}>
                        <input type="checkbox" checked={chartShowAxisXTitle} onChange={(e) => setChartShowAxisXTitle(e.target.checked)} />
                      </label>
                    </div>
                    <div className="chart-labeled-row">
                      <span>{t("cm.yTitle")}</span>
                      <input className="input" value={chartAxisY} onChange={(e) => setChartAxisY(e.target.value)} placeholder={t("cm.optional")} />
                      <label className="chart-axis-title-check" title={t("cm.showYTitle")}>
                        <input type="checkbox" checked={chartShowAxisYTitle} onChange={(e) => setChartShowAxisYTitle(e.target.checked)} />
                      </label>
                    </div>
                    {chartKind === "combo" && (
                      <div className="chart-labeled-row">
                        <span>{t("cm.y2Title")}</span>
                        <input className="input" value={chartAxisY2} onChange={(e) => setChartAxisY2(e.target.value)} placeholder={t("cm.optionalSecondary")} />
                        <label className="chart-axis-title-check" title={t("cm.showY2Title")}>
                          <input type="checkbox" checked={chartShowAxisY2Title} onChange={(e) => setChartShowAxisY2Title(e.target.checked)} />
                        </label>
                      </div>
                    )}
                    </div>
                    <div className="chart-option-card">
                      <div className="chart-card-title">{t("cm.ticks")}</div>
                    <label className="chart-check">
                      <input type="checkbox" checked={chartLinkFormat} onChange={(e) => setChartLinkFormat(e.target.checked)} />
                      {t("cm.ticksFollowLabels")}
                    </label>
                    <div className="chart-format-row">
                      <span>{t("cm.yAxis")}</span>
                      <select className="unit-select" disabled={chartLinkFormat}
                        value={chartLinkFormat ? (chartKind === "combo" ? chartBarLabelFormat : chartLabelFormat) : chartAxisFormat}
                        onChange={(e) => setChartAxisFormat(e.target.value as ChartValueFormat)}>
                        <option value="raw">{t("cm.raw")}</option><option value="wan">{t("cm.wan")}</option><option value="yi">{t("cm.yi")}</option><option value="percent">{t("cm.percent")}</option>
                      </select>
                      <span className="chart-format-unit">{t("cm.decimals")}</span>
                      <input className="input chart-num-input" type="number" min={0} max={4} value={chartAxisDecimals}
                        onChange={(e) => setChartAxisDecimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                    </div>
                    {chartKind === "combo" && (
                      <div className="chart-field-hint" style={{ marginTop: 0 }}>{t("cm.comboAxisHint")}</div>
                    )}
                    {chartKind === "combo" && chartValueCols.length > 1 && (
                      <div className="chart-format-row">
                        <span>{t("cm.rightAxis")}</span>
                        <select className="unit-select" disabled={chartLinkFormat}
                          value={chartLinkFormat ? (chartKind === "combo" ? chartLineLabelFormat : chartLabelFormat) : chartAxis2Format}
                          onChange={(e) => setChartAxis2Format(e.target.value as ChartValueFormat)}>
                          <option value="raw">{t("cm.raw")}</option><option value="wan">{t("cm.wan")}</option><option value="yi">{t("cm.yi")}</option><option value="percent">{t("cm.percent")}</option>
                        </select>
                        <span className="chart-format-unit">{t("cm.decimals")}</span>
                        <input className="input chart-num-input" type="number" min={0} max={4} value={chartAxis2Decimals}
                          onChange={(e) => setChartAxis2Decimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                      </div>
                    )}
                    <div className="chart-compact-row chart-scale-row">
                      <span className="chart-option-label">{t("cm.showTicks")}</span>
                      <label className="chart-check inline">
                        <input type="checkbox" checked={chartShowAxisX} onChange={(e) => setChartShowAxisX(e.target.checked)} />
                        {t("cm.xAxis")}
                      </label>
                      <label className="chart-check inline">
                        <input type="checkbox" checked={chartShowAxisY} onChange={(e) => setChartShowAxisY(e.target.checked)} />
                        {t("cm.yAxis")}
                      </label>
                      {chartKind === "combo" && chartValueCols.length > 1 && (
                        <label className="chart-check inline">
                          <input type="checkbox" checked={chartShowAxisY2} onChange={(e) => setChartShowAxisY2(e.target.checked)} />
                          {t("cm.rightAxis")}
                        </label>
                      )}
                    </div>
                    <div className="chart-field-hint">{t("cm.axisStyleHint")}{chartLinkFormat ? t("cm.ticksFollowLabelsNote") : ""}</div>
                    </div>
                  </div>
                )}

                {chartTab === "legend" && (
                  <div className="chart-tab-panel">
                    {chartKind === "heatmap" && <div className="chart-field-hint" style={{ marginTop: 0 }}>{t("cm.heatmapLegendHint")}</div>}
                    {chartKind === "bubble" && <div className="chart-field-hint" style={{ marginTop: 0 }}>{t("cm.bubbleLegendHint")}</div>}
                    <div className="chart-option-card">
                      <div className="chart-card-title">{t("cm.legendPosition")}</div>
                    <div className="legend-pos-grid">
                      {([["top", t("cm.legendTop")], ["bottom", t("cm.legendBottom")], ["right", t("cm.legendRight")], ["leftTop", t("cm.legendLeftTop")], ["rightTop", t("cm.legendRightTop")], ["none", t("cm.legendNone")]] as [any, string][]).map(([k, label]) => (
                        <button key={k} className={"legend-pos-btn" + (chartLegend === k ? " on" : "")}
                          title={label} aria-label={label} onClick={() => setChartLegend(k)}>
                          <LegendPosGlyph pos={k} />
                        </button>
                      ))}
                    </div>
                    <div className="chart-field-hint">{t("cm.legendPosHint")}</div>
                    <label className="chart-check">
                      <input type="checkbox" checked={chartLegendBorder} onChange={(e) => setChartLegendBorder(e.target.checked)} />
                      {t("cm.legendBorder")}
                    </label>
                    </div>
                    <div className="chart-option-card">
                      <div className="chart-card-title">{t("cm.palette")}</div>
                      <div className="chart-palette-grid">
                        {Object.entries(CHART_PALETTES).map(([k, colors]) => (
                          <button key={k} className={"chart-palette-item" + (chartPalette === k ? " on" : "")}
                            onClick={() => setChartPalette(k as any)}>
                            <span className="chart-palette-swatch" style={{ background: `linear-gradient(90deg, ${colors[0]} 0 34%, ${colors[1] ?? colors[0]} 34% 67%, ${colors[2] ?? colors[0]} 67%)` }} />
                            <span>{({ office: t("cm.paletteOffice"), warm: t("cm.paletteWarm"), cool: t("cm.paletteCool"), mono: t("cm.paletteMono") } as any)[k]}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                </div>
              </div>
              <div className="chart-config-right">
                <div className="field-cloud-title">{t("cm.preview")}</div>
                <ChartPreview model={chartPreviewModel} />
                <div className="chart-field-hint">{t("cm.writeNative")}</div>
              </div>
            </div>
            <div className="modal-actions">
              <button onClick={() => { setShowChart(false); setEditingChartId(null); }}>{t("cm.cancel")}</button>
              <button className="primary" onClick={insertChart}>{editingChartId ? t("cm.saveChart") : t("chartModal.insert")}</button>
            </div>
          </div>
        </div>
  );
}
