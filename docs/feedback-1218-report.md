# 主人反馈三项 + ④⑤ —— 开发与验证记录（2026-12-18）

> 执行：Windows 侧 worker（`task_0fb35fb2149c`）。分支 `hz915/feedback-1218`（基线 GitHub main `d8f07402`，含 0.1.12 bump）。**未 push、未打 tag、未发版。** 期间主人两次追加/改版需求（③改版为嵌入式侧栏、追加④画布原生交互与⑤域函数/接口/提示词），全部按最新口径落地。

## 0. 门禁总览

| 门禁 | 结果 |
|---|---|
| `pnpm exec tsc --noEmit` | **0 错** |
| Node 套件 ×27 | **全部 0 FAIL**：`test-pivot-create 1756/0`（含 ①②④ 新增 29 项）、`test-pivot 61/0`、`test-pivot-getpivotdata 52/0`（含 ⑤1 新增 3 项）、`test-pivot-package 57/0`、`test-chart-wizards 214/0`、`test-regressions 121/0`、`test-i18n 22/0`、`test-i18n-live 7/0`、`test-ai-prompt-guard 8/0`（纯新增中文行，基线不动）、`test-regress-assistant 269/0`、`test-batch-ops 182/0`、`test-feature-toggles 38/0`、`test-assistant-api 94/0`、`test-voice 182/0`、`test-voice-lang 15/0`、`test-search 73/0`、`test-sheets-panel 30/0`、`test-companion 105/0`、`test-companion-prefs 35/0`、`test-qa-p1 102/0`、`test-regress-files-summary 112/0`、`test-regress-readrange 59/0`、`test-regress-markdown 47/0`、`test-char2text 31/0`、`test-daily 46/0`、`test-confirm-undo 61/0`、`test-convert exit 0` |
| e2e（CDP，两跑） | **684 ok / 11 FAIL ×2，两跑 FAIL 清单逐条一致**。11 条 = 既有尾段抖动基线（底部求和 pill ×3、关闭最后标签名稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留上下文行、页面写回表格）——与 2026-12-17 记录的同一名单（基线 680→684 是本批用例改写/新增的净计数差），**无透视段失败** |
| `pnpm build`（tsc + vite build） | **成功**（built in 5.79s） |
| 夹具 | `make-pivot-fixtures` 26 文件、`make-pivot-a-check` 5 产物、`make-test-xlsx`、`make-big-xlsx` 全部生成 |
| 真实 GUI 验证 | demo-sales.xlsx 实建透视，7 张截图入 `docs/feedback-1218-assets/`（见 §7） |

## 1. ① 数值列误判修复（主人文件 demo-sales.xlsx「销售额」无法求和）

**根因**（不是 parseFloat 被逗号噎住，而是更上游）：本应用里 Univer 的 `FRange.getValues()` 被 numfmt 拦截器替换过，返回的是**显示文本**——「销售额」列（`#,##0.00`）读回来是 `"57,027.00"` 字符串。透视读源 `readPivotSourceGrid` 直接拿它当判型输入，能力校验按 `typeof number` 判型 → 整列判成文本 → 值区只给计数。`src/cellRead.ts` 头注释早就记了这个坑（read_range 的根因），sort.ts / charts.ts 都各自绕过过，透视读源是漏网的最后一处。

**修复**（`src/pivot/pivotStore.ts`）：
- `readPivotSourceGrid` / `readPivotSourceGridTyped` / `probeColumnDateOrders` 统一改走新的 `readSourceMatrices`：**原始值优先 `getCellDatas()`（数字就是数字）**，`getValues` / `getDisplayValues` 兜底；富文本格取显示文本、公式格缓存缺失回退 getValues、错误值带错误码。
- 兜底解析：拿不到 getCellDatas 的环境（老桩/嵌入）里，文本形状的金额（`57,027.00` / `¥1,234.5` / `85%` / 全角）按既有纯函数 `normalizeNumericText`（src/numeric.ts）剥离千分位/货币/百分号再解析；原始值矩阵在手时字符串是用户存成文本的，不偷偷转数。
- 日期显示契约不变：日期格的显示文本仍换标签；顺带收紧了 `PIVOT_DATE_LIKE_RX`（首段限 4 位年或 1–2 位月/日、全串锚定）——`"100.00"`、`"85.0%"` 这类数字显示文本不再被 m.d 形状误抢成日期标签。
- 单测：`scripts/test-pivot-create.ts` 新增「① 数值列误判修复」节 8 项——千分位列保持数字、能力校验 sum 放开、总计 166748、兜底解析 57,027.00/¥1,234.5/85%/1,234、纯文本列不误转、raws 在手时文本保留、日期契约不变。

## 2. ② 透视表动态刷新（源数据变化自动重算）

- **触发**：App 的命令监听器挂了两条线——app 级 `_commandService`（原有）+ **unit 级 `wb._commandService`**（新增，800ms 工具条 tick 里按活动 workbook 补挂一次）。为什么要两条：e2e 长会话实测 app 级监听在连续多次 `disposeUnit/createWorkbook` 之后会**漏派发新 unit 的 mutation**（Univer 的派发点是 unit 级服务），unit 级监听可靠。重复调度被防抖定时器天然合并。
- **白名单节流**：只有值相关 mutation 触发（`set-range-values / move-range / move-rows / move-columns / insert-row / remove-rows / insert-col / remove-col / move-range / reorder-range`）；列宽、样式、改名、隐藏等外观变更不触发。
- **防抖**：尾缘 1.5s（任务口径「编辑停 1-2 秒」），连续输入只刷最后一拍。
- **按名单重算**：`refreshPivot` 新增 `names?: string[]` 过滤（会话 def 按源表名对、导入表按名或 sheetId 对——`src/features/pivotAutoRefresh.ts` 纯函数 `collectAutoRefreshTargets`，Node 可测）；名单外的导入表不再按 unsupported 上报。
- **防自激**：透视自己的写链（刷新/实时面板/画布排序筛选）置 `pivotAutoWriteRef` 闸，写后 60ms 才放行——宿主表与源表同表不会连环。**切文档保护**：调度期间切了文档，重算直接作废（旧 unitId 的 names 写进新工作簿会串档）。
- **写互斥**：`refreshPivot` 内置 `withPivotWriteLock`（新导出），与面板实时应用、画布操作、页字段改选共用一条串行链，不交叠写静态区。
- **反馈口径**：成功静默（数字当场变）；失败落状态栏一拍（`pivot.autoRefresh.failedStatus`），手动入口（工具条「刷新」/提示条「刷新」）原样保留。
- 与 ③④ 共用同一重算管线（refreshPivot / applyPivotRespec → computeRefreshedPivot → renderPivotFromGrid → writePivotRenderToSheet，一个撤销批次）。
- e2e 新增 15.8d1：改源一格不点刷新，停约 1.5s 总计 1060→1160 自动到位。

## 3. ③ 字段面板改版（主人中途改的口径：嵌入式右侧栏 + 去预览 + 实时生效）

旧「浮动浮层 + 草稿/应用两段式 + 面板内预览」整体废弃，新交互：

1. **嵌入式右侧边栏**：面板挂 `.pivot-dock`（沿 agent-open / meta-open 的 `margin-right` 分栏模式），画布左、面板右；**左缘把手可拖宽窄**（300–720px，记 localStorage `sheetpi.pivotDockW`）；**窗口 < 1000px 自动回退「覆盖」模式**（画布不被挤，面板浮在右侧加重阴影）；**可折叠成右侧细条**（40px，点一下展开回来）。旧 `.pivot-field-panel` 类名保留在面板根上（e2e/探针选择器兼容），样式归 `.pivot-dock`。
2. **面板内「预览」区删掉**——画布上的透视表就是实时预览；`PivotZoneEditor` 的 `showPreview={false}`（创建弹窗保留预览不变）。
3. **草稿/应用两段式取消**：cfg 变更 → **1s 尾缘防抖** → 直接走 `applyPivotRespec` 既有通道（重读源 → compute/render → 一个撤销批次重写静态区 → 更新会话 def）。连续调整在防抖窗内合并成一步，Ctrl+Z 回一拍；上一拍还在跑时来了新 cfg 记 pending，跑完立刻补一拍最新值，不丢调整。**「应用/取消」按钮删除**；应用失败（值区校验不过、源表头对不上等）在面板底部状态条给原因，画布保持上一拍形态。
4. **面板数据同步**：应用成功后 base 换成登记表里最新 spec（页字段清洗等归一结果不回退）；④ 的画布排序/筛选改了登记表 spec 时，App 把新 baseSpec 推给开着的那张面板（`syncPivotPanelBaseSpec`），面板下次实时应用不回退画布操作。
5. **生命周期**：面板按 `unitId:name` key 挂载（换表/换文档重挂，杜绝旧 cfg 泄漏——e2e 抓过这个 bug）；**切标签自动收起**（面板数据是打开那一刻的快照，宿主换了还开着会拿旧数据写进别的文档）；Esc/× 关闭；点画布不再关面板（没有草稿可丢）。
6. 提示文案换实时口径（`pivot.pv2.panelHintLive`）：「调整直接生效在右侧画布（停约 1 秒自动应用，Ctrl+Z 可回一拍）；面板可拖宽窄、可折叠。」
7. 工具条在面板开着时**不再隐藏**（画布仍可交互，④ 的排序/筛选随时可用）。
8. 实时应用与②共用写互斥与重算管线；导入表第一次改档的「过户」逻辑（importedOrigin）不变，只是触发时机从「点应用」变成「停 1 秒」。

e2e：15.8a1/a2/a3/15.7d1/d1b/值显示方式/计算字段/数值分组/日期分组全部改写为新交互口径（实时应用轮询画布值代替「应用按钮 + toast」），新增 15.8d1 的 dock 打开/折叠/展开/Esc 检查。

## 4. ④ 画布原生排序 / 项筛选（④3 只给设计提案，未实现）

### ④1 排序（已实现）
- 选中行/列**标签格**时，透视工具条出「升序 / 降序 / 筛选」按钮组（`.pivot-bar-label-ops`）。行标签靠会话 def 新增的 `layout` 几何（每次渲染更新的 body 标签/层级/行种 + 数据列 colLabels）把选中格映射到「行字段 k」——缩进并列布局下任意深度都认；列标签只在单列字段时给（多列字段表头是「A / B」连写格，v1 不猜字段）。
- 写回：`spec.sorts?: { field, dir }[]`（model 新类型 + validatePivotSpec 校验：字段在行/列轴、方向合法、不重复）。引擎 `compareAxis/compareCombos/buildLevel` 按 per-field 方向比较（**类别序恒升：数值<文本<布尔<错误<空白**，Excel 口径——降序只反同类别内部次序，空白/错误仍排最后）。
- XML 写出：desc 字段写 `pivotField@sortType="descending"`（Excel 同名属性，Excel/WPS 刷新后保持次序）。
- 再点同方向 = 取消回缺省升序；一个撤销批次（与②③同管线）。
- 面板改档（applyCfgToSpec）与任务层（pivot_op fields action）都会携带 sorts（字段退出轴随之失效），画布排序不被面板/助手回退。

### ④2 行/列项筛选（已实现）
- 标签格工具条「筛选」→ 值清单勾选弹层（`PivotLabelFilter.tsx`：源列去重标签升序、全选、至少保留一项、清除筛选），OK 写回 `spec.fieldFilters?: Record<string, string[]>`（model 新类型 + 校验）。全选/清除 = 删键。
- 引擎：computePivot 在聚合前对数据行过滤（与页字段同一套标签匹配口径，含日期桥与列读序；多字段 AND、字段内 OR），筛掉的项不再出现在轴上——Excel「手动筛选」同款语义。页字段（filterSelections）与项筛选（fieldFilters）可叠加。
- XML 写出：轴字段 `<items>` 未选中共享项打 `h="1"`（与页字段多选同一套编码，Excel/WPS 刷新保持筛选）。
- 页字段值格的原生下拉（P3）原样保留，交互风格与新筛选弹层对齐。

### ④3 拖拽重排 / 字段跨区移动（设计提案，未实现）
- 现状约束：四区交互在面板/字段菜单里是「点选」语义（蓝本 R10 明示不做拖放）；画布侧的行标签是**缩进并成一列**的紧凑布局，拖拽要解决「拖到哪一层/哪个区」的投影判定，且紧凑布局下「字段分列显示」（tabular）才是拖拽的自然形态。
- 提案分两步：第一步做**工具条上的字段重排**（选中标签格时工具条出「↑/↓/×/移到列/移到行/移到筛选」，复用 applyCfgToSpec 换 rows/cols 顺序，零新布局代码，覆盖 80% 需求）；第二步再做画布拖拽（需 tabular 布局或拖拽投影层 + `sheet.operation.set-selections` 的拖拽事件桥），建议单独立项。
- 架构上：无论哪步，落点都是 spec 四区写回 + applyPivotRespec 同一管线，与②③④1/④2 无冲突。

## 5. ⑤1 GETPIVOTDATA（已有能力，按主人口径不重造；顺手修 PB7-1 之一 + 验证动态刷新联动）

- **已有**：`src/pivot/getpivotdata.ts` 中文标签层（B-b/PB-6 产物，覆盖注册 + 防回退守卫），49 项单测在库。本轮**未新增任何域函数**（主人明示域函数不是越多越好）。
- **PB7-1 核查**：挂账的两处多值+列字段布局边界，本轮**修掉一处**——裸查询（不带字段对）在值标题写锚点左上角/按列重复写时，旧路径把数据列落回标签列读到「总计」文本；新路径取「值标题命中最后一列（= 该字段总计列）或总计标签列」×总计行（`findBareTotalColumn`），单值/多值布局裸查询都返回总计值（新增 3 项单测：单值+列字段 500、多值求和 300、多值计数 5）。**另一处仍挂账**：第二值字段 + 列项查询（如 `"计数项:销售额",A1,"区域","华北","季度","Q2"`）在上游扫描路径下第一实例以外的列项仍解析不到（列组标签在数据列左侧、扫描从数据列右邻开始），维持 `docs/pivot-pb7-report.md` §5 问题 2-1 的已知边界，未在本轮扩匹配逻辑。
- **动态刷新联动验证**：GETPIVOTDATA 走引擎公式依赖（引用透视静态区格子），②的重算重写静态区后公式自动重算——GUI 验证里 `=GETPIVOTDATA("求和项:销售额",数据透视表_1!A1)` 在改源+自动刷新后返回新总计 **2,000,179**（截图前后值 1,950,179→2,000,179 联动）。

## 6. ⑤2 任务目录条目（意图级任务，非裸 API）+ ⑤3 手册

- **已有**：task(pivot-create) / task(pivot-list) / task(pivot-refresh)。
- **新增** `task(pivot-fields)`：改既有会话透视表的行/列/值/筛选区（只换给明的区；值 1-3 个；非数值列只能 count；pageSelections 改页字段选中）→ applyPivotRespec 同一管线。`pivot_op` 新增 `fields` action（字段名按源表头解析，sorts/fieldFilters 随轴清理）。
- **新增** `task(pivot-data)`：按标签取透视结果（GETPIVOTDATA 同源语义，读当前重算值；dataField 用值标题或源字段名；rowItems/colItems 沿轴顺序给标签，缺省=总计）。`pivot_op` 新增 `data` action。
- taskRunner 分发、任务目录（zh + en）同步；助手侧与 0.1.11 助手本地 API（/v1/message）走同一任务层，外部 agent 自动可用。
- **⑤3**：`aiManual.ts` 手册新增「十二、数据透视表」节：何时 task(pivot-*) vs task(summary) vs formula-evaluate、pivot-fields/pivot-data 用法、GETPIVOTDATA 教用户自己写（不替用户铺公式）、数值列约束（配合①）、自动刷新语义、「不要用 SUMIFS 复刻透视」。`AGENT_SYSTEM_PROMPT` 本体未动；`test-ai-prompt-guard` 8 项全过（原有中文逐字未动，纯新增）。

## 7. 真实 GUI 验证（demo-sales.xlsx，截图入 `docs/feedback-1218-assets/`）

流程：dev server（vite 5188）+ CDP 驱动真实页面，加载主人文件（销售明细 65 行，H 列 `#,##0.00` 千分位原始数字）→ `pivot-create` 行=产品线、列=区域、值=销售额求和。

| # | 场景 | 结果 | 截图 |
|---|---|---|---|
| 1 | **① 建透视能求和** | 「销售额」列正常进值区求和：总计行 东北区 39016 … 西南区 233485、**总计 1,950,179**（修复前该列被判文本只能计数） | `gui-01-pivot-sum-create.png` |
| 2 | **② 改源自动重算** | 销售明细 H2 57,027→107,027（+50,000），**不点刷新**，停约 1.5s 透视总计 1,950,179→**2,000,179** 自动到位 | `gui-02-auto-refresh.png` |
| 3 | **③ 嵌入式侧栏** | 字段面板开成右侧边栏（画布左、面板右），提示文案实时口径，无预览区、无应用/取消按钮；四区/字段云/计算字段齐 | `gui-03-dock-panel.png` |
| 4 | **④ 排序/筛选入口** | 选中行标签格（A3）→ 工具条浮现 升序/降序/筛选 | `gui-04-bar-sort-filter.png` |
| 5 | ④1 降序生效 | 点降序 → 行按产品线标签降序重排（SheetPi 专业版→…→插件包-数据清洗），toast「『产品线』已按降序排列」，按钮高亮 | `gui-05-sort-desc.png` |
| 6 | ④2 筛选生效 | 值清单只留「插件包-数据清洗」→ 静态区只剩该行 + 总计（A4=总计） | `gui-06-label-filter-applied.png` |
| 7 | ③ 实时改档 | 面板里把「产品线」点成列字段 → 停约 1 秒画布重排（列标签变两级「东北区 / 插件包-数据清洗」），面板保持打开 | `gui-07-dock-live-applied.png` |
| 8 | ⑤1 GETPIVOTDATA 联动 | `=GETPIVOTDATA("求和项:销售额",数据透视表_1!A1)` 在②自动刷新后返回新总计 **2,000,179** | （值经 CDP 读回，见 §5） |

## 8. 已知边界与遗留（如实）

1. **pv2-accept 探针（audit-tools/probes/pv2-accept/）里走旧「草稿+应用」交互的用例**（s2/s3/s5/s6/s6a/s9b/s15/s16 及 GUI 截图脚本）会按旧口径失败——③ 是主人主动的行为改版，探针属「编码旧行为的验收资产」，不在本轮门禁清单内；需要按新交互改写（实时应用轮询画布值），建议随下一轮验收资产更新一起做。
2. **⑤1 第二值字段+列项查询**仍按既有边界挂账（见 §5）。
3. **④3** 未实现，设计提案见 §4。
4. 级联刷新（A 的宿主表是 B 的源表时 B 跟着刷）本轮未做——自己的写链mutation被防自激闸拦下，链式场景手动点一次刷新即可。
5. GETPIVOTDATA 扫描上限维持上游 200 行 × 50 列。
6. 调试观测：`window.__SHEETPI__.pivotAutoDebug()`（dev-only 钩子）暴露动态刷新的 scheduled/runs/done/errors 计数，供自动化排查。

## 9. 主要改动文件

| 文件 | 改动 |
|---|---|
| `src/pivot/pivotStore.ts` | ① 读源三块矩阵/原始值解析/日期形状收紧；② names 过滤、withPivotWriteLock、def.layout |
| `src/pivot/model.ts` | ④ PivotSortSpec / sorts / fieldFilters + 校验 |
| `src/pivot/compute.ts` | ④ 带方向比较器、行/列项筛选过滤 |
| `src/pivot/xml.ts` | ④ pivotField@sortType、轴字段 items h="1" |
| `src/pivot/getpivotdata.ts` | ⑤1 裸总计修复（PB7-1 之一） |
| `src/features/pivotAutoRefresh.ts` | ② 新文件：目标收集纯函数 + 白名单 + 防抖常量 |
| `src/features/pivotWizard.ts` | ③④ applyCfgToSpec 携带 sorts/fieldFilters（随轴清理） |
| `src/modals/PivotFieldPanel.tsx` | ③ 全面改版：嵌入式侧栏/实时应用/折叠/拖宽/覆盖回退 |
| `src/modals/PivotLabelFilter.tsx` | ④2 新文件：值清单筛选弹层 |
| `src/App.tsx` | ② 触发挂载（app 级 + unit 级）、防抖、names 刷新执行；③ pivot-open 分栏/面板生命周期；④ 工具条排序/筛选入口与处理器、面板 base 同步 |
| `src/App.css` | ③ .pivot-dock 分栏/折叠/覆盖/把手样式；④ 工具条操作组与筛选弹层样式 |
| `src/i18n/zh-CN.ts` / `en-US.ts` | ②③④⑤ 新文案（panelHintLive、折叠/拖宽、排序/筛选、任务文案、autoRefresh 失败态等） |
| `src/tasks.ts` / `src/features/taskRunner.ts` / `src/agent/toolRunner.ts` | ⑤2 pivot-fields / pivot-data 任务与 pivot_op actions |
| `src/aiManual.ts` | ⑤3 手册「十二、数据透视表」 |
| `scripts/test-pivot-create.ts` | ①②④ 新测试节（+29 项） |
| `scripts/test-pivot-getpivotdata.ts` | ⑤1 裸总计测试（+3 项） |
| `scripts/e2e.py` | 面板/分组/值显示方式/计算字段用例改写为新交互；新增 15.8d1/d2（②③④）；导入改档用例同步 |
| `docs/feedback-1218-assets/` | 7 张 GUI 验证截图 |

## 10. 第二轮：主人真机体验反馈五条 + ⑥（嵌入式版回退浮窗 + 残留修复 + 值芯片 × + 页字段底色）

主人真机装了嵌入式右栏版后反馈五条 + 一条追加，处理如下：

| # | 反馈 | 处理 |
|---|---|---|
| 1 | 右侧面板被切 sheet 的四个悬浮折叠按钮（« < > »）遮挡 | **随回退消除**——面板回浮窗（fixed 右侧浮层，不再挤压画布，折叠按钮回到画布右缘原位） |
| 2 | 【必修】透视布局变更后有残留（旧行 15-21 散落 0/49583/36659/36753） | **结构性修复**：会话 def 新增 `written`（上次静态区写入的完整包围盒：锚点+行列数+页字段条带），重排/重算前按「written 盒 ∪ rows×cols@host 盒」逐盒清空再写新布局（`writePivotRenderToSheet` 新增 `extraClearBoxes`）；锚点迁移（加页字段）后两个来源的盒都清（旧锚/新锚错位不再互漏）；连续多次改布局逐次记账不累积。**回归测试**：`testResidueClearBoxes`（持久网格桩，连续 6 次布局变更——更高/更矮/加页字段/去页字段/更宽/更窄——每次断言包围盒外零残格），+9 项 |
| 3 | 值字段 chip 没有 × 移除按钮（行/列/筛选都有） | **根因是裁剪不是缺失**：`.assign-tag` max-width 220px + overflow hidden，值芯片带聚合/值显示方式下拉（差异档最多 4 个下拉），尾部 × 被裁掉看不见。修复：`.value-tag` max-width 放宽到 min(480px, 100%)，× 恒可见 |
| 4 | 面板布局审美：行/列区块与透视行列位置不对应 | **随回退消除**（浮窗版布局即 0.1.12 主人接受的形态） |
| 5 | 助手按钮打开后被右侧面板挡住 | **随回退消除**（浮窗不挤压画布，助手侧栏照常打开） |
| ⑥ | 筛选（页字段）值格白底不像透视样式 | 页字段格（字段名格+值格）加表头底色 `#D9E1F2`（与「行标签/求和项」同一套）：`render.pageCells` 带 style（字段名格加粗+底色、值格底色），`writePivotRenderToSheet` 写页字段行时随格带 s；保存 xlsx 时随单元格样式进文件（Excel/WPS 同款观感）；清场写 null 连样式引用一并摘掉，改布局/重算后颜色不残留、新颜色不丢。测试 +3 |

**面板回退浮窗 + 两段式**（主人明确倾向）：`PivotFieldPanel` 恢复 0.1.12 形态——草稿 cfg + 200ms 去抖预览、应用/取消按钮、点外面/Esc 关闭、应用后面板关闭与 toast；唯一保留的新增是应用走 `withPivotWriteLock`（与②动态刷新串行）。②动态刷新、④画布排序筛选、①数值修复、⑤任务/手册与面板形态正交，全部保留；④的面板 base 同步（syncPivotPanelBaseSpec）、面板按 unitId:name 重挂、切标签收起也保留（防旧数据串档）。CSS：`.pivot-dock` 整块移除、`.pivot-field-panel` 浮动样式恢复；`.app` 不再加 pivot-open 类；面板开着时工具条隐藏（0.1.12 既有口径）。

**探针恢复确认**（嵌入式版上一轮改写的是 e2e.py，探针本就未动；浮窗回退后逐条实跑）：s0 2/0、s1 13/0（发现并修复一个新回归：手动刷新前先取消挂起的自动刷新调度，否则自动批排在手动批之后，Ctrl+Z 要撤两步——s1 撤销检查咬出来的）、s2 26/0、s3 18/0、s4 31/0、s5 25/0、s6 8/0、s6a 10/0、s7b 25/1（Y1 前提行——与 0.1.12 基线同清单）、s9 16/1（J1——基线同）、s15 17/3（Z4 12小时制 ×2 + J8——基线同族建议级挂账）、s16 7/0。**上一轮为此改写的 8 条 e2e 用例（a1/a2/a3/15.7d1/d1b/值显示方式/计算字段/数值分组/日期分组）已全部恢复原语义**（草稿期画布不动、应用按钮+toast、面板关闭等），并新增 15.8d1（纯②自动刷新）/15.8d2（④排序筛选）两个与面板形态无关的新用例。

**门禁（第二轮）**：tsc 0；Node 27 套全 0 FAIL（test-pivot-create 1771/0 含残留回归 9 项与 ⑥ 3 项）；e2e 两跑 **693 ok / 11 FAIL 且清单逐条一致**（同为既有尾段抖动基线）；vite build 成功；GUI 截图 `gui-08-floating-panel-restored.png`（浮窗+预览+取消/应用+两颗值芯片 × 可见）。

**安装包（nsis，0.1.13）**：`src-tauri/target-release/release/bundle/nsis/SheetPi_0.1.13_x64-setup.exe`——**17,008,936 B（16.22 MiB），SHA256 `55B739C25088CB2FA8E49F2AE6CB20A5EA4A42A03809D0605A36E113A79BFDDB`**（含本报告全部第二轮修复 + §11 分栏/2×2 四格/助手让位 + §12 计算字段归位；2026-12-18 16:50 重新打包）。版本三处 bump 0.1.13，装机后「设置 → 通用」应显示 0.1.13。

## 11. 第二轮追加：分栏 + 2×2 四区 + 助手让位（主人随后三条指示）

1. **弹窗/字段面板左右分栏**（主人：「要左边筛选，右边预览那种，类似于图表那个」）：`PivotZoneEditor` 新增 `split` 形态——左=四区/警示/字段云，右=实时预览（对齐图表弹窗 `chart-config-layout` 的分栏模式）；创建弹窗加宽到 1140px（`.pivot-modal-wide`），字段面板加宽到 920px；窄窗口（<1180px）回退上下排。截图 install-smoke-14（弹窗分栏）/15（面板分栏）。
2. **筛选下移与列并列（主人：「筛选往下挪一行，和列并列，刚好是一个四格」）**：四区从「筛选/列整行、行/值第二行」改为 **2×2 四格**（筛选│列 / 行│值）——去掉前两区的 `pv-span2`。截图 install-smoke-16（四格坐标实测：筛选(311,412)/列(611,412)/行(311,453)/值(611,453)，2×2 校验 True）。
3. **助手侧栏打开时弹窗让位（主人：「这些画图、弹窗应该让位往左移动，不要覆盖助手，检查所有弹窗」）**：统一 CSS——`.app.agent-open .modal-mask { margin-right: var(--agent-w, 392px) }`（全部 20 处 modal-mask 弹窗一处生效：居中容器整体左移）；`.pivot-field-panel` 浮窗右缘让位 392px；`.pivot-sel-bar` 中心左移半个侧栏宽。

**回归**：tsc 0；test-pivot-create 1771/0；test-chart-wizards 214/0；e2e 693 ok / 11 FAIL（清单与上一轮逐条一致——分栏/四格只改 DOM 嵌套与类名，e2e 类名选择器全部仍命中）。

## 12. 第二轮追加：多字段/宽表应力验证 + 计算字段归位

主人追问：字段很多、表格字段很多时分栏面板的视觉与长宽是否协调、预览是否正常、计算字段为何不见了。

- **计算字段"消失"的根因**：分栏改造后计算字段块落在分栏容器**外**（面板滚动区底部，折叠在折叠线以下看不见）。修复：`PivotZoneEditor` 新增 `extraLeft` 插槽，字段面板把计算字段块显式挂进**分栏左栏尾部**（四区/字段云/计算字段一体，预览独立在右栏）。
- **应力实测**（自造 12 列 × 24 行数据集，dev server）：行=区域+产品+渠道（三级）、列=季度、值=销售额+数量（双值）、筛选=毛利；字段云 12 颗芯片全部换行排列；左栏 482px / 右栏 392px 比例协调；预览正常显示 44 行 × 7 列（截断到 8×6，横纵向滚动条可用）；计算字段「提成=销售额*0.1」新建成功、进字段云（fx 徽标）。截图 install-smoke-17（应力分栏全貌）/18（计算字段建好入栏）。
- 全程 DOM 断言：split=true、calcInLeft=true、chips=12、zoneChips=7、previewRows=8。

## 13. 第二轮再追加：分栏改上下布局 + 居中限高（主人反馈「右上角不居中」「下面空空的」「改成上下预览」）

- **居中**：字段面板从「钉在右上（fixed right:16 top:120）」改为**居中浮窗**（left/top 50% + translate -50%；1240px 宽、高 min(88vh, 940px)）；创建弹窗补 `margin: auto` + `max-height: calc(100vh - 64px)`——超高弹窗安全居中不再被裁顶。助手侧栏打开时居中区域同步左移半个侧栏宽。
- **上下布局**：split 从左右栅格改为**上下结构**——预览在上（整幅宽度、40vh 限高，宽表预览更好读），四区/字段云/计算字段在下（字段多时下半区内部滚动，弹窗整体限高不裁顶）。实测（12 列应力数据集）：面板 1240×880 居中（中心 = 视口正中）、预览宽 1210px、fits=true、计算字段在下方区（install-smoke-21）。
- **空底修复**：面板高度改「随内容自适应、字段多时封顶」，字段云不再留大片空白。
- 布局回归：tsc 0；e2e 693 ok / 11 FAIL（清单与上一轮一致，DOM 类名选择器全数命中）。

## 14. 第二轮终版微调（主人逐条指示，2026-12-18 晚）

主人看过上下布局后逐条微调，全部落地并实测（12 列应力数据集，install-smoke-22）：
1. **预览 12 行**（原 8 行）：`PREVIEW_ROWS` 8→12，截断文案同步「仅显示前 12 行 × 6 列」——实测 previewRows=12、宽 1090px 整幅。
2. **面板窄一点**：1240→**1120px**。
3. **不挡菜单栏**：面板顶部固定在 **156px**（顶栏/工具栏/公式栏之下）——实测 top=156，不再覆盖菜单区。
4. **下方空白减少**：面板高度改「随内容自适应 + 上限封顶（100vh-200px）」——实测高 720、内容恰好填满无空洞；内容超限时 body 内部滚动。
5. 计算字段块在位、四区 2×2、值芯片 × 可见——复查全过。
几何断言：w=1120、top=156、h=720、previewRows=12、zones2x2=true、calcBlock=true、trunc12=true、xVisible=true（全 True）。


## 15. 第三轮：wide50 应力验证（主人指令：50 字段表格 + 10 值字段 + 4 计算字段 + 透视预览）

按主人 40 分钟等待后的计划执行（branch hz915/feedback-1218，检查点 f15ee0de → 本轮提交）。数据集 `wide50.xlsx`：50 列 × 129 行（5 维度 + 10 数值列 + 35 备注列），装机版 UI 点击驱动全链路验证（正式包无 dev 钩子，全部 DOM 点击 + 画布点选/键盘导航读数）。

### 15.1 应力验证发现并修复两个真实 bug

**Bug 1：宽布局写静态区越界（建表只落空页签）。** 新表默认 1000×20，10 值 × 多列项布局渲染跨度 41–51 列 → `writePivotRenderToSheet` 的 getRange 越界直接 throw（装机版复现：建了空「数据透视表」页签 + toast 报错；dev 带 __SHEETPI__ 复现拿全栈）。修复双保险：① `createPivotTable` 建表即按渲染跨度定容（insertSheet 带 `{sheet:{columnCount}}`，options 不认时退回无参建、写链护栏兜底）；② `writePivotRenderToSheet` 入口 `ensurePivotSheetCapacity`（本次写入完整跨度 = 主矩阵 ∪ 页字段条带 ∪ 清场盒，走 `sheet.command.set-worksheet-column/row-count` 可撤销扩容、落同一撤销批次；命令不可用退回直接改模型）——建表/改档/刷新/导入重算四条写链统一覆盖。

**Bug 2：浮点尾数格被日期形状抢成文本（聚合整列少加）。** 源值 `0.8999999999999999`（浮点尾数，真实文件也会有）显示成 `"0.9"`；`pivotCellOf` 旧判定 `disp !== String(base)` 成立且 `"0.9"` 命中「0月9日」形状 → 数值格被换成显示文本串 → 值区 sum 跳过该格 → **完成率 Q1 应 25.55 实出 14.55**（同组销售额却精确——只有尾数格被吞）。修复双保险：① `PIVOT_DATE_LIKE_RX` 二次收紧（月限 1–12、日限 1–31、"0.9" 不再像日期；d.m.y 欧式全式单独分支，裸 "14.3" 无年歧义不再命中）；② `numericDisplayMatches` 守卫（显示文本剥千分位/货币/百分号后与原始值数值相同 → 绝不当日期换显示文本），`pivotCellOf` 与 `probeColumnDateOrders` 两处同加。

**顺带**：en-US 残留旧上限文案 "1-3 value fields" → "Up to 10 value fields"（tasks.ts ×2、i18n en-US ×2、importedSpec 注释）。

### 15.2 门禁

- tsc 0；**Node 26 套全 0 FAIL**（test-pivot-create **1783/0**：+11 项 = 宽布局扩容 8（有界桩越界→先扩容再写成功/扩容命令参数/幂等/页字段跨度/旧桩兼容）+ 浮点尾数守卫 3（读源保数/聚合闭合 3.4/真日期仍换显示文本））；e2e 693 ok / 11 FAIL（FAIL 清单与既有基线逐条一致）；vite build 成功。
- dev 端到端复现验证：修复前 createPivotTable 抛 "Range is out of bounds. Max columns: 20"；修复后同一 50 列源 10 值建表成功（新表 59 列、Q1 总计逐字段与源精确一致）。

### 15.3 装机版全链路验证（install-smoke-23/24/25/26）

| # | 场景 | 结果 | 截图 |
|---|---|---|---|
| 1 | 弹窗四区投放（UI 芯片菜单逐颗点） | 50 芯片全出；区域/产品→行、季度→列、渠道/客户类型→筛选、10 数值→求和（贴新上限）；值区 10 颗、无警示、创建可点；预览 12 行 + 截断提示 | install-smoke-23-wide50-modal.png |
| 2 | 创建 + 画布 10 值布局 | 0.0s 落表（页签=数据透视表）；页字段行 A1=渠道(全部)；K5=求和项:成本率（10 值全进）；**Q1 总计逐字段核对：销售额 301616/数量 5904/成本 30512/成本率 22.4 全精确** | install-smoke-24-wide50-pivot-top.png |
| 3 | 字段面板 DOM | 上下分栏（预览在上）；取消/确定/应用+自动应用勾选；提示一行；值区 10、字段云 50、calcRows=0、预览 12 行 | — |
| 4 | 4 个计算字段 | 提成=销售额*0.1 / 毛利额2=销售额-成本 / 单价核算=销售额/数量 / 达标差=销售额-毛利 逐个保存；公式逐条正确；fx 芯片 ×4；**+ 计算字段与末颗 tag 同排（流式跟排）** | install-smoke-25-wide50-preview.png |
| 5 | 值上限演示 | 提成进值区 → 11 颗 →「最多支持 10 个值字段」警示 + 确定/应用置灰；移出销售额 → 回 10 → 警示消失恢复可应用 | 同上 |
| 6 | 确定应用 + 画布核对 | 面板关闭；K5=求和项:提成、B5=求和项:数量（销售额已换出）；A26=总计；**K26=30161.6 = Q1 销售额 301616×0.1 精确**；**H26=25.55（完成率，Bug2 修复实证：修复前 14.55）** | install-smoke-26-wide50-totals.png |

### 15.4 如实记录

- 装机版画布可视高 542px（≈22 行），逐格点选读第 22 行以下会漂移——探针改用键盘导航（合成方向键可靠）后精确；这是测试方法学，非应用缺陷。
- 会话崩溃（taskkill 脏会话）后重开，备份恢复会带回崩溃残页（如空的 数据透视表）；本次 fresh 会话创建按 uniquePivotSheetName 正确让名（数据透视表_1/2）。属既有会话恢复行为，非本轮改动引入；验证全程用「放弃」横幅 + 新会话规避。
- 安装包：`src-tauri/target-release/release/bundle/nsis/SheetPi_0.1.13_x64-setup.exe`（16.22 MiB），SHA256 `0C815A2A80FCD97476CE1414ACC2E222C96247DCEF24070573EBEFEB43C08DC`（19:37 版，含两个 bug 修复 + en-US 文案）。

### 15.5 追加：面板/弹窗宽度自适应收窄（主人看 wide50 截图反馈「太宽了」）

根因：主人高分屏 200% 缩放 → CSS 视口仅 1280px，固定 `min(1120px, 100vw-32px)` 实取 1120px 占 87% 窗宽。修复：面板 `min(1120px, max(880px, calc(100vw - 320px)))`、创建弹窗 `min(1120px, max(880px, calc(100vw - 280px)))`——大屏（视口 ≥1440）维持 1120px 舒适上限不变，小视口收窄留边。装机实测（1280 视口）：**面板 960px = 75%、两侧各留 160px**；弹窗 1000px = 78%；值区 10 颗/预览 12 行不受影响（install-smoke-27）。e2e 693/11 基线一致（e2e 视口 1440 下宽度不变）。安装包重打：SHA256 `78B6865648BE1F4DFE6D47E4C087CC56A8BD41F61B71DC12A38F3C86A7634655`。
