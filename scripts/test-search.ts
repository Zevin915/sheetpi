// 查找替换纯逻辑回归：默认行为与改动前一致（不区分大小写、包含即命中）、
// 区分大小写 / 整个单元格匹配 / 通配符三个选项、正则特殊字符转义、空关键字、
// 显示值命中（百分比、日期、千分位）、公式命中、替换写回类型。
import {
  compileQuery, matchCell, computeReplacement, cellDisplayText,
  DEFAULT_SEARCH_OPTIONS, normalizeSearchOptions,
  type SearchOptions,
} from "../src/search";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const O = (p: Partial<SearchOptions> = {}): SearchOptions => ({ ...DEFAULT_SEARCH_OPTIONS, ...p });
const cq = (q: string, o: Partial<SearchOptions> = {}) => compileQuery(q, O(o));
/** 与 App.collectSearchHits 相同的调用方式：样式给 lookup 用 */
const hit = (cell: any, q: string, o: Partial<SearchOptions> = {}, styles: any = {}, includeFormula?: boolean) =>
  matchCell(cell, cq(q, o), styles, { includeFormula, displayTextOf: cellDisplayText }).hit;
const replaceable = (cell: any, q: string, o: Partial<SearchOptions> = {}, includeFormula?: boolean) =>
  matchCell(cell, cq(q, o), {}, { includeFormula, displayTextOf: cellDisplayText }).replaceable;

/* ---------- 1. 默认行为：不区分大小写、包含即命中（与改动前一致） ---------- */
assert(hit({ v: "Hello World" }, "world") === true, "默认不区分大小写");
assert(hit({ v: "Hello" }, "ell") === true, "默认包含即命中");
assert(hit({ v: "abc" }, "abcd") === false, "没包含就不命中");
assert(hit({ v: "散点图 ABC" }, "abc") === true, "中文混合大小写");
assert(hit({ v: null }, "a") === false, "空单元格不命中");
assert(hit({ v: undefined }, "") === false, "空关键字不命中任何内容");
assert(hit({ v: "abc" }, "  ") === false, "纯空白关键字不命中");
assert(cq("  ").ok === false, "compileQuery 空关键字 ok=false");

/* ---------- 2. 区分大小写 ---------- */
assert(hit({ v: "Hello" }, "hello", { caseSensitive: true }) === false, "区分大小写：小写查不到大写开头");
assert(hit({ v: "Hello" }, "Hello", { caseSensitive: true }) === true, "区分大小写：完全一致命中");
assert(hit({ v: "Hello" }, "ell", { caseSensitive: true }) === true, "区分大小写仍支持包含");

/* ---------- 3. 整个单元格匹配 ---------- */
assert(hit({ v: "abc" }, "b", { wholeCell: true }) === false, "整个匹配：部分包含不算");
assert(hit({ v: "abc" }, "abc", { wholeCell: true }) === true, "整个匹配：全等命中");
assert(hit({ v: "ABC" }, "abc", { wholeCell: true }) === true, "整个匹配默认仍不区分大小写");
assert(hit({ v: "ABC" }, "abc", { wholeCell: true, caseSensitive: true }) === false, "整个匹配+区分大小写组合");
assert(hit({ v: " abc " }, "abc", { wholeCell: true }) === false, "整个匹配：首尾空格也算内容");

/* ---------- 4. 通配符（默认关闭；关闭时 * ? 是普通字符） ---------- */
assert(hit({ v: "abcdef" }, "a*f", { wildcard: true }) === true, "通配符 * 任意多个字符");
assert(hit({ v: "abc" }, "a?c", { wildcard: true }) === true, "通配符 ? 单个字符");
assert(hit({ v: "ac" }, "a?c", { wildcard: true }) === false, "通配符 ? 必须占一个字符");
assert(hit({ v: "file-2024-txt" }, "file-*-txt", { wildcard: true }) === true, "通配符组合");
assert(hit({ v: "file-2024.txt" }, "file-*.txt", { wildcard: true }) === true, "通配符组合（点号是字面）");
assert(hit({ v: "abc" }, "a*c", { wildcard: true, wholeCell: true }) === true, "通配符+整个匹配命中");
assert(hit({ v: "xabc" }, "a*c", { wildcard: true, wholeCell: true }) === false, "通配符+整个匹配不命中");
assert(hit({ v: "a*b" }, "a*b") === true, "通配符关闭：* 按普通字符命中");
assert(hit({ v: "ab" }, "a*b") === false, "通配符关闭：* 不再是任意匹配");
assert(hit({ v: "a?b" }, "a?b") === true, "通配符关闭：? 按普通字符命中");
assert(hit({ v: "axb" }, "a?b") === false, "通配符关闭：? 不再是单字符匹配");

/* ---------- 5. 正则特殊字符一律按字面（转义） ---------- */
assert(hit({ v: "1.5 (kg)" }, "1.5 (kg)") === true, "点号和括号按字面命中");
assert(hit({ v: "1x5" }, "1.5") === false, "点号不当任意字符");
assert(hit({ v: "a+b" }, "a+b") === true, "加号按字面");
assert(hit({ v: "[x]" }, "[x]") === true, "方括号按字面");
assert(hit({ v: "a$b" }, "a$b") === true, "美元符按字面");
assert(hit({ v: "]([{" }, "]([{") === true, "易碎字符组合不抛异常且按字面");
assert(hit({ v: "a.c" }, "a.c", { wildcard: true }) === true, "通配符开启时其余特殊字符仍按字面");
assert(hit({ v: "axc" }, "a.c", { wildcard: true }) === false, "通配符开启时点号仍不匹配任意字符");
assert(cq("a").replaceAll("a$a", "$&$1") === "$&$1$$&$1", "替换文本里 $ 按字面写回");
assert(cq("*", { wildcard: true }).test("任意内容") === true, "单独 * 通配一切");

/* ---------- 6. 显示值命中（百分比、日期、千分位） ---------- */
assert(cellDisplayText({ v: 0.125, s: { n: { pattern: "0.0%" } } }, {}) === "12.5%", "显示值：百分比");
assert(cellDisplayText({ v: 45292, s: { n: { pattern: "yyyy-mm-dd" } } }, {}) === "2024-01-01", "显示值：日期");
assert(cellDisplayText({ v: 1234567.5, s: { n: { pattern: "#,##0.00" } } }, {}) === "1,234,567.50", "显示值：千分位");
assert(cellDisplayText({ v: "文本" }, {}) === "", "显示值：非数字返回空串");
assert(hit({ v: 0.125, s: { n: { pattern: "0.0%" } } }, "12.5") === true, "百分比显示值命中");
assert(hit({ v: 45292, s: { n: { pattern: "yyyy-mm-dd" } } }, "2024") === true, "日期显示值命中");
assert(hit({ v: 0.5, s: "default0" }, "50%", {}, [{ n: { pattern: "0%" } }]) === true, "styles 数组 + defaultN 引用");
assert(hit({ v: 1234567.5, s: { n: { pattern: "#,##0.00" } } }, "1,234") === true, "千分位显示值命中");
assert(hit({ v: "0.125" }, "12.5") === false, "文本 0.125 不会按百分比显示值命中");

/* ---------- 7. 公式命中（「同时搜索公式文本」开关） ---------- */
const fcell = { v: 30, f: "=SUM(10,20)" };
assert(hit(fcell, "SUM") === false, "默认不搜公式文本");
assert(hit(fcell, "SUM", {}, {}, true) === true, "开启后公式文本命中");
assert(hit(fcell, "10", {}, {}, true) === true, "开启后公式文本里的数字命中");
assert(hit(fcell, "30") === true, "公式计算结果也算命中（改动前口径）");
const m = matchCell(fcell, cq("SUM"), {}, { includeFormula: true, displayTextOf: cellDisplayText });
assert(m.hit && m.replaceable && m.inFormula, "公式文本命中可替换且标记 inFormula");
const mr = matchCell({ v: "abc", f: "=A1&B1" }, cq("abc"), {}, { includeFormula: true, displayTextOf: cellDisplayText });
assert(mr.hit && !mr.replaceable && !mr.inFormula, "公式计算结果命中不可替换");
const mv = matchCell({ v: 123, f: "=A1" }, cq("123"), {}, { includeFormula: true, displayTextOf: cellDisplayText });
assert(mv.hit && !mv.replaceable, "公式单元格的数值结果命中不可替换");

/* ---------- 8. 替换写回类型 ---------- */
const rep = (cell: any, q: string, to: string, o: Partial<SearchOptions> = {}, includeFormula?: boolean) =>
  computeReplacement(cell, cq(q, o), to, includeFormula);
assert(JSON.stringify(rep({ v: "Hello World" }, "world", "你")) === '{"value":"Hello 你"}', "文本 → 文本");
assert(rep({ v: 12345 }, "123", "456")?.value === 45645 && typeof rep({ v: 12345 }, "123", "456")?.value === "number", "数值 → 替换后仍是合法数字写数字");
assert(rep({ v: 123 }, "123", "456")?.value === 456, "数值全文替换 → 数字");
assert(rep({ v: 100 }, "100", "1x0")?.value === "1x0", "数值 → 替换后非数字写文本");
assert(rep({ v: "aab" }, "a", "")?.value === "b", "部分替换为空 → 剩余文本");
assert(rep({ v: "aaa" }, "a", "")?.value === null, "全部替换为空 → 清空单元格（null）");
assert(JSON.stringify(rep({ f: "=SUM(A1:A2)" }, "A1", "B9", {}, true)) === '{"formula":"=SUM(B9:A2)"}', "公式命中 → 替换公式文本，仍以 = 开头");
assert(rep({ f: "=A1" }, "=A", "", {}, true) === null, "替换会抹掉 = 前缀时放弃这一处");
assert(rep({ f: "=SUM(10,20)" }, "SUM", "avg", {}, false) === null, "未开启公式搜索时公式单元格不可替换");
assert(rep({ v: 0.125, s: { n: { pattern: "0.0%" } } }, "12.5", "13") === null, "仅显示值命中的单元格不可替换");
assert(rep({ v: "abc" }, "abc", "x", { wholeCell: true })?.value === "x", "整个单元格匹配替换为全文");
assert(rep({ v: "abcd" }, "abc", "x", { wholeCell: true }) === null, "整个单元格匹配不中就不替换");
assert(rep({ v: "abc" }, "*", "X", { wildcard: true })?.value === "X", "通配符 * 替换整段内容");
assert(rep({ v: 3.5, s: { n: { pattern: "0.0" } } }, "3.5", "4")?.value === 4, "数字格式保留：值按数字替换");
assert(rep({ v: { text: "rich abc" } }, "abc", "x")?.value === "rich x", "富文本按其文本替换（写回纯文本）");

/* ---------- 9. 「查得到的就是能替换的」一致性扫描 ---------- */
const cells = [
  { v: "abc" }, { v: 123 }, { v: true }, { v: null }, { v: undefined },
  { v: 3, f: "=SUM(1,2)" }, { v: "a*b" }, { v: "file.txt" }, { v: "ABC DEF" },
  { v: 0.5, s: { n: { pattern: "0%" } } }, { v: { text: "rich" } }, { v: "  " },
];
const queries = ["abc", "ABC", "123", "3", "a*b", "*.txt", "TRUE", "50%", "rich", "sum", "DEF", "1", " "];
const optCombos: Partial<SearchOptions>[] = [
  {}, { caseSensitive: true }, { wholeCell: true }, { wildcard: true },
  { wildcard: true, wholeCell: true }, { caseSensitive: true, wholeCell: true, wildcard: true },
];
let mismatches = 0;
for (const cell of cells) {
  for (const q of queries) {
    for (const o of optCombos) {
      for (const incF of [false, true]) {
        const m2 = matchCell(cell as any, cq(q, o), [{ n: { pattern: "0%" } }], { includeFormula: incF, displayTextOf: cellDisplayText });
        const p = computeReplacement(cell as any, cq(q, o), "X", incF);
        // 唯一允许的例外：公式文本替换把 "=" 抹掉的极端情况（computeReplacement 额外保守）
        if (!!p !== (m2.hit && m2.replaceable)) mismatches++;
      }
    }
  }
}
assert(mismatches === 0, `matchCell.replaceable 与 computeReplacement 全组合一致（${cells.length * queries.length * optCombos.length * 2} 组）`);

/* ---------- 10. 选项归一化 ---------- */
assert(normalizeSearchOptions({ caseSensitive: true, wildcard: "yes" }).caseSensitive === true, "归一化：true 保留");
assert(normalizeSearchOptions({ wildcard: "yes" }).wildcard === false, "归一化：非 true 一律 false");
assert(JSON.stringify(normalizeSearchOptions(null)) === '{"caseSensitive":false,"wholeCell":false,"wildcard":false}', "归一化：null → 全默认");
assert(JSON.stringify(normalizeSearchOptions(undefined)) === JSON.stringify(DEFAULT_SEARCH_OPTIONS), "归一化：undefined → 默认");

console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
if (fail) process.exit(1);
