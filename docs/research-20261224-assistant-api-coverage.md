# 助手可操作面全量盘点（设置 + 菜单功能 × 助手可达性）

- 日期：2026-12-24 · 分支 hz915/feedback-1218
- 背景：主人要求全量盘点——设置与菜单里的功能，哪些助手已经能操作、哪些还不行；**两项明确不做**：API Key 手动管理、退出应用（安全/产品红线）。
- 配套：已落地的 voice_settings / memory 工具见 docs/plan-20261224-voice-ux.md；铺开优先级**待主人定**，第一批候选 = voice_settings 扩参 / appearance / reply / find-replace / companion+autosave（见文末拍板）。

---

# SheetPi 设置项 × 助手可操作面 全量盘点（含菜单栏/工具栏功能）

- 分支/工作区：`hz915/feedback-1218` @ worktree `C:/Users/34974/orca/workspaces/sheetpi/sheetpi-pv2`
- 基线 head：`092413af`（voice UX 包）
- **wake-gate 批次状态：未提交**（无对应 commit）。全部为工作区改动：`agent.ts / AgentSidebar.tsx / AiSettings.tsx / App.tsx / aiPrefs.ts / aiManual.ts / voiceGateway.ts / i18n×2` 已修改，`src/memoryTool.ts` 为未跟踪新文件。下文标注「未提交」。
- 盘点日期：2026-12-24。纯只读评估，未改动仓库。
- 助手管线说明：语音与侧栏共用同一管线（`AgentSidebar.tsx`），下文「助手」同时覆盖两者。
- 任务数核实：`TASKS` 实际 **71** 个（tasks.ts:20-101；题面写 ~69，以代码为准）。

---

## 1. 模型可见的助手工具面（现状）

白名单机制：模型只能调 `AGENT_TOOLS` 里声明过的名字，其它一律拒绝执行（`src/agent.ts:164` `AGENT_TOOL_NAMES`、`src/agent.ts:167` `isAgentToolName`、执行点拒绝 `src/AgentSidebar.tsx:1947-1955`）。旧原子工具名（`AGENT_DESTRUCTIVE`，`src/agent.ts:19`）不在白名单内，同样被拒；执行层域工具（`sheet_op / view_op / file_op / data_op…`）只能由 `runTask` 间接调用，模型不可直达。

### 1.1 AGENT_TOOLS 全表（`src/agent.ts:21-162`，共 10 个）

| 工具 | 声明处 | 动作 | 确认行为 |
|---|---|---|---|
| get_context | agent.ts:25 | 读工作簿/活动表/选区/各表摘要 | 只读不确认（AgentSidebar.tsx:1333） |
| describe_sheet | agent.ts:33 | 单表字段/表头/已用范围，分页读宽表 | 只读不确认 |
| task | agent.ts:49 | **唯一修改入口**，`task` 参数枚举全部 71 个任务 id（agent.ts:54）；分派 AgentSidebar.tsx:1999-2032 → runTask | 按 `taskRisk`（tasks.ts:516-527，参数可升级 danger）；ask 模式拒绝写（:1956-1962），approve 全确认（:1348），auto 仅 danger 确认（:1349） |
| ask_user | agent.ts:64 | 向用户提问 2–4 选项 | 不确认；语音下说序号即选（AgentSidebar.tsx:894） |
| skill_op | agent.ts:79 | create/list/enable/disable 技能（执行 AgentSidebar.tsx:1977-1998；create 默认 disabled） | list 不确认；create/enable/disable 按写处理（AgentSidebar.tsx:1335） |
| capture_page | agent.ts:96 | 截当前 HTML 页面 | 只读不确认 |
| read_page_image | agent.ts:104 | 读页面里的图片 | 只读不确认 |
| **voice_settings** | agent.ts:112 **（未提交）** | get / set `realtimeRequireWake`、`wakeWord`；get 另返回只读 `realtimeListening / voiceMode / provider`（AgentSidebar.tsx:2034-2058）；set 走 `voiceSettingsPatch`（memoryTool.ts:43-52） | 归类为写（isWriteCall 默认 true，AgentSidebar.tsx:1332-1342）：approve 弹卡，auto 静默生效 |
| **memory** | agent.ts:128 **（未提交）** | list / add / remove `customInstructions`（每行一条、≤500 字、下一轮生效；memoryTool.ts:12-37） | remove 无论模式都自带确认卡（AgentSidebar.tsx:2079-2080）；add 同 voice_settings |
| screenshot | agent.ts:144 | 截表格视口/单图，带 zoom/fit | 只读不确认 |

### 1.2 助手「可读但不可写」的设置（每轮注入）

- `prefsPrompt`（aiPrefs.ts:231-242）：language / replyStyle / contextScope / allowWholeSheet / showToolCalls → 手册「八、用户偏好」（aiManual.ts:95-96）。
- `[环境]` 行（AgentSidebar.tsx:1817）：权限模式（perm）、allowWholeSheet（whole）、偏好串（:1806）。
- 手册「七、设置项」明说「用户可改，你不需要操作」（aiManual.ts:89-93）——wake-gate 批次为 voice_settings/memory 开了两个例外（aiManual.ts:93）。

---

## 2. 设置面全景（逐字段）

### 2.1 AiPrefs（`src/aiPrefs.ts:15-84`；默认值 ：107-143）

| # | 字段 | 行号 | 默认 | 设置 UI（行号） | 助手可读 | 助手可写 | 判定 |
|---|---|---|---|---|---|---|---|
| 1 | `__v` | :17 | 5 | 无（迁移版本号） | — | — | 非设置 |
| 2 | `enabled` | :18-19 | true | **无 UI、无消费者**（遗赠，被 feature 键 `ai` 取代） | 否 | 否 | 死字段 |
| 3 | `provider` | :21 | deepseek | AiSettings.tsx:101-109 | voice_settings get 返回 kind（未提交） | **否** | 敏感/永不 |
| 4 | `model` | :22 | deepseek-flash | AiSettings.tsx:110-120（flash/v4-pro） | 否 | **否** | 敏感/永不 |
| 5 | `localBaseUrl` | :24 | http://127.0.0.1:8901/v1 | AiSettings.tsx:123-129 | 否 | **否** | 敏感/永不 |
| 6 | `localModel` | :25-26 | local/qwen4 | AiSettings.tsx:130-136 | 否 | **否** | 敏感/永不 |
| 7 | `localVision` | :27-28 | true | AiSettings.tsx:137-143 | 否 | **否** | 敏感 |
| 8 | `permissionMode` | :29-30 | auto | AiSettings.tsx:174-183（ask/approve/auto） | **是**（[环境] perm） | **否，永不** | 敏感/永不（不得自提权限） |
| 9 | `confirmMode` | :31-32 | danger | 无 UI（deprecated，仅迁移 aiPrefs.ts:194-197） | — | — | 死字段 |
| 10 | `rememberKey` | :33 | true | AiSettings.tsx:88-94 | 否 | **否** | 敏感（凭据策略） |
| 11 | `nickname` | :34-35 | 我 | **无 UI、无消费者** | — | — | 死字段 |
| 12 | `avatarHue` | :36-37 | 222 | **无 UI、无消费者** | — | — | 死字段 |
| 13 | `replyStyle` | :38 | concise | AiSettings.tsx:191-199 | **是**（prefsPrompt） | 否 | 可开放（safe） |
| 14 | `language`（回答语言） | :39 | auto | AiSettings.tsx:200-208（auto/zh/en） | **是**（prefsPrompt） | 否 | 可开放（safe） |
| 15 | `showToolCalls` | :40 | true | AiSettings.tsx:184-190 | **是**（prefsPrompt） | 否 | 可开放（cosmetic） |
| 16 | `contextScope` | :41-42 | selection | AiSettings.tsx:332-341 | **是**（prefsPrompt） | 否 | 可开放（放宽方向需确认） |
| 17 | `allowWholeSheet` | :43-44 | false | AiSettings.tsx:342-348 | **是**（prefsPrompt + [环境] whole） | 否 | 权限相关，开放须谨慎 |
| 18 | `keepHistory` | :45-46 | true | AiSettings.tsx:418-424 | 否 | 否 | 可开放（low-risk） |
| 19 | `webSearch` | :47-49 | false | AiSettings.tsx:147-155（仅 deepseek） | 手册注入开/关文案（aiManual.ts:55-57） | 否 | 可开放（M：影响计费/外发） |
| 20 | `autoCompact` | :50-51 | true | AiSettings.tsx:349-355 | 否 | 否 | 可开放（low-risk） |
| 21 | `compactPercent` | :52-53 | 65 | AiSettings.tsx:363-372（50/65/80） | 否 | 否 | 可开放（low-risk） |
| 22 | `summaryMaxChars` | :54-55 | 3000 | AiSettings.tsx:373-382（3000/5000/8000） | 否 | 否 | 可开放（low-risk） |
| 23 | `compactKeep` | :74-75 | 10 | AiSettings.tsx:356-362（2–50） | 否 | 否 | 可开放（low-risk） |
| 24 | `maxToolRounds` | :72-73 | 30 | AiSettings.tsx:212-224（30/50/100/500+自定义 4–999） | 手册注入当前值（aiManual.ts:26,64） | 否 | 谨慎（=给自己加资源） |
| 25 | `customInstructions` | :76-77 | "" | AiSettings.tsx:390-403（≤500 字） | **是**（手册「九」aiManual.ts:98-99；memory list） | **是（未提交）** | **排队中** |
| 26 | `wakeWord` | :56-57 | ""（按语言默认 aiPrefs.ts:146-148） | AiSettings.tsx:230-236 | **是**（voice_settings get，未提交） | **是（未提交）** | **排队中** |
| 27 | `voiceName` | :58-59 | ""（自动） | AiSettings.tsx:237-247 | 否 | 否 | 可开放（safe） |
| 28 | `voiceRate` | :60-61 | 1 | AiSettings.tsx:268-273（0.6–1.4） | 否 | 否 | 可开放（safe） |
| 29 | `voicePitch` | :62-63 | 1 | AiSettings.tsx:274-279（0.7–1.3） | 否 | 否 | 可开放（safe） |
| 30 | `ttsVoice` | :64-65 | stella | AiSettings.tsx:258-267 | 否 | 否 | 可开放（safe） |
| 31 | `voiceSensitivity` | :66-67 | standard | AiSettings.tsx:248-257 | 否 | 否 | 可开放（safe） |
| 32 | `voicePanelMinimized` | :68-69 | true | AiSettings.tsx:280-286；语音面板自带最小化切换 | 否 | 否 | 可开放（safe） |
| 33 | `realtimeRequireWake` | :70-71 **（未提交）** | false | AiSettings.tsx:287-293 **（未提交）** | **是**（voice_settings get） | **是**（voice_settings set） | **排队中** |
| 34 | `companion.trigger` | :78/:87/:91 | 2s | AiSettings.tsx:298-307（off/instant/2s/5s） | 否 | 否 | 可开放（safe） |
| 35 | `companion.objects.*` ×6 | :90-93 | 全 true | AiSettings.tsx:308-319 | 否 | 否 | 可开放（safe） |
| 36 | `companion.tellAi` | :94-95 | true | AiSettings.tsx:320-327 | 否 | 否 | 可开放（safe） |
| 37 | `agentWidthPx` | :80-81 | 392 | AiSettings.tsx:161-173（3 档位）+ 侧栏左缘拖拽（280–560 夹取 aiPrefs.ts:171-175） | 否 | 否 | 可开放（cosmetic） |
| 38 | `wakeVariants` | :82-83 | — | 无（模型生成的同音缓存，非设置） | — | — | 非设置 |

### 2.2 UiPrefs（`src/uiPrefs.ts:24`；默认 ：30；存 `sheetpi.ui`）

| 字段 | 行号 | 默认 | 设置 UI | 其它快捷入口 | 助手可写 |
|---|---|---|---|---|---|
| `iconSize`（4 档） | uiPrefs.ts:7-12 | normal | SettingsModal.tsx:105-114 | 无 | 否 → 可开放（safe） |
| `theme`（6 主题） | uiPrefs.ts:13-22 | light | SettingsModal.tsx:115-126 | 无顶栏快捷钮 | **部分**：view task 只 light/dark（toolRunner.ts:1251-1254）；4 季节主题不可达 |
| `defaultOpen`（仅 Tauri） | uiPrefs.ts:24 | false | SettingsModal.tsx:192-199 | 无 | 否（启动行为，不建议开放） |
| `minimal` | uiPrefs.ts:24 | false | SettingsModal.tsx:165-171 | 顶栏按钮 App.tsx:4978-4984；语音自动进出 App.tsx:1270/1276 | **是**：view task（toolRunner.ts:1256-1258） |
| `hoverSpeed`（3 档） | uiPrefs.ts:25-29 | normal | SettingsModal.tsx:200-210 | 无 | 否 → 可开放（safe） |
| `hideNavWhenAgent` | uiPrefs.ts:24 | true | SettingsModal.tsx:172-178 | 无 | 否 → 可开放（low-risk） |
| `logEnabled` | uiPrefs.ts:24 | true | SettingsModal.tsx:179-185 | 无 | 否 → 可开放（low-risk） |

### 2.3 autoSave（独立 state）

| 项 | 位置 | 说明 |
|---|---|---|
| state 初始化 | App.tsx:267 | 默认开 |
| 顶栏快捷开关 | App.tsx:4971-4976（显示由 feature 键 `autosave` 门控，appHelpers.ts:330） | 同一 `updateAutoSave`（App.tsx:536） |
| 设置页行 | SettingsModal.tsx:158-164 | 「设置 → 通用」 |
| 失败提示 | App.tsx:2544-2546、2675-2677 | toast |
| 助手可写 | **否** | 可开放（low-risk；off 方向建议确认） |

### 2.4 功能开关 FEATURE_DEFS（`src/appHelpers.ts:257-340`，54 项全默认开 ：341；存 `sheetpi.features` :347-353；toggle App.tsx:530；UI 复选网格 SettingsModal.tsx:76-99）

这些键控制**按钮/区域的可见性**；按钮背后的动作是否可由助手执行见第 3 节逐项核对。助手可写：**全部否**。注意「自我阉割」键 `ai/voice/skills/meta/pages`（关掉等于助手关掉自己的入口），若开放 set 必须排除；且开关只管显示，不禁任务（任务不因键关闭而禁用）。

| 组 | 键（行号） |
|---|---|
| 文件（8） | new :261, open :262, save :263, saveAs :264, exportCsv :265, recents :266, undo :267, redo :268 |
| 数据（16） | beautify :274, filter :275, freeze :276, group :277, text2num :278, sort :279, dateTools :280, summary :281, toc :282, search :283, sheets :284, dataTools :285, chart :286, chartCollection :287, sql :288, native :289 |
| 格式（14） | formatbar :297 + fbFont :298, fbStyles :299, fbPainter :300, fbTextColor :301, fbBgColor :302, fbHAlign :303, fbVAlign :304, fbWrap :305, fbMerge :306, fbBorder :307, fbClear :308, fbNumFmt :309；rowColSize :311 |
| 界面（16） | ai :320, meta :321(sub), skills :322(sub), pages :323(sub), voice :325, helpBtn :326, minimalBtn :327, fullscreenBtn :328, formulaBar :329, autosave :330, status :331, footerSum :332, zoomCtl :333, gridlineBtn :334, navBall :335, edgeNav :336 |

### 2.5 UI 语言（i18n，与 prefs.language 是两回事）

存储键 `sheetpi.ui.lang`（i18n/index.ts:37，zh-CN/en-US/system :32-35）；setLangPref（i18n/index.ts:89-100）全界面即时切换；设置页最前行（SettingsModal.tsx:144-156）。助手可写：**否**（全局 UI churn + 打断前缀缓存，建议永不开放）。

### 2.6 设置弹窗与只读信息行（`src/modals/SettingsModal.tsx`）

页签 features/appearance/general/ai/shortcuts（:64-70）；页脚「重置全部设置」（:238 → resetAllSettings App.tsx:544-548，**绝不可开放**）。只读行：日志导出/清空/条数（:186-191）、版本行（:211-216，Tauri getVersion）、助手本地 API 状态（AiSettings.tsx:19-46，端口/token 在 `assistant-api.json` 只指路不展示）、快捷键页为静态说明（:220-234）。

---

## 3. 菜单栏/工具栏功能 × 助手任务 逐项核对（范围扩大部分）

工具栏布局：第二行全部功能按钮（App.tsx:5140-5332，溢出走「更多」钮 ：5329-5332）、第一行标题栏（标签页 ＋ :4968、自动保存 ：4971、极简 ：4978、native :4985、meta/ai/skills :4989-5004、设置齿轮 ：5023）、底部工作表标签栏（右键菜单为 Univer 引擎自带，见 3.6）。

### 3.1 文件组（工具栏 App.tsx:5145-5172 + 标题栏 ：4965-4968）

| 功能 | UI 位置 | 任务/工具 | 判定 | 缺口原因 / 开放路径 |
|---|---|---|---|---|
| 新建工作簿 | App.tsx:5145 + 标题栏 ＋ :4968 | task `new-workbook`（tasks.ts:24） | ✅ 可操作 | — |
| 打开文件 | App.tsx:5146（onOpen → 系统打开对话框） | 无 | ❌ 不可操作 | **对话框绑定**：系统文件选择器模型无法驱动。路径：① 新 task 接受显式 path 参数（桌面端 recents 里本就有完整路径，App 有 FileRef.path 体系 appHelpers.ts:393-404）；② 复用 export-csv 的「弹系统对话框让用户选」模式（tasks.ts:85 已验证该模式可用）；③ 配 recents 列表 task。建议 M，open 前确认卡显示路径 |
| 保存 | App.tsx:5147 | task `save`（tasks.ts:81，danger 确认） | ✅ 可操作 | — |
| 另存为 | App.tsx:5148（onSaveAs → 系统保存对话框） | 无 | ❌ 不可操作 | 同「打开」：**对话框绑定**。推荐走 export-csv 同款「弹窗用户选位置」模式，或接受显式 path；M |
| 导出 CSV | App.tsx:5151-5155 | task `export-csv`（tasks.ts:85，自带系统保存对话框+用户取消处理） | ✅ 可操作 | — |
| 撤销 / 重做 | App.tsx:5156-5165 | task `undo` / `redo`（tasks.ts:83-84，与按钮同一条撤销栈） | ✅ 可操作 | — |
| 最近打开 | App.tsx:5166-5172（recents 弹层） | 无 | ❌ 不可操作 | 数据在本地（打开历史），缺 task。开放：`open-recent`（按名字/序号打开，S-M），作为「打开文件」的低风险替代先行 |
| 关闭工作簿标签 | 标题栏 doc-tab ×（App.tsx:4965） | 无（执行层 `file_op close` 存在 toolRunner.ts:1277-1281 但不在白名单，模型不可达） | ❌ 不可操作 | 缺 task + 未保存三选流程（closeGate 保存/不保存/取消 App.tsx:5387-5399）需复用。开放：`close-workbook` task（M，danger：未保存丢弃需确认） |

### 3.2 数据组（工具栏 App.tsx:5174-5226 + 弹层 ：5906-5967）

| 功能 | UI 位置 | 任务/工具 | 判定 | 缺口原因 / 开放路径 |
|---|---|---|---|---|
| 一键美化表头 | App.tsx:5174-5176 | task `beautify`（tasks.ts:45） | ✅ | — |
| 筛选开关 | App.tsx:5177-5179 | task `filter-on/off/set/clear`（tasks.ts:39-42） | ✅ | — |
| 字符转数值 | App.tsx:5180-5184 | task `text2num`（tasks.ts:48）；反向 `num2text`（:49，**仅助手有**，工具栏无此钮） | ✅ | — |
| 排序升/降 | App.tsx:5185-5190 | task `sort`（tasks.ts:47，direction=asc\|desc，自动跳表头） | ✅（单键） | 多列/多键排序无参数（keys[]），见附录 |
| Σ 一键汇总 | App.tsx:5191-5195 | task `summary`（tasks.ts:33）/ `describe`（:32）/ `auto-sum`（:92，等价底栏 Σ） | ✅ | — |
| 数据透视表向导 | App.tsx:5197-5201 | task `pivot-create/list/refresh/fields/data`（tasks.ts:34-38） | ✅ | — |
| SQL 数据窗口 | App.tsx:5202-5206 | task `sql-query`（tasks.ts:69，只读） | ✅ | 窗口本身的交互式 UI 模型不开，但查询能力等价 |
| 图表按钮（创建向导） | App.tsx:5207-5211 | task `chart-create/update/delete/list`（tasks.ts:58,76-77,68） | ✅ | — |
| 图表集合 | App.tsx:5212-5216 | task `chart-collection`（tasks.ts:91） | ✅ | — |
| 数据工具弹层：色阶 越大越红/越小越红/清除 | App.tsx:5958-5967 | task `conditional-format`（tasks.ts:74，action=highRed/highGreen/clear） | ✅ | — |
| 数据工具弹层：标记重复 | App.tsx:5964 | task `dedup`（tasks.ts:43，默认标记、remove:true 删除） | ✅ | — |
| 数据工具弹层：描述统计 | App.tsx:5965 | task `describe`（tasks.ts:32） | ✅ | — |
| 日期工具弹层：年/年月 × 右侧/末列（4 项） | App.tsx:5918-5927 | task `date-extract`（tasks.ts:44，mode=year\|ym × position=right\|end，一一对应） | ✅ | — |
| 目录 | App.tsx:5322-5324 | task `toc-create`（tasks.ts:75） | ✅ | — |
| 查找（弹窗） | App.tsx:5325-5327 | task `find`（tasks.ts:22，只读） | ⚠️ 半覆盖 | **查找替换不可操作**：UI 有替换当前/全部替换（searchFeature.ts:81,265，含跨文档撤销联动 App.tsx:310），但无 task。开放：`find-replace` task（M；全部替换=危险类需确认；跨文档范围要有明确参数语义） |
| 冻结弹层（首行/首列/至此×3/取消，6 项） | App.tsx:5906-5916 | task `freeze`（tasks.ts:46，rows/cols/mode=none）；「冻结至此」= 先定位再传 rows/cols 数，模型可算 | ✅ | — |
| 分组弹层（新建行/列分组、展开全部、逐组折叠/删除） | App.tsx:5940-5956 | task `group`（tasks.ts:70，action=create\|toggle\|remove × kind=row\|col）；「展开全部」可逐 id toggle 达成 | ✅ | — |
| 工作表管理弹层：隐藏/取消隐藏（多选） | features/ops.ts:640,696-706 | task `sheet-hide`（tasks.ts:89，show 参数） | ✅ | — |
| 工作表管理弹层：删除（多选，确认+至少留一） | features/ops.ts:688-695 | task `delete-sheet` / `delete-sheets`（tasks.ts:80,90） | ✅ | — |
| 工作表管理弹层：重命名（appPrompt 输入框） | features/ops.ts:651-667 | task `rename-sheet`（tasks.ts:56，同名校验 validateSheetName 与 UI 共用 ops.ts:659） | ✅ | — |
| 工作表管理弹层：复制 | features/ops.ts:667-671 | task `sheet-copy`（tasks.ts:87） | ✅ | — |
| 工作表管理弹层：上移/下移 | features/ops.ts:676-681 | task `sheet-move`（tasks.ts:88，position/before/after/toFirst/toLast，能力是 UI 的超集） | ✅ | — |

### 3.3 格式栏（App.tsx:5229-5303，fb* 开关逐钮）

| 功能 | UI 位置 | 任务/工具 | 判定 |
|---|---|---|---|
| 字体/字号下拉 | App.tsx:5230-5240 | task `format-style` fontFamily/fontSize（tasks.ts:50） | ✅ |
| 加粗/斜体/下划线 | App.tsx:5241-5246 | format-style bold/italic/underline（strike 删除线也是助手超集） | ✅ |
| 格式刷 | App.tsx:5247-5249 | task `format-paint`（tasks.ts:71） | ✅ |
| 字体颜色（含自定义取色） | App.tsx:5250-5257 + 调色板 App.tsx:5853-5871 | format-style color（接受任意 hex，自定义色覆盖） | ✅ |
| 填充颜色（含自定义取色） | App.tsx:5258-5265 | format-style bg | ✅ |
| 水平对齐（左/中/右） | App.tsx:5266-5274 + :5873-5883 | format-style align | ✅ |
| 垂直对齐（上/中/下） | App.tsx:5275-5281 + :5885-5895 | format-style valign | ✅ |
| 自动换行 | App.tsx:5282-5284 | format-style wrap | ✅ |
| 合并单元格 | App.tsx:5285-5287 | task `merge`（tasks.ts:51，danger）/ `unmerge`（tasks.ts:86） | ✅ |
| 边框 | App.tsx:5288-5290 | format-style border/borderStyle/borderColor（四边/线型/颜色） | ✅ |
| 清除弹层（内容/格式/全部） | App.tsx:5291-5295 + :5931-5938 | task `clear-range`（tasks.ts:96，what=content\|formats\|all，一一对应） | ✅ |
| 数字格式弹层（常规/数值/千分位/百分比/日期/货币） | App.tsx:5296-5302 + :5897-5904（NUMFMT_OPTIONS appHelpers.ts:243-250） | format-style numberFormat（口语词 + 自定义格式码，超集） | ✅ |
| 行高列宽对话框 | App.tsx:5314-5316 | task `resize`（tasks.ts:52，批量 + auto 自适应） | ✅ |

### 3.4 界面/底栏组（feature 键「界面」16 项背后的动作）

| 功能 | UI 位置 | 任务/工具 | 判定 |
|---|---|---|---|
| 极简/专注模式切换 | App.tsx:4978-4984 | task `view` minimal（toolRunner.ts:1256-1258） | ✅ |
| 缩放控件/滑块 | zoomCtl 区（App.css:1075） | task `view` zoom（toolRunner.ts:1244-1250，0.4–2.5）+ `zoom-to-selection`（tasks.ts:93） | ✅ |
| 网格线切换 | 底栏菜单（App.css:1075） | task `view` gridlines（toolRunner.ts:1260-1265，写表属性） | ✅ |
| 底栏 Σ 合计 | footerSum 区 | task `auto-sum`（tasks.ts:92，「和底栏 Σ 按钮一样」） | ✅ |
| 全屏切换 | App.tsx fullscreenBtn | 无 task | ❌ 缺 task：`document.fullscreenElement` 一行调用即可包装成任务；S，safe |
| 语音悬浮球开关 | App.tsx voice 键 | 无（助手自身入口，自我阉割键） | ❌ 不应开放 |
| 智能助手/元数据/技能库入口 | App.tsx:4989-5004 | 元数据能力由 get_context/describe_sheet 覆盖；技能由 skill_op 覆盖；**面板显隐**无 task | ⚠️ 能力 ✅ / 面板显隐 ❌（自我阉割键，不建议开放） |
| 编辑栏显隐、状态栏、方向盘、边缘导航、帮助钮 | formulaBar/status/navBall/edgeNav/helpBtn 键 | 纯 UI 显隐 | ❌（feature_toggles 白名单候选，见 5 节 #8） |
| 原生数据窗口 | App.tsx:4985-4987（openNativeData） | 无 task | ❌ Tauri 原生窗口，模型不可驱动；价值低，不建议优先 |

### 3.5 语音面板（独立界面）

口令 hide/show panel（voiceGateway.ts:100-117）、最小化切换（voicePanelMinimized 自带 UI）、唤醒词监听——语音面板的设置项见第 2 节；wake-gate 后 realtimeRequireWake/wakeWord 助手可自改。

### 3.6 工作表标签右键菜单（Univer 引擎自带，非宿主代码）

帮助文案确认其内容（zh-CN.ts:1437）：「底部工作表标签右键，还有**改颜色、保护工作表**等更多操作」。

| 功能 | 任务/工具 | 判定 | 开放路径 |
|---|---|---|---|
| 重命名/删除/隐藏等基础项 | rename-sheet / delete-sheet(s) / sheet-hide | ✅（与弹层同源） | — |
| 标签颜色 | 无 | ❌ 引擎原生菜单项，宿主无 task | 新 task（`sheet.tab-color`，S；Univer 有对应命令，文件格式往返已支持样式） |
| 保护/取消保护工作表 | 无 | ❌ 同上 | 新 task（M；密码处理要定义——convert.ts 已支持保护属性的 xlsx 往返 ：341-358, ：962-969，引擎命令在；建议无密码版先行，密码版要求用户提供密码且 danger） |

---

## 4. 交叉映射总表（设置 + 功能合并视图）

| 判定 | 清单 |
|---|---|
| **A. 助手今天就能操作** | **功能（≈46/54 项的动作）**：新建/保存/导出CSV/撤销/重做、美化/筛选×4/冻结/分组/字符转数值(±反向)/排序(单键)/汇总×3/透视×5/SQL/图表×4/图表集合/色阶×3/标记重复/描述统计/日期提取×4/目录、格式栏全部（字体字号/BIU/格式刷/字色/填充色/对齐×2/换行/合并拆分/边框/清除×3/数字格式×6+/行高列宽）、工作表管理 7 项、极简/缩放/网格线/底栏合计、71 个任务的其余数据能力。**设置**：minimal、theme（仅 light/dark）、gridlines、zoom |
| **B. 排队中（wake-gate，未提交）** | customInstructions（memory）、realtimeRequireWake、wakeWord（voice_settings）；只读新增 provider kind/voiceMode/realtimeListening |
| **C. 可读不可写** | permissionMode、allowWholeSheet、replyStyle、language、contextScope、showToolCalls（prefsPrompt+[环境]）；maxToolRounds、webSearch（手册注入） |
| **D. 功能不可操作** | 打开文件、另存为、最近打开、关闭工作簿标签、**查找替换**、全屏、工作表标签颜色、工作表保护、原生数据窗口 |
| **E. 设置不可操作** | iconSize、4 季节主题、hoverSpeed、hideNavWhenAgent、logEnabled、defaultOpen、autoSave、keepHistory、54 个 feature 键显隐、UI 语言、voiceName/voiceRate/voicePitch/ttsVoice/voiceSensitivity、companion×8、agentWidthPx、压缩参数×4、日志导出/清空、重置全部 |
| **F. 敏感/永不** | API Key、rememberKey、provider、model、localBaseUrl、localModel、localVision、permissionMode 写、UI 语言写、resetAllSettings |
| **G. 死字段（清理而非开放）** | enabled、confirmMode、nickname、avatarHue |

### 明确不做（owner 拍板，仅列出，不做开放设计）

1. **API Key 的输入/修改/清除** —— 永远手动（涉及凭据，助手不得经手）。
2. **关闭/退出 SheetPi 应用** —— 不提供任何任务或工具路径。

---

## 5. 不可操作项的开放建议（safety / 分组 / 工作量 / 回执）

### 5.1 设置类（同前次评估，保留）

| # | 建议工具分组 | 覆盖字段 | safety | 工作量 | 回执/确认要求 |
|---|---|---|---|---|---|
| 1 | `voice_settings` **扩参** | voiceName、voiceRate、voicePitch、ttsVoice、voiceSensitivity、voicePanelMinimized | safe | **S** | get 全量；set 即时生效回执读回；rate/pitch 服务端夹取；voiceName 非法回落「自动」 |
| 2 | `appearance_settings` | iconSize、theme（全 6）、hoverSpeed、agentWidthPx（限档位） | safe | **S** | set 即时生效 + 回执读回；theme 6 色可扩 view task 枚举（toolRunner.ts:1252 现在写死 light/dark） |
| 3 | `reply_settings` | replyStyle、language（回答语言）、showToolCalls | safe | **S** | 回执注明下一轮生效；不含 UI 语言 |
| 4 | `companion_settings` | trigger、objects×6、tellAi | safe | **S** | 整组 patch + 回执读回（复用 aiPrefs.ts:179-192 校验） |
| 5 | `autosave_settings` | autoSave、logEnabled | low-risk | **S** | autoSave 开→关确认卡（写明不再自动保存）；反向静默 |
| 6 | `conversation_settings` | autoCompact、compactPercent、summaryMaxChars、compactKeep、contextScope | low-risk 但影响成本/行为 | **M** | set 一律确认卡（auto 模式也弹），回执旧值→新值；contextScope 放宽视为扩权加提示 |
| 7 | `allowWholeSheet` 单项特殊通道 | allowWholeSheet | 权限相关 | S 实现/高谨慎 | false→true 必须 ask_user 或确认卡写明「允许读取整表数据」；true→false 静默 |
| 8 | `feature_toggles` | 54 键：get 全量；set **白名单**（formulaBar/footerSum/zoomCtl/status/gridlineBtn/edgeNav/navBall/helpBtn/fullscreenBtn/minimalBtn 等纯显示项）；**硬排除 ai/voice/skills/meta/pages** | medium | **M/L** | set 弹确认卡列出界面变化；自我阉割防护固化在执行层 |
| 9 | 永不开放（执行层拒绝表） | API Key、rememberKey、provider、model、localBaseUrl、localModel、localVision、permissionMode 写、UI 语言写、defaultOpen、resetAllSettings | sensitive/never | — | permissionMode 保持只读 |
| 10 | 死字段清理 | enabled、confirmMode、nickname、avatarHue | — | S | 随下次 prefs 迁移删除 |

### 5.2 功能类（范围扩大新增）

| # | 功能 | 缺口原因 | 建议路径 | safety | 工作量 | 回执/确认 |
|---|---|---|---|---|---|---|
| F1 | 查找替换 | 宿主管线齐全（searchFeature.ts 替换当前/全部、跨文档撤销联动），只缺 task | 新 task `find-replace`（scope=选区/表/工作簿，all 参数） | **危险当 all** | **M** | 全部替换=danger 确认卡（列命中数）；回执 replaced 计数 + 命中清单 |
| F2 | 最近打开 / 打开文件 | 系统打开对话框模型不可驱动；recents 数据在本地 | 先 `open-recent`（按名/序号，S-M）；「任意路径打开」后置（确认卡显示完整路径） | low-risk（打开是读动作，但换工作簿有中断语义） | S→M | 回执新活动工作簿名；AgentSidebar 已有「工作簿切换中止余下工具」护栏（AgentSidebar.tsx:1934-1945），天然安全 |
| F3 | 另存为 | 系统保存对话框 | 复用 export-csv 模式：弹对话框让用户选位置，用户取消则如实回报（tasks.ts:85 先例） | low-risk | **M** | 回执 savedAs 路径或 cancelled；不隐式覆盖 |
| F4 | 关闭工作簿标签 | file_op close 不在白名单；未保存三选流程需复用 closeGate（App.tsx:5387-5399） | 新 task `close-workbook` | **危险（未保存丢弃）** | **M** | dirty 时三选确认卡；回执 closed/discarded |
| F5 | 全屏切换 | 缺 task（一行 fullscreen API） | 新 task 或并进 `view`（action=fullscreen） | safe | **S** | 回执进入/退出全屏 |
| F6 | 工作表标签颜色 | Univer 原生右键菜单项，宿主无 task | 新 task（包装引擎命令） | safe | **S** | 回执读回颜色 |
| F7 | 工作表保护 | 同上；xlsx 往返已支持（convert.ts:341-358, 962-969） | 新 task：无密码版先行；带密码版要求用户提供密码 | 中（锁表影响后续写入） | **M** | protect 需确认卡（写明「保护后写入将被拒」）；unprotect 带密码时密码只在参数中短暂存在、不落日志 |
| F8 | 原生数据窗口 | Tauri 原生窗口，模型不可驱动 | 不建议开放（价值低、通道重） | — | L | — |

---

## 6. 优先级建议（先做 → 后做）

1. **voice_settings 扩参**（5.1 #1）：工具已存在，语音用户价值最直接（“说慢点/换男声/灵敏度调低”），S。
2. **appearance_settings**（#2）：“换个主题/字调大”最高频；顺带补 view task 的 theme 6 色，S。
3. **reply_settings**（#3）：“以后详细点/用英文回答”直达，S。
4. **find-replace task**（5.2 F1）：功能缺口里用户价值最高（宿主管线现成，只差包装），M。
5. **companion_settings + autosave/logEnabled**（#4/#5）：便宜、safe，S。
6. **open-recent → open/save-as**（F2/F3）：文件入口打通（先 recents 低风险路径），S→M。
7. **conversation_settings**（#6）：成本敏感用户有价值，M；确认卡规则一次做好复用。
8. **allowWholeSheet 特殊通道**（#7）：显式扩权确认体验好，谨慎开放。
9. **close-workbook / fullscreen / tab-color / sheet-protect**（F4-F7）：按需补齐，M/S。
10. **feature_toggles**（#8）：最后；先 get（帮助手理解界面缺什么）后白名单 set。
11. **永不开放清单 + 死字段清理**（#9/#10）作为护栏随第一批落地。

---

## 附录：非设置也非菜单项的能力缺口（feature gap，仅列已核实项）

| 缺口 | 现状证据 |
|---|---|
| 导出 PDF / 导出图片 / 打印 | 无任务也无按钮（exportCsv 是唯一导出，tasks.ts:85） |
| 多列/多键排序 | sort 只有 direction=asc\|desc 单列（tasks.ts:47），无 keys[] |
| 图表另存为图片文件 | screenshot 只把图回给模型看（tasks.ts:28），不产出文件 |

---

## 2026-12-24 拍板状态

- 本盘点列出的「助手不可操作」项是后续设置类工具铺开的候选池；**铺开优先级待主人定**。
- 第一批候选（排查时建议、主人未反对）：voice_settings 扩参（音色/语速/音调/敏感度/自动对话开关）、appearance（主题/图标大小）、reply（回答风格/语言）、find-replace 相关设置、companion + autosave。
- 明确不做：API Key 手动管理（安全）、退出应用（安全红线）。
- 已落地先例：voice_settings / memory（commit 5743a791，见 docs/plan-20261224-voice-ux.md）。
