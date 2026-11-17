// 文本转数值：把选中区域里的文本型数字（'123、带空格/全角/千分位/货币符/百分号）转成数值
import { getAPI } from "./univer";
import { normalizeNumericText } from "./numeric";

export function textToNumbers(): { changed: number } {
  const api = getAPI() as any;
  const wb = api.getActiveWorkbook();
  if (!wb) return { changed: 0 };
  const sheet = wb.getActiveSheet();
  const sel = sheet?.getSelection?.();
  const rangeList = sel?.getActiveRangeList?.();
  let ranges: any[] = [];
  try { ranges = rangeList?.getRanges?.() ?? []; } catch { ranges = []; }
  if (!ranges.length) {
    const active = sel?.getActiveRange?.();
    if (active) ranges = [active];
  }
  let changed = 0;

  for (const range of ranges) {
    if (!range) continue;
    const values = range.getValues() as any[][];
    if (!Array.isArray(values)) continue;
    let formulas: any[][] = [];
    try { formulas = range.getFormulas?.() ?? []; } catch { formulas = []; }
    const ir = range.getRange?.();
    if (!ir) continue;
    for (let ri = 0; ri < values.length; ri++) {
      const row = values[ri] ?? [];
      for (let ci = 0; ci < row.length; ci++) {
        const raw = row[ci] && typeof row[ci] === "object" ? (row[ci] as any).v ?? row[ci] : row[ci];
        if (typeof raw !== "string") continue;
        // 公式格不能被结果值覆盖；只改真正的文本格
        const f = formulas[ri]?.[ci];
        if (typeof f === "string" && f.startsWith("=")) continue;
        const r = normalizeNumericText(raw);
        if (!r) continue;
        const one = sheet.getRange(ir.startRow + ri, ir.startColumn + ci);
        one.setValue(r.value);
        if (r.percent) {
          try { one.setNumberFormat("0.00%"); } catch { /* ignore */ }
        }
        changed++;
      }
    }
  }
  return { changed };
}
