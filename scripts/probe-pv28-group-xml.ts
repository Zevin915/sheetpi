// 透视 v2 PV2-8a 探针（注入侧）：手写最小分组 XML（fieldGroup + groupItems）注入夹具，
// 过整包校验（checkPivotPackage），并落盘产物给 openpyxl 对拍脚本（temp/pv28a/，脚本 scripts/probe-pv28-openpyxl.py）。
// 用法：pnpm exec tsx scripts/probe-pv28-group-xml.ts
//
// 三个场景（蓝本 §7.8 8a 闸门；形状按 openpyxl 基准 scripts 侧产物对齐——「另一套实现」的写法）：
//   1 数值等距分组：追加 cacheField（名「字段2」）+ <fieldGroup par=自身下标 base=源字段下标>
//     + <rangePr autoStart autoEnd groupBy="range" startNum endNum groupInterval>
//     + <groupItems> 数值桶用 <s> 文本（含 <start / >end 边界桶）；
//   2 日期按月分组：rangePr groupBy="months" + startDate/endDate + groupInterval="1"，groupItems 用 <d>（桶首日）；
//   3 日期按季分组：groupBy="quarters"，groupItems <d>（每季首日）。
// 注入点：pivotCacheDefinition 追加 cacheField + pivotTable 的 pivotFields（追加轴字段、基字段摘轴）/ rowFields / location ref。
// 数据全部为脚本自造通用假数据（含 <0 与 >10000 越界样本、跨月/跨季日期），无真实业务数据。
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseCacheDefinitionDetail } from "../src/pivot/parse";
import { checkPivotPackage } from "../src/pivot/packageCheck";
import { attachPivotPackage, type PivotWriteOptions } from "../src/pivot/xml";
import type { PivotGrid, PivotSpec } from "../pivot/model";

const ab = (buf: Buffer): ArrayBuffer => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
const partText = async (zip: JSZip, path: string): Promise<string> =>
  (await zip.file(path)?.async("string")) ?? "";

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${msg}`);
  }
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = process.env.PV28_OUT ? resolve(process.env.PV28_OUT) : join(repoRoot, "temp", "pv28a");

// ---------- 注入工具 ----------

/** 把 <pivotFields count="N"> 的内容拆成顶层 pivotField 元素清单 */
function splitPivotFields(xml: string): { count: number; items: string[] } {
  const m = xml.match(/<pivotFields count="(\d+)">([\s\S]*?)<\/pivotFields>/);
  if (!m) throw new Error("pivotTable XML 缺 <pivotFields>");
  const items: string[] = [];
  const rx = /<pivotField\b[^>]*\/>|<pivotField\b[^>]*>[\s\S]*?<\/pivotField>/g;
  for (const pm of m[2].matchAll(rx)) items.push(pm[0]);
  if (items.length !== Number(m[1])) throw new Error(`pivotFields count=${m[1]} 与元素数 ${items.length} 不符`);
  return { count: Number(m[1]), items };
}

/** 追加 cacheField：fieldGroup（par=追加下标、base=源下标）+ rangePr + groupItems */
function groupedCacheField(
  name: string,
  sharedItemsXml: string,
  par: number,
  base: number,
  rangePrAttrs: string,
  groupItemsXml: string,
): string {
  return (
    `<cacheField name="${name}" numFmtId="0"><sharedItems ${sharedItemsXml}/>` +
    `<fieldGroup par="${par}" base="${base}">` +
    `<rangePr autoStart="1" autoEnd="1" ${rangePrAttrs}/>` +
    `<groupItems count="...">${groupItemsXml}</groupItems>` +
    `</fieldGroup></cacheField>`
  );
}

interface GroupPlan {
  label: string;
  fileBase: string;
  grid: PivotGrid;
  spec: PivotSpec;
  /** 源字段下标（base） */
  baseFld: number;
  /** 追加字段名 */
  groupedName: string;
  /** 追加字段 sharedItems 属性串（对齐 openpyxl 基准形状） */
  groupedSharedItems: string;
  /** rangePr 属性串（不含 autoStart/autoEnd，那里固定 1） */
  rangePrAttrs: string;
  /** 桶标签（与 8b/8c 的 grouping.ts 同规则） */
  bins: string[];
  /** groupItems XML（数值 <s> / 日期 <d>） */
  groupItemsXml: string;
  writeOptions: PivotWriteOptions;
}

async function runScenario(plan: GroupPlan): Promise<void> {
  console.log(`\n===== ${plan.label} =====`);
  // 1) ExcelJS 建簿（真实数据格 + 宿主占位表）——与保存链路同起点
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(plan.spec.source.sheet);
  plan.grid.forEach((row, r) => {
    const cells = row.map((v) => (v === null || v === undefined ? "" : v));
    ws.addRow(cells.length ? cells : [""]);
  });
  // 日期列：真实日期格 + 数字格式（8c 类型化源网格的判定依据）
  if (plan.fileBase !== "sheetpi-group-numeric") {
    const dateCol = plan.baseFld + 1;
    for (let r = 2; r <= plan.grid.length; r++) {
      ws.getCell(r, dateCol).numFmt = "yyyy-mm-dd";
    }
  }
  wb.addWorksheet(plan.spec.host.sheet);
  const zip = await JSZip.loadAsync(ab(await wb.xlsx.writeBuffer()));

  // 2) 基表写出（与产品保存链路同一条 attachPivotPackage；分组是其后的一次「注入」）
  const res = await attachPivotPackage(zip, plan.spec, plan.grid, plan.writeOptions);

  // 3) 注入手写分组 XML
  const cdPath = res.cacheDefinitionPath;
  const ptPath = res.pivotTablePath;
  const nFields = res.parts.fields.length;
  const groupedIdx = nFields; // 追加字段下标 = 源字段数
  let cd = await partText(zip, cdPath);
  if (!cd.includes(`<cacheFields count="${nFields}">`)) throw new Error(`cacheFields count 不是 ${nFields}`);
  const gf = groupedCacheField(plan.groupedName, plan.groupedSharedItems, groupedIdx, plan.baseFld, plan.rangePrAttrs, plan.groupItemsXml)
    .replace(`<groupItems count="...">`, `<groupItems count="${plan.bins.length}">`);
  cd = cd.replace(`<cacheFields count="${nFields}">`, `<cacheFields count="${nFields + 1}">`);
  cd = cd.replace(`</cacheFields>`, `${gf}</cacheFields>`);
  zip.file(cdPath, cd);

  let pt = await partText(zip, ptPath);
  const { items: pivotFields } = splitPivotFields(pt);
  // 基字段（axisRow + 可选 dataField + items）→ 只剩 dataField（分组后源字段退到数据/非轴）
  const basePf = pivotFields[plan.baseFld];
  const dataAttr = /dataField="1"/.test(basePf) ? `<pivotField dataField="1" showAll="0"/>` : `<pivotField showAll="0"/>`;
  pivotFields[plan.baseFld] = dataAttr;
  // 追加轴字段：<items> = 每个桶一个 <item x> + t="default" 收尾（与既有 itemsXml 同款形状）
  const itemsXml =
    `<items count="${plan.bins.length + 1}">` +
    plan.bins.map((_, i) => `<item x="${i}"/>`).join("") +
    `<item t="default"/></items>`;
  pivotFields[groupedIdx] = `<pivotField axis="axisRow" showAll="0">${itemsXml}</pivotField>`;
  pt = pt.replace(
    /<pivotFields count="\d+">[\s\S]*?<\/pivotFields>/,
    `<pivotFields count="${pivotFields.length}">${pivotFields.join("")}</pivotFields>`,
  );
  pt = pt.replace(/<rowFields count="1"><field x="\d+"\/><\/rowFields>/, `<rowFields count="1"><field x="${groupedIdx}"/></rowFields>`);
  // location ref 按桶数修正（基表是按源字段项数估的）
  const totalRows = 1 + plan.bins.length + 1; // 表头 1 + 桶 + 总计
  const col = plan.spec.host.cell.replace(/\d+$/, "");
  const newRef = `${col}3:B${2 + totalRows}`;
  pt = pt.replace(/<location ref="[^"]+"/, `<location ref="${newRef}"`);
  zip.file(ptPath, pt);

  // 4) 整包校验（8a 闸门）
  const errors = await checkPivotPackage(zip);
  assert(errors.length === 0, `${plan.label}: checkPivotPackage 零错误${errors.length ? `：${errors.join("；")}` : ""}`);

  // 5) 我们的解析器按「另一套实现读取」的语义读分组（判定表只读的依据）
  const detail = parseCacheDefinitionDetail(cd);
  const g = detail.fields[plan.baseFld];
  const gfDetail = detail.fields[groupedIdx];
  assert(!!gfDetail?.grouped, `${plan.label}: 追加字段被解析为 grouped`);
  assert(g?.grouped !== true, `${plan.label}: 基字段不判 grouped（fieldGroup 在追加字段上）`);
  console.log(`   parse: fields=${detail.fields.length}, grouped@${groupedIdx} kind=${gfDetail?.groupKind} groupBy=${gfDetail?.groupBy} interval=${gfDetail?.groupInterval}`);

  // 6) 落盘给 openpyxl 对拍
  mkdirSync(outDir, { recursive: true });
  const buf = await zip.generateAsync({ type: "arraybuffer" });
  const out = join(outDir, `${plan.fileBase}.xlsx`);
  writeFileSync(out, Buffer.from(buf));
  console.log(`   artifact: ${out}`);

  // 7) 打印注入的 fieldGroup 片段（报告证据）
  const fgSnippet = gf.match(/<fieldGroup[\s\S]*<\/fieldGroup>/)?.[0] ?? "";
  console.log(`   injected cacheField[${groupedIdx}] ${plan.groupedName}: ${fgSnippet.slice(0, 400)}${fgSnippet.length > 400 ? "…" : ""}`);
  const pfSnippet = pivotFields[groupedIdx];
  console.log(`   injected pivotField[${groupedIdx}]: ${pfSnippet}`);
}

// ---------- 场景 1：数值等距分组（含越界样本 -150 / 10500） ----------
const numValues = [250, 1300, 2700, 4100, 5600, 7000, 8500, 9900, -150, 10500];
const numBins = ["<0", ...Array.from({ length: 10 }, (_, k) => `${k * 1000}-${(k + 1) * 1000}`), ">10000"];
const numericPlan: GroupPlan = {
  label: "数值等距分组（rangePr groupBy=range + groupItems <s>）",
  fileBase: "sheetpi-group-numeric",
  grid: [
    ["区域", "销售额", "数量"],
    ...numValues.map((v, i) => [i % 2 === 0 ? "东区" : "西区", v, (i + 1) * 10]),
  ],
  // 基表：行=销售额、值=计数（分组注入前先按既有写出器落一张基表，注入时把轴换到追加字段）
  spec: {
    name: "PivotTable1",
    source: { sheet: "明细", ref: "A1:C11" },
    host: { sheet: "透视表", cell: "A3" },
    filters: [], rows: ["销售额"], cols: [],
    values: [{ field: "销售额", agg: "count", caption: "计数项:销售额" }],
    layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
  },
  baseFld: 1,
  groupedName: "销售额2",
  groupedSharedItems: `count="0" containsInteger="1" containsNumber="1" containsSemiMixedTypes="0" containsString="0"`,
  rangePrAttrs: `groupBy="range" startNum="0" endNum="10000" groupInterval="1000"`,
  bins: numBins,
  groupItemsXml: numBins.map((b) => `<s v="${b.replace("<", "&lt;").replace(">", "&gt;")}"/>`).join(""),
  writeOptions: { refreshOnLoad: true },
};

// ---------- 场景 2/3：日期按月 / 按季分组 ----------
const dateData: { date: string; qty: number }[] = [
  { date: "2026-01-05", qty: 100 },
  { date: "2026-01-20", qty: 200 },
  { date: "2026-02-11", qty: 300 },
  { date: "2026-03-02", qty: 400 },
  { date: "2026-03-31", qty: 500 },
  { date: "2026-04-18", qty: 600 },
];
const monthBins = ["2026-01-01T00:00:00", "2026-02-01T00:00:00", "2026-03-01T00:00:00", "2026-04-01T00:00:00"];
const quarterBins = ["2026-01-01T00:00:00", "2026-04-01T00:00:00"];
const dateGrid: PivotGrid = [
  ["日期", "数量"],
  ...dateData.map((d) => [d.date, d.qty]),
];
const dateSpec: PivotSpec = {
  name: "PivotTable1",
  source: { sheet: "明细", ref: "A1:B7" },
  host: { sheet: "透视表", cell: "A3" },
  filters: [], rows: ["日期"], cols: [],
  values: [{ field: "数量", agg: "sum", caption: "求和项:数量" }],
  layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
};

const monthsPlan: GroupPlan = {
  label: "日期按月分组（rangePr groupBy=months + groupItems <d>）",
  fileBase: "sheetpi-group-months",
  grid: dateGrid,
  spec: dateSpec,
  baseFld: 0,
  groupedName: "日期2",
  groupedSharedItems: `count="0" containsNumber="1" containsSemiMixedTypes="0" containsString="0"`,
  rangePrAttrs: `groupBy="months" startDate="2026-01-01T00:00:00" endDate="2026-04-18T00:00:00" groupInterval="1"`,
  bins: monthBins,
  groupItemsXml: monthBins.map((b) => `<d v="${b}"/>`).join(""),
  writeOptions: { refreshOnLoad: true },
};

const quartersPlan: GroupPlan = {
  label: "日期按季分组（rangePr groupBy=quarters + groupItems <d>）",
  fileBase: "sheetpi-group-quarters",
  grid: dateGrid,
  spec: dateSpec,
  baseFld: 0,
  groupedName: "日期2",
  groupedSharedItems: `count="0" containsNumber="1" containsSemiMixedTypes="0" containsString="0"`,
  rangePrAttrs: `groupBy="quarters" startDate="2026-01-01T00:00:00" endDate="2026-04-18T00:00:00" groupInterval="1"`,
  bins: quarterBins,
  groupItemsXml: quarterBins.map((b) => `<d v="${b}"/>`).join(""),
  writeOptions: { refreshOnLoad: true },
};

await runScenario(numericPlan);
await runScenario(monthsPlan);
await runScenario(quartersPlan);
console.log(`\n产物目录：${outDir}（供 scripts/probe-pv28-openpyxl.py 对拍）`);
