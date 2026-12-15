// 透视表 B-b（PB-0 / PB-1）：创建对象模型 + XML 写出器测试
// 用法：pnpm exec tsx scripts/test-pivot-create.ts
// 数据全部为脚本自造的通用假数据，无真实业务数据。
import {
  cellRef,
  columnName,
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
  type PivotSpec,
} from "../src/pivot/model";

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
  assert(pivotError("#DIV/0!").error === "#DIV/0!", "pivotError 构造错误值");
}

async function main(): Promise<void> {
  console.log("== PB-0: 模型与辅助函数 ==");
  testModel();

  console.log(`\n${ok} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
