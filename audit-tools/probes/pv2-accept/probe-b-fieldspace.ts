/**
 * 独立验收探针 B（PV2-7 × PV2-8 集成语义点②）：XML 字段空间三段式（源 + 计算字段 + 分组追加）。
 * 产件 = 计算字段数 0/1/2 × 分组形态 无/行数值/列日期/行+列 的全矩阵，外加差异档与重名两个对抗变体。
 * 这里只用产品写出器产件 + 产品自检/解析器读回；**独立判读**在 probe-b-check.py
 * （ElementTree 另起一套解析 + openpyxl 对象模型），不认产品解析器的结论。
 * 用法：node node_modules/tsx/dist/cli.mjs audit-tools/probes/pv2-accept/probe-b-fieldspace.ts [outDir]
 */
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { attachPivotPackage } from "../../../src/pivot/xml";
import { checkPivotPackage } from "../../../src/pivot/packageCheck";
import { xlsxToSnapshot } from "../../../src/convert";
import { parsePivotsFromRaw } from "../../../src/pivot/parse";
import { renderPivotFromGrid } from "../../../src/pivot/render";
import type { PivotGrid, PivotSpec } from "../../../src/pivot/model";

const outDir = resolve(process.argv[2] ?? "temp/verify-pv2/out/b");
mkdirSync(outDir, { recursive: true });

const header = ["季度", "区域", "销售额", "数量", "日期"];
const data: (string | number)[][] = [
  ["Q1", "东区", 30, 1, "2026-01-05"],
  ["Q1", "东区", 79, 2, "2026-01-20"],
  ["Q2", "东区", 120, 3, "2026-02-11"],
  ["Q2", "西区", 45, 1, "2026-02-25"],
  ["Q3", "西区", 200, 4, "2026-03-02"],
  ["Q3", "南区", 15, 5, "2026-03-18"],
  ["Q4", "南区", 160, 2, "2026-04-07"],
  ["Q4", "北区", 98, 3, "2026-04-22"],
  ["Q1", "北区", 260, 6, "2026-05-09"],
];
const grid: PivotGrid = [header, ...data] as PivotGrid;

type GKind = "none" | "rowNum" | "colDate" | "both";
const CALC_ALL = [
  { name: "提成", formula: "销售额*0.1" },
  { name: "提成2", formula: "提成+数量" },
];

interface Manifest {
  file: string;
  label: string;
  nSource: number;
  calcNames: string[];
  /** 期望：分组追加字段（按 spec.grouping 序） */
  groups: { field: string; appendedName: string; axis: "row" | "col" }[];
  rows: string[];
  cols: string[];
  /** 期望：各值字段的 cacheField 名 */
  values: string[];
  page: string | null;
  expectProductCheckErrors: number;
  notes: string[];
}

async function build(label: string, spec: PivotSpec, notes: string[] = [], g: PivotGrid = grid, hdr: string[] = header): Promise<Manifest> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("明细");
  ws.addRow(hdr);
  g.slice(1).forEach((r) => ws.addRow(r as (string | number)[]));
  const host = wb.addWorksheet("透视表");
  // 宿主静态区：用产品渲染器铺一份（attachPivotPackage 只管部件与接线）
  const { render } = renderPivotFromGrid(spec, g, { lang: "zh-CN" });
  const a0 = spec.host.cell.match(/[A-Z]+|[0-9]+/g) as string[];
  const r0 = Number(a0[1]) - 1;
  const c0 = a0[0].charCodeAt(0) - 65;
  for (const cell of render.cells) {
    if (cell.v === null || cell.v === undefined) continue;
    const ec = host.getCell(r0 + cell.r + 1, c0 + cell.c + 1);
    ec.value = cell.v;
    if (cell.style?.bold) ec.font = { bold: true };
  }
  const buf = await wb.xlsx.writeBuffer();
  const zip = await JSZip.loadAsync(buf);
  const res = await attachPivotPackage(zip, spec, g, {});
  const errors = await checkPivotPackage(zip);
  const out = await zip.generateAsync({ type: "nodebuffer" });
  const file = `b-${label}.xlsx`;
  writeFileSync(resolve(outDir, file), out);
  const snap: any = await xlsxToSnapshot(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
  const parsed = parsePivotsFromRaw(snap?.__pivotRaw ?? null);
  const p = parsed[0];
  const man: Manifest = {
    file,
    label,
    nSource: hdr.length,
    calcNames: (spec.calcFields ?? []).map((c) => c.name),
    groups: (spec.grouping ?? []).map((g) => ({
      field: g.field,
      appendedName: `${g.field}2`,
      axis: spec.rows.includes(g.field) ? "row" : "col",
    })),
    rows: spec.rows.slice(),
    cols: spec.cols.slice(),
    values: spec.values.map((v) => v.field),
    page: spec.filters[0] ?? null,
    expectProductCheckErrors: errors.length,
    notes,
  };
  console.log(
    `[${label}] 部件=${res.pivotTablePath} 自检错误=${errors.length}${errors.length ? "：" + errors.join("; ") : ""} | ` +
      `产品解析器读回：rows=${JSON.stringify(p?.rows)} cols=${JSON.stringify(p?.cols)} calc=${(p?.calcFields ?? []).map((c: any) => c.name).join(",")} ` +
      `values=${JSON.stringify((p?.values ?? []).map((v: any) => v.field))} recalc=${p?.recalc?.supported}` +
      (notes.length ? ` | 备注：${notes.join("；")}` : ""),
  );
  return man;
}

async function main(): Promise<void> {
  const manifest: Manifest[] = [];
  const base = (over: Partial<PivotSpec>): PivotSpec => ({
    name: "P",
    source: { sheet: "明细", ref: `A1:E${data.length + 1}` },
    host: { sheet: "透视表", cell: "A1" },
    filters: [],
    rows: ["区域"],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
    layout: "compact",
    rowSubtotals: true,
    rowGrandTotals: true,
    colGrandTotals: true,
    ...over,
  });
  for (let c = 0; c <= 2; c++) {
    for (const g of ["none", "rowNum", "colDate", "both"] as GKind[]) {
      const calc = CALC_ALL.slice(0, c);
      const grouping = [
        ...(g === "rowNum" || g === "both" ? [{ field: "销售额", kind: "numeric" as const, start: 0, end: 200, interval: 100 }] : []),
        ...(g === "colDate" || g === "both" ? [{ field: "日期", kind: "date" as const, by: "months" as const }] : []),
      ];
      manifest.push(await build(
        `c${c}-${g}`,
        base({
          filters: ["季度"],
          filterSelections: { 季度: "Q1" },
          rows: g === "rowNum" || g === "both" ? ["区域", "销售额"] : ["区域"],
          cols: g === "colDate" || g === "both" ? ["日期"] : [],
          values: [
            ...(c > 0 ? [{ field: "提成", agg: "sum" as const, caption: "求和项:提成" }] : []),
            { field: "销售额", agg: "sum" as const, caption: "求和项:销售额" },
            ...(c > 1 ? [{ field: "提成2", agg: "avg" as const, caption: "平均值项:提成2" }] : []),
          ],
          ...(c ? { calcFields: calc } : {}),
          ...(grouping.length ? { grouping } : {}),
        }),
      ));
    }
  }
  // 对抗变体 D1：差异档，基准字段 = 普通行字段（区域）——应是合法形状
  manifest.push(await build("diff-plain", base({
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "区域", baseItem: "东区" }],
  }), ["差异档基准=普通行字段"]));
  // 对抗变体 D2：差异档，基准字段 = 已分组的数值字段（销售额，行轴）——基准项下拉只会给源列原值
  manifest.push(await build("diff-grouped", base({
    rows: ["销售额"],
    grouping: [{ field: "销售额", kind: "numeric", start: 0, end: 200, interval: 100 }],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "销售额", baseItem: "120" }],
  }), ["差异档基准字段=已分组字段"]));
  // 对抗变体 N1：计算字段名 = 「分组字段名+2」（与追加分组字段重名）
  manifest.push(await build("dup-name", base({
    rows: ["销售额"],
    grouping: [{ field: "销售额", kind: "numeric", start: 0, end: 200, interval: 100 }],
    calcFields: [{ name: "销售额2", formula: "数量*2" }],
    values: [{ field: "销售额2", agg: "sum", caption: "求和项:销售额2" }],
  }), ["计算字段名与追加分组字段重名"]));
  // 对抗变体 C1：计算字段 × 值显示方式（百分比档 / 差异档），计算字段挂档位
  manifest.push(await build("calc-sda", base({
    calcFields: [{ name: "提成", formula: "销售额*0.1" }],
    values: [
      { field: "提成", agg: "sum", caption: "求和项:提成", showDataAs: "percentOfTotal" },
      { field: "提成", agg: "sum", caption: "求和项:提成2", showDataAs: "difference", baseField: "区域", baseItem: "东区" },
    ],
  }), ["计算字段 × 值显示方式"]));
  // 对抗变体 F1：页字段筛选 + 计算字段 + 分组 + 多值字段（colFields 的 -2 占位）全叠加
  manifest.push(await build("all-in", base({
    filters: ["季度"],
    filterSelections: { 季度: "Q1" },
    calcFields: [{ name: "提成", formula: "销售额*0.1" }],
    grouping: [{ field: "日期", kind: "date", by: "months" }],
    rows: ["区域"],
    cols: ["日期"],
    values: [
      { field: "提成", agg: "sum", caption: "求和项:提成" },
      { field: "销售额", agg: "count", caption: "计数项:销售额" },
    ],
  }), ["筛选+计算字段+日期分组+多值"]));
  // 对抗变体 N2：源表本来就有「销售额2」列（如「金额 / 金额2」这类命名），再对「销售额」分组
  const hdr2 = [...header, "销售额2"];
  const grid2: PivotGrid = [hdr2, ...data.map((r, i) => [...r, (i + 1) * 10])] as PivotGrid;
  manifest.push(await build("dup-name-src", {
    name: "P",
    source: { sheet: "明细", ref: `A1:F${data.length + 1}` },
    host: { sheet: "透视表", cell: "A1" },
    filters: [], rows: ["销售额"], cols: [],
    values: [{ field: "销售额2", agg: "sum", caption: "求和项:销售额2" }],
    layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
    grouping: [{ field: "销售额", kind: "numeric", start: 0, end: 200, interval: 100 }],
  }, ["源字段「销售额2」与追加分组字段重名"], grid2, hdr2));
  writeFileSync(resolve(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`\n产件 ${manifest.length} 个 → ${outDir}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
