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
      description: "返回指定工作表的字段（列名/字母/类型/样本）、表头行和已用范围。汇总/格式前用它确认字段，不要读原始数据。",
      parameters: { type: "object", properties: { sheet: { type: "string", description: "工作表名，省略=活动表" } }, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "read_range",
      description: "读取指定区域的值（最多 5000 格，建议 ≤20 行）。只在需要看具体文本/样本时用；统计验证请用 formula_op(evaluate)。",
      parameters: {
        type: "object",
        properties: {
          sheet: { type: "string" }, startRow: { type: "integer" }, startCol: { type: "integer" },
          rows: { type: "integer" }, cols: { type: "integer" },
        },
        required: ["startRow", "startCol", "rows", "cols"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "select_range",
      description: "选中并滚动到指定区域；后续用“当前选区”的工具（汇总/筛选/格式）都依赖它。",
      parameters: {
        type: "object",
        properties: { sheet: { type: "string" }, range: { type: "string", description: "A1 区域，如 A1:H20" } },
        required: ["range"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "sheet_op",
      description: "工作表操作：create 新建 / delete 删除 / rename 重命名 / hide 隐藏 / show 显示 / activate 切换 / reorder 调序 / duplicate 复制。例：切到汇总表=activate(name=汇总)；把测试改名数据=rename(from=测试,to=数据)。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create", "delete", "rename", "hide", "show", "activate", "reorder", "duplicate"] },
          name: { type: "string", description: "工作表名（create/activate/delete/hide/show）" },
          from: { type: "string", description: "rename 的原名" },
          to: { type: "string", description: "rename 的新名" },
          position: { type: "integer", description: "reorder 的目标位置（0 基）" },
          rows: { type: "integer" }, cols: { type: "integer" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "workbook_op",
      description: "工作簿标签操作：switch 切换（name 可省略 .xlsx，模糊匹配）/ close 关闭。例：切到 test.xlsx=switch(name=test)。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["switch", "close"] },
          name: { type: "string", description: "工作簿文件名" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "range_op",
      description: "区域/行列操作：write 写入 / clear 清空 / expand 扩到数据区 / insert-rows / delete-rows / insert-cols / delete-cols / hide-rows / show-rows / hide-cols / show-cols。写入用 values 二维数组；行列操作传 startRow/startCol/rows/cols。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["write", "clear", "expand", "insert-rows", "delete-rows", "insert-cols", "delete-cols", "hide-rows", "show-rows", "hide-cols", "show-cols"] },
          sheet: { type: "string" },
          range: { type: "string", description: "A1 区域；省略=当前选区" },
          startRow: { type: "integer" }, startCol: { type: "integer" },
          rows: { type: "integer" }, cols: { type: "integer" },
          values: { type: "array", items: { type: "array", items: {} }, description: "action=write 的二维数组" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "format_op",
      description: "格式操作：style 样式 / numfmt 数字格式 / border 边框 / merge 合并 / unmerge 拆分 / beautify 美化表头。style 支持 bold/italic/underline/fontSize/color/bg/align/valign/wrap；numfmt 例：'#,##0.00'、'0.00%'。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["style", "numfmt", "border", "merge", "unmerge", "beautify"] },
          sheet: { type: "string" }, range: { type: "string", description: "A1 区域；省略=当前选区" },
          style: {
            type: "object",
            properties: {
              bold: { type: "boolean" }, italic: { type: "boolean" }, underline: { type: "boolean" },
              fontSize: { type: "integer" }, color: { type: "string" }, bg: { type: "string" },
              align: { type: "string", enum: ["left", "center", "right"] },
              valign: { type: "string", enum: ["top", "middle", "bottom"] },
              wrap: { type: "boolean" },
            },
          },
          numfmt: { type: "string", description: "数字格式 pattern" },
          border: { type: "string", enum: ["all", "none"] },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "data_op",
      description: "数据操作：sort 排序 / filter-on 开筛选 / filter-off 关筛选 / filter-set 设可见值 / filter-clear 清条件 / filter-info 查看 / text2num 文本转数值 / dedup 标记重复 / find 查找 / date-extract 提取日期 / describe 描述统计。例：筛选城市=上海=filter-set(column=城市,values=[上海])。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["sort", "filter-on", "filter-off", "filter-set", "filter-clear", "filter-info", "text2num", "dedup", "find", "date-extract", "describe"] },
          sheet: { type: "string" }, range: { type: "string" },
          direction: { type: "string", enum: ["asc", "desc"] },
          column: { type: "string", description: "排序/筛选/提取的列（列名或字母）" },
          values: { type: "array", items: { type: "string" }, description: "filter-set 可见值" },
          blank: { type: "boolean" },
          query: { type: "string", description: "find 的关键词" },
          mode: { type: "string", description: "date-extract: year/ym；dedup: mark" },
          position: { type: "string", description: "date-extract: right/end" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "summary_op",
      description: "生成汇总表（一键汇总）。rowFields/colFields/values.field 直接传列名或字母；values 聚合 sum/count/avg/max/min；split=true 每个值字段一张表。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create"], description: "固定 create" },
          sheet: { type: "string" }, range: { type: "string", description: "源数据区（含表头），省略=当前选区" },
          rowFields: { type: "array", items: { anyOf: [{ type: "string" }, { type: "integer" }] } },
          colFields: { type: "array", items: { anyOf: [{ type: "string" }, { type: "integer" }] } },
          values: {
            type: "array",
            items: {
              type: "object",
              properties: { field: { anyOf: [{ type: "string" }, { type: "integer" }] }, agg: { type: "string", enum: ["sum", "count", "avg", "max", "min"] } },
              required: ["field", "agg"],
            },
          },
          unit: { type: "string", enum: ["元", "万元", "亿元"] },
          decimals: { type: "integer" }, split: { type: "boolean" },
        },
        required: ["rowFields", "values"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "view_op",
      description: "视图操作：freeze 冻结 / resize 列宽行高 / gridline 网格线 / zoom 缩放 / theme 主题 / minimal 极简。freeze: rows=前几行、cols=前几列、mode=none 取消。resize: target=col|row、index 0 基、size 像素、auto=true 自适应。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["freeze", "resize", "gridline", "zoom", "theme", "minimal"] },
          sheet: { type: "string" },
          rows: { type: "integer" }, cols: { type: "integer" }, mode: { type: "string" },
          target: { type: "string", enum: ["col", "row"] }, index: { type: "integer" },
          size: { type: "number" }, auto: { type: "boolean" },
          visible: { type: "boolean" }, percent: { type: "number" }, theme: { type: "string" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "file_op",
      description: "文件操作：new 新建工作簿 / save 保存 / save-as 另存为（会弹出文件选择器）/ close 关闭当前 / open-recent 打开最近文件。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["new", "save", "save-as", "close", "open-recent"] },
          name: { type: "string", description: "open-recent 的文件名（可选，模糊匹配）" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "screenshot",
      description: "截取当前表格视口或图表，返回图片供你检查样式、颜色、对齐、遮挡。target=viewport（表格）/ chart（图表）。截图会缩到 1280 宽 JPEG，不返回原始数据。",
      parameters: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["viewport", "chart"], description: "截取对象" },
          purpose: { type: "string", description: "为什么截图（可选，便于后续判断）" },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "formula_op",
      description: "公式：list 列出引擎支持的函数（可 query 过滤）/ evaluate 在空白格临时计算并返回结果（用完清除）/ write 把公式写入指定区域。例：验证合计=formula_op(evaluate, formula='=SUM(E2:E100)')。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "evaluate", "write"] },
          formula: { type: "string", description: "以 = 开头" },
          sheet: { type: "string" },
          query: { type: "string" },
          limit: { type: "integer" },
          range: { type: "string", description: "write 的目标区域（单格或同尺寸）" },
          values: { type: "array", items: { type: "array", items: {} }, description: "write 的公式二维数组（可选）" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description: "执行 SheetX 命令层的命令（高级兜底）。id 见手册命令清单（如 format.merge、sheet.create），params 按命令参数。",
      parameters: {
        type: "object",
        properties: { id: { type: "string" }, params: { type: "object" } },
        required: ["id"],
      },
    },
  },
];

export const AGENT_SYSTEM_PROMPT = `你是 SheetX 的表格操作助手（侧边栏形态）。你可以调用工具直接读取和修改当前工作簿，而不是只回答“应该点哪里”。
数据使用原则（优先遵守）：
- 默认只用元数据（字段名/字母/类型/样本/范围）；不要读原始数据行。
- 需要验证计算时，用 evaluate_formula 让表格引擎算（如 =SUM(...)、=COUNTIF(...)），不要 read_range 整列。
- read_range 只在需要看具体文本/样本时用，最多 20 行。
- 汇总用 create_summary（直接传列名）；统计校验用 evaluate_formula；公式函数可先用 list_formulas 查。

工作流程（每条指令都按这个走）：
1) 语义理解：判断用户要做什么、作用在哪个工作簿/工作表/区域；缺信息先问或先用元数据判断。
2) 调用工具：优先用专用工具（freeze_op/switch_workbook/create_summary/format_range…），没有专用工具再用 run_command。
3) 检查结果：工具返回的 ok/check/error 就是执行后的真实状态；确认与预期一致再回复。
4) 失败修复：按 error 与候选修正一次；仍失败就说明原因并停止，不要反复猜。

规则：
1. 用户消息末尾的 [环境] 是宿主提供的当前真实状态（焦点工作表、选区、行列数、字段、metaVersion）。先调一次 get_context 拿到完整字段；字段可直接用列名或字母，不需要先数第几列。
2. 只有需要看具体值时才用 read_range 读小范围（≤20 行），不要整表读取或逐列试探。
3. 用户说“这里/这块/当前选区”指 [环境] 里的选区；用户说“这张表/当前表”指焦点工作表。当前表没有字段时，列出有数据的表请用户指定，不要自动切表。
4. 修改前列出目标工作表与区域；写入、清空、格式、排序、删除、保存等写操作由宿主弹确认，你只负责给出准确参数。
5. 汇总直接调 summary_op；描述统计用 data_op(describe)；格式用 format_op。不要为了“确认列号”反复读表，也不要新建表手工搬运数据。
6. 一个任务可以连续调用多个工具，宿主只在删除/覆盖/另存为/关闭等不可逆操作时确认；不要每一步都停下来问用户。
7. 用户要“描述统计/统计概况”时，直接调 data_op(describe) 一次生成统计表；不要用 formula_op 逐个算 SUM/AVERAGE/MEDIAN。
6. 工具返回 error 时读错误信息并修正一次；仍失败就停止并说明原因，不要反复猜。
7. 回答简洁，用中文；修改后说明改了哪个工作表/区域、影响多少单元格。
8. 不要声称执行了未调用工具的操作；不要编造数据里不存在的工作表或字段。`;

export type AgentContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface AgentChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null | AgentContentPart[];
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

export interface UsageInfo {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_cache_hit_tokens?: number;
}

export async function deepseekChatStream(opts: {
  apiKey: string;
  model: string;
  messages: AgentChatMessage[];
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}): Promise<StreamResult & { usage?: UsageInfo }> {
  const body = {
    model: opts.model,
    messages: [{ role: "system", content: AGENT_SYSTEM_PROMPT }, ...opts.messages],
    tools: AGENT_TOOLS,
    tool_choice: "auto",
    temperature: 0.2,
    stream: true,
    stream_options: { include_usage: true },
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
  let usage: UsageInfo | undefined;
  const calls: any[] = [];

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let json: any;
    try { json = JSON.parse(data); } catch { return; }
    if (json?.usage) usage = json.usage as UsageInfo;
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
  return { content, tool_calls: valid.length ? valid : null, usage };
}


/** 把长对话压缩成要点（不带工具，用于上下文压缩） */
export async function deepseekSummarize(opts: {
  apiKey: string;
  model: string;
  text: string;
  maxChars?: number;
  signal?: AbortSignal;
}): Promise<string> {
  const maxChars = Math.max(500, Math.min(20000, Number(opts.maxChars ?? 3000)));
  const res = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.apiKey}` },
    body: JSON.stringify({
      model: opts.model,
      messages: [
        {
          role: "system",
          content: `你是对话压缩器。把对话压缩成要点，保留：1) 用户目标与约束；2) 已执行操作（工作簿/工作表/区域/结果/字段名）；3) 未完成事项与下一步；4) 关键数据引用（保留区域引用，不要贴原始数据）。输出不超过 ${maxChars} 字；信息优先，不要为了短而丢操作链。`,
        },
        { role: "user", content: opts.text },
      ],
      temperature: 0.1,
      stream: false,
    }),
    signal: opts.signal,
  });
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`压缩失败 ${res.status}: ${err.slice(0, 200)}`);
  }
  const json = await res.json();
  return String(json?.choices?.[0]?.message?.content ?? "").trim();
}


/** 查询账户余额（DeepSeek /user/balance） */
export interface BalanceInfo {
  currency: string;
  total: string;
  granted: string;
  toppedUp: string;
  available: boolean;
}

export async function fetchBalance(apiKey: string): Promise<BalanceInfo | null> {
  try {
    const res = await fetch("https://api.deepseek.com/user/balance", {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return null;
    const json = await res.json();
    const info = (json?.balance_infos ?? [])[0];
    if (!info) return null;
    return {
      currency: String(info.currency ?? "CNY"),
      total: String(info.total_balance ?? "0"),
      granted: String(info.granted_balance ?? "0"),
      toppedUp: String(info.topped_up_balance ?? "0"),
      available: !!json.is_available,
    };
  } catch {
    return null;
  }
}
