// xlsx 图表解析（只读模型）：drawing 锚点 + chart XML 系列/分类/数值。
// 渲染用 ECharts；保存时保留原始 drawing/chart 部件（见 convert.ts 的 reattachCharts）。
import JSZip from "jszip";
import { appendAnchor, buildChartAnchor, buildChartXml, buildDrawingRoot, drawingPrefix } from "./chartWrite";

export interface ChartSeriesModel {
  name: string;
  categories: any[];
  values: any[];
  type: "bar" | "line" | "pie";
  stack?: string;
  horizontal?: boolean;
}
export interface ChartAnchor {
  col: number; row: number;
  colOff?: number; rowOff?: number;
  toCol?: number; toRow?: number;
  width?: number; height?: number;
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
  kind: "bar" | "line" | "pie" | "doughnut" | "area" | "combo";
  horizontal: boolean;
  grouping: "clustered" | "stacked" | "percentStacked" | "standard" | "";
  series: ChartSeriesModel[];
  anchor: ChartAnchor;
  source?: "imported" | "created";
  range?: ChartRange;
}
export interface ChartDrawingRaw {
  sheetId: string;
  sheetName: string;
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
  const cache = block.match(/<(?:c:)?(?:numCache|strCache)\b[\s\S]*?<\/(?:c:)?(?:numCache|strCache)>/)?.[0];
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
  const models: ChartModel[] = [];
  const drawings: ChartDrawingRaw[] = [];
  const images: ChartImageRaw[] = [];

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
    if (!drawingXml || !/<(?:c:)?chart\b/.test(drawingXml)) continue;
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
    }
    if (!chartParts.length) continue;
    const raw: ChartDrawingRaw = { sheetId: sd.id, sheetName: sp.name, drawingPath, drawingXml, drawingRelsPath, drawingRelsXml, charts: chartParts, media };
    drawings.push(raw);

    // 从 drawing 中找每个 chart 的锚点
    let ci = 0;
    for (const anchorTag of ["oneCellAnchor", "twoCellAnchor", "absoluteAnchor"]) {
      const re = new RegExp(`<${anchorTag}\\b[^>]*>([\\s\\S]*?)</${anchorTag}>`, "g");
      for (const am of drawingXml.matchAll(re)) {
        const body = am[1];
        const chartId = body.match(/<(?:c:)?chart\b[^>]*r:id="([^"]+)"/)?.[1];
        if (!chartId) continue;
        const chartPath = chartRelMap.get(chartId);
        const chart = chartParts.find((p) => p.path === chartPath);
        if (!chart) continue;
        const from = body.match(/<from>([\s\S]*?)<\/from>/)?.[1] ?? "";
        const to = body.match(/<to>([\s\S]*?)<\/to>/)?.[1] ?? "";
        const col = Number(from.match(/<col>(\d+)<\/col>/)?.[1] ?? 0);
        const row = Number(from.match(/<row>(\d+)<\/row>/)?.[1] ?? 0);
        const colOff = Number(from.match(/<colOff>(\d+)<\/colOff>/)?.[1] ?? 0);
        const rowOff = Number(from.match(/<rowOff>(\d+)<\/rowOff>/)?.[1] ?? 0);
        const toCol = to ? Number(to.match(/<col>(\d+)<\/col>/)?.[1] ?? 0) : undefined;
        const toRow = to ? Number(to.match(/<row>(\d+)<\/row>/)?.[1] ?? 0) : undefined;
        const ext = body.match(/<ext\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
        const width = ext ? Number(ext[1]) / 9525 : undefined;
        const height = ext ? Number(ext[2]) / 9525 : undefined;
        const parsed = parseChartXml(chart.xml, sp.name, data);
        if (parsed) {
          models.push({
            ...parsed,
            id: `${sd.id}-chart${ci++}`,
            sheetId: sd.id,
            sheetName: sp.name,
            anchor: { col, row, colOff, rowOff, toCol, toRow, width, height },
          });
        }
      }
    }

    // 图片锚点（和图表共用 drawing；用于在应用内显示、并保留媒体文件）
    for (const anchorTag of ["oneCellAnchor", "twoCellAnchor", "absoluteAnchor"]) {
      const re = new RegExp(`<${anchorTag}\\b[^>]*>([\\s\\S]*?)</${anchorTag}>`, "g");
      for (const am of drawingXml.matchAll(re)) {
        const body = am[1];
        const embed = body.match(/<(?:a:)?blip\b[^>]*r:embed="([^"]+)"/)?.[1];
        if (!embed) continue;
        const path = imageRelMap.get(embed);
        const mediaItem = media?.find((x) => x.path === path);
        if (!mediaItem) continue;
        const from = body.match(/<from>([\s\S]*?)<\/from>/)?.[1] ?? "";
        const to = body.match(/<to>([\s\S]*?)<\/to>/)?.[1] ?? "";
        const ext = body.match(/<ext\b[^>]*cx="(\d+)"[^>]*cy="(\d+)"/);
        const col = Number(from.match(/<col>(\d+)<\/col>/)?.[1] ?? 0);
        const row = Number(from.match(/<row>(\d+)<\/row>/)?.[1] ?? 0);
        images.push({
          sheetId: sd.id, sheetName: sp.name,
          base64: mediaItem.base64, extension: mediaItem.extension,
          anchor: {
            col, row,
            colOff: Number(from.match(/<colOff>(\d+)<\/colOff>/)?.[1] ?? 0),
            rowOff: Number(from.match(/<rowOff>(\d+)<\/rowOff>/)?.[1] ?? 0),
            toCol: to ? Number(to.match(/<col>(\d+)<\/col>/)?.[1] ?? 0) : undefined,
            toRow: to ? Number(to.match(/<row>(\d+)<\/row>/)?.[1] ?? 0) : undefined,
            width: ext ? Number(ext[1]) / 9525 : undefined,
            height: ext ? Number(ext[2]) / 9525 : undefined,
          },
        });
      }
    }
  }
  return { models, drawings, images };
}

function parseChartXml(xml: string, sheetName: string, data: Map<string, any>): Omit<ChartModel, "id" | "sheetId" | "sheetName" | "anchor"> | null {
  const title = (() => {
    const t = xml.match(/<(?:c:)?title>([\s\S]*?)<\/(?:c:)?title>/)?.[1];
    return t ? textOf(t).trim() : "";
  })();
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
      const catValues = cats.length ? cats : resolveRef(chartRefText(catBlock), sheetName, data);
      const numValues = vals.length ? vals : resolveRef(chartRefText(valBlock), sheetName, data);
      series.push({
        name: name || (t.type === "pie" ? "系列1" : `系列${series.length + 1}`),
        categories: catValues,
        values: numValues.map((v) => typeof v === "number" ? v : (v != null && v !== "" && isFinite(Number(v)) ? Number(v) : null)),
        type: t.type,
        stack: t.grouping === "stacked" || t.grouping === "percentStacked" ? "total" : undefined,
        horizontal: t.horizontal,
      });
    }
  }
  const grouping = types[0]?.grouping ?? "";
  return { title, kind, horizontal: types.some((t) => t.horizontal), grouping, series };
}

function num(v: any): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** 从当前选区创建一个图表模型（柱/条/折线/饼/圆环/组合） */
export function buildChartModel(
  sheet: any,
  opts: { kind: ChartModel["kind"]; grouping: ChartModel["grouping"]; horizontal: boolean; title?: string },
): ChartModel | null {
  const sel = sheet?.getSelection?.()?.getActiveRange?.();
  if (!sel) return null;
  const r0 = sel.getRow(), c0 = sel.getColumn();
  const values = sel.getValues?.() ?? [];
  const display = sel.getDisplayValues?.() ?? values;
  const rows = values.length, cols = values[0]?.length ?? 0;
  if (rows < 1 || cols < 1) return null;
  if (rows * cols < 2) return null;
  const isText = (v: any) => v !== null && v !== undefined && v !== "" && !Number.isFinite(Number(v));
  const headerRow = rows > 1 && values[0].some((v: any) => v !== null && v !== "") && values[0].every(isText);
  const headerCol = cols > 1 && values.every((row: any[]) => row[0] === null || row[0] === undefined || row[0] === "" || isText(row[0]));
  const dataStartRow = headerRow ? 1 : 0;
  const dataStartCol = headerCol ? 1 : 0;
  const dataRows = rows - dataStartRow;
  if (dataRows < 1) return null;
  const valueCols: number[] = [];
  for (let c = dataStartCol; c < cols; c++) valueCols.push(c);
  if (!valueCols.length) valueCols.push(c0 === 0 ? 0 : 0);
  const categories: any[] = [];
  for (let r = dataStartRow; r < rows; r++) {
    categories.push(headerCol ? (display[r]?.[0] ?? values[r]?.[0] ?? r + 1) : r + 1);
  }
  const series: ChartSeriesModel[] = valueCols.map((c, i) => {
    const name = headerRow ? String(display[0]?.[c] ?? values[0]?.[c] ?? `系列${i + 1}`) : `系列${i + 1}`;
    const vals = [];
    for (let r = dataStartRow; r < rows; r++) vals.push(num(values[r]?.[c]));
    return {
      name,
      categories,
      values: vals,
      type: opts.kind === "line" || opts.kind === "area" ? "line"
        : (opts.kind === "pie" || opts.kind === "doughnut") ? "pie"
        : (opts.kind === "combo" && i > 0) ? "line" : "bar",
      stack: opts.grouping === "stacked" || opts.grouping === "percentStacked" ? "total" : undefined,
      horizontal: opts.horizontal,
    };
  });
  if ((opts.kind === "pie" || opts.kind === "doughnut") && series.length > 1) series.length = 1;
  return {
    id: `new-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    sheetId: sheet.getSheetId?.() ?? "",
    sheetName: sheet.getSheetName?.() ?? "",
    title: opts.title || "图表",
    kind: opts.kind,
    horizontal: opts.horizontal,
    grouping: opts.grouping,
    series,
    anchor: { col: c0 + cols + 1, row: r0, width: 480, height: 300 },
    source: "created",
    range: {
      startRow: r0, startCol: c0, endRow: r0 + rows - 1, endCol: c0 + cols - 1,
      headerRow, headerCol, dataStartRow: r0 + dataStartRow, dataStartCol: c0 + dataStartCol,
      categoriesCol: headerCol ? c0 : undefined,
      valueCols: valueCols.map((c) => c0 + c),
    },
  };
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
  const sheetNameById = new Map<string, string>((snapshot?.sheetOrder ?? []).map((id: string) => {
    const sd = snapshot?.sheets?.[id] ?? (Array.isArray(snapshot?.sheets) ? snapshot.sheets.find((x: any) => x.id === id) : null);
    return [id, sd?.name ?? ""];
  }));
  for (const c of created) {
    if (!c.sheetName) c.sheetName = sheetNameById.get(c.sheetId) ?? "";
  }
  const names = new Set<string>([...raws.map((r) => r.sheetName), ...created.map((c) => c.sheetName)]);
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
    const raw = raws.find((r) => r.sheetName === sheetName);
    const made = created.filter((c) => c.sheetName === sheetName);
    if (!raw && !made.length) continue;

    const drawingPath = `xl/drawings/drawing${drawingNo++}.xml`;
    const drawRelsPath = drawingPath.replace(/^xl\/drawings\//, "xl/drawings/_rels/") + ".rels";
    let drawXml = raw?.drawingXml ?? buildDrawingRoot();
    const prefix = drawingPrefix(drawXml);
    let drawRels = raw?.drawingRelsXml ?? '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    const usedRels = new Set([...drawRels.matchAll(/\bId="([^"]+)"/g)].map((m) => m[1]));
    const partPaths: string[] = [];

    // 原始图表部件原样回填
    for (const c of raw?.charts ?? []) {
      let path = c.path;
      if (zip.file(path)) {
        do { path = `xl/charts/chart${chartNo++}.xml`; } while (zip.file(path));
        drawRels = drawRels.replace(new RegExp(`Target="${c.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`), `Target="/${path}"`);
      }
      zip.file(path, c.xml);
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
      zip.file(path, buildChartXml(model));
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
    sx = sx.replace("</worksheet>", `<drawing r:id="${drawRid}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></worksheet>`);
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
