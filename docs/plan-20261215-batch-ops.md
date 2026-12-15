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

主人那句话「把 amount 列除以 10000 存为 amount_wan 列，然后删除 amount 列」缺的那一步（把算好的一列变成纯数值）就是 `copy-range what=values` 原地贴。四步的预期回执和验收脚本在 §5.5 与附录 B。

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
| F2 | `SERIES`：数字等差（10, 20 → 30, 40）、`A1`/`A2` → `A3`、周一 / 周二 → 周三、`第1项` → `第3项`、日期样文字按天加、纯文字照抄、单个数字种子照抄单值（5,5,5,5；引擎实际，非按步长 1）、公式按规律外推（引用平移，越界出 `#REF!`） | 目录文案照此描述 |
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

`series` 能认的规律（✔，F2）：数字等差、`A1`/`A2` 这类字母 + 数字、星期、`第1项` 这类夹数字的文字、日期样文字按天加、公式按规律外推；认不出规律的纯文字照抄；单个数字种子照抄单值（引擎实际 5,5,5,5；B0 已钉死，2026-12-15 协调者裁定）。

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
| `audit-tools/probes/test_batch_ops.py`（新） | 附录 A 里的 `TestClipboardSpike` + `TestEngineFacts`，共 33 条（§5.3；规划期先跑过其中 27 条，§1.4）。任务层用例这时不加（任务还不存在，加了就是红的） |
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

## 5 测试与验收

### 5.1 分层和门禁的对应

| 层 | 跑什么 | 抓什么 | 从哪个批次开始有 |
|---|---|---|---|
| pytest（`audit-tools/probes/test_batch_ops.py`） | 对着 dev 构建 + headless Chrome：先装一份自造工作簿，再在页面里跑用例 | 引擎事实；每条指令的行为、回执、撤销、拒绝文案 | B0（基础 33 条）；B1–B5 每批加一个类 |
| tsx 守卫（`scripts/test-batch-ops.ts` 和现有的几个） | Node 里直接跑的纯函数和源码断言 | 区域解析、合并分类、形状校验、登记项、i18n 对称、确认链接线、提示词基线 | B1 |
| e2e（`scripts/e2e.py`） | 走真实的助手链路：mock 模型、真实工具执行、确认卡、权限档、撤销按钮 | 模型拿到的回执、确认卡、权限档、撤销按钮 | B1（15.7d40） |

三层缺一不可：pytest 管「引擎和任务层」，tsx 管「接线和纯逻辑」，e2e 管「助手链路」。§5.6 是命令，§5.7 是 e2e 的判定口径。

规划期的验证做到哪一步（实话实说）：

- 引擎事实和剪贴板通道的 33 条在 dev 构建上跑绿过 ✔（§1.2）。
- 任务层的预期是用「把任务调用换成引擎命令」的办法演练的，44 条里 40 条和引擎的真实结果一致 ✔，4 条没定位完（§1.4）。
- **pytest 文件本身没保住**（放草稿的临时目录在规划期被清掉）。所以下面的用例是按清单重新写，不是照抄一个跑绿的文件；每个批次写自己那一个类，红了先怀疑用例、再怀疑设计，两边都对不上就停下来报告（§8）。

### 5.2 pytest：环境和写法约定

环境在 §4.2 的 B0。跑法：`.venv/bin/python3 -m pytest audit-tools/probes/test_batch_ops.py -q`（dev server 不在 5188 时带 `SHEETPI_URL`）。一个用例约 1 s，Chrome 冷启动约 3 s。

夹具（一个文件里的固定写法，各批次照用）：

```python
@pytest.fixture
def page(chrome):
    """返回 go(body, **kw)：先装载一份自造工作簿，再在页面里跑 body（JS，return 的值带回 Python）。
    body 里可用：P（params）、sh（活动表）、vals / fml / R / a1 / activeName / merges / uiActive / run / copyTo，以及 harness 的 S / api / sleep。
    extra_sheets 里的表只写进快照、不在页面上碰过，所以是「从未渲染过」的表：
        extra_sheets=[{"name": "汇总"}, {"name": "旧表", "cells": [[...]], "merges": ["A3:B3"]}]
    参数一律走 params=（页面里是 P）；body 写成普通字符串，不要用 f-string 拼 JS。
    """
    def go(body, cells=None, name="批量操作", sheet_name="明细", rows=60, cols=24,
           extra_sheets=(), params=None):
        sheets = {"s1": _sheet("s1", sheet_name, rows, cols, cells, ())}
        for i, x in enumerate(extra_sheets, start=2):
            sid = "s%d" % i
            sheets[sid] = _sheet(sid, x["name"], x.get("rows", 60), x.get("cols", 24), x.get("cells"), x.get("merges", ()))
        snap = {"id": "t", "name": name, "sheetOrder": list(sheets), "sheets": sheets, "styles": {}}
        setup = ("const P = %s;\nconst SNAP = %s;\n"
                 "const sh = await (async () => { await S.loadSnapshot(SNAP, SNAP.name + '.xlsx', null); await sleep(900); return api.getActiveWorkbook().getActiveSheet(); })();\n"
                 % (json.dumps(params or {}, ensure_ascii=False), json.dumps(snap, ensure_ascii=False)))
        return chrome.ev(js(HELPERS + setup + body))
    return go
```

`_sheet(sid, name, rows, cols, cells, merge_cells)` 生成快照里的一张表：`rowCount` / `columnCount` / `cellData`（`_cell_data(cells)`：数字 `t=2`、文字 `t=1`、以 `=` 开头的字符串当公式 `{"f": …}`、`None` 跳过）/ `mergeData`（`[_rect(m) …]`）。`launch_chrome / dispose / js` 来自 `audit-tools/probes/harness.py`。

页面里的辅助（`HELPERS`，拼在每段 body 前面）：

```js
const vals = (s, r, c, h, w) => s.getRange(r, c, h, w).getCellDatas().map(row => row.map(x => x ? `${JSON.stringify(x.v ?? null)}${x.f ? ' f=' + x.f : ''}` : '∅').join(' | '));
const R = (r1, c1, r2, c2) => ({ startRow: r1, endRow: r2, startColumn: c1, endColumn: c2 });
const a1 = (s) => { try { return String(s.getSelection()?.getActiveRange?.()?.getA1Notation?.()); } catch (e) { return 'n/a'; } };
const activeName = () => api.getActiveWorkbook().getActiveSheet().getSheetName();
const merges = (s) => (s.getMergeData ? s.getMergeData() : []).map(m => { let r = null; try { r = m.getRange ? m.getRange() : (m.range || m); } catch (e) {} return r && typeof r === 'object' ? `${r.startRow},${r.startColumn}:${r.endRow},${r.endColumn}` : String(m); });
const run = async (task, params) => { try { return { ok: await S.runTask(task, params) }; } catch (e) { return { err: String(e.message || e) }; } };
// 界面上的活动页签：页签文字的颜色里独一份的那个就是活动表（引擎的页签条没有 active 类名，只靠颜色区分）
const tabColor = (name) => { const e = [...document.querySelectorAll('span.univer-truncate')].find(x => String(x.textContent || '').trim() === name); return e ? getComputedStyle(e).color : null; };
const uiActive = (...names) => { const cs = names.map(tabColor); const i = cs.findIndex(c => c && cs.filter(x => x === c).length === 1); return i >= 0 ? names[i] : null; };
// 每格显示成「值」或「=公式」；公式格只看公式文本（刚写完 / 刚还原的公式，缓存值可能还没算）
const fml = (s, r, c, h, w) => s.getRange(r, c, h, w).getCellDatas().map(row => row.map(x => x ? (x.f ? '=' + String(x.f).replace(/^=/, '') : JSON.stringify(x.v ?? null)) : '∅'));
```

自造数据（全部是占位内容，不含任何真实业务数据）：

```python
GRID = [                                  # A1:E4。B2:F5 的初值另见 TestClearRange（BASE_V）
    ["item", "amount", "note", None, "tgt"],
    ["甲", 12345, "n1", None, "old1"],
    ["乙", 250000, "n2", None, "old2"],
    ["丙", 8000, "n3", None, None],
]
MOVE_ROWS_GRID = GRID + [["a"], ["b"], ["c"], ["d"], ["e"]]       # A5:A9 再放 5 个占位
SHIFT_GRID = [                            # A1:E5，邻移用例的底图
    ["h1", "h2", "h3", "h4", "h5"],
    ["a1", "b1", "c1", "d1", "e1"],
    ["a2", "b2", "c2", "d2", "e2"],
    ["a3", "b3", "c3", "d3", "e3"],
    ["a4", "b4", "c4", "d4", "e4"],
]
OWNER_ROWS = [["item", "amount"], ["甲", 12345], ["乙", 250000], ["丙", 8000], ["丁", 666666], ["戊", 1024], ["己", 30000]]
```

写用例时容易踩的坑（都是规划期实际踩过的）：

1. `S.runTask` 直达任务层，**不经过确认卡**（确认链只在 `AgentSidebar`）。所以 danger 指令可以在这一层直接测；确认卡、权限档留给 e2e。
2. `run()` 把抛出的错误收成 `{ err: "文案" }`，成功是 `{ ok: 回执 }`。断言拒绝就是断言 `err` 的全文。
3. `vals()` 返回的是**每行一条字符串**（`"甲" | 12345 | "n1"`）。多列的快照不要拿它和二维列表比；要逐格比就用 `fml()`（二维数组）。
4. 公式格刚写完、刚撤销回来时缓存值可能是 null：断言公式文本用 `fml()`；要断言值先等值就绪（`copy what=values` 的用例里必须等，K4）。
5. 从没渲染过的表：合并要写进快照（`extra_sheets` 的 `merges`），不要对它调 `range.merge()`（会把那张表变成活动表，G2）。
6. `cells` 从 A1 开始排，`None` 是空格子。要让数据落在第 2–3 行，第 1 行得先占位（ autofill 的三个用例就栽在这上面：种子写到了 B1:B2，用例却按 B2:B3 断言）。
7. `FWorksheet` 没有 `getRowCount()`，用 `getMaxRows()` / `getMaxColumns()`；`FRange` 没有 `getCellValue()`，用 `getRange(...).getCellDatas()[0][0]?.v`。
8. 每个用例调一次 `page(...)`，开的是新页面，互不串状态。body 里不要重复声明 `HELPERS` 已有的名字。

### 5.3 用例矩阵

形状维度统一取这几种：**单格 / 单列 / 单行 / 多列块**；边角统一取：**含合并单元格 / 空区域 / 被筛选隐藏的行 / 跨表 / 同位置**。

**B0 · `TestClipboardSpike`（12 条）** —— 调研第 7 节问题 1 的判定标准 S1–S8（§3.1），每条对应一个事实：闭环可用且结果正确（K1）；不写系统剪贴板（`navigator.clipboard.writeText` 调用 0 次）；不动选区；五种贴法各生效（K3）；刚写完的公式立刻贴值会贴出空（K4）；一步撤销、同位置不进撤销栈（K5）；跨表（从没渲染过的表当源、当目标，K6、K15）；副作用清理（粘贴浮标关掉、复制缓存里我们的 copyId 删掉，K13）。

**B0 · `TestEngineFacts`（21 条）** —— 把 §1.2 里设计依赖的事实钉死，每条对应一个或几个事实编号：

| 组 | 覆盖的事实 |
|---|---|
| 粘贴 | K7（目标形状）、K8（空格子清空目标）、K9（贴值不带数字格式）、K11（拒绝形态）、K12（筛选隐藏行）、K14（合并的几种情形） |
| 移动 | M1（静默覆盖、公式、合并）、M2（跨表）、M3（变成活动表）、M4（隐藏行）、M5（`move-rows` 参数和落点）、M6（重叠移动）、M7（选区只有一格） |
| 邻移 | N1、N2（只认活动表、激活后立即生效）、N3（长行）、N4（引用）、N5（合并）、N6（撤销与性能）；`test_shift_delete_discards_the_range_itself`、`test_shift_delete_at_the_sheet_bottom_vacates_rows`（N7）；`test_shift_delete_breaks_references_and_undo_restores`（N4）；`test_commands_right_after_formula_write_keep_the_formulas`（N8）；`test_noop_commands_still_enter_the_undo_stack`（G9） |
| 清除 | C1–C4；`test_clear_by_sheet_id_makes_cross_sheet_formulas_recalculate`（C5） |
| 填充 | F1–F8 |
| 通用 | G1、G2、G7、G8 |

**B1 · `TestClearRange`（15 条）**

| 用例 | 验什么 | 关键预期 |
|---|---|---|
| `test_shapes`：B2 / B2:B5 / B2:E2 / B2:D5 × `content` / `formats` / `all`（12 条） | 只动该动的格子；回执数字；一步撤销完整还原 | `{ sheet:"明细", range:<形状>, what, clearedCells:n, undoable:true }`。n 是实际格数：`content` 数区域里有内容的，`formats` 数有格式的，`all` 数两者并集；`undone == before` |
| `test_merged_cells` | B6:D6 合并：`content` 只清左上角的值、合并留着；B6:C6 把合并切开 → 拒绝；整块 `all` → 连合并一起清；被拒绝的那次不进撤销栈 | `clearedCells: 1`；`all` 多一个 `mergesRemoved: 1`；拒绝文案见 §2.8 |
| `test_whole_column_form_and_other_sheet` | `C:C` 按已用区域展开成 `C1:C4`；`sheet: "旧表"`（从没渲染过）也能清、活动表不变；撤销还原值和合并 | `clearedCells: 4`；旧表 `clearedCells: 3, mergesRemoved: 1`；`active: "明细"` |
| `test_filter_hidden_rows_are_refused` | 区域里有筛选隐藏行 → 拒绝，数据不动 | `区域 B2:B3 里有 1 行被筛选隐藏了（第 2 行），…` |

**B2 · `TestCopyRange`（12 条）**

| 用例 | 验什么 | 关键预期 |
|---|---|---|
| `test_shapes`：C2 / B2:B4 / B2:D2 / B2:C4 → H2（4 条） | 落点写一个格子时按 source 的形状落位；选区落在结果上；撤销 | `range` = H2 / H2:H4 / H2:J2 / H2:I4；`cells` = 1 / 3 / 3 / 6；移动后的整表和「按矩形复制」算出来的模型逐格一致 |
| `test_what` | 五种 `what` | `values`：D6:D8 = 123450 / 2500000 / 80000，`formulasReplaced: 3`；`formulas`：F6:F8 = `=F2*10`…；`formats`：H2:H4 加粗；`colWidths`：`C:C → F:F`，`colWidths: 1`，F 列宽 200。四次撤销后全部还原 |
| `test_cross_sheet` | 明细 B1:C4 → 汇总 A1；用户还在明细、选区没动；一步撤销 | 回执带 `sourceSheet: "明细"`，`cells: 8`；`active: "明细"`、选区 `F6` |
| `test_merged_cells` | 源里的合并整块带过去；贴值时源里有合并、目标里有合并、源把合并切开 → 三种拒绝 | `mergesSet: 1`；三段文案见 §2.8 |
| `test_same_position` | 同位置 `all` → 不执行；同位置 `values` 而源里没有公式 → 不执行 | `changed: false` + `bo.samePositionNote` / `bo.noFormulasNote`；这时撤销一步退掉的是之前的写标记 |
| `test_reports_overwritten_cells` | 落点原有内容被盖 → 回执披露 | `overwrittenCells: 2`；撤销后 old1 / old2 回来 |
| `test_empty_cells_in_source_clear_the_target` | 源里的空格子把目标清空（K8） | D1:E2 → G1:H2：`cells: 2`，G1 和 H2 是空的 |
| `test_filter_hidden_rows_are_refused` | 源或目标的行里有筛选隐藏行 → 拒绝 | 文案见 §2.8 |
| `test_owner_scenario` | 主人那句话的四步（任务层） | 四个回执逐个对（§5.5）；撤销链四步可退，amount 列回来后是纯数值、没有 `#REF!` |

**B3 · `TestMoveRegion`（10 条）**

| 用例 | 验什么 | 关键预期 |
|---|---|---|
| `test_cells_shapes`：C2 / C2:C4 / B2:D2 / C2:D3 → H2（4 条） | 矩形平移、别的格子不变；选区落在**整个**落点上；撤销 | `movedCells` = 1 / 3 / 3 / 4；`range` = H2 / H2:H4 / H2:J2 / H2:I3。**这一批先写这条**：它同时钉风险 R9（撤销后落点必须清空） |
| `test_cells_source_and_target_overlap_is_not_a_collision` | C3:C4 → C2 不算碰撞 | `movedCells: 2`；C1:C5 = note / n2 / n3 / 空 / 空；撤销还原 |
| `test_cells_collision_is_refused_unless_overwrite` | 落点上有内容：默认拒绝、数据不动、不进撤销栈；`overwrite: true` 才执行并列出被覆盖的格子 | `目标位置上已有 2 个有内容的格子：E2=old1、E3=old2。…`；执行后 `overwrittenTotal: 2, overwritten: ["E2=old1", "E3=old2"]` |
| `test_rows_and_cols` | `2:3 → 6:6`；`B:B → A:A`；同位置不执行 | rows：`range: "4:5", movedCells: 6`；cols：`range: "A:A", movedCells: 4`，列顺序变成 B、A、C；同位置 `changed: false` |
| `test_cells_cross_sheet` | 明细 B2:C4 → 汇总 A1；用户还在明细、选区没动；一步撤销两张表 | `sourceSheet: "明细"`，`movedCells: 6`；撤销后源和目标都还原 |
| `test_cells_with_merged_cells` | 源里的合并跟着走；源把合并切开、落点里有合并 → 拒绝 | `mergesMoved: 1`；文案见 §2.8 |
| `test_filter_hidden_rows_move_along` | 被筛选隐藏的行照样整块移动，回执提示 | `hiddenRows: 1` |

**B4 · `TestShiftRange`（13 条）**

| 用例 | 验什么 | 关键预期 |
|---|---|---|
| `test_shapes`：B3 / B2:B3 / B2:C2 / B2:C3 × `insert` / `delete`（8 条） | 四种形状的邻移结果和「按带平移」的模型逐格一致；活动表不变；一步撤销 | 回执数字（`shiftedCells` / `discardedTotal` / `shiftedCells`）和模型一致；insert 默认 `down`，delete 默认 `up` |
| `test_insert_grows_the_sheet_when_needed` | 表只有 5 行，B2:B3 往下插 → 表长到 7 行；撤销回到 5 行 | `shiftedCells: 2, rowsAdded: 2` |
| `test_delete_reports_discarded_and_broken_references` | 删 B2:B3：回执列出 range 里丢掉的格子；没跟着挪、却引用了被删格子的公式变 `#REF!`；跟着挪的公式不断；撤销后公式回来 | `{ …, "op":"delete", "direction":"up", "discardedTotal":2, "discarded":["B2=b1","B3=b2"], "shiftedCells":2, "refErrors":1, "undoable":true }`；D2 的 `=B2*10` 变 `=#REF!*10`，从 B5 挪到 B3 的公式变成 `=B2*10` |
| `test_merged_cells` | 插入：带里的合并跟着走；合并被 range 切开 → 拒绝。删除：范围里有合并一律拒绝 | `shiftedCells: 3, mergesMoved: 1`；文案见 §2.8 |
| `test_forms_directions_and_other_sheet` | 整列写法 → 让用 rows-cols；direction 和 op 不配 → 报错；省略时有默认值；在别的表上执行，活动表和页签都不变 | `op=insert 时 direction 只能是 down、right。`；旧表 A1:A2：`discardedTotal: 2, discarded: ["A1=x","A2=y"], shiftedCells: 2`；`active` 和页签都是明细 |
| `test_delete_on_an_empty_pocket_does_nothing` | range 里没内容、旁边也没有会被挪动的格子 → 不执行、不进撤销栈 | `changed: false` + `bo.nothingToShiftNote` |

**B5 · `TestAutofillRange`（6 条）**

| 用例 | 验什么 | 关键预期 |
|---|---|---|
| `test_four_directions` | 向下 / 向右 / 向上 / 向左，种子 1、2 | 下、右 → 1 2 3 4 5；上 → -1 0 1 2；左 → -2 -1 0 1 2；`filledCells` = 3 / 3 / 2 / 3 |
| `test_apply_types` | `copy` / `formats` / `values`（种子 B2:B3 = 1、2，已加粗） | `copy` → B2:B6 = 1 2 1 2 1；`formats` → C4:C6 只有样式、值是空的；`values` → D4:D6 = 3 4 5、不加粗。每条 `filledCells: 3`（只算 source 以外，F8） |
| `test_bad_targets_are_refused` | 不相交 / 斜向 / 反向包含 / `applyType` 拼错 / 同位置 | `bo.badFillTarget`、`bo.badApplyType`；同位置 `changed: false`；数据不动 |
| `test_merged_cells` | 源里的竖向合并按规律整块复制；target 里有合并 → 拒绝 | B2:B3 → B2:B7：`filledCells: 2, mergesSet: 2`；拒绝文案见 §2.8 |
| `test_reports_overwritten_cells` | 填的过程盖掉原有内容 → 回执披露 | `overwrittenCells: 1`；撤销后 99 回来 |
| `test_filter_hidden_rows_are_refused` | 目标的行里有筛选隐藏行 → 拒绝 | `区域 B2:B5 里有 2 行被筛选隐藏了（第 2、4 行），…` |

合计：B0 33 条，B1–B5 共 56 条，全量 89 条。

### 5.4 tsx 守卫

`scripts/test-batch-ops.ts`（B1 新建，每批追加自己那几组；和 `test-regress-assistant.ts` 同一做法：能 import 的纯函数直接测，依赖 Univer DOM 的接线读源码 + 正则把关）：

| 组 | 断什么 |
|---|---|
| 纯函数 | `rectOf`（单格、区间、倒序区间、整列、整行、非法写法）、`a1Of`、`cellsOf`、`splitSheetA1`（带引号的表名、`!` 在表名里）、`classifyMerges`（在内 / 被切开 / 不相交）、`fillDirection`（四个方向 + 不相交 / 斜向 / 双向 → null）、`moveFinalStart`（`t <= s ? t : t - n`）、`shiftBand`（四个方向的带和越界预估）、`cellList`（截断到 20、`total` 正确） |
| 登记项 | 5 个 id 在 `TASKS` 和 `TASKS_EN` 里各恰好 1 条；`risk` 字段和 §2.7 一致；`BATCH_OP_IDS` 和目录里的 5 条对得上 |
| i18n 对称 | `bo.*`、新增的 `sb.*` 在 zh / en 两边键集合相同（`scripts/test-i18n.ts` 也会查，这里只查这两个命名空间） |
| 接线（源码断言） | `toolRunner.ts`：有 `name === "range_batch_op"` 分支、`skipRangeExpand` 里有它；`AgentSidebar.tsx`：确认链调用的是 `taskConfirmNote(String(args?.task ?? ""), args?.params)`；`taskRisk` 里 shift delete 和 move overwrite 两行；`taskRunner.ts` 里每个 `case` |

每个批次还要跑的现有守卫（都不带参数跑）：`pnpm tsx scripts/test-regress-assistant.ts`、`pnpm tsx scripts/test-i18n.ts`、`pnpm tsx scripts/test-confirm-undo.ts`、`pnpm tsx scripts/test-ai-prompt-guard.ts`，外加 `pnpm tsc --noEmit`。

提示词守卫的口径：目录多了 5 条，发给模型的提示词一定变长。`test-ai-prompt-guard.ts` 是**只增不减**的守卫——跑出来只允许出现新增行；出现删行或改行就是回归。**不要用 `--update-baseline`**，要不要更新基线由主人定。

### 5.5 e2e

写法和现有的 15.7 系列一致（`evalexpr` 里跑一段页面脚本，`S.agentMock` 固定模型每一轮发的工具调用，`check(cond, msg)` 逐条断言）。mock 的轮次按「上一条用户消息之后的 tool 消息条数」数，不要按整段对话数（取消确认卡之后模型会重发，tool 消息会多一条）。

| 编号 | 批次 | 验什么 | 步骤和预期 |
|---|---|---|---|
| 15.7d40 | B1 | clear-range 的确认卡（取消、执行、撤销） | 自主档。清「清除验收」B2:B4 的内容。① 卡片出现后点「取消」→ tool 消息 `{"cancelled":true,"reason":"用户取消"}`，数据不动。② 再发一次：卡片文字含「清除」「3 个有内容的单元格：B2=12345、B3=250000、B4=8000」「执行后可撤销」→ 点「执行」→ 回执 `{"sheet":"清除验收","range":"B2:B4","what":"content","clearedCells":3,"undoable":true}`，B2:B4 空了。③ 点撤销 → 三个值回来 |
| 15.7d41 | B2 | **主人那句话**：助手一句话完成「把 amount 列除以 10000 存为 amount_wan 列，然后删除 amount 列」 | 完整脚本和 10 条 check 见附录 B。规划期实跑过：现在 8 绿，2 红（等 copy-range） |
| 15.7d42 | B3 + B4 | 不弹卡的 write（整列移动、插入单元格）和弹卡的 danger（删除单元格）在同一段对话里 | 自主档，底图「移动验收」A1:C4（item / amount / note 三列，甲 12345 n1、乙 250000 n2、丙 8000 n3）。助手连做三步：`move-region { source:"C:C", target:"A:A", by:"cols" }` → `shift-range { range:"B2:B3", op:"insert" }` → `shift-range { range:"C2:C3", op:"delete" }`。预期只有 **1 张卡**（第三步，文字含「删除后这 2 个有内容的单元格会丢掉」）；回执依次是 `{"sheet":"移动验收","source":"C:C","range":"A:A","by":"cols","movedCells":4,"undoable":true}`、`{"sheet":"移动验收","range":"B2:B3","op":"insert","direction":"down","shiftedCells":1,"undoable":true}`、`{"sheet":"移动验收","range":"C2:C3","op":"delete","direction":"up","discardedTotal":2,"discarded":["C2=12345","C3=250000"],"shiftedCells":1,"undoable":true}`。结果：A 列 = note n1 n2 n3，B 列 = item 空 空 空 空 丙，C 列 = amount 8000 |
| 15.7d43 | B5 | autofill 不弹卡；目录里有 5 条新指令 | ① 目录文本含 clear-range / copy-range / move-region / shift-range / autofill-range 各 1 次。② 自主档，B2:B3 = 1、2，助手发 `autofill-range { source:"B2:B3", target:"B2:B6" }` → 回执 `{"sheet":"填充验收","source":"B2:B3","range":"B2:B6","applyType":"series","filledCells":3,"undoable":true}`，B2:B6 = 1 2 3 4 5，全程 0 张卡 |
| 15.7d44 | B3 | move 的碰撞拒绝和覆盖预览 | 自主档，底图同 GRID（E 列放 tgt / old1 / old2）。① `move-region { source:"C2:C3", target:"E2:E3" }`（没带 overwrite）→ 不弹卡，tool 消息 `{"error":"目标位置上已有 2 个有内容的格子：E2=old1、E3=old2。确认要覆盖就加 overwrite: true，或者换个位置。"}`，数据不动。② 模型带 `overwrite: true` 重发 → 弹卡，文字含「将覆盖目标位置上 2 个有内容的单元格：E2=old1、E3=old2」「执行后可撤销」→ 点「取消」→ `{"cancelled":true,"reason":"用户取消"}`，数据不动。③ 再发 → 点「执行」→ 回执 `{"sheet":"移动验收","source":"C2:C3","range":"E2:E3","by":"cells","movedCells":2,"overwrittenTotal":2,"overwritten":["E2=old1","E3=old2"],"undoable":true}` |

15.7d40、d42、d43、d44 **没有演练过**，上面是步骤和预期；落地时按 15.7d41 的写法补成脚本。底图一律自造数据。

**15.7d41 主人场景的四步和预期回执**（底图自造：「万元验收」A1:B4 = `item` / `amount`，甲 12345、乙 250000、丙 8000）：

| 步 | 工具调用 | 预期回执 / 结果 |
|---|---|---|
| 1 | `write-range` 写 C1 = `amount_wan` | 现有 write-range 回执（按现有 e2e 口径断言） |
| 2 | `formula-write` 写 C2:C4 = `=B2/10000`、`=B3/10000`、`=B4/10000` | 现有 formula-write 回执（按现有 e2e 口径断言） |
| 3 | `copy-range { source: "C2:C4", target: "C2:C4", what: "values" }` | `{"sheet":"万元验收","source":"C2:C4","range":"C2:C4","what":"values","cells":3,"formulasReplaced":3,"undoable":true}`（**规划期红，等 B2**） |
| 4 | `rows-cols { action: "delete-cols", range: "B:B" }` | 弹 1 张确认卡（删除类 danger），点「执行」后现有 rows-cols 回执（按现有 e2e 口径断言）；之后 A 列 = item / 甲 / 乙 / 丙，B 列 = amount_wan 1234.5 / 25000 / 800（纯数值，没有 `#REF!`） |

10 条 check 的分部：8 绿 = 权限档（自主）、四步都执行、只有第 4 步弹确认卡、三个现有回执（第 1 / 2 / 4 步）、收尾文字、撤销一步；2 红 = 第 3 步 copy-range 回执和第 4 步之后的纯数值结果（等 copy-range）。完整脚本见附录 B。

### 5.6 门禁命令

```bash
# ① tsx 守卫 + 类型检查（绝对全绿）
pnpm tsc --noEmit
pnpm tsx scripts/test-batch-ops.ts
pnpm tsx scripts/test-regress-assistant.ts
pnpm tsx scripts/test-i18n.ts
pnpm tsx scripts/test-confirm-undo.ts
pnpm tsx scripts/test-ai-prompt-guard.ts          # 只增不减；不要带 --update-baseline

# ② pytest（绝对全绿）。dev server 别用 5188——那是别的 worktree 的
pnpm vite --port 5189 --strictPort --host 127.0.0.1 &
SHEETPI_URL=http://127.0.0.1:5189/ .venv/bin/python3 -m pytest audit-tools/probes/test_batch_ops.py -q

# ③ e2e（和同环境基线比失败清单，见 §5.7）。冷启动的 dev server 先预热一遍
SHEETPI_URL=http://127.0.0.1:5189/ .venv/bin/python3 scripts/e2e.py
```

每个批次提交之前跑 ① 和 ②，再加自己那一条 e2e；B6 上把 ③ 完整跑一遍。

### 5.7 e2e 的回归怎么判

e2e 在 main 上**不是绝对全绿**：`2e0181d` 的基线是 333 个 check，322 绿 / 11 红（10 条稳定红 + 1 条「页面写回表格」时好时坏）。所以门禁里的「e2e 全绿」按下面的口径判：

1. 正式跑之前先对着刚起的 dev server 跑一遍预热（冷启动时 15.7e 会崩，是既有问题，不是回归）。
2. **新增的用例（15.7d40–d44）必须全绿**，这是绝对条件。
3. 其余用例和**同一台机器、同一个 dev server 状态**下 main 的失败清单逐条比：不允许出现新的失败条目。基线清单在 B0 的时候现跑一份存档，不要用本文的数字硬套。
4. 出现新失败先判断是不是抖动：单独重跑那一条，连续两次都红才算回归。

## 6 目录文案与助手用法

模型只看到 `task` 一个工具，每条指令在它眼里就是任务目录里的一行：`- id（label·风险）：描述 参数：… 例：第一个例子`（`src/tasks.ts:526`）。**例子只进第一个**，所以每条的 `examples[0]` 要是最典型的那种用法。文案的目标是让模型自己分得清：什么时候用这几条、什么时候该用 write-range / rows-cols / formula-write。

### 6.1 中文（追加在 `TASKS` 末尾）

```ts
  // ---- 区域批量操作（docs/plan-20261215-batch-ops.md）----
  { id: "clear-range", label: "清除区域", description: "把一块区域清空，行和列都留着：what=content 只清内容和公式（默认）|formats 只清格式（连同区域里的合并单元格）|all 全清。会丢数据，需确认。要删掉整行整列用 rows-cols。", params: "range 必填 what? sheet?", examples: ["清空 C2:C20 的内容，格式留着", "把 D 列的格式清掉"], risk: "danger" },
  { id: "copy-range", label: "复制区域", description: "把 source 贴到 target，不占用剪贴板。what=all 连格式和合并（默认）|values 只贴算好的值，公式变成数值（把公式列换成纯数值列：source 和 target 写同一个区域）|formulas 只贴公式|formats 只贴格式|colWidths 只贴列宽。target 写一个格子 = 贴到以它为左上角的位置；贴到已有内容上会直接覆盖。", params: "source 必填 target 必填 what? sheet? sourceSheet?", examples: ["把 B2:B10 复制到 F2", "把 C2:C7 的公式换成数值"], risk: "write" },
  { id: "move-region", label: "移动区域", description: "把 source 挪到 target，原位置清空。by=cells 挪一块格子（默认，target 是落点的左上角）；by=rows / cols 挪整行 / 整列（target 的意思是「移到它前面」）。落点上已经有内容时不执行，回执里会列出是哪些格子；确认要覆盖就加 overwrite: true（会弹确认）。", params: "source 必填 target 必填 by? overwrite? sheet? targetSheet?", examples: ["把 C2:D10 挪到 F2", "把第 3 行移到第 1 行前面", "把 C 列移到 A 列前面"], risk: "write" },
  { id: "shift-range", label: "插入/删除单元格", description: "只在 range 这一块里插入或删除单元格，像 Excel 的「插入单元格 / 删除单元格」：op=insert 把下方的格子往下推（direction=down）或把右边的往右推（right）；op=delete 删掉 range 里的单元格，下方（up）或右边（left）的补上来。整行整列的插入删除用 rows-cols。删除会丢数据，需确认。", params: "range 必填（普通区域，如 B2:B3） op 必填（insert / delete） direction? sheet?", examples: ["在 B2:B3 插入空单元格，下面的往下挪", "删除 C2:C5，下面的往上补"], risk: "write" },
  { id: "autofill-range", label: "智能填充", description: "按 source 里的规律把 target 填满，像拖填充柄：等差数列、编号、星期、日期，认不出规律就照抄。target 必须包含 source，并且只朝一个方向延伸。applyType=series 按规律（默认）|copy 原样照抄|formats 只填格式|values 只填内容。整列写公式优先用 formula-write。", params: "source 必填 target 必填 applyType? sheet?", examples: ["按 B2:B3 的规律填到 B10", "把第 2 行的格式填到第 3 到 10 行"], risk: "write" },
```

### 6.2 英文（追加在 `TASKS_EN`，四个字段，没有 `risk`）

```ts
  "clear-range": { label: "Clear range", description: "Empty a region; rows and columns stay. what=content clears values and formulas only (default) | formats clears formatting only (including merged cells in the region) | all clears everything. Data loss, needs confirmation. To delete whole rows/columns use rows-cols.", params: "range required what? sheet?", examples: ["Clear C2:C20, keep the formatting", "Clear the formatting in column D"] },
  "copy-range": { label: "Copy range", description: "Paste source onto target without using the clipboard. what=all with formatting and merged cells (default) | values pastes the computed values only, turning formulas into numbers (to turn a formula column into a plain-value column, use the same range for source and target) | formulas | formats | colWidths. A single-cell target means \"paste starting at this cell\"; existing content on the target is overwritten.", params: "source required target required what? sheet? sourceSheet?", examples: ["Copy B2:B10 to F2", "Turn the formulas in C2:C7 into values"] },
  "move-region": { label: "Move region", description: "Move source to target; the original place is emptied. by=cells moves a block (default; target is the top-left cell of the destination) ; by=rows / cols moves whole rows / columns (target means \"move before it\"). If the destination already has content nothing happens and the receipt lists those cells; add overwrite: true once the user confirms (asks for confirmation).", params: "source required target required by? overwrite? sheet? targetSheet?", examples: ["Move C2:D10 to F2", "Move row 3 above row 1", "Move column C before column A"] },
  "shift-range": { label: "Insert / delete cells", description: "Insert or delete cells inside range only, like Excel's Insert Cells / Delete Cells: op=insert pushes the cells below down (direction=down) or the cells to the right further right (right); op=delete removes the cells in range and the cells below (up) or to the right (left) close the gap. For whole rows/columns use rows-cols. Deleting loses data and needs confirmation.", params: "range required (a plain range like B2:B3) op required (insert / delete) direction? sheet?", examples: ["Insert blank cells at B2:B3, pushing the cells below down", "Delete C2:C5, cells below close the gap"] },
  "autofill-range": { label: "AutoFill", description: "Fill target by extending the pattern in source, like dragging the fill handle: number sequences, IDs, weekdays, dates; unrecognised text is copied. target must contain source and extend in one direction only. applyType=series follows the pattern (default) | copy repeats | formats fills formatting only | values fills content only. For formula columns prefer formula-write.", params: "source required target required applyType? sheet?", examples: ["Fill down to B10 following B2:B3", "Copy row 2's formatting to rows 3-10"] },
```

### 6.3 风险标注

- `risk` 字段照 §2.7：clear-range 是 `danger`；其余四条写 `write`。
- 「按参数升级」的两条在 `catalogRisk` 里写明（§2.7 的代码）：shift-range → 「write；op=delete 时 danger」，move-region → 「write；by=cells 且 overwrite=true 时 danger」。和 rows-cols（「write；delete-rows/delete-cols 时 danger」）、dedup 同一个写法。

### 6.4 手册（`src/aiManual.ts`）

手册第四节末尾（read-range 那条之后）加两行配方，讲的是「几条指令怎么串起来用」，目录里放不下的内容放这儿：

```text
- 公式列换成纯数值列（算好以后不想留公式）：task(formula-write) 把整列公式写好 → task(copy-range, source 和 target 写同一个区域, what=values) 原地换成数值 → 需要时再 task(rows-cols, action=delete-cols) 删掉原列。不要删掉公式还引用着的那一列，否则公式会变成 #REF!。
- 挪位置、插空格、按规律补：挪一块格子或整行整列用 task(move-region)；只在某一列（行）里插几个空格或删几个格子、让旁边补位用 task(shift-range)；按编号 / 日期 / 等差数列补齐用 task(autofill-range)。落点或 range 上有别人的内容时先看回执，不要自己猜。
```

第 1 行随 B2 落（主人场景在这一批闭环），第 2 行随 B5 落（autofill 是最后一条）。

### 6.5 文档收口清单（B6）

| 文件 | 改什么 |
|---|---|
| `src/aiManual.ts` | B6 重新量一次 L0 提示词的长度（目录 + 手册），数字写进下面 §44 |
| `AI能力设计.md` | 新增 `## 44. 助手批量区域操作（日期）`：一页纸——五条指令一览（照 §0.1）、风险口径（§2.7）、回执字段（附录 D）、和 rows-cols / write-range 的分工、主人场景的四步；1154 行的「任务目录 60 个」改成 65 个并更新日期；344 行是带日期的实测值，不改数字，句末补一句「2026-12 加 5 条区域操作后 65 个，长度见 §44」 |
| `进度记录.md` | 文件末尾加一条：做了什么、五条指令、门禁结果、遗留 |
| `docs/DEVELOPMENT.md` | B0 已经加了 pytest 一行；B6 核对测试清单里有没有 `scripts/test-batch-ops.ts`，没有就加 |
| `README.md` / `README.en.md` | 功能清单里列了助手能力就各加一行，没列就不动 |
| `audit-tools/README.md` | B0 已加（requirements、pytest 回归小节）；B6 核对用例数 |

## 7 风险与规避

| # | 风险 | 规避 |
|---|---|---|
| R1 | 升级 Univer 后引擎行为变了（贴法、命令返回值、合并处理） | `TestClipboardSpike` + `TestEngineFacts` 把 §1.2 的事实钉成 33 条测试；以后升级先跑它。S1、S2、S4–S6、S8 里任何一条红了，copy-range 要重新评估路线（§3.1） |
| R2 | 公式刚写完就贴值，贴出一列空，引擎还返回 true（K4） | `waitValuesReady` 守卫 + `bo.valuesNotReady`；主人场景的 e2e（15.7d41）直接盖住这条路径 |
| R3 | 模型把 target / range 的形状写错，引擎不报错但乱填、乱平铺（K7、F3、F4） | 我们这一层先校验形状：`bo.shapeMismatch`、`bo.badFillTarget`；autofill 外面套 `try / catch` |
| R4 | move 的落点选错，数据被悄悄盖掉（M1） | 默认拒绝 + `overwrite: true` 才执行（§3.2），执行时升 danger、确认卡列格子 |
| R5 | 提示词变长：目录多 5 条 | 每条描述控制在一百多字，例子只进第一个；量出来的数字写进 §44。提示词守卫只允许新增行 |
| R6 | 和两条在途修复挤在同一个文件里 | 改动全部落在不相邻的位置、只追加（§4.3）；同步 main 一律 `git merge main`，不 rebase |
| R7 | e2e 在 main 上本来就有 11 条红，冷启动还会崩 | 门禁按「新增用例全绿 + 失败清单不比基线多」判（§5.7） |
| R8 | pytest 是新引进的，环境没固化 | `requirements.txt` + README 说明（B0）；两组 Python 版本都跑通过 |
| R9 | **多格移动撤销后落点可能留残**：演练里 C2:C4 → H2 再撤销，H3 还留着 `n2`。没定位完（可能是引擎 move-range + undo 的真实问题，也可能是演练脚本自己的问题） | B3 的第一条用例就是它（`test_cells_shapes`）：先只跑这一条。复现了就停下来报告，附上最小复现；不要在任务层自己打补丁 |
| R10 | 删除单元格丢数据、把别处的公式变成 `#REF!`（N4、N7） | delete 是 danger；确认卡列出会丢的格子（`sb.shiftDiscardNote`）；回执带 `discarded` 和 `refErrors` |
| R11 | 测试依赖 `window.__SHEETPI__` 调试钩子 | 只有测试和探针用它；产品代码不得依赖调试钩子（`docs/DEVELOPMENT.md` 的铁律）。`batchOps.ts` 走正常的 import |
| R12 | 从没渲染过的表（懒渲染）上的读取 / 清除行为和活动表不一样 | 已实测：缓存值装载后就有（K15）、清除带表 id 可用（C1）、跨表粘贴 / 移动可用（K6、M2）；`TestEngineFacts` 里钉住 |

## 8 给实现 worker 的说明

**范围**：按 §4 的 B0–B6 做完，分支 `hz915/batch-ops-api`（B0、B1 可以从现在的 main 切，B2 之前和 B6 之前各 `git merge main` 一次）。一个批次一个提交，提交信息用 §4.2 各批次的标题。只做这五条指令和它们的测试、文档；调研里提到但本文没采纳的（transpose、组合兜底路线、`range_op` 别名）不做。

**每个批次的节奏**：

1. 动手前读这一批对应的小节：设计在 §2.x，用例在 §5.3，接线位置在 §4.2。
2. 先写这一批的测试（pytest 一个类 + `scripts/test-batch-ops.ts` 的一组 + 一条 e2e），跑红；再写实现，跑到绿。
3. 门禁：§5.6 的 ① 和 ② 绝对全绿，自己那条 e2e 绿。然后提交。
4. 提交之后 `git status` 必须干净；`src/` 的改动要和 §4.2 的表对得上。

**和本文不一致的时候**（引擎的实际行为和 §1.2 写的不一样、或者某个预期值怎么调都是红的）：**停下来报告**（`orca orchestration ask` 问协调者），把最小复现和实际输出贴上。不要就地改设计，也不要把断言改松。设计依赖的事实就那几条：K1–K15、M1–M7、N1–N8、C1–C5、F1–F8、G1–G9（§1.2 与附录 A）。

**环境**：

- dev server 用空闲端口（比如 5189），`SHEETPI_URL` 指过去。**5188 是别的 worktree 的，不要动。**
- pytest 环境、依赖装法在 §4.2 的 B0。
- e2e 冷启动会崩，正式跑之前先预热一遍（§5.7）。

**纪律**（和规划任务相同）：

- 示例和测试数据一律自造（甲乙丙、item / amount / note、12345 这种），**真实业务数据不得出现**在代码、测试、文档、提交信息里。
- 提交信息末尾 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 提示词守卫不带 `--update-baseline`；要不要更新基线由主人定。
- 不改现有任务的回执和文案；`range_op clear` 旧别名不动。
- 产品代码不得依赖 `window.__SHEETPI__`。

**本文的测试清单怎么用**：§5.3 和附录 A 是用例的清单和预期值，不是现成的文件——规划期跑绿的那份 pytest 没保住（§1.4）。B0 按 §5.2 的夹具约定和附录 A 把 33 条基础用例重新写出来；每个批次写自己那一个类。写的时候对照 §5.2 末尾那八条「容易踩的坑」。

**做完之后要报的**：每个批次的门禁结果（tsx、pytest、e2e 各多少条、红的清单）；和本文不一致的地方；`进度记录.md` 条目的提交 SHA。

## 附录 A：pytest 骨架（`audit-tools/probes/test_batch_ops.py`）

规划期实跑时 40 条收集（`TestClipboardSpike` 12 + `TestEngineFacts` 15 + 任务层形状用例 12 + 主人场景 1）：27 绿 / 13 红（§1.4）；之后补测的 M7、N7、N8、C5、F8、G9 六条事实也跑绿（§5.1 的 33 条），按 §5.3 记为 `TestEngineFacts` 21 条，任务层用例归入 B1–B5 各类；**B0 只落 `TestClipboardSpike` + `TestEngineFacts`，共 33 条**（§4.2 B0、§5.3 合计）。下面是用例清单、预期值和固定写法，不是可以直接跑的文件（§8）。

### A.1 模块头与快照小工具

`page` 夹具和 `HELPERS` 见 §5.2，这里补夹具用到的三个小函数：

```python
import json
import pytest
from harness import launch_chrome, dispose, js   # audit-tools/probes/harness.py


def _rect(a1):
    """A1 写法（如 A3:B3）→ 快照 mergeData 的 0 基闭区间；倒序按小的在前。"""
    refs = a1.split(":")
    if len(refs) == 1:
        refs = refs * 2

    def cell(ref):
        letters = "".join(ch for ch in ref if ch.isalpha()).upper()
        row = int("".join(ch for ch in ref if ch.isdigit())) - 1
        col = 0
        for ch in letters:
            col = col * 26 + ord(ch) - 64
        return row, col - 1

    (r1, c1), (r2, c2) = cell(refs[0]), cell(refs[1])
    return {"startRow": min(r1, r2), "startColumn": min(c1, c2),
            "endRow": max(r1, r2), "endColumn": max(c1, c2)}


def _cell(v):
    """一格：dict 直接透传（可带 t=2 / 公式 / 样式 s）；bool → t=1（须在数字前判）、数字 t=2、
    文字 t=1、= 开头当公式 {"f": v, "v": None}（保留前导 =）；None 跳过。"""
    if isinstance(v, dict):
        return v
    if isinstance(v, bool):
        return {"v": v, "t": 1}
    if isinstance(v, (int, float)):
        return {"v": v, "t": 2}
    if isinstance(v, str) and v.startswith("="):
        return {"f": v, "v": None}
    return {"v": v, "t": 1}


def _cell_data(cells):
    """二维数组 → cellData：Univer 快照的嵌套结构 { "行": { "列": cell } }；None 跳过、从 A1 排。"""
    out = {}
    for r, row in enumerate(cells or ()):
        for c, v in enumerate(row or ()):
            if v is None:
                continue
            out.setdefault(str(r), {})[str(c)] = _cell(v)
    return out


def _sheet(sid, name, rows, cols, cells, merges):
    """一张表的快照：rowCount / columnCount / cellData / mergeData。"""
    return {"id": sid, "name": name, "rowCount": rows, "columnCount": cols,
            "cellData": _cell_data(cells),
            "mergeData": [_rect(m) for m in (merges or ())]}
```

### A.2 `TestClipboardSpike`（12 条）

`test_s1`–`test_s8` 与 §3.1 的 S1–S8 编号一致；`test_s2_paste_types` 参数化五种 `what`（`PASTE_TYPE` 见附录 C），所以 8 个方法收集成 12 条。

| 测试方法 | 对应 | 验什么（断言要点） |
|---|---|---|
| `test_s1_no_selection_no_system_clipboard` | S1 | 生成复制内容不依赖、也不改动选区；贴到指定目标结果正确；`navigator.clipboard.writeText` 调用计数 0（K1） |
| `test_s2_paste_types[all / formulas / values / formats / colWidths]`（5 条） | S2 | 五种贴法各生效、各改各的（K3）：`default-paste` 值+公式+样式+合并、不带列宽；`special-paste-formula` 不带样式；`special-paste-value` 只缓存值；`special-paste-format` 样式+合并；`special-paste-col-width` 只列宽 |
| `test_s3_values_use_cached_value` | S3 | 公式格贴出来的是缓存值；刚写完公式（缓存 null）立刻贴值 → 引擎返回 true 但目标全空（K4，守卫 `waitValuesReady` 的依据） |
| `test_s4_single_undo_and_noop` | S4 | 一次粘贴 = 一步撤销；同位置 no-op 不进撤销栈（K5） |
| `test_s5_cross_sheet_undo` | S5 | 跨表可用（源、目标都可以是从没渲染过的表），一步撤销两张表一起还原（K6、K15） |
| `test_s6_refused_leaves_data` | S6 | 贴值只盖住某个合并单元格的一半 → 返回 false、数据不动（K11） |
| `test_s7_filter_hidden_rows_skipped` | S7 | 被筛选隐藏的行不进复制内容（`cc.discreteRange` 不覆盖整个 source，K12） |
| `test_s8_side_effects_cleaned` | S8 | 三个副作用可枚举、可清理（K13）：粘贴浮标亮起（`setShowMenu(false)` 关掉）；复制缓存里留下 copyId（`copyContentCache().del(copyId)` 删掉）；同表粘贴后选区落到目标上 |

### A.3 `TestEngineFacts`（21 条）

编号 M7、N7、N8、C5、F8、G9 是规划期实跑后补入的六条（§5.3 的分组表），与 §1.2 已有的编号连续；§1.2 没展开的以本表为准。每组都只断言引擎行为，不做任务层包装。

| # | 测试方法 | 事实 | 断言点 / 预期值 |
|---|---|---|---|
| 1 | `test_paste_target_shape` | K7 | 1×2 源贴单格目标 → 以左上角落位；源比目标大 → 目标被撑成源形状；源比目标小 → 平铺（1×2 → 1×6）。这是引擎行为；我们这层在调引擎前校验形状（§2.3 第 1 步） |
| 2 | `test_paste_empty_and_values` | K8、K9 | 源里的空格子把目标对应格清空；贴值到别的格子不带数字格式（日期显示 46023、百分比显示 0.256）；原地贴值保留本格原有的数字格式 |
| 3 | `test_paste_merges_and_refusal` | K11、K14 | 源把合并切开 → 贴过去的合并伸到目标区域外；目标整块盖住已有合并 → 被替换（撤销时数据和合并一起还原）；贴值整块盖住合并 → 返回 true 但合并还在、值藏在下面；贴格式带合并；贴值只盖住合并一半 → 返回 false、数据不动 |
| 4 | `test_paste_skips_filter_hidden_rows` | K12 | 被筛选隐藏的行不进复制内容（少行）；手动隐藏的行照常复制 |
| 5 | `test_move_range_overwrites_and_adjusts_formulas` | M1、M3 | 同表 `move-range`：目标上有内容时静默覆盖；公式引用跟着改；区域里的合并跟着走（源把合并切开 → 整个合并跟着走、伸到落点外；落点和合并只重叠一部分 → false）；执行后涉及的表变成活动表（同一张表不是活动表时也会） |
| 6 | `test_move_range_cross_sheet` | M2 | 跨表移动可用：两边的引用都跟着改，一步撤销两张表一起还原 |
| 7 | `test_move_range_hidden_rows` | M4 | 区域内被筛选隐藏的行照样整块一起移动（不跳行）；行高不跟着走 |
| 8 | `test_move_rows_cols_and_overlap` | M5、M6、M7 | `move-rows` / `move-cols`：行高列宽跟着走、公式跟着改、一步撤销；落点按原位置算 `t <= s ? t : t - n`；带普通区域类型（没有 `rangeType`）返回 false；不改活动表；重叠移动（挪一两格）结果正确、一步撤销、选区落在最终位置；选区只有一格（M7）的行为钉住 |
| 9 | `test_shift_only_active_sheet` | N1、N2 | 四条邻移命令只认活动表：参数里的表 id 指向别的表时照样作用在活动表上、返回 true；`setActiveSheet` 后立刻执行就生效；做完切回原表、撤销正常 |
| 10 | `test_shift_insert_grows_and_merges` | N3、N5 | 被推的数据够到表底时表会真的长行 / 长列（12 → 14 行、5200 → 5202 行）；插入时合并被区域切开 → 合并被破坏；完整在区域内 → 跟着走 |
| 11 | `test_shift_delete_breaks_references_and_undo_restores` | N4、N6 | 删除后被删格子上的引用变 `#REF!`、下方的引用上移；插入后下方的引用跟着下移；一步撤销还原值和合并；5000 行 × 4 列邻移约 21 ms |
| 12 | `test_shift_delete_discards_the_range_itself` | N7 | 删除命令里被删的就是 `range` 自身（丢的是 range 里的格子）；删除时合并被切开 → 被移除；完整在范围内 → 会错位盖到上面的行（B3:C4 → B1:C3） |
| 13 | `test_shift_delete_at_the_sheet_bottom_vacates_rows` | N7 | 在表底删除单元格：被删区域腾空、不会把数据挪出表外（空出的行按实跑结果钉住） |
| 14 | `test_commands_right_after_formula_write_keep_the_formulas` | N8 | 公式刚写完立刻执行命令（邻移 / 清除等），公式不被吞掉、仍在原格或按规则跟着走 |
| 15 | `test_clear_commands_by_sheet_id` | C1–C4 | 三条 `clear-selection-*`（参数 `{unitId, subUnitId, ranges}`）认参数里的表、从没渲染过的表也能清、活动表不变；`-all` 清内容+样式+合并；`-format` 拆掉和范围有交集的合并（包括只沾到边的）；`-content` 保留合并但跳过筛选隐藏行（手动隐藏行照清）；整列 5200 行约 8 ms、20000 格约 21 ms |
| 16 | `test_clear_by_sheet_id_makes_cross_sheet_formulas_recalculate` | C5 | 用表 id 清除后，别的表里引用它的公式重新算出新值 |
| 17 | `test_autofill_apply_types` | F1、F2、F8 | `SERIES` / `COPY` / `ONLY_FORMAT` / `NO_FORMAT` 都生效，不传按 `SERIES`；认参数里的表、不改活动表；`SERIES` 认数字等差、`A1`/`A2` → `A3`、星期、`第1项`、日期样文字、公式外推，纯文字照抄、单个数字种子照抄单值（5,5,5,5）；`filledCells` 只算 source 以外的格子 |
| 18 | `test_autofill_shape_and_merges` | F3、F4、F5 | 目标形状不对：目标 == 源 → false；目标在源里面 → true 但无变化；双向延伸 → true 但乱填；斜向 → 抛 TypeError；目标和源不相邻 → 从源一直填到目标末尾；目标内容直接覆盖、目标合并被拆、源里的合并按规律整块复制（K1:K2 → K3:K4、K5:K6） |
| 19 | `test_autofill_hidden_rows_and_undo` | F6、F7 | 被筛选隐藏的行跳过（不填）、手动隐藏的行照填；一步撤销；2 行填到 5000 行约 30 ms |
| 20 | `test_noop_commands_still_enter_the_undo_stack` | G9 | 引擎命令级的 no-op（比如空区域的邻移）仍进撤销栈；所以任务层在算到 `changed: false` 时不发命令（§2.1.5） |
| 21 | `test_general_sheet_and_selection_behaviors` | G1、G2、G7、G8 | 引擎只对筛选隐藏的行特殊处理（手动隐藏的行、隐藏列按普通格子）；对非活动表调 `FRange.merge()` 会把那张表变成活动表，`setValues` 等不会；「激活 → 邻移 → 同步切回」三处活动表都还是原表、撤销正常；跨表粘贴后切回原表再撤销，数据照常还原但引擎会把用户带到被改的表，撤销前原表选区没被带走 |

### A.4 任务层样例（B1–B5 按 §5.3 扩成各类）

**形状矩阵（`TestClearRange.test_shapes`，12 条；B1）** —— §5.2 的 `GRID` 注释提到的 `BASE_V` 在这里给出（B2:F5 的初值，纯占位数字；和 `GRID` 合成一份 self-made 底图，B6:D6 的合并按 G2 写进快照）：

```python
BASE_V = [                                  # B2:F5 的初值；和 GRID 的 A1:E4 一起用
    [11, 12, 13, 14, 15],
    [21, 22, 23, 24, 25],
    [31, 32, 33, 34, 35],
    [41, 42, 43, 44, 45],
]
SHAPES = ["B2", "B2:B5", "B2:E2", "B2:D5"]
WHATS = ["content", "formats", "all"]
```

12 条 = `SHAPES × WHATS`，共用断言：

- 只动该动的格子，别的格子逐格不变（`fml()` 对比；格式看样式有没有被清）；
- `clearedCells` = 执行前扫描出的实际格数：`content` 数有内容的、`formats` 数有格式的、`all` 数两者并集；
- 回执 `{ sheet, range, what, clearedCells, undoable: true }`，空区域时 `changed: false`；
- 一步撤销后整表还原到 `before`。

**主人场景（`TestCopyRange.test_owner_scenario`，附录 A 最后一条；B2）** —— 四步和预期回执见 §5.5，完整 e2e 见附录 B。任务层的断言：

1. 四个回执逐个对（第 1、2、4 步是现有任务回执，第 3 步 copy-range 回执带 `cells: 3, formulasReplaced: 3`）；
2. 撤销链四步可退；四步退回后 amount 列回来，amount_wan 列始终是纯数值、没有 `#REF!`（若省略 copy-range 直接删列，整列公式会变成 `=#REF!/10000`，§1.4）。

## 附录 B：e2e 15.7d41（主人场景）脚本与 10 条 check

底图一律自造：「万元验收」A1:B4 = `item` / `amount`，甲 12345、乙 250000、丙 8000。权限档：自主（新 profile 默认）。mock 模型按 §5.5 的写法固定每一轮的工具调用；轮次按「上一条用户消息之后的 tool 消息条数」数。

```python
# scripts/e2e.py · 15.7d41（骨架；参数名按现有 write-range / formula-write 目录补全）
# 四轮工具调用：
#   1) task write-range    { sheet:"万元验收", ...写 C1 = "amount_wan" }
#   2) task formula-write  { sheet:"万元验收", ...写 C2:C4 = =B2/10000、=B3/10000、=B4/10000 }
#   3) task copy-range     { sheet:"万元验收", source:"C2:C4", target:"C2:C4", what:"values" }
#   4) task rows-cols      { sheet:"万元验收", action:"delete-cols", range:"B:B" }
#
# 第 4 步是 danger：确认卡出现，文字含删除列 / 可撤销；点「执行」后继续。
# 之后检查结果，再点撤销按钮一次，看 amount 列回来。
# 四步预期回执见 §5.5；第 3 步 copy-range 回执必须逐字等于：
#   {"sheet":"万元验收","source":"C2:C4","range":"C2:C4","what":"values","cells":3,"formulasReplaced":3,"undoable":true}
```

10 条 check（规划期实跑：8 绿，2 红等 copy-range）：

| # | check | 内容 | 规划期 |
|---|---|---|---|
| 1 | 权限档 | 新 profile 默认「自主」 | 绿 |
| 2 | 四步都执行 | 四轮工具调用依次出现、无 `error` | 绿 |
| 3 | 只有删除列弹确认卡 | 前 3 步 0 张卡；第 4 步 1 张卡，点「执行」 | 绿 |
| 4 | 第 1 步回执 | write-range 回执符合现有写法（按现有 e2e 口径） | 绿 |
| 5 | 第 2 步回执 | formula-write 回执符合现有写法 | 绿 |
| 6 | 第 4 步回执 | rows-cols 回执符合现有写法 | 绿 |
| 7 | 第 3 步回执 | copy-range 回执逐字等于上面那条 JSON | **红（等 B2）** |
| 8 | 收尾文字 | 助手给出完成回复，不报错、不再追问 | 绿 |
| 9 | 最终结果 | A 列 = item / 甲 / 乙 / 丙；B 列 = amount_wan 1234.5 / 25000 / 800；`fml()` 里没有公式、没有 `#REF!` | **红（等 B2）** |
| 10 | 撤销一步 | 点一次撤销：被删的 amount 列回来，列顺序和数据还原 | 绿 |

第 9 条同时是 R2（公式刚写完就贴值贴出一列空）的端到端证据；第 10 条只点一次撤销，验证「一条引擎命令 = 一步撤销」。

## 附录 C：copy-range 的完整调用序列

`what` → 引擎粘贴类型（§2.3 效果表、§3.1 S2）：

| `what` | `PASTE_TYPE` | 引擎行为 |
|---|---|---|
| `all` | `default-paste` | 值 + 公式 + 样式 + 合并（不带列宽） |
| `values` | `special-paste-value` | 只贴缓存值（公式变成值）；贴到别处不带数字格式，原地贴保留本格原有格式 |
| `formulas` | `special-paste-formula` | 只贴公式（相对引用平移，不带样式） |
| `formats` | `special-paste-format` | 只贴样式 + 合并 |
| `colWidths` | `special-paste-col-width` | 只贴列宽 |

`src/features/batchOps.ts` 的 `clipboard()` / `paste()`（§2.9）参考实现：

```ts
import { ISheetClipboardService } from "@univerjs/preset-sheets-core";

const PASTE_TYPE = {
  all: "default-paste",
  values: "special-paste-value",
  formulas: "special-paste-formula",
  formats: "special-paste-format",
  colWidths: "special-paste-col-width",
} as const;

const toRange = (r: Rect) => ({
  startRow: r.r1, endRow: r.r2, startColumn: r.c1, endColumn: r.c2,
});

export function clipboard(api: any): ISheetClipboardService {
  // K2：必须用导入的标识符取服务；injector.get("sheet.clipboard-service") 会抛错
  return api._injector.get(ISheetClipboardService) as ISheetClipboardService;
}

export async function paste(
  clip: ISheetClipboardService,
  from: { unitId: string; subUnitId: string },
  src: Rect,
  what: keyof typeof PASTE_TYPE,
  to: { unitId: string; subUnitId: string },
  dst: Rect,
): Promise<boolean> {
  const cc = clip.generateCopyContent(from.unitId, from.subUnitId, toRange(src), { copyType: "COPY" });
  clip.copyContentCache().set(cc.copyId, {
    unitId: to.unitId,
    subUnitId: from.subUnitId,          // 缓存条目记的是源表
    range: cc.discreteRange,
    matrix: cc.matrixFragment,
    copyType: "COPY",
    skipCellCopy: false,
  });
  try {
    return await clip.pasteByCopyId(cc.copyId, PASTE_TYPE[what], {
      unitId: to.unitId,
      subUnitId: to.subUnitId,          // 贴的目标表（跨表时和源表不同）
      range: toRange(dst),
    });
  } finally {
    clip.setShowMenu(false);            // K13：关掉「粘贴选项」浮标
    clip.copyContentCache().del(cc.copyId);   // K13：删掉我们的 copyId
  }
}
```

调用前后的约定（§2.3 执行步骤）：

1. **贴值前等值就绪**：`what=values` 且 source 里有公式格、缓存值还是 null → 每 20 ms 轮询、最多等 2000 ms，超时报 `bo.valuesNotReady`（K4）；source 里没有公式格且原地贴 → `changed: false`（`bo.noFormulasNote`），贴到别处不用等。
2. **覆盖检查**：生成 `cc` 后核对 `cc.discreteRange` 覆盖整个 source；没覆盖（筛选隐藏行被引擎挖掉）→ 按 `bo.hiddenRows` 报（K12）。
3. **拒绝与异常**：`paste` 返回 false → `bo.engineRefused`；抛异常 → `bo.engineThrew`。拒绝都发生在数据改动之前（K11）。
4. **活动表**：跨表粘贴引擎会把目标表变成活动表（K6），执行前记下活动表，执行后切回；切回不影响撤销。
5. **公式引用**：`formulas` / `all` 贴完扫 target 里含 `#REF!` 的公式格，回执带 `refErrors`（K10）。
6. **收尾**：同表粘贴选区落到目标上（保留，和现有写任务一致）；跨表时用户当前表的选区不动。`finally` 的两步清理无论如何都会执行。

## 附录 D：回执字段

所有回执扁平、顶层一定有字符串 `sheet` 和 `range`（`_hint` 只读 `out.sheet` 和 `out.range ?? …`，G4）；数组键不用 `rows / columns / items / data / charts / values`（G5）。执行过（`changed !== false`）的回执带 `undoable: true`；什么都不改时回 `{ sheet, range, changed: false, note }`，不置脏、不进撤销栈、不弹确认卡（§2.1.5）。列表最多 20 条 + 同名 `*Total`；确认卡附注最多 5 条。

### D.1 通用字段

| 字段 | 类型 | 何时出现 | 含义 |
|---|---|---|---|
| `sheet` | string | 总是 | 指令所在 / 目标表名；跨表时是目标表 |
| `range` | string | 总是 | clear：清除区域；copy：贴到的目标区域；move：最终位置（`by=rows/cols` 是整行整列写法）；shift：请求的 `range`；autofill：`target` |
| `source` | string | copy / move / autofill | 源区域写法 |
| `undoable` | true | 执行过 | 一条引擎命令 = 一步撤销 |
| `changed` | false | 无改动 | 没有执行任何命令 |
| `note` | string | 仅 `changed: false` | i18n 文案，见 D.4 |

### D.2 各指令字段

| 指令 | 字段 | 类型 | 何时出现 / 含义 |
|---|---|---|---|
| clear-range | `what` | string | `content` / `formats` / `all` |
| | `clearedCells` | number | 实际清掉的格数（`content` 数有内容的、`formats` 数有格式的、`all` 数并集） |
| | `mergesRemoved` | number | `formats` / `all` 拆掉的合并数，>0 才报 |
| copy-range | `what` | string | `all` / `values` / `formulas` / `formats` / `colWidths` |
| | `cells` | number | source 里有内容的格数 |
| | `formulasReplaced` | number | `values`：source 里的公式格数 |
| | `overwrittenCells` | number | 非同位置：target 原有内容的格数（源里的空格子也会清目标，K8） |
| | `mergesSet` | number | `all` / `formats`：带过去的合并数，>0 才报 |
| | `colWidths` | number | `colWidths`：贴过去的列数 |
| | `refErrors` | number | `formulas` / `all`：target 里含 `#REF!` 的公式格数，>0 才报 |
| | `sourceSheet` | string | 跨表时带源表名 |
| move-region | `by` | string | `cells` / `rows` / `cols` |
| | `movedCells` | number | source 里有内容的格数 |
| | `overwrittenTotal` + `overwritten` | number + string[] | `by=cells` 且 `overwrite: true` 确有覆盖：被覆盖格总数 + 最多 20 个 `E2=old1` |
| | `mergesMoved` | number | `by=cells`：source 里完整在内的合并数，>0 才报 |
| | `hiddenRows` | number | source / 落点里有筛选隐藏行时 >0 才报的提示数 |
| | `sourceSheet` | string | 跨表时带源表名 |
| shift-range | `op` | string | `insert` / `delete` |
| | `direction` | string | `down` / `right` / `up` / `left` |
| | `shiftedCells` | number | 带里被挪动 / 上移的有内容格数 |
| | `discardedTotal` + `discarded` | number + string[] | `delete`：被挤出去丢掉的格数 + 最多 20 个 `B2=b1` |
| | `rowsAdded` / `colsAdded` | number | `insert` 且表真的长高 / 长宽时，>0 才报 |
| | `mergesMoved` | number | `insert`：跟着走的合并数，>0 才报 |
| | `refErrors` | number | `delete`：变成 `#REF!` 的公式格数，>0 才报 |
| autofill-range | `applyType` | string | `series` / `copy` / `formats` / `values` |
| | `filledCells` | number | target 减去 source 的部分里，填完有内容（`formats` 是有样式）的格数 |
| | `overwrittenCells` | number | target 减去 source 的部分里原有内容的格数（`formats` 不报） |
| | `mergesSet` | number | source 里的合并按规律整块复制到 target 时，>0 才报 |

### D.3 格子列表的写法

- 数组元素统一 `格子=值`，如 `E2=old1`、`B2=b1`、`A1=x`；空值不列。
- 回执 / 报错里的列表截断到 20 条，总数放 `*Total`；确认卡附注最多列 5 条（§2.1.5、§2.1.7、§3.2）。
- 格子数都是执行前扫描出的实际数，不是区域行列相乘；`clear` 的 `clearedCells`、`copy` 的 `cells`、`move` 的 `movedCells`、`autofill` 的 `filledCells` 都按这个口径。

### D.4 `changed: false` 的 `note` 键

| 场景 | `note` 键 |
|---|---|
| copy-range 同位置（不是 `values` 换值）、move-region 同位置 | `bo.samePositionNote` |
| copy-range `values` 原地但源里没有公式 | `bo.noFormulasNote` |
| clear-range 区域里没有对应 `what` 可清的东西 | `bo.nothingToClear` |
| shift-range `delete` 没有会被挤出去或挪动的格子 | `bo.nothingToShiftNote` |
| autofill-range `target == source`、move-region `by=rows/cols` 同位置 | `changed: false`（文案按 §2.4 / §2.6；不进撤销栈、不置脏） |
