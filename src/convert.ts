// xlsx ⇄ Univer 快照 双向转换（exceljs）
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { shiftFormula } from "./formula";
import { parseAutoFilterXml } from "./features/sheetFilter";
import { parseXlsxCharts, parseChartSheets, reattachChartSheets, reattachCharts } from "./charts";
import { t, tf } from "./i18n";
import { patchWorksheetSource, parseCacheDefinition, parsePivotCaches, parsePivotTableDefinition, parseRels, relsPathFor, resolveTarget, setRootAttr } from "./pivot/parse";
import { planPivotPreservation, setPivotSaveReport } from "./pivot/preserve";
import { checkPivotPackage } from "./pivot/packageCheck";
import {
  addContentTypes, addPivotCachesToWorkbook, addPivotTablePartsElement, addSheetPivotRel, addWorkbookCacheRel,
  CT_PIVOT_CACHE_DEF, CT_PIVOT_CACHE_RECORDS, CT_PIVOT_TABLE, RT_PIVOT_CACHE_DEF, RT_PIVOT_CACHE_RECORDS, relsXml as buildRelsXml, sheetPathsFrom,
} from "./pivot/wiring";
import { PIVOT_INDENT_PX } from "./pivot/render";
import { attachCreatedPivots, setPivotSaveOutput } from "./pivot/pivotStore";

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
/** OOXML 的 tint/shade：调整 HSL 亮度（L' = L×(1−tint)+tint；tint 为负时 L' = L×(1+tint)），
 * 不是逐通道线性插值——后者在 0.4–0.6 区间和 Excel 的显示差别明显。
 * 例：ED7D31 + tint 0.4 → #F4B183（Excel 的“橙色，着色 2，淡色 40%”）。 */
export function applyTint(hex: string, tint: number): string {
  const t = Math.max(-1, Math.min(1, Number(tint) || 0));
  const c = hex.replace(/^#/, "").slice(0, 6);
  if (!/^[0-9A-Fa-f]{6}$/.test(c)) return `#${c.toUpperCase()}`;
  const n = parseInt(c, 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l0 = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l0 > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  const l = t < 0 ? l0 * (1 + t) : l0 * (1 - t) + t;
  const hue2rgb = (p: number, q: number, tt: number) => {
    let x = tt;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const rgb = s === 0 ? [l, l, l] : [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)];
  const to = (x: number) => Math.max(0, Math.min(255, Math.round(x * 255))).toString(16).padStart(2, "0");
  return `#${to(rgb[0])}${to(rgb[1])}${to(rgb[2])}`.toUpperCase();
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

/** Univer/CSS 颜色（#RRGGBB）→ Excel ARGB。不是合法的 6/8 位十六进制色值时返回 undefined，
 *  由调用方丢掉该颜色（写 rgb="FFred" 这类值会让 styles.xml 架构校验失败，Excel 也打不开）。 */
let invalidColorWarned = false;
function rgbToArgb(rgb?: string): string | undefined {
  if (!rgb) return undefined;
  const c = String(rgb).trim().replace(/^#/, "");
  if (!/^(?:[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/.test(c)) {
    if (!invalidColorWarned) {
      invalidColorWarned = true;
      console.warn(tf("convert.invalidColor", { rgb }));
    }
    return undefined;
  }
  return c.length === 8 ? c.toUpperCase() : "FF" + c.toUpperCase();
}

function excelDateToSerial(d: Date): number {
  // 与 exceljs 4.4.0 的 dateToExcel 一致：按纪元毫秒数换算，与时区无关。
  // 不能用 getFullYear()/getHours() 等本地时间取值再拼回去：exceljs 给的 Date 按 UTC 构造，
  // 两个方向不对称，在东八区会把每个日期整体后移 8 小时。
  // 保留小数天：带时间的日期不能 round 到整天，否则时间全丢。
  return 25569 + d.getTime() / 86400000;
}

function serialToDate(serial: number): Date {
  // 与 exceljs 的 excelToDate 一致（取整到毫秒）；与 excelDateToSerial 互逆
  return new Date(Math.round((serial - 25569) * 86400000));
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

/** Excel 工作表名限制（失败时给出明确的原因，而不是 exceljs 的英文报错或静默截断）：
 *  不能为空、不能含 \ / ? * [ ] :、最长 31 个字符、不能是保留名 History、首尾不能是单引号。 */
function assertWorksheetName(name: string) {
  if (/[\\/:*?[\]]/.test(name)) {
    throw new Error(tf("convert.sheetNameInvalidChars", { name }));
  }
  // 孤立代理项（半个 emoji）在任何编码里都是非法字符，写进 xlsx 后 Excel 会显示 U+FFFD
  for (let i = 0; i < name.length; i++) {
    const c = name.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = name.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw new Error(tf("convert.sheetNameInvalidChars", { name }));
      }
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      throw new Error(tf("convert.sheetNameInvalidChars", { name }));
    }
  }
  // Excel 的 31 字符上限按 UTF-16 单元计（emoji 占 2 个）：码点没超但单元超了，exceljs 会把名字截断成乱码；
  // 而绕开它的 setter 直写 _name 会让 exceljs 自己重新打开时查重崩溃，所以两种超限一律拒绝、让用户改名。
  const len = [...name].length;
  if (len > 31 || name.length > 31) {
    throw new Error(tf("convert.sheetNameTooLong", { name, len }));
  }
  // exceljs 拒绝名为 History 的表和首尾带单引号的表名，提前拦下并给中文提示
  if (name === "History") {
    throw new Error(tf("files.sheetNameReserved", { name }));
  }
  if (/(^')|('$)/.test(name)) {
    throw new Error(tf("files.sheetNameQuote", { name }));
  }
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
/**
 * 把筛选条件写进 xlsx（2026-12-03）。exceljs 的工作表级 autoFilter 只会写一个空的 <autoFilter ref="A1:C6"/>，
 * 不支持 filterColumn —— 所以 sheet.autoFilter 里的条件要在保存后直接改 XML：
 *   <autoFilter ref="A1:C6"><filterColumn colId="0"><filters><filter val="上海"/></filters></filterColumn>…</autoFilter>
 * 并把被筛掉的行标 hidden="1"，Excel / WPS 打开就是筛选后的样子（否则条件在、行却全显示）。
 * sd.autoFilter 的形状由 features/sheetFilter.ts 的 serializeFilter 产生；从 xlsx 读进来的也是这个形状。
 */
async function addFilterColumns(snapshot: any, buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const sheets: any[] = Array.isArray(snapshot.sheets) ? snapshot.sheets : Object.values(snapshot.sheets ?? {});
  const wanted = sheets.filter((sd: any) => sd?.autoFilter && Array.isArray(sd.autoFilter.filterColumn) && sd.autoFilter.filterColumn.length);
  if (!wanted.length) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wbXml || !relsXml) return buffer;
  const sheetPath = parseSheetPaths(wbXml, relsXml);
  for (const sd of wanted) {
    const path = sheetPath.get(sd.name);
    if (!path) continue;
    let xml = await zip.file(path)?.async("string");
    if (!xml) continue;
    const af = sd.autoFilter;
    const cols: string[] = [];
    for (const fc of af.filterColumn) {
      if (!fc || fc.colId == null) continue;
      const vals = Array.isArray(fc.filters?.filter) ? fc.filters.filter.map(String) : [];
      const inner: string[] = [];
      if (vals.length) inner.push(`<filters>${vals.map((v: string) => `<filter val="${xmlEscape(v)}"/>`).join("")}</filters>`);
      if (fc.filters?.blank && !vals.length) inner.push(`<filters blank="1"/>`);
      const cfList = Array.isArray(fc.customFilters?.customFilters) ? fc.customFilters.customFilters.slice(0, 2) : [];
      if (cfList.length) {
        const parts = cfList.map((c: any) => `<customFilter${c.operator ? ` operator="${xmlEscape(String(c.operator))}"` : ""} val="${xmlEscape(String(c.val))}"/>`).join("");
        inner.push(`<customFilters${fc.customFilters.and ? ` and="1"` : ""}>${parts}</customFilters>`);
      }
      if (!inner.length) continue;
      cols.push(`<filterColumn colId="${Number(fc.colId)}">${inner.join("")}</filterColumn>`);
    }
    if (!cols.length) continue;
    // 替换 exceljs 写出的空 autoFilter（自闭合或成对都处理）；没有就插在 sheetData 之后
    const full = `<autoFilter ref="${xmlEscape(String(af.ref))}">${cols.join("")}</autoFilter>`;
    if (/<autoFilter\b[^>]*\/>/.test(xml)) xml = xml.replace(/<autoFilter\b[^>]*\/>/, full);
    else if (/<autoFilter\b[^>]*>[\s\S]*?<\/autoFilter>/.test(xml)) xml = xml.replace(/<autoFilter\b[^>]*>[\s\S]*?<\/autoFilter>/, full);
    else xml = xml.replace(/<\/sheetData>/, (m) => `${m}${full}`);
    // 被筛掉的行标 hidden="1"（行号 0 起 → XML 的 r 是 1 起）
    const hidden = new Set<number>(Array.isArray(af.hiddenRows) ? af.hiddenRows.map((n: any) => Number(n) + 1) : []);
    if (hidden.size) {
      xml = xml.replace(/<row\b([^>]*)>/g, (m, attrs: string) => {
        const r = Number((attrs.match(/\br="(\d+)"/) || [])[1]);
        if (!hidden.has(r)) return m;
        if (/\bhidden="/.test(attrs)) return m.replace(/\bhidden="[^"]*"/, 'hidden="1"');
        return `<row${attrs} hidden="1">`;
      });
    }
    zip.file(path, xml);
  }
  return (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
}

async function addInternalHyperlinks(snapshot: any, buffer: ArrayBuffer): Promise<ArrayBuffer> {
  // 新格式：__tocs / __searchLinksAll 按工作表 id 存全部目录表/查找结果表；
  // 旧格式 __toc / __searchLinks 只存最新一张，作为兼容回退（两者都在时以新格式为准，避免重复写）。
  const tocList: any[] = snapshot.__tocs && typeof snapshot.__tocs === "object" && Object.keys(snapshot.__tocs).length
    ? Object.values(snapshot.__tocs)
    : (snapshot.__toc ? [snapshot.__toc] : []);
  const searchList: any[] = snapshot.__searchLinksAll && typeof snapshot.__searchLinksAll === "object" && Object.keys(snapshot.__searchLinksAll).length
    ? Object.values(snapshot.__searchLinksAll)
    : (snapshot.__searchLinks ? [snapshot.__searchLinks] : []);
  if (!tocList.length && !searchList.length) return buffer;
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
  for (const toc of tocList) {
    if (!toc?.sheetId) continue;
    const tocName = nameById.get(toc.sheetId);
    for (const [rowKey, targetId] of Object.entries(toc.rows ?? {})) {
      const targetName = nameById.get(String(targetId));
      if (!targetName || !tocName) continue;
      const ref = `C${Number(rowKey) + 1}`;
      push(tocName, `<hyperlink ref="${ref}" location="${xmlEscape(`${quoteSheetName(targetName)}!A1`)}"/>`);
    }
  }
  for (const search of searchList) {
    if (!search?.sheetId) continue;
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

/** 旧式工作表保护密码 exceljs 不写（它只支持 hashValue 系列）：保存后把 password 属性补回
 *  <sheetProtection> 标签，其余属性保持 exceljs 写出的原样，避免破坏保护设置。 */
async function restoreSheetProtection(snapshot: any, buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const sheets: any[] = Array.isArray(snapshot.sheets) ? snapshot.sheets : Object.values(snapshot.sheets ?? {});
  const wanted = sheets.filter((sd: any) => sd?.protection?.sheet && typeof sd.protection.__password === "string" && sd.protection.__password);
  if (!wanted.length) return buffer;
  const zip = await JSZip.loadAsync(buffer);
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wbXml || !relsXml) return buffer;
  const sheetPath = parseSheetPaths(wbXml, relsXml);
  for (const sd of wanted) {
    const path = sheetPath.get(sd.name);
    if (!path) continue;
    let xml = await zip.file(path)?.async("string");
    if (!xml) continue;
    if (/<sheetProtection\b[^>]*\bpassword="/.test(xml)) continue;
    const attr = `password="${xmlEscape(String(sd.protection.__password))}"`;
    if (/<sheetProtection\b/.test(xml)) xml = xml.replace(/<sheetProtection\b/, `<sheetProtection ${attr}`);
    else xml = xml.replace("</sheetData>", (m) => `${m}<sheetProtection ${attr} sheet="1"/>`);
    zip.file(path, xml);
  }
  return (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
}

export type PivotExtraKind = "pivotChart" | "slicer" | "timeline";
export interface PivotInfo { count: number; sheets: string[]; extras?: PivotExtraKind[]; }

/** 检测 xlsx 内的 pivotTable/pivotCache，以及透视图 / 切片器 / 日程表附件（规划 §4.2.5，只检测不修复）。 */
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
    const extras: PivotExtraKind[] = [];
    const partNames = Object.keys(zip.files).filter((p) => !zip.files[p].dir);
    if (partNames.some((p) => /^xl\/(slicers|slicerCaches)\//i.test(p))) extras.push("slicer");
    if (partNames.some((p) => /^xl\/timelines\//i.test(p))) extras.push("timeline");
    for (const p of partNames) {
      if (!/^xl\/charts\/[^/]+\.xml$/i.test(p)) continue;
      const xml = await zip.file(p)?.async("string");
      if (xml && /<pivotSource\b/i.test(xml)) { extras.push("pivotChart"); break; }
    }
    return { count: files.length, sheets: [...sheets], ...(extras.length ? { extras } : {}) };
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
  /** 以下为 PA-1 扩展（规划 §4.2.3）；完整定义见 src/pivot/preserve.ts */
  cacheRels?: { id?: string; type: string; target: string }[];
  sheetIds?: Record<string, string>;
  caches?: import("./pivot/preserve").PivotCacheMeta[];
  tables?: import("./pivot/preserve").PivotTableMeta[];
}

/** 提取 pivot OOXML 原始部件 + 元数据（PA-1）。未编辑时逐字节回填；编辑后按保真计划回注。 */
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
    // PA-1：workbook rels 里全部 pivotCacheDefinition 关系（旧版只取第一个，双缓存文件会接错）
    const cacheRels: NonNullable<PivotRaw["cacheRels"]> = [];
    let cacheRel: PivotRaw["cacheRel"];
    for (const m of relsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
      const tag = m[0];
      if (!/Type="[^"]*\/pivotCacheDefinition"/i.test(tag)) continue;
      const rel = {
        type: tag.match(/\bType="([^"]+)"/)?.[1] ?? "",
        target: tag.match(/\bTarget="([^"]+)"/)?.[1] ?? "",
      };
      const id = tag.match(/\bId="([^"]+)"/)?.[1];
      cacheRels.push(id ? { id, ...rel } : rel);
      if (!cacheRel) cacheRel = rel;
    }
    // PA-1 元数据：表名 → 表 id（worksheetToData 按同一顺序赋 id sheet{idx+1}）、缓存/透视表定义解析
    const sheetIds: Record<string, string> = {};
    let idx = 0;
    for (const name of sheetPath.keys()) sheetIds[name] = `sheet${++idx}`;
    const decode = (p: string): string => {
      const b64 = parts[p];
      if (!b64) return "";
      if (typeof Buffer !== "undefined") return Buffer.from(b64, "base64").toString("utf8");
      return decodeURIComponent(escape(atob(b64)));
    };
    const cacheEntries = parsePivotCaches(wbXml);
    const caches: NonNullable<PivotRaw["caches"]> = [];
    for (let i = 0; i < cacheRels.length; i++) {
      const rel = cacheRels[i];
      const t = rel.target.replace(/^\//, "");
      const path = t.startsWith("xl/") ? t : `xl/${t}`;
      const key = Object.keys(parts).find((k) => k.toLowerCase() === path.toLowerCase());
      if (!key) continue;
      const cacheId = (cacheRels[i].id ? cacheEntries.find((e) => e.rid === cacheRels[i].id)?.cacheId : undefined)
        ?? cacheEntries[i]?.cacheId ?? String(i + 1);
      caches.push({ cacheId, path: key, def: parseCacheDefinition(decode(key)) });
    }
    const tables: NonNullable<PivotRaw["tables"]> = [];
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
    for (const rel of relations) {
      const path = resolveTarget(`xl/worksheets/sheet.xml`, rel.target); // target 相对宿主 sheet 所在目录解析
      const key = Object.keys(parts).find((k) => k.toLowerCase() === path.toLowerCase());
      const def = key ? parsePivotTableDefinition(decode(key)) : {};
      tables.push({
        name: def.name ?? "",
        path: key ?? path,
        cacheId: def.cacheId ?? "",
        locationRef: def.locationRef,
        hostSheet: rel.sheet,
        hostSheetId: sheetIds[rel.sheet],
      });
    }
    const ct = await zip.file("[Content_Types].xml")?.async("string") ?? "";
    const contentTypes = [...ct.matchAll(/<Override\b[^>]*PartName="\/xl\/(?:pivotTables|pivotCache)\/[^"]*"[^>]*\/>/g)].map((m) => m[0]);
    return { parts, relations, contentTypes, workbookPivotCaches: workbookPivotCaches || undefined, cacheRel, cacheRels, sheetIds, caches, tables };
  } catch {
    return null;
  }
}

/**
 * 保存链路的透视回注（PA-2 重写，规划 §4.2.1 / §4.2.3 / §4.2.6）：
 * 1. 算保真计划（planPivotPreservation）：宿主/源表按 id 跟随改名、指纹重定位、剔配电级联；
 * 2. 只搬回保留的部件（未编辑逐字节原样；编辑过给缓存打 refreshOnLoad=1 / worksheetSource 补丁）；
 * 3. 六处接线全部按保留集合重建（级联清理天然完成）；
 * 4. 生成前整包自检（V 的 checkPivotPackage），不过则整包剔除兜底并写保存报告 —— 宁可降级成静态值，
 *    也不产出会让 Excel 弹「修复」的文件。
 */
async function reattachPivotParts(snapshot: any, buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const raw: PivotRaw | undefined = snapshot.__pivotRaw;
  if (!raw?.parts || !Object.keys(raw.parts).length) { setPivotSaveReport(null); return buffer; }
  const edited = !!snapshot.__pivotEdited;
  const plan = planPivotPreservation(snapshot, raw, { edited });
  setPivotSaveReport(null);
  // 全部剔除（或本就没有可保留的）：不加任何部件，输出回到纯 exceljs 的静态值
  if (!plan.keepTables.length && !plan.keepCaches.length) {
    if (plan.dropTables.length) setPivotSaveReport({ droppedAll: true });
    return buffer;
  }

  // 收集要搬回的部件：透视表部件 + 它的 rels；缓存定义（按计划补丁）+ 它的 rels + records
  const writeParts: { path: string; bytes: Uint8Array; contentType?: string }[] = [];
  const have = new Set<string>();
  const putRaw = (path: string, contentType?: string) => {
    const key = path.toLowerCase();
    if (have.has(key)) return;
    const found = Object.keys(raw.parts).find((k) => k.toLowerCase() === key);
    if (!found) return;
    have.add(key);
    writeParts.push({ path: found, bytes: base64ToBytes(raw.parts[found]), contentType });
  };
  const base64ToString = (b64: string): string => new TextDecoder().decode(base64ToBytes(b64));
  const stringToBytes = (s: string): Uint8Array => new TextEncoder().encode(s);
  for (const t of plan.keepTables) {
    putRaw(t.partPath, CT_PIVOT_TABLE);
    const tRelsPath = relsPathFor(t.partPath);
    const hasTRels = Object.keys(raw.parts).some((k) => k.toLowerCase() === tRelsPath.toLowerCase());
    if (hasTRels) putRaw(tRelsPath);
    else {
      // 极简手写夹具可能没带透视表 rels：按计划里的 cacheId 补一条 pivotCacheDefinition 关系（不变量 2）
      const cache = plan.keepCaches.find((c) => c.meta.cacheId === t.meta.cacheId);
      if (cache) {
        const from = t.partPath.replace(/\/[^/]+$/, "").split("/");
        const to = cache.partPath.split("/");
        let common = 0;
        while (common < from.length && common < to.length - 1 && from[common] === to[common]) common++;
        const relTarget = [...from.slice(common).map(() => ".."), ...to.slice(common)].join("/");
        writeParts.push({ path: tRelsPath, bytes: stringToBytes(buildRelsXml([{ id: "rId1", type: RT_PIVOT_CACHE_DEF, target: relTarget }])) });
      }
    }
  }
  for (const c of plan.keepCaches) {
    const b64 = raw.parts[c.partPath];
    const cRelsPath = relsPathFor(c.partPath);
    putRaw(cRelsPath);
    // records（saveData=1 的缓存）：跟随缓存的 rels 找到部件路径
    const relsText = raw.parts[cRelsPath] ? base64ToString(raw.parts[cRelsPath]) : "";
    const recRel = parseRels(relsText).find((r) => r.type === RT_PIVOT_CACHE_RECORDS);
    if (recRel) putRaw(resolveTarget(c.partPath, recRel.target), CT_PIVOT_CACHE_RECORDS);
    if (b64) {
      let xml = base64ToString(b64);
      // 极简夹具可能连 saveData 属性都没写也没有 records：schema 默认 saveData=1 会触发校验器不变量 4，
      // 明确写成 0（无缓存记录），让输出能通过整包自检
      if (!/\bsaveData="/.test(xml.match(/<pivotCacheDefinition\b[^>]*>/)?.[0] ?? "") && !recRel) {
        xml = setRootAttr(xml, "pivotCacheDefinition", "saveData", "0");
      }
      // 编辑过：refreshOnLoad 强制 "1"（没有 worksheetSource 的外部数据源不打，§4.2.2）
      if (c.patchRefresh) xml = setRootAttr(xml, "pivotCacheDefinition", "refreshOnLoad", "1");
      // worksheetSource 改名 / 重定位：按计划改写 sheet / ref
      if (c.sourceSheet !== undefined || c.sourceRef !== undefined) {
        xml = patchWorksheetSource(xml, { sheet: c.sourceSheet, ref: c.sourceRef });
      }
      have.add(c.partPath.toLowerCase());
      writeParts.push({ path: c.partPath, bytes: stringToBytes(xml), contentType: CT_PIVOT_CACHE_DEF });
    }
  }

  const zip = await JSZip.loadAsync(buffer);
  for (const p of writeParts) {
    if (!zip.file(p.path)) zip.file(p.path, p.bytes);
  }
  // 接线一：[Content_Types].xml Override
  await addContentTypes(zip, writeParts.filter((p) => p.contentType).map((p) => ({ partPath: p.path, contentType: p.contentType! })));
  const wbXml = await zip.file("xl/workbook.xml")?.async("string");
  const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
  if (!wbXml || !relsXml) return (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
  // 接线二/三：宿主表 rels + worksheet 的 <pivotTableParts>（按计划的宿主表名 → 改名自动跟随）
  const sheetPath = sheetPathsFrom(wbXml, relsXml);
  const partsByHost = new Map<string, string[]>();
  for (const t of plan.keepTables) {
    const arr = partsByHost.get(t.hostSheetName) ?? [];
    arr.push(t.partPath);
    partsByHost.set(t.hostSheetName, arr);
  }
  for (const [hostName, tablePaths] of partsByHost) {
    const hostPath = sheetPath.get(hostName);
    if (!hostPath) continue;
    const newRids: string[] = [];
    for (const tp of tablePaths) {
      const rid = await addSheetPivotRel(zip, hostPath, tp);
      if (rid) newRids.push(rid);
    }
    if (!newRids.length) continue;
    const sx = await zip.file(hostPath)?.async("string");
    if (!sx) continue;
    zip.file(hostPath, addPivotTablePartsElement(sx, newRids));
  }
  // 接线四/五：workbook rels 的缓存关系 + <pivotCaches> 块（每个保留缓存一条，rId 全部新分配）
  const cacheEntries: { cacheId: string; rid: string }[] = [];
  for (const c of plan.keepCaches) {
    const rid = await addWorkbookCacheRel(zip, c.partPath);
    if (rid) cacheEntries.push({ cacheId: c.meta.cacheId, rid });
  }
  if (cacheEntries.length) {
    const wbXml2 = (await zip.file("xl/workbook.xml")?.async("string")) ?? wbXml;
    zip.file("xl/workbook.xml", addPivotCachesToWorkbook(wbXml2, cacheEntries));
  }

  // 接线六即 <pivotTableParts>（上面已写）；生成前整包自检，不过则整包剔除兜底（§4.2.6）
  const errors = await checkPivotPackage(zip);
  if (errors.length) {
    setPivotSaveReport({ selfCheckFailed: errors });
    return buffer; // 回到不含透视的输出（静态值），不产出会弹「修复」的文件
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

/** 目录表 / 查找结果表的表名识别（兼容中文界面生成的「目录」「查找」和英文界面生成的 "Contents" "Search"） */
function isTocSheetName(name: string): boolean {
  return /^(目录|Contents?|Table of Contents)(_?\d+)?$/i.test(name);
}
function isSearchSheetName(name: string): boolean {
  return /^(查找|Search|Search Results)(_?\d+)?$/i.test(name);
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

/** exceljs 只解析 <sheetProtection> 的 hash 系列属性，旧式 password 会丢：
 *  这里直接从 sheet XML 把 password/hashValue/saltValue/spinCount/algorithmName 读出来，
 *  以 __ 前缀存进快照 protection，保存后由 restoreSheetProtection 补写回 XML。 */
async function readSheetProtectionXml(buffer: ArrayBuffer): Promise<Map<string, Record<string, string>> | null> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    const wbXml = await zip.file("xl/workbook.xml")?.async("string");
    const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
    if (!wbXml || !relsXml) return null;
    const sheetPath = parseSheetPaths(wbXml, relsXml);
    const out = new Map<string, Record<string, string>>();
    for (const [name, path] of sheetPath) {
      const xml = await zip.file(path)?.async("string");
      if (!xml) continue;
      const tag = xml.match(/<sheetProtection\b[^>]*\/?>/i)?.[0];
      if (!tag) continue;
      const attrs: Record<string, string> = {};
      for (const key of ["password", "hashValue", "saltValue", "spinCount", "algorithmName"]) {
        const v = tag.match(new RegExp(`\\b${key}="([^"]*)"`))?.[1];
        if (v !== undefined && v !== "") attrs[`__${key}`] = xmlUnescape(v);
      }
      if (Object.keys(attrs).length) out.set(name, attrs);
    }
    return out;
  } catch { return null; }
}

type Rect = { r0: number; r1: number; c0: number; c1: number }; // 0 基、闭区间
const rectKey = (g: Rect) => (g.r0 === g.r1 && g.c0 === g.c1
  ? `${indexToLetter(g.c0)}${g.r0 + 1}`
  : `${indexToLetter(g.c0)}${g.r0 + 1}:${indexToLetter(g.c1)}${g.r1 + 1}`);

/** 解析 sqref（"B2:B4 D5"，1 基）里的每一段，回调成 0 基矩形 */
function parseSqref(sqref: string, fn: (g: Rect) => void) {
  for (const part of sqref.split(/\s+/)) {
    const m = part.match(/^\$?([A-Za-z]+)\$?(\d+)(?::\$?([A-Za-z]+)\$?(\d+))?$/);
    if (!m) continue;
    const c1 = m[3] ? colLetterToIndex(m[3]) : colLetterToIndex(m[1]);
    const r1 = m[4] ? Number(m[4]) : Number(m[2]);
    const c0 = colLetterToIndex(m[1]), r0 = Number(m[2]);
    fn({ r0: Math.min(r0, r1) - 1, r1: Math.max(r0, r1) - 1, c0: Math.min(c0, c1), c1: Math.max(c0, c1) });
  }
}

/** 把一组 A1 地址合并成尽量少的矩形范围（还原 Excel 的 sqref 写法；整列校验不必逐格记录） */
function compactAddresses(addresses: string[]): string {
  const EXCEL_COLS = 16384; // 地址编码成 (row - 1) * 16384 + col（均为 0 基），排序后即行优先
  const keys: number[] = [];
  for (const a of addresses) {
    const m = /^([A-Za-z]+)(\d+)$/.exec(a);
    if (m) keys.push((Number(m[2]) - 1) * EXCEL_COLS + colLetterToIndex(m[1]));
  }
  keys.sort((x, y) => x - y);
  const rects: Rect[] = [];
  // open：每个列区间当前打开（最后一行紧邻）的矩形，用于把上下相邻的同列段并成一块
  const open = new Map<string, Rect>();
  for (let i = 0; i < keys.length;) {
    const r = Math.floor(keys[i] / EXCEL_COLS);
    while (i < keys.length && Math.floor(keys[i] / EXCEL_COLS) === r) {
      const c0 = keys[i] % EXCEL_COLS;
      let c1 = c0;
      while (i + 1 < keys.length && keys[i + 1] === keys[i] + 1 && Math.floor(keys[i + 1] / EXCEL_COLS) === r) {
        i++;
        c1 = keys[i] % EXCEL_COLS;
      }
      i++;
      const k = `${c0}:${c1}`;
      const prev = open.get(k);
      if (prev && prev.r1 === r - 1) prev.r1 = r;
      else { const g = { r0: r, r1: r, c0, c1 }; rects.push(g); open.set(k, g); }
    }
  }
  return rects.map(rectKey).join(" ");
}

/** 从矩形里挖掉一格，返回剩余部分（最多 4 块） */
function cutRect(g: Rect, r: number, c: number): Rect[] {
  const out: Rect[] = [];
  if (r > g.r0) out.push({ r0: g.r0, r1: r - 1, c0: g.c0, c1: g.c1 });
  if (r < g.r1) out.push({ r0: r + 1, r1: g.r1, c0: g.c0, c1: g.c1 });
  if (c > g.c0) out.push({ r0: r, r1: r, c0: g.c0, c1: c - 1 });
  if (c < g.c1) out.push({ r0: r, r1: r, c0: c + 1, c1: g.c1 });
  return out;
}

/** 两条数据校验规则的内容是否相同（与键的顺序无关） */
function sameDataValidation(a: any, b: any): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => k in b && JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

/** 工作表级的数据校验（规则 + 范围）。
 *  exceljs 只为 XML 里有 <c> 的地址建立单元格对象，纯空白格（比如下拉列表留待填写的格子）eachCell 遍历不到，
 *  只按单元格取 dv 会把它们丢掉。这里把整张表的校验按规则合并成范围存进 sheet 级字段，导出时回写。 */
function collectDataValidations(ws: Worksheet): any[] | undefined {
  const model = (ws as any).dataValidations?.model as Record<string, any> | undefined;
  if (!model) return undefined;
  const groups = new Map<any, string[]>(); // 同一条 <dataValidation> 展开出的地址共用一个规则对象
  for (const [address, rule] of Object.entries(model)) {
    if (!rule || !rule.type) continue;
    const addrs = groups.get(rule);
    if (addrs) addrs.push(address);
    else groups.set(rule, [address]);
  }
  const out: any[] = [];
  for (const [rule, addrs] of groups) {
    const sqref = compactAddresses(addrs);
    if (sqref) out.push({ ...rule, sqref });
  }
  return out.length ? out : undefined;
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

async function readAutoFiltersFromXml(buffer: ArrayBuffer): Promise<Map<string, any> | null> {
  // exceljs 读 xlsx 时工作表级 autoFilter 只保留 ref、丢掉 filterColumn；这里自己从 XML 解析出完整条件，
  // 按工作表名返回，xlsxToSnapshot 再覆盖到 sheet.autoFilter（2026-12-03：之前打开带筛选的文件条件全丢）
  try {
    const zip = await JSZip.loadAsync(buffer);
    const wbXml = await zip.file("xl/workbook.xml")?.async("string");
    const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("string");
    if (!wbXml || !relsXml) return null;
    const sheetPath = parseSheetPaths(wbXml, relsXml);
    const out = new Map<string, any>();
    for (const [name, path] of sheetPath) {
      const xml = await zip.file(path)?.async("string");
      if (!xml) continue;
      const af = parseAutoFilterXml(xml);
      if (af) out.set(name, af);
    }
    return out;
  } catch { return null; }
}

export async function xlsxToSnapshot(buffer: ArrayBuffer): Promise<any> {
  // 加密的 xlsx 是 OLE 复合文档（不是 zip），exceljs 会报 "Can't find end of central directory"。
  // 这里先按文件头识别，给出和 files.ts 打开路径一致的提示。
  const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
  const head = new Uint8Array(buffer, 0, Math.min(8, buffer.byteLength));
  if (head.length === 8 && OLE_MAGIC.every((x, i) => head[i] === x)) throw new Error(t("files.encrypted"));
  const wb = new ExcelJS.Workbook();
  const safe = await stripChartDrawings(buffer);
  await wb.xlsx.load(safe.buffer);
  const theme = await readThemePalette(buffer);

  // 导入后每张表至少给到 1000×26 的空白网格（3.4），但 __stats 必须按“实际已用范围”统计，
  // 否则 20 张 4 行的小表会被当成 52 万格的大文件，自动保存/备份/会话恢复被关掉。
  const usedSize: { rows: number; cols: number }[] = [];
  const sheets: any[] = wb.worksheets.map((ws, i) => {
    usedSize[i] = { rows: ws.rowCount, cols: ws.columnCount };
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
        label: tf("convert.groupRows", { from: runStart + 1, to: runEnd + 1 }),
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
        label: tf("convert.groupCols", { from: indexToLetter(cStart), to: indexToLetter(cEnd) }),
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

  // 大文件提示用：只读 sheet 尺寸元数据，不扫描 cellData（百万行扫描会拖死转换）。
  // 用转换时记下的实际已用范围（加 1000×26 下限之前的值），空白网格不算已用单元格。
  let statCells = 0, statRows = 0, statCols = 0;
  sheets.forEach((sd: any, i: number) => {
    const used = usedSize[i];
    const rows = Math.max(0, Number(used ? used.rows : sd.rowCount ?? 0));
    const cols = Math.max(1, Number(used ? used.cols : sd.columnCount ?? 0));
    statCells += rows * cols;
    statRows = Math.max(statRows, rows);
    statCols = Math.max(statCols, cols);
  });
  // 筛选条件：exceljs 只给 ref，这里用自己从 XML 解析出来的完整条件（含 filterColumn / 隐藏行）覆盖
  try {
    const fromXml = await readAutoFiltersFromXml(buffer);
    if (fromXml) {
      for (const sd of sheets) {
        const af = fromXml.get(sd.name);
        if (af) sd.autoFilter = af;
      }
    }
  } catch { /* 解析失败不影响打开 */ }
  // 工作表保护密码：exceljs 不保留旧式 password 属性，从 XML 读出来挂到 protection.__xxx 上
  try {
    const fromXml = await readSheetProtectionXml(buffer);
    if (fromXml) {
      for (const sd of sheets) {
        const attrs = fromXml.get(sd.name);
        if (!attrs || !sd.protection) continue;
        Object.assign(sd.protection, attrs);
      }
    }
  } catch { /* 解析失败不影响打开 */ }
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
      // 散点/雷达等应用内不渲染的图表：保存时原样保留，界面层据这个清单提示用户
      if (parsed.unsupported?.length) result.__unsupportedCharts = parsed.unsupported;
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
  // 逐张表重建：新格式 __tocs / __searchLinksAll（多张互不覆盖），旧字段 __toc / __searchLinks 取最新一张兼容界面
  const tocs: Record<string, any> = {};
  const searchLinks: Record<string, any> = {};
  for (const [sheetName, links] of linkMap) {
    const sheetId = idByName.get(sheetName);
    if (!sheetId) continue;
    // 表名比较用字面量（中英文都认），不能换成 t()：这里是在识别已保存文件里的目录表 / 查找结果表
    if (isTocSheetName(sheetName)) {
      const rows: Record<number, string> = {};
      for (const [ref, loc] of links) {
        const m = ref.match(/^[A-Z]+(\d+)$/);
        if (!m) continue;
        const target = parseLinkLocation(loc);
        if (target && idByName.has(target.sheet)) rows[Number(m[1]) - 1] = idByName.get(target.sheet)!;
      }
      if (Object.keys(rows).length) tocs[sheetId] = { sheetId, rows };
    } else if (isSearchSheetName(sheetName)) {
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
      if (Object.keys(rows).length) searchLinks[sheetId] = { sheetId, rows };
    }
  }
  const tocList = Object.values(tocs);
  if (tocList.length) {
    result.__tocs = tocs;
    result.__toc = tocList[tocList.length - 1];
  }
  const linkList = Object.values(searchLinks);
  if (linkList.length) {
    result.__searchLinksAll = searchLinks;
    result.__searchLinks = linkList[linkList.length - 1];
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
    // 合并区非左上角的从属格：value 会读成主格的值，写进 cellData 会让拆分合并后出现多份副本
    if (cell.type === ExcelJS.ValueType.Merge) {
      // 只保留样式（边框等），值由左上角主格负责
    } else if (v === null || v === undefined) {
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
        else if (res && typeof res === "object" && "error" in res) { d.v = String(res.error ?? ""); d.t = 1; d.e = 1; }
      } else if (v instanceof Date) {
        d.v = excelDateToSerial(v); d.t = 2;
        pattern = cell.style.numFmt || "yyyy-mm-dd";
      } else if (Array.isArray((v as any).richText)) {
        d.v = (v as any).richText.map((rt: any) => rt.text).join("");
      } else if ("hyperlink" in (v as any)) {
        d.v = (v as any).text ?? "";
        if (typeof (v as any).hyperlink === "string" && (v as any).hyperlink) d.link = (v as any).hyperlink;
      } else if ("error" in (v as any)) {
        // 错误值要保留 e 标记，导出时写成 t="e"，否则 ISNA/IFERROR 等语义会退化成文本
        d.v = String((v as any).error ?? ""); d.t = 1; d.e = 1;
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

  // 整表的数据校验（含空白格上的），与单元格自带的 dv 并存：导出时单元格的优先，其余按范围回写
  const dataValidations = collectDataValidations(ws);

  // 默认行高 / 列宽：ExcelJS 里 defaultRowHeight 是磅、defaultColWidth 是字符数，
  // 与单行/单列用同一组系数换成 Univer 的像素，导出时再换回去（否则整表默认 15/8.43）。
  const props: any = (ws as any).properties ?? {};
  const defaultRowHeight = typeof props.defaultRowHeight === "number" && props.defaultRowHeight > 0
    ? Math.round(props.defaultRowHeight * 4 / 3 * 1e6) / 1e6
    : undefined;
  const defaultColumnWidth = typeof props.defaultColWidth === "number" && props.defaultColWidth > 0
    ? Math.round(props.defaultColWidth * 7.5 * 1e6) / 1e6
    : undefined;

  // 打印设置（纸型/缩放/页边距/页眉页脚）：exceljs 读在 pageSetup/headerFooter 上，快照用 __ 字段携带
  let printSetup: any = undefined;
  try {
    const ps: any = (ws as any).pageSetup ?? {};
    const page: any = {};
    for (const k of ["paperSize", "orientation", "scale", "fitToPage", "fitToWidth", "fitToHeight", "pageOrder", "blackAndWhite", "draft", "cellComments", "copies"]) {
      if (ps[k] !== undefined) page[k] = ps[k];
    }
    // exceljs 写出时只要 firstPageNumber 有值就会带 useFirstPageNumber="1"，未启用起始页码时不存
    if (ps.firstPageNumber !== undefined && ps.useFirstPageNumber) page.firstPageNumber = ps.firstPageNumber;
    const margins = ps.margins ? { ...ps.margins } : undefined;
    const hf: any = (ws as any).headerFooter;
    const headerFooter = hf && Object.values(hf).some((v) => v !== null && v !== undefined && v !== false)
      ? { ...hf }
      : undefined;
    if (Object.keys(page).length || margins || headerFooter) printSetup = { pageSetup: page, margins, headerFooter };
  } catch { /* ignore */ }

  return {
    id: "sheet" + (idx + 1),
    name: ws.name,
    cellData,
    mergeData,
    columnData,
    rowData,
    defaultRowHeight,
    defaultColumnWidth,
    __printSetup: printSetup,
    freeze,
    showGridlines,
    autoFilter,
    protection,
    conditionalFormattings,
    dataValidations,
    // 小文件至少给到新建空白工作簿的初始区域（1000 行 × 26 列），否则导入后右边/下面只剩大片空白；
    // 大文件仍按实际内容 + 余量，不受影响。
    rowCount: Math.max(ws.rowCount + 20, 1000),
    columnCount: Math.max(ws.columnCount + 5, 26),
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
  // Excel 对齐缩进（单位：字符）→ Univer 左内边距 pd.l（px）；与 applyExcelStyle 的导出映射互逆
  if (align.indent !== undefined) {
    const n = Math.round(Number(align.indent));
    if (Number.isFinite(n) && n > 0) st.pd = { l: n * PIVOT_INDENT_PX };
  }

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
  // exceljs 的 addWorksheet 按大小写折叠查重，重复时抛英文错误：导出前对所有表统一拦截
  const seenNames = new Set<string>();
  for (const sd of ordered) {
    const sheetName = sd.name || "Sheet1";
    const lower = sheetName.toLowerCase();
    if (seenNames.has(lower)) throw new Error(tf("files.sheetNameDuplicate", { name: sheetName }));
    seenNames.add(lower);
  }
  for (const sd of ordered) {
    const sheetId = sd.id;
    const sheetName = sd.name || "Sheet1";
    assertWorksheetName(sheetName);
    const ws = wb.addWorksheet(sheetName);
    // Excel 要求至少一个可见工作表；隐藏态写入 state
    (ws as any).state = sd.hidden === 2 ? "veryHidden" : sd.hidden === 1 && anyVisible ? "hidden" : "visible";
    writeSheet(ws, sd, snapshot.styles ?? {});
    if (sd.autoFilter) {
      // exceljs 的工作表级 autoFilter 只认范围字符串（写出空的 <autoFilter ref="…"/>）；
      // 条件（filterColumn）和隐藏行由保存后的 addFilterColumns 直接改 XML 写入
      try {
        const af: any = sd.autoFilter;
        const ref = typeof af === "string" ? af : af.ref;
        if (typeof ref === "string" && ref) (ws as any).autoFilter = ref;
      } catch { /* ignore */ }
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
  const filtered = await addFilterColumns(snapshot, linked);
  const guarded = await restoreSheetProtection(snapshot, filtered);
  const charts = await reattachCharts(snapshot, guarded);
  const withCharts = await reattachChartSheets(snapshot, charts);
  const withPivots = await reattachPivotParts(snapshot, withCharts);
  const hadCreatedDefs = Array.isArray(snapshot.__pivotDefs) && snapshot.__pivotDefs.length > 0;
  // PV2-4（蓝本 §3.2 R17）：定义被丢弃不再静默——onDrop 收进回执，App 侧透出「定义未写入」提示
  const pivotDrops: { name: string; reason: string; origin?: "created" | "imported" }[] = [];
  const finalBuf = await attachCreatedPivots(snapshot, withPivots, {
    onDrop: (def, reason) => pivotDrops.push({ name: def?.spec?.name ?? "", reason, ...(def?.origin ? { origin: def.origin } : {}) }),
  });
  if (hadCreatedDefs) {
    // 保存成功后 App 以这份「从输出文件里重新提取的透视元数据」为准，并清掉会话记录
    try {
      const pivots = await detectPivotTables(finalBuf);
      const raw = pivots.count > 0 ? await extractPivotParts(finalBuf) : null;
      const unitId = String(snapshot.__pivotUnitId ?? snapshot.id ?? "");
      setPivotSaveOutput({
        unitId,
        raw,
        count: pivots.count,
        sheets: pivots.sheets,
        ...(pivots.extras?.length ? { extras: pivots.extras } : {}),
        ...(pivotDrops.length ? { droppedDefs: pivotDrops } : {}),
      });
    } catch { /* 回执失败不影响保存 */ }
  }
  return finalBuf;
}

/** Excel 单格文本上限 32767 个字符，超出会让 sharedStrings 非法、Excel 打开时修复或截断。
 *  按码点截断（不劈开 emoji），且不抛错——一个超长文本不能拖垮整本保存。 */
/** Excel 单格文本上限 32767 个字符——按 UTF-16 单元计（emoji 占 2 个），超出会让 sharedStrings 非法、
 *  Excel 打开时修复或截断。截断时不劈开代理对，且不抛错——一个超长文本不能拖垮整本保存。 */
function clipCellText(s: string, sheetName: string, address: string): string {
  if (s.length <= 32767) return s;
  let cut = 32767;
  const code = s.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut--; // 截断点正好落在代理对中间：退一格
  console.warn(`[convert] 文本超过 Excel 单格上限（32767 个 UTF-16 字符），已截断：${sheetName}!${address}（${s.length}）`);
  return s.slice(0, cut);
}

// Excel 的七种错误值；只有带 e 标记的格子才按错误写回，普通文本 "#N/A" 仍是文本
const EXCEL_ERROR_RE = /^#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A)$/;
const isErrorCell = (cell: any) => cell?.e === 1 && EXCEL_ERROR_RE.test(String(cell.v));

function writeSheet(ws: Worksheet, sd: any, styles: any[]) {
  const cellData = sd.cellData ?? {};

  // 数据校验：sheet 级的范围（含空白格）先登记为范围，exceljs 写出时原样保留。
  // 单元格自带的 dv 若已被同规则的范围覆盖就不再写，避免 sqref 重叠（Excel 把重叠的数据校验当作损坏）。
  // 范围 key 必须是规范的「左上:右下」，exceljs 写出时据此回查，否则会抛错。
  const dvModel: Record<string, any> = (ws as any).dataValidations?.model ?? {};
  const dvRanges: { rect: Rect; rule: any }[] = [];
  for (const dv of Array.isArray(sd.dataValidations) ? sd.dataValidations : []) {
    if (!dv?.type || typeof dv.sqref !== "string") continue;
    const { sqref, ...rule } = dv;
    parseSqref(sqref, (rect) => {
      dvRanges.push({ rect, rule });
      dvModel[rectKey(rect)] ??= rule;
    });
  }
  const dvCovered = (row: number, col: number, dv: any) => {
    const r = row - 1, c = col - 1;
    return dvRanges.some(({ rect, rule }) => sameDataValidation(rule, dv) && r >= rect.r0 && r <= rect.r1 && c >= rect.c0 && c <= rect.c1);
  };
  // 单元格自带的规则与所在范围的不同：把那个范围切掉这一格再登记，给单元格自己的规则让位
  const dvCut = (row: number, col: number) => {
    const r = row - 1, c = col - 1;
    const hit = dvRanges.findIndex(({ rect }) => r >= rect.r0 && r <= rect.r1 && c >= rect.c0 && c <= rect.c1);
    if (hit < 0) return;
    const { rect, rule } = dvRanges[hit];
    delete dvModel[rectKey(rect)];
    dvRanges.splice(hit, 1);
    for (const piece of cutRect(rect, r, c)) {
      dvRanges.push({ rect: piece, rule });
      dvModel[rectKey(piece)] ??= rule;
    }
  };

  for (const r of Object.keys(cellData)) {
    for (const c of Object.keys(cellData[r])) {
      const cell = cellData[r][c];
      if (!cell) continue;
      const row = Number(r) + 1;
      const col = Number(c) + 1;
      const ec = ws.getCell(row, col);

      if (typeof cell.f === "string" && cell.f) {
        const value: any = { formula: cell.f.replace(/^=/, "") };
        if (isErrorCell(cell)) value.result = { error: String(cell.v) };
        // NaN/Infinity 不能写进公式缓存结果，否则 XML 里出现 Infinity/NaN，Excel 打不开；去掉 result 让 Excel 重算
        else if (!(typeof cell.v === "number" && !Number.isFinite(cell.v))) value.result = cell.v;
        ec.value = value;
      } else if (isErrorCell(cell)) {
        ec.value = { error: String(cell.v) } as any;
      } else if (typeof cell.v === "number") {
        // 日期格式还原为 Date，保证 Excel 里显示正常；只有有限且落在 Excel 日期范围内的序列值才能转
        const st = getStyle(cell.s, styles);
        const p = st?.n?.pattern ?? st?.numberFormat?.pattern ?? "";
        if (!Number.isFinite(cell.v)) {
          // 非法数值写成 #NUM! 错误值，保证文件合法且能一眼看到问题
          ec.value = { error: "#NUM!" } as any;
        } else if (cell.v >= 0 && cell.v <= 2958465 && /y+|m+|d+/i.test(p) && /h+|s+/i.test(p) === false && p.includes("y")) {
          ec.value = serialToDate(cell.v);
        } else {
          ec.value = cell.v;
        }
      } else if (typeof cell.v === "boolean") {
        ec.value = cell.v;
      } else if (cell.v !== undefined && cell.v !== null) {
        ec.value = clipCellText(String(cell.v), String(sd.name ?? ""), `${indexToLetter(col - 1)}${row}`);
      }
      // 外部超链接：ExcelJS 写 text+hyperlink 关系，Excel/WPS 可点击
      if (!cell.f && typeof cell.link === "string" && cell.link) {
        const text = clipCellText(String(cell.v ?? ""), String(sd.name ?? ""), `${indexToLetter(col - 1)}${row}`);
        ec.value = { text, hyperlink: cell.link } as any;
      }
      if (typeof cell.note === "string" && cell.note) ec.note = cell.note;
      if (cell.dv && cell.dv.type) {
        try {
          if (!dvCovered(row, col, cell.dv)) {
            dvCut(row, col);
            (ec as any).dataValidation = cell.dv;
          }
        } catch { /* ignore */ }
      }

      const st = getStyle(cell.s, styles);
      if (st) applyExcelStyle(ec, st);
    }
  }

  // 合并：完全相同的只写一次；与已写区域相交的跳过并提示（Excel 遇到重叠合并会报错/修复）
  const mergedKeys = new Set<string>();
  const mergedRects: { r0: number; r1: number; c0: number; c1: number }[] = [];
  for (const m of sd.mergeData ?? []) {
    const key = `${m.startRow}:${m.startColumn}:${m.endRow}:${m.endColumn}`;
    if (mergedKeys.has(key)) continue;
    mergedKeys.add(key);
    const r0 = m.startRow, r1 = m.endRow, c0 = m.startColumn, c1 = m.endColumn;
    const overlap = mergedRects.some((g) => r0 <= g.r1 && g.r0 <= r1 && c0 <= g.c1 && g.c0 <= c1);
    if (overlap) {
      console.warn(`[convert] 合并区域重叠，已跳过：${String(sd.name ?? "")}!${rectKey({ r0, r1, c0, c1 })}`);
      continue;
    }
    try {
      ws.mergeCells(r0 + 1, c0 + 1, r1 + 1, c1 + 1);
      mergedRects.push({ r0, r1, c0, c1 });
    } catch { /* 忽略非法合并 */ }
  }

  // 默认行高 / 列宽：与单行/单列同一组系数从 px 换回 exceljs 的磅/字符数
  const defColPx = Number(sd.defaultColumnWidth);
  if (Number.isFinite(defColPx) && defColPx > 0) {
    (ws.properties as any).defaultColWidth = Math.round(defColPx / 7.5 * 1e6) / 1e6;
  }
  const defRowPx = Number(sd.defaultRowHeight);
  if (Number.isFinite(defRowPx) && defRowPx > 0) {
    (ws.properties as any).defaultRowHeight = Math.round(defRowPx * 3 / 4 * 1e6) / 1e6;
  }

  // 列宽 / 行高
  for (const c of Object.keys(sd.columnData ?? {})) {
    const cd = sd.columnData[c] ?? {};
    if (cd.w) ws.getColumn(Number(c) + 1).width = Math.round(cd.w / 7.5 * 10) / 10;
    if (cd.hd) ws.getColumn(Number(c) + 1).hidden = true;
  }
  for (const r of Object.keys(sd.rowData ?? {})) {
    const rd = sd.rowData[r] ?? {};
    const row = ws.getRow(Number(r) + 1);
    if (rd.h) row.height = Math.round(rd.h * 3 / 4 * 10) / 10;
    if (rd.hd) {
      row.hidden = true;
      // exceljs 不会序列化既没有单元格、也没有高度的行：隐藏的空行补一个默认行高，否则保存后这一行整体消失
      if (!rd.h) {
        const def = (ws.properties as any)?.defaultRowHeight;
        row.height = typeof def === "number" && def > 0 ? def : 15;
      }
    }
  }

  // 工作表保护（含密码哈希时原样保留）
  if (sd.protection?.sheet) {
    try { (ws as any).sheetProtection = sd.protection; } catch { /* ignore */ }
  }

  // 打印设置：纸型/方向/缩放/页边距/页眉页脚
  const ps = sd.__printSetup;
  if (ps) {
    try {
      const pageSetup: any = { ...(ws as any).pageSetup, ...(ps.pageSetup ?? {}) };
      if (ps.margins) pageSetup.margins = { ...pageSetup.margins, ...ps.margins };
      (ws as any).pageSetup = pageSetup;
      const hf = ps.headerFooter;
      if (hf && Object.values(hf).some((v) => v !== null && v !== undefined && v !== false)) {
        (ws as any).headerFooter = { ...(ws as any).headerFooter, ...hf };
      }
    } catch { /* ignore */ }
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
  const fontColor = rgbToArgb(st.cl?.rgb ?? st.font?.color?.rgb);
  if (fontColor) font.color = { argb: fontColor };
  if (Object.keys(font).length) ec.font = font;

  const bg = rgbToArgb(st.bg?.rgb ?? st.background?.rgb);
  if (bg) {
    ec.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bg } } as any;
  }

  const align: any = {};
  const ht = st.ht ?? H_ALIGN[st.horizontalAlignment];
  if (ht) align.horizontal = H_ALIGN_REV_NUM[ht] ?? "left";
  const vt = st.vt ?? V_ALIGN[st.verticalAlignment];
  if (vt) align.vertical = V_ALIGN_REV_NUM[vt] ?? "bottom";
  if (st.tb === 3 || st.wrapStrategy === "wrap") align.wrapText = true;
  // Univer 左内边距 pd.l（px）→ Excel alignment.indent（单位：字符；与导入映射互逆）
  const pdLeft = st.pd?.l ?? st.padding?.l;
  if (typeof pdLeft === "number" && Number.isFinite(pdLeft) && pdLeft > 0) {
    const indent = Math.round(pdLeft / PIVOT_INDENT_PX);
    if (indent >= 1) align.indent = indent;
  }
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
      const bc = rgbToArgb(bs.cl?.rgb ?? bs.color?.rgb);
      border[side] = {
        style: styleName,
        ...(bc ? { color: { argb: bc } } : {}),
      };
    }
  }
  if (Object.keys(border).length) ec.border = border;

  const numfmt = st.n?.pattern ?? st.numberFormat?.pattern;
  if (numfmt) ec.numFmt = numfmt;
}

const H_ALIGN_REV_NUM: Record<number, string> = { 1: "left", 2: "center", 3: "right", 4: "justify" };
const V_ALIGN_REV_NUM: Record<number, string> = { 1: "top", 2: "middle", 3: "bottom" };
