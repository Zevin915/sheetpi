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

*PV2-3 完成于 2026-12-17；PV2-4（导入表改档写回，摘旧接新）在 PV2-2、PV2-3 汇合后开工。*

*PV2-1 完成于 2026-12-17；后续包按蓝本 §6.2 并行/串行关系推进，各自在本文件追加小节。*
