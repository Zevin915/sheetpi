import { useEffect, useRef, useState } from "react";
import { AGENT_DESTRUCTIVE, deepseekChatStream, type AgentChatMessage } from "./agent";
import { buildAiManual } from "./aiManual";
import { logEvent } from "./logger";

export type AgentConfirmMode = "confirm" | "danger" | "silent";

export interface AgentContextInfo {
  sheetName: string;
  range: string;
  rows: number;
  cols: number;
  metaVersion: number;
  fields: string[];
}

interface Props {
  apiKey: string;
  prefsSummary: string;
  customInstructions: string;
  connected: boolean;
  onOpenSettings: () => void;
  model: string;
  mode: AgentConfirmMode;
  runTool: (name: string, args: any) => Promise<any>;
  locateTool: (name: string, args: any) => void;
  getContext: () => AgentContextInfo;
  onUndo: () => void;
  onClose: () => void;
}

type UIMessage =
  | { id: number; kind: "user"; text: string }
  | { id: number; kind: "assistant"; text: string }
  | { id: number; kind: "tool"; name: string; args: any; result?: string; error?: string; undoable?: boolean }
  | { id: number; kind: "status"; text: string };

interface PendingConfirm {
  name: string;
  args: any;
}

const READ_ONLY = new Set(["get_context", "read_range", "select_range", "switch_sheet"]);

export function AgentSidebar(props: Props) {
  const { apiKey, model, mode, runTool, locateTool, getContext, onUndo, onClose, prefsSummary, customInstructions, connected, onOpenSettings } = props;
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [ctx, setCtx] = useState<AgentContextInfo | null>(null);
  const historyRef = useRef<AgentChatMessage[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const confirmRef = useRef<((ok: boolean) => void) | null>(null);
  const seqRef = useRef(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const nextId = () => seqRef.current++;

  useEffect(() => {
    const tick = () => {
      try { setCtx(getContext()); } catch { /* ignore */ }
    };
    tick();
    const t = window.setInterval(tick, 600);
    return () => window.clearInterval(t);
  }, [getContext]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, pending]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pending) { /* 侧栏不因 Esc 关闭，避免误触 */ }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending]);

  const add = (m: UIMessage) => setMessages((prev) => [...prev, m].slice(-80));

  function askConfirm(name: string, args: any): Promise<boolean> {
    return new Promise((resolve) => {
      confirmRef.current = resolve;
      setPending({ name, args });
    });
  }

  function answer(ok: boolean) {
    confirmRef.current?.(ok);
    confirmRef.current = null;
    setPending(null);
  }

  function needConfirm(name: string): boolean {
    if (READ_ONLY.has(name)) return false;
    if (mode === "silent") return AGENT_DESTRUCTIVE.has(name);
    if (mode === "danger") return AGENT_DESTRUCTIVE.has(name) || name === "delete_sheet" || name === "save";
    return true; // confirm：所有写操作
  }

  /** 统一模型调用：真实流式；e2e 可注入 __SHEETX__.agentMock（非流式） */
  async function callModel(list: AgentChatMessage[], onDelta: (t: string) => void): Promise<{ content: string; tool_calls: any[] | null }> {
    const mock = (window as any).__SHEETX__?.agentMock;
    if (mock) {
      const res = await mock({ apiKey: apiKey.trim(), model, messages: list, signal: abortRef.current?.signal });
      const msg = res?.choices?.[0]?.message ?? {};
      return {
        content: String(msg.content ?? ""),
        tool_calls: Array.isArray(msg.tool_calls) && msg.tool_calls.length ? msg.tool_calls : null,
      };
    }
    return deepseekChatStream({ apiKey: apiKey.trim(), model, messages: list, signal: abortRef.current?.signal, onDelta });
  }

  async function send() {
    const text = input.trim();
    if (!text || busy) return;
    const hasMock = !!(window as any).__SHEETX__?.agentMock;
    if (!apiKey.trim() && !hasMock) { setError("未连接：请到 设置 → 智能 填 API Key"); return; }
    setInput("");
    setError("");
    setBusy(true);
    abortRef.current = new AbortController();
    add({ id: nextId(), kind: "user", text });
    // L2 动态上下文：放在本轮 user 末尾，保持 system 前缀稳定（缓存友好）
    const env = (() => {
      try {
        const c = getContext();
        const fields = c.fields.length ? `；字段=${c.fields.join("、")}` : "";
        const pref = prefsSummary ? `；偏好=${prefsSummary}` : "";
        return `\n\n[环境] 焦点工作表=${c.sheetName}；选区=${c.range}；${c.rows}行×${c.cols}列${fields}；metaVersion=${c.metaVersion}${pref}`;
      } catch { return ""; }
    })();
    let list: AgentChatMessage[] = [...historyRef.current, { role: "user", content: text + env }];
    historyRef.current = list;
    try {
      for (let round = 0; round < 12; round++) {
        const reqAt = Date.now();
        logEvent({ type: "ai.request", actor: "ai", action: model, detail: `round=${round}` });
        const streamId = nextId();
        let streamed = "";
        setMessages((prev) => [...prev, { id: streamId, kind: "assistant", text: "" }]);
        let out: { content: string; tool_calls: any[] | null };
        try {
          // 稳定 system 前缀：能力手册 + 偏好（同会话内不变，可命中缓存）
          const manual = buildAiManual(prefsSummary, customInstructions);
          const withManual: AgentChatMessage[] = [{ role: "system", content: manual }, ...list];
          out = await callModel(withManual, (t) => {
            streamed += t;
            setMessages((prev) => prev.map((m) => (m.id === streamId && m.kind === "assistant" ? { id: streamId, kind: "assistant", text: streamed } : m)));
          });
        } catch (e) {
          setMessages((prev) => prev.filter((m) => m.id !== streamId));
          throw e;
        }
        logEvent({ type: "ai.response", actor: "ai", action: model, detail: `round=${round}${out.tool_calls ? " tool" : ""}`, ms: Date.now() - reqAt });
        if (out.tool_calls && out.tool_calls.length) {
          if (!streamed) setMessages((prev) => prev.filter((m) => m.id !== streamId));
          list = [...list, { role: "assistant", content: out.content || null, tool_calls: out.tool_calls }];
          historyRef.current = list;
          for (const call of out.tool_calls) {
            const name = call?.function?.name ?? "unknown";
            let args: any = {};
            try { args = JSON.parse(call?.function?.arguments || "{}"); } catch { args = {}; }
            if (needConfirm(name)) {
              const ok = await askConfirm(name, args);
              if (!ok) {
                list = [...list, { role: "tool", tool_call_id: call.id, content: JSON.stringify({ cancelled: true, reason: "用户取消" }) }];
                historyRef.current = list;
                add({ id: nextId(), kind: "tool", name, args, result: "已取消" });
                continue;
              }
            }
            let out: any;
            const toolAt = Date.now();
            try { out = await runTool(name, args); }
            catch (e: any) { out = { error: e?.message ?? String(e) }; }
            const failed = out && typeof out === "object" && "error" in out;
            logEvent({
              type: "ai.tool", actor: "ai", action: name,
              detail: `keys=${Object.keys(args ?? {}).slice(0, 8).join(",") || "-"}${failed ? ` err=${String(out.error).slice(0, 80)}` : ""}`,
              ms: Date.now() - toolAt,
            });
            const content = JSON.stringify(out).slice(0, 8000);
            list = [...list, { role: "tool", tool_call_id: call.id, content }];
            historyRef.current = list;
            add({ id: nextId(), kind: "tool", name, args, result: failed ? undefined : content.slice(0, 600), error: failed ? String(out.error) : undefined, undoable: !failed && !!(out && typeof out === "object" && (out as any).undoable) });
          }
          continue;
        }
        const content = out.content || "（无文字回复）";
        setMessages((prev) => prev.map((m) => (m.id === streamId && m.kind === "assistant" ? { id: streamId, kind: "assistant", text: content } : m)));
        list = [...list, { role: "assistant", content: out.content }];
        historyRef.current = list;
        return;
      }
      add({ id: nextId(), kind: "status", text: "已达到 12 轮工具调用上限，已停止。可以先把任务拆小，或选中目标区域后直接说“汇总这块”。" });
    } catch (e: any) {
      if (e?.name !== "AbortError") {
        setError(e?.message ?? String(e));
        logEvent({ type: "ai.error", actor: "ai", action: "request", detail: String(e?.message ?? e).slice(0, 120) });
      }
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  function reset() {
    setMessages([]);
    historyRef.current = [];
    setError("");
    setPending(null);
    confirmRef.current?.(false);
    confirmRef.current = null;
  }

  const quick = [
    { label: "汇总选区", text: "对当前选区做汇总，按第一个文本列分组求和。" },
    { label: "美化表头", text: "美化当前表的表头。" },
    { label: "说明结构", text: "说明当前工作表的结构、字段类型和数据质量，不要修改。" },
    { label: "降序排序", text: "把当前选区按第一列降序排序。" },
  ];

  return (
    <aside className="agent-sidebar" aria-label="智能助手">
      <div className="agent-sidebar-head">
        <div className="agent-orb">✦</div>
        <div className="agent-sidebar-title">
          <div className="agent-name">SheetX 智能 <span className="agent-model-chip">{model}</span></div>
          <div className="agent-sub">{connected ? "已连接 DeepSeek API" : "未连接 · 设置 → 智能"}</div>
        </div>
        <div className="agent-head-actions">
          <button className="agent-icon-btn" title="新对话" onClick={reset}>⊕</button>
          <button className="agent-icon-btn" title="关闭" onClick={onClose}>×</button>
        </div>
      </div>

      <div className="agent-ctx">
        <span className="agent-ctx-dot" />
        <span className="agent-ctx-label">焦点</span>
        <span className="agent-ctx-sheet" title={ctx?.sheetName ?? ""}>{ctx?.sheetName ?? "—"}</span>
        <span className="agent-ctx-range">{ctx?.range ?? "—"}</span>
        <span className="agent-ctx-meta">{ctx ? `${ctx.rows} 行 × ${ctx.cols} 列` : ""}</span>
        <button className="agent-ctx-refresh" title="刷新上下文" onClick={() => setCtx(getContext())}>⟳</button>
      </div>

      <div className="agent-messages" ref={scrollRef}>
        {!messages.length && !busy && (
          <div className="agent-empty">
            <div className="agent-empty-title">让智能助手直接操作这张表</div>
            <div className="agent-empty-hint">当前焦点就是对话上下文；说“这里/这块”会指到你选中的区域。</div>
            {!connected && (
              <div className="agent-empty-connect">
                <div>未连接 DeepSeek。请先在「设置 → 智能」填入 API Key。</div>
                <button className="agent-connect-btn" onClick={onOpenSettings}>打开 设置 → 智能</button>
              </div>
            )}
            {quick.map((q) => (
              <button key={q.label} onClick={() => { setInput(q.text); inputRef.current?.focus(); }}>{q.label}</button>
            ))}
          </div>
        )}
        {messages.map((m) => {
          if (m.kind === "user") {
            return (
              <div key={m.id} className="agent-msg user">
                <div className="agent-role">你</div>
                <div className="agent-text">{m.text}</div>
              </div>
            );
          }
          if (m.kind === "assistant") {
            return (
              <div key={m.id} className="agent-msg assistant">
                <div className="agent-role">AI</div>
                <div className="agent-text">{m.text}</div>
              </div>
            );
          }
          if (m.kind === "tool") {
            return (
              <div key={m.id} className={"agent-msg tool" + (m.error ? " tool-error" : "")}>
                <div className="agent-role">{m.error ? "工具失败" : "工具"}</div>
                <div className="agent-tool-name">{m.name}</div>
                <div className="agent-tool-args">{JSON.stringify(m.args).slice(0, 240)}</div>
                {(m.error || m.result) && <div className="agent-text">{m.error ?? m.result}</div>}
                {m.undoable && <button className="agent-undo" onClick={onUndo}>撤销</button>}
              </div>
            );
          }
          return <div key={m.id} className="agent-msg status"><div className="agent-text">{m.text}</div></div>;
        })}
        {pending && (
          <div className="agent-confirm">
            <div className="agent-confirm-head">AI 想执行「{pending.name}」</div>
            <pre className="agent-confirm-args">{JSON.stringify(pending.args, null, 2).slice(0, 1200)}</pre>
            <div className="agent-confirm-actions">
              <button className="agent-btn primary" onClick={() => answer(true)}>执行</button>
              <button className="agent-btn" onClick={() => locateTool(pending.name, pending.args)}>在表中定位</button>
              <button className="agent-btn" onClick={() => answer(false)}>取消</button>
              <span className="agent-confirm-hint">执行后可撤销</span>
            </div>
          </div>
        )}
        {busy && !pending && <div className="agent-msg status"><div className="agent-text">正在思考 / 执行工具…</div></div>}
      </div>

      {error && <div className="agent-error">{error}</div>}

      <div className="agent-composer">
        <div className="agent-quick">
          {quick.slice(0, 3).map((q) => (
            <button key={q.label} className="agent-qchip" onClick={() => { setInput(q.text); inputRef.current?.focus(); }}>{q.label}</button>
          ))}
        </div>
        <div className="agent-inputbox">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="告诉智能助手要做什么；Enter 发送，Shift+Enter 换行"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
            }}
          />
          <div className="agent-input-row">
            <span className="agent-input-hint">⌘J 聚焦 · 焦点跟随当前工作表</span>
            <span className="grow" />
            {busy
              ? <button className="agent-btn" onClick={() => abortRef.current?.abort()}>停止</button>
              : <button className="agent-btn primary" onClick={() => void send()} disabled={!input.trim()}>发送</button>}
          </div>
        </div>
      </div>
    </aside>
  );
}
