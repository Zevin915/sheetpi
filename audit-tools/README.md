# audit-tools · SheetPi 审计工具集

2026-11-23 独立审计（报告见仓库根目录 `独立审计报告-2026-11-23.md`）用到的方法和脚本，整理成可以再次运行的形式。
项目本身没有独立的测试目录（现有测试在 `scripts/` 下），所以单独放在这里，**不改动 `scripts/` 和 `src/` 里的任何文件**。
2026-11-24 按用户要求补做了真实模型测试，新增的工具见下面“真实模型与流式”一节，结论在报告的 §12。
2026-11-24 至 11-25 按用户要求修掉了报告里的问题，这一轮加的验收脚本和复核探针见下面“修复验收”，逐条状态和验证结果在报告的 §13。
2026-11-25 至 11-26 跟着日常功能批次和语音运行验证又加了一批探针，见下面“日常功能批次探针”；语音的验证结论在报告 §15.2、§15.5 和《语音助手方案.md》§12、§13。

> 各个探针本身以“发现并复现问题”为目的：输出是给人看的结论，不设通过/失败门槛；问题修复后，对应探针的输出应当变成“正常”。
> `probes/verify_fixes.py` 把其中一部分探针的预期值固化下来，加上 Node 测试和架构校验，逐条给出通过/失败的判定，可以当作回归测试来跑。

## 快速开始

前置条件：

| 需要 | 说明 |
|---|---|
| dev server | `pnpm dev`（默认 5188）。浏览器类工具都依赖 dev 构建才有的 `window.__SHEETPI__` 调试钩子 |
| Python 依赖 | 项目的 `.venv`（依赖在 `audit-tools/probes/requirements.txt`：`websocket-client`、`pytest`） |
| Node 侧 | `pnpm tsx`（项目自带） |
| Chrome | 默认路径 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，可用 `SHEETPI_CHROME` 改 |
| xmllint | macOS 自带（架构校验用） |
| LibreOffice | 可选，用于让真实表格软件读导出文件 |
| 网络 | 仅 `schema/prepare_schemas.py` 首次下载架构文件时需要（要走代理时设 `AUDIT_PROXY`） |
| 真实模型的 Key | 只有 `probe_real_model.py` 和复用它的 `run_real_model_watched.py` 需要，见“真实模型怎么跑”；其余工具都不调用模型 |

```bash
cd sheetx

# 0) 生成浏览器探针要用的输入文件
pnpm tsx audit-tools/node/mk-input.ts

# 1) 项目的 e2e（原件自带静音，含语音用例共 433 项；直接跑，不需要生成副本）
.venv/bin/python3 scripts/e2e.py
.venv/bin/python3 audit-tools/probes/mute_selfcheck.py   # 静音保证自检（6 项）：改过 harness 的 AUDIO_STUB 或启动参数后跑一次

# 2) 浏览器探针（全部 / 指定探针）
.venv/bin/python3 audit-tools/probes/probe_round1.py
.venv/bin/python3 audit-tools/probes/probe_round1.py P1_date_in_univer P14_page_iframe_same_origin

# 3) Node 侧检查（不需要浏览器）
pnpm tsx audit-tools/node/date.ts
pnpm tsx audit-tools/node/sharedq1.ts
pnpm tsx audit-tools/node/dv2.ts
pnpm tsx audit-tools/node/inspect.ts          # 依赖第 2 步跑过 P2 / P12 / P13

# 4) 导出文件合规性（首次先下载架构）
python3 audit-tools/schema/prepare_schemas.py
python3 audit-tools/schema/validate_xlsx.py --self-check
python3 audit-tools/schema/validate_xlsx.py <某个.xlsx>

# 5) 交给真实办公软件
pnpm tsx audit-tools/node/mk-office-fixtures.ts
bash audit-tools/office/lo_csv.sh audit-tools/.work/office/in/T2_dates_经SheetPi打开再保存.xlsx

# 6) 2026-11-24 新增（都不调用模型）
PROBE_WS_TIMEOUT=25 .venv/bin/python3 audit-tools/probes/probe_stream_crash.py S12_table_one_row   # AI 回复带表格时页面崩溃
.venv/bin/python3 audit-tools/probes/probe_formulas.py            # “公式验证”任务对整列引用返回 0
.venv/bin/python3 audit-tools/probes/probe_screenshot.py          # AI 截图工具给出的图
PROBE_WS_TIMEOUT=90 .venv/bin/python3 audit-tools/probes/probe_big_table_tasks.py T02_sql_query    # 单个任务在 6000 行表上的耗时
```

生成物一律写到 `audit-tools/.work/`（已在 `audit-tools/.gitignore` 里忽略）。

## pytest 回归

批量区域操作（clear-range / copy-range / move-region / shift-range / autofill-range）的引擎事实与任务层用例固化在 `probes/test_batch_ops.py`（共 102 条：B0 剪贴板 spike + 引擎事实 33 条，B1–B5 任务层 56 条，2026-12-15~16 修复轮补 13 条），对着 dev server + headless Chrome 跑：

```bash
.venv/bin/python3 -m pytest audit-tools/probes/test_batch_ops.py -q
# dev server 不在 5188 时带 SHEETPI_URL，例如 SHEETPI_URL=http://127.0.0.1:5189/
```

先按上面的快速开始装依赖（`pip install -r audit-tools/probes/requirements.txt`）并确保 dev server 在跑。用例只用自造数据，每个用例自己装载一份快照。

## 目录

```
audit-tools/
├── README.md
├── probes/                    浏览器探针（静音 headless Chrome + CDP）
│   ├── harness.py             通用骨架：启动（等调试端口就绪）、就绪判断、执行探针、保存结果、清理
│   ├── requirements.txt       Python 依赖（websocket-client、pytest）
│   ├── test_batch_ops.py      pytest 回归：批量区域操作的引擎事实与任务层用例
│   ├── verify_batch_ops_probe.py  批量区域操作的独立验证探针（25 条，只打印不断言、不进 89 条门禁；docs/verify-20261215-batch-ops.md 的复现用）
│   ├── verify_batch_ops_reverify_probe.py  批量区域操作的复验探针（21 条，只打印不断言、不进门禁；docs/verify-20261215-batch-ops.md §7 的复现用，含分组跟随的边界矩阵）
│   ├── probe_round1..8.py     审计过程中按时间顺序写的 8 轮探针（编号见下表）
│   ├── shots.py               UI 走查截图（主界面/侧栏/设置/弹窗/最小宽度/深色主题…）
│   ├── compare_refs.py        dev 与生产构建对照（@/#// 引用补全）
│   ├── make_e2e_muted.py      【已退役】以前由 scripts/e2e.py 生成“静音 + 去语音用例”的副本。2026-12-04 起原件自带静音，直接跑原件
│   ├── probe_real_model.py    真实模型的 13 个对话场景（会花额度；需要 Key）
│   ├── probe_stream_crash.py  伪造分段的流式响应，驱动应用自己的流式代码；崩溃监视 + 调试器抓栈
│   ├── probe_formulas.py      公式正确性（整列引用 × 公式验证任务 × 单元格）
│   ├── probe_screenshot.py    直接调用 AI 截图工具并存图
│   ├── probe_big_table_tasks.py  30 个常见任务/工具在 6000 行表上的耗时与主线程停顿
│   ├── probe_crash_replay.py  把一次真实会话的工具调用原样重放（带崩溃监视）
│   ├── run_real_model_watched.py  真实模型场景的带监视运行器（网络事件 + 心跳 + 崩溃事件 + CPU 采样）
│   ├── probe_fix_qa.py        修复轮验收：QA 复核发现的问题（会话恢复点、页面找回、连续建图不重叠）
│   ├── visual_audit.py        视觉走查：6 个主题逐个界面量文字对比度、查布局问题、截图
│   ├── companion_probe.py            AI 伴随：悬停→浮条→点建议→侧栏投递、单元格命中校准（2026-11-25 新增，见“日常功能批次探针”）
│   ├── companion_review.py           AI 伴随独立审核（140 项，按契约写、不看实现）
│   ├── companion_settings_probe.py   AI 伴随设置分组与持久化
│   ├── daily_probe.py                撤销/重做按钮、导出 CSV、底栏 Σ、行高/列宽对话框
│   ├── chart_wizards_probe.py        图表/汇总向导的标题行识别（before/after 对照）
│   ├── ai_tools_probe.py             AI 工具反馈：行高列宽 / 版面自检 / 建图可见性 / 写入与读取（七组 66 项，退出码自检）
│   ├── web_search_probe.py           联网搜索：DeepSeek 服务端工具的声明、过程卡片、多轮回传、开关（32 项，退出码自检）
│   ├── chart_layout_probe.py         图表：建图不重叠、拖动对齐（真实鼠标）、原地改图、缩放截图与恢复、删掉调试入口后图层仍跟随（五组 95 项，退出码自检）
│   ├── chart_size_probe.py           新建图表的大小随表格可视区域和缩放变（AI 建 / 界面向导建 / 50% 缩放 / 另一窗口大小，17 项，退出码自检）
│   ├── prod_overlay_probe.py         正式构建冒烟：没有调试入口，用真实键鼠建图、滚动、缩放，验证图表跟随（16 项，退出码自检；需先 vite build 到临时目录并起静态服务）
│   ├── feature_toggles_probe.py      设置 → 功能显示：54 个开关逐个验证“关掉消失、打开重现”，以及设置页本身的渲染、排法和即时生效（180 项，退出码自检）
│   ├── key_store_probe.py            DeepSeek Key 的本地保存：网页路径不变；注入 __TAURI_INTERNALS__ 桩模拟桌面壳，验证不读旧的 CryptoKey 记录、存取、重启后仍在、清除、磁盘上无明文（12 项，退出码自检）
│   ├── open_with_probe.py            「用 SheetPi 打开」：注入 __TAURI_INTERNALS__ 桩模拟桌面壳，验证系统交来的文件在冷启动、运行中都会打开且只打开一次，打不开时有提示（19 项，退出码自检）
│   ├── search_probe.py               查找替换与三个查找选项
│   ├── sheets_panel_probe.py         工作表面板：重命名/复制/上移/下移/护栏/快照回环/拖标签实测
│   ├── voice_probe.py                语音助手运行验证（静音套件：含实时对话 V9/V9b/V9c、语音选项 V9d、近音纠正 V9e、重复指令 V9f；真实链路 V13–V17、V19）
│   ├── storage_migration/            改名后的存储迁移端到端（真实桌面测试包，两次启动）：mig_e2e.py + mig1.js（种旧数据）+ mig2.js（核对）
│   ├── desktop_probe.py              桌面探针：真实桌面窗口（打包后的 WKWebView 测试包）里跑语音场景 D1–D6 和入口巡检
│   ├── layout_matrix_probe.py       布局矩阵：2 主题 × 5 尺寸 × 8 界面状态，查出窗 / 重叠 / 工具栏溢出 / 关键按钮不见 / 图表弹窗挤压
│   ├── edge_probe.py                边缘输入：空表逐个点工具栏按钮、怪字符、真实键入、数值边界、求和、一行表 / 全空列
│   ├── tabs_undo_probe.py           多标签隔离（内容 / 选区 / 撤销栈）+ 撤销重做边界（到底置灰、再按无害、新写入清重做栈）
│   ├── split_smoke.py                App.tsx 拆分冒烟（搬走的辅助代码仍工作）
│   ├── split3_smoke.py               App.tsx 拆分冒烟（搬走的 10 个弹窗 / 面板能打开，主界面尺寸不变）
│   └── verify_fixes.py        修复验收：一条命令跑完全部检查，逐条判定
├── fixtures/
│   └── identity-roundtrip.xlsx  “页面找回”探针用的样例（公式、日期、富文本、超链接、三张工作表）
├── node/                      Node 侧检查（直接 import 项目的 src/，不走浏览器）
│   ├── mk-input.ts            生成探针输入 input.xlsx / input.b64
│   ├── mk-identity-fixture.ts 生成 fixtures/identity-roundtrip.xlsx
│   ├── pick_colors.py         按 WCAG 公式算对比度，给各主题挑达标的文字色
│   ├── date.ts                日期时区偏移
│   ├── formula.ts             公式平移改坏表名 / CSV 导出原始值 / 数值边界
│   ├── sharedq1.ts            导入共享公式时表名被改坏
│   ├── dv2.ts                 空白格上的数据校验丢失
│   ├── renamechart.ts         工作表改名后图表丢失
│   ├── chart_xml.ts           打印新建图表的 chart XML
│   ├── inspect.ts             应用保存路径核对（定义名/批注/表名/颜色/CSV 文件名）
│   ├── verify_fixes.ts        修复验收的 Node 侧纯逻辑检查（verify_fixes.py 第一步调用；也可单独 `pnpm tsx` 运行）
│   ├── pkgcheck.ts            生成“典型导出文件”供架构校验
│   └── mk-office-fixtures.ts  生成交给 WPS / LibreOffice 检查的文件
├── schema/
│   ├── prepare_schemas.py     下载 ECMA-376 架构并做成 xmllint 可用的入口
│   └── validate_xlsx.py       对 xlsx 各部件做架构校验
├── office/
│   └── lo_csv.sh              LibreOffice 无头转 CSV（看真实软件读出的显示）
└── evidence/                  审计当时的输出（报告里引用的证据）
    ├── results/               8 轮探针、真实模型场景、公式、截图、大表任务、流式剧本的结果 JSON 与日志
    ├── logs/                  静音 e2e、cargo test、项目自带测试套件、工具搬迁后的全量重跑、崩溃重放、流式崩溃日志
    │   └── real_model/         带网络监视的真实模型会话时间线（含崩溃的那几次）
    ├── screenshots/           UI 走查截图
    ├── node/                  Node 侧检查的输出
    └── office/                架构校验输出、LibreOffice 输出、WPS 人工检查记录
```

## 探针索引

编号前缀对应文件：`P` = probe_round1，`Q` = round2，`R` = round3，`S` = round4，`T` = round5，`U` = round6，`V` = round7，`W` = round8。
“审计时结果”是 2026-11-23 当天代码的表现；❌ = 发现问题，✅ = 正常，🔎 = 仅收集信息或作为对照。

### 第 1 轮 · 核心数据链路

| 探针 | 验证什么 | 审计时结果 |
|---|---|---|
| P1_date_in_univer | 真实 Excel 形态的日期在应用里显示成什么 | ❌ 13:30 显示为 21:30；21:00 变成次日 05:00 |
| P2_app_path_snapshot | 把应用保存路径得到的快照落盘 | 🔎 交给 `node/inspect.ts` 核对（结论：定义名等保留 ✅，空白格校验丢失 ❌） |
| P3a_close_active_new_doc_with_content | 关闭有未保存内容的活动标签 | ✅ 弹确认 |
| P3b_close_background_dirty_tab | 关闭有未保存修改的后台标签 | ❌ 不弹确认直接关闭；后台标签没有未保存标记 |
| P4_formula_bar_stale_enter_fills | 公式栏回车是否写满大选区 | 🔎 是（800 格被写满）；“显示过期内容”见 Q03 |
| P5_cmdenter_fill_no_relative_shift | ⌘Enter 填满选区 | ❌ 公式原样复制，不平移相对引用（B2、B3 都是 `=A1*10`） |
| P6_formula_write_task | AI 任务 `formula-write` | ❌ 同上，C3 得到 `=SUM(A2:B2)` 而不是 `=SUM(A3:B3)` |
| P7a_chart_create_dirty_and_tab_switch | AI 新建图表后切标签再切回 | ❌ 不标记未保存；切回后图表消失 |
| P7b_chart_create_via_toolbar | 工具栏新建图表后切标签再切回 | ❌ 同上 |
| P7c_animate_create_tab_switch | 新建动画后切标签再切回 | ❌ 同上 |
| P8_sort_then_undo | 排序后 ⌘Z | ❌ 无法撤销 |
| P9_summary_text_in_value_column | 汇总表的值列里有文本 | ❌ 各分组 `#VALUE!`，总计却正确 |
| P10_summary_date_key_label | 汇总表按日期列分组 | 🔎 被 Q04a/b/c 取代 |
| P11_mark_duplicates_multicol | 多列标记重复值 | ❌ 空行互相被判成重复（“ab\|c 与 a\|bc 撞键”已不存在，见 Q05a） |
| P12_rename_invalid_sheet_name | 工作表名不合法时导出 | 🔎 见 `node/inspect.ts` |
| P13_format_set_unvalidated_color | AI 传入颜色名 | 🔎 见 `node/inspect.ts` 与 `schema/validate_xlsx.py` |
| P14_page_iframe_same_origin | 页面脚本能否访问主应用 | ❌ 能读 localStorage、IndexedDB、单元格内容 |
| P15_permission_bypass_legacy_tool | AI 权限确认能否被旧工具名绕过 | ❌ `delete_sheet` 不弹确认直接删（完整矩阵见 S01） |
| P16_fast_rule_unanchored | “先不要美化表头”这类否定句 | ❌ 见 Q07 |
| P17_scroll_position_after_tab_switch | 切回未修改的标签 | ❌ 滚动位置归零 |
| P18_sql_task_silent_truncation | AI SQL 任务对大表 | ❌ 6000 行只统计了 4999 行，没有任何提示 |
| P19_text2num_perf | 文本转数值 5000 格耗时 | ✅ 291ms |
| P22_copy_event_fallback | 合成 copy 事件写出的剪贴板内容 | 🔎 参考；真实剪贴板见 Q16 |
| P24_encrypted_xlsx_error | 打开加密文件时的报错 | 文案是英文技术信息 |
| P35_numeric_column_index_semantics | 用数字指定列 | ❌ 按 1 基解析，与 AI 手册“0 基可用”矛盾 |
| P37_formula_evaluate_undo_pollution | AI 公式验证后的第一次 ⌘Z | 撤销的是 AI 的暂存格，不是用户的上一步 |

### 第 2 轮 · 改进方法后的复核

| 探针 | 验证什么 | 审计时结果 |
|---|---|---|
| Q01_initial_blank_tab_close_no_confirm | 应用启动后的第一个标签页，输入后关闭 | ❌ 不弹确认 |
| Q02_close_after_search_detaches_snapshot | 搜索后输入再关闭 | ✅ 弹确认（这个探针没有真正触发它想测的路径，仅作参考） |
| Q03_formula_bar_shows_stale_cell | 选区 > 500 格时公式栏显示什么 | ❌ 显示上一个单元格的内容；此时回车把它写满整个选区 |
| Q04a_summary_plain_numeric_key | 汇总表按数字列分组（对照） | ✅ |
| Q04b_summary_date_formatted_key | 汇总表按日期列分组 | ❌ 每个分组都是 0.00，总计正确 |
| Q04c_summary_text_date_key | 汇总表按文本日期分组（对照） | ✅ |
| Q05a_mark_duplicates_collision_only | `ab\|c` 与 `a\|bc` 是否撞键 | ✅ 不撞（上一轮报告的这个问题已修复） |
| Q07_fast_rule_unanchored | 本地快速指令的匹配 | ❌ “先不要美化表头…”照样美化了，且没有调用模型 |
| Q08_text2num_undo_granularity | 文本转数值后的撤销粒度 | ❌ 300 格需撤销 300 次 |
| Q09_chart_is_static_snapshot | 改了数据，图表变不变 | ❌ 图表像素完全不变 |
| Q10_group_not_shifted_by_insert_rows | 分组后插入行 | ❌ 分组范围不随行下移 |
| Q11_search_uses_raw_not_displayed_value | 查找 `12.50%`、`2024-01-01`、`1,234,567.50` | ❌ 三个都找不到（只匹配原始值） |
| Q12_date_extract_on_plain_amounts | 对普通金额列做日期提取 | 把 45000 当成 2023 年，没有任何提示 |
| Q13_pages_leak_across_same_named_workbook | 同名的新文档 | 继承了旧文档的页面 |
| Q14_sort_corrupts_unquoted_sheet_refs | 排序含 `Q1!A1` 引用的公式 | ❌ 引用被改成 `#REF!` / `Q2`（干净的数据见 V01） |
| Q15_same_sort_with_quoted_sheet_refs | 同上，表名带引号（对照） | ✅ |
| Q16_real_clipboard_copy_paste | 真实系统剪贴板的复制粘贴 | ❌ 公式变数值、加粗丢失（headless Chrome 下测得，建议在普通窗口复核） |

### 第 3–8 轮 · 调试、对照与补充

| 探针 | 验证什么 | 审计时结果 |
|---|---|---|
| R01_initial_tab_keyboard_then_close | Q01 的键盘输入路径 | ❌ 状态栏显示“未保存”，关闭仍不确认 |
| R02_mark_duplicates_debug | 重复值判定的输入与选区 | 🔎 输入确认无误 |
| S01_permission_model_matrix | 6 种 AI 操作在默认“自主”模式下的确认情况 | ❌ 见报告；`task` 的 delete-sheet / save 会确认，旧工具名 delete_sheet / save 以及删行类任务不确认 |
| S02_sort_unquoted_sheet_ref_numeric | 公式列不在排序选区内（对照） | ✅ |
| S03_mark_duplicates_runtime_log | 记录重复值判定实际调用了什么 | 🔎 |
| T01_status_bar_two_sums | 底部状态栏 | 原生“求和”与胶囊求和同时显示且数值不同 |
| T02_chart_wizard_header_detection_with_date_column | 图表向导能否识别含日期列的表头 | ✅ |
| T03_sort_sheet_named_like_cell_ref / U01_sort_when_formula_column_is_inside_selection | 排序方向恰好不移动任何行（对照） | ✅ |
| U02_ai_chart_params | AI 建图表时 valueCols 传列名 / 字母 / 序号 | ❌ 传列名、字母、1 基序号都失败，只有 0 基相对序号可用 |
| U03_dark_theme_shots / T04_dark_theme_shots | 深色主题截图 | 🔎 对比度约 2.0:1，侧栏不跟随深色 |
| V01_sort_asc_rows_actually_move | 升序排序使行真正移动 | ❌ `=Q1!B2*10` 变成 `=#REF!!B2*10`、`=Q2!B3*10` |
| V02_chart_without_valueCols_blank | AI 建图表不指定数值列 | ❌ 返回“成功”，实际是空图 |
| V03_dark_selection_shots / W01_dark_readability_imported_file | 深色主题下选区内/外的文字 | 🔎 |
| R03_permission_model_matrix / R04_sort_unquoted_sheet_ref_numeric | S01 / S02 的早期版本 | 已被取代，保留仅为完整 |

（Q06 是 S01 的早期版本：假模型会重复触发同一个工具调用，跑满 30 轮后超时，已从脚本中移除。）

2026-11-24 修复轮新增或修正的探针：

| 探针 | 验证什么 |
|---|---|
| Q17_selection_does_not_mark_dirty | 修复轮新发现：只改变选区、滚动、切换工作表不应把文档标成“未保存”，改列宽仍然要标 |
| P38_page_capture_full_page | 修复轮新发现：页面沙箱收紧后整页截图退化成“只截第一张图”，修好后应截到整页 |
| Q16_real_clipboard_copy_paste | 修正了点击目标（原来点到了 0×0 的隐藏测量画布，表格没有获得焦点），修好后能正确验证复制粘贴是否保留公式和格式 |

## 修复验收（2026-11-24 新增）

报告里每条问题对应的检查和“修好之后应该是什么值”都固化在验收脚本里，一条命令跑完，逐条列出通过还是没通过：

```bash
.venv/bin/python3 audit-tools/probes/verify_fixes.py               # 全部（约 5–8 分钟；不调用模型、不出声）
.venv/bin/python3 audit-tools/probes/verify_fixes.py 1.1 1.2 2.4   # 只跑这些条目
.venv/bin/python3 audit-tools/probes/verify_fixes.py --list        # 只列出有哪些检查
```

它跑六类检查：Node 侧纯逻辑检查（`node/verify_fixes.ts`）、项目自带的 Node 测试（`scripts/test-convert.ts`、`scripts/test-regressions.ts`，以及修复轮新增的 `scripts/test-regress-markdown.tsx`、`test-regress-assistant.ts`、`test-regress-files-summary.ts`）、导出文件的 OOXML 架构校验、浏览器探针（预期值写在脚本的 `PROBES` 里）、界面走查截图（工具栏溢出和深色主题画布的对比度）、文字对比度（浅色、深色主题的全部界面，见下面“视觉走查”）。结果同时保存在 `.work/out/verify/last_run.json`。有一条未通过时退出码是 1。

验收通过只说明这些检查项过了；真实模型下的表现要另跑“真实模型与流式”里的场景，语音和桌面端的运行行为需要对应的环境。

### 视觉走查（2026-11-25 新增）

用户反馈“有些浅灰色的字看不清”，于是写了 `probes/visual_audit.py`：切换 6 个主题，把主要界面（主界面各条栏、智能侧栏的几种状态、设置的各个页签、帮助中心、结构面板、图表弹窗和汇总表弹窗、页面浮层、右键菜单、工具栏和格式栏上每个按钮打开的弹层）逐个打开，量每个界面里可见文字的对比度，找布局问题（被截断的文字、超出窗口的元素、小于 24×24 的点击目标、互相重叠的按钮），并截图。全程静音，不打开语音面板。

```bash
.venv/bin/python3 audit-tools/probes/visual_audit.py                      # 全部主题，约 7 分钟；浅色和深色带截图
.venv/bin/python3 audit-tools/probes/visual_audit.py --themes light dark  # 只跑这些主题
.venv/bin/python3 audit-tools/probes/visual_audit.py --no-shots           # 不截图，只量
VA_OUT=audit-tools/.work/out/visual_audit_after .venv/bin/python3 audit-tools/probes/visual_audit.py   # 改完再量一遍
python3 audit-tools/node/pick_colors.py                                   # 各主题文字色的现状和达标的替代色
```

判定标准是通用的可读性标准：正文 4.5:1，大字（不小于 24px，或不小于 19px 且加粗）3:1。禁用状态的按钮不算（它们本来就半透明）。正常状态下只要有一处不达标，退出码就是 1；`verify_fixes.py` 的“视觉”一项用的就是这个判定（只跑浅色和深色）。

| | 界面状态 | 可见文字 | 正常状态不达标 |
|---|---|---|---|
| 修改前（2026-11-25 上午） | 228 | 6773 | 1833 |
| 修改后 | 228 | 6779 | 0 |

修改前的 1833 处主要是：第三级文字色 `#9aa1ab` 在白底上只有 2.6:1（六个主题都类似，约占四分之三）；四季主题主按钮上的白字只有 3.3–4.2；“未保存”的小圆点是 8px 的橙色，只有 1.9；结构面板未命名的行被整体调到 55% 不透明度（1.6:1）；深色主题下占位文字和输入框不搭。对应的修改在 `src/App.css`，说明见 `DESIGN-SPEC.md` 的 v2.7。

这次没有动的（要动布局或字号，留给你定）：侧栏和结构面板里大量 9–10px 的小字；点击目标偏小的按钮（标签的关闭按钮、侧栏底栏的状态项等，走查报告里有清单）；图表向导和汇总表向导在“选区上方有一行合并的大标题”时会把真正的表头行当成数据。

走查时顺带发现并修掉的问题：百分比、日期、时长格式的列做图是空图（表格引擎对带数字格式的单元格，`getValues()` 返回的是显示文本）。建图和向导的字段类型判断改用 `getCellDatas()` 取原始数值，回归测试在 `scripts/test-regressions.ts` 的 `testChartRawValues`。改完之后要补一条规则：日期格式的列默认不自动选为数值系列（它的原始值是一串四万多的序列号，当分类更常见），否则向导的默认图表会比修改前还差——这一点是复看截图时发现的。手动选日期列照常能画。

局限：背景色是按 CSS 算出来的，渐变底、图片底只能近似；画布里的单元格文字（深色主题的画布对比度由 2.22 那一项用截图取样）和页面 iframe 里的内容不在范围内；“超出窗口”会把可滚动区域里的元素也报出来，要人工看。

### 修复轮里新发现的问题（修1–修11）

修复和 QA 复核的过程中又发现了 11 个问题，按发现顺序编号为“修1–修11”，都在同一轮修掉，并各自加了检查：

| 编号 | 问题 | 怎么发现的 | 在哪里检查 |
|---|---|---|---|
| 修1 | 只改变选区、滚动、切换工作表也会把文档标成“未保存” | 一直存在，收紧“关闭前确认”（1.3）后暴露出来 | `probe_round2.py` 的 `Q17_selection_does_not_mark_dirty` |
| 修2 | 页面导出 PNG / AI 整页截图不可用 | 收紧页面沙箱（1.6）后，页面内截图的方案走不通；改成页面把 DOM 序列化交给宿主，宿主在禁用脚本的同源隐藏框架里截图 | `probe_round1.py` 的 `P38_page_capture_full_page` |
| 修3 | 多工作表的小文件被误判成“大文件”（39 张表算成 101 万格） | QA 第一轮，是修复引入的回归 | `node/verify_fixes.ts`（修3） |
| 修4 | 会话恢复点：一个标签的快照过大时，整批标签都不保存 | QA 第一轮 | `probe_fix_qa.py` 的 `Fix1`；`scripts/test-regress-files-summary.ts` |
| 修5 | 页面找不回：按文件句柄打开的文件，标签 key 每次都会变，重开同一个文件时页面没了 | QA 第一轮；复核时又发现“另存为”之后、桌面端文件换了目录之后两种情形 | `probe_fix_qa.py` 的 `Fix2`–`Fix5`、`Fix7`、`Fix8`；`probe_round2.py` 的 `Q13` |
| 修6 | 多张“目录 / 查找结果”表导出后重新打开，只有一张的“打开”有效 | QA 第一轮 | `scripts/test-regressions.ts`（多目录导出与重新导入） |
| 修7 | 连续建图时后一张盖住前一张 | 真实模型测试（`RM09`、`RM12`） | `probe_fix_qa.py` 的 `Fix6` |
| 修8 | 恢复点写入失败时没有任何提示，用户以为刷新后能恢复 | 核对修4 时发现 | `probe_fix_qa.py` 的 `Fix2`（`sessionSaveFailToast`） |
| 修9 | 只改了页面的标签，连续两次页面操作后关闭会多弹一次“未保存”确认 | QA 第二轮 | `probe_fix_qa.py` 的 `Fix9` |
| 修10 | 只改了页面、且标签快照被内存回收之后关闭，也会多弹一次确认 | QA 第二轮 | `probe_fix_qa.py` 的 `Fix10` |
| 修11 | 只改了页面、刷新页面（会话恢复）之后关闭，也会多弹一次确认；刷新后被内存回收再关闭同样 | QA 第三轮、第四轮。修的时候探针还拦下了一个会丢页面的写法（见下） | `probe_fix_qa.py` 的 `Fix11`；`scripts/test-regress-files-summary.ts` |

`probe_fix_qa.py` 单独运行：

```bash
.venv/bin/python3 audit-tools/probes/probe_fix_qa.py                   # 全部 11 个
.venv/bin/python3 audit-tools/probes/probe_fix_qa.py Fix1_session_partial_save   # 只跑一个
```

| 探针 | 检查什么 |
|---|---|
| `Fix1_session_partial_save` | 一个 55 万格的脏标签 + 几个小标签：小标签都进了恢复点，只跳过大标签，提示里写明是哪一个 |
| `Fix2_pages_survive_save_reopen` | 用 `fixtures/identity-roundtrip.xlsx` 走真实的“解析 → 改单元格、输入公式 → 保存 → 关闭 → 重新打开”：页面还在，旧的身份索引已清掉；顺带检查恢复点写入失败时有提示（修8） |
| `Fix3_pages_same_name_no_mix` | 同名、内容不同的另一份文件不会认领页面；重新打开原来的文件，页面回来 |
| `Fix4_no_identity_close_confirms` | 读不到文件大小时，关闭带页面改动的标签要弹确认 |
| `Fix5_pages_reopen_path_doc` | 对照：桌面端按路径打开的文档，重开后页面还在 |
| `Fix6_chart_no_overlap` | AI 建 3 张、工具栏建 3 张图，锚点换算成像素矩形后两两不相交；另一张表上的图表不会被挤走 |
| `Fix7_pages_survive_save_as` | 工具栏“另存为”之后，打开另存为出来的文件页面还在，原文件不再带这些页面 |
| `Fix8_pages_follow_moved_path_doc` | 桌面端文件换了目录后重开，页面还在；别的文件看不到 |
| `Fix9_no_false_confirm_after_page_ops` | 只改了页面的标签：连续建两张页面、建完改名，关闭都不弹确认，页面都在；先改单元格再建页面则要弹确认 |
| `Fix10_evicted_page_only_close` | 只改了页面、快照被内存回收之后关闭不弹确认，页面能找回 |
| `Fix11_no_false_confirm_after_refresh` | 只改了页面、刷新页面（会话恢复）之后关闭不弹确认，页面能找回——包括“还没被打开过的后台标签”和“先被内存回收再关闭”两种情形；对照：只改了单元格的标签刷新后关闭仍要弹确认。这个探针会刷新页面，排在最后 |

注意：
- `Fix1` 必须在干净环境里跑（排在文件最前面）。后面几个探针用假的文件句柄（里面带函数），存不进 IndexedDB，会让会话恢复点的写入失败——真实浏览器的文件句柄可以存，这是测试手法的产物，不是产品缺陷。
- 修11 的做法是把“这个标签只是因为页面而带脏”也记进会话恢复点（`SessionDoc.pagesOnly`），刷新后恢复这个标记。修的过程中 `Fix11` 拦下过一个会丢页面的写法：刷新恢复出来的后台标签还没被打开过，内存里没有它的页面列表，关闭时如果直接写一个空列表，会把已经存好的页面盖掉。现在的做法是：先从它自己的快照里拿页面列表，快照被内存回收了就先取回来；实在拿不到就不写（页面在上次改动时已经落盘）。
- `Fix11` 开头会把前面探针留下的标签全部关掉，否则恢复点写不进去（原因同上一条：前面探针用了带函数的假句柄）。
- 页面的“文件身份”是文件名 + 文件大小 + 前 3000 个非空单元格的内容指纹，不含修改时间。所以文件被外部程序改过之后旧页面找不回来；内容完全相同的副本会看到同样的页面。这两点是已知并接受的做法。

## 日常功能批次探针（2026-11-25 至 11-26 新增）

这一批探针跟着 11-25/26 的功能走，每个文件一条命令。**跑之前显式传 `SHEETPI_URL` 指向存活的 dev server**（部分脚本有默认端口，但端口不一定和你的一致）；跑全套时建议前面加 `caffeinate -i`，防止机器休眠把浏览器探针打断。浏览器一律经静音 `harness.py` 启动，不打开语音面板（`voice_probe.py` 的真实链路几项除外）。

```bash
SHEETPI_URL=http://localhost:5188/ caffeinate -i .venv/bin/python3 audit-tools/probes/…
```

**Node 版本（2026-11-30）**：Node 测试套件和质量门要用 Homebrew 的 Node 26（`/opt/homebrew/bin/node`）。如果在 WorkBuddy 里跑，它自带的 Node 22.22.2 会排在 PATH 最前，`test-regress-markdown.tsx` 会在 worker 里报 `Unknown file extension ".tsx"`（tsx 4.23 + Node 22 的已知问题），连带验收 1.10 失败。跑法：`WBFREE="$(echo "$PATH" | tr ':' '\n' | grep -v 'workbuddy/binaries' | paste -sd: -)"; env -u NODE_OPTIONS PATH="$WBFREE" …`。另外 WorkBuddy 的批量删除保护会拦下 Vite 的 `--emptyOutDir`（超过 50 个文件），跑质量门前先把 `audit-tools/.work/dist-prod*` 改名挪开。

**桌面探针的启动方式和时机（2026-11-30）**：探针直接执行测试包主程序并显式传环境变量（不抢焦点）。**不要用 `open --env`**——在本机这条路的 `--env` 到不了进程，测试入口读不到脚本就静默返回。锁屏下也能跑（实测 77 项全过），只是定时器偏慢、断言偶发超时不好判读，默认在锁屏时退出（退出码 3），`SHEETPI_PROBE_IGNORE_LOCK=1` 可越过；结果文件 60 秒内不出现就提前结束并说明原因。D6「关闭面板后释放麦克风」的判定全走 `MediaStreamTrack.prototype.stop`、按轨道查表（不依赖实例覆盖，原因见脚本内注释），连跑 16 次零失败。

**浏览器语音探针（`voice_probe.py`，无头 Chrome）要在屏幕解锁时跑**：锁屏下 Chrome 假麦克风设备的 `getUserMedia` 挂起、页面内 AudioContext 的音频回调几乎不触发（30 秒 1 次，反节流开关无效）。真实链路（`VOICE_PROBE_REAL=1`，V13–V17、V19）锁屏下必然失败；`run_live` 检测到锁屏会自动改用页面内 PCM 假麦克风，但也只能让监听器启动。**用 `PROBE_ONLY` 跑子集时要带上 `S1_plant_key`**，否则语音按钮因无 Key 不启动。
| 探针 | 验什么 | 怎么跑 |
|---|---|---|
| `companion_probe.py` | AI 伴随全链路：真实鼠标悬停 → 浮条 → 点建议 → 侧栏投递（假模型数请求）；单元格命中校准（滚动 / 非整像素滚动 / 改行高列宽 / 隐藏行列 / 冻结 / 缩放 80% 与 150%，对照 Univer 自己的命中链，缩放另加真实点击对照）；抑制条件、设置开关、冷却分档、页面内浮条、对比度、Esc、轮询不常驻 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/companion_probe.py`；`PROBE_ONLY=01_图表,06_…` 只跑部分 |
| `companion_review.py` | AI 伴随的独立审核（140 项）：按契约写、不看实现，只认 `.companion-strip` 等选择器和 `__SHEETPI__.companion` 钩子；全部用 CDP 真实鼠标事件 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/companion_review.py [步骤名…]`；输出 `ok:` / `FAIL:` 行，截图在 `evidence/results/companion_review/` |
| `companion_settings_probe.py` | 「设置 → 智能 → AI 伴随」分组：位置（“交互”之后、“上下文”之前）、触发时机分段按钮、六类对象复选框、tellAi 开关；点击后 `sheetx.ai.prefs.v1` 的 `companion` 字段跟着变、刷新后保持；深浅主题截图 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/companion_settings_probe.py` |
| `daily_probe.py` | 日常小功能：撤销 / 重做按钮（置灰与撤销栈）、导出 CSV（内容与 BOM）、底栏 Σ 写入位置推断、行高 / 列宽对话框；浅 / 深色截图 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/daily_probe.py`；只跑部分：末尾跟 `undo_redo export_csv` 等名字 |
| `chart_wizards_probe.py` | 图表 / 汇总向导识别标题行：带合并大标题的选区建出的图分类是真表头、标题取大标题；去掉标题行与改动前一致（回归对照）；日期列默认行为不变；汇总表字段名与类型徽标跳过标题行；组合图双数据标签截图 | 改代码前后各跑一遍对照：`CHART_WIZARDS_PHASE=before SHEETPI_URL=… PROBE_OUT=… .venv/bin/python3 audit-tools/probes/chart_wizards_probe.py`，改完 `CHART_WIZARDS_PHASE=after` 再跑 |
| `ai_tools_probe.py` | AI 工具反馈（2026-11-26）：行高列宽不传 target 也按写法判断行 / 列、`auto` 按内容自适应、版面自检 `layout-check` 只读且报得出被裁的行 / 被截的列、建图不压数据（右侧放不下就放数据下方）、建在别的表上自动切过去、落在屏幕外自动滚到图、`chart-create` / `chart-list` 按图框实际占比报告可见性、`screenshot` 按 id 截指定的图；写入的左上角支持 A1 写法并回实际写入的区域、新增只读的 `read-range`、建图遇到第一行不是表头时报错带第一行的实际值。结果里每个布尔值都是断言，有 false 时退出码为 1 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/ai_tools_probe.py` |
| `web_search_probe.py` | 联网搜索（2026-11-26）：页面里拦下 `/chat/completions`，按真实接口录下的结构回放流式响应（`server_tool_event`、最后的 `server_tool_calls` 与 `annotations`）。核对开关打开时请求里确有 `deepseek_web_search`、`deepseek_read_url` 两项且与函数工具并存、能力手册说明“已开启”；回复前的过程卡片（关键词、来源链接新标签页打开、次数、引用条数）；下一轮请求的历史带着搜索记录（含 signature）和引用，函数调用那一轮同样带上；输入框上方按钮关闭后偏好落盘、不再声明、手册改口；设置页开关与按钮同步；deepseek-v4-pro 不声明；普通回答不出卡片。不调真实接口 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/web_search_probe.py` |
| `chart_layout_probe.py` | 图表四件事（2026-11-26）：八种建图顺序（AI 建 / 界面向导建 / 导入的两格锚定图）后一张不压前一张、上下排留间距；用 CDP 真实鼠标拖动图表——靠近别的图表吸到边、紧挨着放留 24 像素间距、出现参考线、离得远不吸、Esc 取消、放下后格子位置和格内偏移写进模型，工作表缩放到 60% 再来一遍；`task(chart-update)` 原地改图（只改类型时堆叠 / 平滑 / 数值列 / 外观都在，取消堆叠，换范围，聚合 avg / sum / 关，导入的图，不带 id 改最近一张，找不到 id 报错，配色真的换颜色，空区域建图报错）；`screenshot` 的 `zoom`（缩小、放大、fit 装不下自动降档、上下限 0.4 / 2.5、看不懂的不缩放、每次截完精确恢复缩放和滚动，工具报错也恢复）；图表图层在 40% / 60% / 150% 下都压在同样的格子上。运行中弹出对话框会被记下并关闭（计入失败）。探针里的 Esc 在页面内派发（无头 Chrome 经 CDP 收到 Esc 后动画帧不再触发） | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/chart_layout_probe.py`；2026-11-27 加第 5 组 `no_hook_follow`（12 项）：建好图表和图片后删掉 `window.__SHEETPI__` 模拟正式构建，用真实滚轮和缩放控件验证图层仍跟随——正式包里图层曾因为读引擎时走调试入口而钉在原地 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/chart_layout_probe.py` |
| `chart_size_probe.py` | 新建图表大小（2026-11-27）：AI 建图和界面向导建图的大小都等于“可视宽 42% × 可视高 58%（屏幕上夹 320×210 ~ 900×540）÷ 缩放，再夹 240×160 ~ 1400×900”（公式在探针里独立实现一份）；1440×900 窗口约 605×369，50% 缩放时表上大小翻倍、屏幕比例不变，1900×1100 窗口约 798×485；建出来的图完整落在可视区域里。另开一个 1900×1100 的浏览器对比 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/chart_size_probe.py` |
| `prod_overlay_probe.py` | **正式构建**上的冒烟（2026-11-27，用户试用打包的桌面版后发现图表不跟随滚动 / 缩放）：页面里没有 `window.__SHEETPI__`（先断言这一点），数据靠真实键入（点单元格、`Input.insertText`、Enter），点工具栏「插入图表」和弹窗按钮建图，对画布发滚轮事件，用右下角缩放控件缩到 80%。断言图表跟着滚动、滚回原位（±2 像素）、宽高变成 0.8 倍、左上角仍压在锚点上、缩回后恢复。去掉修复时 16 项里 8 项失败 | 先 `pnpm exec vite build --outDir audit-tools/.work/dist-prod-overlay --emptyOutDir` 并 `python3 -m http.server 5197 --bind 127.0.0.1 --directory audit-tools/.work/dist-prod-overlay`（跑完停掉），再 `SHEETPI_URL=http://127.0.0.1:5197/ .venv/bin/python3 audit-tools/probes/prod_overlay_probe.py` |
| `feature_toggles_probe.py` | 设置 → 功能显示（2026-11-27，开关从 27 个补到 54 个）：注册表里每个开关都有对应的界面选择器，逐个验证三相——默认可见、只关它（对应元素消失）、只开它（重新出现），54 个全部通过；另验证设置页本身：复选框与注册表一一对应、默认全选、分组标题和组说明正确、细分项缩进；在设置里点掉「水平对齐」按钮立即消失，「恢复全部默认」后回来。全程不点语音助手的麦克风 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/feature_toggles_probe.py`；2026-11-27 又补排法断言（9 项）：带细分开关的成一族——总开关单独一行，细分开关缩进在正下方并有竖线连着，15 个细分开关都在族里，一级开关在每组里只占两列，面板不横向溢出 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/feature_toggles_probe.py` |
| `key_store_probe.py` | DeepSeek Key 的本地保存（2026-11-27，用户在桌面版遇到「想要使用钥匙串」的系统提示之后）。先用网页模式验证原路径没变（v1 密文 + 持久化的 CryptoKey，读写得回）；再用 CDP 预先注入 `window.__TAURI_INTERNALS__` 桩并刷新模拟桌面壳：能识别桌面模式；启动时把上一步留下的“钥匙串版”存档丢掉；再布置一次旧存档，读取时不读那条 CryptoKey 记录（拦截 `IDBObjectStore.prototype.get` 记录被读取的键名——Chromium 里没有钥匙串，用这个代表“不碰钥匙串”）；桌面路径保存、读取得回，密钥是普通字符串、不产生 CryptoKey 记录；localStorage 和 IndexedDB 里都没有明文；刷新后仍在；清除后全部删光。探针第一版就抓到一个真问题：`loadApiKey` 里取密钥的那一行还是直接读 CryptoKey 记录 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/key_store_probe.py` |
| `open_with_probe.py` | 「用 SheetPi 打开」（2026-11-27，用户在访达的「打开方式」里找不到 SheetPi——应用没有声明能打开 xlsx / csv）：用 CDP 预先注入 `window.__TAURI_INTERNALS__` 桩并刷新模拟桌面壳，桩只实现这条路上用到的调用（事件监听的登记、`sheetx_take_open_paths`、`plugin:fs` 的 stat / read_file）。验证：网页模式没有桌面壳、不受影响；冷启动——上次会话的标签先恢复，队列里的文件随后打开并成为当前标签，内容读得出来、进了最近打开；运行中——发 `sheetx://open-requested` 后新文件打开成当前标签，原有标签都在；文件打不开——出现「打开失败」提示、不新增标签；每条路径只交出一次、没有重复标签。探针第一版有 3 项失败是它自己的预期错了（以为新开页面时的空白「工作簿1」标签会消失），改成按基线标签数来数。真机上“访达 → 打开方式”这一段（系统把文件交给应用、Rust 收到事件）要另测 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/open_with_probe.py` |
| `search_probe.py` | 查找替换：查找弹窗、命中口径、「下一个」定位；替换一处（值 / 类型 / 样式，⌘Z 一次恢复）；全部替换（确认框、一次撤销全部、取消不执行）；区分大小写 / 整个单元格 / 通配符；公式单元格替换后仍是公式；跨工作簿替换与撤销；刷新后选项保持；对比度截图 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/search_probe.py` |
| `sheets_panel_probe.py` | 工作表面板：重命名（含重名 / 非法字符拒绝）、复制（副本名与归属）、上移 / 下移、只剩一张表时的护栏、快照保存回环、真实鼠标拖拽底部标签实测能否排序、改名后图表记录的表名按 sheetId 对齐（含跨表图表与老记录兜底）、对比度截图 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/sheets_panel_probe.py` |
| `voice_probe.py` | 语音助手运行验证（2026-11-30 起实时对话不再经本机网关，语音网关 / 令牌 / 8787 已删除）：静音全套——V9/V9b/V9c 实时对话（启动不要令牌不建连接、空闲说话、打断 barge-in 与防自听、按句先播、忙时插话、确认卡、关闭释放）、V9d（AI 给出选项时用嘴选：说“2 / 选第二个 / 我要第二个吧 / 按资产大类”都选中对应项，判断不了的话不当新消息发出去而是提示——2026-11-30 用户实测后补）、V9e（近音纠正：说“藏林段 / 降临段”发出去的是“账龄段”，面板里显示“我理解为…”，本来就对的不动）、V9f（重复指令去重：同一句 8 秒内说两遍不重跑、说“重做”才重跑、键盘输入同样的句子不被拦）、V18（等麦克风授权时被取消，含实时对话的双击 / 取消 / 切换）、V10 e2e 用例、V1–V8（进出面板、异常提示、录音识别与 120 秒上限、提示音、语音确认、唤醒词、自动对话、TTS）、V11 状态灯、V12 主题对比度 + 真实链路 V13（真实播放 / 手势解锁）、V14（合成 → 识别环回：合成话音经假麦克风 → 实时对话 → 真实识别）、V15–V17（自动对话 / 唤醒监听 / 麦克风按钮的真实识别）、V19（实时对话连续听两句话）。识别全部走页面内监听 + DeepSeek ASR，没有浏览器识别接口、没有网关连接。真实链路 Key 读 `audit-tools/.work/real-model.env`，不打印；输入是合成话音，不碰真实麦克风 | 静音全套：`SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/voice_probe.py`；真实链路：`VOICE_PROBE_REAL=1 SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/voice_probe.py`（默认 V13–V17、V19） |
| `storage_migration/mig_e2e.py` | 存储迁移端到端（2026-12-04）：在**桌面测试包**里（WKWebView，origin `tauri://localhost`，和正式包同条件）第 1 次启动种旧品牌数据（`sheetx.*` 键 + 旧 IndexedDB 库）→ 退出 → 第 2 次启动核对新键有值、旧键已删、旧库记录合并进新库、旧库已删、不再凭空建旧空库。隔离目录，不碰用户数据。先打测试钩子包再跑。浏览器 dev 页面里验不出这层（origin 不同、IndexedDB 行为不同）|
| `desktop_probe.py` | 桌面探针（2026-11-30）：在真实的桌面应用窗口里（打包后的 WKWebView 测试包 `src-tauri/target/release/bundle/macos/SheetPi.app`，经测试注入通道跑页面脚本）顺序执行：D1 环境（安全上下文 / getUserMedia / AudioContext / speechSynthesis / 定时器不被压）、D2 键盘对话、D3 开「实时」（不要令牌、不连 WebSocket、真实 getUserMedia 一次都不调用、空闲说话全链路）、D4 打断（播报停住 → 停播 → 识别 → 发送）、D5 「自动对话」对照、D6 关闭后麦克风释放、入口巡检（主界面 / 侧栏键盘对话 / 语音面板 / 检测麦克风 / 设置五页签 / 工作簿结构 / 技能中心 / 页面 / 帮助中心，每步无 console.error、无失败提示、无原生对话框）。假 Key 按 keystore 桌面格式种入后 restart；每个布尔值都是断言，有 false 退出码 1 | `.venv/bin/python3 audit-tools/probes/desktop_probe.py`（探针自己直接执行测试包主程序并显式传环境变量，不抢焦点；锁屏默认退出码 3，`SHEETPI_PROBE_IGNORE_LOCK=1` 越过）；跑完自动结束测试实例（绝不碰 /Applications/SheetPi.app）、删隔离数据目录。D7 直接调 Tauri 命令验原生大数据（5 万 / 10 万 / 100 万行、分页、SQL、错误路径、换文件），共 95 项 |
| `layout_matrix_probe.py` | 布局矩阵（2026-11-30）：尺寸 960×600 / 1100×700 / 1280×800 / 1440×900 / 1920×1080 × 浅色 / 深色 × 8 个界面状态（主界面、侧栏、设置、结构、帮助、图表弹窗、页面列表、技能中心）= 80 组合，每组合量出窗 / 重叠 / 工具栏溢出 / 关键按钮不见 / 图表弹窗左栏挤压（滚动区 ≥200px 且分类轴字段过半可见），并截图。基线：硬问题 0。第一次跑就抓到 960×600 下图表弹窗字段只看得到一半（人眼看截图发现的，机器当时判 0） | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/layout_matrix_probe.py`；`--sizes 960x600,1280x800 --themes 浅色 --states 图表弹窗 --no-shots` 可缩范围 |
| `edge_probe.py` | 边缘输入与空状态（2026-11-30）：E1 空表上真实点击 29 个工具栏 / 格式栏按钮（0 崩溃 0 console.error 0 技术性提示；静默无操作与 Excel 一致）；E2 18 种怪字符写入读回；E3b CDP 真实键入 21 种（`=1/0`→#DIV/0!、`=1e400`→#NUM!、`'123`→文本、全角→数、`@SUM` 不执行、`+5/-5`→数、±1e308）；E4 求和摘要 5 种；E5 一行表 / 全空列上的排序汇总统计。已知项（不判失败）：键入 `-1e999 / -1e309 / -Infinity` 存成数字类型值 null，保存后变空格 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/edge_probe.py`（`-v` 看通过项的原始数据） |
| `tabs_undo_probe.py` | 多标签隔离 + 撤销重做边界（2026-11-30）：两标签间内容 / 选区 / 撤销栈各自独立（切回标签选区保留——修前会回到 A1）；撤销到底 / 重做到底按钮正确置灰且再按无害；撤销后新写入清空重做栈；新标签撤销栈为空。7 项 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/tabs_undo_probe.py` |
| `split_smoke.py` | `App.tsx` 架构拆分冒烟（8 项）：搬走的辅助代码在页面上仍工作（SVG 图标、界面偏好、底栏求和胶囊、弹出层、帮助示意图、`__SHEETPI__` 钩子建图、控制台无新增报错） | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/split_smoke.py` |
| `split3_smoke.py` | `App.tsx` 架构拆分冒烟（8 项）：搬走的汇总表弹窗、字段菜单、帮助中心、页面面板、公式确认框能打开和关闭，且开弹窗前后顶栏 / 格式栏 / 表格区尺寸不变 | `SHEETPI_URL=… .venv/bin/python3 audit-tools/probes/split3_smoke.py` |

## 真实模型与流式（2026-11-24 新增）

11-23 的 AI 探针全部用注入的假模型。11-24 用真实模型（`deepseek-flash`）跑了 13 个场景（`probe_real_model.py`），顺着结果又加了几个不调用模型、可以确定性复现的工具。结论在报告的 §12，对应的条目是 1.10、2.30、2.31、2.32、3.22、3.23。

| 工具 | 做什么 | 调用模型 |
|---|---|---|
| `probes/probe_real_model.py` | 13 个真实对话场景（删表、保存、删重复行、模糊请求、公式、大表、列号、颜色、图表、撤销、汇总、多步）。Key 通过应用自己的“设置 → 智能”界面保存；模型反问时替用户选第一项，弹确认时记录并点取消 | 是（`RM13` 除外） |
| `probes/probe_stream_crash.py` | 把发往模型接口的请求拦下来，用“剧本”伪造分段的流式响应，驱动应用自己的流式解析和渲染代码；同时从页面外监视崩溃事件和进程资源，页面卡死时用调试器抓调用栈 | 否 |
| `probes/probe_formulas.py` | 公式正确性：整列引用的条件公式在“公式验证”任务和单元格里的结果对比、取值时间线、临时格位置 | 否 |
| `probes/probe_screenshot.py` | 直接调用 AI 的截图工具，把图片存成文件；列出页面上的画布和透明度采样 | 否 |
| `probes/probe_big_table_tasks.py` | 把 30 个常见任务和工具逐个在 6000 行的表上执行并计时，量任务之后 3 秒内的主线程停顿 | 否 |
| `probes/probe_crash_replay.py` | 把 RM11 时间线里的 13 步工具调用原样重放，带崩溃监视和进程资源监控 | 否 |
| `probes/run_real_model_watched.py` | 真实模型场景的带监视运行器，场景代码复用 `probe_real_model.py` 的 RM01–RM13：记录每次模型请求和工具调用、页面心跳、崩溃事件；页面崩溃也能留下“模型最后做了什么” | 同场景 |

### 真实模型怎么跑

Key 放在 `audit-tools/.work/real-model.env`（已被 git 忽略），两行：

```
SHEETPI_TEST_API_KEY=...
SHEETPI_TEST_MODEL=deepseek-flash
```

```bash
.venv/bin/python3 audit-tools/probes/probe_real_model.py R00_setup R99_usage                  # 只验证连接，不调用模型（查 2 次余额）
.venv/bin/python3 audit-tools/probes/probe_real_model.py R00_setup RM05_formula_profit R99_usage   # 跑一个场景
.venv/bin/python3 audit-tools/probes/probe_real_model.py RM13_dedup_remove_undo_steps              # 不调用模型，不需要 Key
```

- **推荐用带监视的运行器**：`.venv/bin/python3 audit-tools/probes/run_real_model_watched.py RM11_summary_date`。它自己完成连接，一个场景一个会话，输出在 `.work/out/real_model_watched/<场景>/`：`timeline.log`（模型每一步）、`result.json`、`profile.cpuprofile`。查“模型到底做了什么、页面在哪一步出事”看这个。
- **一个场景一次运行**（直接用 `probe_real_model.py` 时）。`R00_setup` 负责连接，每次运行都要带上。页面一旦崩溃（见“注意事项”），同一会话里后面的场景都会跟着超时，所以不要一次跑很多场景；确实要连跑时加上 `PROBE_WS_TIMEOUT=60`，减少损失。
- **会花额度**。每个场景大约 3–14 次请求，每次请求的输入约 1 万 token（大部分命中缓存）。`R99_usage` 给出应用自己统计的当日用量。
- **结果里不会有 Key**。脚本不打印 Key，网络记录只记路径、模型名、消息条数、工具调用和用量，不记请求头。`R00_setup` 还会检查 Key 有没有以明文落进 localStorage。
- **模型的输出有随机性**。同一个场景多跑几次，走的路径可能不同（“把重复的行删掉”就出现过一次直接执行、一次先反问）。
- **测完要不要删 Key 文件，由你定**。不填 Key 时，不调用模型的那些工具照常能跑。

### 这次查出来的问题与复现办法

| 问题 | 报告 | 怎么复现 |
|---|---|---|
| AI 的回复里出现 Markdown 表格，页面崩溃 | 1.10 | `PROBE_WS_TIMEOUT=25 .venv/bin/python3 audit-tools/probes/probe_stream_crash.py S12_table_one_row` |
| AI 截图工具交给模型的图是黑的 | 2.30 | `probe_screenshot.py`，看 `.work/out/probe_screenshot/viewport.jpg` |
| “截取图表”永远找不到图表 | 2.31 | 同上，结果里 `shotChart.actual` 是 `viewport` |
| “公式验证”任务对引用整个 A 列的公式返回 0 | 2.32 | `probe_formulas.py` 的 `F01`、`F03` |
| 删除重复行要撤销 N 次 | 2.17 | `probe_real_model.py RM13_dedup_remove_undo_steps` |
| 公式不平移、建图表的参数、按日期汇总全是 0、撤销栈被污染 | 2.4、2.5、1.9、3.5 | 真实模型场景 `RM05`、`RM09`、`RM11`、`RM10` |

修完之后，对应的工具应当从“崩溃 / 返回 0 / 黑图”变成正常，可以直接拿来复核。

### `probe_stream_crash.py` 的剧本

剧本是“模型的一轮响应”：`content` 是文字回复，按 `chunk` 个字一段、每段间隔 `delay` 毫秒返回；`tool_calls` 是工具调用。剧本清单在脚本开头的 `SCRIPTS` 里，要试新的内容往里加一项就行。

| 剧本 | 内容 | 2026-11-24 的结果 |
|---|---|---|
| S1_table_40_rows | 40 行的表格，逐字显示 | 崩溃 |
| S12_table_one_row | 只有 1 行数据的表格，逐字显示 | 崩溃 |
| S13_orphan_pipe_line_one_chunk | 一行以 `\|` 开头但不是表格的文字，一次性返回 | 崩溃 |
| S14_bullet_list_40 | 40 行的项目列表 | 正常 |
| S15_prose_1600 | 1600 字的段落 | 正常 |
| S16_code_block | 代码块 | 正常 |
| S2–S11 | 更大的表格、很大的工具参数、几种极端的 Markdown 写法、截图后再回复、一轮 10 个工具调用 | 没有逐个跑，以实际运行为准 |

每个剧本一个独立的浏览器，输出在 `.work/out/probe_stream_crash/<剧本>/`：`log.txt`、`monitor.csv`、`result.json`，页面卡死时还有 `paused_N.json`（调试器抓到的调用栈）。剧本崩溃之后，工具会用同一份浏览器配置重新打开应用、再点开侧栏，确认不会“一打开就崩”。

## 证据

报告里的每条结论都能在 `evidence/` 找到出处：

- `evidence/results/probe_roundN.json`：每轮探针的原始输出
- `evidence/logs/e2e_muted_run.txt`：静音 e2e（324 项通过、0 失败；8 项语音断言按要求未执行）
- `evidence/logs/cargo-test.txt`、`project-test-suites.txt`：项目自带测试
- `evidence/node/*.txt`：Node 侧检查输出
- `evidence/office/schema-validate.txt`：架构校验；`lo-csv.txt`：LibreOffice 读出的日期；`wps-observations.txt`：WPS 人工检查记录
- `evidence/screenshots/*.png`：UI 走查截图

修复轮（2026-11-24）的证据，对应报告 §13：

- `evidence/logs/fix_round/gate_final.log`：最近一次全量质量门（类型检查、Node 套件、验收脚本、静音 e2e、cargo、生产构建对照；2026-11-25 13:43–13:55，视觉走查之后的代码）
- `evidence/logs/fix_round/verify_fixes_final.txt`、`e2e_muted_final.txt`、`compare_refs_final.txt`：其中三步的完整输出
- `evidence/results/verify_fixes_*`：没有单独保存，验收脚本每次运行都会重写 `.work/out/verify/last_run.json`
- `evidence/results/probe_fix_qa.json`：修4–修11 的探针输出
- `evidence/results/real_model_after_fix/`：修完第一轮后的真实模型复测（12 个场景）
- `evidence/results/real_model_final/`：最终代码上的真实模型抽查（4 个场景），附一页说明
- `evidence/qa/round1/`、`evidence/qa/round2-5/`：QA 五轮写的复现脚本和输出日志。这些脚本按当初的临时路径写死，原样保存只是为了可追溯，要重跑请先改路径
- 证据目录下的 `.log` 文件靠 `audit-tools/.gitignore` 里的例外（`!evidence/**/*.log`）进版本库：仓库根目录的 `.gitignore` 忽略了全部 `*.log`，不加例外的话这些证据会被悄悄漏掉
- `evidence/results/visual_audit/`：视觉走查修改前后的完整数据和汇总表；`evidence/screenshots/visual_before/`、`visual_after/`：修改前后的截图（文件名相同可以对照）

## 注意事项

**声音**（2026-12-04 起：**所有浏览器测试一律不出声**，这是用户要求；需要听声音的测试要等用户明确说了才做）。

静音由框架保证，不靠每个脚本自己记得：
- `harness.launch_chrome`：进程级 `--mute-audio` **强制带上**，任何 `extra_args` 都取消不了；页面加载前注入 `AUDIO_STUB`（拦 `speechSynthesis.speak` / 振荡器 / 直接发声的源节点 / `<audio>` 播放；连到扬声器的连接一律改接到零增益节点兜底）。
- 自己启动 Chrome 的脚本（`scripts/e2e.py`、`check-*.py`、`shot.py`、`perf/stress.py`）：启动参数带 `--mute-audio`；`e2e.py` 另有页面级拦截（它有 8 个用例会真的打开语音助手面板）。
- `voice_probe.py` 的真实链路（`VOICE_PROBE_REAL=1`，V13–V17、V19）**以前 V13 会真实外放**，现在同样不出声——“真实”只指网络链路（真的请求 DeepSeek ASR/TTS）。
- 唯一的出口是环境变量 `SHEETPI_ALLOW_AUDIO=1`，只给需要听声音的人工调试用；脚本本身永远不要设。

`autoplay` 参数和静音是两回事：`launch_chrome(autoplay="allow")` 只是放宽自动播放策略，给**采集侧**用（假麦克风要靠 AudioContext 抽水）；播放侧照样被拦。V13 测“没有手势时 `audio.play()` 被策略拒绝”，依赖默认的 `"gesture"`，别给它传 `allow`。

改过 `harness.py` 的 `AUDIO_STUB` 或启动参数之后，跑 `mute_selfcheck.py` 确认没把静音改坏。历史记录里的“静音副本 325 项”是当时的做法（原件 333 = 325 + 8 个语音用例，过去在安静环境被跳过）。`desktop_probe.py` 在桌面窗口里全程不外放（播放桩）、不调真实接口。

**WPS 会占屏幕**。`open -a wpsoffice <文件>` 会切到 WPS 窗口；检查完记得关掉打开的标签页。

**生产构建对照**需要先构建并起一个静态服务（见 `probes/compare_refs.py` 顶部注释），构建产物在 `.work/dist-prod`，不影响项目的 `dist/`。

**探针会新开很多标签页**，每个 `loadSnapshot` 调用 +1 个标签，属正常现象。浏览器每次用全新的临时配置，结束后自动删除配置目录（项目现有的 `scripts/e2e.py` 等脚本不清理，系统临时目录里因此堆积了大量 `sheetx-*` 目录）。

**`evidence/` 是当时的快照**，之后代码变了输出也会变，以重新运行的结果为准。

**探针“连接超时”不一定是慢，可能是页面崩溃了**。2026-11-24 遇到的“页面不响应”其实是页面进程崩溃：浏览器会报 `Inspector.targetCrashed`，之后对页面的任何调试指令都没有回音，也不会自己恢复。`probe_stream_crash.py` 和 `probe_crash_replay.py` 会从页面外报告崩溃事件。主线程被一个很长的同步任务占住时，CPU 采样取不回来，要用调试器的“暂停”打断脚本才能拿到调用栈。

**假模型发现不了流式路径上的问题**。`S.agentMock` 一次性返回全文，真实模型是逐字返回的。报告 1.10 的崩溃只在逐字返回时出现。验证 AI 对话相关的改动时，要么用真实模型跑一遍，要么用 `probe_stream_crash.py` 伪造分段响应。

**骨架会等浏览器的调试端口真正就绪**（最多 30 秒），并且连本机地址不经过任何代理。之前固定只等 2 秒，浏览器冷启动慢一点就会报“连接被拒绝”。

## 相对审计当时临时脚本的改动

搬迁时为了让脚本能再次运行做了这些调整，逻辑没有变：

- 所有 `/tmp/...` 绝对路径改为相对 `audit-tools/`，生成物统一进 `.work/`；
- 第 1 轮的公共骨架抽成了 `harness.py`；
- 修掉了几处当时脚本自身的毛病：P15 多写了一个括号、P16/Q06 的假模型会无限重复同一个调用、R03/S01/Q06 里“保存”会弹原生另存为对话框把页面卡住（已打桩为“用户取消”）；
- `make_e2e_muted.py` 改成自动识别会打开语音面板的用例块，不再依赖行号（生成结果与审计时实际运行的副本逐字节一致）。

**搬迁时出过一个漏**：`probe_round1.py` 丢了 7 个探针（P17、P18、P19、P22、P24、P35、P37）。它们有审计时的结果，上面的索引里也列着，但脚本没有搬过来，当天的首次重跑因此只覆盖了 54 个，验证时没有发现（只逐个比对了搬过来的，没有核对数量）。2026-11-24 复查时发现，从会话历史里取回原文补回（与原文逐字节一致），重跑结果与归档一致。

2026-11-24 做过一次全量重跑，61 个探针全部跑通、0 报错（`evidence/logs/tools-rerun-after-move.txt`，文件末尾有逐个比对的结果）。和审计时的结果比对：52 个完全一致，3 个只有随机生成的编号或残留消息不同，另外 6 个是审计当时脚本自身报错、搬迁时已修好。生产构建对照的输出见 `evidence/logs/compare_refs.txt`（2026-11-23，这次没有重做）。

## 新增一个探针

```python
# audit-tools/probes/probe_round9.py
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, js

@probe("X01_你的探针名")
def _():
    return r"""
const sh = await load({ 0: { 0: C('a'), 1: C(1) } }, 'Demo');   // loadSnapshot 并返回活动工作表
// ...用 S（= window.__SHEETPI__）、api 操作应用...
return { 结果: sh.getRange('A1').getDisplayValue() };
"""

if __name__ == "__main__":
    run(PROBES)
```

- 需要直接发 CDP 指令时，写成 `def name(send, ev)` 并用 `PROBES["X01_…"] = name` 登记；
- 返回值必须能 `JSON.stringify`；返回带 `snap` 键的对象会把 `snap` 落盘成 `<探针名>.snap.json`；
- 涉及 AI 的探针用 `S.agentMock = async () => ({ choices: [...] })` 注入假模型，不要消耗真实额度。
