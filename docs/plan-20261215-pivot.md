# SheetPi 透视表实施规划（V 验证 → A 保真 → B-b 创建）

> **输入**：主人已批准全量推进「半天验证 → A 保真 → B-b 创建真透视表」。两轮调研已合进本分支：
> `docs/research-20261215-pivot.md`（第一轮，`0defd02`，下称「第一轮」）和
> `docs/research-20261215-pivot-opensource.md`（第二轮，`173d54d`，下称「第二轮」）。
>
> **行号基准**：main `2e0181d`（0.1.9）。估算口径：执行者全是 AI worker，全文只用小时级 / 天级，按 10 小时 ≈ 1 天折算。
> 第一轮的估算用的是旧口径，本文不沿用它的数字，只沿用它的现状盘点。
>
> **决策记录（2026-12-15）**：主人拍板新建透视表的默认布局用紧凑布局（Excel 新版默认样式），接受 PB-3、PB-4 各多 2-3 小时。本文的布局建议、V 的 F3 夹具和 B-b 的估算已按此更新；表格布局留作后续选项。
>
> **核验标记**：✔ 实跑过 ｜ ◐ 读码或读包得出、没有实跑 ｜ ✘ 核验不成立。
> 本文只做规划：没有改产品代码，没有开过 WPS / Excel，也没有跑 e2e（要开发服务器，尾段还有既有抖动）。

---

## 0. 结论速览

| 阶段 | 目标 | 任务包 | 估算 | 出口门禁 |
|---|---|---|---|---|
| V 验证 | 证明「手写最小集 + refreshOnLoad + 不写 records」在 Excel / WPS 上成立，把 WPS 的行为测成结论 | PV-1、PV-2 | 6-8 小时（半天级） | G-V（§3.5） |
| A 保真 | 编辑后保存、导出、大文件模式保存都把透视部件搬回去；悬空引用有防御 | PA-1 ~ PA-4 | 20-30 小时；PA-3 与 PA-2 并行时关键路径 17-25 小时（1-2 天级） | G-A（§4.5） |
| B-b 创建 | 选区 → 四区配置 → 写出真透视表（紧凑布局）；副产品：只读视图、GETPIVOTDATA 中文标签 | PB-0 ~ PB-8 | 53-80 小时：主体 44-66 小时（4-7 天级）+ 副产品 9-14 小时（约 1 天级）；两个 worker 并行时，功能做齐（到 PB-5）约 34-51 小时，连同 PB-7、PB-8 收尾约 44-66 小时 | G-B（§5.5） |

三阶段合计 79-118 小时。若 V 发现 WPS 必须有 records 部件才肯刷新，B-b 追加 1-2 天级（§3.6）。

六个关键判断：

1. **A 比调研估的简单，但现状有一处缺陷调研没发现。** 大文件模式（sparse）保存时 Rust 只替换目标 worksheet，其余 zip 条目原样复制，透视部件天然保真（◐ `src-tauri/src/sparse.rs:829-917`）——A3 从「把 `__pivotRaw` 穿三层接线」缩成「补提示 + 打补丁 + 实测」。另一边，「未编辑保真」在双缓存文件上只接得回第一个缓存（◐ `src/convert.ts:413`、`:466`），这是一个今天就存在的缺陷，A 顺手修掉。
2. **GETPIVOTDATA 不用移植。** 装机的 Univer 1.4.0 已经带了完整实现并自动注册（◐ `@univerjs/engine-formula@1.4.0` 的 `lib/plugin-BO47k05w.js:31977`、`:34036`、`:44035-44043`），缺的只是中文标签（「求和项:」「总计」「汇总」）。B 阶段这项从「移植 517 行」改成「中文标签层 + 用例」，3-5 小时。
3. **V 的唯一不确定点是 WPS 对 `refreshOnLoad` 的态度，而本机没有 Excel。** worker 能自测的只有 WPS macOS 和 LibreOffice；Excel 双平台和 WPS Windows 必须主人目验，每轮 30-45 分钟。规划把这拆成「worker 做得完的部分」和「必须交接的部分」，不让 V 卡在等目验上。
4. **保真的防御做「跟随」而不是「剔除」。** 源表改名、宿主表改名都能靠「导入时记下的表 id」跟随；源表被删时按「字段名指纹」在全簿重新定位；实在定不了才剔除，并在手动保存时弹确认。保存末尾加一道整包自检，自检不过宁可整包剔除，也不产出会让 Excel 弹「修复」的文件。
5. **B-b 写紧凑布局的透视表，放在新工作表。** 默认布局是 Excel 新版的默认样式紧凑布局，主人 2026-12-15 拍板。紧凑布局的静态渲染比表格布局多三件事：行字段并成一列并用左内边距缩进，表头多一格「列标签」，缩进要补导出和导入。PB-3、PB-4 因此各多 2-3 小时。装机的 Univer 对紧凑布局有现成的 GETPIVOTDATA 祖先推断（✔ `plugin-BO47k05w.js:32093-32143`），这一块不用额外做。放新工作表仍是零覆盖风险，表格布局留作后续选项。
6. **分支从 main 新开，和在途分支只有同文件不同 hunk 的重叠。** 唯一要排队的是 B-b 的 AI 任务接线（PB-5）：它和批量操作 API 改同一批文件，排在批量操作 API 落地之后。

---

## 1. 对两轮调研结论的核验

| # | 调研的结论（出处） | 我做了什么 | 结果 |
|---|---|---|---|
| 1 | 「sparse 模式全程不带部件」；A3 = `native.ts` / `dataStore.worker.ts` 链路带上 `__pivotRaw`（第二轮 §3.1 表头与 A3，第一轮 §1.3） | 读 `src-tauri/src/sparse.rs:829-917`、`src/native.ts`、`src/dataStore.worker.ts` | ✘ 不成立。`save_patched` 生成新 zip 时只替换目标 worksheet，其余条目逐个 `std::io::copy`，透视部件、workbook rels、`[Content_Types].xml` 原样过去。`dataStore.worker.ts` 是浏览器端的 sql.js 查询仓，和存盘无关。真正的缺口只有三个：`sparse_open`（`sparse.rs:469`）不返回透视信息，所以没有提示；编辑后没有 `refreshOnLoad`；从来没有实测过。A3 按此重新定范围（§4.2.4）。◐ 未实跑 |
| 2 | 「GETPIVOTDATA 函数：移植 Univer OSS 517 行实现，4-8 小时」（第二轮 §3.2 副产品、§2.4） | 读装机包 `@univerjs/engine-formula@1.4.0` 的 `lib/plugin-BO47k05w.js` | ✘ 不用移植。`Getpivotdata` 类在 :31977（最少 2 个参数、最多 254 个），登记在 `functionLookup`（:34036），进 `ALL_IMPLEMENTED_FUNCTIONS`（:43630），由 `FormulaController._registerFunctions()`（:44035-44043）无过滤全量注册。`src/formulaList.ts:2` 的 `FORMULA_NAMES` 里也已经有 `GETPIVOTDATA`。缺口是标签写死英文（:31919-31939：`"Grand Total"`、`" TOTAL"`、`"sum of "` 等前缀），扫描上限 200 行 × 50 列。改为 PB-6「中文标签层 + 用例」。◐ 运行时未实跑，PB-6 开工先做 1 小时探针确认 |
| 3 | 「未编辑保存已 byte 级保真」（两轮，第一轮 §1.2） | 读 `extractPivotParts`（`src/convert.ts:397-436`）、`reattachPivotParts`（:438-499） | ✔ 单缓存成立。✘ 多缓存有潜在缺陷：workbook rels 里只取第一个 `pivotCacheDefinition` 关系（:413 的正则没有 `g`），`workbookPivotCaches.replace(/r:id="[^"]+"/, …)`（:466）也只换第一个 rId。文件里有两个及以上缓存时，未编辑保存也会接错。◐ 代码推断、没有实测，V 的 F4 夹具复现，PA-1 修 |
| 4 | A2「源 sheet 被删 / 改名 → 剔除该 pivot 的部件与关系」（第二轮 §3.1） | 读 reattach 的按表名匹配（`src/convert.ts:470-499`）和导入时的表 id 赋值（`worksheetToData`，:1125） | 改名不必剔除，可以跟随。现状 relations 按表名存，宿主表一改名，保存时就被静默跳过（:480 的 `continue`），留下孤儿部件；`worksheetSource sheet="…"` 同样按名绑定。方案改为「按表 id 跟随改名 + 字段名指纹定位」（§4.2.3） |
| 5 | 「测试基建缺口：当前无 pivot fixture」（第二轮 §5） | 查 `scripts/fixtures/`、`scripts/test-regressions.ts:366-403`、`scripts/e2e.py:679-692` | 部分成立：没有透视 xlsx 夹具文件；但已有手搭 zip 的透传用例（`test-regressions.ts:381-403`）和提示条 e2e（15.7c）。另外有两处硬编码断言会卡住 A：`scripts/test-confirm-undo.ts:81` 断言 `App.tsx` 里两处 `confirmPivotLoss` 的调用形状，`scripts/e2e.py:690` 断言提示条含「丢失」。A 改决策和文案时必须同一个提交里改它们 |
| 6 | A1「确认框文案改写」（第二轮 §3.1） | 读 `scripts/test-ai-prompt-guard.ts:58-105`、`audit-tools/.work/i18n/baseline_help_index.txt` | 有一笔隐性成本。`help.save.detail` 和 `help.autosave.detail`（`src/i18n/zh-CN.ts:1393`、`:1182`）写着「保存前会提示：pivot 定义/缓存会丢失」「含 pivot 的文件会跳过自动写回」，A 做完这两句就是错的，必须改。帮助索引基线（`baseline_help_index.txt` 第 5、9 行）逐字锁着这两条的前 90 字，提示词守卫会红两项，需要一次有意的基线刷新（独立提交，核对 diff） |
| 7 | V 步「同一文件在 Windows Excel、macOS Excel、WPS 三端开验」（第二轮 §4） | 查 `/Applications` | 本机没有 Microsoft Excel，只有 `LibreOffice.app` 和 `wpsoffice.app`（12.1.26046）。Excel 双平台没有自动化通道，只能主人目验。WPS macOS 可以 worker 自测，但国内主流是 WPS Windows，结论仍要目验 |
| 8 | V 步「跑通 Excel 打开认 + 可刷新 + 可拖字段」 | 设计夹具 | 补一个判读手法：每个夹具另出一份「哨兵版」，结果区静态值全写 999999。打开后哨兵消失 = 自动刷新生效，哨兵还在 = 没有自动刷新。否则「打开了、值也对」分不清看到的是缓存值还是刷新值 |
| 9 | 第二轮 §2.2 的最小集写法 | 对照规范回忆 | `<sharedItems>` 里的共享项元素按 ECMA-376 是 `<s v>`（字符串）/ `<n v>`（数值）/ `<b v>` / `<e v>` / `<m>`，`<item>` 是 `pivotField` 里的元素；第二轮写成 `<item v="华东"/>` 应是笔误。V-0 对照 excelize 源码时顺手确认，以源码为准 |
| 10 | 回注时会往 worksheet 里补 `<pivotTableParts>` 块（第一轮 §1.2）；第二轮 §2.1 列的五处接线里没有它 | 读 `src/convert.ts:490-496`；查本机 openpyxl 3.1.5；GitHub 代码检索 | ✔ 这个元素是合规的，第二轮少列了一处。现状在 worksheet XML 末尾追加 `<pivotTableParts count="N"><pivotTablePart r:id="…"/></pivotTableParts>`，它是 `CT_Worksheet` 的合法子元素，排在 `tableParts` 之后：Open XML SDK 的 `WorksheetPart` 清单里有它（`data/parts/WorksheetPart.json`），OfficeIMO 的元素顺序表里把它排在最后（`ExcelSheet.EnsureOrder.cs`），ClosedXML 的存盘代码里也有它。openpyxl 的 `CT_Worksheet` 模型里没有这个元素，它只写 sheet rels，按它的文档这样保留下来的透视表在 Excel 里可用（◐ 依据是文档和模型，没有亲手验）。网上也有资料说缺了这个元素 Excel 不显示透视表（WolfXL 文档），两边说法不一致；但两边都同意「rel 和元素都写」没有问题。结论：保持现状的做法（两个都写），第二轮的五处接线应读作六处。◐ 没有在三端实开，C0 顺带验基线 |

---

## 2. 实施者需要知道的现状（两轮调研之外的补充）

两轮调研已盘过的链路见第一轮 §1，这里只列规划中新确认、后面会反复引用的事实。

- **保存只有一个咽喉。** 所有保存和导出（写回、另存、下载）都从 `src/files.ts`（:554、:611、:633）汇到 `snapshotToXlsx`（`src/convert.ts:1280-1377`），透视回注是它的最后一步（:1376，`reattachCharts`、`reattachChartSheets` 之后）。A 和 B 的写出都接在这一步。
- **决策点只有三处。** `doSave`（`src/App.tsx:1760-1869`）在 :1790 用 `!doc.dirty` 决定是否保留透视，:1791 调 `confirmPivotLoss`，:1795-1796 剥掉 `__pivotRaw`，:1815 与 :1837 把文档状态清零。`onSaveAs`（:2783-2831）在 :2797-2800 是同一套判断。自动保存定时器（:2159-2178）在 :2168 用 `!pcount` 直接跳过含透视的文件。
- **导入时每张表有稳定 id。** `worksheetToData` 给表赋 `id: "sheet" + (序号 + 1)`、`name: ws.name`（`src/convert.ts:1125`），保存快照里带着同一个 id。这是「按 id 跟随改名」的基础。
- **大文件模式。** `sparse_open` 只返回 `{path, sheets, elapsed_ms}`（`src-tauri/src/sparse.rs:469`）；`save_patched`（:829-917）只换目标 worksheet。`src/App.tsx:1547-1573` 的 `openSparseFile` 完全不看透视。
- **汇总向导是透视 UI 的底座。** `src/modals/SummaryModal.tsx`（151 行）已有「列 / 行 / 值」三个投放区和字段云，样式类是 `.pivot-preview`、`.pv-col`、`.pv-row`、`.pv-value`；接线在 `src/features/chartWizard.ts:909`（`onOpenSummaryWith`）和 `:1113`（`onBuildSummaryWith`）；`src/App.tsx` 里 :3581 打开、:3634 构建、:3893 上下文、:4053-4057 工具栏按钮（受 `has("summary")` 控制，开关注册在 `src/appHelpers.ts:281`）、:4453 渲染。`src/summary.ts` 导出了 `Agg` 类型（:10）和 `AGG_LABEL`（:40）。
- **AI 任务的三处接线。** `src/tasks.ts` 的 `TASKS`（:20-88，`summary` 在 :33）和 `TASKS_EN`（:91-452，`summary` 在 :146-151）；`src/features/taskRunner.ts:73` 把任务名转成工具调用；`src/agent/toolRunner.ts:791-828` 是 `summary_op` 执行器，:18 引入 `buildSummary`。任务目录的枚举由 `TASKS` 推导（`src/agent.ts:54`），加任务不用改 `agent.ts`。
- **GETPIVOTDATA 已注册**（见 §1 第 2 条）。
- **既有透视文案的位置。** zh：`src/i18n/zh-CN.ts:241`（`app.confirm.pivotSave`）、:393（`app.notice.pivotDetail`）、:501（`app.toast.pivotsDetected`）、:508（`app.toast.savedPivotKept`）、:1182、:1393；en：`src/i18n/en-US.ts:246`、:398、:506、:513、:1187、:1398。

---

## 3. 阶段 V：验证步（半天级）

### 3.1 目标

用真文件回答三个问题，另外给现状链路留一份基线，结论写进 `docs/pivot-v-validation.md`：

1. 手写的最小集（`SaveData="0"` + `refreshOnLoad="1"`，不写 records）在 Excel Mac、Excel Windows、WPS 上能不能被识别为透视表。
2. 打开后会不会自动刷新（WPS 是唯一没有把握的一端）。
3. 能不能手动刷新、能不能拖字段改布局，另存后各端写出来的部件长什么样（给 B-b 当参照）。

基线（C0）：现状的 SheetPi 不做任何改动，把夹具打开、不编辑、另存，在三端打开另存出来的文件。「未编辑保真」这条路至今没有在三端实开过的记录；A 要改这段代码，先知道改之前是什么样。

### 3.2 夹具设计

数据表「订单明细」`A1:D121`：区域 / 产品 / 季度 / 销售额，120 行，用固定种子的伪随机数生成，每次结果一样。

| 夹具 | 内容 | 回答什么 |
|---|---|---|
| F1 | 行 = 区域，值 = 求和(销售额)，布局属性照 excelize 的默认写法 | 最小集基线（excelize 蓝图原样） |
| F2 | 行 = 产品，页 = 季度，值 = 求和(销售额)，布局属性照 excelize 的默认写法 | 页字段占位（结果区要下推两行） |
| F3 | 行 = 区域 + 产品，列 = 季度，值 = 求和(销售额) + 计数(销售额)，**紧凑布局**（布局属性照 Excel 样本：根 `indent="0" outline="1" outlineData="1"`，行字段不写 `compact` / `outline`），带行列总计 | 二维、多值、两个行字段的紧凑布局是否被认可（B-b 默认写这种）；缩进和小计怎么呈现 |
| F4 | 两张透视表各用一张源表，两个缓存 | 复现 §1 第 3 条的多缓存缺陷 |
| F5 | WPS macOS 里手工建一张透视表（两个行字段，默认布局）另存，再用脚本改两个源数据格子并打上 `refreshOnLoad="1"` | A 的产物形状在真实存盘文件上成立吗；真实文件里紧凑布局的标签缩进和小计长什么样 |
| F1s / F2s / F3s | F1-F3 的哨兵版（结果区静态值全写 999999） | 判读「是否自动刷新」（§1 第 8 条） |

F3 为什么照 Excel 样本写：Excel 新建透视表的默认就是紧凑布局，excelize 的默认写法却和它不一样。规划时下载核对了 apache/poi 的 `ExcelPivotTableSample.xlsx`（✔ `docProps/app.xml` 标 Microsoft Excel 16.0300）：根属性是 `indent="0" outline="1" outlineData="1"`，没有写 `compact` / `compactData`（规范默认都是开；◐ 经检索工具转述 ECMA TC45 草案的 `sml-pivotTable.xsd`，没有打开原文核对），行字段是 `<pivotField axis="axisRow" showAll="0">`，不带 `compact` / `outline`。excelize 的默认写法在四个布局属性里只写 `compactData="1"`，再给每个行、列字段各写上 `compact="0" outline="0"`（◐ `pivotTable.go:744-754`、`:1050-1051`，master `66d5f70f56`），渲染出来是哪一种布局没有验证过。B-b 要写的是 Excel 那一种，所以 F3 验它；F1、F2 保持 excelize 蓝图原样，继续回答「最小集成不成立」。表格布局的变体等真要支持时再加。

参照：同一个 POI 样本（Apache-2.0；GitHub API 实查该目录 836 个文件里名字含 pivot 的只有它一个）是「Excel 亲手写的」样本，规划时已下载核对过布局属性和表头单元格。V-0 重新下载一份，除了结构，再对照宿主表的表头单元格；它只有一个行字段，内层标签的缩进怎么存要看 F5 和 C6 的另存回传。

### 3.3 改动文件清单

| 文件 | 性质 | 内容 |
|---|---|---|
| `scripts/make-pivot-fixtures.ts` | 新增 | 夹具生成器：exceljs 写数据表，JSZip 注入手写的 XML 部件和五处接线，产物写到 `public/test-assets/pivot/`（生成物，不入库）。同一个脚本把 F1、F3、F4 过一遍现状链路另存到 `public/test-assets/pivot/current/`，给 C0 用 |
| `src/pivot/packageCheck.ts` | 新增 | `checkPivotPackage(zip): string[]`，整包接线不变量校验，纯函数，A 的保存自检直接复用 |
| `scripts/test-pivot-package.ts` | 新增 | 对全部夹具、F5 的原文件跑校验器，并用 `xlsxToSnapshot` 确认 SheetPi 能识别每个夹具的透视数 |
| `docs/pivot-v-validation.md` | 新增 | 三端开验矩阵、结论、对 A / B-b 的决策 |
| `docs/DEVELOPMENT.md` | 改 | 测试清单加一行 |

校验器要查的不变量（真实文件都应满足，所以也拿 F5 的原文件和 POI 样本跑一遍，确认不误报）：

1. 每个 `xl/pivotTables/pivotTableN.xml` 在 `[Content_Types].xml` 有 Override，并被某张表的 rels 以 pivotTable 类型引用。
2. 每个 pivotTable 的 rels 指向一个存在的 `pivotCacheDefinition`，它的 `cacheId` 在 `workbook.xml` 的 `<pivotCaches>` 里有一项。
3. 每个 `<pivotCache>` 的 rId 在 `xl/_rels/workbook.xml.rels` 里解析得到，cacheId 不重复。
4. `saveData="1"` 的缓存必须有 records 部件，`saveData="0"` 的缓存不得引用不存在的 records。
5. `worksheetSource` 的 `sheet` 是簿内存在的表名，`ref` 是合法的 A1 区域。
6. 同一个 rels 文件里 rId 不重复。
7. 如果 worksheet XML 里写了 `<pivotTableParts>`，它的每个 `r:id` 都要在该表的 rels 里有 pivotTable 关系，rels 里的每个 pivotTable 关系也要出现在这个元素里（两个方向都对）。不写这个元素也合法（openpyxl 就不写），SheetPi 两个都写。

### 3.4 实施顺序

| 步 | 内容 | 估算 |
|---|---|---|
| V-0 | 取参照：浅克隆 excelize（走 ghfast），对照 `pivotTable.go:668-813`、`xmlPivotCache.go`、`templates.go:202-203` 列一张「最小集元素清单」；openpyxl 3.1.5 的 pivot 模块本机已有（`/Users/hz/Library/Python/3.9/lib/python/site-packages/openpyxl/pivot/`）；下载 POI 样本，对照紧凑布局的属性和宿主表的表头单元格；在 WPS macOS 里手工建一张两个行字段的透视表另存，留作 F5 的底本和结构对照 | 1 小时 |
| V-1 | 写夹具生成器，出 8 个文件（F3 的静态区和 `location` 偏移按紧凑布局摆，样式见 §5.2.3）；同一脚本再把 F1、F3、F4 过一遍现状链路（`xlsxToSnapshot` → `snapshotToXlsx`，不改任何代码）另存一份，给 C0 用 | 2 小时 |
| V-2 | 写校验器和它的测试；对夹具、F5 底本跑一遍 | 1.5 小时 |
| V-3 | 三端开验（§3.5 的矩阵） | worker 1.5-2 小时；主人 30-45 分钟 |
| V-4 | 结论回填 `docs/pivot-v-validation.md` | 1 小时 |

分工：V-0 到 V-2 是纯脚本工作，worker 独立完成。V-3 里 WPS macOS 和 LibreOffice（只看「不崩、转换后部件还在」）由 worker 做，能用 `open -a wpsoffice` 打开并截图，或试 `orca computer` 做界面自动化，做不通就转目验；Excel Mac、Excel Windows、WPS Windows 由主人做。V-4 先写 worker 侧结论和「待目验」的空格，目验结果回来后由协调者或下一个 worker 补齐。

### 3.5 测试与验收门禁

开验矩阵（每格填：通过 / 不通过 / 待目验）。C0 是现状的基线，worker 在 WPS macOS 上做，其余两端可选。

| 检查 | 看什么 | 用哪些夹具 |
|---|---|---|
| C0 | 现状另存的文件在三端打开：不弹「修复」，透视表完好。F4 的那份顺带看多缓存缺陷有没有现形 | F1、F3、F4 经现状链路另存的产物 |
| C1 | 打开不弹「修复」「发现问题」，不卡死 | 全部（手写夹具） |
| C2 | 被识别为透视表：字段窗格或「分析」选项卡出现 | 全部 |
| C3 | 哨兵版打开后哨兵消失（自动刷新生效） | F1s、F2s、F3s、F5 |
| C4 | 手动刷新可用：改两个源数据格子，刷新后值跟着变 | F1、F3、F5 |
| C5 | 能拖字段：把一个字段从行拖到列或筛选，布局变化，再刷新正常 | F1、F3 |
| C6 | 另存为新文件不报错；另存文件回传，worker 解包，和最小集逐元素对照，重点看布局属性和内层标签的缩进怎么存 | F3 |
| C7 | 紧凑布局和 Excel 新建的一样：行字段并成一列，内层标签缩进；外层字段的小计落在哪一行；表头三格（值标题、列标签、行标签）的文案 | F3、F5 |
| C8 | 页字段占了两行，结果区没有被压住 | F2 |
| C9 | 两张透视表都正常（各端）；再用 SheetPi 未编辑另存 F4 后重开，确认多缓存缺陷是否复现 | F4 |
| C10 | 值字段的标题各端显示成什么（`Sum of 销售额` 还是「求和项:销售额」），切换聚合后标题会不会自动变 | F3 |

**门禁 G-V**（进 B-b 的条件）：

- 必须满足：Excel 至少一个平台上 C1、C2、C4、C5 全过。不满足说明最小集蓝图有问题，B-b 暂停，回协调者。
- 必须有结论：WPS 的 C3（自动刷新 / 不自动但可手动 / 手动也失败）。结论只影响文案和静态值双写的精度，不影响是否开工。
- C0 是给现状留的基线。它不通过，说明今天的「未编辑保真」在那一端本来就有问题，要单独排查和上报，不混进 A 的验收。
- 进 PB-3 之前必须有结论：C7。紧凑布局是 B-b 的默认布局，PB-3 的静态样式照 C7 的观察来写；结论没回来之前先按 Excel 的默认样式做。
- 目验没回来之前，B-b 只允许启动 PB-0、PB-1（纯函数，不接进产品链路）。

### 3.6 风险与回退

| 风险 | 信号 | 应对 |
|---|---|---|
| 现状另存的文件被拒收 | C0 不通过 | 线上已有的问题，和三阶段谁先谁后无关：单独排查，单独修，先于 A 合入，结果回传协调者 |
| WPS 不自动刷新 | C3 哨兵还在，C4 通过 | 可接受。A / B 的文案写「WPS 中请手动刷新一次」；B 的静态值双写必须算准 |
| WPS 打不开或弹修复 | C1 不通过 | B-b 暂停。备选是补写 `pivotCacheRecords`（B-b 追加 1-2 天级），回协调者决策 |
| Excel 弹修复 | C1 不通过 | 先用校验器查接线，再对照 excelize 输出找差异；1 小时内定位不到就停下问 |
| 紧凑布局的属性不被认可，或者显示成了别的布局 | C7 不通过 | 对照 Excel 样本逐属性比对根上的 `indent` / `outline` / `outlineData`，以及行字段上有没有多写属性；1 小时内定位不到就停下问 |
| Excel 目验迟迟不回来 | 「待目验」超过一轮 | 不阻塞 V 结束和 A 开工；只阻塞 B-b 的 PB-2 以后的包 |
| 下载的第三方文件 | — | POI 样本、excelize 克隆放独立空目录，脚本放在别处；读它们的 Python 用 `-I` 跑 |

V 没有可回退的产品改动：全部是新增脚本、新增模块和文档。

---

## 4. 阶段 A：保真（1-2 天级）

### 4.1 目标与边界

目标：含透视表的文件在 SheetPi 里改过之后，保存、另存、导出、大文件模式保存都不再丢透视表；在 Excel / WPS 里打开能刷新、能改字段。

不做的事（写进 `docs/pivot-preserve.md` 的「已知限制」）：

- 不在应用内刷新透视结果。源数据改了，应用里看到的还是旧的静态值，要到 Excel / WPS 里刷新（应用内刷新是 B-b 的事）。
- 不解析缓存数据，不重算透视。
- 不跟踪插入 / 删除行列对结果区位置的平移。在结果区上方插行后，Excel 刷新时透视表会回到原来的坐标。
- 透视图、切片器、日程表不承诺保真。它们的接线不在现有回注范围内，编辑保存后的去向没有核验过。A 只做检测和明示（§4.2.5）。
- 不处理外部数据源和数据模型的透视（没有 `worksheetSource`，无法校验，保持原样回注、不补 `refreshOnLoad`）。

### 4.2 方案

#### 4.2.1 决策改造（App.tsx）

| 保存场景 | 文件里的透视部件 | `refreshOnLoad` | 文档状态 |
|---|---|---|---|
| 未编辑 | 透视部件与原文件逐字节相同（现状不变） | 不动，保留用户原设置 | `dirty = false` |
| 编辑过（手动保存或自动保存） | 回注 + 打补丁 | 强制 `"1"` | 保存成功后，用「打了补丁的部件」替换内存里的 `pivotRaw` |
| 有透视要被剔除，手动保存 | 先弹确认，确认后剔除 | — | 剔除后更新 `pivotCount` / `pivotSheets` / `pivotRaw` |
| 有透视要被剔除，自动保存 | 这一轮跳过写盘（沿用现状的 silent 分支） | — | 仍然 dirty，等手动保存时弹确认 |
| 整包自检不过 | 输出里剔除全部透视部件 | — | 报错提示，文档状态清零 |

要点：

- 保留与否不再看 `doc.dirty`。`preservePivot = !!doc.pivotRaw && pivotCountOf(doc) > 0`。
- 「会不会有透视被剔除」必须在组保存快照之前算出来，所以决策逻辑下沉成纯函数（`src/pivot/preserve.ts`），`App.tsx` 只做分发。这样 Node 测试能覆盖决策，e2e 只需覆盖接线。
- 「编辑过」那一行让状态变成粘性的：自动保存把文件写成带 `refreshOnLoad` 的版本之后，内存里的 `pivotRaw` 也是打过补丁的，之后的未编辑保存不会把它冲回不带补丁的版本。
- 确认框只在真有剔除时出现。正常保存不再弹框，改为一条提示「已保存，透视表已保留，Excel / WPS 打开时自动刷新」。`confirmPivotLoss`（`src/App.tsx:1708-1713`）保留函数名和签名，改文案并加「被剔除清单」；`test-confirm-undo.ts:81` 的两处调用形状不变就不用改，变了同提交改。
- 自动保存定时器去掉 `!pcount`（:2168）。含透视的文件从此和别的文件一样自动保存。
- `persistSession`（:1894-1903）和最近打开（:1997-1999）不动。
- **`<pivotTableParts>` 保持现状的写法。** 回注时除了写 sheet rels，还在 worksheet XML 末尾追加这个元素（`src/convert.ts:490-496`）。它是合规的（§1 第 10 行），抽公共模块时原样带过去；被剔除的透视表要把对应的 `pivotTablePart` 条目拿掉。

#### 4.2.2 refreshOnLoad 补丁

在 `reattachPivotParts` 写入部件之前，对每个 `xl/pivotCache/pivotCacheDefinition*.xml` 的根元素做字符串补丁：有 `refreshOnLoad` 就改值，没有就在起始标签里追加。只动根标签，不重新序列化整个部件，其它内容逐字节保留。没有 `worksheetSource` 的缓存（外部数据源）不打。

#### 4.2.3 防御分支：跟随优先，剔除兜底

导入时多解析一点元数据，存进 `PivotRaw`（`extractPivotParts`，`src/convert.ts:397-436`）：

- `cacheRels`：workbook rels 里全部 `pivotCacheDefinition` 关系（现状只取第一个）。
- `sheetIds`：导入时的「表名 → 表 id」。
- 每个缓存的 `source`（`sheet`、`ref`、字段名序列，取自 `worksheetSource` 和 `cacheField name`）。
- 每个透视表的 `name`、`cacheId`、`location`、宿主表名。

保存时按下面的顺序算「保真计划」（纯函数 `planPivotPreservation(snapshot, raw, { edited })`）：

1. **宿主表。** 按 id 找当前表名。找到了就接到这张表上（改名自动跟随）；找不到 id 就按原名找；都没有则剔除这个透视表。
2. **源表。** 同样先按 id、再按原名。找到后校验指纹：`ref` 首行各列的值要等于字段名序列。
3. **指纹不符或源表不在了。** 在全簿扫描「一行里连续 n 个单元格等于字段名序列」的位置。唯一命中就把 `sheet` 和 `ref` 的起点改写到那里；命中 0 个或多个，剔除。
4. **引用完整性。** 透视表的 `cacheId` 必须能在 `<pivotCaches>` 里找到，否则剔除。
5. **级联清理。** 被剔除的透视表要连带删掉它在 sheet rels 里的条目、`<pivotTableParts>` 里对应的条目和 Override。一个缓存不再被任何透视表引用时，连缓存、records、它的 rels 和 workbook 里的 `<pivotCache>` 条目一起删。
6. **多缓存。** `workbookPivotCaches` 里每个 `<pivotCache>` 的 rId 逐个重映射，不再只换第一个。
7. **打补丁。** `edited` 为真时，对保留下来的缓存执行 §4.2.2。

解析用正则做属性和单元素提取（和 `convert.ts` 现有做法一致，也不引入 XML 解析依赖），所以这些模块在 Node 测试里能直接跑。

#### 4.2.4 大文件模式接线

| 文件 | 改动 |
|---|---|
| `src-tauri/src/sparse.rs` | `sparse_open`（:469）多返回一个 `pivots`：只数 zip 里 `xl/pivotTables/*.xml` 的条目，不读内容。`save_patched`（:829-917）的复制循环里，遇到 `xl/pivotCache/pivotCacheDefinition*.xml` 且本次有编辑时，读出来打 `refreshOnLoad="1"` 再写回；其它条目照旧流式复制。加两个 cargo 单测：带属性和不带属性两种输入，断言输出；再断言无透视文件的输出和改动前逐字节相同 |
| `src/native.ts` | `SparseOpen` 类型加 `pivots` |
| `src/App.tsx` | `openSparseFile`（:1547-1573）把 `pivots` 写进快照的 `__pivots`，走现有的提示条 |

不改 `src/dataStore.worker.ts`。

#### 4.2.5 透视图、切片器、日程表的检测与明示

导入时按路径前缀数一遍：`xl/slicers/`、`xl/slicerCaches/`、`xl/timelines/`，以及带 `pivotSource` 的图表部件。命中就在提示条里加一句「这个文件含透视图 / 切片器 / 日程表，保存改动后透视表会保留，但这些附件不保证保留」。只检测，不修复。

#### 4.2.6 保存末尾的整包自检

`reattachPivotParts` 回注完、生成 zip 之前，调用 V 写的 `checkPivotPackage`。有任何一条不过，就从输出里剔除全部透视部件和接线，再生成；同时通过一个模块级的「本次保存报告」把结果交给 `App.tsx` 显示报错提示。原则：宁可降级成静态值，也不产出会让 Excel 弹「修复」的文件。

### 4.3 改动文件清单

| 文件 | 包 | 改动 |
|---|---|---|
| `src/convert.ts` | PA-1、PA-2 | `PivotRaw` 扩展（:388-394）；`extractPivotParts` 多解析元数据、取全部缓存关系（:397-436）；`reattachPivotParts` 改为消费保真计划、全量 rId 重映射、自检回退（:438-499） |
| `src/pivot/parse.ts` | PA-1、PB-2 | 新增。缓存定义和透视表定义的轻量解析 |
| `src/pivot/preserve.ts` | PA-1 | 新增。`planPivotPreservation`、保存决策纯函数、常量开关 `PIVOT_PRESERVE_ON_EDIT` |
| `src/pivot/wiring.ts` | PA-2 | 新增。六处接线（第二轮 §2.1 的五处，加上 worksheet 里的 `<pivotTableParts>`），从 `reattachPivotParts` 里抽出来，A 的回注和 B-b 的写出共用 |
| `src/App.tsx` | PA-2、PA-3 | `doSave`（:1760-1869）、`onSaveAs`（:2783-2831）、自动保存定时器（:2159-2178）、`confirmPivotLoss`（:1708-1713）、打开时的提示（:1356-1361）、`openSparseFile`（:1547-1573） |
| `src/i18n/zh-CN.ts`、`en-US.ts` | PA-2 | 只改写既有的 6 条透视文案（zh :241 / :393 / :501 / :508 / :1182 / :1393，en :246 / :398 / :506 / :513 / :1187 / :1398），不新增键 |
| `audit-tools/.work/i18n/baseline_help_index.txt` | PA-2 | 守卫基线刷新，独立提交 |
| `src-tauri/src/sparse.rs`、`src/native.ts` | PA-3 | 见 §4.2.4 |
| `scripts/test-pivot.ts` | PA-1、PA-2、PA-3 | 新增。§4.5 的场景矩阵 |
| `scripts/test-pivot-package.ts` | PA-2 | 补自检回退的用例 |
| `scripts/test-confirm-undo.ts` | PA-2 | :81 的调用形状断言（只在形状变了时改） |
| `scripts/e2e.py` | PA-2 | 15.7c 的 :690 断言跟着文案改；新增一段「带 `__pivotRaw` 的快照 → 改一格 → 另存 → 抓下载 → 回读部件」 |
| `scripts/test-regressions.ts` | — | 不改，:381-403 的透传用例保持绿 |
| `docs/pivot-preserve.md` | PA-4 | 新增。行为说明、已知限制、目验记录 |

### 4.4 实施顺序

PA-1 → PA-2 → PA-4；PA-3 在 PV-1 交付夹具后可以和 PA-2 并行（PA-3 不碰 `App.tsx` 的保存段，只在 `openSparseFile` 加一行；如果两个 worker 同时改 `App.tsx` 不放心，这一行由 PA-2 代改）。

| 步 | 内容 | 估算 |
|---|---|---|
| A-0 | `scripts/test-pivot.ts` 骨架；先把「双缓存未编辑保存」用例写成红的 | 1-2 小时 |
| A-1 | 元数据解析、保真计划、多缓存修复，纯函数部分全部可测 | 5-7 小时 |
| A-2 | `reattachPivotParts` 重写、接线抽公共模块、自检回退 | 3-4 小时 |
| A-3 | `App.tsx` 决策接线、文案、两处断言、守卫基线、e2e 新段 | 4-6 小时 |
| A-4 | 大文件模式接线 + cargo 单测 | 3-5 小时 |
| A-5 | 全量回归、WPS macOS 实测、Excel 目验清单、文档 | 4-6 小时 |

合计 20-30 小时。PA-3 和 PA-2 并行时，关键路径（A-0、A-1 → A-2、A-3 → A-5）是 17-25 小时。

### 4.5 测试与验收门禁

场景矩阵（`scripts/test-pivot.ts`，除注明外都是 Node 层，输入是 V 的夹具在运行时现生成到临时目录）：

| # | 场景 | 期望 |
|---|---|---|
| T1 | 未编辑保存，单缓存 | 透视部件与原文件逐字节相同，`refreshOnLoad` 不动；sheet rels 与 `<pivotTableParts>` 一致 |
| T2 | 未编辑保存，双缓存（F4） | 两个缓存都接回，rId 全部重映射。修复前这条是红的 |
| T3 | 改源数据后保存 | 部件保留；缓存定义带 `refreshOnLoad="1"`；不弹确认 |
| T4 | 编辑保存后再保存（没有新编辑） | 第二次写出的透视部件与第一次相同（粘性） |
| T5 | 源表改名 | 缓存定义的 `sheet` 跟着改 |
| T6 | 宿主表改名 | sheet rels 指向新表名，透视仍然接通 |
| T7 | 删除源表，手动保存 | 决策函数返回「需确认」并列出原因；确认后文件里没有悬空引用，自检通过 |
| T8 | 删除宿主表 | 透视及其接线一并清除；缓存无人引用时一并清除 |
| T9 | 改了源表表头，全簿没有其它匹配 | 同 T7 |
| T10 | 删除源表，但簿内另有一张同结构表 | `sheet`、`ref` 改写到那张表 |
| T11 | 人为塞一条坏接线 | 输出不含任何透视部件和悬空 rId，保存报告里写明原因 |
| T12 | 自动保存含透视的文件 | 决策函数：无剔除时放行，有剔除时跳过 |
| T13 | 大文件模式保存（cargo 单测 + Node） | 输出含透视部件、缓存定义带 `refreshOnLoad="1"`、`sparse_open` 返回透视数 |
| T14 | 全量回归 | §8.4 的门禁全绿 |

UI 接线由 e2e 的新段覆盖（T3 的另存流程和提示条文案）。

**门禁 G-A**：

- T1-T13 全绿，§8.4 全量门禁不退步。
- Excel 至少一个平台 + WPS 打开 T3、T5、T6、T8、T10 的产物：不弹修复，能刷新，能拖字段。
- `scripts/test-regressions.ts:381-403` 原有用例保持绿（未编辑保真没有回归）。

### 4.6 风险与回退

| 风险 | 应对 | 回退 |
|---|---|---|
| 现状的「未编辑保真」本身在某一端有问题 | V 的 C0 留基线；有问题单独修，不算 A 的回归 | 单独提交，可单独回退 |
| 悬空引用让 Excel 弹「修复」 | 保真计划的四道防线（按 id、按名、指纹定位、剔除）+ 整包自检兜底 + 五类产物目验 | 把 `src/pivot/preserve.ts` 的 `PIVOT_PRESERVE_ON_EDIT` 改成 `false`，恢复今天的「确认后剥离」；旧的确认分支保留在代码里 |
| 用户原来的透视没有开「打开时刷新」，被我们打开 | 只在编辑过之后才打补丁；未编辑保存逐字节不变 | 同上 |
| 大文件模式的 Rust 改动带出回归 | 无透视文件逐字节比对；`cargo test` 全量 | 回退 PA-3 的提交（只涉及 `sparse.rs`、`native.ts` 和 `App.tsx` 一行） |
| 文案改动让提示词守卫变红 | 这是预期的（§1 第 6 条）。独立提交基线刷新，核对 diff 只有那两条 | 回退该提交 |
| 行列插入后透视回到原坐标 | 写进已知限制 | — |
| 透视图 / 切片器降级 | 检测 + 明示，不修复 | — |

---

## 5. 阶段 B-b：创建（主体 4-7 天级 + 副产品约 1 天级）

### 5.1 目标与范围

目标：选中一块带表头的数据，配置「筛选 / 列 / 行 / 值」四个区，点确定，在新工作表得到一张透视表。SheetPi 里看到的是静态结果；同一个文件用 Excel / WPS 打开，它是真透视表：可刷新、可拖字段、页字段生效。AI 可以一句话完成同样的操作。

v1 支持：

- 源：工作表内的单个连续区域，首行是表头。
- 字段类型：文本、数值、空白。日期列按显示文本当标签处理。
- 聚合：求和、计数、平均值、最大、最小（与 `src/summary.ts` 的 `Agg` 对齐）。
- 布局：紧凑布局，Excel 新版新建透视表的默认样式（2026-12-15 主人拍板）。行字段并成一列「行标签」，内层标签缩进；外层字段带小计，带行总计和列总计。
- 值字段 1-3 个，可以同时有列字段。
- 位置：固定放新工作表（「数据透视表」「数据透视表_N」）。

v1 不做（逐条写进文档的「已知限制」）：

- 大纲布局和表格布局（模型里留 `layout` 字段，需要时再加）。
- 数值分组、日期分组、百分比 / 差异等「值显示方式」、计算字段、计算项、标签筛选和值筛选、自定义排序。
- 外部数据源、数据模型、以「表格」对象为源。
- 放到现有工作表的指定位置。
- 在大文件模式（sparse）下创建（提示改用「汇总表」）。
- 透视图、切片器、日程表的创建。
- 不改既有的实验性 `PIVOT` 公式（`src/customFormulas.ts`）。三者的分工写进任务目录：`summary` 出静态汇总表，`PIVOT` 公式随数据实时重算，`pivot-create` 出 Excel 可刷新的真透视表。

### 5.2 方案

#### 5.2.1 模型（`src/pivot/model.ts`）

```ts
type PivotAgg = Agg;                       // 复用 src/summary.ts 导出的类型，不改 summary.ts
interface PivotSpec {
  name: string;                            // 工作簿内唯一，写进 XML 的 name
  source: { sheet: string; ref: string };  // 源区域
  host: { sheet: string; cell: string };   // 宿主表和左上角
  filters: string[]; rows: string[]; cols: string[];
  values: { field: string; agg: PivotAgg; caption: string }[];
  layout: "compact";                      // 2026-12-15 定：v1 只写紧凑布局，表格 / 大纲留作后续选项
  rowSubtotals: boolean; rowGrandTotals: boolean; colGrandTotals: boolean;
}
```

#### 5.2.2 XML 写出器（`src/pivot/xml.ts`，excelize 逻辑的 TS 移植）

逐函数对照（第二轮 §3.2 的移植清单）：

| excelize | TS | 要点 |
|---|---|---|
| `addPivotCache`（`pivotTable.go:668-721`） | `buildCacheDefinition(spec, grid)` | `saveData="0"`、`refreshOnLoad="1"`、版本号 3 / 8 / 3（`templates.go:202-203`）；`sharedItems` 按列扫描，五类分支照抄 `addStringItem` / `addNumberItem` / `addBooleanItem` / `addErrorItem` / `addMissingItem`，类型标志填错会触发 Excel 修复 |
| `addPivotTable`（:725-813） | `buildPivotTableDefinition(spec, sharedItems)` | `location`、`pivotFields`（axis、dataField、items）、`rowFields` / `rowItems` / `colFields` / `colItems`（最小占位）、`pageFields`、`dataFields`、`pivotTableStyleInfo`；布局属性照 Excel 样本写（见 §3.2 的说明）：根 `indent="0" outline="1" outlineData="1"`（excelize 写的 `compactData="1"` 留着不冲突）；行字段上去掉 excelize 默认加的 `compact="0" outline="0"`，其余照旧；`location` 的三个偏移按表头行数算，样本是 `firstHeaderRow="1" firstDataRow="2" firstDataCol="1"` |
| 接线（:294-317） | `src/pivot/wiring.ts` | A-2 抽出来的六处接线（第二轮 §2.1 的五处，加上 worksheet 里的 `<pivotTableParts>`），编号取「现有最大编号 + 1」。`<pivotCaches>` 要排在 `calcPr` 之后、`extLst` 之前：exceljs 的输出末尾没有 `extLst`，现状直接追加在 `</workbook>` 之前是对的，抽公共模块时写成按元素定位，不依赖这个巧合 |

属性全集和默认值对照 openpyxl 的 `pivot/table.py`、`cache.py`。本机没有 Go 工具链，做不了「和 excelize 的输出逐字节对比」，改为对照源码列元素清单，再靠 V 的三端开验兜底。

值字段标题按界面语言选：zh-CN 写「求和项:销售额」「计数项:销售额」「平均值项:销售额」「最大值项:销售额」「最小值项:销售额」，en-US 写 `Sum of ` 等。最终以 V 的 C10 观察为准（Excel 对「等于本地化默认名」的标题会在切换聚合时自动改名，其它名字当自定义名保留）。

每次创建各用一个新缓存。两张透视表共用源区域时是否合并缓存，v1 不做（Excel 里只是多一份缓存，不影响使用）。

#### 5.2.3 聚合引擎与静态渲染（`src/pivot/compute.ts`、`render.ts`、`pivotStore.ts`）

- `compute(spec, rawGrid)`：按行字段组合、列字段组合分组聚合，输出标签矩阵和数值矩阵。规则：计数数的是非空单元格；求和、平均、最大、最小只看数值单元格；值字段不是数值列时只允许计数（UI 和 AI 两侧都拦）。标签升序排列。外层行字段每组带小计，末尾一行「总计」；小计落在哪一行见下面的静态渲染。
- 静态渲染的样式（紧凑布局；两个行字段、一个列字段、一个值字段）。照 Excel 新建透视表的默认样子画；外层字段的小计在上方、落在分组标签那一行（◐ 规范原文，经检索工具转述），以 V 的 C7 观察为准：

  ```
  求和项:销售额 列标签
  行标签          Q1       Q2       Q3       Q4       总计
  华东            1,200    1,100    …        …        …        ← 外层标签，小计值落在这一行
     产品 A       600      500      …        …        …        ← 内层标签缩进一级
     产品 B       600      600      …        …        …
  华北            …        …        …        …        …
     产品 A       …        …        …        …        …
  总计            …        …        …        …        …
  ```

  - 表头。有列字段时是两行：第一行左格是值标题，右格是「列标签」；第二行左格是「行标签」，右边是列项和「总计」。没有列字段时只有一行：左格「行标签」，右边是值标题（✔ Excel 样本的两张透视表各是一种）。
  - 外层标签只在该组的第一行写一次，下面的行留空；内层标签每级缩进一次。
  - 缩进用单元格样式的左内边距（Univer 的 `pd.l`）表达，每级一档，不要用前导空格。装机的 Univer 渲染时认的就是它（✔ engine-render `lib/index.js:7667`），GETPIVOTDATA 判断紧凑布局的层级也只看它（✔ `plugin-BO47k05w.js:32093-32122`）。第一列的列宽要按缩进之后最长的标签留够，否则内层标签会被右边的数值格截断。

  写入走 Univer 的值写入接口，进同一个撤销批次，表头加粗加底色，外层标签行和总计行加粗。数值格式 v1 不继承源列格式。
- **缩进要补导出和导入。** `src/convert.ts` 的对齐映射现在只走水平、垂直、换行三项（✔ `:1157`、`:1595-1601`，全文没有 `indent`），缩进两个方向都会丢。不补的话，WPS 若不自动刷新，看到的静态区就是一列顶格的标签，层级看不出来。PB-3 给 `pd.l` 和 exceljs 的 `alignment.indent` 加一对映射；导入那一半会改变所有带缩进的 Excel 单元格在 SheetPi 里的显示，要跑 `test-convert` 和 `test-regressions` 确认没有回归。V 的 C3 若显示 WPS 会自动刷新，导出这一半可以降级成不做。
- `pivotStore`：按工作簿的 unit id 记住「本次会话创建的透视表」。`getSnapshot` 把它注入 `__pivotDefs`；`snapshotToXlsx` 在回注原文件部件之后调用 `attachCreatedPivots`，逐个写出并接线。按 unit id 记录的好处是不用给 `AgentToolCtx` 加字段（那个类型正在被在途分支修改，见 §8.2）。
- 保存成功后，以从输出文件里重新提取的 `__pivotRaw` 为准，清掉该文档的会话记录。之后再打开，它就是一张普通的「导入的透视表」，走 A 的规则。
- **撤销联动。** 静态值可以撤销，透视定义不进撤销栈（和图表一样的口径）。为了不写出「静态值已被撤销、Excel 一刷新又长出来」的透视，`attachCreatedPivots` 先检查宿主表还在、左上角到表头那一行还和渲染结果一致，不一致就静默丢弃这条定义。
- 应用内刷新：`pivot-refresh` 按当前源数据重算并重写静态区。v1 不自动重算，源数据改了以后点刷新，或者交给 Excel / WPS 打开时自动刷新。

PB-3 开工先做 1 小时探针：在开发页里按上面的样式摆一张两个行字段的表，跑三条 `=GETPIVOTDATA(...)`——只给内层项、外层加内层、只给外层项——确认 Univer 的扫描逻辑都认得。上游对紧凑布局有现成的祖先推断：先按缩进，缩进之前先遇到空标签就退到按出现顺序（✔ `plugin-BO47k05w.js:32093-32143`；「三条都过」是读代码的推断，没有实跑）。探针不过就调静态样式，不去改上游的匹配逻辑。

#### 5.2.4 四区 UI（`src/modals/PivotModal.tsx`、`src/features/pivotWizard.ts`）

照 `SummaryModal` 的模式：字段云加 FieldMenu，四个投放区（筛选、列、行、值），值字段的芯片带聚合下拉，确认前给一个前 8 行 × 6 列的实时预览（引擎是纯函数，算起来很便宜），预览按紧凑布局画，表头、缩进、留空都和写进工作表的一致。接线照 `chartWizard.ts:909` 的 `onOpenSummaryWith`：选区没有表头时沿用它的表头识别；大文件模式下转「汇总表」。工具栏按钮放在「Σ 汇总」旁边，同样受 `has("summary")` 控制。Esc 关闭。

不新增功能开关：「54 个开关」写进了 README、文档、官网和探针，加一个要同步四处。

#### 5.2.5 AI 任务（PB-5）

| 任务 | 风险 | 参数 | 说明 |
|---|---|---|---|
| `pivot-create` | write | `range? sheet? rows[] cols[] filters? values[{field, agg}] name?` | 字段用列名；总是在新工作表创建；布局固定紧凑，不提供参数 |
| `pivot-list` | read | 无 | 列出当前工作簿的透视表：名称、宿主表、源区域、四个区的字段 |
| `pivot-refresh` | write | `name?` | 重算静态区；不支持应用内重算的透视表在返回里说明原因 |

三个任务共用一个工具 `pivot_op`，执行器放在 `summary_op` 之后（`src/agent/toolRunner.ts:828` 之后）。字段解析照 `summary_op` 的做法（`getMeta()` 的列信息），把需要的几行抄过来，不重构 `summary_op`。风险分级与 `summary` 相同（`risk: "write"`，不进 `AGENT_DESTRUCTIVE`，`src/agent.ts:19`）。

#### 5.2.6 L1 只读视图（PB-2，副产品）

解析器 `src/pivot/parse.ts` 在 A-1 的轻量解析上补齐：行 / 列 / 页 / 值字段及顺序、聚合方式、布局标志、总计开关。带分组字段（日期分组、数值分组）、「值显示方式」、计算字段的透视表标记为「不支持应用内重算」，只显示静态值。用途有三个：提示条上的「查看」打开 `PivotInfoModal`，逐张列出结构；`pivot-list` 的数据来源；`pivot-refresh` 的依据。

#### 5.2.7 GETPIVOTDATA 中文标签层（PB-6，副产品）

现状：函数已注册，但只认英文标签（`"Grand Total"`、`" TOTAL"`、`"sum of "` 等十种前缀）。做法：从 `@univerjs/preset-sheets-core` 引入 `Getpivotdata`，写一个子类，把扫描和匹配部分换成 SheetPi 自己的实现：匹配路径照抄上游的三条（表格列、缩进祖先、顺序兜底），标签表同时认中文和英文：

| 位置 | 中文 | 英文 |
|---|---|---|
| 值字段标题 | 求和项: / 计数项: / 平均值项: / 最大值项: / 最小值项: | Sum of / Count of / Average of / Max of / Min of |
| 小计行 | `<标签> 汇总` | `<label> Total` |
| 总计 | 总计 | Grand Total |
| 日期分组字段 | 年 | YEAR |

通过依赖注入拿 `IFunctionService` 重新注册，时机在 `registerSheetPiFormulas`（`src/customFormulas.ts:236-241`）之后。「能否覆盖已注册的同名执行器」是这个包的第一个探针，1 小时内验证。扫描上限 200 行 × 50 列是上游写死的，v1 接受，写进文档。

### 5.3 改动文件清单

| 文件 | 包 | 改动 |
|---|---|---|
| `src/pivot/model.ts` | PB-0 | 新增。类型 |
| `src/pivot/xml.ts` | PB-1 | 新增。写出器，预计 600-900 行 |
| `src/pivot/parse.ts` | PB-2 | 扩展 |
| `src/modals/PivotInfoModal.tsx` | PB-2 | 新增。只读视图 |
| `src/pivot/compute.ts`、`render.ts`、`pivotStore.ts` | PB-3 | 新增 |
| `src/convert.ts` | PB-3 | `snapshotToXlsx` 末尾（:1376 之后）加 `attachCreatedPivots`；对齐映射里加 `pd.l` 和 `alignment.indent` 的导入、导出 |
| `src/modals/PivotModal.tsx`、`src/features/pivotWizard.ts` | PB-4 | 新增 |
| `src/App.tsx` | PB-2、PB-4 | 状态与上下文（:3581、:3863-3896 一带）、工具栏按钮（:4053-4057）、弹窗渲染（:4453 一带）、提示条的「查看」（:3998-4001） |
| `src/App.css` | PB-4 | 筛选区等少量样式，只追加 |
| `src/tasks.ts` | PB-5 | `TASKS` 在 :33 之后、`TASKS_EN` 在 :151 之后各插入三条；不改既有行 |
| `src/features/taskRunner.ts` | PB-5 | :73 之后插入三个 case |
| `src/agent/toolRunner.ts` | PB-5 | :18 附近加一行 import；:828 之后加 `pivot_op` 块；不改 `AgentToolCtx` |
| `src/pivot/getpivotdata.ts` | PB-6 | 新增 |
| `src/i18n/zh-CN.ts`、`en-US.ts` | PB-2、PB-3、PB-4、PB-5、PB-8 | 新键全部放新块 `pivot: {}`（插在 `summary` 块之后、`tr` 之前，zh :2240 之前，en :2245 之前）；zh / en 同时加。PB-3 用到的是表头文案「行标签」「列标签」（en：`Row Labels` / `Column Labels`） |
| `src/help.ts` | PB-8 | 新增「数据透视表」条目；守卫基线刷新，独立提交 |
| `scripts/test-pivot-create.ts`、`scripts/test-pivot-getpivotdata.ts` | PB-1、PB-3、PB-6 | 新增 |
| `scripts/e2e.py` | PB-7 | 新增一段 |
| `README.md`、`README.en.md`、`docs/DEVELOPMENT.md` | PB-8 | 功能说明与测试清单 |

不新增依赖（`Getpivotdata` 经 `@univerjs/preset-sheets-core` 的 `export *` 已经可用）。

### 5.4 实施顺序

PB-0 → PB-1 → PB-3 是主线；PB-2 → PB-4 是第二条线，只依赖 PB-0 的类型，可以并行；PB-5 排在批量操作 API 落地之后；PB-6 在 PB-3 的静态样式定下来之后；PB-7 最后，由没有写过这些代码的 worker 独立验收；PB-8 收尾。

| 包 | 内容 | 估算 |
|---|---|---|
| PB-0 | 模型与测试骨架 | 2 小时 |
| PB-1 | XML 写出器 + 单测 | 10-16 小时（1-2 天级） |
| PB-2 | 解析器扩展 + 只读视图 + `pivot-list` 的数据来源 | 6-9 小时 |
| PB-3 | 聚合引擎、紧凑布局的静态渲染、缩进的导入导出、会话记录、撤销联动、应用内刷新 | 10-15 小时（1-1.5 天级）；布局定为紧凑后多 2-3 小时 |
| PB-4 | 四区 UI 与 App 接线，预览按紧凑布局画 | 8-12 小时；布局定为紧凑后多 2-3 小时 |
| PB-5 | AI 任务三处接线与目录文案 | 4-6 小时 |
| PB-6 | GETPIVOTDATA 中文标签层 | 3-5 小时 |
| PB-7 | 端到端实测与问题回流 | 8-12 小时（1 天级） |
| PB-8 | 文档、帮助条目、官网素材 | 2-3 小时 |

主体（PB-0、1、3、4、5、7、8）44-66 小时，落在批准的 4-7 天级包络里；副产品（PB-2、PB-6）9-14 小时。紧凑布局的代价（PB-3、PB-4 各多 2-3 小时）已经算在里面。

### 5.5 测试与验收门禁

PB-1 单测（纯 Node，对生成的 zip 跑 V 的 `checkPivotPackage`）：

- 字段类型矩阵：纯文本、纯数值、整数和小数、带空白、文本和数值混在一列、布尔、错误值，每种都要 `checkPivotPackage` 通过，并逐属性对照 excelize 的五类分支。
- 布局组合：只有行 / 行 + 列 / 行 + 页 / 行 + 列 + 页 / 一个值 / 三个值 / 多个行字段，共 7 组。
- 布局属性：根上是 `indent="0" outline="1" outlineData="1"`，行字段上没有 `compact` / `outline`；`location` 的三个偏移和表头行数对得上（有列字段、没有列字段各一例）。
- 编号：文件里已有两个缓存、三张透视表时，新写的编号不冲突，`cacheId` 唯一。
- 与 A 共存：在一张带导入透视表的文件上再创建一张，两张都过自检。

PB-3 单测：聚合结果与 `src/summary.ts` 的同口径结果对拍（同样的行字段、值字段、求和）；计数和求和对空白与文本的处理；小计与总计；多值加列字段的列展开顺序；紧凑布局的渲染（表头三格、内层标签缩进一级、外层标签只写一次、小计和总计的位置）；`pd.l` 导出成 `alignment.indent` 再导入回来不变。

PB-6 用例：中英文标签各至少 5 条（值标题、小计、总计、显式字段名）。

e2e 新段：加载夹具 → `__SHEETPI__.runTask("pivot-create", …)` → 新表出现静态值 → 另存 → 抓下载 → 回读：透视部件齐全、`refreshOnLoad="1"`、没有 records、自检通过；`pivot-list` 返回新建的透视表。

**门禁 G-B**：

- 上面的单测和 e2e 新段全绿，§8.4 全量门禁不退步。
- 三端（Excel Mac、Excel Windows、WPS）打开 SheetPi 创建的产物：识别为透视表、是紧凑布局（和 Excel 新建的一样）、自动刷新后值与 SheetPi 里看到的一致、能拖字段、页字段生效、另存再开正常。Excel 和 WPS Windows 靠主人目验。
- `=GETPIVOTDATA("求和项:销售额", A1, "区域", "华东")` 和带内层项的 `=GETPIVOTDATA("求和项:销售额", A1, "区域", "华东", "产品", "A")` 在中文界面下返回正确值；英文界面同样。锚点用透视表的左上角：有列字段时它是值标题，没有列字段时同一行右边是值标题，两种上游的扫描都够得着（◐ 读 `plugin-BO47k05w.js:32004-32027` 得出，没有实跑）。

### 5.6 风险与回退

| 风险 | 应对 | 回退 |
|---|---|---|
| Excel 弹「修复」 | 五类分支逐属性对照；`sharedItems` 类型标志单独成表测试；每个夹具三端开验 | PB-1 是纯函数模块，回退它的提交不影响 A |
| WPS 行为和 Excel 不一致 | V 的结论先行；静态值双写保证「打开即可看」 | 同上 |
| 应用内静态区和 Excel 刷新后的排布不一致 | 表头、缩进、小计的位置照 V 的 C7 观察实现，尽量贴近；文案明示「以 Excel 刷新后的排布为准」 | — |
| 布局属性写成了别的布局 | PB-1 照 Excel 样本写，不照 excelize 给行字段加的 `compact="0" outline="0"`；V 的 F3 只验 Excel 样本这一种写法；PB-7 三端开验时看「字段窗格里是不是紧凑布局」 | PB-1 是纯函数，改属性重发，不动别的模块 |
| WPS 不自动刷新时，静态区的层级看不出来 | PB-3 补缩进的导出和导入；WPS 侧的 C3 结论决定导出这一半做不做 | 缩进映射是 `convert.ts` 里的两处小改，可单独回退 |
| 撤销之后透视表被静默丢弃 | 定义丢弃时给一条提示 | — |
| 大数据量卡顿 | v1 限制源区域不超过 20 万格，超出提示改用汇总表 | — |
| AI 把透视表建到不该建的地方 | 固定放新工作表；`pivot-create` 与 `summary` 同级的风险确认 | 摘掉工具栏按钮和任务目录三条即下线，引擎模块留着 |
| GETPIVOTDATA 覆盖不了上游的注册 | 探针先验证；不行就保留英文版，另注册一个只认中文的别名 | PB-6 独立提交，可单独回退 |
| 改动和在途分支撞车 | 见 §8 | — |

---

## 6. worker 任务包总表

每个包可以独立验收。估算含自测，不含主人目验时间。

| 包 | 一句话范围 | 改动面 | done 判据 | 测试门禁 | 估算 | 依赖 |
|---|---|---|---|---|---|---|
| PV-1 | 参照取样、夹具生成器、整包校验器 | 新增 `scripts/make-pivot-fixtures.ts`、`src/pivot/packageCheck.ts`、`scripts/test-pivot-package.ts` | 一条命令出 8 个夹具和 3 个现状链路另存产物；校验器对手写夹具、现状链路另存的 F1 / F3 通过，对 F5 底本和 POI 样本不误报；`xlsxToSnapshot` 识别出每个夹具的透视数；现状链路另存的 F4 预期会报「第二个缓存的 rId 解析不到」（用脚本复现 §1 第 3 条，复现不了也如实记录） | `test-pivot-package.ts`、`tsc` | 4-5 小时 | — |
| PV-2 | 三端开验、结论回填 | 新增 `docs/pivot-v-validation.md` | 矩阵 C0-C10 每格有结论或标「待目验」；WPS 的 C3 有明确结论；§3.6 表里前六行各有判断 | 目验记录完整 | 2-3 小时 | PV-1 |
| PA-1 | 元数据解析与保真计划（纯函数） | `src/convert.ts` 的 `extractPivotParts`；新增 `src/pivot/parse.ts`、`preserve.ts`、`scripts/test-pivot.ts` | T2 由红转绿；T5-T10、T12 在纯函数层全绿；不碰 `App.tsx` | `test-pivot.ts`、`test-regressions.ts` | 6-9 小时 | PV-1 |
| PA-2 | 保存链路接线 | `src/convert.ts` 的 `reattachPivotParts`；新增 `src/pivot/wiring.ts`；`App.tsx`、i18n、两处断言、守卫基线 | T1、T3、T4、T11 全绿（T1 含「sheet rels 与 `<pivotTableParts>` 一致」）；自动保存不再跳过含透视文件；e2e 新段通过；守卫基线 diff 只有预期的两条 | `test-pivot.ts`、`test-confirm-undo.ts`、`test-regressions.ts`、提示词守卫、e2e 失败清单 diff | 7-10 小时 | PA-1 |
| PA-3 | 大文件模式接线 | `src-tauri/src/sparse.rs`、`src/native.ts`、`App.tsx` 一行 | T13 绿；无透视文件输出逐字节不变 | `cargo test`、`test-pivot.ts` | 3-5 小时 | PV-1；可与 PA-2 并行 |
| PA-4 | 回归、实测、文档 | 新增 `docs/pivot-preserve.md` | 全量门禁不退步；WPS macOS 实测记录在案；Excel 目验包和清单交付 | §8.4 全量 | 4-6 小时 | PA-2、PA-3 |
| PB-0 | 模型与测试骨架 | 新增 `src/pivot/model.ts` | 类型定稿，两个并行包都能引用 | `tsc` | 2 小时 | G-V |
| PB-1 | XML 写出器 | 新增 `src/pivot/xml.ts`、`scripts/test-pivot-create.ts` | §5.5 的 PB-1 五组单测全绿 | `test-pivot-create.ts`、`test-pivot-package.ts` | 10-16 小时 | PB-0 |
| PB-2 | 解析器与只读视图（副产品） | `src/pivot/parse.ts`、新增 `src/modals/PivotInfoModal.tsx`、i18n | 对 V 的全部夹具和 F5 底本解析出的结构与实际一致；「查看」能列出每张透视表 | `test-pivot-create.ts` 的解析用例、`tsc` | 6-9 小时 | PB-0、PV-1 |
| PB-3 | 聚合引擎、紧凑布局的静态渲染、缩进的导入导出、应用内刷新 | 新增 `src/pivot/compute.ts`、`render.ts`、`pivotStore.ts`；`src/convert.ts` 的 `attachCreatedPivots` 调用点和缩进映射 | 与 `summary.ts` 同口径对拍一致；紧凑布局渲染用例（表头三格、内层标签缩进、外层标签只写一次）通过；撤销联动用例通过；保存后重新打开仍是一张透视表 | `test-pivot-create.ts` | 10-15 小时（布局定为紧凑后多 2-3 小时） | PB-1、C7 的结论；刷新功能依赖 PB-2 |
| PB-4 | 四区 UI，预览按紧凑布局画 | 新增 `src/modals/PivotModal.tsx`、`src/features/pivotWizard.ts`；`App.tsx`、`App.css`、i18n | 从选区到新工作表的完整流程可走通；预览与最终结果一致（表头、缩进、留空都对得上）；Esc 可关 | e2e 新段、`test-chart-wizards.ts` | 8-12 小时（布局定为紧凑后多 2-3 小时） | PB-0、PB-3 |
| PB-5 | AI 任务接线 | `src/tasks.ts`、`src/features/taskRunner.ts`、`src/agent/toolRunner.ts`、i18n | 三个任务在目录里出现，中英文都有；执行结果与 UI 路径一致 | `test-regress-assistant.ts`、提示词守卫、`test-i18n.ts`、`tsc` | 4-6 小时 | PB-3、PB-4；批量操作 API 落地后 |
| PB-6 | GETPIVOTDATA 中文标签层（副产品） | 新增 `src/pivot/getpivotdata.ts`、`scripts/test-pivot-getpivotdata.ts` | 中英文标签用例全绿；既有英文用例不回归 | `test-pivot-getpivotdata.ts`、e2e | 3-5 小时 | PB-3 |
| PB-7 | 端到端实测 | `scripts/e2e.py` | e2e 新段通过；三端开验矩阵填满；发现的问题回流到对应包并复验 | 全量门禁 | 8-12 小时 | PB-1 ~ PB-6 |
| PB-8 | 文档与帮助 | `src/help.ts`、i18n、README、DEVELOPMENT | 帮助里有「数据透视表」条目；守卫基线 diff 只有预期的一条 | 提示词守卫、`tsc` | 2-3 小时 | PB-7 |

---

## 7. 阶段间依赖与建议实施顺序

```
在途修复（char2text → read-range）──► main
规划分支（本文）──────────────────────► main          只多 3 个文档，随时可合

PV-1 ──► PV-2 ──► G-V
  │        │
  │        └─ 主人目验（Excel ×2、WPS Windows），与 A 并行，只阻塞 B-b 的 PB-2 以后
  │
  ├──► PA-1 ──► PA-2 ──► PA-4 ──► G-A
  └──► PA-3（与 PA-2 并行）──┘

G-V ──► PB-0 ──► PB-1 ──► PB-3 ──► PB-6
            └──► PB-2 ──► PB-4 ──► PB-5（等批量操作 API）──► PB-7 ──► PB-8 ──► G-B
```

| 依赖 | 性质 | 说明 |
|---|---|---|
| PV-1 → A 的全部包 | 硬依赖 | A 的测试都吃 V 的夹具和校验器 |
| PV-1 → PB-0、PB-1 | 硬依赖 | 同上 |
| PV-2 → PA-4、PB-3、PB-7 | 软依赖 | WPS 的结论决定文案；C7 的观察决定 PB-3 静态样式里缩进和小计的位置；Excel 目验不回来时 PB-3 先按 Excel 的默认样式做，PA-4、PB-7 先标「待目验」 |
| G-V → PB-2 以后 | 硬依赖 | 最小集不被认可时，后面的包没有意义 |
| A → B-b | 硬依赖 | B-b 的写出复用 A 抽出来的接线模块和整包自检；A 的保真规则决定「保存后重新打开」的行为 |
| PA-1 → PA-2 | 硬依赖 | 同一组文件的前后两半 |
| 批量操作 API → PB-5 | 排队依赖 | 同一批文件，后做的省事 |
| PB-3 → PB-4 | 硬依赖 | UI 调用引擎 |
| PB-3 → PB-6 | 软依赖 | GETPIVOTDATA 的标签层要对着最终静态样式调 |

日历上的建议：

1. 第 1 个半天：PV-1 → PV-2，交目验包。
2. 同一天起第二个 worker：PA-1 → PA-2（不等目验）。
3. 第 1-2 天：PA-3、PA-4，A 合入 main，G-A。
4. G-V 满足后开 B-b，两个 worker 并行：一个走 PB-0 → PB-1 → PB-3 → PB-6，一个走 PB-2 → PB-4。
5. 批量操作 API 落地后做 PB-5，然后 PB-7（换一个没写过这些代码的 worker）、PB-8。

A 可以不等 Excel 目验先合入 main 吗？建议：合入可以，发版等目验。

---

## 8. 分支与合并策略

### 8.1 分支

| 用途 | 分支 | 切出点 |
|---|---|---|
| 规划 | `hz915/pivot-table-3phase-plan`（本分支） | main `2e0181d` + 两轮调研 + 本文 |
| V | `hz915/pivot-v-validate` | 当时的 main |
| A | `hz915/pivot-a-preserve`（PA-3 若并行，另开 `hz915/pivot-a-sparse`） | 当时的 main，建议在在途修复合入之后 |
| B-b | `hz915/pivot-b-engine`（PB-0、1、3、6）、`hz915/pivot-b-view`（PB-2、4、5） | G-V 之后的 main |

约定：每包 1-2 个提交，提交不跨包；提交标题用「透视 V：…」「透视 A：…」「透视 B：…」加包号；各实施分支都不 bump 版本、不 push（push 由协调者或主人做）；不改「进度记录」，合入后由协调者在 main 上补条目（图表位置修复当时就是这么做的）。

### 8.2 冲突面清单

在途分支（与 main 的分叉点都是 `e289da0`）：`hz915/fix-char2text-partial-cells`（`27dc9cb`）、`hz915/readrange-truncation-numeric-batch`（`5f83193`）、批量操作 API（研究已出，规划在做）。

| 文件 | 在途分支的改动 | 透视的改动 | 重叠 | 处理 |
|---|---|---|---|---|
| `src/numeric.ts` | read-range 改 :3-40；char2text 在 :45 之后追加 | **不碰** | 无 | 透视的类型判定直接看单元格原始类型，不走文本数字规范化 |
| `src/tasks.ts` | read-range 改 :26、:118、:546-580；char2text 在 :43、:209 之后各插入一条 | PB-5 在 :33、:151 之后各插入三条 | 无（不同 hunk） | 只插入，不改既有行（:520 的注释：中文目录格式逐字保持，换措辞会打掉 DeepSeek 前缀缓存） |
| `src/i18n/zh-CN.ts` | read-range 改 :2311、增 :2312；char2text 增 :457、:495、:2313-2314 | A 改写 :241、:393、:501、:508、:1182、:1393；B 在 :2240 之前插入新块 | 无 | 既有文案只改那 6 条；新键全在新块 |
| `src/i18n/en-US.ts` | read-range 改 :2319-2320；char2text 增 :462、:500、:2318-2319 | A 改写 :246、:398、:506、:513、:1187、:1398；B 在 :2245 之前插入新块 | 无 | 同上。注意 en 比 zh 多 5 行，别照抄 zh 的行号 |
| `src/agent/toolRunner.ts` | read-range 改 :23-33 的 import、:1282、:1307；char2text 改 :12-13 的 import、:39-46 的 `AgentToolCtx`、:714 之后 | PB-5 在 :18 附近加一行 import，在 :828 之后加一个块 | 无 | 不改 `AgentToolCtx`（会话记录按 unit id 走，就是为了避开这处） |
| `src/features/taskRunner.ts` | char2text 在 :81 之后插入 | PB-5 在 :73 之后插入 | 无 | 只插入 |
| `src/App.tsx` | char2text 改 :20、:2066、:2972、:3153；read-range 不碰 | A 改 :1356-1361、:1547-1573、:1707-1713、:1760-1869、:2159-2178、:2783-2831；B 改 :3581、:3863-3896、:3998-4001、:4053-4057、:4453 一带 | 无（最近的两处是 :2066 和 :2159，隔 90 行） | A 的改动集中在保存段，每包一个提交，合入前先合一次 main |
| `src/App.css` | — | PB-4 只追加 | 低 | 追加到文件末尾附近的独立段落 |
| `src/convert.ts`、`src-tauri/src/sparse.rs`、`src/native.ts` | 在途分支都不碰 | A、B 改 | 无 | — |
| `scripts/e2e.py`、`scripts/test-confirm-undo.ts`、`scripts/test-regressions.ts` | 在途分支都不碰 | A 改 | 无 | — |
| `audit-tools/.work/i18n/*` | 两条在途修复都不需要刷新基线（◐ 用守卫同款的切块逻辑核对：main、read-range、char2text 各缺 0 个片段） | A 和 PB-8 各刷新一次 | 冲突面在将来 | `baseline_cjk_lines.json` 是单行 JSON，谁后合谁重新跑一次 `--update-baseline`，不要手工合并 |
| `package.json`、`pnpm-lock.yaml`、版本号 | — | 不碰 | 无 | 不新增依赖，不 bump |

两条在途分支之间有一处相邻，和透视无关，提前告诉协调者：`zh-CN.ts` 上 char2text 在 :2310 之后插入两行，read-range 改的是 :2311，紧挨着，后合入的那条会遇到一个小冲突，两边都保留即可；`en-US.ts` 上这两处隔了三行（:2315 与 :2319），大概率自动合并。

### 8.3 合并顺序建议

1. **先落在途修复**：char2text → main，read-range → main。
2. **规划分支**随时可合。
3. **V 分支**不依赖在途分支，可以在第 1 步之前或同时合。
4. **A 分支**在第 1 步落地后从 main 新开。A 和在途分支只是同文件不同 hunk，先落在途分支可以省一次 rebase。
5. **B-b 的 PB-1 ~ PB-4、PB-6** 可以和批量操作 API 并行；**PB-5** 排在批量操作 API 落地之后，并且是 B-b 倒数第二个接线提交。
6. **发版**：A 解决的是「编辑即丢」，建议单独先发；B-b 等三端实测结论回来再发。版本号由主人定。

### 8.4 每次合并后的固定动作

- `pnpm exec tsc`（`build` 脚本的前半段，同时强制 zh / en 键对齐）。
- Node 套件全跑一遍：`test-convert`、`test-regressions`、`test-confirm-undo`、`test-i18n`、`test-i18n-live`、`test-ai-prompt-guard`、`test-regress-assistant`、`test-regress-files-summary`、`test-chart-wizards`、`test-feature-toggles`、`test-pivot-package`、`test-pivot`，B-b 之后再加 `test-pivot-create`、`test-pivot-getpivotdata`。
- e2e 比较失败清单，不比较通过数（既往经验：尾段有 10 条左右的既有抖动；夹具要先生成；5188 端口常被并行 worker 占用）。
- 动过 Rust 就跑 `cd src-tauri && cargo test`。

main `2e0181d` 上的基线（✔ 本文规划时实跑）：`test-regressions` 121 通过 / 0 失败；`test-confirm-undo` 61；`test-i18n` 22；提示词守卫 8 项通过；`test-regress-assistant` 236；`test-chart-wizards` 155；`test-feature-toggles` 38；`test-regress-files-summary` 112；`test-convert` 跑完无失败。

### 8.5 提示词守卫的处理规则

- 允许改的中文提示词只有两处：A 的两条帮助文案（`help.save.detail`、`help.autosave.detail`）和 PB-8 的新帮助条目。其它中文提示词只增不改。
- 刷新基线之前先跑一次守卫，确认红的就是预期的那几项，再执行 `pnpm exec tsx scripts/test-ai-prompt-guard.ts --update-baseline`，然后核对 `git diff` 里基线文件只变了那几行。
- 基线刷新单独成一个提交，并且要在合入最新 main 之后的干净分支上做（`--update-baseline` 会把当前所有变红的文件一起吸收进去）。

---

## 9. 给实施 worker 的通用约束

- **分支**：从 main 新开，在自己的 worktree 里做；不 push、不 bump 版本、不碰「进度记录」。
- **只读参考、不要改的文件**：`src/numeric.ts`（在途分支的冲突面）、`src/summary.ts`、`src/modals/SummaryModal.tsx`、`src/features/chartWizard.ts`、`src/dataStore.worker.ts`。透视的逻辑全部放在 `src/pivot/` 下的新模块里，`convert.ts`、`App.tsx` 只留调用点。
- **新逻辑放在 `src/pivot/` 的纯 TS 模块里**：只依赖 JSZip / exceljs，不用浏览器接口，这样 Node 测试能直接跑；`convert.ts`、`toolRunner.ts` 里只留调用点。
- **中文文案**：见 §8.5。新键放 `pivot` 新块，zh 和 en 同时加。
- **功能开关**：复用 `summary` 开关，不新增。
- **依赖**：不新增。
- **第三方文件**：下载的样本和克隆的仓库按不可信数据处理——独立空目录，脚本放在别处，读它们的 Python 用 `-I` 跑。
- **Excel 目验的交接格式**：一个目录放待验文件，清单写明「文件 / 操作 / 期望 / 实际 / 截图」，另存出来的文件放回同一个目录的 `回传/`。每轮 30-45 分钟。
- **什么时候停下来问**（用 `orca orchestration ask`，不要用本地提问）：三端开验出现「修复」对话框且 1 小时内定位不到；Excel 目验没有着落；需要改在途分支正在改的同一行；发现本文或调研的前提不成立。

---

## 10. 待协调者确认

1. **Excel 目验通道。** 本机没有 Excel。V、A、B-b 各需要一轮 Excel 双平台（加 WPS Windows）目验，谁来哪台机器做、什么时候做。这决定 G-V、G-A、G-B 什么时候能真正关闭。
2. **批量操作 API 的落地时间。** 决定 PB-5 排在它前还是后（建议后）。
3. **新建透视表的默认布局（已定）。** 2026-12-15 主人拍板：紧凑布局（Excel 新版默认样式），接受 PB-3、PB-4 各多 2-3 小时。本文已按此更新，这一条不再待定。
4. **发版切分。** A 是否单独先发（建议是）；B-b 的版本号。

---

## 附：本文引用的证据

- 现状代码：`src/convert.ts:357-499`、`:874-878`、`:1280-1377`；`src/App.tsx:1203-1254`、`:1356-1361`、`:1547-1631`、`:1707-1713`、`:1760-1869`、`:1894-1903`、`:1997-1999`、`:2159-2178`、`:2783-2831`、`:3998-4001`、`:4053-4057`；`src-tauri/src/sparse.rs:469`、`:829-917`；`src/native.ts`；`src/dataStore.worker.ts`。
- 向导底座：`src/summary.ts:10`、`:40`、`:130`；`src/modals/SummaryModal.tsx`；`src/features/chartWizard.ts:909`、`:1113`；`src/appHelpers.ts:281`。
- AI 接线：`src/tasks.ts:20-88`、`:91-452`、`:496`、`:520`；`src/features/taskRunner.ts:73`；`src/agent/toolRunner.ts:18`、`:791-828`；`src/agent.ts:19`、`:54`；`src/formulaList.ts:2`；`src/customFormulas.ts:236-241`。
- `<pivotTableParts>` 的合规性：`src/convert.ts:490-496`；openpyxl 3.1.5 的 `writer/excel.py:239-247`（它只通过 `ws._rels` 关联，模型里没有这个元素）；GitHub 代码检索（2026-12-15）——`dotnet/Open-XML-SDK` 的 `data/parts/WorksheetPart.json`、`EvotecIT/OfficeIMO` 的 `ExcelSheet.EnsureOrder.cs`（元素顺序表里 `pivotTableParts` 排在 `tableParts` 之后）、`ClosedXML/ClosedXML` 的 `XLWorkbook_Save.cs` 与 `XLWorkbook_Load.cs`。
- GETPIVOTDATA：`node_modules/.pnpm/@univerjs+engine-formula@1.4.0_react@19.3.1_rxjs@7.8.2/node_modules/@univerjs/engine-formula/lib/plugin-BO47k05w.js` 的 :31919-31939（标签常量）、:31977（类）、:32004-32027（从锚点找值标题所在列）、:32093-32143（表格列、缩进祖先、顺序兜底三条匹配路径）、:34036（登记）、:43630、:44035-44043（注册）。
- 紧凑布局：apache/poi `test-data/spreadsheet/ExcelPivotTableSample.xlsx`（规划时下载核对；`docProps/app.xml` 标 Microsoft Excel 16.0300，德语界面）。`pivotTable1.xml`（一个行字段、一个列字段、一个值）根属性 `indent="0" outline="1" outlineData="1"`，没有 `compact` / `compactData`，行字段是 `<pivotField axis="axisRow" showAll="0">`，`location ref="A3:D7" firstHeaderRow="1" firstDataRow="2" firstDataCol="1"`；宿主表 A3 是值标题、B3 是「列标签」对应的德语文案、A4 是「行标签」、B4 起是列项和总计。`pivotTable2.xml`（有页字段、没有列字段）的宿主表 A3 是「行标签」、B3 是值标题。四个布局属性的规范默认值（`compact`、`compactData` 为 true，`outline`、`outlineData` 为 false）出自 ECMA TC45 草案 `tc45-2006-338.pdf` 里的 `sml-pivotTable.xsd` 和 Part 4 属性表；「小计在上方时落在分组标签那一行」出自 ISO/IEC 29500-1 的原文。后两条是经检索工具转述的（◐），没有打开原文核对。出处：<https://support.office.com/f1/article/a9600265-95bf-4900-868e-641133c05a80>（微软支持：布局形式与默认值）、<https://support.office.com/f1/article/173f5b30-b546-4293-87d2-aee638f74e7d>（微软支持：小计的位置）、<https://raw.githubusercontent.com/python-openxml/python-docx/master/ref/ISO-IEC-29500-1.pdf>、<https://web.archive.org/web/20120512155516/http://ecma-international.org/news/TC45_current_work/tc45-2006-338.pdf>。
- excelize master `66d5f70f56`（2026-12-15）的 `pivotTable.go:744-754`（根属性，默认只写 `compactData="1"`）、`:792-793` 和 `:1020-1026`（经典布局）、`:1050-1051` 与 `:1094`、`:1096`（行、列字段各带 `compact` / `outline`）、`:1225-1234`（字段选项原样取用，没有默认值）。
- Univer 的左内边距：engine-render `lib/index.js:7667`（`pd.l` 渲染成左内边距）；`@univerjs/core` 的 `types/interfaces/i-style-data.d.ts:194-199`（`IPaddingData`）。
- 守卫与断言：`scripts/test-ai-prompt-guard.ts:58-105`；`audit-tools/.work/i18n/baseline_help_index.txt` 第 5、9 行；`scripts/test-confirm-undo.ts:81`；`scripts/e2e.py:679-692`；`scripts/test-regressions.ts:366-403`。
- 在途分支：`git diff --stat e289da0 5f83193`、`git diff --stat e289da0 27dc9cb`，以及各自在 `src/tasks.ts`、`src/i18n/*`、`src/agent/toolRunner.ts`、`src/App.tsx` 上的 hunk 位置。
- 参照资料：excelize `pivotTable.go`（`addPivotCache` :668-721、`addPivotTable` :725-813、接线 :294-317）、`templates.go:202-203`（行号来自第二轮，V-0 克隆后复核）；openpyxl 3.1.5 `openpyxl/pivot/{cache.py 965, table.py 1261, fields.py 326, record.py 111}`（本机实查）；apache/poi `test-data/spreadsheet/ExcelPivotTableSample.xlsx`（GitHub API 实查；修订布局决策时已下载核对，见上面「紧凑布局」一条）。
- 环境：macOS，`/Applications` 下只有 `LibreOffice.app` 和 `wpsoffice.app` 12.1.26046；没有 Go 工具链；`/usr/bin/python3` 3.9.6 带 openpyxl 3.1.5。
