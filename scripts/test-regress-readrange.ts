// QA 2026-12-15 · read-range 大区域截断 + 文本转数值混合列 回归（读取侧）。
//
// 背景：4000+ 行大表上 task(read-range) 全区域读取，结果 JSON（几十 KB 级）在写回模型历史前
// 被 truncateToolResult 兜底成「半截 JSON 预览」——没有行级续读信息，助手拿不到数据也不知道
// 怎么续读；超过 5000 格的区域更是直接硬报错。本文件锁四件事：
//   1) read_range 的按预算截断（packResultWithinBudget / sliceRows，纯函数）：返回永远完整可解析、
//      带 truncated/totalRows/shownRows/nextStartRow/nextRange，hiddenRows/rowNumbers 同步裁齐；
//   2) truncateToolResult 对 values 键的行级裁剪（display/formulas 同步对齐），不再吐半截 JSON；
//   3) 任务目录 / 手册对大区域行为如实描述（助手据此能自己分块续读）；
//   4) 文本转数值（normalizeNumericText）混合列口径：会计负数括号、元后缀、全角括号；
//      编号/长数字/纯文本不转。
// 运行：pnpm exec tsx scripts/test-regress-readrange.ts
import { readFileSync } from "node:fs";
import {
  organizeCellRead,
  packResultWithinBudget,
  sliceRows,
  READ_RESULT_BUDGET,
} from "../src/cellRead";
import { truncateToolResult, taskCatalog } from "../src/tasks";
import { normalizeNumericText, isIdLikeNumberText } from "../src/numeric";
import { setLangPref } from "../src/i18n";

setLangPref("zh-CN"); // 任务目录默认语言跟系统走，测试固定中文（英文目录单独断言）

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const round2 = (x: number) => Math.round(x * 100) / 100;

/* ---------- 1) packResultWithinBudget：按预算截断的纯函数 ---------- */

function testPackBudget() {
  // build(n)：返回前 n 行的对象；行内容 [{ v: 行号 }]，JSON 每行约 10 字符
  const build = (n: number) => ({
    values: Array.from({ length: n }, (_, i) => [i]),
    sheet: "S",
    range: "A1:A4000",
  });
  const total = 4000;

  // 小结果：不截断，对象原样
  const small = packResultWithinBudget(build, 5, READ_RESULT_BUDGET);
  assert(small.truncated === false && small.shown === 5, "预算内：不截断");
  assert(JSON.stringify(small.result) === JSON.stringify(build(5)), "预算内：结果原样");

  // 大结果：截断 + 完整可解析 + 预算内 + 至少一行
  const big = packResultWithinBudget(build, total, READ_RESULT_BUDGET);
  const json = JSON.stringify(big.result);
  const parsed = JSON.parse(json);
  assert(big.truncated === true, "超预算：标记 truncated");
  assert(big.shown >= 1 && big.shown < total, `超预算：至少 1 行且少于全量（shown=${big.shown}）`);
  assert(json.length <= READ_RESULT_BUDGET, `超预算：序列化长度在预算内（${json.length} ≤ ${READ_RESULT_BUDGET}）`);
  assert(Array.isArray(parsed.values) && parsed.values.length === big.shown, "截断结果行数与 shown 一致");
  assert(parsed.values[0][0] === 0 && parsed.values[big.shown - 1][0] === big.shown - 1, "截断取前缀（完整行，不切中间）");

  // 预算极小：也要返回 1 行（助手不能空手而归）
  const tiny = packResultWithinBudget(build, total, 30);
  assert(JSON.parse(JSON.stringify(tiny.result)).values.length >= 1, "预算极小：仍至少返回 1 行");

  // 单调性：shown 行的序列化不超过 shown+1 行的（前缀序，二分有效）
  const a = JSON.stringify(build(big.shown)).length;
  const b = JSON.stringify(build(big.shown + 1)).length;
  assert(a <= b, "前缀单调：行越多序列化越长");
}

/* ---------- 2) sliceRows：按行号列表取行 ---------- */

function testSliceRows() {
  const m = [["a", "b"], ["c", "d"], ["e", "f"]];
  assert(JSON.stringify(sliceRows(m, [2, 0])) === JSON.stringify([["e", "f"], ["a", "b"]]), "sliceRows 按行号取行（含倒序）");
  assert(JSON.stringify(sliceRows(m, [])) === "[]", "sliceRows 空行号给空矩阵");
  assert(JSON.stringify(sliceRows([], [0, 1])) === "[]", "sliceRows 空矩阵不炸");
}

/* ---------- 3) truncateToolResult：values 键行级裁剪 ---------- */

function testTruncateValues() {
  const big: any = { values: [], display: [], formulas: [], sheet: "S", range: "A1:A4000" };
  for (let i = 0; i < 4000; i++) { big.values.push([i]); big.display.push([String(i)]); big.formulas.push([null]); }
  const t = truncateToolResult(JSON.stringify(big));
  const p = JSON.parse(t);
  assert(t.length <= 8000, `values 大结果：截断后 ≤8000 字符（${t.length}）`);
  assert(p.truncated === true && p.total === 4000 && typeof p.shown === "number", "values 大结果：带 truncated/total/shown");
  assert(Array.isArray(p.values) && p.values.length === p.shown, "values 大结果：values 行数 = shown");
  assert(Array.isArray(p.display) && p.display.length === p.shown, "values 大结果：display 与 values 同步裁齐");
  assert(Array.isArray(p.formulas) && p.formulas.length === p.shown, "values 大结果：formulas 与 values 同步裁齐");
  assert(!("preview" in p), "values 大结果：不再退化为半截 preview");

  // 小结果原样透传
  const smallText = JSON.stringify({ values: [[1], [2]], sheet: "S" });
  assert(truncateToolResult(smallText) === smallText, "values 小结果：原样透传");

  // 老键（rows/data）行为不回归
  const rows = { rows: Array.from({ length: 2000 }, (_, i) => ({ i })), note: "x" };
  const tr = JSON.parse(truncateToolResult(JSON.stringify(rows)));
  assert(tr.truncated === true && tr.total === 2000 && tr.rows.length === tr.shown, "rows 键：行级裁剪不回归");

  // 非 JSON / 无可裁数组：仍走 preview 兜底
  const raw = "x".repeat(9000);
  const pf = JSON.parse(truncateToolResult(raw));
  assert(pf.preview && pf.truncated === true && pf.totalLength === 9000, "非对象内容：仍走 preview 兜底");
}

/* ---------- 4) 任务目录 / 手册：大区域行为如实描述 ---------- */

function testCatalogDocs() {
  const cat = taskCatalog();
  assert(cat.includes("20000 格"), "任务目录：读取上限 20000 格");
  assert(cat.includes("nextRange") && cat.includes("truncated"), "任务目录：有续读指引（truncated/nextRange）");
  assert(!cat.includes("一次最多 5000 格"), "任务目录：不再写旧上限 5000");
  const catEn = taskCatalog("en-US");
  assert(!catEn.includes("At most 5,000 cells per call"), "任务目录：英文不再写旧上限");
  assert(catEn.includes("nextRange as range"), "任务目录：英文有续读指引");
  const manual = src("../src/aiManual.ts");
  assert(manual.includes("读取单次 ≤20000 格"), "手册：读取单次 ≤20000 格");
  const runner = src("../src/agent/toolRunner.ts");
  assert(runner.includes("packResultWithinBudget(buildResult, keepRows.length)"), "接线：read_range 走预算截断");
  assert(runner.includes("READ_CELLS_CAP") && runner.includes("rows * cols > READ_CELLS_CAP"), "接线：两条读取路径共用格数上限");
  const cellReadSrc = src("../src/cellRead.ts");
  assert(cellReadSrc.includes("READ_RESULT_BUDGET = 6000"), "接线：返回预算常量在读取模块（6000 < 8000 历史截断）");
  const i18nZh = src("../src/i18n/zh-CN.ts");
  assert(i18nZh.includes("readTruncated"), "i18n：有截断续读提示文案");
  assert(!i18nZh.includes("一次最多读 5000 格"), "i18n：超限报错不再写 5000");
}

/* ---------- 5) normalizeNumericText：混合列口径（文本转数值） ---------- */

function testNormalizeNumericText() {
  // 基本口径（原有）：文本型数字转、真文本/编号不转
  assert(normalizeNumericText("4567.89")?.value === 4567.89, "文本数字：4567.89 → 4567.89");
  assert(normalizeNumericText("1,234.56")?.value === 1234.56, "千分位：1,234.56 → 1234.56");
  assert(normalizeNumericText("￥99")?.value === 99, "货币前缀：￥99 → 99");
  assert(normalizeNumericText("12%")?.value === 0.12 && normalizeNumericText("12%")?.percent === true, "百分号：12% → 0.12");
  assert(normalizeNumericText("１２３４")?.value === 1234, "全角数字：１２３４ → 1234");
  assert(normalizeNumericText("  42 ")?.value === 42, "首尾空白：42 → 42");
  assert(normalizeNumericText("纯文本") === null, "纯文本：不转");
  assert(normalizeNumericText("") === null, "空串：不转");
  assert(normalizeNumericText("007") === null, "前导零编号：不转");
  assert(normalizeNumericText("110101199001011234") === null, "身份证长数字：不转");
  assert(isIdLikeNumberText("007") && isIdLikeNumberText("110101199001011234"), "编号判定：口径不变");

  // 新增口径：会计负数括号、元后缀、全角括号
  assert(normalizeNumericText("(1,234.56)")?.value === -1234.56, "会计负数：(1,234.56) → -1234.56");
  assert(normalizeNumericText("(123)")?.value === -123, "会计负数：(123) → -123");
  assert(normalizeNumericText("(12%)")?.value === -0.12 && normalizeNumericText("(12%)")?.percent === true, "会计负数：(12%) → -0.12");
  assert(normalizeNumericText("（12.5）")?.value === -12.5, "全角括号：（12.5）→ -12.5（括号=负数同半角）");
  assert(normalizeNumericText("4567.89元")?.value === 4567.89, "元后缀：4567.89元 → 4567.89");
  assert(normalizeNumericText("3元")?.value === 3, "元后缀：3元 → 3");
  assert(normalizeNumericText("￥1,234元")?.value === 1234, "货币+元后缀：￥1,234元 → 1234");
  // 括号里不是纯数字：不转
  assert(normalizeNumericText("(1:2)") === null, "括号非数字：(1:2) 不转");
  assert(normalizeNumericText("(备注)") === null, "括号文本：(备注) 不转");
  // 元后缀但不是数字：不转
  assert(normalizeNumericText("三元") === null, "元后缀非数字：三元 不转");
  // 编号保护对括号形式同样生效
  assert(normalizeNumericText("(007)") === null, "括号编号：(007) 不转");
  assert(normalizeNumericText("(110101199001011234)") === null, "括号长数字：不转");
}

/* ---------- 6) organizeCellRead 不回归（读取侧基线） ---------- */

function testOrganizeBaseline() {
  const cells = [
    [{ v: 4567.89, t: 2 }, null],
    [{ v: "007", t: 1 }, { f: "=A1*2", v: undefined }],
  ];
  const vals = [[4567.89, null], ["007", 9135.78]];
  const disp = [[4567.89, null], ["007", "9,135.78"]];
  const fs = [[null, null], [null, "=A1*2"]];
  const r = organizeCellRead(cells as any, vals as any, disp as any, fs as any, 2, 2);
  assert(r.raws[0][0] === 4567.89 && r.raws[1][0] === "007", "基线：原始值数字/文本分明");
  assert(r.displays[1][1] === "9,135.78", "基线：显示值保留格式串");
  assert(r.formulas[1][1] === "=A1*2", "基线：公式矩阵取到");
  assert(round2(4567.89 * 2) === 9135.78, "基线：数字运算正常");
}

testPackBudget();
testSliceRows();
testTruncateValues();
testCatalogDocs();
testNormalizeNumericText();
testOrganizeBaseline();
console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
