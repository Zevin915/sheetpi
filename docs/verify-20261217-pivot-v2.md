# 透视 v2 全量独立验收（verify-20261217-pivot-v2）

> 验收对象：`hz915/pv2-9` @ `376607c`（四分支集成终态；验收分支 `hz915/pv2-accept` 从同一提交开出）。
> 验收者：没写过这些代码的独立 worker；**只读验收 + 探针，未改产品代码**；不 push、不动 main。
> 蓝本：`docs/plan-20261216-pivot-interactive.md`；交付报告：`docs/pv2-report.md`。
> 数据全部是脚本自造的通用假数据（12 行 × 6 列：季度 / 区域 / 产品 / 销售额 / 数量 / 日期），期望值由 Python 手算的独立 oracle 给出，
> 保存产物用 ElementTree + openpyxl 另起一套解析判读——不认产品解析器 / 自检器的结论。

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

## 10. 补修②：日期列规范化（方案乙，分支 `hz915/pv2-9-fix2`，基于 pv2-9-fix @0e14f11，2026-12-17）

按终验 §10.4 的裁定走方案乙：同一个日期格在面板/保存/解析三条链路各说各话是 R1/R2/N-1 的
共同根因，定死一套规范形——**写出 `<d v="ISO T00:00:00"/>` + cacheField numFmtId=14**
（Excel 日期语义，WPS 重建日期层级同认），**内部匹配键 = ISO 日期（日粒度）**，任何链路的
标签先归一到日期部件再比。

### 10.1 实现（提交 `d87ac75`，一份提交含全部六文件）

| 链路 | 改动 |
|---|---|
| 写出（保存写回） | `xml.ts`：`scanColumn` 日期列写 `<d>` 规范 ISO + Excel 同款形状（containsNonDate/containsDate/containsString 全 0 + minDate/maxDate）；cacheField numFmtId=14；records 按 `<d>` 共享项下标写 `<x>`；混合列（有转不了的值）回退普通扫描；`PivotWriteOptions.dateCols` 由调用方标注。`pivotStore.ts`：`typedSnapshotGrid` 扩到「快照 styles 判日期列」（≥80% 非空数值格带日期格式，与 typed 读源同阈值；分组日期列并入）并回传列号，attach 与摘旧预检同传 |
| 面板/匹配（compute） | `compute.ts`：页字段过滤 `rowMatchesSelection`、差异档行基准（levelKeyMaps）、列基准三处匹配走 `pivotLabelMatchesItem`——读回的 ISO 选中/基准对显示文本与序列数格都成立（R1b/R1c/R1d 的解）；`pivotStore.ts` 的选中项清洗 `sanitizeStalePageSelections` 同走日期部件互认（ISO 选中项不再被误清洗） |
| 解析（读回） | `parse.ts`：`<d v>` 剥 `T00:00:00` 成规范 ISO；**legacy `<n v>` + numFmtId 14..22（内置日期格式）按序列数换算 ISO**（旧版 SheetPi/WPS 另存形状兼容）；numFmtId 入模型。页字段下拉选项、选中项解析（resolvePageFieldSelection）、差异档基准项（cacheFieldItems）三条读回链路拿到同一套标签（R1a 的解） |
| 纯函数（model.ts） | `dateLabelCandidates`：YYYY-M-D / YYYY-M、**M/D/YYYY ↔ D/M/YYYY 歧义双候选**（两位都 ≤12 时两种读法都认）、M月D日（无年）、尾部时间剥离（空格/T + hh:mm[:ss]）；`sameDateParts`（月日相等 + 年相等或任一侧无年）；`canonicalDateLabel`（写出归一，月日在前的歧义格式**不猜**、返回 null）；`pivotLabelMatchesItem` 改按部件互认（序列数双向）；sharedItems 模型加 `isDate/containsDate/containsNonDate/minDate/maxDate`，kind 扩 `"d"`；`pivotSharedItemText` 对 d 剥尾巴 |

面板侧候选标签**不改**：下拉照旧显示源格式文本（s10 E1 六种格式的页值格断言依赖这一点），
规范化只发生在匹配与写出的键上。无格式信息的快照（老测试/无样式源）保持 `<n>` 序列数共享项，
写出器的日期桥照样对认——R2 的保底路径，行为不回退。

### 10.2 Y3 假牙换真牙（终验 G-2）

`testPv2Y3RespecAreaFingerprint` 增补 `computeRefreshedPivot` 真链路断言：respeced def（无选中、
无 imported）重算后**必须带整区指纹**（`keepArea` 含 `def.respeced === true` 的直接证据），
对照组断言普通 def 不带。变异核对（git archive 副本）：keepArea 去掉 `def.respeced === true`
→ 该两条当场红（1612 基线断言不受影响，变异只红新牙）。

### 10.3 门禁终态（全部实测）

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

### 10.4 验收探针复跑（探针未改动一字，随分支入库 audit-tools/probes/pv2-accept/）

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

### 10.5 WPS macOS 实开抽验（restore_window 经授权；两件自造产物，截图在 temp/verify-pv2/shots/）

产物即 s10 E1/E3 的保存产物（`<d>` + numFmtId=14 形状），拷为 `temp/verify-pv2/wps-fix2/` 下
`f2-date-page-ditems.xlsx` / `f2-date-diff-ditems.xlsx`，`open -a wpsoffice` 打开（refreshOnLoad=1，
打开即刷新）：

| 产物 | 结果 |
|---|---|
| `f2-date-page-ditems.xlsx` | ✅ **页字段选中保持**：页行「日期 / 2026/1/5」，点 B1 公式栏读数 `2026/1/5`（状态栏序列数 46027）；静态区 东区 120 / 总计 120（= 保存时筛选态，未回退「全部」/1515）。无修复弹窗，**「替换目标单元格内容」确认框没有再出现**（R1c 修复后 location 不再偏小）。WPS 识别为真透视表（字段面板：筛选器=日期、行=区域、值=求和项:销售额；分析/设计页签激活）。截图 `fix2-wps-page-keep-pivot.png` / `fix2-wps-page-keep-B1.png` |
| `f2-date-diff-ditems.xlsx` | ✅ **差异列有值**：日期行按日期渲染（2026/1/5 … 2026/6/28），差异列 0 / −75 / 110 / −40 / −75 / 190 / −25 / 40 / −100 / 85 / 10 / −45——与 s10 E3 的 openpyxl oracle **逐格一致**，不再整列 #N/A。无修复弹窗。截图 `fix2-wps-diff-values.png` |

§9.4-1（N-1）与 §10.7-2（替换确认框）两条建议级发现随本轮一并收口。

### 10.6 给终验的核对点清单（终验 worker 用 s10/s11/s2/s9 复核）

1. **门禁**：tsc 0；`test-pivot-create` 1668/0（比 §9.1 的 1612 多 56 条，全在 Y2-A/Y3/testPv2DateNormalize）；
   其余套件数字照 §10.3；e2e 两跑 680 ok / 11 FAIL 且 FAIL 清单 md5 一致、无透视段失败。
2. **s10 应 38/0**（比验收基线 34/9 少的 5 条 = R2 丢弃路径的 toast 兜底断言，定义写出后不触发）；
   **s11 应 15/0**；s2 26/0；s9 16/1（唯一 FAIL = J1 建议级，预期保持）。
   s7b 的「(d) 失败后表未被改动」FAIL 属探针旧前提（§9.2 说明一），预期保持。
3. **写侧日期形状**：`test-pivot-create.ts` 搜 `Y2 页字段（日期列）`——`<d v="2026-01-05T00:00:00"/>`、
   `numFmtId="14"`、containsDate 形状、@item 指对；`Y2 页字段（序列数保底）` 是无样式快照的
   `<n>` 保底腿。变异验证任选 §10.3 五条。
4. **读侧归一**：parse 对 `<d>` 剥 `T00:00:00`、legacy `<n>` + numFmtId 14..22 按序列数换 ISO、
   numFmtId=0 数值列不动（`testPv2DateNormalize` D/E 段）。
5. **WPS 抽验**：照 §10.5 重开两件（temp/verify-pv2/wps-fix2/）；注意它们是探针产物副本，
   磁盘即 `<d>` 形状。页字段选中应保持 2026/1/5（总计 120），差异列应有值（oracle 同 §10.5 表）。
6. 分支 `hz915/pv2-9-fix2` 单提交 `d87ac75`（+探针与截图入库提交）；未 push、未动 main、未跑真实 LLM。

*补修②完成于 2026-12-17。R1/R2/N-1（含 §10.7-2 确认框）全部收口：s10 38/0、s11 15/0、WPS 两件实开选中保持/差异列有值；门禁全绿、e2e 基线一致；建议级 J1/J2 与数值分组桶边界维持挂账。*

---

## 11. 补修③：终验回归 Z1（镜像日期串线）/ Z3（日期时间截断）/ Z2（非日期列日期化）（分支 `hz915/pv2-9-fix3`，基于 pv2-9-fix2 @`30c660c`，2026-12-17）

> 编号说明：本分支的报告以补修②为 §10，本节顺延为 §11；在终验分支 `hz915/pv2-final-verify2`
> 的编号（§10 复验 / §11 补修② / §12 终验）里，本节对应「§13 补修③」。§12.6 的口径逐条落地，§12.4
> 的 Z1/Z3/Z2 全部收口（s12 44/0、s13 29/0 全绿，WPS 三件实开对照 §12.5 表的后三件）。

### 11.0 结论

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

### 11.1 实现（六文件；对照终验 §12.6 逐条）

| §12.6 口径 | 落地 |
|---|---|
| 1. 行匹配谓词回精确相等 | `pivotLabelMatchesItem` 精确相等优先不变；两边同源同格式时桥不再触发（单解下镜像标签解析出不同日期，天然不等）。差异档基准 `m.has(baseItem)` 精确命中优先保持，桥只在错配时走 |
| 2. 读回 ISO 按「行的真实日期值」筛、歧义只认唯一候选 | 歧义 `a/b/yyyy` 不再给双候选：按列口径 `order`（`"md"` 缺省 / `"dm"` 显式）给**唯一解**；compute 对无格式信息的文本列按整列定口径（`columnDateOrder`：同列出现「第一位 >12」→ dm、「第二位 >12」→ md，扫前 40 行）；写出侧按**列格式**定口径（`snapshotDateCols` 读快照 styles，裸格式串首个日期部件字母 d→dm / m→md / y→无歧义）经 `PivotWriteOptions.dateOrders` 传给写出器——d/m/yyyy 列的选中标签不再取镜像 |
| 3. 写出侧按真实值解析、`<d>` 保时刻 | `excelSerialToIsoStamp`：整数序列数 → `YYYY-MM-DD`，带小数 → `YYYY-MM-DDThh:mm:ss`（秒级取整抗浮点噪声，0.583333 → 14:00:00）；typed 快照网格的日期列数值格换时间戳（不再按日截断）；`sharedItemsXml` 的 `<d>` 与 min/max 只对纯日期补 `T00:00:00`；`canonicalDateLabel` 认带任意时刻尾巴的 ISO（零点尾巴仍剥成纯日期）；parse 的 legacy 带小数序列数换算同样保时刻 |
| 4. 桥只在日期列启用 | 写出器（`itemTextMatches`）：`sharedItems.isDate` 的列全桥 + 列口径；非日期列**只有一侧是规范形**（`isCanonicalDateKey`：纯数字 / ISO 日期时间 / 年在前）才开桥（`46027` ↔ `2026-01-05` 的 Y2 保底路径在）；`1.5` / `3-4` 这类双歧义显示文本不开桥。compute 侧无列格式上下文，靠单解 + 形状自然约束（两个歧义显示标签单解后各是各的日期） |
| 5. 补反向回归钉 | 产品套件 +34 断言（§11.2），s11 两行改口径（§11.2-2）；变异核对：把歧义分支临时改回双候选，套件 12 FAIL（含「镜像过滤总计 470 应 220」的 Z1 复现钉），还原后 1702/0 |
| Z4（本轮不做） | 月份名 / 两位年候选集未收（s12 的 INFO 行原样保留）；此类格式仍走「不支持」路径：读回对不上 → 筛选后无行；写出对不上 → 抛「不在共享项里」定义丢弃（toast 带原因） |

改动文件：`src/pivot/model.ts`（日期语义核心）、`src/pivot/compute.ts`（页字段过滤 + 差异档行/列基准按列口径）、
`src/pivot/pivotStore.ts`（快照日期列判定回传读序、typed 网格保时刻、attach 传 `dateOrders`、选中清洗按列口径）、
`src/pivot/xml.ts`（写出器形状门 + 列口径 + `<d>`/min/max 条件尾巴 + `dateOrders` 选项）、`src/pivot/parse.ts`
（legacy 序列数换算保时刻）、`scripts/test-pivot-create.ts`（+34 钉）。

### 11.2 套件期望修正清单（把「双候选」钉成期望的用例，受 §12.4-④ 自认的 s11 矩阵误导——逐条列出与原因）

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

### 11.3 门禁终态（全部实测）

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

### 11.4 验收探针复跑（`run-all.sh` 全量，`SHEETPI_URL=http://127.0.0.1:5198/`，探针随终验分支入库、s11/s13 按 §11.2 调整）

| 探针 | 结果 | 与基线对照 |
|---|---|---|
| probe-a（字段空间） | 3201 通过 / 0 失败 | 同基线 |
| probe-b（独立判读） | 685 通过 / 4 失败 | 4 FAIL = J1×2 + J2×2，挂账不变 |
| **s10（复验主探针）** | **38 ok / 0 FAIL** | **保持**——R1/R2 六种显示格式全链路不回退 |
| **s11（日期桥矩阵）** | **15 通过 / 0 失败** | 条数不变，两行按新口径（§11.2-2） |
| **s12（Z 系纯函数）** | **44 ok / 0 FAIL** | **全绿**（本轮验收主探针之一） |
| **s13（Z 系浏览器端到端）** | **29 ok / 0 FAIL** | **全绿**（本轮验收主探针之一；exp3 一处期望修正见 §11.2-3） |
| s2 面板改档 | 26 ok / 0 FAIL | 保持 |
| s7 多导入表 | 20 ok / 0 FAIL | 保持 |
| s7b 导入两次 | 25 ok / 1 FAIL | 与基线同单（Y1 修好后必然 FAIL 的互斥前提断言） |
| s9 对抗杂项 | 16 ok / 1 FAIL | 与基线同单（J1 挂账项） |
| s1/s3/s4/s5/s6/s6a/s8/s9b/s0 | 13/18/31/25/8/10/21/4/2 全 0 FAIL | 同基线 |

### 11.5 WPS macOS 实开抽验（restore_window 经授权；三件 fix3 产物实开，截图入库 `docs/verify-20261217-pivot-v2-assets/`）

产物 = 修复后 s13 重新生成的同类产物（`temp/verify-pv2/out/browser/`，与终验 §12.5 表后三件的 fix2 产物同源同数据），
`open -g -a wpsoffice` 实开 + `refreshOnLoad` 打开即刷新，`orca computer` 对工作表标签 restore_window 点击
（refreshOnLoad 未弹确认框，无需 §9.3 的浮动弹窗流程）：

| 文件（fix3 产物） | fix2 产物预期（§12.5，当时判「不收口」的依据） | **fix3 实开实测** |
|---|---|---|
| `s13-mirror-page.xlsx`（z3-c 同源：SheetPi 里选 5/1/2026） | 页字段显示 2026/1/5、东区 120 / 西区 100 / 总计 220（与画布对不上，两边都不是用户要的 250） | **页字段 = 2026/5/1、东区 200 / 西区 50 / 总计 250**——与 SheetPi 画布一致，= 用户选的 5 月 1 日（截图 `fix3-wps-mirror-page.png`；字段面板 筛选器=日期 / 行=区域 / 值=求和项:销售额，分析/设计页签在） |
| `s13-datetime-page.xlsx`（z3-d 同源：三个时刻） | 页字段项只剩两个日期（无时刻） | **页字段 = 2026/1/5 10:30（时刻在）、东区 120 / 西区 100 / 总计 220**；文件 `<d>` 三值 `2026-01-05T10:30:00 / 14:00:00 / 2026-01-06T09:00:00`（截图 `fix3-wps-datetime-page.png`） |
| `s13-datetime-rows.xlsx`（z3-e 同源：时刻做行字段，静态区 5 行） | 刷新后三行并成两行（2026/1/5 220+200、2026/1/6 50），`location` 只到第 4 行 | **三个时刻各一行：10:30 → 220、14:00 → 200、9:00 → 50，总计 470；`location ref="A1:B5"` 覆盖静态区**（截图 `fix3-wps-datetime-rows.png`） |

差异档产物 `s13-mirror-diff.xlsx` 随 P2/D1 链路在 s13 内核对（baseItem=1 → 2026-05-01），未再实开
（§11.5 的三件已覆盖 Z1 页字段 / Z3 页字段 / Z3 行字段三个面）。

### 11.6 仓库卫生（W-2 落地）

- `.gitignore` 补 `temp/verify-pv2/`（fix2 漏了那行导致二进制入库）。
- 已入库的 5 个二进制（3 张 PNG + 2 个 xlsx，约 1.0 MB，`temp/verify-pv2/shots/` 与 `temp/verify-pv2/wps-fix2/`）
  `git rm --cached` 移出跟踪，**内容留盘**；报告 §10.5 / §10.6 对它们的引用按磁盘路径继续有效。
- 本轮的 WPS 截图按 W-2 建议改放 `docs/verify-20261217-pivot-v2-assets/`（入库）。

### 11.7 给终验的核对点

1. **s12 44/0、s13 29/0、s10 38/0、s11 15/0**（§11.4 表）——s11/s13 与终验版的差异只有 §11.2-2/3 两处，
   逐行说明已写进文件内注释与本节；如终验方对 exp3 口径（§11.2-3）不认可，请退回并注明期望行为。
2. e2e 680 ok / 11 FAIL，失败清单与基线 11 条逐条相同。
3. `test-pivot-create` 1702/0：+34 钉的明细见 §11.2-1；变异核对一条（双候选回退 → 12 FAIL）可在
   `src/pivot/model.ts` 的 `dateLabelCandidates` 歧义分支上复做。
4. WPS 三件实开结论与截图（§11.5）；文件都在 `temp/verify-pv2/out/browser/`（不入库，本地重生成即可）。
5. 挂账不变：J1 / J2（probe-b 685/4）、数值分组桶边界、WPS 行序差异、**Z4**（月份名 / 两位年候选集——
   s12 的 INFO 行仍在，此类格式走「不支持」路径并带原因）。
6. 本轮未 push、未动 main、未跑真实 LLM；探针跑法沿用 §12.5 的注意事项（先预热、跑时别起第二个 vite）。

*补修③完成于 2026-12-17。Z1 / Z3 / Z2 按 §12.6 口径收口：行匹配精确相等优先、歧义标签按列口径单解、
读回 ISO 按行的真实日期值筛、`<d>` 保时刻、桥只对日期列/规范形开放；产品套件与 s11 里被 s11 矩阵误导钉下的
双候选期望已逐条改正并在 §11.2 说明；s12 / s13 全绿、s10 / s2 / s9 保持、门禁与 e2e 同基线；WPS 三件实开
页字段选中 / 筛选总数 / 时刻行数全部对上。*
