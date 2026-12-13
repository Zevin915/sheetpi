// QA 第一批修复的纯函数单测（fixplan 6.2 第 3 条）：
//   写入转换（writeValues）、编号型字符串判定（numeric）、JSON 大整数护栏（tasks）、
//   读取整理（cellRead）；后续批次补：排序扩展/表头判定、合并丢弃清单、date-extract 失败原因、页面索引护栏。
// 运行：pnpm exec tsx scripts/test-qa-p1.ts
import { readFileSync } from "node:fs";
import { convertWriteValues } from "../src/writeValues";
import { isIdLikeNumberText, normalizeNumericText } from "../src/numeric";
import { quoteUnsafeBigInts } from "../src/tasks";
import { organizeCellRead, displayEqualsRaw } from "../src/cellRead";
import { expandCols, expandRows, headerDecision } from "../src/sortCore";
import { mergeDiscardsFromMatrix } from "../src/mergeDiscard";
import { analyzeDateColumn } from "../src/dateExtract";
import { rebindPagesForSavedFile, type PageRebindIO } from "../src/pageStore";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const isText = (c: any) => c && typeof c === "object" && c.t === 4;

/* ---------- QA 05：写入转换 ---------- */

function testConvertWriteValues() {
  // T1：报告的 5 个值（编号/手机号/卡号保文本；小数串、科学计数照旧自动识别）
  const r1 = convertWriteValues([["000123", "13800138000", "6222021234567890123", "0.000123", "1E5"]]);
  assert(isText(r1.cells[0][0]) && r1.cells[0][0].v === "000123", "写入转换：000123 保文本");
  assert(isText(r1.cells[0][1]) && r1.cells[0][1].v === "13800138000", "写入转换：手机号保文本");
  assert(isText(r1.cells[0][2]) && r1.cells[0][2].v === "6222021234567890123", "写入转换：19 位卡号保文本");
  assert(r1.cells[0][3] === "0.000123" && r1.cells[0][4] === "1E5", "写入转换：小数串/科学计数不在保护范围，原样交给引擎");
  assert(r1.kept.length === 3, "写入转换：textKept 恰好 3 格");

  // 数字/布尔/null/空串
  const r2 = convertWriteValues([[1, true, null, undefined, ""]]);
  assert(r2.cells[0][0] === 1 && r2.cells[0][1] === true, "写入转换：数字/布尔原样");
  assert(r2.cells[0][2] === null && r2.cells[0][3] === null, "写入转换：null/undefined 清空");
  assert(r2.cells[0][4] === "" && r2.kept.length === 0, "写入转换：空串只清值不清格式，不计入 textKept");

  // 日期串不在保护范围（保护必须是定向的，fixplan 1.2）
  const r3 = convertWriteValues([["2026-12-31", "12%", "123.45", "999"]]);
  assert(r3.cells[0].every((c: any) => typeof c === "string") && r3.kept.length === 0, "写入转换：日期/百分比/金额/短整数不保文本");

  // 前导单引号（QA 59）
  const r4 = convertWriteValues([["'000123", "'2024-01-01'"]]);
  assert(isText(r4.cells[0][0]) && r4.cells[0][0].v === "000123", "写入转换：'000123 去引号保文本");
  assert(r4.cells[0][1] === "'2024-01-01'", "写入转换：'2024-01-01' 不被改动");

  // QA 06：= 开头一律按文本，不再当公式执行
  const r7 = convertWriteValues([["=2+3", "=HYPERLINK(\"x\")", "=cmd|' /C calc'!A0", "emoji", "换行"]]);
  assert(r7.cells[0].slice(0, 3).every(isText), "写入转换：= 开头按文本（t:4）");
  assert(r7.cells[0][0].v === "=2+3" && r7.cells[0][2].v === "=cmd|' /C calc'!A0", "写入转换：= 原文逐字符保留");
  assert(r7.cells[0][3] === "emoji" && r7.cells[0][4] === "换行", "写入转换：普通字符串不受影响");
  assert(r7.formulaLike.length === 3, "写入转换：formulaLike 恰好 3 格");

  // asText: true：所有字符串都按文本，没有格式识别
  const r5 = convertWriteValues([["2026-12-31", "12%", "1E5"]], { asText: true });
  assert(r5.cells[0].every(isText) && r5.cells[0][0].v === "2026-12-31", "写入转换：asText 时全部按文本");
  assert(r5.kept.length === 0, "写入转换：asText 是显式要求，不计入自动保留的 textKept");

  // 5 位以内普通金额、带千分位写法不误伤
  const r6 = convertWriteValues([["12345", "1,234", "-678", "+90"]]);
  assert(r6.kept.length === 0, "写入转换：普通金额/负数不误伤");
}

/* ---------- QA 05：编号型判定（与 text2num 同一套规则） ---------- */

function testIdLike() {
  assert(isIdLikeNumberText("13800138000") === true, "编号判定：11 位手机号");
  assert(isIdLikeNumberText("6222021234567890123") === true, "编号判定：19 位卡号");
  assert(isIdLikeNumberText("000123") === true, "编号判定：前导零");
  assert(isIdLikeNumberText("0") === false, "编号判定：单个 0 是数字");
  assert(isIdLikeNumberText("12345") === false, "编号判定：短整数不保护");
  assert(isIdLikeNumberText("12.5") === false && isIdLikeNumberText("1E5") === false, "编号判定：小数/科学计数不是纯整数");
  assert(isIdLikeNumberText(" 00123 ") === true, "编号判定：容忍首尾空白");
  assert(isIdLikeNumberText(123) === false, "编号判定：非字符串返回 false");
  // 与 text2num 的口径一致：编号型的字符串 normalizeNumericText 必然拒绝转换
  for (const s of ["000123", "13800138000", "6222021234567890123"]) {
    assert(normalizeNumericText(s) === null, `编号判定：${s} 与 text2num 口径一致（不转数值）`);
  }
}

/* ---------- QA 05：JSON 大整数护栏 ---------- */

function testQuoteUnsafeBigInts() {
  // 字符串外、超范围的 19 位整数加引号
  assert(quoteUnsafeBigInts('{"values":[[6222021234567890123]]}') === '{"values":[["6222021234567890123"]]}',
    "护栏：字符串外的 19 位整数加引号");
  // 字符串里的数字不动（裸正则会改坏）
  assert(quoteUnsafeBigInts('{"range":"A110101199001011234"}') === '{"range":"A110101199001011234"}',
    "护栏：字符串里的数字不动");
  assert(quoteUnsafeBigInts('{"note":"卡号 6222021234567890123 请核对"}') === '{"note":"卡号 6222021234567890123 请核对"}',
    "护栏：中文夹着的卡号在字符串里，不动");
  // 安全范围内的 16 位数保持数字
  assert(quoteUnsafeBigInts('{"v":[1234567890123456]}') === '{"v":[1234567890123456]}',
    "护栏：安全范围内的 16 位数保持原样");
  assert(quoteUnsafeBigInts('{"v":[9999999999999999]}') === '{"v":["9999999999999999"]}',
    "护栏：超范围的 16 位数加引号");
  // 小数 / 指数不是纯整数，不碰
  assert(quoteUnsafeBigInts('{"v":[1.5,1e21,-2.5]}') === '{"v":[1.5,1e21,-2.5]}', "护栏：小数/指数不碰");
  // 转义与嵌套字符串
  assert(quoteUnsafeBigInts('{"a":"say \\"6222021234567890123\\"","v":6222021234567890123}') === '{"a":"say \\"6222021234567890123\\"","v":"6222021234567890123"}',
    "护栏：转义引号内的数字不动，字符串外的照加");
  // 结果必须是合法 JSON
  const out = quoteUnsafeBigInts('{"task":"write-range","params":{"values":[[6222021234567890123,-6222021234567890123]]}}');
  const parsed = JSON.parse(out);
  assert(parsed.params.values[0][0] === "6222021234567890123", "护栏：负号一起保护，解析得到字符串");
  assert(parsed.params.values[0][1] === "-6222021234567890123", "护栏：负的 19 位整数也保护");
  assert(quoteUnsafeBigInts("") === "", "护栏：空串原样");
}

/* ---------- QA 17/18：读取整理 ---------- */

function testOrganizeCellRead() {
  // 千分位格：原始值是数字、显示串不同；普通格：两者一致
  const cells = [
    [{ v: 2680 }, { v: 89.5 }, { v: 46387, s: 12 }],
    [{ v: "文本" }, null, { f: "=A1*2", v: 5360 }],
  ];
  const vals = [
    ["2,680.00", 89.5, "2026-12-31"],
    ["文本", null, 5360],
  ];
  const disp = [
    ["2,680.00", "89.5", "2026-12-31"],
    ["文本", "", "5,360"],
  ];
  const fs = [
    ["", "", ""],
    ["", "", "=A1*2"],
  ];
  const b = organizeCellRead(cells, vals, disp, fs, 2, 3);
  assert(b.raws[0][0] === 2680 && b.raws[0][1] === 89.5 && b.raws[0][2] === 46387, "读取整理：原始值不带显示格式");
  assert(b.raws[1][0] === "文本" && b.raws[1][1] === null, "读取整理：空格为 null");
  assert(b.formulas[1][2] === "=A1*2" && b.formulas[0].every((f) => f === null), "读取整理：公式来自 getFormulas，空串归 null");
  assert(b.displays[1][1] === null, "读取整理：显示值空串归 null");

  // 公式格缓存值缺失：回退 getValues 的计算结果（R6）
  const b2 = organizeCellRead([[{ f: "=SUM(B:B)", v: null }]], [[123]], [["123"]], [["=SUM(B:B)"]], 1, 1);
  assert(b2.raws[0][0] === 123, "读取整理：公式格缓存缺失时回退计算结果");
  const b3 = organizeCellRead([[{ f: "=X", v: 42 }]], [[99]], [["42"]], [["=X"]], 1, 1);
  assert(b3.raws[0][0] === 42, "读取整理：公式格缓存值在就用原始缓存");

  // 富文本格取显示文本
  const b4 = organizeCellRead([[{ p: { doc: {} } }]], [["富文本"]], [["富文本内容"]], [[""]], 1, 1);
  assert(b4.raws[0][0] === "富文本内容", "读取整理：富文本格取显示文本");

  // displayEqualsRaw：决定要不要带 display
  assert(displayEqualsRaw(89.5, "89.5") === true, "读取整理：数字与无格式显示串视为一致");
  assert(displayEqualsRaw(2680, "2,680.00") === false, "读取整理：千分位显示串不同");
  assert(displayEqualsRaw(null, null) === true, "读取整理：空格的显示串归 null 后一致");
  assert(displayEqualsRaw("2026-12-31", "2026-12-31") === true, "读取整理：文本格一致");
}

/* ---------- QA 07：连续数据块扩展 + 表头判定 ---------- */

function testSortHelpers() {
  // A1 现场：A–H 有数据，I 列空，J 列有样本——从 D 列扩到 H 为止，不碰 J
  const colHas = (c: number) => c <= 7;   // A–H（0 基 0..7）有内容
  const e1 = expandCols(colHas, 3, 1, 20);
  assert(e1.c0 === 0 && e1.cols === 8, "排序扩展：单列 D 扩到连续数据块 A–H");
  const e2 = expandCols((c) => c >= 9 && c <= 11, 9, 1, 20);
  assert(e2.c0 === 9 && e2.cols === 3, "排序扩展：空列边界外不越界扩展");
  const e3 = expandCols(() => true, 2, 1, 5);
  assert(e3.c0 === 0 && e3.cols === 5, "排序扩展：全部有内容时扩满到 maxCols");
  const r1 = expandRows((r) => r >= 1 && r <= 20, 5, 1, 100);
  assert(r1.r0 === 1 && r1.rows === 20, "排序扩展：单格上下扩到连续行块");
  // 表头判定
  assert(headerDecision(["城市", "金额"], [["上海", 120], ["北京", 80]]) === true, "表头判定：文本表头+数字列体（①a）");
  assert(headerDecision(["城市", 2021, 2022, 2023, 2024, 2025, 2026, 2027],
    [["上海", 1, 2, 3, 4, 5, 6, 7], ["北京", 8, 9, 10, 11, 12, 13, 14]]) === true, "表头判定：城市+数字年份（①b：A8 现场文本只占八分之一）");
  assert(headerDecision([null, "合计"], [[1, 2], [3, 4]]) === true, "表头判定：无文本列但有「合计」文本列+数字体（①a）");
  assert(headerDecision(["A001", "B002"], [["C003", "D004"], ["E005", "F006"]]) === true, "表头判定：全文本表按规则②仍跳首行（原样保留的既有取舍）");
  assert(headerDecision([1, 2], [[3, 4], [5, 6]]) === false, "表头判定：纯数字表不跳表头");
  assert(headerDecision(["姓名", "备注"], [["张三", "甲"], ["李四", "乙"]]) === true, "表头判定：纯文本表（规则②）");
  assert(headerDecision(["产品A", 500], [["产品B", 600]]) === false, "表头判定：首行是数据的两可表（恰好一半数字）按不算表头处理");
  assert(headerDecision(["产品A", 500], [["产品B", 600], ["产品C", 700]]) === false, "表头判定：两列纯数据表（数字过半但无文本表头列）不算表头——已知两可，hasHeader 显式指定兜底");
}

/* ---------- QA 03：合并丢弃清单 ---------- */

function testMergeDiscards() {
  // G1：F1:G3 九个非空值 → 除左上角外 8 个
  const m = [
    [1, 2, 3],
    [4, 5, 6],
    [7, 8, 9],
  ];
  const d = mergeDiscardsFromMatrix(m, 0, 5);   // F1 起（0 基行 0、列 5=F）
  assert(d.length === 8, "合并扫描：3×3 非空区域丢 8 格");
  assert(d[0].cell === "G1" && d[0].value === 2, "合并扫描：cell/value 与写入一致");
  assert(d[7].cell === "H3", "合并扫描：末格地址正确");
  // G2：只有左上角有值
  assert(mergeDiscardsFromMatrix([[1, null], [null, null]], 0, 5).length === 0, "合并扫描：只有左上角有值时丢 0 格");
  // G3：全空 + 只带样式的空格不算
  assert(mergeDiscardsFromMatrix([[null, null], [null, null]]).length === 0, "合并扫描：全空区域 0 格");
  assert(mergeDiscardsFromMatrix([[1, { s: "style1" }], [{ v: null, s: "x" }, ""]]).length === 0, "合并扫描：纯样式格与空串不算非空");
  // 文本值
  const d2 = mergeDiscardsFromMatrix([["甲", "乙"]], 0, 0);
  assert(d2.length === 1 && d2[0].value === "乙", "合并扫描：文本值保留原样");
}

/* ---------- QA 15：date-extract 失败原因分析 ---------- */

function testDateAnalysis() {
  // D1 现场混排列：表头文本、两个真日期、一个文本日期 → 指到第一处不是日期的行
  const raws = ["签约日期", 46387, 46023, "文本日期"];
  const dis = [["签约日期"], ["2026-12-31"], ["2026-1-1"], ["文本日期"]];
  const a = analyzeDateColumn(raws, dis, 0);
  assert(a.failure?.reason === "rowNotDate" && a.failure.row === 4, "日期分析：rowNotDate 指到第 4 行（文本日期）");
  assert(a.failure?.value === "文本日期", "日期分析：失败带原值");
  // D2: 普通数字列
  const b = analyzeDateColumn([45000, 46000, 47000], [["45000"], ["46000"], ["47000"]], 0);
  assert(b.failure?.reason === "mostlyNumbers" && b.failure.plain === 3 && b.failure.date === 3, "日期分析：普通数字列 mostlyNumbers 3/3");
  // D3: 真日期列带非默认显示格式（原始值是序列号，显示串是 2024.03.10）——修复前 getValues 拿显示串会整列失败
  const c = analyzeDateColumn([45351, 45352], [["2024.03.10"], ["2024.03.11"]], 0);
  assert(!c.failure && c.dateCount === 2, "日期分析：原始值解析成功，显示格式不误杀");
  // D5: 文本日期列
  const d = analyzeDateColumn(["2026-01-05", "2026-01-06"], [["2026-01-05"], ["2026-01-06"]], 0);
  assert(!d.failure && d.dateCount === 2, "日期分析：文本日期串仍成功");
  // 表头跳过：首行文本 + 下方有日期
  const e = analyzeDateColumn(["日期", 46387, 46388], [["日期"], ["2026-12-31"], ["2027-1-1"]], 0);
  assert(!e.failure && e.dataStart === 1 && e.dateCount === 2, "日期分析：首行表头跳过");
  // 空列
  const f = analyzeDateColumn([null, null], [[null], [null]], 0);
  assert(f.failure?.reason === "noDate", "日期分析：空列 noDate");
  // 日期格式的数字不算普通数字
  const g = analyzeDateColumn([46387], [["2026-12-31"]], 0);
  assert(!g.failure && g.plainNumbers === 0, "日期分析：带日期格式的序列号不算普通数字");
  // W7（Windows 回归）：纯数字金额列（不在序列号区间，解析不出）报 mostlyNumbers，不是 rowNotDate
  const h = analyzeDateColumn([1200.5, 3500, 890], [["1200.50"], ["3,500"], ["890"]], 0);
  assert(h.failure?.reason === "mostlyNumbers" && h.failure.plain === 3 && h.failure.date === 0,
    "日期分析：W7 纯数字列（金额，无表头）mostlyNumbers 3/0");
  // W7：金额列带文本表头（下方一格日期都没有也要认出表头，报 mostlyNumbers）
  const i2 = analyzeDateColumn(["金额", 1200.5, 3500, 890], [["金额"], ["1200.50"], ["3,500"], ["890"]], 0);
  assert(i2.failure?.reason === "mostlyNumbers" && i2.failure.plain === 3 && i2.dateCount === 0 && i2.dataStart === 1,
    "日期分析：W7 金额列带表头 mostlyNumbers 3/0，表头跳过");
  // W7 回归不误伤：多数是日期、夹一个普通数字 → 不整列失败，普通数字行出空串（dateCount 只数日期）
  const j = analyzeDateColumn([46387, 46388, 1200.5], [["2026-12-31"], ["2027-1-1"], ["1200.50"]], 0);
  assert(!j.failure && j.dateCount === 2 && j.plainNumbers === 1, "日期分析：多数日期夹一个普通数字不失败");
  // W7 回归不误伤：日期列中间夹真文本 → 仍然 rowNotDate 指到那一行
  const k = analyzeDateColumn([46387, "待定", 46388], [["2026-12-31"], ["待定"], ["2027-1-1"]], 0);
  assert(k.failure?.reason === "rowNotDate" && k.failure.row === 2, "日期分析：夹文本仍 rowNotDate 指到第 2 行");
}

/* ---------- QA 02 加固：页面索引换绑护栏（P2/P3） ---------- */

function makeIO() {
  const byIdentity = new Map<string, any[]>();
  const byKey = new Map<string, any[]>();
  const deleted: string[] = [];
  const guards: string[] = [];
  const io: PageRebindIO = {
    loadByIdentity: async (id) => byIdentity.get(id) ?? [],
    save: async (doc, pages, ident) => {
      byKey.set(doc, pages);
      if (ident) byIdentity.set(ident, pages);
      return true;
    },
    deleteIdentity: async (id) => { deleted.push(id); byIdentity.delete(id); },
    onGuard: (kind) => guards.push(kind),
  };
  return { io, byIdentity, byKey, deleted, guards };
}

async function testPagesGuard() {
  const doc = "doc1";
  // P4: 正常保存——内存有页面，换绑并删旧索引，无护栏事件
  {
    const { io, byIdentity, deleted, guards } = makeIO();
    byIdentity.set("old", [{ id: "p1", title: "页面1", html: "<p>1</p>", createdAt: 1, updatedAt: 1 }]);
    const res = await rebindPagesForSavedFile(io, doc, [{ id: "p1", title: "页面1", html: "<p>1</p>", createdAt: 1, updatedAt: 1 }], "new", "old");
    assert(res.saved && !res.restored, "页面换绑：正常保存成功");
    assert(deleted.includes("old") && byIdentity.get("new")?.length === 1, "页面换绑：旧索引删除、新索引有页面");
    assert(guards.length === 0, "页面换绑：正常路径无护栏事件");
  }
  // P2: 内存列表为空、旧身份有页面 → 取回内存、不删旧索引、有 pages.guard
  {
    const { io, byIdentity, deleted, guards } = makeIO();
    byIdentity.set("old", [{ id: "p1", title: "页面1", html: "<p>1</p>", createdAt: 1, updatedAt: 1 }]);
    const res = await rebindPagesForSavedFile(io, doc, [], "new", "old");
    assert(res.restored && res.pages.length === 1, "页面护栏：空内存从旧身份取回页面");
    assert(!deleted.includes("old"), "页面护栏：护栏触发时不删旧索引");
    assert(byIdentity.get("new")?.length === 1, "页面护栏：取回的页面写进新索引");
    assert(guards.includes("restore"), "页面护栏：记 restore 护栏事件");
  }
  // P3: 新索引写失败 → 旧索引没被删
  {
    const { io, byIdentity, deleted, guards } = makeIO();
    byIdentity.set("old", [{ id: "p1", title: "页面1", html: "<p>1</p>", createdAt: 1, updatedAt: 1 }]);
    const failing: PageRebindIO = { ...io, save: async () => false };
    const res = await rebindPagesForSavedFile(failing, doc, [{ id: "p1", title: "页面1", html: "<p>1</p>", createdAt: 1, updatedAt: 1 }], "new", "old");
    assert(!res.saved && !deleted.includes("old"), "页面护栏：新索引写失败不删旧索引");
    assert(guards.includes("saveFailed"), "页面护栏：记 saveFailed 护栏事件");
    assert(byIdentity.get("old")?.length === 1, "页面护栏：失败后旧身份页面仍在");
  }
  // P2 变体：内存空且旧身份也没有页面 → 正常写空索引，无护栏
  {
    const { io, deleted, guards } = makeIO();
    const res = await rebindPagesForSavedFile(io, doc, [], "new", "old");
    assert(res.saved && !res.restored && deleted.includes("old") && guards.length === 0, "页面换绑：内存和旧身份都为空时正常换绑");
  }
}

/* ---------- 源码接线断言（AgentSidebar / toolRunner 的关键调用） ---------- */

function testWiring() {
  const sidebar = src("../src/AgentSidebar.tsx");
  assert(sidebar.includes("JSON.parse(quoteUnsafeBigInts(call?.function?.arguments"), "接线：工具参数解析前过大整数护栏");
  assert(sidebar.includes("if (out === undefined || out === null) out = { done: true };"), "接线：侧栏对 undefined 回执兜底");
  const runner = src("../src/agent/toolRunner.ts");
  assert(runner.includes("const conv = convertWriteValues(values, { asText })"), "接线：write 分支走写入转换");
  assert(runner.includes("readRangeBlocks(rng)"), "接线：read_range 走共用读取函数");
  assert(runner.includes("{ hasHeader: args.hasHeader }"), "接线：task(sort) 透传 hasHeader");
  const sortSrc = src("../src/sort.ts");
  assert(sortSrc.includes("runUndoGrouped") && sortSrc.includes("sheet.command.re-calc-filter"), "接线：排序写回在撤销分组里，筛选重算同组");
  assert(!sortSrc.includes("api.disposeUnit") && !sortSrc.includes("api.createWorkbook"), "接线：排序不再整簿重建");
  assert(!sortSrc.includes("wb.save()"), "接线：排序不再读快照");
  const tr = src("../src/features/taskRunner.ts");
  assert(tr.includes("readRangeBlocks(sh3.getRange"), "接线：sql-query 走共用读取函数");
  assert(tr.includes("remaining: after"), "接线：task(undo) 回执带 remaining 且以计数为准");
}

testConvertWriteValues();
testIdLike();
testQuoteUnsafeBigInts();
testOrganizeCellRead();
testSortHelpers();
testMergeDiscards();
testDateAnalysis();
await testPagesGuard();
testWiring();
console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
