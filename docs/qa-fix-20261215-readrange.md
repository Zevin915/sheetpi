# QA 修复 · read-range 大区域截断 + 文本转数值批量通道（2026-12-15）

范围：**读取侧**（read-range 及其返回通道、文本转数值验证）。写入侧「一键字符转文字」由另一
worker 在 naga 工作区并行处理，本文件不涉及；两侧改动无文件级冲突（详见 §4 末尾）。

## 1. 现象（主人真实使用反馈）

助手在 4000+ 行大表上做列级换算，`task(read-range)` 读全区域拿不到完整二维数组，只得到
「84KB 级截断预览」——半截 JSON、没有行级续读信息；助手被迫退化成 sql-query 每 200 行一批、
22 批逐块搬值。

修复前后（同一 4000 行单列数据，真实助手通道，探针 `audit-tools/probes/readrange_probe.py`）：

- **修复前**：`read_range` 返回四万余字符的大 JSON → 过 `truncateToolResult` 后只剩
  `{truncated, totalLength, preview}`，preview 在数组中间被拦腰切断（结尾是切了一半的数字），
  没有 total/shown/nextStartRow 任何一个字段。
- **修复前（多列）**：读 `A1:C4200`（12600 格）直接硬报错
  「一次最多读 5000 格…缩小范围」。
- **修复后**：同样 12600 格的区域返回 6093 字符的**完整可解析 JSON**，带
  `truncated/totalRows/shownRows/nextStartRow/nextRange/note`；按 nextRange 循环续读 15 块
  即拼回全部 4201 行（值逐一比对全等）。

## 2. 根因（到行号）

两个缺陷叠加，一个在读取工具自身，一个在返回通道：

1. **读取工具硬上限过小且无续读语义** — `src/agent/toolRunner.ts`（修复前 1285 行附近）：
   A1 路径 `rows * cols > 5000` 直接抛错；数值路径（startRow/startCol/rows/cols）连检查都没有。
   结果要么报错、要么一次性读出几十 KB 的矩阵。
2. **返回通道把大结果兜底成半截 JSON 预览** — `src/tasks.ts` 的 `truncateToolResult`
   （修复前 554 行，`AgentSidebar.tsx:1855` 对每个工具结果调用）：超过 8000 字符的结果只在
   `["rows","columns","items","data","charts"]` 里找可裁数组，而 read_range 的返回键是
   **`values`（附带 display/formulas）**，不在名单里 → 落到兜底分支
   `{truncated:true, totalLength, preview: content.slice(0, 7000)}`——预览从 JSON 中间切断，
   模型既解析不出数据，也没有任何「从第几行继续」的信息。这就是「拿不到数据也不知道怎么续读」。

## 3. 改动点

| 文件 | 改动 |
|---|---|
| `src/cellRead.ts` | 新增纯函数 `packResultWithinBudget`（按 JSON 序列化预算二分最大完整行数，≥1 行）、`sliceRows`（按行号列表取行）、常量 `READ_RESULT_BUDGET = 6000`（压在 8000 字符历史截断之下，给侧栏 `_hint` 留余量） |
| `src/agent/toolRunner.ts` | `read_range` 重写（分支内）：① 格数上限 5000 → **20000**（常量 `READ_CELLS_CAP`，:33），且 A1/数值两条路径共用（:1289-1292）；② 请求的行先按可见性收进 `keepRows`，再经 `packResultWithinBudget` 按预算返回（:1364）；③ 截断时带 `truncated / totalRows / shownRows / nextStartRow / nextRange`（:1355-1361），`hiddenRows`、`rowNumbers`、`display`、`formulas` 全部同步裁齐；④ `note` 合并隐藏行说明与续读指引（`tr.readTruncated`，:1370）。不截断时返回形状与旧版完全一致 |
| `src/tasks.ts` | `truncateToolResult` 认得的键加入 `values`（:564），裁剪时把行对齐的 `display/formulas` 一起裁到同一行数（`ROW_ALIGNED_KEYS`，:550）——兜底层从「半截预览」变成「完整 JSON 的行级裁剪」。read_range 自身已按预算截断，这里是对返回通道的兜底 |
| `src/tasks.ts`（任务目录） | read-range 描述：上限改 20000 格 + 追加截断/续读说明（truncated/totalRows/shownRows/nextRange 用法），中英文同步。中文原有片段逐字保留（AI 提示词守卫 8/8 通过，未动基线） |
| `src/aiManual.ts` | 「限制」一节：读取单次 ≤5000 格 → ≤20000 格 |
| `src/i18n/zh-CN.ts`、`en-US.ts` | `readTooManyCells` 文案随新上限更新并给分块示例；新增 `readTruncated` 续读指引文案（:2315 / :2320） |
| `src/numeric.ts` | `normalizeNumericText` 补漏网案例：会计负数括号 `(1,234.56)`/`（123）`（全角括号入 FULL_WIDTH 表）、元后缀 `4567.89元`/`3元`；括号内非数字（`(1:2)`、`(备注)`）与编号保护（`(007)`、括号长数字）照旧不转 |
| `scripts/test-regress-readrange.ts` | 新增回归：预算截断纯函数、sliceRows、truncateToolResult values 键、目录/手册/接线断言、normalizeNumericText 混合列口径（59 项） |
| `audit-tools/probes/readrange_probe.py` | 新增探针：diag（前后行为对照）+ regress（R1-R6 断言，见 §5） |

与写入侧 worker 的隔离：本侧改动落在 `truncateToolResult` 函数（tasks.ts 547-575）、
`read_range` 分支（toolRunner.ts 1274-1375）、numeric.ts、cellRead.ts 追加区；不触碰
TASKS 目录数组的新增位、taskRunner 的任务分发、writeValues/convert 等写入转换链。若对方
也要动 tasks.ts 的 TASKS 数组，是不同函数区域，git 可正常合并。

## 4. 「文本转数值」批量通道验证结论

**通道本身正确，可以放心批量用。** 混合列 12 格语义逐格断言 + 4000 行批量全列断言（探针 R5/R6）：

- 转换：`'4567.89'`、`'1,234.56'`、`'￥99'`、`'12%'`、`'１２３４'` → 数值；
  真数字、真文本、纯空格、`007`、18 位编号、公式格不动。
- SUM/COUNT：转换后 JS 侧求和与引擎级 `SUM(A2:A…)` 一致（小列 7179.57 双侧全等；
  4000 行列 sum=2918400 与期望全等，引擎侧 2918400.0000000005 为浮点累加误差）。
- 本轮补修的漏网：会计负数括号与元后缀（见 §3 numeric.ts 行）。
- 一个重要确认：本应用里 `FRange.getValues()` 返回**原始值**（数值就是 number，格式化串在
  `getDisplayValues()`，探针 diag 实测），所以 text2num 不会误碰带格式的数值格；
  cellRead.ts 顶部注释里「getValues 读到拦截器替换后的显示值」的说法与实测不符，读取侧
  统一走 `getCellDatas()` 的口径是对的。

## 5. 测试证据

Node 套件（`pnpm exec tsx scripts/<script>`，全绿）：

| 套件 | 结果 |
|---|---|
| test-regress-readrange.ts（新） | 59 ok / 0 FAIL |
| test-regressions | 121 ok / 0 FAIL |
| test-regress-assistant | 236 ok / 0 FAIL |
| test-regress-files-summary | 112 ok / 0 FAIL |
| test-regress-markdown.tsx | 47 ok / 0 FAIL |
| test-companion / -prefs | 105 / 35 ok |
| test-qa-p1 | 102 ok / 0 FAIL |
| test-chart-wizards | 155 ok / 0 FAIL |
| test-search / test-sheets-panel / test-daily | 73 / 30 / 46 ok |
| test-voice / test-voice-lang | 167 / 15 通过 |
| test-convert / test-daily / test-feature-toggles | 回环全过 / 46 / 38 通过 |
| test-i18n / test-i18n-live | 22 / 7 通过 |
| **AI 提示词中文守卫** | **8 项通过，0 失败（未跑 --update-baseline）** |
| tsc --noEmit | 0 错误；`pnpm build` 通过 |

e2e（`scripts/e2e.py`，自起隔离 dev server 实跑）：**322 ok / 10 FAIL，与 HEAD 基线
（同机同法）逐条 diff 完全一致**——10 条失败是本来就存在的无头环境抖动（底部求和 pill、
批量删除确认弹窗、隐藏标记等界面用例），与本改动无关；涉及读取/转换的前段用例全过。

探针 regress（`/usr/bin/python3 audit-tools/probes/readrange_probe.py regress`，连 dev 通道）：
R1 大区域结构化截断 ✓；R2 nextRange 续读 15 块拼回 4201 行全等 ✓；R3 小区域行为不变 ✓；
R4 truncateToolResult 行级裁剪（display/formulas 同步对齐）✓；R5 混合列语义 + SUM/COUNT（小列和 7179.57，引擎侧 7179.570000000001 为浮点累加）✓；
R6 4000 行批量转换 132ms、续读 7 块 23ms、SUM/COUNT 全等 ✓。

## 6. 批量读写性能与分块建议（只评估，不实现）

各通道单次上限（当前实测/代码值）：

| 通道 | 单次上限 | 返回/写入方式 |
|---|---|---|
| read-range | 20000 格/次；返回预算 6000 字符（约 300-500 行/块，随列宽浮动） | 矩阵 JSON，截断带续读 |
| write-range | 20000 格/次 | `setValues` 整矩阵一次命令（toolRunner.ts:390） |
| formula-write | 区域随 resolveTarget，逐格平移相对引用后整矩阵写 | 同上 |
| sql-query | 载入 100000 行 / 2000000 格（2000 行分块读入）；查询结果 50 行/页，最多 200 | 分块 + hasMore |
| describe_sheet | 每次最多 1000 列（默认 100） | 列分页 columnOffset/columnLimit |
| data_op find | 扫描 200×100 格，命中上限 50 | hits + truncated |
| text2num（本次验证） | 无格数上限（按选区/给定区域全量） | 逐格 setValue |

助手侧推荐批量（按实测换算）：

- **读**：单列按 500-1000 行/块给 range（6000 字符预算下约 300-500 行/块，续读循环
  通常 ≤8 块，全列 <100ms）；多列块再小些（3 列约 150-250 行/块）。**不要再退化为
  sql-query 逐批搬值**——read-range 续读已能拿全量原始值。
- **写**：write-range 一次 ≤20000 格即可（已是整矩阵单命令）；列级换算的推荐节奏是
  「读一块（≤1000 行）→ 算 → 写一块」，块大小与读取对齐，撤销粒度也干净。

低成本批量写入优化空间（评估，未实施）：

1. **text2num 改整矩阵 `setValues`**：现在逐格 `setValue`（text2num.ts:39），4000 格 =
   4000 次命令；实测 133ms 尚可接受，但改成「先读三块矩阵 → 归一化出同形状数值矩阵（保留
   percent 的格另行批量设 numfmt）→ 一次 setValues」，命令数从 4000 降到 1-2，收益主要是
   撤销栈与命令总线的开销，改动局限在 text2num.ts 一个文件。
2. **percent 批量设格式**：`setNumberFormat` 目前也是逐格调；含百分号的批可以收集后按列
   一次设。同样属单文件小改。
3. 读取侧暂无进一步必要：readRangeBlocks 一次区域读三块矩阵，sql-query 的 2000 行分块
   模式也已把主线程让渡做好；本轮实测单列全量续读 25ms，不是瓶颈。
