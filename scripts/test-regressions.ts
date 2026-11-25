// 数据安全回归：CSV 往返、共享公式、日期小数天、主题色、多级大纲、公式平移
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { readFileSync } from "fs";
import { applyTint, detectPivotTables, extractPivotParts, xlsxToSnapshot, snapshotToXlsx } from "../src/convert";
import { buildChartXml } from "../src/chartWrite";
import { buildChartModel, isDateNumberFormat, rangeRawValues } from "../src/charts";
import { csvCellToNumber, csvToSnapshot, snapshotToCsv } from "../src/files";
import { shiftFormula } from "../src/formula";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
function ab(buf: any): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}
async function zipReplace(buffer: ArrayBuffer, path: string, fn: (xml: string) => string): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file(path)!.async("string");
  zip.file(path, fn(xml));
  return (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
}

async function testCsv() {
  assert(csvCellToNumber("007") === null, "CSV 前导零保留文本");
  assert(csvCellToNumber("  ") === null, "CSV 纯空格保留文本");
  assert(csvCellToNumber("1,23") === null, "CSV 非法千分位不转换");
  assert(csvCellToNumber("123456789012345678") === null, "CSV 18 位长数字保留文本");
  assert(csvCellToNumber("1,234.5") === 1234.5, "CSV 合法千分位转数值");
  assert(csvCellToNumber("5") === 5, "CSV 普通整数转数值");

  const text = '编号,值\n007,  \n00123,"1,23"\n123456789012345678,5\n';
  const snap: any = csvToSnapshot("probe.csv", new TextEncoder().encode(text).buffer as ArrayBuffer);
  const cd = snap.sheets[0].cellData;
  assert(cd[1][0].v === "007" && cd[1][0].t === 1, "CSV 007 导入为文本");
  assert(cd[1][1].v === "  " && cd[1][1].t === 1, "CSV 空白导入为文本");
  assert(cd[2][1].v === "1,23", "CSV 1,23 导入为文本");
  assert(cd[3][0].v === "123456789012345678", "CSV 18 位导入为文本");
  assert(cd[3][1].v === 5 && cd[3][1].t === 2, "CSV 普通数字导入为数值");

  const out = snapshotToCsv({
    sheets: [{
      id: "s", name: "S", cellData: {
        0: { 0: { v: "编号" }, 1: { v: "值" } },
        1: { 0: { v: "007" }, 1: { v: 5 } },
        2: { 0: { v: 'a,"b"' }, 1: { v: "line1\nline2" } },
      },
    }],
  });
  assert(out.startsWith("\uFEFF"), "CSV 写出带 UTF-8 BOM");
  assert(out.includes("007") && out.includes('"a,""b"""'), "CSV 写出保留前导零并转义引号");
  assert(out.includes('"line1\nline2"') || out.includes('"line1\r\nline2"'), "CSV 写出带换行单元格");
  let threw = false;
  try { snapshotToCsv({ sheets: [{ id: "a" }, { id: "b" }] }); } catch { threw = true; }
  assert(threw, "CSV 多表写出拒绝");

  // GBK：编号,名称\n1,中文
  const gbk = new Uint8Array([0xB1, 0xE0, 0xBA, 0xC5, 0x2C, 0xC3, 0xFB, 0xB3, 0xC6, 0x0A, 0x31, 0x2C, 0xD6, 0xD0, 0xCE, 0xC4]);
  const gsnap: any = csvToSnapshot("gbk.csv", gbk.buffer as ArrayBuffer);
  assert(gsnap.sheets[0].cellData[0][0].v === "编号", "CSV GBK 自动解码");
}

async function testDateAndFormula() {
  // 按真实 Excel 的存储方式写：数值序列号 + 数字格式。
  // 不能用 new Date(2024, 0, 1, 13, 30)（本地时间）构造：那样“写入方向”和“导入方向”的时区偏差正好抵消，
  // 测不出“导入后整体后移 8 小时”。时区固定为东八区，保证在任意时区的机器上都能复现该问题。
  process.env.TZ = "Asia/Shanghai";
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("D");
  const dates: [string, number, string][] = [
    ["A1", 45292, "yyyy-mm-dd"], // 2024-01-01 纯日期
    ["A2", 45292.5625, "yyyy-mm-dd hh:mm"], // 2024-01-01 13:30
    ["A3", 45292.875, "yyyy-mm-dd hh:mm"], // 2024-01-01 21:00（后移 8 小时会跨到次日）
  ];
  for (const [addr, serial, fmt] of dates) { const c = ws.getCell(addr); c.value = serial; c.numFmt = fmt; }
  const buf = ab(await wb.xlsx.writeBuffer());
  const snap: any = await xlsxToSnapshot(buf);
  const cd = snap.sheets[0].cellData;
  assert(cd[0][0].v === 45292, "纯日期导入不偏移（45292）");
  assert(cd[1][0].v === 45292.5625, "日期时间导入保留 13:30 小数天（45292.5625，不被后移 8 小时）");
  assert(cd[2][0].v === 45292.875, "21:00 的日期时间导入不跨日（45292.875）");

  const out = await snapshotToXlsx(snap);
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(out as any);
  const ws2 = wb2.getWorksheet("D")!;
  const serialOf = (v: any) => (v instanceof Date ? 25569 + v.getTime() / 86400000 : v);
  assert(serialOf(ws2.getCell("A1").value) === 45292, "纯日期导出不偏移（仍为 45292）");
  const v = ws2.getCell("A2").value as Date;
  assert(v instanceof Date && v.getUTCHours() === 13 && v.getUTCMinutes() === 30, "日期时间导出不丢时分");
  assert(serialOf(v) === 45292.5625 && serialOf(ws2.getCell("A3").value) === 45292.875, "日期时间导出序列号与原始一致");

  assert(shiftFormula("=B2*10", 1, 0) === "=B3*10", "公式行平移");
  assert(shiftFormula("=SUM(A1:B2)+$C$3+Sheet1!D4", 2, 1) === "=SUM(B3:C4)+$C$3+Sheet1!E6", "公式区域/绝对引用/表名平移");
  assert(shiftFormula('=CONCAT("A1",A1)', 1, 0) === '=CONCAT("A1",A2)', "公式字符串内引用不平移");
  // 表名长得像单元格引用（Excel 写 Q1 / v1 这类简单表名时不加引号）：表名不动，只平移 "!" 之后的引用
  assert(shiftFormula("=Q1!B2*10", 1, 0) === "=Q1!B3*10", "表名 Q1 不被当成引用平移");
  assert(shiftFormula("=SUM(Q1!A1:A5)+Q1!B1", 2, 0) === "=SUM(Q1!A3:A7)+Q1!B3", "带表名前缀的区域引用");
  assert(shiftFormula("=v1!A1+v2!A1", 1, 0) === "=v1!A2+v2!A2", "表名 v1/v2 保持原样");
  assert(shiftFormula("='My Sheet'!A1:B2", 1, 1) === "='My Sheet'!B2:C3", "带引号含空格的表名");
  assert(shiftFormula("=Q1!A1:B2", 1, 1) === "=Q1!B2:C3", "未加引号表名 + 区域行列同时平移");
  assert(shiftFormula("=FY1!$B$2+Q1!B$2", 1, 0) === "=FY1!$B$2+Q1!B$2", "带表名前缀的绝对引用不动");
  assert(shiftFormula("=Q1!A1+Sheet1!A1", -1, 0) === "=Q1!#REF!+Sheet1!#REF!", "引用出界写 #REF!，表名保留");
}

async function testSharedFormula() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("S");
  ws.getCell("A1").value = 1; ws.getCell("B1").value = 2;
  ws.getCell("A2").value = 10; ws.getCell("B2").value = 20;
  ws.getCell("C1").value = { formula: "A1+B1", result: 3 };
  ws.getCell("C2").value = { formula: "A2+B2", result: 30 };
  const base = ab(await wb.xlsx.writeBuffer());
  const patched = await zipReplace(base, "xl/worksheets/sheet1.xml", (xml) => {
    let x = xml.replace(/<c r="C1"[^>]*>([\s\S]*?)<\/c>/, (m, inner) =>
      `<c r="C1"${m.match(/<c r="C1"([^>]*)>/)?.[1] ?? ""}>${inner.replace(/<f[^>]*>[\s\S]*?<\/f>/, '<f t="shared" ref="C1:C2" si="0">A1+B1</f>')}</c>`);
    x = x.replace(/<c r="C2"[^>]*>([\s\S]*?)<\/c>/, (m, inner) =>
      `<c r="C2"${m.match(/<c r="C2"([^>]*)>/)?.[1] ?? ""}>${inner.replace(/<f[^>]*>[\s\S]*?<\/f>/, '<f t="shared" si="0"/>')}</c>`);
    return x;
  });
  const snap: any = await xlsxToSnapshot(patched);
  assert(snap.sheets[0].cellData[1][2].f === "=A2+B2", "共享公式从属格相对平移");

  // 表名长得像单元格引用（Q1）：只是打开文件，从属格的公式就不能被改坏
  const wbq = new ExcelJS.Workbook();
  wbq.addWorksheet("Q1");
  const sq = wbq.addWorksheet("汇总");
  sq.getCell("A1").value = { formula: "Q1!A1*10", result: 10 };
  sq.getCell("A2").value = { formula: "Q1!A2*10", result: 20 };
  const patchedQ = await zipReplace(ab(await wbq.xlsx.writeBuffer()), "xl/worksheets/sheet2.xml", (xml) => {
    let x = xml.replace(/<c r="A1"[^>]*>([\s\S]*?)<\/c>/, (m, inner) =>
      `<c r="A1">${inner.replace(/<f[^>]*>[\s\S]*?<\/f>/, '<f t="shared" ref="A1:A2" si="0">Q1!A1*10</f>')}</c>`);
    return x.replace(/<c r="A2"[^>]*>([\s\S]*?)<\/c>/, (m, inner) =>
      `<c r="A2">${inner.replace(/<f[^>]*>[\s\S]*?<\/f>/, '<f t="shared" si="0"/>')}</c>`);
  });
  const sdq: any = (await xlsxToSnapshot(patchedQ)).sheets.find((s: any) => s.name === "汇总");
  assert([0, 1].map((r) => sdq.cellData?.[r]?.[0]?.f).join(" ") === "=Q1!A1*10 =Q1!A2*10", "共享公式：表名像单元格引用（Q1）时不被改坏");
}

async function testExternalLink() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("H");
  ws.getCell("A1").value = { text: "示例链接", hyperlink: "https://example.com/path?q=1" } as any;
  const buf = ab(await wb.xlsx.writeBuffer());
  const snap: any = await xlsxToSnapshot(buf);
  assert(snap.sheets[0].cellData[0][0].link === "https://example.com/path?q=1", "外部超链接导入 URL");
  const out = await snapshotToXlsx(snap);
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(out as any);
  const v: any = wb2.getWorksheet("H")!.getCell("A1").value;
  assert(v?.hyperlink === "https://example.com/path?q=1", "外部超链接导出 URL");
}

async function testImages() {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("I");
  const id = wb.addImage({ base64: PNG, extension: "png" });
  ws.addImage(id, "A1:B2");
  const buf = ab(await wb.xlsx.writeBuffer());
  const snap: any = await xlsxToSnapshot(buf);
  assert(snap.__images?.length === 1 && snap.__images[0].base64.length > 0, "图片导入");
  assert(JSON.stringify(snap).length > 0, "图片快照可序列化");
  const out = await snapshotToXlsx(snap);
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(out as any);
  assert(wb2.getWorksheet("I")!.getImages().length === 1, "图片导出");
}

async function testCharts() {
  const b = readFileSync("scripts/fixtures/charts.xlsx");
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const snap: any = await xlsxToSnapshot(ab);
  assert(snap.__charts?.length === 3, `图表导入数量: ${snap.__charts?.length}`);
  assert(snap.__charts?.map((c: any) => c.kind).join(",") === "bar,line,pie", "图表类型 bar/line/pie");
  assert(snap.__charts?.[0]?.series?.[0]?.values?.join(",") === "100,120,90,150", "图表系列数值");
  assert(snap.__charts?.[0]?.sourceSheetName === "数据", "图表数据源 sheet 解析");
  assert(snap.__chartRaw?.[0]?.charts?.length === 3, "图表原始部件");
  const out = await snapshotToXlsx(snap);
  const snap2: any = await xlsxToSnapshot(out);
  assert(snap2.__charts?.length === 3, "图表保存回填后再导入数量");

  // 应用内新建图表：生成 chart OOXML + drawing anchor，保存后可重新解析
  const created: any = {
    id: "created-1", sheetId: "sheet1", sheetName: "数据", title: "新建柱图",
    kind: "bar", horizontal: false, grouping: "stacked",
    series: [
      { name: "收入", categories: ["1月", "2月", "3月", "4月"], values: [100, 120, 90, 150], type: "bar" },
      { name: "成本", categories: ["1月", "2月", "3月", "4月"], values: [60, 70, 50, 80], type: "bar" },
    ],
    anchor: { col: 5, row: 6, width: 480, height: 300 }, source: "created",
    range: { startRow: 0, startCol: 0, endRow: 4, endCol: 2, headerRow: true, headerCol: true, dataStartRow: 1, dataStartCol: 1, categoriesCol: 0, valueCols: [1, 2] },
  };
  snap.__charts.push(created);
  const agg: any = {
    id: "created-agg", sheetId: "sheet1", sheetName: "数据", title: "聚合图",
    kind: "bar", horizontal: false, grouping: "clustered", aggregate: true,
    series: [{ name: "数量", categories: ["1月", "2月"], values: [9, 6], type: "bar" }],
    anchor: { col: 5, row: 20, width: 480, height: 300 }, source: "created",
    range: { startRow: 0, startCol: 0, endRow: 3, endCol: 1, headerRow: true, headerCol: true, dataStartRow: 1, dataStartCol: 1, categoriesCol: 0, valueCols: [1] },
  };
  snap.__charts.push(agg);
  const out2 = await snapshotToXlsx(snap);
  const snap3: any = await xlsxToSnapshot(out2);
  assert(snap3.__charts?.length === 5, "新建图表保存数量");
  const createdBack = snap3.__charts?.find((c: any) => c.title === "新建柱图");
  assert(createdBack?.kind === "bar" && createdBack?.grouping === "stacked", "新建图表类型/堆积保留");
  assert(createdBack?.series?.length === 2 && createdBack?.series[0].values.join(",") === "100,120,90,150", "新建图表系列保留");
  const aggBack = snap3.__charts?.find((c: any) => c.title === "聚合图");
  assert(aggBack?.series?.[0]?.categories?.join(",") === "1月,2月" && aggBack?.series?.[0]?.values?.join(",") === "9,6", "聚合图表 literal 数据保存");
}

async function testChartStyleEdit() {
  const b = readFileSync("scripts/fixtures/charts.xlsx");
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const snap: any = await xlsxToSnapshot(ab);
  const m = snap.__charts[0];
  m.title = "样式图";
  m.kind = "line";
  m.series.forEach((x: any) => { x.type = "line"; });
  m.style = { palette: "warm", colors: ["#E76F51", "#F4A261"], legend: "leftTop", legendInside: true, dataLabels: true, dataLabelPosition: "center", dataLabelDecimals: 1, dataLabelFormat: "wan", subtitle: "副标题", axisX: "月份", axisY: "金额", axisFormat: "percent", axisDecimals: 2 };
  m.edited = true;
  const out = await snapshotToXlsx(snap);
  const back: any = await xlsxToSnapshot(out);
  const first = back.__charts?.[0];
  assert(first?.title === "样式图" && first?.kind === "line", "导入图表编辑类型/标题");
  assert(first?.style?.colors?.[0] === "#E76F51" && first?.style?.legend === "leftTop", "导入图表编辑配色/图例");
  assert(first?.style?.dataLabels === true && first?.style?.axisX === "月份", "图表数据标签/轴标题");
  assert(first?.style?.subtitle === "副标题" && first?.style?.legend === "leftTop" && first?.style?.legendInside === true, "图表副标题/图例位置");
  assert(first?.style?.dataLabelPosition === "center" && first?.style?.dataLabelDecimals === 1 && first?.style?.axisDecimals === 2, "图表标签位置/小数位");
  assert(first?.style?.dataLabelFormat === "wan" && first?.style?.axisFormat === "percent", "图表数值格式扩展保留");
}

async function testChartSheet() {
  const b = readFileSync("scripts/fixtures/chartsheet.xlsx");
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const snap: any = await xlsxToSnapshot(ab);
  assert(snap.__chartsheets?.[0]?.name === "图表页", "chartsheet 导入不崩");
  const out = await snapshotToXlsx(snap);
  const back: any = await xlsxToSnapshot(out);
  assert(back.__chartsheets?.[0]?.name === "图表页", "chartsheet 保存保留");
}

async function testGridlines() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("G");
  ws.getCell("A1").value = "x";
  const buf = ab(await wb.xlsx.writeBuffer());
  const snap: any = await xlsxToSnapshot(buf);
  snap.sheets[0].showGridlines = 0;
  const out = await snapshotToXlsx(snap);
  const back: any = await xlsxToSnapshot(out);
  assert(back.sheets[0].showGridlines === 0, "隐藏网格线往返");
}

async function testMixedChartImage() {
  const b = readFileSync("scripts/fixtures/charts-image.xlsx");
  const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const snap: any = await xlsxToSnapshot(ab);
  assert(snap.__charts?.length === 1, "混合文件图表导入");
  const rawImg = snap.__images?.find((i: any) => i.__rawChart);
  assert(!!rawImg?.base64, "混合文件图片解析");
  const out = await snapshotToXlsx(snap);
  const back: any = await xlsxToSnapshot(out);
  assert(back.__charts?.length === 1 && back.__images?.filter((i: any) => i.__rawChart).length === 1, "混合文件图表+图片保存");
}

async function testConditionalFormatting() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("CF");
  ws.getCell("A1").value = 1; ws.getCell("A2").value = 5; ws.getCell("A3").value = 9;
  ws.addConditionalFormatting({
    ref: "A1:A3",
    rules: [{ type: "cellIs", operator: "greaterThan", formulae: [4], style: { fill: { type: "pattern", pattern: "solid", bgColor: { argb: "FFFF0000" } } } } as any],
  });
  const buf = ab(await wb.xlsx.writeBuffer());
  const snap: any = await xlsxToSnapshot(buf);
  assert(Array.isArray(snap.sheets[0].conditionalFormattings) && snap.sheets[0].conditionalFormattings.length === 1, "条件格式规则导入");
  const out = await snapshotToXlsx(snap);
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(out as any);
  assert(Array.isArray((wb2.getWorksheet("CF") as any).model.conditionalFormattings) &&
    (wb2.getWorksheet("CF") as any).model.conditionalFormattings.length === 1, "条件格式规则导出");
}

async function testExtras() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("S");
  ws.getCell("A1").value = "x";
  ws.getCell("A1").note = "批注内容";
  ws.getCell("A1").dataValidation = { type: "list", formulae: ["a", "b"] };
  wb.definedNames.add("S!$A$1", "MyName");
  await ws.protect("pw", { selectLockedCells: false });
  const buf = ab(await wb.xlsx.writeBuffer());
  const snap: any = await xlsxToSnapshot(buf);
  const sd = snap.sheets[0];
  assert(sd.cellData[0][0].note === "批注内容", "批注导入");
  assert(sd.cellData[0][0].dv?.type === "list", "数据校验导入");
  assert(!!sd.protection?.sheet, "工作表保护导入");
  assert(Array.isArray(snap.__definedNames) && snap.__definedNames[0].name === "MyName", "定义名导入");

  const out = await snapshotToXlsx(snap);
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(out as any);
  const ws2 = wb2.getWorksheet("S")!;
  assert(ws2.getCell("A1").note === "批注内容", "批注导出");
  assert((ws2.getCell("A1") as any).dataValidation?.type === "list", "数据校验导出");
  assert(!!(ws2 as any).model.sheetProtection?.sheet, "工作表保护导出");
  assert(wb2.definedNames.model[0]?.name === "MyName", "定义名导出");
}

async function testAutoFilter() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("F");
  ws.getCell("A1").value = "名称"; ws.getCell("B1").value = "值";
  ws.getCell("A2").value = "甲"; ws.getCell("B2").value = 1;
  ws.getCell("A3").value = "乙"; ws.getCell("B3").value = 2;
  ws.autoFilter = "A1:B3";
  const buf = ab(await wb.xlsx.writeBuffer());
  const snap: any = await xlsxToSnapshot(buf);
  assert(!!snap.sheets[0].autoFilter, "autoFilter 导入");
  const out = await snapshotToXlsx(snap);
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(out as any);
  assert(!!(wb2.getWorksheet("F") as any).autoFilter, "autoFilter 导出");
}

async function testThemeAndOutline() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("T");
  ws.getCell("A1").value = "主题色";
  ws.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFF0000" } } as any;
  ws.getCell("A1").font = { color: { argb: "FF00FF00" } } as any;
  const base = ab(await wb.xlsx.writeBuffer());
  const themed = await zipReplace(base, "xl/styles.xml", (xml) =>
    xml.replace(/<fgColor rgb="FFFF0000"\/>/, '<fgColor theme="4" tint="0.3999755851924192"/>')
       .replace(/<color rgb="FF00FF00"\/>/, '<color theme="5" tint="0.5999938962981048"/>'));
  const snap: any = await xlsxToSnapshot(themed);
  const cell = snap.sheets[0].cellData[0][0];
  assert(!!cell.s && !!snap.styles[cell.s]?.bg?.rgb && !!snap.styles[cell.s]?.cl?.rgb, "theme+tint 颜色导入");
  // OOXML 的 tint 调整的是 HSL 亮度，不是逐通道线性插值；数值取 Excel 主题色的标准色板
  assert(applyTint("ED7D31", 0.4) === "#F4B183", "tint 0.4：ED7D31 → #F4B183（橙，淡色 40%）");
  assert(applyTint("4472C4", 0.4) === "#8FAADC", "tint 0.4：4472C4 → #8FAADC（蓝，淡色 40%）");
  assert(applyTint("4472C4", -0.5) === "#203864", "tint -0.5：4472C4 → #203864（蓝，深色 50%）");
  assert(applyTint("4472C4", 0) === "#4472C4", "tint 0 保持原色");

  const wb2 = new ExcelJS.Workbook();
  const gs = wb2.addWorksheet("G");
  for (let r = 1; r <= 6; r++) gs.getCell(r, 1).value = r;
  gs.getRow(2).outlineLevel = 1;
  gs.getRow(3).outlineLevel = 2;
  gs.getRow(4).outlineLevel = 2;
  gs.getRow(5).outlineLevel = 1;
  const gbuf = ab(await wb2.xlsx.writeBuffer());
  const gsnap: any = await xlsxToSnapshot(gbuf);
  assert(gsnap.__groups.map((g: any) => g.level).join(",") === "1,2,1", "多级大纲导入 level");
  const gout = await snapshotToXlsx(gsnap);
  const wb3 = new ExcelJS.Workbook();
  await wb3.xlsx.load(gout as any);
  const levels = [1, 2, 3, 4, 5, 6].map((r) => (wb3.getWorksheet("G")!.getRow(r) as any).outlineLevel ?? 0).join(",");
  assert(levels === "0,1,2,2,1,0", "多级大纲导出 level");
}

async function testPivotDetection() {
  const zip = new JSZip();
  zip.file("xl/workbook.xml", `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="透视" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
  zip.file("xl/worksheets/sheet1.xml", `<worksheet/>`);
  zip.file("xl/worksheets/_rels/sheet1.xml.rels", `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable1.xml"/></Relationships>`);
  zip.file("xl/pivotTables/pivotTable1.xml", `<pivotTableDefinition name="透视1"/>`);
  zip.file("xl/pivotCache/pivotCacheDefinition1.xml", `<pivotCacheDefinition/>`);
  const buf = (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
  const info = await detectPivotTables(buf);
  assert(info.count === 1 && info.sheets[0] === "透视", "透视表部件检测");
  const none = await detectPivotTables(ab(await new ExcelJS.Workbook().xlsx.writeBuffer()));
  assert(none.count === 0 && none.sheets.length === 0, "普通工作簿无透视表");
}

async function testPivotPassthrough() {
  // 构造最小 pivot OOXML；验证导入提取 + 未编辑保存回填部件/工作簿缓存关系
  const z = new JSZip();
  z.file("xl/workbook.xml", `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="透视" sheetId="1" r:id="rId1"/></sheets><pivotCaches><pivotCache cacheId="5" r:id="rId4"/></pivotCaches></workbook>`);
  z.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition" Target="pivotCache/pivotCacheDefinition1.xml"/></Relationships>`);
  z.file("xl/worksheets/sheet1.xml", `<worksheet/>`);
  z.file("xl/worksheets/_rels/sheet1.xml.rels", `<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable" Target="../pivotTables/pivotTable1.xml"/></Relationships>`);
  z.file("xl/pivotTables/pivotTable1.xml", `<pivotTableDefinition name="P1" cacheId="5"/>`);
  z.file("xl/pivotCache/pivotCacheDefinition1.xml", `<pivotCacheDefinition/>`);
  const raw = await extractPivotParts((await z.generateAsync({ type: "arraybuffer" })) as ArrayBuffer);
  assert(!!raw && raw.parts["xl/pivotTables/pivotTable1.xml"] && raw.relations.length === 1, "pivot 原始部件提取");

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("透视");
  ws.getCell("A1").value = "值";
  const snap: any = await xlsxToSnapshot(ab(await wb.xlsx.writeBuffer()));
  snap.__pivotRaw = raw;
  const out = await snapshotToXlsx(snap);
  const oz = await JSZip.loadAsync(out);
  assert(!!oz.file("xl/pivotTables/pivotTable1.xml") && !!oz.file("xl/pivotCache/pivotCacheDefinition1.xml"), "pivot 部件保存回填");
  assert((await oz.file("xl/workbook.xml")!.async("string")).includes("<pivotCaches"), "pivot 缓存关系保存回填");
  assert((await oz.file("xl/worksheets/_rels/sheet1.xml.rels")!.async("string")).includes("/pivotTable"), "pivot 工作表关系保存回填");
}

async function testChartNumberFormatExport() {
  // 预览按单元格格式显示百分比/千分位，导出的 chart XML 也要用同一个 numFmt
  const model: any = {
    id: "nf", sheetId: "sheet1", sheetName: "数据", title: "格式", kind: "bar", horizontal: false, grouping: "clustered",
    series: [
      { name: "占比", categories: ["1月", "2月"], values: [0.125, 0.25], type: "bar", numberFormat: "0.00%" },
      { name: "金额", categories: ["1月", "2月"], values: [1234567, 2000], type: "bar", numberFormat: "#,##0.00" },
    ],
    anchor: { col: 5, row: 6 }, source: "created",
    style: { dataLabels: true, dataLabelPosition: "top", dataLabelDecimals: 2 },
    range: { startRow: 0, startCol: 0, endRow: 2, endCol: 2, headerRow: true, headerCol: true, dataStartRow: 1, dataStartCol: 1, categoriesCol: 0, valueCols: [1, 2] },
  };
  const xml = buildChartXml(model);
  assert(xml.includes('<c:numFmt formatCode="0.00%" sourceLinked="0"/>'), "图表导出：百分比系列的标签 numFmt");
  assert(xml.includes('<c:numFmt formatCode="#,##0.00" sourceLinked="0"/>'), "图表导出：千分位系列的标签 numFmt");
  const valAx = xml.match(/<c:valAx>[\s\S]*?<\/c:valAx>/)?.[0] ?? "";
  assert(valAx.includes('<c:numFmt formatCode="0.00%" sourceLinked="0"/>'), "图表导出：数值轴沿用百分比格式");
}

async function testMultiTocHyperlinks() {
  // 多张目录表 / 查找结果表：导出时每张都要写各自的内部超链接（新字段 __tocs / __searchLinksAll）
  const cell = (v: any) => ({ v });
  const snap: any = {
    id: "w", name: "多目录.xlsx", styles: {},
    sheetOrder: ["s1", "s2", "toc1", "toc2", "sea1", "sea2"],
    sheets: [
      { id: "s1", name: "数据一", rowCount: 10, columnCount: 5, cellData: { 0: { 0: cell("a") } } },
      { id: "s2", name: "数据二", rowCount: 10, columnCount: 5, cellData: { 0: { 0: cell("b") } } },
      { id: "toc1", name: "目录", rowCount: 10, columnCount: 5, cellData: { 0: { 2: cell("打开") }, 1: { 2: cell("数据一") } } },
      { id: "toc2", name: "目录_2", rowCount: 10, columnCount: 5, cellData: { 0: { 2: cell("打开") }, 1: { 2: cell("数据二") } } },
      { id: "sea1", name: "查找", rowCount: 10, columnCount: 6, cellData: { 0: { 4: cell("打开") }, 1: { 4: cell("数据一") } } },
      { id: "sea2", name: "查找_2", rowCount: 10, columnCount: 6, cellData: { 0: { 4: cell("打开") }, 1: { 4: cell("数据二") } } },
    ],
    __tocs: {
      toc1: { sheetId: "toc1", rows: { 1: "s1" } },
      toc2: { sheetId: "toc2", rows: { 1: "s2" } },
    },
    __toc: { sheetId: "toc2", rows: { 1: "s2" } },
    __searchLinksAll: {
      sea1: { sheetId: "sea1", rows: { 1: { docKey: "k", docName: "多目录.xlsx", sheetId: "s1", row: 2, col: 1 } } },
      sea2: { sheetId: "sea2", rows: { 1: { docKey: "k", docName: "多目录.xlsx", sheetId: "s2", row: 3, col: 2 } } },
    },
    __searchLinks: { sheetId: "sea2", rows: { 1: { docKey: "k", docName: "多目录.xlsx", sheetId: "s2", row: 3, col: 2 } } },
  };
  const sheetXmls = async (buf: ArrayBuffer) => {
    const zip = await JSZip.loadAsync(buf);
    const parts = Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet[^/]+\.xml$/.test(n));
    return Promise.all(parts.map((p) => zip.file(p)!.async("string")));
  };
  const xmls = await sheetXmls(await snapshotToXlsx(snap));
  const withLinks = xmls.filter((x) => x.includes("<hyperlinks>"));
  const total = withLinks.reduce((n, x) => n + (x.match(/<hyperlink /g) ?? []).length, 0);
  assert(withLinks.length === 4 && total === 4, `多目录导出：4 张目录/查找表各写 1 个超链接（表 ${withLinks.length}，链接 ${total}）`);
  assert(withLinks.some((x) => x.includes(`ref="C2"`) && x.includes("location=\"'数据一'!A1\"")), "第一张目录表指向数据一!A1");
  assert(withLinks.some((x) => x.includes(`ref="C2"`) && x.includes("location=\"'数据二'!A1\"")), "第二张目录表指向数据二!A1");
  assert(withLinks.some((x) => x.includes(`ref="E2"`) && x.includes("location=\"'数据一'!B3\"")), "第一张查找表指向具体单元格");
  assert(withLinks.some((x) => x.includes(`ref="E2"`) && x.includes("location=\"'数据二'!C4\"")), "第二张查找表指向具体单元格");

  // 旧字段兼容：没有新字段时行为不变（只写最新一张）
  const old: any = JSON.parse(JSON.stringify(snap));
  delete old.__tocs;
  delete old.__searchLinksAll;
  const oldLinks = (await sheetXmls(await snapshotToXlsx(old))).filter((x) => x.includes("<hyperlinks>"));
  assert(oldLinks.length === 2 && oldLinks.every((x) => x.includes("'数据二'!")), "旧字段兼容：仍只给最新一张表写超链接");

  // 导出 → 重新导入：两张目录表、两张查找表都要还原成 __tocs / __searchLinksAll
  const back: any = await xlsxToSnapshot(await snapshotToXlsx(snap));
  const sheetIdOf = (name: string) => (back.sheets as any[]).find((s) => s.name === name)?.id;
  const nameOfId = new Map<string, string>((back.sheets as any[]).map((s: any) => [s.id, s.name]));
  const tocsBack: any = back.__tocs ?? {};
  assert(Object.keys(tocsBack).length === 2, `重新导入后 __tocs 有 2 张表（实际 ${Object.keys(tocsBack).length}）`);
  const tocBack1 = tocsBack[sheetIdOf("目录")], tocBack2 = tocsBack[sheetIdOf("目录_2")];
  assert(!!tocBack1 && nameOfId.get(tocBack1.rows[1]) === "数据一", "重新导入后第一张目录表指向数据一");
  assert(!!tocBack2 && nameOfId.get(tocBack2.rows[1]) === "数据二", "重新导入后第二张目录表指向数据二");
  assert(back.__toc?.sheetId === sheetIdOf("目录_2") && Object.keys(tocsBack).length === 2, "重新导入后旧字段 __toc 保留最新一张");
  const linksBack: any = back.__searchLinksAll ?? {};
  assert(Object.keys(linksBack).length === 2, `重新导入后 __searchLinksAll 有 2 张表（实际 ${Object.keys(linksBack).length}）`);
  const seaBack1 = linksBack[sheetIdOf("查找")], seaBack2 = linksBack[sheetIdOf("查找_2")];
  assert(!!seaBack1 && nameOfId.get(seaBack1.rows[1].sheetId) === "数据一" && seaBack1.rows[1].row === 2 && seaBack1.rows[1].col === 1, "重新导入后第一张查找表目标单元格正确");
  assert(!!seaBack2 && nameOfId.get(seaBack2.rows[1].sheetId) === "数据二" && seaBack2.rows[1].row === 3 && seaBack2.rows[1].col === 2, "重新导入后第二张查找表目标单元格正确");
}

async function testSmallFileStats() {
  // 3.4 给了 1000×26 的空白网格，但 __stats 必须反映实际内容，否则多表小文件被误判成大文档
  const wb = new ExcelJS.Workbook();
  for (let i = 0; i < 20; i++) {
    const ws = wb.addWorksheet("S" + (i + 1));
    for (let r = 1; r <= 4; r++) { ws.getCell(r, 1).value = "x"; ws.getCell(r, 2).value = r; }
  }
  const snap: any = await xlsxToSnapshot(ab(await wb.xlsx.writeBuffer()));
  const sheets = Object.values(snap.sheets) as any[];
  assert(sheets.length === 20 && sheets.every((s) => s.rowCount >= 1000 && s.columnCount >= 26), "多表小文件每张表仍有 1000×26 网格");
  assert(snap.__stats?.cells === 160, `多表小文件 __stats.cells 按实际内容统计（${snap.__stats?.cells}）`);
  assert(snap.__stats?.rows === 4 && snap.__stats?.cols === 2, `__stats 行列也是实际内容规模（${snap.__stats?.rows}×${snap.__stats?.cols}）`);
}

async function testUnsupportedCharts() {
  // 应用内不渲染散点/雷达等图表：导入快照要带上清单，供界面提示“保存会保留”
  const scatter: any = await xlsxToSnapshot(ab(new Uint8Array(readFileSync("scripts/fixtures/scatter-chart.xlsx"))));
  const list = scatter.__unsupportedCharts;
  assert(Array.isArray(list) && list.some((x: any) => x.type === "scatterChart" && x.sheetName === "散点数据"),
    `导入散点图时列出未支持的图表类型（${JSON.stringify(list)}）`);
  const supported: any = await xlsxToSnapshot(ab(new Uint8Array(readFileSync("scripts/fixtures/charts.xlsx"))));
  assert(!supported.__unsupportedCharts || supported.__unsupportedCharts.length === 0, "全是支持类型的文件没有未支持清单");
}

type FakeCell = { v: any; t?: number; fmt?: string; display?: string };
/** 假的 Univer 工作表，模仿真实接口的两个特点：
 *  带数字格式的单元格 getValues() 返回的是显示文本（"62.0%"、"2024-01-01"），getCellDatas() 才返回原始数值。 */
function fakeSheet(rows: FakeCell[][]) {
  const at = (r: number, c: number) => rows[r]?.[c] ?? null;
  const box = (r0: number, c0: number, nRows: number, nCols: number) => {
    const pick = (r: number, c: number) => at(r0 + r, c0 + c);
    return {
      getRow: () => r0, getColumn: () => c0,
      getValues: () => Array.from({ length: nRows }, (_, r) => Array.from({ length: nCols }, (_, c) => { const x = pick(r, c); return x ? (x.display ?? x.v) : null; })),
      getDisplayValues: () => Array.from({ length: nRows }, (_, r) => Array.from({ length: nCols }, (_, c) => { const x = pick(r, c); return x ? (x.display ?? String(x.v)) : null; })),
      getCellDatas: () => Array.from({ length: nRows }, (_, r) => Array.from({ length: nCols }, (_, c) => { const x = pick(r, c); return x ? { v: x.v, t: x.t ?? 2 } : null; })),
      // 真实接口是先取单元格所在的 1×1 区域，再不带参数地读它的样式
      getCellStyle: () => ({ n: { pattern: pick(0, 0)?.fmt } }),
    };
  };
  const sheet: any = { getSheetId: () => "s1", getSheetName: () => "Sheet1", getRange: box };
  return sheet;
}

/** 视觉走查时发现：百分比 / 日期 / 时长格式的列做图是空图（取到的数值全是 null） */
function testChartRawValues() {
  const T = (v: string): FakeCell => ({ v, t: 1 });
  const sheet = fakeSheet([
    [T("名称"), T("完成率"), T("日期"), T("时长"), T("文本数字"), T("备注")],
    [T("华东"), { v: 0.62, fmt: "0.0%", display: "62.0%" }, { v: 45293, fmt: "yyyy-mm-dd", display: "2024-01-02" }, { v: 0.1, fmt: "[h]:mm", display: "2:24" }, { v: "1,200", t: 1 }, T("甲")],
    [T("华南"), { v: 0.31, fmt: "0.0%", display: "31.0%" }, { v: 45294, fmt: "yyyy-mm-dd", display: "2024-01-03" }, { v: 0.25, fmt: "[h]:mm", display: "6:00" }, { v: "2,400", t: 1 }, T("乙")],
  ]);
  const opt = { kind: "bar" as const, grouping: "grouped" as const, horizontal: false, range: { row: 0, col: 0, rows: 3, cols: 6 } };
  const pct = buildChartModel(sheet, { ...opt, categoryCol: 0, valueCols: [1] });
  assert(!!pct && pct.series[0].values.join() === "0.62,0.31" && pct.range.headerRow === true && pct.series[0].name === "完成率", "百分比格式的列做图：取到原始数值 0.62 / 0.31（之前全是 null，画出空图）");
  assert(pct?.series[0].numberFormat === "0.0%", "百分比格式的列做图：带上单元格的数字格式");
  const date = buildChartModel(sheet, { ...opt, categoryCol: 0, valueCols: [2] });
  assert(!!date && date.series[0].values.join() === "45293,45294", "日期格式的列做图：取到日期序列号");
  const dur = buildChartModel(sheet, { ...opt, categoryCol: 0, valueCols: [3] });
  assert(!!dur && dur.series[0].values.join() === "0.1,0.25", "时长格式的列做图：取到原始数值");
  const txtNum = buildChartModel(sheet, { ...opt, categoryCol: 0, valueCols: [4] });
  assert(!!txtNum && txtNum.series[0].values.join() === "1200,2400", "对照：存成文本的千分位数字（\"1,200\"）仍然能取到数值");
  // 表头行和系列名仍然来自第一行的显示文本
  const named = fakeSheet([[T("名称"), T("完成率")], [T("华东"), { v: 0.62, fmt: "0.0%", display: "62.0%" }]]);
  const m2 = buildChartModel(named, { ...opt, range: { row: 0, col: 0, rows: 2, cols: 2 }, categoryCol: 0, valueCols: [1] });
  assert(!!m2 && m2.range.headerRow === true && m2.series[0].name === "完成率" && m2.series[0].categories.join() === "华东", "系列名（数值列的表头）和分类仍取显示文本，表头行识别不变");
  // 自动选数值列时，百分比列也算数值列
  const auto = buildChartModel(sheet, { ...opt });
  assert(!!auto && auto.series.length === 3 && auto.series.some((s: any) => s.numberFormat === "0.0%") && auto.series.some((s: any) => s.numberFormat === "[h]:mm") && !auto.series.some((s: any) => s.numberFormat === "yyyy-mm-dd"), `不指定数值列时自动选百分比、时长、千分位列，但不自动选日期列（画出来是序列号）；实际选了 ${auto?.series.length} 列：${auto?.series.map((x: any) => x.name).join("、")}`);
  assert(!!date && date.series[0].numberFormat === "yyyy-mm-dd" && !!dur && dur.series[0].numberFormat === "[h]:mm", "日期、时长列也带上单元格的数字格式");
  // 只有两列（日期、销售额）时：日期当分类（横轴），销售额当数值——最常见的图，不能因为日期能取到数值就把它也选成数值系列
  const dated = fakeSheet([[T("日期"), T("销售额")], [{ v: 45293, fmt: "yyyy-mm-dd", display: "2024-01-02" }, { v: 1000, fmt: "#,##0" }], [{ v: 45294, fmt: "yyyy-mm-dd", display: "2024-01-03" }, { v: 2000, fmt: "#,##0" }]]);
  const autoDate = buildChartModel(dated, { ...opt, range: { row: 0, col: 0, rows: 3, cols: 2 } });
  assert(!!autoDate && autoDate.series.length === 1 && autoDate.series[0].name === "销售额" && autoDate.series[0].values.join() === "1000,2000" && autoDate.range.categoriesCol === 0, `两列（日期、销售额）自动选列：日期当分类、销售额当数值（实际系列：${autoDate?.series.map((x: any) => x.name).join("、")}）`);
  assert(isDateNumberFormat("yyyy-mm-dd") && isDateNumberFormat('yyyy"年"m"月"d"日"') && isDateNumberFormat("m/d/yyyy hh:mm") && isDateNumberFormat("yyyy-mm") && isDateNumberFormat("[$-804]yyyy/m/d"), "日期格式的识别：常见的日期、年月、日期时间格式都算");
  assert(!isDateNumberFormat("[h]:mm") && !isDateNumberFormat("[mm]:ss") && !isDateNumberFormat("h:mm") && !isDateNumberFormat("0.0%") && !isDateNumberFormat("#,##0.00") && !isDateNumberFormat("General") && !isDateNumberFormat(undefined), "日期格式的识别：累计时长（[h]:mm、[mm]:ss）、时间、百分比、千分位、常规格式都不算");
  assert(isDateNumberFormat("[Red]yyyy-mm-dd") && isDateNumberFormat('yyyy"年"m"月"'), "日期格式的识别：带颜色、地区修饰的日期格式也算");
  // 对照：整列是文本的列取不到数值
  const textCol = buildChartModel(sheet, { ...opt, categoryCol: 0, valueCols: [5] });
  assert(!!textCol && textCol.series[0].values.every((v: any) => v === null), "对照：文本列仍然没有数值");
  // 没getCellDatas 的旧接口：退回 getValues
  const legacy: any = { getRange: () => ({ getRow: () => 0, getColumn: () => 0, getValues: () => [[1], [2]] }) };
  assert(rangeRawValues(legacy.getRange()).join() === "1,2", "没有 getCellDatas 时退回 getValues");
}

async function main() {
  await testCsv();
  await testDateAndFormula();
  await testSharedFormula();
  await testExternalLink();
  await testAutoFilter();
  await testImages();
  await testCharts();
  await testChartStyleEdit();
  await testChartSheet();
  await testGridlines();
  await testMixedChartImage();
  await testConditionalFormatting();
  await testExtras();
  await testThemeAndOutline();
  await testPivotDetection();
  await testPivotPassthrough();
  await testChartNumberFormatExport();
  await testMultiTocHyperlinks();
  await testSmallFileStats();
  testChartRawValues();
  await testUnsupportedCharts();
  console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
  if (fail) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
