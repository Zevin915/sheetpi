# 数据透视表开源生态调研（第二轮：开源集成 vs 自研，只调研不实施）

日期：2026-12-15 · 基于 0.1.9（e289da0）· 分支 hz915/dab
第一轮调研：`docs/research-20261215-pivot.md`（commit 0defd02，分支 hz915/pivot-feasibility-research，尚未合入本分支）——本文与其互引。

主人对第一轮的三点修正（本文按此执行）：

1. **硬需求重新定位**：不是"只读渲染"也不是"AI 汇总替代"，而是两个硬需求——
   - **保真**：编辑后保存/导出不丢文件里已有的透视表；
   - **创建**：能在 SheetPi 里新建透视表，写出的 xlsx 在 Excel/WPS 打开是**真透视表**（可刷新、可改字段布局）。
2. **一律排除商业付费方案**（Univer Pro 不做兜底），只评估开源 / 免费 / 自研。
3. **估算口径**：执行者是 AI worker，全文用「小时级 / 半天级 / 天级」，不用人日。

---

## 0. 结论一句话

**两条硬需求都有纯开源路线可走：保真 = SheetPi 现有 `reattachPivotParts` 部件搬回机制的扩展（1-2 天级）；创建 = 按 excelize（BSD-3）已验证 7 年的「最小部件集 + refreshOnLoad」蓝图做 TS 自研写出（4-7 天级），openpyxl 对象模型与 Luckysheet 聚合语义作参考、SummaryModal 拖字段面板作 UI 底座。Luckysheet/fortune-sheet 不做整体移植（耦合高/已归档/无 xlsx 部件输出），Univer Pro 按主人指示整体排除。**

---

## 1. 开源方案扫描一览表

调研方法：逐仓库浅克隆源码实测（走 ghfast 镜像）+ GitHub issue / 官方文档核对，检索日期 2026-12-15。

| 项目 | 协议 | 维护状态 | pivot 能力边界 | 技术栈 | 可否集成进 SheetPi | 可借鉴点 |
|---|---|---|---|---|---|---|
| **excelize** (xuri/qax-os) | **BSD-3-Clause** | 活跃 | **创建/读/删 xlsx 真 pivot**（仅 worksheet 源） | Go | 不能直接用（Go），**可移植** | ⭐ 最小部件集完整蓝图 |
| **openpyxl** | MIT | 活跃 | 读/保留/改属性（refreshOnLoad）；创建"不打算支持" | Python | sidecar 方式代价高，**作参考** | ⭐ OOXML pivot 对象模型全集 |
| **Luckysheet** | MIT | **已归档**（2025-08） | 应用内交互式 pivot（拖拽/聚合/排序/筛选），**不落 xlsx pivot 部件** | JS/jQuery 时代 | 整体移植不可行，借语义 | 聚合语义、配置模型 |
| **fortune-sheet** (ruilisi) | MIT | 活跃（2025-12） | **无 pivot**（master 全树 grep 零命中） | TS/React | 无可集成 | — |
| **PivotTable.js / react-pivottable** | MIT | 活跃/缓慢 | 纯前端聚合渲染（任意数组），无 OOXML 概念 | CoffeeScript / React | 渲染层可插，**不必引入** | 聚合器模板、拖拽 UI 参考 |
| **ExcelJS** | MIT | 缓慢 | **无**：读入后 pivot 部件丢失（issue #261/#1678 open） | JS | 现用，不改 | — |
| **SheetJS 社区版** | Apache-2.0 | 活跃 | **无**：源码 grep pivot 零命中（issue #71 自 2014） | JS | — | — |
| **calamine** | MIT | 活跃 | **读**：解析 cacheDefinition/cacheRecords 迭代缓存数据（PR #559），不解析布局、不写 | Rust | 不能直接用，作参考 | cacheRecords 解析参考 |
| AG Grid 社区版 | MIT | 活跃 | **pivot 在 Enterprise**（$999/开发者起） | JS | ❌ 付费墙 | — |
| RevoGrid (@revolist/revogrid) | MIT | 活跃 | **pivot 在 Pro**（pro.rv-grid.com，issue #589 官宣指 Pro） | JS | ❌ 付费墙 | — |
| jspreadsheet-ce | MIT | 活跃 | **无且不打算做**（issue #296 维护者原话 "unfortunately we won't have support for that"；Pro 有付费 pivot 产品页） | JS | ❌ | — |
| **Univer OSS** | Apache-2.0 | 活跃 | **引擎/UI/缓存全在 @univerjs-pro 付费域**（第一轮已证）；OSS 残留见 1.10 | TS | 引擎不可用 | GETPIVOTDATA 函数实作可借 |

### 1.1 Luckysheet（MIT，已归档）

- 仓库 `dream-num/Luckysheet`：16.6k★，**已归档**（最后推送 2025-08），npm `luckysheet` 2.1.13。
- pivot 全部实现在单文件 `src/controllers/pivotTable.js`（**3789 行**，default export 一个巨型对象），另有 `src/demoData/sheetPivotTable.js`、`sheetPivotTableData.js` 演示数据。
- 能力面：行/列/值/筛选四区拖拽、聚合 sum/count/avg/max/min（`getSumTypeName`/`caljs`）、排序（`orderbydata1D`）、值筛选（`rowhidden`/`selected`）、`createPivotTable` 把结果写进新 sheet 的单元格。
- **关键边界：它写的是自家数据模型的静态格子，不生成 pivotCacheDefinition/pivotTable XML 部件**——Luckysheet 自己的 xlsx 导出链路不落真 pivot。所以对"创建真透视表"这个硬需求，它只能给**聚合语义与配置模型**参考，给不了 XML 写出参考。
- 耦合度：单文件 import 了 ~15 个内部模块（`global/getdata`、`global/datecontroll`、`global/format`、`global/sort`、`global/refresh`、`global/editor`、`methods/get` 等），UI 事件与计算逻辑混在同一对象里。整体移植等于重建 Luckysheet 的一小半运行时，且上游已归档、坑无人修。

### 1.2 fortune-sheet（MIT，Luckysheet 社区继任）

- 仓库 `ruilisi/fortune-sheet`（`dream-num/fortune-sheet` 已 404）：3.76k★，活跃（2025-12 有推送），packages 只有 `core` / `formula-parser` / `react`。
- **master 全树（418 文件）grep "pivot" 零命中**：社区继任没有继承 Luckysheet 的透视表模块。结论：pivot 方向上 fortune-sheet 无可借之物。

### 1.3 PivotTable.js / react-pivottable（MIT）

- `nicolaskruchten/pivottable` npm 2.23.0：核心 `src/pivot.coffee`（**1140 行** CoffeeScript）——聚合器模板（sum/count/average/countUnique/listUnique/min/max/first/last + 各类 fraction-of）、表格渲染器、拖拽 UI。周边 d3/c3/plotly 渲染器独立包。
- `plotly/react-pivottable` npm 0.11.1：`src/` 共 **2025 行**——`PivotTableUI.jsx`（591 行，React 拖拽面板）、`Utilities.js`（815 行，聚合器与布局引擎，`aggregatorTemplates` 在 177 行起）、`TableRenderers.jsx`（354 行）。
- 边界：对**内存数组**做聚合渲染，完全不知道 xlsx/OOXML 的存在，不能读写 pivot 部件。
- 对 SheetPi：渲染与 UI 理论上可插（React 同栈），但 SheetPi 已有 SummaryModal 拖字段面板 + Univer 网格渲染，**引入第三套渲染体系反而增加维护面**；参考价值大于集成价值。

### 1.4 openpyxl（MIT）⭐ 对象模型参考

- PyPI 3.1.5 实测，`openpyxl/pivot/` 包共 **2664 行**：`cache.py`（965）/ `table.py`（1261）/ `fields.py`（326）/ `record.py`（111）。
- 官方文档（openpyxl.readthedocs.io/en/stable/pivot.html）原话：提供 pivot **读支持以在存盘时保留**；规范"extensive, is not very clear"，**创建不在设计目标内**；但编辑已有 pivot 的属性是支持的，官方示例即 `pivot.cache.refreshOnLoad = True`。
- 实践口径（Stack Overflow/社区共识）：从零创建不可靠，常用招是模板文件 + 刷新。
- 对 SheetPi：它是**规范覆盖面最全的开源对象模型**（描述符式 class，几乎逐条对应 ECMA-376 pivot 元素与属性），TS 移植写解析器/写出器时作属性清单与默认值参考，比 excelize 更全。

### 1.5 ExcelJS（现用保存链）

- MIT，npm 4.4.0。不支持 pivot：读取时 pivot 部件不进模型、全量重写时丢弃。
- 佐证 issue（本轮实测检索）：#261 "Losing formatting/pivot table from loaded file"（open）、#1678 "Losing Pivot tables when loading a file"（open）、#3021 "Add page fields support to pivot tables"（open，社区在催 pivot 功能但无排期）。
- 结论不变：exceljs 保存链注定丢 pivot，唯一出路是 zip 层部件搬回（SheetPi 已有，见 3.1）。

### 1.6 SheetJS 社区版（Apache-2.0）

- npm `xlsx` 0.18.5；浅克隆源码 grep "pivot" **零命中**；最早的功能请求 issue #71（2014 "Working with pivot tables"）至今未实现。
- 结论：无 pivot 读写，社区对比文章（pkgpulse 2026-11）也明确其"不承诺 pivot 支持"。与 exceljs 同属"全量重写型"，不存在部件保留通道。

### 1.7 excelize（BSD-3-Clause）⭐ 最小部件集蓝图

- 仓库 `xuri/excelize`（GitHub 组织现挂 `qax-os/excelize`），license 文件实测 BSD-3-Clause。**2019 年 2.0.2 起就有 pivot API**：`AddPivotTable` / `GetPivotTables` / `DeletePivotTable`，最新 2.11.0。
- 实现体量（实测 wc -l）：`pivotTable.go`（1638）+ `xmlPivotTable.go`（311）+ `xmlPivotCache.go`（206）= **2155 行 Go**，读写删全覆盖。
- **最关键的工程决策（直接可抄）**：`addPivotCache`（pivotTable.go:668-721）写 pivotCacheDefinition 时 `SaveData: false` + `RefreshOnLoad: true`——**根本不写 pivotCacheRecords 部件**，把缓存记录留给 Excel 打开时自己刷新。共享项（sharedItems）从源区间现扫，分 string/number/bool/error/missing 五类（`addStringItem`/`addNumberItem`/`addBooleanItem`/`addErrorItem`/`addMissingItem`，pivotTable.go:443-499）。
- 版本号戏法（templates.go:202-203）：`createdVersion=3`（Excel 2007）+ `refreshedVersion=8` + `minRefreshableVersion=3`——让 Excel 把文件当作"老版本创建、新版本刷新过"，最大化向后兼容。这套输出已被 excelize 用户在 Excel 上验证了 7 年。
- 包级接线（pivotTable.go:294-317）：workbook rels 加 pivotCacheDefinition 关系 → workbook.xml 加 `<pivotCaches>` → sheet rels 加 pivotTable 关系 → `xl/pivotTables/_rels/pivotTableN.xml.rels` 指回 cacheDefinition → `[Content_Types].xml` 加 Override。与 SheetPi 现有 `reattachPivotParts` 的接线逻辑**同构**。
- 局限：只支持 worksheet 源（不支持 OLAP/多区合并，pkg.go.dev 文档原话）；读侧不解析 pivotCacheRecords（不读缓存记录，只读定义）。
- **对 SheetPi：Go 实现不能进 Tauri/JS 应用，但逐函数 TS 移植是最短路径**（详见 3.2 路线 B-b）。

### 1.8 calamine（Rust，MIT）

- PR #559（CHANGELOG 实测）加入 pivot **读取**：`pivot_tables()` 按 sheet→pivotTable 部件→cacheDefinition→cacheRecords 的关系链解析出元数据，`pivot_table_data()` 返回缓存记录迭代器（`src/xlsx/mod.rs:1391-1470` 附近）。
- 边界：只读缓存数据（含 shared item 索引与 n/s/d/b/m/e 类型处理），不解析 pivotTable 布局，不写。
- 对 SheetPi：Rust 不能直接进 JS 侧；它是 **pivotCacheRecords 解析**的参考实现（若日后 SheetPi 需要读别人的缓存记录——比如离线展示不刷新的 pivot——可参照它的类型分支表）。

### 1.9 AG Grid 社区版 / RevoGrid / jspreadsheet-ce（付费墙确认）

- AG Grid：pivot 明确是 Enterprise 功能，Community（MIT）不含；定价 $999/开发者起（ag-grid.com/license-pricing）。**排除**。
- RevoGrid：npm 包 `@revolist/revogrid`（MIT，4.33.0）本体无 pivot；issue #589 官宣 "First iteration of Pivot Grid Released" 指向 `pro.rv-grid.com/demo/pivot`——**付费**。排除。
- jspreadsheet-ce：MIT（npm 5.0.4）；issue #296 维护者答复 "unfortunately we won't have support for that"；官方 Pro 产品线有独立 pivot 产品页（jspreadsheet.com/products/pivot，付费）。排除。

### 1.10 Univer OSS 仓库里的 pivot 痕迹（实抓 main 分支 tarball）

OSS 引擎仍无 pivot（与第一轮 npm 结论一致），但残留四处可用/可借的东西：

1. **`packages/engine-formula/src/functions/lookup/getpivotdata/index.ts`（517 行，真实现，Apache-2.0）**：不依赖 pivot 引擎，靠扫描结果区解析 GETPIVOTDATA——识别 `Sum of X`/`Count of X` 等聚合前缀、`TOTAL` 后缀、`Grand Total` 标签，扫描上限 200 行 × 50 列。**SheetPi 第一轮提到 GETPIVOTDATA 只有名字没实现，这 517 行可以直接移植**。
2. `packages/sheets/src/services/permission/permission-point/worksheet/pivot-table.ts`：pivot 权限点定义（给 Pro 插件挂的钩子位）。
3. `function-map.ts` / `function-names.ts` 的 pivot 注册痕迹。
4. **PIVOTBY 函数在 dev 分支**（`packages/engine-formula/src/functions/logical/pivotby/index.ts`，main 上还没有）——Excel 365 新函数方向，说明官方在公式层补 pivot 体验，但引擎仍闭源。

---

## 2. xlsx 规范侧：pivot 部件结构与最小可用集

### 2.1 三部件与五处接线

ECMA-376（Part 1 §18.10）里一个可工作的 pivot 由三个部件组成：

| 部件 | 内容 | 必须吗 |
|---|---|---|
| `xl/pivotCache/pivotCacheDefinition{n}.xml` | cacheSource（worksheet：ref+sheet 名）、cacheFields[]（字段名 + sharedItems 共享项及其类型标志） | 必须 |
| `xl/pivotCache/pivotCacheRecords{n}.xml` | 每条源记录的值（引用共享项索引或内联值） | **可不写**（refreshOnLoad 捷径） |
| `xl/pivotTables/pivotTable{n}.xml` | location、pivotFields[]（axis/dataField/items）、rowFields/rowItems、colFields/colItems、pageFields、dataFields（fld+subtotal）、pivotTableStyleInfo | 必须 |

五处接线（全 zip 层字符串/结构操作，JSZip 可做）：`[Content_Types].xml` Override（两类部件 + records 若有）→ `xl/_rels/workbook.xml.rels` 加 cacheDefinition 关系 → `xl/workbook.xml` 加 `<pivotCaches>` → sheet 的 rels 加 pivotTable 关系 → `xl/pivotTables/_rels/pivotTableN.xml.rels` 指回 cacheDefinition。SheetPi `reattachPivotParts`（convert.ts:438-499）已经把这五处全实现了——**创建路线复用同一套基建**。

### 2.2 规范全集 vs 最小创建集

- 规范全集很大：pivotTableDefinition 的 CT 定义 ~90+ 个属性，pivotField 一个元素就有 ~60 个属性（openpyxl `table.py` 1261 行、`cache.py` 965 行是旁证）；Excel 自己写的文件还带 formats/conditionalFormats/chartFormats 等扩展块。
- **但"创建一个可刷新的真透视表"只需要其中一小撮**——excelize 用实践证明了最小集：

**最小创建集（行/列/值/筛选 + sum/count/avg/min/max + 可刷新）：**

1. **pivotCacheDefinition**：
   - 属性：`SaveData="0"`、`refreshOnLoad="1"`、`createdVersion="3"`、`refreshedVersion="8"`、`minRefreshableVersion="3"`、`recordCount`（可省）
   - `<cacheSource type="worksheet"><worksheetSource ref="A1:D120" sheet="订单明细"/></cacheSource>`（自造示例：订单明细 sheet 的源数据区）
   - `<cacheFields>`：每个源字段一个 `<cacheField name="…">` + `<sharedItems>`——字符串字段列 item 列表（`<item v="华东"/>…` + count）；数值字段只给标志（`containsString="0" containsNumber="1" containsInteger`、`minValue/maxValue`）+ 不列 item
2. **不写 pivotCacheRecords**（SaveData=0 + refreshOnLoad=1，Excel 打开自动按 cacheSource 重刷）
3. **pivotTable**：
   - 属性：`name`、`cacheId`、`dataCaption="Values"`、`createdVersion/updatedVersion/minRefreshableVersion`、`useAutoFormatting`、`itemPrintTitles`、（可选 `rowGrandTotals/colGrandTotals`、`compact/compactData` 布局）
   - `<location ref="F3:L18" firstHeaderRow="1" firstDataRow="1" firstDataCol="1"/>`（ref 与静态结果区一致）
   - `<pivotFields>`：每个源字段一个，落在行区的加 `axis="axisRow"`，列区 `axis="axisCol"`，筛选区 `axis="axisPage"`，值区 `dataField="1"`；行/列字段带 `<items>`（共享项索引 `<item x="0"/>…` + 默认项）
   - `<rowFields><field x="2"/></rowFields>`、`<rowItems count="1"><i><x/></i></rowItems>`（**最小占位即可，Excel 刷新后重建完整 items**——excelize 就这么写，7 年用户验证）
   - `<colFields>`/`<colItems>` 同理；`<pageFields><pageField fld="1" hier="-1"/></pageFields>`
   - `<dataFields><dataField name="Sum of 销售额" fld="3" subtotal="sum" baseField="0" baseItem="0"/></dataFields>`（subtotal ∈ sum/count/avg/max/min）
   - `<pivotTableStyleInfo name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" …/>`
4. 五处接线（见 2.1）。
5. **应用内同时写静态结果值**到 location 区域（SheetPi 自己不刷新部件，必须双写：静态值给 SheetPi 首屏 + 部件给 Excel/WPS 刷新）。

### 2.3 refreshOnLoad 捷径的两面

- 好处：省掉 pivotCacheRecords（大文件少一半体积）、省掉 rowItems/colItems 的完整展开、**编辑后保存的旧缓存问题一并解决**（打开即刷新）。
- 代价/边界：SheetPi 应用内看到的静态值若与源数据不同步，Excel 打开刷新后会变——需要文案管理预期（与第一轮 L0 结论一致）；WPS 对 refreshOnLoad 的行为需实测（见 5 风险）。

### 2.4 解析 + 按源重算的最小集（L1 只读用）

若要在应用内**读**已有 pivot 并按源数据重算：解析 cacheDefinition（字段+共享项）→ pivotTable（行/列/值/筛选字段与顺序、subtotal 设置、grand totals 开关）→ 数据从 cacheRecords 读（参考 calamine PR #559 的类型分支）或直接从 cacheSource.ref 区间现读（更简单且总是新鲜）。聚合语义参考 Luckysheet `pivotTable.js` 与 react-pivottable `Utilities.js` 的 aggregatorTemplates。GETPIVOTDATA 参考解析直接移植 Univer OSS 的 517 行实现。

---

## 3. 硬需求路线评估（估算 = AI worker 小时级/天级）

### 3.1 需求一：编辑后保存保真（路线 A：zip 层部件搬回，扩展现有机制）

现状（第一轮已盘，本分支 convert.ts:357-499 实测仍在）：未编辑保存已 byte 级保真（`extractPivotParts` + `reattachPivotParts`）；编辑后 `confirmPivotLoss` 主动剥离、静默自动保存跳过写盘、sparse 模式全程不带部件。

改动面与估算：

| 项 | 内容 | 估算 |
|---|---|---|
| A1 | 保存决策从「未编辑才保留」改为「始终回注」：回注前对 cacheDefinition 打 `refreshOnLoad="1"` 字符串补丁（Excel 打开自动重刷，解决陈旧缓存）；确认框文案改写（"会丢失" → "Excel/WPS 打开时自动刷新"）；silent 自动保存改为可回注 | 4-8 小时 |
| A2 | 防御分支：pivot 源 sheet 被删/改名 → 剔除该 pivot 的部件与关系（避免 Excel 报修复）；源区间被清空/破坏 → 降级剔除 + 提示；多 pivot/多 sheet 遍历正确性 | 4-8 小时 |
| A3 | sparse 模式接线：native.ts / dataStore.worker.ts 链路带上 `__pivotRaw`（或明确提示 sparse 不保 pivot） | 2-4 小时 |
| A4 | fixture（自造样例：单 pivot / 页字段 / 多值字段 / 双 pivot 共享缓存）+ Excel(双平台) + WPS 实测回归 + AI 工具链冒烟 | 4-8 小时 |
| **合计** | | **1-2 天级** |

风险：悬空引用产出 Excel 修复弹窗（A2 必须穷尽）；"打开会刷新"的预期管理。

### 3.2 需求二：创建真透视表

#### 路线 B-a：开源移植（Luckysheet / fortune-sheet pivotTable 模块 → Univer 网格）

- **fortune-sheet：无模块可移**（1.2 节，pivot 零痕迹）。
- **Luckysheet：模块存在但不值得整体移植**。耦合度实测：3789 行单 controller，import 15 个内部模块，UI（拖拽面板/筛选 slider）、计算（聚合/排序）、写入（自家 dataModel）三者混编；渲染写入要全部改对 Univer 的 ICellData/数据模型；上游已归档。
- 真正可搬的东西只有两样：**聚合语义**（sum/count/avg/max/min + 排序 + 值筛选的行为约定）与**配置模型**（rows/cols/values/filters 的 JSON 结构——与 SheetPi `summary.ts` 现有模型几乎同构）。
- 估算（若硬做整体移植）：剥离计算核心 6-12 小时 + UI 对 Univer 重写 2-4 天级 + 与保存链整合 1-2 天级 ≈ **3-5 天级**，得到的是"静态写值"型 pivot（Luckysheet 本来就不产 xlsx 部件），后续维护自己扛。
- **结论：不移植。只把 Luckysheet 当语义参考（零成本，读代码即可）。**

#### 路线 B-b：自研写出（ECMA-376 最小集，excelize 蓝图 TS 移植）⭐ 推荐

- 可行性已被证明：excelize 用 2155 行 Go 做到了"写出 Excel 认、能刷新、能改布局的真 pivot"，最小集不写 records 部件（2.2 节）；SheetPi 已有全部 zip 接线基建（reattachPivotParts 同构）与 UI 底座（SummaryModal 拖字段面板、summary.ts 矩阵写入）。
- TS 移植蓝图（逐函数对照）：
  - `addPivotCache` → TS `buildCacheDefinition(sourceRange, fields)`：现扫源区间生成 sharedItems（五类型分支照抄 addStringItem/addNumberItem/…）
  - `addPivotTable` → TS `buildPivotTableDefinition(layout)`：最小占位 rowItems/colItems
  - 接线 → 复用/参数化 `reattachPivotParts` 的五处 patch 逻辑
  - 属性全集与默认值 → 对照 openpyxl `pivot/table.py`、`cache.py`
- UI：SummaryModal 拖字段面板扩展四区（行/列/值/筛选）+ 聚合下拉（sum/count/avg/min/max）——Luckysheet 配置模型与 react-pivottable PivotTableUI 交互做参考。
- 估算：

| 项 | 内容 | 估算 |
|---|---|---|
| B1 | XML 写出器 TS 移植（cacheDefinition + pivotTable + sharedItems 扫描，预计 TS 600-900 行） | 1-2 天级 |
| B2 | 结果区静态值写入 + 应用内刷新语义（复用 summary.ts 矩阵写入；源数据变更后重算静态区） | 半天-1 天级 |
| B3 | 创建 UI（SummaryModal 四区改造 + pivot-create AI 工具） | 1-2 天级 |
| B4 | fixture + Excel(双平台)/WPS 实测：可刷新、可拖字段重排、页字段、多值字段、双 pivot 共缓存 | 1-2 天级 |
| **合计** | | **4-7 天级** |

- 副产品（同一引擎顺路可得）：
  - **L1 只读视图**：解析已有文件 pivot 定义 + 按源重算渲染只读区（解析参考 openpyxl/calamine，聚合参考 Luckysheet/react-pivottable）——1-2 天级；
  - **GETPIVOTDATA 函数**：移植 Univer OSS 517 行实现——4-8 小时。

#### 路线 B-c：Univer Pro——已排除

主人指示不要任何商业付费方案。Univer Pro pivot（@univerjs-pro 域，需授权费 + xlsx 往返还依赖服务端转换后端）从备选清单移除，仅此存档一句：若未来授权政策变化，第一轮文档 §2/§3 的评估仍有效。

### 3.3 三条路汇总（全开源，零授权费）

| 路线 | 覆盖硬需求 | 估算 | 主要风险 | 结论 |
|---|---|---|---|---|
| A zip 层搬回（扩展现有机制） | 保真 | 1-2 天级 | 悬空引用→Excel 修复弹窗 | **先做** |
| B-a 移植 Luckysheet 模块 | 创建（残缺：不产部件） | 3-5 天级 | 已归档、耦合高、白写 | **不做，只借语义** |
| B-b 自研写出（excelize 蓝图） | 创建 + 保真（同链路互益） | 4-7 天级 | WPS 刷新行为需实测 | **主攻** |

---

## 4. 推荐路线与下一步

1. **先走 A（1-2 天级）**：堵住"编辑即丢"的数据丢失风险，基建已在，是 B 的前置（部件五处接线代码复用）。
2. **再攻 B-b（4-7 天级）**：excelize 逐函数 TS 移植 + SummaryModal 四区 UI + 静态值双写。完成后 SheetPi 具备「创建真透视表」+「编辑保存保真」双能力，顺手把 L1 只读视图与 GETPIVOTDATA 带出来。
3. **Luckysheet / fortune-sheet 不移植**，只作语义/配置模型参考；PivotTable.js 不引入（渲染体系已有）。
4. 付费方案全部排除（主人指示）。

**下一步验证动作（B-b 立项前的小步验证，半天级）**：
1. 造三个 fixture（自造数据：①订单明细 + 单 pivot 行/值；②加页字段；③加列字段成二维）；
2. 用 JSZip 手写最小集 XML 注入 fixture（不接 UI，跑通"Excel 打开认 + 可刷新 + 可拖字段"）；
3. 同一文件在 Windows Excel、macOS Excel、WPS 三端开验；WPS 若不自动刷新，fallback 是把静态值双写做扎实（打开即可看，用户手动刷新一次）；
4. 验证通过再排 B1-B4。

---

## 5. 风险清单

- **Excel 修复弹窗（A）**：源 sheet 删除/改名后回注 → 悬空 rels。防御穷尽 + fixture 回归是 A2 的硬验收。
- **WPS 兼容（A/B）**：WPS 对 refreshOnLoad 自动刷新的行为无公开文档佐证（本轮检索未获一手资料），必须实测；兜底是静态值双写（所见即所得，刷新只是增强）。
- **布局对齐（B）**：Excel 刷新后按自身规则重排（日期分组、空项处理），SheetPi 静态区与 Excel 刷新后可能不完全一致——文案明示"以刷新为准"。
- **混合类型字段（B）**：sharedItems 的类型标志（containsSemiMixedTypes/containsString/containsNumber）填错会导致 Excel 修复；excelize 的五类分支是照抄对象。
- **测试基建缺口**（两路线共用）：当前无 pivot fixture；建议先建（同第一轮 §5 结论）。
- **Luckysheet 已归档**：若 B-b 中途想回头抄它更多语义，注意上游不会修任何坑。

---

## 6. 证据清单

**SheetPi 现状**（本分支实测）：`src/convert.ts:357-386`（detect）、`convert.ts:388-436`（extract，含 pivotTable 自身 rels 随 parts 一起走）、`convert.ts:438-499`（reattach 五处接线）、第一轮文档 §1 的 App.tsx 决策链在 0.1.9 未变。

**克隆实测**（ghfast 镜像，检索日 2026-12-15）：

- excelize：`pivotTable.go`（1638 行；addPivotCache 668-721 = SaveData:0+RefreshOnLoad:1；addPivotTable 725-813 = 最小占位 rowItems/colItems；接线 294-317）、`xmlPivotTable.go`（311）、`xmlPivotCache.go`（206）、`templates.go:202-203`（版本号 3/8）。BSD-3-Clause（LICENSE 实测）。文档：pkg.go.dev `github.com/xuri/excelize/v2`、xuri.me/excelize/en/pivot.html。
- openpyxl 3.1.5（PyPI sdist 实测）：`openpyxl/pivot/{cache.py 965, table.py 1261, fields.py 326, record.py 111}`；官方文档 openpyxl.readthedocs.io/en/stable/pivot.html（"read-support…preserved"、refreshOnLoad 官方示例）。
- Luckysheet：`dream-num/Luckysheet` archived（gh api 实测，16.6k★，MIT）；`src/controllers/pivotTable.js` 3789 行、import 15 内部模块。
- fortune-sheet：`ruilisi/fortune-sheet`（gh api：MIT、3760★、active）；master 树 418 文件 grep pivot = 0。
- PivotTable.js：`src/pivot.coffee` 1140 行；react-pivottable `src/` 2025 行（PivotTableUI.jsx 591、Utilities.js 815，aggregatorTemplates@177）。
- SheetJS：源码 grep pivot = 0；issue #71（2014，open 后关闭未实现）。
- ExcelJS：issues #261、#1678（pivot 丢失，open）、#3021（page fields 请求，open）。
- calamine：CHANGELOG "Added support for reading data from Pivot Tables… [PR #559]"；`src/xlsx/mod.rs` pivot_tables()/pivot_table_data()。
- Univer OSS（main tarball 实测）：`getpivotdata/index.ts` 517 行真实现；`sheets/…/pivot-table.ts` 权限点；PIVOTBY 在 dev 分支（raw 探测 200/404）。
- 付费墙：AG Grid ag-grid.com/javascript-data-grid/pivoting（Enterprise 功能）+ license-pricing（$999/开发者）；RevoGrid issue #589（"Pivot Grid Released"→pro.rv-grid.com）；jspreadsheet issue #296（"unfortunately we won't have support for that"）+ jspreadsheet.com/products/pivot（Pro 付费产品页）。

**与第一轮互引**：本文 3.1 = 第一轮 L0 的开源依据细化；本文 B-b = 第一轮 L2 路线 B 的降维实现（最小集写出去掉 60-120 人日焦虑）；第一轮 §2 的 Univer Pro 结论在本轮按主人指示升级为"排除"。（第一轮文档在 `hz915/pivot-feasibility-research` 分支，反向引用行待两分支合并时补。）
