# 语音 UX 批次：计划 + 实施记录（2026-12-24）

- 分支 hz915/feedback-1218 · 实现 commit：`092413af`（语音 UX 四件套）+ `5743a791`（实时唤醒门控 + voice_settings/memory 工具）
- 依据：docs/research-20261224-voice-ux.md（排查报告，Ask1–4 证据与选项）；本文只记决定与落地，不重复证据。
- 状态：**未 push / 未合 main / 未发版**；GUI 视检待做（见文末清单）。

## 主人的原话诉求 → 决定

| # | 诉求 | 决定 | 落地 |
|---|---|---|---|
| 1 | 连续改格子/合并/改公式时反复念"正在…" | 播报去重＋长任务静默；**收尾"本轮共 N 步"经澄清取消**（主人不关心步数）；提示词加"批量优先" | Ask1 A+D（下） |
| 2 | "本地模型是不是不该支持" | **保留本地 provider**（决定更新：只支持 DeepSeek 否决）；只补本地模式下的语音降级提示 | Ask2 最小 UX（下） |
| 3 | 语音面板默认只留状态图标、确认/选项卡才展开；设置+语音都要能控 | 最小化默认**开**；状态圆点四态色＋聆听圈＋错误红；自动回合展开/收起；手动钉住；语音口令 | Ask3（下） |
| 4 | 确认话术统一成「确认」 | sb.doIt 执行→确认（一张键改两卡）；「执行」保留为静默语音别名；系统提示词不动 | Ask4（下） |
| 5 | （手测后追加）实时对话在人多时被旁人对话误触发 | 实时模式可选**必须先叫唤醒词**；且设置类能力助手必须能自己改（工具/API） | realtimeRequireWake 门控 + voice_settings/memory 工具（下） |

## Ask1：播报去重 + 长任务静默（commit 092413af）

- 状态：`announcedKindsRef`（本条消息已念过语音的任务种类），与 `toolCountRef` 同点每条消息清零（AgentSidebar.tsx:837/:1824）。
- 判定（task 分支 AgentSidebar.tsx:1988-2005）：普通任务每条消息每种类只念第一次；danger 类（`taskRisk(id, params)` 数据判定，含参数敏感升级如 move+overwrite）**每步都念**；念满 `VOICE_ANNOUNCE_MAX_KINDS=3` 种（AgentSidebar.tsx:323）后本条消息转静默——status 气泡每次都留，静默期每步 `beep("step")` 心跳（520Hz，beep 扩展第三音）。
- 模型文本 TTS（整段念/实时按句先播）本轮未动；最终回复照常整段念（2 句/120 字上限）。
- Ask1 E：系统提示词追加规则 8（zh+en，agent.ts:237/:273）"连续同类小操作尽量合并为一次调用或一个批量任务（write-range / formula-write / format-style / resize / copy-range / clear-range / autofill-range 等支持批量）"——**纯追加**，prompt-guard 基线不动（守卫只要求原有中文行逐字还在），前缀缓存保住。

## Ask2：本地模式语音降级提示（commit 092413af）

本地 provider 的语音降级事实（排查报告 §Ask2）：ASR 入口硬挡+报错（非静默）、TTS 回退系统语音、进度播报与聊天全可用。补三处提示：
1. 设置→智能 本地段加 `aiSettings.localVoiceNote`（"本地模型可正常对话与看图；语音输入与 DeepSeek 音色需要 DeepSeek Key……"）。
2. 语音面板：provider=local 时 localUnsupported/`voiceErrors.localVoiceHint` 置顶（tips 放宽到 4 条）+「去设置 → 智能切回 DeepSeek」按钮（AgentSidebar.tsx:2266，走既有 onOpenSettings）。
3. 标题栏 siri-orb 在 provider=local 时变暗（`.siri-orb.local-voice` opacity .45）+ tooltip 换成 localUnsupported（App.tsx:5796）。
注：语音组语速行原有 `aiSettings.voiceLocalNote`（"本地提供方不提供语音识别与合成……"）早就在；本次补的是本地连接段与面板入口的缺口。

## Ask3：语音面板最小化（commit 092413af）

- `aiPrefs.voicePanelMinimized` 默认 **true**（aiPrefs.ts:69/134/165），设置→智能·语音组复选框（AiSettings.tsx:279-285）。
- 最小化态：右下角状态圆点 `.voice-orb`（四态颜色 idle/working/asking/speaking + 聆听呼吸圈 + 出错红，App.css）。
- 自动回合：`pending || pendingAsk` → 自动展开完整面板（确认/选项卡可见），回合结束自动收回；手动展开钉住到手动收起或下一个自动回合；回合中手动收起保持到回合结束（episodeDismissed）。点圆点/面板 ▾ 开合。
- 语音口令：`matchVoiceUiCommand`（voiceGateway.ts:104-118 纯函数）——隐藏面板/收起面板/最小化面板 → 收；展开面板/显示面板/打开面板 → 开（含口语尾缀与英文变体）；必须含「面板」防误触发；handleHeard 最前检查（AgentSidebar.tsx:865-866），不进模型上下文。
- onStatus 四态上报链路未动（App.tsx:5702 + siri-orb 变色复用同一状态）。

## Ask4：确认话术（commit 092413af）

- `sb.doIt`：zh 执行→**确认**、en Run→**Confirm**——侧栏危险卡与语音确认卡共用一键，与 sb.needConfirm（"「确认」或「取消」说一声"）、appConfirm（common.confirm）全线对齐。
- `classifyVoiceConfirm` 未动：确认正则本就同时收 确认|确定|执行|同意|可以|好的|…，「执行」保留为静默接受的语音别名；`sb.aiWantsTo`（"AI 想执行「{name}」"）保留。

## 实时唤醒门控 + 助手可操作工具（commit 5743a791）

- `aiPrefs.realtimeRequireWake` 默认 **false**（aiPrefs.ts:71/137/170），AiSettings 语音组开关（"实时对话需先叫唤醒词"+ 人多/嘈杂场景说明）。
- 纯门控 `gateRealtimeHeard`（voiceGateway.ts）：关=放行；开→句首唤醒词（matchWakeWord 同款宽容匹配：同音变体/叠字塌缩/语气词）剥词发余下；句中/句尾出现→去掉那一次其余照发；没叫→丢弃；剥完为空→丢弃。isVoiceNoise（上游噪声过滤）→ 门控 → 打断/发送，顺序写在 gate 注释里。
- 接线：handleHeard 仅 `mode === "realtime"` 生效、每句 heard 现读 pref（props 实时更新，**改设置无需重启监听**）；确认/选项分支**不受门控**（提示语就让用户直接说）；打断（busy 分支）在门控之后——旁人闲聊不再打断 AI 手头的活。自动对话/唤醒/录音三模式不受影响。
- 工具（语音/侧栏同一管线）：
  - `voice_settings`（get/set）：realtimeRequireWake on|off（也收 "开"/"关"）、wakeWord；只读回执带实时对话是否在听/voiceMode/provider。set 走 updateAiPrefs 立即生效。patch 由纯函数 `voiceSettingsPatch` 构造（memoryTool.ts）。
  - `memory`（list/add/remove）：条目=customInstructions 按行（≤500 字上限、重复拒、超限拒）；add 下一轮生效；remove 走 askConfirm 确认卡后按编号删。纯函数 `listMemoryEntries/addMemoryEntry/removeMemoryEntry`（memoryTool.ts）。
- 工具定义追加到 AGENT_TOOLS（agent.ts:112/:128，描述里写明人多/吵闹场景让模型会主动建议）；手册三、工具 API 自动带出（aiManual 按工具表生成）；设置节补语音面板最小化与实时门控两条（aiManual.ts:91-93，纯追加）；EN 描述 TOOL_DESC_EN 同步。

## 门禁（两批合计）

tsc 0 · test-voice **216/0**（+21：口令 13、门控 8、memory 7、patch 5 中部分合并计数）· prompt-guard **8/0**（两批都未跑 --update-baseline，纯追加）· test-i18n 22/0 · test-feature-toggles 38/0 · test-regressions 121/0 · test-regress-assistant 269/0 · test-toolbar-overflow 39/0 · vite build ✓（092413af 5.43s / 5743a791 1.86s）

## GUI 视检清单（待做）

- [ ] 播报去重：一条指令触发连续同类 task（如连改 3 格公式）→ 首个静默、第二格念一次"正在修改公式"、第三格起静默；气泡每步都在
- [ ] danger 必念：连续 merge 每步都念"正在合并单元格"
- [ ] 静默心跳：第 4 种任务起每步一声 520Hz 短音；最终回复整段念（无步数总结）
- [ ] 设置开关：智能→语音组"实时对话需先叫唤醒词"即时生效（开→不叫名字不理；关→恢复）
- [ ] 门控语义：实时模式旁人闲聊不响应也不打断；"呱呱，把 B 列求和"只执行"把 B 列求和"；句中带名字同样放行
- [ ] 助手自改设置：语音说"人多，打开实时需唤醒词"→ 模型调 voice_settings(set) → 回执"已生效" → 立即生效
- [ ] memory：语音/侧栏"记住：以后汇报用万元"→ add 回执 → 下一轮回复风格变化；"列出记住的"→ list；"删掉第 1 条"→ 确认卡 → remove
- [ ] 确认卡按钮「确认」（侧栏+语音两处）；说"执行/确认"都能过卡
- [ ] 面板最小化：默认圆点四态色/聆听圈/错误红；确认卡自动展开、答完收回；点圆点/▾/语音口令开合；设置关掉恢复常驻面板
- [ ] 本地 provider：设置页本地段说明、面板提示+去设置按钮、标题栏 siri-orb 变暗

## 遗留 / 后续候选

- batch-merge 任务（merge 现只支持单 range：tasks.ts:51 / toolRunner.ts:574-582）——补 ranges[] 参数，配合提示词批量优先；已入 待做功能清单。
- 设置类工具铺开候选：权限模式、AI 伴随触发、主题/图标大小等（主人原则：设置应有助手能操作的 API）；优先级待主人定。
- batch-ops 探针里旧"草稿+应用"语义用例与 s7b/s9/s15 建议级差异（既有挂账，与本批无关）。
