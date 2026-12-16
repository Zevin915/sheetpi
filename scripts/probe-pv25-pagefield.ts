// 透视 v2 PV2-5 探针：pageField@item + multipleItemSelectionAllowed 的选中项语义（蓝本 §7.5 开工探针，§12 R14）
// 用法：pnpm exec tsx scripts/probe-pv25-pagefield.ts
// 前置：先跑 pnpm exec tsx scripts/make-pivot-fixtures.ts 生成 public/test-assets/pivot/ 夹具。
//
// 要钉死的两个语义（蓝本 §5.4 实现约束 1/2）：
//   A. pageField@item 指向哪一层下标？——ECMA-376 口径：指向该字段 pivotField <items> 列表里的
//      位置，再经 <item@x> 才到 pivotCacheDefinition sharedItems 的下标（两层间接）。项表恒等序时
//      两层恰好相等；自定义项序下不相等。用真实存盘文件（POI 样本 / F5 夹具）+ 手写乱序 XML 对拍。
//   B. 多选编码（pivotField@multipleItemSelectionAllowed="1" + <item h="1">）的选中集合 = 共享项
//      全集 − 隐藏项（h="1" 的项，同样经 <item@x> 两层间接）。用 POI 样本 Tabelle2 实测。
//
// 结论写进 docs/pv2-report.md 的 PV2-5 节；只读仓内文件与夹具，不改产品代码。
import JSZip from "jszip";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { xlsxToSnapshot } from "../src/convert";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const b64decode = (b64: string): string => Buffer.from(b64, "base64").toString("utf8");

let pass = 0;
let fail = 0;
const check = (ok: boolean, label: string): void => {
  if (ok) { pass++; console.log(`  ok  ${label}`); }
  else { fail++; console.log(`FAIL  ${label}`); }
};

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([A-Za-z0-9:_.-]+)="([^"]*)"/g)) out[m[1]] = m[2];
  return out;
}
function tagBlock(xml: string, tag: string): string | null {
  return xml.match(new RegExp(`<${tag}\\b[^>]*\\/>|<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`))?.[0] ?? null;
}
function xmlUnescape(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

/** 解析 pivotTableDefinition：页字段（fld/item）、pivotField <items>（x 序列 + h 标志）、multipleItemSelectionAllowed */
function parseTable(xml: string): {
  pageFields: { fld: number; item: number | null }[];
  pivotFields: { index: number; axis?: string; multi: boolean; itemsX: number[]; itemsHidden: boolean[] }[];
} {
  const root = tagBlock(xml, "pivotTableDefinition") ?? xml;
  const pivotFieldsBlock = tagBlock(root, "pivotFields") ?? "";
  const pivotFields: ReturnType<typeof parseTable>["pivotFields"] = [];
  const fieldBlocks = pivotFieldsBlock.match(/<pivotField\b[^>]*\/>|<pivotField\b[^>]*>[\s\S]*?<\/pivotField>/g) ?? [];
  fieldBlocks.forEach((block, index) => {
    const a = attrs(block.match(/^<pivotField\b[^>]*>/)?.[0] ?? "");
    const itemsBlock = tagBlock(block, "items");
    const itemsX: number[] = [];
    const itemsHidden: boolean[] = [];
    if (itemsBlock) {
      for (const m of itemsBlock.matchAll(/<item\b[^>]*?\/?>/g)) {
        const ia = attrs(m[0]);
        if (ia.x === undefined) continue;
        itemsX.push(parseInt(ia.x, 10));
        itemsHidden.push(ia.h === "1" || ia.h === "true");
      }
    }
    pivotFields.push({
      index,
      axis: a.axis,
      multi: a.multipleItemSelectionAllowed === "1" || a.multipleItemSelectionAllowed === "true",
      itemsX,
      itemsHidden,
    });
  });
  const pageFieldsBlock = tagBlock(root, "pageFields") ?? "";
  const pageFields = (pageFieldsBlock.match(/<pageField\b[^>]*?\/?>/g) ?? []).map((t) => {
    const a = attrs(t);
    return { fld: parseInt(a.fld, 10), item: a.item !== undefined ? parseInt(a.item, 10) : null };
  });
  return { pageFields, pivotFields };
}

/** 解析 pivotCacheDefinition：每个 cacheField 的 sharedItems 值清单（s/n/b/e/d 取 v；m 无值） */
function parseSharedItems(xml: string): { name: string; items: { kind: string; value?: string }[] }[] {
  const out: { name: string; items: { kind: string; value?: string }[] }[] = [];
  for (const m of xml.matchAll(/<cacheField\b[^>]*\/>|<cacheField\b[^>]*>[\s\S]*?<\/cacheField>/g)) {
    const block = m[0];
    const name = xmlUnescape(attrs(block.match(/^<cacheField\b[^>]*>/)?.[0] ?? "").name ?? "");
    const siBlock = tagBlock(block, "sharedItems");
    const items: { kind: string; value?: string }[] = [];
    if (siBlock) {
      for (const im of siBlock.matchAll(/<(s|n|b|e|m|d)\b([^>]*?)\/>/g)) {
        const v = attrs(`<x ${im[2]}>`).v;
        items.push(v !== undefined ? { kind: im[1], value: xmlUnescape(v) } : { kind: im[1] });
      }
    }
    out.push({ name, items });
  }
  return out;
}

/** 两层间接解析（探针自己的实现，实现阶段照此落产品代码）：
 *  pageField@item → pivotField.items[@item] 的 x → sharedItems[x] 的标签；
 *  多选：隐藏集 = items 里 h="1" 的 x 集合，可见 = 全集 − 隐藏。 */
function resolveSelection(
  table: ReturnType<typeof parseTable>,
  cache: ReturnType<typeof parseSharedItems>,
  pageIdx: number,
  blankLabel = "(空白)",
): { kind: "none" | "single" | "multi"; labels?: string[]; singleLabel?: string; error?: string } {
  const pf = table.pageFields[pageIdx];
  if (!pf) return { kind: "none", error: "no pageField" };
  const field = cache[pf.fld];
  if (!field) return { kind: "none", error: `cacheField ${pf.fld} missing` };
  const pfi = table.pivotFields[pf.fld];
  const labelAt = (sharedIdx: number): string | undefined => {
    const it = field.items[sharedIdx];
    if (!it) return undefined;
    if (it.kind === "m") return blankLabel;
    if (it.kind === "b") return (it.value ?? "").toLowerCase() === "true" ? "TRUE" : "FALSE";
    return it.value;
  };
  const xAtPos = (pos: number): number | undefined => (pfi && pfi.itemsX.length > 0 ? pfi.itemsX[pos] : pos);
  if (pf.item !== null) {
    const x = xAtPos(pf.item);
    if (x === undefined) return { kind: "none", error: `item ${pf.item} 越界（items 共 ${pfi?.itemsX.length ?? 0}）` };
    const label = labelAt(x);
    if (label === undefined) return { kind: "none", error: `共享项下标 ${x} 越界` };
    return { kind: "single", singleLabel: label };
  }
  if (pfi?.multi) {
    if (field.items.length === 0) return { kind: "none", error: "多选但 sharedItems 为空占位" };
    const hidden = new Set<number>();
    (pfi.itemsX ?? []).forEach((x, pos) => { if (pfi.itemsHidden[pos]) hidden.add(x); });
    const labels: string[] = [];
    field.items.forEach((_it, sharedIdx) => { if (!hidden.has(sharedIdx)) labels.push(labelAt(sharedIdx)!); });
    return { kind: "multi", labels };
  }
  return { kind: "none" };
}

async function loadParts(path: string): Promise<{ hostSheetCells: Map<string, string>; table: ReturnType<typeof parseTable>; cache: ReturnType<typeof parseSharedItems>; tableXml: string }> {
  const buf = readFileSync(path);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const snap: any = await xlsxToSnapshot(ab);
  const zip = await JSZip.loadAsync(ab);
  const ptNames = Object.keys(zip.files).filter((n) => /^xl\/pivotTables\/pivotTable\d+\.xml$/.test(n)).sort();
  const cdNames = Object.keys(zip.files).filter((n) => /^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/.test(n)).sort();
  const tableXml = await zip.file(ptNames[ptNames.length - 1])!.async("string");
  const cacheXml = await zip.file(cdNames[0])!.async("string");
  const cells = new Map<string, string>();
  const sheets = Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets);
  const host = sheets.find((s: any) => s.name === "透视表") ?? sheets[0] as any;
  const cd = host?.cellData ?? {};
  for (const [r, row] of Object.entries(cd) as [string, any][]) {
    for (const [c, cell] of Object.entries(row) as [string, any][]) {
      if (cell && cell.v !== undefined && cell.v !== null) cells.set(`${Number(c) + 1},${Number(r) + 1}`, String(cell.v));
    }
  }
  return { hostSheetCells: cells, table: parseTable(tableXml), cache: parseSharedItems(cacheXml), tableXml };
}

async function main(): Promise<void> {
  console.log("== PV2-5 探针：pageField@item / multipleItemSelectionAllowed 语义 ==");
  const assetDir = join(repoRoot, "public", "test-assets", "pivot");

  // ---- A. F5-page-selected：单选 @item（恒等项表）→ 两层间接 = Q1，且与静态区页字段值格一致 ----
  //  （F5 组沿用 v1 F2 的竖排占位 A1=字段名 / A2=值；真实 Excel/WPS 是横排 A1/B1——D 节版式证据）
  {
    const p = join(assetDir, "f5", "F5-page-selected.xlsx");
    const { hostSheetCells, table, cache } = await loadParts(p);
    const pf = table.pageFields[0];
    check(pf?.item !== null && pf?.item !== undefined, `A1 F5-page-selected：pageField@item 存在（fld=${pf?.fld} item=${pf?.item}）`);
    const sel = resolveSelection(table, cache, 0);
    check(sel.kind === "single" && sel.singleLabel === "Q1", `A2 两层间接解析 = Q1（got ${sel.singleLabel ?? JSON.stringify(sel)}）`);
    check(hostSheetCells.get("1,2") === "Q1", `A3 静态区页字段值格 A2 与解析一致（got ${hostSheetCells.get("1,2")}）`);
    const quarter = cache.find((f) => f.name === "季度");
    check(quarter !== undefined && pf?.item === quarter!.items.findIndex((it) => it.value === "Q1"),
      `A4 恒等项表下 @item == 共享项下标（item=${pf?.item}，shared idx=${quarter?.items.findIndex((it) => it.value === "Q1")}）`);
  }

  // ---- B. F5-page：无 item、无多选、无隐藏 → 选中 = 全部（none） ----
  {
    const { table, cache } = await loadParts(join(assetDir, "f5", "F5-page.xlsx"));
    const sel = resolveSelection(table, cache, 0);
    check(sel.kind === "none" && !sel.error, `B1 F5-page：无选中项解析为 none（got ${sel.kind}${sel.error ? `/${sel.error}` : ""}）`);
  }

  // ---- C. POI 真实样本：两张透视表 —— 一张行/列字段各筛掉一项（标签筛选编码）；一张行+页多选 ----
  //   多选：pivotField@multipleItemSelectionAllowed="1" + <item h="1"> 隐藏项、pageField 无 @item，
  //   选中集合 = 共享项全集 − 隐藏项；页字段行横排 A1=字段名、B1=「(Mehrere Elemente)」（多项指示符）
  {
    const buf = readFileSync(join(assetDir, "reference", "ExcelPivotTableSample-apache-poi.xlsx"));
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    const snap: any = await xlsxToSnapshot(ab);
    const zip = await JSZip.loadAsync(ab);
    const ptNames = Object.keys(zip.files).filter((n) => /^xl\/pivotTables\/pivotTable\d+\.xml$/.test(n)).sort();
    const cdNames = Object.keys(zip.files).filter((n) => /^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/.test(n)).sort();
    // 宿主表名从快照的透视元数据对齐（表 1 = 行+列在 Tabelle1；表 2 = 行+页多选在 Tabelle3）
    for (let i = 0; i < ptNames.length; i++) {
      const tableXml = await zip.file(ptNames[i])!.async("string");
      const cacheXml = await zip.file(cdNames[Math.min(i, cdNames.length - 1)])!.async("string");
      const table = parseTable(tableXml);
      const cache = parseSharedItems(cacheXml);
      const hasPage = table.pageFields.length > 0;
      const pagePfi = hasPage ? table.pivotFields[table.pageFields[0].fld] : undefined;
      if (hasPage) {
        const fld = table.pageFields[0].fld;
        check(pagePfi?.multi === true, `C${i + 1} POI 页字段 pivotField@multipleItemSelectionAllowed=1（got ${pagePfi?.multi}）`);
        check(table.pageFields[0].item === null, `C${i + 1} POI 多选 pageField 不带 @item（got ${table.pageFields[0].item}）`);
        const hiddenCnt = pagePfi?.itemsHidden.filter(Boolean).length ?? 0;
        check(hiddenCnt > 0, `C${i + 1} POI 页字段隐藏项 h="1" × ${hiddenCnt}`);
        const sel = resolveSelection(table, cache, 0);
        const total = cache[fld]?.items.length ?? -1;
        check(sel.kind === "multi" && (sel.labels?.length ?? 0) === total - hiddenCnt,
          `C${i + 1} 多选解析：可见 ${sel.labels?.length}/${total}（全集−隐藏）labels=${JSON.stringify(sel.labels)}`);
        // 页字段行横排：宿主 Tabelle3 的 A1=Field3、B1=多项指示符
        const sheets = Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets);
        const t3 = sheets.find((s: any) => s.name === "Tabelle3") as any;
        const a1 = t3?.cellData?.["0"]?.["0"]?.v;
        const b1 = t3?.cellData?.["0"]?.["1"]?.v;
        check(String(a1 ?? "") === "Field3" && String(b1 ?? "").includes("Elemente"),
          `C${i + 1} 页字段行横排（A1=${a1} B1=${b1}），第 2 行空、ref 从第 3 行起`);
      } else {
        // 行+列表：h="1" 全在行/列轴上（标签筛选编码，非页字段）——证明两种编码可按 axis+flag 区分
        const hiddenAxes = table.pivotFields.filter((f) => f.itemsHidden.some(Boolean)).map((f) => f.axis);
        check(hiddenAxes.length > 0 && hiddenAxes.every((a) => a !== "axisPage"),
          `C${i + 1} POI 行+列表的 h="1" 全在非页字段轴上（${JSON.stringify(hiddenAxes)}）→ 标签筛选编码`);
      }
    }
  }

  // ---- D. 手写乱序项表：@item 走 <items> 位置下标（两层间接），不是共享项直下标 ----
  {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="t" cacheId="1" dataCaption="值">
  <location ref="A3:B6" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"/>
  <pivotFields count="3">
    <pivotField showAll="0"/>
    <pivotField axis="axisRow" showAll="0"><items count="3"><item x="0"/><item t="default"/></items></pivotField>
    <pivotField axis="axisPage" showAll="0"><items count="4"><item x="2"/><item x="0"/><item x="1"/><item t="default"/></items></pivotField>
  </pivotFields>
  <rowFields count="1"><field x="1"/></rowFields>
  <rowItems count="1"><i><x/></i></rowItems>
  <colItems count="1"><i/></colItems>
  <pageFields count="1"><pageField fld="2" hier="-1"/></pageFields>
  <dataFields count="1"><dataField name="v" fld="0" subtotal="sum" baseField="0" baseItem="0"/></dataFields>
</pivotTableDefinition>`;
    const cacheXml = `<?xml version="1.0" encoding="UTF-8"?>
<pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" saveData="1">
  <cacheSource type="worksheet"><worksheetSource ref="A1:C5" sheet="s"/></cacheSource>
  <cacheFields count="3">
    <cacheField name="v" numFmtId="0"><sharedItems containsSemiMixedTypes="0" containsString="0" containsNumber="1" count="0"/></cacheField>
    <cacheField name="r" numFmtId="0"><sharedItems count="2"><s v="甲"/><s v="乙"/></sharedItems></cacheField>
    <cacheField name="p" numFmtId="0"><sharedItems count="3"><s v="Q0"/><s v="Q1"/><s v="Q2"/></sharedItems></cacheField>
  </cacheFields>
</pivotCacheDefinition>`;
    const table = parseTable(xml);
    const cache = parseSharedItems(cacheXml);
    // 手写 @item 逐位对拍：位置 0 → x=2 → Q2；位置 1 → x=0 → Q0；位置 2 → x=1 → Q1
    const expect: [number, string][] = [[0, "Q2"], [1, "Q0"], [2, "Q1"]];
    let allOk = true;
    const gotAll: string[] = [];
    for (const [pos, want] of expect) {
      table.pageFields = [{ fld: 2, item: pos }];
      const sel = resolveSelection(table, cache, 0);
      gotAll.push(`${pos}→${sel.singleLabel}`);
      if (!(sel.kind === "single" && sel.singleLabel === want)) allOk = false;
    }
    check(allOk, `D1 乱序项表两层间接（${gotAll.join(" ")}；直接下标会得到 Q0/Q1/Q2，全部不符）`);
  }

  // ---- E. 布尔共享项的标签归一（b 项 XML 值小写 true/false，界面/引擎标签为 TRUE/FALSE）----
  {
    const cacheXml = `<?xml version="1.0" encoding="UTF-8"?>
<pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" saveData="1">
  <cacheSource type="worksheet"><worksheetSource ref="A1:B4" sheet="s"/></cacheSource>
  <cacheFields count="2">
    <cacheField name="v" numFmtId="0"><sharedItems count="0"/></cacheField>
    <cacheField name="f" numFmtId="0"><sharedItems count="2"><b v="true"/><b v="false"/></sharedItems></cacheField>
  </cacheFields>
</pivotCacheDefinition>`;
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="t" cacheId="1" dataCaption="值">
  <location ref="A3:B6" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"/>
  <pivotFields count="2">
    <pivotField dataField="1" showAll="0"/>
    <pivotField axis="axisPage" showAll="0"><items count="3"><item x="0"/><item x="1"/><item t="default"/></items></pivotField>
  </pivotFields>
  <rowItems count="1"><i><x/></i></rowItems>
  <colItems count="1"><i/></colItems>
  <pageFields count="1"><pageField fld="1" item="0"/></pageFields>
  <dataFields count="1"><dataField name="v" fld="0" subtotal="sum" baseField="0" baseItem="0"/></dataFields>
</pivotTableDefinition>`;
    const sel = resolveSelection(parseTable(xml), parseSharedItems(cacheXml), 0);
    check(sel.kind === "single" && sel.singleLabel === "TRUE", `E1 布尔项标签归一 TRUE（got ${sel.singleLabel}）`);
  }

  console.log(`\n探针结果：${pass} ok / ${fail} FAIL`);
  if (fail > 0) process.exitCode = 1;
}

void main();
