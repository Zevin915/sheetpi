// 排序：对选中区域按活动列升/降序（含表头行时不排第一行）
// 排序在快照层整行搬移，保留公式/样式/数字格式（s 随单元格对象一起搬）。
//
// 公式平移语义（与 Excel 一致，2026-12-13 Windows 测试 D7 后定稿）：
//  1) 公式里的相对引用只有在「引用完整落在参与排序的数据行矩形内」时才按行位移平移
//     ——引用跟着它指向的数据一起走，行内公式（=A2*2）排序后仍配对同一行的数据；
//  2) 指向排序区域外的引用原样保留（Excel 排序不改写区域外引用；shift-all 会把它们
//     平移出界/错位，产生 #REF!/#VALUE!，实测复现）；$ 锁定的部分照旧不动；
//  3) 共享公式（si 组，Univer 拖动填充产生）只要有成员被搬动，整组就地展开成普通公式
//     ——组内成员与锚点的相对偏移在搬移后失配，展开是最稳妥的等价处理。
import { getAPI } from "./univer";
import { shiftFormula, type ShiftBounds } from "./formula";
import { t, tf, getLang } from "./i18n";
import { captureSheetFilters, restoreSheetFilters } from "./features/sheetFilter";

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

  // 筛选生效时也要排序：把引擎里的筛选（范围 / 条件 / 被筛掉的行）先写进快照，重建后按快照恢复
  captureSheetFilters(api, snap);
  // 被筛选隐藏的行会随排序搬走：清掉排序范围内的筛选隐藏标记，重建后由恢复的筛选按新数据重新决定可见性
  const af: any = sd.autoFilter;
  const filterHidden = new Set<number>(Array.isArray(af?.hiddenRows) ? af.hiddenRows.map(Number) : []);
  if (filterHidden.size) {
    for (let r = r0; r < r0 + height; r++) {
      if (!filterHidden.has(r)) continue;
      const rd = sd.rowData?.[r];
      if (rd && typeof rd === "object" && rd.hd) delete rd.hd;
    }
  }

  const cellData: any = sd.cellData ?? (sd.cellData = {});

  // 参与排序的数据行矩形（原始坐标，0 基含端点）：公式平移时只动指向矩形内的引用
  const bodyBounds: ShiftBounds = { r0: r0 + first, r1: r0 + height - 1, c0, c1: c0 + width - 1 };

  // —— 共享公式（si）展开：组内任一成员在搬移矩形内 → 整组成员就地物化成普通公式 ——
  // 成员公式 = 组内带 f 的成员的公式按成员相对偏移平移（OOXML 共享公式语义）；
  // 不展开的话，锚点与成员各自位移后组内偏移失配，重算出 #REF!/错值，且 si-only 成员
  // 带着旧缓存值走（v 不再可信）。展开后删 v/t 由引擎统一重算。
  const siMembersBySi = new Map<string, { r: number; c: number }[]>();
  for (const rk of Object.keys(cellData)) {
    const rowObj = cellData[rk];
    if (!rowObj || typeof rowObj !== "object") continue;
    for (const ck of Object.keys(rowObj)) {
      const cell = rowObj[ck];
      if (cell && typeof cell === "object" && typeof cell.si === "string" && cell.si) {
        const list = siMembersBySi.get(cell.si) ?? [];
        list.push({ r: Number(rk), c: Number(ck) });
        siMembersBySi.set(cell.si, list);
      }
    }
  }
  // 需要展开的组：矩形内有成员，且组里存在带 f 的成员（按原始快照判定，作为展开基准）；悬空 si 保持原样
  const siBase = new Map<string, { r: number; c: number }>();
  const derefSi = new Set<string>();
  {
    const inBody = (r: number, c: number) => r >= bodyBounds.r0 && r <= bodyBounds.r1 && c >= bodyBounds.c0 && c <= bodyBounds.c1;
    for (const [si, members] of siMembersBySi) {
      if (!members.some((m) => inBody(m.r, m.c))) continue;
      const base = members.find((m) => typeof cellData[String(m.r)]?.[String(m.c)]?.f === "string");
      if (!base) continue;
      siBase.set(si, base);
      derefSi.add(si);
    }
  }
  const materializeSi = (r: number, c: number, cell: any): any => {
    const si = cell.si as string;
    const next = { ...cell };
    delete next.si;
    if (typeof next.f !== "string") {
      const base = siBase.get(si);
      if (base && !(base.r === r && base.c === c)) {
        const baseCell = cellData[String(base.r)]?.[String(base.c)];
        if (typeof baseCell?.f === "string") {
          // 组内带 f 成员的公式已是按它自身位置平移过的版本；再按「自己 − 它」的偏移平移即得本成员公式
          next.f = shiftFormula(String(baseCell.f), r - base.r, c - base.c);
        }
      }
      // 找不到基准成员时保持原样（悬空组，引擎按旧逻辑处理）
    }
    delete next.ref; // 共享范围标记随组失效
    return next;
  };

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

  // 先物化搬移矩形内的 si 成员（写回 cellData），后续按普通公式格搬移；
  // 矩形外的同组成员也一并展开（引用文本保持搬移前的样子，与 Excel「区域外公式不改写」一致）
  if (derefSi.size) {
    for (const [si, members] of siMembersBySi) {
      if (!derefSi.has(si)) continue;
      for (const m of members) {
        const rowObj = cellData[String(m.r)];
        const cell = rowObj?.[String(m.c)];
        if (!cell || typeof cell !== "object" || typeof cell.si !== "string") continue;
        rowObj[String(m.c)] = materializeSi(m.r, m.c, cell);
      }
    }
  }

  const sortedRows = keyed.map((k, targetIndex) => {
    const targetRow = r0 + first + targetIndex;
    const dr = targetRow - k.sourceRow;
    return Array.from({ length: width }, (_, ci) => {
      let cell = cellAt(k.sourceRow, c0 + ci);
      if (cell && typeof cell === "object" && typeof cell.f === "string") {
        cell = { ...cell, f: shiftFormula(cell.f, dr, 0, bodyBounds) };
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

  // 重建后按快照恢复筛选：需要工作表已激活，故放在 setActiveSheet 之后
  restoreSheetFilters(api, snap);

  return { sorted: true, rows: body.length, skippedHeader: first === 1 };
}
