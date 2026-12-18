// 透视表 B-b（PB-6）：GETPIVOTDATA 中文标签层测试
// 用法：pnpm exec tsx scripts/test-pivot-getpivotdata.ts
// 纯函数部分直接构造 reader 调 visiblePivotGet；registerSheetPiPivotData 用假 IFunctionService 验证覆盖。
// 数据全部为脚本自造的通用假数据，无真实业务数据。
import {
  PIVOT_SCAN_COLUMN_LIMIT,
  PIVOT_SCAN_ROW_LIMIT,
  SheetPiGetpivotdata,
  pivotAggregateSourceName,
  registerSheetPiPivotData,
  visiblePivotGet,
  type PivotAnchorRange,
  type PivotCellReaderLike,
} from "../src/pivot/getpivotdata";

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

// ---------- 测试工具 ----------

type Grid = unknown[][];

function makeReader(grid: Grid, indents: Record<string, number> = {}): PivotCellReaderLike {
  return {
    text(row, column) {
      const v = grid[row]?.[column];
      return v == null ? "" : String(v);
    },
    leftPadding(row, column) {
      return indents[`${row}:${column}`] ?? 0;
    },
    value(row, column) {
      return { __cell: grid[row]?.[column] ?? null, row, column };
    },
  };
}

function anchor(row = 0, column = 0): PivotAnchorRange {
  return { startRow: row, startColumn: column };
}

function cellOf(result: unknown): unknown {
  return (result as any)?.__cell;
}

// ---------- 夹具（自造通用数据） ----------

// 紧凑布局：两个行字段（内层缩进）+ 一个值字段，无列字段；中文表头
const ZH_COMPACT: Grid = [
  ["行标签", "求和项:销售额"],
  ["华东", 300],
  ["产品 A", 90],
  ["产品 B", 210],
  ["华北", 150],
  ["产品 A", 150],
  ["总计", 450],
];
const ZH_COMPACT_INDENT = { "2:0": 12, "3:0": 12, "5:0": 12 };

// 同形状英文夹具
const EN_COMPACT: Grid = [
  ["Row Labels", "Sum of Sales"],
  ["East", 300],
  ["Prod A", 90],
  ["Prod B", 210],
  ["North", 150],
  ["Prod A", 150],
  ["Grand Total", 450],
];
const EN_COMPACT_INDENT = { "2:0": 12, "3:0": 12, "5:0": 12 };

// 表格布局（tabular）：字段名做表头，项行下面跟小计行；中文（含无空格「华东汇总」与带空格「华北 汇总」两种写法）
const ZH_TABULAR: Grid = [
  ["区域", "求和项:销售额"],
  ["华东", 90],
  ["华东汇总", 300],
  ["华北", 150],
  ["华北 汇总", 150],
  ["总计", 450],
];

// 表格布局英文
const EN_TABULAR: Grid = [
  ["Region", "Sum of Sales"],
  ["East", 90],
  ["East Total", 300],
  ["North", 150],
  ["North Total", 150],
  ["Grand Total", 450],
];

// 带列字段的紧凑布局（锚点=值标题）：中文
const ZH_WITH_COL: Grid = [
  ["求和项:销售额", "列标签", "", ""],
  ["行标签", "Q1", "Q2", "总计"],
  ["华东", 150, 200, 350],
  ["产品 A", 100, 200, 300],
  ["华北", 70, 80, 150],
  ["总计", 220, 280, 500],
];
const ZH_WITH_COL_INDENT = { "3:0": 12 };

// 带列字段的紧凑布局：英文
const EN_WITH_COL: Grid = [
  ["Sum of Sales", "Column Labels", "", ""],
  ["Row Labels", "Q1", "Q2", "Grand Total"],
  ["East", 150, 200, 350],
  ["Prod A", 100, 200, 300],
  ["North", 70, 80, 150],
  ["Grand Total", 220, 280, 500],
];
const EN_WITH_COL_INDENT = { "3:0": 12 };

// 无行字段（rowless）：值标题 + 唯一值行
const ZH_ROWLESS: Grid = [["求和项:销售额"], [123], [""]];
const EN_ROWLESS: Grid = [["Sum of Sales"], [123], [""]];

// ⑤1 多值 + 列字段布局（PB7-1 夹具形状）：三行表头（值标题｜列标签 / 行标签｜列项 / 逐列值标题），
// 数据列 = 每个列组合 × 每个值字段，末尾各值字段一列总计
const MV_COL_GRID: Grid = [
  ["求和项:销售额", "列标签", "", "", "", "", ""],
  ["行标签", "Q1", "", "Q2", "", "总计", ""],
  ["", "求和项:销售额", "计数项:销售额", "求和项:销售额", "计数项:销售额", "求和项:销售额", "计数项:销售额"],
  ["东区", 100, 2, 200, 3, 300, 5],
  ["总计", 100, 2, 200, 3, 300, 5],
];

// 顺序兜底 + 年字段：非缩进平铺
const YEAR_GRID: Grid = [["", "求和项:销售额"], ["2026", 10], ["华东", 20]];
const EN_YEAR_GRID: Grid = [["", "Sum of Sales"], ["2026", 10], ["East", 20]];

// ---------- 用例 ----------

function testZhLabels(): void {
  console.log("== PB-6: 中文标签 ==");
  const zh = makeReader(ZH_COMPACT, ZH_COMPACT_INDENT);
  // 值标题（源字段名经中文前缀剥出）
  assert(
    cellOf(visiblePivotGet(zh, anchor(), "销售额", [["区域", "华东"]])) === 300,
    "zh 值标题：GETPIVOTDATA(\"销售额\", A1, \"区域\",\"华东\") → 300（求和项: 前缀剥出）",
  );
  // 显式值标题逐字匹配
  assert(
    cellOf(visiblePivotGet(zh, anchor(), "求和项:销售额", [["区域", "华北"]])) === 150,
    "zh 值标题：显式「求和项:销售额」逐字匹配 → 150",
  );
  // 缩进祖先：内层项
  assert(
    cellOf(visiblePivotGet(zh, anchor(), "求和项:销售额", [["产品", "产品 A"]])) === 90,
    "zh 缩进祖先：只给内层项「产品 A」→ 90",
  );
  // 缩进祖先：外层 + 内层
  assert(
    cellOf(visiblePivotGet(zh, anchor(), "求和项:销售额", [["区域", "华东"], ["产品", "产品 A"]])) === 90,
    "zh 缩进祖先：外层+内层 → 90",
  );
  // 总计（中文标签）
  assert(
    cellOf(visiblePivotGet(zh, anchor(), "求和项:销售额", [])) === 450,
    "zh 总计：无字段条件 → 「总计」行 450",
  );
  // 表格布局小计（<标签> 汇总，无空格与带空格两种）
  const zhTab = makeReader(ZH_TABULAR);
  assert(
    cellOf(visiblePivotGet(zhTab, anchor(), "求和项:销售额", [["区域", "华东"]])) === 300,
    "zh 小计：表格布局「华东汇总」（无空格）小计行 → 300",
  );
  assert(
    cellOf(visiblePivotGet(zhTab, anchor(), "求和项:销售额", [["区域", "华北"]])) === 150,
    "zh 小计：表格布局「华北 汇总」（带空格）小计行 → 150",
  );
  // 小计标签是无效检索项（照上游 TOTAL 语义）
  assert(
    visiblePivotGet(zhTab, anchor(), "求和项:销售额", [["区域", "华东 汇总"]]) === null,
    "zh 无效项：「华东 汇总」作为检索项 → null（#REF!）",
  );
  // 列字段路径（锚点=值标题，带列项）
  const zhCol = makeReader(ZH_WITH_COL, ZH_WITH_COL_INDENT);
  assert(
    cellOf(visiblePivotGet(zhCol, anchor(), "求和项:销售额", [["区域", "华东"], ["季度", "Q1"]])) === 150,
    "zh 列字段：锚点 A1=值标题，区域+季度(Q1) → 150",
  );
  // ⑤1（PB7-1 之一，2026-12-18）：带列字段布局的裸查询 = 总计列 × 总计行（旧路径把数据列
  // 落回标签列，读到「总计」文本）
  assert(
    cellOf(visiblePivotGet(zhCol, anchor(), "求和项:销售额", [])) === 500,
    "⑤1 裸总计：单值+列字段布局 → 总计列×总计行 500（旧路径返回「总计」文本）",
  );
  // 多值 + 列字段布局：标题按数据列重复写——裸查询各取各字段的总计列
  const mvCol = makeReader(MV_COL_GRID);
  assert(
    cellOf(visiblePivotGet(mvCol, anchor(), "求和项:销售额", [])) === 300,
    "⑤1 裸总计：多值+列字段，求和项 → 该字段总计列 300",
  );
  assert(
    cellOf(visiblePivotGet(mvCol, anchor(), "计数项:销售额", [])) === 5,
    "⑤1 裸总计：多值+列字段，计数项 → 该字段总计列 5（标题在第 3 行表头带里也能找到）",
  );
  // 无行字段
  assert(
    cellOf(visiblePivotGet(makeReader(ZH_ROWLESS), anchor(), "求和项:销售额", [])) === 123,
    "zh 无行字段：值标题 → 下一行 123",
  );
  // 年字段（顺序兜底）
  const year = makeReader(YEAR_GRID);
  assert(
    cellOf(visiblePivotGet(year, anchor(), "求和项:销售额", [["年", "2026"]])) === 10,
    "zh 年字段：「年」=「YEAR」，顺序兜底命中 → 10",
  );
  assert(
    visiblePivotGet(year, anchor(), "求和项:销售额", [["年", "2026"], ["区域", "华东"]]) === null,
    "zh 年字段：非年项命中后清掉年项（照上游语义）→ null",
  );
}

function testEnLabels(): void {
  console.log("== PB-6: 英文标签（上游行为不回归） ==");
  const en = makeReader(EN_COMPACT, EN_COMPACT_INDENT);
  assert(
    cellOf(visiblePivotGet(en, anchor(), "Sales", [["Region", "East"]])) === 300,
    "en 值标题：\"Sales\"（Sum of 前缀剥出）→ 300",
  );
  assert(
    cellOf(visiblePivotGet(en, anchor(), "Sum of Sales", [["Region", "North"]])) === 150,
    "en 值标题：显式 \"Sum of Sales\" 逐字匹配 → 150",
  );
  assert(
    cellOf(visiblePivotGet(en, anchor(), "Sum of Sales", [["Product", "Prod A"]])) === 90,
    "en 缩进祖先：只给内层项 \"Prod A\" → 90",
  );
  assert(
    cellOf(visiblePivotGet(en, anchor(), "Sum of Sales", [["Region", "East"], ["Product", "Prod A"]])) === 90,
    "en 缩进祖先：外层+内层 → 90",
  );
  assert(
    cellOf(visiblePivotGet(en, anchor(), "Sum of Sales", [])) === 450,
    "en 总计：无字段条件 → \"Grand Total\" 行 450",
  );
  const enTab = makeReader(EN_TABULAR);
  assert(
    cellOf(visiblePivotGet(enTab, anchor(), "Sum of Sales", [["Region", "East"]])) === 300,
    "en 小计：表格布局 \"East Total\" 小计行 → 300",
  );
  assert(
    visiblePivotGet(enTab, anchor(), "Sum of Sales", [["Region", "East Total"]]) === null,
    "en 无效项：\"East Total\" 作为检索项 → null",
  );
  const enCol = makeReader(EN_WITH_COL, EN_WITH_COL_INDENT);
  assert(
    cellOf(visiblePivotGet(enCol, anchor(), "Sum of Sales", [["Region", "East"], ["Quarter", "Q1"]])) === 150,
    "en 列字段：锚点 A1=值标题，Region+Quarter(Q1) → 150",
  );
  assert(
    cellOf(visiblePivotGet(makeReader(EN_ROWLESS), anchor(), "Sum of Sales", [])) === 123,
    "en 无行字段：值标题 → 下一行 123",
  );
  const year = makeReader(EN_YEAR_GRID);
  assert(
    cellOf(visiblePivotGet(year, anchor(), "Sum of Sales", [["YEAR", "2026"]])) === 10,
    "en 年字段：YEAR 顺序兜底命中 → 10",
  );
  assert(
    visiblePivotGet(year, anchor(), "Sum of Sales", [["YEAR", "2026"], ["Region", "East"]]) === null,
    "en 年字段：非年项命中后清掉年项 → null",
  );
}

function testAggregatePrefixes(): void {
  console.log("== PB-6: 值字段标题前缀表（中英） ==");
  const zhCases: [string, string][] = [
    ["求和项:销售额", "销售额"],
    ["求和项：销售额", "销售额"],
    ["计数项:销售额", "销售额"],
    ["平均值项:销售额", "销售额"],
    ["最大值项:销售额", "销售额"],
    ["最小值项:销售额", "销售额"],
  ];
  for (const [caption, field] of zhCases) {
    assert(pivotAggregateSourceName(caption) === field, `zh 前缀剥出：${caption} → ${field}`);
  }
  const enCases: [string, string][] = [
    ["Sum of 销售额", "销售额"],
    ["Count of Sales", "Sales"],
    ["Average of Sales", "Sales"],
    ["Max of Sales", "Sales"],
    ["Min of Sales", "Sales"],
  ];
  for (const [caption, field] of enCases) {
    assert(pivotAggregateSourceName(caption) === field, `en 前缀剥出：${caption} → ${field}`);
  }
  for (const notAgg of ["行标签", "总计", "Grand Total", "销售额", "Row Labels"]) {
    assert(pivotAggregateSourceName(notAgg) === null, `非聚合标题：${notAgg} → null`);
  }
}

function testScanLimits(): void {
  console.log("== PB-6: 扫描上限（与上游一致） ==");
  assert(PIVOT_SCAN_ROW_LIMIT === 200 && PIVOT_SCAN_COLUMN_LIMIT === 50, "扫描上限 200 行 × 50 列");
  // 超出 50 列的值标题找不到：把值标题放在第 51 列（0 基 50）应返回 null
  const wide: Grid = [Array.from({ length: 52 }, (_, i) => (i === 51 ? "求和项:销售额" : `列${i}`)), [Array.from({ length: 52 }, (_, i) => (i === 51 ? 7 : null))[0]]];
  // 修正第二行：整行都给值
  const wideGrid: Grid = [
    Array.from({ length: 52 }, (_, i) => (i === 51 ? "求和项:销售额" : `列${i}`)),
    Array.from({ length: 52 }, (_, i) => (i === 51 ? 7 : "")),
  ];
  assert(visiblePivotGet(makeReader(wideGrid), anchor(), "销售额", []) === null, "50 列上限：值标题在第 52 列 → null");
  void wide;
}

function testRegisterOverride(): void {
  console.log("== PB-6: IFunctionService 覆盖注册 ==");
  const makeService = () => {
    const map = new Map<string, any>();
    return {
      registerExecutors: (...fns: any[]) => fns.forEach((f) => map.set(f.name, f)),
      getExecutor: (n: string) => map.get(n),
      hasExecutor: (n: string) => map.has(n),
      deleteFormulaAstCacheKey: (_n: string) => { /* noop */ },
      __map: map,
    };
  };

  // 上游执行器先在位，覆盖后应换成 SheetPi 版
  const svc = makeService();
  svc.registerExecutors({ name: "GETPIVOTDATA", upstream: true });
  assert(
    registerSheetPiPivotData({ _injector: { get: () => svc } } as any) === true,
    "registerSheetPiPivotData：_injector 注入路径返回 true",
  );
  const executor = svc.getExecutor("GETPIVOTDATA");
  assert(executor instanceof SheetPiGetpivotdata, "覆盖生效：GETPIVOTDATA 执行器已是 SheetPi 版");
  assert(
    executor?.minParams === 2 && executor?.maxParams === 254 && executor?.needsReferenceObject === true,
    "执行器参数约束与上游一致（2..254，needsReferenceObject）",
  );

  // __getInjector 兜底路径
  const svc2 = makeService();
  assert(
    registerSheetPiPivotData({ __getInjector: () => ({ get: () => svc2 }) } as any) === true,
    "registerSheetPiPivotData：__getInjector 兜底路径返回 true",
  );
  assert(svc2.getExecutor("GETPIVOTDATA") instanceof SheetPiGetpivotdata, "兜底路径覆盖生效");

  // 拿不到服务时返回 false，不抛错
  assert(registerSheetPiPivotData(null) === false, "api=null → false");
  assert(registerSheetPiPivotData({} as any) === false, "api 无 injector → false");
  assert(
    registerSheetPiPivotData({ _injector: { get: () => ({}) } } as any) === false,
    "injector 里没有 IFunctionService → false",
  );
}

async function main(): Promise<void> {
  testZhLabels();
  testEnLabels();
  testAggregatePrefixes();
  testScanLimits();
  testRegisterOverride();

  console.log(`\n${ok} 通过 / ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
