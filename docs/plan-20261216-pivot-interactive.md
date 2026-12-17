# SheetPi 透视表 v2 交互升级实施规划（应用内刷新 / 字段面板 / 页字段筛选 / P4 深水区）——终审定稿

> **输入**：主人目验后拍板 P1-P4 全做、透视图不做（背景与范围见任务书）。
> 本文回答六个硬问题：①导入透视表的刷新/字段重排怎么落地；②写回时机与一致性（顺序、撤销、保存链路）；
> ③分组/值显示方式/计算字段的「应用内可计算 / 仅透传 / 明确不做」分级；④UI 方案与 PivotModal 复用；
> ⑤任务分包（每包独立可验收）；⑥风险表。另给版本策略（§9）与已裁决策（§11）。
>
> **终审定稿**：glm-5.4（Orca worker `task_5a85968d265b`），2026-12-16 核验与实跑、2026-12-17 定稿。初稿由上一任 worker（DeepSeek 通道）完成
> （`d950a05` + `c89cde6`）；本版逐节对照代码核验后改定，**实施以本版为准**。改过的段落带「（v2 终审 Rn）」，
> 对应 §12 的修订记录（初稿怎么写、改成什么、证据在哪）。实施中发现本文与代码不一致，以代码为准并回报协调者。
>
> **行号基准**：main `6ba9273`（本分支 `hz915/pivot-v2-plan` 的切出点，与 main tip 一致）。
> 核验标记：✔ 实跑过、或解包实读过样本 ｜ ◐ 读码、读文档或按规范推断，没有实跑 ｜ ✘ 核验不成立。
> 本文只做规划：不改产品代码、不开 dev server、不跑 e2e；终审实跑的只有 Node 门禁、Node 探针和解包读样本。
> 测试与夹具数据全部是自造通用假数据，无真实业务数据。
> 估算口径：执行者是 AI worker，全文只用小时级 / 天级，10 小时 ≈ 1 天。
>
> **必读输入**（本文的事实来源）：`docs/plan-20261215-pivot.md`（v1 规划）、`docs/pivot-b-report.md`（PB-3 契约 + PB-3×PB-2 集成）、
> `docs/pivot-b-pb2-report.md`（PB-2 解析器契约）、`docs/pivot-pb7-report.md`（端到端与门禁基线）、
> `docs/pivot-gb-wps-macos.md`（WPS macOS 实测，含刷新后的口径差异）；
> `src/pivot/{parse,model,xml,compute,render,pivotStore,preserve,wiring,packageCheck}.ts`、
> `src/modals/{PivotModal,PivotInfoModal}.tsx`、`src/features/pivotWizard.ts`、
> `src/convert.ts`（`reattachPivotParts` 与 `snapshotToXlsx` 的透视段）、`src/App.tsx`（提示条 / 工具栏 / 保存收尾段）、
> `src/agent/toolRunner.ts`（`pivot_op`）、`src/tasks.ts`、`scripts/make-pivot-fixtures.ts`、`scripts/test-pivot-create.ts`、
> `tests/fixtures/pivot/reference/ExcelPivotTableSample-apache-poi.xlsx`（仓内唯一的真实 Excel 存盘样本）。

---

## 0. 结论速览

**四点升级一句话**（v2 终审 R10、R14）：

| 升级点 | 一句话 | 落点 |
|---|---|---|
| P1 应用内刷新 | 提示条加「刷新」（全部刷新）；会话表走既有 `refreshPivot`，导入表过转换判定后重算静态区，不可转换的逐条给原因 | PV2-1、PV2-2 |
| P2 字段面板 | 选中透视表浮现工具条 → 字段面板（复用 PivotModal 的四区点选交互，草稿 + 「应用」）；改档后重算重绘静态区，保存时同步写真透视表定义（会话表改 spec；导入表「摘旧接新」，§2.2） | PV2-3、PV2-4 |
| P3 页字段筛选 | compute/render 支持页字段过滤与页字段行；面板下拉 + 画布基础下拉（选中页字段值格时出现在工具条上）；XML 写 `pageField@item` | PV2-5 |
| P4 深水区 | 值显示方式、计算字段、数值/日期分组逐项给「可计算」结论（见下表），计算项等明确不做 | PV2-6 ~ PV2-8 |
| 透视图 | **明确不做**（§10；检测与提示沿用 A 的 `extras` 口径） | — |

**P4 分级结论**（理由见 §4；v2 终审 R11-R13）：

| 项 | v2.0 结论 | 一句话理由 |
|---|---|---|
| 值显示方式（% 总计 / % 行 / % 列 / 差异 / 差异百分比，常用档） | **应用内可计算**（PV2-6） | compute 之后的纯后处理；XML 是属性写回，但不止 `@showDataAs`——百分比档在 Excel 里靠数据字段的数字格式显示 |
| 计算字段（白名单求值器） | **应用内可计算**（PV2-7） | 受限求值器逐行算出再聚合（Excel 语义）；难在求值口径，以及给「派生字段」在模型里开口 |
| 数值分组 + 日期分组 | **应用内可计算，放最后、过探针闸门、独立可摘除**（PV2-8） | `fieldGroup/rangePr/groupItems` 是 v2 唯一的新 XML 机制，Excel 校验最严；先拿真实产物对照并手写一份验证，过不了就不做 |
| 计算项（calculated items） | **明确不做** | 行项级公式，OOXML 复杂、使用率低 |
| 标签/值筛选、自定义排序、表格/大纲布局创建 | **明确不做**；带这些结构的导入表只读 | v1 边界不变 |

**分包总表**（详设见 §6/§7；v2 终审 R22）：

| 包 | 属性 | 一句话范围 | 估时 | 依赖 |
|---|---|---|---|---|
| PV2-1 | P1a | 提示条「刷新」按钮 + 会话表刷新接 UI | 3-4 小时 | — |
| PV2-2 | P1b | 导入表应用内刷新：转换器（§2.1 判定表）+ `refreshPivot` 导入分支 + 真实样本组 + 性能探针 | 12-18 小时 | PV2-1 |
| PV2-3 | P2a | 字段面板（点选、草稿 + 应用）+ 选中工具条 + 会话表字段改档 | 13-18 小时 | PV2-1；可与 PV2-2 并行 |
| PV2-4 | P2b | 导入表字段改档写回：摘旧接新（走 `attachCreatedPivots`）+ 样式带回写 + 丢弃原因透出 | 8-12 小时 | PV2-2、PV2-3 |
| PV2-5 | P3 | 页字段筛选生效（compute 过滤 / 页字段行 / `@item` / 面板下拉 + 画布基础下拉） | 11-17 小时 | PV2-3、PV2-4；探针可先行 |
| PV2-6 | P4a | 值显示方式常用档 | 8-12 小时 | PV2-4（建议）；探针可先行 |
| PV2-7 | P4b | 计算字段（受限求值器） | 12-18 小时 | PV2-4（建议） |
| PV2-8 | P4c | 数值分组 + 日期分组（探针闸门，可整体摘除） | 28-46 小时（3-5 天级） | PV2-4 |
| PV2-9 | 收口 | 文档 / 帮助 / 清单 / 回归 / 目验包（每个版本各做一次） | 5-8 小时 | 全部 |

合计：P1+P2（PV2-1~4）36-52 小时（3.5-5 天级）；P3+P4a/b（PV2-5~7）31-47 小时；P4c（PV2-8）28-46 小时；收口 5-8 小时。
全量 100-153 小时（10-15 天级）；不含 P4c 为 72-107 小时（7-11 天级）。

**版本策略**（§9，已裁）：P1+P2 → 0.1.12；P3+P4a → 0.1.13；P4b/P4c → 0.1.14 或按完成节奏。

**九个关键判断**（v2 终审全面改写）：

1. **两条写回路径落在同一个函数上，不新增 XML 写出器。** 会话表和「导入后改档的表」保存时都走 `attachCreatedPivots`；导入表改档只多做一步——把自己的旧部件从 raw 里摘掉，旧缓存没人引用就由 A 的既有级联清掉。初稿的「原部件重写」要新写重写器，还会留下陈旧 records、改坏共享缓存，而且保存后内存里的 raw 并不是改过的那份（R3、R4）。
2. **「能不能转」可以机械化判定，但初稿的判定表有洞。** PB-2 的五类 issue + 初稿四条边界之外，终审补了六条（隐藏项与项序、小计方式、小计开关一致性、多级行关小计、内层字段分列、值字段落位），共 12 条（§2.1）。仓内那份真实 Excel 样本按初稿判定会被判「可刷新」，而它行、列各筛掉了一项（R1）。宁可只读，不可错刷。
3. **P4 四项都能到「应用内可计算」，但风险分布极不均匀。** 值显示方式与计算字段是属性写回，风险在口径与求值；分组是唯一的新部件机制，风险集中在「Excel 校验」——所以探针闸门、放最后、不过整体摘除（§4）。
4. **UI 复用是抽组件，交互是点选。** 把 PivotModal 的四区交互抽成 `PivotZoneEditor`，创建弹窗与字段面板共用；v1 本来就没有拖放，v2.0 也不做（R6、R10）。面板是草稿 + 「应用」，一次应用 = 一个撤销批次（R8）。
5. **页字段（P3）的几何改动比初稿说的小。** 页字段行画在 `location.ref` 之外（上方一行横排「字段名、当前值」），`location` / `firstHeaderRow` / 表头行数都不用动；要动的是带页字段的会话表锚点下移两行、清旧区范围、XML 的 `@item`（R14）。
6. **sparse 大文件模式全程不参与**：无 `cellData` 无 `__pivotRaw`，没有可算的东西；沿用「转汇总表」口径（§5.3）。
7. **性能预算先立探针再立承诺，而且要量对地方。** 终审实测 12 万格源的纯函数计算只要几十毫秒，预算的大头在 Univer 读源和写表；浏览器探针实测后定预算，超了走分层方案（R20，§7.2）。
8. **真实样本是地基。** 现有 F1-F4 全是手写最小夹具，代表不了真实 Excel / WPS 文件；仓内 POI 样本是唯一的真实存盘文件，终审用它证出了判定表的洞。PV2-2 开工第一件事是产出真实样本组（R15，§1.4）。
9. **改档后的生命周期自己闭环。** 改档记录就是会话 def：保存后有回执、内存 raw 被输出文件的 raw 覆盖、记录清空，表回到「导入表」状态（§1.2、§3.4）。

---

## 1. 现状盘点（v1 交付后的地基）

### 1.1 模块与职责（v1 交付时的形状，行号在 main `6ba9273`；v2 终审逐行核过，补了初稿漏掉的约束）

| 模块 | 职责 | 与 v2 相关的关键约束 |
|---|---|---|
| `src/pivot/model.ts` | `PivotSpec` / `PivotGrid` / 校验 / A1 工具 / `defaultValueCaption` | `filters: string[]`（只有字段名，没有选中项）；`layout` 只有 `"compact"`；`validatePivotSpec` 要求值字段 1-3 个、caption 非空，并且有两条硬不变量：**网格列数 = 源区域列数、行数 = 源区域行数**（:326-331）——计算字段的「虚拟列」不能直接往网格里加（R12） |
| `src/pivot/compute.ts` | `computePivot` 聚合引擎 + `pivotValueFieldCapabilities` 能力校验 | **`spec.filters` 完全被忽略**（PB-3 报告 §4）；标签升序（比较器 :158-181）；小计开关是全局布尔，外层每级同开同关（:429-440） |
| `src/pivot/render.ts` | `renderPivot` 紧凑布局静态渲染 + `renderPivotFromGrid` + 表头指纹 | 页字段行不画（PB-3 §10.3）；多列字段用 `" / "` 连在一行（PB-3 §10.4）；多值字段的值标题放最内层列（:193-197）；`PIVOT_INDENT_PX=12`；小计只有上方一种 |
| `src/pivot/xml.ts` | `buildPivotParts` / `attachPivotPackage`（新增一张表 + 六处接线）/ `estimatePivotLayout` | `pageField` 不写 `@item`（:487-491）；多值字段时 `colFields` 末位写 `<field x="-2"/>`（:481）；`dataField` 固定带 `baseField="0" baseItem="0"`（:496）；数据字段的 `pivotField` 不写 `numFmtId`（:469）；样式固定 `PivotStyleLight16`（:524-526）；`PivotWriteOptions` 没有样式透传（:59-70）；内部 `pivotTableDefinitionXml`（:422）/ `cacheDefinitionXml`（:245）未导出 |
| `src/pivot/parse.ts` | A 的轻量解析 + PB-2 结构解析（`ParsedPivot`、`PivotRecalcSupport`） | **不解析 `pageField@item`**（`parsePageFieldIndexes` 只读 `fld`，:358-369）；**不解析 `pivotTableStyleInfo`**；**不解析 `<items>` 的隐藏项与项序**；小计只解析成布尔（:340-343）；`recalc` 对缓存里**所有** cacheField 报分组/计算字段，不分是否在轴上（:644-658）；`resolveZone` 丢掉负下标，`ParsedPivot.cols` 里看不到 `x=-2`（:606-615） |
| `src/pivot/pivotStore.ts` | 会话记录（按 unit id）、`attachCreatedPivots`（保存时写新表）、`createPivotTable` / `refreshPivot` / `writePivotRenderToSheet` | `refreshPivot` 对导入表一律 `unsupported-imported`（:625-723）；`writePivotRenderToSheet` 支持 `clearRows/clearCols` 先清旧区；会话 def 带 `header` 指纹 + `rows/cols` 旧尺寸；`attachCreatedPivots` 留了 `onDrop` 回调（:244-247），但 convert.ts 调用时没传（:1516） |
| `src/pivot/preserve.ts` | A 的保真计划（`planPivotPreservation` / `decidePivotPreservation` / `patchPivotRaw`） | 编辑保存强制 `refreshOnLoad=1`（`PIVOT_PRESERVE_ON_EDIT`）；源表丢失走「id 跟随 → 指纹重定位 → 剔除」；缓存只保留仍被表引用的（:277-289） |
| `src/pivot/packageCheck.ts` | 整包七条不变量校验 | 不校验部件内容语义，但也不是「只考接线」：不变量 4 管 `saveData` 与 records 的配套（:189-208），不变量 5 管 `worksheetSource` 的表名必须是簿内表、ref 是合法区域（:209-222）（R5） |
| `src/pivot/wiring.ts` | 六处接线公共模块 | A 回注与 B-b 写出共用 |
| `src/modals/PivotModal.tsx` + `src/features/pivotWizard.ts` | 四区创建弹窗 + 向导 | `PivotCfg` 用**字段下标**（`pivotFieldsState` 序）；**没有拖放**——字段云芯片悬停/点开私有菜单选角色，区里用 ↑/↓/×（PivotModal.tsx:37-61、:297-337）；**值字段按 field 去重**，同一字段不能当两个值字段（:181-199、:323；PB-4 §5.5）；`buildPivotSpec` 把小计/总计写死为开、值标题按界面语言重生成（pivotWizard.ts:102-125）；`PIVOT_MAX_SOURCE_CELLS=200000`；菜单是 modal-mask 兄弟节点（PB-4 §5.1） |
| `src/modals/PivotInfoModal.tsx` | 只读结构视图（PB-2） | 逐张卡片：四区 / 布局 / 总计 / recalc 原因（文案键 `pivot.info.reason.*`，zh-CN.ts:2305-2309） |
| `src/agent/toolRunner.ts` + `src/tasks.ts` | `pivot_op`（create / list / refresh）与三条任务描述 | refresh 把导入表名经 `importedNames` 传给 `refreshPivot`（toolRunner.ts:973-982）；list 对导入表用的是 PB-2 的 `recalc.supported`（:969）；`pivot-refresh` 的任务描述写着「本次会话里创建的透视表」（tasks.ts:36） |
| `src/App.tsx` | 提示条（:4206-4219）、「查看」（:1802-1809）、工具栏按钮（:4275-4279）、保存收尾（`applyPivotSaveResult` :1774-1790、`applyCreatedPivotSaveResult` :1812-1834）、快照注入 `__pivotDefs`（:1269-1277）、会话恢复重新登记（:1368-1373） | 提示条**关闭按钮必须保持 DOM 第一位**（e2e 15.7c 依赖）：它靠 `order: 2` 排到最右，DOM 里仍是第一个（:4209）；**App 没有选区变化订阅**——`activeRange`（:717-729）是按需取，`sheetSel`（:275）是批量操作的工作表多选，状态栏求和是 800ms 轮询（:2695-2698）（R7） |

### 1.2 保存链路现状（`src/convert.ts:1514-1531`；v2 终审 R4）

```
snapshotToXlsx(snapshot)                                   # src/convert.ts
  ├─ reattachPivotParts(snapshot, withCharts)   :1514      # A：按保真计划回注导入部件；raw 取自 snapshot.__pivotRaw（:516），计划在 :519
  │    └─ checkPivotPackage 不过 → 整包剔除、只写保存报告（:626-630）
  ├─ attachCreatedPivots(snapshot, withPivots)  :1516      # B-b：__pivotDefs 逐张（表头指纹校验 → 抽网格 → attachPivotPackage）→ 整包自检
  └─ 回执：仅当 __pivotDefs 非空（:1515-1517）→ 从最终输出重新 detectPivotTables + extractPivotParts → setPivotSaveOutput
```

保存成功后 App 的三处收尾（写回 :1938-1939、另存为新文件 :1964-1965、另存为 :2951-2952）顺序相同：先 `applyPivotSaveResult`——按 `patchPivotRaw(doc.pivotRaw, plan)` 收缩**原始** raw（:1785）；再 `applyCreatedPivotSaveResult`——有会话 def 时用**从输出文件重新提取**的 raw 整体覆盖（:1820-1828），并清掉这批会话记录（:1818）。后者覆盖前者。**这个「保存后回到导入口径」的闭环是 v2 的地基。**

初稿漏了两个事实，直接决定写回方案怎么设计：

- **没有会话 def 就没有回执**（:1515-1517）。只含导入表的文档保存后，内存 raw 永远是「原始部件打补丁」，不是输出文件里的样子。
- **`snapForSave.__pivotRaw` 与 `doc.pivotRaw` 是同一个对象引用**（App.tsx:1919-1921、:2945-2947）。保存链路里原地改它，等于改内存状态——保存失败或走回退分支时污染已经发生。

### 1.3 既有口径清单（v2 必须沿用或显式改写的）

| 口径 | 现状 | v2 处置 |
|---|---|---|
| 导入表刷新 | `refreshPivot` 返回 `unsupported-imported`（pivotStore.ts:643-650、:707-715）；i18n `pivot.refresh.unsupportedImported` 还写着「PB-2 尚未提供解析」（zh-CN.ts:2345）；任务描述 `pivot-refresh` 也写着「本次会话里创建的」（tasks.ts:36，en 同） | PV2-2 改：`code` 不变（AI 侧契约），`reason` 换成判定表的具体条目；任务描述与 `pivot-list` 的 `recalc` 口径同步（R23） |
| 页字段 | 只写不算：`filters` 进 `spec` 和 XML `pageFields`，compute/render 不管 | P3 起生效；面板的「筛选字段暂不参与计算」角标（`pivot.modal.filterHint`）随之摘除 |
| 撤销联动 | 定义不进撤销栈；保存时表头指纹校验丢弃定义（`hostMatchesPivotHeader`，PB-3 §10.10） | 口径沿用，但**丢弃不再静默**：接上 `onDrop` 并提示用户（R17，§3.2） |
| 值字段 ≤ 3、非数值列仅计数、20 万格源上限 | `validatePivotSpec` / `pivotValueFieldCapabilities` / `PIVOT_MAX_SOURCE_CELLS` | 沿用；字段面板与 AI 同口径拦截 |
| sparse 大文件模式 | 创建转「汇总表」（`pivot.sparseFallback`）；提示条只有数量、「查看」空态 | v2 全程不参与（§5.3） |
| 功能开关 | 复用 `summary` 开关，不新增 | v2 不新增开关（理由同 v1 规划 §5.2.4） |
| i18n | 新键进 `pivot` 单块，zh/en 同步（tsc 键对称兜底） | 沿用 |
| 提示词守卫 | 新中文文案只增不改；改基线走 `--update-baseline` 独立提交（v1 规划 §8.5） | 沿用，但要开四个口子：`pivot.refresh.unsupportedImported`、`pivot.modal.filterHint`、`help.pivot.detail`、`tasks.ts` 的 `pivot-refresh` 描述——这四处语义已经变了，不改就是错的；其余只增不改（R21） |
| e2e | 透视段 15.7c / c2 / c3 / c4 / c5；全量基线 422 ok / 11 FAIL（尾段既有抖动，PB-7 §3；终审未复跑） | v2 新段接在 15.7c5 之后；比较失败清单，不比较通过数 |
| Node 门禁基线 | `test-pivot-create.ts` 792/0、`test-pivot.ts` 61/0、`test-pivot-package.ts` 57/0、`test-pivot-getpivotdata.ts` 49/0、`test-chart-wizards.ts` 167/0、`test-regress-assistant.ts` **269**/0、`test-assistant-api.ts` 94/0、`test-batch-ops.ts` 182/0、`test-confirm-undo.ts` 61/0、`test-regressions.ts` 121/0、`test-i18n.ts` 22/0、`test-i18n-live.ts` 7/0、`test-ai-prompt-guard.ts` 8/0、`test-feature-toggles.ts` 38/0、`test-convert.ts` 退出码 0、`tsc --noEmit` 0 错（✔ 终审 2026-12-16 在本分支实跑；初稿的 264 是助手本地 API 并入前的数，R16） | 每包不退步 |
| 夹具先行 | 夹具不入库。新 worktree 里 `test-pivot-create.ts` 会因夹具目录不存在而提前中止（✔ 实跑：报 `394 通过 / 1 失败`，失败项就是「夹具目录存在」），先跑 `make-pivot-fixtures.ts` + `make-pivot-a-check.ts` 才是 792/0 | 每包门禁都先生成夹具（R16） |
| B1 settled/排队 | 面板状态 `settled: historyReady && !convSwitching`（AgentSidebar.tsx:1035）；桥发消息前 `waitForSettled` 轮询等待（assistantApi.ts:76-84，12 秒上限，超时按旧路径放行；调用点 :151）。提交 c193e17 只动了 AgentSidebar / assistantApi / assistantApiStore，**没碰 `src/agent.ts`，代码里也没有「代际戳」** | **不移植**（R8）：它解决的是「消息注入要等面板恢复」的时序问题，字段面板用不上 |

### 1.4 夹具现状（v2 终审 R15）

现有 F1-F4（及哨兵版）全部是**手写最小夹具**：`saveData="0"` + `refreshOnLoad="1"`、不写 records、`sharedItems` 是 `count="0"` 占位（make-pivot-fixtures.ts:16、:73-79）；F2 的页字段占位是竖排两格（A1=字段名、A2=(全部)），正文从 A3 起、`ref=A3:B8`（:202-216）。它们能验证接线，但**代表不了真实 Excel / WPS 存盘的文件**。

仓内唯一的真实 Excel 存盘样本是 `tests/fixtures/pivot/reference/ExcelPivotTableSample-apache-poi.xlsx`（德文 Excel 存盘，Apache POI 样本，已入库）。✔ 终审解包读过，它身上有 F1-F4 都没有的东西：

- **隐藏项**：行、列字段的 `<items>` 里各有一条 `<item h="1" x="1"/>`（用户在下拉里筛掉了一项），`rowItems` 只有 2 项 + 总计；
- **按表名取源**：第二张表的源是 `<worksheetSource name="Tabelle1"/>`，没有 sheet/ref；
- **多选页字段**：`multipleItemSelectionAllowed="1"` + 隐藏项，`<pageField fld="2" hier="-1"/>` 不带 `item`；
- **真实缓存的形状**：根上**没有 `saveData` 属性**（缺省 = 1）+ `r:id` + records 部件 + 它的 rels + `recordCount` + `extLst`；`cacheField` 带逐字段的 `numFmtId`，日期列的共享项是 `<d v=…/>`；
- **页字段行的真实版式**：宿主表 Tabelle3 的 A1 = 字段名（`Field3`）、B1 = 当前值（`(Mehrere Elemente)`，即「(多项)」），**同一行横排**，第 2 行空，正文从第 3 行起；`location.ref="A3:B6"`、`firstHeaderRow="1"`——**ref 不含页字段行**。

v2 的夹具：

- **F5 真实样本组**（最重要，PV2-2 开工即产出）：worker 用 WPS macOS 存盘（G-B 已有同款自动化先例），自造通用数据，至少覆盖——双值字段、页字段（含选中项）、关闭小计的二级行字段、字段里筛掉一项、值显示方式 %、数值分组、日期分组。
- F6 页字段选中项；F7 不可转换样本组（按 §2.1 判定表逐条各一份；POI 样本已入库，直接算一份）；F8 非紧凑布局（outline / tabular）；F9 分组（真实存盘）。
- 生成器 `scripts/make-pivot-fixtures.ts` 扩展，产物仍写 `public/test-assets/pivot/`（生成物不入库）。

---

## 2. 硬问题一：导入透视表的刷新与字段重排怎么落地

### 2.1 转换覆盖面：`ParsedPivot → PivotSpec` 的判定表（v2 终审 R1、R2）

PB-2 报告 §7 给了「PB-3 消费 `ParsedPivot`」的约定；v2 落成一个纯函数转换器（落点 `src/pivot/importedSpec.ts` 新模块，parse.ts 不再膨胀），输入解析结果 + 保存所需的上下文，输出 `{ spec, style } | { unsupported: Reason[] }`。`Reason` 带 `kind`（对应下表行号），文案与测试断言都认它。

| # | 判定 | 数据来源 | 不满足时 |
|---|---|---|---|
| 1 | `recalc.supported`：无分组字段、无计算字段、无 `showDataAs≠normal`、聚合 ∈ sum/count/avg/max/min、`worksheetSource` 有 sheet/ref | PB-2 五类 issue（parse.ts:459-464、:644-684），现有 | 只读 + 五类既有文案键。P4a/b/c 落地后逐项放宽 |
| 2 | 紧凑布局：`layoutFlags.compact && layoutFlags.compactData` | 现有（parse.ts:393-399） | 只读 +「非紧凑布局不做应用内重排」（Excel 刷新后是它自己的布局，app 重排成紧凑必然不一致） |
| 3 | 小计在上方：`rowSubtotalTop && colSubtotalTop` | 现有（parse.ts:690-691、:716-717） | 只读 +「小计在下方暂不支持」 |
| 4 | 列字段 ≤ 1 | 现有 `cols` | 只读 +「多列字段的静态排布暂不支持」 |
| 5 | **值字段占位的落位**：`colFields` 里的 `x=-2`（多值字段时才有）必须是最后一项；`rowFields` 里不得出现 `x=-2` | **要补**。`ParsedPivot` 拿不到（`resolveZone` 丢负下标，parse.ts:606-615），转换器直接用 `parsePivotTableDetail()` 的 `colFieldIndexes` / `rowFieldIndexes`（:431-437，保留 -2）。v1 渲染把值标题放在最内层列（render.ts:193-197），写出器也在末位写 -2（xml.ts:481），只有这个落位与 app 一致 ◐ 真实双值样本待核 | 只读 +「值字段的位置暂不支持（值在行上，或不在最内层）」 |
| 6 | **轴字段无隐藏项、无自定义项序**：行/列/页字段的 `<items>` 里没有 `h="1"`，`<item x>` 序列是恒等序（忽略 `t="default"`） | **要补**（现在完全不解析 `<items>`）。`h="1"` = 用户在字段下拉里筛掉了项（标签筛选，§10 不支持）；项序非恒等 = 手工排序或按值排序 | 只读 +「字段里有筛掉的项或自定义排序」 |
| 7 | **小计是默认档**：开启小计的行字段只靠 `defaultSubtotal`（缺省开），没有具体 `*Subtotal` 勾选 | **要补**。`parseFieldSubtotals` 现在把具体勾选并成布尔（parse.ts:340-343）。同时勾两种（如 Sum + Max）一组会有两行小计，v1 只会算一种 | 只读 +「小计方式不是默认档」 |
| 8 | **小计开关一致**：开启小计的行字段集合 = 全部外层行字段，或为空 | 现有 `rowFields[].subtotals`（parse.ts:492）。v1 的 `rowSubtotals` 是全局布尔，外层每级同开同关（compute.ts:429-440）；而 `ParsedPivot.rowSubtotals` 是「任一开」（parse.ts:714） | 只读 +「各字段的小计开关不一致」 |
| 9 | **多行字段时行小计必须开**：`rows.length ≥ 2` ⇒ `rowSubtotals` | 现有。v1 关小计时只出叶子行、不画外层标签行（PB-3 §10.2）；Excel 紧凑布局关小计仍给外层项单独一行（值格留空）◐ | 只读 +「多级行且关闭小计暂不支持」（放开要改 compute/render 的行模型，列在 §10 的后续候选） |
| 10 | **内层行字段保持并排**：第 2 个起的行字段 `compact` 为 true | 现有 `rowFields[i].compact`（parse.ts:488、:596）。`compact="0"` = 该字段另起一列（大纲式），v1 一律并成一列 ◐。最外层字段的 `compact` 不影响排布——F1/F2/F4 夹具的外层字段写的就是 `compact="0"`（make-pivot-fixtures.ts:124），不能因此判死 | 只读 +「内层行字段是分列显示」 |
| 11 | **页字段**：P1/P2 阶段要求没有选中项（`pageField` 无 `item`、`multipleItemSelectionAllowed` 不为真）且 `locationOffsets.firstHeaderRow ≤ 1`；P3 后放开选中项 | `@item` 解析 PV2-2 顺手补；`firstHeaderRow` 现有 | P1/P2：只读 +「页字段带筛选，随 P3 开放」；`firstHeaderRow > 1`（ref 里含页字段行）同样等 P3。页字段行在 ref 上方的不算（Excel 写法、F2 形态），原样保留 |
| 12 | **源可用**：`source.sheet` 按 `raw.sheetIds` 跟随到当前表名后表还在；`source.ref` 是连续区域、表头与 `sourceFields` 对得上（A 的 `fingerprintMatches` 同款，preserve.ts:95-104）；值字段 1-3 个；字段名全部能在源表头找到 | 要快照。表头空或重名会让 `pivotFieldNames` 抛错（model.ts:262-276），转换器接住给原因 | 只读 + 具体原因；改档时 UI 也拦（与创建向导同口径） |

**判定顺序**：1-11 只读部件文本，先算（便宜、可单测、给用户的原因也最具体）；12 需要快照，最后算。全部通过 = **可刷新**；**可改档**不另加条件（目标结构仍要过 2-12，面板在交互时就拦）。

**值字段标题原样保留**。Excel 里改过名的（POI 样本里是 `Summe von Field2`）不能被界面语言的默认标题冲掉；只有 dataField 没有 `name` 时才用 `defaultValueCaption` 补。

**覆盖面小结**（对照任务书的硬问题；R2）：F1、F3（双值、-2 在末位）——可刷新可改档；F2 在 P1/P2 可刷新（A1:A2 的页字段占位是 ref 外的静态格，原样保留），P3 起可改选；F4 可刷新（两表两缓存）。带分组、计算字段、值显示方式（P4a 落地前）、`product/stdDev` 等聚合、外部数据源、大纲/表格布局、小计在下、多列字段，以及上表 5-10 条的结构——**只读 + 逐条原因**。透视图/切片器宿主不受影响（它们不是 pivotTable 部件）。

两条说明：

- 初稿写「F2 暂缓」，与它自己的第 5 条矛盾，已统一为上面这句。
- PB-2 的 `recalc` 对**轴外**字段也报分组/计算字段（parse.ts:644-658 遍历全部 cacheField）。v2.0 保持这个保守口径；PV2-7 落地后再评估放宽为「只看轴上字段」。

### 2.2 两条写回路径（会话表 vs 导入表；v2 终审 R3）

| | 会话创建的透视表 | 导入的透视表（改档后） |
|---|---|---|
| 权威状态 | 会话记录 `PivotSessionDef`（`pivotStore.ts`） | **同一种记录**：`PivotSessionDef` 加 `origin:"imported"` 与 `partPath`（另带 `styleTag`、`dataCaption`，供保存时带回写），登记进同一个 `defsByUnit` |
| 编辑时刻 | 面板草稿 → 点「应用」→ 重算重绘静态区 → 更新 def | 相同。改档那一刻这张表就「过户」成会话表：之后的刷新走会话分支，注册表按 `partPath` 去重 |
| 保存时刻 | `attachCreatedPivots` 按会话 spec 写新部件（现状不动） | ① 组保存快照时把旧表从 raw 里**摘掉**（不可变，新函数 `dropReplacedImportedTables`）；② A 的回注不再回注它，缓存没人引用就走既有级联剔除；③ `attachCreatedPivots` 把它当新表接入（v1 写出器，必要时配新缓存） |
| 撤销 / 异常兜底 | 表头指纹校验（现状） | 摘旧表之前先把 `attachCreatedPivots` 要做的校验跑一遍（表头指纹、宿主表在、源表在、网格抽得出、能渲染）；不过就**不摘旧表、丢弃记录、提示用户**——文件里保留的是原表 |

**为什么是「摘旧接新」，不是初稿的「原部件重写」**。初稿方案（把 `pivotTableDefinitionXml` / `cacheDefinitionXml` 参数化导出，在 `reattachPivotParts` 之前重写 `__pivotRaw` 里的两个部件，路径 / rels / cacheId 不动）在「单表单缓存、v1 形状缓存」下可行——对照 `preserve.ts` 与 `wiring.ts`：A 的计划只看 `raw.tables` / `raw.caches` 元数据与部件路径（preserve.ts:193-292），对缓存部件只打根属性和 `worksheetSource` 两个标签的补丁（:372-381），`wiring.ts` 只认路径；路径与关系不动，A 的回注和六处接线都不受影响。但有三处会出问题，外加一处生命周期缺口：

1. **真实文件的缓存不是 v1 的形状。** 真实 Excel 缓存 `saveData` 缺省（= 1）+ records 部件 + 它的 rels + `extLst`（§1.4）。原样重写会把定义换成 `saveData="0"`，而 A 的回注会跟着缓存 rels 把陈旧 records 搬回来（convert.ts:562-565）——留下一份与共享项脱节的记录部件，Excel 怎么看它没有验证过。摘旧接新时旧缓存连同 records 整体不要了，新缓存就是 v1 形状。
2. **共享缓存会被改坏。** Excel 里同一源区域的多张透视表常共用一个缓存。原部件重写动的是缓存本身：改档表用不到的字段共享项会被清成占位，共用这个缓存的别的表（哪怕带分组或计算字段）跟着坏。摘旧接新只给改档的那张配新缓存，其余表原封不动。
3. **自检粒度。** A 的整包自检不过时是「全部透视部件剔除」（convert.ts:626-630）。重写器若写出问题，连累的是文档里没碰过的表；要做到初稿说的「该表回退为只读」，得另写单表回退。摘旧接新走的是 V + G-B 验过的写出器，沿用现有整包自检即可。
4. **生命周期缺口。** 改档记录若按初稿做成独立的「改档记录」而不是会话 def，保存后就没有回执（§1.2），内存 raw 还是原始部件——记录一清，下一次保存就把改档冲掉。

摘旧接新的代价只有一条：部件编号与 `cacheId` 可能变化（Excel 不关心）。

**✔ 终审实跑过可行性**（Node 探针，快照 → 保存 → 解包 → 整包校验，不改任何产品代码）：

- 场景 1，F3（单表单缓存）：行=区域+产品 / 列=季度 改档为 行=产品 / 列=季度。摘旧表后原 raw 仍含旧表、保存用 raw 不含（不可变成立）；输出里 `pivotTable1.xml` 的 `rowFields=[1]`、`colFields=[2,-2]`、`ref=A3:K10`、双值字段，缓存 `saveData="0" refreshOnLoad="1"`，`checkPivotPackage` 零错误，回执 `count=1`。
- 场景 2，两张表共享一个缓存（F4 改造），只改档表 1：表 2 的部件**逐字节不变**，缓存 1 除 `refreshOnLoad="1"` 外逐字节不变，改档表以 `pivotTable3.xml` + 新缓存接入，整包校验零错误。

只验到 Node 层；三端开验是 PV2-4 的门禁（§7.4）。

### 2.3 接入之后怎么过自检、怎么和 Excel 一致（v2 终审 R3、R5）

- **新部件由 v1 写出器生成**：紧凑布局属性集照 Excel 样本，是 V + G-B 在 WPS 上验过的那一条路；`location.ref` 用实际渲染尺寸（现状，pivotStore.ts:291-295）。
- **带回写**（已裁，§11）：`pivotTableStyleInfo` 从原部件解析后原样带回写（parse 补一个小解析；`PivotWriteOptions` 加一个透传项），`dataCaption` 同理（写出器已有这个选项，xml.ts:500，只需把原值放进 def）。不带回写，用户在 Excel 里换的样式、改的「值」标题会被重排冲掉。
- **自检**：`attachCreatedPivots` 末尾的整包 `checkPivotPackage` 照旧（pivotStore.ts:302-306），不过则整包剔除并提示（App.tsx:1776-1780）。初稿说「七条不变量全部只考接线，自检天然通过」不准确——不变量 4、5 管的是 `saveData`/records 配套与 `worksheetSource` 的合法性（§1.1）；走 v1 写出器这两条天然满足。
- **Excel 刷新一致性**：静态区与 XML 描述同一布局（紧凑、同 `location`、同字段序），Excel / WPS 打开自动刷新后一致——PB-7 的 G-B 门禁逻辑，用改档后的 F3 变体走同一流程对拍（§7.4）。
- **建议项**（WPS 实测有效才留）：轴字段的 `sharedItems` 现在按源数据首现序写（xml.ts:148-158），而 WPS 刷新后按首现序排条目（`docs/pivot-gb-wps-macos.md`「布局口径差异」第 3 条）；改成与 compute 同一比较器排好序再写，WPS 下刷新后也能与 app 一致。

---

## 3. 硬问题二：写回时机与一致性

### 3.1 编辑时刻做什么、保存时刻做什么（v2 终审 R8、R14）

| 时刻 | 动作 | 改什么 |
|---|---|---|
| 面板里改字段（草稿） | 只更新面板内的草稿 cfg；预览（8×6，与创建弹窗同一份）跟着重算，做 200ms 尾缘去抖 + 代际戳丢弃过期结果——**仅预览** | 什么都不改 |
| 点「应用」 | ① 草稿 cfg → spec（`applyCfgToSpec`：只换四区，其余沿用原 spec，§5.2）；② `validatePivotSpec` + 能力校验（不过就留在面板并提示）；③ `computePivot` + `renderPivot`；④ **一个撤销批次**：清旧区 → 写新区 → 列宽；⑤ 更新/登记 def（会话表改 spec；导入表登记 `origin:"imported"` 的 def）；⑥ 标 dirty、关面板 | 只改 Univer 文档 + 内存记录；**不碰 XML、不碰 `__pivotRaw`** |
| 页字段重选（P3） | 面板筛选区下拉改的是草稿，随「应用」一起走；compute 按 `filterSelections` 过滤 | 同上 |
| 手动点「刷新」（P1） | 会话表与可转换导入表：重读源网格 → 重算 → 同款重绘（一个撤销批次）→ 更新指纹。导入表的纯刷新**不登记 def、不动部件**（结构没变，原定义仍然成立） | 不碰 XML（`refreshOnLoad` 由 A 在保存时统一打） |
| 保存 | 见 §3.4 | XML 只在这里写 |

初稿在这一节写的是「落定即改档 + settled 调度」，在 §7.3 又写「确认 / 取消不动文档」，自相矛盾；本版按后者统一（R8）。

### 3.2 撤销口径与调度（v2 终审 R8、R17）

- **一次「应用」= 一个撤销批次**（`beginSheetpiUndoGroup`，B-b 既有口径）：撤销一步回到改前，重做恢复。
- **定义不进撤销栈**（同图表口径，现状）：撤销静态写入后 def 还在，保存时靠表头指纹校验丢弃。口径沿用，但**不再静默**——`attachCreatedPivots` 的 `onDrop` 回调早就留着（pivotStore.ts:244-247），convert.ts 调用时没传；PV2-4 接上并提示「透视表 X 的定义未写入（静态区被撤销或改动）」。字段面板会让「改完又撤销」变常见，静默丢弃会让人觉得透视表莫名没了。
- **不移植 B1**：B1 的 settled 是「桥等面板恢复」的轮询等待（§1.3），和重算调度不是一类问题；面板是草稿 + 应用，画布写入只发生在点「应用」时，不需要调度器。预览的去抖是十几行普通代码。
- **保存走快照**（`getSnapshot` 注入 `__pivotDefs`，App.tsx:1269-1277）：面板开着但没点应用时文档没被改；点了应用的编辑要么整体在、要么整体不在，不存在「保存抓到半次编辑」。

### 3.3 `attachCreatedPivots` 与「原部件替换」的分工（任务书原话的回答）

会话创建的和导入改档的，保存时走**同一个函数** `attachCreatedPivots`。区别只在：导入改档的要多做一步——把自己的旧部件从 raw 里摘掉。分界是 def 的 `origin`。不再有「原部件替换」这条独立路径（R3）。

### 3.4 保存链路的行号级锚点（v2 终审 R4）

| 步骤 | 锚点（main `6ba9273`） | 改动 |
|---|---|---|
| 组保存快照 | App.tsx:1912 `decidePivotPreservation(doc, snap, edited)`；:1919-1921 `snapForSave = { ...snapWithoutPivot, __pivotRaw: doc.pivotRaw, __pivotEdited }` | 两处都改用 `dropReplacedImportedTables` 返回的**新对象**（给 `decidePivotPreservation` 加一个可选的 raw 覆写参数，preserve.ts:309）。这样确认框不会把「被替换的旧表」算进剔除清单 |
| 另存为 | App.tsx:2941、:2945-2947 | 同上 |
| 回注 A | convert.ts:1514 → `reattachPivotParts`（:515-632；raw 取用 :516，计划 :519） | **零改动**。摘过旧表的 raw 进去，旧表自然不在 `keepTables`；缓存无人引用走既有级联（preserve.ts:277-289） |
| 接入 B-b | convert.ts:1516 → `attachCreatedPivots`（pivotStore.ts:254-308） | 传入 `onDrop` 透出丢弃原因；其余零改动 |
| 回执 | convert.ts:1515-1531 | **零改动**（改档记录是会话 def，`hadCreatedDefs` 天然成立） |
| 收尾 | App.tsx:1938-1939、:1964-1965、:2951-2952（写回 / 另存为新文件 / 另存为）；下载分支 :1987-1998、:2974-2988 | 零改动或只加提示。`applyCreatedPivotSaveResult` 用输出 raw 覆盖内存并清记录（:1818-1828） |
| 预检（摘旧表前） | `hostMatchesPivotHeader`（pivotStore.ts:222-242）+ `pivotGridFromSnapshot`（:175-197）+ `renderPivotFromGrid`（render.ts:300-308），放进 `dropReplacedImportedTables` | 预检不过的 def：不摘旧表、从 defs 里移除、回报原因 |

初稿给的插入点是「`convert.ts:1514` 之前重写 `__pivotRaw` 部件」。那只在原部件重写方案下成立，而且必须**替换成新对象**——原地改 `snapshot.__pivotRaw.parts` 等于改 `doc.pivotRaw`（同一引用，§1.2），保存失败或走回退分支时内存状态已经被污染。

---

## 4. 硬问题三：P4 分级结论（三选一 + 理由；v2 终审 R11-R13）

| 项 | 结论 | 应用内计算 | XML 写回 | Excel 兼容风险 | 估时 |
|---|---|---|---|---|---|
| 值显示方式（`percentOfTotal` / `percentOfRow` / `percentOfCol` / `difference` / `percentDifference`；base 限定总计/首项/上一项/指定项） | **v2.0 应用内可计算（PV2-6）** | compute 之后的纯函数后处理（聚合值保留、显示值另出）。差异与差异百分比要在行树里按 baseField 的项找基准格，是五档里最费事的 | **不只是 `@showDataAs`**：百分比档在 Excel 里靠数据字段的数字格式显示，不写 `numFmtId`，刷新后是 0.1234 而不是 12.34%；`baseField` 是字段下标（整数）；`baseItem` 是基准项下标，特殊值（上一项等）要先对拍 ◐ | **低到中**：属性写回，无新部件；口径对拍（行/列百分比的分母、空白格、`#DIV/0!`）；同一源字段挂多个值字段时 `numFmtId` 只能落在唯一的 `pivotField` 上，落点要用真实样本钉死 | 8-12 小时（含 1-2 小时真实样本探针） |
| 计算字段（`cacheField@formula`） | **v2.0 应用内可计算（PV2-7，受限求值器）** | 白名单小求值器（四则、括号、数值、字段引用、IF/ROUND/ABS 等不超过 10 个函数），**逐行求值再聚合**（Excel 语义）。虚拟列**加不进现有网格**：`validatePivotSpec` 有「网格列数 = 源区域列数」的硬校验（model.ts:326-331），写出器也按网格表头生成 cacheField（xml.ts:199-207、:264-269、:396-420）——要在 spec 里描述公式、由 compute 内部求值，写出器同步追加 cacheField | `cacheField@formula` + 追加一个 cacheField（源字段数 + 计算字段数）；它的 `sharedItems` 给占位是否被 Excel 接受要先对拍 ◐ | **中**：求值语义与 Excel 对拍（中文字段名引用、除零/空值）；公式解析器 fuzz 一轮非法输入 | 12-18 小时 |
| 数值分组（`rangePr startNum/endNum/groupInterval`） | **v2.0 应用内可计算（PV2-8b；探针闸门之后；可整体摘除）** | 按 interval 分箱。compute 要支持「有序标签」——分箱标签按箱序排，不能走现在的标签升序（compute.ts:158-181）；越界与空白的归箱规则对拍后定 | `cacheField/fieldGroup/rangePr/groupItems`，v2 唯一的新部件机制；`pivotField` 的 `<items>` 下标指向「共享项 + 分组项」的合并表 ◐ | **高**：Excel 对这部分校验最严，写错弹修复 | 8-14 小时 |
| 日期分组（`groupBy days/months/quarters/years`） | **v2.0 应用内可计算（PV2-8c；条件：源列是日期）** | **不能从显示文本反解日期**。`readPivotSourceGrid` 把日期格转成显示文本（按显示文本启发式，pivotStore.ts:414-425），而 `pivotGridFromSnapshot` 读的是快照原始值（序列数）——两条读取通道口径不同，要先定一条「带类型的源网格」通道 | Excel 的日期分组给每个层级（年/季/月）各加一个 cacheField，用 `par` / `base` 指回基准字段，`groupItems` 里是 `<d>` 日期 ◐；比数值分组多一层结构 | **高**（同上，另加分组标签格式对拍） | 16-26 小时 |
| 探针闸门（PV2-8a） | **先于 8b/8c** | — | 用 WPS / Excel 真做一次数值分组和日期分组，存盘解包逐属性对照；再手写一份最小分组定义让 Excel / WPS 刷新通过 | 不过就地降级 | 4-6 小时 |
| 计算项（calculated items） | **明确不做** | — | 行项级公式，OOXML 与语义都复杂，使用率低 | — | — |
| 标签/值筛选、自定义排序、表格/大纲布局创建、透视图、切片器、日程表、外部数据源应用内计算 | **明确不做**（§10） | — | v1 边界不变；透视图是主人拍板的不做项 | — | — |

**对照现有实现评估改造量**（终审）：

- **compute**：累加器按「行路径 × 列路径 × 值字段」存了 count / sum / min / max（compute.ts:115-121、:307-357），行树的每个前缀节点都能取到本级小计与行总计（:386-395）——值显示方式要的分母与基准都能从现有结果里拿到，「后处理」这个判断成立；差异档的「上一项 / 指定项」要在行树里找相邻节点，是新增的一小块。计算字段要在逐行取值那一步（:320-357）之前把派生列算出来，聚合本身不用动。分组要动的是标签的生成与排序（:135-181），聚合同样不用动。
- **PB-1 写出器（xml.ts）**：`itemsXml` 只会写恒等序的 `<item x>`（:445-451），共享项模型只有 s/n/b/e/m 五类（model.ts:77），没有任何 `fieldGroup` / `rangePr` / `groupItems` 的写出能力——分组的三样都要新写，这是它风险最高、放最后的直接原因；值显示方式与计算字段只碰属性与追加字段。

联动效应：PV2-6 落地后，§2.1 判定表第 1 条相应放宽——导入表带「支持档 `showDataAs`」的也能刷新（`PivotRecalcIssue.showDataAs` 只对不支持档报）；PV2-7/8 同理收窄 `calculatedField` / `groupedField` 的报因范围。

---

## 5. 硬问题四：UI 方案

### 5.1 入口（三层，按包落地；v2 终审 R7、R19）

| 入口 | 形态 | 落点 |
|---|---|---|
| A：提示条「刷新」 | 现有 `.pivot-notice`（App.tsx:4206-4219）里加按钮。语义是**全部刷新**（会话表 + 可转换的导入表），不区分单张。两点注意：① 关闭按钮靠 `order: 2` 排到最右、DOM 里仍是第一个（:4209），新按钮放在它后面、同样给 `order: 1`（「查看」就是这么做的，:4210-4217）；② 提示条只在文档带导入透视表时出现，而且可以被关掉——只有会话表的文档，要到 PV2-3 的工具条才有刷新入口 | PV2-1 |
| B：选中浮现工具条 | 选区落在某张透视表的 `location` 跨度内（当前表名 + A1 跨度判定）→ 画布上方浮现「透视表分析」条：`刷新｜字段面板｜信息`（P3 起，选中的是页字段的值格时，条上多一个该页字段的原生下拉，§5.4）。App 现在**没有选区变化订阅**（§1.1），两种接法：并入状态栏求和的 800ms 轮询（App.tsx:2695-2698，最省）；或订阅 Univer 的选区落定事件（sheets 1.4.0 的类型声明里有 `selectionMoveEnd$` ◐，先用 1 小时探针钉接口）。透视注册表 = 会话 defs（含导入改档的）+ `parsePivotsFromRaw(raw)` 里 `partPath` 没被 def 替换的导入表 | PV2-3 |
| C：InfoModal 卡片按钮 | `PivotInfoModal` 每张卡片按该表能力显示「刷新」（可转换时）/「编辑字段」（可改档时），点开复用面板 | PV2-3（面板接上后） |

工具条只在「该表可转换」时给编辑入口；不可转换的表给「信息」（只读视图）+ 原因。匹配只做 O(表数) 的跨度判断；sparse 模式不出现。

### 5.2 与 PivotModal 的复用程度（v2 终审 R6、R8-R10）

- **抽共享组件 `PivotZoneEditor`**（PV2-3）：把 `PivotModal.tsx` 的四区芯片、字段云、私有字段菜单（角色/聚合/清除）、聚合下拉、能力警示条、预览抽成受控组件，props：`fields[]`、`fieldTypes[]`、`grid`、`cfg`、`onChange(cfg)`、`showPreview`。创建弹窗（`PivotModal`）与字段面板都渲染它。**DOM 结构与类名保持不变**——e2e 15.7c3 靠 `.pivot-modal` 里的按钮与下拉（scripts/e2e.py:765 起）。
- **交互是点选，不做拖放**（R10）：v1 没有拖放——字段云悬停/点开私有菜单选角色，区里用 ↑/↓/× 调序与移除。字段面板原样复用这套交互，功能上覆盖 Excel 拖拽能做的事（换区、区内排序）。拖放是全新的指针事件工程，e2e 也驱动不了合成拖拽（G-B 报告里 WPS 的合成拖拽 4 次里 4 次不生效）；列为后续增强（另加 8-12 小时），不进 v2.0 的包。初稿里的「拖/点」「连拖 5 次」一律按点选理解。
- **值字段以「条目」为单位**（R6）：`PivotCfg.values` 现在按 field 去重——`key`、聚合下拉的 `onChange`、菜单里的替换都按 field 找（PivotModal.tsx:181-199、:323），同一字段不能当两个值字段；而引擎和写出器支持（F3 就是求和 + 计数）。不改的话 F3 这类导入表反解不回 cfg。改成条目 id 作 key，`test-chart-wizards.ts` 的相关用例同提交内跟进。
- **草稿 + 应用，不落定即改**（R8）：面板是草稿，「应用」才写画布（一个撤销批次），「关闭」丢弃草稿。好处是中间态可以不合法（比如值区暂时为空），沿用创建弹窗的「按钮置灰 + 警示条」处理（PivotModal.tsx:82-85），不需要调度器；预览保留（本来就随抽取一起复用）。
- **cfg → spec 不走 `buildPivotSpec`**（R9）：它把小计/总计写死为开、值标题按界面语言重生成（pivotWizard.ts:102-125），直接用在改档上会把用户在 Excel 里关掉的总计打开、把改过名的值标题冲掉。新写 `applyCfgToSpec(base, cfg, fields)`：只换四区，`source / name / host / layout / rowSubtotals / rowGrandTotals / colGrandTotals` 与没改聚合的值标题沿用 base；改了聚合的值标题才重生成。
- **cfg ↔ spec 映射**：创建向导用字段下标，面板以源表头字段名为准——反解时用源网格首行建「字段名 → 下标」表；找不到的字段（源表头变了）直接判不可改档并给原因（与 §2.1 第 12 条一致）。
- **v2.0 面板不改总计/小计开关**：沿用原表设置。
- 已知坑沿用 PB-4 报告 §5：菜单是 modal-mask 兄弟节点；`buildPivotSpec` 的 host 占位必须非空。面板是非模态浮层（画布要保持可交互），Esc 链（App.tsx:630-639）里加一档。

### 5.3 大文件模式（sparse）下的行为

沿用「转汇总表」口径，**v2 全程不参与 sparse**：无 `cellData`（没有可重算的源）、无 `__pivotRaw`（没有可改的定义）。具体表现：提示条仍是数量 + 「查看」空态（PB-2 §8 既有）；选中工具条不出现（注册表为空）；若未来在 sparse 里触发面板/刷新入口（如 API），返回 `sparseFallback` 同款提示。不在 sparse 里补解析（v1 规划 §4.2.4 的边界）。

### 5.4 页字段的选择交互（已裁，§11；v2 终审 R14）

- **面板筛选区芯片带下拉——必做**：原生 `<select>`（与值芯片的聚合下拉同款），选项 `(全部)` + 标签列表（来自缓存 `sharedItems`）。
- **画布下拉——做基础版**（已裁，§11）：选中页字段的值格时，选中工具条上出现该页字段的原生下拉，选择即应用（与面板下拉走同一条过滤通道，同样是一个撤销批次）。复用 PV2-3 的选区匹配，只多一条「页字段值格也算这张表的范围」。贴着单元格的 Popover 列表、搜索框是增强，**不加**——原生下拉够用。
- 两条实现约束：
  1. 真实文件里页字段筛选有两种编码：单选用 `pageField@item`；多选用 `multipleItemSelectionAllowed="1"` + 隐藏项（POI 样本就是多选）。P3 只做单选，多选的表只读给原因。
  2. `@item` 指向该字段 `<items>` 列表里的下标，再经 `<item@x>` 才到共享项；项表是恒等序时两者恰好相等，自定义项序下不相等——所以 §2.1 第 6 条（项序恒等）同时也是写 `@item` 正确的前提 ◐。

---

## 6. 分包总表与依赖

### 6.1 包定义（每包独立可验收、独立提交；「透视 V2：包号」提交标题；v2 终审 R22）

| 包 | 属性 | 一句话范围 | 改动面 | 估时 | 依赖 |
|---|---|---|---|---|---|
| PV2-1 | P1a | 提示条「刷新」按钮 + 会话表刷新接 UI | `App.tsx`（提示条 + handler）、i18n、`scripts/e2e.py` 新段 | 3-4 小时 | — |
| PV2-2 | P1b | 导入表应用内刷新 | 新增 `src/pivot/importedSpec.ts`（转换器）；`parse.ts` 补 `<items>` 隐藏项/项序、小计函数勾选、`pageField@item`、`pivotTableStyleInfo`；`pivotStore.ts`（`refreshPivot` 导入分支、刷新时保留数字格式）；`App.tsx`（刷新入口接导入表）；i18n（原因文案）；`src/tasks.ts`（`pivot-refresh` 描述）与 `toolRunner.ts`（list 的 recalc 口径）；`make-pivot-fixtures.ts`（F5-F8）+ `test-pivot-create.ts` 新用例；性能探针 | 12-18 小时 | PV2-1 |
| PV2-3 | P2a | 字段面板 UI + 会话表字段改档 | `PivotModal.tsx` 抽 `PivotZoneEditor`、值字段条目化；`pivotWizard.ts` 加 `applyCfgToSpec`；新增面板组件；`pivotStore.ts`（改档应用通道）；`App.tsx`（选中工具条 + 注册表匹配 + 面板状态 + Esc 链）；`App.css`（只追加）；i18n；e2e 新段 | 13-18 小时 | PV2-1；与 PV2-2 并行 |
| PV2-4 | P2b | 导入表字段改档写回（摘旧接新） | `pivotStore.ts`（def 的 `origin` 扩展 + `dropReplacedImportedTables` 含预检）；`preserve.ts`（决策函数加 raw 覆写参数）；`App.tsx` 四处锚点（§3.4）；`xml.ts`（`PivotWriteOptions` 样式 / `dataCaption` 透传）；`toolRunner.ts`（list 去重）；`test-pivot-create.ts` / `test-pivot.ts` 新用例；e2e 新段 | 8-12 小时 | PV2-2、PV2-3 |
| PV2-5 | P3 | 页字段筛选生效 | `model.ts`（`filterSelections?`）；`compute.ts`（过滤）；`render.ts`（页字段行）；`xml.ts`（`@item`）；`pivotStore.ts`（带页字段的会话表锚点、清旧区范围）；面板筛选区下拉；工具条上的画布基础下拉（`App.tsx`）；F6 夹具；`@item` 语义探针；i18n；e2e 新段 | 11-17 小时 | PV2-3（UI）、PV2-4（写回通道）；探针可提前单独跑 |
| PV2-6 | P4a | 值显示方式常用档 | `compute.ts`（后处理）、`render.ts`（显示值与数字格式）、`xml.ts`（`@showDataAs`、`numFmtId`）、面板值芯片「值显示方式」菜单、`importedSpec.ts` 放宽判定；i18n | 8-12 小时 | 建议 PV2-4 后；核心与探针可提前 |
| PV2-7 | P4b | 计算字段（受限求值器） | 新增 `src/pivot/calcField.ts`（求值器，纯函数 + fuzz）；`model.ts`（spec 描述派生字段）；`compute.ts`；`xml.ts`（追加 cacheField、`@formula`）；`importedSpec.ts` 放宽判定；面板「计算字段」入口 | 12-18 小时 | 同 PV2-6 |
| PV2-8 | P4c | 数值分组 + 日期分组（可裁剪） | 8a 探针；8b/8c：新增 `src/pivot/grouping.ts`（分箱 / 日期解析，纯函数）、带类型的源网格通道、`xml.ts`（`fieldGroup/rangePr/groupItems` 写出器）、`model.ts`（分组字段进 spec 的表示）、`parse.ts`（分组结构解析对账）；F9 夹具；i18n | 28-46 小时（3-5 天级） | PV2-4 |
| PV2-9 | 收口 | 文档 / 帮助 / 清单 / 回归 / 目验包 | `docs/pivot-v2-report.md`、`src/help.ts`、i18n、README ×2、`docs/DEVELOPMENT.md`、目验包目录、守卫基线刷新（独立提交） | 5-8 小时 | 全部 |

合计见 §0。

### 6.2 依赖与并行（v2 终审 R22）

```
探针先行（互不阻塞）：F5 真实样本组 ｜ 12 万格浏览器计时 ｜ pageField@item ｜ showDataAs / numFmtId ｜ 分组 XML（= PV2-8a）

PV2-1 ──┬─► PV2-2 ─────┐
        └─► PV2-3 ─────┴─► PV2-4 ──► 收口（0.1.12）
                                   ├─► PV2-5 ──┐
                                   ├─► PV2-6 ──┤（0.1.13 / 0.1.14）
                                   ├─► PV2-7 ──┘
                                   └─► PV2-8（8a 闸门 → 8b → 8c）──► 最终收口
```

- **并行点 1**：PV2-2 与 PV2-3 可并行（PV2-1 之后）。两者都会碰 `pivotStore.ts`、`App.tsx` 与 i18n——约定 B 线（PV2-3）不碰 `refreshPivot` 函数体，A 线（PV2-2）不碰 `PivotModal` / `pivotWizard`；i18n 都在 `pivot` 块内追加，后合者 rebase。
- **并行点 2**：PV2-6 / PV2-7 在 PV2-4 之后可并行（compute/xml 不同函数；面板菜单各自追加）。
- **串行硬依赖**：PV2-5 改清旧区范围与会话表锚点，独占一个窗口；PV2-8 独占（新 XML 机制）。
- 依赖关系核对结论：初稿的依赖图成立（PV2-4 ← 2 + 3、PV2-5 ← 3 + 4、PV2-6/7/8 ← 4），本版只在图上补了「探针先行」和「收口按版本各一次」。
- 每包 1-2 个提交、不跨包；不 push、不 bump 版本、不碰「进度记录」（沿用 v1 规划 §8.1 约定）。

### 6.3 给实施 worker 的开工顺序建议

1. **PV2-1**（半天，独立可验）。
2. **PV2-1 合入后两条线并行**：A 线 PV2-2——转换器先行（纯函数、可单测），真实样本组 F5 开工即产出；B 线 PV2-3——先做两步纯重构（抽 `PivotZoneEditor`、值字段条目化）并尽早合入以减少冲突，面板与工具条随后。
3. **PV2-4**（两线汇合后）→ 0.1.12 收口。
4. **PV2-5**（独占窗口；`@item` 探针可提前到 PV2-4 期间跑掉）。
5. **PV2-6 与 PV2-7 并行** → 0.1.13 / 0.1.14 收口。
6. **PV2-8**：先 8a 探针闸门，过了再做 8b、8c；不过则整包不做。
7. 最终收口。

---

## 7. 各包详设（方案要点 + 文件锚点 + 测试 + 门禁）

通用约束（v1 规划 §9 原样适用）：从 main 新开分支、在自己的 worktree 里做；新逻辑放 `src/pivot/` 的纯 TS 模块，`convert.ts` / `App.tsx` / `toolRunner.ts` 只留调用点；不新增依赖；新 i18n 键 zh/en 同增。**门禁跑之前先生成夹具**（§1.3）。每包门禁里的「WPS macOS 自测」由 worker 自己做并留截图；Excel 目验由协调者在包收口后统一安排（§11）。

### 7.1 PV2-1（P1a）：提示条「刷新」按钮 + 会话表刷新接 UI

- 方案：提示条加「刷新」（受 `summary` 开关控制，与工具栏透视按钮同族）；点击调 `refreshPivot({ unitId, importedNames })`（PB-5 执行器同款参数，toolRunner.ts:973-982）；`refreshed` 给提示、`unsupported` 给原因。PV2-2 之前导入表仍报不支持，提示里如实列出。**关闭按钮保持 DOM 第一位**（§5.1）。
- 文件锚点：`App.tsx:4206-4219`（提示条）、`pivotStore.ts:625-723`（现有 API 原样用）。
- 测试：e2e 新段 15.7c6——F1 加载 → `runTask("pivot-create")` 建会话表 → 改源数据两格 → 点提示条「刷新」→ 会话表静态区值变 → 撤销一步回到旧值 → 重做恢复。
- 门禁（可执行）：e2e 新段绿；15.7c 原段不动即绿；`test-regress-assistant.ts` 269 不退步；tsc 干净。
- 估时 3-4 小时。

### 7.2 PV2-2（P1b）：导入表应用内刷新（v2 终审 R1、R15、R18、R20、R23）

- 方案：`importedSpec.ts` 导出转换器（§2.1 判定表 12 条）。`refreshPivot` 加导入分支：多传一个 `raw`；对每张没被会话 def 替换的导入表——转换成功 → 宿主表按 `hostSheetId` / 当前名找 → `readPivotSourceGrid` → `renderPivotFromGrid` → `writePivotRenderToSheet`（清旧区 = `locationRef` 跨度）→ 进 `refreshed`；转换失败 → `unsupported`，`code` 沿用 `unsupported-imported`，`reason` 是具体条目。
- 解析补充（本包一次做完，PV2-4/5 复用）：`<items>` 的 `h="1"` 与项序、`*Subtotal` 具体勾选、`pageField@item` 与 `multipleItemSelectionAllowed`、`pivotTableStyleInfo`。
- **数字格式**（R18）：v1 渲染不继承数字格式（PB-3 §10.6），刷新会把 `12,345.00` 这类数据格写成常规。纯刷新时结构没变、列位一一对应——清旧区前记下数据区各列的数字格式，写完后按列回填（`writePivotRenderToSheet` 加一个可选的按列格式参数）。改档会换列，不在此列，帮助里写明。
- **AI 口径同步**（R23）：`tasks.ts` 的 `pivot-refresh` 描述（zh/en）改成「可转换的导入表也能刷新」；`pivot_op list` 对导入表的 `recalc` 改用转换器判定——否则 AI 说「可重算」而界面说只读。
- **性能探针（开工即做；R20）**：✔ 终审已在 Node 实跑纯函数——30000 行 × 4 列（12 万格）`computePivot + renderPivot` 34-54 毫秒，50000 行 × 4 列（20 万格）49-54 毫秒（本机，5 次取最快/最慢）。所以初稿写的「超预算先优化 compute 的键拼接」方向不对，预算的大头在 Univer 读源网格（`getValues` + `getDisplayValues` 各扫一遍，pivotStore.ts:402-413）和写表。浏览器探针（无头 Chrome + dev server）量这三段，预算 ≤ 2 秒；实测后定（§11）。
- **超预算的分层方案**（逐级，够用为止）：① 读源时先判源里有没有「数字但显示像日期」的格，没有就不扫 `getDisplayValues`；② 读源分块（每 5000 行一片，片间让出主线程）；③ 仍超则超过阈值的源在刷新前提示「数据量较大，约需 N 秒」。上限不变：20 万格以上沿用拦截。
- 测试：`test-pivot-create.ts` 新用例——F1/F2/F3/F4 转换对账（四区/聚合/标题/总计开关逐字段）；F7 组与 POI 样本逐条原因与判定表一致；转换 → 刷新 → 静态值对拍（复用 PB-3 的对拍口径）；刷新保留数字格式。
- 门禁（可执行）：
  1. Node：上述用例全绿；
  2. e2e 15.7c6 扩导入分支：F1 导入 → 改源 → 点「刷新」→ 静态区值变 → 撤销一步回旧值；
  3. 性能：12 万格源刷新计时（Node + 无头浏览器各一次），数字写进交付报告；
  4. WPS macOS：F5 真实样本组里判为可刷新的表，另存产物打开自动刷新后值对齐（worker 自测留截图）；
  5. 门禁基线不退步。
- 估时 12-18 小时。

### 7.3 PV2-3（P2a）：字段面板 UI + 会话表字段改档（v2 终审 R6-R10）

- 方案：§5.2 全部——抽 `PivotZoneEditor`（DOM 不变）、值字段条目化、`applyCfgToSpec`、面板（非模态浮层，草稿 + 应用）、选中工具条（§5.1-B）。应用通道：校验 → 重算 → 单撤销批次重绘 → 更新 def → dirty（§3.1）。
- 会话表改档的保存路径零改动：`attachCreatedPivots` 按新 spec 写出，`locationRef` 自动按新渲染尺寸（PB-3 §11.1 既有机制）。
- 文件锚点：`PivotModal.tsx`（整文件）、`pivotWizard.ts:21-26`（`PivotCfg`）、`:102-125`（`buildPivotSpec`）、`pivotStore.ts:559-575`（`computeRefreshedPivot`，应用通道的同款结构）、`App.tsx:2695-2698`（轮询）/ `:630-639`（Esc 链）。
- 测试：`test-chart-wizards.ts` 补 `applyCfgToSpec` 与 cfg↔spec 往返用例（含 F3 双值同字段、自定义标题、关总计的导入 spec）。
- 门禁（可执行）：
  1. Node：上述用例全绿，`test-chart-wizards.ts` 167 不退步；
  2. e2e 15.7c7：选中会话表 → 工具条出现 → 打开面板 → 菜单把「季度」加到列 → **画布不变（草稿）** → 点应用 → 静态区变 → 撤销一步回改前 → 重做 → 保存抓下载 → 回读部件字段轴与静态区一致；
  3. e2e 15.7c3（创建弹窗）不动即绿；
  4. WPS macOS：改档保存的产物打开自动刷新后布局与 app 一致（worker 自测）。
- 初稿门禁里的「快速连拖 5 次只产生最后一次结果（settled 探针）」不可执行也无必要，已由第 2 条的「草稿期画布不变」取代。
- 估时 13-18 小时。

### 7.4 PV2-4（P2b）：导入表字段改档写回——摘旧接新（v2 终审 R3-R5、R17）

- 方案：§2.2 / §2.3 / §3.4 全部——def 的 `origin:"imported"` 扩展（`partPath` / `styleTag` / `dataCaption`）、`dropReplacedImportedTables`（不可变 + 预检）、App 四处锚点、`decidePivotPreservation` 的 raw 覆写参数、写出器的样式 / `dataCaption` 透传、`onDrop` 透出、`pivot-list` 去重。
- 文件锚点：见 §3.4；写出器 `xml.ts:59-70`（`PivotWriteOptions`）、`:500`（`dataCaption`）、`:524-526`（`styleXml`）。
- 测试：`test-pivot-create.ts` 新用例——`dropReplacedImportedTables`（摘表后缓存有/无其他引用两种；预检不过不摘；无改档记录时输出与输入逐字段相同；**入参未被修改**）；改档 → 保存 → 输出部件对账（字段轴 / 共享项 / location / 样式 / `dataCaption`）+ `checkPivotPackage` 过；共享缓存样本只改一张、另一张逐字节不变。`test-pivot.ts` 补保存链路场景（T3 变体）。
- 门禁（可执行）：
  1. Node：上述用例全绿；
  2. e2e 15.7c8：导入 F3 → 面板改字段 → 应用 → 另存抓下载 → Python 解包：新部件字段轴 = 静态区、缓存带 `refreshOnLoad="1"`、整包校验过；会话表 + 导入改档表并存（15.7c5 变体）；
  3. 撤销改档后保存 → 出现「定义未写入」提示（不再静默）；
  4. WPS macOS：改档产物打开自动刷新，布局与值与 app 一致（worker 自测）；Excel 归目验。
- 估时 8-12 小时（初稿 10-14 小时里写重写器、处理 records 与单表回退的部分不需要了）。

### 7.5 PV2-5（P3）：页字段筛选生效（v2 终审 R14）

- 方案：`PivotSpec` 加可选 `filterSelections?: Record<string, string | null>`（旧 spec 无该字段 = 全部，向后兼容）；compute 先过滤数据行（`(全部)` = 不过滤；空白标签的匹配规则与轴单元的空白键一致）；render 在表头上方画页字段行（**一行横排：每个页字段占「字段名、当前值」两格**，照 Excel；页字段行与表头之间空一行）；xml 写 `pageField@item`；面板筛选区下拉 + 工具条上的画布基础下拉（§5.4）；§2.1 第 11 条放开。
- **几何范围比初稿小**：页字段行在 `location.ref` 之外，`location` / `firstHeaderRow` / `pivotHeaderRowCount` / `pivotLocationOffsets` / `estimatePivotLayout` 都不动（证据见 §1.4：POI 样本页字段表的 `ref="A3:B6" firstHeaderRow="1"`）。要动的是：带页字段的会话表锚点下移两行（`createPivotTable` 缺省 A1 → 有页字段时 A3，与 Excel 新建透视表的起点一致；改档加上页字段的同样迁移）、清旧区把页字段行一并覆盖、导入表选中项变化时改写 ref 上方那两格。（等价做法：锚点不动，把页字段行并进渲染块、写 XML 时 `location` 从第 3 行起；两种都行，前一种对 `attachCreatedPivots` 零改动。）
- **开工探针（先行，1-2 小时）**：`pageField@item` 的语义（指向 `pivotField/items` 还是共享项下标）与 Excel / WPS 对页字段行的版式，用手写夹具 + 真实产物对拍钉死后再实现。
- 兼容面：带页字段的会话 def 锚点变化，旧会话 def 按「先清更大区域」处理；`test-pivot-create.ts` 里带 `filters` 的用例（全文件约 28 行）同一提交内过一遍，锚点相关的断言同步改，用例语义不放松。
- 门禁（可执行）：
  1. Node：过滤用例（`(全部)` / 单项 / 空白项）；锚点与清旧区用例；`@item` 往返（写 → parse 读回一致）；
  2. e2e 15.7c9：面板选季度 = Q1 → 应用 → 静态区总计 = 151133（G-B 目验清单的预期值 ◐）→ `(全部)` 往返 → 选中页字段值格 → 工具条下拉选 Q1 → 同样的结果 → 另存解包 `pageField … item=`；
  3. WPS macOS：打开产物自动刷新，页字段选中一致、值一致（worker 自测）。
- 估时 11-17 小时（含探针；画布基础下拉约占 2-3 小时）。

### 7.6 PV2-6（P4a）：值显示方式常用档（v2 终审 R11）

- 方案：五档（§4 表）——compute 后处理；render 给显示值配数字格式（`PivotRenderStyle.numFmt` 已预留）；XML 写 `@showDataAs` + `baseField` / `baseItem` + 数据字段的 `numFmtId`；面板值芯片加「值显示方式」子菜单；`importedSpec.ts` 对支持档放宽判定第 1 条。
- **开工探针（先行，1-2 小时）**：WPS / Excel 真做一遍五档，存盘解包——钉 `baseItem` 的特殊值、`numFmtId` 的落点（尤其同一源字段既做求和又做 % 时）、空白格显示规则。
- 测试：五档的纯函数对拍（手算期望矩阵）；XML 属性往返（parse 读回一致）。
- 门禁（可执行）：Node 用例全绿；e2e：值芯片选「总计百分比」→ 静态区出现百分比 → 另存解包 `showDataAs`；WPS macOS：打开刷新后显示一致（worker 自测）。
- 估时 8-12 小时。

### 7.7 PV2-7（P4b）：计算字段（受限求值器）（v2 终审 R12）

- 方案：`calcField.ts` 白名单求值器（四则/括号/数值/字段引用/IF、ROUND、ABS 等 ≤ 10 个白名单函数；中文字段名引用；越界给原因）；spec 描述派生字段，compute 内部求值成虚拟列再走既有聚合；xml 追加 cacheField 并写 `@formula`；面板入口（字段云「+ 计算字段」→ 公式输入 + 实时校验）；`importedSpec.ts` 放宽 `calculatedField`。
- 文件锚点：`model.ts:305-377`（`validatePivotSpec`，列数不变量 :326-331 要给派生字段开口）、`xml.ts:199-207` / `:245-277` / `:396-420` / `:453-473`（按网格表头生成 cacheField 与 pivotField 的四处）。
- 测试：求值器单测（合法/非法/除零/引用缺失/嵌套）；fuzz 一轮非法输入（不抛未捕获异常）；含计算字段的输出过整包校验。
- 门禁（可执行）：Node 用例全绿；e2e：建「销售额 × 0.1」计算字段 → 静态区出现该列 → 另存解包 `formula=`；WPS macOS：打开刷新后逐格一致、非法公式给可读原因（worker 自测）。
- 估时 12-18 小时。

### 7.8 PV2-8（P4c）：数值分组 + 日期分组（可裁剪）（v2 终审 R13）

- 拆三步，闸门在前：
  - **8a 探针闸门（4-6 小时）**：WPS / Excel 真做一次数值分组和日期分组，存盘解包逐属性对照；再手写一份最小分组定义让 Excel / WPS 刷新通过。写不出「不弹修复且结果一致」的最小定义，8b/8c 不做。
  - **8b 数值分组（8-14 小时）**：`grouping.ts` 分箱（纯函数）；compute 支持「有序标签」；xml 写 `fieldGroup/rangePr/groupItems`；model 里分组字段进 spec 的表示。
  - **8c 日期分组（16-26 小时）**：先定「带类型的源网格」通道（§4），再做分档与多层 cacheField。
- **降级路径（预先声明）**：8a 不过，或 8b/8c 三端开验弹「修复」、分组结果不一致且 1 个工作日内定位不到 → 整包摘除，降级「分组表仅透传」（回到既有不支持口径），代码留分支不并。
- 门禁（可执行）：8a 的产物过整包校验并在 WPS macOS 打开不弹修复（worker 自测）；8b/8c：Node 分箱用例 + 解包对账；**Excel 与 app 分组结果对拍**（同一源、同一分组参数，分组标签与聚合值逐格一致，三端开验不弹修复——任务书原话，Excel 部分归目验）。
- 估时 28-46 小时（3-5 天级）。

### 7.9 PV2-9：收口

- `docs/pivot-v2-report.md`（交付报告）、`src/help.ts` 帮助条目更新（含 §10 不支持清单与「刷新会重写透视区」的说明）、README ×2、`docs/DEVELOPMENT.md` 测试清单、守卫基线刷新（独立提交，合入最新 main 之后的干净分支上做）、全量 Node 门禁 + e2e 失败清单比对、目验包（产物 + 清单）。按版本各做一次（0.1.12 后一次，最终一次）。
- 估时 5-8 小时。

---

## 8. 风险表（v2 终审补 11-15，改 2、6、7、10）

| # | 风险 | 信号 | 缓解 | 回退 |
|---|---|---|---|---|
| 1 | **Excel 刷新后与 app 内不一致**（排序口径 `localeCompare` vs Excel、WPS 按源首现序排条目、空白组求和 0 vs 空白、日期显示文本、缺失组合不展开、表头文案语言随界面） | 对拍门禁红 | `refreshOnLoad` 双写 + 文档写明「以 Excel 刷新后排布为准」（v1 既定口径）；对拍差异逐条回 compute 口径；`sharedItems` 按同序写出（§2.3 建议项） | 判定表加严（对应结构进只读清单） |
| 2 | **新接入的改档部件触发 Excel 修复** | 对拍弹修复 | 走 v1 已验证的写出器（零新 XML 逻辑）；样式 / `dataCaption` 带回写；整包 `checkPivotPackage` + 三端开验 | PV2-4 单包摘除，导入表回到只读刷新（PV2-2）口径 |
| 3 | **大表性能**（12 万格刷新的读源与写表） | 探针超 2 秒 | PV2-2 开工探针立预算（量的是 Univer 读写，不是 compute）；分层方案（§7.2）；20 万格拦截沿用 | 回报协调者调预算或加提示 |
| 4 | **`pageField@item` 语义踩坑**（P3） | 对拍选中项错位 | 开工探针钉死语义与页字段行版式；多选编码的表只读（§5.4） | 语义钉死前不写 `@item`（保持「只写不算」） |
| 5 | **与 A/B-b 既有测试兼容**（792 用例、15.7c 系列、守卫、i18n 键对称） | 门禁红 | 新用例独立追加；几何改动（P3 锚点）涉及的旧断言同一提交内同步、语义不放松；守卫基线独立提交 | 每包独立提交可单独回退 |
| 6 | **改档表与 A 保真计划交互**（源表删除后保存） | 保存后透视表不见了却没有说法 | 预检不过就不摘旧表，交给 A 的既有剔除流程（确认框照旧）；测试覆盖 T7/T8 变体 | — |
| 7 | **撤销窗口不一致**（改档后撤销静态写入） | 「定义未写入」提示出现 | 与 B-b 同口径：保存时丢弃定义，但**透出原因**（§3.2）；文档写明 | — |
| 8 | **P3 锚点变化外溢**（带页字段的会话表从 A1 迁到 A3） | `test-pivot-create.ts` / e2e 红 | 独占改动窗口（§6.2）；旧断言同一提交同步；「先清更大区域」兼容旧会话 def | P3 单包回退，页字段回到「只写不算」 |
| 9 | **PV2-8 分组写回被 Excel 拒收** | 对拍弹修复 | 8a 探针闸门先行；真实产物逐属性对照 | 整包摘除降级「仅透传」（§7.8） |
| 10 | **与发版 / 在途 worker 撞车** | — | v0.1.10 已于 2026-12-16 发版（含透视 v1）；main 上是待发的助手本地 API。实施分支均从实施时的 main 新开；`App.tsx` / i18n 冲突面在合并顺序里消化（§6.2） | — |
| 11 | **判定表仍有洞**（真实文件的某个结构没判到，刷新结果与 Excel 不一样） | F5 真实样本组对拍不一致 | 判定表 12 条 + F5 组 + POI 样本进 Node 门禁；新发现的结构先加判定（变只读）再谈支持 | 对应结构进只读清单 |
| 12 | **夹具不代表真实文件** | 手写夹具全绿、真实文件出问题 | F5 真实样本组先行；POI 样本常驻门禁 | — |
| 13 | **保存链路原地改 raw 污染内存状态** | 保存失败后透视状态错乱 | 一律构造新对象（§3.4）；Node 用例断言入参未被修改 | 单包回退 |
| 14 | **刷新 / 改档覆盖静态区的手工格式** | 用户反馈格式丢了 | 纯刷新保留数字格式（§7.2）；帮助写明「刷新会重写透视区」 | — |
| 15 | **选区监听带来卡顿** | 大表上移动选区掉帧 | 并入既有 800ms 轮询或订阅选区落定事件；匹配只做 O(表数) 的跨度判断；sparse 不启用 | 工具条入口回退为只有提示条 + InfoModal |

---

## 9. 版本策略（已裁，§11；v2 终审 R22）

| 版本 | 内容 | 工作量 |
|---|---|---|
| **0.1.12** | PV2-1 ~ PV2-4（P1+P2：应用内刷新 + 字段面板）+ 收口 | 36-52 小时（3.5-5 天级） |
| **0.1.13** | PV2-5（P3 页字段筛选）+ PV2-6（值显示方式）+ 收口 | 19-29 小时（2-3 天级）；PV2-7 若提前完成可搭车 |
| **0.1.14（或按完成节奏）** | PV2-7（计算字段）+ PV2-8（分组）+ 最终收口 | 40-64 小时 |
| 透视图 | 任何版本都不做（§10） | — |

版本号依据：v0.1.10 已于 2026-12-16 发版（含透视 v1）；main 上已并入助手本地 API，对应下一个版本；v2 从 0.1.12 起。PV2-8 过不了探针闸门时整包不做，不影响 0.1.14 的其余内容。

---

## 10. 明确不支持清单（v2.0 交付时写进帮助与文档；v2 终审补「只读」各条）

- **透视图**：明确不做（主人拍板）。导入含透视图的文件沿用 A 的检测与提示（`pivotExtras` 文案），透视图本身不保真承诺。
- 切片器、日程表（沿用 A 的检测 + 明示口径）。
- 计算项（calculated items）。
- 标签筛选、值筛选（字段下拉只做页字段选中，不做「大于/包含」类筛选）、自定义排序——**字段里筛掉过项或改过项序的导入表只读**。
- 多选页字段（`multipleItemSelectionAllowed`）的导入表只读。
- 表格布局 / 大纲布局的创建与静态区重排（只读透传）。
- 内层行字段分列显示（`compact="0"`）的导入表只读。
- 值字段在行轴、或不在列向最内层的导入表只读。
- 多行字段且关闭小计的导入表只读；小计方式不是默认档、各字段小计开关不一致的只读。
- 外部数据源 / 数据模型 / 按表名取源的透视的应用内计算（只读透传）。
- 大文件模式（sparse）下的创建 / 面板 / 刷新（转「汇总表」）。
- 值字段 > 3 个；`product/stdDev/var` 等白名单外聚合。
- 多列字段（≥2）的静态区重排（只读）。
- **字段面板拖放**（v2.0 用点选）；**贴着单元格的页字段 Popover 列表**（v2.0 用工具条上的原生下拉）。

**后续候选**（不在 v2.0，按需另排）：无小计多级行的外层标签行；面板拖放；改档后保持与别的表共享缓存；计算字段落地后把分组/计算字段的判定放宽到「只看轴上字段」；数据字段 `numFmtId` 的带回写与界面映射。

---

## 11. 已裁决策（v2 终审；初稿的「待主人拍板」按协调者授权裁完）

协调者已获主人「直接开工不要问」的授权，按 P1-P4 全做原则裁。第 1-6 项是任务书点名的事项；第 7-12 项超出那份清单，由终审按同一原则自裁——协调者或主人可以推翻，推翻只影响对应包的范围与估时。

| # | 事项 | 裁定 | 说明 | 谁裁的 |
|---|---|---|---|---|
| 1 | P4c（数值 / 日期分组） | **做**，放最后、独立分包、可整体摘除 | 8a 探针闸门不过就整包不做（§7.8） | 协调者授权 |
| 2 | 页字段选择交互 | **面板筛选区下拉必做；画布下拉做基础版**（选中页字段值格 → 工具条上的原生下拉，选择即应用） | 原生下拉够用，不加贴单元格的 Popover 增强 | 协调者授权 |
| 3 | 版本切分 | **P1+P2 → 0.1.12；P3+P4a → 0.1.13；P4b/P4c → 0.1.14 或按完成节奏** | §9 | 协调者授权 |
| 4 | Excel 目验 | **各包完成后统一安排一轮**（同版本连续完成的包可合并成一轮，每轮 30-45 分钟） | 包内自测由 worker 用 WPS macOS 做，不等目验；本机没有 Excel，Excel 只能目验（v1 规划 §1） | 协调者授权 |
| 5 | 改档后保留原 `pivotTableStyleInfo` | **带回写**，并按同一原则扩到 `dataCaption` | §2.3 | 协调者授权 |
| 6 | 12 万格性能预算 | **PV2-2 探针实测后定；超了走分层方案** | 分层方案见 §7.2；纯函数已实测只要几十毫秒 | 协调者授权 |
| 7 | 导入表改档的写回方式 | **摘旧接新**，不做原部件重写 | §2.2（可行性已实跑） | 终审自裁 |
| 8 | 字段面板交互 | **点选，不做拖放** | v1 本来就没有拖放；§5.2 | 终审自裁 |
| 9 | 字段面板的提交方式 | **草稿 + 「应用」**，不落定即改 | §3.1；解决初稿的自相矛盾 | 终审自裁 |
| 10 | 提示条「刷新」的语义 | **全部刷新**，不区分单张 | 单张刷新走选中工具条 / AI 的 `name` 参数 | 终审自裁 |
| 11 | 判定表补边界 | **补六条，宁可只读** | §2.1 第 5-10 条 | 终审自裁 |
| 12 | 撤销后定义丢弃 | **口径不变，但透出原因** | §3.2 | 终审自裁 |

---

## 12. 终审修订记录（初稿 → 定稿）

| # | 位置 | 初稿 | 定稿 | 为什么（证据） |
|---|---|---|---|---|
| R1 | §2.1 | 判定表 6 条（五类 issue + 紧凑 / 小计在上 / 列字段 ≤1 / 页字段 / 源可用） | 补到 12 条：值字段落位、隐藏项与项序、小计方式、小计开关一致性、多级行关小计、内层字段分列 | ✔ 用现有解析器实跑仓内 POI 真实样本：第一张表 `recalc.supported: true`、紧凑、单列字段、`firstHeaderRow: 1`——初稿 6 条全过，判「可刷新」；而它行、列各有一条 `<item h="1">`，app 刷新会多出被筛掉的项，改档保存还会把筛选冲掉 |
| R2 | §2.1 | 「F2（无选中页字段时暂缓）」 | F2 在 P1/P2 可刷新，P3 起可改选 | 与初稿自己的第 5 条矛盾；另注明 PB-2 的 `recalc` 对轴外字段也报（parse.ts:644-658） |
| R3 | §2.2 / §2.3 / §3.3 / §7.4 | 导入表改档 = 原部件重写（参数化导出两个内部组装函数，保存时重写 `__pivotRaw` 里的两部件） | 摘旧接新：摘掉旧表，走 `attachCreatedPivots` | 四个问题：真实缓存带 records（会留下脱节的记录部件，convert.ts:562-565）；共享缓存被改坏；整包自检失败会连累未改的表；生命周期缺口。✔ Node 探针两个场景实跑通过（§2.2） |
| R4 | §1.2 / §3.4 | 保存链路图没写回执条件；插入点「convert.ts:1514 之前」 | 补「回执仅当 `__pivotDefs` 非空」「raw 是同一引用」；给行号级锚点表 | convert.ts:1515-1517、App.tsx:1919-1921 |
| R5 | §1.1 / §2.3 | 「`checkPivotPackage` 七条不变量全部只考接线，自检天然通过」✘ | 不变量 4、5 管 `saveData`/records 配套与 `worksheetSource` 合法性 | packageCheck.ts:189-222 |
| R6 | §1.1 / §5.2 | 「复用四区交互 ~90%」；没提值字段模型 | 补：v1 没有拖放；`PivotCfg.values` 按 field 去重，要先条目化 | PivotModal.tsx:37-61、:181-199、:323；PB-4 §5.5 |
| R7 | §1.1 / §5.1 | 「`sheetSel` / `activeRange` 已在 App 状态里」✘ | App 没有选区变化订阅；给两种接法 | App.tsx:275、:717-729、:2695-2698 |
| R8 | §3.1 / §3.2 | 「落定即改档 + settled 调度（B1 同款、带代际戳）」，§7.3 又写「确认/取消」 | 统一为草稿 + 应用；不移植 B1 | 自相矛盾；B1 是轮询等面板恢复，代码里没有代际戳，也没碰 `agent.ts`（c193e17；assistantApi.ts:76-84） |
| R9 | §5.2 | cfg → spec 的映射只说了字段名 → 下标 | 不走 `buildPivotSpec`，新写 `applyCfgToSpec` | `buildPivotSpec` 把小计/总计写死、标题重生成（pivotWizard.ts:102-125） |
| R10 | §0 / §5.2 / §10 | 「拖/点」「拖放」「连拖 5 次」 | 点选，不做拖放 | 同 R6；合成拖拽在 e2e 里驱动不了（G-B 报告） |
| R11 | §4 / §7.6 | 「XML 只写 `dataField@showDataAs`，风险低」，6-9 小时 | 补数字格式、`baseField` 下标、`baseItem` 特殊值；8-12 小时 | 百分比档不写 `numFmtId` 刷新后显示小数；v1 的数据字段 `pivotField` 不写 `numFmtId`（xml.ts:469）◐ |
| R12 | §4 / §7.7 | 「compute 把计算字段展开成虚拟列」，8-12 小时 | 虚拟列撞校验不变量，要在 spec 与写出器里开口；12-18 小时 | model.ts:326-331（✔ 探针里被这条校验拦过一次）；xml.ts 四处按网格表头生成 |
| R13 | §4 / §7.8 | 分组合包 30-50 小时，「`readPivotSourceGrid` 已有 `dateLike` 启发式」 | 拆 8a 闸门 / 8b 数值 / 8c 日期；日期不能从显示文本反解；compute 要支持有序标签 | 两条读源通道口径不同（pivotStore.ts:391-440 vs :175-197）；compute 只会标签升序（:158-181） |
| R14 | §0 #5 / §5.4 / §7.5 | 「location 要覆盖页字段行、`firstHeaderRow` 偏移变化，model/compute/render/xml 四处联动」「每字段一行」 | 页字段行在 ref 之外、一行横排；`location` 与表头行数不动；补多选编码与 `@item` 间接层 | ✔ POI 样本：A1=字段名、B1=当前值，`ref="A3:B6" firstHeaderRow="1"`；WPS 实测同款版式 |
| R15 | §1.4 / §7.2 | 「F1-F4 可复用，F5 未产出」 | 现有夹具全是手写最小夹具；F5 真实样本组提前到 PV2-2 开工 | make-pivot-fixtures.ts:16；POI 样本解包对照（§1.4） |
| R16 | §1.3 | `test-regress-assistant.ts` 264/0 | 269/0；补夹具先行一行 | ✔ 终审实跑；未生成夹具时 `test-pivot-create.ts` 是 394/1 |
| R17 | §3.2 | 定义丢弃「静默丢弃 + 保存报告」 | 透出原因 | `onDrop` 早就有但没接（pivotStore.ts:244-247、convert.ts:1516） |
| R18 | §7.2 | 没提数字格式 | 纯刷新保留数据列数字格式 | v1 渲染不继承数字格式（PB-3 §10.6） |
| R19 | §5.1 / §7.1 | 提示条「刷新」没说语义与覆盖面 | 全部刷新；只有会话表的文档要等 PV2-3 才有入口 | 提示条只在带导入透视表时出现（App.tsx:4206） |
| R20 | §7.2 | 「超预算先优化 compute 的键拼接」 | 纯函数不是瓶颈；量 Univer 读写；分层方案 | ✔ Node 实测：12 万格 34-54 毫秒 |
| R21 | §1.3 | 「新中文文案只增不改」 | 给四处语义已变的文案开口 | 这四处不改就是错的（zh-CN.ts:2345、:2329；tasks.ts:36） |
| R22 | §0 / §6 / §9 | 合计 87-133 小时 | 100-153 小时；版本号依据补齐 | 各包范围按上面各条重估 |
| R23 | §7.2 | 没提 AI 口径 | `pivot-refresh` 描述与 `pivot-list` 的 `recalc` 同步转换器口径 | toolRunner.ts:969、:973-982；tasks.ts:36 |

**终审实跑清单**（全部不改仓内文件）：Node 门禁 15 套 + `tsc --noEmit`（§1.3 的数字）；现有解析器读 POI 样本（R1）；摘旧接新两场景（R3）；纯函数计时（R20）。未做：e2e、浏览器内探针、三端开验——分别归各包门禁。

---

*终审定稿：glm-5.4，2026-12-17。*
