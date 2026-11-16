// 轻量汇总表（M4）：选区 → 拖字段 → SUMIFS/COUNTIFS/AVERAGEIFS/MAXIFS/MINIFS 公式矩阵写入新 sheet
import { getAPI } from "./univer";

export type Agg = "sum" | "count" | "avg" | "max" | "min";

export interface SummaryConfig {
  rowField?: number;         // 兼容旧调用：单个行字段
  rowFields?: number[];      // 行字段（可多选，按顺序分组）
  colField?: number | null;  // 兼容旧调用：单个列字段
  colFields?: number[];      // 列字段（可多选）
  valueField: number | null; // 值字段（count 可空）
  agg: Agg;
}

export interface SummaryResult {
  sheetName: string;
  rows: number;  // 数据行数（不含表头）
  rowKeys: number;
  colKeys: number;
}

export const AGG_LABEL: Record<Agg, string> = {
  sum: "求和", count: "计数", avg: "平均", max: "最大", min: "最小",
};
const AGG_FN: Record<Agg, string> = {
  sum: "SUMIFS", count: "COUNTIFS", avg: "AVERAGEIFS", max: "MAXIFS", min: "MINIFS",
};

const MAX_KEYS = 2000; // 行/列唯一值上限，超出拒绝生成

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

/** 选区信息：表头字段名 + 尺寸。无选区返回 null */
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

export function buildSummary(cfg: SummaryConfig): SummaryResult {
  const rowFields = cfg.rowFields && cfg.rowFields.length ? cfg.rowFields : [cfg.rowField ?? 0];
  const colFields = cfg.colFields && cfg.colFields.length ? cfg.colFields : (cfg.colField != null ? [cfg.colField] : []);
  if (cfg.agg !== "count" && cfg.valueField == null) {
    throw new Error("该聚合方式需要选择值字段");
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

  const values: any[][] = range.getValues();
  if (!Array.isArray(values) || values.length < 2) throw new Error("选区不足两行（需表头 + 数据）");
  const headers = values[0].map(rawVal);
  const data = values.slice(1).filter((row) => {
    return rowFields.every((f) => {
      const k = rawVal(row[f]);
      return k !== null && k !== undefined && k !== "";
    });
  });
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
  if (rowKeys.length > MAX_KEYS) throw new Error(`行字段唯一值过多（${rowKeys.length}），不适合做汇总表`);
  if (colKeys.length > MAX_KEYS) throw new Error(`列字段唯一值过多（${colKeys.length}），不适合做汇总表`);

  const src = quoteSheet(sheet.getSheetName());
  const r0 = range.getRow(), c0 = range.getColumn();
  const dataFirst = r0 + 2, dataLast = r0 + values.length;
  const colAbs = (idx: number) => `${src}!$${colLetter(c0 + idx)}$${dataFirst}:$${colLetter(c0 + idx)}$${dataLast}`;
  const rowRanges = rowFields.map(colAbs);
  const colRanges = colFields.map(colAbs);
  const valueRange = cfg.valueField != null ? colAbs(cfg.valueField) : null;

  const agg = cfg.agg;
  const fn = AGG_FN[agg];
  const valueHeader = cfg.valueField != null ? String(headers[cfg.valueField] ?? "") : "";
  const lit = (v: any): string =>
    typeof v === "number" ? String(v) : `"${String(v).replace(/"/g, '""')}"`;

  const R = rowFields.length;
  const hasCol = colKeys.length > 0;
  const matrixCols = hasCol ? colKeys.length + 1 : 1;
  const gridW = R + matrixCols;
  const gridH = rowKeys.length + 2;
  const valuesGrid: any[][] = Array.from({ length: gridH }, () => Array(gridW).fill(null));

  // 表头
  rowFields.forEach((f, i) => { valuesGrid[0][i] = String(headers[f] ?? `字段${i + 1}`); });
  if (hasCol) {
    colKeys.forEach((combo, j) => { valuesGrid[0][R + j] = combo.join(" / "); });
    valuesGrid[0][gridW - 1] = "总计";
  } else {
    valuesGrid[0][R] = agg === "count" ? "计数" : `${AGG_LABEL[agg]}·${valueHeader}`;
  }
  rowKeys.forEach((combo, i) => { combo.forEach((v, f) => { valuesGrid[i + 1][f] = v; }); });
  valuesGrid[gridH - 1][0] = "总计";
  if (hasCol) valuesGrid[gridH - 1][R - 1] = "总计";

  const bodyFormula = (rowIdx: number, colIdx: number | null): string => {
    const pairs: string[] = [];
    const pushRowCriteria = () => {
      rowFields.forEach((_, f) => pairs.push(rowRanges[f], `$${colLetter(f)}${rowIdx}`));
    };
    if (agg === "count") {
      pushRowCriteria();
      if (colIdx != null) colFields.forEach((_, f) => pairs.push(colRanges[f], lit(colKeys[colIdx][f])));
      return `=COUNTIFS(${pairs.join(",")})`;
    }
    pairs.push(valueRange!);
    pushRowCriteria();
    if (colIdx != null) colFields.forEach((_, f) => pairs.push(colRanges[f], lit(colKeys[colIdx][f])));
    return `=${fn}(${pairs.join(",")})`;
  };

  const SHEET = "汇总表";
  try {
    const old = wb.getSheetByName?.(SHEET);
    if (old) wb.deleteSheet(old);
  } catch { /* ignore */ }
  const target = wb.create(SHEET, Math.max(gridH + 20, 60), Math.max(gridW + 5, 10));
  target.getRange(0, 0, gridH, gridW).setValues(valuesGrid);

  // 公式
  if (hasCol) {
    const body: string[][] = rowKeys.map((_, i) => {
      const row = colKeys.map((__, j) => bodyFormula(i + 2, j));
      row.push(`=SUM(${colLetter(R)}${i + 2}:${colLetter(R + colKeys.length - 1)}${i + 2})`);
      return row;
    });
    target.getRange(1, R, body.length, colKeys.length + 1).setFormulas(body);
    const totals = [[
      ...colKeys.map((_, j) => `=SUM(${colLetter(R + j)}2:${colLetter(R + j)}${gridH - 1})`),
      `=SUM(${colLetter(gridW - 1)}2:${colLetter(gridW - 1)}${gridH - 1})`,
    ]];
    target.getRange(gridH - 1, R, 1, colKeys.length + 1).setFormulas(totals);
  } else {
    const body: string[][] = rowKeys.map((_, i) => [bodyFormula(i + 2, null)]);
    target.getRange(1, R, body.length, 1).setFormulas(body);
    target.getRange(gridH - 1, R, 1, 1).setFormula(`=SUM(${colLetter(R)}2:${colLetter(R)}${gridH - 1})`);
  }

  // 样式
  try {
    const head = target.getRange(0, 0, 1, gridW);
    head.setFontWeight(true);
    head.setBackgroundColor?.("#eef3fe");
    target.getRange(1, 0, rowKeys.length, R).setFontWeight(true);
    target.getRange(gridH - 1, 0, 1, gridW).setFontWeight(true);
    if (hasCol) target.getRange(0, gridW - 1, gridH, 1).setFontWeight(true);
    target.setColumnWidth(0, 160);
    for (let j = 1; j < gridW; j++) target.setColumnWidth(j, 110);
  } catch { /* 样式失败不影响结果 */ }
  try { target.activate?.(); } catch { /* ignore */ }

  return {
    sheetName: SHEET,
    rows: data.length,
    rowKeys: rowKeys.length,
    colKeys: colKeys.length,
  };
}
