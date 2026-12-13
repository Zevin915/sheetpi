/**
 * date-extract 的纯函数分析器（QA 15）：一列原始值/显示值 → 逐行判定，产出
 * 失败原因（哪一行不是日期 / 多数是普通数字）。不 import 引擎模块，Node 可单测
 * （scripts/test-qa-p1.ts）；ops.ts 的 extractDateColumnWith 调它并把结果变成
 * toast + 判别联合返回值。
 */
import { parseDateCell } from "./cellRef";

/** 显示串是不是「纯数字」（没有套任何格式的 45000 / 45,000.50 / 12% 这类）。
 *  带日期格式的显示串（2026-12-31、2024.03.10、Mar 10、2024年3月）都不是纯数字 */
export function showsPlainNumber(shown: string): boolean {
  let s = shown.trim();
  if (!s) return true;   // 无显示串按纯数字处理（保守拒判）
  s = s.replace(/[\s,￥¥$€£]/g, "");
  if (/^-?\d+(\.\d+)?%$/.test(s)) return false;          // 百分比格式
  if (/^\d{4}\.\d{1,2}\.\d{1,2}$/.test(s)) return false; // yyyy.m.d 点分日期
  if (/[^\d.\-]/.test(s)) return false;                   // 含字母/年月日/斜杠等 → 有格式
  return /^-?\d+(\.\d+)?$/.test(s);
}

export interface DateColumnFailure {
  reason: "rowNotDate" | "noDate" | "mostlyNumbers";
  /** rowNotDate：第一处不是日期的行（1 基工作表行号）与原值 */
  row?: number;
  value?: string;
  /** mostlyNumbers：普通数字数 / 日期数 */
  plain?: number;
  date?: number;
}

export interface DateColumnAnalysis {
  /** 数据从第几行开始（首行是表头时为 1） */
  dataStart: number;
  dateCount: number;
  plainNumbers: number;
  failure?: DateColumnFailure;
}

/**
 * 逐行分析。输入是 readRangeBlocks 的两列：raws（原始值，用于判定和解析——
 * 显示串 `2024.03.10` 会让 parseDateCell 误判整列失败，QA 15 的根因之一）和
 * displays（显示值，用于普通数字判定：带日期格式的显示串含 - / 年月日）。
 */
export function analyzeDateColumn(raws: any[], displays: any[], startRow: number): DateColumnAnalysis {
  const parsed = raws.map(parseDateCell);
  // 这一格的显示串：readRangeBlocks 没给显示值时退回原始值
  const shownAt = (i: number) => (displays[i]?.[0] == null ? String(raws[i] ?? "") : String(displays[i][0]));
  // 这一格「像不像普通数字」（金额列，W7）：
  //  - 解析不出日期的格看显示串（1200.5、890 这类纯数字显示就按普通数字算，先记数不判失败）；
  //  - 解析得出日期的格，只在原始值是数字且显示还是纯数字时才算（45000 这类序列号被当金额存）
  const plainLike = (i: number) =>
    parsed[i] ? typeof raws[i] === "number" && showsPlainNumber(shownAt(i)) : showsPlainNumber(shownAt(i));
  const hasHeader =
    parsed[0] === null
    && String(raws[0] ?? "").trim() !== ""
    && !showsPlainNumber(shownAt(0))
    // 下方有日期（旧规则）或者有普通数字（W7：金额列的表头，下方一格日期都解析不出）都算表头
    && (parsed.slice(1).some(Boolean) || raws.some((_, i) => i > 0 && plainLike(i)));
  const dataStart = hasHeader ? 1 : 0;
  let dateCount = 0;
  let plainNumbers = 0;
  for (let i = dataStart; i < raws.length; i++) {
    const raw = raws[i];
    const empty = raw === null || raw === undefined || String(raw).trim() === "";
    if (empty) continue;
    if (!parsed[i]) {
      // W7（Windows 回归）：金额这类普通数字不在 parseDateCell 的序列号区间（20000–80000），
      // 解析不出——不能像文本一样当场判 rowNotDate，要先记成普通数字，让列级的多数判定说话
      if (showsPlainNumber(shownAt(i))) { plainNumbers++; continue; }
      return { dataStart, dateCount, plainNumbers, failure: { reason: "rowNotDate", row: startRow + i + 1, value: String(raw) } };
    }
    // 显示值用于「普通数字」判定：带日期格式的显示串不是纯数字（含年月日、- / 分隔、
    // yyyy.m.d 点分、英文月份等），纯数字显示（45000、45000.50、12%）才要拒判
    if (plainLike(i)) plainNumbers++;
    dateCount++;
  }
  // W7：多数判定放在 noDate 之前——纯数字列一格日期都没有（dateCount=0）也要报
  // mostlyNumbers（可行动：先设日期格式或改选日期列），不能落到 noDate / rowNotDate
  if (plainNumbers > 0 && plainNumbers >= dateCount) {
    return { dataStart, dateCount, plainNumbers, failure: { reason: "mostlyNumbers", plain: plainNumbers, date: dateCount } };
  }
  if (!dateCount) return { dataStart, dateCount, plainNumbers, failure: { reason: "noDate" } };
  return { dataStart, dateCount, plainNumbers };
}
