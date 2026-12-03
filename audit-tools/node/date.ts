// 【P1】日期时区探针：真实 Excel 文件里的日期（数值序列号 + 日期格式）经 SheetPi 导入后的值，以及导出后的序列号
// 背景：exceljs 4.4.0 的 excelToDate/dateToExcel 是纯 epoch（与时区无关），而 convert.ts 的 excelDateToSerial 用本地时间取值
//      → 东八区下每个日期/日期时间被整体 +8 小时，保存回写后偏移固化
import { xlsxToSnapshot, snapshotToXlsx } from "../../src/convert";
import ExcelJS from "exceljs";
const ab = (b: any): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
(async () => {
  console.log("时区:", Intl.DateTimeFormat().resolvedOptions().timeZone, "| 偏移(分钟):", new Date().getTimezoneOffset());
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("D");
  const cases: [string, number, string][] = [
    ["A1", 45292, "yyyy-mm-dd"],                    // 2024-01-01 纯日期
    ["A2", 45292.5625, "yyyy-mm-dd hh:mm"],         // 2024-01-01 13:30
    ["A3", 45292.875, "yyyy-mm-dd hh:mm"],          // 2024-01-01 21:00（+8h 会跨日）
    ["A4", 45292.0416667, "yyyy-mm-dd hh:mm"],      // 2024-01-01 01:00
    ["A5", 45658, "yyyy\"年\"m\"月\"d\"日\""],
  ];
  for (const [addr, serial, fmt] of cases) { const c = ws.getCell(addr); c.value = serial; c.numFmt = fmt; }
  const buf = ab(await wb.xlsx.writeBuffer());
  const raw = new ExcelJS.Workbook(); await raw.xlsx.load(buf);
  console.log("— exceljs 原生读回（基准）—");
  for (const [addr] of cases) { const v: any = raw.getWorksheet("D")!.getCell(addr).value; console.log("  ", addr, "=>", v instanceof Date ? v.toISOString() : v); }
  const snap: any = await xlsxToSnapshot(buf);
  const cd = snap.sheets[0].cellData;
  console.log("— SheetPi xlsxToSnapshot 结果 —");
  for (let i = 0; i < cases.length; i++) {
    const cell = cd[i]?.[0]; const delta = typeof cell?.v === "number" ? cell.v - cases[i][1] : NaN;
    console.log(`   ${cases[i][0]}: 原始序列号 ${cases[i][1]} -> 导入为 ${cell?.v}  (差 ${(delta * 24).toFixed(2)} 小时)`);
  }
  const out = await snapshotToXlsx(snap);
  const wb2 = new ExcelJS.Workbook(); await wb2.xlsx.load(out);
  console.log("— SheetPi 导出后 exceljs 读回 —");
  for (const [addr, orig] of cases) {
    const v: any = wb2.getWorksheet("D")!.getCell(addr).value;
    console.log(`   ${addr}: 序列号 ${v instanceof Date ? 25569 + v.getTime() / 86400000 : v} (原始 ${orig})`);
  }
  console.log("判定：差值应为 0 小时；非 0 即为时区偏移。");
})();
