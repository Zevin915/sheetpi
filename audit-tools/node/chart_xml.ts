// 打印 SheetPi 新建图表时生成的 chart XML 片段，并（可选）与一份样例图表对比元素出现顺序。
// 合规性判定请用 schema/validate_xlsx.py（对整个 xlsx 做架构校验），本脚本只负责“看”。
// 运行（sheetpi 目录下）：pnpm tsx audit-tools/node/chart_xml.ts [样例.xlsx]
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { buildChartXml } from "../../src/chartWrite";

const base: any = {
  id: "c1", sheetId: "sheet1", sheetName: "数据", title: "新建柱图", kind: "bar", horizontal: false, grouping: "clustered",
  series: [{ name: "收入", categories: ["1月", "2月"], values: [100, 120], type: "bar" }],
  anchor: { col: 5, row: 6, width: 480, height: 300 }, source: "created",
  range: { startRow: 0, startCol: 0, endRow: 2, endCol: 1, headerRow: true, headerCol: true, dataStartRow: 1, dataStartCol: 1, categoriesCol: 0, valueCols: [1] },
};
const pretty = (s: string) => s.replace(/></g, ">\n<");
const grab = (xml: string, tag: string) => xml.match(new RegExp(`<(?:[a-z0-9]+:)?${tag}[\\s>][\\s\\S]*?</(?:[a-z0-9]+:)?${tag}>`))?.[0] ?? "(无)";
const order = (block: string) => {
  const seen: string[] = [];
  for (const m of block.matchAll(/<(?:[a-z0-9]+:)?([A-Za-z]+)[\s>/]/g)) if (!seen.includes(m[1])) seen.push(m[1]);
  return seen.join(" > ");
};

const xml = buildChartXml(base);
for (const tag of ["ser", "catAx", "valAx"]) console.log(`=== SheetPi 新建柱图：<c:${tag}> ===\n${pretty(grab(xml, tag))}\n`);
console.log(`=== 开启数据标签后的 <c:dLbls> ===\n${pretty(grab(buildChartXml({ ...base, style: { dataLabels: true, dataLabelPosition: "top" } }), "dLbls"))}\n`);

const sample = process.argv[2];
if (sample) {
  const b = readFileSync(sample);
  const zip = await JSZip.loadAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
  const part = Object.keys(zip.files).find((n) => /^xl\/charts\/chart1\.xml$/.test(n));
  if (!part) { console.log("样例里没有 xl/charts/chart1.xml"); process.exit(0); }
  const x: string = await zip.file(part)!.async("string");
  console.log(`=== 样例 ${sample} 的元素出现顺序（对照）===`);
  for (const tag of ["ser", "catAx", "valAx"]) console.log(`  ${tag}: ${order(grab(x, tag)).slice(0, 260)}`);
}
