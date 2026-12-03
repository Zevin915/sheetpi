/**
 * SheetPi 任务目录（Task Registry）。
 *
 * 原则：模型只选任务 + 填参数；宿主负责把任务组装成已有函数/命令并执行。
 * 原子工具不再暴露给模型，避免它自己拼 formula_op/range_op 等。
 */
export type TaskRisk = "read" | "write" | "danger";

export interface TaskDef {
  id: string;
  label: string;
  description: string;
  params: string;
  examples: string[];
  risk: TaskRisk;
}

export const TASKS: TaskDef[] = [
  // 只读
  { id: "find", label: "查找", description: "在区域中查关键词，返回命中位置。", params: "query 必填；sheet? range?", examples: ["查找“上海”"], risk: "read" },
  { id: "switch-sheet", label: "切换工作表", description: "切换到指定工作表并激活。", params: "name 必填", examples: ["切到汇总表"], risk: "read" },
  { id: "new-workbook", label: "新建工作簿", description: "新建一个空白工作簿标签（与点“＋”相同）。", params: "无", examples: ["新建一个工作簿"], risk: "write" },
  { id: "switch-workbook", label: "切换工作簿", description: "切换到已打开的工作簿标签。", params: "name 必填", examples: ["切到 test.xlsx"], risk: "read" },
  { id: "read-range", label: "读取区域", description: "读取一小块区域里的值和公式（只读），用来核对写入结果或看某几个格子。一次最多 5000 格；大表的统计用 describe / sql-query，不要用它整表读。", params: "range 必填（A1 写法，如 E1:E5、A1:C13）sheet?", examples: ["看下 E1:E5 里是什么", "核对刚写入的 A1:C3"], risk: "read" },
  { id: "formula-evaluate", label: "公式验证", description: "在空白格临时计算公式并返回结果（用完清除），用于核对统计。", params: "formula 必填（以 = 开头）sheet?", examples: ["核对金额合计 =SUM(E2:E100)"], risk: "read" },
  { id: "screenshot", label: "截图检查", description: "截取表格视口或指定图表，返回图片供检查样式/颜色/遮挡。只能截到当前表、当前屏幕范围内的内容：截不到 ≠ 不存在。zoom 由你判断：给比例（0.4–2.5，放大看细节、缩小看整体布局）或 fit（刚好装下已用区域；大表上字会很小）。只影响这一次截图，截完恢复用户原来的缩放和滚动。", params: "target=viewport|chart id?（只截这张图，id 取自 chart-list）zoom?（比例或 fit）", examples: ["看下表头颜色", "缩小一点看整体布局"], risk: "read" },
  { id: "layout-check", label: "版面自检", description: "只读检查文字放不放得下：列出被裁的行（行高不够）和被截的列（没开自动换行、右边有内容挡住），并给出修法。写入长文本、设过行高列宽之后、交付前调一次。", params: "sheet? range?（省略=已用区域；支持 17:17、B:B、A1:C40）", examples: ["检查有没有文字被裁", "交付前自检"], risk: "read" },

  // 写
  { id: "describe", label: "描述统计", description: "对当前数据区生成「描述统计」表（非空/数值/文本/缺失/去重/最小/最大/求和/均值/中位数/众数）。一次完成，不要用公式逐项算。", params: "sheet? range?", examples: ["描述统计当前表格"], risk: "write" },
  { id: "summary", label: "汇总/透视", description: "按行/列字段分组，对值字段聚合，生成汇总表。字段用列名。", params: "rowFields[] colFields[] values[{field,agg}] unit? decimals? split? sheet? range?", examples: ["按区域汇总金额"], risk: "write" },
  { id: "filter-on", label: "开启筛选", description: "对选区（含表头）开启筛选。", params: "sheet? range?", examples: ["给这个表加筛选"], risk: "write" },
  { id: "filter-off", label: "取消筛选", description: "取消当前工作表的筛选。", params: "sheet?", examples: ["取消筛选"], risk: "write" },
  { id: "filter-set", label: "设置筛选条件", description: "只保留某列的指定值（可含空白）。", params: "column values[] blank? sheet?", examples: ["城市只看上海和北京"], risk: "write" },
  { id: "filter-clear", label: "清除筛选条件", description: "保留筛选但清除所有列条件。", params: "sheet?", examples: ["清除筛选条件"], risk: "write" },
  { id: "dedup", label: "标记/删除重复", description: "默认标记重复（单列按值、多列按整行）；remove:true 时删除重复行（保留第一份）。删除会丢数据，需确认。", params: "sheet? range? remove?", examples: ["标记重复值"], risk: "write" },
  { id: "date-extract", label: "日期提取", description: "从日期列提取年或年月，写到右侧或最后一列。", params: "mode=year|ym position=right|end column? range? sheet?", examples: ["提取年份"], risk: "write" },
  { id: "beautify", label: "美化表头", description: "表头深色白字加粗 + 冻结首行；再执行一次可还原。", params: "sheet? range?", examples: ["美化表头"], risk: "write" },
  { id: "freeze", label: "冻结行列", description: "冻结前 N 行/前 N 列；mode=none 取消。", params: "rows? cols? mode? sheet?", examples: ["冻结第一列和第三行"], risk: "write" },
  { id: "sort", label: "排序", description: "按区域首列升序/降序排列整行。", params: "direction=asc|desc sheet? range?", examples: ["按金额降序"], risk: "write" },
  { id: "text2num", label: "文本转数值", description: "把选中的文本数字批量转成数值。", params: "sheet? range?", examples: ["把金额列转成数值"], risk: "write" },
  { id: "format-style", label: "设置格式", description: "设单元格样式。numberFormat 口语可说：百分比 / 百分比2位 / 千分位 / 千分位两位 / 万元 / 货币 / 日期 / 年月 / 整数 / 文本，或直接给格式码。border：true 四边细线、false 清除，或 {t,r,b,l: 线型}；borderStyle 给线型（thin/medium/thick/dashed/dotted），borderColor 给颜色。strike 删除线；fontFamily 字体。", params: "range style{bold,italic,underline,strike,fontSize,fontFamily,color,bg,align,valign,wrap,numberFormat,border,borderStyle,borderColor} sheet?", examples: ["把 C 列改成百分比，保留两位小数", "金额列加千分位", "给表头加粗黑边框", "A2 加删除线", "这张表统一用微软雅黑"], risk: "write" },
  { id: "merge", label: "合并单元格", description: "合并指定区域。", params: "range sheet?", examples: ["合并 A1:C1"], risk: "write" },
  { id: "resize", label: "列宽行高", description: "调整列宽/行高，支持批量。按 range 的写法自动判断改行还是改列：行写 17:17、3:5，列写 A:AN、C:C。size=固定像素；auto=true 按内容自适应（行高、列宽都能用）。注意：行高固定之后再写入更长的文字，行不会自动变高，写完用 layout-check 核对。", params: "range（17:17 / A:AN / A17:C17 / all）target=row|col（A1 写法和 all 时必填）index? size? auto? sheet?", examples: ["把 A:AN 列宽设为 6", "49:200 行高 20", "第 38 行按内容自适应"], risk: "write" },
  { id: "write-range", label: "写入数据", description: "把二维数组写入指定区域。左上角优先用 range（A1 写法，如 A10、B3）；用 startRow / startCol 时注意是从 0 开始（0 = 第 1 行 / A 列）。返回值里的 range 是实际写入的区域，核对一下位置对不对。", params: "values[][] 必填；range（左上角，A1 写法，推荐）或 startRow/startCol（0 基）sheet?", examples: ["在 A10 写两行数据"], risk: "write" },
  { id: "formula-write", label: "写入公式", description: "把公式写入指定区域。", params: "range formula sheet?", examples: ["G2 写 =SUM(B2:F2)"], risk: "write" },
  { id: "new-sheet", label: "新建工作表", description: "新建工作表并激活。", params: "name rows? cols?", examples: ["新建一个“分析”表"], risk: "write" },
  { id: "rename-sheet", label: "重命名工作表", description: "重命名工作表。", params: "from to", examples: ["把测试改名数据"], risk: "write" },

  { id: "chart-create", label: "创建图表", description: "按选区创建图表：kind=bar|line|area|pie|doughnut|scatter|combo|heatmap|bubble；可加 smooth 平滑、dashed 虚线、area 面积、stack 堆叠、secondaryAxis 双轴、dataLabels 数据标签、legend 图例位置（top|bottom|right|leftTop|rightTop|none）、palette 配色（office|warm|cool|mono）。建完会自动切到图所在的表、滚到图的位置（图会避开表上的数据）。图是否存在以返回值和 chart-list 为准，不要用视口截图判断。", params: "range 必填；kind；title/subtitle；categoryCol；valueCols；aggregate（true 或 sum|count|avg|min|max）；smooth/dashed/area/stack/secondaryAxis/dataLabels/legend/palette；xAxisTitle/yAxisTitle/yAxis2Title（轴标题）axisUnit（元/万/万元/亿/百分比）axisDecimals seriesNames；sheet?", examples: ["用 A/B 列画平滑虚线预测图（双轴）", "横轴写账龄段，纵轴写金额，单位万元"], risk: "write" },
  { id: "scroll-to", label: "滚动到区域", description: "把表格视野滚动到指定区域/单元格（不改数据），让用户直接看到结果。", params: "range 必填（如 A1:H20）sheet?", examples: ["带我看 A1:H20", "定位到总计行"], risk: "read" },
  { id: "animate-create", label: "创建动画", description: "在工作表上创建参数化动画浮层（不写代码）：kind=sine（正弦曲线，params A/omega/speed）、ellipse（椭圆，a/b/rotate）、orbit（天体轨道，bodies:[{r,speed}]）。用于演示函数与天体运行。", params: "kind=sine|ellipse|orbit title? params? col? row? width? height?", examples: ["演示正弦函数", "演示天体运行"], risk: "write" },
  { id: "page-create", label: "创建页面", description: "创建一个 HTML 页面（与表格并列，iframe 沙箱渲染）。html 必须自包含（内联 CSS/JS，不联网），可写 canvas/requestAnimationFrame；适合任意动画、演示、交互报告。", params: "title html", examples: ["做一个太阳系演示页"], risk: "write" },
  { id: "page-list", label: "列出页面", description: "列出当前文档的 HTML 页面（id/title）。", params: "无", examples: ["有哪些页面"], risk: "read" },
  { id: "page-update", label: "更新页面", description: "修改已有 HTML 页面的标题或内容（html 自包含，不联网）。用户说“改一下这个页面/换种动画”时用它。", params: "id 必填 html? title?", examples: ["把这个页面改成火星轨道"], risk: "write" },
  { id: "page-open", label: "打开页面", description: "打开指定页面（全区域 iframe 显示）。", params: "id 必填", examples: ["打开太阳系页面"], risk: "read" },
  { id: "page-delete", label: "删除页面", description: "按 id 删除页面（不可撤销）。", params: "id 必填", examples: ["删掉演示页"], risk: "danger" },
  { id: "animate-list", label: "列出动画", description: "列出当前工作簿的动画浮层（id/title/kind）。", params: "无", examples: ["现在有哪些动画"], risk: "read" },
  { id: "animate-delete", label: "删除动画", description: "按 id 删除动画浮层（不可撤销）。", params: "id 必填", examples: ["删掉正弦动画"], risk: "danger" },
  { id: "chart-list", label: "列出图表", description: "列出当前工作簿的图表：id/title/kind/range/sheet/anchor，以及每张是否在当前表、是否在可视范围内、页面上画出来没有。判断图是否存在以它为准。", params: "无", examples: ["现在有哪些图表"], risk: "read" },
  { id: "sql-query", label: "SQL 查询", description: "对当前表数据执行只读 SQL（表名 data，字段=表头），返回前 N 行。适合分组统计/筛选/多表汇总。", params: "sql 必填 sheet? range? limit?", examples: ["SELECT 城市, SUM(金额) AS 总金额 FROM data GROUP BY 城市"], risk: "read" },
  { id: "group", label: "分组", description: "创建/折叠/删除行或列分组：action=create|toggle|remove；kind=row|col；range 或 start/count；toggle/remove 传 id。", params: "action kind? range? start? count? id?", examples: ["把第 2-10 行分组"], risk: "write" },
  { id: "format-paint", label: "格式刷", description: "把 source 单元格的格式复制到 target 区域（字体/字号/颜色/背景/对齐/换行）。", params: "source target sheet?", examples: ["把 A1 的格式刷到 A2:C10"], risk: "write" },
  { id: "rows-cols", label: "行列操作", description: "插入/删除/隐藏/显示行或列：action=insert-rows|delete-rows|insert-cols|delete-cols|hide-rows|show-rows|hide-cols|show-cols；range 或 index+count。删除行/列会丢数据，需确认。", params: "action range? index? count? sheet?", examples: ["在第 5 行插入 2 行", "隐藏 C:F 列"], risk: "write" },
  { id: "view", label: "视图设置", description: "缩放/主题/极简/网格线：action=zoom（ratio 0.4–2.5）、theme（light|dark）、minimal（true|false）、gridlines（on:true|false）。", params: "action=zoom|theme|minimal|gridlines ratio? theme? minimal? on?", examples: ["放大到 150%"], risk: "write" },
  { id: "conditional-format", label: "条件格式", description: "给数值区域上色阶：action=highRed（越大越红）、highGreen（越小越红）、clear（清除底色）。", params: "action=highRed|highGreen|clear range? sheet?", examples: ["金额列越大越红"], risk: "write" },
  { id: "toc-create", label: "生成目录", description: "生成“目录”工作表：列出所有工作表、数据行列、可见状态，点击“打开”跳转；目录放在最前。", params: "无", examples: ["生成工作表目录"], risk: "write" },
  { id: "chart-update", label: "更新图表", description: "原地修改图表，位置和 id 不变，不删除重建。能改：类型 kind、数据范围 range、分类列 categoryCol、数值列 valueCols、堆叠 stack、横向 horizontal、平滑 smooth、虚线 dashed、面积 area、双轴 secondaryAxis、聚合 aggregate，以及标题 title / 副标题 subtitle / 图例 legend / 数据标签 dataLabels / 配色 palette。没给的项沿用原图的设置（只改类型时，原来的堆叠、平滑、配色都还在）。改图表一律先用它。", params: "id?（省略=最近创建的那张）kind? range? sheet? categoryCol? valueCols? stack? horizontal? smooth? dashed? area? secondaryAxis? aggregate? title? subtitle? legend? dataLabels? palette? xAxisTitle? yAxisTitle? axisUnit? axisDecimals? legendBorder? seriesNames?", examples: ["把这张图改成折线图", "纵轴单位换成万元", "换成堆叠柱形图，标题改为月度趋势"], risk: "write" },
  { id: "chart-delete", label: "删除图表", description: "按 id 删除图表（不可撤销）。只在用户明确要删掉这张图时用；要修改图表用 chart-update，不要删除重建。", params: "id 必填", examples: ["删除刚才的图"], risk: "danger" },

  // 危险
  { id: "delete-sheet", label: "删除工作表", description: "删除指定工作表（不可撤销）。", params: "name 必填", examples: ["删除临时表"], risk: "danger" },
  { id: "save", label: "保存", description: "保存当前工作簿（可能覆盖原文件）。", params: "无", examples: ["保存"], risk: "danger" },
  // ---- 2026-12-03 第一批：界面早就有、AI 之前调不到的能力 ----
  { id: "undo", label: "撤销", description: "撤销最近一步（和工具栏撤销按钮同一条撤销栈，不一定是 AI 的操作；AI 自己的上一步可以用侧栏的撤销）。", params: "无", examples: ["撤销刚才那步", "撤回"], risk: "write" },
  { id: "redo", label: "重做", description: "重做被撤销的那一步。", params: "无", examples: ["重做"], risk: "write" },
  { id: "export-csv", label: "导出 CSV", description: "把当前工作表导出成 CSV。会弹出系统保存对话框让用户选位置——要告诉用户去选；用户取消时不会导出。多表工作簿只导出当前表。", params: "无", examples: ["把这张表导出成 csv"], risk: "write" },
  { id: "unmerge", label: "拆分单元格", description: "取消区域的合并。", params: "range 必填 sheet?", examples: ["把 A1:C1 拆开"], risk: "write" },
  { id: "sheet-copy", label: "复制工作表", description: "整张表连同公式、样式一起复制一份。", params: "name 必填（源表）to?（新表名，省略时自动叫「xx （副本）」）", examples: ["复制一份销售表，叫销售-备份"], risk: "write" },
  { id: "sheet-move", label: "移动工作表", description: "调整工作表的先后顺序。", params: "name 必填；position（0 起）或 before/after（某表名）或 toFirst/toLast", examples: ["把汇总表移到第一个", "把明细表放到汇总表后面"], risk: "write" },
  { id: "sheet-hide", label: "隐藏/显示工作表", description: "隐藏某张表（至少留一张可见），或把它重新显示。", params: "name 必填 show?（true=显示）", examples: ["把草稿表藏起来", "显示草稿表"], risk: "write" },
  { id: "delete-sheets", label: "批量删除工作表", description: "一次删除多张工作表（删除类操作，执行前会先确认）。至少保留一张。", params: "names[] 必填（表名数组）", examples: ["把临时表和草稿表都删了"], risk: "danger" },
  { id: "chart-collection", label: "图表集合", description: "把当前工作簿里的所有图表整理到一张「图表集合」表：同表每行两张、统一 480×300。", params: "无", examples: ["把图都收到一起"], risk: "write" },
  { id: "auto-sum", label: "自动求和", description: "对当前选区的每列在下方（放不下时右侧）写入 =SUM() 公式，和底栏 Σ 按钮一样。先用 range 选中再调。", params: "无（用当前选区）", examples: ["给这几列加个合计"], risk: "write" },
  { id: "zoom-to-selection", label: "缩放到选区", description: "把当前选区放大 / 缩小到刚好装满屏幕，并滚到位（“带我看合计那行”）。", params: "无（用当前选区）", examples: ["带我看合计那行"], risk: "read" },
];

export function taskById(id: string): TaskDef | null {
  return TASKS.find((t) => t.id === id) ?? null;
}

/** 风险等级按“会不会丢数据”判定：同一个任务在不同参数下风险可以不同（自主模式下 danger 仍要确认）。 */
export function taskRisk(id: string, params?: any): TaskRisk {
  const def = taskById(id);
  if (!def) return "write";
  if (id === "dedup" && (params?.remove === true || params?.remove === "true")) return "danger";
  if (id === "rows-cols") {
    const action = String(params?.action ?? "");
    if (action === "delete-rows" || action === "delete-cols") return "danger";
  }
  return def.risk;
}

/** 任务目录里展示的风险：标出“参数变化后升级为 danger”的情况 */
function catalogRisk(t: TaskDef): string {
  if (t.id === "dedup") return "write；remove=true 时 danger";
  if (t.id === "rows-cols") return "write；delete-rows/delete-cols 时 danger";
  return t.risk;
}

/** 解析 A1 区域（可带工作表名前缀）的行数；没有区域或无法解析时返回 null */
function rangeRowCount(range: any): number | null {
  const text = String(range ?? "").trim().split("!").pop() ?? "";
  if (!text) return null;
  const m = text.match(/^([A-Za-z]+)(\d+)(?::([A-Za-z]+)(\d+))?$/);
  if (!m) return null;
  return Math.abs(Number(m[4] ?? m[2]) - Number(m[2])) + 1;
}

/**
 * 该任务执行完是否支持“一步撤销”（确认框据此提示“执行后可撤销”）。
 * 条件与执行层（src/App.tsx）返回 undoable 的地方保持一致；事先无法判断的不承诺。
 */
export function taskUndoable(id: string, params?: any): boolean {
  if (id === "rows-cols") {
    const action = String(params?.action ?? "");
    return action === "delete-rows" || action === "delete-cols";
  }
  if (id === "format-paint") return true;
  if (id === "dedup") {
    // 执行层只给 1000 行以内的删除做一步还原；不给区域时由选区决定，不承诺
    if (params?.remove !== true && params?.remove !== "true") return false;
    const h = rangeRowCount(params?.range);
    return h !== null && h <= 1000;
  }
  if (id !== "format-style") return false;
  const range = String(params?.range ?? "").trim().split("!").pop() ?? "";
  if (!range) return false; // 不给区域时由选区决定，无法确认是否 ≤2000 格
  const m = range.match(/^([A-Za-z]+)(\d+)(?::([A-Za-z]+)(\d+))?$/);
  if (!m) return false;
  const colNum = (s: string) => { let n = 0; for (const ch of s.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n; };
  const w = Math.abs(colNum(m[3] ?? m[1]) - colNum(m[1])) + 1;
  const h = Math.abs(Number(m[4] ?? m[2]) - Number(m[2])) + 1;
  return w * h <= 2000;
}

/** 生成任务目录文本（手册/错误提示共用） */
export function taskCatalog(): string {
  return TASKS.map((t) => `- ${t.id}（${t.label}·${catalogRisk(t)}）：${t.description} 参数：${t.params} 例：${t.examples[0]}`).join("\n");
}
