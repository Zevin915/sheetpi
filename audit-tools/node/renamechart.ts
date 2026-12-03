// 【工作表改名后图表丢失】应用内改名只改 sheet.name，__chartRaw / __charts 里的 sheetName 不随之更新 → 导出时图表无法回填。
// 运行（sheetpi 目录下）：pnpm tsx audit-tools/node/renamechart.ts
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { xlsxToSnapshot, snapshotToXlsx } from "../../src/convert";
const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "fixtures", "charts.xlsx");
(async () => {
  const b = readFileSync(FIXTURE);
  const snap: any = await xlsxToSnapshot(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
  const oldName = "数据", newName = "销售数据";
  console.log("导入: 图表", snap.__charts.length, "个；所在表 =", snap.__charts[0].sheetName, "；原始 drawing 归属 =", snap.__chartRaw.map((r: any) => r.sheetName).join(","));
  const renamed = JSON.parse(JSON.stringify(snap));
  for (const sd of renamed.sheets) if (sd.name === oldName) sd.name = newName;       // 模拟应用内改名
  const back: any = await xlsxToSnapshot(await snapshotToXlsx(renamed));
  console.log(`把「${oldName}」改名为「${newName}」后导出，再导入: 图表 ${(back.__charts ?? []).length} 个`);
  const fixed = JSON.parse(JSON.stringify(renamed));                                    // 对照：若改名时同步更新归属名
  fixed.__chartRaw.forEach((r: any) => { if (r.sheetName === oldName) r.sheetName = newName; });
  fixed.__charts.forEach((c: any) => { if (c.sheetName === oldName) c.sheetName = newName; });
  const back2: any = await xlsxToSnapshot(await snapshotToXlsx(fixed));
  console.log(`（对照：同步更新归属名）再导入: 图表 ${(back2.__charts ?? []).length} 个`);
})();
