# 区域批量操作接口调研（只调研，不改代码）

日期：2026-12-15 · 基于 0.1.9（e289da0）· 分支 hz915/sheetpi-range-batch-api · 调研人：AI worker（task_4d2decc48c87）

**主人已拍板（2026-12-15）**：**不分期、不裁剪最小闭环**。第 6 节「实施范围」按此口径写：指令集草案里评估可行的指令全部纳入实施范围，一次性完整交付，附总改动面与指令间依赖顺序，供下一阶段规划直接使用。

## 0. 结论一句话

**主人要的「保留换算后的万元列、删除原元列」今天做不了，缺的不是删列（`rows-cols delete-cols` 已有），而是中间那步「把一列算好的值复制粘贴为纯值」——引擎（Univer 1.4.0）已自带全部所需命令（copy/paste + 选择性粘贴含仅贴值、move-range、insert/delete-range 邻移、clear、autofill），助手 API 一条都没暴露；新 API 基本是薄封装，唯一的实打实新活是「头无选区状态下的复制→粘贴桥接」（用 Univer 内部复制缓存 + `pasteByCopyId`，不必依赖系统剪贴板）。**

## 1. 现状盘点：助手 API 全量清单（0.1.9）

模型侧只看到 `task` 工具（任务 id 枚举 + 自由参数）+ 少量元工具（get_context / describe_sheet / ask_user / skill_op / capture_page / read_page_image / screenshot）。原子能力不暴露，宿主把任务组装成内部 op 执行：`task` → `runTaskWith()`（src/features/taskRunner.ts）→ `runAgentToolWith()`（src/agent/toolRunner.ts）。任务目录定义在 src/tasks.ts `TASKS`（中文目录，`taskCatalog()` 输出给模型；文案字节稳定是提示缓存的硬约束）。

### 1.1 读类

| 任务 id | 能力 | 关键边界 |
|---|---|---|
| read-range | 读区域原始值/显示串/公式 | ≤5000 格/次；range 必填 A1；`rectWithinSelection` 全表守卫（aiPrefs.allowWholeSheet 关时须在选区内）；hiddenRows 回执；visibleOnly |
| describe-sheet / describe | 表结构统计 | describe 扫描上限 200 行×100 列 |
| sql-query | 只读 SQL（sql.js，表名 data） | 装载 ≤100000 行 / ≤2000000 格（readRangeBlocks 按 2000 行分块）；limit 默认 50、最大 200 |
| formula-evaluate / formula-list | 公式求值/列表 | 头无执行链 executeFormulas + scratchEval 兜底 |
| find | 查找 | 同 describe 扫描上限；命中 ≤50 |
| screenshot / layout-check / get_context | 截图/版面/上下文 | screenshot zoom 0.4–2.5/fit |

### 1.2 写类

| 任务 id | 能力 | 关键边界 / 回执特征 |
|---|---|---|
| write-range | 二维数组写入 | ≤20000 格/次；convertWriteValues：前导零/长数字自动保留文本（回执 textKept 列出）、"=" 开头按文本（formulaLike 提示）、asText 整段按文本；回执含实际写入区域 |
| formula-write | 写公式 | shiftFormula 做引用平移 |
| format-style / format-paint | 设样式 / 格式刷 | paint 只支持**单源格→目标区域**样式复制，undoable；style ≤2000 格快照进 agentUndoRef |
| format.merge / unmerge | 合并/拆分 | 合并 danger；merge 回执列被覆盖丢弃内容（≤20 条 + 总数） |
| rows-cols | 插入/删除/隐藏/显示 行或列 | action=insert-rows\|delete-rows\|insert-cols\|delete-cols\|hide-rows\|show-rows\|hide-cols\|show-cols；range 或 index+count（count ≤2000）；**delete-\* 升级 danger + 确认**（taskRisk，tasks.ts:459-473），undoable（tasks.ts:496-501） |
| sort / dedup / text2num / date-extract / filter-\* / group | 数据操作 | dedup remove=true danger（≤1000 行可 undoable）；sort undoable |
| summary / beautify / freeze / conditional-format / toc-create / view / resize / scroll-to / animate / page-\* | 呈现类 | 常规 write |
| chart-create / chart-update / chart-list / chart-delete / chart-collection | 图表 | chart-* 回执只报实际生效项（0.1.9 起 anchor/width/height 真生效） |
| new-sheet / rename-sheet / sheet-copy / sheet-move / sheet-hide / delete-sheet(s) / new-workbook / switch-\* / undo / redo / export-csv / save / auto-sum / zoom-to-selection | 工作簿流程 | delete-sheet/save danger |

回执风格基线（chart-* 确立）：**只报实际生效的改动、结构化字段、undoable 标志、长列表截断 ≤20 条带 total/shown**（truncateToolResult 8000 字符上限，tasks.ts:116+）。这是新指令回执要对齐的样式。

### 1.3 与两条在途分支的重叠现状

- `hz915/readrange-truncation-numeric-batch`（worktree weever）：**尚无产品代码提交**，仅新增 audit-tools/probes/readrange_probe.py。落地时预计动 src/tasks.ts（read-range 文案）、src/agent/toolRunner.ts（read_range）、src/cellRead.ts、src/i18n/*。
- `hz915/fix-char2text-partial-cells`（worktree naga）：WIP 改 src/charts.ts、src/numeric.ts，新增 src/numToText.ts。numeric.ts 被 writeValues 链引用但本调研的改动不碰它。
- 本调研新增区域操作 API 与 read-range 分支在 tasks.ts / toolRunner.ts / i18n 有**中重叠**（同文件不同函数），与 char2text 分支**几乎无重叠**。docs/qa-fix-20261215* 在本 worktree 尚不存在。

## 2. 引擎 / UI 层能力盘点与缺口表

### 2.1 UI 有、引擎有、助手 API 没有

Univer preset 开了 `contextMenu: true`（src/univer.ts），UI 右键菜单（sheet.menu.cell-insert / clear-selection / copy-special / delete / paste / paste-special / zoom-ratio 等）+ Ctrl+C/V（App.tsx 另有 clipboardData TSV 兜底，~2244-2332）覆盖的区域操作，引擎命令全部已装在 `@univerjs/sheets` / `@univerjs/sheets-ui` 1.4.0：

| UI 能力 | 引擎接口（已安装，实据） | 助手现状 | 缺口定性 |
|---|---|---|---|
| 复制/剪切/粘贴 + 选择性粘贴（值/公式/格式/列宽/边框外） | sheets-ui `sheet.command.copy/cut/paste`、paste-value/format/colwidth/besides-border；SheetClipboardService **内部复制缓存** + `pasteByCopyId(copyId, pasteType, target)`（可头无调用，贴值类型含 `SPECIAL_PASTE_VALUE`） | **无**（format-paint 只能单源格样式） | **薄封装为主 + 一处真新活**：头无状态下把任意 range 放进复制缓存并粘贴 → 新指令 copy-range |
| 区域移动 / 拖拽选区 | `sheet.command.move-range`（IMoveRangeCommandParams{toRange, fromRange}）、`move-rows` / `move-cols`（fromRange/toRange）——引擎自动处理公式引用调整与样式 | **无** | 薄封装 → move-region |
| 插入/删除单元格区域（右侧/下方邻移） | `insert-range-move-down/right`、`delete-range-move-left/up`（params: {range}） | 无——rows-cols 只能整行整列（插列=全表插列） | 薄封装 → shift-range |
| 清除全部/内容/格式 | FRange.clear()/clearContent()/clearFormat()；`clear-selection-all/content/format` | 只有内容清空（range_op clear 用 null 填充）；**清格式、连合并一起清 无** | 薄封装 → clear-range |
| 填充/序列（Ctrl+D，App 已抑制其默认快捷键修双撤销 bug） | `sheet.command.auto-fill` / `refill` / `copy-down/right`；FRange.autoFill(targetRange, applyType) | 无 | 薄封装，参数面需一次核对 → autofill-range |
| 整行整列插入/删除/隐藏 | insert-row/col（含 by-range 变体）、remove-row/col | **已有**（rows-cols，delete danger 确认） | 无缺口 |
| 单格格式刷 | 自研 format_op paint（getCellStyle 循环复制） | 已有 format-paint | copy-range what=formats 落地后可保留不动 |
| 列宽复制 | `SPECIAL_PASTE_COL_WIDTH` | 无 | 并入 copy-range 的 what 选项 |
| 跨应用粘贴（外部 TSV） | clipboardData TSV 解析（App 兜底） | 无 | **不新增**：模型侧等价物是 write-range（模型自报数据）；系统剪贴板交互属 UI 层，AI 不走 |

助手反向也有引擎没有的自研能力（sql-query、chart-*、describe 等），说明「助手 API ⊂ 引擎」不成立，但与本次缺口无关。

### 2.2 结论

主人场景（B 列元 → C 列万元算好后：复制 C 列为纯值、删 B 列）里，**三步只有第一步缺**：copy-range（贴值）缺失；delete-cols 已有且带 danger 确认。其余指令（move/shift/clear/autofill）是同族补全，主人拍板全量纳入。

## 3. 参照语义（Excel 对象模型 + Univer 1.4.0 实装源码 + Handsontable 14.6.1 官方类型）

### 3.1 Excel 对象模型（稳定知识，语义基准）

- `Range.Copy(Destination)` / `Range.Cut(Destination)`：一次性复制/移动到目标（Destination 省略则进剪贴板态）；公式引用按相对偏移自动平移。
- `Range.PasteSpecial(Paste:=xlPasteAll|xlPasteValues|xlPasteFormulas|xlPasteFormats, Operation, SkipBlanks, Transpose)`：选择性粘贴；**xlPasteValues 贴的是缓存计算值，不带公式、不调引用**——正是「万元列」语义。
- `Range.Insert(Shift:=xlShiftDown|xlShiftToRight)` / `Range.Delete(Shift:=xlShiftUp|xlShiftToLeft)`：区域级插入/删除 + 邻移；`EntireColumn.Delete` 整列。
- `Range.Clear / ClearContents / ClearFormats`；`Range.AutoFill(Destination, Type:=xlFillDefault|xlFillCopy|xlFillFormats|xlFillValues|xlFillSeries)`。
- 剪贴板形态：系统剪贴板 + `Application.CutCopyMode` 蚂蚁线状态；但 **COM 自动化最佳实践是 `Copy Destination:=` 一步式，不落剪贴板态**——佐证 AI API 应做无状态一步式复制。

### 3.2 Univer 1.4.0（本仓实装，最权威）

- 命令面：§2.1 表所列全部引擎命令（类型定义在 node_modules `@univerjs/sheets` lib/types：move-range.command.d.ts、move-rows-cols.command.d.ts、insert-range-move-down.command.d.ts、delete-range-move-left.command.d.ts 等）。
- 剪贴板实现（`@univerjs/sheets-ui` lib/es index.js 实读）：`SheetClipboardService.copy()` 从**当前选区**取内容 → `generateCopyContent` → 写入**内部缓存** `_copyContentCache.set(copyId, …)`（copyId 嵌在 HTML 载荷里）→ 同时写系统剪贴板；`paste()` 优先识别内部 copyId 走内部粘贴；**公开方法 `pasteByCopyId(copyId, pasteType, target)` 可绕过系统剪贴板直接从缓存贴到指定目标**。粘贴类型枚举 `PREDEFINED_HOOK_NAME_PASTE`：DEFAULT_PASTE、SPECIAL_PASTE_VALUE / FORMULA / FORMAT / COL_WIDTH / BESIDES_BORDER、DEFAULT_PASTE_COLUMNS/ROWS。
- Facade：FRange 有 setValues/getValues/getFormulas/insertCells(shiftDimension)/deleteCells(shiftDimension)/clear/clearContent/clearFormat/autoFill(targetRange, applyType)/getDataRegion，**无 copyTo**；FWorksheet 有 insertRows/deleteRows/moveRows(rowSpec, destinationIndex)/moveColumns。
- 头无桥接点：`copy()` 读的是 ISelectionManagerService 当前选区 → 头无路径 = 先 `setSelection` 到源区域再触发 SheetCopyCommand（或直接调 generateCopyContent 层），随后 `pasteByCopyId`。**这是唯一需要实现期 spike 验证的点**（3.4 剪贴板结论）。

### 3.3 Handsontable 14.6.1（npm 官方 d.ts，npmmirror 拉取实读）

- `alter(action: 'insert_row_above'|'insert_row_below'|'insert_col_start'|'insert_col_end'|'remove_row'|'remove_col', index|[[index,amount],…], amount?)`：行列结构变更，支持批量二元组。
- `populateFromArray(row, col, input[][], endRow?, endCol?, method: 'overwrite'|'shift_down'|'shift_right')`：区域填充 + 邻移选项。
- `batch()/batchRender()/batchCalculation()`；`emptySelectedCells()`；`spliceCol/spliceRow`。
- copyPaste 插件：`copy()/cut()`、`pasteMode: 'overwrite'|'shift_down'|'shift_right'`、rowsLimit/columnsLimit——**纯系统剪贴板**，核心插件无「只贴值/只贴格式」变体（值随 TSV、格式随 HTML 走）。
- manualRowMove/manualColumnMove 插件：`moveRows(rows[], finalIndex)` / `moveColumns(columns[], finalIndex)`。
- 对照结论：HT 的剪贴板语义弱于 Univer 的类型化内部粘贴；Univer 的 `SPECIAL_PASTE_*` 已覆盖 Excel PasteSpecial 主干，进一步佐证「会话内缓存 + 类型化粘贴」路线。

### 3.4 剪贴板互操作结论

**AI API 采用会话内区域缓存（Univer 内部 copyId 缓存 + pasteByCopyId），不做系统剪贴板互操作。**理由：① 头无调用拿不到用户手势，系统剪贴板写入/读取在 Tauri webview 里受权限与焦点约束（App.tsx 的 TSV 兜底本身就是这个痛点的证据）；② 内部缓存路径下 SPECIAL_PASTE_VALUE/FORMAT/FORMULA/COL_WIDTH 语义引擎全包（含公式引用平移、合并处理），自研等价物成本高；③ copy() 副作用是同时写了系统剪贴板，这对用户无害甚至有用（AI 复制后用户可直接 Ctrl+V）；④ 跨应用粘贴需求已由 write-range（模型自报数据）覆盖。实现期需一次 spike：验证头无 setSelection→SheetCopyCommand→pasteByCopyId 闭环，若选区操作脆弱则退化路线 = what=values 走「读缓存值→写值」组合（readRangeBlocks+convertWriteValues 现成）、formats 走 getCellStyle 循环泛化 format-paint、formulas 走 getFormulas+shiftFormula+写回。

## 4. 指令集草案（全部纳入实施范围）

命名对齐现有目录（write-range/read-range/rows-cols 的 kebab 风格）。每条给出参数、回执（chart-* 风格：只报实际生效、undoable、长列表 ≤20 条带 total）、风险等级。示例全部用自造数据（示例表：A 列 `项目`，B 列 `金额(元)`，C 列 `金额(万元)`）。

### 4.1 `copy-range`（核心，主人场景缺口）

复制源区域并按类型粘贴到目标（一步式，无剪贴板状态残留；等价 Excel `Copy Destination` + `PasteSpecial` 合体）。

- 参数：`source`（A1，必填）、`target`（A1 左上角或等尺寸区域，必填）、`what`: `"all" | "values" | "formulas" | "formats" | "colWidths"`（默认 all）、`sheet?`、`sourceSheet?`（跨表复制预留）。可选 `transpose`（预留，实现期评估引擎支持面后定）。
- 语义：all=完整复制（值+公式+格式，含引用平移）；values=纯计算值（**万元场景**：`copy-range source=C2:C9 target=B2 what=values` 后 B 列即纯值万元，再 `rows-cols action=delete-cols range=B:B`）；formulas=公式+格式，引用按偏移平移（引擎内建）；formats=仅格式（泛化 format-paint 到区域）；colWidths=仅列宽。
- 实现：Univer 内部缓存路线（§3.4）；values 兜底组合路线已列。undo：copy 部分非变更，undo 单位=paste 变更集。
- 回执：`{ copied: {range, sheet, cells}, pasted: {range, sheet, cells, what}, formulaAdjusted?: n, overwrittenCells?: n, mergesApplied?: n, undoable: true }`；引擎拒绝时如实报 `failed` + 原因。
- 风险：write（目标覆盖在回执里披露 overwrittenCells，不做 danger——与 write-range 覆盖语义同级）。

### 4.2 `move-region`

- 参数：`source`、`target`、`by`: `"cells" | "rows" | "cols"`（默认 cells）、`sheet?`。
- 实现：by=cells → `sheet.command.move-range`；rows/cols → `move-rows`/`move-cols`（引擎自带公式调整）。列重排场景（把 C 列移到 A 列前）不再需要 复制→插列→删列 三连。
- 回执：`{ moved: {from, to, cells}, by, formulaAdjusted?: n, undoable: true }`；目标碰撞行为以引擎实际结果如实回执（spike 确认引擎是拒绝还是覆盖）。
- 风险：write。

### 4.3 `shift-range`（区域级插入/删除 + 邻移）

- 参数：`range`、`op`: `"insert" | "delete"`、`direction`: insert→`down|right`，delete→`up|left`、`sheet?`。
- 实现：`insert-range-move-down/right`、`delete-range-move-left/up` 单命令薄封装。与 rows-cols 区分：rows-cols 是整行整列（影响全表宽度/高度），shift-range 只在 range 覆盖的列/行范围内邻移（如只在 B:D 三列里插一块下移的区域）。
- 回执：insert → `{ inserted: {range, direction, cells}, undoable: true }`；delete → `{ deleted: {range, cells}, discardedNonEmpty?: [...≤20 + total], undoable: true }`（对齐 merge 回执的丢弃披露）。
- 风险：insert=write；**delete=danger**（对齐 rows-cols delete-\* 先例，走 needConfirm 确认卡）。

### 4.4 `clear-range`

- 参数：`range`、`what`: `"content" | "format" | "all"`（默认 content）、`sheet?`。
- 实现：content=FRange.clearContent()（或现有 null 填充，取引擎语义更全者）；format=clearFormat()；all=clear()（含拆合并）。现有 range_op clear 保留兼容，文案指向新任务。
- 回执：`{ cleared: {range, what, cells}, mergesRemoved?: n, undoable: true }`。
- 风险：content=write；**format/all=danger**（清格式不可由内容反推，对齐破坏性确认原则）。

### 4.5 `autofill-range`

- 参数：`source`（样本区）、`target`（填充到哪，必含 source）、`applyType`: 引擎枚举映射（series/copyOnly/formatOnly，实现期以 1.4.0 `sheet.command.auto-fill` 实参核对后定名）、`sheet?`。
- 实现：FRange.autoFill / auto-fill 命令薄封装。
- 回执：`{ source, filled: {range, cells}, applyType, undoable: true }`。
- 风险：write。

### 4.6 不新增的指令（明确排除）

- `paste-tsv` / 系统剪贴板粘贴：write-range 已覆盖（§3.4 ④）。
- `move-columns` 独立任务：并入 move-region by=cols。
- `format-paint` 退役：保留不动（已有用户依赖），copy-range what=formats 是其超集。

## 5. 改动面评估（全量范围）

每条指令动同一组文件，按指令×文件矩阵（●必改 ○视情况）：

| 文件 | copy-range | move-region | shift-range | clear-range | autofill-range | 说明 |
|---|---|---|---|---|---|---|
| src/tasks.ts（TASKS/TASKS_EN/taskRisk/taskUndoable） | ● | ● | ● | ● | ● | 新增 5 个目录条目；taskRisk 对 shift-range delete、clear-range format/all 升 danger（tasks.ts:459 先例）；taskUndoable 补条目（tasks.ts:496 先例） |
| src/features/taskRunner.ts | ● | ● | ● | ● | ● | 新增 5 个 case 派发到 range_op 系 op（taskRunner.ts:87-118 派发风格） |
| src/agent/toolRunner.ts | ● | ● | ● | ● | ● | 核心实现；复用 resolveTarget/parseA1Range/runUndoGrouped/mark/invalidateMeta；copy-range 需新增「选区→SheetCopyCommand→pasteByCopyId」桥接与 values 兜底组合 |
| src/i18n/zh-CN.ts / en-US.ts | ● | ● | ● | ● | ● | 回执文案；**中文已有键字节稳定**（scripts/test-ai-prompt-guard.ts 守卫），新增键追加 |
| src/agent.ts | ○ | ○ | ○ | ○ | ○ | 仅当系统提示或工具描述需要点名新能力；任务 id 枚举自动从 TASKS 生成 |
| src/AgentSidebar.tsx | — | — | ○ | ○ | — | 仅当 danger 确认卡需要新字段（现 needConfirm/taskUndoable 机制预计够用） |
| audit-tools/probes/ | ● | ● | ● | ● | ● | 新增头无 e2e 探针脚本（对齐 readrange_probe.py 先例），自造数据 |

与在途分支合并顺序建议：**先落 read-range 分支再动 tasks.ts/toolRunner.ts/i18n**（中重叠、同文件不同函数，后落者 rebase 成本低）；char2text 分支无依赖可并行。

风险复用点：danger 确认（taskRisk → needConfirm → AgentSidebar 确认卡带 undoable 提示）与回执截断（truncateToolResult）均无需新建机制。

## 6. 实施范围（主人已拍板：不分期，全量交付）

**不做分期、不做最小闭环裁剪。§4 指令集草案里评估可行的 5 条指令全部纳入实施范围，一次性完整交付。**（AI worker 执行效率优先，无工期约束。）

### 6.1 总改动面

- 5 条新任务 id（copy-range / move-region / shift-range / clear-range / autofill-range）+ 5 个 toolRunner 实现 + 目录/风险/undo 元数据 + i18n 回执 + 探针。
- 代码增量估计：tasks.ts ≈ +120 行（中英目录+元数据），taskRunner.ts ≈ +30 行，toolRunner.ts ≈ +350～450 行（copy-range 约占一半，含头无桥接与兜底路线），i18n ≈ +60 键，探针 ≈ +300 行。合计产品代码约 600～700 行量级。
- 依赖的既有设施（全部现成）：resolveTarget/parseA1Range/expandWholeRange、runUndoGrouped(Async)、convertWriteValues、shiftFormula、readRangeBlocks/organizeCellRead、truncateToolResult、taskRisk/taskUndoable/needConfirm、IUndoRedoService undo 任务、meta 缓存失效。

### 6.2 指令间依赖顺序（规划直接用）

1. **clear-range（S）**——最先：最薄封装，顺便把「区域 op 通用脚手架」（参数解析→runUndoGrouped→回执→undoable）打样，后续四条复用。
2. **shift-range（S/M）**——单命令封装，验证 commandService 执行引擎命令 + danger 确认链（delete 方向）；owner 场景删列已有 rows-cols，此条是范围邻移补全，无硬依赖。
3. **move-region（M）**——同 2 的模式 ×3 命令；**spike：目标碰撞语义**（引擎拒绝还是覆盖）决定回执字段。
4. **copy-range（L，关键路径）**——主人场景的唯一缺口所在。**前置 spike（最先做）：头无 setSelection→SheetCopyCommand→pasteByCopyId 闭环**；spike 通过走引擎路线（all/formulas/formats/colWidths 全类型免费），不过则 what=values 走读+写组合兜底、formats 泛化 format-paint、formulas 走 shiftFormula。内部依赖：values 路线先行（场景兜底），再 formats，再 formulas/all/colWidths。
5. **autofill-range（M）**——独立，靠后：auto-fill 命令参数面（applyType 枚举）需对照 1.4.0 实装核对，无其他指令依赖它。
6. **收尾贯穿**：目录/风险/undoable 元数据与 i18n 随各条落地；探针每条一个，最后统一回归 undo 链（copy→delete-cols 两步 undo）与 danger 确认卡。

硬性顺序约束只有两条：① **copy-range 必须先于任何依赖「留值删原列」流程的验收**（它就是场景缺口本身）；② 头无剪贴板 spike 在 copy-range 动工前出结论，决定其实现路线分支。其余排序是风险/验证递进，无代码依赖。

### 6.3 工作量估计（单条 S/M/L + 总量）

| 指令 | 估计 | 依据 |
|---|---|---|
| clear-range | S（~0.5 天） | 3 个引擎方法直封 |
| shift-range | S/M（~0.5-1 天） | 4 个单参数命令 + danger 链 |
| move-region | M（~1 天） | 3 命令 + 碰撞语义 spike + 公式调整计数 |
| copy-range | L（~1.5-2.5 天） | 头无剪贴板 spike + 5 种 what + 兜底路线 + 合并/引用边角 |
| autofill-range | M（~0.5-1 天） | 参数面核对 + 封装 |
| 元数据/i18n/探针（共享） | ~0.5 天 | 随各条摊销 |
| **全量合计** | **~4.5-6.5 人日（L）** | 一次性交付；不含 read-range 分支合并与发布流程 |

## 7. 开放问题（实现期决断，不阻塞规划）

1. 头无剪贴板闭环 spike 结果 → copy-range 路线（引擎路线 vs 组合兜底）。
2. move-range 目标碰撞语义（引擎拒绝/覆盖/部分成功）→ 回执字段。
3. auto-fill 的 applyType 枚举名与语义核对（1.4.0 实装为准）。
4. copy-range 跨表（sourceSheet≠sheet）：引擎命令带 fromUnitId/fromSubUnitId 参数，理论可行，实现期一并验证；不通过则 v1 限同表并在目录文案里如实标注。
5. transpose（转置粘贴）：引擎有 DEFAULT_PASTE_COLUMNS/ROWS 与 Transpose 粘贴钩子，支持面待核；未核过前目录文案不承诺。
