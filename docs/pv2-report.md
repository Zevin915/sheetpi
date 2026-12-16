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

*PV2-3 完成于 2026-12-17；PV2-4（导入表改档写回，摘旧接新）在 PV2-2、PV2-3 汇合后开工。*
