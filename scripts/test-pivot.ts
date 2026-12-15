// 透视 A（PA-1 ~ PA-3）：场景矩阵测试（规划 §4.5 T1-T13）
// 用法：pnpm exec tsx scripts/test-pivot.ts
// 前置：无（夹具在运行时用 make-pivot-fixtures 的构造器现生成，不读磁盘产物）。
// T13 的大文件模式断言在 src-tauri 的 cargo 单测里（sparse.rs tests），Node 层不重复。
// 场景开关 RUN：PA-1 交付 T1/T2/T5-T10/T12；PA-2 交付 T3/T4/T11（保存链路接线后，规划 §4.4 A-2）。
import JSZip from "jszip";
import { xlsxToSnapshot, snapshotToXlsx } from "../src/convert";
import { checkPivotPackage } from "../src/pivot/packageCheck";
import {
  consumePivotSaveReport,
  decidePivotPreservation,
  patchPivotRaw,
  type PivotRaw,
} from "../src/pivot/preserve";
import {
  buildFixture,
  buildOrderRows,
  cacheDefinitionXml,
  dataFieldName,
  pivotTableXml,
  singlePlans,
  FIELD_NAMES,
  DATA_SHEET,
  type PivotPlan,
} from "./make-pivot-fixtures";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
function ab(buf: any): ArrayBuffer {
  if (buf instanceof ArrayBuffer) return buf;
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}
const b64 = (u8: Uint8Array): string => Buffer.from(u8).toString("base64");

/* ---------- 夹具构造（运行时现生成，数据与 make-pivot-fixtures.ts 同源） ---------- */

async function makeF1(opts: { refreshOnLoad?: string } = {}): Promise<ArrayBuffer> {
  const rows = buildOrderRows();
  const { plan } = singlePlans(rows, { rowField: "region", cacheId: 1, name: "PivotTable1" });
  if (opts.refreshOnLoad !== undefined) {
    plan.cdXml = plan.cdXml.replace(/refreshOnLoad="[^"]*"/, `refreshOnLoad="${opts.refreshOnLoad}"`);
  }
  return buildFixture("F1", [plan], [{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]);
}

/** F4：两张透视表各用一张源表、两个缓存（多缓存缺陷的复现夹具，规划 §3.2 F4） */
async function makeF4(): Promise<ArrayBuffer> {
  const rows = buildOrderRows();
  const rows2 = rows.map((r) => ({ ...r, amount: r.amount + 1000 }));
  const mk = (hostName: string, cacheId: number, name: string, srcSheet: string, rows_: typeof rows): PivotPlan => {
    const render = { ref: "A3:B6" };
    const spec = {
      name, cacheId, ref: render.ref, fields: FIELD_NAMES, rowFields: [0], dataFields: [{ name: dataFieldName("sum", FIELD_NAMES[3]), fld: 3, subtotal: "sum" as const }],
    };
    return {
      hostSheetName: hostName,
      ptXml: pivotTableXml(spec),
      cdXml: cacheDefinitionXml(FIELD_NAMES, "A1:D121", srcSheet),
      staticCells: [],
      dim: "A1:B1",
    };
  };
  return buildFixture("F4", [
    mk("透视表1", 1, "PivotTable1", DATA_SHEET + "1", rows),
    mk("透视表2", 2, "PivotTable2", DATA_SHEET + "2", rows2),
  ], [
    { name: DATA_SHEET + "1", rows }, { name: DATA_SHEET + "2", rows: rows2 },
    { name: "透视表1", rows: [] }, { name: "透视表2", rows: [] },
  ]);
}

async function toSnapshot(buf: ArrayBuffer): Promise<any> {
  return xlsxToSnapshot(ab(buf));
}

/** 模拟保存：走 snapshotToXlsx（含 reattach）。edited 通过快照上的 __pivotEdited 传递（与 App 的 doSave 同一通道）。 */
async function saveSnap(snap: any, edited: boolean): Promise<JSZip> {
  const out = await snapshotToXlsx({ ...snap, __pivotEdited: edited });
  return JSZip.loadAsync(ab(out));
}

async function zipText(zip: JSZip, path: string): Promise<string | null> {
  const f = zip.file(path);
  return f ? await f.async("string") : null;
}

async function zipBytes(zip: JSZip, path: string): Promise<Uint8Array | null> {
  const f = zip.file(path);
  return f ? await f.async("uint8array") : null;
}

/** 从原文件取部件字节（T1 的逐字节对比用） */
async function origParts(buf: ArrayBuffer): Promise<PivotRaw> {
  const zip = await JSZip.loadAsync(ab(buf));
  const parts: Record<string, string> = {};
  for (const p of Object.keys(zip.files)) {
    if (!/^xl\/(pivotTables|pivotCache)\//i.test(p) || zip.files[p].dir) continue;
    parts[p] = b64(await zipBytes(zip, p)!);
  }
  return { parts, relations: [], contentTypes: [] };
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

function addSheet(snap: any, id: string, name: string, header: string[]) {
  const cellData: any = { 0: {} };
  header.forEach((h, i) => { cellData[0][String(i)] = { v: h }; });
  snap.sheets.push({ id, name, cellData, rowCount: 100, columnCount: 10 });
  snap.sheetOrder?.push(id);
}

/* ---------- 场景 ---------- */

/** T1 未编辑保存，单缓存：部件逐字节相同、refreshOnLoad 不动、接线一致 */
async function t1() {
  const buf = await makeF1({ refreshOnLoad: "0" }); // 原文件没开自动刷新：未编辑保存不能替用户打开
  const snap = await toSnapshot(buf);
  const out = await saveSnap(snap, false);
  const errs = await checkPivotPackage(out);
  assert(errs.length === 0, `T1 校验器通过${errs.length ? "：" + errs.join("；") : ""}`);
  const orig = await origParts(buf);
  for (const [p, b64Before] of Object.entries(orig.parts)) {
    const after = await zipBytes(out, p);
    assert(!!after && b64(after) === b64Before, `T1 部件逐字节相同 ${p}`);
  }
  const cd = await zipText(out, "xl/pivotCache/pivotCacheDefinition1.xml");
  assert(/refreshOnLoad="0"/.test(cd ?? ""), "T1 refreshOnLoad 未被改动（保留用户的 0）");
  // sheet rels 与 <pivotTableParts> 一致（校验器不变量 7 也查，这里显式断言一次）
  const sx = await zipText(out, "xl/worksheets/sheet2.xml");
  const rx = await zipText(out, "xl/worksheets/_rels/sheet2.xml.rels");
  const elRid = sx?.match(/<pivotTablePart r:id="([^"]+)"/)?.[1];
  const relRid = rx?.match(/Id="([^"]+)"[^>]*Type="[^"]*pivotTable"/)?.[1];
  assert(!!elRid && elRid === relRid, `T1 pivotTableParts 与 sheet rels 一致（${elRid}）`);
}

/** T2 未编辑保存，双缓存（F4）：两个缓存都接回，rId 全部重映射。修复前这条是红的 */
async function t2() {
  const buf = await makeF4();
  const snap = await toSnapshot(buf);
  assert(snap.__pivots?.count === 2, `T2 导入识别 2 张透视表（实际 ${snap.__pivots?.count}）`);
  const out = await saveSnap(snap, false);
  const errs = await checkPivotPackage(out);
  assert(errs.length === 0, `T2 校验器通过${errs.length ? "：" + errs.join("；") : ""}`);
  const wb = await zipText(out, "xl/workbook.xml");
  const entries = [...wb!.matchAll(/<pivotCache\b[^>]*>/g)].map((m) => m[0]);
  assert(entries.length === 2, `T2 <pivotCaches> 两个条目（实际 ${entries.length}）`);
  const rels = await zipText(out, "xl/_rels/workbook.xml.rels");
  for (const tag of entries) {
    const rid = tag.match(/r:id="([^"]+)"/)?.[1];
    assert(!!rid && new RegExp(`Id="${rid}"`).test(rels ?? ""), `T2 缓存条目 ${rid} 在 workbook rels 可解析`);
  }
  assert(!!out.file("xl/pivotCache/pivotCacheDefinition2.xml"), "T2 第二个缓存部件接回");
}

/** T3 改源数据后保存：部件保留、refreshOnLoad=1、决策不弹确认（PA-2） */
async function t3() {
  const buf = await makeF1({ refreshOnLoad: "0" });
  const snap = await toSnapshot(buf);
  setCell(snap, DATA_SHEET, 1, 3, 4321); // 改一格源数据
  const doc = { pivotRaw: snap.__pivotRaw, pivotCount: snap.__pivots.count, snapshot: snap };
  const decision = decidePivotPreservation(doc, snap, true);
  assert(decision.preserve && !decision.needsConfirm, "T3 编辑保存不需要确认、决策为保留");
  const out = await saveSnap(snap, true);
  const errs = await checkPivotPackage(out);
  assert(errs.length === 0, `T3 校验器通过${errs.length ? "：" + errs.join("；") : ""}`);
  const cd = await zipText(out, "xl/pivotCache/pivotCacheDefinition1.xml");
  assert(/refreshOnLoad="1"/.test(cd ?? ""), "T3 编辑后缓存定义带 refreshOnLoad=1");
}

/** T4 编辑保存后再保存（没有新编辑）：第二次写出的透视部件与第一次相同（粘性，PA-2） */
async function t4() {
  const buf = await makeF1();
  const snap = await toSnapshot(buf);
  setCell(snap, DATA_SHEET, 1, 3, 4321);
  const doc = { pivotRaw: snap.__pivotRaw, pivotCount: snap.__pivots.count, snapshot: snap };
  const decision = decidePivotPreservation(doc, snap, true);
  const raw2 = patchPivotRaw(doc.pivotRaw, decision.plan!);
  const first = await saveSnap(snap, true);        // 第一次：编辑保存（reattach 现算现补）
  const second = await saveSnap({ ...snap, __pivotRaw: raw2 }, false); // 第二次：粘性状态、未编辑
  for (const p of ["xl/pivotCache/pivotCacheDefinition1.xml", "xl/pivotTables/pivotTable1.xml"]) {
    const f = await zipBytes(first, p);
    const s = await zipBytes(second, p);
    assert(!!f && !!s && b64(f) === b64(s), `T4 粘性：两次写出的 ${p} 相同`);
  }
  const cd = await zipText(second, "xl/pivotCache/pivotCacheDefinition1.xml");
  assert(/refreshOnLoad="1"/.test(cd ?? ""), "T4 粘性状态里 refreshOnLoad=1 已带上");
}

/** T5 源表改名：缓存定义的 sheet 跟着改 */
async function t5() {
  const buf = await makeF1();
  const snap = await toSnapshot(buf);
  renameSheet(snap, DATA_SHEET, "数据改名");
  const doc = { pivotRaw: snap.__pivotRaw, pivotCount: snap.__pivots.count, snapshot: snap };
  const decision = decidePivotPreservation(doc, snap, true);
  assert(!decision.needsConfirm && decision.keptCount === 1, "T5 改名跟随：不剔除、不弹确认");
  const out = await saveSnap(snap, true);
  const errs = await checkPivotPackage(out);
  assert(errs.length === 0, `T5 校验器通过${errs.length ? "：" + errs.join("；") : ""}`);
  const cd = await zipText(out, "xl/pivotCache/pivotCacheDefinition1.xml");
  assert(/worksheetSource[^>]*sheet="数据改名"/.test(cd ?? ""), "T5 worksheetSource sheet 跟随改名");
}

/** T6 宿主表改名：sheet rels 指向新表，透视仍接通 */
async function t6() {
  const buf = await makeF1();
  const snap = await toSnapshot(buf);
  renameSheet(snap, "透视表", "报表改名");
  const out = await saveSnap(snap, true);
  const errs = await checkPivotPackage(out);
  assert(errs.length === 0, `T6 校验器通过${errs.length ? "：" + errs.join("；") : ""}`);
  const wb = await zipText(out, "xl/workbook.xml");
  assert(/name="报表改名"/.test(wb ?? ""), "T6 workbook 里有改名后的表");
  const rx = await zipText(out, "xl/worksheets/_rels/sheet2.xml.rels");
  assert(/pivotTable/.test(rx ?? ""), "T6 改名后的宿主表 rels 里有 pivotTable 关系");
}

/** T7 删除源表，手动保存：决策要确认并列原因；确认后文件里没有悬空引用 */
async function t7() {
  const buf = await makeF1();
  const snap = await toSnapshot(buf);
  removeSheet(snap, DATA_SHEET);
  const doc = { pivotRaw: snap.__pivotRaw, pivotCount: snap.__pivots.count, snapshot: snap };
  const decision = decidePivotPreservation(doc, snap, true);
  assert(decision.needsConfirm && decision.dropReasons.length === 1, `T7 决策需确认：${decision.dropReasons.join("；")}`);
  assert(decision.keptCount === 0, "T7 无可保留透视表");
  const out = await saveSnap(snap, true);
  const errs = await checkPivotPackage(out);
  assert(errs.length === 0, `T7 确认剔除后校验器通过（无悬空引用）${errs.length ? "：" + errs.join("；") : ""}`);
  assert(!out.file("xl/pivotTables/pivotTable1.xml"), "T7 透视表部件已剔除");
  assert(!/<pivotCaches/.test((await zipText(out, "xl/workbook.xml")) ?? ""), "T7 workbook 无 <pivotCaches> 残留");
  const report = consumePivotSaveReport();
  assert(!report?.selfCheckFailed, "T7 剔除走计划而非自检兜底");
}

/** T8 删除宿主表：透视及接线一并清除，缓存无人引用一并清除 */
async function t8() {
  const buf = await makeF4();
  const snap = await toSnapshot(buf);
  removeSheet(snap, "透视表1");
  const doc = { pivotRaw: snap.__pivotRaw, pivotCount: snap.__pivots.count, snapshot: snap };
  const decision = decidePivotPreservation(doc, snap, true);
  assert(decision.needsConfirm && decision.keptCount === 1, `T8 删宿主表：剩 1 张（剔除原因：${decision.dropReasons.join("；")}）`);
  const out = await saveSnap(snap, true);
  const errs = await checkPivotPackage(out);
  assert(errs.length === 0, `T8 校验器通过${errs.length ? "：" + errs.join("；") : ""}`);
  assert(!out.file("xl/pivotTables/pivotTable1.xml"), "T8 被删宿主表的透视表剔除");
  assert(!!out.file("xl/pivotTables/pivotTable2.xml"), "T8 另一张透视表保留");
  const wb = await zipText(out, "xl/workbook.xml");
  const entries = [...(wb ?? "").matchAll(/<pivotCache\b[^>]*>/g)];
  assert(entries.length === 1, `T8 无人引用的缓存级联清除（剩 ${entries.length} 个条目）`);
}

/** T9 改了源表表头，全簿没有其它匹配：同 T7 */
async function t9() {
  const buf = await makeF1();
  const snap = await toSnapshot(buf);
  setCell(snap, DATA_SHEET, 0, 0, "区域X"); // 改表头第一格
  const doc = { pivotRaw: snap.__pivotRaw, pivotCount: snap.__pivots.count, snapshot: snap };
  const decision = decidePivotPreservation(doc, snap, true);
  assert(decision.needsConfirm && decision.keptCount === 0, `T9 指纹不符且无唯一定位 → 确认剔除：${decision.dropReasons.join("；")}`);
  const out = await saveSnap(snap, true);
  const errs = await checkPivotPackage(out);
  assert(errs.length === 0, `T9 剔除后校验器通过${errs.length ? "：" + errs.join("；") : ""}`);
}

/** T10 删除源表，但簿内另有一张同结构表：sheet、ref 改写到那张表 */
async function t10() {
  const buf = await makeF1();
  const snap = await toSnapshot(buf);
  removeSheet(snap, DATA_SHEET);
  addSheet(snap, "sheet3", "备份数据", FIELD_NAMES);
  const doc = { pivotRaw: snap.__pivotRaw, pivotCount: snap.__pivots.count, snapshot: snap };
  const decision = decidePivotPreservation(doc, snap, true);
  assert(!decision.needsConfirm && decision.keptCount === 1, `T10 唯一匹配重定位：${decision.dropReasons.join("；") || "不剔除"}`);
  const out = await saveSnap(snap, true);
  const errs = await checkPivotPackage(out);
  assert(errs.length === 0, `T10 校验器通过${errs.length ? "：" + errs.join("；") : ""}`);
  const cd = await zipText(out, "xl/pivotCache/pivotCacheDefinition1.xml");
  assert(/worksheetSource[^>]*sheet="备份数据"/.test(cd ?? ""), "T10 worksheetSource sheet 改写到新表");
  assert(/worksheetSource[^>]*ref="A1:D121"/.test(cd ?? ""), "T10 ref 平移到新锚点（跨度不变）");
}

/** T11 坏部件让自检不过：输出不含任何透视部件和悬空 rId，保存报告写明原因（PA-2 §4.2.6）
 *  注：接线层的坏数据（悬空 rId、错 cacheId）在保真计划层就被剔除/重建 healed，到不了输出；
 *  能穿透到自检兜底的是部件内容本身的矛盾——这里用 saveData=1 但没有 records 部件。 */
async function t11() {
  const buf = await makeF1();
  const snap = await toSnapshot(buf);
  const raw: PivotRaw = snap.__pivotRaw;
  const cdPath = Object.keys(raw.parts).find((p) => /pivotCacheDefinition/i.test(p))!;
  const cdXml = Buffer.from(raw.parts[cdPath], "base64").toString("utf8");
  const broken: PivotRaw = {
    ...raw,
    parts: { ...raw.parts, [cdPath]: Buffer.from(cdXml.replace(/saveData="0"/, `saveData="1"`), "utf8").toString("base64") },
  };
  const out = await saveSnap({ ...snap, __pivotRaw: broken }, true);
  const report = consumePivotSaveReport();
  const errs = await checkPivotPackage(out);
  assert(errs.length === 0, `T11 自检兜底后校验器通过（无悬空 rId）${errs.length ? "：" + errs.join("；") : ""}`);
  assert(!out.file("xl/pivotTables/pivotTable1.xml"), "T11 输出不含透视部件");
  assert(!out.file(cdPath), "T11 输出不含坏缓存部件");
  assert(!!report?.selfCheckFailed?.length, `T11 保存报告写明原因：${report?.selfCheckFailed?.slice(0, 2).join("；") ?? "（无报告）"}`);
}

/** T12 自动保存含透视的文件：决策函数——无剔除时放行，有剔除时跳过 */
async function t12() {
  const buf = await makeF1();
  const snap = await toSnapshot(buf);
  const doc = { pivotRaw: snap.__pivotRaw, pivotCount: snap.__pivots.count, snapshot: snap };
  const clean = decidePivotPreservation(doc, snap, true);
  assert(clean.preserve && !clean.needsConfirm, "T12 无剔除：自动保存放行");
  removeSheet(snap, DATA_SHEET);
  const dirty = decidePivotPreservation(doc, snap, true);
  assert(dirty.needsConfirm, "T12 有剔除：自动保存本轮跳过（needsConfirm）");
  // 未编辑保存不弹框、不补丁
  const untouched = decidePivotPreservation(doc, snap, false);
  assert(untouched.preserve && untouched.plan?.patchRefreshOnLoad === false, "T12 未编辑：保留但不打 refreshOnLoad 补丁");
}

/* ---------- P5-P10：T5-T10 的纯函数层（planPivotPreservation / decidePivotPreservation），PA-1 交付 ---------- */

async function decisionFor(mutate: (snap: any) => void, edited = true) {
  const buf = await makeF1();
  const snap = await toSnapshot(buf);
  mutate(snap);
  const doc = { pivotRaw: snap.__pivotRaw, pivotCount: snap.__pivots.count, snapshot: snap };
  return { decision: decidePivotPreservation(doc, snap, edited), snap, doc };
}

async function p5() {
  const { decision } = await decisionFor((s) => renameSheet(s, DATA_SHEET, "数据改名"));
  assert(!decision.needsConfirm && decision.keptCount === 1, "P5 改名跟随：不剔除");
  assert(decision.plan?.keepCaches[0]?.sourceSheet === "数据改名", "P5 计划里源表名跟随改名");
}

async function p6() {
  const { decision } = await decisionFor((s) => renameSheet(s, "透视表", "报表改名"));
  assert(decision.plan?.keepTables[0]?.hostSheetName === "报表改名", "P6 计划里宿主表跟随改名");
}

async function p7() {
  const { decision } = await decisionFor((s) => removeSheet(s, DATA_SHEET));
  assert(decision.needsConfirm && decision.keptCount === 0, "P7 删源表：需确认、全剔除");
  assert(/源表已删除/.test(decision.dropReasons[0] ?? ""), `P7 原因可读：${decision.dropReasons[0] ?? ""}`);
}

async function p8() {
  const buf = await makeF4();
  const snap = await toSnapshot(buf);
  removeSheet(snap, "透视表1");
  const doc = { pivotRaw: snap.__pivotRaw, pivotCount: snap.__pivots.count, snapshot: snap };
  const decision = decidePivotPreservation(doc, snap, true);
  assert(decision.needsConfirm && decision.keptCount === 1, "P8 删宿主表：另一张保留");
  assert(/宿主表已删除/.test(decision.dropReasons[0] ?? ""), `P8 原因可读：${decision.dropReasons[0] ?? ""}`);
  assert(decision.plan?.keepCaches.length === 1, "P8 无人引用的缓存级联出计划");
}

async function p9() {
  const { decision } = await decisionFor((s) => setCell(s, DATA_SHEET, 0, 0, "区域X"));
  assert(decision.needsConfirm && decision.keptCount === 0, "P9 指纹不符且无唯一定位：需确认剔除");
  assert(/指纹/.test(decision.dropReasons[0] ?? ""), `P9 原因可读：${decision.dropReasons[0] ?? ""}`);
}

async function p10() {
  const { decision } = await decisionFor((s) => { removeSheet(s, DATA_SHEET); addSheet(s, "sheet3", "备份数据", FIELD_NAMES); });
  assert(!decision.needsConfirm && decision.keptCount === 1, "P10 唯一匹配重定位：不剔除");
  assert(decision.plan?.keepCaches[0]?.sourceSheet === "备份数据", "P10 计划里源表改写到同结构表");
  assert(decision.plan?.keepCaches[0]?.sourceRef === "A1:D121", "P10 ref 平移到新锚点");
}

const RUN: Record<string, () => Promise<void>> = {
  T1: t1, T2: t2, T3: t3, T4: t4, T5: t5, T6: t6, T7: t7, T8: t8, T9: t9, T10: t10, T11: t11, T12: t12,
  P5: p5, P6: p6, P7: p7, P8: p8, P9: p9, P10: p10,
};
// 全量默认（PA-2 起）：T1-T12 走完整保存链路；P5-P10 是同一批场景在纯函数层的断言
const ENABLED = process.env.PIVOT_T
  ? process.env.PIVOT_T.split(",")
  : ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8", "T9", "T10", "T11", "T12", "P5", "P6", "P7", "P8", "P9", "P10"];

async function main() {
  for (const k of ENABLED) {
    const fn = RUN[k];
    if (!fn) { fail++; console.error("FAIL: 未知场景", k); continue; }
    try {
      await fn();
    } catch (e: any) {
      fail++;
      console.error(`FAIL: ${k} 异常：${e?.stack ?? e?.message ?? e}`);
    }
  }
  console.log(`\n${ok} 通过 / ${fail} 失败（场景：${ENABLED.join(", ")}）`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
