> **2026-12-03 起项目改名为 SheetPi**（原 SheetX）。本文是历史记录，正文里的 SheetX 指的就是现在的 SheetPi；代码内部标识（`__SHEETX__`、`com.hz.sheetx`、`sheetx.*` 存储键等）没有改，原因见 README「改名说明」。

# DeepSeek API 调研项目（2026-11-18）

> 独立调研项目，不属于已实现功能。目标是为 SheetX 的 AI 助手/语音/截图/操作能力做技术、安全、缓存与成本验证。
> 官方文档可能变化，接入前必须以[DeepSeek API Docs](https://api-docs.deepseek.com/)实际账号测试为准。

## 0. 先纠正两个概念

### 0.1 API Key 不是登录密码

- DeepSeek API Key 是 **Bearer 密钥**，用于 `Authorization: Bearer <API_KEY>`（Anthropic 兼容端点用 `x-api-key`）。
- 它不是账号密码，也不是一次登录后的 session；申请后长期有效，可创建多个、可撤销/轮换。
- 它直接产生账单和调用权限，泄露风险高于普通登录态。
- 因此不能把“扫码登录 DeepSeek 账号”当成 API Key 方案；除非官方提供 OAuth/设备码，否则没有真正安全的“扫码登录”。
- 终端用户方案不能把 API Key 打包进前端/静态站点；浏览器 Web 端不存在绝对安全的客户端密钥存储。

### 0.2 API 能力不是“猜测”

官方文档当前明确列出：

- Chat Completions / Responses / Messages 协议
- Thinking、工具调用、JSON 输出、流式输出
- Vision：`deepseek-flash` 支持图片输入
- Files API：图片、文档上传与 `file_id` 复用
- Search / Fetch、OCR、ASR、TTS
- 上下文缓存（Context Caching）
- 对话标题、用户元数据、安全审核

参考：

- [首次调用](https://api-docs.deepseek.com/)
- [Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion)
- [上下文缓存](https://api-docs.deepseek.com/guides/kv_cache)
- [Vision](https://api-docs.deepseek.com/guides/vision)
- [Files API](https://api-docs.deepseek.com/guides/files_api)
- [ASR](https://api-docs.deepseek.com/guides/asr)
- [TTS](https://api-docs.deepseek.com/guides/tts)
- [Build a Chatbot](https://api-docs.deepseek.com/guides/build_a_chatbot)

仍需验证的是：当前账号/地区/套餐是否可用、限额、价格、数据保留政策、企业合规。

## 1. 调研目标

1. 建立一份可执行的 DeepSeek API 能力矩阵（不是只看首页）。
2. 验证多轮对话、工具调用、流式、视觉、ASR/TTS、文件上传。
3. 设计“对话缓存”方案：provider 前缀缓存 + SheetX 本地会话缓存。
4. 确定 API Key 的安全存储与授权模式。
5. 设计 SheetX 工具层与危险操作确认机制。
6. 给出接入 SheetX 的 MVP 范围、成本/延迟基线、风险清单。

## 2. 能力矩阵（待逐项实测）

| 能力 | 官方入口 | SheetX 用途 | 验证点 |
|---|---|---|---|
| Chat/Responses/Messages | `/chat/completions`、`/responses`、`/anthropic/v1/messages` | 对话、分析、工具调用 | 流式、超时、错误码、上下文长度 |
| Thinking | `thinking` / `reasoning_effort` | 复杂表格分析 | 延迟/成本、是否可关闭 |
| Tool Calls | `tools` | 读写 SheetX | 参数校验、并行、错误回传 |
| JSON Output | `response_format` | 结构化操作计划 | 非法 JSON 处理 |
| Vision | `deepseek-flash` 图片输入 | 截图理解、图表识别 | 图片大小/格式、token、准确性 |
| Files | `/files` | 大表/文档/截图复用 | 文件上限、过期、隐私 |
| Search/Fetch | web tools | 外部资料辅助 | 引用返回、不可控内容 |
| OCR | `/v1/tools/ocr` | 扫描件/截图文字 | 版式、表格结构 |
| ASR | `/v1/tools/asr` | 语音提问 | WAV/Ogg、8MiB、120秒、语言 |
| TTS | `/v1/tools/tts` | 朗读回答 | 10,000字/次、语音、流式 |
| Context Cache | 自动前缀缓存 | 多轮/长文档降本 | 命中率、失效规则 |

## 3. 对话缓存：两层，不要混为一谈

### 3.1 Provider 上下文缓存

官方文档说明 Context Caching on Disk **默认开启**，无需改代码：

- 后续请求如果与历史请求有**完整匹配的前缀单元**，重叠部分可命中缓存。
- 多轮对话追加消息（A+B → A+B+C）可命中 A+B。
- 缓存是 best-effort，不保证 100%；缓存构建需要数秒，闲置数小时到数天会清理。
- 响应 `usage` 提供 `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`，可观测。

对 SheetX 的设计要求：

1. **稳定前缀**：系统提示、工具 schema、工作簿摘要尽量保持稳定，不要每轮重排。
2. **追加式消息**：不要在历史前部插入动态内容；动态上下文放末尾。
3. **工具结果瘦身**：大表结果存本地 artifact，只把摘要/引用放回上下文。
4. **避免每轮重复上传整表**：大文件用 Files API 或本地 SQL/摘要，不要重复塞入。
5. **用 `user_id` 做隔离**：不要把隐私信息放进 user_id；缓存隔离与安全审核都依赖它。
6. **记录命中率**：把 cache hit/miss 写入本地调试日志（不记录敏感正文）。

### 3.2 SheetX 本地会话缓存

Provider 缓存解决“省 token/延迟”，不解决“会话持久化”。SheetX 还需要：

- 会话列表、消息、工具调用、附件引用、工作簿版本。
- 本地存储：优先 IndexedDB；大数据/多会话再考虑 SQLite。
- **加密**：如果会话包含敏感数据，启用本地加密；密钥不放在同一明文数据库。
- **失效**：工作簿保存/修改/切换版本时，标记相关上下文过期，重新生成摘要。
- **压缩**：长会话用摘要 + 最近消息 + 工具结果引用，避免无限增长。
- **可回放**：AI 修改前保存备份/操作日志，支持撤销。

### 3.3 缓存的正确目标

- 不追求“100% 命中”，追求“重复长前缀不重复付费、长会话不爆上下文”。
- 不以缓存替代真实数据版本控制；缓存过期必须能识别。

## 4. API Key 安全方案

按运行形态分：

| 形态 | 推荐 |
|---|---|
| Tauri 桌面版 | 系统钥匙串（macOS Keychain / Windows Credential Manager）+ 本地代理；不写入业务 SQLite |
| Web 版（Chrome/Edge） | 用户每次会话输入，或本地伴随进程/代理；WebCrypto + 用户口令加密只作为折中，不能防 XSS |
| 开发/自用 | 环境变量 `DEEPSEEK_API_KEY`；不进入前端 bundle |
| 多用户/公开服务 | 服务端代理 + 账号鉴权 + 配额；绝不下发 provider key |

原则：

- 不把 API Key 写进 localStorage、普通 SQLite、日志、Git。
- 支持掩码显示、删除、轮换；调用失败 401 时提示重新授权。
- 记录费用/额度，支持用户设置上限。
- 数据上传前明确告知；敏感表格支持“仅本地/脱敏/不上传”。

## 4.5 无 Python 用户与桌面运行形态

### 4.5.1 不依赖 Python

DeepSeek API 是 HTTPS 接口；AI 操作表格的执行者是 SheetX 自己的 JS/TS/Rust 能力，不需要用户安装 Python。

- Tool Registry → 调用 Univer/SheetX 受控 API。
- Tauri 版可由 Rust 做 HTTPS 代理和 Keychain，前端只收发结构化工具消息。
- 语音/截图：浏览器/系统麦克风 + ASR，截图转图片输入 Vision；也不需要 Python。

### 4.5.2 能操作，不等于纯静态 Web 安全

| 形态 | AI 问答 | AI 操作 SheetX | 结论 |
|---|---|---|---|
| macOS/Windows 桌面版 | 可 | 可（工具层 + 确认/撤销） | 推荐 |
| Web + 本地代理 | 可 | 可 | 需要安装/启动代理，但不需要 Python |
| 纯静态 Web 直连 | 可（若 CORS 允许） | 技术上可 | **不推荐**：API Key 暴露给浏览器/XSS，CORS 可能阻断 |
| Web 服务端代理 | 可 | 可 | 需要后端账号体系，不适合纯本地 |

### 4.5.3 macOS/Windows 适配

当前是 React/Vite + Tauri 2；已有 `isTauri` 文件分支，但 Tauri 只配置了 macOS `dmg/app`，Windows 需补 NSIS/MSI；fs scope 已收窄到表格文件、已配置 CSP（2026-11-24，只过了 Rust 测试，桌面壳未运行）；文件关联 2026-11-27 已补（macOS，xlsx / csv）；签名/公证/更新仍待补。

结论：架构方向适配双平台，不需要重写；需要 `PlatformServices` 抽象 + 两平台打包/回归。桌面版优先承载 AI 操作与 Keychain/SQLite；Web 端先做只读问答/轻量模式。

详细评估见 [下一步计划.md](下一步计划.md) §12。

## 5. SheetX Tool 设计（AI 操作表格）

### 5.0 目标是完整操作 SheetX，不是问答

最终 AI 应能通过工具完成应用级完整操作，而不只是返回文字：

| 域 | 能力 |
|---|---|
| 工作簿/标签 | 新建、打开、保存、另存为、导出、关闭、切换标签 |
| 工作表 | 新建、重命名、删除、隐藏/取消隐藏、排序、激活 |
| 单元格/区域 | 读取、写入、公式、清空、复制/粘贴、填充、选择、跳转 |
| 格式 | 字体、字号、颜色、背景、对齐、换行、边框、合并、行高列宽、数字格式 |
| 数据 | 排序、筛选、文本转数值、日期提取、重复标记、条件格式、查找 |
| 汇总/图表 | 一键汇总、创建/编辑/删除图表、图表集合、图表配置 |
| 文件输出 | 保存原文件、另存为、导出；覆盖确认 |
| 多步任务 | 计划、执行、检查、暂停/继续、撤销/审计 |

“完整操作”指 SheetX 的应用能力，不是绕过系统权限：文件选择器、系统保存授权、浏览器权限弹窗仍由用户完成，AI 可触发和引导但不能绕过。只读模式只是安全开放的第一阶段，不是最终目标。

### 5.1 只读工具（先做）

- `get_active_workbook`：工作表、选区、已用范围
- `read_range`：限定行列/列，返回摘要 + 预览，不返回百万行全量
- `search_cells`、`get_formulas`
- `summarize_range`：调用现有汇总/统计
- `describe_workbook`：结构、字段类型、异常值
- `help_lookup`：帮助注册表检索

### 5.2 写入工具（后做，全部需确认）

- `write_range`、`fill_range`、`sort_range`、`format_range`
- `create_summary_sheet`、`create_chart`
- `delete_sheet`、`delete_chart`、`clear_range`
- `save_file` / `export_file`

危险等级：

| 等级 | 例子 | 交互 |
|---|---|---|
| 只读 | 读取、汇总、解释 | 可直接执行 |
| 可逆写 | 格式、单格写入 | 预览 + 可撤销 |
| 批量写 | 批量填充、排序、生成表 | 预览影响范围 + 确认 |
| 不可逆 | 删除表/图、覆盖保存、清空 | 明确确认 + 备份 + 操作日志 |

工具调用参数必须做 JSON Schema 校验，模型生成的参数不可直接执行。

## 6. 语音 / 截图 / 文件

- **Vision**：支持 JPEG/PNG/GIF/WebP、base64/URL/Files；官方限制 48MiB 请求、单图 32MiB、最多 600 张；图片 token 上限约 1024/张。
- **ASR**：WAV/Ogg、≤8MiB、≤120 秒、一次整段；适合短语音提问，不适合长会议。
- **TTS**：≤10,000 计费字符/次、30 分钟音频；支持中文。
- **Files**：图片 64MiB、PDF/Word/PPT 100MiB、文本/表格 32MiB；文件属于账号，可设置过期。
- **OCR**：扫描件/截图取字，再交给模型或本地表格。
- 截图入口：浏览器/桌面截屏 → Files API 或 inline image；需要用户确认上传范围。

## 7. 调研阶段与交付

### R0：文档与账号验证（1–2 天）

- 逐项调用官方 API，记录可用性、限额、价格、错误码。
- 建立 `docs/deepseek-capability-matrix.md`（或本文附录）。

### R1：最小对话 + 缓存实验（2–3 天）

- Chat Completions 流式；多轮 append-only。
- 测 `prompt_cache_hit_tokens`：稳定前缀 vs 动态前缀。
- 记录延迟/费用。
- 结论：前缀模板、工具 schema 放置、上下文裁剪策略。

### R2：视觉/语音/文件（2–3 天）

- 截图问答、ASR 语音提问、TTS 朗读、Files API 复用。
- 记录大小/格式/超时/失败提示。

### R3：只读 Tool 原型（3–5 天）

- 只读工具接入；帮助注册表复用。
- Mock provider 的 e2e，避免测试消耗真实 token。

### R4：完整 SheetX 操作工具（2–3 周）

- 单元格/格式/数据/汇总/图表/文件输出工具。
- 预览 + 二次确认 + 备份/撤销 + 审计日志。
- 多步 Agent 计划/暂停/恢复。
- 危险操作确认 UI。
- 只有完成 R4，才可以说“AI 具有完整操作 SheetX 的能力”。

### R5：安全评审

- Threat model：key 泄露、提示注入、数据外传、误操作、缓存污染、工具权限绕过。
- 结论写入接入决策。

## 8. 验收标准

- 能完成 10 轮多轮对话，缓存命中可观测且不重复上传整表。
- 视觉/ASR/TTS 至少各 1 条端到端 demo（真实账号/预算允许时）。
- API Key 不出现在前端 bundle、localStorage、普通 DB、日志。
- 完整操作验收：能通过工具完成“打开 → 编辑/格式 → 排序 → 汇总 → 图表 → 保存/导出”的闭环，而不只是问答。
- 所有写操作有 dry-run/预览；删除/覆盖/批量写必须确认。
- 断网/401/限流/超时有明确提示，不损坏文档。
- Mock e2e 可重复运行，不依赖真实 API。

## 9. 待决策

1. Web 还是 Tauri 优先？决定 Key/数据库/百万行上限。
2. 是否允许把整表上传？还是只上传选区/摘要/文件引用？
3. 语音/截图是否为 MVP 必须项？
4. 对话存储加密强度与用户口令策略。
5. 是否接受第三方 ASR/TTS/视觉作为 DeepSeek 不可用时的降级。

## 9.5 当前落地状态（2026-11-19 初版，2026-11-26 更新；2026-11-30 语音一项随实时对话改版更新）

- 工具层已收口为任务制：`get_context`、`describe_sheet`、`task`、`ask_user`、`skill_op`、`screenshot`、`capture_page`、`read_page_image` 共 8 个工具，任务目录 49 个（read/write/danger）；汇总/图表/SQL/页面/公式等已覆盖。
- 权限三档：问答（只读）/ 审批（写前确认）/ 自主（自动，但删除/保存等不可逆任务一律确认——2026-11-24 修复后删除类确认不可绕过）。
- API Key 以 AES-GCM 加密保存（网页版 CryptoKey 在 IndexedDB；桌面版把加密密钥的原始字节和密文都存在应用自己的数据里，不经过系统钥匙串——2026-11-27 用户明确不要依赖钥匙串），可清除、不写日志；对话存 IndexedDB（`src/chatStore.ts`），支持压缩与清除。
- 视觉/语音 UI 已接：截图/框选/粘贴图片走 vision；DeepSeek TTS/ASR + 语音面板（2026-11-26 语音完成第一轮运行验证，修掉 4 个缺陷；当时「实时对话」还经本机语音网关、令牌默认强制，2026-11-30 网关移除、实时对话改走页面内监听且播报期间可打断，见《语音助手方案.md》§12、§14）。
- 真实模型复测已做（2026-11-24，deepseek-flash：12 场景 56 请求 0 崩溃，另抽查 4 场景 23 请求 0 崩溃）。
- 尚未实现：Rust 侧 HTTP 代理、完整多步计划卡。（原来计划“桌面版把 Key 放系统钥匙串”，2026-11-27 用户决定不依赖钥匙串，桌面版改为存在应用自己的数据里。）

## 10. 与主计划的关系

- 本文是 [下一步计划.md](下一步计划.md) 的第 3 项独立调研。
- 主计划只保留结论和阶段；API 细节、缓存实验、密钥威胁模型以本文为准。
- 未完成 R0/R1 前，不把 AI 写入能力写进已实现功能。
