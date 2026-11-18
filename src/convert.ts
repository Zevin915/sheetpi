// xlsx ⇄ Univer 快照 双向转换（exceljs）
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { shiftFormula } from "./formula";
import { parseXlsxCharts, parseChartSheets, reattachChartSheets, reattachCharts } from "./charts";

import type { Worksheet } from "exceljs";

/* ---------- 工具 ---------- */

/** Excel ARGB（8 位）→ Univer/CSS 颜色（#RRGGBB） */
function argbToRgb(argb?: string): string | undefined {
  if (!argb) return undefined;
  const c = argb.length === 8 ? argb.slice(2) : argb;
  return c.startsWith("#") ? c : "#" + c;
}

// Office 默认主题色板（theme1.xml 读取失败时兜底）：lt1/dk1/lt2/dk2/accent1..6/hlink/folHlink
const DEFAULT_THEME = [
  "FFFFFF", "000000", "E7E6E6", "44546A",
  "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47",
  "0563C1", "954F72",
];
function applyTint(hex: string, tint: number): string {
  const t = Math.max(-1, Math.min(1, tint || 0));
  const ch = (i: number) => {
    const c = parseInt(hex.slice(i, i + 2), 16);
    const v = t < 0 ? c * (1 + t) : c * (1 - t) + 255 * t;
    return Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  };
  return `#${ch(0)}${ch(2)}${ch(4)}`.toUpperCase();
}
function colorToRgb(c: any, theme: string[]): string | undefined {
  if (!c) return undefined;
  if (c.argb) return argbToRgb(c.argb);
  if (typeof c.theme === "number" && theme[c.theme]) {
    return applyTint(theme[c.theme], Number(c.tint ?? 0));
  }
  return undefined;
}
/** 读取工作簿主题色板；Excel 默认大量使用 theme+tint，仅读 argb 会整片丢色 */
async function readThemePalette(buffer: ArrayBuffer): Promise<string[]> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const xml = await zip.file("xl/theme/theme1.xml")?.async("string");
    if (!xml) return DEFAULT_THEME;
    const scheme = xml.match(/<a:clrScheme[\s\S]*?<\/a:clrScheme>/)?.[0] ?? "";
    const get = (tag: string): string | undefined => {
      const block = scheme.match(new RegExp(`<a:${tag}[^>]*>([\\s\\S]*?)<\\/a:${tag}>`))?.[1];
      if (!block) return undefined;
      return block.match(/<a:srgbClr[^>]*val="([0-9A-Fa-f]{6})"/)?.[1]
        ?? block.match(/<a:sysClr[^>]*lastClr="([0-9A-Fa-f]{6})"/)?.[1];
    };
    const order = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];
    return order.map((tag, i) => get(tag) ?? DEFAULT_THEME[i]);
  } catch {
    return DEFAULT_THEME;
  }
}

/** Univer/CSS 颜色（#RRGGBB）→ Excel ARGB */
function rgbToArgb(rgb?: string): string | undefined {
  if (!rgb) return undefined;
  const c = rgb.replace(/^#/, "");
  return c.length === 8 ? c : "FF" + c;
}

function excelDateToSerial(d: Date): number {
  // 保留小数天：带时间的日期不能 round 到整天，否则 12:00 后会跨日、时间全丢
  const utc = Date.UTC(
    d.getFullYear(), d.getMonth(), d.getDate(),
    d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds(),
  );
  return utc / 86400000 + 25569;
}

function serialToDate(serial: number): Date {
  return new Date((serial - 25569) * 86400000);
}

function indexToLetter(n: number): string {
  let s = "";
  let x = n;
  while (x >= 0) { s = String.fromCharCode(65 + (x % 26)) + s; x = Math.floor(x / 26) - 1; }
  return s;
}
function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function xmlUnescape(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function quoteSheetName(name: string): string {
  return `'${name.replace(/'/g, "''")}'`;
}
function parseLinkLocation(loc: string): { sheet: string; row: number; col: number } | null {
  const m = loc.replace(/^#/, "").trim().match(/^'?(.+?)'?!\$?([A-Z]+)\$?(\d+)$/);
  if (!m) return null;
  let col = 0;
  for (const ch of m[2]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { sheet: m[1].replace(/''/g, "'"), row: Number(m[3]) - 1, col: col - 1 };
}
function parseSheetPaths(wbXml: string, relsXml: string): Map<string, string> {
  const relMap = new Map<string, string>();
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const tag = m[0];
    const id = tag.match(/\bId="([^"]+)"/)?.[1];
    const target = tag.match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target) relMap.set(id, target.replace(/^\//, ""));
  }
  const out = new Map<string, string>();
  for (const m of wbXml.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const tag = m[0];
    const name = tag.match(/\bname="([^"]+)"/)?.[1];
    const rid = tag.match(/\br:id="([^"]+)"/)?.[1];
    if (!name || !rid) continue;
    const target = relMap.get(rid);
    if (target) out.set(xmlUnescape(name), target.startsWith("xl/") ? target : `xl/${target}`);
  }
  return out;
}

/** 在生成的 xlsx 里写入 Excel 原生内部超链接（location 而非外链） */
async function addInternalHyperlinks(snapshot: any, buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const toc = snapshot.__toc;
  const search = snapshot.__searchLinks;
  if (!toc && !search) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wbXml || !relsXml) return buffer;
  const sheetPath = parseSheetPaths(wbXml, relsXml);
  const sheets: any[] = Array.isArray(snapshot.sheets) ? snapshot.sheets : Object.values(snapshot.sheets ?? {});
  const nameById = new Map<string, string>(sheets.map((sd: any) => [sd.id, sd.name]));
  const linksBySheet = new Map<string, string[]>();
  const push = (sheetName: string | undefined, xml: string) => {
    if (!sheetName) return;
    const arr = linksBySheet.get(sheetName) ?? [];
    arr.push(xml);
    linksBySheet.set(sheetName, arr);
  };
  if (toc?.sheetId) {
    const tocName = nameById.get(toc.sheetId);
    for (const [rowKey, targetId] of Object.entries(toc.rows ?? {})) {
      const targetName = nameById.get(String(targetId));
      if (!targetName || !tocName) continue;
      const ref = `C${Number(rowKey) + 1}`;
      push(tocName, `<hyperlink ref="${ref}" location="${xmlEscape(`${quoteSheetName(targetName)}!A1`)}"/>`);
    }
  }
  if (search?.sheetId) {
    const searchName = nameById.get(search.sheetId);
    for (const [rowKey, hit] of Object.entries(search.rows ?? {})) {
      const h: any = hit;
      const targetName = nameById.get(h.sheetId);
      if (!targetName || !searchName) continue;
      const ref = `E${Number(rowKey) + 1}`;
      const target = `${quoteSheetName(targetName)}!${indexToLetter(Number(h.col))}${Number(h.row) + 1}`;
      push(searchName, `<hyperlink ref="${ref}" location="${xmlEscape(target)}"/>`);
    }
  }
  for (const [sheetName, links] of linksBySheet) {
    const path = sheetPath.get(sheetName);
    if (!path) continue;
    let xml = await zip.file(path)?.async("string");
    if (!xml) continue;
    if (xml.includes("<hyperlinks>")) {
      xml = xml.replace("</hyperlinks>", `${links.join("")}</hyperlinks>`);
    } else {
      const block = `<hyperlinks>${links.join("")}</hyperlinks>`;
      if (xml.includes("<pageMargins")) xml = xml.replace("<pageMargins", `${block}<pageMargins`);
      else xml = xml.replace("</worksheet>", `${block}</worksheet>`);
    }
    zip.file(path, xml);
  }
  return (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
}

export interface PivotInfo { count: number; sheets: string[]; }

/** 检测 xlsx 内的 pivotTable/pivotCache。当前只用于提示，不做解析或保真。 */
export async function detectPivotTables(buffer: ArrayBuffer): Promise<PivotInfo> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const files = Object.keys(zip.files).filter((p) => /^xl\/pivotTables\/[^/]+\.xml$/i.test(p));
    if (!files.length) return { count: 0, sheets: [] };
    const wbXml = await zip.file("xl/workbook.xml")?.async("string");
    const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
    const sheetPath = wbXml && relsXml ? parseSheetPaths(wbXml, relsXml) : new Map<string, string>();
    const pathToName = new Map<string, string>();
    for (const [name, path] of sheetPath) pathToName.set(path, name);
    const sheets = new Set<string>();
    for (const path of sheetPath.values()) {
      const relsPath = path.replace(/\/([^/]+)$/, "/_rels/$1.rels");
      const rx = await zip.file(relsPath)?.async("string");
      if (!rx) continue;
      for (const m of rx.matchAll(/<Relationship\b[^>]*\/?>/g)) {
        const tag = m[0];
        if (!/Type="[^"]*\/pivotTable"/i.test(tag)) continue;
        const name = pathToName.get(path);
        if (name) sheets.add(name);
      }
    }
    return { count: files.length, sheets: [...sheets] };
  } catch {
    return { count: 0, sheets: [] };
  }
}

export interface PivotRaw {
  parts: Record<string, string>;
  relations: { sheet: string; type: string; target: string }[];
  contentTypes: string[];
  workbookPivotCaches?: string;
  cacheRel?: { type: string; target: string };
}

/** 提取 pivot OOXML 原始部件；仅在未编辑时回填，保证只读保真。 */
export async function extractPivotParts(buffer: ArrayBuffer): Promise<PivotRaw | null> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const partPaths = Object.keys(zip.files).filter((p) => /^xl\/(pivotTables|pivotCache)\//i.test(p) && !zip.files[p].dir);
    if (!partPaths.length) return null;
    const parts: Record<string, string> = {};
    for (const p of partPaths) {
      const b = await zip.file(p)?.async("uint8array");
      if (b) parts[p] = bytesToBase64(b);
    }
    const wbXml = await zip.file("xl/workbook.xml")?.async("string");
    const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
    if (!wbXml || !relsXml) return { parts, relations: [], contentTypes: [] };
    const sheetPath = parseSheetPaths(wbXml, relsXml);
    const relations: PivotRaw["relations"] = [];
    const workbookPivotCaches = wbXml.match(/<pivotCaches\b[\s\S]*?<\/pivotCaches>/)?.[0] ?? "";
    const cacheRelTag = relsXml.match(/<Relationship\b[^>]*Type="[^"]*\/pivotCacheDefinition"[^>]*\/?>/)?.[0] ?? "";
    const cacheRel = cacheRelTag ? {
      type: cacheRelTag.match(/\bType="([^"]+)"/)?.[1] ?? "",
      target: cacheRelTag.match(/\bTarget="([^"]+)"/)?.[1] ?? "",
    } : undefined;
    for (const [sheet, path] of sheetPath) {
      const relsPath = path.replace(/\/([^/]+)$/, "/_rels/$1.rels");
      const rx = await zip.file(relsPath)?.async("string");
      if (!rx) continue;
      for (const m of rx.matchAll(/<Relationship\b[^>]*\/?>/g)) {
        const tag = m[0];
        if (!/Type="[^"]*\/pivotTable"/i.test(tag)) continue;
        const type = tag.match(/\bType="([^"]+)"/)?.[1] ?? "";
        const target = tag.match(/\bTarget="([^"]+)"/)?.[1] ?? "";
        if (type && target) relations.push({ sheet, type, target });
      }
    }
    const ct = await zip.file("[Content_Types].xml")?.async("string") ?? "";
    const contentTypes = [...ct.matchAll(/<Override\b[^>]*PartName="\/xl\/(?:pivotTables|pivotCache)\/[^"]*"[^>]*\/>/g)].map((m) => m[0]);
    return { parts, relations, contentTypes, workbookPivotCaches: workbookPivotCaches || undefined, cacheRel };
  } catch {
    return null;
  }
}

async function reattachPivotParts(snapshot: any, buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const raw: PivotRaw | undefined = snapshot.__pivotRaw;
  if (!raw?.parts || !Object.keys(raw.parts).length) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  for (const [path, b64] of Object.entries(raw.parts)) {
    if (!zip.file(path)) zip.file(path, base64ToBytes(b64));
  }
  // content types：补 pivot overrides
  let ct = await zip.file("[Content_Types].xml")?.async("string");
  if (ct) {
    const add = raw.contentTypes.filter((tag) => {
      const part = tag.match(/PartName="([^"]+)"/)?.[1] ?? "";
      return part && !ct!.includes(`PartName="${part}"`);
    });
    if (add.length) {
      ct = ct.replace("</Types>", `${add.join("")}</Types>`);
      zip.file("[Content_Types].xml", ct);
    }
  }
  let wbXml = await zip.file("xl/workbook.xml")?.async("string");
  let relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wbXml || !relsXml) return (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
  if (raw.workbookPivotCaches && !wbXml.includes("<pivotCaches")) {
    const cacheId = `rIdPivotCache1`;
    if (raw.cacheRel) {
      relsXml = relsXml.replace("</Relationships>", `<Relationship Id="${cacheId}" Type="${raw.cacheRel.type}" Target="${raw.cacheRel.target}"/></Relationships>`);
      zip.file("xl/_rels/workbook.xml.rels", relsXml);
    }
    const block = raw.workbookPivotCaches.replace(/r:id="[^"]+"/, `r:id="${cacheId}"`);
    wbXml = wbXml.replace("</workbook>", `${block}</workbook>`);
    zip.file("xl/workbook.xml", wbXml);
  }
  const sheetPath = parseSheetPaths(wbXml, relsXml);
  const bySheet = new Map<string, PivotRaw["relations"]>();
  for (const rel of raw.relations) {
    const arr = bySheet.get(rel.sheet) ?? [];
    arr.push(rel);
    bySheet.set(rel.sheet, arr);
  }
  let n = 0;
  for (const [sheet, rels] of bySheet) {
    const path = sheetPath.get(sheet);
    if (!path) continue;
    const relsPath = path.replace(/\/([^/]+)$/, "/_rels/$1.rels");
    let rx = await zip.file(relsPath)?.async("string") ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    const newRids: string[] = [];
    for (const rel of rels) {
      const id = `rIdPivot${++n}`;
      newRids.push(id);
      rx = rx.replace("</Relationships>", `<Relationship Id="${id}" Type="${rel.type}" Target="${rel.target}"/></Relationships>`);
    }
    zip.file(relsPath, rx);
    let sx = await zip.file(path)?.async("string");
    if (!sx || !newRids.length) continue;
    if (!/<pivotTableParts\b/.test(sx)) {
      const block = `<pivotTableParts count="${newRids.length}">${newRids.map((id) => `<pivotTablePart r:id="${id}"/>`).join("")}</pivotTableParts>`;
      sx = sx.replace("</worksheet>", `${block}</worksheet>`);
      zip.file(path, sx);
    }
  }
  return (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
}

/** 从 xlsx 读取内部超链接（sheet 名 → A1 ref → location） */
async function readHyperlinks(buffer: ArrayBuffer): Promise<Map<string, Map<string, string>>> {
  const out = new Map<string, Map<string, string>>();
  try {
    const zip = await JSZip.loadAsync(buffer);
    const wbXml = await zip.file("xl/workbook.xml")?.async("string");
    const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
    if (!wbXml || !relsXml) return out;
    const sheetPath = parseSheetPaths(wbXml, relsXml);
    for (const [name, path] of sheetPath) {
      const xml = await zip.file(path)?.async("string");
      if (!xml) continue;
      const map = new Map<string, string>();
      for (const hm of xml.matchAll(/<hyperlink\b[^>]*\/?>/g)) {
        const tag = hm[0];
        const ref = tag.match(/\bref="([^"]+)"/)?.[1];
        const loc = tag.match(/\blocation="([^"]+)"/)?.[1];
        if (ref && loc) map.set(ref, xmlUnescape(loc));
      }
      out.set(name, map);
    }
  } catch { /* ignore */ }
  return out;
}

function colLetterToIndex(s: string): number {
  let n = 0;
  for (const ch of s.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function parseRangeString(r: string) {
  const m = r.toUpperCase().match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
  if (!m) return null;
  const c1 = colLetterToIndex(m[1]);
  const r1 = parseInt(m[2], 10) - 1;
  const c2 = m[3] ? colLetterToIndex(m[3]) : c1;
  const r2 = m[4] ? parseInt(m[4], 10) - 1 : r1;
  return {
    startRow: Math.min(r1, r2), endRow: Math.max(r1, r2),
    startColumn: Math.min(c1, c2), endColumn: Math.max(c1, c2),
  };
}

// exceljs 边框样式 -> Univer BorderStyleTypes（枚举值）
const BORDER_MAP: Record<string, number> = {
  thin: 1, hair: 2, dotted: 3, dashed: 4, dashDot: 5, dashDotDot: 6,
  double: 7, medium: 8, mediumDashed: 9, mediumDashDot: 10,
  mediumDashDotDot: 11, slantDashDot: 12, thick: 13,
};
const BORDER_MAP_REV: Record<number, string> = Object.fromEntries(
  Object.entries(BORDER_MAP).map(([k, v]) => [v, k]),
);

// exceljs 对齐 -> Univer 枚举值（HorizontalAlign: 1 左 2 中 3 右；VerticalAlign: 1 上 2 中 3 下）
const H_ALIGN: Record<string, number> = { left: 1, center: 2, right: 3, justify: 4 };
const V_ALIGN: Record<string, number> = { top: 1, middle: 2, bottom: 3 };

/* ---------- xlsx -> Univer 快照 ---------- */

export async function xlsxToSnapshot(buffer: ArrayBuffer): Promise<any> {
  const wb = new ExcelJS.Workbook();
  const safe = await stripChartDrawings(buffer);
  await wb.xlsx.load(safe.buffer);
  const theme = await readThemePalette(buffer);

  const sheets: any[] = wb.worksheets.map((ws, i) => {
    const data: any = worksheetToData(ws, i, theme);
    const st = (ws as any).state;
    data.hidden = st === "veryHidden" ? 2 : st === "hidden" ? 1 : 0;
    return data;
  });
  // 读取 Excel 分组（outline）→ 应用内分组模型
  const groups: any[] = [];
  wb.worksheets.forEach((ws, i) => {
    const sheetId = (sheets[i] as any).id;
    const rowLimit = Math.max(ws.rowCount, ws.actualRowCount ?? 0); // 固定上限，getRow 会增加 rowCount
    const colLimit = Math.max(ws.columnCount, (ws.columns?.length ?? 0));
    // 行分组：连续 outlineLevel>0 的行合并为一个组
    let runStart = -1, runEnd = -1, runLevel = 0, runHidden = 0, runLen = 0;
    const flushRow = () => {
      if (runStart < 0) return;
      groups.push({
        id: `x${sheetId}r${runStart}`, sheetId, kind: "row",
        start: runStart, count: runEnd - runStart + 1,
        label: `第 ${runStart + 1}-${runEnd + 1} 行`,
        level: runLevel,
        collapsed: runHidden === runLen,
      });
      runStart = -1;
    };
    for (let r = 0; r < rowLimit; r++) {
      const row = ws.getRow(r + 1);
      const lvl = (row.outlineLevel as number) || 0;
      if (lvl > 0) {
        if (runStart < 0) { runStart = r; runEnd = r; runLevel = lvl; runHidden = 0; runLen = 0; }
        else if (lvl !== runLevel) { flushRow(); runStart = r; runLevel = lvl; runHidden = 0; runLen = 0; }
        runEnd = r; runLen++;
        if (row.hidden) runHidden++;
      } else flushRow();
    }
    flushRow();
    // 列分组
    let cStart = -1, cEnd = -1, cHidden = 0, cLen = 0, cLevel = 0;
    const flushCols = () => {
      if (cStart < 0) return;
      groups.push({
        id: `x${sheetId}c${cStart}`, sheetId, kind: "col",
        start: cStart, count: cEnd - cStart + 1,
        label: `${indexToLetter(cStart)}-${indexToLetter(cEnd)} 列`,
        level: cLevel,
        collapsed: cHidden === cLen,
      });
      cStart = -1;
    };
    for (let c = 0; c < colLimit; c++) {
      const col: any = ws.getColumn(c + 1);
      const lvl = (col?.outlineLevel as number) || 0;
      if (lvl > 0) {
        if (cStart < 0) { cStart = c; cLevel = lvl; }
        else if (lvl !== cLevel) { flushCols(); cStart = c; cLevel = lvl; cHidden = 0; cLen = 0; }
        cEnd = c; cLen++;
        if ((col as any).hidden) cHidden++;
      } else flushCols();
    }
    flushCols();
  });

  // 图片：不渲染，但把 base64/锚点保存在快照里，导出时重新写回，避免保存后画像消失
  const images: any[] = [];
  try {
    wb.worksheets.forEach((ws, i) => {
      const sheetId = (sheets[i] as any).id;
      for (const im of (ws.getImages() as any[])) {
        const media: any = (wb as any).model?.media?.[im.imageId] ?? (wb as any).media?.[im.imageId];
        if (!media?.buffer) continue;
        const anchor = (a: any) => a ? {
          nativeCol: a.nativeCol, nativeColOff: a.nativeColOff,
          nativeRow: a.nativeRow, nativeRowOff: a.nativeRowOff,
        } : undefined;
        const range = im.range ? {
          tl: anchor(im.range.tl),
          br: anchor(im.range.br),
          ext: im.range.ext,
          editAs: im.range.editAs,
        } : undefined;
        images.push({
          sheetId,
          base64: bytesToBase64(new Uint8Array(media.buffer)),
          extension: media.extension || "png",
          range,
        });
      }
    });
  } catch { /* ignore */ }

  // 大文件提示用：统计实际单元格数，避免前端再全量遍历
  let statCells = 0, statRows = 0, statCols = 0;
  for (const sd of sheets as any[]) {
    const cd = sd.cellData ?? {};
    for (const row of Object.values(cd as Record<string, any>)) {
      const cols = row ? Object.keys(row).length : 0;
      statCells += cols;
    }
    statRows = Math.max(statRows, Number(sd.rowCount ?? 0));
    statCols = Math.max(statCols, Number(sd.columnCount ?? 0));
  }
  const uid = "sx" + Math.random().toString(36).slice(2, 8);
  const result: any = {
    id: uid,
    name: uid,
    sheetOrder: sheets.map((s) => s.id),
    sheets,
    styles: collectStyles(sheets),
    appVersion: "1.0",
    __groups: groups,
    __definedNames: JSON.parse(JSON.stringify(wb.definedNames?.model ?? [])),
    __images: images,
    __stats: { cells: statCells, rows: statRows, cols: statCols },
  };
  if (safe.hasCharts) {
    try {
      const parsed = await parseXlsxCharts(buffer, sheets);
      result.__charts = parsed.models;
      result.__chartRaw = parsed.drawings;
      for (const im of parsed.images) {
        result.__images.push({ ...im, __rawChart: true });
      }
    } catch (e) {
      console.warn("图表解析失败", e);
      result.__charts = [];
      result.__chartRaw = [];
    }
  }
  try {
    const chartSheets = await parseChartSheets(buffer);
    if (chartSheets.length) result.__chartsheets = chartSheets;
  } catch { /* ignore */ }
  try {
    const pivots = await detectPivotTables(buffer);
    if (pivots.count) {
      result.__pivots = pivots;
      result.__pivotRaw = await extractPivotParts(buffer);
    }
  } catch { /* ignore */ }
  // 从 Excel 内部超链接还原「目录 / 查找结果」的跳转映射
  const idByName = new Map<string, string>(sheets.map((sd: any) => [sd.name, sd.id]));
  const linkMap = await readHyperlinks(buffer);
  for (const [sheetName, links] of linkMap) {
    if (/^目录(_\d+)?$/.test(sheetName)) {
      const rows: Record<number, string> = {};
      for (const [ref, loc] of links) {
        const m = ref.match(/^[A-Z]+(\d+)$/);
        if (!m) continue;
        const target = parseLinkLocation(loc);
        if (target && idByName.has(target.sheet)) rows[Number(m[1]) - 1] = idByName.get(target.sheet)!;
      }
      if (Object.keys(rows).length) result.__toc = { sheetId: idByName.get(sheetName), rows };
    } else if (/^查找(_\d+)?$/.test(sheetName)) {
      const rows: Record<number, any> = {};
      for (const [ref, loc] of links) {
        const m = ref.match(/^[A-Z]+(\d+)$/);
        if (!m) continue;
        const target = parseLinkLocation(loc);
        if (!target) continue;
        const sid = idByName.get(target.sheet);
        if (!sid) continue;
        rows[Number(m[1]) - 1] = { docKey: "", docName: "", sheetId: sid, row: target.row, col: target.col };
      }
      if (Object.keys(rows).length) result.__searchLinks = { sheetId: idByName.get(sheetName), rows };
    }
  }
  return result;
}

// 样式统一收集：Univer 的 styles 是 Record<id, IStyleData>，单元格用 s = styleId 引用
function collectStyles(sheets: any[]): Record<string, any> {
  const all: Record<string, any> = {};
  let n = 0;
  const keyMap = new Map<string, string>();
  for (const sheet of sheets) {
    const cellData = (sheet as any).cellData ?? {};
    for (const r of Object.keys(cellData)) {
      for (const c of Object.keys(cellData[r])) {
        const cell = cellData[r][c];
        if (cell && cell.__style) {
          const key = JSON.stringify(cell.__style);
          let id = keyMap.get(key);
          if (id === undefined) {
            id = `default${n++}`;
            all[id] = cell.__style;
            keyMap.set(key, id);
          }
          cell.s = id;
          delete cell.__style;
        }
      }
    }
  }
  return all;
}

function worksheetToData(ws: Worksheet, idx: number, theme: string[]): any {
  const cellData: Record<number, Record<number, any>> = {};
  const styleList: any[] = []; // 局部暂存，后面统一搬进全局（这里直接内联 style，最后 collect）
  const styleKeyIdx = new Map<string, number>();

  // 先收集共享公式主格：从属格只存主格地址，必须用主格公式做相对平移
  const sharedMasters = new Map<string, { formula: string; row: number; col: number }>();
  ws.eachRow({ includeEmpty: false }, (r, rowNo) => {
    r.eachCell({ includeEmpty: false }, (cell, colNo) => {
      const v: any = cell.value;
      if (v && typeof v === "object" && typeof v.formula === "string" && v.shareType === "shared") {
        sharedMasters.set(cell.address, { formula: v.formula, row: rowNo - 1, col: colNo - 1 });
      }
    });
  });

  const eachCell = (row: number, col: number, cell: ExcelJS.Cell) => {
    const d: any = {};
    const v: any = cell.value;
    let pattern: string | undefined;
    if (v === null || v === undefined) {
      // 可能只有样式
    } else if (typeof v === "object") {
      if ("formula" in (v as any) || "sharedFormula" in (v as any)) {
        let f = (v as any).formula || "";
        if (!f && (v as any).sharedFormula) {
          const master = sharedMasters.get(String((v as any).sharedFormula));
          if (master) f = shiftFormula(master.formula, row - master.row, col - master.col);
          else f = String((v as any).sharedFormula); // 找不到主格时保留地址，至少不崩
        }
        d.f = "=" + String(f).replace(/^=/, "");
        const res = (v as any).result;
        if (typeof res === "number") { d.v = res; d.t = 2; }
        else if (typeof res === "string" && res !== "") { d.v = res; d.t = 1; }
      } else if (v instanceof Date) {
        d.v = excelDateToSerial(v); d.t = 2;
        pattern = cell.style.numFmt || "yyyy-mm-dd";
      } else if (Array.isArray((v as any).richText)) {
        d.v = (v as any).richText.map((rt: any) => rt.text).join("");
      } else if ("hyperlink" in (v as any)) {
        d.v = (v as any).text ?? "";
        if (typeof (v as any).hyperlink === "string" && (v as any).hyperlink) d.link = (v as any).hyperlink;
      } else if ("error" in (v as any)) {
        d.v = (v as any).error ?? "";
      }
    } else if (typeof v === "number") {
      d.v = v; d.t = 2;
    } else if (typeof v === "boolean") {
      d.v = v; d.t = 3;
    } else {
      d.v = String(v); d.t = 1;
    }
    if (cell.style.numFmt && !pattern) pattern = cell.style.numFmt;

    // 批注 / 数据校验：Univer 快照会保留自定义 cell 字段，导出时还原
    const note: any = (cell as any).note;
    if (typeof note === "string" && note) d.note = note;
    else if (note && typeof note === "object") {
      try {
        d.note = (note.texts ?? []).map((t: any) => t.text ?? "").join("") || undefined;
        if (!d.note) delete d.note;
      } catch { /* ignore */ }
    }
    const dv: any = (cell as any).dataValidation;
    if (dv && dv.type) {
      try { d.dv = JSON.parse(JSON.stringify(dv)); } catch { /* ignore */ }
    }

    const st = buildStyle(cell, pattern, styleList, styleKeyIdx, theme);
    if (st !== undefined) d.__style = st;
    if (d.v !== undefined || d.f || d.__style || d.note || d.dv) {
      (cellData[row] ??= {})[col] = d;
    }
  };

  ws.eachRow({ includeEmpty: true }, (row, rowNo) => {
    row.eachCell({ includeEmpty: true }, (cell, colNo) => eachCell(rowNo - 1, colNo - 1, cell));
  });

  // 合并单元格
  const mergeData = ((ws.model as any).merges ?? [])
    .map((m: string) => parseRangeString(m))
    .filter(Boolean) as any[];

  // 列宽 / 行高（Univer 单位是像素）
  const columnData: Record<number, any> = {};
  ws.columns?.forEach((col: any, i: number) => {
    const item: any = {};
    if (col && typeof col.width === "number" && col.width > 0) item.w = Math.round(col.width * 7.5);
    if (col?.hidden) item.hd = 1;
    if (Object.keys(item).length) columnData[i] = item;
  });
  const rowData: Record<number, any> = {};
  ws.eachRow({ includeEmpty: false }, (row, rowNo) => {
    const item: any = {};
    if (typeof row.height === "number" && row.height > 0) item.h = Math.round(row.height * 4 / 3);
    if ((row as any).hidden) item.hd = 1;
    if (Object.keys(item).length) rowData[rowNo - 1] = item;
  });
  // exceljs 的 eachRow 会跳过空白行：单独扫描一遍隐藏状态
  const rowLimit = ws.rowCount;
  for (let r = 0; r < rowLimit; r++) {
    const row = ws.getRow(r + 1);
    if ((row as any).hidden) {
      rowData[r] = { ...(rowData[r] ?? {}), hd: 1 };
    }
  }

  // 冻结（Univer IFreeze: xSplit/ySplit + startRow/startColumn）
  let freeze: any = { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 };
  const view = (ws.views ?? [])[0] as any;
  const showGridlines = view?.showGridLines === false ? 0 : 1;
  if (view && view.state === "frozen") {
    const xs = view.xSplit || 0, ys = view.ySplit || 0;
    freeze = { xSplit: xs, ySplit: ys, startRow: ys, startColumn: xs };
  }

  // 筛选状态：Univer 快照允许携带自定义 sheet 字段，原样保留给导出
  let autoFilter: any = undefined;
  try {
    if ((ws as any).autoFilter) {
      autoFilter = JSON.parse(JSON.stringify((ws as any).autoFilter));
    }
  } catch { /* ignore */ }
  let protection: any = undefined;
  try {
    const p = (ws as any).sheetProtection ?? (ws as any).model?.sheetProtection;
    if (p?.sheet) protection = JSON.parse(JSON.stringify(p));
  } catch { /* ignore */ }
  let conditionalFormattings: any = undefined;
  try {
    const cf = (ws as any).model?.conditionalFormattings;
    if (Array.isArray(cf) && cf.length) conditionalFormattings = JSON.parse(JSON.stringify(cf));
  } catch { /* ignore */ }

  return {
    id: "sheet" + (idx + 1),
    name: ws.name,
    cellData,
    mergeData,
    columnData,
    rowData,
    freeze,
    showGridlines,
    autoFilter,
    protection,
    conditionalFormattings,
    rowCount: ws.rowCount + 20,
    columnCount: ws.columnCount + 5,
  } as unknown as any;
}

function buildStyle(
  cell: ExcelJS.Cell,
  pattern: string | undefined,
  styleList: any[],
  styleKeyIdx: Map<string, number>,
  theme: string[],
): any | undefined {
  const s = cell.style ?? {};
  const font = s.font ?? {};
  const fill = s.fill as any;
  const align = s.alignment ?? {};
  const border = s.border ?? {};

  const bgColor = fill && fill.type === "pattern" && fill.pattern === "solid"
    ? colorToRgb(fill.fgColor, theme)
    : undefined;
  // Univer 紧凑样式字段：bd 的每边 { s: BorderStyleTypes, cl: {rgb} }
  const bd: any = {};
  const SIDE_KEY: Record<string, string> = { top: "t", bottom: "b", left: "l", right: "r" };
  for (const side of ["top", "bottom", "left", "right"] as const) {
    const b = (border as any)[side];
    if (b && b.style && BORDER_MAP[b.style]) {
      bd[SIDE_KEY[side]] = { s: BORDER_MAP[b.style], cl: { rgb: colorToRgb(b.color, theme) || "#000000" } };
    }
  }

  const st: any = {};
  if (font.name) st.ff = font.name;
  if (font.size) st.fs = font.size;
  if (font.bold) st.bl = 1;
  if (font.italic) st.it = 1;
  if (font.underline) st.ul = { s: 1 };
  if (font.strike) st.st = { s: 1 };
  const fc = colorToRgb(font.color, theme);
  if (fc) st.cl = { rgb: fc };
  if (bgColor) st.bg = { rgb: bgColor };

  if (align.horizontal && H_ALIGN[align.horizontal]) st.ht = H_ALIGN[align.horizontal];
  if (align.vertical && V_ALIGN[align.vertical]) st.vt = V_ALIGN[align.vertical];
  if (align.wrapText) st.tb = 3; // WrapStrategy.WRAP

  if (Object.keys(bd).length) st.bd = bd;
  if (pattern) st.n = { pattern };

  if (!Object.keys(st).length) return undefined;

  const key = JSON.stringify(st);
  if (!styleKeyIdx.has(key)) {
    styleKeyIdx.set(key, styleList.length);
    styleList.push(st);
  }
  return st;
}

/** ExcelJS 的 drawing 解析器遇到 chart 锚点会崩：先去掉 chart drawing 关系，图表由 charts.ts 单独解析 */
async function stripChartDrawings(buffer: ArrayBuffer): Promise<{ buffer: ArrayBuffer; hasCharts: boolean }> {
  const zip = await JSZip.loadAsync(buffer);
  let changed = false;

  // ExcelJS 不支持 chartsheet，且其 drawing 会触发同样的 anchors 崩溃。
  // 先把 chartsheet 从临时副本的 workbook/rels/content-types 中摘掉，保证数据表能打开；
  // chartsheet 本身暂不做 UI 展示（见 README 已知边界）。
  const wbPath = "xl/workbook.xml";
  const wbRelsPath = "xl/_rels/workbook.xml.rels";
  let wbXml = await zip.file(wbPath)?.async("string");
  let wbRels = await zip.file(wbRelsPath)?.async("string");
  if (wbXml && wbRels) {
    const csRids = new Set<string>();
    for (const m of wbRels.matchAll(/<Relationship\b[^>]*\/?>/g)) {
      if ((m[0].match(/\bType="([^"]+)"/)?.[1] ?? "").endsWith("/chartsheet")) {
        const id = m[0].match(/\bId="([^"]+)"/)?.[1];
        if (id) csRids.add(id);
      }
    }
    if (csRids.size) {
      for (const rid of csRids) {
        wbXml = wbXml!.replace(new RegExp(`<sheet\\b[^>]*\\br:id="${rid}"[^>]*\\/>`, "g"), "");
        wbRels = wbRels!.replace(new RegExp(`<Relationship\\b[^>]*\\bId="${rid}"[^>]*\\/>`, "g"), "");
      }
      zip.file(wbPath, wbXml);
      zip.file(wbRelsPath, wbRels);
      for (const key of Object.keys(zip.files)) {
        if (/^xl\/chartsheets\//.test(key)) zip.remove(key);
      }
      const ctPath = "[Content_Types].xml";
      let ct = await zip.file(ctPath)?.async("string");
      if (ct) {
        ct = ct.replace(/<Override\b[^>]*PartName="\/xl\/chartsheets\/[^"]*"[^>]*\/>/g, "");
        zip.file(ctPath, ct);
      }
      changed = true;
    }
  }

  const sheetFiles = Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet[^/]+\.xml$/.test(n));
  for (const sheetPath of sheetFiles) {
    const sheetXml = await zip.file(sheetPath)?.async("string");
    if (!sheetXml || !/<drawing\b/.test(sheetXml)) continue;
    const relPath = sheetPath.replace(/^xl\/worksheets\//, "xl/worksheets/_rels/") + ".rels";
    const relsXml = await zip.file(relPath)?.async("string");
    if (!relsXml) continue;
    const drawRel = [...relsXml.matchAll(/<Relationship\b[^>]*\/?>/g)].map((m) => m[0])
      .find((tag) => /\bType="[^"]*\/drawing"/.test(tag));
    if (!drawRel) continue;
    const id = drawRel.match(/\bId="([^"]+)"/)?.[1];
    const target = drawRel.match(/\bTarget="([^"]+)"/)?.[1];
    if (!id || !target) continue;
    const drawingPath = target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : `xl/${target}`;
    const drawingXml = await zip.file(drawingPath)?.async("string");
    if (!drawingXml) continue;
    // 所有 drawing 都交给 charts.ts 自行解析（图表和图片），ExcelJS 只处理单元格
    zip.file(sheetPath, sheetXml.replace(/<drawing\b[^>]*\/?>/g, ""));
    const nextRels = relsXml.replace(new RegExp(`<Relationship\\b[^>]*\\bId="${id}"[^>]*\\/?>`, "g"), "");
    zip.file(relPath, nextRels);
    changed = true;
  }
  if (!changed) return { buffer, hasCharts: false };
  // ExcelJS 仍可能从 content-types 扫到孤立 drawing 并崩：图表文件先移除 chart/drawing 部件，
  // 原始部件由 parseXlsxCharts 从原 buffer 读取，保存时再回填。
  for (const key of Object.keys(zip.files)) {
    if (/^xl\/(drawings|charts|media)\//.test(key)) zip.remove(key);
  }
  const ctPath = "[Content_Types].xml";
  let ct = await zip.file(ctPath)?.async("string");
  if (ct) {
    ct = ct.replace(/<Override\b[^>]*PartName="\/xl\/(?:drawings|charts)\/[^"]*"[^>]*\/>/g, "");
    zip.file(ctPath, ct);
  }
  return { buffer: (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer, hasCharts: true };
}

/* ---------- Univer 快照 -> xlsx ---------- */

export async function snapshotToXlsx(snapshot: any): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const sheets = Array.isArray(snapshot.sheets) ? snapshot.sheets : Object.values(snapshot.sheets ?? {});
  const order: string[] = snapshot.sheetOrder ?? sheets.map((s: any) => s.id);

  const groups: any[] = snapshot.__groups ?? [];
  const anyVisible = sheets.some((s: any) => !s.hidden);
  const byId = new Map<string, any>(sheets.map((s: any) => [s.id, s]));
  const ordered: any[] = [];
  for (const sheetId of order) {
    const sd = byId.get(sheetId);
    if (sd && !ordered.includes(sd)) ordered.push(sd);
  }
  for (const sd of sheets) if (!ordered.includes(sd)) ordered.push(sd);
  for (const sd of ordered) {
    const sheetId = sd.id;
    const ws = wb.addWorksheet(sd.name || "Sheet1");
    // Excel 要求至少一个可见工作表；隐藏态写入 state
    (ws as any).state = sd.hidden === 2 ? "veryHidden" : sd.hidden === 1 && anyVisible ? "hidden" : "visible";
    writeSheet(ws, sd, snapshot.styles ?? {});
    if (sd.autoFilter) {
      try { (ws as any).autoFilter = sd.autoFilter; } catch { /* ignore */ }
    }
    if (Array.isArray(sd.conditionalFormattings) && sd.conditionalFormattings.length) {
      try { (ws as any).conditionalFormattings = sd.conditionalFormattings; } catch { /* ignore */ }
    }
    const sheetGroups = groups.filter((g) => g.sheetId === sheetId || (!g.sheetId && sheetId === order[0]));
    if (sheetGroups.length) {
      const maxRowLevel = Math.max(1, ...sheetGroups.filter((g) => g.kind === "row").map((g) => Number(g.level ?? 1)));
      const maxColLevel = Math.max(1, ...sheetGroups.filter((g) => g.kind === "col").map((g) => Number(g.level ?? 1)));
      try {
        (ws as any).properties = {
          ...(ws as any).properties,
          outlineLevelRow: maxRowLevel,
          outlineLevelCol: maxColLevel,
          outlineProperties: { summaryBelow: true, summaryRight: true },
        };
      } catch { /* ignore */ }
      for (const g of sheetGroups) {
        if (!g.count) continue;
        if (g.kind === "row") {
          for (let r = g.start; r < g.start + g.count; r++) {
            const row = ws.getRow(r + 1);
            row.outlineLevel = Number(g.level ?? 1);
            row.hidden = !!g.collapsed;
            // exceljs 不会序列化“没有任何单元格”的空白行，给一个空样式单元格占位
            const cell = row.getCell(1);
            if (cell.value === null || cell.value === undefined) cell.style = {};
          }
        } else {
          for (let c = g.start; c < g.start + g.count; c++) {
            const col = ws.getColumn(c + 1);
            col.outlineLevel = Number(g.level ?? 1);
            col.hidden = !!g.collapsed;
          }
        }
      }
    }
  }
  if (Array.isArray(snapshot.__images) && snapshot.__images.length) {
    for (const img of snapshot.__images) {
      if (img.__rawChart) continue;
      try {
        const name = sheets.find((s: any) => s.id === img.sheetId)?.name;
        const ws = name ? wb.getWorksheet(name) : undefined;
        if (!ws || !img.base64) continue;
        const id = wb.addImage({ base64: img.base64, extension: img.extension || "png" });
        ws.addImage(id, img.range as any);
      } catch { /* ignore */ }
    }
  }
  if (Array.isArray(snapshot.__definedNames) && snapshot.__definedNames.length) {
    try { (wb as any).definedNames.model = snapshot.__definedNames; } catch { /* ignore */ }
  }
  const out = await wb.xlsx.writeBuffer();
  const linked = await addInternalHyperlinks(snapshot, out as ArrayBuffer);
  const charts = await reattachCharts(snapshot, linked);
  const withCharts = await reattachChartSheets(snapshot, charts);
  return await reattachPivotParts(snapshot, withCharts);
}

function writeSheet(ws: Worksheet, sd: any, styles: any[]) {
  const cellData = sd.cellData ?? {};

  for (const r of Object.keys(cellData)) {
    for (const c of Object.keys(cellData[r])) {
      const cell = cellData[r][c];
      if (!cell) continue;
      const row = Number(r) + 1;
      const col = Number(c) + 1;
      const ec = ws.getCell(row, col);

      if (typeof cell.f === "string" && cell.f) {
        ec.value = { formula: cell.f.replace(/^=/, ""), result: cell.v } as any;
      } else if (typeof cell.v === "number") {
        // 日期格式还原为 Date，保证 Excel 里显示正常
        const st = getStyle(cell.s, styles);
        const p = st?.n?.pattern ?? st?.numberFormat?.pattern ?? "";
        if (/y+|m+|d+/i.test(p) && /h+|s+/i.test(p) === false && p.includes("y")) {
          ec.value = serialToDate(cell.v);
        } else {
          ec.value = cell.v;
        }
      } else if (typeof cell.v === "boolean") {
        ec.value = cell.v;
      } else if (cell.v !== undefined && cell.v !== null) {
        ec.value = String(cell.v);
      }
      // 外部超链接：ExcelJS 写 text+hyperlink 关系，Excel/WPS 可点击
      if (!cell.f && typeof cell.link === "string" && cell.link) {
        ec.value = { text: String(cell.v ?? ""), hyperlink: cell.link } as any;
      }
      if (typeof cell.note === "string" && cell.note) ec.note = cell.note;
      if (cell.dv && cell.dv.type) {
        try { (ec as any).dataValidation = cell.dv; } catch { /* ignore */ }
      }

      const st = getStyle(cell.s, styles);
      if (st) applyExcelStyle(ec, st);
    }
  }

  // 合并
  for (const m of sd.mergeData ?? []) {
    try {
      ws.mergeCells(
        m.startRow + 1, m.startColumn + 1,
        m.endRow + 1, m.endColumn + 1,
      );
    } catch { /* 忽略非法合并 */ }
  }

  // 列宽 / 行高
  for (const c of Object.keys(sd.columnData ?? {})) {
    const cd = sd.columnData[c] ?? {};
    if (cd.w) ws.getColumn(Number(c) + 1).width = Math.round(cd.w / 7.5 * 10) / 10;
    if (cd.hd) ws.getColumn(Number(c) + 1).hidden = true;
  }
  for (const r of Object.keys(sd.rowData ?? {})) {
    const rd = sd.rowData[r] ?? {};
    if (rd.h) ws.getRow(Number(r) + 1).height = Math.round(rd.h * 3 / 4 * 10) / 10;
    if (rd.hd) ws.getRow(Number(r) + 1).hidden = true;
  }

  // 工作表保护（含密码哈希时原样保留）
  if (sd.protection?.sheet) {
    try { (ws as any).sheetProtection = sd.protection; } catch { /* ignore */ }
  }

  // 冻结（兼容旧快照的 x/y 与 Univer 的 xSplit/ySplit）
  const fz = sd.freeze ?? {};
  const xs = fz.xSplit ?? fz.x ?? 0;
  const ys = fz.ySplit ?? fz.y ?? 0;
  const hideGrid = sd.showGridlines === 0 || sd.showGridLines === false;
  if (xs > 0 || ys > 0 || hideGrid) {
    ws.views = [{
      state: xs > 0 || ys > 0 ? "frozen" : "normal",
      xSplit: xs, ySplit: ys,
      ...(hideGrid ? { showGridLines: false } : {}),
    } as any];
  }
}

function getStyle(s: any, styles: any): any | null {
  if (s === undefined || s === null) return null;
  if (typeof s === "string") {
    if (styles && !Array.isArray(styles)) return styles[s] ?? null;
    const m = s.match(/^default(\d+)$/);
    if (m) return (styles as any[])[Number(m[1])] ?? null;
    return null;
  }
  if (typeof s === "number") return (styles as any[])[s] ?? null;
  return s; // 内联样式对象
}

function applyExcelStyle(ec: ExcelJS.Cell, st: any) {
  // 兼容 Univer 紧凑字段（ff/fs/bl/it/ul/st/cl/bg/ht/vt/tb/bd/n）与旧的展开字段
  const font: any = {};
  if (st.bl) font.bold = true;
  if (st.it) font.italic = true;
  if (st.ul?.s) font.underline = true;
  if (st.st?.s) font.strike = true;
  if (st.fs) font.size = st.fs;
  if (st.ff) font.name = st.ff;
  const fontColor = st.cl?.rgb ?? st.font?.color?.rgb;
  if (fontColor) font.color = { argb: rgbToArgb(fontColor) };
  if (Object.keys(font).length) ec.font = font;

  const bg = st.bg?.rgb ?? st.background?.rgb;
  if (bg) {
    ec.fill = { type: "pattern", pattern: "solid", fgColor: { argb: rgbToArgb(bg) } } as any;
  }

  const align: any = {};
  const ht = st.ht ?? H_ALIGN[st.horizontalAlignment];
  if (ht) align.horizontal = H_ALIGN_REV_NUM[ht] ?? "left";
  const vt = st.vt ?? V_ALIGN[st.verticalAlignment];
  if (vt) align.vertical = V_ALIGN_REV_NUM[vt] ?? "bottom";
  if (st.tb === 3 || st.wrapStrategy === "wrap") align.wrapText = true;
  if (Object.keys(align).length) ec.alignment = align;

  const b = st.bd ?? st.borders ?? {};
  const SIDE_KEY: Record<string, string> = { top: "t", bottom: "b", left: "l", right: "r" };
  const border: any = {};
  for (const side of ["top", "bottom", "left", "right"]) {
    const bs = b[side] ?? b[SIDE_KEY[side]];
    if (bs && (bs.s ?? bs.style)) {
      const styleNum = typeof bs.s === "number" ? bs.s : null;
      const styleName = styleNum != null
        ? (BORDER_MAP_REV[styleNum] ?? "thin")
        : (String(bs.style).length > 2 ? "thin" : (BORDER_MAP_REV[Number(bs.style)] ?? "thin"));
      border[side] = {
        style: styleName,
        color: { argb: rgbToArgb(bs.cl?.rgb ?? bs.color?.rgb) || "FF000000" },
      };
    }
  }
  if (Object.keys(border).length) ec.border = border;

  const numfmt = st.n?.pattern ?? st.numberFormat?.pattern;
  if (numfmt) ec.numFmt = numfmt;
}

const H_ALIGN_REV_NUM: Record<number, string> = { 1: "left", 2: "center", 3: "right", 4: "justify" };
const V_ALIGN_REV_NUM: Record<number, string> = { 1: "top", 2: "middle", 3: "bottom" };
