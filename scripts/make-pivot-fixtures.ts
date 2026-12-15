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
