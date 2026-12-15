# SheetPi 修复报告 · 「字符转文字」批量转换部分失败（2026-12-15）

> 用户报告：对一个真实业务表的金额列执行「一键字符转文字」（数字批量转文本存储，在 Excel 里表现为单元格左上角绿三角标记）后，同一列里一部分格转成了（有绿三角），另一部分仍是数字（无绿三角），看起来毫无规律。
>
> ⚠️ 按任务要求，本文档、测试与提交信息一律不出现截图中的真实业务数据（公司名、金额）；所有举例与测试数据均为自造。

## 一、现象

用户截图中，Excel 金额列（数字格式）转文本后结果混杂：

- **成功格**：数值带长浮点尾数的（如自造示例 `5555555.5500000001` 这类 17 位以上有效数字），显示绿三角（文本存储生效）；
- **失败格**：干净小数（如自造示例 `1234.56`）和常规金额，仍是数字、无绿三角；
- 同一列内成败交错，肉眼看像随机。

## 二、复现与根因

### 2.1 「一键字符转文字」并不存在为独立功能

全仓排查（i18n 词条、命令注册、任务目录、菜单、帮助中心、git 历史与全部分支）确认：**仓库里从来没有「字符转文字」按钮 / 命令 / 任务**。用户实际执行的是 AI 通过既有通用通道完成的转换，而每条通用通道对「数字 → 文本」都有各自的失效面。逐条实测（Mac dev + Chrome，自造混合数据集）：

| 通道 | 行为 | 失效面 |
|---|---|---|
| `data_op` write-range 不带 `asText`，写数字串 | 走引擎自动识别 | 干净数字串被识别回数字 → 转换静默失败；仅编号类（`isIdLikeNumberText`，12-13 修复）与前导零串保文本 |
| `data_op` write-range 带 `asText:true` | 规则序缺陷 | **数字类型值在 asText 判定之前被「数字原样」规则放行**（`src/writeValues.ts` 旧规则 3 先于 asText 判定生效）→ 传 JSON 数字时整体转不动 |
| `range_op` write（裸 setValues） | 无任何保护 | 连前导零都丢，且同样被引擎识别回数字 |
| 格式改「文本/@」（formatHelpers） | 只改显示格式 | 存储类型不变，Excel 里无绿三角 |

### 2.2 引擎自动识别规则（根因机制，实测证实）

Univer 引擎对 `setValues` 写入的数字串做自动识别：

- **有效数字 ≤16 位**：重新解析为数字（`t:2`）→ 转换失效、无绿三角；
- **有效数字 ≥17 位**：解析后超出双精度可精确表示范围，保留为强制文本（`t:4` FORCE_STRING）→ 「成功」、有绿三角。

这精确解释截图的「随机」分布：**不是随机，是按数值的有效数字位数 deterministic 分裂的**——长尾浮点值（17 位以上）恰好落在引擎「保文本」的一侧，干净金额（≤16 位）全部落回数字。自造复现：`setValues([["1234.56"],["5555555.5500000001"]])` → 前者 `t:2` 数字，后者 `t:4` 文本（浏览器回归测试「引擎基线」两条断言固化了这一机制）。

### 2.3 修复策略

不再让转换经过引擎识别回合，新增**确定性专用通道 `num2text`**：对选区内每个数字格直接写 `{ v: String(v), t: FORCE_STRING }`——写入面值就是 JS 最短表示（与 Excel 双击编辑后存储的面值一致），整列结果必然一致。同时把 write-range 的 `asText` 语义修正为文档承诺的「不做任何类型识别」（有限数字也按文本写）。

保护性设计（与既有语义对齐）：

- **公式格跳过**（`skippedFormulas` 计数）：转文本会杀公式；
- **日期格式格跳过**（`skippedDates` 计数，用 `isDateNumberFormat` 判定）：序列值转文本会把 `2025-12-09` 变成 `46000`，属破坏性转换；时长格式 `[h]:mm` 不算日期、照转；
- **布尔格不动**：TRUE/FALSE 转文本会断统计公式（asText 同样放行布尔）；
- 文本 / 已是 FORCE_STRING / 错误值 / 富文本 / 空格本来就非数字，天然不动。

## 三、改动点

| 文件 | 改动 |
|---|---|
| `src/numToText.ts`（新增） | 核心实现：`planNumbersToText`（纯决策，Node 可测）+ `numbersToTextWith`（执行器，逐格 `setValue({v,t:4})`，选区解析与 text2num 相同；故意不用整矩阵 setValues，避免公式 / 文本 / 富文本格被重写）。不 import univer（保持 Node 测试可跑） |
| `src/numeric.ts` | `isDateNumberFormat` 从 charts.ts 迁入（charts.ts 传递依赖 Univer UI 包，Node 测试报 `Path2D` 未定义） |
| `src/charts.ts` | 改为从 numeric.ts 再导出 `isDateNumberFormat`，既有引用路径不变 |
| `src/writeValues.ts` | `convertWriteValues` 新增规则：`asText && typeof v === "number" && Number.isFinite(v)` → `{v: String(v), t: 4}`；修正规则序，数字不再抢在 asText 之前放行（布尔 / NaN / Infinity 保持原样，注释说明理由） |
| `src/agent/toolRunner.ts` | `data_op` 新增 `action: "num2text"` 分支：支持 sheet/range 定位、`runUndoGrouped` 包裹、回执 `{converted, skippedFormulas?, skippedDates?, sheet?, range?, undoable, message}` |
| `src/tasks.ts` | 任务目录新增 `num2text`「字符转文字」（zh + en，风险 write）——AI 由此获得真正的确定性转换通道 |
| `src/features/taskRunner.ts` | 侧栏任务 `num2text` 接线 |
| `src/App.tsx` | 命令面板 `data.num2text`「字符转文字」+ dev 钩子 `__SHEETPI__.numbersToText` |
| `src/i18n/zh-CN.ts` / `en-US.ts` | 新词条 `app.toast.convertedNums` / `app.toast.nothingToConvertNums` / `tr.numToTextDone` / `tr.numToTextNothing` |
| `scripts/test-char2text.ts`（新增） | 31 项单测：决策逐类（整数 / 小数 / 浮点尾数 / 零 / 负数 / NaN / Infinity / 公式 / 日期格式 / 时长格式 / 文本 / 布尔 / 错误值 / 富文本 / 空）、执行器 mock、asText 新语义 + 无 asText 原行为回归（卡号保护不动） |
| `scripts/test-char2text-browser.py`（新增） | 13 项浏览器集成（CDP，自造 20 值列 + 公式 + 日期格）：回执、存储 `t:4` 逐格面值、公式保留、日期格不动、snapshotToXlsx→xlsxToSnapshot 回读全字符串（绿三角语义）、撤销回数字、asText 数字落文本、引擎基线两条（根因机制固化） |

## 四、测试证据

- `scripts/test-char2text.ts`：**31 通过 / 0 失败**；
- `scripts/test-char2text-browser.py`（`/usr/bin/python3`，dev server 5188）：**13 通过 / 0 失败**；
- 既有 Node 套件全绿：qa-p1 102、regressions 121、regress-assistant 236、regress-files-summary 112、companion 105、companion-prefs 35、daily 46、feature-toggles 38、chart-wizards 155、search 73、sheets-panel 30、voice 167、voice-lang 15、i18n 22、i18n-live 7、ai-prompt-guard 8（提示词守护基线未破坏：tasks.ts / toolRunner.ts / taskRunner.ts 的既有中文块逐字保留）、regress-markdown 47、convert；
- `pnpm build`（tsc + vite）通过；
- e2e（`/usr/bin/python3 scripts/e2e.py`，对拍法）：本分支 306 ok / 10 fail，与 **pristine main 同环境逐项比对，10 条失败清单完全一致**（底部求和 pill ×3、关闭最后标签、隐藏标记、批量取消隐藏 / 删除确认 / 删除、隐藏行展开、定位后留上下文行）——均为既有环境抖动，非本改动引入；15.7e 步骤在 main 上同样崩溃（既有）；曾被怀疑的「页面写回表格」在清掉 `node_modules/.vite` 缓存重启后两分支均过。

## 五、遗留 / 回归清单（2026-12-15 二次拍板后更新）

主人对首次报告的三项遗留逐一拍板，以下为最终结论（只更新本报告，代码未动）：

1. **工具栏不加「字符转文字」按钮（产品决策）**。澄清一个易混淆事实：工具栏上已有的「123」图标按钮**不是**本功能——它是反方向的「文本转数值」（text2num，`src/App.tsx:4057-4061`，`title=app.menu.text2num`，即「'123 / 全角 / 千分位 / ￥99 / 12% → 数值」），与本功能无关。「字符转文字」（num2text）目前的全部入口 = 命令面板 `data.num2text` + AI 助手任务 `num2text`（data_op），**没有任何工具栏按钮**——后人勿误以为按钮已存在。
2. **日期列不转——维持现状（产品决策，主人已确认）**：日期格式格继续跳过并在回执里计 `skippedDates`，这就是期望行为；「按显示面值把日期列转文本列」不再列为待办。
3. **桌面端真实 Excel 绿三角目验——下次发版前回归必做项（主人拍板）**：本修复的验证均在 Mac dev 浏览器（xlsx 导出路径读存储类型，字符串原样导出，理论一致）；发版回归时须在桌面端（Mac WKWebView / Windows WebView2）导出 xlsx 后用真实 Excel 打开，目验数字列带绿三角、公式格与日期格未被动。完成前 0.1.x 系列发版回归清单需带上这一条。

其余技术性遗留（非拍板项，保持记录）：合并单元格场景逐格写只触达锚点格（语义与 Excel 一致，未做专门回归）；e2e 环境既有 10 条失败 + 15.7e 崩溃与本改动无关，但「e2e 全绿」不可作为通用门槛，回归判断需继续用失败清单 diff 法。
