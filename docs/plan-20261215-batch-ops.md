# SheetPi 助手批量区域操作 API：全量实施规划（草稿，分段提交中）

> 基于调研文档 docs/research-20261215-batch-ops.md（fe90c8e，分支 hz915/sheetpi-range-batch-api）。
> 状态：草稿。§0–§4 已成稿，§5 测试与验收、§6 目录文案、§7 风险、§8 实现说明与附录待补。

# 助手批量区域操作 API · 全量实施规划

> 日期：2026-12-15 · 基于 0.1.9 + main `2e0181d` · 分支 `hz915/batch-ops-api-plan`
> 依据：`docs/research-20261215-batch-ops.md`（提交 fe90c8e，只在分支 `hz915/sheetpi-range-batch-api` 上，读法：`git show fe90c8e:docs/research-20261215-batch-ops.md`，下文简称「调研」）
>
> **这是规划，没有改任何产品代码。** 带 ✔ 的结论是我自己读过源码、或在 dev 构建里用 `window.__SHEETPI__` 钩子实跑验证过的；没带的是设计。示例数据全是自造的（甲乙丙丁戊己、item / amount / note、12345 这类占位值）。
>
> 主人已拍板：不分期，5 条指令全量交付。调研第 7 节的 5 个开放问题在 §3 逐个给了决断，不带到实现期。

## 0 结论速览

### 0.1 五条指令

| 指令 | 做什么 | 风险（`taskRisk`） | 跨表 | 引擎通道（都是 1.4.0 已装的） | 批次 |
|---|---|---|---|---|---|
| `clear-range` | 清除区域的内容 / 格式 / 全部 | **danger**（三种 `what` 都是） | — | `clear-selection-content` / `-format` / `-all` | B1 |
| `copy-range` | 把 source 按 `what` 贴到 target，不占剪贴板 | write | 是（`sourceSheet`） | 复制缓存 + `pasteByCopyId` | B2 |
| `move-region` | 移动一块格子 / 整行 / 整列 | write；`by=cells` 且 `overwrite:true` 时 **danger** | `by=cells` 是（`targetSheet`） | `move-range` / `move-rows` / `move-cols` | B3 |
| `shift-range` | 区域级插入 / 删除单元格，旁边邻移 | insert 是 write；**delete 是 danger** | — | `insert-range-move-down/right`、`delete-range-move-up/left` | B4 |
| `autofill-range` | 按样本的规律填满 target | write | — | `auto-fill` | B5 |

主人那句话「把 amount 列除以 10000 存为 amount_wan 列，然后删除 amount 列」缺的那一步（把算好的一列变成纯数值）就是 `copy-range what=values` 原地贴。四步的预期回执和验收脚本在 §5.5。

### 0.2 五个开放问题的决断

| # | 问题 | 决断 | 理由（一句话） |
|---|---|---|---|
| 1 | copy-range 的 spike 判什么 | 走引擎路线：`generateCopyContent → copyContentCache().set → pasteByCopyId`。判定标准 S1–S8 已在规划期全部跑通 ✔，这 8 条直接变成永久测试（附录 A 的 `TestClipboardSpike`），B0 仍在实现分支上复跑一次当闸门 | 不用选区、不写系统剪贴板；五种贴法引擎全包 |
| 2 | move 的目标碰撞 | 默认**拒绝**并列出会被覆盖的格子；`overwrite: true` 才执行，此时升 danger、确认卡带覆盖预览 | 引擎自己（by=cells）是静默覆盖 ✔；自主档下不能悄悄盖掉数据 |
| 3 | autofill 的枚举 | 4 个值：`series`（默认）/ `copy` / `formats` / `values` → 引擎 `SERIES` / `COPY` / `ONLY_FORMAT` / `NO_FORMAT` | 和 Excel 的 AutoFill 四种对得上，和 copy-range 的 `what` 用词一致 |
| 4 | 跨表 | copy-range 支持（`sourceSheet`）；move-region `by=cells` 支持（`targetSheet`）；move 的 rows / cols、shift、clear、autofill 只做单表 | 跨表复制 / 移动实测可用、引用双向跟随、一步撤销 ✔；其余三条引擎不支持或没必要 |
| 5 | transpose | 不支持，目录文案不提 | 1.4.0 没有转置粘贴类型或命令 ✔ |

### 0.3 批次与合并顺序

| 批次 | 内容 | 一个提交 |
|---|---|---|
| B0 | pytest 基建 + 剪贴板 spike 用例 + 引擎行为钉死（不改产品代码，全绿才继续） | ✔ |
| B1 | clear-range + 脚手架（新 op、确认卡附注泛化、tsx 守卫） | ✔ |
| B2 | copy-range（主人场景在这一批闭环） | ✔ |
| B3 | move-region | ✔ |
| B4 | shift-range | ✔ |
| B5 | autofill-range | ✔ |
| B6 | 文档收口 + 全量门禁 | ✔ |

与在途修复合并：**readrange（weever，`5f83193`）先落 main → char2text（naga，`27dc9cb`）第二个 → 本功能最后。** 两条修复分支都已提交，和 main、和彼此试合并都是零冲突 ✔（`git merge-tree --write-tree`）。本功能的改动按「只追加」设计，详见 §4.3。

### 0.4 门禁和现状缺口

门禁 = **pytest 全绿 + tsx 守卫全绿 + e2e 全绿**。现状：

- **仓库里没有 pytest**（任何环境都没装 ✔）：主仓 `.venv` 是 Python 3.14.7 + websocket-client 1.9.2，没有 pytest；系统 `/usr/bin/python3` 是 3.9.6；也没有 requirements 文件。所以 B0 的第一件事是补 `audit-tools/probes/requirements.txt` 和运行说明。
- pytest 骨架（附录 A）规划期已在一个一次性的临时 venv 里实跑过 ✔：40 条收集，27 条绿（spike 12 条 + 引擎事实 15 条），13 条红是预期的（`clear-range` / `copy-range` 还不存在）。
- e2e 验收用例（附录 B）规划期按 `scripts/e2e.py` 的写法实跑过 ✔：10 个 check 里 8 个现在就绿，剩下 2 个正好是等 copy-range 的。

### 0.5 对调研文档的更正（细节在 §1.3）

1. 头无复制**不需要动选区**：调研设想的「先 setSelection 再触发 SheetCopyCommand」用不上，直接走服务层三个调用即可，而且全程不写系统剪贴板。
2. `what=formulas` **不带格式**；`what=all` **不带列宽**（列宽只有 `colWidths` 带得了）。
3. 贴值用的是公式的**缓存值**：公式刚写完时缓存是 null，立刻贴值会贴出一列空（引擎还返回 true）——必须加「等值算完」的守卫。
4. move-range 的目标碰撞：引擎是**静默覆盖**，不是拒绝。
5. 邻移四条命令**不认参数里的工作表，只认活动表**（传了别的表的 id 也照样作用在活动表上，还返回 true）。
6. 清除命令相反：认参数里的表，**连从没渲染过的表都能清**，也不用先激活。
7. 回执要做成**扁平**的：确认卡后的 `_hint` 只读顶层 `sheet` / `range`，调研草案里的嵌套结构读不到。
8. clear-range 的 `what` 定名 `formats`（调研写的是 `format`），和 copy-range 的取值用词一致；三种 `what` 都是 danger（调研是 content 为 write）。
9. `range.merge()` 对非活动表调用会**把那张表变成活动表**（造测试数据时的坑）。
10. 跨表粘贴后切回原表再撤销，引擎会把用户**带到被改的那张表**（和 Excel 一样）。不改，但测试里钉住。

## 1 核验：引擎事实与对调研的更正

### 1.1 怎么核验的

- 源码：`src/tasks.ts`、`src/features/taskRunner.ts`、`src/agent/toolRunner.ts`、`src/AgentSidebar.tsx`、`src/cellRef.ts`、`src/commands.ts`、`src/appHelpers.ts`、`src/cellRead.ts`、`src/mergeDiscard.ts`、`src/i18n/*`、`scripts/e2e.py`、`scripts/test-*.ts`、`audit-tools/probes/harness.py`，行号以 main `2e0181d` 为准。
- 实跑：dev 构建（`vite --port 5196 --strictPort --host 127.0.0.1`）+ headless Chrome（静音，走 `audit-tools/probes/harness.py`）+ `__SHEETPI__` 钩子。规划期的一次性探针没有入库；其中设计依赖的结论都写进了附录 A 的 pytest 文件，B0 落地后可以随时复跑。

### 1.2 引擎事实清单（全部 ✔ 实跑）

**剪贴板 / 粘贴**

| # | 事实 | 对设计的影响 |
|---|---|---|
| K1 | `generateCopyContent(unitId, subUnitId, range, {copyType:"COPY"})` → `copyContentCache().set(copyId, …)` → `await pasteByCopyId(copyId, pasteType, {unitId, subUnitId, range})` 闭环可用；生成复制内容不依赖也不改动选区（不用先选中源区域）；`navigator.clipboard.writeText` 调用次数 0 | copy-range 的通道，不占系统剪贴板 |
| K2 | 取剪贴板服务必须用导入的标识符：`injector.get(ISheetClipboardService)`（`import { ISheetClipboardService } from "@univerjs/preset-sheets-core"`，先例 `src/univer.ts:4` 的 `IShortcutService`）；`injector.get("sheet.clipboard-service")` 抛错（redi 的标识符是函数装饰器） | 实现时的硬要求 |
| K3 | 五种贴法都生效：`default-paste`（值 + 公式 + 样式 + 合并，**不带列宽**）、`special-paste-value`、`special-paste-formula`（**不带样式**）、`special-paste-format`（样式 + 合并）、`special-paste-col-width` | `what` 五个取值一一对应 |
| K4 | 贴值贴的是公式的**缓存值**；公式刚写完时缓存是 null（简单公式约 21 ms 算完），此时贴值引擎返回 true 但目标**全空** | copy-range `what=values` 必须等值就绪 |
| K5 | 一次粘贴 = 一步撤销；空操作（源 == 目标形态的 no-op）不进撤销栈 | `undoable: true` |
| K6 | 跨表可用，从没渲染过的表当源、当目标都行；引擎会把目标表变成活动表；执行后切回原活动表不影响撤销 | 需要还原活动表 |
| K7 | 目标写单格 → 以它为左上角按源形状贴；源比目标大时引擎会把目标撑成源的形状；源比目标小时会平铺（1×2 → 1×6） | 我们这一层必须先校验目标形状，不让引擎自己发挥 |
| K8 | 源里的**空格子会把目标对应格子清空** | 回执要披露 `overwrittenCells` |
| K9 | 贴值到别的格子**不带数字格式**：日期显示成 46023、百分比显示成 0.256；原地贴值保留本格原有的数字格式 | 目录文案必须讲清；主人场景（原地贴）正好保留格式 |
| K10 | 贴公式：相对引用按位置平移，越界变 `#REF!`；跨表贴公式时，不带表名的引用指向目标表 | 回执带 `refErrors` |
| K11 | 拒绝形态：贴值只盖住某个合并单元格的一半 → 返回 false、数据不动 | false 统一翻译成 `bo.engineRefused` |
| K12 | 复制内容会**跳过被筛选隐藏的行** | 遇到就拒绝，不做「部分复制」 |
| K13 | 副作用：粘贴后「粘贴选项」浮标亮起（`setShowMenu(false)` 关掉）；复制缓存里留下我们的 copyId（`copyContentCache().del(copyId)` 删掉）；同表粘贴后选区落到目标上 | try / finally 清理 |
| K14 | 合并：源把合并切开 → 贴过去的合并会伸到目标区域外面；目标整块盖住已有合并 → 被替换（撤销时数据和合并一起还原）；贴值整块盖住合并 → 返回 true 但**合并还在，值藏在下面**；贴格式会带上合并 | §2.1.7 的合并规则 |
| K15 | 公式格的缓存值在装载后就有，哪怕那张表从没渲染过（引擎不是只算活动表的懒算）；从它贴值到当前表可行，活动表不变 | 跨表贴值不用先把源表激活；值就绪守卫只对付「刚写完还没算完」 |

**移动**

| # | 事实 | 对设计的影响 |
|---|---|---|
| M1 | `sheet.command.move-range` 同表移动：目标上有内容时**静默覆盖**；公式引用跟着改；区域里的合并跟着走；源把合并切开 → 整个合并跟着走、伸到落点外面；落点和某个合并只重叠一部分 → false | 默认拒绝碰撞；合并规则 |
| M2 | 跨表移动可用：两边的引用都跟着改，一步撤销两张表一起还原 | 支持 `targetSheet` |
| M3 | move-range 会把它涉及的那张表变成活动表（同表移动、那张表不是活动表时也会） | 执行后切回 |
| M4 | 区域内被筛选隐藏的行**照样一起移动**（整块矩形平移，不跳行）；行高不跟着走 | move 不做隐藏行限制，回执提示 |
| M5 | `move-rows` / `move-cols`：行高列宽跟着走、公式跟着改、一步撤销；「移到第 t 个位置前」按**原位置**算；落点起点 = `t <= s ? t : t - n`；带普通区域类型（没有 `rangeType`）直接返回 false；认参数里的表、不改活动表 | `by=rows/cols` 的参数和落点公式 |
| M6 | 落点和源重叠的移动（往上 / 下 / 左 / 右挪一两格）结果是对的，一步撤销；选区落在最终位置上；重叠之外还压到别人的格子时照样静默盖掉 | 重叠移动不用特殊处理；碰撞扫描只数「落点减去源」里有内容的格子 |

**邻移（插入 / 删除单元格）**

| # | 事实 | 对设计的影响 |
|---|---|---|
| N1 | 四条邻移命令**只认活动表**：参数里的 `unitId` / `subUnitId` 指向别的表时照样作用在活动表上，还返回 true | shift-range 必须「先激活目标表 → 执行 → 切回」 |
| N2 | `setActiveSheet` 之后立刻执行就生效，不用等一帧；做完切回原活动表，撤销正常 | 激活前后不用加等待 |
| N3 | 被推的数据够到表底时表会**真的长行 / 长列**（12 → 14 行、5200 → 5202 行） | 回执带 `rowsAdded` / `colsAdded` |
| N4 | 引用：插入后下方的引用跟着下移；删除后被删格子上的引用变 `#REF!`、下方的引用上移 | 删除是 danger 的原因之一 |
| N5 | 合并：插入时合并被区域切开 → 合并被破坏；完整在区域内 → 跟着走。删除时合并被切开 → 被移除；完整在范围内 → **合并错位盖到上面的行**（B3:C4 → B1:C3） | 插入拒绝跨边界；删除一律拒绝 |
| N6 | 一步撤销还原值和合并；5000 行 × 4 列邻移 21 ms | 不限被推移带的尺寸 |

**清除**

| # | 事实 | 对设计的影响 |
|---|---|---|
| C1 | `clear-selection-content` / `-format` / `-all`（参数 `{unitId, subUnitId, ranges}`）认参数里的表，**从没渲染过的表也能清**，活动表不变 | 不用激活，最薄的一条 |
| C2 | `-all` 一条命令清掉内容 + 样式 + 合并；`-format` 会拆掉和范围有交集的合并（包括只沾到边的）；`-content` 保留合并 | 合并规则 |
| C3 | `-content` **跳过被筛选隐藏的行**；手动隐藏的行照清 | 遇到筛选隐藏行就拒绝 |
| C4 | 性能：整列 5200 行 8 ms、20000 格 21 ms | 上限 20000 格没问题 |

**填充**

| # | 事实 | 对设计的影响 |
|---|---|---|
| F1 | `sheet.command.auto-fill`（参数 `{unitId, subUnitId, sourceRange, targetRange, applyType}`）：`SERIES` / `COPY` / `ONLY_FORMAT` / `NO_FORMAT` 都生效，不传按 `SERIES`；认参数里的表（没渲染过也行），不改活动表 | `applyType` 四个取值 |
| F2 | `SERIES`：数字等差（10, 20 → 30, 40）、`A1`/`A2` → `A3`、周一 / 周二 → 周三、`第1项` → `第3项`、日期样文字按天加、纯文字照抄、单个数字种子按步长 1、公式按规律外推（引用平移，越界出 `#REF!`） | 目录文案照此描述 |
| F3 | 目标形状不对时引擎**不报错**：目标 == 源 → false；目标在源里面 → true 但没变化；双向延伸 → true 但乱填；斜向（又下又右）→ **抛 TypeError** | 我们这一层做形状校验 + try / catch |
| F4 | 目标和源不相邻时，从源一直填到目标末尾 | 形状校验里一并拦掉 |
| F5 | 目标里原有的内容**直接覆盖**；目标里有合并 → 合并被拆并被覆盖；源里有合并 → 按规律整块复制（K1:K2 → K3:K4、K5:K6） | 合并规则 |
| F6 | 被筛选隐藏的行跳过（不填）；手动隐藏的行照填 | 遇到筛选隐藏行就拒绝 |
| F7 | 一步撤销；2 行填到 5000 行 30 ms | `undoable: true` |

**通用**

| # | 事实 | 对设计的影响 |
|---|---|---|
| G1 | 引擎只对**被筛选隐藏的行**特殊处理（复制、清除内容、填充会跳过）；手动隐藏的行、隐藏列都按普通格子处理 | 隐藏行检查只用 `filterHiddenRows(sh)`（`src/cellRead.ts:99-105`） |
| G2 | 对非活动表调 `FRange.merge()` 会把那张表变成活动表；`setValues` / `setFormulas` / `setBackgroundColor` / `setColumnWidth` 不会 | 「从未渲染过的表」的测试数据要把合并写进快照（附录 A 的 `page` 夹具就是这么做的） |
| G3 | 确认链现状（`src/AgentSidebar.tsx:1136-1160`）：`task` 的风险取 `taskRisk(task, params)`；审批档所有写操作都确认，自主档只确认 danger；`askConfirm` 的附注现在只给 `merge` 用（1775 行 `mergeDiscardNote`）；撤销提示取 `taskUndoable`（2240 行） | 新指令的确认附注走同一处，泛化成 `taskConfirmNote` |
| G4 | 工具回执里的 `_hint`（`AgentSidebar.tsx:1826-1833`）只读顶层字符串 `out.sheet` 和 `out.range ?? out.expanded ?? out.cleared ?? out.anchor` | 回执做扁平 |
| G5 | `truncateToolResult`（`src/tasks.ts:554-575`）会裁顶层键 `rows / columns / items / data / charts` 下的数组（readrange 分支还会加 `values` 和按行对齐的 `display / formulas`） | 回执不用这些键名 |
| G6 | `parseA1Range`（`src/cellRef.ts:45-53`）会把 `!` 前缀**静默丢掉**；仓库里没有「拆表名 + 区域」的现成函数 | 区域带表名时要自己校验 |
| G7 | 「激活目标表 → 执行邻移命令 → 同步切回」三步在同一个事件循环里做完之后：活动表、界面上的页签高亮、`meta.activeSheetName` 三处都还是原表（立即看和 500 ms 后看都一样），撤销正常。页签条没有 active 类名，是靠文字颜色区分活动页签的 | shift-range 的做法可行；界面上不会闪到别的表 |
| G8 | 跨表粘贴后切回原表，再点撤销：数据照常还原，但引擎会把用户带到被改的那张表（和 Excel 撤销跨表粘贴一样）；撤销前，用户那张表的选区没被带走 | 已知行为，不处理；测试里钉住，免得以后当成回归 |

### 1.3 与调研文档不一致的地方

| 调研的说法 | 实际（✔） | 本文怎么处理 |
|---|---|---|
| §3.2 头无路径 = 先 `setSelection` 到源区域再触发 SheetCopyCommand | 服务层三个调用直接闭环，不动选区（K1） | §2.3 |
| §3.4 ③ AI 复制后用户可直接 Ctrl+V | 这条路线不写系统剪贴板，用户 Ctrl+V 贴不出我们复制的内容 | 定性为优点：不会冲掉用户自己复制的东西；目录写明「不占用剪贴板」 |
| §4.1 `formulas` = 公式 + 格式 | 只贴公式，不带样式（K3） | §2.3 的 `what` 效果表；目录写明 |
| §4.1 `all` = 值 + 公式 + 格式 | 还带合并，不带列宽（K3） | 同上 |
| §4.1 `values` = 纯计算值 | 对，但用的是缓存值，有就绪问题（K4）；贴到别处不带数字格式（K9） | 值就绪守卫 + 目录写明 |
| §4.1 回执 `{ copied: {…}, pasted: {…} }` | 嵌套结构 `_hint` 读不到（G4） | 扁平回执（§2.1.5） |
| §4.2 碰撞行为待 spike | 静默覆盖（M1） | 默认拒绝（§3.2） |
| §4.3 邻移命令参数 `{range}` | 参数里的表 id 不被识别，只认活动表（N1） | 激活 → 执行 → 切回（§2.5） |
| §4.4 `what: format`；content 是 write | — | 定名 `formats`；三种都是 danger（§2.7） |
| §4.4 清除走 `FRange.clear*()` 或 null 填充 | 直接用三条命令带表 id 执行，没渲染过的表也能清（C1） | §2.2 |
| §4.5 `applyType` 待核对 | 四种（F1） | §3.3 |
| §5 新增 5 个 case 派发到 `range_op` 系 op；copy-range 需要「选区 → SheetCopyCommand」桥接；复用 `runUndoGrouped` | 新开 `range_batch_op` + 独立模块 `src/features/batchOps.ts`；不需要选区；一条命令一步撤销，不用 `runUndoGrouped` | §2.9 |
| §5 `AgentSidebar.tsx`「— / ○」 | 确认卡附注要泛化，会动这个文件 | §2.7 |
| §5 探针「对齐 readrange_probe.py 先例」 | 门禁要求 pytest，仓库里又没有 pytest | B0 建 pytest 基建（§4.2） |
| §6.2 顺序 clear → shift → move → copy → autofill | — | 改成 clear → **copy** → move → shift → autofill（§4.1） |
| §1.3 在途分支「尚无产品代码提交」 | 两条都已提交：readrange `5f83193`、char2text `27dc9cb`（第二个提交只改 QA 文档） | §4.3 |
| §7 五个开放问题留到实现期 | — | §3 全部决断 |

### 1.4 规划期演练结果

| 演练 | 结果 |
|---|---|
| pytest 骨架（附录 A，一次性 venv：Python 3.9.6 + pytest 8.4.2 + websocket-client 1.9.0） | 40 条收集：27 绿（spike 12 + 引擎事实 15，约 1 s / 条，Chrome 冷启动 2.9 s）；13 红全是「未知任务」，等实现 |
| e2e 验收用例（附录 B） | 10 个 check：8 绿（权限档、四步都执行、只有删除列弹确认卡、三个现有回执、收尾文字、撤销一步）；2 红等 copy-range |
| 主人场景不做贴值直接删列 | 整列变成 `=#REF!/10000`（e2e 演练里实际看到的）——正是必须补 copy-range 的证据 |
| 合并预演 | main + readrange、main + char2text、readrange + char2text、三方合一：全部零冲突 ✔ |
| 新 profile 的默认权限档 | 「自主」✔（写操作不弹卡，danger 才弹） |



## 2 最终设计

### 2.1 五条指令的共同约定

#### 2.1.1 入口与派发

- 模型只看到 `task` 工具。5 个新 id 追加在 `TASKS` 末尾（`zoom-to-selection` 之后，现在 `src/tasks.ts:87`；英文 `TASKS_EN` 在 451 行之后）。`task` 工具的 id 枚举由 `TASKS.map` 自动生成（`src/agent.ts:54` ✔），`agent.ts` 不用改。
- `runTaskWith`（`src/features/taskRunner.ts`）加 5 个 case，放在 `case "unmerge"` 之后、`default` 之前（现在 298–299 行）：

  ```ts
  case "clear-range":    return runAgentTool("range_batch_op", { action: "clear", ...p });
  case "copy-range":     return runAgentTool("range_batch_op", { action: "copy", ...p });
  case "move-region":    return runAgentTool("range_batch_op", { action: "move", ...p });
  case "shift-range":    return runAgentTool("range_batch_op", { action: "shift", ...p });
  case "autofill-range": return runAgentTool("range_batch_op", { action: "autofill", ...p });
  ```

- `runAgentToolWith`（`src/agent/toolRunner.ts`）加一个 `range_batch_op` 分支，放在 `range_op` 之后、`format_op` 之前（现在 424 行）。分支本身只有转发：解析参数 → 调 `src/features/batchOps.ts` 的执行器 → `mark(); invalidateMeta();` → 返回回执。实现全部放在新模块里，`toolRunner.ts` 增量控制在 60 行以内（两条在途修复也动这个文件，越小越好合并）。
- 入口预处理：`runAgentToolWith` 会把 `range / source / target` 的整行整列写法展开（`src/agent/toolRunner.ts:139-150`），但都按 `args.sheet` 一张表算，而且 `args.sheet` 没给时按活动表算。新 op 加进跳过名单，由分支内部按「各自所在的表」展开：

  ```ts
  // 现在（141 行）
  const skipRangeExpand = name === "view_op" && String((args as any)?.action ?? "") === "resize";
  // 改成
  const skipRangeExpand = (name === "view_op" && String((args as any)?.action ?? "") === "resize") || name === "range_batch_op";
  ```

#### 2.1.2 区域参数

| | 单格 `B2` | 区间 `B2:D5` | 整列 `C:C` / `C:D` | 整行 `3:5` | 带表名 `明细!C2:C7` |
|---|---|---|---|---|---|
| clear-range `range` | ✔ | ✔ | ✔ | ✔ | 同表放行，异表报错 |
| copy-range `source` / `target` | ✔ | ✔ | ✔ | ✔ | 同上 |
| move-region `by=cells` | ✔ | ✔ | ✔ | ✔ | 同上 |
| move-region `by=rows` / `cols` | ✗ | ✗ | cols 必须 | rows 必须 | 同上 |
| shift-range `range` | ✔ | ✔ | ✗ → `bo.useRowsCols` | ✗ → `bo.useRowsCols` | 同上 |
| autofill-range `source` / `target` | ✔ | ✔ | ✔ | ✔ | 同上 |

- 写法细节沿用现有的解析口径：`$` 和空白先去掉（`expandWholeRange` 就是这么做的）；倒序区间（`D5:B2`）按小的在前，和 `resolveTarget` 用的 `meta.parseA1`（`src/meta.ts:215-228`）一致。注意 `cellRef.parseA1Range` 对倒序区间是返回 null 的，两个解析函数口径不同，新模块里自己解析、统一按前者。
- 整行整列按**所在表的已用区域**展开（现有 `expandWholeRange`，`src/appHelpers.ts:68-92`）：`C:C` → `C1:C{已用区域末行}`，`3:5` → `A3:{已用区域末列}5`；表是空的时候退到前 1000 行 / 前 26 列。跨表复制时 source 按 `sourceSheet` 的已用区域、target 按 `sheet` 的已用区域。
- 带表名的前缀：和 `sheet` 参数是同一张表就放行；不是同一张表报 `bo.sheetPrefix`。原因：`parseA1Range` 会把前缀静默丢掉（G6），模型照用户的话写出 `汇总!A1:B2` 时会被悄悄贴到别的表上。
- 不是合法写法 → `bo.badRange`；越出工作表 → `bo.outOfBounds`。

#### 2.1.3 工作表参数

- `sheet?` 省略 = 活动表。解析沿用 `resolveTarget`（`src/commands.ts:132-171`）：表名模糊匹配、找不到或不唯一时带上候选名单报错，和 range_op / format-style 一致。`resolveTarget` 必须带一个区域，所以模块里包一层 `sheetOf`（§2.9），区域参数写占位的 `"A1"`、返回的边界不用。
- `sourceSheet?`（copy-range）、`targetSheet?`（move-region `by=cells`）省略 = `sheet`。

#### 2.1.4 副作用

引擎带来的副作用逐项量过 ✔，处理方式如下：

| 副作用 | 谁会触发 | 处理 |
|---|---|---|
| 活动表被切走 | copy 跨表；move `by=cells`（同表移动到非活动表也会，M3） | 执行前记下活动表，执行后切回去（切回去不影响撤销，K6） |
| 命令只认活动表 | shift-range 的四条命令（N1） | 先激活目标表 → 执行 → 切回，三步在同一个事件循环里做完。实测 ✔ 活动表、界面页签高亮、元数据三处都还是原表（G7） |
| 「粘贴选项」浮标亮起 | copy-range | `clip.setShowMenu(false)` |
| 复制缓存里留下 copyId | copy-range | `clip.copyContentCache().del(copyId)`；两步都放 `finally` 里 |
| 选区落到目标上 | copy / move `by=cells` / shift / autofill（同表时） | 保留：和现有写任务「做完选区在结果上」一致。跨表时用户当前表的选区不变 |
| 系统剪贴板 | 无 | 全程不写（实测写入次数 0，K1） |
| 用户点撤销时被带到别的表 | 跨表 copy / move 之后（G8） | 不处理：和 Excel 撤销跨表粘贴的表现一样，也正好让用户看到撤销的是哪里 |

原则：**指令不改变用户正在看的表**（活动表执行前后一致；跨表操作时用户那张表的选区也不动，实测 ✔）。

#### 2.1.5 回执

对齐 chart-* 的风格（只报真实发生的改动、结构化、`undoable`、长列表截断）：

- **扁平 JSON**，顶层一定有字符串 `sheet` 和 `range`。`_hint` 只读顶层 `out.sheet` 和 `out.range ?? …`（G4），调研草案的嵌套结构读不到。
- 数字都是执行前扫描出来的**实际格数**，不是区域的行列乘积。
- 列表最多 20 条，另给 `*Total`；确认卡上的附注最多 5 条（和现有 `sb.mergeDiscardNote` 一致）。
- 执行过的指令都带 `undoable: true`（一条引擎命令 = 一步撤销，实测）。
- 什么都不会改时不执行，回 `{ sheet, range, changed: false, note }`：不进撤销栈、不置脏、不弹确认卡（危险指令在算出「没有可丢的东西」时也不弹）。
- 顶层不用 `rows / columns / items / data / charts / values` 做数组键（G5）。

#### 2.1.6 错误

- 沿用现状：`throw new Error(tf("bo.xxx", { ... }))`，模型收到 `{ error: "文案" }`。仓库里没有错误码字段，这次不新增机制；§2.8 的 key 只是文案的 i18n 键。
- 所有拒绝都发生在**执行之前**，表不会被改动。
- 两道兜底：引擎命令返回 false → `bo.engineRefused`；引擎抛异常 → `bo.engineThrew`（autofill 的斜向目标实测会抛 TypeError，F3）。

#### 2.1.7 合并单元格

一条规则：**被区域边界切开的合并一律拒绝**（否则合并会被破坏，或者伸到 requested 区域外面）；**完整落在区域里的，按各指令的自然语义走**（都是引擎实测行为）。

| 指令 | 区域里有被切开的合并 | 合并完整落在区域里 |
|---|---|---|
| clear-range `content` | 不管（只清左上角的值，合并保留） | 保留 |
| clear-range `formats` / `all` | 拒绝 `bo.mergeStraddle` | 拆掉，回执 `mergesRemoved` |
| copy-range `all` / `formats` | 源、目标都拒绝 `bo.mergeStraddle` | 源里的合并带到目标（`mergesSet`）；目标里原有的合并被替换 |
| copy-range `values` / `formulas` | 源、目标都拒绝 | 源里有合并 → 拒绝 `bo.mergeInSource`（只贴值会把合并丢掉）；目标里有合并 → 拒绝 `bo.mergeInTarget`（值会藏在合并下面，K14） |
| copy-range `colWidths` | 不管 | 不管（只动列宽） |
| move-region `by=cells` | 源、落点都拒绝 | 源里的合并跟着走（`mergesMoved`）；落点里有任何合并都拒绝 `bo.mergeInTarget` |
| shift-range `insert` | 拒绝 `bo.mergeStraddle`（合并会被破坏，N5） | 跟着走（`mergesMoved`） |
| shift-range `delete` | 一律拒绝 `bo.mergeInDelete` | 一律拒绝 `bo.mergeInDelete`（合并会错位盖到上面的行，N5） |
| autofill-range | 源里有 → 拒绝 `bo.mergeStraddle` | 源里的合并按规律整块复制（F5）；target 除 source 以外的部分有合并 → 拒绝 `bo.mergeInFill` |

#### 2.1.8 隐藏行

引擎只对**被筛选隐藏的行**特殊处理：复制、清除内容、填充都会跳过它们（G1）。后果是「做了一半」——复制会少行、清除会留下隐藏行里的旧值、填充会错行。所以：

- copy-range（source 在 sourceSheet 上的行、target 在 sheet 上的行）、clear-range、autofill-range：区域里只要有筛选隐藏行就拒绝，报 `bo.hiddenRows`，提示先 `task(filter-off)` 或把范围缩到可见行。判断用现成的 `filterHiddenRows(sh)`（`src/cellRead.ts:99-105`）。
- move-region、shift-range 是整块平移，不做限制（隐藏行照样一起动，M4）。move 的回执带 `hiddenRows` 提示；shift delete 的丢弃预览、move 的覆盖预览都把隐藏行算进去。
- 手动隐藏的行、隐藏的列不特殊处理（引擎不跳）。

#### 2.1.9 上限与性能

- 区域一次最多 20000 格（和 write-range 同一口径），超出报 `bo.tooLarge`。`by=rows / cols` 的 move 不设格数上限（整行整列）；shift-range 只限 `range` 本身，被推移的带不限。
- 实测 ✔：20000 格复制 100 ms、粘贴 77 ms、移动 57 ms；5000 行 × 4 列邻移 21 ms；2 行填到 5000 行 30 ms；整列 5200 行清除 8 ms。都在一次工具调用的可接受范围内。

#### 2.1.10 撤销与置脏

- 一条引擎命令一个撤销元素，不需要 `runUndoGrouped`。跨表的 copy / move 一步撤销两张表一起还原（K6、M2）。
- 执行过（`changed` 不是 false）才 `mark(); invalidateMeta();`，和 `range_op` 的写分支（`toolRunner.ts:361-413`）一致。

### 2.2 clear-range

| 参数 | 取值 | 说明 |
|---|---|---|
| `range` | 必填，A1 | 支持 `C:C`、`3:5`（按已用区域展开） |
| `what` | `content`（默认）/ `formats` / `all` | content 只清内容和公式；formats 只清格式（连同区域内的合并单元格）；all 全清 |
| `sheet?` | | 省略 = 活动表 |

执行步骤：

1. 解析 `range`、`sheet`；检查上限、越界。
2. 区域里有筛选隐藏行 → `bo.hiddenRows`。
3. 扫描区域里的格子（`getRange(r, c, h, w).getCellDatas()`）：有内容的（`v` 非空或有 `f`）、有格式的（有 `s`）；把区域里的合并分成「完整在内 / 被切开」。
4. `formats` / `all`：有被切开的合并 → `bo.mergeStraddle`。
5. `clearedCells` 按 `what` 数：content 数有内容的格，formats 数有格式的格，all 数两者的并集。为 0 → 回 `changed: false`（`bo.nothingToClear`），到此为止。
6. 执行 `sheet.command.clear-selection-content` / `-format` / `-all`，参数 `{ unitId, subUnitId, ranges: [rect] }`。直接带表 id 执行，**不用先激活**（没渲染过的表也能清，C1）。返回 false → `bo.engineRefused`。
7. 置脏；回执。`mergesRemoved` = 执行前后整表合并数之差。

回执：

```json
{ "sheet": "明细", "range": "C2:C7", "what": "content", "clearedCells": 6, "undoable": true }
{ "sheet": "明细", "range": "B2:D5", "what": "all", "clearedCells": 12, "mergesRemoved": 1, "undoable": true }
{ "sheet": "明细", "range": "F2:F9", "what": "content", "changed": false, "note": "这个区域里没有可清除的内容。" }
```

确认卡：三种 `what` 都是 danger，都要确认。附注（最多 5 个格子）：

- content / all 且区域里有内容：「将清除 {n} 个有内容的单元格：{cells}（可撤销）」
- formats / all 且区域里有合并：追加「并拆开 {n} 个合并单元格：{cells}」
- 区域里没有内容：不带附注。

为什么 content 也是 danger（和调研不同）：`tasks.ts:458` 的规则是「按会不会丢数据判定」，清除内容一定丢数据；`docs/DEVELOPMENT.md:263` 和根目录 `AI能力设计.md` §12（677 行）、§26.2 对外写的都是「删除类任务在审批和自主两档下都要先确认」。而且引擎会跳过筛选隐藏的行，「清空」的结果可能和用户想的不一样，多一次确认是划算的。现有的 `range_op clear`（旧工具别名）不动。

### 2.3 copy-range

| 参数 | 取值 | 说明 |
|---|---|---|
| `source` | 必填，A1 | 源区域，支持整行整列 |
| `target` | 必填 | 一个格子（贴到以它为左上角的位置），或和 source 同尺寸的区域 |
| `what` | `all`（默认）/ `values` / `formulas` / `formats` / `colWidths` | 见下面的效果表 |
| `sheet?` | | 目标所在表，省略 = 活动表 |
| `sourceSheet?` | | 源所在表，省略 = `sheet` |

`what` 的实际效果（✔）：

| `what` | 引擎贴法 | 值 | 公式 | 样式 / 数字格式 | 合并 | 列宽 |
|---|---|---|---|---|---|---|
| `all` | `default-paste` | ✔ | ✔，相对引用平移 | ✔ | ✔ | ✗ |
| `values` | `special-paste-value` | ✔ 缓存值 | 公式变成值 | ✗（原地贴时保留本格原有的格式） | ✗ | ✗ |
| `formulas` | `special-paste-formula` | ✔ | ✔ 平移 | ✗ | ✗ | ✗ |
| `formats` | `special-paste-format` | 空格子也会被写成「带样式的空格」 | — | ✔ | ✔ | ✗ |
| `colWidths` | `special-paste-col-width` | — | — | — | — | ✔ |

通道（附录 C 有完整的调用序列）：

```ts
import { ISheetClipboardService } from "@univerjs/preset-sheets-core";   // 标识符是函数，必须 import；injector.get("sheet.clipboard-service") 会抛错（K2）
const clip = api._injector.get(ISheetClipboardService) as ISheetClipboardService;
const cc = clip.generateCopyContent(unitId, srcSubUnitId, srcRange, { copyType: "COPY" });
clip.copyContentCache().set(cc.copyId, { unitId, subUnitId: srcSubUnitId, range: cc.discreteRange, matrix: cc.matrixFragment, copyType: "COPY", skipCellCopy: false });
try {
  ok = await clip.pasteByCopyId(cc.copyId, PASTE_TYPE[what], { unitId, subUnitId: dstSubUnitId, range: dstRange });
} finally {
  clip.setShowMenu(false);
  clip.copyContentCache().del(cc.copyId);
}
```

执行步骤：

1. 解析 source（按 `sourceSheet` 展开整行整列）、target（按 `sheet` 展开）。target 是单格 → 以它为左上角取 source 的形状；是区间 → 必须和 source 同尺寸，否则 `bo.shapeMismatch`（不让引擎自己平铺或撑大，K7）。`colWidths` 只看列：source 有几列，就从 target 的左上列开始贴几列。
2. 检查上限（source ≤ 20000 格）、越界。
3. 区域里有筛选隐藏行 → `bo.hiddenRows`。执行后核对 `cc.discreteRange` 覆盖整个 source，没覆盖也按这条报（引擎已经把行挖掉时的兜底，K12）。
4. 合并检查（§2.1.7）。
5. 同位置判定（同一张表的同一个区域）：`values` 继续往下走（原地换值就是这个用途）；`all` / `formats` / `colWidths` → `changed: false`（`bo.samePositionNote`）。
6. `what=values` 的值就绪守卫：source 里有公式格的缓存值还是 null 时，每 20 ms 轮询一次，最多等 2000 ms；超时 → `bo.valuesNotReady`（K4）。source 里没有公式格：原地贴 → `changed: false`（`bo.noFormulasNote`）；贴到别处 → 不用等，直接贴。`formulas` / `all` 贴过去的是公式文本，不用等。
7. 扫描：`cells` = source 里有内容的格数；`formulasReplaced`（values）= source 里的公式格数；`overwrittenCells`（非同位置）= target 里有内容的格数（源里的空格子也会清掉目标，K8）；`mergesSet`（all / formats）= source 里完整在内的合并数。
8. 走通道。false → `bo.engineRefused`；异常 → `bo.engineThrew`。
9. 活动表被切走 → 切回。`formulas` / `all`：数一下 target 里公式含 `#REF!` 的格子 → `refErrors`（K10）。
10. 置脏；回执。

回执：

```json
{ "sheet": "明细", "source": "C2:C7", "range": "C2:C7", "what": "values", "cells": 6, "formulasReplaced": 6, "undoable": true }
{ "sheet": "明细", "source": "B1:C4", "range": "F1:G4", "what": "all", "cells": 8, "overwrittenCells": 2, "mergesSet": 1, "undoable": true }
{ "sheet": "汇总", "source": "A1:C4", "range": "A1:C4", "what": "all", "cells": 9, "sourceSheet": "明细", "undoable": true }
{ "sheet": "明细", "source": "B:B", "range": "F:F", "what": "colWidths", "colWidths": 1, "undoable": true }
```

风险 write，不确认：目标被盖掉的情况在回执里披露（`overwrittenCells`），和 write-range 覆盖现有内容的口径一致。`_hint` 会带上「上一步=copy-range→明细 C2:C7」。

### 2.4 move-region

| 参数 | 取值 | 说明 |
|---|---|---|
| `source` | 必填 | `by=cells`：A1 区域，支持整行整列。`by=rows`：`3:5`、`5:5`。`by=cols`：`C:C`、`C:E` |
| `target` | 必填 | `by=cells`：一个格子（落点左上角），或和 source 同尺寸的区域。`by=rows / cols`：一行 / 一列，意思是「移到它前面」，按 source 的**原位置**算 |
| `by` | `cells`（默认）/ `rows` / `cols` | |
| `sheet?` | | source 所在表，省略 = 活动表 |
| `targetSheet?` | | 仅 `by=cells`；省略 = `sheet` |
| `overwrite?` | | 仅 `by=cells`；严格 `=== true` 才生效 |

`by=cells` 执行步骤：

1. 解析 source（`sheet`）、落点（`targetSheet ?? sheet`）。同表同位置 → `changed: false`。
2. 合并：source 里有被切开的 → `bo.mergeStraddle`；落点里有任何合并 → `bo.mergeInTarget`。
3. 碰撞检查：落点里除了「和 source 重叠的部分」，有内容的格子就是会被覆盖的。数量大于 0 且 `overwrite !== true` → `bo.moveCollision`（总数 + 最多 20 个格子）。`overwrite === true` 且有覆盖 → 风险升 danger（`taskRisk`），确认卡附「将覆盖目标位置上 {n} 个有内容的单元格：{cells}（可撤销）」。
4. 扫描：`movedCells`（source 里有内容的格数）、`mergesMoved`（source 里完整在内的合并数）、`hiddenRows`（source 和落点的行里被筛选隐藏的行数，大于 0 才报）。
5. 执行 `sheet.command.move-range`，参数 `{ fromRange, toRange, fromUnitId, fromSubUnitId, toUnitId, toSubUnitId }`。false → `bo.engineRefused`。
6. 活动表切回；置脏；回执。

`by=rows / cols` 执行步骤：

1. source、target 必须是整行或整列写法，否则 `bo.needWholeForm`。source 解析出起点 s（0 基）和数量 n，target 解析出 t。
2. `t === s` 或 `t === s + n` → `changed: false`；`s < t < s + n` → `bo.targetInsideSource`；t 超出范围 → `bo.outOfBounds`。
3. 执行 `sheet.command.move-rows`（列用 `move-cols`）：

   ```ts
   { unitId, subUnitId,
     fromRange: { startRow: s }, toRange: { startRow: t },
     range: { startRow: s, endRow: s + n - 1, rangeType: 1 } }     // 列：startColumn / endColumn / rangeType: 2
   ```

   `rangeType` 必须带，传成普通区域引擎直接返回 false（M5）。带表 id 即可，不改活动表。
4. 最终位置 = `t <= s ? t : t - n`（M5）。行高列宽跟着走。
5. 置脏；回执，`range` 写最终位置（整行整列写法）。

回执：

```json
{ "sheet": "明细", "source": "C2:C7", "range": "G2:G7", "by": "cells", "movedCells": 6, "undoable": true }
{ "sheet": "汇总", "source": "A1:A6", "range": "A1:A6", "by": "cells", "movedCells": 6, "sourceSheet": "明细", "undoable": true }
{ "sheet": "明细", "source": "C2:C4", "range": "D5:D7", "by": "cells", "movedCells": 3, "overwrittenTotal": 3, "overwritten": ["D5=旧1", "D6=旧2", "D7=旧3"], "undoable": true }
{ "sheet": "明细", "source": "C:C", "range": "A:A", "by": "cols", "movedCells": 7, "undoable": true }
```

落点上的格子`D5=旧1` 这种写法和 merge 回执一致（格子 = 值）。

### 2.5 shift-range

| 参数 | 取值 | 说明 |
|---|---|---|
| `range` | 必填，A1 普通区域 | 不接受整行整列（那是 rows-cols 的活）→ `bo.useRowsCols` |
| `op` | `insert` / `delete`，必填 | |
| `direction` | insert：`down`（默认）/ `right`；delete：`up`（默认）/ `left` | 和 op 不配 → `bo.badDirection` |
| `sheet?` | | 省略 = 活动表 |

和 rows-cols 的区别：rows-cols 是整行整列（表的行数列数会变）；shift-range 只在 `range` 覆盖的那几列 / 几行里邻移，别处不动。

执行步骤：

1. 解析；整行整列 → `bo.useRowsCols`；检查 direction、上限、越界。
2. 合并（N5）：insert → 有被切开的合并 → `bo.mergeStraddle`，完整在内的跟着走；delete → 区域里有任何合并 → `bo.mergeInDelete`。
3. 扫描受影响的带，算出回执里的数字：
   - insert down：带 = `range` 的那几列 ×（`range` 末行 + 1 … 已用区域末行）。`shiftedCells` = 带里有内容的格数。`rowsAdded` 先预估（已用区域末行 + `range` 行数 − 表的行数，小于 0 记 0），执行后按实际行数差回填。right 同理按列。
   - delete up：带 = `range` 的那几列 ×（`range` 首行 … 已用区域末行）。被挤出去的是带最下面的「`range` 行数」行 → `discarded`（最多 20 个格子 + `discardedTotal`）；`shiftedCells` = 带里其余有内容的格数。left 同理按列。
4. delete 且 `discardedTotal` 和 `shiftedCells` 都是 0 → `changed: false`（不执行）。
5. 记下活动表 → 激活目标表 → 执行命令 → 切回（命令参数 `{ unitId, subUnitId, range }`；表 id 引擎不认，只认活动表，N1）。返回 false → `bo.engineRefused`。
6. 置脏；回执。

回执：

```json
{ "sheet": "明细", "range": "B3:C4", "op": "insert", "direction": "down", "shiftedCells": 10, "mergesMoved": 1, "undoable": true }
{ "sheet": "明细", "range": "B3:C4", "op": "insert", "direction": "down", "shiftedCells": 4, "rowsAdded": 2, "undoable": true }
{ "sheet": "明细", "range": "C5:C7", "op": "delete", "direction": "left", "discardedTotal": 2, "discarded": ["E7=合计", "F7=备注"], "shiftedCells": 6, "undoable": true }
```

风险与确认卡：insert 是 write，不确认；delete 是 danger，确认卡附「被挤出去的 {n} 个有内容的单元格会丢掉：{cells}（可撤销）」（最多 5 个格子）。

### 2.6 autofill-range

| 参数 | 取值 | 说明 |
|---|---|---|
| `source` | 必填，A1 | 样本区 |
| `target` | 必填 | 必须包含 source，只朝一个方向延伸：向下 / 向上 / 向右 / 向左 |
| `applyType` | `series`（默认）/ `copy` / `formats` / `values` | → 引擎 `SERIES` / `COPY` / `ONLY_FORMAT` / `NO_FORMAT` |
| `sheet?` | | 省略 = 活动表 |

`series` 能认的规律（✔，F2）：数字等差、`A1`/`A2` 这类字母 + 数字、星期、`第1项` 这类夹数字的文字、日期样文字按天加、公式按规律外推；认不出规律的纯文字照抄；单个数字种子按步长 1。

执行步骤：

1. 解析；target ≤ 20000 格。
2. 形状校验：target 必须等于「source 加上单侧的一条带」。向下：列相同、首行相同、末行更大；向上、向右、向左同理。四种都不是 → `bo.badFillTarget`——包括 target 不含 source、双向延伸、斜向、和 source 不相邻（引擎对这几种要么不报错但乱填，要么直接抛异常，F3、F4）。target 等于 source → `changed: false`。
3. 合并（F5）：source 里有被切开的 → `bo.mergeStraddle`；target 除 source 以外的部分有合并 → `bo.mergeInFill`。
4. target 的行里有筛选隐藏行 → `bo.hiddenRows`。
5. 扫描 target 减去 source 的部分：`overwrittenCells` = 其中原有内容的格数（`formats` 不报）。
6. 执行 `sheet.command.auto-fill`，参数 `{ unitId, subUnitId, sourceRange, targetRange, applyType }`。带表 id 即可，不用激活（F1）。`try / catch` → `bo.engineThrew`；false → `bo.engineRefused`。
7. `filledCells` = target 减去 source 的部分里，填完后有内容的格数（`formats` 数有样式的格）。
8. 置脏；回执。

回执：

```json
{ "sheet": "明细", "source": "D2:D3", "range": "D2:D10", "applyType": "series", "filledCells": 8, "undoable": true }
{ "sheet": "明细", "source": "D2", "range": "D2:D10", "applyType": "formats", "filledCells": 9, "undoable": true }
{ "sheet": "明细", "source": "A2:A3", "range": "A2:A30", "applyType": "series", "filledCells": 28, "overwrittenCells": 4, "undoable": true }
```

风险 write。单列公式向下填充，目录里引导优先用 formula-write 写整列（更直接）。

### 2.7 风险与确认一览

| 指令 | `taskRisk` | 确认卡附注 | `taskUndoable` |
|---|---|---|---|
| clear-range | danger（恒） | `sb.clearNote`（+ `sb.clearMergeNote`） | true |
| copy-range | write | — | true |
| move-region | write；`by` 不是 rows / cols 且 `overwrite === true` → danger | `sb.moveOverwriteNote`（仅 overwrite 且确有覆盖） | true |
| shift-range | insert → write；delete → danger | `sb.shiftDiscardNote`（仅 delete 且确有丢弃） | true |
| autofill-range | write | — | true |

`src/tasks.ts` 的改动（追加，不动现有分支）：

```ts
// taskRisk
if (id === "shift-range" && params?.op === "delete") return "danger";
if (id === "move-region" && params?.by !== "rows" && params?.by !== "cols" && params?.overwrite === true) return "danger";
// catalogRisk
if (t.id === "shift-range") return en ? "write; danger when op=delete" : "write；op=delete 时 danger";
if (t.id === "move-region") return en ? "write; danger when by=cells with overwrite=true" : "write；by=cells 且 overwrite=true 时 danger";
// taskUndoable
if (BATCH_OP_IDS.has(id)) return true;      // clear-range / copy-range / move-region / shift-range / autofill-range
```

确认卡附注的接线（`src/AgentSidebar.tsx`，现在 1775 行）：

```ts
const confirmNote = name === "task" ? taskConfirmNote(String(args?.task ?? ""), args?.params) : undefined;

/** 确认卡附注：merge 沿用 mergeDiscardNote，区域批量操作走 batchOpConfirmNote（src/features/batchOps.ts）。算不出来就不带附注，确认卡照常弹。 */
function taskConfirmNote(task: string, params: any): string | undefined {
  try {
    if (task === "merge") return mergeDiscardNote(params);
    return batchOpConfirmNote(task, params);
  } catch {
    return undefined;
  }
}
```

`batchOpConfirmNote` 和执行器共用同一套扫描函数，保证「确认卡上写的 = 实际会发生的」。附注里的格子最多列 5 个（和 `sb.mergeDiscardNote` 一致）。

### 2.8 错误文案（i18n 键）

新命名空间 `bo`，**追加在两个语言包的最末尾**（`voiceErrors` 之后）。不要加在 `tr` 的尾部——两条在途修复都在那一带加键（readrange 2314–2320、char2text 2313–2319），挤在一起容易冲突。确认卡附注 4 个键加在 `sb` 里 `mergeDiscardNote`（zh 1963 行）旁边，两条在途修复都不碰 `sb`。

| 键 | 中文 | 什么时候报 |
|---|---|---|
| `bo.needArg` | 缺少 {name}（A1 写法，如 B2:D5）。 | 必填的区域参数没给 |
| `bo.badRange` | 「{r}」不是有效的区域写法。用 A1 写法：B2、B2:D5、C:C、3:5。 | 解析不了 |
| `bo.sheetPrefix` | 区域「{r}」写的是工作表「{a}」，和 sheet 参数「{b}」不是同一张表。跨表请用 sourceSheet / targetSheet 参数，区域里不要带表名。 | 带表名且和 sheet 不一致 |
| `bo.tooLarge` | 区域 {r} 有 {n} 个格子，超过一次 {max} 格的上限，请缩小范围。 | 超过 20000 格 |
| `bo.outOfBounds` | 区域 {r} 超出了工作表的范围（{rows} 行 × {cols} 列）。 | 越界 |
| `bo.badWhat` | what 只能是 all / values / formulas / formats / colWidths。 | copy-range |
| `bo.badClearWhat` | what 只能是 content / formats / all。 | clear-range |
| `bo.shapeMismatch` | target「{t}」和 source「{s}」尺寸不一样。target 写一个格子（贴到以它为左上角的位置），或写和 source 同尺寸的区域。 | copy-range |
| `bo.useRowsCols` | shift-range 只接受普通区域（如 B3:C4）。整行整列的插入删除请用 task(rows-cols)。 | shift-range |
| `bo.badDirection` | op={op} 时 direction 只能是 {allowed}。 | shift-range |
| `bo.needWholeForm` | by={by} 时 source 和 target 要写整行或整列（如 3:5、C:C）。 | move-region |
| `bo.targetInsideSource` | target 落在 source 自己的范围里（{s}）。移动整行整列时 target 的意思是「移到它前面」。 | move-region |
| `bo.moveCollision` | 目标位置上已有 {n} 个有内容的格子：{cells}。确认要覆盖就加 overwrite: true，或者换个位置。 | move-region |
| `bo.hiddenRows` | 区域 {r} 里有 {n} 行被筛选隐藏了（第 {rows} 行），引擎会跳过它们。请先 task(filter-off) 取消筛选，或者把范围缩小到可见行。 | copy / clear / autofill |
| `bo.mergeStraddle` | 区域 {r} 把合并单元格 {cells} 切开了。请把区域改成正好包住整个合并单元格，或者先 task(unmerge)。 | §2.1.7 |
| `bo.mergeInTarget` | 目标位置 {r} 里有合并单元格：{cells}。请先 task(unmerge)，或者换个位置。 | copy values/formulas、move |
| `bo.mergeInSource` | 源区域 {r} 里有合并单元格：{cells}。只贴值或公式会把合并丢掉；要连合并一起带过去用 what=all 或 formats，或者先 task(unmerge)。 | copy values/formulas |
| `bo.mergeInDelete` | 要删除的范围 {r} 里有合并单元格：{cells}，删除后合并会错位。请先 task(unmerge)。 | shift delete |
| `bo.mergeInFill` | 要填充的范围 {r} 里有合并单元格：{cells}，填充会把它们盖掉。请先 task(unmerge)，或者缩小 target。 | autofill |
| `bo.badFillTarget` | target 必须包含 source，并且只朝一个方向延伸（向下 / 向上 / 向右 / 向左）。现在是 source={s}、target={t}。 | autofill |
| `bo.badApplyType` | applyType 只能是 series / copy / formats / values。 | autofill |
| `bo.valuesNotReady` | 源区域里的公式还没算完，这次没有贴值。稍等一下重试，或者先用 formula-evaluate 核对。 | copy values |
| `bo.engineRefused` | 引擎没有执行这次操作（通常是位置不合法），什么都没有改动。 | 引擎返回 false |
| `bo.engineThrew` | 引擎执行时出错：{msg}。请检查区域后重试。 | 引擎抛异常 |
| `bo.samePositionNote` | source 和 target 是同一个位置，没有改动。 | changed: false |
| `bo.nothingToClear` | 这个区域里没有可清除的内容。 | changed: false |
| `bo.noFormulasNote` | 源区域里没有公式，不需要贴值。 | changed: false |
| `bo.nothingToShiftNote` | 要删除的范围外面没有会被挤出去或有内容的格子，没有改动。 | changed: false |

确认卡附注（`sb`）：

| 键 | 中文 |
|---|---|
| `sb.clearNote` | 将清除 {n} 个有内容的单元格：{cells}（可撤销） |
| `sb.clearMergeNote` | 并拆开 {n} 个合并单元格：{cells} |
| `sb.shiftDiscardNote` | 被挤出去的 {n} 个有内容的单元格会丢掉：{cells}（可撤销） |
| `sb.moveOverwriteNote` | 将覆盖目标位置上 {n} 个有内容的单元格：{cells}（可撤销） |

英文文案在 `en-US.ts` 同步追加（`test-i18n` 查键的对应关系）。

### 2.9 脚手架：`src/features/batchOps.ts`

一个新模块，分两段。

**纯函数段**（不 import Univer，`pnpm tsx scripts/test-batch-ops.ts` 直接测）：

```ts
export interface Rect { r1: number; c1: number; r2: number; c2: number }          // 0 基、闭区间
export function splitSheetA1(text: string): { sheet?: string; a1: string } | null  // 按最后一个 "!" 拆，去掉成对引号
export function rectOf(a1: string): Rect | null                                     // 倒序区间按小的在前
export function a1Of(r: Rect): string                                               // 单格不带冒号
export function cellsOf(r: Rect): number
export function classifyMerges(merges: Rect[], r: Rect): { inside: Rect[]; straddle: Rect[] }
export function fillDirection(src: Rect, dst: Rect): "down" | "up" | "right" | "left" | null
export function moveFinalStart(s: number, n: number, t: number): number            // t <= s ? t : t - n
export function shiftBand(r: Rect, used: Rect, op: "insert" | "delete", dir: "down" | "right" | "up" | "left"): { band: Rect; dropped?: Rect }
export function hasContent(cell: any): boolean                                      // v 非空，或有 f
export function cellList(cells: string[], limit: number): { total: number; shown: string[] }
```

**执行器段**（接 `api`）：

```ts
export interface BatchEnv { api: any; mark(): void }
export async function runBatchOp(action: "clear" | "copy" | "move" | "shift" | "autofill", args: any, env: BatchEnv): Promise<Record<string, unknown>>
export function batchOpConfirmNote(task: string, params: any): string | undefined   // 给 AgentSidebar 的 taskConfirmNote 用
```

内部辅助：

- `sheetOf(api, name?)`：没给表名取活动表；给了走 `resolveTarget({ sheet: name, range: "A1" }, { getAPI: () => api } as CommandCtx).sheet`。执行器和确认附注共用，所以「确认卡上写的表」和「实际执行的表」是同一套解析。
- `withActiveSheet(wb, target, fn)`：shift 用，先激活、做完还原（同步，中间不 await）；`restoreActiveSheet(wb, prev)`：copy、move 用。
- `clipboard(api)`：取 `ISheetClipboardService`；`paste(clip, from, src, what, to, dst)`：附录 C 的通道，含 `try / finally` 清理。
- `waitValuesReady(sheet, rect)`、`scanCells(sheet, rect)`、`mergeRects(sheet)`、`hiddenRows(sheet, rects...)`、`a1Cells(cells, limit)`。

`tf` / `ti` 直接从 `../i18n` import，不经过 env。每个批次只往这个模块里加自己那一条指令的执行器，回滚时整段拿掉，互不影响。



## 3 五个开放问题的决断

调研 §7 把五个问题留给了实现期。规划期我把能实测的都实测了（方法见 §1.1），逐个给结论。原则：**不在实现期留选择题**；实现期要做的只是按下表落地，以及用测试把结论钉住。

### 3.1 头无剪贴板闭环 → copy-range 走引擎路线

**决断：走引擎路线。** `generateCopyContent → copyContentCache().set → await pasteByCopyId`，调研里的「组合兜底路线」（贴值 = 读缓存值再写值、格式 = 循环 `getCellStyle`、公式 = `shiftFormula` 写回）**不做，也不留开关**。

调研设想的闭环是「先 `setSelection` 到源区域再触发 SheetCopyCommand」。实测用不着动选区：服务层三个调用直接闭环，而且全程不写系统剪贴板。

判定标准（规划期全部跑通 ✔，就是附录 A 的 `test_s1`–`test_s8`，编号一致）：

| # | 判什么 | 结果 | 性质 |
|---|---|---|---|
| S1 | 不依赖选区、不写系统剪贴板，能把任意区域贴到指定目标 | ✔ 调用 `navigator.clipboard.writeText` 0 次 | 通过 / 不通过 |
| S2 | 五种 `what` 引擎都原生支持，各改各的 | ✔ `default-paste` / `special-paste-value` / `-formula` / `-format` / `-col-width` | 通过 / 不通过 |
| S3 | 贴值贴的是什么 | 公式的**缓存值**；公式刚写完缓存是 null，立刻贴会贴出一列空（引擎还返回 true） | 量出来的限制 → 加「等值就绪」守卫（§2.3 第 6 步） |
| S4 | 一次粘贴 = 一步撤销 | ✔ | 通过 / 不通过 |
| S5 | 跨表可用，一步撤销两张表一起还原 | ✔（见 §3.4） | 通过 / 不通过 |
| S6 | 引擎拒绝时是「返回 false、数据不动」，不会做一半 | ✔（只盖住合并单元格一半时） | 通过 / 不通过 |
| S7 | 筛选隐藏的行 | 不进复制内容（会少行） | 量出来的限制 → 区域里有筛选隐藏行就拒绝（§2.1.8） |
| S8 | 副作用可枚举、可清理 | ✔ 三个：粘贴浮标、复制缓存里的 copyId、选区落到目标上 | 通过 / 不通过 |

性能另记在 §2.1.9（20000 格：生成 100 ms、粘贴 77 ms）。

「通过 / 不通过」的六条里任何一条不过，copy-range 都得换路线；S3、S7 两条不改变路线，但在我们这一层必须处理，否则主人场景会「回执说成功、列是空的」。

B0 仍然排在最前面：规划期是在 main `2e0181d` 的 dev 构建上量的，实现分支上会多出两条在途修复的代码，所以 **B0 在实现分支上把这 8 条原样复跑一遍当闸门**，全绿才动 B1；有任何一条红了就停下来找协调者，不要就地改路线。

不做兜底路线的理由：引擎路线把合并、数字格式、条件样式、列宽都带对了，组合路线每一样都要自己重做一遍，还得长期维护两套。以后升级 Univer 把某条标准弄红了，`TestClipboardSpike` 会第一时间报出来，那时再评估组合路线。

### 3.2 move 的目标碰撞 → 默认拒绝，`overwrite: true` 才执行并升 danger

**决断：`by=cells` 的落点上有别人的内容时，默认拒绝并列出会被覆盖的格子；模型带上 `overwrite: true` 重来才执行，这次是 danger，确认卡上附覆盖预览。`by=rows / cols` 是整行整列换位置，不覆盖任何格子，不存在碰撞。**

引擎的实际行为（调研说要 spike 确认）：**静默覆盖**，不拒绝、不部分成功，也不报错（M1、M6）。

三个选项：

| 选项 | 问题 |
|---|---|
| 跟引擎一样直接覆盖（write） | 自主档下模型把落点选错一格，数据就悄悄没了，只能事后在回执里看到 |
| 每次移动都弹确认（danger） | 自主档形同虚设；99% 的移动落点是空位，没必要 |
| **默认拒绝 + 显式 `overwrite`（采用）** | 第一次调用返回「目标位置上已有 N 个有内容的格子：…」，模型据此问用户；用户点头后模型带 `overwrite: true` 重来，这时弹卡，卡上列出将被覆盖的格子 |

和「覆盖」现行口径的关系：write-range、formula-write、copy-range 覆盖目标是 write，因为「写到这儿、盖掉原来的」是这些操作的本义，位置和内容都是用户点名的。move 的覆盖是「挪位置」的副作用，而且要显式开关才发生，属于「按参数升级」的 danger，仓库里已有先例（dedup 的 `remove=true`、rows-cols 的 delete-*）。

细则：

- 只数「落点减去源」里有内容的格子。源和落点重叠时（往下挪一格）重叠部分不算碰撞，实测这种移动引擎处理得是对的（M6）。
- 错误和回执里的格子列表最多 20 个 + 总数；确认卡附注最多 5 个。
- 被筛选隐藏的行照样一起移动（M4），所以它们里的内容也计入碰撞。

### 3.3 autofill 的 applyType → 四个值

**决断：`series`（默认）/ `copy` / `formats` / `values`。**

| 我们的值 | 引擎 `AUTO_FILL_APPLY_TYPE` | 做什么 |
|---|---|---|
| `series` | `SERIES` | 按规律延展：数字等差、日期、星期、编号（`第1项`）、公式外推；认不出规律的文字照抄 |
| `copy` | `COPY` | 原样照抄 |
| `formats` | `ONLY_FORMAT` | 只填格式 |
| `values` | `NO_FORMAT` | 填内容，不带格式 |

理由：引擎 1.4.0 的枚举就这四个（`@univerjs/sheets` 的 `AUTO_FILL_APPLY_TYPE`，实跑四种都生效，F1），和 Excel AutoFill 的 xlFillSeries / xlFillCopy / xlFillFormats / xlFillValues 一一对应。名字用小写单词，`values` / `formats` 和 copy-range 的 `what` 同义。调研里写的 `series / copyOnly / formatOnly` 按这张表改掉。

调研说「参数面需核对」，核对出来的一处坑：引擎**不校验 target 的形状**，形状不对时不报错但乱填，斜向还会抛异常（F3、F4）。→ 我们这层校验：target 必须包含 source、只朝一个方向延伸（§2.6 第 2 步）。

### 3.4 跨表 → copy-range 和 move-region `by=cells` 支持，其余单表

**决断：**

| 指令 | 跨表 | 参数 | 依据 |
|---|---|---|---|
| copy-range | 支持 | `sourceSheet?`（省略 = `sheet`） | 引擎的复制缓存和粘贴目标各带一套表 id；实测从没渲染过的表当源、当目标都行，一步撤销两张表一起还原（K6）；别表公式的缓存值装载后就有（K15） |
| move-region `by=cells` | 支持 | `targetSheet?`（省略 = `sheet`） | `move-range` 的参数自带 `fromUnitId / fromSubUnitId / toUnitId / toSubUnitId`；实测两边的公式引用都跟着改，一步撤销两张表一起还原（M2） |
| move-region `by=rows / cols` | 不支持 | — | 整行整列换顺序只在一张表里有意义；命令参数只有一套表 id |
| shift-range | 不支持 | — | 命令参数里连表 id 都没有（类型定义 `IInsertRangeMoveDownCommandParams { range }`），只认活动表（N1） |
| clear-range | 不支持 | — | 区域只在一张表里，没有跨表的语义 |
| autofill-range | 不支持 | — | 源和目标必须相邻，只能在一张表里 |

调研留的后路是「不通过则 v1 限同表并在目录文案里如实标注」。实测通过，不需要降级。

两个配套决定：

- **指令不改变用户正在看的表**。引擎会把目标表变成活动表，我们执行完切回去（K6、M3）。用户那张表的选区不受影响。
- 已知且不处理的一点：之后用户点撤销时，引擎会把他带到被改的那张表（G8，和 Excel 一样）。

### 3.5 transpose → 不支持

**决断：不支持。参数不接受，目录文案不提。**

实查 1.4.0（读类型定义 + 产物）：

- 粘贴类型一共 8 种：`default-paste`、`default-paste-rows`、`default-paste-columns`、`special-paste-value`、`special-paste-format`、`special-paste-col-width`、`special-paste-besides-border`、`special-paste-formula`。没有转置。
- `sheets`、`sheets-ui`、`ui`、`docs-ui`、`engine-render`、`design`、`rpc`、`network` 八个包的产物里 `transpose` 出现 0 次。调研提到的 `DEFAULT_PASTE_COLUMNS / ROWS` 是「按行 / 按列方向展开粘贴」，不是转置；「Transpose 粘贴钩子」在开源包里没有。

真要转置，只能读出来再按转置后的二维数组写入，而这条路模型现在已经有了（read-range + write-range），不值得再开一条指令。以后引擎支持了，给 `what` 加一个取值就行，不影响现在的接口。



## 4 实施顺序与提交计划

### 4.1 顺序

**B0 spike 与测试基建 → B1 clear-range（带脚手架）→ B2 copy-range → B3 move-region → B4 shift-range → B5 autofill-range → B6 文档收口。**

两条硬约束都满足：头无剪贴板 spike 排在最前（B0 固化成测试、在实现分支上复跑当闸门，B2 才动 copy-range）；clear-range 打脚手架（B1）。

和调研 §6.2 的顺序（clear → shift → move → copy → autofill）有两处不同，都有理由：

- **copy-range 提到第二位**。主人那句话缺的就是它，是整件事的关键路径；也是五条里唯一有不确定性的（通道、值就绪、合并、跨表）。B0 刚把 spike 跑热乎就接着做，上下文最全。
- **move-region 排在 shift-range 前面**。两条都要「把会被盖掉 / 挤掉的格子列出来」这段扫描，move 先做出来，shift 直接复用；shift 的确认卡用例（e2e d44）也在 move 的覆盖预览（d42）之后验证。

| 批次 | 内容 | 一句话 |
|---|---|---|
| B0 | pytest 基建 + spike 固化 + 引擎行为钉死 | 不碰产品代码；27 条全绿才继续 |
| B1 | clear-range + 脚手架 | 新 op、新模块、确认卡附注泛化；最薄的一条先把骨架立起来 |
| B2 | copy-range | 主人场景在这一批闭环 |
| B3 | move-region | 碰撞拒绝 + 覆盖预览 |
| B4 | shift-range | 激活 → 执行 → 切回；丢弃预览 |
| B5 | autofill-range | 目标形状校验 |
| B6 | 文档收口 + 全量门禁 | 只改文档 |

### 4.2 每个批次改什么

行号以 main `2e0181d` 为准，合并了在途修复之后会平移，按「锚点」找位置（锚点写在括号里）。

#### B0 · `test(batch-ops): pytest 基建 + 无头剪贴板 spike 固化 + 引擎行为钉死`

| 文件 | 改动 |
|---|---|
| `audit-tools/probes/requirements.txt`（新） | `websocket-client>=1.6`、`pytest>=8` |
| `audit-tools/probes/test_batch_ops.py`（新） | 附录 A 里的 `TestClipboardSpike` + `TestEngineFacts`，共 27 条。任务层用例这时不加（任务还不存在，加了就是红的） |
| `.gitignore` | 加 `.pytest_cache/` |
| `audit-tools/README.md` | 「快速开始」的 Python 依赖一行改成指向 requirements；加一小节「pytest 回归」；目录树加这两行 |
| `docs/DEVELOPMENT.md` | 测试清单（87–105 行）加一行 pytest |

环境（现状：仓库里任何环境都没有 pytest ✔；主仓 `.venv` 是 Python 3.14.7 + websocket-client 1.9.2，没有 pytest；pip 的索引已经全局配成阿里云镜像）：

```bash
# 装依赖，二选一。a) 借主仓那份 .venv 的解释器（只按绝对路径调用，不用进主仓目录）
/Users/hz/project/xlsx/sheetpi/.venv/bin/python3 -m pip install -r audit-tools/probes/requirements.txt
# b) 在当前 worktree 里自己建一份
/opt/homebrew/opt/python@3.14/bin/python3.14 -m venv .venv && .venv/bin/python3 -m pip install -r audit-tools/probes/requirements.txt
# 跑（dev server 不在 5188 时带 SHEETPI_URL，比如 SHEETPI_URL=http://127.0.0.1:5189/）
.venv/bin/python3 -m pytest audit-tools/probes/test_batch_ops.py -q
```

规划期验证过两组：Python 3.9.6 + pytest 8.4.2 + websocket-client 1.9.0 ✔；Python 3.14.7 + pytest 9.2.0 + websocket-client 1.9.2 ✔。两组都是 27 绿。

出口：pytest 27 条全绿；`git status` 里 `src/` 一个文件都没动。

#### B1 · `feat(batch-ops): clear-range（清除区域的内容 / 格式 / 全部）+ 区域批量操作脚手架`

产品代码：

| 文件 | 改动 |
|---|---|
| `src/features/batchOps.ts`（新） | §2.9 的纯函数段 + `runBatchOp` 分发 + `runClear` + `batchOpConfirmNote`（clear 部分）+ `sheetOf` |
| `src/agent/toolRunner.ts` | ① import 一行（放在第 12 行 `../features/layoutCheck` 那行后面，和它同组；别贴着第 14 行后面——char2text 在那儿加，也别贴着第 26–31 行——readrange 在那儿改）；② `skipRangeExpand`（141 行）加 `\|\| name === "range_batch_op"`；③ `range_op` 分支结束之后（`if (name === "format_op")` 之前，424 行）加新分支 |
| `src/features/taskRunner.ts` | `case "unmerge"` 之后（298 行）加 `case "clear-range"` |
| `src/tasks.ts` | `TASKS` 末尾（`];` 之前）加批次注释和 1 条；`TASKS_EN` 末尾加 1 条；`BATCH_OP_IDS` 数组 + `taskUndoable` 里 1 行 |
| `src/i18n/zh-CN.ts`、`en-US.ts` | 文件最末（`voiceErrors` 之后）加命名空间 `bo`；`sb.mergeDiscardNote`（zh 1963 行）之后加 `clearNote`、`clearMergeNote` |
| `src/AgentSidebar.tsx` | 1775 行的三元表达式换成 `taskConfirmNote(...)`，新增 `taskConfirmNote` 小函数（§2.7）；`mergeDiscardNote` 原样保留 |

`toolRunner.ts` 里新分支的形状（整段不超过 12 行）：

```ts
  if (name === "range_batch_op") {
    const out = await runBatchOp(String(args?.action ?? ""), args, { api, mark });
    if (out.changed !== false) { mark(); invalidateMeta(); }     // 没有改动就不置脏，和回执保持一致
    return out;
  }
```

测试：

| 层 | 内容 |
|---|---|
| `scripts/test-batch-ops.ts`（新） | 纯函数、登记项、i18n 对称、源码断言（§5.4） |
| `scripts/test-regress-assistant.ts` | 加 3 条断言：`taskRisk("clear-range") === "danger"`、`taskUndoable("clear-range") === true`、AgentSidebar 源码里有 `taskConfirmNote(String(args?.task ?? ""), args?.params)` |
| pytest | `TestClearRange`：附录 A 末尾的形状用例 + §5.3 的 CL 边角 |
| e2e | 15.7d40（§5.5） |

#### B2 · `feat(batch-ops): copy-range（不占剪贴板的区域复制，支持只贴值）`

| 文件 | 改动 |
|---|---|
| `src/features/batchOps.ts` | `runCopy`、`clipboard()`、`paste()`、`waitValuesReady()`；分发里加 `copy` |
| `src/features/taskRunner.ts` | `case "copy-range"` |
| `src/tasks.ts` | 中英条目各 1；`BATCH_OP_IDS` 加 id |
| `src/i18n/*` | `bo.badWhat / shapeMismatch / mergeInTarget / mergeInSource / valuesNotReady / samePositionNote / noFormulasNote` |
| `src/aiManual.ts` | 第四节最后一条（read-range 那条）之后加一行配方（§6.4） |

测试：tsx（目标形状、同位置判定、合并分类）；pytest `TestCopyRange` + 主人场景的任务层用例（附录 A 最后一条）；e2e 15.7d41（附录 B）。

#### B3 · `feat(batch-ops): move-region（移动区域 / 整行 / 整列）`

| 文件 | 改动 |
|---|---|
| `src/features/batchOps.ts` | `runMove`、`moveFinalStart`、碰撞扫描；分发里加 `move` |
| `src/features/taskRunner.ts` | `case "move-region"` |
| `src/tasks.ts` | 中英条目各 1；`taskRisk`、`catalogRisk` 各加 1 行；`BATCH_OP_IDS` 加 id |
| `src/i18n/*` | `bo.needWholeForm / targetInsideSource / moveCollision`；`sb.moveOverwriteNote` |

测试：tsx（`moveFinalStart`、碰撞格子的集合）；pytest `TestMoveRegion`；e2e d42（移动部分）。

#### B4 · `feat(batch-ops): shift-range（区域级插入 / 删除单元格）`

| 文件 | 改动 |
|---|---|
| `src/features/batchOps.ts` | `runShift`、`shiftBand`、`withActiveSheet`；分发里加 `shift` |
| `src/features/taskRunner.ts` | `case "shift-range"` |
| `src/tasks.ts` | 中英条目各 1；`taskRisk`、`catalogRisk` 各加 1 行；`BATCH_OP_IDS` 加 id |
| `src/i18n/*` | `bo.useRowsCols / badDirection / mergeInDelete / nothingToShiftNote`；`sb.shiftDiscardNote` |

测试：tsx（`shiftBand`）；pytest `TestShiftRange`；e2e d42（邻移部分）+ d44。

#### B5 · `feat(batch-ops): autofill-range（按样本规律填充）`

| 文件 | 改动 |
|---|---|
| `src/features/batchOps.ts` | `runAutofill`、`fillDirection`；分发里加 `autofill` |
| `src/features/taskRunner.ts` | `case "autofill-range"` |
| `src/tasks.ts` | 中英条目各 1；`BATCH_OP_IDS` 加 id |
| `src/i18n/*` | `bo.badFillTarget / badApplyType / mergeInFill` |

测试：tsx（`fillDirection`）；pytest `TestAutofillRange`；e2e d43。

#### B6 · `docs(batch-ops): 文档收口（任务目录 65 个、能力设计 §44、进度记录）`

只改文档，清单在 §6.5。全量门禁在这个批次上跑最后一遍（§5.6）。

### 4.3 与在途修复的合并顺序

**结论：readrange 先落 main → char2text 第二个 → 本功能最后。两条修复不需要为本功能做任何事，也不需要 rebase；本功能分支负责合 main。**

现状（2026-12-15 核对）：

| 分支 | worktree | 提交 | 相对 main |
|---|---|---|---|
| `hz915/readrange-truncation-numeric-batch` | weever | `5f83193`（1 个提交） | 领先 1，没推到远端 |
| `hz915/fix-char2text-partial-cells` | naga | `27dc9cb`（2 个提交） | 领先 2，没推到远端 |
| main | 主仓 | `2e0181d` | 比 origin/main 多 1 个提交（弹窗文案修复） |

规划期用 `git merge-tree --write-tree` 把四种组合都试合了：main + readrange、main + char2text、readrange + char2text、三方合一，**全部零冲突 ✔**。

顺序细则：

1. **readrange 落 main**。它和本功能重叠最多（`toolRunner.ts`、`tasks.ts`、i18n 尾部），先落，后面的人只在已定的基础上加东西。
2. **char2text 落 main**。如果 readrange 已经落了，落之前 `git merge main` 一次，在合并结果上把两边各自的测试都跑一遍（`scripts/test-char2text.ts`、`scripts/test-regress-readrange.ts`——两边都动了 `toolRunner.ts`）。
3. **本功能最后落 main**。实现分支 `hz915/batch-ops-api` 从「两条修复都已落」的 main 上切。如果 B0 / B1 要提前开工：可以从现在的 main 切，**B2 之前和 B6 之前各 `git merge main` 一次**（B2 开始碰 `toolRunner.ts` 和 `aiManual.ts`；B6 写进度记录）。
4. **谁都不 rebase 已推送的提交**：回滚登记用的是提交 SHA，rebase 会让它失效。要同步 main 一律 `git merge main`。

如果顺序被打破（比如两条修复拖住了，本功能先落）：两条修复之后合 main 时，按下面的落点预判，**只会在 `进度记录.md` 的文件末尾冲突**（三方都在末尾追加条目），保留全部即可。

落点为什么这么选（和两条在途修复的改动逐文件对过）：

| 文件 | readrange 改哪 | char2text 改哪 | 本功能落哪 | 预判 |
|---|---|---|---|---|
| `src/tasks.ts` | 26、118 行（read-range 文案）；548–569（截断键） | 43 行后 +1；211 行后 +6 | 88 行前追加；452 行前追加；`taskRisk` 460–468；`catalogRisk` 473–475；`taskUndoable` 498–517 | 不相邻 |
| `src/features/taskRunner.ts` | 不碰 | 83 行后 +1 | 298 行后追加 | 不相邻 |
| `src/agent/toolRunner.ts` | 26 行；30 行后 +4；1285–1364 | 14 行后 +1；41 行后 +1；716 行后 +24 | import 放第 12 行后；141 行；424 行前 | 不相邻 |
| `src/i18n/zh-CN.ts` / `en-US.ts` | `tr` 尾部（2314 / 2319） | 456、493、2310 行后（en：461、498、2315） | 新命名空间 `bo` 追加在文件**最末**；`sb` 的 1963 / 1968 行后 | 不相邻。特意不往 `tr` 尾部挤——两条修复都在那儿加键 |
| `src/aiManual.ts` | 64 行 | 不碰 | 第四节末尾（74 行后） | 不相邻 |
| `src/AgentSidebar.tsx` | 不碰 | 不碰 | 1775 行 + 一个小函数 | 无重叠 |
| `进度记录.md` | 不碰 | 文件末尾 +8 | 文件末尾（B6） | **会冲突**，保留全部 |
| `src/App.tsx`、`src/numeric.ts`、`src/cellRead.ts`、`src/writeValues.ts`、`src/charts.ts` | 有 | 有 | 不碰 | 无重叠 |

### 4.4 回滚

- **整段回滚**：按提交逆序 `git revert`（B6 → B5 → B4 → B3 → B2 → B1）。B0 是纯测试，可留可撤。
- **只撤一条指令、保留其它**：不要整提交 revert（B1 的提交里有脚手架，整提交撤掉会把后面四条一起弄坏）。按下面的清单摘，每一条指令的改动在自己的文件里都是独立的一段：

| 撤掉哪条指令 | 要摘的东西 |
|---|---|
| 任何一条 | `src/tasks.ts`：`TASKS` 里那 1 行、`TASKS_EN` 里那条、`BATCH_OP_IDS` 里的 id；`src/features/taskRunner.ts` 里那个 case；`batchOps.ts` 里那个执行器和分发里那一项；pytest 里那个类；e2e 里那条用例 |
| clear-range | 另加 `sb.clearNote` / `sb.clearMergeNote` 和只给它用的 `bo.*` 键。脚手架留着（其它四条要用） |
| copy-range | 另加 `aiManual.ts` 里那行配方、`bo.shapeMismatch / badWhat / mergeInTarget / mergeInSource / valuesNotReady / samePositionNote / noFormulasNote` |
| move-region | 另加 `taskRisk` / `catalogRisk` 里各 1 行、`sb.moveOverwriteNote`、`bo.moveCollision / needWholeForm / targetInsideSource` |
| shift-range | 另加 `taskRisk` / `catalogRisk` 里各 1 行、`sb.shiftDiscardNote`、`bo.useRowsCols / badDirection / mergeInDelete / nothingToShiftNote` |
| autofill-range | 另加 `bo.badFillTarget / badApplyType / mergeInFill` |

为了让这张表成立，实现时守两条：**每个批次的改动只往各文件的固定位置追加**（目录末尾、i18n 文件末尾、`taskRisk` 末尾）；**共用的辅助函数不写在某一条指令的执行器里面**，都放在 `batchOps.ts` 的纯函数段。


