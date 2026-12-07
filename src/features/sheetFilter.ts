/**
 * 筛选的保存与还原（2026-12-03 用户报：设了筛选条件、保存后用 WPS 打开条件全没了）。
 *
 * 根因：SheetPi 的筛选是 Univer 引擎内存里的 FilterUnit，`wb.save()` 导出的工作表快照里没有筛选模块
 * （既没有范围也没有条件）。保存时只写了导入 xlsx 时读进来的 `sd.autoFilter`，用户新建的筛选从不写进去——
 * 不只是 WPS，用 Excel 打开、甚至 SheetPi 自己重新打开都会丢。
 *
 * 修：保存前把每张表引擎里的筛选序列化成 OOXML 的 autoFilter 形状写进快照（转换层原样写进 xlsx）；
 * 打开 / 切回标签时按快照把筛选还原到引擎。序列化 / 反序列化是纯函数，有单测。
 */

/** OOXML autoFilter 的形状（和 exceljs 的 ws.autoFilter 一致，转换层原样写进 xlsx） */
export interface AutoFilterModel {
  ref: string;
  filterColumn?: FilterColumnModel[];
  /** 被筛掉的行号（0 起）。写进 xlsx 时这些行标 hidden="1"，Excel / WPS 打开就是筛选后的样子 */
  hiddenRows?: number[];
}
export interface FilterColumnModel {
  colId: number;
  filters?: { filter?: string[]; blank?: boolean };
  /** OOXML 的 <customFilters>（数字 / 日期等条件筛选），和 Univer 的 ICustomFilters 字段一一对应 */
  customFilters?: CustomFiltersModel;
}
export interface CustomFiltersModel {
  /** true = 各条件之间是 and；缺省 = or（OOXML 未写 and 属性时也是 or） */
  and?: boolean;
  customFilters: { operator?: string; val: string | number }[];
}

/** A1 列号 → 字母（0 → A，25 → Z，26 → AA） */
export function colName(c: number): string {
  let s = ""; c += 1;
  while (c > 0) { s = String.fromCharCode(65 + ((c - 1) % 26)) + s; c = Math.floor((c - 1) / 26); }
  return s;
}
export function refA1(r1: number, c1: number, r2: number, c2: number): string {
  return `${colName(c1)}${r1 + 1}:${colName(c2)}${r2 + 1}`;
}

/** 引擎支持的自定义条件运算符（与 OOXML 同名；between 在 OOXML 里是两个带 and 的条件，不是一个 operator） */
const CUSTOM_OPERATORS = new Set(["equal", "notEqual", "greaterThan", "greaterThanOrEqual", "lessThan", "lessThanOrEqual"]);

/** 引擎里某一列的条件 → OOXML filterColumn；没有条件返回 null */
export function toFilterColumn(colId: number, criteria: any): FilterColumnModel | null {
  if (!criteria) return null;
  const f = criteria.filters ?? criteria;
  const values = Array.isArray(f?.filters) ? f.filters.map(String) : [];
  const blank = !!f?.blank;
  // 引擎优先用值筛选（FilterColumn._filterBy 的判断顺序），和这里保持一致
  if (values.length || blank) {
    const out: FilterColumnModel = { colId, filters: {} };
    if (values.length) out.filters!.filter = values;
    if (blank) out.filters!.blank = true;
    return out;
  }
  const cf = criteria.customFilters;
  const list = Array.isArray(cf?.customFilters)
    ? cf.customFilters
        .filter((c: any) => c && c.val !== undefined && c.val !== null)
        .slice(0, 2)
        // 只写 OOXML 认识的运算符；引擎里其他写法（如 textMatch）缺省按 equal 处理，不能把未知值写进 XML
        .map((c: any) => ({ ...(c.operator && CUSTOM_OPERATORS.has(String(c.operator)) ? { operator: String(c.operator) } : {}), val: typeof c.val === "number" ? c.val : String(c.val) }))
    : [];
  if (!list.length) return null;
  return { colId, customFilters: { ...(cf.and ? { and: true } : {}), customFilters: list } };
}

/**
 * 把引擎里一张表的筛选变成 OOXML autoFilter。
 * filter：Univer FilterUnit（getRange / getColumnFilterCriteria）；rangeBounds：筛选范围的 {r1,c1,r2,c2}。
 * 没有筛选返回 null；只有筛选按钮、没有条件时也返回带 ref 的模型（否则导入时的旧条件谁都不覆盖）。
 * colorFilters（按颜色筛选）在 OOXML 里没有对应写法，这里不序列化，重新打开后会退化成无条件筛选。
 */
export function serializeFilter(
  filter: any,
  rangeBounds: { r1: number; c1: number; r2: number; c2: number } | null,
  filteredOutRows: number[] = [],
): AutoFilterModel | null {
  if (!filter || !rangeBounds) return null;
  const { r1, c1, r2, c2 } = rangeBounds;
  const cols: FilterColumnModel[] = [];
  // getColumnFilterCriteria / setColumnFilterCriteria 用的是工作表绝对列号，不是相对筛选范围的偏移
  // （2026-12-04 修：原来按 0..width-1 读，筛选范围从 D 列开始时条件在列 3，根本读不到，保存出来就没有条件）
  for (let i = c1; i <= c2; i++) {
    let crit: any = null;
    try { crit = filter.getColumnFilterCriteria?.(i); } catch { crit = null; }
    const fc = toFilterColumn(i, crit);
    if (fc) { fc.colId = i - c1; cols.push(fc); }   // OOXML 的 filterColumn.colId 是相对筛选范围左边界的偏移
  }
  const hidden = [...new Set(filteredOutRows.map(Number).filter((r) => Number.isInteger(r) && r >= 0))].sort((a, b) => a - b);
  const model: AutoFilterModel = { ref: refA1(r1, c1, r2, c2) };
  if (cols.length) model.filterColumn = cols;
  if (hidden.length) model.hiddenRows = hidden;
  return model;
}

/** OOXML autoFilter → 引擎的逐列条件 [{colId, criteria}]（给 setColumnFilterCriteria 用） */
export function deserializeFilter(af: any): { colId: number; criteria: any }[] {
  const out: { colId: number; criteria: any }[] = [];
  const cols: any[] = Array.isArray(af?.filterColumn) ? af.filterColumn : [];
  for (const fc of cols) {
    if (!fc || fc.colId == null) continue;
    const values = Array.isArray(fc?.filters?.filter) ? fc.filters.filter.map(String) : [];
    const blank = !!fc?.filters?.blank;
    if (values.length || blank) {
      out.push({ colId: Number(fc.colId), criteria: { colId: Number(fc.colId), filters: { filters: values, blank } } });
      continue;
    }
    const list = Array.isArray(fc?.customFilters?.customFilters)
      ? fc.customFilters.customFilters.filter((c: any) => c && c.val !== undefined && c.val !== null).slice(0, 2)
      : [];
    if (!list.length) continue;
    out.push({
      colId: Number(fc.colId),
      // ICustomFilters.and 用 BooleanNumber 1 表示 and；缺省为 or
      criteria: { colId: Number(fc.colId), customFilters: { ...(fc.customFilters.and ? { and: 1 } : {}), customFilters: list } },
    });
  }
  return out;
}

/**
 * 保存前调用：把引擎里每张表的筛选写进快照（sheet.autoFilter，OOXML 形状）。
 * api：Univer 的 FacadeAPI；snap：wb.save() 的结果（会被原地修改）。
 * 引擎里没有筛选 → 清掉 sd.autoFilter（否则用户删掉的筛选条件会在保存后又被写回 xlsx）。
 * 引擎里有筛选 → 用引擎状态覆盖；只有筛选按钮没有条件时也写 ref。
 * 读不到筛选状态（facade 不支持）时保守不动。
 */
export function captureSheetFilters(api: any, snap: any): number {
  if (!api || !snap) return 0;
  const wb = api.getActiveWorkbook?.();
  if (!wb) return 0;
  const sheets: any[] = Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets ?? {});
  const byId = new Map<string, any>();
  for (const sd of sheets) if (sd?.id != null) byId.set(String(sd.id), sd);
  let n = 0;
  try {
    const live = wb.getSheets?.() ?? [];
    for (const sh of live) {
      const sd = byId.get(String(sh.getSheetId?.() ?? ""));
      if (!sd) continue;
      let filter: any = null;
      let readable = typeof sh.getFilter === "function";
      if (readable) { try { filter = sh.getFilter() ?? null; } catch { readable = false; } }
      if (readable && !filter) {
        // 引擎里没有筛选：把导入时留下 / 上次保存留下的条件清掉
        if (sd.autoFilter !== undefined) { delete sd.autoFilter; n++; }
        if (sd.__autoFilterRaw !== undefined) delete sd.__autoFilterRaw;
        continue;
      }
      if (!filter) continue;
      // 范围：FilterUnit.getRange() 返回带循环引用的对象，用 getRange().getA1Notation() 取
      let bounds: any = null;
      try {
        const rg: any = filter.getRange?.();
        bounds = { r1: rg.getRow?.(), c1: rg.getColumn?.(), r2: rg.getLastRow?.(), c2: rg.getLastColumn?.() };
      } catch { bounds = null; }
      if (!bounds || [bounds.r1, bounds.c1, bounds.r2, bounds.c2].some((v: any) => typeof v !== "number")) continue;

      // 条件里的 colId 是相对筛选范围起点（0 = 范围第一列），所以按宽度遍历
      let filteredOut: number[] = [];
      try { filteredOut = filter.getFilteredOutRows?.() ?? []; } catch { filteredOut = []; }
      const af = serializeFilter(filter, bounds, filteredOut);
      if (!af) continue;
      sd.autoFilter = af; n++;
      if (sd.__autoFilterRaw !== undefined) delete sd.__autoFilterRaw;
    }
  } catch { /* 引擎未就绪时静默 */ }
  return n;
}

/**
 * 打开 / 切回标签后调用：按快照把筛选还原到引擎（createWorkbook 不会还原筛选）。
 * 返回还原的表数。还原失败不影响文档打开。
 */
export function restoreSheetFilters(api: any, snap: any): number {
  if (!api || !snap) return 0;
  const wb = api.getActiveWorkbook?.();
  if (!wb) return 0;
  const sheets: any[] = Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets ?? {});
  let n = 0;
  for (const sd of sheets) {
    const af = sd?.autoFilter;
    if (!af || !af.ref) continue;
    const sid = sd.id != null ? String(sd.id) : null;
    let sh: any = null;
    try { sh = (wb.getSheets?.() ?? []).find((s: any) => String(s.getSheetId?.()) === sid) ?? null; } catch { sh = null; }
    if (!sh) continue;
    const m = String(af.ref).match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
    if (!m) continue;
    const c1 = colNum(m[1]), r1 = Number(m[2]) - 1, c2 = colNum(m[3]), r2 = Number(m[4]) - 1;
    const cols = deserializeFilter(af);
    try {
      const rng = sh.getRange(r1, c1, r2 - r1 + 1, c2 - c1 + 1);
      const filter = rng.createFilter?.() ?? sh.getFilter?.();
      if (!filter) continue;
      for (const { colId, criteria } of cols) {
        // 快照 / xlsx 里的 colId 是相对筛选范围的偏移；setColumnFilterCriteria 要绝对列号
        const abs = colId + c1;
        try { filter.setColumnFilterCriteria?.(abs, { ...criteria, colId: abs }); } catch { /* 单列失败不影响其他列 */ }
      }
      // 只有筛选按钮、没有条件时也要建出筛选（ref 要能在 Excel 里看到下拉箭头）
      n++;
    } catch { /* 还原失败不影响打开 */ }
  }
  return n;
}

function colNum(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const decodeXml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d))).replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/&amp;/g, "&");

/**
 * 从工作表 XML 里解析 autoFilter（exceljs 读 xlsx 时只解析 ref，filterColumn 会被丢掉，所以自己解析）。
 * 返回 OOXML 形状的模型；没有筛选返回 null。hiddenRows 取自 sheetData 里 hidden="1" 的行
 * （只在有 filterColumn 时才收集——手动隐藏的行在没有筛选条件时不算被筛掉）。
 */
export function parseAutoFilterXml(sheetXml: string): AutoFilterModel | null {
  const m = sheetXml.match(/<autoFilter\b([^>]*?)(\/>|>([\s\S]*?)<\/autoFilter>)/);
  if (!m) return null;
  const ref = (m[1].match(/\bref="([^"]+)"/) || [])[1];
  if (!ref) return null;
  const inner = m[3] ?? "";
  const filterColumn: FilterColumnModel[] = [];
  for (const fc of inner.matchAll(/<filterColumn\b([^>]*)>([\s\S]*?)<\/filterColumn>/g)) {
    const colId = Number((fc[1].match(/\bcolId="(\d+)"/) || [])[1]);
    if (!Number.isInteger(colId)) continue;
    const body = fc[2];
    const fm = body.match(/<filters\b([^>]*)>([\s\S]*?)<\/filters>/) ?? body.match(/<filters\b([^>]*)\/>/);
    const entry: FilterColumnModel = { colId };
    if (fm) {
      entry.filters = {};
      const blank = /\bblank="1"/.test(fm[1] ?? "");
      const vals = [...(fm[2] ?? "").matchAll(/<filter\b[^>]*\bval="([^"]*)"/g)].map((x) => decodeXml(x[1]));
      if (vals.length) entry.filters.filter = vals;
      if (blank) entry.filters.blank = true;
    }
    const cm = body.match(/<customFilters\b([^>]*)>([\s\S]*?)<\/customFilters>/);
    if (cm) {
      const list = [...cm[2].matchAll(/<customFilter\b([^>]*?)(\/>|>[\s\S]*?<\/customFilter>)/g)].map((x) => {
        const operator = (x[1].match(/\boperator="([^"]+)"/) || [])[1];
        const val = (x[1].match(/\bval="([^"]*)"/) || [])[1];
        if (val === undefined) return null;
        const op = operator && CUSTOM_OPERATORS.has(operator) ? { operator } : {};
        return { ...op, val: decodeXml(val) };
      }).filter(Boolean).slice(0, 2) as { operator?: string; val: string }[];
      if (list.length) entry.customFilters = { ...(/\band="(1|true)"/.test(cm[1] ?? "") ? { and: true } : {}), customFilters: list };
    }
    if (entry.filters?.filter?.length || entry.filters?.blank || entry.customFilters) filterColumn.push(entry);
  }
  const model: AutoFilterModel = { ref };
  if (filterColumn.length) {
    model.filterColumn = filterColumn;
    const hidden: number[] = [];
    for (const r of sheetXml.matchAll(/<row\b([^>]*)>/g)) {
      if (!/\bhidden="1"/.test(r[1])) continue;
      const n = Number((r[1].match(/\br="(\d+)"/) || [])[1]);
      if (n >= 1) hidden.push(n - 1);
    }
    if (hidden.length) model.hiddenRows = hidden;
  }
  return model;
}
