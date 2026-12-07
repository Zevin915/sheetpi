// xlsx 图表解析（只读模型）：drawing 锚点 + chart XML 系列/分类/数值。
// 渲染用 ECharts；保存时保留原始 drawing/chart 部件（见 convert.ts 的 reattachCharts）。
import JSZip from "jszip";
import { appendAnchor, buildChartAnchor, buildChartXml, buildDrawingRoot, drawingPrefix, patchDrawingAnchors } from "./chartWrite";
import { t, tf } from "./i18n";

export interface ChartSeriesModel {
  name: string;
  categories: any[];
  values: any[];
  type: "bar" | "line" | "pie";
  stack?: string;
  horizontal?: boolean;
  axis?: "primary" | "secondary";
  smooth?: boolean;
  dashed?: boolean;
  area?: boolean;
  refs?: { name?: string; cat?: string; val?: string };
  /** 源单元格的数字格式（如 "0.00%"、"#,##0.00"）：预览据此显示百分比/千分位 */
  numberFormat?: string;
}
export type ChartValueFormat = "raw" | "wan" | "yi" | "percent";
export type ChartAggregateFunc = "sum" | "count" | "avg" | "min" | "max";
export type ChartLegendPos = "top" | "bottom" | "right" | "leftTop" | "rightTop" | "none";
export interface ChartStyle {
  palette?: string;
  colors?: string[];
  legend?: ChartLegendPos;
  legendInside?: boolean;
  dataLabels?: boolean;
  dataLabelPosition?: "center" | "top";
  dataLabelDecimals?: number;
  dataLabelFormat?: ChartValueFormat;
  barDataLabels?: boolean;
  barDataLabelPosition?: "center" | "top";
  barDataLabelDecimals?: number;
  barDataLabelFormat?: ChartValueFormat;
  lineDataLabels?: boolean;
  lineDataLabelPosition?: "center" | "top";
  lineDataLabelDecimals?: number;
  lineDataLabelFormat?: ChartValueFormat;
  axisFormat?: ChartValueFormat;
  axisDecimals?: number;
  axis2Format?: ChartValueFormat;
  axis2Decimals?: number;
  showAxisXValues?: boolean;
  showAxisYValues?: boolean;
  showAxisY2Values?: boolean;
  showAxisTitles?: boolean;
  linkLabelAxisFormat?: boolean;
  showAxisXTitle?: boolean;
  showAxisYTitle?: boolean;
  showAxisY2Title?: boolean;
  legendBorder?: boolean;
  axisX?: string;
  axisY?: string;
  axisY2?: string;
  subtitle?: string;
  seriesNames?: string[];
  secondaryAxis?: boolean;
}
export interface ChartAnchor {
  col: number; row: number;
  colOff?: number; rowOff?: number;
  toCol?: number; toRow?: number;
  width?: number; height?: number;
  /** AI 建图时放在数据的右侧还是下方（右侧剩下的列放不下时放下方）；界面建的图没有这一项 */
  placement?: "right" | "below";
  /** 拖动对齐后留在格子里的像素偏移（自动吸附到别的图表的边 / 中线时用）；保存到 xlsx 时写进 colOff / rowOff */
  offX?: number;
  offY?: number;
}
export interface ChartRange {
  startRow: number; startCol: number; endRow: number; endCol: number;
  headerRow: boolean; headerCol: boolean;
  dataStartRow: number; dataStartCol: number;
  categoriesCol?: number;
  valueCols: number[];
}
export interface ChartModel {
  id: string;
  sheetId: string;
  sheetName: string;
  title: string;
  kind: "bar" | "line" | "pie" | "doughnut" | "area" | "combo" | "heatmap" | "bubble";
  horizontal: boolean;
  grouping: "clustered" | "stacked" | "percentStacked" | "standard" | "";
  series: ChartSeriesModel[];
  anchor: ChartAnchor;
  source?: "imported" | "created";
  sourceSheetName?: string;
  /** 数据来源表的 sheetId：改名后按 id 对齐 sourceSheetName（老记录没有此字段，对齐时按旧名兜底） */
  sourceSheetId?: string;
  range?: ChartRange;
  rawPath?: string;
  edited?: boolean;
  anchorMoved?: boolean;
  aggregate?: boolean;
  aggregateFunc?: ChartAggregateFunc;
  secondaryAxis?: boolean;
  style?: ChartStyle;
}
export interface ChartDrawingRaw {
  sheetId: string;
  sheetName: string;
  /** 导入时图表 XML 里的表名 → 对应的 sheetId（改名后按 id 找回当前名，导出时改写图表引用用） */
  sheetNames?: Record<string, string>;
  drawingPath: string;
  drawingXml: string;
  drawingRelsPath?: string;
  drawingRelsXml?: string;
  charts: { path: string; xml: string; relsPath?: string; relsXml?: string }[];
  media?: { path: string; base64: string; extension: string }[];
}
export interface ChartImageRaw {
  sheetId: string;
  sheetName: string;
  base64: string;
  extension: string;
  anchor: ChartAnchor;
}
export interface ChartParseResult {
  models: ChartModel[];
  drawings: ChartDrawingRaw[];
  images: ChartImageRaw[];
  /** 应用内不支持渲染、但保存时会原样保留的图表类型（供界面层提示用户） */
  unsupported?: { sheetName: string; type: string }[];
}

const MONTHS = new Set(["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"]);
function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function normalizePart(p: string): string {
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}
function resolvePart(base: string, target: string): string {
  if (target.startsWith("/")) return normalizePart(target.slice(1));
  if (target.startsWith("xl/")) return normalizePart(target);
  const dir = base.slice(0, base.lastIndexOf("/"));
  return normalizePart(`${dir}/${target}`);
}

function unesc(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}
function textOf(xml: string): string {
  const out: string[] = [];
  for (const m of xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)) out.push(unesc(m[1]));
  return out.join("");
}
function tagBlock(xml: string, tag: string): string[] {
  const re = new RegExp(`<(?:c:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:c:)?${tag}>`, "g");
  const out: string[] = [];
  for (const m of xml.matchAll(re)) out.push(m[1]);
  return out;
}
function attr(tag: string, name: string): string | undefined {
  return tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];
}
function chartRefText(block: string): string | undefined {
  const f = block.match(/<(?:c:)?f[^>]*>([\s\S]*?)<\/(?:c:)?f>/)?.[1];
  return f ? unesc(f.trim()) : undefined;
}
function cacheValues(block: string): any[] {
  const cache = block.match(/<(?:c:)?(?:numCache|strCache|numLit|strLit)\b[\s\S]*?<\/(?:c:)?(?:numCache|strCache|numLit|strLit)>/)?.[0];
  if (!cache) return [];
  const out: any[] = [];
  for (const m of cache.matchAll(/<(?:c:)?pt\b[^>]*>([\s\S]*?)<\/(?:c:)?pt>/g)) {
    const v = m[1].match(/<(?:c:)?v[^>]*>([\s\S]*?)<\/(?:c:)?v>/)?.[1];
    if (v != null) out.push(unesc(v));
  }
  return out;
}
function colToNum(s: string): number {
  let n = 0;
  for (const ch of s.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
function parseRef(ref: string): { sheet?: string; c0: number; r0: number; c1: number; r1: number } | null {
  const m = ref.replace(/^=/, "").trim().match(/^(?:'((?:[^']|'')+)'|([^!]+))!\$?([A-Za-z]+)\$?(\d+)(?::\$?([A-Za-z]+)\$?(\d+))?$/);
  if (!m) return null;
  const sheet = (m[1]?.replace(/''/g, "'") ?? m[2] ?? "").trim();
  return {
    sheet,
    c0: colToNum(m[3]), r0: Number(m[4]) - 1,
    c1: m[5] ? colToNum(m[5]) : colToNum(m[3]),
    r1: m[6] ? Number(m[6]) - 1 : Number(m[4]) - 1,
  };
}
function resolveRef(ref: string | undefined, sheetName: string, data: Map<string, any>): any[] {
  if (!ref) return [];
  const p = parseRef(ref);
  if (!p) return [];
  const sd = data.get(p.sheet ?? sheetName) ?? data.get(sheetName);
  if (!sd) return [];
  const out: any[] = [];
  for (let r = p.r0; r <= p.r1; r++) {
    const row = sd.cellData?.[r] ?? {};
    for (let c = p.c0; c <= p.c1; c++) {
      const cell = row[c];
      let v = cell && typeof cell === "object" ? cell.v : cell;
      if (typeof v === "string" && MONTHS.has(v)) v = v;
      out.push(v ?? null);
    }
  }
  return out;
}
/** 应用内只渲染 bar/line/pie/doughnut/area；其余（散点、雷达、气泡、3D 等）在 plotArea 里是独立 tag。
 *  这里按 chart XML 里的 xxxChart 元素把不支持的类型名原样列出来（如 scatterChart、radarChart）。 */
const SUPPORTED_CHART_TAGS = new Set(["barChart", "lineChart", "pieChart", "doughnutChart", "areaChart"]);
function unsupportedChartTypes(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(/<(?:c:)?([A-Za-z0-9]+Chart)\b/g)) {
    if (!SUPPORTED_CHART_TAGS.has(m[1]) && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/** 读 xlsx 的所有图表 drawing/chart 原始部件，返回模型 + 保存所需的原始 XML */
export async function parseXlsxCharts(buffer: ArrayBuffer, sheets: any[]): Promise<ChartParseResult> {
  const zip = await JSZip.loadAsync(buffer);
  const data = new Map<string, any>();
  for (const s of sheets) data.set(s.name, s);
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  const wbRels = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wbXml || !wbRels) return { models: [], drawings: [], images: [] };
  const relMap = new Map<string, string>();
  for (const m of wbRels.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const id = attr(m[0], "Id"), target = attr(m[0], "Target");
    if (id && target) relMap.set(id, target.replace(/^\//, ""));
  }
  const sheetPaths: { name: string; path: string }[] = [];
  for (const m of wbXml.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const name = attr(m[0], "name"), rid = attr(m[0], "r:id");
    const target = rid ? relMap.get(rid) : undefined;
    if (name && target) sheetPaths.push({ name: unesc(name), path: resolvePart("xl/workbook.xml", target) });
  }
  const byName = new Map<string, any>(sheets.map((s) => [s.name, s]));
  // 图表 XML 里的表名是导入时的工作簿表名；把「原始名 → sheetId」存下来，
  // 导出时即使源表被改名，也能按 id 找到当前名来改写引用。
  const sheetIdsByName: Record<string, string> = {};
  for (const s of sheets) if (s?.name && s?.id) sheetIdsByName[s.name] = s.id;
  const models: ChartModel[] = [];
  const drawings: ChartDrawingRaw[] = [];
  const images: ChartImageRaw[] = [];
  const unsupported: { sheetName: string; type: string }[] = [];

  for (const sp of sheetPaths) {
    const sd = byName.get(sp.name);
    if (!sd) continue;
    const relPath = sp.path.replace(/^xl\/worksheets\//, "xl/worksheets/_rels/").replace(/\.xml$/, ".xml.rels");
    const sheetRels = await zip.file(relPath)?.async("string");
    if (!sheetRels) continue;
    const drawingRel = [...sheetRels.matchAll(/<Relationship\b[^>]*\/?>/g)].map((m) => m[0])
      .find((tag) => (attr(tag, "Type") ?? "").endsWith("/drawing") && !!attr(tag, "Target"));
    if (!drawingRel) continue;
    const target = attr(drawingRel, "Target")!;
    const drawingPath = resolvePart(sp.path, target);
    const drawingXml = await zip.file(drawingPath)?.async("string");
    if (!drawingXml) continue;
    const drawingRelsPath = drawingPath.replace(/^xl\/drawings\//, "xl/drawings/_rels/").replace(/\.xml$/, ".xml.rels");
    const drawingRelsXml = await zip.file(drawingRelsPath)?.async("string");
    const chartRelMap = new Map<string, string>();
    const imageRelMap = new Map<string, string>();
    const media: ChartDrawingRaw["media"] = [];
    for (const m of (drawingRelsXml ?? "").matchAll(/<Relationship\b[^>]*\/?>/g)) {
      const id = attr(m[0], "Id"), t = attr(m[0], "Target"), type = attr(m[0], "Type") ?? "";
      if (!id || !t) continue;
      const path = resolvePart(drawingPath, t);
      if (type.endsWith("/chart")) chartRelMap.set(id, path);
      else if (type.endsWith("/image")) {
        imageRelMap.set(id, path);
        const bytes = await zip.file(path)?.async("uint8array");
        if (bytes) media.push({ path, base64: bytesToBase64(bytes), extension: (path.split(".").pop() || "png").toLowerCase() });
      }
    }
    const chartParts: ChartDrawingRaw["charts"] = [];
    for (const [_rid, path] of chartRelMap) {
      const xml = await zip.file(path)?.async("string");
      if (!xml) continue;
      const relsPath = path.replace(/^xl\/charts\//, "xl/charts/_rels/").replace(/\.xml$/, ".xml.rels");
      chartParts.push({ path, xml, relsPath, relsXml: await zip.file(relsPath)?.async("string") });
      for (const type of unsupportedChartTypes(xml)) unsupported.push({ sheetName: sp.name, type });
    }
    const raw: ChartDrawingRaw = { sheetId: sd.id, sheetName: sp.name, sheetNames: sheetIdsByName, drawingPath, drawingXml, drawingRelsPath, drawingRelsXml, charts: chartParts, media };
    drawings.push(raw);

    // 从 drawing 中找每个 chart 的锚点
    let ci = 0;
    for (const anchorTag of ["oneCellAnchor", "twoCellAnchor", "absoluteAnchor"]) {
      const re = new RegExp(`<(?:xdr:)?${anchorTag}\\b[^>]*>([\\s\\S]*?)</(?:xdr:)?${anchorTag}>`, "g");
      for (const am of drawingXml.matchAll(re)) {
        const body = am[1];
        const chartId = body.match(/<(?:c:)?chart\b[^>]*r:id="([^"]+)"/)?.[1];
        if (!chartId) continue;
        const chartPath = chartRelMap.get(chartId);
        const chart = chartParts.find((p) => p.path === chartPath);
        if (!chart) continue;
        const from = body.match(/<(?:xdr:)?from>([\s\S]*?)<\/(?:xdr:)?from>/)?.[1] ?? "";
        const to = body.match(/<(?:xdr:)?to>([\s\S]*?)<\/(?:xdr:)?to>/)?.[1] ?? "";
        const col = Number(from.match(/<(?:xdr:)?col>(\d+)<\/(?:xdr:)?col>/)?.[1] ?? 0);
        const row = Number(from.match(/<(?:xdr:)?row>(\d+)<\/(?:xdr:)?row>/)?.[1] ?? 0);
        const colOff = Number(from.match(/<(?:xdr:)?colOff>(\d+)<\/(?:xdr:)?colOff>/)?.[1] ?? 0);
        const rowOff = Number(from.match(/<(?:xdr:)?rowOff>(\d+)<\/(?:xdr:)?rowOff>/)?.[1] ?? 0);
        const toCol = to ? Number(to.match(/<(?:xdr:)?col>(\d+)<\/(?:xdr:)?col>/)?.[1] ?? 0) : undefined;
        const toRow = to ? Number(to.match(/<(?:xdr:)?row>(\d+)<\/(?:xdr:)?row>/)?.[1] ?? 0) : undefined;
        const ext = body.match(/<(?:xdr:)?ext\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
        const width = ext ? Number(ext[1]) / 9525 : undefined;
        const height = ext ? Number(ext[2]) / 9525 : undefined;
        const parsed = parseChartXml(chart.xml, sp.name, data);
        if (parsed) {
          models.push({
            ...parsed,
            id: `${sd.id}-chart${ci++}`,
            sheetId: sd.id,
            sheetName: sp.name,
            // offX / offY：格内的像素偏移（EMU 换算成像素）。SheetPi 自己存的文件用它保留拖动对齐的位置
            anchor: { col, row, colOff, rowOff, toCol, toRow, width, height, offX: Math.round(colOff / 9525), offY: Math.round(rowOff / 9525) },
            rawPath: chart.path,
            source: "imported",
          });
        }
      }
    }

    // 图片锚点（和图表共用 drawing；用于在应用内显示、并保留媒体文件）
    for (const anchorTag of ["oneCellAnchor", "twoCellAnchor", "absoluteAnchor"]) {
      const re = new RegExp(`<(?:xdr:)?${anchorTag}\\b[^>]*>([\\s\\S]*?)</(?:xdr:)?${anchorTag}>`, "g");
      for (const am of drawingXml.matchAll(re)) {
        const body = am[1];
        const embed = body.match(/<(?:a:)?blip\b[^>]*r:embed="([^"]+)"/)?.[1];
        if (!embed) continue;
        const path = imageRelMap.get(embed);
        const mediaItem = media?.find((x) => x.path === path);
        if (!mediaItem) continue;
        const from = body.match(/<(?:xdr:)?from>([\s\S]*?)<\/(?:xdr:)?from>/)?.[1] ?? "";
        const to = body.match(/<(?:xdr:)?to>([\s\S]*?)<\/(?:xdr:)?to>/)?.[1] ?? "";
        const ext = body.match(/<(?:xdr:)?ext\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
        const col = Number(from.match(/<(?:xdr:)?col>(\d+)<\/(?:xdr:)?col>/)?.[1] ?? 0);
        const row = Number(from.match(/<(?:xdr:)?row>(\d+)<\/(?:xdr:)?row>/)?.[1] ?? 0);
        images.push({
          sheetId: sd.id, sheetName: sp.name,
          base64: mediaItem.base64, extension: mediaItem.extension,
          anchor: {
            col, row,
            colOff: Number(from.match(/<(?:xdr:)?colOff>(\d+)<\/(?:xdr:)?colOff>/)?.[1] ?? 0),
            rowOff: Number(from.match(/<(?:xdr:)?rowOff>(\d+)<\/(?:xdr:)?rowOff>/)?.[1] ?? 0),
            toCol: to ? Number(to.match(/<(?:xdr:)?col>(\d+)<\/(?:xdr:)?col>/)?.[1] ?? 0) : undefined,
            toRow: to ? Number(to.match(/<(?:xdr:)?row>(\d+)<\/(?:xdr:)?row>/)?.[1] ?? 0) : undefined,
            width: ext ? Number(ext[1]) / 9525 : undefined,
            height: ext ? Number(ext[2]) / 9525 : undefined,
          },
        });
      }
    }
  }
  return { models, drawings, images, ...(unsupported.length ? { unsupported } : {}) };
}

function parseChartXml(xml: string, sheetName: string, data: Map<string, any>): Omit<ChartModel, "id" | "sheetId" | "sheetName" | "anchor"> | null {
  let title = "";
  let subtitle = "";
  {
    const t = xml.match(/<(?:c:)?title>([\s\S]*?)<\/(?:c:)?title>/)?.[1];
    if (t) {
      const ps = [...t.matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)].map((m) => m[0]);
      title = ps[0] ? textOf(ps[0]).trim() : "";
      subtitle = ps.slice(1).map((p) => textOf(p).trim()).filter(Boolean).join(" ");
    }
  }
  const types: { tag: string; type: ChartSeriesModel["type"]; grouping: ChartModel["grouping"]; horizontal: boolean; body: string }[] = [];
  for (const tag of ["barChart", "lineChart", "pieChart", "doughnutChart", "areaChart"]) {
    for (const body of tagBlock(xml, tag)) {
      const grouping = (body.match(/<(?:c:)?grouping\b[^>]*val="([^"]+)"/)?.[1] ?? "") as ChartModel["grouping"];
      const horizontal = tag === "barChart" && (body.match(/<(?:c:)?barDir\b[^>]*val="bar"/) != null);
      const type: ChartSeriesModel["type"] = (tag === "lineChart" || tag === "areaChart") ? "line" : (tag === "pieChart" || tag === "doughnutChart") ? "pie" : "bar";
      types.push({ tag, type, grouping, horizontal, body });
    }
  }
  if (!types.length) return null;
  const kind: ChartModel["kind"] = types.length > 1 && new Set(types.map((t) => t.type)).size > 1
    ? "combo"
    : types[0].tag === "pieChart" ? "pie" : types[0].tag === "doughnutChart" ? "doughnut" : types[0].tag === "lineChart" ? "line" : types[0].tag === "areaChart" ? "area" : "bar";
  const series: ChartSeriesModel[] = [];
  for (const t of types) {
    for (const ser of tagBlock(t.body, "ser")) {
      const txBlock = ser.match(/<(?:c:)?tx>([\s\S]*?)<\/(?:c:)?tx>/)?.[1] ?? "";
      const nameRef = chartRefText(txBlock);
      const name = nameRef ? String(resolveRef(nameRef, sheetName, data)[0] ?? "") : (txBlock.match(/<v>([\s\S]*?)<\/v>/)?.[1] ? unesc(txBlock.match(/<v>([\s\S]*?)<\/v>/)![1]) : "");
      const catBlock = ser.match(/<(?:c:)?cat>([\s\S]*?)<\/(?:c:)?cat>/)?.[1] ?? "";
      const valBlock = ser.match(/<(?:c:)?val>([\s\S]*?)<\/(?:c:)?val>/)?.[1] ?? "";
      const cats = cacheValues(catBlock);
      const vals = cacheValues(valBlock);
      const catRef = chartRefText(catBlock);
      const valRef = chartRefText(valBlock);
      const catValues = cats.length ? cats : resolveRef(catRef, sheetName, data);
      const numValues = vals.length ? vals : resolveRef(valRef, sheetName, data);
      series.push({
        name: name || tf("chart.defaultSeriesName", { n: t.type === "pie" ? 1 : series.length + 1 }),
        categories: catValues,
        values: numValues.map((v) => typeof v === "number" ? v : (v != null && v !== "" && isFinite(Number(v)) ? Number(v) : null)),
        type: t.type,
        stack: t.grouping === "stacked" || t.grouping === "percentStacked" ? "total" : undefined,
        horizontal: t.horizontal,
        refs: { name: nameRef, cat: catRef, val: valRef },
      });
    }
  }
  const grouping = types[0]?.grouping ?? "";
  let sourceSheetName: string | undefined;
  let range: ChartRange | undefined;
  try {
    const first = series[0];
    const vp = parseRef(first?.refs?.val ?? "");
    const cp = parseRef(first?.refs?.cat ?? "");
    const np = parseRef(first?.refs?.name ?? "");
    if (vp) {
      sourceSheetName = vp.sheet || cp?.sheet || np?.sheet;
      const headerRow = !!np && np.r0 < vp.r0;
      const valueCols = series.map((x) => parseRef(x.refs?.val ?? "")?.c0).filter((x): x is number => x != null);
      const startCol = cp ? cp.c0 : vp.c0;
      range = {
        startRow: headerRow ? np!.r0 : vp.r0,
        startCol,
        endRow: Math.max(vp.r1, ...series.map((x) => parseRef(x.refs?.val ?? "")?.r1 ?? vp.r1)),
        endCol: Math.max(...valueCols, vp.c1),
        headerRow,
        headerCol: !!cp,
        dataStartRow: vp.r0,
        dataStartCol: vp.c0,
        categoriesCol: cp?.c0,
        valueCols: valueCols.length ? valueCols : [vp.c0],
      };
    }
  } catch { /* ignore */ }
  const colors: string[] = [];
  for (const ser of tagBlock(xml, "ser")) {
    const c = ser.match(/<c:spPr>[\s\S]*?<a:srgbClr val="([0-9A-Fa-f]{6})"/)?.[1]
      ?? ser.match(/<spPr>[\s\S]*?<a:srgbClr val="([0-9A-Fa-f]{6})"/)?.[1];
    if (c) colors.push(`#${c}`);
  }
  const legendVal = xml.match(/<c:legendPos[^>]*val="([^"]+)"/)?.[1] ?? xml.match(/<legendPos[^>]*val="([^"]+)"/)?.[1];
  const legend = legendVal === "b" ? "bottom" : legendVal === "t" ? "top" : legendVal === "tr" ? "rightTop" : legendVal === "l" ? "leftTop" : legendVal === "r" ? "right" : legendVal ? "none" : undefined;
  const legendInside = /<c:overlay[^>]*val="1"/.test(xml);
  const dataLabels = /<(?:c:)?showVal\b[^>]*val="1"/.test(xml);
  const dLblBlock = xml.match(/<c:dLbls>([\s\S]*?)<\/c:dLbls>/)?.[1] ?? "";
  const dataLabelPosition = /<c:dLblPos[^>]*val="ctr"/.test(dLblBlock) ? "center" as const : /<c:dLblPos[^>]*val="t"/.test(dLblBlock) ? "top" as const : undefined;
  const labelFmt = dLblBlock.match(/<c:numFmt[^>]*formatCode="0\.(0+)"/)?.[1]?.length;
  const valAxBlock = xml.match(/<c:valAx>[\s\S]*?<\/c:valAx>/)?.[0] ?? "";
  const axisFmt = valAxBlock.match(/<c:numFmt[^>]*formatCode="0\.(0+)"/)?.[1]?.length;
  const secondaryAxis = kind === "combo" && (xml.match(/<c:valAx>/g)?.length ?? 0) > 1;
  const catTitle = xml.match(/<c:catAx>[\s\S]*?<c:title>([\s\S]*?)<\/c:title>/)?.[1];
  const valTitle = xml.match(/<c:valAx>[\s\S]*?<c:title>([\s\S]*?)<\/c:title>/)?.[1];
  const ext = (() => {
    try {
      const b64 = xml.match(/<sx:style[^>]*>([^<]*)<\/sx:style>/)?.[1] ?? "";
      if (!b64) return {} as any;
      const json = typeof Buffer !== "undefined"
        ? Buffer.from(b64, "base64").toString("utf8")
        : decodeURIComponent(escape(atob(b64)));
      const extra = JSON.parse(json);
      return extra && typeof extra === "object" ? extra : {};
    } catch { return {} as any; }
  })();
  const extraStyle = ext.__style && typeof ext.__style === "object" ? ext.__style : ext;
  const forcedKind = (ext.__kind === "heatmap" || ext.__kind === "bubble") ? ext.__kind as "heatmap" | "bubble" : kind;
  const forcedAggregateFunc = ["sum", "count", "avg", "min", "max"].includes(ext.__aggregateFunc) ? ext.__aggregateFunc as ChartAggregateFunc : undefined;
  if (Array.isArray(ext.__seriesAxes)) series.forEach((s, i) => { s.axis = ext.__seriesAxes[i] === "secondary" ? "secondary" : "primary"; });
  const style: ChartStyle = {
    ...extraStyle,
    ...(colors.length ? { colors } : {}),
    ...(legend ? { legend } : {}),
    ...(legendInside ? { legendInside: true } : {}),
    ...(dataLabels ? { dataLabels: true } : {}),
    ...(dataLabelPosition ? { dataLabelPosition } : {}),
    ...(labelFmt != null ? { dataLabelDecimals: labelFmt } : {}),
    ...(axisFmt != null ? { axisDecimals: axisFmt } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(catTitle ? { axisX: textOf(catTitle) } : {}),
    ...(valTitle ? { axisY: textOf(valTitle) } : {}),
  };
  return { title, kind: forcedKind, horizontal: types.some((t) => t.horizontal), grouping, series, range, sourceSheetName, secondaryAxis, aggregateFunc: forcedAggregateFunc, style: Object.keys(style).length ? style : undefined };
}

/** 选区里的原始单元格值（公式给计算结果，布尔给 true/false）。
 *  带数字格式的单元格，getValues() 给的是显示文本（"12.5%"、"2024-01-01"、"2:24"），
 *  百分比 / 日期 / 时长格式的列会被当成非数值，做图时整列取不到数。原始数值要用 getCellDatas()。 */
export function rangeRawValues(sel: any): any[][] {
  const datas: any[][] = sel?.getCellDatas?.() ?? sel?.getValues?.() ?? [];
  return datas.map((row) => (row ?? []).map((v: any) => (v && typeof v === "object" ? v.v : v)));
}

/** 这一列里第一个带数字格式的数据单元格的格式；没有就返回 undefined */
export function columnNumberFormat(sheet: any, r0: number, c0: number, dataStartRow: number, rows: number, c: number): string | undefined {
  for (let r = dataStartRow; r < rows; r++) {
    try {
      const st = sheet?.getRange?.(r0 + r, c0 + c, 1, 1)?.getCellStyle?.() ?? {};
      const fmt = st.numberFormat?.pattern ?? st.n?.pattern;
      if (fmt) return String(fmt);
    } catch { /* ignore */ }
  }
  return undefined;
}

/** 日期 / 年月 / 日期时间格式（yyyy-mm-dd、yyyy"年"m"月"、m/d/yyyy hh:mm 这类）。
 *  这种列的原始值是一串四万多的序列号，当数值系列画出来没有意义，所以默认不自动选进数值系列，
 *  而是当成分类（横轴是日期、纵轴是金额，是最常见的图）；手动指定它时照常取值。 */
export function isDateNumberFormat(pattern: string | undefined): boolean {
  if (!pattern) return false;
  // 去掉 [$-804]、[Red]、[>=100] 这类修饰 / 条件段和引号里的文字；[h]、[m]、[s] 是累计时长，要留着
  const plain = String(pattern).split(";")[0].replace(/\[(?![hms]\])[^\]]*\]/gi, "").replace(/"[^"]*"/g, "");
  return /[yd]/i.test(plain) || (/m/i.test(plain) && !/h/i.test(plain));
}

export interface TitleRowInfo { titleRow: boolean; title: string }
/** 标题行判定（纯函数，图表向导和汇总向导共用）：
 *  选区上方常见一行合并的大标题（如 A1 写“2024 年销售汇总”并合并 A1:D1，其余格是空）。
 *  第一行只有一个非空单元格、且这个单元格是文字（数字更像漏填的数据）、
 *  第二行有两个及以上非空单元格时，第一行按标题行处理：文字可作图表标题，表头从第二行起。 */
export function detectTitleRow(values: any[][]): TitleRowInfo {
  const textOf = (v: any) => {
    const c = v && typeof v === "object" ? v.v : v;
    return c === null || c === undefined ? "" : String(c).trim();
  };
  const first = (values?.[0] ?? []).map(textOf).filter((s) => s !== "");
  const secondCount = (values?.[1] ?? []).filter((v: any) => textOf(v) !== "").length;
  const isText = (s: string) => s !== "" && !Number.isFinite(Number(s));
  if (first.length === 1 && isText(first[0]) && secondCount >= 2) return { titleRow: true, title: first[0] };
  return { titleRow: false, title: "" };
}

function num(v: any): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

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

/**
 * 按分类合并系列。func 省略时保持原来的规则：数值列求和、纯文本列按非空计数；
 * 指定了 avg / min / max 时按它算（文本列没有可算的数，仍按计数）。
 */
function aggregateSeries(series: ChartSeriesModel[], rawCols: any[][], func?: ChartAggregateFunc): ChartSeriesModel[] {
  if (!series.length) return series;
  const cats = series[0].categories;
  // 空分类的显示名（画在图上）：map 的键和标签用同一个值，保证 buckets 能对上
  const blank = t("chart.blankCategory");
  const map = new Map<string, number>();
  const order: { key: string; label: any }[] = [];
  for (let i = 0; i < cats.length; i++) {
    const label = cats[i];
    const key = String(label ?? blank);
    if (!map.has(key)) { map.set(key, order.length); order.push({ key, label: label ?? blank }); }
  }
  const outCats = order.map((x) => x.label);
  return series.map((s, si) => {
    // 数值列默认求和；纯文本/分类列没有可算的数，按非空计数
    const hasNumbers = rawCols[si]?.some((v) => num(v) != null);
    const f: ChartAggregateFunc = hasNumbers ? (func && func !== "count" ? func : "sum") : "count";
    const buckets: any[][] = order.map(() => []);
    for (let i = 0; i < cats.length; i++) buckets[map.get(String(cats[i] ?? blank))!].push(rawCols[si]?.[i]);
    const vals = buckets.map((bucket) => {
      if (f === "count") return bucket.filter((v) => v !== null && v !== undefined && String(v).trim() !== "").length;
      const nums = bucket.map(num).filter((n): n is number => n != null);
      if (!nums.length) return null;
      if (f === "avg") return nums.reduce((a, b) => a + b, 0) / nums.length;
      if (f === "min") return minOf(nums);
      if (f === "max") return maxOf(nums);
      return nums.reduce((a, b) => a + b, 0);
    });
    return { ...s, categories: outCats, values: vals };
  });
}

export function buildChartModel(
  sheet: any,
  opts: {
    kind: ChartModel["kind"]; grouping: ChartModel["grouping"]; horizontal: boolean; title?: string;
    range?: { row: number; col: number; rows: number; cols: number };
    categoryCol?: number | null; valueCols?: number[]; aggregate?: boolean; aggregateFunc?: ChartAggregateFunc;
    secondaryAxis?: boolean; comboSwap?: boolean;
  },
): ChartModel | null {
  const sel = opts.range
    ? sheet?.getRange?.(opts.range.row, opts.range.col, opts.range.rows, opts.range.cols)
    : sheet?.getSelection?.()?.getActiveRange?.();
  if (!sel) return null;
  const r0 = sel.getRow(), c0 = sel.getColumn();
  const values = rangeRawValues(sel);
  const display = sel.getDisplayValues?.() ?? values;
  const rows = values.length, cols = values[0]?.length ?? 0;
  if (rows < 1 || cols < 1) return null;
  const isText = (v: any) => v !== null && v !== undefined && v !== "" && !Number.isFinite(Number(v));
  // 选区第一行可能是合并大标题而不是表头（见 detectTitleRow）：先把它跳过，表头判断用剩下的行
  const titleInfo = detectTitleRow(values);
  const titleStartRow = titleInfo.titleRow ? 1 : 0;
  const body = titleStartRow ? values.slice(1) : values;
  // 表头判断不能只看“第一行全是文本”：选区取到的可能是带格式的显示值（如 "120,000.00"），
  // 数据行也会被当成文本，于是 5 行数据只画出 4 根柱子。改成看数值列：
  // 先用第 2 行起的值判断哪些列是数值列，再看第一行在这些列上是不是数字——不是数字才算表头。
  const numericBelow = Array.from({ length: cols }, (_, c) =>
    body.length > 1 && Array.from({ length: body.length - 1 }, (_, r) => body[r + 1]?.[c]).some((v) => num(v) !== null));
  const firstRowHasText = body[0]?.some((v: any) => isText(v)) && body[0].some((v: any) => v !== null && v !== undefined && v !== "");
  const headerRow = body.length > 1 && firstRowHasText &&
    body[0].every((v: any, c: number) => !numericBelow[c] || num(v) === null);
  const dataStartRow = titleStartRow + (headerRow ? 1 : 0);
  const dataRows = rows - dataStartRow;
  if (dataRows < 1) return null;

  const numericCols = Array.from({ length: cols }, (_, c) =>
    Array.from({ length: dataRows }, (_, r) => values[r + dataStartRow]?.[c]).some((v) => num(v) !== null));
  // 自动选列时，日期格式的列不算数值列（能取到数值，但画出来是序列号）；手动指定的数值列不受影响
  const autoNumericCols = numericCols.map((n, c) => n && !isDateNumberFormat(columnNumberFormat(sheet, r0, c0, dataStartRow, rows, c)));
  const autoCat = autoNumericCols.findIndex((n) => !n);
  const catRel = opts.categoryCol !== undefined ? opts.categoryCol : (autoCat >= 0 ? autoCat : null);
  const manualVals = opts.valueCols !== undefined;
  let valRels = opts.valueCols?.filter((c) => c >= 0 && c < cols && c !== catRel) ?? [];
  if (!valRels.length && !manualVals) valRels = autoNumericCols.map((n, c) => n && c !== catRel ? c : -1).filter((c) => c >= 0);
  if (!valRels.length && !manualVals) valRels = Array.from({ length: cols }, (_, c) => c).filter((c) => c !== catRel);
  if (!valRels.length) return null;

  const headerCol = catRel !== null;
  const categories: any[] = [];
  for (let r = dataStartRow; r < rows; r++) {
    categories.push(catRel !== null ? (display[r]?.[catRel] ?? values[r]?.[catRel] ?? r + 1) : r + 1);
  }
  const rawCols: any[][] = valRels.map((c) => Array.from({ length: dataRows }, (_, r) => values[r + dataStartRow]?.[c]));
  // 数值列的单元格数字格式（用于图表预览识别百分比/千分位，而不是一律按原始值显示）
  const readNumFmt = (c: number) => columnNumberFormat(sheet, r0, c0, dataStartRow, rows, c);
  const series: ChartSeriesModel[] = valRels.map((c, i) => {
    // 表头行在标题行之后：系列名取真正表头行的显示文本
    const name = headerRow ? String(display[titleStartRow]?.[c] ?? values[titleStartRow]?.[c] ?? tf("chart.defaultSeriesName", { n: i + 1 })) : tf("chart.defaultSeriesName", { n: i + 1 });
    const vals = rawCols[i].map((v) => num(v));
    const secondary = opts.kind === "combo" && (opts.comboSwap ? i === 0 : i === 1);
    return {
      name,
      categories,
      values: vals,
      type: opts.kind === "line" || opts.kind === "area" ? "line"
        : (opts.kind === "pie" || opts.kind === "doughnut") ? "pie"
        : secondary ? "line" : "bar",
      stack: opts.grouping === "stacked" || opts.grouping === "percentStacked" ? "total" : undefined,
      horizontal: opts.horizontal,
      axis: secondary ? "secondary" as const : "primary" as const,
      numberFormat: readNumFmt(c),
    };
  });
  if (opts.aggregate === true && catRel !== null) {
    const agg = aggregateSeries(series, rawCols, opts.aggregateFunc);
    series.splice(0, series.length, ...agg);
  }
  if ((opts.kind === "pie" || opts.kind === "doughnut") && series.length > 1) series.length = 1;
  const startCol = Math.min(c0, ...valRels.map((c) => c0 + c), catRel !== null ? c0 + catRel : c0);
  const endCol = Math.max(c0 + cols - 1, ...valRels.map((c) => c0 + c), catRel !== null ? c0 + catRel : c0);
  // 用户没有另给标题时（调用点在标题框留空时传 undefined / 空串），用标题行的文字；都没有就用默认名“图表”
  const userTitle = (opts.title ?? "").trim();
  const title = userTitle || (titleInfo.titleRow ? titleInfo.title : t("chart.defaultTitle"));
  return {
    id: `new-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    sheetId: sheet.getSheetId?.() ?? "",
    sheetName: sheet.getSheetName?.() ?? "",
    title,
    kind: opts.kind,
    horizontal: opts.horizontal,
    grouping: opts.grouping,
    series,
    anchor: (rows > 60 || cols > 12)
      ? { col: c0 + 2, row: r0 + 2, width: 480, height: 300 }
      : { col: c0 + cols + 1, row: r0, width: 480, height: 300 },
    source: "created",
    sourceSheetName: sheet.getSheetName?.() ?? "",
    sourceSheetId: sheet.getSheetId?.() ?? "",
    aggregate: opts.aggregate === true,
    aggregateFunc: opts.aggregateFunc ?? "sum",
    secondaryAxis: series.some((x) => x.axis === "secondary"),
    range: {
      startRow: r0, startCol, endRow: r0 + rows - 1, endCol,
      headerRow, headerCol, dataStartRow: r0 + dataStartRow,
      dataStartCol: c0 + valRels[0],
      categoriesCol: catRel !== null ? c0 + catRel : undefined,
      valueCols: valRels.map((c) => c0 + c),
    },
  };
}

/** 把 `<drawing r:id="…"/>` 按 CT_Worksheet 的元素顺序插入 sheet XML：
 *  drawing 必须排在 legacyDrawing / legacyDrawingHF / picture / oleObjects / controls /
 *  webPublishItems / tableParts / extLst 之前，直接插在 `</worksheet>` 前会被 Excel 判为需修复。 */
export function insertDrawingRef(sheetXml: string, drawingXml: string): string {
  if (/<drawing\b/.test(sheetXml)) return sheetXml;
  const m = sheetXml.match(/<(?:legacyDrawing|legacyDrawingHF|picture|oleObjects|controls|webPublishItems|tableParts|extLst)\b/);
  if (m?.index != null) return sheetXml.slice(0, m.index) + drawingXml + sheetXml.slice(m.index);
  return sheetXml.replace("</worksheet>", drawingXml + "</worksheet>");
}

/** 把原始图表 drawing 与应用内新建图表一起回填到 exceljs 导出的 xlsx。
 *  首期：目标 sheet 已有图片 drawing / 原始 drawing 含图片时跳过，避免破坏图片。
 */
export async function reattachCharts(snapshot: any, buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const raws: ChartDrawingRaw[] = snapshot?.__chartRaw ?? [];
  const created: ChartModel[] = (snapshot?.__charts ?? []).filter((c: any) => c.source === "created");
  if (!raws.length && !created.length) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  const wbRels = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wbXml || !wbRels) return buffer;
  const relMap = new Map<string, string>();
  for (const m of wbRels.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const id = attr(m[0], "Id"), target = attr(m[0], "Target");
    if (id && target) relMap.set(id, resolvePart("xl/workbook.xml", target));
  }
  const sheetPath = new Map<string, string>();
  for (const m of wbXml.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const name = attr(m[0], "name"), rid = attr(m[0], "r:id");
    const target = rid ? relMap.get(rid) : undefined;
    if (name && target) sheetPath.set(unesc(name), target);
  }
  // 图表归属按工作表 id 解析当前名字：应用内改名只改 sheet.name，__chartRaw / __charts 里还是旧名字，
  // 直接按名字找会把该表的图表整组丢掉。sheetId 在改名后不变。
  const sheetNameById = new Map<string, string>();
  for (const id of snapshot?.sheetOrder ?? []) {
    const sd = snapshot?.sheets?.[id] ?? (Array.isArray(snapshot?.sheets) ? snapshot.sheets.find((x: any) => x.id === id) : null);
    if (id && sd?.name) sheetNameById.set(id, sd.name);
  }
  for (const sd of Array.isArray(snapshot?.sheets) ? snapshot.sheets : Object.values(snapshot?.sheets ?? {})) {
    if (sd?.id && sd?.name) sheetNameById.set(sd.id, sd.name);
  }
  const nameOf = (sheetId: string | undefined, fallback: string) => (sheetId && sheetNameById.get(sheetId)) || fallback;
  const nameOfRaw = (r: ChartDrawingRaw) => nameOf(r.sheetId, r.sheetName);
  const nameOfCreated = (c: ChartModel) => nameOf(c.sheetId, c.sheetName);
  const names = new Set<string>([...raws.map(nameOfRaw), ...created.map(nameOfCreated)]);
  // 改名后 chart XML 里的引用（'旧表名'!$B$2）也要一起换，否则图表指向不存在的工作表。
  // 按「导入时的原始表名 → 当前名」批量替换：图表的数据源表与图表所在表可能不是同一张。
  const rewriteSheetRefs = (xml: string, map: Map<string, string>) => {
    if (!map.size) return xml;
    return xml.replace(/(?:'((?:[^']|'')+)'|([\w.\u00C0-\uFFFF]+))!/g, (all, quoted: string | undefined, bare: string | undefined) => {
      const name = quoted != null ? quoted.replace(/''/g, "'") : bare ?? "";
      const to = map.get(name);
      return to && to !== name ? `'${to.replace(/'/g, "''")}'!` : all;
    });
  };
  const renameMapFor = (raw: ChartDrawingRaw | undefined, extra: [string | undefined, string | undefined][] = []) => {
    const pairs: [string | undefined, string | undefined][] = [];
    if (raw) {
      const entries = raw.sheetNames && Object.keys(raw.sheetNames).length
        ? Object.entries(raw.sheetNames)
        : [[raw.sheetName, raw.sheetId] as [string, string]];
      for (const [oldName, id] of entries) pairs.push([oldName, id ? sheetNameById.get(id) : undefined]);
    }
    pairs.push(...extra);
    const map = new Map<string, string>();
    for (const [from, to] of pairs) if (from && to && from !== to) map.set(from, to);
    return map;
  };
  let drawingNo = 1;
  while (zip.file(`xl/drawings/drawing${drawingNo}.xml`)) drawingNo++;
  let chartNo = 1;
  while (zip.file(`xl/charts/chart${chartNo}.xml`)) chartNo++;
  let frameId = 1;
  let changed = false;

  for (const sheetName of names) {
    if (!sheetName) continue;
    const sp = sheetPath.get(sheetName);
    if (!sp) continue;
    let sx = await zip.file(sp)?.async("string");
    if (!sx || /<drawing\b/.test(sx)) continue; // ExcelJS 输出已有图片 drawing：首期不合并
    const raw = raws.find((r) => nameOfRaw(r) === sheetName);
    const made = created.filter((c) => nameOfCreated(c) === sheetName);
    if (!raw && !made.length) continue;

    const drawingPath = `xl/drawings/drawing${drawingNo++}.xml`;
    const drawRelsPath = drawingPath.replace(/^xl\/drawings\//, "xl/drawings/_rels/") + ".rels";
    let drawXml = raw ? patchDrawingAnchors(raw.drawingXml, raw.drawingRelsXml ?? "", snapshot?.__charts ?? []) : buildDrawingRoot();
    const prefix = drawingPrefix(drawXml);
    let drawRels = raw?.drawingRelsXml ?? '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    const usedRels = new Set([...drawRels.matchAll(/\bId="([^"]+)"/g)].map((m) => m[1]));
    const partPaths: string[] = [];

    // 原始图表部件回填；编辑过的导入图表用新生成的 chart XML 替换
    for (const c of raw?.charts ?? []) {
      let path = c.path;
      if (zip.file(path)) {
        do { path = `xl/charts/chart${chartNo++}.xml`; } while (zip.file(path));
        drawRels = drawRels.replace(new RegExp(`Target="${c.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`), `Target="/${path}"`);
      }
      const editedModel = (snapshot?.__charts ?? []).find((m: any) => m.rawPath === c.path && m.edited);
      const chartXml = editedModel ? buildChartXml(editedModel) : c.xml;
      const refMap = renameMapFor(raw, editedModel ? [[editedModel.sourceSheetName, nameOf(editedModel.sourceSheetId, "")]] : []);
      zip.file(path, rewriteSheetRefs(chartXml, refMap));
      if (c.relsPath && c.relsXml) zip.file(c.relsPath, c.relsXml);
      partPaths.push(path);
    }
    // 原始 drawing 中的图片媒体文件
    for (const m of raw?.media ?? []) {
      let path = m.path;
      if (zip.file(path)) {
        const ext = m.extension || "png";
        let i = 1; do { path = `xl/media/image${i++}.${ext}`; } while (zip.file(path));
        drawRels = drawRels.replace(new RegExp(`Target="${m.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`), `Target="/${path}"`);
      }
      zip.file(path, m.base64, { base64: true });
      partPaths.push(path);
    }
    // 新建图表生成 chart XML + drawing anchor
    for (const model of made) {
      let path: string;
      do { path = `xl/charts/chart${chartNo++}.xml`; } while (zip.file(path));
      const refMap = renameMapFor(undefined, [
        [model.sourceSheetName, nameOf(model.sourceSheetId, "")],
        [model.sheetName, nameOf(model.sheetId, "")],
      ]);
      zip.file(path, rewriteSheetRefs(buildChartXml(model), refMap));
      partPaths.push(path);
      let n = 1; while (usedRels.has(`rId${n}`)) n++;
      const rid = `rId${n}`; usedRels.add(rid);
      drawRels = drawRels.replace("</Relationships>", `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="/${path}"/></Relationships>`);
      drawXml = appendAnchor(drawXml, buildChartAnchor(model, rid, frameId++, prefix));
    }
    zip.file(drawingPath, drawXml);
    zip.file(drawRelsPath, drawRels);

    // sheet drawing 关系
    const relPath = sp.replace(/^xl\/worksheets\//, "xl/worksheets/_rels/") + ".rels";
    let rels = await zip.file(relPath)?.async("string") ?? '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    const used = new Set([...rels.matchAll(/\bId="([^"]+)"/g)].map((m) => m[1]));
    let n = 1; while (used.has(`rId${n}`)) n++;
    const drawRid = `rId${n}`;
    rels = rels.replace("</Relationships>", `<Relationship Id="${drawRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="/${drawingPath}"/></Relationships>`);
    zip.file(relPath, rels);
    sx = insertDrawingRef(sx, `<drawing r:id="${drawRid}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>`);
    zip.file(sp, sx);

    // content types
    const ctPath = "[Content_Types].xml";
    let ct = await zip.file(ctPath)?.async("string");
    if (ct) {
      const add: string[] = [];
      if (!ct.includes(`PartName="/${drawingPath}"`)) add.push(`<Override PartName="/${drawingPath}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
      const mediaExt = new Set((raw?.media ?? []).map((m) => m.extension || "png"));
      for (const ext of mediaExt) {
        if (!ct.includes(`Extension="${ext}"`)) {
          const type = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "gif" ? "image/gif" : "image/png";
          add.push(`<Default Extension="${ext}" ContentType="${type}"/>`);
        }
      }
      for (const p of partPaths) {
        if (!ct.includes(`PartName="/${p}"`)) {
          if (/\.(png|jpe?g|gif)$/i.test(p)) continue;
          add.push(`<Override PartName="/${p}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
        }
      }
      if (add.length) { ct = ct.replace("</Types>", add.join("") + "</Types>"); zip.file(ctPath, ct); }
    }
    changed = true;
  }
  return changed ? (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer : buffer;
}

export interface ChartSheetRaw {
  name: string;
  sheetPath: string;
  sheetXml: string;
  relsPath: string;
  relsXml: string;
  drawing: ChartDrawingRaw;
}

/** 读取独立 chartsheet 的原始部件（应用内不展示，保存时回填） */
export async function parseChartSheets(buffer: ArrayBuffer): Promise<ChartSheetRaw[]> {
  const zip = await JSZip.loadAsync(buffer);
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  const wbRels = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wbXml || !wbRels) return [];
  const rels = new Map<string, string>();
  for (const m of wbRels.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const id = attr(m[0], "Id"), t = attr(m[0], "Target");
    if (id && t) rels.set(id, resolvePart("xl/workbook.xml", t));
  }
  const out: ChartSheetRaw[] = [];
  for (const m of wbXml.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const name = attr(m[0], "name"), rid = attr(m[0], "r:id");
    const path = rid ? rels.get(rid) : undefined;
    if (!name || !path || !/^xl\/chartsheets\//.test(path)) continue;
    const sheetXml = await zip.file(path)?.async("string");
    if (!sheetXml) continue;
    const relPath = path.replace(/^xl\/chartsheets\//, "xl/chartsheets/_rels/") + ".rels";
    const relXml = await zip.file(relPath)?.async("string") ?? "";
    const drawingRel = [...relXml.matchAll(/<Relationship\b[^>]*\/?>/g)].map((x) => x[0])
      .find((tag) => (attr(tag, "Type") ?? "").endsWith("/drawing"));
    const dTarget = drawingRel ? attr(drawingRel, "Target") : undefined;
    if (!dTarget) continue;
    const drawingPath = resolvePart(path, dTarget);
    const drawingXml = await zip.file(drawingPath)?.async("string");
    if (!drawingXml) continue;
    const drawingRelsPath = drawingPath.replace(/^xl\/drawings\//, "xl/drawings/_rels/") + ".rels";
    const drawingRelsXml = await zip.file(drawingRelsPath)?.async("string") ?? "";
    const charts: ChartDrawingRaw["charts"] = [];
    const media: NonNullable<ChartDrawingRaw["media"]> = [];
    for (const r of drawingRelsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
      const id = attr(r[0], "Id"), t = attr(r[0], "Target"), type = attr(r[0], "Type") ?? "";
      if (!id || !t) continue;
      const p = resolvePart(drawingPath, t);
      if (type.endsWith("/chart")) {
        const xml = await zip.file(p)?.async("string");
        if (xml) {
          const rp = p.replace(/^xl\/charts\//, "xl/charts/_rels/") + ".rels";
          charts.push({ path: p, xml, relsPath: rp, relsXml: await zip.file(rp)?.async("string") });
        }
      } else if (type.endsWith("/image")) {
        const bytes = await zip.file(p)?.async("uint8array");
        if (bytes) media.push({ path: p, base64: bytesToBase64(bytes), extension: (p.split(".").pop() || "png").toLowerCase() });
      }
    }
    out.push({
      name: unesc(name), sheetPath: path, sheetXml, relsPath: relPath, relsXml: relXml,
      drawing: { sheetId: "", sheetName: unesc(name), drawingPath, drawingXml, drawingRelsPath, drawingRelsXml, charts, media },
    });
  }
  return out;
}

/** 将 chartsheet 原始部件回填到导出文件（应用内不显示，但 Excel 打开仍在） */
export async function reattachChartSheets(snapshot: any, buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const sheets: ChartSheetRaw[] = snapshot?.__chartsheets ?? [];
  if (!sheets.length) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  const wbPath = "xl/workbook.xml", wbRelsPath = "xl/_rels/workbook.xml.rels";
  let wbXml = await zip.file(wbPath)?.async("string");
  let wbRels = await zip.file(wbRelsPath)?.async("string");
  if (!wbXml || !wbRels) return buffer;
  let changed = false;
  let sheetNo = 1;
  for (const cs of sheets) {
    // 唯一路径（避免与 ExcelJS 输出冲突）
    let sp = `xl/chartsheets/sheet${sheetNo++}.xml`;
    while (zip.file(sp)) sp = `xl/chartsheets/sheet${sheetNo++}.xml`;
    const relPath = sp.replace(/^xl\/chartsheets\//, "xl/chartsheets/_rels/") + ".rels";
    let dp = cs.drawing.drawingPath;
    if (zip.file(dp)) {
      let i = 1; do { dp = `xl/drawings/drawing${i++}.xml`; } while (zip.file(dp));
    }
    const relsXml = cs.relsXml.replace(new RegExp(`Target="${cs.drawing.drawingPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`), `Target="/${dp}"`);
    let drawRels = cs.drawing.drawingRelsXml ?? "";
    const partPaths: string[] = [];
    for (const c of cs.drawing.charts) {
      let p = c.path;
      if (zip.file(p)) { let i = 1; do { p = `xl/charts/chart${i++}.xml`; } while (zip.file(p)); drawRels = drawRels.replace(new RegExp(`Target="${c.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`), `Target="/${p}"`); }
      zip.file(p, c.xml); if (c.relsPath && c.relsXml) zip.file(c.relsPath, c.relsXml); partPaths.push(p);
    }
    for (const m of cs.drawing.media ?? []) {
      let p = m.path;
      if (zip.file(p)) { const ext = m.extension || "png"; let i = 1; do { p = `xl/media/image${i++}.${ext}`; } while (zip.file(p)); drawRels = drawRels.replace(new RegExp(`Target="${m.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`), `Target="/${p}"`); }
      zip.file(p, m.base64, { base64: true });
    }
    zip.file(sp, cs.sheetXml);
    if (relsXml) zip.file(relPath, relsXml);
    zip.file(dp, cs.drawing.drawingXml);
    zip.file(dp.replace(/^xl\/drawings\//, "xl/drawings/_rels/") + ".rels", drawRels);
    // workbook sheet + rel
    const ids = new Set([...wbRels.matchAll(/\bId="([^"]+)"/g)].map((m) => m[1]));
    let n = 1; while (ids.has(`rId${n}`)) n++;
    const rid = `rId${n}`;
    wbRels = wbRels.replace("</Relationships>", `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chartsheet" Target="/${sp}"/></Relationships>`);
    const sheetIds: Set<number> = new Set([...wbXml.matchAll(/<sheet[^>]*sheetId="(\d+)"/g)].map((m) => Number(m[1])));
    let sid = 1; while (sheetIds.has(sid)) sid++;
    wbXml = wbXml.replace("</sheets>", `<sheet name="${cs.name.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")}" sheetId="${sid}" r:id="${rid}"/></sheets>`);
    // content types
    const ctPath = "[Content_Types].xml";
    let ct = await zip.file(ctPath)?.async("string");
    if (ct) {
      const add: string[] = [];
      if (!ct.includes(`PartName="/${sp}"`)) add.push(`<Override PartName="/${sp}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.chartsheet+xml"/>`);
      if (!ct.includes(`PartName="/${dp}"`)) add.push(`<Override PartName="/${dp}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
      for (const p of partPaths) if (!ct.includes(`PartName="/${p}"`)) add.push(`<Override PartName="/${p}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
      for (const ext of new Set((cs.drawing.media ?? []).map((m) => m.extension || "png"))) {
        if (!ct.includes(`Extension="${ext}"`)) add.push(`<Default Extension="${ext}" ContentType="${ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "gif" ? "image/gif" : "image/png"}"/>`);
      }
      if (add.length) { ct = ct.replace("</Types>", add.join("") + "</Types>"); zip.file(ctPath, ct); }
    }
    changed = true;
  }
  if (changed) { zip.file(wbPath, wbXml); zip.file(wbRelsPath, wbRels); }
  return changed ? (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer : buffer;
}
