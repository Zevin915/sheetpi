// 生成“交给真实办公软件检查”用的文件（全部走项目自己的导出代码路径）：
//   T1_SheetPi新建图表.xlsx            应用内新建的 5 种图表（柱/带标签柱/双轴组合/饼/折线）——用 WPS 打开看渲染是否与预览一致
//   T2_dates_原始文件.xlsx            真实 Excel 形态的日期（数值序列号 + 日期格式）
//   T2_dates_经SheetPi打开再保存.xlsx  上面这份经 SheetPi 导入再导出——用 LibreOffice/WPS 看日期是否被移动
// 运行（sheetpi 目录下）：pnpm tsx audit-tools/node/mk-office-fixtures.ts
// 之后：office/lo_csv.sh <文件>（LibreOffice 无头转 CSV 看显示值）；WPS 用 open -a wpsoffice <文件> 人工看
import { fileURLToPath } from "node:url";
import path from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { xlsxToSnapshot, snapshotToXlsx } from "../../src/convert";
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".work", "office", "in");
mkdirSync(OUT, { recursive: true });
const ab = (b: any): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const save = (name: string, buf: ArrayBuffer) => { writeFileSync(path.join(OUT, name), Buffer.from(buf)); console.log("已生成", name, buf.byteLength, "bytes"); };

(async () => {
  // ---- T2：日期往返 ----
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("日期");
  const cases: [string, number, string][] = [
    ["A1", 45292, "yyyy-mm-dd"], ["A2", 45292.5625, "yyyy-mm-dd hh:mm"], ["A3", 45292.875, "yyyy-mm-dd hh:mm"],
  ];
  for (const [addr, serial, fmt] of cases) { const c = ws.getCell(addr); c.value = serial; c.numFmt = fmt; }
  const orig = ab(await wb.xlsx.writeBuffer());
  save("T2_dates_原始文件.xlsx", orig);
  save("T2_dates_经SheetPi打开再保存.xlsx", await snapshotToXlsx(await xlsxToSnapshot(orig)));

  // ---- T1：应用内新建图表 ----
  const wb2 = new ExcelJS.Workbook();
  const d = wb2.addWorksheet("数据");
  d.getCell("A1").value = "月份"; d.getCell("B1").value = "收入"; d.getCell("C1").value = "增长率";
  [["1月", 100, 5], ["2月", 120, 8], ["3月", 90, 6]].forEach((r, i) => r.forEach((v, j) => { d.getCell(i + 2, j + 1).value = v; }));
  const s2: any = await xlsxToSnapshot(ab(await wb2.xlsx.writeBuffer()));
  const range = { startRow: 0, startCol: 0, endRow: 3, endCol: 2, headerRow: true, headerCol: true, dataStartRow: 1, dataStartCol: 1, categoriesCol: 0, valueCols: [1] };
  const mk = (id: string, title: string, kind: string, extra: any, series: any[], anchor: any, rng = range) => ({
    id, sheetId: "sheet1", sheetName: "数据", title, kind, horizontal: false, grouping: "clustered", series, anchor, source: "created", range: rng, ...extra,
  });
  const cats = ["1月", "2月", "3月"];
  s2.__charts = [
    mk("c-bar", "柱图", "bar", {}, [{ name: "收入", categories: cats, values: [100, 120, 90], type: "bar" }], { col: 4, row: 0, width: 480, height: 300 }),
    mk("c-bar-t", "柱图带轴标题和标签", "bar", { style: { dataLabels: true, axisX: "月份", axisY: "金额", dataLabelDecimals: 1, axisDecimals: 2 } },
      [{ name: "收入", categories: cats, values: [100, 120, 90], type: "bar" }], { col: 4, row: 16, width: 480, height: 300 }),
    mk("c-combo", "组合图双轴", "combo", { secondaryAxis: true, style: { axisX: "月份", axisY: "金额", axisY2: "增长率" } },
      [{ name: "收入", categories: cats, values: [100, 120, 90], type: "bar", axis: "primary" },
       { name: "增长率", categories: cats, values: [5, 8, 6], type: "line", axis: "secondary" }],
      { col: 4, row: 32, width: 480, height: 300 }, { ...range, endCol: 2, valueCols: [1, 2] }),
    mk("c-pie", "饼图", "pie", { grouping: "standard", style: { dataLabels: true, dataLabelPosition: "top" } },
      [{ name: "收入", categories: cats, values: [100, 120, 90], type: "pie" }], { col: 4, row: 48, width: 480, height: 300 }),
    mk("c-line", "折线图", "line", { grouping: "standard" }, [{ name: "收入", categories: cats, values: [100, 120, 90], type: "line" }], { col: 4, row: 64, width: 480, height: 300 }),
  ];
  save("T1_SheetPi新建图表.xlsx", await snapshotToXlsx(s2));

})();
