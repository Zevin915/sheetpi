// 数据安全回归：CSV 往返、共享公式、日期小数天、主题色、多级大纲、公式平移
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { readFileSync } from "fs";
import { detectPivotTables, extractPivotParts, xlsxToSnapshot, snapshotToXlsx } from "../src/convert";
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
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("D");
  ws.getCell("A1").value = new Date(2024, 0, 1, 13, 30, 0);
  ws.getCell("A1").numFmt = "yyyy-mm-dd hh:mm";
  const buf = ab(await wb.xlsx.writeBuffer());
  const snap: any = await xlsxToSnapshot(buf);
  assert(Math.abs(snap.sheets[0].cellData[0][0].v - 45292.5625) < 1e-9, "日期保留 13:30 小数天");

  const out = await snapshotToXlsx(snap);
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(out as any);
  const v = wb2.getWorksheet("D")!.getCell("A1").value as Date;
  assert(v instanceof Date && v.getUTCHours() === 13 && v.getUTCMinutes() === 30, "日期时间导出不丢时分");

  assert(shiftFormula("=B2*10", 1, 0) === "=B3*10", "公式行平移");
  assert(shiftFormula("=SUM(A1:B2)+$C$3+Sheet1!D4", 2, 1) === "=SUM(B3:C4)+$C$3+Sheet1!E6", "公式区域/绝对引用/表名平移");
  assert(shiftFormula('=CONCAT("A1",A1)', 1, 0) === '=CONCAT("A1",A2)', "公式字符串内引用不平移");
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
  console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
  if (fail) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
