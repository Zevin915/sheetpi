// xlsx 图表解析（只读模型）：drawing 锚点 + chart XML 系列/分类/数值。
// 渲染用 ECharts；保存时保留原始 drawing/chart 部件（见 convert.ts 的 reattachCharts）。
import JSZip from "jszip";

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
}
export interface ChartDrawingRaw {
  sheetId: string;
  sheetName: string;
  drawingPath: string;
  drawingXml: string;
  drawingRelsPath?: string;
  drawingRelsXml?: string;
  charts: { path: string; xml: string; relsPath?: string; relsXml?: string }[];
}
export interface ChartParseResult {
  models: ChartModel[];
  drawings: ChartDrawingRaw[];
}

const MONTHS = new Set(["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"]);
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
  if (!wbXml || !wbRels) return { models: [], drawings: [] };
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
    for (const m of (drawingRelsXml ?? "").matchAll(/<Relationship\b[^>]*\/?>/g)) {
      const id = attr(m[0], "Id"), t = attr(m[0], "Target");
      if (id && t && (attr(m[0], "Type") ?? "").endsWith("/chart")) {
        chartRelMap.set(id, resolvePart(drawingPath, t));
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
    const raw: ChartDrawingRaw = { sheetId: sd.id, sheetName: sp.name, drawingPath, drawingXml, drawingRelsPath, drawingRelsXml, charts: chartParts };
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
  }
  return { models, drawings };
}

function parseChartXml(xml: string, sheetName: string, data: Map<string, any>): Omit<ChartModel, "id" | "sheetId" | "sheetName" | "anchor"> | null {
  const title = (() => {
    const t = xml.match(/<title>([\s\S]*?)<\/title>/)?.[1];
    return t ? textOf(t).trim() : "";
  })();
  const types: { tag: string; type: ChartSeriesModel["type"]; grouping: ChartModel["grouping"]; horizontal: boolean; body: string }[] = [];
  for (const tag of ["barChart", "lineChart", "pieChart", "doughnutChart", "areaChart"]) {
    for (const body of tagBlock(xml, tag)) {
      const grouping = (body.match(/<grouping\b[^>]*val="([^"]+)"/)?.[1] ?? "") as ChartModel["grouping"];
      const horizontal = tag === "barChart" && (body.match(/<barDir\b[^>]*val="bar"/) != null);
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
      const txBlock = ser.match(/<tx>([\s\S]*?)<\/tx>/)?.[1] ?? "";
      const nameRef = chartRefText(txBlock);
      const name = nameRef ? String(resolveRef(nameRef, sheetName, data)[0] ?? "") : (txBlock.match(/<v>([\s\S]*?)<\/v>/)?.[1] ? unesc(txBlock.match(/<v>([\s\S]*?)<\/v>/)![1]) : "");
      const catBlock = ser.match(/<cat>([\s\S]*?)<\/cat>/)?.[1] ?? "";
      const valBlock = ser.match(/<val>([\s\S]*?)<\/val>/)?.[1] ?? "";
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

/** 把快照里保存的原始图表 drawing/chart 部件回填到 exceljs 导出的 xlsx。
 *  首期处理“图表 drawing”场景；若目标 sheet 已有图片 drawing，暂不合并（避免破坏图片）。
 */
export async function reattachCharts(snapshot: any, buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const raws: ChartDrawingRaw[] = snapshot?.__chartRaw ?? [];
  if (!raws.length) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  const wbRels = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wbXml || !wbRels) return buffer;
  const relMap = new Map<string, string>();
  for (const m of wbRels.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const id = attr(m[0], "Id"), target = attr(m[0], "Target");
    if (id && target) relMap.set(id, target.replace(/^\//, ""));
  }
  const sheetPath = new Map<string, string>();
  for (const m of wbXml.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const name = attr(m[0], "name"), rid = attr(m[0], "r:id");
    const target = rid ? relMap.get(rid) : undefined;
    if (name && target) sheetPath.set(unesc(name), target.startsWith("xl/") ? target : `xl/${target}`);
  }
  let changed = false;
  for (const raw of raws) {
    const sp = sheetPath.get(raw.sheetName);
    if (!sp || !raw.charts.length) continue;
    let sx = await zip.file(sp)?.async("string");
    if (!sx || /<drawing\b/.test(sx)) continue; // 已有图片 drawing，首期不合并
    if (/<pic|<a:blip/.test(raw.drawingXml)) continue; // 图表+图片混合 drawing，首期不动
    const relPath = sp.replace(/^xl\/worksheets\//, "xl/worksheets/_rels/") + ".rels";
    let rels = await zip.file(relPath)?.async("string") ?? '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    const usedIds = new Set([...rels.matchAll(/\bId="([^"]+)"/g)].map((m) => m[1]));
    let n = 1; while (usedIds.has(`rId${n}`)) n++;
    const drawRid = `rId${n}`;
    // 选一个未占用的 drawing 路径
    let drawNo = 1; let drawPath = "xl/drawings/drawing1.xml";
    while (zip.file(drawPath)) { drawNo++; drawPath = `xl/drawings/drawing${drawNo}.xml`; }
    const drawRelsPath = drawPath.replace(/^xl\/drawings\//, "xl/drawings/_rels/") + ".rels";
    // 图表路径若冲突则换名，并同步 drawing rels
    let chartXmlRels = raw.drawingRelsXml ?? "";
    for (const c of raw.charts) {
      if (zip.file(c.path) && c.path !== drawPath) {
        // 极少见：输出已有同名 chart；生成唯一路径并改 Target
        let i = 1; let p = `xl/charts/chart${i}.xml`;
        while (zip.file(p)) { i++; p = `xl/charts/chart${i}.xml`; }
        chartXmlRels = chartXmlRels.replace(new RegExp(`Target="${c.path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`), `Target="/${p}"`);
        c.path = p;
      }
    }
    zip.file(drawPath, raw.drawingXml);
    if (chartXmlRels) zip.file(drawRelsPath, chartXmlRels);
    for (const c of raw.charts) {
      zip.file(c.path, c.xml);
      if (c.relsPath && c.relsXml) zip.file(c.relsPath, c.relsXml);
    }
    rels = rels.replace("</Relationships>", `<Relationship Id="${drawRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="/${drawPath}"/></Relationships>`);
    zip.file(relPath, rels);
    sx = sx.replace("</worksheet>", `<drawing r:id="${drawRid}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/></worksheet>`);
    zip.file(sp, sx);
    // content types
    const ctPath = "[Content_Types].xml";
    let ct = await zip.file(ctPath)?.async("string");
    if (ct) {
      const add: string[] = [];
      if (!ct.includes(`PartName="/${drawPath}"`)) add.push(`<Override PartName="/${drawPath}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
      for (const c of raw.charts) {
        if (!ct.includes(`PartName="/${c.path}"`)) add.push(`<Override PartName="/${c.path}" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
      }
      if (add.length) { ct = ct.replace("</Types>", add.join("") + "</Types>"); zip.file(ctPath, ct); }
    }
    changed = true;
  }
  return changed ? (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer : buffer;
}
