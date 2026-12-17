// 透视表分组（透视 v2 PV2-8，蓝本 §7.8 / §4）：数值等距分组与日期分档的纯函数。
// 8a 探针闸门（scripts/probe-pv28-group-xml.ts + probe-pv28-openpyxl.py）已定稿 XML 形状：
//   追加 cacheField（par=自身下标、base=源字段下标）+ fieldGroup/rangePr/groupItems；
//   数值桶 <s> 文本（<start / >end 边界桶只在数据越界时出现）、日期桶 <d>（桶首日）。
// 本文件是 compute（分桶聚合）、xml（写出 groupItems）、UI（参数默认值）三方共用的唯一口径。
// 纯函数：不依赖 DOM / Univer，Node 测试直接可用。
import type { PivotCellValue, PivotGrid, PivotSpec } from "./model";

/** 日期分档（rangePr@groupBy 的应用内支持档；UI 提供 年/季/月，days 供写出器与测试） */
export type PivotDateGroupBy = "days" | "months" | "quarters" | "years";

export const DATE_GROUP_BYS: readonly PivotDateGroupBy[] = ["days", "months", "quarters", "years"];

/** 分组桶：key 是排序键（字典序=时间序），label 是静态区显示文本，iso 是写出 <d v> 用的桶首日 */
export interface PivotGroupBucket {
  key: string;
  label: string;
  /** 日期桶的桶首日（ISO 日期，YYYY-MM-DD）；数值桶为 undefined */
  iso?: string;
}

export interface ResolvedFieldGroup {
  /** 源字段名（= spec.grouping[].field） */
  field: string;
  /** 源字段下标（0 起） */
  fieldIdx: number;
  kind: "numeric" | "date";
  /** 全部桶（按桶序；边界桶只在有数据越界时出现） */
  buckets: PivotGroupBucket[];
  /** 追加 cacheField 的名字（Excel 惯例：原名 + "2"） */
  appendedName: string;
  /** rangePr 属性串（不含 autoStart/autoEnd，写出器固定补 1） */
  rangePrAttrs: string;
  /** 追加字段 sharedItems 的属性串（对齐 openpyxl 基准形状，8a 探针定稿） */
  appendedSharedItems: string;
  /** groupItems 内容（数值 <s> / 日期 <d>，已转义） */
  groupItemsXml: string;
}

export interface ResolvedGrouping {
  fields: ResolvedFieldGroup[];
  /** 字段名 → 在 fields 里的序数（追加字段下标 = 源字段数 + 序数） */
  ordinalOf: Map<string, number>;
}

// ---------- 数值等距分组 ----------

export interface NumericGroupParams {
  /** 起点下限（含） */
  start: number;
  /** 终点上限（含） */
  end: number;
  /** 步长（> 0） */
  interval: number;
}

/** 数值显示（修剪浮点尾差；0-1000 这类桶标签直接可读） */
function fmtBinNum(n: number): string {
  return String(Math.round(n * 1e10) / 1e10);
}

/** 数值分组的内桶数：ceil((end-start)/interval)，至少 1（end==start 时单桶闭区间） */
export function numericBinCount(params: NumericGroupParams): number {
  return Math.max(1, Math.ceil((params.end - params.start) / params.interval));
}

/**
 * 数值 → 内桶下标（0..k-1；v==end 落在末桶，闭区间）。越界返回 -1（<start）/ -2（>end）。
 * 与写出器的桶标签一一对应：桶 i 标签 `${start+i*interval}-${start+(i+1)*interval}`，
 * 末桶上沿并入 end（`${lo}-${end}`）。
 */
export function numericBinIndexOf(v: number, params: NumericGroupParams): number {
  if (!Number.isFinite(v)) return -1;
  if (v < params.start) return -1;
  if (v > params.end) return -2;
  const k = numericBinCount(params);
  const i = Math.floor((v - params.start) / params.interval);
  // 浮点误差把 v==end 抬到第 k 桶时并回末桶
  return Math.min(Math.max(i, 0), k - 1);
}

/** 内桶标签（i=0..k-1；末桶上沿显示 end） */
export function numericBinLabels(params: NumericGroupParams): string[] {
  const k = numericBinCount(params);
  const out: string[] = [];
  for (let i = 0; i < k; i++) {
    const lo = params.start + i * params.interval;
    const hi = i === k - 1 ? params.end : params.start + (i + 1) * params.interval;
    out.push(`${fmtBinNum(lo)}-${fmtBinNum(hi)}`);
  }
  return out;
}

// ---------- 日期分档 ----------

const ISO_DATE_RX = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}:\d{2})?$/;

/** 严格 ISO 日期（YYYY-MM-DD，可带 T00:00:00）→ {y,m,d}；其余 null。会话分组的日期列只走类型化通道产出这个形状。 */
export function parseIsoDateText(v: unknown): { y: number; m: number; d: number } | null {
  if (typeof v !== "string") return null;
  const m = v.match(ISO_DATE_RX);
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 日期桶键（字典序 = 时间序）：年 2026 / 季 2026-Q1 / 月 2026-01 / 日 2026-01-05 */
export function dateBucketKey(d: { y: number; m: number; d: number }, by: PivotDateGroupBy): string {
  switch (by) {
    case "years": return `${d.y}`;
    case "quarters": return `${d.y}-Q${Math.floor((d.m - 1) / 3) + 1}`;
    case "months": return `${d.y}-${pad2(d.m)}`;
    case "days": return `${d.y}-${pad2(d.m)}-${pad2(d.d)}`;
  }
}

/** 桶键 → 桶首日 ISO（写出 <d v> 用；季取季首月 1 日、月取 1 日） */
export function dateBucketStartIso(key: string, by: PivotDateGroupBy): string {
  if (by === "years") return `${key}-01-01`;
  if (by === "quarters") {
    const q = Number(key.slice(-1));
    const m = (q - 1) * 3 + 1;
    return `${key.slice(0, 4)}-${pad2(m)}-01`;
  }
  if (by === "months") return `${key}-01`;
  return key.slice(0, 10);
}

/** 桶键序列推进一格（月/季/年跨年进位；日按月尾长短进位） */
function nextBucketKey(key: string, by: PivotDateGroupBy): string {
  if (by === "years") return `${Number(key) + 1}`;
  if (by === "quarters") {
    const y = Number(key.slice(0, 4));
    const q = Number(key.slice(-1));
    return q === 4 ? `${y + 1}-Q1` : `${y}-Q${q + 1}`;
  }
  const y = Number(key.slice(0, 4));
  const rest = key.slice(5, 10);
  if (by === "months") {
    const m = Number(rest.slice(0, 2));
    return m === 12 ? `${y + 1}-01` : `${y}-${pad2(m + 1)}`;
  }
  // days：用 Date 进位规避月尾长短
  const [mm, dd] = rest.split("-").map(Number);
  const t = new Date(Date.UTC(y, mm - 1, dd + 1));
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`;
}

/**
 * 日期值集合 → 连续桶序列（首桶到末桶之间不跳档，空档也在——Excel 日期分组同款）。
 * 返回 null 表示值集合里有非 ISO 日期（调用方报错：日期分组只接受类型化通道产出的 ISO 日期列）。
 */
export function buildDateBuckets(values: { y: number; m: number; d: number }[], by: PivotDateGroupBy): PivotGroupBucket[] | null {
  if (!values.length) return [];
  let minKey: string | null = null;
  let maxKey: string | null = null;
  for (const v of values) {
    const k = dateBucketKey(v, by);
    if (minKey === null || k < minKey) minKey = k;
    if (maxKey === null || k > maxKey) maxKey = k;
  }
  if (!minKey || !maxKey) return null;
  const out: PivotGroupBucket[] = [];
  let cursor = minKey;
  // 上限护栏：days 档跨十年也就三千多个桶；超过视为异常参数（防死循环）
  for (let guard = 0; guard < 100000; guard++) {
    out.push({ key: cursor, label: cursor, iso: dateBucketStartIso(cursor, by) });
    if (cursor === maxKey) return out;
    cursor = nextBucketKey(cursor, by);
  }
  return null;
}

// ---------- 聚合入口：spec.grouping → 分桶模型（compute 与 xml 共用） ----------

const escXml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * 解析 spec.grouping 与源网格，产出写出口径的分组模型。
 * - 数值：边界桶（<start / >end）只在数据真的越界时出现（Excel 同款；空桶不渲染）；
 *   桶序 = 数值序，非数值非空白的源值按原文本自成一项（compute 侧处理，不进 bins）。
 * - 日期：源列必须是 ISO 日期（类型化通道）；桶 = 首末桶之间的全部档位。
 * 分组字段不在行/列轴、参数非法、日期列含非 ISO 值时抛错（validatePivotSpec 先拦大多数）。
 */
export function resolveGrouping(spec: PivotSpec, grid: PivotGrid): ResolvedGrouping | null {
  const groups = Array.isArray(spec.grouping) ? spec.grouping : [];
  if (!groups.length) return null;
  // 字段名与 validatePivotSpec 的 cellHeaderText 同口径（数值 TRUE/FALSE、错误码、其余 String）
  const headerText = (v: PivotCellValue): string => {
    if (v === null || v === undefined || v === "") return "";
    if (typeof v === "object" && v !== null && typeof (v as { error?: unknown }).error === "string") return String((v as { error: string }).error);
    if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
    return String(v);
  };
  const fields = (grid[0] ?? []).map(headerText);
  const fieldIdxOf = new Map<string, number>(fields.map((n, i) => [n, i] as const));
  const axisOf = new Map<string, "rows" | "cols">();
  for (const f of spec.rows) axisOf.set(f, "rows");
  for (const f of spec.cols) axisOf.set(f, "cols");
  const dataRows = grid.slice(1);
  const resolved: ResolvedFieldGroup[] = [];
  const ordinalOf = new Map<string, number>();
  groups.forEach((g, ordinal) => {
    const fieldIdx = fieldIdxOf.get(g.field);
    if (fieldIdx === undefined) throw new Error(`分组引用了不存在的字段：${g.field}`);
    if (!axisOf.has(g.field)) throw new Error(`分组字段必须在行或列轴上：${g.field}`);
    const values = dataRows.map((row) => (fieldIdx < row.length ? row[fieldIdx] : undefined));
    let group: ResolvedFieldGroup;
    if (g.kind === "numeric") {
      const start = g.start;
      const end = g.end;
      const interval = g.interval;
      if (typeof start !== "number" || typeof end !== "number" || typeof interval !== "number" || !Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(interval) || interval <= 0 || end < start) {
        throw new Error(`字段「${g.field}」的数值分组参数不合法（起点 ${start} / 上限 ${end} / 步长 ${interval}）`);
      }
      const params = { start, end, interval };
      const labels = numericBinLabels(params);
      let hasUnder = false;
      let hasOver = false;
      for (const v of values) {
        if (v === null || v === undefined || v === "") continue;
        if (typeof v !== "number" || !Number.isFinite(v)) continue;
        const b = numericBinIndexOf(v, params);
        if (b === -1) hasUnder = true;
        if (b === -2) hasOver = true;
      }
      const buckets: PivotGroupBucket[] = [];
      if (hasUnder) buckets.push({ key: "<", label: `<${fmtBinNum(start)}` });
      labels.forEach((label, i) => buckets.push({ key: `n${i}`, label }));
      if (hasOver) buckets.push({ key: ">", label: `>${fmtBinNum(end)}` });
      const minNums = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      const allInt = minNums.length > 0 && minNums.every((v) => Number.isInteger(v));
      group = {
        field: g.field,
        fieldIdx,
        kind: "numeric",
        buckets,
        appendedName: `${g.field}2`,
        rangePrAttrs: `groupBy="range" startNum="${fmtBinNum(start)}" endNum="${fmtBinNum(end)}" groupInterval="${fmtBinNum(interval)}"`,
        appendedSharedItems: `count="0"${allInt ? ` containsInteger="1"` : ""} containsNumber="1" containsSemiMixedTypes="0" containsString="0"`,
        groupItemsXml: buckets.map((b) => `<s v="${escXml(b.label)}"/>`).join(""),
      };
    } else {
      const by = g.by;
      if (!by || !DATE_GROUP_BYS.includes(by)) throw new Error(`字段「${g.field}」的日期分组档位不合法：${String(by)}`);
      const parsed: { y: number; m: number; d: number }[] = [];
      for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (v === null || v === undefined || v === "") continue;
        const d = parseIsoDateText(v);
        if (!d) throw new Error(`字段「${g.field}」第 ${i + 2} 行不是日期值（${String(v)}）；日期分组需要日期格式的源列`);
        parsed.push(d);
      }
      if (!parsed.length) throw new Error(`字段「${g.field}」的源列没有日期值，无法按日期分组`);
      const buckets = buildDateBuckets(parsed, by);
      if (!buckets) throw new Error(`字段「${g.field}」的日期分桶失败`);
      const minIso = parsed.length ? `${parsed[0].y}-${pad2(parsed[0].m)}-${pad2(parsed[0].d)}` : "";
      let minIsoAll = minIso;
      let maxIsoAll = minIso;
      for (const d of parsed) {
        const iso = `${d.y}-${pad2(d.m)}-${pad2(d.d)}`;
        if (iso < minIsoAll) minIsoAll = iso;
        if (iso > maxIsoAll) maxIsoAll = iso;
      }
      const firstIso = buckets.length ? buckets[0].iso ?? minIsoAll : minIsoAll;
      const endDate = maxIsoAll || firstIso;
      group = {
        field: g.field,
        fieldIdx,
        kind: "date",
        buckets,
        appendedName: `${g.field}2`,
        rangePrAttrs: `groupBy="${by}" startDate="${firstIso}T00:00:00" endDate="${endDate}T00:00:00" groupInterval="1"`,
        appendedSharedItems: `count="0" containsNumber="1" containsSemiMixedTypes="0" containsString="0"`,
        groupItemsXml: buckets.map((b) => `<d v="${escXml(b.iso ?? b.key)}T00:00:00"/>`).join(""),
      };
    }
    ordinalOf.set(g.field, ordinal);
    resolved.push(group);
  });
  return { fields: resolved, ordinalOf };
}

/**
 * UI 默认参数（字段菜单「数值分组」预填）：起点=最小值、上限=最大值、
 * 步长 ≈ (max-min)/10 吸附到 1/2/5×10^k。全列同值时步长 1。
 */
export function defaultNumericGroupParams(values: PivotCellValue[]): NumericGroupParams | null {
  const nums = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (!nums.length) return null;
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  if (min === max) return { start: min, end: max, interval: 1 };
  const raw = (max - min) / 10;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const mant = raw / pow;
  const snap = mant <= 1 ? 1 : mant <= 2 ? 2 : mant <= 5 ? 5 : 10;
  const interval = snap * pow;
  return { start: min, end: max, interval };
}
