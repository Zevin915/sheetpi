import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import type { ChartModel } from "./charts";

echarts.use([BarChart, LineChart, PieChart, GridComponent, LegendComponent, TitleComponent, TooltipComponent, CanvasRenderer]);

const PALETTE = ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47", "#264478", "#9E480E"];
export const CHART_PALETTES: Record<string, string[]> = {
  office: PALETTE,
  warm: ["#E76F51", "#F4A261", "#E9C46A", "#2A9D8F", "#264653", "#D62828", "#F77F00", "#FCBF49"],
  cool: ["#2563EB", "#0891B2", "#14B8A6", "#6366F1", "#0EA5E9", "#22C55E", "#8B5CF6", "#06B6D4"],
  mono: ["#1F2937", "#4B5563", "#6B7280", "#9CA3AF", "#374151", "#111827", "#D1D5DB", "#E5E7EB"],
};

function normalizePercent(series: ChartModel["series"], cats: any[]) {
  const totals = cats.map((_, i) => series.reduce((n, s) => n + Math.abs(Number(s.values[i]) || 0), 0));
  return series.map((s) => ({
    ...s,
    values: s.values.map((v, i) => totals[i] ? Math.round((Number(v) || 0) / totals[i] * 10000) / 100 : 0),
  }));
}

export function chartOption(model: ChartModel, dark = false): any {
  const textColor = dark ? "#e5e7eb" : "#1f2937";
  const title = model.title ? { text: model.title, left: "center", top: 4, textStyle: { fontSize: 13, fontWeight: 600, color: textColor } } : undefined;
  const cats = model.series[0]?.categories ?? [];
  const palette = model.style?.colors?.length ? model.style.colors : PALETTE;
  const legend = model.style?.legend === "none" ? { show: false } : {
    show: true,
    bottom: model.style?.legend === "bottom" ? 0 : undefined,
    top: model.style?.legend === "top" ? 0 : undefined,
    right: model.style?.legend === "right" ? 0 : undefined,
    orient: model.style?.legend === "right" ? "vertical" as const : "horizontal" as const,
    type: "scroll" as const, textStyle: { fontSize: 10, color: textColor },
  };
  const base = { animation: false, color: palette, title, textStyle: { color: textColor }, tooltip: { trigger: "axis" as const, textStyle: { color: textColor } } };

  if (model.kind === "pie" || model.kind === "doughnut") {
    const s = model.series[0];
    const data = (s?.categories ?? []).map((name, i) => ({ name: String(name ?? i + 1), value: Number(s.values[i]) || 0 }));
    return {
      ...base,
      tooltip: { trigger: "item", formatter: "{b}: {c} ({d}%)" },
      legend,
      series: [{
        type: "pie", name: model.title || s?.name || "占比",
        radius: model.kind === "doughnut" ? ["38%", "66%"] : "62%",
        center: ["50%", "47%"], data,
        label: model.style?.dataLabels ? { fontSize: 10, show: true, formatter: "{b}\n{d}%" } : { fontSize: 10, formatter: "{b}\n{d}%" },
      }],
    };
  }

  const grouping = model.grouping;
  const isPercent = grouping === "percentStacked";
  const seriesData = isPercent ? normalizePercent(model.series, cats) : model.series;
  const horizontal = model.horizontal;
  const series = seriesData.map((s, i) => ({
    name: s.name || `系列${i + 1}`,
    type: s.type === "line" ? "line" : "bar",
    data: s.values.map((v) => (v === null || v === undefined || v === "" ? null : Number(v))),
    stack: s.stack && s.type !== "line" ? "total" : undefined,
    areaStyle: model.kind === "area" ? { opacity: 0.25 } : undefined,
    smooth: false,
    symbol: "circle",
    symbolSize: 5,
    barMaxWidth: 42,
    label: model.style?.dataLabels ? { show: true, fontSize: 9 } : undefined,
    emphasis: { focus: "series" },
  }));
  const valueAxis: any = {
    type: "value",
    name: model.style?.axisY,
    nameTextStyle: { fontSize: 10, color: textColor },
    axisLabel: { fontSize: 10, color: textColor, formatter: isPercent ? "{value}%" : undefined },
    splitLine: { lineStyle: { color: dark ? "rgba(255,255,255,.14)" : "rgba(128,128,128,.18)" } },
  };
  const catAxis: any = {
    type: "category", data: cats.map((c) => String(c ?? "")),
    name: model.style?.axisX,
    nameTextStyle: { fontSize: 10, color: textColor },
    axisLabel: { fontSize: 10, color: textColor, interval: 0, rotate: cats.length > 8 ? 30 : 0 },
    axisTick: { show: false },
    axisLine: { lineStyle: { color: dark ? "rgba(255,255,255,.28)" : "rgba(0,0,0,.24)" } },
  };
  return {
    ...base,
    legend: { ...legend, show: model.style?.legend !== "none" && series.length > 1 },
    grid: { left: 48, right: 18, top: title ? 36 : 16, bottom: series.length > 1 ? 44 : 28, containLabel: false },
    xAxis: horizontal ? valueAxis : catAxis,
    yAxis: horizontal ? catAxis : valueAxis,
    series,
  };
}

export { echarts };
export type { ChartModel };
