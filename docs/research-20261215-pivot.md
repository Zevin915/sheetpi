# 数据透视表支持调研（Phase 1：只调研，不改代码）

日期：2026-12-15 · 基于 0.1.9（e289da0）· 分支 hz915/rasbora

## 0. 结论一句话

**SheetPi 现在对 pivot 的全部能力是「检测 + 提示 + 未编辑时部件原样保真」，编辑即丢；Univer 的 pivot 是商业付费插件（OSS 侧无任何 pivot 包），但应用自己的汇总底子（公式矩阵 + PIVOT/WHERE 公式 + AI summary 任务）已经把"助手替代路径"建到了七八成——建议先补齐 L0.5 差距 + 做 L0 编辑态保真，L1 视需求做只读重算，L2 依赖商业授权决策暂缓。**

## 1. 现状盘点：三条路径的代码级链路

pivot 相关的实现全部集中在 `src/convert.ts`（OOXML 部件操作）与 `src/App.tsx`（提示与保存决策），i18n 文案在 `src/i18n/zh-CN.ts`。

### 1.1 打开文档：检测 + 提示（静态结果可看）

- `detectPivotTables(buffer)`（convert.ts:357-386）：JSZip 打开 xlsx，数 `xl/pivotTables/*.xml` 的个数，再经 workbook rels → sheet 路径 → 各 sheet rels 找 `Type=".../pivotTable"`，归出「每个 sheet 各有几个」。注释明说「当前只用于提示，不做解析或保真」。
- 导入主链 `xlsxToSnapshot`（convert.ts:703）在 873-879 行调用它，把 `{ count, sheets }` 写进快照 `result.__pivots`；同时若检测到 pivot，还把原始部件包提取进 `result.__pivotRaw`（见 1.2）。
- App.tsx 打开文档时读 `doc.snapshot?.__pivots`（App.tsx:1356-1360），1100ms 后 toast「检测到 {n} 个数据透视表；保存会丢失 pivot 功能」（i18n `app.toast.pivotsDetected`），并在顶部渲染提示条「检测到 N 个数据透视表…位于: xx」（App.tsx:3998-4000，i18n `app.notice.pivotDetail`）。
- **为什么"能看到静态结果"**：exceljs 按 sheet XML 读单元格——pivot 表占位的格子本来就是 Excel 上次刷新时写死的普通值，不需要 pivot 引擎就能显示。丢的只是"定义与缓存"（可拖字段、可刷新的那部分）。

### 1.2 未编辑保存：部件 byte 级保真（已实现）

- `extractPivotParts(buffer)`（convert.ts:388-436）：提取 `xl/pivotTables/**`、`xl/pivotCache/**` 全部文件（base64），连同 workbook 的 `<pivotCaches>` 块、cache 关系、各 sheet 的 pivotTable 关系、`[Content_Types].xml` Override，打包成 `PivotRaw` 存进快照 `__pivotRaw`。
- 保存决策（App.tsx:1790）：`preservePivot = !!doc.pivotRaw && !doc.dirty && pivotCountOf(doc) > 0`——**只有未编辑时才保留**。
- 未编辑保存时 `__pivotRaw` 原样进保存链，`snapshotToXlsx` 末尾（convert.ts:1376）走 `reattachPivotParts`（convert.ts:438-499）：把部件塞回 zip、补 Content_Types、补 workbook `<pivotCaches>` 与 rels、逐 sheet 补 rels 与 `<pivotTableParts>` 块。回 Excel 打开 pivot 功能完好。toast「已保存（透视表部件已保留）」（`app.toast.savedPivotKept`）。
- 编辑过（dirty）时：`confirmPivotLoss`（App.tsx:1708-1713）弹 danger 确认框「保存或导出后 pivot 定义与缓存会丢失，只保留静态结果」（i18n `app.confirm.pivotSave`），确认后剥离 `__pivotRaw`、`pivotCount` 清零（App.tsx:1795-1796、1813-1815）。静默自动保存（silent）遇 pivot 直接跳过不写盘（App.tsx:1710-1711），避免无感丢件。

### 1.3 编辑后保存 / 导出：丢失（根因）

- 根因：`snapshotToXlsx`（convert.ts:1280）是**exceljs 全量重写**——exceljs 不认识 pivot 部件，重建的 xlsx 里自然没有；唯一回注通道就是 `__pivotRaw`，而编辑后这个字段被主动剥离。
- 另存为（App.tsx:2783-2829）走同一决策逻辑，同样规则。
- **sparse 大文件模式有额外缺口**：`openSparseFile`（App.tsx:1547）与 `src/native.ts`、`src/dataStore.worker.ts` 全程不碰 `__pivotRaw`（grep 零命中），稀疏模式保存必然丢 pivot，连"未编辑保真"都没有。文档与提示都没提这一点。

### 1.4 其他现状要点

- 公式名单 `src/formulaList.ts` 里只有 "GETPIVOTDATA" 这个名字（Excel 兼容名清单），**函数本体未实现**。
- `pnpm-lock.yaml` grep "pivot" 零命中；`node_modules/@univerjs/` 只有 engine-render、preset-sheets-core、preset-sheets-filter、presets、themes——运行时确实没有任何 pivot 能力。
- 无 pivot 相关测试与 e2e fixture（grep 无命中）。

## 2. 引擎能力调研：Univer 的 pivot 在哪

### 2.1 OSS 侧：没有

- npm 上 `@univerjs/sheets-pivot` **404 不存在**（`npm view` 实测）；pnpm-lock 与 node_modules 也无 pivot 痕迹（1.4 节）。
- SheetPi 用的 OSS preset（`preset-sheets-core` + `preset-sheets-filter`）不含 pivot。

### 2.2 Pro 侧：pivot 是商业插件

npm 实测（2026-12-15）：

| 包 | 作用 | latest | license |
|---|---|---|---|
| `@univerjs-pro/sheets-pivot` | pivot 数据/计算集成 | 1.6.3（**有 1.4.0**，共 711 个版本） | Univer Office SDK Licensing（商业） |
| `@univerjs-pro/sheets-pivot-ui` | pivot UI（含移动端变体） | 1.6.3 | 同上 |
| `@univerjs-pro/engine-pivot` | "Pivot table calculation engine" | 1.6.3 | 同上 |
| `@univerjs-pro/pivot-cache` | pivot 缓存 | 1.6.3 | 同上 |
| `@univerjs-pro/license` | 授权校验插件（pivot 依赖它） | 1.6.3 | 同上 |
| `@univerjs-pro/exchange-client` / `sheets-exchange-client` | xlsx 导入导出（**也是 Pro**） | 1.6.3 | 同上 |

### 2.3 官方文档要点（docs.univer.ai，2026-12-15 实读）

- pivot 按官方说法在 `@univerjs/preset-sheets-advanced` 预设里（同样商业授权，文档原话"If you have a commercial license for Univer, see Using License in Client"）。
- 能力面相当完整：行/列/值/筛选四区、11 种聚合（与 Excel 对齐）、标签/值排序、日期/数值/手动分组、钻取（双击看明细）、切片器、`GETPIVOTDATA` 函数、show-values-as（占比/差异/累计）、复制 sheet 时连带复制 pivot、 Facade API（`FWorkbook.addPivotTable` / `getPivotTableByCell` / `FPivotTable.*`）、全套事件、源数据变更自动刷新、主进程/worker 双进程重算布局。
- **Univer 自己的 xlsx 导入导出（exchange）需要服务端转换后端**（文档：'The APIs on this page require a conversion backend'）——对 SheetPi 这种纯本地应用意味着要么自托管转换服务、要么放弃这条路继续用 exceljs。

### 2.4 结论

- **OSS 版用不上 pivot，这不是版本问题而是授权问题**：pivot 计算引擎、UI、缓存全部在 `@univerjs-pro` 域名下。
- 版本配套不是硬阻塞：Pro 有 1.4.0（与 SheetPi 当前 OSS 版本对齐），也有 1.6.3（升级后对齐）；但引入 Pro 意味着整个 @univerjs 系要么锁 1.4.0 要么整体升级，两种都有代价（锁旧版偏离上游、升级要回归全部既有功能）。
- 走 Pro 的 xlsx 往返仍需解决"exceljs 不认 pivot"的同一个问题（L0/L1 都要自己写 OOXML 部件处理，见下文）——Pro 引擎只解决"创建/编辑/重算"，不解决"文件读写"。

## 3. 分层方案评估

> 人日按 1 人全职估算；改动面基于 1.1-1.4 的现状；风险含实现风险与产品风险。

### L0 保真层：编辑后保存也不丢 pivot 部件

- **思路**：把「编辑过 → 剥离 `__pivotRaw`」改成「编辑过 → 仍回注部件，但给出明确的失效说明」。pivot 部件的定义是自包含 XML（cacheDefinition 引用源区间、pivotTable 引用 cacheId），Excel 打开时会按源区间重新刷新；只要 sheet 名与源区间未被破坏，回注就是有效的。
- **改动面**：
  - App.tsx：`confirmPivotLoss` / `preservePivot` 决策改为"始终保留，除非结构性破坏"；确认框文案改写（从"会丢失"改为"pivot 显示为旧缓存，可在 Excel 里刷新"）。
  - convert.ts：`reattachPivotParts` 增加防御——sheet 改名/删除/源区间清空时选择性回注或降级（避免产出 Excel 打开报修复的损坏文件）。
  - sparse 模式补齐：native/dataStore 链路把 `__pivotRaw` 带上（或至少在提示里声明 sparse 不保 pivot）。
  - i18n 文案、测试。
- **预估**：3-5 人日（含防御分支与双平台回归）。
- **风险**：中。exceljs 重写后 sheet 名一般稳定，但「删除 pivot 源 sheet」「改源 sheet 名」会产出悬空引用，必须逐分支验证；缓存值陈旧需要文案管理用户预期；**编辑 pivot 源数据后应用内不刷新显示**（应用不渲染 pivot 重算结果，还是旧值——这是 L1 的活）。
- **依赖**：无外部依赖，纯自有代码。

### L0.5 助手替代路径：分组汇总写静态区块（大头已在位）

- **现状**：这条路径的骨架**已经建成**——
  - `src/summary.ts`：选区 → 拖字段 → 公式矩阵写入新 sheet（SUMPRODUCT+ISTEXT/EXACT 精确匹配分组），支持 `rowFields/colFields/values[{field,agg}]/unit/decimals/split`，聚合 sum/count/avg/max/min，行×2000/列×50 上限。**写的是公式矩阵，源数据改了会自动重算**——比"静态值"更强。
  - `src/customFormulas.ts`：自定义公式 `=PIVOT(data, rowField, colField, valueField, agg, asNumber)` 与 `=WHERE(...)`，上限 5000 行×100 列。
  - AI 任务 `summary`（src/tasks.ts:33，"汇总/透视"）：模型一句话生成汇总/透视结果表，执行器在 agent/toolRunner.ts。
  - UI：SummaryModal 拖字段面板、FieldMenu 字段菜单。
- **与真 pivot 的差距清单**（评估覆盖率的口径）：多值字段并排、占比/累计/差异（show-as 系）、子小计与总计开关、值排序/TopN、日期分组（年季月日）、数值分段、distinct count、钻取明细、筛选字段（页字段）、切片器联动、字段在行列间拖拽重组。这些差距里，**占比/子小计/值排序/日期分组**是使用频率最高的一档。
- **改动面（补差）**：summary.ts 扩展聚合与布局（占比、distinct count、日期分组）、GETPIVOTDATA 简化版（按锚点查汇总格）、AI summary 任务参数扩容与提示词、文档。
- **预估**：3-6 人日（按补齐"高频差距"口径；全对齐 Excel 语义则不止）。
- **风险**：低。纯增量、不动既有链路；公式矩阵方案在大数据量下的性能有上限（SUMPRODUCT 全表扫描，万行级可用，十万行级慢——有 split 分表与 MAX_ROWS 兜底）。
- **依赖**：无。

### L1 只读增强：导入 pivot 定义 + 按源数据重算渲染

- **思路**：解析 pivotCacheDefinition / pivotTableDefinition / pivotCacheRecords 的 OOXML，在应用内按源数据重算并渲染出 pivot 结果区（只读，不可拖字段编辑）；源数据变更后可手动刷新。
- **改动面**：
  - convert.ts：新解析器（cacheDefinition 的字段与共享项、pivotTableDefinition 的 rowFields/colFields/dataFields/pageFields/布局/小计设置、cacheRecords 或直接从源区间重算）。
  - 渲染：写入 sheet 的静态区域（复用 summary.ts 的矩阵写入选型，或独立渲染器）；样式对齐 Excel 视觉。
  - 刷新任务：暴露「刷新透视结果」命令，从源区间重算；AI 工具（pivot-read / pivot-refresh）同步给 agent。
  - 保存：与 L0 的部件保真正交——渲染结果写值、部件原样回注，Excel 打开仍是原生 pivot。
- **预估**：15-30 人日。分档：只支持紧凑布局 + 5 种聚合 + 页字段（覆盖大多数日常 pivot）15-20 人日；补大纲/表格布局、11 种聚合、show-as、分组语义则到 30+。
- **风险**：中高。OOXML pivot 语义细节多（共享项索引、小计位置、空项、混合类型字段），对齐 Excel 的坑集中在"看起来不一样"而非"算错"；解析器需要真实样本回归（自造样例 + 客户授权样例）。
- **依赖**：无（exceljs/JSZip 已在）；与 L0 共享部件保真基础设施，建议 L0 先行。

### L2 全功能：创建/编辑透视表 + AI 一句话建透视

- **路线 A：引入 Univer Pro（`@univerjs-pro/sheets-pivot` 1.4.0 或升级到 1.6.x）**
  - 改动面：购买授权 + `@univerjs-pro/license` 接入；preset/plugin 注册；pivot UI 与 SheetPi 自有精简外壳的融合（当前 `initUniver` 隐藏了 Univer 的 toolbar/contextMenu，pivot 的 UI 入口要重新设计）；xlsx 往返仍是 exceljs 自有链路（部件回注方案复用 L0/L1）；AI 一句话建透视走 Facade `addPivotTable`。
  - 预估：10-20 人日集成（不含授权采购与商务流程）；若升级 1.6.x 需另加全量回归预算（3-5 人日）。
  - 风险：中。商业授权成本（按 Univer Office SDK Licensing 定价，需询价）；锁 1.4.0 偏离上游、升 1.6.x 动全身；Pro 插件与自研外壳的 UI 冲突面未知。
  - 依赖：**商业授权是硬前置**。
- **路线 B：完全自研**
  - 改动面：分组聚合引擎（等价 L1 全量）+ 可编辑数据模型（拖字段、撤销）+ 交互面板（等价 SummaryModal 大改）+ 与 Univer 渲染层的联动。
  - 预估：60-120+ 人日。
  - 风险：高。等于在应用内重做一个小型 OLAP 引擎；长期维护成本最大。
  - 依赖：无，但性价比最差。
- **评估**：Univer Pro 与自研差距明显——Pro 的 pivot 引擎已对齐 Excel 主干语义（11 聚合/分组/钻取/GETPIVOTDATA），自研等于重走它走过的路。**L2 若要做，走路线 A；在授权决策落地前，L0.5 已能承接大部分"AI 一句话出透视结果"的诉求**。

## 4. 建议路线

1. **先做 L0.5 补差（3-6 人日）**：底子已在，补占比/distinct count/日期分组等高频差距 + GETPIVOTDATA 简化版 + AI 提示词，把"AI 一句话出透视表"的体验做实。这一步对存量 pivot 文件也有效（用户可对源数据一键生成可刷新的汇总区块）。
2. **接着做 L0（3-5 人日）**：把"编辑即丢"改成"尽量保真 + 明示降级"，堵住数据丢失的口碑风险；顺手补 sparse 模式的缺口与提示。
3. **L1 视需求决定（15-30 人日）**：如果用户反馈集中在"打开就要在应用里看到会刷新的 pivot"再做；做之前先收集真实样本分布（紧凑布局占比）控制语义对齐范围。
4. **L2 暂缓，等授权决策**：立项前提是 Univer Pro 授权采购落地；否则 L0.5 已承接核心诉求，自研路线 B 不建议。
5. 总工作量区间：**L0.5 + L0 ≈ 1-2 周**（推荐立刻做）；加 L1 ≈ 4-7 周；L2 路线 A 另计 2-4 周集成 + 授权。

## 5. 风险清单

- **数据丢失风险（现状）**：编辑后保存/导出/另存为丢 pivot 部件（有确认框）；silent 自动保存遇 pivot 跳过写盘；**sparse 模式连未编辑保真都没有且无提示**。
- **损坏文件风险（L0）**：源 sheet 改名/删除后回注部件 → Excel 打开报修复。必须逐分支防御 + 真实样本回归。
- **语义对齐风险（L1）**：OOXML pivot 细节多（共享项/小计/布局三形态/show-as/分组），"看起来不一样"的客诉概率高于"算错"。
- **授权与升级风险（L2-A）**：商业授权成本未知；Pro 与 OSS 版本配套约束（1.4.0 锁旧 vs 升 1.6.x 全量回归）。
- **性能风险（L0.5）**：SUMPRODUCT 公式矩阵在十万行级源数据上会慢；现有 MAX_ROWS/split 兜底，需在文档中明示适用规模。
- **测试基建缺口**：当前无 pivot fixture 与回归样例，做 L0/L1 前需先建（自造样例覆盖：单/多 pivot、页字段、三布局形态、缓存重算场景）。

## 6. 证据清单

- 现状：convert.ts:357-499（detect/extract/reattach）、convert.ts:873-879、convert.ts:1376、App.tsx:1356-1360、1707-1713、1790-1796、1813-1837、2783-2829、3998-4000、1547；i18n zh-CN.ts:241/501/508；summary.ts、customFormulas.ts:216-240、tasks.ts:33、toolRunner.ts:18。
- OSS 无 pivot：`npm view @univerjs/sheets-pivot` → E404；pnpm-lock grep "pivot" 零命中；node_modules/@univerjs 仅 5 包。
- Pro pivot：`npm view @univerjs-pro/sheets-pivot` → 1.6.3（含 1.4.0），dependencies 含 engine-pivot/pivot-cache/license；`npm search @univerjs-pro` → 全家桶 license "Univer Office SDK Licensing"。
- 官方文档：docs.univer.ai《Pivot Table》（功能面、preset-sheets-advanced、商业授权表述）、《Import and export》（conversion backend 要求）。
