# 计算正确性评估：DeepSeek 心算问题与落地（Ask）

- 日期：2026-12-24 · 分支 hz915/feedback-1218
- 背景：主人问 DeepSeek 做数值计算要不要接 Python（Pyodide）。评估结论：**现在不接 Python**——
  心算问题的根因是模型"直接下结论"，而引擎侧"先算后说"的机件（formula-evaluate 离格求值）已 100% 可用并被 e2e 验证；
  缺的是提示词约束（规则 10）+ 交付自检清单（manual 一行）+ 两个可选小修（scratch 表、formula-write 回执附引擎求值）。
  Python/Pyodide 立项触发条件见文末（包体 +60MB、冷启动慢、WASM 线程限制——等规则 10 落地后仍有心算事故再议）。
- 落地：commit（本提交）——规则 10（zh+en 纯追加）、aiManual 自检一行、toolRunner 两个小修。
- 评估报告原文如下。

---

# SheetPi 助手计算正确性评估（心算 / Python / 提示词 / 自检）

- 分支/工作区：`hz915/feedback-1218` @ worktree `C:/Users/34974/orca/workspaces/sheetpi/sheetpi-pv2`（head `092413af` + 未提交 wake-gate 改动；本评估不依赖未提交部分，除注明外均指已提交代码）
- 日期：2026-12-24。只读评估，未改仓库。
- Owner 四问：①DeepSeek 是不是在心算？②要不要装内置 Python？③还是提示词推它用表格本身当计算器？④助手今天到底验不验证结果？

---

## 0. 结论速览

| 问题 | 结论 | 一句话依据 |
|---|---|---|
| ① 是不是心算 | **部分是**。写公式/任务路径全走引擎；但「直接问数值结论」时没有规则强制引擎算，实测 qwen4 对简单算术确实跳过工具心算（结果对是运气好） | e2e 实测 docs/assistant-model-e2e-report.md:81 |
| ② 要不要 Python | **现在不要**。528 个引擎函数（formulaList.ts）+ 助手 sql-query（sql.js/SQLite WASM）+ 桌面原生 SQL 窗口（Rust 侧真 DuckDB，src-tauri/src/native.rs:3）已覆盖绝大多数计算；缺的是超出函数集的统计/任意变换，先记缺口不动手 | 证据见 §3 |
| ③ 提示词推表格当计算器 | **该做，且成本最低**。append-only 加一条规则（纯新增不破提示词守卫）+ 手册「先算后说」原则，S | scripts/test-ai-prompt-guard.ts:62-71 只查基线中文块是否仍存在，纯新增行直接通过 |
| ④ 今天验不验证 | **有机件、无制度**。读回工具齐全（read-range 能读到引擎算好的值），但提示词没有「给用户数字前必须先算并读回」的要求，交付前自检清单只查图表/版面不查数字，是否自检完全看模型自觉（DeepSeek 高频自检、qwen4 偶发） | aiManual.ts:104-109；e2e report:84 |

**建议组合：a（提示词规则）+ b 的既有能力点名（formula-evaluate 就是 scratch calc，代码零改动）+ 两个可选小修，c（Python）缓议。**

---

## 1. 现状取证：计算到底怎么走的

### 1.1 提示词与手册今天怎么说的

| 出处 | 原文要点 | 与「计算正确性」的关系 |
|---|---|---|
| src/agent.ts:291 规则 2 | 「任务目录覆盖的需求必须用 task……不要用公式逐项算」 | **反方向**：防的是公式铺表格，不是防心算；反而抑制了「多写公式」 |
| src/agent.ts:294 规则 5 | 「task 返回后检查 ok/error/verify」 | 意图是自检，但 toolRunner.ts 全文**没有任何回执带 `verify` 字段**（grep 0 命中）——规则文本与回执现状脱节 |
| src/aiManual.ts:50 | 「需要验证计算时，用 task(formula-evaluate) 让表格引擎算（如 =SUM(E2:E100)），不要自己读整列算」 | 有引擎计算意识，但措辞是**省 token 视角**，不是「禁止心算」的强制 |
| src/aiManual.ts:53 | 「数据类操作用 task(formula-evaluate) 或任务返回的结果核对」 | 唯一的数值核对指引；「从简」语境下模型可跳过 |
| src/aiManual.ts:104-109 交付前自检 | 图表在不在、截图缩放、改图表、版面被裁、行高——**没有一条查数字** | 交付自检制度性缺口：数字错了照样「自检通过」 |

**判定：系统提示词里没有任何「数值必须经引擎、禁止心算直接给结论」的规则；手册有一条弱的核对指引；自检清单不含数字。心算与否完全由模型习惯决定。**

### 1.2 引擎计算通道全清单（助手今天真实可用的「算」）

| 通道 | 实现 | 回执含引擎算好的值？ | file:line |
|---|---|---|---|
| **formula-evaluate**（临时求值） | 首选 Univer `getFormula().executeFormulas` **离格求值，不碰任何单元格**（15s 超时）；引擎不可用时回退临时格（已用区域右下 +5，同撤销组写入→读→清空，恢复 dirty 标记）；引用带格式单元格时补取显示值 | ✅ 返回 `{formula, cell, value, display}`，value/display 都是引擎结果 | toolRunner.ts:1435-1495（离格 ：1476-1492；临时格 ：1448-1474；显示值回补 ：1484-1489） |
| **read-range**（读回） | getCellDatas 的 `v` 原始值；**公式格缓存值缺失时（formula-write 后立刻读）回退 getValues 的计算结果** | ✅ values=引擎已算值，formulas=公式串，display=格式化串；分页预算 6000 字符 | src/cellRead.ts:12-19、:49-53、:117 |
| **sql-query** | sql.js（SQLite WASM）worker 真执行，原始值入表（QA 17/18 修过「读显示值导致 SUM 算不对」） | ✅ 返回聚合结果行；上限 100k 行/2M 格，截断时回执明说不含余下行 | features/taskRunner.ts:126-170（上限 ：138-139；原始值 ：146-148） |
| **summary** | 宿主生成「汇总表」：计数/求和/均值/最大最小全是**宿主设计的 SUMPRODUCT+EXACT/ISNUMBER 公式**（防通配符、文本按 0、防浮点尾），引擎实时重算 | ⚠️ 回执只有结构（sheet/rows/rowKeys/colKeys，toolRunner.ts:871），数值要 read-range 读回；但数字天然是引擎算的 | src/summary.ts:2-5、:228-251 |
| **describe** | 宿主统计选区（非空/均值/中位数等）生成描述统计表 | ⚠️ 回执只有范围（toolRunner.ts:716），数值在表里，读回靠 read-range | toolRunner.ts:708-716 |
| **auto-sum** | 选区每列下方写 `=SUM()`（位置推断与底栏 Σ 同源） | ⚠️ 回执只有 written/cells 位置（App.tsx:3780-3786），数值由引擎算、可读回 | App.tsx:3780-3786；files.ts:711-712 |
| **formula-write** | setFormulas 写入，多格按位置平移相对引用 | ❌ 回执 `{written, formula, range}` **不含计算值**——写完不自读就不知道算出多少 | toolRunner.ts:1496-1509 |
| **pivot-data / pivot-refresh** | 引擎公式依赖 + 宿主重算管线（GETPIVOTDATA 同源语义） | ✅ pivot-data 直接返回重算值；联动已验证（改源后 GETPIVOTDATA 1,950,179→2,000,179） | docs/feedback-1218-report.md:77 |

**结论：只要模型走公式或任务，计算百分百在引擎/SQL/透视管线里，模型只搬运结果。「心算」只会发生在一条缝隙上——模型不写公式、不调任务，直接在回答里给出数字结论（多见于简单算术、百分比、从样本推断总数）。**

### 1.3 实测行为证据（docs/assistant-model-e2e-report.md，双模型 63+8 项）

| 证据 | 内容 | 行号 |
|---|---|---|
| **心算实锤** | 「formula-evaluate：DeepSeek 老实用临时公式工具再清除；**qwen4 简单算术直接心算（结果正确，跳过工具）**」 | :81 |
| 自检习惯 | 「DeepSeek 写入后**高频 read-range/screenshot 核对**；qwen4 **偶发**自检」 | :84 |
| SUMPRODUCT 出处 | 汇总表 3 区域「SUMPRODUCT+EXACT 按区域公式，引用语义正确」——这是 `summary` 任务的**宿主设计公式**（summary.ts:228-251），不是模型即兴发挥，更不是心算 | :18 + src/summary.ts |
| 自我纠错 | qwen4 汇总首次漏 range 失败 → describe_sheet 自纠重试成功；两模型修正质量都高 | :18、:79 |
| 产品 bug | 63 项 × 2 模型 sweep：**0 个需要修代码的问题**（计算正确性在「走任务」路径上已被实测背书） | :85 附近（「产品 bug：0」） |

### 1.4 今天的心算风险面（什么场景会出 owner 说的「错得无法自知的数」）

| 场景 | 现状 | 风险 |
|---|---|---|
| 直接问数值（“这一列合计多少？”） | 模型可选：read-range 读原始行自己加（心算）/ sql-query / formula-evaluate / summary——无规则偏好哪条 | 中：选了 read-range + 心算求和就是纯模型算术；qwen4 已实测会心算 |
| 读回后的再加工（“均值除以总和得百分比”） | 引擎结果拿到后，模型在回答里做二次算术 | 中：一次除法心算，无验证手段 |
| 从样本/元数据推断全表 | describe_sheet 只给 2 个样本（agent.ts:34），规则 1 说「不需要读原始数据」 | 高：拿样本猜全表数字是幻觉，与「不许读整列」的省 token 指引叠加放大 |
| 公式写完就交付 | formula-write 回执无值；不强制读回 | 中：公式引用错（如偏移一行）引擎照算，错的值静静躺在表里 |
| 大数/浮点 | 引擎算（无风险）；模型心算大数（有风险） | 低-中，随模型而异 |

---

## 2. 三个选项的分析

### 2.a 提示词规则（append-only）——推荐，立即做

- **内容**：AGENT_SYSTEM_PROMPT 追加规则 10（中文，agent.ts:298 之后）：「一切数值计算必须让表格引擎算：给用户的每个中间/最终数字，先写公式（formula-evaluate / summary / sql-query）拿到引擎结果再回答；禁止心算、禁止从样本推断全表数值；formula-write 之后用 read-range 读回核对再交付。」英文版 AGENT_SYSTEM_PROMPT_EN（agent.ts:326-338）语义同步。手册第一节（aiManual.ts:49-53 附近）追加同原则一句 + 交付前自检（:104-109）补一条「数字核对」。
- **守卫影响：纯新增 = 零影响**。守卫只断言「基线里已有的中文块现在还能原样找到」（scripts/test-ai-prompt-guard.ts:62-71），不改不删任何旧行就通过，不需要 `--update-baseline`。已在守卫覆盖文件清单里（agent/aiManual/tasks/toolRunner/taskRunner，:8）。
- **副作用**：中文提示词变化会打掉 DeepSeek 前缀缓存一次（命中价 1/50 的缓存需重建，手册基线 ~15.6k 字符，一次性成本可忽略，aiManual.ts:7-8）。
- **工作量：S**（纯文本）。**局限**：规则是软约束——qwen4 连工具描述都写了「不要猜」仍会心算（report:81），规则能把概率大幅压低但不能压到零；这正是需要 b 的能力点名的理由（能力已经存在，点名零成本）。

### 2.b scratch `calc` 任务——**大部分已存在**（formula-evaluate 就是），补两点

- **现状**：模型可发任意 Excel 公式，引擎离格求值返回值/显示值，不碰用户格子、不留撤销步（toolRunner.ts:1476-1492）——「先算后说」的机件已经 100% 可用，且被 e2e 验证过（report:81 DeepSeek「老实使用」）。**不需要新任务。**
- **值得做的两个小补强（可选）**：
  1. **健壮性（S）**：临时格兜底路径的位置是 `min(maxRow, used.endRow+5)`（toolRunner.ts:1443-1446）——若数据贴着表底/表右，clamp 后临时格可能落在已有内容上，清理用 `setValues([[null]])`（:1468）**不保存恢复原格**，存在病态场景的覆盖风险；且兜底路径靠 20×60ms 轮询（:1457）。改成**隐藏工作表上的 scratch 格**（或建临时 doc）可同时消掉这两个边角，代价小。
  2. **formula-write 回执带值（M，可选）**：写完顺手对首格跑一次 executeFormulas 把值附在回执里，模型不用多一轮 read-range 就能自检。代价：每次写公式多一次求值（批量写大区域时只求值首格/抽样格控制成本）；也可只在规则里要求读回，代码零改动。
- **工作量**：S（提示词点名 + 健壮性小修）/ M（回执带值）。**危险等级：无**（evaluate 本就不写用户区）。

### 2.c 内置 Python 环境——**不建议现在做**

| 维度 | Pyodide（WebView WASM） | Tauri sidecar（独立 python.exe） |
|---|---|---|
| 体积 | Pyodide 核心 ~10MB+（numpy/pandas 再各 +10-30MB 按需拉） | 每平台捆绑解释器+依赖 ~50-100MB，安装包显著变大 |
| 启动 | 每会话 1-3s 初始化 | 进程管理、stderr/stdin 协议、Windows 杀进程语义 |
| 安全 | 模型生成代码跑在 WASM 沙箱，风险可控但仍可读页面内存/无限循环占主线程 | **任意本地代码执行**：能碰文件系统/网络，必须有白名单/审批层——等于再造一遍权限模式 |
| 与表格同步 | 快照导入导出（值↔DataFrame），双向都要写序列化层（大表卡顿） | 同样要序列化，还要处理 Tauri IPC 大载荷 |
| 平台差异 | 低 | Windows/macOS/Linux 三套分发与路径 |
| 维护面 | 新增一整条「执行模型代码」的测试面（e2e 现有 71 任务 0 bug 的基线被稀释） | 同上 + 打包 CI 成倍 |

**今天真正的计算底座（不需要 Python 就已在）**：Univer 引擎 528 函数（formulaList.ts，实测计数 528）+ 助手 sql-query（sql.js/SQLite WASM，dataStore.worker.ts:2-3，上限 100k 行）+ 桌面原生 SQL 窗口（**Rust 侧真 DuckDB**，src-tauri/src/native.rs:3）+ 宿主统计（describe/summary）+ page-create 的 JS 沙箱页（任意 JS 数值/可视化，tasks.ts:61）。

**没有 Python 会破什么（诚实清单）**：
1. 超出 528 函数的统计——多元回归、假设检验、分布拟合、时间序列分解；
2. 复杂文本/正则批量变换（部分可由 SQL 字符串函数 + page-create JS 顶）；
3. 需要第三方库的领域计算（地质/金融专用模型等）。
这三类今天会走到「如实说不支持」（规则 6，agent.ts:295）或 page-create 兜底。**它们是长尾**：e2e 双模型 sweep 71 任务零产品 bug，说明主路径（透视/汇总/SQL/公式）无 Python 也算得对。建议把缺口记入能力说明，出现真实用户需求（如「帮我做个线性回归」的反馈）再立项，届时优先评估 Pyodide（沙箱可控）而非 sidecar。

---

## 3. 建议与落地步骤

**推荐组合：a（提示词规则）立即 + b 既有能力点名（零代码）+ 两个可选小修；c 缓议并记录触发条件。**

| 步骤 | 内容 | 工作量 | 验收 |
|---|---|---|---|
| 1 | AGENT_SYSTEM_PROMPT 加规则 10（中英同步）：数值必须引擎算、给用户数字前先 formula-evaluate/summary/sql-query 拿结果、禁止心算与样本推断、formula-write 后 read-range 核对 | S（纯文本） | `pnpm exec tsx scripts/test-ai-prompt-guard.ts` 通过（纯新增不破守卫，scripts/test-ai-prompt-guard.ts:62-71） |
| 2 | aiManual 一节补「先算后说」原则 + 交付前自检清单加「数字核对」一条（先 formula-evaluate 核对关键合计，再交付） | S | 同上守卫通过 |
| 3 | （可选）formula-evaluate 兜底路径改隐藏 scratch 表，消掉临时格覆盖边角与轮询 | S | e2e formula-evaluate 用例照常；构造「数据贴表底」用例验证不再触碰用户格 |
| 4 | （可选）formula-write 回执附首格求值预览 | M | 写公式回执含 value；确认批量写不显著变慢 |
| 5 | 观察 1-2 周真实使用（语音+侧栏），若出现「528 函数+SQL 覆盖不了」的真实请求再启动 Python 立项（届时优先 Pyodide 方案 + 审批层设计） | 0 | 决策记录进 docs |

**与现有模式的对齐**：全部动作都在既有护栏内——任务目录 append-only（tasks.ts 只加不改）、回执/读回体系复用 read-range（cellRead.ts）、确认卡复用 appConfirm、守卫走既有 test-ai-prompt-guard 流程；不新增模型可见工具（公式求值复用 formula-evaluate，不另造 `calc`）。

---

## 附：本评估修正的两个前提认知

1. 「e2e 里 summary 用了 SUMPRODUCT 是不是模型自作主张」——不是。SUMPRODUCT+EXACT 是 `summary` 任务的**宿主设计**（src/summary.ts:2-5、:228-251），引擎计算，e2e 只是如实记录了产出形态（docs/assistant-model-e2e-report.md:18）。
2. 「任务简报里提到的 DuckDB」——DuckDB 在**桌面原生 SQL 窗口**的 Rust 侧（src-tauri/src/native.rs:3）；**助手通道的 sql-query 用的是 sql.js/SQLite WASM**（dataStore.worker.ts:2-3、package.json:29），两者并存，能力评估时别混用。

---

## 2026-12-24 落地状态

- ✅ 规则 10（zh+en，agent.ts 纯追加，守卫基线不动）
- ✅ aiManual 自检一行："交付含数字的结论前，用 task(formula-evaluate) 或 read-range 核对数值——禁止心算直接下结论。"
- ✅ 可选修 1：formula-evaluate 兜底求值改用隐藏 scratch 表 `__sheetpi_calc`（建表即隐藏；不再触碰用户表的临时格，消除数据贴表底时的覆盖边角；scratch 不可用回退旧临时格路径）
- ✅ 可选修 2：formula-write 回执附 `engineEval`（首格公式引擎离格求值，模型写完立即看到引擎算出的值）
- ❌ Python/Pyodide：缓议（触发条件见评估报告 §3）；ECharts 共享运行时：候选（见 待做功能清单）；R/ggplot：不做（主人确认）
