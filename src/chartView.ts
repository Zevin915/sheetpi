import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { ChartModel, ChartValueFormat } from "./charts";

echarts.use([BarChart, LineChart, PieChart, GridComponent, LegendComponent, TitleComponent, TooltipComponent, CanvasRenderer]);

const PALETTE = ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47", "#264478", "#9E480E"];
export const CHART_PALETTES: Record<string, string[]> = {
  office: PALETTE,
  warm: ["#E76F51", "#F4A261", "#E9C46A", "#2A9D8F", "#264653", "#D62828", "#F77F00", "#FCBF49"],
  cool: ["#2563EB", "#0891B2", "#14B8A6", "#6366F1", "#0EA5E9", "#22C55E", "#8B5CF6", "#06B6D4"],
  mono: ["#1F2937", "#4B5563", "#6B7280", "#9CA3AF", "#374151", "#111827", "#D1D5DB", "#E5E7EB"],
};

function formatValue(v: any, format: ChartValueFormat = "raw", decimals = 0): string {
  let n = Number(v);
  if (!Number.isFinite(n)) return "";
  if (format === "wan") n /= 10000;
  else if (format === "yi") n /= 100000000;
  const d = Math.max(0, Math.min(4, Number(decimals) || 0));
  let s = n.toFixed(d);
  if (format === "wan") s += "万";
  else if (format === "yi") s += "亿";
  else if (format === "percent") s += "%";
  return s;
}

function normalizePercent(series: ChartModel["series"], cats: any[]) {
  const totals = cats.map((_, i) => series.reduce((n, s) => n + Math.abs(Number(s.values[i]) || 0), 0));
  return series.map((s) => ({
    ...s,
    values: s.values.map((v, i) => totals[i] ? Math.round((Number(v) || 0) / totals[i] * 10000) / 100 : 0),
  }));
}

export function chartOption(model: ChartModel, dark = false): any {
  const textColor = dark ? "#e5e7eb" : "#1f2937";
  const style = model.style ?? {};
  const titleText = model.title || "";
  const subtitle = style.subtitle || "";
  const title = (titleText || subtitle) ? {
    text: titleText,
    subtext: subtitle,
    left: "center", top: 4,
    itemGap: 2,
    textStyle: { fontSize: 13, fontWeight: 600, color: textColor },
    subtextStyle: { fontSize: 10, color: dark ? "#9ca3af" : "#6b7280" },
  } : undefined;
  const titleH = (titleText ? 24 : 0) + (subtitle ? 14 : 0);
  const cats = model.series[0]?.categories ?? [];
  const palette = style.colors?.length ? style.colors : PALETTE;
  const legendPos = style.legend ?? "right";
  const legendInside = style.legendInside === true;
  const legend: any = {
    show: legendPos !== "none", type: "scroll",
    textStyle: { fontSize: 10, color: textColor },
  };
  if (legendPos === "top" || legendPos === "leftTop" || legendPos === "rightTop") {
    legend.top = legendInside ? titleH + 14 : titleH + 4;
    if (legendPos === "top") legend.left = "center";
    else if (legendPos === "leftTop") legend.left = 6;
    else legend.right = 6;
    legend.orient = legendPos === "top" ? "horizontal" : "vertical";
  } else if (legendPos === "bottom") {
    legend.left = "center"; legend.bottom = 2; legend.orient = "horizontal";
  } else if (legendPos === "right") {
    legend.right = 4; legend.top = "middle"; legend.orient = "vertical";
  }
  const base = {
    animation: false, color: palette, title, textStyle: { color: textColor },
    tooltip: { trigger: "axis" as const, textStyle: { color: textColor } },
  };
  const labelFormatter = (p: any) => formatValue(p.value, style.dataLabelFormat ?? "raw", style.dataLabelDecimals ?? 0);
  const axisFormatter = (v: any) => formatValue(v, style.axisFormat ?? "raw", style.axisDecimals ?? 0);

  if (model.kind === "pie" || model.kind === "doughnut") {
    const s = model.series[0];
    const data = (s?.categories ?? []).map((name, i) => ({ name: String(name ?? i + 1), value: Number(s.values[i]) || 0 }));
    return {
      ...base,
      tooltip: { trigger: "item", formatter: "{b}: {c} ({d}%)" },
      legend,
      series: [{
        type: "pie", name: titleText || s?.name || "占比", data,
        radius: model.kind === "doughnut" ? ["38%", "66%"] : "62%",
        center: ["50%", titleText ? "57%" : "48%"],
        label: style.dataLabels ? {
          show: true, fontSize: 10,
          position: style.dataLabelPosition === "center" ? "inside" : "outside",
          formatter: (p: any) => `${p.name}\n${formatValue(p.value, style.dataLabelFormat ?? "raw", style.dataLabelDecimals ?? 0)}`,
        } : { show: false },
        labelLine: { show: style.dataLabels && style.dataLabelPosition !== "center" },
      }],
    };
  }

  const grouping = model.grouping;
  const isPercent = grouping === "percentStacked";
  const seriesData = isPercent ? normalizePercent(model.series, cats) : model.series;
  const horizontal = model.horizontal;
  const secondary = model.kind === "combo" && model.secondaryAxis === true;
  const series = seriesData.map((s, i) => ({
    name: s.name || `系列${i + 1}`,
    type: s.type === "line" ? "line" : "bar",
    data: s.values.map((v) => (v === null || v === undefined || v === "" ? null : Number(v))),
    stack: s.stack && s.type !== "line" ? "total" : undefined,
    areaStyle: model.kind === "area" ? { opacity: 0.25 } : undefined,
    smooth: false, symbol: "circle", symbolSize: 5, barMaxWidth: 42,
    yAxisIndex: secondary && s.type === "line" ? 1 : 0,
    label: style.dataLabels ? {
      show: true, fontSize: 9,
      position: style.dataLabelPosition === "center" ? "inside" : "top",
      formatter: labelFormatter,
    } : undefined,
    emphasis: { focus: "series" },
  }));
  const allNums = seriesData.flatMap((s) => s.values).map((v) => Number(v)).filter(Number.isFinite);
  const numStr = allNums.length ? Math.max(...allNums.map((v) => formatValue(v, style.axisFormat ?? "raw", style.axisDecimals ?? 0).length)) : 4;
  const catStr = Math.max(1, ...cats.map((c) => String(c ?? "").length));
  const numPx = Math.min(180, numStr * 6.4 + 12);
  const catPx = Math.min(190, catStr * 6.2 + 12);
  const rotate = cats.length > 8 ? 30 : 0;
  const xCatH = rotate ? Math.min(74, catStr * 3.8 + 26) : 18;
  const showX = style.showAxisXValues !== false;
  const showY = style.showAxisYValues !== false;
  const yLabelPx = horizontal ? catPx : numPx;
  const xLabelH = horizontal ? (showX ? 18 : 0) : (showX ? xCatH : 0);
  let gridLeft = 10 + (showY ? yLabelPx : 4) + (style.axisY ? 18 : 0);
  let gridRight = secondary ? 16 + numPx : 18;
  let gridBottom = 12 + xLabelH + (style.axisX ? 20 : 0);
  let gridTop = titleH + 12;
  if (!legendInside) {
    if (legendPos === "right") gridRight += 92;
    else if (legendPos === "bottom") gridBottom += 22;
    else if (legendPos === "top" || legendPos === "leftTop" || legendPos === "rightTop") gridTop = titleH + 30;
  }
  const valueAxis: any = {
    type: "value",
    name: horizontal ? style.axisX : style.axisY,
    nameLocation: "middle",
    nameGap: horizontal ? 30 : numPx + 10,
    nameRotate: horizontal ? 0 : 90,
    nameTextStyle: { fontSize: 10, fontWeight: "bold", color: textColor },
    axisLabel: { show: horizontal ? showX : showY, fontSize: 10, fontWeight: "bold", color: textColor, formatter: axisFormatter },
    axisLine: { show: true, lineStyle: { width: 1.5, color: dark ? "rgba(255,255,255,.5)" : "rgba(0,0,0,.5)" } },
    splitLine: { lineStyle: { color: dark ? "rgba(255,255,255,.14)" : "rgba(128,128,128,.18)" } },
  };
  const catAxis: any = {
    type: "category", data: cats.map((c) => String(c ?? "")),
    name: horizontal ? style.axisY : style.axisX,
    nameLocation: "middle",
    nameGap: horizontal ? catPx + 12 : xLabelH + 16,
    nameRotate: horizontal ? 90 : 0,
    nameTextStyle: { fontSize: 10, fontWeight: "bold", color: textColor },
    axisLabel: { show: horizontal ? showY : showX, fontSize: 10, fontWeight: "bold", color: textColor, interval: 0, rotate },
    axisTick: { show: false },
    axisLine: { show: true, lineStyle: { width: 1.5, color: dark ? "rgba(255,255,255,.5)" : "rgba(0,0,0,.5)" } },
  };
  const secondaryAxis = secondary ? {
    ...valueAxis, name: style.axisY2 || undefined, nameRotate: 90, position: "right", nameGap: 42, splitLine: { show: false },
    axisLabel: { ...valueAxis.axisLabel, show: showY,
      formatter: (v: any) => formatValue(v, style.axis2Format ?? style.axisFormat ?? "raw", style.axis2Decimals ?? style.axisDecimals ?? 0) },
  } : null;
  return {
    ...base,
    legend: { ...legend, show: legendPos !== "none" && series.length > 1 },
    grid: { left: gridLeft, right: gridRight, top: gridTop, bottom: gridBottom, containLabel: false },
    xAxis: horizontal ? valueAxis : catAxis,
    yAxis: horizontal ? catAxis : (secondary ? [valueAxis, secondaryAxis] : valueAxis),
    series,
  };
}

export { echarts };
export type { ChartModel };
