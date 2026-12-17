// 透视 V（PV-1）：手写最小集夹具生成器
// 用法：pnpm exec tsx scripts/make-pivot-fixtures.ts [--out <dir>]
//   （辅助模式）--emit-data <path.json>：只吐种子数据 JSON（黄金参照的 Go 程序吃这个）
// 产物（生成物，不入库）默认写到 public/test-assets/pivot/：
//   F1.xlsx / F2.xlsx / F3.xlsx / F4.xlsx / F1s.xlsx / F2s.xlsx / F3s.xlsx
//   current/   —— 现状链路另存产物（F1/F3/F4 过 xlsxToSnapshot → snapshotToXlsx）
//   reference/ —— excelize 黄金参照（从 tests/fixtures/pivot/reference/ 拷贝）
//
// 夹具设计见 docs/plan-20261215-pivot.md §3.2：
//   F1  行=区域，值=求和(销售额)，紧凑布局
//   F2  行=产品，页=季度，值=求和(销售额)，紧凑布局
//   F3  行=区域+产品，列=季度，值=求和+计数，紧凑布局（布局属性照 Excel 样本：
//       根 indent=0 outline=1 outlineData=1，行字段不带 compact/outline），带行列总计
//   F4  两张透视表各用一张源表，两个缓存（复现 §1 第 3 条多缓存缺陷）
//   F1s/F2s/F3s  哨兵版：结果区静态值全写 999999（判读是否自动刷新）
// 全部夹具：SaveData=0 + refreshOnLoad=1，不写 pivotCacheRecords。
// XML 部件按 V-0 的 excelize 实跑黄金参照逐元素镜像（布尔用 0/1 风格），六处接线都写。
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "fs";
import { basename, dirname, join, resolve } from "path";
import { fileURLToPath } from "url";
import { xlsxToSnapshot, snapshotToXlsx } from "../src/convert";
import { parseCellRef, rangeRefFromSize, type PivotGrid, type PivotSpec } from "../src/pivot/model";
import { renderPivotFromGrid } from "../src/pivot/render";

// ---------- 固定种子数据（订单明细 A1:D121） ----------
const SEED = 20261215;
const REGIONS = ["华东", "华北", "华南"];
const PRODUCTS = ["产品A", "产品B", "产品C", "产品D"];
const QUARTERS = ["Q1", "Q2", "Q3", "Q4"];
const FIELD_NAMES = ["区域", "产品", "季度", "销售额"];
const DATA_SHEET = "订单明细";
export { FIELD_NAMES, DATA_SHEET };

function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface OrderRow { region: string; product: string; quarter: string; amount: number; }

export function buildOrderRows(): OrderRow[] {
  const rnd = mulberry32(SEED);
  const rows: OrderRow[] = [];
  for (let i = 0; i < 120; i++) {
    rows.push({
      region: REGIONS[Math.floor(rnd() * REGIONS.length)],
      product: PRODUCTS[Math.floor(rnd() * PRODUCTS.length)],
      quarter: QUARTERS[Math.floor(rnd() * QUARTERS.length)],
      amount: 100 + Math.floor(rnd() * 9900),
    });
  }
  return rows;
}

// zh 拼音序（Excel 默认排序近似）
const zhSort = (xs: string[]) => [...xs].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
const SENTINEL = 999999;

// ---------- 部件 XML（镜像 excelize 黄金参照） ----------
const NS_MAIN = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`;
const RT_PIVOT_TABLE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable";
const RT_PIVOT_CACHE_DEF = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition";
const CT_PIVOT_TABLE = "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml";
const CT_PIVOT_CACHE_DEF = "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function cacheDefinitionXml(fields: string[], ref: string, sheet: string): string {
  const cacheFields = fields
    .map((n) => `<cacheField name="${esc(n)}" numFmtId="0"><sharedItems containsBlank="1" count="0"><m/></sharedItems></cacheField>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<pivotCacheDefinition ${NS_MAIN} saveData="0" refreshOnLoad="1" backgroundQuery="0" createdVersion="3" refreshedVersion="8" minRefreshableVersion="3"><cacheSource type="worksheet"><worksheetSource ref="${ref}" sheet="${esc(sheet)}"/></cacheSource><cacheFields count="${fields.length}">${cacheFields}</cacheFields></pivotCacheDefinition>`;
}

export type PivotSubtotal = "sum" | "count" | "average" | "max" | "min";
const DATA_FIELD_LABELS: Record<PivotSubtotal, string> = {
  sum: "求和项", count: "计数项", average: "平均值项", max: "最大值项", min: "最小值项",
};
/** Excel 值字段默认显示名：sum→求和项:字段名、count→计数项:字段名、average→平均值项:字段名、max→最大值项:字段名、min→最小值项:字段名 */
export function dataFieldName(subtotal: PivotSubtotal, field: string): string {
  return `${DATA_FIELD_LABELS[subtotal]}:${field}`;
}

export interface PivotXmlSpec {
  name: string;
  cacheId: number;
  ref: string;                                   // location ref
  fields: string[];                              // 源字段名（源表列序）
  rowFields?: number[];
  colFields?: number[];
  pageFields?: number[];
  dataFields?: { name: string; fld: number; subtotal: PivotSubtotal }[];
  excelReal?: boolean;                           // F3：布局属性照 Excel 样本（2026-12-15 拍板紧凑布局）
  sharedItemCount?: number[];                    // excelReal 时各字段的共享项数（items 全列表用）
  location?: { firstHeaderRow: number; firstDataRow: number; firstDataCol: number };
}

export function pivotTableXml(spec: PivotXmlSpec): string {
  const real = !!spec.excelReal;
  const axisOf = (i: number): string | undefined =>
    spec.pageFields?.includes(i) ? "axisPage" : spec.colFields?.includes(i) ? "axisCol" : spec.rowFields?.includes(i) ? "axisRow" : undefined;

  const itemsXml = (i: number): string => {
    const n = spec.sharedItemCount?.[i] ?? 0;
    if (!real || !n) return `<items count="1"><item x="0"/></items>`;
    let s = "";
    for (let k = 0; k < n; k++) s += `<item x="${k}"/>`;
    return `<items count="${n + 1}">${s}<item t="default"/></items>`;
  };

  const pivotFields = spec.fields.map((name, i) => {
    const axis = axisOf(i);
    if (axis === "axisRow" || axis === "axisCol") {
      // Excel 样本（紧凑布局）的行/列字段不带 compact/outline，items 是全列表 + t="default" 收尾；
      // excelize 蓝图（F1/F2/F4 保持原样）则写 compact="0" outline="0" + 单项占位
      return real
        ? `<pivotField axis="${axis}" showAll="0">${itemsXml(i)}</pivotField>`
        : `<pivotField axis="${axis}" compact="0" outline="0" showAll="0" defaultSubtotal="0"><items count="1"><item x="0"/></items></pivotField>`;
    }
    if (axis === "axisPage") {
      return `<pivotField axis="axisPage" showAll="0"><items count="1"><item t="default"/></items></pivotField>`;
    }
    if (spec.dataFields?.some((d) => d.fld === i)) {
      return `<pivotField dataField="1" showAll="0"/>`;
    }
    return `<pivotField showAll="0"/>`;
  }).join("");

  let root = `<pivotTableDefinition ${NS_MAIN} name="${esc(spec.name)}" cacheId="${spec.cacheId}" dataCaption="值" showError="0" updatedVersion="8" minRefreshableVersion="3" showDrill="1" useAutoFormatting="1" pageOverThenDown="0" rowGrandTotals="1" colGrandTotals="1" mergeItem="0" createdVersion="3"`;
  // Excel 样本的根布局属性：indent="0" outline="1" outlineData="1"，不写 compact/compactData（规范默认都是开）
  root += real ? ` indent="0" outline="1" outlineData="1">` : ` compactData="1">`;

  const loc = spec.location ?? { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1 };
  const parts: string[] = [];
  parts.push(`<location ref="${spec.ref}" firstHeaderRow="${loc.firstHeaderRow}" firstDataRow="${loc.firstDataRow}" firstDataCol="${loc.firstDataCol}"/>`);
  parts.push(`<pivotFields count="${spec.fields.length}">${pivotFields}</pivotFields>`);
  if (spec.rowFields?.length) {
    parts.push(`<rowFields count="${spec.rowFields.length}">${spec.rowFields.map((x) => `<field x="${x}"/>`).join("")}</rowFields>`);
    parts.push(`<rowItems count="1"><i><x/></i></rowItems>`);
  }
  if (spec.colFields?.length) {
    // -2 是「Σ 值」占位字段；有列字段且多值字段时 colFields 以 <field x="-2"/> 收尾
    const xs = spec.colFields.map((x) => `<field x="${x}"/>`).join("");
    const withData = spec.dataFields && spec.dataFields.length > 0;
    parts.push(`<colFields count="${spec.colFields.length + (withData ? 1 : 0)}">${xs}${withData ? `<field x="-2"/>` : ""}</colFields>`);
    parts.push(`<colItems count="1"><i/></colItems>`);
  } else {
    parts.push(`<colItems count="1"><i/></colItems>`);
  }
  if (spec.pageFields?.length) {
    parts.push(`<pageFields count="${spec.pageFields.length}">${spec.pageFields.map((x) => `<pageField fld="${x}"/>`).join("")}</pageFields>`);
  }
  if (spec.dataFields?.length) {
    parts.push(`<dataFields count="${spec.dataFields.length}">${spec.dataFields.map((d) =>
      real
        ? `<dataField name="${esc(d.name)}" fld="${d.fld}" subtotal="${d.subtotal}" baseField="0" baseItem="0"/>`
        : `<dataField name="${esc(d.name)}" fld="${d.fld}" subtotal="${d.subtotal}"/>`,
    ).join("")}</dataFields>`);
  }
  parts.push(`<pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="0" showColStripes="0" showLastColumn="1"/>`);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${root}${parts.join("")}</pivotTableDefinition>`;
}

function relsXml(entries: { id: string; type: string; target: string }[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries
    .map((e) => `<Relationship Id="${e.id}" Type="${e.type}" Target="${e.target}"/>`)
    .join("")}</Relationships>`;
}

// ---------- 静态结果区（Excel 存盘样子的近似；哨兵版全写 999999） ----------
interface Cell { ref: string; v: string | number; }

function colName(c: number): string {
  let s = "";
  while (c > 0) { s = String.fromCharCode(65 + ((c - 1) % 26)) + s; c = Math.floor((c - 1) / 26); }
  return s;
}
const cell = (col: number, row: number, v: string | number): Cell => ({ ref: `${colName(col)}${row}`, v });

function aggregate(rows: OrderRow[]) {
  const regions = zhSort(REGIONS);
  const products = zhSort(PRODUCTS);
  const quarters = QUARTERS; // Q1..Q4 天然有序
  const sum = (pred: (r: OrderRow) => boolean) => rows.reduce((a, r) => (pred(r) ? a + r.amount : a), 0);
  const cnt = (pred: (r: OrderRow) => boolean) => rows.reduce((a, r) => (pred(r) ? a + 1 : a), 0);
  return { regions, products, quarters, sum, cnt };
}

/** F1/F2 形状：1 行字段 + 1 值字段（可带页字段占位），返回渲染格与 location ref */
function renderSingle(
  rows: OrderRow[], rowField: "region" | "product", page: boolean, sentinel: boolean,
): { cells: Cell[]; ref: string; dim: string } {
  const agg = aggregate(rows);
  const key = (r: OrderRow) => (rowField === "region" ? r.region : r.product);
  const items = rowField === "region" ? agg.regions : agg.products;
  const startRow = page ? 3 : 3; // 页字段占第 1-2 行（A1=字段名，A2=(全部)），结果区从第 3 行起
  const endRow = startRow + items.length + 1; // 表头 + 项目 + 总计
  const cells: Cell[] = [];
  if (page) cells.push(cell(1, 1, "季度"), cell(1, 2, "(全部)"));
  if (sentinel) {
    for (let r = startRow; r <= endRow; r++) for (const c of [1, 2]) cells.push(cell(c, r, SENTINEL));
  } else {
    cells.push(cell(1, startRow, "行标签"), cell(2, startRow, "求和项:销售额"));
    items.forEach((label, i) => {
      cells.push(cell(1, startRow + 1 + i, label));
      cells.push(cell(2, startRow + 1 + i, agg.sum((r) => key(r) === label)));
    });
    cells.push(cell(1, endRow, "总计"), cell(2, endRow, agg.sum(() => true)));
  }
  return { cells, ref: `A${startRow}:B${endRow}`, dim: page ? `A1:B${endRow}` : `A1:B${endRow}` };
}

/** F3 形状：2 行字段（紧凑布局并成一列，内层缩进）+ 1 列字段 + 2 值字段，小计落在分组标签行 */
function renderF3(rows: OrderRow[], sentinel: boolean): { cells: Cell[]; ref: string; dim: string } {
  const agg = aggregate(rows);
  const cells: Cell[] = [];
  const startRow = 3;
  const lastCol = 1 + agg.quarters.length * 2 + 2; // A（行标签一列）+ 8 列季度值 + 2 列总计
  const valueCols: number[] = [];
  for (let c = 2; c <= lastCol; c++) valueCols.push(c); // B..K 交替「求和项:销售额 / 计数项:销售额」
  // 值列顺序：每季度（求和,计数）×4 + 总计（求和,计数）；偶数列 = 求和，奇数列 = 计数
  const valFor = (c: number, pred: (x: OrderRow) => boolean): number => {
    const isSum = c % 2 === 0;
    const qi = Math.floor(c / 2) - 1;
    const fn = isSum ? agg.sum : agg.cnt;
    return qi >= 0 && qi < agg.quarters.length ? fn((x: OrderRow) => pred(x) && x.quarter === agg.quarters[qi]) : fn(pred);
  };

  // 表头三行（紧凑 + 列字段 + 多值字段）：角格=值标题｜列标签；行标签｜季度(跨2列)；求和/计数交替
  cells.push(cell(1, 3, "求和项:销售额"), cell(2, 3, "列标签"));
  cells.push(cell(1, 4, "行标签"));
  agg.quarters.forEach((q, i) => cells.push(cell(2 + i * 2, 4, q)));
  cells.push(cell(lastCol - 1, 4, "总计"));
  valueCols.forEach((c) => cells.push(cell(c, 5, c % 2 === 0 ? "求和项:销售额" : "计数项:销售额")));

  let r = 6;
  for (const region of agg.regions) {
    if (sentinel) {
      for (const c of [1, ...valueCols]) cells.push(cell(c, r, SENTINEL));
    } else {
      // 外层标签行：小计值就落在这一行（Excel 紧凑布局小计在上方）
      cells.push(cell(1, r, region));
      valueCols.forEach((c) => cells.push(cell(c, r, valFor(c, (x) => x.region === region))));
    }
    r++;
    for (const product of agg.products) {
      if (sentinel) {
        for (const c of [1, ...valueCols]) cells.push(cell(c, r, SENTINEL));
      } else {
        cells.push(cell(1, r, `  ${product}`)); // 内层标签缩进一级（静态占位用前导空格，刷新后由透视表自己排版）
        valueCols.forEach((c) =>
          cells.push(cell(c, r, valFor(c, (x) => x.region === region && x.product === product))),
        );
      }
      r++;
    }
  }
  if (sentinel) {
    for (const c of [1, ...valueCols]) cells.push(cell(c, r, SENTINEL));
  } else {
    cells.push(cell(1, r, "总计"));
    valueCols.forEach((c) => cells.push(cell(c, r, valFor(c, () => true))));
  }
  const endRow = r;
  return { cells, ref: `A${startRow}:${colName(lastCol)}${endRow}`, dim: `A1:${colName(lastCol)}${endRow}` };
}

function cellsToXml(cells: Cell[]): string {
  const byRow = new Map<number, Cell[]>();
  for (const c of cells) {
    const r = parseInt(c.ref.replace(/^[A-Z]+/, ""), 10);
    const arr = byRow.get(r) ?? [];
    arr.push(c);
    byRow.set(r, arr);
  }
  return [...byRow.entries()].sort((a, b) => a[0] - b[0]).map(([r, list]) => {
    const cs = list.map((c) =>
      typeof c.v === "number"
        ? `<c r="${c.ref}"><v>${c.v}</v></c>`
        : `<c r="${c.ref}" t="inlineStr"><is><t>${esc(c.v)}</t></is></c>`,
    ).join("");
    return `<row r="${r}">${cs}</row>`;
  }).join("");
}

// ---------- exceljs 数据簿 + JSZip 接线注入 ----------
function ab(buf: any): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

async function buildWorkbook(sheets: { name: string; rows: OrderRow[] }[]): Promise<JSZip> {
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name);
    if (!s.rows.length) continue; // 透视宿主表保持空白，只写静态结果区
    ws.addRow(FIELD_NAMES);
    for (const r of s.rows) ws.addRow([r.region, r.product, r.quarter, r.amount]);
  }
  return JSZip.loadAsync(ab(await wb.xlsx.writeBuffer()));
}

interface PivotPlan {
  hostSheetName: string;
  ptXml: string;
  cdXml: string;
  staticCells: Cell[];
  dim: string;
}

export type { PivotPlan };

const nextRid = (xml: string): string => {
  let max = 0;
  for (const m of xml.matchAll(/\brId(\d+)\b/g)) max = Math.max(max, parseInt(m[1], 10));
  return `rId${max + 1}`;
};

/** 把一组透视定义接进 exceljs 产出的 zip（六处接线，pivotTableParts 也写，SheetPi 同款） */
async function injectPivots(zip: JSZip, plans: PivotPlan[]): Promise<void> {
  let ct = await zip.file("[Content_Types].xml")!.async("string");
  let wbXml = await zip.file("xl/workbook.xml")!.async("string");
  let wbRels = await zip.file("xl/_rels/workbook.xml.rels")!.async("string");
  const cacheRels: { id: string; type: string; target: string }[] = [];
  const cacheEntries: string[] = [];

  for (let i = 0; i < plans.length; i++) {
    const n = i + 1;
    const ptPath = `xl/pivotTables/pivotTable${n}.xml`;
    const cdPath = `xl/pivotCache/pivotCacheDefinition${n}.xml`;
    const { hostSheetName, ptXml, cdXml, staticCells, dim } = plans[i];
    zip.file(ptPath, ptXml);
    zip.file(cdPath, cdXml);
    zip.file(`xl/pivotTables/_rels/${basename(ptPath)}.rels`, relsXml([
      { id: "rId1", type: RT_PIVOT_CACHE_DEF, target: `../pivotCache/${basename(cdPath)}` },
    ]));
    ct = ct.replace("</Types>", `<Override PartName="/${ptPath}" ContentType="${CT_PIVOT_TABLE}"/><Override PartName="/${cdPath}" ContentType="${CT_PIVOT_CACHE_DEF}"/></Types>`);

    const cacheRid = nextRid(wbRels);
    const cacheTarget = `pivotCache/${basename(cdPath)}`;
    wbRels = wbRels.replace("</Relationships>", `<Relationship Id="${cacheRid}" Type="${RT_PIVOT_CACHE_DEF}" Target="${cacheTarget}"/></Relationships>`);
    const cacheId = parseInt((ptXml.match(/\bcacheId="(\d+)"/)?.[1] ?? "0"), 10);
    cacheEntries.push(`<pivotCache cacheId="${cacheId}" r:id="${cacheRid}"/>`);
    cacheRels.push({ id: cacheRid, type: RT_PIVOT_CACHE_DEF, target: cacheTarget });

    // 宿主表路径：workbook sheets → r:id → workbook rels target
    const sheetTag = wbXml.match(new RegExp(`<sheet[^>]*name="${esc(hostSheetName)}"[^>]*/>`))?.[0]
      ?? wbXml.match(new RegExp(`<sheet[^>]*name="${esc(hostSheetName)}"[^>]*>`))?.[0];
    if (!sheetTag) throw new Error(`workbook.xml 里找不到表 ${hostSheetName}`);
    const sheetRid = sheetTag.match(/\br:id="([^"]+)"/)?.[1] ?? "";
    const sheetTarget = wbRels.match(new RegExp(`<Relationship[^>]*Id="${sheetRid}"[^>]*Target="([^"]+)"`))?.[1]
      ?? wbRels.match(new RegExp(`<Relationship[^>]*Target="([^"]+)"[^>]*Id="${sheetRid}"`))?.[1];
    if (!sheetTarget) throw new Error(`workbook.xml.rels 里找不到 ${sheetRid} 的目标`);
    const sheetPath = sheetTarget.startsWith("/") ? sheetTarget.slice(1) : `xl/${sheetTarget}`;

    // sheet rels：有则追加（rId 取现有最大 + 1），无则新建
    const sheetRelsPath = sheetPath.replace(/\/([^/]+)$/, "/_rels/$1.rels");
    let sx = await zip.file(sheetPath)!.async("string");
    let ptRid: string;
    const existingSheetRels = await zip.file(sheetRelsPath)?.async("string");
    if (existingSheetRels) {
      ptRid = nextRid(existingSheetRels);
      zip.file(sheetRelsPath, existingSheetRels.replace("</Relationships>", `<Relationship Id="${ptRid}" Type="${RT_PIVOT_TABLE}" Target="../pivotTables/${basename(ptPath)}"/></Relationships>`));
    } else {
      ptRid = "rId1";
      zip.file(sheetRelsPath, relsXml([{ id: ptRid, type: RT_PIVOT_TABLE, target: `../pivotTables/${basename(ptPath)}` }]));
    }

    // worksheet：静态结果区 + dimension + <pivotTableParts>
    const rowXml = cellsToXml(staticCells);
    if (/<sheetData\/>/.test(sx)) {
      sx = sx.replace("<sheetData/>", `<sheetData>${rowXml}</sheetData>`);
    } else {
      sx = sx.replace("</sheetData>", `${rowXml}</sheetData>`);
    }
    sx = sx.replace(/<dimension ref="[^"]*"\/>/, `<dimension ref="${dim}"/>`);
    if (!/<pivotTableParts\b/.test(sx)) {
      sx = sx.replace("</worksheet>", `<pivotTableParts count="1"><pivotTablePart r:id="${ptRid}"/></pivotTableParts></worksheet>`);
    }
    zip.file(sheetPath, sx);
  }

  wbXml = wbXml.replace("</workbook>", `<pivotCaches>${cacheEntries.join("")}</pivotCaches></workbook>`);
  zip.file("[Content_Types].xml", ct);
  zip.file("xl/workbook.xml", wbXml);
  zip.file("xl/_rels/workbook.xml.rels", wbRels);
}

export async function buildFixture(name: string, plans: PivotPlan[], sheets: { name: string; rows: OrderRow[] }[]): Promise<ArrayBuffer> {
  const zip = await buildWorkbook(sheets);
  await injectPivots(zip, plans);
  void name;
  return (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
}

// ======================= F5 真实样本组（透视 v2 PV2-2） =======================
// 蓝本 §1.4/§7.2：现有 F1-F4 是手写最小夹具，代表不了真实 Excel / WPS 存盘文件；
// F5 组按仓内唯一真实存盘样本（tests/fixtures/pivot/reference/ExcelPivotTableSample-apache-poi.xlsx）
// 的部件形状生成——缓存 saveData 缺省（=1）+ r:id + records 部件 + recordCount、轴字段带真实
// sharedItems 与全量 <items>（含 t="default" 收尾）、pivotTableStyleInfo、POI 同款根属性。
// 覆盖面（蓝本 §1.4 F5 清单）：双值字段、页字段（含选中项）、关闭小计的二级行字段、
// 字段里筛掉一项、值显示方式 %、数值分组、日期分组。可转换的三份（two-values / page /
// two-rows-sub）+ 只读的五份（page-selected / two-rows-nosub / hidden-item / showdataas /
// group-numeric / group-date——其中 two-rows-sub 顺带钉「外层字段带小计」的判定正例）。

export interface F5FieldPlan {
  name: string;
  /** sharedItems 类型：s=字符串列表 / n=数字（无列表）/ d=日期列表 */
  kind: "s" | "n" | "d";
  /** s/d：共享项（首现序，真实 Excel 按数据首现序写） */
  items?: string[];
}

interface F5TablePlan {
  name: string;
  cacheId: number;
  ref: string;
  fields: F5FieldPlan[];
  sourceSheet: string;
  sourceRef: string;
  rowFields?: number[];
  colFields?: number[];
  pageFields?: { fld: number; item?: number }[];
  pageFieldMulti?: number;
  hiddenItems?: Record<number, number[]>;
  noDefaultSubtotalRows?: number[];
  dataFields: { name: string; fld: number; subtotal: PivotSubtotal; showDataAs?: string; numFmtId?: number }[];
  /** PV2-7：计算字段（追加在 cacheFields 尾部；records 不含它们） */
  calcFields?: { name: string; formula: string }[];
  location: { firstHeaderRow: number; firstDataRow: number; firstDataCol: number; rowPageCount?: number; colPageCount?: number };
  groupedFields?: { fld: number; groupBy?: string; groupInterval?: number; groupItemsXml: string }[];
  rowGrandTotals?: boolean;
  colGrandTotals?: boolean;
  recordsRows: { cells: string[] }[];
  staticCells: Cell[];
  dim: string;
  hostSheetName: string;
}

/** F5 组的 pivotTableDefinition（POI 样本形状：根属性 / 全量 items / styleInfo / extLst） */
function f5PivotTableXml(t: F5TablePlan): string {
  const calcFields = t.calcFields ?? [];
  const sourceCount = t.fields.length;
  const axisOf = (i: number): string | undefined =>
    t.pageFields?.some((p) => p.fld === i) ? "axisPage" : t.colFields?.includes(i) ? "axisCol" : t.rowFields?.includes(i) ? "axisRow" : undefined;
  const groupedSet = new Set((t.groupedFields ?? []).map((g) => g.fld));
  const pivotFields = t.fields
    .map((f, i) => {
      const axis = axisOf(i);
      const itemsCount = f.kind === "n" ? 0 : (f.items?.length ?? 0);
      const hidden = new Set(t.hiddenItems?.[i] ?? []);
      const attrs: string[] = [];
      if (axis) attrs.push(`axis="${axis}"`);
      if (t.pageFieldMulti === i) attrs.push(`multipleItemSelectionAllowed="1"`);
      if (groupedSet.has(i)) attrs.push(`numFmtId="16"`);
      attrs.push(`showAll="0"`);
      if (t.noDefaultSubtotalRows?.includes(i)) attrs.push(`defaultSubtotal="0"`);
      const head = `<pivotField ${attrs.join(" ")}`;
      if (itemsCount > 0) {
        let s = "";
        for (let k = 0; k < itemsCount; k++) s += hidden.has(k) ? `<item h="1" x="${k}"/>` : `<item x="${k}"/>`;
        return `${head}>${`<items count="${itemsCount + 1}">${s}<item t="default"/></items>`}</pivotField>`;
      }
      if (t.dataFields.some((d) => d.fld === i)) return `${head} dataField="1"/>`;
      return `${head}/>`;
    })
    .join("");
  // PV2-7：计算字段的 pivotField 追加在源字段后面（dataField 形状；不占轴）
  const calcPivotFields = calcFields
    .map((c, k) => {
      const fld = sourceCount + k;
      return t.dataFields.some((d) => d.fld === fld)
        ? `<pivotField dataField="1" showAll="0"/>`
        : `<pivotField showAll="0"/>`;
    })
    .join("");

  const parts: string[] = [];
  const locAttrs = [
    `ref="${esc(t.ref)}"`,
    `firstHeaderRow="${t.location.firstHeaderRow}"`,
    `firstDataRow="${t.location.firstDataRow}"`,
    `firstDataCol="${t.location.firstDataCol}"`,
  ];
  if (t.location.rowPageCount !== undefined) locAttrs.push(`rowPageCount="${t.location.rowPageCount}"`);
  if (t.location.colPageCount !== undefined) locAttrs.push(`colPageCount="${t.location.colPageCount}"`);
  parts.push(`<location ${locAttrs.join(" ")}/>`);
  parts.push(`<pivotFields count="${t.fields.length + calcFields.length}">${pivotFields}${calcPivotFields}</pivotFields>`);
  if (t.rowFields?.length) {
    parts.push(`<rowFields count="${t.rowFields.length}">${t.rowFields.map((x) => `<field x="${x}"/>`).join("")}</rowFields>`);
    parts.push(`<rowItems count="2"><i><x/></i><i t="grand"><x/></i></rowItems>`);
  }
  if (t.colFields?.length) {
    parts.push(`<colFields count="${t.colFields.length}">${t.colFields.map((x) => `<field x="${x}"/>`).join("")}</colFields>`);
    parts.push(`<colItems count="2"><i/><i t="grand"><x/></i></colItems>`);
  } else {
    parts.push(`<colItems count="1"><i/></colItems>`);
  }
  if (t.pageFields?.length) {
    parts.push(`<pageFields count="${t.pageFields.length}">${t.pageFields.map((p) => `<pageField fld="${p.fld}"${p.item !== undefined ? ` item="${p.item}"` : ""} hier="-1"/>`).join("")}</pageFields>`);
  }
  if (t.dataFields.length) {
    parts.push(`<dataFields count="${t.dataFields.length}">${t.dataFields.map((d) =>
      `<dataField name="${esc(d.name)}" fld="${d.fld}" subtotal="${d.subtotal}"${d.showDataAs ? ` showDataAs="${d.showDataAs}"` : ""} baseField="0" baseItem="0"${d.numFmtId !== undefined ? ` numFmtId="${d.numFmtId}"` : ""}/>`,
    ).join("")}</dataFields>`);
  }
  parts.push(`<pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="0" showColStripes="0" showLastColumn="1"/>`);

  const root = `<pivotTableDefinition ${NS_MAIN} name="${esc(t.name)}" cacheId="${t.cacheId}" applyNumberFormats="0" applyBorderFormats="0" applyFontFormats="0" applyPatternFormats="0" applyAlignmentFormats="0" applyWidthHeightFormats="1" dataCaption="值" updatedVersion="8" minRefreshableVersion="3" useAutoFormatting="1" itemPrintTitles="1" createdVersion="8" indent="0" outline="1" outlineData="1" multipleFieldFilters="0" rowGrandTotals="${t.rowGrandTotals === false ? 0 : 1}" colGrandTotals="${t.colGrandTotals === false ? 0 : 1}">`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${root}${parts.join("")}</pivotTableDefinition>`;
}

/** F5 组的 pivotCacheDefinition（saveData 缺省 =1 + r:id + 真实 sharedItems + 可选分组注入） */
function f5CacheDefinitionXml(t: F5TablePlan): string {
  const groupedByFld = new Map((t.groupedFields ?? []).map((g) => [g.fld, g]));
  const calcFields = t.calcFields ?? [];
  const cacheFields = t.fields
    .map((f, i) => {
      const g = groupedByFld.get(i);
      if (f.kind === "s") {
        const items = (f.items ?? []).map((v) => `<s v="${esc(v)}"/>`).join("");
        return `<cacheField name="${esc(f.name)}" numFmtId="0"><sharedItems count="${f.items?.length ?? 0}">${items}</sharedItems>${g ? `<fieldGroup${g.groupBy ? ` groupBy="${g.groupBy}"` : ""}/>` : ""}</cacheField>`;
      }
      if (f.kind === "d") {
        const items = (f.items ?? []).map((v) => `<d v="${esc(v)}"/>`).join("");
        const extra = g
          ? `<fieldGroup${g.groupBy ? ` groupBy="${g.groupBy}"` : ""}/><groupItems count="${f.items?.length ?? 0}">${items}</groupItems>`
          : "";
        const minDate = f.items?.[0] ? ` minDate="${esc(f.items[0])}"` : "";
        const maxDate = f.items?.length ? ` maxDate="${esc(f.items[f.items.length - 1])}"` : "";
        return `<cacheField name="${esc(f.name)}" numFmtId="16"><sharedItems containsSemiMixedTypes="0" containsNonDate="0" containsDate="1" containsString="0"${minDate}${maxDate} count="${f.items?.length ?? 0}">${g ? "" : items}</sharedItems>${extra}</cacheField>`;
      }
      // n：数字字段（无共享项列表）；数值分组时注入 rangePr + groupItems
      const groupXml = g
        ? `<fieldGroup><rangePr${g.groupInterval ? ` groupInterval="${g.groupInterval}"` : ""} startNum="0" endNum="10000"/></fieldGroup><groupItems count="10">${g.groupItemsXml}</groupItems>`
        : "";
      return `<cacheField name="${esc(f.name)}" numFmtId="0"><sharedItems containsSemiMixedTypes="0" containsString="0" containsNumber="1" containsInteger="1" minValue="100" maxValue="9999"/>${groupXml}</cacheField>`;
    })
    .join("");
  // PV2-7：计算字段 = cacheField@formula + databaseField="0"（追加在源字段后；不写 sharedItems）
  const calcCacheFields = calcFields
    .map((c) => `<cacheField name="${esc(c.name)}" numFmtId="0" formula="${esc(c.formula)}" databaseField="0"/>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<pivotCacheDefinition ${NS_MAIN} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1" refreshedBy="SheetPi F5 fixtures" refreshedDate="45000.0" createdVersion="8" refreshedVersion="8" minRefreshableVersion="3" recordCount="${t.recordsRows.length}"><cacheSource type="worksheet"><worksheetSource ref="${esc(t.sourceRef)}" sheet="${esc(t.sourceSheet)}"/></cacheSource><cacheFields count="${t.fields.length + calcFields.length}">${cacheFields}${calcCacheFields}</cacheFields><extLst><ext uri="{725AE2AE-9491-48be-B2B4-4EB974FC3084}" xmlns:x14="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"><x14:pivotCacheDefinition/></ext></extLst></pivotCacheDefinition>`;
}

/** F5 组的 pivotCacheRecords（每行按字段类型写 x/n） */
function f5CacheRecordsXml(t: F5TablePlan): string {
  const rows = t.recordsRows.map((r) => `<r>${r.cells.join("")}</r>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<pivotCacheRecords ${NS_MAIN} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" count="${t.recordsRows.length}">${rows}</pivotCacheRecords>`;
}

const CT_PIVOT_CACHE_RECORDS = "application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheRecords+xml";

/** F5 组接线：同 injectPivots，另加 records 部件 + 缓存 rels + records 的 ContentType */
async function injectF5Pivots(zip: JSZip, plans: F5TablePlan[]): Promise<void> {
  const legacy: PivotPlan[] = plans.map((p) => ({
    hostSheetName: p.hostSheetName,
    ptXml: f5PivotTableXml(p),
    cdXml: f5CacheDefinitionXml(p),
    staticCells: p.staticCells,
    dim: p.dim,
  }));
  await injectPivots(zip, legacy);
  for (let i = 0; i < plans.length; i++) {
    const n = i + 1;
    const recordsPath = `xl/pivotCache/pivotCacheRecords${n}.xml`;
    zip.file(recordsPath, f5CacheRecordsXml(plans[i]));
    zip.file(`xl/pivotCache/_rels/pivotCacheDefinition${n}.xml.rels`, relsXml([
      { id: "rId1", type: "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheRecords", target: basename(recordsPath) },
    ]));
    let ct = await zip.file("[Content_Types].xml")!.async("string");
    if (!ct.includes(basename(recordsPath))) {
      ct = ct.replace("</Types>", `<Override PartName="/${recordsPath}" ContentType="${CT_PIVOT_CACHE_RECORDS}"/></Types>`);
      zip.file("[Content_Types].xml", ct);
    }
  }
}

/** 应用渲染 → F5 静态区（与 SheetPi 写出的静态区逐值一致，刷新对拍用它当期望） */
function f5RenderStatic(spec: PivotSpec, grid: PivotGrid): { cells: Cell[]; ref: string; dim: string } {
  const { render } = renderPivotFromGrid(spec, grid, { lang: "zh-CN" });
  const anchor = parseCellRef(spec.host.cell);
  const cells: Cell[] = [];
  for (const c of render.cells) {
    if (c.v === null) continue;
    cells.push(cell(anchor.col + c.c, anchor.row + c.r, c.v as string | number));
  }
  const ref = rangeRefFromSize(anchor, render.cols, render.rows);
  const dim = `A1:${colName(anchor.col + render.cols - 1)}${anchor.row + render.rows - 1}`;
  return { cells, ref, dim };
}

function f5Grid(rows: OrderRow[], fieldNames: string[] = FIELD_NAMES): PivotGrid {
  const idx = (n: string): number => fieldNames.indexOf(n);
  const header = fieldNames;
  const body = rows.map((r) => {
    const out: (string | number)[] = [];
    for (const n of fieldNames) {
      if (n === FIELD_NAMES[0]) out.push(r.region);
      else if (n === FIELD_NAMES[1]) out.push(r.product);
      else if (n === FIELD_NAMES[2]) out.push(r.quarter);
      else if (n === FIELD_NAMES[3]) out.push(r.amount);
    }
    return out;
  });
  void idx;
  return [header, ...body] as PivotGrid;
}

/** 数据列首现序去重（真实 Excel sharedItems 的顺序） */
function firstAppearance(values: string[]): string[] {
  const seen: string[] = [];
  const set = new Set<string>();
  for (const v of values) if (!set.has(v)) { set.add(v); seen.push(v); }
  return seen;
}

/** F5/F6 组的 records 行（轴字段写共享项索引 <x v>，数值字段内联 <n>） */
function recordsOf(fields: F5FieldPlan[], rows2: OrderRow[], dateOf?: (r: OrderRow, i: number) => string): { cells: string[] }[] {
  return rows2.map((r, ri) => ({
    cells: fields.map((f) => {
      if (f.kind === "s") {
        const v = f.name === FIELD_NAMES[0] ? r.region : f.name === FIELD_NAMES[1] ? r.product : r.quarter;
        const i = (f.items ?? []).indexOf(v);
        if (i < 0) throw new Error(`值 ${v} 不在共享项里`);
        return `<x v="${i}"/>`;
      }
      if (f.kind === "d") {
        const i = (f.items ?? []).indexOf(dateOf ? dateOf(r, ri) : "");
        if (i < 0) throw new Error(`日期不在共享项里`);
        return `<x v="${i}"/>`;
      }
      return `<n v="${r.amount}"/>`;
    }),
  }));
}

/** 生成 F5 组（产物写 <outDir>/f5/；生成物不入库） */
export async function buildF5Group(outDir: string): Promise<string[]> {
  const rows = buildOrderRows();
  const regionItems = firstAppearance(rows.map((r) => r.region));
  const productItems = firstAppearance(rows.map((r) => r.product));
  const quarterItems = firstAppearance(rows.map((r) => r.quarter));
  const xOf = (items: string[], v: string): string => {
    const i = items.indexOf(v);
    if (i < 0) throw new Error(`F5: 值 ${v} 不在共享项里`);
    return `<x v="${i}"/>`;
  };

  const zhSum = `${DATA_FIELD_LABELS.sum}:销售额`;
  const zhCount = `${DATA_FIELD_LABELS.count}:销售额`;
  const files: { file: string; buf: Promise<ArrayBuffer> }[] = [];
  const outFiles: string[] = [];

  { // F5-two-values：双值字段（-2 在 colFields 末位）——判定正例
    const fields: F5FieldPlan[] = [
      { name: FIELD_NAMES[0], kind: "s", items: regionItems },
      { name: FIELD_NAMES[1], kind: "s", items: productItems },
      { name: FIELD_NAMES[2], kind: "s", items: quarterItems },
      { name: FIELD_NAMES[3], kind: "n" },
    ];
    const spec: PivotSpec = {
      name: "PivotTable1", source: { sheet: DATA_SHEET, ref: "A1:D121" }, host: { sheet: "透视表", cell: "A3" },
      filters: [], rows: [FIELD_NAMES[0]], cols: [FIELD_NAMES[2]],
      values: [
        { field: FIELD_NAMES[3], agg: "sum", caption: zhSum },
        { field: FIELD_NAMES[3], agg: "count", caption: zhCount },
      ],
      layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
    };
    const st = f5RenderStatic(spec, f5Grid(rows));
    const plan: F5TablePlan = {
      name: "PivotTable1", cacheId: 1, ref: st.ref, fields, sourceSheet: DATA_SHEET, sourceRef: "A1:D121",
      rowFields: [0], colFields: [2, -2], dataFields: [
        { name: zhSum, fld: 3, subtotal: "sum" },
        { name: zhCount, fld: 3, subtotal: "count" },
      ],
      location: { firstHeaderRow: 1, firstDataRow: 3, firstDataCol: 1 },
      recordsRows: recordsOf(fields, rows), staticCells: st.cells, dim: st.dim, hostSheetName: "透视表",
    };
    files.push({ file: "f5/F5-two-values.xlsx", buf: buildWorkbook([{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]).then((z) => injectF5Pivots(z, [plan]).then(() => z.generateAsync({ type: "arraybuffer" }) as Promise<ArrayBuffer>)) });
  }
  { // F5-page：页字段无选中项（ref 外占位 A1:A2）——判定正例
    const fields: F5FieldPlan[] = [
      { name: FIELD_NAMES[0], kind: "s", items: regionItems },
      { name: FIELD_NAMES[1], kind: "s", items: productItems },
      { name: FIELD_NAMES[2], kind: "s", items: quarterItems },
      { name: FIELD_NAMES[3], kind: "n" },
    ];
    const spec: PivotSpec = {
      name: "PivotTable1", source: { sheet: DATA_SHEET, ref: "A1:D121" }, host: { sheet: "透视表", cell: "A3" },
      filters: [FIELD_NAMES[2]], rows: [FIELD_NAMES[1]], cols: [],
      values: [{ field: FIELD_NAMES[3], agg: "sum", caption: zhSum }],
      layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
    };
    const st = f5RenderStatic(spec, f5Grid(rows));
    const staticCells = [cell(1, 1, FIELD_NAMES[2]), cell(1, 2, "(全部)"), ...st.cells];
    const plan: F5TablePlan = {
      name: "PivotTable1", cacheId: 1, ref: st.ref, fields, sourceSheet: DATA_SHEET, sourceRef: "A1:D121",
      rowFields: [1], pageFields: [{ fld: 2 }], dataFields: [{ name: zhSum, fld: 3, subtotal: "sum" }],
      location: { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1, rowPageCount: 1, colPageCount: 1 },
      recordsRows: recordsOf(fields, rows), staticCells, dim: `A1:${st.dim.slice(3)}`, hostSheetName: "透视表",
    };
    files.push({ file: "f5/F5-page.xlsx", buf: buildWorkbook([{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]).then((z) => injectF5Pivots(z, [plan]).then(() => z.generateAsync({ type: "arraybuffer" }) as Promise<ArrayBuffer>)) });
  }
  { // F5-page-selected：页字段带选中项（单选 item=Q1）——PV2-5 起可转换（filterSelections 带选中标签）。
    // 静态区照真实 Excel 存盘口径 = 选中项过滤后的值（f5RenderStatic 按 filterSelections 重算）
    const fields: F5FieldPlan[] = [
      { name: FIELD_NAMES[0], kind: "s", items: regionItems },
      { name: FIELD_NAMES[1], kind: "s", items: productItems },
      { name: FIELD_NAMES[2], kind: "s", items: quarterItems },
      { name: FIELD_NAMES[3], kind: "n" },
    ];
    const spec: PivotSpec = {
      name: "PivotTable1", source: { sheet: DATA_SHEET, ref: "A1:D121" }, host: { sheet: "透视表", cell: "A3" },
      filters: [FIELD_NAMES[2]], rows: [FIELD_NAMES[1]], cols: [],
      values: [{ field: FIELD_NAMES[3], agg: "sum", caption: zhSum }],
      filterSelections: { [FIELD_NAMES[2]]: "Q1" },
      layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
    };
    const st = f5RenderStatic(spec, f5Grid(rows));
    const staticCells = [cell(1, 1, FIELD_NAMES[2]), cell(1, 2, "Q1"), ...st.cells];
    const plan: F5TablePlan = {
      name: "PivotTable1", cacheId: 1, ref: st.ref, fields, sourceSheet: DATA_SHEET, sourceRef: "A1:D121",
      rowFields: [1], pageFields: [{ fld: 2, item: quarterItems.indexOf("Q1") }], dataFields: [{ name: zhSum, fld: 3, subtotal: "sum" }],
      location: { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1, rowPageCount: 1, colPageCount: 1 },
      recordsRows: recordsOf(fields, rows), staticCells, dim: `A1:${st.dim.slice(3)}`, hostSheetName: "透视表",
    };
    files.push({ file: "f5/F5-page-selected.xlsx", buf: buildWorkbook([{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]).then((z) => injectF5Pivots(z, [plan]).then(() => z.generateAsync({ type: "arraybuffer" }) as Promise<ArrayBuffer>)) });
  }
  { // F5-two-rows-sub：二级行字段 + 外层小计开（真实 Excel 缺省形状）——判定正例（与 F3 互补）
    const fields: F5FieldPlan[] = [
      { name: FIELD_NAMES[0], kind: "s", items: regionItems },
      { name: FIELD_NAMES[1], kind: "s", items: productItems },
      { name: FIELD_NAMES[2], kind: "s", items: quarterItems },
      { name: FIELD_NAMES[3], kind: "n" },
    ];
    const spec: PivotSpec = {
      name: "PivotTable1", source: { sheet: DATA_SHEET, ref: "A1:D121" }, host: { sheet: "透视表", cell: "A3" },
      filters: [], rows: [FIELD_NAMES[0], FIELD_NAMES[1]], cols: [],
      values: [{ field: FIELD_NAMES[3], agg: "sum", caption: zhSum }],
      layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
    };
    const st = f5RenderStatic(spec, f5Grid(rows));
    const plan: F5TablePlan = {
      name: "PivotTable1", cacheId: 1, ref: st.ref, fields, sourceSheet: DATA_SHEET, sourceRef: "A1:D121",
      rowFields: [0, 1], dataFields: [{ name: zhSum, fld: 3, subtotal: "sum" }],
      location: { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1 },
      recordsRows: recordsOf(fields, rows), staticCells: st.cells, dim: st.dim, hostSheetName: "透视表",
    };
    files.push({ file: "f5/F5-two-rows-sub.xlsx", buf: buildWorkbook([{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]).then((z) => injectF5Pivots(z, [plan]).then(() => z.generateAsync({ type: "arraybuffer" }) as Promise<ArrayBuffer>)) });
  }
  { // F5-two-rows-nosub：二级行字段且关闭小计（defaultSubtotal="0"）——只读：多级行且关闭小计
    const fields: F5FieldPlan[] = [
      { name: FIELD_NAMES[0], kind: "s", items: regionItems },
      { name: FIELD_NAMES[1], kind: "s", items: productItems },
      { name: FIELD_NAMES[2], kind: "s", items: quarterItems },
      { name: FIELD_NAMES[3], kind: "n" },
    ];
    const spec: PivotSpec = {
      name: "PivotTable1", source: { sheet: DATA_SHEET, ref: "A1:D121" }, host: { sheet: "透视表", cell: "A3" },
      filters: [], rows: [FIELD_NAMES[0], FIELD_NAMES[1]], cols: [],
      values: [{ field: FIELD_NAMES[3], agg: "sum", caption: zhSum }],
      layout: "compact", rowSubtotals: false, rowGrandTotals: true, colGrandTotals: true,
    };
    const st = f5RenderStatic(spec, f5Grid(rows));
    const plan: F5TablePlan = {
      name: "PivotTable1", cacheId: 1, ref: st.ref, fields, sourceSheet: DATA_SHEET, sourceRef: "A1:D121",
      rowFields: [0, 1], noDefaultSubtotalRows: [0, 1], dataFields: [{ name: zhSum, fld: 3, subtotal: "sum" }],
      location: { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1 },
      recordsRows: recordsOf(fields, rows), staticCells: st.cells, dim: st.dim, hostSheetName: "透视表",
    };
    files.push({ file: "f5/F5-two-rows-nosub.xlsx", buf: buildWorkbook([{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]).then((z) => injectF5Pivots(z, [plan]).then(() => z.generateAsync({ type: "arraybuffer" }) as Promise<ArrayBuffer>)) });
  }
  { // F5-hidden-item：行字段里筛掉一项（h="1"，POI 样本同款）——只读：有筛掉的项或自定义排序
    const fields: F5FieldPlan[] = [
      { name: FIELD_NAMES[0], kind: "s", items: regionItems },
      { name: FIELD_NAMES[1], kind: "s", items: productItems },
      { name: FIELD_NAMES[2], kind: "s", items: quarterItems },
      { name: FIELD_NAMES[3], kind: "n" },
    ];
    const spec: PivotSpec = {
      name: "PivotTable1", source: { sheet: DATA_SHEET, ref: "A1:D121" }, host: { sheet: "透视表", cell: "A3" },
      filters: [], rows: [FIELD_NAMES[0]], cols: [],
      values: [{ field: FIELD_NAMES[3], agg: "sum", caption: zhSum }],
      layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
    };
    const st = f5RenderStatic(spec, f5Grid(rows));
    const plan: F5TablePlan = {
      name: "PivotTable1", cacheId: 1, ref: st.ref, fields, sourceSheet: DATA_SHEET, sourceRef: "A1:D121",
      rowFields: [0], hiddenItems: { 0: [1] }, dataFields: [{ name: zhSum, fld: 3, subtotal: "sum" }],
      location: { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1 },
      recordsRows: recordsOf(fields, rows), staticCells: st.cells, dim: st.dim, hostSheetName: "透视表",
    };
    files.push({ file: "f5/F5-hidden-item.xlsx", buf: buildWorkbook([{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]).then((z) => injectF5Pivots(z, [plan]).then(() => z.generateAsync({ type: "arraybuffer" }) as Promise<ArrayBuffer>)) });
  }
  { // F5-showdataas：值显示方式 % 总计——PV2-6 起是支持档（判定第 1 条放宽）：
    // 部件 dataField@showDataAs="percentOfTotal"（真实 Excel 形状，无 numFmtId）；
    // 静态区按带档 spec 渲染（显示值=占比小数，刷新对拍即同值重写）
    const fields: F5FieldPlan[] = [
      { name: FIELD_NAMES[0], kind: "s", items: regionItems },
      { name: FIELD_NAMES[1], kind: "s", items: productItems },
      { name: FIELD_NAMES[2], kind: "s", items: quarterItems },
      { name: FIELD_NAMES[3], kind: "n" },
    ];
    const spec: PivotSpec = {
      name: "PivotTable1", source: { sheet: DATA_SHEET, ref: "A1:D121" }, host: { sheet: "透视表", cell: "A3" },
      filters: [], rows: [FIELD_NAMES[0]], cols: [],
      values: [{ field: FIELD_NAMES[3], agg: "sum", caption: zhSum, showDataAs: "percentOfTotal" }],
      layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
    };
    const st = f5RenderStatic(spec, f5Grid(rows));
    const plan: F5TablePlan = {
      name: "PivotTable1", cacheId: 1, ref: st.ref, fields, sourceSheet: DATA_SHEET, sourceRef: "A1:D121",
      rowFields: [0], dataFields: [{ name: zhSum, fld: 3, subtotal: "sum", showDataAs: "percentOfTotal", numFmtId: 10 }],
      location: { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1 },
      recordsRows: recordsOf(fields, rows), staticCells: st.cells, dim: st.dim, hostSheetName: "透视表",
    };
    files.push({ file: "f5/F5-showdataas.xlsx", buf: buildWorkbook([{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]).then((z) => injectF5Pivots(z, [plan]).then(() => z.generateAsync({ type: "arraybuffer" }) as Promise<ArrayBuffer>)) });
  }
  { // F5-group-numeric：数值分组（rangePr groupInterval + groupItems）——只读：分组字段
    const fields: F5FieldPlan[] = [
      { name: FIELD_NAMES[0], kind: "s", items: regionItems },
      { name: FIELD_NAMES[1], kind: "s", items: productItems },
      { name: FIELD_NAMES[2], kind: "s", items: quarterItems },
      { name: FIELD_NAMES[3], kind: "n" },
    ];
    const bins = Array.from({ length: 10 }, (_, k) => `<s v="${k * 1000}-${(k + 1) * 1000}"/>`).join("");
    const spec: PivotSpec = {
      name: "PivotTable1", source: { sheet: DATA_SHEET, ref: "A1:D121" }, host: { sheet: "透视表", cell: "A3" },
      filters: [], rows: [FIELD_NAMES[3]], cols: [],
      values: [{ field: FIELD_NAMES[3], agg: "count", caption: zhCount }],
      layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
    };
    const st = f5RenderStatic(spec, f5Grid(rows));
    const plan: F5TablePlan = {
      name: "PivotTable1", cacheId: 1, ref: st.ref, fields, sourceSheet: DATA_SHEET, sourceRef: "A1:D121",
      rowFields: [3], groupedFields: [{ fld: 3, groupInterval: 1000, groupItemsXml: bins }], dataFields: [{ name: zhCount, fld: 3, subtotal: "count" }],
      location: { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1 },
      recordsRows: recordsOf(fields, rows), staticCells: st.cells, dim: st.dim, hostSheetName: "透视表",
    };
    files.push({ file: "f5/F5-group-numeric.xlsx", buf: buildWorkbook([{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]).then((z) => injectF5Pivots(z, [plan]).then(() => z.generateAsync({ type: "arraybuffer" }) as Promise<ArrayBuffer>)) });
  }
  { // F5-group-date：日期分组（fieldGroup groupBy="months" + groupItems <d>）——只读：分组字段
    const dateOf = (_r: OrderRow, i: number): string => {
      const m = (i % 6) + 1;
      const d = (i % 28) + 1;
      return `2026-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}T00:00:00`;
    };
    const dateItems = firstAppearance(rows.map((_, i) => dateOf(null as unknown as OrderRow, i)));
    const fieldNames = [FIELD_NAMES[0], "日期", FIELD_NAMES[3]];
    const fields: F5FieldPlan[] = [
      { name: FIELD_NAMES[0], kind: "s", items: regionItems },
      { name: "日期", kind: "d", items: dateItems },
      { name: FIELD_NAMES[3], kind: "n" },
    ];
    const dataRows = rows.map((r) => ({ region: r.region, product: r.product, quarter: r.quarter, amount: r.amount }));
    const grid: PivotGrid = [
      fieldNames,
      ...dataRows.map((r, i) => [r.region, dateOf(r, i), r.amount] as (string | number)[]),
    ];
    const spec: PivotSpec = {
      name: "PivotTable1", source: { sheet: DATA_SHEET, ref: `A1:C121` }, host: { sheet: "透视表", cell: "A3" },
      filters: [], rows: ["日期"], cols: [],
      values: [{ field: FIELD_NAMES[3], agg: "sum", caption: zhSum }],
      layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
    };
    const st = f5RenderStatic(spec, grid);
    const records = dataRows.map((r, i) => ({
      cells: [xOf(regionItems, r.region), xOf(dateItems, dateOf(r, i)), `<n v="${r.amount}"/>`],
    }));
    const plan: F5TablePlan = {
      name: "PivotTable1", cacheId: 1, ref: st.ref, fields, sourceSheet: DATA_SHEET, sourceRef: "A1:C121",
      rowFields: [1], groupedFields: [{ fld: 1, groupBy: "months" }], dataFields: [{ name: zhSum, fld: 2, subtotal: "sum" }],
      location: { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1 },
      recordsRows: records, staticCells: st.cells, dim: st.dim, hostSheetName: "透视表",
    };
    // 数据表带真实日期列（buildWorkbook 只支持订单四列），这里直接用 exceljs 建簿再接线
    files.push({
      file: "f5/F5-group-date.xlsx",
      buf: (async (): Promise<ArrayBuffer> => {
        const wb = new ExcelJS.Workbook();
        const ws = wb.addWorksheet(DATA_SHEET);
        ws.addRow(fieldNames);
        dataRows.forEach((r, i) => {
          const row = ws.addRow([r.region, new Date(dateOf(r, i)), r.amount]);
          row.getCell(2).numFmt = "yyyy-mm-dd";
        });
        wb.addWorksheet("透视表");
        const zip = await JSZip.loadAsync(ab(await wb.xlsx.writeBuffer()));
        await injectF5Pivots(zip, [plan]);
        return (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
      })(),
    });
  }
  { // F5-calc：计算字段「提成 = 销售额*0.1」——PV2-7 判定第 1 条放宽的正例（白名单内 → 可转换）
    const fields: F5FieldPlan[] = [
      { name: FIELD_NAMES[0], kind: "s", items: regionItems },
      { name: FIELD_NAMES[1], kind: "s", items: productItems },
      { name: FIELD_NAMES[2], kind: "s", items: quarterItems },
      { name: FIELD_NAMES[3], kind: "n" },
    ];
    const zhBonus = `${DATA_FIELD_LABELS.sum}:提成`;
    const spec: PivotSpec = {
      name: "PivotTable1", source: { sheet: DATA_SHEET, ref: "A1:D121" }, host: { sheet: "透视表", cell: "A3" },
      filters: [], rows: [FIELD_NAMES[0]], cols: [],
      values: [{ field: "提成", agg: "sum", caption: zhBonus }],
      calcFields: [{ name: "提成", formula: "销售额*0.1" }],
      layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
    };
    const st = f5RenderStatic(spec, f5Grid(rows));
    const plan: F5TablePlan = {
      name: "PivotTable1", cacheId: 1, ref: st.ref, fields, sourceSheet: DATA_SHEET, sourceRef: "A1:D121",
      rowFields: [0],
      dataFields: [{ name: zhBonus, fld: 4, subtotal: "sum" }],
      calcFields: [{ name: "提成", formula: "销售额*0.1" }],
      location: { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1 },
      recordsRows: recordsOf(fields, rows), staticCells: st.cells, dim: st.dim, hostSheetName: "透视表",
    };
    files.push({ file: "f5/F5-calc.xlsx", buf: buildWorkbook([{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]).then((z) => injectF5Pivots(z, [plan]).then(() => z.generateAsync({ type: "arraybuffer" }) as Promise<ArrayBuffer>)) });
  }
  { // F5-calc-bad：计算字段公式带聚合函数（SUM）——白名单外 → 只读（rule 1 calculatedField）
    //  静态区按 Excel 的 SUM 语义手排（SUM(销售额)/2 = 源总和的一半；应用内不重算，值不参与对拍）
    const fields: F5FieldPlan[] = [
      { name: FIELD_NAMES[0], kind: "s", items: regionItems },
      { name: FIELD_NAMES[1], kind: "s", items: productItems },
      { name: FIELD_NAMES[2], kind: "s", items: quarterItems },
      { name: FIELD_NAMES[3], kind: "n" },
    ];
    const zhBonus = `${DATA_FIELD_LABELS.sum}:提成`;
    // 静态区借用应用渲染（值列改成销售额求和），再把数据区数值格减半 → 与 Excel 的 SUM(销售额)/2 一致
    const approxSpec: PivotSpec = {
      name: "PivotTable1", source: { sheet: DATA_SHEET, ref: "A1:D121" }, host: { sheet: "透视表", cell: "A3" },
      filters: [], rows: [FIELD_NAMES[0]], cols: [],
      values: [{ field: FIELD_NAMES[3], agg: "sum", caption: zhBonus }],
      layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
    };
    const st0 = f5RenderStatic(approxSpec, f5Grid(rows));
    // st0.cells 是绝对坐标（Cell.ref = "B4" 形态；宿主 A3 → 表头行 3、标签列 1）
    const colNumberOf = (letters: string): number => {
      let n = 0;
      for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
      return n;
    };
    const cells: Cell[] = st0.cells.map((c) => {
      const m = c.ref.match(/^([A-Z]+)(\d+)$/);
      if (!m) return c;
      const col = colNumberOf(m[1]);
      const row = Number(m[2]);
      if (row >= 4 && col >= 2 && typeof c.v === "number") {
        return cell(col, row, Math.round((c.v / 2) * 100) / 100);
      }
      return c;
    });
    const plan: F5TablePlan = {
      name: "PivotTable1", cacheId: 1, ref: st0.ref, fields, sourceSheet: DATA_SHEET, sourceRef: "A1:D121",
      rowFields: [0],
      dataFields: [{ name: zhBonus, fld: 4, subtotal: "sum" }],
      calcFields: [{ name: "提成", formula: "SUM(销售额)/2" }],
      location: { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1 },
      recordsRows: recordsOf(fields, rows), staticCells: cells, dim: st0.dim, hostSheetName: "透视表",
    };
    files.push({ file: "f5/F5-calc-bad.xlsx", buf: buildWorkbook([{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]).then((z) => injectF5Pivots(z, [plan]).then(() => z.generateAsync({ type: "arraybuffer" }) as Promise<ArrayBuffer>)) });
  }

  mkdirSync(join(outDir, "f5"), { recursive: true });
  for (const f of files) {
    const buf = await f.buf;
    const p = join(outDir, f.file);
    writeFileSync(p, Buffer.from(buf));
    outFiles.push(p);
    console.log("fixture:", p);
  }
  return outFiles;
}

// ======================= F6 页字段选中项组（透视 v2 PV2-5） =======================
// 蓝本 §1.4 F6（页字段选中项）在 PV2-5 落地：F5 组的 page/page-selected 覆盖「无选中 / 单选」，
// 这里补多选编码（multipleItemSelectionAllowed="1" + 隐藏项）——探针 C2 钉死的语义
// （选中 = 共享项全集 − 隐藏项）的应用内刷新对拍样本；静态区照真实 Excel = 多选过滤后的值。

export async function buildF6Group(outDir: string): Promise<string[]> {
  const rows = buildOrderRows();
  const regionItems = firstAppearance(rows.map((r) => r.region));
  const productItems = firstAppearance(rows.map((r) => r.product));
  const quarterItems = firstAppearance(rows.map((r) => r.quarter));
  const zhSum = `${DATA_FIELD_LABELS.sum}:销售额`;
  const outFiles: string[] = [];
  const files: { file: string; buf: Promise<ArrayBuffer> }[] = [];
  const pageAllText = "(多项)";

  { // F6-page-multi：页字段多选（multipleItemSelectionAllowed + 隐藏一项）——PV2-5 起可刷新
    const fields: F5FieldPlan[] = [
      { name: FIELD_NAMES[0], kind: "s", items: regionItems },
      { name: FIELD_NAMES[1], kind: "s", items: productItems },
      { name: FIELD_NAMES[2], kind: "s", items: quarterItems },
      { name: FIELD_NAMES[3], kind: "n" },
    ];
    const hiddenIdx = quarterItems.indexOf("Q2");
    const visible = quarterItems.filter((_q, i) => i !== hiddenIdx);
    const spec: PivotSpec = {
      name: "PivotTable1", source: { sheet: DATA_SHEET, ref: "A1:D121" }, host: { sheet: "透视表", cell: "A3" },
      filters: [FIELD_NAMES[2]], rows: [FIELD_NAMES[1]], cols: [],
      values: [{ field: FIELD_NAMES[3], agg: "sum", caption: zhSum }],
      filterSelections: { [FIELD_NAMES[2]]: [...visible] },
      layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
    };
    const st = f5RenderStatic(spec, f5Grid(rows));
    const staticCells = [cell(1, 1, FIELD_NAMES[2]), cell(1, 2, pageAllText), ...st.cells];
    const plan: F5TablePlan = {
      name: "PivotTable1", cacheId: 1, ref: st.ref, fields, sourceSheet: DATA_SHEET, sourceRef: "A1:D121",
      rowFields: [1], pageFields: [{ fld: 2 }], pageFieldMulti: 2, hiddenItems: { 2: [hiddenIdx] },
      dataFields: [{ name: zhSum, fld: 3, subtotal: "sum" }],
      location: { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1, rowPageCount: 1, colPageCount: 1 },
      recordsRows: recordsOf(fields, rows), staticCells, dim: `A1:${st.dim.slice(3)}`, hostSheetName: "透视表",
    };
    files.push({ file: "f6/F6-page-multi.xlsx", buf: buildWorkbook([{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]).then((z) => injectF5Pivots(z, [plan]).then(() => z.generateAsync({ type: "arraybuffer" }) as Promise<ArrayBuffer>)) });
  }

  mkdirSync(join(outDir, "f6"), { recursive: true });
  for (const f of files) {
    const buf = await f.buf;
    const p = join(outDir, f.file);
    writeFileSync(p, Buffer.from(buf));
    outFiles.push(p);
    console.log("fixture:", p);
  }
  return outFiles;
}


// ---------- 夹具配置 ----------
export function singlePlans(rows: OrderRow[], opts: { rowField: "region" | "product"; page?: boolean; sentinel?: boolean; cacheId: number; name: string }): { plan: PivotPlan; spec: PivotXmlSpec; rows: OrderRow[] } {
  const render = renderSingle(rows, opts.rowField, !!opts.page, !!opts.sentinel);
  const rowIdx = opts.rowField === "region" ? 0 : 1;
  const fields = FIELD_NAMES;
  const spec: PivotXmlSpec = {
    name: opts.name,
    cacheId: opts.cacheId,
    ref: render.ref,
    fields,
    rowFields: [rowIdx],
    pageFields: opts.page ? [2] : undefined,
    dataFields: [{ name: dataFieldName("sum", fields[3]), fld: 3, subtotal: "sum" }],
  };
  const plan: PivotPlan = { hostSheetName: "透视表", ptXml: pivotTableXml(spec), cdXml: cacheDefinitionXml(fields, "A1:D121", DATA_SHEET), staticCells: render.cells, dim: render.dim };
  return { plan, spec, rows };
}

async function main() {
  const argv = process.argv.slice(2);
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const outDir = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : join(repoRoot, "public", "test-assets", "pivot");
  const rows = buildOrderRows();

  if (argv.includes("--emit-data")) {
    const p = argv[argv.indexOf("--emit-data") + 1];
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(rows), "utf8");
    console.log(`data rows: ${rows.length} -> ${p}`);
    return;
  }

  const rows2 = rows.map((r) => ({ ...r, amount: r.amount + 1000 }));
  const files: { file: string; buf: Promise<ArrayBuffer> }[] = [];

  { // F1 行=区域 值=求和 紧凑
    const { plan } = singlePlans(rows, { rowField: "region", cacheId: 1, name: "PivotTable1" });
    files.push({ file: "F1.xlsx", buf: buildFixture("F1", [plan], [{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]) });
  }
  { // F2 行=产品 页=季度 值=求和 紧凑
    const { plan } = singlePlans(rows, { rowField: "product", page: true, cacheId: 1, name: "PivotTable1" });
    files.push({ file: "F2.xlsx", buf: buildFixture("F2", [plan], [{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]) });
  }
  { // F3 行=区域+产品 列=季度 值=求和+计数 紧凑布局（照 Excel 样本：根 indent=0 outline=1 outlineData=1）
    const render = renderF3(rows, false);
    const spec: PivotXmlSpec = {
      name: "PivotTable1", cacheId: 1, ref: render.ref, fields: FIELD_NAMES, excelReal: true,
      sharedItemCount: [3, 4, 4, 0], // 区域 3 项、产品 4 项、季度 4 项
      location: { firstHeaderRow: 1, firstDataRow: 3, firstDataCol: 1 }, // 表头 3 行（角格行 + 季度行 + 求和/计数行）
      rowFields: [0, 1], colFields: [2], dataFields: [
        { name: dataFieldName("sum", FIELD_NAMES[3]), fld: 3, subtotal: "sum" },
        { name: dataFieldName("count", FIELD_NAMES[3]), fld: 3, subtotal: "count" },
      ],
    };
    const plan: PivotPlan = { hostSheetName: "透视表", ptXml: pivotTableXml(spec), cdXml: cacheDefinitionXml(FIELD_NAMES, "A1:D121", DATA_SHEET), staticCells: render.cells, dim: render.dim };
    files.push({ file: "F3.xlsx", buf: buildFixture("F3", [plan], [{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]) });
  }
  { // F4 两张透视表各用一张源表，两个缓存
    const mk = (hostName: string, cacheId: number, name: string, src: OrderRow[], srcSheet: string) => {
      const render = renderSingle(src, "region", false, false);
      const spec: PivotXmlSpec = {
        name, cacheId, ref: render.ref, fields: FIELD_NAMES, rowFields: [0],
        dataFields: [{ name: dataFieldName("sum", FIELD_NAMES[3]), fld: 3, subtotal: "sum" }],
      };
      return {
        plan: { hostSheetName: hostName, ptXml: pivotTableXml(spec), cdXml: cacheDefinitionXml(FIELD_NAMES, "A1:D121", srcSheet), staticCells: render.cells, dim: render.dim },
        spec,
      };
    };
    const a = mk("透视表1", 1, "PivotTable1", rows, DATA_SHEET + "1");
    const b = mk("透视表2", 2, "PivotTable2", rows2, DATA_SHEET + "2");
    files.push({
      file: "F4.xlsx",
      buf: buildFixture("F4", [a.plan, b.plan], [
        { name: DATA_SHEET + "1", rows }, { name: DATA_SHEET + "2", rows: rows2 },
        { name: "透视表1", rows: [] }, { name: "透视表2", rows: [] },
      ]),
    });
  }
  for (const [file, base] of [["F1s.xlsx", "F1"], ["F2s.xlsx", "F2"]] as const) { // 哨兵版 F1s/F2s
    const page = base === "F2";
    const { plan } = singlePlans(rows, { rowField: page ? "product" : "region", page, sentinel: true, cacheId: 1, name: "PivotTable1" });
    files.push({ file, buf: buildFixture(file, [plan], [{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]) });
  }
  { // F3s 哨兵版
    const render = renderF3(rows, true);
    const spec: PivotXmlSpec = {
      name: "PivotTable1", cacheId: 1, ref: render.ref, fields: FIELD_NAMES, excelReal: true,
      sharedItemCount: [3, 4, 4, 0],
      location: { firstHeaderRow: 1, firstDataRow: 3, firstDataCol: 1 },
      rowFields: [0, 1], colFields: [2], dataFields: [
        { name: dataFieldName("sum", FIELD_NAMES[3]), fld: 3, subtotal: "sum" },
        { name: dataFieldName("count", FIELD_NAMES[3]), fld: 3, subtotal: "count" },
      ],
    };
    const plan: PivotPlan = { hostSheetName: "透视表", ptXml: pivotTableXml(spec), cdXml: cacheDefinitionXml(FIELD_NAMES, "A1:D121", DATA_SHEET), staticCells: render.cells, dim: render.dim };
    files.push({ file: "F3s.xlsx", buf: buildFixture("F3s", [plan], [{ name: DATA_SHEET, rows }, { name: "透视表", rows: [] }]) });
  }

  mkdirSync(join(outDir, "current"), { recursive: true });
  mkdirSync(join(outDir, "reference"), { recursive: true });
  const manifest: string[] = [];
  for (const f of files) {
    const buf = await f.buf;
    const p = join(outDir, f.file);
    writeFileSync(p, Buffer.from(buf));
    manifest.push(p);
    console.log("fixture:", p);
  }

  // F5 真实样本组（PV2-2）：POI 形状的生成夹具（f5/ 子目录）
  manifest.push(...await buildF5Group(outDir));

  // F6 页字段选中项组（PV2-5）：多选编码（f6/ 子目录）
  manifest.push(...await buildF6Group(outDir));

  // 黄金参照拷贝（tests/fixtures/pivot/reference/ 入库；public 下仅运行副本）
  const refSrc = join(repoRoot, "tests", "fixtures", "pivot", "reference");
  if (existsSync(refSrc)) {
    for (const f of readdirSync(refSrc)) {
      if (!f.endsWith(".xlsx")) continue;
      copyFileSync(join(refSrc, f), join(outDir, "reference", f));
      manifest.push(join(outDir, "reference", f));
      console.log("reference copy:", join(outDir, "reference", f));
    }
  } else {
    console.log(`note: ${refSrc} 不存在，跳过黄金参照拷贝`);
  }

  // 现状链路另存产物（C0 基线）：不改任何产品代码，走 xlsxToSnapshot → snapshotToXlsx
  for (const name of ["F1.xlsx", "F3.xlsx", "F4.xlsx"]) {
    const { readFileSync } = await import("fs");
    const buf = readFileSync(join(outDir, name));
    const abuf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    const snap = await xlsxToSnapshot(abuf);
    const out = await snapshotToXlsx(snap);
    const p = join(outDir, "current", name.replace(".xlsx", "-current.xlsx"));
    writeFileSync(p, Buffer.from(out));
    manifest.push(p);
    console.log("current-chain:", p, "pivots:", (snap as any)?.__pivots?.count);
  }

  console.log(`\n共 ${manifest.length} 个文件 -> ${outDir}`);
}

// 直接执行时才跑 main；被测试脚本 import 时不产生副作用（PA-1 起 test-pivot.ts 复用夹具构造）
const isDirectRun = (() => {
  try {
    return !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch { return false; }
})();
if (isDirectRun) main().catch((e) => { console.error(e); process.exit(1); });
