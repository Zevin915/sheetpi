// 生成 e2e 大文件样例：public/test-assets/big.xlsx（20k 行 × 8 列）
// 之前 big.xlsx 被 gitignore 且无生成脚本，新克隆环境无法跑全量 e2e。
import ExcelJS from "exceljs";
import { mkdirSync, writeFileSync } from "fs";

async function main() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("大数据");
  ws.addRow(["编号", "名称", "金额", "数量", "城市", "日期", "备注", "状态"]);
  for (let i = 1; i <= 20000; i++) {
    ws.addRow([
      i,
      `项目${i}`,
      Math.round((i * 37.13 + 1000) * 100) / 100,
      (i % 500) + 1,
      ["北京", "上海", "广州", "深圳"][i % 4],
      `2026-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
      `备注 ${i}`,
      i % 2 ? "启用" : "停用",
    ]);
  }
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  mkdirSync("public/test-assets", { recursive: true });
  const buf = await wb.xlsx.writeBuffer();
  writeFileSync("public/test-assets/big.xlsx", Buffer.from(buf));
  console.log("written public/test-assets/big.xlsx (20000 rows)");
}
main().catch((e) => { console.error(e); process.exit(1); });
