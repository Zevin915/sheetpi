/**
 * write-range 的逐格写入转换（QA 05/06）。纯函数、无 DOM 依赖，Node 可单测（scripts/test-qa-p1.ts）。
 *
 * 为什么是「定向保护」而不是「所有字符串默认按文本」：实跑确认引擎的自动识别覆盖日期、百分比、
 * 科学计数（`2026-12-31` → 46387 + yyyy-mm-dd；`12%` → 0.12 + 0%），把字符串一律按文本写会让
 * 日期列变成文本，date-extract、排序、图表全部跟着退化（fixplan 1.2）。所以只保护「一旦转成
 * 数字就丢信息的编号型字符串」，其余照旧交给引擎。
 *
 * 强制文本写 `{ v, t: 4 }`（CellValueType.FORCE_STRING），不是 `t: 1`：实跑确认目标格设了
 * `0.00` 这类数字格式时，`t: 1` 存的是字符串但显示/读回都是格式化后的 `123.00`，`t: 4` 在
 * numfmt 的 _formatCell 第一行就原样返回，显示和读回都是 `000123`（fixplan 2.3，实跑过）。
 */
import { isIdLikeNumberText } from "./numeric";

/** CellValueType.FORCE_STRING（@univerjs/core）：字面量字符串，数字格式不再套在显示上 */
export const FORCE_STRING = 4;

export interface WriteConversion {
  /** 与 values 同形状的写入矩阵，可直接交给 setValues */
  cells: any[][];
  /** 自动保留为文本的格（相对 values 的 0 基行列）——回执 textKept 用 */
  kept: { r: number; c: number }[];
  /** 以 = 开头、按文本写入的格——回执 formulaLike 用（QA 06） */
  formulaLike: { r: number; c: number }[];
}

/**
 * 逐格转换，按从上到下的顺序判定，命中即止（fixplan 2.3 的表）：
 *  1. null / undefined → null（清空）
 *  2. 空串 "" → 原样（引擎只清值不清格式，与现状一致）
 *  3. `'` + 纯数字串 → 去掉引号按文本写（Excel 的文本前缀语义，QA 59；只处理这一种是因为
 *     "'2024-01-01" 去掉引号后剩余部分会被引擎认成日期）
 *  4. 以 = 开头的字符串 → 文本（QA 06 默认值变更；要算公式用 formula-write），记入 formulaLike
 *  5. asText: true 时的字符串 → 文本（本次调用所有字符串都按文本写）
 *  6. 编号型字符串 → 文本，记入 kept
 *  7. 其他字符串（日期、百分比、金额……）→ 原样交给引擎，保持现有自动识别
 *  8. asText: true 时的有限数字 → 文本（QA 字符转文字 2026-12-15）：文档语义是「整段原始数据
 *     按文本写入、不做任何类型识别」，数字原样放行会让 asText 的转换悄悄丢一半——模型把
 *     read-range 读到的数字原样回传时，这些格一个都不会转。布尔不转（不是「字符」，TRUE/FALSE
 *     转文本会让统计公式直接断）；NaN / Infinity 保持数字原样（String 化会写出非法面值）。
 *  9. 数字、布尔 → 原样写
 */
export function convertWriteValues(values: any[][], opts: { asText?: boolean } = {}): WriteConversion {
  const cells: any[][] = [];
  const kept: { r: number; c: number }[] = [];
  const formulaLike: { r: number; c: number }[] = [];
  for (let r = 0; r < values.length; r++) {
    const row = values[r] ?? [];
    const out: any[] = [];
    for (let c = 0; c < row.length; c++) {
      const v = row[c];
      if (v === null || v === undefined) { out.push(null); continue; }
      if (typeof v === "string") {
        const t = v.trim();
        if (/^'\d+$/.test(t)) { out.push({ v: t.slice(1), t: FORCE_STRING }); continue; }
        if (t.startsWith("=")) { out.push({ v, t: FORCE_STRING }); formulaLike.push({ r, c }); continue; }
        if (opts.asText) { out.push({ v, t: FORCE_STRING }); continue; }
        if (isIdLikeNumberText(t)) { out.push({ v: t, t: FORCE_STRING }); kept.push({ r, c }); continue; }
        out.push(v);
        continue;
      }
      if (opts.asText && typeof v === "number" && Number.isFinite(v)) { out.push({ v: String(v), t: FORCE_STRING }); continue; }
      // 数字 / 布尔 / 其他：原样交给引擎
      out.push(v);
    }
    cells.push(out);
  }
  return { cells, kept, formulaLike };
}
