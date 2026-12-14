# 图表位置 / 尺寸接口修复方案（2026-12-14）

> QA 流水线产物，是修复前的确认单。输入一份文档：
>
> - `docs/chart-pos-size-research-20261214.md`：Phase 1 调研（commit `525eece`，分支 `hz915/sheetpi-chartpos`，还没合进 `main`）
>
> 对应的缺陷是 QA 清单 13 号「图表的尺寸、位置参数不生效，chart-update 假成功」（`docs/qa-review-20261213.md` §13）。行号基于 `main` @ `31e87ec`（0.1.8）。
>
> 带 ✔ 的结论，是我自己读过源码、或在 dev 构建里用 `__SHEETPI__` 钩子实跑验证过的。方案里的代码在仓库外的副本上从头到尾演练过一遍，之后又拿这份文档的附录在另一份干净的副本上照着重放了一遍，数字见 1.6；仓库工作区没有改任何产品代码。

## 0. 结论速览

- **裁定：根因判断成立，修复清单要改。** 「`aiUpdateChartWith` 从不读 anchor / width / height，回执却把传进来的键回成已改」属实，我照 Win 报告的步骤在 dev 构建里复现了（1.2）。
- **范围比调研写的大一圈。** QA 13 号还包括 chart-create 的 width / height 被忽略（调研没覆盖），真实模型还会把 anchorRow / anchorCol 和 anchor 一起传（调研没提）。
- **改了调研清单的 8 处**（1.3）：单测方案、守卫对象、chart-create、anchorRow / anchorCol、`edited`、两格锚定图的换算、`changed` 的治本、`agent.ts` 不用动。
- **演练时又发现 1 个问题**（1.4）：改完位置后回执的「可见占比」是按旧位置量的，图有一半在屏幕外却报 100% 可见。一并修。
- **批次**：5 批 6 个提交。批 1 地基和仪器，批 2 接线，批 3 目录和手册，批 4 建图尺寸（可以整批砍掉），批 5 文档。
- **演练结果**：类型检查和构建通过；19 套脚本全绿，新增 86 条断言；提示词守卫不用重建基线；dev 页面核对 24 项全过（修复前 7 项）；既有的三个图表探针没有新增失败。
- **没演练到的**：真实模型对话（需要 API Key）和批 5 的文档。

## 1. 对调研结论的核验

### 1.1 逐条结果

| # | 调研的结论 | 我做了什么 | 结果 |
|---|---|---|---|
| 1 | `aiUpdateChartWith` 从头到尾没读过 anchor / width / height | 逐行读 `chartWizard.ts:374–460`；dev 实跑 | ✔ 成立 |
| 2 | 回执 `changed: given` 把传入的键原样回显，是虚报的根源 | `chartWizard.ts:456`；实跑看回执 | ✔ 成立。实跑时回执自己的 `anchor` 还是旧值 F1，`changed` 却列着 `anchor` |
| 3 | `STRUCTURAL_KEYS` 不含这三个键，两个分支都不碰锚点 | `chartWizard.ts:348`、`:420–429`、`:431` | ✔ 成立 |
| 4 | schema 两头都缺：`tasks.ts:70`、`:365` 和 `agent.ts:55` | 读这两处 | ✔ 现状描述对。✘「补 agent.ts」不采纳，见 1.3 第 8 条 |
| 5 | 手动拖拽的写回路径可以直接复用 | 读 `App.tsx:4303–4346`、`ChartOverlay.tsx:390–402` | ✔ 成立。但照抄会漏两件事，见 1.3 第 5、6 条 |
| 6 | 持久化已通（`chartWrite.ts:265–326`） | Node 回环实跑 | ✔ 成立。900×500 存盘是 `8572500 × 4762500` EMU |
| 7 | 图表不进 undo 栈 | grep 四个图表文件和 `App.tsx` 的图表段 | ✔ 成立 |
| 8 | 4857f73 只做了手动拖拽缩放，AI 入口从未接线 | `git show --stat 4857f73`；读 `b7f9760` 的首版 | ✔ 成立。chart-update 在 2026-11-26 诞生时就是 `changed: given` |
| 9 | `aiUpdateChartWith` 的 ctx 依赖全可 mock，Node 可测 | 用 tsx 在 Node 里实际导入 `chartWizard.ts` | ✘ 不成立，模块本身进不了 Node |
| 10 | 改文案要同步重建 `test-regress-assistant.ts` 的守卫基线（`:281–283`、`:295`、`:305`） | 逐条读这几条断言 | ✘ 对象说错，它们不碰「位置和 id 不变」 |
| 11 | 范围是 chart-update | 对照 QA 13 号原文和 `aiCreateChartWith` | △ 漏了 chart-create 的 width / height |

### 1.2 实跑复现

在 `main` @ `31e87ec` 的 dev 构建里，用 `__SHEETPI__.runTask` 照 Win 报告的步骤跑：

| 步骤 | 调用 | 回执 | 模型实际上 |
|---|---|---|---|
| A | `chart-create {range:"A1:D8", width:900, height:340}` | width 605、height 369 | 605×369，默认尺寸。两个参数被悄悄忽略 |
| B | `chart-update {anchor:"A16", width:900, height:500}` | `changed:["anchor","width","height"]`，hint 写「位置和 id 不变」 | 锚点还在 F1、605×369，页面上的图框一个像素没动 |
| C | `chart-update {range:"A1:C8", width:700, height:400}` | `changed:["range","width","height"]` | range 生效（末列 D→C），大小没变 |
| D | `chart-update {anchor:"J1", anchorRow:0, anchorCol:9}` | `changed:["anchor","anchorRow","anchorCol"]` | 没动 |
| E | `chart-update {foo:1, left:10}` | `changed:["foo","left"]`，成功 | 没动。乱写的键也会回成「已改」 |
| F | `chart-list` | 键是 id、title、kind、sheet、range、anchor、onActiveSheet、visiblePercent、visibleInViewport、rendered | 没有 width / height，模型不知道图现在多大 |
| G | `chart-update {title:"对照"}` | `changed:["title"]` | 位置不变（对照组） |

### 1.3 对调研结论的 8 处更正与补充

**1. 单测方案不成立，要先把几何逻辑抽成纯函数。** `src/features/chartWizard.ts:14` 引了 `../univer`，`src/univer.ts:10–11` 又引了 Univer 的 CSS。用 tsx 在 Node 里导入 `chartWizard.ts`，直接报 `Unknown file extension ".css"`。ctx 的四个依赖确实都能 mock，卡住的是模块本身。改法：几何逻辑和「认识哪些参数」放进不依赖引擎的新模块 `src/chartGeometry.ts`，单测测它；接线用源码断言和 dev 页面核对把关。做法和上一批的 `cellRead.ts`、`sortCore.ts` 一样。

**2. 会红的守卫是「AI 提示词中文守卫」，不是 test-regress-assistant。** `test-regress-assistant.ts` 那几条断言守的是「改图表一律先用它」「没给的项沿用原图的设置」「改图表：一律用 task(chart-update)」「不要为了修改而 chart-delete + chart-create」。新文案保留这几句，它们一直是绿的。真正会对文案变红的是 `scripts/test-ai-prompt-guard.ts`：它要求基线里的每个中文片段在源码里逐字还在，调研没提这个守卫。我把拟议文案代进它的判定逻辑模拟过：保留「位置和」「不变」「没给的项沿用原图的设置」这几个片段，`aiManual.ts` 的 250 个片段、`tasks.ts` 的 499 个片段一个不缺，守卫保持 8 项通过，不用跑 `--update-baseline`。反过来随手写成「位置、尺寸也能改」，就缺了「位置和」这一片，会变红。所以附录 F 的文案请逐字用。

**3. 范围补上 chart-create 的 width / height。** QA 13 号的第一句就是「chart-create 传 width / height 被忽略，总是默认尺寸」，复现步骤里有「chart-create 同时传 width=900、height=340」。代码在 `chartWizard.ts:311–312`，大小直接取 `defaultChartSize`，没读参数，目录里也没声明。调研只看了 chart-update。放进批 4，单独一个提交。

**4. anchorRow / anchorCol 必须一起处理。** 建图回执返回 `anchor`、`anchorRow`、`anchorCol` 三个字段（`chartWizard.ts:338–340`），Win 报告里模型就是这么回传的。只接 `anchor`，另外两个键又是没人消费、却被回执列成已改的孤儿，等于把同一个 bug 换个键名留下来。三个键都接，对不上就报错。

**5. 只挪位置，不能把导入的图标成「已编辑」。** `aiUpdateChartWith` 的两个分支都有 `edited: old.source === "imported" ? true : old.edited`（`:428`、`:431`）。导入的图一旦 `edited` 为 true，存盘时会用应用自己的画法重写它的图表 XML（`charts.ts:812–813`），应用不认识的样式就丢了。实跑确认了现状：对导入的图传一个被忽略的 anchor，`edited` 也会变成 true。手动拖拽不碰这个标记（`App.tsx:4319`、`:4343`）。修法：位置大小之外还改了别的，才翻 `edited`。

**6. 导入的两格锚定图要先量出现在多大，再换算。** Excel 导入的图多是「从哪格到哪格」两格锚定，模型里记 `toCol / toRow`、不记宽高（`charts.ts:316–320`），渲染时按跨过的行列算大小（`chartLayout.ts:63–64`）。只写 col / row，大小会跟着起点格变，存盘也对不上。手动拖拽的做法是改按大小记、删掉 `toCol / toRow`（`App.tsx:4314–4317`、`:4339–4341`），前提是先量出当前大小，这要行高列宽，得找到图所在的表。找表要按 sheetId：表改名后模型里的 `sheetName` 可能是旧的。

**7. `changed` 的病根是「回显传入的键」，这轮一并治。** `changed: given` 的意思其实是「你传了哪些键」，不是「哪些键生效了」。只把三个键接上，下次模型传 `x`、`left`、`pos`，还是同样的假成功，步骤 E 就是这个现象。改法不大：回执只列认识的键，不认识的放进 `ignored` 并在 hint 里点名；一个可应用的参数都没有时直接报错，不写模型。这是行为变更，写在 2.2。

**8. `agent.ts` 不用动。** `task` 工具的 `params` 是所有任务共用的自由对象（`agent.ts:51–56`），逐任务的参数只写在目录文案里，模型是从系统提示词里的目录读参数的。要在 JSON Schema 里逐任务声明，得给 `task` 加条件分支，牵动所有任务，还有模型端不认复杂 schema 的风险，收益是零。所以「声明」落在 `tasks.ts` 的中英目录上。

### 1.4 演练中新发现的 1 个问题

**改完位置，回执的可见占比是按旧位置量的。** `aiUpdateChart`（`App.tsx:3378–3382`）调完 `aiUpdateChartWith` 立刻进 `revealChart`，量图框在屏幕里占多少。这时 React 还没提交，图框还在旧位置：旧位置完整可见，就不滚动，回执写「100% 可见」。演练时实测，把图移到 A16 并放大到 900×500，图有一半在屏幕外，回执却是 `visiblePercent: 100`。以前位置从不变，所以没暴露。修法：位置大小真的变了，先等 100 毫秒再量（批 2）。修完后同一场景图框完整落在网格里。

### 1.5 修复前的基线

在 `main` @ `31e87ec` 上跑的结果，修复后的要求是「不新增失败」。

| 检查 | 结果 |
|---|---|
| `scripts/test-*.ts`、`test-*.tsx` 共 19 套 | 全过。`test-chart-wizards` 89，`test-regress-assistant` 216，提示词守卫 8 项，其余见下 |
| 其余 16 套的计数 | companion 105、companion-prefs 35、confirm-undo 61、convert 31、daily 46、feature-toggles 38、i18n 22、i18n-live 7、qa-p1 102、regress-files-summary 112、regressions 121、regress-markdown 47、search 73、sheets-panel 30、voice 167、voice-lang 15 |
| `audit-tools/probes/chart_layout_probe.py` | 95 项通过，0 失败 |
| `audit-tools/probes/chart_size_probe.py` | 17 项通过，0 失败 |
| `audit-tools/probes/ai_tools_probe.py` | 52 项通过，1 失败。失败的是 `write_and_read`：它读选区外的区域，被「允许读取整表默认关闭」挡住。和图表无关，不要去修它 |
| 控制台核对脚本（附录 E） | 24 项里 7 项通过。通过的 7 项是对照组，17 项是这次要修成绿的 |

### 1.6 演练结果

先把批 1 到批 4 的改动打在仓库外的副本上，按第 4 节的顺序走了一遍。再拿这份文档的附录，在另一份干净的 `main` 副本上照着做一遍：得到的 `src/` 和 `scripts/` 与演练版逐字节相同。下面第一张表的数字在两份副本上各量了一次，一致；第二张表是在重放的那一份上，逐个提交量的。

| 检查 | 修复前（main） | 演练（批 1–4） |
|---|---|---|
| `tsc` | 0 错误 | 0 错误 |
| `vite build` | — | 通过 |
| `test-chart-wizards.ts` | 89 | 155（新增 66） |
| `test-regress-assistant.ts` | 216 | 236（新增 20） |
| 提示词守卫 | 8 项通过 | 8 项通过，没有动基线 |
| 其余 16 套脚本 | 全过 | 计数不变 |
| 控制台核对（附录 E） | 7 / 24 | 24 / 24 |
| `chart_layout_probe.py` | 95 / 0 | 95 / 0 |
| `chart_size_probe.py` | 17 / 0 | 17 / 0 |
| `ai_tools_probe.py` | 52 / 1 | 52 / 1（还是那一条） |

每一批做完时的数字，用来判断某一批发有没有带全：

| 做到哪 | `tsc` | `test-chart-wizards` | `test-regress-assistant` | 提示词守卫 | 控制台核对 |
|---|---|---|---|---|---|
| 提交 1 | 0 | 155 | 216 | 8 项通过 | 7 / 24 |
| 提交 2 | 0 | 155 | 216 | 8 项通过 | 9 / 24 |
| 批 2 | 0 | 155 | 226 | 8 项通过 | 23 / 24 |
| 批 3 | 0 | 155 | 233 | 8 项通过 | 23 / 24 |
| 批 4 | 0 | 155 | 236 | 8 项通过 | 24 / 24 |

## 2. 方案

### 2.1 参数语义

| 参数 | 语义 | 规则 |
|---|---|---|
| `anchor` | 图左上角落在哪一格，A1 写法，如 `A16` | 贴那一格的左上角：格内偏移 `offX` / `offY` 清 0。只收一个格子，带工作表名、写成区域、超出这张表的行列范围，都报错 |
| `anchorRow` / `anchorCol` | 同一个位置的 0 基写法 | 和 `anchor` 一起给时必须一致。不带 `anchor` 时两个要一起给 |
| `width` / `height` | 表上像素，即 100% 缩放时的大小 | 和建图回执、存盘的 EMU 是同一口径。四舍五入成整数，夹到最小 240×160。没给的那一维不动 |
| 以上任意一个出现 | 纯几何修改 | 不重画，不调 `buildAiChartModel`。真的变了才置 `anchorMoved`，存盘走 4857f73 已经验证过的那条路 |

三点说明：

- **为什么 anchor 越界要报错。** 应用里新建的工作簿和工作表默认只有 26 列（A–Z）× 1000 或 200 行，实跑确认过。`AA16` 这种格子不存在，图放过去就滚不到，等于图消失了。所以越界直接拒绝，错误里写明这张表有多少列多少行。
- **导入的两格锚定图。** 位置或大小一改，就改按大小记并删掉 `toCol / toRow`，和手动拖动一样。没给的那一维先按它所在的表量出来。宽高都给了就不用量。
- **空操作不算改动。** 要的和现在完全一样（同一格的左上角，也没给大小），就不置 `anchorMoved`。两格锚定的图不会因为模型把原位置又发了一遍，就被改成按大小记。

### 2.2 回执语义

| 字段或情形 | 以前 | 以后 |
|---|---|---|
| `changed` | 传进来的全部键 | 只列生效的键 |
| `ignored` | 没有这个字段 | 传了但 chart-update 不认识的键。没有就不带这个字段，有就在 hint 里点名 |
| `width` / `height` | 没有 | 图现在的表上像素。和 chart-create 的回执、chart-list 用同一套词 |
| `geometryChanged` | 没有 | 位置大小是不是真的变了。App 的包装据此先等图层重画 |
| `hint` | 「位置和 id 不变」 | 「id 不变」，加上如实说明：位置大小改没改、有没有被夹到最小尺寸、哪些参数没生效 |
| 传了参数，但一个都不认识 | 成功，`changed` 里还列着 | 报错，不写模型、不置脏 |
| 只给 `id`，或只给 `sheet` 这种要和别的参数搭配的 | 成功 | 只给 `id` 不变；只给 `sheet` 归到上一行，报错 |

### 2.3 不做什么

- **不动 `agent.ts`。** 理由见 1.3 第 8 条。
- **chart-create 不收 `anchor`。** 建图的位置由应用自动摆放，要避开数据和已有的图。要指定位置，建完再用 chart-update。目录里写明这条两步走的做法。让建图支持指定位置，得绕开避让逻辑，是另一个设计。
- **`anchor` 不收区域**（`A16:H30`）。报错，并告诉模型用 `width` / `height`。
- **几何改动不进 undo 栈。** 和手动拖拽一致，回执也不承诺可撤销。
- **不修类型不符被悄悄忽略的参数。** 比如 `dataLabels: "true"` 会被 `chartWizard.ts:386` 的布尔判断跳过。另记。
- **不把 `yAxis2Title`、`axisTitles`、`aggregateFunc` 补进目录。** 实现认识、目录没写，是文档缺口，不影响功能。另记。
- **不改 `scrolledIntoView` 的口径。** 它表示锚点之前在不在屏幕里，不表示有没有滚动。
- **图的右边超出这张表最后一列时不拦。** 回执的 `visiblePercent` 会如实变低。
- **版本号和发布说明不在本方案里。**

## 3. 批次、改动与验收标准

附录 A 到 F 的代码和文案，就是演练时实际跑过的版本，建议逐字采用。编号里 U 是单测和守卫，V 是 dev 页面核对（用附录 E 的脚本，和断言名的对应见附录 E 开头），P 是既有探针，G 是提示词守卫，M 是 Mac 手动。

### 3.1 批次总表

| 批 | 内容 | 提交 | 出口条件 |
|---|---|---|---|
| 1 地基和仪器 | `src/chartGeometry.ts` 加单测；chart-list 补 width / height | 2 | 本批验收全过；其余脚本计数不变；控制台核对 9 / 24 |
| 2 接线 | `aiUpdateChartWith` 的几何分支和诚实回执；App 包装等图层重画；源码断言 | 1 | 控制台核对 23 / 24，只剩 `create_withSize`；`chart_layout_probe.py` 95 项全过 |
| 3 告诉模型 | 任务目录中英双语、手册 | 1 | 提示词守卫不动基线仍是 8 项；目录断言全过；真实模型对话 M3.1 到 M3.5 |
| 4 建图尺寸 | chart-create 支持 width / height | 1 | 控制台核对 24 / 24；`chart_size_probe.py` 17 项全过 |
| 5 文档 | 三份文档里「位置和 id 不变」的说法 | 1 | 3.6 最后那条 grep 没有结果 |

批 4 可以整批砍掉，前三批不依赖它。批 3 排在批 2 后面，是为了让代码改动和提示词改动各自成一个提交，回滚时互不牵连。

### 3.2 批 1：地基和仪器

**提交 1：`src/chartGeometry.ts` 和单测。** 新文件逐字取附录 A，单测逐字取附录 C。这个文件里有四样东西：

- `applyChartGeometry`：位置大小参数算出新锚点，参数不合法在这里抛错。
- `chartSizePx`、`chartSheetBox`：读出图现在多大，从工作簿门面量出图所在的表。
- `splitChartUpdateKeys` 和参数清单 `CHART_UPDATE_KEYS`：把传进来的参数分成生效的和不认识的。`STRUCTURAL_KEYS` 从 `chartWizard.ts:348` 搬到这里，后面批 2 再删原来那份。
- `chartCreateSize`：批 4 用，先放着。

**提交 2：chart-list 补 width / height。** `App.tsx` 的 `aiListCharts`（`:3386–3417`）每张图多两个键，改法见附录 B-1 里 `aiListCharts` 的那一段。`tasks.ts` 的 chart-list 中英描述（`:62`、`:316`）加上 width / height，文案见附录 F。先做这一步，是因为它是核对批 2 的仪器：模型改尺寸之前要知道现在多大，改完之后才核对得了。

| 编号 | 检查 | 通过条件 |
|---|---|---|
| U1.1 | `pnpm exec tsx scripts/test-chart-wizards.ts` | 155 ok、0 FAIL。原来 89 条，新增 66 条 |
| U1.2 | 「存回文件」两条断言 | 在 A16、900×500 的两张图（一张导入后挪的，一张新建的），drawing 里的 ext 都是 `8572500 x 4762500` EMU |
| U1.3 | `pnpm exec tsc` | 0 错误 |
| V1.1 | 导入的两格锚定图 | chart-list 给出的 width / height 是量出来的 704 × 432，不是 null |
| V1.2 | chart-list 其余的键和默认建图 | 以前就有的十个键一个不少；不传尺寸建的图，chart-list 报的大小和建图回执一致 |
| G1.1 | `pnpm exec tsx scripts/test-ai-prompt-guard.ts` | 8 项通过。chart-list 那一行只是加字 |
| P1.1 | `ai_tools_probe.py chart_visibility` | `listReportsEachChart` 等仍是 true |

### 3.3 批 2：接线

改动在 `src/features/chartWizard.ts` 的 `aiUpdateChartWith`（`:374–460`）和 `src/App.tsx` 的 `aiUpdateChart`（`:3378–3382`），完整 diff 见附录 B。要点：

1. 收集完 `given` 之后，先用 `splitChartUpdateKeys` 分出生效的和不认识的。有参数但一个都不认识，立刻报错。
2. 位置大小交给 `applyChartGeometry`，在任何写入之前调用。参数不合法时整次调用失败，不会只改一半。
3. 结构分支里 `for (const k of given) merged[k] = p[k]`（`:416`）跳过几何键，它们不进重画。
4. 非结构分支的 `edited` 改成 `old.source === "imported" && contentTouched ? true : old.edited`。结构分支不变，重画一定动了内容。
5. 两个分支之后，`geo.changed` 为真才把新锚点写进 `next` 并置 `anchorMoved: true`。
6. 回执加 `width`、`height`、`geometryChanged`、`ignored`，`changed` 换成生效的键，hint 换掉。hint 保留「已原地更新」开头，`chart_layout_probe.py` 有断言查「原地」两个字。
7. `App.tsx` 的包装里，`geometryChanged` 为真先等 100 毫秒再进 `revealChart`（1.4）。
8. `scripts/test-regress-assistant.ts` 加源码断言，逐字取附录 D 的 D0 和 D1。

| 编号 | 检查 | 通过条件 |
|---|---|---|
| U2.1 | `pnpm exec tsx scripts/test-regress-assistant.ts` | 226 ok、0 FAIL。原来 216 条，新增 10 条 |
| V2.1 | `{id, anchor:"A16", width:900, height:500}` | 回执：anchor 是 A16，anchorRow 15，anchorCol 0，width 900，height 500，`changed` 恰好是这三项，没有 `ignored`，`geometryChanged` 为真。模型：col 0、row 15、900×500、offX 和 offY 为 0、`anchorMoved` 为真。页面：图框 900×500（缩放 100% 时） |
| V2.2 | 只给 `{width:700}` | 高不变，格子不动 |
| V2.3 | `{width:100, height:50}` | 夹到 240×160，hint 里有「已按 240 像素放」 |
| V2.4 | 六种不合法的输入 | 都报错，报错后模型的锚点一个字节不变 |
| V2.5 | 不认识的参数 | 只传 `foo`、`left` 时报错并列出键名；`title` 加 `foo` 时 title 生效，`ignored` 是 `["foo"]` |
| V2.6 | `{range:"A1:B8", width:800, height:400}` | 两边都生效 |
| V2.7 | `{anchor:"J1", anchorRow:0, anchorCol:9}` | 模型 col 9、row 0 |
| V2.8 | 回归，只改类型 | 锚点不变，不置 `anchorMoved` |
| V2.9 | 导入的两格锚定图，只给 `anchor:"A20"` | 改按大小记 704×432，`anchorMoved` 为真，`edited` 仍为空。回执的 width / height 是 704 / 432 |
| V2.10 | 导入的图改标题 | `edited` 变 true，行为不变 |
| V2.11 | 回执的可见占比 | 移到 A16 并放大后，任务返回时图框完整落在网格里，`visiblePercent` 是 100。修复前这里空过：图没动 |
| P2.1 | `chart_layout_probe.py` | 95 项全过。原来的 chart_update 段守的就是「不传几何参数时行为不变」 |
| P2.2 | `ai_tools_probe.py` | 52 项通过，只有既有的 `write_and_read` 失败 |

### 3.4 批 3：告诉模型

`src/tasks.ts` 的 chart-update 中英两条（`:70`、`:362–367`）和 `src/aiManual.ts:104`，逐字换成附录 F 的文案。这一步不做的话，目录和手册还在对模型说「位置和 id 不变」，模型会照着旧说法拒绝挪图。`scripts/test-regress-assistant.ts` 加上附录 D 的 D2。

| 编号 | 检查 | 通过条件 |
|---|---|---|
| G3.1 | 提示词守卫 | 8 项通过，没有跑 `--update-baseline`，`audit-tools/.work/i18n/` 下没有改动 |
| U3.1 | test-regress-assistant | 233 ok。中英目录都声明了 anchor / width / height，不再说位置不变，chart-list 写了 width / height，手册同步 |
| U3.2 | `grep -rn "位置和 id 不变" src` | 没有结果 |
| M3.1 到 M3.5 | 真实模型对话 | 见 5.3 |

### 3.5 批 4：建图时的尺寸

`aiCreateChartWith`（`chartWizard.ts:311–312`）的大小改由 `chartCreateSize` 决定：没给就用原来的默认大小，给了就用给的并夹到最小尺寸。后面的避让和摆放都用这个大小，不用再改。参数不合法在建图之前就报错。目录的中英 chart-create（`:52`、`:254–257`）声明 width / height，并写明位置要建完后用 chart-update 挪。代码见附录 B-2 里 `aiCreateChartWith` 的那一段和 import 行，守卫见附录 D 的 D3。

| 编号 | 检查 | 通过条件 |
|---|---|---|
| U4.1 | 单测里 `chartCreateSize` 的 5 条 | 全过，已经算在 U1.1 的 66 条里 |
| U4.2 | test-regress-assistant | 236 ok。中英目录的 chart-create 都声明了 width / height |
| V4.1 | `{range:"A1:C8", kind:"bar", width:900, height:340}` | 建图回执和模型都是 900×340 |
| V4.2 | 不传尺寸建图 | 大小和修复前一样，按可视区域算 |
| P4.1 | `chart_size_probe.py` | 17 项全过 |

### 3.6 批 5：文档

| 文件 | 位置 | 改成 |
|---|---|---|
| `AI能力设计.md` | §42「原地改图」那一条里的「位置和 id 不变」 | 「位置和 id 不变。2026-12-14 起位置和大小也能改，见 §43」 |
| `AI能力设计.md` | 文末新增 §43 | 标题「图表的位置 / 尺寸接口（2026-12-14）」，五六行：根因、参数语义、回执、纯逻辑放在 `src/chartGeometry.ts`、本文 2.3 里的取舍 |
| `待做功能清单.md` | `:93` 图表样式更新那一行 | 「位置和 id 不变，不删除重建」改成「位置和大小也能改（2026-12-14），id 不变，不删除重建」 |
| `docs/DEVELOPMENT.md` | `:263` 智能助手那一行 | 「位置和 id 不变，不删除重建」改成「位置和大小也能改，id 不变，不删除重建」 |
| `进度记录.md` | `:837` | 不改，那是 11-26 的历史记录。要不要为这次修复补条目由协调者定，12-04 之后的条目本来就还没补 |

出口条件是这条 grep 没有输出：`grep -n "位置和 id 不变" AI能力设计.md 待做功能清单.md docs/DEVELOPMENT.md`。

`进度记录.md:837` 是 11-26 的历史记述，保留。调研文档和本方案里引用的旧说法也保留。

## 4. 验证顺序

每一批都按这个顺序走，前一步不过不要做下一步。

1. **先写用例再改。** 批 1 先把附录 C 贴进 `scripts/test-chart-wizards.ts` 跑一遍，确认因为找不到 `../src/chartGeometry` 而失败，再建文件。
2. `pnpm exec tsc`，0 错误。最后再跑一次 `pnpm build`。
3. `pnpm exec tsx scripts/test-chart-wizards.ts`，对照 U1.1。
4. `pnpm exec tsx scripts/test-regress-assistant.ts`，对照 U2.1、U3.1、U4.2。
5. `pnpm exec tsx scripts/test-ai-prompt-guard.ts`，必须是 8 项通过。
6. 其余 16 套 `scripts/test-*.ts`、`test-*.tsx`，计数和 1.5 一样。
7. `pnpm dev`，在页面的控制台里粘贴附录 E，对照各批的 V 编号。
8. 既有探针，对照 P 编号。命令见 5.2。
9. 批 3、批 4 之后各做一次 5.3 的真实模型对话。没有 API Key 就在提交说明里标「待真实模型回归」。
10. 批 4 之后做一次 5.4 的存盘核对和 5.5 的手动回归。

## 5. Mac dev 实测流程

### 5.1 准备

```sh
pnpm dev            # 起在 http://localhost:5188/
```

Chrome 打开页面，新建工作簿，在 A1:C8 填一份带表头的小数据。缩放保持 100%，核对脚本按当前缩放换算，不是 100% 也能跑。

### 5.2 钩子核对（不需要模型）

DevTools 的控制台里整段粘贴附录 E。它会新开一个文档，不动当前打开的表，最后打出一张表和一行汇总。一共 24 项：修复前 7 项通过，提交 2 之后 9 项，批 2 之后 23 项，批 4 之后 24 项全过。每一批该绿哪几项，见附录 E 开头的对应表。

既有探针（dev server 开着；这台机器上用 `/usr/bin/python3`，它带 websocket-client）：

```sh
/usr/bin/python3 audit-tools/probes/chart_layout_probe.py      # 95 项
/usr/bin/python3 audit-tools/probes/chart_size_probe.py        # 17 项，批 4 之后跑
/usr/bin/python3 audit-tools/probes/ai_tools_probe.py          # 52 过 1 败，那一败是既有的
```

### 5.3 真实模型对话（需要 API Key）

对着 5.1 的表建一张图，然后逐条说。每一条都看三样：侧栏「显示工具过程」里的参数和回执、`task(chart-list)` 的结果、图本身。

| 编号 | 对助手说 | 通过条件 |
|---|---|---|
| M3.1 | 把这张图移到 A16，宽 900 高 500 | 调一次 chart-update，参数带 anchor、width、height。回执的 `changed` 是这三项，anchor 是 A16，没有 `ignored`。图在 A16、900×500，助手说移到了 A16 |
| M3.2 | 宽改成 700 | 只有 width 变，高还是 500 |
| M3.3 | 把图放到 AA1 | 工具报错，说这一格超出了这张表的范围。助手如实转告，不说成功 |
| M3.4 | 改成折线图 | 位置和大小不变 |
| M3.5 | 现在图在哪、多大 | chart-list 读到 A16、700×500 |

M3.1 如果模型拆成两次调用（先挪再改大小），也算通过，只要最后位置大小对、每一步的回执如实。

### 5.4 存盘核对

⌘S 或另存为 xlsx，然后：

```sh
unzip -p 文件.xlsx 'xl/drawings/drawing*.xml' | grep -oE '<(\w+:)?ext [^>]*>'
```

要能看到 `cx="8572500" cy="4762500"`，也就是 900×9525 和 500×9525。图框左边落在 A 列，`<col>0</col>`、`<row>15</row>`。重新打开这个文件，图还在 A16、还是 900×500。

grep 里把命名空间前缀写成可有可无，是因为 drawing XML 有两种写法：Excel 存的文件多用默认命名空间，元素是 `<ext …>`；应用自己建的是 `<xdr:ext …>`。只按 `xdr:` 找，从 Excel 文件改出来的那份会找不到。

### 5.5 手动回归

拖一次图、拉一次手柄，确认手动路径没被碰坏，存盘再打开位置大小还在。再打开一个带图表的 Excel 文件，让助手把它挪一格，存盘后用 Excel 或 WPS 打开，图的样式和原来一样。

### 5.6 桌面版

`pnpm tauri dev` 走一遍 5.3 的 M3.1 和 5.4。单实例插件会让给机器上已经运行的正式版，验收前先退出它。

## 6. 回归风险与规避

| 风险 | 说明 | 规避 |
|---|---|---|
| `changed` 的含义变了 | 以前列全部传入的键，以后只列生效的。消费方只有模型，探针和脚本里没有断言 `changed` 的地方 | 不认识的键进 `ignored` 并在 hint 里点名。V2.5 |
| 全是不认识的参数时从成功变成报错 | 模型带着多余键调用时，以前「成功」，现在报错。但有认识的键时照常生效，只有全军覆没才报错 | 报错里列出键名，模型重发即可。V2.5 |
| 导入的图被误标成已编辑 | 存盘时会重写它的图表 XML，样式丢失。现状就有这个问题，实跑确认过 | 只挪位置不翻 `edited`。V2.9、V2.10 |
| 两格锚定图的换算依赖行高列宽 | 找不到图所在的表就量不出大小 | 按 sheetId 找，找不到再按表名。都找不到就报错，不猜。U1 里的「量不到」用例 |
| 回执的可见占比按旧位置量 | 图移到屏幕外却说 100% 可见 | 包装里先等 100 毫秒。V2.11。这个数在演练的机器上够用，慢机器上如果还量到旧位置，调大它 |
| 提示词守卫变红 | 措辞动了基线里的中文片段 | 附录 F 的文案保留「位置和」「不变」等片段。G3.1。红了先改措辞，不要跑 `--update-baseline` |
| 既有探针的 hint 断言 | `chart_layout_probe.py` 查 hint 里有「原地」 | hint 保留「已原地更新」开头。P2.1 |
| 默认建图尺寸被带偏 | 批 4 动了 `aiCreateChartWith` 取大小的那一行 | 不传 width / height 时走的还是 `defaultChartSize`。P4.1 |
| 旧文件和旧会话 | 老的图表模型没有 offX / offY / width，导入图的宽高是小数 | 缺的字段按 0 处理，没给的那一维不动，小数原样保留。不传几何参数时一行都不写 |
| 表的列数有限 | 新表只有 26 列，900 宽的图从 R 列起右边就滚不到 | 锚点越界报错。图身超出不拦，`visiblePercent` 如实变低，记在 2.3 |
| 缩放不是 100% | 用户看着屏幕说「宽 900」，实际落盘的是表上像素 | 和建图回执、EMU 同一口径，目录里写明「100% 缩放时的大小」 |
| 前缀缓存失效一次 | 目录和手册变了，DeepSeek 的前缀缓存在发布后会失效一次 | 已知，不用处理 |
| `ai_tools_probe.py` 的一条失败 | `write_and_read` 在 main 上就是红的 | 不是这次改坏的，不要去修，报告里照实写 |

## 7. 给修复 worker 的说明

- **分支和提交。** 从 `main` 拉分支，按第 3 节分 6 个提交。提交说明沿用仓库的写法：一句话标题，正文写根因和改法，结尾加 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。没验证到的部分在提交说明里写明。
- **附录 A 到 F 逐字用。** 这些代码和文案在副本上演练过，断言里查的源码字符串和代码是对得上的；照着附录做一遍，得到的文件和演练版逐字节相同。改了措辞或变量名，源码断言和提示词守卫会红。附录 B 的两个 diff 可以直接 `git apply`。
- **行号会漂移。** 文中的行号基于 `31e87ec`，从提交 2 开始就会偏移。定位以函数名为准：`aiListCharts`、`aiUpdateChart`、`aiUpdateChartWith`、`aiCreateChartWith`、`revealChart`。
- **先写用例再改。** 顺序见第 4 节。
- **基线。** 19 套脚本在 main 上全绿，`ai_tools_probe.py` 有 1 条既有失败。后一条不是你改坏的，也不要去修。
- **需要真实模型的三项**不在自动化范围内：M3.1、M3.3、5.6。没有 API Key 就标「待真实模型回归」，交给协调者或用户。
- **不要碰的文件。** `src/agent.ts`、`src/agent/toolRunner.ts`、`audit-tools/.work/i18n/` 下的三个基线文件。
- **遇到以下情况停下来问，不要自行决定：**
  - 提示词守卫红了，而且红的不是 `src/tasks.ts` 或 `src/aiManual.ts`。
  - `chart_layout_probe.py` 或 `chart_size_probe.py` 有断言变红，又说不清为什么。
  - 需要动 2.3「不做什么」里列的内容。
  - 觉得需要改 `revealChart` 本身。这次只在包装里加了一行等待。

## 附录 A：`src/chartGeometry.ts`（新文件，逐字可用）

批 1 的提交 1。不 import 任何依赖引擎的模块，所以 `scripts/test-chart-wizards.ts` 能在 Node 里直接测它。
```ts
/**
 * AI 改图表的位置 / 大小（chart-update 的 anchor / width / height，chart-create 的 width / height），以及 chart-update 认识哪些参数。
 * 纯逻辑：不碰表格引擎、不碰文档。行高列宽和表的行列数由调用方从工作簿门面量出来（chartSheetBox），再用 box 传进来。
 * 单独成模块的原因：chartWizard.ts 顶层 import 了 univer（会带进引擎的 CSS 和浏览器依赖），在 Node 里导入不了，
 * 这段要能在 scripts/test-chart-wizards.ts 里直接测。
 */
import type { ChartAnchor } from "./charts";
import { CHART_MIN_H, CHART_MIN_W, chartRect, type SizeOf } from "./chartLayout";
import { colLetter, parseA1Range } from "./cellRef";

/** 改动图表「画什么」的参数（给了其中任何一个就按新参数重画）。aiUpdateChartWith 的结构分支用它判断 */
export const STRUCTURAL_KEYS = ["kind", "range", "categoryCol", "valueCols", "stack", "horizontal", "smooth", "dashed", "area", "secondaryAxis", "aggregate", "grouping"];

/** 管位置 / 大小的参数 */
export const GEOMETRY_KEYS: string[] = ["anchor", "anchorRow", "anchorCol", "width", "height"];
/** 外观参数（给了哪项改哪项） */
const STYLE_KEYS = ["title", "palette", "legend", "dataLabels", "subtitle", "xAxisTitle", "yAxisTitle", "yAxis2Title", "axisTitles", "axisUnit", "axisDecimals", "legendBorder", "seriesNames"];
/** 只有结构分支（按新参数重画）才用得上的两个 */
const STRUCTURAL_ONLY_KEYS = ["sheet", "aggregateFunc"];
/** chart-update 认识的全部参数（不含 id）。任务目录里 chart-update 声明的参数必须都在这里 */
export const CHART_UPDATE_KEYS: string[] = [...STRUCTURAL_KEYS, ...STRUCTURAL_ONLY_KEYS, ...STYLE_KEYS, ...GEOMETRY_KEYS];

/** 传进来的参数分成「会生效的」和「不认识的」。structural = 这次是否按新参数重画（只有那时 sheet / aggregateFunc 才有用） */
export function splitChartUpdateKeys(given: string[], structural: boolean): { applied: string[]; ignored: string[] } {
  const known = new Set<string>(structural ? CHART_UPDATE_KEYS : [...STYLE_KEYS, ...GEOMETRY_KEYS]);
  return { applied: given.filter((k) => known.has(k)), ignored: given.filter((k) => !known.has(k)) };
}

/** 「传了」的口径，和 aiUpdateChartWith 收集 given 的一致 */
const given_ = (v: unknown) => v !== undefined && v !== null && v !== "";

/** width / height 参数 → 整数像素。数字或数字串（可带 px）；不是正数就报错；没给返回 undefined */
export function chartPx(v: unknown, name: "width" | "height"): number | undefined {
  if (!given_(v)) return undefined;
  const n = typeof v === "number" ? v
    : typeof v === "string" && /^\d+(\.\d+)?\s*(px)?$/i.test(v.trim()) ? Number(v.trim().replace(/px/i, ""))
    : NaN;
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name}「${String(v)}」要是正数（像素），如 900`);
  return Math.round(n);
}

/** 夹到图表能缩到的最小尺寸；被夹了就带一句给模型看的说明 */
function atLeast(name: "width" | "height", px: number): { px: number; note: string | null } {
  const min = name === "width" ? CHART_MIN_W : CHART_MIN_H;
  return px < min ? { px: min, note: `${name} 小于最小${name === "width" ? "宽度" : "高度"}，已按 ${min} 像素放。` } : { px, note: null };
}

/** 图所在的表：量行列大小用 sizeOf，maxCol / maxRow 是这张表的列数 / 行数 */
export type ChartSheetBox = { sizeOf: SizeOf; maxCol: number; maxRow: number };

export type GeometryInput = { anchor?: unknown; anchorRow?: unknown; anchorCol?: unknown; width?: unknown; height?: unknown };

/** anchor 参数 → 左上角的格子（0 基）。只收一个格子：带工作表名、写成区域、超出这张表的范围都报错；没给返回 null */
function targetCell(p: GeometryInput, box?: ChartSheetBox): { col: number; row: number } | null {
  let cell: { col: number; row: number } | null = null;
  if (given_(p.anchor)) {
    const raw = String(p.anchor).trim();
    if (raw.includes("!")) throw new Error(`anchor 不能带工作表名（chart-update 不能把图移到别的表）：只给格子，如 A16（收到「${raw}」）`);
    const rg = parseA1Range(raw);
    if (!rg || rg.row < 0) throw new Error(`无法识别 anchor「${raw}」：要一个格子，如 A16`);
    if (rg.rows > 1 || rg.cols > 1) throw new Error(`anchor「${raw}」是一个区域：只给左上角那一格（${colLetter(rg.col)}${rg.row + 1}），大小用 width / height`);
    cell = { col: rg.col, row: rg.row };
  }
  const hasRow = given_(p.anchorRow), hasCol = given_(p.anchorCol);
  if (hasRow || hasCol) {
    // anchorRow / anchorCol 是 anchor 的 0 基写法（建图回执里就这么返回）。不带 anchor 时两个要一起给
    if (!cell && !(hasRow && hasCol)) throw new Error("anchorRow / anchorCol 要一起给（0 基），或者直接给 anchor（如 A16）");
    const num = (k: "anchorRow" | "anchorCol") => {
      const v = p[k], n = typeof v === "number" || (typeof v === "string" && v.trim() !== "") ? Number(v) : NaN;
      if (!Number.isInteger(n) || n < 0) throw new Error(`${k} 要是 0 基的非负整数（收到 ${k}=${String(v)}）`);
      return n;
    };
    const row = hasRow ? num("anchorRow") : cell!.row, col = hasCol ? num("anchorCol") : cell!.col;
    if (cell && (row !== cell.row || col !== cell.col)) throw new Error(`anchor「${String(p.anchor).trim()}」和 anchorRow=${String(p.anchorRow)} / anchorCol=${String(p.anchorCol)} 对不上：只传其中一种`);
    cell = { col, row };
  }
  if (cell && box && (cell.col >= box.maxCol || cell.row >= box.maxRow)) {
    throw new Error(`「${colLetter(cell.col)}${cell.row + 1}」超出了这张表的范围（这张表有 ${box.maxCol} 列、${box.maxRow} 行）：换一个表里的格子`);
  }
  return cell;
}

/** 两个锚点在表上是不是同一块地方（格子、格内偏移、宽高、「到哪格」都相同） */
export function sameChartAnchor(a: ChartAnchor, b: ChartAnchor): boolean {
  const f = (x: ChartAnchor) => [x.col, x.row, x.offX ?? 0, x.offY ?? 0, x.width ?? null, x.height ?? null, x.toCol ?? null, x.toRow ?? null]
    .map((v) => (v == null ? null : Number(v))).join(",");
  return f(a) === f(b);
}

export type ChartGeometryResult = {
  /** 新锚点（不改动入参）；没变时就是原来的对象 */
  anchor: ChartAnchor;
  /** 用到的参数：anchor / anchorRow / anchorCol / width / height */
  applied: string[];
  /** 给模型看的说明（被夹到最小尺寸时） */
  notes: string[];
  /** 和原来比是不是真的变了。没变就不要置 anchorMoved（存盘时不必改写导入图的 drawing） */
  changed: boolean;
};

/**
 * chart-update 的位置 / 大小参数 → 新锚点。
 *  - anchor：图左上角落在哪一格（A1 写法）；格内偏移 offX / offY 清 0（贴那一格的左上角）。没给就留在原来的格子。
 *  - width / height：表上像素（100% 缩放时的大小），四舍五入，夹到最小 240×160；没给的那一维不动。
 *  - 导入的「从哪格到哪格」的图（toCol / toRow）：位置或大小一改就改按大小记（和手动拖动一样），不然大小会随起点格变；
 *    这时没给的那一维要先量出现在的大小（box.sizeOf）。
 * 参数不合法都在这里抛错；调用方要在写模型之前调它。
 */
export function applyChartGeometry(old: ChartAnchor, p: GeometryInput, box?: ChartSheetBox): ChartGeometryResult {
  const cell = targetCell(p, box);
  const width = chartPx(p.width, "width"), height = chartPx(p.height, "height");
  const applied = GEOMETRY_KEYS.filter((k) => given_((p as Record<string, unknown>)[k]));
  // 什么都没变：左上角还在原来那一格的左上角，也没给大小。原样返回——导入的两格锚定图不会因此被改成按大小记（和手动拖动放回原处一样）
  if (width == null && height == null && cell && cell.col === Number(old.col) && cell.row === Number(old.row) && !(old.offX ?? 0) && !(old.offY ?? 0)) {
    return { anchor: old, applied, notes: [], changed: false };
  }
  const a: ChartAnchor = { ...old };
  if (a.toCol != null || a.toRow != null) {
    if (width == null || height == null) {
      if (!box) throw new Error("量不到这张图所在工作表的行列大小，改不了这张图的位置 / 大小");
      const cur = chartRect(old, box.sizeOf);     // 和渲染用的是同一个函数：量出来的就是现在看到的大小
      a.width = cur.width; a.height = cur.height;
    }
    delete a.toCol; delete a.toRow;
  }
  const notes: string[] = [];
  if (width != null) { const r = atLeast("width", width); a.width = r.px; if (r.note) notes.push(r.note); }
  if (height != null) { const r = atLeast("height", height); a.height = r.px; if (r.note) notes.push(r.note); }
  if (cell) { a.col = cell.col; a.row = cell.row; a.offX = 0; a.offY = 0; }
  const changed = !sameChartAnchor(a, old);
  return { anchor: changed ? a : old, applied, notes, changed };
}

/** chart-create 的大小：没给 width / height 用 fallback（按表格可视区域算出来的默认大小）；给了就夹到最小尺寸 */
export function chartCreateSize(p: { width?: unknown; height?: unknown }, fallback: { width: number; height: number }): { width: number; height: number } {
  const width = chartPx(p.width, "width"), height = chartPx(p.height, "height");
  return { width: atLeast("width", width ?? fallback.width).px, height: atLeast("height", height ?? fallback.height).px };
}

/** 图现在的表上大小（整数像素）。导入的「从哪格到哪格」的图没有记大小：给了 box 就按格子量，量不到为 null */
export function chartSizePx(anchor: ChartAnchor | undefined, box?: ChartSheetBox): { width: number | null; height: number | null } {
  const a = (anchor ?? {}) as ChartAnchor;
  if (a.toCol != null || a.toRow != null) {
    if (!box) return { width: null, height: null };
    const r = chartRect(a, box.sizeOf);
    return { width: Math.round(r.width), height: Math.round(r.height) };
  }
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);
  return { width: n(a.width), height: n(a.height) };
}

/**
 * 从工作簿门面量出图所在的那张表：行高列宽、列数行数。按 sheetId 找（表改名后模型里的 sheetName 可能还是旧的）。
 * 找不到、或引擎抛错时返回 undefined：这时不查越界；非要量大小的改动会由 applyChartGeometry 报错。
 */
export function chartSheetBox(wb: any, chart: { sheetId?: string; sheetName?: string }): ChartSheetBox | undefined {
  try {
    const sid = String(chart?.sheetId ?? ""), name = String(chart?.sheetName ?? "");
    const sh = (sid && wb?.getSheetBySheetId?.(sid)) || (name && wb?.getSheetByName?.(name)) || null;
    if (!sh) return undefined;
    return {
      sizeOf: (kind, i) => Number(kind === "row" ? sh.getRowHeight(i) ?? 24 : sh.getColumnWidth(i) ?? 88),
      maxCol: Math.max(1, Number(sh.getMaxColumns?.() ?? 16384)),
      maxRow: Math.max(1, Number(sh.getMaxRows?.() ?? 1048576)),
    };
  } catch { return undefined; }
}
```
## 附录 B：接线改动

### B-1 `src/App.tsx`

三处改动，行号对着 `main` @ `31e87ec`。import 那一行和 `aiListCharts` 那一段属于批 1 的提交 2，`aiUpdateChart` 那一段属于批 2。
```diff
diff --git a/src/App.tsx b/src/App.tsx
--- a/src/App.tsx
+++ b/src/App.tsx
@@ -37,6 +37,7 @@ import { SkillCenter } from "./SkillCenter";
 import { loadSkills, saveSkills, type Skill } from "./skillStore";
 import { ImageOverlay } from "./ImageOverlay";
 import { buildChartModel } from "./charts";
+import { chartSizePx, chartSheetBox } from "./chartGeometry";
 import { IconDatabase, IconRobot, IconHandStop, IconSettings, IconArrowBarUp, IconChevronUp, IconChevronDown, IconSparkles, IconLayoutDashboard, IconMicrophone } from "@tabler/icons-react";
 import { forceUniverRepaint, viewportScrollDebug, getViewportScroll, setViewportScroll } from "./repaint";
 import { IRenderManagerService } from "@univerjs/engine-render";
@@ -3377,11 +3378,14 @@ export default function App() {
   };
   const aiUpdateChart = async (params: any) => {
     const updated = aiUpdateChartWith(chartWizardCtx, params);
+    // 位置 / 大小刚改过：先等图层按新锚点重画。React 还没提交时图框还在旧位置，旧位置正好完整可见就不会滚动，
+    // 回执还会按旧位置报「100% 可见」——实测移到 A16、放大到 900×500 后图有一半在屏幕外，回执却说完整可见
+    if (updated.geometryChanged) await new Promise((r) => setTimeout(r, 100));
     const shown = await revealChart(updated.id, updated.sheet, updated.anchorRow, updated.anchorCol);
     return { ...updated, ...shown, visibleInViewport: (shown.visiblePercent ?? 0) >= 95 };
   };
 
-  /** 给模型看的图表清单：除了 id / 标题 / 类型，还带“在哪张表、锚在哪、现在是否在当前表且落在可视范围内、页面上画出来没有”。
+  /** 给模型看的图表清单：除了 id / 标题 / 类型，还带“在哪张表、锚在哪、多大（表上像素）、现在是否在当前表且落在可视范围内、页面上画出来没有”。
    *  模型据此判断图在不在，不必靠视口截图 */
   const aiListCharts = () => {
     const wb = (getAPI() as any).getActiveWorkbook();
@@ -3394,10 +3398,14 @@ export default function App() {
       const onActive = sheetId ? sheetId === activeId : String(c?.sheetName ?? "") === String(active?.getSheetName?.() ?? "");
       // 可见与否按“图框有多少落在屏幕里”算，和建图时的口径一致（只看锚点会把只露一小截的图也算成可见）
       const pct = onActive ? chartVisiblePercent(c?.id) : 0;
+      // 图现在的表上大小（整数像素）。导入的「从哪格到哪格」的图没有记大小，按它所在表的行列量——
+      // 模型改尺寸之前得知道现在多大，改完之后才核对得了（2026-12 QA 13）
+      const size = chartSizePx(c?.anchor, chartSheetBox(wb, c));
       return {
         id: c.id, title: c.title, kind: c.kind, sheet: c.sheetName,
         range: c.range ? `${colLetter(c.range.startCol)}${c.range.startRow + 1}:${colLetter(c.range.endCol)}${c.range.endRow + 1}` : null,
         anchor: hasPos ? `${colLetter(col)}${row + 1}` : null,
+        width: size.width, height: size.height,
         onActiveSheet: onActive,
         visiblePercent: pct,
         visibleInViewport: (pct ?? 0) >= 95,
```
### B-2 `src/features/chartWizard.ts`

批 2 改的是 `aiUpdateChartWith`。批 4 只动两处：import 行里多一个 `chartCreateSize`，`aiCreateChartWith` 里取大小的那一行。下面是两批都做完之后的 diff，行号同样对着 `main` @ `31e87ec`。
```diff
diff --git a/src/features/chartWizard.ts b/src/features/chartWizard.ts
--- a/src/features/chartWizard.ts
+++ b/src/features/chartWizard.ts
@@ -1,5 +1,6 @@
 import type { Dispatch, RefObject, SetStateAction } from "react";
 import { chartRect, defaultChartSize, findFreeSpot } from "../chartLayout";
+import { GEOMETRY_KEYS, STRUCTURAL_KEYS, applyChartGeometry, chartCreateSize, chartSheetBox, chartSizePx, splitChartUpdateKeys } from "../chartGeometry";
 import { getAPI } from "../univer";
 import { CHART_PALETTES } from "../chartView";
 import { t, tf } from "../i18n";
@@ -309,7 +310,9 @@ export function aiCreateChartWith(ctx: ChartWizardCtx, params: any) {
     model.sheetName = sheet.getSheetName?.() ?? model.sheetName;
     // 图的大小：按表格可视区域和当前缩放算（和界面里新建的图一致），不再写死 720×420
     const view = visibleGridSize();
-    const { width: CHART_W, height: CHART_H } = defaultChartSize(view.width, view.height, sheet.getZoom?.() ?? 1);
+    // 图的大小：没给 width / height 用按可视区域算的默认大小；给了就用给的（表上像素，夹到最小尺寸）。
+    // 以前这两个参数被悄悄忽略，模型传了也总是默认尺寸（2026-12 QA 13）。参数不合法在这里就报错，图还没加进去
+    const { width: CHART_W, height: CHART_H } = chartCreateSize(params, defaultChartSize(view.width, view.height, sheet.getZoom?.() ?? 1));
     // 默认放数据区右侧。右侧剩下的列放不下一张图时（图会超出这张表的列数，往下滚也滚不到头），放到数据区下方
     const colsFor = (start: number) => {
       let n = 0, acc = 0;
@@ -344,11 +347,9 @@ export function aiCreateChartWith(ctx: ChartWizardCtx, params: any) {
     };
   }
 
-/** 改动图表“画什么”的参数（给了其中任何一个就按新参数重画） */
-const STRUCTURAL_KEYS = ["kind", "range", "categoryCol", "valueCols", "stack", "horizontal", "smooth", "dashed", "area", "secondaryAxis", "aggregate", "grouping"];
-
   /**
-   * AI 原地修改图表：类型、数据范围、系列、堆叠、平滑这些都能改，位置和 id 不变。
+   * AI 原地修改图表：类型、数据范围、系列、堆叠、平滑这些都能改，位置和大小也能改（anchor / width / height）；id 不变。
+   * 位置 / 大小的算法在 src/chartGeometry.ts（这个文件顶层 import 了 univer，进不了 Node 测试）。
    * 以前这个任务只能改标题 / 图例 / 配色，模型想改类型或数据只能删除重建（删除还不可撤销、要确认）。
    * 没给的项沿用原图的设置：只改类型时，原来的堆叠 / 平滑 / 配色都还在。
    */
@@ -379,6 +380,19 @@ export function aiUpdateChartWith(ctx: ChartWizardCtx, params: any) {
   if (!old) throw new Error(id ? `找不到图表「${id}」` : "当前没有图表");
   const p = params ?? {};
   const given = Object.keys(p).filter((k) => k !== "id" && p[k] !== undefined && p[k] !== null && p[k] !== "");
+  const structural = given.some((k) => STRUCTURAL_KEYS.includes(k));
+  // 回执只列真正生效的参数，不认识的单独报。以前是把传进来的键原样回显：anchor / width / height 被列成“已改”，
+  // 其实从没人消费，模型以为改了（2026-12 QA 13 的“假成功”）。
+  const { applied, ignored } = splitChartUpdateKeys(given, structural);
+  if (given.length && !applied.length) {
+    throw new Error(`chart-update 没有可应用的参数：${ignored.join("、")} 不是它的参数（可用参数见任务目录；sheet / aggregateFunc 要和 range / aggregate 一起给）`);
+  }
+  // 位置 / 大小：纯几何修改，不重画。参数不合法在这里就报错——下面的写入一行都不会执行。
+  // 图所在的表按 sheetId 找（表改名后模型里的 sheetName 可能还是旧的）：导入的两格锚定图要先量出现在多大
+  const box = chartSheetBox((getAPI() as any)?.getActiveWorkbook?.(), old);
+  const geo = GEOMETRY_KEYS.some((k) => given.includes(k)) ? applyChartGeometry(old.anchor ?? {}, p, box) : null;
+  // 位置 / 大小之外还改了别的（标题、外观、画什么）
+  const contentTouched = applied.some((k) => !GEOMETRY_KEYS.includes(k));
   // 外观：给了哪项改哪项，其余沿用
   const style = { ...(old.style ?? {}) };
   if (p.palette) applyPalette(style, p.palette);
@@ -388,7 +402,7 @@ export function aiUpdateChartWith(ctx: ChartWizardCtx, params: any) {
   applyAxisStyle(style, p);
   let next: any;
   let built: ReturnType<typeof buildAiChartModel> | null = null;
-  if (given.some((k) => STRUCTURAL_KEYS.includes(k))) {
+  if (structural) {
     // 按新参数重画；没给的项从原图带过去
     const r = old.range ?? {};
     const a1 = Number.isFinite(Number(r.startRow)) && Number.isFinite(Number(r.endRow)) && Number.isFinite(Number(r.startCol)) && Number.isFinite(Number(r.endCol))
@@ -413,7 +427,7 @@ export function aiUpdateChartWith(ctx: ChartWizardCtx, params: any) {
     if (old.aggregate && old.aggregateFunc) merged.aggregateFunc = old.aggregateFunc;       // 聚合方式沿用（这次给了 aggregate 就以这次的为准）
     if (keepCols && r.categoriesCol != null) merged.categoryCol = Number(r.categoriesCol) - startCol;
     if (keepCols && Array.isArray(r.valueCols) && r.valueCols.length) merged.valueCols = relCols(r.valueCols);
-    for (const k of given) merged[k] = p[k];
+    for (const k of given) if (!GEOMETRY_KEYS.includes(k)) merged[k] = p[k];     // 位置 / 大小的参数不进重画
     if (!given.includes("grouping") && (given.includes("stack") || pieLike)) delete merged.grouping;
     if (given.includes("aggregate") && !given.includes("aggregateFunc")) delete merged.aggregateFunc;
     built = buildAiChartModel(merged);
@@ -428,8 +442,11 @@ export function aiUpdateChartWith(ctx: ChartWizardCtx, params: any) {
       edited: old.source === "imported" ? true : old.edited,
     };
   } else {
-    next = { ...old, style, ...(p.title ? { title: String(p.title) } : {}), edited: old.source === "imported" ? true : old.edited };
+    // 只挪位置 / 改大小时不算“编辑过”导入的图：edited 一旦是 true，存盘时会用应用自己的画法重写原图表 XML，原图的样式就丢了
+    next = { ...old, style, ...(p.title ? { title: String(p.title) } : {}), edited: old.source === "imported" && contentTouched ? true : old.edited };
   }
+  // 位置 / 大小真的变了才写回模型、才置 anchorMoved（存盘时靠它决定要不要改写导入图的 drawing；和手动拖动一样）
+  if (geo?.changed) next = { ...next, anchor: geo.anchor, anchorMoved: true };
   chartsRef.current[activeKey] = list.map((c) => (c.id === old.id ? next : c));
   setChartVersion((v) => v + 1);
   markUserEdited();
@@ -453,8 +470,15 @@ export function aiUpdateChartWith(ctx: ChartWizardCtx, params: any) {
     anchor: Number.isFinite(Number(a.col)) ? `${colLetter(Number(a.col))}${Number(a.row) + 1}` : null,
     anchorRow: Number.isFinite(Number(a.row)) ? Number(a.row) : 0,   // 0 基，给“切表 + 滚动到图”用
     anchorCol: Number.isFinite(Number(a.col)) ? Number(a.col) : 0,
-    changed: given,
+    // 表上像素（导入的「从哪格到哪格」的图没有记大小，按格子量）。和 chart-create 的回执、chart-list 用同一套词
+    ...chartSizePx(next.anchor, box),
+    changed: applied,   // 只列真正生效的参数
+    geometryChanged: !!geo?.changed,   // 位置 / 大小是不是真的变了（App 的包装据此先等图层重画，再滚动、量可见占比）
+    ...(ignored.length ? { ignored } : {}),   // 传了、但 chart-update 不认识的参数：没有生效
     style: next.style,   // 旧字段，保留给已有的调用方；新的看 state
-    hint: "已原地更新：位置和 id 不变，没有删除重建。还要改就用同一个 id 继续调 task(chart-update)。",
+    hint: "已原地更新：id 不变，没有删除重建。" + (geo?.changed ? "位置 / 大小已改，以返回的 anchor、width、height 为准。" : "")
+      + (geo?.notes ?? []).join("")
+      + (ignored.length ? `这些参数 chart-update 不认识、没有生效：${ignored.join("、")}（可用参数见任务目录）。` : "")
+      + "还要改就用同一个 id 继续调 task(chart-update)。",
   };
 }
```
## 附录 C：`scripts/test-chart-wizards.ts` 新增的单测（逐字可用）

批 1 的提交 1。三步：顶部加 import；两个新函数贴在 `async function main()` 之前；`main()` 里加两行调用。
**import。** 原来的 `import { buildChartModel, detectTitleRow } from "../src/charts";` 这一行要多带一个类型，后面再加两行：
```ts
import { buildChartModel, detectTitleRow, type ChartAnchor } from "../src/charts";
import { applyChartGeometry, chartCreateSize, chartPx, chartSizePx, chartSheetBox, sameChartAnchor, splitChartUpdateKeys, CHART_UPDATE_KEYS, GEOMETRY_KEYS, STRUCTURAL_KEYS } from "../src/chartGeometry";
import JSZip from "jszip";
```
**两个新函数**，贴在 `async function main() {` 之前：
```ts
/**
 * AI 改图的位置 / 大小（2026-12 QA 13）：anchor / width / height 以前被回执列成“已改”，其实从没生效。
 * 纯逻辑在 src/chartGeometry.ts——chartWizard.ts 顶层 import 了 univer（带进引擎的 CSS 和浏览器依赖），进不了 Node，
 * 所以 aiUpdateChartWith 只把参数交给这里的纯函数；接线本身由 scripts/test-regress-assistant.ts 的源码断言和 dev 页面核对把关。
 * 假表：行高 24、列宽 88，26 列 × 1000 行，数字能手算（跨 8 列 × 18 行 = 704×432）。
 */
function testChartGeometry() {
  const J = JSON.stringify;
  const box = { sizeOf: (k: "row" | "col") => (k === "row" ? 24 : 88), maxCol: 26, maxRow: 1000 };
  const throws = (fn: () => any, has: string, msg: string) => {
    try { fn(); assert(false, `${msg}（没有报错）`); }
    catch (e: any) { assert(String(e?.message ?? e).includes(has), `${msg}（实际：${String(e?.message ?? e).slice(0, 70)}）`); }
  };
  // 夹具：应用内建的图（chart-create 的典型结果）、带格内偏移的、导入的两格锚定图（从 E1 到 M19）、导入的单格图
  const created: ChartAnchor = { col: 5, row: 0, width: 605, height: 369, offX: 0, offY: 0, placement: "right" };
  const createdOff: ChartAnchor = { col: 5, row: 0, width: 605, height: 369, offX: 30, offY: 6 };
  const importedTwo: ChartAnchor = { col: 4, row: 0, colOff: 0, rowOff: 0, toCol: 12, toRow: 18, offX: 0, offY: 0 };
  const importedTwoOff: ChartAnchor = { col: 4, row: 0, colOff: 190500, rowOff: 0, toCol: 12, toRow: 18, offX: 20, offY: 0 };
  const importedOne: ChartAnchor = { col: 4, row: 0, colOff: 95250, rowOff: 0, width: 480, height: 300, offX: 10, offY: 0 };
  let r = applyChartGeometry(created, { anchor: "A16", width: 900, height: 500 }, box);
  assert(r.anchor.col === 0 && r.anchor.row === 15 && r.anchor.width === 900 && r.anchor.height === 500 && r.anchor.offX === 0 && r.anchor.offY === 0, `位置：移到 A16、900×500（实际 ${J(r.anchor)}）`);
  assert(J(r.applied) === J(["anchor", "width", "height"]) && r.changed === true && r.notes.length === 0, "位置：applied=[anchor,width,height]，算改动，没有说明");
  assert(created.col === 5 && created.width === 605, "位置：不改动传进来的旧锚点");
  r = applyChartGeometry(createdOff, { anchor: "B3" });
  assert(r.anchor.col === 1 && r.anchor.row === 2 && r.anchor.offX === 0 && r.anchor.offY === 0 && r.anchor.width === 605 && r.anchor.height === 369, "位置：只给 anchor：换格子、格内偏移清 0、宽高不动");
  assert(J(r.applied) === J(["anchor"]), "位置：只给 anchor 时 applied=[anchor]");
  r = applyChartGeometry(created, { width: 100, height: 50 });
  assert(r.anchor.width === CHART_MIN_W && r.anchor.height === CHART_MIN_H && r.anchor.col === 5 && r.anchor.row === 0, "位置：100×50 夹到 240×160，格子不动");
  assert(J(r.notes) === J(["width 小于最小宽度，已按 240 像素放。", "height 小于最小高度，已按 160 像素放。"]), "位置：被夹了要给模型一句说明");
  r = applyChartGeometry(created, { width: 900 });
  assert(r.anchor.width === 900 && r.anchor.height === 369, "位置：只给 width，height 沿用");
  r = applyChartGeometry(created, { width: "900px", height: "500" });
  assert(r.anchor.width === 900 && r.anchor.height === 500, "位置：数字串（可带 px）也认");
  r = applyChartGeometry(created, { anchor: "a16" });
  assert(r.anchor.col === 0 && r.anchor.row === 15, "位置：小写 a16 也认");

  // 导入的「从哪格到哪格」的图：位置或大小一改，就改按大小记（和手动拖动一样），不然大小会随起点格变
  r = applyChartGeometry(importedTwo, { anchor: "A16" }, box);
  assert(r.anchor.col === 0 && r.anchor.row === 15 && r.anchor.offX === 0 && r.anchor.width === 704 && r.anchor.height === 432 && r.anchor.toCol === undefined && r.anchor.toRow === undefined, `位置：两格锚定的图只挪：改按大小记 704×432（实际 ${J(r.anchor)}）`);
  r = applyChartGeometry(importedTwo, { width: 900, height: 500 });
  assert(r.anchor.width === 900 && r.anchor.height === 500 && r.anchor.toCol === undefined && r.anchor.col === 4, "位置：两格图宽高都给了：不用量当前大小，格子不动");
  throws(() => applyChartGeometry(importedTwo, { width: 900 }), "量不到", "位置：两格图只给宽、又量不到行列大小：报错");
  r = applyChartGeometry(importedTwo, { width: 900 }, box);
  assert(r.anchor.width === 900 && r.anchor.height === 432 && r.anchor.toCol === undefined, "位置：两格图只给宽：高取量出来的 432");
  r = applyChartGeometry(importedOne, { width: 900, height: 500 }, box);
  assert(r.anchor.col === 4 && r.anchor.row === 0 && r.anchor.offX === 10 && r.anchor.offY === 0 && r.anchor.width === 900 && r.anchor.height === 500, "位置：单格的导入图只改大小：位置和格内偏移不动");

  // anchorRow / anchorCol：anchor 的 0 基写法（建图回执里就这么返回，真实模型会照着回传）
  r = applyChartGeometry(created, { anchorRow: 15, anchorCol: 0 });
  assert(r.anchor.col === 0 && r.anchor.row === 15 && J(r.applied) === J(["anchorRow", "anchorCol"]), "位置：anchorRow / anchorCol（0 基）等同 anchor");
  r = applyChartGeometry(created, { anchor: "A16", anchorRow: 15, anchorCol: 0 });
  assert(r.anchor.col === 0 && r.anchor.row === 15 && J(r.applied) === J(["anchor", "anchorRow", "anchorCol"]), "位置：两种写法一致时都算生效");
  throws(() => applyChartGeometry(created, { anchor: "A16", anchorRow: 3, anchorCol: 0 }), "对不上", "位置：两种写法对不上：报错");
  throws(() => applyChartGeometry(created, { anchorRow: 15 }), "要一起给", "位置：只给 anchorRow：报错");
  throws(() => applyChartGeometry(created, { anchorRow: -1, anchorCol: 0 }), "非负整数", "位置：anchorRow=-1：报错");
  throws(() => applyChartGeometry(created, { anchorRow: 1.5, anchorCol: 0 }), "非负整数", "位置：anchorRow=1.5：报错");

  // 不合法的值：都报错，不悄悄按别的值放
  throws(() => applyChartGeometry(created, { anchor: 16 }), "无法识别", "位置：anchor 是数字：报错");
  throws(() => applyChartGeometry(created, { anchor: "A16:H30" }), "是一个区域", "位置：anchor 是区域：报错");
  throws(() => applyChartGeometry(created, { anchor: "Sheet2!A16" }), "不能带工作表名", "位置：anchor 带工作表名：报错");
  throws(() => applyChartGeometry(created, { anchor: "A0" }), "无法识别", "位置：anchor=A0：报错");
  for (const bad of ["abc", 0, -5, NaN, Infinity, true]) throws(() => applyChartGeometry(created, { width: bad as any }), "要是正数", `位置：width=${String(bad)}：报错`);
  throws(() => applyChartGeometry(created, { anchor: "AA16" }, box), "超出了这张表的范围", "位置：超出这张表的列数（新表默认只有 A–Z 26 列）：报错");
  r = applyChartGeometry(created, { anchor: "Z1000" }, box);
  assert(r.anchor.col === 25 && r.anchor.row === 999, "位置：表内最后一格 Z1000 可以");
  r = applyChartGeometry(created, { anchor: "AA16" });
  assert(r.anchor.col === 26, "位置：没给表的行列数时不查越界（由调用方决定要不要查）");
  const frozen = J(importedTwo);
  try { applyChartGeometry(importedTwo, { anchor: "A16", width: -1 }, box); } catch { /* 预期报错 */ }
  assert(J(importedTwo) === frozen, "位置：参数不合法时不改动旧锚点");

  // 空操作：要的和现在完全一样，就不算改动（不置 anchorMoved，两格锚定的图也不会被改成按大小记）
  r = applyChartGeometry({ ...created, col: 0, row: 15, width: 900, height: 500 }, { anchor: "A16", width: 900, height: 500 });
  assert(r.changed === false && r.anchor.col === 0, "位置：建的图要的和现在一样：不算改动");
  r = applyChartGeometry(importedTwo, { anchor: "E1" }, box);
  assert(r.changed === false && r.anchor === importedTwo && r.anchor.toCol === 12, "位置：两格图放回原格（本来就没有格内偏移）：什么都不变");
  r = applyChartGeometry(importedTwoOff, { anchor: "E1" }, box);
  assert(r.changed === true && r.anchor.offX === 0 && r.anchor.toCol === undefined && r.anchor.width === 704, "位置：两格图原来有格内偏移，放回格子左上角：算改动");
  r = applyChartGeometry(importedTwo, { width: 704, height: 432 }, box);
  assert(r.changed === true && r.anchor.toCol === undefined, "位置：两格图明确给了大小（哪怕等于现在的大小）：转按大小记");
  r = applyChartGeometry({ ...createdOff, col: 1, row: 2 }, { anchor: "B3" });
  assert(r.changed === true && r.anchor.offX === 0 && r.anchor.offY === 0, "位置：原来有格内偏移，放回格子左上角：算改动");
  r = applyChartGeometry(created, {});
  assert(r.changed === false && r.applied.length === 0 && r.anchor === created, "位置：什么都没给：原样返回");
  r = applyChartGeometry(created, { anchor: "", width: null, height: undefined });
  assert(r.changed === false && r.applied.length === 0, "位置：空串 / null / undefined 算没给（和收集 given 的口径一致）");
  assert(sameChartAnchor(created, { ...created }) && !sameChartAnchor(created, createdOff) && !sameChartAnchor(importedTwo, { col: 4, row: 0, width: 704, height: 432 }), "位置：sameChartAnchor 比格子、偏移、宽高、「到哪格」");

  // 回执只列生效的参数
  let s = splitChartUpdateKeys(["range", "width", "height", "foo"], true);
  assert(J(s) === J({ applied: ["range", "width", "height"], ignored: ["foo"] }), "参数清单：结构分支 + 几何，不认识的 foo 分出去");
  s = splitChartUpdateKeys(["sheet", "title", "bar"], false);
  assert(J(s) === J({ applied: ["title"], ignored: ["sheet", "bar"] }), "参数清单：不重画时 sheet 用不上");
  s = splitChartUpdateKeys(["sheet", "range", "aggregateFunc"], true);
  assert(J(s) === J({ applied: ["sheet", "range", "aggregateFunc"], ignored: [] }), "参数清单：重画时 sheet / aggregateFunc 生效");
  s = splitChartUpdateKeys(["foo", "left"], false);
  assert(s.applied.length === 0 && J(s.ignored) === J(["foo", "left"]), "参数清单：全不认识");
  assert(J(CHART_UPDATE_KEYS) === J(["kind", "range", "categoryCol", "valueCols", "stack", "horizontal", "smooth", "dashed", "area", "secondaryAxis", "aggregate", "grouping", "sheet", "aggregateFunc", "title", "palette", "legend", "dataLabels", "subtitle", "xAxisTitle", "yAxisTitle", "yAxis2Title", "axisTitles", "axisUnit", "axisDecimals", "legendBorder", "seriesNames", "anchor", "anchorRow", "anchorCol", "width", "height"]), "参数清单：chart-update 认识的 33 个参数（多一个少一个都要在这里和任务目录两边一起改）");
  assert(GEOMETRY_KEYS.length === 5 && STRUCTURAL_KEYS.length === 12, "参数清单：几何 5 个、结构 12 个");

  // 像素解析、建图尺寸
  assert(chartPx(undefined, "width") === undefined && chartPx(null, "width") === undefined && chartPx("", "width") === undefined, "像素：没给 → undefined");
  assert(chartPx(900.4, "width") === 900 && chartPx("900.6", "width") === 901, "像素：四舍五入成整数");
  let c = chartCreateSize({ width: 900, height: 340 }, { width: 605, height: 369 });
  assert(c.width === 900 && c.height === 340, "建图尺寸：给了就用给的");
  c = chartCreateSize({ width: 900 }, { width: 605, height: 369 });
  assert(c.width === 900 && c.height === 369, "建图尺寸：只给 width，height 用默认");
  c = chartCreateSize({}, { width: 605, height: 369 });
  assert(c.width === 605 && c.height === 369, "建图尺寸：都不给就是默认大小（以前的行为）");
  c = chartCreateSize({ width: 100, height: 50 }, { width: 605, height: 369 });
  assert(c.width === 240 && c.height === 160, "建图尺寸：夹到 240×160");
  throws(() => chartCreateSize({ width: -1 }, { width: 605, height: 369 }), "要是正数", "建图尺寸：负数报错");

  // 图现在的表上大小；从工作簿门面量出图所在的表
  assert(J(chartSizePx(created)) === J({ width: 605, height: 369 }) && J(chartSizePx(undefined)) === J({ width: null, height: null }), "大小回显：按大小记的图直接读；没有锚点为 null");
  assert(J(chartSizePx(importedTwo)) === J({ width: null, height: null }) && J(chartSizePx(importedTwo, box)) === J({ width: 704, height: 432 }), "大小回显：两格图量不到为 null，有表就按格子量出 704×432");
  const fakeWb: any = {
    getSheetBySheetId: (id: string) => (id === "s1" ? { getRowHeight: () => 24, getColumnWidth: (i: number) => (i < 2 ? 120 : 88), getMaxColumns: () => 26, getMaxRows: () => 1000 } : null),
    getSheetByName: (name: string) => (name === "旧名" ? { getRowHeight: () => 24, getColumnWidth: () => 88, getMaxColumns: () => 12, getMaxRows: () => 200 } : null),
  };
  const bx = chartSheetBox(fakeWb, { sheetId: "s1" });
  assert(!!bx && bx.maxCol === 26 && bx.maxRow === 1000 && bx.sizeOf("row", 3) === 24 && bx.sizeOf("col", 0) === 120 && bx.sizeOf("col", 5) === 88, "量表：按 sheetId 找到表，量出行高列宽和行列数");
  const byName = chartSheetBox(fakeWb, { sheetName: "旧名" });
  assert(!!byName && byName.maxCol === 12 && byName.maxRow === 200, "量表：老记录没有 sheetId 时按表名找");
  assert(chartSheetBox(fakeWb, { sheetId: "nope" }) === undefined && chartSheetBox(null, { sheetId: "s1" }) === undefined, "量表：找不到表、没有工作簿 → undefined");
  assert(chartSheetBox({ getSheetBySheetId: () => { throw new Error("boom"); } }, { sheetId: "s1" }) === undefined, "量表：引擎抛错 → undefined");
}
/** 改过位置 / 大小的图存回 xlsx：drawing 里的 ext 就是新的像素大小 × 9525（EMU）；没动的图原样；重新打开读得回来 */
async function testChartGeometryRoundTrip() {
  const bytes = readFileSync(new URL("fixtures/charts.xlsx", import.meta.url));
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const anchorsOf = async (b: ArrayBuffer) => {
    const xml = (await (await JSZip.loadAsync(b)).file("xl/drawings/drawing1.xml")?.async("string")) ?? "";
    // drawing XML 有两种写法：Excel 存的多用默认命名空间（<oneCellAnchor>、<ext …>），应用自己建的是带 xdr: 前缀的。前缀可有可无
    return [...xml.matchAll(/<(?:\w+:)?(oneCellAnchor|twoCellAnchor)>[\s\S]*?<\/(?:\w+:)?\1>/g)].map((m) => ({
      col: m[0].match(/<(?:\w+:)?col>(\d+)<\/(?:\w+:)?col>/)?.[1], row: m[0].match(/<(?:\w+:)?row>(\d+)<\/(?:\w+:)?row>/)?.[1],
      ext: m[0].match(/<(?:\w+:)?ext cx="(\d+)" cy="(\d+)"/)?.slice(1).join("x") ?? null,
    }));
  };
  const snap: any = await xlsxToSnapshot(buf);
  const imported = snap.__charts[0];
  const before = await anchorsOf(buf);
  // 导入的图：AI 挪到 A16、放大到 900×500。和修复后的 aiUpdateChartWith 写模型的方式一样——换锚点、置 anchorMoved，不碰 edited
  imported.anchor = applyChartGeometry(imported.anchor, { anchor: "A16", width: 900, height: 500 }, { sizeOf: () => 24, maxCol: 26, maxRow: 1000 }).anchor;
  imported.anchorMoved = true;
  // 应用内建的图：锚在 A16、900×500
  snap.__charts.push({
    id: "created-a16", sheetId: imported.sheetId, sheetName: imported.sheetName, title: "建图后挪到 A16", kind: "bar", horizontal: false, grouping: "clustered",
    series: [{ name: "收入", categories: ["1月", "2月"], values: [100, 120], type: "bar" }],
    anchor: { col: 0, row: 15, width: 900, height: 500 }, source: "created",
    range: { startRow: 0, startCol: 0, endRow: 2, endCol: 1, headerRow: true, headerCol: true, dataStartRow: 1, dataStartCol: 1, categoriesCol: 0, valueCols: [1] },
  });
  const out = await snapshotToXlsx(snap);
  const after = await anchorsOf(out);
  const want = `${900 * 9525}x${500 * 9525}`;     // 1 像素 = 9525 EMU
  const atA16 = after.filter((a) => a.col === "0" && a.row === "15");
  assert(atA16.length === 2 && atA16.every((a) => a.ext === want), `存回文件：在 A16、900×500 的两张图（一张导入后挪的、一张新建的）ext 都是 ${want} EMU（实际 ${JSON.stringify(atA16)}）`);
  assert(after.length === before.length + 1 && JSON.stringify(after.slice(1, before.length)) === JSON.stringify(before.slice(1)), `存回文件：没动的导入图锚点原样，新建的那张追加在最后（改前 ${JSON.stringify(before)}，改后 ${JSON.stringify(after)}）`);
  const back: any = await xlsxToSnapshot(out);
  const a1 = back.__charts?.find((c: any) => c.title === imported.title)?.anchor ?? {};
  const a2 = back.__charts?.find((c: any) => c.title === "建图后挪到 A16")?.anchor ?? {};
  assert(a1.col === 0 && a1.row === 15 && a1.width === 900 && a1.height === 500, `存回再打开：导入后挪的图在 A16、900×500（实际 ${JSON.stringify(a1)}）`);
  assert(a2.col === 0 && a2.row === 15 && a2.width === 900 && a2.height === 500, `存回再打开：新建的图在 A16、900×500（实际 ${JSON.stringify(a2)}）`);
}
```
**`main()` 里加两行调用。** 改完之后是：
```ts
async function main() {
  testDetectTitleRow();
  testBuildChartModelTitleRow();
  testComboLabelLayout();
  testChartLayout();
  testDefaultChartSize();
  testResizeRect();
  testPatchResizedAnchor();
  testChartGeometry();                       // 新增
  testAggregateFuncs();
  testWarmPalette();
  await testChartAnchorRoundTrip();
  await testChartGeometryRoundTrip();        // 新增
  console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
  if (fail) process.exit(1);
}
main();
```
## 附录 D：`scripts/test-regress-assistant.ts` 新增的守卫（逐字可用）

一共四块。D0 是文件顶部的一行 import。D1、D2、D3 是函数体里的内容，依次贴在 `testChartTools()` 的最后一条断言之后、函数的右花括号之前；那条断言的文案是「手册：改图表不删除重建」。

**D0，批 2，文件顶部的 import。** 加在 `import { inferResizeTarget } from "../src/cellRef";` 的后面：
```ts
import { CHART_UPDATE_KEYS } from "../src/chartGeometry";
```
**D1，批 2：**
```ts
  // 位置 / 大小（2026-12 QA 13）：chart-update 以前把 anchor / width / height 回成“已改”，其实从没生效。
  // 纯逻辑在 src/chartGeometry.ts，单测在 scripts/test-chart-wizards.ts；这里守接线和任务目录。
  const geo = src("../src/chartGeometry.ts");
  assert(geo.includes("export function applyChartGeometry(") && geo.includes("export function chartSheetBox("), "图表位置：位置 / 大小的算法在不依赖引擎的 src/chartGeometry.ts 里");
  assert(wizard.includes('from "../chartGeometry"') && wizard.includes("applyChartGeometry(old.anchor ?? {}, p, box)"), "图表位置：aiUpdateChartWith 把位置 / 大小交给 applyChartGeometry");
  assert(wizard.includes("splitChartUpdateKeys(given, structural)") && wizard.includes("changed: applied,") && !wizard.includes("changed: given,"), "图表位置：回执的 changed 只列真正生效的参数，不再回显传进来的键");
  assert(wizard.includes('edited: old.source === "imported" && contentTouched ? true : old.edited'), "图表位置：只挪位置 / 改大小不把导入的图标成已编辑（否则存盘会重写它的图表 XML）");
  assert(wizard.includes("if (geo?.changed) next = { ...next, anchor: geo.anchor, anchorMoved: true };"), "图表位置：位置 / 大小真的变了才置 anchorMoved");
  assert(wizard.includes("if (!GEOMETRY_KEYS.includes(k)) merged[k] = p[k];"), "图表位置：位置 / 大小的参数不塞进重画");
  assert(!wizard.includes("位置和 id 不变"), "图表位置：源码里不再写“位置和 id 不变”");
  assert(wizard.includes("geometryChanged: !!geo?.changed,") && app.includes("if (updated.geometryChanged) await"), "图表位置：改完位置 / 大小，App 先等图层重画再滚动、量可见占比（否则按旧位置报可见）");
  // 任务目录里 chart-update 声明的每个参数，实现都必须认识（再出现“声明了却不生效”这里会红）。
  // 括号里是解释，不算声明；认识但没写进目录的只有 anchorRow / anchorCol 这类别名，允许
  const taskLine = (id: string, lang?: string) => (taskCatalog(lang).split("\n").find((l) => l.startsWith(lang ? `- ${id} (` : `- ${id}（`)) ?? "").replace(/[（(][^）)]*[）)]/g, " ");
  const catalogParams = (id: string, lang?: string) => [...new Set((taskLine(id, lang).match(lang ? /Params: (.*?) e\.g\. / : /参数：(.*?) 例：/)?.[1] ?? "").match(/[A-Za-z][A-Za-z0-9]*/g) ?? [])];
  for (const lang of [undefined, "en-US"] as const) {
    const declared = catalogParams("chart-update", lang), unknown = declared.filter((k) => k !== "id" && !CHART_UPDATE_KEYS.includes(k));   // id 是找图用的，不算改动
    assert(declared.length > 10 && unknown.length === 0, `图表位置：${lang ?? "zh-CN"} 目录里 chart-update 声明的参数实现都认识（不认识的：${unknown.join("、") || "无"}）`);
  }
```
**D2，批 3。** 贴在 D1 后面，中间空一行：
```ts
  // 目录和手册说清楚位置大小能改（批 3）
  for (const lang of [undefined, "en-US"] as const) {
    const name = lang ?? "zh-CN";
    assert(["anchor", "width", "height"].every((k) => catalogParams("chart-update", lang).includes(k)), `图表位置：${name} 目录里 chart-update 声明了 anchor / width / height`);
    assert(!taskLine("chart-update", lang).includes(lang ? "same position" : "位置和 id 不变"), `图表位置：${name} 目录里 chart-update 不再说位置不变`);
    assert(["width", "height"].every((k) => taskLine("chart-list", lang).includes(k)), `图表位置：${name} 目录里 chart-list 写了 width / height`);
  }
  assert(manual.includes("位置和大小也能改") && !manual.includes("位置和 id 不变"), "图表位置：手册说位置和大小也能改");
```
**D3，批 4。** 贴在 D2 后面，中间空一行：
```ts
  // 建图时的尺寸：width / height 以前被悄悄忽略
  assert(wizard.includes("chartCreateSize(params, defaultChartSize("), "图表尺寸：chart-create 用 chartCreateSize 取 width / height（没给才是默认大小）");
  for (const lang of [undefined, "en-US"] as const) {
    assert(["width", "height"].every((k) => catalogParams("chart-create", lang).includes(k)), `图表尺寸：${lang ?? "zh-CN"} 目录里 chart-create 声明了 width / height`);
  }
```
## 附录 E：dev 控制台核对脚本

`pnpm dev` 之后，在页面的 DevTools 控制台里整段粘贴执行。它用 `window.__SHEETPI__` 钩子，新开一个文档，不动当前打开的表。结果是一张表，共 24 项，每个布尔值是一条断言，以 `_` 开头的是原始数据。

| 什么时候跑 | 通过 / 失败 | 说明 |
|---|---|---|
| 修复前（main） | 7 / 24 | 通过的是对照组：`createDefault_unchanged`、`kindOnly_keepsGeometry`、`imported_sizeWasRendered`、`imported_titleMarksEdited`、`list_keepsOtherKeys`，以及空过的 `move_notRepainted`、`move_fullyInView`。后两项空过，是因为图根本没动，既没重画也没出屏 |
| 批 1 的提交 1 之后 | 7 / 24 | 这一步只加了纯函数和单测，页面行为不变 |
| 批 1 的提交 2 之后 | 9 / 24 | 多了 `list_matchesCreateReceipt`、`list_importedTwoCellSize` |
| 批 2 之后 | 23 / 24 | 只剩 `create_withSize` |
| 批 3 之后 | 23 / 24 | 这一步改的是目录和手册，钩子核对不直接走模型，所以数字不变 |
| 批 4 之后 | 24 / 24 | 全过 |

第 3 节的 V 编号和脚本里断言名的对应：

| V 编号 | 脚本里的断言名 |
|---|---|
| V1.1 | `list_importedTwoCellSize` |
| V1.2 | `list_keepsOtherKeys`、`list_matchesCreateReceipt` |
| V2.1 | `move_receipt`、`move_model`、`move_onScreen`、`move_notRepainted`、`move_hintHonest`、`list_reportsSize` |
| V2.2 到 V2.8 | 依次是 `widthOnly`、`clampMin`、`badValues_refused`、`unknownOnly_refused` 加 `unknownWithValid`、`rangeWithSize`、`anchorRowCol`、`kindOnly_keepsGeometry` |
| V2.9 | `imported_move_convertsToSize`、`imported_move_notEdited` |
| V2.10 | `imported_titleMarksEdited` |
| V2.11 | `move_fullyInView` |
| V4.1 | `create_withSize` |
| V4.2 | `createDefault_unchanged` |

```js
(async () => {
  // 图表位置 / 尺寸核对（dev 构建的控制台里整段粘贴执行）。新开一个文档，不动当前打开的表。
  // 结果里每个布尔值都是断言（true = 通过）；以 _ 开头的是原始数据。
  const S = window.__SHEETPI__;
  if (!S?.runTask) return { PROBE_ERROR: "没有 __SHEETPI__ 钩子：要用 dev 构建（pnpm dev）" };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const C = (v) => (typeof v === "number" ? { v, t: 2 } : { v, t: 1 });
  const tryIt = (p) => Promise.resolve().then(() => p()).then((r) => ({ ok: true, r }), (e) => ({ ok: false, e: String(e?.message ?? e) }));
  const J = JSON.stringify;
  const cells = {};
  const put = (r, c, v) => { (cells[r] = cells[r] || {})[c] = C(v); };
  ["月份", "销售额", "利润"].forEach((h, c) => put(0, c, h));
  for (let r = 1; r <= 7; r++) { put(r, 0, r + "月"); put(r, 1, 50 + r * 7); put(r, 2, 5 + r * 2); }
  const mk = (name) => ({ id: "p" + Math.random().toString(36).slice(2, 8), name, sheetOrder: ["s1"], styles: {},
    sheets: { s1: { id: "s1", name: "数据", rowCount: 1000, columnCount: 26, cellData: JSON.parse(JSON.stringify(cells)), freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 } } } });
  await S.loadSnapshot(mk("位置尺寸核对"), "位置尺寸核对.xlsx", null);
  await sleep(900);
  // 图框在屏幕上的大小 = 表上像素 × 缩放。不改你的缩放，按当前缩放换算
  const z = Number(S.api.getActiveWorkbook().getActiveSheet().getZoom?.() ?? 1) || 1;
  const models = async () => (await S.getSnapshot()).__charts;
  const byId = async (id) => (await models()).find((c) => c.id === id);
  const rect = (id) => { const r = document.querySelector(`.chart-box[data-chart-id="${id}"]`)?.getBoundingClientRect(); return r ? { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) } : null; };
  const grid = () => { const g = document.querySelector("#univer-container").getBoundingClientRect(); return { l: Math.round(g.left), t: Math.round(g.top), r: Math.round(g.right), b: Math.round(g.bottom) }; };
  const listEntry = async (id) => ((await S.runTask("chart-list", {})).charts ?? []).find((c) => c.id === id);
  const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;
  const out = {}; const raw = {};

  // ---- 0 对照：不传尺寸建图，大小还是按可视区域自动定 ----
  const c0 = await S.runTask("chart-create", { range: "A1:C8", kind: "bar", title: "对照" });
  await sleep(800);
  const m0 = await byId(c0.id);
  const r0 = rect(c0.id);
  out.createDefault_unchanged = c0.width === m0.anchor.width && c0.height === m0.anchor.height && m0.anchor.width > 0 && near(r0.w, m0.anchor.width * z) && near(r0.h, m0.anchor.height * z);
  raw._zoom = z;
  raw._default = { receipt: [c0.anchor, c0.width, c0.height], rect: r0 };
  // chart-list 报的大小和建图回执一致；以前就有的键一个不少
  const e0 = await listEntry(c0.id);
  out.list_matchesCreateReceipt = !!e0 && e0.anchor === c0.anchor && e0.width === c0.width && e0.height === c0.height;
  out.list_keepsOtherKeys = !!e0 && ["id", "title", "kind", "sheet", "range", "anchor", "onActiveSheet", "visiblePercent", "visibleInViewport", "rendered"].every((k) => k in e0);
  raw._list0 = e0;

  // ---- 1 主用例：移到 A16，宽 900 高 500 ----
  const u1 = await S.runTask("chart-update", { id: c0.id, anchor: "A16", width: 900, height: 500 });
  await sleep(900);
  const m1 = await byId(c0.id), r1 = rect(c0.id);
  out.move_receipt = u1.anchor === "A16" && u1.anchorRow === 15 && u1.anchorCol === 0 && u1.width === 900 && u1.height === 500 && J(u1.changed) === J(["anchor", "width", "height"]) && u1.ignored === undefined;
  out.move_model = m1.anchor.col === 0 && m1.anchor.row === 15 && m1.anchor.width === 900 && m1.anchor.height === 500 && (m1.anchor.offX ?? 0) === 0 && (m1.anchor.offY ?? 0) === 0 && m1.anchorMoved === true;
  out.move_onScreen = !!r1 && near(r1.w, 900 * z, 3) && near(r1.h, 500 * z, 3);
  const g1 = grid();
  out.move_fullyInView = !!r1 && r1.t >= g1.t - 1 && r1.b <= g1.b + 1 && r1.l >= g1.l - 1 && r1.r <= g1.r + 1;
  out.move_notRepainted = m1.kind === "bar" && J(m1.series.map((s) => s.name)) === J(m0.series.map((s) => s.name)) && m1.title === "对照";
  out.move_hintHonest = String(u1.hint).includes("原地") && !String(u1.hint).includes("位置和 id 不变");
  raw._move = { receipt: { anchor: u1.anchor, width: u1.width, height: u1.height, changed: u1.changed, hint: u1.hint }, anchor: m1.anchor, rect: r1 };
  // chart-list 能看到大小
  const l1 = await S.runTask("chart-list", {});
  const e1 = l1.charts.find((c) => c.id === c0.id);
  out.list_reportsSize = !!e1 && e1.anchor === "A16" && e1.width === 900 && e1.height === 500;

  // ---- 2 只改宽：高不动；没给的项沿用 ----
  const u2 = await S.runTask("chart-update", { id: c0.id, width: 700 });
  const m2 = await byId(c0.id);
  out.widthOnly = m2.anchor.width === 700 && m2.anchor.height === 500 && m2.anchor.col === 0 && J(u2.changed) === J(["width"]);

  // ---- 3 太小：夹到 240×160，回执说明 ----
  const u3 = await S.runTask("chart-update", { id: c0.id, width: 100, height: 50 });
  const m3 = await byId(c0.id);
  out.clampMin = m3.anchor.width === 240 && m3.anchor.height === 160 && u3.width === 240 && String(u3.hint).includes("240");

  // ---- 4 不合法的值：报错，什么都不改 ----
  const before = J((await byId(c0.id)).anchor);
  const bad = [
    ["区域", { anchor: "A16:H30" }, "区域"],
    ["超出表的列数", { anchor: "AA1" }, "超出"],
    ["宽高为 0", { width: 0 }, "正数"],
    ["宽高不是数", { width: "abc" }, "正数"],
    ["anchor 和 anchorRow 对不上", { anchor: "A16", anchorRow: 3, anchorCol: 0 }, "对不上"],
    ["带工作表名", { anchor: "Sheet2!A16" }, "工作表名"],
  ];
  let refused = 0; const refusedDetail = [];
  for (const [name, params, word] of bad) {
    const t = await tryIt(() => S.runTask("chart-update", { id: c0.id, ...params }));
    if (!t.ok && t.e.includes(word)) refused++; else refusedDetail.push(`${name} → ${t.ok ? "居然成功了" : t.e}`);
  }
  out.badValues_refused = refused === bad.length && J((await byId(c0.id)).anchor) === before;
  raw._badValues = refusedDetail;

  // ---- 5 不认识的参数：不再回成“已改” ----
  const f1 = await tryIt(() => S.runTask("chart-update", { id: c0.id, foo: 1, left: 10 }));
  out.unknownOnly_refused = !f1.ok && f1.e.includes("foo");
  const f2 = await S.runTask("chart-update", { id: c0.id, title: "改标题", foo: 1 });
  out.unknownWithValid = J(f2.changed) === J(["title"]) && J(f2.ignored) === J(["foo"]) && (await byId(c0.id)).title === "改标题";

  // ---- 6 结构参数和尺寸一起给：两边都生效 ----
  const u6 = await S.runTask("chart-update", { id: c0.id, range: "A1:B8", width: 800, height: 400 });
  const m6 = await byId(c0.id);
  out.rangeWithSize = m6.range.endCol === 1 && m6.anchor.width === 800 && m6.anchor.height === 400 && J(u6.changed) === J(["range", "width", "height"]);

  // ---- 7 Win 报告里的原写法：anchor + anchorRow / anchorCol ----
  const u7 = await S.runTask("chart-update", { id: c0.id, anchor: "J1", anchorRow: 0, anchorCol: 9 });
  const m7 = await byId(c0.id);
  out.anchorRowCol = m7.anchor.col === 9 && m7.anchor.row === 0 && u7.anchor === "J1";

  // ---- 8 回归：只改类型，位置和大小不动 ----
  const a7 = J(m7.anchor);
  await S.runTask("chart-update", { id: c0.id, kind: "line" });
  const m8 = await byId(c0.id);
  out.kindOnly_keepsGeometry = J(m8.anchor) === a7 && m8.kind === "line";

  // ---- 9 导入的「从哪格到哪格」的图：挪动后改按大小记，不算“编辑过” ----
  const snap = await S.getSnapshot();
  const src = snap.__charts.find((c) => c.id === c0.id);
  snap.__charts.push({ ...JSON.parse(JSON.stringify(src)), id: "imp-1", title: "导入的图", kind: "bar", grouping: "clustered", source: "imported", edited: undefined, anchorMoved: undefined, series: src.series.map((s) => ({ ...s, type: "bar" })),
    anchor: { col: 4, row: 0, colOff: 0, rowOff: 0, toCol: 12, toRow: 18, offX: 0, offY: 0 } });
  await S.loadSnapshot(snap, "位置尺寸核对.xlsx", null);
  await sleep(1200);
  const ri0 = rect("imp-1");
  const ei = await listEntry("imp-1");
  out.list_importedTwoCellSize = !!ei && ei.width === 704 && ei.height === 432;
  const i1 = await S.runTask("chart-update", { id: "imp-1", anchor: "A20" });
  await sleep(900);
  const mi = await byId("imp-1");
  out.imported_move_convertsToSize = mi.anchor.col === 0 && mi.anchor.row === 19 && mi.anchor.width === 704 && mi.anchor.height === 432 && mi.anchor.toCol === undefined && mi.anchor.toRow === undefined && mi.anchorMoved === true;
  out.imported_move_notEdited = mi.edited === undefined && i1.width === 704 && i1.height === 432;
  out.imported_sizeWasRendered = !!ri0 && near(ri0.w, 704 * z, 3) && near(ri0.h, 432 * z, 3);
  raw._imported = { rectBefore: ri0, anchorAfter: mi.anchor, edited: mi.edited ?? null, receipt: [i1.anchor, i1.width, i1.height] };
  await S.runTask("chart-update", { id: "imp-1", title: "导入图改标题" });
  out.imported_titleMarksEdited = (await byId("imp-1")).edited === true;

  // ---- 10 建图时给宽高 ----
  const c10 = await S.runTask("chart-create", { range: "A1:C8", kind: "bar", title: "建图传尺寸", width: 900, height: 340 });
  await sleep(600);
  const m10 = await byId(c10.id);
  out.create_withSize = c10.width === 900 && c10.height === 340 && m10.anchor.width === 900 && m10.anchor.height === 340;
  raw._createSize = [c10.width, c10.height];

  const flags = Object.entries(out).filter(([, v]) => typeof v === "boolean");
  const failed = flags.filter(([, v]) => !v).map(([k]) => k);
  console.table(out);
  console.log(`位置尺寸核对：${flags.length - failed.length} 通过 / ${failed.length} 失败${failed.length ? "  ← " + failed.join("、") : ""}`);
  return { ...out, ...raw, _failed: failed };
})()
```
## 附录 F：拟议文案（逐字可用）

这几行就是演练时提示词守卫保持 8 项通过的版本。中文的三条保留了基线里的片段「原地修改图表」「不删除重建」「位置和」「不变」「没给的项沿用原图的设置」「改图表一律先用它」；手册那一行保留了「配色都能原地改」「位置和」「不变」「没给的项沿用原图的设置」「不要为了修改而」「删除不可撤销」「还要用户确认」。要改动其中任何一个字，先跑一遍提示词守卫。
### F-1 `src/tasks.ts` 中文（`:52`、`:62`、`:70`）

依次是 chart-create、chart-list、chart-update。chart-list 那一行属于批 1 的提交 2，chart-update 属于批 3，chart-create 属于批 4。
```ts
  { id: "chart-create", label: "创建图表", description: "按选区创建图表：kind=bar|line|area|pie|doughnut|scatter|combo|heatmap|bubble；可加 smooth 平滑、dashed 虚线、area 面积、stack 堆叠、secondaryAxis 双轴、dataLabels 数据标签、legend 图例位置（top|bottom|right|leftTop|rightTop|none）、palette 配色（office|warm|cool|mono）。建完会自动切到图所在的表、滚到图的位置（图会避开表上的数据）。图是否存在以返回值和 chart-list 为准，不要用视口截图判断。大小可用 width / height 指定（表上像素，最小 240×160），不给按表格可视区域自动定；位置不能在这里指定（由应用自动摆放），要挪请建完后用 chart-update(anchor=…)。", params: "range 必填；kind；title/subtitle；categoryCol；valueCols；aggregate（true 或 sum|count|avg|min|max）；smooth/dashed/area/stack/secondaryAxis/dataLabels/legend/palette；xAxisTitle/yAxisTitle/yAxis2Title（轴标题）axisUnit（元/万/万元/亿/百分比）axisDecimals seriesNames；sheet?；width/height?（表上像素）", examples: ["用 A/B 列画平滑虚线预测图（双轴）", "横轴写账龄段，纵轴写金额，单位万元"], risk: "write" },

  { id: "chart-list", label: "列出图表", description: "列出当前工作簿的图表：id/title/kind/range/sheet/anchor/width/height（anchor 是左上角的格子，width / height 是表上像素），以及每张是否在当前表、是否在可视范围内、页面上画出来没有。判断图是否存在以它为准。", params: "无", examples: ["现在有哪些图表"], risk: "read" },

  { id: "chart-update", label: "更新图表", description: "原地修改图表，id 不变，不删除重建。能改：类型 kind、数据范围 range、分类列 categoryCol、数值列 valueCols、堆叠 stack、横向 horizontal、平滑 smooth、虚线 dashed、面积 area、双轴 secondaryAxis、聚合 aggregate，以及标题 title / 副标题 subtitle / 图例 legend / 数据标签 dataLabels / 配色 palette。位置和大小也能改：anchor 是图左上角放在哪一格（A1 写法，如 A16），width / height 是表上像素（100% 缩放时的大小，最小 240×160）；改完以返回值的 anchor / width / height 为准。没给的项沿用原图的设置（只改类型时，原来的堆叠、平滑、配色都还在）。改图表一律先用它。", params: "id?（省略=最近创建的那张）kind? range? sheet? categoryCol? valueCols? stack? horizontal? smooth? dashed? area? secondaryAxis? aggregate? title? subtitle? legend? dataLabels? palette? xAxisTitle? yAxisTitle? axisUnit? axisDecimals? legendBorder? seriesNames? anchor?（左上角的格子，如 A16；须在这张表的行列范围内，也可用 0 基的 anchorRow / anchorCol）width? height?（表上像素，最小 240×160）", examples: ["把这张图改成折线图", "纵轴单位换成万元", "换成堆叠柱形图，标题改为月度趋势"], risk: "write" },
```
### F-2 `src/tasks.ts` 英文（`TASKS_EN` 里的 chart-create、chart-list、chart-update）

依次是 chart-create 的 `description` 和 `params`、chart-list 的 `description`、chart-update 的 `description` 和 `params`。归属同上。
```ts
    description: "Create a chart from the selection: kind=bar|line|area|pie|doughnut|scatter|combo|heatmap|bubble; add smooth, dashed, area, stack, secondaryAxis, dataLabels, legend (top|bottom|right|leftTop|rightTop|none), palette (office|warm|cool|mono). Afterwards it switches to the chart's sheet and scrolls to it (the chart avoids covering the data). Whether a chart exists comes from this result and chart-list — don't judge by a viewport screenshot. Size can be given with width / height (on-sheet pixels, minimum 240×160); without them it follows the visible grid area. The position cannot be set here — the app places the chart automatically; to move it, call chart-update(anchor=...) afterwards.",

    params: "range required; kind; title/subtitle; categoryCol; valueCols; aggregate (true or sum|count|avg|min|max); smooth/dashed/area/stack/secondaryAxis/dataLabels/legend/palette; xAxisTitle/yAxisTitle/yAxis2Title; axisUnit (yuan/wan/yi/percent) axisDecimals seriesNames; sheet?; width/height? (on-sheet pixels)",

    description: "List this workbook's charts: id/title/kind/range/sheet/anchor/width/height (anchor is the top-left cell; width / height are in on-sheet pixels), plus whether each is on the current sheet, within view, and actually drawn. This is the source of truth for whether a chart exists.",

    description: "Modify a chart in place — same id, no delete and recreate. You can change: kind, data range, categoryCol, valueCols, stack, horizontal, smooth, dashed, area, secondaryAxis, aggregate, plus title / subtitle / legend / dataLabels / palette. You can also move and resize it: anchor is the cell its top-left corner sits in (A1 notation, like A16); width / height are in on-sheet pixels (the size at 100% zoom, minimum 240×160). The returned anchor / width / height tell you where it ended up. Anything you leave out keeps the original chart's setting (changing only the kind keeps the stacking, smoothing and palette). Always use this to change a chart.",

    params: "id? (defaults to the most recently created) kind? range? sheet? categoryCol? valueCols? stack? horizontal? smooth? dashed? area? secondaryAxis? aggregate? title? subtitle? legend? dataLabels? palette? xAxisTitle? yAxisTitle? axisUnit? axisDecimals? legendBorder? seriesNames? anchor? (top-left cell, like A16; must be a cell this sheet has — or give 0-based anchorRow / anchorCol) width? height? (on-sheet pixels, minimum 240×160)",
```
### F-3 `src/aiManual.ts:104`（批 3）
```md
- 改图表：一律用 task(chart-update)——类型、数据范围、系列、堆叠、平滑、标题、图例、配色都能原地改，位置和大小也能改（anchor 给左上角的格子如 A16，width / height 给像素），id 不变，没给的项沿用原图的设置。位置大小改没改成，看返回值里的 anchor / width / height 和 task(chart-list)，不必截图。不要为了修改而 chart-delete + chart-create（删除不可撤销、还要用户确认）。
```
