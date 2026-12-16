// PV2-2 性能探针（Node 侧）：12 万格源（30000 行 × 4 列）上 computePivot + renderPivot 的纯函数计时。
// 蓝本 §7.2 / R20：刷新预算 ≤2s 的大头在 Univer 读源 / 写表，纯函数段终审实测只要几十毫秒——
// 本探针把这一段在本仓现码上复核一遍，数字写进 docs/pv2-report.md 的 PV2-2 节。
// 运行：pnpm exec tsx scripts/probe-pivot-perf-node.ts
const ROWS = 30000;

function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function main(): Promise<void> {
  const { renderPivotFromGrid } = await import("../src/pivot/render");
  const rnd = mulberry32(20261216);
  const regions = ["华东", "华北", "华南"];
  const products = ["产品A", "产品B", "产品C", "产品D"];
  const quarters = ["Q1", "Q2", "Q3", "Q4"];
  const grid: (string | number)[][] = [["区域", "产品", "季度", "销售额"]];
  for (let i = 0; i < ROWS; i++) {
    grid.push([
      regions[Math.floor(rnd() * 3)],
      products[Math.floor(rnd() * 4)],
      quarters[Math.floor(rnd() * 4)],
      100 + Math.floor(rnd() * 9900),
    ]);
  }
  const spec = {
    name: "PerfProbe",
    source: { sheet: "源", ref: `A1:D${ROWS + 1}` },
    host: { sheet: "出", cell: "A1" },
    filters: [],
    rows: ["区域"],
    cols: ["季度"],
    values: [{ field: "销售额", agg: "sum" as const, caption: "求和项:销售额" }],
    layout: "compact" as const,
    rowSubtotals: true,
    rowGrandTotals: true,
    colGrandTotals: true,
  };
  // 预热一次（JIT）
  renderPivotFromGrid(spec as never, grid as never, { lang: "zh-CN" });
  const runs: number[] = [];
  for (let k = 0; k < 5; k++) {
    const t0 = performance.now();
    const { render } = renderPivotFromGrid(spec as never, grid as never, { lang: "zh-CN" });
    const ms = performance.now() - t0;
    runs.push(ms);
    if (k === 0) console.log(`render: ${render.rows} 行 × ${render.cols} 列`);
  }
  const cells = (ROWS + 1) * 4;
  const min = Math.min(...runs).toFixed(1);
  const max = Math.max(...runs).toFixed(1);
  const sorted = [...runs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)].toFixed(1);
  console.log(`12 万格源（${ROWS} 行 × 4 列 = ${cells} 格）computePivot+renderPivot 纯函数：5 次 min/${median}/${max} ms（min/中位/max）`);
}

main().catch((e) => { console.error(e); process.exit(1); });
