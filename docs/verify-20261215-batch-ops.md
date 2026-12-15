# 批量区域操作 API · 独立验证报告（item 30 收尾验证）

> 日期：2026-12-15 · 验证者：glm-5.4（独立验证 worker，没参与实施）· 只验证不修复
> 验证对象：main `d2e3bcc`（合并 `hz915/batch-ops-api@11bfdba`，B0 `5b6032b` → B6 `11bfdba`）
> 验证分支：`hz915/batch-ops-verify`（从 main `d2e3bcc` 切出）· 依据：`docs/plan-20261215-batch-ops.md`（1566 行，通读）
> 配套探针：`audit-tools/probes/verify_batch_ops_probe.py`（25 条，只打印不断言，不进 89 条门禁）
> 测试数据全部自造（h1 / a1 / old1 / 甲乙丙 / 12345 这类占位），不含任何真实业务数据。本次验证耗时：小时级。
>
> **当前状态（2026-12-16）**：flash 修复经复验、两轮补修后最终确认通过，`hz915/batch-ops-fix` @ `0efe3f4` 可并 main，见 §7.7.4。§0–§6 是 12-15 对 main `d2e3bcc` 的首轮验证，结论里的「应修 5 条」已在 fix 分支修掉。

## 0 结论

**可以进入「随下次发版交付」：没有阻断项。** 五条指令的主路径（回执、确认卡、撤销、拒绝）和规划一致，门禁数字与实施报告逐项相同，e2e 失败清单与我自己在合并前的 main（`89f3450`）上现跑的基线逐条一致。独立抽查找到 5 条「应修」和 12 条「建议」，都是边角上的口径与文档问题，没有数据丢失或损坏。

| 门禁 | 实施报告 | 本次复跑 | 判定 |
|---|---|---|---|
| `tsc --noEmit` | 绿 | exit 0，无输出 | ✅ |
| `test-batch-ops.ts` | 154 | 154 ok / 0 FAIL | ✅ |
| `test-regress-assistant.ts` | 239 | 239 ok / 0 FAIL | ✅ |
| `test-i18n.ts` | 22 | 22 项通过 | ✅ |
| `test-confirm-undo.ts` | 61 | 61 passed | ✅ |
| `test-ai-prompt-guard.ts` | 8（未刷基线） | 8 项通过（未带 `--update-baseline`） | ✅ |
| pytest `test_batch_ops.py` | 89 | 89 passed（143 s） | ✅ |
| e2e | 367 ok / 11 FAIL | 367 ok / 11 FAIL（共 378 项）；11 条与基线逐条相同 | ✅ |

问题分级：**阻断 0 · 应修 5（Y1–Y5）· 建议 12（J1–J12）**，明细见 §5。

最该先看的两条：

- **Y1** `move-region by=rows/cols` 挪了行 / 列之后，SheetPi 自己的大纲分组不跟着走：再折叠会藏错行，展开后有一行藏死。
- **Y2** `shift-range op=delete` 的 `refErrors` 只数本表、还把表里原有的 `#REF!` 也数进去（实测断 3 个报 1、断 1 个报 2）。

## 1 环境与方法

- worktree `/Users/hz/orca/workspaces/sheetpi/batch-ops-verify`。分支起初落在 `e289da0`（不是 main），已快进到 `d2e3bcc`（0 个本地提交，纯快进）。
- dev server：`node node_modules/vite/bin/vite.js --port 5198 --strictPort --host 127.0.0.1`（5189 被实施 worktree 占着，没动）。
- Python：worktree 内自建 `.venv`（已在 `.gitignore`）—— Python 3.14.7 + pytest 9.2.0 + websocket-client 1.9.2（规划 §4.2 验证过的组合）。
- 做法：① 通读规划，对照 `git diff 89f3450 d2e3bcc`（21 个文件，+5525 / −20）逐条核；② 复跑门禁；③ 另写 25 条探针专挑规划没写的角度（`audit-tools/probes/verify_batch_ops_probe.py`）；④ e2e 另在合并前的 main 上跑了一遍基线做对照。
- 没做的：真实模型冒烟（§6.3）、桌面版 / Windows / 真实 Excel 复核、大文件稀疏模式下跑五条指令。

## 2 门禁复跑

### 2.1 命令与输出

```text
pnpm exec tsc --noEmit
  → exit 0，无输出（4.0 s）

pnpm tsx scripts/test-batch-ops.ts            → 结果: 154 ok, 0 FAIL
pnpm tsx scripts/test-regress-assistant.ts    → 结果: 239 ok, 0 FAIL
pnpm tsx scripts/test-i18n.ts                 → ===== i18n 机制：22 项通过，0 项失败 =====
pnpm tsx scripts/test-ai-prompt-guard.ts      → ===== AI 提示词中文守卫：8 项通过，0 项失败 =====
pnpm tsx scripts/test-confirm-undo.ts         → 61 passed, 0 failed

SHEETPI_URL=http://127.0.0.1:5198/ .venv/bin/python3 -m pytest audit-tools/probes/test_batch_ops.py -q
  → 89 passed in 143.00s (0:02:23)
  → 分类与规划 §5.3 一致：Spike 12 + EngineFacts 21 + ClearRange 15 + CopyRange 12 + MoveRegion 10 + ShiftRange 13 + AutofillRange 6

SHEETPI_URL=http://127.0.0.1:5198/ .venv/bin/python3 scripts/e2e.py   （预热后）
  → 结果: 367 ok, 11 FAIL
```

加跑了一项规划门禁之外的：`scripts/` 下全部 26 个 Node 测试脚本全部 exit 0，其中透视四套 `test-pivot-create` 792/0、`test-pivot-getpivotdata` 49/0、`test-pivot-package` 57/0、`test-pivot` 61/0——合并后的 main 上透视一侧没有被带坏。

### 2.2 e2e 失败清单：对照的是现跑的基线

把 `89f3450`（合并批量操作之前的 main，已含透视 PB-6）用 `git archive` 导出到临时目录，同机、同 Python、同方法各跑一遍（都先预热）：

| | ok | FAIL | 合计 |
|---|---|---|---|
| 合并前 `89f3450` | 330 | 11 | 341 |
| 合并后 `d2e3bcc` | 367 | 11 | 378 |
| 差 | +37 | 0 | +37 |

- 11 条 FAIL 的名称和取值两边逐条相同：底部求和 pill ×3、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格。
- 两边共有的检查名上，状态翻转 0 条（`大文件加载+全选流畅` 两边都过，只是耗时数字不同）。
- 多出来的 37 条正好是 15.7d40–d44，全绿。

### 2.3 复跑时踩到的坑（给下一个复跑的人）

1. **夹具要生成四套，不止透视两套。** `public/test-assets/` 整个目录不入库，`test.xlsx`、`big.xlsx` 也要先 `make-test-xlsx.ts`、`make-big-xlsx.ts`，否则 e2e 第一例就报「not a zip file」。
2. **冷启动必崩，而且 pytest 预热不了。** 第一轮 e2e 在 131 ok 之后崩在 15.7e：
   ```text
   RuntimeError: Runtime.evaluate: {'code': -32000, 'message': 'Inspected target navigated or closed'}
   9:39:00 PM [vite] (client) dependency optimized: sql.js
   9:39:00 PM [vite] (client) optimized dependencies changed. reloading
   ```
   pytest 的 89 条不经过 SQL 窗口，跑完 dev server 仍是冷的。正式跑之前要先用 e2e 本身预热一遍。
3. **两个 dev server 别共用 `node_modules/.vite`。** 我给基线目录软链了 node_modules，两个 vite 共用一份依赖缓存：基线的第一遍正式跑在 15.7e 等到 30 s 超时（`WebSocketTimeoutException`），等服务器空闲后重跑才得到 §2.2 的数字。
4. 规划 §5.6 的门禁命令没写 `SHEETPI_URL` 之外的端口约定，DEVELOPMENT.md 第 87 行仍写 e2e「333 项」（现为 378 项），见 J8。

## 3 规划逐条核对

图例：✅ 与规划一致；⚠️ 有出入或要留意（对应建议条目）；❌ 与规划不符（对应应修条目）。

### 3.1 §2 语义（五条指令的共同约定与各自步骤）

| 规划条目 | 判定 | 证据 |
|---|---|---|
| §2.1.1 入口与派发：`TASKS` 末尾 5 条、中英各一；`taskRunner` 5 个 case；`range_batch_op` 分支；`skipRangeExpand`；`agent.ts` 不用改 | ✅ | diff 与规划代码逐字一致；`task` 工具枚举 66 个、5 条新 id 在末尾（探针 V1） |
| §2.1.2 区域参数：单格 / 区间 / 整列 / 整行；倒序区间；`$` 与空白；整行整列按所在表已用区域展开；表名前缀同表放行、异表 `bo.sheetPrefix`；`bo.badRange` / `bo.outOfBounds` / `bo.tooLarge` | ✅ | 3 万行的表上 `B:B` 展开成 `B1:B3`（D2）；`L1:M2 超出了工作表的范围（30 行 × 12 列）`（X1）；`$C$2:$C$3` 可用（X2） |
| §2.1.3 工作表参数：省略 = 活动表；模糊匹配 + 候选名单；`sourceSheet?` / `targetSheet?` 省略 = `sheet` | ✅ ⚠️ | `找不到工作表「不存在的表」，现有：明细、旧表`；⚠️ 没按规划调 `resolveTarget`，而是内联了一份口径相同的 `sheetOf`（见 J12） |
| §2.1.4 副作用：活动表还原；shift 先激活再切回；粘贴浮标与复制缓存清理；不改变用户正在看的表 | ✅ | 非活动表上 move / copy / autofill / shift 之后活动表与页签都还是原表（A1–A6）；S8 |
| §2.1.5 回执：扁平、顶层 `sheet` / `range`、实际格数、列表 ≤20 + `*Total`、附注 ≤5、不用保留键名 | ✅ | 各回执见 §4.1；附注 5 格后加 `…`（N1） |
| §2.1.5「什么都不会改时不执行：不进撤销栈、不置脏、不弹确认卡」 | ❌ | 四个 note 场景（同位置 / 无公式 / 无可清 / 无可挪）做到了；空区域上的 copy / move / autofill 和 danger 指令的空操作没做到 → **Y3、Y4** |
| §2.1.6 错误：`throw new Error(tf("bo.xxx"))`；拒绝都在执行前；引擎 false / 抛异常两道兜底 | ✅ | 被拒绝后数据不动（D1、X1 的 `bottom`）；`engineRefused` / `engineThrew` 代码路径在 |
| §2.1.7 合并规则表（11 行） | ✅ ⚠️ | 逐行与实现一致，pytest 四个 `test_merged_cells` 全绿；⚠️ `formats` / `all` 遇到「只有无样式合并」的区域回 `changed:false`，与目录文案「连同区域内的合并单元格」不符 → **Y4(b)** |
| §2.1.8 隐藏行：copy / clear / autofill 拒绝；move 提示 `hiddenRows`；shift 不限制 | ✅ | pytest 三条 `test_filter_hidden_rows_are_refused` + `…move_along` |
| §2.1.9 上限 20000；`by=rows/cols` 不限；shift 只限 `range` | ✅ | 恰好 20000 格通过、20020 格拒绝（D1）；2 万行表上邻移带 19998 格照常执行（X5） |
| §2.1.10 一条引擎命令一步撤销；跨表一步还原；`changed !== false` 才 `mark()` | ✅ | §4.2 |
| §2.2 clear-range 七步 + 回执 + 三种 `what` 都是 danger | ✅ | e2e d40；回执 `{"sheet":"清除验收","range":"B2:B4","what":"content","clearedCells":3,"undoable":true}` |
| §2.3 copy-range 十步 + 五种 `what` + 同位置判定 + 值就绪守卫 | ✅ ⚠️ | S1–S8；刚写完 4999 个公式立刻原地贴值，空格 0、残留公式 0（D6）；⚠️ 值就绪之外的两处口径见 **Y5**、J2 |
| §2.4 move-region `by=cells` 六步；`by=rows/cols` 五步 | ✅ ❌ | 碰撞拒绝 / 覆盖预览 / 最终位置都对（e2e d42、d44，X3）；❌ 规划没考虑大纲分组 → **Y1** |
| §2.5 shift-range 六步；`rowsAdded` / `colsAdded` 按实际差 | ✅ ⚠️ | 实测差与回执一致、撤销还原（X4）；⚠️ `refErrors` 口径 → **Y2** |
| §2.6 autofill-range 八步（形状校验、合并、隐藏行、try/catch） | ✅ | pytest `test_bad_targets_are_refused`；非活动表上源带合并照常整块复制（A5） |
| §2.7 风险与确认一览 | ✅ | 探针 N1：clear=danger；copy=write；move 默认 write、`overwrite:true` 且非 rows/cols 才 danger；shift insert=write、delete=danger；autofill=write；`taskUndoable` 五条全 true |
| §2.8 错误文案 28 个 `bo.*` + 4 个 `sb.*` | ✅ | zh / en 与规划逐字一致（多出 `bo.badBy`、`bo.badOp` 两个合理补充）；占位符中英一致 |
| §2.9 脚手架：纯函数段可被 Node 直接 import；执行器段 | ✅ ⚠️ | 纯函数 11 个都在；⚠️ `withActiveSheet` 实际是 `await` 的（规划写「同步、中间不 await」），实测页签与活动表都不闪，行为无碍 |

### 3.2 §4.2 每批改动

| 批次 | 提交 | 核对结果 |
|---|---|---|
| B0 | `5b6032b` | ✅ 只动 5 个文件、`src/` 一个没碰；`requirements.txt` 两行；`.gitignore` 加 `.pytest_cache/`；README pytest 小节；DEVELOPMENT.md 一行 |
| B1 | `42a3249` | ✅ `toolRunner.ts` 只改 8 行（规划上限 60）；新分支 5 行（上限 12）；`AgentSidebar` 泛化成 `taskConfirmNote`，`merge` 仍走 `mergeDiscardNote`；i18n 的 `bo` 命名空间在 `voiceErrors` 之后（zh 2463 行 / en 2468 行），`sb` 四条紧挨 `mergeDiscardNote`，没碰 `tr` 尾部 |
| B2 | `28c172b` | ✅ 手册第一条配方与规划 §6.4 逐字一致 |
| B3 | `8c3ef3c` | ✅ `taskRisk` / `catalogRisk` 各加一行 |
| B4 | `bfc055d` | ✅ |
| B5 | `4c8a3e3` | ✅ 手册第二条配方逐字一致 |
| B6 | `11bfdba` | ✅ ⚠️ 文档改了 7 个文件；⚠️ 标题写「任务目录 65 个」、正文和文档都是 66（J8） |

回滚清单（§4.4）的成立条件也看了：五条指令在 `tasks.ts` / `taskRunner.ts` / `batchOps.ts` / i18n 里都是各自独立的一段，共用的辅助函数都在纯函数段。唯一交叉点是 `runMove` 复用了 `runCopy` 的 `copyTargetRect`（纯函数段，不影响单条摘除）。

### 3.3 §5.5 验收用例

| 用例 | 判定 | 与规划预期的出入 |
|---|---|---|
| 15.7d40 clear-range 确认卡 | ✅ 8/8 | 无 |
| 15.7d41 主人场景 | ✅ 10/10 | 最终值是 `1.2345 / 25 / 0.8`（规划写 `1234.5 / 25000 / 800` 是笔误，`12345 ÷ 10000 = 1.2345`）；已记在进度记录与 §44.5 |
| 15.7d42 move + shift | ✅ 8/8 | insert 回执多一个 `rowsAdded: 2`；确认卡文案是「被挤出去的 2 个…」（规划 §5.5 写「删除后这 2 个…」，与它自己的 §2.8 不一致）；三步后 B 列为 `item / 空 / 空 / 甲 / 乙 / 丙`；三处都已记 |
| 15.7d43 autofill + 目录 | ✅ 4/4 | 无 |
| 15.7d44 move 碰撞 | ✅ 7/7 | 无 |

§5.7 的判定口径（新增全绿 + 失败清单不比基线多）满足，见 §2.2。

## 4 实现质量抽查

### 4.1 回执字段口径（对照规划附录 D）

| 字段 | 判定 | 实测 |
|---|---|---|
| 通用：`sheet` / `range` / `source` / `undoable` / `changed` / `note` | ✅ | 与 D.1 一致；`_hint` 读得到 `上一步=copy-range→明细 C2:C4` |
| clear：`what` / `clearedCells`（按 `what` 数实际格）/ `mergesRemoved`（>0 才报） | ✅ | `clearedCells: 2, mergesRemoved: 1`（X6 ②） |
| copy：`cells` / `formulasReplaced` / `overwrittenCells` / `mergesSet` / `colWidths` / `refErrors` / `sourceSheet` | ✅ ⚠️ | 与 D.2 一致；⚠️ `what=formats` 也报 `overwrittenCells`（J2） |
| move：`by` / `movedCells` / `overwrittenTotal` + `overwritten` / `mergesMoved` / `hiddenRows` / `sourceSheet` | ✅ | `{"sheet":"明细","source":"C:C","range":"A:A","by":"cols","movedCells":4,"undoable":true}` 与规划示例逐字相同 |
| shift：`op` / `direction` / `shiftedCells` / `discardedTotal` + `discarded` / `rowsAdded` / `colsAdded` / `mergesMoved` / `refErrors` | ✅ ❌ | `rowsAdded` / `colsAdded` 确实按执行前后实际差（X4：30 → 31 → 32、12 → 13，撤销回 30 / 12）；❌ `refErrors` → **Y2** |
| autofill：`applyType` / `filledCells` / `overwrittenCells` / `mergesSet` | ✅ | 与 D.2 一致 |
| `rowsAdded` / `colsAdded` 按实际差 | ✅ | 每次都与 `getMaxRows()` / `getMaxColumns()` 的前后差对上 |
| 确认卡触发条件 | ✅ ❌ | 条件与 §2.7 一致（探针 N1 的 `taskRisk` 表、e2e d40 / d42 / d44）；❌ 空操作的 danger 指令仍弹卡 → **Y4(a)** |
| 确认卡文案 | ✅ ⚠️ | 四个键的文案与 §2.8 逐字一致；⚠️ 无首句时「并拆开…」悬空（J4） |
| 确认卡上写的 = 实际会发生的 | ✅ ❌ | e2e d42（丢弃 2 格）、d44（覆盖 2 格）里附注与回执的数对得上；❌ 无样式合并那一种不一致 → **Y4(b)** |
| `undoable` 语义 | ⚠️ | 执行过的都是 `true`、一步撤得回（§4.2）；`changed:false` 的回执没有撤销按钮；⚠️ 空操作回执也报 `true` → **Y3** |
| 跨表 / 活动表处理 | ✅ ⚠️ | 执行前后活动表一致（A1–A6）；⚠️ 在非活动表上做同表 move 之后点撤销，用户会被带到那张表（U1，和 G8 同类，规划只列了跨表）→ J7 |

### 4.2 撤销链路

| 场景 | 判定 | 实测 |
|---|---|---|
| 同位置 `all` / `formats` / `colWidths` | ✅ | 不执行，`changed:false` |
| 同位置 `values`（公式与常量混合、带加粗和数字格式） | ✅ | 公式换成值、格式保留；撤销后公式回来、值重算；重做再变回值（G1） |
| `overwrite:true` 的 move | ✅ | 撤销后被覆盖的格子和源都回来（G3） |
| copy（带合并）→ move（带合并、覆盖）→ 撤销两步 | ✅ | 合并数、数据逐步还原（G11） |
| move rows / cols | ✅ | 行高列宽跟数据一起还原（X3） |
| 非活动表 / 从未渲染过的表上带合并的 move（同表、跨表进、跨表出）、copy all、autofill、shift | ✅ | 合并位置与数据都对，撤销还原（A1–A6） |
| shift insert 让表长高 | ✅ | 撤销回原行数（X4、X5） |
| 非活动表上 shift 之后撤销 | ✅ | 用户不会被带走，仍在原表（U2） |
| 透视夹具工作簿上五条指令连做再撤销 11 步 | ✅ | 两张表内容哈希回到原样（H1） |
| 引擎怪癖：autofill 目标在源内 | ✅ | 进不了引擎，`bo.badFillTarget` 拒绝 |
| 引擎怪癖：合并格被移出负行 | ✅ | 任务层到不了（行号 ≥ 1 + 越界检查）；只是 `mergeRects` 吞异常属于「失败放行」（J10） |
| 2 万行 × 8 列上邻移 19998 格再撤销 | ✅ | 52 ms / 107 ms，数据与行数还原（X5） |

### 4.3 边界

| 边界 | 判定 | 实测 |
|---|---|---|
| 空区域 | ⚠️ | clear → `changed:false` ✅；copy / move(cells) / autofill → 假成功 ❌（Y3） |
| 单格 | ✅ | 四种形状的 pytest 全绿 |
| 整行整列 | ✅ | move(cells) `C:C → F:F`、clear `3:3` → `A3:F3`、copy `1:1 → 6:6`、by=rows / cols（E9、X3） |
| 含公式含格式混合 | ✅ | G1；copy all 带格式与合并（S2）；move 后公式跟随（pytest M1）；autofill 公式外推（F2） |
| 跨表引用 / `#REF!` | ⚠️ | clear 后重算（C4）、move 与 insert 后跟随（C2、C3）✅；delete 后本表与别表共 3 个公式断掉、回执只报 1（C1）→ Y2 |
| 大区域性能（任务层，含扫描与置脏） | ✅ | 清 20000 格 37 ms；复制 20000 格 110 ms；邻移带 19996 格 46 ms；2 行填到 5000 行 27 ms；挪 1999 行（45977 格）15 ms；4999 个公式原地贴值 242 ms（D6） |
| 落点贴着表边 | ✅ | `K1:L2` 通过、`L1:M2` 拒绝；`by=rows` 的 `28:30 → 31:31` 拒绝（X1） |
| 参数健壮性 | ⚠️ | 大小写严格（`Insert` / `CELLS` / `DOWN` 都报错，可接受）；⚠️ `what: "constructor"`、`applyType: "toString"` 被放行（J1） |

### 4.4 与透视的交互、目录计数、提示词实量

| 项 | 判定 | 证据 |
|---|---|---|
| `batchOps` 与 pivot 互不引用 | ✅ | `src/pivot/` 里没有 `batchOps` / `range_batch_op`；`batchOps.ts` 不引 pivot；`batchOps` 的引用方只有 `toolRunner.ts` 和 `AgentSidebar.tsx` |
| pivot 的「已编辑」标记、保存链路 | ✅ | 靠通用的 mutation 监听器置脏，保存时 `edited = !!doc.dirty`；五条指令的 mutation 都会走到，不需要额外接线 |
| 透视 Node 测试 | ✅ | 合并后 4 套全绿（§2.1） |
| 透视夹具上实跑 | ✅ | 订单明细 / 透视表两张表上五条指令 + 撤销 11 步，全部还原（H1） |
| 任务目录计数 | ✅ | `TASKS.length` = 66，`TASKS_EN` = 66，id 一一对应、无重复；文档（AI 能力设计 §44 / 1154 行、README ×2）都写 66 |
| 提示词实量 | ✅ | `buildAiManual('', '', 30)` = **23,996** 字符；`taskCatalog()` = **10,361**；`agentSystemPrompt()` = **696**；与 §44.6、进度记录一致 |
| 目录里五条指令各出现一次、风险标注 | ✅ | `clear-range（清除区域·danger）`、`move-region（移动区域·write；by=cells 且 overwrite=true 时 danger）` 等 |

### 4.5 文档收口与规划笔误登记

§6.5 的六项（aiManual 实量、AI 能力设计 §44、进度记录、DEVELOPMENT.md、README ×2、audit-tools README）都落了。与实际行为不符或过时的：

- ❌ §44.2 与规划 §2.1.5 写「算到 `changed: false` 时……不弹确认卡」，实际 danger 指令在自主档下照常弹（Y4a）。
- ⚠️ §44.7 写 insert「与已用区域是否够到表底无关」会让人以为每次都长；实测是带里 / 该行有内容才长，而且是累计的（X4、J6）。
- ⚠️ 进度记录说五条引擎事实「AI 能力设计 §44.7 已记」，§44.7 里实际只有三条（单数字种子、autofill 形状、恒 `activate`）；同位置粘贴进撤销栈、合并格移出负行 `getMergeData()` 抛错这两条只在进度记录里。
- ⚠️ DEVELOPMENT.md 第 87、379 行 e2e 仍是「333 项」。

实施方登记的「与规划出入」逐个核过。进度记录里是 5 个编号（第 1 条打包了 5 条引擎事实，第 5 条里有两件事），再加上提示词长度那段的目录计数——任务里说的「B6 清单 7 条」按「5 个编号 + 第 5 条拆开 + 目录计数」算对得上：

| # | 事项 | 登记情况 | 规划正文 |
|---|---|---|---|
| 1 | 引擎事实：同位置粘贴进撤销栈 | 进度记录 ✅ | §1.2 K5 仍是旧说法，未回写 |
| 2 | 引擎事实：单数字种子照抄（5,5,5,5） | 进度记录 + §44.7 ✅ | F2 / §2.6 已改 ✅ |
| 3 | 引擎事实：autofill 目标在源内清源尾、双向乱填 | 进度记录 + §44.7 ✅ | F3 仍是旧说法 |
| 4 | 引擎事实：合并格移出负行后 `getMergeData()` 抛错 | 进度记录 ✅ | 规划里没有这条事实 |
| 5 | 引擎事实：`withActiveSheet` 必须恒 `activate()` | 进度记录 + §44.7 ✅ | — |
| 6 | 快照夹具格式 | 进度记录 ✅ | 附录 A 已改 ✅ |
| 7 | 主人场景数值笔误 | 进度记录 + §44.5 ✅ | §5.5 / 附录 B 未回写（进度记录「遗留」里已说明） |
| 8 | `rowsAdded` / `colsAdded` 引擎会长表 | 进度记录 + §44.7 ✅ | §2.5 / N3 未回写 |
| 9 | 15.7d42 最终 B 列、insert 回执带 `rowsAdded` | 进度记录 ✅ | §5.5 未回写 |
| 10 | 15.7d42 删除确认卡文案 | 进度记录 ✅ | §5.5 未回写 |
| 11 | 目录 65 → 66 | 进度记录 + §44.6 + README ✅ | B6 提交标题与规划 §6.5 仍写 65 |

没有遗漏未登记的实质性出入。规划正文有一批旧说法没回写，进度记录里声明了这一点；建议在规划开头加一行指针（J8）。

## 5 问题清单

### 阻断（0 条）

无。

### 应修（5 条）

**Y1 · `move-region by=rows/cols` 之后大纲分组不跟随**（探针 Y1 / Y2 / Y3）

- 现象：引擎把行 / 列（连同隐藏标记）挪走了，SheetPi 的分组记录（`groupsRef` 里的 `start` / `count`）没动。之后折叠分组会藏错行，展开后有一行藏死。
- 复现（Y1）：A1:A12 = 1…12，`task(group, {action:"create", kind:"row", start:4, count:4})` 并折叠（第 5–8 行隐藏）→ `task(move-region, {by:"rows", source:"2:2", target:"10:10"})`。此时隐藏的是第 4–7 行（数据 5 6 7 8，正确），分组记录仍是第 5–8 行。再展开分组 → 可见性 `111011111111`：**第 4 行（值 5）还藏着**；再折叠 → 藏的是第 5–8 行（值 6 7 8 9）。
- 复现（Y3）：列分组 C–E → `move-region {by:"cols", source:"A:A", target:"F:F"}` → 折叠 → 可见性 `110001`，藏的是 d / e / a，而分组的 c / d / e 已经在 B–D 列。
- 影响：不丢数据，但分组功能在这张表上从此对不上；用户看到的是「一行不见了」。触发条件是该表有分组，且 AI 挪的行 / 列跨过了分组边界。根因不在 `batchOps.ts`：分组平移的监听器只认插行 / 删行 / 插列 / 删列四种 mutation；按代码看手动拖动行 / 列走的是同一个 mutation，应该同样触发（未实测）。
- 建议修法：在 `src/features/ops.ts` 的 `shiftGroupsForMutationWith` 里加两个分支。引擎发的 mutation 是 `sheet.mutation.move-rows`（参数 `sourceRange.startRow/endRow`、`targetRange.startRow`）和 `sheet.mutation.move-columns`（`sourceRange.startColumn/endColumn`、`targetRange.startColumn`）。把分组区间按行置换重映射：落在被挪带内的 → 平移到落点；夹在源和落点之间的 → 整体 ± n；跨边界的 → 按现有 remove 分支的做法裁剪。放在监听器里可以同时覆盖手动挪动和撤销 / 重做。修完把 Y1–Y3 改成断言并入 `test_batch_ops.py`。

**Y2 · `shift-range op=delete` 的 `refErrors` 口径不准**（探针 C1 / E4）

- 现象：`countRefErrors(sheet, afterUsed)` 只扫目标表的已用区域，而且是「操作后表里所有含 `#REF!` 的公式数」。
  - 少数：删 `明细!B2:B3`，本表 D1、别表 `汇总!A1`（`=明细!B2`）、`汇总!B1`（`=SUM(明细!B2:B3)`）共 3 个公式变成 `#REF!`，回执 `refErrors: 1`。
  - 多数：表里原本有一个 `=#REF!*2`，这次只新断 1 个，回执 `refErrors: 2`。
- 影响：这是 danger 指令，模型会拿这个数字向用户汇报「有 N 个公式断了」。跨表断链完全看不到。
- 建议修法：执行前把整个工作簿各表的 `#REF!` 公式数记下来，执行后再数一遍，报差值；有余力把格子列出来（`汇总!A1`，最多 20 个 + 总数）。附录 D.2 的措辞本来就是「变成 `#REF!` 的公式格数」。

**Y3 · 空区域上的 copy / move(cells) / autofill 是「假成功」**（探针 B1 / B2 / B3 / U3 / F4）

- 现象：源是空的、目标也是空的时候照样执行，回执 `{"cells":0,"overwrittenCells":0,"undoable":true}`（move 是 `movedCells:0`，autofill 是 `filledCells:0`）。后果三条：干净文档被标成「未保存」（U3：`dirty` false → true）；撤销栈多一条空条目（撤销计数 +1）；侧栏那条消息上有撤销按钮（F4：`undo_buttons: 1`），点下去什么都不发生（前一步的真实改动还在，这点无害）。
- 与规划的出入：§2.1.5 写的是「什么都不会改时不执行……不进撤销栈、不置脏」；规划的执行步骤只给了同位置 / 无公式两种 `changed:false`，没覆盖这种。
- 建议修法：`runCopy` 里源没有内容、样式、合并，目标也没有任何东西时直接回 `changed:false`（新增一个 note 键，比如 `bo.nothingToCopy`）；`runMove` 的 `by=cells` 和 `runAutofill` 同理（源既无内容也无样式时不发命令）。`by=rows/cols` 是真的换顺序，不在此列。

**Y4 · 确认卡与文档对 `changed:false` 的两处不实**（探针 F1 / F2 / X6）

- (a) 自主档下 `clear-range` 清一个空区域、`shift-range delete` 无可丢，**仍然弹卡**，卡上还写「执行后可撤销」；点执行后拿到 `changed:false`。§44.2 和规划 §2.1.5 都写「不弹确认卡」。原因是 `taskRisk` 只看参数，和 rows-cols 的删除一样。
  建议修法二选一：把文档改准（最省，推荐先做）；或者让 `batchOpConfirmNote` 能返回「这次不会改任何东西」的信号，确认链据此跳过弹卡。
- (b) `what=formats` / `all`，区域里只有一个无样式的合并：确认卡附注写「并拆开 1 个合并单元格：B5:C5」，执行却回 `changed:false`「这个区域里没有可清除的内容」，合并还在。原因在第 5 步的计数只数格子不数合并。这违反了规划自己的约束「确认卡上写的 = 实际会发生的」，也和目录文案「连同区域内的合并单元格」不符。
  建议修法：`formats` / `all` 的 `clearedCells` 把完整在内的合并算进去，命令照发。

**Y5 · `copy-range what=values` 贴到别处不带数字格式，目录和回执都没提**（探针 B8）

- 现象：源是 `2026-01-01`（日期格式）、`25.60%`（百分比），`copy-range {source:"A1:A3", target:"C1", what:"values"}` 之后目标显示 `46023` / `0.256`；回执 `{"cells":3,"formulasReplaced":1,"overwrittenCells":0,"undoable":true}` 没有任何提示。原地贴值保留格式（`25.00%`），主人场景不受影响。
- 与规划的出入：§1.2 K9 明确写「目录文案必须讲清」，§6.1 的目录文案（实现照抄了）没讲。
- 建议修法：目录 copy-range 的描述里补半句「values 贴到别的位置不带数字格式（日期会变成数字）」，或在回执里加一个提示字段。改目录会让提示词基线变化，要不要改、何时改由主人定。

### 建议（12 条）

| # | 事项 | 证据 | 建议 |
|---|---|---|---|
| J1 | 枚举校验用了 `in`，原型链上的名字被放行：`what:"constructor"` / `"toString"`、`applyType:"toString"` 都回成功，实际什么都没贴 / 没填 | X2 | 改成 `Object.hasOwn` 或 Set |
| J2 | `copy-range what=formats` 贴到有内容的落点，内容原样保留，回执却报 `overwrittenCells: 4` | E1 | 和 autofill 一样，`formats` 不报这个字段 |
| J3 | 只含空白的格子被当成空的：`clear-range` 回 `changed:false`，空格留在表里 | B5 | 空白串也算内容（至少 clear 这一侧） |
| J4 | 确认卡附注没有首句时「并拆开 N 个合并单元格：…」的「并」字悬空 | X6 ② | 单独一条文案 |
| J5 | `bo.needArg` 被 `op` 复用，报出来是「缺少 op（A1 写法，如 B2:D5）。」 | X1 | 给非区域参数单独一个键 |
| J6 | shift insert 的表高 / 表宽是累计增长的：往下插看同列下方有没有内容、往右插看该行有没有内容，有就按 range 高 / 宽加，离表底多远都一样；同一列里插两次 30 → 32 | X4 | 引擎行为，回执已如实报；在 §44.7 写准，并注明连续插入会把表越撑越长 |
| J7 | 在非活动表上做同表 move，之后点撤销用户会被带到那张表（引擎与页签一致） | U1 | 规划 §2.1.4 只列了跨表，补一句 |
| J8 | 文档：DEVELOPMENT.md e2e「333 项」应为 378；e2e / pytest 的前置条件（四套夹具、预热、端口）没有写在一处；B6 提交标题与规划 §6.5 的「65 个」；§44.7 的覆盖范围与增长规则说法；规划正文里 K5 / F3 / §5.5 / 附录 B 的旧说法 | §2.3、§4.5 | 逐条改；规划开头加一行「已知笔误见进度记录与 §44」 |
| J9 | 测试补强：`test-batch-ops.ts` 的 i18n 段只查了 `sb.clearNote` / `clearMergeNote`，没查 `moveOverwriteNote` / `shiftDiscardNote`（两边的键都在）；分组 × move、跨表 `#REF!`、空操作没有用例 | 代码阅读 | 修 Y1–Y4 时把本报告的探针改成断言并入 pytest |
| J10 | `mergeRects` / `scanCells` / `usedRect` / `countRefErrors` 吞异常后当「没有」：`getMergeData()` 一旦抛错（B0 记过 `Range is out of bounds`），合并保护就静默放行 | 代码阅读，未复现 | 合并这一处失败时宁可报 `bo.engineThrew`，或至少留日志 |
| J11 | `cellShow` 用 `String(cell.v)`，富文本这类对象值会显示成 `A1=[object Object]` | 代码阅读，未复现（没造出富文本格） | 对象值退化成显示前若干字符 |
| J12 | `sheetOf` / `expandWholeRange` 是 `meta.resolveSheet` + `commands.resolveTarget` / `appHelpers.expandWholeRange` 的内联副本（为了不让 Node 测试把 Univer 和 CSS 带进来）；今天逐行对过口径一致，以后改原函数时这里不会跟着变 | 代码阅读 | 把两段纯逻辑抽到 `meta.ts` / `appHelpers.ts` 之外都能 import 的纯模块里，两边共用 |

## 6 结论

### 6.1 能否进入「随下次发版交付」

**能。** 理由：

1. 规划 §2 的语义、§4.2 的改动面、§5.5 的验收用例逐条对得上，出入都登记过。
2. 门禁数字与实施报告完全一致；e2e 的 11 条红是合并前就有的，我自己现跑的基线逐条相同。
3. 撤销链路在我加的场景里没有一处回不去：同位置贴值、覆盖式移动、带合并的跨表移动、从未渲染过的表、2 万行的长带、透视夹具上连撤 11 步。
4. 5 条应修都不丢数据，且各有明确的修法。

### 6.2 交付前建议的处理顺序

1. 先改文档里说错的两句（§44.2 的「不弹确认卡」、§44.7 的增长规则）——零风险。
2. 下一轮 flash 修 Y1（分组跟随）和 Y2（`refErrors` 差值）；这两条是用户直接看得见的错误结果。
3. Y3、Y4(b) 一起修（都是「算出不会改就别发命令」）；Y5 等主人对目录文案拍板。
4. J1–J5 顺手；J8 的 DEVELOPMENT.md 数字顺手。

### 6.3 没做的

- **真实模型冒烟**：没做。本机没有在跑的模型服务；本地 27B 模型要占十几 GB 内存，验证时机器只剩约 8 GB 可用、还有别的 worker 在跑，没敢起；我手里也没有可用的 API key。助手链路是用 e2e 的 mock 模型走通的（真实工具执行、真实确认卡、真实撤销），缺的只是「模型看到新目录后会不会选对指令」这一步。建议发版前由主人用自己的 key 在 dev 构建上手测两句话：「把金额列除以 10000 存为新列，然后删掉原列」「把第 3 行移到第 1 行前面」。
- 桌面版 / Windows / 真实 Excel 复核，大文件稀疏模式下的五条指令。

## 附录 A · 探针与复现

探针文件：`audit-tools/probes/verify_batch_ops_probe.py`（25 条，只打印不断言；文件名不是 `test_` 开头，不影响 89 条门禁的收集，已核对 `pytest audit-tools/probes --collect-only` 仍是 89）。

```bash
# 全部
SHEETPI_URL=http://127.0.0.1:5198/ .venv/bin/python3 -m pytest -s -q -p no:cacheprovider audit-tools/probes/verify_batch_ops_probe.py
# 只跑某个发现
... -k "groups"            # Y1
... -k "ref_errors"        # Y2
... -k "noop"              # Y3
... -k "card or undo_button or note_vs_receipt"   # Y4
... -k "values_lose"       # Y5
```

| 探针编号 | 对应 |
|---|---|
| Y1 / Y2 / Y3 | 应修 Y1 |
| C1 / E4 | 应修 Y2 |
| B1 / B2 / B3 / U3 / F4 | 应修 Y3 |
| F1 / F2 / X6 | 应修 Y4 |
| B8 | 应修 Y5 |
| E1 / B5 / X2 / X4 / U1 | 建议 J2 / J3 / J1 / J6 / J7 |
| A1-A4 / A5-A6 / G1-G3-G11 / X3 / D6 / H1 | 正面证据：非活动表 + 合并、撤销链路、行高列宽、性能与值就绪、透视夹具 |

验证过程中还跑过一批一次性探针（D1–D9、E2、E4、E9、G6、G12、N1、N2、P1、V1、V2、W1、X1、X5 等），结论已并入正文，脚本没有入库；需要的话按正文描述的场景可以重写。

## 附录 B · 证据摘录

e2e 新增用例的几条原始输出（`e2e-run2.log`）：

```text
ok: clear-range：确认卡附注文案: 将清除 3 个有内容的单元格：B2=12345、B3=250000、B4=8000（可撤销）
ok: clear-range：回执字段: {'sheet': '清除验收', 'range': 'B2:B4', 'what': 'content', 'clearedCells': 3, 'undoable': True, ...}
ok: 主人场景：第3步 copy-range 回执: {'sheet': '万元验收', 'source': 'C2:C4', 'range': 'C2:C4', 'what': 'values', 'cells': 3, 'formulasReplaced': 3, 'undoable': True, ...}
ok: 主人场景：最终结果纯数值无公式/无 #REF!: [['"item"', '"amount_wan"'], ['"甲"', '1.2345'], ['"乙"', '25'], ['"丙"', '0.8']]
ok: 主人场景：撤销一步后 amount 列回来、列顺序和数据还原: [['"item"', '"amount"', '"amount_wan"'], ['"甲"', '12345', '1.2345'], ...]
ok: d42：第2步 shift-range insert 回执: [{'sheet': '移动验收', 'range': 'B2:B3', 'op': 'insert', 'direction': 'down', 'shiftedCells': 1, 'rowsAdded': 2, 'undoable': True, ...}]
ok: d42：第3步 shift-range delete 回执: [{'sheet': '移动验收', 'range': 'C2:C3', 'op': 'delete', 'direction': 'up', 'discardedTotal': 2, 'discarded': ['C2=12345', 'C3=250000'], 'shiftedCells': 1, 'undoable': True, ...}]
ok: move overwrite 执行回执: {'sheet': '移动验收', 'source': 'C2:C3', 'range': 'E2:E3', 'by': 'cells', 'movedCells': 2, 'overwrittenTotal': 2, 'overwritten': ['E2=old1', 'E3=old2'], 'undoable': True, ...}
ok: autofill：回执: [{'sheet': '填充验收', 'source': 'B2:B3', 'range': 'B2:B6', 'applyType': 'series', 'filledCells': 3, 'undoable': True, ...}]
结果: 367 ok, 11 FAIL
```

---

## 7 复验（flash 修复后的确认轮，2026-12-16）

> 验证对象：`hz915/batch-ops-fix` @ `f1186e7`（基于 main `1a6d7df`，9 个提交 `3927b39…f1186e7`，未合 main）
> 验证分支：`hz915/batch-ops-reverify`（从 fix 分支切出）· 只验证不修复
> 配套：`audit-tools/probes/verify_batch_ops_reverify_probe.py`（21 条，只打印不断言）、`scripts/verify-batch-ops-remap.ts`（分组重映射的穷举核对）

### 7.1 结论

**这一版先不并 main。** 上一轮 5 条应修的修复方向都对：门禁数字与修复报告逐项相同，修复 worker 留的 5 个核对点里 ②③④⑤ 通过，① 的三个场景也通过。问题出在 ① 的实现 `remapGroupForLineMove` 的跨边界分支——它把一批 main 上本来正确的情形改错了，是修复引入的回归（下面记作 **N1**，定级应修·中）。最典型的一种是「在分组内部挪行」：分组 4–12 行，把第 7–8 行挪到第 5 行前面，记录变成「第 4-10 行」，撤销后进一步变成「第 4-8 行」。

协调者裁定（2026-12-16）：先补修再并 main。补修后用同一套穷举脚本做快速复核，通过再报「可并 main」。其余不阻塞的发现记为下一轮 backlog，本轮不动。

> 进展：补修 `35dc44c` / `70b5c45` 已复核，N1 修好；另记一条 N9（我给的参照规则自带的弱点，应修·低），协调者同样裁定并入前改掉；`4acd8e6` / `0efe3f4` 改完后最终确认通过。当前状态见 §7.7.4。

### 7.2 回归复跑（fix @ f1186e7）

| 门禁 | 修复报告 | 本次复跑 | 判定 |
|---|---|---|---|
| `tsc --noEmit` | 绿 | exit 0 | ✅ |
| `test-batch-ops.ts` | 175 | 175 ok / 0 FAIL | ✅ |
| `test-regress-assistant.ts` | 264 | 264 ok / 0 FAIL | ✅ |
| `test-confirm-undo.ts` | 61 | 61 passed | ✅ |
| `test-i18n.ts` | 22 | 22 项通过 | ✅ |
| `test-ai-prompt-guard.ts` | 8 | 8 项通过（未带 `--update-baseline`，跑完工作区干净） | ✅ |
| pytest `test_batch_ops.py` | 102 | 102 passed（161 s） | ✅ |
| e2e | 422 ok / 11 FAIL | 422 ok / 11 FAIL（共 433 项） | ✅ |

- e2e 的 11 条红与 §2.2 的基线清单逐条同名，没有新增失败。多出来的 55 项（378 → 433）是 main 上后来合入的透视用例，fix 分支没改 `e2e.py`。
- 加跑的：`scripts/` 下全部 26 个 Node 测试脚本全部 exit 0（含透视四套）；`pytest audit-tools/probes --collect-only` 仍是 102 条，新加的复验探针没有被收进门禁。
- 冷启动第一遍 e2e 照例崩在 15.7e（§2.3 第 2 条），预热后跑的是正式数字。

### 7.3 五个核对点

| # | 核对点 | 判定 | 证据 |
|---|---|---|---|
| ① | 分组跟随：折叠 `[4,8)` 后把 `2:2` 移到 `10:10`，展开后全部可见；再折叠藏 0 基 3–6；列分组折叠 `vis=100011` | ✅ ❌ | 三个场景都对：记录「第 5-8 行 → 第 4-7 行」，展开后 `stillHiddenAfterExpand=[]`，再折叠藏值 5 6 7 8；列分组「B-D 列」、`vis=100011…`。❌ 场景之外的跨边界形态改错，见 N1 |
| ② | refErrors：删格断 3 报 3，`refErrorCells` 列出 `汇总!A1/B1`；原有 `#REF!` 与挪位不误报 | ✅ | `refErrors: 3, refErrorCells: ["明细!D1","汇总!A1","汇总!B1"]`；原有 `=#REF!*2` 的那条只报新断的 1 个、列表 `["明细!D1"]`；`direction:left` 的跨表断链也计入；一次断 25 个时列表 20 条、总数 25 |
| ③ | 空区域：copy / move(cells) / autofill 三指令 `changed:false`、文档 dirty 不变、撤销栈不涨 | ✅ | 三条都是 `changed:false` + 新 note；撤销计数 1 → 1、dirty false → false；侧栏那条消息上撤销按钮 0 个 |
| ④ | 确认卡：danger 空操作仍弹卡（与 §44.2 新口径一致）；formats 只有含合并格时卡写「将拆开…（可撤销）」，回执 `clearedCells=2`、`mergesRemoved=1` | ✅ | 自主档下空区域的 clear-range、无可丢的 shift delete 仍弹卡，回执 `changed:false`；只有无样式合并的 B5:C5：附注「将拆开 1 个合并单元格：B5:C5（可撤销）」，回执 `clearedCells: 2, mergesRemoved: 1`，合并真的拆了；10×4 的无样式合并 `clearedCells: 40` |
| ⑤ | 目录：copy-range 中英文各含「贴到别的位置不继承源列的数字格式」，提示词长度略涨 | ✅ | 中英目录都含这句；`buildAiManual('', '', 30)` = 24,719（§44.6 记的 23,996），`taskCatalog()` = 10,925（原 10,361），`agentSystemPrompt()` = 696 不变 |

### 7.4 N1 · 分组重映射在跨边界形态上改错（应修·中，修复引入的回归）

**现象。** 分组记录是从大纲条的 `title` 直接读的（没有靠折叠 / 展开去试，那样会把 hideRows / showRows 压进撤销栈）。下面区间都是 0 基、左闭右开；「带」是被挪的行，「落点」是 `t`。

| 形态 | 例子 | 应为 | 现实现 | main `1a6d7df` |
|---|---|---|---|---|
| 组内挪行（落点也在组里） | 组 `[3,12)`，带 `[6,8)` → `t=4` | 不变 `[3,12)` | `[3,7)` | `[3,12)` ✅ |
| 同上，往下挪 | 组 `[3,12)`，带 `[4,6)` → `t=10` | 不变 | `[3,7)` | `[3,12)` ✅ |
| 组内挪行之后撤销 | 同第一行 | 撤销回 `[3,12)` | `[3,5)`（每撤一次再小 2） | — |
| 折叠状态下组内挪行 | 第 4-12 行折叠，`7:8 → 5:5` | 不变 | 「第 4-10 行」，展开后第 11-12 行还藏着 | — |
| 组包住整条带、落点仍在组内 | 组 `[3,12)`，带 `[4,6)` → `t=8` | 不变 | `[3,7)` | 不变 ✅ |
| 组与带部分重叠、上移、头部在中间带 | 组 `[9,16)`，带 `[14,15)` → `t=2` | 保留头部 `[10,15)` | `[9,15)`，把不属于组的第 10 行也算进去 | 不变（也不对） |
| 组从带内开始、下移 | 组 `[5,10)`，带 `[4,7)` → `t=12` | 保留头部 `[10,12)` | `[4,7)`（留下的是尾部） | 不变（也不对） |
| 组包住带、上移、落点在组外 | 组 `[3,12)`，带 `[6,8)` → `t=1` | 保留头部 `[5,12)` | `[3,7)`，含被挪过来的第 2-3 行 | 不变（也不对） |
| 落点插进分组内部（组在带外） | 组 `[2,10)`，带 `[11,12)` → `t=5` | 撑大成 `[2,11)` | 不变 `[2,10)`，原第 10 行掉出 | 不变（同样不对） |
| 折叠 + 跨界 | 组 10-16 行折叠，第 15 行移到第 3 行前 | — | 展开后第 15、16 行还藏着 | 展开后第 15 行藏着 |

列方向行为完全对称（`cols_within_group_up`、`cols_S1_up_head_shifts` 等同名列用例结果相同）。

**穷举。** `pnpm tsx scripts/verify-batch-ops-remap.ts`（14 行、组 1–5 行、带 1–3 行、所有落点）：

```text
共 30540 种；映射后连续（有唯一正确答案）22244 种，其中现实现正确 21522 种（96.8%），错 722 种
  A 组整段在被挪带里：1567 种，错 0
  B 组整段在带外（中间 / 不动）：19430 种，错 0
  C1 组包住整条带、落点也在组内（组内挪行）：417 种，错 312
  D 组与带部分重叠：830 种，错 410
对合（正向再反向回到原区间）：22244 种，失败 722（参照实现失败 0）
映射后不连续（没有唯一正确答案）8296 种：现实现的记录只含本组行 / 刚落下的被挪带 5992 种（72.2%），参照实现 8296 种
```

判据与实现无关：把分组的每一行按行置换映射之后如果仍然连续，答案就是唯一的。错的 722 种全部落在 C1 和 D——而 main 上这两类是「不动」，正好是对的。随机 60 组走真实监听器（探针 `random60`）结论一致：组整段在带外 29/29、夹在中间 15/15、整段在带内 1/1 全对；与带部分重叠 8 组里 4 组的记录含外来行；落点插进分组内部 7 组全部是「记录不变」，覆盖本组行 50%–88%。

**根因。** 跨边界分支照搬了 remove 分支的算式（`removed` = 重叠行数、`start = min(g1, s)`），但移动不是删除：行没有消失，留下来的那部分停在哪儿取决于方向和它在带的哪一侧。落点插进分组内部的情况则根本没处理（原样返回）。fix 分支自带的 3 条 pytest 和 15 条 tsx 断言只覆盖了不跨边界的形态，tsx 里唯一的跨界用例 `rg("row", 3, 4, 4, 2, 8)` 恰好是算对的那一种。

**建议修法**（纯函数，约 20 行；参照实现就在 `scripts/verify-batch-ops-remap.ts` 的 `remapRef` 里，跑同一穷举 22244/22244、对合 0 失败、不连续的 8296 种记录也都干净）：

1. 把分组的每一行按行置换映射，升序。
2. 映射后连续 → 直接用这一段。组内换位、落点仍在组内、整段在带内、夹在中间、不动，全都自然覆盖。
3. 不连续、且被挪带的原位置不在分组里（落点插进了分组内部）→ 和插行一致，把组撑大 `count + n`。
4. 其余（分组有一部分被带走）→ 保留含首行的那段连续区间。

被带走的那部分撤销时回不来是这种「一个分组只有一个连续区间」的模型固有的，可以不处理，建议在代码注释里写明。

### 7.5 其它新发现（协调者裁定：记为下一轮 backlog，本轮不动）

| # | 级别 | 现象 | 证据 |
|---|---|---|---|
| N2 | 应修·低 | autofill 的源是空格、延伸区里有内容时，`series` / `copy` 照常执行并把延伸区清空：B1 空、B2:B6 = v2…v6，回执 `filledCells: 0, overwrittenCells: 5`，B2:B6 全空。write 风险、不弹卡，可撤销。main 上原本就这样，Y3 只处理了「空对空」 | 探针 R-N6 |
| N3 | 建议 | Y3 的残留：`copy-range` 的 `values` / `formulas` 在源只有样式（加粗的空格）时仍照常执行，回执 `cells: 0, undoable: true`，实际什么都没贴（空操作判断用的是「内容或样式」，没按 `what` 区分）；`colWidths` 两列列宽相同时也照常执行、撤销栈 +1、文档置脏 | R-N1、R-N3 |
| N4 | 建议 | 新断的公式和原有断链同文本时，`refErrorCells` 把原有那格也列出来：`refErrors: 1`，列表 2 格。做差是按「表名 + 公式文本」计数的，列表却把同文本的格子全推了进去 | R-R1 |
| N5 | 建议 | §44.7 新写的「往右插看该行**右边**有没有内容」不准：该行只有 range 左边有内容时也会加列（D2 右插、内容只在 A2/B2 → `colsAdded: 1`） | R-X1 |
| N6 | 建议 | 文档数字过时：§44.6、第 1154 行、README 写 66 条 / 23,996 字符，现为 69 条 / 24,719 字符（多出的 3 条是 main 上透视 PB-5 的 `pivot-create` / `pivot-list` / `pivot-refresh`，不是 fix 分支引入的）；fix 分支 9 个提交没有进度记录条目；`audit-tools/README.md` 第 67 行的 pytest 条数仍写 89（现 102）。协调者已安排补修时一并更新 | R-P1 |
| N7 | 建议 | `remapGroupForLineMove` 放在 `batchOps.ts`，`ops.ts`（通用模块）反过来 import 功能模块；整段回滚批量操作时 `ops.ts` 会跟着断。建议抽成一个两边都能 import 的小纯模块 | 代码阅读 |
| N8 | 建议 | 分组被裁掉的那部分撤销后回不来（组 `[2,6)` 带走 `[4,6)` → 记录 `[2,2)`，撤销后仍是 `[2,2)`）。单区间模型的固有限制，注释里写明即可 | 探针 `S1_down_undo` |

上一轮建议项里本轮没动的（J2 formats 也报 `overwrittenCells`、J3 空白格、J5 `needArg` 文案、J9–J12）复跑结果不变。refErrors 改成全簿前后各扫一遍之后的性能没问题：两张 2 万行 × 8 列的表上一次 shift delete 100 ms；已用区域被角落一个格子拉满 10 万行 × 26 列时 90 ms。

### 7.6 补修后的快速复核清单

1. **穷举**：在补修后的分支上 `pnpm tsx scripts/verify-batch-ops-remap.ts` → 「映射后连续 22244 种全对、对合 0 失败、`结果: PASS`」。
2. **真实监听器**：`pytest -s -q audit-tools/probes/verify_batch_ops_reverify_probe.py -k groups` → `within_group_*`、`S3_down_dest_inside_group` 的 `exactCorrect` 为 true；`random60` 里「有唯一解却记错」为空；`within_group_collapsed` 展开后没有藏着的行。
3. **门禁抽样**：`tsc`、五个 tsx、`pytest test_batch_ops.py` 全量；e2e 至少跑 15.7d40–d44 那一段。
4. **文档**：§44.6 / 1154 行 / README 是 69 条 / 24,719，进度记录有本轮条目。

### 7.7 补修后的复核（fix @ `70b5c45`，2026-12-16）

对象：`hz915/batch-ops-fix` 新增的 `35dc44c`（Y1 补修 + 穷举属性测试）和 `70b5c45`（文档），已合入复验分支（`f0a6452`）。

**N1 修好了，§7.6 的四项都过。** 另发现一条我在 §7.4 给的参照规则自带的弱点（下面记作 **N9**，应修·低），建议并入前顺手改。

#### 7.7.1 §7.6 清单的结果

| 项 | 结果 |
|---|---|
| 穷举 | `scripts/verify-batch-ops-remap.ts`：映射连续 22,244 种全对，对合 0 失败，不连续的 8,296 种记录都只含本组行或刚落下的被挪带，`结果: PASS`。放大到 20 行、组 1–8 行、带 1–4 行：181,368 种，连续的 124,316 种全对 |
| 真实监听器 | 所有「有唯一答案」的用例 `exactCorrect` 为 true，包括 `within_group_up` / `down` / `undo`（记录保持「第 4-12 行」）、`S3_down_dest_inside_group`、折叠状态下的组内挪行（展开后全可见）；`random60` 里「有唯一解却记错」为空；落点插进分组内部的 4 条现在覆盖全部组行（「第 3-11 行」等） |
| 门禁 | `tsc` 0 错；tsx 181 / 264 / 61 / 22 / 8；pytest 102 passed；e2e 422 ok / 11 FAIL，失败清单与基线同名 |
| 文档 | 第 1154 行与 §44.6：69 条 / 24,719 / 10,925；README 中英 69；进度记录有 12-15 ~ 12-16 的条目；§44.7 新写的增长公式和我在 X4 / R-X1 里看到的逐例对得上（包括「靠左的内容也会加列」） |

上一轮的 25 条探针在补修后复跑：五条应修的修复行为都还在，正面证据（非活动表 + 合并、撤销链路、透视夹具上连撤 11 步）不变。

文档还剩两处小的（不阻塞）：`audit-tools/README.md` 第 67 行 pytest 条数仍写 89（现 102）；`AI能力设计.md` 第 344 行仍写「加 5 条区域操作后 66 个」。

#### 7.7.2 N9 · 分组被带走一部分时保留哪一段（应修·低）

这条的责任在我。§7.4 的参照实现写的是「保留映射后含首行（最小映射值）的那段」，补修照此实现。「最小映射值」是挪完之后最靠上的那一段——被带走的那部分如果是往上挪的，它就成了最靠上的一段，于是分组只剩被带走的那几行，留在原处的大头反而丢了。穷举口径抓不到它：这些形态映射后不连续，没有唯一正确答案。

| 场景（同一探针） | main `1a6d7df`（不重映射） | 补修后 |
|---|---|---|
| 组 10–16 行，把第 15 行移到第 3 行前 | 记录不变，折叠时藏 6 个本组行 + 1 个外来行 | 记录变成「第 3-3 行」，只剩被带走的那一行 |
| 同上，分组是折叠的 | 展开后只剩第 15 行还藏着 | 展开后另外 6 行（原第 10–14、16 行）还藏着 |
| 组 4–12 行，把第 7–8 行移到第 2 行前 | 记录不变，折叠时藏 7 个本组行 + 2 个外来行 | 记录变成「第 2-3 行」，只剩被带走的那两行 |

穷举「组与带部分重叠、映射后不连续」的 5,546 种（14 行、组 2–5 行、带 1–3 行），比三条规则各留住多少本组行：

| 规则 | 平均留住的本组行 | 留得比 main（区间不变）还少的情形 |
|---|---|---|
| 现补修：留最靠上的一段 | 50.0% | 1,753 种 |
| main：区间不变 | 57.7%（但会带上外来行） | — |
| 留最长的一段 | 66.4% | 332 种 |

「留最长的一段」在 2,068 种情形里比现规则多留，没有一种更少。

建议改法（同一个函数里换一个选择，约 6 行）：映射后不连续、且被挪带原位置在分组里时，在连续段里取**最长**的一段；并列时取含分组原首行映射位置的那段；再并列取最靠上的。落点插进分组内部（撑大）的那个分支不动。穷举属性测试不受影响（那两条性质只管映射连续的情形），可以再加一条「不连续的情形下，留下的那段不短于其它段」。

另有两点是「一个分组只有一个连续区间」这个模型固有的，不阻塞：被带走的那部分撤销后回不来；一行插进分组内部再撤销，2,750 种里有 1,645 种组不会缩回去（带紧贴分组边缘时，挪回去的行仍落在组的范围内）。

#### 7.7.3 现在能不能并 main

按协调者给的复核口径（分组映射 22,244/22,244 + 门禁抽样）已经通过。N9 不在这条口径里，但它让「把分组里的行往上挪出去」这类操作在折叠分组上比 main 更难看：展开后藏死的行从 1 行变成 6 行。我的建议是并入前把选择规则换成「最长的一段」——改完只需复跑 `scripts/verify-batch-ops-remap.ts` 和探针里 S1 / S3 / straddle 那几条。

**协调者裁定（2026-12-16）：N9 并入前改掉。** 改法即上面那条，另加断言「留下的那段不短于其它段」，顺带把两处文档小数改掉（`audit-tools/README.md` 第 67 行 89 → 102、`AI能力设计.md` 第 344 行补「现为 69」）。改完做最终确认：

1. `pnpm tsx scripts/verify-batch-ops-remap.ts` → `结果: PASS`（脚本已加第三条判据「分组被带走一部分时留下的那段不短于其它段」，在 `70b5c45` 上是 2,068 种不过；参照实现也换成了「最长的一段」）。
2. 探针 `-k groups`：`S1_up_head_shifts` / `S3_up_group_holds_band` / `straddle_collapsed_S1up` 的记录应是留在原处的大头（「第 11-16 行」「第 5-12 行」，折叠的那条展开后只剩被带走的那一行藏着）；有唯一答案的用例仍然全对。
3. `test-batch-ops.ts` 的新断言在、全绿；tsc、其余 tsx、pytest 照常。

最终确认的结果见 §7.7.4。

#### 7.7.4 N9 改后的最终确认（fix @ `0efe3f4`，2026-12-16）

对象：`4acd8e6`（N9：取最长的一段 + 断言）和 `0efe3f4`（两处文档小数），已合入复验分支。实现与裁定一致：映射后不连续且被挪带原位置在分组里时取最长的一段，并列取含分组原首行映射位置的那段，再并列取最靠上的；撑大的分支没动。

| 项 | 结果 |
|---|---|
| 穷举核对（三条判据） | `结果: PASS`：映射连续 22,244 种全对，撤销回原区间 0 失败，留下的那段比最长的一段短的 0 种。放大到 20 行、组 1–8 行、带 1–4 行：181,368 种，连续的 124,316 种全对，第三条 0 种不过 |
| 分组被带走一部分时平均留住的本组行 | 66.4%（N9 改前 50%；main 的区间不变 57.7%）。留得比「区间不变」还少的从 1,753 种降到 332 种 |
| 探针 S1 / S3 / straddle | `S1_up_head_shifts`：记录「第 3-3 行」→「第 11-16 行」；`S3_up_group_holds_band`：「第 2-3 行」→「第 6-12 行」；`straddle_collapsed_S1up`：记录「第 11-16 行」，展开后只剩被带走的那一行藏着（和 main 一样）；`S3_up_undo` 撤销后回到「第 4-12 行」 |
| 探针其余 | 有唯一答案的用例全部 `exactCorrect`；`random60` 里「有唯一解却记错」为空，与带部分重叠的 8 条记录都只含本组行；上一轮的 25 条探针里五条应修的修复行为都在 |
| 新断言 | `test-batch-ops.ts` 182 / 0：N9 样本（组 `[9,16)`、第 15 行上移 → `[10,16)`）和穷举的第三条性质（不连续的 16,592 例）都在 |
| 门禁 | `tsc` 0 错；tsx 182 / 264 / 61 / 22 / 8；pytest 102 passed；e2e 422 ok / 11 FAIL，失败清单与基线同名；`scripts/` 下 26 个 Node 测试脚本全绿 |
| 文档 | `audit-tools/README.md` 第 67 行改成 102；`AI能力设计.md` 第 344 行补了「现为 69」 |

还剩一处小的，不阻塞：进度记录那一条还停在 N9 之前（写的是「9+2 个提交」「181 ok」），现在是 13 个提交、182，建议并前或并后补一行。

**结论：可并 main。** 并入范围是 `hz915/batch-ops-fix` @ `0efe3f4`（基于 main `1a6d7df` 的 13 个提交）。带入下一轮的 backlog：N2–N8、上一轮没动的 J2 / J3 / J5 / J9–J12，以及单区间模型的两个固有限制（被带走的那部分撤销后回不来；一行插进分组内部再撤销，组多数情况下不缩回）。

