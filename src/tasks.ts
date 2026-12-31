import { getLang } from "./i18n";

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
  { id: "read-range", label: "读取区域", description: "读取一小块区域里的值和公式（只读），用来核对写入结果或看某几个格子。values 是原始值：数字就是数字，不带千分位/百分比/日期这些显示格式；格式化后的显示串在 display（只在和原始值不同时返回）；公式在 formulas（区域内没有公式时不返回）。被筛选或手动隐藏的行不会被剔除，行号列在 hiddenRows（相对区域首行的 0 基行号）；要只拿可见行传 visibleOnly: true（会带 rowNumbers，是各行在工作表里的 1 基行号）。一次最多 20000 格；大表的统计用 describe / sql-query，不要用它整表读。返回超过单次预算时按行截断：truncated 为 true，totalRows 是请求区域总行数，shownRows 是本次返回行数，把 nextRange 作为 range 再读一次可拿余下行，循环直到 truncated 不再出现。", params: "range 必填（A1 写法，如 E1:E5、A1:C13）sheet? visibleOnly?", examples: ["看下 E1:E5 里是什么", "核对刚写入的 A1:C3"], risk: "read" },
  { id: "formula-evaluate", label: "公式验证", description: "在空白格临时计算公式并返回结果（用完清除），用于核对统计。", params: "formula 必填（以 = 开头）sheet?", examples: ["核对金额合计 =SUM(E2:E100)"], risk: "read" },
  { id: "screenshot", label: "截图检查", description: "截取表格视口或指定图表，返回图片供检查样式/颜色/遮挡。只能截到当前表、当前屏幕范围内的内容：截不到 ≠ 不存在。zoom 由你判断：给比例（0.4–2.5，放大看细节、缩小看整体布局）或 fit（刚好装下已用区域；大表上字会很小）。只影响这一次截图，截完恢复用户原来的缩放和滚动。", params: "target=viewport|chart id?（只截这张图，id 取自 chart-list）zoom?（比例或 fit）", examples: ["看下表头颜色", "缩小一点看整体布局"], risk: "read" },
  { id: "layout-check", label: "版面自检", description: "只读检查文字放不放得下：列出被裁的行（行高不够）和被截的列（没开自动换行、右边有内容挡住），并给出修法。写入长文本、设过行高列宽之后、交付前调一次。", params: "sheet? range?（省略=已用区域；支持 17:17、B:B、A1:C40）", examples: ["检查有没有文字被裁", "交付前自检"], risk: "read" },

  // 写
  { id: "describe", label: "描述统计", description: "对当前数据区生成「描述统计」表（非空/数值/文本/缺失/去重/最小/最大/求和/均值/中位数/众数）。一次完成，不要用公式逐项算。", params: "sheet? range?", examples: ["描述统计当前表格"], risk: "write" },
  { id: "summary", label: "汇总/透视", description: "按行/列字段分组，对值字段聚合，生成汇总表。字段用列名。", params: "rowFields[] colFields[] values[{field,agg}] unit? decimals? split? sheet? range?", examples: ["按区域汇总金额"], risk: "write" },
  { id: "pivot-create", label: "创建透视表", description: "创建 Excel 可刷新的真透视表。和汇总的分工：summary 出静态汇总表、PIVOT 公式随数据实时重算、pivot-create 出真透视表。字段用列名；总是在新工作表创建（「数据透视表」「数据透视表_N」）；布局固定紧凑（行字段并成一列、内层标签缩进、外层带小计和行列总计），不提供布局参数。值字段 10 个以内；非数值列只能用 count。", params: "range? sheet? rows[] cols[] filters? values[{field, agg}] name?", examples: ["按区域和产品做张透视表，汇总金额"], risk: "write" },
  { id: "pivot-list", label: "列出透视表", description: "列出当前工作簿的透视表：名称、宿主表、源区域，和筛选/列/行/值四个区的字段，以及是否支持应用内重算。", params: "无", examples: ["现在有哪些透视表"], risk: "read" },
  { id: "pivot-refresh", label: "刷新透视表", description: "按当前源数据重算透视表的静态区（本次会话里创建的透视表）。不支持应用内重算的透视表（导入的、带分组或计算字段的）会在返回里说明原因（unsupported-imported 等），不会改它的内容。", params: "name?（省略=刷新全部）", examples: ["刷新这张透视表"], risk: "write" },
  { id: "pivot-fields", label: "改透视表字段", description: "改既有透视表的行/列/值/筛选区（本次会话创建的会话表）。只换给明的区，没给的区不动；值字段 10 个以内、非数值列只能用 count；应用后立即重排静态区（一个撤销步骤）。要改哪张表用 name（pivot-list 里有）。", params: "name rows[]? cols[]? filters[]? values[{field,agg}]? pageSelections{字段:值|null}?", examples: ["这张透视表把产品放到行上，值改成销售额求和", "透视表按季度筛选，只看 Q1"], risk: "write" },
  { id: "pivot-data", label: "取透视结果", description: "按标签取透视表里算好的值（GETPIVOTDATA 同源语义，读当前重算结果；不改表）。dataField 用值字段标题或源字段名；rowItems/colItems 沿行/列字段顺序给标签，不给 = 总计。跨格引用请让用户在单元格里写 GETPIVOTDATA 公式，这个任务只做查询。", params: "name dataField? rowItems[]? colItems[]?", examples: ["东区在 Q1 的销售额合计是多少"], risk: "read" },
  { id: "filter-on", label: "开启筛选", description: "对选区（含表头）开启筛选。", params: "sheet? range?", examples: ["给这个表加筛选"], risk: "write" },
  { id: "filter-off", label: "取消筛选", description: "取消当前工作表的筛选。", params: "sheet?", examples: ["取消筛选"], risk: "write" },
  { id: "filter-set", label: "设置筛选条件", description: "只保留某列的指定值（可含空白）。", params: "column values[] blank? sheet?", examples: ["城市只看上海和北京"], risk: "write" },
  { id: "filter-clear", label: "清除筛选条件", description: "保留筛选但清除所有列条件。", params: "sheet?", examples: ["清除筛选条件"], risk: "write" },
  { id: "dedup", label: "标记/删除重复", description: "默认标记重复（单列按值、多列按整行）；remove:true 时删除重复行（保留第一份）。删除会丢数据，需确认。", params: "sheet? range? remove?", examples: ["标记重复值"], risk: "write" },
  { id: "date-extract", label: "日期提取", description: "从日期列提取年或年月，写到右侧或最后一列。", params: "mode=year|ym position=right|end column? range? sheet?", examples: ["提取年份"], risk: "write" },
  { id: "beautify", label: "美化表头", description: "表头深色白字加粗 + 冻结首行；再执行一次可还原。", params: "sheet? range?", examples: ["美化表头"], risk: "write" },
  { id: "freeze", label: "冻结行列", description: "冻结前 N 行/前 N 列；mode=none 取消。", params: "rows? cols? mode? sheet?", examples: ["冻结第一列和第三行"], risk: "write" },
  { id: "sort", label: "排序", description: "按区域首列（或活动列）升序/降序排列整行。单列/单格选区会自动扩展成连续数据块（遇到整列空白就停，数据块之外的内容不参与排序，回执 sortedRange 是实际排序的区域）；首行是表头时自动跳过（数字表头也能识别），拿不准就传 hasHeader: true 或 false。排序一步可撤销（undoable）。", params: "direction=asc|desc sheet? range? hasHeader?", examples: ["按金额降序"], risk: "write" },
  { id: "text2num", label: "文本转数值", description: "把选中的文本数字批量转成数值。", params: "sheet? range?", examples: ["把金额列转成数值"], risk: "write" },
  { id: "num2text", label: "字符转文字", description: "把选中区域的数字批量转成文本存储（Excel「数字存为文本」绿三角语义）。直接写文本、不过数字识别，整列结果一致；公式格和日期格不动，回执 converted 是转换数，skippedFormulas / skippedDates 是跳过的公式格 / 日期格式格数。", params: "sheet? range?", examples: ["把金额列转成文本"], risk: "write" },
  { id: "format-style", label: "设置格式", description: "设单元格样式。numberFormat 口语可说：百分比 / 百分比2位 / 千分位 / 千分位两位 / 万元 / 货币 / 日期 / 年月 / 整数 / 文本，或直接给格式码。border：true 四边细线、false 清除，或 {t,r,b,l: 线型}；borderStyle 给线型（thin/medium/thick/dashed/dotted），borderColor 给颜色。strike 删除线；fontFamily 字体。", params: "range style{bold,italic,underline,strike,fontSize,fontFamily,color,bg,align,valign,wrap,numberFormat,border,borderStyle,borderColor} sheet?", examples: ["把 C 列改成百分比，保留两位小数", "金额列加千分位", "给表头加粗黑边框", "A2 加删除线", "这张表统一用微软雅黑"], risk: "write" },
  { id: "merge", label: "合并单元格", description: "合并指定区域。", params: "range sheet?", examples: ["合并 A1:C1"], risk: "danger" },
  { id: "resize", label: "列宽行高", description: "调整列宽/行高，支持批量。按 range 的写法自动判断改行还是改列：行写 17:17、3:5，列写 A:AN、C:C。size=固定像素；auto=true 按内容自适应（行高、列宽都能用）。注意：行高固定之后再写入更长的文字，行不会自动变高，写完用 layout-check 核对。", params: "range（17:17 / A:AN / A17:C17 / all）target=row|col（A1 写法和 all 时必填）index? size? auto? sheet?", examples: ["把 A:AN 列宽设为 6", "49:200 行高 20", "第 38 行按内容自适应"], risk: "write" },
  { id: "write-range", label: "写入数据", description: "把二维数组写入指定区域。左上角优先用 range（A1 写法，如 A10、B3）；用 startRow / startCol 时注意是从 0 开始（0 = 第 1 行 / A 列）。返回值里的 range 是实际写入的区域，核对一下位置对不对。编号和前导零（手机号、卡号、000123 这类）会自动保留为文本，不会丢前导零或精度，回执 textKept 列出这些格；以 = 开头的字符串也一律按文本写入、不解析成公式（回执 formulaLike 会提示），要计算请改用 formula-write；要让整段原始数据按文本写入（不做任何类型识别）传 asText: true；要数值就传数字类型（JSON 里不带引号），日期写成 \"2026-01-01\" 会自动识别为日期。", params: "values[][] 必填（每格：字符串/数字/布尔/null）；range（左上角，A1 写法，推荐）或 startRow/startCol（0 基）sheet? asText?", examples: ["在 A10 写两行数据"], risk: "write" },
  { id: "formula-write", label: "写入公式", description: "把公式写入指定区域。", params: "range formula sheet?", examples: ["G2 写 =SUM(B2:F2)"], risk: "write" },
  { id: "new-sheet", label: "新建工作表", description: "新建工作表并激活。", params: "name rows? cols?", examples: ["新建一个“分析”表"], risk: "write" },
  { id: "rename-sheet", label: "重命名工作表", description: "重命名工作表。", params: "from to", examples: ["把测试改名数据"], risk: "write" },

  { id: "chart-create", label: "创建图表", description: "按选区创建图表：kind=bar|line|area|pie|doughnut|scatter|combo|heatmap|bubble；可加 smooth 平滑、dashed 虚线、area 面积、stack 堆叠、secondaryAxis 双轴、dataLabels 数据标签、legend 图例位置（top|bottom|right|leftTop|rightTop|none）、palette 配色（office|warm|cool|mono）。建完会自动切到图所在的表、滚到图的位置（图会避开表上的数据）。图是否存在以返回值和 chart-list 为准，不要用视口截图判断。大小可用 width / height 指定（表上像素，最小 240×160），不给按表格可视区域自动定；位置不能在这里指定（由应用自动摆放），要挪请建完后用 chart-update(anchor=…)。", params: "range 必填；kind；title/subtitle；categoryCol；valueCols；aggregate（true 或 sum|count|avg|min|max）；smooth/dashed/area/stack/secondaryAxis/dataLabels/legend/palette；xAxisTitle/yAxisTitle/yAxis2Title（轴标题）axisUnit（元/万/万元/亿/百分比）axisDecimals seriesNames；sheet?；width/height?（表上像素）", examples: ["用 A/B 列画平滑虚线预测图（双轴）", "横轴写账龄段，纵轴写金额，单位万元"], risk: "write" },
  { id: "scroll-to", label: "滚动到区域", description: "把表格视野滚动到指定区域/单元格（不改数据），让用户直接看到结果。", params: "range 必填（如 A1:H20）sheet?", examples: ["带我看 A1:H20", "定位到总计行"], risk: "read" },
  { id: "animate-create", label: "创建动画", description: "在工作表上创建参数化动画浮层（不写代码）：kind=sine（正弦曲线，params A/omega/speed）、ellipse（椭圆，a/b/rotate）、orbit（天体轨道，bodies:[{r,speed}]）。用于演示函数与天体运行。", params: "kind=sine|ellipse|orbit title? params? col? row? width? height?", examples: ["演示正弦函数", "演示天体运行"], risk: "write" },
  { id: "page-create", label: "创建页面", description: "创建一个 HTML 页面（与表格并列，iframe 沙箱渲染）。html 必须自包含（内联 CSS/JS，不联网），可写 canvas/requestAnimationFrame；适合任意动画、演示、交互报告。", params: "title html", examples: ["做一个太阳系演示页"], risk: "write" },
  { id: "page-list", label: "列出页面", description: "列出当前文档的 HTML 页面（id/title）。", params: "无", examples: ["有哪些页面"], risk: "read" },
  { id: "page-update", label: "更新页面", description: "修改已有 HTML 页面的标题或内容（html 自包含，不联网）。用户说“改一下这个页面/换种动画”时用它。", params: "id 必填 html? title?", examples: ["把这个页面改成火星轨道"], risk: "write" },
  { id: "page-open", label: "打开页面", description: "打开指定页面（全区域 iframe 显示）。目标用 id 或 index（都给时 id 优先）；index 按 page-list 顺序 1 起，所以“打开第 2 个页面”一次就能打开。", params: "id 或 index 二选一（都给时 id 优先）", examples: ["打开太阳系页面", "打开第 2 个页面"], risk: "read" },
  { id: "page-delete", label: "删除页面", description: "按 id 删除页面（不可撤销）。", params: "id 必填", examples: ["删掉演示页"], risk: "danger" },
  { id: "page-close", label: "返回表格", description: "关闭当前打开的页面，回到表格视图。没有打开的页面时什么也不做（回执如实说明）。", params: "无", examples: ["返回表格", "切回表格", "关闭页面"], risk: "read" },
  { id: "pages-panel", label: "打开页面画廊", description: "打开页面画廊面板（列出全部页面，可逐个打开/管理）。action=close 关闭面板。", params: "action?（open | close，缺省 open）", examples: ["打开画廊", "打开页面面板"], risk: "read" },
  { id: "page-export", label: "保存页面", description: "把一个页面导出成独立的 .html 文件（自包含，可直接双击打开）。会弹系统保存对话框让用户选位置——要告诉用户去选；用户取消不会导出。默认文件名用页面标题。目标用 id 或 index（都给时 id 优先）。", params: "id 或 index 二选一（都给时 id 优先）", examples: ["把页面保存到桌面", "下载这个页面"], risk: "write" },
  { id: "animate-list", label: "列出动画", description: "列出当前工作簿的动画浮层（id/title/kind）。", params: "无", examples: ["现在有哪些动画"], risk: "read" },
  { id: "animate-delete", label: "删除动画", description: "按 id 删除动画浮层（不可撤销）。", params: "id 必填", examples: ["删掉正弦动画"], risk: "danger" },
  { id: "chart-list", label: "列出图表", description: "列出当前工作簿的图表：id/title/kind/range/sheet/anchor/width/height（anchor 是左上角的格子，width / height 是表上像素），以及每张是否在当前表、是否在可视范围内、页面上画出来没有。判断图是否存在以它为准。", params: "无", examples: ["现在有哪些图表"], risk: "read" },
  { id: "sql-query", label: "SQL 查询", description: "对当前表数据执行只读 SQL（表名 data，字段=表头），返回前 N 行。适合分组统计/筛选/多表汇总。", params: "sql 必填 sheet? range? limit?", examples: ["SELECT 城市, SUM(金额) AS 总金额 FROM data GROUP BY 城市"], risk: "read" },
  { id: "group", label: "分组", description: "创建/折叠/删除行或列分组：action=create|toggle|remove；kind=row|col；range 或 start/count；toggle/remove 传 id。", params: "action kind? range? start? count? id?", examples: ["把第 2-10 行分组"], risk: "write" },
  { id: "format-paint", label: "格式刷", description: "把 source 单元格的格式复制到 target 区域（字体/字号/颜色/背景/对齐/换行）。", params: "source target sheet?", examples: ["把 A1 的格式刷到 A2:C10"], risk: "write" },
  { id: "rows-cols", label: "行列操作", description: "插入/删除/隐藏/显示行或列：action=insert-rows|delete-rows|insert-cols|delete-cols|hide-rows|show-rows|hide-cols|show-cols；range 或 index+count。删除行/列会丢数据，需确认。", params: "action range? index? count? sheet?", examples: ["在第 5 行插入 2 行", "隐藏 C:F 列"], risk: "write" },
  { id: "view", label: "视图设置", description: "缩放/主题/极简/网格线：action=zoom（ratio 0.4–2.5）、theme（light|dark）、minimal（true|false）、gridlines（on:true|false）。", params: "action=zoom|theme|minimal|gridlines ratio? theme? minimal? on?", examples: ["放大到 150%"], risk: "write" },
  { id: "conditional-format", label: "条件格式", description: "给数值区域上色阶：action=highRed（越大越红）、highGreen（越小越红）、clear（清除底色）。", params: "action=highRed|highGreen|clear range? sheet?", examples: ["金额列越大越红"], risk: "write" },
  { id: "toc-create", label: "生成目录", description: "生成“目录”工作表：列出所有工作表、数据行列、可见状态，点击“打开”跳转；目录放在最前。", params: "无", examples: ["生成工作表目录"], risk: "write" },
  { id: "chart-update", label: "更新图表", description: "原地修改图表，id 不变，不删除重建。能改：类型 kind、数据范围 range、分类列 categoryCol、数值列 valueCols、堆叠 stack、横向 horizontal、平滑 smooth、虚线 dashed、面积 area、双轴 secondaryAxis、聚合 aggregate，以及标题 title / 副标题 subtitle / 图例 legend / 数据标签 dataLabels / 配色 palette。位置和大小也能改：anchor 是图左上角放在哪一格（A1 写法，如 A16），width / height 是表上像素（100% 缩放时的大小，最小 240×160）；改完以返回值的 anchor / width / height 为准。没给的项沿用原图的设置（只改类型时，原来的堆叠、平滑、配色都还在）。改图表一律先用它。", params: "id?（省略=最近创建的那张）kind? range? sheet? categoryCol? valueCols? stack? horizontal? smooth? dashed? area? secondaryAxis? aggregate? title? subtitle? legend? dataLabels? palette? xAxisTitle? yAxisTitle? axisUnit? axisDecimals? legendBorder? seriesNames? anchor?（左上角的格子，如 A16；须在这张表的行列范围内，也可用 0 基的 anchorRow / anchorCol）width? height?（表上像素，最小 240×160）", examples: ["把这张图改成折线图", "纵轴单位换成万元", "换成堆叠柱形图，标题改为月度趋势"], risk: "write" },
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
  // ---- 2026-12-24 R3：功能任务补齐 ----
  { id: "fullscreen", label: "全屏切换", description: "切换窗口全屏（进入 / 退出，用浏览器的全屏 API）。", params: "无", examples: ["全屏"], risk: "read" },
  { id: "find-replace", label: "查找替换", description: "在选区 / 当前表 / 整个工作簿范围里查找并替换（写回单元格原文：数值替换后仍是数字，公式里命中就改公式重新计算）。scope=selection|sheet|workbook；all=false 只替换当前一处（默认全部替换）；选项 case 区分大小写 / wholeCell 整个单元格 / wildcard 通配符。全部替换可一次撤销。", params: "find 必填 replace? scope? all? case? wholeCell? wildcard?", examples: ["把“合计”全部替换成“总计”"], risk: "write" },
  { id: "open-recent", label: "打开最近工作簿", description: "按名字（含模糊包含）或 1 起序号打开最近打开过的工作簿。会切换当前工作簿——后续任务作用到新簿。", params: "ref 必填（名字或序号）", examples: ["打开最近打开的第 1 个"], risk: "read" },
  { id: "save-as", label: "另存为", description: "把当前工作簿另存为 xlsx：弹系统保存对话框让用户选位置——要告诉用户去选；用户取消不会保存。另存后助手切到新副本。", params: "无", examples: ["把这个工作簿另存一下"], risk: "write" },
  { id: "close-workbook", label: "关闭工作簿", description: "关闭当前工作簿标签：有未保存修改时走三选（保存 / 放弃 / 取消，会弹确认），未保存直接关。", params: "无", examples: ["关掉这个工作簿"], risk: "danger" },
  { id: "sheet-tab-color", label: "工作表标签颜色", description: "给工作表标签设颜色（xlsx 往返保留）。color 用 #RRGGBB 或口语（红/橙/黄/绿/蓝/紫/灰/无颜色）。", params: "name 必填 color 必填", examples: ["给销售表标签上个红色"], risk: "write" },
  { id: "sheet-protect", label: "保护工作表", description: "开启工作表保护（无密码版）：保护后写入将被拒绝，防止误改。会先弹确认卡。", params: "name 必填", examples: ["保护这张表"], risk: "danger" },
  { id: "sheet-unprotect", label: "取消保护", description: "取消工作表保护。带密码保护的表需要用户在界面上操作（工具不支持密码）。会先弹确认卡（danger）：取消保护会让表恢复可写，须用户确认。", params: "name 必填", examples: ["取消这张表的保护"], risk: "danger" },

  // ---- 区域批量操作（docs/plan-20261215-batch-ops.md）----
  { id: "clear-range", label: "清除区域", description: "把一块区域清空，行和列都留着：what=content 只清内容和公式（默认）|formats 只清格式（连同区域里的合并单元格）|all 全清。会丢数据，需确认。要删掉整行整列用 rows-cols。", params: "range 必填 what? sheet?", examples: ["清空 C2:C20 的内容，格式留着", "把 D 列的格式清掉"], risk: "danger" },
  { id: "copy-range", label: "复制区域", description: "把 source 贴到 target，不占用剪贴板。what=all 连格式和合并（默认）|values 只贴算好的值，公式变成数值（把公式列换成纯数值列：source 和 target 写同一个区域；贴到别的位置不继承源列的数字格式，日期会变成数字）|formulas 只贴公式|formats 只贴格式|colWidths 只贴列宽。target 写一个格子 = 贴到以它为左上角的位置；贴到已有内容上会直接覆盖。", params: "source 必填 target 必填 what? sheet? sourceSheet?", examples: ["把 B2:B10 复制到 F2", "把 C2:C7 的公式换成数值"], risk: "write" },
  { id: "move-region", label: "移动区域", description: "把 source 挪到 target，原位置清空。by=cells 挪一块格子（默认，target 是落点的左上角）；by=rows / cols 挪整行 / 整列（target 的意思是「移到它前面」）。落点上已经有内容时不执行，回执里会列出是哪些格子；确认要覆盖就加 overwrite: true（会弹确认）。", params: "source 必填 target 必填 by? overwrite? sheet? targetSheet?", examples: ["把 C2:D10 挪到 F2", "把第 3 行移到第 1 行前面", "把 C 列移到 A 列前面"], risk: "write" },
  { id: "shift-range", label: "插入/删除单元格", description: "只在 range 这一块里插入或删除单元格，像 Excel 的「插入单元格 / 删除单元格」：op=insert 把下方的格子往下推（direction=down）或把右边的往右推（right）；op=delete 删掉 range 里的单元格，下方（up）或右边（left）的补上来。整行整列的插入删除用 rows-cols。删除会丢数据，需确认。", params: "range 必填（普通区域，如 B2:B3） op 必填（insert / delete） direction? sheet?", examples: ["在 B2:B3 插入空单元格，下面的往下挪", "删除 C2:C5，下面的往上补"], risk: "write" },
  { id: "autofill-range", label: "智能填充", description: "按 source 里的规律把 target 填满，像拖填充柄：等差数列、编号、星期、日期，认不出规律就照抄。target 必须包含 source，并且只朝一个方向延伸。applyType=series 按规律（默认）|copy 原样照抄|formats 只填格式|values 只填内容。整列写公式优先用 formula-write。", params: "source 必填 target 必填 applyType? sheet?", examples: ["按 B2:B3 的规律填到 B10", "把第 2 行的格式填到第 3 到 10 行"], risk: "write" },
];

/** 任务的英文版（与 TASKS 同 id、同顺序）。中文版 TASKS 保持原样不动：中文模式下发给模型的内容必须逐字不变。 */
export const TASKS_EN: Record<string, Pick<TaskDef, "label" | "description" | "params" | "examples">> = {
  "find": {
    label: "Find",
    description: "Search a range for a keyword and return where it matched.",
    params: "query required; sheet? range?",
    examples: ["Find \"Shanghai\""],
  },
  "switch-sheet": {
    label: "Switch sheet",
    description: "Switch to the named sheet and make it active.",
    params: "name required",
    examples: ["Go to the summary sheet"],
  },
  "new-workbook": {
    label: "New workbook",
    description: "Open a blank workbook tab (same as clicking +).",
    params: "none",
    examples: ["Create a new workbook"],
  },
  "switch-workbook": {
    label: "Switch workbook",
    description: "Switch to an already open workbook tab.",
    params: "name required",
    examples: ["Switch to test.xlsx"],
  },
  "read-range": {
    label: "Read range",
    description: "Read the values and formulas in a small range (read-only) to verify a write or inspect a few cells. values holds raw values: numbers are plain numbers, without display formats like thousands separators, percents or dates; the formatted display strings are in display (returned only where they differ from the raw value); formulas live in formulas (omitted when the range has none). Rows hidden by a filter or hidden manually are NOT removed — their indexes are listed in hiddenRows (0-based, relative to the first row of the range); pass visibleOnly: true to get only visible rows (with rowNumbers, the 1-based worksheet row of each returned row). At most 20,000 cells per call; for statistics on large sheets use describe / sql-query instead of reading the whole sheet. When the response exceeds the per-call size budget it is truncated by rows: truncated is true, totalRows is the row count of the requested range, shownRows is what came back this time — pass nextRange as range to fetch the remaining rows, and repeat until truncated no longer appears.",
    params: "range required (A1 style, e.g. E1:E5, A1:C13) sheet? visibleOnly?",
    examples: ["What's in E1:E5?", "Check what I just wrote to A1:C3"],
  },
  "formula-evaluate": {
    label: "Evaluate formula",
    description: "Evaluate a formula in a blank cell temporarily and return the result (cleared afterwards); use it to check statistics.",
    params: "formula required (starts with =) sheet?",
    examples: ["Check the total =SUM(E2:E100)"],
  },
  "screenshot": {
    label: "Screenshot check",
    description: "Capture the sheet viewport or a given chart as an image to check styles, colors and overlap. It only captures the current sheet within the current screen: not captured does not mean it doesn't exist. Decide the zoom yourself: a ratio (0.4–2.5 — zoom in for detail, out for layout) or fit (fits the used range; text gets tiny on large sheets). Affects only this capture; the user's zoom and scroll are restored afterwards.",
    params: "target=viewport|chart id? (capture only this chart; id from chart-list) zoom? (ratio or fit)",
    examples: ["What color is the header?", "Zoom out a bit to see the layout"],
  },
  "layout-check": {
    label: "Layout check",
    description: "Read-only check for text that doesn't fit: lists clipped rows (row too short) and cut-off columns (wrap off, something blocking on the right), with how to fix each. Call it after writing long text or setting row heights/column widths, and once before delivering.",
    params: "sheet? range? (default: used range; accepts 17:17, B:B, A1:C40)",
    examples: ["Check whether any text is clipped", "Self-check before delivering"],
  },
  "describe": {
    label: "Descriptive statistics",
    description: "Build a Descriptive Statistics sheet for the current data range (non-empty / numeric / text counts, missing, distinct, min, max, sum, mean, median, mode). Do it in one call — don't compute each item with formulas.",
    params: "sheet? range?",
    examples: ["Describe the current table"],
  },
  "summary": {
    label: "Summary / pivot",
    description: "Group by row and/or column fields, aggregate the value fields, and build a summary sheet. Fields are column names.",
    params: "rowFields[] colFields[] values[{field,agg}] unit? decimals? split? sheet? range?",
    examples: ["Summarize amount by region"],
  },
  "pivot-create": {
    label: "Create pivot table",
    description: "Create a real, Excel-refreshable pivot table. Division of labor: summary builds a static summary sheet; the PIVOT formula recalculates live with the data; pivot-create builds a true pivot table. Fields are column names. It is always created on a new sheet (\"Pivot Table\" / \"Pivot Table_N\"); the layout is fixed to compact form (row fields merged into one column, inner labels indented, outer fields with subtotals and grand totals) and takes no layout parameters. Up to 10 value fields; non-numeric columns allow count only.",
    params: "range? sheet? rows[] cols[] filters? values[{field, agg}] name?",
    examples: ["Build a pivot table by region and product, summing amount"],
  },
  "pivot-list": {
    label: "List pivot tables",
    description: "List this workbook's pivot tables: name, host sheet, source range, the fields in all four zones (filters/columns/rows/values), and whether in-app refresh is supported.",
    params: "none",
    examples: ["Which pivot tables are there?"],
  },
  "pivot-refresh": {
    label: "Refresh pivot table",
    description: "Recalculate a pivot table's static area from the current source data (for pivot tables created in this session). Pivot tables that don't support in-app refresh (imported ones, or ones with grouping or calculated fields) explain why in the result (unsupported-imported etc.) and are left untouched.",
    params: "name? (default: refresh all)",
    examples: ["Refresh this pivot table"],
  },
  "pivot-fields": {
    label: "Edit pivot fields",
    description: "Edit the rows/columns/values/filters zones of an existing pivot table (session-created ones). Only the zones you pass are replaced; the others stay. Up to 10 value fields; non-numeric columns allow count only. Applying re-lays out the static area immediately (one undo step). Pass name to pick the table (see pivot-list).",
    params: "name rows[]? cols[]? filters[]? values[{field,agg}]? pageSelections{field:value|null}?",
    examples: ["Put Product on rows and sum Sales instead", "Filter the pivot to Q1 only"],
  },
  "pivot-data": {
    label: "Get pivot value",
    description: "Read a computed value from a pivot table by labels (same semantics as GETPIVOTDATA; reads the current recalculated result; does not modify anything). dataField takes the value caption or source field name; rowItems/colItems list labels along the row/column fields in order; omitted means grand total. For cross-cell references the user should write a GETPIVOTDATA formula in a cell — this task is for lookup only.",
    params: "name dataField? rowItems[]? colItems[]?",
    examples: ["What is the East region Q1 sales total?"],
  },
  "filter-on": {
    label: "Turn filter on",
    description: "Turn on filtering for the selection (including the header).",
    params: "sheet? range?",
    examples: ["Add a filter to this table"],
  },
  "filter-off": {
    label: "Turn filter off",
    description: "Turn off filtering on the current sheet.",
    params: "sheet?",
    examples: ["Turn off the filter"],
  },
  "filter-set": {
    label: "Set filter",
    description: "Keep only the given values in one column (blank is optional).",
    params: "column values[] blank? sheet?",
    examples: ["Show only Shanghai and Beijing in City"],
  },
  "filter-clear": {
    label: "Clear filter conditions",
    description: "Keep filtering on but clear every column condition.",
    params: "sheet?",
    examples: ["Clear the filter conditions"],
  },
  "dedup": {
    label: "Mark / remove duplicates",
    description: "By default marks duplicates (by value in one column, or by whole row across several). With remove:true it deletes duplicate rows, keeping the first. Deleting loses data and needs confirmation.",
    params: "sheet? range? remove?",
    examples: ["Mark duplicate values"],
  },
  "date-extract": {
    label: "Extract date parts",
    description: "Extract the year or year-month from a date column, written to the right or as the last column.",
    params: "mode=year|ym position=right|end column? range? sheet?",
    examples: ["Extract the year"],
  },
  "beautify": {
    label: "Style header",
    description: "Bold white text on a dark header fill plus freeze the first row; run it again to undo.",
    params: "sheet? range?",
    examples: ["Style the header"],
  },
  "freeze": {
    label: "Freeze rows/columns",
    description: "Freeze the first N rows and/or columns; mode=none unfreezes.",
    params: "rows? cols? mode? sheet?",
    examples: ["Freeze the first column and the first three rows"],
  },
  "sort": {
    label: "Sort",
    description: "Sort whole rows by the first column of the range (or the active column), ascending or descending. A single-column or single-cell selection expands to the contiguous data block (it stops at a fully empty column; content outside the block is not sorted — the receipt's sortedRange is the area actually sorted). A header row is skipped automatically (numeric headers are recognized too); pass hasHeader: true or false when unsure. The sort is one undoable step (undoable).",
    params: "direction=asc|desc sheet? range? hasHeader?",
    examples: ["Sort by amount, descending"],
  },
  "text2num": {
    label: "Text to number",
    description: "Convert the selected text numbers into real numbers in bulk.",
    params: "sheet? range?",
    examples: ["Turn the Amount column into numbers"],
  },
  "num2text": {
    label: "Convert to text",
    description: "Store the selected numbers as text in bulk (Excel's number-stored-as-text green triangle). Writes are forced to text without re-running number recognition, so the whole column converts consistently. Formula cells and date-formatted cells are left untouched: converted is how many cells changed, skippedFormulas / skippedDates count the skipped ones.",
    params: "sheet? range?",
    examples: ["Store the Amount column as text"],
  },
  "format-style": {
    label: "Set format",
    description: "Set cell styles. numberFormat accepts plain words: percent / percent2 / thousands / thousands2 / wan / currency / date / yearmonth / integer / text, or a format code. border: true for thin on all sides, false to clear, or {t,r,b,l: style}; borderStyle gives the line style (thin/medium/thick/dashed/dotted); borderColor gives the color. strike adds strikethrough; fontFamily sets the font.",
    params: "range style{bold,italic,underline,strike,fontSize,fontFamily,color,bg,align,valign,wrap,numberFormat,border,borderStyle,borderColor} sheet?",
    examples: ["Make column C a percentage with 2 decimals", "Add thousands separators to Amount", "Put a bold black border around the header", "Strike through A2", "Use Microsoft YaHei for this whole sheet"],
  },
  "merge": {
    label: "Merge cells",
    description: "Merge the given range.",
    params: "range sheet?",
    examples: ["Merge A1:C1"],
  },
  "resize": {
    label: "Row height / column width",
    description: "Adjust row heights or column widths, in bulk. The range syntax decides which: rows as 17:17, 3:5; columns as A:AN, C:C. size sets pixels; auto=true fits the content (works for both rows and columns). Note: once a row has a fixed height, longer text written later won't grow it — run layout-check after writing.",
    params: "range (17:17 / A:AN / A17:C17 / all) target=row|col (required for A1 style and all) index? size? auto? sheet?",
    examples: ["Set columns A:AN to width 6", "Set rows 49:200 to height 20", "Fit row 38 to its content"],
  },
  "write-range": {
    label: "Write data",
    description: "Write a 2-D array into a range. Prefer the top-left as range (A1 style, e.g. A10, B3); with startRow / startCol remember they're 0-based (0 = row 1 / column A). The returned range is where it actually wrote — check the position. Codes and leading zeros (phone numbers, card numbers, 000123) are kept as text automatically — no lost zeros or precision; the receipt's textKept lists those cells. Strings starting with \"=\" are always written as text, never parsed as formulas (the receipt's formulaLike reminds you); to compute, use formula-write. To write a block of raw data as text with no type recognition at all, pass asText: true. For numbers pass real numbers (unquoted in JSON); a date written as \"2026-01-01\" is recognized automatically.",
    params: "values[][] required (each cell: string / number / boolean / null); range (top-left, A1 style, preferred) or startRow/startCol (0-based) sheet? asText?",
    examples: ["Write two rows at A10"],
  },
  "formula-write": {
    label: "Write formula",
    description: "Write a formula into the given range.",
    params: "range formula sheet?",
    examples: ["Put =SUM(B2:F2) in G2"],
  },
  "new-sheet": {
    label: "New sheet",
    description: "Create a sheet and make it active.",
    params: "name rows? cols?",
    examples: ["Create an \"Analysis\" sheet"],
  },
  "rename-sheet": {
    label: "Rename sheet",
    description: "Rename a sheet.",
    params: "from to",
    examples: ["Rename Test to Data"],
  },
  "chart-create": {
    label: "Create chart",
    description: "Create a chart from the selection: kind=bar|line|area|pie|doughnut|scatter|combo|heatmap|bubble; add smooth, dashed, area, stack, secondaryAxis, dataLabels, legend (top|bottom|right|leftTop|rightTop|none), palette (office|warm|cool|mono). Afterwards it switches to the chart's sheet and scrolls to it (the chart avoids covering the data). Whether a chart exists comes from this result and chart-list — don't judge by a viewport screenshot. Size can be given with width / height (on-sheet pixels, minimum 240×160); without them it follows the visible grid area. The position cannot be set here — the app places the chart automatically; to move it, call chart-update(anchor=...) afterwards.",
    params: "range required; kind; title/subtitle; categoryCol; valueCols; aggregate (true or sum|count|avg|min|max); smooth/dashed/area/stack/secondaryAxis/dataLabels/legend/palette; xAxisTitle/yAxisTitle/yAxis2Title; axisUnit (yuan/wan/yi/percent) axisDecimals seriesNames; sheet?; width/height? (on-sheet pixels)",
    examples: ["Chart columns A/B as a smooth dashed forecast line (secondary axis)", "Aging bucket on the X axis, amount on the Y, unit 万"],
  },
  "scroll-to": {
    label: "Scroll to range",
    description: "Scroll the view to a range or cell (without changing data) so the user sees the result directly.",
    params: "range required (e.g. A1:H20) sheet?",
    examples: ["Show me A1:H20", "Jump to the total row"],
  },
  "animate-create": {
    label: "Create animation",
    description: "Create a parameterized animation overlay on a sheet (no code): kind=sine (sine curve, params A/omega/speed), ellipse (a/b/rotate) or orbit (bodies:[{r,speed}]). For demonstrating functions and orbital motion.",
    params: "kind=sine|ellipse|orbit title? params? col? row? width? height?",
    examples: ["Show a sine wave", "Show orbital motion"],
  },
  "page-create": {
    label: "Create page",
    description: "Create an HTML page alongside the sheet (rendered in a sandboxed iframe). The html must be self-contained (inline CSS/JS, no network) and may use canvas/requestAnimationFrame; good for any animation, demo or interactive report.",
    params: "title html",
    examples: ["Build a solar system demo page"],
  },
  "page-list": {
    label: "List pages",
    description: "List the HTML pages in this document (id/title).",
    params: "none",
    examples: ["Which pages are there?"],
  },
  "page-update": {
    label: "Update page",
    description: "Change an existing HTML page's title or content (html self-contained, no network). Use it when the user says \"change this page\" or \"try a different animation\".",
    params: "id required html? title?",
    examples: ["Change this page to Mars orbits"],
  },
  "page-open": {
    label: "Open page",
    description: "Open the given page (full-area iframe). Target by id or index (id wins when both given); index is 1-based in page-list order, so opening the 2nd page is one call.",
    params: "id or index (id wins)",
    examples: ["Open the solar system page", "Open the 2nd page"],
  },
  "page-delete": {
    label: "Delete page",
    description: "Delete a page by id (cannot be undone).",
    params: "id required",
    examples: ["Delete the demo page"],
  },
  "page-close": {
    label: "Back to the sheet",
    description: "Close the currently open page and return to the sheet view. Does nothing if no page is open (receipt says so).",
    params: "none",
    examples: ["Back to the sheet", "Close the page"],
  },
  "pages-panel": {
    label: "Open the pages gallery",
    description: "Open the pages gallery panel (lists all pages, open/manage them). action=close closes the panel.",
    params: "action? (open | close, default open)",
    examples: ["Open the gallery", "Open the pages panel"],
  },
  "page-export": {
    label: "Save page",
    description: "Export a page as a standalone .html file (self-contained, double-click to open). A system save dialog asks where to save - tell the user to pick; if they cancel, nothing is exported. Default file name comes from the page title. Target by id or index (id wins).",
    params: "id or index (id wins)",
    examples: ["Save the page to my desktop", "Download this page"],
  },
  "animate-list": {
    label: "List animations",
    description: "List this workbook's animation overlays (id/title/kind).",
    params: "none",
    examples: ["Which animations are there?"],
  },
  "animate-delete": {
    label: "Delete animation",
    description: "Delete an animation overlay by id (cannot be undone).",
    params: "id required",
    examples: ["Delete the sine animation"],
  },
  "chart-list": {
    label: "List charts",
    description: "List this workbook's charts: id/title/kind/range/sheet/anchor/width/height (anchor is the top-left cell; width / height are in on-sheet pixels), plus whether each is on the current sheet, within view, and actually drawn. This is the source of truth for whether a chart exists.",
    params: "none",
    examples: ["Which charts are there?"],
  },
  "sql-query": {
    label: "SQL query",
    description: "Run read-only SQL against the current sheet's data (table name data, columns = headers) and return the first N rows. Good for grouped statistics, filtering and multi-sheet summaries.",
    params: "sql required sheet? range? limit?",
    examples: ["SELECT City, SUM(Amount) AS Total FROM data GROUP BY City"],
  },
  "group": {
    label: "Group",
    description: "Create, collapse or remove row/column groups: action=create|toggle|remove; kind=row|col; range or start/count; pass id for toggle/remove.",
    params: "action kind? range? start? count? id?",
    examples: ["Group rows 2-10"],
  },
  "format-paint": {
    label: "Format Painter",
    description: "Copy the formatting of the source cell to the target range (font, size, color, fill, alignment, wrapping).",
    params: "source target sheet?",
    examples: ["Paint A1's formatting onto A2:C10"],
  },
  "rows-cols": {
    label: "Row/column operations",
    description: "Insert, delete, hide or show rows or columns: action=insert-rows|delete-rows|insert-cols|delete-cols|hide-rows|show-rows|hide-cols|show-cols; range or index+count. Deleting rows or columns loses data and needs confirmation.",
    params: "action range? index? count? sheet?",
    examples: ["Insert 2 rows at row 5", "Hide columns C:F"],
  },
  "view": {
    label: "View settings",
    description: "Zoom, theme, focus mode, gridlines: action=zoom (ratio 0.4–2.5), theme (light|dark), minimal (true|false), gridlines (on:true|false).",
    params: "action=zoom|theme|minimal|gridlines ratio? theme? minimal? on?",
    examples: ["Zoom to 150%"],
  },
  "conditional-format": {
    label: "Conditional formatting",
    description: "Shade a numeric range on a color scale: action=highRed (larger is redder), highGreen (smaller is redder), clear (remove the fills).",
    params: "action=highRed|highGreen|clear range? sheet?",
    examples: ["Shade the Amount column red for larger values"],
  },
  "toc-create": {
    label: "Table of contents",
    description: "Build a Contents sheet: lists every sheet, its row and column counts and visibility, with an Open link to jump there; placed first.",
    params: "none",
    examples: ["Create a sheet index"],
  },
  "chart-update": {
    label: "Update chart",
    description: "Modify a chart in place — same id, no delete and recreate. You can change: kind, data range, categoryCol, valueCols, stack, horizontal, smooth, dashed, area, secondaryAxis, aggregate, plus title / subtitle / legend / dataLabels / palette. You can also move and resize it: anchor is the cell its top-left corner sits in (A1 notation, like A16); width / height are in on-sheet pixels (the size at 100% zoom, minimum 240×160). The returned anchor / width / height tell you where it ended up. Anything you leave out keeps the original chart's setting (changing only the kind keeps the stacking, smoothing and palette). Always use this to change a chart.",
    params: "id? (defaults to the most recently created) kind? range? sheet? categoryCol? valueCols? stack? horizontal? smooth? dashed? area? secondaryAxis? aggregate? title? subtitle? legend? dataLabels? palette? xAxisTitle? yAxisTitle? axisUnit? axisDecimals? legendBorder? seriesNames? anchor? (top-left cell, like A16; must be a cell this sheet has — or give 0-based anchorRow / anchorCol) width? height? (on-sheet pixels, minimum 240×160)",
    examples: ["Make this chart a line chart", "Change the Y axis unit to 万", "Make it a stacked bar and title it Monthly trend"],
  },
  "chart-delete": {
    label: "Delete chart",
    description: "Delete a chart by id (cannot be undone). Only when the user clearly wants this chart gone; to change it use chart-update instead of deleting and recreating.",
    params: "id required",
    examples: ["Delete that chart"],
  },
  "delete-sheet": {
    label: "Delete sheet",
    description: "Delete the named sheet (cannot be undone).",
    params: "name required",
    examples: ["Delete the temp sheet"],
  },
  "save": {
    label: "Save",
    description: "Save the current workbook (may overwrite the original file).",
    params: "none",
    examples: ["Save"],
  },
  "undo": {
    label: "Undo",
    description: "Undo the most recent step (same undo stack as the toolbar button — it may not be the AI's own step; to undo the AI's previous action use Undo in the sidebar).",
    params: "none",
    examples: ["Undo that", "Revert"],
  },
  "redo": {
    label: "Redo",
    description: "Redo the step that was undone.",
    params: "none",
    examples: ["Redo"],
  },
  "export-csv": {
    label: "Export CSV",
    description: "Export the current sheet as CSV. A system save dialog appears for the user to choose a location — tell them to pick one; nothing is exported if they cancel. Multi-sheet workbooks export only the current sheet.",
    params: "none",
    examples: ["Export this sheet as csv"],
  },
  "unmerge": {
    label: "Unmerge cells",
    description: "Unmerge the range.",
    params: "range required sheet?",
    examples: ["Split A1:C1 apart"],
  },
  "sheet-copy": {
    label: "Copy sheet",
    description: "Copy a whole sheet including formulas and styles.",
    params: "name required (source) to? (new name; defaults to \"name (copy)\")",
    examples: ["Copy the sales sheet as sales-backup"],
  },
  "sheet-move": {
    label: "Move sheet",
    description: "Reorder sheets.",
    params: "name required; position (0-based) or before/after (a sheet name) or toFirst/toLast",
    examples: ["Move the summary sheet first", "Put the detail sheet after the summary"],
  },
  "sheet-hide": {
    label: "Hide / show sheet",
    description: "Hide a sheet (at least one stays visible) or show it again.",
    params: "name required show? (true = show)",
    examples: ["Hide the draft sheet", "Show the draft sheet"],
  },
  "delete-sheets": {
    label: "Delete several sheets",
    description: "Delete multiple sheets at once (a destructive action, confirmed first). At least one sheet must remain.",
    params: "names[] required (array of sheet names)",
    examples: ["Delete the temp and draft sheets"],
  },
  "chart-collection": {
    label: "Chart Collection",
    description: "Gather every chart in the workbook onto one Chart Collection sheet: two per row on the same sheet, all 480×300.",
    params: "none",
    examples: ["Collect all the charts"],
  },
  "auto-sum": {
    label: "Auto Sum",
    description: "Write =SUM() below each column of the current selection (to the right when it doesn't fit) — the same as the Σ button in the status bar. Select a range first.",
    params: "none (uses the current selection)",
    examples: ["Add a total to these columns"],
  },
  "zoom-to-selection": {
    label: "Zoom to selection",
    description: "Zoom the current selection to fill the screen and scroll it into view (\"show me the total row\").",
    params: "none (uses the current selection)",
    examples: ["Show me the total row"],
  },
  "fullscreen": { label: "Toggle fullscreen", description: "Toggle window fullscreen (enter / exit via the Fullscreen API).", params: "none", examples: ["Go fullscreen"] },
  "find-replace": { label: "Find and replace", description: "Find and replace inside selection / sheet / whole workbook (cells keep their type; formula hits are rewritten and recalculated). scope=selection|sheet|workbook; all=false replaces only the current hit (default: replace all); options case / wholeCell / wildcard. Replace-all is one undo step.", params: "find required replace? scope? all? case? wholeCell? wildcard?", examples: ["Replace 合计 with 总计 everywhere"] },
  "open-recent": { label: "Open a recent workbook", description: "Open a recently opened workbook by name (fuzzy contains) or 1-based index. Switches the active workbook - later tasks apply to it.", params: "ref required (name or index)", examples: ["Open the 1st recent workbook"] },
  "save-as": { label: "Save as", description: "Save the current workbook as xlsx: a system save dialog asks where - tell the user to pick; if they cancel, nothing is saved. The assistant switches to the new copy afterwards.", params: "none", examples: ["Save this workbook as"] },
  "close-workbook": { label: "Close the workbook", description: "Close the active workbook tab: with unsaved changes it goes through the three-choice gate (save / discard / cancel).", params: "none", examples: ["Close this workbook"] },
  "sheet-tab-color": { label: "Sheet tab color", description: "Set a sheet tab color (preserved in xlsx round-trip). color as #RRGGBB or a spoken word (red/orange/yellow/green/blue/purple/none).", params: "name required color required", examples: ["Make the sales tab red"] },
  "sheet-protect": { label: "Protect sheet", description: "Turn on sheet protection (no-password version): writes are rejected while protected. A confirm card is shown first.", params: "name required", examples: ["Protect this sheet"] },
  "sheet-unprotect": { label: "Unprotect sheet", description: "Turn off sheet protection. Password-protected sheets need the user to do it in the UI (tools do not support passwords). A confirm card is shown first (danger): unprotecting makes the sheet writable again and needs the user's confirmation.", params: "name required", examples: ["Unprotect this sheet"] },
  "clear-range": { label: "Clear range", description: "Empty a region; rows and columns stay. what=content clears values and formulas only (default) | formats clears formatting only (including merged cells in the region) | all clears everything. Data loss, needs confirmation. To delete whole rows/columns use rows-cols.", params: "range required what? sheet?", examples: ["Clear C2:C20, keep the formatting", "Clear the formatting in column D"] },
  "copy-range": { label: "Copy range", description: "Paste source onto target without using the clipboard. what=all with formatting and merged cells (default) | values pastes the computed values only, turning formulas into numbers (to turn a formula column into a plain-value column, use the same range for source and target; pasting to a different position does not inherit the source column's number formats — dates will show as numbers) | formulas | formats | colWidths. A single-cell target means \"paste starting at this cell\"; existing content on the target is overwritten.", params: "source required target required what? sheet? sourceSheet?", examples: ["Copy B2:B10 to F2", "Turn the formulas in C2:C7 into values"] },
  "move-region": { label: "Move region", description: "Move source to target; the original place is emptied. by=cells moves a block (default; target is the top-left cell of the destination) ; by=rows / cols moves whole rows / columns (target means \"move before it\"). If the destination already has content nothing happens and the receipt lists those cells; add overwrite: true once the user confirms (asks for confirmation).", params: "source required target required by? overwrite? sheet? targetSheet?", examples: ["Move C2:D10 to F2", "Move row 3 above row 1", "Move column C before column A"] },
  "shift-range": { label: "Insert / delete cells", description: "Insert or delete cells inside range only, like Excel's Insert Cells / Delete Cells: op=insert pushes the cells below down (direction=down) or the cells to the right further right (right); op=delete removes the cells in range and the cells below (up) or to the right (left) close the gap. For whole rows/columns use rows-cols. Deleting loses data and needs confirmation.", params: "range required (a plain range like B2:B3) op required (insert / delete) direction? sheet?", examples: ["Insert blank cells at B2:B3, pushing the cells below down", "Delete C2:C5, cells below close the gap"] },
  "autofill-range": { label: "AutoFill", description: "Fill target by extending the pattern in source, like dragging the fill handle: number sequences, IDs, weekdays, dates; unrecognised text is copied. target must contain source and extend in one direction only. applyType=series follows the pattern (default) | copy repeats | formats fills formatting only | values fills content only. For formula columns prefer formula-write.", params: "source required target required applyType? sheet?", examples: ["Fill down to B10 following B2:B3", "Copy row 2's formatting to rows 3-10"] },
};

/** 区域批量操作的五条任务 id（B1 起逐批加入；确认卡/可撤销判断共用） */
export const BATCH_OP_IDS = new Set<string>(["clear-range", "copy-range", "move-region", "shift-range", "autofill-range"]);

export function taskById(id: string): TaskDef | null {
  return TASKS.find((t) => t.id === id) ?? null;
}

/** 风险等级按“会不会丢数据”判定：同一个任务在不同参数下风险可以不同（自主模式下 danger 仍要确认）。 */
export function taskRisk(id: string, params?: any): TaskRisk {
  const def = taskById(id);
  if (!def) return "write";
  if (id === "dedup" && params?.remove === true) return "danger";
  if (id === "rows-cols") {
    const action = String(params?.action ?? "");
    if (action === "delete-rows" || action === "delete-cols") return "danger";
  }
  if (id === "move-region" && params?.by !== "rows" && params?.by !== "cols" && params?.overwrite === true) return "danger";
  if (id === "shift-range" && params?.op === "delete") return "danger";
  return def.risk;
}

/** 任务目录里展示的风险：标出“参数变化后升级为 danger”的情况 */
function catalogRisk(t: TaskDef, en = false): string {
  if (t.id === "dedup") return en ? "write; danger when remove=true" : "write；remove=true 时 danger";
  if (t.id === "rows-cols") return en ? "write; danger for delete-rows/delete-cols" : "write；delete-rows/delete-cols 时 danger";
  if (t.id === "move-region") return en ? "write; danger when by=cells with overwrite=true" : "write；by=cells 且 overwrite=true 时 danger";
  if (t.id === "shift-range") return en ? "write; danger when op=delete" : "write；op=delete 时 danger";
  return t.risk;
}

/** 取任务在某语言下的描述（中文回落到原文） */
function taskView(t: TaskDef, lang: string) {
  const e = lang === "en-US" ? TASKS_EN[t.id] : null;
  return e ?? t;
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
  if (BATCH_OP_IDS.has(id)) return true;
  if (id === "pivot-create") return true;   // 建表 + 写静态区在同一个撤销批次里，一步可撤销
  if (id === "rows-cols") {
    const action = String(params?.action ?? "");
    return action === "delete-rows" || action === "delete-cols";
  }
  if (id === "format-paint") return true;
  if (id === "dedup") {
    // 执行层只给 1000 行以内的删除做一步还原；不给区域时由选区决定，不承诺
    if (params?.remove !== true) return false;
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

/** 生成任务目录文本（手册/错误提示共用）。中文格式逐字保持不变——换了措辞会打掉 DeepSeek 的前缀缓存。 */
export function taskCatalog(lang: string = getLang()): string {
  const en = lang === "en-US";
  return TASKS.map((t) => {
    const v = taskView(t, lang);
    return en
      ? `- ${t.id} (${v.label} · ${catalogRisk(t, true)}): ${v.description} Params: ${v.params} e.g. ${v.examples[0]}`
      : `- ${t.id}（${t.label}·${catalogRisk(t)}）：${t.description} 参数：${t.params} 例：${t.examples[0]}`;
  }).join("\n");
}

export interface CellRect {
  startRow: number;
  startCol: number;
  endRow: number;
  endColumn: number;
}

/**
 * “允许读取整表”关闭时的纯判断：请求区域是否完整落在当前选区内。
 * 返回 null = 没有选区；true = 在选区内；false = 越界。
 */
export function rectWithinSelection(sel: CellRect | null | undefined, req: CellRect): boolean | null {
  if (!sel) return null;
  return req.startRow >= sel.startRow && req.startCol >= sel.startCol
    && req.endRow <= sel.endRow && req.endColumn <= sel.endColumn;
}

const TOOL_RESULT_MAX = 8000;
const TOOL_RESULT_BUDGET = 7000;
/** read_range 的 display / formulas 与 values 按行对齐：裁 values 时同步裁齐（QA 2026-12-15） */
const ROW_ALIGNED_KEYS = ["display", "formulas"];
/** find-replace 回执的按表明细（round 11）：blockedSheets 随工作表数线性增长，先裁它再裁 perSheet */
const TRIM_ARRAY_KEYS = ["rows", "columns", "items", "data", "charts", "values", "blockedSheets", "perSheet"];

/**
 * 工具结果写回模型历史前截断：始终返回合法 JSON，避免模型把半截 JSON 当完整数据。
 * 对象里有可裁的数组时按项裁剪并标注 truncated/total/shown，否则退化为 preview。
 * values（read_range 的返回键）也在可裁之列——它超限过 preview 兜底，助手只能拿到半截 JSON、
 * 没有行级续读信息；行级裁剪后至少完整可解析。read_range 自身已按预算截断（cellRead 的
 * READ_RESULT_BUDGET），这里是对返回通道的兜底。
 */
export function truncateToolResult(content: string): string {
  if (content.length <= TOOL_RESULT_MAX) return content;
  let parsed: any = null;
  try { parsed = JSON.parse(content); } catch { parsed = null; }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const key = TRIM_ARRAY_KEYS.find((k) => Array.isArray(parsed[k]));
    if (key) {
      const arr: any[] = parsed[key];
      const rest = { ...parsed };
      delete rest[key];
      // 与主数组按行对齐的伴随数组（display/formulas）一起裁到同一行数
      const aligned: [string, any[]][] = ROW_ALIGNED_KEYS.filter((k) => Array.isArray(rest[k]))
        .map((k) => [k, rest[k] as any[]]);
      for (const [k] of aligned) delete rest[k];
      const pack = (n: number) => JSON.stringify({
        ...rest,
        ...Object.fromEntries(aligned.map(([k, a]) => [k, a.slice(0, n)])),
        [key]: arr.slice(0, n),
        truncated: true, total: arr.length, shown: n,
      });
      let lo = 0, hi = arr.length, best = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (pack(mid).length <= TOOL_RESULT_BUDGET) { best = mid; lo = mid + 1; } else hi = mid - 1;
      }
      const out = pack(best);
      if (out.length <= TOOL_RESULT_MAX) return out;
    }
  }
  return JSON.stringify({ truncated: true, totalLength: content.length, preview: content.slice(0, TOOL_RESULT_BUDGET) });
}

/** 任务标签（界面上显示用，按当前语言） */
export function taskLabel(id: string): string {
  const t = TASKS.find((x) => x.id === id);
  if (!t) return id;
  const e = getLang() === "en-US" ? TASKS_EN[id] : null;
  return e ? e.label : t.label;
}

/**
 * JSON 大整数护栏（QA 05，纯函数可单测）：把「字符串以外」超出 JS 安全整数范围的纯整数 token
 * 加上引号。19 位卡号真正的丢精度层在这里——模型把长数字不加引号写进工具参数，JSON.parse
 * 当场就变成 6222021234567890000，到不了引擎（引擎本身会把 ≥18 位的字符串保留为文本）。
 *
 * 必须用跟踪「是否在字符串内部」的扫描器，不能用裸正则，否则字符串里的数字也会被改坏
 * （比如 range 写法、表名里的数字）。
 *
 * 判定是 !Number.isSafeInteger(Number(token))；位数 ≥ 16 只用来做快速筛选——安全范围内的
 * 16 位数必须保持原样：一旦加了引号它就变成字符串，会被写入层当成编号型写成文本。
 * 超出安全范围的整数本来就没法精确表示，写成文本是唯一不丢信息的办法。
 */
export function quoteUnsafeBigInts(src: string): string {
  if (!src) return src;
  let out = "";
  let i = 0;
  let inStr = false;
  const isDigit = (ch: string) => ch >= "0" && ch <= "9";
  while (i < src.length) {
    const ch = src[i];
    if (inStr) {
      out += ch;
      if (ch === "\\") { out += src[i + 1] ?? ""; i += 2; continue; }
      if (ch === '"') inStr = false;
      i += 1;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; i += 1; continue; }
    if (isDigit(ch) || (ch === "-" && isDigit(src[i + 1]))) {
      // 捕获完整数字 token（含负号、小数、指数）；token 里带 . 或 e 的是浮点，不在本护栏范围
      let j = i + 1;
      while (j < src.length && /[0-9eE+\-.]/.test(src[j])) j += 1;
      const token = src.slice(i, j);
      if (/^-?\d+$/.test(token) && token.replace("-", "").length >= 16 && !Number.isSafeInteger(Number(token))) {
        out += `"${token}"`;
      } else {
        out += token;
      }
      i = j;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}
