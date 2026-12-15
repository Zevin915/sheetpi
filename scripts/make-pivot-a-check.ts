// 透视 A 阶段：生成给 Excel / WPS 目验的 5 份产物（规划 §4.5 G-A：T3、T5、T6、T8、T10）。
// 用法：pnpm exec tsx scripts/make-pivot-a-check.ts [--out 目录]
// 默认输出到 public/test-assets/pivot/a/（gitignore 的生成物，不入库）。
// 数据与 make-pivot-fixtures 同源（SEED 自造假数据，无真实业务数据）；每份产物生成后都过整包校验器。
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { xlsxToSnapshot, snapshotToXlsx } from "../src/convert";
import { checkPivotPackage } from "../src/pivot/packageCheck";
import {
  buildFixture, buildOrderRows, cacheDefinitionXml, dataFieldName, pivotTableXml, singlePlans,
  FIELD_NAMES, DATA_SHEET, type PivotPlan,
} from "./make-pivot-fixtures";

const repoRoot = resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const outDir = argv.includes("--out") ? resolve(argv[argv.indexOf("--out") + 1]) : resolve(repoRoot, "public/test-assets/pivot/a");
mkdirSync(outDir, { recursive: true });

const ab = (buf: any): ArrayBuffer =>
  buf instanceof ArrayBuffer ? buf : (buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);

async function makeF1(refresh = "0") {
  const rows = buildOrderRows();
  const { plan } = singlePlans(rows, { rowField: "region", cacheId: 1, name: "PivotTable1" });
  if (refresh !== "1") plan.cdXml = plan.cdXml.replace(/refreshOnLoad="[^"]*"/, `refreshOnLoad="${refresh}"`);
  return buildFixture("F1", [plan], [{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]);
}
/** F4：两张透视表各用一张源表、两个缓存（同 test-pivot.ts 的 makeF4） */
async function makeF4() {
  const rows = buildOrderRows();
  const rows2 = rows.map((r) => ({ ...r, amount: r.amount + 1000 }));
  const mk = (hostName: string, cacheId: number, name: string, srcSheet: string): PivotPlan => ({
    hostSheetName: hostName,
    ptXml: pivotTableXml({ name, cacheId, ref: "A3:B6", fields: FIELD_NAMES, rowFields: [0], dataFields: [{ name: dataFieldName("sum", FIELD_NAMES[3]), fld: 3, subtotal: "sum" }] }),
    cdXml: cacheDefinitionXml(FIELD_NAMES, "A1:D121", srcSheet),
    staticCells: [],
    dim: "A1:B1",
  });
  return buildFixture("F4", [
    mk("透视表1", 1, "PivotTable1", DATA_SHEET + "1"),
    mk("透视表2", 2, "PivotTable2", DATA_SHEET + "2"),
  ], [
    { name: DATA_SHEET + "1", rows }, { name: DATA_SHEET + "2", rows: rows2 },
    { name: "透视表1", rows: [] }, { name: "透视表2", rows: [] },
  ]);
}
function setCell(snap: any, sheetName: string, row0: number, col0: number, v: any) {
  const sd = snap.sheets.find((s: any) => s.name === sheetName);
  if (!sd) throw new Error(`找不到表 ${sheetName}`);
  (sd.cellData[String(row0)] ??= {})[String(col0)] = { v };
}
function renameSheet(snap: any, from: string, to: string) {
  const sd = snap.sheets.find((s: any) => s.name === from);
  if (!sd) throw new Error(`找不到表 ${from}`);
  sd.name = to;
}
function removeSheet(snap: any, name: string) {
  const i = snap.sheets.findIndex((s: any) => s.name === name);
  if (i < 0) throw new Error(`找不到表 ${name}`);
  const id = snap.sheets[i].id;
  snap.sheets.splice(i, 1);
  if (Array.isArray(snap.sheetOrder)) snap.sheetOrder = snap.sheetOrder.filter((x: string) => x !== id);
}
function addSheet(snap: any, id: string, name: string, rows: ReturnType<typeof buildOrderRows>) {
  const cellData: any = { 0: {} };
  FIELD_NAMES.forEach((h, i) => { cellData[0][String(i)] = { v: h }; });
  rows.forEach((r, ri) => {
    cellData[String(ri + 1)] = { 0: { v: r.region }, 1: { v: r.product }, 2: { v: r.quarter }, 3: { v: r.amount } };
  });
  snap.sheets.push({ id, name, cellData, rowCount: 200, columnCount: 10 });
  snap.sheetOrder?.push(id);
}

async function save(snap: any, edited: boolean, file: string, inspect: (zip: any) => void | Promise<void>) {
  const out = await snapshotToXlsx({ ...snap, __pivotEdited: edited });
  const bytes = Buffer.from(ab(out));
  const zip = await import("jszip").then((m) => m.default.loadAsync(bytes));
  const errs = await checkPivotPackage(zip as any);
  if (errs.length) throw new Error(`${file} 整包校验失败：${errs.join("；")}`);
  writeFileSync(`${outDir}/${file}`, bytes);
  await inspect(zip);
  console.log(`ok: ${file}（${bytes.length} 字节，整包校验通过）`);
}
const cdText = async (zip: any, path = "xl/pivotCache/pivotCacheDefinition1.xml") => await zip.file(path)!.async("string");
const sheetOf = (cd: string) => /worksheetSource[^>]*sheet="([^"]*)"/.exec(cd)?.[1] ?? "?";
const refreshOf = (cd: string) => /refreshOnLoad="([^"]*)"/.exec(cd)?.[1] ?? "?";

const rows = buildOrderRows();
const regionSums: Record<string, number> = {};
for (const r of rows) regionSums[r.region] = (regionSums[r.region] ?? 0) + r.amount;
const r0 = rows[0];
const t3Sums = { ...regionSums, [r0.region]: regionSums[r0.region] - r0.amount + 4321 };
const totalOf = (s: Record<string, number>) => Object.values(s).reduce((a, b) => a + b, 0);
console.log(`基准：${rows.length} 行；F1 原汇总 华北=${regionSums["华北"]} 华东=${regionSums["华东"]} 华南=${regionSums["华南"]} 总计=${totalOf(regionSums)}`);

async function main() {
  // T3：改源数据 D2（首行销售额）=4321，编辑保存；WPS / Excel 打开应自动刷新成新汇总
  {
    const snap: any = await xlsxToSnapshot(ab(await makeF1("0")));
    setCell(snap, DATA_SHEET, 1, 3, 4321);
    await save(snap, true, "A-T3-edited.xlsx", async (zip) => {
      const cd = await cdText(zip);
      console.log(`  期望：refreshOnLoad=${refreshOf(cd)}，sheet=${sheetOf(cd)}；刷新后 华北=${t3Sums[r0.region]}，总计=${totalOf(t3Sums)}`);
    });
  }
  // T5：源表改名 订单明细→数据改名
  {
    const snap: any = await xlsxToSnapshot(ab(await makeF1()));
    renameSheet(snap, DATA_SHEET, "数据改名");
    await save(snap, true, "A-T5-src-renamed.xlsx", async (zip) => {
      const cd = await cdText(zip);
      console.log(`  期望：refreshOnLoad=${refreshOf(cd)}，worksheetSource sheet=${sheetOf(cd)}；透视表页数值与原 F1 一致`);
    });
  }
  // T6：宿主表改名 透视表→报表改名
  {
    const snap: any = await xlsxToSnapshot(ab(await makeF1()));
    renameSheet(snap, "透视表", "报表改名");
    await save(snap, true, "A-T6-host-renamed.xlsx", async (zip) => {
      const cd = await cdText(zip);
      console.log(`  期望：refreshOnLoad=${refreshOf(cd)}；新工作表「报表改名」上的透视表活着且数值正常`);
    });
  }
  // T8：F4 删宿主表「透视表1」，剩「透视表2」
  {
    const snap: any = await xlsxToSnapshot(ab(await makeF4()));
    removeSheet(snap, "透视表1");
    await save(snap, true, "A-T8-drop-host.xlsx", async (zip) => {
      const cd = await cdText(zip, "xl/pivotCache/pivotCacheDefinition2.xml");
      console.log(`  期望：refreshOnLoad=${refreshOf(cd)}，只剩一个缓存（sheet=${sheetOf(cd)}）；「透视表2」活着且数值正常，无修复弹窗`);
    });
  }
  // T10：删源表，簿内同结构表「备份数据」承接；sheet、ref 改写到新表
  {
    const snap: any = await xlsxToSnapshot(ab(await makeF1()));
    removeSheet(snap, DATA_SHEET);
    addSheet(snap, "sheet3", "备份数据", rows);
    await save(snap, true, "A-T10-relocated.xlsx", async (zip) => {
      const cd = await cdText(zip);
      console.log(`  期望：refreshOnLoad=${refreshOf(cd)}，sheet=${sheetOf(cd)}，ref=${/worksheetSource[^>]*ref="([^"]*)"/.exec(cd)?.[1] ?? "?"}；数值与原 F1 一致`);
    });
  }
  console.log(`产物目录：${outDir}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
