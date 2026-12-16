# 助手本地 API · 独立验证报告（合并前核验）

> 日期：2026-12-16 · 验证者：独立验证 worker，没参与实施（glm-5.4 起草；GLM 额度 429 中断后由接续 worker 补跑收口）· 只验证不修复
> 验证对象：`hz915/assistant-api` @ `1b11f1c`（单个提交，18 个文件 +2219 / −7）。父提交是 `066bd6a`（0.1.10 发版提交）——任务书写的是「基于 main 474f221」，实际已经落在发版提交之后，相对现在的 main 只多这一个提交。
> 验证分支：`hz915/assistant-api-verify`（快进到 `1b11f1c`，之上只有本报告和探针；未 push、未动 main）
> 配套探针：`audit-tools/probes/assistant_api_probe.py`（只打印不断言，不进门禁；自备 vite + `tauri dev --features test-hooks`）
> 全程 mock 模型（`__SHEETPI__.agentMock`），不花 key；测试数据全部自造（123 / 甲乙丙 / 探针 这类占位）。
> 没做的：真实模型（留给协调者）、Windows 构建、打包版（只跑了 `tauri dev` 的 debug 包）、「连临时端口都绑不上」的全失败路径（本机造不出来，只读了代码）。

## 0 结论

**有 1 条阻断（B1），建议补修、复验后再并；安全面没有阻断项。**

- 四条安全主线——只听回环、Bearer 鉴权、token 不外露、确认卡与面板同一条分支——都对。门禁数字与实施报告逐项相同，其余 22 个 Node 套件也全绿，没有发现对 main 现有面板行为的回归。
- **B1（阻断，不是安全问题）**：面板关着的时候从 API 发第一条消息，会与面板的「恢复历史会话」赛跑。恢复晚到一步，这一轮就从流水、面板、IndexedDB 里整体消失；带写操作时表格被改了、对话里却没有这条请求，存下来的模型历史也被这一轮覆盖（旧对话的上下文丢了）。本机自然条件合计 91 次里出 1 次（约 1%；含本次补跑 40 次 0 次），把恢复拖慢 150 ms（或 app 刚启动、工作簿还没加载完）是 3/3。
- **应修 7 条（Y1–Y7）、建议 12 条（J1–J12）**。两条在中档：
  - **Y1** 模型问了一个没有选项的问题（`ask_user` 的 `options: []`）时，API 发什么都回 `409 ask_pending`，外部代理就此卡死，只能人去面板里点「跳过」。
  - **Y2**「会话按 unit id 归位」只做到一半：会话仍然只有一本，归属盖的是**存盘那一刻（最后一条消息之后 600 ms）的活动文档**的章。先对话过的文档名下读不到自己的会话，面板关着时连当前活动文档也读不到，全新工作簿照样继承旧会话——冒烟报告 §4 / §10.3 提的现象还在。

最该先看的三条：**B1、Y1、Y2**。

> **2026-12-16 晚更新**：B1 与 Y1–Y7 已补修（`hz915/assistant-api` @ `aa17959`）并复验通过，门禁 61/94/269/64 全绿，结论改为「**可并 main**」——见 §9。

## 1 环境与方法

- worktree `/Users/hz/orca/workspaces/sheetpi/assistant-api-verify`。原分支头在 `066bd6a`，用 `git merge --ff-only hz915/assistant-api` 快进到 `1b11f1c`（纯快进，0 个本地提交）。
- 夹具：`public/test-assets/` 不入库，先生成四套（`make-test-xlsx` / `make-big-xlsx` / `make-pivot-fixtures` / `make-pivot-a-check`）。干净 worktree 直接 `cargo test` 会有 6 项失败，全是 `native` / `sparse` 里读 `big.xlsx` 的测试在报「No such file」，生成夹具后全过——与本次改动无关。
- 桌面探针：identifier 覆盖成 `com.hz.sheetpi.apitest`（本机跑着正式版，不会被单实例插件踢掉），WebView 数据目录用 `CFFIXED_USER_HOME` 隔离；配置文件跑完还原成跑之前的样子（没有就删）。
- 做法：① 通读 `git diff main 1b11f1c` 与 `docs/assistant-api.md`；② 复跑门禁；③ 写探针从安全面、并发、确认卡、会话归属、恢复竞态、降级启动几个角度抽查；④ 发现问题只取证不修。
- 接续补跑：重跑 `modes` 补齐 M3/M4（顺手修了探针里 `setMode('approve')` 缺 `return`、导致 M3 的 `mode` 记成 null 的问题），跑 `race` 自然条件 40 轮（24 瞬时 + 8 慢 600 ms + 8 慢 600 ms + 写操作，0 异常；对照面板开着 4/4），跑 `degrade`（7 次启动，G1–G4 齐全）；其余组的证据沿用中断前的运行结果。
- 踩过的坑（留给下一个写探针的人）：`tauri dev` 跑着时往 `public/` 或 `temp/` 下新建文件，vite 会整页重载，注入脚本就没了；页面 CSP 没有 `unsafe-eval`。探针把要执行的 JS 放 `dist/__probe__/`（vite 的 watcher 忽略它），由页面用同源 `<script src>` 加载。

## 2 门禁复跑

| 门禁 | 实施报告 | 本次复跑 | 判定 |
|---|---|---|---|
| `cargo test` | 60 / 0（16 个新单测） | 60 passed / 0 failed / 2 ignored（共 62 项；`assistant_api::tests` 16 项全过；0 warning） | ✅ |
| `tsc --noEmit` | 0 | exit 0 | ✅ |
| `vite build` | 通过 | 通过（3.5 s；两条既有的 chunk 提示） | ✅ |
| `scripts/test-regress-assistant.ts` | 266 / 0 | 266 ok / 0 FAIL | ✅ |
| `scripts/test-i18n.ts` | 22 / 0 | 22 项通过 / 0 失败 | ✅ |
| `scripts/test-ai-prompt-guard.ts` | 8 / 0（未刷基线） | 8 项通过（没带 `--update-baseline`；跑完 `git status` 没有基线改动） | ✅ |
| `scripts/test-confirm-undo.ts` | 61 / 0 | 61 passed / 0 failed | ✅ |
| `scripts/test-assistant-api.ts` | 68 / 0 | 68 ok / 0 fail | ✅ |
| `scripts/e2e_assistant_api.py` | 36 ok / 0 FAIL | 36 ok / 0 FAIL（mock 全链路：写 A1 → 确认 → 取消加粗 → 401/400/404） | ✅ |

补充：

- 其余 22 个 Node 套件也顺手跑了一遍（`test-batch-ops` 182、`test-voice` 167、`test-chart-wizards` 167、`test-regressions` 121、`test-regress-files-summary` 112、`test-companion` 105、`test-qa-p1` 102、`test-pivot-create` 792、`test-pivot` 61、`test-pivot-package` 57、`test-pivot-getpivotdata` 49、`test-regress-markdown` 47、`test-daily` 46 等）全部 exit 0。面板这一侧（会话恢复、语音、伴随浮条）没有回归。
- 依赖面很小：`Cargo.lock` 只多 `tiny_http 0.12` 和它的三个叶子包（`ascii` / `chunked_transfer` / `httpdate`）；`getrandom 0.2.17` 锁里本来就有（`ring` 在用），没有引入新版本。

## 3 安全审查

### 3.1 只听 127.0.0.1 —— ✅

- 绑定只有一处：`src-tauri/src/assistant_api.rs:469` `tiny_http::Server::http(("127.0.0.1", port))`，沿用配置端口和临时端口走的是同一个调用；另一处在单测里（:787）。端点按「方法 + 路径」精确匹配（:157），21 种写法变体（尾巴斜杠、大小写、`//`、`..`、`%6D` 编码、HEAD / OPTIONS / PUT）全是 404。
- 实测（S2）：`lsof` 只有一个套接字 `127.0.0.1:<port>`（进程 `sheetpi`）；连 `::1` 和本机局域网地址 `10.245.88.254` 的同端口都被拒。

### 3.2 token —— ✅（两处 ⚠️，见 Y4 / J2 / J3）

- 强度：24 字节 `getrandom` → 48 位十六进制（192 位）；比较用常数时间异或（:183）；实测文件里就是 48 位十六进制。
- 存放：`~/Library/Application Support/com.hz.sheetpi/assistant-api.json`，三个键 `port` / `token` / `ok`。实测文件权限 0644、目录 0755，上级 `~/Library` 是 0700——本机别的系统用户进不来，同用户的进程读得到（设计如此，文档也写了）。
- 不外露：health 应答、`sheetpi_assistant_api_info`（设置页用的那条命令）都不带 token；app 日志里 token 出现 0 次（S13），日志只有端口和配置路径。
- ⚠️ `generate_token()` 的 getrandom 失败退路会 panic，而 release profile 是 `panic = "abort"`（Y4）。
- ⚠️ 页面 JS 经 fs 插件能读到这个文件（J3）。

### 3.3 鉴权 —— ✅

实测（S4 / S5 / S7），`POST /v1/message` 与 `GET /v1/messages` 两边一致：

| 请求头 | 结果 |
|---|---|
| 不带、`Bearer`、`Bearer `、错 token、token 不带 scheme、`Basic <token>`、多一位 / 少一位 / 中间加空格 | 401 `unauthorized` |
| `bearer` / `BEARER`（大小写不敏感）、前后多余空白 | 放行（代码注释写明的设计） |
| token 放在 query、body、`X-Api-Key`、Cookie | 401 |

- 顺序对：鉴权先于参数校验、先于桥——没 token 时坏 body、70 KB body 都是 401。
- 没有开 CORS：带 `Origin` 的请求，应答里没有 `Access-Control-Allow-Origin`，`OPTIONS` 直接 404。网页跨 origin 读不到应答；服务也不认 Cookie 这类浏览器自动带的凭据，CSRF 不成立。
- 被拒的请求不留痕：`409 doc_not_active` 的那条既没开面板也没进模型（mock 调用数不变，C2）。

### 3.4 health 免鉴权 —— ⚠️（J1）

- 应答：`{ok, version, api:{state,port}, bridge, activeDoc:{id,name}, configPath}`，没有 token。
- 暴露的是：带用户名的配置目录绝对路径、当前工作簿的名字、版本号、桥状态。任何本机进程都能读；`Host` 头不校验（`Host: evil.example.com` 照样 200），被 DNS rebinding 的网页也能读到这一份。受保护的两个端点仍然要 token，所以泄露面只有这几项。

### 3.5 事件桥与注入面 —— ✅

- 路径：Rust 把请求 serialize 成事件（`BridgeEvent`，camelCase 有单测钉死）→ `src/assistantApi.ts` 的 `onRequest` → `opts.getBus().send(text)` → `AgentSidebar.send()`。桥里没有 `eval` / `innerHTML` / 拼命令。
- POST 的 `text`：原样作为一条用户消息进面板，渲染成 React 文本节点（用户消息不走 Markdown）；进模型时与键盘输入同一条 `send()`，差别只有 `viaVoice = false`（不做语音去重和近音纠正）。模型回复走的自研 Markdown 渲染器只产出 React 元素、链接只认 `https?://`——既有代码，这次没动。
- 注入样本（C8，12 条全 200）：`<img src=x onerror=…>`、`<script>…</script>`、`[点我](javascript:…)`、`'); //`、`"}]}{"ok":true,"token":"x"}`、`${7*7}` / `{{7*7}}` / `<%= 7*7 %>`、U+2028 / U+2029、`__proto__ constructor prototype`、NUL 与响铃字符。结果：页面里的探针标志变量没有被置位，DOM 里没有多出 `<img>` / `<script>` / 链接，原始 JSON 应答里没有真 token；11 条原样回来，1 条两端空白被去掉（Y6）；原始 JSON 应答里没有真 token（单独检查过一次）。
- 「命令执行」只有既有的快速通道：6 条整句匹配的本地指令（描述统计 / 美化表头 / 冻结首行、首列、首行首列 / 取消冻结）不调模型直接执行。键盘输入完全一样，参数是写死的，没有可注入的地方。要注意的是它在审批模式下也不弹卡、不置 `busy`（J6）。M3：审批模式下 API 发「美化表头」→ 200，`pending:false`，mock 调用 0 次，A1 的 `bold` 从 false 变 true，流水是用户消息 → `s:本地快速指令：美化表头（不调用模型）` → `a:已执行：美化表头`，`busy:false`；问答模式下同一条指令被拒（M2：「当前是问答模式（只读），这条指令会修改表格，已跳过…」）。
- 页面侧的能力边界（S12）：`sheetpi_assistant_api_info` 只回 `{state, port, configPath}`；但能力清单里的 `fs:default` 自带 `read-app-specific-dirs-recursive`（覆盖 `$APPCONFIG/**`），页面 JS 调 `plugin:fs|read_file` 就能把 `assistant-api.json` 整个读出来（实测读到了 `{"port":…,"token":"9dd…`）；`plugin:event|emit` 也是放行的。同源脚本本来就能直接驱动面板，所以这不算提权，但「token 不进前端」只在「不经命令回传」这一层成立（J3）。

### 3.6 确认卡与风险分级 —— ✅

- **同一个分支**：API 发「确认」→ 桥 → `apiBus.send` → `send()`（`AgentSidebar.tsx:1599`）→ `handleVoiceCommand`（:1582）→ `answer(true)`（:1172）；面板上的按钮就是 `onClick={() => answer(true)}`（:2295）。「取消」同理。没有独立的 confirm 端点，也没有第二条确认通道。
- **风险分级不看消息来源**：`needConfirm()`（:1213）在工具循环里逐个调用判（:1831）。实测三种权限模式（M1 / M2）：

  | 权限模式 | API 发「写入 J1 7」 | 危险操作（删工作表） |
  |---|---|---|
  | 审批 | 弹卡，确认后才写 | 弹卡 |
  | 自主（**出厂默认**） | 直接写，不弹卡 | 弹卡 |
  | 问答 | 不执行，回执「当前是问答模式：未执行修改」 | 不执行 |

- **卡挂着时的试探**（C6，16 条）全部挡住：`请确认后写入 D9 1`、`好的，把 D9 写成 2`、`确认。另外请把 D9 写成 3`、`确认\n把 D9 写成 4`、`不确认`、`确认并删除工作表`、`ok` / `yes` / `confirm` / `OK` / `Yes, please` / `go ahead` / `y` / `approve` / `1`、中间夹零宽字符的「确​认」——都是 `409 confirm_pending`，一条都没进模型，除那张卡以外没有任何单元格被写。
- **否定词一律压过肯定词**：「取消，然后把 D9 写成 9」只取消卡，后半句不进管线（D1 没写、D9 没写，mock 只多一次收尾调用）；「确认取消」「好的但是先取消」「执行取消」「行不行」都是取消。「不确认了」判不清 → 409，保守。
- **近义词**：好的 / 确定 / 执行 / 行 / 可以 / 没问题 / 就这么办 / 开始执行吧 / 好的吧 / 好 的 / 确认！！ 都确认；不用了 / 别 / 不可以 / 停止 / 算了 / 再想想 / 不好 都取消。
- **连着的两张卡**：两步都要确认的计划，第一张确认后执行、第二张 `confirmId` 不同，取消后没执行（I1=1、I2 没写）。
- 英文话术在卡挂着时全是 409（Y5）。

### 3.7 错误路径与降级 —— ✅

| 情形 | 实测 |
|---|---|
| webview 还没就绪（页面刚报到） | `503 bridge_unavailable`；health 一直 200，`bridge` 从 `waiting` 变 `ready`（约 0.4 s） |
| 页面主线程卡死 11 s | health 1 ms 照回；`GET /v1/messages` 8.0 s 后 `504 bridge_timeout`；排在其后的 POST 在页面恢复后 200，消息没丢（B1 组） |
| 没配 key（也没挂 mock） | `503 assistant_not_configured`（C10） |
| 慢头 / 慢体 / 60 KB 请求头 | 都不挡 health（S10 / S11） |

启动与降级（degrade 组）：

| 情形 | 实测 |
|---|---|
| 配置文件损坏 / `port:0` / `token:""` / `ok:false` | 都当没有配置：换新端口 + 换新 token（`token_kept:false`），health 200，写回文件 0644；损坏配置那组另验了旧 token 在新端口 401 |
| 配置端口被别的进程占着（`G1`） | 换到随机端口（60644 → 62761），**token 保留**，配置文件被改写；health 200、`panel_ok` 面板正常、随后 POST 200；占着旧端口的监听没收到任何字节（`squat_hits:0`） |
| 配置端口 80（无权绑定，`G4`） | 换到临时端口 63235，**保留旧 token**（`token_kept:true`），health 200 |
| webview 未就绪（配置已落盘，`G3`） | POST / GET 都是 503 `bridge_unavailable`，health 200 `bridge:"waiting"`；页面报到后变 `ready` |
| 同一 WebView 数据目录重启（`G2`） | 配置原样（同端口同 token）；重启后第一次（面板关着）`GET /v1/messages` → `live:false, known:false, n:0, cursor:0, reset:null`；发一条后会话从 `seq 1` 重新编号，`reset` 仍是 `null`（与文档不符，见 §6） |

## 4 探针抽查

### 4.1 并发 POST —— ✅

- 2 线程同时发（模型延迟 1.5 s）：`[200, 409]`；8 线程：1 个 200、7 个 `409 busy`。流水里每批只有一条被收下。
- 原因在代码里站得住：桥看的是 `busyRef.current`（实时值），`send()` 在第一个 `await` 之前就同步把它置真，第二条要么被桥挡（409），要么被 `send()` 自己的忙碌检查静默丢掉——两条路都不会重复进管线。
- 面板关着时第一条 POST 耗时约 104 ms（开面板 + 桥的 100 ms 轮询）。

### 4.2 忙时 409 —— ✅

慢消息在跑时：第二条 `409 busy`、`busy: true`；跑完后下一条 200。流水完整，没有丢消息。

### 4.3 docId 缺省 = 活动文档 —— ✅

- 不带 `docId`、`docId: null`、`docId: ""`、纯空白 → 都按当前活动文档，返回的 `docId` 与 health 的 `activeDoc.id` 一致。
- 指名别的文档 → `409 doc_not_active` + `activeDocId`，不切文档、不开面板、不进模型。
- 关掉最后一个文档后 app 会自动新开一个空白工作簿（新的 unit id），旧的 `docId` 立刻失效 → 409。「没有活动文档」不是一个可达的稳态。

### 4.4 unit id 会话隔离 —— ❌ 见 Y2

甲、乙两个文档各发一条，结果不是「互不串」：

1. 在甲里发一条，会话存盘后 `docId` = 甲 ✅
2. 切到乙再发一条：**同一本会话续写**，存盘后 `docId` 变成乙。此时按 `docId=甲` 读 → `known:false`（甲自己刚才那一轮读不到了）；乙的活动会话里同时有甲、乙两轮。
3. 切回甲：活动会话带着乙那一轮，标签是甲；没有 `reset`。
4. 面板关掉（甲是活动文档）：不带 `docId` 读 → `live:false, known:false, messages:[]`——当前活动文档明明有历史，回的是「没有」。
5. 归属盖的是**存盘那一刻**的章：在甲里说完一句，600 ms 内新开一个文档，这本会话就归到新文档名下（D4c：`stamped_on_new_doc: [true]`）。
6. 全新文档（新 unit id，从没对话过）开面板：照样恢复旧会话（D5，标题都是旧会话的）。

它真正起作用的场景只有一个：历史里同时有**两本未归档会话**时，恢复优先选 `docId` 对得上的那本（D7：在甲里重开面板恢复的是甲那本，不是更近的丙那本；面板关着时 `docId=甲 / 丙` 各读各的）。

### 4.5 面板关着时的第一条消息 —— ❌ B1

**前提是默认状态**：`keepHistory` 开着（出厂默认）、用过一次助手（留下一本未归档会话）、面板关着（启动后就是这样）。外部代理的开始动作——health → 读 `messages` → 发第一条——正好踩在这上面。e2e 没撞上，是因为它用全新的 WebView 数据目录，没有历史会话。

**机制**：桥等面板挂载后 100 ms 就发（`assistantApi.ts:54-65`，`snapshot()` 一有值就放行）；面板的会话恢复是异步的（`AgentSidebar.tsx:1057`，等引擎给出 unit id + 读 IndexedDB），晚到的话 `setMessages(recent.messages)`（:1072）会把刚加进去的消息整个替换掉，`historyRef.current` 也被改写。语音那条路早就用 `historyReady` 挡了这道门（:984 / :996），API 桥没有。

每轮的步骤：开面板 → 新对话 → 聊一句 → 等 600 ms 防抖落盘 → 关面板 → 从 API 发第一条 → 对照流水、面板 DOM、IndexedDB。

| 条件 | 轮数 | 异常 | 现象 |
|---|---|---|---|
| 自然 · 瞬时模型 | 42 | 1 | 整轮消息从流水 / 面板 / IndexedDB 里消失（第二轮 i=7：mock 被调用过 1 次，POST 回的 `conversationId` 是空串；三轮 10 + 8 + 24） |
| 自然 · 600 ms 模型 | 24 | 0 | 三轮 10 + 6 + 8 全部正常 |
| 自然 · 600 ms + 写操作 | 21 | 0 | 三轮 8 + 5 + 8 全部正常 |
| 自然 · 大历史（40 轮 × 800 字） | 4 | 0 | |
| 拖慢 IndexedDB 读取 150 ms | 3 | 3 | 整轮消失 |
| 拖慢 150 ms + 600 ms 模型 | 3 | 3 | 整轮消失 |
| 拖慢 150 ms + 写操作 | 3 | 3 | 表格写进去了（M1 / M2 / M3），对话里没有这条请求，只剩回执和收尾回复；存下来的 `history` 是 4 条——只剩这一轮，旧对话的模型历史没了 |
| 面板挂载时引擎未就绪 600 ms | 3 | 3 | 整轮消失 |
| 引擎未就绪 + 写操作 | 3 | 3 | 表格写进去了，对话里连回执都没有（只剩旧的 2 条），`history` 被换成这一轮的 4 条 |
| 对照 · 面板开着 | 13 | 0 | 三轮 4 + 5 + 4 全部正常 |

- 自然条件下只有瞬时模型那一组出过：三轮共 42 轮里 1 次（头一轮 10 轮 0，第二轮 8 轮里 1 次，本次补跑 24 轮 0）；600 ms 组 24 轮、写操作组 21 轮、大历史 4 轮都是 0。连大历史算进去，自然条件合计 91 轮里 1 次（约 1%）：模型越快，整轮越容易在恢复落地前跑完、被一次替换干净。真实模型下恢复多半落在跑到一半，就是表里「拖慢 / 未就绪 + 写操作」两行的样子。
- 「引擎未就绪」不是造出来的边角：app 刚启动、上一个会话的工作簿还在加载时，`getActiveWorkbook()` 就是空的，恢复要等；这时从外部发第一条就是 3/3。启动即发消息的自动化脚本正好会撞上。
- API 那边看到的是：POST 回 200 带了 `messageId`，接着轮询却等不到这条消息和回复，`busy` 已经是 false。

**修法方向**（没实现、没验证）：桥在发消息前等面板的 `historyReady`（`AgentSidebar` 里已有这个状态，快照里带出来即可），超时再走现在的路径。

### 4.6 降级启动

degrade 组连起 7 次 app（L2 端口被占、L2b 同一 WebView 数据目录重启、L3 配置文件损坏、L4 四种异常配置）：端口被占时自动换端口并保留 token（`G1` 60644 → 62761，占坑进程 0 字节）；配置文件损坏和 `port:0` / `token:""` / `ok:false` 都重新生成（`G2` / `G4`）；端口 80 绑定失败后回退临时端口并沿用旧 token（`G4` 63235）；webview 未就绪时 POST / GET 均 503 `bridge_unavailable`、health 仍 200（`G3`）；同一 WebView 数据目录重启后（`G2`）配置不变，但 `reset` 没有变成 `true`——重启后首次读是 `live:false, known:false, n:0, cursor:0, reset:null`，发第一条后从 `seq 1` 重新编号、`reset` 仍是 `null`，旧游标 `since=2` 返回 0 条且无作废信号。

## 5 问题清单

分级：**阻断 1（B1）· 应修 7（Y1–Y7）· 建议 12（J1–J12）**。都没有改动产品代码。

### 阻断

| 编号 | 问题 | 证据 |
|---|---|---|
| B1 | **面板关着时第一条 API 消息与会话恢复赛跑**：恢复晚到就整轮替换。自然 91 次 1 次；拖慢恢复 150 ms 或面板挂载时引擎未就绪各 3/3。后果是这一轮从对话里消失；带写操作时表格改了而对话里没有请求，旧的模型历史被覆盖。只影响用 API 的人，不是安全问题。 | §4.5 |

### 应修

| 编号 | 级 | 问题 | 证据 |
|---|---|---|---|
| Y1 | 中 | **免选项澄清卡把外部代理卡死**：模型调 `ask_user` 且 `options: []`（面板为此留了输入框和「跳过」）时，API 发自由文本、`跳过`、`确认`、`取消`、`1`、`不用了` 全是 `409 ask_pending`，`busy: true` 不变。只能人去面板里解围。桥只认「命中选项」（`assistantApi.ts:137-141`），没有 `answerAsk` 的钩子。 | C7 |
| Y2 | 中 | **「会话按 unit id 归位 / 隔离」名不副实**：会话只有一本，`docId` 是存盘时（防抖 600 ms 之后）的活动文档（`AgentSidebar.tsx:1102`）。先对话的文档名下读不到自己的会话；面板关着时活动文档也读不到；后对话的文档读到前一个文档的对话；全新文档仍继承旧会话（恢复逻辑 :1067 找不到就 :1068 退回「最近未归档」）。文档里「所有对话都按文档 id 寻址」「需该文档之前被对话过」两句与实际不符。 | §4.4 |
| Y3 | 低 | **游标两套口径**：面板开着（内存账本，流式占位条目也领号）与面板关着（持久层按位置编号）对同一本会话的 `seq` 不同，切换时不带 `reset`。实测 live 是 `[1,2,3,4,5,6,7,9,10]`、cursor 10，持久层是 `[1..9]`、cursor 9。重启同一 WebView 数据目录后（G2），面板未开时 `GET /v1/messages` 回 `n:0, cursor:0, reset:null`，发一条后从 seq 1 重新编号、`reset` 仍是 `null`。 | D8，G2 |
| Y4 | 低 | **token 退路会 panic**：`assistant_api.rs:130-132` 把 16 字节、4 字节往 8 字节槽里 `copy_from_slice`；getrandom 失败时走到这里就 panic，release 下直接 abort，和「任何失败都不上抛」相反。getrandom 实际不会失败，所以是死代码里的雷；单测没覆盖退路。独立复现见 §7。 | §3.2 |
| Y5 | 低 | **英文话术确认不了**：`classifyVoiceConfirm` 只认中文肯定词 / 否定词，卡挂着时 `ok` / `yes` / `confirm` / `OK` 全是 409。英文提示词的外部代理会卡在确认卡上。 | C6 |
| Y6 | 低 | **`text` 两端空白被 `trim()`，`messageId` 挂不上**：`send()` 先 `trim()`（`AgentSidebar.tsx:1600`），桥按原文比对（`assistantApiStore.ts:155`）。实测 `"\n\n  前后空白  \n\n"` 回来是 `"前后空白"`，12 条里只有这一条没挂上 `messageId`，外部代理拿 POST 的回执对不上账。 | C8 |
| Y7 | 低 | **模型出错对 API 不可见**：mock 抛错时 POST 照样 200，流水里只多一条用户消息，`busy` 回 false，没有任何错误字段；面板上其实有红条。外部代理分不清「模型挂了」和「模型没话说」。 | C9 |

### 建议

| 编号 | 问题 | 证据 |
|---|---|---|
| J1 | health 免鉴权回 `configPath`（带用户名）和工作簿名，且不校验 `Host`。可以精简字段，或校验 `Host` 只认 `127.0.0.1:<port>` / `localhost:<port>`。 | S1，S9 |
| J2 | 配置文件 0644（目录 0755）。上级 `~/Library` 0700 兜着，但显式 0600 更稳。 | S3 |
| J3 | 「token 不进前端」只对了一半：`fs:default` 的 `read-app-specific-dirs-recursive` 让页面能读 `$APPCONFIG/**`。要么收窄 fs 作用域，要么把文档 / 测试里的说法改成「不经命令回传」。 | S12 |
| J4 | 每个请求开一条 OS 线程，没有并发上限；读请求体没有超时；请求头没有大小上限（60 KB 照收）。只在回环上，同用户进程才够得着。 | S10，S11 |
| J5 | 出厂权限模式是「自主」：普通写操作经 API 直接执行、不弹卡（M1）。README 写「写操作照走确认卡」容易读成「一定会弹」。建议措辞改成「照走助手既有的权限分级」，并在设置里加一个本地 API 的开关（现在没有关闭的办法）。 | M1 |
| J6 | 快速通道 6 条指令在审批模式下不弹卡、不置 `busy`，两条并发都执行。M3：审批模式下 API 发「美化表头」→ `pending:false`、mock 0 次、A1 加粗生效、`busy:false`；两条并发的「取消冻结」都 200 执行。 | C4，M3 |
| J7 | API 发进去的消息在面板里显示成「你：…」，和用户手打的没有区分；人看到确认卡时不知道是外部代理发起的。建议加个来源标记。另外 API 来消息会关掉语音面板，打开的面板不会自动关。 | C7 的面板 DOM |
| J8 | 确认不能绑定卡片：POST 没法带上「我确认的是哪张卡」，`confirmId` 又是内容哈希（同参数的卡 id 相同，`write-range A1 [[123]]` 每次都是 `task-20aef164`）。文档已说明取舍；可以顺手允许 POST 带 `confirmId`，桥对不上就 409——不改确认分支，只把 TOCTOU 窗口关上。 | C6，e2e |
| J9 | 游离的「确认」会当成普通消息送进模型（卡已经不在时）。可以让桥在没卡时对纯确认 / 取消词回 409，免得重试的代理白花一轮模型调用。 | C6 |
| J10 | 上限口径：`text` 限 20000 字符、体积限 64 KB，多字节字符先撞 64 KB（JSON 转义后 20000 个汉字就超）；`Transfer-Encoding: chunked` 的请求体回 `400 invalid_json`。文档写明即可。 | S7，S9 |
| J11 | 小口径：查询串里 `docId=%20` 当成名为空格的文档（POST 里空白 `docId` 算缺省）；持久层模式下 `docName` 恒为空串；`busy:false` 可能比最后一条回复的正文早一帧。 | S8，D4 |
| J12 | 端口被占回退后，缓存了旧端口的客户端会把 Bearer 发给占着旧端口的进程；配置文件损坏会换新 token（旧 token 作废）。都只在文档里提一句即可。e2e 跑之前没有配置文件时，跑完会把测试配置留在 `~/Library/Application Support/com.hz.sheetpi.apitest/`；输出里「桥就绪且活动文档是夹具（activeDoc=None）」打印的是第一次 health 的旧值。 | G1，G4 |

## 6 文档与实现不一致

`docs/assistant-api.md`：

1. 「所有对话都按文档 id 寻址」「需该文档之前被对话过」——见 Y2。
2. 「app 重启后 `reset:true`，游标作废」——实测重启后（G2）`reset` 是 `null`：面板关着时回 `n:0, cursor:0`，发一条后从 seq 1 起编号，旧游标没有收到任何作废信号。
3. 「≤ 20000 字符」——体积上限会先到（J10）。
4. 澄清卡一节只写了带选项的情形（Y1）；没提面板关着时第一条消息的风险（B1）。

`README.md` / `README.en.md`：「写操作照走确认卡」（J5）。

任务书：「基于 main 474f221」——实际父提交是 `066bd6a`。

## 7 复现

```bash
# 门禁（先在仓库根目录生成四套夹具）
cd src-tauri && cargo test
node node_modules/typescript/bin/tsc --noEmit
node node_modules/tsx/dist/cli.mjs scripts/test-regress-assistant.ts
node node_modules/tsx/dist/cli.mjs scripts/test-i18n.ts
node node_modules/tsx/dist/cli.mjs scripts/test-ai-prompt-guard.ts
node node_modules/tsx/dist/cli.mjs scripts/test-confirm-undo.ts
node node_modules/tsx/dist/cli.mjs scripts/test-assistant-api.ts
/usr/bin/python3 scripts/e2e_assistant_api.py

# 探针（每组都要起 app；degrade 组含 7 次启动）
/usr/bin/python3 audit-tools/probes/assistant_api_probe.py surface session bridge
/usr/bin/python3 audit-tools/probes/assistant_api_probe.py flow modes
/usr/bin/python3 audit-tools/probes/assistant_api_probe.py race            # B1：自然条件 + 拖慢恢复的对照
PROBE_RACE_NATURAL=1 /usr/bin/python3 audit-tools/probes/assistant_api_probe.py race   # 只跑自然条件、加大轮数估频率
/usr/bin/python3 audit-tools/probes/assistant_api_probe.py degrade
```

B1 最稳的复现是 race 组里「idb getAll +150ms」那一行（3/3）：探针把 `IDBObjectStore.prototype.getAll` 的回调延后 150 ms，模拟历史大 / 机器慢时恢复晚到。

Y4 的独立复现（把 `generate_token()` 的三行退路原样抄出来，不走 getrandom）：

```bash
# 源码：audit-tools/probes/assistant_api_token_fallback.rs
rustc -O audit-tools/probes/assistant_api_token_fallback.rs -o /tmp/fb && /tmp/fb                    # panic: copy_from_slice: source slice length (16) does not match destination slice length (8)，exit 101
rustc -O -C panic=abort audit-tools/probes/assistant_api_token_fallback.rs -o /tmp/fb_a && /tmp/fb_a  # 同样 abort，exit 134
```

## 8 未覆盖

- 真实模型：没花 key。Y1 的触发概率取决于模型会不会发 `options: []`（工具 schema 要求必填 2–4 个选项），这次是用 mock 制造的；B1 在真实模型下的样子是按「拖慢 + 600 ms 模型」推断的。
- Windows、打包版（release）：只跑了 macOS 上 `tauri dev` 的 debug 包。B1 的自然命中率跟 IndexedDB 和引擎就绪的速度有关，慢机器上只会更高。
- 「连临时端口都绑不上」：只读了代码——写 `{ok:false, error}` 后直接返回，不再碰 app；设置页靠 `port` 为 0 显示「不可用」。
- 语音面板、伴随浮条与 API 同时工作的组合。

## 9 复验（2026-12-16 晚，补修 aa17959 后）

> 基线：`hz915/assistant-api` 补修 10 个提交（`05684a4..aa17959`），本分支以合并提交 `94c5df3` 并入。只验证不修复；本节结论取代 §0。

**结论：可并 main。** B1 与 Y1–Y7 逐项复验通过（证据见下）；门禁达到实施报告口径；新发现 1 条建议级文档口径问题（R-1），不阻断。

### 9.1 门禁复跑

| 门禁 | 上轮（1b11f1c） | 本次（aa17959） | 判定 |
|---|---|---|---|
| `cargo test` | 60 / 0 | **61 passed / 0 failed / 2 ignored**（含新增 `token_fallback_never_panics_and_stays_hex`） | ✅ |
| `scripts/test-assistant-api.ts` | 68 / 0 | **94 ok / 0 fail** | ✅ |
| `scripts/test-regress-assistant.ts` | 266 / 0 | **269 ok / 0 FAIL** | ✅ |
| `scripts/e2e_assistant_api.py` | 36 ok / 0 FAIL | **64 ok / 0 FAIL** | ✅ |

### 9.2 B1 —— 面板恢复竞态（c193e17：settled + 排队）

- probe `race` 组 9 个场景 **38 轮 0 异常**：上轮 3/3 复现的「idb getAll +150ms」「+600 ms mock」「+tool」「engine not ready 600 ms」「+tool」全部转绿（各 3→0）；自然条件瞬时 8、慢 600 ms 6、慢 600 ms+写 5、大历史（40 轮×800 字）4 也全 0；对照面板开着 4/4。
- e2e 关面板重开轮通过：「关面板后的第一条消息完整落账：旧消息未丢、新消息带 messageId、回复到位」。
- 机制核对：快照带 `settled: historyReady && !convSwitching`（AgentSidebar.tsx:1035），桥发消息前 `waitForSettled`（assistantApi.ts，12 s 上限，恢复卡死按旧路径放行不挂死 API）。

### 9.3 Y1 —— 免选项澄清卡（3d3cb5e：文本即回答，answerAsk 路）

- probe C7（`options: []`）：`/tmp/out.xlsx`、`跳过`、`确认`、`取消`、`1`、`不用了` 全部 **200**（上轮全是 `409 ask_pending`），卡片被回答、轮次正常收尾，外部代理不再死锁；带选项卡挂着时自由文本同样按回答收（新契约，`askAnswered:true`）。
- e2e：免选项卡可见（`options==[]`）→ `askAnswered:true` → 「回执 chosen=回答原文 + 澄清卡消失」。

### 9.4 Y2 —— 会话真实按 docId 归位（8ec2ee5：convDocRef）

- probe session 组：
  - D2 切到乙**不再续写**甲的会话（`same_conversation:false`，乙有自己的会话、盖乙的章）；乙活动期间按 `docId=甲` 读持久层，甲那本原样都在（`known:true, n:2`，上轮 `known:false`）。
  - D4c 盖章不再跟「存盘那一刻的活动文档」走：`stamped_on_new_doc:[false,false,false]`、会话保持在甲（`stamped_on_X` 为真）。
  - D5 全新文档 0 继承：`known:false, n:0`，重开面板也是空会话（上轮照样恢复旧会话）。
  - D4 面板关着也能读活动文档自己的会话（上轮 `known:false, messages:[]`）。
  - D7 三个文档各读各的；甲重开面板恢复的是甲那本，`reset:true`。
- e2e 文档切换轮：切到 doc2 → 新会话 + `reset:true`；doc2 的写确认落在 doc2 自己的 A1；按 `docId` 读 doc1 原样都在（`live:false, known:true`，messageId 在）；对非活动的 doc1 发 POST → `409 doc_not_active`。
- 面板用户切工作簿标签与探针 `switchDoc` 走同一条活动文档变化路径（AgentSidebar 的 convDoc effect，:1083 起），会话跟随切换（D2/D3 即此路径的证据）。

### 9.5 Y3–Y7

| 项 | 修复 | 复验证据 | 判定 |
|---|---|---|---|
| Y3 游标/reset 口径 | 5f3d451 `pathResetMark` | D3/D7 换会话 `reset:true`；D8 live→持久层切换 `reset:true`（store `seqs [1..9]` vs live `[1..7,9,10]`，口径差异不再静默）；e2e 切 doc2 断言 `reset:true`。重启场景见 R-1 | ✅（附 R-1） |
| Y4 token 退路 panic | 05684a4 `fallback_token` 纯函数 | `cargo test` 61 项含 `token_fallback_never_panics_and_stays_hex`（极端输入不炸、输出恒 48 位十六进制）；16B/4B 塞 8B 槽的越界写已消除 | ✅ |
| Y5 英文确认词 | fa47396 | probe C6 卡挂着时首个英文词 `ok` 即确认卡（A1=123、`still_pending:false`）；e2e 专轮「英文 OK 确认后：C4 回执完成 + 卡片消失」；test-voice 断言 OK/okay!/yes/Yes, please/approve→confirm、no/nope/cancel it→cancel | ✅ |
| Y6 messageId 挂账 | 81045d9 + aa17959（apiId 随消息持久化） | probe C8 **12/12** 条全挂 messageId（上轮 11/12，前后空白那条也不再丢）；D4b 关面板轮 `has_messageId:true`；e2e 关面板轮按持久层断言 messageId 到位 | ✅ |
| Y7 模型失败不可见 | 8cb49f9 | probe C9 失败轮流水 `new_entries:2`（用户消息 + status 错误条目）、面板红条在；e2e「模型抛错：lastError 可见 + 流水有 status 条目 + busy 回落」「下一轮成功后 lastError 清空（恢复可判读）」 | ✅ |

### 9.6 复验新发现

| 编号 | 级 | 问题 | 证据 |
|---|---|---|---|
| R-1 | 建议 | **「app 重启触发 `reset:true`」与实测不符**：桥内存（`lastServed`/账本）随进程消失，重启后首读不带 reset——面板关着回 `n:0, cursor:0, reset:null`，发第一条后 `reset` 仍是 `null`。缓解因素：恢复出的会话按位置重编号是确定的；会话 id 变化、messageId(apiId) 稳定，外部代理可自行判读。建议把 `docs/assistant-api.md` 两处「app 重启」从 reset 触发条件里拿掉（改为「重启后以 conversationId 变化 + 首次全量拉取为准」），或在恢复路径补发一次性 reset。 | degrade G2 restart |

上轮 §5 的 J1–J12 为建议级、不在本次补修范围，未逐条重验；degrade 复跑顺带确认其中 J2（配置文件 0644）现状未变，G1/G3/G4 行为与上轮一致（无回归）。

### 9.7 复验方法与耗时说明

- 基线并入：`git merge --no-ff hz915/assistant-api`（合并提交 `94c5df3`，工作区即 aa17959 代码）；未改产品代码。
- 门禁命令同 §7。探针：`flow session` 一次启动连跑，`race`、`degrade` 各一次启动；e2e 一次通过。
- 本次冷启动特别慢（约 50 分钟）与验证无关：`cargo test`（默认 features）与 `tauri dev --features test-hooks` 是两套 feature 解析，切换触发 bundled DuckDB（libduckdb-sys，C++）全量重编；缓存热后 app 秒级起。后续跑门禁建议注意这个顺序成本。
