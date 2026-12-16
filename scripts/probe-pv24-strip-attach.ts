// 透视 v2 PV2-4 探针：导入表改档「摘旧接新」写回（蓝本 §2.2 / §2.3 终审两场景的产品代码复跑）
// 用法：pnpm exec tsx scripts/probe-pv24-strip-attach.ts
// 前置：先跑 pnpm exec tsx scripts/make-pivot-fixtures.ts 生成 public/test-assets/pivot/ 夹具。
// 场景（终审 R3 实跑清单的同款形状，这次走产品代码 dropReplacedImportedTables + snapshotToXlsx）：
//   1「摘旧」：F3 单表单缓存，改档（rows [区域,产品]→[产品]）→ 摘旧 → 保存 → 解包对账新部件与静态区；
//   2「接新 + 共享缓存」：F4 双表，只改档表 1 → 保存 → 表 2 部件逐字节不变、缓存 2 原样、改档表新部件接入；
//   3「撤销失效透出」：改档后撤销静态区 → 保存 → 回执 droppedDefs（origin=imported）+ 文件保留原表。
// 数据全部为仓内自造通用夹具，无真实业务数据。
import JSZip from "jszip";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { detectPivotTables, extractPivotParts, snapshotToXlsx, xlsxToSnapshot } from "../src/convert";
import { parseA1Span, parsePivotsFromRaw, type ParsedPivot } from "../src/pivot/parse";
import { convertImportedPivot } from "../src/pivot/importedSpec";
import { dropReplacedImportedTables, pivotGridFromSnapshot, type PivotSessionDef } from "../src/pivot/pivotStore";
import { pivotAreaSignature, pivotHeaderSignature, renderPivotFromGrid } from "../src/pivot/render";
import { parseCellRef, type PivotSpec } from "../src/pivot/model";
import { checkPivotPackage } from "../src/pivot/packageCheck";

const b64decode = (b64: string): string => Buffer.from(b64, "base64").toString("utf8");
const ab = (buf: Buffer): ArrayBuffer => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
const partText = async (zip: JSZip, path: string): Promise<string> =>
  (await zip.file(path)?.async("string")) ?? "";

/** 改档动作（与 applyPivotRespec 的浏览器路径同构）：转 spec → 渲染 → 清旧区写新区 → 造 origin=imported 的 def */
function respecImported(snap: any, tableName: string, newRows: string[]): { def: PivotSessionDef; parsed: ParsedPivot } | null {
  const parsed = parsePivotsFromRaw(snap.__pivotRaw).find((x) => x.name === tableName);
  if (!parsed) return null;
  const converted = convertImportedPivot(parsed, { lang: "zh-CN" });
  if (!converted.ok) return null;
  const nextSpec: PivotSpec = { ...converted.spec, rows: [...newRows] };
  const grid = pivotGridFromSnapshot(snap, converted.spec.source)!;
  const { render } = renderPivotFromGrid(nextSpec, grid, { lang: "zh-CN" });
  const anchor = parseCellRef(parsed.host.cell);
  const span = parsed.locationRef ? parseA1Span(parsed.locationRef) : null;
  const sheet = (Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets)).find(
    (s: any) => s.id === parsed!.hostSheetId || s.name === parsed!.hostSheet,
  ) as any;
  if (span && sheet) {
    for (let r = span.row1 - 1; r <= span.row2 - 1; r++) {
      const row = sheet.cellData[String(r)];
      if (!row) continue;
      for (let c = span.col1 - 1; c <= span.col2 - 1; c++) delete row[String(c)];
    }
  }
  if (sheet) {
    for (const cell of render.cells) {
      if (cell.v === null || cell.v === undefined) continue;
      const row = (sheet.cellData[String(anchor.row - 1 + cell.r)] ??= {});
      row[String(anchor.col - 1 + cell.c)] = { v: cell.v };
    }
  }
  const def: PivotSessionDef = {
    spec: nextSpec,
    header: pivotHeaderSignature(render),
    headerRows: render.headerRows,
    rows: render.rows,
    cols: render.cols,
    ...(parsed.hostSheetId ? { hostSheetId: String(parsed.hostSheetId) } : {}),
    origin: "imported",
    partPath: String(parsed.partPath ?? ""),
    ...(parsed.styleInfo ? { styleTag: parsed.styleInfo } : {}),
    ...(parsed.dataCaption ? { dataCaption: parsed.dataCaption } : {}),
    area: pivotAreaSignature(render),
  };
  return { def, parsed };
}

async function main() {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const dir = join(repoRoot, "public", "test-assets", "pivot");
  if (!existsSync(dir)) {
    console.error("夹具目录不存在，先跑：pnpm exec tsx scripts/make-pivot-fixtures.ts");
    process.exit(1);
  }
  const loadSnap = async (file: string): Promise<any> =>
    xlsxToSnapshot(ab(await readFile(join(dir, file))));

  // ---- 场景 1「摘旧」：F3 改档保存链 ----
  console.log("== 场景 1：摘旧（F3 单表单缓存，rows [区域,产品]→[产品]） ==");
  {
    const t0 = performance.now();
    const snap = await loadSnap("F3.xlsx");
    const built = respecImported(snap, "PivotTable1", ["产品"]);
    if (!built) { console.error("FAIL: F3 改档构造失败"); process.exit(1); }
    const p = built.parsed;
    console.log(`  改档前：${p.name} rows=${JSON.stringify(p.rows)} locRef=${p.locationRef} partPath=${p.partPath}`);
    snap.__pivotDefs = [built.def];
    snap.__pivotUnitId = "probe-pv24";
    snap.__pivotEdited = true;
    const dropped = dropReplacedImportedTables(snap, snap.__pivotRaw, [built.def]);
    const rawInMemoryStillHasOld = Object.keys(snap.__pivotRaw.parts).some((k) => /pivottable/i.test(k));
    console.log(`  摘旧：replaced=${dropped.replaced.length} failed=${dropped.failed.length} 原raw仍含旧表=${rawInMemoryStillHasOld}（不可变成立）`);
    if (dropped.failed.length) { console.error("FAIL: 预检未过", dropped.failed); process.exit(1); }
    const out = await snapshotToXlsx({ ...snap, __pivotRaw: dropped.raw });
    const zip = await JSZip.loadAsync(out);
    const errors = await checkPivotPackage(zip);
    const pt = await partText(zip, "xl/pivotTables/pivotTable1.xml");
    const cd = await partText(zip, "xl/pivotCache/pivotCacheDefinition1.xml");
    const rowFields = (pt.match(/<rowFields[^>]*>[\s\S]*?<\/rowFields>/) ?? [""])[0];
    const colFields = (pt.match(/<colFields[^>]*>[\s\S]*?<\/colFields>/) ?? [""])[0];
    const locRef = (pt.match(/location ref="([^"]*)"/) ?? [])[1] ?? "";
    const det = await detectPivotTables(out);
    const back: any = await xlsxToSnapshot(out);
    const hostBack = Object.values(back.sheets).find((s: any) => s.name === "透视表") as any;
    const gv = (r: number, c: number) => hostBack?.cellData?.[String(r)]?.[String(c)]?.v;
    console.log(`  接新：rowFields=${rowFields}`);
    console.log(`        colFields=${colFields} locRef=${locRef}`);
    console.log(`        cache saveData=0+refreshOnLoad=1：${cd.includes('saveData="0"') && cd.includes('refreshOnLoad="1"')}，worksheetSource：${cd.includes('sheet="订单明细"')}`);
    console.log(`        静态区回读 A4=${gv(3, 0)} A6=${gv(5, 0)}（旧「东区」行已不在：${gv(4, 0) !== "东区"}）`);
    console.log(`        checkPivotPackage：${errors.length === 0 ? "零错误" : errors.join("; ")}，detect count=${det.count}，耗时 ${Math.round(performance.now() - t0)}ms`);
    const pass = rowFields === '<rowFields count="1"><field x="1"/></rowFields>'
      && locRef === "A3:K10" && errors.length === 0 && det.count === 1 && gv(5, 0) === "产品A";
    console.log(`  场景 1 结果：${pass ? "PASS" : "FAIL"}`);
    if (!pass) process.exit(1);
  }

  // ---- 场景 2「接新 + 共享缓存语义」：F4 只改档表 1 ----
  console.log("== 场景 2：F4 双表只改档表 1（表 2 部件逐字节不变、缓存 2 原样） ==");
  {
    const t0 = performance.now();
    const snap = await loadSnap("F4.xlsx");
    const rawF4: any = snap.__pivotRaw;
    const built = respecImported(snap, "PivotTable1", ["产品"]);
    if (!built) { console.error("FAIL: F4 改档构造失败"); process.exit(1); }
    snap.__pivotDefs = [built.def];
    snap.__pivotUnitId = "probe-pv24-f4";
    snap.__pivotEdited = true;
    const dropped = dropReplacedImportedTables(snap, rawF4, [built.def]);
    if (dropped.replaced.length !== 1) { console.error("FAIL: 表 1 预检未过", dropped.failed); process.exit(1); }
    const out = await snapshotToXlsx({ ...snap, __pivotRaw: dropped.raw });
    const zip = await JSZip.loadAsync(out);
    const errors = await checkPivotPackage(zip);
    const pt2 = await partText(zip, "xl/pivotTables/pivotTable2.xml");
    const cd2 = await partText(zip, "xl/pivotCache/pivotCacheDefinition2.xml");
    const ptPaths = Object.keys(zip.files).filter((pth) => /^xl\/pivotTables\/pivotTable\d+\.xml$/i.test(pth)).sort();
    const newPtPath = ptPaths.find((pth) => pth.toLowerCase() !== "xl/pivottables/pivottable2.xml") ?? "";
    const pt1New = newPtPath ? await partText(zip, newPtPath) : "";
    const det = await detectPivotTables(out);
    const pt2Identical = pt2 === b64decode(rawF4.parts["xl/pivotTables/pivotTable2.xml"]);
    console.log(`  表 2 部件逐字节不变：${pt2Identical}`);
    console.log(`  缓存 2 原样回注（refreshOnLoad=1 补丁）：${cd2.includes('refreshOnLoad="1"')}`);
    console.log(`  改档表新部件 ${newPtPath} name=${(pt1New.match(/name="([^"]*)"/) ?? [])[1]} rowFields=${(pt1New.match(/<rowFields[^>]*>[\s\S]*?<\/rowFields>/) ?? [""])[0]}`);
    console.log(`  checkPivotPackage：${errors.length === 0 ? "零错误" : errors.join("; ")}，detect count=${det.count}，耗时 ${Math.round(performance.now() - t0)}ms`);
    const pass = pt2Identical && cd2.includes('refreshOnLoad="1"') && errors.length === 0 && det.count === 2;
    console.log(`  场景 2 结果：${pass ? "PASS" : "FAIL"}`);
    if (!pass) process.exit(1);
  }

  // ---- 场景 3「撤销失效透出」：改档后撤销 → 保存回执 droppedDefs + 文件保留原表 ----
  console.log("== 场景 3：改档后撤销，保存透出失效原因（R17 不再静默） ==");
  {
    const t0 = performance.now();
    const snap = await loadSnap("F3.xlsx");
    const rawBefore = JSON.stringify(snap.__pivotRaw);
    const built = respecImported(snap, "PivotTable1", ["产品"]);
    if (!built) { console.error("FAIL: 改档构造失败"); process.exit(1); }
    // 撤销：宿主表静态区回到原表布局（模拟 Ctrl+Z——新布局的数据区被换回旧标签；
    // 此形状下表头区与原表相同，表头指纹抓不到，靠整区指纹 area-mismatch 才能识别）
    const sheet = Object.values(snap.sheets).find((s: any) => s.id === "sheet2") as any;
    sheet.cellData["5"]["0"].v = "华东";
    snap.__pivotDefs = [built.def];
    snap.__pivotUnitId = "probe-pv24-undo";
    snap.__pivotEdited = true;
    const dropped = dropReplacedImportedTables(snap, snap.__pivotRaw, [built.def]);
    console.log(`  摘旧预检：replaced=${dropped.replaced.length} failed=${JSON.stringify(dropped.failed.map((f) => `${f.name}:${f.reason}:${f.origin}`))}`);
    // App 同款收尾：预检失败的 def 从保存快照里摘掉（attach 不再重试，避免旧表旁边多挂一份新 spec）
    if (dropped.failed.length) {
      const failedNames = new Set(dropped.failed.map((f) => f.name));
      snap.__pivotDefs = (snap.__pivotDefs ?? []).filter((d: any) => !failedNames.has(d?.spec?.name ?? ""));
    }
    const out = await snapshotToXlsx(snap);
    const zip = await JSZip.loadAsync(out);
    const errors = await checkPivotPackage(zip);
    const pt = await partText(zip, "xl/pivotTables/pivotTable1.xml");
    const rawOut = await extractPivotParts(out);
    console.log(`  保存输出：原部件保留（rowFields 两字段=${pt.includes('<rowFields count="2">')}），整包自检=${errors.length === 0 ? "零错误" : errors.join("; ")}`);
    console.log(`  raw 未被改档污染：${JSON.stringify(snap.__pivotRaw) === rawBefore}`);
    console.log(`  输出文件回执 raw 表数：${rawOut?.tables?.length}（保留原表，后续会话仍可刷新/查看）`);
    console.log(`  耗时 ${Math.round(performance.now() - t0)}ms`);
    const pass = dropped.failed.length === 1
      && dropped.failed[0]?.reason === "area-mismatch"
      && dropped.failed[0]?.origin === "imported"
      && pt.includes('<rowFields count="2">')
      && errors.length === 0
      && JSON.stringify(snap.__pivotRaw) === rawBefore
      && (await detectPivotTables(out)).count === 1;
    console.log(`  场景 3 结果：${pass ? "PASS" : "FAIL"}（App 侧按 failed/droppedDefs 提示「改档已因源变化失效，文件保留原表」）`);
    if (!pass) process.exit(1);
  }

  console.log("\n探针全部通过（摘旧 / 接新 / 共享缓存 / 撤销失效透出）");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
