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
  const hasHeader = parsed[0] === null && String(raws[0] ?? "").trim() !== "" && parsed.slice(1).some(Boolean);
  const dataStart = hasHeader ? 1 : 0;
  let dateCount = 0;
  let plainNumbers = 0;
  for (let i = dataStart; i < raws.length; i++) {
    const raw = raws[i];
    const empty = raw === null || raw === undefined || String(raw).trim() === "";
    if (empty) continue;
    if (!parsed[i]) {
      return { dataStart, dateCount, plainNumbers, failure: { reason: "rowNotDate", row: startRow + i + 1, value: String(raw) } };
    }
    if (typeof raw === "number") {
      // 显示值用于「普通数字」判定：带日期格式的显示串不是纯数字（含年月日、- / 分隔、
      // yyyy.m.d 点分、英文月份等），纯数字显示（45000、45000.50、12%）才要拒判
      if (showsPlainNumber(displays[i]?.[0] == null ? "" : String(displays[i][0]))) plainNumbers++;
    }
    dateCount++;
  }
  if (!dateCount) return { dataStart, dateCount, plainNumbers, failure: { reason: "noDate" } };
  if (plainNumbers >= dateCount && plainNumbers > 0) {
    return { dataStart, dateCount, plainNumbers, failure: { reason: "mostlyNumbers", plain: plainNumbers, date: dateCount } };
  }
  return { dataStart, dateCount, plainNumbers };
}
