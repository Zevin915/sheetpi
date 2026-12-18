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
import { checkPivotPackage } from "../src/pivot/packageCheck";
import {
  buildDateBuckets,
  dateBucketKey,
  dateBucketStartIso,
  numericBinIndexOf,
  numericBinLabels,
} from "../src/pivot/grouping";
import {
  checkCalcFields,
  evaluateCalcColumns,
  findCalcRefCycle,
  isCalcFormulaSupported,
  parseCalcFormula,
} from "../src/pivot/calcField";
import {
  buildPivotList,
  parseA1Span,
  parseCacheDefinition,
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
  canonicalDateLabel,
  cellRef,
  columnName,
  dateLabelCandidates,
  defaultValueCaption,
  formatRangeRef,
  parseCellRef,
  parseRangeRef,
  pivotError,
  pivotFieldNames,
  pivotHeaderRowCount,
  pivotLabelMatchesItem,
  pivotLocationOffsets,
  rangeRefFromSize,
  validatePivotSpec,
  type PivotDateOrder,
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
import {
  assertPivotValueCapabilities,
  computePivot,
  pivotValueFieldCapabilities,
  pivotValuesEqual,
  type PivotComputedValue,
  type PivotComputeResult,
} from "../src/pivot/compute";
import {
  PIVOT_INDENT_PX,
  PIVOT_RENDER_COLORS,
  pivotAreaSignature,
  pivotHeaderSignature,
  renderCellAt,
  renderPivot,
  renderPivotFromGrid,
  type PivotRenderStyle,
} from "../src/pivot/render";
import {
  applyPivotRespec,
  attachCreatedPivots,
  clearPivotDefs,
  computeRefreshedPivot,
  consumePivotSaveOutput,
  dropReplacedImportedTables,
  getPivotDefs,
  hostMatchesPivotHeader,
  pivotGridFromSnapshot,
  readPivotSourceGrid,
  refreshPivot,
  registerPivotDef,
  resetPivotDefsForTests,
  shiftHostCellForPageFields,
  writePivotRenderToSheet,
  type PivotSessionDef,
} from "../src/pivot/pivotStore";
import { detectPivotTables, extractPivotParts, snapshotToXlsx, xlsxToSnapshot } from "../src/convert";
import { collectAutoRefreshTargets, PIVOT_AUTO_VALUE_MUTATION_RX } from "../src/features/pivotAutoRefresh";
import {
  convertImportedPivot,
  importedSpecIssueText,
  judgeImportedRefreshable,
  resolvePageFieldSelection,
  type ImportedSpecContext,
  type ImportedSpecConversion,
} from "../src/pivot/importedSpec";
import { pivotAxisLabels } from "../src/pivot/compute";
import { applyCfgToSpec } from "../src/features/pivotWizard";
import { pivotPageFieldDisplayText } from "../src/pivot/render";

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
  assert(pctPivot && pctPivot.recalc.supported === true, "showDataAs=percentOfTotal：常用档，支持应用内重算（PV2-6 放宽）");
  // 不支持档仍报 issue（蓝本 §4「PivotRecalcIssue.showDataAs 只对不支持档报」）
  const unsupportedSdaTable = PARSE_TABLE_XML.replace(
    'name="求和项:金额" fld="1" subtotal="sum"',
    'name="求和项:金额" fld="1" subtotal="sum" showDataAs="percentDiff"',
  );
  const unsupportedSda = parsePivotsFromRaw(makeMinimalPivotRaw({ tableXml: unsupportedSdaTable }))[0];
  assert(unsupportedSda && !unsupportedSda.recalc.supported, "showDataAs=percentDiff（不支持档）：不支持应用内重算");
  const pctReason = unsupportedSda?.recalc.reasons.find((r) => r.kind === "showDataAs");
  assert(
    !!pctReason && pctReason.field === "求和项:金额" && pctReason.detail === "percentDiff",
    "showDataAs：原因带标题 / 值",
  );
  const explicitNormalTable = PARSE_TABLE_XML.replace(
    'name="求和项:金额" fld="1" subtotal="sum"',
    'name="求和项:金额" fld="1" subtotal="sum" showDataAs="normal"',
  );
  const explicitNormal = parsePivotsFromRaw(makeMinimalPivotRaw({ tableXml: explicitNormalTable }))[0];
  assert(explicitNormal?.recalc.supported === true, "showDataAs=normal 仍支持应用内重算");

  // 计算字段（PV2-7 判定第 1 条放宽：白名单内公式不再判只读；白名单外维持）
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
  assert(calcPivot && calcPivot.recalc.supported && (calcPivot.calcFields ?? []).length === 1 &&
      calcPivot.calcFields?.[0]?.formula === "类别*2" && calcPivot.calcFields?.[0]?.index === 1,
    "计算字段：白名单内公式支持应用内重算并带 calcFields（PV2-7）");
  assert(!calcPivot?.recalc.reasons.some((r) => r.kind === "calculatedField"), "计算字段：白名单内不再给原因");
  const calcBadCache = PARSE_CACHE_XML.replace(
    PARSE_AMOUNT_FIELD,
    `<cacheField name="金额" numFmtId="0" formula="SUM(类别)*2"><sharedItems containsNumber="1" count="0"/></cacheField>`,
  );
  const calcBadPivot = parsePivotsFromRaw(makeMinimalPivotRaw({ cacheXml: calcBadCache }))[0];
  assert(calcBadPivot && !calcBadPivot.recalc.supported, "计算字段：白名单外（聚合函数）不支持应用内重算");
  const calcReason = calcBadPivot?.recalc.reasons.find((r) => r.kind === "calculatedField");
  assert(
    !!calcReason && calcReason.field === "金额" && calcReason.detail === "SUM(类别)*2",
    "计算字段：白名单外原因带字段 / 公式",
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

  // 多种限制同时存在：原因全部列出（PV2-6 起 percentOfTotal 不再是限制，换成 percentDiff）
  const unsupportedSdaTable2 = PARSE_TABLE_XML.replace(
    'name="求和项:金额" fld="1" subtotal="sum"',
    'name="求和项:金额" fld="1" subtotal="sum" showDataAs="percentDiff"',
  );
  const combo = parsePivotsFromRaw(makeMinimalPivotRaw({ cacheXml: dateCache, tableXml: unsupportedSdaTable2 }))[0];
  assert(
    combo && !combo.recalc.supported && combo.recalc.reasons.length === 2 &&
      combo.recalc.reasons.some((r) => r.kind === "groupedField") &&
      combo.recalc.reasons.some((r) => r.kind === "showDataAs"),
    "多重限制：原因全部列出（分组 + showDataAs 不支持档）",
  );

  // pivot-list 数据来源也带出重算限制（PV2-7：白名单内计算字段 → 可重算；白名单外 → calculatedField 原因）
  const listItems = pivotListFromRaw(makeMinimalPivotRaw({ cacheXml: calcCache }));
  assert(
    listItems.length === 1 && listItems[0].name === "PivotTable1" && listItems[0].hostSheet === "透视" &&
      listItems[0].sourceSheet === "明细" && listItems[0].sourceRef === "A1:C4" &&
      listItems[0].recalc.supported,
    "pivot-list：带出源区域与重算口径（白名单内计算字段可重算）",
  );
  const listBadItems = pivotListFromRaw(makeMinimalPivotRaw({ cacheXml: calcBadCache }));
  assert(
    listBadItems.length === 1 && !listBadItems[0].recalc.supported &&
      listBadItems[0].recalc.reasons[0]?.kind === "calculatedField",
    "pivot-list：白名单外计算字段仍带重算限制原因",
  );
}
// ---------- PB-3：聚合引擎 / 紧凑布局渲染 / 缩进映射 / 撤销联动 / 保存 ----------

const zhOpts = { lang: "zh-CN" as const };

const aggGrid: PivotGrid = [
  ["组", "值", "备注"],
  ["甲", 10, "a"],
  ["甲", 20, ""],
  ["甲", null, null],
  ["甲", "-", "x"],
  ["乙", -5, true],
  ["乙", 0, "  "],
  ["乙", null, ""],
  ["丙", null, "z"],
];

function aggSpec(field: string, agg: PivotSpec["values"][number]["agg"], overrides: Partial<PivotSpec> = {}): PivotSpec {
  return {
    name: "AggPivot",
    source: { sheet: "明细", ref: "A1:C9" },
    host: { sheet: "透视", cell: "A1" },
    filters: [],
    rows: ["组"],
    cols: [],
    values: [{ field, agg, caption: `${agg}:${field}` }],
    layout: "compact",
    rowSubtotals: true,
    rowGrandTotals: true,
    colGrandTotals: true,
    ...overrides,
  };
}

function rowByPath(rows: { path: string[]; label: string; kind: string }[], path: string[]): any {
  return rows.find((r) => r.kind === "leaf" && r.path.join("\u0001") === path.join("\u0001"));
}

function testComputeAggregations(): void {
  console.log("== PB-3: 聚合规则（空白/文本、能力校验） ==");
  const sum = computePivot(aggSpec("值", "sum"), aggGrid, zhOpts);
  const bySum = (label: string) => sum.rows.find((r) => r.label === label);
  assert(pivotValuesEqual(bySum("甲")?.values[0] as any, 30), "求和：甲 = 30（忽略文本与空白）");
  assert(pivotValuesEqual(bySum("乙")?.values[0] as any, -5), "求和：乙 = -5（负数与 0）");
  assert(pivotValuesEqual(bySum("丙")?.values[0] as any, 0), "求和：丙全空 = 0（与 summary 同口径）");
  assert(pivotValuesEqual(sum.grandTotal.values[0] as any, 25), "求和：总计 = 25");
  assert(sum.grandTotal.kind === "grandTotal" && sum.grandTotal.label === "总计", "总计行标签（zh-CN）");

  const cnt = computePivot(aggSpec("值", "count"), aggGrid, zhOpts);
  const byCnt = (label: string) => cnt.rows.find((r) => r.label === label);
  assert(byCnt("甲")?.values[0] === 3, "计数(值)：甲 = 3（10/20/\"-\"，空白不算）");
  assert(byCnt("乙")?.values[0] === 2, "计数(值)：乙 = 2（-5/0，空白不算）");
  assert(byCnt("丙")?.values[0] === 0, "计数(值)：丙 = 0");
  assert(cnt.grandTotal.values[0] === 5, "计数(值)：总计 = 5");

  const avg = computePivot(aggSpec("值", "avg"), aggGrid, zhOpts);
  const byAvg = (label: string) => avg.rows.find((r) => r.label === label);
  assert(pivotValuesEqual(byAvg("甲")?.values[0] as any, 15), "平均：甲 = 15");
  assert(pivotValuesEqual(byAvg("乙")?.values[0] as any, -2.5), "平均：乙 = -2.5");
  assert(byAvg("丙")?.values[0] === null, "平均：丙无数值 = 空白（null）");
  assert(pivotValuesEqual(avg.grandTotal.values[0] as any, 6.25), "平均：总计 = 25/4 = 6.25（只除数到数值格）");

  const max = computePivot(aggSpec("值", "max"), aggGrid, zhOpts);
  const byMax = (label: string) => max.rows.find((r) => r.label === label);
  assert(pivotValuesEqual(byMax("甲")?.values[0] as any, 20), "最大：甲 = 20");
  assert(pivotValuesEqual(byMax("乙")?.values[0] as any, 0), "最大：乙 = 0");
  assert(byMax("丙")?.values[0] === null, "最大：丙无数值 = 空白");
  assert(pivotValuesEqual(max.grandTotal.values[0] as any, 20), "最大：总计 = 20");

  const min = computePivot(aggSpec("值", "min"), aggGrid, zhOpts);
  const byMin = (label: string) => min.rows.find((r) => r.label === label);
  assert(pivotValuesEqual(byMin("甲")?.values[0] as any, 10), "最小：甲 = 10（忽略文本 \"-\"）");
  assert(pivotValuesEqual(byMin("乙")?.values[0] as any, -5), "最小：乙 = -5");
  assert(byMin("丙")?.values[0] === null, "最小：丙无数值 = 空白");
  assert(pivotValuesEqual(min.grandTotal.values[0] as any, -5), "最小：总计 = -5");

  const cntNote = computePivot(aggSpec("备注", "count"), aggGrid, zhOpts);
  const byNote = (label: string) => cntNote.rows.find((r) => r.label === label);
  assert(byNote("甲")?.values[0] === 2, "计数(备注)：甲 = 2（a/x；空串不算）");
  assert(byNote("乙")?.values[0] === 2, "计数(备注)：乙 = 2（true 与空格串算非空）");
  assert(byNote("丙")?.values[0] === 1, "计数(备注)：丙 = 1");
  assert(cntNote.grandTotal.values[0] === 5, "计数(备注)：总计 = 5");

  const caps = pivotValueFieldCapabilities(aggSpec("值", "sum"), aggGrid, zhOpts);
  assert(
    caps.length === 1 && caps[0].numericField === true && caps[0].numericCells === 4 && caps[0].nonEmptyCells === 5 && caps[0].allowed,
    "能力校验：数值列（4 数值 / 5 非空）允许求和",
  );
  const noteCaps = pivotValueFieldCapabilities(aggSpec("备注", "sum"), aggGrid, zhOpts);
  assert(
    noteCaps[0].numericField === false && noteCaps[0].allowed === false &&
      noteCaps[0].allowedAggs.join(",") === "count" && /只能使用计数/.test(noteCaps[0].reason ?? ""),
    "能力校验：非数值列只允许计数",
  );
  assertThrows(
    () => computePivot(aggSpec("备注", "sum"), aggGrid, zhOpts),
    /只能使用计数/,
    "能力校验：文本列求和抛错（UI/AI 可先调用能力校验拦）",
  );
  assertThrows(
    () => assertPivotValueCapabilities(aggSpec("备注", "avg"), aggGrid, zhOpts),
    /只能使用计数/,
    "assertPivotValueCapabilities 抛错",
  );
  assert(!assertThrowsProbe(() => assertPivotValueCapabilities(aggSpec("备注", "count"), aggGrid, zhOpts)), "计数对文本列放行");
  assert(pivotValuesEqual(1.0000000001, 1, 1e-6) && !pivotValuesEqual(1.2, 1.1), "pivotValuesEqual 浮点容差");
}

function assertThrowsProbe(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

const summaryGrid: PivotGrid = [
  ["地区", "产品", "季度", "金额"],
  ["东区", "甲", "Q1", 100],
  ["东区", "甲", "Q2", 200],
  ["东区", "乙", "Q1", 50],
  ["西区", "甲", "Q1", 70],
  ["西区", "甲", "Q2", "-"],
  ["西区", "乙", "Q2", 30],
  ["西区", "乙", "Q2", null],
];

function summaryLikeRows(grid: PivotGrid, predicates: Record<string, string>, colField: string | null, colVal: string | null): PivotGrid {
  const headers = grid[0].map(String);
  const data = grid.slice(1);
  return data.filter((row) => {
    for (const [f, v] of Object.entries(predicates)) {
      const idx = headers.indexOf(f);
      const raw = idx >= 0 ? row[idx] : undefined;
      if (String(raw ?? "") !== v) return false;
    }
    if (colField !== null && colVal !== null) {
      const idx = headers.indexOf(colField);
      if (String(row[idx] ?? "") !== colVal) return false;
    }
    return true;
  }) as PivotGrid;
}

function summaryLikeSum(rows: PivotGrid, field: string): number {
  const idx = summaryGrid[0].map(String).indexOf(field);
  let total = 0;
  for (const row of rows) {
    const v = row[idx];
    if (typeof v === "number" && Number.isFinite(v)) total += v;
  }
  return total;
}

function summaryLikeCount(rows: PivotGrid, field: string): number {
  const idx = summaryGrid[0].map(String).indexOf(field);
  let n = 0;
  for (const row of rows) {
    const v = row[idx];
    if (v !== null && v !== undefined && v !== "") n++;
  }
  return n;
}

function testComputeVsSummaryAndLayout(): void {
  console.log("== PB-3: 与 summary.ts 同口径对拍 / 列展开顺序 / 小计总计 ==");
  const spec: PivotSpec = {
    name: "SummaryLike",
    source: { sheet: "明细", ref: "A1:D8" },
    host: { sheet: "透视", cell: "A1" },
    filters: [],
    rows: ["地区", "产品"],
    cols: ["季度"],
    values: [
      { field: "金额", agg: "sum", caption: "求和项:金额" },
      { field: "金额", agg: "count", caption: "计数项:金额" },
    ],
    layout: "compact",
    rowSubtotals: true,
    rowGrandTotals: true,
    colGrandTotals: true,
  };
  const computed = computePivot(spec, summaryGrid, zhOpts);

  // 列展开顺序：列组合升序 → 每组内按值字段顺序 → 末尾列总计（按值字段顺序）
  assert(
    JSON.stringify(computed.columns.map((c) => `${c.isTotal ? "T" : "G"}:${c.colLabels.join("/")}:${c.value.agg}`)) ===
      JSON.stringify(["G:Q1:sum", "G:Q1:count", "G:Q2:sum", "G:Q2:count", "T::sum", "T::count"]),
    "列展开顺序：Q1(求和,计数) → Q2(求和,计数) → 总计(求和,计数)",
  );
  assert(
    computed.columns.slice(0, 4).every((c) => c.groupIndex === Math.floor(computed.columns.indexOf(c) / 2)) &&
      computed.columns[4].groupIndex === -1 && computed.columns[4].isTotal === true && computed.columns[5].isTotal === true,
    "列对象：groupIndex / isTotal 标记正确",
  );

  const colIndex = (q: string, agg: "sum" | "count") =>
    computed.columns.findIndex((c) => !c.isTotal && c.colLabels[0] === q && c.value.agg === agg);
  const totalIndex = (agg: "sum" | "count") => computed.columns.findIndex((c) => c.isTotal && c.value.agg === agg);

  // 叶子逐格与 summary 口径对拍（同样的行字段 / 列字段 / 值字段）
  const leafQue = rowByPath(computed.rows, ["东区", "甲"]);
  assert(!!leafQue, "存在叶子 东区/甲");
  assert(pivotValuesEqual(leafQue.values[colIndex("Q1", "sum")], summaryLikeSum(summaryLikeRows(summaryGrid, { 地区: "东区", 产品: "甲" }, "季度", "Q1"), "金额")), "对拍：东区/甲 Q1 求和");
  assert(pivotValuesEqual(leafQue.values[colIndex("Q2", "sum")], summaryLikeSum(summaryLikeRows(summaryGrid, { 地区: "东区", 产品: "甲" }, "季度", "Q2"), "金额")), "对拍：东区/甲 Q2 求和");
  assert(leafQue.values[colIndex("Q1", "count")] === summaryLikeCount(summaryLikeRows(summaryGrid, { 地区: "东区", 产品: "甲" }, "季度", "Q1"), "金额"), "对拍：东区/甲 Q1 计数");
  assert(leafQue.values[totalIndex("sum")] === summaryLikeSum(summaryLikeRows(summaryGrid, { 地区: "东区", 产品: "甲" }, null, null), "金额"), "对拍：东区/甲 行总计求和");

  const leafWest = rowByPath(computed.rows, ["西区", "甲"]);
  assert(
    pivotValuesEqual(leafWest.values[colIndex("Q2", "sum")] as any, 0) &&
      leafWest.values[colIndex("Q2", "count")] === 1,
    "文本/空白：西区/甲 Q2（只有文本 \"-\"）求和 0、计数 1",
  );
  assert(
    leafWest.values[colIndex("Q1", "sum")] === 70 && leafWest.values[colIndex("Q1", "count")] === 1,
    "对拍：西区/甲 Q1 = 70 / 1",
  );
  const leafWestB = rowByPath(computed.rows, ["西区", "乙"]);
  assert(
    leafWestB.values[colIndex("Q2", "count")] === 1 && pivotValuesEqual(leafWestB.values[colIndex("Q2", "sum")] as any, 30),
    "计数不计空白：西区/乙 Q2（30 + 空白）计数 1、求和 30",
  );

  // 小计与总计位置：每个外层组先出小计行（kind=subtotal，带小计值），再出叶子
  const shape = computed.rows.map((r) => `${r.kind}:${r.level}:${r.path.join("/")}:${r.label}`);
  assert(
    JSON.stringify(shape) ===
      JSON.stringify([
        "subtotal:0:东区:东区",
        "leaf:1:东区/甲:甲",
        "leaf:1:东区/乙:乙",
        "subtotal:0:西区:西区",
        "leaf:1:西区/甲:甲",
        "leaf:1:西区/乙:乙",
      ]),
    "小计行落在分组标签行（外层小计在子项之前）",
  );
  const subEast = computed.rows.find((r) => r.kind === "subtotal" && r.label === "东区")!;
  assert(
    pivotValuesEqual(subEast.values[colIndex("Q1", "sum")] as any, summaryLikeSum(summaryLikeRows(summaryGrid, { 地区: "东区" }, "季度", "Q1"), "金额")) &&
      pivotValuesEqual(subEast.values[colIndex("Q2", "sum")] as any, summaryLikeSum(summaryLikeRows(summaryGrid, { 地区: "东区" }, "季度", "Q2"), "金额")),
    "小计值：东区 Q1/Q2 与 summary 口径一致",
  );
  assert(
    pivotValuesEqual(computed.grandTotal.values[totalIndex("sum")] as any, 450) &&
      computed.grandTotal.values[totalIndex("count")] === 6,
    "总计值：全局求和 450、计数 6",
  );
  assert(
    computed.grandTotal.values[colIndex("Q1", "sum")] === 220 &&
      computed.grandTotal.values[colIndex("Q2", "sum")] === 230,
    "总计行按列：Q1=220、Q2=230",
  );
  assert(computed.grandTotal.path.length === 0 && computed.grandTotal.level === 0, "总计行 path 为空");

  // 关闭列总计 / 关闭行小计 / 多值无列字段
  const noColTotal = computePivot({ ...spec, colGrandTotals: false }, summaryGrid, zhOpts);
  assert(noColTotal.columns.length === 4 && noColTotal.columns.every((c) => !c.isTotal), "colGrandTotals=false：不展开列总计列");
  assert(noColTotal.rows[0].rowTotals.length === 2, "rowTotals 始终按值字段提供（不受列总计开关影响）");

  const noSub = computePivot({ ...spec, rowSubtotals: false }, summaryGrid, zhOpts);
  assert(noSub.rows.length === 4 && noSub.rows.every((r) => r.kind === "leaf"), "rowSubtotals=false：只有叶子行");
  assert(noSub.rows.every((r) => r.level === 1), "rowSubtotals=false：叶子行缩进层级仍为 1");

  const multiNoCols = computePivot(
    {
      ...spec,
      cols: [],
      values: [
        { field: "金额", agg: "sum", caption: "求和项:金额" },
        { field: "金额", agg: "avg", caption: "平均值项:金额" },
      ],
    },
    summaryGrid,
    zhOpts,
  );
  assert(
    multiNoCols.columns.length === 2 && multiNoCols.columns.every((c) => c.colLabels.length === 0 && !c.isTotal) &&
      multiNoCols.columns[0].value.agg === "sum" && multiNoCols.columns[1].value.agg === "avg",
    "多值无列字段：列顺序 = 值字段顺序",
  );
}

const renderGrid: PivotGrid = [
  ["区域", "产品", "季度", "销售额"],
  ["东区", "甲", "Q1", 100],
  ["东区", "甲", "Q2", 200],
  ["东区", "乙", "Q1", 50],
  ["西区", "甲", "Q1", 70],
  ["西区", "甲", "Q2", 80],
];

function renderTestSpec(overrides: Partial<PivotSpec> = {}): PivotSpec {
  return {
    name: "PivotTable1",
    source: { sheet: "明细", ref: "A1:D6" },
    host: { sheet: "数据透视表", cell: "A3" },
    filters: [],
    rows: ["区域", "产品"],
    cols: ["季度"],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
    layout: "compact",
    rowSubtotals: true,
    rowGrandTotals: true,
    colGrandTotals: true,
    ...overrides,
  };
}

function testCompactRender(): void {
  console.log("== PB-3: 紧凑布局静态渲染 ==");
  const spec = renderTestSpec();
  const computed = computePivot(spec, renderGrid, zhOpts);
  const render = renderPivot(spec, computed);
  const cell = (r: number, c: number) => renderCellAt(render, r, c);

  assert(render.headerRows === 2, "有列字段：两行表头");
  assert(render.rows === 8 && render.cols === 4, "渲染尺寸：8 行 × 4 列（2 表头 + 5 行 + 总计）");
  assert(JSON.stringify(render.dimensions) === JSON.stringify({ headerRows: 2, dataRows: 5, totalRows: 8, totalCols: 4 }), "dimensions 与 estimatePivotLayout 口径一致");
  assert(render.anchor.cell === "A3" && render.anchor.row === 3 && render.anchor.col === 1, "anchor 来自 host.cell");

  // 表头三格：值标题 / 列标签 / 行标签
  assert(cell(0, 0)?.v === "求和项:销售额" && cell(0, 1)?.v === "列标签", "表头第一行：值标题 | 列标签");
  assert(cell(1, 0)?.v === "行标签" && cell(1, 1)?.v === "Q1" && cell(1, 2)?.v === "Q2" && cell(1, 3)?.v === "总计", "表头第二行：行标签 | 列项 + 总计");
  assert(render.header.topLeft === "求和项:销售额" && render.header.rowLabels === "行标签" && render.header.columnLabels === "列标签", "header 信息三格");
  for (let c = 0; c < render.cols; c++) {
    assert(cell(0, c)?.style?.bold === true && cell(0, c)?.style?.bg === PIVOT_RENDER_COLORS.headerBg, `表头加粗加底色（列 ${c}）`);
  }

  // 外层标签只写一次 + 小计落在分组标签行
  const col0Labels = render.cells.filter((x) => x.c === 0 && x.r >= render.headerRows).map((x) => x.v);
  assert(col0Labels.filter((v) => v === "东区").length === 1, "外层标签 东区 只写一次");
  assert(col0Labels.filter((v) => v === "西区").length === 1, "外层标签 西区 只写一次");
  assert(JSON.stringify(render.body.map((b) => `${b.kind}:${b.label}`)) === JSON.stringify([
    "subtotal:东区",
    "leaf:甲",
    "leaf:乙",
    "subtotal:西区",
    "leaf:甲",
    "grandTotal:总计",
  ]), "行顺序：外层小计 → 子项 → 下一个外层 → 末尾总计");
  assert(cell(2, 0)?.role === "subtotalLabel" && cell(2, 0)?.style?.bold === true, "外层标签行（小计行）加粗");
  assert(cell(2, 0)?.style?.indent === undefined, "外层标签不缩进");
  assert(cell(2, 1)?.v === 150 && cell(2, 2)?.v === 200 && cell(2, 3)?.v === 350, "小计值落在分组标签那一行（东区）");
  assert(cell(5, 0)?.v === "西区" && cell(5, 1)?.v === 70 && cell(5, 2)?.v === 80 && cell(5, 3)?.v === 150, "小计值落在分组标签那一行（西区）");

  // 内层标签缩进一级（pd.l → style.indent）
  assert(cell(3, 0)?.v === "甲" && cell(3, 0)?.style?.indent === PIVOT_INDENT_PX, "内层标签缩进一级（甲）");
  assert(cell(4, 0)?.v === "乙" && cell(4, 0)?.style?.indent === PIVOT_INDENT_PX, "内层标签缩进一级（乙）");
  assert(cell(3, 1)?.v === 100 && cell(3, 2)?.v === 200 && cell(3, 3)?.v === 300, "子项值：东区/甲");
  assert(cell(3, 0)?.style?.bold !== true, "子项行不加粗");

  // 总计行
  const last = render.rows - 1;
  assert(cell(last, 0)?.v === "总计" && cell(last, 0)?.role === "grandTotalLabel" && cell(last, 0)?.style?.bold === true, "末尾总计行加粗");
  assert(cell(last, 1)?.v === 220 && cell(last, 2)?.v === 280 && cell(last, 3)?.v === 500, "总计值 Q1=220 / Q2=280 / 总计=500");
  assert(cell(last, 1)?.style?.bold === true, "总计行数值格加粗");

  // 列宽：首列留够缩进后的最长标签
  assert(render.colWidths.length === 4 && render.colWidths[0] >= 88, "列宽数组覆盖全部列");
  assert(render.colWidths[0] > PIVOT_INDENT_PX, "首列宽度计入缩进");
  const maxLeafLen = Math.max(...render.body.filter((b) => b.kind === "leaf").map((b) => textUnits(b.label)));
  assert(render.colWidths[0] >= maxLeafLen * 7 + 16 + PIVOT_INDENT_PX, "首列宽度按缩进后最长标签留够");

  // 无列字段单值：一行表头
  const flatSpec = renderTestSpec({ rows: ["区域"], cols: [], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }] });
  const flat = renderPivotFromGrid(flatSpec, renderGrid, zhOpts).render;
  assert(flat.headerRows === 1 && flat.rows === 4 && flat.cols === 2, "无列字段单值：1 行表头、2 列");
  assert(renderCellAt(flat, 0, 0)?.v === "行标签" && renderCellAt(flat, 0, 1)?.v === "求和项:销售额", "无列字段表头：行标签 | 值标题");
  assert(renderCellAt(flat, 1, 0)?.v === "东区" && renderCellAt(flat, 1, 1)?.v === 350, "无列字段数据行：东区 350");
  assert(renderCellAt(flat, 2, 0)?.v === "西区" && renderCellAt(flat, 2, 1)?.v === 150, "无列字段数据行：西区 150");
  assert(renderCellAt(flat, 3, 0)?.v === "总计" && renderCellAt(flat, 3, 1)?.v === 500, "无列字段总计行：500");

  // 多值 + 列字段：三行表头（值标题/列标签 → 行标签/列项 → 值标题行）
  const multiSpec = renderTestSpec({
    rows: ["区域"],
    cols: ["季度"],
    values: [
      { field: "销售额", agg: "sum", caption: "求和项:销售额" },
      { field: "销售额", agg: "count", caption: "计数项:销售额" },
    ],
  });
  const multi = renderPivotFromGrid(multiSpec, renderGrid, zhOpts).render;
  assert(multi.headerRows === 3, "多值 + 列字段：三行表头");
  assert(renderCellAt(multi, 0, 0)?.v === "求和项:销售额" && renderCellAt(multi, 0, 1)?.v === "列标签", "多值表头第一行");
  assert(renderCellAt(multi, 1, 0)?.v === "行标签" && renderCellAt(multi, 1, 1)?.v === "Q1" && renderCellAt(multi, 1, 3)?.v === "Q2" && renderCellAt(multi, 1, 5)?.v === "总计", "多值表头第二行：列项组 + 总计");
  assert(renderCellAt(multi, 2, 1)?.v === "求和项:销售额" && renderCellAt(multi, 2, 2)?.v === "计数项:销售额" && renderCellAt(multi, 2, 6)?.v === "计数项:销售额", "多值表头第三行：各值列标题");
  assert(multi.cols === 7 && renderCellAt(multi, multi.rows - 1, 0)?.v === "总计", "多值 + 列字段：1 标签 + 2 季度 × 2 值 + 2 总计列");

  // 无列字段多值：两行表头（与 xml.ts firstDataRow 对齐）
  const multiNoCols = renderPivotFromGrid({ ...multiSpec, cols: [] }, renderGrid, zhOpts).render;
  assert(multiNoCols.headerRows === 2, "无列字段多值：两行表头");
  assert(renderCellAt(multiNoCols, 0, 0)?.v === "求和项:销售额" && renderCellAt(multiNoCols, 0, 1)?.v === "列标签", "无列字段多值第一行");
  assert(renderCellAt(multiNoCols, 1, 0)?.v === "行标签" && renderCellAt(multiNoCols, 1, 1)?.v === "求和项:销售额" && renderCellAt(multiNoCols, 1, 2)?.v === "计数项:销售额", "无列字段多值第二行");

  // 总计开关
  const noGrand = renderPivotFromGrid({ ...spec, rowGrandTotals: false }, renderGrid, zhOpts).render;
  assert(noGrand.body.every((b) => b.kind !== "grandTotal") && noGrand.rows === 7, "rowGrandTotals=false：不输出总计行");
  const noColGrand = renderPivotFromGrid({ ...spec, colGrandTotals: false }, renderGrid, zhOpts).render;
  assert(noColGrand.cols === 3 && renderCellAt(noColGrand, 1, 0)?.v === "行标签", "colGrandTotals=false：不输出总计列");
  const noSub = renderPivotFromGrid({ ...spec, rowSubtotals: false }, renderGrid, zhOpts).render;
  assert(noSub.body.every((b) => b.kind !== "subtotal") && noSub.rows === 6, "rowSubtotals=false：不输出小计行（2 表头 + 3 叶 + 总计 = 6 行）");

  // 完整组合数据下，渲染尺寸与 PB-1 的 estimatePivotLayout 对齐
  const completeGrid: PivotGrid = [...renderGrid, ["西区", "乙", "Q1", 60], ["西区", "乙", "Q2", 40]];
  const completeSpec = renderTestSpec({ source: { sheet: "明细", ref: "A1:D8" } });
  const completeRender = renderPivotFromGrid(completeSpec, completeGrid, zhOpts).render;
  const estimate = estimatePivotLayout(completeSpec, scanPivotSharedItems(completeSpec, completeGrid));
  assert(
    completeRender.dimensions.totalRows === estimate.totalRows &&
      completeRender.dimensions.totalCols === estimate.totalCols &&
      completeRender.dimensions.dataRows === estimate.dataRows &&
      completeRender.headerRows === estimate.headerRows,
    "完整组合：渲染尺寸（行/列/表头）与 estimatePivotLayout 一致",
  );
}

function textUnits(v: unknown): number {
  if (v === null || v === undefined) return 0;
  let n = 0;
  for (const ch of String(v)) n += /[⺀-鿿豈-﫿＀-￯]/.test(ch) ? 2 : 1;
  return n;
}

interface SnapCellInput {
  r: number;
  c: number;
  v?: any;
  style?: any;
}

function makeTestSnapshot(
  sheets: { id: string; name: string; cells?: SnapCellInput[] }[],
  extra: Record<string, any> = {},
): any {
  const styles: Record<string, any> = {};
  const styleIds = new Map<string, string>();
  const styleIdOf = (s: any): string => {
    const key = JSON.stringify(s);
    let id = styleIds.get(key);
    if (!id) {
      id = `st${styleIds.size}`;
      styleIds.set(key, id);
      styles[id] = JSON.parse(key);
    }
    return id;
  };
  const sheetMap: Record<string, any> = {};
  for (const sh of sheets) {
    const cellData: Record<string, Record<string, any>> = {};
    for (const c of sh.cells ?? []) {
      const row = (cellData[c.r] ??= {});
      const cell: any = {};
      if (c.v !== undefined && c.v !== null && c.v !== "") cell.v = c.v;
      if (c.style) cell.s = styleIdOf(c.style);
      if (Object.keys(cell).length) row[c.c] = cell;
    }
    sheetMap[sh.id] = {
      id: sh.id,
      name: sh.name,
      rowCount: 200,
      columnCount: 26,
      defaultRowHeight: 24,
      defaultColumnWidth: 88,
      cellData,
      freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 },
    };
  }
  return {
    id: "wbtest",
    name: "wbtest",
    sheetOrder: sheets.map((s) => s.id),
    styles,
    sheets: sheetMap,
    ...extra,
  };
}

function gridToSnapCells(grid: PivotGrid, startRow0 = 0, startCol0 = 0): SnapCellInput[] {
  const out: SnapCellInput[] = [];
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < (grid[r]?.length ?? 0); c++) {
      const v = grid[r][c];
      if (v === null || v === undefined || v === "") continue;
      out.push({ r: startRow0 + r, c: startCol0 + c, v });
    }
  }
  return out;
}

function renderStyleToSnap(style?: PivotRenderStyle): any | undefined {
  if (!style) return undefined;
  const s: any = {};
  if (style.bold) s.bl = 1;
  if (style.bg) s.bg = { rgb: style.bg };
  if (style.indent) s.pd = { l: style.indent };
  if (style.numFmt) s.n = { pattern: style.numFmt };
  return Object.keys(s).length ? s : undefined;
}

function createdPivotSnapshot(
  spec: PivotSpec,
  grid: PivotGrid,
  render: ReturnType<typeof renderPivotFromGrid>["render"],
  mutate?: (snapshot: any, meta: { hostRow0: number; hostCol0: number }) => void,
): any {
  const srcRange = parseRangeRef(spec.source.ref);
  const anchor = parseCellRef(spec.host.cell);
  const hostRow0 = anchor.row - 1;
  const hostCol0 = anchor.col - 1;
  const hostCells: SnapCellInput[] = [];
  for (const cell of render.cells) {
    const style = renderStyleToSnap(cell.style);
    if (cell.v === null && !style) continue;
    hostCells.push({
      r: hostRow0 + cell.r,
      c: hostCol0 + cell.c,
      ...(cell.v !== null ? { v: cell.v } : {}),
      ...(style ? { style } : {}),
    });
  }
  const def: PivotSessionDef = {
    spec,
    header: pivotHeaderSignature(render),
    headerRows: render.headerRows,
    rows: render.rows,
    cols: render.cols,
    hostSheetId: "sheet2",
  };
  const snap = makeTestSnapshot(
    [
      { id: "sheet1", name: spec.source.sheet, cells: gridToSnapCells(grid, srcRange.start.row - 1, srcRange.start.col - 1) },
      { id: "sheet2", name: spec.host.sheet, cells: hostCells },
    ],
    { id: "wb-created", name: "wb-created", __pivotDefs: [def], __pivotUnitId: "wb-created" },
  );
  mutate?.(snap, { hostRow0, hostCol0 });
  return snap;
}

async function testIndentRoundTrip(): Promise<void> {
  console.log("== PB-3: pd.l ↔ alignment.indent 双向映射 ==");
  const snap = makeTestSnapshot(
    [
      {
        id: "sheet1",
        name: "缩进",
        cells: [
          { r: 0, c: 0, v: "一级", style: { bl: 1, pd: { l: PIVOT_INDENT_PX } } },
          { r: 1, c: 0, v: "二级", style: { pd: { l: PIVOT_INDENT_PX * 2 } } },
          { r: 2, c: 0, v: "无缩进" },
        ],
      },
    ],
    { id: "wb-indent", name: "wb-indent" },
  );
  const out = await snapshotToXlsx(snap);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(out);
  const ws = wb.worksheets[0];
  assert(ws.getCell(1, 1).alignment?.indent === 1, "导出：pd.l=12 → exceljs alignment.indent=1");
  assert(ws.getCell(2, 1).alignment?.indent === 2, "导出：pd.l=24 → exceljs alignment.indent=2");
  assert(ws.getCell(3, 1).alignment?.indent === undefined, "导出：无 pd.l 不写 alignment.indent");
  const zip = await JSZip.loadAsync(out);
  const stylesXml = await readPart(zip, "xl/styles.xml");
  assert(!!stylesXml && /\bindent="1"/.test(stylesXml) && /\bindent="2"/.test(stylesXml), "导出：styles.xml 写入 indent=1/2");

  const back = await xlsxToSnapshot(out);
  const sheet = Array.isArray(back.sheets) ? back.sheets[0] : Object.values(back.sheets)[0];
  const styleOf = (r: number, c: number) => {
    const cell = sheet.cellData?.[String(r)]?.[String(c)];
    const s = cell?.s;
    if (s == null) return null;
    return typeof s === "string" ? back.styles?.[s] : s;
  };
  const st1 = styleOf(0, 0);
  assert(st1?.pd?.l === PIVOT_INDENT_PX && st1?.bl === 1, "导入回来：pd.l=12 不变，且保留粗体");
  const st2 = styleOf(1, 0);
  assert(st2?.pd?.l === PIVOT_INDENT_PX * 2, "导入回来：pd.l=24 不变");
  const st3 = styleOf(2, 0);
  assert(!st3?.pd?.l, "导入回来：未缩进格不产生 pd.l");

  // 反向：外部带 alignment.indent 的文件导入 → pd.l → 再导出仍为 alignment.indent
  const wbIn = new ExcelJS.Workbook();
  const wsIn = wbIn.addWorksheet("外部");
  wsIn.getCell(1, 1).value = "外部缩进";
  wsIn.getCell(1, 1).alignment = { indent: 3, horizontal: "left" };
  const bufIn = (await wbIn.xlsx.writeBuffer()) as ArrayBuffer;
  const snapIn = await xlsxToSnapshot(bufIn);
  const shIn = Array.isArray(snapIn.sheets) ? snapIn.sheets[0] : Object.values(snapIn.sheets)[0];
  const sIn = shIn.cellData?.["0"]?.["0"]?.s;
  const stIn = typeof sIn === "string" ? snapIn.styles?.[sIn] : sIn;
  assert(stIn?.pd?.l === PIVOT_INDENT_PX * 3, "导入：外部 alignment.indent=3 → pd.l=36");
  const outIn = await snapshotToXlsx(snapIn);
  const wbOut = new ExcelJS.Workbook();
  await wbOut.xlsx.load(outIn);
  assert(wbOut.worksheets[0].getCell(1, 1).alignment?.indent === 3, "导出：pd.l=36 → alignment.indent=3（往返不变）");
}

async function testCreatedPivotSaveAndUndo(): Promise<void> {
  console.log("== PB-3: 创建→保存（snapshotToXlsx）/ 撤销联动 / 输出回执 ==");
  resetPivotDefsForTests();
  const spec = renderTestSpec();
  const { computed, render } = renderPivotFromGrid(spec, renderGrid, zhOpts);

  // 创建 → 保存
  const snap = createdPivotSnapshot(spec, renderGrid, render);
  const out = await snapshotToXlsx(snap);
  const zip = await JSZip.loadAsync(out);
  await checkPackage(zip, "创建→保存成品");
  assert(!!zip.file("xl/pivotTables/pivotTable1.xml"), "创建→保存：输出含 pivotTable 部件");
  assert(!!zip.file("xl/pivotCache/pivotCacheDefinition1.xml"), "创建→保存：输出含 pivotCacheDefinition 部件");
  const ptXml = (await readPart(zip, "xl/pivotTables/pivotTable1.xml")) ?? "";
  assert(
    ptXml.includes(`name="${spec.name}"`) && ptXml.includes(`indent="0" outline="1" outlineData="1"`) && ptXml.includes(`dataField name="求和项:销售额"`),
    "创建→保存：pivotTable 紧凑布局 + dataField name",
  );
  assert(
    ptXml.includes(`<location ref="A3:D10" firstHeaderRow="1" firstDataRow="2" firstDataCol="1"/>`),
    "创建→保存：location 按实际渲染尺寸（A3:D10，而非笛卡尔积估算）",
  );
  const cdXml = (await readPart(zip, "xl/pivotCache/pivotCacheDefinition1.xml")) ?? "";
  assert(
    cdXml.includes(`saveData="0" refreshOnLoad="1"`) && cdXml.includes(`<worksheetSource ref="A1:D6" sheet="明细"/>`),
    "创建→保存：cacheDefinition saveData=0 + refreshOnLoad=1 + worksheetSource",
  );
  const detected = await detectPivotTables(out);
  assert(detected.count === 1 && detected.sheets.includes(spec.host.sheet), "创建→保存：detectPivotTables 识别 1 张（宿主表正确）");
  const raw = await extractPivotParts(out);
  assert(!!raw && raw.tables?.length === 1 && raw.tables[0].name === spec.name && raw.tables[0].hostSheet === spec.host.sheet, "创建→保存：extractPivotParts 提取到新建定义");
  const info = consumePivotSaveOutput("wb-created");
  assert(
    !!info && info.count === 1 && !!info.raw && info.raw.tables?.[0]?.name === spec.name && info.sheets.includes(spec.host.sheet),
    "保存输出回执：重新提取的 __pivotRaw / count / sheets",
  );
  assert(consumePivotSaveOutput("wb-created") === null, "保存输出回执只消费一次");

  // 再解析仍是透视表（A 的导入路径），静态区与样式保留
  const reparsed = await xlsxToSnapshot(out);
  assert(reparsed.__pivots?.count === 1 && reparsed.__pivotRaw?.tables?.[0]?.name === spec.name, "保存后 xlsxToSnapshot 再解析仍是透视表");
  const hostSheet = (Array.isArray(reparsed.sheets) ? reparsed.sheets : Object.values(reparsed.sheets)).find(
    (s: any) => s.name === spec.host.sheet,
  ) as any;
  assert(!!hostSheet, "再解析：宿主表存在");
  const anchor = parseCellRef(spec.host.cell);
  const hostCell = (r: number, c: number) => hostSheet.cellData?.[String(anchor.row - 1 + r)]?.[String(anchor.col - 1 + c)];
  assert(hostCell(0, 0)?.v === "求和项:销售额" && hostCell(1, 0)?.v === "行标签", "再解析：静态表头保留");
  assert(hostCell(2, 0)?.v === "东区" && hostCell(3, 0)?.v === "甲", "再解析：静态行标签保留");
  const leafStyleId = hostCell(3, 0)?.s;
  const leafStyle = typeof leafStyleId === "string" ? reparsed.styles?.[leafStyleId] : leafStyleId;
  assert(leafStyle?.pd?.l === PIVOT_INDENT_PX && leafStyle?.bl !== 1, "再解析：内层标签缩进经导出/导入仍为 pd.l=12（且不加粗）");
  const headerStyleId = hostCell(0, 0)?.s;
  const headerStyle = typeof headerStyleId === "string" ? reparsed.styles?.[headerStyleId] : headerStyleId;
  assert(headerStyle?.bl === 1 && String(headerStyle?.bg?.rgb ?? "").toUpperCase() === PIVOT_RENDER_COLORS.headerBg, "再解析：表头粗体 + 底色保留");
  assert(reparsed.__pivotRaw?.caches?.[0]?.def?.refreshOnLoad === "1", "再解析：缓存元数据 refreshOnLoad=1");

  // 撤销联动：宿主表静态写入被撤销（表头没了）→ 静默丢弃定义，不写透视部件
  const snapUndo = createdPivotSnapshot(spec, renderGrid, render, (s) => {
    s.sheets["sheet2"].cellData = {};
  });
  const dropped: string[] = [];
  const baseZip = makeMinimalXlsx(["明细", spec.host.sheet]);
  const baseBuf = (await baseZip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
  const afterDrop = await attachCreatedPivots(snapUndo, baseBuf, { onDrop: (_d, reason) => dropped.push(reason) });
  const zipDrop = await JSZip.loadAsync(afterDrop);
  assert(!Object.keys(zipDrop.files).some((p) => p.startsWith("xl/pivotTables/")), "撤销联动：表头被撤销 → 静默丢弃定义（无透视部件）");
  assert(dropped.includes("host-header-mismatch"), "撤销联动：丢弃原因 host-header-mismatch");
  const outUndo = await snapshotToXlsx(snapUndo);
  assert((await detectPivotTables(outUndo)).count === 0, "撤销联动：snapshotToXlsx 输出不含透视表");
  const undoZip = await JSZip.loadAsync(outUndo);
  await checkPackage(undoZip, "撤销后输出（无透视）");
  // 直接校验 hostMatchesPivotHeader
  assert(hostMatchesPivotHeader(snapUndo, snapUndo.__pivotDefs[0]) === false, "hostMatchesPivotHeader：表头不一致返回 false");

  // 只改数据区（表头仍在）：定义保留
  const snapBody = createdPivotSnapshot(spec, renderGrid, render, (s, meta) => {
    const r = meta.hostRow0 + render.headerRows;
    const c = meta.hostCol0 + 1;
    const cell = s.sheets["sheet2"].cellData[String(r)]?.[String(c)];
    if (cell) cell.v = 99999;
  });
  assert(hostMatchesPivotHeader(snapBody, snapBody.__pivotDefs[0]) === true, "hostMatchesPivotHeader：只改数据区仍一致");
  const outBody = await snapshotToXlsx(snapBody);
  assert((await detectPivotTables(outBody)).count === 1, "撤销联动：只改数据区、表头仍在 → 定义保留");

  // 表头被改：丢弃
  const snapHeader = createdPivotSnapshot(spec, renderGrid, render, (s, meta) => {
    const cell = s.sheets["sheet2"].cellData[String(meta.hostRow0)]?.[String(meta.hostCol0)];
    if (cell) cell.v = "改过的表头";
  });
  const outHeader = await snapshotToXlsx(snapHeader);
  assert((await detectPivotTables(outHeader)).count === 0, "撤销联动：表头被改 → 静默丢弃");

  // 宿主表被删：丢弃
  const snapNoHost = createdPivotSnapshot(spec, renderGrid, render, (s) => {
    delete s.sheets["sheet2"];
    s.sheetOrder = s.sheetOrder.filter((id: string) => id !== "sheet2");
  });
  assert(hostMatchesPivotHeader(snapNoHost, snapNoHost.__pivotDefs[0]) === false, "hostMatchesPivotHeader：宿主表不存在返回 false");
  const outNoHost = await snapshotToXlsx(snapNoHost);
  assert((await detectPivotTables(outNoHost)).count === 0, "撤销联动：宿主表不存在 → 丢弃");
  void computed;
}

function testPivotStoreAndRefreshCore(): void {
  console.log("== PB-3: 会话记录 / 快照抽网格 / 刷新核心（纯函数） ==");
  resetPivotDefsForTests();
  const spec = renderTestSpec();
  const { render } = renderPivotFromGrid(spec, renderGrid, zhOpts);
  const def: PivotSessionDef = {
    spec,
    header: pivotHeaderSignature(render),
    headerRows: render.headerRows,
    rows: render.rows,
    cols: render.cols,
    hostSheetId: "sheet2",
  };
  registerPivotDef("u1", def);
  assert(getPivotDefs("u1").length === 1 && getPivotDefs("u1")[0].spec.name === spec.name, "registerPivotDef / getPivotDefs");
  registerPivotDef("u1", { ...def, spec: { ...spec, host: { sheet: "改名表", cell: "A1" } } });
  assert(getPivotDefs("u1").length === 1 && getPivotDefs("u1")[0].spec.host.sheet === "改名表", "同名注册覆盖更新");
  clearPivotDefs("u1", ["不存在"]);
  assert(getPivotDefs("u1").length === 1, "clearPivotDefs 指定不存在的名字不动");
  clearPivotDefs("u1", [spec.name]);
  assert(getPivotDefs("u1").length === 0, "clearPivotDefs 按名字清理");
  registerPivotDef("u1", def);
  clearPivotDefs("u1");
  assert(getPivotDefs("u1").length === 0, "clearPivotDefs 清空工作簿");
  const cloneCheck = getPivotDefs("u1");
  registerPivotDef("u2", def);
  cloneCheck.push(def);
  assert(getPivotDefs("u2").length === 1, "注册表返回副本，外部修改不影响");

  // 快照抽源网格
  const snap = makeTestSnapshot([{ id: "sheet1", name: "明细", cells: gridToSnapCells(renderGrid) }]);
  const grid = pivotGridFromSnapshot(snap, { sheet: "明细", ref: "A1:D6" });
  assert(
    !!grid && grid.length === 6 && grid[0].join(",") === "区域,产品,季度,销售额" && grid[1][3] === 100 && grid[5][3] === 80 && grid[1][1] === "甲",
    "pivotGridFromSnapshot 按 ref 抽源网格",
  );
  assert(pivotGridFromSnapshot(snap, { sheet: "不存在", ref: "A1:D6" }) === null, "pivotGridFromSnapshot 缺表返回 null");

  // 刷新核心：按新源数据重算，更新表头指纹与尺寸
  const grid2 = renderGrid.map((r) => r.slice()) as PivotGrid;
  grid2[1][3] = 1000;
  for (const row of grid2.slice(1) as any[][]) if (row[2] === "Q2") row[2] = "Q3";
  const next = computeRefreshedPivot(def, grid2, zhOpts);
  const leaf = next.computed.rows.find((r) => r.kind === "leaf" && r.path.join("/") === "东区/甲")!;
  const eastSub = next.computed.rows.find((r) => r.kind === "subtotal" && r.label === "东区")!;
  assert(next.render.cells.some((c) => c.v === 1000), "刷新核心：静态区按新数据重算（1000 出现）");
  assert(pivotValuesEqual(eastSub.values[0] as any, 1050), "刷新核心：东区小计 = 1050");
  assert(pivotValuesEqual(next.computed.grandTotal.values[2] as any, 1400), "刷新核心：总计 = 1400");
  assert(leaf.values[0] === 1000, "刷新核心：叶子值更新");
  assert(next.def.rows === next.render.rows && next.def.cols === next.render.cols, "刷新核心：会话定义尺寸更新");
  assert(
    JSON.stringify(next.def.header) === JSON.stringify(pivotHeaderSignature(next.render)) &&
      next.def.headerRows === next.render.headerRows,
    "刷新核心：表头指纹更新",
  );
  assert(hostMatchesPivotHeader(snap, { ...def, header: next.def.header }) === false, "刷新后指纹与旧静态区不一致（列标签 Q2→Q3，需重写后才一致）");
}

/** PV2-1（提示条「刷新」）纯函数口径：会话表改源 → 重算 → 静态区变化 → 撤销回原（表头指纹口径）+ 多张表全部刷新。
 *  说明：refreshPivot 的 Univer 写入链路进不了 Node（动态 import univer 带 CSS），全链路接线由 e2e 15.7c6 覆盖；
 *  这里验证的是刷新链路的纯函数核心（computeRefreshedPivot + 会话登记 + 撤销联动的指纹契约）。 */
function testNoticeRefreshAll(): void {
  console.log("== PV2-1: 提示条刷新（会话表重算 / 撤销口径 / 多表全部刷新） ==");
  resetPivotDefsForTests();

  // 场景 1：单张会话表——改源两处（一处数值、一处列项）→ 刷新重算 → 静态区变化；撤销回旧静态区后定义按指纹丢弃
  const spec1 = renderTestSpec({ name: "PivotTable1" });
  const render1 = renderPivotFromGrid(spec1, renderGrid, zhOpts).render;
  const def1: PivotSessionDef = {
    spec: spec1,
    header: pivotHeaderSignature(render1),
    headerRows: render1.headerRows,
    rows: render1.rows,
    cols: render1.cols,
    hostSheetId: "sheet2",
  };
  const snapOld = createdPivotSnapshot(spec1, renderGrid, render1); // 刷新前的静态区（= 撤销一步之后的状态）
  registerPivotDef("u-pv21", def1);
  assert(getPivotDefs("u-pv21").length === 1, "PV2-1 刷新：会话表已登记");

  const grid1b = renderGrid.map((r) => r.slice()) as PivotGrid;
  grid1b[1][3] = 1000; // 数值改：东区/甲/Q1 100 → 1000
  for (const row of grid1b.slice(1) as any[][]) if (row[2] === "Q2") row[2] = "Q3"; // 列项改：Q2 → Q3（表头随新源变化）
  const next1 = computeRefreshedPivot(def1, grid1b, zhOpts);
  assert(next1.render.cells.some((c) => c.v === 1000), "PV2-1 刷新：静态区按新源重算（数值 1000 出现）");
  assert(next1.render.cells.some((c) => c.v === "Q3") && !next1.render.cells.some((c) => c.v === "Q2"), "PV2-1 刷新：列项随新源更新（Q3 出现、Q2 消失）");
  assert(JSON.stringify(next1.def.header) !== JSON.stringify(def1.header), "PV2-1 刷新：会话定义表头指纹更新");
  assert(next1.def.rows === next1.render.rows && next1.def.cols === next1.render.cols, "PV2-1 刷新：会话定义尺寸随新渲染更新");

  // 重绘后（writePivotRenderToSheet 的值写回）宿主表与新指纹一致 → 保存时定义照常写入（与创建同一条校验）
  const snapRefreshed = createdPivotSnapshot(next1.spec, grid1b, next1.render);
  assert(hostMatchesPivotHeader(snapRefreshed, next1.def), "PV2-1 刷新：重绘后宿主表与新指纹一致（保存时定义写入）");
  // 撤销一步 = 静态区回到刷新前（旧 render）：新指纹不再匹配 → 保存时按 host-header-mismatch 丢弃定义、静态值保持旧值
  assert(hostMatchesPivotHeader(snapOld, next1.def) === false, "PV2-1 撤销：撤销回旧静态区后新指纹不匹配（保存时定义丢弃）");
  assert(hostMatchesPivotHeader(snapOld, def1), "PV2-1 撤销：旧静态区与旧定义仍一致（撤销后文件不写新定义）");

  // 场景 2：多张表全部刷新——两张会话表（不同宿主/名）各自改源，逐张走同一条重算链路
  //（refreshPivot 不带 name 时遍历该工作簿全部 defs；提示条按钮与 AI 执行器都走这条路径）
  resetPivotDefsForTests();
  const gridEast = renderGrid.map((r) => r.slice()) as PivotGrid;
  for (const row of gridEast.slice(1) as any[][]) {
    if (row[0] === "东区") row[0] = "东南区"; // 表 A 的源：区域改名（数据区标签变）
    if (row[2] === "Q2") row[2] = "Q3"; // 表 A 的源：列项改名（表头指纹随之变化）
  }
  const gridWest = renderGrid.map((r) => r.slice()) as PivotGrid;
  gridWest[5][3] = 800; // 表 B 的源：西区/甲/Q2 80 → 800（纯数值）
  const specA = renderTestSpec({ name: "PivotTable1", source: { sheet: "明细A", ref: "A1:D6" }, host: { sheet: "透视A", cell: "A1" } });
  const specB = renderTestSpec({ name: "PivotTable2", source: { sheet: "明细B", ref: "A1:D6" }, host: { sheet: "透视B", cell: "A1" } });
  const renderA = renderPivotFromGrid(specA, renderGrid, zhOpts).render;
  const renderB = renderPivotFromGrid(specB, renderGrid, zhOpts).render;
  registerPivotDef("u-multi", { spec: specA, header: pivotHeaderSignature(renderA), headerRows: renderA.headerRows, rows: renderA.rows, cols: renderA.cols, hostSheetId: "sheet2" });
  registerPivotDef("u-multi", { spec: specB, header: pivotHeaderSignature(renderB), headerRows: renderB.headerRows, rows: renderB.rows, cols: renderB.cols, hostSheetId: "sheet3" });
  assert(getPivotDefs("u-multi").length === 2, "PV2-1 全部刷新：两张会话表并存");

  const nextA = computeRefreshedPivot(getPivotDefs("u-multi")[0], gridEast, zhOpts);
  const nextB = computeRefreshedPivot(getPivotDefs("u-multi")[1], gridWest, zhOpts);
  assert(nextA.render.cells.some((c) => c.v === "东南区") && !nextA.render.cells.some((c) => c.v === "东区"), "PV2-1 全部刷新：表 A 按自己的源重算（东南区出现、东区消失）");
  assert(nextA.render.cells.some((c) => c.v === "Q3") && !nextA.render.cells.some((c) => c.v === "Q2"), "PV2-1 全部刷新：表 A 列项随新源更新（Q3 出现、Q2 消失）");
  assert(nextB.render.cells.some((c) => c.v === 800), "PV2-1 全部刷新：表 B 按自己的源重算（800 出现）");
  assert(JSON.stringify(nextA.def.header) !== JSON.stringify(pivotHeaderSignature(renderA)), "PV2-1 全部刷新：表 A 指纹更新");
  assert(JSON.stringify(nextB.def.header) === JSON.stringify(pivotHeaderSignature(renderB)), "PV2-1 全部刷新：表 B 纯数值变化、表头指纹不变");

  registerPivotDef("u-multi", nextA.def);
  registerPivotDef("u-multi", nextB.def);
  const after = getPivotDefs("u-multi");
  assert(
    after.length === 2 &&
      after.every((d) =>
        d.spec.name === "PivotTable1"
          ? JSON.stringify(d.header) === JSON.stringify(nextA.def.header)
          : JSON.stringify(d.header) === JSON.stringify(nextB.def.header),
      ),
    "PV2-1 全部刷新：注册表逐张更新、仍为两张",
  );
  resetPivotDefsForTests();
}

function testImportedSpecConverter(): void {
  console.log("== PV2-2: 导入表转换判定（蓝本 §2.1 判定表 12 条，逐条正/反例） ==");
  const kindsOf = (res: ImportedSpecConversion): string => (res.ok ? "可转换" : res.issues.map((i) => `r${i.rule}:${i.kind}${i.field ? "/" + i.field : ""}`).join(", "));
  const verdict = (p: ParsedPivot, ok: boolean, wantIssue: string | null, label: string, ctx: ImportedSpecContext = {}): ImportedSpecConversion => {
    const res = convertImportedPivot(p, ctx);
    assert(res.ok === ok, `${label}：判定=${kindsOf(res)}（期望 ${ok ? "可转换" : `含 ${wantIssue}`}`);
    if (!ok && !res.ok && wantIssue) {
      assert(res.issues.some((i) => `${i.rule}:${i.kind}` === wantIssue), `${label}：原因含 ${wantIssue}`);
    }
    return res;
  };
  const parsed = (tableXml?: string, cacheXml?: string): ParsedPivot => parsePivotsFromRaw(makeMinimalPivotRaw({ tableXml, cacheXml }))[0];

  // 基线（正例）：单行字段 + 求和值字段，全表默认档
  const base = parsed();
  const baseRes = verdict(base, true, null, "判定表基线");
  assert(baseRes.ok && baseRes.spec.host.cell === "A3" && baseRes.spec.host.sheet === "透视", "判定表基线：host（透视!A3）");
  assert(baseRes.ok && baseRes.spec.source.sheet === "明细" && baseRes.spec.source.ref === "A1:C4", "判定表基线：源区域");
  assert(baseRes.ok && baseRes.spec.rows.length === 1 && baseRes.spec.rows[0] === "类别", "判定表基线：行字段=类别");
  assert(baseRes.ok && baseRes.spec.values.length === 1 && baseRes.spec.values[0].agg === "sum" && baseRes.spec.values[0].caption === "求和项:金额", "判定表基线：值字段 sum/标题保留");

  // 第 1 条：PB-2 五类透传（分组 / showDataAs / 计算字段 / 白名单外聚合 / 外部源）
  const groupedCache = PARSE_CACHE_XML.replace(
    '<cacheField name="金额" numFmtId="0"><sharedItems containsNumber="1" count="0"/></cacheField>',
    '<cacheField name="金额" numFmtId="0"><sharedItems containsNumber="1" count="0"/><fieldGroup><rangePr groupInterval="10" startNum="0" endNum="100"/></fieldGroup><groupItems count="2"><s v="0-10"/><s v="10-100"/></groupItems></cacheField>',
  );
  verdict(parsed(undefined, groupedCache), false, "1:groupedField", "第 1 条：分组字段");
  // PV2-6 放宽：支持档 showDataAs 不再判只读，改为「带进 spec」；不支持档（percentDiff）仍报
  const sdaOk = convertImportedPivot(parsed(PARSE_TABLE_XML.replace('subtotal="sum"', 'subtotal="sum" showDataAs="percentOfTotal"')), {});
  assert(sdaOk.ok && sdaOk.spec.values[0]?.showDataAs === "percentOfTotal", "第 1 条放宽：percentOfTotal 可转换且档位带进 spec");
  verdict(parsed(PARSE_TABLE_XML.replace('subtotal="sum"', 'subtotal="sum" showDataAs="percentDiff"')), false, "1:showDataAs", "第 1 条：不支持档仍只读");
  verdict(parsed(undefined, PARSE_CACHE_XML.replace("<cacheField name=\"类别\"", "<cacheField name=\"类别\" formula=\"类别&amp;金额\"")), false, "1:calculatedField", "第 1 条：计算字段");
  verdict(parsed(PARSE_TABLE_XML.replace('subtotal="sum"', 'subtotal="product"')), false, "1:unsupportedAggregation", "第 1 条：白名单外聚合");
  verdict(parsed(undefined, PARSE_CACHE_XML.replace('<worksheetSource ref="A1:C4" sheet="明细"/>', '<worksheetSource name="明细"/>')), false, "1:externalSource", "第 1 条：按表名取源（无 ref）");

  // 第 2 条：非紧凑布局
  verdict(parsed(PARSE_TABLE_XML.replace('dataCaption="值"', 'dataCaption="值" compact="0" compactData="0"')), false, "2:layout-not-compact", "第 2 条：非紧凑布局");
  // （F3 式「只写 outline=1」不改 compact 缺省，仍是紧凑：已在夹具实测里覆盖）

  // 第 3 条：小计在下方
  verdict(parsed(PARSE_TABLE_XML.replace('<pivotField axis="axisRow" showAll="0">', '<pivotField axis="axisRow" subtotalTop="0" showAll="0">')), false, "3:subtotal-below", "第 3 条：小计在下方");

  // 第 4 条：多列字段
  verdict(parsed(PARSE_TABLE_XML.replace('<rowFields count="1"><field x="0"/></rowFields>', '<rowFields count="1"><field x="0"/></rowFields><colFields count="2"><field x="0"/><field x="1"/></colFields>')), false, "4:multi-col-fields", "第 4 条：多列字段");

  // 第 5 条：值字段占位落位（行上出现 -2；列上 -2 不在末位）
  verdict(parsed(PARSE_TABLE_XML.replace('<rowFields count="1"><field x="0"/></rowFields>', '<rowFields count="2"><field x="0"/><field x="-2"/></rowFields>')), false, "5:value-field-position", "第 5 条：值字段在行轴");
  verdict(parsed(PARSE_TABLE_XML.replace('<colItems count="1"><i/></colItems>', '<colFields count="2"><field x="-2"/><field x="1"/></colFields><colItems count="1"><i/></colItems>')), false, "5:value-field-position", "第 5 条：-2 不在列轴末位");

  // 第 6 条：隐藏项 / 自定义项序
  verdict(parsed(PARSE_TABLE_XML.replace('<items count="1"><item t="default"/></items>', '<items count="3"><item x="0"/><item h="1" x="1"/><item t="default"/></items>')), false, "6:hidden-or-reordered-items", "第 6 条：字段里筛掉一项");
  verdict(parsed(PARSE_TABLE_XML.replace('<items count="1"><item t="default"/></items>', '<items count="3"><item x="1"/><item x="0"/><item t="default"/></items>')), false, "6:hidden-or-reordered-items", "第 6 条：项序非恒等");

  // 多行字段用的底表：3 个行字段 + 1 个值字段（cache 三字段：类别/金额/数量）
  const MULTI_CACHE_XML = PARSE_CACHE_XML.replace(
    "</cacheFields>",
    '<cacheField name="数量" numFmtId="0"><sharedItems containsNumber="1" count="0"/></cacheField></cacheFields>',
  ).replace('count="2"', 'count="3"');
  const multiTable = (f0: string, f1: string, f2: string, f3: string): string =>
    PARSE_TABLE_XML
      .replace('count="2"', 'count="4"')
      .replace('<pivotField axis="axisRow" showAll="0"><items count="1"><item t="default"/></items></pivotField>', `<pivotField axis="axisRow" showAll="0" ${f0}><items count="1"><item t="default"/></items></pivotField><pivotField axis="axisRow" showAll="0" ${f1}/><pivotField axis="axisRow" showAll="0" ${f2}/><pivotField axis="axisRow" showAll="0" ${f3}/>`)
      .replace('<rowFields count="1"><field x="0"/></rowFields>', '<rowFields count="3"><field x="0"/><field x="1"/><field x="2"/></rowFields>')
      .replace('<dataField name="求和项:金额" fld="1" subtotal="sum"/>', '<dataField name="求和项:金额" fld="1" subtotal="sum"/><dataField name="求和项:数量" fld="2" subtotal="sum"/>')
      .replace('<dataFields count="1">', '<dataFields count="2">');
  const multiParsed = (f0: string, f1: string, f2: string, f3: string): ParsedPivot =>
    parsePivotsFromRaw(makeMinimalPivotRaw({ tableXml: multiTable(f0, f1, f2, f3), cacheXml: MULTI_CACHE_XML }))[0];

  // 第 7 条：小计方式不是默认档（defaultSubtotal 关 + 具体勾选开）
  verdict(multiParsed("", 'defaultSubtotal="0" sumSubtotal="1"', "", ""), false, "7:non-default-subtotal", "第 7 条：小计方式非默认档");
  // 第 8 条：各字段小计开关不一致（外层两个字段一开一关）
  verdict(multiParsed("", 'defaultSubtotal="0"', "", ""), false, "8:subtotal-switch-mixed", "第 8 条：小计开关不一致");
  // 第 8/9 条正例：全开（真实 Excel 缺省形状）
  const allOn = multiParsed("", "", "", "");
  const allOnRes = verdict(allOn, true, null, "第 8/9 条：外层全开（正例）");
  assert(allOnRes.ok && allOnRes.spec.rowSubtotals === true, "第 8/9 条正例：spec.rowSubtotals=true");
  // 第 9 条：多级行且关闭小计（全关）
  const allOff = multiParsed('defaultSubtotal="0"', 'defaultSubtotal="0"', 'defaultSubtotal="0"', 'defaultSubtotal="0"');
  const allOffRes = verdict(allOff, false, "9:multi-row-no-subtotal", "第 9 条：多级行且关闭小计");
  assert(!allOffRes.ok && allOffRes.issues.length === 1 && allOffRes.issues[0].kind === "multi-row-no-subtotal", "第 9 条：只有这一条原因（第 8 条不误报）");
  // 第 9 条正例：单行字段关小计（F1 形态，不多级行）
  // （F1 夹具实测里覆盖：defaultSubtotal="0" 单行字段可转换）
  // 第 10 条：内层行字段分列显示
  verdict(multiParsed("", 'compact="0"', "", ""), false, "10:inner-row-field-split", "第 10 条：内层行字段分列");

  // 第 11 条：页字段（带选中项 / 多选编码 / ref 里含页字段行）
  const pageTable = (pageFieldAttrs: string, pfAttrs: string, firstHeaderRow = "1"): string =>
    PARSE_TABLE_XML
      .replace('count="2"', 'count="3"')
      .replace('<pivotField dataField="1" showAll="0"/>', '<pivotField dataField="1" showAll="0"/><pivotField axis="axisPage" showAll="0"><items count="1"><item t="default"/></items></pivotField>')
      .replace(`<pivotField axis="axisPage"`, `<pivotField ${pfAttrs} axis="axisPage"`)
      .replace('<colItems count="1"><i/></colItems>', `<pageFields count="1"><pageField fld="2"${pageFieldAttrs}/></pageFields><colItems count="1"><i/></colItems>`)
      .replace('firstHeaderRow="1"', `firstHeaderRow="${firstHeaderRow}"`);
  verdict(parsed(pageTable(' item="1"', "")), false, "11:page-field-filtered", "第 11 条：页字段带选中项");
  verdict(parsed(pageTable("", 'multipleItemSelectionAllowed="1"')), false, "11:page-field-filtered", "第 11 条：页字段多选编码");
  verdict(parsed(pageTable("", "", "2")), false, "11:page-field-filtered", "第 11 条：ref 里含页字段行（firstHeaderRow>1）");

  // 第 12 条：源可用（表存在 / ref 合法 / 值字段个数 / 表头对账）
  const ctxFull: ImportedSpecContext = { sheetNames: ["明细", "透视"], sourceHeader: ["类别", "金额"] };
  verdict(base, true, null, "第 12 条：源在、表头对得上（正例）", ctxFull);
  verdict(base, false, "12:source-sheet-missing", "第 12 条：源表不在", { sheetNames: ["其他"], sourceHeader: ctxFull.sourceHeader });
  verdict(base, false, "12:source-header-mismatch", "第 12 条：表头对不上", { sheetNames: ctxFull.sheetNames, sourceHeader: ["类别X", "金额"] });
  verdict(parsed(undefined, PARSE_CACHE_XML.replace('ref="A1:C4"', 'ref="A1:C"')), false, "12:source-ref-invalid", "第 12 条：源区域引用非法");
  // 值字段上限 3 → 10（2026-12-18 主人反馈）：4 个值字段现在可转换
  const fourValues = PARSE_TABLE_XML
    .replace('<dataFields count="1"><dataField name="求和项:金额" fld="1" subtotal="sum"/></dataFields>',
      '<dataFields count="4"><dataField name="a" fld="1" subtotal="sum"/><dataField name="b" fld="1" subtotal="count"/><dataField name="c" fld="1" subtotal="avg"/><dataField name="d" fld="1" subtotal="max"/></dataFields>');
  verdict(parsed(fourValues), true, null, "第 12 条：值字段 4 个（上限已放宽到 10）");
  // 超上限（11 个）仍判不可转换
  const elevenValues = PARSE_TABLE_XML
    .replace('<dataFields count="1"><dataField name="求和项:金额" fld="1" subtotal="sum"/></dataFields>',
      '<dataFields count="11">' + '<dataField name="x" fld="1" subtotal="sum"/>'.repeat(11) + '</dataFields>');
  verdict(parsed(elevenValues), false, "12:value-count-unsupported", "第 12 条：值字段 11 个超上限");

  // 值字段标题：dataField 无 name 时才补缺省标题（蓝本 §2.1：改过名的不能被界面语言冲掉）
  const unnamed = parsed(PARSE_TABLE_XML.replace('name="求和项:金额" ', ""));
  const unnamedRes = convertImportedPivot(unnamed, {});
  assert(unnamedRes.ok && unnamedRes.spec.values[0].caption === defaultValueCaption("金额", "sum", "zh-CN"), "值字段标题：dataField 无 name 补缺省标题");
  const enRes = convertImportedPivot(unnamed, { lang: "en-US" });
  assert(enRes.ok && enRes.spec.values[0].caption === defaultValueCaption("金额", "sum", "en-US"), "值字段标题：缺省标题按界面语言");

  // 原因文案（zh/en 各抽两条带参数的）
  const hiddenIssue = { rule: 6 as const, kind: "hidden-or-reordered-items" as const, field: "区域" };
  assert(importedSpecIssueText(hiddenIssue, "zh-CN").includes("区域") && importedSpecIssueText(hiddenIssue, "zh-CN").includes("筛掉"), "原因文案 zh：隐藏项带字段名");
  assert(importedSpecIssueText(hiddenIssue, "en-US").includes("Region") === false && importedSpecIssueText(hiddenIssue, "en-US").length > 0, "原因文案 en：非空");
  const colIssue = { rule: 4 as const, kind: "multi-col-fields" as const, detail: "2" };
  assert(importedSpecIssueText(colIssue, "zh-CN").includes("2"), "原因文案 zh：多列字段带数量");

  // pivot-list 口径（R23）：judgeImportedRefreshable 与转换判定同结论
  assert(judgeImportedRefreshable(base).refreshable === true, "pivot-list 口径：基线可刷新");
  assert(judgeImportedRefreshable(allOff).refreshable === false, "pivot-list 口径：关小计多级行不可刷新");
  resetPivotDefsForTests();
}

interface ImportedFixtureExpectation {
  name: string;
  ok: boolean;
  issues?: string[];
  /** 可转换时的 spec 抽查 */
  spec?: { rows: string[]; cols: string[]; filters: string[]; values: { field: string; agg: string; caption: string }[]; hostSheet: string; hostCell: string; sourceSheet: string; rowSubtotals: boolean };
  /** 可转换时的页字段选中项抽查（PV2-5；键 = 字段名） */
  filterSelections?: Record<string, string | string[] | null>;
  /** 多选编码的语义抽查：filterSelections = 缓存共享项全集 − h="1" 隐藏项（共享项序） */
  filterSelectionsMinusHidden?: { field: string; hiddenLabel: string };
  /** 可转换且宿主表带静态区时：转换 → compute/render → 静态区逐格对拍 */
  staticCheck?: boolean;
  /** PV2-7：spec.calcFields 抽查（转换判定放宽后白名单内计算字段带进 spec） */
  calc?: { name: string; formula: string }[];
}

async function testImportedSpecFixtures(): Promise<void> {
  console.log("== PV2-2: 夹具转换实测（F1-F4 / a/ 五份 / F5 真实样本组 / POI 样本） ==");
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const dir = join(repoRoot, "public", "test-assets", "pivot");
  if (!existsSync(dir)) {
    assert(false, "夹具目录 public/test-assets/pivot 存在（先跑 make-pivot-fixtures.ts 与 make-pivot-a-check.ts）");
    return Promise.resolve();
  }
  const zhSum = "求和项:销售额";
  const zhCount = "计数项:销售额";
  const cases: { file: string; tables: ImportedFixtureExpectation[] }[] = [
    { file: "F1.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: true, spec: { rows: ["区域"], cols: [], filters: [], values: [{ field: "销售额", agg: "sum", caption: zhSum }], hostSheet: "透视表", hostCell: "A3", sourceSheet: "订单明细", rowSubtotals: false } }] },
    { file: "F1s.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: false, spec: { rows: ["区域"], cols: [], filters: [], values: [{ field: "销售额", agg: "sum", caption: zhSum }], hostSheet: "透视表", hostCell: "A3", sourceSheet: "订单明细", rowSubtotals: false } }] },
    { file: "F2.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: true, spec: { rows: ["产品"], cols: [], filters: ["季度"], values: [{ field: "销售额", agg: "sum", caption: zhSum }], hostSheet: "透视表", hostCell: "A3", sourceSheet: "订单明细", rowSubtotals: false } }] },
    { file: "F2s.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: false, spec: { rows: ["产品"], cols: [], filters: ["季度"], values: [{ field: "销售额", agg: "sum", caption: zhSum }], hostSheet: "透视表", hostCell: "A3", sourceSheet: "订单明细", rowSubtotals: false } }] },
    {
      file: "F3.xlsx", tables: [{
        name: "PivotTable1", ok: true, staticCheck: true,
        spec: { rows: ["区域", "产品"], cols: ["季度"], filters: [], values: [{ field: "销售额", agg: "sum", caption: zhSum }, { field: "销售额", agg: "count", caption: zhCount }], hostSheet: "透视表", hostCell: "A3", sourceSheet: "订单明细", rowSubtotals: true },
      }],
    },
    { file: "F3s.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: false }] },
    {
      file: "F4.xlsx", tables: [
        { name: "PivotTable1", ok: true, staticCheck: true, spec: { rows: ["区域"], cols: [], filters: [], values: [{ field: "销售额", agg: "sum", caption: zhSum }], hostSheet: "透视表1", hostCell: "A3", sourceSheet: "订单明细1", rowSubtotals: false } },
        { name: "PivotTable2", ok: true, staticCheck: true, spec: { rows: ["区域"], cols: [], filters: [], values: [{ field: "销售额", agg: "sum", caption: zhSum }], hostSheet: "透视表2", hostCell: "A3", sourceSheet: "订单明细2", rowSubtotals: false } },
      ],
    },
    {
      file: "current/F1-current.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: true }],
    },
    { file: "current/F3-current.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: true }] },
    { file: "current/F4-current.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: true }, { name: "PivotTable2", ok: true, staticCheck: true }] },
    { file: "a/A-T3-edited.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: false }] },
    { file: "a/A-T5-src-renamed.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: true }] },
    { file: "a/A-T6-host-renamed.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: true }] },
    { file: "a/A-T8-drop-host.xlsx", tables: [{ name: "PivotTable2", ok: true, staticCheck: false }] },
    { file: "a/A-T10-relocated.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: true }] },
    // F5 真实样本组（POI 形状生成）：三份可转换 + 六份只读，逐份给判定与原因
    {
      file: "f5/F5-two-values.xlsx", tables: [{
        name: "PivotTable1", ok: true, staticCheck: true,
        spec: { rows: ["区域"], cols: ["季度"], filters: [], values: [{ field: "销售额", agg: "sum", caption: zhSum }, { field: "销售额", agg: "count", caption: zhCount }], hostSheet: "透视表", hostCell: "A3", sourceSheet: "订单明细", rowSubtotals: true },
      }],
    },
    {
      file: "f5/F5-page.xlsx", tables: [{
        name: "PivotTable1", ok: true, staticCheck: true,
        spec: { rows: ["产品"], cols: [], filters: ["季度"], values: [{ field: "销售额", agg: "sum", caption: zhSum }], hostSheet: "透视表", hostCell: "A3", sourceSheet: "订单明细", rowSubtotals: true },
      }],
    },
    {
      // PV2-5：单选 @item 页字段放开（选中项转 filterSelections）；静态区照真实 Excel = Q1 过滤后的值
      file: "f5/F5-page-selected.xlsx", tables: [{
        name: "PivotTable1", ok: true, staticCheck: true,
        filterSelections: { 季度: "Q1" },
        spec: { rows: ["产品"], cols: [], filters: ["季度"], values: [{ field: "销售额", agg: "sum", caption: zhSum }], hostSheet: "透视表", hostCell: "A3", sourceSheet: "订单明细", rowSubtotals: true },
      }],
    },
    {
      // PV2-5：多选编码（multipleItemSelectionAllowed + 隐藏 Q2）→ filterSelections = 可见项清单（共享项序）
      file: "f6/F6-page-multi.xlsx", tables: [{
        name: "PivotTable1", ok: true, staticCheck: true,
        filterSelectionsMinusHidden: { field: "季度", hiddenLabel: "Q2" },
        spec: { rows: ["产品"], cols: [], filters: ["季度"], values: [{ field: "销售额", agg: "sum", caption: zhSum }], hostSheet: "透视表", hostCell: "A3", sourceSheet: "订单明细", rowSubtotals: true },
      }],
    },
    { file: "f5/F5-two-rows-sub.xlsx", tables: [{ name: "PivotTable1", ok: true, staticCheck: true }] },
    { file: "f5/F5-two-rows-nosub.xlsx", tables: [{ name: "PivotTable1", ok: false, issues: ["9:multi-row-no-subtotal"] }] },
    { file: "f5/F5-hidden-item.xlsx", tables: [{ name: "PivotTable1", ok: false, issues: ["6:hidden-or-reordered-items"] }] },
    // PV2-6 放宽：percentOfTotal 是支持档——可转换、档位带进 spec、静态区（占比小数，生成器按带档 spec 渲染）逐格对拍
    {
      file: "f5/F5-showdataas.xlsx", tables: [{
        name: "PivotTable1", ok: true, staticCheck: true,
        spec: { rows: ["区域"], cols: [], filters: [], values: [{ field: "销售额", agg: "sum", caption: zhSum, showDataAs: "percentOfTotal" }], hostSheet: "透视表", hostCell: "A3", sourceSheet: "订单明细", rowSubtotals: true },
      }],
    },
    { file: "f5/F5-group-numeric.xlsx", tables: [{ name: "PivotTable1", ok: false, issues: ["1:groupedField"] }] },
    { file: "f5/F5-group-date.xlsx", tables: [{ name: "PivotTable1", ok: false, issues: ["1:groupedField"] }] },
    // PV2-7：计算字段——白名单内可转换（带 spec.calcFields），白名单外（聚合函数）只读
    {
      file: "f5/F5-calc.xlsx", tables: [{
        name: "PivotTable1", ok: true, staticCheck: true,
        spec: { rows: ["区域"], cols: [], filters: [], values: [{ field: "提成", agg: "sum", caption: "求和项:提成" }], hostSheet: "透视表", hostCell: "A3", sourceSheet: "订单明细", rowSubtotals: true },
        calc: [{ name: "提成", formula: "销售额*0.1" }],
      }],
    },
    { file: "f5/F5-calc-bad.xlsx", tables: [{ name: "PivotTable1", ok: false, issues: ["1:calculatedField"] }] },
    // POI 真实样本：行/列各筛掉一项（蓝本 R1 的判定表补洞证据，行/列仍只读）；第二张按表名取源 + 页字段多选
    // （PV2-5：页字段的隐藏项/项序改由第 11 条的选中项解析处理，多选不再触发 6/11 的只读判定）
    {
      file: "reference/ExcelPivotTableSample-apache-poi.xlsx", tables: [
        { name: "PivotTable1", ok: false, issues: ["6:hidden-or-reordered-items", "6:hidden-or-reordered-items"] },
        { name: "PivotTable1", ok: false, issues: ["1:externalSource", "12:source-ref-invalid"] },
      ],
    },
  ];

  const issueKinds = (res: ImportedSpecConversion): string[] => (res.ok ? [] : res.issues.map((i) => `${i.rule}:${i.kind}`));
  const sameKinds = (got: string[], want: string[]): boolean => got.length === want.length && want.every((w) => got.includes(w));
  for (const { file, tables } of cases) {
    const p = join(dir, file);
    if (!existsSync(p)) {
      assert(false, `夹具存在 ${file}（先跑 make-pivot-fixtures.ts 与 make-pivot-a-check.ts）`);
      continue;
    }
    const buf = readFileSync(p);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    const snap: any = await xlsxToSnapshot(ab);
    const sheetNames: string[] = snap.sheets.map((s: any) => String(s.name));
    const pivots = parsePivotsFromRaw(snap.__pivotRaw);
    assert(pivots.length === tables.length, `${file}：解析出 ${tables.length} 张（实际 ${pivots.length}）`);
    for (let i = 0; i < Math.min(pivots.length, tables.length); i++) {
      const p = pivots[i];
      const exp = tables[i];
      const label = `${file}#${i + 1} ${exp.name}`;
      // 表头行（源区域首行）——Node 侧从 cellData 读；refreshPivot 的浏览器链路从源网格读，同口径
      let headerRow: string[] | null = null;
      const srcSheet = snap.sheets.find((s: any) => s.name === p.source.sheet);
      if (srcSheet && p.source.ref) {
        const m = p.source.ref.match(/^[A-Za-z]+(\d+)/);
        const row0 = m ? Number(m[1]) - 1 : 0;
        const row = srcSheet.cellData?.[String(row0)] ?? {};
        headerRow = Object.keys(row).map(Number).sort((a, b) => a - b).map((c) => String(row[String(c)]?.v ?? ""));
      }
      const res = convertImportedPivot(p, { sheetNames, sourceHeader: headerRow });
      assert(res.ok === exp.ok, `${label}：判定=${res.ok ? "可转换" : issueKinds(res).join(",")}（期望 ${exp.ok ? "可转换" : (exp.issues ?? []).join(",")}）`);
      if (!exp.ok && !res.ok) {
        assert(sameKinds(issueKinds(res), exp.issues ?? []), `${label}：原因清单逐条一致（${issueKinds(res).join(",")}）`);
      }
      if (exp.ok && res.ok) {
        const s = res.spec;
        if (exp.spec) {
          assert(JSON.stringify(s.rows) === JSON.stringify(exp.spec.rows), `${label}：行区 ${s.rows.join("/")}`);
          assert(JSON.stringify(s.cols) === JSON.stringify(exp.spec.cols), `${label}：列区 ${s.cols.join("/")}`);
          assert(JSON.stringify(s.filters) === JSON.stringify(exp.spec.filters), `${label}：筛选区 ${s.filters.join("/")}`);
          assert(JSON.stringify(s.values.map((v) => ({ field: v.field, agg: v.agg, caption: v.caption, ...(v.showDataAs ? { showDataAs: v.showDataAs } : {}) }))) === JSON.stringify(exp.spec.values), `${label}：值区（聚合/标题/档位原样保留）`);
          assert(s.host.sheet === exp.spec.hostSheet && s.host.cell === exp.spec.hostCell, `${label}：宿主 ${s.host.sheet}!${s.host.cell}`);
          assert(s.source.sheet === exp.spec.sourceSheet, `${label}：源表 ${s.source.sheet}`);
          assert(s.rowSubtotals === exp.spec.rowSubtotals, `${label}：rowSubtotals=${s.rowSubtotals}`);
        }
        // PV2-5：页字段选中项（单选 / 多选语义）
        if (exp.filterSelections) {
          assert(JSON.stringify(s.filterSelections ?? {}) === JSON.stringify(exp.filterSelections),
            `${label}：filterSelections（${JSON.stringify(s.filterSelections)}）`);
        }
        if (exp.filterSelectionsMinusHidden) {
          const { field, hiddenLabel } = exp.filterSelectionsMinusHidden;
          const sel = s.filterSelections?.[field];
          const fldIdx = p.filters.indexOf(field);
          const info = p.filterFields[fldIdx];
          const shared = p.cacheSharedItems?.[info?.index ?? -1] ?? [];
          const xAt = (pos: number): number => (info?.itemsX && info.itemsX.length > 0 ? info.itemsX[pos] : pos);
          const hiddenSet = new Set<number>();
          (info?.itemsX ?? []).forEach((x2, pos) => { if (info?.itemsHidden?.[pos]) hiddenSet.add(x2); });
          const want = shared.map((_it, x2) => x2).filter((x2) => !hiddenSet.has(x2)).map((x2) => {
            const it = shared[x2];
            return it.kind === "m" ? "(空白)" : it.value ?? "";
          });
          const labels = Array.isArray(sel) ? sel : null;
          assert(Array.isArray(sel), `${label}：多选 → filterSelections.${field} 是数组（${JSON.stringify(sel)}）`);
          assert(labels !== null && JSON.stringify(labels) === JSON.stringify(want),
            `${label}：多选 = 共享项全集−隐藏（got ${JSON.stringify(labels)} want ${JSON.stringify(want)}）`);
          assert(labels !== null && !labels.includes(hiddenLabel), `${label}：隐藏项 ${hiddenLabel} 不在选中清单里`);
        }
        if (exp.calc) {
          assert(
            JSON.stringify(s.calcFields ?? []) === JSON.stringify(exp.calc),
            `${label}：spec.calcFields 带进 spec（${JSON.stringify(s.calcFields ?? [])}）`,
          );
        } else {
          assert(!s.calcFields, `${label}：不带 calcFields 时 spec 也没有（${JSON.stringify(s.calcFields ?? null)}）`);
        }
        if (exp.staticCheck) {
          // 转换 → 重算静态区 → 与夹具宿主表静态区逐格对拍（PB-3 对拍口径；源未改时刷新是同值重写）
          const grid = pivotGridFromSnapshot(snap, s.source);
          assert(!!grid, `${label}：源网格可抽取`);
          if (grid) {
            try {
              const { render } = renderPivotFromGrid(s, grid, { lang: "zh-CN" });
              const hostSheet = snap.sheets.find((x: any) => x.name === s.host.sheet);
              const anchor = parseCellRef(s.host.cell);
              assert(!!hostSheet, `${label}：宿主表 ${s.host.sheet} 在快照里`);
              if (hostSheet) {
                let checked = 0;
                let mismatch: string | null = null;
                for (const cell of render.cells) {
                  if (cell.v === null) continue;
                  const cd = hostSheet.cellData?.[String(anchor.row - 1 + cell.r)]?.[String(anchor.col - 1 + cell.c)];
                  const got = cd?.v === undefined || cd?.v === null ? "" : String(cd.v);
                  const want = String(cell.v);
                  // F1-F4 手写夹具的行标签用前导空格近似缩进、app 渲染用样式缩进——标签列去掉前导空格再比
                  if (got.replace(/^\s+/, "") !== want.replace(/^\s+/, "")) { mismatch = `(${cell.r},${cell.c}) got=${got} want=${want}`; break; }
                  checked++;
                }
                assert(mismatch === null, `${label}：静态区逐格对拍一致${mismatch ? `（${mismatch}）` : ""}`);
                assert(checked > 0, `${label}：静态区对拍 ${checked} 格`);
              }
            } catch (e: any) {
              assert(false, `${label}：转换后可重算（${e?.message ?? String(e)}）`);
            }
          }
        }
      }
    }
  }
}

/* =====================================================================
 * PV2-4：导入表改档摘旧接新（蓝本 §2.2 / §3.4 / §7.4）
 * ===================================================================== */

const b64decode = (b64: string): string => Buffer.from(b64, "base64").toString("utf8");
const b64encodeUtf8 = (s: string): string => Buffer.from(s, "utf8").toString("base64");

/** 把一张导入表的改档（rows 换成 newRows）走完整的应用侧动作：转 spec → 渲染 → 画布写入 → 造 def。
 *  与 applyPivotRespec 的浏览器路径同构（清旧区 = location 跨度、写新区、def 带新指纹/尺寸），只是不依赖 Univer。 */
function respecImportedInSnapshot(
  snap: any,
  tableName: string,
  newRows: string[],
  opts: { patchPart?: (xml: string) => string } = {},
): { def: PivotSessionDef; parsed: ParsedPivot } | null {
  const raw = snap.__pivotRaw;
  let parsed = parsePivotsFromRaw(raw).find((x) => x.name === tableName);
  if (!parsed) return null;
  if (opts.patchPart && parsed.partPath && raw.parts[parsed.partPath]) {
    const parts = { ...raw.parts, [parsed.partPath]: b64encodeUtf8(opts.patchPart(b64decode(raw.parts[parsed.partPath]))) };
    snap.__pivotRaw = { ...raw, parts };
    parsed = parsePivotsFromRaw(snap.__pivotRaw).find((x) => x.name === tableName)!;
  }
  const converted = convertImportedPivot(parsed, { lang: "zh-CN" });
  if (!converted.ok) return null;
  const baseSpec = converted.spec;
  const nextSpec: PivotSpec = { ...baseSpec, rows: [...newRows] };
  const grid = pivotGridFromSnapshot(snap, baseSpec.source)!;
  const { render } = renderPivotFromGrid(nextSpec, grid, { lang: "zh-CN" });
  // 画布写入（applyPivotRespec 同构）：清旧区 = 原部件 location 跨度，再写新渲染
  const anchor = parseCellRef(parsed.host.cell);
  const span = parsed.locationRef ? parseA1Span(parsed.locationRef) : null;
  const sheet = (Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets)).find(
    (s: any) => s.id === parsed!.hostSheetId || s.name === parsed!.hostSheet,
  ) as any;
  if (span && sheet) {
    for (let r = span.row1 - 1; r <= span.row2 - 1; r++) {
      const row = sheet.cellData[String(r)];
      if (!row) continue;
      for (let c = span.col1 - 1; c <= span.col2 - 1; c++) delete row[String(c)];
    }
  }
  if (sheet) {
    const hostRow0 = anchor.row - 1, hostCol0 = anchor.col - 1;
    for (const cell of render.cells) {
      const style = renderStyleToSnap(cell.style);
      if (cell.v === null && !style) continue;
      const row = (sheet.cellData[String(hostRow0 + cell.r)] ??= {});
      const cc: any = {};
      if (cell.v !== null && cell.v !== undefined) cc.v = cell.v;
      if (style) cc.s = style;
      if (Object.keys(cc).length) row[String(hostCol0 + cell.c)] = cc;
    }
  }
  const def: PivotSessionDef = {
    spec: nextSpec,
    header: pivotHeaderSignature(render),
    headerRows: render.headerRows,
    rows: render.rows,
    cols: render.cols,
    ...(parsed.hostSheetId ? { hostSheetId: String(parsed.hostSheetId) } : {}),
    origin: "imported",
    partPath: String(parsed.partPath ?? ""),
    ...(parsed.styleInfo ? { styleTag: parsed.styleInfo } : {}),
    ...(parsed.dataCaption ? { dataCaption: parsed.dataCaption } : {}),
    area: pivotAreaSignature(render),
  };
  return { def, parsed };
}

async function testImportedRespecStripAttach(): Promise<void> {
  console.log("== PV2-4: 导入表改档摘旧接新（dropReplacedImportedTables / 保存输出对账 / 共享缓存 / 失效透出） ==");
  resetPivotDefsForTests();
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const dir = join(repoRoot, "public", "test-assets", "pivot");
  if (!existsSync(dir)) {
    assert(false, "夹具目录存在（先跑 make-pivot-fixtures.ts / make-pivot-a-check.ts）");
    return;
  }
  const loadSnap = async (file: string): Promise<any> => {
    const buf = await readFile(join(dir, file));
    return await xlsxToSnapshot(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
  };

  // ---- 1. dropReplacedImportedTables：无改档记录时输出与输入逐字段相同（同一引用），输入不被修改 ----
  const snap0 = await loadSnap("F3.xlsx");
  const raw0 = snap0.__pivotRaw;
  const raw0Snapshot = JSON.stringify(raw0);
  const resNone = dropReplacedImportedTables(snap0, raw0, []);
  assert(resNone.raw === raw0 && resNone.replaced.length === 0 && resNone.failed.length === 0, "摘旧：无改档记录 → 原引用原样返回");
  const sessionOnlyDef: PivotSessionDef = { spec: { name: "T", source: { sheet: "s", ref: "A1:B2" }, host: { sheet: "h", cell: "A1" }, filters: [], rows: [], cols: [], values: [{ field: "x", agg: "sum", caption: "x" }] } as PivotSpec, header: [], headerRows: 1, rows: 1, cols: 1 };
  const resSession = dropReplacedImportedTables(snap0, raw0, [sessionOnlyDef]);
  assert(resSession.raw === raw0 && resSession.replaced.length === 0, "摘旧：只有会话 def（origin 缺省）→ 原引用原样返回");
  assert(JSON.stringify(raw0) === raw0Snapshot, "摘旧：入参 raw 未被修改（逐字段相同）");

  // ---- 2. 预检 + 摘旧：改档 def 预检过 → 表部件/rels/关系/Override/tables 元数据摘掉，缓存不动 ----
  const snap1 = await loadSnap("F3.xlsx");
  const built1 = respecImportedInSnapshot(snap1, "PivotTable1", ["产品"]);
  assert(!!built1, "改档构造：F3 转换 + 渲染 + 静态区写入成功");
  if (!built1) return;
  const def1 = built1.def;
  snap1.__pivotDefs = [def1];
  snap1.__pivotUnitId = "wb-pv24";
  snap1.__pivotEdited = true;
  const raw1Before = JSON.stringify(snap1.__pivotRaw);
  const dropped = dropReplacedImportedTables(snap1, snap1.__pivotRaw, [def1]);
  assert(dropped.failed.length === 0 && dropped.replaced.length === 1, "摘旧：预检通过，replaced=1");
  assert(dropped.replaced[0]?.name === "PivotTable1" && dropped.replaced[0]?.partPath === "xl/pivotTables/pivotTable1.xml", "摘旧：replaced 带表名与部件路径");
  const rawDropped: any = dropped.raw;
  assert(rawDropped !== snap1.__pivotRaw, "摘旧：返回新对象（不可变）");
  assert(!Object.keys(rawDropped.parts).some((p) => /pivottable/i.test(p)), "摘旧：parts 无表部件与 rels");
  assert(rawDropped.relations.length === 0, "摘旧：relations 已摘");
  assert(!rawDropped.contentTypes.some((t: string) => /pivotTable1/i.test(t)), "摘旧：contentTypes Override 已摘");
  assert((rawDropped.tables ?? []).length === 0, "摘旧：tables 元数据已摘");
  assert(JSON.stringify(rawDropped.caches) === JSON.stringify(snap1.__pivotRaw.caches) && rawDropped.workbookPivotCaches === snap1.__pivotRaw.workbookPivotCaches, "摘旧：缓存元数据不动（级联归 A 侧）");
  assert(JSON.stringify(snap1.__pivotRaw) === raw1Before, "摘旧：入参 raw 未被修改");

  // ---- 3. 预检不过：宿主表头指纹不符（撤销了静态区）→ 不摘旧表、failed 带原因 ----
  const snap2 = await loadSnap("F3.xlsx");
  const built2 = respecImportedInSnapshot(snap2, "PivotTable1", ["产品"]);
  if (built2) {
    // 撤销：宿主表静态区清空（表头没了）
    const sheet2 = (Array.isArray(snap2.sheets) ? snap2.sheets : Object.values(snap2.sheets)).find((s: any) => s.id === "sheet2") as any;
    sheet2.cellData = {};
    const droppedFail = dropReplacedImportedTables(snap2, snap2.__pivotRaw, [built2.def]);
    assert(droppedFail.replaced.length === 0 && droppedFail.failed.length === 1, "预检：撤销后不摘旧表");
    assert(droppedFail.failed[0]?.reason === "host-header-mismatch" && droppedFail.failed[0]?.origin === "imported", "预检：原因 host-header-mismatch + origin=imported");
    assert(droppedFail.raw === snap2.__pivotRaw, "预检：raw 原样（文件保留原表）");
  }

  // ---- 3b. 整区指纹补盲区：改档只动四区、表头区与原表相同（F3 去行字段即此形状）——
  //      撤销回原布局后表头指纹一致，按整区比对判 area-mismatch，不摘旧表 ----
  const snap2b = await loadSnap("F3.xlsx");
  const built2b = respecImportedInSnapshot(snap2b, "PivotTable1", ["产品"]);
  if (built2b) {
    // 撤销 = 画布回到原表布局：把新布局的一个数据区格子改回原表的样子（改一个格即可让整区不符，表头仍一致）
    const sheet2b = (Array.isArray(snap2b.sheets) ? snap2b.sheets : Object.values(snap2b.sheets)).find((s: any) => s.id === "sheet2") as any;
    sheet2b.cellData["5"]["0"].v = "华东";
    assert(hostMatchesPivotHeader(snap2b, built2b.def) === true, "整区盲区：撤销后表头指纹仍一致（复现盲区）");
    const droppedArea = dropReplacedImportedTables(snap2b, snap2b.__pivotRaw, [built2b.def]);
    assert(droppedArea.replaced.length === 0 && droppedArea.failed.length === 1 && droppedArea.failed[0]?.reason === "area-mismatch", `整区盲区：整区比对抓到撤销（${JSON.stringify(droppedArea.failed)}）`);
    assert(droppedArea.raw === snap2b.__pivotRaw, "整区盲区：raw 原样");
  }

  // ---- 4. 摘旧接新保存链：输出部件按新 spec、带回写、整包自检过、回执无丢弃 ----
  const out = await snapshotToXlsx({ ...snap1, __pivotRaw: dropped.raw });
  const zip = await JSZip.loadAsync(out);
  await checkPackage(zip, "摘旧接新：保存成品");
  const ptPaths = Object.keys(zip.files).filter((p) => /^xl\/pivotTables\/pivotTable\d+\.xml$/i.test(p));
  assert(ptPaths.length === 1 && ptPaths[0].toLowerCase() === "xl/pivottables/pivottable1.xml", `摘旧接新：旧部件摘除后新部件仍为 pivotTable1.xml（${ptPaths}）`);
  const ptXml = (await readPart(zip, ptPaths[0])) ?? "";
  assert(ptXml.includes('name="PivotTable1"') && ptXml.includes('dataCaption="值"'), "摘旧接新：新部件 name + dataCaption 带回写");
  assert(ptXml.includes('<rowFields count="1"><field x="1"/></rowFields>'), `摘旧接新：rowFields=[产品]（${(ptXml.match(/<rowFields[^>]*>[\s\S]*?<\/rowFields>/) || [""])[0]}）`);
  assert(ptXml.includes('<field x="2"/><field x="-2"/>'), "摘旧接新：colFields=[季度,-2]（值占位末位）");
  assert(/PivotStyleLight16[^>]*showRowStripes="0"/.test(ptXml), "摘旧接新：pivotTableStyleInfo 带回写（F3 原样式）");
  const locRef = (ptXml.match(/location ref="([^"]*)"/) ?? [])[1] ?? "";
  assert(locRef === "A3:K10", `摘旧接新：location 按新渲染尺寸（${locRef}，产品单行 8 行 × 11 列）`);
  const cdXml = (await readPart(zip, "xl/pivotCache/pivotCacheDefinition1.xml")) ?? "";
  assert(cdXml.includes('saveData="0" refreshOnLoad="1"') && cdXml.includes('<worksheetSource ref="A1:D121" sheet="订单明细"/>'), "摘旧接新：新缓存 saveData=0 + refreshOnLoad=1 + worksheetSource");
  const errors = await checkPivotPackage(zip);
  assert(errors.length === 0, `摘旧接新：checkPivotPackage 零错误（${errors}）`);
  const detected = await detectPivotTables(out);
  assert(detected.count === 1 && detected.sheets.includes("透视表"), "摘旧接新：输出识别 1 张透视表");
  const info = consumePivotSaveOutput("wb-pv24");
  assert(!!info && info.count === 1 && !info.droppedDefs?.length, "摘旧接新：回执 count=1 且无 droppedDefs");
  assert(info?.raw?.tables?.[0]?.name === "PivotTable1", "摘旧接新：回执 raw 提取到新部件");
  // 静态区与 XML 同一布局：回读宿主表，新布局行标签 = 产品（旧「区域」列消失）
  const reparsed: any = await xlsxToSnapshot(out);
  const hostBack = (Array.isArray(reparsed.sheets) ? reparsed.sheets : Object.values(reparsed.sheets)).find((s: any) => s.name === "透视表") as any;
  const gv = (r: number, c: number) => hostBack?.cellData?.[String(r)]?.[String(c)]?.v;
  assert(gv(2, 0) === "求和项:销售额" && gv(3, 0) === "行标签", `摘旧接新：静态区表头（${gv(2, 0)} | ${gv(3, 0)}）`);
  assert(gv(5, 0) === "产品A" && gv(4, 0) !== "东区", `摘旧接新：新布局行标签是产品（A6=${gv(5, 0)}，旧「东区」已不在）`);
  assert(gv(10, 0) === undefined && gv(20, 0) === undefined, `摘旧接新：新区域（8 行）之外无残迹（A11=${gv(10, 0)} A21=${gv(20, 0)}）`);

  // ---- 5. 带回写差异：改档 def 带原部件的自定义 dataCaption / 样式 → 输出原样（写出器缺省值不同） ----
  const snap3 = await loadSnap("F3.xlsx");
  const built3 = respecImportedInSnapshot(snap3, "PivotTable1", ["产品"], {
    patchPart: (xml) =>
      xml
        .replace('dataCaption="值"', 'dataCaption="Values"')
        .replace('<pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="0"',
          '<pivotTableStyleInfo name="PivotStyleMedium9" showRowHeaders="1" showColHeaders="1" showRowStripes="1"'),
  });
  if (built3) {
    assert(built3.def.dataCaption === "Values" && built3.def.styleTag?.name === "PivotStyleMedium9", "带回写：def 带上原部件的自定义 dataCaption / styleTag");
    snap3.__pivotDefs = [built3.def];
    snap3.__pivotUnitId = "wb-pv24b";
    snap3.__pivotEdited = true;
    const dropped3 = dropReplacedImportedTables(snap3, snap3.__pivotRaw, [built3.def]);
    const out3 = await snapshotToXlsx({ ...snap3, __pivotRaw: dropped3.raw });
    const zip3 = await JSZip.loadAsync(out3);
    const pt3 = (await readPart(zip3, "xl/pivotTables/pivotTable1.xml")) ?? "";
    assert(pt3.includes('dataCaption="Values"'), `带回写：dataCaption 原样（${(pt3.match(/dataCaption="[^"]*"/) ?? [""])[0]}）`);
    assert(/PivotStyleMedium9[^>]*showRowStripes="1"/.test(pt3), "带回写：样式原样（Medium9 + 条纹）");
    assert((await checkPivotPackage(zip3)).length === 0, "带回写：整包自检过");
    consumePivotSaveOutput("wb-pv24b");
  }

  // ---- 6. 共享缓存：两张表共用一个缓存，只摘改档那张，另一张部件逐字节不变 ----
  const sharedRaw: any = {
    parts: {
      "xl/pivotTables/pivotTable1.xml": b64encodeUtf8('<pivotTableDefinition xmlns="x" name="T1" cacheId="1"><location ref="A3:B6"/></pivotTableDefinition>'),
      "xl/pivotTables/_rels/pivotTable1.xml.rels": b64encodeUtf8("<Relationships/>"),
      "xl/pivotTables/pivotTable2.xml": b64encodeUtf8('<pivotTableDefinition xmlns="x" name="T2" cacheId="1"><location ref="A3:B6"/></pivotTableDefinition>'),
      "xl/pivotTables/_rels/pivotTable2.xml.rels": b64encodeUtf8("<Relationships/>"),
      "xl/pivotCache/pivotCacheDefinition1.xml": b64encodeUtf8('<pivotCacheDefinition xmlns="x" cacheId="1" saveData="0"/>'),
    },
    relations: [
      { sheet: "透视表1", type: "pivotTable", target: "pivotTable1.xml" },
      { sheet: "透视表2", type: "pivotTable", target: "pivotTable2.xml" },
    ],
    contentTypes: [
      '<Override PartName="/xl/pivotTables/pivotTable1.xml" ContentType="ct"/>',
      '<Override PartName="/xl/pivotTables/pivotTable2.xml" ContentType="ct"/>',
      '<Override PartName="/xl/pivotCache/pivotCacheDefinition1.xml" ContentType="ct"/>',
    ],
    workbookPivotCaches: '<pivotCaches><pivotCache cacheId="1" r:id="rId1"/></pivotCaches>',
    cacheRels: [{ id: "rId1", type: "cacheDef", target: "pivotCache/pivotCacheDefinition1.xml" }],
    sheetIds: { "透视表1": "sheet1", "透视表2": "sheet2" },
    caches: [{ cacheId: "1", path: "xl/pivotCache/pivotCacheDefinition1.xml", def: { saveData: "0", fieldNames: ["a"] } as any }],
    tables: [
      { name: "T1", path: "xl/pivotTables/pivotTable1.xml", cacheId: "1", locationRef: "A3:B6", hostSheet: "透视表1", hostSheetId: "sheet1" },
      { name: "T2", path: "xl/pivotTables/pivotTable2.xml", cacheId: "1", locationRef: "A3:B6", hostSheet: "透视表2", hostSheetId: "sheet2" },
    ],
  };
  // 最小但完整的改档 def：源网格 + 静态区都真实存在，让预检链（表在/指纹/源在/网格/可渲染）全过
  const specShared: PivotSpec = {
    name: "T1", source: { sheet: "数据", ref: "A1:B3" }, host: { sheet: "透视表1", cell: "A3" },
    filters: [], rows: [], cols: [], values: [{ field: "x", agg: "sum", caption: "求和项:x" }],
    layout: "compact", rowSubtotals: false, rowGrandTotals: true, colGrandTotals: true,
  };
  const gridShared: PivotGrid = [["a", "x"], [1, 2], [3, 4]];
  const { render: renderShared } = renderPivotFromGrid(specShared, gridShared, { lang: "zh-CN" });
  const sharedSnap = makeTestSnapshot(
    [
      { id: "sheet0", name: "数据", cells: gridToSnapCells(gridShared) },
      {
        id: "sheet1", name: "透视表1",
        cells: renderShared.cells.filter((c) => c.v !== null).map((c) => ({ r: 2 + c.r, c: c.c, v: c.v })),
      },
      { id: "sheet2", name: "透视表2", cells: [{ r: 2, c: 0, v: "行标签" }] },
    ],
    {},
  );
  const sharedDef: PivotSessionDef = {
    spec: specShared,
    header: pivotHeaderSignature(renderShared),
    headerRows: renderShared.headerRows,
    rows: renderShared.rows,
    cols: renderShared.cols,
    hostSheetId: "sheet1",
    origin: "imported",
    partPath: "xl/pivotTables/pivotTable1.xml",
  };
  const resShared = dropReplacedImportedTables(sharedSnap, sharedRaw, [sharedDef]);
  assert(resShared.failed.length === 0 && resShared.replaced.length === 1 && resShared.replaced[0]?.name === "T1", `共享缓存：只摘改档的 T1（failed=${JSON.stringify(resShared.failed)}）`);
  const sharedDropped: any = resShared.raw;
  assert(sharedDropped !== sharedRaw, "共享缓存：返回新对象");
  assert(sharedDropped.parts["xl/pivotTables/pivotTable2.xml"] === sharedRaw.parts["xl/pivotTables/pivotTable2.xml"], "共享缓存：另一张表部件逐字节不变");
  assert(sharedDropped.parts["xl/pivotTables/_rels/pivotTable2.xml.rels"] === sharedRaw.parts["xl/pivotTables/_rels/pivotTable2.xml.rels"], "共享缓存：另一张表的 rels 逐字节不变");
  assert(sharedDropped.parts["xl/pivotCache/pivotCacheDefinition1.xml"] === sharedRaw.parts["xl/pivotCache/pivotCacheDefinition1.xml"], "共享缓存：共用缓存逐字节不变");
  assert(sharedDropped.tables?.length === 1 && sharedDropped.tables[0].name === "T2", "共享缓存：tables 元数据只剩 T2");
  assert(sharedDropped.contentTypes.length === 2 && sharedDropped.relations.length === 1, "共享缓存：接线只摘 T1 的两条");
  assert(sharedDropped.relations[0]?.target === "pivotTable2.xml", "共享缓存：留下的关系指向 T2");

  // ---- 7. 保存时定义被丢弃的透出（R17）：撤销 → 回执 droppedDefs（会话表与导入表两路） ----
  // 会话表路径（origin 缺省）：静态区被撤销 → snapshotToXlsx 回执 droppedDefs
  resetPivotDefsForTests();
  const specS = renderTestSpec();
  const { render: renderS } = renderPivotFromGrid(specS, renderGrid, zhOpts);
  const snapUndoS = createdPivotSnapshot(specS, renderGrid, renderS, (s) => { s.sheets["sheet2"].cellData = {}; });
  await snapshotToXlsx(snapUndoS);
  const infoUndoS = consumePivotSaveOutput("wb-created");
  assert(!!infoUndoS?.droppedDefs?.length && infoUndoS.droppedDefs[0]?.name === specS.name && infoUndoS.droppedDefs[0]?.reason === "host-header-mismatch", `透出：会话表撤销 → 回执 droppedDefs（${JSON.stringify(infoUndoS?.droppedDefs)}）`);
  // 导入表路径（origin=imported）：改档后撤销 → 回执 droppedDefs 带 origin
  const snapUndoI = await loadSnap("F3.xlsx");
  const builtUndo = respecImportedInSnapshot(snapUndoI, "PivotTable1", ["产品"]);
  if (builtUndo) {
    const sheetU = (Array.isArray(snapUndoI.sheets) ? snapUndoI.sheets : Object.values(snapUndoI.sheets)).find((s: any) => s.id === "sheet2") as any;
    sheetU.cellData = {};
    snapUndoI.__pivotDefs = [builtUndo.def];
    snapUndoI.__pivotUnitId = "wb-pv24undo";
    snapUndoI.__pivotEdited = true;
    const outUndoI = await snapshotToXlsx(snapUndoI);
    const infoUndoI = consumePivotSaveOutput("wb-pv24undo");
    assert(!!infoUndoI?.droppedDefs?.length && infoUndoI.droppedDefs[0]?.origin === "imported" && infoUndoI.droppedDefs[0]?.reason === "host-header-mismatch", `透出：导入表改档撤销 → 回执 droppedDefs.origin=imported（${JSON.stringify(infoUndoI?.droppedDefs)}）`);
    const zipUndoI = await JSZip.loadAsync(outUndoI);
    const ptUndo = (await readPart(zipUndoI, "xl/pivotTables/pivotTable1.xml")) ?? "";
    assert(ptUndo.includes("<rowFields count=\"2\">"), "透出：撤销后输出保留原部件（rowFields 仍是两字段）");
    assert((await checkPivotPackage(zipUndoI)).length === 0, "透出：保留原表路径整包自检过");
    void outUndoI;
  }

  // ---- 8. F4 共享源对拍：只改档表 1，表 2 部件逐字节不变、缓存 2 原样 ----
  const snapF4 = await loadSnap("F4.xlsx");
  const rawF4: any = snapF4.__pivotRaw;
  const builtF4 = respecImportedInSnapshot(snapF4, "PivotTable1", ["产品"]);
  if (builtF4) {
    snapF4.__pivotDefs = [builtF4.def];
    snapF4.__pivotUnitId = "wb-pv24f4";
    snapF4.__pivotEdited = true;
    const droppedF4 = dropReplacedImportedTables(snapF4, rawF4, [builtF4.def]);
    assert(droppedF4.replaced.length === 1, "F4：表 1 改档预检过");
    const outF4 = await snapshotToXlsx({ ...snapF4, __pivotRaw: droppedF4.raw });
    const zipF4 = await JSZip.loadAsync(outF4);
    const pt2Out = (await readPart(zipF4, "xl/pivotTables/pivotTable2.xml")) ?? "";
    assert(pt2Out === b64decode(rawF4.parts["xl/pivotTables/pivotTable2.xml"]), "F4：表 2 部件逐字节不变");
    const cd2Out = (await readPart(zipF4, "xl/pivotCache/pivotCacheDefinition2.xml")) ?? "";
    assert(!!cd2Out && cd2Out.includes('refreshOnLoad="1"') && cd2Out.includes('saveData="0"'), "F4：缓存 2 原样回注（只打 refreshOnLoad/saveData 补丁）");
    assert((await checkPivotPackage(zipF4)).length === 0, "F4：整包自检过");
    const detF4 = await detectPivotTables(outF4);
    assert(detF4.count === 2, `F4：输出识别 2 张（改档表 1 新部件 + 原表 2）`);
    consumePivotSaveOutput("wb-pv24f4");
  }
}

/* =====================================================================
 * PV2-5：页字段筛选生效（蓝本 §7.5 / R14 / §5.4；探针 scripts/probe-pv25-pagefield.ts 的语义落地）
 * ===================================================================== */

/** 确定性测试数据：总计 520；Q1=180（东130/西50）；Q2=280；空白季度=60 */
const pv25Grid: PivotGrid = [
  ["区域", "产品", "季度", "销售额"],
  ["东区", "甲", "Q1", 100],
  ["东区", "乙", "Q2", 200],
  ["西区", "甲", "Q1", 50],
  ["西区", "乙", "Q2", 80],
  ["东区", "甲", "Q1", 30],
  ["西区", "乙", null, 60],
];

function pv25Spec(filterSelections?: Record<string, string | string[] | null>): PivotSpec {
  return {
    name: "PivotTablePV25",
    source: { sheet: "明细", ref: "A1:D7" },
    host: { sheet: "透视", cell: "A3" },
    filters: ["季度"],
    rows: ["区域"],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
    ...(filterSelections !== undefined ? { filterSelections } : {}),
    layout: "compact",
    rowSubtotals: false,
    rowGrandTotals: true,
    colGrandTotals: true,
  };
}

function testPv25ComputeFilter(): void {
  console.log("== PV2-5: compute 页字段过滤（单选/多选/全部/空白/未知项） ==");
  const grandOf = (sel?: Record<string, string | string[] | null>): number => {
    const r = computePivot(pv25Spec(sel), pv25Grid, zhOpts);
    return typeof r.grandTotal.values[0] === "number" ? r.grandTotal.values[0] : -1;
  };
  assert(grandOf() === 520, "compute：无 filterSelections 键 = 全部（520）");
  assert(grandOf({ 季度: null }) === 520, "compute：显式 null = 全部（520）");
  assert(grandOf({ 季度: "Q1" }) === 180, "compute：单选 Q1 = 180");
  assert(grandOf({ 季度: "Q2" }) === 280, "compute：单选 Q2 = 280");
  assert(grandOf({ 季度: ["Q1", "Q2"] }) === 460, "compute：多选 [Q1,Q2] = 460（空白行排除）");
  assert(grandOf({ 季度: "(空白)" }) === 60, "compute：选空白 = 60（m 键与轴单元空白一致）");
  assert(grandOf({ 季度: "Q9" }) === 0, "compute：未知标签 = 全滤空（sum 0）");
  const eastOnly = computePivot(pv25Spec({ 季度: "Q1" }), pv25Grid, zhOpts);
  const east = eastOnly.rows.find((r) => r.label === "东区");
  assert(east && east.values[0] === 130, "compute：过滤后行值（东区 Q1 = 130）");
  assert(eastOnly.dataRows === 3, "compute：dataRows = 过滤后的行数（3）");
  // 能力校验仍在未过滤的源上（过滤不改变列是否数值列）
  const caps = pivotValueFieldCapabilities(pv25Spec({ 季度: "Q1" }), pv25Grid, zhOpts);
  assert(caps[0].allowed && caps[0].numericField, "compute：能力校验按源列（过滤不影响）");
  // 旧 spec（无 filterSelections 键）与 v1 行为逐位一致
  const plain = computePivot(pv25Spec(), pv25Grid, zhOpts);
  const baseline = computePivot({ ...pv25Spec(), filterSelections: undefined }, pv25Grid, zhOpts);
  assert(JSON.stringify(plain.grandTotal.values) === JSON.stringify(baseline.grandTotal.values), "compute：undefined 键与旧 spec 等价");
  resetPivotDefsForTests();
}

function testPv25Pv27FilterPlusCalc(): void {
  console.log("== PV2-5×PV2-7 集成：页字段过滤 + 计算字段（虚拟列按原行号对位） ==");
  // 过滤在聚合前（PV2-5）、虚拟列也在聚合前（PV2-7）：虚拟列按全量行求值，
  // 过滤后聚合取值必须回原行号，否则「筛选+计算字段」组合整体错位（合并修复回归钉）。
  const base = pv25Spec({ 季度: "Q1" });
  const spec: PivotSpec = {
    ...base,
    calcFields: [{ name: "提成", formula: "销售额*0.1" }],
    values: [{ field: "提成", agg: "sum", caption: "求和项:提成" }],
  };
  const r = computePivot(spec, pv25Grid, zhOpts);
  // Q1 = 东130/西50/东30 → 提成 10+5+3 = 18
  assert(r.grandTotal.values[0] === 18, `compute：过滤+计算字段总计 18（实际 ${r.grandTotal.values[0]}）`);
  const east = r.rows.find((x) => x.label === "东区");
  assert(east && east.values[0] === 13, `compute：过滤+计算字段东区 13（实际 ${east?.values[0]}）`);
  // 不过滤时全量 520 → 52（同 spec 换选中项只动过滤，不动虚拟列）
  const rAll = computePivot({ ...spec, filterSelections: undefined }, pv25Grid, zhOpts);
  assert(rAll.grandTotal.values[0] === 52, `compute：全量提成 52（实际 ${rAll.grandTotal.values[0]}）`);
}

function testPv25AxisLabels(): void {
  console.log("== PV2-5: pivotAxisLabels（下拉选项，与 compute 同一套标签归一/排序） ==");
  const labels = pivotAxisLabels(pv25Grid, 2, { lang: "zh-CN" });
  assert(JSON.stringify(labels) === JSON.stringify(["Q1", "Q2", "(空白)"]), `axisLabels：Q1/Q2/空白升序（${JSON.stringify(labels)}）`);
  const boolGrid: PivotGrid = [["v", "f"], ["x", true], ["y", false], ["z", true]];
  assert(JSON.stringify(pivotAxisLabels(boolGrid, 1, { lang: "zh-CN" })) === JSON.stringify(["FALSE", "TRUE"]), "axisLabels：布尔归一 TRUE/FALSE");
  assert(pivotAxisLabels([["a"], ["x"]], 0, { lang: "zh-CN" }).join(",") === "x", "axisLabels：单值列");
  resetPivotDefsForTests();
}

function testPv25RenderPageCells(): void {
  console.log("== PV-5: render 页字段行（ref 外、r=-2 横排） ==");
  const { render } = renderPivotFromGrid(pv25Spec({ 季度: "Q1" }), pv25Grid, zhOpts);
  assert(render.pageCells.length === 2, `pageCells：一对（${render.pageCells.length}）`);
  assert(render.pageCells[0].r === -2 && render.pageCells[0].c === 0 && render.pageCells[0].v === "季度", "pageCells：字段名格 (−2,0)=季度");
  assert(render.pageCells[1].r === -2 && render.pageCells[1].c === 1 && render.pageCells[1].v === "Q1", "pageCells：当前值格 (−2,1)=Q1");
  assert(render.rows === 4 && render.cells.every((c) => c.r >= 0), "pageCells：结果区几何不变（页行不在 cells 里）");
  const { render: rAll } = renderPivotFromGrid(pv25Spec(null), pv25Grid, zhOpts);
  assert(rAll.pageCells[1].v === "(全部)", "pageCells：无选中显示 (全部)");
  const { render: rMulti } = renderPivotFromGrid(pv25Spec({ 季度: ["Q1", "Q2"] }), pv25Grid, zhOpts);
  assert(rMulti.pageCells[1].v === "(多项)", "pageCells：多选显示 (多项)");
  const { render: rNone } = renderPivotFromGrid({ ...pv25Spec(), filters: [] }, pv25Grid, zhOpts);
  assert(rNone.pageCells.length === 0, "pageCells：无页字段的表不产页行");
  assert(pivotPageFieldDisplayText(null, "(全部)", "(多项)") === "(全部)", "displayText：null → 全部");
  assert(pivotPageFieldDisplayText(["a"], "(全部)", "(多项)") === "(多项)", "displayText：数组 → 多项");
  assert(pivotPageFieldDisplayText("Q1", "(全部)", "(多项)") === "Q1", "displayText：单选 → 标签");
  resetPivotDefsForTests();
}

function testPv25XmlWriteBack(): void {
  console.log("== PV2-5: XML 写回 pageField@item / 多选编码 + 解析往返 ==");
  // 单选：@item = 共享项下标（恒等项表下与 <items> 位置一致；共享项首现序 [Q1, Q2, m]）
  const single = buildPivotParts(pv25Spec({ 季度: "Q1" }), pv25Grid, zhOpts);
  assert(single.pivotTableXml.includes(`<pageField fld="2" item="0"/>`), `写回：单选 @item=0（${(single.pivotTableXml.match(/<pageField[^>]*\/>/) ?? [""])[0]}）`);
  assert(single.pivotTableXml.includes(`<pivotField axis="axisPage" showAll="0">`), "写回：单选页字段不带 multipleItemSelectionAllowed");
  assert(!single.pivotTableXml.includes(`h="1"`), "写回：单选无隐藏项");
  const single2 = buildPivotParts(pv25Spec({ 季度: "Q2" }), pv25Grid, zhOpts);
  assert(single2.pivotTableXml.includes(`<pageField fld="2" item="1"/>`), "写回：单选 Q2 @item=1");
  // 空白选中：zh 文案经 blankLabel 选项匹配 m 项；en 文案走缺省兜底
  const blankSel = buildPivotParts(pv25Spec({ 季度: "(空白)" }), pv25Grid, { blankLabel: "(空白)" });
  assert(blankSel.pivotTableXml.includes(`<pageField fld="2" item="2"/>`), "写回：空白选中 item=2（m 项）");
  const blankSelEn = buildPivotParts(pv25Spec({ 季度: "(Blank)" }), pv25Grid, { blankLabel: "(BlanK)".toLowerCase() });
  assert(blankSelEn.pivotTableXml.includes(`item="2"`), "写回：en 空白文案缺省兜底也匹配 m 项");
  // 多选：multipleItemSelectionAllowed + 隐藏 m 项（[Q1,Q2] 选中 → 只有 m 被隐藏）
  const multi = buildPivotParts(pv25Spec({ 季度: ["Q1", "Q2"] }), pv25Grid, zhOpts);
  assert(multi.pivotTableXml.includes(`<pivotField axis="axisPage" multipleItemSelectionAllowed="1" showAll="0">`), "写回：多选 pivotField@multipleItemSelectionAllowed=1");
  assert(multi.pivotTableXml.includes(`<item h="1" x="2"/>`), "写回：多选隐藏未选中的 m 项（x=2）");
  assert(multi.pivotTableXml.includes(`<pageField fld="2"/>`), "写回：多选 pageField 不带 item");
  // 无选中：与 v1 金样板逐字节一致（未选页字段的表不变）
  const none = buildPivotParts(pv25Spec(), pv25Grid, zhOpts);
  assert(none.pivotTableXml.includes(`<pageFields count="1"><pageField fld="2"/></pageFields>`), "写回：无选中维持 v1 形态 <pageField fld=2/>");
  // 选中标签不在共享项里 → 抛错（宁可不写，不把筛选静默放大成全部）
  let threw = false;
  try { buildPivotParts(pv25Spec({ 季度: "Q9" }), pv25Grid, zhOpts); } catch { threw = true; }
  assert(threw, "写回：未知选中标签抛错（不静默丢筛选）");

  // 解析往返：写 → 包成 raw → parse → resolvePageFieldSelection → 同一标签
  const roundTrip = (sel: string | string[] | null): string | string[] | null | "convert-failed" => {
    const parts = buildPivotParts(pv25Spec(sel === null ? undefined : { 季度: sel }), pv25Grid, zhOpts);
    const raw: PivotRawLike = {
      parts: {
        "xl/pivotTables/pivotTable1.xml": b64utf8(parts.pivotTableXml),
        "xl/pivotCache/pivotCacheDefinition1.xml": b64utf8(parts.cacheDefinitionXml),
      },
      relations: [{ sheet: "透视", type: RT_PIVOT_TABLE, target: "../pivotTables/pivotTable1.xml" }],
      sheetIds: { 透视: "sheet2" },
      caches: [{ cacheId: "1", path: "xl/pivotCache/pivotCacheDefinition1.xml" }],
      tables: [{ name: "PivotTablePV25", path: "xl/pivotTables/pivotTable1.xml", cacheId: "1", hostSheet: "透视" }],
    };
    const parsed = parsePivotsFromRaw(raw)[0];
    if (!parsed) return "convert-failed";
    const conv = convertImportedPivot(parsed, { lang: "zh-CN" });
    if (!conv.ok) return "convert-failed";
    return conv.spec.filterSelections?.["季度"] ?? null;
  };
  assert(roundTrip("Q1") === "Q1", "往返：单选 Q1 写→读一致");
  assert(roundTrip("Q2") === "Q2", "往返：单选 Q2 写→读一致");
  assert(JSON.stringify(roundTrip(["Q1", "Q2"])) === JSON.stringify(["Q1", "Q2"]), "往返：多选 [Q1,Q2] 写→读一致");
  assert(roundTrip(null) === null, "往返：无选中 → null（全部）");
  resetPivotDefsForTests();
}

function testPv25ImportedSpecSynthetic(): void {
  console.log("== PV2-5: importedSpec 选中项解析（乱序两层间接 / 单选带隐藏 / 多选全可见） ==");
  // 底表：pivotFields 加到 3 个（行 / 值 / 页），缓存同步加第 3 个字段「页」（共享项 Q1/Q2/m）——
  // 页字段 fld=2 要能在 cacheSharedItems 里找到共享项清单
  const tableOf = (itemsXml: string, pageFieldAttrs: string, pfAttrs: string): string =>
    PARSE_TABLE_XML
      .replace('count="2"', 'count="3"')
      .replace('<pivotField dataField="1" showAll="0"/>', `<pivotField dataField="1" showAll="0"/><pivotField ${pfAttrs} axis="axisPage" showAll="0">${itemsXml}</pivotField>`)
      .replace('<colItems count="1"><i/></colItems>', `<pageFields count="1"><pageField fld="2"${pageFieldAttrs}/></pageFields><colItems count="1"><i/></colItems>`);
  const parsedOf = (tableXml: string, cacheXml?: string): ParsedPivot => parsePivotsFromRaw(makeMinimalPivotRaw({ tableXml, cacheXml }))[0];

  // 乱序项表：@item 走两层间接（位置 0 → x=2 → m→(空白)？不对——x=2 是 m；探针 D1 口径）。
  // 共享项 = [Q1, Q2, m]；项表 [x2, x0, x1] → 位置 0=x2=(空白)，位置 1=x0=Q1，位置 2=x1=Q2
  const reordered = parsedOf(tableOf('<items count="4"><item x="2"/><item x="0"/><item x="1"/><item t="default"/></items>', ' item="0"', ""), PARSE_CACHE_XML_WITH_PAGE);
  const convReordered = convertImportedPivot(reordered, {});
  assert(convReordered.ok && convReordered.spec.filters[0] === "页",
    `乱序底表的页字段是「页」（filters=${JSON.stringify(convReordered.ok ? convReordered.spec.filters : convReordered.issues)}）`);
  const selReordered = resolvePageFieldSelection(reordered, reordered.filterFields[0], 0, "(空白)");
  assert("sel" in selReordered && selReordered.sel === "(空白)", `乱序：item=0 → x=2 → m → (空白)（got ${JSON.stringify(selReordered)}）`);
  const selReordered2 = (() => {
    const t2 = parsedOf(tableOf('<items count="4"><item x="2"/><item x="0"/><item x="1"/><item t="default"/></items>', ' item="1"', ""), PARSE_CACHE_XML_WITH_PAGE);
    return resolvePageFieldSelection(t2, t2.filterFields[0], 0, "(空白)");
  })();
  assert("sel" in selReordered2 && selReordered2.sel === "Q1", `乱序：item=1 → x=0 → Q1（got ${JSON.stringify(selReordered2)}）`);
  const conv2 = convertImportedPivot(parsedOf(tableOf('<items count="4"><item x="2"/><item x="0"/><item x="1"/><item t="default"/></items>', ' item="1"', ""), PARSE_CACHE_XML_WITH_PAGE), {});
  assert(conv2.ok && conv2.spec.filterSelections?.["页"] === "Q1", `乱序往返：spec.filterSelections.页 = Q1（${JSON.stringify(conv2.ok ? conv2.spec.filterSelections : conv2.issues)}）`);
  // 乱序项表不再触发第 6 条（页字段的项序是选中项编码）
  assert(conv2.ok && conv2.issues.length === 0, "乱序：页字段项序不触发 6:hidden-or-reordered-items");

  // item 越界 / 单选带隐藏 → 第 11 条只读
  const outOfRange = parsedOf(tableOf('<items count="2"><item x="0"/><item t="default"/></items>', ' item="5"', ""), PARSE_CACHE_XML_WITH_PAGE);
  const convRange = convertImportedPivot(outOfRange, {});
  assert(!convRange.ok && convRange.issues.some((i) => i.rule === 11 && i.kind === "page-field-filtered"), "越界：item=5 → 11:page-field-filtered");

  const singleHidden = parsedOf(tableOf('<items count="3"><item x="0"/><item h="1" x="1"/><item t="default"/></items>', ' item="0"', ""), PARSE_CACHE_XML_WITH_PAGE);
  const convSingleHidden = convertImportedPivot(singleHidden, {});
  assert(!convSingleHidden.ok && convSingleHidden.issues.some((i) => i.rule === 11), "单选带隐藏项：保守只读（11）");

  // 多选全可见 → 无选中键；多选部分隐藏 → 数组（共享项序）
  const multiAll = parsedOf(tableOf('<items count="4"><item x="0"/><item x="1"/><item x="2"/><item t="default"/></items>', "", 'multipleItemSelectionAllowed="1"'), PARSE_CACHE_XML_WITH_PAGE);
  const convMultiAll = convertImportedPivot(multiAll, {});
  assert(convMultiAll.ok && convMultiAll.spec.filterSelections?.["页"] === undefined, "多选全可见：无选中（全部）");
  const multiPart = parsedOf(tableOf('<items count="4"><item x="0"/><item h="1" x="1"/><item x="2"/><item t="default"/></items>', "", 'multipleItemSelectionAllowed="1"'), PARSE_CACHE_XML_WITH_PAGE);
  const convMultiPart = convertImportedPivot(multiPart, {});
  assert(convMultiPart.ok && JSON.stringify(convMultiPart.spec.filterSelections?.["页"]) === JSON.stringify(["Q1", "(空白)"]),
    `多选部分隐藏：可见=全集−h项（${JSON.stringify(convMultiPart.ok ? convMultiPart.spec.filterSelections : convMultiPart.issues)}）`);
  const convMulti2 = convertImportedPivot(parsedOf(tableOf('<items count="4"><item x="0"/><item h="1" x="2"/><item t="default"/></items>', "", 'multipleItemSelectionAllowed="1"'), PARSE_CACHE_XML_WITH_PAGE), {});
  assert(convMulti2.ok && JSON.stringify(convMulti2.spec.filterSelections?.["页"]) === JSON.stringify(["Q1", "Q2"]), "多选隐藏乱序 x=2：两层间接定位 m");
  resetPivotDefsForTests();
}

/** 页字段合成用例的三字段缓存：类别 / 金额 / 页（共享项 Q1、Q2、m） */
const PARSE_CACHE_XML_WITH_PAGE = PARSE_CACHE_XML.replace(
  "</cacheFields>",
  '<cacheField name="页" numFmtId="0"><sharedItems count="3"><s v="Q1"/><s v="Q2"/><m/></sharedItems></cacheField></cacheFields>',
);

async function testPv25StoreAnchorsAndArea(): Promise<void> {
  console.log("== PV2-5: 锚点迁移 / computeRefreshedPivot 整区指纹 / attach area 校验 ==");
  assert(shiftHostCellForPageFields("A1") === "A3", "锚点：A1 → A3");
  assert(shiftHostCellForPageFields("B2") === "B4", "锚点：B2 → B4");
  assert(shiftHostCellForPageFields("AA10") === "AA12", "锚点：AA10 → AA12");

  // 带生效选中项的 def 留整区指纹；无选中（会话表）不留
  const defSel: PivotSessionDef = { spec: pv25Spec({ 季度: "Q1" }), header: [], headerRows: 1, rows: 1, cols: 1 };
  const updSel = computeRefreshedPivot(defSel, pv25Grid, zhOpts);
  assert(!!updSel.def.area && updSel.def.area.length > 0, "area：带选中项的会话 def 留整区指纹");
  const defPlain: PivotSessionDef = { spec: pv25Spec(), header: [], headerRows: 1, rows: 1, cols: 1 };
  const updPlain = computeRefreshedPivot(defPlain, pv25Grid, zhOpts);
  assert(!updPlain.def.area, "area：无选中的会话 def 不留（与 v1 同形）");

  // attach：带选中项的会话表保存 → pageField@item 写进输出；撤销数据区 → area-mismatch 丢弃
  const spec = pv25Spec({ 季度: "Q1" });
  const { render } = renderPivotFromGrid(spec, pv25Grid, zhOpts);
  const anchor = parseCellRef(spec.host.cell);
  const hostCells: SnapCellInput[] = [];
  // 页字段行 + 空行（锚点上方两行）照 createPivotTable 的写法
  for (const pc of render.pageCells) hostCells.push({ r: anchor.row - 1 + pc.r, c: anchor.col - 1 + pc.c, v: pc.v });
  for (const cell of render.cells) if (cell.v !== null) hostCells.push({ r: anchor.row - 1 + cell.r, c: anchor.col - 1 + cell.c, v: cell.v });
  const def: PivotSessionDef = {
    spec,
    header: pivotHeaderSignature(render),
    headerRows: render.headerRows,
    rows: render.rows,
    cols: render.cols,
    area: pivotAreaSignature(render),
    anchorLifted: true,
    hostSheetId: "sheet2",
  };
  const srcRange = parseRangeRef(spec.source.ref);
  const mkSnap = (mutate?: (s: any) => void): any => {
    const snap = makeTestSnapshot(
      [
        { id: "sheet1", name: spec.source.sheet, cells: gridToSnapCells(pv25Grid, srcRange.start.row - 1, srcRange.start.col - 1) },
        { id: "sheet2", name: spec.host.sheet, cells: hostCells },
      ],
      { id: "wb-pv25", name: "wb-pv25", __pivotDefs: [JSON.parse(JSON.stringify(def))], __pivotUnitId: "wb-pv25" },
    );
    mutate?.(snap);
    return snap;
  };
  resetPivotDefsForTests();
  const out = await snapshotToXlsx(mkSnap());
  const zip = await JSZip.loadAsync(out);
  const errors = await checkPivotPackage(zip);
  assert(errors.length === 0, `PV2-5 保存：整包自检过（${errors.join(";")}）`);
  const ptXml = (await readPart(zip, "xl/pivotTables/pivotTable1.xml")) ?? "";
  assert(ptXml.includes('<pageField fld="2" item="0"/>'), `PV2-5 保存：输出 pageField@item=0（${(ptXml.match(/<pageField[^>]*\/>/) ?? [""])[0]}）`);
  const loc = (ptXml.match(/<location[^>]*\/>/) ?? [""])[0];
  assert(loc.includes('ref="A3:B6"'), `PV2-5 保存：location 在 A3 起、不含页字段行（${loc}）`);
  const hostSheetOut = (await xlsxToSnapshot(out)).sheets.find((s: any) => s.name === "透视") as any;
  assert(hostSheetOut?.cellData?.["0"]?.["0"]?.v === "季度" && hostSheetOut?.cellData?.["0"]?.["1"]?.v === "Q1", "PV2-5 保存：页字段行 A1/B1 在静态区里");
  assert(hostSheetOut?.cellData?.["1"]?.["0"] === undefined, "PV2-5 保存：第 2 行空行");

  // 撤销数据区（表头不变——页字段选中项只动数据）→ area-mismatch 丢弃，输出不带部件
  const snapUndo = mkSnap((s: any) => {
    // 数据区一格改掉（过滤后的值被撤销成别的数）——表头区逐位不变
    s.sheets["sheet2"].cellData["5"]["1"] = { v: 999 };
  });
  const outUndo = await snapshotToXlsx(snapUndo);
  const info = consumePivotSaveOutput("wb-pv25");
  assert(!!info && (info.droppedDefs?.length ?? 0) === 1 && info.droppedDefs?.[0]?.reason === "area-mismatch",
    `PV2-5 保存：撤销数据区 → area-mismatch 丢弃（${JSON.stringify(info?.droppedDefs)}）`);
  const zipUndo = await JSZip.loadAsync(outUndo);
  assert(!zipUndo.file("xl/pivotTables/pivotTable1.xml"), "PV2-5 保存：丢弃后输出无 pivotTable 部件");
  resetPivotDefsForTests();
}


/* =====================================================================
 * PV2-6：值显示方式常用档（compute 后处理 / render 数字格式 / XML 写回 / 导入放宽）
 * ===================================================================== */

/** PV2-6 的两套小源网格（自造假数据，手算期望全靠它们） */
const SDA_GRID: PivotGrid = [
  ["区域", "季度", "销售额"],
  ["东区", "Q1", 100],
  ["东区", "Q2", 160],
  ["西区", "Q1", 220],
  ["西区", "Q2", 230],
];
// 二级行（区域×产品，rowSubtotals 开）：东区小计 310 / 西区小计 470 / 总计 780；
// 东区甲 150（Q1 100, Q2 50）、东区乙 160（Q1 空、Q2 160）、西区甲 240（Q1 240、Q2 空）、西区乙 230
const SDA_GRID2: PivotGrid = [
  ["区域", "产品", "季度", "销售额"],
  ["东区", "甲", "Q1", 100],
  ["东区", "乙", "Q2", 160],
  ["西区", "甲", "Q1", 220],
  ["西区", "乙", "Q2", 230],
  ["东区", "甲", "Q2", 50],
  ["西区", "甲", "Q1", 20],
];

function sdaSpec(overrides: Partial<PivotSpec> & { values?: PivotSpec["values"] }): PivotSpec {
  return {
    name: "T", source: { sheet: "S", ref: "A1:C5" }, host: { sheet: "H", cell: "A1" },
    filters: [], rows: ["区域"], cols: ["季度"],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
    layout: "compact", rowSubtotals: false, rowGrandTotals: true, colGrandTotals: true,
    ...overrides,
  } as PivotSpec;
}

async function testShowDataAsModes(): Promise<void> {
  console.log("== PV2-6: 值显示方式常用档 ==");
  const raw = computePivot(sdaSpec({}), SDA_GRID);
  assert(JSON.stringify(raw.rows.map((r) => r.values)) === JSON.stringify([[100, 160, 260], [220, 230, 450]]), "基线：聚合值矩阵（东区 100/160/260，西区 220/230/450）");
  assert(raw.grandTotal.values.every((v, i) => pivotValuesEqual(v, [320, 390, 710][i])), "基线：总计行 320/390/710");
  assert(raw.rows.every((r) => r.displayValues === undefined) && raw.grandTotal.displayValues === undefined, "基线：无档位不给 displayValues");

  // ---- percentOfTotal：分母=总计行的该格；总计行=1；聚合值保留 ----
  const pctTotal = computePivot(sdaSpec({ values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "percentOfTotal" }] }), SDA_GRID);
  const pctTotalWant = [[100 / 710, 160 / 710, 260 / 710], [220 / 710, 230 / 710, 450 / 710]];
  assert(pctTotal.rows.every((r, ri) => r.displayValues!.every((v, ci) => pivotValuesEqual(v, pctTotalWant[ri][ci]))), "总计百分比：每格 / 总计（手算 100/710 等）");
  assert(pctTotal.grandTotal.displayValues!.every((v, ci) => pivotValuesEqual(v, [320 / 710, 390 / 710, 1][ci])), "总计百分比：总计行 = 列值 / 总计（320/710…、总计×总计=1）");
  assert(pctTotal.rows[0].values[0] === 100, "总计百分比：聚合原始值保留在 values（100 不被改写）");

  // ---- percentOfRow：分母=本行行总计；总计行自身也是 100% ----
  const pctRow = computePivot(sdaSpec({ values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "percentOfRow" }] }), SDA_GRID);
  const pctRowWant = [[100 / 260, 160 / 260, 1], [220 / 450, 230 / 450, 1]];
  assert(pctRow.rows.every((r, ri) => r.displayValues!.every((v, ci) => pivotValuesEqual(v, pctRowWant[ri][ci]))), "行百分比：每格 / 行总计（260 / 450）");
  assert(pctRow.grandTotal.displayValues!.every((v, ci) => pivotValuesEqual(v, [320 / 710, 390 / 710, 1][ci])), "行百分比：总计行 = 列占比（320/710…）");

  // ---- percentOfCol：分母=总计行的该格（列总计）；总计列=100% ----
  const pctCol = computePivot(sdaSpec({ values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "percentOfCol" }] }), SDA_GRID);
  const pctColWant = [[100 / 320, 160 / 390, 260 / 710], [220 / 320, 230 / 390, 450 / 710]];
  assert(pctCol.rows.every((r, ri) => r.displayValues!.every((v, ci) => pivotValuesEqual(v, pctColWant[ri][ci]))), "列百分比：每格 / 列总计（320 / 390 / 710）");
  assert(pctCol.grandTotal.displayValues!.every((v) => pivotValuesEqual(v, 1)), "列百分比：总计行 100%");

  // ---- difference（行轴基准）：沿基准字段替换标签找基准格；总计行空白；基准行自身=0 ----
  const diffRow = computePivot(sdaSpec({ values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "区域", baseItem: "西区" }] }), SDA_GRID);
  const diffRowWant = [[-120, -70, -190], [0, 0, 0]];
  assert(diffRow.rows.every((r, ri) => r.displayValues!.every((v, ci) => pivotValuesEqual(v, diffRowWant[ri][ci]))), "差异（基准区域=西区）：东区行 100-220 等、西区行 0");
  assert(diffRow.grandTotal.displayValues!.every((v) => v === null), "差异：总计行空白（无路径可替换基准）");

  // ---- difference（列轴基准）：换基准列；总计行也按列差可算 ----
  const diffCol = computePivot(sdaSpec({ values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "季度", baseItem: "Q1" }] }), SDA_GRID);
  const diffColWant = [[0, 60, 160], [0, 10, 230]];
  assert(diffCol.rows.every((r, ri) => r.displayValues!.every((v, ci) => pivotValuesEqual(v, diffColWant[ri][ci]))), "差异（基准季度=Q1）：Q2-Q1、总计-Q1");

  // ---- 二级行 + 小计：小计行也按档算；差异档跨基准字段替换到兄弟子树 ----
  const spec2base = sdaSpec({
    source: { sheet: "S", ref: "A1:D7" },
    rows: ["区域", "产品"], cols: ["季度"],
    rowSubtotals: true,
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
  });
  const two2 = computePivot({ ...spec2base, values: [{ ...spec2base.values[0], showDataAs: "percentOfTotal" }] }, SDA_GRID2);
  assert(two2.dataRows === 6, "二级：网格 6 行数据");
  const subEast = two2.rows.find((r) => r.kind === "subtotal" && r.path[0] === "东区");
  const leafEastJia = two2.rows.find((r) => r.kind === "leaf" && r.path[1] === "甲" && r.path[0] === "东区");
  assert(!!subEast && subEast.displayValues!.every((v, ci) => pivotValuesEqual(v, [100 / 780, 210 / 780, 310 / 780][ci])), "二级总计百分比：东区小计行 100/210/310 ÷ 780");
  assert(!!leafEastJia && leafEastJia.values[1] === 50 && leafEastJia.displayValues![1] !== null && pivotValuesEqual(leafEastJia.displayValues![1], 50 / 780), "二级总计百分比：东区·甲叶行 Q2 50/780");
  const leafEastYi = two2.rows.find((r) => r.kind === "leaf" && r.path[1] === "乙" && r.path[0] === "东区");
  // 缺失组合的 sum 聚合按既有 compute 口径是 0（不是 null）→ 显示 0（0/780）
  assert(!!leafEastYi && leafEastYi.values[0] === 0 && leafEastYi.displayValues![0] === 0, "二级：缺失组合（东区乙 Q1）sum=0 → 显示值 0");
  // null 聚合值（avg 无数据）→ 显示值仍是 null（空白进空白）
  const two2avg = computePivot({ ...spec2base, values: [{ field: "销售额", agg: "avg", caption: "平均值项:销售额", showDataAs: "percentOfTotal" }] }, SDA_GRID2);
  const avgEastYi = two2avg.rows.find((r) => r.kind === "leaf" && r.path[1] === "乙" && r.path[0] === "东区");
  assert(!!avgEastYi && avgEastYi.values[0] === null && avgEastYi.displayValues![0] === null, "二级：avg 无数据的格（null）显示值仍空白");
  const two2diff = computePivot({ ...spec2base, values: [{ ...spec2base.values[0], showDataAs: "difference", baseField: "区域", baseItem: "西区" }] }, SDA_GRID2);
  const subEastDiff = two2diff.rows.find((r) => r.kind === "subtotal" && r.path[0] === "东区");
  const leafEastJiaDiff = two2diff.rows.find((r) => r.kind === "leaf" && r.path[1] === "甲" && r.path[0] === "东区");
  assert(!!subEastDiff && subEastDiff.displayValues!.every((v, ci) => pivotValuesEqual(v, [100 - 240, 210 - 230, 310 - 470][ci])), "二级差异：东区小计 − 西区小计（-140/-20/-160）");
  assert(!!leafEastJiaDiff && leafEastJiaDiff.displayValues![0] === 100 - 240 && leafEastJiaDiff.displayValues![1] === null, "二级差异：东区甲 Q1=100−240，Q2 基准（西区甲 Q2）空白 → 显示空白");

  // ---- 除零 / 空矩阵边界 ----
  const zeroGrid: PivotGrid = [["区域", "季度", "销售额"], ["东区", "Q1", 0], ["西区", "Q1", 0]];
  const zero = computePivot(sdaSpec({ source: { sheet: "S", ref: "A1:C3" }, cols: [], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "percentOfTotal" }] }), zeroGrid);
  assert(zero.rows.every((r) => r.displayValues!.every((v) => v === "#DIV/0!")), "除零：总计为 0 时显示 #DIV/0!（不静默算 0%）");
  const blankGrid: PivotGrid = [["区域", "季度", "销售额"], ["东区", "Q1", null], ["西区", "Q1", null]];
  const blank = computePivot(sdaSpec({ source: { sheet: "S", ref: "A1:C3" }, cols: [], values: [{ field: "销售额", agg: "count", caption: "计数项:销售额", showDataAs: "percentOfTotal" }] }), blankGrid);
  assert(blank.rows.every((r) => r.displayValues!.every((v) => v === "#DIV/0!")), "空矩阵：计数全 0（0/0）→ #DIV/0!");
  const noRows = computePivot(sdaSpec({ rows: [], cols: [], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "percentOfRow" }] }), SDA_GRID);
  assert(noRows.rows.length === 1 && pivotValuesEqual(noRows.rows[0].displayValues![0], 1), "无行字段：行百分比单行=100%");

  // ---- 多值字段：只对带档位条目做二次计算，无档位条目显示值=聚合值 ----
  const multi = computePivot(sdaSpec({
    values: [
      { field: "销售额", agg: "sum", caption: "求和项:销售额" },
      { field: "销售额", agg: "count", caption: "计数项:销售额", showDataAs: "percentOfTotal" },
    ],
  }), SDA_GRID);
  assert(multi.rows[0].values[0] === 100 && multi.rows[0].displayValues![0] === 100, "多值：无档位条目显示值=聚合值");
  assert(multi.rows.every((r, ri) => pivotValuesEqual(r.displayValues![1], [2 / 8, 2 / 8][ri])), "多值：计数条目按计数总计（8）算百分比");

  // ---- render：显示值进静态格 + 百分比档 numFmt=0.00%（差异/无档位不带） ----
  const { renderPivot } = await import("../src/pivot/render");
  const pctSpec = sdaSpec({ values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "percentOfTotal" }] });
  const pctComputed = computePivot(pctSpec, SDA_GRID);
  const pctRender = renderPivot(pctSpec, pctComputed);
  const pctCell = pctRender.cells.find((c) => c.r === 2 && c.c === 1);
  assert(!!pctCell && pivotValuesEqual(pctCell.v as number, 100 / 710) && pctCell.style?.numFmt === "0.00%", "render：百分比格=显示值 + numFmt 0.00%");
  const pctHeaderCell = pctRender.cells.find((c) => c.r === 0 && c.c === 1);
  assert(!!pctHeaderCell && pctHeaderCell.style?.numFmt === undefined, "render：表头不带 numFmt");
  const diffRenderSpec = sdaSpec({ values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "区域", baseItem: "西区" }] });
  const diffRender = renderPivot(diffRenderSpec, computePivot(diffRenderSpec, SDA_GRID));
  const diffCell = diffRender.cells.find((c) => c.r === 2 && c.c === 1);
  assert(!!diffCell && diffCell.style?.numFmt === undefined && diffCell.v === -120, "render：差异格不带 numFmt、值=−120");
  const plainRender = renderPivot(sdaSpec({}), raw);
  assert(plainRender.cells.every((c) => c.style?.numFmt === undefined), "render：无档位全部不带 numFmt");

  // ---- validate：差异档必须带行/列基准字段与基准项 ----
  let threw = false;
  try {
    validatePivotSpec(sdaSpec({ values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference" }] }), SDA_GRID);
  } catch {
    threw = true;
  }
  assert(threw, "validate：差异档缺基准字段被拦");
  threw = false;
  try {
    validatePivotSpec(sdaSpec({ values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "区域", baseItem: "" }] }), SDA_GRID);
  } catch {
    threw = true;
  }
  assert(threw, "validate：差异档缺基准项被拦");
  threw = false;
  try {
    validatePivotSpec(sdaSpec({ values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "percentOfGrandTotal" }] }), SDA_GRID);
  } catch {
    threw = true;
  }
  assert(threw, "validate：不在常用五档的档位被拦");

  // ---- XML 写回：showDataAs / numFmtId=10（百分比档）/ difference 的 baseField/baseItem 下标 ----
  const si = scanPivotSharedItems(sdaSpec({}), SDA_GRID);
  const dataFieldOf = (spec: PivotSpec): string =>
    (buildPivotTableDefinition(spec, scanPivotSharedItems(spec, SDA_GRID)).match(/<dataField [^>]*>/) ?? [""])[0];
  const pctDf = dataFieldOf(pctSpec);
  assert(pctDf.includes('showDataAs="percentOfTotal"') && pctDf.includes('numFmtId="10"') && pctDf.includes('baseField="0"') && pctDf.includes('baseItem="0"'), `XML：总计百分比 dataField（${pctDf}）`);
  const colSpec = sdaSpec({ values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "percentOfCol" }] });
  const colDf = dataFieldOf(colSpec);
  assert(colDf.includes('showDataAs="percentOfCol"') && colDf.includes('numFmtId="10"'), `XML：列百分比 token=percentOfCol + numFmtId（${colDf}）`);
  const rowColSpec = sdaSpec({ values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "percentOfRow" }] });
  assert(dataFieldOf(rowColSpec).includes('showDataAs="percentOfRow"'), "XML：行百分比 token=percentOfRow");
  const diffDf = dataFieldOf(diffRenderSpec);
  assert(diffDf.includes('showDataAs="difference"') && diffDf.includes('baseField="0"') && diffDf.includes('baseItem="1"') && !diffDf.includes("numFmtId"), `XML：差异档 baseField=0（区域）baseItem=1（西区，sharedItems 首现序）、无 numFmtId（${diffDf}）`);
  const plainDf = dataFieldOf(sdaSpec({}));
  assert(!plainDf.includes("showDataAs") && !plainDf.includes("numFmtId"), "XML：无档位不写 showDataAs/numFmtId（形状与既有一致）");
  // 同一源字段挂两个值字段（求和 + 占比）：numFmtId 各落各的 dataField（终审 R11 落点）
  const dualSpec = sdaSpec({
    values: [
      { field: "销售额", agg: "sum", caption: "求和项:销售额" },
      { field: "销售额", agg: "sum", caption: "占比", showDataAs: "percentOfTotal" },
    ],
  });
  const dualXml = buildPivotTableDefinition(dualSpec, scanPivotSharedItems(dualSpec, SDA_GRID));
  const dualDfs = dualXml.match(/<dataField [^>]*>/g) ?? [];
  assert(dualDfs.length === 2 && !dualDfs[0].includes("numFmtId") && dualDfs[1].includes('numFmtId="10"'), "XML：双值字段 numFmtId 只落占比那条 dataField");
  assert(si.findIndex((s) => s.field === "区域") === 0 && si[0].items.map((i) => i.value).join(",") === "东区,西区", "前置：sharedItems 首现序（东区=0，西区=1）");

  // ---- XML 往返：写出的部件经解析读回档位一致（showDataAs / baseField / baseItem 原值） ----
  const parts = buildPivotParts(diffRenderSpec, SDA_GRID);
  const rawLike = {
    parts: {
      "xl/pivotTables/pivotTable1.xml": Buffer.from(parts.pivotTableXml, "utf8").toString("base64"),
      "xl/pivotCache/pivotCacheDefinition1.xml": Buffer.from(parts.cacheDefinitionXml, "utf8").toString("base64"),
    },
  };
  const back = parsePivotsFromRaw(rawLike as never)[0];
  assert(back?.values[0]?.showDataAs === "difference" && back?.values[0]?.baseField === "0" && back?.values[0]?.baseItem === "1", "往返：写出→解析 showDataAs/baseField/baseItem 一致");
  const pctBack = parsePivotsFromRaw({
    parts: {
      "xl/pivotTables/pivotTable1.xml": Buffer.from(buildPivotParts(pctSpec, SDA_GRID).pivotTableXml, "utf8").toString("base64"),
      "xl/pivotCache/pivotCacheDefinition1.xml": Buffer.from(buildPivotParts(pctSpec, SDA_GRID).cacheDefinitionXml, "utf8").toString("base64"),
    },
  } as never)[0];
  assert(pctBack?.recalc.supported === true && pctBack?.values[0]?.showDataAs === "percentOfTotal", "往返：写出→解析 percentOfTotal 可刷新（刷新链路闭环）");

  // ---- 导入转换：difference 基准项下标 → 标签（sharedItems 解析）；特殊值/越界判只读 ----
  const diffCacheXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" saveData="0" refreshOnLoad="1"><cacheSource type="worksheet"><worksheetSource ref="A1:C4" sheet="明细"/></cacheSource><cacheFields count="2"><cacheField name="区域" numFmtId="0"><sharedItems count="2"><s v="东区"/><s v="西区"/></sharedItems></cacheField><cacheField name="金额" numFmtId="0"><sharedItems containsNumber="1" count="0"/></cacheField></cacheFields></pivotCacheDefinition>`;
  const diffTableXml = PARSE_TABLE_XML.replace(
    '<pivotField axis="axisRow" showAll="0"><items count="1"><item t="default"/></items></pivotField>',
    '<pivotField axis="axisRow" showAll="0"><items count="2"><item x="0"/><item x="1"/><item t="default"/></items></pivotField>',
  ).replace(
    '<dataField name="求和项:金额" fld="1" subtotal="sum"/>',
    '<dataField name="求和项:金额" fld="1" subtotal="sum" showDataAs="difference" baseField="0" baseItem="1"/>',
  );
  const diffParsed = parsePivotsFromRaw(makeMinimalPivotRaw({ cacheXml: diffCacheXml, tableXml: diffTableXml }))[0];
  assert(diffParsed?.recalc.supported === true, "导入：difference（基准可解）parse 判可刷新");
  const diffConv = convertImportedPivot(diffParsed!, {});
  assert(diffConv.ok && diffConv.spec.values[0]?.showDataAs === "difference" && diffConv.spec.values[0]?.baseField === "区域" && diffConv.spec.values[0]?.baseItem === "西区", "导入：difference baseField/baseItem 下标解析成字段名/项标签");
  const specialTableXml = diffTableXml.replace('baseItem="1"', 'baseItem="1048832"');
  const specialParsed = parsePivotsFromRaw(makeMinimalPivotRaw({ cacheXml: diffCacheXml, tableXml: specialTableXml }))[0];
  const specialConv = convertImportedPivot(specialParsed!, {});
  assert(!specialConv.ok && specialConv.issues.some((i) => i.rule === 1 && i.kind === "showDataAs"), "导入：previous 特殊值 baseItem=1048832 判只读（未对拍不写，终审 R11 ◐）");
  const pctOfTotalParsed = parsePivotsFromRaw(makeMinimalPivotRaw({ tableXml: PARSE_TABLE_XML.replace('subtotal="sum"', 'subtotal="sum" showDataAs="percentOfTotal"') }))[0];
  const pctConv = convertImportedPivot(pctOfTotalParsed, {});
  assert(pctConv.ok && pctConv.spec.values[0]?.showDataAs === "percentOfTotal" && pctConv.spec.values[0]?.baseField === undefined && pctConv.spec.values[0]?.baseItem === undefined, "导入：percentOfTotal 带档位、不带基准键");

  // ---- 保存链路（attachPivotPackage 接进 exceljs 工作簿 → 整包自检 → 部件属性在位） ----
  const wb = new ExcelJS.Workbook();
  const dataWs = wb.addWorksheet("明细");
  SDA_GRID.forEach((row, r) => row.forEach((v, c) => (dataWs.getCell(r + 1, c + 1).value = v as ExcelJS.CellValue)));
  wb.addWorksheet("透视");
  const buf = await wb.xlsx.writeBuffer();
  const zip = await JSZip.loadAsync(buf as ArrayBuffer);
  const attachSpec = { ...pctSpec, source: { sheet: "明细", ref: "A1:C5" }, host: { sheet: "透视", cell: "A3" } };
  await attachPivotPackage(zip, attachSpec, SDA_GRID);
  const pkgErrors = await checkPivotPackage(zip);
  assert(pkgErrors.length === 0, `保存链路：整包自检过（${pkgErrors.join(";")}）`);
  const ptOut = (await readPart(zip, "xl/pivotTables/pivotTable1.xml")) ?? "";
  const outDf = (ptOut.match(/<dataField [^>]*>/) ?? [""])[0];
  assert(outDf.includes('showDataAs="percentOfTotal"') && outDf.includes('numFmtId="10"'), `保存链路：输出部件 dataField 带档位与数字格式（${outDf}）`);
}


/* =====================================================================
 * PV2-7：计算字段受限求值器（蓝本 §7.7 / §12-R12）
 * ===================================================================== */

/** 求值辅助：公式 + 简单字段表 → 数值或错误码字符串（单测直接断结果） */
function evalFormula(formula: string, cols: Record<string, unknown> = {}): number | string {
  const fieldIndex = new Map<string, number>(Object.keys(cols).map((n, i) => [n, i] as const));
  const row = Object.keys(cols).map((n) => cols[n] as any);
  const out = evaluateCalcColumns([{ name: "结果", formula }], fieldIndex, [row], "zh-CN");
  const v = out[0][0];
  if (typeof v === "number") return v;
  return (v as any)?.error ?? "null";
}

function testCalcFieldEvaluator(): void {
  console.log("== PV2-7: 受限求值器（四则 / 括号 / 优先级 / 除零 / 白名单函数） ==");
  const eq = (a: unknown, b: unknown, msg: string): void => assert(String(a) === String(b), `${msg}（实际 ${String(a)}，期望 ${String(b)}）`);

  // 四则与优先级
  eq(evalFormula("2+3*4"), 14, "求值：优先级 2+3*4=14");
  eq(evalFormula("(2+3)*4"), 20, "求值：括号 (2+3)*4=20");
  eq(evalFormula("10/4"), 2.5, "求值：除法 10/4=2.5");
  eq(evalFormula("10-2-3"), 5, "求值：左结合 10-2-3=5");
  eq(evalFormula("-5+3"), -2, "求值：一元负号 -5+3=-2");
  eq(evalFormula("2*-3"), -6, "求值：一元负号参与乘法 2*-3=-6");
  eq(evalFormula("1.5e2+.5"), 150.5, "求值：数值字面量 1.5e2 与 .5");
  eq(evalFormula(" 2 * ( 3 + 1 ) "), 8, "求值：空白容忍");
  // Excel 除零语义
  eq(evalFormula("10/0"), "#DIV/0!", "求值：除零 → #DIV/0!（Excel 语义）");
  eq(evalFormula("0/0"), "#DIV/0!", "求值：0/0 → #DIV/0!");
  eq(evalFormula("1/(1/0)"), "#DIV/0!", "求值：错误传播 1/(1/0)");
  // 白名单函数
  eq(evalFormula("ABS(-5)"), 5, "求值：ABS(-5)=5");
  eq(evalFormula("abs(3-10)"), 7, "求值：函数名大小写不敏感 abs");
  eq(evalFormula("ROUND(2.675, 2)"), 2.68, "求值：ROUND(2.675,2)=2.68（Excel 远离零 + 浮点缓冲）");
  eq(evalFormula("ROUND(-2.5, 0)"), -3, "求值：ROUND(-2.5,0)=-3（远离零）");
  eq(evalFormula("ROUND(1234.5678, -2)"), 1200, "求值：ROUND 负位数 1234.5678→1200");
  eq(evalFormula("IF(1>2, 10, 20)"), 20, "求值：IF 条件假取第二分支");
  eq(evalFormula("IF(2>=2, 10, 20)"), 10, "求值：IF 条件真取第一分支");
  eq(evalFormula("IF(销售额>100, 销售额, 0)", { 销售额: 200 }), 200, "求值：中文字段引用 + IF");
  eq(evalFormula("IF(销售额>100, 销售额, 0)", { 销售额: 80 }), 0, "求值：中文引用条件假");
  eq(evalFormula("IF(1, 5)", { }), 5, "求值：IF 两参形式（省略 else 按 0）");
  eq(evalFormula("IF(0, 5)"), 0, "求值：IF 两参条件假 → 0");
  eq(evalFormula("IF(1=1, ABS(-2), ROUND(9.99,0))"), 2, "求值：IF 嵌套函数");
  eq(evalFormula("1<>2"), 1, "求值：<> 结果为 TRUE(1)");
  eq(evalFormula("IF(3<=3, 1, 0)"), 1, "求值：<= 比较");
  // Excel 计算字段对源数据的口径
  eq(evalFormula("销售额*2", { 销售额: null }), 0, "求值：空白按 0（Excel 计算字段口径）");
  eq(evalFormula("销售额*2", { 销售额: "文本" }), 0, "求值：文本按 0（Excel 计算字段口径）");
  eq(evalFormula("销售额+1", { 销售额: true }), 2, "求值：布尔 TRUE 按 1");
  eq(evalFormula("销售额*2", { 销售额: { error: "#REF!" } }), "#REF!", "求值：源格错误值原样传递");
  eq(evalFormula("IF(销售额>0, 销售额, 1/0)", { 销售额: 5 }), 5, "求值：IF 只求值被选分支（未选分支除零不影响）");
  eq(evalFormula("9E300*9E300"), "#NUM!", "求值：溢出 → #NUM!");

  // 拒绝矩阵（超出白名单即拒并给原因）
  assertThrows(() => parseCalcFormula("", "zh-CN"), /公式不能为空/, "拒绝：空公式");
  assertThrows(() => parseCalcFormula("   ", "zh-CN"), /公式不能为空/, "拒绝：全空白公式");
  assertThrows(() => parseCalcFormula("2+", "zh-CN"), /公式不完整|语法有误/, "拒绝：悬空运算符 2+");
  assertThrows(() => parseCalcFormula("(2+3", "zh-CN"), /公式不完整/, "拒绝：缺右括号");
  assertThrows(() => parseCalcFormula("2 3", "zh-CN"), /末尾有多余内容/, "拒绝：缺运算符 2 3");
  assertThrows(() => parseCalcFormula("SUM(销售额)", "zh-CN"), /SUM 不在支持范围.*聚合/, "拒绝：聚合函数明示不支持");
  assertThrows(() => parseCalcFormula("COUNTIF(A:A, 1)", "zh-CN"), /语法有误|不在支持范围/, "拒绝：带条件的聚合函数（冒号是非法记号）");
  assertThrows(() => parseCalcFormula("LEFT(销售额,2)", "zh-CN"), /LEFT 不在支持范围/, "拒绝：文本函数明示不支持");
  assertThrows(() => parseCalcFormula("销售额!A1", "zh-CN"), /语法有误|多余内容/, "拒绝：跨表引用 !");
  assertThrows(() => parseCalcFormula("2^3", "zh-CN"), /语法有误/, "拒绝：幂运算 ^");
  assertThrows(() => parseCalcFormula("50%", "zh-CN"), /语法有误/, "拒绝：百分号字面量");
  assertThrows(() => parseCalcFormula("IF(1,2,3,4)", "zh-CN"), /IF 需要 3 个参数/, "拒绝：IF 参数个数");
  assertThrows(() => parseCalcFormula("ROUND(1)", "zh-CN"), /ROUND 需要 2 个参数/, "拒绝：ROUND 参数个数");
  assertThrows(() => parseCalcFormula("ABS()", "zh-CN"), /ABS 需要 1 个参数/, "拒绝：ABS 参数个数");
  assertThrows(() => parseCalcFormula("\"销售额\"*2", "zh-CN"), /语法有误/, "拒绝：带引号的引用");
  assert(isCalcFormulaSupported("=销售额*0.1"), "接受：前导 =（Excel UI 风格）剥掉后可解析");

  // fuzz：任意字符串不产生非 Error 异常（蓝本 §7.7「fuzz 一轮非法输入」）
  const chars = "0123456789.+*/()<>[], \t销售额中文SUMIFABROUNDifsalesamount-=%!&|:;?\"'{}[]#eE";
  let seed = 20261217;
  const rnd = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  let fuzzOk = 0;
  let fuzzNonError: string | null = null;
  for (let i = 0; i < 500; i++) {
    const len = 1 + Math.floor(rnd() * 14);
    let s = "";
    for (let j = 0; j < len; j++) s += chars[Math.floor(rnd() * chars.length)];
    try {
      parseCalcFormula(s);
      evaluateCalcColumns([{ name: "X", formula: s }], new Map([["销售额", 0]]), [["销售额", 1]], "zh-CN");
      fuzzOk++;
    } catch (e: unknown) {
      if (!(e instanceof Error)) {
        fuzzNonError = `input=${JSON.stringify(s)} got=${String(e)}`;
        break;
      }
    }
  }
  assert(fuzzNonError === null, `fuzz 500 条非法/合法输入只抛 Error 不崩（正常解析 ${fuzzOk} 条）`);

  // 定义校验：checkCalcFields（validatePivotSpec 与面板即时校验同一份）
  const srcFields = ["区域", "销售额", "数量"];
  assert(checkCalcFields([{ name: "提成", formula: "销售额*0.1" }], srcFields, "zh-CN") === null, "校验：合法计算字段通过");
  assert(/名称不能为空/.test(checkCalcFields([{ name: "", formula: "1" }], srcFields, "zh-CN") ?? ""), "校验：空名称拒绝");
  assert(/与现有字段重复/.test(checkCalcFields([{ name: "销售额", formula: "1" }], srcFields, "zh-CN") ?? ""), "校验：与源字段重名拒绝");
  assert(/与现有字段重复/.test(checkCalcFields([
    { name: "A", formula: "1" }, { name: "A", formula: "2" },
  ], srcFields, "zh-CN") ?? ""), "校验：计算字段彼此重名拒绝");
  assert(/不存在的字段/.test(checkCalcFields([{ name: "提成", formula: "成本*2" }], srcFields, "zh-CN") ?? ""), "校验：引用不可解拒绝并带字段名");
  assert(/循环引用/.test(checkCalcFields([
    { name: "A", formula: "B+1" }, { name: "B", formula: "A+1" },
  ], srcFields, "zh-CN") ?? ""), "校验：循环引用拒绝");
  assert(/循环引用/.test(checkCalcFields([{ name: "自指", formula: "自指+1" }], srcFields, "zh-CN") ?? ""), "校验：自引用拒绝");
  assert(checkCalcFields([
    { name: "利润", formula: "销售额-数量" },
    { name: "提成", formula: "利润*0.1" },
    { name: "回提成", formula: "提成+利润*0" },
  ], srcFields, "zh-CN") === null, "校验：链式引用（前向引用也允许）通过");
  const cycle = findCalcRefCycle([
    { name: "A", formula: "B" }, { name: "B", formula: "C" }, { name: "C", formula: "A" },
  ]);
  assert(!!cycle && cycle.join("→") === "A→B→C→A", `findCalcRefCycle：环名按环序（${(cycle ?? []).join("→")}）`);
  assert(findCalcRefCycle([{ name: "A", formula: "销售额" }]) === null, "findCalcRefCycle：无环返回 null");
}

function testCalcFieldValidateAndCompute(): void {
  console.log("== PV2-7: spec 校验 + compute 虚拟列进聚合 ==");
  const grid: PivotGrid = [
    ["区域", "季度", "销售额", "数量"],
    ["东区", "Q1", 100, 10],
    ["东区", "Q2", 200, 0],
    ["西区", "Q1", 50, 5],
    ["西区", "Q2", null, null],
  ];
  const base = {
    name: "PivotTableC", source: { sheet: "订单明细", ref: "A1:D5" }, host: { sheet: "数据透视表", cell: "A3" },
    filters: [] as string[], rows: ["区域"], cols: [], layout: "compact" as const,
    rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
  };

  // validatePivotSpec：计算字段只能放值区
  assertThrows(
    () => validatePivotSpec({ ...base, rows: ["提成"], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }], calcFields: [{ name: "提成", formula: "销售额*0.1" }] } as PivotSpec, grid),
    /计算字段「提成」只能放在值区/,
    "validatePivotSpec：计算字段进行区拒绝",
  );
  assertThrows(
    () => validatePivotSpec({ ...base, rows: ["区域"], values: [{ field: "销售额", agg: "sum", caption: "x" }], calcFields: [{ name: "销售额", formula: "1" }] } as PivotSpec, grid),
    /与现有字段重复/,
    "validatePivotSpec：计算字段与源字段重名拒绝",
  );
  assertThrows(
    () => validatePivotSpec({ ...base, rows: ["区域"], values: [{ field: "销售额", agg: "sum", caption: "x" }], calcFields: [{ name: "A", formula: "SUM(销售额)" }] } as PivotSpec, grid),
    /SUM 不在支持范围/,
    "validatePivotSpec：白名单外公式拒绝",
  );
  assertThrows(
    () => validatePivotSpec({ ...base, rows: ["区域"], values: [{ field: "提成", agg: "sum", caption: "x" }] } as PivotSpec, grid),
    /值字段引用了不存在的字段/,
    "validatePivotSpec：值字段引用未定义的计算字段拒绝",
  );
  const okSpec: PivotSpec = {
    ...base,
    values: [{ field: "提成", agg: "sum", caption: "求和项:提成" }],
    calcFields: [{ name: "提成", formula: "销售额*0.1" }],
  } as PivotSpec;
  validatePivotSpec(okSpec, grid); // 不抛
  assert(true, "validatePivotSpec：值字段引用计算字段通过（网格列数不变量不受影响——R12）");

  // compute：线性公式逐行求值再聚合（与 Excel 语义一致）
  const sum = computePivot(okSpec, grid, zhOpts);
  const bySum = (label: string) => sum.rows.find((r) => r.label === label);
  assert(pivotValuesEqual(bySum("东区")?.values[0] as any, 30), "compute：提成（sum）东区 = (100+200)*0.1 = 30");
  assert(pivotValuesEqual(bySum("西区")?.values[0] as any, 5), "compute：提成（sum）西区 = (50+空白0)*0.1 = 5");
  assert(pivotValuesEqual(sum.grandTotal.values[0] as any, 35), "compute：总计行也按虚拟列聚合 = 35");
  assert(pivotValuesEqual(sum.grandTotal.rowTotals[0] as any, 35), "compute：rowTotals 同口径");
  const avgC = computePivot({ ...okSpec, values: [{ field: "提成", agg: "avg", caption: "平均项:提成" }] } as PivotSpec, grid, zhOpts);
  assert(pivotValuesEqual(avgC.rows.find((r) => r.label === "东区")?.values[0] as any, 15), "compute：avg 按虚拟列 = (10+20)/2 = 15");
  const cntC = computePivot({ ...okSpec, values: [{ field: "提成", agg: "count", caption: "计数项:提成" }] } as PivotSpec, grid, zhOpts);
  assert(cntC.rows.find((r) => r.label === "西区")?.values[0] === 2, "compute：count 按虚拟列非空格计（空白→0 也算一格）");

  // compute：除零错误按 Excel 语义传进聚合（sum → #DIV/0!，count 照常计数）
  const divGrid: PivotGrid = [
    ["区域", "季度", "销售额", "数量"],
    ["东区", "Q1", 100, 10],
    ["东区", "Q2", 200, 0],
    ["西区", "Q1", 50, 5],
    ["西区", "Q2", 40, 4],
  ];
  const divSpec: PivotSpec = {
    ...base,
    values: [{ field: "单价", agg: "sum", caption: "求和项:单价" }],
    calcFields: [{ name: "单价", formula: "销售额/数量" }],
  } as PivotSpec;
  const div = computePivot(divSpec, divGrid, zhOpts);
  assert(div.rows.find((r) => r.label === "东区")?.values[0] === "#DIV/0!", "compute：200/0 的行错误传给 sum（东区 → #DIV/0!）");
  assert(pivotValuesEqual(div.rows.find((r) => r.label === "西区")?.values[0] as any, 10 + 10), "compute：西区 50/5+40/4=20（无错误行正常累加）");
  assert(div.grandTotal.values[0] === "#DIV/0!", "compute：总计行含错误 → #DIV/0!");
  assert(div.rows.find((r) => r.label === "东区")?.rowTotals[0] === "#DIV/0!", "compute：rowTotals 同样传错误");
  const divCount = computePivot({ ...divSpec, values: [{ field: "单价", agg: "count", caption: "计数项:单价" }] } as PivotSpec, divGrid, zhOpts);
  assert(divCount.grandTotal.values[0] === 4, "compute：count 对错误值格照常计数（4 行全非空）");

  // compute：非线性公式逐行求值 ≠ 对聚合值求值（蓝本「逐行求值再聚合」的关键证据）
  const ratioGrid: PivotGrid = [
    ["区域", "销售额", "数量"],
    ["东区", 100, 10],
    ["东区", 300, 10],
  ];
  const ratioSpec: PivotSpec = {
    ...base, source: { sheet: "订单明细", ref: "A1:C3" }, rows: ["区域"],
    values: [{ field: "单价", agg: "sum", caption: "求和项:单价" }],
    calcFields: [{ name: "单价", formula: "销售额/数量" }],
  } as PivotSpec;
  const ratio = computePivot(ratioSpec, ratioGrid, zhOpts);
  assert(pivotValuesEqual(ratio.rows.find((r) => r.label === "东区")?.values[0] as any, 10 + 30), "compute：逐行求值 100/10+300/10=40（不是 400/20=20）");

  // compute：能力校验感知计算字段（虚拟列含数值 → 全聚合可用）
  const caps = pivotValueFieldCapabilities(okSpec, grid, zhOpts);
  assert(caps.length === 1 && caps[0].allowed && caps[0].allowedAggs.length === 5, `caps：计算字段全聚合可用（${caps[0]?.allowedAggs}）`);
  const badFormulaSpec: PivotSpec = { ...okSpec, calcFields: [{ name: "提成", formula: "MIN(销售额)" }] } as PivotSpec;
  assertThrows(() => pivotValueFieldCapabilities(badFormulaSpec, grid, zhOpts), /MIN 不在支持范围/, "caps：白名单外公式在能力校验前被 validate 拦");

  // compute：多计算字段链式引用（拓扑序）+ 列字段组合 + 多值字段混合源字段
  const chainGrid: PivotGrid = [
    ["区域", "季度", "销售额"],
    ["东区", "Q1", 100],
    ["东区", "Q2", 260],
    ["西区", "Q1", 60],
    ["西区", "Q2", 40],
  ];
  const chainSpec: PivotSpec = {
    ...base, source: { sheet: "订单明细", ref: "A1:C5" }, cols: ["季度"],
    values: [
      { field: "销售额", agg: "sum", caption: "求和项:销售额" },
      { field: "提成取整", agg: "sum", caption: "求和项:提成取整" },
    ],
    calcFields: [
      { name: "提成", formula: "销售额*0.1" },
      { name: "提成取整", formula: "ROUND(提成, 0)" },
    ],
  } as PivotSpec;
  const chain = computePivot(chainSpec, chainGrid, zhOpts);
  const q1提成 = chain.rows.find((r) => r.label === "东区")?.values.find((_, i) => chain.columns[i]?.value.field === "提成取整" && chain.columns[i]?.colLabels[0] === "Q1");
  assert(pivotValuesEqual(q1提成 as any, Math.round(100 * 0.1)), "compute：链式计算字段（提成→提成取整）按拓扑序求值 + 列组合");
  const grand提成 = chain.grandTotal.values.find((_, i) => chain.columns[i]?.value.field === "提成取整" && chain.columns[i]?.isTotal);
  assert(pivotValuesEqual(grand提成 as any, Math.round(460 * 0.1)), "compute：链式计算字段的总计 = ROUND(460*0.1) = 46");
}

async function testCalcFieldXmlWriteBack(): Promise<void> {
  console.log("== PV2-7: XML 写回（cacheField@formula + dataField 引用 + 整包自检 + 往返） ==");
  const toAb = (buf: any): ArrayBuffer => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const grid: PivotGrid = [
    ["区域", "季度", "销售额"],
    ["东区", "Q1", 100],
    ["东区", "Q2", 200],
    ["西区", "Q1", 50],
    ["西区", "Q2", 110],
  ];
  const spec: PivotSpec = {
    name: "PivotTableCalc", source: { sheet: "订单明细", ref: "A1:C5" }, host: { sheet: "数据透视表", cell: "A3" },
    filters: [], rows: ["区域"], cols: ["季度"],
    values: [{ field: "提成", agg: "sum", caption: "求和项:提成" }],
    calcFields: [{ name: "提成", formula: "IF(销售额>100, 销售额, 销售额*0.1)" }],
    layout: "compact", rowSubtotals: true, rowGrandTotals: true, colGrandTotals: true,
  } as PivotSpec;

  // 纯函数三部件
  const parts = buildPivotParts(spec, grid);
  assert(
    parts.cacheDefinitionXml.includes(`<cacheField name="提成" numFmtId="0" formula="IF(销售额&gt;100, 销售额, 销售额*0.1)" databaseField="0"/>`),
    `写回：cacheField 带 formula + databaseField="0"（XML 转义比较符）`,
  );
  assert(parts.cacheDefinitionXml.includes('<cacheFields count="4">'), "写回：cacheFields count = 源字段 3 + 计算字段 1");
  assert(!/formula="[^"]*"/.test(parts.cacheRecordsXml ?? "") && (parts.cacheRecordsXml === undefined || !parts.cacheRecordsXml.includes("提成")),
    "写回：saveData=0 不写 records；计算字段不进 records");
  const ptXml = parts.pivotTableXml;
  assert(ptXml.includes('<pivotFields count="4">'), "写回：pivotFields count 与 cacheFields 对齐（4）");
  assert(/<pivotField dataField="1" showAll="0"\/>/.test(ptXml), "写回：计算字段的 pivotField 是 dataField 形状");
  assert(ptXml.includes('<dataField name="求和项:提成" fld="3" subtotal="sum" baseField="0" baseItem="0"/>'),
    "写回：dataField@fld 指向计算字段的下标（源字段数 3 → fld=3）");
  assert(!ptXml.includes('axis="axisRow" showAll="0" dataField="1"') || !ptXml.includes('axis="axisRow" dataField="1"'), "写回：计算字段不占行轴");

  // saveData=1：records 只含源字段
  const partsSaved = buildPivotParts(spec, grid, { saveData: true });
  const recXml = partsSaved.cacheRecordsXml ?? "";
  assert(recXml.includes("<r>") && !recXml.includes("提成") && recXml.includes("<n v="), "写回：saveData=1 的 records 每行只含源字段格");
  assert(recXml.match(/<r>/g)?.length === 4, "写回：records 行数 = 源数据行数（4）");

  // 整包接线 + 自检
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("订单明细");
  ws.addRow(grid[0]);
  for (let r = 1; r < grid.length; r++) ws.addRow(grid[r] as any);
  wb.addWorksheet("数据透视表");
  const zip = await JSZip.loadAsync(toAb(await wb.xlsx.writeBuffer()));
  await attachPivotPackage(zip, spec, grid);
  const checkErrors = await checkPivotPackage(zip);
  assert(checkErrors.length === 0, `写回：整包自检过（${checkErrors.join("; ")}）`);
  const cdOut = (await zip.file("xl/pivotCache/pivotCacheDefinition1.xml")?.async("string")) ?? "";
  assert(cdOut.includes('formula="IF(销售额&gt;100, 销售额, 销售额*0.1)"') && cdOut.includes('databaseField="0"'), "写回：接进工作簿的缓存部件含公式（转义在位）");

  // openpyxl 之外的 schema 侧证：字段名指纹不含计算字段（parseCacheDefinition）
  const baseMeta = parseCacheDefinition(cdOut);
  assert(baseMeta.fieldNames.join("|") === "区域|季度|销售额", `写回：A 轻量解析的字段名指纹不含计算字段（${baseMeta.fieldNames}）`);
  const det = parseCacheDefinitionDetail(cdOut);
  assert(det.fieldNames.length === 4 && det.fields[3]?.formula === "IF(销售额>100, 销售额, 销售额*0.1)", "写回：详细解析读回 formula（XML 转义还原）");

  // 往返：zip → 快照 → 解析 → 转换 → spec.calcFields / 值引用 → 重算一致
  const outBuf = (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
  const snap: any = await xlsxToSnapshot(outBuf);
  const raw = snap.__pivotRaw;
  const parsed = parsePivotsFromRaw(raw).find((p) => p.name === "PivotTableCalc");
  assert(!!parsed, "往返：解析出计算字段表");
  assert((parsed?.calcFields ?? []).length === 1 && parsed?.calcFields?.[0]?.name === "提成" && parsed?.calcFields?.[0]?.index === 3,
    "往返：ParsedPivot.calcFields 带下标与公式");
  assert(parsed?.recalc.supported === true, "往返：白名单内公式不再判只读（判定第 1 条放宽）");
  const converted = convertImportedPivot(parsed!, { sheetNames: snap.sheets.map((s: any) => String(s.name)) });
  assert(converted.ok && (converted.spec.calcFields ?? []).length === 1 && converted.spec.values[0]?.field === "提成",
    "往返：转换器带进 spec.calcFields 且值字段引用计算字段");
  const headRow = ["区域", "季度", "销售额"];
  const converted2 = convertImportedPivot(parsed!, { sourceHeader: headRow });
  assert(converted2.ok, "往返：源表头对账只对源字段（计算字段排除在第 12 条外）");
  if (converted.ok) {
    const g2 = pivotGridFromSnapshot(snap, converted.spec.source);
    assert(!!g2, "往返：源网格可抽取");
    if (g2) {
      const { render } = renderPivotFromGrid(converted.spec, g2, { lang: "zh-CN" });
      // 行序：东区 < 西区；列序：Q1 < Q2；数据格 (headerRows, 2) = 东区 Q2 = IF(200>100, 200, 20) = 200
      const val = render.cells.find((c) => c.r === render.headerRows && c.c === 2)?.v;
      assert(pivotValuesEqual(val as any, 200), "往返：重算静态区 = IF(销售额>100, 销售额, …) = 200（东区 Q2）");
    }
  }

  // 白名单外公式的表：parse 判只读 + 原因（写出器本身按 validate 拒绝白名单外公式——
  // 所以这里直接把合法产物的缓存部件补丁成 SUM 公式，等价 Excel 写出的文件形态）
  assert(!isCalcFormulaSupported("SUM(销售额)/2"), "白名单外：SUM 公式判不支持");
  assertThrows(
    () => validatePivotSpec({ ...spec, calcFields: [{ name: "提成", formula: "SUM(销售额)/2" }] } as PivotSpec, grid),
    /SUM 不在支持范围/,
    "白名单外：写出前 validatePivotSpec 拒绝（attach 不会把非法公式写进文件）",
  );
  const cdPatched = cdOut.replace('formula="IF(销售额&gt;100, 销售额, 销售额*0.1)"', 'formula="SUM(销售额)/2"');
  assert(cdPatched !== cdOut, "白名单外：缓存部件补丁生效");
  const zip2 = await JSZip.loadAsync(toAb(await wb.xlsx.writeBuffer()));
  await attachPivotPackage(zip2, spec, grid);
  zip2.file("xl/pivotCache/pivotCacheDefinition1.xml", cdPatched);
  const out2 = (await zip2.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
  const snap2: any = await xlsxToSnapshot(out2);
  const parsed2 = parsePivotsFromRaw(snap2.__pivotRaw).find((p) => p.name === "PivotTableCalc");
  assert(parsed2?.recalc.supported === false && parsed2?.recalc.reasons.some((r) => r.kind === "calculatedField"),
    "白名单外：recalc 判只读且带 calculatedField 原因");
  const converted3 = convertImportedPivot(parsed2!, {});
  assert(!converted3.ok && converted3.issues.some((i) => i.rule === 1 && i.kind === "calculatedField"),
    "白名单外：转换判定只读（rule 1）");
}

function testCalcFieldImportedSpec(): void {
  console.log("== PV2-7: 导入表判定放宽（轴上计算字段 / 白名单内进 spec） ==");
  // 结构性拒绝 ①：计算字段放在行轴上（只能做值字段）
  const mkParsed = (overrides: Partial<ParsedPivot>): ParsedPivot => ({
    name: "PivotTable1",
    hostSheet: "透视表",
    host: { sheet: "透视表", cell: "A3" },
    source: { sheet: "订单明细", ref: "A1:C120" },
    hasWorksheetSource: true,
    sourceFields: ["区域", "季度", "销售额"],
    filters: [], cols: [], rows: [],
    values: [],
    filterFields: [], colFields: [], rowFields: [],
    rowAxisIndexes: [], colAxisIndexes: [],
    pageFieldItems: [],
    layoutFlags: { compact: true, compactData: true, outline: false, outlineData: false, indent: 0 },
    rowGrandTotals: true, colGrandTotals: true,
    rowSubtotals: false, colSubtotals: false,
    rowSubtotalTop: true, colSubtotalTop: true,
    recalc: { supported: true, reasons: [] },
    ...overrides,
  } as ParsedPivot);

  const axisParsed = mkParsed({
    rows: ["提成"],
    rowFields: [{ index: 3, name: "提成", compact: true, outline: true, subtotals: true, subtotalTop: true, calculated: true, formula: "销售额*0.1" }],
    rowAxisIndexes: [3],
    values: [{ field: "销售额", agg: "sum", rawSubtotal: "sum", caption: "求和项:销售额", showDataAs: "normal" }],
    calcFields: [{ index: 3, name: "提成", formula: "销售额*0.1" }],
  });
  const axisRes = convertImportedPivot(axisParsed, {});
  assert(!axisRes.ok && axisRes.issues.some((i) => i.rule === 1 && i.kind === "calculatedField"),
    "导入判定：轴上的计算字段只读（rule 1 + 只能作为值字段）");

  // 白名单内：转换带 spec.calcFields；表头对账排除计算字段
  const calcParsed = mkParsed({
    rows: ["区域"],
    rowFields: [{ index: 0, name: "区域", compact: true, outline: true, subtotals: false, subtotalTop: true }],
    values: [{ field: "提成", agg: "sum", rawSubtotal: "sum", caption: "求和项:提成", showDataAs: "normal" }],
    sourceFields: ["区域", "季度", "销售额", "提成"],
    calcFields: [{ index: 3, name: "提成", formula: "销售额*0.1" }],
  });
  const calcRes = convertImportedPivot(calcParsed, { sourceHeader: ["区域", "季度", "销售额"] });
  assert(calcRes.ok, `导入判定：白名单内计算字段可转换（${calcRes.ok ? "" : calcRes.issues.map((i) => `${i.rule}:${i.kind}`).join(",")}）`);
  assert(calcRes.ok && (calcRes.spec.calcFields ?? []).length === 1 && calcRes.spec.values[0]?.field === "提成",
    "导入判定：spec.calcFields 与值引用都在");
  const judged = judgeImportedRefreshable(calcParsed);
  assert(judged.refreshable, "导入判定：pivot-list 口径（judgeImportedRefreshable）一致为可刷新");

  // 引用不可解的计算字段：rule 1 原因（parse 收窄后由转换器补查兜底）
  const badRefParsed = mkParsed({
    values: [{ field: "提成", agg: "sum", rawSubtotal: "sum", caption: "求和项:提成", showDataAs: "normal" }],
    sourceFields: ["区域", "季度", "销售额", "提成"],
    calcFields: [{ index: 3, name: "提成", formula: "成本*2" }],
  });
  const badRefRes = convertImportedPivot(badRefParsed, {});
  assert(!badRefRes.ok && badRefRes.issues.some((i) => i.rule === 1 && i.kind === "calculatedField"),
    "导入判定：公式引用不可解的计算字段只读");
}


// ---------- PV2-8：数值 / 日期分组（compute 分桶 + 写回 fieldGroup/groupItems + 判定表联动） ----------

async function testPivotGrouping(): Promise<void> {
  console.log("== PV2-8: 分组（grouping 纯函数 / compute 分桶 / XML 写回） ==");
  const groupSpec = (overrides: Partial<PivotSpec> = {}): PivotSpec =>
    baseSpec({
      source: { sheet: "明细", ref: "A1:C11" },
      rows: ["销售额"],
      cols: [],
      filters: [],
      values: [{ field: "销售额", agg: "count", caption: "计数项:销售额" }],
      ...overrides,
    });
  const numGrid: PivotGrid = [
    ["区域", "销售额", "数量"],
    ["东区", 250, 10], ["西区", 1300, 20], ["东区", 2700, 30], ["西区", 4100, 40],
    ["东区", 5600, 50], ["西区", 7000, 60], ["东区", 8500, 70], ["西区", 9900, 80],
    ["东区", -150, 90], ["西区", 10500, 100],
  ];

  // 8b-1 数值分桶边界：首项（=start）进首桶、尾项（=end）进末桶、越界进边界桶
  const params = { start: 0, end: 10000, interval: 1000 };
  assert(numericBinIndexOf(0, params) === 0, "数值分桶：起点进第 0 桶");
  assert(numericBinIndexOf(10000, params) === 9, "数值分桶：上限进末桶（闭区间）");
  assert(numericBinIndexOf(9999.5, params) === 9, "数值分桶：末桶上沿以内仍末桶");
  assert(numericBinIndexOf(5000, params) === 5, "数值分桶：中值落对桶");
  assert(numericBinIndexOf(-0.1, params) === -1, "数值分桶：<start 判下越界");
  assert(numericBinIndexOf(10000.1, params) === -2, "数值分桶：>end 判上越界");
  const labels = numericBinLabels(params);
  assert(labels[0] === "0-1000" && labels[9] === "9000-10000", `数值分桶：桶标签首尾（${labels[0]}/${labels[9]}）`);
  const labels2 = numericBinLabels({ start: 0, end: 10500, interval: 1000 });
  assert(labels2.length === 11 && labels2[10] === "10000-10500", `数值分桶：非整除上限的末桶标签（${labels2[10]}）`);

  // 8b-2 compute：桶序（不走标签升序）+ 空组 + 边界桶
  const numSpec = groupSpec({ grouping: [{ field: "销售额", kind: "numeric", start: 0, end: 10000, interval: 1000 }] });
  const numComputed = computePivot(numSpec, numGrid, { lang: "zh-CN" });
  const numLabels = numComputed.rows.map((r) => r.label);
  assert(
    JSON.stringify(numLabels) === JSON.stringify(["<0", "0-1000", "1000-2000", "2000-3000", "3000-4000", "4000-5000", "5000-6000", "6000-7000", "7000-8000", "8000-9000", "9000-10000", ">10000"]),
    `compute 数值分组：12 桶按桶序（${numLabels.slice(0, 3).join("|")}…）`,
  );
  const countOf = (label: string): unknown => numComputed.rows.find((r) => r.label === label)?.values[0];
  assert(countOf("<0") === 1, "compute 数值分组：<0 边界桶计数 1");
  assert(countOf("0-1000") === 1 && countOf("9000-10000") === 1, "compute 数值分组：首末桶各 1（首尾项）");
  assert(countOf(">10000") === 1, "compute 数值分组：>10000 边界桶计数 1");
  // 空组：只有 2500 与 10500 时中间桶全空，count=0
  const sparseGrid: PivotGrid = [["销售额", "数量"], [2500, 5], [10500, 7]];
  const sparseSpec = groupSpec({
    source: { sheet: "明细", ref: "A1:B3" },
    grouping: [{ field: "销售额", kind: "numeric", start: 0, end: 11000, interval: 1000 }],
  });
  const sparseComputed = computePivot(sparseSpec, sparseGrid, { lang: "zh-CN" });
  const sparseZero = sparseComputed.rows.filter((r) => r.values[0] === 0).length;
  assert(sparseComputed.rows.length === 11, `compute 数值分组：空组保留 11 桶（11 个内桶，实际 ${sparseComputed.rows.length}）`);
  assert(sparseZero === 9, `compute 数值分组：9 个空桶计 0（实际 ${sparseZero}）`);
  assert(sparseComputed.grandTotal.values[0] === 2, "compute 数值分组：总计不受分桶影响");

  // 8c-1 日期分桶：跨月同桶、空档月保留、季桶首日
  assert(dateBucketKey({ y: 2026, m: 1, d: 31 }, "months") === "2026-01", "日期分桶：跨月边界（1/31 归 1 月）");
  assert(dateBucketKey({ y: 2026, m: 2, d: 1 }, "months") === "2026-02", "日期分桶：2/1 归 2 月");
  assert(dateBucketKey({ y: 2026, m: 4, d: 18 }, "quarters") === "2026-Q2", "日期分桶：4 月归 Q2");
  const gapBuckets = buildDateBuckets([{ y: 2026, m: 1, d: 5 }, { y: 2026, m: 4, d: 18 }], "months");
  assert(
    !!gapBuckets && gapBuckets.length === 4 && gapBuckets.map((b) => b.label).join(",") === "2026-01,2026-02,2026-03,2026-04",
    "日期分桶：空档月连续保留（1-4 月）",
  );
  assert(gapBuckets?.[1].iso === "2026-02-01" && gapBuckets?.[3].iso === "2026-04-01", "日期分桶：桶首日（<d v> 用）");
  assert(dateBucketStartIso("2026-Q2", "quarters") === "2026-04-01", "日期分桶：季桶首日 = 季首月 1 日");

  // 8c-2 compute 日期分组（月 / 季）
  const dateGrid: PivotGrid = [
    ["日期", "数量"],
    ["2026-01-05", 100], ["2026-01-20", 200], ["2026-02-11", 300],
    ["2026-03-02", 400], ["2026-03-31", 500], ["2026-04-18", 600],
  ];
  const monthSpec = baseSpec({
    source: { sheet: "明细", ref: "A1:B7" },
    rows: ["日期"], cols: [],
    values: [{ field: "数量", agg: "sum", caption: "求和项:数量" }],
    grouping: [{ field: "日期", kind: "date", by: "months" }],
  });
  const monthComputed = computePivot(monthSpec, dateGrid, { lang: "zh-CN" });
  assert(
    JSON.stringify(monthComputed.rows.map((r) => r.label)) === JSON.stringify(["2026-01", "2026-02", "2026-03", "2026-04"]),
    "compute 日期分组（月）：四个月桶按时间序",
  );
  const sumOf = (rows: { label: string; values: unknown[] }[], label: string): unknown => rows.find((r) => r.label === label)?.values[0];
  assert(sumOf(monthComputed.rows, "2026-01") === 300, "compute 日期分组：跨月内同桶求和（1 月=300）");
  assert(sumOf(monthComputed.rows, "2026-03") === 900, "compute 日期分组：3 月=900");
  const quarterSpec: PivotSpec = { ...monthSpec, grouping: [{ field: "日期", kind: "date", by: "quarters" }] };
  const quarterComputed = computePivot(quarterSpec, dateGrid, { lang: "zh-CN" });
  assert(
    quarterComputed.rows.length === 2 && sumOf(quarterComputed.rows, "2026-Q1") === 1500 && sumOf(quarterComputed.rows, "2026-Q2") === 600,
    "compute 日期分组（季）：Q1=1500 / Q2=600",
  );
  const yearSpec: PivotSpec = { ...monthSpec, grouping: [{ field: "日期", kind: "date", by: "years" }] };
  const yearComputed = computePivot(yearSpec, dateGrid, { lang: "zh-CN" });
  assert(yearComputed.rows.length === 1 && sumOf(yearComputed.rows, "2026") === 2100, "compute 日期分组（年）：单桶 2100");
  const badDateSpec: PivotSpec = { ...monthSpec, source: { sheet: "明细", ref: "A1:B2" } };
  assertThrows(() => computePivot(badDateSpec, [["日期", "数量"], ["2026/1/5", 1]], { lang: "zh-CN" }), /不是日期值/, "compute 日期分组：非 ISO 值报错");

  // 8b/8c-3 写回：fieldGroup / rangePr / groupItems 逐属性 + 轴下标重映射
    const zip = makeMinimalXlsx(["明细", "透视"]);
    const numSpecAttach = groupSpec({ grouping: [{ field: "销售额", kind: "numeric", start: 0, end: 10000, interval: 1000 }] });
    const res = await attachPivotPackage(zip, numSpecAttach, numGrid);
    const cd = res.parts.cacheDefinitionXml;
    const pt = res.parts.pivotTableXml;
    assert(cd.includes(`<cacheFields count="4">`), "写回数值分组：cacheFields count=3+1");
    assert(cd.includes(`<cacheField name="销售额2" numFmtId="0"><sharedItems count="0" containsInteger="1" containsNumber="1" containsSemiMixedTypes="0" containsString="0"/>`), "写回数值分组：追加字段名 + sharedItems 标志（整数列）");
    assert(cd.includes(`<fieldGroup par="3" base="1"><rangePr autoStart="1" autoEnd="1" groupBy="range" startNum="0" endNum="10000" groupInterval="1000"/>`), "写回数值分组：fieldGroup par/base + rangePr 逐属性");
    assert(cd.includes(`<groupItems count="12"><s v="&lt;0"/><s v="0-1000"/>`), "写回数值分组：groupItems <s> 含边界桶（转义）");
    assert(cd.includes(`<s v="&gt;10000"/></groupItems>`), "写回数值分组：末桶 >end");
    assert(pt.includes(`<pivotFields count="4">`), "写回数值分组：pivotFields count=3+1");
    assert(pt.includes(`<pivotField showAll="0"/><pivotField dataField="1" showAll="0"/><pivotField showAll="0"/>`), "写回数值分组：基字段退轴（值字段保留 dataField）");
    assert(pt.includes(`<pivotField axis="axisRow" showAll="0"><items count="13">`), "写回数值分组：追加轴字段 items=桶数+default");
    assert(pt.includes(`<rowFields count="1"><field x="3"/></rowFields>`), "写回数值分组：rowFields 指追加字段");
    assert(pt.includes(`<location ref="A3:B16"`), "写回数值分组：location 按桶数（1+12+1=14 行）");
    const pkgErrors = await checkPivotPackage(zip);
    assert(pkgErrors.length === 0, `写回数值分组：整包校验零错误${pkgErrors.length ? `（${pkgErrors.join("；")}）` : ""}`);
    const detail = parseCacheDefinitionDetail(cd);
    assert(detail.fields.length === 4 && detail.fields[3]?.grouped === true && detail.fields[3]?.groupKind === "numeric" && detail.fields[3]?.groupBy === "range" && detail.fields[3]?.groupInterval === "1000", "写回数值分组：解析器读回 grouped/numeric/range/1000");
    assert(detail.fields[1]?.grouped !== true, "写回数值分组：基字段不判 grouped");

    // 8c 写回：月 / 季
    const dateZip = makeMinimalXlsx(["明细", "透视"]);
    const monthSpecAttach = baseSpec({
      source: { sheet: "明细", ref: "A1:B7" },
      rows: ["日期"], cols: [],
      values: [{ field: "数量", agg: "sum", caption: "求和项:数量" }],
      grouping: [{ field: "日期", kind: "date", by: "months" }],
    });
    const monthRes = await attachPivotPackage(dateZip, monthSpecAttach, dateGrid);
    const mcd = monthRes.parts.cacheDefinitionXml;
    const mpt = monthRes.parts.pivotTableXml;
    assert(mcd.includes(`<cacheField name="日期2" numFmtId="0"><sharedItems count="0" containsNumber="1" containsSemiMixedTypes="0" containsString="0"/>`), "写回日期分组：追加字段 + sharedItems 标志");
    assert(mcd.includes(`<fieldGroup par="2" base="0"><rangePr autoStart="1" autoEnd="1" groupBy="months" startDate="2026-01-01T00:00:00" endDate="2026-04-18T00:00:00" groupInterval="1"/>`), "写回日期分组：rangePr groupBy/startDate/endDate 逐属性");
    assert(mcd.includes(`<groupItems count="4"><d v="2026-01-01T00:00:00"/><d v="2026-02-01T00:00:00"/><d v="2026-03-01T00:00:00"/><d v="2026-04-01T00:00:00"/></groupItems>`), "写回日期分组：groupItems <d> 逐桶首日");
    assert(mpt.includes(`<rowFields count="1"><field x="2"/></rowFields>`), "写回日期分组：rowFields 指追加字段");
    const monthPkgErrors = await checkPivotPackage(dateZip);
    assert(monthPkgErrors.length === 0, `写回日期分组（月）：整包校验零错误${monthPkgErrors.length ? `（${monthPkgErrors.join("；")}）` : ""}`);
    const monthDetail = parseCacheDefinitionDetail(mcd);
    assert(monthDetail.fields[2]?.grouped === true && monthDetail.fields[2]?.groupKind === "date" && monthDetail.fields[2]?.groupBy === "months", "写回日期分组：解析器读回 grouped/date/months");

    const quarterZip = makeMinimalXlsx(["明细", "透视"]);
    const quarterSpecAttach: PivotSpec = { ...monthSpecAttach, grouping: [{ field: "日期", kind: "date", by: "quarters" }] };
    const quarterRes = await attachPivotPackage(quarterZip, quarterSpecAttach, dateGrid);
    const qcd = quarterRes.parts.cacheDefinitionXml;
    assert(qcd.includes(`groupBy="quarters"`) && qcd.includes(`<groupItems count="2"><d v="2026-01-01T00:00:00"/><d v="2026-04-01T00:00:00"/></groupItems>`), "写回日期分组（季）：rangePr + 两个季桶");
    assert((await checkPivotPackage(quarterZip)).length === 0, "写回日期分组（季）：整包校验零错误");

    // 分组 + saveData=1 拒绝（records 未产出该形状，缺省 saveData=0 不受影响）
    assertThrows(
      () => buildCacheDefinition(numSpecAttach, numGrid, { saveData: true }),
      /saveData=1/,
      "写回分组：saveData=1 明确拒绝",
    );

    // 8b-5 列轴分组：colFields 指追加字段、追加 pivotField axis=axisCol、estimatePivotLayout 按桶数
    const colGroupSpec = baseSpec({
      source: { sheet: "明细", ref: "A1:C11" },
      rows: ["区域"], cols: ["销售额"],
      values: [{ field: "数量", agg: "sum", caption: "求和项:数量" }],
      grouping: [{ field: "销售额", kind: "numeric", start: 0, end: 10000, interval: 1000 }],
    });
    const colZip = makeMinimalXlsx(["明细", "透视"]);
    const colRes = await attachPivotPackage(colZip, colGroupSpec, numGrid);
    const cpt = colRes.parts.pivotTableXml;
    assert(cpt.includes(`<colFields count="1"><field x="3"/></colFields>`), `写回列轴分组：colFields 指追加字段（${(cpt.match(/<colFields[^>]*>[\s\S]*?<\/colFields>/) || [""])[0]}）`);
    assert(cpt.includes(`<pivotField axis="axisCol" showAll="0"><items count="13">`), "写回列轴分组：追加 pivotField axis=axisCol + items");
    assert(cpt.includes(`<rowFields count="1"><field x="0"/></rowFields>`), "写回列轴分组：rowFields 不受影响");
    const colComputed = computePivot(colGroupSpec, numGrid, { lang: "zh-CN" });
    assert(colComputed.columns.length === 13, `compute 列轴分组：12 桶 + 1 总计列（实际 ${colComputed.columns.length}）`);
    assert((await checkPivotPackage(colZip)).length === 0, "写回列轴分组：整包校验零错误");

    // 8b/8c-4 保存链路全链：def.grouping → attachCreatedPivots → 输出文件整包校验 + 解析器读回
    resetPivotDefsForTests();
    const specForAttach = groupSpec({ host: { sheet: "透视", cell: "A3" }, grouping: [{ field: "销售额", kind: "numeric", start: 0, end: 10000, interval: 1000 }] });
    const { render } = renderPivotFromGrid(specForAttach, numGrid, { lang: "zh-CN" });
    // 快照带宿主表 + 静态区（表头指纹校验的前置；缺宿主表 attach 会 host-sheet-missing 跳过——假绿）
    const numAnchor = { row: 2, col: 0 };
    const hostCellData: Record<string, Record<string, { v: unknown }>> = {};
    for (const cell of render.cells) {
      const rowKey = String(numAnchor.row + cell.r);
      (hostCellData[rowKey] ??= {})[String(numAnchor.col + cell.c)] = { v: cell.v };
    }
    const snapshot = {
      sheets: [
        { id: "s1", name: "明细", cellData: Object.fromEntries(numGrid.map((row, r) => [String(r), Object.fromEntries(row.map((v, c) => [String(c), { v }]))])) },
        { id: "s2", name: "透视", cellData: hostCellData },
      ],
    };
    const def: PivotSessionDef = {
      spec: specForAttach,
      header: pivotHeaderSignature(render),
      headerRows: render.headerRows,
      rows: render.rows,
      cols: render.cols,
    };
    // 干净工作簿直接走 attachCreatedPivots（预挂会让断言过的是预挂部件，回归抓不到）
    const zip2 = makeMinimalXlsx(["明细", "透视"]);
    const buffer2 = (await zip2.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
    const out = await attachCreatedPivots({ ...snapshot, __pivotDefs: [def] }, buffer2, {});
    const outZip = await JSZip.loadAsync(out);
    const attachErrors = await checkPivotPackage(outZip);
    assert(attachErrors.length === 0, `保存链路：分组 def 写出整包校验零错误${attachErrors.length ? `（${attachErrors.join("；")}）` : ""}`);
    const outCd = await outZip.file("xl/pivotCache/pivotCacheDefinition1.xml")!.async("string");
    assert(outCd.includes(`groupBy="range"`) && outCd.includes(`name="销售额2"`), "保存链路：输出文件带 fieldGroup（range）");
    const outDetail = parseCacheDefinitionDetail(outCd);
    assert(outDetail.fields[3]?.grouped === true && outDetail.fields[3]?.groupKind === "numeric", "保存链路：输出文件解析器读回分组");
    resetPivotDefsForTests();

    // 8c-6 快照通道日期列换 ISO：cellData 用序列数（Univer 日期格原始值）时 attach 仍产出分组部件
    //（e2e 15.8c2 抓过：快照网格日期列是序列数，分组 compute 只认 ISO → attach 抛「不是日期值」→ 部件没写出）
    const serialOf = (y: number, m: number, d: number): number =>
      Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
    const serialRows: [number, number][] = [
      [serialOf(2026, 1, 5), 100], [serialOf(2026, 1, 20), 200], [serialOf(2026, 2, 11), 300],
      [serialOf(2026, 3, 2), 400], [serialOf(2026, 3, 31), 500], [serialOf(2026, 4, 18), 600],
    ];
    const dateSnapshot = {
      sheets: [{
        id: "s1", name: "明细",
        cellData: Object.fromEntries([["日期", "数量"], ...serialRows].map((row, r) => [
          String(r), Object.fromEntries(row.map((v, c) => [String(c), { v }])),
        ])),
      }],
    };
    const dateDefSpec = baseSpec({
      source: { sheet: "明细", ref: "A1:B7" },
      host: { sheet: "透视", cell: "A3" },
      rows: ["日期"], cols: [],
      values: [{ field: "数量", agg: "sum", caption: "求和项:数量" }],
      grouping: [{ field: "日期", kind: "date", by: "months" }],
    });
    const { render: dateRender } = renderPivotFromGrid(dateDefSpec, dateGrid, { lang: "zh-CN" });
    const dateAnchor = { row: 2, col: 0 };
    const dateHostCells: Record<string, Record<string, { v: unknown }>> = {};
    for (const cell of dateRender.cells) {
      const rowKey = String(dateAnchor.row + cell.r);
      (dateHostCells[rowKey] ??= {})[String(dateAnchor.col + cell.c)] = { v: cell.v };
    }
    (dateSnapshot.sheets as any[]).push({ id: "s2", name: "透视", cellData: dateHostCells });
    const dateDef: PivotSessionDef = {
      spec: dateDefSpec,
      header: pivotHeaderSignature(dateRender),
      headerRows: dateRender.headerRows,
      rows: dateRender.rows,
      cols: dateRender.cols,
    };
    const dateZip2 = makeMinimalXlsx(["明细", "透视"]);
    const dateBuffer = (await dateZip2.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
    const dateOut = await attachCreatedPivots({ ...dateSnapshot, __pivotDefs: [dateDef] }, dateBuffer, {});
    const dateOutZip = await JSZip.loadAsync(dateOut);
    const dateOutErrors = await checkPivotPackage(dateOutZip);
    assert(dateOutErrors.length === 0, `保存链路：快照序列数 + 日期分组整包校验零错误${dateOutErrors.length ? `（${dateOutErrors.join("；")}）` : ""}`);
    const dateOutCd = await dateOutZip.file("xl/pivotCache/pivotCacheDefinition1.xml")!.async("string");
    assert(dateOutCd.includes(`groupBy="months"`) && dateOutCd.includes(`<groupItems count="4"><d v="2026-01-01T00:00:00"/>`), "保存链路：序列数换 ISO 后 fieldGroup/groupItems <d> 正确");
    const dateOutPt = await dateOutZip.file("xl/pivotTables/pivotTable1.xml")!.async("string");
    assert(dateOutPt.includes(`<rowFields count="1"><field x="2"/></rowFields>`), "保存链路：序列数路径 rowFields 指追加字段");
    resetPivotDefsForTests();

    // 8-5 判定表联动：带分组的导入表维持只读，原因文案区分 数值/日期 分组
    const reasonNum = importedSpecIssueText({ rule: 1, kind: "groupedField", field: "数量", groupKind: "numeric" }, "zh-CN");
    const reasonDate = importedSpecIssueText({ rule: 1, kind: "groupedField", field: "日期", groupKind: "date" }, "zh-CN");
    assert(reasonNum.includes("数值分组") && reasonNum.includes("数量"), `判定表联动：数值分组原因文案（${reasonNum}）`);
    assert(reasonDate.includes("日期分组") && reasonDate.includes("日期"), `判定表联动：日期分组原因文案（${reasonDate}）`);
    const reasonNumEn = importedSpecIssueText({ rule: 1, kind: "groupedField", field: "Qty", groupKind: "numeric" }, "en-US");
    assert(reasonNumEn.toLowerCase().includes("numeric grouping"), "判定表联动：en 文案对称");
}


// ---------- Y2（验收 2026-12-17 补修）：日期列做页字段 / 差异档基准，保存后定义必在 ----------
// 面板侧标签是显示文本（2026-01-05），保存链路的共享项来自快照序列数（46027）——
// 写出器此前找不到选中项抛错 → attach-failed 静默丢定义。回归钉住「定义必在 + 下标指对」。

async function testPv2Y2DateLabelBridge(): Promise<void> {
  console.log("== Y2: 日期标签 ↔ 序列数桥（页字段 @item / 差异档 baseItem / 失效选中清洗） ==");
  const serialOf = (y: number, m: number, d: number): number =>
    Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
  assert(serialOf(2026, 1, 5) === 46027, "Y2 前置：2026-01-05 的序列数 = 46027");

  // A) 页字段选中日期：快照序列数网格 + 显示文本选中 → 部件写出且 @item 指对序列数共享项
  const pageGrid: PivotGrid = [
    ["区域", "销售额", "日期"],
    ["东区", 120, serialOf(2026, 1, 5)],
    ["东区", 130, serialOf(2026, 1, 5)],
    ["西区", 230, serialOf(2026, 1, 20)],
    ["东区", 165, serialOf(2026, 2, 4)],
    ["西区", 205, serialOf(2026, 2, 4)],
  ];
  const pageSpec = baseSpec({
    source: { sheet: "明细", ref: "A1:C6" },
    host: { sheet: "透视", cell: "A3" },
    filters: ["日期"],
    rows: ["区域"],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
    filterSelections: { 日期: "2026-01-05" },
  });
  const { render: pageRender } = renderPivotFromGrid(pageSpec, pageGrid, { lang: "zh-CN" });
  const pageAnchor = { row: 2, col: 0 };
  const pageHostCells: Record<string, Record<string, { v: unknown }>> = {};
  for (const cell of pageRender.cells) {
    const rowKey = String(pageAnchor.row + cell.r);
    (pageHostCells[rowKey] ??= {})[String(pageAnchor.col + cell.c)] = { v: cell.v };
  }
  // A) 页字段选中日期：快照序列数网格 + 显示文本选中 → 部件写出且 @item 指对日期共享项。
  //    补修②（方案乙）：快照带日期格式（styles）时日期列写 <d> 规范 ISO + numFmtId=14；
  //    无格式信息的快照保持序列数共享项（<n>），写出器的日期桥照样对认（R2 的保底路径）。
  const mkPageSnapshot = (withStyles: boolean) => {
    const srcCells: Record<string, Record<string, { v: unknown; s?: string }>> = {};
    pageGrid.forEach((row, r) => {
      srcCells[String(r)] = Object.fromEntries(
        row.map((v, c) => [String(c), withStyles && c === 2 && r > 0 ? { v, s: "stDate" } : { v }]),
      );
    });
    return {
      sheets: [
        { id: "s1", name: "明细", cellData: srcCells },
        { id: "s2", name: "透视", cellData: pageHostCells },
      ],
      ...(withStyles ? { styles: { stDate: { n: { pattern: "yyyy-mm-dd" } } } } : {}),
    };
  };
  const buildPageOut = async (withStyles: boolean) => {
    const pageDef: PivotSessionDef = {
      spec: pageSpec,
      header: pivotHeaderSignature(pageRender),
      headerRows: pageRender.headerRows,
      rows: pageRender.rows,
      cols: pageRender.cols,
    };
    const zip = makeMinimalXlsx(["明细", "透视"]);
    const buffer = (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
    const out = await attachCreatedPivots({ ...mkPageSnapshot(withStyles), __pivotDefs: [pageDef] } as never, buffer, {});
    return { outZip: await JSZip.loadAsync(out), out };
  };

  // A1) 带日期格式：共享项 <d> + numFmtId=14（Excel 日期语义，WPS 重建日期层级不再失配）
  const { outZip: pageOutZipD } = await buildPageOut(true);
  const pageErrorsD = await checkPivotPackage(pageOutZipD);
  assert(pageErrorsD.length === 0, `Y2 页字段（日期列）：日期列共享项写出整包校验零错误${pageErrorsD.length ? `（${pageErrorsD.join("；")}）` : ""}`);
  const pagePtD = await pageOutZipD.file("xl/pivotTables/pivotTable1.xml")!.async("string");
  assert(pagePtD.includes(`<pageField fld="2" item="0"/>`), `Y2 页字段（日期列）：@item 指到 2026-01-05 共享项（${(pagePtD.match(/<pageField[^>]*\/>/) ?? [""])[0]}）`);
  const pageCdD = await pageOutZipD.file("xl/pivotCache/pivotCacheDefinition1.xml")!.async("string");
  assert(pageCdD.includes(`<cacheField name="日期" numFmtId="14">`), `Y2 页字段（日期列）：cacheField numFmtId=14（${(pageCdD.match(/<cacheField name="日期"[^>]*>/) ?? [""])[0]}）`);
  assert(
    pageCdD.includes('<sharedItems containsSemiMixedTypes="0" containsNonDate="0" containsDate="1" containsString="0" minDate="2026-01-05T00:00:00" maxDate="2026-02-04T00:00:00" count="3">'),
    `Y2 页字段（日期列）：sharedItems 日期形状（${(pageCdD.match(/<sharedItems[^>]*count="3">/) ?? [""])[0]}）`,
  );
  assert(
    pageCdD.includes(`<d v="2026-01-05T00:00:00"/><d v="2026-01-20T00:00:00"/><d v="2026-02-04T00:00:00"/>`),
    "Y2 页字段（日期列）：共享项按规范 ISO 写 <d>（快照序列数 46027→2026-01-05）",
  );
  resetPivotDefsForTests();

  // A2) 无格式信息：共享项仍是序列数（<n>），日期桥把显示文本选中项对认到序列数共享项（R2 保底）
  const { outZip: pageOutZipN } = await buildPageOut(false);
  const pagePtN = (await pageOutZipN.file("xl/pivotTables/pivotTable1.xml")?.async("string")) ?? "";
  assert(pagePtN.includes(`<pageField fld="2" item="0"/>`), `Y2 页字段（序列数保底）：@item 指到 46027 共享项——定义必须写出（${(pagePtN.match(/<pageField[^>]*\/>/) ?? ["无 pageField"])[0]}）`);
  const pageCdN = (await pageOutZipN.file("xl/pivotCache/pivotCacheDefinition1.xml")?.async("string")) ?? "";
  assert(pageCdN.includes(`containsNumber="1"`), "Y2 页字段（序列数保底）：无格式信息的日期列保持数值共享项");
  resetPivotDefsForTests();

  // B) 差异档基准字段=日期：baseItem 显示文本 → 共享项（序列数）下标
  const diffGrid: PivotGrid = [
    ["日期", "销售额"],
    [serialOf(2026, 1, 5), 120],
    [serialOf(2026, 1, 20), 230],
    [serialOf(2026, 2, 4), 165],
  ];
  const diffSpec = baseSpec({
    source: { sheet: "明细", ref: "A1:B4" },
    host: { sheet: "透视", cell: "A3" },
    filters: [],
    rows: ["日期"],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "日期", baseItem: "2026-01-05" }],
  });
  const diffZip = makeMinimalXlsx(["明细", "透视"]);
  const diffRes = await attachPivotPackage(diffZip, diffSpec, diffGrid);
  const diffPt = diffRes.parts.pivotTableXml;
  assert(
    diffPt.includes(`showDataAs="difference" baseField="0" baseItem="0"`),
    `Y2 差异档：baseItem 指到日期首共享项（${(diffPt.match(/<dataField[^>]*\/>/) ?? [""])[0]}）`,
  );
  assert((await checkPivotPackage(diffZip)).length === 0, "Y2 差异档：整包校验零错误");
  // B2) 补修②：日期列标注（dateCols）下基准项同样指对 <d> 共享项
  const diffZipD = makeMinimalXlsx(["明细", "透视"]);
  const diffResD = await attachPivotPackage(diffZipD, diffSpec, diffGrid, { dateCols: [0] });
  const diffPtD = diffResD.parts.pivotTableXml;
  assert(
    diffPtD.includes(`showDataAs="difference" baseField="0" baseItem="0"`),
    `Y2 差异档（日期列）：baseItem 指到 <d> 首共享项（${(diffPtD.match(/<dataField[^>]*\/>/) ?? [""])[0]}）`,
  );
  const diffCdD = diffResD.parts.cacheDefinitionXml;
  assert(diffCdD.includes('<d v="2026-01-05T00:00:00"/>') && diffCdD.includes('numFmtId="14"'), "Y2 差异档（日期列）：行字段共享项写 <d> + numFmtId=14");
  assert((await checkPivotPackage(diffZipD)).length === 0, "Y2 差异档（日期列）：整包校验零错误");

  // C) 页字段选中项在源里消失：computeRefreshedPivot 清洗成「全部」，有效 / 部分有效选中不受影响
  const qGrid: PivotGrid = [
    ["区域", "季度", "销售额"],
    ["东区", "Q1", 100], ["东区", "Q1", 120], ["东区", "Q9", 90], ["西区", "Q3", 80],
  ];
  const staleSpec = baseSpec({
    source: { sheet: "明细", ref: "A1:C5" },
    host: { sheet: "透视", cell: "A3" },
    filters: ["季度"],
    rows: ["区域"],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
    filterSelections: { 季度: "Q2" },
  });
  const staleDef: PivotSessionDef = {
    spec: staleSpec,
    header: [],
    headerRows: 1,
    rows: 4,
    cols: 2,
  };
  const staleNext = computeRefreshedPivot(staleDef, qGrid, { lang: "zh-CN" });
  assert(staleNext.spec.filterSelections?.["季度"] === undefined, `Y2 清洗：失效选中重置为全部（${JSON.stringify(staleNext.spec.filterSelections)}）`);
  const validSel = baseSpec({ ...staleSpec, filterSelections: { 季度: "Q1" } }) as PivotSpec;
  const validNext = computeRefreshedPivot({ ...staleDef, spec: validSel }, qGrid, { lang: "zh-CN" });
  assert(validNext.spec.filterSelections?.["季度"] === "Q1", "Y2 清洗：有效选中原样保留");
  const multiSel = baseSpec({ ...staleSpec, filterSelections: { 季度: ["Q1", "Q2"] } }) as PivotSpec;
  const multiNext = computeRefreshedPivot({ ...staleDef, spec: multiSel }, qGrid, { lang: "zh-CN" });
  assert(
    JSON.stringify(multiNext.spec.filterSelections?.["季度"]) === JSON.stringify(["Q1"]),
    `Y2 清洗：多选保留仍存在的项（${JSON.stringify(multiNext.spec.filterSelections?.["季度"])}）`,
  );
  // C2) 补修②：日期列选中清洗按日期部件互认——ISO 选中项对显示文本标签（2026/1/5）不算失效
  const dGrid: PivotGrid = [
    ["区域", "日期", "销售额"],
    ["东区", "2026/1/5", 120], ["东区", "2026/1/5", 130], ["西区", "2026-01-20", 230],
  ];
  const dSel = baseSpec({ ...staleSpec, source: { sheet: "明细", ref: "A1:C4" }, filters: ["日期"], filterSelections: { 日期: "2026-01-05" } }) as PivotSpec;
  const dNext = computeRefreshedPivot({ ...staleDef, spec: dSel }, dGrid, { lang: "zh-CN" });
  assert(dNext.spec.filterSelections?.["日期"] === "2026-01-05", `Y2 清洗（日期列）：ISO 选中项对显示文本标签保留（${JSON.stringify(dNext.spec.filterSelections)}）`);
  const dGone = baseSpec({ ...dSel, filterSelections: { 日期: "2026-01-06" } }) as PivotSpec;
  const dGoneNext = computeRefreshedPivot({ ...staleDef, spec: dGone }, dGrid, { lang: "zh-CN" });
  assert(dGoneNext.spec.filterSelections?.["日期"] === undefined, `Y2 清洗（日期列）：真不存在的日期选中仍被重置（${JSON.stringify(dGoneNext.spec.filterSelections)}）`);
}


// ---------- Y3（验收 2026-12-17 补修）：改档后撤销再保存——整区指纹拦住「只动数据区」的改档 ----------
// 分组增删、差异档换基准项等改档不改表头：撤销后表头指纹照样对得上，写出器会照着已撤销的
// spec 写定义，产物「静态区是分组态、定义却是无分组」。respeced def 一律带整区指纹后，
// 静态区与定义不一致（撤销态）时 attach 必须丢弃定义，产物回到纯静态值。

async function testPv2Y3RespecAreaFingerprint(): Promise<void> {
  console.log("== Y3: 改档 def 的整区指纹（撤销后保存不写出与静态区不一致的定义） ==");
  const grid: PivotGrid = [
    ["区域", "销售额"],
    ["东区", 250], ["西区", 1300], ["东区", 2700], ["西区", 4100], ["东区", 5600],
  ];
  const groupedSpec = baseSpec({
    source: { sheet: "明细", ref: "A1:B6" },
    host: { sheet: "透视", cell: "A1" },
    rows: ["销售额"],
    cols: [],
    values: [{ field: "销售额", agg: "count", caption: "计数项:销售额" }],
    grouping: [{ field: "销售额", kind: "numeric", start: 0, end: 6000, interval: 1000 }],
  });
  const leafSpec = { ...groupedSpec, grouping: undefined } as PivotSpec;
  const groupedRendered = renderPivotFromGrid(groupedSpec, grid, { lang: "zh-CN" });
  const leafRendered = renderPivotFromGrid(leafSpec, grid, { lang: "zh-CN" });
  assert(groupedRendered.render.rows !== leafRendered.render.rows, "Y3 前置：分组态与叶行态行数不同");

  // G-2 补牙（复验 2026-12-17）：respeced def 走 computeRefreshedPivot 这条真链路重算必须带整区
  // 指纹——变异（pivotStore keepArea 去掉 def.respeced === true）在此必红，不再只测 attach 侧。
  const respecSpec = baseSpec({
    source: { sheet: "明细", ref: "A1:B6" },
    host: { sheet: "透视", cell: "A1" },
    rows: ["区域"],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
  });
  const respecDef: PivotSessionDef = {
    spec: respecSpec,
    header: [],
    headerRows: 1,
    rows: 4,
    cols: 2,
    respeced: true,
  };
  const respecNext = computeRefreshedPivot(respecDef, grid, { lang: "zh-CN" });
  assert(
    Array.isArray(respecNext.def.area) && respecNext.def.area.length > 0,
    "Y3 牙：respeced def 重算后带整区指纹（keepArea 含 respeced；变异去掉即红）",
  );
  const plainNext = computeRefreshedPivot({ ...respecDef, respeced: undefined }, grid, { lang: "zh-CN" });
  assert(
    plainNext.def.area === undefined,
    "Y3 牙：普通 def（无改档、无生效选中）重算不带整区指纹（对照组）",
  );

  const hostCellsOf = (rendered: ReturnType<typeof renderPivotFromGrid>): Record<string, Record<string, { v: unknown }>> => {
    const cells: Record<string, Record<string, { v: unknown }>> = {};
    for (const cell of rendered.render.cells) {
      (cells[String(cell.r)] ??= {})[String(cell.c)] = { v: cell.v };
    }
    return cells;
  };
  const mkSnapshot = (cells: Record<string, Record<string, { v: unknown }>>) => ({
    sheets: [
      { id: "s1", name: "明细", cellData: Object.fromEntries(grid.map((row, r) => [String(r), Object.fromEntries(row.map((v, c) => [String(c), { v }]))])) },
      { id: "s2", name: "透视", cellData: cells },
    ],
  });
  // 撤销态：def = 第二次改档后（清除分组、respeced，整区指纹 = 叶行态），静态区 = 撤销回的分组态
  const undoneDef: PivotSessionDef = {
    spec: leafSpec,
    header: pivotHeaderSignature(leafRendered.render),
    headerRows: leafRendered.render.headerRows,
    rows: leafRendered.render.rows,
    cols: leafRendered.render.cols,
    respeced: true,
    area: pivotAreaSignature(leafRendered.render),
  };
  const badZip = makeMinimalXlsx(["明细", "透视"]);
  const badBuffer = (await badZip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
  const badOut = await attachCreatedPivots({ ...mkSnapshot(hostCellsOf(groupedRendered)), __pivotDefs: [undoneDef] }, badBuffer, {});
  const badZipOut = await JSZip.loadAsync(badOut);
  const badTables = badZipOut.file(/xl\/pivotTables\/pivotTable\d+\.xml/) ?? [];
  assert(badTables.length === 0, `Y3：撤销态保存不写出定义（静态区分组、定义无分组）——实际 ${badTables.length} 个部件`);
  // 正向对照：静态区与 def 一致（未撤销）时定义必在
  const goodZip = makeMinimalXlsx(["明细", "透视"]);
  const goodBuffer = (await goodZip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
  const goodOut = await attachCreatedPivots({ ...mkSnapshot(hostCellsOf(leafRendered)), __pivotDefs: [undoneDef] }, goodBuffer, {});
  const goodZipOut = await JSZip.loadAsync(goodOut);
  const goodTables = goodZipOut.file(/xl\/pivotTables\/pivotTable\d+\.xml/) ?? [];
  assert(goodTables.length === 1, `Y3 正向：静态区与 def 一致时定义必在——实际 ${goodTables.length} 个部件`);
  const goodErrors = await checkPivotPackage(goodZipOut);
  assert(goodErrors.length === 0, `Y3 正向：整包校验零错误${goodErrors.length ? `（${goodErrors.join("；")}）` : ""}`);
  resetPivotDefsForTests();
}


// ---------- 补修②（方案乙，复验 2026-12-17）：日期列规范化 ----------
// 三条链路同一套 ISO 标签：写出 <d> + numFmtId=14（Excel/WPS 日期语义）、compute 匹配按
// 日期部件互认（任意显示格式 ↔ ISO ↔ 序列数）、解析读回归一（<d> 剥尾巴、<n>+日期numFmt
// 按序列数换算）。s10/s11 探针的 R1/R2 用例由此覆盖到纯函数层。

async function testPv2DateNormalize(): Promise<void> {
  console.log("== 补修②③: 日期列规范化（<d> 共享项 / 跨格式匹配 / 解析读回；补修③按列口径单解 + 反向钉） ==");
  const serialOf = (y: number, m: number, d: number): number =>
    Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);

  // ---- A) 纯函数矩阵（s11 对齐 + 补修③反向钉）：显示文本 ↔ 序列数共享项按列口径单解 ----
  const serial = String(serialOf(2026, 1, 5)); // 46027
  const sameDay: [string, string][] = [
    ["2026-01-05", "ISO"],
    ["2026/1/5", "yyyy/m/d"],
    ["2026/01/05", "yyyy/mm/dd"],
    ["2026.1.5", "yyyy.m.d"],
    ["2026年1月5日", "年月日"],
    ["1/5/2026", "m/d/yyyy（缺省月在前口径：1 月 5 日）"],
    ["1月5日", "无年短标签"],
    ["2026-01-05 00:00", "带时间（零点 ≡ 日期）"],
  ];
  for (const [want, note] of sameDay) {
    assert(pivotLabelMatchesItem(serial, want), `矩阵：序列数 ${serial} ↔ ${want}（${note}）应判同日`);
    assert(pivotLabelMatchesItem(want, serial), `矩阵（反向）：${want} ↔ 序列数 ${serial}（${note}）`);
  }
  // 补修③ Z1 反向钉：镜像日期不互认（双候选「任一对上即同日」废除，改按列口径单解）
  for (const [a, b] of [["5/1/2026", "1/5/2026"], ["3/2/2026", "2/3/2026"], ["11/12/2026", "12/11/2026"]] as [string, string][]) {
    assert(!pivotLabelMatchesItem(a, b) && !pivotLabelMatchesItem(b, a), `矩阵：镜像日期 ${a} 与 ${b} 是两个日期（缺省 m/d 口径），不应互认`);
  }
  assert(!pivotLabelMatchesItem("5/1/2026", "2026-01-05"), "矩阵：m/d 口径下 5/1/2026 = 5 月 1 日，不等于 1 月 5 日的序列数");
  assert(pivotLabelMatchesItem("5/1/2026", "2026-01-05", "dm"), "矩阵：dm 列口径下 5/1/2026 = 1 月 5 日（d/m/yyyy 列的读回）");
  // 补修③ Z2 反向钉：无年数字短标签 / 规格文本不是日期，只认精确相等
  for (const [a, b] of [["1.05", "1.5"], ["1.5", "1.05"], ["3-4", "3.4"], ["4-3", "3-4"], ["1.5", "1月5日"]] as [string, string][]) {
    assert(!pivotLabelMatchesItem(a, b), `矩阵：非日期标签 ${a} 与 ${b} 不应做日期化互认`);
  }
  // 补修③ Z3 反向钉：时刻参与相等（没写 = 0 点；不同时刻不互认）
  assert(!pivotLabelMatchesItem(serial + ".5", "2026-01-05"), "矩阵：带时刻的序列数（12:00）不等于无时刻的日期（≡ 0 点）");
  assert(pivotLabelMatchesItem(serial + ".5", "2026-01-05 12:00") && pivotLabelMatchesItem(serial + ".5", "2026-01-05T12:00:00"), "矩阵：带时刻的序列数对同时刻的显示文本");
  assert(!pivotLabelMatchesItem("2026-01-05 10:30", "2026-01-05 14:00"), "矩阵：同一天的两个时刻是两个不同的项（10:30 ≠ 14:00）");
  assert(!pivotLabelMatchesItem("2026-01-05 10:30", "2026-01-05"), "矩阵：带时刻的标签不等于按日的标签");
  assert(pivotLabelMatchesItem("2026-01-05T10:30:00", "2026-01-05 10:30"), "矩阵：ISO 时间戳共享项 ↔ 显示文本时刻");
  assert(!pivotLabelMatchesItem(serial, "2026-01-06"), "矩阵：不同日期不匹配");
  assert(pivotLabelMatchesItem("Q1", "Q1") && pivotLabelMatchesItem("120", "120") && pivotLabelMatchesItem("3-4", "3-4"), "矩阵：普通文本/数值精确相等不受影响");
  assert(!pivotLabelMatchesItem("120", "46027") && !pivotLabelMatchesItem("46027", "120"), "矩阵：不同数值不互认");
  assert(pivotLabelMatchesItem("2026-01-05T00:00:00", "2026/1/5"), "矩阵：ISO datetime 与短日期文本互认");
  // 候选（补修③：歧义格式按口径给唯一解，不再双候选）
  assert(JSON.stringify(dateLabelCandidates("1/5/2026")) === JSON.stringify([{ y: 2026, m: 1, d: 5 }]), "候选：1/5/2026 缺省 m/d 口径唯一解（1 月 5 日）");
  assert(JSON.stringify(dateLabelCandidates("5/1/2026")) === JSON.stringify([{ y: 2026, m: 5, d: 1 }]), "候选：5/1/2026 缺省口径 = 5 月 1 日");
  assert(JSON.stringify(dateLabelCandidates("5/1/2026", "dm")) === JSON.stringify([{ y: 2026, m: 1, d: 5 }]), "候选：dm 口径下 5/1/2026 = 1 月 5 日");
  assert(JSON.stringify(dateLabelCandidates("13/5/2026")) === JSON.stringify([{ y: 2026, m: 5, d: 13 }]), "候选：13 只能作日（d/m/yyyy 唯一读法）");
  assert(dateLabelCandidates("2026-13-01").length === 0 && dateLabelCandidates("2026").length === 0 && dateLabelCandidates("1.5").length === 0, "候选：非法/不完整文本无候选（1.5 不再是无年日期）");
  assert(canonicalDateLabel(serialOf(2026, 1, 5)) === "2026-01-05", "规范：序列数 → ISO");
  assert(canonicalDateLabel("2026-01-05T00:00:00") === "2026-01-05", "规范：ISO datetime 剥尾巴");
  assert(canonicalDateLabel("2026年1月5日") === "2026-01-05", "规范：年在前的不歧义格式可规范");
  assert(canonicalDateLabel("1/5/2026") === null, "规范：月/日在前的歧义格式不猜（返回 null）");
  assert(canonicalDateLabel("abc") === null && canonicalDateLabel("") === null, "规范：非日期文本返回 null");

  // ---- B) compute 跨格式匹配：ISO 选中项 / 基准项对显示文本网格（R1b/R1d 的纯函数层） ----
  const dGrid: PivotGrid = [
    ["日期", "销售额"],
    ["2026/1/5", 120],
    ["2026/1/5", 130],
    ["2026-01-20", 230],
    ["2026年2月4日", 165],
  ];
  const dSpec = baseSpec({
    source: { sheet: "明细", ref: "A1:B5" },
    host: { sheet: "透视", cell: "A3" },
    filters: ["日期"],
    rows: [],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
    filterSelections: { 日期: "2026-01-05" },
  });
  const filtered = computePivot(dSpec, dGrid, { lang: "zh-CN" });
  assert(filtered.dataRows === 2 && filtered.grandTotal.values[0] === 250, `匹配：ISO 选中项筛出 2026/1/5 的两行（dataRows=${filtered.dataRows}，总计=${String(filtered.grandTotal.values[0])}）`);
  const diffSpec = baseSpec({
    source: { sheet: "明细", ref: "A1:B5" },
    host: { sheet: "透视", cell: "A3" },
    filters: [],
    rows: ["日期"],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "日期", baseItem: "2026-01-05" }],
  });
  const diffed = computePivot(diffSpec, dGrid, { lang: "zh-CN" });
  const diffVals = diffed.rows.filter((r) => !r.isTotal).map((r) => r.displayValues?.[0] ?? null);
  // 行序 = 标签升序（2026-01-20 / 2026/1/5 / 2026年2月4日），基准 = 2026/1/5 的聚合 250
  assert(JSON.stringify(diffVals) === JSON.stringify([-20, 0, -85]), `匹配：差异档 ISO 基准项对显示文本行标签（${JSON.stringify(diffVals)}，应 -20/0/-85）`);
  const serialGrid: PivotGrid = [["日期", "销售额"], [serialOf(2026, 1, 5), 120], [serialOf(2026, 1, 20), 230], [serialOf(2026, 2, 4), 165]];
  const diffedSerial = computePivot({ ...diffSpec, source: { sheet: "明细", ref: "A1:B4" } }, serialGrid, { lang: "zh-CN" });
  const serialVals = diffedSerial.rows.filter((r) => !r.isTotal).map((r) => r.displayValues?.[0] ?? null);
  assert(JSON.stringify(serialVals) === JSON.stringify([0, 110, 45]), `匹配：差异档 ISO 基准项对序列数网格（${JSON.stringify(serialVals)}）`);
  // ---- B') 补修③反向钉：镜像日期 / 时刻 / 非日期列的页字段过滤与差异基准（s12 同款场景，钉死不许回归） ----
  const mirrorGrid: PivotGrid = [
    ["日期", "区域", "销售额"],
    ["1/5/2026", "东区", 120],
    ["1/5/2026", "西区", 100],
    ["5/1/2026", "东区", 200],
    ["5/1/2026", "西区", 50],
    ["2/11/2026", "南区", 310],
  ];
  const mirrorFilter = (sel: string): PivotComputeResult =>
    computePivot(
      baseSpec({
        source: { sheet: "明细", ref: "A1:C6" },
        host: { sheet: "透视", cell: "A3" },
        filters: ["日期"],
        rows: ["区域"],
        cols: [],
        values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
        filterSelections: { 日期: sel },
      }),
      mirrorGrid,
      { lang: "zh-CN" },
    );
  const jan = mirrorFilter("1/5/2026");
  assert(jan.dataRows === 2 && jan.grandTotal.values[0] === 220, `过滤：m/d 列选 1/5/2026 只筛 1 月 5 日的两行（总计=${String(jan.grandTotal.values[0])}，应 220）——镜像 5/1/2026 不许串进来（Z1）`);
  const may = mirrorFilter("5/1/2026");
  assert(may.dataRows === 2 && may.grandTotal.values[0] === 250, `过滤：选 5/1/2026 只筛 5 月 1 日的两行（总计=${String(may.grandTotal.values[0])}，应 250）`);
  const isoBack = mirrorFilter("2026-05-01");
  assert(isoBack.dataRows === 2 && isoBack.grandTotal.values[0] === 250, `过滤：读回 ISO 选中项按 m/d 口径只筛 5 月 1 日（总计=${String(isoBack.grandTotal.values[0])}，应 250）——不得把镜像 1/5/2026 也筛进来`);
  const ctrl = mirrorFilter("2/11/2026");
  assert(ctrl.grandTotal.values[0] === 310, `过滤：对照（无镜像的 2/11/2026）= 310`);
  const mirrorDiff = computePivot(
    baseSpec({
      source: { sheet: "明细", ref: "A1:C6" },
      host: { sheet: "透视", cell: "A3" },
      filters: [],
      rows: ["日期"],
      cols: [],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "日期", baseItem: "2026-01-05" }],
      rowSubtotals: false,
      rowGrandTotals: false,
      colGrandTotals: false,
    }),
    mirrorGrid,
    { lang: "zh-CN" },
  );
  const mirrorDiffVals: Record<string, unknown> = {};
  for (const r of mirrorDiff.rows.filter((r) => !r.isTotal)) mirrorDiffVals[r.label] = r.displayValues?.[0] ?? null;
  assert(mirrorDiffVals["1/5/2026"] === 0 && mirrorDiffVals["5/1/2026"] === 30 && mirrorDiffVals["2/11/2026"] === 90, `差异档：ISO 基准 = 1 月 5 日（220）——${JSON.stringify(mirrorDiffVals)}，应 1/5=0、5/1=30、2/11=90（基准不许取到镜像日期）`);
  const dtGrid: PivotGrid = [
    ["时间", "区域", "销售额"],
    ["2026-01-05 10:30", "东区", 120],
    ["2026-01-05 10:30", "西区", 100],
    ["2026-01-05 14:00", "东区", 200],
    ["2026-01-06 09:00", "西区", 50],
  ];
  const dtFiltered = computePivot(
    baseSpec({
      source: { sheet: "明细", ref: "A1:C5" },
      host: { sheet: "透视", cell: "A3" },
      filters: ["时间"],
      rows: ["区域"],
      cols: [],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
      filterSelections: { 时间: "2026-01-05 10:30" },
    }),
    dtGrid,
    { lang: "zh-CN" },
  );
  assert(dtFiltered.dataRows === 2 && dtFiltered.grandTotal.values[0] === 220, `过滤：日期时间列选 10:30 只筛 10:30 的两行（总计=${String(dtFiltered.grandTotal.values[0])}，应 220）——同一天 14:00（200）不许串进来（Z3）`);
  const plainNumGrid: PivotGrid = [["系数", "销售额"], [1.5, 10], [1.5, 20], [1.05, 300]];
  const plainNum = computePivot(
    baseSpec({
      source: { sheet: "明细", ref: "A1:B4" },
      host: { sheet: "透视", cell: "A3" },
      filters: ["系数"],
      rows: [],
      cols: [],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
      filterSelections: { 系数: "1.5" },
    }),
    plainNumGrid,
    { lang: "zh-CN" },
  );
  assert(plainNum.grandTotal.values[0] === 30, `过滤：数值列选 1.5 只筛 1.5 的两行（总计=${String(plainNum.grandTotal.values[0])}，应 30）——1.05 不许日期化互认（Z2）`);
  const plainTextGrid: PivotGrid = [["规格", "销售额"], ["3-4", 10], ["3-4", 20], ["3.4", 300]];
  const plainText = computePivot(
    baseSpec({
      source: { sheet: "明细", ref: "A1:B4" },
      host: { sheet: "透视", cell: "A3" },
      filters: ["规格"],
      rows: [],
      cols: [],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
      filterSelections: { 规格: "3-4" },
    }),
    plainTextGrid,
    { lang: "zh-CN" },
  );
  assert(plainText.grandTotal.values[0] === 30, `过滤：文本规格列选 3-4 只筛 3-4 的两行（总计=${String(plainText.grandTotal.values[0])}，应 30）`);
  // 整列定口径（§12.6-2）：列里出现 13/5/2026 → 全列按 d/m 读，ISO 选中项对得上 5/1/2026（= 1 月 5 日）
  const dmScanGrid: PivotGrid = [["日期", "销售额"], ["5/1/2026", 100], ["13/5/2026", 40]];
  const dmScan = computePivot(
    baseSpec({
      source: { sheet: "明细", ref: "A1:B3" },
      host: { sheet: "透视", cell: "A3" },
      filters: ["日期"],
      rows: [],
      cols: [],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
      filterSelections: { 日期: "2026-01-05" },
    }),
    dmScanGrid,
    { lang: "zh-CN" },
  );
  assert(dmScan.grandTotal.values[0] === 100, `过滤：列内出现 >12 的位 → 全列按 d/m 读（总计=${String(dmScan.grandTotal.values[0])}，应 100 = 5/1/2026 那行）`);

  // ---- C) 写出器：<d> 共享项 / numFmtId=14 / 混合列回退 / saveData=1 的 records 下标 ----
  const serialSpec = { ...diffSpec, source: { sheet: "明细", ref: "A1:B4" } } as PivotSpec;
  const partsD = buildPivotParts(serialSpec, serialGrid, { dateCols: [0] });
  assert(partsD.sharedItems[0]?.isDate === true && partsD.sharedItems[0]?.items.every((i) => i.kind === "d"), "写出：dateCols 列扫描成 d 共享项");
  assert(
    partsD.cacheDefinitionXml.includes('<cacheField name="日期" numFmtId="14">') &&
      partsD.cacheDefinitionXml.includes('<d v="2026-01-05T00:00:00"/><d v="2026-01-20T00:00:00"/><d v="2026-02-04T00:00:00"/>'),
    "写出：日期列 cacheField numFmtId=14 + <d> ISO 共享项",
  );
  assert(
    partsD.pivotTableXml.includes('<pageField fld="0"/>') === false && partsD.pivotTableXml.includes('baseField="0" baseItem="0"'),
    "写出：差异档 baseItem 指到 <d> 首共享项",
  );
  const partsR = buildPivotParts({ ...serialSpec, filterSelections: undefined } as PivotSpec, serialGrid, { saveData: true, dateCols: [0] });
  assert(
    partsR.cacheRecordsXml?.includes('<r><x v="0"/><n v="120"/></r>') &&
      partsR.cacheRecordsXml?.includes('<r><x v="1"/><n v="230"/></r>') &&
      partsR.cacheRecordsXml?.includes('<r><x v="2"/><n v="165"/></r>'),
    "写出：saveData=1 时日期轴格按 <d> 共享项下标写 <x>（records 与 definition 一致）",
  );
  const mixedGrid: PivotGrid = [["日期", "销售额"], [serialOf(2026, 1, 5), 120], ["待定", 130]];
  const partsMixed = buildPivotParts({ ...serialSpec, source: { sheet: "明细", ref: "A1:B3" }, filterSelections: undefined } as PivotSpec, mixedGrid, { dateCols: [0] });
  assert(
    partsMixed.sharedItems[0]?.isDate === undefined && partsMixed.sharedItems[0]?.items.some((i) => i.kind === "n") && partsMixed.sharedItems[0]?.items.some((i) => i.kind === "s"),
    `写出：日期列混入转不了的值按普通列扫（${JSON.stringify(partsMixed.sharedItems[0]?.items)}）`,
  );
  const blankGrid: PivotGrid = [["日期", "销售额"], [serialOf(2026, 1, 5), 120], [null, 130]];
  const partsBlank = buildPivotParts({ ...serialSpec, source: { sheet: "明细", ref: "A1:B3" }, filterSelections: undefined } as PivotSpec, blankGrid, { dateCols: [0] });
  assert(partsBlank.sharedItems[0]?.containsBlank === true && partsBlank.sharedItems[0]?.items.some((i) => i.kind === "m"), "写出：日期列空白格写 <m/> 并标 containsBlank");

  // ---- C') 补修③反向钉：日期时间 <d> 保时刻（Z3）、镜像日期写回按列口径取对共享项（Z1）、非日期列不日期化（Z2） ----
  const dtStampGrid: PivotGrid = [
    ["时间", "销售额"],
    ["2026-01-05T10:30:00", 120],
    ["2026-01-05T14:00:00", 200],
    ["2026-01-06T09:00:00", 50],
  ];
  const dtParts = buildPivotParts(
    baseSpec({
      source: { sheet: "明细", ref: "A1:B4" },
      host: { sheet: "透视", cell: "A3" },
      filters: [],
      rows: ["时间"],
      cols: [],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
    }),
    dtStampGrid,
    { dateCols: [0] },
  );
  const dtItemVals = dtParts.sharedItems[0]?.items.map((i) => i.value);
  assert(
    dtParts.sharedItems[0]?.isDate === true && JSON.stringify(dtItemVals) === JSON.stringify(["2026-01-05T10:30:00", "2026-01-05T14:00:00", "2026-01-06T09:00:00"]),
    `写出：日期时间列三个时刻是三个 <d> 共享项（时刻保留）——${JSON.stringify(dtItemVals)}`,
  );
  assert(
    dtParts.cacheDefinitionXml.includes('<d v="2026-01-05T10:30:00"/>') && !dtParts.cacheDefinitionXml.includes("10:30:00T00:00:00"),
    "写出：带时刻的 <d> 不追加 T00:00:00 尾巴",
  );
  assert(dtParts.location.ref === "A3:B7", `写出：三个时刻的行字段 location 覆盖静态区 5 行（${dtParts.location.ref}，应 A3:B7）——按日截断会少一行（Z3）`);
  const dtPageSpec = baseSpec({
    source: { sheet: "明细", ref: "A1:B4" },
    host: { sheet: "透视", cell: "A3" },
    filters: ["时间"],
    rows: [],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
    filterSelections: { 时间: "2026-01-05 10:30" },
  });
  const dtPartsPage = buildPivotParts(dtPageSpec, dtStampGrid, { dateCols: [0] });
  assert(dtPartsPage.pivotTableXml.includes('<pageField fld="0" item="0"/>'), `写出：日期时间页字段选中 10:30 → @item 指到它的共享项（${(dtPartsPage.pivotTableXml.match(/<pageField [^>]*\/>/) ?? [""])[0]}）`);
  const dtPartsRecords = buildPivotParts({ ...dtPageSpec, filterSelections: undefined } as PivotSpec, dtStampGrid, {
    saveData: true,
    dateCols: [0],
  });
  assert(
    dtPartsRecords.cacheRecordsXml?.includes('<r><x v="0"/><n v="120"/></r>') &&
      dtPartsRecords.cacheRecordsXml?.includes('<r><x v="1"/><n v="200"/></r>') &&
      dtPartsRecords.cacheRecordsXml?.includes('<r><x v="2"/><n v="50"/></r>'),
    "写出：saveData=1 时三个时刻各指各的 <d> 下标（不并成同一个）",
  );
  // 镜像日期写回：共享项是 ISO（typed 快照形状），选中标签是显示文本——按 dateOrders 的列口径取共享项
  const mirrorIsoGrid: PivotGrid = [["日期", "销售额"], ["2026-01-05", 120], ["2026-05-01", 200]];
  const mirrorPartsBase = baseSpec({
    source: { sheet: "明细", ref: "A1:B3" },
    host: { sheet: "透视", cell: "A3" },
    filters: ["日期"],
    rows: [],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
    filterSelections: { 日期: "5/1/2026" },
  });
  const mirrorDm = buildPivotParts(mirrorPartsBase, mirrorIsoGrid, { dateCols: [0], dateOrders: { 0: "dm" } });
  assert(mirrorDm.pivotTableXml.includes('<pageField fld="0" item="0"/>'), "写出：d/m/yyyy 列（dateOrders dm）选中 5/1/2026 = 1 月 5 日 → @item=0（不取镜像 2026-05-01）");
  const mirrorMd = buildPivotParts(mirrorPartsBase, mirrorIsoGrid, { dateCols: [0], dateOrders: { 0: "md" } });
  assert(mirrorMd.pivotTableXml.includes('<pageField fld="0" item="1"/>'), "写出：m/d/yyyy 列（dateOrders md）选中 5/1/2026 = 5 月 1 日 → @item=1");
  const mirrorDiffBase = baseSpec({
    source: { sheet: "明细", ref: "A1:B3" },
    host: { sheet: "透视", cell: "A3" },
    filters: [],
    rows: ["日期"],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "日期", baseItem: "5/1/2026" }],
  });
  const mirrorDiffDm = buildPivotParts(mirrorDiffBase, mirrorIsoGrid, { dateCols: [0], dateOrders: { 0: "dm" } });
  assert(mirrorDiffDm.pivotTableXml.includes('baseItem="0"'), "写出：dm 口径下差异基准 5/1/2026（=1 月 5 日）→ baseItem=0");
  const mirrorDiffMd = buildPivotParts(mirrorDiffBase, mirrorIsoGrid, { dateCols: [0], dateOrders: { 0: "md" } });
  assert(mirrorDiffMd.pivotTableXml.includes('baseItem="1"'), "写出：md 口径下差异基准 5/1/2026（=5 月 1 日）→ baseItem=1");
  // 非日期列（无 dateCols 标注）写出侧保持精确相等：镜像形状的文本列不日期化互认
  const specTextGrid: PivotGrid = [["规格", "销售额"], ["2/3/2026", 10], ["3/2/2026", 20]];
  const specTextParts = buildPivotParts(
    baseSpec({
      source: { sheet: "明细", ref: "A1:B3" },
      host: { sheet: "透视", cell: "A3" },
      filters: ["规格"],
      rows: [],
      cols: [],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
      filterSelections: { 规格: "3/2/2026" },
    }),
    specTextGrid,
    {},
  );
  assert(specTextParts.pivotTableXml.includes('<pageField fld="0" item="1"/>'), "写出：非日期列选中 3/2/2026 精确命中自己的共享项（item=1）——桥不启用，不取镜像 2/3/2026");

  // ---- D) 解析读回：<d> 剥尾巴；legacy <n> + 日期 numFmtId 按序列数换算；普通数值列不动 ----
  const dateCacheXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" saveData="0" refreshOnLoad="1"><cacheSource type="worksheet"><worksheetSource ref="A1:C4" sheet="明细"/></cacheSource><cacheFields count="3"><cacheField name="日期" numFmtId="14"><sharedItems containsSemiMixedTypes="0" containsNonDate="0" containsDate="1" containsString="0" minDate="2026-01-05T00:00:00" maxDate="2026-01-20T00:00:00" count="2"><d v="2026-01-05T00:00:00"/><d v="2026-01-20T00:00:00"/></sharedItems></cacheField><cacheField name="区域" numFmtId="0"><sharedItems count="1"><s v="东区"/></sharedItems></cacheField><cacheField name="金额" numFmtId="0"><sharedItems containsNumber="1" count="0"/></cacheField></cacheFields></pivotCacheDefinition>`;
  const dateParsed = parseCacheDefinitionDetail(dateCacheXml);
  assert(
    dateParsed.fields[0]?.sharedItems?.every((it) => it.kind === "d") &&
      dateParsed.fields[0]?.sharedItems?.[0]?.value === "2026-01-05" &&
      dateParsed.fields[0]?.sharedItemValues?.[1] === "2026-01-20",
    `解析：<d> 共享项剥成规范 ISO（${JSON.stringify(dateParsed.fields[0]?.sharedItems)}）`,
  );
  const legacyCacheXml = dateCacheXml.replace(
    '<d v="2026-01-05T00:00:00"/><d v="2026-01-20T00:00:00"/>',
    '<n v="46027"/><n v="46042"/>',
  );
  const legacyParsed = parseCacheDefinitionDetail(legacyCacheXml);  assert(
    legacyParsed.fields[0]?.sharedItems?.every((it) => it.kind === "d") && legacyParsed.fields[0]?.sharedItems?.[0]?.value === "2026-01-05",
    `解析：legacy <n> + numFmtId=14 按序列数换算成 ISO（${JSON.stringify(legacyParsed.fields[0]?.sharedItems)}）`,
  );
  const numericParsed = parseCacheDefinitionDetail(
    legacyCacheXml.replace('name="日期" numFmtId="14"', 'name="日期" numFmtId="0"'),
  );
  assert(
    numericParsed.fields[0]?.sharedItems?.every((it) => it.kind === "n") && numericParsed.fields[0]?.sharedItems?.[0]?.value === "46027",
    "解析：numFmtId=0 的数值共享项不换算（普通数值列不受影响）",
  );
  const legacyFracCacheXml = dateCacheXml.replace(
    '<d v="2026-01-05T00:00:00"/><d v="2026-01-20T00:00:00"/>',
    '<n v="46027.4375"/><n v="46042"/>',
  );
  const legacyFracParsed = parseCacheDefinitionDetail(legacyFracCacheXml);
  assert(
    legacyFracParsed.fields[0]?.sharedItems?.[0]?.kind === "d" && legacyFracParsed.fields[0]?.sharedItems?.[0]?.value === "2026-01-05T10:30:00",
    `解析：legacy 带小数序列数换算保留时刻（${JSON.stringify(legacyFracParsed.fields[0]?.sharedItems?.[0])}，应 2026-01-05T10:30:00）——按日截断会把同一天两个时刻并成一个（Z3）`,
  );

  // ---- E) 读回链路端到端：日期页字段 → spec.filterSelections = ISO；日期差异档基准项 = ISO ----
  const pageTableXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="PivotTable1" cacheId="1" dataCaption="值" rowGrandTotals="1" colGrandTotals="1"><location ref="A3:B5" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"/><pivotFields count="3"><pivotField axis="axisPage" showAll="0"><items count="1"><item t="default"/></items></pivotField><pivotField axis="axisRow" showAll="0"><items count="1"><item t="default"/></items></pivotField><pivotField dataField="1" showAll="0"/></pivotFields><rowFields count="1"><field x="1"/></rowFields><colItems count="1"><i/></colItems><dataFields count="1"><dataField name="求和项:金额" fld="2" subtotal="sum"/></dataFields><pageFields count="1"><pageField fld="0" item="1"/></pageFields></pivotTableDefinition>`;
  const pageParsed = parsePivotsFromRaw(makeMinimalPivotRaw({ cacheXml: dateCacheXml, tableXml: pageTableXml }))[0];
  const pageConv = convertImportedPivot(pageParsed!, {});
  assert(
    pageConv.ok && pageConv.spec.filters[0] === "日期" && pageConv.spec.filterSelections?.["日期"] === "2026-01-20",
    `读回：日期页字段选中项解析成规范 ISO（${JSON.stringify(pageConv.ok ? pageConv.spec.filterSelections : pageConv.issues)}）——R1a/R1b 的根`,
  );
  const diffTableXml = pageTableXml
    .replace('<pivotField axis="axisPage" showAll="0"><items count="1"><item t="default"/></items></pivotField>', '<pivotField showAll="0"/>')
    .replace('<dataField name="求和项:金额" fld="2" subtotal="sum"/>', '<dataField name="求和项:金额" fld="2" subtotal="sum" showDataAs="difference" baseField="0" baseItem="0"/>')
    .replace('<rowFields count="1"><field x="1"/></rowFields>', '<rowFields count="1"><field x="0"/></rowFields>')
    .replace('<pageFields count="1"><pageField fld="0" item="1"/></pageFields>', "");
  const legacyDiffParsed = parsePivotsFromRaw(makeMinimalPivotRaw({ cacheXml: legacyCacheXml, tableXml: diffTableXml }))[0];
  const legacyDiffConv = convertImportedPivot(legacyDiffParsed!, {});
  assert(
    legacyDiffConv.ok && legacyDiffConv.spec.values[0]?.baseField === "日期" && legacyDiffConv.spec.values[0]?.baseItem === "2026-01-05",
    `读回：legacy <n>+14 的差异档基准项解析成 ISO（${JSON.stringify(legacyDiffConv.ok ? legacyDiffConv.spec.values[0] : legacyDiffConv.issues)}）——R1d 的根`,
  );
}


// ---------- 补修④（终验 §14.6）：列口径进 compute（Z5）+ 保存链路真钉（G-3） ----------
// s14 A1/A2/B1/C1 与 s15 E1a/E1b 收编成产品套件断言：
//  - compute 的页字段过滤 / 差异档基准吃 options.dateOrders（读源按列格式回报的口径，
//    A1/A2 的 d/m 列场景）；兜底 columnDateOrder 扫整列 + 尾部时刻放开（B1/C1 不传口径）；
//  - 选中清洗（sanitize）按列口径：镜像行不再互认，死选中按 J6 回 (全部)；
//  - readPivotSourceGrid 按列格式探测口径（假工作簿桩，E1 场景的应用内来源）；
//  - G-3（终验 §14.2 M3f）：带小数序列数的日期时间列走 attachCreatedPivots 真链路——
//    typedSnapshotGrid 的换算回退成按日截断时这里必须红（共享项并值 + 页字段定义被丢）。

async function testPv2Fix4ColumnOrder(): Promise<void> {
  console.log("== 补修④: 列口径进 compute（Z5）+ 保存链路真钉（G-3） ==");
  const zh = { lang: "zh-CN" as const, blankLabel: "(空白)" };
  type Row = [string, string, number];
  const totalOf = (rows: Row[], sel: string, field = "日期", dateOrders?: Record<number, PivotDateOrder>): { total: unknown; labels: string[] } => {
    const spec: PivotSpec = {
      ...baseSpec({
        source: { sheet: "明细", ref: `A1:C${rows.length + 1}` },
        host: { sheet: "透视表", cell: "A1" },
        filters: [field],
        rows: ["区域"],
        cols: [],
        values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
        filterSelections: { [field]: sel },
      }),
    };
    const res = computePivot(spec, [[field, "区域", "销售额"], ...rows], { ...zh, ...(dateOrders ? { dateOrders } : {}) });
    return { total: res.grandTotal.values[0], labels: res.rows.map((r) => r.label) };
  };

  // ---- A) d/m 列 + 读源回报的列口径（§14.6-1 主修；s14 A1/A2 收编） ----
  // d/m/yyyy 列：05/01/2026 = 1 月 5 日……（日都在 1..12，列里没有 >12 的位，标签证据给不出口径）
  const dmRows: Row[] = [["05/01/2026", "东区", 100], ["05/02/2026", "东区", 200], ["05/03/2026", "西区", 300]];
  let a = totalOf(dmRows, "2026-01-05", "日期", { 0: "dm" });
  assert(
    a.total === 100 && a.labels.length === 1 && a.labels[0] === "东区",
    `Z5 A1：d/m 列（读源回报 dm）读回 ISO 选中项 2026-01-05 → 只筛 05/01/2026 那行（东区 100，实际 ${JSON.stringify(a)}）——缺省 md 筛成无行`,
  );
  const dmMirror: Row[] = [...dmRows, ["01/05/2026", "南区", 999]];
  a = totalOf(dmMirror, "2026-01-05", "日期", { 0: "dm" });
  assert(
    a.total === 100 && a.labels.length === 1 && a.labels[0] === "东区",
    `Z5 A2：同上 + 镜像行 01/05/2026（dm = 5 月 1 日，南区 999）→ 仍 东区 100，不静默取镜像（实际 ${JSON.stringify(a)}）`,
  );
  // A3 对照：标签证据（13/05/2026）也能定口径（不传 dateOrders）
  a = totalOf([...dmMirror, ["13/05/2026", "北区", 40]], "2026-01-05");
  assert(a.total === 100 && a.labels.length === 1, `Z5 A3 对照：列里有 13/05/2026 → 兜底证据定 dm，ISO 选中项筛出 东区 100（实际 ${JSON.stringify(a)}）`);
  // A4 对照：m/d 列 + 无证据 → 缺省口径（md）原样保留
  a = totalOf([["1/5/2026", "东区", 120], ["5/1/2026", "东区", 200]], "2026-01-05");
  assert(a.total === 120, `Z5 A4 对照：m/d 列无证据走缺省口径，ISO 选中项 → 东区 120（实际 ${JSON.stringify(a)}）`);

  // ---- B) 兜底扫整列（§14.6-2；s14 B1 收编）：>12 证据在第 41 个数据行 ----
  const late: Row[] = [];
  for (let i = 0; i < 40; i++) late.push(i === 0 ? ["01/05/2026", "南区", 999] : ["05/01/2026", "东区", 1]);
  late.push(["13/05/2026", "北区", 40]);
  a = totalOf(late, "2026-01-05");
  assert(
    a.total === 39 && a.labels.length === 1 && a.labels[0] === "东区",
    `Z5 B1：>12 证据在第 41 个数据行 → 兜底扫整列定 dm，ISO 选中项筛出 东区 39（只扫前 40 个会缺省 md 取到镜像 999，实际 ${JSON.stringify(a)}）`,
  );

  // ---- C) 兜底证据的尾部时刻放开（§14.6-2；s14 C1 收编） ----
  const dmDt: Row[] = [["5/1/2026 10:00", "东区", 100], ["13/5/2026 10:00", "西区", 40]];
  a = totalOf(dmDt, "2026-01-05T10:00:00", "日期");
  assert(
    a.total === 100 && a.labels.length === 1 && a.labels[0] === "东区",
    `Z5 C1：d/m/yyyy hh:mm 列（13 的时刻标签给证据）→ ISO 时刻选中项筛出 东区 100（时刻尾巴不挡证据，实际 ${JSON.stringify(a)}）`,
  );

  // ---- D) 差异档基准按列口径（compute 第二处调用点）：dm 列 ISO 基准项不取镜像 ----
  const diffGrid: PivotGrid = [["日期", "销售额"], ["05/01/2026", 100], ["01/05/2026", 999], ["05/02/2026", 200]];
  const diffRes = computePivot(
    baseSpec({
      source: { sheet: "明细", ref: "A1:B4" },
      host: { sheet: "透视", cell: "A3" },
      filters: [],
      rows: ["日期"],
      cols: [],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额", showDataAs: "difference", baseField: "日期", baseItem: "2026-01-05" }],
    }),
    diffGrid,
    { ...zh, dateOrders: { 0: "dm" } },
  );
  const dRow = (lbl: string): unknown => diffRes.rows.find((r) => r.label === lbl)?.displayValues?.[0];
  assert(
    dRow("05/01/2026") === 0 && dRow("01/05/2026") === 899,
    `Z5 差异档：dm 口径下基准 2026-01-05 = 05/01/2026 行（差 0）、镜像行差 899（实际 ${JSON.stringify(diffRes.rows.map((r) => [r.label, r.displayValues?.[0]]))}）——缺省 md 会拿镜像行当基准`,
  );

  // ---- E) 选中清洗按列口径（pivotStore 第三处调用点）：镜像不互认、死选中按 J6 回 (全部) ----
  const mkSanDef = (sel: string): PivotSessionDef => ({
    spec: baseSpec({
      source: { sheet: "明细", ref: "A1:C4" },
      host: { sheet: "透视", cell: "A3" },
      filters: ["日期"],
      rows: ["区域"],
      cols: [],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
      filterSelections: { 日期: sel },
    }),
    header: [],
    headerRows: 1,
    rows: 3,
    cols: 2,
  });
  const sanGrid: PivotGrid = [["区域", "日期", "销售额"], ["东区", "05/01/2026", 100], ["东区", "05/02/2026", 200], ["西区", "05/03/2026", 300]];
  const sanKeep = computeRefreshedPivot(mkSanDef("2026-01-05"), sanGrid, { lang: "zh-CN", dateOrders: { 1: "dm" } });
  assert(
    sanKeep.spec.filterSelections?.["日期"] === "2026-01-05",
    `Z5 清洗：dm 口径下 ISO 选中项 2026-01-05 在源里存活（实际 ${JSON.stringify(sanKeep.spec.filterSelections)}）——缺省 md 会被误清洗成 (全部)`,
  );
  const mirGrid: PivotGrid = [["区域", "日期", "销售额"], ["南区", "01/05/2026", 999], ["东区", "05/02/2026", 200], ["西区", "05/03/2026", 300]];
  const sanDrop = computeRefreshedPivot(mkSanDef("2026-01-05"), mirGrid, { lang: "zh-CN", dateOrders: { 1: "dm" } });
  assert(
    sanDrop.spec.filterSelections?.["日期"] === undefined,
    `Z5 清洗：源里只剩镜像标签（dm = 5 月 1 日）→ 选中项按 J6 清洗回 (全部)（实际 ${JSON.stringify(sanDrop.spec.filterSelections)}），不静默保留死选中`,
  );

  // ---- F) 读源按列格式探测口径 + E1 场景的 Node 收编（s15 E1a/E1b 的应用内机制） ----
  const serialOf = (y: number, m: number, d: number): number => Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
  const dmyDisp = (serial: number): string => {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Math.round(serial * 86400000) / 86400000) * 86400000);
    return `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${d.getUTCFullYear()}`;
  };
  // 假工作簿桩：getValues 返回序列数、getDisplayValues 返回 d/m/yyyy 显示文本、单格 getNumberFormat 报列格式
  const mkFakeWb = (fmt: string | null, datey: boolean, withMirror: boolean) => {
    const rows: unknown[][] = [["日期", "区域", "销售额"], [serialOf(2026, 1, 5), "东区", 100], [serialOf(2026, 2, 5), "东区", 200], [serialOf(2026, 3, 5), "西区", 300]];
    if (withMirror) rows.splice(4, 0, [serialOf(2026, 5, 1), "南区", 999]);
    return {
      getSheetByName: (name: string) =>
        name === "明细"
          ? {
              getSheetName: () => "明细",
              getRange: (r: number, c: number, h: number, w: number) => ({
                getValues: () => rows.slice(r, r + h).map((row) => row.slice(c, c + w)),
                getDisplayValues: () =>
                  rows.slice(r, r + h).map((row) =>
                    row.slice(c, c + w).map((v, i) => (c + i === 0 && datey && typeof v === "number" ? dmyDisp(v as number) : v === null ? "" : String(v))),
                  ),
                getNumberFormat: () => (fmt && c === 0 ? fmt : "General"),
              }),
            }
          : null,
    };
  };
  const withFmt = readPivotSourceGrid(mkFakeWb("d/m/yyyy", true, false) as never, { sheet: "明细", ref: "A1:C4" }, "zh-CN");
  assert(
    JSON.stringify(withFmt.dateOrders) === '{"0":"dm"}' && withFmt.grid[1]?.[0] === "5/1/2026",
    `读源探测：d/m/yyyy 格式列回报 dm 口径（${JSON.stringify(withFmt.dateOrders)}）、日期格仍换显示文本（${String(withFmt.grid[1]?.[0])}）——应用内刷新的 Z5 主修来源`,
  );
  const noFmt = readPivotSourceGrid(mkFakeWb(null, false, false) as never, { sheet: "明细", ref: "A1:C4" }, "zh-CN");
  assert(
    JSON.stringify(noFmt.dateOrders) === "{}",
    `读源探测：无格式 / 非日期列不回报口径（${JSON.stringify(noFmt.dateOrders)}）——Y2 无格式序列数保底不受影响`,
  );
  const mkE1Def = (ref = "A1:C4"): PivotSessionDef => ({
    spec: baseSpec({
      source: { sheet: "明细", ref },
      host: { sheet: "透视", cell: "A3" },
      filters: ["日期"],
      rows: ["区域"],
      cols: [],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
      filterSelections: { 日期: "2026-01-05" },
    }),
    header: [],
    headerRows: 1,
    rows: 4,
    cols: 2,
  });
  const e1b = computeRefreshedPivot(mkE1Def(), withFmt.grid, { lang: "zh-CN", dateOrders: withFmt.dateOrders });
  const e1bRow = e1b.computed.rows.map((r) => [r.label, r.values[0]]);
  assert(
    e1b.spec.filterSelections?.["日期"] === "2026-01-05" && e1b.computed.grandTotal.values[0] === 100 && JSON.stringify(e1bRow) === JSON.stringify([["东区", 100]]),
    `Z5 E1b（Node）：d/m/yyyy 小表读回 ISO 选中项 → 刷新 东区 100 / 总计 100（实际 ${JSON.stringify({ sel: e1b.spec.filterSelections?.["日期"], rows: e1bRow, total: e1b.computed.grandTotal.values[0] })}）——缺省 md 会总计 0 + 残留`,
  );
  const withMirror = readPivotSourceGrid(mkFakeWb("d/m/yyyy", true, true) as never, { sheet: "明细", ref: "A1:C5" }, "zh-CN");
  const e1a = computeRefreshedPivot(mkE1Def("A1:C5"), withMirror.grid, { lang: "zh-CN", dateOrders: withMirror.dateOrders });
  const e1aRow = e1a.computed.rows.map((r) => [r.label, r.values[0]]);
  assert(
    e1a.computed.grandTotal.values[0] === 100 && JSON.stringify(e1aRow) === JSON.stringify([["东区", 100]]),
    `Z5 E1a（Node）：同上 + 镜像行 1/5/2026（dm = 5 月 1 日，南区 999）→ 刷新仍 东区 100 / 总计 100（实际 ${JSON.stringify({ rows: e1aRow, total: e1a.computed.grandTotal.values[0] })}）——缺省 md 静默取到镜像行`,
  );

  // ---- G) G-3 真钉：带小数序列数的日期时间列走 attachCreatedPivots 真链路（终验 M3f 应当变红） ----
  // 1 月 5 日两个时刻（10:30 / 14:00）+ 1 月 6 日 09:00——快照 cellData 放小数序列数 + hh:mm 格式，
  // 会话网格用 ISO 时间戳渲染（真实应用里静态区来自读源标签，这里同构）。
  resetPivotDefsForTests();
  const dtStamps = ["2026-01-05T10:30:00", "2026-01-05T14:00:00", "2026-01-06T09:00:00"];
  const dtSerials = [serialOf(2026, 1, 5) + 10.5 / 24, serialOf(2026, 1, 5) + 14 / 24, serialOf(2026, 1, 6) + 9 / 24];
  const dtIsoGrid: PivotGrid = [["时间", "销售额"], [dtStamps[0], 120], [dtStamps[1], 200], [dtStamps[2], 50]];
  const mkDtSnapshot = (render: ReturnType<typeof renderPivotFromGrid>["render"]) => ({
    sheets: [
      {
        id: "s1",
        name: "明细",
        cellData: Object.fromEntries(
          [["时间", "销售额"], ...dtSerials.map((s, i) => [s, 120 + (i === 1 ? 80 : i === 2 ? -70 : 0)])].map((row, r) => [
            String(r),
            Object.fromEntries((row as unknown[]).map((v, c) => [String(c), c === 0 && r > 0 ? { v, s: "stDT" } : { v }])),
          ]),
        ),
      },
      {
        id: "s2",
        name: "透视",
        cellData: (() => {
          const host: Record<string, Record<string, { v: unknown }>> = {};
          const anchor = { row: 2, col: 0 };
          for (const cell of render.cells) {
            const rowKey = String(anchor.row + cell.r);
            (host[rowKey] ??= {})[String(anchor.col + cell.c)] = { v: cell.v };
          }
          return host;
        })(),
      },
    ],
    styles: { stDT: { n: { pattern: "yyyy-mm-dd hh:mm" } } },
  });
  const mkDtZip = async (): Promise<ArrayBuffer> => {
    const zip = makeMinimalXlsx(["明细", "透视"]);
    return (await zip.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
  };
  const mkDtDef = (spec: PivotSpec, render: ReturnType<typeof renderPivotFromGrid>["render"]): PivotSessionDef => ({
    spec,
    header: pivotHeaderSignature(render),
    headerRows: render.headerRows,
    rows: render.rows,
    cols: render.cols,
  });
  // G-3a) 行字段：三个时刻是三个 <d> 共享项、location 覆盖静态区 5 行
  const dtRowSpec = baseSpec({
    source: { sheet: "明细", ref: "A1:B4" },
    host: { sheet: "透视", cell: "A3" },
    filters: [],
    rows: ["时间"],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
  });
  const dtRowRender = renderPivotFromGrid(dtRowSpec, dtIsoGrid, { lang: "zh-CN" }).render;
  const dtRowOut = await attachCreatedPivots({ ...mkDtSnapshot(dtRowRender), __pivotDefs: [mkDtDef(dtRowSpec, dtRowRender)] } as never, await mkDtZip(), {});
  const dtRowZip = await JSZip.loadAsync(dtRowOut);
  const g3aErrors = await checkPivotPackage(dtRowZip);
  assert(g3aErrors.length === 0, `G-3a：小数序列数（hh:mm 格式）行字段写出整包校验零错误${g3aErrors.length ? `（${g3aErrors.join("；")}）` : ""}`);
  const g3aCd = (await dtRowZip.file("xl/pivotCache/pivotCacheDefinition1.xml")?.async("string")) ?? "";
  assert(
    g3aCd.includes('<d v="2026-01-05T10:30:00"/>') && g3aCd.includes('<d v="2026-01-05T14:00:00"/>') && g3aCd.includes('<d v="2026-01-06T09:00:00"/>'),
    `G-3a：小数序列数换算保时刻——三个 <d> 共享项都在（${(g3aCd.match(/<sharedItems[^>]*>/) ?? [""])[0]}…）——按日截断会把 10:30/14:00 并成一个（Z3/M3f）`,
  );
  const g3aPt = (await dtRowZip.file("xl/pivotTables/pivotTable1.xml")?.async("string")) ?? "";
  assert(
    /ref="A3:B7"/.test(g3aPt),
    `G-3a：location 覆盖静态区 5 行（${(g3aPt.match(/<location[^>]*\/>/) ?? ["缺 pivotTable 部件"])[0]}）——并值少一行时这里红`,
  );
  // G-3b) 页字段：选中 10:30 → 定义必须写出且 @item 指到它的 <d>（截断时共享项里没有 10:30，整个定义被丢弃）
  const dtPageSpec = baseSpec({
    source: { sheet: "明细", ref: "A1:B4" },
    host: { sheet: "透视", cell: "A3" },
    filters: ["时间"],
    rows: [],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
    filterSelections: { 时间: "2026-01-05 10:30" },
  });
  const dtPageRender = renderPivotFromGrid(dtPageSpec, dtIsoGrid, { lang: "zh-CN" }).render;
  const dtPageOut = await attachCreatedPivots({ ...mkDtSnapshot(dtPageRender), __pivotDefs: [mkDtDef(dtPageSpec, dtPageRender)] } as never, await mkDtZip(), {});
  const dtPageZip = await JSZip.loadAsync(dtPageOut);
  const g3bPt = (await dtPageZip.file("xl/pivotTables/pivotTable1.xml")?.async("string")) ?? "";
  assert(
    g3bPt.includes('<pageField fld="0" item="0"/>'),
    `G-3b：页字段选中 2026-01-05 10:30 → 定义写出且 @item=0 指到它的 <d>（${(g3bPt.match(/<pageField[^>]*\/>/) ?? ["定义被丢弃/无 pageField"])[0]}）——按日截断时选中项不在共享项里，整个定义被丢（M3f）`,
  );
  resetPivotDefsForTests();
}


// ---------- 补修⑤（终验 §16）：G-4 三条接线钉 + Z7 保存链路 location 全链路 ----------
// G-4（终验 §16.2，M4a/M4b/M4c 在补修④上存活）：refreshPivot 两分支与 applyPivotRespec 的
// 「读源 → 递口径」三行接线没有回归钉——readGrid 注入口按设计回空口径，测试递不进去。
// 补修⑤让注入口能显式回 { grid, dateOrders }（normalizeGridRead 归一；裸网格仍视为不带），
// 导入分支用带 d/m/yyyy 格式列的假工作簿走真实读源探测。三条钉走真实调用链：
// 拿掉任一处接线（M4b / M4c / M4a），这里必须红。
// Z7（终验 §16.3）：保存链路重算 location 的两处 renderPivotFromGrid 带上 typed 网格的
// dateOrders——d/m 无证据列做页字段时，显示文本选中项按缺省 m/d 读一行都对不上，
// location 比静态区少一行（A3:B4 对 A3:B5，WPS 打开弹「替换目标单元格内容」确认框）。
// s15 E1b 的 location 断言产品化：走 attachCreatedPivots 全链路（快照 serial+样式 → typed 网格 → XML）。

async function testPv2Fix5WiringPins(): Promise<void> {
  console.log("== 补修⑤: G-4 接线钉（refreshPivot 两分支 / applyPivotRespec）+ Z7 location 全链路 ==");
  const serialOf = (y: number, m: number, d: number): number => Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000);
  const dmyDisp = (serial: number): string => {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Math.round(serial * 86400000) / 86400000) * 86400000);
    return `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${d.getUTCFullYear()}`;
  };
  // d/m 无证据小表（s15 E1b 同款）：5/1、5/2、5/3 月的 5 日各一行，日都不超过 12，列里无 >12 证据
  const dmLabelGrid: PivotGrid = [["日期", "区域", "销售额"], ["5/1/2026", "东区", 100], ["5/2/2026", "东区", 200], ["5/3/2026", "西区", 300]];
  const mkDmSerialRows = (): unknown[][] => [
    ["日期", "区域", "销售额"],
    [serialOf(2026, 1, 5), "东区", 100],
    [serialOf(2026, 2, 5), "东区", 200],
    [serialOf(2026, 3, 5), "西区", 300],
  ];
  const mkDmSourceSheet = () => ({
    getSheetName: () => "明细",
    getRange: (r: number, c: number, h: number, w: number) => {
      const rows = mkDmSerialRows();
      return {
        getValues: () => rows.slice(r, r + h).map((row) => row.slice(c, c + w)),
        getDisplayValues: () =>
          rows.slice(r, r + h).map((row) =>
            row.slice(c, c + w).map((v, i) => (c + i === 0 && typeof v === "number" ? dmyDisp(v as number) : v === null ? "" : String(v))),
          ),
        getNumberFormat: () => (c === 0 ? "d/m/yyyy" : "General"),
      };
    },
  });
  /** 宿主表桩：writePivotRenderToSheet 的 setValues 矩阵全部捕获，断言写进静态区的值 */
  const mkHostCapture = () => {
    const written: unknown[][][] = [];
    const sheet = () => ({
      getSheetName: () => "透视",
      getSheetId: () => "sh-host5",
      getRange: () => ({
        setValues: (m: unknown[][]) => { written.push(m); },
        getValues: () => [] as unknown[][],
        getNumberFormat: () => "General",
      }),
      setColumnWidth: () => {},
    });
    return {
      written,
      wb: {
        getId: () => "unit-fix5",
        getSheetBySheetId: (id: string) => (id === "sh-host5" ? sheet() : null),
        getSheetByName: (name: string) => (name === "透视" ? sheet() : name === "明细" ? mkDmSourceSheet() : null),
      },
    };
  };
  // writePivotRenderToSheet 写的是 { v, t?, s? } 单元格对象，取值要比对 .v
  const cellV = (x: unknown): unknown => (x !== null && x !== undefined && typeof x === "object" && "v" in (x as Record<string, unknown>) ? (x as Record<string, unknown>).v : x);
  const hasRow = (written: unknown[][][], a: string, b: number): boolean =>
    written.some((m) => m.some((row) => cellV(row[0]) === a && cellV(row[1]) === b));
  const mkDef5 = (): PivotSessionDef => ({
    spec: baseSpec({
      source: { sheet: "明细", ref: "A1:C4" },
      host: { sheet: "透视", cell: "A3" },
      filters: ["日期"],
      rows: ["区域"],
      cols: [],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
      filterSelections: { 日期: "2026-01-05" },
    }),
    header: [],
    headerRows: 1,
    rows: 4,
    cols: 2,
  });

  // ---- H) G-4 会话分支接线钉（M4b 应当变红）：refreshPivot 的 readGrid 注入口带回口径 ----
  resetPivotDefsForTests();
  {
    const cap = mkHostCapture();
    registerPivotDef("unit-fix5", mkDef5());
    const r = await refreshPivot({
      workbook: cap.wb,
      unitId: "unit-fix5",
      lang: "zh-CN",
      readGrid: () => ({ grid: dmLabelGrid, dateOrders: { 0: "dm" } }),
    });
    assert(
      r.ok && r.refreshed[0]?.rows === 3 && hasRow(cap.written, "东区", 100) && hasRow(cap.written, "总计", 100),
      `G-4 会话分支（M4b）：refreshPivot 读源注入口带回 dm 口径 → ISO 选中项筛出 东区 100 / 总计 100 写进静态区（实际 ok=${r.ok} rows=${r.refreshed[0]?.rows}）——拿掉这条接线（computeRefreshedPivot 不带口径）死选中被清洗，这里红`,
    );
  }
  {
    // 对照：注入口回裸网格（不带口径）＝真实读源拿不到格式时的原行为——缺省 md，死选中按 J6 清洗
    const cap = mkHostCapture();
    registerPivotDef("unit-fix5", mkDef5());
    const r = await refreshPivot({ workbook: cap.wb, unitId: "unit-fix5", lang: "zh-CN", readGrid: () => dmLabelGrid });
    assert(
      r.ok && r.refreshed[0]?.rows === 4,
      `G-4 对照：readGrid 回裸网格（normalizeGridRead 视为不带口径）→ 缺省 md、死选中清洗回 (全部)，全表 4 行（实际 ok=${r.ok} rows=${r.refreshed[0]?.rows}）——注入口兼容裸网格的旧形状`,
    );
  }

  // ---- I) G-4 改档应用接线钉（M4c 应当变红）：applyPivotRespec 的注入口带回口径 ----
  resetPivotDefsForTests();
  {
    const cap = mkHostCapture();
    registerPivotDef("unit-fix5", mkDef5());
    const r = await applyPivotRespec({
      workbook: cap.wb,
      unitId: "unit-fix5",
      name: mkDef5().spec.name,
      nextSpec: mkDef5().spec,
      lang: "zh-CN",
      readGrid: () => ({ grid: dmLabelGrid, dateOrders: { 0: "dm" } }),
    });
    assert(
      r.ok && r.rows === 3 && hasRow(cap.written, "东区", 100) && hasRow(cap.written, "总计", 100),
      `G-4 改档应用（M4c）：applyPivotRespec 读源注入口带回 dm 口径 → 应用后 东区 100 / 总计 100（实际 ok=${r.ok} rows=${r.rows}）——拿掉这条接线这里红`,
    );
  }

  // ---- J) G-4 导入分支接线钉（M4a 应当变红）：真实读源探测经假工作簿回报口径 ----
  // 导入表部件的缓存共享项是 ISO（SheetPi 重载后读到的形状），当前工作簿源列是 d/m/yyyy 显示文本：
  // 判定表过 → 选中项解析成 ISO → 读源探测回 dm → 筛出 东区 100。M4a（导入分支 render 不带口径）下
  // 选中项按缺省 md 读不到行、被清洗回 (全部) → 全表 4 行 / 总计 600，这里红。
  resetPivotDefsForTests();
  {
    const impCacheXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" saveData="0" refreshOnLoad="1"><cacheSource type="worksheet"><worksheetSource ref="A1:C4" sheet="明细"/></cacheSource><cacheFields count="3"><cacheField name="日期" numFmtId="14"><sharedItems containsSemiMixedTypes="0" containsNonDate="0" containsDate="1" containsString="0" minDate="2026-01-05T00:00:00" maxDate="2026-02-05T00:00:00" count="2"><d v="2026-01-05T00:00:00"/><d v="2026-02-05T00:00:00"/></sharedItems></cacheField><cacheField name="区域" numFmtId="0"><sharedItems count="1"><s v="东区"/></sharedItems></cacheField><cacheField name="销售额" numFmtId="0"><sharedItems containsNumber="1" count="0"/></cacheField></cacheFields></pivotCacheDefinition>`;
    const impTableXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" name="PivotTable1" cacheId="1" dataCaption="值" rowGrandTotals="1" colGrandTotals="1"><location ref="A3:B5" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"/><pivotFields count="3"><pivotField axis="axisPage" showAll="0"><items count="1"><item t="default"/></items></pivotField><pivotField axis="axisRow" showAll="0"><items count="1"><item t="default"/></items></pivotField><pivotField dataField="1" showAll="0"/></pivotFields><rowFields count="1"><field x="1"/></rowFields><colItems count="1"><i/></colItems><dataFields count="1"><dataField name="求和项:销售额" fld="2" subtotal="sum"/></dataFields><pageFields count="1"><pageField fld="0" item="0"/></pageFields></pivotTableDefinition>`;
    const cap = mkHostCapture();
    const r = await refreshPivot({
      workbook: cap.wb,
      unitId: "unit-fix5",
      lang: "zh-CN",
      importedRaw: makeMinimalPivotRaw({ cacheXml: impCacheXml, tableXml: impTableXml }),
    });
    assert(
      r.ok && r.refreshed[0]?.rows === 3 && hasRow(cap.written, "东区", 100) && hasRow(cap.written, "总计", 100),
      `G-4 导入分支（M4a）：导入表选中 ISO 2026-01-05、d/m/yyyy 源列探测回 dm → 刷新 东区 100 / 总计 100 写进静态区（实际 ok=${r.ok} rows=${r.refreshed[0]?.rows} unsupported=${JSON.stringify(r.unsupported)}）——拿掉导入分支的口径递交这里红`,
    );
  }

  // ---- K) Z7 全链路：d/m 页字段快照走 attachCreatedPivots，location 必须覆盖静态区 ----
  // 静态区按应用内真实形状（读源显示文本网格 + dm 口径）＝ 表头 + 东区 100 + 总计 100，A3:B5；
  // 快照源列是 serial + d/m/yyyy 样式（typedSnapshotGrid 换 ISO 并回报 dm）。保存时重算不带口径
  // （Z7/M-补修⑤前）选中项按 md 读 → 一行都对不上 → location 退成 A3:B4，这里红。
  {
    const specZ7 = baseSpec({
      source: { sheet: "明细", ref: "A1:C4" },
      host: { sheet: "透视", cell: "A3" },
      filters: ["日期"],
      rows: ["区域"],
      cols: [],
      values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
      filterSelections: { 日期: "5/1/2026" },
    });
    const staticRender = renderPivotFromGrid(specZ7, dmLabelGrid, { lang: "zh-CN", dateOrders: { 0: "dm" } }).render;
    assert(
      staticRender.rows === 3,
      `Z7 前置：应用内静态区（dm 口径）＝ 表头 + 东区 100 + 总计 100 共 3 行（实际 ${staticRender.rows} 行）`,
    );
    const mkZ7Snapshot = (render: ReturnType<typeof renderPivotFromGrid>["render"]) => ({
      sheets: [
        {
          id: "s1",
          name: "明细",
          cellData: Object.fromEntries(
            mkDmSerialRows().map((row, r) => [
              String(r),
              Object.fromEntries((row as unknown[]).map((v, c) => [String(c), c === 0 && r > 0 ? { v, s: "stDM" } : { v }])),
            ]),
          ),
        },
        {
          id: "s2",
          name: "透视",
          cellData: (() => {
            const host: Record<string, Record<string, { v: unknown }>> = {};
            const anchor = { row: 2, col: 0 };
            for (const cell of render.cells) {
              const rowKey = String(anchor.row + cell.r);
              (host[rowKey] ??= {})[String(anchor.col + cell.c)] = { v: cell.v };
            }
            return host;
          })(),
        },
      ],
      styles: { stDM: { n: { pattern: "d/m/yyyy" } } },
    });
    const mkZ7Def = (render: ReturnType<typeof renderPivotFromGrid>["render"]): PivotSessionDef => ({
      spec: specZ7,
      header: pivotHeaderSignature(render),
      headerRows: render.headerRows,
      rows: render.rows,
      cols: render.cols,
    });
    const zipZ7 = makeMinimalXlsx(["明细", "透视"]);
    const bufZ7 = (await zipZ7.generateAsync({ type: "arraybuffer" })) as ArrayBuffer;
    const outZ7 = await attachCreatedPivots(
      { ...mkZ7Snapshot(staticRender), __pivotDefs: [mkZ7Def(staticRender)] } as never,
      bufZ7,
      {},
    );
    const z7Zip = await JSZip.loadAsync(outZ7);
    const z7Errors = await checkPivotPackage(z7Zip);
    assert(z7Errors.length === 0, `Z7：d/m 页字段表写出整包校验零错误${z7Errors.length ? `（${z7Errors.join("；")}）` : ""}`);
    const z7Pt = (await z7Zip.file("xl/pivotTables/pivotTable1.xml")?.async("string")) ?? "";
    const z7Loc = (z7Pt.match(/<location ref="([^"]*)"/) ?? ["", ""])[1];
    assert(
      z7Loc === "A3:B5",
      `Z7（s15 E1b 产品化）：保存链路重算 location 带列口径 → 覆盖静态区 A3:B5（实际 ${z7Loc || "缺 location"}）——不带口径时选中项按 md 读一行都对不上，location 退成 A3:B4，WPS 打开弹替换确认框`,
    );
    assert(
      z7Pt.includes('<pageField fld="0" item="0"/>'),
      `Z7 同件：页字段选中 5/1/2026（dm = 1 月 5 日）→ @item=0 指到它的共享项（${(z7Pt.match(/<pageField[^>]*\/>/) ?? ["无 pageField"])[0]}）`,
    );
    resetPivotDefsForTests();
  }
}


// ---------- Y8（验收 2026-12-17 补修）：XML 字段空间三段式的回归用例 ----------
// 验收变异 M2（cacheDefinition 的 appendedIdx 去掉 + calcFields.length）与 M3（pivotTable 的
// axisIdx 改回 sharedItems.length + ord）在产品四套与自检器下全绿——此处按验收探针 B 的
// 12 格矩阵（计算字段 0/1/2 × 分组 无/行数值/列日期/行+列）+ 全叠加变体钉住：
// fieldGroup@par/@base、rowFields/colFields 的 x、dataField@fld、cacheFields/pivotFields count、
// pageField@fld/@item、整包校验。

async function testPv27Pv28FieldSpace(): Promise<void> {
  console.log("== Y8: 字段空间三段式（计算字段 × 分组的 12 格矩阵 + 全叠加） ==");
  const fsGrid: PivotGrid = [
    ["季度", "区域", "销售额", "数量", "日期"],
    ["Q1", "东区", 30, 1, "2026-01-05"],
    ["Q1", "东区", 79, 2, "2026-01-20"],
    ["Q2", "东区", 120, 3, "2026-02-11"],
    ["Q2", "西区", 45, 1, "2026-02-25"],
    ["Q3", "西区", 200, 4, "2026-03-02"],
    ["Q3", "南区", 15, 5, "2026-03-18"],
    ["Q4", "南区", 160, 2, "2026-04-07"],
    ["Q4", "北区", 98, 3, "2026-04-22"],
    ["Q1", "北区", 260, 6, "2026-05-09"],
  ];
  const SRC = 5; // 源字段数；计算字段追加在 5+序，分组追加字段在 5+计算字段数+序
  const srcIdxOf = (name: string): number => ["季度", "区域", "销售额", "数量", "日期"].indexOf(name);
  const fsBase = (over: Partial<PivotSpec>): PivotSpec => ({
    name: "P",
    source: { sheet: "明细", ref: "A1:E10" },
    host: { sheet: "透视", cell: "A1" },
    filters: [],
    rows: ["区域"],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
    layout: "compact",
    rowSubtotals: true,
    rowGrandTotals: true,
    colGrandTotals: true,
    ...over,
  });
  const CALC_ALL = [
    { name: "提成", formula: "销售额*0.1" },
    { name: "提成2", formula: "提成+数量" },
  ];

  let cells = 0;
  for (let c = 0; c <= 2; c++) {
    for (const g of ["none", "rowNum", "colDate", "both"] as const) {
      const calc = CALC_ALL.slice(0, c);
      const grouping: NonNullable<PivotSpec["grouping"]> = [
        ...(g === "rowNum" || g === "both" ? [{ field: "销售额", kind: "numeric" as const, start: 0, end: 200, interval: 100 }] : []),
        ...(g === "colDate" || g === "both" ? [{ field: "日期", kind: "date" as const, by: "months" as const }] : []),
      ];
      const spec = fsBase({
        filters: ["季度"],
        filterSelections: { 季度: "Q1" },
        rows: g === "rowNum" || g === "both" ? ["区域", "销售额"] : ["区域"],
        cols: g === "colDate" || g === "both" ? ["日期"] : [],
        values: [
          ...(c > 0 ? [{ field: "提成", agg: "sum" as const, caption: "求和项:提成" }] : []),
          { field: "销售额", agg: "sum" as const, caption: "求和项:销售额" },
          ...(c > 1 ? [{ field: "提成2", agg: "avg" as const, caption: "平均值项:提成2" }] : []),
        ],
        ...(c ? { calcFields: calc } : {}),
        ...(grouping.length ? { grouping } : {}),
      });
      const label = `Y8 c${c}-${g}`;
      const zip = makeMinimalXlsx(["明细", "透视"]);
      const res = await attachPivotPackage(zip, spec, fsGrid);
      const cd = res.parts.cacheDefinitionXml;
      const pt = res.parts.pivotTableXml;
      const total = SRC + c + grouping.length;
      assert(cd.includes(`<cacheFields count="${total}">`), `${label}：cacheFields count=${total}（源+计算+分组追加）`);
      assert(pt.includes(`<pivotFields count="${total}">`), `${label}：pivotFields count=${total}`);
      assert(pt.includes(`<pageField fld="0" item="0"/>`), `${label}：pageField fld=0 item=0（Q1）`);
      grouping.forEach((gf, ord) => {
        const appended = SRC + c + ord;
        const fieldIdx = srcIdxOf(gf.field);
        assert(cd.includes(`<fieldGroup par="${appended}" base="${fieldIdx}">`), `${label}：fieldGroup par=${appended}（源${SRC}+计算${c}+序${ord}）base=${fieldIdx}`);
        assert(cd.includes(`<cacheField name="${gf.field}2" `), `${label}：追加字段 ${gf.field}2 在位（下标 ${appended}）`);
        const isRow = spec.rows.includes(gf.field);
        const axisXml = (pt.match(isRow ? /<rowFields[^>]*>[\s\S]*?<\/rowFields>/ : /<colFields[^>]*>[\s\S]*?<\/colFields>/) ?? [""])[0];
        assert(axisXml.includes(`<field x="${appended}"/>`), `${label}：${isRow ? "rowFields" : "colFields"} x 指追加轴字段 ${appended}（${axisXml.slice(0, 60)}…）`);
        const axisFieldXml = pt.includes(`<pivotField axis="${isRow ? "axisRow" : "axisCol"}" showAll="0"><items count=`);
        assert(axisFieldXml, `${label}：追加 pivotField 在 ${isRow ? "axisRow" : "axisCol"} 上带 items`);
      });
      for (const v of spec.values) {
        const fld = v.field === "提成" ? SRC : v.field === "提成2" ? SRC + 1 : srcIdxOf(v.field);
        assert(pt.includes(`<dataField name="${v.caption}" fld="${fld}"`), `${label}：${v.caption} fld=${fld}`);
      }
      const errors = await checkPivotPackage(zip);
      assert(errors.length === 0, `${label}：整包校验零错误${errors.length ? `（${errors.join("；")}）` : ""}`);
      cells++;
    }
  }
  assert(cells === 12, `Y8：12 格矩阵全跑（实际 ${cells}）`);

  // 全叠加：筛选 + 计算字段 + 日期分组（列轴）+ 多值字段（colFields 的 -2 占位）
  const allIn = fsBase({
    filters: ["季度"],
    filterSelections: { 季度: "Q1" },
    calcFields: [{ name: "提成", formula: "销售额*0.1" }],
    grouping: [{ field: "日期", kind: "date", by: "months" }],
    rows: ["区域"],
    cols: ["日期"],
    values: [
      { field: "提成", agg: "sum", caption: "求和项:提成" },
      { field: "销售额", agg: "count", caption: "计数项:销售额" },
    ],
  });
  const allZip = makeMinimalXlsx(["明细", "透视"]);
  const allRes = await attachPivotPackage(allZip, allIn, fsGrid);
  const allCd = allRes.parts.cacheDefinitionXml;
  const allPt = allRes.parts.pivotTableXml;
  assert(allCd.includes(`<cacheFields count="7">`) && allPt.includes(`<pivotFields count="7">`), "Y8 all-in：源5+计算1+分组1 ⇒ count=7");
  assert(allCd.includes(`<fieldGroup par="6" base="4">`), "Y8 all-in：fieldGroup par=6（5+1+0）base=4（日期）");
  const allCol = (allPt.match(/<colFields[^>]*>[\s\S]*?<\/colFields>/) ?? [""])[0];
  assert(allCol.includes(`<field x="6"/>`) && allCol.includes(`<field x="-2"/>`), `Y8 all-in：colFields 指追加字段 6 + 值占位 -2（${allCol}）`);
  assert(allPt.includes(`<dataField name="求和项:提成" fld="5"`) && allPt.includes(`<dataField name="计数项:销售额" fld="2"`), "Y8 all-in：dataField fld=5（计算）/2（源）");
  assert((await checkPivotPackage(allZip)).length === 0, "Y8 all-in：整包校验零错误");
}

/* ==================== ① 数值列误判修复（2026-12-18，demo-sales 主人反馈） ====================
 * 根因：FRange.getValues() 在本应用里读的是 numfmt 拦截器替换过的**显示值**——「销售额」列
 * （#,##0.00 千分位格式）读回来是 "57,027.00" 文本，能力校验按 typeof number 判型整列判成
 * 文本，值区只给计数。修复：读源优先 getCellDatas() 原始值（数字就是数字）；getValues 兜底
 * 路径（测试桩等拿不到 getCellDatas 的环境）对文本形状的金额按 normalizeNumericText 剥离
 * 千分位/货币/百分号再解析；日期格换显示文本的既有契约不变。
 * ========================================================================= */

/** 假工作簿桩（① 专用）：raws = getCellDatas 的原始格；vals = getValues 的显示值（可给格式化文本） */
function mkNumfmtWb(opts: { raws: unknown[][]; vals?: unknown[][]; disp?: unknown[][]; fmt?: (r: number, c: number) => string | null }) {
  const h = opts.raws.length;
  const w = opts.raws[0]?.length ?? 0;
  return {
    getSheetByName: (name: string) =>
      name === "明细"
        ? {
            getSheetName: () => "明细",
            getRange: (r: number, c: number, hh: number, ww: number) => ({
              getCellDatas: () => opts.raws.slice(r, r + hh).map((row) => row.slice(c, c + ww)),
              getValues: () => (opts.vals ?? opts.raws).slice(r, r + hh).map((row) => row.slice(c, c + ww)),
              getDisplayValues: () => (opts.disp ?? opts.raws).slice(r, r + hh).map((row) => row.slice(c, c + ww).map((v) => (v === null ? "" : String(v)))),
              getNumberFormat: () => opts.fmt?.(r, c) ?? "General",
            }),
          }
        : null,
  };
}

/** wide50 防线②：浮点尾数格（0.7999999999999999）显示成 "0.8" 时不得被日期形状抢成文本——
 *  修复前 "0.8" 命中「0月8日」形状、数值格换显示文本串，聚合整列少加（完成率 25.55→14.55）。 */
function testFloatArtifactDisplayGuard(): void {
  console.log("== wide50 防线②：浮点尾数显示文本不再被日期形状误抢 ==");
  const ART1 = 0.7999999999999999;
  const ART2 = 0.8999999999999999;
  const raws: unknown[][] = [
    ["区域", "季度", "销售额", "完成率"],
    ["东区", "Q1", 100, ART1],
    ["东区", "Q2", 200, ART2],
    ["华南", "Q1", 300, ART1],
    ["华南", "Q2", 400, ART2],
  ];
  const disp: unknown[][] = [
    ["区域", "季度", "销售额", "完成率"],
    ["东区", "Q1", "100", "0.8"],
    ["东区", "Q2", "200", "0.9"],
    ["华南", "Q1", "300", "0.8"],
    ["华南", "Q2", "400", "0.9"],
  ];
  const wb = mkNumfmtWb({ raws, disp }) as never;
  const src = readPivotSourceGrid(wb, { sheet: "明细", ref: "A1:D5" }, "zh-CN");
  assert(
    src.grid[1]?.[3] === ART1 && src.grid[2]?.[3] === ART2,
    `读源：浮点尾数格保持原始数字（${JSON.stringify([src.grid[1]?.[3], src.grid[2]?.[3]])}），不再被 "0.8"/"0.9" 日期形状抢成文本`,
  );
  // 聚合闭合：完成率总和 = 2×(ART1+ART2)，修复前被换成文本只加到一半
  const spec = baseSpec({
    source: { sheet: "明细", ref: "A1:D5" },
    filters: [],
    rows: ["区域"],
    cols: [],
    values: [
      { field: "销售额", agg: "sum", caption: "求和项:销售额" },
      { field: "完成率", agg: "sum", caption: "求和项:完成率" },
    ],
  });
  const out = computePivot(spec, src.grid, { lang: "zh-CN" });
  const expected = ART1 * 2 + ART2 * 2;
  const rateTotal = out.grandTotal?.values?.[1];
  assert(
    typeof rateTotal === "number" && Math.abs(rateTotal - expected) < 1e-9,
    `聚合：完成率总计 ${rateTotal} ≈ ${expected}（修复前会丢到 ${(ART1 + ART2).toFixed(2)}）`,
  );
  // 真日期显示仍然换显示文本（y.m.d 形状 + 数值不等）
  const raws2: unknown[][] = [["日期", "销售额"], [45009, 100]];
  const disp2: unknown[][] = [["日期", "销售额"], ["2023/3/14", "100"]];
  const wb2 = mkNumfmtWb({ raws: raws2, disp: disp2 }) as never;
  const src2 = readPivotSourceGrid(wb2, { sheet: "明细", ref: "A1:B2" }, "zh-CN");
  assert(
    src2.grid[1]?.[0] === "2023/3/14",
    `真日期显示仍换显示文本（${JSON.stringify(src2.grid[1]?.[0])}）`,
  );
}

function testNumericColumnReadFix(): void {
  console.log("== ① 数值列误判修复：读源用原始值判型 ==");
  // 场景 1（主人文件形状）：销售额列 64 格原始数字 + #,##0.00 显示格式——getValues 给 "57,027.00"
  // 显示文本、getCellDatas 给原始数字；修复前整列文本 → 值区只给计数；修复后保持数字、sum 可用。
  const raws: unknown[][] = [
    ["订单编号", "区域", "销售额", "完成率"],
    ["SO-1", "东区", 57027, 0.85],
    ["SO-2", "华南", 55322, 0.62],
    ["SO-3", "西北", 54399, 1.07],
  ];
  const vals: unknown[][] = [
    ["订单编号", "区域", "销售额", "完成率"],
    ["SO-1", "东区", "57,027.00", "85.0%"],
    ["SO-2", "华南", "55,322.00", "62.0%"],
    ["SO-3", "西北", "54,399.00", "107.0%"],
  ];
  const disp = vals;
  const fmt = (r: number, c: number): string | null => (r > 0 && c === 2 ? "#,##0.00" : r > 0 && c === 3 ? "0.0%" : null);
  const wb = mkNumfmtWb({ raws, vals, disp, fmt }) as never;
  const src = readPivotSourceGrid(wb, { sheet: "明细", ref: "A1:D4" }, "zh-CN");
  assert(
    src.grid[1]?.[2] === 57027 && src.grid[2]?.[2] === 55322 && src.grid[3]?.[2] === 54399,
    `① 读源：千分位格式列保持原始数字（${JSON.stringify([src.grid[1]?.[2], src.grid[2]?.[2], src.grid[3]?.[2]])}），不再被显示文本 "57,027.00" 判成文本列`,
  );
  assert(
    src.grid[1]?.[3] === 0.85 && src.grid[2]?.[3] === 0.62,
    `① 读源：百分比格式列保持原始小数（${JSON.stringify([src.grid[1]?.[3], src.grid[2]?.[3]])}）`,
  );
  // 能力校验：sum 被允许（修复前 numericCells=0 → 只允许计数）
  const spec1 = baseSpec({
    source: { sheet: "明细", ref: "A1:D4" },
    filters: [],
    rows: ["区域"],
    cols: [],
    values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }],
  });
  const caps1 = pivotValueFieldCapabilities(spec1, src.grid, { lang: "zh-CN" });
  assert(
    caps1[0]?.numericField === true && caps1[0]?.allowed === true && caps1[0]?.numericCells === 3,
    `① 能力校验：千分位列 numericCells=3、sum 允许（${JSON.stringify(caps1[0])}）`,
  );
  const computed1 = computePivot(spec1, src.grid, { lang: "zh-CN" });
  assert(
    computed1.grandTotal.values[0] === 166748,
    `① 求和：总计 57,027+55,322+54,399 = 166748（实际 ${String(computed1.grandTotal.values[0])}）`,
  );

  // 场景 2（兜底路径）：拿不到 getCellDatas（老桩/嵌入环境）时，getValues 的格式化文本
  // "57,027.00" / "¥1,234.5" 剥离千分位/货币解析成数；纯文本列不误转。
  const wbNoRaws = {
    getSheetByName: (name: string) =>
      name === "明细"
        ? {
            getSheetName: () => "明细",
            getRange: (r: number, c: number, hh: number, ww: number) => ({
              getValues: () => [
                ["区域", "金额", "备注"],
                ["东区", "57,027.00", "甲"],
                ["华南", "¥1,234.5", "乙"],
                ["西北", "85%", "丙"],
                ["华北", "1,234", "丁"],
              ].slice(r, r + hh).map((row) => row.slice(c, c + ww)),
              getDisplayValues: () => null,
            }),
          }
        : null,
  };
  const src2 = readPivotSourceGrid(wbNoRaws as never, { sheet: "明细", ref: "A1:C5" }, "zh-CN");
  assert(
    src2.grid[1]?.[1] === 57027 && src2.grid[2]?.[1] === 1234.5 && src2.grid[3]?.[1] === 0.85 && src2.grid[4]?.[1] === 1234,
    `① 兜底解析：无 getCellDatas 时格式化文本转数（${JSON.stringify([src2.grid[1]?.[1], src2.grid[2]?.[1], src2.grid[3]?.[1], src2.grid[4]?.[1]])}）——57,027.00 / ¥1,234.5 / 85% / 1,234`,
  );
  assert(
    src2.grid[1]?.[0] === "东区" && src2.grid[1]?.[2] === "甲" && src2.grid[4]?.[2] === "丁",
    "① 兜底解析：纯文本格保持文本（区域列、备注列不误转）",
  );

  // 场景 3（raws 在手）：用户存成文本的 "57,027.00" 保持文本（不偷偷转数）；混合列不因个别文本数字判数值
  const wbTextStored = mkNumfmtWb({
    raws: [
      ["区域", "金额"],
      ["东区", "57,027.00"],
      ["华南", "纯文本"],
      ["西北", 300],
    ],
    disp: [["区域", "金额"], ["东区", "57,027.00"], ["华南", "纯文本"], ["西北", "300"]],
  }) as never;
  const src3 = readPivotSourceGrid(wbTextStored, { sheet: "明细", ref: "A1:B4" }, "zh-CN");
  assert(
    src3.grid[1]?.[1] === "57,027.00" && src3.grid[2]?.[1] === "纯文本" && src3.grid[3]?.[1] === 300,
    `① 文本保留：原始值矩阵在手时文本格原样（${JSON.stringify([src3.grid[1]?.[1], src3.grid[2]?.[1], src3.grid[3]?.[1]])}）——引擎 ≥1 数值格才判数值列的口径不变`,
  );

  // 场景 4（既有契约不变）：日期格（yyyy-mm-dd 格式）的数字仍换显示文本当标签；typed 读源日期列转 ISO。
  const serial = Math.round((Date.UTC(2026, 0, 5) - Date.UTC(1899, 11, 30)) / 86400000);
  const wbDate = mkNumfmtWb({
    raws: [["日期", "金额"], [serial, 100], [serial + 1, 200]],
    vals: [["日期", "金额"], ["2026-01-05", "100.00"], ["2026-01-06", "200.00"]],
    disp: [["日期", "金额"], ["2026-01-05", "100.00"], ["2026-01-06", "200.00"]],
    fmt: (r: number, c: number): string | null => (r > 0 && c === 0 ? "yyyy-mm-dd" : r > 0 ? "#,##0.00" : null),
  }) as never;
  const src4 = readPivotSourceGrid(wbDate, { sheet: "明细", ref: "A1:B3" }, "zh-CN");
  assert(
    src4.grid[1]?.[0] === "2026-01-05" && src4.grid[1]?.[1] === 100,
    `① 日期契约：日期格仍换显示文本（${String(src4.grid[1]?.[0])}）、金额列保持数字（${String(src4.grid[1]?.[1])}）`,
  );
}

/* ==================== ② 动态刷新（2026-12-18）：目标收集 + names 名单刷新 ==================== */

async function testAutoRefreshTargetsAndNames(): Promise<void> {
  console.log("== ② 动态刷新：源表变更 → 目标收集 → refreshPivot 按名单重算 ==");
  // 目标收集（纯函数）：会话 def 按源表名对、导入表按名或 sheetId 对、名单去重保序
  const defs = [
    { spec: { name: "P1", source: { sheet: "明细A" } } },
    { spec: { name: "P2", source: { sheet: "明细B" } } },
    { spec: { name: "P3", source: { sheet: "明细A" } } },
    { spec: { name: "", source: { sheet: "明细A" } } },
  ];
  const imports = [
    { name: "P1", sourceSheet: "明细B", sourceSheetId: "" },      // 与会话 P1 重名：跳过（refreshPivot 同口径排除会话名）
    { name: "Imp1", sourceSheet: "明细A", sourceSheetId: "sid-a" },
    { name: "Imp2", sourceSheet: "别的表", sourceSheetId: "sid-b" },
  ];
  const t1 = collectAutoRefreshTargets("", "明细A", defs, imports);
  assert(
    JSON.stringify(t1.defNames) === JSON.stringify(["P1", "P3"]) && JSON.stringify(t1.importedNames) === JSON.stringify(["Imp1"]),
    `② 目标收集：明细A 变更 → 会话 P1/P3 + 导入 Imp1（实际 ${JSON.stringify(t1)}）`,
  );
  const t2 = collectAutoRefreshTargets("sid-b", "别的表改名了", defs, imports);
  assert(
    t2.defNames.length === 0 && JSON.stringify(t2.importedNames) === JSON.stringify(["Imp2"]),
    `② 目标收集：源表改名后导入表按 sheetId 跟随（实际 ${JSON.stringify(t2)}）`,
  );
  assert(
    PIVOT_AUTO_VALUE_MUTATION_RX.test("sheet.mutation.set-range-values") &&
      PIVOT_AUTO_VALUE_MUTATION_RX.test("sheet.mutation.move-rows") &&
      !PIVOT_AUTO_VALUE_MUTATION_RX.test("sheet.mutation.set-worksheet-col-width") &&
      !PIVOT_AUTO_VALUE_MUTATION_RX.test("sheet.mutation.set-range-style"),
    "② 白名单：设值/搬行列触发；列宽/样式不触发",
  );

  // names 名单刷新：两张会话表源不同，只刷名单里的那张；名单外导入表不上报 unsupported
  resetPivotDefsForTests();
  const specA2 = renderTestSpec({ name: "PivotTable1", source: { sheet: "明细A", ref: "A1:D6" }, host: { sheet: "透视A", cell: "A1" } });
  const specB2 = renderTestSpec({ name: "PivotTable2", source: { sheet: "明细B", ref: "A1:D6" }, host: { sheet: "透视B", cell: "A1" } });
  const gridA = renderGrid.map((r) => r.slice()) as PivotGrid;
  gridA[1][3] = 900;
  const gridB = renderGrid.map((r) => r.slice()) as PivotGrid;
  gridB[1][3] = 700;
  const writtenA: unknown[][][] = [];
  const writtenB: unknown[][][] = [];
  const mkHostSheetStub = (name: string, captured: unknown[][][]) => ({
    getSheetName: () => name,
    getSheetId: () => `sh-${name}`,
    getRange: () => ({
      setValues: (m: unknown[][]) => { captured.push(m); },
      getValues: () => [] as unknown[][],
      getNumberFormat: () => "General",
    }),
    setColumnWidth: () => {},
  });
  const mkSourceSheetStub = (grid: PivotGrid) => ({
    getSheetName: () => "x",
    getRange: (r: number, c: number, h: number, w: number) => ({
      getCellDatas: () => grid.slice(r, r + h).map((row) => row.slice(c, c + w)),
      getValues: () => grid.slice(r, r + h).map((row) => row.slice(c, c + w)),
      getDisplayValues: () => grid.slice(r, r + h).map((row) => row.slice(c, c + w).map((v) => (v === null ? "" : String(v)))),
      getNumberFormat: () => "General",
    }),
  });
  const wbStub = {
    getId: () => "unit-auto",
    getSheetBySheetId: (id: string) => (id === "sh-透视A" ? mkHostSheetStub("透视A", writtenA) : id === "sh-透视B" ? mkHostSheetStub("透视B", writtenB) : null),
    getSheetByName: (name: string) =>
      name === "透视A" ? mkHostSheetStub("透视A", writtenA)
        : name === "透视B" ? mkHostSheetStub("透视B", writtenB)
          : name === "明细A" ? mkSourceSheetStub(gridA)
            : name === "明细B" ? mkSourceSheetStub(gridB)
              : null,
  };
  const renderA2 = renderPivotFromGrid(specA2, renderGrid, zhOpts).render;
  const renderB2 = renderPivotFromGrid(specB2, renderGrid, zhOpts).render;
  registerPivotDef("unit-auto", { spec: specA2, header: pivotHeaderSignature(renderA2), headerRows: renderA2.headerRows, rows: renderA2.rows, cols: renderA2.cols, hostSheetId: "sh-透视A" });
  registerPivotDef("unit-auto", { spec: specB2, header: pivotHeaderSignature(renderB2), headerRows: renderB2.headerRows, rows: renderB2.rows, cols: renderB2.cols, hostSheetId: "sh-透视B" });
  const targets = collectAutoRefreshTargets("", "明细A", getPivotDefs("unit-auto"), []);
  const r2 = await refreshPivot({
    workbook: wbStub,
    unitId: "unit-auto",
    lang: "zh-CN",
    names: [...targets.defNames],
    importedNames: ["别的导入表"],
    importedRaw: null,
  });
  assert(
    r2.ok && r2.refreshed.length === 1 && r2.refreshed[0]?.name === "PivotTable1" &&
      writtenA.some((m) => m.flat().some((x) => (x as any)?.v === 900)) && !writtenB.length,
    `② names 刷新：只重算明细A 上的 PivotTable1（refreshed=${JSON.stringify(r2.refreshed.map((x) => x.name))}、B 表静态区未动）`,
  );
  assert(
    !r2.unsupported.some((u) => u.name === "别的导入表"),
    `② names 刷新：名单外的导入表不按 unsupported 上报（${JSON.stringify(r2.unsupported)}）`,
  );
  resetPivotDefsForTests();
}

/* ==================== 问题2 残留修复（2026-12-18 主人反馈）：包围盒清场 ==================== */

/** 持久网格桩：setValues 真写进 2D 字典（null 删格）、getValues 读回——模拟真实工作表的先清后写 */
function mkPersistentHost(name: string) {
  const cells = new Map<string, unknown>();
  const writes: { r: number; c: number; m: unknown[][] }[] = [];
  const sheet = {
    getSheetName: () => name,
    getSheetId: () => `sh-${name}`,
    getRange: (r: number, c: number, h: number, w: number) => ({
      setValues: (m: unknown[][]) => {
        writes.push({ r, c, m: m.map((row) => row.slice()) });
        for (let i = 0; i < h; i++) {
          for (let j = 0; j < w; j++) {
            const cell = m[i]?.[j];
            const key = `${r + i}:${c + j}`;
            let v: unknown = cell;
            if (cell !== null && typeof cell === "object" && "v" in (cell as Record<string, unknown>)) v = (cell as Record<string, unknown>).v;
            if (v === null || v === undefined || v === "") cells.delete(key);
            else cells.set(key, v);
          }
        }
      },
      getValues: () => Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, j) => cells.get(`${r + i}:${c + j}`) ?? null)),
      getNumberFormat: () => "General",
    }),
    setColumnWidth: () => {},
  };
  return { sheet, cells, writes };
}

/** wide50 防线测试桩：有界宿主表（默认 1000×20，越界 getRange 直接 throw，同真实 FRange 口径）。
 * _commandService 捕获扩容命令并真改列数（同真实命令效果），可断言命令 id 与参数。 */
function mkBoundedHost(name: string, cols0 = 20, rows0 = 1000) {
  let cols = cols0;
  let rows = rows0;
  const cells = new Map<string, unknown>();
  const growCalls: { id: string; params: Record<string, unknown> }[] = [];
  const ws = {
    getMaxColumns: () => cols,
    getMaxRows: () => rows,
    setColumnCount: (n: number) => { cols = n; },
    setRowCount: (n: number) => { rows = n; },
    getSheetId: () => `sh-${name}`,
    getRange: (r: number, c: number, h: number, w: number) => {
      if (c + w > cols) throw new RangeError(`Range is out of bounds. Max columns: ${cols}, Given endColumn: ${c + w - 1}`);
      if (r + h > rows) throw new RangeError(`Range is out of bounds. Max rows: ${rows}, Given endRow: ${r + h - 1}`);
      return {
        setValues: (m: unknown[][]) => {
          for (let i = 0; i < h; i++) {
            for (let j = 0; j < w; j++) {
              const cell = m[i]?.[j];
              const key = `${r + i}:${c + j}`;
              let v: unknown = cell;
              if (cell !== null && typeof cell === "object" && "v" in (cell as Record<string, unknown>)) v = (cell as Record<string, unknown>).v;
              if (v === null || v === undefined || v === "") cells.delete(key);
              else cells.set(key, v);
            }
          }
        },
        getValues: () => Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, j) => cells.get(`${r + i}:${c + j}`) ?? null)),
      };
    },
    setColumnWidth: () => {},
  };
  const target = {
    getSheetName: () => name,
    getMaxColumns: () => cols,
    getMaxRows: () => rows,
    getSheetId: () => ws.getSheetId(),
    getRange: ws.getRange,
    setColumnWidth: () => {},
    _workbook: { getId: () => "unit-wide" },
    _worksheet: ws,
    _commandService: {
      syncExecuteCommand: (id: string, params: Record<string, unknown>) => {
        if (id === "sheet.command.set-worksheet-column-count") { growCalls.push({ id, params }); ws.setColumnCount(Number(params.columnCount)); return true; }
        if (id === "sheet.command.set-worksheet-row-count") { growCalls.push({ id, params }); ws.setRowCount(Number(params.rowCount)); return true; }
        return false;
      },
    },
  };
  return { target, ws, cells, growCalls, colCount: () => cols };
}

/** wide50 防线：默认 20 列的新表装不下「10 值字段 × 3 列项」的布局——写前按跨度扩容，四条写链不炸 */
function testWideSheetCapacity(): void {
  // 10 数值列 × 4 区域 × 3 季度 的确定性源网格
  const NUMS = ["销售额", "数量", "单价", "成本", "毛利", "折扣额", "运费", "完成率", "毛利率", "成本率"];
  const AREAS = ["东区", "西区", "南区", "北区"];
  const QUARTERS = ["Q1", "Q2", "Q3"];
  const wideGrid: PivotGrid = [["区域", "渠道", "季度", ...NUMS]];
  let seed = 0;
  for (const a of AREAS) {
    for (const q of QUARTERS) {
      const row: unknown[] = [a, q === "Q1" ? "线上" : "线下", q];
      for (let i = 0; i < NUMS.length; i++) { seed += 1; row.push(100 + (seed % 37) * (i + 1)); }
      wideGrid.push(row as string[]);
    }
  }
  const spec = renderTestSpec({
    name: "PivotWideCap",
    source: { sheet: "明细", ref: "A1:M13" },
    host: { sheet: "透视", cell: "A1" },
    rows: ["区域"],
    cols: ["季度"],
    values: NUMS.map((f) => ({ field: f, agg: "sum" as const, caption: `求和项:${f}` })) as never,
  });
  const { render } = renderPivotFromGrid(spec, wideGrid, zhOpts);
  assert(render.cols > 20, `宽布局渲染跨度确实超默认 20 列（render.cols=${render.cols}）`);

  // ① 有界桩（20 列）上直写宽渲染：修复前会 Range out of bounds，修复后先扩容再写成功
  const host1 = mkBoundedHost("透视", 20, 1000);
  writePivotRenderToSheet(host1.target, 0, 0, render);
  assert(host1.colCount() >= render.cols, `写入成功且表已扩容（columnCount=${host1.colCount()} ≥ ${render.cols}）`);
  const growCol = host1.growCalls.find((g) => g.id === "sheet.command.set-worksheet-column-count");
  assert(!!growCol && Number(growCol.params.columnCount) >= render.cols, `扩容命令带对参数（${growCol?.params.columnCount}）`);
  // 内容真落格：值标题行含 求和项:成本率，总计行数值可读
  const all = host1.target.getRange(0, 0, render.rows, render.cols).getValues();
  const flat = all.flat().map((x) => String(x ?? ""));
  assert(flat.includes("求和项:成本率"), "宽布局内容真写进格（含末值标题 求和项:成本率）");
  assert(flat.includes("总计"), "总计行存在");

  // ② 窄渲染二次写不再扩容（幂等）
  const nBefore = host1.growCalls.length;
  const specNarrow = { ...spec, cols: [], values: [{ field: "销售额", agg: "sum" as const, caption: "求和项:销售额" }] as never };
  const renderNarrow = renderPivotFromGrid(specNarrow, wideGrid, zhOpts).render;
  writePivotRenderToSheet(host1.target, 0, 0, renderNarrow);
  assert(host1.growCalls.length === nBefore, "改窄后二次写不再触发扩容");

  // ③ 页字段条带也算进跨度（页字段锚点下移 + 横排宽度）
  const specPage = renderTestSpec({
    name: "PivotWideCap2",
    source: { sheet: "明细", ref: "A1:M13" },
    host: { sheet: "透视2", cell: "A1" },
    rows: ["区域"],
    cols: ["季度"],
    filters: ["渠道"],
    values: NUMS.map((f) => ({ field: f, agg: "sum" as const, caption: `求和项:${f}` })) as never,
  });
  const { render: renderPage } = renderPivotFromGrid(specPage, wideGrid, zhOpts);
  const host2 = mkBoundedHost("透视2", 20, 1000);
  writePivotRenderToSheet(host2.target, 2, 0, renderPage, {
    pageCells: [{ r: -2, c: 0, v: "季度:(全部)", style: null as never }, { r: -2, c: Math.max(0, renderPage.cols - 1), v: "", style: null as never }],
  });
  assert(host2.colCount() >= 2 + renderPage.cols, `页字段锚点下移时跨度含行偏移（columnCount=${host2.colCount()}）`);

  // ④ 兼容旧桩：没有容量 API 的宿主不炸、照常写（护栏静默跳过）
  const hostLegacy = mkPersistentHost("透视3");
  writePivotRenderToSheet(hostLegacy.sheet as never, 0, 0, render);
  const legacyFlat = (hostLegacy.sheet.getRange(0, 0, render.rows, render.cols).getValues() as unknown[][]).flat().map((x) => String(x ?? ""));
  assert(legacyFlat.includes("求和项:成本率"), "无容量 API 的旧宿主照常写入（向后兼容）");
}

async function testResidueClearBoxes(): Promise<void> {
  console.log("== 问题2 残留修复：包围盒清场（连续 N 次改布局无残留） ==");
  resetPivotDefsForTests();
  const unit = "unit-res";
  const host = mkPersistentHost("透视");
  const wb = {
    getId: () => unit,
    getSheetBySheetId: (id: string) => (id === "sh-透视" ? host.sheet : null),
    getSheetByName: (name: string) => (name === "透视" ? host.sheet : null),
  };
  const spec0 = renderTestSpec({ name: "PivotTableRes", source: { sheet: "明细A", ref: "A1:D6" }, host: { sheet: "透视", cell: "A1" }, rows: ["区域"], cols: ["季度"] });
  const render0 = renderPivotFromGrid(spec0, renderGrid, zhOpts).render;
  registerPivotDef(unit, { spec: spec0, header: pivotHeaderSignature(render0), headerRows: render0.headerRows, rows: render0.rows, cols: render0.cols, hostSheetId: "sh-透视", written: { anchor: spec0.host.cell, rows: render0.rows, cols: render0.cols, topStrip: 0 } });
  // 用带页字段条带的初表（更真实：written.topStrip=2）
  registerPivotDef(unit, { ...getPivotDefs(unit)[0], written: { anchor: "A1", rows: render0.rows, cols: render0.cols, topStrip: 2 } });

  // 连续 6 次改布局：更高 → 更矮 → 加页字段（锚点下移）→ 去页字段 → 更宽（双值）→ 更窄
  const layouts: { label: string; rows: string[]; cols: string[]; filters: string[]; values: { field: string; agg: "sum" | "count"; caption: string }[] }[] = [
    { label: "更高(双行字段)", rows: ["区域", "产品"], cols: ["季度"], filters: [], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }] },
    { label: "更矮(单行字段)", rows: ["区域"], cols: ["季度"], filters: [], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }] },
    { label: "加页字段(锚点下移)", rows: ["区域"], cols: [], filters: ["季度"], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }] },
    { label: "去页字段", rows: ["区域"], cols: [], filters: [], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }] },
    { label: "更宽(双值字段)", rows: ["区域"], cols: [], filters: [], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }, { field: "销售额", agg: "count", caption: "计数项:销售额" }] },
    { label: "更窄(回单值)", rows: ["区域"], cols: [], filters: [], values: [{ field: "销售额", agg: "sum", caption: "求和项:销售额" }] },
  ];
  for (const [i, lay] of layouts.entries()) {
    const cur = getPivotDefs(unit)[0];
    const nextSpec: PivotSpec = {
      ...cur.spec,
      rows: lay.rows,
      cols: lay.cols,
      filters: lay.filters,
      values: lay.values as never,
      ...(lay.filters.length ? {} : { filterSelections: undefined }),
    };
    delete (nextSpec as Partial<PivotSpec>).filterSelections;
    const r = await (async () => applyPivotRespec({ workbook: wb as never, unitId: unit, name: "PivotTableRes", nextSpec, lang: "zh-CN", readGrid: () => renderGrid }))();
    assert(r.ok, `残留#${i + 1} ${lay.label}：应用成功（${r.reason ?? "ok"}）`);
    const def = getPivotDefs(unit)[0];
    const w = def.written!;
    // 包围盒外（左右各留 3 列、下方留 12 行、上方留 4 行的包络）不允许有任何残格
    const a = parseCellRef(w.anchor);
    const tableR0 = a.row - 1;
    const c0 = a.col - 1;
    const strip = w.topStrip ?? 0;
    const residue: string[] = [];
    for (const [key, v] of host.cells.entries()) {
      const [rr, cc] = key.split(":").map(Number);
      const inBox = rr >= tableR0 - strip - 4 && rr < tableR0 + w.rows + 12 && cc >= c0 - 3 && cc < c0 + w.cols + 3;
      const inWritten = rr >= tableR0 - strip && rr < tableR0 + w.rows && cc >= c0 && cc < c0 + w.cols;
      if (!inWritten && inBox && v !== null && v !== undefined && v !== "") residue.push(`${key}=${String(v)}`);
    }
    assert(residue.length === 0, `残留#${i + 1} ${lay.label}：包围盒外无残格（${residue.slice(0, 5).join(", ") || "干净"}；written=${w.anchor} ${w.rows}x${w.cols} strip=${w.topStrip}）`);
  }
  resetPivotDefsForTests();

  // ⑥ 页字段格带表头底色：写进静态区的页字段行带 s.bg（渲染+写出两路径同源）
  resetPivotDefsForTests();
  const host2 = mkPersistentHost("透视2");
  const wb2 = {
    getId: () => "unit-pc",
    getSheetBySheetId: (id: string) => (id === "sh-透视2" ? host2.sheet : null),
    getSheetByName: (name: string) => (name === "透视2" ? host2.sheet : null),
  };
  const specPC = renderTestSpec({ name: "PivotTablePC", source: { sheet: "明细A", ref: "A1:D6" }, host: { sheet: "透视2", cell: "A3" }, rows: ["区域"], cols: ["季度"], filters: ["产品"] });
  const renderPC = renderPivotFromGrid(specPC, renderGrid, zhOpts).render;
  assert(
    renderPC.pageCells.length > 0 && renderPC.pageCells.every((pc) => pc.style?.bg === PIVOT_RENDER_COLORS.headerBg),
    `⑥ 页字段格渲染带表头底色（${renderPC.pageCells.map((pc) => `${pc.role}:${pc.style?.bg ?? "无"}`).join(" / ")}）`,
  );
  registerPivotDef("unit-pc", { spec: specPC, header: pivotHeaderSignature(renderPC), headerRows: renderPC.headerRows, rows: renderPC.rows, cols: renderPC.cols, hostSheetId: "sh-透视2" });
  const nextPC: PivotSpec = { ...specPC, rows: ["产品"], cols: [], filters: [], filterSelections: undefined };
  delete (nextPC as Partial<PivotSpec>).filterSelections;
  const rPC = await applyPivotRespec({ workbook: wb2 as never, unitId: "unit-pc", name: "PivotTablePC", nextSpec: nextPC, lang: "zh-CN", readGrid: () => renderGrid });
  assert(rPC.ok, `⑥ 改档应用成功（${rPC.reason ?? "ok"}）`);
  const stripWrite = host2.writes.find((w) => w.r === 0 && (w.m[0]?.[1] ?? null) !== null || (w.m[0]?.[0] ?? null) !== null);
  assert(
    !!stripWrite && stripWrite.m.some((row) => row.some((x) => x !== null && typeof x === "object" && "s" in (x as Record<string, unknown>) && !!(x as Record<string, unknown>).s)),
    `⑥ 页字段行写出带样式（s.bg 表头底色随格写入）`,
  );
  resetPivotDefsForTests();
}

/* ==================== ④ 画布原生排序 / 项筛选（2026-12-18） ==================== */

function testCanvasSortAndFilter(): void {
  console.log("== ④: 画布原生排序（spec.sorts）/ 项筛选（spec.fieldFilters） ==");
  // ④1 行字段降序：西区 > 东区（拼音 localeCompare 同类别内部反转），空白仍最后
  const descSpec = renderTestSpec({ sorts: [{ field: "区域", dir: "desc" }] });
  const descR = computePivot(descSpec, renderGrid, zhOpts);
  const descLeafs = descR.rows.filter((r) => r.kind === "leaf").map((r) => r.path[0]);
  assert(
    descLeafs[0] === "西区" && descLeafs[descLeafs.length - 1] === "东区",
    `④1 行降序：叶行首=西区、末=东区（${JSON.stringify(descLeafs)}）`,
  );
  const ascR = computePivot(renderTestSpec(), renderGrid, zhOpts);
  const ascLeafs = ascR.rows.filter((r) => r.kind === "leaf").map((r) => r.path[0]);
  assert(ascLeafs[0] === "东区" && ascLeafs[ascLeafs.length - 1] === "西区", "④1 缺省升序不变（东区在前）");
  // ④1 列字段降序：Q2 组在 Q1 前
  const colDesc = computePivot(renderTestSpec({ rows: ["区域"], sorts: [{ field: "季度", dir: "desc" }] }), renderGrid, zhOpts);
  const colHeads = colDesc.columns.filter((c) => !c.isTotal).map((c) => c.colLabels[0]);
  assert(
    colHeads[0] === "Q2" && colHeads[colHeads.length - 1] === "Q1",
    `④1 列降序：列组序 Q2→Q1（${JSON.stringify(colHeads)}）`,
  );
  // ④2 行项筛选：区域只勾东区 → 西区行消失、总计只剩东区
  const filtSpec = renderTestSpec({ rows: ["区域"], fieldFilters: { 区域: ["东区"] } });
  const filtR = computePivot(filtSpec, renderGrid, zhOpts);
  const filtLabels = filtR.rows.map((r) => r.label);
  assert(
    !filtLabels.includes("西区") && filtLabels.includes("东区") && filtR.grandTotal.rowTotals[0] === 350,
    `④2 行筛选：只剩东区、总计 350（labels=${JSON.stringify(filtLabels)} total=${String(filtR.grandTotal.rowTotals[0])}）`,
  );
  // ④2 列项筛选：季度只勾 Q1 → Q2 列消失、行总计按 Q1 口径
  const colFilt = computePivot(renderTestSpec({ rows: ["区域"], fieldFilters: { 季度: ["Q1"] } }), renderGrid, zhOpts);
  const colLabels2 = colFilt.columns.filter((c) => !c.isTotal).map((c) => c.colLabels[0]);
  assert(
    JSON.stringify(colLabels2) === JSON.stringify(["Q1"]) && colFilt.grandTotal.values[0] === 220,
    `④2 列筛选：只剩 Q1 列、总计 220（cols=${JSON.stringify(colLabels2)} total=${String(colFilt.grandTotal.values[0])}）`,
  );
  // ④2+页字段叠加：两条过滤 AND
  const stack = computePivot(
    renderTestSpec({ rows: ["区域"], cols: [], filters: ["季度"], filterSelections: { 季度: "Q2" }, fieldFilters: { 区域: ["东区"] } }),
    renderGrid,
    zhOpts,
  );
  assert(
    stack.grandTotal.values[0] === 200,
    `④2+页字段叠加：Q2 页筛选 × 东区项筛选 = 总计 200（实际 ${String(stack.grandTotal.values[0])}）`,
  );
  // 排序 + 筛选叠加
  const combo = computePivot(renderTestSpec({ rows: ["区域"], sorts: [{ field: "区域", dir: "desc" }], fieldFilters: { 区域: ["东区", "西区"] } }), renderGrid, zhOpts);
  const comboLeafs = combo.rows.filter((r) => r.kind === "leaf").map((r) => r.path[0]);
  assert(comboLeafs[0] === "西区", `④1+④2 叠加：筛选后仍按降序（${JSON.stringify(comboLeafs)}）`);
  // 校验：sorts 字段不在轴 / dir 非法 / fieldFilters 非轴字段 → 抛
  assertThrows(() => validatePivotSpec(renderTestSpec({ sorts: [{ field: "销售额", dir: "desc" }] }), renderGrid), /排序字段必须在行或列轴上/, "④1 校验：排序字段不在轴上");
  assertThrows(() => validatePivotSpec(renderTestSpec({ sorts: [{ field: "区域", dir: "up" as never }] }), renderGrid), /排序方向必须是 asc 或 desc/, "④1 校验：方向非法");
  assertThrows(() => validatePivotSpec(renderTestSpec({ fieldFilters: { 销售额: ["1"] } }), renderGrid), /项筛选字段必须在行或列轴上/, "④2 校验：筛选字段不在轴上");
  assertThrows(() => validatePivotSpec(renderTestSpec({ fieldFilters: { 区域: "东区" as never } }), renderGrid), /项筛选必须是字符串数组/, "④2 校验：选中清单必须是数组");

  // 面板改档（applyCfgToSpec）携带画布排序/筛选；字段退出轴时随之失效
  const base4 = renderTestSpec({ sorts: [{ field: "区域", dir: "desc" }], fieldFilters: { 区域: ["东区"], 季度: ["Q1"] } });
  const carried = applyCfgToSpec(base4, { filters: [], rows: [0], cols: [1], values: [{ id: "v1", field: 3, agg: "sum" }] }, ["区域", "产品", "季度", "销售额"], "zh-CN");
  assert(
    JSON.stringify(carried.sorts) === JSON.stringify([{ field: "区域", dir: "desc" }]) &&
      JSON.stringify(carried.fieldFilters) === JSON.stringify({ 区域: ["东区"] }),
    `④ 面板改档：轴上的排序/筛选保留、退出轴的（季度筛选）丢弃（${JSON.stringify({ sorts: carried.sorts, filters: carried.fieldFilters })}）`,
  );
  const stripped = applyCfgToSpec(base4, { filters: [], rows: [3], cols: [], values: [] }, ["区域", "产品", "季度", "销售额"], "zh-CN");
  assert(
    stripped.sorts === undefined && stripped.fieldFilters === undefined,
    "④ 面板改档：排序/筛选字段全部退出轴 → 两键清掉",
  );

  // XML 写出：sortType="descending" + 轴字段 h="1" 隐藏未选中项
  const xmlSpec = renderTestSpec({ sorts: [{ field: "区域", dir: "desc" }], fieldFilters: { 区域: ["东区"] } });
  const parts4 = buildPivotParts(xmlSpec, renderGrid, zhOpts);
  assert(
    parts4.pivotTableXml.includes(`<pivotField axis="axisRow" sortType="descending"`),
    `④1 XML：行字段写 sortType="descending"（${(parts4.pivotTableXml.match(/<pivotField axis="axisRow"[^>]*>/) ?? [""])[0]}）`,
  );
  assert(
    parts4.pivotTableXml.includes(`<item h="1"`),
    `④2 XML：未选中共享项打 h="1"（${(parts4.pivotTableXml.match(/<pivotField axis="axisRow"[^>]*><items[^>]*>(?:<item[^>]*\/>)+<\/items>/) ?? [""])[0]}）`,
  );
  const plain4 = buildPivotParts(renderTestSpec(), renderGrid, zhOpts);
  assert(!plain4.pivotTableXml.includes(`sortType=`) && !plain4.pivotTableXml.includes(`h="1"`), "④ XML：无排序/筛选时不写 sortType / 隐藏位（与既有一致）");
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
  console.log("== PB-2: 解析器（导入透视保真） ==");
  await testPivotParserFixtures();
  testPivotParserRecalcSupport();

  console.log("== PB-3: 聚合引擎 / 渲染 / 存储 ==");
  testComputeAggregations();
  testComputeVsSummaryAndLayout();
  testCompactRender();
  await testIndentRoundTrip();
  await testCreatedPivotSaveAndUndo();
  testPivotStoreAndRefreshCore();
  testNoticeRefreshAll();

  console.log("== PV2-2: 导入表转换判定与夹具实测 ==");
  testImportedSpecConverter();
  await testImportedSpecFixtures();

  console.log("== PV2-4: 导入表改档摘旧接新 ==");
  await testImportedRespecStripAttach();
  await testPivotGrouping();
  await testPv2Y2DateLabelBridge();
  await testPv2Y3RespecAreaFingerprint();
  await testPv2DateNormalize();
  await testPv2Fix4ColumnOrder();
  await testPv2Fix5WiringPins();
  await testPv27Pv28FieldSpace();

  console.log("== PV2-5: 页字段筛选生效 ==");
  testPv25ComputeFilter();
  testPv25Pv27FilterPlusCalc();
  testPv25AxisLabels();
  testPv25RenderPageCells();
  testPv25XmlWriteBack();
  testPv25ImportedSpecSynthetic();
  await testPv25StoreAnchorsAndArea();
  console.log("== PV2-7: 计算字段受限求值器 ==");
  testCalcFieldEvaluator();
  testCalcFieldValidateAndCompute();
  await testCalcFieldXmlWriteBack();
  testCalcFieldImportedSpec();
  console.log("== PV2-6: 值显示方式常用档 ==");
  await testShowDataAsModes();

  console.log("== ① 数值列误判修复（demo-sales 主人反馈） ==");
  testNumericColumnReadFix();

  console.log("== ② 动态刷新：目标收集 / names 名单 ==");
  await testAutoRefreshTargetsAndNames();

  console.log("== ④ 画布原生排序 / 项筛选 ==");
  testCanvasSortAndFilter();

  console.log("== 问题2 残留修复 / ⑥ 页字段底色 ==");
  await testResidueClearBoxes();

  console.log("== wide50 防线：宽布局写入自动扩容 ==");
  testWideSheetCapacity();
  testFloatArtifactDisplayGuard();

  console.log(`\n${ok} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
