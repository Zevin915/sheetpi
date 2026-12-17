/**
 * 独立验收探针 A（PV2-5 × PV2-7 集成语义点①）：页字段过滤 × 计算字段虚拟列的原行号对位。
 * 不复用实现者的回归用例数据：随机 600 例 + 定向最小复现，期望值由**独立 oracle**
 * （逐行过滤 → 手算公式 → 聚合）给出，不调用产品的求值器 / 过滤器。
 * 用法：node node_modules/tsx/dist/cli.mjs audit-tools/probes/pv2-accept/probe-a-filter-calc.ts
 */
import { computePivot } from "../../../src/pivot/compute";
import type { PivotGrid, PivotSpec, PivotCellValue } from "../../../src/pivot/model";

let ok = 0;
let bad = 0;
function check(cond: boolean, msg: string): void {
  if (cond) ok++;
  else {
    bad++;
    console.log("FAIL: " + msg);
  }
}

const BLANK = "(空白)";
const zh = { lang: "zh-CN" as const, blankLabel: BLANK };

/** 可复现的伪随机（mulberry32） */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Row = { 季度: string | null; 区域: string; 销售额: number; 数量: number };

function toGrid(rows: Row[]): PivotGrid {
  return [
    ["季度", "区域", "销售额", "数量"],
    ...rows.map((r) => [r.季度, r.区域, r.销售额, r.数量] as PivotCellValue[]),
  ];
}

type CalcKind = "提成" | "单价" | "加权";
const CALC_DEFS: Record<CalcKind, { name: string; formula: string; fn: (r: Row) => number }> = {
  提成: { name: "提成", formula: "销售额*0.1", fn: (r) => r.销售额 * 0.1 },
  // 非线性：逐行求值再聚合 ≠ 对聚合值求值
  单价: { name: "单价", formula: "销售额/数量", fn: (r) => r.销售额 / r.数量 },
  // IF + 比较：两个分支结果不同，错位取行会放大差异
  加权: { name: "加权", formula: "IF(销售额>200, 销售额*2, 销售额+数量)", fn: (r) => (r.销售额 > 200 ? r.销售额 * 2 : r.销售额 + r.数量) },
};
type Agg = "sum" | "count" | "avg" | "max" | "min";
const AGGS: Agg[] = ["sum", "count", "avg", "max", "min"];

function keepBySel(r: Row, sel: string | string[] | null | undefined): boolean {
  if (sel === undefined || sel === null) return true;
  const lab = labelOf(r.季度);
  return Array.isArray(sel) ? sel.includes(lab) : sel === lab;
}
const labelOf = (v: string | null): string => (v === null || v === undefined || v === "" ? BLANK : String(v));

/** 独立 oracle：先按标签过滤数据行，再逐行手算，最后聚合 */
function oracle(rows: Row[], sel: string | string[] | null | undefined, calc: CalcKind, agg: Agg): number | null {
  const keep = rows.filter((r) => keepBySel(r, sel));
  if (agg === "count") return keep.length;
  const vals = keep.map((r) => CALC_DEFS[calc].fn(r)).filter((v) => typeof v === "number" && Number.isFinite(v));
  if (!vals.length) return agg === "sum" ? 0 : null;
  if (agg === "sum") return vals.reduce((a, b) => a + b, 0);
  if (agg === "avg") return vals.reduce((a, b) => a + b, 0) / vals.length;
  if (agg === "max") return Math.max(...vals);
  return Math.min(...vals);
}

const near = (a: unknown, b: number | null): boolean =>
  b === null ? a === null : typeof a === "number" && Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));

function specOf(calc: CalcKind, agg: Agg, sel: string | string[] | null | undefined, nRows = 4): PivotSpec {
  return {
    name: "P",
    source: { sheet: "明细", ref: `A1:D${nRows + 1}` },
    host: { sheet: "透视表", cell: "A1" },
    filters: ["季度"],
    rows: ["区域"],
    cols: [],
    values: [{ field: calc, agg, caption: `求和项:${calc}` }],
    ...(sel !== undefined ? { filterSelections: { 季度: sel } } : {}),
    calcFields: [{ name: calc, formula: CALC_DEFS[calc].formula }],
    layout: "compact",
    rowSubtotals: true,
    rowGrandTotals: true,
    colGrandTotals: true,
  };
}

/* ---------- 1. 随机性质测试：产品 compute 对拍独立 oracle ---------- */
function randomCases(n: number): void {
  const rand = rng(20261217);
  const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
  let cases = 0;
  let filteredZero = 0;
  let multiSel = 0;
  for (let i = 0; i < n; i++) {
    const nRows = 3 + Math.floor(rand() * 40);
    const rows: Row[] = [];
    for (let r = 0; r < nRows; r++) {
      const q = rand();
      // 季度：Q1..Q4 + 空白（空白占 1/7）
      rows.push({
        季度: q < 1 / 7 ? null : "Q" + (1 + Math.floor(rand() * 4)),
        区域: pick(["东区", "西区", "南区", "北区"]),
        销售额: Math.round((rand() * 500 - 100) * 100) / 100, // 含负数与小数
        数量: 1 + Math.floor(rand() * 9),
      });
    }
    const grid = toGrid(rows);
    const labels = [...new Set(rows.map((r) => labelOf(r.季度)))];
    // 选中项：全部 / 单选 / 多选（1..labels.length-1 项）
    let sel: string | string[] | null | undefined;
    const kind = rand();
    if (kind < 0.2) sel = undefined;
    else if (kind < 0.4) sel = null;
    else if (kind < 0.75) sel = pick(labels);
    else {
      const k = 1 + Math.floor(rand() * (labels.length - 1));
      sel = [...labels].sort(() => rand() - 0.5).slice(0, k);
      multiSel++;
    }
    const calc = pick(Object.keys(CALC_DEFS) as CalcKind[]);
    const agg = pick(AGGS);
    const spec = specOf(calc, agg, sel, nRows);
    let res;
    try {
      res = computePivot(spec, grid, zh);
    } catch (e) {
      check(false, `随机例 ${i}: compute 抛错 ${String(e)}`);
      continue;
    }
    const exp = oracle(rows, sel, calc, agg);
    cases++;
    if (res.grandTotal.values[0] === 0 && exp === 0 && agg !== "count") filteredZero++;
    check(near(res.grandTotal.values[0], exp), `随机例 ${i}: 总计 期望 ${exp} 实际 ${res.grandTotal.values[0]}（calc=${calc} agg=${agg} sel=${JSON.stringify(sel)} rows=${nRows}）`);
    // 逐区域对拍：只对「过滤后仍有数据」的区域比对；被过滤空的区域不应出现在结果行里
    const regions = [...new Set(rows.map((r) => r.区域))];
    const present = regions.filter((g) => rows.some((r) => r.区域 === g && keepBySel(r, sel)));
    const absent = regions.filter((g) => !present.includes(g));
    const labelsOut = res.rows.map((x) => x.label);
    check(JSON.stringify([...labelsOut].sort()) === JSON.stringify([...present].sort()), `随机例 ${i}: 行标签集合 = 过滤后出现的区域（结果 ${JSON.stringify(labelsOut)} / 期望 ${JSON.stringify(present)}）`);
    for (const g of present) {
      const sub = rows.filter((r) => r.区域 === g);
      const expG = oracle(sub, sel, calc, agg);
      const row = res.rows.find((x) => x.label === g);
      check(!!row && near(row.values[0], expG), `随机例 ${i}: 区域 ${g} 期望 ${expG} 实际 ${row?.values[0] ?? "<缺行>"}`);
    }
    void absent;
  }
  console.log(`随机性质测试：${cases} 例（多选 ${multiSel} 例；过滤后为空的用例另见定向 3）`);
}

/* ---------- 2. 定向最小复现：错位取行必然给出不同答案 ---------- */
function targeted(): void {
  // 前 3 行是 Q2/Q3（被过滤掉），其提成/单价/加权与 Q1 行完全不同——
  // 若实现用「过滤后行号」直接取全量虚拟列，会取到前 3 行（非 Q1）的值。
  const rows: Row[] = [
    { 季度: "Q2", 区域: "北区", 销售额: 1000, 数量: 1 },
    { 季度: "Q3", 区域: "北区", 销售额: 2000, 数量: 2 },
    { 季度: "Q4", 区域: "北区", 销售额: 3000, 数量: 3 },
    { 季度: "Q1", 区域: "东区", 销售额: 100, 数量: 1 },
    { 季度: "Q1", 区域: "西区", 销售额: 50, 数量: 2 },
    { 季度: "Q1", 区域: "东区", 销售额: 30, 数量: 3 },
    { 季度: "Q1", 区域: "南区", 销售额: 250, 数量: 5 },
  ];
  const grid = toGrid(rows);
  const specT = (calc: CalcKind, agg: Agg, sel: string | string[] | null | undefined) => specOf(calc, agg, sel, rows.length);
  const mis = computePivot({ ...specT("提成", "sum", "Q1"), filterSelections: undefined }, grid, zh);
  void mis;
  for (const calc of Object.keys(CALC_DEFS) as CalcKind[]) {
    for (const agg of AGGS) {
      const res = computePivot(specT(calc, agg, "Q1"), grid, zh);
      const exp = oracle(rows, "Q1", calc, agg);
      check(near(res.grandTotal.values[0], exp), `定向：calc=${calc} agg=${agg} 总计 期望 ${exp} 实际 ${res.grandTotal.values[0]}`);
    }
  }
  // 提成 sum：Q1 = (100+50+30+250)*0.1 = 43（错位会取到 1000+2000+3000 行 → 600）
  const t = computePivot(specT("提成", "sum", "Q1"), grid, zh);
  check(near(t.grandTotal.values[0], 43), `定向：提成 Q1 总计 = 43（实际 ${t.grandTotal.values[0]}）`);
  const east = t.rows.find((x) => x.label === "东区");
  check(!!east && near(east.values[0], 13), `定向：提成 东区 = 13（实际 ${east?.values[0]}）`);
  // 单价 avg（非线性）：Q1 四行 100/1, 50/2, 30/3, 250/5 → (100+25+10+50)/4 = 46.25
  const u = computePivot(specT("单价", "avg", "Q1"), grid, zh);
  check(near(u.grandTotal.values[0], 46.25), `定向：单价 avg Q1 = 46.25（实际 ${u.grandTotal.values[0]}）`);

  // 3. 过滤后无行：sum=0 / count=0 / 其余 null（不应回退到未过滤的虚拟列）
  for (const agg of AGGS) {
    const res = computePivot(specT("提成", agg, "Q不存在"), grid, zh);
    const exp: number | null = agg === "sum" ? 0 : agg === "count" ? 0 : null;
    check(near(res.grandTotal.values[0], exp), `空过滤：agg=${agg} 期望 ${exp} 实际 ${res.grandTotal.values[0]}`);
    check(res.dataRows === 0, `空过滤：dataRows=0（实际 ${res.dataRows}）`);
  }

  // 4. 两个页字段同时过滤（季度 + 区域都在筛选区；行字段换成销售额分桶的替代：用「数量」做行）
  const spec2: PivotSpec = {
    ...specT("加权", "sum", "Q1"),
    filters: ["季度", "区域"],
    rows: ["数量"],
    filterSelections: { 季度: "Q1", 区域: ["东区", "南区"] },
  };
  const r2 = computePivot(spec2, grid, zh);
  // Q1 ∧ 区域∈{东区,南区}：(100+1) + (30+3) + 250*2 = 634
  check(near(r2.grandTotal.values[0], 634), `双页字段：加权 sum = 634（实际 ${r2.grandTotal.values[0]}）`);
  const r2b = computePivot({ ...spec2, filterSelections: { 季度: ["Q1", "Q2"], 区域: "东区" } }, grid, zh);
  // (100+1)+(30+3) = 134
  check(near(r2b.grandTotal.values[0], 134), `双页字段（多选+单选）：加权 sum = 134（实际 ${r2b.grandTotal.values[0]}）`);

  // 5. 源列值字段 + 计算字段值字段并存的同一条表：过滤只影响行集合，源列与虚拟列各自正确
  const spec3: PivotSpec = {
    ...specT("提成", "sum", "Q1"),
    values: [
      { field: "销售额", agg: "sum", caption: "求和项:销售额" },
      { field: "提成", agg: "sum", caption: "求和项:提成" },
    ],
  };
  const r3 = computePivot(spec3, grid, zh);
  check(near(r3.grandTotal.values[0], 430) && near(r3.grandTotal.values[1], 43), `源列+虚拟列并存：430 / 43（实际 ${r3.grandTotal.values.join(" / ")}）`);

  // 6. 能力校验仍在未过滤源上：过滤后子集无数值、但全量有数值 → 不应抛「非数值列」
  const rowsText: Row[] = [
    { 季度: "Q1", 区域: "东区", 销售额: 10, 数量: 1 },
    { 季度: "Q2", 区域: "西区", 销售额: 20, 数量: 1 },
  ];
  const g2 = toGrid(rowsText);
  const r6 = computePivot(specOf("提成", "avg", "Q3", 2), g2, zh);
  check(r6.grandTotal.values[0] === null, `空过滤 avg = null（实际 ${r6.grandTotal.values[0]}）`);
  void rowsText;
}

randomCases(600);
targeted();
console.log(`\n探针 A：${ok} 通过 / ${bad} 失败`);
if (bad) process.exit(1);
