# 工具栏溢出：从裂缝到钉住按钮——完整工作线记录（2026-12-23/24）

- 分支 hz915/feedback-1218 · 相关 commit：`54d678e2` → `9b5e4c54` → `603839a7`（被否）→ `34b8208c`（被否）→ `63ad6235`（定稿）+ `25323eee`（视觉微调）
- 状态：**未 push / 未合 main / 未发版**；0.1.13 安装包候选在每步后都重打过（owner 自测用），未发布。
- 提示：最终形态=钉住「更多按钮」方案（63ad6235），Constants `TB_BTN_DWELL_MS=110` / `TB_ANIM_MS=220`（src/toolbarHoverScroll.ts）。

## 0. 起因（排查，2026-12-23）

宽度功能（a1606e5d，本分支）引发两个问题：① 改助手宽度后表格与侧栏之间出现竖直裂缝——侧栏宽走 `var(--agent-w)` 但让位 margin-right 硬编码 392px（App.css:1966-1969）；② a1606e5d 把侧栏 top 减成只算标题行，盖住第二行工具栏右端。排查报告（只读）确认裂缝=变量与硬编码脱节、画布经 flex 链真实跟随、非 canvas 问题。

## 1. `54d678e2` — 三修（裂缝 / 工具栏遮挡 / 重绘联动）

- App.css:1966-1971 让位量 `margin-right: 392px` → `var(--agent-w, 392px)`；浮动导航三条（edge-nav/nav-dock/nav-ball）改 `calc(var()+8/12px)`，App.tsx:712-718 把 `--agent-w` 同步到 body（portal 元素取不到 .app 根上的变量）。
- App.css 侧栏 top 恢复 main 口径（标题栏+工具栏两行高），补回被 a1606e5d 误删的 `.app.minimal` 规则。
- App.tsx:3409-3424 宽度变化（防抖 120ms）补发 window resize + forceUniverRepaint，Univer 画布跟随不再残留缝。

## 2. `9b5e4c54` — 评审跟进（F1+F4）

- F1：body 上的 `--agent-w` 改为仅在 showAgent 时设置、关闭/清理时 removeProperty，不留无主残值。
- F4：宽度变化触发的 resize 改 `CustomEvent("resize", {detail:{agentWidth:true}})`，Popover 的 resize 监听带标记跳过——真实窗口缩放照旧关弹层，宽度调整不再把打开中的弹层拽关。

## 3. `603839a7` — 折叠/滚动双模式（后被否）

第一版实现：设置→功能显示新增「工具栏放不下时 [折叠|滚动]」——折叠=可见前缀+「更多」弹窗（toolbarOverflow 纯函数+flattenToolbar 拍平），滚动=overflow-x auto+隐藏滚动条+渐隐+«» 按钮+滚轮横滚。**主人手测后否决**：两模式都丑/复杂，整包撤销（后续 34b8208c 提交里移除，含 uiPrefs 字段、设置行、i18n 键）。

## 4. `34b8208c` — 右缘热区悬停自动滚（也被否）

无 UI 方案：指针进入右缘 25% 热区停留 130ms 自动平滑滚到最右、离开回最左（纯状态机 toolbarHoverScroll.ts）。GUI 视检 tb2（AppData/Local/Temp/width-trio/tb2/REPORT.md）**10/10 PASS**（dwell 实测 153-167ms、动画 189-213ms、ease-out 无瞬移、滚轮/最小模式全过）——机制本身没问题，但**主人实手测试触发成功率低**（很难稳定停在热区），否决。

## 5. `63ad6235` — 钉住「更多按钮」（定稿）

- 布局：`.tb-wrap` 外层 + 内行（flex:1、overflow:hidden、无滚动条、永不换行）+ 钉在最右的「更多按钮」（在滚动内容之外，永不被裁）；按钮只在内行溢出时出现（scrollWidth>clientWidth+1，随 resize/语言/图标大小/功能开关签名重算）。
- 交互：悬停按钮 110ms（TB_BTN_DWELL_MS，防误触）→ 220ms ease-out 平滑滚到最右；点击在 最右/最左 间切换（图标 »↔«）；指针离开整条工具栏**无条件**回 0（滚轮滚过的也一样）；滚轮→横向滚动保留且取消进行中动画；工具栏弹窗开着冻结自动滚动（关掉补回位）。
- 明确的主人决定：**溢出模式不设设置项**（折叠/滚动两版都被否，直接钉住按钮，无开关）；侧栏 top 保持 `--agent-top` 跟随真实标题栏+工具栏底边（54d678e2 引入的动态方案保留，App.tsx 量 titlebar+tb-wrap 底边写 documentElement，侧栏/元数据面板 `var(--agent-top, 公式兜底)`）。
- 纯逻辑在 `src/toolbarHoverScroll.ts`（reduceTbHover 状态机）+ scripts/test-toolbar-overflow.ts（39/0）。

## 6. `25323eee` — 视觉微调

钉住按钮左距 2px→8px、溢出内行右缘 12px 渐隐（:has 兜底安全降级）——消除与被裁按钮的重叠感。

## GUI 验证证据（外部 worker 视检，报告在 Temp 目录）

- tb2（34b8208c 悬停热区版）：`C:/Users/34974/AppData/Local/Temp/width-trio/tb2/REPORT.md` — **10/10 PASS**（960/800 溢出参数、dwell/动画实测、无滚动条、单行 41px）。
- tb3（63ad6235 钉住按钮版）：`C:/Users/34974/AppData/Local/Temp/width-trio/tb3/REPORT.md` — **全部 10 项 PASS（9.5/10，1 项为设计内行为记录）**：1440 全显无按钮 / 1280 溢出 152px 按钮钉在 1244-1274 不裁不挡 / 1100/960/800 全过；悬停首动 130-132ms、动画 200-216ms ease-out 单调；点击双向切换 173-183ms；右对齐时点击被显示的「查找」正常开弹窗（弹窗盖条触发的 pointerleave 回位属设计内）；滚轮横滚；极简模式整行隐藏；侧栏开/关一致。
- 待视检遗留：无已知未过项；装机版（0.1.13 候选）尚未做本轮后的复验。

## 挂账

- 无功能性挂账；`--agent-top` 的兜底公式（无变量时）仍是静态 86px 口径，极端字体缩放下以实测为准。
- overflow 纯状态机如需再调交互（时长/热区），常量集中在 toolbarHoverScroll.ts 顶部。
