# 透视表 v2 —— Windows 侧合 main / 门禁复跑 / WPS 实开记录（2026-12-17）

> 执行：Windows 侧小新 worker（`task_bae23b5b7abc`）。范围：以 GitHub main `19441d4` 为基线合入 `hz915/pv2-final-verify5` @ `754d9e1`、Windows 门禁复跑、自造产物 WPS 实开核对。**未 push、未发版、未改产品代码**（`src/`、`src-tauri/` 零改动）。

## 0. 分支与提交

| 项 | 值 |
|---|---|
| 分支 | `hz915/pv2-merge-main`（worktree 原 `Zevin915/sheetpi-pv2` 为旧 lineage，故从 `19441d4` 新建；本地 `main` 被主 checkout 占用） |
| 基线 | GitHub `main` @ `19441d4`（0.1.11 发版基线） |
| 合并 | `git merge --no-ff 754d9e1` → **`f37bea86`**，**零冲突** |
| 规划文档 | `6a4a6acd` 带入 `docs/plan-20261216-pivot-interactive.md`（取自 `hz915/pivot-v2-plan` @ `f90bb3e`；该分支基于旧 main，只 checkout 该文件，不 merge 整支） |
| 测试环境适配 | `41b56f8b`（仅 e2e/探针/变异脚本 Windows 兼容，见 §1） |
| 本记录与截图 | 随后 docs 提交 |

SHA 核对（GitHub fetch 与任务给定逐字一致）：`main 19441d4`、`hz915/pv2-final-verify5 754d9e1`、`hz915/pv2-9-fix5 0c2ab13`、`hz915/pivot-v2-plan f90bb3e`。
本机直连 GitHub 超时，经本机系统代理 `http://127.0.0.1:7897` fetch 成功；只 fetch，未 push。
合并后 `docs/` 已确认含：`plan-20261216-pivot-interactive.md`、`pv2-report.md`、`verify-20261217-pivot-v2.md`（含 §18）与 `audit-tools/probes/pv2-accept/`（27 个文件）；三份 docs 已读。

## 1. Windows 环境差异与测试环境适配（不改产品）

- 环境：Windows 11（win32）、Node v24.15.0、pnpm 11.29.1、Python 3.14.2（`python`；`python3` 是 3.13 站点且无插件）、Chrome `C:\Program Files\Google\Chrome\Application\chrome.exe`、WPS Office 12.1.0.30323（COM `KET.Application` 12.0）。
- 依赖：`pnpm install --frozen-lockfile` 成功（19.1s，未改 lockfile）；Python 侧为探针 `pip install websocket-client`（其余 openpyxl/Pillow 已有），WPS 核对另用 `pypdfium2` 把 WPS 导出的 PDF 转 PNG。
- 仅测试脚本的适配（提交 `41b56f8b`，Mac 行为不变）：
  1. `scripts/e2e.py`、`audit-tools/probes/pv2-accept/pvlib.py`、`scripts/make-pv29-wps-artifacts.py`：Chrome 路径按平台探测（`SHEETPI_CHROME` 可覆盖，macOS 路径仍第一优先）；Chrome 启动补 `--remote-allow-origins=*`（否则本机 Chrome 的 CDP 握手 403）。
  2. `mutate_fix4.py` / `mutate_fix5.py`：`git archive | tar` 路径转正斜杠；无符号链接权限（WinError 1314/OSError）时回落 `mklink /J` 目录 junction。
  3. `run-all.sh` 是 zsh 且写死 `/usr/bin/python3`，Git Bash 下不可直接执行；用等价 Windows runner（bash，`python` + `PYTHONUTF8=1`，同一顺序/同一参数）原样复跑，探针一字未改。
  4. 运行环境变量：`PYTHONUTF8=1`（否则 GBK 控制台打印 `⚠`/中文报 `UnicodeEncodeError`）；e2e 截图 `/tmp/sheetpi-e2e.png` 在 Windows 落到 `C:\tmp`（已建目录，无影响）。
- 原始输出佐证（本机 gitignored，供复核）：`temp/verify-pv2/win-gates/logs/`（`tsc.log`、`node-summary.txt`、`e2e-warmup.log`、`e2e-run1/2.log`、`e2e-run1/2-fails.txt`、`probes/*.log`、`mutate_fix4/5.log`、`s16-mutations.log`、`app-shots.log`、`wps-verify.log`、`wps-dump.log`）；`wps_verify.py` 生成的 PDF 在 `temp/verify-pv2/win-gates/wps-pdf/`；变异 summary 在 `temp/verify-pv2/logs/mut-fix4/`、`mut-fix5/`。

## 2. 门禁复跑（Windows 实测）

### 2.1 主门禁

| 门禁 | Windows 实测 | 结论 |
|---|---|---|
| `pnpm install --frozen-lockfile` | 成功，19.1s | ✅ |
| 夹具 | `make-pivot-fixtures` 26 文件；`make-pivot-a-check` 5 产物全过；另生成 e2e 用的 `make-test-xlsx` / `make-big-xlsx` | ✅ |
| `tsc --noEmit` | **0 错**（exit 0） | ✅ |
| `test-pivot-create` | **1727 通过 / 0 失败** | ✅ 同终态 |
| Node 套件 ×27 | **全部 exit=0 / 0 FAIL**（逐套数字见下） | ✅ |
| `vite build` | **成功**（built in 2.52s） | ✅ |
| e2e 预热 | 在 **444 ok / 0 FAIL** 处按已知冷启动崩（`Illegal invocation`），与报告 §17.3 / §18.0 同点位 | ✅ 预期 |
| e2e 正式第 1 跑 | **680 ok / 11 FAIL** | ✅ 同基线 |
| e2e 正式第 2 跑 | **680 ok / 11 FAIL**；FAIL 清单排序后 md5 `45020a0ab02dbb9601a5b124b3c3c199`，两跑逐行相同；**含「透视 / pivot」的 FAIL = 0** | ✅ 两跑同单 |

11 条 FAIL 逐条 = 既有尾段抖动清单：底部求和 pill ×3（Σ/万元/亿元）、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格。**不是新回归，无透视段失败。**

Node 27 套逐套（Windows）：`test-pivot-create 1727/0`、`test-chart-wizards 214/0`、`test-regress-assistant 269/0`、`test-pivot 61/0`、`test-pivot-package 57/0`、`test-pivot-getpivotdata 49/0`、`test-confirm-undo 61/0`、`test-i18n 22/0`、`test-i18n-live 7/0`、`test-ai-prompt-guard 8/0`、`test-regressions 121/0`、`test-batch-ops 182/0`、`test-feature-toggles 38/0`、`test-assistant-api 94/0`、`test-voice 182/0`、`test-voice-lang 15/0`、`test-search 73/0`、`test-sheets-panel 30/0`、`test-companion 105/0`、`test-companion-prefs 35/0`、`test-qa-p1 102/0`、`test-regress-files-summary 112/0`、`test-regress-readrange 59/0`、`test-regress-markdown 47/0`、`test-char2text 31/0`、`test-daily 46/0`、`test-convert exit 0`。

### 2.2 验收探针（`run-all` 全量，`SHEETPI_URL=http://127.0.0.1:5288/`，空机时段）

| 探针 | 结果 | 对照 |
|---|---|---|
| probe A | **3202 / 0** | 报告写 3201 / 0：0 失败，仅通过计数 +1（疑报告计数口径差，不影响结论） |
| probe B | **685 / 4**（J1×2 + J2×2） | 同基线 |
| s0 / s1 / s2 / s3 | 2/0、13/0、26/0、18/0 | 同基线 |
| s4 / s5 / s6 / s6a | 31/0、25/0、8/0、10/0 | 同基线 |
| s7 / s7b / s8 | 20/0、25/1（Y1 前提行）、21/0 | 同基线 |
| s9 / s9b | 16/1（J1）、4/0 | 同基线 |
| s10 | **38 / 0** | 不回退 |
| s11 / s12 | 15/0、**44 / 0** | 不回退 |
| s13 | **29 / 0** | 不回退 |
| s14 | 7 / 4（余 Z6·潜伏 D1–D4） | 同基线 |
| s15 | **18 / 2**（FAIL 恰为 E2【建议 Z4】+ E3【建议 J8】） | 同报告 §18.1 / §17.4（口径 16/2 的差异已由 §18.2 核对成立） |
| s16 | **7 / 0** | 含 P2 |

### 2.3 变异抽查

- **`mutate_fix4.py`：15 / 15 全红**（全部 exit=1）。FAIL 行数（下界）：M4a 1、M4b 1、M4c 1、M4d 4、M4e 8、M4f 1、M4g 5、M4h 4、M4i 2、M3a 20、M3b 7、M3c 4、M3d 4、M3e 4、M3f 3——与报告 §18.3 逐条一致；M4a/M4b/M4c 三条接线钉各咬 1 条。
- **`mutate_fix5.py`**：
  - Node 套件：M5a exit=1（1 FAIL：Z7 location A3:B5 实际 A3:B4）、M5c exit=1（2 FAIL：G-4 会话/改档）、M5g exit=1（2 FAIL：缺 location / 缺 pageField）→ 红；
  - M5b / M5d / M5e / M5f / M5h Node 套件 exit=0（存活，UI/等价变异套件覆盖不到）。
  - **浏览器探针 s16 复核 M5d / M5e / M5f / M5h**（`node vite` 从变异副本起独立 dev server，s16 指向该端口）：M5d **5 ok / 2 FAIL**（P + P2 预览 999）、M5e **6 ok / 1 FAIL**（P）、M5f **6 ok / 1 FAIL**（P2）→ 红；M5h **7 ok / 0 FAIL** → 仍存活。
  - 结论：**仅 M5b（摘旧预检）与 M5h（创建弹窗源状态）两条建议级无回归钉**，与任务预期一致；Z8 的导入/会话面板两条通路已被 s16 咬住。

## 3. WPS 实开核对（Windows 12.1.0.30323）

### 3.1 环境限制与替代路径（如实说明）

本机当前是**断开的 RDP 会话**（`query session`：用户 34974 的 session 1 状态「断开」，console session 2 为 LogonUI；`ImageGrab` 屏幕抓取失败；`--restore-window` 报 `window_not_focused`）。WPS GUI 窗口只能停在「正在打开文档···」，即使换 29670 版本、清掉 WPS 后台进程、`COM Visible=True` 也画布全黑/不渲染（与仓内旧 `RESULTS.md`「WPS et.exe 在本会话只有后台进程拉不起窗口」同现象）。**因此 Windows WPS 的像素级 GUI 窗口截图不可得**，留证：`docs/pv2-win-wps-assets/wps-gui-window-stuck-loading.png`。

改用 **WPS 自己的表格引擎**（COM `KET.Application` 12.0，WPS 12.1.0.30323）实开每份自造产物（`ReadOnly=True`）：
1. 记录打开时的透视表区域；
2. 对每个透视表调用 `PivotTable.RefreshTable()`（WPS 真实重算/刷新）；
3. 逐格核对刷新后的值、表头、页字段当前页、数字格式与字段列表；
4. 用 WPS `ExportAsFixedFormat` 把刷新后的透视表页经 WPS 渲染导出 PDF → PNG，入库作为**WPS 渲染的视觉证据**。
自造产物副本放 `temp/verify-pv2/win-wps/`（gitignored），**未碰主人真实文件**。像素级 GUI 目检已在第二轮（主人桌面会话在线后）补做，见 §3.4。

**结果：33 ok / 0 FAIL**（`temp/verify-pv2/win-gates/logs/wps-verify.log`）；所有产物 WPS 打开与刷新后一致，无修复/报错；Z7 产物以默认 `DisplayAlerts`（不抑制弹窗）打开耗时 0.09s 正常返回，无替换确认框阻塞。

### 3.2 七项场景逐项（SheetPi 侧 + WPS 侧）

| # | 场景 | SheetPi 实跑（Windows，真实 UI via CDP） | WPS 实开/刷新（COM 引擎） | 截图 |
|---|---|---|---|---|
| 1 | 提示条刷新（改源→刷新→值变→撤销） | 探针 s1 **13/0**；GUI 截图复跑：改源 D2 120→220、D11 205→305，点提示条「刷新」toast「已按当前数据刷新 3 张透视表」，导入表 东区 Q1 265 / 东区 Q4 305 / 总计 1715；撤销一步回 165 / 205 / 1515（源改动保留）；一次刷新 = 一步撤销 | `07-refresh-multi`（改源刷新后保存的 4 表：2 导入 + 2 会话）WPS 刷新后：导入表1 东区 Q1 265 / 总计 1615、导入表2 甲315/乙330/丙405/总计1615、会话表逐格一致、数量 Q1-Q4 9/8/6/9 总计32 | App：`docs/pv2-win-app-assets/app-01-notice-modified.png`、`app-01-notice-refreshed.png`、`app-01-notice-undo.png`；WPS：`docs/pv2-win-wps-assets/wps-render-07-refresh-multi-p1..p4.png` |
| 2 | 字段面板改档（改行/列/值→应用→保存→WPS 打开刷新一致） | 探针 s2 **26/0**；GUI 截图：面板把「季度」列→行（草稿期画布不动、预览两级行）、应用后 17 行×2 列；另造改档产物（季度列→行 + 值区加「数量」求和 → 18 行×3 列）保存 | `08-respec-session`（s2 保存件）WPS 刷新后逐格 = SheetPi（东区545 / 总计1515）；`11-respec-out`（行+值均改档）WPS 刷新后 18×3 逐格 = SheetPi（Q1 395/9 … 总计 1515/32） | App：`app-02-panel-draft.png`、`app-02-panel-applied.png`；WPS：`wps-render-08-respec-session.png`、`wps-render-11-respec-out.png` |
| 3 | 页字段筛选（选 Q1→总计变） | 探针 s3 **18/0**；GUI：页字段行 季度/Q1、结果 东区165/西区230/总计395（从 1515 变 395） | `01-page-Q1`（pv29 页字段会话表，Q1）：WPS 识别页字段「季度」当前页 = Q1，刷新后 东区260 / 西区220 / 总计480（= SheetPi 静态区） | App：`app-03-page-Q1.png`；WPS：`wps-render-01-page-Q1.png` |
| 4 | 值显示方式（%档 / 差异档） | 探针 s6/s6a 8/0、10/0；GUI：面板选 %总计 预览与画布 10.89%/5.28%/…/100.00% | **%档** `02-sda-percent`：WPS 刷新后逐格 = SheetPi，单元格格式 `0.00%`，显示 24.53% / 33.02% / 57.55% / 20.75% / 21.70% / 42.45% / 45.28% / 54.72% / 100.00%。**差异档** `06-diff-date`（基准 5/1/2026）：WPS 刷新后 1/5=-30、2/11=60 与 SheetPi 一致；基准项 5/1 与总计在 WPS 显示为空白（SheetPi 静态区基准项记 0），行序 WPS 为 1/5、5/1、2/11 —— WPS 对差异档基准项/总计的既有展示与行序差异（另用 m3-date-diff、a2-calc-sda 复核，WPS 对基准项一律显示空白），非计算错误 | WPS：`wps-render-02-sda-percent.png`、`wps-render-06-diff-date.png`；App：`app-04-sda-panel.png`、`app-04-sda-applied.png` |
| 5 | 计算字段（建 fx→保存→WPS 刷新值对） | 探针 s5 **25/0**；GUI：面板新建 `提成=销售额*0.1` → 值区求和 → 应用 7 行×11 列（东区 545/54.5 … 总计 1515/151.5） | `03-calc`：WPS 刷新后 销售额/提成 双值列逐格 = SheetPi（东区 Q1 260/26、Q2 350/35、总计 1060/106）；WPS 字段列表识别计算字段「提成」 | App：`app-05-calc-panel.png`、`app-05-calc-applied.png`；WPS：`wps-render-03-calc.png` |
| 6 | 数值/日期分组（分组边界与值一致） | 探针 s4 **31/0**（数值 0-100/100-200/200-300/>300 与日期按月均逐格对 oracle）；GUI：数值分组 0/50/200 计数 3/3/2/1/3 总计12 与手算一致 | **日期分组** `05-group-date`：WPS 刷新后 1月300 / 2月300 / 3月900 / 4月600，总计 2100，与 SheetPi 逐月一致。**数值分组** `04-group-numeric`：总计 11 守恒，WPS 从数据最小值重建桶 → 30-79:4、80-129:5、130-179:1、180-200:1（每桶计数与桶边界自洽）；SheetPi 静态区按显式 start=0 为 0-50:1、50-100:5、100-150:3、150-200:2 —— **已知建议级挂账「数值分组桶边界」**（deliverable pv2-report §PV2-9 建议 1 已记录，行为符合裁决，不算数据错误） | App：`app-06-group-draft.png`、`app-06-group-applied.png`；WPS：`wps-render-04-group-numeric.png`、`wps-render-05-group-date.png` |
| 7 | 导入表刷新与改档写回（保存后 WPS 打开刷新一致） | 探针 s7 **20/0**、s7b **25/1**（Y1 前提行）、s16 **7/0**；导入刷新/改档写回链路已由套件与探针钉住 | **导入刷新**：`07-refresh-multi` 两张导入表 WPS 刷新后 = SheetPi（见表 1 行）。**导入改档写回**：`09-imported-respec`（导入表两次改档后留档：行/值改档 + 计算字段「提成」）WPS 刷新后 18×3 层级逐格 = SheetPi（Q1 395/39.5、东区165/16.5、西区230/23 … 总计 1515/151.5），未改档的第二张导入表 甲620/乙490/丙405/总计1515；WPS 识别「提成」字段 | WPS：`wps-render-07-refresh-multi-p1..p4.png`、`wps-render-09-imported-respec-p1.png`、`-p2.png` |
| 附 | Z7：d/m/yyyy 页字段（fix5 验收点） | 探针 s15 18/2（仅 Z4+J8 建议行）、s16 7/0 | `10-dm-nomirror`：WPS 刷新后页字段「日期」当前页 2026/1/5（d/m/yyyy 显示 5/1/2026），东区 100 / 总计 100，镜像行 999 不在；默认告警下打开正常（无替换/修复弹窗阻塞） | WPS：`wps-render-10-dm-nomirror.png` |

### 3.3 截图资产清单

- WPS 渲染（WPS 引擎实开+RefreshTable 后经 `ExportAsFixedFormat` 导出，共 15 张）：
  `docs/pv2-win-wps-assets/wps-render-01-page-Q1.png`、`wps-render-02-sda-percent.png`、`wps-render-03-calc.png`、`wps-render-04-group-numeric.png`、`wps-render-05-group-date.png`、`wps-render-06-diff-date.png`、`wps-render-07-refresh-multi-p1.png`、`-p2.png`、`-p3.png`、`-p4.png`、`wps-render-08-respec-session.png`、`wps-render-09-imported-respec-p1.png`、`-p2.png`、`wps-render-10-dm-nomirror.png`、`wps-render-11-respec-out.png`。
- WPS GUI 受限留证：`docs/pv2-win-wps-assets/wps-gui-window-stuck-loading.png`。
- SheetPi 应用 UI 截图（headless Chrome 真实点 UI，共 12 张）：`docs/pv2-win-app-assets/app-01-notice-modified.png`、`app-01-notice-refreshed.png`、`app-01-notice-undo.png`、`app-02-panel-draft.png`、`app-02-panel-applied.png`、`app-03-page-Q1.png`、`app-04-sda-panel.png`、`app-04-sda-applied.png`、`app-05-calc-panel.png`、`app-05-calc-applied.png`、`app-06-group-draft.png`、`app-06-group-applied.png`。

### 3.4 像素级 WPS GUI 目检补做（第二轮，主人桌面会话在线后，2026-12-17）

- 环境：主人 RDP 桌面会话恢复在线（`qwinsta`: `rdp-tcp#0` 运行中），WPS GUI 窗口正常渲染。操作方式：`wps.exe /prometheus /et <自造副本>` 打开真实窗口；页签点击被任务管理器（主人已有前台窗口，未动它）挡住、orca `--restore-window` 报 `window_not_focused`，改用 COM `GetActiveObject('KET.Application')` 附着到**这个可见实例**切换工作表；orca 窗口截图即真实 WPS GUI 像素（非 COM 导出）。注意：后台窗口切页签不重绘，首批截图出现陈旧帧/黑帧，改用「最小化→还原（置前+强制重绘）+ `RedrawWindow`」后 17 张全部为真实渲染帧。
- 七项逐项（判定全部 ok；每项截图路径见下，均为 `docs/pv2-win-wps-assets/gui-*.png`）：

| # | 场景 | WPS GUI 实测（像素级） | 判定 | 截图 |
|---|---|---|---|---|
| 1 | 提示条刷新 | `07-refresh-multi`：源表 Sheet1 D2=220 在位；透视表1 东区 Q1 265 / 总计 1615（= SheetPi 刷新后），4 张表逐格一致；WPS 行序 东/西/南（SheetPi 东/南/西，既有行序差异）。SheetPi 侧「改源→刷新→值变→撤销」截图见 §3.2 表 1 行（app-01-*） | ok | `gui-07-refresh-multi-src.png`、`gui-07-refresh-multi-sheet-pivot1..4.png` |
| 2 | 字段面板改档 | `08-respec-session` 矩阵逐格 = SheetPi（东区 165/80/95/205/545 … 总计 1515）；`11-respec-out`（季度列→行 + 值区加数量求和）18 行×3 列：Q1 395/9、东区165/5、西区230/4 … 总计 1515/32 逐格一致；字段窗格 行=季度+区域、值=求和项:销售额+求和项:数量 | ok | `gui-08-respec-session-pivot.png`、`gui-11-respec-out-pivot.png` |
| 3 | 页字段筛选 | `01-page-Q1`：页字段行 季度/Q1，东区 260 / 西区 220 / 总计 480；字段窗格 筛选器=季度、行=区域、值=求和项:销售额；分析/设计页签出现（WPS 识别为透视表） | ok | `gui-01-page-Q1-pivot.png` |
| 4 | 值显示方式 | `02-sda-percent`：24.53%/33.02%/57.55%、20.75%/21.70%/42.45%、45.28%/54.72%/100.00% 逐格一致，0.00% 数字格式生效；`06-diff-date`：2026/1/5=-30、2026/2/11=60 一致；基准项 2026/5/1 与总计 WPS 显示空白（WPS 对差异档基准项/总计的既有展示语义，SheetPi 静态区记 0；另以 m3-date-diff / a2-calc-sda 复核 WPS 对基准项一律空白）、行序 WPS 1/5,5/1,2/11 | ok（展示差异既有） | `gui-02-sda-percent-pivot.png`、`gui-06-diff-date-pivot.png` |
| 5 | 计算字段 | `03-calc`：东区 260/26、350/35，西区 220/22、230/23，总计 480/48、580/58，总计列 610/61、450/45、1060/106 逐格一致；字段窗格 值=求和项:销售额+求和项:提成（计算字段「提成」被识别；总计列头 WPS 写「求和项:××汇总」，既有表头命名口径差异） | ok | `gui-03-calc-pivot.png` |
| 6 | 数值/日期分组 | `05-group-date`：1月300 / 2月300 / 3月900 / 4月600 / 总计 2100 逐月一致（行=分组字段「日期2」被识别）；`04-group-numeric`：总计 11 守恒，WPS 从数据最小值重建桶 → 30-79:4、80-129:5、130-179:1、180-200:1（各桶计数与其自身边界自洽；SheetPi 0 起点桶 0-50:1/50-100:5/100-150:3/150-200:2）＝既有建议级挂账「数值分组桶边界」 | ok（桶边界既有挂账） | `gui-04-group-numeric-pivot.png`、`gui-05-group-date-pivot.png` |
| 7 | 导入表刷新与改档写回 | `07` 两张导入表打开刷新后 = SheetPi（东区 Q1 265 / 总计 1615；按产品 甲315/乙330/丙405）；`09`：改档写回的导入表（层级 Q1 395/39.5、东区165/16.5、西区230/23 … 总计 1515/151.5，值区 销售额+提成，字段窗格识别「提成」）逐格一致；未改档的第二张导入表 甲620/乙490/丙405/总计 1515 一致 | ok | `gui-07-refresh-multi-sheet-*.png`、`gui-09-imported-respec-sheet-pivot1.png`、`gui-09-imported-respec-sheet-pivot2.png` |
| 附 | Z7（d/m 页字段无弹框） | `10-dm-nomirror`：默认告警（不抑制弹窗）下打开，**无替换/修复确认框**——打开帧即源表 Sheet1（日期列 d/m/yyyy 渲染 5/1/2026、5/2/2026、5/3/2026，东区 100/200、西区 300）；透视表页 页字段行 日期/2026/1/5、东区 100 / 总计 100，镜像行 999 不在 | ok | `gui-10-dm-nomirror-open.png`、`gui-10-dm-nomirror-pivot.png` |

- 结论：**7/7 ok（含 Z7 附加项），无新增阻断/应修**；确认的仅有文档已挂账的既有 WPS 口径差异：数值分组桶边界、WPS 行序、差异档基准项/总计空白展示、计算字段总计列头「汇总」命名。所有截图均为 WPS GUI 窗口的真实渲染像素；未碰主人真实文件（全部为 `temp/verify-pv2/win-wps/` 自造副本），检查完已关闭我开的 WPS 实例。

## 4. 结论与挂账

- 合并：`hz915/pv2-merge-main` 基于 GitHub main `19441d4`，merge commit `f37bea86`，零冲突；产品代码未动；未 push/未发版。
- 门禁：Windows 复跑与呱呱终态数字一致（tsc 0、`test-pivot-create` 1727/0、Node 27 套全绿、vite build 过、e2e 两跑 680/11 同单无透视 FAIL、probe s10 38/0、s12 44/0、s13 29/0、s15 18/2、s16 7/0、mutate_fix4 15/15 红、mutate_fix5 仅 M5b/M5h 无钉），仅 probe A 通过计数为 3202 vs 报告 3201（0 失败）。
- WPS：GUI 窗口因本机断开的 RDP 会话无法出画面，已用 WPS 自己的 COM 引擎实开 + RefreshTable + WPS 导出渲染完成 33/0 核对；确认的既有差异仅为文档已挂账的「数值分组桶边界」与「WPS 行序/差异档基准项空白展示」，无新增阻断/应修问题。
- 遗留：本机无 push、无 release。WPS 像素级 GUI 目检已在第二轮补做完成（§3.4，7/7 ok，17 张 `gui-*.png` 截图）。测试环境适配提交 `41b56f8b` 如需保持与 Mac 完全一致，可只 cherry-pick `f37bea86` + `6a4a6acd` 的产品/文档内容（产品代码不受该提交影响）。
