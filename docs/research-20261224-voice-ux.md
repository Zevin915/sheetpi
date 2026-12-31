# 语音体验排查报告（Ask 1–4）

- 日期：2026-12-23/24 · 分支 hz915/feedback-1218（排查时点 HEAD=25323eee，文中 file:line 以该时点为准，后续提交会有小位移）
- 背景：主人真机试语音后提出四个问题——① 连续操作时反复念"正在合并单元格"；② 本地模型 vs 语音的关系（当时怀疑"只支持 DeepSeek"）；③ 语音面板想最小化成状态图标、要用语音和设置都能控制；④ 确认话术"确认/执行"混用。
- 排查方式：只读，零改动；结论带 file:line 证据。
- **主人最终决定（落地见 docs/plan-20261224-voice-ux.md，实现 commit 092413af + 5743a791）**：
  - Ask1 → 方案 A+D：普通任务每条消息每种类只念一次、danger 类每步必念、≥3 种后本条消息转静默（气泡+beep 心跳）；**收尾"本轮共 N 步"播报后经澄清取消**；另追加系统提示词规则 8（批量优先，纯新增）。
  - Ask2 → **保留本地 provider**（"只支持 DeepSeek"否决）；只补三处提示（设置页说明 / 面板引导 / 入口变暗）。
  - Ask3 → 方案 (1)：最小化状态圆点默认开、确认/选项卡自动展开、语音口令开合、设置可关。
  - Ask4 → sb.doIt 执行→确认；「执行」保留为静默语音别名。
- 排查报告原文如下（结论速览表里的"推荐"是排查时建议，落地以顶部决定为准）。

---

# 语音体验排查报告（Ask 1–4，只读，零改动）

分支 hz915/feedback-1218 @ 25323eee。所有行号均在该 worktree：C:/Users/34974/orca/workspaces/sheetpi/sheetpi-pv2。

## 结论速览

| # | 问题 | 根因/现状 | 推荐 |
|---|---|---|---|
| 1 | 连续操作时反复念"正在合并单元格"等 | (a) V7 长任务进度播报：每个 task 调用念一句（首个除外）；(b) 实时对话模式模型每轮文本也被按句念 | 方案 A（每条消息每种类只念一次，danger 必念）＋D（静默转提示音+收尾总结）；E 规则 8 批量优先（纯新增不破守卫基线）；batch-merge 单独立项 |
| 2 | 本地模型 vs 语音 | ASR 必须 DeepSeek（本地模式入口全部禁用+明确报错，非静默）；TTS 回退系统语音；进度播报永远本地合成 | 保留本地 provider（主人已定），做 (a) 设置页提示 + (b) 面板引导两处最小 UX |
| 3 | 语音面板最小化成状态图标 | 面板=AgentSidebar voiceMode 分支 .voice-panel；四态颜色机（siri-orb 类）已存在可复用 | 方案 (1)：复用状态 orb 常驻 + 确认/选项卡自动展开 + 语音口令；设置放 aiPrefs 语音组 |
| 4 | 确认话术统一成「确认」 | 两张 AI 确认卡共用 sb.doIt=执行；语音判定早已同时接受 确认/执行；应用其余弹窗已是 确认 | 只改 sb.doIt 一个键（执行→确认），执行保留为静默语音别名；暂不动系统提示词 |

---

## Ask 1 —— 重复语音进度播报

### 发现（证据）

**触发点 (a)：V7 长任务进度播报（重复的主要来源）**
- `src/AgentSidebar.tsx:1958-1968`：模型每发一次 `task` 工具调用，语音模式下就念一句 `sb.workingOn` = "正在{label}。"（`src/i18n/zh-CN.ts:1987`，label 来自 `taskLabel()`，`src/tasks.ts:655-661`），同时 `setVoiceNote` + 加一条 status 气泡（:1965）+ `speakProgress(say)`（:1966）。
- 门控条件 `:1961`：`voiceMode && round > 0 || (voiceMode && toolCountRef.current > 0)`（运算符优先级等价于 voiceMode && (round>0 || toolCount>0)）。`toolCountRef` 在每条用户消息发送时清零（`:1794`，注释"每轮对话重新数（进度播报：第一个任务不念，之后每个都念）"）→ **连续 N 次合并单元格 = 1 次静默 + N-1 次"正在合并单元格。"**。
- 这是 2026-12-03 V7 特性，动机见 `待做功能清单.md:23`："V7 长任务播报 | 多步任务时『怎么不说话了』 | 从第二步起每个任务前念『正在汇总。』"；设计记录在 `语音助手方案.md`（探针 spyAttached 等）。
- 播报实现 `speakProgress`（`src/AgentSidebar.tsx:669-683`）：**永远走浏览器本地 speechSynthesis**（与 provider 无关），且 `speakingRef.current` 时直接丢弃（不排队）——重叠的播报会被跳过，但连续 task 调用间隔通常足够，每句都会念出来。

**触发点 (b)：模型回复的 TTS**
- 非实时语音模式（自动/唤醒/麦克风）：回复写完后只念**最后一条**助手消息，上限 2 句 / 120 字（`src/AgentSidebar.tsx:1012-1023` 调 `speak()`；`src/voiceSpeech.ts:24-31` `spokenSummary`，SPEAK_MAX_SENTENCES=2、SPEAK_MAX_CHARS=120）。
- 实时对话模式：每个工具轮次的流式文本都按句先播（`:1811-1813` 每轮新建一条流式消息，`:1850` `speakWhileStreaming`，`:1857` `finishStreamSpeech`）——模型在每次 task 调用之间写的"好的，现在合并 A2:A5。"也会被念。每条流式消息各自上限 2 句/120 字。
- 语音模式系统提示词已要求简短（`AgentSidebar.tsx:1841-1843` voiceHint：≤80 字、不要 Markdown）。

**是否"模型每步发一个 task 调用"：是。** 连续改公式/合并/改单元格时，模型每个操作发一次 `task` 调用（如 `task(merge)` 单 range、`task(formula-write)`），每次调用都命中 (a)；若模型在调用间隙还写字（实时模式），(b) 叠加。

**可用的批量任务（减少调用数的素材）**：`src/tasks.ts` 已有 write-range（二维数组一次写多格 :53）、formula-write（区域公式 :54）、format-style（区域样式 :50）、resize（批量行高列宽 :52）、clear-range/copy-range/move-region/shift-range/autofill-range（:96-100，docs/plan-20261215-batch-ops.md 批次）、rows-cols、delete-sheets。**但 merge 没有批量参数**（`tasks.ts:51` 单 range）——"合并多个区域"目前必然多次调用。

### 修复选项

**落点与状态设计（去重/聚合，主人的首选方向）**
- 改动点就是 task 分支：`src/AgentSidebar.tsx:1958-1968`。状态随**每条用户消息**重置（与 `toolCountRef` 同一处 `:1794`）：
  - `announcedKindsRef = useRef<Set<string>>`（本条消息里已念过的任务种类）；
  - `lastAnnounceAtRef`（上次播报时刻，节流用）；可选 `announcedCountRef`（超过 K 条转静默）。
- 判定改为：`if (voiceMode && !announcedKindsRef.current.has(taskId))` → 念 + `add(taskId)`；否则只加 status 气泡（:1965 保留，屏幕反馈不丢）。
- 边界情况：
  - **交替 A/B/A/B**（轮流两种操作）：单纯"与上一条不同才念"会每步都念；按**每条消息每种类只念第一次**（Set 方案）则 A/B 交替只念 2 句，天然覆盖；再加节流（如 ≥5s）兜底。
  - **危险任务建议绕过去重**：danger 类（merge/clear-range/delete-sheet/save 等，tasks.ts risk:"danger"）每步都念或至少第一次必念——丢数据类操作的"正在做"反馈值得保留。
  - **长任务转静默**：announced 数 ≥3（或播报耗时占比过高）后停止语音播报，只留 status 气泡；收尾总结本来就会念（:1012-1023 speak 最终回复），可再补一句"本轮共 {n} 步"（新 i18n 键，send 收尾处）。
  - 心跳提示音：长任务执行期间用现有 beep 机制（:724/:996）每步一声代替语音，反馈感不靠说话。

**A. 每条消息每种类只念一次（推荐，最小改动）**——如上落点，几行代码＋零新依赖；"正在合并单元格"最多每条消息一次。
**B. 聚合计数**：第 2+ 次同类改念新键 `sb.workingOnN`（"正在{label}（第 {n} 项）"）——保留每步反馈但仍是每步一句，TTS 时长相近；可作 A 的可选加强。
**C. 纯时间节流**（speakProgress 加 lastSpokenAtRef）——实现最省但对 A/B 交替不友好，建议只作兜底叠加。
**D. 长任务静默＋收尾总结＋提示音**——A 的补充件（见上边界第三条）。
**E. 批量优先（提示词层，主人首选方向之二）**：
- **现状**：AGENT_SYSTEM_PROMPT（`src/agent.ts:226-258`）规则 1–7 **没有任何关于连续操作合并/批量的指引**（规则 2 只说"任务目录覆盖的需求必须用 task"）；任务目录里单个任务的描述自带"批量"字样（text2num :48"批量转成数值"、resize :52"支持批量"、delete-sheets :99"一次删除多张"等），但没有跨调用的"同类连续操作尽量一次做完"指引。
- **可行性（守卫基线）**：prompt-guard（scripts/test-ai-prompt-guard.ts:55-79）的判定是"**原有中文行是否逐字还在**"——**纯新增一行不会打破基线**（注释明说新增行不代表改坏，且基线里每个片段仍能在文件里找到）。做法：在规则列表**末尾追加规则 8**（"连续同类小操作尽量合并为一次调用/一个批量任务（write-range/formula-write/format-style/resize 支持区域与批量）"）——追加在尾部还能保住 DeepSeek 前缀缓存（最长公共前缀不变）；不删不改任何原有行则连 `--update-baseline` 都不需要。另一处更轻的落点：语音专用 voiceHint（AgentSidebar.tsx:1841-1843，**不在守卫覆盖面**，因为守卫只量 aiManual/agent/tasks/toolRunner/help/features-taskRunner）——只想语音模式先试就加这里。
- **batch merge 缺口**：`tasks.ts:51` merge 参数只有 `range sheet?`（单区域），实现 `src/agent/toolRunner.ts:574-582` 也只 merge 一个矩形（`r.merge({isForceMerge:true})`）——**目录里没有批量合并能力**，"连续合并多区域"必然逐次调用。补 ranges[] 批量合并 = 新任务参数 + toolRunner 执行 + 确认卡丢弃清单逻辑扩展，建议**单独立项**（可作为"批量操作"批次延伸），不属于本次去重/提示词修复。

**推荐**：A（每条消息每种类一次，danger 类例外必念）＋ D 的提示音与收尾总结；E 追加规则 8（纯新增、不动基线）；task(merge) 批量参数单独立项。

---

## Ask 2 —— 本地 provider 与语音（按主人决定：保留本地 provider，只调查降级与提示）

### 语音栈 provider 依赖图（证据）

| 环节 | 实现 | 端点 | 凭据 | provider=local 时 |
|---|---|---|---|---|
| 聊天 | `deepseekChatStream`（agent.ts:401+，本地走 :441-443 原生代理退路） | DeepSeek 或本地 `/v1/chat/completions` | 同一 agentKey（本地可空） | ✅ 正常（本地端点，key 任意） |
| ASR（语音输入） | `deepseekASR`（agent.ts:676-685） | `https://api.deepseek.com/v1/tools/asr` | agentKey | ❌ **入口硬挡**，不发请求 |
| TTS（回复朗读） | `speakSentence`（AgentSidebar.tsx:634-647）：isDeepSeek→`deepseekTTS`（agent.ts:655-674，/v1/tools/tts，音色 ttsVoice=stella/tide）；否则 `fallbackSpeak`（:561-590） | DeepSeek 或 Web Speech | agentKey | ⚠️ 回退系统本地音色（localService!==false 过滤），能用、音质降级 |
| 进度播报（"正在X。"） | `speakProgress`（AgentSidebar.tsx:669-683） | 本地 speechSynthesis | 无 | ✅ 正常（与 provider 无关） |
| 实时对话/barge-in | voiceListener.ts 页面内 VAD 监听；打断 guard `setBargeGuard(speakingRef)`（AgentSidebar.tsx:530-535） | 无（打断不依赖 provider）；打断后那句话的 ASR 依赖 DeepSeek | — | ❌ 实时对话整体不可用（ASR 被挡） |
| 余额徽章 | `fetchBalance`（agent.ts；AgentSidebar.tsx:382-388 仅 isDeepSeek） | api.deepseek.com | agentKey | 不显示 |
| 服务端联网搜索 | `webOn = isDeepSeek && …`（AgentSidebar.tsx:336） | DeepSeek 服务端工具 | — | 不可用（设计如此） |

**"什么能和本地模型一起工作"**：聊天全功能（含视觉，取决于 localVision/mmproj，agent.ts:274/:322-325 工具过滤）、回复朗读（系统语音）、进度播报。语音输入全线不可用。

### local + dummy magpie key 时用户看到什么（非静默）

1. 语音面板五个人口按钮（实时/检测麦克风/录音/自动对话/唤醒）全部 `disabled={!isDeepSeek}` 且 tooltip=`sb.voiceLocalUnsupported`"当前提供方不提供语音（ASR/TTS）"（AgentSidebar.tsx:2225-2243 各按钮、zh-CN.ts:1975）；麦克风按钮同理（:2225-2231）。
2. 尝试启动监听/录音会 setError：`startListening`（:746-750）、`startRecording`（:1530-1534）→ `voiceErrors.localUnsupported`（zh-CN.ts:2647"当前提供方不提供语音识别与合成（ASR/TTS），语音功能不可用"）。
3. 语音面板 tips 常驻一条（voiceTips 数组含 `!isDeepSeek ? localUnsupported : ""`，:439-446，首条 error 标 warn 样式）。
4. `connected` 口径：本地只要 baseUrl+model 非空就算已连接（App.tsx:4799-4801）——dummy key 也显示"已连接"，聊天确实通。
5. **缺口（主人问的"有没有提示"）**：设置→智能 的本地段（AiSettings.tsx:124-142：localBaseUrl/localModel/localVision）和语音组（:230-252）都**没有**"语音输入需要 DeepSeek Key"的说明；`aiSettings.ttsNote`（zh-CN.ts:185）只讲 TTS 回退不讲 ASR；侧栏 🎤 切语音按钮已 disabled+tooltip（AgentSidebar.tsx:2271-2272 一带），但标题栏 siri-orb 入口（App.tsx:5793-5799）不禁用——点开面板才看到报错。

### 最小 UX 修复选项（保留本地 provider 前提下）

**(a) 设置页说明一行（推荐，必做）**：`AiSettings.tsx` 本地段（:142 之后）加 `aiSettings.localVoiceNote`："本地模型可正常对话与看图；语音输入（识别）与 DeepSeek 音色需要 DeepSeek Key——切回 DeepSeek 提供方即可用语音。" 纯 i18n + 一行 JSX，零风险。
**(b) 语音面板引导（推荐）**：provider=local 时把 voiceTips 的 localUnsupported 排第一并追加动作引导（"去设置 → 智能切回 DeepSeek"，面板已有 onOpenSettings 可直达设置）；入口按钮的 disabled+tooltip 已在，无需改。
**(c) 可选**：标题栏 siri-orb 在 provider=local 时 dim+tooltip（App.tsx:5795 加 disabled 语义或 title 换 localUnsupported），避免点进去才知道。
**(d) 可选**：把"语音需要 DeepSeek"并入 dataFlow/连接段说明（zh-CN.ts:90 已有数据流向说明可顺带一句）。

**推荐**：(a)+(b)。改动 ≈2 个 i18n 键 + 2 处 JSX；无行为变更。**与全量移除对比**（一句话附录入下）：保留本地保留了"本地优先/隐私/零费用"定位与已实测可用的 local-qwen4 全链路（docs/assistant-model-e2e-report.md：127.0.0.1:3425 magpie，免费 ~438k tok、自纠能力强），代价只是语音输入在本地模式不可用——而这条边界已有清晰报错，补两条提示即达标。

---

## Ask 3 —— 语音面板最小化成状态图标

### 现状（证据）

- **组件**：语音面板是 AgentSidebar 的 voiceMode 分支返回的 `.voice-assistant > .voice-panel`（`src/AgentSidebar.tsx:2176-2245`）；固定右下角（`src/App.css:2468`，right/bottom 20px，宽 min(380px, 100vw-32)）；`body.voice-open` 时右下导航组件上移（App.css:2494-2496）。不是独立 overlay/CompanionLayer。
- **状态机已有**：面板状态点 `dotClass = (pending||pendingAsk) ? asking : speaking ? speaking : busy ? working : idle`（:2182-2185）＋ listening 徽标（:2187）；同一状态经 `onStatus` 上报 App（AgentSidebar.tsx:980-983 → App.tsx:5702 `onStatus={setVoiceStatus}`，voiceStatus 类型 "idle"|"working"|"asking"|"speaking" App.tsx:327），**标题栏 siri-orb 入口已经按这四态变色**（App.tsx:5793-5799，App.css:2519-2522）——最小化状态图标的状态机是现成的。
- **现有设置**：无面板显隐/最小化项；语音相关设置集中在 AiSettings 语音组（AiSettings.tsx:230-252：唤醒词/音色/语速/音调/敏感度等，存 aiPrefs）；`hideNavWhenAgent`（uiPrefs）只管方向舵。
- **确认/选项卡在语音模式的呈现**：pending → voice-confirm 两按钮（sb.doIt=执行 / sb.cancel，:2200-2204）；pendingAsk → voice-ask 选项按钮列表（:2205-2210）＋提示"（可以直接说选项）"（sb.canSayOption zh-CN.ts:1885）；等待时 voice-last 显示 sb.needConfirm（:1921"需要你确认：「确认」或「取消」说一声…"）。
- **语音控制现状**：没有 UI 意图识别层——handleHeard（:837）→ 近音纠正 → `isVoiceNoise` 过滤（voiceGateway.ts:15-27）→ send()，说"隐藏面板"会被当普通指令发给模型。task(view) 有 minimal 动作（tasks.ts:74）但只管工具栏/极简，不管语音面板。
- **转写现状**：面板只显示最后一条助手回复（voice-last :2194），**用户说的话（识别原文）本来就只在侧栏消息列表里有**，语音面板不显示——最小化丢失的"听到什么"信息其实很少。

### 设计选项

**(1) 状态图标常驻＋卡片自动展开（推荐）**
- 最小化态复用 siri-orb 的状态机：voice 打开且最小化时渲染一个小 orb（或直接让现有 orb 在 voice 模式不消失），四态颜色＋listening 呼吸圈＋出错红点；`pending || pendingAsk` 时自动展开完整面板（这两个状态在 :2182 已可直接判），确认/回答完自动收回；点图标手动开合。
- 设置项：`aiPrefs.voicePanelMinimized`，开关放 AiSettings 语音组（:230-252 附近加一行 seg/checkbox，i18n 2 键）。
- 语音口令：handleHeard 前置一个纯函数 `matchVoiceUiCommand`（放 voiceGateway.ts，与 isVoiceNoise 同层）："隐藏面板/收起面板/最小化/展开面板/显示面板"命中直接切本地状态，不进模型——不污染对话历史、零 token。
- 风险与缓解：麦克风状态可见性→listening 呼吸圈常驻；错误可见性→错误时强制展开或图标变红；"听到什么"→损失极小（见上），信任问题可用点击图标闪一下最近识别文本缓解。

**(2) 状态胶囊（图标＋状态词）**
- 小 pill（图标＋sb.working/speaking 等文字），信息更多、实现同样靠 voiceStatus；占屏比纯图标大。适合主人常在多屏/离屏使用时。
**(3) 面板 CSS 折叠（最小改动）**
- 面板头常驻、body max-height:0 收起，pending/pendingAsk/手动点开时撑开；不加新状态机、不加设置项。缺点：默认仍是"面板头"而非"小图标"，与主人要的形态差一档。

**推荐 (1)**：状态机（voiceStatus/onStatus）、展开触发（pending/pendingAsk）、设置挂点（aiPrefs 语音组）、语音口令挂点（handleHeard 前置纯函数）四样全部有现成落点；改动集中在 AgentSidebar 渲染分支 + App 的 orb 渲染条件 + i18n。

---

## Ask 4 —— 确认话术统一成「确认」

### 现状（证据）

- **侧栏危险确认卡**（AgentSidebar.tsx:2409-2425）：头 `sb.aiWantsTo`="AI 想执行「{name}」"（zh-CN.ts:1875）＋附注（taskConfirmNote，`src/features/batchOps.ts:1289` 起，仅 move 覆盖/shift 删除能算出说明）＋参数预览；按钮 **sb.doIt=执行**（zh-CN.ts:1903，主按钮）/ sb.locateInSheet / **sb.cancel=取消**（:1886）。
- **语音面板确认卡**（:2200-2204）：同一对键 sb.doIt=执行 / sb.cancel=取消。
- **语音提示语**：sb.needConfirm（zh-CN.ts:1921）"需要你确认：「确认」或「取消」说一声，也可以点按钮"——**提示让说「确认」，按钮却写「执行」**，这就是主人感知的不一致；sb.awaitConfirm=等待确认（:1880）。
- **应用其余确认弹窗已经是 确认/取消**：appConfirm 默认用 common.confirm=确认 / common.cancel=取消（src/appConfirm.ts:17-19；zh-CN.ts:830/:743）。
- **语音确认判定**（agent.ts:152-173 `classifyVoiceConfirm`）：确认正则 `^(确认|确定|执行|同意|可以|好的|好|是的|是|继续|开始|没问题|干吧|就这么办|行)(执行)?(吧|呀|啊|了|哦)?$` ——**「确认」和「执行」都已是合法确认词**（执行吧 也中）；否定优先（取消/不要/不行/算了…→cancel）；英文 ok/yes/confirm/proceed…。判定测试在 Node 测试里有覆盖（Y5）。
- **模型措辞来源**：系统提示词没有规定确认话术（agent.ts:226-258 规则 5 只说检查 ok/error/verify）；任务目录描述只写"需确认"（tasks.ts 多处）；确认卡挂起期间模型无额外话术注入 → 自由措辞，偶尔说"执行"。
- **守卫测试牵连**：scripts/test-ai-prompt-guard.ts 量 agent.ts/tasks.ts/toolRunner.ts/help.ts 等文件的中文行哈希（基线 audit-tools/.work/i18n/baseline_hashes.json）；**zh-CN.ts 不在覆盖面内** → 只改 i18n 按钮文案不触发守卫；改 agent.ts 提示词则必须重建基线（先例 commit 18917ed9），且 DeepSeek 前缀缓存失效一次。

### 统一方案（推荐按序）

1. **sb.doIt：执行→确认**（zh-CN.ts:1903；en-US.ts:1908 "Run"→"Confirm"）——一个键同时统一侧栏卡与语音卡，并与 sb.needConfirm、appConfirm、sb.awaitConfirm 全线对齐。**推荐**。
2. **classifyVoiceConfirm 不动**：「执行」保留为静默接受的语音别名（主人/现有用户说"执行"照样过；从确认词里删掉反而破坏现有习惯）。判定纯函数有测试，零改动。
3. **可选（模型自由文本也统一）**：在 AGENT_SYSTEM_PROMPT（或语音 voiceHint）加一句"需要用户确认时统一说『确认或取消』"——须重建 prompt-guard 基线＋前缀缓存失效一次；建议先落 1 观察，确有需要再上。
4. **核对清单**：sb.doIt（两卡共用，唯一改动点）✅；sb.cancel 已是取消 ✅；sb.aiWantsTo"想执行「name」"描述的是动作、可保留（若求极致可改"AI 想运行"，属可选）；sb.needConfirm/canSayOption/awaitConfirm ✅；appConfirm ✅；classifyVoiceConfirm ✅。

---

## 附：若将来移除本地 provider 的范围（一句话备查）

aiPrefs.ts:21-28/105-109/156-160 字段与归一化、AiSettings.tsx 本地段 :124-142 与 connOn :61-62、provider.ts 全文件、agent.ts 本地分支（:441-443 回环代理、:325/:337/:352-364、vision 过滤 :274/:322-325）、native.ts:57、src-tauri/src/lib.rs:181-228+281（loopback 白名单）、App.tsx:4781-4801、aiSettings.local* i18n 键、docs/assistant-model-e2e-report.md 的 magpie 链路；语音侧无额外牵连（ASR 本就硬挡、TTS 本就回退系统语音）。
