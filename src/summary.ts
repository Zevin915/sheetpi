// 轻量汇总表（M4）：选区 → 拖字段 → 公式矩阵写入新 sheet
// 条件用 SUMPRODUCT + ISTEXT/EXACT / ISNUMBER 精确匹配，避免 SUMIFS 的通配符、
// 比较运算符和数值/文本强制转换导致的分组错误。
// 分组和条件都用单元格的原始值；带数字格式的数值（如日期列）只在表里显示成显示文本。
// 值列里的文本按 0 处理：数值范围只作为 SUMPRODUCT 的独立参数，不直接参与乘法。
import { getAPI } from "./univer";
import { detectTitleRow } from "./charts";
import { t, tf, getLang } from "./i18n";

export type Agg = "sum" | "count" | "avg" | "max" | "min";

export interface ValueSpec { field: number; agg: Agg }

export interface SummaryConfig {
  rowField?: number;
  rowFields?: number[];
  colField?: number | null;
  colFields?: number[];
  valueField?: number | null;
  values?: ValueSpec[];
  agg?: Agg;
  unit?: "yuan" | "wan" | "yi";
  decimals?: number;
  split?: boolean;
}

export interface SummaryResult {
  sheetName: string;
  sheets: string[];
  rows: number;
  rowKeys: number;
  colKeys: number;
}

/** 一组分组键：combo 是各字段的原始值（用于条件），labels 是写进汇总表的显示标签 */
interface KeyCombo { combo: any[]; labels: any[] }

/** 聚合方式的显示名。用 getter 逐次取当前语言（而不是模块加载时算一次），切换语言后界面立刻跟着变；
 *  Object.keys(AGG_LABEL) 照常可枚举，老的遍历写法不用改。 */
export const AGG_LABEL: Record<Agg, string> = {
  get sum() { return t("summary.agg.sum"); },
  get count() { return t("summary.agg.count"); },
  get avg() { return t("summary.agg.avg"); },
  get max() { return t("summary.agg.max"); },
  get min() { return t("summary.agg.min"); },
};

const MAX_ROWS = 2000;
const MAX_COLS = 50;
const BIG = "1E+99";

function colLetter(n: number): string {
  let s = "";
  while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; }
  return s;
}
function quoteSheet(name: string): string {
  return /^[A-Za-z0-9_]+$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`;
}
function rawVal(cell: any): any {
  return cell && typeof cell === "object" ? (cell as any).v ?? cell : cell;
}
function keyOf(v: any): string {
  if (v === null || v === undefined || v === "") return "s:";
  return typeof v === "number" ? `n:${v}` : `s:${String(v)}`;
}
/** 选区的原始单元格数据。FRange.getValues() 对带数字格式的单元格返回的是显示文本
 *  （日期列拿到 "2024-01-01"，拿它当条件永远匹配不上数值）；取不到原始数据时退回 getValues()。 */
function rawGrid(range: any): any[][] {
  try {
    const grid = range.getCellDataGrid?.();
    if (Array.isArray(grid)) return grid;
  } catch { /* ignore */ }
  return range.getValues();
}
/** 选区的显示文本；取不到时返回 null（调用方退回原始值） */
function displayGrid(range: any): string[][] | null {
  try {
    const grid = range.getDisplayValues?.();
    if (Array.isArray(grid)) return grid;
  } catch { /* ignore */ }
  return null;
}
function lit(v: any): string {
  if (typeof v === "number") return String(v);
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return `"${String(v).replace(/"/g, '""')}"`;
}
/** 精确条件：数字只匹配数字，文本用 EXACT（不做通配符/比较符/大小写折叠） */
function condFor(v: any, range: string): string {
  if (v === null || v === undefined || v === "") return `(${range}="")`;
  if (typeof v === "number") return `(ISNUMBER(${range})*(${range}=${v}))`;
  if (typeof v === "boolean") return `(${range}=${v ? "TRUE" : "FALSE"})`;
  return `(ISTEXT(${range})*EXACT(${range},${lit(v)}))`;
}

export function summaryFields(): { headers: string[]; startRow: number } | null {
  const api = getAPI() as any;
  const wb = api.getActiveWorkbook();
  if (!wb) return null;
  const sheet = wb.getActiveSheet();
  const sel = sheet?.getSelection?.();
  let range: any = null;
  try {
    const list = sel?.getActiveRangeList?.()?.getRanges?.();
    if (list?.length) range = list[0];
  } catch { /* ignore */ }
  if (!range) range = sel?.getActiveRange?.() ?? null;
  if (!range) return null;
  const values = range.getValues();
  if (!Array.isArray(values) || values.length < 2) return null;
  // 选区上方可能是合并大标题行（判定和图表向导同一套）：字段名取真正的表头行
  const title = detectTitleRow(values);
  const headers = values[title.titleRow ? 1 : 0].map((c: any) => {
    const v = rawVal(c);
    return v === null || v === undefined || v === "" ? "" : String(v);
  });
  return { headers, startRow: range.getRow() + (title.titleRow ? 1 : 0) };
}

/** 唯一 sheet 名：汇总表 / 汇总表_1 / 汇总表_2 …，绝不覆盖已有表 */
function uniqueSheetName(wb: any, base: string): string {
  const exists = (n: string) => !!wb.getSheetByName?.(n);
  if (!exists(base)) return base;
  let i = 1;
  while (exists(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

export function buildSummary(cfg: SummaryConfig): SummaryResult {
  const rowFields = cfg.rowFields?.length ? cfg.rowFields : [cfg.rowField ?? 0];
  const colFields = cfg.colFields?.length ? cfg.colFields : (cfg.colField != null ? [cfg.colField] : []);
  const values: ValueSpec[] = cfg.values?.length
    ? cfg.values
    : [{ field: cfg.valueField ?? -1, agg: (cfg.agg ?? "sum") as Agg }];
  const unit = cfg.unit ?? "yuan";
  const decimals = Math.max(0, Math.min(6, cfg.decimals ?? 2));
  const split = !!cfg.split && values.length > 1;
  // 同一字段出现多次不同聚合时，表头加聚合后缀区分（如“金额（求和）/金额（计数）”）
  const fieldAggCount = new Map<number, number>();
  for (const v of values) fieldAggCount.set(v.field, (fieldAggCount.get(v.field) ?? 0) + 1);
  for (const v of values) {
    if (v.agg !== "count" && v.field < 0) throw new Error(t("summary.err.needsValueField"));
  }

  const api = getAPI() as any;
  const wb = api.getActiveWorkbook();
  if (!wb) throw new Error(t("summary.err.noWorkbook"));
  const sheet = wb.getActiveSheet();
  const sel = sheet?.getSelection?.();
  let range: any = null;
  try {
    const list = sel?.getActiveRangeList?.()?.getRanges?.();
    if (list?.length) range = list[0];
  } catch { /* ignore */ }
  if (!range) range = sel?.getActiveRange?.() ?? null;
  if (!range) throw new Error(t("summary.err.selectDataFirst"));

  const rawValues: any[][] = rawGrid(range);
  if (!Array.isArray(rawValues) || rawValues.length < 2) throw new Error(t("summary.err.needTwoRows"));
  // 选区上方可能是合并大标题行（判定和图表向导同一套）：表头、分组和公式范围都从真正的表头行起
  const titleSkip = detectTitleRow(rawValues).titleRow ? 1 : 0;
  const display = displayGrid(range);
  const headers = titleSkip ? (display?.[1] ?? rawValues[1].map(rawVal)) : (display?.[0] ?? rawValues[0].map(rawVal));
  // 不再过滤空行：空分组保留为 (空白)，否则总计会静默少算
  const data = rawValues.slice(1 + titleSkip);
  if (!data.length) throw new Error(t("summary.err.noDataRows"));

  const r0 = range.getRow(), c0 = range.getColumn();
  /** 分组标签：带数字格式的数值用显示文本（日期列写 2024-01-01，而不是序列号 45292），其余保持原值 */
  const labelOf = (cell: any, disp: string | undefined, row: number, col: number): any => {
    const v = rawVal(cell);
    if (v === null || v === undefined || v === "") return t("summary.blankLabel");
    if (typeof v === "number" && disp && disp !== String(v) && cell?.s != null) {
      let pattern: any;
      try { pattern = sheet.getRange(row, col).getCellStyleData?.("cell")?.n?.pattern; } catch { /* ignore */ }
      if (pattern) return disp;
    }
    return v;
  };
  const uniqCombos = (fields: number[]): KeyCombo[] => {
    const seen = new Set<string>();
    const out: KeyCombo[] = [];
    data.forEach((row, r) => {
      const combo = fields.map((f) => rawVal(row[f]));
      const key = combo.map(keyOf).join("\u0001");
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ combo, labels: fields.map((f) => labelOf(row[f], display?.[r + 1 + titleSkip]?.[f], r0 + 1 + titleSkip + r, c0 + f)) });
      }
    });
    return out;
  };
  const rowKeys = uniqCombos(rowFields);
  const colKeys = colFields.length ? uniqCombos(colFields) : [];
  if (rowKeys.length > MAX_ROWS) throw new Error(tf("summary.err.tooManyRows", { n: rowKeys.length }));
  if (colKeys.length > MAX_COLS) throw new Error(tf("summary.err.tooManyCols", { n: colKeys.length, max: MAX_COLS }));
  // 同一个显示标签可能对应不同的原始值（如带时间的日期只显示到天、数值日期和文本日期显示相同）：
  // 整组标签重复时给标签补上原始值，否则两组在表里看起来是同一组
  for (const keys of [rowKeys, colKeys]) {
    const labelKey = (k: KeyCombo) => k.labels.join("\u0001");
    const counts = new Map<string, number>();
    for (const k of keys) counts.set(labelKey(k), (counts.get(labelKey(k)) ?? 0) + 1);
    for (const k of keys) {
      if ((counts.get(labelKey(k)) ?? 0) < 2) continue;
      k.labels = k.labels.map((lab, f) => {
        const raw = k.combo[f];
        return typeof lab === "string" && raw !== null && raw !== undefined && raw !== "" && lab !== raw ? `${lab} (${raw})` : lab;
      });
    }
  }

  const src = quoteSheet(sheet.getSheetName());
  const dataFirst = r0 + 2 + titleSkip, dataLast = r0 + rawValues.length;
  const colAbs = (idx: number) => `${src}!$${colLetter(c0 + idx)}$${dataFirst}:$${colLetter(c0 + idx)}$${dataLast}`;
  const rowRanges = rowFields.map(colAbs);
  const colRanges = colFields.map(colAbs);
  const div = unit === "wan" ? 1e4 : unit === "yi" ? 1e8 : 1;
  const R = rowFields.length;

  const rowCond = (i: number) => rowFields.map((_, f) => condFor(rowKeys[i].combo[f], rowRanges[f])).join("*") || "1";
  const colCond = (j: number) => colFields.map((_, f) => condFor(colKeys[j].combo[f], colRanges[f])).join("*") || "1";
  const allCond = (i: number, j: number | null) => [rowCond(i), j != null ? colCond(j) : ""].filter(Boolean).join("*") || "1";

  const numRange = (field: number) => colAbs(field);
  const isNum = (vr: string) => `ISNUMBER(${vr})`;
  const countExpr = (spec: ValueSpec, cond: string) => {
    if (spec.field >= 0) return `SUMPRODUCT(${cond}*(${numRange(spec.field)}<>""))`;
    // 无值字段的行计数：没有条件数组时 SUMPRODUCT(1) 只会得到 1
    return cond === "1" ? `ROWS(${numRange(0)})` : `SUMPRODUCT(${cond})`;
  };
  // 值列里可能有文本（如“-”）：文本参与乘法会得到 #VALUE!。
  // 数值范围只作为 SUMPRODUCT 的独立参数出现（非数值按 0 计），不直接做乘法；
  // MAX/MIN 必须做运算，先用 IF 把非数值换成 0。
  const sumExpr = (spec: ValueSpec, cond: string) => {
    const vr = numRange(spec.field);
    return `SUMPRODUCT(${cond}*${isNum(vr)},${vr})`;
  };
  const avgExpr = (spec: ValueSpec, cond: string) => {
    const vr = numRange(spec.field);
    return `SUMPRODUCT(${cond}*${isNum(vr)},${vr})/SUMPRODUCT(${cond}*${isNum(vr)})`;
  };
  const maxMinExpr = (spec: ValueSpec, cond: string, max: boolean) => {
    const vr = numRange(spec.field);
    const c = `${cond}*${isNum(vr)}`;
    // 非匹配项填 ±1E99，保证负数/空值也能被 MAX/MIN 正确忽略
    return `SUMPRODUCT(${max ? "MAX" : "MIN"}((${c})*IF(${isNum(vr)},${vr},0)+(1-(${c}))*${max ? `-${BIG}` : BIG}))`;
  };
  const wrapMaxMin = (spec: ValueSpec, cond: string, max: boolean): string => {
    const vr = numRange(spec.field);
    return `=IF(SUMPRODUCT(${cond}*${isNum(vr)})=0,"",ROUND((${maxMinExpr(spec, cond, max)})/${div},${decimals}))`;
  };

  const aggExpr = (spec: ValueSpec, i: number, j: number | null): string => {
    const cond = allCond(i, j);
    if (spec.agg === "count") return `=ROUND(${countExpr(spec, cond)},0)`;
    if (spec.agg === "sum") return `=ROUND((${sumExpr(spec, cond)})/${div},${decimals})`;
    if (spec.agg === "avg") return `=IFERROR(ROUND((${avgExpr(spec, cond)})/${div},${decimals}),"")`;
    return wrapMaxMin(spec, cond, spec.agg === "max");
  };

  const valueLabel = (spec: ValueSpec) => {
    const h = spec.field >= 0 ? String(headers[spec.field] ?? "") : "";
    return spec.agg === "count" ? (h ? tf("summary.valueLabelCount", { h }) : t("summary.agg.count")) : tf("summary.valueLabel", { agg: AGG_LABEL[spec.agg], h });
  };

  const created: string[] = [];
  const writeTable = (target: any, specs: ValueSpec[], sheetLabel: string) => {
    const hasCol = colKeys.length > 0;
    const valueCols = hasCol ? specs.length * colKeys.length : specs.length;
    const totalCol = hasCol && specs.length === 1;
    const width = R + valueCols + (totalCol ? 1 : 0);
    const height = rowKeys.length + 2;
    const grid: any[][] = Array.from({ length: height }, () => Array(width).fill(null));

    rowFields.forEach((f, i) => { grid[0][i] = String(headers[f] ?? tf("summary.fieldN", { n: i + 1 })); });
    const fieldShort = (spec: ValueSpec) =>
      spec.field >= 0 ? String(headers[spec.field] ?? "") : (spec.agg === "count" ? t("summary.agg.count") : t("summary.valueFallback"));
    const fieldLabel = (spec: ValueSpec) => {
      const h = fieldShort(spec);
      const dup = (fieldAggCount.get(spec.field) ?? 0) > 1;
      return dup ? tf("summary.fieldLabelWithAgg", { h, agg: AGG_LABEL[spec.agg] }) : h;
    };
    let c = R;
    if (hasCol) {
      for (let j = 0; j < colKeys.length; j++) {
        const ck = colKeys[j].labels.join(" / ");
        for (const spec of specs) grid[0][c++] = specs.length > 1 ? tf("summary.colKeyWithField", { ck, field: fieldLabel(spec) }) : ck;
      }
      if (totalCol) grid[0][c++] = t("summary.total");
    } else {
      for (const spec of specs) grid[0][c++] = fieldLabel(spec);
    }
    rowKeys.forEach((k, i) => k.labels.forEach((v, f) => { grid[i + 1][f] = v; }));
    grid[height - 1][0] = t("summary.total");

    target.getRange(0, 0, height, width).setValues(grid);

    // 行公式
    const body: string[][] = rowKeys.map((_, i) => {
      const rowFormulas: string[] = [];
      if (hasCol) {
        for (let j = 0; j < colKeys.length; j++) {
          for (const spec of specs) rowFormulas.push(aggExpr(spec, i, j));
        }
        if (totalCol) {
          const spec = specs[0];
          if (spec.agg === "sum" || spec.agg === "count") {
            rowFormulas.push(`=SUM(${colLetter(R)}${i + 2}:${colLetter(R + valueCols - 1)}${i + 2})`);
          } else {
            const cond = rowCond(i);
            if (spec.agg === "avg") {
              rowFormulas.push(`=IFERROR(ROUND((${avgExpr(spec, cond)})/${div},${decimals}),"")`);
            } else {
              rowFormulas.push(wrapMaxMin(spec, cond, spec.agg === "max"));
            }
          }
        }
      } else {
        for (const spec of specs) rowFormulas.push(aggExpr(spec, i, null));
      }
      return rowFormulas;
    });
    const formulaWidth = valueCols + (totalCol ? 1 : 0);
    target.getRange(1, R, body.length, formulaWidth).setFormulas(body);

    // 总计行
    const totals: string[] = [];
    if (hasCol) {
      for (let j = 0; j < colKeys.length; j++) {
        for (const spec of specs) {
          const cond = colCond(j);
          if (spec.agg === "sum") {
            totals.push(`=ROUND((${sumExpr(spec, cond)})/${div},${decimals})`);
          } else if (spec.agg === "count") {
            totals.push(`=ROUND(${countExpr(spec, cond)},0)`);
          } else if (spec.agg === "avg") {
            totals.push(`=IFERROR(ROUND((${avgExpr(spec, cond)})/${div},${decimals}),"")`);
          } else {
            totals.push(wrapMaxMin(spec, cond, spec.agg === "max"));
          }
        }
      }
      if (totalCol) {
        const spec = specs[0];
        const vr = numRange(spec.field);
        if (spec.agg === "sum") totals.push(`=ROUND(SUM(${vr})/${div},${decimals})`);
        else if (spec.agg === "count") totals.push(`=ROUND(${countExpr(spec, "1")},0)`);
        else if (spec.agg === "avg") totals.push(`=IFERROR(ROUND((AVERAGE(${vr}))/${div},${decimals}),"")`);
        else totals.push(`=IF(COUNT(${vr})=0,"",ROUND(${spec.agg === "max" ? "MAX" : "MIN"}(${vr})/${div},${decimals}))`);
      }
    } else {
      for (const spec of specs) {
        const vr = numRange(spec.field);
        if (spec.agg === "sum") totals.push(`=ROUND(SUM(${vr})/${div},${decimals})`);
        else if (spec.agg === "count") totals.push(`=ROUND(${countExpr(spec, "1")},0)`);
        else if (spec.agg === "avg") totals.push(`=IFERROR(ROUND((AVERAGE(${vr}))/${div},${decimals}),"")`);
        else totals.push(`=IF(COUNT(${vr})=0,"",ROUND(${spec.agg === "max" ? "MAX" : "MIN"}(${vr})/${div},${decimals}))`);
      }
    }
    target.getRange(height - 1, R, 1, totals.length).setFormulas([totals]);

    // 表下备注：值字段与聚合、单位、小数位
    try {
      const unitLabel = unit === "yuan" ? t("summary.unit.yuan") : unit === "wan" ? t("summary.unit.wan") : t("summary.unit.yi");
      const note = tf("summary.note", { values: specs.map((sp) => tf("summary.noteItem", { field: fieldShort(sp), agg: AGG_LABEL[sp.agg] })).join(t("summary.noteSep")), unit: unitLabel, decimals });
      const noteCell = target.getRange(height, 0);
      noteCell.setValue(note).setFontColor("#6b7280");
    } catch { /* ignore */ }

    // 格式化
    try {
      const numLen = (spec: ValueSpec): number => {
        if (spec.agg === "count") return String(data.length).length;
        let sumAbs = 0;
        if (spec.field >= 0) {
          for (const row of data) {
            const raw = rawVal(row[spec.field]);
            const n = typeof raw === "number" ? raw : Number(String(raw ?? "").replace(/[,\s¥￥%]/g, ""));
            if (isFinite(n)) sumAbs += Math.abs(n);
          }
        }
        const scaled = sumAbs / div;
        return scaled.toLocaleString(getLang(), { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).length;
      };
      const head = target.getRange(0, 0, 1, width);
      head.setFontWeight("bold").setBackgroundColor("#1f2937").setFontColor("#ffffff");
      target.getRange(height - 1, 0, 1, width).setFontWeight("bold").setBackgroundColor("#eef3fe");
      target.getRange(1, 0, rowKeys.length, R).setBackgroundColor("#f7f9fc");
      // 列宽按内容自适应（表头 + 单元格文本长度估算，限制 90–320px）
      const estWidth = (v: any) => {
        const s = v === null || v === undefined ? "" : String(v);
        let w = 0;
        for (const ch of s) w += /[\u4e00-\u9fa5]/.test(ch) ? 2 : 1;
        return w;
      };
      const specAt = (k: number): ValueSpec | null => {
        if (k < R) return null;
        const rel = k - R;
        if (!hasCol) return rel < specs.length ? specs[rel] : null;
        if (rel >= valueCols) return null; // 行总计
        return specs[rel % specs.length];
      };
      const maxSpecLen = Math.max(0, ...specs.map(numLen));
      for (let k = 0; k < width; k++) {
        let maxLen = 6;
        for (const row of grid) maxLen = Math.max(maxLen, estWidth(row[k]));
        if (k < R) maxLen = Math.max(maxLen, estWidth(String(headers[rowFields[k]] ?? "")));
        const spec = specAt(k);
        if (spec) maxLen = Math.max(maxLen, numLen(spec));
        else if (k >= R) maxLen = Math.max(maxLen, maxSpecLen);
        let px = Math.min(320, Math.max(90, maxLen * 8 + 24));
        if (k >= R) px = Math.max(px, 120);
        target.setColumnWidth?.(k, px);
      }
      const numPattern = `#,##0.${"0".repeat(decimals)}`;
      target.getRange(1, R, height - 1, width - R).setNumberFormat?.(numPattern);
    } catch { /* ignore */ }
    void sheetLabel;
  };

  if (split) {
    for (const spec of values) {
      const name = uniqueSheetName(wb, tf("summary.splitSheetName", { label: valueLabel(spec).replace(/[\\/:*?"<>|]/g, "-").slice(0, 20) }));
      const target = wb.create(name, Math.max(rowKeys.length + 20, 200), Math.max(colKeys.length + R + 5, 26));
      writeTable(target, [spec], name);
      created.push(name);
    }
  } else {
    const name = uniqueSheetName(wb, t("summary.sheetName"));
    const target = wb.create(name, Math.max(rowKeys.length + 20, 200), Math.max(colKeys.length * values.length + R + 5, 26));
    writeTable(target, values, name);
    created.push(name);
  }
  try { wb.getSheetByName?.(created[0])?.activate?.(); } catch { /* ignore */ }

  return {
    sheetName: created[0],
    sheets: created,
    rows: data.length,
    rowKeys: rowKeys.length,
    colKeys: colKeys.length,
  };
}
