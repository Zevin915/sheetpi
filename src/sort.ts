// 排序：对选中区域按活动列升/降序（含表头行时不排第一行）
//
// 落盘方式（QA 07，fixplan 2.2 A）：保留原排序算法（行重排、shiftFormula、共享公式展开），
// 只把最后落盘一步从「整簿重建（disposeUnit + createWorkbook）」换成引擎内一次写回：
//   runUndoGrouped(() => { body.setValues(全 null); body.setValues(排序后矩阵); 筛选重算 })
// 理由：整簿重建让排序游离在撤销栈之外——撤销计数还减一，第一次 ⌘Z 撤掉的是排序之前那步，
// 排序结果原样留下（比「不能撤销」更糟）；重建还要手工恢复选区/滚动/筛选。先清空是必须的：
// setValues 对带样式的格是合并样式，不先清空会并进上一行残留的底色/边框；传 null 连样式一起删。
//
// 公式平移语义（与 Excel 一致，2026-12-13 Windows 测试 D7 后定稿，原样保留）：
//  1) 公式里的相对引用只有在「引用完整落在参与排序的数据行矩形内」时才按行位移平移
//  2) 指向排序区域外的引用原样保留；$ 锁定的部分照旧不动
//  3) 共享公式（si 组）只要有成员被搬动，整组就地展开成普通公式
import { getAPI } from "./univer";
import { shiftFormula, type ShiftBounds } from "./formula";
import { t, tf, getLang } from "./i18n";
import { runUndoGrouped, colLetter } from "./appHelpers";
import { expandCols, expandRows, headerDecision } from "./sortCore";

export interface SortResult {
  sorted: boolean;
  rows: number;
  skippedHeader: boolean;
  message?: string;
  /** 实际参与排序的区域（A1 写法）——选区扩展后可能比用户选的大 */
  sortedRange?: string;
  /** 排序键列（字母） */
  keyColumn?: string;
  /** 表头行是跳过了还是排进了数据体 */
  headerRow?: "skipped" | "included";
  /** 排序在引擎撤销栈上，一步可撤销 */
  undoable?: boolean;
  /** 数据块之外同行还有内容时的说明，如「J 列以右的数据没有参与排序」 */
  note?: string;
}

/** 排序选项：hasHeader 显式指定时跳过自动判定（task(sort) 的可选参数） */
export interface SortOptions { hasHeader?: boolean }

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

/** 某列在 [r0, r0+rows) 里是否有非空格（v/f/p 任一有值就算有内容；纯样式的空格不算） */
function colHasContent(sheet: any, r0: number, rows: number, c: number): boolean {
  try {
    const cells = sheet.getRange(r0, c, rows, 1).getCellDatas?.() ?? [];
    for (const row of cells) {
      for (const cell of row) {
        if (cell == null) continue;
        if (typeof cell !== "object") { if (String(cell).trim() !== "") return true; continue; }
        if (cell.v != null && String(cell.v).trim() !== "") return true;
        if (cell.f) return true;
        if (cell.p) return true;
      }
    }
  } catch { /* ignore */ }
  return false;
}

export async function sortSelection(direction: "asc" | "desc", opts: SortOptions = {}): Promise<SortResult> {
  const api = getAPI() as any;
  const wb = api.getActiveWorkbook();
  if (!wb) return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.noWorkbook") };
  let range = getActiveRange();
  if (!range) return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.selectRangeFirst") };

  const sheet = range.getWorksheet?.() ?? wb.getActiveSheet();
  if (!sheet) return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.sheetNotFound") };

  const maxRows = Number(sheet.getMaxRows?.() ?? 0);
  const maxCols = Number(sheet.getMaxColumns?.() ?? 0);
  let r0 = Number(range.getRow());
  let c0 = Number(range.getColumn());
  let height = Number(range.getHeight());
  let width = Number(range.getWidth());

  // 选区扩展（QA 07 B）：不再用 getDataRange() 的整行宽度（会把隔了空列的旁列卷进来）。
  // 新规则：从选中列向左右扩展，相邻列在选区行范围内有非空格就继续，整列空白就停；
  // 单格选区先沿活动列上下扩行，再向左右扩列。AI 明确给了多列 range 时不扩展。
  try {
    if (height === 1 && width === 1) {
      const re = expandRows((r) => colHasContent(sheet, r, 1, c0), r0, 1, maxRows);
      const ce = expandCols((c) => colHasContent(sheet, re.r0, re.rows, c), c0, 1, maxCols);
      r0 = re.r0; height = re.rows; c0 = ce.c0; width = ce.cols;
    } else if (width === 1) {
      const ce = expandCols((c) => colHasContent(sheet, r0, height, c), c0, 1, maxCols);
      c0 = ce.c0; width = ce.cols;
    }
  } catch { /* 扩展失败按原选区排 */ }

  if (height < 2 || width < 1) {
    return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.tooFewRows") };
  }

  // 合并检查在扩展之后：扩展后的范围可能覆盖合并区
  try {
    const merges = sheet.getMergedRanges?.() ?? [];
    const r1 = r0 + height - 1, c1 = c0 + width - 1;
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

  // 数据源：range.getCellDatas()——原始单元格数据（v、t、f、si、s、p），未经 numfmt 拦截器
  let cells: any[][] = [];
  try { cells = sheet.getRange(r0, c0, height, width).getCellDatas?.() ?? []; } catch { cells = []; }
  if (!cells.length || cells.length < 2) {
    return { sorted: false, rows: 0, skippedHeader: false, message: t("sort.emptyRange") };
  }

  // 数据块之外同行还有内容：回执和 toast 里说明（J 列以右的数据没有参与排序）
  const outside: string[] = [];
  try {
    for (let c = c0 + width; c < maxCols; c++) {
      if (colHasContent(sheet, r0, height, c)) { outside.push(tf("sort.outsideRight", { col: colLetter(c) })); break; }
    }
    for (let c = c0 - 1; c >= 0; c--) {
      if (colHasContent(sheet, r0, height, c)) { outside.push(tf("sort.outsideLeft", { col: colLetter(c) })); break; }
    }
  } catch { /* ignore */ }

  // 排序键用原始值；公式格用引擎缓存的计算结果（getCellDatas 的 v 在重算后是原始值，
  // 公式格 v 为空时读不到键，按空值处理——空值永远排最后，不会出错）
  const keys: any[][] = cells.map((row) => row.map((cell) => {
    if (cell == null) return null;
    if (typeof cell !== "object") return cell;
    return cell.v ?? null;
  }));

  // 排序键列：活动单元格所在列，退化为选区首列
  let keyCol = c0;
  try {
    const cell = sheet.getActiveCell?.();
    if (cell && cell.getColumn() != null) {
      const ac = cell.getColumn();
      if (ac >= c0 && ac <= c0 + width - 1) keyCol = ac;
    }
  } catch { /* ignore */ }
  const keyOffset = keyCol - c0;

  // 表头：显式 hasHeader 优先，否则自动判定（fixplan 2.2 C）
  let first: number;
  if (opts.hasHeader === true) first = height >= 2 ? 1 : 0;
  else if (opts.hasHeader === false) first = 0;
  else first = headerDecision(keys[0], keys.slice(1)) ? 1 : 0;
  const body = keys.slice(first);
  if (body.length < 2) {
    return {
      sorted: false, rows: body.length, skippedHeader: first === 1,
      headerRow: first === 1 ? "skipped" : "included",
      sortedRange: `${colLetter(c0)}${r0 + 1}:${colLetter(c0 + width - 1)}${r0 + height}`,
      keyColumn: colLetter(keyCol),
      message: t("sort.tooFewRows"),
      ...(outside.length ? { note: outside.join(" ") } : {}),
    };
  }

  const bodyBounds: ShiftBounds = { r0: r0 + first, r1: r0 + height - 1, c0, c1: c0 + width - 1 };

  // —— 共享公式（si）展开：组内任一成员在搬移矩形内 → 整组成员就地物化成普通公式 ——
  // （矩阵内成员；组锚点带 f，成员按与锚点的相对偏移还原公式）
  const siMembersBySi = new Map<string, { r: number; c: number }[]>();
  for (let r = 0; r < cells.length; r++) {
    const row = cells[r];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      if (cell && typeof cell === "object" && typeof cell.si === "string" && cell.si) {
        const list = siMembersBySi.get(cell.si) ?? [];
        list.push({ r, c });
        siMembersBySi.set(cell.si, list);
      }
    }
  }
  const siBase = new Map<string, { r: number; c: number }>();
  const derefSi = new Set<string>();
  {
    const inBody = (r: number) => r >= first && r <= cells.length - 1;
    for (const [si, members] of siMembersBySi) {
      if (!members.some((m) => inBody(m.r))) continue;
      const base = members.find((m) => typeof cells[m.r]?.[m.c]?.f === "string");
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
        const baseCell = cells[base.r]?.[base.c];
        if (typeof baseCell?.f === "string") {
          // 组内带 f 成员的公式已是按它自身位置平移过的版本；再按「自己 − 它」的偏移平移即得本成员公式
          next.f = shiftFormula(String(baseCell.f), r - base.r, c - base.c);
        }
      }
    }
    delete next.ref; // 共享范围标记随组失效
    return next;
  };
  if (derefSi.size) {
    for (const [si, members] of siMembersBySi) {
      if (!derefSi.has(si)) continue;
      for (const m of members) {
        const cell = cells[m.r]?.[m.c];
        if (!cell || typeof cell !== "object" || typeof cell.si !== "string") continue;
        cells[m.r][m.c] = materializeSi(m.r, m.c, cell);
      }
    }
  }

  // 行重排（算法不变：空值永远最后、locale 文本比较、同键保持原相对顺序）
  const keyed = body.map((row, i) => ({ row, i, sourceRow: r0 + first + i }));
  const dir = direction === "desc" ? -1 : 1;
  keyed.sort((a, b) => {
    const va = rawVal(a.row[keyOffset]);
    const vb = rawVal(b.row[keyOffset]);
    const ea = isEmpty(va), eb = isEmpty(vb);
    if (ea && eb) return a.i - b.i;
    if (ea) return 1;
    if (eb) return -1;
    const c = cmp(va, vb);
    return c !== 0 ? c * dir : a.i - b.i;
  });

  // 排序后的矩阵：每格只带 v、t、f、si、p、s；公式格去掉缓存的 v/t 让引擎重算，引用按行走平移
  const sortedRows = keyed.map((k, targetIndex) => {
    const targetRow = r0 + first + targetIndex;
    const dr = targetRow - k.sourceRow;
    return Array.from({ length: width }, (_, ci) => {
      let cell = cells[k.sourceRow - r0]?.[ci] ?? null;
      if (cell && typeof cell === "object") {
        if (typeof cell.f === "string" && cell.f) {
          cell = { ...cell, f: shiftFormula(cell.f, dr, 0, bodyBounds) };
          delete cell.v;
          delete cell.t;
        } else {
          cell = { ...cell };
        }
        // 只保留引擎认的键，去掉别的杂键
        const picked: any = {};
        for (const key of ["v", "t", "f", "si", "p", "s"]) if (cell[key] !== undefined) picked[key] = cell[key];
        cell = picked;
      }
      return cell;
    });
  });

  // 安全网备份：物化 si 之前的原始体矩阵（行数组浅拷贝，格对象还是原引用）
  const originalBody = cells.slice(first).map((row) => row.slice());
  const bodyRowCount = cells.length - first;
  const nullMatrix: any[][] = Array.from({ length: bodyRowCount }, () => Array.from({ length: width }, () => null));

  const bodyRange = sheet.getRange(r0 + first, c0, bodyRowCount, width);
  const sortedRangeA1 = `${colLetter(c0)}${r0 + 1}:${colLetter(c0 + width - 1)}${r0 + height}`;
  let writeErr: any = null;
  try {
    runUndoGrouped(() => {
      try {
        // 先清空再写：不先清空，上一行残留的底色/边框会并进来；null 连样式一起删
        bodyRange.setValues(nullMatrix);
        bodyRange.setValues(sortedRows);
        // 筛选模型一直活着：排序后重算一次，被筛掉的行跟着新数据走（同一个撤销分组）
        if (sheet.getFilter?.()) {
          void api.executeCommand?.("sheet.command.re-calc-filter", {
            unitId: wb.getId?.(), subUnitId: sheet.getSheetId?.(),
          });
        }
      } catch (e) {
        writeErr = e;
        // 安全网：同一个分组里把原始矩阵写回去，不留清空后的半成品
        try {
          bodyRange.setValues(nullMatrix);
          bodyRange.setValues(originalBody);
        } catch { /* 写不回去时保留 writeErr，由返回值上报 */ }
      }
    });
  } catch (e: any) {
    writeErr = writeErr ?? e;
  }
  if (writeErr) {
    return {
      sorted: false, rows: 0, skippedHeader: first === 1,
      headerRow: first === 1 ? "skipped" : "included",
      sortedRange: sortedRangeA1, keyColumn: colLetter(keyCol),
      message: tf("sort.writeBackFailed", { msg: writeErr?.message ?? String(writeErr) }),
      ...(outside.length ? { note: outside.join(" ") } : {}),
    };
  }

  return {
    sorted: true,
    rows: body.length,
    skippedHeader: first === 1,
    headerRow: first === 1 ? "skipped" : "included",
    sortedRange: sortedRangeA1,
    keyColumn: colLetter(keyCol),
    undoable: true,
    ...(outside.length ? { note: outside.join(" ") } : {}),
  };
}
