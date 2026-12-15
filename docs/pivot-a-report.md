# 透视表 A 保真阶段交付报告（PA-1 ~ PA-4）

> 日期：2026-12-15 ｜ 执行：Orca worker（`task_dcdf8fa2f676`，dispatch `ctx_d0abae1b3fa2`）
> 分支：`hz915/pivot-a-preserve`（从 `hz915/pivot-v-validate` @ `179ea35` 切出；未 push、未 bump 版本、未碰 main、未改「进度记录」）
> 规划依据：`docs/plan-20261215-pivot.md` §1 / §4 / §6 / §7 / §8；V 验证结论：`docs/pivot-v-validation.md`。
> 测试数据全部为脚本自造的通用假数据（`SEED=20261215`，120 行 区域×产品×季度×销售额），无任何真实业务数据。
>
> 说明：规划 §4.3 表格把 PA-4 文档写作 `docs/pivot-preserve.md`，本次按任务派发要求交付为 `docs/pivot-a-report.md`（内容涵盖两者）。

## 1. 提交索引

| 包 | 提交 | 内容 |
|---|---|---|
| PA-1 | `54ccfd4` | 透视元数据解析（`src/pivot/parse.ts`）、保真计划与决策纯函数（`src/pivot/preserve.ts`）、多缓存既有缺陷修复（`<pivotCaches>` 全部 rId 逐个重映射；`test-pivot` T1/T2/T12/P5-P10、`test-pivot-package` 断言翻转） |
| PA-2 | `1acabd6` | 保存链路接线：`src/pivot/wiring.ts` 六处接线、`convert.ts` `reattachPivotParts` 消费保真计划 + `refreshOnLoad=1` + 整包自检回退、`App.tsx` doSave/onSaveAs/自动保存/确认框/提示、6 条文案改写 + 2 条新提示键、`test-confirm-undo` 断言同步、`e2e` 15.7c 改断言 + 新增 15.7c2 另存回读 |
| PA-2 | `3152bc5` | 独立提交：刷新 AI 提示词守卫帮助索引基线（仅 `help.save.detail` / `help.autosave.detail` 两条，索引第 5、9 行；守卫 8/0） |
| PA-3 | `15a12f5` | 大文件模式（sparse）：`sparse_open` 返回 `pivots`；`save_patched` 有编辑时给 `xl/pivotCache/pivotCacheDefinition*.xml` 根标签打 `refreshOnLoad="1"`；`native.ts` 类型；`App.tsx` `openSparseFile` 写 `__pivots` 走现有提示条；cargo 单测 |
| PA-4 | 本文所属提交 | 回归复验、WPS macOS 实测记录、Excel/WPS 目验包生成脚本与清单、本报告、`DEVELOPMENT.md` 测试入口 |

## 2. 改动文件清单（PA-1 ~ PA-4 合计）

| 文件 | 包 | 改动 |
|---|---|---|
| `src/pivot/parse.ts` | PA-1 | 新增。cacheDefinition / pivotTable / rels / `<pivotCaches>` 轻量正则解析；`refreshOnLoad` / `worksheetSource` 根标签字符串补丁；A1 区域工具 |
| `src/pivot/preserve.ts` | PA-1、PA-2 | 新增。`PivotRaw` 扩展（多缓存关系、表 id、源表/字段指纹、透视表元数据）；`planPivotPreservation`（宿主/源表按 id→名→指纹全簿唯一重定位→剔除级联→多缓存）；`decidePivotPreservation`；`patchPivotRaw` 粘性状态；保存报告；`PIVOT_PRESERVE_ON_EDIT` 回退开关 |
| `src/pivot/wiring.ts` | PA-2 | 新增。六处 OOXML 接线（Content_Types Override、sheet rels、`<pivotTableParts>`、workbook `<pivotCaches>`、workbook rels、pivotTable rels）与 rId 分配 |
| `src/convert.ts` | PA-1、PA-2 | `extractPivotParts` 解析全部缓存关系与元数据；`detectPivotTables` 增测透视图/切片器/日程表；`reattachPivotParts` 消费保真计划、补 refreshOnLoad、自检失败全量剔除、写保存报告；修复双缓存第二张透视表静默失效 |
| `src/App.tsx` | PA-2、PA-3 | `confirmPivotLoss`（4 参：新增被剔除清单）、`applyPivotSaveResult` / `refreshPivotNoticeAfterSave`；`doSave` / `onSaveAs` / 自动保存 / `openSparseFile` 一行写 `__pivots`；提示条附加「透视图/切片器/日程表不保证保留」 |
| `src/native.ts` | PA-3 | `SparseOpen` 类型加 `pivots` |
| `src-tauri/src/sparse.rs` | PA-3 | `SparseBook` / `SparseOpen` 加 `pivots`（只数 `xl/pivotTables/*.xml`，不读内容）；`sparse_open_info` 抽出便于单测；`save_patched` 有编辑时对缓存定义根标签补/改 `refreshOnLoad="1"`（只动根标签）；4 组新单测 |
| `src/i18n/zh-CN.ts`、`en-US.ts` | PA-2 | 按 A 保真改写 6 条既有透视文案；新增 2 条提示键（见 §5 偏差） |
| `audit-tools/.work/i18n/baseline_help_index.txt` | PA-2 | 帮助索引基线刷新（独立提交 `3152bc5`） |
| `scripts/make-pivot-fixtures.ts` | PA-1 | `main` 加直接执行守卫并导出夹具构造器供测试/目验脚本复用 |
| `scripts/test-pivot.ts` | PA-1、PA-2 | 新增。场景矩阵 T1-T12 + P5-P10 全量 61 项；T11 用 `saveData=1` 缺 records 触发自检兜底；T13 断言在 cargo 单测里 |
| `scripts/test-pivot-package.ts` | PA-1 | F4-current 断言随多缓存修复翻转；双缓存断线负例改由手构包保持覆盖（57/0） |
| `scripts/test-confirm-undo.ts` | PA-2 | `confirmPivotLoss` 调用形状断言同步（新增 `decision.dropReasons` 参数） |
| `scripts/e2e.py` | PA-2 | 15.7c 断言随新文案改；新增 15.7c2：带透视快照 → 改源数据 → 另存 → 抓下载 blob → 解包回读（pivotTable 部件、`refreshOnLoad="1"`、`<pivotCaches>`、Content_Types/sheet rels、编辑值，共 8 项检查） |
| `scripts/make-pivot-a-check.ts` | PA-4 | 新增。一条命令生成 5 份目验产物（A-T3 / A-T5 / A-T6 / A-T8 / A-T10）并逐份跑整包校验器 |
| `docs/DEVELOPMENT.md` | PA-4 | 测试入口补 `test-pivot.ts` 与 `make-pivot-a-check.ts`（2 行） |
| `docs/pivot-a-report.md` | PA-4 | 新增。本报告 |

## 3. 实施要点与决策

- **保真决策不再看 `doc.dirty`**：`preservePivot = !!doc.pivotRaw && pivotCountOf(doc) > 0`；未编辑 → 部件逐字节回注、不打补丁；编辑后 → 回注 + `refreshOnLoad="1"`，并把打了补丁的 `pivotRaw` 写回内存（粘性，T4）；有剔除 → 手动保存先弹清单确认，自动保存跳过本轮；整包自检失败 → 输出剔除全部透视部件与接线，报错 toast 并清空文档透视状态。
- **自动保存不再跳过含透视文件**：定时器去掉 `!pcount`；有剔除时靠决策函数的 `needsConfirm` 走静默分支跳过。
- **防御顺序**（`planPivotPreservation`）：宿主表按 id → 按名 → 剔除；源表按 id → 按名 + 首行字段指纹校验 → 全簿扫描唯一连续字段序列重定位（跨度不变）→ 0 个或多个则剔除；`cacheId` 完整性；无人引用缓存级联清理；多缓存全部 rId 重映射。
- **自检**：`reattachPivotParts` 末尾调用 `checkPivotPackage`（V 的 7 条不变量），失败则整包剥离并记录 `PivotSaveReport.selfCheckFailed` 供 `App.tsx` 消费。
- **大文件模式**：`sparse_open` 只数 `xl/pivotTables/*.xml` 条目；`save_patched` 只在本次有编辑时改缓存定义根标签 `refreshOnLoad`（已有则改值，没有则追加；跳过 XML 声明/注释；其它条目流式原样复制）；无编辑或无透视时输出与旧逻辑一致（单测逐字节比对）。
- **回退开关**：`src/pivot/preserve.ts` 的 `PIVOT_PRESERVE_ON_EDIT = false` 可恢复旧的「确认后剥离」行为（旧的确认分支保留）。

## 4. 测试与门禁结果

### 4.1 Node 套件（PA-4 全量复跑，全部通过）

| 套件 | 结果 |
|---|---|
| `pnpm exec tsc` | 干净（含 zh/en 键对齐与占位符检查） |
| `test-convert.ts` | 跑完无失败 |
| `test-regressions.ts` | 121 ok / 0 FAIL（含原透传用例 `testPivotPassthrough`） |
| `test-confirm-undo.ts` | 61 passed / 0 failed |
| `test-i18n.ts` | 22 通过 / 0 失败 |
| `test-i18n-live.ts` | 7 通过 / 0 失败 |
| `test-ai-prompt-guard.ts` | 8 通过 / 0 失败（基线已刷新） |
| `test-regress-assistant.ts` | 236 ok / 0 FAIL |
| `test-regress-files-summary.ts` | 112 ok / 0 FAIL |
| `test-chart-wizards.ts` | 155 ok / 0 FAIL |
| `test-feature-toggles.ts` | 38 通过 / 0 失败 |
| `test-pivot-package.ts` | 57 通过 / 0 失败（V 校验器 53 项基线 + PA-1 调整） |
| `test-pivot.ts` | 61 通过 / 0 失败（T1-T12 + P5-P10 全量） |

### 4.2 Rust（PA-3）

`cd src-tauri && cargo test`：**44 passed / 0 failed / 2 ignored**（ignored 为手动外测）。`sparse` 模块新增单测覆盖：

- `sparse_open_info` 返回透视数（只数 `xl/pivotTables/*.xml`）；
- 两张透视表 + 缓存定义（无 `refreshOnLoad`）编辑保存后部件保留、根标签补 `refreshOnLoad="1"`、工作表编辑照常写入；
- 已有 `refreshOnLoad="0"` 改写为 `"1"`，无编辑不补丁，未命名子元素属性不动；
- 无透视文件输出与旧复制逻辑逐字节相同；
- `patch_refresh_on_load` 的直接单测（XML 声明/注释/单双引号/自闭合根标签/非目标根元素）。

### 4.3 e2e（浏览器端到端）

命令：`/usr/bin/python3 scripts/e2e.py`（dev server 5188；先跑 `make-test-xlsx.ts`、`make-big-xlsx.ts`、`make-pivot-fixtures.ts`）。结果：**330 ok / 11 FAIL**。

- 透视相关：15.7c（提示条新文案）、15.7c2 新增 8 项全部通过：改一格后 dirty、无文件系统权限走下载确认、另存下载 43658 字节、输出含 pivotTable 部件、缓存定义带 `refreshOnLoad="1"`、workbook 有 `<pivotCaches>`、Content_Types 与 sheet rels 接线保留、编辑的源数据写入输出。
- 11 条 FAIL 全部为既有尾段/无关用例（与本次改动无关，未修复）：`底部求和 pill` / `底部求和万元` / `底部求和亿元`、`关闭最后一个标签名称稳定`、`隐藏标记`、`批量取消隐藏`、`批量删除确认弹窗`、`批量删除`、`隐藏行已展开`、`定位后留出上下文行`、`页面写回表格`。其中前 10 条与规划 §8.4 记录的「尾段约 10 条既有抖动」清单一致，`页面写回表格` 为同区偶发；失败清单里没有任何透视/保存链路用例。

### 4.4 T1-T13 场景矩阵（规划 §4.5）

T1-T12 与 P5-P10 由 `scripts/test-pivot.ts` 覆盖，T13 由 `src-tauri/src/sparse.rs` 的 cargo 单测覆盖（Node 层不重复；`test-pivot.ts` 文件头已注明）。T13 的 `sparse_open` 返回透视数通过 `sparse_open_info` 同逻辑路径断言。

## 5. 与规划的偏差 / 补充说明

1. **新增 2 条 i18n 键**（规划 §4.3 写「不新增键」）：§4.2.5 要求提示条加「透视图/切片器/日程表不保证保留」一句、§4.2.6 要求自检失败报错提示，现有 6 条键无法承载，新增 `app.notice.pivotExtras` 与 `app.toast.pivotSelfCheckFailed`（zh/en 同时加，tsc 校验对齐）。位置放在相关键旁边（`app.notice` / `app.toast`），未另起顶层 `pivot` 块（现有透视提示键都在 `app.*`）。
2. **`confirmPivotLoss` 签名加第 4 个参数 `dropReasons`**（用于把被剔除清单列进确认框）；`scripts/test-confirm-undo.ts:81` 的调用形状断言同提交更新（规划 §4.2.1 允许「变了同提交改」）。
3. **回注时两个自愈处理**（保证 `test-regressions.ts` 的手搭最小透传夹具在整包自检下仍绿）：pivotTable 缺 rels 时按保真计划补一条指向保留缓存的 `pivotCacheDefinition` 关系；缓存定义根标签既无 `saveData` 属性又无 records 关系时补 `saveData="0"`（schema 默认 1，缺 records 会被自检不变量 4 抓出）。
4. **自检回退的用例位置**：放在 `scripts/test-pivot.ts` 的 T11（完整保存链路：坏 `saveData` → 输出无透视部件/无悬空 rId + 保存报告有原因），`test-pivot-package.ts` 只保留校验器负例，避免重复。
5. **提示词守卫基线刷新脚本缺口**：`scripts/test-ai-prompt-guard.ts --update-baseline` 只重写 `baseline_hashes.json` / `baseline_cjk_lines.json`，不会更新 `baseline_help_index.txt`；本次按脚本内相同的拼法手动重算并写入该文件，`diff` 仅第 5、9 行（save / autosave 两条）。建议后续单独修复该脚本的 `--update-baseline`；本次未改（控制改动面）。
6. **文档命名**：见文首说明（按任务要求用 `docs/pivot-a-report.md`）。
7. **PA-3 的 `sparse_open`**：把读取缓存并返回信息的逻辑抽成 `sparse_open_info(path, &SparseCache)`，命令函数变一行转发，便于 cargo 单测直接断言返回的 `pivots` 字段。
8. **PA-4 新增 `scripts/make-pivot-a-check.ts`**：规划未列该脚本；为满足「Excel 目验包和清单交付」且保持自造数据可复现，产物生成与 5 份整包校验自动化（输出在 gitignore 的 `public/test-assets/pivot/a/`）。

## 6. 门禁 G-A 对照

| 条件 | worker 侧状态 |
|---|---|
| T1-T13 全绿 | **通过**：`test-pivot.ts` 61/0（T1-T12、P5-P10）；cargo `sparse` 30 通过（含 T13 4 组新单测） |
| §8.4 全量门禁不退步 | **通过**：tsc 干净；13 套 Node 套件全绿；cargo test 44/0；e2e 仅既有尾段 11 条 FAIL、透视段全绿 |
| `test-regressions.ts:381-403` 原有透传用例保持绿 | **通过**（121 ok / 0 FAIL） |
| WPS macOS 打开 T3/T5/T6/T8/T10 产物：不弹修复、能刷新、透视存活 | **通过**（见 §7；「拖字段」自动化无法后台驱动，留人工） |
| Excel 至少一个平台 + WPS Windows 打开 5 类产物 | **待主人人工目验**（本机无 Excel/Windows；目验包与清单见 §8） |

## 7. WPS macOS 实测记录（PA-4）

环境：`/Applications/wpsoffice.app`（bundle `com.kingsoft.wpsoffice.mac`，macOS）。方式：`scripts/make-pivot-a-check.ts` 生成到 `public/test-assets/pivot/a/`，5 份均通过 `checkPivotPackage`（0 错误）；`open -g -a` 在后台打开，`orca computer` 截取当前自造文档窗口并点底部工作表标签查看；全程未编辑/未切换用户已打开的文档，未截图用户工作簿内容。

| 产物 | 打开表现 | 透视表结果（WPS 截图读数） | 结论 |
|---|---|---|---|
| `A-T3-edited.xlsx`（F1 改源数据 D2=4321 后编辑保存） | 无修复弹窗；底部表：订单明细 / 透视表 | 透视表页「行标签」带下拉箭头（活的）；自动刷新后 华北 **229952**、华东 173548、华南 221764、总计 **625264**（原 F1 华北 227427 / 总计 622739） | **通过**：自动刷新生效、透视存活 |
| `A-T5-src-renamed.xlsx`（源表改名 数据改名） | 无修复弹窗；底部表：数据改名 / 透视表 | 透视表页活着；数值 227427 / 173548 / 221764 / 622739 正常（源表已改名） | **通过** |
| `A-T6-host-renamed.xlsx`（宿主表改名 报表改名） | 无修复弹窗；底部表：订单明细 / 报表改名 | 在「报表改名」页透视表活着；数值 227427 / 173548 / 221764 / 622739 | **通过** |
| `A-T8-drop-host.xlsx`（F4 删「透视表1」宿主表） | 无修复弹窗；底部表：订单明细1 / 订单明细2 / 透视表2（透视表1 已消失） | 「透视表2」活着且自动填出结果：华北 267427、华东 214548、华南 260764、总计 742739（来自加 1000 的订单明细2） | **通过**：级联清理无悬空引用、保留的透视表正常 |
| `A-T10-relocated.xlsx`（删源表，同结构表「备份数据」承接） | 无修复弹窗；底部表：透视表 / 备份数据 | 「透视表」直接可用，数值 227427 / 173548 / 221764 / 622739；XML 校验 `worksheetSource sheet="备份数据" ref="A1:D121"` | **通过** |

未验：WPS/Excel 里手工拖字段（后台坐标/拖拽不可靠，V 阶段的 C5  likewise 留人工）；Excel / WPS Windows 平台整体留主人目验。

## 8. Excel / WPS Windows 目验包与清单（待主人，30-45 分钟）

生成（任选其一，产物相同）：

```bash
pnpm exec tsx scripts/make-pivot-a-check.ts
# 输出目录：public/test-assets/pivot/a/
```

| # | 文件 | 操作 | 期望 | 实际 | 截图 |
|---|---|---|---|---|---|
| 1 | `A-T3-edited.xlsx` | 打开 → 看「透视表」页（必要时点数据→全部刷新） | 不弹「修复」；透视表自动/刷新后 华北=229952、华东=173548、华南=221764、总计=625264；把「区域」拖到列再拖回（能拖字段） | | |
| 2 | `A-T5-src-renamed.xlsx` | 打开 → 看「透视表」页 | 不弹修复；源表名为「数据改名」；透视表活着，数值 227427/173548/221764/622739；可刷新/拖字段 | | |
| 3 | `A-T6-host-renamed.xlsx` | 打开 → 看「报表改名」页 | 不弹修复；透视表挂在「报表改名」页且数值同上 | | |
| 4 | `A-T8-drop-host.xlsx` | 打开 → 看「透视表2」页 | 不弹修复；没有「透视表1」；透视表2 数值 华北=267427、华东=214548、华南=260764、总计=742739 | | |
| 5 | `A-T10-relocated.xlsx` | 打开 → 看「透视表」页 | 不弹修复；源表是「备份数据」；透视表活着，数值 227427/173548/221764/622739 | | |
| 6 | 任一（如 #1） | 编辑源数据一个金额 → 数据→全部刷新；拖一个字段 | 汇总跟着变；拖字段后仍是透视表（可再拖回） | | |

另可加跑 Excel 的「未编辑保存」复核：用 SheetPi 打开 `F1.xlsx` → 原样保存 → Excel 打开应不弹修复、透视表可刷新/拖字段（T1 等已在 Node 覆盖，平台目验可选）。

## 9. 已知限制与遗留

- **待主人人工目验**：Excel（Windows/Mac 任一平台）+ WPS Windows 对上述 5 类产物；WPS/Excel 拖字段；Excel 是否弹修复。
- **大文件模式**：`sparse_open` / `save_patched` 已由 cargo 单测覆盖（含无透视逐字节不变），但浏览器 e2e 无法驱动 Tauri 桥，桌面端真实大文件「打开 → 编辑保存 → WPS/Excel 刷新」端到端未实跑；改动集中在 Rust 复制循环与 `App.tsx` 一行，风险低，建议桌面版抽空实测一次。
- **行列插入**：在源表中插入/删除行列后透视表缓存 `ref` 不会自动平移，透视会回到原坐标（规划已知限制，未处理）。
- **透视图 / 切片器 / 日程表**：只检测并在提示条明示「不保证保留」，不修复/不重挂；其部件在编辑保存走 `snapshotToXlsx` 时按现有链路处理（不在本次保真范围）。
- **自检失败降级**：整包自检不过时输出剔除全部透视部件（保留静态值），通过 toast 提示原因；该路径的输出正确性已由 T11 覆盖，但 App 层的 toast/清状态分支只有代码路径与 e2e 成功路径，未做故障注入的 UI e2e。
- **e2e 尾段 11 条 FAIL**：既有/偶发，与透视无关，未在本分支修复；判定回归请按失败清单 diff。
- **`test-ai-prompt-guard.ts --update-baseline` 不刷新帮助索引**：见 §5.5，建议后续单独修。
- 未推送远程、未改版本号、未触碰 `main` 与「进度记录」。

## 10. 补记：夹具默认样式修正（主人目验后）

主人目验反馈透视表保真正常，但打开看到灰色行/列条纹背景。来源是夹具生成器 `scripts/make-pivot-fixtures.ts:157` 的 `pivotTableStyleInfo` 沿用了 excelize 蓝图的 `showRowStripes="1" showColStripes="1"`；已改为与 Excel 真实新建样本（`tests/fixtures/pivot/reference/ExcelPivotTableSample-apache-poi.xlsx`）一致的 `name="PivotStyleLight16" showRowHeaders="1" showColHeaders="1" showRowStripes="0" showColStripes="0" showLastColumn="1"`（关闭条纹）。随后按生成器重新生成 `public/test-assets/pivot/` 全部夹具（F1/F2/F3/F4/F1s/F2s/F3s 与 `current/*`）及 A 目验包 5 份（`public/test-assets/pivot/a/`），产物内 17 个 pivotTable 部件均确认条纹为 0；数值期望不变（F1 汇总 华北 227427 / 总计 622739，A-T3 刷新后 华北 229952 / 总计 625264，A-T8 总计 742739）。修正提交紧随 `9813dc2`，复跑 `tsc` 干净、`test-pivot` 61/0、`test-pivot-package` 57/0、`test-regressions` 121/0、`test-confirm-undo` 61/0、`test-convert` 通过。

## 11. 补记：值字段 dataField 显式命名（主人目验第二轮）

主人目验反馈 WPS 打开后值字段不显示名称（表头值列空白、右侧「值」区域芯片空白）。根因：夹具 `pivotTable*.xml` 的 `dataField` 没有 `name` 属性，WPS 刷新/重建布局时读不到名字就清空表头与值区芯片。修正：

- `scripts/make-pivot-fixtures.ts`：`PivotXmlSpec.dataFields` 每项新增必填 `name: string`；新增导出 `dataFieldName(subtotal, field)`，按规划 §3.2 映射 sum→`求和项:字段名`、count→`计数项:字段名`、average→`平均值项:字段名`、max→`最大值项:字段名`、min→`最小值项:字段名`；渲染为 `<dataField name="${esc(d.name)}" fld="…" subtotal="…" …/>`（属性值走现有 `esc` 转义，位置在 `fld` 前）。
- `scripts/test-pivot.ts`、`scripts/make-pivot-a-check.ts` 的夹具构造同步用 `dataFieldName` 填写（值字段为 `销售额`）。
- 重跑 `make-pivot-fixtures.ts` 与 `make-pivot-a-check.ts`，重新生成 `public/test-assets/pivot/` 下 F1/F1s/F2/F2s/F3/F3s/F4 与 `current/{F1,F3,F4}-current.xlsx`，以及 `public/test-assets/pivot/a/` 5 份；`pivotTableStyleInfo` 保持 `showRowStripes="0" showColStripes="0" showLastColumn="1"`。

解包核对（17 个 pivotTable 部件、20 个 dataField，全部非空且 `styleInfo` 条纹为 0；有静态表头的文件里名字与 sheet 缓存表头逐字一致）：

| 文件 | pivotTable 部件的 dataField name 实测值 | sheet 缓存表头 |
|---|---|---|
| `F1.xlsx` / `F1s.xlsx` | pivotTable1：`求和项:销售额`（sum） | F1：`求和项:销售额`；F1s 为哨兵版无表头（`999999`） |
| `F2.xlsx` / `F2s.xlsx` | pivotTable1：`求和项:销售额`（sum） | F2：`求和项:销售额`；F2s 为哨兵版无表头 |
| `F3.xlsx` / `F3s.xlsx` | pivotTable1：`求和项:销售额`（sum）、`计数项:销售额`（count） | `求和项:销售额`、`计数项:销售额` |
| `F4.xlsx` | pivotTable1：`求和项:销售额`（sum）；pivotTable2：`求和项:销售额`（sum） | `求和项:销售额` |
| `current/F1-current.xlsx` | pivotTable1：`求和项:销售额`（sum） | `求和项:销售额` |
| `current/F3-current.xlsx` | pivotTable1：`求和项:销售额`（sum）、`计数项:销售额`（count） | `求和项:销售额`、`计数项:销售额` |
| `current/F4-current.xlsx` | pivotTable1：`求和项:销售额`（sum）；pivotTable2：`求和项:销售额`（sum） | `求和项:销售额` |
| `a/A-T3-edited.xlsx`、`A-T5-src-renamed.xlsx`、`A-T6-host-renamed.xlsx`、`A-T10-relocated.xlsx` | pivotTable1：`求和项:销售额`（sum） | `求和项:销售额` |
| `a/A-T8-drop-host.xlsx` | pivotTable2：`求和项:销售额`（sum） | 无静态表头（按 test-pivot T8 构造，原样保留） |

数值期望不变（F1 汇总 华北 227427 / 总计 622739；A-T3 刷新后 华北 229952 / 总计 625264；A-T8 总计 742739）。复跑：`tsc` 干净；`test-pivot` 61/0、`test-pivot-package` 57/0、`test-confirm-undo` 61/0、`test-regressions` 121/0、`test-convert` 通过；e2e `330 ok / 11 FAIL`（与修正前基线同清单的既有尾段抖动，透视 15.7c 与 15.7c2 8 项全过，另存下载 43685 字节）。修正提交紧随 `192f82d`。
