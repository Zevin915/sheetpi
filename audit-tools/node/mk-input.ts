// 生成探针输入：带“真实 Excel 常见特征”的 xlsx（数值序列号形式的日期、定义名、批注、超链接、筛选、条件格式、大纲+隐藏行）
// 运行（sheetpi 目录下）：pnpm tsx audit-tools/node/mk-input.ts
// 产物：audit-tools/.work/node/input.xlsx 与 input.b64（浏览器探针 harness 会自动把 input.b64 注入页面）
import { fileURLToPath } from "node:url";
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import ExcelJS from "exceljs";
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".work", "node");
mkdirSync(OUT, { recursive: true });
(async () => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("数据");
  // 日期按真实 Excel 的存储方式写：数值序列号 + 数字格式（不要用 Date 对象，那会掩盖时区问题）
  const dates: [string, number, string][] = [
    ["A1", 45292, "yyyy-mm-dd"], ["A2", 45292.5625, "yyyy-mm-dd hh:mm"], ["A3", 45292.875, "yyyy-mm-dd hh:mm"],
  ];
  for (const [addr, serial, fmt] of dates) { const c = ws.getCell(addr); c.value = serial; c.numFmt = fmt; }
  ws.getCell("B1").value = "金额"; ws.getCell("B2").value = 100; ws.getCell("B3").value = 200;
  ws.getCell("C2").value = { text: "官网", hyperlink: "https://example.com" };
  ws.getCell("B1").note = "这是批注";
  ws.getCell("D2").dataValidation = { type: "list", allowBlank: true, formulae: ["a", "b"] };
  ws.addConditionalFormatting({ ref: "B2:B3", rules: [{ type: "cellIs", operator: "greaterThan", formulae: [150],
    style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFFC7CE" } } } }] });
  ws.autoFilter = "B1:B3";
  wb.definedNames.add("数据!$B$2:$B$3", "MyRange");
  wb.definedNames.add("数据!$A$1", "_xlnm.Print_Area");
  const ws2 = wb.addWorksheet("第二表");
  ws2.getCell("A1").value = "x"; ws2.getCell("A2").value = "y";
  ws2.getRow(2).outlineLevel = 1; ws2.getRow(2).hidden = true;
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  writeFileSync(path.join(OUT, "input.xlsx"), buf);
  writeFileSync(path.join(OUT, "input.b64"), buf.toString("base64"));
  console.log("已生成", path.join(OUT, "input.xlsx"), buf.length, "bytes");
})();
