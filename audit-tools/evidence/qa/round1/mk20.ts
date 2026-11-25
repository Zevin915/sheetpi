import ExcelJS from "exceljs";
import { writeFileSync } from "fs";
const wb = new ExcelJS.Workbook();
for (let i = 0; i < 20; i++) {
  const ws = wb.addWorksheet("表" + (i + 1));
  ws.getCell(1, 1).value = "名"; ws.getCell(1, 2).value = "值";
  for (let r = 2; r <= 4; r++) { ws.getCell(r, 1).value = "r" + r; ws.getCell(r, 2).value = r * (i + 1); }
}
const buf = await wb.xlsx.writeBuffer();
writeFileSync("audit-tools/.work/qa/exports/sheets20.xlsx", Buffer.from(buf as any));
console.log("written", (buf as any).byteLength);
