// 修复验收（Node 侧）：直接调用项目模块做纯逻辑检查，结果以一行 JSON（以 VERIFY_JSON: 开头）输出，
// 由 audit-tools/probes/verify_fixes.py 汇总。也可以单独运行：pnpm tsx audit-tools/node/verify_fixes.ts
// 每个检查带报告条目号；条目的现象、原因见 独立审计报告-2026-11-23.md。
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { xlsxToSnapshot, snapshotToXlsx } from "../../src/convert";
import { shiftFormula } from "../../src/formula";
import { csvToSnapshot } from "../../src/files";

type Check = { item: string; name: string; ok: boolean; detail: string };
const checks: Check[] = [];
const check = (item: string, name: string, ok: any, detail: string) => checks.push({ item, name, ok: !!ok, detail });
const ab = (b: any): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const zipText = async (buf: ArrayBuffer, p: string) => (await (await JSZip.loadAsync(buf)).file(p)!.async("string")) as string;
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;
const blank = (name: string, cellData: any = { 0: { 0: { v: 1, t: 2 } } }, styles: any = {}) => ({
  id: "w", name: "t.xlsx", sheetOrder: ["s1"], styles,
  sheets: { s1: { id: "s1", name, rowCount: 10, columnCount: 5, cellData, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } } },
});

(async () => {
  // ---- 1.1 日期与日期时间往返不偏移（真实 Excel 的写法：数值序列号 + 日期格式）----
  {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet("D");
    const cases: [string, number, string][] = [["A1", 45292, "yyyy-mm-dd"], ["A2", 45292.5625, "yyyy-mm-dd hh:mm"], ["A3", 45292.875, "yyyy-mm-dd hh:mm"], ["B1", 45658, "yyyy-mm-dd"], ["B2", 46022.5208333333, "yyyy/m/d h:mm"]];
    for (const [a, v, f] of cases) { const c = ws.getCell(a); c.value = v; c.numFmt = f; }
    const src = ab(await wb.xlsx.writeBuffer());
    const snap: any = await xlsxToSnapshot(src);
    const sd = snap.sheets[Object.keys(snap.sheets)[0]];
    const cellNumber = (a: string) => { const m = a.match(/^([A-Z]+)(\d+)$/); let c = 0; for (const ch of m![1]) c = c * 26 + ch.charCodeAt(0) - 64; return [Number(m![2]) - 1, c - 1]; };
    const imported = cases.map(([a, v]) => { const [r, c] = cellNumber(a); return { a, want: v, got: sd.cellData[r]?.[c]?.v }; });
    const badIn = imported.filter((x) => !(typeof x.got === "number" && near(x.got, x.want)));
    check("1.1", "导入：快照里的日期序列号与文件一致", badIn.length === 0, badIn.length ? `有偏移: ${JSON.stringify(badIn)}` : `${cases.length} 个日期的序列号原样读入`);
    const out = await snapshotToXlsx(snap);
    const xml = await zipText(out, "xl/worksheets/sheet1.xml");
    const exported = cases.map(([a, v]) => { const m = xml.match(new RegExp(`<c r="${a}"[^>]*>[\\s\\S]*?<v>([^<]+)</v>`)); return { a, want: v, got: m ? Number(m[1]) : NaN }; });
    const badOut = exported.filter((x) => !(near(x.got, x.want)));
    check("1.1", "导出：再保存回 xlsx 后数值不变", badOut.length === 0, badOut.length ? `有偏移: ${JSON.stringify(badOut)}` : `${cases.length} 个日期往返后数值不变`);
  }
  // ---- 1.2 公式平移：带表名前缀的引用（表名长得像单元格）----
  {
    const cases: [string, number, number, string][] = [
      ["=Q1!B2*10", 1, 0, "=Q1!B3*10"], ["=SUM(Q1!A1:B2)", 2, 0, "=SUM(Q1!A3:B4)"], ["='My Sheet'!A1", 1, 1, "='My Sheet'!B2"],
      ["=A1*10", 1, 1, "=B2*10"], ["=$A$1+A$1+$A1", 1, 1, "=$A$1+B$1+$A2"], ["=v1!C3+ABC1!D4", 1, 0, "=v1!C4+ABC1!D5"],
      ['="Q1!A1"', 1, 1, '="Q1!A1"'], ["=SUM(A1:A3)", 1, 0, "=SUM(A2:A4)"], ["=Sheet1!A1+1", 0, 1, "=Sheet1!B1+1"], ["=SUM(Q1!A1:A3)*Q1!B1", 1, 0, "=SUM(Q1!A2:A4)*Q1!B2"],
    ];
    const bad = cases.filter(([f, dr, dc, want]) => shiftFormula(f, dr, dc) !== want).map(([f, dr, dc, want]) => `${f} (${dr},${dc}) 期望 ${want}，实际 ${shiftFormula(f, dr, dc)}`);
    check("1.2", "公式平移：带表名前缀的引用不被当成纯单元格引用", bad.length === 0, bad.length ? bad.join("；") : `${cases.length} 个用例全部符合预期`);
  }
  // ---- 2.9 空白格上的数据校验 ----
  {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet("S"); ws.getCell("A1").value = "x";
    ws.getCell("D5").dataValidation = { type: "list", allowBlank: true, formulae: ["a", "b"] };
    ws.getCell("B2:B4").dataValidation = { type: "list", allowBlank: true, formulae: ["c", "d"] };
    const src = ab(await wb.xlsx.writeBuffer());
    const dv = async (buf: ArrayBuffer) => ((await zipText(buf, "xl/worksheets/sheet1.xml")).match(/<dataValidations[\s\S]*?<\/dataValidations>/) || [""])[0].replace(/<formula1>[\s\S]*?<\/formula1>/g, "").replace(/<formula2>[\s\S]*?<\/formula2>/g, "");
    const a = await dv(src);
    let b = "", err = "";
    try { b = await dv(await snapshotToXlsx(await xlsxToSnapshot(src))); } catch (e: any) { err = String(e?.message ?? e); }
    console.log("2.9 原始 XML（去掉 formula 节点）:\n  源: " + a + "\n  SheetPi 后: " + b);
    check("2.9", "空白格上的数据校验往返后保留", !err && a === b && a.includes("D5") && a.includes('sqref="B2'), err ? "导出抛错: " + err.slice(0, 120) : `源文件和经 SheetPi 往返后的 <dataValidations> 完全一致（${a.length} 字符，含空白格 D5 和空白区域 B2）`);
  }
  // ---- 2.10 工作表名 ----
  {
    const results: string[] = []; let allOk = true;
    for (const [label, name] of [["超过 31 字符", "一".repeat(32)], ["含非法字符", "a[b]c"]] as [string, string][]) {
      let err = "";
      try { await snapshotToXlsx(blank(name)); } catch (e: any) { err = String(e?.message ?? e); }
      const ok = !!err && /[\u4e00-\u9fff]/.test(err); allOk = allOk && ok;
      results.push(`${label}: ${ok ? "有中文报错" : err ? "报错不是中文" : "没有报错"}（${err.slice(0, 60)}）`);
    }
    check("2.10", "导出：表名过长或含非法字符时给出明确的中文报错", allOk, results.join("；"));
    let sheet = "";
    try { const s: any = csvToSnapshot("2024[终版]销售数据.csv", new TextEncoder().encode("a,b\n1,2").buffer as ArrayBuffer); sheet = (Object.values(s.sheets)[0] as any)?.name ?? ""; } catch (e: any) { sheet = "抛错: " + String(e?.message ?? e); }
    check("2.10", "CSV 文件名不会原样成为工作表名", !!sheet && !/[[\]:*?/\\]/.test(sheet) && sheet.length <= 31 && !sheet.startsWith("抛错"), `得到的工作表名: ${sheet}`);
  }
  // ---- 2.11 导出的颜色值 ----
  {
    try {
      const out = await snapshotToXlsx(blank("S", { 0: { 0: { v: 1, t: 2, s: "bad" }, 1: { v: 2, t: 2, s: "good" } } }, { bad: { bg: { rgb: "red" }, cl: { rgb: "light blue" } }, good: { bg: { rgb: "#CCE5FF" }, bl: 1 } }));
      const xml = await zipText(out, "xl/styles.xml");
      const all = xml.match(/rgb="[^"]*"/g) || [];
      const bad = all.filter((x) => !/^rgb="[0-9A-Fa-f]{6,8}"$/.test(x));
      check("2.11", "导出：非法颜色值不会写进 styles.xml", bad.length === 0, bad.length ? `发现 ${bad.join(", ")}` : `样式表里的 ${all.length} 处颜色值全部合法`);
    } catch (e: any) { check("2.11", "导出：非法颜色值不会写进 styles.xml", false, "导出抛错: " + String(e?.message ?? e).slice(0, 120)); }
  }
  // ---- 3.4 小文件的初始行列数 ----
  {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet("S"); ws.getCell("A1").value = "x"; ws.getCell("B2").value = 1;
    const snap: any = await xlsxToSnapshot(ab(await wb.xlsx.writeBuffer()));
    const sd = Object.values(snap.sheets)[0] as any;
    check("3.4", "小文件导入后的表格区域不小于新建空白工作簿", sd.rowCount >= 1000 && sd.columnCount >= 26, `导入后 ${sd.rowCount} 行 × ${sd.columnCount} 列（新建空白工作簿是 1000 × 26）`);
  }
  // ---- 3.13 工作表改名后导出不丢图表 ----
  {
    const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "fixtures", "charts.xlsx");
    try {
      const b = readFileSync(FIXTURE);
      const snap: any = await xlsxToSnapshot(ab(b));
      const n0 = (snap.__charts ?? []).length;
      const renamed = JSON.parse(JSON.stringify(snap));
      for (const sd of renamed.sheets) if (sd.name === "数据") sd.name = "销售数据";
      const back: any = await xlsxToSnapshot(await snapshotToXlsx(renamed));
      check("3.13", "工作表改名后导出，图表不丢", n0 > 0 && (back.__charts ?? []).length === n0, `改名前 ${n0} 个，改名并导出再导入后 ${(back.__charts ?? []).length} 个（快照里的归属名是否随改名更新，取决于应用层）`);
    } catch (e: any) { check("3.13", "工作表改名后导出，图表不丢", false, "检查没跑成: " + String(e?.message ?? e).slice(0, 120)); }
  }
  // ---- 修3（QA 发现的回归）：多工作表的小文件不能因为空白网格被抬到 1000×26 就被算成“大文件” ----
  {
    const abx = async (wb: ExcelJS.Workbook) => await wb.xlsx.writeBuffer();
    const mkWb = async (n: number) => { const wb = new ExcelJS.Workbook(); for (let i = 1; i <= n; i++) { const ws = wb.addWorksheet(`S${i}`); ws.getCell("A1").value = "x"; ws.getCell("B2").value = i; } return ab(await abx(wb)); };
    for (const n of [1, 20, 39]) {
      try {
        const snap: any = await xlsxToSnapshot(await mkWb(n));
        const sheets = Object.values(snap.sheets) as any[];
        const gridOk = sheets.every((sd) => sd.rowCount >= 1000 && sd.columnCount >= 26);
        const cells = Number(snap.__stats?.cells ?? NaN);
        check("修3", `${n} 张表的小文件：__stats.cells 按实际内容统计（不是空白网格面积）`, gridOk && Number.isFinite(cells) && cells <= n * 50, `__stats=${JSON.stringify(snap.__stats)}；每张表 ${sheets[0]?.rowCount}×${sheets[0]?.columnCount}（应当 ≥ 1000×26）；39 张表时按网格面积会算成 101 万格而被当成大文件`);
      } catch (e: any) { check("修3", `${n} 张表的小文件：__stats.cells 按实际内容统计`, false, "检查没跑成: " + String(e?.message ?? e).slice(0, 120)); }
    }
  }
  console.log("VERIFY_JSON:" + JSON.stringify(checks));
})();
