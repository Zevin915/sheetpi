// 生成浏览器集成测试用的 xlsx（含文本数字列），输出到 public/test-assets/
import ExcelJS from "exceljs";
import { mkdirSync, writeFileSync } from "fs";

async function main() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("测试");
  ws.getCell("A1").value = "名称";
  ws.getCell("B1").value = "数量(文本)";
  ws.getCell("C1").value = "数量(数值)";
  ws.getCell("A1").font = { bold: true };
  ws.getCell("B1").font = { bold: true };
  ws.getCell("C1").font = { bold: true };
  const names = ["苹果", "香蕉", "橙子"];
  const texts = [" 123 ", "１２３", "1,234.5"];
  const nums = [123, 123, 1234.5];
  const cities = ["北京", "上海", "北京"];
  const amounts = [10, 20, 30];
  names.forEach((n, i) => {
    ws.getCell(`A${i + 2}`).value = n;
    ws.getCell(`B${i + 2}`).value = texts[i]; // 文本型数字
    ws.getCell(`C${i + 2}`).value = nums[i];
    ws.getCell(`D${i + 2}`).value = cities[i];
    ws.getCell(`E${i + 2}`).value = amounts[i];
  });
  ws.getCell("A5").value = "葡萄";
  ws.getCell("B5").value = "￥99";
  ws.getCell("C5").value = 99;
  ws.getCell("D5").value = "上海";
  ws.getCell("E5").value = 40;
  ws.getCell("D1").value = "城市";
  ws.getCell("E1").value = "金额";
  // 样式矩阵：验证导入后格式/背景色/字体色/字号/对齐/边框/数字格式/合并/公式是否保留
  ws.getCell("G1").value = "样式验证";
  ws.getCell("G1").font = { bold: true, size: 14, name: "PingFang SC", color: { argb: "FFFFFFFF" }, italic: true };
  ws.getCell("G1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF2F6BFF" } } as any;
  ws.getCell("G1").alignment = { horizontal: "center", vertical: "middle" };
  ws.getCell("G2").value = 1234.567;
  ws.getCell("G2").numFmt = "#,##0.00";
  ws.getCell("G3").value = { formula: "SUM(E2:E5)", result: 100 };
  ws.getCell("G3").font = { color: { argb: "FFE5484D" } };
  ws.getCell("G4").value = "边框";
  ws.getCell("G4").border = {
    top: { style: "thin" }, bottom: { style: "medium" },
    left: { style: "thin" }, right: { style: "double" },
  };
  ws.mergeCells("G6:H7");
  ws.getCell("G6").value = "合并区";
  ws.views = [{ state: "frozen", xSplit: 0, ySplit: 1 }];
  ws.getColumn(1).width = 16;
  mkdirSync("public/test-assets", { recursive: true });
  const buf = await wb.xlsx.writeBuffer();
  writeFileSync("public/test-assets/test.xlsx", Buffer.from(buf));
  console.log("written public/test-assets/test.xlsx");
}
main();
