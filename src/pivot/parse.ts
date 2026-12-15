// 透视 OOXML 部件的轻量解析（PA-1，规划 §4.2.3）。
// 只做属性与单元素的正则提取，不引入 XML 解析依赖（与 convert.ts 现有做法一致），
// 所以这些函数在 Node 测试里能直接跑。纯函数、无副作用。
// PB-2（只读视图）会在此基础上补齐结构解析。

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
  fieldNames: string[];        // cacheField name 序列（字段名指纹）
}

/** 解析 pivotCacheDefinition：根属性 + worksheetSource + 字段名序列。 */
export function parseCacheDefinition(xml: string): CacheDefMeta {
  const root = attrs(xml.match(/<pivotCacheDefinition\b[^>]*>/)?.[0] ?? "");
  const wsTag = xml.match(/<worksheetSource\b[^>]*\/?>/)?.[0] ?? "";
  const wsAttrs = wsTag ? attrs(wsTag) : {};
  const fieldNames: string[] = [];
  for (const m of xml.matchAll(/<cacheField\b[^>]*\bname="([^"]*)"[^>]*\/?>/g)) fieldNames.push(xmlUnescape(m[1]));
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
