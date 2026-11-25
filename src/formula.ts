// 公式相对引用平移：共享公式展开、排序搬行时复用。
// 只处理 A1 引用；跳过字符串与单引号工作表名，保留 $ 绝对引用。
// 带表名前缀的引用（Q1!B2、'My Sheet'!A1、Q1!A1:B2）只平移引用部分，表名保持不变。

const REF = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)/;
const WORD = /[A-Za-z0-9_.]/;

function colToNum(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
function numToCol(n: number): string {
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * 把公式里的相对 A1 引用整体平移 (dr, dc)。
 * - `$` 锁定的行/列不动；
 * - `"字符串"` 与 `'工作表名'` 内的文本不处理；
 * - 平移出 1 行/列/边界时写 `#REF!`；
 * - 函数名（后接 `(`）不处理。
 */
export function shiftFormula(formula: string, dr: number, dc: number): string {
  if (!formula || (!dr && !dc)) return formula;
  let out = "";
  let i = 0;
  while (i < formula.length) {
    const ch = formula[i];
    if (ch === '"') {
      out += ch; i++;
      while (i < formula.length) {
        const c = formula[i];
        out += c; i++;
        if (c === '"') {
          if (formula[i] === '"') { out += '"'; i++; continue; }
          break;
        }
      }
      continue;
    }
    if (ch === "'") {
      out += ch; i++;
      while (i < formula.length) {
        const c = formula[i];
        out += c; i++;
        if (c === "'") {
          if (formula[i] === "'") { out += "'"; i++; continue; }
          break;
        }
      }
      continue;
    }
    const prev = i > 0 ? formula[i - 1] : "";
    if ((ch === "$" || /[A-Za-z]/.test(ch)) && !WORD.test(prev)) {
      const m = formula.slice(i).match(REF);
      if (m) {
        const end = i + m[0].length;
        const next = formula[end] ?? "";
        // LOG10(...) 这类函数名不是单元格引用；A1( 则不是合法引用。
        // Q1!A1、v1!B2 里的 Q1 / v1 是未加引号的工作表名（Excel 写简单表名不加引号），
        // 长得像单元格引用，但后面紧跟 "!"：它是表名，不能平移；只平移 "!" 之后的引用。
        if (next !== "(" && next !== "!" && !WORD.test(next)) {
          const absCol = m[1] === "$";
          const absRow = m[3] === "$";
          const col = colToNum(m[2]) + (absCol ? 0 : dc);
          const row = Number(m[4]) + (absRow ? 0 : dr);
          if (col < 1 || row < 1) out += "#REF!";
          else out += `${absCol ? "$" : ""}${numToCol(col)}${absRow ? "$" : ""}${row}`;
          i = end;
          continue;
        }
      }
    }
    out += ch; i++;
  }
  return out;
}
