// 透视 OOXML 部件的轻量解析（PA-1，规划 §4.2.3；PB-2 扩展结构解析，规划 §5.2.6）。
// 只做属性与单元素的正则提取，不引入 XML 解析依赖（与 convert.ts 现有做法一致），
// 所以这些函数在 Node 测试里能直接跑。纯函数、无副作用。
// PB-2：在 A 的轻量解析之上补全行/列/页/值字段与顺序、聚合、值字段标题、布局标志、总计/小计开关，
// 并给出「是否支持应用内重算」的判定；数据来源是 snapshot.__pivotRaw 里的部件（不改保存主链路）。

import { excelSerialToIsoStamp, normalizeShowDataAs, type PivotAgg, type PivotHostRef, type PivotSourceRef } from "./model";
import { isCalcFormulaSupported } from "./calcField";

/** 提取起始标签上的全部属性（含命名空间属性 r:id）。 */
export function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/\b([A-Za-z_][\w.-]*(?::[\w.-]+)?)="([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}

export function xmlUnescape(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export interface Rel { id: string; type: string; target: string; }

/** 解析一个 .rels 文件：全部 Relationship 条目。 */
export function parseRels(xml: string): Rel[] {
  const out: Rel[] = [];
  for (const m of xml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const a = attrs(m[0]);
    if (a.Id && a.Target) out.push({ id: a.Id, type: a.Type ?? "", target: a.Target });
  }
  return out;
}

/** 相对 target（如 ../pivotCache/x.xml）解析成包内路径；绝对 target（/xl/…）去掉开头斜杠。 */
export function resolveTarget(partPath: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const baseDir = partPath.replace(/\/[^/]+$/, "").split("/");
  for (const seg of target.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") baseDir.pop();
    else baseDir.push(seg);
  }
  return baseDir.join("/");
}

/** 部件路径 → 它的 .rels 路径。 */
export function relsPathFor(partPath: string): string {
  return partPath.replace(/\/([^/]+)$/, "/_rels/$1.rels");
}

export interface CacheDefMeta {
  saveData: string;            // "0"/"1"（schema 默认 1）
  refreshOnLoad?: string;      // 原值；没有则 undefined
  hasWorksheetSource: boolean; // false = 外部数据源 / 数据模型，不打 refreshOnLoad 补丁（§4.2.2）
  sourceSheet?: string;        // worksheetSource sheet（表名）
  sourceRef?: string;          // worksheetSource ref（A1 区域）
  /** cacheField name 序列（字段名指纹）；PV2-7 起不含计算字段（cacheField@formula）——
   *  指纹要对齐源表头，计算字段不是源列 */
  fieldNames: string[];
}

/** 解析 pivotCacheDefinition：根属性 + worksheetSource + 字段名序列。 */
export function parseCacheDefinition(xml: string): CacheDefMeta {
  const root = attrs(xml.match(/<pivotCacheDefinition\b[^>]*>/)?.[0] ?? "");
  const wsTag = xml.match(/<worksheetSource\b[^>]*\/?>/)?.[0] ?? "";
  const wsAttrs = wsTag ? attrs(wsTag) : {};
  const fieldNames: string[] = [];
  for (const m of xml.matchAll(/<cacheField\b[^>]*\bname="([^"]*)"[^>]*\/?>/g)) {
    // PV2-7：带 formula 的 cacheField 是计算字段（databaseField="0"），不属于源列指纹
    if (/\bformula="/.test(m[0])) continue;
    fieldNames.push(xmlUnescape(m[1]));
  }
  return {
    saveData: root.saveData ?? "1",
    refreshOnLoad: root.refreshOnLoad,
    hasWorksheetSource: !!wsTag,
    sourceSheet: wsAttrs.sheet !== undefined ? xmlUnescape(wsAttrs.sheet) : undefined,
    sourceRef: wsAttrs.ref,
    fieldNames,
  };
}

export interface TableDefMeta {
  name?: string;         // pivotTableDefinition name
  cacheId?: string;      // 引用的缓存 id
  locationRef?: string;  // location ref（结果区）
}

/** 解析 pivotTableDefinition：name / cacheId / location。 */
export function parsePivotTableDefinition(xml: string): TableDefMeta {
  const root = attrs(xml.match(/<pivotTableDefinition\b[^>]*>/)?.[0] ?? "");
  const loc = attrs(xml.match(/<location\b[^>]*\/?>/)?.[0] ?? "");
  return { name: root.name, cacheId: root.cacheId, locationRef: loc.ref };
}

export interface PivotCacheEntry { cacheId: string; rid: string; }

/** 解析 workbook.xml 里 <pivotCaches> 块的全部 <pivotCache> 条目。 */
export function parsePivotCaches(wbXml: string): PivotCacheEntry[] {
  const block = wbXml.match(/<pivotCaches\b[\s\S]*?<\/pivotCaches>/)?.[0] ?? "";
  const out: PivotCacheEntry[] = [];
  for (const m of block.matchAll(/<pivotCache\b[^>]*\/?>/g)) {
    const a = attrs(m[0]);
    if (a.cacheId) out.push({ cacheId: a.cacheId, rid: a["r:id"] ?? a.rid ?? "" });
  }
  return out;
}

/** 在部件的根起始标签上设置一个属性：有则改值，没有则在标签名后追加（规划 §4.2.2：只动根标签，其余逐字节保留）。 */
export function setRootAttr(xml: string, rootName: string, attrName: string, value: string): string {
  const rx = new RegExp(`<${rootName}\\b([^>]*)>`);
  const m = xml.match(rx);
  if (!m) return xml;
  const head = `<${rootName}`;
  const rest = m[1];
  const attrRx = new RegExp(`\\s${attrName}="[^"]*"`);
  let newRest: string;
  if (attrRx.test(rest)) newRest = rest.replace(attrRx, ` ${attrName}="${xmlEscape(value)}"`);
  else newRest = ` ${attrName}="${xmlEscape(value)}"${rest}`;
  return xml.slice(0, m.index) + head + newRest + ">" + xml.slice(m.index! + m[0].length);
}

/** 改写 worksheetSource 的 sheet / ref 属性（只动这一个标签）。值为 undefined 的不动。 */
export function patchWorksheetSource(xml: string, patch: { sheet?: string; ref?: string }): string {
  const m = xml.match(/<worksheetSource\b[^>]*\/?>/);
  if (!m) return xml;
  let tag = m[0];
  if (patch.sheet !== undefined) tag = setTagAttr(tag, "sheet", patch.sheet);
  if (patch.ref !== undefined) tag = setTagAttr(tag, "ref", patch.ref);
  return xml.slice(0, m.index) + tag + xml.slice(m.index! + m[0].length);
}

function setTagAttr(tag: string, attrName: string, value: string): string {
  const attrRx = new RegExp(`\\s${attrName}="[^"]*"`);
  if (attrRx.test(tag)) return tag.replace(attrRx, ` ${attrName}="${xmlEscape(value)}"`);
  return tag.replace(/\/?>$/, ` ${attrName}="${xmlEscape(value)}"$&`);
}

/** 合法的 A1 区域（单个或范围）。packageCheck 里有同一份判断；这里导出供规划/解析共用。 */
export function isA1Ref(ref: string): boolean {
  return /^\$?[A-Za-z]{1,3}\$?[1-9][0-9]{0,6}(:\$?[A-Za-z]{1,3}\$?[1-9][0-9]{0,6})?$/.test(ref);
}

export interface A1Span { col1: number; row1: number; col2: number; row2: number; } // 全部 1 基

/** 解析 A1 区域为 1 基行列跨度；单个格子时两端相同。非法返回 null。 */
export function parseA1Span(ref: string): A1Span | null {
  const m = ref.match(/^\$?([A-Za-z]{1,3})\$?([1-9][0-9]{0,6})(?::\$?([A-Za-z]{1,3})\$?([1-9][0-9]{0,6}))?$/);
  if (!m) return null;
  const col = (s: string): number => {
    let n = 0;
    for (const ch of s.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n;
  };
  const c1 = col(m[1]), r1 = Number(m[2]);
  const c2 = m[3] ? col(m[3]) : c1, r2 = m[4] ? Number(m[4]) : r1;
  return { col1: Math.min(c1, c2), row1: Math.min(r1, r2), col2: Math.max(c1, c2), row2: Math.max(r1, r2) };
}

/** 1 基列号 → 列字母（1 → A）。 */
export function colLetter(col: number): string {
  let s = "", c = col;
  while (c > 0) { s = String.fromCharCode(65 + ((c - 1) % 26)) + s; c = Math.floor((c - 1) / 26); }
  return s;
}

// ======================= PB-2：透视表结构解析 =======================

function xmlBool(v: string | undefined, dflt: boolean): boolean {
  if (v === undefined) return dflt;
  const s = v.trim().toLowerCase();
  if (s === "1" || s === "true") return true;
  if (s === "0" || s === "false") return false;
  return dflt;
}

function parseIntOr(v: string | undefined, dflt: number): number {
  if (v === undefined) return dflt;
  const s = v.trim();
  if (!/^-?\d+$/.test(s)) return dflt;
  return parseInt(s, 10);
}

/** 取一个元素的整段（自闭合或成对标签）；不存在返回 null。 */
function tagBlock(xml: string, tag: string): string | null {
  const rx = new RegExp(`<${tag}\\b[^>]*\\/>|<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`);
  return xml.match(rx)?.[0] ?? null;
}

export type PivotFieldGroupKind = "date" | "numeric" | "other";

/** sharedItems 里的单项（PV2-5 页字段选中项解析用；m 无 value） */
export interface PivotSharedItemLite {
  kind: "s" | "n" | "b" | "e" | "m" | "d";
  value?: string;
}

export interface PivotCacheFieldDetail {
  /** 源字段名（cacheField name） */
  name: string;
  /** cacheField@formula；非空表示计算字段 */
  formula?: string;
  /** cacheField@numFmtId 原文（补修②：日期列识别用——内置 14..22 是日期/时间格式） */
  numFmtId?: string;
  /** 是否带分组（fieldGroup / rangePr / groupItems） */
  grouped: boolean;
  /** 分组类型：日期分组 / 数值分组 / 其他 */
  groupKind?: PivotFieldGroupKind;
  /** rangePr@groupBy 原值（days / months / quarters / years / range…） */
  groupBy?: string;
  /** rangePr@groupInterval 原值 */
  groupInterval?: string;
  /** sharedItems 的值清单（PV2-5；count=0 占位 / 数值字段无清单时省略。
   *  补修②起日期列的项已归一：kind "d" + 规范 ISO 日期（YYYY-MM-DD）——
   *  ①文件里的 <d v> 剥掉 T00:00:00；②数值共享项 + 日期 numFmtId（14..22）的按序列数换算） */
  sharedItems?: PivotSharedItemLite[];
  /** sharedItems 里的项值（首现序；与 sharedItems 同一套日期归一，m/e 无值不进。PV2-6 差异档基准项下标→标签用） */
  sharedItemValues?: string[];
}

export interface CacheDefDetail extends CacheDefMeta {
  /** 每个 cacheField 的完整描述（与 fieldNames 同序） */
  fields: PivotCacheFieldDetail[];
}

const DATE_GROUP_BYS = new Set(["seconds", "minutes", "hours", "days", "months", "quarters", "years"]);

/**
 * 解析 pivotCacheDefinition：在 A 的轻量字段（saveData / worksheetSource / 字段名）之上，
 * 补字段级的分组与计算字段标记。
 */
export function parseCacheDefinitionDetail(xml: string): CacheDefDetail {
  const base = parseCacheDefinition(xml);
  const fields: PivotCacheFieldDetail[] = [];
  const fieldRx = /<cacheField\b[^>]*\/>|<cacheField\b[^>]*>[\s\S]*?<\/cacheField>/g;
  let ordinal = 0;
  for (const m of xml.matchAll(fieldRx)) {
    const block = m[0];
    const openTag = block.match(/^<cacheField\b[^>]*>/)?.[0] ?? "";
    const a = attrs(openTag);
    const name = a.name !== undefined ? xmlUnescape(a.name) : `#${ordinal + 1}`;
    const formula = a.formula !== undefined && a.formula.trim() !== "" ? xmlUnescape(a.formula) : undefined;

    const fg = block.match(/<fieldGroup\b[^>]*\/>|<fieldGroup\b[^>]*>[\s\S]*?<\/fieldGroup>/)?.[0] ?? null;
    const hasGrouping = !!fg || /<rangePr\b/.test(block) || /<groupItems\b/.test(block);
    let groupKind: PivotFieldGroupKind | undefined;
    let groupBy: string | undefined;
    let groupInterval: string | undefined;
    if (hasGrouping) {
      const rpRaw = (fg ? fg.match(/<rangePr\b[^>]*\/?>/)?.[0] : block.match(/<rangePr\b[^>]*\/?>/)?.[0]) ?? "";
      const rp = rpRaw ? attrs(rpRaw) : {};
      groupBy = rp.groupBy;
      groupInterval = rp.groupInterval;
      if ((groupBy && DATE_GROUP_BYS.has(groupBy)) || rp.startDate !== undefined || rp.endDate !== undefined) {
        groupKind = "date";
      } else if (
        groupBy === "range" ||
        rp.startNum !== undefined ||
        rp.endNum !== undefined ||
        rp.groupInterval !== undefined
      ) {
        groupKind = "numeric";
      } else if (fg && /<groupItems\b[\s\S]*?<d\b/.test(fg)) {
        groupKind = "date";
      } else {
        groupKind = "other";
      }
    }

    // sharedItems 的值清单（PV2-5 页字段选中项解析用；s/n/b/e/d 取 v，m 无值；count=0 占位时为空清单）
    const siBlock = tagBlock(block, "sharedItems");
    const sharedItems: PivotSharedItemLite[] = [];
    if (siBlock) {
      for (const im of siBlock.matchAll(/<(s|n|b|e|m|d)\b([^>]*?)\/>/g)) {
        const ia = attrs(`<x ${im[2]}>`);
        sharedItems.push(ia.v !== undefined ? { kind: im[1] as PivotSharedItemLite["kind"], value: xmlUnescape(ia.v) } : { kind: im[1] as PivotSharedItemLite["kind"] });
      }
    }
    // 补修②（方案乙）：日期共享项归一成「kind d + 规范 ISO 日期」——
    // ①文件里的 <d v="…T00:00:00"/> 剥掉零点尾巴；②日期 numFmtId（内置 14..22）下的纯数值
    // 共享项（旧版 SheetPi / WPS 另存形状）按序列数换算。页字段选中项、下拉标签、差异档基准项
    // 三条读回链路因此拿到同一套 ISO 标签（R1a/R1b/R1d），显示格式变体不再各认各的（R2）。
    const nfNum = a.numFmtId !== undefined ? Number(a.numFmtId) : NaN;
    const dateFmt = Number.isInteger(nfNum) && nfNum >= 14 && nfNum <= 22;
    if (sharedItems.length) {
      const valueItems = sharedItems.filter((it) => it.kind !== "m");
      const numericOnly = valueItems.length > 0 && valueItems.every((it) => it.kind === "n");
      for (const it of sharedItems) {
        if (it.kind === "d" && it.value !== undefined) {
          it.value = it.value.replace(/T00:00:00$/, "");
        } else if (dateFmt && numericOnly && it.kind === "n" && it.value !== undefined) {
          // 补修③：带小数的序列数换算成带时刻的 ISO（9-fix 保真口径；整数序列数仍是纯日期）
          const iso = excelSerialToIsoStamp(Number(it.value));
          if (iso) {
            it.kind = "d";
            it.value = iso;
          }
        }
      }
    }
    // sharedItems 里的项值（首现序；PV2-6 差异档基准项下标 → 标签的解析依据）：与 sharedItems 同一套日期归一，m/e 无值不进
    let sharedItemValues: string[] | undefined;
    {
      const vals = sharedItems.filter((it) => (it.kind === "s" || it.kind === "n" || it.kind === "d" || it.kind === "b") && it.value !== undefined).map((it) => it.value as string);
      if (vals.length) sharedItemValues = vals;
    }

    fields.push({
      name,
      ...(formula !== undefined ? { formula } : {}),
      ...(a.numFmtId !== undefined ? { numFmtId: a.numFmtId } : {}),
      grouped: hasGrouping,
      ...(groupKind !== undefined ? { groupKind } : {}),
      ...(groupBy !== undefined ? { groupBy } : {}),
      ...(groupInterval !== undefined ? { groupInterval } : {}),
      ...(sharedItems.length ? { sharedItems } : {}),
      ...(sharedItemValues !== undefined ? { sharedItemValues } : {}),
    });
    ordinal++;
  }
  // 字段名以完整字段块为准（与 fields 严格同序）
  return { ...base, fieldNames: fields.length ? fields.map((f) => f.name) : base.fieldNames, fields };
}

export interface PivotLayoutFlags {
  /** 根 @compact，schema 默认 true */
  compact: boolean;
  /** 根 @compactData，schema 默认 true */
  compactData: boolean;
  /** 根 @outline，schema 默认 false */
  outline: boolean;
  /** 根 @outlineData，schema 默认 false */
  outlineData: boolean;
  /** 根 @indent，缺省 1 */
  indent: number;
}

export interface PivotDataFieldDetail {
  name?: string;
  fld?: string;
  /** dataField@subtotal 原值，缺省 sum */
  subtotal: string;
  /** dataField@showDataAs 原值，缺省 normal */
  showDataAs: string;
  baseField?: string;
  baseItem?: string;
}

export interface PivotFieldDetail {
  /** pivotFields 中的下标（与 cacheFields 对应） */
  index: number;
  name?: string;
  axis?: "row" | "col" | "page" | "values";
  dataField: boolean;
  /** pivotField@compact，缺省 true */
  compact: boolean;
  /** pivotField@outline，缺省 true */
  outline: boolean;
  /** 该字段是否显示分类汇总（defaultSubtotal 或具体 *Subtotal 任一为真） */
  subtotals: boolean;
  /** 具体小计勾选（*Subtotal="1" 的属性名；v2 判定表第 7 条用，缺省空） */
  specificSubtotals?: string[];
  /** pivotField@subtotalTop，缺省 true（小计在上方） */
  subtotalTop: boolean;
  showAll?: boolean;
  /** pivotField@multipleItemSelectionAllowed（页字段多选；v2 判定表第 11 条用） */
  multipleItemSelection?: boolean;
  /** <items> 里 h="1" 的条目数（用户筛掉的项；v2 判定表第 6 条用，缺省 0） */
  hiddenItemCount?: number;
  /** <item x> 序列非恒等序（手工排序 / 按值排序；v2 判定表第 6 条用，恒等序或缺 items 时省略） */
  itemsReordered?: boolean;
  /** <items> 的 x 序列（PV2-5 页字段选中项两层间接用；缺 items 时省略） */
  itemsX?: number[];
  /** 与 itemsX 对齐的 h="1" 隐藏标志（PV2-5；全 false 时省略） */
  itemsHidden?: boolean[];
  /** pivotField@formula，非空表示计算字段（少见；通常计算字段在 cacheField 上） */
  formula?: string;
}

/** <pivotTableStyleInfo> 属性（v2 PV2-2 顺手解析，PV2-4 带回写用） */
export interface PivotTableStyleInfo {
  name?: string;
  showRowHeaders: boolean;
  showColHeaders: boolean;
  showRowStripes: boolean;
  showColStripes: boolean;
  showLastColumn: boolean;
}

export interface PivotTableDetail {
  name?: string;
  cacheId?: string;
  dataCaption?: string;
  locationRef?: string;
  locationOffsets?: { firstHeaderRow: number; firstDataRow: number; firstDataCol: number };
  rowGrandTotals: boolean;
  colGrandTotals: boolean;
  layoutFlags: PivotLayoutFlags;
  pivotFields: PivotFieldDetail[];
  rowFieldIndexes: number[];
  colFieldIndexes: number[];
  pageFieldIndexes: number[];
  /** 页字段选中项（<pageField item="n">；无选中 / 无 item 属性为 null；与 pageFieldIndexes 同序） */
  pageFieldItems: (number | null)[];
  dataFields: PivotDataFieldDetail[];
  /** <pivotTableStyleInfo>（缺失为 undefined） */
  styleInfo?: PivotTableStyleInfo;
}

const SUBTOTAL_ATTRS = [
  "sumSubtotal", "countASubtotal", "avgSubtotal", "maxSubtotal", "minSubtotal",
  "productSubtotal", "countSubtotal", "stdDevSubtotal", "stdDevPSubtotal", "varSubtotal", "varPSubtotal",
];

function parseAxis(raw: string | undefined): PivotFieldDetail["axis"] {
  switch (raw) {
    case "axisRow": return "row";
    case "axisCol": return "col";
    case "axisPage": return "page";
    case "axisValues": return "values";
    default: return undefined;
  }
}

function parseFieldSubtotals(a: Record<string, string>): boolean {
  if (xmlBool(a.defaultSubtotal, true)) return true;
  return SUBTOTAL_ATTRS.some((k) => xmlBool(a[k], false));
}

/** 具体小计勾选：*Subtotal="1" 的属性名清单（v2 判定表第 7 条：小计方式不是默认档） */
function parseFieldSpecificSubtotals(a: Record<string, string>): string[] {
  return SUBTOTAL_ATTRS.filter((k) => xmlBool(a[k], false));
}

/** 解析 pivotField 块里的 <items>：h="1" 隐藏项个数 + <item x> 是否恒等序 + x/h 序列（PV2-5 页字段选中项解析用） */
function parsePivotFieldItems(block: string): { hiddenCount: number; identityOrder: boolean; itemsX: number[]; itemsHidden: boolean[] } {
  const itemsBlock = block.match(/<items\b[^>]*>[\s\S]*?<\/items>/)?.[0] ?? null;
  if (!itemsBlock) return { hiddenCount: 0, identityOrder: true, itemsX: [], itemsHidden: [] };
  let hiddenCount = 0;
  let expect = 0;
  let identity = true;
  const itemsX: number[] = [];
  const itemsHidden: boolean[] = [];
  for (const m of itemsBlock.matchAll(/<item\b[^>]*?\/?>/g)) {
    const a = attrs(m[0]);
    const hidden = xmlBool(a.h, false);
    if (hidden) hiddenCount++;
    if (a.x !== undefined) {
      const x = parseInt(a.x, 10);
      itemsX.push(x);
      itemsHidden.push(hidden);
      if (!Number.isInteger(x) || x !== expect) identity = false;
      else expect++;
    }
  }
  return { hiddenCount, identityOrder: identity, itemsX, itemsHidden };
}

function parseFieldIndexes(xml: string, tag: string): { present: boolean; indexes: number[] } {
  const block = tagBlock(xml, tag);
  if (block === null) return { present: false, indexes: [] };
  const indexes: number[] = [];
  for (const m of block.matchAll(/<field\b[^>]*?\/?>/g)) {
    const a = attrs(m[0]);
    if (a.x === undefined) continue;
    const x = parseInt(a.x, 10);
    if (Number.isInteger(x)) indexes.push(x);
  }
  return { present: true, indexes };
}

function parsePageFieldIndexes(xml: string): { present: boolean; indexes: number[]; items: (number | null)[] } {
  const block = tagBlock(xml, "pageFields");
  if (block === null) return { present: false, indexes: [], items: [] };
  const indexes: number[] = [];
  const items: (number | null)[] = [];
  for (const m of block.matchAll(/<pageField\b[^>]*?\/?>/g)) {
    const a = attrs(m[0]);
    if (a.fld === undefined) continue;
    const fld = parseInt(a.fld, 10);
    if (!Number.isInteger(fld)) continue;
    indexes.push(fld);
    const item = a.item !== undefined ? parseInt(a.item, 10) : NaN;
    items.push(Number.isInteger(item) ? item : null);
  }
  return { present: true, indexes, items };
}

function parseDataFields(xml: string): PivotDataFieldDetail[] {
  const block = tagBlock(xml, "dataFields");
  if (block === null) return [];
  const out: PivotDataFieldDetail[] = [];
  for (const m of block.matchAll(/<dataField\b[^>]*?\/?>/g)) {
    const a = attrs(m[0]);
    out.push({
      ...(a.name !== undefined ? { name: xmlUnescape(a.name) } : {}),
      ...(a.fld !== undefined ? { fld: a.fld } : {}),
      subtotal: a.subtotal ?? "sum",
      showDataAs: a.showDataAs ?? "normal",
      ...(a.baseField !== undefined ? { baseField: a.baseField } : {}),
      ...(a.baseItem !== undefined ? { baseItem: a.baseItem } : {}),
    });
  }
  return out;
}

/** 解析 pivotTableDefinition：字段区、聚合、标题、布局标志、总计/小计开关。 */
export function parsePivotTableDetail(xml: string): PivotTableDetail {
  const rootTag = xml.match(/<pivotTableDefinition\b[^>]*>/)?.[0] ?? "";
  const root = attrs(rootTag);
  const layoutFlags: PivotLayoutFlags = {
    compact: xmlBool(root.compact, true),
    compactData: xmlBool(root.compactData, true),
    outline: xmlBool(root.outline, false),
    outlineData: xmlBool(root.outlineData, false),
    indent: parseIntOr(root.indent, 1),
  };

  const locTag = xml.match(/<location\b[^>]*\/?>/)?.[0] ?? "";
  const loc = locTag ? attrs(locTag) : {};
  const locationRef = loc.ref !== undefined ? xmlUnescape(loc.ref) : undefined;
  const locationOffsets = locTag
    ? {
        firstHeaderRow: parseIntOr(loc.firstHeaderRow, 0),
        firstDataRow: parseIntOr(loc.firstDataRow, 0),
        firstDataCol: parseIntOr(loc.firstDataCol, 0),
      }
    : undefined;

  const pivotFields: PivotFieldDetail[] = [];
  let pfIndex = 0;
  // 整段匹配 pivotField（自闭合或成对标签）：items 隐藏项 / 项序要从块内读（v2 PV2-2）
  for (const m of xml.matchAll(/<pivotField\b[^>]*\/>|<pivotField\b[^>]*>[\s\S]*?<\/pivotField>/g)) {
    const block = m[0];
    const a = attrs(block.match(/^<pivotField\b[^>]*>/)?.[0] ?? "");
    const formula = a.formula !== undefined && a.formula.trim() !== "" ? xmlUnescape(a.formula) : undefined;
    const specificSubtotals = parseFieldSpecificSubtotals(a);
    const items = parsePivotFieldItems(block);
    const multipleItemSelection = xmlBool(a.multipleItemSelectionAllowed, false);
    pivotFields.push({
      index: pfIndex++,
      ...(a.name !== undefined ? { name: xmlUnescape(a.name) } : {}),
      ...(parseAxis(a.axis) !== undefined ? { axis: parseAxis(a.axis) } : {}),
      dataField: xmlBool(a.dataField, false),
      compact: xmlBool(a.compact, true),
      outline: xmlBool(a.outline, true),
      subtotals: parseFieldSubtotals(a),
      ...(specificSubtotals.length ? { specificSubtotals } : {}),
      subtotalTop: xmlBool(a.subtotalTop, true),
      ...(a.showAll !== undefined ? { showAll: xmlBool(a.showAll, true) } : {}),
      ...(multipleItemSelection ? { multipleItemSelection } : {}),
      ...(items.hiddenCount > 0 ? { hiddenItemCount: items.hiddenCount } : {}),
      ...(items.identityOrder ? {} : { itemsReordered: true }),
      ...(items.itemsX.length ? { itemsX: [...items.itemsX] } : {}),
      ...(items.itemsHidden.some(Boolean) ? { itemsHidden: [...items.itemsHidden] } : {}),
      ...(formula !== undefined ? { formula } : {}),
    });
  }

  const rowBlock = parseFieldIndexes(xml, "rowFields");
  const colBlock = parseFieldIndexes(xml, "colFields");
  const pageBlock = parsePageFieldIndexes(xml);
  const byAxis = (axis: PivotFieldDetail["axis"]): number[] =>
    pivotFields.filter((f) => f.axis === axis).map((f) => f.index);
  const rowFieldIndexes = rowBlock.present ? rowBlock.indexes : byAxis("row");
  const colFieldIndexes = colBlock.present ? colBlock.indexes : byAxis("col");
  const pageFieldIndexes = pageBlock.present ? pageBlock.indexes : byAxis("page");
  const pageFieldItems = pageBlock.present
    ? pageBlock.items
    : pageFieldIndexes.map(() => null);
  const styleMatch = xml.match(/<pivotTableStyleInfo\b[^>]*\/?>/)?.[0];
  const styleInfo = styleMatch
    ? (() => {
        const a = attrs(styleMatch);
        return {
          ...(a.name !== undefined ? { name: xmlUnescape(a.name) } : {}),
          showRowHeaders: xmlBool(a.showRowHeaders, true),
          showColHeaders: xmlBool(a.showColHeaders, true),
          showRowStripes: xmlBool(a.showRowStripes, false),
          showColStripes: xmlBool(a.showColStripes, false),
          showLastColumn: xmlBool(a.showLastColumn, true),
        };
      })()
    : undefined;

  return {
    ...(root.name !== undefined ? { name: xmlUnescape(root.name) } : {}),
    ...(root.cacheId !== undefined ? { cacheId: root.cacheId } : {}),
    ...(root.dataCaption !== undefined ? { dataCaption: xmlUnescape(root.dataCaption) } : {}),
    ...(locationRef !== undefined ? { locationRef } : {}),
    ...(locationOffsets !== undefined ? { locationOffsets } : {}),
    rowGrandTotals: xmlBool(root.rowGrandTotals, true),
    colGrandTotals: xmlBool(root.colGrandTotals, true),
    layoutFlags,
    pivotFields,
    rowFieldIndexes,
    colFieldIndexes,
    pageFieldIndexes,
    pageFieldItems,
    dataFields: parseDataFields(xml),
    ...(styleInfo !== undefined ? { styleInfo } : {}),
  };
}

// ---------- 应用内重算支持判定 ----------

export type PivotRecalcIssueKind =
  | "groupedField"
  | "showDataAs"
  | "calculatedField"
  | "unsupportedAggregation"
  | "externalSource";

export interface PivotRecalcIssue {
  kind: PivotRecalcIssueKind;
  /** 相关字段名或值字段标题（能定位到就带） */
  field?: string;
  /** 原始值 / 公式 / 分组 token 等细节 */
  detail?: string;
  /** groupedField：分组类型 */
  groupKind?: PivotFieldGroupKind;
}

export interface PivotRecalcSupport {
  supported: boolean;
  /** 不支持的原因；supported=true 时为空数组 */
  reasons: PivotRecalcIssue[];
}

export interface ParsedPivotField {
  /** 源字段下标（cacheFields / pivotFields 共用） */
  index: number;
  name: string;
  axis?: "row" | "col" | "page" | "values";
  /** pivotField@compact，缺省 true */
  compact: boolean;
  /** pivotField@outline，缺省 true */
  outline: boolean;
  /** 分类汇总开关（defaultSubtotal 或具体 *Subtotal） */
  subtotals: boolean;
  /** 具体小计勾选（*Subtotal="1" 属性名；缺省空数组） */
  specificSubtotals?: string[];
  /** 小计在顶部（subtotalTop，缺省 true） */
  subtotalTop: boolean;
  /** pivotField@multipleItemSelectionAllowed（页字段多选） */
  multipleItemSelection?: boolean;
  /** <items> 里 h="1" 的条目数（缺省 0） */
  hiddenItemCount?: number;
  /** <item x> 序列非恒等序（手工排序 / 按值排序）时为 true；恒等序或缺 items 时省略 */
  itemsReordered?: boolean;
  /** <items> 的 x 序列（PV2-5 页字段选中项两层间接用；缺 items 时省略） */
  itemsX?: number[];
  /** 与 itemsX 对齐的 h="1" 隐藏标志（PV2-5；全 false 时省略） */
  itemsHidden?: boolean[];
  /** 字段带分组（日期 / 数值等） */
  grouped: boolean;
  groupKind?: PivotFieldGroupKind;
  /** 计算字段 */
  calculated: boolean;
  formula?: string;
}

export interface ParsedPivotValue {
  /** 源字段名（dataField@fld 解析得到） */
  field: string;
  /** 聚合方式；不支持应用内重算的 subtotal（product/stdDev/…）为 null */
  agg: PivotAgg | null;
  /** dataField@subtotal 原值，缺省 sum */
  rawSubtotal: string;
  /** 值字段标题（dataField@name），缺失为空串 */
  caption: string;
  /** 值显示方式（dataField@showDataAs），缺省 normal */
  showDataAs: string;
  baseField?: string;
  baseItem?: string;
}

export interface ParsedPivot {
  /** 透视表名称（pivotTableDefinition@name，缺失时回退部件名） */
  name: string;
  /** 宿主表名与左上角（与 PivotSpec.host 同语义） */
  hostSheet: string;
  hostSheetId?: string;
  host: PivotHostRef;
  /** location@ref（完整结果区）与三个偏移 */
  locationRef?: string;
  locationOffsets?: { firstHeaderRow: number; firstDataRow: number; firstDataCol: number };
  /** workbook <pivotCache> 的 cacheId */
  cacheId?: string;
  /** 源区域（与 PivotSpec.source 同语义；外部数据源时为空串） */
  source: PivotSourceRef;
  hasWorksheetSource: boolean;
  /** 缓存里的源字段名（顺序） */
  sourceFields: string[];
  /** 四区字段名（与 PivotSpec 的 filters / cols / rows / values 同语义、同顺序） */
  filters: string[];
  cols: string[];
  rows: string[];
  values: ParsedPivotValue[];
  /** 四区字段的详细描述（顺序同上面四个数组；值字段细节在 values 里） */
  filterFields: ParsedPivotField[];
  colFields: ParsedPivotField[];
  rowFields: ParsedPivotField[];
  /** 轴上的原始字段下标（保留值字段占位 -2；rows/cols 是去掉占位后的字段名。v2 判定表第 5 条用） */
  rowAxisIndexes: number[];
  colAxisIndexes: number[];
  /** 页字段选中项（<pageField item>；无选中为 null；与 filters 同序。v2 判定表第 11 条用） */
  pageFieldItems: (number | null)[];
  /** 各缓存字段的 sharedItems 值清单（与 sourceFields 同序；无清单为 undefined。PV2-5 页字段选中项解析用） */
  cacheSharedItems: (PivotSharedItemLite[] | undefined)[];
  /**
   * 计算字段（PV2-7，蓝本 §7.7）：带 cacheField@formula 的字段（下标在 cacheFields 空间里）。
   * 公式在受限求值器白名单内的不再进 recalc 原因，转换器（importedSpec）按它带进 spec.calcFields。
   */
  calcFields?: { index: number; name: string; formula: string }[];
  /** 每个 cacheField 的 sharedItems 项值（首现序，与 sourceFields 同序；PV2-6 差异档基准项解析用） */
  cacheFieldItems?: string[][];
  /** <pivotTableStyleInfo>（PV2-4 带回写用；缺失为 undefined） */
  styleInfo?: PivotTableStyleInfo;
  /** 布局标志（根 compact/compactData/outline/outlineData/indent） */
  layoutFlags: PivotLayoutFlags;
  /** 总计 / 分类汇总开关 */
  rowGrandTotals: boolean;
  colGrandTotals: boolean;
  /** 任一行 / 列字段开启分类汇总 */
  rowSubtotals: boolean;
  colSubtotals: boolean;
  /** 开启小计的行 / 列字段是否都在顶部（没有开启小计的字段时按 true） */
  rowSubtotalTop: boolean;
  colSubtotalTop: boolean;
  /** 应用内重算支持情况 */
  recalc: PivotRecalcSupport;
  /** 原始部件路径 */
  partPath?: string;
  dataCaption?: string;
}

const SUBTOTAL_TO_AGG: Record<string, PivotAgg> = {
  sum: "sum",
  count: "count",
  average: "avg",
  avg: "avg",
  max: "max",
  min: "min",
};

function buildParsedPivot(
  table: PivotTableDetail,
  cache: CacheDefDetail | null,
  ctx: { partPath?: string; hostSheet: string; hostSheetId?: string; fallbackName: string; cacheId?: string },
): ParsedPivot {
  const cacheFields = cache?.fields ?? [];
  const sourceFields = cache
    ? (cache.fieldNames.length ? cache.fieldNames : cacheFields.map((f) => f.name))
    : [];
  const fieldNameAt = (idx: number): string => {
    if (idx >= 0 && idx < sourceFields.length && sourceFields[idx]) return sourceFields[idx];
    const pf = table.pivotFields.find((f) => f.index === idx);
    if (pf?.name) return pf.name;
    if (idx >= 0 && idx < cacheFields.length && cacheFields[idx]?.name) return cacheFields[idx].name;
    return `#${idx + 1}`;
  };
  const pfAt = (idx: number): PivotFieldDetail | undefined => table.pivotFields.find((f) => f.index === idx);
  const describeField = (idx: number): ParsedPivotField => {
    const pf = pfAt(idx);
    const cf = idx >= 0 && idx < cacheFields.length ? cacheFields[idx] : undefined;
    const formula = cf?.formula ?? pf?.formula;
    return {
      index: idx,
      name: cf?.name || pf?.name || fieldNameAt(idx),
      ...(pf?.axis !== undefined ? { axis: pf.axis } : {}),
      compact: pf ? pf.compact : true,
      outline: pf ? pf.outline : true,
      subtotals: pf ? pf.subtotals : true,
      ...(pf?.specificSubtotals?.length ? { specificSubtotals: [...pf.specificSubtotals] } : {}),
      subtotalTop: pf ? pf.subtotalTop : true,
      ...(pf?.multipleItemSelection ? { multipleItemSelection: true } : {}),
      ...(pf?.hiddenItemCount ? { hiddenItemCount: pf.hiddenItemCount } : {}),
      ...(pf?.itemsReordered ? { itemsReordered: true } : {}),
      ...(pf?.itemsX?.length ? { itemsX: [...pf.itemsX] } : {}),
      ...(pf?.itemsHidden?.some(Boolean) ? { itemsHidden: [...pf.itemsHidden] } : {}),
      grouped: !!cf?.grouped,
      ...(cf?.groupKind !== undefined ? { groupKind: cf.groupKind } : {}),
      calculated: !!formula,
      ...(formula !== undefined ? { formula } : {}),
    };
  };
  const resolveZone = (indexes: number[]): ParsedPivotField[] => {
    const out: ParsedPivotField[] = [];
    const seen = new Set<number>();
    for (const idx of indexes) {
      if (idx < 0 || seen.has(idx)) continue;
      seen.add(idx);
      out.push(describeField(idx));
    }
    return out;
  };
  const rowFields = resolveZone(table.rowFieldIndexes);
  const colFields = resolveZone(table.colFieldIndexes);
  const filterFields = resolveZone(table.pageFieldIndexes);

  // PV2-7：带公式（cacheField@formula）的字段清单（计算字段；下标在 cacheFields 空间）
  const calcFields = cacheFields
    .map((cf, idx) => ({ cf, idx }))
    .filter((x) => !!x.cf.formula)
    .map((x) => ({
      index: x.idx,
      name: x.cf.name || fieldNameAt(x.idx),
      formula: String(x.cf.formula),
    }));

  const values: ParsedPivotValue[] = table.dataFields.map((df) => {
    const idx = df.fld !== undefined ? parseInt(df.fld, 10) : NaN;
    const field = Number.isInteger(idx) && idx >= 0 ? fieldNameAt(idx) : "";
    const rawSubtotal = df.subtotal || "sum";
    const agg = SUBTOTAL_TO_AGG[rawSubtotal.toLowerCase()] ?? null;
    return {
      field,
      agg,
      rawSubtotal,
      caption: df.name ?? "",
      showDataAs: df.showDataAs || "normal",
      ...(df.baseField !== undefined ? { baseField: df.baseField } : {}),
      ...(df.baseItem !== undefined ? { baseItem: df.baseItem } : {}),
    };
  });

  const issues: PivotRecalcIssue[] = [];
  const seenIssue = new Set<string>();
  const pushIssue = (issue: PivotRecalcIssue): void => {
    const key = `${issue.kind}|${issue.field ?? ""}|${issue.detail ?? ""}`;
    if (seenIssue.has(key)) return;
    seenIssue.add(key);
    issues.push(issue);
  };
  if (cache) {
    cacheFields.forEach((cf, idx) => {
      const name = cf.name || fieldNameAt(idx);
      // PV2-7 判定第 1 条放宽（蓝本 §7.7「importedSpec 放宽 calculatedField」）：
      // 公式在受限求值器白名单内的计算字段不再判只读（转换器带进 spec 逐行求值）；
      // 白名单外（聚合 / 文本函数等）维持既有口径并给原因。
      if (cf.formula && !isCalcFormulaSupported(cf.formula)) {
        pushIssue({ kind: "calculatedField", field: name, detail: cf.formula });
      }
      if (cf.grouped) {
        const detail = cf.groupBy ?? cf.groupKind ?? "grouped";
        pushIssue({
          kind: "groupedField",
          field: name,
          detail,
          ...(cf.groupKind !== undefined ? { groupKind: cf.groupKind } : {}),
        });
      }
    });
  }
  for (const pf of table.pivotFields) {
    if (pf.formula) {
      const name = pf.name || fieldNameAt(pf.index);
      pushIssue({ kind: "calculatedField", field: name, detail: pf.formula });
    }
  }
  for (const v of values) {
    const label = v.caption || v.field || "—";
    // PV2-6 放宽（蓝本 §4 联动效应）：常用五档（normal / percentOfTotal / percentOfRow /
    // percentOfCol / difference）应用内可算，不再报 issue；只有不支持档（percentDiff /
    // runTotal / index / parent 系等）仍报。difference 的基准可解性由 importedSpec 的转换判定补查。
    if (normalizeShowDataAs(v.showDataAs) === null) {
      pushIssue({ kind: "showDataAs", field: label, detail: v.showDataAs });
    }
    if (v.agg === null) {
      pushIssue({ kind: "unsupportedAggregation", field: label, detail: v.rawSubtotal });
    }
  }
  const source: PivotSourceRef = {
    sheet: cache?.sourceSheet ?? "",
    ref: cache?.sourceRef ?? "",
  };
  const hasWorksheetSource = !!cache?.hasWorksheetSource;
  if (!hasWorksheetSource || !source.sheet || !source.ref) {
    pushIssue({
      kind: "externalSource",
      ...(cache?.hasWorksheetSource ? { detail: "worksheetSource missing sheet/ref" } : {}),
    });
  }

  const locationRef = table.locationRef;
  const span = locationRef ? parseA1Span(locationRef) : null;
  const hostCell = span ? `${colLetter(span.col1)}${span.row1}` : "";
  const host: PivotHostRef = { sheet: ctx.hostSheet, cell: hostCell };
  const withSubtotals = rowFields.filter((f) => f.subtotals);
  const colWithSubtotals = colFields.filter((f) => f.subtotals);

  return {
    name: table.name || ctx.fallbackName,
    hostSheet: ctx.hostSheet,
    ...(ctx.hostSheetId ? { hostSheetId: ctx.hostSheetId } : {}),
    host,
    ...(locationRef !== undefined ? { locationRef } : {}),
    ...(table.locationOffsets !== undefined ? { locationOffsets: table.locationOffsets } : {}),
    cacheId: table.cacheId ?? ctx.cacheId ?? "",
    source,
    hasWorksheetSource,
    sourceFields,
    filters: filterFields.map((f) => f.name),
    cols: colFields.map((f) => f.name),
    rows: rowFields.map((f) => f.name),
    values,
    filterFields,
    colFields,
    rowFields,
    rowAxisIndexes: [...table.rowFieldIndexes],
    colAxisIndexes: [...table.colFieldIndexes],
    pageFieldItems: [...(table.pageFieldItems ?? [])],
    cacheSharedItems: sourceFields.map((_n, idx2) => {
      const cf = idx2 >= 0 && idx2 < cacheFields.length ? cacheFields[idx2] : undefined;
      return cf?.sharedItems ? [...cf.sharedItems] : undefined;
    }),
    ...(calcFields.length ? { calcFields: calcFields.map((c) => ({ ...c })) } : {}),
    ...(cacheFields.some((cf) => cf.sharedItemValues?.length) ? { cacheFieldItems: cacheFields.map((cf) => cf.sharedItemValues ?? []) } : {}),
    ...(table.styleInfo !== undefined ? { styleInfo: { ...table.styleInfo } } : {}),
    layoutFlags: table.layoutFlags,
    rowGrandTotals: table.rowGrandTotals,
    colGrandTotals: table.colGrandTotals,
    rowSubtotals: withSubtotals.length > 0,
    colSubtotals: colWithSubtotals.length > 0,
    rowSubtotalTop: withSubtotals.every((f) => f.subtotalTop),
    colSubtotalTop: colWithSubtotals.every((f) => f.subtotalTop),
    recalc: { supported: issues.length === 0, reasons: issues },
    ...(ctx.partPath !== undefined ? { partPath: ctx.partPath } : {}),
    ...(table.dataCaption !== undefined ? { dataCaption: table.dataCaption } : {}),
  };
}

// ---------- 从 __pivotRaw 部件解析（snapshot / pivot-list 共用入口） ----------

export interface PivotRawLike {
  parts?: Record<string, string>;
  relations?: { sheet: string; type?: string; target: string }[];
  workbookPivotCaches?: string;
  cacheRels?: { id?: string; type: string; target: string }[];
  sheetIds?: Record<string, string>;
  caches?: { cacheId: string; path: string; def?: CacheDefMeta }[];
  tables?: { name: string; path: string; cacheId: string; locationRef?: string; hostSheet: string; hostSheetId?: string }[];
}

function decodePartBase64(b64: string): string {
  try {
    if (typeof Buffer !== "undefined") return Buffer.from(b64, "base64").toString("utf8");
    if (typeof atob === "function") return decodeURIComponent(escape(atob(b64)));
  } catch { /* ignore */ }
  return "";
}

function findPartKey(parts: Record<string, string>, path: string): string | undefined {
  if (parts[path] !== undefined) return path;
  const lower = path.toLowerCase();
  return Object.keys(parts).find((k) => k.toLowerCase() === lower);
}

function readPartText(parts: Record<string, string>, path: string): string | undefined {
  const key = findPartKey(parts, path);
  if (!key) return undefined;
  return decodePartBase64(parts[key]);
}

/**
 * 纯函数：从 snapshot.__pivotRaw（或旧会话保存的 raw）解析每张透视表的结构。
 * 不改保存主链路；A 的 parseCacheDefinition / parsePivotTableDefinition 行为保持不变。
 */
export function parsePivotsFromRaw(raw: PivotRawLike | null | undefined): ParsedPivot[] {
  if (!raw || !raw.parts || typeof raw.parts !== "object") return [];
  const parts = raw.parts;
  const partKeys = Object.keys(parts);

  // 1) 缓存目录：优先 raw.caches；缺失时从部件 + workbook <pivotCaches> + cacheRels 反推
  interface CacheEntry { cacheId: string; path: string; detail: CacheDefDetail }
  const cacheList: CacheEntry[] = [];
  const addCache = (cacheId: string | undefined, path: string): CacheEntry | undefined => {
    const key = findPartKey(parts, path);
    if (!key) return undefined;
    const exist = cacheList.find((c) => c.path.toLowerCase() === key.toLowerCase());
    if (exist) {
      if (!exist.cacheId && cacheId) exist.cacheId = cacheId;
      return exist;
    }
    const entry: CacheEntry = {
      cacheId: cacheId ?? "",
      path: key,
      detail: parseCacheDefinitionDetail(decodePartBase64(parts[key] ?? "")),
    };
    cacheList.push(entry);
    return entry;
  };
  if (Array.isArray(raw.caches) && raw.caches.length) {
    for (const c of raw.caches) addCache(c.cacheId, c.path);
  }
  if (!cacheList.length) {
    const defKeys = partKeys.filter((k) => /^xl\/pivotCache\/pivotCacheDefinition[^/]*\.xml$/i.test(k));
    const wbEntries = raw.workbookPivotCaches ? parsePivotCaches(raw.workbookPivotCaches) : [];
    const relPaths = (raw.cacheRels ?? []).map((r) => {
      const t = (r.target ?? "").replace(/^\//, "");
      return t.startsWith("xl/") ? t : `xl/${t}`;
    });
    defKeys.forEach((p, i) => {
      const relIdx = relPaths.findIndex((rp) => rp.toLowerCase() === p.toLowerCase());
      const cacheId = (relIdx >= 0 ? wbEntries[relIdx]?.cacheId : undefined) ?? wbEntries[i]?.cacheId ?? String(i + 1);
      addCache(cacheId, p);
    });
  }
  const cacheByPath = new Map<string, CacheEntry>();
  const cacheById = new Map<string, CacheEntry>();
  for (const c of cacheList) {
    cacheByPath.set(c.path.toLowerCase(), c);
    if (c.cacheId && !cacheById.has(c.cacheId)) cacheById.set(c.cacheId, c);
  }

  // 2) 透视表清单：优先 raw.tables；缺失时按 relations 反推；再兜底扫部件
  interface TableEntry { name: string; path: string; hostSheet: string; hostSheetId?: string; cacheId?: string }
  const tableEntries: TableEntry[] = [];
  if (Array.isArray(raw.tables) && raw.tables.length) {
    for (const t of raw.tables) {
      const key = findPartKey(parts, t.path) ?? t.path;
      tableEntries.push({
        name: t.name ?? "",
        path: key,
        hostSheet: t.hostSheet ?? "",
        hostSheetId: t.hostSheetId ?? raw.sheetIds?.[t.hostSheet ?? ""],
        cacheId: t.cacheId,
      });
    }
  }
  if (!tableEntries.length && Array.isArray(raw.relations)) {
    for (const rel of raw.relations) {
      if (rel.type && !/\/pivotTable$/i.test(rel.type)) continue;
      if (!rel.target) continue;
      const resolved = resolveTarget("xl/worksheets/sheet.xml", rel.target);
      const key = findPartKey(parts, resolved);
      if (!key) continue;
      tableEntries.push({
        name: "",
        path: key,
        hostSheet: rel.sheet ?? "",
        hostSheetId: raw.sheetIds?.[rel.sheet ?? ""],
      });
    }
  }
  if (!tableEntries.length) {
    for (const k of partKeys) {
      if (/^xl\/pivotTables\/[^/]+\.xml$/i.test(k)) {
        tableEntries.push({ name: "", path: k, hostSheet: "" });
      }
    }
  }

  // 3) 逐张解析
  const out: ParsedPivot[] = [];
  for (const t of tableEntries) {
    const tableXml = decodePartBase64(parts[t.path] ?? "");
    if (!tableXml) continue;
    const table = parsePivotTableDetail(tableXml);

    // 缓存：先按透视表 rels 指向的部件，再按 cacheId 对 raw.caches
    let cache: CacheEntry | undefined;
    const relsText = readPartText(parts, relsPathFor(t.path));
    if (relsText) {
      for (const rel of parseRels(relsText)) {
        if (!/\/pivotCacheDefinition$/i.test(rel.type)) continue;
        const targetPath = resolveTarget(t.path, rel.target);
        const key = findPartKey(parts, targetPath);
        if (!key) continue;
        cache = cacheByPath.get(key.toLowerCase());
        if (!cache) {
          cache = {
            cacheId: table.cacheId ?? t.cacheId ?? "",
            path: key,
            detail: parseCacheDefinitionDetail(decodePartBase64(parts[key] ?? "")),
          };
          cacheByPath.set(key.toLowerCase(), cache);
          if (cache.cacheId && !cacheById.has(cache.cacheId)) cacheById.set(cache.cacheId, cache);
        }
        break;
      }
    }
    const cacheId = table.cacheId ?? t.cacheId ?? cache?.cacheId ?? "";
    if (!cache) {
      cache = (cacheId ? cacheById.get(cacheId) : undefined) ?? (t.cacheId ? cacheById.get(t.cacheId) : undefined);
    }

    // 宿主表：raw.tables 里没有时按 relations 匹配目标路径
    let hostSheet = t.hostSheet;
    let hostSheetId = t.hostSheetId;
    if (!hostSheet && Array.isArray(raw.relations)) {
      for (const rel of raw.relations) {
        if (rel.type && !/\/pivotTable$/i.test(rel.type)) continue;
        if (!rel.target) continue;
        const resolved = resolveTarget("xl/worksheets/sheet.xml", rel.target);
        const key = findPartKey(parts, resolved);
        if ((key ?? resolved).toLowerCase() === t.path.toLowerCase()) {
          hostSheet = rel.sheet ?? "";
          hostSheetId = raw.sheetIds?.[hostSheet];
          break;
        }
      }
    }
    const fallbackName = t.name || t.path.replace(/^.*\//, "").replace(/\.xml$/i, "");
    out.push(buildParsedPivot(table, cache?.detail ?? null, {
      partPath: t.path,
      hostSheet,
      hostSheetId,
      fallbackName,
      cacheId,
    }));
  }
  return out;
}

/** 从当前工作簿快照（snapshot.__pivotRaw）解析透视表结构。 */
export function parsePivotsFromSnapshot(snapshot: any): ParsedPivot[] {
  return parsePivotsFromRaw((snapshot?.__pivotRaw ?? null) as PivotRawLike | null);
}

// ---------- pivot-list（PB-5 数据来源；纯函数） ----------

export interface PivotListValue {
  field: string;
  agg: PivotAgg | null;
  rawSubtotal: string;
  caption: string;
}

export interface PivotListItem {
  name: string;
  hostSheet: string;
  hostCell: string;
  sourceSheet: string;
  sourceRef: string;
  filters: string[];
  cols: string[];
  rows: string[];
  values: PivotListValue[];
  recalc: PivotRecalcSupport;
}

/** 把解析结果转成 pivot-list 任务所需的对象（名称、宿主表、源区域、四区字段）。 */
export function buildPivotList(pivots: ParsedPivot[]): PivotListItem[] {
  return pivots.map((p) => ({
    name: p.name,
    hostSheet: p.host.sheet,
    hostCell: p.host.cell,
    sourceSheet: p.source.sheet,
    sourceRef: p.source.ref,
    filters: [...p.filters],
    cols: [...p.cols],
    rows: [...p.rows],
    values: p.values.map((v) => ({
      field: v.field,
      agg: v.agg,
      rawSubtotal: v.rawSubtotal,
      caption: v.caption,
    })),
    recalc: {
      supported: p.recalc.supported,
      reasons: p.recalc.reasons.map((r) => ({ ...r })),
    },
  }));
}

export function pivotListFromRaw(raw: PivotRawLike | null | undefined): PivotListItem[] {
  return buildPivotList(parsePivotsFromRaw(raw));
}

export function pivotListFromSnapshot(snapshot: any): PivotListItem[] {
  return buildPivotList(parsePivotsFromSnapshot(snapshot));
}
