// 【数据校验丢失】数据校验（下拉列表）加在空白格/空白区域上时，经 SheetPi 导入再导出后整段消失；
// 只有加在“有值的单元格”上的校验才保留（现有回归测试恰好只覆盖了后一种）。
// 运行（sheetpi 目录下）：pnpm tsx audit-tools/node/dv2.ts
import JSZip from "jszip";
import ExcelJS from "exceljs";
import { xlsxToSnapshot, snapshotToXlsx } from "../../src/convert";
const ab = (b: any): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const dvOf = async (buf: ArrayBuffer) => {
  const zip = await JSZip.loadAsync(buf);
  const xml: string = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
  const m = xml.match(/<dataValidations[\s\S]*?<\/dataValidations>/);
  return m ? m[0].replace(/<formula1>[\s\S]*?<\/formula1>/g, "").replace(/<formula2>[\s\S]*?<\/formula2>/g, "") : "（无 <dataValidations>）";
};
(async () => {
  const cases: [string, (ws: any) => void][] = [
    ["A1 有值 + 校验", (ws) => { ws.getCell("A1").value = "x"; ws.getCell("A1").dataValidation = { type: "list", formulae: ["a", "b"] }; }],
    ["A1 有值；D5 空白格 + 校验（待填写的下拉）", (ws) => { ws.getCell("A1").value = "x"; ws.getCell("D5").dataValidation = { type: "list", allowBlank: true, formulae: ["a", "b"] }; }],
    ["A1 有值；空白区域 B2:B4 + 校验（整列待填下拉）", (ws) => { ws.getCell("A1").value = "x"; ws.getCell("B2:B4").dataValidation = { type: "list", allowBlank: true, formulae: ["a", "b"] }; }],
    ["A1:B2 有值；空白格 C5 + 校验", (ws) => { ws.getCell("A1").value = "x"; ws.getCell("B2").value = "y"; ws.getCell("C5").dataValidation = { type: "list", allowBlank: true, formulae: ["a", "b"] }; }],
  ];
  for (const [label, setup] of cases) {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet("S"); setup(ws);
    const src = ab(await wb.xlsx.writeBuffer());
    const out = await snapshotToXlsx(await xlsxToSnapshot(src));
    const a = await dvOf(src), b = await dvOf(out);
    console.log(`— ${label}\n   源文件:    ${a}\n   SheetPi 后: ${b}\n   结论: ${a === b ? "保留" : "丢失"}`);
  }
})();
