# 透视表 B-b PB-2 交付记录（解析器扩展 + 只读视图 + pivot-list 数据来源）

> 日期：2026-12-15 ｜ 执行：Orca worker（`task_9f2801f12011`）
> 分支：`hz915/pivot-pb2`（基线 main `b8dd6e6`；未 push、未 bump 版本、未动 main 与「进度记录」）
> 规划依据：`docs/plan-20261215-pivot.md` §5.1、§5.2.6、§5.3、§5.4、§5.5、§6 PB-2 行；V 结论：`docs/pivot-v-validation.md`（C7/C10/§5）；A 报告：`docs/pivot-a-report.md`。
> 测试与夹具数据全部为脚本自造的通用假数据（SEED=20261215，120 行 区域×产品×季度×销售额），无任何真实业务数据。

## 1. 提交索引

| 提交 | 内容 |
|---|---|
| `eb28cd8` | 透视 B PB-2：`src/pivot/parse.ts` 结构解析扩展（四区字段/聚合/布局标志/总计与分类汇总/值字段标题/重算支持判定 + pivot-list 纯函数）与 `scripts/test-pivot-create.ts` 解析测试 |
| 本文所属提交 | 透视 B PB-2：`src/modals/PivotInfoModal.tsx` 只读视图、`src/App.tsx` 提示条「查看」接线、zh/en `pivot` i18n 块、本报告 |

## 2. 改动文件清单

| 文件 | 性质 | 改动 |
|---|---|---|
| `src/pivot/parse.ts` | 扩展 | 保留 A 已有全部导出与行为；新增 `parseCacheDefinitionDetail`、`parsePivotTableDetail`、`parsePivotsFromRaw`、`parsePivotsFromSnapshot`、`buildPivotList`、`pivotListFromRaw`、`pivotListFromSnapshot` 及相关 TS 接口 |
| `src/modals/PivotInfoModal.tsx` | 新增 | 只读结构视图：逐张列出名称、宿主表、源区域、四区字段、值字段聚合与标题、布局标志、总计/小计开关、重算支持与原因；Esc / 遮罩 / 关闭按钮关闭 |
| `src/App.tsx` | 改 | 提示条新增「查看」按钮打开 `PivotInfoModal`；读取当前文档 `pivotRaw ?? snapshot.__pivotRaw` 解析；不改导入、保存与提示条原有行为 |
| `src/i18n/zh-CN.ts`、`src/i18n/en-US.ts` | 改 | 新增 `pivot: {}` 块（插在 `summary` 块之后、`tr` 之前），zh/en 同步补齐全部新键 |
| `scripts/test-pivot-create.ts` | 改 | 新增 PB-2 解析测试：V 全部夹具（含 current/ 与 a/）结构对账、重算支持判定最小 XML 用例、pivot-list 纯函数用例 |
| `docs/pivot-b-pb2-report.md` | 新增 | 本报告 |

未改 `src/convert.ts` 的 `snapshotToXlsx` 主链路，未创建/修改 `compute.ts`、`render.ts`、`pivotStore.ts`（PB-3），未做 `PivotModal`（PB-4），未接 `tasks.ts` / `taskRunner.ts` / `toolRunner.ts`（PB-5），未动 `src/App.css`（弹窗与按钮样式用内联样式，避免与 PB-4 追加段冲突）。

## 3. 解析器接口说明

### 3.1 数据来源与入口

解析对象是现有 snapshot 注入的 `__pivotRaw`（`extractPivotParts` 提取的 `parts` base64 部件 + `relations` / `caches` / `tables` / `sheetIds` 元数据）；不重读 xlsx、不改保存主链路。

- `parsePivotsFromRaw(raw: PivotRawLike | null | undefined): ParsedPivot[]`
  - 优先用 `raw.tables` / `raw.caches` 元数据；元数据缺失时按 `raw.relations`、透视表 rels 与 `[pivotCacheDefinition*.xml]` 部件反推。
  - 缓存定位顺序：透视表 rels 指向的 cacheDefinition 部件 → `cacheId` 对 `raw.caches`。
  - 宿主表缺失时按 `relations` 目标路径匹配回填。
- `parsePivotsFromSnapshot(snapshot): ParsedPivot[]`：读取 `snapshot.__pivotRaw` 的薄封装。
- 直接 XML 入口：`parseCacheDefinitionDetail(xml)`、`parsePivotTableDetail(xml)`（供需要单独检查部件的场合）。
- A 的 `attrs` / `xmlUnescape` / `parseRels` / `resolveTarget` / `parseCacheDefinition` / `parsePivotTableDefinition` / `parsePivotCaches` / `setRootAttr` / `patchWorksheetSource` / `isA1Ref` / `parseA1Span` / `colLetter` 全部原样保留。

### 3.2 主要 TS 接口

`ParsedPivot` 与 `src/pivot/model.ts` 的 `PivotSpec` 字段语义对齐：

| `ParsedPivot` 字段 | 与 `PivotSpec` 对应 / 含义 |
|---|---|
| `name` | `PivotSpec.name`（pivotTableDefinition@name，缺失时回退部件名） |
| `host: { sheet, cell }`、`hostSheet`、`hostSheetId` | `PivotSpec.host`；`host.cell` 为 location@ref 左上角（如 `A3`） |
| `source: { sheet, ref }`、`hasWorksheetSource` | `PivotSpec.source`（来自 worksheetSource；外部数据源/定义名源为空串） |
| `filters: string[]` | `PivotSpec.filters`（pageFields 顺序） |
| `cols: string[]` | `PivotSpec.cols`（colFields 顺序，已排除 `x="-2"` 的「Σ 值」占位字段） |
| `rows: string[]` | `PivotSpec.rows`（rowFields 顺序） |
| `values: ParsedPivotValue[]` | `PivotSpec.values` 语义；每项含 `field`、`agg: PivotAgg \| null`、`rawSubtotal`、`caption`（dataField@name，缺失为空串）、`showDataAs`、可选 `baseField`/`baseItem` |
| `rowGrandTotals` / `colGrandTotals` | 根 @rowGrandTotals / @colGrandTotals（缺省按 schema true） |
| `rowSubtotals` / `colSubtotals` | 任一行/列字段开启分类汇总（`defaultSubtotal` 或具体 `*Subtotal` 为真） |
| `rowSubtotalTop` / `colSubtotalTop` | 开启小计的字段是否都在顶部（`subtotalTop` 缺省 true；无开启字段时按 true） |
| `layoutFlags` | 根布局标志：`compact`（缺省 true）、`compactData`（缺省 true）、`outline`（缺省 false）、`outlineData`（缺省 false）、`indent`（缺省 1）；`PivotSpec.layout` 只支持 `"compact"`，解析保留原始标志不做强行归一 |
| `rowFields` / `colFields` / `filterFields: ParsedPivotField[]` | 四区（除值区）字段详细描述：`index`、`name`、`axis`、`compact`/`outline`（缺省 true）、`subtotals`、`subtotalTop`、`grouped`、`groupKind`、`calculated`、`formula` |
| `sourceFields: string[]` | 缓存里的源字段名序列（顺序与 cacheFields 一致） |
| `locationRef` / `locationOffsets` / `dataCaption` / `cacheId` / `partPath` | 原始部件定位与调试信息 |
| `recalc: PivotRecalcSupport` | `{ supported: boolean; reasons: PivotRecalcIssue[] }` |

`PivotRecalcIssue` 的 `kind`：

| kind | 触发条件 | 附加信息 |
|---|---|---|
| `groupedField` | cacheField 带 `fieldGroup` / `rangePr` / `groupItems`（日期分组、数值分组等） | `field`、`groupKind: "date" \| "numeric" \| "other"`、`detail`（rangePr@groupBy 或分组类型） |
| `showDataAs` | 任一 dataField 的 `showDataAs` 非 `normal` | `field`（值字段标题或字段名）、`detail`（原值，如 `percentOfTotal`） |
| `calculatedField` | cacheField 或 pivotField 带非空 `formula` | `field`、`detail`（公式） |
| `unsupportedAggregation` | dataField@subtotal 不是 sum/count/average/max/min（如 product/stdDev/var） | `field`、`detail`（原 subtotal）；同时该值字段 `agg=null` |
| `externalSource` | 缓存没有 worksheetSource，或缺少 sheet/ref（外部源、数据模型、定义名源） | 可选 `detail` |

任一 issue 存在即 `recalc.supported = false`；此时只应展示静态值，不应用内重算。

### 3.3 pivot-list 数据来源（纯函数，未接任务系统）

```ts
interface PivotListItem {
  name: string;
  hostSheet: string; hostCell: string;
  sourceSheet: string; sourceRef: string;
  filters: string[]; cols: string[]; rows: string[];
  values: { field: string; agg: PivotAgg | null; rawSubtotal: string; caption: string }[];
  recalc: PivotRecalcSupport;
}
```

- `buildPivotList(pivots: ParsedPivot[]): PivotListItem[]`
- `pivotListFromRaw(raw): PivotListItem[]`
- `pivotListFromSnapshot(snapshot): PivotListItem[]`

结果均为普通可 JSON 序列化对象；单测验证三种入口结果一致。PB-5 接 `pivot-list` 时直接取用即可，本包未触碰 `tasks.ts` / `taskRunner.ts` / `toolRunner.ts`。

## 4. 夹具解析实测摘要

生成命令（`a/` 由 A 的目验包脚本生成，`make-pivot-fixtures.ts` 不产出）：

```bash
pnpm exec tsx scripts/make-pivot-fixtures.ts
pnpm exec tsx scripts/make-pivot-a-check.ts
```

全部 15 个文件、17 张透视表解析结果与 XML 实际一致（断言覆盖字段、顺序、聚合、标题、布局标志、总计/小计开关、location 与重算支持）：

| 文件 | 解析结果 |
|---|---|
| `F1.xlsx` / `F1s.xlsx` / `current/F1-current.xlsx` | 1 张 `PivotTable1`，宿主 `透视表!A3`（location `A3:B7`），源 `订单明细!A1:D121`，筛选/列空，行 `区域`，值 `销售额·sum·求和项:销售额`；`compactData=1`、compact 缺省 true、outline/outlineData 关、indent 缺省 1；行字段 `compact=0 outline=0 defaultSubtotal=0` → `rowSubtotals=false`；行列总计开；支持重算 |
| `F2.xlsx` / `F2s.xlsx` | 1 张 `PivotTable1`，宿主 `透视表!A3`（`A3:B8`），源 `订单明细!A1:D121`，筛选 `季度`（pageFields），行 `产品`，值 `销售额·sum·求和项:销售额`；布局/总计/行字段标志同 F1；支持重算 |
| `F3.xlsx` / `F3s.xlsx` / `current/F3-current.xlsx` | 1 张 `PivotTable1`，宿主 `透视表!A3`（`A3:K21`，偏移 `firstHeaderRow=1, firstDataRow=3, firstDataCol=1`），源 `订单明细!A1:D121`，行 `区域、产品`（2 个），列 `季度`（colFields 的 `x="-2"` 占位已排除），值 2 个：`销售额·sum·求和项:销售额`、`销售额·count·计数项:销售额`（带 `baseField=0 baseItem=0`）；根 `indent=0 outline=1 outlineData=1`，compact/compactData 缺省 true；行/列字段 compact/outline 缺省 true、defaultSubtotal 缺省 true → 行列分类汇总都开；支持重算 |
| `F4.xlsx` / `current/F4-current.xlsx` | 2 张：`PivotTable1` 宿主 `透视表1!A3` 源 `订单明细1!A1:D121`；`PivotTable2` 宿主 `透视表2!A3` 源 `订单明细2!A1:D121`；其余结构同 F1；多缓存保存链路后两张都解析到；均支持重算 |
| `a/A-T3-edited.xlsx` | 同 F1（源 `订单明细!A1:D121`） |
| `a/A-T5-src-renamed.xlsx` | 同 F1，源表改为 `数据改名!A1:D121` |
| `a/A-T6-host-renamed.xlsx` | 同 F1，宿主表改为 `报表改名!A3` |
| `a/A-T8-drop-host.xlsx` | 只剩 `PivotTable2`，宿主 `透视表2!A3`（location `A3:B6`），源 `订单明细2!A1:D121`，行 `区域`；支持重算 |
| `a/A-T10-relocated.xlsx` | 同 F1，源表改为 `备份数据!A1:D121` |

说明：
- 所有 V 夹具的 `recalc.supported` 均为 `true`、`reasons` 为空。
- `F5-base.xlsx` / `F5.xlsx` 在 V 阶段未产出（`docs/pivot-v-validation.md` §4 注明未完成）；若后续提供，可直接用 `parsePivotsFromSnapshot` 解析，本包未列固定断言。
- 重算限制的构造用例覆盖：日期分组（`rangePr groupBy="months"`）、数值分组（`startNum/endNum/groupInterval`）、`showDataAs="percentOfTotal"`（`normal` 仍支持）、计算字段（`cacheField formula`）、不支持的聚合（`product` → `agg=null`）、外部数据源（无 worksheetSource）、多重限制同时列出。另覆盖缺 `caches/tables` 元数据时按关系反推、总计开关关闭、`defaultSubtotal=0`、`subtotalTop=0`。

## 5. 只读视图与 App 接线

- `PivotInfoModal`：按 `ParsedPivot[]` 逐张渲染卡片；每张显示名称、重算支持徽标、宿主表（`宿!A3`）、源区域（`表!A1:D121`）、筛选/列/行字段列表、值字段（`标题（字段 · 聚合）`，无标题时显示「无标题」）、布局标志、行列总计/分类汇总开关；不支持重算时列出全部原因（分组类型本地化、showDataAs 原值、计算字段、聚合方式、外部源）。无解析结果（如仅统计数量的合成/大文件提示）显示空状态文案。
- 关闭方式：Esc 键（组件内 `keydown` 监听）、点击遮罩、底部「关闭」按钮；点击弹窗内容不冒泡关闭。
- `App.tsx`：保持原 `.pivot-notice` 结构与关闭逻辑；新增「查看」按钮（`pivot.view`）打开弹窗，解析用当前文档 `doc.pivotRaw ?? doc.snapshot.__pivotRaw`。**关闭按钮在 DOM 中保持第一位**（现有 e2e 15.7c 用 `.pivot-notice button` 点关闭），视觉顺序用 flex `order` 摆成「查看 ×」。
- i18n：`pivot.view` + `pivot.info.*`（标签、值/聚合、布局、总计、分组类型、5 类原因、空状态、提示、关闭复用 `common.close`）在 zh-CN / en-US 同步新增，位置在 `summary` 块之后、`theme`/`tr` 之前；`tsc` 键对称检查通过。

验证：在临时 5199 端口起 dev server，用无头 Chrome 加载 `F3.xlsx`，确认提示条出现「查看」→ 点击后弹窗含 `PivotTable1 / 透视表!A3 / 订单明细!A1:D121 / 区域、产品 / 季度 / 求和项:销售额 / 计数项:销售额 / 支持`；Esc 与关闭按钮均可关闭；复现 e2e 15.7c 的合成提示（只带 `__pivots` 无 `__pivotRaw`），首按钮点击仍能关闭提示条。临时 dev server 已停止，未提交 e2e 用例（PB-7 负责）。

## 6. 测试结果

| 命令 | 结果 |
|---|---|
| `pnpm exec tsc --noEmit` | 干净（0 错误；含 zh/en 键对齐与占位符检查） |
| `pnpm exec tsx scripts/test-pivot-create.ts` | **645 通过 / 0 失败**（PB-0/PB-1 既有 + PB-2 夹具解析/重算判定/pivot-list 新用例） |
| `pnpm exec tsx scripts/test-pivot.ts` | 61 通过 / 0 失败 |
| `pnpm exec tsx scripts/test-pivot-package.ts` | 57 通过 / 0 失败 |
| `pnpm exec tsx scripts/test-i18n.ts` | 22 通过 / 0 失败 |
| `pnpm exec tsx scripts/test-i18n-live.ts` | 7 通过 / 0 失败 |
| `pnpm exec tsx scripts/test-ai-prompt-guard.ts` | 8 通过 / 0 失败 |
| `pnpm exec tsx scripts/test-confirm-undo.ts` | 61 passed / 0 failed |
| `pnpm exec vite build` | 构建通过（仅有既有体积/动态导入提示） |
| 无头 Chrome 冒烟（临时脚本，未入库） | 见 §5，全部通过 |

`test-pivot-create.ts` 的 PB-2 磁盘夹具用例要求先跑 §4 的两条生成命令；缺文件会明确报「夹具存在」失败并提示命令。

## 7. 给后续包的约定

- **PB-3（刷新/静态渲染）**：用 `parsePivotsFromRaw` / `parsePivotsFromSnapshot` 取 `ParsedPivot`；`recalc.supported === false` 时不要重算（按 `reasons[].kind` 给出原因）；`values[].agg` 仅 sum/count/avg/max/min，非支持 subtotal 为 `null`。`source.sheet/ref` 与 `host.sheet/cell` 可直接用；`layoutFlags` 保留原始 XML 标志（Excel/POI 样本 compact 缺省 true 与 outline=1 可并存，勿用简单单一布尔反推布局）；需要 PivotSpec 语义时 `name/source/host/filters/cols/rows/values` 已对齐。
- **PB-4（四区创建 UI）**：本包未改 `App.css`，`PivotInfoModal` 用内联样式；`PivotModal` 可独立实现。新 i18n 键都在 `pivot` 块内，PB-4 继续在同一块追加即可；提示条按钮 DOM 顺序约束见 §5（e2e 15.7c 依赖首按钮为关闭）。
- **PB-5（AI 任务）**：`pivot-list` 直接用 `pivotListFromSnapshot(snapshot)`（或对已有解析结果调 `buildPivotList`）；返回 `PivotListItem[]`，含 `name/hostSheet/hostCell/sourceSheet/sourceRef/filters/cols/rows/values(field,agg,rawSubtotal,caption)/recalc`。本包未改任务三处接线，也未加 `pivot-create` / `pivot-refresh`。
- **解析限制**：解析器基于正则提取 OOXML 属性/单元素，与 A/V 现状一致；`showDataAs`、分组、计算字段、外部源的判定已覆盖；F5 真实 WPS 底本待产出后再补断言；`pivotField` 级 `showAll`/`insertBlankRow` 等未建模（v1 不需要）。
- **布局/开关默认值口径**：取自 openpyxl 的 CT_PivotTableDefinition / PivotField 默认（root `compact=true, compactData=true, outline=false, outlineData=false, indent=1`；字段 `compact=true, outline=true, defaultSubtotal=true, subtotalTop=true`；根 `rowGrandTotals/colGrandTotals=true`）。若后续三端实测发现 Excel 写出与默认值不一致，只需调整 `xmlBool` 调用处的缺省值。

## 8. 遗留项

- **F5 底本**：V 阶段未产出（V 报告 §4 / §7），本包未含其固定解析断言；拿到 `F5-base.xlsx` / `F5.xlsx` 后可直接用 `parsePivotsFromSnapshot` 复核并补进 `test-pivot-create.ts`。
- **e2e 新段**：本包未改 `scripts/e2e.py`（PB-7 负责）；仅做了无头浏览器冒烟确认现有 15.7c 选择器与弹窗接线正常。
- **「查看」入口覆盖**：大文件稀疏模式目前只返回透视数量（`__pivots`），无 `__pivotRaw`；此时「查看」显示空状态说明，待后续需要时由大文件模式补数据来源。
- 未做 PB-3/PB-4/PB-5/PB-6 范围；未推送远程、未改版本号、未触碰 main 与「进度记录」。
