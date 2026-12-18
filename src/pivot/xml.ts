// 透视表创建（B-b / PB-1）：最小集 XML 写出器（excelize 创建逻辑的 TS 移植）
// 规划：docs/plan-20261215-pivot.md §5.2.2。
//
// 产物（默认 SaveData=0 + refreshOnLoad=1，不写 pivotCacheRecords）：
//   - xl/pivotCache/pivotCacheDefinitionN.xml
//   - xl/pivotTables/pivotTableN.xml（紧凑布局，属性照 Excel 样本 / V 的 F3 夹具）
//   - 六处接线：Content_Types Override、workbook.xml <pivotCaches>、workbook.xml.rels、
//     pivotTableN.xml.rels → 缓存定义、宿主表 rels、宿主表 <pivotTableParts>
//   - saveData=1 时额外写 xl/pivotCache/pivotCacheRecordsN.xml、它的 rels 与 Override
//     （v1 默认走 SaveData=0；records 供回退/兼容分支用）
//
// 纯函数部分（buildPivotParts / buildCacheDefinition / buildPivotTableDefinition /
// buildCacheRecords）不碰 IO；attachPivotPackage 接收已加载的 JSZip 工作簿，就地追加。
import JSZip from "jszip";
import {
  canonicalDateLabel,
  isCanonicalDateKey,
  isPivotErrorCell,
  parseCellRef,
  parseRangeRef,
  pivotLabelMatchesItem,
  pivotSharedItemText,
  rangeRefFromSize,
  pivotHeaderRowCount,
  pivotLocationOffsets,
  validatePivotSpec,
  type A1Cell,
  type PivotAgg,
  type PivotBuiltParts,
  type PivotCellValue,
  type PivotDateOrder,
  type PivotGrid,
  type PivotLocation,
  type PivotSharedItem,
  type PivotSharedItemKind,
  type PivotSharedItems,
  type PivotSpec,
  type ValidatedPivot,
} from "./model";
import type { PivotTableStyleInfo } from "./parse";
import { resolveGrouping, type ResolvedGrouping } from "./grouping";

const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

const RT_PIVOT_TABLE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable";
const RT_PIVOT_CACHE_DEF = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition";
const RT_PIVOT_CACHE_RECORDS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheRecords";

const CT_PIVOT_TABLE = "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml";
const CT_PIVOT_CACHE_DEF = "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml";
const CT_PIVOT_CACHE_RECORDS = "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheRecords+xml";

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/** OOXML dataField@subtotal 取值（openpyxl 的合法枚举，aggregate 写作 average） */
const AGG_SUBTOTAL: Record<PivotAgg, string> = {
  sum: "sum",
  count: "count",
  avg: "average",
  max: "max",
  min: "min",
};

export interface PivotWriteOptions {
  /** 默认 false：SaveData=0，不写 records 部件（V 已验证 WPS/Excel 自动刷新成立） */
  saveData?: boolean;
  /** 默认 true；保存为 0/1 属性 */
  refreshOnLoad?: boolean;
  /** pivotTableDefinition@dataCaption，默认「值」（V 的 F3 夹具同款） */
  dataCaption?: string;
  /** <pivotTableStyleInfo> 原样带回写（PV2-4，蓝本 §2.3 已裁决策）；缺省写 PivotStyleLight16 */
  styleInfo?: PivotTableStyleInfo;
  /** 覆盖自动估算的 location@ref */
  locationRef?: string;
  /** 纯函数写出时使用的 cacheId，默认 1；attachPivotPackage 会按工作簿现状自动分配 */
  cacheId?: number;
  /** 空白标签文案（PV2-5：页字段选中「空白」项时匹配 sharedItems 的 m 项用）；缺省认 zh「(空白)」/ en「(Blank)」 */
  blankLabel?: string;
  /** 日期列下标（补修②方案乙：这些列的共享项写 <d> 规范 ISO + cacheField numFmtId=14；由调用方按源格式标注） */
  dateCols?: readonly number[];
  /** 日期列的月/日读序（补修③：选中/基准标签按列口径解析——d/m/yyyy 列的 5/1/2026 是 1 月 5 日；缺省月在前。
   *  只对 dateCols 里的列生效；非日期列的匹配保持精确相等，不做日期化（终验 Z2） */
  dateOrders?: Readonly<Record<number, PivotDateOrder>>;
}

// ---------- XML 基础工具 ----------

function sanitizeXmlText(s: string): string {
  // XML 1.0 不允许的控制字符
  return s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
}

function escAttr(s: string): string {
  return sanitizeXmlText(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function decodeXmlAttr(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function xmlAttr(tag: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = tag.match(new RegExp(`(?:\\s|^)${escaped}="([^"]*)"`));
  return m ? decodeXmlAttr(m[1]) : undefined;
}

function bool01(v: boolean): string {
  return v ? "1" : "0";
}

function boolAttr(name: string, v: boolean | undefined): string {
  return v === undefined ? "" : ` ${name}="${bool01(v)}"`;
}

// ---------- 单元格分类与 sharedItems 扫描（excelize 五类分支） ----------

interface ClassifiedCell {
  kind: PivotSharedItemKind;
  value?: string;
  isInteger?: boolean;
}

function classifyCell(cell: PivotCellValue, where: string): ClassifiedCell {
  if (cell === null || cell === undefined || cell === "") return { kind: "m" };
  if (isPivotErrorCell(cell)) {
    if (!cell.error) throw new Error(`${where}: 错误值缺少错误码`);
    return { kind: "e", value: cell.error };
  }
  if (typeof cell === "boolean") return { kind: "b", value: cell ? "true" : "false" };
  if (typeof cell === "number") {
    if (!Number.isFinite(cell)) throw new Error(`${where}: 数值不是有限数（${String(cell)}）`);
    return { kind: "n", value: String(cell), isInteger: Number.isInteger(cell) };
  }
  if (typeof cell === "string") return { kind: "s", value: cell };
  throw new Error(`${where}: 不支持的单元格值类型（${typeof cell}）`);
}

function itemKey(kind: PivotSharedItemKind, value: string | undefined): string {
  return `${kind}\u0000${value ?? ""}`;
}

/** excelize addPivotCache 的空白占位：未在行/列/筛选轴上的字段不扫值 */
function fallbackSharedItems(field: string): PivotSharedItems {
  return {
    field,
    items: [{ kind: "m" }],
    containsBlank: true,
    count: 0,
    scanned: false,
  };
}

/** 日期列的格 → 规范 ISO 标签（<d> 共享项）；转不了的格返回 null（整列回退普通扫描） */
function dateItemOf(cell: PivotCellValue): PivotSharedItem | null {
  if (cell === null || cell === undefined || cell === "") return { kind: "m" };
  const iso = canonicalDateLabel(cell);
  return iso ? { kind: "d", value: iso } : null;
}

function scanColumn(field: string, values: PivotCellValue[], isDateCol = false): PivotSharedItems {
  if (isDateCol) {
    const dateItems: PivotSharedItem[] = [];
    const dateSeen = new Set<string>();
    let allDate = true;
    for (const v of values) {
      const it = dateItemOf(v);
      if (!it) {
        allDate = false;
        break;
      }
      const key = itemKey(it.kind, it.value);
      if (dateSeen.has(key)) continue;
      dateSeen.add(key);
      dateItems.push(it);
    }
    if (allDate && dateItems.length > 0) {
      const hasBlank = dateItems.some((i) => i.kind === "m");
      const dates = dateItems.filter((i) => i.kind === "d").map((i) => i.value as string).sort();
      // Excel 同款形状：纯日期列 containsSemiMixedTypes/containsNonDate/containsString 全 0 + containsDate=1 + min/max
      return {
        field,
        items: dateItems,
        containsSemiMixedTypes: false,
        containsNonDate: false,
        containsDate: true,
        containsString: false,
        ...(hasBlank ? { containsBlank: true } : {}),
        isDate: true,
        minDate: dates[0],
        maxDate: dates[dates.length - 1],
        count: dateItems.length,
        scanned: true,
      };
    }
    // 日期列里混着转不了的值：按普通列扫（保持旧行为，宁可序列数也不丢数据）
  }
  return scanNormalColumn(field, values);
}

function scanNormalColumn(field: string, values: PivotCellValue[]): PivotSharedItems {
  const items: PivotSharedItem[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < values.length; i++) {
    const c = classifyCell(values[i], `字段「${field}」第 ${i + 2} 行`);
    const key = itemKey(c.kind, c.value);
    if (seen.has(key)) continue;
    seen.add(key);
    if (c.kind === "m") items.push({ kind: "m" });
    else items.push({ kind: c.kind, value: c.value });
  }
  if (items.length === 0) {
    return { field, items: [{ kind: "m" }], containsBlank: true, count: 0, scanned: true };
  }

  const kinds = new Set(items.map((i) => i.kind));
  const numItems = items.filter((i) => i.kind === "n");
  const containsBlank = kinds.has("m");
  const containsNumber = numItems.length > 0;
  const containsString = items.some((i) => i.kind === "s");
  const containsMixedTypes = kinds.size > 1;
  const allNumbers = numItems.length === items.length;
  const allIntegers =
    allNumbers &&
    numItems.every((i) => {
      const n = Number(i.value);
      return Number.isFinite(n) && Number.isInteger(n);
    });

  const result: PivotSharedItems = {
    field,
    items,
    count: items.length,
    scanned: true,
  };
  if (allNumbers) {
    // 与 excelize buildPivotSharedItems 同款：全数值列显式写 containsString="0" /
    // containsSemiMixedTypes="0"；整数列再标 containsInteger="1"（小数不标）
    result.containsSemiMixedTypes = false;
    result.containsString = false;
    result.containsNumber = true;
    if (allIntegers) result.containsInteger = true;
  } else {
    if (containsString) result.containsString = true;
    if (containsNumber) result.containsNumber = true;
  }
  if (containsBlank) result.containsBlank = true;
  if (containsMixedTypes) result.containsMixedTypes = true;
  return result;
}

function scanWithValidated(spec: PivotSpec, grid: PivotGrid, validated: ValidatedPivot, dateCols?: ReadonlySet<number>): PivotSharedItems[] {
  const axis = new Set<string>([...spec.filters, ...spec.rows, ...spec.cols]);
  const dataRows = grid.slice(1);
  return validated.fields.map((field, colIdx) => {
    if (!axis.has(field)) return fallbackSharedItems(field);
    const values = dataRows.map((row) => (colIdx < row.length ? row[colIdx] : undefined));
    return scanColumn(field, values, dateCols?.has(colIdx) ?? false);
  });
}

/** 扫描源网格（行/列/筛选字段按列扫 sharedItems，其余字段给 excelize 同款空白占位；
 *  dateCols（补修②）：调用方标注的日期列下标——这些列写 <d> 规范 ISO 共享项） */
export function scanPivotSharedItems(spec: PivotSpec, grid: PivotGrid, options: { dateCols?: readonly number[] } = {}): PivotSharedItems[] {
  const validated = validatePivotSpec(spec, grid);
  const dateCols = options.dateCols ? new Set(options.dateCols) : undefined;
  return scanWithValidated(spec, grid, validated, dateCols);
}

function sharedItemsXml(si: PivotSharedItems): string {
  // 属性序对齐 Excel 日期列形状（make-pivot-fixtures 夹具同款）：containsNonDate/containsDate
  // 排在 containsString 前；其余列不含这两个属性，既有形状不变
  let attrs = "";
  attrs += boolAttr("containsSemiMixedTypes", si.containsSemiMixedTypes);
  attrs += boolAttr("containsNonDate", si.containsNonDate);
  attrs += boolAttr("containsDate", si.containsDate);
  attrs += boolAttr("containsString", si.containsString);
  attrs += boolAttr("containsBlank", si.containsBlank);
  attrs += boolAttr("containsMixedTypes", si.containsMixedTypes);
  attrs += boolAttr("containsNumber", si.containsNumber);
  attrs += boolAttr("containsInteger", si.containsInteger);
  // 日期时间共享项自带 T 时刻尾巴（补修③ Z3：保时刻），只有纯日期才补 T00:00:00
  const stampSuffix = (v: string): string => (v.includes("T") ? "" : "T00:00:00");
  if (si.minDate) attrs += ` minDate="${escAttr(si.minDate)}${stampSuffix(si.minDate)}"`;
  if (si.maxDate) attrs += ` maxDate="${escAttr(si.maxDate)}${stampSuffix(si.maxDate)}"`;
  attrs += ` count="${si.count}"`;
  const items = si.items
    .map((item) => {
      switch (item.kind) {
        case "m":
          return "<m/>";
        case "s":
          return `<s v="${escAttr(item.value ?? "")}"/>`;
        case "n":
          return `<n v="${escAttr(item.value ?? "")}"/>`;
        case "d":
          return `<d v="${escAttr(item.value ?? "")}${stampSuffix(item.value ?? "")}"/>`;
        case "b":
          return `<b v="${escAttr(item.value ?? "")}"/>`;
        case "e":
          return `<e v="${escAttr(item.value ?? "")}"/>`;
      }
    })
    .join("");
  return `<sharedItems${attrs}>${items}</sharedItems>`;
}

// ---------- 三个部件 ----------

function cacheDefinitionXml(
  spec: PivotSpec,
  validated: ValidatedPivot,
  sharedItems: PivotSharedItems[],
  options: PivotWriteOptions,
  groups: ResolvedGrouping | null = null,
): string {
  const saveData = options.saveData === true;
  const refreshOnLoad = options.refreshOnLoad ?? true;
  const attrs = [
    `xmlns="${NS_MAIN}"`,
    ...(saveData ? [`xmlns:r="${NS_REL}"`] : []),
    `saveData="${bool01(saveData)}"`,
    `refreshOnLoad="${bool01(refreshOnLoad)}"`,
    `backgroundQuery="0"`,
    ...(saveData ? [`r:id="rId1"`] : []),
    `createdVersion="3"`,
    `refreshedVersion="8"`,
    `minRefreshableVersion="3"`,
  ];
  const calcFields = Array.isArray(spec.calcFields) ? spec.calcFields : [];
  // 补修②（方案乙）：日期列的 cacheField 写 numFmtId=14（内置短日期）——WPS/Excel 重建日期层级的依据
  const cacheFields = validated.fields
    .map(
      (name, i) =>
        `<cacheField name="${escAttr(name)}" numFmtId="${sharedItems[i]?.isDate ? 14 : 0}">${sharedItemsXml(sharedItems[i])}</cacheField>`,
    )
    .join("");
  // PV2-7：计算字段 = 追加 cacheField@formula + databaseField="0"（openpyxl CT_CacheField schema 同款；
  // 不写 sharedItems——Excel 刷新后按公式重算，占位 sharedItems 是否被接受留三端对拍）
  const calcFieldsXml = calcFields
    .map(
      (c) =>
        `<cacheField name="${escAttr(c.name)}" numFmtId="0" formula="${escAttr(c.formula)}" databaseField="0"/>`,
    )
    .join("");
  // PV2-8 分组（8a 探针定稿形状）：每个分组字段追加一个 cacheField（名 = 原名+"2"），
  // <fieldGroup par=自身下标 base=源字段下标> + <rangePr> + <groupItems>（数值 <s> / 日期 <d>）。
  // PV2-7×PV2-8 集成：字段空间 = 源 + 计算字段 + 分组追加，分组字段的追加下标要跳过计算字段数。
  const groupedFieldsXml = groups
    ? groups.fields
        .map((g, ordinal) => {
          const appendedIdx = validated.fields.length + calcFields.length + ordinal;
          return (
            `<cacheField name="${escAttr(g.appendedName)}" numFmtId="0">` +
            `<sharedItems ${g.appendedSharedItems}/>` +
            `<fieldGroup par="${appendedIdx}" base="${g.fieldIdx}">` +
            `<rangePr autoStart="1" autoEnd="1" ${g.rangePrAttrs}/>` +
            `<groupItems count="${g.buckets.length}">${g.groupItemsXml}</groupItems>` +
            `</fieldGroup></cacheField>`
          );
        })
        .join("")
    : "";
  const totalFieldCount = validated.fields.length + calcFields.length + (groups?.fields.length ?? 0);
  const cacheSource =
    `<cacheSource type="worksheet"><worksheetSource ref="${escAttr(validated.sourceRange.ref)}" ` +
    `sheet="${escAttr(spec.source.sheet)}"/></cacheSource>`;
  return (
    `${XML_HEADER}<pivotCacheDefinition ${attrs.join(" ")}>${cacheSource}` +
    `<cacheFields count="${totalFieldCount}">${cacheFields}${calcFieldsXml}${groupedFieldsXml}</cacheFields></pivotCacheDefinition>`
  );
}

/** SaveData=1 时的缓存记录：轴字段用共享项索引 <x v>，其余字段内联值 */
function cacheRecordsXml(validated: ValidatedPivot, grid: PivotGrid, sharedItems: PivotSharedItems[]): string {
  const dataRows = grid.slice(1);
  const lookups = sharedItems.map((si) => {
    if (!si.scanned) return null;
    const map = new Map<string, number>();
    si.items.forEach((item, idx) => {
      const key = itemKey(item.kind, item.value);
      if (!map.has(key)) map.set(key, idx);
    });
    return map;
  });
  const rowsXml = dataRows
    .map((row, r) => {
      const cells = validated.fields
        .map((field, c) => {
          const si = sharedItems[c];
          // 日期列（补修②）：格值归一到 ISO 日期后按 <d> 共享项查下标；转不了按原分类（会以「共享项未找到」显式失败）
          if (si?.isDate) {
            const raw = c < row.length ? row[c] : undefined;
            if (raw === null || raw === undefined || raw === "") {
              const idx = lookups[c]?.get(itemKey("m", undefined));
              if (idx === undefined) throw new Error(`字段「${field}」第 ${r + 2} 行的共享项未找到`);
              return `<x v="${idx}"/>`;
            }
            const iso = canonicalDateLabel(raw);
            const idx = iso ? lookups[c]?.get(itemKey("d", iso)) : undefined;
            if (idx === undefined) throw new Error(`字段「${field}」第 ${r + 2} 行的共享项未找到`);
            return `<x v="${idx}"/>`;
          }
          const raw = c < row.length ? row[c] : undefined;
          const classified = classifyCell(raw, `字段「${field}」第 ${r + 2} 行`);
          const lookup = lookups[c];
          if (lookup) {
            const idx = lookup.get(itemKey(classified.kind, classified.value));
            if (idx === undefined) throw new Error(`字段「${field}」第 ${r + 2} 行的共享项未找到`);
            return `<x v="${idx}"/>`;
          }
          switch (classified.kind) {
            case "m":
              return "<m/>";
            case "s":
              return `<s v="${escAttr(classified.value ?? "")}"/>`;
            case "n":
              return `<n v="${escAttr(classified.value ?? "")}"/>`;
            case "b":
              return `<b v="${escAttr(classified.value ?? "")}"/>`;
            case "e":
              return `<e v="${escAttr(classified.value ?? "")}"/>`;
          }
        })
        .join("");
      return `<r>${cells}</r>`;
    })
    .join("");
  return `${XML_HEADER}<pivotCacheRecords xmlns="${NS_MAIN}" count="${dataRows.length}">${rowsXml}</pivotCacheRecords>`;
}

export interface PivotLayoutEstimate {
  location: PivotLocation;
  headerRows: number;
  dataRows: number;
  totalRows: number;
  totalCols: number;
}

/**
 * 按紧凑布局估算透视表占用的区域与表头行数。
 * 以 V 的三个夹具验证：
 *   F1（行 3 项、1 值）→ A3:B7；F2（行 4 项、页、1 值）→ A3:B8；
 *   F3（行 区域 3×产品 4、列 季度 4、2 值）→ 表头 3 行、3×(1+4)+1=16 行数据 → A3:K21。
 */
export function estimatePivotLayout(
  spec: PivotSpec,
  sharedItems: PivotSharedItems[],
  options: PivotWriteOptions = {},
  hostCellOverride?: A1Cell,
  groups?: ResolvedGrouping | null,
): PivotLayoutEstimate {
  const byField = new Map(sharedItems.map((si) => [si.field, si] as const));
  const groupedCount = groups ? new Map(groups.fields.map((g) => [g.field, g.buckets.length] as const)) : null;
  const uniqueCount = (field: string): number => {
    const gc = groupedCount?.get(field);
    if (gc !== undefined) return Math.max(1, gc); // 分组字段按桶数（8b/8c：有序桶，不是源共享项数）
    const si = byField.get(field);
    if (!si) throw new Error(`sharedItems 缺少字段：${field}`);
    return Math.max(1, si.items.length);
  };

  const headerRows = pivotHeaderRowCount(spec);
  const valueCount = spec.values.length;

  let totalCols = 1;
  if (spec.cols.length > 0) {
    let combos = 1;
    for (const f of spec.cols) combos *= uniqueCount(f);
    totalCols += combos * valueCount + (spec.colGrandTotals ? valueCount : 0);
  } else {
    totalCols += valueCount;
  }

  let dataRows: number;
  if (spec.rows.length === 0) {
    dataRows = 1;
  } else if (spec.rows.length === 1) {
    dataRows = uniqueCount(spec.rows[0]);
  } else if (!spec.rowSubtotals) {
    dataRows = spec.rows.reduce((p, f) => p * uniqueCount(f), 1);
  } else {
    let leaf = 1;
    for (const f of spec.rows) leaf *= uniqueCount(f);
    let subtotalRows = 0;
    let prefix = 1;
    for (let i = 0; i < spec.rows.length - 1; i++) {
      prefix *= uniqueCount(spec.rows[i]);
      subtotalRows += prefix;
    }
    dataRows = leaf + subtotalRows;
  }

  const totalRows = headerRows + dataRows + (spec.rowGrandTotals ? 1 : 0);
  const hostCell = hostCellOverride ?? parseCellRef(spec.host.cell);
  const ref = options.locationRef
    ? parseRangeRef(options.locationRef).ref
    : rangeRefFromSize(hostCell, totalCols, totalRows);
  const offsets = pivotLocationOffsets(spec);
  return {
    location: { ref, ...offsets },
    headerRows,
    dataRows,
    totalRows,
    totalCols,
  };
}

function resolveFieldIndexMap(spec: PivotSpec, sharedItems: PivotSharedItems[]): {
  fields: string[];
  fieldIndex: Map<string, number>;
} {
  // PV2-7：字段空间 = 源字段（sharedItems）+ 计算字段（spec.calcFields，追加在尾部）。
  // pivotFields / dataField@fld 的下标空间与 cacheFields 一致；records 仍只含源字段。
  const calcFields = Array.isArray(spec.calcFields) ? spec.calcFields : [];
  const fields = [...sharedItems.map((si) => si.field), ...calcFields.map((c) => c.name)];
  if (fields.length === 0) throw new Error("sharedItems 为空");
  const fieldIndex = new Map<string, number>();
  fields.forEach((name, i) => {
    if (fieldIndex.has(name)) throw new Error(`sharedItems 字段名重复：${name}`);
    fieldIndex.set(name, i);
  });
  for (const zone of ["filters", "rows", "cols"] as const) {
    for (const f of spec[zone]) {
      if (!fieldIndex.has(f)) throw new Error(`${zone} 引用了 sharedItems 中不存在的字段：${f}`);
    }
  }
  for (const v of spec.values) {
    if (!fieldIndex.has(v.field)) throw new Error(`值字段引用了 sharedItems 中不存在的字段：${v.field}`);
    if (!AGG_SUBTOTAL[v.agg]) throw new Error(`不支持的聚合方式：${String(v.agg)}`);
  }
  if (spec.layout !== "compact") throw new Error(`v1 只支持紧凑布局，收到：${String(spec.layout)}`);
  if (!spec.values.length) throw new Error("值字段至少要有 1 个");
  if (spec.values.length > 3) throw new Error("v1 最多支持 3 个值字段");
  return { fields, fieldIndex };
}

function pivotTableDefinitionXml(
  spec: PivotSpec,
  sharedItems: PivotSharedItems[],
  location: PivotLocation,
  cacheId: number,
  options: PivotWriteOptions,
  groups: ResolvedGrouping | null = null,
): string {
  const { fields, fieldIndex } = resolveFieldIndexMap(spec, sharedItems);
  const idx = (field: string): number => {
    const i = fieldIndex.get(field);
    if (i === undefined) throw new Error(`未知字段：${field}`);
    return i;
  };
  // PV2-8：分组字段在轴上下标改指追加字段（源字段数 + 序数）；值字段仍指源字段
  const groupedOrdinal = groups?.ordinalOf ?? new Map<string, number>();
  const axisIdx = (field: string): number => {
    const ord = groupedOrdinal.get(field);
    return ord !== undefined ? fields.length + ord : idx(field);
  };
  const rowSet = new Set(spec.rows);
  const colSet = new Set(spec.cols);
  const filterSet = new Set(spec.filters);
  const dataSet = new Set(spec.values.map((v) => v.field));
  const groupedBase = new Set<string>(groups ? groups.fields.map((g) => g.field) : []);

  const itemCount = (field: string): number => {
    const gc = groups?.fields.find((g) => g.field === field);
    if (gc) return Math.max(1, gc.buckets.length);
    const si = sharedItems[idx(field)];
    // 轴字段都走过 scanColumn；items 含 blank 的 <m/> 项
    return Math.max(1, si.items.length);
  };
  const itemsXml = (field: string, appendDefault: boolean, hidden?: Set<number>): string => {
    const n = itemCount(field);
    const parts: string[] = [];
    for (let i = 0; i < n; i++) parts.push(hidden?.has(i) ? `<item h="1" x="${i}"/>` : `<item x="${i}"/>`);
    if (appendDefault) parts.push(`<item t="default"/>`);
    return `<items count="${parts.length}">${parts.join("")}</items>`;
  };

  // ---- 页字段选中项（PV2-5）：单选写 pageField@item；多选写 multipleItemSelectionAllowed + 隐藏其余项 ----
  const blankLabel = options.blankLabel ?? "(空白)";
  const isBlankText = (s: string): boolean => s === blankLabel || s === "(空白)" || s === "(Blank)";
  const selOf = (field: string): string | string[] | null | undefined => spec.filterSelections?.[field];
  // Y2（验收 2026-12-17）：面板侧的选中/基准标签是浏览器读源的显示文本（日期列如 2026-01-05），
  // 保存链路的共享项文本来自快照原始值（同一个格是序列数 46027）——日期列按日期桥对认，别再各说各话。
  // 补修③（终验 §12.6-1/3/4）：桥只在共享项是日期形状（isDate）的列上启用，月/日在前的标签按
  // 列口径（dateOrders）解析唯一解，不再双候选任对（镜像日期写回会取错共享项，Z1）；
  // 非日期列保持精确相等（1.5/3-4 不做日期化，Z2）。
  const dateOrderOf = (fieldIdx: number): PivotDateOrder | undefined =>
    sharedItems[fieldIdx]?.isDate ? options.dateOrders?.[fieldIdx] : undefined;
  const itemTextMatches = (fieldIdx: number, itemText: string, want: string): boolean => {
    if (itemText === want) return true;
    // 日期列：桥 + 列口径单解；非日期列：只有一侧是规范形（ISO / 序列数 / 年在前）才开桥
    if (sharedItems[fieldIdx]?.isDate) return pivotLabelMatchesItem(itemText, want, dateOrderOf(fieldIdx));
    return (isCanonicalDateKey(itemText) || isCanonicalDateKey(want)) && pivotLabelMatchesItem(itemText, want);
  };
  const labelMatchesSel = (fieldIdx: number, label: string, sel: string | string[]): boolean =>
    Array.isArray(sel) ? sel.some((s) => itemTextMatches(fieldIdx, label, s)) : itemTextMatches(fieldIdx, label, sel);
  /** 选中标签 → 共享项下标（恒等项表下 @item == 共享项下标，探针 A4 已钉）；找不到返回 -1 */
  const sharedIndexOfLabel = (field: string, want: string): number => {
    const fieldIdx = idx(field);
    const items = sharedItems[fieldIdx]?.items ?? [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === "m") {
        if (isBlankText(want)) return i;
        continue;
      }
      if (itemTextMatches(fieldIdx, pivotSharedItemText(it, blankLabel), want)) return i;
    }
    return -1;
  };

  // ④1 标签排序：desc 字段写 pivotField@sortType="descending"（Excel 同名属性，刷新后保持次序）
  const descSorted = new Set<string>(
    (Array.isArray(spec.sorts) ? spec.sorts : []).filter((s) => s && s.dir === "desc").map((s) => s.field),
  );
  // ④2 行/列项筛选：轴字段的 <items> 给未选中共享项打 h="1"（与页字段多选同一套编码）
  const axisHiddenOf = (name: string): Set<number> | undefined => {
    const sel = spec.fieldFilters?.[name];
    if (!Array.isArray(sel) || sel.length === 0) return undefined;
    const hidden = new Set<number>();
    const fieldIdx = idx(name);
    const items = sharedItems[fieldIdx]?.items ?? [];
    items.forEach((it, i) => {
      const label = it.kind === "m" ? blankLabel : pivotSharedItemText(it, blankLabel);
      if (!labelMatchesSel(fieldIdx, label, sel)) hidden.add(i);
    });
    return hidden.size > 0 ? hidden : undefined;
  };

  const pivotFieldsXml = fields
    .map((name) => {
      const dataAttr = dataSet.has(name) ? ` dataField="1"` : "";
      const sortAttr = descSorted.has(name) ? ` sortType="descending"` : "";
      // 分组字段的源 pivotField 退出轴（轴由追加字段顶上；本字段只剩 dataField 标记）
      if (groupedBase.has(name)) {
        return `<pivotField${dataAttr} showAll="0"/>`;
      }
      if (rowSet.has(name)) {
        // 紧凑布局照 Excel 样本：行/列字段不带 compact/outline；行字段的默认小计由 rowSubtotals 控制
        const subtotal = spec.rowSubtotals;
        const defSubtotalAttr = subtotal ? "" : ` defaultSubtotal="0"`;
        return `<pivotField axis="axisRow"${dataAttr}${sortAttr} showAll="0"${defSubtotalAttr}>${itemsXml(name, subtotal, axisHiddenOf(name))}</pivotField>`;
      }
      if (colSet.has(name)) {
        return `<pivotField axis="axisCol"${dataAttr}${sortAttr} showAll="0">${itemsXml(name, true, axisHiddenOf(name))}</pivotField>`;
      }
      if (filterSet.has(name)) {
        const sel = selOf(name);
        if (Array.isArray(sel)) {
          // 多选（PV2-5）：multipleItemSelectionAllowed="1"，没选中的共享项打 h="1"（Excel 同款编码，探针 C2 已钉）
          const hidden = new Set<number>();
          const fieldIdx = idx(name);
          const items = sharedItems[fieldIdx]?.items ?? [];
          items.forEach((it, i) => {
            const label = it.kind === "m" ? blankLabel : pivotSharedItemText(it, blankLabel);
            if (!labelMatchesSel(fieldIdx, label, sel)) hidden.add(i);
          });
          return `<pivotField axis="axisPage" multipleItemSelectionAllowed="1"${dataAttr} showAll="0">${itemsXml(name, true, hidden)}</pivotField>`;
        }
        return `<pivotField axis="axisPage"${dataAttr} showAll="0">${itemsXml(name, true)}</pivotField>`;
      }
      if (dataSet.has(name)) {
        return `<pivotField dataField="1" showAll="0"/>`;
      }
      return `<pivotField showAll="0"/>`;
    })
    .join("");
  // 追加的分组轴字段：轴下 items 指向 groupItems（桶序），收尾 <item t="default">
  const groupedFieldsXml = groups
    ? groups.fields
        .map((g) => {
          const isRow = rowSet.has(g.field);
          const subtotal = isRow ? spec.rowSubtotals : true;
          const defSubtotalAttr = isRow && !subtotal ? ` defaultSubtotal="0"` : "";
          return (
            `<pivotField axis="${isRow ? "axisRow" : "axisCol"}" showAll="0"${defSubtotalAttr}>` +
            `${itemsXml(g.field, subtotal)}</pivotField>`
          );
        })
        .join("")
    : "";
  const pivotFieldsCount = fields.length + (groups?.fields.length ?? 0);

  const rowFieldsXml = spec.rows.length
    ? `<rowFields count="${spec.rows.length}">${spec.rows.map((f) => `<field x="${axisIdx(f)}"/>`).join("")}</rowFields>`
    : "";
  const rowItemsXml = `<rowItems count="1"><i><x/></i></rowItems>`;

  const colFieldParts: string[] = spec.cols.map((f) => `<field x="${axisIdx(f)}"/>`);
  if (spec.values.length > 1) colFieldParts.push(`<field x="-2"/>`);
  const colFieldsXml = colFieldParts.length
    ? `<colFields count="${colFieldParts.length}">${colFieldParts.join("")}</colFields>`
    : "";
  const colItemsXml = `<colItems count="1"><i/></colItems>`;

  const pageFieldsXml = spec.filters.length
    ? `<pageFields count="${spec.filters.length}">${spec.filters
        .map((f) => {
          // 单选（PV2-5）：pageField@item = 共享项下标（恒等项表下与 <items> 位置一致）。
          // 选中标签在共享项里找不到（源数据已变）时抛错——写出器宁可不写，也不能把筛选静默放大成「全部」。
          const sel = selOf(f);
          if (typeof sel === "string" && sel) {
            const itemIdx = sharedIndexOfLabel(f, sel);
            if (itemIdx < 0) {
              throw new Error(`页字段「${f}」的选中项「${sel}」不在共享项里（源数据可能已变）`);
            }
            return `<pageField fld="${idx(f)}" item="${itemIdx}"/>`;
          }
          return `<pageField fld="${idx(f)}"/>`;
        })
        .join("")}</pageFields>`
    : "";

  const dataFieldsXml = `<dataFields count="${spec.values.length}">${spec.values
    .map((v) => {
      const subtotal = AGG_SUBTOTAL[v.agg];
      // 值显示方式（PV2-6，终审 R11）：showDataAs + 百分比档 numFmtId=10（内置 0.00%）——
      // 不写 numFmtId 的话 Excel 刷新后显示 0.1234 而不是 12.34%。落点在 dataField 上
      // （CT_DataField@numFmtId，openpyxl 模型同序），同一源字段挂多个值字段各写各的、互不冲突。
      // difference 档写基准字段/基准项的真实下标（baseItem 按 sharedItems 首现序解析）；
      // 其余档沿用 Excel 缺省形状 baseField="0" baseItem="0"（F5-showdataas 夹具同款）。
      const mode = v.showDataAs && v.showDataAs !== "normal" ? v.showDataAs : null;
      const pct = mode === "percentOfTotal" || mode === "percentOfRow" || mode === "percentOfCol";
      const sdaAttr = mode ? ` showDataAs="${mode}"` : "";
      const numFmtAttr = pct ? ` numFmtId="10"` : "";
      let baseFieldAttr = "0";
      let baseItemAttr = "0";
      if (mode === "difference") {
        const bf = v.baseField ?? "";
        const bfIdx = idx(bf);
        baseFieldAttr = String(bfIdx);
        const items = sharedItems[bfIdx]?.items ?? [];
        const want = String(v.baseItem ?? "");
        // Y2：基准项同样走日期桥——基准字段是日期列时，面板给的基准项是显示文本、共享项是序列数。
        // 补修③：桥只在 isDate 的列上走，且按列口径单解（baseItem 取到镜像日期的共享项 = Z1）
        const at = items.findIndex((it) => {
          if (it.kind === "m") return false;
          const txt = String(pivotSharedItemText(it, blankLabel) ?? "");
          return itemTextMatches(bfIdx, txt, want);
        });
        if (at < 0) {
          throw new Error(`值字段「${v.caption}」差异档的基准项「${v.baseItem ?? ""}」在字段「${bf}」的共享项里找不到`);
        }
        baseItemAttr = String(at);
      }
      return (
        `<dataField name="${escAttr(v.caption)}" fld="${idx(v.field)}" subtotal="${subtotal}"${sdaAttr} ` +
        `baseField="${baseFieldAttr}" baseItem="${baseItemAttr}"${numFmtAttr}/>`
      );
    })
    .join("")}</dataFields>`;

  const dataCaption = options.dataCaption ?? "值";
  const rootAttrs = [
    `xmlns="${NS_MAIN}"`,
    `name="${escAttr(spec.name)}"`,
    `cacheId="${cacheId}"`,
    `dataCaption="${escAttr(dataCaption)}"`,
    `showError="0"`,
    `updatedVersion="8"`,
    `minRefreshableVersion="3"`,
    `showDrill="1"`,
    `useAutoFormatting="1"`,
    `pageOverThenDown="0"`,
    `rowGrandTotals="${bool01(spec.rowGrandTotals)}"`,
    `colGrandTotals="${bool01(spec.colGrandTotals)}"`,
    `mergeItem="0"`,
    `createdVersion="3"`,
    // Excel 紧凑布局样本的根属性；不写 compact / compactData / gridDropZones（规范默认紧凑）
    `indent="0"`,
    `outline="1"`,
    `outlineData="1"`,
  ];
  const locationXml =
    `<location ref="${escAttr(location.ref)}" firstHeaderRow="${location.firstHeaderRow}" ` +
    `firstDataRow="${location.firstDataRow}" firstDataCol="${location.firstDataCol}"/>`;
  const styleXml = options.styleInfo
    ? `<pivotTableStyleInfo${options.styleInfo.name ? ` name="${escAttr(options.styleInfo.name)}"` : ""} ` +
      `showRowHeaders="${bool01(options.styleInfo.showRowHeaders)}" showColHeaders="${bool01(options.styleInfo.showColHeaders)}" ` +
      `showRowStripes="${bool01(options.styleInfo.showRowStripes)}" showColStripes="${bool01(options.styleInfo.showColStripes)}" ` +
      `showLastColumn="${bool01(options.styleInfo.showLastColumn)}"/>`
    : `<pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" ` +
      `showRowStripes="0" showColStripes="0" showLastColumn="1"/>`;

  return (
    `${XML_HEADER}<pivotTableDefinition ${rootAttrs.join(" ")}>${locationXml}` +
    `<pivotFields count="${pivotFieldsCount}">${pivotFieldsXml}${groupedFieldsXml}</pivotFields>` +
    `${rowFieldsXml}${rowItemsXml}${colFieldsXml}${colItemsXml}${pageFieldsXml}${dataFieldsXml}${styleXml}` +
    `</pivotTableDefinition>`
  );
}

// ---------- 纯函数入口 ----------

/** PV2-8：分组 + saveData=1 不支持（records 要为追加字段写占位条目，暂不产出；缺省 saveData=0 无此问题） */
function assertNoGroupingRecords(spec: PivotSpec, options: PivotWriteOptions): void {
  if (options.saveData === true && Array.isArray(spec.grouping) && spec.grouping.length) {
    throw new Error("分组透视表暂不支持 saveData=1（请用缺省的 saveData=0 + refreshOnLoad=1）");
  }
}

/** 生成 pivotCacheDefinition XML（默认 SaveData=0 + refreshOnLoad=1） */
export function buildCacheDefinition(spec: PivotSpec, grid: PivotGrid, options: PivotWriteOptions = {}): string {
  assertNoGroupingRecords(spec, options);
  const validated = validatePivotSpec(spec, grid);
  const sharedItems = scanWithValidated(spec, grid, validated, optDateCols(options));
  return cacheDefinitionXml(spec, validated, sharedItems, options, resolveGrouping(spec, grid));
}

/** 生成 pivotTableDefinition XML（紧凑布局） */
export function buildPivotTableDefinition(
  spec: PivotSpec,
  sharedItems: PivotSharedItems[],
  options: PivotWriteOptions = {},
): string {
  const hostCell = parseCellRef(spec.host.cell);
  const { location } = estimatePivotLayout(spec, sharedItems, options, hostCell);
  return pivotTableDefinitionXml(spec, sharedItems, location, options.cacheId ?? 1, options);
}

/** 生成 pivotCacheRecords XML（仅 SaveData=1 模式） */
export function buildCacheRecords(spec: PivotSpec, grid: PivotGrid): string {
  assertNoGroupingRecords(spec, { saveData: true });
  const validated = validatePivotSpec(spec, grid);
  const sharedItems = scanWithValidated(spec, grid, validated, optDateCols({}));
  return cacheRecordsXml(validated, grid, sharedItems);
}

/** 一次生成三部件（默认不含 records）与布局信息，不写 zip */
export function buildPivotParts(
  spec: PivotSpec,
  grid: PivotGrid,
  options: PivotWriteOptions = {},
): PivotBuiltParts {
  assertNoGroupingRecords(spec, options);
  const validated = validatePivotSpec(spec, grid);
  const sharedItems = scanWithValidated(spec, grid, validated, optDateCols(options));
  const groups = resolveGrouping(spec, grid);
  const cacheDefinitionXmlText = cacheDefinitionXml(spec, validated, sharedItems, options, groups);
  const recordsXmlText = options.saveData === true ? cacheRecordsXml(validated, grid, sharedItems) : undefined;
  const { location } = estimatePivotLayout(spec, sharedItems, options, validated.hostCell, groups);
  const pivotTableXmlText = pivotTableDefinitionXml(spec, sharedItems, location, options.cacheId ?? 1, options, groups);
  return {
    cacheDefinitionXml: cacheDefinitionXmlText,
    ...(recordsXmlText !== undefined ? { cacheRecordsXml: recordsXmlText } : {}),
    pivotTableXml: pivotTableXmlText,
    sharedItems,
    fields: validated.fields,
    location,
    headerRows: validated.headerRows,
  };
}

/** options.dateCols → 扫描用的下标集合（补修②：日期列写 <d> 共享项的入口） */
function optDateCols(options: PivotWriteOptions): ReadonlySet<number> | undefined {
  return options.dateCols && options.dateCols.length ? new Set(options.dateCols) : undefined;
}

// ---------- 六处接线：写进已有工作簿 zip ----------

export interface PivotWiringResult {
  tableNumber: number;
  cacheNumber: number;
  cacheId: number;
  pivotTablePath: string;
  cacheDefinitionPath: string;
  cacheRecordsPath?: string;
  hostSheetPath: string;
  hostSheetName: string;
  pivotTableRelId: string;
  cacheWorkbookRelId: string;
  location: PivotLocation;
  parts: PivotBuiltParts;
}

async function readZipText(zip: JSZip, path: string): Promise<string> {
  const f = zip.file(path);
  if (!f) throw new Error(`工作簿缺少部件：${path}`);
  return await f.async("string");
}

function relsPathFor(partPath: string): string {
  const idx = partPath.lastIndexOf("/");
  return `${partPath.slice(0, idx)}/_rels/${partPath.slice(idx + 1)}.rels`;
}

function resolvePartPath(fromPart: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const base = fromPart.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") base.pop();
    else base.push(seg);
  }
  return base.join("/");
}

function relativeTarget(fromPart: string, toPart: string): string {
  const fromDir = fromPart.split("/").slice(0, -1);
  const toParts = toPart.split("/");
  const toDir = toParts.slice(0, -1);
  let common = 0;
  while (common < fromDir.length && common < toDir.length && fromDir[common] === toDir[common]) common++;
  const ups = fromDir.length - common;
  return `${"../".repeat(ups)}${toParts.slice(common).join("/")}`;
}

function relationshipTag(id: string, type: string, target: string): string {
  return `<Relationship Id="${escAttr(id)}" Type="${escAttr(type)}" Target="${escAttr(target)}"/>`;
}

function relsXml(entries: { id: string; type: string; target: string }[]): string {
  return `${XML_HEADER}<Relationships xmlns="${NS_PKG_REL}">${entries
    .map((e) => relationshipTag(e.id, e.type, e.target))
    .join("")}</Relationships>`;
}

function appendRelationships(relsText: string, entries: string[]): string {
  if (!entries.length) return relsText;
  const block = entries.join("");
  const selfClosing = relsText.match(/<Relationships\b([^>]*)\/>/);
  if (selfClosing) return relsText.replace(selfClosing[0], `<Relationships${selfClosing[1]}>${block}</Relationships>`);
  if (!relsText.includes("</Relationships>")) throw new Error("rels XML 缺少 </Relationships>");
  return relsText.replace("</Relationships>", `${block}</Relationships>`);
}

function nextRelId(relsText: string): string {
  let max = 0;
  for (const m of relsText.matchAll(/\bId="rId(\d+)"/g)) {
    max = Math.max(max, parseInt(m[1], 10));
  }
  let n = max + 1;
  while (relsText.includes(`Id="rId${n}"`)) n++;
  return `rId${n}`;
}

function findSheetPath(wbXml: string, wbRelsXml: string, sheetName: string): string | null {
  for (const m of wbXml.matchAll(/<sheet\b[^>]*\/?>/g)) {
    const tag = m[0];
    const name = xmlAttr(tag, "name");
    if (name === undefined || name !== sheetName) continue;
    const rid = xmlAttr(tag, "r:id") ?? xmlAttr(tag, "rId");
    if (!rid) return null;
    for (const rm of wbRelsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
      const rtag = rm[0];
      if (xmlAttr(rtag, "Id") !== rid) continue;
      const target = xmlAttr(rtag, "Target");
      if (!target) return null;
      return resolvePartPath("xl/workbook.xml", target);
    }
    return null;
  }
  return null;
}

function ensureXmlnsR(xmlText: string, rootName: string): string {
  const root = xmlText.match(new RegExp(`<${rootName}\\b[^>]*>`))?.[0];
  if (!root) throw new Error(`XML 缺少 <${rootName}> 根元素`);
  if (/\bxmlns:r=/.test(root)) return xmlText;
  const updated = root.replace(new RegExp(`^<${rootName}\\b`), `<${rootName} xmlns:r="${NS_REL}"`);
  return xmlText.replace(root, updated);
}

function insertPivotCaches(wbXml: string, entryXml: string): string {
  const open = wbXml.match(/<pivotCaches\b[^>]*>/);
  if (open) {
    if (/\/>$/.test(open[0])) {
      return wbXml.replace(open[0], `${open[0].replace(/\/>$/, ">")}${entryXml}</pivotCaches>`);
    }
    const start = wbXml.indexOf(open[0]);
    const closeIdx = wbXml.indexOf("</pivotCaches>", start);
    if (closeIdx < 0) throw new Error("workbook.xml 的 <pivotCaches> 缺少闭合标签");
    return wbXml.slice(0, closeIdx) + entryXml + wbXml.slice(closeIdx);
  }
  const block = `<pivotCaches>${entryXml}</pivotCaches>`;
  // 规范顺序：calcPr 之后、extLst 之前；exceljs 没有 extLst 时落在 </workbook> 前
  const selfCalc = wbXml.match(/<calcPr\b[^>]*\/>/);
  if (selfCalc && selfCalc.index !== undefined) {
    const end = selfCalc.index + selfCalc[0].length;
    return wbXml.slice(0, end) + block + wbXml.slice(end);
  }
  const pairCalc = wbXml.match(/<calcPr\b[^>]*>[\s\S]*?<\/calcPr>/);
  if (pairCalc && pairCalc.index !== undefined) {
    const end = pairCalc.index + pairCalc[0].length;
    return wbXml.slice(0, end) + block + wbXml.slice(end);
  }
  const extIdx = wbXml.search(/<extLst\b/);
  if (extIdx >= 0) return wbXml.slice(0, extIdx) + block + wbXml.slice(extIdx);
  const wbClose = wbXml.lastIndexOf("</workbook>");
  if (wbClose < 0) throw new Error("workbook.xml 缺少 </workbook>");
  return wbXml.slice(0, wbClose) + block + wbXml.slice(wbClose);
}

function pivotTableRelIds(sheetRelsXml: string): string[] {
  const ids: string[] = [];
  for (const m of sheetRelsXml.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const tag = m[0];
    const type = xmlAttr(tag, "Type") ?? "";
    if (!/\/pivotTable$/.test(type)) continue;
    const id = xmlAttr(tag, "Id");
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

function updateWorksheetPivotParts(sheetXml: string, relIds: string[]): string {
  const block =
    `<pivotTableParts count="${relIds.length}">` +
    relIds.map((id) => `<pivotTablePart r:id="${escAttr(id)}"/>`).join("") +
    `</pivotTableParts>`;
  let out = sheetXml;
  const existing = out.match(/<pivotTableParts\b[\s\S]*?<\/pivotTableParts>|<pivotTableParts\b[^>]*\/>/);
  if (existing) {
    out = out.replace(existing[0], block);
  } else if (out.includes("</worksheet>")) {
    const idx = out.lastIndexOf("</worksheet>");
    out = out.slice(0, idx) + block + out.slice(idx);
  } else {
    const self = out.match(/<worksheet\b[^>]*\/>/);
    if (!self) throw new Error("worksheet XML 缺少根闭合");
    out = out.replace(self[0], self[0].replace(/\/>$/, `>${block}</worksheet>`));
  }
  return ensureXmlnsR(out, "worksheet");
}

function addContentTypeOverrides(
  ctXml: string,
  overrides: { path: string; contentType: string }[],
): string {
  const missing = overrides.filter(({ path }) => !ctXml.includes(`PartName="/${path}"`));
  if (!missing.length) return ctXml;
  if (!ctXml.includes("</Types>")) throw new Error("[Content_Types].xml 缺少 </Types>");
  const entries = missing
    .map(({ path, contentType }) => `<Override PartName="/${escAttr(path)}" ContentType="${escAttr(contentType)}"/>`)
    .join("");
  return ctXml.replace("</Types>", `${entries}</Types>`);
}

function nextTableNumber(zip: JSZip): number {
  let max = 0;
  for (const p of Object.keys(zip.files)) {
    if (zip.files[p].dir) continue;
    const m = p.match(/^xl\/pivotTables\/pivotTable(\d+)\.xml$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  let n = max + 1;
  while (zip.file(`xl/pivotTables/pivotTable${n}.xml`)) n++;
  return n;
}

function nextCacheNumber(zip: JSZip): number {
  let max = 0;
  for (const p of Object.keys(zip.files)) {
    if (zip.files[p].dir) continue;
    const m = p.match(/^xl\/pivotCache\/pivotCache(?:Definition|Records)(\d+)\.xml$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  let n = max + 1;
  while (
    zip.file(`xl/pivotCache/pivotCacheDefinition${n}.xml`) ||
    zip.file(`xl/pivotCache/pivotCacheRecords${n}.xml`)
  ) {
    n++;
  }
  return n;
}

function nextCacheId(wbXml: string): number {
  let max = 0;
  for (const m of wbXml.matchAll(/<pivotCache\b[^>]*\/?>/g)) {
    const raw = xmlAttr(m[0], "cacheId");
    if (raw === undefined) continue;
    const n = parseInt(raw, 10);
    if (Number.isFinite(n)) max = Math.max(max, n);
  }
  return max + 1;
}

/**
 * 把一张新建透视表接进已加载的 JSZip 工作簿（exceljs 产物或带既有透视表的文件都行）。
 * 自动分配不冲突的 pivotTable 编号、cache 部件编号、cacheId 与 rId，并补齐六处接线。
 */
export async function attachPivotPackage(
  zip: JSZip,
  spec: PivotSpec,
  grid: PivotGrid,
  options: PivotWriteOptions = {},
): Promise<PivotWiringResult> {
  assertNoGroupingRecords(spec, options);
  const validated = validatePivotSpec(spec, grid);
  const sharedItems = scanWithValidated(spec, grid, validated, optDateCols(options));
  const groups = resolveGrouping(spec, grid);

  const wbXmlOrig = await readZipText(zip, "xl/workbook.xml");
  const wbRelsXmlOrig = await readZipText(zip, "xl/_rels/workbook.xml.rels");
  const ctXmlOrig = await readZipText(zip, "[Content_Types].xml");
  if (!findSheetPath(wbXmlOrig, wbRelsXmlOrig, spec.source.sheet)) {
    throw new Error(`workbook.xml 里找不到源工作表：${spec.source.sheet}`);
  }
  const hostSheetPath = findSheetPath(wbXmlOrig, wbRelsXmlOrig, spec.host.sheet);
  if (!hostSheetPath) throw new Error(`workbook.xml 里找不到宿主工作表：${spec.host.sheet}`);

  const tableNumber = nextTableNumber(zip);
  const cacheNumber = nextCacheNumber(zip);
  const cacheId = nextCacheId(wbXmlOrig);
  const pivotTablePath = `xl/pivotTables/pivotTable${tableNumber}.xml`;
  const cacheDefinitionPath = `xl/pivotCache/pivotCacheDefinition${cacheNumber}.xml`;
  const saveData = options.saveData === true;
  const cacheRecordsPath = saveData ? `xl/pivotCache/pivotCacheRecords${cacheNumber}.xml` : undefined;

  const cacheDefXmlText = cacheDefinitionXml(spec, validated, sharedItems, options, groups);
  const { location } = estimatePivotLayout(spec, sharedItems, options, validated.hostCell, groups);
  const pivotTableXmlText = pivotTableDefinitionXml(spec, sharedItems, location, cacheId, options, groups);
  const recordsXmlText = saveData ? cacheRecordsXml(validated, grid, sharedItems) : undefined;

  zip.file(pivotTablePath, pivotTableXmlText);
  zip.file(cacheDefinitionPath, cacheDefXmlText);
  zip.file(relsPathFor(pivotTablePath), relsXml([
    {
      id: "rId1",
      type: RT_PIVOT_CACHE_DEF,
      target: relativeTarget(pivotTablePath, cacheDefinitionPath),
    },
  ]));

  if (saveData && cacheRecordsPath && recordsXmlText !== undefined) {
    zip.file(cacheRecordsPath, recordsXmlText);
    zip.file(relsPathFor(cacheDefinitionPath), relsXml([
      {
        id: "rId1",
        type: RT_PIVOT_CACHE_RECORDS,
        target: relativeTarget(cacheDefinitionPath, cacheRecordsPath),
      },
    ]));
  }

  // 1) workbook.xml.rels 增加缓存定义关系
  const cacheWorkbookRelId = nextRelId(wbRelsXmlOrig);
  const wbRelsXml = appendRelationships(wbRelsXmlOrig, [
    relationshipTag(cacheWorkbookRelId, RT_PIVOT_CACHE_DEF, relativeTarget("xl/workbook.xml", cacheDefinitionPath)),
  ]);

  // 2) workbook.xml <pivotCaches> 增加 cacheId 条目
  let wbXml = ensureXmlnsR(wbXmlOrig, "workbook");
  wbXml = insertPivotCaches(wbXml, `<pivotCache cacheId="${cacheId}" r:id="${cacheWorkbookRelId}"/>`);

  // 3) 宿主表 rels 增加 pivotTable 关系（已有 rels 则沿用最大 rId + 1）
  const sheetRelsPath = relsPathFor(hostSheetPath);
  const existingSheetRels = await zip.file(sheetRelsPath)?.async("string");
  let sheetRelsXmlNew: string;
  let pivotTableRelId: string;
  if (existingSheetRels) {
    pivotTableRelId = nextRelId(existingSheetRels);
    sheetRelsXmlNew = appendRelationships(existingSheetRels, [
      relationshipTag(pivotTableRelId, RT_PIVOT_TABLE, relativeTarget(hostSheetPath, pivotTablePath)),
    ]);
  } else {
    pivotTableRelId = "rId1";
    sheetRelsXmlNew = relsXml([
      { id: pivotTableRelId, type: RT_PIVOT_TABLE, target: relativeTarget(hostSheetPath, pivotTablePath) },
    ]);
  }
  zip.file(sheetRelsPath, sheetRelsXmlNew);

  // 4) 宿主表 worksheet XML 写 <pivotTableParts>（按 rels 里的全部 pivotTable 关系重建，保持双向一致）
  const relIds = pivotTableRelIds(sheetRelsXmlNew);
  const sheetXml = await readZipText(zip, hostSheetPath);
  zip.file(hostSheetPath, updateWorksheetPivotParts(sheetXml, relIds));

  // 5) [Content_Types].xml Override
  const ctXml = addContentTypeOverrides(ctXmlOrig, [
    { path: pivotTablePath, contentType: CT_PIVOT_TABLE },
    { path: cacheDefinitionPath, contentType: CT_PIVOT_CACHE_DEF },
    ...(cacheRecordsPath ? [{ path: cacheRecordsPath, contentType: CT_PIVOT_CACHE_RECORDS }] : []),
  ]);

  zip.file("[Content_Types].xml", ctXml);
  zip.file("xl/workbook.xml", wbXml);
  zip.file("xl/_rels/workbook.xml.rels", wbRelsXml);

  const parts: PivotBuiltParts = {
    cacheDefinitionXml: cacheDefXmlText,
    ...(recordsXmlText !== undefined ? { cacheRecordsXml: recordsXmlText } : {}),
    pivotTableXml: pivotTableXmlText,
    sharedItems,
    fields: validated.fields,
    location,
    headerRows: validated.headerRows,
  };

  return {
    tableNumber,
    cacheNumber,
    cacheId,
    pivotTablePath,
    cacheDefinitionPath,
    ...(cacheRecordsPath !== undefined ? { cacheRecordsPath } : {}),
    hostSheetPath,
    hostSheetName: spec.host.sheet,
    pivotTableRelId,
    cacheWorkbookRelId,
    location,
    parts,
  };
}
