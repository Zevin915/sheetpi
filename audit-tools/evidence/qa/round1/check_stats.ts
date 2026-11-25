import ExcelJS from "exceljs";
import { snapshotToXlsx, xlsxToSnapshot } from "../../../src/convert";
import { LIMITS } from "../../../src/limits";

async function one(sheetCount: number, rowsPerSheet: number) {
  const wb = new ExcelJS.Workbook();
  for (let i = 0; i < sheetCount; i++) {
    const ws = wb.addWorksheet("S" + (i + 1));
    for (let r = 1; r <= rowsPerSheet; r++) { ws.getCell(r, 1).value = "a"; ws.getCell(r, 2).value = r; }
  }
  const buf = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
  const snap: any = await xlsxToSnapshot(buf);
  const dims = Object.values(snap.sheets).map((s: any) => `${s.name}:${s.rowCount}x${s.columnCount}`);
  console.log(sheetCount + " sheets x " + rowsPerSheet + " rows:", "stats=", snap.__stats, "perSheet=", dims[0], "sessionSkip=", LIMITS.sessionSkipCells, "skipSession=", snap.__stats.cells > LIMITS.sessionSkipCells, "isLargeTauri=", snap.__stats.cells >= LIMITS.tauriNormalMaxCells);
}
await one(1, 3);
await one(19, 3);
await one(20, 3);
await one(39, 3);
