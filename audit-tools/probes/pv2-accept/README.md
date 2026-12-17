# 透视 v2 独立验收探针（2026-12-17）

验收报告：`docs/verify-20261217-pivot-v2.md`。这些探针不进任何门禁、不改产品代码，只打印与计数；
数据全部是脚本自造的通用假数据。期望值来自独立 oracle（Python 手算），保存产物用
ElementTree + openpyxl 另起一套解析判读，不认产品解析器 / 自检器的结论。

## 跑法

```sh
# 1) 起 dev server（端口自选，先让 e2e 预热一遍避免冷启动重载）
node node_modules/vite/bin/vite.js --port 5271 --strictPort --host 127.0.0.1 &
export SHEETPI_URL=http://127.0.0.1:5271/
# 2) 全量（在 worktree 根目录；s1 的产物 s1-imported-source.xlsx 供 s7 / s7b 使用）
audit-tools/probes/pv2-accept/run-all.sh
# 单跑
node node_modules/tsx/dist/cli.mjs audit-tools/probes/pv2-accept/probe-a-filter-calc.ts
node node_modules/tsx/dist/cli.mjs audit-tools/probes/pv2-accept/probe-b-fieldspace.ts && python3 audit-tools/probes/pv2-accept/probe-b-check.py
/usr/bin/python3 audit-tools/probes/pv2-accept/s3_page_filter.py     # CDP 脚本用 /usr/bin/python3
```

约定：标着【发现 Yx / R1 / R2】的 `FAIL` 行是验收发现——修复后应翻绿，可直接当回归用例的底稿；
其余 `FAIL` 是环境问题（dev server 没起 / 没预热 / 端口不对 / s1 产物缺失）。
终验（补修②）新增：`s12` / `s13` 里标着【发现 Z1 / Z2 / Z3】的 `FAIL` 行是补修②新引入的回归（修复后应翻绿）；
`s12` 的 `INFO:` 行是不计分的覆盖面观察（【建议 Z4】）。终验复核（补修③）新增：`s14` / `s15` 里标着【发现 Z5】的 `FAIL` 行是补修③引入的回归（修复后应翻绿）；
【建议 Z6·潜伏】【建议 Z4】【建议 J8】三类是建议行，可以留着。s14 同样支持 `PV_ROOT=<别的树根>` 对照跑（fix2 上 Z5 的 A1 / C1 两例是绿的）。
补修④复核新增：`s15` 的 E1a / E1b 各带一条「保存后 location 覆盖静态区」断言（E1b 那条标着【发现 Z7】：
保存链路重算 location 没带列口径，修复后应翻绿）。`mutate_fix4.py` 的 M4a–M4c 在补修④上存活，补修后应全红。
补修⑤（2026-12-17）：Z7 翻绿；`s15` 另加一条 location 精确值 `A3:B5` 的断言（上一条按静态区实测行数自洽比对，
静态区与 location 同时算错时查不到，这条钉绝对值）——即验收口径的 s15 16 / 2（余 Z4、J8 两条建议行）。
G-4 的三条接线钉在产品套件（`test-pivot-create` 的 `testPv2Fix5WiringPins`：会话 / 改档 / 导入 + Z7 location 全链路），
`s16` 的 P 行（【建议 Z8】面板预览不带口径）在补修⑤后也应翻绿。终验复核（补修⑤）给 `s16` 加了 P2
（改档过户后这张表成为会话表，再开字段面板看预览应与画布一致 = 150、不含镜像 999；钉 Z8 的会话表面板通路），
s16 因此是 7 / 0；同时 `s15` 的 E1a / E1b 循环断言逐标签各计一条，实测 18 / 2（FAIL 恰剩 Z4 + J8 两条建议行）。
补修④（2026-12-17）：s14 的 A1 / A2 改为显式传 `dateOrders: { 0: "dm" }`（终验 §14.6-1 落地后，应用内 refresh 由读源按列格式回报口径——纯函数探针没有读源可问，场景定义为 d/m/yyyy 列，故照 §14.6-1 的机制传同一个口径）；期望逐条未动，A3 / B1 / C1 / A4 不传口径，分别钉兜底证据 / 整列扫描 / 尾部时刻 / 缺省口径。明细见 verify 报告 §15.2。`s12` 的对照跑法：
`PV_ROOT=<git archive 导出的旧分支树根> node node_modules/tsx/dist/cli.mjs audit-tools/probes/pv2-accept/s12_date_pairing.ts`。
例外：`s7b_imported_twice.py` 的「(d) 失败后表未被改动」是按 Y1 修复前的 bug 行为写的前提断言，
Y1 修好后应用成功、表被改写，这条必然 FAIL（与同一段里的【发现 Y1】那条互斥）——不算问题。

## 文件

| 文件 | 内容 |
|---|---|
| `probe-a-filter-calc.ts` | 集成语义点①：页字段过滤 × 计算字段虚拟列原行号对位。600 例随机对拍独立 oracle + 定向最小复现（错位取行必错的数据）|
| `probe-b-fieldspace.ts` / `probe-b-check.py` | 集成语义点②：XML 字段空间三段式（源 + 计算 + 分组）的全矩阵产件与独立判读（I1~I11），外加差异档 / 重名对抗变体 |
| `pvlib.py` / `xlsxutil.py` | 浏览器探针库（无头 Chrome + CDP、自造数据、保存抓字节）与独立判读工具 |
| `s0_smoke.py` | 探针库自检 |
| `s1_notice_refresh.py` | 主路径①提示条刷新（导入分支 + 会话分支、一个撤销批次）|
| `s2_panel_respec.py` | 主路径②字段面板改档（草稿不动画布、取消、二次改档、撤销两步、保存解包；撤销后保存的定义丢弃）|
| `s3_page_filter.py` | 主路径③页字段筛选（画布下拉 + 面板下拉、撤销 / 重做、pageField@item）|
| `s4_grouping.py` | 主路径④数值 / 日期分组（产件留给 WPS 对拍）|
| `s5_calc_field.py` | 主路径⑤计算字段（即时校验、链式引用、删除连带、保存写回、重载刷新）|
| `s6_cross_stack.py` | 对抗：计算字段 × 值显示方式 |
| `s6a_stack3.py` | 对抗：虚拟列 × 页字段筛选 × 数值分组三包叠加 |
| `s7_multi_imported.py` | 对抗：导入 2 张 + 会话 2 张多表共存（过户、全部刷新、保存）|
| `s7b_imported_twice.py` | 对抗：导入表连续两次改档（同会话 / 撤销后保存 / 跨保存）|
| `s8_undo_chain.py` | 对抗：6 步异构操作的撤销链逐步回放；撤销后保存的定义与静态区不一致 |
| `s10_reverify.py` | 最终复验（补修后）：修复成功路径的正向核对（Y1 导入多列表首次改档加页字段、Y4 清除语义、J6 选中清洗、Y3 数据区改档撤销后保存）+ Y2 残留取证（日期列 × 六种显示格式的页字段、ISO 日期页字段 / 差异基准的保存→重载→再刷新）|
| `s11_date_bridge.ts` | 最终复验（纯函数）：Y2 日期桥对九种日期显示格式的对认（序列数共享项 ↔ 显示文本）|
| `s9_misc.py` / `s9b_misc_extra.py` | 对抗杂项：「清除该字段」、日期列做页字段 / 差异基准、已分组字段做差异基准、分组表保存后只读、页字段选中项消失、改档加页字段的表头残留 |
| `s12_date_pairing.ts` | 终验（补修②，纯函数）：日期标签「按部件互认」的边界——镜像日期（m/d/yyyy 口径的 1/5 与 5/1）、带时刻的日期时间、非日期列的 `1.5`/`1.05`、`3-4`/`3.4` 不应互认；对照 `PV_ROOT=<别的树根>` 可跑（9-fix 上全绿 = 回归是补修②引入的）|
| `mutate_fix2.py` | 终验（补修②）变异抽查脚本：`git archive` 导出副本（带夹具）各回退一处补修②的修复，跑 `test-pivot-create`，结果写 `temp/verify-pv2/logs/mut/summary.txt` |
| `mutate_fix4.py` | 终验复核（补修④）变异脚本：老六条 + 补修④新线九条（M4a–M4i）。写这份的时候 M4a / M4b / M4c（三处调用点不带口径）是存活的——补修⑤之后应当全红 |
| `mutate_fix5.py` | 终验复核（补修⑤）变异脚本：补修⑤新线八条（M5a–M5h）。M5a（attach 重算不带口径）/ M5c（normalizeGridRead 丢口径）/ M5g（typedSnapshotGrid 不回报口径）套件变红；M5b（摘旧预检）与 M5d / M5e / M5f / M5h（UI 预览线）在 Node 套件里存活——M5d / M5e / M5f 由浏览器探针 s16 的 P / P2 抓，M5h（创建弹窗源状态）无回归钉 |
| `s16_dm_paths.py` | 终验复核（补修④，浏览器端到端）：重载 s15 E1a 的产物后走「面板预览 → 改档应用 → 会话分支刷新 → 再保存」，钉 `refreshPivot` 两分支与 `applyPivotRespec` 的接线（M4a–M4c 只有它能抓）；预览不带口径记【建议 Z8】；必须排在 s15 后面 |
| `mutate_fix3.py` | 终验复核（补修③）变异抽查脚本，同上，六条（M3a–M3f）；`exit=0` 的那条就是存活的变异（M3f：保存链路日期时间换算退回按日截断，套件不红、s13 会红）|
| `s14_dm_order.ts` | 终验复核（补修③，纯函数）：「按列口径单解」拿不到列口径时的表现——d/m 列前 40 行没有 >12 的日 / 证据在第 41 行 / 标签带时刻，读回 ISO 选中项取到镜像日期或无行（【发现 Z5】）；AM/PM 不换算（【建议 Z6·潜伏】）|
| `s15_dm_reseed.py` | 终验复核（补修③，浏览器端到端）：d/m 列保存 → 重载 → 改源 → 刷新（Z5）；12 小时制 上午/下午 标签保存时定义丢弃（【建议 Z4】）；导入分支刷新不清洗失效选中项（【建议 J8】）|
| `s13_date_pairing.py` | 终验（补修②，浏览器端到端）：m/d/yyyy 日期列做页字段 / 差异档基准的镜像日期串线（应用内、保存的 `pageField@item` / `dataField@baseItem`、重载再刷新），日期时间列按日截断（`<d>` 丢时刻）；`S13_SKIP_SAVE=1` 只跑应用内段 |

驱动细节：`pvlib` 的 `reselect` 会先等上一张表的工具条撤下再点目标——机器忙时旧工具条可能还在，
不等的话字段面板会开在上一张表上（2026-12-17 终验实测，s7 因此出过一次 16 / 4 的假失败）。
跑探针期间别在同一台机器上起第二个 dev server 或跑编译。

## 变异核对（证明回归用例有没有牙）

在 `git archive HEAD` 导出的副本里各回退一处集成修复，跑 `test-pivot-create / test-chart-wizards / test-pivot / test-pivot-package`：

| 变异 | 回退的修复 | 产品套件 | 本探针 |
|---|---|---|---|
| M1 `compute.ts`：`vs.calc[effectiveIdx ? effectiveIdx[r] : r]` → `vs.calc[r]` | 虚拟列 × 过滤原行号对位 | 1471 / **2 FAIL**（testPv25Pv27FilterPlusCalc 抓到）| 探针 A 1031 FAIL |
| M2 `xml.ts`：`appendedIdx = validated.fields.length + calcFields.length + ordinal` → 去掉 `+ calcFields.length` | cacheDefinition 分组字段跳过计算字段 | **全绿**（1473/0，自检 0 错）| 探针 B 判读 23 处不符 |
| M3 `xml.ts`：`return ord !== undefined ? fields.length + ord : idx(field)` → `sharedItems.length + ord` | pivotTable 轴下标含计算字段 | **全绿** | 探针 B 判读 33 处不符 |
