// 公式相对引用平移：共享公式展开、排序搬行时复用。
// 只处理 A1 引用；跳过字符串与单引号工作表名，保留 $ 绝对引用。
// 带表名前缀的引用（Q1!B2、'My Sheet'!A1、Q1!A1:B2）只平移引用部分，表名保持不变。

const REF = /^(\$?)([A-Za-z]{1,3})(\$?)(\d+)/;
const WORD = /[A-Za-z0-9_.]/;

/** 引用是否允许平移的判定矩形（0 基、含端点）。排序搬行用：矩形 = 参与排序的数据行区域。 */
export interface ShiftBounds { r0: number; r1: number; c0: number; c1: number; }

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
 *
 * bounds（排序搬行用）：给了 bounds 时只平移「完整落在矩形内」的引用（单格引用看自身；
 * A1:B2 区域引用要两个端点都在矩形内），矩形外的引用原样保留。
 * 语义依据（Excel 排序行为）：排序只搬走区域内的行，指向区域外的引用不该被改写——
 * shift-all 会把「指向区域外的相对引用」平移出界/错位，产生 #REF!/#VALUE!（Windows 测试 D7 复现）。
 * 填充（Ctrl+D / 多选填充）不传 bounds，保持「所有相对引用整体平移」的填充语义。
 */
export function shiftFormula(formula: string, dr: number, dc: number, bounds?: ShiftBounds): string {
  if (!formula || (!dr && !dc)) return formula;
  const inside = (col1: number, row1: number) =>
    !bounds || ((row1 - 1 >= bounds.r0 && row1 - 1 <= bounds.r1 && col1 - 1 >= bounds.c0 && col1 - 1 <= bounds.c1));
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
          // 区域引用（A1:B2）：把第二个端点也解析出来，两个端点都在 bounds 内才整体平移
          let m2: RegExpMatchArray | null = null;
          let end2 = end;
          if (formula[end] === ":") {
            const cand = formula.slice(end + 1).match(REF);
            if (cand) {
              const after = formula[end + 1 + cand[0].length] ?? "";
              if (after !== "(" && after !== "!" && !WORD.test(after)) {
                m2 = cand;
                end2 = end + 1 + cand[0].length;
              }
            }
          }
          const c1 = colToNum(m[2]);
          const r1 = Number(m[4]);
          const c2 = m2 ? colToNum(m2[2]) : c1;
          const r2 = m2 ? Number(m2[4]) : r1;
          if (!inside(c1, r1) || !inside(c2, r2)) {
            out += formula.slice(i, end2); // 引用不全在矩形内：原样保留
            i = end2;
            continue;
          }
          const absCol = m[1] === "$";
          const absRow = m[3] === "$";
          const col = c1 + (absCol ? 0 : dc);
          const row = r1 + (absRow ? 0 : dr);
          if (col < 1 || row < 1) out += "#REF!";
          else out += `${absCol ? "$" : ""}${numToCol(col)}${absRow ? "$" : ""}${row}`;
          if (m2) {
            const absCol2 = m2[1] === "$";
            const absRow2 = m2[3] === "$";
            const colB = colToNum(m2[2]) + (absCol2 ? 0 : dc);
            const rowB = Number(m2[4]) + (absRow2 ? 0 : dr);
            if (colB < 1 || rowB < 1) out += `:#REF!`;
            else out += `:${absCol2 ? "$" : ""}${numToCol(colB)}${absRow2 ? "$" : ""}${rowB}`;
            i = end2;
            continue;
          }
          i = end;
          continue;
        }
      }
    }
    out += ch; i++;
  }
  return out;
}
