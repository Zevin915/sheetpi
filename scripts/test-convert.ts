// 转换层回环测试: xlsx -> snapshot -> xlsx, 校验数值/公式/样式/合并/冻结/列宽
import ExcelJS from "exceljs";
import { xlsxToSnapshot, snapshotToXlsx } from "../src/convert";
import { serializeFilter, deserializeFilter, parseAutoFilterXml, refA1 } from "../src/features/sheetFilter";

async function main() {
  // 1) 构造测试 xlsx
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("数据");
  ws.getCell("A1").value = "名称";
  ws.getCell("B1").value = "数量";
  ws.getCell("A1").font = { bold: true, size: 14, name: "Arial", color: { argb: "FFFF0000" } };
  ws.getCell("B1").font = { bold: true };
  ws.getCell("A2").value = "苹果";
  ws.getCell("B2").value = 123.5;
  ws.getCell("B2").numFmt = "#,##0.00";
  ws.getCell("A3").value = { formula: "CONCATENATE(A2,\"!\")", result: "苹果!" };
  ws.getCell("B3").value = { formula: "SUM(B2,B2)", result: 247 };
  ws.getCell("C1").value = "居中";
  ws.getCell("C1").alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  ws.getCell("D1").value = "背景";
  ws.getCell("D1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFF00" } } as any;
  ws.getCell("E1").value = 45600;
  ws.getCell("E1").numFmt = "yyyy-mm-dd";
  ws.mergeCells("A5:B6");
  ws.getColumn(1).width = 20;
  ws.getRow(1).height = 24;
  ws.views = [{ state: "frozen", xSplit: 0, ySplit: 1 }];
  // 边框
  ws.getCell("A8").value = "边框";
  ws.getCell("A8").border = { top: { style: "thin" }, bottom: { style: "medium" }, left: { style: "thin" }, right: { style: "thin" } };
  const buf = await wb.xlsx.writeBuffer();

  // 2) xlsx -> snapshot
  const ab = buf as ArrayBuffer;
  const snap: any = await xlsxToSnapshot(ab.slice(0));
  const sheet = snap.sheets[0];
  const cd = sheet.cellData;
  const assert = (cond: boolean, msg: string) => { if (!cond) { console.error("FAIL:", msg); process.exitCode = 1; } else console.log("ok:", msg); };

  assert(sheet.name === "数据", "sheet 名称");
  assert(cd?.[0]?.[0]?.v === "名称", "A1 字符串");
  assert(cd?.[1]?.[1]?.v === 123.5, "B2 数值");
  assert(snap.styles[cd?.[0]?.[0]?.s]?.bl === 1, "A1 加粗");
  assert(snap.styles[cd?.[0]?.[0]?.s]?.cl?.rgb === "#FF0000", "A1 红色字体");
  assert(snap.styles[cd?.[0]?.[3]?.s]?.bg?.rgb === "#FFFF00", "D1 黄色背景");
  assert(cd?.[2]?.[1]?.f === "=SUM(B2,B2)", "B3 公式");
  assert(sheet.mergeData?.[0]?.startRow === 4 && sheet.mergeData?.[0]?.endColumn === 1, "合并 A5:B6");
  assert(sheet.columnData?.[0]?.w === 150, "列宽换算 px");
  assert(sheet.rowData?.[0]?.h === 32, "行高换算 px");
  assert(sheet.freeze?.ySplit === 1, "冻结首行");

  // 3) snapshot -> xlsx -> 再读回
  const outBuf = await snapshotToXlsx(snap);
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(outBuf);
  const ws2 = wb2.getWorksheet("数据")!;
  assert(ws2.getCell("A1").value === "名称", "回读 A1");
  assert(ws2.getCell("A1").font?.bold === true, "回读加粗");
  assert(ws2.getCell("B2").value === 123.5, "回读数值");
  assert(ws2.getCell("C1").alignment?.horizontal === "center", "回读居中");
  assert(ws2.getCell("D1").fill?.fgColor?.argb === "FFFFFF00", "回读背景");
  assert((ws2.getCell("B3").value as any)?.formula === "SUM(B2,B2)", "回读公式");
  assert(ws2.getCell("E1").value instanceof Date, "回读日期");
  assert(ws2.getCell("A8").border?.bottom?.style === "medium", "回读边框");
  assert(ws2.views?.[0]?.state === "frozen" && ws2.views[0].ySplit === 1, "回读冻结");
  const merges = ws2.model.merges as string[];
  assert(merges?.includes("A5:B6"), "回读合并 " + merges);
  // ---- 筛选条件回环（2026-12-03：保存后 WPS / Excel 打开条件全没）----
  // exceljs 的工作表级 autoFilter 只写 / 读一个 ref，条件（filterColumn）由保存后改 XML 写入、打开时自己解析 XML 读回
  {
    const snap: any = {
      id: "f", name: "f", sheetOrder: ["s1"], styles: {},
      sheets: [{ id: "s1", name: "筛选", rowCount: 20, columnCount: 4, cellData: {
        0: { 0: { v: "城市" }, 1: { v: "金额" }, 2: { v: "状态" } },
        1: { 0: { v: "上海" }, 1: { v: 100 }, 2: { v: "完成" } },
        2: { 0: { v: "北京" }, 1: { v: 200 }, 2: { v: "完成" } },
        3: { 0: { v: "上海" }, 1: { v: 300 }, 2: { v: "进行中" } },
      }, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } }],
    };
    snap.sheets[0].autoFilter = { ref: "A1:C4", filterColumn: [{ colId: 0, filters: { filter: ["上海"] } }, { colId: 2, filters: { filter: ["完成"] } }], hiddenRows: [2] };
    const buf = await snapshotToXlsx(snap);
    const back = await xlsxToSnapshot(buf);
    const af = back.sheets[0].autoFilter;
    assert(af?.ref === "A1:C4", "筛选：回读范围 " + af?.ref);
    assert(Array.isArray(af?.filterColumn) && af.filterColumn.length === 2, "筛选：回读 filterColumn 数量");
    assert(af?.filterColumn?.[0]?.filters?.filter?.join() === "上海", "筛选：回读第 0 列条件");
    assert(af?.filterColumn?.[1]?.colId === 2 && af?.filterColumn?.[1]?.filters?.filter?.join() === "完成", "筛选：回读第 2 列条件");
    assert(JSON.stringify(af?.hiddenRows) === "[2]", "筛选：回读被筛掉的行 " + JSON.stringify(af?.hiddenRows));
    // 筛选范围不从 A 列开始（2026-12-04 真人视角验证抓到的）：OOXML 的 filterColumn.colId 是相对范围左边界的偏移
    {
      // 快照只有 4 行数据（第 2–4 行），所以被筛掉的行也只能是这三行里的；写一个不存在的行号标不上 hidden
      const off: any = { ...snap, sheets: [{ ...snap.sheets[0], autoFilter: { ref: "D1:F5", filterColumn: [{ colId: 0, filters: { filter: ["上海"] } }, { colId: 2, filters: { filter: ["完成"] } }], hiddenRows: [1, 3] } }] };
      const b = await xlsxToSnapshot(await snapshotToXlsx(off));
      const a = b.sheets[0].autoFilter;
      assert(a?.ref === "D1:F5", "筛选（D 起）：回读范围 " + a?.ref);
      assert(a?.filterColumn?.map((x: any) => x.colId).join() === "0,2", "筛选（D 起）：回读 colId 相对偏移 0,2（不是绝对列 3,5）");
      assert(a?.filterColumn?.[0]?.filters?.filter?.join() === "上海" && a?.filterColumn?.[1]?.filters?.filter?.join() === "完成", "筛选（D 起）：两列条件都在");
      assert(JSON.stringify(a?.hiddenRows) === "[1,3]", "筛选（D 起）：回读被筛掉的行 " + JSON.stringify(a?.hiddenRows));
    }
    // 没有条件的 autoFilter 不该凭空造出 filterColumn
    const plain: any = { ...snap, sheets: [{ ...snap.sheets[0], autoFilter: "A1:C4" }] };
    const back2 = await xlsxToSnapshot(await snapshotToXlsx(plain));
    assert(back2.sheets[0].autoFilter?.ref === "A1:C4" && !back2.sheets[0].autoFilter?.filterColumn, "筛选：无条件时不造 filterColumn");
  }

  console.log("\n完成：回环测试结束");
}

main().catch((e) => { console.error(e); process.exit(1); });
