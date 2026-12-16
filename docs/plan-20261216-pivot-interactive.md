# SheetPi 透视表 v2 交互升级实施规划（应用内刷新 / 字段面板 / 页字段筛选 / P4 深水区）

> **输入**：主人目验后拍板 P1-P4 全做、透视图不做（背景与范围见任务书）。
> 本文回答六个硬问题：①导入透视表的刷新/字段重排怎么落地；②写回时机与一致性（顺序、撤销、保存链路）；
> ③分组/值显示方式/计算字段的「应用内可计算 / 仅透传 / 明确不做」分级；④UI 方案与 PivotModal 复用；
> ⑤任务分包（每包独立可验收）；⑥风险表。另给版本策略建议（主人拍板节奏）。
>
> **行号基准**：main `6ba9273`（本分支 `hz915/pivot-v2-plan` 的切出点，与 main tip 一致）。
> 核验标记沿用 v1 规划口径：✔ 实跑过 ｜ ◐ 读码或读包得出、没有实跑 ｜ ✘ 核验不成立。
> 本文只做规划：不改产品代码、不开 dev server、不跑 e2e。测试与夹具数据全部为自造通用假数据，无真实业务数据。
> 估算口径：执行者是 AI worker，全文只用小时级 / 天级，10 小时 ≈ 1 天。
>
> **必读输入**（本文的事实来源）：`docs/plan-20261215-pivot.md`（v1 规划）、`docs/pivot-b-report.md`（PB-3 契约 + PB-3×PB-2 集成）、
> `docs/pivot-b-pb2-report.md`（PB-2 解析器契约）、`docs/pivot-pb7-report.md`（端到端与门禁基线）；
> `src/pivot/{parse,model,xml,compute,render,pivotStore,preserve,wiring,packageCheck}.ts`、
> `src/modals/{PivotModal,PivotInfoModal}.tsx`、`src/features/pivotWizard.ts`、
> `src/convert.ts`（`snapshotToXlsx` 的透视段）、`src/App.tsx`（提示条 / 工具栏 / 保存收尾段）、
> `scripts/test-pivot-create.ts`。

---

## 0. 结论速览

**四点升级一句话**：

| 升级点 | 一句话 | 落点 |
|---|---|---|
| P1 应用内刷新 | 提示条加「刷新」；会话表走既有 `refreshPivot`，导入表用 PB-2 解析结构重算静态区（带分组/计算字段等给原因） | PV2-1、PV2-2 |
| P2 字段面板 | 选中透视表浮现字段面板（复用 PivotModal 四区交互）；拖/点字段改角色 → 重算重绘静态区 → 保存时同步写回真透视表定义（会话表改 spec、导入表重写部件） | PV2-3、PV2-4 |
| P3 页字段筛选 | compute/render 支持页字段过滤与页字段行；面板与画布选择 → 重算；XML 写回 `pageField@item` | PV2-5 |
| P4 深水区 | 值显示方式、计算字段、数值/日期分组逐项给「可计算」结论（见下表），计算项等明确不做 | PV2-6 ~ PV2-8 |
| 透视图 | **明确不做**（§10 不支持清单；检测与提示沿用 A 的 `extras` 口径） | — |

**P4 分级结论（三选一，理由见 §4）**：

| 项 | v2.0 结论 | 一句话理由 |
|---|---|---|
| 值显示方式（% 总计 / % 行 / % 列 / 差异 / 差异百分比，常用档） | **应用内可计算**（PV2-6） | compute 是对已算结果的纯后处理；XML 只写 `dataField@showDataAs` 属性，v1 已写 `baseField/baseItem`，parse 已解析；Excel 兼容风险低 |
| 计算字段（白名单求值器） | **应用内可计算**（PV2-7） | `cacheField@formula` 写回只是属性；难在求值——受限小求值器逐行算出虚拟列再聚合（Excel 语义），越界函数给原因 |
| 数值分组 + 日期分组 | **应用内可计算，但放最后、独立分包、可整体摘除**（PV2-8） | `fieldGroup/rangePr/groupItems` 是 v2 唯一的新 XML 机制，Excel 校验最严（写错弹修复）；对拍门禁不过就降级「仅透传」 |
| 计算项（calculated items） | **明确不做** | 行项级公式，OOXML 复杂、使用率低 |
| 标签/值筛选、自定义排序、表格/大纲布局创建 | **明确不做**（v1 边界不变） | — |

**分包总表**（详设见 §6/§7）：

| 包 | 属性 | 一句话范围 | 估时 | 依赖 |
|---|---|---|---|---|
| PV2-1 | P1a | 提示条「刷新」按钮 + 会话表刷新接 UI | 3-4 小时 | — |
| PV2-2 | P1b | 导入表应用内刷新：`ParsedPivot → PivotSpec` 转换器 + `refreshPivot` 导入分支 | 8-12 小时 | PV2-1 |
| PV2-3 | P2a | 字段面板 UI（PivotZoneEditor 抽取）+ 会话表字段改档 | 10-14 小时 | PV2-1；与 PV2-2 可并行 |
| PV2-4 | P2b | 导入表字段改档写回：保存时 `rewriteImportedPivotParts` 重写部件 | 10-14 小时 | PV2-2、PV2-3 |
| PV2-5 | P3 | 页字段筛选生效（compute 过滤 / 页字段行 / `@item` 写回 / 下拉 UI） | 8-12 小时 | PV2-3（UI）、PV2-4（写回通道） |
| PV2-6 | P4a | 值显示方式常用档 | 6-9 小时 | PV2-4（建议；核心可提前） |
| PV2-7 | P4b | 计算字段（受限求值器） | 8-12 小时 | PV2-4（建议；核心可提前） |
| PV2-8 | P4c | 数值分组 + 日期分组（fieldGroup 写回，可裁剪） | 3-5 天级 | PV2-4 + 三端对拍通道 |
| PV2-9 | 收口 | 文档 / 帮助 / 不支持清单 / 全量回归 / 目验包 | 4-6 小时 | 全部 |

P1+P2 合计 31-44 小时（3-5 天级），P3-P7 合计 40-59 小时，P4c 30-50 小时；全量 101-153 小时（10-15 天级）。

**版本策略建议**（§9 细说）：P1+P2 赶 0.1.12；P3 与 P4a（值显示方式）候选 0.1.13；P4b/P4c 按分包节奏。仅建议，主人拍板。

**七个关键判断**：

1. **导入表的两条写回路径都落在既有架构上，不新增保存分支。** 会话表走 `attachCreatedPivots`（现状不动）；导入表走「编辑时只改静态区 + 登记改档记录，保存时在 `reattachPivotParts` 之前重写 `__pivotRaw` 里的部件文本」（§3.1）。编辑时刻不碰 XML，撤销窗口天然闭环。
2. **「能不能转」可以机械化判定。** PB-2 的 `recalc.supported` 五类判定 + 四条新边界（紧凑布局、小计在上、列字段 ≤ 1、页字段无选中/无页行）全过 → 可刷新可改档；任一不过 → 只读 + 用户可读原因（沿用 `refreshPivot` 的 `unsupported` 口径）（§2.1）。
3. **P4 四项全部能到「应用内可计算」，但风险分布极不均匀。** 值显示方式与计算字段的 XML 侧只是属性写回（v1 已有字段），风险在求值口径；分组是唯一的新 XML 部件机制，风险集中在「Excel 校验」，所以独立分包、放最后、门禁不过整体摘除降级透传（§4）。
4. **UI 复用是抽组件，不是复制弹窗。** 把 PivotModal 的四区交互抽成 `PivotZoneEditor`，创建弹窗与字段面板共用；入口是「选中透视表浮现工具条」+ 提示条「刷新」按钮 + InfoModal 卡片按钮（§5）。
5. **页字段（P3）是 v1 交付面的第一次几何改动**（`location` 要覆盖页字段行、`firstHeaderRow` 偏移变化），必须 `model/compute/render/xml` 四处联动并全量回归——v1 的 792 项 `test-pivot-create.ts` 用例和 15.7c 系列 e2e 是安全网（§7.5）。
6. **sparse 大文件模式全程不参与**：无 `cellData` 无 `__pivotRaw`，没有可算的东西；沿用「转汇总表」口径，面板/刷新入口直接不出现（§5.3）。
7. **性能预算先立探针再立承诺**：12 万格源重算目标 ≤ 2 秒（PV2-2 开工实测），20 万格拦截沿用；重算按 settled 一次执行（B1 同款机制，§3.2）。

---

## 1. 现状盘点（v1 交付后的地基）

### 1.1 模块与职责（v1 交付时的形状，行号在 main `6ba9273`）

| 模块 | 职责 | 与 v2 相关的关键约束 |
|---|---|---|
| `src/pivot/model.ts` | `PivotSpec` / `PivotGrid` / 校验 / A1 工具 / `defaultValueCaption` | `filters: string[]`（只有字段名，没有选中项）；`layout` 只有 `"compact"`；`validatePivotSpec` 要求值字段 1-3 个、caption 非空 |
| `src/pivot/compute.ts` | `computePivot` 聚合引擎 + `pivotValueFieldCapabilities` 能力校验 | **`spec.filters` 完全被忽略**（PB-3 报告 §4「v1 compute 不按页字段筛选」）；标签升序；小计落在分组标签行（只支持小计在上方） |
| `src/pivot/render.ts` | `renderPivot` 紧凑布局静态渲染 + `renderPivotFromGrid` + 表头指纹 | 页字段行不画（已知限制 §10.3）；多列字段用 `" / "` 连一行（§10.4 降级）；`PIVOT_INDENT_PX=12`；小计只有上方一种 |
| `src/pivot/xml.ts` | `buildPivotParts` / `attachPivotPackage`（新增一张表 + 六处接线）/ `estimatePivotLayout` | `pageField` 不写 `@item`（无选中概念）；`pivotTableStyleInfo` 固定写 `PivotStyleLight16`；内部 `pivotTableDefinitionXml` 未导出 |
| `src/pivot/parse.ts` | A 的轻量解析 + PB-2 结构解析（`ParsedPivot`、`PivotRecalcSupport`） | **不解析 `pageField@item`**（选中项拿不到）；**不解析 `pivotTableStyleInfo`**（样式名拿不到）；`recalc` 五类 issue：groupedField / showDataAs / calculatedField / unsupportedAggregation / externalSource |
| `src/pivot/pivotStore.ts` | 会话记录（按 unit id）、`attachCreatedPivots`（保存时写新表）、`createPivotTable` / `refreshPivot` / `writePivotRenderToSheet` | `refreshPivot` 对导入表一律 `unsupported-imported`（`pivotStore.ts:625-723`）；`writePivotRenderToSheet` 支持 `clearRows/clearCols` 先清旧区；会话 def 带 `header` 指纹 + `rows/cols` 旧尺寸 |
| `src/pivot/preserve.ts` | A 的保真计划（`planPivotPreservation` / `decidePivotPreservation` / `patchPivotRaw`） | 编辑保存强制 `refreshOnLoad=1`（`PIVOT_PRESERVE_ON_EDIT`）；源表丢失走「id 跟随 → 指纹重定位 → 剔除」 |
| `src/pivot/packageCheck.ts` | 整包七条不变量校验 | 只管接线，不管内容语义；重写部件后必须复跑 |
| `src/pivot/wiring.ts` | 六处接线公共模块 | A 回注与 B-b 写出共用 |
| `src/modals/PivotModal.tsx` + `src/features/pivotWizard.ts` | 四区创建弹窗 + 向导 | `PivotCfg` 用**字段下标**（`pivotFieldsState` 序）；`PIVOT_MAX_SOURCE_CELLS=200000`；菜单是 modal-mask 兄弟节点（portal 冒泡坑，PB-4 §5.1） |
| `src/modals/PivotInfoModal.tsx` | 只读结构视图（PB-2） | 逐张卡片：四区 / 布局 / 总计 / recalc 原因 |
| `src/App.tsx` | 提示条（:4206-4214，「查看」:1802-1810）、工具栏按钮（:4276）、保存收尾（`applyPivotSaveResult` :1774、`applyCreatedPivotSaveResult` :1812）、快照注入 `__pivotDefs`（:1272-1275） | 提示条**关闭按钮必须保持 DOM 第一位**（e2e 15.7c 依赖，PB-2 §5） |

### 1.2 保存链路现状（`src/convert.ts:1514-1526`）

```
snapshotToXlsx(snapshot)
  ├─ reattachPivotParts(snapshot, withCharts)      # A：按保真计划回注导入部件（原样/补丁/剔除）
  ├─ attachCreatedPivots(snapshot, …)              # B-b：把 __pivotDefs 写成新部件（表头指纹校验 → 抽网格
  │                                                #     → attachPivotPackage（locationRef=渲染尺寸）→ checkPivotPackage）
  └─ 从最终输出重新 detectPivotTables + extractPivotParts → setPivotSaveOutput（回执）
```

保存成功后 `App.tsx` 的 `applyCreatedPivotSaveResult` 清会话记录、采纳输出 `__pivotRaw`；`applyPivotSaveResult` 按 `patchPivotRaw` 收缩内存状态。**这个「保存后回到导入口径」的闭环是 v2 的地基：任何编辑后的表，保存一次就变成普通导入表。**

### 1.3 既有口径清单（v2 必须沿用或显式改写的）

| 口径 | 现状 | v2 处置 |
|---|---|---|
| 导入表刷新 | `refreshPivot` 返回 `unsupported-imported`；i18n `pivot.refresh.unsupportedImported` 文案还写着「PB-2 尚未提供解析」（`zh-CN.ts:2345`） | **文案已过时**，PV2-2 改写为真实原因（转换判定失败的具体条目） |
| 页字段 | 只写不算：`filters` 进 `spec` 和 XML `pageFields`，compute/render 不管 | P3 起生效；面板的「筛选字段暂不参与计算」角标（PB-4 §5.3）随之摘除 |
| 撤销联动 | 定义不进撤销栈；保存时表头指纹校验静默丢弃（`hostMatchesPivotHeader`，B-b 报告 §7） | v2 全部沿用；导入表改档记录同样用指纹兜底（§3.2） |
| 值字段 ≤ 3、非数值列仅计数、20 万格源上限 | `validatePivotSpec` / `pivotValueFieldCapabilities` / `PIVOT_MAX_SOURCE_CELLS` | 沿用；字段面板与 AI 同口径拦截 |
| sparse 大文件模式 | 创建转「汇总表」（`pivot.sparseFallback`）；提示条只有数量、「查看」空态 | v2 全程不参与（§5.3） |
| 功能开关 | 复用 `summary` 开关，不新增 | v2 不新增开关（理由同 v1 规划 §5.2.4） |
| i18n | 新键进 `pivot` 单块，zh/en 同步（tsc 键对称兜底） | 沿用 |
| 提示词守卫 | 新中文文案只增不改；改基线走 `--update-baseline` 独立提交（v1 规划 §8.5） | 沿用；v2 会新增文案（按钮 / 原因），预计要刷一次基线 |
| e2e | 透视段 15.7c / c2 / c3 / c4 / c5；全量基线 422 ok / 11 FAIL（尾段既有抖动，PB-7 §3） | v2 新段接在 15.7c5 之后；比较失败清单不比较通过数 |
| Node 门禁基线 | `test-pivot-create.ts` 792/0、`test-pivot.ts` 61/0、`test-pivot-package.ts` 57/0、`test-pivot-getpivotdata.ts` 49/0、`test-chart-wizards.ts` 167/0、`test-regress-assistant.ts` 264/0、`test-confirm-undo.ts` 61、`test-regressions.ts` 121、`test-i18n.ts` 22、提示词守卫 8（PB-7 §3 ✔ 实跑） | 每包不退步 |
| B1 settled/排队（assistant-api） | `settled: historyReady && !convSwitching` + 桥发消息前 `waitForSettled`（12s 上限，超时按旧路径放行不挂死）（`docs/verify-20261216-assistant-api.md` §9.2） | 机制思路移植到字段面板重算调度（§3.2）：等落定再算、带代际戳、超时放行 |

### 1.4 夹具现状

V 阶段夹具 F1-F4 可复用（F5 真实 WPS 底本未产出）；v2 需要新增：F6（带页字段**选中项**的透视表，验 `@item` 语义）、F7（带分组/计算字段/值显示方式的「不可转换」样本，PB-2 已有最小 XML 构造模式可扩）、F8（非紧凑布局：outline / tabular 样本）。生成器 `scripts/make-pivot-fixtures.ts` 扩展，产物仍写 `public/test-assets/pivot/`（生成物不入库）。

---

## 2. 硬问题一：导入透视表的刷新与字段重排怎么落地

### 2.1 转换覆盖面：`ParsedPivot → PivotSpec` 的判定表

PB-2 报告 §7 已经给了「PB-3 消费 `ParsedPivot`」的约定；v2 把它落成一个纯函数转换器（建议落点 `src/pivot/importedSpec.ts` 新模块，parse.ts 不再膨胀），输入 `ParsedPivot` + 源网格可用性，输出 `{ spec } | { unsupported: reason[] }`：

| # | 判定 | 数据来源 | 不满足时 |
|---|---|---|---|
| 1 | `recalc.supported`（无分组字段、无计算字段、无 `showDataAs≠normal`、聚合 ∈ sum/count/avg/max/min、有 `worksheetSource`） | PB-2 `PivotRecalcSupport` 五类 issue（`parse.ts:459-464`） | 只读 + 原因（沿用五类 issue 的既有文案键） |
| 2 | 紧凑布局：`layoutFlags.compact && layoutFlags.compactData` | PB-2 `PivotLayoutFlags` | 只读 + 新原因「非紧凑布局不做应用内重排」（Excel 刷新后是它自己的布局，app 重排成紧凑必然不一致） |
| 3 | 小计在上方：`rowSubtotalTop && colSubtotalTop` | PB-2 同名字段 | 只读 + 「小计在下方暂不支持」（render 只有上方一种；放开了也只是显示口径问题，留 P4 后评估） |
| 4 | 列字段 ≤ 1：`cols.length ≤ 1` | PB-2 `cols` | 只读 + 「多列字段的静态排布暂不支持」（render §10.4 是 `" / "` 连接的降级渲染） |
| 5 | 页字段无选中项且 ref 不含页字段行：`filters` 为空，或（P3 后）有选中项；且 `locationOffsets.firstHeaderRow ≤ 1`（F1/F2/F3 形态） | `filters` + `locationOffsets`；`@item` 解析是 PV2-2 顺手补的（parse.ts 现状拿不到选中项） | P1/P2 阶段只读 + 「页字段筛选随 P3 开放」；P3 落地后放开（含重选）。`firstHeaderRow > 1` 说明 `location.ref` 里有页字段行，P1 整区重绘会抹掉它，同样等 P3 画页行后放开 |
| 6 | 值字段 1-3 个、caption 缺失用 `defaultValueCaption` 补、字段名全部能在源表头找到 | `validatePivotSpec` + `pivotValueFieldCapabilities` | 只读或改档时 UI 拦截（与创建向导同口径） |

**满足 1-6 = 可刷新**（改源数据后重算静态区）。**改档（字段重排）**在可刷新之上追加：目标结构仍满足 2-6（面板 UI 在拖放时就拦，不等到确认）。带分组/计算字段的表走既有口径：不支持、给原因（`PivotRecalcIssue` → `pivot.info.reason.*` 文案已有）。

覆盖面小结（对照任务书的硬问题）：F1/F2（无选中页字段时暂缓）/F3、以及 Excel/WPS 新建的紧凑布局单列字段透视表——**可刷新可改档**；带分组、计算字段、值显示方式（P4a 落地前）、`product/stdDev` 等聚合、外部数据源、大纲/表格布局、小计在下、多列字段——**只读 + 逐条原因**；透视图/切片器宿主不受影响（它们不是 pivotTable 部件）。

### 2.2 两条写回路径（会话表 vs 导入表）

| | 会话创建的透视表 | 导入的透视表（改档/刷新后） |
|---|---|---|
| 权威状态 | 会话记录 `PivotSessionDef.spec`（`pivotStore.ts`） | 新增「导入表改档记录」：`origin:"imported"` 的 def 扩展（`partPath` / `cacheId` / `styleName` / 原布局标志），仍在 `defsByUnit` 里，随 `__pivotDefs` 走快照与会话恢复 |
| 编辑时刻 | 改 `spec` → 重算重绘静态区 | 同样只改静态区 + 登记记录；**`__pivotRaw` 保持原样**（不碰 XML） |
| 保存时刻 | `attachCreatedPivots` 按会话 spec 写新部件（现状不动） | 新增 `rewriteImportedPivotParts(snapshot)`：在 `reattachPivotParts` **之前**把改档表的两个部件文本重写进 `snapshot.__pivotRaw.parts`，之后 A 的回注把它们当普通部件原样搬回 |
| 撤销兜底 | 表头指纹校验（现状） | 同款指纹校验：保存时静态区与改档后渲染不一致（用户撤销了）→ 跳过重写、丢弃记录、计入保存报告 |

### 2.3 重写的 XML 怎么过 packageCheck 与 Excel 刷新一致性

**重写器**（PV2-4，建议落点 `src/pivot/xml.ts` 新导出 `buildPivotTableDefinitionFor` / `buildCacheDefinitionFor`，即把现有内部函数 `pivotTableDefinitionXml` / `cacheDefinitionXml` 的参数化版本导出，组装逻辑零复制）：

- **不变的东西**：部件路径（`xl/pivotTables/pivotTableN.xml`、`xl/pivotCache/pivotCacheDefinitionM.xml`）、pivotTable 的 rels（指向缓存的关系）、`cacheId`、sheet rels / `<pivotTableParts>` / Content_Types Override 接线、workbook `<pivotCaches>` 条目。`checkPivotPackage` 的七条不变量全部只考接线——路径与关系不动，自检天然通过。
- **重写的东西**：`pivotTableDefinition` 全量重建（字段轴、`rowFields/colFields/pageFields/dataFields`、`location` 按新渲染尺寸重算 `ref + firstHeaderRow/firstDataRow/firstDataCol`）；`cacheDefinition` 在**轴字段集合变化**时重扫 `sharedItems`（`scanColumn` 逻辑复用，五类分支已被 v1 的类型矩阵单测验证），未上轴的字段保持 excelize 同款空白占位；`worksheetSource` **从现部件读回** `sheet/ref` 再写入（保住 A 的改名/重定位补丁，不丢）。
- **保真的细节**：`pivotTableStyleInfo` 从现部件解析带回写（v1 固定写 `PivotStyleLight16`，用户在 Excel 里改过的样式不能被重排冲掉）——PV2-4 给 parse 补 `styleInfo` 解析（小改）。值字段 caption、`dataCaption`、根布局属性沿用 v1 写法（Excel 紧凑样本属性集）。
- **Excel 刷新一致性**：前提是静态区与 XML 描述同一布局（紧凑、同 `location`、同字段序），Excel 打开刷新后值与 app 内一致——这正是 PB-7 的 G-B 门禁逻辑，v2 用新夹具（改档后的 F3 变体）走同一流程对拍（§7.4 门禁）。
- **兜底**：重写后复跑 `checkPivotPackage`（保存链路已有）；自检不过 → 该表回退为只读（丢弃改档记录），不产出会让 Excel 弹修复的文件（A 的既定原则）。

---

## 3. 硬问题二：写回时机与一致性

### 3.1 编辑时刻做什么、保存时刻做什么

| 时刻 | 动作 | 改什么 |
|---|---|---|
| 字段面板确认（拖放/点选落定） | ① cfg → spec，`validatePivotSpec` + 能力校验；② `computePivot` + `renderPivot`（纯函数）；③ **一个撤销批次**：`clearRows/Cols` 清旧区 → `writePivotRenderToSheet` 写新区 → 列宽；④ 更新会话记录（会话表改 spec，导入表登记改档记录）；⑤ 标 dirty | 只改 Univer 文档 + 内存记录；**不碰 XML、不碰 `__pivotRaw`** |
| 页字段重选（P3） | 同上通道；compute 按 `filterSelections` 过滤 | 同上 |
| 手动点「刷新」（P1） | 会话表/可转换导入表：重读源网格 → 重算 → 同款重绘；更新指纹 | 不碰 XML（`refreshOnLoad` 由 A 在保存时统一打） |
| 保存（`snapshotToXlsx`） | ① **新增** `rewriteImportedPivotParts(snapshot)`（有改档记录时重写 `__pivotRaw` 部件 + 指纹校验）；② `reattachPivotParts`（A 照旧）；③ `attachCreatedPivots`（B-b 照旧）；④ 自检 + 回执 | XML 只在这里写 |

保存链路的顺序保证一致性：改档记录在校验失败（指纹不符、源表没了）时降级为「剔除并报告」，不会出现「静态区是新的、部件是旧的」的文件；输出回执被 App 采纳后，改档表自然回到「导入表」状态（§1.2 的闭环）。

### 3.2 撤销口径与 settled/排队

- **静态区重绘 = 一个撤销批次**（`beginSheetpiUndoGroup`，B-b 既有口径）：一次字段改动撤销一步；连续改多次各自成批。
- **定义不进撤销栈**（同图表口径）：撤销静态写入后，定义靠保存时的**指纹校验**静默丢弃——会话表是现状，导入表改档记录沿用同款校验（§2.2）。
- **settled/排队**（沿用 assistant-api B1 修复确立的机制思路）：字段面板的每次交互只更新 pending cfg；重算调度器等 settled（面板无在途交互、无在途重算）后取**最新** cfg 一次执行；调度带代际戳，旧代次的计算结果直接作废；等待设上限，超时按当前 cfg 放行（不挂 UI）。快速连拖字段时，中间态永不落画布。
- 保存走的是快照（`getSnapshot` 注入 `__pivotDefs`），不存在「保存抓到半次编辑」：settled 没落定的编辑要么整体在、要么整体不在。

### 3.3 `attachCreatedPivots` vs 原部件替换的分工（任务书原话的回答）

- **会话创建的** → `attachCreatedPivots`：新增部件 + 六处接线（现状不动，v2 只是把面板改档后的 spec 流进去）。
- **导入的** → **原部件替换**：`rewriteImportedPivotParts` 只重写部件文本，路径/关系/编号全不动。分工的分界是「这个表的部件是不是我创建的」，由改档记录的 `origin` 决定；两个函数都跑 `checkPivotPackage` 兜底。

---

## 4. 硬问题三：P4 分级结论（三选一 + 理由）

| 项 | 结论 | 应用内计算 | XML 写回 | Excel 兼容风险 | 估时 |
|---|---|---|---|---|---|
| 值显示方式（`percentOfTotal` / `percentOfRow` / `percentOfCol` / `difference` / `percentDifference`，base 限定总计/首项/上一项/指定项） | **v2.0 应用内可计算（PV2-6）** | compute 对已算好的行列值做后处理（纯函数，改动小；显示值变、聚合值不变） | `dataField@showDataAs` + `baseField/baseItem`——v1 已写后两个属性、parse 已解析 `showDataAs`，只补属性取值 | **低**：属性写回，无新部件；风险在口径对拍（% 行/列的分母语义、空白格显示 0 还是空） | 6-9 小时 |
| 计算字段（`cacheField@formula`） | **v2.0 应用内可计算（PV2-7，受限求值器）** | 白名单小求值器（四则、括号、数值、字段引用、IF/ROUND/ABS/…白名单函数），**逐行求值成虚拟列再聚合**（Excel 语义：计算字段先逐行后聚合）；越界语法/函数明确拒绝并给原因 | `cacheField@formula` 属性 + 该字段 `sharedItems` 给空白占位（计算字段无源值可扫）——属性写回，无新机制 | **中**：求值语义与 Excel 对拍（中文字段名引用、除零/空值行为）；公式解析器要 fuzz 一轮非法输入 | 8-12 小时 |
| 数值分组（`rangePr startNum/endNum/groupInterval`） | **v2.0 应用内可计算（PV2-8，与日期分组同包；可整体摘除）** | 按 interval 分箱，箱标签与 Excel 对齐（如 `(0,10]` 的写法对拍后定） | **`fieldGroup` / `rangePr` / `groupItems` 全新部件机制**：源字段带 `fieldGroup`、新增分组字段（cacheField 追加 + `groupItems` 共享项）；Excel 对这部分校验最严，写错弹修复 | **高**：v2 唯一的新 XML 机制。缓解：独立分包放最后；F7/F8 夹具 + Excel 产物对拍；门禁不过 → 整包摘除、降级「仅透传」（回到分组表不支持重算的既有口径） | 30-50 小时（3-5 天级，含对拍） |
| 日期分组（`groupBy days/months/quarters/years`） | **v2.0 应用内可计算（PV2-8 同包；条件：源列可解析为日期）** | 最大坑是 SheetPi 日期常为显示文本（`readPivotSourceGrid` 已有 `dateLike` 启发式）——分组前要解析成日期；解析不了的列降级给原因 | 与数值分组共用 `fieldGroup` 写出器 | 同上，另加分组标签格式对拍（「Q1」/「1月」的写法） | （含在 PV2-8） |
| 计算项（calculated items） | **明确不做** | — | — | 行项级公式（`calculatedItems`），OOXML 与语义都复杂，使用率低 | — |
| 标签筛选 / 值筛选、自定义排序、表格/大纲布局创建、透视图、切片器、日程表、外部数据源应用内计算 | **明确不做**（§10） | — | — | v1 边界不变；透视图是主人拍板的不做项 | — |

联动效应：PV2-6 落地后，§2.1 判定表第 1 条相应放宽——导入表带「支持档 `showDataAs`」的也能刷新（`PivotRecalcIssue.showDataAs` 只对不支持档报）；PV2-7/8 同理收窄 `calculatedField` / `groupedField` 的报因范围。

---

## 5. 硬问题四：UI 方案

（本节为第二批交付内容：入口 / 复用 / sparse 行为，见下方占位——随 §6-§11 一并补齐。）

## 6. 分包总表与依赖

（待补。）

## 7. 各包详设

（待补。）

## 8. 风险表

（待补。）

## 9. 版本策略建议

（待补。）

## 10. 明确不支持清单

（待补。）

## 11. 待主人拍板

（待补。）
