# 透视表 V 阶段验证结论（PV-1 + PV-2）

> 日期：2026-12-15 ｜ 执行：Orca worker（task_4347b7fbe5f4）
> 分支：`hz915/pivot-v-validate`（PV-1：`277f512` + `df2c712`；规划同步合并 `d975800`，上游 `d41306e`）
> 规划依据：`docs/plan-20261215-pivot.md` §3（V 验证）、§6（PV-1 / PV-2）。
> 所有测试数据为脚本自造的通用假数据（SEED=20261215，120 行 区域×产品×季度×销售额），无任何真实业务数据。

## 1. 夹具与产物（固定目录，绝对路径）

生成器：`scripts/make-pivot-fixtures.ts`（`pnpm exec tsx scripts/make-pivot-fixtures.ts` 可再生全部产物）。
产物目录（gitignore 的生成物，不入库）：

| 文件 | 绝对路径 | 内容 |
|---|---|---|
| F1 | `/Users/hz/orca/workspaces/sheetpi/hogfish/public/test-assets/pivot/F1.xlsx` | 行=区域，值=求和(销售额)，excelize 蓝图样式 |
| F2 | `…/public/test-assets/pivot/F2.xlsx` | 行=产品，页=季度，值=求和(销售额)，excelize 蓝图样式 |
| F3 | `…/public/test-assets/pivot/F3.xlsx` | 行=区域+产品，列=季度，值=求和+计数，**紧凑布局（照 Excel 样本）**，带行列总计 |
| F4 | `…/public/test-assets/pivot/F4.xlsx` | 两张透视表各用一张源表，两个缓存 |
| F1s / F2s / F3s | `…/public/test-assets/pivot/F1s.xlsx` `F2s.xlsx` `F3s.xlsx` | F1-F3 的哨兵版（结果区静态值全写 999999） |
| current/F1-current | `…/public/test-assets/pivot/current/F1-current.xlsx` | F1 过现状链路（`xlsxToSnapshot` → `snapshotToXlsx`，未改任何产品代码） |
| current/F3-current | `…/public/test-assets/pivot/current/F3-current.xlsx` | F3 过现状链路（新紧凑样式） |
| current/F4-current | `…/public/test-assets/pivot/current/F4-current.xlsx` | F4 过现状链路（多缓存缺陷样本） |
| 黄金参照 | `…/hogfish/tests/fixtures/pivot/reference/`（入库） | excelize 生成 3 份 + apache/poi 的 Excel 样本（Apache-2.0），README 记录出处与再生方法 |

（上表 `…` = `/Users/hz/orca/workspaces/sheetpi`，为排版紧凑；实际路径均在其下。）

F3 的 Excel 真实样式（同步规划 `d41306e`）：根 `pivotTableDefinition` 写 `indent="0" outline="1" outlineData="1"`、不写 `compact` / `compactData`（规范默认都是开）；行/列字段 `axis + showAll="0"`，不带 `compact` / `outline`，`items` 全列表 + `<item t="default"/>` 收尾；`dataField` 带 `baseField="0" baseItem="0"`；`location ref="A3:K21" firstHeaderRow="1" firstDataRow="3" firstDataCol="1"`（表头三行）。F1 / F2 / F4 保持 excelize 蓝图原样（`compactData="1"` + 字段 `compact="0" outline="0"`），继续回答「最小集成不成立」的对照。

## 2. 整包接线校验器（PV-1）

`src/pivot/packageCheck.ts`：纯函数 `checkPivotPackage(zip) => string[]`，实现规划 §3.3 的七条不变量（Content_Types Override、sheet rels 引用、pivotTable rels→缓存、cacheId 双向一致、缓存 rId 可解析 + 唯一、saveData/records 配套、worksheetSource 表名与 A1 区域、rId 重复、`pivotTableParts` 元素 ↔ sheet rels 双向）。
驱动脚本：`scripts/test-pivot-package.ts`。结果：**53 通过 / 0 失败**（`pnpm exec tsx scripts/test-pivot-package.ts`），tsc 干净。

- 7 个夹具 + 3 个 current 产物全部通过校验；
- 黄金参照 4 份（excelize 3 份 + POI 的 Excel 样本）无假阳性；
- 8 个负例（缺 Override、悬空缓存 rId、cacheId 对不上、非法表名、非法 A1、saveData=1 无 records、rId 重复、pivotTableParts 悬空 / rels 缺元素条目）全部被抓；
- 现状链路 F4-current 如规划 §1 第 3 条预判地报出第二个缓存的两处断线（workbook rels 解析不到 `rId9`；`cacheId="2"` 在 `<pivotCaches>` 无对应项），且不误伤第一个缓存。
- 位置说明：校验器按规划 §6 放在 `src/pivot/`，是**新增文件、尚无任何产品代码 import 它**；V 阶段「不改产品代码」指不修改既有产品行为，此处未改动任何既有文件。

## 3. 格式检查与 LibreOffice（PV-2 worker 侧）

- xmllint：14 个文件解包后全部 XML / rels 部件 well-formed（0 错误）。
- LibreOffice headless（`/Applications/LibreOffice.app`，`--convert-to xlsx`）：13 个文件全部转换成功、退出码 0；透视部件全部保留（LO 导出会补写 `pivotCacheRecords`，属正常存盘行为）。唯一例外：F4-current 转换后只剩第一张透视表——与 WPS 观察一致，坏缓存的那张丢失。
- LO 对 F3 的再导出**原样保留紧凑布局属性**（`indent="0" outline="1" outlineData="1"`、行字段不带 compact/outline、`location` 三偏移不变）并补 `recordCount="120"` 的 records——可作 C6「真实办公软件如何回写最小集」的部分替代证据。

## 4. 三端开验矩阵（规划 §3.5）

WPS macOS（`/Applications/wpsoffice.app`，orca computer 后台驱动，全程未动用户已开的「工作簿4 / 工作簿5」）：

| 检查 | WPS macOS（worker 已验） | Excel（Windows） | Excel（Mac） | WPS Windows | LibreOffice |
|---|---|---|---|---|---|
| C0 现状另存基线 | **通过**：F1/F3/F4-current 打开不弹修复，透视表完好；**F4-current 第二张透视表静默失效**（§1 第 3 条缺陷现形） | 待主人 | 待主人 | 待主人 | 通过（F4-current 丢第二张，与 WPS 一致） |
| C1 打开不弹修复 | **通过**（F1、F2、F3、F4、F1s、F2s、F3s 及 current 产物全部无修复弹窗、不卡死） | 待主人 | 待主人 | 待主人 | 转换通过 |
| C2 识别为透视表 | **通过**（F1 行标签下拉+透视样式；F2 完整字段窗格：筛选器=季度/行=产品/值=销售额，分析/设计选项卡；F3 下拉+折叠按钮） | 待主人 | 待主人 | 待主人 | — |
| C3 哨兵自动刷新 | **通过**：F1s、F2s、F3s 哨兵全部消失、真实值出现；F3s 在 Excel 真实样式下复验仍成立 | 待主人 | 待主人 | 待主人 | — |
| C4 手动刷新 | 未验（后台无法可靠改格子+点刷新）→ 待主人 | 待主人 | 待主人 | 待主人 | — |
| C5 拖字段 | 未验（拖拽无法后台驱动）→ 待主人 | 待主人 | 待主人 | 待主人 | — |
| C6 另存回传 | 未验（后台点不中「文件」菜单、Cmd+Shift+S 无响应）→ 待主人；**部分替代**：LO 再导出保留紧凑属性（§3） | 待主人 | 待主人 | 待主人 | 部分 |
| C7 紧凑布局如声明 | **通过**（详见 §5） | 待主人 | 待主人 | 待主人 | — |
| C8 页字段占位 | **通过**（F2/F2s：页字段占第 1-2 行，结果区从第 3 行起，无遮挡） | 待主人 | 待主人 | 待主人 | — |
| C9 双透视表 | **通过**：F4 两张都活（622739 / 742739）；F4-current 缺陷现形（见 C0） | 待主人 | 待主人 | 待主人 | 通过 |
| C10 值字段标题 | **部分**：未命名 dataField → 列总计显示「汇总」「2汇总」，列值层占位显示「2」；紧凑单值（F1）不显示「求和项:」标题。切聚合标题是否自动变：未验 | 待主人 | 待主人 | 待主人 | — |

F5（WPS 手工建透视表另存作底本）：未完成——手工建表需 GUI 菜单操作，后台不可达；留给主人目验时顺路产出（见 §7）。

## 5. C7 详细观察（进 PB-3 前必须的结论）

WPS macOS 打开 F3 / F3s（Excel 真实紧凑样式）刷新后的呈现，与「Excel 新建透视表默认样式」的预期一致：

- 两个行字段**并成一列**「行标签」，内层标签（产品A-D）缩进一级，外层标签（华北/华东/华南）顶格；
- **外层字段的小计值落在分组标签那一行**（华北行直接带 33564/6、62977/10、…、224727/40）——即「小计在上方」，与规划 §5.2.3 的预判一致；
- 表头：`列标签`（带筛选下拉）→ `Q1 Q2 Q3 Q4 汇总 2汇总` → 行标签行；列总计两列（对应两个未命名值字段）显示「汇总」「2汇总」，列值层的两个值字段占位显示「2」；
- 行/列总计数值全对（华北 227427/40，华东 173548/41，华南 221764/39，总计 622739/120）；
- 区域标签带展开/折叠按钮，透视表是活的（下拉、按钮、样式齐全）。

给 PB-3 的静态样式结论：按规划 §5.2.3 的草图执行（表头两行版：值标题+列标签／行标签+列项+总计；外层标签行带小计值、加粗；内层标签用左内边距缩进）。WPS 刷新后自己会把角格排成「列标签」、值层占位排成「2」，静态区不必模仿这些怪癖，但「汇总 / 2汇总」这类未命名值字段标题建议由 B-b 显式命名 dataField（`name="求和项:销售额"`）来避免。

## 6. 门禁 G-V 对照（规划 §3.5）

| 门禁条件 | 状态 |
|---|---|
| Excel 至少一个平台 C1、C2、C4、C5 全过 | **待主人目验**（本机无 Excel；worker 侧 WPS macOS 已过 C1/C2，C4/C5 待主人）。未回前 B-b 只启动 PB-0、PB-1（规划既定） |
| WPS 的 C3 必须有结论 | **已结论：WPS macOS 打开即自动刷新**（三份哨兵全消失）。B-b 的静态值双写可按「WPS 会自动重算」的精度写文案 |
| C0 基线单独上报 | WPS macOS：F1/F3-current 通过；**F4-current 不通过**——多缓存第二张透视表静默失效，这是 §1 第 3 条已预判的既有缺陷，归 A 阶段修（PA-2 全量 rId 重映射），不算 A 的回归 |
| 进 PB-3 前必须有 C7 结论 | **已结论**（见 §5），PB-3 可按紧凑布局样式开工 |

## 7. 待主人目验清单（30-45 分钟）

1. Excel（任一平台）：开 F1 → 记下值；改 订单明细 两个金额格子 → 数据 → 全部刷新，值跟着变（C4）；把「区域」拖到列（C5）。再开 F1s 看哨兵是否消失（C3）。每步留意是否弹「修复 / 发现问题」（C1/C2 顺带）。
2. Excel：开 F3 看紧凑布局是否与 Excel 新建透视表一致（C7），顺带看值字段标题文案（C10）。
3. WPS Windows：同样过一遍 F1（C1-C5）与 F3（C7）。
4. （可选，产出 F5 底本）WPS 里手工建一张两个行字段的透视表另存为 `F5-base.xlsx`，脚本随后可改源数据 + 打 `refreshOnLoad` 做成 F5；再做一次 F3 的「另存为」回传，worker 解包做逐元素对照（C6）。
5. Excel/WPS 任一端对 F4-current 复核：第二张透视表是否同样静默失效（C0/C9 的交叉确认）。

## 8. 提交索引

| 提交 | 内容 |
|---|---|
| `277f512` | PV-1：夹具生成器 + 整包接线校验器 + 黄金参照（F3 为表格布局旧定义） |
| `d975800` | 合并规划分支（`d41306e`：新建透视表默认紧凑布局） |
| `df2c712` | PV-1 补：F3/F3s 照 Excel 样本改紧凑布局，重出夹具与 current，53/53 复验 |
| 本文所属提交 | PV-2：LibreOffice / XML / WPS macOS 三项检查结论 + 本结论文档 |

无推送、无版本号变动、未触碰「进度记录」。
