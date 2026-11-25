// 生成“文件身份”往返探针用的样例：数值、公式（有/无缓存结果）、富文本、布尔、超链接、日期、百分比、错误值、合并单元格、三张工作表。
// 用途：页面按“文件名+大小+内容指纹”找回，需要一份真实 xlsx 来验证“改单元格 → 保存 → 关闭 → 重开”后指纹仍然对得上。
// 运行：pnpm tsx audit-tools/node/mk-identity-fixture.ts   → 写出 audit-tools/fixtures/identity-roundtrip.xlsx
import ExcelJS from "exceljs";
import { mkdirSync, writeFileSync } from "node:fs";

const wb = new ExcelJS.Workbook();
const ws = wb.addWorksheet("数据");
ws.getCell("A1").value = "名称"; ws.getCell("B1").value = "数量"; ws.getCell("C1").value = "日期"; ws.getCell("D1").value = "比例";
ws.getCell("A2").value = "苹果"; ws.getCell("B2").value = 123.5; ws.getCell("B2").numFmt = "#,##0.00";
ws.getCell("C2").value = new Date(Date.UTC(2024, 0, 15)); ws.getCell("C2").numFmt = "yyyy-mm-dd";
ws.getCell("D2").value = 0.456; ws.getCell("D2").numFmt = "0.0%";
ws.getCell("A3").value = "梨"; ws.getCell("B3").value = 7;
ws.getCell("B4").value = { formula: "SUM(B2,B3)", result: 130.5 };
ws.getCell("B5").value = { formula: "B2/B3", result: 17.642857142857142 };
ws.getCell("A5").value = { formula: 'CONCATENATE(A2,"!")', result: "苹果!" };
ws.getCell("B6").value = { formula: "SUM(B2:B5)" };                       // 没有缓存结果
ws.getCell("A6").value = { richText: [{ text: "富", font: { bold: true } }, { text: "文本" }] };
ws.getCell("A7").value = true;
ws.getCell("A8").value = { text: "链接", hyperlink: "https://example.com" };
ws.getCell("A9").value = "  前后空格  ";
ws.getCell("A10").value = "00123";
ws.getCell("B13").value = { formula: "1/0", result: { error: "#DIV/0!" } };
ws.getCell("A14").value = "2024-01-15";
ws.getCell("B16").value = 45000.5; ws.getCell("B16").numFmt = "yyyy-mm-dd hh:mm";
ws.getCell("A17").value = "emoji 🎉 与中文";
ws.getCell("B18").value = 9.95; ws.getCell("B18").numFmt = '"¥"#,##0.00';
ws.mergeCells("C3:D4");
wb.addWorksheet("空表");
const ws3 = wb.addWorksheet("第三张");
ws3.getCell("A1").value = "x";
ws3.getCell("B1").value = { formula: "数据!B2*2", result: 247 };

const out = new URL("../fixtures/identity-roundtrip.xlsx", import.meta.url);
mkdirSync(new URL(".", out), { recursive: true });
writeFileSync(out, Buffer.from(await wb.xlsx.writeBuffer()));
console.log("已写出", out.pathname);
