// 为应用内新建的图表生成最小可用的 Excel chart/drawing OOXML。
import type { ChartModel, ChartSeriesModel } from "./charts";
import { getLang } from "./i18n";

const NS = 'xmlns="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const colName = (c: number) => { let s = ""; c += 1; while (c > 0) { const m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; };
const sheetRef = (name: string) => `'${name.replace(/'/g, "''")}'`;
const cellRef = (name: string, col: number, row: number) => `${sheetRef(name)}!$${colName(col)}$${row + 1}`;
const rangeRef = (name: string, c0: number, r0: number, c1: number, r1: number) =>
  `${sheetRef(name)}!$${colName(c0)}$${r0 + 1}:$${colName(c1)}$${r1 + 1}`;

function cacheNum(values: any[]): string {
  const pts = values.map((v, i) => {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? `<c:pt idx="${i}"><c:v>${n}</c:v></c:pt>` : "";
  }).join("");
  return `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>${pts}</c:numCache>`;
}
function cacheStr(values: any[]): string {
  const pts = values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(String(v ?? ""))}</c:v></c:pt>`).join("");
  return `<c:strCache><c:ptCount val="${values.length}"/>${pts}</c:strCache>`;
}

function litNum(values: any[]): string {
  const pts = values.map((v, i) => {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? `<c:pt idx="${i}"><c:v>${n}</c:v></c:pt>` : "";
  }).join("");
  return `<c:numLit><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>${pts}</c:numLit>`;
}
function litStr(values: any[]): string {
  const pts = values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(String(v ?? ""))}</c:v></c:pt>`).join("");
  return `<c:strLit><c:ptCount val="${values.length}"/>${pts}</c:strLit>`;
}

function seriesXml(model: ChartModel, s: ChartSeriesModel, index: number, opts?: { labels?: boolean }): string {
  const r = model.range;
  const n = Math.max(1, s.values.length);
  const dataSheet = model.sourceSheetName || model.sheetName;
  const valCol = r ? (r.valueCols[index] ?? r.valueCols[0]) : 0;
  const catCol = r?.categoriesCol;
  const catFrom = catCol != null && r ? cellRef(dataSheet, catCol, r.dataStartRow) : "";
  // 表头行是数据起始行的上一行：range.startRow 在「合并大标题 + 表头」的选区里是标题行，不能拿来引用
  const nameFrom = r?.headerRow ? cellRef(dataSheet, r.valueCols[index] ?? r.valueCols[0], r.dataStartRow - 1) : "";
  const valRefText = s.refs?.val || (r ? rangeRef(dataSheet, valCol, r.dataStartRow, valCol, r.dataStartRow + n - 1) : "");
  const catRefText = s.refs?.cat || (catFrom && r && catCol != null ? rangeRef(dataSheet, catCol, r.dataStartRow, catCol, r.dataStartRow + n - 1) : "");
  const nameRefText = s.refs?.name || nameFrom;
  const tx = nameRefText
    ? `<c:tx><c:strRef><c:f>${esc(nameRefText)}</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${esc(s.name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>`
    : "";
  const color = model.style?.colors?.[index];
  const fill = color ? `<c:spPr><a:solidFill><a:srgbClr val="${color.replace("#", "")}"/></a:solidFill></c:spPr>` : "";
  const agg = model.aggregate === true;
  const catXml = agg
    ? `<c:cat>${litStr(s.categories)}</c:cat>`
    : (catRefText ? `<c:cat><c:strRef><c:f>${esc(catRefText)}</c:f>${cacheStr(s.categories)}</c:strRef></c:cat>` : "");
  const valXml = agg
    ? `<c:val>${litNum(s.values)}</c:val>`
    : `<c:val><c:numRef><c:f>${esc(valRefText)}</c:f>${cacheNum(s.values)}</c:numRef></c:val>`;
  // 只有折线系列允许 <c:marker>（柱/饼/面积系列没有这个元素），且必须排在 cat/val 之前：
  // CT_LineSer 的顺序是 tx, spPr, marker, dPt, dLbls, ..., cat, val, smooth。
  const lineSeries = s.type === "line" && model.kind !== "area";
  const marker = lineSeries ? '<c:marker><c:symbol val="circle"/></c:marker>' : "";
  // 不开平滑时显式写 smooth=0，否则 WPS/Excel 按默认把折线画成平滑曲线，和预览不一致
  const smooth = lineSeries ? `<c:smooth val="${s.smooth ? 1 : 0}"/>` : "";
  // 该系列的单元格是百分比/千分位格式时，系列级 dLbls 用同一格式（覆盖图表级 numFmt），
  // 这样导出后 Excel/WPS 里也显示 12.50% 而不是 0.13。
  const chartFmt = numFmtCode(model.style?.dataLabelDecimals ?? 2);
  const seriesFmt = s.numberFormat ? patternFormatCode(s.numberFormat, model.style?.dataLabelDecimals ?? 2) : "";
  const labelPos = model.style?.dataLabelPosition === "center" ? "ctr" : "t";
  const seriesLabels = opts?.labels !== false && model.style?.dataLabels && seriesFmt && seriesFmt !== chartFmt
    ? `<c:dLbls>${labelSwitches(seriesFmt, labelPos)}</c:dLbls>` : "";
  return `<c:ser><c:idx val="${index}"/><c:order val="${index}"/>${tx}${fill}${marker}${seriesLabels}` + catXml + valXml + smooth + `</c:ser>`;
}

/** 气泡系列：CT_BubbleSer 用 xVal/yVal/bubbleSize 三个数值源（cat/val 不是气泡图的元素）。 */
function bubbleSeriesXml(model: ChartModel, s: ChartSeriesModel, index: number): string {
  const r = model.range;
  const n = Math.max(1, s.values.length);
  const dataSheet = model.sourceSheetName || model.sheetName;
  const valCol = r ? (r.valueCols[index] ?? r.valueCols[0]) : 0;
  const valRefText = s.refs?.val || (r ? rangeRef(dataSheet, valCol, r.dataStartRow, valCol, r.dataStartRow + n - 1) : "");
  const nameRefText = s.refs?.name || (r?.headerRow ? cellRef(dataSheet, r.valueCols[index] ?? r.valueCols[0], r.dataStartRow - 1) : "");
  const tx = nameRefText
    ? `<c:tx><c:strRef><c:f>${esc(nameRefText)}</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${esc(s.name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>`
    : "";
  const color = model.style?.colors?.[index];
  const fill = color ? `<c:spPr><a:solidFill><a:srgbClr val="${color.replace("#", "")}"/></a:solidFill></c:spPr>` : "";
  const yVal = model.aggregate
    ? `<c:yVal>${litNum(s.values)}</c:yVal>`
    : `<c:yVal><c:numRef><c:f>${esc(valRefText)}</c:f>${cacheNum(s.values)}</c:numRef></c:yVal>`;
  // 分类是纯文本时 numRef 会解析成 0，气泡全挤在 x=0；这种情况用序号 1..n 的 numLit
  const catNums = s.categories.map((c) => (c === null || c === undefined || c === "" ? NaN : Number(c)));
  const numericCats = catNums.length > 0 && catNums.every(Number.isFinite);
  const catCol = r?.categoriesCol;
  const catRefText = s.refs?.cat || (r && catCol != null ? rangeRef(dataSheet, catCol, r.dataStartRow, catCol, r.dataStartRow + n - 1) : "");
  const xVal = !model.aggregate && numericCats && catRefText
    ? `<c:xVal><c:numRef><c:f>${esc(catRefText)}</c:f>${cacheNum(catNums)}</c:numRef></c:xVal>`
    : `<c:xVal>${litNum(Array.from({ length: n }, (_, i) => i + 1))}</c:xVal>`;
  const size = model.series[1];
  let sizeXml: string;
  if (size && size.values.length && !model.aggregate) {
    const sizeCol = r ? (r.valueCols[1] ?? valCol) : 0;
    const sizeRef = size.refs?.val || (r ? rangeRef(dataSheet, sizeCol, r.dataStartRow, sizeCol, r.dataStartRow + n - 1) : "");
    sizeXml = `<c:bubbleSize><c:numRef><c:f>${esc(sizeRef)}</c:f>${cacheNum(size.values)}</c:numRef></c:bubbleSize>`;
  } else {
    sizeXml = `<c:bubbleSize>${litNum(new Array(n).fill(1))}</c:bubbleSize>`;
  }
  return `<c:ser><c:idx val="${index}"/><c:order val="${index}"/>${tx}${fill}${xVal}${yVal}${sizeXml}<c:bubble3D val="0"/></c:ser>`;
}

function numFmtCode(decimals = 0): string {
  const d = Math.max(0, Math.min(4, Number(decimals) || 0));
  return d > 0 ? `0.${"0".repeat(d)}` : "General";
}
/** 单元格数字格式 → chart numFmt 的 formatCode（保留百分比/千分位/单位，识别不了回退到小数位设置） */
function patternFormatCode(pattern: string | undefined, decimals = 0): string {
  const fallback = numFmtCode(decimals);
  if (!pattern) return fallback;
  const section = String(pattern).split(";")[0] ?? "";
  const plain = section.replace(/\[[^\]]*\]/g, "");
  if (/[ymdhs]/i.test(plain.replace(/"[^"]*"/g, "")) || plain.includes("@") || !/[0#]/.test(plain)) return fallback;
  return plain;
}
function labelSwitches(formatCode: string, pos: string): string {
  // 省略的开关会被办公软件当成“开启”（WPS 会显示成“系列名, 分类, 数值”，饼图还多一个占比），
  // 所以这里只开 showVal，其余显式写 0。
  return `<c:numFmt formatCode="${esc(formatCode)}" sourceLinked="0"/><c:dLblPos val="${pos}"/>` +
    `<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/>`;
}
function dataLabelsXml(model: ChartModel, formatCode?: string): string {
  if (!model.style?.dataLabels) return "";
  const pos = model.style.dataLabelPosition === "center" ? "ctr" : "t";
  return `<c:dLbls>${labelSwitches(formatCode ?? numFmtCode(model.style.dataLabelDecimals ?? 2), pos)}</c:dLbls>`;
}
function axisTitle(text: string | undefined): string {
  return text ? `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:pPr algn="ctr"/><a:r><a:rPr b="1"/><a:t>${esc(text)}</a:t></a:r></a:p></c:rich></c:tx></c:title>` : "";
}
function axisTextProps(): string {
  // 文字语言标记跟界面语言走（zh-CN / en-US），影响 Excel 里的拼写检查与字体回退
  return `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr b="1"/></a:pPr><a:endParaRPr lang="${getLang()}"/></a:p></c:txPr>`;
}
function titleXml(model: ChartModel): string {
  if (!model.title && !model.style?.subtitle) return "";
  const title = model.title ? `<a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="1300" b="1"/><a:t>${esc(model.title)}</a:t></a:r></a:p>` : "";
  const subtitle = model.style?.subtitle ? `<a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="900"/><a:t>${esc(model.style.subtitle)}</a:t></a:r></a:p>` : "";
  return `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/>${title}${subtitle}</c:rich></c:tx></c:title>`;
}
function axesXml(model: ChartModel): string {
  const horizontal = model.horizontal;
  const axisNums = model.series.flatMap((s) => s.values).map((v) => Number(v)).filter(Number.isFinite);
  const axisDecimals = axisNums.length && axisNums.every((v) => Number.isInteger(v)) ? 0 : (model.style?.axisDecimals ?? 2);
  const primarySeries = model.series.find((s) => (s.axis ?? "primary") === "primary");
  const secondarySeries = model.series.find((s) => s.axis === "secondary");
  // 数值轴沿用数值列的单元格格式（百分比/千分位）；用户显式选了单位（万/亿/百分比）时以用户选择为准
  const numFmt = (model.style?.axisFormat ?? "raw") === "raw"
    ? patternFormatCode(primarySeries?.numberFormat, axisDecimals)
    : numFmtCode(axisDecimals);
  const fmt = numFmt !== "General" ? `<c:numFmt formatCode="${esc(numFmt)}" sourceLinked="0"/>` : "";
  const axis2Decimals = axisNums.length && axisNums.every((v) => Number.isInteger(v)) ? 0 : (model.style?.axis2Decimals ?? model.style?.axisDecimals ?? 2);
  const numFmt2 = (model.style?.axis2Format ?? model.style?.axisFormat ?? "raw") === "raw"
    ? patternFormatCode(secondarySeries?.numberFormat ?? primarySeries?.numberFormat, axis2Decimals)
    : numFmtCode(axis2Decimals);
  const showTitles = model.style?.showAxisTitles !== false;
  const showXTitle = showTitles && model.style?.showAxisXTitle !== false;
  const showYTitle = showTitles && model.style?.showAxisYTitle !== false;
  const showY2Title = showTitles && model.style?.showAxisY2Title !== false;
  const catTitleXml = horizontal
    ? (showYTitle ? axisTitle(model.style?.axisY) : "")
    : (showXTitle ? axisTitle(model.style?.axisX) : "");
  const valTitleXml = horizontal
    ? (showXTitle ? axisTitle(model.style?.axisX) : "")
    : (showYTitle ? axisTitle(model.style?.axisY) : "");
  const hideX = model.style?.showAxisXValues === false ? '<c:tickLblPos val="none"/>' : "";
  const hideY = model.style?.showAxisYValues === false ? '<c:tickLblPos val="none"/>' : "";
  const hideY2 = model.style?.showAxisY2Values === false ? '<c:tickLblPos val="none"/>' : "";
  const catTicks = horizontal ? hideY : hideX;
  const valTicks = horizontal ? hideX : hideY;
  if (model.kind === "bubble") {
    // 气泡图的横轴是数值轴（两个 valAx），不是分类轴
    const xFmt = (model.style?.axisFormat ?? "raw") === "raw" ? "" : `<c:numFmt formatCode="${esc(numFmtCode(axisDecimals))}" sourceLinked="0"/>`;
    return `<c:valAx><c:axId val="10"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/>${showXTitle ? axisTitle(model.style?.axisX) : ""}${xFmt}${hideX}${axisTextProps()}<c:crossAx val="100"/><c:crosses val="autoZero"/></c:valAx>` +
      `<c:valAx><c:axId val="100"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/>${showYTitle ? axisTitle(model.style?.axisY) : ""}${fmt}${hideY}${axisTextProps()}<c:crossAx val="10"/><c:crosses val="autoZero"/></c:valAx>`;
  }
  // 元素顺序必须按 EG_AxShared：axId, scaling, delete, axPos, (gridlines), title, numFmt,
  // majorTickMark, minorTickMark, tickLblPos, spPr, txPr, crossAx, crosses。顺序错了 Excel 会认为图表损坏。
  const primary = `<c:catAx><c:axId val="10"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="${horizontal ? "l" : "b"}"/>${catTitleXml}${catTicks}${axisTextProps()}<c:crossAx val="100"/><c:crosses val="autoZero"/></c:catAx>` +
    `<c:valAx><c:axId val="100"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="${horizontal ? "b" : "l"}"/>${valTitleXml}${fmt}${valTicks}${axisTextProps()}<c:crossAx val="10"/><c:crosses val="autoZero"/></c:valAx>`;
  if (model.kind === "combo" && model.secondaryAxis) {
    // 次分类轴隐藏（delete 必须在 axPos 之前），crosses=max 让次数值轴落到右侧；
    // 次数值轴同样 crosses=max，否则会和主轴挤在左侧。
    return primary +
      `<c:catAx><c:axId val="20"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="1"/><c:axPos val="${horizontal ? "l" : "b"}"/><c:crossAx val="200"/><c:crosses val="max"/></c:catAx>` +
      `<c:valAx><c:axId val="200"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="r"/>${showY2Title ? axisTitle(model.style?.axisY2) : ""}${numFmt2 !== "General" ? `<c:numFmt formatCode="${esc(numFmt2)}" sourceLinked="0"/>` : ""}${hideY2}${axisTextProps()}<c:crossAx val="20"/><c:crosses val="max"/></c:valAx>`;
  }
  return primary;
}
function plotXml(model: ChartModel): string {
  if (model.kind === "pie" || model.kind === "doughnut") {
    const s = seriesXml(model, model.series[0], 0);
    const tag = model.kind === "doughnut" ? "doughnutChart" : "pieChart";
    return `<c:${tag}><c:varyColors val="1"/>${s}${dataLabelsXml(model)}${model.kind === "doughnut" ? '<c:holeSize val="50"/>' : '<c:firstSliceAng val="0"/>'}</c:${tag}>`;
  }
  if (model.kind === "bubble") {
    const s = model.series[0];
    if (s) {
      return `<c:bubbleChart><c:varyColors val="0"/>${bubbleSeriesXml(model, s, 0)}<c:bubbleScale val="100"/><c:showNegBubbles val="0"/><c:axId val="10"/><c:axId val="100"/></c:bubbleChart>` + axesXml(model);
    }
  }
  if (model.kind === "heatmap") {
    // 2D surface（wireframe=0）配合色阶在 Excel 里近似热力图
    return `<c:surfaceChart><c:wireframe val="0"/>${model.series.map((s, i) => seriesXml(model, s, i, { labels: false })).join("")}<c:axId val="10"/><c:axId val="100"/></c:surfaceChart>` + axesXml(model);
  }
  const grouping = model.grouping || "clustered";
  const bars = model.series.map((s, i) => ({ s, i })).filter(({ s }) => s.type === "bar");
  const lines = model.series.map((s, i) => ({ s, i })).filter(({ s }) => s.type === "line");
  let out = "";
  if (model.kind === "area") {
    out += `<c:areaChart><c:grouping val="${grouping === "percentStacked" ? "percentStacked" : grouping === "stacked" ? "stacked" : "standard"}"/>${model.series.map((s, i) => seriesXml(model, s, i)).join("")}${dataLabelsXml(model)}<c:axId val="10"/><c:axId val="100"/></c:areaChart>`;
  } else if (model.kind === "line") {
    out += `<c:lineChart><c:grouping val="${grouping === "percentStacked" ? "percentStacked" : grouping === "stacked" ? "stacked" : "standard"}"/>${model.series.map((s, i) => seriesXml(model, s, i)).join("")}${dataLabelsXml(model)}<c:marker val="1"/><c:smooth val="0"/><c:axId val="10"/><c:axId val="100"/></c:lineChart>`;
  } else if (bars.length) {
    out += `<c:barChart><c:barDir val="${model.horizontal ? "bar" : "col"}"/><c:grouping val="${grouping === "standard" ? "clustered" : grouping}"/><c:varyColors val="0"/>${bars.map(({ s, i }) => seriesXml(model, s, i)).join("")}${dataLabelsXml(model)}<c:gapWidth val="150"/><c:axId val="10"/><c:axId val="100"/></c:barChart>`;
  }
  if (lines.length && model.kind === "combo") {
    const ax1 = model.secondaryAxis ? "20" : "10";
    const ax2 = model.secondaryAxis ? "200" : "100";
    out += `<c:lineChart><c:grouping val="standard"/>${lines.map(({ s, i }) => seriesXml(model, s, i)).join("")}${dataLabelsXml(model)}<c:marker val="1"/><c:smooth val="0"/><c:axId val="${ax1}"/><c:axId val="${ax2}"/></c:lineChart>`;
  }
  return out + axesXml(model);
}

function encodeStyle(style: any): string {
  try {
    const json = JSON.stringify(style ?? {});
    if (typeof Buffer !== "undefined") return Buffer.from(json, "utf8").toString("base64");
    return btoa(unescape(encodeURIComponent(json)));
  } catch { return ""; }
}
function styleExtension(style: any, kind?: string, aggregateFunc?: string, seriesAxes?: string[]): string {
  const b64 = encodeStyle({ __style: style ?? {}, __kind: kind, __aggregateFunc: aggregateFunc, __seriesAxes: seriesAxes });
  if (!b64) return "";
  return `<c:extLst><c:ext uri="urn:sheetpi:chart-style:1"><sx:style xmlns:sx="urn:sheetpi:chart-style:1">${b64}</sx:style></c:ext></c:extLst>`;
}

export function buildChartXml(model: ChartModel): string {
  return `<c:chartSpace ${NS}><c:chart>${titleXml(model)}<c:plotArea><c:layout/>${plotXml(model)}</c:plotArea>` +
    `${model.style?.legend === "none" ? "" : `<c:legend><c:legendPos val="${{ top: "t", bottom: "b", right: "r", leftTop: "l", rightTop: "tr", none: "r" }[model.style?.legend ?? "right"]}"/>${model.style?.legendInside ? '<c:overlay val="1"/>' : ""}</c:legend>`}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>${styleExtension(model.style, model.kind, model.aggregateFunc, model.series.map((x) => x.axis ?? "primary"))}</c:chartSpace>`;
}

export function buildChartAnchor(model: ChartModel, rid: string, id: number, prefix = "xdr:"): string {
  const p = prefix;
  const cx = Math.round((model.anchor.width ?? 480) * 9525);
  const cy = Math.round((model.anchor.height ?? 300) * 9525);
  // 格内的偏移（拖动对齐留下的）写进 colOff / rowOff，单位 EMU
  const colOff = Math.round((model.anchor.offX ?? 0) * 9525);
  const rowOff = Math.round((model.anchor.offY ?? 0) * 9525);
  return `<${p}oneCellAnchor><${p}from><${p}col>${model.anchor.col}</${p}col><${p}colOff>${colOff}</${p}colOff><${p}row>${model.anchor.row}</${p}row><${p}rowOff>${rowOff}</${p}rowOff></${p}from>` +
    `<${p}ext cx="${cx}" cy="${cy}"/><${p}graphicFrame><${p}nvGraphicFramePr><${p}cNvPr id="${id}" name="Chart ${id}"/><${p}cNvGraphicFramePr/></${p}nvGraphicFramePr><${p}xfrm/>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rid}"/></a:graphicData></a:graphic></${p}graphicFrame><${p}clientData/></${p}oneCellAnchor>`;
}

/** 导入图表移动后，把新锚点写回原始 drawing XML（保留图片和其他图表）。 */
export function patchDrawingAnchors(xml: string, relsXml: string, models: ChartModel[]): string {
  const rels = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const id = m[0].match(/\bId="([^"]+)"/)?.[1];
    const target = m[0].match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target && /\bType="[^"]*\/chart"/.test(m[0])) {
      rels.set(id, target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : target.startsWith("../") ? `xl/${target.slice(3)}` : `xl/${target}`);
    }
  }
  const byPath = new Map<string, ChartModel>();
  for (const m of models) if (m.anchorMoved && m.rawPath) byPath.set(m.rawPath, m);
  if (!byPath.size) return xml;
  let out = xml;
  for (const tag of ["oneCellAnchor", "twoCellAnchor", "absoluteAnchor"]) {
    const re = new RegExp(`<(?:xdr:)?${tag}\\b[\\s\\S]*?<\\/(?:xdr:)?${tag}>`, "g");
    out = out.replace(re, (block) => {
      const rid = block.match(/<c:chart\b[^>]*r:id="([^"]+)"/)?.[1] ?? block.match(/<chart\b[^>]*r:id="([^"]+)"/)?.[1];
      const path = rid ? rels.get(rid) : undefined;
      const model = path ? byPath.get(path) : undefined;
      if (!model) return block;
      const from = block.match(/<(?:[a-z]+:)?from>([\s\S]*?)<\/(?:[a-z]+:)?from>/)?.[1];
      if (!from) return block;
      const oldCol = Number(from.match(/<(?:[a-z]+:)?col>(\d+)<\/(?:[a-z]+:)?col>/)?.[1] ?? 0);
      const oldRow = Number(from.match(/<(?:[a-z]+:)?row>(\d+)<\/(?:[a-z]+:)?row>/)?.[1] ?? 0);
      const dCol = model.anchor.col - oldCol, dRow = model.anchor.row - oldRow;
      let b = block.replace(/(<(?:[a-z]+:)?from>[\s\S]*?<(?:[a-z]+:)?col>)(\d+)(<\/(?:[a-z]+:)?col>)/, `$1${model.anchor.col}$3`);
      b = b.replace(/(<(?:[a-z]+:)?from>[\s\S]*?<(?:[a-z]+:)?row>)(\d+)(<\/(?:[a-z]+:)?row>)/, `$1${model.anchor.row}$3`);
      // 拖动对齐留下的格内偏移（像素换回 EMU）
      if (model.anchor.offX != null) b = b.replace(/(<(?:[a-z]+:)?from>[\s\S]*?<(?:[a-z]+:)?colOff>)(\d+)(<\/(?:[a-z]+:)?colOff>)/, `$1${Math.round(model.anchor.offX * 9525)}$3`);
      if (model.anchor.offY != null) b = b.replace(/(<(?:[a-z]+:)?from>[\s\S]*?<(?:[a-z]+:)?rowOff>)(\d+)(<\/(?:[a-z]+:)?rowOff>)/, `$1${Math.round(model.anchor.offY * 9525)}$3`);
      const to = b.match(/<(?:[a-z]+:)?to>([\s\S]*?)<\/(?:[a-z]+:)?to>/)?.[1];
      if (to) {
        const toCol = Number(to.match(/<(?:[a-z]+:)?col>(\d+)<\/(?:[a-z]+:)?col>/)?.[1] ?? 0);
        const toRow = Number(to.match(/<(?:[a-z]+:)?row>(\d+)<\/(?:[a-z]+:)?row>/)?.[1] ?? 0);
        b = b.replace(/(<(?:[a-z]+:)?to>[\s\S]*?<(?:[a-z]+:)?col>)(\d+)(<\/(?:[a-z]+:)?col>)/, `$1${toCol + dCol}$3`);
        b = b.replace(/(<(?:[a-z]+:)?to>[\s\S]*?<(?:[a-z]+:)?row>)(\d+)(<\/(?:[a-z]+:)?row>)/, `$1${toRow + dRow}$3`);
      }
      // 缩放过的图（拖手柄改了宽高）：模型已按「大小」记（width / height，toCol / toRow 已删），
      // 原始 drawing 里的锚点要同步改写，否则存盘再打开会弹回旧尺寸。
      // 两格锚定换成单格锚定 + ext（大小固定，Excel 里对应「随格子移动、不随格子变尺寸」）；
      // 本来就是单格 / 绝对锚定的直接改 ext 的 cx / cy。像素换 EMU（1px = 9525 EMU）。
      const wPx = model.anchor.width, hPx = model.anchor.height;
      if (wPx != null && hPx != null && model.anchor.toCol == null && model.anchor.toRow == null) {
        const cx = Math.max(9525, Math.round(wPx * 9525));
        const cy = Math.max(9525, Math.round(hPx * 9525));
        const two = b.match(/^<((?:xdr:)?)twoCellAnchor\b[^>]*>/);
        if (two) {
          const p = two[1];
          b = b.replace(/^<((?:xdr:)?)twoCellAnchor\b[^>]*>/, `<${p}oneCellAnchor>`);
          b = b.replace(`</${p}twoCellAnchor>`, `</${p}oneCellAnchor>`);
          b = b.replace(new RegExp(`<${p}to>[\\s\\S]*?</${p}to>`), "");
          b = b.replace(new RegExp(`</${p}from>`), `</${p}from><${p}ext cx="${cx}" cy="${cy}"/>`);
        } else {
          b = b.replace(/(<(?:[a-z]+:)?ext\b[^>]*cx=")(\d+)(")/, `$1${cx}$3`);
          b = b.replace(/(<(?:[a-z]+:)?ext\b[^>]*cy=")(\d+)(")/, `$1${cy}$3`);
        }
      }
      return b;
    });
  }
  return out;
}

export function buildDrawingRoot(): string {
  return `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"></xdr:wsDr>`;
}

export function drawingPrefix(xml: string): string {
  return /<xdr:wsDr\b/.test(xml) ? "xdr:" : "";
}
export function appendAnchor(xml: string, anchor: string): string {
  const p = drawingPrefix(xml);
  const close = p ? "</xdr:wsDr>" : "</wsDr>";
  let out = xml;
  if (!/xmlns:c=/.test(out)) out = out.replace(/<[^>]*wsDr\b[^>]*>/, (root) => root.replace(/\/?>$/, (m) => ` xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"${m}`));
  return out.replace(close, anchor + close);
}
