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
      description: "读取当前工作簿、活动工作表、选区和已用范围。先调用它了解环境。",
      parameters: { type: "object", properties: {}, required: [] },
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
      description: "对活动选区生成汇总表；rowFields/colFields 是 0 基列号，values 指定值字段与聚合方式（sum/count/avg/max/min）。",
      parameters: {
        type: "object",
        properties: {
          rowFields: { type: "array", items: { type: "integer" } },
          colFields: { type: "array", items: { type: "integer" } },
          values: { type: "array", items: { type: "object", properties: { field: { type: "integer" }, agg: { type: "string", enum: ["sum", "count", "avg", "max", "min"] } }, required: ["field", "agg"] } },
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

export const AGENT_SYSTEM_PROMPT = `你是 SheetX 的表格操作助手。你可以调用工具直接读取和修改工作簿，而不是只回答问题。
规则：
1. 先 get_context/read_range 了解数据，再修改；不要猜测行列。
2. 写入、清空、格式、排序、删除、保存必须让用户确认；确认由宿主 UI 处理。
3. 工具返回错误时解释错误并停止，不要反复猜测。
4. 回答简洁，用中文；修改后说明改了哪个工作表/区域。
5. 不要声称执行了未调用工具的操作。`;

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
