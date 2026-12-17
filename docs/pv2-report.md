# 透视表 v2 交付报告（pv2-report）

> 每包一节，按包号追加；蓝本：docs/plan-20261216-pivot-interactive.md（hz915/pivot-v2-plan@ f90bb3e，终审定稿）。
> 分支各自从实施时的 main 新开，未 push、不动 main；测试与夹具数据全部是自造通用假数据，无真实业务数据；估时口径「小时级」。

---

## PV2-1 实施记录（P1a：提示条「刷新」按钮 + 会话表刷新接 UI）

- **分支 / commit**：`hz915/pv2-1`，基于 main `19441d4`；代码提交 `1e75177`，本报告提交紧随其后（同包第 2 个提交，符合「每包 1-2 个提交」）。
- **估时**：小时级（3-4 小时档，与蓝本 §7.1 一致）。

### 改动文件

| 文件 | 改动 |
|---|---|
| `src/App.tsx` | ① `.pivot-notice` 提示条加「刷新」按钮（`className="pivot-refresh-btn"`）：受 `summary` 开关控制、sparse 文档隐藏、`order: 1` 与「查看」同排、**关闭按钮保持 DOM 第一位**（`order: 2` 排最右，e2e 15.7c 依赖不动）；② 新增 `onPivotNoticeRefresh`：取当前文档 `pivotRaw ?? snapshot.__pivotRaw` → `pivotListFromRaw` 得导入表名 → `refreshPivot({ unitId, importedNames })`（PB-5 执行器同款参数，toolRunner.ts 同款）；`refreshed` 计数 + 逐条 `unsupported` 原因（前 3 条）拼进 toast；刷新成功标 dirty（`dirtyRef + setDirty + setStatus("k:app.status.unsaved")`）；③ `pivotStore.ts` 一行未动（refreshPivot 既有 API 原样用，与蓝本 §7.1 及并行约定一致） |
| `src/i18n/zh-CN.ts` / `en-US.ts` | 同增 4 键：`pivot.refreshBtn`（刷新 / Refresh）、`pivot.refreshTip`（全部刷新语义说明）、`pivot.toast.refreshed`（已按当前数据刷新 {n} 张透视表）、`pivot.toast.refreshSparse`（sparse 模式不支持刷新）；`app.notice.pivotDetail` 句尾补「数据改动后可点「刷新」按当前源数据重算本会话创建的透视表。」（任务书要求的措辞顺带检查；e2e 断言的「保留」「自动刷新」子串原样保留） |
| `scripts/test-pivot-create.ts` | 新增 `testNoticeRefreshAll()` 15 条纯函数用例（见下） |
| `scripts/e2e.py` | 新增 15.7c6 段（接在 15.7c5 之后、15.7d 之前），12 条 check |

### 语义要点（与蓝本已裁决策对齐）

- **全部刷新**（§11-10）：按钮不区分单张；会话表逐张走 `refreshPivot` 既有链路（读源网格 → compute/render → `writePivotRenderToSheet` 清旧区+写新区 → 更新表头指纹），全程在既有 `beginSheetpiUndoGroup` 里 = **一个撤销批次、静态值可撤销**；`pivotStore.ts` 未改一行。
- **导入表**（PV2-2 地盘）：保持原样；`refreshPivot` 对它们返回 `unsupported-imported` + 既有文案，toast 如实列出（表名：原因）。未动 `tasks.ts` / `toolRunner.ts` / `parse.ts`（R23 的 AI 口径同步归 PV2-2）。
- **保存链路的日期列换 ISO**（e2e 抓的第二个 bug）：面板/刷新走浏览器类型化读源，但保存时网格从**快照**抽（`pivotGridFromSnapshot`）——日期格是序列数；带日期分组的 def 在 attach 前按分组列把序列数转 ISO（`typedSnapshotGrid`），面板预览与保存写出的分桶才一致。
- **撤销口径**：定义不进撤销栈（与创建同一条）；撤销刷新后保存时按表头指纹校验丢弃定义——Node 用例把这个契约两面都钉住了（重绘后指纹一致可保存 / 撤销回旧静态区后 `host-header-mismatch` 丢弃）。
- **B1 settled**：按蓝本 §3.2 不移植。刷新是画布侧单撤销批次写入，助手 API 桥的消息排队（waitForSettled）与此正交，无冲突。
- **sparse**：sparse 文档不渲染按钮；handler 里双保险给 `pivot.toast.refreshSparse` 提示（蓝本 §5.3 全程不参与）。

### 测试

- **Node（test-pivot-create.ts，+15 条 = 807/0，基线 792/0）**：
  - 单表：改源（数值 + 列项各一处）→ `computeRefreshedPivot` → 静态区新值出现/旧列项消失、会话定义指纹与尺寸更新；重绘后宿主表与新指纹一致（保存时定义写入）；撤销回旧静态区后新指纹不匹配（定义丢弃）、旧静态区与旧定义仍一致。
  - 多表全部刷新：两张会话表（不同宿主/名）各自改源，逐张按**自己的源**重算（表 A 标签+列项变、指纹更新；表 B 纯数值变、指纹不变）；注册表逐张更新、仍为两张。
  - 说明：`refreshPivot` 全链路（Univer 写入）进不了 Node（动态 import univer 带 CSS，与 chartWizard 同款约束），UI 链路由 e2e 覆盖。
- **e2e 15.7c6（12 条全绿）**：F1 加载 → `runTask("pivot-create")` → 改源 D2/D3 两格 → 点提示条「刷新」→ 会话表总计 622739→651321（按实际源值算期望）、导入表静态区（B4/B7）原样 → toast =「已按当前数据刷新 1 张透视表 + PivotTable1：不支持应用内重算…」→ 撤销一步回 622739 → 重做恢复 651321；另验提示条措辞带刷新指引、关闭按钮 DOM 第一位。
- **门禁全绿**：`tsc --noEmit` 0 错；`test-pivot-create` 807/0；全量 e2e **434 ok / 11 FAIL**（422 基线 + 12 新增全绿；11 条 FAIL 与既有尾段抖动清单完全一致，透视段 65 条全 ok，失败清单比较口径见蓝本 §1.3）；`test-regress-assistant` 269/0；`test-i18n` 22/0；`test-ai-prompt-guard` 8/0（**基线未刷**，守卫不覆盖 i18n/App 文件，本次未碰 tasks/toolRunner/help 的中文行）；`test-confirm-undo` 61/0。
- 夹具先行：新 worktree 先跑 `make-pivot-fixtures.ts` + `make-pivot-a-check.ts`（+ `make-test-xlsx.ts` / `make-big-xlsx.ts`），再跑门禁；e2e 用独立端口 5198 + 首跑预热（vite 冷启动重载会断开 CDP，属已知现象，第二跑为准）。

### 给 PV2-2 / PV2-3 的注意点

1. **文件冲突面**：PV2-1 碰了 `App.tsx`（提示条 JSX + `onPivotNoticeRefresh`，紧邻 `openPivotInfo`）、i18n `pivot` 块（新增 `refreshBtn` / `refreshTip` / `toast.refreshed` / `toast.refreshSparse` 四键）——PV2-2（refreshPivot 导入分支 + `unsupportedImported` 文案改写）与 PV2-3（工具条 + 面板）合并时 i18n 后合者 rebase；`scripts/e2e.py` 的透视段现在到 **15.7c6**，新段从 15.7c7 起编号。
2. **PV2-2 接手点**：`onPivotNoticeRefresh` 已把 `importedNames` 传给 `refreshPivot`（toolRunner 同款参数）；PV2-2 给 `refreshPivot` 加导入分支后，**本包的 App 侧调用零改动**即可让导入表刷起来；toast 文案口径（`pivot.refresh.unsupportedImported`）改动时注意 R21 已给守卫开口，但本包未动它。
3. **PV2-3 接手点**：提示条按钮是「全部刷新」入口；单张刷新入口按蓝本归选中工具条（§5.1-B）。按钮的 sparse 隐藏模式（`!activeDocIsSparse()` + handler 双保险）可直接复用。toast 拼 unsupported 的方式（`slice(0, 3)`，表名：原因）如觉得太长可在 PV2-2 改成分档文案。
4. **e2e 基线**：全量现在是 **434 ok / 11 FAIL**；比较失败清单不比较通过数（11 条与 PV2-1 之前一致）。
5. `refreshPivot` 的撤销批次语义已经 e2e 实证（一步撤销回旧值、重做恢复），PV2-2 的导入分支写回请继续走同一 `beginSheetpiUndoGroup` 包裹（保持「点一次刷新 = 一步撤销」）。

---

## PV2-2 实施记录（P1b：导入透视表应用内刷新——parse→spec 转换器 + refreshPivot 导入分支）

- **分支 / commit**：`hz915/pv2-2`，基于 `hz915/pv2-1`（`ebcae07`）；代码提交 `8510854`，本报告提交紧随其后（同包第 2 个提交，符合「每包 1-2 个提交」）。
- **估时**：天级内（蓝本 12-18 小时档；转换器 + 判定矩阵 + 夹具组 + 探针 + 接线 + 门禁）。

### 改动文件

| 文件 | 改动 |
|---|---|
| `src/pivot/importedSpec.ts`（新增） | 转换判定器（蓝本 §2.1 判定表 **12 条**）：`convertImportedPivot(parsed, ctx)` 输入 PB-2 的 `ParsedPivot` + 快照上下文（工作表清单 / 源表头），全部通过 → 等价 `PivotSpec`（值字段标题原样保留，`dataField` 无 name 才按界面语言补缺省标题；`rowSubtotals` 取外层行字段共同开关，单行字段取该字段自身）；任一不满足 → `issues[]` 逐条原因（`rule` + `kind` + field/detail，可多条并存）。1-11 条只读部件文本先算；12 条需要快照的子项（表存在 / 表头对账）放最后，ctx 缺的子项由调用方补齐。另导出 `judgeImportedRefreshable`（1-11 + 值个数 / ref 合法性，pivot-list 用）与 `importedSpecIssueText(s)`（zh/en 文案；第 1 条沿用 `pivot.info.reason.*`） |
| `src/pivot/parse.ts` | 解析补充（蓝本 §7.2「本包一次做完，PV2-4/5 复用」）：① `pivotField` 改整段匹配（自闭合或成对），新增 `<items>` 解析——`hiddenItemCount`（`h="1"` 个数）与 `itemsReordered`（`<item x>` 非恒等序，忽略 `t` 条目）；② 具体小计勾选 `specificSubtotals`（`*Subtotal="1"` 属性名清单，判定表第 7 条）；③ `pageField@item` 解析（`pageFieldItems`，第 11 条）与 `pivotField@multipleItemSelectionAllowed`；④ `<pivotTableStyleInfo>` 解析（PV2-4 带回写用）；⑤ `ParsedPivot` 新增 `rowAxisIndexes` / `colAxisIndexes`（保留值字段占位 -2，判定表第 5 条）、`pageFieldItems`、`styleInfo`。既有字段与行为零改动（compareParsedPivot 全部通过） |
| `src/pivot/pivotStore.ts` | `refreshPivot` 导入分支：新 option `importedRaw`；解析 `__pivotRaw` 逐张导入表（跳过与会话 def 同名的）：转换判定 → 可转换的按 `resolveWorkbookSheet`（id 跟随改名）找宿主/源表 → `readPivotSourceGrid` → 表头对账（判定表 12 条余项）→ `renderPivotFromGrid` → `writePivotRenderToSheet`（清旧区 = `location.ref` 跨度与上次刷新尺寸取大，内存 Map 记尺寸、不改 XML）→ `refreshed`；不可转换 → `unsupported`（`code` 沿用 `unsupported-imported`，`reason` 是判定表逐条文案）。**纯刷新不登记 def、不动部件**（刷新语义与 Excel「刷新数据」一致：值变、字段布局不变、pivotTable XML 原样）。`writePivotRenderToSheet` 新增可选 `colNumFmts`（蓝本 R18：清旧区前按列记下数据区数字格式、写完回填；新 helper `readDataColumnNumFmts` 每列自首个数据行向下扫 ≤40 格取第一个非 General 格式）。全部在既有 `beginSheetpiUndoGroup` 里 = 点一次刷新一步撤销 |
| `src/App.tsx` | `onPivotNoticeRefresh` 一行：`refreshPivot({ unitId, importedNames, importedRaw: raw })`（PV2-1 的提示条接线原样复用；toast / dirty / 撤销逻辑零改动） |
| `src/agent/toolRunner.ts` | R23 AI 口径：`pivot_op list` 对导入表的 `recalc` 改用 `judgeImportedRefreshable`（与界面刷新入口同口径）；`pivot_op refresh` 传 `importedRaw: rawP` |
| `src/i18n/zh-CN.ts` / `en-US.ts` | 改值 3 处（R21 开口内的刷新文案，i18n 不在守卫覆盖面）：`pivot.refresh.unsupportedImported`（改为「未能读取结构」的兜底口径——转换失败时 toast 给的是判定表逐条文案）、`pivot.refreshTip`、`app.notice.pivotDetail` 句尾（「…重算本会话创建的透视表与可转换的导入透视表」，e2e 断言的「保留」「自动刷新」「刷新」子串原样）；同增 `pivot.refresh.noneCreated` 语义更新 + 新键块 `pivot.refresh.pv2.reason.*`（15 条，判定表 2-12 条的 zh/en 原因文案；pv2 前缀减少与 PV2-3 的撞键面） |
| `scripts/make-pivot-fixtures.ts` | 新增 **F5 真实样本组**生成（`buildF5Group`，产物 `public/test-assets/pivot/f5/`，生成物不入库）：按仓内 POI 样本的部件形状手写——缓存 `saveData` 缺省（=1）+ `r:id` + **records 部件** + `recordCount` + 真实 `sharedItems`（首现序）/日期 `<d>` 项、轴字段全量 `<items>`（`t="default"` 收尾）、`pivotTableStyleInfo`、POI 同款根属性；静态区直接用应用渲染函数生成（刷新对拍即同值重写）。九份：`two-values`（双值字段、-2 末位）、`page`（页字段无选中项）、`page-selected`（页字段带选中项，只读）、`two-rows-sub`（二级行 + 外层小计开，正例）、`two-rows-nosub`（关小计，只读）、`hidden-item`（筛掉一项，只读）、`showdataas`（% 总计，只读）、`group-numeric`（数值分组，只读）、`group-date`（日期分组 + 真实日期列，只读）——覆盖蓝本 §1.4 F5 清单全部七项 |
| `scripts/test-pivot-create.ts` | 新增两组：`testImportedSpecConverter`（判定矩阵：12 条各正/反例 + 标题保留/语言 + 文案抽查 + pivot-list 口径，28 条）与 `testImportedSpecFixtures`（夹具转换实测：F1-F4 全系 + current 三份 + **a/ 五份** + F5 九份 + **POI 真实样本两表**，逐份断言判定 / 原因清单 / spec 四区与聚合标题 / rowSubtotals，可转换且宿主带静态区的做「转换 → compute/render → 静态区逐格对拍」） |
| `scripts/probe-pivot-perf-node.ts`（新增） | 12 万格源纯函数计时探针（Node） |
| `scripts/probe-pivot-perf-browser.py`（新增） | 12 万格源浏览器三段计时探针（无头 Chrome + dev server；页内 import `/src/pivot/*` 真函数，快照方式建 30001 行源表避开新表 1000 行边界） |
| `scripts/e2e.py` | 新增 **15.7c7**（可转换导入表：F1 导入 → 改源 → 提示条刷新 → 导入表静态区值变、布局不变、**pivotTable XML 未改写**、数字格式按列保留、撤销/重做、pivot-list recalc 可刷新）+ **15.7c7b**（不可转换：F5-hidden-item 刷新回执「筛掉」原因、静态区原样、pivot-list recalc=false + kind）；**15.7c6 同步更新**——它断言的「导入表保持原样 / toast 说明不支持」是 PV2-1 时代的语义，PV2-2 起 F1 可转换会刷新（toast 变 2 张、导入表静态区随源更新），断言按新语义改写，会话表刷新与撤销/重做结构未动 |

### 转换实测结果（判定表 12 条 × 仓内全部夹具）

| 夹具 | 判定 | 原因（rule:kind） |
|---|---|---|
| F1 / F1s / F4×2 / current 三份 / a/ T3、T5、T6、T8、T10 | 可转换 | —（A-T5/A-T6/A-T10 的改名源/宿主经保存补丁后按新名解析；A-T8 剩余表 2 源表仍在） |
| F2 / F2s | 可转换 | 页字段无选中项 + ref 外占位（Excel 写法），原样保留 |
| F3 / F3s | 可转换 | 双值字段 `-2` 在列轴末位；两级行小计全开（真实缺省形状） |
| F5：two-values / page / two-rows-sub | 可转换 | — |
| F5：page-selected | 只读 | 11:page-field-filtered |
| F5：two-rows-nosub | 只读 | 9:multi-row-no-subtotal |
| F5：hidden-item | 只读 | 6:hidden-or-reordered-items |
| F5：showdataas | 只读 | 1:showDataAs |
| F5：group-numeric / group-date | 只读 | 1:groupedField |
| **POI 真实样本** @Tabelle3（行+列） | 只读 | 6:hidden-or-reordered-items ×2（行/列各筛掉一项——蓝本 R1 的补洞证据） |
| **POI 真实样本** @Tabelle2（行+页） | 只读 | 1:externalSource（按表名取源无 ref）+ 6:hidden-or-reordered-items + 11:page-field-filtered（多选编码）+ 12:source-ref-invalid |

静态区对拍：可转换夹具（宿主带静态区者）转换 → `renderPivotFromGrid` → 与夹具静态区逐格一致（F1-F4 手写夹具的行标签列以前导空格近似缩进，对拍按去前导空格比较；A-T3 的源被刻意改过、静态区是改前值，跳过值对拍）。

### 两个探针（蓝本 §7.2 / R20，预算 ≤2s）

- **Node 纯函数**（`probe-pivot-perf-node.ts`，30000 行 × 4 列 = 120,004 格，5 次）：`computePivot+renderPivot` **20.1 / 20.1 / 21.3 ms**（min/中位/max）。与蓝本终审实测（34-54 ms）同量级。
- **浏览器三段**（`probe-pivot-perf-browser.py`，无头 Chrome + dev server，页内 import 真函数，预热后 5 次）：
  - `readPivotSourceGrid`（Univer 读源，含 getValues + getDisplayValues 两遍 + dateLike 扫描）：**76.6 / 85.3 / 107.1 ms**
  - `renderPivotFromGrid`（compute+render）：14.4 / 16.1 / 21.1 ms
  - `writePivotRenderToSheet`（Univer 写表）：9.1 / 9.9 / 10.4 ms
  - **整链合计：100.6 / 108.9 / 133.5 ms** —— 预算 ≤2s 内余量约 15-20 倍，**未超预算，无需实施 §7.2 分层方案**。大头确在 Univer 读源（占 ~78%），与 R20 判断一致；如未来源规模上一个量级，分层方案第①条（跳过 `getDisplayValues`）是首选，本次不动。

### 测试

- **Node（test-pivot-create.ts，+146 条 = 1053/0，基线 807/0）**：判定矩阵 12 条逐条正/反例（第 1 条含五类各自反例；第 12 条含表不在/表头不符/ref 非法/值个数 4 个；第 8/9 条共用多行字段落位互不误报——全关只有 9、部分开关只有 8）；夹具转换实测 26 份文件 27 张表（上表）；值字段标题保留与缺省标题语言；`judgeImportedRefreshable` 与转换判定同结论（pivot-list 口径）。
- **e2e**：15.7c7（11 条）/ 15.7c7b（4 条）新段全绿；15.7c6 按新语义更新后 12 条全绿；全量 **449 ok / 11 FAIL**（434 基线 + 新段 15 条全绿；11 条 FAIL 与既有尾段抖动清单逐条一致：底部求和 pill/万元/亿元、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格——无透视相关失败；比较口径=失败清单不比通过数，蓝本 §1.3）。
- **门禁全绿**：`tsc --noEmit` 0 错；`test-pivot-create` **1053/0**；`test-pivot` 61/0、`test-pivot-package` 57/0、`test-pivot-getpivotdata` 49/0、`test-convert` 退出 0；`test-regress-assistant` 269/0；`test-i18n` 22/0；`test-ai-prompt-guard` 8/0（**基线未刷**）；`test-confirm-undo` 61/0；全量 e2e 见下方。
- 夹具先行：新 worktree 全套 = `make-pivot-fixtures.ts` + `make-pivot-a-check.ts` + `make-test-xlsx.ts` + `make-big-xlsx.ts`。

### 蓝本裁剪与偏差（实施 vs §7.2 详设）

1. **`tasks.ts` 的 `pivot-refresh` 描述未改**（R23 的一半）：任务要求 prompt-guard 不刷基线，而守卫按「原有中文片段仍在」判定——改 zh 描述必挂守卫。已落地的是 R23 功能侧（`pivot-list` recalc 用转换器口径，AI 看到的「可重算」与界面一致）；`tasks.ts` zh/en 描述与 `help.pivot.detail` 的措辞更新留给 PV2-9 收口的守卫基线独立提交（蓝本 §6.1 收口项）。
2. **PV2-1 报告说的「App 侧调用零改动」实际是「近零」**：转换需要部件文本，仅靠 `importedNames` 不够——App 调用点加传 `importedRaw: raw`（一行）。提示条的 toast/dirty/撤销接线确实零改动。
3. **e2e 15.7c6 断言按 PV2-2 语义更新**（非退步）：该段断言的「导入表保持原样」正是本包要翻转的行为，保留旧断言就是保留红灯。
4. **WPS macOS 的 F5 自测未做**（蓝本门禁第 4 条）：任务范围未含 WPS 环节，留收口/目验统一安排；F5 组的可转换三份已在 e2e/Node 走应用内刷新链路验证。
5. 转换器的表存在性检查不在浏览器刷新流里按名判（会误杀改名表）：刷新流按 `sheetIds` id 跟随解析后再判，ctx.sheetNames 仅供 Node/离线判定用。

### 给 PV2-3 / PV2-4 的注意点

1. **冲突面**：本包碰了 `pivotStore.ts` 的 `refreshPivot`（函数体大改）——B 线（PV2-3）按并行约定不碰它即可；`App.tsx` 只动了 `onPivotNoticeRefresh` 注释与一行参数；i18n 新键在 `pivot.refresh.pv2.*`（PV2-3 用别的名字，后合者 rebase）；e2e 新段到 **15.7c7b**，PV2-3 从 15.7c8 起编。
2. **PV2-4 接手点**：`ParsedPivot.styleInfo`（`pivotTableStyleInfo`）已解析好，带回写只需把它接进 def 与 `PivotWriteOptions`；`refreshPivot` 导入分支的「清旧区取大」逻辑（内存 Map `importedRefreshSizes`）在改档登记 def 后应换成会话 def 的 rows/cols 口径；`pageFieldItems` / 轴原始下标已可直接用于面板反解与 `@item` 写出。
3. **数字格式保留只做了纯刷新**（列位一一对应）；改档会换列，帮助文案与蓝本一致写明「刷新会重写透视区」。

---

*PV2-2 完成于 2026-12-17；PV2-1 节保留在上，后续包按蓝本 §6.2 并行/串行关系推进，各自在本文件追加小节。*

---

## PV2-3 实施记录（P2a：字段面板——抽 PivotZoneEditor + 会话表改档）

- **分支 / commit**：`hz915/pv2-3`，基于 `hz915/pv2-1`（`ebcae07`）；代码提交一个、本报告提交紧随其后（符合「每包 1-2 个提交」）。
- **估时**：13-18 小时档（蓝本 §7.3）。

### 改动文件

| 文件 | 改动 |
|---|---|
| `src/features/pivotWizard.ts` | ① `PivotCfg.values` 条目化（`{ id, field, agg }`，R6）+ `nextPivotValueId()`；② 新增 `applyCfgToSpec(base, cfg, fields, lang)`（R9：只换四区，`source/name/host/layout/rowSubtotals/rowGrandTotals/colGrandTotals` 沿用 base；没改聚合的值条目沿用 base 标题，改了聚合才按界面语言重生成）；③ 新增 `cfgFromSpec(spec, fields)`（spec→cfg 反解，字段名→下标；源表头找不到的字段直接抛带字段名的错）；④ `PivotWizardCtx` 摘掉 `setPivotFieldMenu`（菜单状态下放到弹窗/面板自己持有） |
| `src/modals/PivotZoneEditor.tsx`（新） | 从 PivotModal 抽出的共享件：① `usePivotDraftState(spec, grid, cfg)`——能力校验/预览/spec 校验/拦截条件的求值 hook（与抽取前四个 useMemo 逐条等价）；② `PivotZoneEditor` 受控组件（字段云 + 四区 + 能力警示条 + 预览，props：fields/fieldTypes/cfg/onChange/state/showPreview/onFieldMenu）——**DOM 结构与类名和抽取前逐字节一致**（e2e 15.7c3 的选择器不动）；③ `PivotFieldMenu`（字段私有菜单：角色/聚合/清除，Popover 仍是浮层根的兄弟节点摆放）；④ `pivotCfgOps(setCfg)`——四区操作。zoneAdd 改成**换区语义**（加进一个区时从其余两区移走：同字段同时进两区永远过不了 validatePivotSpec，v1 会留无效草稿）；菜单「值」区按条目化语义点聚合：同字段同聚合再点一次=移除（开关），不同聚合=追加一条 |
| `src/modals/PivotModal.tsx` | 只留弹窗外壳（标题/hint/源区域行/取消/创建按钮）；四区、字段云、菜单、预览、能力警示条全部复用 PivotZoneEditor / PivotFieldMenu；字段菜单状态改弹窗自有（不再走 App 全局状态）；创建按钮置灰条件 = `st.blocked`（求值口径同 v1） |
| `src/modals/PivotFieldPanel.tsx`（新） | 字段面板：非模态浮层（无遮罩，画布保持可交互；点面板外面=丢弃草稿关闭，Esc 同效走 App 的 Esc 链）；草稿 + 「应用」（R8）：草稿期只动面板内 cfg，预览 **200ms 尾缘去抖**（effect 清理丢弃过期定时器，等价「代际戳」）；应用 = `applyCfgToSpec(草稿cfg)` → `applyPivotRespec` → 成功则 dirty + toast + 关面板，失败 toast 原因留在面板；「取消」丢弃草稿 |
| `src/pivot/pivotStore.ts` | 新增 `applyPivotRespec(options)`（应用通道，§3.1）：查会话 def → 解析宿主表（名+hostSheetId 双通道）→ 重读源网格 → `computeRefreshedPivot({...def, spec: nextSpec}, grid)` 换 spec 重算（顺带产出新表头指纹/尺寸）→ **一个撤销批次**：`writePivotRenderToSheet` 清旧区（原 def.rows×cols）+ 写新区 + 列宽 → `registerPivotDef`。**不碰 XML / `__pivotRaw`**——真透视表定义保存时由 `attachCreatedPivots` 按新 spec 写出（蓝本 §3.1 口径）。同表互斥：应用中再来的调用给 `code:"busy"` 直接拒绝（不排队——排队会把一次点击变成两个撤销批次；UI 侧应用期间按钮置灰 + 成功即关面板，正常操作到不了 busy） |
| `src/App.tsx` | ① `pivotPanel` / `pivotBar` 状态；② 选中工具条注册表：800ms 轮询（App 无选区变化订阅，R7 最省接法）里做 O(表数) 的跨度相交判断（会话 defs，宿主表名+hostSheetId 双匹配；sparse 文档与 summary 开关关时不出）；③ `openPivotFieldPanel`：读源 → `pivotFieldNames` → spec 引用的字段在源表头缺一个就 `pivot.pv2.fieldGone` 提示不开面板（§2.1 第 12 条同口径）；④ `onPivotBarRefresh`：单表刷新（`refreshPivot({ name })`，与提示条的「全部刷新」区分）；⑤ Esc 链加 `pivotPanel` 档；⑥ `PivotModalCtx` 摘掉 `fieldMenu/setFieldMenu` |
| `src/App.css` | 只追加：`.pivot-sel-bar`（画布上方悬浮条）与 `.pivot-field-panel`（右侧浮层）及内部分隔样式 |
| `src/i18n/zh-CN.ts` / `en-US.ts` | `pivot.pv2.*` 8 键同增：`applied / apply / busy / editFields / fieldGone / panelHint / panelTitle / toolbar` |
| `scripts/test-chart-wizards.ts` | cfg 字面量补条目 id；新增 `testPivotApplyCfgToSpec` 15 条（见下） |
| `scripts/e2e.py` | 新段 **15.8a1 / 15.8a2 / 15.8a3**（接在 15.7c6 之后、15.7d 之前；与 PV2-2 的 15.7c7+ 错开），共 55 条 check |

### 语义要点（与蓝本已裁决策对齐）

- **点选不做拖放**（R10）：面板原样复用 v1 的点选交互（字段云菜单选角色/聚合/清除、区里 ↑/↓/×）；功能上覆盖 Excel 拖拽的换区与区内排序。
- **值字段条目化**（R6）：同一字段可挂多条值记录（F3 型「求和+计数」反解不回 cfg 的问题就此消除）；芯片 key、聚合下拉、菜单增删全部按**条目 id** 定位；改某条聚合走芯片上的聚合下拉，菜单里点聚合=追加/开关该条目。
- **cfg→spec 不走 `buildPivotSpec`**（R9）：面板走 `applyCfgToSpec`——用户在 Excel 里改过的值标题、关掉的总计/小计不会被冲掉；创建弹窗仍走 `buildPivotSpec`（行为不回退）。
- **面板不改总计/小计开关**（§5.2）：沿用原表设置。
- **应用与静态区写入同一撤销批次**：`applyPivotRespec` 全程在 `beginSheetpiUndoGroup` 里（点一次应用=一步撤销，e2e 实证）；定义不进撤销栈——撤销后保存按表头指纹丢弃定义（与创建/刷新同一既有口径，丢弃透出 onDrop 归 PV2-4 接线）。
- **快速连点「应用」**：按蓝本 R8 不移植 B1 settled 调度——应用期间按钮置灰 + 成功即关面板，第二次点击到不了；store 层同表互斥兜底给 `busy`。「排队」会让一次点击产生两个撤销批次，反而破坏「一次应用=一步撤销」，故用互斥不用队列。
- **Esc/关闭**：App 模态统一 Esc 链加 `pivotPanel` 档（在 showPivot 之后）；面板无遮罩（画布可交互），点面板外面=丢弃草稿关闭（字段菜单 portal 在 body 上，不算「外面」）。
- **工具条不给「信息」按钮**：会话表还没进 raw、PivotInfoModal 无结构可看；随 PV2-4（导入表进注册表）一起补（§5.1-B 的完整三按钮形态）。

### 测试

- **Node（test-chart-wizards.ts，+15 条 = 182/0，基线 167/0）**：`applyCfgToSpec` 只换四区/其余沿用 base（关掉的总计不被打开、自定义标题 `Summe von 销售额` 保留）/改聚合才重生成标题/入参 base 不被修改/改档结果过 validatePivotSpec；`cfgFromSpec` 反解四区与值条目（带 id）/源表头缺字段抛带字段名的错；**值字段条目化**：同字段双聚合两条记录过校验、cfg↔spec 往返不丢（不再按 field 去重）；cfg→spec→cfg 四区往返一致。
- **e2e 15.8a1（22 条）**：runTask 建会话表 → 选区命中浮现工具条（带表名，含 刷新/字段面板 按钮）→ 移出消失 → 打开面板 → 菜单把「季度」挪到行区 → **画布不动（草稿）**、面板预览按新四区重算 → 应用 → toast（报宿主表名+尺寸）→ 静态区重排（行标签|求和项 两级行小计：东区610/西区450/总计1060）→ 撤销一步回改前 → 重做 → 保存抓下载 → 解包对账：`rowFields count="2"` x=0,2、单值不写 `x="-2"`、dataField 原样、`location ref="A1:B8"`、缓存 `refreshOnLoad="1"`、`checkPivotPackage` 过。
- **e2e 15.8a2（19 条）**：面板四区按当前 spec 回填（芯片徽标 区域=行、季度=列）→ 角色互换草稿（画布不动）→ **取消**丢弃草稿（画布不变）→ 重开面板仍是原四区 → 再做互换 + 值芯片聚合下拉改 max 一起应用 → 行列互换后的静态区（行标签|东区|西区|总计；Q1 行 110/90/110、总计 200）→ 撤销回原（求和项 260）→ 重做再应用 → Esc 丢弃草稿（画布不变）。
- **e2e 15.8a3（14 条）**：菜单给「销售额」追加第二条值记录（计数）→ 值区两条芯片、预览两条值标题 → 画布不动 → 应用 → 多值布局逐格对拍（值标题行 求和项|计数项、东区 Q1 260/3、东区小计 610/6、总计行 1060/11）→ 撤销回单值 → 重做恢复。
- **门禁全绿**：`tsc --noEmit` 0 错；`test-pivot-create` **807/0**（基线 792+PV2-1 的 15）；`test-regress-assistant` **269/0**；`test-i18n` 22/0（pv2 键 zh/en 对称）；`test-ai-prompt-guard` 8/0（**基线未刷**，本次未碰 tasks/toolRunner/help 的中文行）；`test-confirm-undo` 61/0；`test-chart-wizards` 182/0。旁证全套：`test-pivot` 61/0、`test-pivot-package` 57/0、`test-pivot-getpivotdata` 49/0、`test-regressions` 121/0、`test-batch-ops` 182/0、`test-feature-toggles` 38/0、`test-convert` 退出码 0。
- **e2e 全量：489 ok / 11 FAIL**（PV2-1 基线 434 + 本包 55 条全绿；11 条 FAIL 与既有尾段抖动清单**逐条一致**：底部求和 pill/万元/亿元、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格；连续两跑结果一致）。
- 夹具先行：新 worktree 先 `npx tsx scripts/make-pivot-fixtures.ts` + `make-pivot-a-check.ts`（+ `make-test-xlsx.ts` / `make-big-xlsx.ts`）再跑门禁；e2e 用独立端口 5198 + 首跑预热（vite 冷启动重载断 CDP，第二跑为准）。
- **e2e 用例注意点（给后来者）**：①三段各自用**新快照 id**（`'pv2a-' + Date.now()`）并**剥掉基础快照里的 `__pivotDefs/__pivotUnitId/__pivots/__pivotRaw/__pivotEdited`**——否则会话 def 按 unitId 泄漏进新文档（工具条会命中之前段落遗留的表）、残留 `__pivots` 元数据会触发保存的「透视表剔除」确认弹窗（该弹窗没有 primary 按钮，15.7c2 式的 okBtn 选择器会扑空）；②源区域 range 给 `A1:D12`（11 行数据 + 表头）。

### 给 PV2-4 的接口说明（改档记录结构 / pivotStore 登记 API）

1. **改档记录 = 会话 def 本身，没有新记录结构**。`applyPivotRespec` 之后 `def.spec` 已是新四区、`def.header/rows/cols` 已按新渲染更新，仍走 `registerPivotDef(unitId, def)` 存进 `defsByUnit`；保存路径零改动——`getSnapshot` 注入 `__pivotDefs` → `attachCreatedPivots` 按新 spec 写出，`locationRef` 自动按新渲染尺寸（e2e 15.8a1 已实证 `location ref="A1:B8"` 随改档变化）。PV2-4 要做的只是给 `PivotSessionDef` 加 `origin:"imported"` / `partPath` / `styleTag` / `dataCaption`，并在摘旧接新时**复用同一条应用通道**——`applyPivotRespec` 按 `spec.name` 查 def，对 origin 不敏感。
2. **pivotStore 登记 API 面**：`registerPivotDef(unitId, def)`（按 name 覆盖）、`getPivotDefs(unitId)`（返回深克隆）、`applyPivotRespec({ name, nextSpec, unitId?, workbook?, lang?, readGrid? })` → `{ ok, name, sheet?, rows?, cols? }` 或 `{ ok: false, code: "not-found"|"host-missing"|"source-missing"|"busy"|"error", reason }`。
3. **选中工具条注册表**在 `App.tsx` 的 800ms 轮询 tick 里（`hasSummaryRef` + `getPivotDefs` + 选区相交，宿主表名+hostSheetId 双匹配）；PV2-4 把导入表并入时在这里追加 `parsePivotsFromRaw(raw)` 中 partPath 未被 def 替换的表（蓝本 §5.1-B），「信息」按钮也挂那里。
4. **面板打开前置校验**在 `App.openPivotFieldPanel`：读源 → `pivotFieldNames` → spec 引用的字段缺一即 `pivot.pv2.fieldGone` toast 且不开面板；PV2-4 的导入表入口需先过 §2.1 判定表（`importedSpec.ts`）再放行同一面板。
5. **e2e 编号**：15.8a1-a3 已用；PV2-4 从 **15.8a4** 起编（PV2-2 用 15.7c7+）。
6. **未做项**：蓝本 §7.3 门禁第 4 条（WPS macOS：改档保存产物打开自动刷新后布局与 app 一致）本包未跑——本包门禁按任务书为 Node+e2e 七项；三端对拍留给包收口/目验统一安排。创建弹窗（15.7c3）与既有透视段（65 条）零改动即绿。

---

## PV2-4 实施记录（P2b：导入表字段改档写回——摘旧接新）

- **分支 / commit**：`hz915/pv2-4`，集成分支 `hz915/pv2-2` + merge `hz915/pv2-3`（合并单独成 commit），实现提交紧随其后（同包第 2 个提交；报告提交视「每包 1-2 个提交」口径与实现同批）。
- **估时**：8-12 小时档（蓝本 §7.4 终审重估口径）。

### 集成分支与合并冲突解决（先做，单独 commit）

- `git checkout -b hz915/pv2-4 hz915/pv2-2` + `git merge hz915/pv2-3`：冲突两处，按「两包内容都保留」解决——
  1. `docs/pv2-report.md`：PV2-2 与 PV2-3 两节各自完整保留（PV2-2 节在前，中间加 `---` 分隔；pv2-3 侧文件尾部重复的「PV2-1 完成于」收尾行删去，语义已并入 PV2-2 节收尾句）；
  2. `scripts/e2e.py`：PV2-2 的 15.7c7/c7b 与 PV2-3 的 15.8a1-a3 都保留。**踩坑一处**：第一版 hunk 拼接把 15.8a 段落放到了 `finally:` 块里（pv2-3 侧的段落原本插在 15.7c6 与 15.7d 之间，而 git 把「15.7d 之后到文件尾」当成了公共尾部），语法合法但段落永不执行——首轮合并门禁 e2e 只有 449 ok（15.8a 段 0 条跑进），逐段比对才发现；重排到 `# 15.7d 大文件提示` 之前后 `python3 -c "ast.parse"` + 全量复跑才过。**给后来者：合并 e2e.py 后必须按段名 grep 顺序 + 全量跑数对账，不能只看语法**。
- i18n（PV2-2 用 `pivot.refresh.pv2.*`、PV2-3 用 `pivot.pv2.*`）与 pivotStore/App 无冲突，自动合并即对。
- 合并后门禁（合并 commit 上）：tsc 0 错；test-pivot-create 1053/0；test-chart-wizards 182/0；test-regress-assistant 269/0；test-i18n 22/0；test-confirm-undo 61/0。合并 commit 上的全量 e2e 没有跑成干净的一版：先撞上 hunk 拼接把 15.8a 段丢进 finally 的 bug（449 ok），重排修复后的复跑又与本包实现期的源码 HMR 叠加（502 ok / 13 FAIL，含 2 条本包 d1b 断言当时的写法缺陷）——**以实现提交上的干净全量复跑为准**（见「测试」节：PV2-2/PV2-3 全部段落零改动即绿）。

### 改动文件

| 文件 | 改动 |
|---|---|
| `src/pivot/pivotStore.ts` | ① `PivotSessionDef` 扩展（蓝本 §2.2）：`origin?: "created"\|"imported"`、`partPath`（原部件路径）、`styleTag`（原 `<pivotTableStyleInfo>`）、`dataCaption`；② 新增 **`dropReplacedImportedTables(snapshot, raw, defs)`**——摘旧接新第一步：对 `origin="imported"` 且带 partPath 的 def 逐张跑预检（表在 → 表头指纹 → 源在 → 网格抽得出 → 可渲染，与 attachCreatedPivots 同一条校验链），全过才把旧表部件（本体+rels+sheet rels 关系+Override+tables 元数据）从 raw 摘掉；**不可变**（返回新对象，入参不修改；无改档记录时原引用返回）；**缓存一律不动**（未引用的由 A 侧级联剔除、共享缓存其余表原封不动）；预检不过的 def 进 `failed`（不摘旧表，调用方移除注册表并透出原因）。**整区指纹补盲区**：改档可能只动四区而表头区与原表相同（F3 去一个行字段正是此形状）——撤销后表头指纹完全一致、预检抓不到，会错把新 spec 写进文件；def 加 `area`（整区指纹 `pivotAreaSignature`，仅导入改档 def 携带、computeRefreshedPivot 随渲染同步），预检在表头指纹之后补一道整区比对（`area-mismatch`）。relations 的 target 归一支持绝对/裸名/`../pivotTables/…` 相对形态（F3 实测是相对路径，首版漏了 `..` 段被测试抓住）；③ `applyPivotRespec` 加 `importedOrigin` 通道：def 不存在时按它合成基座 def（origin=imported + partPath/styleTag/dataCaption + hostSheetId；清旧区跨度 = location 跨度与上次应用内刷新尺寸取大），复用同一条 compute/render/写表/登记链路；第二次改档走既有 def 更新路径（origin 等字段随 clone 沿用）；④ `attachCreatedPivots` 写出时透传 `def.dataCaption / def.styleTag`（带回写）；⑤ `PivotSaveOutputInfo` 加 `droppedDefs`（attach 的 onDrop 收进回执） |
| `src/pivot/xml.ts` | `PivotWriteOptions` 加 `styleInfo`（蓝本 §2.3 已裁决策 §11-5）：给出时 `<pivotTableStyleInfo>` 按原属性写出（缺 name 不写 name 属性），缺省仍 PivotStyleLight16；`dataCaption` 既有选项直接用 |
| `src/pivot/preserve.ts` | `decidePivotPreservation` 加可选 `rawOverride`（蓝本 §3.4）：改档保存传摘旧后的 raw，确认框不会把被替换的旧表算进剔除清单 |
| `src/convert.ts` | `snapshotToXlsx` 接 `onDrop`（蓝本 §3.2 R17）：丢弃的 def（名/原因/origin）收进保存回执 `droppedDefs`，App 侧透出 |
| `src/App.tsx` | ① 保存两路（doSave 主路径 + 另存为）：`dropReplacedImportedTables` 预检 + 摘旧 → `decidePivotPreservation(…, dropped.raw)` → `snapForSave.__pivotRaw` 用摘旧后的对象；预检失败的 def 从注册表与 `snap.__pivotDefs` 都移除（attach 不重试、回执不重复报）并 toast「改档已失效／未能写入」（文件保留原表）；② `applyCreatedPivotSaveResult` 消费回执 `droppedDefs`：origin=imported 提示 `pivot.pv2.dropRespec`，会话表提示 `pivot.pv2.dropDef`（R17 不再静默）；③ 选中工具条注册表（800ms tick）并入导入表（蓝本 §5.1-B）：`parsePivotsFromRaw(raw)` 里 partPath 未被 def 替换的表按 location 跨度参与命中判定，raw 解析按对象身份缓存；`pivotBar` 状态扩为 `{name, origin, convertible}`；④ 工具条 UI 完整三按钮形态：会话表（含过户表）刷新｜字段面板｜查看，导入表只在可转换时给字段面板（不可转换给 查看，原因在信息卡）；⑤ `openPivotFieldPanel` 加导入表入口：判定表 1-11（`convertImportedPivot`）→ 源表按 sheetIds 解析 → 读源网格 → 第 12 条表头对账，全过才放行同一面板（baseSpec=转换 spec，source/host 换当前名），任一不过 toast 逐条原因不开面板；⑥ `onPivotBarRefresh` 对导入表带 `importedRaw`（单张刷新走 PV2-2 的导入分支） |
| `src/modals/PivotFieldPanel.tsx` | `PivotFieldPanelData` 加 `importedOrigin?`，应用时透传给 `applyPivotRespec`（面板其余零改动） |
| `src/agent/toolRunner.ts` | `pivot_op list` 去重（蓝本 §7.4）：改档过户的表已在会话 defs 里，不再按导入表重复列出（会话行=改档后新结构，导入行=旧结构，两行同屏会误导） |
| `src/i18n/zh-CN.ts` / `en-US.ts` | `pivot.pv2` 块同增 3 键：`dropRespec`（改档已因源变化失效，文件保留原透视表）、`dropRespecKeep`（未能写入，保留原表）、`dropDef`（定义未写入，静态区被撤销或改动） |
| `scripts/test-pivot-create.ts` | 新增 `testImportedRespecStripAttach`（52 条，见下） |
| `scripts/probe-pv24-strip-attach.ts`（新增） | 摘旧接新探针：终审 §2.2 两场景的产品代码复跑 + 共享缓存 + 撤销失效透出（输出即报告证据） |
| `scripts/e2e.py` | 新增 **15.7d1**（摘旧接新主链 23 条）与 **15.7d1b**（改档撤销失效透出 6 条），插在 15.8a3 之后、15.7d 之前；任务书指定 d1 起编（c7/c8 已占） |

### 语义要点（与蓝本已裁决策对齐）

- **摘旧接新，不做原部件重写**（§11-7 终审自裁）：改档的导入表保存时摘掉旧 pivotTable 部件与全部接线（parts/rels/relations/contentTypes/tables 元数据），由 `attachCreatedPivots` 按 spec 走 v1 写出器接新部件（配新缓存，v1 形状 saveData=0）。陈旧 records 不残留：旧缓存没人引用时 A 侧既有级联剔除（含它的 records）。**缓存一律不摘不补**——共享缓存场景其余表逐字节不变（探针场景 2 实证），杜绝终审 R3 指出的「共享缓存被改坏」。
- **改档即过户**（§2.2）：面板对导入表第一次「应用」就登记 `origin:"imported"` 的会话 def（复用 applyPivotRespec 同一条通道，importedOrigin 只管合成基座 def）；此后刷新走会话分支、注册表按 def 去重、pivot-list 只列一次（origin=session）。保存时预检过 → 摘旧接新 → 回执以输出文件重提取的 raw 为准、def 清掉（与创建表同一生命周期，无「改档记录」这个中间形态——终审 R3 的第 4 条生命周期缺口由此闭合）。
- **预检不过 = 不摘旧表 + 作废透出**（§2.2 兜底行 / §3.4）：改档后撤销静态区（指纹不符）是最常见路径——保存时旧表原样保留、改档 def 从注册表移除、toast「改档已失效（静态区被撤销或源数据变化），文件保留原透视表」（终审自裁项 §11-12「不再静默」的导入表面）；会话表的同类丢弃走 attach 的 onDrop 回执（`droppedDefs`）提示「定义未写入」。
- **带回写**（§11-5 已裁）：`styleTag` 与 `dataCaption` 进 def、写出器透传原样写出——用户在 Excel 里换的样式、改的「值」标题不被重排冲掉（Node 用例用「改成 Medium9/stripes=1/Values」的部件实证写出器没有吃掉它）。
- **session 与 imported 两路在保存链路的分工**（任务书第 3 条）：会话表 defs → attachCreatedPivots 直接接新部件（现状不动）；导入改档表 → 先 dropReplacedImportedTables（预检+摘旧）再走同一条 attach；A 路只认摘旧后的 raw、零改动。互不干扰的保证 = 摘旧只动 `origin="imported"` 的 def 指向的部件路径。
- **确认框口径**：`decidePivotPreservation` 收摘旧后的 raw，被替换的旧表不进剔除清单、不触发确认弹窗（蓝本 §3.4 锚点表第 1 行）。

### 测试

- **Node（test-pivot-create.ts，+52 条 = 1105/0，基线 1053/0）**，新组 `testImportedRespecStripAttach`：
  - `dropReplacedImportedTables`：无改档记录 → 原引用原样返回（逐字段相同）；只有会话 def → 同上；入参 raw 深比对未被修改；预检过 → parts/relations/contentTypes/tables 逐面摘除、缓存元数据不动、返回新对象；预检不过（撤销后指纹不符）→ 不摘、`failed` 带 `host-header-mismatch` + `origin:"imported"`；**整区盲区用例**：只把新布局一个数据区格子改回原表标签（表头指纹仍一致）→ `area-mismatch`、raw 原样；
  - 改档 → 保存 → 输出对账：旧部件摘除后新部件仍为 `pivotTable1.xml`、`rowFields=[产品]`、`colFields=[季度,-2]`、location 按新渲染尺寸（A3:K10）、缓存 saveData=0+refreshOnLoad=1+worksheetSource、`checkPivotPackage` 零错误、回执 count=1 无 droppedDefs、静态区回读新布局且旧区域行清干净无残迹；
  - 带回写差异：部件补丁成 `dataCaption="Values"` + `PivotStyleMedium9/stripes=1` → def 带上、输出原样写出（缺省值是 值/Light16/stripes=0，不吃掉即证透传）；
  - 共享缓存：合成两表一缓存 raw，只摘改档表——另一张部件与 rels 逐字节不变、共用缓存逐字节不变、tables/接线只摘一条；
  - F4 全链：只改档表 1 → 保存 → 表 2 部件逐字节不变、缓存 2 原样回注（refreshOnLoad 补丁）、整包自检过、detect 2 张；
  - 失效透出两路：会话表撤销 → `snapshotToXlsx` 回执 `droppedDefs`（host-header-mismatch）；导入表改档撤销 → 回执 `origin:"imported"`、输出保留原部件（rowFields 两字段）、整包自检过。
  - 合计 **+55 条 = 1108/0**（基线 1053/0）。
- **探针（probe-pv24-strip-attach.ts，三场景全 PASS）**：场景 1 摘旧（F3 改档保存链 61ms：rowFields=[x=1]、locRef=A3:K10、缓存补丁、静态区回读 产品A、整包零错误、不可变=原 raw 仍含旧表）；场景 2 F4 双表（24ms：表 2 部件逐字节不变、缓存 2 原样、新部件 pivotTable3.xml rowFields=[x=1]、detect 2）；场景 3 撤销失效（13ms：**整区指纹抓到 area-mismatch**、预检失败 def 从保存快照摘掉（App 同款）、输出只保留原表 1 张、整包零错误、raw 未被污染）。
- **e2e 15.7d1（23 条）/ 15.7d1b（6 条）**：d1 = F3 导入 → 选区命中导入表工具条浮现（三按钮）→ 面板过判定表打开（行区回填 区域+产品）→ 草稿期画布不动 → 行区去「区域」→ 应用（toast/面板关）→ 静态区按新布局（行标签|求和项 双值、A6=产品A）→ 旧区域行清干净（A11/A21 空）→ **pivot-list 只列一次 origin=session** → 保存抓下载 → 解包：新部件 pivotTable1.xml、rowFields=[产品]、colFields=[季度,-2]、location=A3:K10、缓存 saveData=0+refreshOnLoad=1、摘除表独占的旧缓存不回注（cache=1/wb=1）、整包自检过。d1b = 改档 → 应用 → 撤销一步回原布局 → 保存 → toast「改档已失效 + PivotTable1」、文件保留原部件（rowFields 两字段）、整包自检过。
- **门禁全绿**：`tsc --noEmit` 0 错；`test-pivot-create` **1108/0**；`test-chart-wizards` 182/0；`test-regress-assistant` 269/0；`test-i18n` 22/0；`test-ai-prompt-guard` 8/0（**基线未刷**，本次未碰 tasks/toolRunner/help 的中文行）；`test-confirm-undo` 61/0；旁证：`test-pivot` 61/0、`test-pivot-package` 57/0、`test-pivot-getpivotdata` 49/0、`test-convert` 退出 0、`test-batch-ops` 182/0、`test-regressions` 121/0、`test-feature-toggles` 38/0；全量 e2e **533 ok / 11 FAIL**（= 合并基线 502 + 本包新段 29 条 d1/d1b 全绿 + PV2-3 已入基线的 55 条；11 条 FAIL 与既有尾段抖动清单**逐条一致**：底部求和 pill/万元/亿元、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格；比较口径=失败清单逐条比较，蓝本 §1.3）。
- 夹具先行：`make-pivot-fixtures.ts` + `make-pivot-a-check.ts`（+ `make-test-xlsx.ts` / `make-big-xlsx.ts`）；e2e 独立端口 5198 + 首跑预热。

### 蓝本裁剪与偏差（实施 vs §7.4 详设）

1. **e2e 段位用 15.7d1/d1b，不是 §7.4 写的 15.7c8**：任务书裁定「c7/c8 已被占，从 15.7d1 起编」；PV2-3 报告曾建议 15.8a4，以任务书为准。
2. **蓝本 §3.4 的「组保存快照」锚点行号有漂移**（PV2-3 并入后 App.tsx 行号整体后移）：按语义锚点（`decidePivotPreservation` 调用点 + `snapForSave` 构造）落位，两处（doSave / 另存为）都改。
3. **`dropReplacedImportedTables` 放在 pivotStore.ts 而非 preserve.ts**：预检要用 hostMatchesPivotHeader / pivotGridFromSnapshot / renderPivotFromGrid（都在 pivotStore），避免循环 import；PivotRaw 类型本就以 type-only 从 preserve 引入。
4. **工具条「信息」按钮的文案用既有 `pivot.view`（查看）**：与提示条的同类按钮（打开同一个 PivotInfoModal）保持同一词汇，不新增键；蓝本 §5.1-B 的「信息」按语义落地。
5. **`test-pivot.ts` 的「T3 变体」保存链路场景未另加**：蓝本 §7.4 建议在 test-pivot.ts 补，实际已由本包 test-pivot-create.ts 的 F3/F4 全链用例（含 A-T3 同族的「源被改过」夹具族）覆盖同一保存链路面，避免同构用例双份维护。
6. **e2e 15.7d1b 的两处断言修法（给后来者）**：① 撤销判别格要用**数据区**（F3 形状改档前后表头区完全相同，A4/A5 无判别力，用 A6：旧=华北/新=产品A）；② 失效 toast 在保存预检时弹出、随后被「已下载」toast 顶掉——轮询要边等对话框边抓 toast（150ms 级），不能用「先等 600ms 点确认、再轮询」的顺序写法。
5. **WPS macOS 改档产物打开自动刷新对拍未跑**（蓝本 §7.4 门禁第 4 条）：任务边界「WPS 对拍留收口」；Node/e2e 层的「静态区与 XML 同一布局」已对账。

### 给 PV2-5（页字段）/ PV2-6（值显示方式）的接口与注意点

1. **改档通道**：`applyPivotRespec({ name, nextSpec, importedOrigin? })`——def 已存在（会话表或过户表）时 `importedOrigin` 会被忽略；第一次对导入表改档必须带 `importedOrigin`（partPath 必填，hostSheetId/span 强烈建议）。PV2-5 给面板筛选区加下拉后，导入表的页字段改选沿用这条通道即可；`pageFieldItems` / `multipleItemSelection` PV2-2 已解析好。
2. **写回面**：PV2-5/6 改动 spec 后无需碰保存链路——摘旧接新按 def.spec 全量写出；若需要新的写出器选项（如 `numFmtId`、`showDataAs` 的 baseField/baseItem），在 `PivotWriteOptions` 加字段、`applyPivotRespec` 的 def 里加携带字段、`attachCreatedPivots` 透传三步即可（styleTag/dataCaption 是现成样板）。
3. **判定表会卡住带筛选的导入表面板**：§2.1 第 11 条（page-field-filtered / firstHeaderRow>1）目前判只读——PV2-5 开放页字段改选时记得同时放开判定表第 11 条与 `openPivotFieldPanel` 的放行口径，否则面板进不去。PV2-6 的 showDataAs 同理（第 1 条）。
4. **e2e 编号**：15.7d1/d1b 已用；PV2-4 没占 15.7d2+（那是既有段落）。后续包从 15.7d45 起编（15.7d44 已存在）或续 15.8b，注意 PV2-3 报告说的 15.8a4 起编已作废。
5. **撤销失效透出的文案键**：`pivot.pv2.dropRespec / dropRespecKeep / dropDef`——PV2-5/6 若引入新的丢弃路径（如页字段重选后撤销），复用这三个键即可，不要再造。
6. **`importedRefreshSizes` 的口径**（PV2-2 遗留接手点）：纯刷新的「清旧区取大」仍按 partPath 记忆尺寸；改档过户后 def.rows/cols 接管（refreshPivot 的会话分支），Map 里的旧条目不再被读（partPath 相同也不会命中——importedTargets 已按 sessionNames 排除过户表）。

---

---

## PV2-5 实施记录（P3：页字段筛选生效——compute 过滤 / 页字段行 / @item 写回 / 面板与画布下拉）

- **分支 / commit**：`hz915/pv2-5`，基于 `hz915/pv2-4`（`280d497`）；实现提交一个 + 本报告提交紧随其后（符合「每包 1-2 个提交」）。
- **估时**：11-17 小时档（蓝本 §7.5；探针先行 + 全链实现 + 门禁）。

### @item 语义探针（先行，任务书第 1 条）

`scripts/probe-pv25-pagefield.ts`（13 ok / 0 FAIL，实跑记录即证据），对拍对象 = 仓内 POI 真实存盘样本 + F5 夹具 + 手写乱序 XML：

1. **`pageField@item` 是两层间接**：指向该字段 `pivotField <items>` 列表里的位置，再经 `<item@x>` 才到 `pivotCacheDefinition sharedItems` 下标。恒等项表下两层恰好相等（F5-page-selected：item=0 → Q1，与静态区页值格一致）；乱序项表下不相等（手写 `<item x="2"/><item x="0"/>` + item=0 → Q2 而非 Q1）。**读链路必须走两层间接，写回恒等项表可直接写共享项下标**（我们的写出器恒写恒等序）。
2. **多选编码**：`pivotField@multipleItemSelectionAllowed="1"` + `<item h="1">` 隐藏项、`pageField` 不带 `item`——选中集合 = 共享项全集 − 隐藏项（POI 真实样本：3 项 − 1 隐藏 = 2 可见，`<d>` 日期共享项同规则）；全可见 =（全部）。
3. **页字段行版式**：POI 样本（Tabelle3：A1=Field3、B1=(Mehrere Elemente)，同一行横排，第 2 行空，`ref="A3:B6"` 不含页行）与 G-B 的 WPS 实测（`docs/pivot-gb-wps-macos.md` C6：A1=季度、B1=(全部)▼、静态区下移约 2 行）一致——**横排「字段名、当前值」两格**，蓝本 R14 口径。F2/F5 组的竖排占位（A1/A2）是 v1 夹具自己的写法（ref 外静态格、无语义），读入不依赖它。
4. **标签归一**：布尔共享项 XML 里是小写 true/false，界面/引擎标签是 TRUE/FALSE（映射时归一）；空白共享项 `<m/>` 对应 `pivot.blankLabel` 文案。
5. **两种编码可区分**：行/列字段上的 `h="1"` 是标签筛选（仍不支持，判定表第 6 条对行/列字段不变）；页字段上的隐藏项/项序是选中项编码的一部分（第 6 条对页字段放开）。

### 改动文件

| 文件 | 改动 |
|---|---|
| `src/pivot/model.ts` | `PivotSpec.filterSelections?: Record<string, PivotFilterSelection>`（`string \| string[] \| null`；缺省 = 全部，向后兼容）；`pivotSharedItemText`（共享项→显示标签的统一归一）；`pivotFilterSelectionActive`（是否带生效选中项） |
| `src/pivot/compute.ts` | `computePivot` 按选中项标签先筛数据行再聚合（单选=相等、多选=包含、空白项与轴单元空白键同文案匹配；能力校验仍在未过滤源上；`dataRows` = 过滤后行数）；`labels` 增 `pageAll/pageMulti`；导出 `pivotAxisLabels`（下拉选项与 compute 同一套归一/排序） |
| `src/pivot/render.ts` | `PivotRenderResult.pageCells`（r=−2 一行横排、每页字段「字段名、当前值」两格；无 filters 为空数组）；`pivotPageFieldDisplayText`（null→全部、数组→多项、单选→标签）；**结果区几何零改动**（rows/cols/headerRows/estimatePivotLayout 不动，蓝本 R14） |
| `src/pivot/xml.ts` | 写回：单选 `<pageField fld=i item=k/>`（k=共享项下标）；多选 `pivotField@multipleItemSelectionAllowed="1"` + 未选中共享项打 `h="1"`；无选中维持 v1 金样板逐字节不变；选中标签不在共享项里（源数据已变）**抛错拒绝写出**（不静默把筛选放大成全部）；`PivotWriteOptions.blankLabel`（m 项匹配用，缺省认 zh/en 文案） |
| `src/pivot/parse.ts` | 解析补充（探针两层间接的读侧）：`cacheField` 的 `sharedItems` 值清单（含 `<d>` 日期项）、`pivotField <items>` 的 `itemsX/itemsHidden` 序列；`ParsedPivot.cacheSharedItems`（与 sourceFields 同序） |
| `src/pivot/importedSpec.ts` | **判定表第 11 条放开**（PV2-5 的核心口子）：新增 `resolvePageFieldSelection`——单选 @item 走两层间接（乱序项表可读）、多选隐藏项解析成可见项数组、全可见→null；单选带隐藏项 / item 越界 / 缺共享项清单 → 保守只读（11）；**第 6 条对页字段不再触发**（页字段 `<items>` 的隐藏/乱序是选中项编码，行/列字段照旧）；转换 spec 带出 `filterSelections` |
| `src/pivot/pivotStore.ts` | ① `writePivotRenderToSheet` 加 `pageCells`（写 ref 上方页行+空行两排，空排清旧文本）与 `clearTopRows`（清旧区向上多清两行）选项——**导入表纯刷新两个都不传**（页字段行原样保留，§2.1 第 11 条口径）；② `createPivotTable`：带 filters 的表锚点下移两行（`shiftHostCellForPageFields`，A1→A3 与 Excel 新建起点一致）、写页行、def 带 `anchorLifted`/带选中项时带 `area`；③ `refreshPivot` 会话分支：旧表带页字段清到页行、新 spec 带页字段写页行；④ `applyPivotRespec`：改档**加上页字段**的锚点迁移（`anchorLifted` 防删了再加反复下移漂移；迁移前检查上方两行是否被占用，占用拒绝本次应用并提示）、同款清/写页行；⑤ `computeRefreshedPivot`：带生效选中项的 def（含会话表）留整区指纹 `area`；⑥ `attachCreatedPivots`：def 带 `area` 时补整区比对（页字段改选只动数据区、表头可能不变——撤销后只有整区比对能识别），写出器透传 `blankLabel` |
| `src/features/pivotWizard.ts` | `PivotCfg.filterSelections`（键=字段下标字符串）；`buildPivotSpec` / `applyCfgToSpec` / `cfgFromSpec` 三处映射（字段换区后旧选中作废；`applyCfgToSpec` 显式覆盖该键防 base 遗留渗透） |
| `src/modals/PivotZoneEditor.tsx` | 筛选区芯片带原生 `<select>`（`.pivot-filter-select`：全部 + `pivotAxisLabels` 标签清单 + 多选态显示禁用「(多项)」）；新增 `grid` prop（创建弹窗与面板都传）；**摘除「筛选字段暂不参与计算」角标**（`pivot.modal.filterHint`，P3 起筛选参与计算——蓝本 §1.3 既有口径的摘除项） |
| `src/modals/PivotModal.tsx` / `PivotFieldPanel.tsx` | 各传 `grid` 一行 |
| `src/App.tsx` | ① 选中工具条注册表：带页字段的表把**锚点上方两行也算表的范围**（§5.4「页字段值格也算这张表的范围」）；选中的是页字段**值格**时 `pivotBar.page` 带下拉元数据（会话表选项=当前源网格 `pivotAxisLabels`（按 name/field 记忆化），导入表选项=缓存共享项标签）；② 工具条原生下拉 `.pivot-page-select`，改选即 `applyPivotRespec`（一个撤销批次；多选态从下拉改选塌缩成单选编码）；③ `prepareImportedPivotEdit`：把 `openPivotFieldPanel` 的导入表判定/源解析/表头对账抽成共用（面板与画布下拉同一条放行口径）；④ `onPivotBarPageSelect` 处理器 |
| `src/App.css` | 只追加 `.pivot-page-select` / `.pivot-filter-select` |
| `src/i18n/zh-CN.ts` / `en-US.ts` | 同增 `pivot.pageAll`（(全部)/(All)）、`pivot.pageMulti`（(多项)/(Multiple Items)）、`pivot.pv2.pageAreaOccupied`（迁移占用拒绝）、`pivot.pv2.pageField`；改值 2 处（pv2 期键，不在守卫基线内）：`pivot.refresh.pv2.reason.pageFieldFiltered`（「选中项无法解析」）、`pageFieldFilteredRef`（「暂不支持」——「随后续版本开放」的措辞随 P3 落地作废）；**删键 1 对**：`pivot.modal.filterHint`（语义已反转） |
| `scripts/make-pivot-fixtures.ts` | **F6 页字段选中项组**：`F6-page-multi.xlsx`（多选编码：multipleItemSelectionAllowed + 隐藏 Q2、页行 B1=(多项)、静态区=可见项过滤值，与真实 Excel 存盘同形状）；`F5-page-selected` 静态区改为 Q1 过滤后的值（真实 Excel 存盘的是过滤后静态区——原「未过滤静态区」是 P1/P2 只读时代的形状）；`recordsOf` 提升为模块级供 F6 复用 |
| `scripts/probe-pv25-pagefield.ts`（新增） | @item 语义探针（结论见上节） |
| `scripts/test-pivot-create.ts` | 新增 PV2-5 组 5 块 +91 条（compute 过滤/axisLabels/pageCells/XML 写回与解析往返/importedSpec 合成用例/锚点+area+attach 整链）；夹具期望更新（F5-page-selected 可转换 + filterSelections 断言 + 静态区对拍、F6 多选=全集−隐藏、POI 表 2 原因清单随之收窄） |
| `scripts/test-chart-wizards.ts` | cfg↔spec 选中项往返 +9 条（下标键↔字段名键、字段换区作废、多选数组、无选中不带键、buildPivotSpec 带选中项） |
| `scripts/e2e.py` | 新段 **15.8b1**（17 条）与 **15.8b2**（19 条），插在 15.7d1b 之后、15.7d 之前 |

### UI 行为（任务书第 3 条口径）

- **面板筛选区**：每个页字段芯片带原生下拉（(全部) + 选项清单）；多选态的导入表显示禁用的「(多项)」，从这里改选任意项/全部会塌缩成单选编码；草稿 + 「应用」既有通道不变。
- **画布基础下拉**（已裁口径，无贴格 Popover）：选区落在页字段**值格**（页行横排的偶数格）→ 工具条出现该字段的原生下拉，改选即重算重绘（走 `applyPivotRespec` 既有通道，一个撤销批次）；选区落在页行但不是值格 → 工具条出现但无下拉。
- **创建弹窗**复用同一 `PivotZoneEditor`，创建时选页字段项即生效（锚点自动 A3 起）。

### 测试

- **Node**：`test-pivot-create` **1196/0**（基线 1105 + 91）；`test-chart-wizards` **191/0**（基线 182 + 9）。探针 13/0。
- **e2e**：15.8b1（会话表：带页字段创建 → 页行 A1/B1、锚点 A3 → 选页值格 B1 → 工具条下拉 → 选 Q1 即应用（1060→480，东区 260/西区 220）→ 撤销回 1060+(全部)、重做回 480 → (全部) 往返 → 保存解包 `pageField@item="0"` + `location ref="A3:B6"` + 整包自检）；15.8b2（导入表：F5-page-selected 单选 Q1 → 下拉改 Q2 即过户改档 → 静态区按 Q2 重算、旧竖排占位清掉、撤销一步回 Q1 值 → 保存解包 `item="1"`（Q2 共享项下标）+ 摘旧接新整包自检；F6-page-multi 多选 → 页行 (多项)、下拉 (多项) 禁选、工具条刷新可转换、刷新值与夹具静态区一致）。两段 36 条全绿。
- **门禁全绿**：`tsc --noEmit` 0 错；`test-pivot` 61/0、`test-pivot-package` 57/0、`test-pivot-getpivotdata` 49/0、`test-convert` 退出 0；`test-regress-assistant` 269/0；`test-confirm-undo` 61/0；`test-i18n` 22/0；`test-ai-prompt-guard` 8/0（**基线未刷**，本次只动了 pv2 期新键与 i18n 文件，不碰 tasks/toolRunner/help 中文行）；旁证：`test-regressions` 121/0、`test-batch-ops` 182/0、`test-feature-toggles` 38/0、`test-assistant-api` 94/0。
- **e2e 全量：568 ok / 11 FAIL**（= 基线 533 + 本包 36 条全绿；11 条 FAIL 与既有尾段抖动清单**逐字节一致**（连续两跑 md5 相同）：底部求和 pill/万元/亿元、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格；比较口径=失败清单不比通过数，蓝本 §1.3）。
- 夹具先行：全套 `make-pivot-fixtures.ts`（+F6）+ `make-pivot-a-check.ts` + `make-test-xlsx.ts` + `make-big-xlsx.ts`；e2e 独立端口 5198 + 首跑预热。

### 蓝本裁剪与偏差（实施 vs §7.5 详设）

1. **`filterSelections` 值类型扩为 `string | string[] | null`**（蓝本写 `string | null`）：任务书第 2 条要求「多选按 multipleItemSelectionAllowed」+ 页行显示「(多项)」，蓝本的 string 装不下多选语义；数组=显式选中清单（写回即 Excel 的隐藏项编码），探针 C2 实测语义一致。
2. **判定表第 6 条对页字段放开**（蓝本第 6 条覆盖行/列/页三轴）：页字段的隐藏项/项序是选中项编码（探针 C1/C2 区分了两类编码），两层间接解析使其可安全读取；行/列字段照旧只读。写回恒等序的前提不受影响（写出器恒写恒等序）。
3. **下拉选项来源**：面板/会话表画布下拉按当前源网格取标签（`pivotAxisLabels`，与 compute 过滤同一套归一，源数据改动后不过期）；导入表画布下拉按缓存共享项（同步可得，探针口径）。蓝本 §5.4 只写了「缓存 sharedItems」一种来源。
4. **e2e 段位用 15.8b1/b2**：任务书写「从 15.7d2 起编」，但 15.7d2 已被既有段（智能侧边栏）占用（15.7d40-44 也在）；按 PV2-4 报告给出的备选「续 15.8b」落段。
5. **迁移占用守卫**（新增，蓝本未列）：改档给无页字段的表**加上**页字段时，锚点下移前检查上方两行是否已有内容（共享表上的导入过户表尤其可能撞内容），占用则拒绝本次应用并提示 `pivot.pv2.pageAreaOccupied`；`anchorLifted` 标记防「删了再加」反复下移漂移。
6. **F5-page-selected 静态区改判**：夹具原静态区是「未过滤值」（P1/P2 只读时代的自洽形状），PV2-5 起该表可转换、刷新按 Q1 过滤——夹具静态区改为过滤后的值，与真实 Excel 存盘形状一致（Node 静态区对拍由「跳过」变「通过」）。
7. **e2e 排障备注（给后来者）**：①r""" 段里的 JS 正则必须单反斜杠；经 `+ PV2_DATA_JS + """` 拼接的**尾段是非 raw**，`\\/` 才合法（15.8a1/15.8b1 尾段模式）——拼接前段与整段 raw 的转义规则相反；②vite transform 缓存可能漏掉编辑（served 模块是旧版）：e2e 结果与源码行为对不上时先 `curl :5198/src/<模块>.ts` 核对服务内容，`--force` 重启 vite 再跑；③导入表段落加载快照后活动表是源数据表，工具条断言前要先 `setActiveSheet(透视表)`。

### 给 PV2-9 收口的 WPS / Excel 对拍点（本机无 WPS/Excel，全部留收口）

1. **@item 选中项**：本包产物（15.8b1/b2 的保存件）在 WPS/Excel 打开自动刷新后，页字段下拉当前项 = app 所选（Q1/Q2），值矩阵一致；切一个别的项存盘，回 app 刷新判定仍可转换。
2. **多选编码**：F6-page-multi 在 WPS/Excel 打开 → 页字段显示「(多项)」态、可见集合 = 全集 − 隐藏项；app 里从多选塌缩成单选的产物（写 `pageField@item`）打开后选中项一致、无修复弹窗。
3. **页字段行版式**：锚点下移两行的会话表产物打开后页行在 ref 上方两行横排、第 2 行空；location 不含页行（POI/WPS 同款）。
4. **空白项**：带空白值的源，选「(空白)」产物在 Excel 刷新后只剩空白行（`item` 指向 `<m/>` 共享项）。
5. G-B 遗留的「WPS 筛选弹层合成输入即逝」不影响本包：本包对拍走存盘文件，不需要在 WPS 里驱动下拉（若要补驱动路径，参考 G-B C6 的四路尝试记录）。

---

*PV2-5 完成于 2026-12-17；PV2-6（值显示方式）在 pv2-4 合并基线上并行开工（冲突面：App.tsx 工具条、i18n pivot.pv2 块、importedSpec 判定表）。*
---

## PV2-6 实施记录（P4a：值显示方式常用档）

- **分支 / commit**：`hz915/pv2-6`，基于 `hz915/pv2-4`（`280d497`）；代码提交一个、本报告提交紧随其后（同包 1-2 个提交口径）。
- **估时**：8-12 小时档（蓝本 §7.6 / 终审 R11 重估口径）。

### 改动文件

| 文件 | 改动 |
|---|---|
| `src/pivot/model.ts` | ① `PivotValueSpec` 增加 `showDataAs?`（token 与 OOXML ST_ShowDataAs 一致：`normal / percentOfTotal / percentOfRow / percentOfCol / difference`——% of 列的 XML token 是 `percentOfCol`）与 `baseField? / baseItem?`（difference 档的基准字段名/基准项标签）；② `normalizeShowDataAs(raw)`：XML 原值 → 支持档规范 token，不支持返回 null（parse 判只读的依据）；③ `PIVOT_PERCENT_NUMFMT = "0.00%"`（render 与 XML numFmtId=10 共用口径）；④ `validatePivotSpec` 增加档位校验：档位必须在常用五档内，difference 必须带基准字段（行/列字段）与基准项 |
| `src/pivot/compute.ts` | 值显示方式的纯函数后处理（蓝本 §4「聚合值保留、显示值另出」）：聚合矩阵算完后，对带档条目逐格算显示值进新字段 `PivotComputedRow.displayValues`（与 columns 对齐；无档位省略）。**分母口径**：总计百分比=「总计行×总计列」合计（`grandTotal.rowTotals[vi]`，列总计开关关闭也存在）；行百分比=本行行总计；列百分比=本列列总计（总计行该格）。差异档沿基准字段找基准格：行轴按「该层标签替换为基准项」找行键（visit 时记录每行路径键 + 按层建「标签→键」映射，同层同标签不同键判歧义不找基准）；列轴直接换基准列（同值字段、非总计列里找列标签=基准项的那列）；基准格不存在（缺失组合）或聚合 null → 显示 null（空白），基准行自身=差 0，总计行行轴无路径 → 空白、列轴可算（列差）。**除零**：分子 null → null；分母 0/null → 显示 `"#DIV/0!"`（不静默算 0%）。另导出 `pivotAxisLabels(grid, col)`（源列去重标签、展示序排序）给差异档基准项下拉 |
| `src/pivot/render.ts` | ① 数据格写显示值（`row.displayValues ?? row.values`），renderBody 同步；② 百分比档（总计/行/列）的数据格带 `style.numFmt = "0.00%"`（bold 等既有样式合并保留），差异/无档位不带；③ 列宽按显示文本量（百分比格把 `0.2452…` 换算成 `"24.53%"` 再量，避免列被裸小数拉宽） |
| `src/pivot/xml.ts` | `dataField` 写出：`showDataAs`（非 normal 档）+ **百分比档 `numFmtId="10"`**（内置 0.00%；终审 R11：不写它 Excel 刷新后显示 0.1234 而不是 12.34%）。**落点=CT_DataField@numFmtId**（openpyxl 模型同序、按值字段各写各的——「同一源字段挂多个值字段」不冲突，蓝本担心的 pivotField 落点实为轴字段项格式的另一事，POI 样本里 `pivotField@numFmtId` 属后者）。attribute 顺序照 F5 夹具/真实形状：`name fld subtotal showDataAs baseField baseItem numFmtId`。difference 档写基准的真实下标：baseField=字段下标，baseItem=基准项标签在 sharedItems 首现序里的下标（找不到标签直接抛错——源数据变了就拒写，不静默错位）；其余档沿用 `baseField="0" baseItem="0"`（F5-showdataas 夹具同款缺省形状） |
| `src/pivot/parse.ts` | ① `parseCacheDefinitionDetail` 抽 sharedItems 项值（`PivotCacheFieldDetail.sharedItemValues`，s/n/d/b 取 v 首现序）；`ParsedPivot.cacheFieldItems` 带出（差异档导入解析基准项用）；② **判定第 1 条放宽**（蓝本 §4 联动效应）：`showDataAs` 只对不支持档（percentDiff / runTotal / index / parent 系等）报 issue——常用五档不再判只读；difference 的基准可解性归 importedSpec 转换判定补查 |
| `src/pivot/importedSpec.ts` | ① 支持档带进 spec：`percentOfTotal/Row/Col` 只带档位；`difference` 补基准解析——baseField 下标 → 缓存字段名（须是行/列字段）、baseItem 下标 → `cacheFieldItems` 项标签（越界/特殊值 1048832+ 的 previous/next 编码未对拍，一律判只读并给 rule-1 原因，终审 R11 ◐）；② 值区抽查比对（夹具实测）含档位 |
| `src/pivot/pivotStore.ts` | `writePivotRenderToSheet` 一行：列数字格式回填让位于渲染自带 numFmt——纯刷新的格式保留（R18）不覆盖百分比列的 0.00%，否则刷新后显示裸小数（R11 同源问题） |
| `src/features/pivotWizard.ts` | ① `PivotCfg.values` 条目增加 `showDataAs? / baseField?（字段下标）/ baseItem?（标签）`；② `buildPivotSpec` / `applyCfgToSpec` / `cfgFromSpec` 三条映射：cfg 下标 ↔ spec 字段名互转；cfg 条目没带档位时沿用 base 同字段同聚合条目的档位（面板没动它就不改）；创建弹窗与面板同支持 |
| `src/modals/PivotZoneEditor.tsx` | 值芯片加「值显示方式」下拉（`.pivot-sda-select`，样式复用 `.pivot-agg-select` 零新增 CSS）：无计算 / 总计的百分比 / 行汇总的百分比 / 列汇总的百分比 / 差异…，外加一条**禁用项明示「差异百分比 / 父级汇总百分比等档暂不支持」**（不静默错算，蓝本 §10 边界）；选「差异」立即落默认基准（第一个行列字段的第一个项，预览即刻可算），芯片内展开基准字段（`.pivot-sda-basefield`，行/列字段）与基准项（`.pivot-sda-baseitem`，源列去重标签）两个下拉，换基准字段自动重置基准项；差异档配置不完整时警示条（`pivot.pv2.sdaNeedBase`）；**预览格按 numFmt 显示**（百分比格 `(v*100).toFixed(2)%`，与静态区一致——预览 cell.v 是裸小数，直接 String 会显示 0.2452…）；新 prop `grid`（基准项标签取源列），PivotModal / PivotFieldPanel 各传一行 |
| `src/i18n/zh-CN.ts` / `en-US.ts` | `pivot.pv2` 块同增 10 键（`sda / sdaNormal / sdaTotal / sdaRow / sdaCol / sdaDiff / sdaUnsupported / sdaBaseField / sdaBaseItem / sdaNeedBase`）；`pivot.info.reason.showDataAs` 措辞改为「暂不支持应用内刷新」语义（放宽后它只对不支持档出现；i18n 不在 prompt-guard 覆盖面） |
| `scripts/make-pivot-fixtures.ts` | F5-showdataas 翻正：dataField 加 `numFmtId="10"`（真实 Excel 对 % 档的写法）、生成 spec 带档位 → 静态区是占比小数（刷新对拍即同值重写）。夹具已重新生成 |
| `scripts/test-pivot-create.ts` | ① PV2-6 前的 5 处断言按放宽语义翻正（parse：percentOfTotal 可刷新、percentDiff 报原因；组合限制用 percentDiff；转换器第 1 条放宽正/反例；F5-showdataas 判定=可转换+档位抽查+静态区对拍）；② 新增 `testShowDataAsModes` **59 条**（见下）；③ 夹具期望类型带 `showDataAs` 抽查 |
| `scripts/test-chart-wizards.ts` | `testPivotApplyCfgToSpec` 追加 7 条：cfg 带档位 → spec（下标→字段名）→ cfg 往返不丢；cfg 无档位沿用 base 档位与基准；`buildPivotSpec` 映射一致 |
| `scripts/e2e.py` | 新段 **15.7d45**（会话链 17 条）与 **15.7d45b**（导入链 5 条） |

### 语义要点（与蓝本已裁决策对齐）

- **常用五档圈定**（任务书：蓝本 §7.6 为准）：无计算 / 总计百分比 / 行百分比 / 列百分比 / 差异。`percentDiff`（差异百分比）与 parent/runTotal/index 系按「不支持档」处理——UI 下拉禁用项明示、导入判只读给原因，不静默错算。差异档基准**只支持指定项**：上一项/下一项的 `baseItem` 特殊值编码（1048832 系）蓝本标注「要先对拍」（终审 R11 ◐），三端探针留收口——此前写出/导入一律不给（导入判只读、UI 不提供），宁可少做不可错写。
- **compute 后处理，聚合值保留**（§4）：`values/rowTotals` 始终是原始聚合，显示值进 `displayValues`；无任何档位时字段省略，渲染与既有路径零差异（既有套件不退步的关键）。
- **XML 三属性 + numFmtId**（§12 R11）：`showDataAs / baseField / baseItem` + 百分比档 `numFmtId="10"`。**numFmtId 落点用 schema 钉死**：CT_DataField 自带 numFmtId（openpyxl `DataField.__attrs__` 实证，本机解包对照），按值字段各写各的；POI 真实样本里 `pivotField@numFmtId="16"` 是轴字段项格式（另一回事，不碰）。
- **两条写回链路零新接线**（§7.6 蓝本设计兑现）：spec 带档位后，会话表保存走 `attachCreatedPivots`（写出器按 spec 写属性）、导入表改档走摘旧接新（同一写出器）、纯刷新走 `refreshPivot` 导入分支（渲染带显示值+数字格式，XML 原样）——PV2-4 预告的「PivotWriteOptions 三步透传」不需要：档位是 spec 数据不是写选项，`styleTag/dataCaption` 样板的透传通道用不上。
- **判定表第 1 条放宽**（§4 联动效应）：parse 只对不支持档报 `showDataAs`；`pivot-list` 的 recalc 口径（R23）经 `judgeImportedRefreshable` 自动一致，AI 看到的「可重算」与界面刷新同口径，toolRunner/tasks 零改动（prompt-guard 基线未刷）。
- **草稿/应用/撤销口径不变**：档位是值芯片草稿的一部分，应用仍是一个撤销批次；撤销回旧静态区后保存按指纹丢弃定义（既有三键文案复用）。
- **静态区显示**：百分比格是「小数值 + 0.00% 数字格式」（Univer 显示 24.53%），与 Excel 刷新后的 `numFmtId=10` 显示一致；`writePivotRenderToSheet` 的列格式保留让位于渲染自带 numFmt。

### 测试

- **Node（test-pivot-create.ts，+59 条 = 1167/0，基线 1108/0）**，新组 `testShowDataAsModes`：
  - compute 五档：单行字段矩阵手算对拍（东区 100/160/260、西区 220/230/450、总计 320/390/710）——总计百分比（100/710 等、总计行 320/710…与角格 1）、行百分比（/260、/450）、列百分比（/320、/390）、差异行轴基准（−120/−70/−190、基准行 0、总计行空白）、差异列轴基准（Q2−Q1、总计−Q1、总计行也可算）；聚合原始值保留、无档位不给 displayValues；
  - 二级行+小计：小计行按档算（东区小计 ÷780）、差异档跨基准字段替换到兄弟子树（东区小计−西区小计 −140/−20/−160）、叶行基准格空白（西区甲 Q2 空 → 显示空白）、缺失组合 sum=0 → 显示 0、avg 无数据 null → 显示空白；
  - 边界：全零源 #DIV/0!（不静默算 0%）、空矩阵计数 0/0 → #DIV/0!、无行字段行百分比=100%、多值字段只对带档条目算（计数百分比按计数总计 8）；
  - validate：差异档缺基准字段/缺基准项/不在五档的档位全被拦；
  - render：百分比格 numFmt=0.00% + 显示值、表头/差异格/无档位不带 numFmt；
  - XML：五档 dataField 属性逐档断言（percentOfCol token、numFmtId 只落百分比档、difference baseField=0/baseItem=1 按 sharedItems 首现序、无档位形状与既有一致）、双值字段 numFmtId 只落占比那条（R11 落点）、写出→解析往返一致（含 percentOfTotal 可刷新闭环）、导入 difference 基准下标→标签、特殊值 1048832 判只读、attachPivotPackage 整包自检 + 输出部件属性在位。
- **Node 旁证**：`test-chart-wizards` **189/0**（基线 182+7）；`test-pivot` 61/0、`test-pivot-package` 57/0、`test-pivot-getpivotdata` 49/0、`test-convert` 退出 0、`test-regress-assistant` 269/0、`test-i18n` 22/0、`test-ai-prompt-guard` 8/0（基线未刷）、`test-confirm-undo` 61/0、`test-feature-toggles` 38/0、`test-regressions` 121/0、`test-batch-ops` 182/0；`tsc --noEmit` 0 错。
- **e2e（15.7d45 共 17 条 / 15.7d45b 共 5 条，全绿）**：会话链=建表 → 面板值芯片选「总计的百分比」（预览出百分比、画布不动、下拉含不支持档禁用项）→ 应用 → 静态区 24.53%/33.02%/57.55%/20.75%/42.45%/45.28%/100.00% → 撤销回 260 / 重做回 24.53% → 另存解包 `showDataAs="percentOfTotal" + numFmtId="10"` + 整包自检 → 差异档（默认基准=区域·东区，改基准项=西区）→ 应用 → 静态区 40/120/160、基准行 0、总计行空白 → 解包 `showDataAs="difference" baseField="0" baseItem="1"`、无 numFmtId + 整包自检；导入链=F5-showdataas 加载（刷新前裸小数、pivot-list 判可刷新）→ 提示条刷新 → 静态区 36.52%/100.00%、列格式 0.00%。**全量 e2e：555 ok / 11 FAIL**（PV2-4 基线 533 + 本包 22 条全绿；11 条 FAIL 与既有尾段抖动清单**逐条一致**：底部求和 pill/万元/亿元、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格；连续两跑核对，run2 的 1 条 toast 竞态见下方注意点 0）。
- 夹具先行：`make-pivot-fixtures.ts` + `make-pivot-a-check.ts`（+ `make-test-xlsx.ts` / `make-big-xlsx.ts`）；e2e 独立端口 5198 + 首跑预热（/usr/bin/python3 跑 CDP）。

### 蓝本裁剪与偏差（实施 vs §7.6 / R11 详设）

1. **e2e 段位用 15.7d45/45b，不是任务书的「15.7d3 起编」**：15.7d3 已是既有段落（AI 侧栏），15.7d2-d44 全被占；按 PV2-4 报告的接手点（「后续包从 15.7d45 起编」）落位，段插在 15.7d1b 之后、15.7d（大文件提示）之前，透视段保持聚在一起。
2. **开工探针（WPS/Excel 真做五档存盘解包）未做**：任务边界「本机可行范围做解包对照，三端留收口」。本机做的对照=仓内 POI 真实样本解包（`pivotField@numFmtId` 属轴字段项格式，佐证落点辨析）+ openpyxl schema 模型钉 CT_DataField 属性集与 ST_ShowDataAs 枚举 + F5-showdataas 夹具（真实形状）对拍写出器。`baseItem` 特殊值（上一项/下一项）、Excel 刷新后空白格/#DIV/0! 的显示细节留三端收口；在此之前差异档只支持指定项、特殊值导入判只读。
3. **`percentDiff`（差异百分比）不进常用档**：蓝本 §4 表把五档（含 percentDifference）都标了「v2.0 应用内可算」，任务书圈定常用档为「% 总计、% 行、% 列、差异、无计算」五档——以任务书为准，percentDiff 按「不支持档」明示。compute 侧它与差异档共享基准格机制，收口对拍后要开放是增量小改。
4. **值芯片入口是芯片内下拉，不是「值字段芯片展开的子菜单」字样**：蓝本 §7.6 写「面板值芯片加『值显示方式』子菜单」；落成与聚合下拉同款的原生 `<select>`（`.pivot-sda-select`），差异档选中后芯片内再展开基准字段/基准项两个下拉——交互一致性与 e2e 可驱动性（原生 setter + change 事件，15.8a2 同款）都更好，DOM 无新增浮层。
5. **`getPivotData`（GETPIVOTDATA）不感知档位**：它按聚合值/静态格返回（未动）。静态区已写显示值，经静态格查询返回占比小数；语义与 Excel 对 % 档返回显示值一致，收口若有出入再补。

### 给 PV2-5 / PV2-7 / PV2-8 / 收口的注意点

0. **e2e 用例注意点（给后来者）**：加载带导入透视表的文档后，App 有一枚**固定延迟 1100ms** 才弹的「检测到 N 个数据透视表」toast（App.tsx `setTimeout(…, 1100)`）——在它之前点「刷新」，刷新 toast 会在轮询采样前被它顶掉（15.7d45b 首跑即踩：静态区已按百分比重写、toast 抓到的是检测文案）。点刷新前等到 >1100ms（段内 900+700ms）即可；要抓 toast 的段落都留意这枚延迟弹。
1. **冲突面**（与 PV2-5 并行）：本包碰了 `importedSpec.ts` 的判定第 1 条（PV2-5 是第 11 条，不同代码块）、`PivotZoneEditor`（值芯片）与 i18n `pivot.pv2` 块（本包键名全带 `sda` 前缀，后合者 rebase 即可）；`compute.ts` 的行树改动（visit 记录路径键）与 PV2-5 的过滤改动可能同函数冲突——合并时以「过滤在聚合前、显示值在聚合后」为序。
2. **PV2-7（计算字段）**：计算字段与值显示方式都落在 `spec.values` 条目上（PV2-7 是派生字段、PV2-6 是显示口径），`applyCfgToSpec` 的值条目映射两包都要动，后合者 rebase。
3. **收口要做的三端对拍**（本包留）：① WPS/Excel 真做五档存盘解包，钉 `baseItem` 特殊值编码（1048832=previous 的推断）与空白格显示；② Excel 打开本包产物刷新后与 app 静态区逐格对拍（Node/e2e 层已对账「静态区=XML 同一 spec 的渲染」）；③ percentDiff 等档若要开放，compute 侧机制已备。
4. **e2e 编号**：15.7d45/45b 已用；下一段从 **15.7d46** 起编（或 15.8b）。
5. **`pivot.pv2.sda*` 十键**是新增文案（zh/en 对称，test-i18n 过）；`pivot.info.reason.showDataAs` 语义已改为「暂不支持」措辞，若 PV2-5 也改它请以后合者为准。


---

## PV2-7 实施记录（P4b：计算字段受限求值器）

- **分支 / commit**：`hz915/pv2-7`，基于 `hz915/pv2-4`（`280d497`；不基于 pv2-6，冲突面按协调者安排合并）；代码提交一个、本报告提交紧随其后（同包 1-2 个提交口径）。
- **估时**：12-18 小时档（蓝本 §7.7 / 终审 R12 重估口径）。

### 改动文件

| 文件 | 改动 |
|---|---|
| `src/pivot/calcField.ts`（新增） | 受限求值器（纯函数，只做类型 import，Node/浏览器共用）：tokenizer → AST → 求值，**不做 eval / new Function**。导出 `parseCalcFormula`（语法+白名单校验，超出抛带 i18n 文案的 Error）、`collectCalcRefs`、`isCalcFormulaSupported`（parse 判定第 1 条放宽用）、`checkCalcFields`（定义级校验：名称非空/不重名、公式白名单、引用可解、无循环——validatePivotSpec 与面板即时校验同一份口径）、`findCalcRefCycle`、`evaluateCalcColumns`（逐行求值成虚拟列，拓扑序支持前向/链式引用，循环抛错）、`cellToCalcValue`（Excel 数据口径）。fuzz 500 条任意输入只抛 Error 不崩 |
| `src/pivot/model.ts` | ① `PivotCalcFieldSpec { name, formula }` + `PivotSpec.calcFields?`（R12：虚拟列不进源网格，「网格列数 = 源区域列数」硬不变量零改动）；② `validatePivotSpec`：calcFields 过 `checkCalcFields`（文案 zh-CN，与该函数既有错误文案同族）、四区引用计算字段抛「只能放在值区」、值字段引用可为计算字段名 |
| `src/pivot/compute.ts` | 聚合前逐行求值（蓝本 §4「逐行求值再聚合」）：`calcColumnsOf` 调 `evaluateCalcColumns` 产出虚拟列（算一次，能力校验与聚合共用）；值字段解析成「源列下标 \| 虚拟列」双通道，累加循环按通道取格；`Acc` 增 `err`——**计算字段**虚拟列的错误值（#DIV/0! 等）在 sum/avg/max/min 传错误、count 照常计数；**源列**错误值维持既有口径（计数、不进数值聚合）零变化。`buildCapabilities` 按虚拟列统计（`pivotValueFieldCapabilities` 同步） |
| `src/pivot/xml.ts` | ① 缓存写出：追加 `cacheField@formula + databaseField="0"`（无 sharedItems，schema 允许），`cacheFields count` = 源 + 计算；② `resolveFieldIndexMap` 字段空间 = sharedItems + calcFields（追加尾部）——pivotFields count、dataField@fld、pivotFields 的 `dataField="1"` 形状全部按组合下标自动落位；③ records 仍只含源字段（saveData=1 路径零改动） |
| `src/pivot/parse.ts` | ① **A 轻量解析的 `fieldNames` 指纹排除带 formula 的 cacheField**（PV2-7：计算字段不是源列；否则带计算字段的文件重载后指纹对不上、保存时表会被判剔除）；② 详细解析已有 formula 字段（PB-2 既有）；③ `ParsedPivot.calcFields`（index/name/formula，下标在 cacheFields 空间）；④ **判定第 1 条放宽**：recalc 只对白名单外公式的 cacheField 报 `calculatedField`（`isCalcFormulaSupported`）；pivotField@formula（非标准位置）维持只读口径 |
| `src/pivot/importedSpec.ts` | ① 白名单内计算字段进 `spec.calcFields`，值字段引用其字段名；② 结构性拒绝仍给原因（rule 1）：计算字段在行/列/页轴上（「只能作为值字段使用」）、公式引用不可解/循环（`checkCalcFields` 补查——只对 parse 未报的白名单内公式查，避免重复原因）；③ **判定第 12 条表头对账只对源字段**（排除计算字段下标）；④ `judgeImportedRefreshable`（pivot-list 口径）自动一致，零改动 |
| `src/features/pivotWizard.ts` | `PivotCfg.calcFields?`（草稿源）+ `pivotCombinedFields`（源 + 计算字段组合表，值条目下标在它上面）；`buildPivotSpec` / `applyCfgToSpec` / `cfgFromSpec` 三条映射带 calcFields——**applyCfgToSpec 的空数组必须覆盖 base**（`...base` 会把删光的计算字段带回来，用 delete 处理）；cfg 不带 calcFields（undefined，创建弹窗路径）沿用 base，创建路径零变化 |
| `src/modals/PivotZoneEditor.tsx` | 字段云追加计算字段芯片（`data-calc-field` + `fx` 徽标 + 公式 title + 虚线边框；点选值区，R10 不做拖放）；`PivotFieldMenu` 增 `calcCount`——计算字段芯片菜单**不出现角色区**（行/列/筛选），聚合区按 caps/数值列放行（引擎仍是最终拦截）；DOM 结构与既有选择器零改动（无计算字段时逐字节一致） |
| `src/modals/PivotFieldPanel.tsx` | 「计算字段」管理块（`pivot.pv2.calcTitle`）：清单（名称 + 公式 + 编辑/删除）+ 内联编辑器（名称/公式输入 + **即时校验** = `checkCalcFields` 与 validatePivotSpec 同口径 + 支持范围提示明示）；删除连带删值条目并平移后续计算字段下标；保存时剥前导 `=`（XML 口径）；编辑器开着删除直接收起（下标漂移） |
| `src/App.tsx` | `openPivotFieldPanel` 会话分支的字段缺失检查放行 `spec.calcFields` 名（计算字段不在源表头里）；其余零改动（改档/保存/撤销链路全复用——calcFields 是 spec 数据，`attachCreatedPivots` 按新 spec 全量写出，PV2-6 的「三步透传」样板用不上） |
| `src/i18n/zh-CN.ts` / `en-US.ts` | `pivot.pv2` 块同增 15 键（`calcTitle/calcAdd/calcEmpty/calcName/calcFormula/calcNamePlaceholder/calcFormulaPlaceholder/calcHint/calcSave/calcEdit/calcDelete/calcNameBlank/calcNameDup` + `calcErr.syntax/function/arity/unknownField/empty/cycle/truncated/trailing`）；`pivot.info.reason.calculatedField` 措辞改「暂不支持应用内重算（{detail}）」（放宽后它只对白名单外/轴上出现；i18n 不在守卫覆盖面） |
| `src/App.css` | 只追加：`.pivot-calc-*` 管理块样式 + `.field-chip-btn.calc` 虚线芯片 |
| `scripts/make-pivot-fixtures.ts` | F5TablePlan 增 `calcFields`：pivotTable/cacheDefinition 两生成器追加计算字段部件（cacheField@formula、pivotField dataField 形状、count 含计算字段）；新增 **F5-calc**（提成=销售额*0.1，白名单内 → 可转换正例，静态区按应用渲染生成）与 **F5-calc-bad**（SUM(销售额)/2，白名单外 → 只读，静态区按 Excel SUM 语义手排并减半） |
| `scripts/test-pivot-create.ts` | 新增四组：`testCalcFieldEvaluator`（求值矩阵 30+ 条：四则/括号/优先级/左结合/一元负号/科学计数/除零 #DIV/0!/错误传播/IF 短路/ROUND 远离零含浮点缓冲/ABS/比较符、**拒绝矩阵 15 条**、fuzz 500 条、checkCalcFields/cycle）、`testCalcFieldValidateAndCompute`（validate 五拒绝 + compute 虚拟列聚合 15 条：线性/非线性单价逐行求值 ≠ 对聚合值求值、错误传聚合、count 计错误格、能力校验、链式拓扑序+列组合）、`testCalcFieldXmlWriteBack`（纯函数三部件断言 + 整包自检 + A 指纹排除 + 详细解析读回 + zip→快照→解析→转换→重算往返 + 白名单外文件只读）、`testCalcFieldImportedSpec`（轴上拒绝/白名单内进 spec/引用不可解）；`testImportedSpecFixtures` 增 F5-calc 两行 + calcFields 抽查列；**既有 PV2-2 用例按放宽语义翻正 2 处**（白名单内公式不再判只读、pivot-list 口径同步） |
| `scripts/test-chart-wizards.ts` | `testPivotApplyCfgToSpec` 追加 11 条：cfg.calcFields→spec、值条目下标 4→计算字段名、cfgFromSpec 回填、**删光后空数组覆盖 base**、cfg 无 calcFields 沿用 base、buildPivotSpec 两态、cfg↔spec 往返不丢 |
| `scripts/e2e.py` | 新段 **15.7d46**（会话链 25 条：面板计算字段块/即时校验明示不支持/fx 芯片/菜单只给值区角色/值区芯片/预览/草稿画布不动/应用后静态区逐格 61·45·106/撤销回单值布局/重做/保存解包 formula+databaseField="0"+fld=4+count=5+整包自检）与 **15.7d46b**（导入链 13 条：F5-calc 判可刷新→改源→提示条刷新提成列按新源重算→面板回填计算字段草稿；F5-calc-bad recalc=false+calculatedField、刷新 toast 明示 SUM、静态区原样） |

### 求值器语法表（§7.7「受限求值器」的完整口径）

| 构造 | 支持？ | 说明 |
|---|---|---|
| `+ - * /` 与括号、一元 `+/-` | ✅ | 左结合；优先级 `* /` > `+ -` > 比较 |
| 数值字面量 | ✅ | `123` / `1.5` / `.5` / `1.5e2` |
| 字段引用 | ✅ | 源字段名或其他计算字段名（中文名可用；不带引号/方括号；名字可含空格但引号/`!`/`:` 是非法记号） |
| 比较符 `> >= < <= = <>` | ✅ | 为 IF 条件而设；结果 TRUE=1/FALSE=0 |
| `IF(cond, a, b)` | ✅ | b 可省（省略按 0）；**只求值被选分支**（未选分支的除零不影响结果，Excel 语义） |
| `ROUND(x, digits)` | ✅ | 四舍五入远离零（ROUND(-2.5,0)=-3）；digits 向零取整、可为负；浮点用 1+EPSILON 相对缓冲 |
| `ABS(x)` | ✅ | |
| 聚合函数（SUM/COUNT/…） | ❌ | 明示「{fn} 不在支持范围（仅支持 IF / ROUND / ABS；不支持聚合函数与文本函数）」 |
| 文本函数（LEFT/…） | ❌ | 同上明示 |
| 跨表/区域引用（`!`、`:`）、幂 `^`、百分号、带引号引用 | ❌ | 语法有误并带记号 |
| 参数个数错 | ❌ | 「IF 需要 3 个参数（当前 4 个）」 |
| 前导 `=` | ✅ 接受 | Excel UI 风格；存储/XML 不带（面板保存时剥掉） |

**数据口径**（`cellToCalcValue`，Excel 计算字段文档语义）：空白→0、文本（含数字文本）→0、布尔→1/0、源格错误值→原样传递、非有限数→`#NUM!`；除以 0→`#DIV/0!`；中间结果溢出→`#NUM!`。**聚合口径**：计算字段的 sum/avg/max/min 遇错误值传错误字符串（如 `#DIV/0!` 写进静态区）、count 照常计数；源列错误值维持既有口径（只计数不进数值聚合）——既有套件不退步的关键。

### 虚拟列方案（终审 R12 的落点）

`spec.calcFields` 描述公式 → `computePivot` 在读源后、聚合前调 `evaluateCalcColumns` 把每个计算字段**逐行求值成虚拟列**（`dataRows.length` 长度；引用其他计算字段按拓扑序，前向引用允许、循环拒绝）→ 值字段按「源列下标 | 虚拟列」双通道进既有累加器，聚合本身零改动。虚拟列**不进源网格**：`validatePivotSpec` 的「网格列数 = 源区域列数」与写出器的 records 生成都不用动；开口只在两处——spec 校验（值字段引用可为计算字段名）与写出器（追加 cacheField、字段空间扩展）。非线性公式（如单价=销售额/数量）因此与 Excel 一致地「逐行求值再聚合」（Node 用例钉住 100/10+300/10=40 ≠ 400/20=20）。

### 写回要点（两条链路 + formula 语法对照证据）

- **会话表**：spec.calcFields → `attachCreatedPivots` → 现有写出器自动追加 `cacheField@formula + databaseField="0"`；**导入表改档**：摘旧接新按新 spec 走同一写出器——两条链路零新接线（calcFields 是 spec 数据，`styleTag/dataCaption` 透传样板用不上）。纯刷新（导入分支）走 compute 虚拟列重算静态区，XML 原样。
- **formula 语法对照**（本机可行的解包验证，真实 Excel 三端对拍留收口）：① openpyxl 3.1.5 的 `CT_CacheField` schema 模型钉属性集（`formula: String`、`databaseField: Bool 默认 True`——计算字段必须显式写 0、`sharedItems` optional → 选择不写，少一个对拍面）；② F5-calc 夹具解包对照（`<cacheField name="提成" numFmtId="0" formula="销售额*0.1" databaseField="0"/>`、`pivotFields count=5`、`<pivotField dataField="1" showAll="0"/>`、`<dataField fld="4">`）；③ openpyxl `load_workbook` + `ws._pivots[0].cache.cacheFields[4]` 对象模型往返（formula/databaseField/sharedItems=None 全部按 schema 解析成功）；④ 应用自身写出 → `xlsxToSnapshot` → 解析 → 转换 → 重算的闭环（e2e 15.7d46 解包 + Node 往返用例）。
- **packageCheck 七条不变量零改动**（cacheFields 追加不碰接线；e2e 与 Node 双侧断言 `checkErrors == []`）。
- **A 指纹修复（顺带的既有洞）**：`parseCacheDefinition.fieldNames` 排除计算字段——否则本包写出的文件重载后，保存链路的指纹校验会把带计算字段的表判剔除。Excel 自建计算字段的文件同理受益。
- **撤销/失效透出**：零新文案——改档丢弃复用 `pivot.pv2.dropRespec/dropRespecKeep/dropDef` 三键（PV2-4 既有），calcFields 随 spec 整体走。

### 测试

- **Node（test-pivot-create.ts，+149 条 = 1257/0，基线 1108/0）**；既有 PV2-2 两处断言按放宽语义翻正（白名单内公式可重算 + pivot-list 口径），语义不放松（白名单外仍逐条钉住）。
- **Node 旁证**：`test-chart-wizards` **193/0**（基线 182+11）；`test-pivot` 61/0、`test-pivot-package` 57/0、`test-pivot-getpivotdata` 49/0、`test-convert` 退出 0、`test-regress-assistant` 269/0、`test-i18n` 22/0（pv2 键 zh/en 对称）、`test-ai-prompt-guard` 8/0（**基线未刷**，本次未碰 tasks/toolRunner/help 的中文行）、`test-confirm-undo` 61/0、`test-batch-ops` 182/0、`test-regressions` 121/0、`test-feature-toggles` 38/0、`test-assistant-api` 94/0；`tsc --noEmit` 0 错。
- **e2e（15.7d46 共 25 条 / 15.7d46b 共 13 条，全绿）**；**全量 571 ok / 11 FAIL**（本分支基线 533 + 本包 38 条全绿；11 条 FAIL 与既有尾段抖动清单**逐条一致**：底部求和 pill/万元/亿元、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格；连续两跑核对一致）。
- 夹具先行：`make-pivot-fixtures.ts` + `make-pivot-a-check.ts`（+ `make-test-xlsx.ts` / `make-big-xlsx.ts`）；e2e 独立端口 5198 + 首跑预热（/usr/bin/python3 跑 CDP）。

### 蓝本裁剪与偏差（实施 vs §7.7 / R12 详设）

1. **白名单函数取 IF / ROUND / ABS 三个**：蓝本写「IF、ROUND、ABS 等不超过 10 个白名单函数」——取点名的前三个，任务书的拒绝面（聚合/文本函数/跨表引用）全部保持「明确拒绝不静默」。再扩函数是增量小改（CALC_FUNCTIONS 表加一行 + arity）。
2. **比较运算符（> >= < <= = <>）纳入语法**：IF 的条件要能用（`IF(销售额>100, 销售额, 0)` 是计算字段的主用途）；蓝本未点名，按「四则+白名单函数」的自然补全处理，比较结果按 1/0。
3. **cacheField 不写 sharedItems 占位**：蓝本 §4 标注「它的 sharedItems 给占位是否被 Excel 接受要先对拍 ◐」——本机没有真实 Excel，选择 schema 允许的最小形态（不写），少一个待对拍面；若三端对拍发现 Excel 刷新要求占位，在 `cacheDefinitionXml` 的 calcFields 映射里补一个空 `<sharedItems/>` 即可（增量小改）。
4. **开工探针（WPS/Excel 真做计算字段存盘解包）未做**：任务边界内用 openpyxl schema 模型 + 自写夹具解包 + 对象模型往返三层对照替代（证据见「写回要点」）；Excel 刷新后的逐格一致、`#DIV/0!`/空白格显示细节、count 遇错误的口径留三端收口。
5. **e2e 段位 15.7d46/46b**：按 PV2-6 报告接手点（15.7d45/45b 已占），插在 15.7d1b 之后、15.7d 之前，透视段聚在一起。
6. **创建弹窗不给计算字段**：蓝本 §7.7 的入口是「面板字段云 + 计算字段」；创建向导（buildPivotSpec）保持零变化，`PivotCfg.calcFields` 通道已备，后续要开是 UI 小改。

### 给 PV2-9（收口）的三端对拍点与接手点

1. **WPS/Excel 对拍清单**：① 用 WPS/Excel 真建计算字段存盘解包，钉 formula 的原始语法（前导 =、空格字段名/特殊字符字段名的编码、Excel 是否写 sharedItems 占位）；② 打开本包产物（e2e 抓的下载件或 F5-calc 夹具）自动刷新后与 app 静态区逐格对拍（Node/e2e 层已对账「静态区 = XML 同一 spec 的渲染」）；③ `#DIV/0!` 格在 Excel 的显示与再聚合行为、count 对错误格的计数口径；④ 中文公式（`销售额*0.1`）在 Excel 公式编辑器里的回显。
2. **冲突面**（与 PV2-5/PV2-6 并行合并时）：本包碰了 `compute.ts` 的累加循环与 Acc（PV2-6 在同一文件加显示值后处理——合并序「过滤在聚合前、虚拟列在聚合前、显示值在聚合后」）、`PivotZoneEditor`（值芯片与字段云——本包只追加 calc 芯片分支与 calcCount prop）、`importedSpec.ts` 判定 1/12 条（PV2-6 是第 1 条的 showDataAs 分支、PV2-5 是第 11 条——不同代码块）、i18n `pivot.pv2` 块（本包键全带 `calc` 前缀，后合者 rebase 即可）。
3. **e2e 编号**：15.7d46/46b 已用；下一段从 **15.7d47** 起编。
4. **后续候选**（不在本包）：白名单函数扩到 10 个（IFERROR/MOD/INT 等，CALC_FUNCTIONS 表增量）；计算字段数字格式（dataField@numFmtId，PV2-6 的 numFmtId 落点先例直接复用）；`getPivotData` 对计算字段标题的查询（现走静态格，语义与 Excel 一致性留收口）。

---

*PV2-7 完成于 2026-12-17；PV2-5（页字段）与 PV2-6（值显示方式）与本包并行，合并顺序听协调者安排（冲突面见上节接手点 2）。*
---

*PV2-4 完成于 2026-12-17；PV2-5（页字段筛选生效）与 PV2-6（值显示方式）在本次合并基线上并行开工（冲突面：App.tsx 工具条/面板入口、importedSpec 判定表 11/1 条、i18n pivot.pv2 块）。*

---

## PV2-8 实施记录（P4c：数值分组 + 日期分组——8a 探针闸门 PASS 后整包落地）

- **分支 / commit**：`hz915/pv2-8`，基于 pv2-4（`280d497`）；8a 探针单独 commit `5990492`，实现提交紧随其后，本报告再随（同包 3 个提交——8a 闸门按任务书要求独立成 commit）。
- **闸门结论：8a PASS，整包未降级**。两个探针脚本入库（`scripts/probe-pv28-group-xml.ts` + `probe-pv28-openpyxl.py`），产物 xlsx 在 `temp/pv28a/`（gitignored，可用脚本复跑生成）。

### 8a 探针证据（先做，单独 commit）

| 验证 | 结果 |
|---|---|
| 手写最小分组 XML 注入夹具（数值等距 / 日期按月 / 日期按季三场景；ExcelJS 建簿 + 既有 `attachPivotPackage` 落基表 + 字符串补丁注入） | `checkPivotPackage` 三场景零错误 |
| 我们的解析器读回（判定表只读的依据） | 追加字段 `grouped=true`、`groupKind=numeric/date`、`groupBy/interval` 正确；基字段不误判 grouped |
| 「另一套实现读取」语义不丢（任务书关键问题） | openpyxl 3.1.5 按同字段布局生成基准 → `<fieldGroup>`（含 rangePr / groupItems 全部子元素与属性集）逐元素一致；openpyxl 读入我们的注入产物 → 重存 → fieldGroup 元素树与注入时一致（往返无损） |

**形状定稿（写回器照此实现）**：每个分组字段**追加**一个 cacheField（名 = 原名+"2"，如 销售额2），`<fieldGroup par=自身下标 base=源字段下标>` 内含 `<rangePr autoStart="1" autoEnd="1" …/>` + `<groupItems count=桶数>`；数值 `groupBy="range" startNum/endNum/groupInterval`、groupItems 用 `<s>` 文本桶（`<0` / `>end` 边界桶只在数据真的越界时出现，桶标签 `lo-hi`，末桶上沿并入 end）；日期 `groupBy="months|quarters|years|days" startDate/endDate + groupInterval="1"`（startDate=首桶首日、endDate=数据最大日）、groupItems 用 `<d v=桶首日T00:00:00>`。整体 saveData=0 + refreshOnLoad=1——Excel 打开时按 rangePr 从源重建缓存，这是兼容路径的根基。追加字段 sharedItems 属性串照 openpyxl 基准（`count="0" containsInteger/containsNumber containsSemiMixedTypes="0" containsString="0"`）。

### 改动文件

| 文件 | 改动 |
|---|---|
| `src/pivot/grouping.ts`（新增） | 分桶唯一口径（compute / xml / UI 三方共用）：`numericBinIndexOf/numericBinLabels`（floor 语义：边界值 50 归 "50-100" 桶、`v==end` 并入末桶闭区间；非整除上限末桶标签 `10000-10500`）、`dateBucketKey/dateBucketStartIso/buildDateBuckets`（年 `2026` / 季 `2026-Q1` / 月 `2026-01` / 日 `2026-01-05`，桶键字典序=时间序；桶首日到末桶之间连续不跳档，空档月保留）、`resolveGrouping(spec, grid)`（产出写出口径：buckets / appendedName / rangePrAttrs / appendedSharedItems / groupItemsXml）、`defaultNumericGroupParams`（UI 默认值：min/max + 步长吸附 1/2/5×10^k） |
| `src/pivot/model.ts` | `PivotGroupSpec`（field/kind/start/end/interval/by）+ `PivotSpec.grouping?`；`validatePivotSpec` 补分组校验（字段在行/列轴、不重复、不与筛选区重叠、参数自洽） |
| `src/pivot/compute.ts` | 分组轴格：桶格 kind="n" + num=桶序（compareAxis 按桶序排——**有序标签不走标签升序**，R13）、label=桶标签、key=`g\u0000桶键`；空白照旧独立项；数值列非数值文本自成 s 项排桶后；日期列非 ISO 值抛带行列号的错；**空桶合成 combo**（数据没有的桶也出空行/空列，值走 finishAcc 空累加器语义：count 0 / sum 0 / avg null——Excel 日期分组同款） |
| `src/pivot/xml.ts` | 写出器：cacheDefinition 追加分组 cacheField（形状见上）；pivotTable 侧 `axisIdx` 重映射（rowFields/colFields 指追加下标 = 源字段数+序数）、基字段 pivotField 退轴（只留 dataField）、追加轴字段 `<pivotField axis=axisRow|axisCol + items(桶数+default)>`；`estimatePivotLayout` 分组字段按桶数；`assertNoGroupingRecords`（分组 + saveData=1 明确拒绝） |
| `src/pivot/pivotStore.ts` | **类型化源网格通道**（R13 的 8c 前置）：`readPivotSourceGridTyped` → `{ grid, dateCols }`——日期列判定 = 数值格带日期格式（剔 `[…]`/引号/`\x` 后含 ymd）≥80% **或** 非空格是 ISO 日期文本 ≥80%（Univer 的 `getValues` 对日期格返回格式化字符串，两条路径都要认）；日期列数值格 `excelSerialToIsoDate`（1899-12-30 纪元）转 ISO；`applyPivotRespec` / `refreshPivot` 会话分支对带日期分组的 spec 自动切这条通道，其余零变化；**`typedSnapshotGrid`**——保存链路与摘旧接新预检的网格来自快照原始值（Univer 日期格是序列数），带日期分组的 spec 在这两处把日期列序列数换 ISO，否则分组 compute 抛「不是日期值」、部件根本写不出（e2e 15.8c2 抓到：保存产物 11KB 裸文件无任何透视部件） |
| `src/features/pivotWizard.ts` | `PivotCfg.grouping?`（字段下标 + 参数）；`applyCfgToSpec` cfg.grouping → spec.grouping（字段名化；只保留仍在行/列轴的条目；**清空时显式置 undefined 抹掉 base.grouping**——e2e 抓到的透传 bug，回归断言钉住）；`cfgFromSpec` 反解回填 |
| `src/modals/PivotZoneEditor.tsx` | 字段菜单加「分组」区（`allowGrouping` prop，**只有字段面板开放**；创建弹窗不带——创建时分组不在本包范围）：数值列出 起点/步长/上限 表单（默认值 defaultNumericGroupParams，React 受控输入）；日期列出 按年/按季/按月（dateFields prop 由 App 判定）；已分组显示摘要 + 清除分组 |
| `src/modals/PivotFieldPanel.tsx` | 面板数据加 `typedGrid?`（草稿带日期分组时预览走类型化网格，与应用通道一致）+ `dateFields?`；菜单传 `allowGrouping` + `key=字段下标`（换字段重挂、表单参数重置） |
| `src/App.tsx` | `openPivotFieldPanel` 两分支（会话 def / 导入可转换）都加读一份类型化网格（`dateFields` 从 `dateCols` 来；类型化读失败退普通网格）；import 增加 |
| `src/App.css` | `.pivot-group-form` / `.pivot-group-summary` 两块样式 |
| `src/i18n/zh-CN.ts` / `en-US.ts` | `pivot.pv2` 块同增 16 键（group / groupNumeric / groupClear / groupStart / groupStep / groupEnd / groupOk / groupByYear|Quarter|Month / groupByLabel.{days,months,quarters,years} / groupSummaryNumeric / groupSummaryDate） |
| `scripts/test-pivot-create.ts` | 新组 `testPivotGrouping`（+63 条 = **1171/0**，基线 1108/0）：分桶纯函数边界（首项/尾项/越界/非整除上限）、compute 桶序与空组（空桶计 0）、日期跨月/空档月/季/年桶、写回逐属性断言（fieldGroup par/base、rangePr 全属性、groupItems `<s>`/`<d>` 逐桶、pivotFields count、基字段退轴、rowFields/colFields 重映射、items=桶数+default、location 按桶数、整包自检）、列轴分组、保存链路全链两例（数值 def 直写 + **快照序列数 + 日期分组**——干净工作簿直走 attachCreatedPivots、快照带宿主静态区过表头指纹，预挂会让断言假绿）→ 输出解析器读回、判定表联动文案（数值分组/日期分组 zh/en）、saveData=1 拒绝 |
| `scripts/test-chart-wizards.ts` | `testPivotApplyCfgToSpec` 补 5 条（=**187/0**）：cfg↔spec 分组往返、退轴丢分组、日期档位、**清除后 spec.grouping 抹掉** |
| `scripts/e2e.py` | 新段 **15.8c1**（数值分组，33 条）+ **15.8c2**（日期分组，23 条），插在 15.7d1b 之后、15.7d 大文件提示之前 |

### 语义要点（与蓝本已裁决策对齐）

- **compute 有序标签**（R13）：桶序即显示序，不走标签升序（"2000-3000" 排在 "10000-11000" 前面）；实现 = 桶格 kind:"n" + num=桶序，复用 compareAxis 既有数值分支，排序零新代码。
- **空桶保留**（蓝本「空组」）：compute 在数据循环后给分组层合成缺失桶的 combo（行/列都补），值取空累加器语义；写回 groupItems 与静态区桶集合同源（同一 resolveGrouping），永不对不上。
- **归箱规则**（蓝本「越界与空白对拍后定」——无 Excel 真机，按可复核口径先定）：数值 floor 归桶（边界值 50 归 "50-100"）、`v==end` 并入末桶；`<start` / `>end` 边界桶只在数据真越界时出现；空白格维持「空白」独立项排最后；数值列里的文本自成一项。Excel 刷新时按 rangePr 重建，静态区标签以我们口径为准（刷新后被 Excel 重写属预期行为）。
- **类型化源网格**（R13「不能从显示文本反解日期」）：日期列判定不猜显示文本格式——只认「数字格式含 ymd 的数值格」与「ISO 日期文本」；非 ISO 格式（如 `yyyy/m/d`）的列不给日期分组入口（不支持清单口径，帮助文案归 PV2-9 收口）。序列数 → ISO 用 1900 系统纪元换算，不经过显示文本。
- **判定表联动**（任务第 4 条）：带分组的导入表维持只读——判定表第 1 条 `groupedField` 原样生效（F5-group-numeric / F5-group-date 的 只读断言零改动即绿），原因文案区分 数值分组/日期分组（zh/en 断言补进 Node 组）；本包的分组只发生在「会话创建的表」与「无分组导入表改档时顺带加分组」（同一 attach 写出路径）。
- **清除分组的透传 bug**（e2e 15.8c1 抓到）：`applyCfgToSpec` 原实现 `...(grouping.length ? { grouping } : {})` 不覆盖 base——清空分组后 `...base` 把旧 grouping 带回 spec，清除永远不生效且重开面板又显示「已分组」。修法 = `grouping: grouping.length ? grouping : undefined` 显式覆盖，Node 回归断言钉住。
- **保存链路的日期列换 ISO**（e2e 抓的第二个 bug）：面板/刷新走浏览器类型化读源，但保存时网格从**快照**抽（`pivotGridFromSnapshot`）——日期格是序列数；带日期分组的 def 在 attach 前按分组列把序列数转 ISO（`typedSnapshotGrid`），面板预览与保存写出的分桶才一致。
- **撤销口径**：分组改档走 `applyPivotRespec` 同一条通道 = 一次应用一步撤销（e2e 实证：撤销回叶行、重做回桶）；定义随 def 保存时按表头指纹校验，撤销后保存丢弃定义（既有口径不变）。
- **保存后再编辑要在保存前做完**：保存成功后会话 def 清空（既有口径，表已进文件）——e2e 里清除/重应用分组都排在保存之前（测试顺序约束，给后来者）。

### 测试

- **Node**：`test-pivot-create` **1171/0**（基线 1108 + 63）；`test-chart-wizards` **187/0**（基线 182 + 5）；旁证全套零回归：`test-pivot` 61/0、`test-pivot-package` 57/0、`test-pivot-getpivotdata` 49/0、`test-regress-assistant` 269/0、`test-i18n` 22/0（pv2 新键 zh/en 对称）、`test-ai-prompt-guard` 8/0（**基线未刷**，未碰 tasks/toolRunner/help 的中文行）、`test-confirm-undo` 61/0。
- **e2e**：15.8c1 数值分组（33 条）——建表（行=销售额·计数）→ 面板菜单「数值分组…」注入 0/50/200 → 草稿预览按桶 → 应用 → 静态区逐桶对拍（0-50·1 / 50-100·5 / 100-150·3 / 150-200·2 / 总计 11；50/100/150 归 higher 桶）→ 撤销回 11 叶行 → 重做 → **清除分组**（菜单摘要 → 清除 → 应用回叶行）→ 重新应用 → 保存抓下载 → 解包逐属性（cacheFields count=5、fieldGroup par=4 base=3、rangePr `groupBy="range" startNum="0" endNum="200" groupInterval="50"`、groupItems `<s>` 逐桶、pivotFields count=5、基字段退轴、rowFields x=4、items=5、location A1:B6、checkPivotPackage []）。15.8c2 日期分组（23 条）——日期列（序列数 + yyyy-mm-dd 格式）建表 → 菜单三档（按年/按季/按月）→ 按月 → 应用 → 静态区月桶（2026-01..04 = 300/300/900/600、总计 2100）→ 撤销/重做 → 保存 → 解包（fieldGroup par=2 base=0、rangePr `groupBy="months" startDate="2026-01-01T00:00:00" endDate="2026-04-18T00:00:00" groupInterval="1"`、groupItems `<d>` 逐桶首日、rowFields x=2、location A1:B6、整包过）。
- **e2e 全量：585 ok / 11 FAIL**（本分支基线 533 + 新段 15.8c1 33 条 + 15.8c2 23 条全绿；11 条 FAIL 与既有尾段抖动清单**逐条一致**：底部求和 pill/万元/亿元、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格；比较口径=失败清单逐条比较，蓝本 §1.3）。
- 夹具先行：`make-pivot-fixtures.ts` + `make-pivot-a-check.ts`（+ `make-test-xlsx.ts` / `make-big-xlsx.ts`）；e2e 用独立端口（本包 5268，5198 被并行 worktree 占用）+ `/usr/bin/python3`（websocket-client 只在系统 python）+ 首跑预热（vite 冷启动断 CDP，第二跑为准）。

### 蓝本裁剪与偏差（实施 vs §7.8 详设）

1. **8a 闸门按任务书执行**（手写最小分组 XML 注入夹具 + checkPivotPackage + openpyxl 对拍），未做 WPS/Excel 真机开验——任务边界「三端对拍留收口」，Excel 目验归统一安排（§11-4）。闸门判据「能对上 openpyxl 的写法」已满足。
2. **日期分组单档位**：UI 年/季/月三键（写出器另支持 days 供后续），不做「年+月」多层与层级 cacheField 链——Excel 多层形状（多个追加字段 + par 链）留后续；单档形状已过 openpyxl 逐元素对拍。
3. **追加 cacheField 形状 vs F5 夹具形状**：F5-group-numeric/date（PV2-2 只读夹具）把 fieldGroup 放在源字段自己的 cacheField 里（最小形状，够判定表用）；本包写回按 Excel/openpyxl 真实惯例追加字段。两形状并存不冲突——判定表第 1 条对两种都报 groupedField（parseCacheDefinitionDetail 认 fieldGroup/rangePr/groupItems 任一在哪个 cacheField 上）。
4. **分组 + saveData=1 拒绝写出**（records 要为追加字段写占位条目，形状未产出）；缺省 saveData=0 + refreshOnLoad=1 是唯一产出路径，也是兼容性最好的路径。
5. **日期列判定依赖 ISO 显示文本或日期数字格式**：Univer `getValues` 对日期格返回格式化字符串（e2e 实证），非 ISO 显示格式的列不给日期分组入口——覆盖不了 `yyyy/m/d` 等格式的日期列，帮助文案与不支持清单归 PV2-9。
6. **e2e 段位 15.8c1/c2**（任务书指定 c1 起编；15.8b* 被 PV2-5 占用）。
7. **8a 的 Excel/WPS 刷新实开**（蓝本 §7.8 门禁第 1 条「WPS macOS 打开不弹修复」）未跑——同第 1 条，归收口/目验。

### 给 PV2-9 的三端对拍点（分组对拍是本包验收重点）

1. **打开不弹修复**：app 保存的分组文件（WPS macOS + Excel 各一次）应无修复提示；`refreshOnLoad=1` 刷新后桶标签与聚合值逐格一致。数值对拍注意 floor 归桶（边界值归 higher 桶）与边界桶的显隐（数据不越界就没有 `<0` / `>end` 项）；日期对拍注意桶首日 `<d>` 与 Excel 的月/季标签格式化（Excel 显示「1月」「Q1」等，值域一致即可）。
2. **对拍锚点可复跑**：`scripts/probe-pv28-group-xml.ts` + `scripts/probe-pv28-openpyxl.py`（openpyxl 基准逐元素比对 + 往返无损），产物 `temp/pv28a/*.xlsx`；e2e 15.8c1/c2 的解包断言即结构清单。
3. **结构清单**（改档/对拍时的 check list）：cacheFields count = 源字段数 + 分组字段数；追加 cacheField 名 = 原名+"2"、fieldGroup par=自身下标、base=源字段下标；groupItems count = 桶数（数值 `<s>` / 日期 `<d>`）；pivotFields count 同 cacheFields；追加 pivotField 带 axis + items(桶数+`t="default"` 收尾)；基字段 pivotField 退轴（dataField 保留）；rowFields/colFields 指追加下标；location ref = 1 + 桶数 + (总计 1) 行。
4. **别被 F5 夹具的形状带偏**：只读判定认「fieldGroup/rangePr/groupItems 在任一 cacheField 上」；真实写回是追加字段形状（Excel 惯例）。导入带分组的表维持只读（判定表第 1 条，文案区分数值/日期分组）。
5. **已知边界**（帮助文案素材）：非 ISO 显示格式的日期列不支持日期分组入口；分组 + saveData=1 不产出；分组表导入后只读（刷新走 Excel/WPS）。

---

*PV2-8 完成于 2026-12-17；PV2-7（计算字段）与本包并行域不相交（spec/写出器/面板互不冲突，i18n pivot.pv2 块注意后合者 rebase）；PV2-9 收口按 §7.9。*


---

## PV2-9 收口记录（全分支集成 + WPS macOS 对拍 + 帮助文案）

- **分支 / commit**：`hz915/pv2-9`，基于 `hz915/pv2-4`（`280d497`）；四个 merge commit（pv2-5 → pv2-7 → pv2-6 → pv2-8，按任务书序）+ 帮助文案与报告提交；不 push、不动 main。
- **估时**：任务书收口档（集成冲突解决 + 全量门禁 + 三端对拍 WPS 侧 + 帮助文案）。

### 集成冲突清单与解决（冲突文件 13 个，两包/多包功能全保留）

| 文件 | 冲突 | 解决 |
|---|---|---|
| `src/pivot/compute.ts`（merge ④） | PV2-5 过滤循环（effectiveRows）与 PV2-8 分组轴格（groupAxisCell）同函数 | 合并保留：循环走 effectiveRows（PV2-5），行/列轴格按 groupPlans 走 groupAxisCell（PV2-8）；groupPlans 仍按全量 rawGrid 建桶（桶定义与过滤无关，语义正确） |
| `src/pivot/compute.ts`（merge ③） | 无文本冲突但 pv2-5 与 pv2-6 各导出一个 `pivotAxisLabels`（语义不同：PV2-5 含空白项按轴序；PV2-6 排空白按展示序） | tsc 抓重名——PV2-6 版改名 `pivotDistinctLabels`（唯一调用点 PivotZoneEditor.baseItemsOf 同步），PV2-5 版保留原名（App/面板/测试三处调用） |
| `src/pivot/compute.ts`（merge ②，**语义修复**） | 无文本冲突；PV2-5×PV2-7 组合语义错位：虚拟列（calcColMap）按全量 dataRows 对位，页字段过滤后聚合循环 `vs.calc[r]` 用的是**过滤后行号**——「筛选+计算字段」组合时整体错位 | 过滤时记 `effectiveIdx`（原行号清单），聚合取虚拟列值用原行号；新增回归 `testPv25Pv27FilterPlusCalc`（Q1 过滤+提成=18/13/52 三断言）钉住 |
| `src/pivot/parse.ts` | 接口与构造五处（imports / sharedItems 字段 / fields.push / ParsedPivot 字段 / 构造体）+ **siBlock 重名**（两包各解析一遍 sharedItems） | 字段全保留；siBlock 合并为一处（PV2-5 的 tagBlock 版本，含 m/e 类），`sharedItemValues` 从 sharedItems 清单按 s/n/d/b 有值派生（同 PV2-6 原语义） |
| `src/pivot/xml.ts`（merge ④） | cacheFields 组装：PV2-7 追加计算字段、PV2-8 追加分组字段 | **字段空间统一 = 源 + 计算字段 + 分组追加**：分组 cacheField 的 `appendedIdx` 跳过计算字段数（源 + calcCount + 序数）、`<fieldGroup par>` 同步、cacheFields/pivotFields count 都含三段；pivotTable 侧 `axisIdx = fields.length + 序数`（fields 已含 calc）天然一致。单包各自为真、组合会撞下标——集成修复点 |
| `src/pivot/model.ts` | 类型块（PivotFilterSelection/PivotCalcFieldSpec vs PivotShowDataAs 组 vs PivotGroupSpec） | 三包类型块顺序全保留（filterSelections / calcFields / showDataAs+normalize / grouping） |
| `src/features/pivotWizard.ts` | merge ②③④ 各 3-6 处：PivotCfg 四扩展字段、buildPivotSpec/applyCfgToSpec/cfgFromSpec 三条映射 | 全部合入：applyCfgToSpec 的「档位没带沿用 base」(pv2-6)、「calcFields 空数组覆盖 base」(pv2-7)、「grouping 显式覆盖含 undefined」(pv2-8)、「filterSelections 显式覆盖」(pv2-5) 四条覆盖语义共存 |
| `src/modals/PivotZoneEditor.tsx` | merge ②③④ 共 7 处：签名（grid/calcFields prop）、imports、pageOptions/calcCount/sda 状态、PivotFieldMenu 签名（calcCount vs allowGrouping/dateFields） | 签名合并 `{… grid, onFieldMenu, calcFields}` 与 `{… calcCount, allowGrouping, dateFields}`；常量与状态块并存 |
| `src/modals/PivotFieldPanel.tsx` | 菜单 props：`allFields+data.grid`（pv2-5/7）vs `data.fields+previewGrid`（pv2-8） | `fields={allFields}`（组合字段表）+ `grid={previewGrid}`（带日期分组草稿走类型化网格）——两包语义正交 |
| `src/App.tsx` | imports 与 `openPivotFieldPanel` 导入表分支：pv2-5 已抽 `prepareImportedPivotEdit`、pv2-8 是 pv2-4 时代的内联版+typedGrid | 保留 pv2-5 的 helper 抽取，把 pv2-8 的类型化读源（readPivotSourceGridTyped/dateFields）并入 helper 返回与面板数据（helper +typedGrid +dateFields，面板两行） |
| `src/i18n/zh-CN.ts` / `en-US.ts` | pivot.pv2 块三次三方冲突（calc* / sda* / group*） | 键块全保留（zh/en 对称，test-i18n 22/0 过） |
| `scripts/e2e.py` | 三次同位冲突（四包段落都插在 15.7d1b 之后） | 段落整体重组：**15.7d1b → 15.8b1/b2（pv2-5）→ 15.7d45/45b（pv2-6）→ 15.7d46/46b（pv2-7）→ 15.8c1/c2（pv2-8）→ 15.7d**，每次重组后 `ast.parse` + 段名 grep 顺序对账（PV2-4 报告教训执行到位） |
| `scripts/test-pivot-create.ts` | 同位冲突 + pv2-6 对既有用例的 5 处翻正被整块拼接盖掉 | 分节重建（PV2-5/6/7/8 四节按包序插在 PV2-4 后）；逐 hunk 对照 pv2-6↔pv2-4 diff 补回翻正：parse percentOfTotal 可刷新/percentDiff 报原因、组合限制换 percentDiff、判定第 1 条放宽正/反例、F5-showdataas 夹具翻正（可转换+档位+静态区对拍）、值区断言带档位 |
| `scripts/test-chart-wizards.ts` | 同位冲突（PV2-5/6/7/8 测试块） | 四块全保留；`const built` 撞名改名 `builtSda`（pv2-6 块） |

### 集成后门禁（终态）

- **Node 全量**：`test-pivot-create` **1473/0**（1108 基线 +91 pv2-5 +149 pv2-7 +59 pv2-6 +63 pv2-8 +3 集成回归，分项合计恰等）；`test-chart-wizards` **214/0**（182+9+11+7+5）；`test-regress-assistant` 269/0；`test-pivot` 61/0；`test-pivot-package` 57/0；`test-pivot-getpivotdata` 49/0；`test-confirm-undo` 61/0；`test-i18n` 22/0；`test-i18n-live` 7/0；`test-regressions` 121/0；`test-batch-ops` 182/0；`test-feature-toggles` 38/0；`test-assistant-api` 94/0；`test-voice` 182/0；`test-voice-lang` 15/0；`test-search` 73/0；`test-sheets-panel` 30/0；`test-companion` 105/0；`test-companion-prefs` 35/0；`test-qa-p1` 102/0；`test-regress-files-summary` 112/0；`test-regress-readrange` 59/0；`test-char2text` 31/0；`test-daily` 46/0；`test-convert` 退出 0——**全部不退步**。
- **守卫**：`test-ai-prompt-guard` **8/0**——帮助索引基线独立提交（见下），**哈希基线（baseline_hashes / baseline_cjk_lines）一字未动**。
- **tsc** 0 错；**vite build** 过；**cargo test** 61 passed / 0 failed / 2 ignored。
- **e2e 全量：680 ok / 11 FAIL**（连续两跑，FAIL 清单 md5 相同；11 条与既有尾段抖动清单**逐条一致**：底部求和 pill/万元/亿元、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格）。680 = 四包各自全量分项合计（533 基线 + pv2-5 35 + pv2-6 22 + pv2-7 38 + pv2-8 52，与各包报告实测全量数吻合）；比较口径=失败清单不比通过数（蓝本 §1.3）。e2e 用独立端口 5198 + 首跑预热（vite 冷启动断 CDP 已知现象，第二跑为准）+ /usr/bin/python3 跑 CDP。
- 夹具先行：全套 `make-pivot-fixtures.ts`（26 文件，含 F6/F5-calc/showdataas 翻正后的生成器）+ `make-pivot-a-check.ts` + `make-test-xlsx.ts` + `make-big-xlsx.ts`。

### 帮助文案（任务第 4 条）

- `help.pivot` 条目 zh/en 更新：创建（点选四区）→ **刷新**（提示条全部刷新 / 工具条单表刷新）→ **字段面板改档**（草稿画布不动、应用一步撤销）→ **筛选**（面板筛选区 + 画布页字段值格下拉）→ **分组**（数值起点/步长/上限、日期年/季/月）→ **值显示方式**（总计/行/列百分比、差异）→ **计算字段**（+ - * / 与 IF / ROUND / ABS、逐行求值再聚合）→ GETPIVOTDATA 保留；**不支持清单**改为「大文件模式创建；透视图/切片器/日程表（仅提示）；导入的透视表带分组、**白名单外**计算字段或**不支持的**值显示方式档时不支持应用内重算（Excel/WPS 可刷新）」——旧文案「带计算字段或值显示方式一律不支持」随 PV2-6/7 放宽作废。keywords 增 刷新/字段面板/分组/值显示方式/计算字段。
- **帮助索引基线独立提交**：`audit-tools/.work/i18n/baseline_help_index.txt` 按守卫同款运行时拼法重建、单独成 commit；哈希类基线零改动（`--update-baseline` 未跑）。

### WPS macOS 对拍矩阵（任务第 3 条；只碰自造文件，产物与截图在 temp/pv29-wps/，gitignored）

产件 = CDP 驱动 app 保存链路生成（`scripts/make-pv29-wps-artifacts.py`，入库可复跑）+ 仓内夹具副本；会话件 refreshOnLoad=1、导入件 0。

| 对拍点 | 文件 | 结果 |
|---|---|---|
| PV2-5① @item 选中项 | pv29b-page-session（会话，pageField@item="0"） | **一致**：WPS 打开自动刷新后页行 A1=季度、B1=Q1（选中态保持），值矩阵 东区260/西区220/总计480 = app 所选 Q1 的过滤值；识别为透视表（分析/设计选项卡+字段窗格 筛选器=季度、行=区域、值=求和项）；无修复弹窗 |
| PV2-5② 页字段状态（导入） | pv29-page-imported（F5-page-selected 单选 Q1） | **一致**：筛选器=季度（带筛选标记），静态区=Q1 过滤值（总计 **151133**，与 G-B 报告的已知锚点同值）；识别为透视表；无修复 |
| PV2-5③ 多选编码 | pv29-page-multi（F6，multipleItemSelectionAllowed+隐藏 Q2） | **一致**：页行显示 **(多项)** 态（A2=(多项)），静态区=可见项过滤值（总计 453992）；无修复 |
| PV2-6② numFmtId/档位刷新 | pv29b-sda-session（percentOfTotal + numFmtId="10"） | **一致**：刷新后数据格显示 24.53%/33.02%/57.55%/20.75%/21.70%/42.45%/45.28%/54.72%/100.00%，与 app 静态区逐格同值同格式（R11 的「不写 numFmtId 显示裸小数」反面证据成立） |
| PV2-7② 会话链计算字段 | pv29b-calc-session（提成=销售额*0.1） | **一致**：刷新后提成列 东区61/西区45/总计106（逐行求值再聚合语义）；字段列表出现「提成」字段；值标题「求和项:提成汇总」属 G-B 已知表头命名口径差异 |
| PV2-7② 导入链计算字段 | pv29b-calc-imported（F5-calc 白名单内） | **一致**：华北22742.7/华东17354.8/华南22176.4/总计62273.9 = F5 源销售额×0.1（G-B 基准值 ×0.1 逐格吻合）；无修复 |
| PV2-8① 数值分组刷新 | pv29b-group-numeric（fieldGroup rangePr 0/200/50） | **值守恒一致**：打开无修复、自动刷新、追加字段「销售额2」被识别（字段列表+行区+活动字段联动）、每行归属唯一桶、总计 11 不变；**桶边界不一致**（见分级建议 1） |
| PV2-8① 日期分组刷新 | pv29b-group-date（groupBy="months"） | **逐格一致**：1月300/2月300/3月900/4月600/总计2100（= app 桶值），月份标签「N月」格式（pv2-8 预告口径），「日期2」被识别；无修复 |
| PV2-8 改字段/分组/筛选交互 | WPS 内驱动 | **工具限制未完成**：筛选弹层/字段和项菜单/字段列表勾选在合成输入下不生效（G-B C6 四路尝试的限制全面复现，另 gui-agent VLM 后端本次不可用）；改用存盘文件+解包+常驻面板读取补证 |

截图证据：`temp/pv29-wps/shots/01…08*.png`（文件名含检查项与关键值，沿用 G-B 命名口径）。

### 问题分级

- **阻断**：无。
- **应修**：无。
- **建议**：
  1. **数值分组桶边界**：我们写 `rangePr autoStart="1" autoEnd="1"` + 显式 startNum/endNum/groupInterval；WPS/Excel 刷新时按 autoStart 从**数据最小值**重建桶（30-79/80-129/130-179/180-200），与 app 静态区（显式 start=0 → 0-50/50-100/100-150/150-200）标签不同，计数逐桶合计守恒（11）。pv2-8 蓝本已裁「刷新后被 Excel 重写属预期、静态区标签以我们口径为准」——行为与裁决一致，不算数据错误。若未来要钉死边界，写出 `autoStart="0" autoEnd="0"` 即可（一行），但会偏离 8a 探针钉下的 openpyxl 基准形状，留后议。
  2. **WPS 弹层对合成输入即逝**（G-B C6 同款）：页字段下拉改选、字段和项→计算字段、字段列表勾选均不可合成驱动——PV2-7①（WPS 真建计算字段存盘解包 formula 原始语法）与 ④（公式编辑器中文回显）、PV2-8 的 WPS 内交互腿因此未完成；属工具限制非产品问题，留主人在机器前手点或后续专用环境补。
- 工具环境注记：gui-agent 的 VLM 后端（owl）本次不可用，全部点击走 `orca computer` 坐标路径（AX 树读屏 + 截图判读）；WPS 在后台窗口时 Cmd/W 与部分点击不达——8 个 `pv29*` 标签页未关闭留主人手关（文件全在 temp/pv29-wps/，gitignored，关时不保存即可）。

### 给协调者验收的接手点

1. **集成修复三处语义点**（都带回归或门禁钉住）：compute 虚拟列×过滤的原行号对位、xml 分组×计算字段的字段空间三段式、importedSpec/parse 重复声明清理——合并 main 前无需再动。
2. **680 ok / 11 FAIL** 的口径：11 条 FAIL 清单与四包报告逐条一致（两跑 md5 相同），通过数为四包分项合计，无透视段失败。
3. **tasks.ts 的 pivot-refresh 描述仍未改**（R23 的另一半）：守卫「原有中文行不能变」约束 + 本包不刷哈希基线，措辞更新仍留有意刷基线时一并做。
4. **help.pivot 不支持清单**已按 PV2-6/7 放宽语义改写——若终验收发现口径出入以蓝本 §6.1 为准。
5. 产件与截图都在 gitignored 的 temp/pv29-wps/；复跑 = 起 dev server 后 `SHEETPI_URL=… /usr/bin/python3 scripts/make-pv29-wps-artifacts.py`。

---

*PV2-9 完成于 2026-12-17；全分支集成终态门禁全绿（e2e 680 ok / 11 FAIL 与既有抖动清单一致），WPS macOS 对拍 8 项一致、交互腿受工具限制留人工、1 项建议级口径差异（数值分组桶边界）——不动 main，合并由协调者独立验收后执行。*

*PV2-3 完成于 2026-12-17；PV2-4（导入表改档写回，摘旧接新）在 PV2-2、PV2-3 汇合后开工。*
