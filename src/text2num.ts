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
    const newValues = values.map((row) =>
      row.map((cell) => {
        const raw = cell && typeof cell === "object" ? cell.v ?? cell : cell;
        if (typeof raw !== "string") return raw;
        const r = normalizeNumericText(raw);
        if (!r) return raw;
        changed++;
        return r.value;
      })
    );
    if (changed > 0) range.setValues(newValues);
  }
  return { changed };
}
