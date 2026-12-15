/**
 * 字符转文字（数字 → 文本存储）：text2num 的相反方向。把选区里的数字格批量转成
 * FORCE_STRING 文本存储，保存 xlsx 后 Excel 语义下左上角出现绿色小三角（「数字存为文本」标记）。
 *
 * 为什么要有专门通道（QA 字符转文字 2026-12-15）：之前没有这个功能，模型只能 read-range 读出
 * 数字、再用 write-range / range.write 回写字符串。这条链上字符串会再过一遍引擎自动识别——
 * 实测 ≤16 位有效数字的数字串被重新识别成数字（转换悄悄失败，无绿三角），≥17 位有效数字的
 * 长尾串（浮点尾数）例外地留成文本。这正是「同一列一部分格转成功了、一部分没成功，跟数值形态
 * 对不上」的根因：成败只取决于「数字串写回引擎时会不会被重新识别」，与行列无关。read 后原样
 * 回传数字、或 asText 下数字仍走原样通道（writeValues 规则 3 在 asText 之前），都是同一条链。
 *
 * 专门通道直接对引擎里的原始值做 { v: String(v), t: 4 } 强制文本，不再过自动识别，与
 * write-range 文本通道（src/writeValues.ts）的存储语义一致；卡号那套编号保护不受影响——
 * 本模块只动「引擎里已是数字」的格，编号型字符串本来就不是数字。
 *
 * 结构照 cellRead.ts：纯函数（planNumbersToText）Node 可单测；执行器 numbersToTextWith(sheet)
 * 只吃引擎对象，不 import univer（那会拖进 Univer UI 包，Node 里跑不起来），调用方传活动表。
 */
import { isDateNumberFormat } from "./numeric";
import { FORCE_STRING } from "./writeValues";

export interface NumToTextStats {
  /** 转成文本的数字格数 */
  converted: number;
  /** 跳过的公式格（公式不能被结果值覆盖，与 text2num 同规则） */
  formulas: number;
  /** 跳过的日期 / 时间格式格（序列号转成文本会从 2025-12-09 变成 46000，属破坏性误伤） */
  dateFmt: number;
}

export interface NumToTextPlan {
  /** 要转的格（相对矩阵的 0 基行列）与要写入的文本 */
  cells: { r: number; c: number; text: string }[];
  stats: NumToTextStats;
}

/**
 * 纯决策（Node 可单测）：输入 getCellDatas() 的原始格矩阵和 getNumberFormats() 的格式矩阵，
 * 输出要转的格清单。判定顺序：公式格 → 日期格式格 → 有限数字。其余（文本 / 已是 FORCE_STRING、
 * 布尔、错误值、空、富文本）一律不动。
 */
export function planNumbersToText(cells: any[][], formats: string[][]): NumToTextPlan {
  const out: NumToTextPlan = { cells: [], stats: { converted: 0, formulas: 0, dateFmt: 0 } };
  if (!Array.isArray(cells)) return out;
  for (let r = 0; r < cells.length; r++) {
    const row = cells[r] ?? [];
    for (let c = 0; c < row.length; c++) {
      const cell = row[c];
      const v = cell == null ? null : typeof cell === "object" ? (cell.v === undefined ? null : cell.v) : cell;
      const f = cell != null && typeof cell === "object" ? cell.f : null;
      if (typeof f === "string" && f) { out.stats.formulas++; continue; }
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      if (isDateNumberFormat(formats?.[r]?.[c])) { out.stats.dateFmt++; continue; }
      out.cells.push({ r, c, text: String(v) });
    }
  }
  out.stats.converted = out.cells.length;
  return out;
}

/**
 * 执行器：把 sheet 当前选区（或活动格）里的数字格批量转成文本。选区解析与 text2num 相同
 * （getActiveRangeList 的多选区都处理）。逐格 setValue 只动转的格——不整块 setValues，
 * 公式 / 文本 / 富文本格完全不碰。撤销由调用方包 runUndoGrouped（与 text2num 同约定）。
 */
export function numbersToTextWith(sheet: any): { changed: number; skippedFormulas: number; skippedDates: number } {
  const none = { changed: 0, skippedFormulas: 0, skippedDates: 0 };
  if (!sheet) return none;
  const sel = sheet.getSelection?.();
  const rangeList = sel?.getActiveRangeList?.();
  let ranges: any[] = [];
  try { ranges = rangeList?.getRanges?.() ?? []; } catch { ranges = []; }
  if (!ranges.length) {
    const active = sel?.getActiveRange?.();
    if (active) ranges = [active];
  }
  let changed = 0, skippedFormulas = 0, skippedDates = 0;
  for (const range of ranges) {
    if (!range) continue;
    let cells: any[][] = [];
    try { cells = range.getCellDatas?.() ?? []; } catch { cells = []; }
    if (!cells.length) continue;
    let formats: string[][] = [];
    try { formats = range.getNumberFormats?.() ?? []; } catch { formats = []; }
    const ir = range.getRange?.();
    if (!ir) continue;
    const plan = planNumbersToText(cells, formats);
    for (const { r, c, text } of plan.cells) {
      sheet.getRange(ir.startRow + r, ir.startColumn + c).setValue({ v: text, t: FORCE_STRING });
    }
    changed += plan.stats.converted;
    skippedFormulas += plan.stats.formulas;
    skippedDates += plan.stats.dateFmt;
  }
  return { changed, skippedFormulas, skippedDates };
}
