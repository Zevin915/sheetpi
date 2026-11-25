// QA2 独立复核 修3：__stats.cells 按“每张表实际使用区域”统计
// 角度与开发方不同：
//  1) 用 SheetX 自己的 snapshotToXlsx 造 39 张 4×2 小表（模拟用户“打开→另存为”后的文件），再 xlsxToSnapshot 读回；
//  2) 用 ExcelJS 直接造一张 40,000 行 × 26 列的稠密表（1,040,000 格），确认真的 100 万格仍被算成大文件；
//  3) 造 1 张 1000 行 × 26 列的“满网格但只有几个值”的表：ExcelJS rowCount/columnCount 只有在真正 set 过时才算，
//     所以用 5 个值分别落在第 1000 行、第 26 列，确认 stats 按使用区域（1000×26=26000）而不是按 1000×26 的“空白面积”翻倍。
import ExcelJS from "exceljs";
import { xlsxToSnapshot, snapshotToXlsx } from "../../../src/convert";

const out: any = {};

function cellsOf(cd: any) {
  let n = 0;
  for (const rk of Object.keys(cd ?? {})) n += Object.keys(cd[rk] ?? {}).length;
  return n;
}

async function small39() {
  const sheets: any[] = [];
  for (let i = 0; i < 39; i++) {
    const cellData: any = {};
    cellData[0] = { 0: { v: "名", t: 1 }, 1: { v: "值", t: 1 } };
    for (let r = 1; r <= 3; r++) cellData[r] = { 0: { v: "r" + r, t: 1 }, 1: { v: r * (i + 1), t: 2 } };
    sheets.push({ id: "s" + i, name: "表" + (i + 1), rowCount: 4000, columnCount: 26, cellData, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } });
  }
  const snap = { id: "p39", name: "p39", sheetOrder: sheets.map((s) => s.id), sheets, styles: {} };
  const buf = await snapshotToXlsx(snap as any);
  const back: any = await xlsxToSnapshot(buf);
  const cells = back.__stats.cells;
  const perSheet = back.sheets.map((s: any) => [s.name, measuredRowCol(s)]);
  return {
    bytes: buf.byteLength,
    stats: back.__stats,
    actualNonEmptyCells: back.sheets.reduce((n: number, s: any) => n + cellsOf(s.cellData), 0),
    perSheetFirst3: perSheet.slice(0, 3),
    under50k: cells < 50000,
    wayUnderNotice: cells < 500000,
    // 旧算法会算成 39*1000*26 = 1,014,000：确认没有回到旧值
    notOldOvercount: cells !== 39 * 1000 * 26,
  };
}

function measuredRowCol(s: any) {
  const cd = s.cellData ?? {};
  const rows = Object.keys(cd).map(Number);
  let maxC = 0;
  for (const r of rows) maxC = Math.max(maxC, ...Object.keys(cd[r] ?? {}).map((c) => Number(c) + 1));
  return { rows: rows.length ? Math.max(...rows) + 1 : 0, cols: maxC };
}

async function denseBig() {
  const t0 = Date.now();
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("大表");
  const ROWS = 40000, COLS = 26;
  for (let r = 0; r < ROWS; r++) {
    const row = new Array(COLS);
    for (let c = 0; c < COLS; c++) row[c] = r + c;
    ws.addRow(row);
  }
  const buf = await wb.xlsx.writeBuffer();
  const t1 = Date.now();
  const snap: any = await xlsxToSnapshot(buf as ArrayBuffer);
  const t2 = Date.now();
  return {
    genMs: t1 - t0, parseMs: t2 - t1,
    bytes: (buf as any).byteLength ?? (buf as any).length,
    stats: snap.__stats,
    nonEmpty: snap.sheets.reduce((n: number, s: any) => n + cellsOf(s.cellData), 0),
    atLeast1M: snap.__stats.cells >= 1_000_000,
    aboveNotice: snap.__stats.cells >= 500_000,
  };
}

async function sparseTall() {
  // 只有一个值在 A1、一个值在 Z1000：ExcelJS 的 rowCount=1000 / columnCount=26
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("稀疏高表");
  ws.getCell(1, 1).value = "顶部";
  ws.getCell(1000, 26).value = "角落";
  const buf = await wb.xlsx.writeBuffer();
  const snap: any = await xlsxToSnapshot(buf as ArrayBuffer);
  return { stats: snap.__stats, nonEmpty: snap.sheets.reduce((n: number, s: any) => n + cellsOf(s.cellData), 0) };
}

const t = Date.now();
out.small39 = await small39();
out.sparseTall = await sparseTall();
out.denseBig = await denseBig();
out.totalMs = Date.now() - t;
console.log("STATS_JSON:" + JSON.stringify(out));
process.exit(0);
