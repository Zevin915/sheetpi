/**
 * DeepSeek 服务端联网工具的纯逻辑：怎么声明、怎么把流式里的搜索过程整理成界面要显示的样子。
 * 不依赖表格引擎和 DOM，可以在 Node 里直接测。
 *
 * 事实来源：官方文档 https://api-docs.deepseek.com/zh-cn/guides/web_tools/ ，
 * 并用真实接口录过返回结构（2026-11-26）：
 *  - 声明：请求的 tools 里加 {"type":"deepseek_web_search"} 和 {"type":"deepseek_read_url"}，
 *    可以和应用自己的函数工具放在同一个请求里（搜索由服务端完成，页面不需要能访问别的网站）；
 *  - 流式：搜索过程通过 choices[0].server_tool_event 逐条推送
 *    （step_reasoning_done / call_started 带关键词 / call_completed 带来源或网页）；
 *    完整的 server_tool_calls 和 annotations（引用：正文哪一段对应哪个来源）
 *    只在带 finish_reason 的最后一个数据块的 delta 里发一次；
 *  - 多轮：把 assistant 消息连同 server_tool_calls 原样回传，读过的网页才会留在上下文里；
 *  - 计费：服务端工具触发的搜索不另收费，只算模型 Token（深度搜索会多花一些 Token）。
 */

export type ServerToolEvent = { type: string; step?: number; call?: any };

export type WebSource = { url: string; title: string; site?: string; snippet?: string; publishedAt?: string };

export type WebSummary = {
  /** 模型实际搜过的关键词（按出现顺序，去重） */
  queries: string[];
  /** 搜索带回的来源（按网址去重） */
  sources: WebSource[];
  /** 模型打开读过的网页 */
  pages: WebSource[];
  searches: number;
  opens: number;
  /** 正文里的引用条数 */
  citations: number;
};

/** 客户端工具名（web_search / read_url）：按可用性决定是否进请求的 tools（webSearchMode） */
export const CLIENT_WEB_TOOL_NAMES = new Set(["web_search", "read_url"]);

/** 联网可用性判定（纯函数）：off=声明里没有联网工具；server=DeepSeek 服务端工具（仅 deepseek-flash）；client=应用内置搜索（本地 provider / 其他 DeepSeek 模型） */
export type WebSearchMode = "server" | "client" | "off";
export function webSearchMode(webSearch: boolean, kind: "deepseek" | "openai", model: string): WebSearchMode {
  if (!webSearch) return "off";
  return kind === "deepseek" && modelSupportsWebSearch(model) ? "server" : "client";
}

/** 在对话请求的 tools 里追加这两项即开启；由模型自行决定什么时候搜 */
export const DEEPSEEK_SERVER_TOOLS = [{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }] as const;

/** 目前官方文档写的是 deepseek-flash 支持；别的模型不声明，免得整条请求被拒 */
export function modelSupportsWebSearch(model: string): boolean {
  return /^deepseek-flash\b/i.test(String(model ?? "").trim());
}

const src = (s: any): WebSource | null => {
  const url = String(s?.url ?? "").trim();
  // 来源是要点开的外链：只认 http / https，别的协议（javascript: 之类）一律不收
  if (!/^https?:\/\//i.test(url)) return null;
  return {
    url,
    title: String(s?.title ?? "").trim() || url,
    site: String(s?.site_name ?? "").trim() || undefined,
    snippet: s?.snippet ? String(s.snippet).slice(0, 160) : undefined,
    publishedAt: s?.published_at ? String(s.published_at) : undefined,
  };
};

/** 单次调用的动作：search（带关键词）/ open_page、read_link、find_in_page（打开网页） */
function absorb(call: any, into: { queries: string[]; sources: WebSource[]; pages: WebSource[]; searches: number; opens: number }): void {
  const action = call?.action ?? {};
  const type = String(action.type ?? "");
  if (type === "search") {
    into.searches += 1;
    for (const q of Array.isArray(action.queries) ? action.queries : []) {
      const t = String(q ?? "").trim();
      if (t && !into.queries.includes(t)) into.queries.push(t);
    }
    for (const s of Array.isArray(call?.sources) ? call.sources : []) {
      const v = src(s);
      if (v && !into.sources.some((x) => x.url === v.url)) into.sources.push(v);
    }
    return;
  }
  if (type === "open_page" || type === "read_link" || type === "find_in_page") {
    into.opens += 1;
    const url = String(call?.page?.url ?? action.url ?? "").trim();
    if (url && !into.pages.some((x) => x.url === url)) into.pages.push(src({ url, title: call?.page?.title ?? "" }) as WebSource);
  }
}

/**
 * 把一次回复里的搜索记录整理成摘要。
 * 记录（server_tool_calls）是完整版，流式结束后才有；流式进行中只有事件——
 * 事件里“开始”带关键词、“完成”带来源，按调用 id 对起来就是同一条记录。
 */
export function summarizeServerTools(calls: any[] | null | undefined, events: ServerToolEvent[] = []): WebSummary {
  const out = { queries: [] as string[], sources: [] as WebSource[], pages: [] as WebSource[], searches: 0, opens: 0, citations: 0 };
  const absorbEvent = (ev: ServerToolEvent) => {
    if (ev.type === "call_started" || ev.type === "call_completed") absorb(ev.call, out);
  };
  if (Array.isArray(calls) && calls.length) {
    for (const step of calls) for (const call of Array.isArray(step?.calls) ? step.calls : []) absorb(call, out);
    return out;
  }
  // 只有事件：同一次调用会先“开始”（带关键词）后“完成”（带来源），按 id 合并
  const byId = new Map<string, any>();
  for (const ev of events) {
    const id = String(ev?.call?.id ?? "");
    if (!id) { absorbEvent(ev); continue; }
    byId.set(id, { ...(byId.get(id) ?? {}), ...(ev.call ?? {}) });
  }
  for (const call of byId.values()) absorb(call, out);
  return out;
}

/** 用最终的引用数补全摘要（annotations 只在最后一个数据块里有） */
export function withCitations(summary: WebSummary, annotations: any[] | null | undefined): WebSummary {
  return { ...summary, citations: Array.isArray(annotations) ? annotations.length : 0 };
}

/** 流式事件的积攒：同一次调用的“开始”和“完成”合成一条，界面不用成对处理 */
export function foldServerEvents(events: ServerToolEvent[]): { queries: string[]; sources: WebSource[]; pages: WebSource[]; searching: string | null } {
  const s = summarizeServerTools(null, events);
  const last = events[events.length - 1];
  return { queries: s.queries, sources: s.sources, pages: s.pages, searching: last?.type === "call_started" ? (last.call?.action?.queries?.[0] ?? null) : null };
}

/** 历史里带着搜索记录的 assistant 消息：回传时必须原样带上 server_tool_calls */
export function withServerTools<T extends { role: string }>(msg: T, out: { server_tool_calls?: any[]; annotations?: any[] }): T {
  const calls = Array.isArray(out?.server_tool_calls) ? out.server_tool_calls : [];
  const ann = Array.isArray(out?.annotations) ? out.annotations : [];
  if (!calls.length && !ann.length) return msg;
  return { ...msg, ...(calls.length ? { server_tool_calls: calls } : {}), ...(ann.length ? { annotations: ann } : {}) };
}
