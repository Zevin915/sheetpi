/**
 * 终验探针 s12（补修②，纯函数）：日期标签「按部件互认」会不会把不同的日期 / 不同的标签当成同一个。
 * 方案乙把 pivotLabelMatchesItem 从写出器推广到了 compute 的页字段过滤与差异档基准（全部字段、不只日期列），
 * 并且对「月/日 在前」的显示格式给歧义双候选、任一对上即同日。期望（独立口径）：
 *   同一列的显示口径一致——m/d/yyyy 列里 5/1/2026 是 5 月 1 日，不是 1 月 5 日；
 *   选中 1/5/2026 只应筛进显示为 1/5/2026 的行；差异档基准项同理；
 *   非日期列的标签只认精确相等（"4-3" 与 "3-4" 是两个规格，"5.1" 与 "1.5" 是两个数）。
 * 用法：node node_modules/tsx/dist/cli.mjs audit-tools/probes/pv2-accept/s12_date_pairing.ts
 *       PV_ROOT=<别的树根> 同一句 —— 对照跑（如 9-fix：同一份探针应全绿，证明是补修②新引入的）
 */
import { fileURLToPath, pathToFileURL } from "node:url";

type Row = [string, string, number];

let ok = 0;
let bad = 0;
/** 通过只打印断言本体；不通过时追加「—— 【发现 Zx】…」尾注（与浏览器探针 s13 同一约定） */
function check(cond: boolean, msg: string): void {
  const cut = msg.indexOf(" —— ");
  const head = cut >= 0 ? msg.slice(0, cut) : msg;
  if (cond) {
    ok++;
    console.log("ok: " + head);
  } else {
    bad++;
    console.log("FAIL: " + msg);
  }
}
const show = (s: string): string => JSON.stringify(s).replace(/\\\\/g, "\\");
const zh = { lang: "zh-CN" as const, blankLabel: "(空白)" };

function gridOf(rows: Row[]): unknown[] {
  return [["日期", "区域", "销售额"], ...rows];
}
/** 独立 oracle：按显示标签精确过滤后分区求和 */
function oracle(rows: Row[], keep: (r: Row) => boolean): { byRegion: Record<string, number>; total: number } {
  const byRegion: Record<string, number> = {};
  for (const r of rows.filter(keep)) byRegion[r[1]] = (byRegion[r[1]] ?? 0) + r[2];
  return { byRegion, total: Object.values(byRegion).reduce((a, b) => a + b, 0) };
}

async function main(): Promise<void> {
  const root = (process.env.PV_ROOT ?? fileURLToPath(new URL("../../../", import.meta.url))).replace(/\/$/, "");
  const { pivotLabelMatchesItem, dateLabelCandidates } = await import(pathToFileURL(`${root}/src/pivot/model.ts`).href);
  const { computePivot } = await import(pathToFileURL(`${root}/src/pivot/compute.ts`).href);
  console.log(`被测树：${root}`);

  /* ---------- A. 纯函数：不同标签不应互认 ---------- */
  const mirrorPairs: Array<[string, string, string]> = [
    ["5/1/2026", "1/5/2026", "m/d/yyyy：5 月 1 日 vs 1 月 5 日"],
    ["3/2/2026", "2/3/2026", "m/d/yyyy：3 月 2 日 vs 2 月 3 日"],
    ["11/12/2026", "12/11/2026", "m/d/yyyy：11 月 12 日 vs 12 月 11 日"],
  ];
  for (const [a, b, note] of mirrorPairs) {
    check(!pivotLabelMatchesItem(a, b), `标签 ${show(a)} 与 ${show(b)} 是不同的日期（${note}），不应互认 —— 【发现 Z1】歧义双候选把镜像日期当成同一天`);
    check(!pivotLabelMatchesItem(b, a), `反向同理：${show(b)} 与 ${show(a)} 不应互认 —— 【发现 Z1】`);
  }
  const plainPairs: Array<[string, string, string]> = [
    ["1.05", "1.5", "带小数的数值标签：1.05 与 1.5 是两个数"],
    ["3-4", "3.4", "文本标签：规格 3-4 与 3.4 是两个值"],
    ["4-3", "3-4", "文本标签：规格 4-3 与 3-4 是两个值"],
  ];
  for (const [a, b, note] of plainPairs) {
    check(!pivotLabelMatchesItem(a, b), `非日期列标签 ${show(a)} 与 ${show(b)}（${note}），不应互认，实际互认 —— 【发现 Z2】无年短标签正则误吞 a.bc / a-bc / x.y`);
  }

  /* ---------- A'. 对照：该对认的仍然对认（方案乙的修法不回退） ---------- */
  const serial = "46027"; // 2026-01-05
  for (const want of ["2026-01-05", "2026/1/5", "2026年1月5日", "2026-01-05 00:00"]) {
    check(pivotLabelMatchesItem(serial, want), `对照：序列数 ${serial} ↔ ${show(want)}（年在前的无歧义格式）应对认`);
  }
  check(!pivotLabelMatchesItem(serial, "2026-01-06"), "对照：不同日期不应对上");
  check(pivotLabelMatchesItem("Q1", "Q1") && !pivotLabelMatchesItem("Q1", "Q2"), "对照：普通文本只认精确相等");

  /* ---------- B. computePivot：页字段过滤 ---------- */
  const baseSpec = (nRows: number) => ({
    name: "P",
    source: { sheet: "明细", ref: `A1:C${nRows + 1}` },
    host: { sheet: "透视表", cell: "A1" },
    cols: [] as string[],
    layout: "compact" as const,
    rowSubtotals: true,
    rowGrandTotals: true,
    colGrandTotals: true,
  });
  function runFilter(rows: Row[], sel: string | string[], note: string, tag: string, keep?: (r: Row) => boolean): void {
    const exp = oracle(rows, keep ?? ((r) => (Array.isArray(sel) ? sel.includes(r[0]) : sel === r[0])));
    const spec = { ...baseSpec(rows.length), filters: ["日期"], rows: ["区域"], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }], filterSelections: { 日期: sel } };
    const res = computePivot(spec, gridOf(rows), zh);
    for (const [region, amount] of Object.entries(exp.byRegion)) {
      const row = res.rows.find((r) => r.label === region);
      check(!!row && row.values[0] === amount, `${note}：${region} 应 = ${amount}，实际 ${row ? String(row.values[0]) : "(无此行)"} —— ${tag}`);
    }
    const extra = res.rows.filter((r) => !(r.label in exp.byRegion));
    for (const r of extra) check(false, `${note}：多出一行 ${show(r.label)} = ${String(r.values[0])} —— ${tag}`);
    check(res.grandTotal.values[0] === exp.total, `${note}：总计应 = ${exp.total}，实际 ${String(res.grandTotal.values[0])} —— ${tag}`);
  }
  // m/d/yyyy 显示口径的日期列：1/5/2026 = 1 月 5 日，5/1/2026 = 5 月 1 日
  const mdRows: Row[] = [
    ["1/5/2026", "东区", 120],
    ["1/5/2026", "西区", 100],
    ["5/1/2026", "东区", 200],
    ["5/1/2026", "西区", 50],
  ];
  runFilter(mdRows, "1/5/2026", "m/d/yyyy 列单选 1/5/2026", "【发现 Z1】筛选把镜像日期 5/1/2026 的行也筛进来了");
  runFilter(mdRows, ["1/5/2026"], "m/d/yyyy 列多选 [1/5/2026]", "【发现 Z1】");
  // d/m/yyyy 显示口径：同一组数据换成「日在前」，结论一样——选中谁就只筛显示为它的行
  runFilter(mdRows, "5/1/2026", "d/m/yyyy 列单选 5/1/2026", "【发现 Z1】筛选把镜像日期 1/5/2026 的行也筛进来了");
  // 对照：年在前的口径（方案乙要修的读回场景）—— ISO 选中项对得上显示文本行，且不多筛
  const isoRows: Row[] = [
    ["2026/1/5", "东区", 120],
    ["2026/1/5", "西区", 100],
    ["2026/5/1", "东区", 200],
    ["2026/5/1", "西区", 50],
  ];
  runFilter(isoRows, "2026-01-05", "对照：yyyy/m/d 列 + 读回的 ISO 选中项（= 2026/1/5 的行）", "对照失败", (r) => r[0] === "2026/1/5");
  // 日期时间列（带时刻）：同一天的两个时刻是两个不同的标签
  const dtRows: Row[] = [
    ["2026-01-05 10:30", "东区", 120],
    ["2026-01-05 14:00", "东区", 200],
    ["2026-01-06 09:00", "西区", 50],
  ];
  runFilter(dtRows, "2026-01-05 10:30", "日期时间列（yyyy-mm-dd hh:mm）单选 2026-01-05 10:30", "【发现 Z3】按日截断把同一天其它时刻的行也筛进来了");
  check(!pivotLabelMatchesItem("2026-01-05 10:30", "2026-01-05 14:00"), "标签 2026-01-05 10:30 与 2026-01-05 14:00 是同一天的两个时刻，不应互认 —— 【发现 Z3】尾部时间一律剥掉");

  /* ---------- C. computePivot：非日期列做页字段 ---------- */
  type PlainRow = { label: string; region: string; amount: number; cell: unknown };
  function runPlainFilter(field: string, rows: PlainRow[], sel: string, note: string, tag: string): void {
    const exp = oracle(rows.map((r) => [r.label, r.region, r.amount]), (r) => r[0] === sel);
    const spec = { ...baseSpec(rows.length), filters: [field], rows: ["区域"], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }], filterSelections: { [field]: sel } };
    const res = computePivot(spec, [[field, "区域", "销售额"], ...rows.map((r) => [r.cell, r.region, r.amount])], zh);
    check(res.grandTotal.values[0] === exp.total, `${note}：总计应 = ${exp.total}，实际 ${String(res.grandTotal.values[0])} —— ${tag}`);
  }
  const textRows: PlainRow[] = [
    { label: "3-4", region: "甲", amount: 10, cell: "3-4" },
    { label: "3-4", region: "乙", amount: 20, cell: "3-4" },
    { label: "3.4", region: "甲", amount: 300, cell: "3.4" },
  ];
  runPlainFilter("规格", textRows, "3-4", "规格列（文本 3-4 / 3.4）做页字段选中 3-4", "【发现 Z2】非日期文本标签被当成无年日期互认");
  const numRows: PlainRow[] = [
    { label: "1.5", region: "甲", amount: 10, cell: 1.5 },
    { label: "1.5", region: "乙", amount: 20, cell: 1.5 },
    { label: "1.05", region: "甲", amount: 300, cell: 1.05 },
  ];
  runPlainFilter("系数", numRows, "1.5", "系数列（数值 1.5 / 1.05）做页字段选中 1.5", "【发现 Z2】非日期数值标签被当成无年日期互认");

  /* ---------- D. 差异档：基准项 ---------- */
  function diffCase(rows: Row[], baseItem: string, note: string, exp: Record<string, number>, tag: string): void {
    const spec = {
      ...baseSpec(rows.length),
      filters: [],
      rows: ["日期"],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "日期", baseItem }],
      rowSubtotals: false,
      rowGrandTotals: false,
      colGrandTotals: false,
    };
    const res = computePivot(spec, gridOf(rows), zh);
    for (const [label, want] of Object.entries(exp)) {
      const row = res.rows.find((r) => r.label === label);
      const got = row?.displayValues?.[0];
      check(got === want, `${note}：行 ${show(label)} 的差异应 = ${want}，实际 ${String(got)} —— ${tag}`);
    }
  }
  const mdRows5First: Row[] = [
    ["5/1/2026", "东区", 200],
    ["1/5/2026", "东区", 120],
    ["1/5/2026", "西区", 100],
    ["5/1/2026", "西区", 50],
  ];
  // 基准 = 1 月 5 日（m/d/yyyy 显示为 1/5/2026，合计 220）：1/5/2026 差异 0；5/1/2026 差异 250 − 220 = 30
  diffCase(mdRows5First, "2026-01-05", "差异档：m/d/yyyy 列 + 读回的 ISO 基准项（5/1/2026 的行在前）", { "1/5/2026": 0, "5/1/2026": 30 }, "【发现 Z1】基准项取到了镜像日期");
  diffCase(mdRows, "2026-01-05", "差异档：m/d/yyyy 列 + 读回的 ISO 基准项（1/5/2026 的行在前）", { "1/5/2026": 0, "5/1/2026": 30 }, "【发现 Z1】基准项取到了镜像日期");
  diffCase(mdRows, "1/5/2026", "对照：差异档：m/d/yyyy 列 + 会话里的显示文本基准项", { "1/5/2026": 0, "5/1/2026": 30 }, "对照失败");
  diffCase(isoRows, "2026-01-05", "对照：差异档：yyyy/m/d 列 + ISO 基准项", { "2026/1/5": 0, "2026/5/1": 30 }, "对照失败");
  // 基准 = 5 月 1 日（m/d/yyyy 显示为 5/1/2026，合计 250）：5/1/2026 差异 0；1/5/2026 差异 220 − 250 = −30
  diffCase(mdRows, "2026-05-01", "差异档：m/d/yyyy 列 + 读回的 ISO 基准项（基准 = 5 月 1 日）", { "5/1/2026": 0, "1/5/2026": -30 }, "【发现 Z1】基准项取到了镜像日期");
  diffCase(mdRows, "5/1/2026", "对照：差异档：m/d/yyyy 列 + 会话里的显示文本基准项（基准 = 5 月 1 日）", { "5/1/2026": 0, "1/5/2026": -30 }, "对照失败");
  void (() => {
    const spec = { ...baseSpec(mdRows.length), filters: [], rows: ["日期"], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "日期", baseItem: "2026-01-05" }], rowSubtotals: false, rowGrandTotals: false, colGrandTotals: false };
    const res = computePivot(spec, gridOf(mdRows5First), zh);
    console.log(`（差异档明细：ISO 基准 2026-01-05、5/1/2026 在前）${res.rows.map((r) => `${r.label}: 聚合 ${String(r.values[0])} / 差异 ${String(r.displayValues?.[0])}`).join("；")}`);
  })();

  const cand = typeof dateLabelCandidates === "function" ? (x: string) => JSON.stringify(dateLabelCandidates(x)) : () => "(该版本没有 dateLabelCandidates)";
  /* ---------- E. 覆盖面观察（不计分）：方案乙还没认的日期显示格式 ---------- */
  for (const [want, note] of [["Jan 5, 2026", "mmmm d, yyyy 的短月名写法 / mmm d, yyyy"], ["January 5, 2026", "mmmm d, yyyy（英文环境长日期）"], ["5-Jan-26", "d-mmm-yy（内置 15）"], ["Jan-26", "mmm-yy（内置 17）"], ["1/5/26", "m/d/yy（两位年）"], ["26-1-5", "yy-m-d（两位年）"]] as Array<[string, string]>) {
    console.log(`INFO: 序列数 ${serial} ↔ ${show(want)}（${note}）：${pivotLabelMatchesItem(serial, want) ? "对认" : "不对认"}${pivotLabelMatchesItem(serial, want) ? "" : " —— 【建议 Z4】方案乙的候选集还没收这种显示格式（读回 ISO 选中项 → 筛选后无行 / 写出时定义丢弃，即 R1b/R2 在这类格式上仍在）"}`);
  }

  console.log(`\n候选数示例：dateLabelCandidates("5/1/2026") = ${cand("5/1/2026")}；("3-4") = ${cand("3-4")}；("1.05") = ${cand("1.05")}`);
  console.log(`s12 日期标签互认：${ok} 通过 / ${bad} 失败`);
  if (bad) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
