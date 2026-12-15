// 透视 V（PV-1）：整包校验器测试 + SheetPi 识别确认
// 用法：pnpm exec tsx scripts/test-pivot-package.ts
// 前置：先跑 pnpm exec tsx scripts/make-pivot-fixtures.ts 生成 public/test-assets/pivot/ 下的夹具。
// 覆盖 docs/plan-20261215-pivot.md §6 PV-1 的 done 判据：
//   - 校验器对手写夹具、现状链路另存的 F1/F3 通过
//   - 对黄金参照（excelize 实跑）与 POI 样本不误报
//   - 现状链路另存的 F4 双缓存都接回（透视 A PA-1 修复多缓存缺陷；V 阶段此条断言缺陷复现，已翻转）
//   - 双缓存断线的负例改由手构包保持覆盖
//   - xlsxToSnapshot 识别每个夹具的透视数
//   - 人为坏接线的负例逐条被校验器抓住
import JSZip from "jszip";
import { existsSync, readFileSync } from "fs";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { xlsxToSnapshot } from "../src/convert";
import { checkPivotPackage } from "../src/pivot/packageCheck";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
function ab(buf: any): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(repoRoot, "public", "test-assets", "pivot");

async function loadZip(p: string): Promise<JSZip> {
  return JSZip.loadAsync(readFileSync(p));
}

async function main() {
  if (!existsSync(dir)) {
    console.error("夹具目录不存在，先跑：pnpm exec tsx scripts/make-pivot-fixtures.ts");
    process.exit(1);
  }

  // ---- 1. 手写夹具：校验器全过 + 透视数被 SheetPi 识别 + 最小集声明 ----
  const expectCount: Record<string, number> = { "F1.xlsx": 1, "F2.xlsx": 1, "F3.xlsx": 1, "F4.xlsx": 2, "F1s.xlsx": 1, "F2s.xlsx": 1, "F3s.xlsx": 1 };
  for (const [name, count] of Object.entries(expectCount)) {
    const p = join(dir, name);
    if (!existsSync(p)) { assert(false, `${name} 存在`); continue; }
    const zip = await loadZip(p);
    const errs = await checkPivotPackage(zip);
    assert(errs.length === 0, `校验器通过 ${name}${errs.length ? "：" + errs.join("；") : ""}`);

    const snap: any = await xlsxToSnapshot(ab(readFileSync(p)));
    assert(snap?.__pivots?.count === count, `SheetPi 识别 ${name} 透视数=${count}（实际 ${snap?.__pivots?.count}）`);
    const expectedSheets = name === "F4.xlsx" ? ["透视表1", "透视表2"] : ["透视表"];
    const sheets: string[] = snap?.__pivots?.sheets ?? [];
    assert(expectedSheets.every((s) => sheets.includes(s)), `SheetPi 识别 ${name} 宿主表 ${expectedSheets.join("/")}（实际 ${sheets.join(",")}）`);

    // 最小集声明：saveData=0 + refreshOnLoad=1，且没有 records 部件
    const cd = await zip.file("xl/pivotCache/pivotCacheDefinition1.xml")!.async("string");
    assert(/saveData="0"/.test(cd) && /refreshOnLoad="1"/.test(cd), `${name} 缓存声明 saveData=0 + refreshOnLoad=1`);
    assert(!zip.file("xl/pivotCache/pivotCacheRecords1.xml"), `${name} 不含 records 部件`);
  }

  // ---- 2. 黄金参照（excelize 实跑）与 POI 样本：校验器不误报 ----
  const refDir = join(repoRoot, "tests", "fixtures", "pivot", "reference");
  for (const f of existsSync(refDir) ? (await JSZip.loadAsync(readFileSync(join(refDir, "reference-excelize-F1-compact-row.xlsx"))), ["reference-excelize-F1-compact-row.xlsx", "reference-excelize-F2-page-field.xlsx", "reference-excelize-F3-tabular-2x2.xlsx", "ExcelPivotTableSample-apache-poi.xlsx"]) : []) {
    const p = join(refDir, f);
    if (!existsSync(p)) continue;
    const errs = await checkPivotPackage(await loadZip(p));
    assert(errs.length === 0, `校验器不误报 ${f}${errs.length ? "：" + errs.join("；") : ""}`);
  }

  // ---- 3. 现状链路另存产物（C0 基线）----
  const cur = (n: string) => join(dir, "current", n);
  if (existsSync(cur("F1-current.xlsx"))) {
    const errs = await checkPivotPackage(await loadZip(cur("F1-current.xlsx")));
    assert(errs.length === 0, `校验器通过 现状链路 F1${errs.length ? "：" + errs.join("；") : ""}`);
  }
  if (existsSync(cur("F3-current.xlsx"))) {
    const errs = await checkPivotPackage(await loadZip(cur("F3-current.xlsx")));
    assert(errs.length === 0, `校验器通过 现状链路 F3${errs.length ? "：" + errs.join("；") : ""}`);
  }
  if (existsSync(cur("F4-current.xlsx"))) {
    // 透视 A PA-1 修复多缓存缺陷（规划 §1 第 3 条）：双缓存文件的两张透视表都接回，rId 全部重映射。
    // V 阶段这条断言的是缺陷复现（第二缓存 rId 解析不到）；修复落地后翻转为「校验器通过、两张表都在」。
    const zip = await loadZip(cur("F4-current.xlsx"));
    const errs = await checkPivotPackage(zip);
    assert(errs.length === 0, `多缓存修复后：现状链路 F4 校验器通过${errs.length ? "：" + errs.join("；") : ""}`);
    const wb = await zip.file("xl/workbook.xml")!.async("string");
    const entries = [...wb.matchAll(/<pivotCache\b[^>]*>/g)];
    assert(entries.length === 2, `多缓存修复后：<pivotCaches> 两个条目都在（实际 ${entries.length}）`);
    const rels = await zip.file("xl/_rels/workbook.xml.rels")!.async("string");
    for (const tag of entries) {
      const rid = tag[0].match(/r:id="([^"]+)"/)?.[1];
      assert(!!rid && rels.includes(`Id="${rid}"`), `多缓存修复后：缓存条目 ${rid} 在 workbook rels 可解析`);
    }
  }

  // ---- 4. F5（WPS 手工底本，PV-2 产出后生效）----
  for (const f of ["F5-base.xlsx", "F5.xlsx"]) {
    const p = join(dir, f);
    if (!existsSync(p)) { console.log(`skip: ${f} 还没生成（WPS 手工建表步骤产出）`); continue; }
    const errs = await checkPivotPackage(await loadZip(p));
    assert(errs.length === 0, `校验器通过 ${f}${errs.length ? "：" + errs.join("；") : ""}`);
    if (f === "F5.xlsx") {
      const zip = await loadZip(p);
      const cd = await zip.file("xl/pivotCache/pivotCacheDefinition1.xml")?.async("string") ?? "";
      assert(/refreshOnLoad="1"/.test(cd), `F5 已打 refreshOnLoad=1 补丁`);
    }
  }

  // ---- 5. 负例：人为坏接线逐条被抓住 ----
  const mkZip = async (fn: (z: JSZip) => Promise<void>): Promise<JSZip> => {
    const z = new JSZip();
    z.file("xl/workbook.xml", `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="透视" sheetId="1" r:id="rId1"/></sheets><pivotCaches><pivotCache cacheId="5" r:id="rId4"/></pivotCaches></workbook>`);
    z.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition" Target="pivotCache/pivotCacheDefinition1.xml"/></Relationships>`);
    z.file("xl/worksheets/sheet1.xml", `<worksheet><pivotTableParts count="1"><pivotTablePart r:id="rId1"/></pivotTableParts></worksheet>`);
    z.file("xl/worksheets/_rels/sheet1.xml.rels", `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable1.xml"/></Relationships>`);
    z.file("xl/pivotTables/pivotTable1.xml", `<pivotTableDefinition name="P1" cacheId="5"/>`);
    z.file("xl/pivotTables/_rels/pivotTable1.xml.rels", `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition" Target="../pivotCache/pivotCacheDefinition1.xml"/></Relationships>`);
    z.file("xl/pivotCache/pivotCacheDefinition1.xml", `<?xml version="1.0"?><pivotCacheDefinition saveData="0" refreshOnLoad="1"><cacheSource type="worksheet"><worksheetSource ref="A1:D5" sheet="透视"/></cacheSource></pivotCacheDefinition>`);
    z.file("[Content_Types].xml", `<?xml version="1.0"?><Types><Override PartName="/xl/pivotTables/pivotTable1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml"/><Override PartName="/xl/pivotCache/pivotCacheDefinition1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml"/></Types>`);
    await fn(z);
    return z;
  };

  {
    const z = await mkZip(async () => {});
    const errs = await checkPivotPackage(z);
    assert(errs.length === 0, `负例基线（接线完整的最小包）应通过：${errs.join("；")}`);
  }
  {
    const z = await mkZip(async (zz) => { // 少 Content_Types Override
      zz.file("[Content_Types].xml", `<?xml version="1.0"?><Types><Override PartName="/xl/pivotCache/pivotCacheDefinition1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml"/></Types>`);
    });
    const errs = await checkPivotPackage(z);
    assert(errs.some((e) => /Override/.test(e)), `负例：缺 Override 被抓（${errs.filter((e) => /Override/.test(e))[0] ?? "没抓到"}）`);
  }
  {
    const z = await mkZip(async (zz) => { // workbook rels 里删掉 cache 关系（rId 悬空）
      zz.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
    });
    const errs = await checkPivotPackage(z);
    assert(errs.some((e) => /r:id="rId4"/.test(e) && /解析不到/.test(e)), `负例：缓存 rId 悬空被抓`);
  }
  {
    // 多缓存缺陷类（原由 F4-current 复现，PA-1 修复后改用手构负例保持覆盖）：
    // 两个缓存条目，第二个的 r:id 在 workbook rels 里解析不到、cacheId 在 <pivotCaches> 无对应项
    const z = await mkZip(async (zz) => {
      zz.file("xl/workbook.xml", `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="透视" sheetId="1" r:id="rId1"/></sheets><pivotCaches><pivotCache cacheId="5" r:id="rId4"/><pivotCache cacheId="2" r:id="rId9"/></pivotCaches></workbook>`);
      zz.file("xl/pivotTables/pivotTable2.xml", `<pivotTableDefinition name="P2" cacheId="2"/>`);
      zz.file("xl/pivotTables/_rels/pivotTable2.xml.rels", `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition" Target="../pivotCache/pivotCacheDefinition1.xml"/></Relationships>`);
      zz.file("xl/worksheets/sheet1.xml", `<worksheet><pivotTableParts count="2"><pivotTablePart r:id="rId1"/><pivotTablePart r:id="rId2"/></pivotTableParts></worksheet>`);
      zz.file("xl/worksheets/_rels/sheet1.xml.rels", `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable2.xml"/></Relationships>`);
      zz.file("[Content_Types].xml", `<?xml version="1.0"?><Types><Override PartName="/xl/pivotTables/pivotTable1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml"/><Override PartName="/xl/pivotTables/pivotTable2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml"/><Override PartName="/xl/pivotCache/pivotCacheDefinition1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml"/></Types>`);
    });
    const errs = await checkPivotPackage(z);
    assert(errs.some((e) => /cacheId="2"/.test(e) && /解析不到|没有对应项/.test(e)), `负例：双缓存第二个条目断线被抓（${errs.filter((e) => /cacheId="2"/.test(e))[0] ?? "没抓到"}）`);
    assert(!errs.some((e) => /cacheId="5"/.test(e) && /解析不到/.test(e)), "负例：第一个缓存不受牵连");
  }
  {
    const z = await mkZip(async (zz) => { // cacheId 对不上
      zz.file("xl/pivotTables/pivotTable1.xml", `<pivotTableDefinition name="P1" cacheId="9"/>`);
    });
    const errs = await checkPivotPackage(z);
    assert(errs.some((e) => /cacheId="9"/.test(e)), `负例：pivotTable cacheId 对不上被抓`);
  }
  {
    const z = await mkZip(async (zz) => { // worksheetSource 指向不存在的表 + 非法 ref
      zz.file("xl/pivotCache/pivotCacheDefinition1.xml", `<?xml version="1.0"?><pivotCacheDefinition saveData="0"><cacheSource type="worksheet"><worksheetSource ref="Z" sheet="不存在的表"/></cacheSource></pivotCacheDefinition>`);
    });
    const errs = await checkPivotPackage(z);
    assert(errs.some((e) => /不是簿内表名/.test(e)), `负例：worksheetSource 表名非法被抓`);
    assert(errs.some((e) => /不是合法 A1 区域/.test(e)), `负例：worksheetSource ref 非法被抓`);
  }
  {
    const z = await mkZip(async (zz) => { // saveData=1 却没有 records
      zz.file("xl/pivotCache/pivotCacheDefinition1.xml", `<?xml version="1.0"?><pivotCacheDefinition saveData="1"><cacheSource type="worksheet"><worksheetSource ref="A1:D5" sheet="透视"/></cacheSource></pivotCacheDefinition>`);
    });
    const errs = await checkPivotPackage(z);
    assert(errs.some((e) => /saveData=1/.test(e) && /records/i.test(e)), `负例：saveData=1 无 records 被抓——实际：${errs.join("；") || "零报错"}`);
  }
  {
    const z = await mkZip(async (zz) => { // 同一 rels 里 rId 重复
      zz.file("xl/worksheets/_rels/sheet1.xml.rels", `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable1.xml"/><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="#a"/></Relationships>`);
    });
    const errs = await checkPivotPackage(z);
    assert(errs.some((e) => /rId 重复/.test(e)), `负例：rels rId 重复被抓`);
  }
  {
    const z = await mkZip(async (zz) => { // <pivotTableParts> 指向不存在的 rel id
      zz.file("xl/worksheets/sheet1.xml", `<worksheet><pivotTableParts count="1"><pivotTablePart r:id="rId99"/></pivotTableParts></worksheet>`);
    });
    const errs = await checkPivotPackage(z);
    assert(errs.some((e) => /pivotTableParts/.test(e) && /rId99/.test(e)), `负例：pivotTableParts 悬空 r:id 被抓`);
  }
  {
    const z = await mkZip(async (zz) => { // rels 有 pivotTable 关系但 <pivotTableParts> 没写它（两个方向）
      zz.file("xl/worksheets/_rels/sheet1.xml.rels", `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable2.xml"/></Relationships>`);
      zz.file("xl/pivotTables/pivotTable2.xml", `<pivotTableDefinition name="P2" cacheId="5"/>`);
      zz.file("[Content_Types].xml", `<?xml version="1.0"?><Types><Override PartName="/xl/pivotTables/pivotTable1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml"/><Override PartName="/xl/pivotTables/pivotTable2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml"/><Override PartName="/xl/pivotCache/pivotCacheDefinition1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml"/></Types>`);
    });
    const errs = await checkPivotPackage(z);
    assert(errs.some((e) => /没出现在 <pivotTableParts>/.test(e)), `负例：rels 的 pivotTable 关系缺元素条目被抓`);
  }

  console.log(`\n${ok} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
