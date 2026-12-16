// 透视保真计划（PA-1，规划 §4.2.1 / §4.2.3）：保存前算「哪些部件原样搬回、哪些要补丁、哪些剔除」。
// 纯函数、无副作用（保存报告的存取除外），不依赖浏览器接口，Node 测试能直接跑。
// 防御分支：跟随优先（表 id 跟随改名）、字段名指纹重定位兜底、实在定不了才剔除。
import { parseA1Span, colLetter, parseCacheDefinition, parsePivotCaches, parsePivotTableDefinition, patchWorksheetSource, setRootAttr, type CacheDefMeta } from "./parse";

/** 总开关：置 false 恢复「确认后剥离」的旧行为（规划 §4.6 回退）。 */
export const PIVOT_PRESERVE_ON_EDIT = true;

/* ---------- 元数据模型（extractPivotParts 在导入时填充） ---------- */

export interface PivotRaw {
  parts: Record<string, string>;                                  // 包路径 -> base64
  relations: { sheet: string; type: string; target: string }[];   // sheet rels 里的 pivotTable 关系（sheet = 导入时宿主表名）
  contentTypes: string[];                                         // pivot 部件的 Override 标签
  workbookPivotCaches?: string;                                   // workbook.xml 里的 <pivotCaches> 块
  cacheRel?: { type: string; target: string };                    // 兼容字段：第一个缓存关系（旧格式）
  cacheRels?: { id?: string; type: string; target: string }[];    // PA-1：workbook rels 里全部 pivotCacheDefinition 关系
  sheetIds?: Record<string, string>;                              // PA-1：导入时 表名 → 表 id（sheetN）
  caches?: PivotCacheMeta[];                                      // PA-1：每个缓存的元数据
  tables?: PivotTableMeta[];                                      // PA-1：每张透视表的元数据
}

export interface PivotCacheMeta {
  cacheId: string;
  path: string;                   // 包内路径
  def: CacheDefMeta;              // saveData / worksheetSource / 字段名
}

export interface PivotTableMeta {
  name: string;                   // pivotTableDefinition name（可能为空串）
  path: string;                   // 包内路径
  cacheId: string;
  locationRef?: string;
  hostSheet: string;              // 导入时的宿主表名
  hostSheetId?: string;           // 导入时的宿主表 id
}

/* ---------- 保真计划 ---------- */

export interface KeptTable {
  meta: PivotTableMeta;
  partPath: string;
  hostSheetName: string;          // 接到当前簿的哪张表（改名自动跟随）
}

export interface KeptCache {
  meta: PivotCacheMeta;
  partPath: string;
  sourceSheet?: string;           // 补丁后的 worksheetSource sheet（改名 / 重定位后）
  sourceRef?: string;             // 补丁后的 worksheetSource ref（重定位后）
  patchRefresh: boolean;          // 本次保存是否给它打 refreshOnLoad=1
}

export interface DroppedTable { name: string; reason: string; }

export interface PivotPlan {
  edited: boolean;
  keepTables: KeptTable[];
  keepCaches: KeptCache[];
  dropTables: DroppedTable[];
  patchRefreshOnLoad: boolean;
}

/* ---------- 保存报告（reattachPivotParts → App.tsx，规划 §4.2.6） ---------- */

export interface PivotSaveReport {
  selfCheckFailed?: string[];     // 整包自检不过的原因清单（全部剔除）
  droppedAll?: boolean;           // 没有任何可保留的透视表
}

let lastReport: PivotSaveReport | null = null;
export function setPivotSaveReport(r: PivotSaveReport | null): void { lastReport = r; }
export function consumePivotSaveReport(): PivotSaveReport | null { const r = lastReport; lastReport = null; return r; }

/* ---------- 快照侧的小工具 ---------- */

interface SheetLike { id?: string; name?: string; cellData?: Record<string, Record<string, any>>; }

function snapshotSheets(snapshot: any): SheetLike[] {
  const arr = Array.isArray(snapshot?.sheets) ? snapshot.sheets : Object.values(snapshot?.sheets ?? {});
  return arr.filter((s: any) => s && typeof s === "object");
}

/** 读 cellData（Univer 形状：{"0": {"0": {v: …}}}, 0 基）里一个格子的值；空白返回 undefined。 */
function cellValue(sd: SheetLike, row0: number, col0: number): string | number | undefined {
  const cell = sd.cellData?.[String(row0)]?.[String(col0)];
  if (!cell) return undefined;
  const v = cell.v;
  if (v === null || v === undefined || v === "") return undefined;
  if (typeof v === "object") return String((v as any).v ?? "");
  return v as string | number;
}

/** 指纹校验（§4.2.3 第 2 步）：ref 首行各列的值要等于字段名序列。 */
function fingerprintMatches(sd: SheetLike, ref: string | undefined, fieldNames: string[]): boolean {
  if (!ref || !fieldNames.length) return false;
  const span = parseA1Span(ref);
  if (!span) return false;
  for (let k = 0; k < fieldNames.length; k++) {
    const v = cellValue(sd, span.row1 - 1, span.col1 - 1 + k);
    if (v === undefined || String(v) !== fieldNames[k]) return false;
  }
  return true;
}

export interface FingerprintHit { sheetId: string; sheetName: string; row0: number; col0: number; }

/** 全簿扫描「一行里连续 n 个单元格等于字段名序列」的位置（§4.2.3 第 3 步）。 */
export function scanFieldNames(snapshot: any, fieldNames: string[]): FingerprintHit[] {
  const hits: FingerprintHit[] = [];
  if (!fieldNames.length) return hits;
  for (const sd of snapshotSheets(snapshot)) {
    const rows = sd.cellData ?? {};
    for (const rKey of Object.keys(rows)) {
      const row0 = Number(rKey);
      const cells = rows[rKey] ?? {};
      for (const cKey of Object.keys(cells)) {
        const col0 = Number(cKey);
        let ok = true;
        for (let k = 0; k < fieldNames.length; k++) {
          const v = cellValue(sd, row0, col0 + k);
          if (v === undefined || String(v) !== fieldNames[k]) { ok = false; break; }
        }
        if (ok) hits.push({ sheetId: String(sd.id ?? ""), sheetName: String(sd.name ?? ""), row0, col0 });
      }
    }
  }
  return hits;
}

/** 把源区域平移到新的锚点（行列跨度不变）。 */
function shiftRef(ref: string, row0: number, col0: number): string | undefined {
  const span = parseA1Span(ref);
  if (!span) return undefined;
  const rows = span.row2 - span.row1 + 1, cols = span.col2 - span.col1 + 1;
  return `${colLetter(col0 + 1)}${row0 + 1}:${colLetter(col0 + cols)}${row0 + rows}`;
}

/* ---------- 旧格式兜底：从 raw 的 base64 部件里现场解析元数据 ---------- */

export function base64Decode(b64: string): string {
  if (typeof Buffer !== "undefined") return Buffer.from(b64, "base64").toString("utf8");
  if (typeof atob === "function") return decodeURIComponent(escape(atob(b64)));
  return "";
}

/**
 * 旧会话恢复的 raw（本功能上线前导入的文件）没有 caches / tables 元数据：从 parts 现场解析。
 * cacheId 用 workbook <pivotCaches> 的条目序 ↔ workbook rels 里 pivotCacheDefinition 关系的序对上。
 */
export function deriveMetaFromRaw(raw: PivotRaw): { caches: PivotCacheMeta[]; tables: PivotTableMeta[] } {
  const caches: PivotCacheMeta[] = [];
  const tables: PivotTableMeta[] = [];
  const rels = raw.cacheRels ?? (raw.cacheRel ? [{ type: raw.cacheRel.type, target: raw.cacheRel.target }] : []);
  const relPaths = rels.map((r) => {
    const t = r.target.replace(/^\//, "");
    return t.startsWith("xl/") ? t : `xl/${t}`;
  });
  const entries = raw.workbookPivotCaches ? parsePivotCaches(raw.workbookPivotCaches) : [];
  const defPaths = Object.keys(raw.parts).filter((p) => /^xl\/pivotCache\/pivotCacheDefinition[^/]*\.xml$/i.test(p));
  defPaths.forEach((p, i) => {
    const lower = p.toLowerCase();
    const relIdx = relPaths.findIndex((rp) => rp.toLowerCase() === lower);
    // cacheId：优先按 rels 序号 ↔ <pivotCaches> 序号对上；对不上时用条目序兜底
    const cacheId = (relIdx >= 0 ? entries[relIdx]?.cacheId : undefined) ?? entries[i]?.cacheId ?? String(i + 1);
    caches.push({ cacheId, path: p, def: parseCacheDefinition(base64Decode(raw.parts[p])) });
  });
  for (const rel of raw.relations) {
    const t = rel.target.replace(/^\//, "");
    const p = t.startsWith("xl/") ? t : `xl/pivotTables/${t}`;
    const partKey = Object.keys(raw.parts).find((k) => k.toLowerCase() === p.toLowerCase());
    const def = partKey ? parsePivotTableDefinition(base64Decode(raw.parts[partKey])) : {};
    tables.push({
      name: def.name ?? "",
      path: partKey ?? p,
      cacheId: def.cacheId ?? "",
      locationRef: def.locationRef,
      hostSheet: rel.sheet,
      hostSheetId: raw.sheetIds?.[rel.sheet],
    });
  }
  return { caches, tables };
}

/* ---------- 保真计划主函数 ---------- */

/**
 * 纯函数：算出本次保存的透视保真计划（规划 §4.2.3 的七步）。
 * @param snapshot 当前快照（sheets 带 id / name / cellData）
 * @param raw      导入时提取的 pivot 元数据
 * @param opts.edited 文档自上次保存以来是否编辑过
 */
export function planPivotPreservation(snapshot: any, raw: PivotRaw, opts: { edited: boolean }): PivotPlan {
  const empty: PivotPlan = { edited: opts.edited, keepTables: [], keepCaches: [], dropTables: [], patchRefreshOnLoad: false };
  if (!raw?.parts || !Object.keys(raw.parts).length) return empty;
  const patchRefresh = opts.edited && PIVOT_PRESERVE_ON_EDIT;

  const derived = raw.tables?.length || raw.caches?.length
    ? { tables: raw.tables!, caches: raw.caches! }
    : deriveMetaFromRaw(raw);
  const sheetIds: Record<string, string> = raw.sheetIds ?? {};

  const sheets = snapshotSheets(snapshot);
  const byId = new Map<string, SheetLike>();
  const byName = new Map<string, SheetLike>();
  for (const sd of sheets) {
    if (sd.id !== undefined) byId.set(String(sd.id), sd);
    if (sd.name !== undefined) byName.set(String(sd.name), sd);
  }

  // 「表名 → 表 id」跟随：导入时的 id 在当前簿里找到就叫新名字（§4.2.3 第 1 步）
  const resolveSheet = (origName: string, origId?: string): { sd: SheetLike; name: string } | null => {
    if (origId) {
      const hit = byId.get(origId);
      if (hit?.name) return { sd: hit, name: String(hit.name) };
    }
    const byOrig = byName.get(origName);
    if (byOrig) return { sd: byOrig, name: origName };
    return null;
  };

  const keepTables: KeptTable[] = [];
  const dropTables: DroppedTable[] = [];

  for (const meta of derived.tables) {
    // 1. 宿主表：按 id、再按原名
    const host = resolveSheet(meta.hostSheet, meta.hostSheetId ?? sheetIds[meta.hostSheet]);
    if (!host) {
      dropTables.push({ name: meta.name || meta.path, reason: "宿主表已删除" });
      continue;
    }
    // 4. 引用完整性：cacheId 必须能对应到一个已知缓存
    const cache = derived.caches.find((c) => c.cacheId === meta.cacheId);
    if (!cache) {
      dropTables.push({ name: meta.name || meta.path, reason: `引用的缓存 cacheId=${meta.cacheId || "（空）"} 在簿里找不到` });
      continue;
    }
    keepTables.push({ meta, partPath: meta.path, hostSheetName: host.name });
  }

  // 2/3. 源表：按 id、再按原名；指纹不符或源表不在 → 全簿唯一匹配重定位；否则剔除引用这个缓存的透视表
  const cacheRefs = new Map<string, { sourceSheet?: string; sourceRef?: string }>();
  for (const cache of derived.caches) {
    const def = cache.def;
    if (!def.hasWorksheetSource || !def.sourceSheet) {
      // 外部数据源：保持原样回注、不打补丁（§4.1 已知限制）
      cacheRefs.set(cache.cacheId, {});
      continue;
    }
    const src = resolveSheet(def.sourceSheet, sheetIds[def.sourceSheet]);
    let sheetName = src?.name;
    let ref = def.sourceRef;
    let ok = !!src && fingerprintMatches(src.sd, ref, def.fieldNames);
    if (!ok) {
      const hits = scanFieldNames(snapshot, def.fieldNames);
      if (hits.length === 1) {
        const h = hits[0];
        sheetName = h.sheetName;
        ref = shiftRef(ref ?? `A1:${colLetter(def.fieldNames.length)}1`, h.row0, h.col0);
        ok = !!ref;
      }
    }
    if (!ok) {
      const reason = src ? "源表表头与字段名指纹不符，且全簿无法唯一定位" : "源表已删除，且全簿无法唯一定位";
      for (let i = keepTables.length - 1; i >= 0; i--) {
        if (keepTables[i].meta.cacheId === cache.cacheId) {
          dropTables.push({ name: keepTables[i].meta.name || keepTables[i].partPath, reason });
          keepTables.splice(i, 1);
        }
      }
      continue;
    }
    cacheRefs.set(cache.cacheId, { sourceSheet: sheetName, sourceRef: ref });
  }

  // 5. 级联清理在重建接线时天然完成：只搬回被保留透视表引用的缓存
  const usedCacheIds = new Set(keepTables.map((t) => t.meta.cacheId));
  const keepCaches: KeptCache[] = [];
  for (const cache of derived.caches) {
    if (!usedCacheIds.has(cache.cacheId)) continue;
    const refs = cacheRefs.get(cache.cacheId) ?? {};
    keepCaches.push({
      meta: cache,
      partPath: cache.path,
      sourceSheet: refs.sourceSheet,
      sourceRef: refs.sourceRef,
      patchRefresh: patchRefresh && cache.def.hasWorksheetSource,
    });
  }

  return { edited: opts.edited, keepTables, keepCaches, dropTables, patchRefreshOnLoad: patchRefresh };
}

/* ---------- App 决策函数（规划 §4.2.1：决策下沉，App.tsx 只做分发） ---------- */

export interface PreservationDecision {
  preserve: boolean;          // 保存快照是否带 __pivotRaw
  edited: boolean;
  needsConfirm: boolean;      // 有透视要被剔除 → 手动保存先确认，自动保存跳过
  dropReasons: string[];      // 「表名：原因」清单（确认框用）
  keptCount: number;
  keptSheets: string[];       // 保留透视表的宿主表（当前名）
  plan: PivotPlan | null;
}

/** doc 形状的窄接口（App 的 Doc 的子集），便于 Node 测试。 */
export interface DocLike { pivotRaw?: any; pivotCount?: number; snapshot?: any; }

/**
 * 保存前的透视保留决策（规划 §4.2.1：决策下沉，App.tsx 只做分发）。
 * rawOverride（PV2-4，蓝本 §3.4）：导入表改档时传 dropReplacedImportedTables 摘过旧表的新 raw——
 * 计划在「摘旧后」的集合上算，确认框就不会把被替换的旧表算进剔除清单；缺省仍用 doc.pivotRaw。
 */
export function decidePivotPreservation(doc: DocLike, snapshot: any, edited: boolean, rawOverride?: PivotRaw | null): PreservationDecision {
  const raw = (rawOverride !== undefined ? rawOverride : doc.pivotRaw) as PivotRaw | undefined;
  const count = Number(doc.pivotCount ?? doc.snapshot?.__pivots?.count ?? 0);
  if (!count) return { preserve: false, edited, needsConfirm: false, dropReasons: [], keptCount: 0, keptSheets: [], plan: null };
  if (!raw) {
    return { preserve: false, edited, needsConfirm: true, dropReasons: ["透视表定义与缓存无法保留（未提取到原始部件）"], keptCount: 0, keptSheets: [], plan: null };
  }
  const plan = planPivotPreservation(snapshot, raw, { edited });
  // 总开关回退（规划 §4.6）：编辑后恢复「确认后剥离」的旧行为
  if (edited && !PIVOT_PRESERVE_ON_EDIT) {
    const derived = raw.tables?.length || raw.caches?.length ? { tables: raw.tables!, caches: raw.caches! } : deriveMetaFromRaw(raw);
    const names = derived.tables.map((t) => `${t.name || t.path}：编辑后不保留透视定义与缓存`);
    const dropReasons = names.length ? names : ["编辑后不保留透视定义与缓存"];
    return { preserve: false, edited, needsConfirm: true, dropReasons, keptCount: 0, keptSheets: [], plan };
  }
  return {
    preserve: true,
    edited,
    needsConfirm: plan.dropTables.length > 0,
    dropReasons: plan.dropTables.map((d) => `${d.name}：${d.reason}`),
    keptCount: plan.keepTables.length,
    keptSheets: [...new Set(plan.keepTables.map((t) => t.hostSheetName))],
    plan,
  };
}

/* ---------- 保存后的粘性状态（规划 §4.2.1：用打过补丁的部件替换内存里的 pivotRaw） ---------- */

function b64encodeUtf8(s: string): string {
  if (typeof Buffer !== "undefined") return Buffer.from(s, "utf8").toString("base64");
  return btoa(unescape(encodeURIComponent(s)));
}

/**
 * 按计划对内存里的 raw 打补丁并收缩到保留项：
 * - 保留的缓存定义：refreshOnLoad=1 / worksheetSource 改名 / 重定位补丁（按计划）
 * - 剔除项的部件、关系、Override、<pivotCaches> 条目全部拿掉 —— 下一次保存不再重复报剔除、不再重复弹确认
 */
export function patchPivotRaw(raw: PivotRaw, plan: PivotPlan): PivotRaw {
  const keptTablePaths = new Set(plan.keepTables.map((t) => t.partPath.toLowerCase()));
  const keptCachePaths = new Set(plan.keepCaches.map((c) => c.partPath.toLowerCase()));
  const parts: Record<string, string> = {};
  for (const [p, b64] of Object.entries(raw.parts)) {
    const lower = p.toLowerCase();
    const base = lower
      .replace(/^xl\/pivottables\/_rels\//, "xl/pivottables/")
      .replace(/^xl\/pivotcache\/_rels\//, "xl/pivotcache/")
      .replace(/\.rels$/, "");
    let keep: boolean;
    let isCache = false;
    if (/^xl\/pivottables\//.test(lower)) {
      keep = keptTablePaths.has(base);
    } else if (/^xl\/pivotcache\/pivotcachedefinition[^/]*\.xml$/.test(lower) || /^xl\/pivotcache\/_rels\//.test(lower)) {
      keep = keptCachePaths.has(base);
      isCache = /^xl\/pivotcache\/pivotcachedefinition[^/]*\.xml$/.test(lower);
    } else if (/^xl\/pivotcache\/pivotcacherecords[^/]*\.xml$/.test(lower)) {
      // records 由保留缓存的 .rels 引用：同号配套（recordsN ↔ definitionN）
      const n = lower.match(/pivotcacherecords([^/]*?)\.xml$/)?.[1] ?? "";
      keep = [...keptCachePaths].some((c) => c.includes(`pivotcachedefinition${n}`));
    } else {
      keep = false;
    }
    if (!keep) continue;
    if (isCache) {
      // worksheetSource 改名 / 重定位即使未编辑也要同步（表 id 跟随的结果要写进部件）；refreshOnLoad 只在 edited 时打
      const kc = plan.keepCaches.find((c) => c.partPath.toLowerCase() === base);
      const needSheetPatch = kc?.sourceSheet !== undefined || kc?.sourceRef !== undefined;
      if (plan.patchRefreshOnLoad || needSheetPatch) {
        let xml = base64Decode(b64);
        if (plan.patchRefreshOnLoad) xml = setRootAttr(xml, "pivotCacheDefinition", "refreshOnLoad", "1");
        if (needSheetPatch) xml = patchWorksheetSource(xml, { sheet: kc?.sourceSheet, ref: kc?.sourceRef });
        parts[p] = b64encodeUtf8(xml);
        continue;
      }
    }
    parts[p] = b64;
  }
  const relations = raw.relations.filter((r) => {
    const t = r.target.replace(/^\//, "");
    const p = (t.startsWith("xl/") ? t : `xl/pivotTables/${t}`).toLowerCase();
    return keptTablePaths.has(p);
  });
  const contentTypes = raw.contentTypes.filter((tag) => {
    const part = (tag.match(/PartName="([^"]+)"/)?.[1] ?? "").replace(/^\//, "").toLowerCase();
    return keptTablePaths.has(part) || keptCachePaths.has(part);
  });
  const cachesBlock = raw.workbookPivotCaches
    ? raw.workbookPivotCaches.replace(/<pivotCache\b[^>]*\/?>/g, (tag) => {
        const id = tag.match(/\bcacheId="([^"]*)"/)?.[1] ?? "";
        return plan.keepCaches.some((c) => c.meta.cacheId === id) ? tag : "";
      })
    : undefined;
  const cacheRels = raw.cacheRels?.filter((r) => {
    const t = r.target.replace(/^\//, "");
    const p = (t.startsWith("xl/") ? t : `xl/${t}`).toLowerCase();
    return keptCachePaths.has(p);
  });
  const caches = raw.caches?.filter((c) => keptCachePaths.has(c.path.toLowerCase()));
  const tables = raw.tables?.filter((t) => keptTablePaths.has(t.path.toLowerCase()));
  return {
    ...raw,
    parts,
    relations,
    contentTypes,
    workbookPivotCaches: cachesBlock && /<pivotCache\b/.test(cachesBlock) ? cachesBlock : undefined,
    cacheRels,
    caches,
    tables,
  };
}
