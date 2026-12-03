// 【公式平移改坏表名】
//  a) shiftFormula 单元验证：未加引号、长得像单元格的工作表名（Q1 / v1）会被当成引用一起平移
//  b) 真实 Excel 形态：表“Q1”为数据源，“汇总”里一条往下填充的共享公式 =Q1!A1*10 → 导入时从属格被改成 Q2/Q3
// 运行（sheetpi 目录下）：pnpm tsx audit-tools/node/sharedq1.ts
import JSZip from "jszip";
import ExcelJS from "exceljs";
import { xlsxToSnapshot } from "../../src/convert";
import { shiftFormula } from "../../src/formula";
const ab = (b: any): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
(async () => {
  console.log("a) shiftFormula:");
  for (const [f, dr] of [["=Q1!A1*10", 1], ["=SUM(Q1!A1:A5)+Q1!B1", 2], ["=v1!A1", 1], ["=Sheet1!A1", 1], ["='Q1'!A1*10", 1]] as const)
    console.log(`   shift(${dr})  ${f}  =>  ${shiftFormula(f, dr, 0)}`);
  for (const [label, sheetName, formula] of [["表名 Q1（Excel 写简单表名时不加引号）", "Q1", "Q1!A1*10"], ["对照：表名 销售明细", "销售明细", "销售明细!A1*10"]] as const) {
    const wb = new ExcelJS.Workbook();
    const q = wb.addWorksheet(sheetName);
    ["甲", "乙", "丙"].forEach((v, i) => { q.getCell(i + 1, 1).value = i + 1; });
    const s = wb.addWorksheet("汇总");
    s.getCell("A1").value = { formula: formula as string, result: 10 };
    s.getCell("A2").value = { formula: (formula as string).replace("A1", "A2"), result: 20 };
    s.getCell("A3").value = { formula: (formula as string).replace("A1", "A3"), result: 30 };
    const zip = await JSZip.loadAsync(ab(await wb.xlsx.writeBuffer()));
    const path = "xl/worksheets/sheet2.xml";
    let xml = await zip.file(path)!.async("string");
    // 把三条独立公式改写成“主格 + 两个从属格”的共享公式（Excel 往下填充公式时就是这么写的）
    xml = xml.replace(/<c r="A1"[^>]*>([\s\S]*?)<\/c>/, (m, inner) => `<c r="A1">${inner.replace(/<f[^>]*>[\s\S]*?<\/f>/, `<f t="shared" ref="A1:A3" si="0">${formula}</f>`)}</c>`);
    for (const r of ["A2", "A3"]) xml = xml.replace(new RegExp(`<c r="${r}"[^>]*>([\\s\\S]*?)</c>`), (m, inner) => `<c r="${r}">${inner.replace(/<f[^>]*>[\s\S]*?<\/f>/, '<f t="shared" si="0"/>')}</c>`);
    zip.file(path, xml);
    const snap: any = await xlsxToSnapshot(await zip.generateAsync({ type: "arraybuffer" }) as ArrayBuffer);
    const sd = snap.sheets.find((x: any) => x.name === "汇总");
    const got = [0, 1, 2].map((r) => sd.cellData?.[r]?.[0]?.f ?? "(无)");
    const want = [1, 2, 3].map((r) => `=${sheetName}!A${r}*10`);
    console.log(`b) ${label}\n   导入后的公式: ${got.join("  ")}\n   正确应为:     ${want.join("  ")}\n   结论: ${JSON.stringify(got) === JSON.stringify(want) ? "正确" : "被改坏"}`);
  }
})();
