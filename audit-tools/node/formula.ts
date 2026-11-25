// 【P2】三个纯函数探针：
//  a) shiftFormula：未加引号、长得像单元格的工作表名（Q1 / v1）会被当成引用平移
//  b) snapshotToCsv：带数字格式的单元格输出的是原始值（日期=序列号、百分比=小数）
//  c) csvCellToNumber / normalizeNumericText：边界值
import { shiftFormula } from "../../src/formula";
import { csvCellToNumber, snapshotToCsv } from "../../src/files";
import { normalizeNumericText } from "../../src/numeric";
const t = (f: string, dr: number, dc: number) => console.log(`  shift(${dr},${dc})  ${f}  =>  ${shiftFormula(f, dr, dc)}`);
console.log("a) shiftFormula：未加引号的工作表名");
t("=Q1!A1", 1, 0); t("=SUM(Q1!A1:A10)+Q2!B2", 1, 0); t("=v1!A1+v2!A1", 1, 0);
t("='Q1'!A1+'Q2'!B2", 1, 0); t("=Sheet1!A1", 1, 0);
t("=SUM(A1:A3)+$B$2+'数据源'!C3", 2, 1); t("=IF(A1>0,\"A1 is ok\",B$2)", -1, 0); t("=A1+A2+A3", -1, 0);
console.log("判定：前 3 行表名被改（Q1→Q2、v1→V2）即为缺陷；带引号 / Sheet1 应保持不变。");
console.log("b) snapshotToCsv：带格式单元格的输出");
const out = snapshotToCsv({ sheets: [{ id: "s", name: "S", styles: {}, cellData: {
  0: { 0: { v: "日期", t: 1 }, 1: { v: "比例", t: 1 }, 2: { v: "金额", t: 1 } },
  1: { 0: { v: 45292, t: 2 }, 1: { v: 0.125, t: 2 }, 2: { v: 1234567.891, t: 2 } } } }] });
console.log(out.split("\r\n").map((l) => "  " + l).join("\n"));
console.log("判定：Excel 自己导出 CSV 写的是显示值（2024-01-01 / 12.50% / 1,234,567.89）。");
console.log("c) csvCellToNumber / normalizeNumericText 边界");
for (const s of ["1e5", "-5", "0", "-0", "1.", ".5", "1.0", "01", "1,234", "12345678901", "1234567890", "3.14159265358979323846", "-1,234.50", "+5", "1 234", "１２３"])
  console.log(`  csvCellToNumber(${JSON.stringify(s)}) =>`, csvCellToNumber(s));
for (const s of ["(123)", "+123", "＋123", "１２３", "1 234", "HK$1,234", "1,234", "12.5%", "￥ 99", "-", "0.1e3", "１，２３４"])
  console.log(`  normalizeNumericText(${JSON.stringify(s)}) =>`, JSON.stringify(normalizeNumericText(s)));
