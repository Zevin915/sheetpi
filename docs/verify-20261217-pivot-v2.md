# 透视 v2 全量独立验收（verify-20261217-pivot-v2）

> 验收对象：`hz915/pv2-9` @ `376607c`（四分支集成终态；验收分支 `hz915/pv2-accept` 从同一提交开出）。
> 验收者：没写过这些代码的独立 worker；**只读验收 + 探针，未改产品代码**；不 push、不动 main。
> 蓝本：`docs/plan-20261216-pivot-interactive.md`；交付报告：`docs/pv2-report.md`。
> 数据全部是脚本自造的通用假数据（12 行 × 6 列：季度 / 区域 / 产品 / 销售额 / 数量 / 日期），期望值由 Python 手算的独立 oracle 给出，
> 保存产物用 ElementTree + openpyxl 另起一套解析判读——不认产品解析器 / 自检器的结论。

> **后续轮次**（按时间）：§9 补修（Y1–Y8）→ §10 最终复验（Y2 未收口）→ §11 补修②（日期列规范化）→ §12 补修②终验（Z1 / Z3 / Z2）→ §13 补修③ → §14 补修③终验复核（Z5 / G-3）→ §15 补修④ → **§16 补修④终验复核——最新结论见 §16.0。**

## 0. 结论

| 项 | 结果 |
|---|---|
| 阻断 | **0** |
| 应修 | **8 条**（中 4：Y1–Y4；低 4：Y5–Y8） |
| 建议 | 7 条（J1–J7） |
| 门禁 | Node 27 套全绿、数字与交付报告逐项一致；tsc 0 错；e2e 两跑都是 **680 ok / 11 FAIL**，失败清单逐条相同且就是既有抖动清单 |
| 三处集成语义点 | 实现都对（独立复验通过）；但「XML 字段空间三段式」**没有任何回归用例钉住**——把修复回退掉，产品套件照样全绿（Y8） |
| 五条主路径 | 应用内行为全部正确；②③④⑤ 的保存写回正确。问题集中在**保存链路的丢弃透出**与**几条交叉路径**（见 §6） |
| WPS macOS 实开 | **未完成**：WPS 是前台应用且后台 `open` 不生效，切标签 / 读表需要前台驱动（`--restore-window`，须主人授权），见 §7 |

**判定：暂不建议直接并 main。** 没有数据损坏、崩溃或修复弹窗类的阻断，也没有发现对 main 既有功能的回归（e2e 失败清单与既有抖动一致）；
但 Y1–Y4 是这次要并进来的新功能自身主路径上的用户可见缺陷，都是小修。**建议补修 Y1–Y4、补上 Y8 的回归用例后复验再并**；
若协调者裁定带问题并入，这批问题不会损坏既有文件与 main 既有行为，可作为跟修项——但 Y2 会让「日期列做页字段」的用户保存后静默丢掉透视表，不建议带出。

## 1. 范围与方法

- **worktree**：`/Users/hz/orca/workspaces/sheetpi/pv2-accept`，`git status` 起始干净；夹具四套按 `sheetpi-e2e-probe-gotchas` 先生成（`make-test-xlsx` / `make-big-xlsx` / `make-pivot-fixtures` 26 文件 / `make-pivot-a-check`）。
- **dev server**：独立端口 5271；e2e 先跑一遍预热（首跑在 444 ok 处按已知现象崩掉：vite 日志 `dependency optimized: sql.js … reloading`），再跑两遍正式。
- **独立判读**：`audit-tools/probes/pv2-accept/`（随本报告入库，不进门禁）——
  - Node 纯函数探针 A / B：随机 600 例对拍独立 oracle；XML 全矩阵产件后用另一套解析核对 11 条判据；
  - 浏览器探针（无头 Chrome + CDP，自造数据、真实点 UI、保存抓字节）：五条主路径 + 对抗场景共 13 个脚本；
  - 变异核对：`git archive` 导出副本、各回退一处集成修复，看产品套件与本项目探针谁会红。
- **没有做的**：WPS / Excel 实开（见 §7）；桌面版（Tauri）保存路径的实跑（只有代码级推断，已标注）。

## 2. 门禁复跑

| 门禁 | 本次实测 | 交付报告 | 结论 |
|---|---|---|---|
| `test-pivot-create` | 1473 / 0 | 1473 / 0 | ✅ |
| `test-chart-wizards` | 214 / 0 | 214 / 0 | ✅ |
| `test-regress-assistant` | 269 / 0 | 269 / 0 | ✅ |
| `test-pivot` / `test-pivot-package` / `test-pivot-getpivotdata` / `test-confirm-undo` | 61 / 57 / 49 / 61，全 0 失败 | 同 | ✅ |
| `test-i18n` / `test-i18n-live` / `test-ai-prompt-guard` | 22 / 7 / 8，全 0 失败 | 同 | ✅ |
| `test-regressions` / `test-batch-ops` / `test-feature-toggles` / `test-assistant-api` | 121 / 182 / 38 / 94 | 同 | ✅ |
| `test-voice` / `test-voice-lang` / `test-search` / `test-sheets-panel` | 182 / 15 / 73 / 30 | 同 | ✅ |
| `test-companion` / `test-companion-prefs` / `test-qa-p1` | 105 / 35 / 102 | 同 | ✅ |
| `test-regress-files-summary` / `test-regress-readrange` / `test-regress-markdown` / `test-char2text` / `test-daily` / `test-convert` | 112 / 59 / 47 / 31 / 46 / 退出 0 | 同 | ✅ |
| `tsc --noEmit` | 0 错 | 0 错 | ✅ |
| `vite build` | 通过（1.92s） | 过 | ✅ |
| `cargo test` | 61 passed / 0 failed / 2 ignored | 61 / 0 / 2 | ✅ |
| e2e 正式第 1 跑 | 680 ok / 11 FAIL | 680 / 11 | ✅ |
| e2e 正式第 2 跑 | 680 ok / 11 FAIL | — | ✅ 两跑 FAIL 清单 md5 相同（`3e1c067d…`） |

e2e 的 11 条 FAIL：底部求和 pill ×3、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格——与既有尾段抖动清单逐条一致，无透视段失败。

## 3. 集成语义点复验（PV2-9 报告的三处）

### 3.1 虚拟列 × 页字段过滤的原行号对位 ✅（且有回归钉住）

- 自己的复现：`probe-a-filter-calc.ts`。数据里**被过滤掉的行放在前面、值与保留行完全不同**（错位取行必错），再加 600 例随机
  （行数 3–42、Q1–Q4 + 空白、负数与小数、单选 / 多选 / 全部、三种公式含非线性 `销售额/数量` 与 `IF(销售额>200,…)`、五种聚合），
  逐区域 + 总计对拍独立 oracle：**3201 通过 / 0 失败**。另验空过滤（sum 0 / count 0 / 其余 null，不回退到未过滤虚拟列）、双页字段、源列与虚拟列并存。
- 变异 M1（把 `compute.ts` 的 `vs.calc[effectiveIdx ? effectiveIdx[r] : r]` 改回 `vs.calc[r]`）：产品 `test-pivot-create` **1471 / 2 FAIL**（`testPv25Pv27FilterPlusCalc` 抓到），本探针 1031 FAIL。→ 结论与回归都在。

### 3.2 XML 分组 × 计算字段的字段空间三段式 ✅ 实现 / ❌ 门禁缺口（Y8）

- 自己的复现：`probe-b-fieldspace.ts` 产出 **计算字段 0/1/2 × 分组 无 / 行数值 / 列日期 / 行+列 的 12 格全矩阵** + 6 个对抗变体；
  `probe-b-check.py` 用 ElementTree 另起一套解析 + openpyxl 对象模型核对 11 条判据（个数与 `@count`、三段顺序、计算字段 `formula`/`databaseField="0"`、
  `fieldGroup@par`=自身下标 / `@base`=源字段、追加 `pivotField` 的 axis 与 items=桶数+default、基字段退轴、`rowFields`/`colFields` 的 x 指到对应 axis、
  `pageFields@fld/@item`、`dataFields@fld`、名字不重复、差异档 `baseField` 必须在轴上、四处接线）。
- 结果：**12 格矩阵全部通过**；`筛选+计算字段+日期分组+多值`、`计算字段×值显示方式` 也通过——字段空间「源 → 计算 → 分组追加」实现正确
  （例：源 6 + 提成 + 销售额2 ⇒ `fieldGroup par="7" base="3"`、`rowFields x=7`、`dataField fld=6/3`、`pageField fld=0 item=0`）。
- 变异 M2（`xml.ts` cacheDefinition 的 `appendedIdx` 去掉 `+ calcFields.length`）与 M3（pivotTable 的 `axisIdx` 改回 `sharedItems.length + ord`）：
  产品四套**全绿**（1473 / 0、214 / 0、61 / 0、57 / 0），`checkPivotPackage` 自检 17/17 个文件 **0 错误**，仓内 e2e 也没有一段同时带计算字段与分组；
  本探针判读分别报 23 / 33 处不符。→ PV2-9 接手点第 1 条「都带回归或门禁钉住」对这一处不成立（Y8）。

### 3.3 PV2-6 断言翻正重建 ✅（一处类型注解丢失，建议级）

- 取 `pv2-4 → pv2-6` 在 `test-pivot-create.ts` 上的 diff：6 个带删除行的 hunk（5 处断言翻正 + 1 处期望类型扩展），逐行核对 HEAD：
  - `percentOfTotal` 可刷新 / `percentDiff` 报原因 ✅；多重限制换成 `percentDiff` ✅；判定第 1 条放宽正反例 ✅；
    F5-showdataas 夹具期望=可转换 + 档位 + 静态区对拍 ✅；值区断言带 `showDataAs` ✅（HEAD `test-pivot-create.ts:2706`）。
  - `test-chart-wizards.ts`：`const built` 撞名改名 `builtSda`，断言原样 ✅。`make-pivot-fixtures.ts` 的 F5-showdataas 翻正（`numFmtId="10"`）✅。
  - 丢失的只有一行类型注解：`ImportedFixtureExpectation.spec.values` 没带上 `showDataAs?: string`（pv2-6 加过）；`scripts/` 不在 `tsc` 范围内，运行无影响（J5）。

## 4. 五条主路径端到端抽查

每条都是真实点 UI（无头 Chrome + CDP）、自造数据、独立 oracle；括号内是探针与检查数（日志在 `temp/verify-pv2/logs/`）。

### ① 提示条刷新 ✅（`s1_notice_refresh.py`，13 ok）

- 提示条只对导入透视表出现，所以先建两张会话表保存、把产物当导入文件打开，再新建一张会话表（同时走 PV2-2 导入分支与 PV2-1 会话分支）。
- 改源两格（D2 120→220、D11 205→305）→ 点提示条「刷新」→ toast「已按当前数据刷新 3 张透视表」→ 三张表静态区 = 改源后的独立 oracle
  （导入表 1：东区 Q1 265 / Q4 305 / 总计 1715；导入表 2：甲 720、乙 590）→ 撤销栈 3→4（**一次刷新 = 一步撤销**）→ 撤销一步三张表同时回旧值、源改动仍在
  → 重做恢复；刷新后文档标脏。

### ② 字段面板改档 ✅（`s2_panel_respec.py`，25 ok / 1 FAIL=Y5）

- 选区在表外无工具条、表内出现（带表名与 刷新 / 字段面板 / 查看）→ 面板四区回填当前 spec → 菜单把「季度」从列区换到行区：**草稿期画布不动**、预览已重算
  → 应用：toast「已更新透视表（17 行 × 2 列）」、面板关闭，静态区 = 独立 oracle 的两级行布局（旧列区 C–F 清干净）。
- 重开面板回填新四区；做草稿后「取消」→ 画布不动。第二次改档（挪回列区）→ 回原布局；撤销两步逐格回初始；重做两步回第二次改档。
- 保存解包：恰 1 个部件，独立判读 11 条判据全过，`location ref="A1:F6"` 与静态区尺寸一致，产物静态区（openpyxl 读）= oracle；
  openpyxl 读回 `rowFields=[1]` / `colFields=[0]` / `dataFields.fld=3`，缓存 `saveData="0" refreshOnLoad="1"`。
- ⚠️ 另一文档验「改档 → 撤销 → 保存」：文件不含透视部件、静态值原样保留（符合「撤销后丢弃定义」的口径），**但「定义未写入」toast 从未显示**（Y5）。

### ③ 页字段筛选 ✅（`s3_page_filter.py`，18 ok）

- 带页字段建表：页行 A1/B1 = 季度 / (全部)，第 2 行空，结果区从 A3 起。选页值格 B1 → 工具条出下拉（(全部) / Q1 / Q2 / Q3 / Q4）。
- 选 Q1 即应用：总计 1515→395（东区 165、西区 230，无南区行）、页值格 = Q1 → 撤销一步回 (全部) 与 1515 → 重做回 Q1。
- 面板筛选区下拉选 Q2 → 草稿画布不动、预览已重算 → 应用 → 435、页值格 = Q2；下拉回 (全部) → 1515。
- 保存解包：`pageField fld="0" item="0"`（→Q1）、`location ref="A3:B6"`（不含页行）、页行在产物里位于 ref 上方两行横排；openpyxl 读回 `pageFields=[(0,0)]`。

### ④ 分组 ✅ 应用内与写回；WPS 实开未完成（`s4_grouping.py`，31 ok）

- 数值分组：行=销售额，菜单「数值分组…」→ 起点 0 / 步长 100 / 上限 300 → 草稿画布不动 → 应用：`0-100 6/360、100-200 3/410、200-300 2/435、>300 1/310、总计 12/1515`
  = 独立 oracle（floor 归桶）→ 撤销回 12 个叶行 → 重做 → 重开面板显示摘要「数值分组：0 ~ 300，步长 100」→ 清除分组 → 应用回叶行（清除生效）。
- 日期分组：菜单给 按年 / 按季 / 按月；按季预览 `2026-Q1 830…`；改按月 → 应用 `2026-01 165 / 02 310 / 03 355 / 04 255 / 05 225 / 06 205` = oracle；撤销 / 重做 / 清除同上。
- 保存解包（独立判读 + openpyxl）：数值——`cacheField 销售额2`、`fieldGroup par="6" base="3"`、
  `rangePr groupBy="range" startNum="0" endNum="300" groupInterval="100"`、`groupItems` 4 个 `<s>`、`rowFields x=6`、`location A1:C7`；
  日期——`日期2`、`par="6" base="5"`、`groupBy="months" startDate="2026-01-01T00:00:00" endDate="2026-06-28T00:00:00" groupInterval="1"`、6 个 `<d>`、`location A1:B8`。产物静态区与 Oracle 一致。
- ❌ **WPS 打开刷新对拍未完成**：见 §7。产件已备好（`temp/verify-pv2/out/browser/s4-group-numeric.xlsx` / `s4-group-date.xlsx`）。

### ⑤ 计算字段 ✅（`s5_calc_field.py`，25 ok）

- 即时校验：`=SUM(销售额)` →「函数 SUM 不在支持范围（仅支持 IF / ROUND / ABS…）」且保存置灰；`=销售额*` / 未知字段 / 与源字段重名 / 空名称各有明确提示。
- 合法公式（带前导 `=` 也接受）：字段云出现 fx 芯片，菜单只有「作为值」（不给行 / 列 / 筛选）→ 加入值区 → 草稿画布不动、预览出提成 →
  应用：`东区 545 / 54.5、南区 405 / 40.5、西区 565 / 56.5、总计 1515 / 151.5` = 逐行求值再聚合的 oracle → 撤销回单值布局 → 重做。
- 链式引用 `提成2 = 提成 + 数量` 可保存并应用（平均值 13.3 ≠ 对聚合值求值）；删除被引用的计算字段 → 连带删值条目、应用置灰。
- 保存写回：`<cacheField name="提成" … formula="销售额*0.1" databaseField="0"/>`（不带前导 `=`），`dataField fld=6/7`，`pivotFields` 与 `cacheFields` 同为 8；
  openpyxl 读回 `formulas=[('提成','销售额*0.1'),('提成2','提成+数量')]`。重载产物 → `pivot-list` 判可刷新 → 改源 → 提示条刷新 → 提成列按新源重算（1615 / 161.5）。

## 5. 对抗场景

| # | 场景 | 结果 | 探针 |
|---|---|---|---|
| A-1 | **虚拟列 × 页字段筛选 × 数值分组**三包叠加：行=销售额(分组 0/100/300) 筛选=季度(Q1) 值=求和(提成)+计数(销售额) | ✅ 静态区 = oracle（0-100 4.5/1、100-200 12/1、200-300 23/1、总计 39.5/3；`>300` 是全量源定义的空桶行，Excel 同款）；改源后单表刷新仍对；保存字段空间 源6+提成+销售额2 全对 | `s6a_stack3` 10 ok |
| A-2 | **计算字段 × 值显示方式**：提成挂 总计百分比 + 平均值挂 差异（基准 区域/东区） | ✅ 35.97% / 26.73% / 37.29% / 100%，差异 0 / 2.6 / 3.225；百分比格 `0.00%`；`dataField … showDataAs="percentOfTotal" numFmtId="10"` 与 `showDataAs="difference" baseField="1" baseItem="0"` | `s6_cross_stack` 8 ok |
| A-3 | **多表共存**：导入 2 张 + 会话 2 张；过户 1 张导入 + 改档 1 张会话 → 全部刷新 → 保存 | ✅ 4 张齐全、各在各的宿主表、4 个缓存；**未动的导入表表部件与缓存部件逐字节不变**；4 张独立判读全过 ⚠️ Y6 | `s7_multi_imported` 19 ok / 1 FAIL |
| A-4 | **导入表改档后再次改档**：(a) 同会话两次；(b) 两次后撤销两步再保存；(c) 改档→保存→再改档→保存；(d) 首次改档就加页字段 | ✅ (a) 保存 = 第二次结构，旧部件摘除、新部件另起编号（pivotTable1 → pivotTable3），未动的表逐字节不变 ✅ (b) 原表部件逐字节不变 + toast「改档已失效」 ✅ (c) 保存后表回到导入身份、仍给字段面板、第二次结构与静态区正确 ❌ (d) Y1 | `s7b_imported_twice` |
| A-5 | **撤销链深混合**：面板换区 → 加页字段（锚点迁移）→ 改源 → 单表刷新 → 加计算字段 → 加数值分组，6 步异构操作 | ✅ 每步恰好一个撤销步；撤销 7 步逐步回放（含建表那步工作表被移除）；重做 7 步逐步回放；末态保存独立判读全过、产物静态区 = 应用内 ⚠️ 另一文档 Y3 | `s8_undo_chain` 20 ok / 1 FAIL |
| M | 杂项取证（读码得出的可疑交叉点） | ❌ Y2 / Y4 / Y7、⚠️ J1 / J3 / J6 | `s9_misc`、`s9b_misc_extra` |

## 6. 问题清单

每条给：现象 → 证据 → 根因位置 → 修法方向（只指方向，未改代码）。探针里对应一行标着【发现 Yx】的 `FAIL`，修复后应翻绿。

### 应修·中（新功能主路径上的用户可见缺陷）

**Y1 导入表「首次改档就加页字段」→ 应用失败，报引擎原始错误**
- 现象：导入透视表（无页字段）→ 字段面板把某字段放进筛选区（选不选中都一样）→ 应用 → toast「Range is out of bounds. Max rows: 1000, Max columns: 26, Given range: {startRow:-2,…}」，表不变、面板不关。
  改档保存之后（表回到导入身份）再加页字段同样失败。绕行：先应用一处别的改动（过户成会话 def），第二次再加页字段。
- 证据：`s7b_imported_twice.py` (d)(e)；最小复现见 §5 A-4。
- 根因：`src/pivot/pivotStore.ts:1319-1333` 按 `importedOrigin` 合成基座 def 时 `spec: options.nextSpec` 用的是**新** spec，
  于是 `:1367` 的 `oldHadPageFields` 读到新 spec（有页字段）→ `:1369` 判定不需要迁移 → 锚点仍在 A1，`:1392` 却按「旧表带页字段」给 `clearTopRows: 2`
  → `src/pivot/pivotStore.ts:528-532` 清区从第 −2 行开始。会话 def 路径（def.spec 是旧 spec）不受影响，所以 e2e 15.8b2（导入表原本就带页字段）没抓到。
- 方向：基座 def 的「旧」属性取自被改档的那张表（`prepareImportedPivotEdit` 手里已有 `parsed.filters`），不要取 `nextSpec`；迁移时一并处理 Y7。

**Y2 日期列做页字段筛选 / 差异档基准字段：应用内可用，保存后透视表定义丢失且无提示**
- 现象：页字段选日期 `2026-01-05` → 应用内静态区正确（东区 120 / 总计 120）→ 保存产物 **0 个透视部件**（只剩静态值）；差异档基准字段=日期同理；
  页字段选中项后来在源里被改名 → 刷新 → 保存，同样 0 个部件。三种情形全程只看得到「已下载 xxx.xlsx」。
- 证据：`s9_misc.py` M2 / M3 / M6（M2 源格：浏览器 `getValue()` = `'2026-01-05'`，快照 `cell.v` = `46027`）。
- 根因：面板 / 刷新用浏览器读源，日期样式的数值格取**显示文本**（`pivotStore.ts:626-629`）；保存链路用快照原始值（`:184-222`，序列数），
  只有「日期分组」会转 ISO（`:267-285`）。于是 `filterSelections` / `baseItem` 里的显示文本在写出器里找不到
  （`src/pivot/xml.ts:596-600`、`:626-631` 抛错）→ `attachCreatedPivots` 记 `attach-failed` 后丢弃（`pivotStore.ts:363-365`）。
- 方向：保存链路与面板用同一套类型化读源（或把日期列的标签统一成 ISO / 序列数可解析的形式）；找不到选中项时至少透出原因（依赖 Y5）。

**Y3 改档后撤销再保存：只动数据区的改档拦不住，写出的定义与静态区不一致**
- 现象：行=销售额 的会话表 → 应用数值分组 → 应用清除分组 → 撤销一步（静态区回到分组态）→ 保存：toast「已保存，透视表已保留」，
  产物里**静态区是分组态**（`0-100 360 …`），**透视部件却不带 fieldGroup**（定义 = 已清除分组的那版）。按 `refreshOnLoad="1"` 与该定义，Excel / WPS 打开刷新后应变成 12 个叶行，与界面所见不同（推断，未实开）。
- 证据：`s8_undo_chain.py` 第二段；产物 `temp/verify-pv2/out/browser/f-b-undo-then-save.xlsx`。
- 根因：会话 def 只在「导入改档」或「带页字段选中项」时留整区指纹（`pivotStore.ts:901`）；`attachCreatedPivots` 只比对表头
  （`:322`，整区比对 `:328` 仅在带 `area` 时做）。分组增删、差异档换基准项等改档表头不变，撤销后表头指纹照样对得上。
- 方向：经 `applyPivotRespec` 更新过的 def 一律带整区指纹（与 PV2-4 对导入改档表的处理一致）；丢弃后要能被用户看到（Y5）。

**Y4 字段菜单「清除该字段」连带清空计算字段、页字段选中项与分组**
- 现象：草稿里有页字段选中（产品=甲）、计算字段、数值分组 → 对一个**不在任何区**的字段（日期）点「清除该字段」→
  页字段下拉回到 (全部)、计算字段清单变空（值区的提成条目显示成「第7列」）、分组被清。没有计算字段时「应用」不拦截，应用后表的页字段筛选被静默丢掉。
- 证据：`s9_misc.py` M1；`s9b_misc_extra.py` M1b。
- 根因：`src/modals/PivotZoneEditor.tsx:142-149` 的 `clearField` 返回的新 cfg 没带 `...p`，PV2-5/7/8 后加的 `filterSelections` / `calcFields` / `grouping` 三个可选键被整体丢掉（PV2-3 时的遗留，其余操作都是 `{ ...p, … }`）。
- 方向：`clearField` 改成 `{ ...p, filters, rows, cols, values }`。

### 应修·低

**Y5 「定义未写入」toast 从不显示（保存链路丢弃透视定义时没有任何提示）**
- 现象：会话表改档 → 撤销 → 保存；或 Y2 的三种情形。文件里没有透视表，界面只报「已下载 xxx.xlsx」。变更观察器逐次采样保存全程的 toast，只有「已下载」。
- 证据：`s2_panel_respec.py` 第二段（`MutationObserver` 采样）；`s9_misc.py` M2 / M3 / M6。
- 根因：`src/App.tsx:2200-2212` 的 `applyCreatedPivotSaveResult` 调 `showToast(dropDef)` 之后，同一个同步块里紧接着又调一次 `showToast`（下载分支 `:2400-2410` 的「已下载」，写回已有文件分支 `:2370` 的「已保存」）；`showToast` 是单槽（`:706-709`），前一条从未渲染。
  写回分支为代码级推断（浏览器里只实测了下载分支）。
- 方向：把丢弃原因并进保存结果的那条 toast（或做队列）；`attach-failed:` 带上原因文本而不是统一文案。导入改档的「改档已失效」在确认框之前弹，能闪现到被「已下载」顶掉为止，同样受后半段影响。

**Y6 过户表在「全部刷新」时被多报一条「不支持应用内刷新」**
- 现象：导入表改档（过户）后点提示条「刷新」→ toast 第一行「已按当前数据刷新 4 张透视表」，第二行「Acc Imported2：不支持应用内刷新：未能读取该导入透视表的结构」——这张表实际已按会话表刷新成功。不改档时没有这条。
- 证据：`s7_multi_imported.py`；隔离复现（同数据三组：不改档 ✅ / 改会话表 ✅ / 改导入表 ❌）。
- 根因：`src/pivot/pivotStore.ts:1221-1230` 的收尾循环对 `importedNames` 里没在导入分支处理过的名字一律报不支持，没排除「已在会话 defs 里」的过户表；同时 `res.ok` 因此为 false，AI 的 `pivot_op refresh` 的回执也会带上这条 unsupported（代码级推断，未实跑）。
- 方向：收尾循环跳过 `sessionNames`。

**Y7 改档加页字段时旧表头第 2 行残留在新表上方**
- 现象：行=区域 列=季度 的会话表（6 列）→ 面板加页字段 → 锚点 A1→A3，页行写在第 1 行，**第 2 行 C–F 残留 `Q2 Q3 Q4 总计`**（原表头第 2 行），并随保存写进文件（`location A3:F8` 上方一行脏数据）。
- 证据：`s9b_misc_extra.py` M7；保存产物回读确认。导入表触发了迁移的路径（Y1 修复后）同样会有。
- 根因：`pivotStore.ts:1369-1394` 迁移时只从**新**锚点起清旧区，页行条带（`:553-563`）宽度只有页字段的两列，原锚点起第 1–2 行、第 3 列以远的旧表头没人清。
- 方向：迁移前先按旧锚点清掉旧区域（`def.rows × def.cols`），再写页行与新区。

**Y8 门禁缺口：XML 字段空间三段式没有回归用例**
- 见 §3.2：变异 M2 / M3 在产品套件与自检器下全绿。`probe-b-fieldspace.ts` + `probe-b-check.py` 的 12 格矩阵可直接改成 `test-pivot-create.ts` 的一组断言
  （至少：计算字段 + 分组并存时 `fieldGroup@par`、`rowFields/colFields` 的 x、`dataField@fld`、`cacheFields/pivotFields count`）。

### 建议

- **J1 已分组字段做差异档基准字段**：基准项下拉给的是源列原值（`20 / 45 / 75 …`）而不是桶标签（`PivotZoneEditor.tsx:188`）→ 应用内差异列**全空白**，
  写出 `baseField="3" baseItem="7"`——`baseField` 指向已退轴的源字段（`xml.ts:622-632`），应为追加的分组字段下标 + 桶序。建议基准字段下拉里隐藏已分组字段，或补齐桶标签口径。证据 `s9_misc.py` M4。
- **J2 分组追加字段重名不校验**：计算字段叫「销售额2」而「销售额」已分组（或源表本来就有「销售额2」列）时，写出两个同名 `cacheField`，自检 0 错误。
  证据 `probe-b-check.py` 的 `dup-name` / `dup-name-src`（I9）。建议生成追加名时跳过已占用的名字。
- **J3 分组表保存后同一会话即只读**（已知边界，帮助文案口径一致）：保存后会话 def 清空，表按导入表判定 `groupedField` → 工具条只剩 刷新 / 查看，
  改源再刷新提示「字段「销售额2」带数值分组（range）」，AI 的 `pivot-refresh` 回 `ok:false`。刚建表的用户容易困惑，建议文案里点明「保存后需重建」。证据 `s9_misc.py` M5。
- **J4 删除被其他公式引用的计算字段**：引用它的公式在清单里不标错，只有一条通用警示「当前配置无法生成透视表」，要打开编辑器才看得到具体原因（`PivotFieldPanel.tsx:89-96` 只在编辑器打开时校验）。
- **J5 测试类型注解丢失**：见 §3.3。
- **J6 页字段选中项在源里消失后的应用内状态**：刷新后页值格仍显示旧标签「Q2」、下拉当前值为空、表只剩「总计 0」，没有提示。建议回退成 (全部) 并提示。
- **J7 WPS / Excel 实开未做**：见 §7；PV2-9 的 8 项对拍矩阵本次未能独立复现。

## 7. 未完成项：WPS macOS 实开

- 任务要求分组「保存 → WPS 打开刷新分组一致」。尝试：`open -g -a wpsoffice <自造文件>` 两次（退出码 0），用 `orca computer` 读窗口——WPS 只有一个窗口、前后四次截图逐字节相同（标签数不变），
  文件没有打开成新标签；`hotkey Ctrl+Tab` 被拒：`background_unavailable — this app is in front and the target window is not its key window`；
  「访问标签页」按钮后台点击 `suspected_noop`；标签栏不进 AX 树，无法按元素定位到我的标签。
- 需要前台才能继续（`--restore-window` 会把 WPS 顶到前台、接管键盘指针），按 computer-use 规则不能自行添加，须主人授权。
- 已做到的替代证据：两份分组产物过了独立判读（`fieldGroup` / `rangePr` / `groupItems` / 轴下标 / 接线）与 openpyxl 对象模型读回，形状与 8a 探针定稿一致。
  **「WPS 打开不弹修复、刷新后分组一致」这一条仍是 PV2-9 的自述，没有第二双眼睛看过。**
- 留给手点的文件（全在 `temp/verify-pv2/out/browser/`）：`s4-group-numeric.xlsx`、`s4-group-date.xlsx`；建议一并开一下 Y1–Y3 的产物看 Excel / WPS 的表现：
  `f-b-undo-then-save.xlsx`（静态区分组、定义无分组）、`m4-grouped-diff.xlsx`（`baseField` 指向退轴字段）；另有 `temp/verify-pv2/out/b/` 里的 `b-dup-name.xlsx` / `b-dup-name-src.xlsx`（同名 cacheField）、`b-diff-grouped.xlsx`。
- 副作用说明：那两次 `open -g` 没有在 WPS 里留下任何可见变化（前后窗口截图逐字节相同，标签数不变）。不排除 WPS 在下次被激活时补开；若看到 `pvacc-wps-group-numeric.xlsx` 或 `s4-group-numeric.xlsx` 标签，是本次留下的自造文件，关掉不保存即可。本次没有点过、改过 WPS 里任何已有的标签。

## 8. 复跑

```sh
node node_modules/vite/bin/vite.js --port 5271 --strictPort --host 127.0.0.1 &
export SHEETPI_URL=http://127.0.0.1:5271/
audit-tools/probes/pv2-accept/run-all.sh     # 说明见同目录 README.md；标【发现 Yx】的 FAIL 是本报告的问题，修复后应翻绿
```

| 探针 | 本次结果 | 其中的 FAIL |
|---|---|---|
| 探针 A（过滤 × 计算字段） | 3201 / 0 | — |
| 探针 B（字段空间独立判读，18 件） | 685 / 4 | `diff-grouped` ×2（J1）、`dup-name` ×1、`dup-name-src` ×1（J2）；12 格矩阵全过 |
| s0 冒烟 | 2 / 0 | — |
| s1 提示条刷新 | 13 / 0 | — |
| s2 字段面板 | 25 / 1 | Y5 |
| s3 页字段 | 18 / 0 | — |
| s4 分组 | 31 / 0 | — |
| s5 计算字段 | 25 / 0 | — |
| s6 计算字段×值显示方式 | 8 / 0 | — |
| s6a 虚拟列×筛选×分组 | 10 / 0 | — |
| s7 多表共存 | 19 / 1 | Y6 |
| s7b 导入表二次改档 | 24 / 2 | Y1 ×2 |
| s8 撤销链 | 20 / 1 | Y3 |
| s9 杂项 | 11 / 6 | Y2 ×2、Y4、J1、J6、Y2+Y5 |
| s9b 补充 | 2 / 2 | Y4、Y7 |

---

*验收完成于 2026-12-17。无阻断；应修 8 条（Y1–Y4 为中）；WPS 实开因前台限制未完成；不动 main。*

---

## 9. 补修（分支 `hz915/pv2-fix` / `hz915/pv2-9-fix`，基于 pv2-9 @376607c，2026-12-17）

按本报告 Y1–Y8 逐条修复，每条独立提交；验收探针（audit-tools/probes/pv2-accept/，未改动一字）里
标【发现 Yx】的 FAIL 全部翻绿。验收原文（§0–§8）保持原样放在上方。

### 9.0 提交清单

| # | 提交 | 内容 |
|---|---|---|
| Y4 | `1464529` | `PivotZoneEditor.pivotCfgOps.clearField` 改为 `{ ...p, filters, rows, cols, values }`，不再丢 `filterSelections / calcFields / grouping` |
| Y1 | `a597142` | `ImportedOriginInfo` 新增 `baseSpec`（原表 convertImportedPivot 产物，App.tsx `prepareImportedPivotEdit` 登记时带上）；`applyPivotRespec` 合成基座 def 用它，不再拿 `nextSpec` 冒充旧表 |
| Y7 | `c5073ff` | `applyPivotRespec` 锚点迁移分支：迁移前按旧锚点清掉旧区域（def.rows × def.cols），页行条带只盖两列的残留清干净 |
| Y2 | `06013aa` | ①model.ts 新增 `dateLabelToIso / excelSerialToIso / pivotLabelMatchesItem`（显示文本 ↔ 序列数按日粒度互认）；②xml.ts 写出器三处下标查找（pageField@item、多选隐藏项、差异档 baseItem）走同一对认；③`computeRefreshedPivot` 重算前清洗页字段选中项（标签在源里消失→重置为「全部」，多选保留仍存项） |
| Y3 | `62e28ed` | `PivotSessionDef` 新增 `respeced`，`applyPivotRespec` 置真；`computeRefreshedPivot` 的 keepArea 加 `def.respeced`，选中项被清洗时显式清掉残留旧整区指纹 |
| Y5 | `ede1173` | `applyCreatedPivotSaveResult` 不再直接 toast，丢弃原因随回执返回（`dropMessages`）；`attach-failed / self-check-failed` 带引擎原因（新 i18n 键 `pivot.pv2.dropDefReason`，zh/en 对称）；摘旧预检的「改档已失效」攒进 `dropNotes` 并进收尾 toast，确认框取消/静默中止路径在 abort 处单独弹；新 `composeSaveToast` 组装（showToast 单槽） |
| Y6 | `972b089` | `refreshPivot` 收尾循环跳过 `sessionNames`（过户表已在会话分支刷新成功，不再多报 unsupported-imported） |
| Y8 | `87bb650` | `scripts/test-pivot-create.ts` 新增 `testPv27Pv28FieldSpace`：计算字段 0/1/2 × 分组（无/行数值/列日期/行+列）12 格矩阵 + 筛选+计算字段+日期分组+多值全叠加格，逐格断言 cacheFields/pivotFields count、fieldGroup@par/@base、追加 cacheField、rowFields/colFields x、追加 pivotField axis+items、dataField@fld、pageField@fld/@item、整包校验零错误 |

回归用例（同在 test-pivot-create.ts，共 +139 断言）：
- Y2 `testPv2Y2DateLabelBridge`：快照序列数网格 + 日期页字段选中 → 部件写出且 `@item` 指对序列数共享项（「定义必在」）；差异档基准字段=日期 → baseItem 下标指对；失效/有效/部分有效选中三态清洗。
- Y3 `testPv2Y3RespecAreaFingerprint`：撤销态（静态区分组、def=叶行态+respeced）保存 → 部件数 0；静态区与 def 一致时定义必在 + 整包零错误。
- Y8 见上；**变异核对**（git archive 副本）：M2（appendedIdx 去掉 `+ calcFields.length`）与 M3（axisIdx 改回 `sharedItems.length + ord`）各自令本套件报 **12 FAIL**（修复前四套全绿）——验收 §3.2 的门禁缺口由此钉住。

### 9.1 门禁终态（全部实测）

| 门禁 | 结果 |
|---|---|
| `tsc --noEmit` | 0 错 |
| `test-pivot-create` | **1612 通过 / 0 失败**（基线 1473 + 新增 139） |
| `test-pivot` / `test-pivot-package` / `test-pivot-getpivotdata` | 61 / 57 / 49，全 0 失败（= 基线） |
| `test-chart-wizards` | 214 ok / 0 FAIL（= 基线） |
| `test-regress-assistant` | 269 ok / 0 FAIL（= 基线） |
| `test-confirm-undo` | 61 passed / 0 failed（= 基线） |
| `test-i18n` / `test-i18n-live` / `test-ai-prompt-guard` | 22 / 7 / 8，全 0 失败（= 基线，守卫基线未刷） |
| `test-regressions` / `test-batch-ops` / `test-feature-toggles` / `test-assistant-api` | 121 / 182 / 38 / 94（= 基线） |
| `test-voice` / `test-voice-lang` / `test-search` / `test-sheets-panel` | 182 / 15 / 73 / 30（= 基线） |
| `test-companion` / `test-companion-prefs` / `test-qa-p1` | 105 / 35 / 102（= 基线） |
| `test-regress-files-summary` / `test-regress-readrange` / `test-regress-markdown` / `test-char2text` / `test-daily` / `test-convert` | 112 / 59 / 47 / 31 / 46 / 退出 0（= 基线） |
| `vite build` | 通过（1.5s） |
| e2e 正式两跑 | 都是 **680 ok / 11 FAIL**，FAIL 清单 md5 两跑一致（`ad2f7a74…`），失败清单与既有尾段抖动逐条相同，无透视段失败 |
| `cargo test` | 未跑（本轮零 Rust 改动；pv2-9 基线 61/0/2） |

### 9.2 验收探针复跑（探针一字未改）

| 探针 | 验收基线 | 本次 | 【发现 Yx】翻绿 |
|---|---|---|---|
| 探针 A（过滤 × 计算字段） | 3201 / 0 | 3201 / 0 | — |
| 探针 B（字段空间独立判读，18 件） | 685 / 4 | 685 / 4（同 4 条 = J1×2 + J2×2，建议级） | — |
| s0 冒烟 | 2 / 0 | 2 / 0 | — |
| s1 提示条刷新 | 13 / 0 | 13 / 0 | — |
| s2 字段面板 | 25 / 1（Y5） | **26 / 0** | Y5 ✓ |
| s3 页字段 | 18 / 0 | 18 / 0 | — |
| s4 分组 | 31 / 0 | 31 / 0（首跑 CDP 断连环境抖动，复跑全绿） | — |
| s5 计算字段 | 25 / 0 | 25 / 0 | — |
| s6 计算字段×值显示方式 | 8 / 0 | 8 / 0 | — |
| s6a 虚拟列×筛选×分组 | 10 / 0 | 10 / 0 | — |
| s7 多表共存 | 19 / 1（Y6） | **20 / 0** | Y6 ✓ |
| s7b 导入表二次改档 | 24 / 2（Y1×2） | **25 ok / 1 FAIL**（见下） | Y1 ✓（两条「已更新透视表…」） |
| s8 撤销链 | 20 / 1（Y3） | **21 / 0** | Y3 ✓ |
| s9 杂项 | 11 / 6（Y2×2、Y4、J1、J6、Y2+Y5） | **16 / 1**（唯一 FAIL = J1，建议级） | Y2 ✓×2、Y4 ✓、Y5 ✓；**J6 顺带翻绿**（选中项清洗使页值格回「(全部)」，未额外做提示） |
| s9b 补充 | 2 / 2（Y4、Y7） | **4 / 0** | Y4 ✓、Y7 ✓ |

两条说明：
- **s7b 剩下的一条 FAIL 是探针的旧前提断言，不是产品问题**：「(d) 失败后表未被改动（静态区 = 原值）」按 Y1 的 bug 行为写死「首次改档加页字段必然失败」；修复后 (d) 应用**成功**（另一条断言 `d1.applied` 正是【发现 Y1】、已翻绿），表自然被改写为新区——两条互斥，修后必翻这条。未改探针原文。
- s4 首跑在 CDP WebSocket 断连（`Connection to remote host was lost`，环境抖动）；复跑 31/0。同批 s5–s7b 未受影响。

### 9.3 WPS macOS 实开补验（restore_window 经主人授权；只碰 5 个自造文件）

做法：`open -a wpsoffice <文件>` + orca computer（AX 树 / 坐标点击 / `screencapture -x` 全屏核实）。
WPS 的浮动弹窗（「希望替换掉…目标单元格的内容吗?」「此工作簿已引用其他表格数据…」）是 list-windows
不列出的独立窗口：坐标点击报 `window_not_focused` 时错误信息会透露覆盖点的真实 window id，
对该 id 跑 `get-app-state` 拿弹窗 AX 树再点按钮。

| 产物 | 结果 |
|---|---|
| `s4-group-numeric.xlsx` | ✅ 打开无修复弹窗；WPS 识别为真透视表（分析页签激活、字段面板显示追加字段「销售额2」在行区）；桶 0-119 6/360、120-219 4/615、220-310 2/540、总计 12/1515 与文件静态区一致。**强验证**：改源 D2 120→999 后点分析「刷新」→ 桶重算 0-119 6/360、120-219 **3/495**、220-319 2/540、新桶 **920-999 1/999**、总计 12/**2394** —— 数值分组在 WPS 打开/刷新/重算全程一致 |
| `s4-group-date.xlsx` | ✅ 无修复弹窗；月桶 1月~6月 = 165/310/355/255/225/205、总计 1515（= oracle）；字段面板「日期2」在行区。**强验证**：改源 F2 2026-01-05→2026-07-05 后刷新 → 1月 **45**、新增 **7月 120** 桶、总计仍 1515 |
| `m2-date-page.xlsx`（Y2 产物） | ✅ 定义存活：打开无修复弹窗、识别为透视表（名 Acc M2、字段面板 日期 在筛选器区、区域在行区）。磁盘文件 `pageField fld="5" item="0"`（→ 共享项 `<n v="46027">`= 2026-01-05）核对无误。⚠️ **新发现（建议级，见 9.4-①）**：WPS 的 open-refresh 弹一次「替换目标单元格内容」确认；确认后页字段选中显示 (全部)、总计 1515 —— 选中项未保持 |
| `m3-date-diff.xlsx`（Y2 产物） | ✅ 定义存活：日期行标签按日期渲染（2026/1/5 … 2026/6/28）、透视表名 Acc M3。⚠️ 同 9.4-①：**差异列全 #N/A**（文件里 `showDataAs="difference" baseField="5" baseItem="0"` 核对无误） |
| `m7-respec-page.xlsx`（Y7 产物） | ✅ 全对：页行「产品 / (全部)」在第 1 行、**第 2 行整行空**（点选 A2 后 AX 公式栏读数为空，蓝 S 角标是输入法浮层非单元格内容）、新表锚 A3 起（求和项:销售额 / 列标签 / Q1–Q4 / 总计）、数值逐格 = oracle（东区 165/80/95/205=545、西区 230/45/160/130=565、南区 −/310/5/20/75=405、总计 395/435/275/410/1515）；字段面板 产品→筛选器、区域→行、季度→列 |

### 9.4 补修期间的新发现（建议级，不在 Y1–Y8 范围、未改动）

1. **日期列共享项写成数值序列数，WPS 重建日期层级后索引引用失配**：写出器对日期列产出
   `<n v="46027"/>` 型共享项（`containsNumber="1"`、cacheField `numFmtId="0"`）。Excel 语义可接受
   （@item/baseItem 按下标引用成立），但 WPS 打开刷新时按日期层级重建字段，页字段选中回退「全部」
   （m2）、差异档 baseItem 解析失败整列 #N/A（m3）。方向：日期列共享项改写 `<d v="…T00:00:00"/>`
   + `containsDate` + `numFmtId="14"`（Excel 样本同款），预计同时修好两处；涉及写出器形状变更，
   需要同步动 probe-b 判读与既有断言（多处断言 `containsNumber="1"`），建议单开一轮。
2. **WPS open-refresh 的「替换目标单元格内容」确认框**（m2 触发，s4 两件未触发）：一次性人工确认，
   非修复弹窗；疑与 m2/m3 的 location ref 和 WPS 重算尺寸差异有关，随 9.4-1 一并观察。
3. `scripts/test-pivot-create.ts` 的 `testPv25XmlWriteBack` 里遗留一行调试输出（`console.log("DBG roundTrip …")`，
   pv2-6 断言翻正重建时带入），不影响结果；顺手清可随下一轮。

### 9.5 给复验的核对点清单

1. 门禁数字按 §9.1 复跑；test-pivot-create 应得 1612/0（比验收基线多的 139 条全部来自 Y2/Y3/Y8 新回归）。
2. 探针复跑按 §9.2 对照；**只看【发现 Yx】行**——s7b 的「(d) 失败后表未被改动」FAIL 属探针旧前提（9.2 说明一），
   s9 的 J1 / 探针 B 的 J1×2 + J2×2 属建议级未修项，预期保持 FAIL。
3. Y2 的「定义必在」回归：`test-pivot-create.ts` 搜 `testPv2Y2DateLabelBridge`（快照序列数 + 日期页字段 →
   部件数 1、@item 指对）；想验证有牙可对 `src/pivot/model.ts` 的 `pivotLabelMatchesItem` 做变异（改成恒 false），
   该用例与 Y8 矩阵应同时红。
4. Y3 的回归：`testPv2Y3RespecAreaFingerprint`（撤销态保存部件数 0 / 一致态必在）；变异点
   `src/pivot/pivotStore.ts` 的 `keepArea` 去掉 `def.respeced === true` 即红。
5. Y8 变异核对已在补修时做过：M2/M3 各 12 FAIL（见 §9.0）；复验可抽查任一。
6. WPS 实开可按 §9.3 抽查；5 个自造文件里 s4 两件的**源数据被我改过且未保存**（D2=999、F2=2026-07-05，
   就在 WPS 内存里）——复验重开文件前先关掉不保存，或以磁盘文件为准重新打开。
7. 分支：`hz915/pv2-fix` 与 `hz915/pv2-9-fix` 同点推进（fix 分支由协调者建、9-fix 为本次工作分支），
   全部提交在 `87bb650`（Y8）为头；未 push、未动 main。

*补修完成于 2026-12-17。Y1–Y8 全部修复、验收探针【发现 Yx】全翻绿、门禁全绿、WPS 补验完成（2 组分组件强验证 + Y2/Y7 产物实开）；新发现 3 条建议级（§9.4）未动。*

---

## 10. 最终复验（补修后，2026-12-17）

> 对象：`hz915/pv2-9-fix` @ `0e14f11`（Y1–Y8 八个独立提交 + §9 补修节）。复验分支 **`hz915/pv2-final-verify`** = 9-fix + 验收探针原样（与首轮提交 `4eba9e5` 逐字节一致；补修方工作区里的副本也逐字节一致）+ 本节与新探针 `s10_reverify.py`。
> 数据仍全部自造；期望值仍由独立 oracle 给出，保存产物仍用 ElementTree + openpyxl 另起一套判读。只读复验，未改产品代码。

### 10.0 结论

- **7 / 8 通过**：Y1、Y3、Y4、Y5、Y6、Y7、Y8 的修法与行为都核对过；门禁全绿；验收探针里标【发现 Yx】的行全部翻绿，§9.2 的数字逐项对上，s7b 那条「旧前提断言」的翻转说明**成立**。
- **Y2 没有收口，而且「定义必在」带来新的失败形态**：
  - **R1（应修·中）**：日期列做页字段 / 差异档基准，定义现在写得出来（仅限 ISO 显示格式），但**读不回**——文件重开后在 SheetPi 里点刷新，表被刷成「总计 0 + 一行旧总计残留」，差异列整列空白；WPS 打开即刷新后页字段回退 (全部)、差异列整列 #N/A。修复前这类文件没有定义，静态值是对的、也没有「刷新出错」这条路。
  - **R2（应修·低）**：日期桥只认 ISO 显示文本；`yyyy/m/d`（中文环境的默认短日期）等格式下定义仍被丢弃，区别只是现在 toast 里有原因（Y5 生效）。
- **判定：暂不能报「可并 main」。** 卡点只有 Y2 一条。两条出路，协调者选：
  - **方案甲（最小改动，可立即并）**：把 Y2 写侧的日期桥收回去——保留「定义不写 + Y5 明示原因」和选中项清洗。这等于回到安全态：应用内可用、保存时明确告诉用户透视表没写进去，不会出现「刷新后数字错」的文件。改动量很小，只需把 `testPv2Y2DateLabelBridge` 的 A / B 两段翻成「定义不写、原因可见」。
  - **方案乙（做完再并）**：日期列规范化一轮——写出 `<d v="…T00:00:00"/>` + `numFmtId="14"`（补修方 §9.4-1 的方向），并让面板读源、保存重算、解析读回三条链路对日期列用同一套标签。这一轮同时解决 R1、R2 和 §9.4-1。
  - 无论哪条，收口后不必再走完整验收：复跑 `s10_reverify.py`（R 行应全绿）+ s2 / s9 + Node 门禁即可。
- 另有两条不卡合并的：Y3 的新增单测回归是假牙（G-2，应修·低）；§9.4-1 我定为应修·低（不建议只记 backlog），随 Y2 一并处理。

### 10.1 门禁复跑（复验分支）

| 门禁 | 本次实测 | 对照 |
|---|---|---|
| `test-pivot-create` | **1612 / 0** | = §9.1（1473 + 139） |
| 其余 26 套 Node | 全部退出 0，数字与 §2 逐项相同 | — |
| `tsc --noEmit` | 0 错 | — |
| `vite build` | 通过（9122 模块） | — |
| `cargo test` | 未跑（相对 pv2-9 零 Rust 改动） | — |
| e2e 第 1 跑 / 第 2 跑 | 680 ok / 11 FAIL；680 ok / 11 FAIL | 两跑 FAIL 清单相同，失败项与首轮（pv2-9）逐条相同 |

### 10.2 验收探针复跑（探针一字未改）

| 探针 | 首轮（pv2-9） | 本次（9-fix） | 说明 |
|---|---|---|---|
| 探针 A（过滤 × 计算字段） | 3201 / 0 | 3201 / 0 | — |
| 探针 B（字段空间独立判读，18 件） | 685 / 4 | 685 / 4 | 同 4 条 = J1×2 + J2×2（建议级，未修） |
| s0 / s1 / s3 / s4 / s5 / s6 / s6a | 2 / 13 / 18 / 31 / 25 / 8 / 10，全 0 FAIL | 同 | — |
| s2 字段面板 | 25 / 1 | **26 / 0** | Y5 ✓ |
| s7 多表共存 | 19 / 1 | **20 / 0** | Y6 ✓ |
| s7b 导入表二次改档 | 24 / 2 | **25 / 1** | Y1 ✓；剩的 1 条见 10.3 |
| s8 撤销链 | 20 / 1 | **21 / 0** | Y3 ✓ |
| s9 杂项 | 11 / 6 | **16 / 1** | Y2 ✓×3、Y4 ✓、J6 ✓；剩的 1 条 = J1（建议级） |
| s9b 补充 | 2 / 2 | **4 / 0** | Y4 ✓、Y7 ✓ |
| **s10 最终复验（新）** | — | **34 / 9** | 9 条 FAIL 全是 Y2 残留：R2×5、R1×4（见 10.5） |
| **s11 日期桥格式矩阵（新，纯函数）** | — | **7 / 8** | 8 条 FAIL = R2：同一个日期的 8 种非 ISO 显示文本都对不上序列数共享项 |

与 §9.2 的表逐格一致；s4 本次首跑即 31 / 0，没有再遇到 CDP 断连。

### 10.3 §9.2 说明的核对：成立

`s7b_imported_twice.py` 的 (d) 段是按 Y1 修复前的行为写的，两条断言互斥：

```python
L.check(eq(trim(pad(r["gAfter"])), EXP_BEFORE), f"(d) 失败后表未被改动（静态区 = 原值）")            # 前提：应用必然失败
L.check(r["d1"]["applied"], f"【发现 Y1】导入表首次改档就加页字段 → 应用失败：{r['d1']['toast'][:150]!r}")  # 修复后应翻绿
```

本次 FAIL 行正是前一条，同一段的【发现 Y1】已是 ok——修复后应用成功，表自然被改写成新布局，前一条必翻。不是产品问题。
成功路径本身我用 `s10_reverify.py` 的 E4 正向核对过（见 10.4 的 Y1 一行）。

### 10.4 修法抽查（Y1–Y8）

| 项 | 修法 | 我的核对 | 结论 |
|---|---|---|---|
| **Y4** | `clearField` 带 `...p` | s9 M1 / M1b、s9b、s10-E5：对不在任何区的字段「清除该字段」后，页字段选中、计算字段、分组全在；清除页字段本身只移除它自己的选中；清除已分组字段只把它从行区拿掉 | ✅ |
| **Y1** | `ImportedOriginInfo.baseSpec`；合成基座 def 的「旧」属性取它 | s7b (d)(e)、s10-E4：导入的 6 列表首次改档就加页字段 → 应用成功、锚点 A1→A3、静态区 = oracle、撤销一步回原表 / 重做、过户后画布下拉可改选；保存产物 `pageField fld="2" item="0"`（→甲）、`location A3:F7`、独立判读全过 | ✅ |
| **Y7** | 迁移前先按旧锚点清旧区域（在占用检查之后、同一撤销批次内） | s9b M7、s10-E4：应用内与保存产物的第 2 行都干净；WPS 里对 m7 产物只读截图核对，第 2 行空 | ✅ |
| **Y6** | 收尾循环跳过 `sessionNames` | s7 | ✅ |
| **Y3** | def 加 `respeced`，`keepArea` 带上它 | s8、s10-E7（差异档换基准项——和分组一样是「只动数据区」的改档）：撤销后保存，定义被整区指纹拦下，原因并进 toast | ✅ 行为；**❌ 单测回归是假牙（G-2）** |
| **Y5** | 丢弃原因随回执带出，并进收尾那条 toast | s2、s9、s10-E1 / E7：toast 全文含「透视表「X」的定义未写入：<原因>」 | ✅ |
| **Y8** | 12 格矩阵 + 全叠加单测 | 变异核对：cacheDefinition 的 `appendedIdx` 去掉 `+ calcFields.length`、pivotTable 的 `axisIdx` 改回 `sharedItems.length + ord`，各自 **9 FAIL**（1612 → 1603 / 9） | ✅ 有牙 |
| **Y2** | 写侧三处下标查找走日期桥 + 选中项清洗 | 写侧只对 ISO 文本有牙（把桥退回「只认精确相等」，`testPv2Y2DateLabelBridge` 当场抛错）；清洗三态有牙（直接调 `computeRefreshedPivot`） | ⚠️ 见 10.5 |

**G-2（应修·低）Y3 的单测回归没有牙。** `testPv2Y3RespecAreaFingerprint` 是手搭一个自带 `area` 与 `respeced` 的 def 直接调 `attachCreatedPivots`，
从头到尾没经过 `computeRefreshedPivot` / `applyPivotRespec`——测的是 PV2-4 就已经会做的「带 area 就比对」，不是这次的修复。
把 `keepArea` 里的 `def.respeced === true` 去掉，`test-pivot-create` 照样 1612 / 0。§9.5 第 4 点「变异点 … 即红」不成立。
产品行为本身没问题（s8、s10-E7 实测）。方向：让用例走 `computeRefreshedPivot`，断言改档后的 def 带 `area`、选中项被清洗时 `area` 被清掉。

### 10.5 Y2 残留

**R1（应修·中）读回链路没通——「定义必在」之后新增的失败形态**

自造数据、日期列 `yyyy-mm-dd`、页字段选 `2026-01-05`（应用内：东区 120 / 总计 120），保存后：

- 磁盘文件：`pageField fld="5" item="0"`，日期共享项是 `<n v="46027"/>` 型序列数——下标本身对（**R1c**：但 `location ref="A3:B4"`，静态区实占 A3:B5）。
- 重开这份文件（`s10` E2）：
  - **R1a** 画布下拉的选项与选中项是序列数文本：`'' / '46027' / '46042' …`，选中的是 `'46027'`。
  - **R1b** 改源（D2 120→220）→ 点提示条「刷新」→ toast「已按当前数据刷新 1 张透视表」，静态区变成
    `行标签|求和项:销售额` / `总计|0` / `总计|120`——**应为 东区 220 / 总计 220**；第一行是「筛选后无行」的空表总计，最后一行是没清掉的旧总计。
- 差异档基准字段=日期（`s10` E3，应用内 0 / −75 / 110 … = oracle）：**R1d** 重开 → 改源 → 刷新，差异列整列空白（应为 0 / −175 / 10 …）。
- WPS（补修方 §9.3 的实测，截图我看过）：打开即刷新后页字段回退 (全部)、总计 1515（保存时是 2026-01-05 / 120）；差异列整列 #N/A。

根因：同一个日期格在三条链路里各说各话。面板与刷新读源取**显示文本**（`2026-01-05`），保存与解析用的是**序列数**（共享项 `46027`）。
这次的桥只架在写出器里（而且只认 ISO 文本）；`compute` 的筛选匹配（`rowMatchesSelection` 只认标签全等）和解析侧没人管——
读回后 `filterSelections` / `baseItem` 是 `'46027'`，对不上行标签 `2026-01-05`。写出时算 `location` 用的快照网格同理对不上，所以按空表算小了（R1c）。

和修复前对比：pv2-9 上这类文件没有定义，重开后静态值是对的，也不存在「刷新出错」这条路；现在是定义在、SheetPi 与 WPS 两边刷新都错。
按「修复引入的回归先补修再并」的口径，这一条需要在合并前处理（方案甲或乙）。证据：`s10_reverify.py` E2 / E3；
产物 `temp/verify-pv2/out/browser/rv-date-page-iso.xlsx`、`rv-date-diff-iso.xlsx`。

**R2（应修·低）日期桥只认 ISO 显示文本**

日期列换成别的数字格式（`s10` E1）：应用内全部正确（东区 120 / 总计 120），保存后透视部件数：

| 日期列格式 | 部件数 | 说明 |
|---|---|---|
| `yyyy-mm-dd` | 1 | 定义写出（R1 的范围） |
| `yyyy/m/d` | 0 | 中文环境的默认短日期 |
| `yyyy.m.d` | 0 | |
| `yyyy"年"m"月"d"日"` | 0 | |
| `m/d/yyyy` | 0 | |
| `yyyy-mm-dd hh:mm` | 0 | |

丢弃时 toast 有原因（「页字段「日期」的选中项「2026/1/5」不在共享项里（源数据可能已变）」），不再无声。
纯函数层（`s11_date_bridge.ts`）：`pivotLabelMatchesItem('46027', '2026/1/5')` 返回 false——最后一支写成了 `iso === want.trim()`，没把 `want` 过一遍 `dateLabelToIso`。
年月在前的那些格式（上表第 2–4 行）改一行就能对上；`m/d/yyyy`、带时间的要扩解析，和 R1 是同一件事。

### 10.6 WPS 补验核对

- **数字对得上独立 oracle**：数值分组件改源 D2 120→999 后点「刷新」→ 总计 2394、各桶 6/360、3/495、2/540、1/999——按 WPS 自己的规则
  （起点 = 数据最小值 20、步长 100）算出来就是这些；日期分组件改源 F2 → 2026-07-05 后 1月 45、新增 7月 120、总计仍 1515，也对。
  说明分组在 WPS 里是活的，改源刷新会重算。
- **证据留档不全**：`/private/tmp` 里只有 m2 / m3 / m7 的截图，s4 两件「改源刷新后」没有截图或 AX 记录；据 §9.5-6 这两个标签在 WPS 里还开着
  （源数据改过、未保存），但切标签要前台，复验时主人在用机器，**这一条我没有独立目验**，按「数字自洽」采信。
- PV2-9 留下的 06 / 07 两张截图我看了：分组件在 WPS 里无修复弹窗、识别为透视表（「销售额2」「日期2」在行区）；日期分组逐格一致；数值分组值守恒、桶边界按 WPS 规则重建（它的建议 1，仍未处理）。
- 我自己只读截了 WPS 当前窗口（`m7-respec-page.xlsx`，`temp/verify-pv2/shots/wps-rv-01.png`）：页行「产品 / (全部)」、第 2 行空、新表从第 3 行起，数值逐格 = oracle——Y7 在 WPS 里也成立。
- 观察（不在本轮范围）：WPS 的行标签顺序是 东区 / 西区 / 南区，应用内是 东区 / 南区 / 西区，刷新后行序与静态区不同。

### 10.7 补修期间新发现的定级（§9.4）

1. **日期列共享项写成序列数 → WPS 刷新后页字段回退 / 差异列 #N/A：定为应修·低，不建议只记 backlog。**
   它和 R1 是同一个根因（日期列在写出、读回、WPS 三处的类型与标签不一致），后果是「WPS 打开后看到的数字与保存时不同」（筛选丢了，变成未筛选的总计）和一列 #N/A，
   不是单纯的显示差异；单看 WPS 这一侧够不上「中」，但应和 R1 捆在同一轮处理。补修方给的方向（`<d v="…T00:00:00"/>` + `numFmtId="14"`）是对的，
   只修 WPS 一侧不够——SheetPi 自己的读回（R1a–d）也得一起做。另：Excel 的表现没人看过；`testPv2Y2DateLabelBridge` 里 `containsNumber="1"` 的断言届时要一起翻。
2. **「希望替换掉 … 目标单元格的内容吗」确认框**（m2 触发）：不是修复弹窗。推断与 R1c 相关——定义里的 `location` 比静态区小，WPS 重算后要往外扩才问；R1 修好后应随之消失，届时复核。
3. `testPv25XmlWriteBack` 里遗留的一行调试输出（`DBG roundTrip`，`test-pivot-create.ts:3248`）：无害，随手清。

### 10.8 本轮问题清单

| 级别 | 编号 | 问题 | 证据 |
|---|---|---|---|
| 应修·中 | **R1** | Y2 读回没通：日期页字段 / 差异基准的文件重开后在 SheetPi 刷新得到错表（总计 0 + 残留行 / 差异列空白），WPS 打开即回退 (全部) / #N/A；`location` 按空表算小 | s10 E2 / E3；§9.3 的 m2 / m3 截图 |
| 应修·低 | **R2** | 日期桥只认 ISO 显示文本；`yyyy/m/d` 等格式定义仍被丢弃（有 toast 原因） | s10 E1；s11（7 / 8） |
| 应修·低 | **G-2** | Y3 的单测回归是假牙：去掉 `def.respeced === true` 照样全绿 | 变异 y3：1612 / 0 |
| 应修·低 | **N-1**（= §9.4-1） | 日期列共享项写成序列数，WPS 刷新后筛选 / 差异档失效 | §9.3；与 R1 同根因 |
| 建议 | O-1 | 清掉的分组字段再加回轴区，旧分组自动恢复（菜单里有摘要和「清除分组」，可见可清） | s10 E5 |
| 建议 | — | 数值分组桶边界：WPS 按数据最小值重建，与应用内标签不同（PV2-9 的建议 1，仍未处理） | PV2-9 截图 06 |
| 未动 | J1–J5 | 首轮的建议级原样保留（J6 已随选中清洗翻绿） | s9、探针 B |

### 10.9 复跑

```sh
export SHEETPI_URL=http://127.0.0.1:<端口>/
audit-tools/probes/pv2-accept/run-all.sh          # s10 已并入；【发现 Yx】应全绿，s7b 那条旧前提断言除外
```

*s10 的 9 条 FAIL（R1×4、R2×5）与 s11 的 8 条 FAIL 在 Y2 收口后应全部翻绿；方案甲下 E1 / E2 / E3 / s11 的断言要相应改成「定义不写、原因可见」。*

---

*最终复验完成于 2026-12-17。Y1、Y3–Y8 通过；Y2 未收口（R1 应修·中、R2 应修·低），暂不能报「可并 main」；给出方案甲（收回写侧日期桥，可立即并）与方案乙（日期列规范化后再并）。*

---

## 11. 补修②：日期列规范化（方案乙，分支 `hz915/pv2-9-fix2`，基于 pv2-9-fix @0e14f11，2026-12-17）

按终验 §10.4 的裁定走方案乙：同一个日期格在面板/保存/解析三条链路各说各话是 R1/R2/N-1 的
共同根因，定死一套规范形——**写出 `<d v="ISO T00:00:00"/>` + cacheField numFmtId=14**
（Excel 日期语义，WPS 重建日期层级同认），**内部匹配键 = ISO 日期（日粒度）**，任何链路的
标签先归一到日期部件再比。

### 11.1 实现（提交 `d87ac75`，一份提交含全部六文件）

| 链路 | 改动 |
|---|---|
| 写出（保存写回） | `xml.ts`：`scanColumn` 日期列写 `<d>` 规范 ISO + Excel 同款形状（containsNonDate/containsDate/containsString 全 0 + minDate/maxDate）；cacheField numFmtId=14；records 按 `<d>` 共享项下标写 `<x>`；混合列（有转不了的值）回退普通扫描；`PivotWriteOptions.dateCols` 由调用方标注。`pivotStore.ts`：`typedSnapshotGrid` 扩到「快照 styles 判日期列」（≥80% 非空数值格带日期格式，与 typed 读源同阈值；分组日期列并入）并回传列号，attach 与摘旧预检同传 |
| 面板/匹配（compute） | `compute.ts`：页字段过滤 `rowMatchesSelection`、差异档行基准（levelKeyMaps）、列基准三处匹配走 `pivotLabelMatchesItem`——读回的 ISO 选中/基准对显示文本与序列数格都成立（R1b/R1c/R1d 的解）；`pivotStore.ts` 的选中项清洗 `sanitizeStalePageSelections` 同走日期部件互认（ISO 选中项不再被误清洗） |
| 解析（读回） | `parse.ts`：`<d v>` 剥 `T00:00:00` 成规范 ISO；**legacy `<n v>` + numFmtId 14..22（内置日期格式）按序列数换算 ISO**（旧版 SheetPi/WPS 另存形状兼容）；numFmtId 入模型。页字段下拉选项、选中项解析（resolvePageFieldSelection）、差异档基准项（cacheFieldItems）三条读回链路拿到同一套标签（R1a 的解） |
| 纯函数（model.ts） | `dateLabelCandidates`：YYYY-M-D / YYYY-M、**M/D/YYYY ↔ D/M/YYYY 歧义双候选**（两位都 ≤12 时两种读法都认）、M月D日（无年）、尾部时间剥离（空格/T + hh:mm[:ss]）；`sameDateParts`（月日相等 + 年相等或任一侧无年）；`canonicalDateLabel`（写出归一，月日在前的歧义格式**不猜**、返回 null）；`pivotLabelMatchesItem` 改按部件互认（序列数双向）；sharedItems 模型加 `isDate/containsDate/containsNonDate/minDate/maxDate`，kind 扩 `"d"`；`pivotSharedItemText` 对 d 剥尾巴 |

面板侧候选标签**不改**：下拉照旧显示源格式文本（s10 E1 六种格式的页值格断言依赖这一点），
规范化只发生在匹配与写出的键上。无格式信息的快照（老测试/无样式源）保持 `<n>` 序列数共享项，
写出器的日期桥照样对认——R2 的保底路径，行为不回退。

### 11.2 Y3 假牙换真牙（终验 G-2）

`testPv2Y3RespecAreaFingerprint` 增补 `computeRefreshedPivot` 真链路断言：respeced def（无选中、
无 imported）重算后**必须带整区指纹**（`keepArea` 含 `def.respeced === true` 的直接证据），
对照组断言普通 def 不带。变异核对（git archive 副本）：keepArea 去掉 `def.respeced === true`
→ 该两条当场红（1612 基线断言不受影响，变异只红新牙）。

### 11.3 门禁终态（全部实测）

| 门禁 | 结果 |
|---|---|
| `tsc --noEmit` | 0 错 |
| `test-pivot-create` | **1668 通过 / 0 失败**（基线 1612 + 新增 56：Y2-A 日期列形状 + 序列数保底腿、Y3 真牙 + 日期清洗三态、`testPv2DateNormalize` 全套；顺手清了 testPv25XmlWriteBack 遗留 DBG 行，终验 §10.7-3） |
| 其余 Node 套件 | 与 §9.1 逐项同：61/57/49/214/269/61/22/7/8/121/182/38/94/182/15/73/30/105/35/102/112/59/47/31/46，全 0 失败 |
| `vite build` | 通过（2.9s） |
| e2e 正式两跑 | 都是 **680 ok / 11 FAIL**，FAIL 清单 md5 两跑一致（`21f449e3…`，与既有尾段抖动逐条相同，无透视段失败）；预热跑在 444 ok 崩（已知 vite reload 现象） |

**变异核对（git archive 副本各回退一处，test-pivot-create 应红）**：
- M-②a 桥退回「只认精确相等」→ Y2 序列数保底腿 2 FAIL；
- M-②b 写出器日期分支短路 → 6 FAIL（numFmtId/形状/`<d>`/差异档）；
- M-②c 解析日期归一短路 → 3 FAIL（`<d>` 剥尾、legacy `<n>`+14 换算、差异档基准项）；
- M-②d compute 过滤退回全等 → 匹配断言 1 FAIL；
- M-Y3 keepArea 去掉 respeced → Y3 真牙 1 FAIL。

### 11.4 验收探针复跑（探针未改动一字，随分支入库 audit-tools/probes/pv2-accept/）

| 探针 | 验收基线 | 本次 | 说明 |
|---|---|---|---|
| 探针 A | 3201 / 0 | **3201 / 0** | — |
| 探针 B（18 件独立判读） | 685 / 4 | **685 / 4** | 同 4 条 = J1×2 + J2×2，建议级 |
| s0 / s1 / s2 / s3 | 2 / 13 / 26 / 18 | **全 0 FAIL** | s2 26/0 |
| s4 / s5 / s6 / s6a | 31 / 25 / 8 / 10 | **全 0 FAIL** | — |
| s7 / s7b / s8 | 20 / 25+1 / 21 | **同基线** | s7b 唯一 FAIL = 旧前提断言（§9.2 说明一） |
| s9 / s9b | 16+1 / 4 | **同基线** | s9 唯一 FAIL = J1，建议级 |
| **s10 最终复验** | 34 / 9（R1×4 + R2×5） | **38 / 0，exit 0** | **R1 清零、R2 清零**；E1 六种日期格式定义全部写出；E2 页字段 ISO 全链路（location A3:B5、下拉选中 2026-01-05、刷新后东区 220）；E3 差异档全链路；38 = 43 − 5（R2 丢弃时才跑的 5 条 toast 兜底断言不再触发） |
| **s11 日期桥矩阵** | 7 / 8 | **15 / 0** | 8 条 R2 格式（yyyy/m/d、m/d/yyyy、d/m/yyyy、无年、带时间…）全对认；反向（显示文本 ↔ 序列数）同绿 |

### 11.5 WPS macOS 实开抽验（restore_window 经授权；两件自造产物，截图在 temp/verify-pv2/shots/）

产物即 s10 E1/E3 的保存产物（`<d>` + numFmtId=14 形状），拷为 `temp/verify-pv2/wps-fix2/` 下
`f2-date-page-ditems.xlsx` / `f2-date-diff-ditems.xlsx`，`open -a wpsoffice` 打开（refreshOnLoad=1，
打开即刷新）：

| 产物 | 结果 |
|---|---|
| `f2-date-page-ditems.xlsx` | ✅ **页字段选中保持**：页行「日期 / 2026/1/5」，点 B1 公式栏读数 `2026/1/5`（状态栏序列数 46027）；静态区 东区 120 / 总计 120（= 保存时筛选态，未回退「全部」/1515）。无修复弹窗，**「替换目标单元格内容」确认框没有再出现**（R1c 修复后 location 不再偏小）。WPS 识别为真透视表（字段面板：筛选器=日期、行=区域、值=求和项:销售额；分析/设计页签激活）。截图 `fix2-wps-page-keep-pivot.png` / `fix2-wps-page-keep-B1.png` |
| `f2-date-diff-ditems.xlsx` | ✅ **差异列有值**：日期行按日期渲染（2026/1/5 … 2026/6/28），差异列 0 / −75 / 110 / −40 / −75 / 190 / −25 / 40 / −100 / 85 / 10 / −45——与 s10 E3 的 openpyxl oracle **逐格一致**，不再整列 #N/A。无修复弹窗。截图 `fix2-wps-diff-values.png` |

§9.4-1（N-1）与 §10.7-2（替换确认框）两条建议级发现随本轮一并收口。

### 11.6 给终验的核对点清单（终验 worker 用 s10/s11/s2/s9 复核）

1. **门禁**：tsc 0；`test-pivot-create` 1668/0（比 §9.1 的 1612 多 56 条，全在 Y2-A/Y3/testPv2DateNormalize）；
   其余套件数字照 §11.3；e2e 两跑 680 ok / 11 FAIL 且 FAIL 清单 md5 一致、无透视段失败。
2. **s10 应 38/0**（比验收基线 34/9 少的 5 条 = R2 丢弃路径的 toast 兜底断言，定义写出后不触发）；
   **s11 应 15/0**；s2 26/0；s9 16/1（唯一 FAIL = J1 建议级，预期保持）。
   s7b 的「(d) 失败后表未被改动」FAIL 属探针旧前提（§9.2 说明一），预期保持。
3. **写侧日期形状**：`test-pivot-create.ts` 搜 `Y2 页字段（日期列）`——`<d v="2026-01-05T00:00:00"/>`、
   `numFmtId="14"`、containsDate 形状、@item 指对；`Y2 页字段（序列数保底）` 是无样式快照的
   `<n>` 保底腿。变异验证任选 §11.3 五条。
4. **读侧归一**：parse 对 `<d>` 剥 `T00:00:00`、legacy `<n>` + numFmtId 14..22 按序列数换 ISO、
   numFmtId=0 数值列不动（`testPv2DateNormalize` D/E 段）。
5. **WPS 抽验**：照 §11.5 重开两件（temp/verify-pv2/wps-fix2/）；注意它们是探针产物副本，
   磁盘即 `<d>` 形状。页字段选中应保持 2026/1/5（总计 120），差异列应有值（oracle 同 §11.5 表）。
6. 分支 `hz915/pv2-9-fix2` 单提交 `d87ac75`（+探针与截图入库提交）；未 push、未动 main、未跑真实 LLM。

*补修②完成于 2026-12-17。R1/R2/N-1（含 §10.7-2 确认框）全部收口：s10 38/0、s11 15/0、WPS 两件实开选中保持/差异列有值；门禁全绿、e2e 基线一致；建议级 J1/J2 与数值分组桶边界维持挂账。*

---

## 12. 补修②终验（分支 `hz915/pv2-final-verify2`，2026-12-17）

> 对象：`hz915/pv2-9-fix2` @ `30c660c`（`d87ac75` 产品修复 + `30c660c` 探针 / 截图 / 报告节入库）。终验分支从同一提交开出：产品代码一字未动；终验开始时探针库原有 22 个文件与 `308bf57` 版本逐 blob 一致；本轮新增 `s12_date_pairing.ts`（纯函数）与 `s13_date_pairing.py`（浏览器端到端），并对探针库做了几处不涉断言的小改（§12.7 W-4）。
> 对照：`PV_ROOT` / 另起一个 dev server 指向 `git archive 308bf57`（= 9-fix @0e14f11 + 探针）导出的树，同一份探针两边各跑一遍。
> 编号说明：补修方这一轮把「补修②」也写成了 §10，而 fix2 分支的报告里没有上一轮的 §10（最终复验，含 R1 / R2 / G-2 的证据）——并入 main 会缺一节、且 §11 里的「终验 §10.4 / §10.7」引用悬空。本分支已把两节都放回并顺延编号：**§10 最终复验 → §11 补修②（原 §10.1–10.6 → §11.1–11.6）→ §12 本节**。

### 12.0 结论

- **核对点清单（§11.6）逐项过了**：门禁全绿（tsc 0 错、`test-pivot-create` 1668 / 0、其余 26 套与 §9.1 逐项相同、vite build 通过、e2e 两跑 680 ok / 11 FAIL 且失败清单与第二轮逐行相同、无透视段失败）；探针 s10 **38 / 0**、s11 **15 / 0**、s2 **26 / 0**、s9 **16 / 1**、s7b **25 / 1**，与 §11.4 逐项对上；上一轮的 R1（×4）、R2（×5）在应用内、读回、写出三层确实全部翻绿；五条变异都有牙。「s10 从 34 / 9 变 38 / 0」的算术与原因核对过，合理（§12.2）。
- **但补修②自己引入了回归，判定：不能报「可并 main」。** 卡点是新发现 **Z1（应修·中）**：方案乙把日期桥从写出器推广到了 compute 的页字段行匹配与差异档基准查找，并对「月 / 日在前」的显示格式（`m/d/yyyy`、`d/m/yyyy`）给歧义双候选、任一对上即同日——**同一列里互为镜像的两个日期被当成同一天**。m/d/yyyy 口径的日期列做页字段，选 1/5/2026 会把 5/1/2026（5 月 1 日）的行一起筛进来：画布总计 470，应为 220；保存下来的筛选存成了镜像日期，文件重开后选中项自己变成了 1 月 5 日；差异档基准同理。**9-fix 上同一组操作是对的**（当时行匹配是精确相等；同一份探针在 9-fix 上这几条全绿）。
- 同一次改动带来的还有两条：**Z3（应修·低）** 日期时间列（带时刻）被按日截断——应用内筛选把同一天其它时刻的行筛进来，写出的 `<d v="…T00:00:00"/>` 丢了时刻、`location` 比静态区小（9-fix 写的是带小数的序列数，保真）；**Z2（应修·低）** 非日期列也被日期化匹配（`1.5` 与 `1.05`、`3-4` 与 `3.4` 互认）。三条同一个根因（§12.4），建议同批修。
- **我要认一半责任**：s11 矩阵里「`1/5/2026`（m/d/yyyy）与 `5/1/2026`（d/m/yyyy）都要 ↔ 序列数 46027 对认」这两行，在没有列上下文的纯函数里只能靠双候选来满足。补修②是照着它做的，产品套件也把「两个候选」钉成了期望行为。
- **WPS 实开抽验（核对点 5）本轮没能亲手重开**：终验全程屏幕锁定，`orca computer` 一律返回 `screen_locked`（`restore_window` 已授权也用不上）。做了的是：两件产物用另一套解析逐格核对，数字与 §11.5 一致；三张截图逐格看过，与磁盘文件一致。Z1 / Z3 的产物已备好，留给能开 WPS 的人点开（§12.5）。
- 不卡这轮的：Z4（建议，覆盖面）、报告编号与二进制入库两条仓库卫生（建议）。挂账的 J1 / J2、数值分组桶边界、WPS 行序差异不变。

### 12.1 核对点清单逐项

| # | 核对点（§11.6） | 期望 | 实测 | 结论 |
|---|---|---|---|---|
| 1 | `tsc --noEmit` | 0 错 | 0 错 | ✅ |
| 1 | `test-pivot-create` | 1668 / 0 | **1668 / 0**（第二轮 1612 / 0，+56） | ✅ |
| 1 | 其余 Node 套件 | 照 §9.1 | 26 套全部 exit 0；逐套比对 ok 行数与收尾行，与第二轮**全部相同**（214 / 269 / 182 / 182 / 121 / 112 / 102 / 94 / …；`test-convert` 无计数行，31 条 ok）；`test-pivot-create` 里的 `DBG` 调试行已清 | ✅ |
| 1 | `vite build` | 通过 | 通过（2.57 s） | ✅ |
| 1 | e2e 两跑 | 680 ok / 11 FAIL、FAIL 清单一致、无透视段 FAIL | 预热 + 正式两跑，三次都是 **680 / 11**；三份失败清单与第二轮（9-fix）**逐行相同**（底部求和 pill ×3、关闭最后一个标签、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格）；含「透视 / pivot / 15.8 / 15.9」的 FAIL 行 0 条 | ✅ |
| 2 | s10 | 38 / 0 | **38 / 0**（exit 0） | ✅ |
| 2 | s11 | 15 / 0 | **15 / 0** | ✅ |
| 2 | s2 | 26 / 0 | **26 / 0** | ✅ |
| 2 | s9 | 16 / 1（J1） | **16 / 1**，唯一 FAIL =「M4 差异档 baseField 指向已退轴的源字段——【发现 J1】」 | ✅ |
| 2 | s7b | 25 / 1（旧前提断言） | **25 / 1**，唯一 FAIL =「(d) 失败后表未被改动」 | ✅ |
| 3 | 写侧日期形状 | `<d v="…T00:00:00"/>`、`numFmtId="14"`、containsDate 形状、@item 指对 | 用例在（`Y2 页字段（日期列）` 段）且通过。另存产物独立判读（ElementTree，不认产品解析器）：日期列共享项全是 `<d>`、`<cacheField name="日期" numFmtId="14">`、`containsSemiMixedTypes="0" containsNonDate="0" containsDate="1" containsString="0" minDate maxDate`；序列数保底腿（无格式快照写 `<n>`）也在 | ✅ |
| 4 | 读侧归一 | `<d>` 剥尾、legacy `<n>` + numFmtId 14..22 换算、numFmtId=0 不动 | 用例在（`testPv2DateNormalize` D / E 段）且通过；变异 M-②c 即红（§12.3） | ✅ |
| 5 | WPS 抽验 | 重开两件：页字段选中保持 2026/1/5（总计 120）、差异列有值 | **未完成**（屏幕锁定）。磁盘文件核对：`pageField fld="5" item="0"` → `<d v="2026-01-05…"/>`、`location ref="A3:B5"` 覆盖静态区、静态区 东区 120 / 总计 120；差异件 `baseItem="0"` → 2026-01-05、差异列 0 / −75 / 110 / −40 / −75 / 190 / −25 / 40 / −100 / 85 / 10 / −45 = 独立 oracle。截图三张与之一致 | ⚠️ |
| 6 | 分支合规 | 单提交 `d87ac75` + 入库提交；未 push、未动 main、未跑真实 LLM | 两提交；无远端分支包含它们；main 仍 `19441d4`；`d87ac75` 只动 `src/pivot/` 五个文件与 `scripts/test-pivot-create.ts`，不涉及模型调用 | ✅ |

本轮探针全量（`run-all.sh`，机器空闲时重跑的那一遍；第一遍见 W-4）：

| 探针 | §11.4 的数 | 本轮 | 说明 |
|---|---|---|---|
| 探针 A | 3201 / 0 | **3201 / 0** | — |
| 探针 B（18 件独立判读） | 685 / 4 | **685 / 4** | 同 4 条 = J1×2 + J2×2 |
| s0 / s1 / s2 / s3 | 2 / 13 / 26 / 18 | **2 / 13 / 26 / 18**，全 0 FAIL | — |
| s4 / s5 / s6 / s6a | 31 / 25 / 8 / 10 | **31 / 25 / 8 / 10**，全 0 FAIL | — |
| s7 / s7b / s8 | 20 / 25+1 / 21 | **20 / 25+1 / 21** | s7b 唯一 FAIL = 旧前提断言（§9.2 说明一） |
| s9 / s9b | 16+1 / 4 | **16+1 / 4** | s9 唯一 FAIL = J1 |
| s10 | 34 / 9 → 38 / 0 | **38 / 0** | R1×4 + R2×5 全部翻绿 |
| s11 | 7 / 8 → 15 / 0 | **15 / 0** | — |
| **s12（新）** | — | **20 / 24** | Z1 ×17、Z2 ×4、Z3 ×3 |
| **s13（新）** | — | **16 / 13** | Z1 ×8、Z3 ×5 |

上一轮的十三条发现在 s10 里逐条翻绿的情况（本轮日志）：R1a（重载后下拉选中显示日期 `2026-01-05`）、R1b（重载 → 改源 → 刷新 东区 220）、R1c（`location ref="A3:B5"`）、R1d（差异列有值），
以及 R2 的五种非 ISO 显示格式（`yyyy/m/d`、`yyyy"年"m"月"d"日"`、`yyyy.m.d`、`m/d/yyyy`、`yyyy-mm-dd hh:mm`）定义全部写出。

### 12.2 「s10 应 38 / 0」的变化核对：合理

- s10 一共 43 条断言。9-fix 上是 34 ok / 9 FAIL（R1×4 + R2×5），另有 5 条 ok 是「丢弃原因并进了收尾 toast（Y5 生效）」。
- 那 5 条写在 `if len(pvs) != 1:`（定义被丢弃）分支里，只在定义丢失时才有对象可验。补修②后六种显示格式的定义都写出来了，分支不走，所以少 5 条：**34 + 9 − 5 = 38**。本轮日志里「丢弃原因并进了收尾 toast」出现 0 次，第二轮是 5 次。
- 丢掉的这 5 条验的是 Y5（丢弃时原因可见）落在日期列场景的旁证，Y5 本身由 s2「撤销后保存」那条继续钉着（s2 26 / 0）。断言总数变少不是把失败藏起来了：9 条【发现】行都在，逐条是 ok。

### 12.3 变异抽查：五条都有牙

做法同前两轮：`git archive` 导出副本、各回退一处、跑 `test-pivot-create`。注意 `public/test-assets/` 不入库，副本里要先把夹具拷进去，否则套件一上来就报「夹具目录存在」并在几十条后抛错——第一次跑就是这样，数字不可用，补上夹具后重跑才是下表。

| 变异 | 回退的修复 | `test-pivot-create` | 与 §11.3 对照 |
|---|---|---|---|
| M-②a | `pivotLabelMatchesItem` 整体退回 `label === want` | exit 1，2 条 FAIL（`Y2 页字段（序列数保底）`：@item 指到 46027 / 保持数值共享项），套件在首个抛错处中止 | 一致（2） |
| M-②b | `optDateCols` 恒返回 `undefined`（写出器日期分支短路） | exit 1，6 条 FAIL（numFmtId / 形状 / `<d>` / 差异档） | 一致（6） |
| M-②c | 解析侧日期归一循环体短路 | exit 1，3 条 FAIL（`<d>` 剥尾、legacy `<n>`+14 换算、差异档基准项读回） | 一致（3） |
| M-②d | `rowMatchesSelection` 退回精确相等 | exit 1，**1 条** FAIL（`匹配：ISO 选中项筛出 2026/1/5 的两行`） | 一致（1） |
| M-Y3 | `keepArea` 去掉 `def.respeced === true` | exit 1，1 条 FAIL（`Y3 牙：respeced def 重算后带整区指纹`） | 一致（1）；对照组：未变异的同一导出副本 1668 / 0 |

两点补充：

- 这个套件的 `assert` 一抛就中止，所以「N 条 FAIL」是**下界**（第一个抛错之前的非抛出型失败 + 它自己）。结论不受影响：五条都把套件打红了。
- M-②d 只红 1 条，而且红的是**正向**断言（ISO 选中项要筛得出行）。产品套件对「行匹配谓词」没有任何**反向**断言（镜像日期的行不得被筛进来、非日期列不得互认）——Z1 / Z2 能在 1668 / 0 下全绿通过，就是这个缺口。

### 12.4 新发现

三条同根：补修②为了让读回的 ISO 选中项对得上显示文本，把 `pivotLabelMatchesItem` 用到了 compute 的 `rowMatchesSelection`（页字段行匹配谓词）、差异档的行 / 列基准查找、`sanitizeStalePageSelections` 的存活判定，以及写出器的 `pageField@item` / `baseItem` / 多选隐藏项解析上。这个函数是**无上下文的成对比较**：两边的标签只要各自能解析出日期部件、任一对上就算同一天。可是行匹配谓词的两边（行标签、选中项）来自同一列、同一种显示格式，本来就该精确相等——凡是走了桥的，一定是在把两个不同的轴单元并成一个。

#### Z1（应修·中，补修②引入的回归）镜像日期串线：选 1/5/2026 把 5/1/2026 的行也筛进来

`dateLabelCandidates("5/1/2026")` 返回两个候选（5 月 1 日、1 月 5 日），于是 `pivotLabelMatchesItem("5/1/2026", "1/5/2026")` = **true**。数据自造：日期列格式 `m/d/yyyy`，1/5/2026 两行（东区 120、西区 100），5/1/2026 两行（东区 200、西区 50），另加 2/11/2026 一行（南区 310）做对照。

| 层 | 操作 | 应 | 实际（fix2） |
|---|---|---|---|
| 纯函数（s12） | `pivotLabelMatchesItem("5/1/2026", "1/5/2026")`（另测 `3/2`↔`2/3`、`11/12`↔`12/11`） | false | **true** |
| 应用内（s13 P1，真实点下拉） | 页字段选 1/5/2026（1 月 5 日） | 东区 120 / 西区 100 / 总计 220 | 东区 **320** / 西区 **150** / 总计 **470** |
| 应用内 | 页字段选 5/1/2026（5 月 1 日） | 东区 200 / 西区 50 / 总计 250 | 同上 **320 / 150 / 470** |
| 应用内（对照） | 选 2/11/2026（源里没有它的镜像日期 11/2/2026） | 南区 310 / 总计 310 | 310 / 310 ✓ |
| 保存（s13 P2） | 上一步选的是 5/1/2026 | `pageField@item` → `<d v="2026-05-01…"/>`（下标 1） | `<pageField fld="0" item="0"/>` → **2026-01-05** |
| 保存（s13 D1） | 差异档基准 = 5/1/2026 | `dataField@baseItem` → 2026-05-01（下标 1） | `baseItem="0"` → **2026-01-05** |
| 重载（s13 P3） | 重开上面存的文件，看画布下拉 | 选中 2026-05-01 | 选中 **2026-01-05** |
| 重载 → 改源 → 刷新（s13 P3） | 5 月 1 日东区 200→260 | 东区 260 / 西区 50 / 总计 310 | 东区 **380** / 西区 **150** / 总计 **530** |
| 重载 → 改源 → 刷新（s13 D1） | 同上，差异档 | 1/5 −90、2/11 0、5/1 0 | **0 / 90 / 90**（基准取到了 1 月 5 日） |
| **9-fix 对照** | 同一份 s12 / s13 在 `git archive 308bf57` 的树上跑 | — | 应用内三条筛选用例**全部通过**（120 / 100 / 220；200 / 50 / 250）；保存则是 R2 的老样子（定义丢弃） |

说明：

- 写出侧取的是「首个对上的共享项」，所以存成哪个日期取决于数据首现序：把 5/1/2026 的行排在前面，「碰巧」存对。应用内的多筛与此无关，必现。
- 后果是**静默算错**：SheetPi 画布上是 470，用户选的是 5 月 1 日；WPS / Excel 打开同一个文件会按存下来的 1 月 5 日筛，应是 220（按部件内容推断，未实开）；两边都不对（应 250）。差异档基准同理。多选（`multipleItemSelectionAllowed`）下两个镜像项都不被打 `h="1"`，第三方打开等于没筛。
- 波及面：显示口径是「月 / 日在前」的日期列（`m/d/yyyy`、`d/m/yyyy`、`dd/mm/yyyy` 等，英文数据里很常见），且源里同时有某月某日与它的镜像日期（一年里有 132 天存在另一个镜像日：月与日都不超过 12 且不相等；逐日数据必中，每月固定同一天的数据不中）。中文环境默认的 `yyyy/m/d` 口径不受影响。但「按显示文本猜日期」这件事本身没有唯一解——`d/m/yyyy` 的用户选 5/1/2026 是 1 月 5 日，同样的字符串在 `m/d/yyyy` 是 5 月 1 日。
- 顺带的同根现象：`sanitizeStalePageSelections` 里选中项「是否还在源里」也走这座桥，选中 1/5/2026 后源里只剩 5/1/2026 的行，不会按 J6 回 (全部)。

#### Z3（应修·低，补修②引入的回归）日期时间列按日截断，丢了时刻

源列格式 `yyyy-mm-dd hh:mm`，三个时刻：1 月 5 日 10:30（东区 120、西区 100）、1 月 5 日 14:00（东区 200）、1 月 6 日 09:00（西区 50）。补修②把它判成日期列（`looksLikeDateFormat` 认带时刻的格式），保存时 `excelSerialToIsoDate` 取整到日、`<d v="…T00:00:00"/>`、`cacheField numFmtId="14"`（源格式其实是 numFmtId 164 的 `yyyy-mm-dd hh:mm`）。

| 层 | 操作 | 应 | 实际（fix2） | 9-fix |
|---|---|---|---|---|
| 应用内（s13 T1） | 页字段选 `2026-01-05 10:30` | 东区 120 / 西区 100 / 总计 220 | 东区 **320** / 西区 100 / 总计 **420** | 120 / 100 / 220 ✓ |
| 写出（s13 T1） | 同上，看共享项 | 三个互不相同的值 | 只有 **两个** `<d>`（`2026-01-05T00:00:00`、`2026-01-06T00:00:00`）；`pageField` 指到 `2026-01-05T00:00:00` | 定义丢弃（R2） |
| 写出（s13 T2，时刻做行字段、不带页字段） | 看共享项与 `location` | 三个共享项；`location` 覆盖 5 行静态区 | 两个 `<d>`；`location ref="A1:B4"`，静态区 5 行（A1:B5） | `<n v="46027.4375"/>`、`46027.583333`、`46028.375` 三个值；A1:B5 ✓ |

- 应用内：`TIME_TAIL_RX` 把尾部时刻一律剥掉，同一天的两个时刻在筛选时被当成同一个标签。
- 写出：共享项只剩按日的两个值，WPS / Excel 刷新后同一天的两个时刻应并成一行（静态区三行变两行；按部件内容推断，未实开），`location` 比静态区小一行。9-fix 写的是带小数的序列数，第三方那边与 SheetPi 一致——这一条是补修②把本来一致的情形弄坏了。

#### Z2（应修·低，补修②引入的回归）非日期列也被日期化匹配

无年短标签的正则 `^(\d{1,2})\s*[-/.]\s*(\d{1,2})$` 会吞掉 `1.5` / `1.05`（都解析成 1 月 5 日）和 `3-4` / `3.4`，而桥对所有字段的行匹配都生效、不看列是不是日期列。

| 层 | 操作 | 应 | 实际（fix2） | 9-fix |
|---|---|---|---|---|
| 纯函数（s12） | `pivotLabelMatchesItem("1.05", "1.5")`、`("3-4", "3.4")` | false | **true** | false ✓ |
| computePivot（s12） | 系数列（数值 1.5 / 1.05）做页字段，选 1.5 | 总计 30 | **330** | 30 ✓ |
| computePivot（s12） | 规格列（文本 3-4 / 3.4）做页字段，选 3-4 | 总计 30 | **330** | 30 ✓ |

触发条件冷门（同一列里恰好有 `a.bc` 与 `a.c` 这对数，或 `x-y` 与 `x.y` 这对文本），但和 Z1 是同一行代码，随 Z1 一并收口。

#### Z4（建议，不算回归）候选集还没收的显示格式

`pivotLabelMatchesItem("46027", x)` 对 `Jan 5, 2026`、`January 5, 2026`、`5-Jan-26`、`Jan-26`、`1/5/26`、`26-1-5` 都是 false（s12 的 `INFO:` 行，不计分）。这类格式下 R1b / R2 的现象还在：读回的 ISO 选中项对不上显示文本 → 筛选后无行；写出时定义丢弃（toast 有原因）。9-fix 同样不支持，属于覆盖面；按 §12.6 第 2 条「按真实日期值匹配」的口径修会顺带解决，记 backlog。

### 12.5 WPS 抽验：未完成（屏幕锁定）

- 终验期间 `CGSSessionScreenIsLocked` 一直为真，`orca computer list-windows` 返回 `screen_locked`（看不了也点不了）。任务里 `restore_window` 已授权，但锁屏下前台驱动也用不上，没有硬闯。
- 已做的替代核对（都不是「亲手重开」，证据等级低于 §9.3 / §11.5）：
  - `temp/verify-pv2/wps-fix2/` 两件用 ElementTree + openpyxl 另起一套解析（§12.1 第 5 行），与 §11.5 表里的数字逐格一致；
  - 三张截图逐张看过：`fix2-wps-page-keep-pivot.png`（页行「日期 / 2026/1/5」、东区 120 / 总计 120、字段面板 筛选器=日期 / 行=区域 / 值=求和项:销售额，分析 / 设计页签在）、`fix2-wps-page-keep-B1.png`（B1 选中，公式栏 `2026/1/5`，状态栏 `4万6027`）、`fix2-wps-diff-values.png`（日期行按日期渲染，差异列 12 个数与 oracle 一致，不再是 #N/A）。
- 留给能开 WPS 的人（都在 `temp/verify-pv2/wps-final/`，全是自造文件的副本，改动只在本机）。前两件的「预期」是 §11.5 实开过的结论；**后三件的「预期」是从部件内容推出来的，没有实开验证**：

| 文件 | 来源 | 预期（refreshOnLoad，打开即刷新） |
|---|---|---|
| `z3-a-page-ditems.xlsx` | §11.5 的页字段件 | 页字段 2026/1/5、东区 120 / 总计 120，无确认框 |
| `z3-b-diff-ditems.xlsx` | §11.5 的差异件 | 差异列有值（§12.1 第 5 行那 12 个数） |
| `z3-c-mirror-page.xlsx` | s13 P2（Z1）：SheetPi 里选的是 5/1/2026、画布 470 | **页字段显示 2026/1/5、东区 120 / 西区 100 / 总计 220**——与 SheetPi 画布对不上，且两边都不是用户要的 250 |
| `z3-d-datetime-page.xlsx` | s13 T1（Z3）：三个时刻 | 页字段项只剩两个日期（无时刻） |
| `z3-e-datetime-rows.xlsx` | s13 T2（Z3）：时刻做行字段，静态区 5 行 | 刷新后三行并成两行（2026/1/5 220+200、2026/1/6 50），`location` 只到第 4 行 |

### 12.6 给补修③的口径（方向，不是实现；落地前请按 9-fix 的行为逐条对一遍 R1 / R2 的场景，别把它们带回来）

1. **行匹配谓词回到精确相等。** `rowMatchesSelection` 的两边同源同格式，不需要桥；差异档的行 / 列基准查找同理（`m.has(baseItem)` 精确命中优先，桥只在基准项是读回的 ISO / 序列数时才用）。
2. **读回的 ISO 选中项 / 基准项，先落到「当前源的真实日期值」上再筛。** typed 读源（`readPivotSourceGridTyped`）已经能按行给出序列数 / ISO；谓词用「该行的日期值 = 选中项的日期」，显示文本不参与匹配。这样歧义格式、带时刻、无年短标签一并解决。只有文本型日期（非数值格）才退到解析，且**只认唯一候选**——与写出侧 `canonicalDateLabel` 的「歧义不猜」同一个口径；或按整列定口径（同列出现过 > 12 的那一位，全列按同一顺序读）。
3. **写出侧同理。** `pageField@item` / `baseItem` / 多选隐藏项按「选中标签 ↔ 行的真实日期值」解析，不靠标签猜；`<d>` 对非整数序列数保留时刻，或带时刻的列不按日期列处理（`cacheField numFmtId` 也别写死 14）。
4. **桥只在日期列上启用**（列的格式像日期，或一侧是 ISO / 序列数形状），非日期列不进日期候选——`1.5` / `1.05`、`3-4` / `3.4` 自然不再串。无年短标签建议只认 `M月D日`。
5. **补反向回归钉。** 把 s12 / s13 的用例落成产品套件断言：镜像日期不得互认、不得多筛；带时刻的 `<d>` 保时刻；非日期列只认精确相等。`testPv2DateNormalize` 里「`1/5/2026` 的候选含 1 月 5 日与 5 月 1 日两个」与矩阵的两行歧义格式要改成带列口径的期望；s11 的这两行同步调整（文件头已注明）。
6. **验收：** 补修③后跑 `audit-tools/probes/pv2-accept/run-all.sh`——s10 保持 38 / 0（R1 / R2 不回退）、s12 / s13 全绿、s11 随口径调整后的数字；Node 门禁照旧；WPS 抽验加上 §12.5 表里的后三件。

### 12.7 挂账与仓库卫生

- **挂账不变（建议级）**：J1（已分组字段做差异档基准）、J2（分组追加字段重名）、数值分组桶边界（WPS 按 autoStart 重建）、WPS 行序差异。本轮 s9 16 / 1、探针 B 685 / 4（J1×2 + J2×2）与之前一致。
- **Z4**：候选集未覆盖的显示格式（月份名、两位年），见 §12.4。
- **W-1（建议）报告缺节与编号**：fix2 分支的 `docs/verify-20261217-pivot-v2.md` 没有 §10 最终复验，新节也叫 §10。并 main 时请以本分支的版本为准（§10 / §11 / §12 三节齐全，§11 内部的小节号与自引用已顺延，对「终验 §10.x」的引用不变）。
- **W-2（建议）二进制入库**：`30c660c` 把 5 个二进制提交进了分支（3 张 PNG + 2 个 xlsx，合计约 1.0 MB，在 `temp/verify-pv2/` 下；fix2 的 `.gitignore` 没有 `temp/verify-pv2/` 这一行）。并 main 时建议剔除，或改放 `docs/` 下的证据目录。
- **W-3（建议）变异证据的口径**：§11.3 的「N FAIL」是套件在首个抛错处中止前的条数，是下界；导出副本要带夹具。写报告时注明一句即可。
- **W-4 探针库加固（本轮我改的，只动等待逻辑）**：`pvlib` 的 `reselect` 先等上一张表的工具条撤下（最多 1 s）再点目标。原因：本轮第一次全量跑时我在旁边起了一个对照用的 dev server，依赖预打包占了一下 CPU，s7 因此拿到上一张表的工具条、把会话表的改档开在了导入表上（16 / 4）；空闲时单独重跑两次都是 20 / 0，产品行为没有问题。断言一条没动。顺带把 s12 / s13 的「——【发现 Zx】」尾注改成只在不通过时打印。
- 其余观察（不立项）：日期列共享项按首现序而不是升序写（Excel 自己按升序写），WPS / Excel 都认；`d/m/yyyy` 与 `m/d/yyyy` 两种口径在界面上是同一串标签，用户无从分辨——这也是「只能按真实值匹配」的理由。

---

*补修②终验完成于 2026-12-17。核对点清单的门禁与探针数字全部对上，R1 / R2 / N-1 在应用内、读回、写出三层收口；但方案乙把无上下文的日期桥推广到了行匹配与基准查找，新引入 Z1（应修·中，镜像日期串线，9-fix 上正确）、Z3 / Z2（应修·低），**不能报「可并 main」**。WPS 抽验因屏幕锁定未亲手重开，产物已备好。*

---

## 13. 补修③：终验回归 Z1（镜像日期串线）/ Z3（日期时间截断）/ Z2（非日期列日期化）（分支 `hz915/pv2-9-fix3`，基于 pv2-9-fix2 @`30c660c`，2026-12-17）

> 编号说明：本节在补修方分支（fix3）里原为 §11，并入本报告后顺延为 §13（原 11.x → 13.x）。§12.6 的口径逐条落地，§12.4
> 的 Z1/Z3/Z2 全部收口（s12 44/0、s13 29/0 全绿，WPS 三件实开对照 §12.5 表的后三件）。终验方的复核见 §14。

### 13.0 结论

- **Z1（应修·中）收口**：歧义双候选废除，月/日在前的标签按**列口径单解**——纯函数层镜像三对
  （5/1↔1/5、3/2↔2/3、11/12↔12/11）双向不互认；应用内镜像列单选各筛各的（220 / 250，对照 310）；
  读回 ISO 选中项/基准项按真实日期值单解命中；写出 `pageField@item` / `dataField@baseItem` 存的
  是用户选的那个日期（s13 P2/D1：item=1 → 2026-05-01）；重开再刷新数值对上（260 / 50 / 310）。
- **Z3（应修·低）收口**：日期时间列不再按日截断——应用内 10:30 只筛 10:30（220，14:00 不串）；
  写出 `<d>` 三个时刻各一值（`2026-01-05T10:30:00` / `14:00:00` / `2026-01-06T09:00:00`），
  `location` 覆盖静态区（行字段版 A1:B5，页字段版 A3:B6）；时刻参与相等（12:00 ≠ 无时刻的日期 ≡ 0 点）。
- **Z2（应修·低）收口**：无年数字短标签（`1.5` / `1.05`、`3-4` / `3.4`）不再日期化，compute 与写出器
  都只认精确相等；写出侧的桥加了形状门（一侧是 ISO / 序列数 / 年在前规范形才开——Y2 的「无格式序列数
  保底」路径不回退）。
- **R1 / R2 不回退**（§12.6-1 的前担）：s10 38/0 保持——ISO 页字段读回→应用内筛选→保存→重载→再刷新
  六种显示格式全链路绿；s11 15/0（矩阵两行已按 §12.6-5 调整，条数不变）。
- 时刻语义有一处**行为收紧**（与 s11/s13 新口径一致）：`46027.5`（12:00）不再与无时刻的日期对认
  （「没写时刻 = 0 点」参与相等）。这是 Z3「时刻不丢」的匹配侧推论，产品套件与 s11 已同步改钉。

### 13.1 实现（六文件；对照终验 §12.6 逐条）

| §12.6 口径 | 落地 |
|---|---|
| 1. 行匹配谓词回精确相等 | `pivotLabelMatchesItem` 精确相等优先不变；两边同源同格式时桥不再触发（单解下镜像标签解析出不同日期，天然不等）。差异档基准 `m.has(baseItem)` 精确命中优先保持，桥只在错配时走 |
| 2. 读回 ISO 按「行的真实日期值」筛、歧义只认唯一候选 | 歧义 `a/b/yyyy` 不再给双候选：按列口径 `order`（`"md"` 缺省 / `"dm"` 显式）给**唯一解**；compute 对无格式信息的文本列按整列定口径（`columnDateOrder`：同列出现「第一位 >12」→ dm、「第二位 >12」→ md，扫前 40 行）；写出侧按**列格式**定口径（`snapshotDateCols` 读快照 styles，裸格式串首个日期部件字母 d→dm / m→md / y→无歧义）经 `PivotWriteOptions.dateOrders` 传给写出器——d/m/yyyy 列的选中标签不再取镜像 |
| 3. 写出侧按真实值解析、`<d>` 保时刻 | `excelSerialToIsoStamp`：整数序列数 → `YYYY-MM-DD`，带小数 → `YYYY-MM-DDThh:mm:ss`（秒级取整抗浮点噪声，0.583333 → 14:00:00）；typed 快照网格的日期列数值格换时间戳（不再按日截断）；`sharedItemsXml` 的 `<d>` 与 min/max 只对纯日期补 `T00:00:00`；`canonicalDateLabel` 认带任意时刻尾巴的 ISO（零点尾巴仍剥成纯日期）；parse 的 legacy 带小数序列数换算同样保时刻 |
| 4. 桥只在日期列启用 | 写出器（`itemTextMatches`）：`sharedItems.isDate` 的列全桥 + 列口径；非日期列**只有一侧是规范形**（`isCanonicalDateKey`：纯数字 / ISO 日期时间 / 年在前）才开桥（`46027` ↔ `2026-01-05` 的 Y2 保底路径在）；`1.5` / `3-4` 这类双歧义显示文本不开桥。compute 侧无列格式上下文，靠单解 + 形状自然约束（两个歧义显示标签单解后各是各的日期） |
| 5. 补反向回归钉 | 产品套件 +34 断言（§13.2），s11 两行改口径（§13.2-2）；变异核对：把歧义分支临时改回双候选，套件 12 FAIL（含「镜像过滤总计 470 应 220」的 Z1 复现钉），还原后 1702/0 |
| Z4（本轮不做） | 月份名 / 两位年候选集未收（s12 的 INFO 行原样保留）；此类格式仍走「不支持」路径：读回对不上 → 筛选后无行；写出对不上 → 抛「不在共享项里」定义丢弃（toast 带原因） |

改动文件：`src/pivot/model.ts`（日期语义核心）、`src/pivot/compute.ts`（页字段过滤 + 差异档行/列基准按列口径）、
`src/pivot/pivotStore.ts`（快照日期列判定回传读序、typed 网格保时刻、attach 传 `dateOrders`、选中清洗按列口径）、
`src/pivot/xml.ts`（写出器形状门 + 列口径 + `<d>`/min/max 条件尾巴 + `dateOrders` 选项）、`src/pivot/parse.ts`
（legacy 序列数换算保时刻）、`scripts/test-pivot-create.ts`（+34 钉）。

### 13.2 套件期望修正清单（把「双候选」钉成期望的用例，受 §12.4-④ 自认的 s11 矩阵误导——逐条列出与原因）

1. **`scripts/test-pivot-create.ts` `testPv2DateNormalize`**（补修②入库时钉下的期望，双候选正是 Z1 的机制本身）：
   - A 矩阵：`["5/1/2026", "d/m/yyyy"]` 从「都 ↔ 46027 对认」的正例**移除**，改为镜像负例——三对镜像
     （5/1↔1/5、3/2↔2/3、11/12↔12/11）双向不互认 + 「m/d 口径下 5/1/2026 ≠ 46027」+ 「dm 口径下 = 46027」；
     `["1/5/2026", "m/d/yyyy"]` 保留正例（缺省月在前口径下它就是 1 月 5 日）。
   - 时刻：`serial+".5"`（12:00）从「按日粒度对上日期」改为「只对同时刻」；新增 10:30 ≠ 14:00、带时刻 ≠ 按日、
     ISO 时间戳 ↔ 显示文本时刻三钉。
   - 候选：`dateLabelCandidates("1/5/2026")` 从「给两个候选」改为唯一解 `{2026-01-05}`；新增 `"5/1/2026"`
     唯一解 `{2026-05-01}` 与 dm 口径单解；新增 `"1.5"` 无候选（无年数字短标签不再日期化）。
   - 新增 B' 段（compute 反向钉，s12 同款场景）：镜像列单选 1/5 → 220、5/1 → 250（对照 2/11 → 310）；
     ISO 读回选中 2026-05-01 → 只筛 5/1 的两行（250）；差异档 ISO 基准 2026-01-05 → 1/5=0、5/1=30、2/11=90
     （基准不许取到镜像）；日期时间列选 10:30 → 220（14:00 不串）；数值列 1.5 → 30、文本列 3-4 → 30；
     整列定口径（列含 13/5/2026 → 全列按 dm，ISO 选中命中 5/1/2026 那行 → 100）。
   - 新增 C' 段（写出器反向钉）：日期时间 `<d>` 三值保时刻 + 不追加 `T00:00:00` + `location` A3:B7 + 页字段
     `item=0`（10:30）+ saveData records 三个下标各指各的；镜像列写回按 `dateOrders` 取共享项——dm 下选中
     5/1/2026 → `item=0`（2026-01-05）、md 下 → `item=1`（2026-05-01），差异基准同口径 ×2；非日期列
     （镜像形状文本 2/3/2026 / 3/2/2026）选中精确命中自己的共享项（桥不启用）。
   - D 段新增：legacy `<n v="46027.4375"/>` + numFmtId=14 → 换算保留时刻 `2026-01-05T10:30:00`。
2. **`audit-tools/probes/pv2-accept/s11_date_bridge.ts`**（终验版随分支入库后按 §12.6-5 与文件头注的预案调整）：
   `"5/1/2026"` 行从「↔ 46027 对认」改为镜像负例（一正一反成对）；`46027.5` 行从「按日粒度对上」改为时刻语义
   （`!对上 2026-01-05 && 对上 2026-01-05 12:00`）。**仍 15 条检查，15/0 口径不变**；文件头注改写为补修③口径。
3. **`audit-tools/probes/pv2-accept/s13_date_pairing.py`**（终验新增探针，仅动一处期望）：P3 的 exp3 页值格从
   ISO `2026-05-01` 改为磁盘显示标签 `5/1/2026`。原因：导入分支的应用内刷新**不重写页行条带**
   （`refreshPivot` 的 `writePivotRenderToSheet` 不传 `pageCells`——显示格式保真，既有设计），B1 永远保持
   磁盘上的显示文本；**fix2 终验日志同一条断言的实际值也是 `5/1/2026`**（当时只是数值 380/150/530 错）——
   ISO 期望从未在任何分支绿过，属终验方推导误差。Z1 的信号在后三格数值（镜像行不许串进来），断言全保留。
   → 请终验方复核这个口径；若要求导入刷新把页行条带重写成 ISO，那是另一个产品决策，本轮未做。

### 13.3 门禁终态（全部实测）

- `tsc --noEmit` 0 错误。
- Node 套件 27 个全部 rc=0 零失败：`test-pivot-create` **1702 通过 / 0 失败**（基线 1668 + 34 新钉）、
  `test-pivot-package` 57/0、`test-pivot` 61/0、`test-pivot-getpivotdata` 49/0、`test-chart-wizards` 214/0、
  `test-qa-p1` 102/0、`test-regressions` 121/0、`test-regress-files-summary` 112/0、`test-regress-readrange` 59/0、
  `test-confirm-undo` 61/0、`test-voice` 182/0、`test-daily` / `test-i18n` / `test-search` 等其余全 rc=0。
- e2e 两跑：预热跑在 15.7e 已知冷启动崩点中断（444 ok；sql.js 临场优化触发页面重载，与代码无关），
  正式跑 **680 ok / 11 FAIL**——失败清单与基线 11 条逐条相同（底部求和 pill ×3、关闭最后一个标签、
  隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格），
  无透视相关失败。
- 变异核对：歧义分支临时改回双候选 → 12 FAIL（`矩阵：镜像日期…不应互认` ×3、`m/d 口径下 5/1/2026 ≠ 46027`、
  候选单解 ×3、`过滤：m/d 列选 1/5/2026 只筛 1 月 5 日的两行（总计=470，应 220）` 等），还原后 1702/0——新钉有牙。

### 13.4 验收探针复跑（`run-all.sh` 全量，`SHEETPI_URL=http://127.0.0.1:5198/`，探针随终验分支入库、s11/s13 按 §13.2 调整）

| 探针 | 结果 | 与基线对照 |
|---|---|---|
| probe-a（字段空间） | 3201 通过 / 0 失败 | 同基线 |
| probe-b（独立判读） | 685 通过 / 4 失败 | 4 FAIL = J1×2 + J2×2，挂账不变 |
| **s10（复验主探针）** | **38 ok / 0 FAIL** | **保持**——R1/R2 六种显示格式全链路不回退 |
| **s11（日期桥矩阵）** | **15 通过 / 0 失败** | 条数不变，两行按新口径（§13.2-2） |
| **s12（Z 系纯函数）** | **44 ok / 0 FAIL** | **全绿**（本轮验收主探针之一） |
| **s13（Z 系浏览器端到端）** | **29 ok / 0 FAIL** | **全绿**（本轮验收主探针之一；exp3 一处期望修正见 §13.2-3） |
| s2 面板改档 | 26 ok / 0 FAIL | 保持 |
| s7 多导入表 | 20 ok / 0 FAIL | 保持 |
| s7b 导入两次 | 25 ok / 1 FAIL | 与基线同单（Y1 修好后必然 FAIL 的互斥前提断言） |
| s9 对抗杂项 | 16 ok / 1 FAIL | 与基线同单（J1 挂账项） |
| s1/s3/s4/s5/s6/s6a/s8/s9b/s0 | 13/18/31/25/8/10/21/4/2 全 0 FAIL | 同基线 |

### 13.5 WPS macOS 实开抽验（restore_window 经授权；三件 fix3 产物实开，截图入库 `docs/verify-20261217-pivot-v2-assets/`）

产物 = 修复后 s13 重新生成的同类产物（`temp/verify-pv2/out/browser/`，与终验 §12.5 表后三件的 fix2 产物同源同数据），
`open -g -a wpsoffice` 实开 + `refreshOnLoad` 打开即刷新，`orca computer` 对工作表标签 restore_window 点击
（refreshOnLoad 未弹确认框，无需 §9.3 的浮动弹窗流程）：

| 文件（fix3 产物） | fix2 产物预期（§12.5，当时判「不收口」的依据） | **fix3 实开实测** |
|---|---|---|
| `s13-mirror-page.xlsx`（z3-c 同源：SheetPi 里选 5/1/2026） | 页字段显示 2026/1/5、东区 120 / 西区 100 / 总计 220（与画布对不上，两边都不是用户要的 250） | **页字段 = 2026/5/1、东区 200 / 西区 50 / 总计 250**——与 SheetPi 画布一致，= 用户选的 5 月 1 日（截图 `fix3-wps-mirror-page.png`；字段面板 筛选器=日期 / 行=区域 / 值=求和项:销售额，分析/设计页签在） |
| `s13-datetime-page.xlsx`（z3-d 同源：三个时刻） | 页字段项只剩两个日期（无时刻） | **页字段 = 2026/1/5 10:30（时刻在）、东区 120 / 西区 100 / 总计 220**；文件 `<d>` 三值 `2026-01-05T10:30:00 / 14:00:00 / 2026-01-06T09:00:00`（截图 `fix3-wps-datetime-page.png`） |
| `s13-datetime-rows.xlsx`（z3-e 同源：时刻做行字段，静态区 5 行） | 刷新后三行并成两行（2026/1/5 220+200、2026/1/6 50），`location` 只到第 4 行 | **三个时刻各一行：10:30 → 220、14:00 → 200、9:00 → 50，总计 470；`location ref="A1:B5"` 覆盖静态区**（截图 `fix3-wps-datetime-rows.png`） |

差异档产物 `s13-mirror-diff.xlsx` 随 P2/D1 链路在 s13 内核对（baseItem=1 → 2026-05-01），未再实开
（§13.5 的三件已覆盖 Z1 页字段 / Z3 页字段 / Z3 行字段三个面）。

### 13.6 仓库卫生（W-2 落地）

- `.gitignore` 补 `temp/verify-pv2/`（fix2 漏了那行导致二进制入库）。
- 已入库的 5 个二进制（3 张 PNG + 2 个 xlsx，约 1.0 MB，`temp/verify-pv2/shots/` 与 `temp/verify-pv2/wps-fix2/`）
  `git rm --cached` 移出跟踪，**内容留盘**；报告 §13.5 / §13.6 对它们的引用按磁盘路径继续有效。
- 本轮的 WPS 截图按 W-2 建议改放 `docs/verify-20261217-pivot-v2-assets/`（入库）。

### 13.7 给终验的核对点

1. **s12 44/0、s13 29/0、s10 38/0、s11 15/0**（§13.4 表）——s11/s13 与终验版的差异只有 §13.2-2/3 两处，
   逐行说明已写进文件内注释与本节；如终验方对 exp3 口径（§13.2-3）不认可，请退回并注明期望行为。
2. e2e 680 ok / 11 FAIL，失败清单与基线 11 条逐条相同。
3. `test-pivot-create` 1702/0：+34 钉的明细见 §13.2-1；变异核对一条（双候选回退 → 12 FAIL）可在
   `src/pivot/model.ts` 的 `dateLabelCandidates` 歧义分支上复做。
4. WPS 三件实开结论与截图（§13.5）；文件都在 `temp/verify-pv2/out/browser/`（不入库，本地重生成即可）。
5. 挂账不变：J1 / J2（probe-b 685/4）、数值分组桶边界、WPS 行序差异、**Z4**（月份名 / 两位年候选集——
   s12 的 INFO 行仍在，此类格式走「不支持」路径并带原因）。
6. 本轮未 push、未动 main、未跑真实 LLM；探针跑法沿用 §12.5 的注意事项（先预热、跑时别起第二个 vite）。

*补修③完成于 2026-12-17。Z1 / Z3 / Z2 按 §12.6 口径收口：行匹配精确相等优先、歧义标签按列口径单解、
读回 ISO 按行的真实日期值筛、`<d>` 保时刻、桥只对日期列/规范形开放；产品套件与 s11 里被 s11 矩阵误导钉下的
双候选期望已逐条改正并在 §13.2 说明；s12 / s13 全绿、s10 / s2 / s9 保持、门禁与 e2e 同基线；WPS 三件实开
页字段选中 / 筛选总数 / 时刻行数全部对上。*

---

## 14. 补修③终验复核（分支 `hz915/pv2-final-verify3`，2026-12-17）

> 对象：`hz915/pv2-9-fix3` @ `847fcb8`（`fd6367a` 产品修复 + `f66256a` 探针入库 + `847fcb8` 报告 / WPS 截图 / `.gitignore`）。终验分支从同一提交开出：产品代码一字未动；本轮新增 `s14_dm_order.ts`（纯函数）与 `s15_dm_reseed.py`（浏览器端到端）、`mutate_fix3.py`，`run-all.sh` 并入 s14 / s15。
> 对照：`git archive 30c660c`（fix2）导出的树另起一个 dev server，同一份 s14 / s15 两边各跑一遍——凡说「补修③引入的回归」都以它为据。
> 编号说明：补修③这一节在 fix3 分支里写成了 §11（那边仍以补修②为 §10，且没有 §10 最终复验与 §12 终验）。本报告里它是 **§13**（原 11.x → 13.x）；对「终验 §12.x」的引用不变。

### 14.0 结论

- **Z1 / Z3 / Z2 的收口确认**：s12 **44 / 0**、s13 **29 / 0**、s10 **38 / 0**、s11 **15 / 0**、s2 **26 / 0**、s9 **16 / 1**；门禁 tsc 0 错、`test-pivot-create` **1702 / 0**、其余 26 套逐套与上一轮相同、vite build 通过、e2e 预热加正式两跑都是 **680 ok / 11 FAIL** 且失败清单与上一轮逐行相同、无透视段失败；WPS 三件我**亲手重开**（不是只看截图），与 §13.5 逐格一致。
- **判定仍是：不能报「可并 main」。卡点一条——Z5（应修·中，补修③引入的回归）**：「按列口径单解」在**应用内刷新**这条路上拿不到列口径。compute 只靠 `columnDateOrder` 在前 40 个 `a/b/yyyy` 形状的标签里找 >12 的那一位，找不到就缺省按 m/d 读；写出侧才用列格式。于是 d/m/yyyy 列在前 40 行里没有 >12 的日（小表、每月固定同一天的数据）、或标签带时刻（证据正则不认）时，读回的 ISO 选中项被按 m/d 读：有镜像行就**静默取到镜像日期的行**，没有就**筛选后无行、旧总计行残留**（R1b 的老症状）。fix2 上同一场景是对的（s15 E1b：东区 150 / 总计 150），补修③把它弄坏了；WPS 打开同一个文件是对的。
- 变异抽查六条：五条有牙（12 / 7 / 4 / 1 / 2 条 FAIL，含你报的那条 12），**一条存活**——把保存链路里 `typedSnapshotGrid` 的日期时间换算退回按日截断，套件照样 1702 / 0，而 s13 当场红（`<d>` 只剩两个值、`location A1:B4`、页字段定义丢弃）。Z3 写出侧真正修的那一行没有回归钉（G-3，应修·低，与上一轮的 G-2 同类：手搭输入直接调末端函数）。
- **exp3 口径（§13.2-3）：解释成立，我接受这处期望修正。** 我的 ISO 期望是从 s10 E2（ISO 格式的文件，显示标签就是 ISO）外推的，推导有误；依据与边界见 §14.3。
- 不卡这轮的：Z4 多一员（12 小时制在界面上渲染成「上午/下午」，保存时定义被丢弃——fix2 同样如此）；AM/PM 不换算是一条**潜伏**项（界面走不到）；仓库卫生里的「二进制移出跟踪」没有落地（`847fcb8` 的树里那 5 个文件还在）。

### 14.1 核对点逐项

| # | 核对点（§13.7） | 期望 | 实测 | 结论 |
|---|---|---|---|---|
| 1 | s12 / s13 / s10 / s11 | 44 / 0、29 / 0、38 / 0、15 / 0 | **44 / 0、29 / 0、38 / 0、15 / 0**（`run-all.sh` 全量） | ✅ |
| 2 | e2e | 680 ok / 11 FAIL、失败清单同基线 | 预热 + 两跑三次都是 **680 / 11**；三份失败清单与第三轮（fix2）逐行相同；含「透视 / pivot / 15.8 / 15.9」的 FAIL 行 0 条。（§13.3 写的是「预热在 444 ok 崩、正式跑 680 / 11」——只跑成了一遍；我这边三遍都跑完了） | ✅ |
| 3 | `test-pivot-create` | 1702 / 0 | **1702 / 0**（1668 + 34）；逐套比对 ok 行数与收尾行，其余 26 套与第三轮**全部相同** | ✅ |
| 3 | 变异 | 双候选回退 → 12 FAIL | 复做 **12 FAIL**；另做五条见 §14.2 | ✅（5/6） |
| 4 | WPS 三件 | 页字段 2026/5/1 + 200 / 50 / 250；10:30 保时刻；三时刻各一行、`location A1:B5` | 我用本机 fix3 重新生成的三件实开，逐格一致（§14.5） | ✅ |
| 5 | tsc / vite build | 0 错 / 通过 | 0 错 / 通过（2.36 s） | ✅ |
| 6 | 未 push、未动 main、未跑真实 LLM | — | 无远端分支包含 fix3 的三个提交；main 仍 `19441d4`；`fd6367a` 只动 `src/pivot/` 五个文件与 `scripts/test-pivot-create.ts` | ✅ |
| — | 仓库卫生（§13.6） | 5 个二进制 `git rm --cached` 移出跟踪 | `.gitignore` 补上了；**5 个文件在 `847fcb8` 的树里仍被跟踪**（`git ls-tree -r hz915/pv2-9-fix3 -- temp` 可见），并 main 时会带进去 | ❌（建议级） |

本轮探针全量（机器空闲时的一遍）：

| 探针 | 本轮 | 说明 |
|---|---|---|
| 探针 A / B | 3201 / 0、685 / 4 | B 的 4 条 = J1×2 + J2×2 |
| s0 / s1 / s2 / s3 | 2 / 13 / 26 / 18，全 0 FAIL | — |
| s4 / s5 / s6 / s6a | 31 / 25 / 8 / 10，全 0 FAIL | — |
| s7 / s7b / s8 | 20 / 25+1 / 21 | 同基线 |
| s9 / s9b | 16+1 / 4 | 同基线 |
| s10 / s11 / s12 / s13 | 38 / 0、15 / 0、44 / 0、29 / 0 | 全绿 |
| **s14（新）** | **3 / 8** | Z5 ×4；Z6·潜伏 ×4（建议，不计应修） |
| **s15（新）** | **12 / 4** | Z5 ×2；Z4 ×1（上午/下午）；J8 ×1（建议） |

### 14.2 变异抽查：五条有牙，一条存活

做法同前（`mutate_fix3.py`：`git archive` 导出副本、带夹具、各回退一处、跑 `test-pivot-create`）。

| 变异 | 回退的修法 | `test-pivot-create` | 结论 |
|---|---|---|---|
| M3a | 歧义分支改回双候选（= §13.3 那条） | exit 1，**12** 条 FAIL（镜像三对、m/d 口径、候选单解、过滤 220 / 250、ISO 读回、写出 md / dm） | 有牙，与你报的数一致 |
| M3b | 无年数字短标签重新日期化（Z2） | exit 1，**7** 条 FAIL | 有牙 |
| M3c | 时刻不参与相等（Z3 匹配侧） | exit 1，**4** 条 FAIL | 有牙 |
| M3d | `columnDateOrder` 恒返回 `undefined` | exit 1，**1** 条 FAIL（整列定口径那一条） | 有牙（只钉了「列里有 >12」这一种拿得到口径的情形——拿不到的情形见 Z5） |
| M3e | 写出器不理会 `dateOrders` | exit 1，**2** 条 FAIL | 有牙 |
| **M3f** | 保存链路 `typedSnapshotGrid` 的日期时间换算退回按日截断 | **exit 0，1702 / 0——变异存活** | **没有牙（G-3）** |

M3f 的对照：用这个变异副本起 dev server 跑 s13 → 24 ok / **3 FAIL**：`T2 写出：共享项只剩 ('2026-01-05T00:00:00', '2026-01-06T00:00:00')`、`location A1:B4`（静态区 5 行）、`T1 保存：透视部件数 0`。也就是 Z3 写出侧的症状原样回来了，产品套件却是绿的。原因：新增的钉子（`C'` 段）是拿手搭的 ISO 时间戳网格直接调 `buildPivotParts`，没有一条用例让**带小数的序列数**走 `attachCreatedPivots` 这条真链路。

### 14.3 exp3 口径（§13.2-3）：解释成立

- **代码**：`refreshPivot` 里会话 def 分支给 `writePivotRenderToSheet` 传了 `pageCells`（`pivotStore.ts` 的那一次调用带 `...(next.render.pageCells.length ? { pageCells } : {})`），「PV2-2 导入表分支」的那一次不传——页行条带确实不重写。
- **日志**：fix2 终验那一遍 s13 P3 的实际值就是 `['日期', '5/1/2026']`（`logs-round3/s13_date_pairing.log`），当时错的是后三格数值。ISO 期望在任何分支都没绿过，是**我的推导误差**：从 s10 E2（ISO 格式的文件，显示标签本来就是 ISO）外推到了 m/d/yyyy 的列。
- **语义**：页值格显示选中项在源里的显示格式（`5/1/2026`），比显示 ISO 更对。修正后的期望我认可，s13 29 / 0 里这一条是按新口径绿的。
- **这个设计的边界（观察，不是补修③的问题）**：导入分支的刷新既不重写页值格，也不清洗失效的选中项。s15 E3：重载后把选中的那个日期在源里改掉再刷新 → 下拉仍是 `2026-01-05`、表变成「总计 0」、页值格还是 `1/5/2026`、toast「已按当前数据刷新 1 张透视表」；会话分支做同样的操作按 J6 回 (全部)（s10 E6）。9-fix / fix2 在这个场景上同样不对，记 **J8（建议）**：导入分支补上选中项清洗，清洗后页值格要跟着回 (全部)。

### 14.4 新发现

#### Z5（应修·中，补修③引入的回归）应用内刷新拿不到列口径：d/m 列读回后取到镜像日期或筛选后无行

补修③把口径来源分成两路：写出侧按**列格式**（`snapshotDateCols` → `dateOrders`），应用内 compute 按**标签证据**（`columnDateOrder`：扫前 40 个值，只认 `^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$` 这种年份后即结尾的标签，第一位 >12 → dm、第二位 >12 → md），拿不到就缺省 `md`。读回的 ISO 选中项要靠这座桥落到显示文本行上，口径一错就落到别的日期。

数据自造：日期列格式 `d/m/yyyy`，`5/1/2026` = 1 月 5 日；三行的日都不超过 12（`5/1`、`5/2`、`5/3`），列里没有 >12 的位。

| 层 | 操作 | 应 | 实际（fix3） | fix2 对照 |
|---|---|---|---|---|
| 应用内（s15 E1） | 选 `5/1/2026` | 东区 100 / 总计 100 | 100 / 100 ✓ | ✓ |
| 保存（s15 E1） | 同上 | `pageField@item` → 2026-01-05 | **2026-01-05 ✓**（写出侧按列格式定口径，存对了） | ✓ |
| 重载（s15 E1） | 看下拉选中项 | 2026-01-05 | 2026-01-05 ✓ | ✓ |
| 重载 → 改源 → 刷新（s15 E1a，带镜像行 `1/5/2026` = 5 月 1 日，南区 999） | 1 月 5 日东区 100→150 | 东区 150 / 总计 150 | **南区 999 / 总计 999**（静默取到镜像日期） | 150 + 999 = 1149（多筛） |
| 重载 → 改源 → 刷新（s15 E1b，不带镜像行） | 同上 | 东区 150 / 总计 150 | **总计 0 + 残留「总计 100」**（筛选后无行） | **150 / 150 ✓** |
| 纯函数（s14 A1） | d/m 列无证据，ISO 选中项 `2026-01-05` | 东区 100 | **0 行** | **100 ✓** |
| 纯函数（s14 A2） | 同上 + 镜像行 | 东区 100 | **南区 999** | 1099 |
| 纯函数（s14 A3，对照） | 列里有 `13/5/2026` | 东区 100 | 100 ✓ | 1099 |
| 纯函数（s14 B1） | >12 的证据在第 41 个数据行 | 东区 39 | **南区 999**（只扫前 40 个） | 39 + 999 |
| 纯函数（s14 C1） | `d/m/yyyy hh:mm` 列，标签 `5/1/2026 10:00` / `13/5/2026 10:00` | 东区 100 | **0 行**（带时刻的标签不提供证据——所有 d/m 日期时间列都中） | **100 ✓** |
| WPS（同一文件 `s15-dm-mirror.xlsx`） | 打开即刷新 | — | **页字段 2026/1/5、东区 100 / 总计 100 ✓**（与 SheetPi 重载刷新后的 999 对不上） | — |

- **定级依据**：症状与上一轮的 R1b 相同（文件重开后在 SheetPi 里刷新得错表 / 空表），R1b 当时定应修·中；而且 E1b / A1 / C1 三例在 fix2 上是对的，补修③引入的回归按协调者口径先补修再并。
- **波及面**：显示口径是日在前的日期列（`d/m/yyyy`、`dd/mm/yyyy`，英 / 澳 / 欧洲环境的默认短日期）做页字段或差异档基准，且 (a) 前 40 行里没有 >12 的日，或 (b) 标签带时刻。逐日数据在 (a) 下有证据、不受影响；每月固定同一天的数据、小表、带时刻的列会中。m/d 与年在前的口径不受影响。
- 同根的两处：差异档基准的 `baseOrder` 同样来自 `columnDateOrder`；`sanitizeStalePageSelections` 的存活判定也用它（口径错时选中项会被当成「源里已不存在」）。

#### G-3（应修·低）Z3 写出侧的修法没有回归钉

见 §14.2 的 M3f：`typedSnapshotGrid` 里 `excelSerialToIsoStamp(v) ?? v` 这一行回退成按日截断，套件 1702 / 0 不动。与上一轮 G-2（Y3 假牙）是同一类：钉子只测了末端函数，没测真正改掉的那条链路。

#### Z4 新增一员（建议）12 小时制：界面渲染成「上午/下午」，保存时定义被丢弃

`m/d/yyyy h:mm AM/PM` 在 SheetPi 里显示成 `1/5/2026 9:00 下午`（界面语言设成 en-US 也一样，实测），而时刻尾巴的正则只认 `AM|PM`，这类标签不进日期解析：应用内靠精确相等是对的（s15 E2：120 / 200），**保存时**写「页字段「时间」的选中项「1/5/2026 9:00 下午」不在共享项里」，透视部件 0 个。fix2 上结果相同，不是补修③引入的；随 Z4 一并记 backlog。

#### Z6·潜伏（建议，不计应修）AM/PM 不参与比较

纯函数层 `pivotLabelMatchesItem("1/5/2026 2:30 AM", "1/5/2026 2:30 PM")` = true（s14 D1），页字段选 9:00 AM 总计 320（应 120，D2），ISO 时刻 `T14:30:00` 对不上 `2:30 PM`（D3 / D4）。因为界面目前渲染成 上午/下午，这条路走不到；哪天渲染改成 AM/PM 就会露出来——正则认了 AM/PM 就该把它换算进 24 小时（或者干脆不认）。

### 14.5 WPS 复核：三件亲手重开

屏幕可用（未锁），WPS 本来就在前台、主人不在（键鼠空闲十几分钟）。产物是我用本机 fix3 跑 s13 重新生成的三件，改名放在 `temp/verify-pv2/wps-final-r4/`，`open -g -a wpsoffice` 打开（refreshOnLoad，无确认框、无修复弹窗），`orca computer` 点「数据透视表」标签后截图（`temp/verify-pv2/shots/r4-wps-*.png`，未入库）：

| 文件 | 实开所见 | 与 §13.5 |
|---|---|---|
| `r4-a-mirror-page.xlsx`（选的是 5/1/2026 = 5 月 1 日） | 页行「日期 / **2026/5/1**」、东区 200 / 西区 50 / 总计 250；字段面板 筛选器=日期、行=区域、值=求和项:销售额，分析 / 设计页签在 | 一致 |
| `r4-b-datetime-page.xlsx` | 页行「时间 / **2026/1/5 10:30**」（时刻在）、东区 120 / 西区 100 / 总计 220 | 一致 |
| `r4-c-datetime-rows.xlsx` | 三个时刻各一行：10:30 → 220、14:00 → 200、9:00 → 50、总计 470；第 6 行起干净 | 一致（磁盘 `location ref="A1:B5"`） |
| `r4-d-dm-mirror.xlsx`（Z5 产物，额外开的） | 页行「日期 / **2026/1/5**」、东区 100 / 总计 100（镜像行 南区 999 没进来） | 同一文件 SheetPi 重载刷新后是 999（§14.4） |

副作用：WPS 里留下了我开的四个标签（`r4-a` … `r4-d`）。开到第四件时主人回来了（键鼠刚动过），为不去抢前台没有再点关闭，请自行关掉，都是自造文件、未改动。

### 14.6 给补修④的口径（方向；落地后 s10 / s12 / s13 不许回退）

1. **让 compute 拿得到列口径。** 读源时逐格看得到数字格式——`readPivotSourceGrid` / `readPivotSourceGridTyped` 按列回报读序（与写出侧 `dateOrderOfPattern` 同一口径），经 `PivotComputeOptions` 传进 compute，页字段过滤、差异档基准、选中项清洗三处都用它；`columnDateOrder` 只留作兜底。
2. **拿不到口径时不要缺省 m/d 去桥接。** 歧义标签没有列口径就不认（宁可选中项按 J6 回 (全部)，也不要静默取到镜像日期）。兜底扫描把尾部时刻放开（`(?:[ T]\d{1,2}:\d{2}.*)?$`），别只看前 40 行。
3. **更稳的做法仍是 §12.6-2**：日期列不走显示文本——typed 读源给出每行的真实日期值，读回的 ISO 选中项直接跟它比，不靠标签解析，也就不需要猜口径。
4. **补钉**：s14 A1 / B1 / C1 与 s15 E1a / E1b 落成产品套件断言；给 `typedSnapshotGrid` 补一条让带小数序列数走 `attachCreatedPivots` 的保存链路断言（G-3）。
5. **验收**：`run-all.sh`——s10 38 / 0、s12 44 / 0、s13 29 / 0 保持；s14 / s15 里标【发现 Z5】的行全绿（Z6·潜伏、Z4、J8 三类建议行可留）；M3f 应当变红；Node 门禁与 e2e 照旧。

### 14.7 挂账与仓库卫生

- **挂账不变（建议级）**：J1、J2、数值分组桶边界、WPS 行序差异、Z4（月份名 / 两位年 / 上午·下午）；新增 J8（导入分支刷新不清洗失效选中项）与 Z6·潜伏。
- **W-1（建议）报告缺节与重号又出现**：fix3 分支的报告没有 §10 最终复验、§12 终验，补修③叫 §11 且正文引用了「终验 §12.x」。本分支以第三轮的版本为底，把它放回 §13，§14 是本节；并 main 请用本分支的报告。
- **W-2（建议）二进制仍在跟踪**：§13.6 写「`git rm --cached` 移出跟踪、内容留盘」，但 `847fcb8` 没有删除记录——5 个文件（约 1.0 MB）还在分支里，`.gitignore` 对已跟踪文件不起作用。本分支没有替你删（那是改你的提交内容），并 main 前请补一个提交。
- 其余观察（不立项）：`scripts/test-pivot-create.ts` 里有一行两条语句挤在一起（`const legacyParsed = …;  assert(`），不影响运行。

---

*补修③终验复核完成于 2026-12-17。Z1 / Z3 / Z2 收口确认（s12 44/0、s13 29/0、s10 38/0，门禁与 e2e 同基线，WPS 三件亲手重开一致），exp3 口径成立；但「按列口径单解」在应用内刷新这条路上拿不到列口径，新引入 Z5（应修·中：d/m 列读回后取到镜像日期或筛选后无行，fix2 上正确），另有 G-3（Z3 写出侧无回归钉，变异存活）——**不能报「可并 main」。**

## 15. 补修④：Z5（列口径进 compute）+ G-3 回归钉 + 套件收编 + 仓库卫生（分支 `hz915/pv2-9-fix4`，基于 `hz915/pv2-9-fix3` @`847fcb8`，2026-12-17）

> 对象与口径：按 §14.6 的方向落地。报告底本换成 §14 所在的终验复核版（§10–§14 连号），补修④接为 §15；并 main 请继续用本文件。
> 提交：`acc0c60` 产品修复（compute / pivotStore / render / App / pivotWizard / toolRunner）+ `9aba57e` 套件收编与探针入库 + 本提交（报告 §15 / 卫生 W-2）。

### 15.1 实现（对照 §14.6 逐条）

| §14.6 条目 | 落地 |
|---|---|
| 1. 让 compute 拿得到列口径 | `PivotComputeOptions.dateOrders?: Record<number, PivotDateOrder>`（源列下标 → 月/日读序）。读源回报：`readPivotSourceGrid` 新增按列数字格式探测（只看有日期样格子的列，逐列最多扫 40 个非空格取第一个日期格式，`dateOrderOfPattern` 同写出侧口径；非日期列不回报——Y2 无格式序列数保底与 Z2 形状门不动），返回形状改 `{ grid, dateOrders }`；`readPivotSourceGridTyped` 在既有格式扫描里顺带回报。三条链路全部带上：refreshPivot 会话分支、**导入分支**（Z5 的主现场）、applyPivotRespec（工具条改选）→ `computeRefreshedPivot` → sanitize + renderPivotFromGrid → computePivot。**三处调用点**：页字段过滤（compute.ts）、差异档基准（compute.ts baseOrder）、选中清洗（pivotStore selAlive）都先取 `dateOrders[col]` 再落兜底。 |
| 2. 拿不到口径不要缺省 m/d 桥接 | 兜底 `columnDateOrder` 按 §14.6-2 放宽：**扫整列**（不再只看前 40 个标签）+ 标签正则放开尾部时刻 `(?:[ T]\d{1,2}:\d{2}.*)?$`。**缺省 md 本身保留**——这是有意取舍，不是没做：s14 A4 对照（m/d 列无证据走缺省 → 120）是终验给定的期望行，s10 / s12 / s13 的 m/d 无证据场景同样靠它；删掉缺省 = 这些全回退。改后的世界里，**带日期格式的列永远有真口径**（读源回报），缺省只落在「无格式 + 无 >12 证据」的列上，与 fix3 相同——Z5 的静默取镜像 / 筛成空在应用内不再发生。 |
| 3. 更稳的按行真实日期值比 | 本轮未整体切换（typed 全链换 ISO 会动渲染标签，波及 exp3 口径与 s12/s13 的一批期望）。现状等价面：数值格走序列数换算（无歧义）+ 列格式口径给显示文本——已在三处调用点闭环；整体按 typed 值比较仍挂账（见 §15.8）。 |
| 4. 补钉 | 见 §15.3（套件收编清单）。 |
| 5. 验收 | 见 §15.4 / §15.5 / §15.6。 |

边界（改动不覆盖、行为不变处，防终验⑤误判）：字段面板的**预览**（`usePivotDraftState` → renderPivotFromGrid）不带 dateOrders，走兜底/缺省——面板里改选的是显示文本标签（精确相等，与口径无关）；预览与应用出现口径分歧的唯一场景是导入表 ISO 选中项的改档预览（fix3 同样如此，非本轮回归），应用链路走 applyPivotRespec 已带口径。

### 15.2 s14 探针适配说明（期望逐条未动）

A1 / A2 的期望（东区 100、不取镜像 999）从纯字符串标签 + 选中项**原理上推不出来**：A2 的列（含镜像行）在 md / dm 两种读法下都恰有一行命中，A4（m/d 对照，期望 120）与 A2 是同构的镜像对称场景、期望读法相反——任何「只看标签」的兜底规则都无法同时满足 A1 / A2 / A4。这正是 §14.6-1 把口径来源定在**读源列格式**的原因：应用内这条信息永远拿得到。故 s14 的 A1 / A2（场景定义即 d/m/yyyy 列）改为显式传 `dateOrders: { 0: "dm" }`——与应用内 `readPivotSourceGrid` 回报的同一个口径；A3 / B1 / C1 / A4 与 D 段不传口径，分别钉兜底证据、整列扫描、尾部时刻、缺省口径、AM/PM 潜伏。终验⑤请用**本分支入库的 s14**（README §25 起有同样说明）；若用 final-verify3 的旧版 s14，A1 / A2 两行会因「探针没传口径」红，属预期差异而非回归。

### 15.3 套件收编清单（`scripts/test-pivot-create.ts` 新段 `testPv2Fix4ColumnOrder`，17 断言）

- Z5 A1 / A2：`dateOrders dm` 下读回 ISO 选中项只筛 05/01/2026 行（含镜像行不取 999）——§14.6-1 主修的 compute 侧钉。
- Z5 A3 / A4 对照：兜底证据定 dm；m/d 列缺省口径保留（120）。
- Z5 B1：>12 证据在第 41 个数据行 → 兜底扫整列定 dm（东区 39，不再取镜像 999）。
- Z5 C1：`d/m/yyyy hh:mm` 列（13 的时刻标签给证据）→ ISO 时刻选中项筛出东区 100。
- Z5 差异档：dm 口径下基准 2026-01-05 = 05/01/2026 行（差 0），镜像行差 899（不取镜像做基准）。
- Z5 清洗双向：dm 口径下 ISO 选中项存活；源里只剩镜像标签 → 按 J6 清洗回 (全部)。
- 读源探测：d/m/yyyy 格式列回报 `{"0":"dm"}`（假工作簿桩）、日期格仍换显示文本；无格式 / 非日期列不回报（Y2 保底不变）。
- E1a / E1b 的 Node 收编：d/m/yyyy 小表 + 读源口径 → 刷新东区 100 / 总计 100（无镜像不空表；带镜像不串 999）。
- **G-3 真钉**（终验 §14.2 M3f）：带小数序列数（`yyyy-mm-dd hh:mm` 格式）的快照走 `attachCreatedPivots` **真链路**——三个 `<d>` 保时刻、`location ref="A3:B7"` 覆盖静态区、页字段选中 2026-01-05 10:30 定义必写出且 `@item=0`。变异实测（本轮复核）：M3f 退回按日截断 → 恰这三条 FAIL（共享项并成 2 个 / A3:B6 / 定义被丢弃），还原后全绿。

### 15.4 门禁终态（全部实测；并行划分见 §15.7）

| 流 | 结果 |
|---|---|
| tsc | **0 错** |
| vite build | 通过 |
| cargo check（`src-tauri`） | 通过（本 worktree 冷 target，17m21s） |
| Node 套件 ×26 | **全部 exit=0 / 0 FAIL**；`test-pivot-create` **1719 / 0**（1702 基线 + §15.3 的 17 条），其余 25 套逐套与上一轮相同（清单见 §15.7 并行说明） |
| e2e | 预热跑在 444 ok 处崩（15.7e 冷启动 reload，与 §13.3 同点位）；正式跑 **680 ok / 11 FAIL**，失败清单 = 已知 11 条既有抖动逐行相同（底部求和 pill ×3、关闭最后一个标签、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格），含「透视 / pivot / 15.8 / 15.9」的 FAIL 0 条 |
| 探针 `run-all.sh` 全量（`SHEETPI_URL=http://127.0.0.1:5198/`） | probe A **3201 / 0**；probe B **685 / 4**（J1×2 + J2×2 同基线）；s0 2/0、s1 13/0、s2 26/0、s3 18/0、s4 31/0、s5 25/0、s6 8/0、s6a 10/0、s7 20/0、s7b 25+1（Y1 前提行，同基线）、s8 21/0、s9 16+1（同基线）、s9b 4/0；**s10 38/0、s11 15/0、s12 44/0、s13 29/0 全部不回退**；**s14 7 / 4**（4 条 = Z6·潜伏 D1–D4，【发现 Z5】四行 A1/A2/B1/C1 全绿）；**s15 14 / 2**（2 条 = E2【建议 Z4】+ E3【建议 J8】，E1a/E1b 的【发现 Z5】两行全绿：重载 → 改源 → 刷新 = 东区 150 / 总计 150） |
| 变异（`mutate_fix3.py` 六条全量） | **六条全红**：M3a 19 FAIL（上轮 12，新增的 Z5 收编钉多咬了 7 条）、M3b 7、M3c 4、M3d 4（上轮 1，A3/B1/C1 三条兜底钉多咬）、M3e 2、**M3f 3（上轮存活——G-3a 两条 + G-3b 一条，恰是 §15.3 的新钉）**；结果拷贝在 `temp/verify-pv2/logs4/mut-fix4/` |

### 15.5 WPS 实开抽验（d/m/yyyy 小表产物）

产物：s15 E1a 生成的 `s15-dm-mirror.xlsx` 改名副本 `temp/verify-pv2/wps-fix4/f4-dm-mirror-wps.xlsx`（只碰自造文件）。`open -g` 后台打开核对源表，经主人授权 restore_window 抢一次前台点「数据透视表」页签截图（约 10 秒，随即退回后台、其它标签一律未动）：

- 源表 ✓：日期列显示 5/1/2026 / 5/2/2026 / 5/3/2026 / 1/5/2026（d/m/yyyy），东区 100 / 东区 200 / 西区 300 / 南区 999；
- **数据透视表页签实开 ✓（refreshOnLoad 已刷新）**：页字段行「日期 / **2026/1/5**」、**东区 100 / 总计 100**，**镜像行 南区 999 没进来**；字段面板 筛选器=日期、行=区域、值=求和项:销售额，分析 / 设计页签在。截图入库 `docs/verify-20261217-pivot-v2-assets/fix4-wps-dm-mirror.png`。
- 与 §14.4 的 r4-d 行同口径：同一份文件，SheetPi 应用内刷新（补修④前）是 999，WPS 一直是对的——补修④后 SheetPi 的应用内刷新（s15 E1a/E1b）也回到 WPS 的答案。

### 15.6 并行划分与省时（主人要求的门禁并行化）

三路划分：**Node 套件流**（26 套顺序跑一遍，后台）∥ **vite/cargo 流**（tsc → vite build → cargo check，后台）∥ **e2e 流**（--force 起 dev server + 预热跑，随后正式跑）。实测：Node 套件约 4 分钟、build 流约 18 分钟（其中 cargo 冷编译 17 分钟是大头）、e2e 预热+正式约 12 分钟——三路并行总耗时约 18 分钟，串行需约 34 分钟，省约 16 分钟。探针（run-all）在 build 流结束后的空机时段单独跑（既有结论：探针期间别再编译，gotcha #19）；变异抽查在探针之后。

时序敏感用例的抖动核对：正式 e2e 与 cargo 冷编译确有并行段——680 ok / 11 FAIL 与已知清单逐行相同，**没有出现并行抖动**，未触发「回串行重跑」条款。s15 / s13 等浏览器探针按空机时段跑，无并行。

### 15.7 仓库卫生（W-2 落地）

`git rm --cached` 移出跟踪 fix2 入库的 5 个二进制（内容留盘、`.gitignore` 第 25 行 `temp/verify-pv2/` 确认在）：
`temp/verify-pv2/shots/fix2-wps-diff-values.png`、`shots/fix2-wps-page-keep-B1.png`、`shots/fix2-wps-page-keep-pivot.png`、`wps-fix2/f2-date-diff-ditems.xlsx`、`wps-fix2/f2-date-page-ditems.xlsx`。移出后 `git ls-files temp/verify-pv2` 为空，并 main 不再带入约 1.0 MB 二进制。

### 15.8 给终验⑤的核对点

1. **s14 用本分支入库版**（A1/A2 传 `dateOrders {0:"dm"}`，README §26 有说明；期望逐条未动）。若用 final-verify3 旧版：A1/A2 两行红（探针没传口径——应用内读源会回报，纯函数探针没有读源可问），A3/B1/C1/A4/D 段与新版一致。实测对照：旧版在 fix3 树上 3/8（与 §14.1 表一致）、旧版在本树上 5/6+4 潜伏（只差 A1/A2）。
2. s10 38/0、s11 15/0、s12 44/0、s13 29/0、s2 26/0 不回退；s14 7/4（余下 4 条全是 Z6·潜伏）、s15 14/2（余下 E2=Z4、E3=J8，均建议级）。
3. `test-pivot-create` 1719/0；其余 25 套 0 FAIL；e2e 680/11 失败清单同基线；tsc/vite build/cargo check 过。
4. 变异六条全红（尤其 M3f 由 G-3 三钉杀掉；M3a 的 FAIL 行数从 12 涨到 19 是收编钉变多，不是回退）。
5. 修法抽查建议盯三处：compute.ts 两处 `options.dateOrders?.[col] ?? columnDateOrder(...)`（页字段 + 差异档基准）；pivotStore.ts `selAlive` 的 `dateOrders?.[colIdx] ?? columnDateOrder(labels)`；`readPivotSourceGrid` 的返回形状 `{ grid, dateOrders }` 与 `probeColumnDateOrders`（非日期列不回报——Y2 保底）。
6. 挂账不变（建议级）：J1、J2、数值分组桶边界、WPS 行序差异、Z4（月份名 / 两位年 / 上午·下午，本轮新增的 12 小时制成员也在内）、Z6·潜伏（AM/PM 不换算）、J8（导入分支刷新不清洗失效选中项）；**新增挂账**：字段面板预览路径不带 dateOrders（走兜底/缺省——应用链路已带口径，预览与应用的分歧只在导入表 ISO 选中项改档预览，fix3 同样如此）；typed 全链按真实日期值比较（§14.6-3）本轮未整体切换。
7. WPS 抽验 ✓：d/m 小表产物实开刷新 = 页字段 2026/1/5、东区 100 / 总计 100、镜像 999 不在（§15.5，截图入库）。

---

## 16. 补修④终验复核（分支 `hz915/pv2-final-verify4`，2026-12-17）

> 对象：`hz915/pv2-9-fix4` @ `b3a4103`（`acc0c60` 产品修复 + `9aba57e` 套件与探针入库 + `57789e7` 报告 / 卫生 + `b3a4103` WPS 截图）。终验分支从同一提交开出：产品代码一字未动；本轮新增 `s16_dm_paths.py`（浏览器端到端）、`mutate_fix4.py`，`s15` 补两条 location 断言，`run-all.sh` 并入 s16。
> §15.2 的 s14 适配（A1 / A2 显式传 `dateOrders`）我认可：纯函数探针没有读源可问，场景定义就是 d/m/yyyy 列；期望没动，A3 / B1 / C1 / A4 仍不传口径钉兜底。

### 16.0 结论

- **上轮定的验收口径（§14.6-5）逐条过了**：
  - ① s10 **38 / 0**、s12 **44 / 0**、s13 **29 / 0** 不回退；s14 **7 / 4**、s15 **15 / 3**，【发现 Z5】各行全绿，余下的是建议行；
  - ② M3f 变红（G-3 三钉咬住），老六条全红；
  - ③ 三处调用点接线是对的——真实界面走通：重载后刷新（导入分支）、改档应用、工具条刷新（会话分支）都回到 东区 150 / 总计 150，不再取镜像 999；
  - ④ tsc 0 错、`test-pivot-create` **1719 / 0**、e2e 正式两跑 **680 ok / 11 FAIL** 且失败清单与上一轮逐行相同。
  - 卫生落地：`git ls-tree` 里 `temp/verify-pv2/` 下已没有跟踪文件；报告这次是在 §14 的版本上接的 §15，没有缺节重号。
- **按「修复引入的回归先补修再并」的口径，仍差一步；但没有中等及以上的新问题，剩的两条都是小修**：
  - **Z7（应修·低，补修③引入、补修④没有覆盖）**：保存链路重算 `location` 时没带列口径。d/m 无证据列做页字段、源里没有镜像日期时，`location ref` 比静态区少一行（`A3:B4` 对 `A3:B5`）；WPS 打开这个文件弹「希望替换掉…目标单元格的内容吗?」（§16.5 实开截图）。fix2 上是对的。
  - **G-4（应修·低）**：Z5 真正修的那几行接线没有回归钉。在 `refreshPivot` 导入分支、会话分支、`applyPivotRespec` 任一处把 `dateOrders` 拿掉，套件照旧 1719 / 0；同一副本上跑 s15 / s16 当场红（又是 999）。
- 建议级两条：Z8（字段面板预览不带口径：预览写「南区 999」，表上是「东区 100」——§15.1 已挂账，我确认肉眼可见）；写出侧的序列数保底路径仍按缺省 m/d 读歧义标签（只有混合格式的日期列才会走到）。
- **判定：按口径仍不能报「可并 main」。** 距离可并只差 Z7（两处调用点各加一个参数）与 G-4（三条接线钉）；若协调者裁定这两条应修·低可以并入后跟修，本分支在其余方面已具备并入条件——这个取舍请协调者定。

### 16.1 验收口径逐项

| # | 验收口径（§14.6-5 / 任务） | 实测 | 结论 |
|---|---|---|---|
| ① | s10 38 / 0、s12 44 / 0、s13 29 / 0 不回退 | **38 / 0、44 / 0、29 / 0**；s11 15 / 0、s2 26 / 0、s9 16 / 1、s7 20 / 0、s7b 25 / 1、s8 21 / 0、探针 A 3201 / 0、B 685 / 4，全部与上一轮相同 | ✅ |
| ① | s14 / s15 的【发现 Z5】行全绿 | s14 **7 / 4**（A1 / A2 / B1 / C1 绿；余 4 条 = Z6·潜伏）；s15 **15 / 3**（E1a / E1b 绿：重载 → 改源 → 刷新 = 东区 150 / 总计 150；余 = Z7 ×1（本轮新增断言）、Z4、J8） | ✅ |
| ② | M3f 变红 | **exit 1，3 条 FAIL**（`G-3a` 两条 + `G-3b` 一条）；老六条全红：M3a 19、M3b 7、M3c 4、M3d 4、M3e 2、M3f 3，与 §15.4 一致 | ✅ |
| ③ | Z5 修法与三处调用点 | 代码：compute 两处 `options.dateOrders?.[col] ?? columnDateOrder(...)`、`selAlive` 的 `dateOrders?.[colIdx] ?? ...`；接线：`refreshPivot` 两分支与 `applyPivotRespec` 都把读源回报的 `dateOrders` 传进 `computeRefreshedPivot` / `renderPivotFromGrid`。真实界面：s15 E1a / E1b（导入分支刷新）、s16 A（改档应用）、s16 R（会话分支刷新）全绿 | ✅（接线对；钉子见 G-4） |
| ④ | tsc、`test-pivot-create` 1719 / 0、e2e 基线 | tsc 0 错；**1719 / 0**（1702 + 17），其余 26 套逐套与上一轮相同；vite build 通过；e2e 预热在 444 ok 处按已知冷启动崩掉，正式两跑都是 **680 / 11**，失败清单与第三、四轮逐行相同，无透视段失败 | ✅ |
| — | 卫生 | 5 个二进制已不在 `b3a4103` 的树里；未 push（无远端分支包含）；main 仍 `19441d4` | ✅ |

s14 / s15 相对 §15.4 的差异只在本轮新增的两条断言：s15 的 E1a / E1b 各加一条「保存后 location 覆盖静态区」，E1b 那条红（Z7）。其余数字逐项相同。

### 16.2 变异：老六条全红，新九条里三条接线变异存活

`mutate_fix4.py` = 老六条 + 补修④新线的九条（带夹具的导出副本，各回退一处）：

| 变异 | 回退的是 | `test-pivot-create` | 结论 |
|---|---|---|---|
| M3a–M3f | 同 §14.2 | 19 / 7 / 4 / 4 / 2 / 3 条 FAIL | 全红；M3f 由 G-3 三钉咬住 |
| M4d | 读源探测 `probeColumnDateOrders` 恒回报空 | 3 条 FAIL | 有牙 |
| M4e / M4f | compute 页字段过滤 / 差异档基准不读 `options.dateOrders` | 4 / 1 条 FAIL | 有牙 |
| M4g | 选中清洗不读 `dateOrders` | 3 条 FAIL | 有牙 |
| M4h | `computeRefreshedPivot` 不把口径转交给 render | 2 条 FAIL | 有牙 |
| M4i | 兜底扫描退回「只看前 40 个、年份后即结尾」 | 2 条 FAIL | 有牙 |
| **M4a** | **`refreshPivot` 导入分支不带口径** | **exit 0，1719 / 0** | **存活** |
| **M4b** | **`refreshPivot` 会话分支不带口径** | **exit 0，1719 / 0** | **存活** |
| **M4c** | **`applyPivotRespec` 不带口径** | **exit 0，1719 / 0** | **存活** |

三条存活的都不是等价变异——在变异副本上起 dev server 跑浏览器探针：

| 变异副本 | 探针 | 结果 |
|---|---|---|
| M4a | s15 | E1a：刷新后 **南区 999 / 总计 999**；E1b：**总计 0 + 残留「总计 100」**（Z5 原样回来） |
| M4b | s16 | R 工具条刷新：**南区 999**（应 东区 150） |
| M4c | s16 | A 改档应用：**南区 999**（应 东区 100） |

原因：§15.3 的「三处调用点钉」钉的是 compute 两处、`selAlive`、`computeRefreshedPivot` 内部与读源探测，测试里是自己把 `dateOrders` 递给 `computeRefreshedPivot` 的；`refreshPivot` / `applyPivotRespec` 里「读源 → 递口径」那三行胶水没有任何用例走（`refreshPivot` 的 `readGrid` 注入口按设计回的是空口径，测试也递不进去）。

### 16.3 新发现

#### Z7（应修·低，补修③引入、补修④未覆盖）保存时重算 location 没带列口径

保存链路用 typed 快照网格重算尺寸来定 `location ref`（`attachCreatedPivots` 与摘旧预检 `dropReplacedImportedTables` 两处 `renderPivotFromGrid(…, typedGrid.grid)`）。那个网格里日期列是 ISO 时间戳，而选中项是显示文本；这两次重算没有把 `typedGrid.dateOrders` 传进去（`renderPivotFromGrid` 自补修④起支持 `dateOrders`，只是没人传）。于是 d/m 列的显示文本标签按缺省 m/d 读：

| 场景（d/m/yyyy 列，日都不超过 12；选中 `5/1/2026` = 1 月 5 日） | 保存时重算对上的行 | `location ref` | 静态区 | fix2 |
|---|---|---|---|---|
| 源里没有镜像日期（s15 E1b） | 0 行 | **A3:B4** | A3:B5 | A3:B5 ✓ |
| 源里有镜像日期 `1/5/2026`（s15 E1a） | 镜像行（碰巧也是 1 行） | A3:B5 ✓ | A3:B5 | ✓ |
| 纯函数对照（`s16_fix4_edges` 第 3 段：同一网格，传 `dm` / 不传） | 3 行 / 2 行 | — | — | 3 行 |

- 用户可见的后果在第三方：我用 E1b 的产物实开 WPS（上一轮 fix3 生成的那一份；fix4 生成的 E1b 产物 `location` 同为 A3:B4，保存链路这段两版一样），一打开就弹「希望替换掉 [r5-a-dm-nomirror.xlsx] 数据透视表中目标单元格的内容吗?」（截图 `temp/verify-pv2/shots/r5-wps-dm-nomirror-confirm.png`，未入库）。§11.5 写过「确认框没有再出现（R1c 修复后 location 不再偏小）」，对 d/m 列并不成立。应用内没看到问题（刷新清旧区时 `location` 与上次尺寸取大）。
- §15.5 的 WPS 抽验开的是 E1a（带镜像行）的产物，正好是碰巧对的那一件。
- 改法：两处重算各带上 `typedGrid.dateOrders`（typed 网格自带，补修③起就有）；钉子：s15 E1b 的 location 断言落成套件用例（带 d/m 页字段的快照走 `attachCreatedPivots`，断言 `location ref` 覆盖静态区）。

#### G-4（应修·低）Z5 的三行接线没有回归钉

见 §16.2：M4a / M4b / M4c 存活。与 G-2、G-3 同类——钉子落在末端函数上，没落在真正改掉的调用点上。建议让 `readGrid` 注入口也能回 `{ grid, dateOrders }`（或给三处共用的「读源 + 递口径」抽一个小函数并对它下钉），再用假工作簿桩走一遍 `refreshPivot` 两分支与 `applyPivotRespec`。

#### Z8（建议）字段面板预览不带口径

s16 P：重载 s15 E1a 的产物（表上是 东区 100 / 总计 100），打开字段面板，实时预览写「行标签 求和项:销售额 **南区 999 总计 999**」；点应用后的结果是对的（东区 100）。§15.1 已把它挂账（预览路径走兜底 / 缺省）；我补一句它的可见程度：同一个面板里预览和随后应用的结果不一致，会让人以为应用会算出 999。修 Z7 的时候可以一并把口径送进预览。

#### 写出侧序列数保底路径仍按缺省 m/d 读歧义标签（建议）

日期列没被标成日期列时（前 40 个非空格里带日期格式的不足 80%，例如混了常规格式的列），共享项是序列数 `<n>`，写出器的桥按缺省 m/d 读选中的显示文本：`buildPivotParts` 上实测，选中 `5/1/2026`（d/m = 1 月 5 日）→ `pageField item="1"`（指向 46048 = 5 月 1 日），镜像日期被静默存进去；选中 `1/5/2026` 反过来指到 1 月 5 日。要混合格式 + 镜像日期才中，记 backlog：这条路上歧义标签两种读法都有共享项时应当报「不在共享项里」而不是猜。

### 16.4 Z5 修法抽查的其余观察

- 读源探测（`probeColumnDateOrders`）只看前 40 行里「长得像日期」的列，取第一个带日期格式的格定口径；年是先的格式不回报（无歧义）。假工作簿桩钉住了 d/m → dm、无格式 → 不回报两条。
- 兜底扫描放宽到整列、放开尾部时刻：s14 B1 / C1 由红转绿。
- 缺省 md 保留（§15.1 的取舍我接受）：带日期格式的列现在都有真口径；「拿不到口径就别桥接」这条没有做，风险只剩在不带口径的调用方——目前是保存链路的两次重算（Z7）、面板预览（Z8）和上面的保底路径。

### 16.5 WPS

- flash 的抽验（§15.5，`fix4-wps-dm-mirror.png` 入库）是 E1a 那一件；结论我不重复做。
- 我开的是 E1b 那一件（为免抢前台，把副本的 `activeTab` 指到透视表页签）：一打开就弹替换确认框（Z7 的证据）。
- **遗留**：这个确认框我没能自己关掉——Orca 这次报「can't tell which window is at the click point」，`--window-id` 也枚举不到弹窗，`press-key Return` 只把焦点从弹窗挪到了主窗口。主人当时不在（键鼠空闲二十多分钟）。WPS 里现在还挂着「希望替换掉 [r5-a-dm-nomirror.xlsx]…」这个框，点「确定」或「取消」都行，只关系到我这份自造副本；连同上一轮留下的 `r4-a` … `r4-d` 四个标签，请自行关闭。上一轮的四个标签这次没有再动。

### 16.6 给补修⑤的口径（都很小）

1. **Z7**：`attachCreatedPivots` 与 `dropReplacedImportedTables` 的两次 `renderPivotFromGrid` 带上 `dateOrders: typedGrid.dateOrders`；补一条走 `attachCreatedPivots` 的 d/m 页字段用例，断言 `location ref` 覆盖静态区。
2. **G-4**：让 `refreshPivot` / `applyPivotRespec` 的读源注入口能带口径，补三条接线钉（M4a / M4b / M4c 应当变红）。
3. **Z8**（可同批）：面板预览把读源的口径带进去。
4. **验收**：`run-all.sh`——s10 38 / 0、s12 44 / 0、s13 29 / 0 不回退；s15 16 / 2（只剩 Z4、J8 两条建议行）、s16 6 / 0；`mutate_fix4.py` 十五条全红。Node 门禁与 e2e 照旧。

### 16.7 挂账

- 不变：J1、J2、数值分组桶边界、WPS 行序差异、Z4（月份名 / 两位年 / 上午·下午）、Z6·潜伏、J8。
- 新增建议：Z8、写出侧序列数保底路径的缺省口径（§16.3）。

---

*补修④终验复核完成于 2026-12-17。上轮定的验收口径逐条过：Z5 收口（s14 / s15 的 Z5 行全绿，真实界面三条链路都回到 150）、G-3 有牙（M3f 变红）、s10 / s12 / s13 不回退、门禁与 e2e 同基线、卫生落地；新发现两条应修·低——Z7（保存时重算 location 没带列口径，d/m 列的文件 WPS 一打开就弹替换确认框，补修③引入）与 G-4（Z5 的三行接线没有回归钉，变异存活）。按「修复引入的回归先补修再并」的口径仍不能报「可并 main」，距可并只差这两处小修。*

## 17. 补修⑤：Z7（保存链路 location 带列口径）+ G-4（三条接线钉）+ Z8（面板预览口径）（分支 `hz915/pv2-9-fix5`，基于 `hz915/pv2-9-fix4` @`b3a4103`，2026-12-17）

> 提交：`154c434` 产品修复（pivotStore 两处保存链路重算 / readGrid 注入口 / univer 懒加载；PivotZoneEditor / PivotFieldPanel / PivotModal / pivotWizard / App 的预览链路）+ `d5f6f0a` 套件收编（`testPv2Fix5WiringPins` 8 断言）与探针入库（s16 / mutate_fix4 / run-all / s15 第 16 条 / README）+ 本提交（报告 §17；底本为终验④复核版，§0–§16 连号）。

### 17.1 修法（§16.6 逐条）

1. **Z7**：`attachCreatedPivots` 与 `dropReplacedImportedTables` 的两处 `renderPivotFromGrid` 重算带上 `dateOrders: typedGrid.dateOrders`（typed 网格自带，补修③起就有）——d/m 无证据列做页字段时显示文本选中项不再按缺省 m/d 读，`location ref` 与静态区一致。
2. **G-4**：`refreshPivot` / `applyPivotRespec` 的 `readGrid` 注入口经 `normalizeGridRead` 归一后可显式回 `{ grid, dateOrders }`（裸网格仍视为不带口径——缺省口径保底不变）；导入分支无注入口，用带 `d/m/yyyy` 格式列的假工作簿走真实读源探测。另把两个入口的 `import("../univer")` / `import("../appHelpers")` 改为注入 workbook 时跳过（CSS 静态导入 Node 套件加载不了；应用内不带 workbook，两条 import 照旧、撤销分组语义不变）。
3. **Z8**：`PivotSourceState` / `PivotFieldPanelData` 增 `dateOrders`，`usePivotDraftState` 下传进 `renderPivotFromGrid`——字段面板与创建弹窗两条预览链路都与应用 / 建表同口径（§16.3 只点名面板，创建弹窗同样的盲区一并收口）。

### 17.2 套件收编与变异核对（`testPv2Fix5WiringPins`，1719 → 1727）

| 断言 | 内容 | 变异核对（手工回退后跑套件） |
|---|---|---|
| G-4 会话分支 | `refreshPivot` 注入口回 `{ grid, dateOrders:{0:"dm"} }` → 刷新后静态区 东区 100 / 总计 100（宿主桩捕获 setValues 矩阵） | **M4b 回退 → 恰红这一条**（死选中被清洗，rows=4） |
| G-4 对照 | 注入口回裸网格（不带口径）→ 缺省 md、死选中按 J6 清洗回 (全部)，全表 4 行——钉 normalizeGridRead 的兼容形状与缺省口径保底 | —（正向对照） |
| G-4 改档应用 | `applyPivotRespec` 同上 → 应用后 东区 100 / 总计 100 | **M4c 回退 → 恰红这一条** |
| G-4 导入分支 | 导入部件缓存共享项是 ISO、当前源列 d/m/yyyy 显示文本 → `refreshPivot` 导入分支（真实读源探测回 dm）刷新 东区 100 / 总计 100 | **M4a 回退 → 恰红这一条**（rows=2，总计 0 + 残留，§16.2 的 E1b 症状） |
| Z7 全链路 ×4 | d/m 页字段快照（serial + `d/m/yyyy` 样式）走 `attachCreatedPivots`：整包校验 0 错、`location ref="A3:B5"` 覆盖静态区、`pageField@item=0`（s15 E1b 的产品化） | **attach 处回退（不带口径）→ location 断言红（实际 A3:B4）**，正是 §16.3 的缺陷现场 |

`mutate_fix4.py` 十五条全量复核（archive 副本 + 夹具，套件跑到首个 assert 止）：**十五条全红**——M4a / M4b / M4c 这次分别被上表三条接线钉杀掉（§16.2 的三条存活变异清零）；M4d–M4i 与老六条 M3a–M3f 不回退（M3f 仍由 G-3 钉咬住，M3a/M3d 的 FAIL 行数涨是本轮新钉多咬，不是回退）。结果拷贝在 `temp/fix5/logs/mut-fix4-copy/`。

### 17.3 门禁终态（三路并行：Node 套件 ∥ tsc/vite/cargo ∥ e2e；探针与变异在空机时段）

| 门禁 | 实测 |
|---|---|
| tsc / vite build / cargo check | **0 错 / 通过 / 通过**（cargo 9m38s） |
| Node 套件 ×27 | **全部 exit=0 / 0 FAIL**；`test-pivot-create` **1727 / 0**（1719 + §17.2 的 8 条）；其余 26 套逐套与上一轮相同（214 / 269 / 61 / 57 / 49 / 61 / 22 / 7 / 8 / 121 / 182 / 38 / 94 / 182 / 15 / 73 / 30 / 105 / 35 / 102 / 112 / 59 / 47 / 31 / 46 / convert 退出 0） |
| e2e | 预热跑在 444 ok 处按已知冷启动崩掉；正式 **680 ok / 11 FAIL** 两跑（换干净 dev server 后再跑一遍确认），失败清单 md5 `ad2f7a74` 两跑一致 = 已知 11 条既有抖动逐行相同，透视段 FAIL 0 条。（第一根 dev server 上第二次正式跑在 444 ok 处崩「Illegal invocation」，脏服务器上的补跑 642/44 全是页面状态抖动——重启 server 后即恢复基线；三次异常都与产品改动无关，判据：run1 与重启后跑全同基线） |
| 探针 `run-all.sh` 全量（`SHEETPI_URL` 指向本机已预热的 dev server） | probe A **3201 / 0**；probe B **685 / 4**（J1×2 + J2×2 同基线）；s0 2/0、s1 13/0、s2 26/0、s3 18/0、s4 31/0、s5 25/0、s6 8/0、s6a 10/0、s7 20/0、s7b 25+1（Y1 前提行）、s8 21/0、s9 16+1（同基线）、s9b 4/0；**s10 38/0、s12 44/0、s13 29/0 不回退**；s14 7/4（余 Z6·潜伏）；**s15 18 / 2、s16 6 / 0**（见 §17.4） |

### 17.4 s15 计数与验收口径的出入：18/2（口径写的是 16/2）

s15 的 E1a / E1b 断言在循环里逐标签各计一条，§16.6-4 的「16 / 2」按每条断言只计一次估的数。实测 **18 ok / 2 FAIL**，实质与口径一致：**FAIL 恰好只剩 E2【建议 Z4】与 E3【建议 J8】两条建议行**，Z7 相关的四条 location 断言（E1a / E1b × 「覆盖静态区」 + 「精确值 A3:B5」）全绿。本轮在 s15 新增的就是「精确值 A3:B5」这一条（E1a / E1b 各计一条，+2）——上一条「覆盖静态区」按静态区实测行数自洽比对，静态区与 location 同时算错时查不到，精确值条钉绝对值。s16 **6 / 0**：P 行（【建议 Z8】面板预览不带口径）翻绿。

### 17.5 WPS 实开抽验（Z7 的验收点：不得再弹替换确认框）

产物：本轮 run-all 的 s15 E1b 生成件 `temp/verify-pv2/out/browser/s15-dm-nomirror.xlsx`，改名副本 `temp/verify-pv2/wps-fix5/f5-dm-nomirror-wps.xlsx`（只碰自造文件）。`open -g` 后台打开为活动标签（源列 5/1、5/2、5/3 的 5 日各一行，无镜像），立即做两件核查：

- **AX 树**：单一标准窗口（title = f5-dm-nomirror-wps.xlsx），247 个可见元素里**零**「确定 / 取消 / 替换 / 更新」，无任何对话框窗口（§16.5 的确认框是独立 NSWindow，AX 里必现）；
- **窗口截图**：画布正常、无遮罩无弹框（入库 `docs/verify-20261217-pivot-v2-assets/fix5-wps-dm-nomirror-no-dialog.png`）。

对照判据：§16.5 用同一批 WPS、同一场景的 fix4 产物（location A3:B4）**一打开就弹**「希望替换掉…目标单元格的内容吗?」；本轮 fix5 产物（location A3:B5，s15 断言实测）打开无框——同一判别实验，结论指向 location 修复。**遗留**：透视页数值读数（页字段 2026/1/5、东区 100 / 总计 100）需要点「数据透视表」页签，后台点击被吞（gotcha #24），抢前台需主人授权 `--restore-window`——验收点（不弹框）已由 AX + 截图闭环，数值读数留给终验⑥顺带做（并请自行关闭 f5 / r5-a / r4-* 遗留标签）。

### 17.6 给终验⑥的核对点

1. 探针 `run-all.sh`：s10 **38/0**、s12 **44/0**、s13 **29/0** 不回退；**s15 18/2（余 Z4+J8）、s16 6/0**、s14 7/4。
2. `test-pivot-create` **1727/0**（新增段 `testPv2Fix5WiringPins` 8 条）；其余 26 套 exit 0 同 §17.3。
3. `mutate_fix4.py` **十五条全红**（重点 M4a / M4b / M4c 被接线钉杀掉）。
4. e2e 680/11 失败清单同基线；tsc / vite build / cargo check 过。
5. WPS（可选，需主人在）：f5 副本点「数据透视表」页签读数 = 页字段 2026/1/5、东区 100 / 总计 100，镜像 999 不在；顺带关闭 f5 / r5-a / r4-* 遗留标签。

### 17.7 挂账

- **收口**：Z7、Z8；G-4（三条接线钉入库且有牙）。
- **不变（建议级）**：J1、J2、数值分组桶边界、WPS 行序差异、Z4（月份名 / 两位年 / 上午·下午）、Z6·潜伏、J8（导入分支刷新不清洗失效选中项）、写出侧序列数保底路径的缺省口径（§16.3）、typed 全链按真实日期值比较（§14.6-3）未整体切换。

---

*补修⑤完成于 2026-12-17。§16.6 的四条修法逐条落地：Z7 两处保存链路重算带列口径（WPS 实开不再弹替换确认框）、G-4 读源注入口可带口径且三条接线钉入库（M4a/M4b/M4c 变红）、Z8 面板与创建弹窗预览带口径（s16 P 翻绿）、s15 的 location 用例产品化并加精确值条。门禁全绿：tsc/vite/cargo 过、27 套件 0 FAIL（test-pivot-create 1727/0）、e2e 680/11 同基线、探针 s10/s12/s13 不回退且 s15/s16 只余建议行、mutate_fix4 十五条全红。待终验⑥按 §17.6 复核。*

## 18. 补修⑤终验复核（分支 `hz915/pv2-final-verify5`，2026-12-17）

> 对象：`hz915/pv2-9-fix5` @ `0c2ab13`（`154c434` 产品修复 + `d5f6f0a` 套件 / 探针入库 + `0c2ab13` 报告 §17 与 WPS 截图）。终验分支从同一提交开出：产品代码一字未动；本轮 `s16_dm_paths.py` 加一条 P2（改档过户后的会话表面板预览），新增 `mutate_fix5.py`（补修⑤新线八条变异），README 同步；报告追加本节。检查由未写过这些代码的独立验收者完成，数据全部自造。

### 18.0 结论

- **任务四项核对点全部通过，没有新的阻断 / 应修问题；判定：可并 main。**
  - ① 探针不回退：s10 **38 / 0**、s12 **44 / 0**、s13 **29 / 0**；s15 **18 / 2**（FAIL 恰是 Z4、J8 两条建议行，无 Z5 / Z7 行）、s16 **7 / 0**（补修方报的 6 / 0 + 本轮新增 P2）、s14 7 / 4（余 Z6·潜伏建议行）；s2 26 / 0、s9 16 / 1、s7b 25 / 1 同基线。`mutate_fix4.py` 十五条**全红**（M4a / M4b / M4c 分别被三条新接线钉各咬 1 条；M3f 仍由 G-3 钉咬住）。
  - ② 门禁抽样：tsc **0 错**；27 套 Node 套件全部 exit=0 / 0 FAIL，`test-pivot-create` **1727 / 0**（1719 + 8），其余 26 套逐套与第五轮基线相同；vite build 通过；e2e 预热在 444 ok 按已知冷启动崩（`Illegal invocation`），正式两跑都是 **680 ok / 11 FAIL**，失败清单 md5 `ad2f7a74` 与第五轮两跑逐行相同，透视段 FAIL 0 条。
  - ③ Z7 / G-4 / Z8 修法与回归钉抽查：Z7 两处保存链路重算（`attachCreatedPivots` 主链 + `dropReplacedImportedTables` 预检）都带 `dateOrders`；G-4 读源注入口经 `normalizeGridRead` 可回口径，三条接线钉把 M4a / M4b / M4c 杀掉；Z8 四条预览链路（导入面板 / 会话面板 / 草稿 hook / 创建弹窗）代码都接到口径，导入面板与会话面板由 s16 P / P2 咬住（M5d / M5e / M5f 在浏览器探针下变红）。仅两条无牙观察（均建议级、不阻断）：创建弹窗源状态（M5h）与摘旧预检重算（M5b）没有回归钉。
  - ④ WPS 实开 E1b 产物（补修方报的 Z7 场景）：无替换确认框；我用 `--restore-window` 点开「数据透视表」页签读数 **页字段 2026/1/5、东区 100 / 总计 100**，镜像行 999 不在（与 SheetPi 读源一致）；产物与我们 run-all 重新生成的一件透视部件逐字节相同。
  - 遗留申报（s15 18 / 2 vs 口径 16 / 2）核对成立：见 §18.2。
- **剩余均为建议级**：Z8 创建弹窗源口径与摘旧预检重算无回归钉（M5h / M5b 存活）；既有挂账不变（Z4、Z6·潜伏、J8、J1 / J2、数值分组桶边界、WPS 行序差异、写出侧序列数保底路径缺省口径、typed 全链真实日期值比较未整体切换）。
- WPS 里留着我开的 `r6-a-dm-nomirror.xlsx` 标签（关标签的 `Cmd+W --restore-window` 被 Orca 以 `window_not_focused` 拒了，未再重试），以及补修方遗留的 f5 / r5-a / r4-* 标签，都是自造副本、未改动，请自行关闭。

### 18.1 核对点逐项

| # | 核对点（任务 ①–④） | 实测 | 结论 |
|---|---|---|---|
| ① | s10 / s12 / s13 不回退 | **38 / 0、44 / 0、29 / 0**（run-all 全量） | ✅ |
| ① | s15 应无 Z5 / Z7 行，仅剩建议行 | **18 ok / 2 FAIL**；FAIL = `E2 保存 … 1/5/2026 9:00 下午`（【建议 Z4】）、`E3 重载 → 源里选中日期消失 → 刷新`（【建议 J8】）| ✅ |
| ① | s16 6 / 0 | **7 / 0**：补修方 6 条 + 本轮 P2（改档过户后会话表面板预览 = 150、不含 999） | ✅ |
| ① | `mutate_fix4.py` 十五条全红 | **15 / 15 exit=1**：M3a 20、M3b 7、M3c 4、M3d 4、M3e 4、M3f 3、M4a 1、M4b 1、M4c 1、M4d 4、M4e 8、M4f 1、M4g 5、M4h 4、M4i 2 条 FAIL（assert 抛即止，FAIL 行数是下界） | ✅ |
| ② | tsc | **0 错**（exit 0） | ✅ |
| ② | `test-pivot-create` 1727 / 0 | **1727 通过 / 0 失败**（1719 + `testPv2Fix5WiringPins` 8 条） | ✅ |
| ② | 其余 26 套 / vite build | 27 套全部 exit=0；除 `test-pivot-create` 外 26 套的 ok 数与收尾行与第五轮逐套相同（diff 仅时间戳）；vite build exit 0 | ✅ |
| ② | e2e 基线 | 预热 exit=1（444 ok / 0 FAIL，已知冷启动 `Illegal invocation`）；正式两跑各 6m17s：**680 ok / 11 FAIL**；失败清单 md5 `ad2f7a74` 与第五轮 run1 / run2 相同；含「透视 / pivot」的 FAIL 0 条 | ✅ |
| ③ | Z7 修法（两处保存链路） | `attachCreatedPivots` 与 `dropReplacedImportedTables` 两处 `renderPivotFromGrid` 都带 `typedGrid.dateOrders`；主链被 `testPv2Fix5WiringPins` K 段（整包校验 0 错 / `location A3:B5` / `pageField@item=0` / 前置静态区 3 行）与 s15 E1a / E1b 精确值断言钉住；M5a / M5g 在套件变红 | ✅ |
| ③ | G-4 三接线钉 | `refreshPivot` 两分支与 `applyPivotRespec` 的 `readGrid` 注入口经 `normalizeGridRead` 归一；注入口回 `{ grid, dateOrders }` 的三条钉（会话 / 改档 / 导入）分别咬死 M4b / M4c / M4a；原生 `readPivotSourceGrid` / typed 读源链路被 s15、s16 真实界面钉住 | ✅ |
| ③ | Z8 修法（预览带口径） | `App.tsx` 导入 `importedDateOrders` / 会话 `sessionDateOrders` → `PivotFieldPanelData.dateOrders` → `PivotFieldPanel` → `usePivotDraftState(..., data.dateOrders)`；`pivotWizard.onOpenPivotWith` 把 `src.dateOrders` 放进 `PivotSourceState`，`PivotModal` 传 `pivotSource?.dateOrders`；hook 把口径传 `renderPivotFromGrid`。s16 P / P2 绿；变异 M5d / M5e / M5f 被 s16 咬住（§18.3） | ✅（M5h 见建议） |
| ④ | WPS 一件核对 | E1b 产物（自造副本 `r6-a-dm-nomirror.xlsx`）实开：无替换确认框；点开透视页签：页字段 **2026/1/5**、**东区 100 / 总计 100**，无镜像 999（§18.4） | ✅ |
| — | s15 计数口径 | 20 条断言：E1a / E1b 循环各 7 条 = 14，E2 3 条，E3 3 条；18 ok / 2 FAIL 与计数口径一致（§18.2） | ✅ |
| — | 卫生 / 合规 | 产品代码未改（`git diff 0c2ab13 -- src scripts` 为空；仅探针 / README / 报告 / 自造截图）；`temp/verify-pv2/` 无跟踪文件；未 push；main 仍 `19441d4` | ✅ |

本轮探针全量（`run-all.sh`，空机，`SHEETPI_URL=http://127.0.0.1:5282/`，由我们自己的 dev server 预热后跑）：

| 探针 | 本轮 | 基线 / 说明 |
|---|---|---|
| 探针 A / B | 3201 / 0、685 / 4 | B 4 条 = J1×2 + J2×2，同 §17.3 |
| s11 / s12 / s14 | 15 / 0、44 / 0、7 / 4 | s14 余 4 条 = Z6·潜伏（建议） |
| s0 / s1 / s2 / s3 | 2 / 0、13 / 0、26 / 0、18 / 0 | — |
| s4 / s5 / s6 / s6a | 31 / 0、25 / 0、8 / 0、10 / 0 | — |
| s7 / s7b / s8 | 20 / 0、25 / 1、21 / 0 | s7b 1 条 = Y1 前提行（保持 FAIL） |
| s9 / s9b | 16 / 1、4 / 0 | s9 1 条 = J1 |
| s10 / s13 / s15 / s16 | 38 / 0、29 / 0、18 / 2、7 / 0 | s15 余 Z4 + J8；s16 含本轮 P2 |

### 18.2 s15 计数口径（18 / 2 与 16 / 2 的差异）：核对成立

- s15 目前共 **20 条断言**：E1a / E1b 的循环体里每个标签 7 条（前置显示文本、应用内筛选、`pageField@item`、location 自洽、location 精确值 `A3:B5`、重载下拉选中项、重载改源刷新），×2 = 14；E2（12 小时制）3 条；E3（导入分支失效选中项）3 条。
- 本轮实测 **18 ok / 2 FAIL**，两条 FAIL 恰是【建议 Z4】与【建议 J8】。§16.6-4 写的「16 / 2」是按「每条断言只计一次」估的：补修⑤新增的「location 精确值」写在 E1a / E1b 循环里、按标签计 2 条，加上 Z7 翻绿那条，正好比预估多 2 条 ok。**接受补修方的说明**，口径一致。

### 18.3 Z7 / G-4 / Z8 修法抽查与变异（含 `mutate_fix5.py` 八条）

**A. `mutate_fix4.py`（十五条，fix5 @ `0c2ab13` 上重跑）：全红。**

重点看三条新钉与老 G-3 钉（完整 summary 在 `temp/verify-pv2/logs6/mut-fix4/summary.txt`）：

| 变异 | 回退 | 结果 |
|---|---|---|
| M4a / M4b / M4c | `refreshPivot` 导入 / 会话分支 / `applyPivotRespec` 不带口径 | 各 **1 条 FAIL**：`G-4 导入分支` / `G-4 会话分支` / `G-4 改档应用` —— 三条接线钉生效 |
| M3f | `typedSnapshotGrid` 日期时间换算退回按日截断 | **3 条 FAIL**：G-3a ×2 + G-3b ×1 —— G-3 钉仍咬住 |
| 其余 11 条 | M3a–M3e、M4d–M4i | 全 exit=1（FAIL 数 4–20），无回退 |

**B. `mutate_fix5.py`（补修⑤新线八条）：套件 / 浏览器探针两级。**

| 变异 | Node 套件 | 浏览器探针 s16 | 判定 |
|---|---|---|---|
| M5a `attachCreatedPivots` 重算不带口径 | **exit 1（1 FAIL：Z7 location A3:B5 实际 A3:B4）** | — | 有牙（Z7 主修被钉） |
| M5b `dropReplacedImportedTables` 预检重算不带口径 | exit 0（存活） | — | 预检只用于捕获 render 异常，退掉口径不改成功路径结果（等价变异）；但该处口径没有回归钉 |
| M5c `normalizeGridRead` 丢掉口径 | **exit 1（2 FAIL：G-4 会话 / 改档）** | — | 有牙 |
| M5d `usePivotDraftState` 不带口径 | exit 0（UI 层，Node 套件覆盖不到） | **exit 1，5 ok / 2 FAIL**：P（导入面板预览 999）+ P2（会话面板预览 999） | 有牙（s16 P / P2 抓） |
| M5e 导入面板数据不带口径 | exit 0 | **exit 1，6 ok / 1 FAIL**：P（预览 999） | 有牙（s16 P 抓） |
| M5f 会话面板数据不带口径 | exit 0 | **exit 1，6 ok / 1 FAIL**：P2（会话表预览 999） | 有牙（本轮新增 P2 抓） |
| M5g `typedSnapshotGrid` 不回报口径 | **exit 1（2 FAIL：Z7 location 缺 / pageField 缺）** | — | 有牙 |
| M5h 创建弹窗源状态不带口径 | exit 0（存活） | **exit 0，7 ok / 0 FAIL** | **无回归钉**：创建弹窗预览通路无套件 / 探针覆盖（建议级） |

- 结论：Z7 主链与 G-4 三条接线**真有牙**；Z8 的面板两条通路（导入 / 会话）已被 s16 咬住；仅创建弹窗源状态（M5h）与摘旧预检（M5b）无钉——Z8 本身是建议级，两条都不阻断。
- 判据说明：Node 套件的 assert 一抛即中止，表里的 FAIL 行数是下界；变异副本为 `git archive HEAD` + 拷夹具（`public/test-assets`），产品套件、探针与夹具都是独立自造数据。

### 18.4 WPS 实开核对（Z7 验收点 + 数值读数）

- **产物**：`temp/verify-pv2/out/browser/s15-dm-nomirror.xlsx`（本轮 run-all 生成的 E1b 产物）——`location ref="A3:B5"`、`pageField fld="0" item="0"`、静态区 `日期/5/1/2026`、`行标签/求和项:销售额`、`东区/100`、`总计/100`。其透视部件（`pivotTable` + `pivotCacheDefinition`）md5 `4d866e8bfcc6` 与补修方 fix5 worktree 里的同名产物、以及我下面打开的副本逐字节相同。
- **打开**：把副本 `temp/verify-pv2/wps-final-r6/r6-a-dm-nomirror.xlsx`（只改了 `activeTab` / `tabSelected`，让透视页签为活动页；透视部件未动）用 `open -g -a wpsoffice` 后台打开，窗口 `r6-a-dm-nomirror.xlsx` 是单一标准窗口，`orca computer get-app-state` 的 AX 树里没有「确定 / 取消 / 替换」等对话框元素，**替换确认框没有再出现**。
- **读数**：经主人授权用 `orca computer click --window-id 389960 --restore-window` 点窗口底部「数据透视表」页签后截屏（OCR 判读）：页行 `日期 / 2026/1/5`，`行标签 / 求和项:销售额`，`东区 / 100`，`总计 / 100`；镜像行 999 不在。截图入库 `docs/verify-20261217-pivot-v2-assets/fix5-wps-dm-nomirror-pivot.png`（`temp/verify-pv2/shots/r6-wps-dm-nomirror-pivot.png` 同图）。之前补修方入库的 `fix5-wps-dm-nomirror-no-dialog.png` 打开时停在源表页签（只见 5/1、5/2、5/3 三行），本图补上了透视页签的数值读数。
- **对照**：第五轮终验同一场景（fix4 产物，`location A3:B4`）一打开就弹替换确认框（§16.3 / §16.5）；本轮 fix5 产物（`A3:B5`）实开无框且数值一致，Z7 收口确认。

### 18.5 遗留与挂账

- **建议级（本轮新增观察）**：
  1. **Z8 创建弹窗源状态无回归钉**：`pivotWizard.ts` 把 `src.dateOrders` 放进 `PivotSourceState` 这一步没有套件断言，也没有探针走「创建弹窗里选 d/m 列页字段看预览」（M5h 套件与 s16 全绿）；若以后有人动这条预览链路不会被发现。面板两条通路已有 s16 P / P2，创建弹窗可留给后续补钉。
  2. **摘旧预检口径无回归钉**：`dropReplacedImportedTables` 的预检 render 不带口径时套件仍绿（M5b）；它是纯预检、成功路径行为等价，不阻断。
  3. **WPS 标签残留**：`r6-a-dm-nomirror.xlsx`（我开的）以及 f5 / r5-a / r4-*（补修方开过）仍在 WPS 里，都是自造副本未改动；`Cmd+W --restore-window` 被拒未再强关，请自行关闭。
- **挂账不变（建议级）**：J1、J2、数值分组桶边界、WPS 行序差异、Z4（月份名 / 两位年 / 上午·下午）、Z6·潜伏、J8、写出侧序列数保底路径的缺省 m/d 口径、typed 全链按真实日期值比较未整体切换；cargo check 本轮未复跑（不在门禁抽样范围，补修方报过通过）。
- **交付**：分支 `hz915/pv2-final-verify5`（基于 `hz915/pv2-9-fix5` @ `0c2ab13`），未 push、未动 main、未改产品代码；报告 §18、探针 `s16_dm_paths.py` 的 P2 与 `mutate_fix5.py` 入库；`run-all.sh` 无需改（s16 已在其中，P2 在 s16 内）。

---

*补修⑤终验复核完成于 2026-12-17。验收口径四条全过：探针不回退（s10 38/0、s12 44/0、s13 29/0；s15 18/2 仅余 Z4+J8，s16 7/0 含新增 P2）、`mutate_fix4` 十五条全红（M4a/b/c 三接线钉生效、M3f 仍红）、门禁基线一致（tsc 0 错、`test-pivot-create` 1727/0、e2e 两跑 680/11 同单、无透视 FAIL）、WPS 实开 E1b 产物无确认框且页字段 2026/1/5 + 东区 100 / 总计 100 一致；Z7 / G-4 / Z8 修法抽查通过，仅 Z8 创建弹窗与摘旧预检无回归钉（建议级）。**结论：可并 main。***
