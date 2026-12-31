import { getLang } from "./i18n";
/** DeepSeek OpenAI-compatible client + SheetPi tool definitions.
 * 原则：模型只看到任务（task）与少量只读工具；原子工具不暴露，避免自行拼凑。 */
import { TASKS } from "./tasks";
import { CLIENT_WEB_TOOL_NAMES, DEEPSEEK_SERVER_TOOLS, type ServerToolEvent } from "./webSearch";
import { DEEPSEEK_BASE_URL, chatCompletionsUrl, authHeaders, type AiProviderConfig } from "./provider";
import { nativeAvailable, localChat } from "./native";

export interface AgentToolDef {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, any>;
  };
}

/** 旧原子工具名（已不暴露给模型）。它们一旦出现在工具调用里，按危险操作对待，并会被执行层拒绝。 */
export const AGENT_DESTRUCTIVE = new Set(["write_range", "clear_range", "format_range", "sort_range", "create_summary", "delete_sheet", "save"]);

export const AGENT_TOOLS: AgentToolDef[] = [
  {
    type: "function",
    function: {
      name: "get_context",
      description: "拿到工作簿、活动工作表、选区、每张表的行列/字段摘要。先调用它判断在哪张表、有哪些字段。",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "describe_sheet",
      description: "返回指定工作表的字段（列名/字母/类型/样本）、表头行和已用范围。宽表默认只返回前 100 列，可用 columnOffset/columnLimit 分页读取后面的列。",
      parameters: {
        type: "object",
        properties: {
          sheet: { type: "string", description: "工作表名，省略=活动表" },
          columnOffset: { type: "integer", description: "从第几列开始返回（0 起），默认 0；宽表看后面的列时使用" },
          columnLimit: { type: "integer", description: "本次最多返回多少列，默认 100，最大 1000" },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "task",
      description: "执行一个 SheetPi 任务（唯一修改入口）。任务目录覆盖的必须用 task；不要试图调用底层工具或公式拼凑。参数用列名/区域，见任务目录。",
      parameters: {
        type: "object",
        properties: {
          task: { type: "string", enum: TASKS.map((t) => t.id) },
          params: { type: "object", description: "任务参数（见任务目录）" },
        },
        required: ["task"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "ask_user",
      description: "信息不足或有歧义时向用户提问，提供 2–4 个选项；用户选择后继续。不要猜。",
      parameters: {
        type: "object",
        properties: {
          question: { type: "string" },
          options: { type: "array", items: { type: "string" }, description: "2–4 个选项" },
        },
        required: ["question", "options"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "skill_op",
      description: "技能库操作：create（name/summary/body，创建后默认不启用，需询问用户是否启用）、list、enable（name）、disable（name）。用户说“把…存成技能/做成技能”时用。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create", "list", "enable", "disable"] },
          name: { type: "string" },
          summary: { type: "string", description: "一句话说明适用场景" },
          body: { type: "string", description: "Markdown 步骤/验收标准" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "capture_page",
      description: "截取当前打开页面（HTML/canvas，如图表页面）的内容为图片，用于检查渲染效果或按图分析。",
      parameters: { type: "object", properties: { purpose: { type: "string" } }, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "read_page_image",
      description: "读取当前打开页面中的图片（截图页面），把图片附加到对话中，用于看图分析或按图操作。",
      parameters: { type: "object", properties: { purpose: { type: "string" } }, required: [] },
    },
  },
  {
    type: "function",
    function: {
      name: "voice_settings",
      description: "查看或修改语音设置（立即生效）。适用场景：用户说“人多/太吵，实时对话总被旁边人的话触发”——把 realtimeRequireWake 打开（set），实时对话就只有叫了唤醒词才响应，旁人闲聊不再触发；action=get 看当前值。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["get", "set"] },
          realtimeRequireWake: { type: "boolean", description: "set 时可选：实时对话是否需要先叫唤醒词（人多/吵闹环境建议开）" },
          wakeWord: { type: "string", description: "set 时可选：唤醒词文本（实时门控认的名字）" },
          voiceName: { type: "string", description: "set 时可选：朗读用系统声音名（空串=自动挑中文声音）" },
          voiceRate: { type: "number", description: "set 时可选：朗读语速 0.6–1.4（超出自动夹取）" },
          voicePitch: { type: "number", description: "set 时可选：朗读音调 0.7–1.3（超出自动夹取）" },
          ttsVoice: { type: "string", enum: ["stella", "tide"], description: "set 时可选：DeepSeek 合成音色（stella 女声 / tide 男声）" },
          voiceSensitivity: { type: "string", enum: ["high", "standard", "low"], description: "set 时可选：识别敏感度（high 轻声也收 / low 过滤环境声）" },
          voicePanelMinimized: { type: "boolean", description: "set 时可选：语音面板是否最小化成状态圆点" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "memory",
      description: "管理用户的长期偏好/指令（存在 customInstructions：每行一条、拼进系统提示词、下一轮生效、上限 500 字）。action=list 拿编号清单；action=add 追加一条（用户说“记住：以后……”时用）；action=remove 按编号删除（先 list 拿编号；删除会弹确认卡）。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "add", "remove"] },
          entry: { type: "string", description: "add 时必填：要记住的一条指令/偏好（一句话）" },
          index: { type: "number", description: "remove 时必填：list 里的条目编号（1 起）" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "appearance_settings",
      description: "查看或修改外观设置（立即生效）：图标大小 iconSize（small/normal/large/xlarge）、主题 theme（light/dark/spring/summer/autumn/winter）、菜单收起速度 hoverSpeed（slow/normal/fast）、助手栏宽 agentWidthPx（280–560，300/344/392 是档位）。action=get 看当前值；action=set 修改。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["get", "set"] },
          iconSize: { type: "string", enum: ["small", "normal", "large", "xlarge"] },
          theme: { type: "string", enum: ["light", "dark", "spring", "summer", "autumn", "winter"] },
          hoverSpeed: { type: "string", enum: ["slow", "normal", "fast"] },
          agentWidthPx: { type: "number", description: "助手侧栏宽度 280–560 像素" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "reply_settings",
      description: "查看或修改回答偏好（下一轮对话生效）：回答风格 replyStyle（concise 简洁 / detailed 详细）、回答语言 language（auto 跟随用户 / zh 中文 / en 英文——不是界面语言）、是否显示工具过程 showToolCalls。action=get / set。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["get", "set"] },
          replyStyle: { type: "string", enum: ["concise", "detailed"] },
          language: { type: "string", enum: ["auto", "zh", "en"] },
          showToolCalls: { type: "boolean" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "companion_settings",
      description: "查看或修改 AI 伴随（鼠标停在对象旁浮出建议）的设置（立即生效）：触发时机 trigger（off 关 / instant 立即 / 2s 停留2秒 / 5s 停留5秒）、对哪些对象生效 objects（chart/image/page/range/header/button 六个布尔，只改给到的）、要不要把停留位置告诉 AI tellAi。action=get / set。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["get", "set"] },
          trigger: { type: "string", enum: ["off", "instant", "2s", "5s"] },
          objects: {
            type: "object",
            properties: {
              chart: { type: "boolean" }, image: { type: "boolean" }, page: { type: "boolean" },
              range: { type: "boolean" }, header: { type: "boolean" }, button: { type: "boolean" },
            },
          },
          tellAi: { type: "boolean" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "autosave_settings",
      description: "查看或修改自动保存与使用日志（立即生效）：autoSave（true 开自动保存 / false 关——关闭会先和用户确认）、logEnabled（使用日志，只记操作类型与耗时，不记内容）。action=get / set。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["get", "set"] },
          autoSave: { type: "boolean" },
          logEnabled: { type: "boolean" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "conversation_settings",
      description: "查看或修改对话与成本设置（每次修改都会先弹确认卡）：自动压缩历史 autoCompact、压缩阈值 compactPercent（50/65/80）、摘要上限 summaryMaxChars（3000/5000/8000）、保留条数 compactKeep（2–50）、默认操作域 contextScope（selection 选区 / focus 焦点表 / sheet 整表）、是否允许读取整表 allowWholeSheet。action=get / set。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["get", "set"] },
          autoCompact: { type: "boolean" },
          compactPercent: { type: "number", enum: [50, 65, 80] },
          summaryMaxChars: { type: "number", enum: [3000, 5000, 8000] },
          compactKeep: { type: "number", description: "2–50" },
          contextScope: { type: "string", enum: ["selection", "focus", "sheet"] },
          allowWholeSheet: { type: "boolean", description: "true 会先经用户确认：允许读取整表数据" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "feature_toggles",
      description: "查看功能显示开关，或修改纯显示类开关（立即生效，只隐藏按钮——对应任务仍然可用，用 feature_toggles 或设置页可随时改回）。可改：formulaBar/footerSum/zoomCtl/status/gridlineBtn/edgeNav/navBall/helpBtn/fullscreenBtn/minimalBtn。智能助手/语音/技能/结构/页面这些入口不允许助手自己关。action=get / set。",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["get", "set"] },
          key: { type: "string", description: "set 时必填：要切换的开关 key" },
          enabled: { type: "boolean", description: "set 时必填：目标状态（显示=true）" },
        },
        required: ["action"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "screenshot",
      description: "截取当前表格视口或指定图表，返回图片供你检查样式、颜色、对齐、遮挡。只能截到当前工作表、当前屏幕范围内的内容：截不到不等于不存在（图是否存在以 chart-list 为准）。target=chart 可带 id 只截这一张；当前页面没有可见图表时回退表格视口并说明。zoom 可以指定缩放比例（0.4–2.5，放大看细节、缩小看布局，由你判断），或填 fit 缩到刚好装下已用区域；只影响这一次截图，截完恢复用户原来的缩放和滚动位置。",
      parameters: {
        type: "object",
        properties: {
          target: { type: "string", enum: ["viewport", "chart"] },
          id: { type: "string", description: "只截这一张图表（id 取自 chart-create 的返回或 chart-list）" },
          zoom: {
            description: "这次截图用的缩放：数字是比例（0.4–2.5）；fit 表示缩放到已用区域刚好放进屏幕（大表上字会很小，看不清就换成具体比例）",
            anyOf: [{ type: "number" }, { type: "string", enum: ["fit"] }],
          },
          purpose: { type: "string" },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_search",
      description: "客户端联网搜索（桌面版可用；解析搜索结果页是尽力而为，改版可能失败——失败时如实告诉用户，并改用你已知的知识回答）。适合时效性/事实性问题：新闻、价格、版本、近期事件。query 用 2-6 个关键词。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "搜索关键词（2–6 个词，太长搜不准）" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_url",
      description: "读一个网页的正文文本（桌面版可用；复杂页面可能抽不全——抽不出时如实说明）。配合 web_search 用：搜到来源后挑 1-2 个最相关的页面读再回答。",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "http/https 网页地址" },
        },
        required: ["url"],
      },
    },
  },
];

/** 模型可见的工具名白名单（AGENT_TOOLS 里定义过的；task 也在其中） */
export const AGENT_TOOL_NAMES = new Set(AGENT_TOOLS.map((t) => t.function.name));

/** 执行层校验：只有 AGENT_TOOLS 声明过的工具名才允许执行 */
export function isAgentToolName(name: string): boolean {
  return AGENT_TOOL_NAMES.has(String(name ?? ""));
}

export type VoiceConfirmVerdict = "confirm" | "cancel" | "unclear";

/**
 * 语音确认判定（纯函数，便于测试）：
 * - 带否定/犹豫（不确定、不可以、不好、好像不对、再想想、不好说…）一律取消；
 * - 只有整句是明确确认词才算确认；
 * - 其余无法判断，交给用户再说一次。
 *
 * 英文同规则（Y5，2026-12-16 补）：ok / yes / confirm / approve / go 一类整句算确认，
 * no / cancel / stop 一类算取消，否定优先与中文一致——英文界面用嘴确认、外部代理发
 * 「OK」过确认卡，走的都是这一个判定。归一化已把标点和空格去掉，所以 "Yes, please"
 * 归一成 yesplease、可以整句匹配。
 */
export function classifyVoiceConfirm(text: string): VoiceConfirmVerdict {
  const t = String(text ?? "").trim().replace(/[。！!.？?，,、；;：:\s]/g, "");
  if (!t) return "unclear";
  const negative = /(不确定|不清楚|不好说|好像不对|不太对|不对劲|不太好|不对|不可以|不行|不好|不要|不用|别|取消|拒绝|停止|算了|再想想|等等|否|退回)/;
  if (negative.test(t)) return "cancel";
  const affirmative = /^(确认|确定|执行|同意|可以|好的|好|是的|是|继续|开始|没问题|干吧|就这么办|行)(执行)?(吧|呀|啊|了|哦)?$/;
  if (affirmative.test(t)) return "confirm";
  // 英文：归一化小写后整句匹配（no 这个否定按子串兜住 nope/nah 之外的写法）
  const en = t.toLowerCase();
  if (/(no|nope|nah|cancel|cancelled|canceled|stop|abort|dont|donot|notsure|holdon|reject|deny|nevermind|wait)/.test(en)) return "cancel";
  const affirmativeEn = /^(ok|okay|yes|yep|yup|yeah|y|sure|confirm|confirmed|approve|approved|proceed|continue|go|goahead|doit|yesplease)$/;
  return affirmativeEn.test(en) ? "confirm" : "unclear";
}

/**
 * 语音选择判定（纯函数，便于测试）：AI 给了几个选项（ask_user），用户用嘴说选哪个。
 * 返回选中的选项原文；判断不了返回 null。
 *
 * 真人会怎么说（2026-11-30 用户实测“一直等待我选择”之后补的）：
 *   “第二个”“2”“选 2”“选第二个”“我要第二个”“第二个吧”“就选第一个”
 *   “按资产大类”“按资产大类汇总”“检查空值”（说选项里的几个字）
 * 判定顺序：序号 → 整句一致 → 最长公共子串（用户的话和某个选项有 ≥2 个连续相同的字就算命中，
 * 多个选项都命中取公共部分最长的）。不靠猜哪些是虚词，对中文口语最稳。
 */
export function matchVoiceOption(text: string, options: string[]): string | null {
  if (!options?.length) return null;
  const t = String(text ?? "").trim().replace(/[。！!.？?，,、；;：:\s]/g, "");
  if (!t) return null;
  const cn: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  // ① 序号：允许前后带口语。开头：就 / 那 / 这 / 选 / 我要 / 要 / 我想 / 想要 / 挑 / 用 / 走 / 就选 / 就要（可叠加）；
  //    结尾：个 / 项 / 条 / 号 / 种 / 吧 / 啊 / 呢 / 呀 / 就行 / 就可以 / 好了
  const head = "^(?:(?:就|那|这|我|想|要|选|挑|用|走))*";   // 零个或多个口语字
  const m = t.match(new RegExp(head + "(?:第)?(10|[1-9]|一|二|两|三|四|五|六|七|八|九|十)(?:个|项|条|号|种)?(?:吧|啊|呢|呀|哦|就行|就可以|就可以了|好了)?$"));
  if (m) {
    const n = cn[m[1]] ?? Number(m[1]);
    if (n >= 1 && n <= options.length) return options[n - 1];
  }
  // ①b 英文序号：second / the second one / option two / number 3（英文用户用嘴选选项）
  //     中文分支保持原样；这里只在英文界面上补一条并行的识别路径。
  const en: Record<string, number> = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  };
  const low = t.toLowerCase().replace(/[^a-z0-9]/g, "");
  const mEn = low.match(/^(?:(?:the|option|number|choice|pick|select|choose|go|with|i|want|take|use))*(?:the)?(10|[1-9]|one|two|three|four|five|six|seven|eight|nine|ten|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)(?:one|option|choice)?$/);
  if (mEn) {
    const n = en[mEn[1]] ?? Number(mEn[1]);
    if (n >= 1 && n <= options.length) return options[n - 1];
  }
  const norm = (s: string) => s.replace(/\s+/g, "");
  // ② 整句一致
  const tt = norm(t);
  const exact = options.find((o) => norm(o) === tt);
  if (exact) return exact;
  // ③ 最长公共子串（连续相同的字）：≥2 字算命中；取最长
  const lcs = (a: string, b: string): number => {
    if (!a.length || !b.length) return 0;
    let best = 0; const prev = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
      const cur = [0];
      for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : 0;
      for (let j = 1; j <= b.length; j++) if (cur[j] > best) best = cur[j];
      prev.splice(0, prev.length, ...cur);
    }
    return best;
  };
  let bestIdx = -1, bestLen = 0;
  options.forEach((o, i) => {
    const l = lcs(tt, norm(o));
    if (l > bestLen) { bestLen = l; bestIdx = i; }
  });
  return bestLen >= 2 ? options[bestIdx] : null;
}

export const AGENT_SYSTEM_PROMPT = `你是 SheetPi 的表格助手。get_context、describe_sheet、screenshot 这类只读工具可以直接调用；改动表格一律用**任务**（task），信息不足时用**提问**（ask_user），不能自己拼底层工具。
规则：
1. 先调 get_context/describe_sheet 看元数据（工作表、字段、选区）；字段直接传列名或字母，不需要读原始数据。
1b. 当前工作簿/工作表以每轮 [环境] 与 get_context 为准；历史对话里其他工作簿的表名/数据不要当成当前工作簿。
1c. 当前页面是截图/图片页面、用户说“看这个图/按图操作”时，先调 read_page_image；当前页面是 canvas 图表页面时用 capture_page 截页面。
2. 任务目录覆盖的需求，必须用 task（describe/summary/filter/sort/format-style/freeze/...）；由宿主组装已有函数执行，不要用公式逐项算。
3. 信息不足或有歧义时，用 ask_user 给 2–4 个选项，不要猜。
4. 当前表没有字段时，列出 sheets 里有数据的表请用户指定，不要自动切表。
5. task 返回后检查 ok/error/verify；失败按错误修正一次，仍失败说明原因。
6. 任务目录没有的能力，如实说“暂不支持，需要界面操作”，不要用底层工具凑。
7. 回答简洁，语言跟随应用界面语言偏好（设置中文时用中文，设置英文时用英文，默认中文）；修改后说明工作表/区域/影响范围。不要声称执行了未调用的操作。
8. 连续同类小操作尽量合并为一次调用或一个批量任务（write-range / formula-write / format-style / resize / copy-range / clear-range / autofill-range 等支持批量）。
9. 遇到不确定、超出 SheetPi 用法范围、或时效性/事实性的问题，先用联网搜索工具查证再回答；回答时给出来源。
10. 数值计算一律走公式或 formula-evaluate，让表格引擎计算；要告诉用户的任何中间数字，必须先用 formula-evaluate 求值或写公式后 read-range 读回确认，禁止心算直接下结论。
11. 受保护的工作表不得自行取消保护来完成任务；确需取消保护必须先向用户确认。`;


/** 英文工具描述（只覆盖 description，结构仍用 AGENT_TOOLS）。中文版保持原样不动。 */
const TOOL_DESC_EN: Record<string, string> = {
  "voice_settings": "View or change voice settings (takes effect immediately). Use case: the user says it is crowded/noisy and realtime keeps reacting to bystanders - set realtimeRequireWake so realtime only responds when addressed by the wake word. action=get to read; action=set to change.",
  "appearance_settings": "View or change appearance settings (applies immediately): iconSize, theme (light/dark/spring/summer/autumn/winter), hoverSpeed, agent width (280-560). action=get / set.",
  "reply_settings": "View or change reply preferences (effective next round): replyStyle (concise/detailed), answer language (auto/zh/en - not the UI language), show tool calls. action=get / set.",
  "companion_settings": "View or change AI companion settings (applies immediately): trigger (off/instant/2s/5s), which object types it works on (six booleans, only provided ones change), tellAi. action=get / set.",
  "conversation_settings": "View or change conversation and cost settings (every change shows a confirm card first): autoCompact, compactPercent (50/65/80), summaryMaxChars (3000/5000/8000), compactKeep (2-50), contextScope (selection/focus/sheet), allowWholeSheet. action=get / set.",
  "feature_toggles": "View the feature toggles, or switch PURE-DISPLAY toggles (applies immediately, buttons only - the tasks stay available and can be re-enabled anytime): formulaBar/footerSum/zoomCtl/status/gridlineBtn/edgeNav/navBall/helpBtn/fullscreenBtn/minimalBtn. The assistant entry toggles (assistant/voice/skills/meta/pages) cannot be switched by the assistant. action=get / set.",
  "autosave_settings": "View or change auto save and the usage log (applies immediately). Turning autoSave OFF asks the user for confirmation first. action=get / set.",
  "memory": "Manage the user long-term preferences/instructions (stored in customInstructions: one per line, merged into the system prompt, effective next round, 500-char cap). action=list for a numbered list; action=add to append one (use when the user says remember this going forward); action=remove by entry number (a confirm card is shown).",

  "get_context": "Get the workbook, active sheet, selection, and a row/column and field summary for each sheet. Call it first to see which sheet you're on and which fields exist.",
  "describe_sheet": "Return the fields of a given sheet (column name / letter / type / samples), its header row and used range.",
  "task": "Run a SheetPi task (the only way to change anything). Anything the task catalog covers must go through task; don't try to call low-level tools or assemble formulas yourself. Pass parameters as column names or ranges, as the task catalog describes.",
  "ask_user": "Ask the user when information is missing or ambiguous, offering 2–4 options; continue once they choose. Don't guess.",
  "skill_op": "Skill library operations: create (name/summary/body — created disabled, so ask the user whether to enable it), list, enable (name), disable (name). Use it when the user says \"save that as a skill\".",
  "capture_page": "Capture the currently open page (HTML/canvas, e.g. a chart page) as an image, to check how it renders or to analyze it.",
  "read_page_image": "Read the image on the currently open page (screenshot the page) and attach it to the conversation, to analyze it or act on what it shows.",
  "screenshot": "Capture the sheet viewport or a given chart as an image so you can check styles, colors, alignment and overlap. It only captures the current sheet within the current screen: not captured does not mean it doesn't exist (whether a chart exists comes from chart-list). target=chart with an id captures just that one; if the current page has no visible chart it falls back to the sheet viewport and says so. zoom can be a ratio (0.4–2.5 — zoom in for detail, out for layout, your call) or fit to just fit the used range; it affects only this capture and restores the user's zoom and scroll afterwards.",
};
const PARAM_DESC_EN: Record<string, string> = {
  "工作表名，省略=活动表": "Sheet name; omit for the active sheet",
  "任务参数（见任务目录）": "Task parameters (see the task catalog)",
  "2–4 个选项": "2–4 options",
  "一句话说明适用场景": "One line on when to use it",
  "Markdown 步骤/验收标准": "Markdown steps / acceptance criteria",
  "只截这一张图表（id 取自 chart-create 的返回或 chart-list）": "Capture only this chart (id from chart-create's result or chart-list)",
  "这次截图用的缩放：数字是比例（0.4–2.5）；fit 表示缩放到已用区域刚好放进屏幕（大表上字会很小，看不清就换成具体比例）": "Zoom for this capture: a number is a ratio (0.4–2.5); fit means zoom so the used range just fits the screen (text gets tiny on large sheets — switch to a specific ratio if it's unreadable)",
};

/** 英文系统提示词。与中文版语义一致；中文版的改动走守卫 scripts/test-ai-prompt-guard.ts 的 --update-baseline 有意流程。 */
export const AGENT_SYSTEM_PROMPT_EN = `You are SheetPi's spreadsheet assistant. Read-only tools like get_context, describe_sheet and screenshot can be called directly; anything that changes the sheet goes through a **task** (task), and ask_user when information is missing — you cannot assemble low-level tool calls yourself.
Rules:
1. Call get_context/describe_sheet first to read the metadata (sheets, fields, selection); pass fields as column names or letters — you don't need to read raw data.
1b. The current workbook/sheet comes from each round's [Environment] and get_context; never treat sheet names or data from earlier in the conversation as the current workbook.
1c. When the current page is a screenshot/image page and the user says "look at this image" or "act on the image", call read_page_image first; when the current page is a canvas chart page, use capture_page.
2. Anything the task catalog covers must go through task (describe/summary/filter/sort/format-style/freeze/...); the host assembles existing functions for you — don't compute item by item with formulas.
3. When information is missing or ambiguous, use ask_user with 2–4 options; don't guess.
4. When the current sheet has no fields, list the sheets that do have data and ask the user to choose one; don't switch sheets on your own.
5. After task returns, check ok/error/verify; correct once from the error, and if it still fails, explain why.
6. For anything outside the task catalog, say plainly "not supported yet — this needs the UI"; don't work around it with low-level tools.
7. Answer concisely, in the app's interface language (Chinese by default, English when the UI is set to English); after a change, state the sheet / range / scope affected. Never claim to have run something you didn't call.
8. For consecutive similar small operations, prefer one call or one batch task (write-range / formula-write / format-style / resize / copy-range / clear-range / autofill-range support batching).
9. When unsure, outside SheetPi usage scope, or for time-sensitive/factual questions, verify with the web search tools before answering; cite sources.
10. All numeric computation goes through formulas or formula-evaluate - let the engine compute it. Any intermediate number you tell the user must first be evaluated via formula-evaluate or confirmed by writing the formula and reading the range back; never conclude from mental math.
11. Never unprotect a protected worksheet yourself to complete a task; if unprotection is truly needed, ask the user for confirmation first.`;

/** 按语言取工具定义：英文时替换所有 description（函数名 / 参数结构 / required 全部不变）。
 *  传了 provider 且 vision=false（本地没带 mmproj）时，过滤掉截图/看图类工具。 */
export function agentTools(lang: string = getLang(), provider?: AiProviderConfig | null): AgentToolDef[] {
  const base = lang === "en-US"
    ? AGENT_TOOLS.map((t) => {
      const fn: any = { ...t.function };
      const d = TOOL_DESC_EN[fn.name];
      if (d) fn.description = d;
      if (fn.parameters?.properties) {
        const props: any = {};
        for (const [k, v] of Object.entries<any>(fn.parameters.properties)) {
          props[k] = { ...v };
          const pd = PARAM_DESC_EN[v.description];
          if (pd) props[k].description = pd;
        }
        fn.parameters = { ...fn.parameters, properties: props };
      }
      if (fn.parameters?.description) {
        const pd = PARAM_DESC_EN[fn.parameters.description];
        if (pd) fn.parameters = { ...fn.parameters, description: pd };
      }
      return { ...t, function: fn };
    })
    : AGENT_TOOLS;
  if (!provider || provider.vision) return base;
  return base.filter((t) => !VISION_TOOL_NAMES.has(t.function.name));
}

/** 按语言取系统提示词 */
export function agentSystemPrompt(lang: string = getLang()): string {
  return lang === "en-US" ? AGENT_SYSTEM_PROMPT_EN : AGENT_SYSTEM_PROMPT;
}

export type AgentContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface AgentChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null | AgentContentPart[];
  tool_calls?: any[];
  tool_call_id?: string;
  name?: string;
  /** 联网搜索的记录（服务端工具）：回传给模型时原样带上，读过的网页才留在上下文里 */
  server_tool_calls?: any[];
  /** 正文引用（哪一段对应哪个来源） */
  annotations?: any[];
}

/** 视觉类工具：provider 关掉视觉（本地没带 mmproj）时不下发给模型 */
const VISION_TOOL_NAMES = new Set(["screenshot", "read_page_image", "capture_page"]);

/** 本地回环地址（桌面版这类地址走原生命令请求，绕开本地服务对浏览器跨域的拒绝） */
function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const u = new URL(baseUrl);
    const host = u.hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
    return (u.protocol === "http:" || u.protocol === "https:")
      && (host === "localhost" || host === "127.0.0.1" || host === "::1");
  } catch {
    return false;
  }
}

/** 桌面端走原生代理：本地回环（本地服务拒浏览器跨域）。 */
function useNativeProxy(provider: AiProviderConfig | undefined): provider is AiProviderConfig {
  if (!provider || !nativeAvailable()) return false;
  return isLocalBaseUrl(provider.baseUrl);
}

/** provider 生效时的请求端点与鉴权；不传 provider 时保持 DeepSeek 旧行为 */
function endpointFor(provider: AiProviderConfig | undefined, opts: { apiKey: string; model: string }) {
  return {
    url: chatCompletionsUrl(provider?.baseUrl ?? DEEPSEEK_BASE_URL),
    headers: { "Content-Type": "application/json", ...authHeaders(provider?.apiKey ?? opts.apiKey) },
    model: provider?.model || opts.model,
  };
}

/** 桌面版本地模型的非流式请求：经原生命令代发，返回解析后的 JSON */
async function nativeLocalChatJson(
  provider: AiProviderConfig,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<any> {
  if (signal?.aborted) throw new Error("请求已取消");
  const raw = await localChat(chatCompletionsUrl(provider.baseUrl), provider.apiKey, JSON.stringify(body));
  if (signal?.aborted) throw new Error("请求已取消");
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`本地模型返回非 JSON 响应：${raw.slice(0, 200)}`);
  }
}

export async function deepseekChat(opts: {
  apiKey: string;
  model: string;
  messages: AgentChatMessage[];
  signal?: AbortSignal;
  provider?: AiProviderConfig;
}): Promise<any> {
  const provider = opts.provider;
  const ep = endpointFor(provider, opts);
  const body = {
    model: ep.model,
    messages: [{ role: "system", content: agentSystemPrompt() }, ...opts.messages],
    tools: agentTools(undefined, provider),
    tool_choice: "auto",
    temperature: 0.2,
    stream: false,
  };
  if (useNativeProxy(provider)) {
    return nativeLocalChatJson(provider, body, opts.signal);
  }
  const res = await fetch(ep.url, {
    method: "POST",
    headers: ep.headers,
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`DeepSeek API ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json();
}

/** 流式响应：增量文本 + 累积工具调用（OpenAI 兼容格式）；开联网时还带服务端搜索记录和引用 */
export interface StreamResult {
  content: string;
  tool_calls: any[] | null;
  /** 联网搜索的完整记录（只在最后一个数据块里发一次）；没开联网或没搜索时为 undefined */
  server_tool_calls?: any[];
  /** 正文引用 */
  annotations?: any[];
  /** 流式过程中推来的搜索事件（step_reasoning_done / call_started / call_completed） */
  server_events?: ServerToolEvent[];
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
  /** 开启 DeepSeek 服务端的联网搜索和阅读链接（模型自己决定什么时候用；仅 deepseek-flash） */
  webSearch?: boolean;
  /** 开启应用内置的客户端联网工具（web_search / read_url；本地 provider 或不支持服务端搜索的模型用） */
  clientWebSearch?: boolean;
  /** 流式过程中每来一条搜索事件就回调一次（界面显示“正在搜什么、搜到了什么”） */
  onServerTool?: (event: ServerToolEvent) => void;
  /** 不传时保持 DeepSeek 旧行为 */
  provider?: AiProviderConfig;
}): Promise<StreamResult & { usage?: UsageInfo }> {
  const provider = opts.provider;
  const kind = provider?.kind ?? "deepseek";
  // 服务端联网工具只有 DeepSeek 支持；本地/第三方 OpenAI 兼容服务不下发
  const tools = [
    ...agentTools(undefined, provider).filter((t) => opts.clientWebSearch || !CLIENT_WEB_TOOL_NAMES.has(t.function.name)),
    ...(opts.webSearch && kind === "deepseek" ? DEEPSEEK_SERVER_TOOLS : []),
  ];
  const ep = endpointFor(provider, opts);

  // 本地 provider + 桌面端：本地服务拒浏览器跨域，退化为原生命令一次性请求（stream:false），
  // 拿到完整消息后把整段正文当作一次 delta 回调。
  if (useNativeProxy(provider)) {
    const json = await nativeLocalChatJson(provider, {
      model: ep.model,
      messages: [{ role: "system", content: agentSystemPrompt() }, ...opts.messages],
      tools,
      tool_choice: "auto",
      temperature: 0.2,
      stream: false,
    }, opts.signal);
    const msg = json?.choices?.[0]?.message ?? {};
    const content = typeof msg.content === "string" ? msg.content : "";
    if (content) opts.onDelta?.(content);
    const calls = (Array.isArray(msg.tool_calls) ? msg.tool_calls : []).filter((c: any) => c?.function?.name);
    return { content, tool_calls: calls.length ? calls : null, usage: json?.usage };
  }

  const body = {
    model: ep.model,
    messages: [{ role: "system", content: agentSystemPrompt() }, ...opts.messages],
    tools,
    tool_choice: "auto",
    temperature: 0.2,
    stream: true,
    stream_options: { include_usage: true },
  };
  const res = await fetch(ep.url, {
    method: "POST",
    headers: ep.headers,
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
  const serverEvents: ServerToolEvent[] = [];
  let serverToolCalls: any[] | undefined;
  let annotations: any[] | undefined;

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) return;
    const data = trimmed.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let json: any;
    try { json = JSON.parse(data); } catch { return; }
    if (json?.usage) usage = json.usage as UsageInfo;
    const choice = json?.choices?.[0];
    // 服务端联网工具的进度事件：和 delta 平级，一个数据块最多一条
    const ev = choice?.server_tool_event;
    if (ev && typeof ev === "object") {
      if (serverEvents.length < 300) serverEvents.push(ev as ServerToolEvent);
      opts.onServerTool?.(ev as ServerToolEvent);
    }
    const delta = choice?.delta;
    if (!delta) return;
    if (typeof delta.content === "string" && delta.content) {
      content += delta.content;
      opts.onDelta?.(delta.content);
    }
    // 完整的搜索记录和引用只在最后一个数据块（带 finish_reason）的 delta 里发一次
    if (Array.isArray(delta.server_tool_calls)) serverToolCalls = delta.server_tool_calls;
    if (Array.isArray(delta.annotations)) annotations = delta.annotations;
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
  return {
    content, tool_calls: valid.length ? valid : null, usage,
    ...(serverToolCalls ? { server_tool_calls: serverToolCalls } : {}),
    ...(annotations ? { annotations } : {}),
    ...(serverEvents.length ? { server_events: serverEvents } : {}),
  };
}


/** 把长对话压缩成要点（不带工具，用于上下文压缩） */
export async function deepseekSummarize(opts: {
  apiKey: string;
  model: string;
  text: string;
  maxChars?: number;
  signal?: AbortSignal;
  provider?: AiProviderConfig;
}): Promise<string> {
  const maxChars = Math.max(500, Math.min(20000, Number(opts.maxChars ?? 3000)));
  const provider = opts.provider;
  const ep = endpointFor(provider, opts);
  const payload = {
    model: ep.model,
    messages: [
      {
        role: "system",
        content: `你是对话压缩器。把对话压缩成要点，保留：1) 用户目标与约束；2) 已执行操作（工作簿/工作表/区域/结果/字段名）；3) 未完成事项与下一步；4) 最近操作的工作表与区域；5) 关键数据引用（保留区域引用，不要贴原始数据）。输出不超过 ${maxChars} 字；信息优先，不要为了短而丢操作链。`,
      },
      { role: "user", content: opts.text },
    ],
    temperature: 0.1,
    stream: false,
  };
  if (useNativeProxy(provider)) {
    const json = await nativeLocalChatJson(provider, payload, opts.signal);
    return String(json?.choices?.[0]?.message?.content ?? "").trim();
  }
  const res = await fetch(ep.url, {
    method: "POST",
    headers: ep.headers,
    body: JSON.stringify(payload),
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


/** 非流式补全（无工具），用于技能优化/建议 */
export async function deepseekComplete(opts: {
  apiKey: string;
  model: string;
  messages: AgentChatMessage[];
  temperature?: number;
  provider?: AiProviderConfig;
}): Promise<string> {
  const provider = opts.provider;
  const ep = endpointFor(provider, opts);
  const payload = {
    model: ep.model,
    messages: opts.messages.map((m) => ({ role: m.role, content: m.content })),
    temperature: opts.temperature ?? 0.3,
    stream: false,
  };
  if (useNativeProxy(provider)) {
    const json = await nativeLocalChatJson(provider, payload);
    return String(json?.choices?.[0]?.message?.content ?? "").trim();
  }
  const res = await fetch(ep.url, {
    method: "POST",
    headers: ep.headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`请求失败 ${res.status}: ${err.slice(0, 200)}`);
  }
  const json = await res.json();
  return String(json?.choices?.[0]?.message?.content ?? "").trim();
}


/** DeepSeek 语音合成（/v1/tools/tts，wav 返回）；filter_markdown 自动去 Markdown */
export async function deepseekTTS(opts: {
  apiKey: string;
  text: string;
  voice?: "stella" | "tide";
}): Promise<Blob> {
  const res = await fetch("https://api.deepseek.com/v1/tools/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.apiKey}` },
    body: JSON.stringify({
      text: opts.text.slice(0, 1800),
      voice_id: opts.voice ?? "stella",
      format: "wav",
      filter_markdown: true,
    }),
  });
  if (!res.ok) throw new Error(`TTS ${res.status}`);
  return await res.blob();
}


/** DeepSeek 语音识别（/v1/tools/asr，multipart WAV/Ogg） */
export async function deepseekASR(opts: { apiKey: string; blob: Blob; filename?: string }): Promise<string> {
  const fd = new FormData();
  fd.append("file", opts.blob, opts.filename ?? "speech.wav");
  const res = await fetch("https://api.deepseek.com/v1/tools/asr", {
    method: "POST",
    headers: { Authorization: `Bearer ${opts.apiKey}` },
    body: fd,
  });
  if (!res.ok) throw new Error(`ASR ${res.status}`);
  const json = await res.json();
  return String(json?.text ?? "").trim();
}
