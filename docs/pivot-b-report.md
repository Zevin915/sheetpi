# 透视表 B-b 交付报告

> 日期：2026-12-15 ｜ 执行：Orca worker（`task_427a9e46c406`，dispatch `ctx_3516a23f1cfe`）
> 分支：`hz915/pivot-pb3`（基于 main `b8dd6e6`；未 push、未 bump 版本、未碰「进度记录」）
> 规划依据：`docs/plan-20261215-pivot.md` §5.1 / §5.2.1–5.2.3 / §5.3 / §5.4 / §5.5 / §6（PB-3 行）；V 结论：`docs/pivot-v-validation.md`（C3 / C7 / C10）；A 报告：`docs/pivot-a-report.md`。
> 测试与探针数据全部为脚本自造的通用假数据（东区/西区、甲/乙、Q1/Q2、100/200 等），无任何真实业务数据。
>
> 本文件先落 PB-3 一节；后续 PB-4/PB-5/PB-6/PB-7/PB-8 可续写各自小节。

## PB-3：聚合引擎 + 紧凑布局静态渲染 + 缩进映射 + pivotStore/接线 + 撤销联动 + 应用内刷新

### 1. 提交索引

| 提交 | 内容 |
|---|---|
| `eac18e4` | 代码：新增 `src/pivot/compute.ts`、`render.ts`、`pivotStore.ts`；`src/convert.ts` 缩进映射与 `attachCreatedPivots` 调用点/输出回执；`src/App.tsx` `getSnapshot` 注入 `__pivotDefs`、保存成功后采纳输出 `__pivotRaw` 并清会话记录、会话恢复重新登记；i18n `pivot` 新块；`scripts/test-pivot-create.ts` 扩充 PB-3 用例（360/0） |
| 本文所属提交 | 文档：本报告 + `docs/DEVELOPMENT.md` 测试入口补一行（`test-pivot-create.ts`） |

### 2. 改动 / 新增文件清单

| 文件 | 性质 | 内容 |
|---|---|---|
| `src/pivot/compute.ts` | 新增 | `computePivot` 聚合引擎；`pivotValueFieldCapabilities` / `assertPivotValueCapabilities` 能力校验；`pivotValuesEqual`；另导出简写别名 `compute = computePivot`；纯函数、无 DOM/Univer 依赖 |
| `src/pivot/render.ts` | 新增 | `renderPivot` 紧凑布局静态渲染；`renderPivotFromGrid`；别名 `render = renderPivot`；`pivotHeaderSignature` / `renderCellAt`；`PIVOT_INDENT_PX = 12`、`PIVOT_RENDER_COLORS`；纯函数，PB-4 预览直接复用 |
| `src/pivot/pivotStore.ts` | 新增 | 会话记录（按工作簿 unit id）；`attachCreatedPivots`（表头一致性校验 + 源网格抽取 + PB-1 写出 + 整包自检）；保存输出回执；`createPivotTable` / `refreshPivot` / `readPivotSourceGrid`；`writePivotRenderToSheet`；`computeRefreshedPivot` |
| `src/convert.ts` | 改 | 对齐映射加 `pd.l` ↔ exceljs `alignment.indent`（1 级 = 12px，双向互逆）；`snapshotToXlsx` 末尾在 `reattachPivotParts` 之后调用 `attachCreatedPivots`，并在快照带 `__pivotDefs` 时把最终输出重新提取的透视元数据写入回执 |
| `src/App.tsx` | 改 | `getSnapshot` 注入 `__pivotDefs` / `__pivotUnitId`；`doSave` / `onSaveAs` 三处成功分支（写回、另存为 saved、下载）调用 `applyCreatedPivotSaveResult`：清除对应会话记录、以输出回执 `__pivotRaw` 更新文档透视状态；`applyDoc` 对会话恢复快照里的 `__pivotDefs` 重新登记 |
| `src/i18n/zh-CN.ts`、`en-US.ts` | 改 | 新增 `pivot` 文案块（插在 summary 与 theme 之间）：`rowLabels` / `columnLabels` / `grandTotal` / `blankLabel` / `sheetName` / `sheetNameN` / `err.*` / `refresh.*` |
| `scripts/test-pivot-create.ts` | 改 | 原有 PB-0/PB-1 用例保持 213 项；新增 PB-3 用例 147 项，共 360 通过 / 0 失败 |
| `docs/DEVELOPMENT.md` | 改 | 测试清单补 `test-pivot-create.ts` 一行 |
| `docs/pivot-b-report.md` | 新增 | 本报告 |

未触碰：`src/pivot/parse.ts`（PB-2 并行）、`src/pivot/model.ts`、`src/summary.ts`、`src/pivot/xml.ts`、`src/pivot/wiring.ts`（均按现有导出复用）；未新增依赖；未改 Rust。

### 3. 开工探针：GETPIVOTDATA 对紧凑布局的识别（Univer 1.4.0）

**环境与方法**：`pnpm exec vite --port 5211`（开发页），headless Chrome + CDP（`/usr/bin/python3` + websocket-client，脚本放在临时目录）。用 `__SHEETPI__.loadSnapshot` 摆了一张按最终紧凑布局样式渲染的两行字段表（锚点在 A1；表无列字段）：

| 单元格 | 内容 | 样式 |
|---|---|---|
| A1 / B1 | `行标签` / `求和项:销售额` | 粗体 + 底色 |
| A2 / B2 | `华东` / 300 | 粗体（外层标签行=小计行） |
| A3 / B3 | `产品 A` / 90 | A3 样式 `pd: { l: 12 }`（内层缩进） |
| A4 / B4 | `产品 B` / 210 | `pd: { l: 12 }` |
| A5 / B5 | `华北` / 150 | 粗体 |
| A6 / B6 | `产品 A` / 150 | `pd: { l: 12 }` |
| A7 / B7 | `总计` / 450 | 粗体 |

`getCellStyleData()` 实读 A1 = `{bl:1,bg:{rgb:"#D9E1F2"}}`、A3/A4 = `{pd:{l:12}}`。

三条 `=GETPIVOTDATA(...)` 实跑结果（`getValue()` / `getCellData()`）：

| 查询 | 期望 | 实际 |
|---|---|---|
| `=GETPIVOTDATA("求和项:销售额", A1, "产品", "产品 A")`（只给内层项） | 90 | **90**（v=90, t=2） |
| `=GETPIVOTDATA("求和项:销售额", A1, "区域", "华东", "产品", "产品 A")`（外层+内层） | 90 | **90** |
| `=GETPIVOTDATA("求和项:销售额", A1, "区域", "华东")`（只给外层项） | 300 | **300** |

**结论**：装机 Univer 1.4.0 的缩进祖先推断（`pd.l`）在中文表头文案 + 中文值标题（第一参数逐字等于 `dataField@name` 的 `求和项:销售额`）下，三条要求路径全部认得，静态样式不需要为扫描逻辑调整。**探针通过**。

**顺带观察（PB-6 范围，不阻塞 PB-3）**：
- `=GETPIVOTDATA("销售额", A1, "区域", "华东")`（用源字段名而不是值标题）返回 `#REF!`：上游只识别英文聚合前缀（`sum of ` 等），中文前缀「求和项:」不在表里。
- `=GETPIVOTDATA("求和项:销售额", A1)`（不带字段条件、取总计）返回 `#REF!`：上游找 `Grand Total` / ` TOTAL` 等英文标签，不认「总计」。
- 本探针按任务要求测的是两行字段（无列字段）紧凑表；带列字段的查询组合留 PB-6/PB-7 的用例与三端/应用内验证。

### 4. `src/pivot/compute.ts` 聚合引擎

规则（与 `src/summary.ts` 同口径）：

- **计数**数非空单元格（`null` / `undefined` / `""` 以外都算，含文本、布尔、错误值、纯空格串）；**求和 / 平均 / 最大 / 最小**只统计有限数值单元格，文本与空白忽略。
- 无数值单元格时：求和 = `0`（与 summary 的 `SUMPRODUCT` 同口径）；平均 / 最大 / 最小 = `null`（表里写空白，对应 summary 的 `""`）。
- **能力校验**：列里至少有一个有限数值单元格才视为数值列；非数值列只允许 `count`。`pivotValueFieldCapabilities(spec, grid, options)` 返回每个值字段的 `{numericField, numericCells, nonEmptyCells, allowed, allowedAggs, reason?}`（与 `spec.values` 对齐），`assertPivotValueCapabilities` 抛带语言文案的错误；`computePivot` 内部也会校验，非数值列做非计数聚合直接抛错（PB-4/PB-5 应先调能力校验给 UI/AI 提示）。
- **标签与排序**：行/列标签按字段值升序（数值按大小、文本按当前语言 `localeCompare(..., {numeric:true, sensitivity:"base"})`，布尔 false<true，空白排最后）；分组键带类型前缀（数字 1 与文本 "1" 是两个组）。
- **行展开**：外层行字段每组先出小计行（`kind:"subtotal"`，小计值就落在该分组标签行），再出子项；叶子行 `kind:"leaf"`；`level` 为缩进层级（外层 0，逐级 +1），`path` 为标签路径，`label` 为该行显示标签。`rowGrandTotals` 为末尾总计行 `grandTotal`（始终计算；是否输出由 render 决定）。`rowSubtotals=false` 时只输出叶子行。
- **列展开顺序**：列组合升序 → 每个列组合内按 `spec.values` 顺序展开值字段 → 末尾列总计列（`spec.colGrandTotals` 为真时，按 `spec.values` 顺序，每值字段一列）。`columns` 数组与每行 `values[]` 一一对齐；`rowTotals` 始终按值字段顺序提供。无列字段时 `columns` = 值字段顺序，不出现额外总计列。
- `filters`（页字段）：v1 compute 不按页字段筛选（PivotSpec 只有字段名、没有选中项），见已知限制。

**导出接口**：

```ts
computePivot(spec: PivotSpec, rawGrid: PivotGrid, options?: PivotComputeOptions): PivotComputeResult
pivotValueFieldCapabilities(spec: PivotSpec, rawGrid: PivotGrid, options?: PivotComputeOptions): PivotValueCapability[]
assertPivotValueCapabilities(spec: PivotSpec, rawGrid: PivotGrid, options?: PivotComputeOptions): void
pivotValuesEqual(a: PivotComputedValue, b: PivotComputedValue, eps?: number): boolean
```

`PivotComputeResult`：`{ fields, dataRows, rowFields, colFields, columns, rows, grandTotal, capabilities, labels }`。
`PivotComputedColumn`：`{ colLabels: string[], value: PivotValueSpec, valueIndex, isTotal, groupIndex }`。
`PivotComputedRow`：`{ kind: "leaf"|"subtotal"|"grandTotal", path: string[], label, level, values: PivotComputedValue[], rowTotals: PivotComputedValue[] }`。

### 5. `src/pivot/render.ts` 紧凑布局静态渲染

**与 PB-1 对齐的尺寸约定**：`headerRows = pivotHeaderRowCount(spec)`（1 + 有列字段 + 多值字段）；行数 = `headerRows + 数据行（小计+叶）+ (rowGrandTotals ? 1 : 0)`；列数 = `1 + columns.length`（首列行标签）。

**表头**：

- 有列字段：两行表头 —— 第一行左格=值标题（`spec.values[0].caption`）、右格=「列标签」；第二行左格=「行标签」、右边=列项（多列字段用 `" / "` 连接，写在每组首列）+「总计」（`colGrandTotals` 时写在总计列组首列）；多个值字段时再多一行，在每个值列写对应值字段标题（与 F3 夹具 3 行表头一致）。
- 无列字段：单值一行（左「行标签」、右边值标题）；多值时两行（第一行值标题+「列标签」、第二行「行标签」+值标题们），与 PB-1 `pivotHeaderRowCount` 对齐。
- 表头区每格（含空白格）加粗 + 底色 `PIVOT_RENDER_COLORS.headerBg = "#D9E1F2"`。

**行与样式**：

- 行标签并成一列：外层小计行只写外层标签一次（`bold:true`，不缩进）；内层标签每级缩进 `PIVOT_INDENT_PX = 12` px（`style.indent`；写进 Univer 是 `style.pd.l`），不用前导空格；空白格保留位置但值为 `null`。
- 每组小计值落在分组标签那一行（子项之前）；末尾总计行 `grandTotal` 加粗；小计行与总计行所有数据格加粗。
- 列宽：`colWidths[]` 按单元格文本宽度估算（中文按 2、其他按 1，单位 px），首列把 `style.indent` 计入，按缩进后最长标签留够（下限 88px，数据列下限 72px，上限 320px）。
- 数值格式 v1 不继承源列格式：`style.numFmt` 不设置（默认 General）；`style` 结构为 `{ bold?, bg?, indent?, numFmt? }`。

**导出接口**：

```ts
export const PIVOT_INDENT_PX = 12;
export const PIVOT_RENDER_COLORS: { headerBg: "#D9E1F2" };
renderPivot(spec: PivotSpec, computed: PivotComputeResult): PivotRenderResult
renderPivotFromGrid(spec: PivotSpec, rawGrid: PivotGrid, options?: { lang?: Lang }): { computed, render }
pivotHeaderSignature(render: PivotRenderResult): PivotHeaderCellSnapshot[] // 表头区指纹（撤销校验用）
renderCellAt(render: PivotRenderResult, r: number, c: number): PivotRenderCell | undefined
```

`PivotRenderResult`：

- `cells: { r, c, v, role, style?: { bold?, bg?, indent? } }[]`（相对透视表左上角，0 起，行优先，包含空白格；`role` 为 `header | subtotalLabel | leafLabel | grandTotalLabel | subtotalValue | leafValue | grandTotalValue`）。
- `rows` / `cols` / `headerRows` / `colWidths[]`。
- `header: { topLeft, valueTitle, rowLabels, columnLabels, valueCaptions[], grandTotal, grid[][] }`（表头三格/矩阵，PB-4 预览与 PB-6 可直接读）。
- `dimensions: { headerRows, dataRows, totalRows, totalCols }`（`dataRows` 含小计行、不含总计行，与 `estimatePivotLayout` 同口径）；`dims` 为其简称并附 `rows`/`cols`。
- `body: { kind, level, label, values[] }[]`（含总计行）；`anchor: { cell, row, col }`。

**PB-4 预览用法**：调用 `renderPivotFromGrid(spec, grid)`（或先 `computePivot` 再 `renderPivot`），直接按 `cells` 画前 8 行 × 6 列，`style.indent` 作为 `padding-left` px，表头底色用 `PIVOT_RENDER_COLORS.headerBg`，与最终写入工作表的 `render` 完全同源；写入 API 见 §7。

### 6. 缩进映射（`src/convert.ts`）

- 常量：`PIVOT_INDENT_PX = 12`（来自 `render.ts`）：**1 级 Excel `alignment.indent` = 12px Univer `pd.l`**。
- 导入（`buildStyle`）：`alignment.indent > 0` → `st.pd = { l: Math.round(indent) * 12 }`；`indent = 0` 不产生 `pd`。
- 导出（`applyExcelStyle`）：`st.pd.l > 0` → `alignment.indent = Math.max(1, Math.round(pd.l / 12))`（`st.padding.l` 也兼容读取）。
- 往返单测（`test-pivot-create.ts` 的 `testIndentRoundTrip`）：`pd.l=12/24` 导出为 exceljs `alignment.indent=1/2`（`styles.xml` 实写 `indent="1"/"indent="2"`），经 `xlsxToSnapshot` 导入回来仍为 `pd.l=12/24` 且保留粗体；外部 `alignment.indent=3` 导入为 `pd.l=36`，再导出仍为 `3`。
- 影响面回归：`test-convert.ts` 通过（退出码 0）、`test-regressions.ts` 121 ok / 0 FAIL。

### 7. `src/pivot/pivotStore.ts` + 接线

**会话记录**（纯函数，按工作簿 unit id）：

- `registerPivotDef(unitId, def)` / `getPivotDefs(unitId)` / `getPivotDefsForSnapshot(unitId)` / `clearPivotDefs(unitId, names?)` / `resetPivotDefsForTests()`。
- `PivotSessionDef = { spec, header: {r,c,v}[], headerRows, rows, cols, hostSheetId? }`：`header` 是创建/刷新时的表头区指纹；`rows/cols` 用于刷新时清旧区域。
- `getSnapshot`（App.tsx）注入 `snap.__pivotDefs`（可序列化副本）与 `snap.__pivotUnitId`（仅当该工作簿有会话定义时）。
- `applyDoc` 对会话恢复快照里的 `__pivotDefs` 重新登记（刷新页面后第一次保存不丢定义）。

**保存时写出（`attachCreatedPivots`）**：

1. 对每条 `__pivotDefs` 先做**撤销联动校验** `hostMatchesPivotHeader(snapshot, def)`：宿主表还在（按表名，找不到再按 `hostSheetId` 跟随会话内改名），且从左上角到表头最后一行的每个格子的值都与创建/刷新时的 `header` 一致；不一致（静态写入被撤销/被改/宿主表被删）**静默丢弃**该定义（不抛错；可传 `onDrop(def, reason)` 观察原因，测试用）。
2. 从快照源表 cellData 按 `spec.source.ref` 抽源网格 `pivotGridFromSnapshot`（源表不存在/引用非法则丢弃）。
3. 调用 PB-1 `attachPivotPackage(zip, spec, grid, { locationRef })`：新缓存 + 新 pivotTable（紧凑布局）+ 六处接线；**`locationRef` 用实际渲染尺寸**（`render.cols × render.rows`，相对 host.cell）覆盖 PB-1 的笛卡尔积估算（见 §10 说明）。
4. 全部挂完后跑 `checkPivotPackage(zip)` 自检；不过则丢弃全部新建透视表、返回原 buffer（静态值保留）。

**保存后收尾（App.tsx + 输出回执）**：

- `snapshotToXlsx` 在 `attachCreatedPivots` 之后，若快照带 `__pivotDefs`，从**最终输出 buffer**重新 `detectPivotTables` + `extractPivotParts`，写入 `setPivotSaveOutput({ unitId, raw, count, sheets, extras? })`。
- 保存成功后 `applyCreatedPivotSaveResult`（`doSave` 写回 / `saveAsNew` saved / `downloaded` 三个成功分支）：`consumePivotSaveOutput(unitId)` → `clearPivotDefs(unitId, names)` 清掉本批会话记录 → 以输出 `raw` / `count` / `sheets` 更新文档的 `pivotRaw` / `pivotCount` / `pivotSheets` 与快照 `__pivots` / `__pivotRaw`（并移除 `__pivotDefs` / `__pivotUnitId`）。输出里没有任何透视时清空文档透视状态。之后再次保存走 A 的「导入透视表保真」路径；重开也是 A 的导入路径。

**创建 API（PB-4 / PB-5 调用）**：

```ts
createPivotTable(specInput: PivotSpec, rawGrid: PivotGrid, options?: CreatePivotOptions): Promise<CreatePivotResult>
interface CreatePivotOptions {
  lang?: Lang;
  sheetBaseName?: string;   // 默认「数据透视表」/「Pivot Table」
  activate?: boolean;       // 默认 true
  register?: boolean;       // 默认 true（登记会话记录，保存时写真透视表）
  workbook?: any;           // 默认当前活动工作簿
}
interface CreatePivotResult {
  sheetName: string; sheetId: string;
  spec: PivotSpec;          // 实际使用：host.sheet=新表名，host.cell 缺省 A1，name 冲突时会加 _2/_3 后缀
  computed: PivotComputeResult; render: PivotRenderResult;
  def: PivotSessionDef; unitId: string;
}
```

- 新工作表名：`数据透视表`，已存在则 `数据透视表_1`、`数据透视表_2`…（自定义 `sheetBaseName` 用 `_1` 后缀）；`spec.host.sheet` 被忽略并替换成新表名，`spec.host.cell` 保留（缺省 A1）。
- 写入：`writePivotRenderToSheet` 把整张渲染结果以 `setValues` 的 `ICellData` 矩阵一次写入（字符串用 `t=1`，因此 `=1+1`、`00123` 这类标签保持文本、不会被当公式/数字解析；每格带完整 Univer 样式 `{bl,bg,pd}`），再设列宽。整个「建表 + 写值/样式 + 列宽」包在一个 `beginSheetpiUndoGroup()` 撤销批次里（浏览器实测撤销 1 步即回到建表前）。
- 本 API 不标记文档 dirty、不弹 toast；PB-4/PB-5 调用成功后自行标记 dirty / 刷新 UI。
- 校验在创建前完成：源表在工作簿中存在、`validatePivotSpec`、值字段能力；失败不建表。

**应用内刷新 API（PB-5 `pivot-refresh` 核心）**：

```ts
refreshPivot(options?: RefreshPivotOptions): Promise<RefreshPivotResult>
interface RefreshPivotOptions {
  name?: string;                        // 省略时刷新当前工作簿全部会话创建的透视表
  lang?: Lang; unitId?: string; workbook?: any;
  importedNames?: string[];             // 已知导入透视表名（PB-5 从 __pivotRaw / 只读列表传入）
  importedTables?: { name?: string }[]; // 或直接传 snapshot.__pivotRaw.tables
  readGrid?: (spec: PivotSpec) => PivotGrid; // 测试覆写
}
interface RefreshPivotResult {
  ok: boolean;
  refreshed: { name: string; sheet: string; rows: number; cols: number }[];
  unsupported: { name?: string; code: "unsupported-imported"|"not-found"|"source-missing"|"host-missing"|"error"; reason: string }[];
  reason?: string;
}
export const refreshPivotTable = refreshPivot; // 别名
```

- 会话内创建的透视表：按会话 `PivotSpec` 用 `readPivotSourceGrid` 从当前源表读数据 → `computeRefreshedPivot`（纯函数，可单测）重算 → 同一撤销批次里先清旧区域再重写静态区/样式/列宽 → 更新会话定义的表头指纹与尺寸。缺失源表/宿主表返回对应 `code`+`reason`。
- 导入的透视表：当前 `parse.ts` 没有行/列/值字段与聚合方式解析，指定 `name` 且命中 `importedNames/importedTables` 时返回 `code:"unsupported-imported"` 与明确原因（「不支持应用内重算：导入透视表的结构解析尚未提供行/列/值字段与聚合方式」）；未指定 name 时在刷新会话表之外把已知导入表列进 `unsupported`。PB-2 合并后按 §8 接口衔接即可接进来。
- 其他导出：`readPivotSourceGrid(workbook, source, lang?)`（按 source 区域读源网格，日期样式的数字会转成显示文本按标签用）；`computeRefreshedPivot(def, grid, {lang?})`；`writePivotRenderToSheet(target, row0, col0, render, {clearRows?, clearCols?})`；`pivotStyleToUniver(style)`（`style.indent` → `pd.l`）。

**PB-4 接入要点**：选区读源网格（建议原始值 + 日期列用显示文本）→ 组装 `PivotSpec`（`name` 建议按工作簿现有透视表数顺延，如 `PivotTable1/2…`；`host.cell` 可传 `"A3"` 或空）→ 调 `createPivotTable(spec, rawGrid, { lang })` → 成功后标记 dirty / 激活新表；预览用 `renderPivotFromGrid(spec, rawGrid)`，按 `cells/colWidths/header` 画。弹窗本身不在 PB-3 范围。

**PB-5 接入要点**：`pivot-create` 用 `readPivotSourceGrid` 或工具层读到的网格 + `createPivotTable`；`pivot-refresh` 调 `refreshPivot({ name, importedNames/importedTables })` 并把 `reason`/`unsupported` 原样返回；`pivot-list` 的会话创建部分读 `getPivotDefs(unitId)`，导入部分读 PB-2 的解析结果。

**PB-6 接入要点**：表头文案/值标题从 `PivotRenderResult.header`（`topLeft` / `valueTitle` / `rowLabels` / `columnLabels` / `grandTotal` / `valueCaptions`）和 `computed.labels` 取；当前静态布局左上角=值标题（有列字段/多值）或行标签（单值无列字段），值列标题是 `dataField@name`（如「求和项:销售额」）；中文聚合前缀与「总计」标签仍是 PB-6 要补的。

### 8. 给 PB-2 的解析接口需求（导入透视表应用内刷新）

PB-3 未改 `src/pivot/parse.ts`。现有导出只能拿到 `pivotTableDefinition` 的 `{name, cacheId, locationRef}` 和缓存定义的 `{sourceSheet, sourceRef, fieldNames}`，无法判断行/列/页/值字段、聚合方式、布局与总计开关，因此导入表刷新返回 `unsupported-imported`。PB-2 合并后，`pivotStore.refreshPivot` 希望 `parse.ts` 提供类似：

```ts
export interface ParsedPivotTableStructure {
  name: string;
  cacheId: string;
  locationRef?: string;
  hostSheet?: string;                 // 由宿主表 rels 调用方已知，可回填
  layout: "compact" | "outline" | "tabular" | "unknown";
  rowFields: { field: string; subtotal?: boolean }[];
  colFields: { field: string }[];
  pageFields: { field: string; selectedItem?: string }[];
  dataFields: { field: string; agg: "sum"|"count"|"avg"|"max"|"min"|"unknown"; caption?: string; showDataAs?: string }[];
  rowGrandTotals: boolean;
  colGrandTotals: boolean;
  /** 不支持应用内重算的原因（分组字段、值显示方式、计算字段/项、外部源等）；空数组=可算 */
  unsupportedReasons: string[];
  /** 对应缓存（共享项）信息，可按 cacheId 关联 */
  cache?: { sheet?: string; ref?: string; fields: string[]; sharedItems?: Record<string, { kind: "s"|"n"|"b"|"e"|"m"; value?: string }[]> };
}
export function parsePivotTableStructure(pivotTableXml: string): ParsedPivotTableStructure;
```

接入方式（合并后 1 个函数即可）：`refreshPivot` 对 `unsupported` 分支调用 PB-2 结构解析 → 若 `unsupportedReasons` 为空，组装 `PivotSpec`（`rows/cols/filters/values` 用 field+caption+agg，`layout:"compact"`、三个总计开关取解析值、`source` 取 cache 的 sheet/ref、`host` 取当前宿主表 + locationRef 左上角；caption 缺省时用 `defaultValueCaption(field, agg, lang)`）→ 读源网格 → `renderPivotFromGrid` 重写静态区（复用 `writePivotRenderToSheet`，锚点用原 location 左上角；清旧区域按 locationRef 跨度）。另外若解析器能提供 `pivotTable@name → hostSheet` 与 `locationRef`，可顺便支持导入表的名称/定位展示。

### 9. 测试结果

**Node 套件（最终复跑）**：

| 套件 | 结果 |
|---|---|
| `pnpm exec tsc --noEmit` | 干净 |
| `scripts/test-pivot-create.ts` | **360 通过 / 0 失败**（原 213 + PB-3 147） |
| `scripts/test-pivot.ts` | 61 通过 / 0 失败 |
| `scripts/test-pivot-package.ts`（先生成夹具） | 57 通过 / 0 失败 |
| `scripts/test-convert.ts` | 跑完无失败（退出码 0） |
| `scripts/test-regressions.ts` | 121 ok / 0 FAIL |
| `scripts/test-confirm-undo.ts` | 61 passed / 0 failed |
| `scripts/test-i18n.ts` | 22 通过 / 0 失败 |
| `scripts/test-i18n-live.ts` | 7 通过 / 0 失败 |
| `scripts/test-ai-prompt-guard.ts` | 8 通过 / 0 失败 |
| `scripts/test-regress-assistant.ts` | 236 ok / 0 FAIL |
| `scripts/test-regress-files-summary.ts` | 112 ok / 0 FAIL |
| `scripts/test-chart-wizards.ts` | 155 ok / 0 FAIL |
| `scripts/test-feature-toggles.ts` | 38 通过 / 0 失败 |

`test-pivot-create.ts` 新增的 PB-3 用例覆盖：计数/求和/平均/最大/最小对空白与文本的规则；非数值列能力校验（仅计数、求和抛错）；与 summary.ts 同口径对拍（行字段+列字段+求和/计数，逐叶格/小计/总计/行总计）；小计与总计位置；多值+列字段列展开顺序；多行字段小计/关小计；紧凑布局渲染（表头三格、内层缩进一级、外层标签只写一次、小计落分组行、总计行、无列字段单行表头、多值三行表头、总计开关、列宽含缩进）；完整组合下渲染尺寸与 `estimatePivotLayout` 一致；`pd.l` ↔ `alignment.indent` 双向往返；创建→`snapshotToXlsx` 输出含全部透视部件且再解析仍是透视表（`checkPivotPackage` 通过、`__pivotRaw` 可提取、location 按实际尺寸 A3:D10）；撤销联动（表头被撤销/被改/宿主表被删→静默丢弃；只改数据区→保留）；会话记录与刷新核心（新增/覆盖/清理/快照抽网格/重算后静态值、小计、总计、表头指纹更新）。

**浏览器探针（dev server 5211 + headless Chrome CDP，Univer 1.4.0）**：

- **GETPIVOTDATA 探针**：见 §3，三条全中。
- **创建/刷新 API 探针**（`createPivotTable` / `refreshPivot` / `getSnapshot` / `snapshotToXlsx`）：新表名「数据透视表」；A3 起静态值 8 行 × 4 列正确（东区 150/200/350、甲 100/200/300、乙 50/0/50、西区 70/80/150、甲 70/80/150、总计 220/280/500）；表头样式 `{bl:1,bg:{rgb:"#D9E1F2"}}`、内层标签 `{pd:{l:12}}`、总计行 `{bl:1}`、列宽 107；`undoProbe()` 创建后 `undos:1`（撤销分组内 11 个 mutation 合并一步）；`getSnapshot()` 带 `__pivotDefs:1` 且 `__pivotUnitId === wb.getId()`；改源数据后 `refreshPivot({name})` 返回 `ok:true`，静态值更新（东区 Q1 150→1050、总计 1120/280/1400）；`snapshotToXlsx` 输出 `detectPivotTables: count 1, sheets:["数据透视表"]`、`extractPivotParts` tables location `A3:D10`、回执 `{count:1, hasRaw:true}`；第二次创建得「数据透视表_1」。
- **文本安全 + 撤销联动探针**：源标签 `=1+1`、`00123` 写入后 `{v:"=1+1",t:1,hasF:false}`、`{v:"00123",t:1}`（保持文本，不解析公式/数字）；创建后保存输出 detect count=1；调用 Univer 撤销后宿主表消失，再 `getSnapshot`+`snapshotToXlsx` 输出 detect count=0（定义因宿主/表头校验被静默丢弃）。
- **App 保存流程探针**：创建后编辑源表一格 → 点保存 → 浏览器下载确认 → 抓取 blob：25909 字节，`detectPivotTables` count=1、raw table `PivotTable1` @ `数据透视表` location `A3:D10`；保存成功后 `getPivotDefs(unitId)` 长度 0（会话记录已清）、`getSnapshot().__pivotDefs` 为 0；**第二次保存**仍输出含 pivot 的 xlsx（count=1，location A3:D10），证明已采纳输出 `__pivotRaw` 并走 A 保真路径。

**e2e**：`SHEETPI_URL=http://localhost:5211/ /usr/bin/python3 scripts/e2e.py` 本轮跑到 **295 ok / 10 FAIL** 后在尾段因 headless Chrome 连接被重置（`ConnectionResetError`，e2e.py:2444）中止；10 条 FAIL 与既有尾段抖动清单一致（底部求和 pill / 万元 / 亿元、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行）。透视相关段全部通过：提示条、15.7c、15.7c2 8 项（另存下载 43685 字节、pivotTable 部件、`refreshOnLoad="1"`、`<pivotCaches>`、Content_Types/rels、编辑值）。另：首次 e2e 在 15.7e 首次触发 sql.js 依赖预构建导致 Vite 整页 reload 而中止（131 ok / 0 FAIL），重启 dev server 预构建后复跑得到上述结果。

### 10. 已知限制与遗留

1. **缺失组合（非笛卡尔积）**：`render/compute` 只输出数据里实际出现的行/列组合；PB-1 的 `estimatePivotLayout` 用 sharedItems 唯一值数相乘估算（笛卡尔积）。完整组合下两者已对齐并有单测；有缺失组合时 `attachCreatedPivots` 用 `locationRef` 覆盖成实际渲染尺寸（如 A3:D10），避免 XML 与静态区不一致。PB-1 自身估算未改。
2. **`rowSubtotals=false` 的静态布局**：v1 只输出叶子行（尺寸与 PB-1 估算/`firstDataRow` 口径一致），不额外输出外层分组标题行；v1 默认 `rowSubtotals=true`（Excel 紧凑默认），若后续要支持无小计但仍显示外层标签，需要先和 PB-1 的 location 行数约定对齐。
3. **页字段（`spec.filters`）**：compute/render v1 不按页字段筛选，也不在静态区画页字段行；XML 仍按 PB-1 写 `pageFields`。Excel 打开刷新时若出现页字段占位行，静态区可能被覆盖/下移；v1 不提供页字段选择（写在已知限制，PB-4 可先不暴露筛选区或后续包补）。
4. **多列字段**：静态表头把列字段组合用 `" / "` 连在一行（PB-1 的 `pivotHeaderRowCount` 未为多列字段增加行数）；单列字段与 F3 一致。
5. **空组数值**：求和 = 0、平均/最大/最小 = 空白（null），与 summary.ts 口径一致；Excel 对某些「无数据」的子项×列组合可能显示空白而非 0，静态值与刷新后的显示可能有这一差异（数值语义一致）。
6. **数值格式**：v1 不继承源列格式，默认 General（不写 `numFmt`）；表头底/粗体/缩进是固定样式，不做主题化。
7. **导入透视表应用内刷新**：当前返回 `unsupported-imported`，待 PB-2 结构解析合并后按 §8 接口衔接；未改 `parse.ts`。
8. **日期列**：`PivotGrid` 约定由调用方把日期列转成显示文本；`readPivotSourceGrid` 对「数字但显示文本像日期」的格做了启发式转换；`attachCreatedPivots` 从快照抽源网格时使用快照原始值（日期列在 XML 共享项里可能是序列号，Excel `refreshOnLoad=1` 刷新后会按显示文本重排）。
9. **创建 API 的职责边界**：不标记 dirty / 不弹 toast / 不做 PivotModal；`spec.name` 仅在本次会话记录内自动去重（`_2` 后缀），与导入透视表同名时需调用方（PB-4/PB-5）保证工作簿内唯一；重命名源表后若未同步 `spec.source.sheet`，保存会因源表缺失丢弃定义；宿主表改名在会话内按 `hostSheetId` 跟随。
10. **撤销联动**：撤销静态写入不会立刻删会话记录（同图表口径，定义不进撤销栈）；保存时由表头指纹校验静默丢弃，保存成功后再清会话记录。
11. **App 会话恢复**：`applyDoc` 会从恢复快照的 `__pivotDefs` 重新登记会话定义；该路径按代码逻辑实现、未做 IndexedDB 恢复的浏览器端到端实测。
12. **e2e**：尾段 10 条既有 FAIL 与 headless renderer 连接重置为环境既有现象，未在本包修；透视段全绿。
13. **i18n 新增键**：规划 §5.3 只点名表头文案「行标签」「列标签」，实际实现另加了 `pivot.grandTotal/blankLabel/sheetName/sheetNameN/err.*/refresh.*`（zh/en 同增，tsc 与 i18n 测试通过）；中文前缀/汇总标签识别仍归 PB-6。

### 11. 与规划的偏差 / 补充说明

1. **`attachCreatedPivots` 精确 `locationRef`**：PB-1 `estimatePivotLayout` 基于 sharedItems 计数（笛卡尔积），PB-3 对有缺失组合的数据用渲染尺寸覆盖 `locationRef`；完整组合下结果相同（单测断言一致）。
2. **表头行数**：严格采用 PB-1 `pivotHeaderRowCount`（1 + 有列 + 多值），无列字段多值为两行表头（值标题|列标签，行标签|值标题们），与多值+列字段的三行表头区分；单值无列字段仍是一行「行标签|值标题」。
3. **缩进单位**：取 12px/级（`PIVOT_INDENT_PX`），满足 `pd.l` ↔ `alignment.indent` 往返与每级一档；后续如需更大/可视调档只改常量即可同步双向映射与渲染。
4. **创建 API 命名/返回**：`createPivotTable` 忽略传入的 `host.sheet`（固定新表）、`host.cell` 缺省 A1；返回实际 `spec`（含自动去重后的 name）。
5. **保存流程**：`snapshotToXlsx` 只负责在最终输出 buffer 上重新提取元数据并写入模块级回执；清会话记录与采纳 `__pivotRaw` 放在 App 保存成功分支（写回/另存/下载）执行，避免保存失败提前清空。

## PB-3×PB-2 集成（分支 hz915/pivot-integrate）

> PB-2（main 侧，`53b484d`）与 PB-3（`hz915/pivot-pb3`，基于 `b8dd6e6`）并行开发后合入：`git merge --no-ff hz915/pivot-pb3`，合并提交落在 `hz915/pivot-integrate`，验收后再并回 main。本节记录冲突解决、取舍、门禁与冒烟。

### 1. 冲突清单与解决方式（4 文件 / 6 hunk，全部并集，无删减用例）

| 文件 | hunk | 解决 |
|---|---|---|
| `scripts/test-pivot-create.ts` | ①用例大 hunk（PB-2 解析用例 436 行 vs PB-3 引擎/渲染用例 762 行） | **并集**：两边函数集完全不相交（PB-2：`testPivotParserFixtures`/`testPivotParserRecalcSupport` 及夹具常量；PB-3：`testComputeAggregations`/`testComputeVsSummaryAndLayout`/`testCompactRender`/`testIndentRoundTrip`/`testCreatedPivotSaveAndUndo`/`testPivotStoreAndRefreshCore` 及网格常量），全保留；`main()` 按板块顺序调用全部 8 个函数 |
| 同上 | ②`main()` 调用区 | 两边调用合并，加板块注释区分 PB-2 / PB-3 |
| `src/App.tsx` | ①导入区 | 两边导入并存：PB-2 `pivot/parse` + PB-3 `pivot/pivotStore` |
| 同上 | ②收尾函数区 | 两边函数并存：PB-2 `openPivotInfo`/`closePivotInfo`（提示条「查看」→`PivotInfoModal`）+ PB-3 `applyCreatedPivotSaveResult`（保存成功采纳输出 `__pivotRaw` 并清会话记录）；互补功能，互不改动 |
| `src/i18n/zh-CN.ts` / `en-US.ts` | 各 1 | 两边 `pivot` 键合并为**单一块**（zh/en 结构一致）：PB-3 的 `blankLabel/columnLabels/err.*/grandTotal/refresh.*/rowLabels/sheetName/sheetNameN` + PB-2 的 `view/info.*`；**无重名键，未改名**，按字母序排 |

合并产物修复两处（均为 git 合并机制问题，非语义冲突）：

1. **重复导入**：PB-2 的 `import { xlsxToSnapshot } from "../src/convert"` 与 PB-3 的 `import { detectPivotTables, extractPivotParts, snapshotToXlsx, xlsxToSnapshot } from "../src/convert"` 在自动合并后并存，删掉单独一条（TS 2300 重复标识符）。
2. **被公共尾行吞掉的收尾大括号**：大 hunk 两边各以「最后一个函数的 `}`」结尾，git 把该行当公共后缀只保留一份（归了 PB-3 侧），导致 PB-2 `testPivotParserRecalcSupport` 缺收尾 `}`（esbuild 报 Unexpected EOF；`tsc --noEmit` 因 tsconfig 不含 `scripts/` 未能兜住）。已补回。

无「两分支对同一行为真正打架」的情况：提示条 DOM 上 PB-2 只在原结构上**追加**「查看」按钮（关闭按钮 `×` 保持 DOM 第一位，现有 e2e 15.7c 的 `.pivot-notice button` 首命中仍是 `×`，行为不变）；保存流程里 PB-2 的导入保真收尾（`applyPivotSaveResult`）与 PB-3 的会话创建收尾（`applyCreatedPivotSaveResult`）作用于不同的 snapshot 字段（`__pivotRaw`/`__pivots` vs `__pivotDefs`/`__pivotUnitId`），顺序执行互不覆盖。

### 2. 门禁结果（合并后）

| 命令 | 结果 |
|---|---|
| `pnpm exec tsc --noEmit` | 干净（0 错误） |
| `scripts/test-pivot-create.ts` | **792 通过 / 0 失败**（= 213 基础 + PB-2 新增 432 + PB-3 新增 147；PB-2 分支单跑 645、PB-3 分支单跑 360，两边用例无一删减） |
| `scripts/test-pivot.ts` | 61 通过 / 0 失败 |
| `scripts/test-pivot-package.ts`（先生成夹具） | 57 通过 / 0 失败 |
| `scripts/test-convert.ts` | 通过（退出码 0） |
| `scripts/test-regressions.ts` | 121 ok / 0 FAIL |
| `scripts/test-confirm-undo.ts` | 61 passed / 0 failed |
| `scripts/test-i18n.ts` | 22 通过 / 0 失败 |
| `scripts/test-i18n-live.ts` | 7 通过 / 0 失败 |
| `scripts/test-ai-prompt-guard.ts` | 8 通过 / 0 失败 |
| `scripts/test-regress-assistant.ts` | 236 ok / 0 FAIL |
| `scripts/test-chart-wizards.ts` | 155 ok / 0 FAIL |
| `scripts/test-feature-toggles.ts` | 38 通过 / 0 失败 |
| `vite build` | 通过（仅有既有体积/动态导入提示；新增一条 `pivotStore.ts` 动态导入 `appHelpers.ts` 与静态导入并存的提示，不影响分块与运行） |

夹具先行：`make-pivot-fixtures.ts`、`make-pivot-a-check.ts`、`make-test-xlsx.ts`、`make-big-xlsx.ts`（e2e 依赖后两者，新 worktree 需生成）。

### 3. 浏览器冒烟（dev server 5223 + headless Chrome CDP，临时脚本未入库，28 通过 / 0 失败）

- **PB-2「查看」弹窗**：F3.xlsx 导入后提示条出现（「检测到 1 个数据透视表…」）→「查看」按钮点击打开 `PivotInfoModal` → 内容含 `PivotTable1 / 求和项:销售额 / 计数项:销售额 / 订单明细 / 区域 / 产品 / 季度` →「关闭」按钮与 Esc 均能关闭、可重复打开。
- **PB-3 创建→静态区→单步撤销→另存**：F1.xlsx 载入后 `pivotGridFromSnapshot` 读 `订单明细!A1:D121`（121 行）→ `createPivotTable(spec, grid)` 创建 `PivotTable9`（区域×求和项:销售额）→ 静态区紧凑布局正确（`行标签 | 求和项:销售额`，华北 227427 / 华东 173548 / 华南 221764 / 总计 622739）→ `undoProbe` 撤销栈顶一个批次合并 7 个 mutation → **单步 `api.undo()` 后宿主表消失（撤销联动生效）** → `api.redo()` 后恢复 → `getSnapshot` 带 `__pivotDefs:1` 且会话记录 `getPivotDefs=1`，同一快照上 PB-2 `parsePivotsFromRaw` 解析出导入透视 `PivotTable1`（两包 API 同树可用）→ `snapshotToXlsx` 另存输出 49774 字节，含**两张**透视表部件（`pivotTable1.xml`=F1 导入 + `pivotTable2.xml`=新建）与两个缓存定义，`[Content_Types].xml` 注册齐全，新建表缓存带 `refreshOnLoad="1"`（SaveData=0）。
- **e2e**：`SHEETPI_URL=http://localhost:5223/ /usr/bin/python3 scripts/e2e.py`，RUN1 因 sql.js 依赖首跑预构建触发 Vite 整页 reload 在 131 ok 中止（与 PB-3 包当时的首跑现象一致，属环境时序非回归）；重启 dev server 复跑 **330 ok / 11 FAIL**，与既有基线（330 ok / 11 FAIL 尾段抖动）**逐条一致**（底部求和 pill / 万元 / 亿元、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格），无新增失败；透视相关段（15.7c 提示条、15.7c2 编辑另存含 pivotTable 部件 / refreshOnLoad / pivotCaches / 编辑值）全部通过。

### 4. 给 PB-4 的接口现状（同一棵树上全部可用，冒烟已实测）

- PB-2 解析接口：`parsePivotsFromRaw` / `parsePivotsFromSnapshot` / `buildPivotList` / `pivotListFrom*`、`ParsedPivot` 类型——已与 PB-3 引擎共存于同一快照管线（冒烟里同一 `getSnapshot()` 上先 `parsePivotsFromRaw` 出导入透视、再 `getPivotDefs` 出会话创建透视）。
- PB-3 创建接口：`createPivotTable(spec, grid, { lang })` / `renderPivotFromGrid` / `refreshPivot` / `readPivotSourceGrid` / `pivotGridFromSnapshot` / `getPivotDefs`——浏览器内动态 `/src/pivot/pivotStore.ts` 导入调用全通。
- i18n：`pivot.*` 单块合并后 zh/en 键对称（`test-i18n` 22 项过），PB-4 直接 `t("pivot.view")` / `t("pivot.info.*")` / `t("pivot.err.*")` 取词。
- 提示条：PB-4 做 PivotModal 时「查看」按钮（`.pivot-view-btn`）与 `openPivotInfo` 已在 App.tsx 就位，可直接复用或替换目标弹窗。
- `refreshPivot` 对导入透视仍返回 `unsupported-imported`（文案指向 PB-2 解析器接口）；按解析结果重算导入透视属后续包工作，本合并不动（保 PB-2 导入保真优先）。
## PB-6：GETPIVOTDATA 中文标签层

> 日期：2026-12-15 ｜ 执行：Orca worker（`task_51fd726335db`，dispatch `ctx_957555d397e8`）
> 分支：`hz915/pivot-pb6`（基于 hz915/pivot-pb3 tip `0d8b4c0`；未 push、未 bump、未碰 main）
> 规划依据：`docs/plan-20261215-pivot.md` §5.2.7 / §6 PB-6 行。测试数据仍为自造通用假数据。

### 1. 探针结论：能否覆盖已注册的同名 GETPIVOTDATA 执行器 —— **能**

- **机制**：`FunctionService.registerExecutors` 就是 `map.set(func.name, func)`（plugin-BO47k05w.js:6147-6151），后注册同名执行器直接覆盖先注册的；公式求值时按 token 现取 `getExecutor(functionName)`（:10808 等），不在 AST 里绑死实例。因此在 `registerSheetPiFormulas`（任何 GETPIVOTDATA 公式计算之前）拿 `IFunctionService` 重新注册同名实例即可生效。
- **实现前提的核验（与规划的一处出入）**：上游的 `Getpivotdata` 类**没有**从 `@univerjs/engine-formula` / `@univerjs/preset-sheets-core` 导出（运行时 `import *` 实测两个包的导出键里都没有它；规划 §5.2.7 说「经 export * 已可用」不成立）。解法：继承公开导出的 `BaseFunction`（`name="GETPIVOTDATA"`、`minParams=2`、`maxParams=254`、`needsReferenceObject=true`），按上游行为自己实现 `calculate` —— 这正是本包要做的「扫描与匹配换成 SheetPi 自己的实现」。
- **浏览器探针（dev server + headless Chrome，Univer 1.4.0）**：应用启动即完成覆盖（`customFormulas.registerSheetPiFormulas` → `registerSheetPiPivotData(api)`，返回 true，重复调用幂等）；中文公式 `=GETPIVOTDATA("销售额", A1, "区域","华东")`（覆盖前 `#REF!`）返回 300，`=GETPIVOTDATA("求和项:销售额", A1)` 返回总计 450 —— 证明同名覆盖生效且双语标签生效。Node 侧另用假 IFunctionService 单测覆盖注册/兜底/失败路径（见 §4）。

### 2. 实现要点（`src/pivot/getpivotdata.ts`，451 行）

- **匹配路径照抄上游三条**（plugin-BO47k05w.js:32093-32143）+ 辅助路径全部保留：表格列 `findTabularPivotRow`、缩进祖先 `hasPivotIndentation`/`findIndentedPivotRow`（`pd.l`，与 PB-3 静态布局配套）、顺序兜底 `findSequentialPivotRow`；列字段列匹配 `findPivotColumnItemMatch`、无行字段 `findRowlessPivotRow`、总计行 `findGrandTotalRow`、无效项过滤 `isInvalidPivotItem`。纯函数 `visiblePivotGet(reader, anchorRange, dataField, fieldPairs)` 导出供 Node 单测。
- **双语标签表**：
  - 值字段标题：`求和项:`/`计数项:`/`平均值项:`/`最大值项:`/`最小值项:`（半角/全角冒号都认）↔ 上游英文前缀表 `Sum of / Count of / Average of / Max of / Min of / Product of / Count numbers of / Stddev of / Stddevp of / Var of`；`pivotAggregateSourceName("求和项:销售额") → "销售额"`，源字段名与显式值标题两种写法都能命中 `dataField`。
  - 小计行：`<标签> 汇总`（空格可有可无）↔ `<label> Total`；小计标签同样计入「无效检索项」（照上游 ` TOTAL` 后缀语义）。
  - 总计：`总计` ↔ `Grand Total`。
  - 日期分组字段：`年` ↔ `YEAR`（顺序兜底里的「非年项命中后清年项」语义照抄）。
- **运行时 reader**：照上游 `PivotCellReader`——文本读运行时值优先、缩进读 cellData 存量样式（`style.pd.l`，PB-3 写入的 `pd.l=12` 即被识别）；`value()` 走 `anchor.getCellValueObject`。
- **扫描上限**：维持上游 200 行 × 50 列（`PIVOT_SCAN_ROW_LIMIT` / `PIVOT_SCAN_COLUMN_LIMIT` 导出），v1 接受。
- **接线**：`src/customFormulas.ts` 的 `registerSheetPiFormulas` 末尾调用 `registerSheetPiPivotData(api)`（`_injector` / `__getInjector()` 两条 DI 路径，`deleteFormulaAstCacheKey("GETPIVOTDATA")` 兜底清缓存；失败仅 console.warn，不影响 PIVOT/WHERE）。未改上游包、未改 `src/pivot/{model,xml,compute,render,pivotStore}.ts`、未改 parse.ts/model.ts。

### 3. 浏览器冒烟（dev server 5227 + headless Chrome）

| 工作表（锚点） | 公式 | 期望 | 实测 |
|---|---|---|---|
| 透视A（无列字段，锚点 A1=行标签、同行右格=值标题） | `=GETPIVOTDATA("求和项:销售额", A1, "区域", "华东")` | 300 | **300** |
| 透视A | `=GETPIVOTDATA("求和项:销售额", A1, "区域", "华东", "产品", "产品 A")`（带内层项） | 90 | **90** |
| 透视A | `=GETPIVOTDATA("求和项:销售额", A1, "产品", "产品 A")` | 90 | **90** |
| 透视A | `=GETPIVOTDATA("求和项:销售额", A1)`（总计） | 450 | **450** |
| 透视B（有列字段，锚点 A1=值标题） | `=GETPIVOTDATA("求和项:销售额", A1, "区域", "华东", "季度", "Q1")` | 150 | **150** |
| 透视EN | `=GETPIVOTDATA("Sales", A1, "Region", "East")`（英文不回归） | 300 | **300** |
| 透视EN | `=GETPIVOTDATA("Sum of Sales", A1)` | 450 | **450** |

已知怪癖（上游继承，非本包引入）：带列字段布局里只给行字段、不给列项的查询（如透视B `("求和项:销售额", A1, "区域","华东")`）会解析到行标签列返回标签文本——上游对 `resolvedColumn` 的默认就是 `dataColumn`（锚点列）。带列字段时请像上表那样带上列项查询；PB-7 的 G-B 用例如遇到可按此调整或与协调者确认是否要在后续包里加「列字段缺省 → 总计列」的扩展。

### 4. 测试

- 新增 `scripts/test-pivot-getpivotdata.ts`（352 行）：**49 通过 / 0 失败**（`pnpm exec tsx scripts/test-pivot-getpivotdata.ts`）。中文标签用例 12 条（值标题/源字段名、显式「求和项:销售额」、缩进祖先内外层、总计、表格布局小计无空格+带空格、无效小计项、列字段路径、无行字段、年字段命中+清年项）；英文标签用例 11 条（同形状全覆盖，上游行为不回归）；另有值字段标题前缀表 16 条（zh 五前缀×半/全角、en 五前缀、非聚合标题 null）、扫描上限 2 条、IFunctionService 覆盖注册 7 条（`_injector`/`__getInjector`/无服务 false）。
- 回归：`test-regressions.ts` 121 ok / 0 FAIL；`test-regress-assistant.ts` 236 ok / 0 FAIL（任务点名的两项）；顺带 `test-pivot-create.ts` 360/0、`test-convert.ts` 通过（退出码 0）、`test-ai-prompt-guard.ts` 8/0、`test-i18n.ts` 22/0；`pnpm exec tsc --noEmit` 干净。

### 5. 已知限制与遗留

1. **扫描上限 200 行 × 50 列**：上游写死，v1 接受（超大透视表的 GETPIVOTDATA 可能 `#REF!`）。
2. **带列字段 + 仅行条件查询返回标签文本**：上游 `resolvedColumn` 默认锚点列的怪癖（§3），双语一致；未在本包「顺手修」，如需「列字段缺省→总计列」语义请开新包确认 Excel 真实语义后实现。
3. **`Getpivotdata` 类不可导入**：规划假设不成立（§1），已按 `BaseFunction` 子类实现；若未来 Univer 导出该类，可无缝换基类。
4. **公式描述**：未给 GETPIVOTDATA 重新注册 `registerDescriptions`（沿用上游英文描述）；如需中文函数说明可在后续包补。
5. **PB-7**：e2e 新段与三端/应用内 G-B 验证未做（本包边界）；带列字段锚点的查询写法见 §3 的怪癖说明。

## PB-4：四区创建 UI（PivotModal + pivotWizard）与 App 接线

> 日期：2026-12-15 ｜ 执行：Orca worker（`task_a01f69da0da2`，dispatch `ctx_619456f4878d`）
> 分支：`hz915/pivot-pb4`（基于 main `8a6e9ab`；未 push、未 bump 版本、未碰「进度记录」）
> 规划依据：`docs/plan-20261215-pivot.md` §5.2.4 / §5.3 / §5.5 / §6（PB-4 行）；PB-3 契约见本文上一节。
> 测试数据全部为脚本自造的通用假数据（东区/西区、甲/乙、Q1/Q2、100/200 等），无任何真实业务数据。

### 1. 提交索引

| 提交 | 内容 |
|---|---|
| `f27d509` | 代码：`src/modals/PivotModal.tsx`、`src/features/pivotWizard.ts`、`src/App.css`（只追加）、i18n `pivot.modal.*` 等新键（zh/en）、`src/ui/icons.tsx` pivotGrid 图标、`scripts/test-chart-wizards.ts` 补 pivotWizard 纯函数断言 |
| `0363db3` | 代码：`src/App.tsx` 接线；`scripts/e2e.py` 新段 15.7c3（16 项检查） |
| `8ceb044` | 修复：弹窗菜单 portal 冒泡误关弹窗、`buildPivotSpec` host 占位空串导致校验恒抛（两处都是无头冒烟发现） |
| 本文所属提交 | 文档：本节 |

### 2. 文件清单

| 文件 | 性质 | 内容 |
|---|---|---|
| `src/modals/PivotModal.tsx` | 新增 | 照 SummaryModal 模式：字段云（num/txt 配色 + 角色徽标）+ 私有 FieldMenu（Popover，筛选/列/行角色切换、五档聚合、清除该字段）、四个投放区（筛选/列/行/值，值芯片带聚合下拉、非数值列禁非计数项）、确认前前 8 行 × 6 列实时预览（直接调 `renderPivotFromGrid`）、能力校验警示条、Esc/遮罩关闭。菜单是 modal-mask 的**兄弟节点**（见 §5 坑 1） |
| `src/features/pivotWizard.ts` | 新增 | `onOpenPivotWith`（稀疏模式转「汇总表」并提示、`ensureSummarySelection` 扩选 + `summaryFields` 同款标题行判定、`readPivotSourceGrid` 读源网格、20 万格上限）、`onBuildPivotWith`（能力拦截 → `createPivotTable` → dirty + toast）、纯函数 `buildPivotSpec` / `pivotFieldNumFlags`（Node 可测，`summaryFields`/`getAPI` 走动态 import 避免拉进 CSS） |
| `src/App.tsx` | 改 | `showPivot` / `pivotCfg` / `pivotFieldsState` / `pivotFieldTypes` / `pivotSource` / `pivotFieldMenu` 状态；工具栏按钮在「Σ 汇总」旁、同受 `has("summary")` 控制（不新增开关）；`nextPivotName` 取导入表名（`parsePivotsFromRaw`）+ 会话记录之外未用的 `PivotTable{n}`；Esc 统一关闭与伴随浮条 guard 加 `showPivot`；弹窗渲染在 SummaryModal 之后 |
| `src/App.css` | 改 | 只追加：`.pivot-zones` 四区网格、`.pivot-live-preview` 预览表格、`.pivot-agg-select`、`.pivot-warning`（含深色主题）、`.pivot-preview-empty/foot/title`、`.pivot-modal` 宽度 |
| `src/i18n/zh-CN.ts`、`en-US.ts` | 改 | 并入既有 `pivot` 单块：`modal.*`（title/hint/filterHint/preview*/fieldsTitle/create/errSpec/aggTitle）、`sparseFallback`、`toast.created`、`err.needTwoRows/needValue/nonNumericFieldDisabled/tooLarge/tooManyValues`；`app.menu.pivot`。复用既有键：`fieldMenu.role/rowField/colField/clear`、`sumModal.*` 徽标与移动、`pivot.info.none/filters/columns/rows/values`、`chartWizard.noSummaryArea/selectHeaderArea` |
| `src/ui/icons.tsx` | 改 | 新增 `pivotGrid` 图标（表格 + 分组格线条，追加不改既有） |
| `scripts/test-chart-wizards.ts` | 改 | 补 `testPivotWizardSpec`：数值启发式（千分位算数值、纯整数编号/YYYYMM 算文本）、`buildPivotSpec` 映射/caption/布局默认、`validatePivotSpec` 通过与同字段双区拦截、能力校验（数值列五档全开、文本列仅计数、原因带字段名）。155 → **167 ok / 0 FAIL** |
| `scripts/e2e.py` | 改 | 新段 15.7c3（见 §4） |

### 3. 交互流程与预览契约实现

**流程**：选区（单格/单行自动扩到数据区，合并大标题行跳过——沿用 `onOpenSummaryWith` 的做法）→ 工具栏「数据透视表」→ `onOpenPivotWith`：
1. 稀疏（大文件）模式：toast「已为你打开汇总表」并直接转 `onOpenSummary`（规划 v1 边界）；
2. 读源：`ensureSummarySelection` 扩选 → `summaryFields` 判表头 → 标题行跳过 → `readPivotSourceGrid`（原始值 + 日期列显示文本启发式，与创建走同一份网格）→ 20 万格上限拦截；
3. 弹窗内拖配（点字段芯片开菜单选角色/聚合；值芯片上有聚合下拉，非数值列的非计数项 disabled）；
4. 预览：`useMemo` 里 `buildPivotSpec` → `renderPivotFromGrid`，按 `cells` 画前 8 行 × 6 列——`style.bg` 即表头底色、`style.indent` 换算 `padding-left`、`null` 画占位点；同一 memo 顺带跑 `pivotValueFieldCapabilities` 与 `validatePivotSpec`，违规给警示条并禁用创建按钮；
5. 确认：`onBuildPivotWith` 再拦一次能力 → `createPivotTable`（PB-3 的 API：新表「数据透视表/_N」、值+样式+列宽一个撤销批次）→ **dirty + toast 由本包补**（PB-3 不管这两件事）。

**预览一致性（契约：预览必须与写进工作表的结果一致）**：预览与创建共用同一份 `renderPivotFromGrid(spec, grid)` 输出——预览读 `render.cells`，创建走 `writePivotRenderToSheet(render)`，天然同源。无头冒烟做了实match：页面里 `import('/src/pivot/render.ts')` 按同一 spec/grid 算期望值，与**预览 DOM**（8×6 窗口，文本/表头底色/缩进 padding）和**最终静态区**（10×7 全量 `getDisplayValues`）三方逐格比对，**两处 mismatches 均为 0**；静态区样式实读 A1 = `{bl:1,bg:{rgb:"#D9E1F2"}}`、内层标签 A5 = `{pd:{l:12}}`。

**透视表命名**：`nextPivotName()` 在 App 侧合并「导入透视表名（`parsePivotsFromRaw(doc.pivotRaw)`）+ 本会话 `getPivotDefs`」取未用的 `PivotTable{n}`；`createPivotTable` 内部还会对会话记录再去重一次（`_2` 后缀）。

### 4. 测试结果

| 门禁 | 结果 |
|---|---|
| `pnpm exec tsc --noEmit` | 干净（strict + noUnusedLocals） |
| `scripts/test-chart-wizards.ts` | **167 ok / 0 FAIL**（原 155 + PB-4 12 项） |
| `scripts/test-pivot-create.ts`（先生成夹具） | 792 通过 / 0 失败（不退步） |
| `scripts/test-pivot-package.ts` | 57 通过 / 0 失败 |
| `scripts/test-regressions.ts` | 121 ok / 0 FAIL |
| `scripts/test-confirm-undo.ts` | 61 passed / 0 failed |
| `scripts/test-i18n.ts` / `test-i18n-live.ts` | 22 / 7 通过，0 失败（zh/en 新键对称） |
| `scripts/test-ai-prompt-guard.ts` | 8 通过 / 0 失败 |
| `scripts/test-feature-toggles.ts` | 38 通过 / 0 失败（复用 summary 开关，无新增） |
| `vite build` | 通过（仅既有 INEFFECTIVE_DYNAMIC_IMPORT 提示，新增 `pivotWizard→summary/univer` 动态导入与静态导入并存，不影响分块） |
| **e2e 全量**（dev server 5233） | **346 ok / 11 FAIL**——与既有基线（330 ok / 11 条尾段抖动）**逐条一致**，346 = 330 + 新段 16 项，无新增失败。首跑因 sql.js 依赖预构建触发 Vite 整页 reload 在 131 ok 中止（既有环境现象），重启 dev server 复跑得到上述结果 |
| **无头冒烟**（headless Chrome + CDP 探针，临时脚本未入库） | 两个行字段 + 一个列字段 + 两个值字段：五次芯片配置全成、预览 8×6 与期望渲染逐格一致（0 mismatch）、创建「数据透视表」10×7 静态区与期望渲染逐格一致（0 mismatch，总计 1060/计数 11 位置正确）、表头样式/缩进如上、**`api.undo()` 单步后宿主表消失、`api.redo()` 恢复** |

**e2e 15.7c3 覆盖**：选区 → 工具栏按钮打开弹窗 → 空态预览 → num 芯片标识 → 行/列/值三次菜单配置 → 预览含表头（求和项:销售额 / 列标签 / 总计）→ 创建可点 → 确认后弹窗关、新表出现、文档 dirty → 静态区六格抽查（表头两行 + 东区 610 / 西区 450 / 总计 1060）→ Esc 关 → 回源表重选区重开 → Esc 再关 → 用例文档不保存清理。

### 5. 已知限制与遗留

1. **弹窗菜单必须挂在 modal-mask 外**：React portal 的点击事件沿 **React 树**冒泡（不是 DOM 树）——菜单放进 mask 里会把每次菜单点击冒泡成 mask 的「关闭弹窗」。首版踩了这坑（首个角色选完弹窗即消失），已改为 mask 的兄弟节点（与 App 顶层 FieldMenu 摆放一致）。后续给弹窗内嵌 Popover 的包注意同一坑。
2. **`buildPivotSpec` 的 host 占位必须非空**：`validatePivotSpec`（`computePivot` / 能力校验 / 预览都过它）要求宿主表名非空；占位值永远会被 `createPivotTable` 替换，但不能给空串（首版给空串导致预览恒抛、创建按钮永不可点）。
3. **筛选区（页字段）只写不算**：v1 compute 不按页字段筛选（PB-3 已知限制 §10.3），弹窗筛选区有「筛选字段暂不参与计算」角标；字段会进 `spec.filters` 并写出 XML `pageFields`。
4. **预览窗口固定 8×6**：超出部分标「仅显示前 8 行 × 6 列」；行列数展示在预览脚注（`共 X 行 × Y 列`）。
5. **同一个字段不能同时当两个值字段**（如「销售额求和 + 销售额计数」）：UI 按 field 去重（与 SummaryModal 同款），需要双聚合时 v1 不支持。
6. **值字段能力拦截是双层的**：菜单/下拉按引擎口径（列里 ≥1 个有限数值即数值列）禁用不允许项；确认时再跑 `pivotValueFieldCapabilities` 兜底。数值启发式（≥80% 数值格）只用于芯片配色与徽标。
7. **20 万格上限**沿用规划 §5.6：超限 toast 建议改用「Σ 汇总」。
8. **pivot-refresh 未接 UI**（规划边界：PB-7 后统一考虑入口），未留任何半成品代码。
9. **测试遗留**：`audit-tools/probes/` 的冒烟探针按临时处理未入库；如 PB-7 需要固化探针，可按 §3 的三方比对思路重写。
## PB-5：AI 任务三处接线（pivot-create / pivot-list / pivot-refresh）

### 1. 提交与改动文件

分支 `hz915/pivot-pb5`（基于 main d2e3bcc）。改动 6 文件，全部只插入、不改既有行（DeepSeek 前缀缓存守卫保持绿色）：

| 文件 | 改动 |
|---|---|
| `src/tasks.ts` | `TASKS` 在 `summary` 之后插三条（pivot-create write / pivot-list read / pivot-refresh write），目录文案写明与 `summary`、`PIVOT` 公式的分工；`TASKS_EN` 在 `summary` 条目之后同序三条；`taskUndoable` 加一行：pivot-create 可一步撤销（建表 + 写静态区同一撤销批次） |
| `src/features/taskRunner.ts` | `summary` case 之后插三个 case，全部转 `runAgentTool("pivot_op", { action, ...p })` |
| `src/agent/toolRunner.ts` | import 区加 pivotStore / parse / model 的导入；`summary_op` 块之后加 `pivot_op` 块（create / list / refresh 三个分支）；`AgentToolCtx` 未动 |
| `src/i18n/zh-CN.ts`、`en-US.ts` | 现有 `pivot` 块内加 `err.tooManyValues`、`list.empty`、`task.*`（三条任务的中英文目录文案 + 执行期消息），zh/en 同步 |

### 2. 任务参数（与规划 §5.2.5 一致）

| 任务 | 风险 | 参数 | 行为 |
|---|---|---|---|
| `pivot-create` | write | `range? sheet? rows[] cols[] filters? values[{field, agg}] name?` | 字段用列名（字母 / 1 基列号也认，照 summary_op 的 getMeta 解析，落不到源区域报错）；`range` 缺省用该表已用区域（`useDataRange`）；**总在新工作表创建**（「数据透视表」/「Pivot Table」/`_N`），布局固定紧凑、不提供参数；值字段 1-3 个（>3 先给本地化报错，引擎内 validatePivotSpec 兜底）；非数值列只允许 count（引擎 `computePivot` 的能力检查，报错即不建表）；`name` 缺省按 `PivotTable1/2…` 顺延，重名对「会话记录 + 导入表」加 `_2` 后缀；sparse（大文件模式）下直接拒绝并提示改用 summary；小计/行列总计按 §5.1 拍板默认全开（rowSubtotals / rowGrandTotals / colGrandTotals = true） |
| `pivot-list` | read | 无 | 会话内创建的（`getPivotDefs`，origin=session）+ 导入的（`pivotListFromRaw(doc.pivotRaw ?? snapshot.__pivotRaw)`，origin=imported），每条含名称、宿主表/格、源区域、四区字段、值字段（field/agg/caption）、recalc；空表带 note |
| `pivot-refresh` | write | `name?` | 调 `refreshPivot({ name, unitId, importedNames })`，`refreshed` / `unsupported`（含 code + reason）原样返回；`undoable` 按是否真的刷新了表 |

执行路径：`task → taskRunner(pivot_op) → toolRunner → pivotStore.createPivotTable / refreshPivot / getPivotDefs + parse.pivotListFromRaw`——与后续 PB-4 PivotModal 的 UI 路径同调 `createPivotTable`，不重复造轮子。风险分级与 `summary` 相同（write，不进 `AGENT_DESTRUCTIVE`，`src/agent.ts` 未改）。

### 3. 测试结果（全部本包复跑）

| 命令 | 结果 |
|---|---|
| `pnpm exec tsc --noEmit` | 干净（含 zh/en 键对称与占位符检查） |
| `scripts/test-regress-assistant.ts` | **264 ok / 0 FAIL**（新增 testPivotTasks：三条任务风险/目录文案（zh+en）/AGENT_DESTRUCTIVE 不收 pivot/runner 三 case/pivot_op 调 pivotStore 断言；taskUndoable(pivot-create)=true） |
| `scripts/test-i18n.ts` / `test-i18n-live.ts` | 22/0、7/0 |
| `scripts/test-ai-prompt-guard.ts` | **8/0，未刷基线**——三条任务只插入不改动，基线中文片段全部原样保留 |
| `scripts/test-pivot-create.ts` / `test-pivot-package.ts` / `test-pivot-getpivotdata.ts` / `test-batch-ops.ts` | 792/0、57/0、49/0、154 ok/0（夹具需先 `make-pivot-fixtures.ts` + `make-pivot-a-check.ts`） |
| 无头浏览器（vite :5391 + CDP，加载 `F1.xlsx`） | 见 §4 |

### 4. 无头浏览器执行一致性（自造数据夹具 F1）

- `runTask("pivot-create", { sheet:"订单明细", rows:["区域"], cols:["季度"], values:[{field:"销售额",agg:"sum"}], name:"PivotTableAI" })`：新表「数据透视表」出现并激活，回执 `created/sheet/source("订单明细!A1:D121")/rows/cols/values(含 caption 求和项:销售额)/tableRows 6/tableCols 6/undoable/note`；静态区与 §5.2.3 紧凑布局逐格一致（A1=求和项:销售额、B1=列标签、A2=行标签、B2:E2=Q1..Q4、F2=总计、F6=总计值 622739）。
- `runTask("pivot-list")`：两条都在——PivotTableAI（origin=session，宿主 数据透视表!A1）与导入的 PivotTable1（origin=imported，宿主 透视表!A3，四区字段与 recalc 来自 PB-2 解析）。
- `runTask("pivot-refresh", { name:"PivotTable1" })`（导入表）：`ok:false` + `code:"unsupported-imported"` + 本地化原因，`undoable:false`。
- `runTask("pivot-refresh", { name:"PivotTableAI" })`（会话表）：改源数据一格（+1000）→ 总计 622739→623739；还原 → 刷新回 622739；`undoable:true`。语言切到 en-US 后 reason / sheetName（Pivot Table）/ caption（Sum of Amount）均走英文包。
- 错误路径：非数值列 sum → 「值字段「产品」不是数值列，只能使用计数」（引擎抛，不建表）；4 个值字段 → 「值字段最多 3 个」。
- 与 UI 路径的一致性：PivotModal 在 PB-4 分支尚未合并，本包一致性落到 API 层——任务链路与 UI 将来同调 `createPivotTable`，静态区布局 / 会话登记行为已按 PB-3 文档逐格核对。

### 5. 提示词实量（buildAiManual 长度）

| 量值 | main（前） | PB-5（后） | 增量 |
|---|---|---|---|
| 中文任务目录 `taskCatalog("zh-CN")` | 10,361 字符 | 10,900 字符 | **+539**（约 5.2%） |
| 英文任务目录 `taskCatalog("en-US")` | 20,314 字符 | 21,683 字符 | **+1,369** |
| `buildAiManual`（Node 实量，同一 prefs 入参，目录段随语言） | 37,030 字符 | 38,399 字符 | **+1,369**（中文界面约 +539） |

增量全部来自三条任务目录行；aiManual.ts / agent.ts / help.ts 无改动。插入位置在 `summary` 之后，`summary` 之前的前缀逐字不变，前缀缓存仍可命中到 summary 行为止。

### 6. 已知限制与遗留

1. **导入透视表应用内刷新**：仍返回 `unsupported-imported`（PB-2 已提供行/列/值结构解析，按 `docs/pivot-b-report.md` §8 的衔接方案接入属后续包工作量，本包未动 pivotStore）。
2. **pivot-list 空表 note**、`filters` 参数、`values[{field,agg}]` 里 agg 缺省 sum 等分支已实现；空表 note 分支未被无头用例覆盖（复用的浏览器 profile 会恢复上一会话文档），逻辑为单行三元，tsc 键检查已覆盖。
3. **PB-7**：e2e 新段（另存 → 回读透视部件）不动 `scripts/e2e.py`（本包边界）；三端目验与 G-B 门禁归 PB-7/PB-8。

## PB-8：帮助条目 + 文档收口

> 日期：2026-12-15 ｜ 执行：Orca worker（`task_0c9463e8435d`，dispatch `ctx_bc717691dfb1`）
> 分支：`hz915/pivot-pb8`（基于 main `1d2e124`；未 push、未 bump 版本、未碰 main 与「进度记录」）
> 规划依据：`docs/plan-20261215-pivot.md` §6 PB-8 行（§5.3 相关行）；素材：本文全文 + `docs/pivot-pb7-report.md` §8。
> 全部文案与文档无真实业务数据（示例用「区域 / 季度 / 销售额」等自造通用字段名）。

### 1. 提交索引

| 提交 | 内容 |
|---|---|
| `a16a5ed` | 代码：`src/help.ts` 新增 `pivot` 条目（summary 之后、category=data）与 `HELP_BUTTONS.pivot`；i18n zh/en `help.pivot.*`、`helpBtn.pivot.label` 新键 |
| `68d522b` | 独立提交：`audit-tools/.work/i18n/baseline_help_index.txt` 手工补「数据透视表」一行 |
| 本文所属提交 | 文档：README.md / README.en.md / docs/DEVELOPMENT.md + 本节 |

### 2. 改动文件清单

| 文件 | 内容 |
|---|---|
| `src/help.ts` | `buildHelpEntries` 在 `summary` 后插 `pivot` 条目（data 分类，example + match + keywords）；`HELP_BUTTONS` 加 `pivot`（复用 `pivotGrid` 图标，帮助中心导航与按钮悬停用） |
| `src/i18n/zh-CN.ts`、`en-US.ts` | `help` 块新增 `pivot`（title/summary/detail/example/keywords/match，zh/en 对称）；`helpBtn` 块新增 `pivot.label`。detail 覆盖：工具栏 Σ 旁按钮四区配置、AI 一句话 `pivot-create`、存出后 Excel/WPS 可刷新可拖字段、导入透视表编辑保存不丢、中文 GETPIVOTDATA 用法一句（值标题/源字段名、带列字段要带列项）、暂不支持清单（大文件模式转汇总表、透视图/切片器/日程表仅提示、导入表带分组/计算字段/值显示方式不支持应用内重算） |
| `audit-tools/.work/i18n/baseline_help_index.txt` | 按守卫同款拼法重建后 diff **只有 1 行新增**（插在「汇总表」之后）；中文提示词基线（`baseline_hashes.json` / `baseline_cjk_lines.json`）未动 |
| `README.md`、`README.en.md` | 「其他 / Also worth knowing」功能清单加「数据透视表」一行（创建+保真+GETPIVOTDATA，一行不放长文）；「兼容 Excel 和 WPS」表与「已知边界 / Known limits」里两条**过时的透视表述已订正**（旧文说「保存会丢失透视定义」「不能刷新或编辑」，与 A 保真/B 创建的现状相反） |
| `docs/DEVELOPMENT.md` | 测试清单补 `test-pivot-getpivotdata.ts` 一行 + e2e 15.7 系列段说明与「合并 main 后跑 e2e 前先 `make-pivot-fixtures.ts` 生成夹具（未入库）」的注明；`test-pivot-package` 注释订正（F4 多缓存缺陷已修复）；功能总览加「数据透视表」行、`透视保真` 行按 A 实际行为订正；「已知边界」订正后新增「透视表已知限制（2026-12-15 B-b 收口）」小节：紧凑布局 v1、值字段 1-3 个、页字段只写不算、GETPIVOTDATA 200×50 上限与多值+列字段两处上游扫描边界、导入表分组/计算字段/值显示方式不支持应用内重算、透视图/切片器仅提示 |

### 3. 守卫与门禁

- `scripts/test-ai-prompt-guard.ts`（**不带** `--update-baseline`）：**8 通过 / 0 失败**。帮助索引基线 diff 只有预期的一条新增行；源码中文基线（aiManual/agent/tasks/toolRunner/taskRunner）缺 0 片段，无需刷新。
- `pnpm exec tsc --noEmit`：0 错误（zh/en 键对称由编译期类型兜住）。
- `scripts/test-i18n.ts` 22/0；`scripts/test-i18n-live.ts` 7/0（含「英文模式 45 条帮助无残留中文」）；`test-regress-assistant.ts` **264 ok / 0 FAIL**；`test-feature-toggles.ts` 38/0；`vite build` 通过（仅既有 INEFFECTIVE_DYNAMIC_IMPORT 提示）。
- 未跑全量 e2e / 透视套件：本包只改帮助文案与文档，不动功能代码（`git diff 1d2e124 --stat` 可核：help.ts、两份语言包、基线、README×2、DEVELOPMENT、本报告，无其他文件）。

### 4. 给后续包的备注

- 帮助条目的 `match: ["数据透视表"]` 按 `helpForElement` 最长命中规则匹配工具栏按钮原生 title（`app.menu.pivot`），帮助模式悬停按钮即出本条。
- 帮助中心导航图标复用 PB-4 的 `pivotGrid` 图标；无新增功能开关（按钮仍跟 `summary` 开关成族，`test-feature-toggles` 不变绿即不变）。
- A 阶段遗留（PA-2 §9）：守卫 `--update-baseline` 不刷新 `baseline_help_index.txt`——本次按已知限制手工重建；若后续要修，建议在守卫脚本里把该文件的重建并入 `--update-baseline`。
