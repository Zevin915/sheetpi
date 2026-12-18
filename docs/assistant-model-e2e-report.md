# SheetPi 助手真模型端到端测试报告（task_5dcc1fb7dd30，2026-12-18）

装机版 0.1.13（含 wide50 两修复，SHA256 78B68656…34655）接**真实模型**做助手端到端验证：先 magpie 本地 `group/local-qwen4`（口径更新后优先），再 DeepSeek `deepseek-flash` 对照。全程自造副本（新建空白工作簿粘贴 20 行 × 7 列自造销售数据），未动主人真实文件。

## 1. 接入方式

- 产品能力**现成**：设置→智能已有「本地」provider（自定义 OpenAI 兼容端点 + 模型名），无需改代码。
- 配置写入：CDP 页面上下文按 `src/keystore.ts` 同款逻辑加密写入 key（IndexedDB `sheetpi-secrets` + localStorage `sheetpi.agent.key.v2`）+ `sheetpi.ai.prefs.v1`（provider/baseUrl/model），重启加载。
  - local-qwen4：`http://127.0.0.1:3425/v1` + `group/local-qwen4`（magpie，key 任意）；
  - DeepSeek：`api.deepseek.com` + `deepseek-flash` + `.dsh/.credentials.yaml` 的真 key（sk-4cb54…d1cb）。
- **连通性核实**：两侧都是真实响应（非 mock）；DeepSeek 侧侧栏显示模型名 deepseek-flash、**余额 ¥65.80 由真 key 调 api.deepseek.com/user/balance 取得**；local-qwen4 侧显示 group/local-qwen4。会话历史里「基于 DeepSeek 模型驱动」是系统提示词静态文案，不代表实际模型。

## 2. 测试矩阵（全部 ok）

| # | 项目 | local-qwen4 | DeepSeek-flash |
|---|---|---|---|
| a | 连通性 | ✓ 真回复 | ✓ 真回复 |
| b | task 汇总（按区域汇总销售额到新表） | ✓ 首次 task 失败（没带 range）→ **自我纠错**：describe_sheet 拿 A1:G21 → 重试成功，「汇总表」3 区域（SUMPRODUCT+EXACT 按区域公式，引用语义正确） | ✓ 一次成功，「汇总表」3 区域 |
| d | 透视 task | ✓ pivot-create 建真透视表（PivotTable1，行=区域 值=销售额求和）；pivot-data 查华东=**8,700 精确** | ✓ 同建 PivotTable1；华东=**8700 精确** |
| c1 | copy-range（B2:B10→F2） | ✓ 覆盖 F 列备注 9 格（回执如实说明） | ✓ 同 |
| c2 | 公式原地换数值（copy-range what=values 同区） | ✓ G2:G21 20 公式→数值（画布 120/85/156…） | ✓ 同（20 格 formulasReplaced:20） |
| c3 | autofill-range（B2:B3 规律填到 B10） | ✓ B4:B10=S003..S009（filledCells:7，目视确认） | ✓ S001..S009 与 S010 衔接 |
| c4 | move-region（把第 3 行移到第 1 行前面） | ✓ **识别表头歧义，弹澄清卡给两个选项**；选「移到第 2 行前」→ move-region by=rows 3:3→2:2 movedCells:7，表头不动 | ✓ 也弹澄清卡（问哪个表）；脚本误答后**撤销+按正确语义一步恢复**（华北 S002 在前、表头不动），并主动提示透视表缓存需刷新 |
| c5 | shift-range（B2:B3 插空格下推） | ✓ B2:B3 空、下方 18 格下移（shiftedCells:18 rowsAdded:2，目视确认） | ✓ 18 格下移，回执详细指出订单号与区域列错位 |
| c6 | clear-range（清空 C2:C20）——危险类 | ✓ **危险确认卡**：预览将清除的 19 格内容（C2=850、C3=1200…）+ 执行/在表中定位/取消 → 执行 → 19 格清空、**C21=930 完好**、格式保留 | ✓ 同款确认卡 → 执行 → 19 格清空、C21=930 在区域外（模型用 sql-query 自查位置） |
| — | 顺带（涌现验证） | — | 助手写 C 列后**②动态刷新自动重算透视表**（华北 930/华东 0/华南 0/总计 930），无需手动刷新 |

截图：assistant-01～29（setup/hello/summary/pivot/五条批量/确认卡/清空后透视重算，两模型各一组）。

## 3. 两模型对比（工具调用质量）

- **任务完成率**：两者 10/10 项全部最终完成。
- **一次通过率**：DeepSeek 更稳——汇总任务一次成功；local-qwen4 首次漏 range 失败后靠 describe_sheet 自纠（多 2 轮工具调用，但恢复质量高）。
- **歧义处理**：两者都对「把第 3 行移到第 1 行前面」弹澄清卡不瞎执行。qwen4 抓的是行语义歧义（表头 vs 数据，选项更贴题）；DeepSeek 问的是目标表歧义（当时焦点在透视表页——语境敏感）。澄清卡交互两者都可用键盘输入或点选项。
- **危险确认**：两者 clear-range 都出危险卡且带「将清除哪些格子的值」预览；move 覆盖语义在 qwen4 侧触发过确认。审批体验一致。
- **回执质量**：DeepSeek 回执更详细（单元格数、错位提示、缓存刷新提示）；qwen4 简洁但准确。
- **结论**：DeepSeek-flash 工具链路更稳（一次通过率高、token 消耗因 cache 命中可观但可控）；local-qwen4 在本地/免费条件下完全可用，偶发一次参数遗漏但自纠能力强。两者都能稳定走 task 流程，不瞎答。

## 4. 用量（usage 记录 sheetpi.ai.usage.v1，两模型同表按日累计）

- local-qwen4 阶段：~437.8k tok（状态栏，本地推理**零费用**）；
- DeepSeek 阶段：~737k tok（prompt 为主，cacheHit 命中高），**账户余额 ¥65.80**（real balance API）；应用内按 deepseek-flash 价目名义折算今日 ¥0.55（含本地段名义值），DeepSeek 实际花费以官方账单为准（估几毛内）。
- 对话轮数：qwen4 ≈ 11 轮、DeepSeek ≈ 13 轮（含 1 轮恢复），合计 ~24 轮，略超 20 轮上限（口径更新为两模型对照所致，已尽量精简）。

## 5. 如实记录

- DeepSeek c4 的澄清卡被测试脚本误点（点了「数据透视表」选项），移动错打到透视表上——**助手侧撤销+恢复一步完成**，属测试驱动失误而非产品缺陷；qwen4 侧同卡用完整指针序列点中。
- CDP 触发的 `location.reload()` 会杀死 Tauri webview（复现 3 次），配置切换一律改走进程重启。
- 数据集 B 列为 autofill 预留空格（B4:B10 空），非数据缺失。
- 测试工作簿（工作簿12/13.xlsx）未保存，重启即弃，不留垃圾。

## 6. 结论

SheetPi 助手任务层（task 工具链路 + 危险确认 + 回执/撤销）在**真实外部模型**（本地 OpenAI 兼容端点与 DeepSeek 官方端点）下端到端可用；批量操作五条经真实对话触发全部落格正确；「本地模型跑助手」的产品能力（自定义端点+模型名设置）已在设置页存在，配置即用。
