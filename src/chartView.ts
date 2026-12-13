import * as echarts from "echarts/core";
import { BarChart, HeatmapChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
// labelLayout（标签避让/隐藏重叠）的安装器不在 echarts 的 sideEffects 清单里，
// 会被打包器（Vite 8 / Rolldown 依赖预构建）当成无副作用代码裁掉：不显式 use 它，
// series 的 labelLayout 配置在浏览器里完全不生效（SSR/Node 里正常，页面里无效）。
import { LabelLayout } from "echarts/features";
import type { ChartModel, ChartValueFormat } from "./charts";
import { t, tf } from "./i18n";
import { fixedUnit } from "./money";

echarts.use([BarChart, HeatmapChart, LineChart, PieChart, ScatterChart, GridComponent, LegendComponent, TitleComponent, TooltipComponent, VisualMapComponent, CanvasRenderer, LabelLayout]);

const PALETTE = ["#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47", "#264478", "#9E480E"];
// 数据量大时 Math.max(...arr) 会撑爆调用栈（十几万条就抛 RangeError），极值一律循环求
function maxOf(nums: number[], floor = -Infinity): number {
  let m = floor;
  for (const n of nums) if (n > m) m = n;
  return m;
}
function minOf(nums: number[], ceil = Infinity): number {
  let m = ceil;
  for (const n of nums) if (n < m) m = n;
  return m;
}
function addThousands(s: string): string {
  const [int, dec] = s.split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return dec === undefined ? grouped : `${grouped}.${dec}`;
}
/** 按单元格的数字格式显示：百分比（0.125 → 12.50%）、千分位（1234567 → 1,234,568）、自定义单位。
 *  识别不了（常规、日期、文本等）返回 null，由调用方回退到图表自己的格式选项。 */
function formatByPattern(v: any, pattern: string | undefined): string | null {
  if (!pattern) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const section = String(pattern).split(";")[0] ?? "";
  // 去掉 [Red]、[$¥-804]、[>=100] 这类修饰/条件段和引号里的单位，剩下的才是真正的数字格式
  const plain = section.replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"/g, "");
  if (/[ymdhs]/i.test(plain) || plain.includes("@") || /general/i.test(plain)) return null;
  const pct = plain.includes("%");
  const value = pct ? n * 100 : n;
  const decimals = Math.min(4, section.match(/\.([0#]+)/)?.[1]?.length ?? 0);
  let s = value.toFixed(decimals);
  if (/#,##0|,#+/.test(section)) s = addThousands(s);
  if (pct) return s + "%";
  // 自定义单位：格式里的引号文字按数值前后的位置保留（如 0"元"、"¥"#,##0）
  const digitAt = section.search(/[0#]/);
  const unitOf = (part: string) => [...part.matchAll(/"([^"]*)"/g)].map((m) => m[1]).join("");
  if (digitAt >= 0) {
    const before = unitOf(section.slice(0, digitAt));
    const after = unitOf(section.slice(digitAt));
    if (before || after) return before + s + after;
  }
  return /[0#]/.test(section) ? s : null;
}
function formatLabelValue(v: any, format: ChartValueFormat = "raw", decimals = 2, pattern?: string): string {
  if (format === "raw") {
    const s = formatByPattern(v, pattern);
    if (s != null) return s;
  }
  return formatValue(v, format, decimals);
}
function formatAxisValue(v: any, format: ChartValueFormat = "raw", decimals = 2, pattern?: string): string {
  let n = Number(v);
  if (!Number.isFinite(n)) return "";
  if (format === "raw") {
    const s = formatByPattern(v, pattern);
    if (s != null) return s;
  }
  if (format === "wan") n /= 10000;
  else if (format === "yi") n /= 100000000;
  else if (format === "percent") n *= 100;
  // 刻度是整数时不显示 .00，即使设置了小数位
  return formatValue(v, format, Number.isInteger(n) ? 0 : decimals);
}

export const CHART_PALETTES: Record<string, string[]> = {
  office: PALETTE,
  // 暖色：珊瑚红 + 深金黄打头。原来第 2 色是浅沙橙，和珊瑚红偏近，两条线的图分不清；芥末黄当折线画在白底上几乎看不见，
  // 所以青色提到第 3 位、芥末黄放到第 4 位（柱形 / 面积图里用得多）。浅沙橙挪到第 7 位。对比见《AI能力设计.md》§42
  warm: ["#E76F51", "#B8860B", "#2A9D8F", "#E9C46A", "#264653", "#D62828", "#F4A261", "#FCBF49"],
  cool: ["#2563EB", "#0891B2", "#14B8A6", "#6366F1", "#0EA5E9", "#22C55E", "#8B5CF6", "#06B6D4"],
  mono: ["#1F2937", "#4B5563", "#6B7280", "#9CA3AF", "#374151", "#111827", "#D1D5DB", "#E5E7EB"],
};

function formatValue(v: any, format: ChartValueFormat = "raw", decimals = 0): string {
  let n = Number(v);
  if (!Number.isFinite(n)) return "";
  // 倍数和后缀必须同源：中文 万(÷1e4)/亿(÷1e8)，英文 K(÷1e3)/B(÷1e9)。见 money.ts
  const u = fixedUnit(format === "percent" ? "raw" : format);
  n /= u.div;
  if (format === "percent") n *= 100; // 百分比格式存的是 0.125，显示应是 12.5%
  const d = Math.max(0, Math.min(4, Number(decimals) || 0));
  let s = n.toFixed(d);
  if (format === "percent") s += "%";
  else s += u.suffix;
  return s;
}

/** 百分比堆积：把每类的占比归一化成小数（0.3333 = 33.33%）。
 *  以前给的是 0-100 的「百分数值」，再被百分比格式（源单元格 0.00% 或轴格式 percent）×100 一次，
 *  Y 轴就出现 3000%-5000% 这类双倍百分比（Windows 测试：崩溃恢复后 Y 轴异常）。
 *  改成小数后，percentStacked 的轴/标签统一按「值已是占比」处理（见下方 isPercent 分支），
 *  显式选了单位（万/亿等）照常生效。 */
function normalizePercent(series: ChartModel["series"], cats: any[]) {
  const totals = cats.map((_, i) => series.reduce((n, s) => n + Math.abs(Number(s.values[i]) || 0), 0));
  return series.map((s) => ({
    ...s,
    values: s.values.map((v, i) => totals[i] ? Math.round((Number(v) || 0) / totals[i] * 1e6) / 1e6 : 0),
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
  const showTitles = style.showAxisTitles !== false;
  const showXTitle = showTitles && style.showAxisXTitle !== false;
  const showYTitle = showTitles && style.showAxisYTitle !== false;
  const showY2Title = showTitles && style.showAxisY2Title !== false;
  const cats = model.series[0]?.categories ?? [];
  const palette = style.colors?.length ? style.colors : PALETTE;
  const legendPos = style.legend ?? "right";
  const legendNameLen = maxOf(model.series.map((x, i) => String(style.seriesNames?.[i] ?? x.name ?? "").length), 1);
  const legendWidth = Math.min(186, 30 + legendNameLen * 6 + (style.legendBorder ? 16 : 0));
  const legend: any = {
    show: legendPos !== "none", type: "scroll",
    textStyle: { fontSize: 10, color: textColor },
    itemWidth: 14, itemHeight: 8, itemGap: 8,
    ...(style.legendBorder ? {
      borderColor: dark ? "rgba(255,255,255,.28)" : "rgba(0,0,0,.2)",
      borderWidth: 1, borderRadius: 6, padding: [6, 8],
    } : {}),
  };
  if (legendPos === "top") {
    legend.top = titleH + 4; legend.left = "center"; legend.orient = "horizontal";
  } else if (legendPos === "bottom") {
    legend.left = "center"; legend.bottom = 2; legend.orient = "horizontal";
  } else if (legendPos === "right") {
    legend.right = 4; legend.top = "middle"; legend.orient = "vertical";
  } else if (legendPos === "leftTop" || legendPos === "rightTop") {
    // 左上/右上固定在绘图区内；top/左右会在 grid 计算后按绘图区锚定
    legend.orient = "vertical";
  }
  const base = {
    animation: false, color: palette, title, textStyle: { color: textColor },
    tooltip: { trigger: "axis" as const, textStyle: { color: textColor } },
  };
  const labelBarFormat = style.barDataLabelFormat ?? style.dataLabelFormat ?? "raw";
  const labelLineFormat = style.lineDataLabelFormat ?? style.dataLabelFormat ?? "raw";
  const axisFormat = style.linkLabelAxisFormat
    ? (model.kind === "combo" ? labelBarFormat : (style.dataLabelFormat ?? "raw"))
    : (style.axisFormat ?? "raw");
  const axis2Format = style.linkLabelAxisFormat
    ? (model.kind === "combo" ? labelLineFormat : (style.dataLabelFormat ?? "raw"))
    : (style.axis2Format ?? style.axisFormat ?? "raw");
  // 源单元格的数字格式（百分比/千分位）：只在用户没有显式选单位时作为默认显示方式
  const primaryPattern = model.series.find((s) => (s.axis ?? "primary") === "primary")?.numberFormat;
  const secondaryPattern = model.series.find((s) => s.axis === "secondary")?.numberFormat ?? primaryPattern;
  const axisFormatter = (v: any) => formatAxisValue(v, axisFormat, style.axisDecimals ?? 2, primaryPattern);
  // 组合图按柱状/折线分别取标签配置；其他图沿用全局设置
  const seriesLabelConfig = (s: any) => {
    const isLine = s.type === "line";
    const combo = model.kind === "combo";
    const show = combo
      ? (isLine ? (style.lineDataLabels ?? style.dataLabels) : (style.barDataLabels ?? style.dataLabels))
      : style.dataLabels;
    const pos = combo
      ? (isLine ? style.lineDataLabelPosition : style.barDataLabelPosition) ?? style.dataLabelPosition ?? "top"
      : style.dataLabelPosition ?? "top";
    const decimals = combo
      ? (isLine ? style.lineDataLabelDecimals : style.barDataLabelDecimals) ?? style.dataLabelDecimals ?? 2
      : style.dataLabelDecimals ?? 2;
    const fmt = combo
      ? (isLine ? style.lineDataLabelFormat : style.barDataLabelFormat) ?? style.dataLabelFormat ?? "raw"
      : style.dataLabelFormat ?? "raw";
    return { show: !!show, pos, decimals, fmt };
  };

  if (model.kind === "pie" || model.kind === "doughnut") {
    const s = model.series[0];
    const data = (s?.categories ?? []).map((name, i) => ({ name: String(name ?? i + 1), value: Number(s.values[i]) || 0 }));
    return {
      ...base,
      tooltip: { trigger: "item", formatter: "{b}: {c} ({d}%)" },
      legend,
      series: [{
        type: "pie", name: titleText || s?.name || t("chart.share"), data,
        radius: model.kind === "doughnut" ? ["38%", "66%"] : "62%",
        center: ["50%", titleText ? "57%" : "48%"],
        label: style.dataLabels ? {
          show: true, fontSize: 10,
          position: style.dataLabelPosition === "center" ? "inside" : "outside",
          formatter: (p: any) => `${p.name}\n${formatLabelValue(p.value, style.dataLabelFormat ?? "raw", style.dataLabelDecimals ?? 2, s?.numberFormat)}`,
        } : { show: false },
        labelLine: { show: style.dataLabels && style.dataLabelPosition !== "center" },
      }],
    };
  }

  if (model.kind === "heatmap") {
    const heatSeries = model.series;
    const xNames = cats.map((c) => String(c ?? ""));
    const yNames = heatSeries.map((s, i) => s.name || tf("chart.defaultSeriesName", { n: i + 1 }));
    const points: [number, number, number][] = [];
    heatSeries.forEach((s, y) => s.values.forEach((v, x) => {
      const n = Number(v);
      if (Number.isFinite(n)) points.push([x, y, n]);
    }));
    const nums = points.map((p) => p[2]);
    const min = nums.length ? minOf(nums) : 0;
    const max = nums.length ? maxOf(nums) : 1;
    const heatColors = style.colors?.length ? style.colors : PALETTE;
    const labelOn = style.dataLabels === true;
    const showX = style.showAxisXValues !== false;
    const showY = style.showAxisYValues !== false;
    const maxY = maxOf(yNames.map((x) => x.length), 1);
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
        bottom: 78 + (showXTitle && style.axisX ? 16 : 0),
      },
      xAxis: {
        type: "category", data: xNames,
        name: showXTitle ? style.axisX : undefined, nameLocation: "middle", nameGap: 12,
        nameTextStyle: { fontSize: 10, fontWeight: "bold", color: textColor },
        axisLabel: { show: showX, fontSize: 10, fontWeight: "bold", color: textColor, interval: 0, rotate: xNames.length > 8 ? 30 : 0 },
        axisTick: { show: false },
        axisLine: { lineStyle: { color: dark ? "rgba(255,255,255,.4)" : "rgba(0,0,0,.35)" } },
        splitArea: { show: false },
      },
      yAxis: {
        type: "category", data: yNames,
        name: showYTitle ? style.axisY : undefined, nameLocation: "middle", nameGap: Math.min(120, 12 + maxY * 6), nameRotate: 90,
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
        formatter: (v: any) => formatAxisValue(v, axisFormat, style.axisDecimals ?? 2),
        inRange: { color: heatColors.slice(0, 3).length >= 2 ? heatColors.slice(0, 3) : [heatColors[0], heatColors[0]] },
      },
      series: [{
        type: "heatmap", data: points,
        label: { show: labelOn, fontSize: 9, color: "#fff",
          formatter: (p: any) => formatValue(p.value?.[2], style.dataLabelFormat ?? style.axisFormat ?? "raw", style.dataLabelDecimals ?? style.axisDecimals ?? 2) },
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
    const maxSize = maxOf(sizeVals.filter(Number.isFinite), 1);
    const data = cats.map((c, i) => ({
      name: String(c ?? i + 1),
      value: [String(c ?? i + 1), Number.isFinite(yVals[i]) ? yVals[i] : null, sizeVals[i]],
    })).filter((d) => d.value[1] !== null);
    const showX = style.showAxisXValues !== false;
    const showY = style.showAxisYValues !== false;
    const maxYLabel = maxOf(yVals.filter(Number.isFinite).map((v) => formatAxisValue(v, axisFormat, style.axisDecimals ?? 2).length), 1);
    return {
      ...base,
      legend: { show: false },
      tooltip: {
        trigger: "item",
        formatter: (p: any) => {
          const v = p.value ?? [];
          const name = sizeSeries?.name ? `${sizeSeries.name}: ${formatValue(v[2], style.axisFormat ?? "raw", style.axisDecimals ?? 0)}` : "";
          return `${p.name}<br/>${ySeries.name || t("chart.valueSeriesName")}: ${formatValue(v[1], style.axisFormat ?? "raw", style.axisDecimals ?? 0)}${name ? `<br/>${name}` : ""}`;
        },
      },
      grid: {
        left: Math.min(130, 34 + maxYLabel * 6.4),
        right: 24,
        top: titleH + 28,
        bottom: 22 + (showX ? 24 : 0) + (showXTitle && style.axisX ? 18 : 0),
      },
      xAxis: {
        type: "category", data: cats.map((c) => String(c ?? "")),
        name: showXTitle ? style.axisX : undefined, nameLocation: "middle", nameGap: 12,
        nameTextStyle: { fontSize: 10, fontWeight: "bold", color: textColor },
        axisLabel: { show: showX, fontSize: 10, fontWeight: "bold", color: textColor, interval: 0, rotate: cats.length > 8 ? 30 : 0 },
        axisTick: { show: false },
        axisLine: { lineStyle: { width: 1.5, color: dark ? "rgba(255,255,255,.5)" : "rgba(0,0,0,.5)" } },
        splitLine: { show: false },
      },
      yAxis: {
        type: "value", name: showYTitle ? style.axisY : undefined, nameLocation: "middle", nameRotate: 90,
        nameGap: Math.min(110, 10 + maxYLabel * 6.4),
        nameTextStyle: { fontSize: 10, fontWeight: "bold", color: textColor },
        axisLabel: { show: showY, fontSize: 10, fontWeight: "bold", color: textColor, formatter: axisFormatter },
        axisLine: { show: true, lineStyle: { width: 1.5, color: dark ? "rgba(255,255,255,.5)" : "rgba(0,0,0,.5)" } },
        splitLine: { lineStyle: { color: dark ? "rgba(255,255,255,.14)" : "rgba(128,128,128,.18)" } },
      },
      series: [{
        name: ySeries.name || t("chart.bubbleSeriesName"),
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
          formatter: (p: any) => formatLabelValue(p.value?.[1], style.dataLabelFormat ?? "raw", style.dataLabelDecimals ?? 2, ySeries.numberFormat),
        } : { show: false },
        emphasis: { scale: 1.1 },
      }],
    };
  }

  const grouping = model.grouping;
  const isPercent = grouping === "percentStacked";
  const seriesData = isPercent ? normalizePercent(model.series, cats) : model.series;
  const horizontal = model.horizontal;
  // 百分比堆积的数值已经是占比（0.3333）：轴和标签不再套用源单元格的数字格式（它描述的是
  // 原始值，不是归一化后的占比），用户没显式选轴单位时默认按百分比显示（与 Excel 一致）
  const axisFormatEff = isPercent && axisFormat === "raw" ? "percent" as ChartValueFormat : axisFormat;
  const axis2FormatEff = isPercent && axis2Format === "raw" ? "percent" as ChartValueFormat : axis2Format;
  const axisPatternEff = isPercent ? undefined : primaryPattern;
  const axis2PatternEff = isPercent ? undefined : secondaryPattern;
  const labelFormatEff = (fmt: ChartValueFormat) => (isPercent && fmt === "raw" ? "percent" as ChartValueFormat : fmt);
  const hasExplicitAxis = seriesData.some((s) => s.axis === "secondary");
  const secondary = model.kind === "combo" && (hasExplicitAxis || model.secondaryAxis === true);
  const series = seriesData.map((s, i) => ({
    name: style.seriesNames?.[i]?.trim() || s.name || tf("chart.defaultSeriesName", { n: i + 1 }),
    type: s.type === "line" ? "line" : "bar",
    data: s.values.map((v) => (v === null || v === undefined || v === "" ? null : Number(v))),
    stack: s.stack && s.type !== "line" ? "total" : undefined,
    areaStyle: model.kind === "area" || s.area ? { opacity: 0.25 } : undefined,
    smooth: !!s.smooth,
    lineStyle: s.dashed ? { type: "dashed" } : undefined,
    symbol: "circle", symbolSize: 5, barMaxWidth: 42,
    yAxisIndex: (s.axis === "secondary" || (!hasExplicitAxis && secondary && s.type === "line")) ? 1 : 0,
    label: (() => {
      const cfg = seriesLabelConfig(s);
      return cfg.show ? {
        show: true, fontSize: 9,
        position: cfg.pos === "center" ? "inside" : "top",
        formatter: (p: any) => formatLabelValue(p.value, labelFormatEff(cfg.fmt), cfg.decimals, isPercent && cfg.fmt === "raw" ? undefined : s.numberFormat),
      } : undefined;
    })(),
    // 组合图柱 + 线都开数据标签时标签容易叠在一起：只对组合图开启 echarts 的标签避让（重叠的隐藏）
    ...(model.kind === "combo" ? { labelLayout: { hideOverlap: true } } : {}),
    emphasis: { focus: "series" },
  }));
  const allNums = seriesData.flatMap((s) => s.values).map((v) => Number(v)).filter(Number.isFinite);
  const numStr = allNums.length ? maxOf(allNums.map((v) => formatAxisValue(v, axisFormatEff, style.axisDecimals ?? 2, axisPatternEff).length)) : 4;
  const catStr = maxOf(cats.map((c) => String(c ?? "").length), 1);
  const numPx = Math.min(180, numStr * 6.4 + 12);
  const catPx = Math.min(190, catStr * 6.2 + 12);
  const rotate = cats.length > 8 ? 30 : 0;
  const xCatH = rotate ? Math.min(74, catStr * 3.8 + 26) : 18;
  const showX = style.showAxisXValues !== false;
  const showY = style.showAxisYValues !== false;
  const yLabelPx = horizontal ? catPx : numPx;
  const xLabelH = horizontal ? (showX ? 18 : 0) : (showX ? xCatH : 0);
  let gridLeft = 8 + (showY ? yLabelPx : 4) + (showYTitle && style.axisY ? 12 : 0);
  let gridRight = secondary ? 16 + numPx : 18;
  let gridBottom = 8 + xLabelH + (showXTitle && style.axisX ? 14 : 0);
  let gridTop = titleH + 12;
  if (legendPos === "right") {
    // 右侧图例在最外面，但只预留实际可见的右轴标签/标题宽度，避免离绘图区太远
    const rightLabelsPx = style.showAxisY2Values === false ? 0 : numPx;
    gridRight = (secondary ? rightLabelsPx + (showY2Title && style.axisY2 ? 16 : 4) + 4 : 4) + legendWidth + 8;
  } else if (legendPos === "bottom") {
    gridBottom += 22;
  } else if (legendPos === "top") {
    gridTop = titleH + 34;
  }
  // 左上/右上固定在绘图区的左上/右上角
  if (legendPos === "leftTop" || legendPos === "rightTop") {
    legend.top = gridTop + 8;
    if (legendPos === "leftTop") {
      legend.left = gridLeft + 8;
      delete legend.right;
    } else {
      legend.right = gridRight + 8;
      delete legend.left;
    }
  }

  const valueAxis: any = {
    type: "value",
    name: horizontal ? (showXTitle ? style.axisX : undefined) : (showYTitle ? style.axisY : undefined),
    nameLocation: "middle",
    nameGap: horizontal ? (showX ? 16 : 8) : (showY ? Math.max(14, numPx - 10) : 14),
    nameRotate: horizontal ? 0 : 90,
    nameTextStyle: { fontSize: 10, fontWeight: "bold", color: textColor },
    axisLabel: { show: horizontal ? showX : showY, fontSize: 10, fontWeight: "bold", color: textColor,
      formatter: (v: any) => formatAxisValue(v, axisFormatEff, style.axisDecimals ?? 2, axisPatternEff) },
    axisLine: { show: true, lineStyle: { width: 1.5, color: dark ? "rgba(255,255,255,.5)" : "rgba(0,0,0,.5)" } },
    splitLine: { lineStyle: { color: dark ? "rgba(255,255,255,.14)" : "rgba(128,128,128,.18)" } },
  };
  const catAxis: any = {
    type: "category", data: cats.map((c) => String(c ?? "")),
    name: horizontal ? (showYTitle ? style.axisY : undefined) : (showXTitle ? style.axisX : undefined),
    nameLocation: "middle",
    nameGap: horizontal ? (showY ? Math.max(14, catPx - 10) : 14) : Math.max(8, xLabelH - 2),
    nameRotate: horizontal ? 90 : 0,
    nameTextStyle: { fontSize: 10, fontWeight: "bold", color: textColor },
    axisLabel: { show: horizontal ? showY : showX, fontSize: 10, fontWeight: "bold", color: textColor, interval: 0, rotate },
    axisTick: { show: false },
    axisLine: { show: true, lineStyle: { width: 1.5, color: dark ? "rgba(255,255,255,.5)" : "rgba(0,0,0,.5)" } },
  };
  const secondaryAxis = secondary ? {
    ...valueAxis, name: showY2Title ? style.axisY2 || undefined : undefined, nameRotate: 90, position: "right", nameGap: 8, splitLine: { show: false },
    axisLabel: { ...valueAxis.axisLabel, show: style.showAxisY2Values !== false,
      formatter: (v: any) => formatAxisValue(v, axis2FormatEff, style.axis2Decimals ?? style.axisDecimals ?? 2, axis2PatternEff) },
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
