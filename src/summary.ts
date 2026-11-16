// 轻量汇总表（M4）：选区 → 拖字段 → SUMIFS/COUNTIFS/AVERAGEIFS/MAXIFS/MINIFS 公式矩阵写入新 sheet
import { getAPI } from "./univer";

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

export const AGG_LABEL: Record<Agg, string> = {
  sum: "求和", count: "计数", avg: "平均", max: "最大", min: "最小",
};
const AGG_FN: Record<Agg, string> = {
  sum: "SUMIFS", count: "COUNTIFS", avg: "AVERAGEIFS", max: "MAXIFS", min: "MINIFS",
};

const MAX_ROWS = 2000;
const MAX_COLS = 50;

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
  const headers = values[0].map((c: any) => {
    const v = rawVal(c);
    return v === null || v === undefined || v === "" ? "" : String(v);
  });
  return { headers, startRow: range.getRow() };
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
  for (const v of values) {
    if (v.agg !== "count" && v.field < 0) throw new Error("该聚合方式需要选择值字段");
  }

  const api = getAPI() as any;
  const wb = api.getActiveWorkbook();
  if (!wb) throw new Error("没有打开的工作簿");
  const sheet = wb.getActiveSheet();
  const sel = sheet?.getSelection?.();
  let range: any = null;
  try {
    const list = sel?.getActiveRangeList?.()?.getRanges?.();
    if (list?.length) range = list[0];
  } catch { /* ignore */ }
  if (!range) range = sel?.getActiveRange?.() ?? null;
  if (!range) throw new Error("请先选中数据区域（含表头行）");

  const rawValues: any[][] = range.getValues();
  if (!Array.isArray(rawValues) || rawValues.length < 2) throw new Error("选区不足两行（需表头 + 数据）");
  const headers = rawValues[0].map(rawVal);
  const data = rawValues.slice(1).filter((row) =>
    rowFields.every((f) => {
      const k = rawVal(row[f]);
      return k !== null && k !== undefined && k !== "";
    }));
  if (!data.length) throw new Error("数据行为空");

  const keyOf = (v: any) => (typeof v === "number" ? `n:${v}` : `s:${v}`);
  const uniqCombos = (fields: number[]): any[][] => {
    const seen = new Set<string>();
    const out: any[][] = [];
    for (const row of data) {
      const combo = fields.map((f) => rawVal(row[f]));
      const key = combo.map(keyOf).join("\u0001");
      if (!seen.has(key)) { seen.add(key); out.push(combo); }
    }
    return out;
  };
  const rowKeys = uniqCombos(rowFields);
  const colKeys = colFields.length ? uniqCombos(colFields) : [];
  if (rowKeys.length > MAX_ROWS) throw new Error(`行字段唯一值过多（${rowKeys.length}），不适合做汇总表`);
  if (colKeys.length > MAX_COLS) throw new Error(`列字段类别过多（${colKeys.length} > ${MAX_COLS}），请减少分组列或先筛选`);

  const src = quoteSheet(sheet.getSheetName());
  const r0 = range.getRow(), c0 = range.getColumn();
  const dataFirst = r0 + 2, dataLast = r0 + rawValues.length;
  const colAbs = (idx: number) => `${src}!$${colLetter(c0 + idx)}$${dataFirst}:$${colLetter(c0 + idx)}$${dataLast}`;
  const rowRanges = rowFields.map(colAbs);
  const colRanges = colFields.map(colAbs);
  const lit = (v: any) => typeof v === "number" ? String(v) : `"${String(v).replace(/"/g, '""')}"`;
  const div = unit === "wan" ? 1e4 : unit === "yi" ? 1e8 : 1;
  const R = rowFields.length;

  const aggExpr = (spec: ValueSpec, rowIdx: number, colIdx: number | null): string => {
    const pairs: string[] = [];
    const pushRows = () => rowFields.forEach((_, f) => pairs.push(rowRanges[f], `$${colLetter(f)}${rowIdx}`));
    if (spec.agg === "count") {
      if (spec.field >= 0) pairs.push(colAbs(spec.field), `"<>"`);
      pushRows();
      if (colIdx != null) colFields.forEach((_, f) => pairs.push(colRanges[f], lit(colKeys[colIdx][f])));
      return `COUNTIFS(${pairs.join(",")})`;
    }
    pairs.push(colAbs(spec.field));
    pushRows();
    if (colIdx != null) colFields.forEach((_, f) => pairs.push(colRanges[f], lit(colKeys[colIdx][f])));
    const fn = AGG_FN[spec.agg];
    return `${fn}(${pairs.join(",")})`;
  };
  const wrap = (expr: string, spec: ValueSpec): string => {
    if (spec.agg === "count") return `=ROUND(${expr},0)`;
    const scaled = div === 1 ? expr : `(${expr})/${div}`;
    return `=ROUND(${scaled},${decimals})`;
  };

  const valueLabel = (spec: ValueSpec) => {
    const h = spec.field >= 0 ? String(headers[spec.field] ?? "") : "";
    return spec.agg === "count" ? (h ? `计数·${h}` : "计数") : `${AGG_LABEL[spec.agg]}·${h}`;
  };

  const created: string[] = [];
  const writeTable = (target: any, specs: ValueSpec[], sheetLabel: string) => {
    const hasCol = colKeys.length > 0;
    const valueCols = hasCol ? specs.length * colKeys.length : specs.length;
    const width = R + valueCols + (hasCol ? 1 : 0) + (specs.length > 1 ? 1 : 0);
    const height = rowKeys.length + 2;
    const grid: any[][] = Array.from({ length: height }, () => Array(width).fill(null));

    rowFields.forEach((f, i) => { grid[0][i] = String(headers[f] ?? `字段${i + 1}`); });
    const fieldShort = (spec: ValueSpec) =>
      spec.field >= 0 ? String(headers[spec.field] ?? "") : (spec.agg === "count" ? "计数" : "值");
    let c = R;
    if (hasCol) {
      for (let j = 0; j < colKeys.length; j++) {
        const ck = colKeys[j].join(" / ");
        for (const spec of specs) {
          // 单值字段：表头只显示列类别；多值字段才附带字段名（聚合方式放到表下备注）
          grid[0][c++] = specs.length > 1 ? `${ck} · ${fieldShort(spec)}` : ck;
        }
      }
      grid[0][c] = "总计";
    } else {
      for (const spec of specs) grid[0][c++] = specs.length > 1 ? fieldShort(spec) : `${fieldShort(spec)}`;
    }
    if (specs.length > 1 && hasCol) grid[0][width - 1] = "总计";
    rowKeys.forEach((combo, i) => combo.forEach((v, f) => { grid[i + 1][f] = v; }));
    grid[height - 1][0] = "总计";

    target.getRange(0, 0, height, width).setValues(grid);

    // 公式
    const body: string[][] = rowKeys.map((_, i) => {
      const rowFormulas: string[] = [];
      if (hasCol) {
        for (let j = 0; j < colKeys.length; j++) {
          for (const spec of specs) rowFormulas.push(wrap(aggExpr(spec, i + 2, j), spec));
        }
        rowFormulas.push(`=SUM(${colLetter(R)}${i + 2}:${colLetter(R + valueCols - 1)}${i + 2})`);
        if (specs.length > 1) rowFormulas.push(`=SUM(${colLetter(R + valueCols)}${i + 2}:${colLetter(width - 2)}${i + 2})`);
      } else {
        for (const spec of specs) rowFormulas.push(wrap(aggExpr(spec, i + 2, null), spec));
      }
      return rowFormulas;
    });
    target.getRange(1, R, body.length, valueCols + (hasCol ? 1 : 0) + (specs.length > 1 && hasCol ? 1 : 0)).setFormulas(body);

    // 总计行
    if (hasCol) {
      const totals: string[] = [];
      for (let k = 0; k < valueCols; k++) totals.push(`=SUM(${colLetter(R + k)}2:${colLetter(R + k)}${height - 1})`);
      // 总计列（行小计之和）
      totals.push(`=SUM(${colLetter(R + valueCols)}2:${colLetter(R + valueCols)}${height - 1})`);
      target.getRange(height - 1, R, 1, totals.length).setFormulas([totals]);
    } else {
      const totals: string[] = specs.map((_, k) => `=SUM(${colLetter(R + k)}2:${colLetter(R + k)}${height - 1})`);
      target.getRange(height - 1, R, 1, totals.length).setFormulas([totals]);
    }

    // 表下备注：值字段与聚合、单位、小数位
    try {
      const unitLabel = unit === "yuan" ? "元" : unit === "wan" ? "万元" : "亿元";
      const note = `注：值 ${specs.map((sp) => `${fieldShort(sp)}（${AGG_LABEL[sp.agg]}）`).join("、")}；单位：${unitLabel}；小数位：${decimals}`;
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
        return scaled.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }).length;
      };
      const head = target.getRange(0, 0, 1, width);
      head.setFontWeight("bold").setBackgroundColor("#1f2937").setFontColor("#ffffff");
      target.getRange(height - 1, 0, 1, width).setFontWeight("bold").setBackgroundColor("#eef3fe");
      target.getRange(1, 0, rowKeys.length, R).setBackgroundColor("#f7f9fc");
      target.setFrozenRows?.(1);
      // 列宽按内容自适应（表头 + 单元格文本长度估算，限制 90–260px）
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
        if (rel >= valueCols) return null; // 行总计/总计列
        return specs[rel % specs.length];
      };
      const maxSpecLen = Math.max(0, ...specs.map(numLen));
      for (let k = 0; k < width; k++) {
        let maxLen = 6;
        for (const row of grid) maxLen = Math.max(maxLen, estWidth(row[k]));
        if (k < R) maxLen = Math.max(maxLen, estWidth(String(headers[rowFields[k]] ?? "")));
        const spec = specAt(k);
        if (spec) maxLen = Math.max(maxLen, numLen(spec));
        else if (k >= R) maxLen = Math.max(maxLen, maxSpecLen); // 总计列
        let px = Math.min(320, Math.max(90, maxLen * 8 + 24));
        if (k >= R) px = Math.max(px, 120); // 数值列最小宽度，避免 ####
        target.setColumnWidth?.(k, px);
      }
      const numPattern = `#,##0.${"0".repeat(decimals)}`;
      target.getRange(1, R, height - 1, width - R).setNumberFormat?.(numPattern);
    } catch { /* ignore */ }
    void sheetLabel;
  };

  if (split) {
    for (const spec of values) {
      const name = uniqueSheetName(wb, `汇总表_${valueLabel(spec).replace(/[\\/:*?"<>|]/g, "-").slice(0, 20)}`);
      const target = wb.create(name, Math.max(rowKeys.length + 20, 60), Math.max(colKeys.length + R + 5, 12));
      writeTable(target, [spec], name);
      created.push(name);
    }
  } else {
    const name = uniqueSheetName(wb, "汇总表");
    const target = wb.create(name, Math.max(rowKeys.length + 20, 60), Math.max(colKeys.length * values.length + R + 5, 12));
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
