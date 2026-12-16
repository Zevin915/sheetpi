# 助手本地 API

app 运行期间，SheetPi 在本机起一个**只听 `127.0.0.1`** 的回环 HTTP 服务，把内置助手（右上角机器人面板）的对话管线露给外部程序：命令行脚本、自动化代理（如呱呱）可以发消息、读回复与回执，从而驱动 SheetPi 干活。

服务与面板走**完全同一条链路**（LLM → toolRunner → 回执），权限模型不放宽：写操作照走助手既有的风险分级与确认卡，API 侧不绕过任何确认。

架构落点：Rust 侧用 tiny_http 起监听（webview 没有能力监听端口），把请求经 `sheetpi://assistant-api` 事件转发给 webview 里的桥（`src/assistantApi.ts`），由桥驱动面板（`AgentSidebar`）发送/读取，再经 `sheetpi_assistant_api_respond` 命令回帖。面板没开时，读消息走 IndexedDB 持久层（只读、不动界面），发消息会先把智能面板打开——用户能看到外部代理正在让助手做什么。

## 服务生命周期

- app 启动时自动起；**起不来只降级**（面板照常、API 不可用），app 不崩。
- 端口与 token 在**首次启动生成**，写在应用配置目录的 `assistant-api.json`；之后每次启动沿用。端口被占（残留实例、第二份安装）→ 自动换临时端口并重写配置文件；连临时端口都绑不上 → 配置文件里写 `{ok:false, error}`，不起服务。
- 设置 → 智能 页有一行实时状态：「助手 API：127.0.0.1:port · token 见配置文件」。

### 配置文件路径

| 平台 | 路径 |
|---|---|
| macOS | `~/Library/Application Support/com.hz.sheetpi/assistant-api.json` |
| Windows | `%APPDATA%\com.hz.sheetpi\assistant-api.json` |

```json
{ "port": 52301, "token": "b3f2…48 位十六进制", "ok": true }
```

token 只存在这个文件里；健康接口和设置页都不显示它。

## 鉴权

除 `GET /v1/health` 外，全部要求：

```
Authorization: Bearer <token>
```

无 token / 错 token → `401 {"ok":false,"error":"unauthorized"}`。端点路径前缀 `/v1` 固定。

## 端点

### GET /v1/health（免鉴权）

探活与发现。响应：

```json
{
  "ok": true,
  "version": "0.1.10",
  "api": { "state": "running", "port": 52301 },
  "bridge": "ready",
  "activeDoc": { "id": "sx3k9q2", "name": "预算.xlsx" },
  "configPath": "/Users/me/Library/Application Support/com.hz.sheetpi/assistant-api.json"
}
```

- `bridge`：`ready` = webview 桥就绪（可以发消息）；`waiting` = 页面还在加载。
- `activeDoc`：当前活动工作簿。**会话真实按文档 id（Univer unit id）归属**：每个文档有自己的一本会话，切换文档时面板跟着换到该文档名下的那本（没有就新开一本），同名工作簿不会撞会话。
- app 正在运行是前提；app 没跑这个端口就不存在。

### POST /v1/message（需 token）

把一条文本作为用户消息送进助手管线。请求体：

```json
{ "text": "在 A1 写入 123", "docId": "sx3k9q2" }
```

- `docId` 缺省 = 当前活动文档；指名了别的文档 → `409 {"ok":false,"error":"doc_not_active","activeDocId":"…"}`（**不会替你切工作簿**——切换会打扰正在用电脑的人；要操作别的文档，先发一句「切换到 xxx」让助手自己切，或让用户手动切）。
- `text` 必填非空，≤ 20000 字符（注意 64KB 体积上限会先到：JSON 转义后约 2 万个汉字即超）；否则 `400`（`missing_text` / `empty_text` / `text_too_long`）；体 > 64KB → `413`。
- **面板状态没就绪（会话恢复/切换进行中）时请求会排队等待**（内部上限 12 秒），不会被面板恢复整体替换掉——发第一条前不用自己探面板状态。
- 管线忙（上一轮还在跑，且没有卡挂着）→ `409 {"ok":false,"error":"busy"}`：轮询 `/v1/messages`，等最后一条回复出来、没有确认卡挂着，再发下一条。**消息不会被排队**，忙时发出去就是拒绝。
- 等确认卡时发非确认话术 → `409 {"error":"confirm_pending","pendingConfirm":{…}}`（确认词中英都认：确认/确定/好的… 与 ok/yes/confirm/approve/go ahead…；否定词一律按取消）。
- **澄清卡（ask_user）挂着时，文本就是回答**（与面板输入框同一条路径）：命中选项按选项原文，其余原样交给模型；免选项的卡也能答。回 `200 {"ok":true,"askAnswered":true,"messageId":null,…}`。

成功响应（**入队即回，不等模型跑完**）：

```json
{ "ok": true, "messageId": "8f0c…", "docId": "sx3k9q2", "docName": "预算.xlsx", "conversationId": "…"
}
```

`messageId` 会在 `/v1/messages` 里挂在对应的用户消息上（`messageId` 字段），用来对账。

### GET /v1/messages?since=<游标>&docId=<文档 id>（需 token）

读会话消息流水，增量拉取：`since` 传上次响应里的 `cursor`，只回 `seq` 更大的条目。`docId` 缺省 = 当前活动文档；指名非活动文档时读持久层（`live:false`，只读，需该文档之前被对话过）。

```json
{
  "ok": true, "live": true, "known": true,
  "docId": "sx3k9q2", "docName": "预算.xlsx",
  "conversationId": "…", "cursor": 6, "busy": false, "lastError": null,
  "pendingConfirm": { "confirmId": "task-9a41c2de", "name": "task", "args": { "task": "write-range", "params": { "range": "A1", "values": [[123]] } } },
  "messages": [
    { "seq": 5, "role": "user", "text": "在 A1 写入 123", "ts": 1765850000000, "messageId": "8f0c…" },
    { "seq": 6, "role": "tool", "text": "", "ts": 1765850003000,
      "receipt": { "name": "task", "args": { "task": "write-range" }, "result": { "ok": true, "range": "A1:A1" }, "undoable": true } },
    { "seq": 7, "role": "assistant", "text": "已在 测试 工作表 A1 写入 123。", "ts": 1765850004000 }
  ]
}
```

- 条目 `role`：`user` / `assistant` / `tool`（工具回执：`name`、`args`、`result` 回执 JSON 原样、`error`、`undoable`）/ `status`（过程提示；**模型调用失败的那轮会在这里留一条带错误文案的条目**）/ `web`（联网搜索摘要）。
- `busy`：管线是否在跑。`true` 时发普通消息会被拒。
- `lastError`：最近一轮的失败原因（模型挂了、网络断了…），下一轮成功自动清空；`null` = 最近一轮没出错。配合流水里的 status 条目区分「模型挂了」和「模型没话说」。
- `pendingConfirm`：确认卡挂着时非空。`confirmId` = `<工具名>-<参数指纹>`，卡片挂着的整个生命周期不变；确认/取消后消失。
- `pendingAsk`：澄清卡（ask_user）挂着时非空，`{question, options[]}`；此时发文本即回答（见 POST 说明）。
- `reset: true`：**记账口径换了**——会话切换（新对话 / 切到别的文档 / app 重启）、或面板开关导致读数在「实况账本」与「持久层位置编号」之间切换。看到它就把旧游标作废、全量重拉一遍。

## 确认流程（重要）

权限模式为「审批」（或任务本身高风险）时，写操作会挂确认卡。**API 侧不提供独立的 confirm 端点**——确认与取消复用面板既有语义：

1. 轮询 `/v1/messages`，看到 `pendingConfirm` 非空，记下 `confirmId`；
2. `POST /v1/message {"text":"确认"}` 执行；`{"text":"取消"}` 放弃。确认/取消词中英都认（中文：确认/确定/同意/好的…；英文：ok/yes/confirm/approve/go ahead…；判定与语音确认同一函数 `classifyVoiceConfirm`，否定词一律按取消，"no, do it" 也是取消）；
3. 继续轮询：`pendingConfirm` 消失、`role:"tool"` 的回执出现（取消时回执文本是「已取消」——结构化 `{cancelled:true}` 只写进模型历史，界面上是给人看的本地化文本）、`assistant` 收尾回复出现，即本轮完成。模型调用失败时本轮不会有回执，`lastError` 非空 + 流水里有 status 错误条目。

**取舍说明**：不做 `POST /v1/confirm {confirmId, approve}` 这种按 id 确认，是因为确认动作必须走面板同一条代码路径（`handleVoiceCommand` → 现有确认语义），一条新的确认通道等于给「绕过确认」开了第二扇门，还要自己维护 id 幂等。代价是：发送「确认」时若卡片刚好被新的卡顶掉，确认会落在新卡上。外部代理应每次确认前核对 `pendingConfirm.confirmId` 与自己记下的一致（不一致就先 `取消` 再重新评估）；确认卡参数指纹不同 → id 不同，能查出来。

## curl 示例

```bash
CFG=~/Library/Application\ Support/com.hz.sheetpi/assistant-api.json
PORT=$(python3 -c "import json;print(json.load(open('$CFG'))['port'])")
TOKEN=$(python3 -c "import json;print(json.load(open('$CFG'))['token'])")

# 探活：app 在跑吗？当前是哪个文档？
curl -s http://127.0.0.1:$PORT/v1/health

# 发一条（写操作，审批模式下会挂确认卡）
curl -s -X POST http://127.0.0.1:$PORT/v1/message \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"text":"在 A1 写入 123"}'

# 轮询回复与回执（since=上次拿到的 cursor）
curl -s "http://127.0.0.1:$PORT/v1/messages" -H "Authorization: Bearer $TOKEN"

# 确认卡挂着时
curl -s -X POST http://127.0.0.1:$PORT/v1/message \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"text":"确认"}'
```

## 已知限制

- **app 必须在运行**；这是进程内服务，不是后台守护。
- 一次只会话一个：对话绑在「当前活动文档」上，每个文档各有自己的一本会话；API 不自动切工作簿（见 POST 说明）。跨重启的会话连续性依赖 app 的会话恢复点（恢复出的工作簿保留原 unit id）。
- 消息流水在内存里记账：面板开关、会话切换、app 重启都会触发 `reset:true`（游标作废），持久层里只有面板保留过的会话（「保留对话」开着才有）；面板关着时的读数是持久层的**位置编号**，与实况账本的 seq 不是一套口径——以 `reset` 信号为准。
- 纯文本进出：图片、附件、语音不在这条 API 上。
- 只听回环：别的机器连不进来；本机其它进程要冒充，得先能读到配置文件。
- 面板的「重复指令去重」只对语音生效，API 消息不去重——重试逻辑归外部代理自己管。
