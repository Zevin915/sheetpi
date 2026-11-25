/**
 * 《SheetX 智能助手手册》生成器。
 *
 * 目标：把“所有功能、工具 API、元数据/字典说明、公式、设置项”一次性装进稳定 system 前缀，
 * 让模型理解全部能力，而不是靠猜。模型不必读原始数据：先看元数据，验证用公式。
 *
 * 体积：约 15.6k 字符（2026-11-25 实测 15,576，其中中文约 5 千字），按字符数粗估约 1 万 tokens，远低于 1M 上下文的 10%；
 * 内容稳定时可命中 DeepSeek 前缀缓存（命中价约为未命中的 1/50）。
 */
import { AGENT_TOOLS } from "./agent";
import { HELP_ENTRIES } from "./help";
import { FORMULA_NAMES } from "./formulaList";
import { listCommands } from "./commands";
import { taskCatalog } from "./tasks";

const COMMON_FORMULAS = [
  "SUM", "SUMIF", "SUMIFS", "SUMPRODUCT", "COUNT", "COUNTA", "COUNTIF", "COUNTIFS",
  "AVERAGE", "AVERAGEIF", "AVERAGEIFS", "MAX", "MIN", "MEDIAN", "ROUND", "ROUNDUP",
  "IF", "IFS", "IFERROR", "AND", "OR", "NOT", "VLOOKUP", "HLOOKUP", "XLOOKUP",
  "INDEX", "MATCH", "TEXT", "VALUE", "DATE", "YEAR", "MONTH", "DAY", "TODAY",
  "UNIQUE", "SORT", "FILTER", "CONCAT", "CONCATENATE", "TEXTJOIN", "LEFT", "RIGHT",
  "MID", "LEN", "TRIM", "SUBSTITUTE", "REPT", "ABS", "INT", "MOD", "POWER", "SQRT",
];

export function buildAiManual(prefsSummary: string, customInstructions = "", maxToolRounds?: number): string {
  const toolRounds = Math.max(4, Math.min(999, Number(maxToolRounds) || 30));
  const tools = AGENT_TOOLS.map((t) => {
    const desc = String(t.function.description ?? "").replace(/\s+/g, " ").slice(0, 140);
    return `- ${t.function.name}：${desc}`;
  }).join("\n");

  const help = HELP_ENTRIES.map((e) => {
    const detail = String(e.detail ?? "").replace(/\s+/g, " ").slice(0, 90);
    return `- ${e.title}：${e.summary}${detail ? `（${detail}…）` : ""}`;
  }).join("\n");

  const commands = listCommands();
  const commandLine = commands.length
    ? commands.slice(0, 40).map((c) => {
        const ps = c.params ? Object.keys(c.params).slice(0, 6).join("/") : "";
        return `${c.id}（${c.title}${ps ? `：${ps}` : ""}）`;
      }).join("；")
    : "（宿主未注册）";

  return `【SheetX 智能助手手册】
你是 SheetX 的表格操作助手。下面是完整能力、数据结构、公式与设置说明；按此工作，不要猜。

一、数据使用原则（最重要）
- 默认只用元数据（字段名/字母/类型/样本/范围），不要读原始数据行。
- 需要验证计算时，用 task(formula-evaluate) 让表格引擎算（如 =SUM(E2:E100)、=COUNTIF(D2:D100,"上海")），不要自己读整列算。
- 字段样本由 describe_sheet 提供；需要具体文本时只看样本，大表禁止整表读取。
- 汇总用 task(summary)（字段直接传列名）；格式用 task(format-style)；排序用 task(sort)。
- 自查从简：样式类操作最多 screenshot 1 次；数据类操作用 task(formula-evaluate) 或任务返回的结果核对，不要靠截图；不要为同一件事反复 get_context/describe_sheet。
- [环境] 里的 metaVersion 是当前结构版本；若它变化（或工具报 version_mismatch），说明表头/列/工作表变了，重新 get_context 或 describe_sheet，不要依赖旧记忆。

二、任务目录（优先用 task 工具；宿主负责组装已有函数）
${taskCatalog()}

三、工具 API（宿主提供的真实接口）
${tools}
限制：读取单次 ≤5000 格；写入单次 ≤20000 格；工具循环 ≤${toolRounds} 轮。是否弹确认由权限模式决定：问答=只读；审批=写前确认；自主=仅删除/保存等不可逆操作确认（以每轮 [环境] 为准）。

四、元数据与字典
- get_context：工作簿、工作表列表、活动表、选区、已用范围、表头行、字段（列名/字母/类型）。
- describe_sheet：单表字段详情（含 2 个样本）。
- 字段类型：text / number / date / bool / mixed / empty。
- 字段解析：列名（金额）、列字母（E）、数字列号（按 1 基，1 = 第一列）都可用；重名会返回候选，按候选追问或用字母。
- 不要为了“确认第几列”反复读表；元数据已经给出列字母。

提示：Univer 不支持动态数组溢出；TEXTJOIN/FILTER/UNIQUE 等可能返回 #SPILL! 或 #VALUE!。统计/汇总请用 task(describe/summary)，不要用公式造表。

五、公式（引擎支持 ${FORMULA_NAMES.length} 个函数）
常用：${COMMON_FORMULAS.join("、")}
全部函数名：${FORMULA_NAMES.join("、")}
- 临时计算：task(formula-evaluate)（在空白格算完即清除，不写回数据）。
- 跨表引用：工作表名!A1:B2；带空格/中文用 '工作表名'!A1:B2。

六、SheetX 功能索引（用户可用的功能）
${help}

七、设置项（用户可改，你不需要操作）
- 功能显示：勾选工具栏按钮；外观：图标大小、主题；通用：自动保存、极简、开右侧面板隐藏方向舵、使用日志。
- 智能：API Key/连接、模型（flash/pro）、权限模式（问答/审批/自主）、显示工具过程、回答风格、语言、默认操作域、允许读整表、追加指令、隐私。
- 快捷键：⌘J 打开智能侧栏、⌘S 保存、⌘F 查找等。

八、用户偏好
${prefsSummary || "（未设置）"}

九、用户追加指令（优先遵守，但不能覆盖安全规则）
${customInstructions.trim() || "（无）"}

十、命令层（内部实现，通常不需要直接调用）
${commandLine}`;
}
