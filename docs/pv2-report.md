# 透视表 v2 交付报告（pv2-report）

> 每包一节，按包号追加；蓝本：docs/plan-20261216-pivot-interactive.md（hz915/pivot-v2-plan@ f90bb3e，终审定稿）。
> 分支各自从实施时的 main 新开，未 push、不动 main；测试与夹具数据全部是自造通用假数据，无真实业务数据；估时口径「小时级」。

---

## PV2-1 实施记录（P1a：提示条「刷新」按钮 + 会话表刷新接 UI）

- **分支 / commit**：`hz915/pv2-1`，基于 main `19441d4`；代码提交 `1e75177`，本报告提交紧随其后（同包第 2 个提交，符合「每包 1-2 个提交」）。
- **估时**：小时级（3-4 小时档，与蓝本 §7.1 一致）。

### 改动文件

| 文件 | 改动 |
|---|---|
| `src/App.tsx` | ① `.pivot-notice` 提示条加「刷新」按钮（`className="pivot-refresh-btn"`）：受 `summary` 开关控制、sparse 文档隐藏、`order: 1` 与「查看」同排、**关闭按钮保持 DOM 第一位**（`order: 2` 排最右，e2e 15.7c 依赖不动）；② 新增 `onPivotNoticeRefresh`：取当前文档 `pivotRaw ?? snapshot.__pivotRaw` → `pivotListFromRaw` 得导入表名 → `refreshPivot({ unitId, importedNames })`（PB-5 执行器同款参数，toolRunner.ts 同款）；`refreshed` 计数 + 逐条 `unsupported` 原因（前 3 条）拼进 toast；刷新成功标 dirty（`dirtyRef + setDirty + setStatus("k:app.status.unsaved")`）；③ `pivotStore.ts` 一行未动（refreshPivot 既有 API 原样用，与蓝本 §7.1 及并行约定一致） |
| `src/i18n/zh-CN.ts` / `en-US.ts` | 同增 4 键：`pivot.refreshBtn`（刷新 / Refresh）、`pivot.refreshTip`（全部刷新语义说明）、`pivot.toast.refreshed`（已按当前数据刷新 {n} 张透视表）、`pivot.toast.refreshSparse`（sparse 模式不支持刷新）；`app.notice.pivotDetail` 句尾补「数据改动后可点「刷新」按当前源数据重算本会话创建的透视表。」（任务书要求的措辞顺带检查；e2e 断言的「保留」「自动刷新」子串原样保留） |
| `scripts/test-pivot-create.ts` | 新增 `testNoticeRefreshAll()` 15 条纯函数用例（见下） |
| `scripts/e2e.py` | 新增 15.7c6 段（接在 15.7c5 之后、15.7d 之前），12 条 check |

### 语义要点（与蓝本已裁决策对齐）

- **全部刷新**（§11-10）：按钮不区分单张；会话表逐张走 `refreshPivot` 既有链路（读源网格 → compute/render → `writePivotRenderToSheet` 清旧区+写新区 → 更新表头指纹），全程在既有 `beginSheetpiUndoGroup` 里 = **一个撤销批次、静态值可撤销**；`pivotStore.ts` 未改一行。
- **导入表**（PV2-2 地盘）：保持原样；`refreshPivot` 对它们返回 `unsupported-imported` + 既有文案，toast 如实列出（表名：原因）。未动 `tasks.ts` / `toolRunner.ts` / `parse.ts`（R23 的 AI 口径同步归 PV2-2）。
- **撤销口径**：定义不进撤销栈（与创建同一条）；撤销刷新后保存时按表头指纹校验丢弃定义——Node 用例把这个契约两面都钉住了（重绘后指纹一致可保存 / 撤销回旧静态区后 `host-header-mismatch` 丢弃）。
- **B1 settled**：按蓝本 §3.2 不移植。刷新是画布侧单撤销批次写入，助手 API 桥的消息排队（waitForSettled）与此正交，无冲突。
- **sparse**：sparse 文档不渲染按钮；handler 里双保险给 `pivot.toast.refreshSparse` 提示（蓝本 §5.3 全程不参与）。

### 测试

- **Node（test-pivot-create.ts，+15 条 = 807/0，基线 792/0）**：
  - 单表：改源（数值 + 列项各一处）→ `computeRefreshedPivot` → 静态区新值出现/旧列项消失、会话定义指纹与尺寸更新；重绘后宿主表与新指纹一致（保存时定义写入）；撤销回旧静态区后新指纹不匹配（定义丢弃）、旧静态区与旧定义仍一致。
  - 多表全部刷新：两张会话表（不同宿主/名）各自改源，逐张按**自己的源**重算（表 A 标签+列项变、指纹更新；表 B 纯数值变、指纹不变）；注册表逐张更新、仍为两张。
  - 说明：`refreshPivot` 全链路（Univer 写入）进不了 Node（动态 import univer 带 CSS，与 chartWizard 同款约束），UI 链路由 e2e 覆盖。
- **e2e 15.7c6（12 条全绿）**：F1 加载 → `runTask("pivot-create")` → 改源 D2/D3 两格 → 点提示条「刷新」→ 会话表总计 622739→651321（按实际源值算期望）、导入表静态区（B4/B7）原样 → toast =「已按当前数据刷新 1 张透视表 + PivotTable1：不支持应用内重算…」→ 撤销一步回 622739 → 重做恢复 651321；另验提示条措辞带刷新指引、关闭按钮 DOM 第一位。
- **门禁全绿**：`tsc --noEmit` 0 错；`test-pivot-create` 807/0；全量 e2e **434 ok / 11 FAIL**（422 基线 + 12 新增全绿；11 条 FAIL 与既有尾段抖动清单完全一致，透视段 65 条全 ok，失败清单比较口径见蓝本 §1.3）；`test-regress-assistant` 269/0；`test-i18n` 22/0；`test-ai-prompt-guard` 8/0（**基线未刷**，守卫不覆盖 i18n/App 文件，本次未碰 tasks/toolRunner/help 的中文行）；`test-confirm-undo` 61/0。
- 夹具先行：新 worktree 先跑 `make-pivot-fixtures.ts` + `make-pivot-a-check.ts`（+ `make-test-xlsx.ts` / `make-big-xlsx.ts`），再跑门禁；e2e 用独立端口 5198 + 首跑预热（vite 冷启动重载会断开 CDP，属已知现象，第二跑为准）。

### 给 PV2-2 / PV2-3 的注意点

1. **文件冲突面**：PV2-1 碰了 `App.tsx`（提示条 JSX + `onPivotNoticeRefresh`，紧邻 `openPivotInfo`）、i18n `pivot` 块（新增 `refreshBtn` / `refreshTip` / `toast.refreshed` / `toast.refreshSparse` 四键）——PV2-2（refreshPivot 导入分支 + `unsupportedImported` 文案改写）与 PV2-3（工具条 + 面板）合并时 i18n 后合者 rebase；`scripts/e2e.py` 的透视段现在到 **15.7c6**，新段从 15.7c7 起编号。
2. **PV2-2 接手点**：`onPivotNoticeRefresh` 已把 `importedNames` 传给 `refreshPivot`（toolRunner 同款参数）；PV2-2 给 `refreshPivot` 加导入分支后，**本包的 App 侧调用零改动**即可让导入表刷起来；toast 文案口径（`pivot.refresh.unsupportedImported`）改动时注意 R21 已给守卫开口，但本包未动它。
3. **PV2-3 接手点**：提示条按钮是「全部刷新」入口；单张刷新入口按蓝本归选中工具条（§5.1-B）。按钮的 sparse 隐藏模式（`!activeDocIsSparse()` + handler 双保险）可直接复用。toast 拼 unsupported 的方式（`slice(0, 3)`，表名：原因）如觉得太长可在 PV2-2 改成分档文案。
4. **e2e 基线**：全量现在是 **434 ok / 11 FAIL**；比较失败清单不比较通过数（11 条与 PV2-1 之前一致）。
5. `refreshPivot` 的撤销批次语义已经 e2e 实证（一步撤销回旧值、重做恢复），PV2-2 的导入分支写回请继续走同一 `beginSheetpiUndoGroup` 包裹（保持「点一次刷新 = 一步撤销」）。

---

*PV2-1 完成于 2026-12-17；后续包按蓝本 §6.2 并行/串行关系推进，各自在本文件追加小节。*
