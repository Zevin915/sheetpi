// 透视表 B-b（PB-0 / PB-1 / PB-2）：创建对象模型 + XML 写出器 + 结构解析测试
// 用法：pnpm exec tsx scripts/test-pivot-create.ts
// 前置（仅 PB-2 的磁盘夹具用例需要）：
//   pnpm exec tsx scripts/make-pivot-fixtures.ts && pnpm exec tsx scripts/make-pivot-a-check.ts
// 数据全部为脚本自造的通用假数据，无真实业务数据。
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { xlsxToSnapshot } from "../src/convert";
import { checkPivotPackage } from "../src/pivot/packageCheck";
import {
  buildPivotList,
  parseCacheDefinitionDetail,
  parsePivotsFromRaw,
  parsePivotsFromSnapshot,
  parsePivotTableDetail,
  pivotListFromRaw,
  pivotListFromSnapshot,
  type ParsedPivot,
  type PivotRawLike,
} from "../src/pivot/parse";
import {
  cellRef,
  columnName,
  defaultValueCaption,
  formatRangeRef,
  parseCellRef,
  parseRangeRef,
  pivotError,
  pivotFieldNames,
  pivotHeaderRowCount,
  pivotLocationOffsets,
  rangeRefFromSize,
  validatePivotSpec,
  type PivotGrid,
  type PivotSharedItems,
  type PivotSpec,
} from "../src/pivot/model";
import {
  attachPivotPackage,
  buildCacheDefinition,
  buildCacheRecords,
  buildPivotParts,
  buildPivotTableDefinition,
  estimatePivotLayout,
  scanPivotSharedItems,
} from "../src/pivot/xml";

let ok = 0;
let fail = 0;

function assert(cond: unknown, msg: string): void {
  if (cond) {
    ok++;
    console.log("ok:", msg);
  } else {
    fail++;
    console.error("FAIL:", msg);
  }
}

function assertThrows(fn: () => unknown, pattern: RegExp, msg: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (e) {
    caught = e;
  }
  const text = caught instanceof Error ? caught.message : String(caught);
  assert(caught instanceof Error && pattern.test(text), `${msg}（实际：${text}）`);
}

const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const RT_WORKSHEET = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const RT_PIVOT_TABLE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotTable";
const RT_PIVOT_CACHE_DEF = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/pivotCacheDefinition";
const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// ---------- PB-0：模型与辅助函数 ----------

const sampleGrid: PivotGrid = [
  ["地区", "类别", "季度", "金额"],
  ["东区", "甲", "Q1", 100],
  ["西区", "乙", "Q2", 250.5],
  ["东区", "乙", "Q1", 80],
];

function baseSpec(overrides: Partial<PivotSpec> = {}): PivotSpec {
  return {
    name: "PivotTable1",
    source: { sheet: "明细", ref: "A1:D4" },
    host: { sheet: "透视", cell: "A3" },
    filters: [],
    rows: ["地区"],
    cols: ["季度"],
    values: [{ field: "金额", agg: "sum", caption: "求和项:金额" }],
    layout: "compact",
    rowSubtotals: true,
    rowGrandTotals: true,
    colGrandTotals: true,
    ...overrides,
  };
}

function testModel(): void {
  assert(columnName(1) === "A" && columnName(26) === "Z" && columnName(27) === "AA", "columnName 1/26/27");
  assert(cellRef(11, 21) === "K21", "cellRef(11,21)=K21");
  assert(parseCellRef("$K$21").col === 11 && parseCellRef("$K$21").row === 21, "parseCellRef 支持绝对引用");
  assert(parseRangeRef("A1:D121").ref === "A1:D121", "parseRangeRef 规范化引用");
  assert(formatRangeRef({ col: 1, row: 3 }, { col: 11, row: 21 }) === "A3:K21", "formatRangeRef A3:K21");
  assert(rangeRefFromSize({ col: 1, row: 3 }, 11, 19) === "A3:K21", "rangeRefFromSize 11×19 → A3:K21");
  assertThrows(() => parseCellRef("1A"), /不是合法的 A1/, "非法单元格引用报错");
  assertThrows(() => parseRangeRef("D4:A1"), /起止顺序/, "反向区域报错");

  assert(
    JSON.stringify(pivotFieldNames(sampleGrid)) === JSON.stringify(["地区", "类别", "季度", "金额"]),
    "pivotFieldNames 读首行表头",
  );
  assertThrows(() => pivotFieldNames([["地区", ""]]), /表头为空/, "空表头报错");
  assertThrows(() => pivotFieldNames([["地区", "地区"]]), /重复/, "重名表头报错");

  assert(pivotHeaderRowCount({ cols: [], values: [{ field: "x", agg: "sum", caption: "x" }] }) === 1, "无列字段 1 行表头");
  assert(pivotHeaderRowCount({ cols: ["季度"], values: [{ field: "x", agg: "sum", caption: "x" }] }) === 2, "有列字段 1 值 → 2 行表头");
  assert(
    pivotHeaderRowCount({
      cols: ["季度"],
      values: [
        { field: "x", agg: "sum", caption: "求和项:x" },
        { field: "x", agg: "count", caption: "计数项:x" },
      ],
    }) === 3,
    "有列字段多值 → 3 行表头",
  );
  assert(pivotLocationOffsets(baseSpec()).firstDataRow === 2, "location 偏移 firstDataRow=2（行+列）");

  const validated = validatePivotSpec(baseSpec(), sampleGrid);
  assert(validated.fields.length === 4 && validated.fieldIndex.get("金额") === 3, "validatePivotSpec 返回字段索引");
  assert(validated.sourceRange.ref === "A1:D4" && validated.hostCell.col === 1 && validated.hostCell.row === 3, "validatePivotSpec 区域/宿主解析");
  assertThrows(
    () => validatePivotSpec(baseSpec({ rows: ["不存在"] }), sampleGrid),
    /不存在的字段/,
    "字段不存在报错",
  );
  assertThrows(
    () => validatePivotSpec(baseSpec({ rows: ["地区"], cols: ["地区"] }), sampleGrid),
    /同时出现在/,
    "同一字段跨区报错",
  );
  assertThrows(
    () => validatePivotSpec(baseSpec({ source: { sheet: "明细", ref: "A1:D5" } }), sampleGrid),
    /行数.*不一致/,
    "源区域行数与网格不一致报错",
  );
  assertThrows(
    () => validatePivotSpec(baseSpec({ values: [] }), sampleGrid),
    /值字段至少要有 1 个/,
    "零值字段报错",
  );
  assertThrows(
    () => validatePivotSpec(baseSpec({ values: [{ field: "金额", agg: "sum", caption: "   " }] }), sampleGrid),
    /标题不能为空/,
    "值字段标题为空报错",
  );
  assertThrows(
    () => validatePivotSpec(baseSpec({ source: { sheet: "明细", ref: "A1:D4" } }), [...sampleGrid, ["北区", "甲", "Q1", 1]]),
    /数据行|行数/,
    "源网格行数与引用不一致报错",
  );
  assert(pivotError("#DIV/0!").error === "#DIV/0!", "pivotError 构造错误值");
}

function testDefaultCaptions(): void {
  const cases: ["sum" | "count" | "avg" | "max" | "min", string, string][] = [
    ["sum", "求和项:销售额", "Sum of 销售额"],
    ["count", "计数项:销售额", "Count of 销售额"],
    ["avg", "平均值项:销售额", "Average of 销售额"],
    ["max", "最大值项:销售额", "Max of 销售额"],
    ["min", "最小值项:销售额", "Min of 销售额"],
  ];
  for (const [agg, zh, en] of cases) {
    assert(defaultValueCaption("销售额", agg, "zh-CN") === zh, `defaultValueCaption zh-CN ${agg}`);
    assert(defaultValueCaption("销售额", agg, "en-US") === en, `defaultValueCaption en-US ${agg}`);
  }
  assert(defaultValueCaption("销售额", "sum") === "求和项:销售额", "defaultValueCaption 默认 locale=zh-CN");
  assertThrows(() => defaultValueCaption("  ", "sum", "zh-CN"), /不能为空/, "defaultValueCaption 空字段名报错");
}

// ---------- PB-1 测试辅助：最小工作簿 / 读取部件 ----------

function makeMinimalXlsx(sheetNames: string[], opts: { calcPr?: boolean } = {}): JSZip {
  const zip = new JSZip();
  const sheetOverrides = sheetNames
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("");
  zip.file(
    "[Content_Types].xml",
    `${XML_HEADER}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `${sheetOverrides}</Types>`,
  );
  const sheetTags = sheetNames
    .map((name, i) => `<sheet name="${name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("");
  const calc = opts.calcPr === false ? "" : `<calcPr calcId="171027"/>`;
  zip.file(
    "xl/workbook.xml",
    `${XML_HEADER}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets>${sheetTags}</sheets>${calc}</workbook>`,
  );
  const rels = sheetNames
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="${RT_WORKSHEET}" Target="worksheets/sheet${i + 1}.xml"/>`,
    )
    .join("");
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `${XML_HEADER}<Relationships xmlns="${NS_PKG_REL}">${rels}</Relationships>`,
  );
  sheetNames.forEach((_, i) => {
    zip.file(
      `xl/worksheets/sheet${i + 1}.xml`,
      `${XML_HEADER}<worksheet xmlns="${NS_MAIN}"><sheetData/></worksheet>`,
    );
  });
  return zip;
}

async function readPart(zip: JSZip, path: string): Promise<string | null> {
  const f = zip.file(path);
  return f ? await f.async("string") : null;
}

async function checkPackage(zip: JSZip, label: string): Promise<void> {
  const errors = await checkPivotPackage(zip);
  assert(errors.length === 0, `${label}: 整包校验通过${errors.length ? `（${errors.join("；")}）` : ""}`);
}

// ---------- PB-1：sharedItems 字段类型矩阵 ----------

async function testSharedItemsMatrix(): Promise<void> {
  console.log("== PB-1: sharedItems 字段类型矩阵 ==");
  const typeGrid: PivotGrid = [
    ["文本", "整数", "小数", "布尔", "错误", "混合", "空值", "带空数字", "金额"],
    ["甲", 1, 1.5, true, pivotError("#DIV/0!"), "x", null, 5, 10],
    ["乙", 2, 2.5, false, pivotError("#N/A"), 3, null, 6, 20],
    ["甲", 2, 1.5, true, pivotError("#DIV/0!"), "y", null, null, 30],
  ];
  const typeSpec = (field: string, overrides: Partial<PivotSpec> = {}): PivotSpec =>
    baseSpec({
      source: { sheet: "明细", ref: "A1:I4" },
      rows: [field],
      cols: [],
      filters: [],
      values: [{ field: "金额", agg: "sum", caption: "求和项:金额" }],
      ...overrides,
    });

  const cases: {
    field: string;
    sharedXml: string;
    verify: (si: PivotSharedItems) => unknown;
  }[] = [
    {
      field: "文本",
      sharedXml: `<sharedItems containsString="1" count="2"><s v="甲"/><s v="乙"/></sharedItems>`,
      verify: (si) =>
        si.scanned === true && si.containsString === true && si.containsNumber === undefined && si.containsBlank === undefined,
    },
    {
      field: "整数",
      sharedXml: `<sharedItems containsSemiMixedTypes="0" containsString="0" containsNumber="1" containsInteger="1" count="2"><n v="1"/><n v="2"/></sharedItems>`,
      verify: (si) =>
        si.containsInteger === true &&
        si.containsNumber === true &&
        si.containsString === false &&
        si.containsSemiMixedTypes === false,
    },
    {
      field: "小数",
      sharedXml: `<sharedItems containsSemiMixedTypes="0" containsString="0" containsNumber="1" count="2"><n v="1.5"/><n v="2.5"/></sharedItems>`,
      verify: (si) => si.containsInteger === undefined && si.containsNumber === true && si.containsString === false,
    },
    {
      field: "布尔",
      sharedXml: `<sharedItems count="2"><b v="true"/><b v="false"/></sharedItems>`,
      verify: (si) => si.items.length === 2 && si.items.every((it) => it.kind === "b") && si.containsNumber === undefined,
    },
    {
      field: "错误",
      sharedXml: `<sharedItems count="2"><e v="#DIV/0!"/><e v="#N/A"/></sharedItems>`,
      verify: (si) => si.items.length === 2 && si.items.every((it) => it.kind === "e"),
    },
    {
      field: "混合",
      sharedXml: `<sharedItems containsString="1" containsMixedTypes="1" containsNumber="1" count="3"><s v="x"/><n v="3"/><s v="y"/></sharedItems>`,
      verify: (si) =>
        si.containsMixedTypes === true && si.containsString === true && si.containsNumber === true && si.containsBlank === undefined,
    },
    {
      field: "空值",
      sharedXml: `<sharedItems containsBlank="1" count="1"><m/></sharedItems>`,
      verify: (si) => si.containsBlank === true && si.count === 1 && si.scanned === true,
    },
    {
      field: "带空数字",
      sharedXml: `<sharedItems containsBlank="1" containsMixedTypes="1" containsNumber="1" count="3"><n v="5"/><n v="6"/><m/></sharedItems>`,
      verify: (si) =>
        si.containsBlank === true &&
        si.containsNumber === true &&
        si.containsMixedTypes === true &&
        si.containsInteger === undefined,
    },
  ];

  for (const c of cases) {
    const spec = typeSpec(c.field);
    const shared = scanPivotSharedItems(spec, typeGrid);
    const si = shared.find((s) => s.field === c.field);
    assert(!!si && c.verify(si), `类型矩阵 ${c.field}: 扫描标志正确`);
    const zip = makeMinimalXlsx(["明细", "透视"]);
    const res = await attachPivotPackage(zip, spec, typeGrid);
    const cacheXml = res.parts.cacheDefinitionXml;
    assert(
      cacheXml.includes(`<cacheField name="${c.field}" numFmtId="0">${c.sharedXml}</cacheField>`),
      `类型矩阵 ${c.field}: sharedItems 序列化一致`,
    );
    assert(
      cacheXml.includes(
        `<cacheField name="金额" numFmtId="0"><sharedItems containsBlank="1" count="0"><m/></sharedItems></cacheField>`,
      ),
      `类型矩阵 ${c.field}: 非轴数值字段走空白占位`,
    );
    await checkPackage(zip, `类型矩阵 ${c.field}`);
  }
  const amountShared = scanPivotSharedItems(typeSpec("文本"), typeGrid).find((s) => s.field === "金额");
  assert(
    amountShared?.scanned === false && amountShared.count === 0 && amountShared.containsBlank === true,
    "非轴字段 金额: scanned=false count=0",
  );
  assert(validatePivotSpec(typeSpec("文本"), typeGrid).fields.length === 9, "类型矩阵字段数 9");
}

// ---------- PB-1：7 种布局组合 + 开关分支 ----------

const layoutGrid: PivotGrid = [
  ["地区", "类别", "季度", "金额", "数量"],
  ["东区", "甲", "Q1", 100, 1],
  ["西区", "乙", "Q2", 250, 2],
  ["东区", "乙", "Q1", 80, 3],
  ["南区", "甲", "Q3", 40, 4],
];

function layoutSpec(overrides: Partial<PivotSpec> = {}): PivotSpec {
  return baseSpec({
    source: { sheet: "明细", ref: "A1:E5" },
    rows: ["地区"],
    cols: ["季度"],
    filters: [],
    values: [{ field: "金额", agg: "sum", caption: "求和项:金额" }],
    ...overrides,
  });
}

async function attachLayout(spec: PivotSpec, label: string): Promise<{ zip: JSZip; res: Awaited<ReturnType<typeof attachPivotPackage>> }> {
  const zip = makeMinimalXlsx(["明细", "透视"]);
  const res = await attachPivotPackage(zip, spec, layoutGrid);
  await checkPackage(zip, label);
  const dataFieldTags = res.parts.pivotTableXml.match(/<dataField\b[^>]*\/>/g) ?? [];
  assert(
    dataFieldTags.length === spec.values.length && dataFieldTags.every((tag) => /\bname="[^"]+"/.test(tag)),
    `${label}: 每个 dataField 都有非空 name`,
  );
  return { zip, res };
}

async function testLayoutCombos(): Promise<void> {
  console.log("== PB-1: 7 种布局组合 ==");

  // 1. 单行字段、单值
  {
    const spec = layoutSpec({ rows: ["地区"], cols: [], filters: [] });
    const { res } = await attachLayout(spec, "rowOnly");
    const pt = res.parts.pivotTableXml;
    assert(res.location.ref === "A3:B7", "rowOnly: location A3:B7");
    assert(res.location.firstHeaderRow === 1 && res.location.firstDataRow === 1 && res.location.firstDataCol === 1, "rowOnly: firstDataRow=1");
    assert(pt.includes(`<pivotField axis="axisRow" showAll="0"><items count="4"><item x="0"/><item x="1"/><item x="2"/><item t="default"/></items></pivotField>`), "rowOnly: 行字段 items 3+默认小计");
    assert(pt.includes(`<dataField name="求和项:金额" fld="3" subtotal="sum" baseField="0" baseItem="0"/>`), "rowOnly: dataField 带显式 name");
    assert(!pt.includes("<colFields") && !pt.includes("<pageFields"), "rowOnly: 无 colFields/pageFields");
  }

  // 2. 行 + 列、单值（POI 布局：firstDataRow=2）
  {
    const spec = layoutSpec({ rows: ["地区"], cols: ["季度"], filters: [] });
    const { res } = await attachLayout(spec, "rowCol");
    const pt = res.parts.pivotTableXml;
    assert(res.location.ref === "A3:E8", "rowCol: location A3:E8");
    assert(res.location.firstDataRow === 2, "rowCol: firstDataRow=2");
    assert(pt.includes(`<pivotField axis="axisCol" showAll="0"><items count="4">`), "rowCol: 列字段 items 3+默认小计");
    assert(pt.includes(`<colFields count="1"><field x="2"/></colFields>`), "rowCol: colFields 指向季度");
  }

  // 3. 行 + 页、单值
  {
    const spec = layoutSpec({ rows: ["地区"], cols: [], filters: ["类别"] });
    const { res } = await attachLayout(spec, "rowPage");
    const pt = res.parts.pivotTableXml;
    assert(res.location.ref === "A3:B7", "rowPage: location A3:B7");
    assert(res.location.firstDataRow === 1, "rowPage: firstDataRow=1");
    assert(pt.includes(`<pivotField axis="axisPage" showAll="0"><items count="3">`), "rowPage: 页字段 items 2+默认小计");
    assert(pt.includes(`<pageFields count="1"><pageField fld="1"/></pageFields>`), "rowPage: pageFields 指向类别");
    assert(!pt.includes("<colFields"), "rowPage: 无 colFields");
  }

  // 4. 行 + 列 + 页、单值
  {
    const spec = layoutSpec({ rows: ["地区"], cols: ["季度"], filters: ["类别"] });
    const { res } = await attachLayout(spec, "rowColPage");
    const pt = res.parts.pivotTableXml;
    assert(res.location.ref === "A3:E8", "rowColPage: location A3:E8");
    assert(res.location.firstDataRow === 2, "rowColPage: firstDataRow=2");
    assert(pt.includes(`<pageFields count="1"><pageField fld="1"/></pageFields>`), "rowColPage: pageFields");
    assert(pt.includes(`<colFields count="1"><field x="2"/></colFields>`), "rowColPage: colFields");
    assert(pt.includes(`<pivotFields count="5">`), "rowColPage: pivotFields count=5");
  }

  // 5. 多值（3 个值字段 + 列字段 → 3 行表头、firstDataRow=3）
  {
    const spec = layoutSpec({
      rows: ["地区"],
      cols: ["季度"],
      filters: [],
      values: [
        { field: "金额", agg: "sum", caption: "求和项:金额" },
        { field: "金额", agg: "max", caption: "最大值项:金额" },
        { field: "数量", agg: "min", caption: "最小值项:数量" },
      ],
    });
    const { res } = await attachLayout(spec, "threeValues");
    const pt = res.parts.pivotTableXml;
    assert(res.location.ref === "A3:M9", "threeValues: location A3:M9（13 列 × 7 行）");
    assert(res.location.firstDataRow === 3, "threeValues: firstDataRow=3");
    assert(pt.includes(`<colFields count="2"><field x="2"/><field x="-2"/></colFields>`), "threeValues: 多值追加 field x=-2");
    assert(
      pt.includes(`<dataFields count="3"><dataField name="求和项:金额" fld="3" subtotal="sum" baseField="0" baseItem="0"/><dataField name="最大值项:金额" fld="3" subtotal="max" baseField="0" baseItem="0"/><dataField name="最小值项:数量" fld="4" subtotal="min" baseField="0" baseItem="0"/></dataFields>`),
      "threeValues: dataFields 顺序/聚合映射（max/min）",
    );
    assert(pt.includes(`<pivotField dataField="1" showAll="0"/><pivotField dataField="1" showAll="0"/>`), "threeValues: 值字段 dataField=1 占位");
  }

  // 6. 多行字段（地区 × 类别，带小计）
  {
    const spec = layoutSpec({ rows: ["地区", "类别"], cols: [], filters: [], rowSubtotals: true });
    const { res } = await attachLayout(spec, "multiRows");
    const pt = res.parts.pivotTableXml;
    assert(res.location.ref === "A3:B13", "multiRows: location A3:B13（1+9+1 行）");
    assert(res.location.firstDataRow === 1, "multiRows: firstDataRow=1");
    assert(pt.includes(`<rowFields count="2"><field x="0"/><field x="1"/></rowFields>`), "multiRows: rowFields 顺序");
    assert(pt.includes(`<pivotField axis="axisRow" showAll="0"><items count="4">`), "multiRows: 地区 items 3+默认小计");
    assert(pt.includes(`<pivotField axis="axisRow" showAll="0"><items count="3">`), "multiRows: 类别 items 2+默认小计");
    assert(!pt.includes("defaultSubtotal"), "multiRows: 带小计不写 defaultSubtotal=0");
  }

  // 7. 多行字段（关闭小计）
  {
    const spec = layoutSpec({ rows: ["地区", "类别"], cols: [], filters: [], rowSubtotals: false });
    const { res } = await attachLayout(spec, "multiRowsNoSubtotals");
    const pt = res.parts.pivotTableXml;
    assert(res.location.ref === "A3:B10", "multiRowsNoSubtotals: location A3:B10（1+6+1 行）");
    assert(
      pt.includes(`<pivotField axis="axisRow" showAll="0" defaultSubtotal="0"><items count="3"><item x="0"/><item x="1"/><item x="2"/></items></pivotField>`),
      "multiRowsNoSubtotals: 地区 defaultSubtotal=0 且无默认小计 item",
    );
    assert(
      pt.includes(`<pivotField axis="axisRow" showAll="0" defaultSubtotal="0"><items count="2"><item x="0"/><item x="1"/></items></pivotField>`),
      "multiRowsNoSubtotals: 类别 items 不含 t=default",
    );
    assert(!pt.includes(`<item t="default"/>`), "multiRowsNoSubtotals: 整表无默认小计项");
  }
}

async function testLayoutToggles(): Promise<void> {
  console.log("== PB-1: 总计开关与紧凑布局属性 ==");

  {
    const spec = layoutSpec({ rows: ["地区"], cols: [], filters: [], rowGrandTotals: false });
    const { res } = await attachLayout(spec, "rowGrandTotals=0");
    assert(res.location.ref === "A3:B6", "rowGrandTotals=0: location A3:B6");
    assert(res.parts.pivotTableXml.includes(`rowGrandTotals="0"`), "rowGrandTotals=0: 根属性");
  }
  {
    const spec = layoutSpec({ rows: ["地区"], cols: ["季度"], filters: [], colGrandTotals: false });
    const { res } = await attachLayout(spec, "colGrandTotals=0");
    assert(res.location.ref === "A3:D8", "colGrandTotals=0: location A3:D8");
    assert(res.parts.pivotTableXml.includes(`colGrandTotals="0"`), "colGrandTotals=0: 根属性");
  }

  const zip = makeMinimalXlsx(["明细", "透视"]);
  const res = await attachPivotPackage(zip, layoutSpec(), layoutGrid);
  const pt = res.parts.pivotTableXml;
  assert(
    pt.includes(`createdVersion="3" indent="0" outline="1" outlineData="1"`),
    "紧凑布局：根带 indent=0 outline=1 outlineData=1 createdVersion=3",
  );
  assert(!/compact(?:Data)?=/.test(pt), "紧凑布局：不写 compact/compactData 属性");
  assert(
    !/<pivotField axis="axis(?:Row|Col|Page)"[^>]*(?:compact|outline)=/.test(pt),
    "紧凑布局：行/列/页字段不带 compact/outline 属性",
  );
  assert(pt.includes(`updatedVersion="8" minRefreshableVersion="3"`), "版本号：updatedVersion=8 minRefreshableVersion=3");
  assert(
    pt.includes(`<pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="0" showColStripes="0" showLastColumn="1"/>`),
    "样式：PivotStyleLight16 配置（无条纹，对齐 Excel 样本）",
  );

  const wbXml = (await readPart(zip, "xl/workbook.xml")) ?? "";
  assert(wbXml.includes(`<calcPr calcId="171027"/><pivotCaches><pivotCache cacheId="1" r:id="rId3"/></pivotCaches></workbook>`), "workbook：pivotCaches 落在 calcPr 后、extLst 前（无 extLst 时靠近闭合）");
  const sheetXml = (await readPart(zip, "xl/worksheets/sheet2.xml")) ?? "";
  assert(sheetXml.includes(`xmlns:r="${NS_REL}"`), "worksheet：缺 xmlns:r 时自动补齐");
  assert(sheetXml.includes(`<pivotTableParts count="1"><pivotTablePart r:id="rId1"/></pivotTableParts>`), "worksheet：追加 pivotTableParts");
  const sheetRels = (await readPart(zip, "xl/worksheets/_rels/sheet2.xml.rels")) ?? "";
  assert(
    sheetRels.includes(`<Relationship Id="rId1" Type="${RT_PIVOT_TABLE}" Target="../pivotTables/pivotTable1.xml"/>`),
    "sheet rels：pivotTable 相对路径正确",
  );
  const wbRels = (await readPart(zip, "xl/_rels/workbook.xml.rels")) ?? "";
  assert(
    wbRels.includes(`<Relationship Id="rId3" Type="${RT_PIVOT_CACHE_DEF}" Target="pivotCache/pivotCacheDefinition1.xml"/>`),
    "workbook rels：分配 rId3 指向 pivotCacheDefinition1.xml",
  );
  const ctXml = (await readPart(zip, "[Content_Types].xml")) ?? "";
  assert(
    ctXml.includes(`PartName="/xl/pivotTables/pivotTable1.xml"`) &&
      ctXml.includes(`PartName="/xl/pivotCache/pivotCacheDefinition1.xml"`),
    "[Content_Types]：pivotTable 与 cacheDefinition Override",
  );
  assert(!zip.file("xl/pivotCache/pivotCacheRecords1.xml"), "默认 SaveData=0：不写 records 部件");
  assert(!zip.file("xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels"), "默认 SaveData=0：不写 cacheDefinition rels");
}

// ---------- PB-1：F3 快照对齐（紧凑布局黄金参照） ----------

const F3_PIVOT_TABLE_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n` +
  `<pivotTableDefinition xmlns="${NS_MAIN}" name="PivotTable1" cacheId="1" dataCaption="值" showError="0" updatedVersion="8" minRefreshableVersion="3" showDrill="1" useAutoFormatting="1" pageOverThenDown="0" rowGrandTotals="1" colGrandTotals="1" mergeItem="0" createdVersion="3" indent="0" outline="1" outlineData="1"><location ref="A3:K21" firstHeaderRow="1" firstDataRow="3" firstDataCol="1"/><pivotFields count="4"><pivotField axis="axisRow" showAll="0"><items count="4"><item x="0"/><item x="1"/><item x="2"/><item t="default"/></items></pivotField><pivotField axis="axisRow" showAll="0"><items count="5"><item x="0"/><item x="1"/><item x="2"/><item x="3"/><item t="default"/></items></pivotField><pivotField axis="axisCol" showAll="0"><items count="5"><item x="0"/><item x="1"/><item x="2"/><item x="3"/><item t="default"/></items></pivotField><pivotField dataField="1" showAll="0"/></pivotFields><rowFields count="2"><field x="0"/><field x="1"/></rowFields><rowItems count="1"><i><x/></i></rowItems><colFields count="2"><field x="2"/><field x="-2"/></colFields><colItems count="1"><i/></colItems><dataFields count="2"><dataField name="求和项:销售额" fld="3" subtotal="sum" baseField="0" baseItem="0"/><dataField name="计数项:销售额" fld="3" subtotal="count" baseField="0" baseItem="0"/></dataFields><pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="0" showColStripes="0" showLastColumn="1"/></pivotTableDefinition>`;

function makeF3Grid(): PivotGrid {
  const regions = ["华东", "华北", "华南"];
  const products = ["产品A", "产品B", "产品C", "产品D"];
  const quarters = ["Q1", "Q2", "Q3", "Q4"];
  const grid: PivotGrid = [["区域", "产品", "季度", "销售额"]];
  for (let i = 0; i < 120; i++) {
    grid.push([regions[i % 3], products[Math.floor(i / 3) % 4], quarters[i % 4], ((i * 73 + 19) % 900) + 1]);
  }
  return grid;
}

function f3Spec(): PivotSpec {
  return {
    name: "PivotTable1",
    source: { sheet: "订单明细", ref: "A1:D121" },
    host: { sheet: "透视表", cell: "A3" },
    filters: [],
    rows: ["区域", "产品"],
    cols: ["季度"],
    values: [
      { field: "销售额", agg: "sum", caption: "求和项:销售额" },
      { field: "销售额", agg: "count", caption: "计数项:销售额" },
    ],
    layout: "compact",
    rowSubtotals: true,
    rowGrandTotals: true,
    colGrandTotals: true,
  };
}

async function testF3Snapshot(): Promise<void> {
  console.log("== PB-1: F3 紧凑布局快照对齐 ==");
  const grid = makeF3Grid();
  const spec = f3Spec();
  const zip = makeMinimalXlsx(["订单明细", "透视表"]);
  const res = await attachPivotPackage(zip, spec, grid);
  await checkPackage(zip, "F3 快照");

  assert(res.tableNumber === 1 && res.cacheNumber === 1 && res.cacheId === 1, "F3: 首次接入编号 1/1/1");
  assert(res.location.ref === "A3:K21", "F3: location ref A3:K21");
  assert(res.location.firstHeaderRow === 1 && res.location.firstDataRow === 3 && res.location.firstDataCol === 1, "F3: firstDataRow=3");
  assert(res.parts.headerRows === 3, "F3: 表头 3 行");
  assert(res.parts.sharedItems.map((s) => s.items.length).join(",") === "3,4,4,1", "F3: 扫描唯一值 3/4/4 + 占位 1");
  assert(
    res.parts.sharedItems[3].scanned === false && res.parts.sharedItems[3].count === 0,
    "F3: 销售额（非轴）走空白占位",
  );

  // pivotTable XML：F3 夹具与写出器都带 dataField name，逐字节一致
  assert(res.parts.pivotTableXml === F3_PIVOT_TABLE_XML, "F3: pivotTable 快照对齐（含 dataField name，逐字节一致）");
  const f3DataFields = res.parts.pivotTableXml.match(/<dataField\b[^>]*\/>/g) ?? [];
  assert(
    f3DataFields.length === 2 && f3DataFields.every((tag) => /\bname="[^"]+"/.test(tag)),
    "F3: 每个 dataField 都有非空 name",
  );
  assert(
    res.parts.pivotTableXml.includes(`<dataField name="求和项:销售额" fld="3" subtotal="sum" baseField="0" baseItem="0"/>`) &&
      res.parts.pivotTableXml.includes(`<dataField name="计数项:销售额" fld="3" subtotal="count" baseField="0" baseItem="0"/>`),
    "F3: dataField 显式 name（规避 WPS 值字段标题空白 /「汇总 / 2汇总」）",
  );
  assert(
    !res.parts.pivotTableXml.includes(`compact=`),
    "F3: pivotTable 紧凑布局属性不含 compact",
  );

  // cacheDefinition：根属性与 F3 夹具一致；轴字段写真实 sharedItems，非轴字段与夹具相同
  const cacheXml = res.parts.cacheDefinitionXml;
  assert(
    cacheXml.startsWith(
      `${XML_HEADER}<pivotCacheDefinition xmlns="${NS_MAIN}" saveData="0" refreshOnLoad="1" backgroundQuery="0" createdVersion="3" refreshedVersion="8" minRefreshableVersion="3"><cacheSource type="worksheet"><worksheetSource ref="A1:D121" sheet="订单明细"/></cacheSource><cacheFields count="4">`,
    ),
    "F3: cacheDefinition 根属性与 worksheetSource 对齐夹具",
  );
  assert(
    cacheXml.includes(`<cacheField name="区域" numFmtId="0"><sharedItems containsString="1" count="3"><s v="华东"/><s v="华北"/><s v="华南"/></sharedItems></cacheField>`),
    "F3: 区域 sharedItems 扫描出 3 项文本（夹具为占位）",
  );
  assert(
    cacheXml.includes(`<cacheField name="产品" numFmtId="0"><sharedItems containsString="1" count="4">`) &&
      cacheXml.includes(`<cacheField name="季度" numFmtId="0"><sharedItems containsString="1" count="4">`),
    "F3: 产品/季度 sharedItems 扫描出 4 项文本",
  );
  assert(
    cacheXml.includes(
      `<cacheField name="销售额" numFmtId="0"><sharedItems containsBlank="1" count="0"><m/></sharedItems></cacheField>`,
    ),
    "F3: 销售额 sharedItems 与夹具占位一致",
  );
}

// ---------- PB-1：SaveData=1 records 分支 ----------

async function testSaveDataBranch(): Promise<void> {
  console.log("== PB-1: SaveData=1 records 分支 ==");
  const grid: PivotGrid = [
    ["地区", "金额", "标志"],
    ["东区", 10, true],
    ["西区", 20.5, false],
    ["东区", null, true],
  ];
  const spec = baseSpec({
    source: { sheet: "明细", ref: "A1:C4" },
    rows: ["地区"],
    cols: [],
    filters: [],
    values: [{ field: "金额", agg: "sum", caption: "求和项:金额" }],
  });
  const zip = makeMinimalXlsx(["明细", "透视"]);
  const res = await attachPivotPackage(zip, spec, grid, { saveData: true, refreshOnLoad: false });
  await checkPackage(zip, "SaveData=1");

  assert(res.cacheRecordsPath === "xl/pivotCache/pivotCacheRecords1.xml", "SaveData=1: records 路径");
  const cacheXml = (await readPart(zip, "xl/pivotCache/pivotCacheDefinition1.xml")) ?? "";
  assert(
    cacheXml.startsWith(
      `${XML_HEADER}<pivotCacheDefinition xmlns="${NS_MAIN}" xmlns:r="${NS_REL}" saveData="1" refreshOnLoad="0" backgroundQuery="0" r:id="rId1" createdVersion="3" refreshedVersion="8" minRefreshableVersion="3">`,
    ),
    "SaveData=1: 根属性含 xmlns:r/r:id/refreshOnLoad=0",
  );
  const records = (await readPart(zip, "xl/pivotCache/pivotCacheRecords1.xml")) ?? "";
  assert(records === buildCacheRecords(spec, grid), "SaveData=1: records 部件与纯函数一致");
  assert(records.includes(`<pivotCacheRecords xmlns="${NS_MAIN}" count="3">`), "SaveData=1: records count=3");
  assert(
    records.includes(`<r><x v="0"/><n v="10"/><b v="true"/></r>`) &&
      records.includes(`<r><x v="1"/><n v="20.5"/><b v="false"/></r>`) &&
      records.includes(`<r><x v="0"/><m/><b v="true"/></r>`),
    "SaveData=1: 轴字段用 <x v> 索引，非轴字段内联",
  );
  const cdRels = (await readPart(zip, "xl/pivotCache/_rels/pivotCacheDefinition1.xml.rels")) ?? "";
  assert(
    cdRels.includes(`Target="pivotCacheRecords1.xml"`) && cdRels.includes(`pivotCacheRecords`),
    "SaveData=1: cacheDefinition rels 指向 records",
  );
  const ctXml = (await readPart(zip, "[Content_Types].xml")) ?? "";
  assert(
    ctXml.includes(`PartName="/xl/pivotCache/pivotCacheRecords1.xml"`) &&
      ctXml.includes(`pivotCacheRecords+xml`),
    "SaveData=1: Content_Types 含 records Override",
  );

  const defaultZip = makeMinimalXlsx(["明细", "透视"]);
  const defaultRes = await attachPivotPackage(defaultZip, spec, grid);
  assert(defaultRes.cacheRecordsPath === undefined, "默认 saveData=false: 无 records 路径");
  assert(!defaultZip.file("xl/pivotCache/pivotCacheRecords1.xml"), "默认 saveData=false: zip 无 records 部件");
  assert(
    buildCacheDefinition(spec, grid, { refreshOnLoad: false }).includes(`refreshOnLoad="0"`),
    "buildCacheDefinition 尊重 refreshOnLoad=false",
  );
}

// ---------- PB-1：编号不冲突（已有 2 缓存 / 3 透视表） ----------

async function makeNumberedBaseZip(): Promise<JSZip> {
  const zip = makeMinimalXlsx(["明细", "透视", "Sheet3"]);
  zip.file(
    "xl/workbook.xml",
    `${XML_HEADER}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets>` +
      `<sheet name="明细" sheetId="1" r:id="rId1"/><sheet name="透视" sheetId="2" r:id="rId2"/><sheet name="Sheet3" sheetId="3" r:id="rId3"/>` +
      `</sheets><calcPr calcId="171027"/><pivotCaches><pivotCache cacheId="5" r:id="rId4"/><pivotCache cacheId="9" r:id="rId5"/></pivotCaches></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `${XML_HEADER}<Relationships xmlns="${NS_PKG_REL}">` +
      `<Relationship Id="rId1" Type="${RT_WORKSHEET}" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="${RT_WORKSHEET}" Target="worksheets/sheet2.xml"/>` +
      `<Relationship Id="rId3" Type="${RT_WORKSHEET}" Target="worksheets/sheet3.xml"/>` +
      `<Relationship Id="rId4" Type="${RT_PIVOT_CACHE_DEF}" Target="pivotCache/pivotCacheDefinition1.xml"/>` +
      `<Relationship Id="rId5" Type="${RT_PIVOT_CACHE_DEF}" Target="pivotCache/pivotCacheDefinition2.xml"/>` +
      `</Relationships>`,
  );
  const ct = (await readPart(zip, "[Content_Types].xml")) ?? "";
  const extra =
    [1, 2, 3]
      .map(
        (i) =>
          `<Override PartName="/xl/pivotTables/pivotTable${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotTable+xml"/>`,
      )
      .join("") +
    [1, 2]
      .map(
        (i) =>
          `<Override PartName="/xl/pivotCache/pivotCacheDefinition${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.pivotCacheDefinition+xml"/>`,
      )
      .join("");
  zip.file("[Content_Types].xml", ct.replace("</Types>", `${extra}</Types>`));

  for (let i = 1; i <= 3; i++) {
    const cacheId = i <= 2 ? 5 : 9;
    const cacheRef = i <= 2 ? 1 : 2;
    zip.file(
      `xl/pivotTables/pivotTable${i}.xml`,
      `${XML_HEADER}<pivotTableDefinition xmlns="${NS_MAIN}" name="PivotTable${i}" cacheId="${cacheId}"><location ref="A3:B5" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"/></pivotTableDefinition>`,
    );
    zip.file(
      `xl/pivotTables/_rels/pivotTable${i}.xml.rels`,
      `${XML_HEADER}<Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="${RT_PIVOT_CACHE_DEF}" Target="../pivotCache/pivotCacheDefinition${cacheRef}.xml"/></Relationships>`,
    );
  }
  for (let i = 1; i <= 2; i++) {
    zip.file(
      `xl/pivotCache/pivotCacheDefinition${i}.xml`,
      `${XML_HEADER}<pivotCacheDefinition xmlns="${NS_MAIN}" saveData="0" refreshOnLoad="1" backgroundQuery="0" createdVersion="3" refreshedVersion="8" minRefreshableVersion="3">` +
        `<cacheSource type="worksheet"><worksheetSource ref="A1:B2" sheet="明细"/></cacheSource>` +
        `<cacheFields count="2"><cacheField name="键" numFmtId="0"><sharedItems containsBlank="1" count="0"><m/></sharedItems></cacheField>` +
        `<cacheField name="值" numFmtId="0"><sharedItems containsBlank="1" count="0"><m/></sharedItems></cacheField></cacheFields></pivotCacheDefinition>`,
    );
  }
  zip.file(
    "xl/worksheets/sheet2.xml",
    `${XML_HEADER}<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheetData/>` +
      `<pivotTableParts count="2"><pivotTablePart r:id="rId1"/><pivotTablePart r:id="rId2"/></pivotTableParts></worksheet>`,
  );
  zip.file(
    "xl/worksheets/_rels/sheet2.xml.rels",
    `${XML_HEADER}<Relationships xmlns="${NS_PKG_REL}">` +
      `<Relationship Id="rId1" Type="${RT_PIVOT_TABLE}" Target="../pivotTables/pivotTable1.xml"/>` +
      `<Relationship Id="rId2" Type="${RT_PIVOT_TABLE}" Target="../pivotTables/pivotTable2.xml"/></Relationships>`,
  );
  zip.file(
    "xl/worksheets/_rels/sheet3.xml.rels",
    `${XML_HEADER}<Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="${RT_PIVOT_TABLE}" Target="../pivotTables/pivotTable3.xml"/></Relationships>`,
  );
  return zip;
}

async function testNumbering(): Promise<void> {
  console.log("== PB-1: 已有 2 缓存 / 3 透视表时编号不冲突 ==");
  const zip = await makeNumberedBaseZip();
  await checkPackage(zip, "编号基线（已有 2 缓存 / 3 透视表）");

  const grid: PivotGrid = [
    ["键", "值"],
    ["甲", 1],
  ];
  const spec = baseSpec({
    name: "PivotTable4",
    source: { sheet: "明细", ref: "A1:B2" },
    host: { sheet: "透视", cell: "A3" },
    rows: ["键"],
    cols: [],
    filters: [],
    values: [{ field: "值", agg: "sum", caption: "求和项:值" }],
  });
  const res = await attachPivotPackage(zip, spec, grid);
  await checkPackage(zip, "编号新增后");

  assert(res.tableNumber === 4, "编号：新 pivotTable 顺延为 4");
  assert(res.cacheNumber === 3, "编号：新 cache 部件顺延为 3");
  assert(res.cacheId === 10, "编号：cacheId 取现有最大值 9 + 1 = 10（不是计数 +1）");
  assert(res.pivotTableRelId === "rId3", "编号：宿主表 rels 新 rId=rId3");
  assert(res.cacheWorkbookRelId === "rId6", "编号：workbook rels 新 rId=rId6");
  assert(res.pivotTablePath === "xl/pivotTables/pivotTable4.xml", "编号：pivotTable4 路径");
  assert(res.cacheDefinitionPath === "xl/pivotCache/pivotCacheDefinition3.xml", "编号：cacheDefinition3 路径");

  const wbXml = (await readPart(zip, "xl/workbook.xml")) ?? "";
  assert(
    wbXml.includes(
      `<pivotCaches><pivotCache cacheId="5" r:id="rId4"/><pivotCache cacheId="9" r:id="rId5"/><pivotCache cacheId="10" r:id="rId6"/></pivotCaches>`,
    ),
    "编号：workbook pivotCaches 追加在既有块内",
  );
  const sheet2Xml = (await readPart(zip, "xl/worksheets/sheet2.xml")) ?? "";
  assert(
    sheet2Xml.includes(
      `<pivotTableParts count="3"><pivotTablePart r:id="rId1"/><pivotTablePart r:id="rId2"/><pivotTablePart r:id="rId3"/></pivotTableParts>`,
    ),
    "编号：宿主表 pivotTableParts 保留既有并追加新 rId（count=3）",
  );
  const ptRels = (await readPart(zip, "xl/pivotTables/_rels/pivotTable4.xml.rels")) ?? "";
  assert(
    ptRels.includes(`Target="../pivotCache/pivotCacheDefinition3.xml"`),
    "编号：pivotTable4 rels 指向 cacheDefinition3",
  );
  const wbRels = (await readPart(zip, "xl/_rels/workbook.xml.rels")) ?? "";
  assert(
    wbRels.includes(
      `<Relationship Id="rId6" Type="${RT_PIVOT_CACHE_DEF}" Target="pivotCache/pivotCacheDefinition3.xml"/>`,
    ),
    "编号：workbook rels rId6 指向 cacheDefinition3",
  );
  assert(
    zip.file("xl/pivotTables/pivotTable1.xml") && zip.file("xl/pivotTables/pivotTable2.xml") && zip.file("xl/pivotTables/pivotTable3.xml"),
    "编号：既有 3 张 pivotTable 部件保留",
  );
}

// ---------- PB-1：与既有导入透视表共存（POI 样本） ----------

async function testPoiCoexistence(): Promise<void> {
  console.log("== PB-1: 与既有导入透视表共存（POI 样本） ==");
  const raw = await readFile("tests/fixtures/pivot/reference/ExcelPivotTableSample-apache-poi.xlsx");
  const zip = await JSZip.loadAsync(raw);
  await checkPackage(zip, "POI 样本基线");

  const grid: PivotGrid = [
    ["Field1", "Field2", "Field3"],
    ["a", 1, "2022-01-01"],
    ["b", 2, "2022-01-02"],
    ["c", 3, "2022-01-03"],
  ];
  const spec = baseSpec({
    name: "PivotTable3",
    source: { sheet: "Tabelle1", ref: "A1:C4" },
    host: { sheet: "Tabelle3", cell: "F3" },
    rows: ["Field1"],
    cols: [],
    filters: ["Field2"],
    values: [{ field: "Field3", agg: "count", caption: "计数项:Field3" }],
  });
  const res = await attachPivotPackage(zip, spec, grid);
  await checkPackage(zip, "POI 样本新增第 3 张透视表");

  assert(res.tableNumber === 3 && res.cacheNumber === 3 && res.cacheId === 3, "POI：新增编号 3/3/3（既有 cacheId 0,2）");
  assert(res.location.ref === "F3:G7", "POI：宿主 F3 → F3:G7（3 行数据 + 总计）");
  assert(res.pivotTableRelId === "rId2", "POI：Tabelle3 rels 新增 rId2（已有 rId1）");
  assert(!res.cacheRecordsPath, "POI：新增缓存默认 SaveData=0 不写 records");

  const sheet3Xml = (await readPart(zip, "xl/worksheets/sheet3.xml")) ?? "";
  assert(
    sheet3Xml.includes(
      `<pivotTableParts count="2"><pivotTablePart r:id="rId1"/><pivotTablePart r:id="rId2"/></pivotTableParts>`,
    ),
    "POI：Tabelle3 的 pivotTableParts 同时包含原有 rId1 与新增 rId2",
  );
  const sheet3Rels = (await readPart(zip, "xl/worksheets/_rels/sheet3.xml.rels")) ?? "";
  assert(
    sheet3Rels.includes(`Id="rId1"`) &&
      sheet3Rels.includes(`pivotTable2.xml`) &&
      sheet3Rels.includes(`Id="rId2"`) &&
      sheet3Rels.includes(`pivotTable3.xml`),
    "POI：Tabelle3 rels 原有与新增关系都在",
  );
  const wbXml = (await readPart(zip, "xl/workbook.xml")) ?? "";
  assert(
    wbXml.includes(`<pivotCache cacheId="3"`) &&
      wbXml.indexOf("<calcPr") < wbXml.indexOf("<pivotCaches") &&
      wbXml.indexOf("<pivotCaches") < wbXml.indexOf("<extLst"),
    "POI：workbook pivotCaches 追加 cacheId=3 且顺序 calcPr → pivotCaches → extLst",
  );
  assert(
    wbXml.includes(`cacheId="0"`) && wbXml.includes(`cacheId="2"`) && wbXml.includes(`cacheId="3"`),
    "POI：既有 cacheId 0/2 保留",
  );
  assert(!zip.file("xl/pivotCache/pivotCacheRecords3.xml"), "POI：新增缓存无 records 部件");

  // 再挂一张，验证连续追加编号与宿主表零件累积
  const res2 = await attachPivotPackage(zip, { ...spec, name: "PivotTable4" }, grid);
  await checkPackage(zip, "POI 样本新增第 4 张透视表");
  assert(res2.tableNumber === 4 && res2.cacheNumber === 4 && res2.cacheId === 4, "POI：第二次新增编号 4/4/4");
  assert(res2.pivotTableRelId === "rId3", "POI：第二次新增 sheet rel rId3");
  const sheet3Xml2 = (await readPart(zip, "xl/worksheets/sheet3.xml")) ?? "";
  assert(
    sheet3Xml2.includes(`<pivotTableParts count="3"><pivotTablePart r:id="rId1"/><pivotTablePart r:id="rId2"/><pivotTablePart r:id="rId3"/></pivotTableParts>`),
    "POI：Tabelle3 pivotTableParts 累积到 3 项",
  );
}

// ---------- PB-1：真实 exceljs 工作簿接线 ----------

async function testExcelJsIntegration(): Promise<void> {
  console.log("== PB-1: exceljs 工作簿接线 ==");
  const wb = new ExcelJS.Workbook();
  const data = wb.addWorksheet("明细");
  const rows: (string | number)[][] = [
    ["地区", "季度", "金额"],
    ["东区", "Q1", 100],
    ["西区", "Q2", 200],
    ["东区", "Q2", 50],
  ];
  rows.forEach((row, r) => row.forEach((v, c) => (data.getCell(r + 1, c + 1).value = v)));
  wb.addWorksheet("透视");
  const buf = await wb.xlsx.writeBuffer();
  const zip = await JSZip.loadAsync(buf);

  const grid: PivotGrid = [
    ["地区", "季度", "金额"],
    ["东区", "Q1", 100],
    ["西区", "Q2", 200],
    ["东区", "Q2", 50],
  ];
  const spec = baseSpec({
    source: { sheet: "明细", ref: "A1:C4" },
    host: { sheet: "透视", cell: "A3" },
    rows: ["地区"],
    cols: ["季度"],
    values: [{ field: "金额", agg: "sum", caption: "求和项:金额" }],
  });
  const res = await attachPivotPackage(zip, spec, grid);
  await checkPackage(zip, "exceljs 工作簿");

  assert(res.tableNumber === 1 && res.cacheNumber === 1 && res.cacheId === 1, "exceljs：首次接入编号 1/1/1");
  assert(res.location.ref === "A3:D7", "exceljs：location A3:D7（2 地区 × 2 季度）");
  const wbXml = (await readPart(zip, "xl/workbook.xml")) ?? "";
  assert(wbXml.includes("<pivotCaches>") && wbXml.includes(`cacheId="1"`), "exceljs：workbook.xml 写入 pivotCaches");
  const sheet2Xml = (await readPart(zip, "xl/worksheets/sheet2.xml")) ?? "";
  assert(sheet2Xml.includes("<pivotTableParts count=\"1\">"), "exceljs：宿主表写入 pivotTableParts");
}

// ---------- PB-1：纯函数分支、转义与错误 ----------

async function testPureFunctionsAndErrors(): Promise<void> {
  console.log("== PB-1: 纯函数分支 / 转义 / 错误 ==");
  const grid: PivotGrid = [
    ["字段&<1>", "金额"],
    ["甲&乙", 1],
    ["丙", 2],
  ];
  const spec = baseSpec({
    name: `透视<1>&"表"`,
    source: { sheet: "数据&明细", ref: "A1:B3" },
    host: { sheet: "透视", cell: "A3" },
    rows: ["字段&<1>"],
    cols: [],
    filters: [],
    values: [{ field: "金额", agg: "sum", caption: `求和项:金额&<x>` }],
  });
  const parts = buildPivotParts(spec, grid);
  assert(
    parts.cacheDefinitionXml.includes(`<cacheField name="字段&amp;&lt;1&gt;" numFmtId="0">`),
    "转义：cacheField name",
  );
  assert(parts.cacheDefinitionXml.includes(`<s v="甲&amp;乙"/>`), "转义：sharedItems 字符串值");
  assert(
    parts.cacheDefinitionXml.includes(`<worksheetSource ref="A1:B3" sheet="数据&amp;明细"/>`),
    "转义：worksheetSource sheet",
  );
  assert(parts.pivotTableXml.includes(`name="透视&lt;1&gt;&amp;&quot;表&quot;"`), "转义：pivotTable name");
  assert(parts.pivotTableXml.includes(`name="求和项:金额&amp;&lt;x&gt;"`), "转义：dataField caption");
  assert(parts.location.ref === "A3:B6", "buildPivotParts: 布局 A3:B6（1+2+1 行）");

  const shared = scanPivotSharedItems(spec, grid);
  const overridden = buildPivotTableDefinition(spec, shared, {
    cacheId: 7,
    dataCaption: "Values",
    locationRef: "C5:D9",
  });
  assert(
    overridden.includes(`cacheId="7"`) &&
      overridden.includes(`dataCaption="Values"`) &&
      overridden.includes(`<location ref="C5:D9"`),
    "buildPivotTableDefinition: 选项覆盖 cacheId/dataCaption/locationRef",
  );
  assert(
    buildCacheDefinition(spec, grid).includes(`saveData="0" refreshOnLoad="1"`),
    "buildCacheDefinition: 默认 SaveData=0 + refreshOnLoad=1",
  );
  assert(
    buildCacheRecords(spec, grid).includes(`<pivotCacheRecords xmlns="${NS_MAIN}" count="2">`),
    "buildCacheRecords: count 与数据行一致",
  );

  const layout = estimatePivotLayout(spec, shared);
  assert(layout.totalCols === 2 && layout.totalRows === 4, "estimatePivotLayout: 2 列 × 4 行");

  assertThrows(
    () => buildPivotTableDefinition(baseSpec({ rows: ["不存在"] }), scanPivotSharedItems(baseSpec(), sampleGrid)),
    /缺少字段|不存在的字段/,
    "buildPivotTableDefinition: 缺字段报错",
  );
  assertThrows(
    () =>
      buildPivotTableDefinition(
        baseSpec({ values: [{ field: "金额", agg: "median" as never, caption: "中位数项:金额" }] }),
        scanPivotSharedItems(baseSpec(), sampleGrid),
      ),
    /不支持的聚合方式/,
    "buildPivotTableDefinition: 未知聚合报错",
  );
  const badGrid: PivotGrid = [
    ["分类", "金额"],
    ["甲", 1],
    [Number.NaN, 2],
  ];
  assertThrows(
    () =>
      buildPivotParts(
        baseSpec({
          source: { sheet: "明细", ref: "A1:B3" },
          rows: ["分类"],
          cols: [],
          filters: [],
        }),
        badGrid,
      ),
    /有限数/,
    "轴上 NaN 数值报错",
  );
  const badTypeGrid: PivotGrid = [
    ["分类", "金额"],
    ["甲", 1],
    [{ weird: true } as unknown as string, 2],
  ];
  assertThrows(
    () =>
      buildPivotParts(
        baseSpec({
          source: { sheet: "明细", ref: "A1:B3" },
          rows: ["分类"],
          cols: [],
          filters: [],
          values: [{ field: "金额", agg: "sum", caption: "求和项:金额" }],
        }),
        badTypeGrid,
      ),
    /不支持的单元格值类型/,
    "轴字段出现不支持的值类型报错",
  );
}

// ---------- PB-2：解析器扩展（夹具结构解析 / 重算支持判定 / pivot-list 数据来源） ----------

type ParseExpectedValue = {
  field: string;
  agg: "sum" | "count" | "avg" | "max" | "min" | null;
  rawSubtotal: string;
  caption: string;
};

interface ParseExpectation {
  name: string;
  hostSheet: string;
  hostCell: string;
  sourceSheet: string;
  sourceRef: string;
  filters: string[];
  cols: string[];
  rows: string[];
  values: ParseExpectedValue[];
  layout: { compact: boolean; compactData: boolean; outline: boolean; outlineData: boolean; indent: number };
  rowGrandTotals: boolean;
  colGrandTotals: boolean;
  rowSubtotals: boolean;
  colSubtotals: boolean;
  rowFieldFlags: { name: string; compact: boolean; outline: boolean; subtotals: boolean }[];
  colFieldFlags: { name: string; compact: boolean; outline: boolean; subtotals: boolean }[];
  locationRef: string;
  locationOffsets: { firstHeaderRow: number; firstDataRow: number; firstDataCol: number };
  recalcSupported: boolean;
}

const REVENUE_SUM: ParseExpectedValue = {
  field: "销售额", agg: "sum", rawSubtotal: "sum", caption: "求和项:销售额",
};
const REVENUE_COUNT: ParseExpectedValue = {
  field: "销售额", agg: "count", rawSubtotal: "count", caption: "计数项:销售额",
};
const DEFAULT_LAYOUT = { compact: true, compactData: true, outline: false, outlineData: false, indent: 1 };
const F3_LAYOUT = { compact: true, compactData: true, outline: true, outlineData: true, indent: 0 };
const DEFAULT_LOC_OFFSETS = { firstHeaderRow: 1, firstDataRow: 1, firstDataCol: 1 };
const F3_LOC_OFFSETS = { firstHeaderRow: 1, firstDataRow: 3, firstDataCol: 1 };

const F1_EXPECTED: ParseExpectation = {
  name: "PivotTable1",
  hostSheet: "透视表",
  hostCell: "A3",
  sourceSheet: "订单明细",
  sourceRef: "A1:D121",
  filters: [],
  cols: [],
  rows: ["区域"],
  values: [REVENUE_SUM],
  layout: DEFAULT_LAYOUT,
  rowGrandTotals: true,
  colGrandTotals: true,
  rowSubtotals: false,
  colSubtotals: false,
  rowFieldFlags: [{ name: "区域", compact: false, outline: false, subtotals: false }],
  colFieldFlags: [],
  locationRef: "A3:B7",
  locationOffsets: DEFAULT_LOC_OFFSETS,
  recalcSupported: true,
};

function expectedF1(over: Partial<ParseExpectation> = {}): ParseExpectation {
  return { ...F1_EXPECTED, ...over };
}
function expectedF2(): ParseExpectation {
  return expectedF1({
    filters: ["季度"],
    rows: ["产品"],
    rowFieldFlags: [{ name: "产品", compact: false, outline: false, subtotals: false }],
    locationRef: "A3:B8",
  });
}
function expectedF3(): ParseExpectation {
  return expectedF1({
    cols: ["季度"],
    rows: ["区域", "产品"],
    values: [REVENUE_SUM, REVENUE_COUNT],
    layout: F3_LAYOUT,
    rowSubtotals: true,
    colSubtotals: true,
    rowFieldFlags: [
      { name: "区域", compact: true, outline: true, subtotals: true },
      { name: "产品", compact: true, outline: true, subtotals: true },
    ],
    colFieldFlags: [{ name: "季度", compact: true, outline: true, subtotals: true }],
    locationRef: "A3:K21",
    locationOffsets: F3_LOC_OFFSETS,
  });
}
function expectedF4a(): ParseExpectation {
  return expectedF1({ hostSheet: "透视表1", sourceSheet: "订单明细1" });
}
function expectedF4b(over: Partial<ParseExpectation> = {}): ParseExpectation {
  return expectedF1({ name: "PivotTable2", hostSheet: "透视表2", sourceSheet: "订单明细2", ...over });
}

function compareParsedPivot(actual: ParsedPivot, exp: ParseExpectation, label: string): void {
  assert(actual.name === exp.name, `${label}：名称 ${exp.name}`);
  assert(actual.host.sheet === exp.hostSheet && actual.hostSheet === exp.hostSheet, `${label}：宿主表 ${exp.hostSheet}`);
  assert(actual.host.cell === exp.hostCell, `${label}：宿主左上角 ${exp.hostCell}`);
  assert(
    actual.source.sheet === exp.sourceSheet && actual.source.ref === exp.sourceRef,
    `${label}：源区域 ${exp.sourceSheet}!${exp.sourceRef}`,
  );
  assert(JSON.stringify(actual.filters) === JSON.stringify(exp.filters), `${label}：筛选字段 [${exp.filters.join(",")}]`);
  assert(JSON.stringify(actual.cols) === JSON.stringify(exp.cols), `${label}：列字段 [${exp.cols.join(",")}]`);
  assert(JSON.stringify(actual.rows) === JSON.stringify(exp.rows), `${label}：行字段 [${exp.rows.join(",")}]`);
  const gotValues = actual.values.map((v) => ({
    field: v.field, agg: v.agg, rawSubtotal: v.rawSubtotal, caption: v.caption,
  }));
  assert(JSON.stringify(gotValues) === JSON.stringify(exp.values), `${label}：值字段（顺序/聚合/标题）`);
  assert(JSON.stringify(actual.layoutFlags) === JSON.stringify(exp.layout), `${label}：布局标志`);
  assert(
    actual.rowGrandTotals === exp.rowGrandTotals && actual.colGrandTotals === exp.colGrandTotals,
    `${label}：行列总计开关`,
  );
  assert(
    actual.rowSubtotals === exp.rowSubtotals && actual.colSubtotals === exp.colSubtotals,
    `${label}：分类汇总开关`,
  );
  const gotRowFlags = actual.rowFields.map((f) => ({
    name: f.name, compact: f.compact, outline: f.outline, subtotals: f.subtotals,
  }));
  assert(JSON.stringify(gotRowFlags) === JSON.stringify(exp.rowFieldFlags), `${label}：行字段布局/小计标志`);
  const gotColFlags = actual.colFields.map((f) => ({
    name: f.name, compact: f.compact, outline: f.outline, subtotals: f.subtotals,
  }));
  assert(JSON.stringify(gotColFlags) === JSON.stringify(exp.colFieldFlags), `${label}：列字段布局/小计标志`);
  assert(actual.locationRef === exp.locationRef, `${label}：location ref ${exp.locationRef}`);
  assert(
    JSON.stringify(actual.locationOffsets) === JSON.stringify(exp.locationOffsets),
    `${label}：location 偏移`,
  );
  assert(
    JSON.stringify(actual.sourceFields) === JSON.stringify(["区域", "产品", "季度", "销售额"]),
    `${label}：源字段顺序`,
  );
  assert(actual.recalc.supported === exp.recalcSupported, `${label}：应用内重算支持=${exp.recalcSupported}`);
  assert(
    exp.recalcSupported ? actual.recalc.reasons.length === 0 : actual.recalc.reasons.length > 0,
    `${label}：重算原因列表`,
  );
}

async function testPivotParserFixtures(): Promise<void> {
  console.log("== PB-2: 夹具解析（F1/F1s/F2/F2s/F3/F3s/F4 + current + a） ==");
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const dir = join(repoRoot, "public", "test-assets", "pivot");
  if (!existsSync(dir)) {
    assert(false, "夹具目录 public/test-assets/pivot 存在（先跑 make-pivot-fixtures.ts 与 make-pivot-a-check.ts）");
    return;
  }
  const cases: { file: string; expected: ParseExpectation[] }[] = [
    { file: "F1.xlsx", expected: [expectedF1()] },
    { file: "F1s.xlsx", expected: [expectedF1()] },
    { file: "F2.xlsx", expected: [expectedF2()] },
    { file: "F2s.xlsx", expected: [expectedF2()] },
    { file: "F3.xlsx", expected: [expectedF3()] },
    { file: "F3s.xlsx", expected: [expectedF3()] },
    { file: "F4.xlsx", expected: [expectedF4a(), expectedF4b()] },
    { file: "current/F1-current.xlsx", expected: [expectedF1()] },
    { file: "current/F3-current.xlsx", expected: [expectedF3()] },
    { file: "current/F4-current.xlsx", expected: [expectedF4a(), expectedF4b()] },
    { file: "a/A-T3-edited.xlsx", expected: [expectedF1()] },
    { file: "a/A-T5-src-renamed.xlsx", expected: [expectedF1({ sourceSheet: "数据改名" })] },
    { file: "a/A-T6-host-renamed.xlsx", expected: [expectedF1({ hostSheet: "报表改名" })] },
    { file: "a/A-T8-drop-host.xlsx", expected: [expectedF4b({ locationRef: "A3:B6" })] },
    { file: "a/A-T10-relocated.xlsx", expected: [expectedF1({ sourceSheet: "备份数据" })] },
  ];
  for (const { file, expected } of cases) {
    const p = join(dir, file);
    if (!existsSync(p)) {
      assert(false, `夹具存在 ${file}（先跑 make-pivot-fixtures.ts 与 make-pivot-a-check.ts）`);
      continue;
    }
    const buf = readFileSync(p);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    const snap: any = await xlsxToSnapshot(ab);
    const pivots = parsePivotsFromSnapshot(snap);
    assert(pivots.length === expected.length, `${file}：解析出 ${expected.length} 张透视表（实际 ${pivots.length}）`);
    expected.forEach((exp, i) => {
      if (pivots[i]) compareParsedPivot(pivots[i], exp, `${file}#${i + 1}`);
    });
    const fromRaw = parsePivotsFromRaw(snap?.__pivotRaw ?? null);
    assert(JSON.stringify(fromRaw) === JSON.stringify(pivots), `${file}：raw 入口与 snapshot 入口结果一致`);
    const items = pivotListFromSnapshot(snap);
    assert(JSON.stringify(pivotListFromRaw(snap?.__pivotRaw ?? null)) === JSON.stringify(items), `${file}：pivot-list raw 入口一致`);
    assert(JSON.stringify(buildPivotList(pivots)) === JSON.stringify(items), `${file}：pivot-list 与解析结果一致`);
    assert(JSON.stringify(JSON.parse(JSON.stringify(items))) === JSON.stringify(items), `${file}：pivot-list 结果可 JSON 往返`);
    expected.forEach((exp, i) => {
      const item = items[i];
      if (!item) return;
      assert(
        item.name === exp.name &&
          item.hostSheet === exp.hostSheet &&
          item.hostCell === exp.hostCell &&
          item.sourceSheet === exp.sourceSheet &&
          item.sourceRef === exp.sourceRef &&
          JSON.stringify(item.filters) === JSON.stringify(exp.filters) &&
          JSON.stringify(item.cols) === JSON.stringify(exp.cols) &&
          JSON.stringify(item.rows) === JSON.stringify(exp.rows) &&
          JSON.stringify(item.values.map((v) => ({
            field: v.field, agg: v.agg, rawSubtotal: v.rawSubtotal, caption: v.caption,
          }))) === JSON.stringify(exp.values) &&
          item.recalc.supported === exp.recalcSupported,
        `${file}#${i + 1}：pivot-list 字段（名称/宿主/源区域/四区/值标题/重算）`,
      );
    });
  }
}

const PARSE_CACHE_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" saveData="0" refreshOnLoad="1"><cacheSource type="worksheet"><worksheetSource ref="A1:C4" sheet="明细"/></cacheSource><cacheFields count="2"><cacheField name="类别" numFmtId="0"><sharedItems containsString="1" count="0"/></cacheField><cacheField name="金额" numFmtId="0"><sharedItems containsNumber="1" count="0"/></cacheField></cacheFields></pivotCacheDefinition>`;

const PARSE_TABLE_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="PivotTable1" cacheId="1" dataCaption="值" rowGrandTotals="1" colGrandTotals="1"><location ref="A3:B6" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"/><pivotFields count="2"><pivotField axis="axisRow" showAll="0"><items count="1"><item t="default"/></items></pivotField><pivotField dataField="1" showAll="0"/></pivotFields><rowFields count="1"><field x="0"/></rowFields><colItems count="1"><i/></colItems><dataFields count="1"><dataField name="求和项:金额" fld="1" subtotal="sum"/></dataFields></pivotTableDefinition>`;

const PARSE_TABLE_PATH = "xl/pivotTables/pivotTable1.xml";
const PARSE_CACHE_PATH = "xl/pivotCache/pivotCacheDefinition1.xml";

function b64utf8(s: string): string {
  return Buffer.from(s, "utf8").toString("base64");
}

function makeMinimalPivotRaw(opts: { tableXml?: string; cacheXml?: string; includeMeta?: boolean } = {}): PivotRawLike {
  const tableXml = opts.tableXml ?? PARSE_TABLE_XML;
  const cacheXml = opts.cacheXml ?? PARSE_CACHE_XML;
  const parts: Record<string, string> = {
    [PARSE_TABLE_PATH]: b64utf8(tableXml),
    "xl/pivotTables/_rels/pivotTable1.xml.rels": b64utf8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RT_PIVOT_CACHE_DEF}" Target="../pivotCache/pivotCacheDefinition1.xml"/></Relationships>`,
    ),
    [PARSE_CACHE_PATH]: b64utf8(cacheXml),
  };
  const raw: PivotRawLike = {
    parts,
    relations: [{ sheet: "透视", type: RT_PIVOT_TABLE, target: "../pivotTables/pivotTable1.xml" }],
    sheetIds: { "透视": "sheet2" },
  };
  if (opts.includeMeta !== false) {
    raw.caches = [{ cacheId: "1", path: PARSE_CACHE_PATH }];
    raw.tables = [{
      name: "PivotTable1",
      path: PARSE_TABLE_PATH,
      cacheId: "1",
      hostSheet: "透视",
      hostSheetId: "sheet2",
    }];
  }
  return raw;
}

const PARSE_CATEGORY_FIELD = `<cacheField name="类别" numFmtId="0"><sharedItems containsString="1" count="0"/></cacheField>`;
const PARSE_AMOUNT_FIELD = `<cacheField name="金额" numFmtId="0"><sharedItems containsNumber="1" count="0"/></cacheField>`;

function testPivotParserRecalcSupport(): void {
  console.log("== PB-2: 应用内重算支持判定（构造最小 XML/部件） ==");

  const baseDetail = parsePivotTableDetail(PARSE_TABLE_XML);
  assert(
    baseDetail.name === "PivotTable1" &&
      baseDetail.pivotFields.length === 2 &&
      baseDetail.rowFieldIndexes[0] === 0 &&
      baseDetail.dataFields[0]?.fld === "1" &&
      baseDetail.rowGrandTotals && baseDetail.colGrandTotals,
    "pivotTable XML 直接解析：字段 / 行字段 / 值字段 / 总计",
  );

  const base = parsePivotsFromRaw(makeMinimalPivotRaw());
  assert(base.length === 1, "最小透视表：解析出 1 张");
  const p0 = base[0];
  assert(p0 && p0.name === "PivotTable1" && p0.hostSheet === "透视" && p0.host.cell === "A3", "最小透视表：名称 / 宿主");
  assert(p0 && p0.source.sheet === "明细" && p0.source.ref === "A1:C4", "最小透视表：源区域");
  assert(
    p0 && p0.filters.length === 0 && p0.cols.length === 0 && JSON.stringify(p0.rows) === JSON.stringify(["类别"]),
    "最小透视表：四区字段与顺序",
  );
  assert(
    p0 && p0.values.length === 1 && p0.values[0].field === "金额" && p0.values[0].agg === "sum" &&
      p0.values[0].caption === "求和项:金额" && p0.values[0].showDataAs === "normal",
    "最小透视表：值字段聚合 / 标题 / showDataAs",
  );
  assert(
    p0 && p0.layoutFlags.compact && p0.layoutFlags.compactData && !p0.layoutFlags.outline &&
      !p0.layoutFlags.outlineData && p0.layoutFlags.indent === 1,
    "最小透视表：布局标志默认值",
  );
  assert(
    p0 && p0.rowGrandTotals && p0.colGrandTotals && p0.rowSubtotals && !p0.colSubtotals,
    "最小透视表：总计 / 分类汇总默认开关",
  );
  assert(p0 && p0.recalc.supported && p0.recalc.reasons.length === 0, "最小透视表：支持应用内重算");

  const derived = parsePivotsFromRaw(makeMinimalPivotRaw({ includeMeta: false }));
  assert(
    derived.length === 1 && derived[0].name === "PivotTable1" && derived[0].host.sheet === "透视" &&
      derived[0].source.sheet === "明细" && derived[0].recalc.supported,
    "最小透视表：缺 caches/tables 元数据时可按关系反推",
  );

  // 总计 / 分类汇总开关关闭
  const offTable = PARSE_TABLE_XML
    .replace('rowGrandTotals="1" colGrandTotals="1"', 'rowGrandTotals="0" colGrandTotals="0"')
    .replace('<pivotField axis="axisRow" showAll="0">', '<pivotField axis="axisRow" showAll="0" defaultSubtotal="0" subtotalTop="0">');
  const off = parsePivotsFromRaw(makeMinimalPivotRaw({ tableXml: offTable }))[0];
  assert(off && !off.rowGrandTotals && !off.colGrandTotals, "总计开关关闭被解析");
  assert(off && !off.rowSubtotals && off.rowSubtotalTop, "字段 defaultSubtotal=0 → 行分类汇总关闭");
  const topOffTable = PARSE_TABLE_XML.replace(
    '<pivotField axis="axisRow" showAll="0">',
    '<pivotField axis="axisRow" showAll="0" subtotalTop="0">',
  );
  const topOff = parsePivotsFromRaw(makeMinimalPivotRaw({ tableXml: topOffTable }))[0];
  assert(topOff && topOff.rowSubtotals && !topOff.rowSubtotalTop, "字段 subtotalTop=0 → 行小计在底部");

  // 日期分组
  const dateCache = PARSE_CACHE_XML.replace(
    PARSE_CATEGORY_FIELD,
    `<cacheField name="日期" numFmtId="0"><sharedItems containsString="1" count="0"/><fieldGroup base="0"><rangePr groupBy="months" startDate="2026-01-01T00:00:00" endDate="2026-12-31T00:00:00"/><groupItems count="1"><s v="Jan"/></groupItems></fieldGroup></cacheField>`,
  );
  const dateDetail = parseCacheDefinitionDetail(dateCache);
  assert(
    dateDetail.fields[0]?.name === "日期" && dateDetail.fields[0]?.grouped === true &&
      dateDetail.fields[0]?.groupKind === "date" && dateDetail.fields[0]?.groupBy === "months",
    "cache 解析：日期分组标记（fieldGroup / rangePr@groupBy）",
  );
  const datePivot = parsePivotsFromRaw(makeMinimalPivotRaw({ cacheXml: dateCache }))[0];
  assert(datePivot && datePivot.rows[0] === "日期", "日期分组：字段名取缓存字段");
  assert(datePivot && !datePivot.recalc.supported, "日期分组：不支持应用内重算");
  const dateReason = datePivot?.recalc.reasons.find((r) => r.kind === "groupedField");
  assert(
    !!dateReason && dateReason.field === "日期" && dateReason.groupKind === "date" && dateReason.detail === "months",
    "日期分组：原因带字段 / 分组类型 / token",
  );

  // 数值分组
  const numCache = PARSE_CACHE_XML.replace(
    PARSE_CATEGORY_FIELD,
    `<cacheField name="数量" numFmtId="0"><sharedItems containsNumber="1" count="0"/><fieldGroup base="0"><rangePr startNum="0" endNum="100" groupInterval="10"/><groupItems count="10"><n v="0"/></groupItems></fieldGroup></cacheField>`,
  );
  const numPivot = parsePivotsFromRaw(makeMinimalPivotRaw({ cacheXml: numCache }))[0];
  assert(numPivot && numPivot.rows[0] === "数量", "数值分组：字段名取缓存字段");
  assert(numPivot && !numPivot.recalc.supported, "数值分组：不支持应用内重算");
  const numReason = numPivot?.recalc.reasons.find((r) => r.kind === "groupedField");
  assert(
    !!numReason && numReason.field === "数量" && numReason.groupKind === "numeric" && numReason.detail === "numeric",
    "数值分组：原因带字段 / numeric 类型",
  );

  // 值显示方式 showDataAs
  const pctTable = PARSE_TABLE_XML.replace(
    'name="求和项:金额" fld="1" subtotal="sum"',
    'name="求和项:金额" fld="1" subtotal="sum" showDataAs="percentOfTotal"',
  );
  const pctPivot = parsePivotsFromRaw(makeMinimalPivotRaw({ tableXml: pctTable }))[0];
  assert(pctPivot && pctPivot.values[0].showDataAs === "percentOfTotal", "showDataAs 原值被解析");
  assert(pctPivot && !pctPivot.recalc.supported, "showDataAs 非 normal：不支持应用内重算");
  const pctReason = pctPivot?.recalc.reasons.find((r) => r.kind === "showDataAs");
  assert(
    !!pctReason && pctReason.field === "求和项:金额" && pctReason.detail === "percentOfTotal",
    "showDataAs：原因带标题 / 值",
  );
  const explicitNormalTable = PARSE_TABLE_XML.replace(
    'name="求和项:金额" fld="1" subtotal="sum"',
    'name="求和项:金额" fld="1" subtotal="sum" showDataAs="normal"',
  );
  const explicitNormal = parsePivotsFromRaw(makeMinimalPivotRaw({ tableXml: explicitNormalTable }))[0];
  assert(explicitNormal?.recalc.supported === true, "showDataAs=normal 仍支持应用内重算");

  // 计算字段
  const calcCache = PARSE_CACHE_XML.replace(
    PARSE_AMOUNT_FIELD,
    `<cacheField name="金额" numFmtId="0" formula="类别*2"><sharedItems containsNumber="1" count="0"/></cacheField>`,
  );
  const calcDetail = parseCacheDefinitionDetail(calcCache);
  assert(
    calcDetail.fields[1]?.name === "金额" && calcDetail.fields[1]?.formula === "类别*2",
    "cache 解析：计算字段 formula",
  );
  const calcPivot = parsePivotsFromRaw(makeMinimalPivotRaw({ cacheXml: calcCache }))[0];
  assert(calcPivot && !calcPivot.recalc.supported, "计算字段：不支持应用内重算");
  const calcReason = calcPivot?.recalc.reasons.find((r) => r.kind === "calculatedField");
  assert(
    !!calcReason && calcReason.field === "金额" && calcReason.detail === "类别*2",
    "计算字段：原因带字段 / 公式",
  );

  // 不支持的聚合方式（product 等 PivotAgg 以外的 subtotal）
  const productTable = PARSE_TABLE_XML.replace('subtotal="sum"', 'subtotal="product"');
  const productPivot = parsePivotsFromRaw(makeMinimalPivotRaw({ tableXml: productTable }))[0];
  assert(
    productPivot && productPivot.values[0].agg === null && productPivot.values[0].rawSubtotal === "product",
    "不支持的聚合：agg=null 并保留原 subtotal",
  );
  assert(productPivot && !productPivot.recalc.supported, "不支持的聚合：不支持应用内重算");
  const aggReason = productPivot?.recalc.reasons.find((r) => r.kind === "unsupportedAggregation");
  assert(
    !!aggReason && aggReason.field === "求和项:金额" && aggReason.detail === "product",
    "不支持的聚合：原因带标题 / subtotal",
  );

  // 外部数据源（无 worksheetSource）
  const extCache = PARSE_CACHE_XML.replace(
    '<cacheSource type="worksheet"><worksheetSource ref="A1:C4" sheet="明细"/></cacheSource>',
    '<cacheSource type="external"/>',
  );
  const extPivot = parsePivotsFromRaw(makeMinimalPivotRaw({ cacheXml: extCache }))[0];
  assert(
    extPivot && !extPivot.hasWorksheetSource && extPivot.source.sheet === "" && extPivot.source.ref === "",
    "外部数据源：无 worksheetSource 时源区域为空",
  );
  assert(
    extPivot && !extPivot.recalc.supported && extPivot.recalc.reasons.some((r) => r.kind === "externalSource"),
    "外部数据源：不支持应用内重算",
  );

  // 多种限制同时存在：原因全部列出
  const combo = parsePivotsFromRaw(makeMinimalPivotRaw({ cacheXml: dateCache, tableXml: pctTable }))[0];
  assert(
    combo && !combo.recalc.supported && combo.recalc.reasons.length === 2 &&
      combo.recalc.reasons.some((r) => r.kind === "groupedField") &&
      combo.recalc.reasons.some((r) => r.kind === "showDataAs"),
    "多重限制：原因全部列出（分组 + showDataAs）",
  );

  // pivot-list 数据来源也带出重算限制
  const listItems = pivotListFromRaw(makeMinimalPivotRaw({ cacheXml: calcCache }));
  assert(
    listItems.length === 1 && listItems[0].name === "PivotTable1" && listItems[0].hostSheet === "透视" &&
      listItems[0].sourceSheet === "明细" && listItems[0].sourceRef === "A1:C4" &&
      !listItems[0].recalc.supported && listItems[0].recalc.reasons[0]?.kind === "calculatedField",
    "pivot-list：带出源区域与重算限制原因",
  );
}

async function main(): Promise<void> {
  console.log("== PB-0: 模型与辅助函数 ==");
  testModel();
  testDefaultCaptions();
  await testSharedItemsMatrix();
  await testLayoutCombos();
  await testLayoutToggles();
  await testF3Snapshot();
  await testSaveDataBranch();
  await testNumbering();
  await testPoiCoexistence();
  await testExcelJsIntegration();
  await testPureFunctionsAndErrors();
  await testPivotParserFixtures();
  testPivotParserRecalcSupport();

  console.log(`\n${ok} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
