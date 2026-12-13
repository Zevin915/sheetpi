/**
 * 排序的纯函数部分（QA 07）：连续数据块扩展、表头判定。
 * 不 import 任何带 DOM/CSS 的模块，Node 可单测（scripts/test-qa-p1.ts）；
 * sort.ts 负责引擎读写（import 它会带上 Univer，不能进 Node 测试）。
 */

/**
 * 列扩展：从 [c0, c0+cols) 向左右扩展；colHas(c) 判断某列在行范围内是否有非空格，
 * 遇到整列空白就停。行扩展同理。这就是 Excel「扩展选定区域」按空列切开的语义：
 * 一张表中间有整列空（比如全空的备注列）时，空列两边会被切开只排一半——
 * 缓解是范围在回执/toast 里可见 + 排序一步可撤销，不为此退回整行宽度。
 */
export function expandCols(colHas: (c: number) => boolean, c0: number, cols: number, maxCols: number): { c0: number; cols: number } {
  let lo = c0, hi = c0 + cols - 1;
  while (lo - 1 >= 0 && colHas(lo - 1)) lo--;
  while (hi + 1 < maxCols && colHas(hi + 1)) hi++;
  return { c0: lo, cols: hi - lo + 1 };
}

export function expandRows(rowHas: (r: number) => boolean, r0: number, rows: number, maxRows: number): { r0: number; rows: number } {
  let lo = r0, hi = r0 + rows - 1;
  while (lo - 1 >= 0 && rowHas(lo - 1)) lo--;
  while (hi + 1 < maxRows && rowHas(hi + 1)) hi++;
  return { r0: lo, rows: hi - lo + 1 };
}

/**
 * 表头判定（fixplan 2.2 C）。满足 ① 或 ②，并且下方有数据，首行按表头处理：
 *  ① 存在至少一列，首格是非空文本，而（a）该列下方的非空格里数字占一半以上；或者
 *     （b）首行下方整块的非空格里数字占一半以上——不再要求首行每格都是文本。
 *     （b）是为「城市」加数字年份 2021–2027 这类表准备的：文本只占首行八分之一，
 *     逐列看没有一列同时满足「文本表头 + 数字列体」，但整块下方明显是数字数据；
 *  ② 纯文本表（原规则保留）：首行全是文本/空且至少一格非空文本，下方全是文本。
 * 输入是原始值矩阵（getCellDatas 的 v），不是显示串。
 * 首行本身是数据的两可场景（如「产品A|500」两列纯数据表）Excel 也分不清，
 * 缓解是 hasHeader 显式参数 + sortedRange 可见 + 排序一步可撤销。
 */
export function headerDecision(firstRow: any[], bodyRows: any[][]): boolean {
  const nonEmpty = (v: any) => !(v === null || v === undefined || (typeof v === "string" && v.trim() === ""));
  const hasTextHeader = firstRow.some((v) => typeof v === "string" && String(v).trim() !== "");
  if (!hasTextHeader) return false;
  const bodyNonEmpty = bodyRows.flat().filter(nonEmpty);
  if (!bodyNonEmpty.length) return false;
  // ①a 逐列：文本表头列下方数字占一半以上
  for (let c = 0; c < firstRow.length; c++) {
    const h = firstRow[c];
    if (typeof h !== "string" || h.trim() === "") continue;
    const below = bodyRows.map((row) => row[c]).filter(nonEmpty);
    if (!below.length) continue;
    const nums = below.filter((v) => typeof v === "number");
    if (nums.length / below.length > 0.5) return true;
  }
  // ①b 整块：首行有文本标签、下方主体以数字为主（> 一半；恰好一半的两列表
  // 更可能是「首行也是数据」，不跳）
  const numsAll = bodyNonEmpty.filter((v) => typeof v === "number");
  if (numsAll.length / bodyNonEmpty.length > 0.5) return true;
  // ② 纯文本表：首行全是文本/空，下方全是文本
  const headerAllTextish = firstRow.every((v) => !nonEmpty(v) || typeof v === "string");
  const bodyAllText = bodyNonEmpty.every((v) => typeof v === "string");
  return headerAllTextish && bodyAllText;
}
