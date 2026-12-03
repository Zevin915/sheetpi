// 【应用内保存路径核对】把浏览器探针（probe_round1 P2 / P12 / P13）落盘的快照，用项目自己的导出代码转成 xlsx 再逐项核对：
//   P2  定义名/批注/超链接/筛选/条件格式/大纲 是否经“应用 getSnapshot() → 导出”后仍在
//   P12 工作表名含非法字符 → 导出报错；超过 31 字符 → 不报错但被静默截断
//   P13 AI 传入未校验的颜色名（red / light blue）会写出什么样的颜色值
//   另：CSV 文件名里的 [ ] : * ? / \ 会变成工作表名 → 另存为 xlsx 失败
// 前置：先跑 pnpm tsx audit-tools/node/mk-input.ts 和 .venv/bin/python3 audit-tools/probes/probe_round1.py P2_app_path_snapshot P12_rename_invalid_sheet_name P13_format_set_unvalidated_color
// 运行（sheetpi 目录下）：pnpm tsx audit-tools/node/inspect.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import ExcelJS from "exceljs";
import { snapshotToXlsx } from "../../src/convert";
import { csvToSnapshot } from "../../src/files";
const WORK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".work");
const R1 = path.join(WORK, "out", "probe_round1");
const OUT = path.join(WORK, "office", "in");
const need = (f: string) => { const p = path.join(R1, f); if (!existsSync(p)) throw new Error(`缺少 ${p}，先运行 probe_round1.py`); return JSON.parse(readFileSync(p, "utf-8")); };

async function describe(buf: ArrayBuffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any);
  const ws = wb.getWorksheet("数据")!;
  const ws2 = wb.getWorksheet("第二表")!;
  return {
    定义名: (wb.definedNames.model as any[]).map((d: any) => d.name ?? d.definedName),
    批注_B1: ws.getCell("B1").note ? "有" : "无",
    数据校验_D2: (ws.getCell("D2") as any).dataValidation?.type ?? "无",
    超链接_C2: (ws.getCell("C2") as any).value?.hyperlink ?? "无",
    自动筛选: (ws as any).autoFilter ? JSON.stringify((ws as any).autoFilter) : "无",
    条件格式规则数: ((ws as any).model.conditionalFormattings ?? []).length,
    第二表_第2行: `大纲级别=${(ws2.getRow(2) as any).outlineLevel ?? 0} 隐藏=${!!ws2.getRow(2).hidden}`,
  };
}

(async () => {
  // ---- P2 ----
  const importSnap = need("P2_app_path_snapshot.importSnap.json");
  const appSnap = need("P2_app_path_snapshot.appSnap.json");
  console.log("【P2】应用内保存路径");
  console.log("   导入快照里的定义名:", JSON.stringify(importSnap.__definedNames));
  console.log("   应用 getSnapshot() 后:", JSON.stringify(appSnap.__definedNames));
  console.log("   对照组（直接转换）  :", JSON.stringify(await describe(await snapshotToXlsx(importSnap))));
  console.log("   经应用 getSnapshot():", JSON.stringify(await describe(await snapshotToXlsx(appSnap))));
  console.log("   （注意“数据校验_D2”：两种路径都是“无”= 空白格上的校验导入即丢，见 dv2.ts）");

  // ---- P12 ----
  console.log("\n【P12】工作表名的合法性");
  const renameSnap = need("P12_rename_invalid_sheet_name.snap.json");
  const long40 = "预算执行情况分析".repeat(4);        // 32 字符，超过 Excel 的 31 字符上限
  for (const name of [long40, "a[b]", "a:b", "a*b", "a?b", "a/b", "a\\b", "  "]) {
    const s = JSON.parse(JSON.stringify(renameSnap));
    for (const sd of Object.values<any>(s.sheets)) sd.name = name;
    const label = name === long40 ? `超长表名（${name.length} 字符）` : JSON.stringify(name);
    try {
      const buf = await snapshotToXlsx(s);
      const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as any);
      const exported = wb.worksheets.map((w) => w.name).join(" | ");
      console.log(`   ${label}: 导出未报错，文件里的表名 = ${exported}${name.length > 31 ? "（被截断到 31 字符，仅有控制台警告）" : ""}`);
    } catch (e: any) { console.log(`   ${label}: 导出失败 → ${String(e?.message ?? e).slice(0, 110)}`); }
  }

  // ---- P13 ----
  console.log("\n【P13】AI 传入未校验的颜色名");
  const colorSnap = need("P13_format_set_unvalidated_color.snap.json");
  const buf = await snapshotToXlsx(colorSnap);
  writeFileSync(path.join(OUT, "T5_非法颜色值.xlsx"), Buffer.from(buf));
  const zip = await JSZip.loadAsync(buf);
  const styles = await zip.file("xl/styles.xml")!.async("string");
  const bad = (styles.match(/rgb="[^"]*"/g) ?? []).filter((x: string) => !/^rgb="[0-9A-Fa-f]{8}"$/.test(x));
  console.log("   styles.xml 里的非法颜色值:", bad.length ? bad.join("  ") : "无");
  console.log("   → 用 schema/validate_xlsx.py audit-tools/.work/office/in/T5_非法颜色值.xlsx 做架构校验");

  // ---- CSV 文件名 ----
  console.log("\n【CSV 文件名 → 工作表名】");
  for (const name of ["2024年销售数据汇总.csv", "2024[终版]销售数据.csv", "华东:华南.csv", "a*b.csv"]) {
    const snap: any = csvToSnapshot(name, new TextEncoder().encode("a,b\n1,2").buffer as ArrayBuffer);
    try { await snapshotToXlsx(snap); console.log(`   ${name}: 导出未报错`); }
    catch (e: any) { console.log(`   ${name}: 导出失败 → ${String(e?.message ?? e).slice(0, 100)}`); }
  }
})();
