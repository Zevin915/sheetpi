/** DeepSeek OpenAI-compatible client + SheetX tool definitions. */

export interface AgentToolDef {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, any>;
  };
}

export const AGENT_DESTRUCTIVE = new Set(["write_range", "clear_range", "format_range", "sort_range", "create_summary", "delete_sheet", "save"]);

export const AGENT_TOOLS: AgentToolDef[] = [
  {
    type: "function",
    function: {
      name: "get_context",
      description: "一次拿到工作簿、活动工作表、选区、已用范围、表头行和字段（列名/字母/类型）。先调用它，字段可直接用列名。",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "describe_sheet",
      description: "返回指定工作表的字段（列名/字母/类型）、表头行、已用范围和当前选区。汇总/格式前用它确认字段，不要逐列读数据。",
      parameters: {
        type: "object",
        properties: { sheet: { type: "string", description: "工作表名，省略=活动表" } },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_range",
      description: "读取指定工作表区域的值（最多 5000 格）。返回二维数组和公式。",
      parameters: {
        type: "object",
        properties: {
          sheet: { type: "string", description: "工作表名，省略则使用活动工作表" },
          startRow: { type: "integer", description: "0 基起始行" },
          startCol: { type: "integer", description: "0 基起始列" },
          rows: { type: "integer" },
          cols: { type: "integer" },
        },
        required: ["startRow", "startCol", "rows", "cols"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "select_range",
      description: "选中指定区域；汇总等工具使用活动选区。",
      parameters: {
        type: "object",
        properties: { sheet: { type: "string" }, startRow: { type: "integer" }, startCol: { type: "integer" }, rows: { type: "integer" }, cols: { type: "integer" } },
        required: ["startRow", "startCol", "rows", "cols"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_summary",
      description: "对活动选区生成汇总表。rowFields/colFields/values.field 直接传列名（如 区域、金额）或列字母（C），宿主会解析；也兼容 0 基列号。不需要先读数据。",
      parameters: {
        type: "object",
        properties: {
          rowFields: { type: "array", items: { anyOf: [{ type: "string" }, { type: "integer" }] }, description: "行字段：列名或列字母" },
          colFields: { type: "array", items: { anyOf: [{ type: "string" }, { type: "integer" }] }, description: "列字段（可选）" },
          values: {
            type: "array",
            items: {
              type: "object",
              properties: {
                field: { anyOf: [{ type: "string" }, { type: "integer" }], description: "值字段：列名或列字母" },
                agg: { type: "string", enum: ["sum", "count", "avg", "max", "min"] },
              },
              required: ["field", "agg"],
            },
          },
          unit: { type: "string", enum: ["元", "万元", "亿元"] },
          decimals: { type: "integer" },
          split: { type: "boolean" },
        },
        required: ["rowFields", "values"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_range",
      description: "写入二维数组到指定区域。写入前必须向用户展示影响范围并确认。",
      parameters: {
        type: "object",
        properties: {
          sheet: { type: "string" },
          startRow: { type: "integer" },
          startCol: { type: "integer" },
          values: { type: "array", items: { type: "array", items: {} } },
        },
        required: ["startRow", "startCol", "values"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "clear_range",
      description: "清空指定区域内容（保留格式）。这是破坏性操作，必须确认。",
      parameters: {
        type: "object",
        properties: { sheet: { type: "string" }, startRow: { type: "integer" }, startCol: { type: "integer" }, rows: { type: "integer" }, cols: { type: "integer" } },
        required: ["startRow", "startCol", "rows", "cols"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "format_range",
      description: "设置区域格式：粗体、字号、字体色、背景色、水平对齐。破坏性，需确认。",
      parameters: {
        type: "object",
        properties: {
          sheet: { type: "string" }, startRow: { type: "integer" }, startCol: { type: "integer" }, rows: { type: "integer" }, cols: { type: "integer" },
          bold: { type: "boolean" }, fontSize: { type: "integer" }, color: { type: "string" }, bg: { type: "string" }, align: { type: "string", enum: ["left", "center", "right"] },
        },
        required: ["startRow", "startCol", "rows", "cols"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "sort_range",
      description: "按区域首列升序/降序排序。破坏性，需确认。",
      parameters: {
        type: "object",
        properties: { sheet: { type: "string" }, startRow: { type: "integer" }, startCol: { type: "integer" }, rows: { type: "integer" }, cols: { type: "integer" }, direction: { type: "string", enum: ["asc", "desc"] } },
        required: ["startRow", "startCol", "rows", "cols", "direction"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_sheet",
      description: "新建工作表并激活。",
      parameters: { type: "object", properties: { name: { type: "string" }, rows: { type: "integer" }, cols: { type: "integer" } }, required: ["name"] },
    },
  },
  {
    type: "function",
    function: {
      name: "switch_sheet",
      description: "切换到指定工作表。",
      parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_sheet",
      description: "删除指定工作表。破坏性，必须确认。",
      parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    },
  },
  {
    type: "function",
    function: {
      name: "save",
      description: "保存当前工作簿。破坏性（可能覆盖文件），必须确认。",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
];

export const AGENT_SYSTEM_PROMPT = `你是 SheetX 的表格操作助手（侧边栏形态）。你可以调用工具直接读取和修改当前工作簿，而不是只回答“应该点哪里”。
规则：
1. 用户消息末尾的 [环境] 是宿主提供的当前真实状态（焦点工作表、选区、行列数、字段、metaVersion）。先调一次 get_context 拿到完整字段；字段可直接用列名或字母，不需要先数第几列。
2. 只有需要看具体值时才用 read_range 读小范围（≤20 行），不要整表读取或逐列试探。
3. 用户说“这里/这块/当前选区”指 [环境] 里的选区；用户说“这张表/当前表”指焦点工作表。
4. 修改前列出目标工作表与区域；写入、清空、格式、排序、删除、保存等写操作由宿主弹确认，你只负责给出准确参数。
5. 汇总直接调 create_summary（rowFields/values 用列名）；格式直接调 format_range。不要为了“确认列号”反复读表。
6. 工具返回 error 时读错误信息并修正一次；仍失败就停止并说明原因，不要反复猜。
7. 回答简洁，用中文；修改后说明改了哪个工作表/区域、影响多少单元格。
8. 不要声称执行了未调用工具的操作；不要编造数据里不存在的工作表或字段。`;

export interface AgentChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: any[];
  tool_call_id?: string;
  name?: string;
}

export async function deepseekChat(opts: {
  apiKey: string;
  model: string;
  messages: AgentChatMessage[];
  signal?: AbortSignal;
}): Promise<any> {
  const body = {
    model: opts.model,
    messages: [{ role: "system", content: AGENT_SYSTEM_PROMPT }, ...opts.messages],
    tools: AGENT_TOOLS,
    tool_choice: "auto",
    temperature: 0.2,
    stream: false,
  };
  const res = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.apiKey}` },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`DeepSeek API ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json();
}

/** 流式响应：增量文本 + 累积工具调用（OpenAI 兼容格式） */
export interface StreamResult {
  content: string;
  tool_calls: any[] | null;
}

export async function deepseekChatStream(opts: {
  apiKey: string;
  model: string;
  messages: AgentChatMessage[];
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}): Promise<StreamResult> {
  const body = {
    model: opts.model,
    messages: [{ role: "system", content: AGENT_SYSTEM_PROMPT }, ...opts.messages],
    tools: AGENT_TOOLS,
    tool_choice: "auto",
    temperature: 0.2,
    stream: true,
  };
  const res = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.apiKey}` },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`DeepSeek API ${res.status}: ${text.slice(0, 300)}`);
  }
  const reader = res.body?.getReader();
  if (!reader) throw new Error("当前环境不支持流式响应");
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  const calls: any[] = [];

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let json: any;
    try { json = JSON.parse(data); } catch { return; }
    const delta = json?.choices?.[0]?.delta;
    if (!delta) return;
    if (typeof delta.content === "string" && delta.content) {
      content += delta.content;
      opts.onDelta?.(delta.content);
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const i = Number.isFinite(tc?.index) ? tc.index : 0;
        if (!calls[i]) calls[i] = { id: "", type: "function", function: { name: "", arguments: "" } };
        if (tc.id) calls[i].id = tc.id;
        if (tc.function?.name) calls[i].function.name += tc.function.name;
        if (tc.function?.arguments) calls[i].function.arguments += tc.function.arguments;
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf("\n");
    while (idx >= 0) {
      handleLine(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 1);
      idx = buffer.indexOf("\n");
    }
  }
  if (buffer) handleLine(buffer);
  const valid = calls.filter((c) => c && c.function?.name);
  return { content, tool_calls: valid.length ? valid : null };
}
