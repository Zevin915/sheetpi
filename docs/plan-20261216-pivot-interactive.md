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

P1+P2（PV2-1~4）合计 31-44 小时（3-5 天级）；P3+P4a/b（PV2-5~7）合计 22-33 小时；P4c 30-50 小时；收口 4-6 小时。全量 87-133 小时（9-13 天级）；不含 P4c 为 57-83 小时（6-8 天级）。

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

### 5.1 入口（三层，按包落地）

| 入口 | 形态 | 落点 |
|---|---|---|
| A：提示条「刷新」 | 现有 `.pivot-notice`（`App.tsx:4206-4214`）在「查看」旁加「刷新」按钮；**关闭按钮保持 DOM 第一位**（e2e 15.7c 依赖） | PV2-1 |
| B：选中浮现工具条 | 选区/活动格落在某张透视表的 `location` 跨度内（host 表匹配 + A1 跨度判定）→ 画布上方浮现「透视表分析」条：`刷新｜字段面板｜信息`。数据源是「透视注册表」= 会话 defs（`getPivotDefs`）+ 导入表（`parsePivotsFromSnapshot`），选区变化时匹配（`sheetSel` / `activeRange` 已在 App 状态里） | PV2-3 |
| C：InfoModal 卡片按钮 | `PivotInfoModal` 每张卡片按该表能力显示「刷新」（可转换时）/「编辑字段」（可改档时），点开复用面板 | PV2-3（面板接上后） |

工具条只在「该表可转换」时给编辑入口；不可转换的表给「信息」（只读视图）+ 原因。选中判定纯前端内存操作，无性能问题。

### 5.2 与 PivotModal 的复用程度

- **抽共享组件 `PivotZoneEditor`**（PV2-3）：把 `PivotModal.tsx` 的四区投放、字段云、私有 FieldMenu（角色/聚合/清除）、聚合下拉、能力警示条、（可选）实时预览抽成受控组件，props：`fields[]`、`fieldTypes[]`、`grid`、`cfg`、`onChange(cfg)`、`showPreview`。创建弹窗（`PivotModal`）与字段面板都渲染它——四区交互 ~90% 复用，创建弹窗保留「源选区读取 + 新表命名 + 确认创建」，字段面板新增「初始 spec → cfg 反解 + 确认改档」。
- **cfg ↔ spec 映射**：创建向导用字段下标（`PivotCfg`），面板以「源表头字段名」为准——反解时用源网格首行建 `字段名 → 下标` 表；找不到的字段（源表头变了）直接判不可改档并给原因（与 §2.1 第 6 条一致）。
- **预览**：字段面板默认关预览（改档马上落画布，预览冗余）；`showPreview` 打开时走 `renderPivotFromGrid`（与创建同源）。
- 已知坑沿用 PB-4 报告 §5：菜单是 modal-mask 兄弟节点；`buildPivotSpec` 的 host 占位必须非空。

### 5.3 大文件模式（sparse）下的行为

沿用「转汇总表」口径，**v2 全程不参与 sparse**：无 `cellData`（没有可重算的源）、无 `__pivotRaw`（没有可改的定义）。具体表现：提示条仍是数量 + 「查看」空态（PB-2 §8 既有）；选中工具条不出现（注册表为空）；若未来在 sparse 里触发面板/刷新入口（如 API），返回 `sparseFallback` 同款提示。不在 sparse 里补解析（大文件模式的透视数据源在盘上，按 v1 规划 §4.2.4 的边界）。

### 5.4 页字段的选择交互（P3）

- **面板内选择（必做）**：筛选区页字段芯片带下拉——`(全部)` + `sharedItems` 标签列表（来自缓存 `sharedItems`，parse 已能给）。
- **画布页字段行（可选增强）**：P3 把页字段行画进静态区后（`字段名 | 当前值` 两格），点击值格出 Popover 选择列表（与字段菜单同款浮层）。画布交互成本高、收益是「像 Excel」；建议列为 P3 的可裁剪尾项，主人拍板（§11）。

---

## 6. 分包总表与依赖

### 6.1 包定义（每包独立可验收、独立提交；「透视 V2：包号」提交标题）

| 包 | 属性 | 一句话范围 | 改动面 | 估时 | 依赖 |
|---|---|---|---|---|---|
| PV2-1 | P1a | 提示条「刷新」按钮 + 会话表刷新接 UI | `App.tsx`（提示条 + handler）、i18n、`scripts/e2e.py` 新段 | 3-4 小时 | — |
| PV2-2 | P1b | 导入表应用内刷新 | 新增 `src/pivot/importedSpec.ts`（转换器）；`src/pivot/parse.ts` 补 `pageField@item` + `locationOffsets` 既有字段的消费；`src/pivot/pivotStore.ts`（`refreshPivot` 导入分支）；`App.tsx`（刷新入口接导入表）；i18n（原因文案改写）；`scripts/make-pivot-fixtures.ts`（F7/F8）+ `scripts/test-pivot-create.ts` 新用例；12 万格性能探针 | 8-12 小时 | PV2-1 |
| PV2-3 | P2a | 字段面板 UI + 会话表字段改档 | 新增 `src/modals/PivotFieldPanel.tsx`（或并入 PivotModal 文件）；`PivotModal.tsx` 抽 `PivotZoneEditor`；`App.tsx`（选中工具条 + 注册表匹配 + 面板状态）；`App.css`（只追加）；i18n；e2e 新段 | 10-14 小时 | PV2-1；与 PV2-2 并行（不同函数，`App.tsx`/i18n 合并时注意 hunk） |
| PV2-4 | P2b | 导入表字段改档写回 | `src/pivot/xml.ts` 导出参数化组装函数 + 新增 `rewriteImportedPivotTable`；`src/pivot/parse.ts` 补 `pivotTableStyleInfo` 解析；`src/pivot/pivotStore.ts`（改档记录模型 + `rewriteImportedPivotParts` + 指纹校验）；`src/convert.ts`（`snapshotToXlsx` 在 reattach 前调用重写）；保存报告透出；`scripts/test-pivot-create.ts` / `test-pivot.ts` 新用例；e2e 新段（改档 → 另存 → 回读部件） | 10-14 小时 | PV2-2、PV2-3 |
| PV2-5 | P3 | 页字段筛选生效 | `src/pivot/model.ts`（`filterSelections?`）；`compute.ts`（过滤）；`render.ts`（页字段行）；`xml.ts`（`@item` 写回、`estimatePivotLayout`/`pivotLocationOffsets` 几何）；`pivotStore.ts`（重绘尺寸联动）；`parse.ts`（`@item` → 标签）；面板筛选区下拉；F6 夹具；`@item` 语义探针（真实文件对拍）；i18n；e2e 新段 | 8-12 小时 | PV2-3（UI）、PV2-4（写回通道）；`@item` 语义探针可提前单独跑 |
| PV2-6 | P4a | 值显示方式常用档 | `compute.ts`（后处理）、`render.ts`（显示值）、`xml.ts`（`@showDataAs` 取值）、面板值芯片「值显示方式」菜单、i18n；`importedSpec.ts` 放宽判定 | 6-9 小时 | 建议 PV2-4 后（导入表口径一起放开）；核心可提前 |
| PV2-7 | P4b | 计算字段（受限求值器） | 新增 `src/pivot/calcField.ts`（求值器，纯函数 + fuzz）；`compute.ts`（虚拟列）；`xml.ts`（`cacheField@formula` 写出）；`importedSpec.ts` 放宽判定；面板「计算字段」入口（公式输入 + 校验） | 8-12 小时 | 同 PV2-6 |
| PV2-8 | P4c | 数值分组 + 日期分组（可裁剪） | `src/pivot/grouping.ts`（分箱/日期解析，纯函数）；`xml.ts`（`fieldGroup/rangePr/groupItems` 写出器——v2 唯一新机制）；`model.ts`（分组字段进 spec 的表示）；`parse.ts`（分组结构解析对账）；F9 夹具 + Excel 产物对拍；i18n | 30-50 小时（3-5 天级） | PV2-4 + 三端对拍通道（主人目验） |
| PV2-9 | 收口 | 文档/帮助/清单/回归/目验包 | `src/help.ts`、i18n、README ×2、`docs/DEVELOPMENT.md`、目验包目录、守卫基线刷新（独立提交） | 4-6 小时 | 全部 |

合计：P1+P2（PV2-1~4）31-44 小时；P3+P4a/b（PV2-5~7）22-33 小时；P4c（PV2-8）30-50 小时；收口 4-6 小时。全量 87-133 小时（9-13 天级）；不含 P4c 为 57-83 小时（6-8 天级）。

### 6.2 依赖与并行

```
PV2-1 ──┬─► PV2-2 ──┬─► PV2-4 ──┬─► PV2-5 ──► PV2-9
        │           │           ├─► PV2-6 ──┤
        └─► PV2-3 ──┘           ├─► PV2-7 ──┤
                                └─► PV2-8（对拍门禁；不过则摘除降级）─► PV2-9
```

- **并行点 1**：PV2-2 与 PV2-3 可并行（PV2-1 后）。两者都碰 `App.tsx` 与 i18n——PV2-2 动提示条 handler 段，PV2-3 动工具条/面板状态段，不同 hunk；i18n 都在 `pivot` 块内追加，先合者后 rebase。
- **并行点 2**：PV2-6 / PV2-7 在 PV2-4 之后可并行（compute/xml 不同函数；面板菜单各自追加）。
- **串行硬依赖**：PV2-5 的几何改动必须独占（`estimatePivotLayout`/`pivotHeaderRowCount` 是共享面）；PV2-8 独占（新 XML 机制）。
- 每包 1-2 个提交、不跨包；不 push、不 bump 版本、不碰「进度记录」（沿用 v1 规划 §8.1 约定）。

---

## 7. 各包详设（方案要点 + 文件锚点 + 测试 + 门禁）

### 7.1 PV2-1（P1a）：提示条「刷新」按钮 + 会话表刷新接 UI

- 方案：提示条加「刷新」（`.pivot-notice` 内、「查看」之后）；点击调 `refreshPivot({ unitId, importedNames/importedTables })`（PB-5 的 AI 执行器同款参数），`refreshed` 给 toast、`unsupported` 给原因 toast；**关闭按钮保持 DOM 第一位**。
- 文件锚点：`App.tsx:4206-4214`（提示条）、`pivotStore.ts:625-723`（现有 API 原样用）。
- 测试：e2e 新段 15.7c6——F1 加载 → `runTask("pivot-create")` 建会话表 → 改源数据两格 → 点提示条「刷新」→ 静态区值变 → 撤销一步回到旧值 → 重做恢复。
- 门禁：e2e 新段绿；`test-regress-assistant.ts` 264 不退步；tsc 干净。
- 估时 3-4 小时。

### 7.2 PV2-2（P1b）：导入表应用内刷新

- 方案：`importedSpec.ts` 导出 `parsedPivotToSpec(p: ParsedPivot, snapshot): { spec } | { unsupported: string[] }`（§2.1 判定表）；`refreshPivot` 的导入分支改为：转换成功 → `pivotGridFromSnapshot` 抽源网格 → `renderPivotFromGrid` → `writePivotRenderToSheet`（锚点 = `host.cell`，清旧区 = `locationRef` 跨度）→ 结果进 `refreshed`；转换失败 → `unsupported` 带具体原因（改写过时的 `pivot.refresh.unsupportedImported` 文案）。`parse.ts` 补 `pageField@item` 解析（本包只用于判定第 5 条）。
- 边界（写死在转换器里，配单测）：页字段带选中项或 `firstHeaderRow > 1` → 等 P3；非紧凑/小计在下/列字段 ≥2 → 只读；分组/计算字段/`showDataAs`/外部源 → 沿用五类原因。
- 性能探针（开工即做）：`make-big-xlsx` 同款思路造 4 列 × 3 万行源（12 万格）→ `refreshPivot` 计时；预算 ≤ 2 秒；超预算先优化 compute 的键拼接（实现细节），仍超则回报协调者调预算。20 万格拦截沿用。
- 测试：`test-pivot-create.ts` 新用例——F1/F3 转换对账（spec 四区/聚合/标题/总计开关逐字段）、F7 各类不可转换表的逐条原因、转换→刷新→静态值对拍（复用 PB-3 的对拍口径）；无头浏览器冒烟：F1 导入 → 改源 → 刷新 → 值变。
- 门禁（验收标准）：**导入 F1 夹具 → 改源数据 → 点刷新 → 值变**（任务书 P1 门禁）；F3 同；F7 每张表给的原因与判定表一致；Node 门禁基线不退步；e2e 15.7c6 扩充导入表分支。
- 估时 8-12 小时。

### 7.3 PV2-3（P2a）：字段面板 UI + 会话表字段改档

- 方案：`PivotModal.tsx` 抽 `PivotZoneEditor`（§5.2）；新增字段面板组件：打开时按目标表构造 cfg（会话表从 `def.spec`，导入表在 PV2-4 接），确认 → 走 §3.1 编辑通道（校验 → 重算 → 单撤销批次重绘 → 更新会话记录 → dirty）；「取消/Esc」不动文档。选中工具条按 §5.1-B 实现（注册表匹配 + location 跨度判定）。
- 会话表改档的保存路径零改动：`attachCreatedPivots` 按新 spec 写出（locationRef 自动按新渲染尺寸，PB-3 §11.1 既有机制）。
- 测试：`test-chart-wizards.ts` 补 `PivotZoneEditor` 的 cfg↔spec 纯函数用例；`test-pivot-create.ts` 补「改档 → 保存 → 输出部件字段序与静态区一致」用例；无头冒烟：拖字段（行↔列、加值字段）→ 静态区变 → 撤销一步 → 保存 → 回读。
- 门禁（验收标准）：**选中会话表 → 面板出现 → 拖字段 → 静态区变 → 保存 → WPS/Excel 打开刷新后布局与 app 一致**（WPS macOS worker 自测 + 主人目验）；快速连拖 5 次只产生最后一次结果（settled 探针）；撤销口径不回退。
- 估时 10-14 小时。

### 7.4 PV2-4（P2b）：导入表字段改档写回

- 方案：§2.2/§2.3 全部落在这里——改档记录模型（`origin:"imported"` 扩展 `PivotSessionDef`：`partPath`/`cacheId`/`styleName`/布局标志）、`rewriteImportedPivotParts(snapshot)`（保存时、reattach 前：指纹校验 → 抽网格 → 重扫 sharedItems → 重写两部件 → 更新 `raw.tables[].locationRef`）、`convert.ts:1514` 前插入调用、与 A 保真计划的交互（改档表被剔除时记录一并清、原因进确认框 `dropReasons`）、styleInfo 带回写。
- 测试：`test-pivot-create.ts` 新用例——改档后 `__pivotRaw` 部件重写对账（字段轴/sharedItems/location/styleInfo 逐项）、`checkPivotPackage` 过、指纹不符（撤销）时跳过重写、A 剔除联动；`test-pivot.ts` 补保存链路场景（T3 变体：改档保存 → 输出部件为重写版）。
- 门禁（验收标准）：**导入 F3 → 面板拖字段 → 保存 → 解包：pivotTable XML 为重写版且 `checkPivotPackage` 全过 → Excel/WPS 打开刷新，布局与值和 app 内一致**；源表删除场景：改档表进剔除清单、确认框文案正确；e2e 新段（改档 → 另存 → 浏览器内解包回读）。
- 估时 10-14 小时。

### 7.5 PV2-5（P3）：页字段筛选生效

- 方案：`PivotSpec` 加可选 `filterSelections?: Record<string, string | null>`（旧 spec 无该字段 = 全部，向后兼容）；compute 先过滤 `dataRows`（`(全部)`=不过滤；空白标签的匹配规则与 axisCell 的空白键一致）；render 画页字段行（每字段一行 `字段名 | 值`，表头上方），`pivotHeaderRowCount`/`pivotLocationOffsets`/`estimatePivotLayout`/`writePivotRenderToSheet` 尺寸联动——**这是共享几何面，独占改动**；xml 写回 `pageField@item`；面板筛选区下拉（§5.4）；导入表判定第 5 条放开。
- **开工探针（先行，可单独 1-2 小时跑）**：`pageField@item` 的语义（指向 `pivotField.items` 还是 sharedItems 下标）——手写夹具 + Excel/WPS 产物对拍钉死后再实现（◐ 规划时未核实，按待核项管理）。
- 兼容面：F2 夹具静态区会多一行页字段行（旧行数 → 新行数），旧会话 def 的 `rows/cols` 清旧区按「先清更大区域」处理；`test-pivot-create.ts` 792 用例中涉及 F2/页字段的断言要跟着几何改（同一提交内改，用例语义不放松）。
- 门禁（验收标准）：**F2 → 面板选季度=Q1 → 静态区只剩 Q1 数据 → 保存 → Excel 打开刷新，页字段选中一致、值一致**；`(全部)` 往返；e2e 新段。
- 估时 8-12 小时（探针另计 1-2 小时）。

### 7.6 PV2-6（P4a）：值显示方式常用档

- 方案：五档（§4 表）——compute 后处理（`PivotComputeResult → 显示值矩阵`，聚合值保留、显示值进 render/render 的 `v`）；XML `dataField@showDataAs` + `baseField/baseItem` 按 Excel 枚举写；面板值芯片加「值显示方式」子菜单；`importedSpec.ts` 对支持档放开判定第 1 条；`PivotRecalcIssue.showDataAs` 只对不支持档报。
- 测试：% 总计/% 行/% 列/差异/差异百分比的纯函数对拍（手算期望矩阵）；空白格显示规则（0 vs 空白，按 Excel 对拍定）；XML 属性往返（parse 读回一致）。
- 门禁：Excel/WPS 打开带 `% 总计` 的产物刷新后显示一致；`test-pivot-create.ts` 新用例全绿。
- 估时 6-9 小时。

### 7.7 PV2-7（P4b）：计算字段（受限求值器）

- 方案：`calcField.ts` 白名单求值器（四则/括号/数值/字段引用/IF、ROUND、ABS 等 ≤10 个白名单函数；中文字段名引用；越界给原因）；compute 把计算字段展开成虚拟列再走既有聚合；XML 写 `cacheField@formula`（`sharedItems` 空白占位——计算字段无源值可扫，与 excelize 的 fallback 同口径）；面板入口（字段云「+ 计算字段」→ 公式输入 + 实时校验）；`importedSpec.ts` 放宽 `calculatedField`。
- 测试：求值器单测（合法/非法/除零/引用缺失/嵌套）；fuzz 一轮非法输入（不抛未捕获异常）；与 Excel 产物对拍（含中文字段名公式）。
- 门禁：`销售额*0.1` 类公式在 Excel 刷新后与 app 内逐格一致；非法公式给可读原因。
- 估时 8-12 小时。

### 7.8 PV2-8（P4c）：数值分组 + 日期分组（可裁剪）

- 方案：`grouping.ts`（数值分箱 + 日期解析与分档，纯函数）；xml 新增 `fieldGroup/rangePr/groupItems` 写出器（源字段标 `fieldGroup`、追加分组 cacheField、`groupItems` 共享项——先对 POI/Excel 真实样本逐属性对照再动手）；model 里分组字段进 spec 的表示（建议派生字段名如「季度 (Q)」进 `rows`，`spec` 带分组描述）；日期列解析不了的降级给原因；F9 夹具 + Excel/WPS 产物对拍。
- **降级路径（预先声明）**：三端对拍任一端弹「修复」或分组结果不一致且 1 个工作日内定位不到 → 整包摘除，降级「分组表仅透传」（回到既有不支持口径），代码留分支不并。
- 门禁（任务书原话）：**Excel 与 app 分组结果对拍**（同一源、同一分组参数，分组标签与聚合值逐格一致，三端开验不弹修复）。
- 估时 30-50 小时（3-5 天级）。

### 7.9 PV2-9：收口

- `docs/pivot-v2-report.md`（交付报告）、`src/help.ts` 帮助条目更新（含 §10 不支持清单）、README ×2、`DEVELOPMENT.md` 测试清单、守卫基线刷新（独立提交，§1.3 流程）、全量 Node 门禁 + e2e 失败清单比对、目验包（产物 + 清单：改档一致、页字段一致、分组对拍）。
- 估时 4-6 小时。

---

## 8. 风险表

| # | 风险 | 信号 | 缓解 | 回退 |
|---|---|---|---|---|
| 1 | **Excel 刷新后与 app 内不一致**（排序口径 `localeCompare` vs Excel、空白组求和 0 vs 空白、日期显示文本、缺失组合不展开） | 对拍门禁红 | `refreshOnLoad` 双写 + 文档写明「以 Excel 刷新后排布为准」（v1 既定文案口径）；对拍差异逐条回 compute 口径 | 判定表加严（对应结构进只读清单） |
| 2 | **重写的 XML 触发 Excel 修复**（sharedItems 标志、location 偏移、styleInfo 丢失） | 对拍弹修复 | 复用 v1 已验证的组装函数（零复制）；`checkPivotPackage` + 三端开验；styleInfo 带回写 | PV2-4 单包摘除，导入表回到只读刷新（PV2-2）口径 |
| 3 | **大表性能**（12 万格重算、保存链重扫 sharedItems、setValues 大矩阵） | 探针超 2 秒 | PV2-2 开工探针立预算；重算 settled 后一次执行；20 万格拦截沿用；保存链重扫只在轴字段集合变化时做 | 超预算回报协调者调预算或加进度提示 |
| 4 | **`pageField@item` 语义踩坑**（P3） | 对拍选中项错位 | 开工探针：手写夹具 + Excel 产物对拍钉死语义再实现（◐ 待核项） | 语义钉死前不写 `@item`（保持「只写不算」不回退） |
| 5 | **与 A/B-b 既有测试兼容**（792 用例、15.7c 系列、守卫、i18n 键对称） | 门禁红 | 新用例独立追加；几何改动（P3）涉及的旧断言同一提交内同步、语义不放松；守卫基线独立提交 | 每包独立提交可单独回退 |
| 6 | **改档记录与 A 保真计划交互**（源表删除 → 改档表被剔除） | 确认框漏报/重复报 | 改档记录并入 `planPivotPreservation` 的 drop 报告；测试覆盖 T7/T8 变体 | — |
| 7 | **撤销窗口不一致**（改档后撤销静态写入） | 指纹校验触发 | 与 B-b 同口径：保存时静默丢弃 + 保存报告；文档写明 | — |
| 8 | **P3 几何改动外溢**（`estimatePivotLayout` 是共享面，F2 静态区多一行） | `test-pivot-create.ts` / e2e 红 | 独占改动窗口（§6.2）；旧断言同一提交同步；「先清更大区域」兼容旧会话 def | P3 单包回退，页字段回到「只写不算」 |
| 9 | **PV2-8 分组写回被 Excel 拒收** | 对拍弹修复 | 独立分包放最后；真实样本逐属性对照；对拍先行 | 整包摘除降级「仅透传」（预先声明，§7.8） |
| 10 | **与 0.1.11 发版 / 在途 worker 撞车** | — | 本分支只文档不动 main；实施分支均从实施时的 main 新开；`App.tsx`/i18n 冲突面在合并顺序里消化（§6.2） | — |

---

## 9. 版本策略建议

| 版本 | 建议内容 | 依据 |
|---|---|---|
| **0.1.12** | PV2-1 ~ PV2-4（P1+P2：应用内刷新 + 字段面板） | 主人目验的两大差距（不能刷新、不能改字段）在此闭环；31-44 小时（3-5 天级）工作量，风险集中在 PV2-4（有单包回退） |
| **0.1.13 候选** | PV2-5（P3 页字段筛选）+ PV2-6（值显示方式） | P3 是「随后」项；P4a 小且独立，搭车合适；合计 14-21 小时 |
| **0.1.13+ 按分包节奏** | PV2-7（计算字段）→ PV2-8（分组，若拍板做）→ PV2-9 收口随最后一个功能包 | P4b 风险中、P4c 风险高且要对拍通道；不赶版本 |
| 透视图 | 任何版本都不做（§10） | 主人拍板 |

P3 若在 0.1.12 窗口内提前完成且门禁全绿，可并入 0.1.12（P3 不依赖 P4）。**节奏由主人拍板，本节仅建议。**

---

## 10. 明确不支持清单（v2.0 交付时写进帮助与文档）

- **透视图**：明确不做（主人拍板）。导入含透视图的文件沿用 A 的检测与提示（`pivotExtras` 文案），透视图本身不保真承诺。
- 切片器、日程表（沿用 A 的检测 + 明示口径）。
- 计算项（calculated items）。
- 标签筛选、值筛选（字段下拉只做页字段选中，不做「大于/包含」类筛选）、自定义排序。
- 表格布局 / 大纲布局的创建与静态区重排（只读透传）。
- 外部数据源 / 数据模型透视的应用内计算（无 `worksheetSource`，只读透传）。
- 大文件模式（sparse）下的创建 / 面板 / 刷新（转「汇总表」）。
- 值字段 > 3 个；`product/stdDev/var` 等白名单外聚合。
- 多列字段（≥2）的静态区重排（只读）。

---

## 11. 待主人拍板

1. **P4c（数值/日期分组）做不做、什么时候做**：建议做但放最后、独立分包、对拍门禁不过整体摘除降级透传（§7.8）；若 0.1.13 时间紧，可先降级「仅透传」，把包留到下个窗口。
2. **页字段画布下拉（Popover）做不做**（§5.4 可选增强）：面板内选择已覆盖功能，画布下拉只为「像 Excel」。
3. **版本切分**（§9 建议）：P1+P2 → 0.1.12；P3+P4a → 0.1.13 候选。
4. **Excel 目验通道**：PV2-3/PV2-4（改档一致）、PV2-5（页字段）、PV2-8（分组对拍）各需一轮三端目验，沿用 v1 目验包流程（清单 + 产物 + 回传），每轮 30-45 分钟；何时安排由主人定。
5. **改档后保留用户原 `pivotTableStyleInfo`**：本文按「保留」设计（§2.3）；若主人希望统一成 SheetPi 默认样式，改动很小但要在文档里写明。
6. **12 万格性能预算**（≤2 秒 / 次重算）：探针实测后若达不至此预算，是否放宽到 3-5 秒或加进度提示，由主人定。

