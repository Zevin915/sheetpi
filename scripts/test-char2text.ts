// 字符转文字（数字 → 文本存储）回归测试（QA 字符转文字 2026-12-15）。
// 覆盖：planNumbersToText 混合数据集逐类决策、numbersToTextWith 执行器（mock sheet）、
// write-range 文本通道 asText 对数字的新语义（转换后类型 / 存储值 / 与绿三角标记的一致性）。
// 全部自造数据。运行：pnpm exec tsx scripts/test-char2text.ts
import { planNumbersToText, numbersToTextWith, type NumToTextPlan } from "../src/numToText";
import { convertWriteValues, FORCE_STRING } from "../src/writeValues";
import { isDateNumberFormat } from "../src/numeric";
import { isDateNumberFormat as isDateNumberFormatViaCharts } from "../src/charts";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const isText = (c: any) => c && typeof c === "object" && c.t === FORCE_STRING && typeof c.v === "string";

/* ---------- 判定口径共用：isDateNumberFormat 从 numeric 与 charts 导入是同一个函数 ---------- */
assert(isDateNumberFormat === isDateNumberFormatViaCharts, "isDateNumberFormat：numeric 与 charts 导出同一实现");
assert(isDateNumberFormat("yyyy-mm-dd") && isDateNumberFormat('yyyy"年"m"月"') && isDateNumberFormat("m/d/yyyy"), "isDateNumberFormat：日期格式认出");
assert(!isDateNumberFormat("#,##0.00") && !isDateNumberFormat("0.00%") && !isDateNumberFormat("") && !isDateNumberFormat(undefined), "isDateNumberFormat：数值格式不误判");
assert(!isDateNumberFormat("[h]:mm"), "isDateNumberFormat：[h] 累计时长不是日期");

/* ---------- planNumbersToText：混合数据集逐类决策 ---------- */
function plan(matrix: any[][], formats: string[][] = []): NumToTextPlan {
  return planNumbersToText(matrix, formats.length ? formats : matrix.map((r) => r.map(() => "")));
}
{
  // 自造混合数据集：整数 / 两位小数 / 一位小数 / 多位小数 / 浮点尾数 / 零 / 负数 / NaN / Infinity
  const p = plan([[123, 1234.56, 9876.5, 5555555.55], [0.1 + 0.2, 0, -12.5, Number.NaN], [Number.POSITIVE_INFINITY, 1234567890123456, 0.005, 66666.66]]);
  assert(p.stats.converted === 10 && p.cells.length === 10, `混合数字全转（12 格减 NaN/Infinity，实际 ${p.stats.converted}）`);
  assert(p.cells.every((x) => typeof x.text === "string"), "转换文本都是字符串");
  assert(p.cells[0].text === "123" && p.cells[1].text === "1234.56" && p.cells[2].text === "9876.5", "整数 / 两位小数 / 一位小数的文本面值");
  assert(p.cells[3].text === String(5555555.55), "浮点长尾值按 JS 最短表示转文本");
  assert(p.cells[4].text === "0.30000000000000004", "0.1+0.2 的文本面值保留完整尾数");
  assert(p.cells[5].text === "0" && p.cells[6].text === "-12.5", "零 / 负数照转");
  const texts = new Set(p.cells.map((x) => `${x.r},${x.c}`));
  assert(!texts.has("1,3") && !texts.has("2,0"), "NaN / Infinity 跳过");
}
{
  // 跳过类：公式 / 日期格式 / 文本 / 已是 FORCE_STRING / 布尔 / 错误值 / 空 / 富文本
  const cells = [
    [{ v: 1234.56, t: 2 }, { f: "=A1*2", v: 2469.12, t: 2 }, { v: 46000, t: 2 }, { v: "abc", t: 1 }],
    [{ v: "000123", t: 4 }, { v: true, t: 3 }, { v: "#DIV/0!", t: 1 }, null],
    [{ v: undefined, p: { body: { dataStream: "富" } } }, { v: 66666.66, t: 2 }, 999, ""],
  ];
  const p = plan(cells);
  assert(p.stats.formulas === 1, `公式格跳过计数（实际 ${p.stats.formulas}）`);
  assert(p.cells.map((x) => `${x.r},${x.c}`).join(" ") === "0,0 0,2 2,1 2,2", "数字格全转（1234.56 / 46000 / 66666.66 / 裸 999），其余不动");
  const p2 = planNumbersToText([[{ v: 46000, t: 2 }, { v: 46387, t: 2 }]], [["yyyy-mm-dd", "[h]:mm"]]);
  assert(p2.cells.length === 1 && p2.stats.dateFmt === 1, `日期格式格跳过、时长格式照转（${JSON.stringify(p2.stats)}）`);
  const p3 = planNumbersToText([[{ v: 1, t: 2 }, { v: 2, t: 2 }]], []);
  assert(p3.stats.converted === 2, "格式矩阵缺失时数字照转");
}

/* ---------- numbersToTextWith：mock sheet 执行器 ---------- */
{
  const written: { r: number; c: number; cell: any }[] = [];
  const mkRange = (cells: any[][], formats: string[][], r0: number, c0: number) => ({
    getCellDatas: () => cells,
    getNumberFormats: () => formats,
    getRange: () => ({ startRow: r0, startColumn: c0 }),
  });
  const rg1 = mkRange([[{ v: 1234.56, t: 2 }, { f: "=A1*2", v: 1, t: 2 }]], [["", ""]], 0, 0);
  const rg2 = mkRange([[{ v: 46000, t: 2 }]], [["yyyy-mm-dd"]], 9, 2);
  const sheet2 = {
    getSelection: () => ({ getActiveRangeList: () => ({ getRanges: () => [rg1, rg2] }) }),
    getRange: (r: number, c: number) => ({ setValue: (cell: any) => written.push({ r, c, cell }) }),
  };
  const res = numbersToTextWith(sheet2);
  assert(res.changed === 1 && res.skippedFormulas === 1 && res.skippedDates === 1, `执行器计数（${JSON.stringify(res)}）`);
  assert(written.length === 1 && written[0].r === 0 && written[0].c === 0, "只写转换格");
  assert(isText(written[0].cell) && written[0].cell.v === "1234.56", "写入 {v,t:4} 文本对象");
  // 无选区 / 空表安全
  assert(numbersToTextWith(null).changed === 0, "null sheet 安全");
  assert(numbersToTextWith({ getSelection: () => ({ getActiveRangeList: () => ({ getRanges: () => [] }) }) }).changed === 0, "空选区安全");
}

/* ---------- write-range 文本通道：asText 对数字的新语义 ---------- */
{
  // asText: true 时有限数字也按文本写（「不做任何类型识别」的文档语义；此前数字原样放行，
  // asText 转换悄悄丢一半）
  const r1 = convertWriteValues([[1234.56, 5555555.55, true, null, ""]], { asText: true });
  assert(isText(r1.cells[0][0]) && r1.cells[0][0].v === "1234.56", "asText：两位小数转文本");
  assert(isText(r1.cells[0][1]) && r1.cells[0][1].v === String(5555555.55), "asText：浮点长尾转文本");
  assert(r1.cells[0][2] === true, "asText：布尔不转（TRUE/FALSE 转文本会断统计公式）");
  assert(r1.cells[0][3] === null, "asText：null 清空语义不变");
  assert(isText(r1.cells[0][4]) && r1.cells[0][4].v === "", "asText：空串按文本写（原有行为，引擎只清值不清格式）");
  const r2 = convertWriteValues([[Number.NaN, Number.POSITIVE_INFINITY]], { asText: true });
  assert(Number.isNaN(r2.cells[0][0]) && r2.cells[0][1] === Number.POSITIVE_INFINITY, "asText：NaN/Infinity 保持数字原样");
  assert(convertWriteValues([[""]]).cells[0][0] === "", "无 asText：空串只清值不清格式（原有行为）");

  // 无 asText：数字原样、编号保护不变（卡号那套行为不能被动到）
  const r3 = convertWriteValues([[1234.56, "622202011100123", "000123", "13800138000", "'000123"]]);
  assert(r3.cells[0][0] === 1234.56, "无 asText：数字原样写");
  assert(isText(r3.cells[0][1]) && r3.cells[0][1].v === "622202011100123" && r3.kept.length >= 3, "卡号 / 前导零 / 手机号保护不变");
  assert(isText(r3.cells[0][4]) && r3.cells[0][4].v === "000123", "'000123 去引号保文本不变");
  const r4 = convertWriteValues([["2026-12-31", "12%"]], { asText: true });
  assert(isText(r4.cells[0][0]) && isText(r4.cells[0][1]), "asText：日期 / 百分比串也按文本（原有行为）");
}

console.log(`\n===== 字符转文字回归：${ok} 项通过，${fail} 项失败 =====`);
if (fail > 0) process.exit(1);
