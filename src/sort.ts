// 排序：对选中区域按活动列升/降序（含表头行时不排第一行）
// 排序在快照层整行搬移，保留公式/样式；公式按行位移做相对引用平移。
import { getAPI } from "./univer";
import { shiftFormula } from "./formula";
import { t, tf, getLang } from "./i18n";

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
function isEmpty(v: any): boolean {
  return v === null || v === undefined || (typeof v === "string" && v.trim() === "");
}
/** 比较器：数值 < 文本；空值由调用方单独处理（永远最后，与方向无关） */
function cmp(a: any, b: any): number {
  const na = typeof a === "number";
  const nb = typeof b === "number";
  if (na && nb) return (a as number) - (b as number);
  if (na) return -1;
  if (nb) return 1;
  // 文本排序的 locale 跟界面语言走（中文按拼音、英文按字母）；数值比较不受影响
  return String(a).localeCompare(String(b), getLang() === "zh-CN" ? "zh-Hans-CN" : "en", { numeric: true });
}

export async function sortSelection(direction: "asc" | "desc"): Promise<SortResult> {
  const api = getAPI() as any;
  const wb = api.getActiveWorkbook();
  if (!wb) return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.noWorkbook") };
  let range = getActiveRange();
  if (!range) return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.selectRangeFirst") };

  const sheet = range.getWorksheet?.() ?? wb.getActiveSheet();
  if (!sheet) return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.sheetNotFound") };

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

  const r0 = range.getRow(), c0 = range.getColumn();
  const height = range.getHeight(), width = range.getWidth();
  if (height < 2 || width < 1) {
    return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.tooFewRows") };
  }

  // 筛选生效时整行搬移会把筛选范围和隐藏行错位（排序后筛选被清掉、行还藏着），直接拒绝
  try {
    if ((sheet as any).getFilter?.()) {
      return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.filterActive") };
    }
  } catch { /* 读不到筛选状态时不拦截 */ }
  try {
    const raw: any = (sheet as any).getSheet?.();
    for (let r = r0; r < r0 + height; r++) {
      // getRowVisible 同时覆盖手动隐藏和筛选隐藏；退化用行数据里的 hd
      const visible = typeof raw?.getRowVisible === "function" ? raw.getRowVisible(r) : raw?.getRowManager?.().getRow(r)?.hd !== 1;
      if (visible === false) {
        return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.hiddenRows") };
      }
    }
  } catch { /* 读不到隐藏状态时不拦截 */ }

  // 合并检查必须在选区扩展之后：单格/单列选区扩展后可能覆盖合并区
  try {
    const merges = sheet.getMergedRanges?.() ?? [];
    const r1 = range.getLastRow(), c1 = range.getLastColumn();
    for (const m of merges) {
      const ms = m as any;
      const mr0 = ms.startRow ?? ms.getRow?.(), mr1 = ms.endRow ?? ms.getLastRow?.();
      const mc0 = ms.startColumn ?? ms.getColumn?.(), mc1 = ms.endColumn ?? ms.getLastColumn?.();
      if (mr0 != null && mc0 != null && mr1 != null && mc1 != null &&
          mr0 <= r1 && mr1 >= r0 && mc0 <= c1 && mc1 >= c0) {
        return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.hasMergedCells") };
      }
    }
  } catch { /* 取不到合并信息时不拦截 */ }

  let values: any[][];
  try { values = range.getValues(); } catch { values = []; }
  if (!Array.isArray(values) || values.length < 2) {
    return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.emptyRange") };
  }

  // 排序键用原始值：getValues() 对带数字格式的格子返回格式化后的显示串（如 "1,200.00"），
  // 按字符串比较会把 1200 排到 900 前面；getCellDatas().v 是未格式化的原始值。
  // 公式格的 datas.f 有值、v 是旧缓存，改用 getValues() 对应位置的值（公式计算结果）。
  let keys: any[][];
  try {
    const datas: any[][] = range.getCellDatas();
    keys = values.map((row, ri) => row.map((_, ci) => {
      const cell = datas?.[ri]?.[ci];
      if (cell && typeof cell === "object" && typeof cell.f === "string" && cell.f) {
        return rawVal(values[ri]?.[ci]);
      }
      return cell == null ? null : rawVal(cell.v);
    }));
  } catch {
    keys = values.map((row) => row.map(rawVal));
  }

  // 排序键列：活动单元格所在列，退化为选区首列
  let keyCol = c0;
  try {
    const cell = sheet.getActiveCell?.();
    if (cell && cell.getColumn() != null) {
      const ac = cell.getColumn();
      if (ac >= c0 && ac <= range.getLastColumn()) keyCol = ac;
    }
  } catch { /* ignore */ }
  const keyOffset = keyCol - c0;

  const header = keys[0];
  const bodyVals = keys.slice(1);
  const nonEmptyBody = bodyVals.flat().filter((v) => !isEmpty(v));
  const bodyHasNumber = nonEmptyBody.some((v) => typeof v === "number");
  // 纯文本表也要识别表头：首行全非空文本、下方全文本时按表头处理（否则首行会被卷入排序）
  const bodyAllText = nonEmptyBody.length > 0 && nonEmptyBody.every((v) => typeof v === "string");
  const headerIsText = header.every((v) => v === null || v === undefined || v === "" || typeof v === "string") &&
    header.some((v) => typeof v === "string" && v.trim() !== "");
  const first = values.length > 1 && headerIsText && (bodyHasNumber || bodyAllText) && !isEmpty(header[keyOffset]) ? 1 : 0;
  const body = keys.slice(first);
  if (body.length < 2) {
    return { sorted: false, rows: body.length, skippedHeader: first === 1, message: t("sort.tooFewRows") };
  }

  // 快照层搬行：保留 v/f/s；createWorkbook 会重算公式，因此移动过的公式去掉缓存值
  let snap: any;
  try { snap = await wb.save(); } catch { return { sorted: false, rows: 0, skippedHeader: first === 1, message: t("sort.snapshotReadFailed") }; }
  if (!api.getActiveWorkbook() || api.getActiveWorkbook().getId() !== wb.getId()) {
    return { sorted: false, rows: 0, skippedHeader: first === 1, message: t("sort.workbookSwitched") };
  }
  const sheets: any[] = Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets ?? {});
  const sd: any = sheets.find((s) => s.id === sheet.getSheetId()) ?? sheets[0];
  if (!sd) return { sorted: false, rows: 0, skippedHeader: first === 1, message: t("sort.sheetSnapshotMissing") };
  const cellData: any = sd.cellData ?? (sd.cellData = {});

  const cellAt = (r: number, c: number) => cellData?.[r]?.[c] ?? null;
  const keyed = body.map((row, i) => ({ row, i, sourceRow: r0 + first + i }));
  const dir = direction === "desc" ? -1 : 1;
  keyed.sort((a, b) => {
    const va = rawVal(a.row[keyOffset]);
    const vb = rawVal(b.row[keyOffset]);
    const ea = isEmpty(va), eb = isEmpty(vb);
    if (ea && eb) return a.i - b.i;
    if (ea) return 1; // 空值永远最后，不受升降序影响
    if (eb) return -1;
    const c = cmp(va, vb);
    return c !== 0 ? c * dir : a.i - b.i;
  });

  const sortedRows = keyed.map((k, targetIndex) => {
    const targetRow = r0 + first + targetIndex;
    const dr = targetRow - k.sourceRow;
    return Array.from({ length: width }, (_, ci) => {
      let cell = cellAt(k.sourceRow, c0 + ci);
      if (cell && typeof cell === "object" && typeof cell.f === "string") {
        cell = { ...cell, f: shiftFormula(cell.f, dr, 0) };
        // 缓存的旧值对应旧位置；去掉后由 Univer 重算，避免显示错值
        delete cell.v;
        delete cell.t;
      }
      return cell && typeof cell === "object" ? { ...cell } : cell;
    });
  });

  // 清空原数据行范围内的单元格，再写回排序后的行（选区外内容保持不动）
  for (let r = r0 + first; r < r0 + height; r++) {
    const rowObj = cellData[String(r)];
    if (!rowObj) continue;
    for (let c = c0; c < c0 + width; c++) delete rowObj[String(c)];
    if (!Object.keys(rowObj).length) delete cellData[String(r)];
  }
  sortedRows.forEach((row, i) => {
    const targetRow = r0 + first + i;
    row.forEach((cell, ci) => {
      if (!cell) return;
      (cellData[String(targetRow)] ??= {})[String(c0 + ci)] = cell;
    });
  });

  const activeSheetId = sheet.getSheetId();
  const wbId = wb.getId();
  try {
    // createWorkbook 不允许同 id 已存在：先释放当前工作簿再按快照重建
    api.disposeUnit(wbId);
    api.createWorkbook(snap);
  } catch (e: any) {
    return { sorted: false, rows: 0, skippedHeader: first === 1, message: tf("sort.writeBackFailed", { msg: e?.message ?? String(e) }) };
  }
  try {
    const wb2 = api.getActiveWorkbook();
    const sh2 = wb2?.getSheetBySheetId?.(activeSheetId) ?? wb2?.getActiveSheet?.();
    if (sh2) {
      wb2.setActiveSheet(sh2);
      sh2.setActiveRange(sh2.getRange(r0, c0, height, width));
    }
  } catch { /* 选区恢复失败不影响数据 */ }

  return { sorted: true, rows: body.length, skippedHeader: first === 1 };
}
