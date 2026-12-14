# 图表位置/尺寸接口调研（Phase 1：只调研，不改代码）

日期：2026-12-14 · 基于 main（0.1.8，31e87ec）· 分支 hz915/sheetpi-chartpos

## 0. 根因一句话

**chart-update 的实现（`aiUpdateChartWith`）从头到尾没有读过 `anchor` / `width` / `height` 这三个参数——但回执的 `changed` 字段是把「模型传进来的所有参数名」原样回显的，所以模型传了就“虚报”已改，实际模型上什么都没动。**

## 1. chart-update 完整实现链路（含丢弃点证据）

调用链：

```
LLM → task 工具（src/agent.ts:46-60，params 是自由 object，无逐参数校验）
    → taskRunner（src/features/taskRunner.ts:96）case "chart-update": return aiUpdateChart(p)
    → App.tsx:3378-3382 aiUpdateChart（包装：调完 revealChart 滚动到图）
    → chartWizard.ts aiUpdateChartWith（核心实现）
```

逐段看 `src/features/chartWizard.ts:374-460`：

| 步骤 | 位置 | 对 anchor/width/height 的处理 |
|---|---|---|
| 参数收集 `given` | chartWizard.ts:381 | `Object.keys(p).filter(k => k!=="id" && 值非空)` —— **anchor/width/height 一旦传了就进 `given`** |
| 外观分支 | chartWizard.ts:383-388 | 只处理 palette/legend/dataLabels/subtitle/轴样式，无位置尺寸 |
| 结构分支触发 | chartWizard.ts:391 | `given.some(k => STRUCTURAL_KEYS.includes(k))`；`STRUCTURAL_KEYS`（chartWizard.ts:348）= kind/range/categoryCol/valueCols/stack/horizontal/smooth/dashed/area/secondaryAxis/aggregate/grouping —— **不含 anchor/width/height** |
| 结构分支重建 `next` | chartWizard.ts:420-429 | 从 `...old` 展开再白名单覆盖 title/kind/horizontal/grouping/series/range/…/style —— **anchor 随 `...old` 原样保留** |
| 非结构分支 | chartWizard.ts:431 | `next = { ...old, style, title }` —— 同样不碰 anchor |
| 回执 `changed` | **chartWizard.ts:456** | `changed: given` —— **把传进来的参数名原样回显，包括从未被实现的 anchor/width/height → 虚报根源** |

**为什么回执会列进 changed**：`changed` 的语义是“你给了哪些参数”而不是“哪些参数真的被应用了”，两者在今天恰好相等（因为其他参数都真的被应用了），唯独 anchor/width/height 是“收集了但没人消费”的孤儿参数，于是回执说谎。模型会传这三个参数的来源：`chart-create` 的回执本来就返回 `width` / `height` / `anchor`（chartWizard.ts:338-343），模型自然认为 update 也收。

## 2. 位置/尺寸的数据模型、渲染与手动拖拽路径

### 2.1 数据模型（src/charts.ts）

- `ChartAnchor`（charts.ts:62-72）：`col`/`row`（**0 基**锚点格）、`offX`/`offY`（格内像素偏移，拖动吸附用）、可选 `toCol`/`toRow`（**导入图的“从哪格到哪格”两格锚定**）、`width`/`height`（**像素，表上坐标 = 100% 缩放下的逻辑像素**）、`placement`。
- `ChartModel.anchorMoved`（charts.ts:97）：拖动/缩放过的标记，**存 xlsx 时靠它决定是否改写 drawing XML**。
- 两类图的尺寸语义：应用内建的图按 width/height 记；Excel 导入的图按 toCol/toRow 跨格反推尺寸。**一旦挪动/改尺寸，就统一转成 width/height 记并把 toCol/toRow 删掉**（否则大小会随起点格变化、存盘弹回）。

### 2.2 渲染消费（src/chartLayout.ts + src/ChartOverlay.tsx）

- `chartRect(anchor, sizeOf)`（chartLayout.ts:60-71）：纯函数，anchor → 表上像素矩形。`width ?? 420 / height ?? 260` 兜底；有 toCol/toRow 时按跨格累加算大小；`offX/offY` 直接加进 left/top。
- ChartOverlay 用它布局（ChartOverlay.tsx:48-50），图层 transform 跟随滚动/缩放（ChartOverlay.tsx:328-356）。`chartVersion` 变化会重建 ChartBox（key 带 version，ChartOverlay.tsx:390）——**工具改完模型只要 bump version 就会重渲染到新位置**。

### 2.3 手动拖拽的模型写回（工具接口可直接复用）

- **拖动移动**：ChartBox commitMove → `onMove(id, {col,row,offX,offY,size})`（ChartOverlay.tsx:394-397）→ **App.tsx:4303-4322**：`anchor = { ...old.anchor, col, row, offX, offY }`，导入的两格锚定图转 width/height 并删 toCol/toRow（App.tsx:4314-4317），置 `anchorMoved: true`，`setChartVersion+1`，`markUserEdited()`。
- **拖柄缩放**：`onResizeEnd` → App.tsx:4323-4346：同上，另写 `width: w, height: h`（四舍五入整数），删 toCol/toRow。最小尺寸 `CHART_MIN_W/H = 240×160`（chartLayout.ts:20-21，`resizeRect` 已实现夹取，chartLayout.ts:33-46）。

### 2.4 持久化（全链路已在 4857f73 打通）

- 应用内建的图 → `__charts` 快照随文档保存/会话恢复/崩溃恢复（charts.ts:726、799）。
- 导入的图 → `patchDrawingAnchors`（src/chartWrite.ts:265-326）：`anchorMoved && rawPath` 的模型改写原始 drawing XML；格内偏移 px→EMU（×9525，chartWrite.ts:293-294）；**改过尺寸的两格锚定图改写成单格锚定 + ext cx/cy**（chartWrite.ts:302-321）。

### 2.5 撤销（undo）交互

图表的移动/缩放/原地更新**都不进引擎 undo 栈**：整条图表路径没有 `runUndoGrouped` / `undoable`（grep 全无命中），`markUserEdited`（App.tsx:109-122）只置脏用于保存/会话快照。手动拖拽同样不可撤销——工具接口照抄这条路径即可，**不引入新的 undo 风险，且与手动行为一致**。

## 3. schema 现状与「上两轮」git 考古

- **schema 未声明 anchor/width/height**：task 工具的 params 是自由 object（agent.ts:55），逐任务参数只写在目录文案里；chart-update 的 params 串（tasks.ts:70 中文 / tasks.ts:365 英文）里没有这三个参数 → 属于**「schema 没有 + 实现也没接」**，两头都缺。
- 提示词还**主动告诉模型位置改不了**：tasks.ts:70/365 描述“原地修改图表，位置和 id 不变”；aiManual.ts:104“位置和 id 不变”；chartWizard.ts:458 回执 hint 同句。模型能传 anchor 是自己猜的（从 chart-create 回执学的词表）。
- **git 考古**：上一轮修复 commit **4857f73**（2026-12-13，「图表拖拽缩放：四边四角手柄…宽高随保存/重开/崩溃恢复全链路保持」，**已在 main**）做的是**手动拖拽缩放 + 持久化全链路**，没有动 chart-update 的参数与实现。所以主人“上两轮传参无效”的体验成立：那两轮建好了底座（模型字段、渲染、存盘），但 AI 工具入口从未接线。

## 4. 修复思路（初步，Phase 2 落地）

### 4.1 参数语义建议

| 参数 | 语义 | 处理 |
|---|---|---|
| `anchor` | A1 写法（如 `A16`），图**左上角锚到的格子**，0 基换算与 chart-create 回执一致 | `parseA1Range`（chartWizard.ts:10 已 import）解析；写 col/row，**offX/offY 清 0**（= 贴该格左上角，和“移到 A16”的直觉一致） |
| `width` / `height` | **像素（表上坐标）**，与 chart-create 回执、手动缩放同一口径 | 四舍五入取整，夹到 `CHART_MIN_W/H`（240×160）；导入的两格锚定图转 width/height、删 toCol/toRow（照抄手动路径 App.tsx:4314-4317/4340-4341） |
| 三者任一出现 | 置 `anchorMoved: true`（存 xlsx 时 patchDrawingAnchors 才会改写导入图锚点） | **不触发** `buildAiChartModel` 重画——纯几何修改，与 STRUCTURAL_KEYS 分支并行处理 |

### 4.2 需要动的文件

1. **src/features/chartWizard.ts**（核心）：`aiUpdateChartWith` 里加几何分支（约 10-15 行），回执 `state` 补 `anchor`/`width`/`height`（模型可自核对，不必截图）；hint 文案（:458）随新能力改写。
2. **src/tasks.ts**：chart-update 中文（:70）/英文（:365）的 description 与 params 串声明 anchor/width/height（像素、最小 240×160），“位置和 id 不变”改成“id 不变；位置尺寸可改”。
3. **src/aiManual.ts**：:104 手册同步。
4. **src/App.tsx**：`aiListCharts`（:3386-3417）回执补 `width`/`height`——现在模型根本看不到图当前多大，改之前没依据、改之后没法核对。
5. **scripts/test-chart-wizards.ts**：`aiUpdateChartWith` 的 ctx 依赖（activeKey/chartsRef/markUserEdited/setChartVersion）全部可 mock，Node 可测，补几何分支断言。
6. **scripts/test-regress-assistant.ts**：:281-283、:295、:305 是按源码文案做的守卫断言，改 tasks/aiManual 文案时这批基线要同步重建（0.1.8 刚做过一轮守卫基线重建，口径照旧）。

### 4.3 回归风险

- **旧文件兼容**：导入图改尺寸转单格锚定 + ext 已是手动路径的既有行为（4857f73 验证过），工具走同一写法无新增风险；不动的图 `anchorMoved` 不置位，patchDrawingAnchors 完全不碰它们（chartWrite.ts:275-276 提前 return）。
- **undo**：图表几何不进引擎 undo 栈（§2.5），与手动拖拽一致，无交互风险；回执**不要**加 `undoable`，保持诚实。
- **changed 语义**：修复后 anchor/width/height 进了 `changed` 就是真的改了，语义自洽；更大的 `changed` 回显孤儿键问题（任何拼错参数名也会进 changed）可另立挂账，不在本轮修。
- **文案守卫**：tasks.ts / aiManual.ts 文案改动会碰 test-regress-assistant 的断言基线，漏改会挂 CI 式回归脚本。
- **默认位置**：只改尺寸不给 anchor 时不能顺手动 col/row；只给 anchor 时不许碰 width/height（部分更新的语义与外观分支一致）。

## 5. 验证方法建议（Mac dev）

1. **Node 单测**（最快，不启 UI）：`pnpm exec tsx scripts/test-chart-wizards.ts` 里 mock ctx 调 `aiUpdateChartWith`：
   - `{anchor:"A16", width:900, height:500}` → `next.anchor` = {col:0,row:15,offX:0,offY:0,width:900,height:500}、`anchorMoved===true`、`changed` 含三项、回执 state 带新 anchor/width/height；
   - 导入图（带 toCol/toRow 的 fixture）改 width → toCol/toRow 被删；
   - width:100 → 夹到 240；只给 anchor → width/height 不动。
2. **助手实测**（主人上两轮的原复现路径）：dev 跑起来，对图说“把图表移到 A16，宽 900 高 500”：
   - 看回执 `state.anchor` / `width` / `height`；
   - `task(chart-list)` 确认 anchor 变了（补上 width/height 后尺寸也能核对）；
   - `task(screenshot, target=chart, id=…)` 目视确认。
3. **存盘复核**：Ctrl+S 存 xlsx，解压看 `xl/drawings/drawing1.xml`：ext `cx ≈ 900×9525=8572500`；重开文件尺寸不弹回（4857f73 的既有链路）。
4. **回归**：`pnpm exec tsx scripts/test-regress-assistant.ts` 全绿（文案守卫同步重建后）；手动拖一次图确认原有路径没被碰坏。

## 附：关键文件:行号速查

| 内容 | 位置 |
|---|---|
| 回执虚报根源 `changed: given` | src/features/chartWizard.ts:456 |
| 孤儿参数无人消费（given 收集 / 结构键表） | src/features/chartWizard.ts:381、348 |
| 结构分支白名单（anchor 不在） | src/features/chartWizard.ts:420-429 |
| task 工具自由 params schema | src/agent.ts:46-60 |
| chart-update 参数目录（中/英，缺三参数） | src/tasks.ts:70、362-367 |
| 手册“位置和 id 不变” | src/aiManual.ts:104 |
| ChartAnchor 模型 / anchorMoved | src/charts.ts:62-72、97 |
| 渲染矩形 chartRect | src/chartLayout.ts:60-71 |
| 手动拖动写回（可复用路径） | src/App.tsx:4303-4322 |
| 手动缩放写回（可复用路径） | src/App.tsx:4323-4346 |
| xlsx 锚点改写 | src/chartWrite.ts:265-326 |
| chart-list 回执（缺 width/height） | src/App.tsx:3386-3417 |
| chart-create 回执（width/height 词表来源） | src/features/chartWizard.ts:331-344 |
| 上轮图表缩放修复（手动档，已在 main） | commit 4857f73（2026-12-13） |
