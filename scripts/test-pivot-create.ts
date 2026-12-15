// 透视表 B-b（PB-0 / PB-1）：创建对象模型 + XML 写出器测试
// 用法：pnpm exec tsx scripts/test-pivot-create.ts
// 数据全部为脚本自造的通用假数据，无真实业务数据。
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { readFile } from "node:fs/promises";
import { checkPivotPackage } from "../src/pivot/packageCheck";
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

  console.log(`\n${ok} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
