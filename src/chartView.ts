import * as echarts from "echarts/core";
import { BarChart, HeatmapChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { ChartModel, ChartValueFormat } from "./charts";

echarts.use([BarChart, HeatmapChart, LineChart, PieChart, ScatterChart, GridComponent, LegendComponent, TitleComponent, TooltipComponent, VisualMapComponent, CanvasRenderer]);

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
  const legendCount = model.series.length;
  const legendHeight = Math.max(20, Math.min(150, legendCount * 18 + 8));
  const legendNameLen = Math.max(1, ...model.series.map((x, i) => String(style.seriesNames?.[i] ?? x.name ?? "").length));
  const legendWidth = Math.min(170, 30 + legendNameLen * 6);
  const legend: any = {
    show: legendPos !== "none", type: "scroll",
    textStyle: { fontSize: 10, color: textColor },
    itemWidth: 14, itemHeight: 8, itemGap: 8,
  };
  if (legendPos === "top" || legendPos === "leftTop" || legendPos === "rightTop") {
    legend.top = legendInside ? titleH + 14 : titleH + 4;
    if (legendPos === "top") legend.left = "center";
    else if (legendPos === "leftTop") legend.left = 8;
    else legend.right = 8;
    // 上/下横向一行；右、左上、右上一列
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

  if (model.kind === "heatmap") {
    const heatSeries = model.series;
    const xNames = cats.map((c) => String(c ?? ""));
    const yNames = heatSeries.map((s, i) => s.name || `系列${i + 1}`);
    const points: [number, number, number][] = [];
    heatSeries.forEach((s, y) => s.values.forEach((v, x) => {
      const n = Number(v);
      if (Number.isFinite(n)) points.push([x, y, n]);
    }));
    const nums = points.map((p) => p[2]);
    const min = nums.length ? Math.min(...nums) : 0;
    const max = nums.length ? Math.max(...nums) : 1;
    const heatColors = style.colors?.length ? style.colors : PALETTE;
    const labelOn = style.dataLabels === true;
    const showX = style.showAxisXValues !== false;
    const showY = style.showAxisYValues !== false;
    const maxY = Math.max(1, ...yNames.map((x) => x.length));
    const gridTop = titleH + 30;
    return {
      ...base,
      legend: { show: false },
      tooltip: {
        position: "top",
        formatter: (p: any) => `${xNames[p.data?.[0]] ?? ""} · ${yNames[p.data?.[1]] ?? ""}<br/>${formatValue(p.data?.[2], style.axisFormat ?? "raw", style.axisDecimals ?? 0)}`,
      },
      grid: {
        left: Math.min(150, 44 + maxY * 6),
        right: 28,
        top: gridTop,
        bottom: 78 + (style.axisX ? 16 : 0),
      },
      xAxis: {
        type: "category", data: xNames,
        name: style.axisX, nameLocation: "middle", nameGap: 12,
        nameTextStyle: { fontSize: 10, fontWeight: "bold", color: textColor },
        axisLabel: { show: showX, fontSize: 10, fontWeight: "bold", color: textColor, interval: 0, rotate: xNames.length > 8 ? 30 : 0 },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: dark ? "rgba(255,255,255,.4)" : "rgba(0,0,0,.35)" } },
        splitArea: { show: false },
      },
      yAxis: {
        type: "category", data: yNames,
        name: style.axisY, nameLocation: "middle", nameGap: Math.min(120, 12 + maxY * 6), nameRotate: 90,
        nameTextStyle: { fontSize: 10, fontWeight: "bold", color: textColor },
        axisLabel: { show: showY, fontSize: 10, fontWeight: "bold", color: textColor, width: 90, overflow: "truncate" },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: dark ? "rgba(255,255,255,.4)" : "rgba(0,0,0,.35)" } },
        splitArea: { show: false },
      },
      visualMap: {
        min, max, calculable: false, orient: "horizontal", left: "center", bottom: 8,
        itemWidth: 12, itemHeight: 70,
        textStyle: { fontSize: 9, color: textColor },
        formatter: (v: any) => formatValue(v, style.axisFormat ?? "raw", style.axisDecimals ?? 0),
        inRange: { color: heatColors.slice(0, 3).length >= 2 ? heatColors.slice(0, 3) : [heatColors[0], heatColors[0]] },
      },
      series: [{
        type: "heatmap", data: points,
        label: { show: labelOn, fontSize: 9, color: "#fff",
          formatter: (p: any) => formatValue(p.value?.[2], style.dataLabelFormat ?? style.axisFormat ?? "raw", style.dataLabelDecimals ?? style.axisDecimals ?? 0) },
        emphasis: { itemStyle: { borderColor: "#fff", borderWidth: 1 } },
      }],
    };
  }

  if (model.kind === "bubble") {
    const ySeries = model.series[0];
    if (!ySeries) return base;
    const sizeSeries = model.series[1];
    const yVals = ySeries.values.map((v) => Number(v));
    const sizeVals = sizeSeries ? sizeSeries.values.map((v) => Math.abs(Number(v))) : yVals.map((v) => Math.abs(v));
    const maxSize = Math.max(1, ...sizeVals.filter(Number.isFinite));
    const data = cats.map((c, i) => ({
      name: String(c ?? i + 1),
      value: [String(c ?? i + 1), Number.isFinite(yVals[i]) ? yVals[i] : null, sizeVals[i]],
    })).filter((d) => d.value[1] !== null);
    const showX = style.showAxisXValues !== false;
    const showY = style.showAxisYValues !== false;
    const maxYLabel = Math.max(1, ...yVals.filter(Number.isFinite).map((v) => formatValue(v, style.axisFormat ?? "raw", style.axisDecimals ?? 0).length));
    return {
      ...base,
      legend: { show: false },
      tooltip: {
        trigger: "item",
        formatter: (p: any) => {
          const v = p.value ?? [];
          const name = sizeSeries?.name ? `${sizeSeries.name}: ${formatValue(v[2], style.axisFormat ?? "raw", style.axisDecimals ?? 0)}` : "";
          return `${p.name}<br/>${ySeries.name || "数值"}: ${formatValue(v[1], style.axisFormat ?? "raw", style.axisDecimals ?? 0)}${name ? `<br/>${name}` : ""}`;
        },
      },
      grid: {
        left: Math.min(130, 34 + maxYLabel * 6.4),
        right: 24,
        top: titleH + 28,
        bottom: 22 + (showX ? 24 : 0) + (style.axisX ? 18 : 0),
      },
      xAxis: {
        type: "category", data: cats.map((c) => String(c ?? "")),
        name: style.axisX, nameLocation: "middle", nameGap: 12,
        nameTextStyle: { fontSize: 10, fontWeight: "bold", color: textColor },
        axisLabel: { show: showX, fontSize: 10, fontWeight: "bold", color: textColor, interval: 0, rotate: cats.length > 8 ? 30 : 0 },
        axisTick: { show: false },
        axisLine: { lineStyle: { width: 1.5, color: dark ? "rgba(255,255,255,.5)" : "rgba(0,0,0,.5)" } },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value", name: style.axisY, nameLocation: "middle", nameRotate: 90,
        nameGap: Math.min(110, 10 + maxYLabel * 6.4),
        nameTextStyle: { fontSize: 10, fontWeight: "bold", color: textColor },
        axisLabel: { show: showY, fontSize: 10, fontWeight: "bold", color: textColor, formatter: axisFormatter },
        axisLine: { show: true, lineStyle: { width: 1.5, color: dark ? "rgba(255,255,255,.5)" : "rgba(0,0,0,.5)" } },
        splitLine: { lineStyle: { color: dark ? "rgba(255,255,255,.14)" : "rgba(128,128,128,.18)" } },
      },
      series: [{
        name: ySeries.name || "气泡",
        type: "scatter",
        data,
        symbolSize: (val: any) => {
          const raw = Number(val?.[2]);
          return 10 + 26 * Math.sqrt(Math.max(0, Number.isFinite(raw) ? raw : 0) / maxSize);
        },
        itemStyle: { color: palette[0], opacity: 0.72 },
        label: style.dataLabels ? {
          show: true, fontSize: 9, color: textColor,
          position: style.dataLabelPosition === "center" ? "inside" : "top",
          formatter: (p: any) => formatValue(p.value?.[1], style.dataLabelFormat ?? "raw", style.dataLabelDecimals ?? 0),
        } : { show: false },
        emphasis: { scale: 1.1 },
      }],
    };
  }

  const grouping = model.grouping;
  const isPercent = grouping === "percentStacked";
  const seriesData = isPercent ? normalizePercent(model.series, cats) : model.series;
  const horizontal = model.horizontal;
  const hasExplicitAxis = seriesData.some((s) => s.axis === "secondary");
  const secondary = model.kind === "combo" && (hasExplicitAxis || model.secondaryAxis === true);
  const series = seriesData.map((s, i) => ({
    name: style.seriesNames?.[i]?.trim() || s.name || `系列${i + 1}`,
    type: s.type === "line" ? "line" : "bar",
    data: s.values.map((v) => (v === null || v === undefined || v === "" ? null : Number(v))),
    stack: s.stack && s.type !== "line" ? "total" : undefined,
    areaStyle: model.kind === "area" ? { opacity: 0.25 } : undefined,
    smooth: false, symbol: "circle", symbolSize: 5, barMaxWidth: 42,
    yAxisIndex: (s.axis === "secondary" || (!hasExplicitAxis && secondary && s.type === "line")) ? 1 : 0,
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
  let gridLeft = 8 + (showY ? yLabelPx : 4) + (style.axisY ? 12 : 0);
  let gridRight = secondary ? 16 + numPx : 18;
  let gridBottom = 8 + xLabelH + (style.axisX ? 14 : 0);
  let gridTop = titleH + 12;
  if (!legendInside) {
    if (legendPos === "right") {
      gridRight += Math.max(100, legendWidth + 34) + (secondary && style.axisY2 ? 18 : 0);
    } else if (legendPos === "bottom") gridBottom += 22;
    else if (legendPos === "top") gridTop = titleH + 34;
    else if (legendPos === "leftTop" || legendPos === "rightTop") gridTop = titleH + legendHeight + 14;
  }
  // 图例的位置要相对绘图区，而不是画布角落；这样内侧/外侧都不会压到坐标轴
  if (legendPos === "leftTop" || legendPos === "rightTop") {
    legend.top = legendInside ? gridTop + 8 : titleH + 4;
    if (legendPos === "leftTop") {
      legend.left = gridLeft + 8;
      delete legend.right;
    } else {
      legend.right = gridRight + 8;
      delete legend.left;
    }
  } else if (legendPos === "right") {
    legend.right = legendInside ? gridRight + 8 : 4;
  }

  const valueAxis: any = {
    type: "value",
    name: horizontal ? style.axisX : style.axisY,
    nameLocation: "middle",
    nameGap: horizontal ? (showX ? 16 : 8) : (showY ? Math.max(14, numPx - 10) : 14),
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
    nameGap: horizontal ? (showY ? Math.max(14, catPx - 10) : 14) : Math.max(8, xLabelH - 2),
    nameRotate: horizontal ? 90 : 0,
    nameTextStyle: { fontSize: 10, fontWeight: "bold", color: textColor },
    axisLabel: { show: horizontal ? showY : showX, fontSize: 10, fontWeight: "bold", color: textColor, interval: 0, rotate },
    axisTick: { show: false },
    axisLine: { show: true, lineStyle: { width: 1.5, color: dark ? "rgba(255,255,255,.5)" : "rgba(0,0,0,.5)" } },
  };
  const secondaryAxis = secondary ? {
    ...valueAxis, name: style.axisY2 || undefined, nameRotate: 90, position: "right", nameGap: 8, splitLine: { show: false },
    axisLabel: { ...valueAxis.axisLabel, show: style.showAxisY2Values !== false,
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
