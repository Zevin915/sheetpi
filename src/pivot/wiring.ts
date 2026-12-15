// 透视接线公共模块（PA-2，规划 §4.3 / 第二轮 §2.1 的五处 + worksheet 里的 <pivotTableParts> = 六处）。
// 从 reattachPivotParts 抽出来，A 的回注和 B-b 的写出共用。
// 纯 zip / XML 字符串操作，只依赖 jszip，Node 与浏览器都能跑。
import JSZip from "jszip";
import { attrs, parseRels, relsPathFor, type Rel } from "./parse";

export const RT_PIVOT_TABLE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable";
export const RT_PIVOT_CACHE_DEF = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition";
export const RT_PIVOT_CACHE_RECORDS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheRecords";
export const CT_PIVOT_TABLE = "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml";
export const CT_PIVOT_CACHE_DEF = "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml";
export const CT_PIVOT_CACHE_RECORDS = "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheRecords+xml";

const EMPTY_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';

/** 解析 workbook.xml + rels 得到「表名 → 包内路径」（与 convert.ts 的 parseSheetPaths 同一逻辑，抽出供 pivot 模块复用）。 */
export function sheetPathsFrom(wbXml: string, relsXml: string): Map<string, string> {
  const relMap = new Map<string, string>();
  for (const rel of parseRels(relsXml)) relMap.set(rel.id, rel.target.replace(/^\//, ""));
  const out = new Map<string, string>();
  for (const m of wbXml.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const a = attrs(m[0]);
    const target = a["r:id"] ? relMap.get(a["r:id"]) : undefined;
    if (a.name && target) {
      const p = target.startsWith("xl/") ? target : `xl/${target}`;
      out.set(a.name.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"), p);
    }
  }
  return out;
}

/** 现有 rels 里用掉的最大 rIdN + 1（没有 rId 时从 1 起）。 */
export function nextRid(xml: string): string {
  let max = 0;
  for (const m of xml.matchAll(/\brId(\d+)\b/g)) max = Math.max(max, parseInt(m[1], 10));
  return `rId${max + 1}`;
}

export function relsXml(entries: { id: string; type: string; target: string }[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries
    .map((e) => `<Relationship Id="${e.id}" Type="${e.type}" Target="${e.target}"/>`)
    .join("")}</Relationships>`;
}

async function textOf(zip: JSZip, path: string): Promise<string | null> {
  const f = zip.file(path);
  return f ? await f.async("string") : null;
}

/** 接线一：[Content_Types].xml 补 Override（已存在的 PartName 跳过）。 */
export async function addContentTypes(zip: JSZip, overrides: { partPath: string; contentType: string }[]): Promise<void> {
  if (!overrides.length) return;
  let ct = (await textOf(zip, "[Content_Types].xml")) ?? "";
  if (!ct) return;
  const add = overrides.filter((o) => !ct!.includes(`PartName="/${o.partPath}"`));
  if (!add.length) return;
  ct = ct.replace("</Types>", `${add.map((o) => `<Override PartName="/${o.partPath}" ContentType="${o.contentType}"/>`).join("")}</Types>`);
  zip.file("[Content_Types].xml", ct);
}

/** 接线二：宿主表 rels 加 pivotTable 关系（rels 不存在则新建），返回新 rId。target 相对宿主 sheet 目录。 */
export async function addSheetPivotRel(zip: JSZip, sheetPath: string, pivotTablePath: string): Promise<string | null> {
  const relsPath = relsPathFor(sheetPath);
  let rx = (await textOf(zip, relsPath)) ?? EMPTY_RELS;
  const id = nextRid(rx);
  const dir = sheetPath.replace(/\/[^/]+$/, "");
  let target = pivotTablePath.startsWith("/") ? pivotTablePath.slice(1) : pivotTablePath;
  if (!target.startsWith("xl/")) target = `xl/${target}`;
  // 相对化：xl/worksheets/sheet1.xml → ../pivotTables/pivotTable1.xml
  const from = dir.split("/");
  const to = target.split("/");
  let common = 0;
  while (common < from.length - 1 && common < to.length - 1 && from[common] === to[common]) common++;
  const rel = [...from.slice(common).map(() => ".."), ...to.slice(common)].join("/") || to[to.length - 1];
  rx = rx.replace("</Relationships>", `<Relationship Id="${id}" Type="${RT_PIVOT_TABLE}" Target="${rel}"/></Relationships>`);
  zip.file(relsPath, rx);
  return id;
}

/** 接线三：worksheet XML 末尾补 <pivotTableParts>（已有元素时不重复写）。 */
export function addPivotTablePartsElement(sheetXml: string, rids: string[]): string {
  if (!rids.length || /<pivotTableParts\b/.test(sheetXml)) return sheetXml;
  const block = `<pivotTableParts count="${rids.length}">${rids.map((id) => `<pivotTablePart r:id="${id}"/>`).join("")}</pivotTableParts>`;
  return sheetXml.replace("</worksheet>", `${block}</worksheet>`);
}

/** 接线四：workbook rels 加 pivotCacheDefinition 关系，返回新 rId。target 相对 xl/ 目录。 */
export async function addWorkbookCacheRel(zip: JSZip, cacheDefPath: string): Promise<string | null> {
  const relsPath = "xl/_rels/workbook.xml.rels";
  let rx = (await textOf(zip, relsPath)) ?? EMPTY_RELS;
  const id = nextRid(rx);
  let target = cacheDefPath.startsWith("/") ? cacheDefPath.slice(1) : cacheDefPath;
  if (!target.startsWith("xl/")) target = `xl/${target}`;
  target = target.replace(/^xl\//, ""); // workbook.xml 的 base 是 xl/
  rx = rx.replace("</Relationships>", `<Relationship Id="${id}" Type="${RT_PIVOT_CACHE_DEF}" Target="${target}"/></Relationships>`);
  zip.file(relsPath, rx);
  return id;
}

/** 接线五：workbook.xml 写 <pivotCaches> 块（排在 </workbook> 前；没有条目时不写）。 */
export function addPivotCachesToWorkbook(wbXml: string, entries: { cacheId: string; rid: string }[]): string {
  if (!entries.length || /<pivotCaches\b/.test(wbXml)) return wbXml;
  const block = `<pivotCaches>${entries.map((e) => `<pivotCache cacheId="${e.cacheId}" r:id="${e.rid}"/>`).join("")}</pivotCaches>`;
  return wbXml.replace("</workbook>", `${block}</workbook>`);
}

/** 读一个 rels 里的全部关系（不存在返回空表）。 */
export async function readRels(zip: JSZip, relsPath: string): Promise<Rel[]> {
  const xml = await textOf(zip, relsPath);
  return xml ? parseRels(xml) : [];
}
