// 排序：对选中区域按活动列升/降序（含表头行时不排第一行）
import { getAPI } from "./univer";

export interface SortResult { sorted: boolean; rows: number; skippedHeader: boolean; message?: string; }

function getActiveRange(): any | null {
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
  return range;
}

/** 取单元格原始值（getValues 可能返回对象或原始值） */
function rawVal(cell: any): any {
  return cell && typeof cell === "object" ? (cell as any).v ?? cell : cell;
}

/** 比较器：数值 < 文本，空值永远排最后（与方向无关） */
function cmp(a: any, b: any): number {
  const emptyA = a === null || a === undefined || a === "";
  const emptyB = b === null || b === undefined || b === "";
  if (emptyA && emptyB) return 0;
  if (emptyA) return 1;
  if (emptyB) return -1;
  const na = typeof a === "number";
  const nb = typeof b === "number";
  if (na && nb) return (a as number) - (b as number);
  if (na) return -1;
  if (nb) return 1;
  return String(a).localeCompare(String(b), "zh-Hans-CN", { numeric: true });
}

export function sortSelection(direction: "asc" | "desc"): SortResult {
  const api = getAPI() as any;
  let range = getActiveRange();
  if (!range) return { sorted: false, rows: 0, skippedHeader: false, message: "请先选中要排序的区域" };

  const sheet = range.getWorksheet?.() ?? api.getActiveWorkbook().getActiveSheet();

  // 选区与合并单元格相交则拒绝（排序会破坏合并语义）
  try {
    const merges = sheet.getMergedRanges?.() ?? [];
    const r0 = range.getRow(), c0 = range.getColumn();
    const r1 = range.getLastRow(), c1 = range.getLastColumn();
    for (const m of merges) {
      const ms = m as any;
      const mr0 = ms.startRow ?? ms.getRow?.(), mr1 = ms.endRow ?? ms.getLastRow?.();
      const mc0 = ms.startColumn ?? ms.getColumn?.(), mc1 = ms.endColumn ?? ms.getLastColumn?.();
      if (mr0 != null && mc0 != null && mr1 != null && mc1 != null &&
          mr0 <= r1 && mr1 >= r0 && mc0 <= c1 && mc1 >= c0) {
        return { sorted: false, rows: 0, skippedHeader: false, message: "选区包含合并单元格，请先拆分再排序" };
      }
    }
  } catch { /* 取不到合并信息时不拦截 */ }

  // 单元格选区 → 扩展为整个数据区；单列选区 → 扩展到数据区整行宽度（防止只排一列导致错行）
  try {
    const region = sheet.getDataRange?.();
    if (range.getHeight() === 1 && range.getWidth() === 1) {
      if (region && region.getHeight() > 1) range = region;
    } else if (range.getWidth() === 1 && region) {
      const firstCol = region.getColumn?.();
      const lastCol = region.getLastColumn?.();
      if (firstCol != null && lastCol != null && lastCol > firstCol) {
        range = sheet.getRange(range.getRow(), firstCol, range.getHeight(), lastCol - firstCol + 1);
      }
    }
  } catch { /* ignore */ }

  let values: any[][] = range.getValues();
  if (!Array.isArray(values) || values.length === 0) {
    return { sorted: false, rows: 0, skippedHeader: false, message: "选区没有内容" };
  }

  // 排序键列：活动单元格所在列，退化为选区首列
  let keyCol = range.getColumn();
  try {
    const cell = sheet.getActiveCell?.();
    if (cell && cell.getColumn() != null) {
      const ac = cell.getColumn();
      if (ac >= range.getColumn() && ac <= range.getLastColumn()) keyCol = ac;
    }
  } catch { /* ignore */ }
  const keyOffset = keyCol - range.getColumn();

  // 首行若是表头（全为文本且下方存在数值列），跳过不排
  let first = 0;
  const header = values[0].map(rawVal);
  const bodyHasNumber = values.slice(1).some((row) => row.some((c) => typeof rawVal(c) === "number"));
  const headerIsText = header.every((v) => v === null || v === undefined || v === "" || typeof v === "string");
  if (values.length > 1 && headerIsText && bodyHasNumber && header[keyOffset] !== "") first = 1;

  const body = values.slice(first);
  if (body.length < 2) {
    return { sorted: false, rows: body.length, skippedHeader: first === 1, message: "不足两行，无需排序" };
  }

  const dir = direction === "desc" ? -1 : 1;
  const keyed = body.map((row, i) => ({ row, i }));
  keyed.sort((a, b) => {
    const c = cmp(rawVal(a.row[keyOffset]), rawVal(b.row[keyOffset]));
    return c !== 0 ? c * dir : a.i - b.i; // 稳定排序
  });

  const newBody = keyed.map((k) => k.row);
  const r0 = range.getRow(), c0 = range.getColumn();
  sheet.getRange(r0 + first, c0, newBody.length, range.getWidth()).setValues(newBody);

  return { sorted: true, rows: newBody.length, skippedHeader: first === 1 };
}
