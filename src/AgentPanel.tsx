import { useEffect, useRef, useState } from "react";
import { AGENT_DESTRUCTIVE, deepseekChat, type AgentChatMessage } from "./agent";

interface Props {
  runTool: (name: string, args: any) => Promise<any>;
  onClose: () => void;
}

type UIMessage = { role: "user" | "assistant" | "tool" | "status"; text: string; tool?: string };

const CACHE_KEY = "sheetx.agent.messages";

function loadCache(): UIMessage[] {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.slice(-60) : [];
  } catch { return []; }
}

export function AgentPanel({ runTool, onClose }: Props) {
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState("deepseek-flash");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [messages, setMessages] = useState<UIMessage[]>(() => loadCache());
  const [history, setHistory] = useState<AgentChatMessage[]>([]);
  const [showKey, setShowKey] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify(messages.slice(-60))); } catch { /* ignore */ }
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages]);

  const add = (m: UIMessage) => setMessages((prev) => [...prev, m].slice(-60));

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    if (!apiKey.trim()) { setShowKey(true); setError("请先填入 DeepSeek API Key（只保存在本次页面内存，不写入 localStorage）"); return; }
    setInput("");
    setError("");
    setBusy(true);
    abortRef.current = new AbortController();
    let list: AgentChatMessage[] = [...history, { role: "user", content: text }];
    add({ role: "user", text });
    setHistory(list);
    try {
      for (let round = 0; round < 8; round++) {
        const res = await deepseekChat({ apiKey: apiKey.trim(), model, messages: list, signal: abortRef.current.signal });
        const msg = res?.choices?.[0]?.message;
        if (!msg) throw new Error("DeepSeek 返回为空");
        if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
          const assistant: AgentChatMessage = { role: "assistant", content: msg.content ?? null, tool_calls: msg.tool_calls };
          list = [...list, assistant];
          setHistory(list);
          for (const call of msg.tool_calls) {
            const name = call?.function?.name ?? "unknown";
            let args: any = {};
            try { args = JSON.parse(call?.function?.arguments || "{}"); } catch { args = {}; }
            add({ role: "assistant", text: `准备调用 ${name}`, tool: name });
            if (AGENT_DESTRUCTIVE.has(name)) {
              const ok = window.confirm(`AI 要执行「${name}」：\n${JSON.stringify(args, null, 2).slice(0, 1200)}\n\n确认执行？`);
              if (!ok) {
                const cancel = "用户取消了该操作";
                list = [...list, { role: "tool", tool_call_id: call.id, content: cancel }];
                setHistory(list);
                add({ role: "tool", text: `已取消 ${name}` });
                continue;
              }
            }
            let out: any;
            try { out = await runTool(name, args); }
            catch (e: any) { out = { error: e?.message ?? String(e) }; }
            const content = JSON.stringify(out).slice(0, 8000);
            list = [...list, { role: "tool", tool_call_id: call.id, content }];
            setHistory(list);
            add({ role: "tool", text: `${name} → ${content.slice(0, 1200)}` });
          }
          continue;
        }
        const content = String(msg.content ?? "");
        list = [...list, { role: "assistant", content }];
        setHistory(list);
        add({ role: "assistant", text: content || "（无文字回复）" });
        return;
      }
      add({ role: "status", text: "达到工具调用轮次上限，已停止。请把任务拆小。" });
    } catch (e: any) {
      if (e?.name !== "AbortError") setError(e?.message ?? String(e));
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal agent-modal" onClick={(e) => e.stopPropagation()}>
        <div className="agent-head">
          <div>
            <div className="agent-title">AI 操作 <span className="agent-badge">DeepSeek</span></div>
            <div className="agent-sub">只读自动执行；写入/清空/格式/排序/删除/保存都会先确认</div>
          </div>
          <div className="agent-head-actions">
            <button onClick={() => setMessages([])} title="清空对话">清空</button>
            <button className="settings-close" title="关闭" onClick={onClose}>×</button>
          </div>
        </div>

        <div className="agent-settings">
          <input type={showKey ? "text" : "password"} className="input"
            value={apiKey} onChange={(e) => setApiKey(e.target.value)}
            placeholder="DeepSeek API Key（只保存在本次页面内存）" autoComplete="off" />
          <button className="agent-eye" onClick={() => setShowKey((v) => !v)}>{showKey ? "隐藏" : "显示"}</button>
          <select className="input agent-model" value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="deepseek-flash">deepseek-flash</option>
            <option value="deepseek-v4-pro">deepseek-v4-pro</option>
          </select>
        </div>

        <div className="agent-messages" ref={scrollRef}>
          {!messages.length && (
            <div className="agent-empty">
              <div className="agent-empty-title">让 AI 直接操作这张表</div>
              <div>例如：</div>
              <button onClick={() => setInput("读取当前选区，说明数据质量和异常值，不要修改。")}>分析当前选区</button>
              <button onClick={() => setInput("把当前选区按第一列升序排序。")}>按第一列排序</button>
              <button onClick={() => setInput("读取 A1:E20，给表头加粗并设置浅灰背景。")}>给表头加格式</button>
              <div className="agent-privacy">Key 不写入 localStorage；对话缓存仅存在 sessionStorage。真实数据会发送到 DeepSeek，请确认隐私要求。</div>
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className={"agent-msg " + m.role}>
              <div className="agent-role">{m.role === "user" ? "你" : m.role === "assistant" ? (m.tool ? "工具" : "AI") : m.role === "tool" ? "结果" : "状态"}</div>
              <div className="agent-text">{m.text}</div>
            </div>
          ))}
          {busy && <div className="agent-msg status"><div className="agent-role">AI</div><div className="agent-text">正在思考 / 执行工具…</div></div>}
        </div>

        {showKey && <div className="agent-key-hint">Key 是 Bearer 密钥，不是登录密码；仅本次页面内存。</div>}
        {error && <div className="agent-error">{error}</div>}
        <div className="agent-compose">
          <textarea className="input" value={input} onChange={(e) => setInput(e.target.value)}
            placeholder="告诉 AI 要做什么。Enter 发送，Shift+Enter 换行"
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} />
          {busy ? <button className="agent-stop" onClick={() => abortRef.current?.abort()}>停止</button> : <button className="primary" onClick={() => void send()} disabled={!input.trim()}>发送</button>}
        </div>
      </div>
    </div>
  );
}
