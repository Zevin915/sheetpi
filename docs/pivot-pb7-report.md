# 透视表 PB-7 交付报告：端到端实测与问题回流

> 日期：2026-12-15 ｜ 执行：Orca worker（`task_a091441963e5`，dispatch `ctx_894c193d2d1b`，独立验收者，未写过 PB-0~PB-6 的代码）
> 分支：`hz915/pivot-pb7`（基于 main `a303dce`；未 push、未 bump 版本、未碰 main 与「进度记录」）
> 规划依据：`docs/plan-20261215-pivot.md` §5.5（e2e 新段 + G-B）/ §5.6（风险表）/ §6（PB-7 行）。
> 测试数据全部为脚本自造的通用假数据（SEED=20261215：区域 华北/华东/华南、产品A-D、季度 Q1-Q4、销售额伪随机 120 行），无任何真实业务数据。

## 1. 结论速览

- **e2e 新段全绿**：15.7c4（pivot-create 任务链路另存回读）+ 15.7c5（F3 导入 + 会话新建共存另存）共 39 项检查全过；全量 e2e **422 ok / 11 FAIL**（= 基线 346 + 新段 39 + 相关断言扩充，11 条 FAIL 与既有尾段抖动清单逐条一致，无透视相关失败）。
- **全量门禁不退步**：tsc 0 错；tsx 15 套全绿（数字见 §3）；pytest **89 passed**；vite build 过。
- **真应用（SheetPi dev 构建 + 无头 Chrome）生成 3 份 G-B 产物**，全部过 `checkPivotPackage`；应用内 GETPIVOTDATA 中文标签实测**发现并修复了一个 PB-6 在 main 上的注册时序回归**（§5 问题 1，本轮最重要的发现）。
- **WPS macOS 实测**：见 §6（屏幕锁定无法后台驱动，待主人目验；解锁后可派工按清单补跑自动实测）。
- **目验包**：`pivot-gb-目验包/`（3 份 xlsx + 目验清单.md + 应用内探针结果.json），Excel 双平台 / WPS Windows 格子留待主人。

## 2. e2e 新段（scripts/e2e.py 15.7c4 / 15.7c5）

### 15.7c4 透视任务链路（23 项）

加载 F1 夹具 → `runTask("pivot-create", {rows:[区域], cols:[季度], values:[{销售额,sum}], name:"PivotTablePB7"})` → 断言：

- 回执：`created/sheet(数据透视表)/tableRows 6×6/undoable`；
- 新表静态区：表头两行（求和项:销售额|列标签、行标签|Q1|…|总计）、总计行 622739；
- `pivot-list` 返回新建透视表（origin=session、宿主 数据透视表、源 订单明细!A1:D121、行列字段、值字段标题 求和项:销售额）；
- 另存（无文件系统权限 → 浏览器下载路径）→ 抓 blob → **浏览器内** JSZip 解包：输出含 **2 个** pivotTable 部件（F1 导入 + 新建）与 2 个缓存定义，全部 `refreshOnLoad="1"` + `saveData="0"`、**无 records**、新建部件带紧凑布局属性（`outline="1"`/`outlineData="1"`）；
- **`checkPivotPackage` 整包自检在浏览器内跑（错误清单为空）**；
- 保存后 `pivot-list` 仍返回该表且 origin 转为 imported（会话记录已清、走 A 保真路径）。

### 15.7c5 导入 + 新建共存（16 项）

加载 F3 → 提示条「检测到 1 个数据透视表」→ `runTask("pivot-create", {rows:[产品], values:[{销售额,count}]})` → 自动命名避开导入名（`PivotTable2`）→ 单值无列字段表头（行标签|计数项:销售额）、总计计数 120 → `pivot-list` 两张并存（session + imported）→ 另存 → 解包：2 个 pivotTable（F3 导入部件原样保留：紧凑属性在；新部件带 name）+ 2 个缓存定义全带 `refreshOnLoad="1"`、无 records、`checkPivotPackage` 过 → 保存后两张都转 imported。

### 实现说明（含一处产品代码配合）

- 解包与自检在浏览器内完成：`src/App.tsx` 的 DEV 调试钩子按既有 `xlsxToSnapshot` 模式补了两个惰性导入（`JSZip`、`checkPivotPackage`）。页面级 `import('/@id/jszip')` 依赖 vite 优化器状态（实测 504 过期），不可靠；走模块图的钩子稳定。这是本包唯一的产品代码接线改动（见 §5 问题 3）。
- 新段编号接在 15.7c3 之后、15.7d 之前，夹具复用 `public/test-assets/pivot/F1.xlsx` / `F3.xlsx`（脚本自会提示先生成）。

## 3. 全量门禁数字（最终复跑，本分支）

| 门禁 | 结果 |
|---|---|
| `pnpm exec tsc --noEmit` | 0 错误 |
| `test-pivot-create.ts` | **792 通过 / 0 失败** |
| `test-pivot.ts` | 61 通过 / 0 失败（T1-T12 + P5-P10） |
| `test-pivot-package.ts` | 57 通过 / 0 失败 |
| `test-pivot-getpivotdata.ts` | **49 通过 / 0 失败**（§5 问题 1 修复后复跑仍全绿） |
| `test-chart-wizards.ts` | 167 ok / 0 FAIL |
| `test-regress-assistant.ts` | 264 ok / 0 FAIL |
| `test-batch-ops.ts` | 154 ok / 0 FAIL |
| `test-i18n.ts` / `test-i18n-live.ts` | 22 / 7 通过，0 失败 |
| `test-ai-prompt-guard.ts` | 8 通过 / 0 失败（未动基线） |
| `test-feature-toggles.ts` | 38 通过 / 0 失败 |
| `test-confirm-undo.ts` | 61 passed / 0 failed |
| `test-regressions.ts` | 121 ok / 0 FAIL |
| `test-convert.ts` | 跑完无失败（退出码 0） |
| `test-regress-files-summary.ts` | 112 ok / 0 FAIL |
| pytest（audit-tools/probes，本地自建 `.venv`） | **89 passed**（143.8s） |
| `vite build` | 通过（仅既有 INEFFECTIVE_DYNAMIC_IMPORT 提示） |
| e2e 全量（dev server 5259） | **422 ok / 11 FAIL**（见 §2；11 条 = 既有基线清单：底部求和 pill/万元/亿元、关闭最后一个标签名称稳定、隐藏标记、批量取消隐藏、批量删除确认弹窗、批量删除、隐藏行已展开、定位后留出上下文行、页面写回表格） |

夹具先行：`make-test-xlsx.ts`、`make-big-xlsx.ts`、`make-pivot-fixtures.ts`、`make-pivot-a-check.ts`（新 worktree 首跑）。

## 4. G-B 产物与应用内实测（dev 构建 + 无头 Chrome）

生成方式：无头 Chrome CDP 驱动 dev 页面，`runTask("pivot-create")` 后走「保存 → 浏览器下载」路径抓 blob 落盘（脚本 `make_pb7_artifacts.py`，临时文件未入库）。

| 产物 | 内容 | 整包自检 | 应用内静态区 |
|---|---|---|---|
| `PB7-1-两行两值.xlsx` | 行=区域+产品、列=季度、值=求和+计数 | 过（0 错误） | 19×11 全表逐格核对通过（华北 227427/40 … 总计 622739/120） |
| `PB7-2-页字段.xlsx` | 行=产品、页=季度、值=求和 | 过 | 6×2（产品A-D + 总计 622739）；XML 含 `pageFields`+`axisPage` |
| `PB7-3-导入共存.xlsx` | F3 导入 + 新建（行=区域、值=求和）共存 | 过 | 新表 5×2（华北 227427 … 总计 622739）；输出含 2 套部件 |

应用内 GETPIVOTDATA 中文标签矩阵（修复前/后对照，见 §5 问题 1）：

| 公式（锚点 = 新建表左上角） | 修复前 | 修复后 |
|---|---|---|
| `=GETPIVOTDATA("求和项:销售额",A1,"区域","华东")`（单值布局） | 173548 ✓ | 173548 ✓ |
| `=GETPIVOTDATA("求和项:销售额",A1,"区域","华北","季度","Q1")`（带列项） | 33564 ✓ | 33564 ✓ |
| `=GETPIVOTDATA("求和项:销售额",A1,"区域","华北","产品","产品A","季度","Q1")`（全路径） | 9788 ✓ | 9788 ✓ |
| `=GETPIVOTDATA("求和项:销售额",A1)`（裸总计，单值布局） | **#REF! ✗** | **622739 ✓** |
| `=GETPIVOTDATA("销售额",A1)`（源字段名裸查询） | #REF! ✗ | 622739 ✓ |
| `("求和项:销售额",A1,"区域","华北")`（带列字段只给行项，PB-6 已知怪癖） | 返回标签文本 | 同左（上游怪癖） |
| `("计数项:销售额",A1,"区域","华北","季度","Q1")`（第二值字段） | #REF! | #REF!（上游扫描限制，见 §7） |
| 裸总计，多值+列字段布局（PB7-1） | #REF! | 返回「总计」文本（数据列解析落锚点列，见 §7） |

## 5. 问题回流清单与处置

### 问题 1（应修，已修）：GETPIVOTDATA 中文标签层在 main 上被上游注册覆盖，裸「总计」查询全线 #REF!

- **现象**：任何「不带字段对」的中文 GETPIVOTDATA（`=GETPIVOTDATA("求和项:销售额",A1)`，期望总计）在 main 构建上返回 #REF!；带字段对的查询因匹配路径与标签语言无关仍正常——恰好掩盖了回归。PB-6 交付报告 §3 的冒烟记录（裸总计 → 450 ✓）在 PB-6 分支上成立，合并到 main 后失效。
- **根因**（无头实测钉死）：`registerSheetPiPivotData` 在 `initUniver`（`createUniver` 返回后）立即覆盖注册；而上游 `FormulaController` 在**首个工作簿实例化时才构造**，构造函数里 `_registerFunctions()` 整表重注册（含英文标签版 GETPIVOTDATA），把覆盖盖掉。实测：页内手动 `registerSheetPiPivotData` + 重设公式后裸总计立即返回 622739；复现稳定。
- **修复**（`src/pivot/getpivotdata.ts`，+15 行）：`registerSheetPiPivotData` 注册后把 `service.registerExecutors` 包一层守卫（幂等，`__sheetPiPivotGuard` 标记）：此后任何调用注册了非 SheetPi 版 GETPIVOTDATA（上游整表注册必经此路径），立即替换回 SheetPi 版并清 AST 缓存键。**不依赖任何具体时序假设**。
- **复验**：`test-pivot-getpivotdata.ts` 49/0；无头浏览器矩阵 §4 修复后列全过；tsc 干净。执行器计算逻辑零改动（守卫只动注册通道），非引擎语义变更。

### 问题 2（建议，未动代码）：多值 + 列字段布局的两处 GETPIVOTDATA 边界（上游扫描限制）

1. 第二值字段查询（`"计数项:销售额", A1, "区域","华北","季度","Q1"`）返回 #REF!：上游按「锚点行找值标题列」解析数据列，多值布局的第二值标题在第 3 行而非锚点行，列项（Q1..）又都在数据列左侧，列匹配扫不到。
2. 多值 + 列字段布局的裸总计返回「总计」文本而非数值：值标题在锚点列（A1）时 `findPivotDataColumn` 命中第 0 列，数据列解析落回标签列（Excel 语义应返回 622739）。

两者都在 PB-6 §3 已知怪癖的家族里（上游按格子扫描近似 GETPIVOTDATA，非透视模型查询），单值布局（最常用）修复后全部正确。若要修，建议后续包先和 Excel 真实语义对齐（尤其第二值字段 + 列字段的预期值），不在 PB-7 范围内自行扩展匹配逻辑。

### 问题 3（应修，已修）：e2e 在浏览器内解包/自检缺稳定通道

页面级 `import('/@id/jszip')` 依赖 vite 预构建产物版本，实测返回过期 504，导致 e2e 中止。按既有调试钩子模式在 `src/App.tsx` 的 DEV 块补 `JSZip` 与 `checkPivotPackage` 两个惰性导入（与 `xlsxToSnapshot` 同款写法），e2e 与后续透视探针都受益。生产包无此钩子，无行为影响。

### 未发现阻断问题

保存链路、导入共存、整包自检、`refreshOnLoad`/`saveData`/无 records 约束、静态值与引擎口径、pivot-list/create/refresh 任务回执——e2e 与应用内实测均未发现数据丢失级或阻断级问题。

## 6. WPS macOS 实测矩阵（G-B 门禁）

状态：**待主人目验**（协调者已裁定：屏幕解锁需要主人密码、主人不在机前，WPS macOS 不再由 worker 补跑）。本轮开始执行 WPS 实测时（22:16）`orca computer` 报 `screen_locked`——本机 HID 空闲约 78 分钟，屏幕已自动锁定，无解锁通道。**主人解锁屏幕后，可由协调者派工按 `pivot-gb-目验包/目验清单.md` 的 C1-C10 清单补跑 WPS macOS 自动实测**（产物、期望值、操作步骤均已备好，逐文件「打开哪个文件 → 做什么 → 期望看到什么」）；WPS macOS 与 Excel 双平台、WPS Windows 也可由主人按同一清单一次性目验（30-45 分钟）。

## 7. 已知限制与遗留（PB-7 视角新增；包级既有限制见各包报告）

1. **GETPIVOTDATA 多值布局边界**（§5 问题 2）：第二值字段查询 #REF!、多值布局裸总计返回标签文本。单值布局修复后全对。
2. **修复后的「打补丁公式不重算」**：守卫生效前已算成 #REF! 的公式，其缓存值不会自动重算（无输入变化）；用户重编辑该格即恢复。正常使用（先开表再写公式）不经过这条路径。
3. **e2e 首跑预构建**：新 worktree / 新依赖状态下首跑 e2e 仍会因 sql.js 等依赖预构建触发整页 reload 而中止（既有环境现象），重启 dev server 复跑即可；本包三次全量 e2e（run1 中止于旧实现、run2/run3 完整）均按此处理。
4. **WPS macOS / Excel 双平台 / WPS Windows 目验**：清单与产物就绪（`pivot-gb-目验包/`），见 §6。
5. **临时探针脚本未入库**：`make_pb7_artifacts.py` / `debug_gpt.py` / `trace_gpt.py` / `regcheck*.py` 在 `/tmp/sheetpi-pb7/`（PB-4 遗留同款处理）；如需固化，目验清单 + 应用内探针结果.json 已含全部断言值。

## 8. 给 PB-8 的文档素材要点

- **三句话版本**：SheetPi 能从选区或一句话 AI 指令创建真正的 Excel 数据透视表（紧凑布局、新工作表），存出的 xlsx 在 Excel / WPS 打开就是可刷新、可拖字段、带页字段的真透视表（打开自动刷新）；导入含透视表的文件再编辑保存也不再丢透视表，并支持中文 `=GETPIVOTDATA("求和项:销售额",…)` 取数。
- **数值示例可直接引用目验包**：区域×季度求和 622739、产品A 150684 等（自造数据）；值字段标题「求和项:销售额」「计数项:销售额」；颜色无灰条纹（表头浅蓝）。
- **能力边界（照各包报告汇总）**：放新工作表、单连续区域源、值字段 1-3 个、紧凑布局；不做表格/大纲布局、分组、值显示方式、透视图/切片器；导入透视表应用内刷新返回「不支持重算」（WPS/Excel 里可刷新）；大文件模式转汇总表。
- **GETPIVOTDATA 用户提示**：中文界面用「求和项:销售额」类标题或源字段名；带列字段时请带上列项（如 `"季度","Q1"`）；裸查询（不带字段对）返回总计——多值布局的裸总计建议写明局限。
- **帮助条目落点**：`src/help.ts` 新增「数据透视表」条目 + 守卫基线独立提交（规划 §5.3/§8.5 既定流程）；README/官网素材不在 PB-7 边界内。

## 9. 提交索引

| 提交 | 内容 |
|---|---|
| e2e 新段 | `scripts/e2e.py`：15.7c4 / 15.7c5（39 项检查） |
| 问题 1 修复 | `src/pivot/getpivotdata.ts`：registerExecutors 守卫（注册时序确定性） |
| 问题 3 修复 | `src/App.tsx`：DEV 调试钩子补 JSZip / checkPivotPackage |
| 目验包 | `pivot-gb-目验包/`（清单 + 3 产物 + 探针结果） |
| 本文 | `docs/pivot-pb7-report.md` |
