export type HelpCategory = "开始" | "文件" | "数据" | "格式" | "工作表" | "图表" | "公式" | "设置" | "快捷键";

export interface HelpEntry {
  id: string;
  category: HelpCategory;
  title: string;
  summary: string;
  detail: string;
  example?: string;
  shortcut?: string;
  keywords?: string[];
  match?: string[];
  docs?: string;
  visual?: string;
}

/** 帮助中心的功能索引。title 匹配优先用 match（按钮原生 title 的前缀/片段）。 */
export const HELP_ENTRIES: HelpEntry[] = [
  {
    id: "intro",
    category: "开始",
    title: "快速开始",
    summary: "用 SheetPi 打开 xlsx / csv，直接编辑，保存回原文件。",
    detail: "点击左上角打开文件，或把文件拖进窗口。表格画布与主流电子表格一致：双击编辑、拖拽填充、⌘S 保存。不使用智能助手时，数据只在本机处理；使用时只发送你指定的选区内容到 DeepSeek。",
    example: "拖入一个 xlsx → 双击单元格修改 → ⌘S 保存；若浏览器没有写回权限，会引导你另存为。",
    keywords: ["开始", "入门", "打开", "保存", "拖拽"],
    docs: "README.md · 运行 / 功能总览",
  },
  {
    id: "workbook-tabs",
    category: "开始",
    title: "多工作簿标签",
    summary: "同时打开多个文件，每个标签独立保留修改。",
    detail: "顶部标签对应打开的工作簿；切换标签会恢复该工作簿的编辑状态、分组、图表和图片。有未保存修改的标签，关闭前会提示；只改了页面（页面已单独保存）的标签不提示。浏览器刷新后会恢复上次打开的标签，最多 50 个；快照过大的标签会被跳过并有提示。",
    example: "打开 A.xlsx 和 B.csv → 在标签间切换 → 分别保存。",
    keywords: ["标签", "多文件", "切换", "刷新恢复"],
  },
  {
    id: "new",
    category: "文件",
    title: "新建",
    summary: "新建一个空白工作簿。",
    detail: "创建一个默认大小的空白表格，可以直接开始录入。新建不会覆盖当前文件，会出现在新的工作簿标签中。",
    shortcut: "⌘N / Ctrl+N",
    match: ["新建"],
    keywords: ["空白", "工作簿"],
  },
  {
    id: "open",
    category: "文件",
    title: "打开",
    summary: "打开本地 xlsx 或 csv 文件。",
    detail: "支持选择文件、拖拽进窗口、从最近打开中恢复。桌面版还可以在访达里右键文件 → 打开方式 → SheetPi，或把文件拖到应用图标上。Chrome/Edge 支持写回原文件；不支持写入的环境会降级为下载。",
    shortcut: "⌘O / Ctrl+O",
    match: ["打开 xlsx"],
    keywords: ["文件", "导入", "csv", "xlsx"],
  },
  {
    id: "save",
    category: "文件",
    title: "保存",
    summary: "把当前工作簿写回原文件。",
    detail: "有可写句柄时直接写回；不能写回时提示选择位置或下载。公式、样式、图片、图表会一起保存。改动过的含数据透视表的文件，保存前会提示：pivot 定义/缓存会丢失，只保留静态结果；打开后没有改动就直接保存的，原始的透视表定义会原样保留。",
    shortcut: "⌘S / Ctrl+S",
    match: ["保存（"],
    keywords: ["写回", "保存", "pivot", "透视表"],
  },
  {
    id: "save-as",
    category: "文件",
    title: "另存为",
    summary: "换一个文件名保存，或把当前工作表导出成 CSV。",
    detail: "可保存为新的 xlsx；浏览器不支持文件系统句柄时下载。CSV 只支持单表写回，多表请另存为 xlsx；只想导出当前这张表时用旁边的「导出 CSV」。",
    match: ["另存为"],
    keywords: ["副本", "xlsx"],
  },
  {
    id: "export-csv",
    category: "文件",
    title: "导出 CSV",
    summary: "把当前工作表导出成一份 .csv 文件。",
    detail: "点工具栏的「CSV」。数值按单元格格式写成显示值（如 12.50%、2024-12-31），Excel 直接打开不乱码；多表工作簿只导出当前这张表，其余表保留在工作簿里不受影响。CSV 存不下公式和样式，要保留这些请另存为 xlsx。",
    match: ["导出 CSV", "CSV"],
    keywords: ["导出", "csv", "当前工作表"],
  },
  {
    id: "recents",
    category: "文件",
    title: "最近打开",
    summary: "快速回到最近使用的文件。",
    detail: "记录最近 10 个文件；浏览器重新授权后可以直接打开，句柄失效时会提示重新选择。",
    match: ["最近打开"],
    keywords: ["历史", "文件"],
  },
  {
    id: "autosave",
    category: "文件",
    title: "自动保存",
    summary: "定时自动写回可写文件；无写回环境时保存本地恢复点。",
    detail: "开启后约每 15 秒检查一次未保存修改并自动保存。没有写回权限时不会触发下载，而是写本地备份。含 pivot 的文件会跳过自动写回，避免静默丢失。",
    keywords: ["自动", "备份", "恢复", "写回"],
  },
  {
    id: "filter",
    category: "数据",
    title: "筛选",
    summary: "在当前数据区启用或关闭筛选。",
    detail: "选中包含表头的数据后点击；使用 Univer 原生筛选面板。首行会被当作表头，可按列筛选和清除条件。",
    match: ["筛选："],
    keywords: ["过滤", "表头", "autoFilter"],
  },
  {
    id: "sort",
    category: "数据",
    title: "排序",
    summary: "按活动列升序或降序排列整行数据。",
    detail: "排序在快照层整行搬移，保留公式和样式，并平移相对引用；单列选区会自动扩成整行数据区。合并单元格会阻止排序。",
    match: ["排序：", "升序", "降序"],
    keywords: ["升序", "降序", "整行"],
  },
  {
    id: "text2num",
    category: "数据",
    title: "文本转数值",
    summary: "把选中的文本数字批量转成真正的数值。",
    detail: "识别千分位、货币符号、百分比等；保留前导零、长编号和全角＋手机号等文本。转换后可正常求和、排序。",
    match: ["文本转数值"],
    keywords: ["转换", "数字", "文本", "千分位"],
  },
  {
    id: "summary",
    category: "数据",
    title: "汇总表",
    summary: "按行/列字段分组汇总，生成一张新的汇总表。",
    detail: "选中一个单元格或一行也可以；会自动扩展到连续数据区。选择行字段、列字段和值字段后，生成一张新的「汇总表」，并随源数据更新。文本字段默认计数；列类别超过 20 会提示，超过 50 会中止。选区最上面一行是合并的大标题时，会自动跳过它、把下一行当表头。",
    example: "行=名称、列=城市、值=金额求和 → 生成“名称 × 城市”的汇总矩阵。",
    match: ["汇总表"],
    keywords: ["透视", "汇总", "分组", "计数", "求和", "pivot"],
  },
  {
    id: "toc",
    category: "数据",
    title: "一键生成目录",
    summary: "生成当前工作簿的工作表目录。",
    detail: "目录包含序号、工作表、内部链接、状态、数据行数和列数；点击“打开”跳转。重复生成会使用目录_1、目录_2，不覆盖。",
    match: ["一键生成目录"],
    keywords: ["目录", "索引", "链接", "sheet"],
  },
  {
    id: "find",
    category: "数据",
    title: "查找与替换",
    summary: "按内容或公式查找单元格，并替换。",
    detail: "范围可选当前表、当前工作簿或所有工作簿；支持上一个/下一个、取消和生成结果表。跳转前会展开目标隐藏/折叠行列，并保留上下文。「替换」改当前定位的一处，「全部替换」按当前范围先确认再执行，⌘Z 一次整体撤销。替换写回单元格原文：数值替换后仍是数字就写数字，公式里命中就改公式（重新计算），替换为空即删除内容。可勾选“区分大小写”“整个单元格匹配”“通配符”（* 任意多个字符、? 单个字符，关闭时按普通字符），选项会记住。按显示值（如百分比、日期格式）或公式计算结果命中的单元格不会自动改写。跨工作簿全部替换后，停在本工作簿、且期间没有其他修改时 ⌘Z 才能一次撤销全部；切换工作簿后撤销不再联动。",
    match: ["查找与替换", "查找", "替换"],
    keywords: ["搜索", "公式", "定位", "结果表", "替换", "通配符", "区分大小写"],
  },
  {
    id: "undo-redo",
    category: "开始",
    title: "撤销 / 重做",
    summary: "一步一步撤销或重做对表格的修改。",
    detail: "工具栏的撤销、重做按钮和 ⌘Z / ⌘⇧Z 完全相同，走同一个撤销栈，AI 帮你做的修改也包含在内；没有可撤销的步骤时按钮自动置灰。侧栏里的「撤销」是撤 AI 最近一次操作的快照，和这里互相独立。",
    match: ["撤销", "重做"],
    keywords: ["undo", "redo", "后悔", "恢复"],
  },
  {
    id: "autosum",
    category: "数据",
    title: "自动求和",
    summary: "一键把选区的和写成 =SUM 公式。",
    detail: "选中要求和的区域，底栏“Σ”旁边的「求和」按钮会把 =SUM(...) 写进选区下方；单行选区写在右侧，下方被占用时自动换到右边，多行多列每列各写一个。不会覆盖已有内容，⌘Z 可撤销。选区里少于两个数字时按钮不显示。",
    match: ["自动求和", "求和"],
    keywords: ["sum", "合计", "Σ"],
  },
  {
    id: "row-col-size",
    category: "格式",
    title: "行高 / 列宽",
    summary: "给选中的行或列批量设置高度或宽度。",
    detail: "选中若干行或列，点格式栏的行高列宽按钮，输入像素值后确定即可批量生效（行高 10–400、列宽 20–800），⌘Z 可撤销。整行、整列选中时会自动切到对应模式，也可以在对话框里手动切换。只想调一行一列时，直接拖动行号之间、列标之间的边界更快。",
    match: ["行高 / 列宽", "行高", "列宽"],
    keywords: ["高度", "宽度", "resize", "像素"],
  },
  {
    id: "sheet-manager",
    category: "工作表",
    title: "管理工作表",
    summary: "重命名、复制、排序、批量隐藏或删除工作表。",
    detail: "列出所有工作表（含隐藏）。隐藏、取消隐藏、删除可以多选；重命名、复制、上移、下移只针对勾选的单个表。重命名规则与 Excel 一致：不与现有表重名、不含 [ ] : * ? / \\、最长 31 个字符；改名后引用这张表的公式会自动改写。复制会把数据、样式、公式一起带走，副本排在原表后面；图表、图片、页面仍属于原表。删除前会确认，并保证至少保留一个可见表。在底部的工作表标签上右键，还有改颜色、保护工作表等更多操作。",
    match: ["管理工作表"],
    keywords: ["隐藏", "删除", "重命名", "复制", "排序", "sheet", "取消隐藏"],
  },
  {
    id: "date-extract",
    category: "数据",
    title: "日期提取",
    summary: "从日期列提取年份或年月。",
    detail: "支持年（YYYY）和年月（yyyyMM），可插到右侧或追加最后一列；输出数值。遇到非日期会逐行提示。",
    match: ["日期提取"],
    keywords: ["日期", "年份", "年月", "提取"],
  },
  {
    id: "data-tools",
    category: "数据",
    title: "数据工具",
    summary: "条件格式、重复标记和描述统计。",
    detail: "条件格式按数值色阶标记；重复标记支持单列/多列；描述统计输出非空/数值/文本计数、缺失、去重、最小/最大/求和/均值/中位数/众数。",
    match: ["数据工具"],
    keywords: ["条件格式", "重复", "描述统计", "色阶"],
  },
  {
    id: "beautify",
    category: "格式",
    title: "一键美化表头",
    summary: "给表头加粗、深色底、白字，并冻结首行；再点一次还原。",
    detail: "选中包含表头的数据区后点击。只处理首行，不改变数据；再次点击会尽量恢复原格式并取消首行冻结。",
    match: ["一键美化表头"],
    keywords: ["美化", "表头", "冻结首行", "深色底", "白字", "还原"],
    visual: "format",
  },
  {
    id: "merge",
    category: "格式",
    title: "合并 / 拆分单元格",
    summary: "把选区合并成一个单元格；已合并时再次点击拆分。",
    detail: "合并后只保留左上角内容，其余非空单元格会提示丢弃。拆分恢复为普通单元格，不自动还原被丢弃的内容。",
    match: ["合并 / 拆分", "合并", "拆分单元格"],
    keywords: ["合并", "拆分", "单元格", "merge"],
    visual: "merge",
  },
  {
    id: "gridline",
    category: "格式",
    title: "网格线",
    summary: "显示或隐藏当前工作表的网格线。",
    detail: "网格线是视图辅助线，不是边框，不会作为单元格格式写入数据。隐藏后仍可通过边框/背景色区分区域。",
    match: ["网格线", "显示网格线", "隐藏网格线"],
    keywords: ["网格", "gridline", "视图", "辅助线"],
    visual: "grid",
  },
  {
    id: "auto-split",
    category: "数据",
    title: "拆分为多个汇总表",
    summary: "汇总时选多个值字段，可让每个值字段各生成一张表。",
    detail: "在一键汇总的选项里勾选“拆分为多个汇总表”。适合减免本金、逾期本金、剩余本金等字段各自成表；不勾选时所有值字段放在同一张汇总矩阵。",
    match: ["拆分为多个汇总表", "每个值字段一张"],
    keywords: ["拆分", "汇总", "多张表", "值字段"],
    visual: "split",
  },
  {
    id: "native-window",
    category: "数据",
    title: "原生大数据窗口",
    summary: "桌面版的大文件只读窗口，用原生后端分页读取，适合超大文件。",
    detail: "只读分页查看，不会把全部数据加载到表格里。浏览器版没有这个按钮；Web 端可用 SQL 只读窗口或普通模式。",
    match: ["原生大数据窗口", "原生"],
    keywords: ["原生", "duckdb", "rust", "只读", "大文件"],
    visual: "native",
  },
  {
    id: "border",
    category: "格式",
    title: "添加 / 清除边框",
    summary: "当前选区没有边框时添加全边框；已有边框时点击清除。",
    detail: "边框按钮是一个切换：无边框 → 加全边框，有边框 → 清除边框。它只改单元格边框，不影响网格线；隐藏网格线后仍可通过边框区分区域。",
    match: ["边框：有边框时点击清除", "边框：", "添加边框", "清除边框"],
    keywords: ["边框", "清除边框", "网格线", "border"],
    visual: "format",
  },
  {
    id: "format",
    category: "格式",
    title: "格式工具栏",
    summary: "字体、颜色、对齐、换行、边框、数字格式等。",
    detail: "选中单元格或区域后使用。格式作用于整个选区；数字格式既可选择预设，也可输入自定义格式。格式刷可复制字符/对齐/数字格式/整边框。",
    match: ["字体", "字号", "加粗", "对齐", "背景色", "字体色", "数字格式", "边框", "合并"],
    keywords: ["字体", "颜色", "对齐", "边框", "格式", "合并"],
  },
  {
    id: "paint",
    category: "格式",
    title: "格式刷",
    summary: "把当前单元格格式复制到其他区域。",
    detail: "点击格式刷后，拖动选择目标区域即可应用；Esc 取消。复制数字格式、换行、四边一致边框；混合边框暂不复制。",
    match: ["格式刷"],
    keywords: ["复制格式", "刷子"],
  },
  {
    id: "freeze",
    category: "工作表",
    title: "冻结",
    summary: "冻结首行、首列、当前行/列或行列。",
    detail: "冻结后滚动时表头保持可见；菜单可取消冻结。冻结状态随 xlsx 保存，与 Excel/WPS 兼容。",
    match: ["冻结"],
    keywords: ["表头", "首行", "首列"],
  },
  {
    id: "group",
    category: "工作表",
    title: "分组",
    summary: "按行或列建立可折叠分组。",
    detail: "支持多级分组、展开/折叠/删除；写入 Excel outline，Excel/WPS 可识别。分组按 sheet 保存。",
    match: ["分组"],
    keywords: ["outline", "折叠", "大纲"],
  },
  {
    id: "data-window",
    category: "数据",
    title: "只读数据窗口",
    summary: "用本地 SQL 查询当前选区，可预览全部工作表；结果能保存到新表或指定单元格。",
    detail: "以当前选区首行为表头，在本地建立只读 SQL 查询。左侧可预览工作簿里的全部工作表；编辑器支持字段、表名、函数和关键字联想。结果可分页查看，也能保存为新工作表（查询、查询_1、查询_2…）或写入当前工作表的指定单元格，并自动加粗表头、冻结首行、调整列宽。",
    example: "选中数据区 → 点 SQL → 输入 SELECT c0, SUM(c5) FROM data GROUP BY c0 → 保存结果。",
    match: ["只读数据窗口"],
    keywords: ["sql", "sqlite", "数据库", "查询", "大数据", "只读", "保存查询", "预览sheet"],
  },
  {
    id: "chart",
    category: "图表",
    title: "插入图表",
    summary: "用选区数据创建图表。",
    detail: "支持柱状（横向开关）、折线、饼图、圆环、面积、热力图、气泡图、组合图。组合图最多 2 个数值系列，主轴柱状、次轴折线；图表类型、数据标签、轴标题、图例、配色可配置。选区最上面一行是合并的大标题时，会自动跳过它、把下一行当表头，并用大标题作为图表标题。",
    example: "选 A1:C5 → 插入图表 → 分类轴选月份、数值系列选收入/成本。",
    match: ["插入图表"],
    keywords: ["chart", "柱状", "折线", "热力", "气泡", "组合"],
  },
  {
    id: "chart-move",
    category: "图表",
    title: "移动与对齐图表",
    summary: "拖动图表，靠近别的图表或网格线时自动对齐。",
    detail: "点图表右上角的移动按钮，图表会跟着鼠标走；再点一下图表放下，按 Esc 取消。靠近别的图表的边、中线或网格线时会自动吸上去并显示参考线；两张图挨着放会留出一小段间距，不会贴在一起。放下后的位置随文件保存。调整工作表缩放时，图表和图片跟着一起缩放。",
    example: "点移动按钮 → 把图拖到另一张图的正下方，出现竖参考线时点一下放下，两张图的左边就对齐了。",
    match: ["移动图表", "对齐"],
    keywords: ["吸附", "参考线", "拖动", "间距", "chart"],
  },
  {
    id: "chart-collection",
    category: "图表",
    title: "图表集合",
    summary: "把所有图表整理到一张「图表集合」表。",
    detail: "按来源工作表分节，每行放 2 个图表，统一 480×300，无网格线，标题自动编号。再次点击会重建集合，不覆盖源表。",
    match: ["图表集合"],
    keywords: ["整理", "全部图表", "集合"],
  },
  {
    id: "ai-agent",
    category: "设置",
    title: "智能助手（DeepSeek）",
    summary: "用自然语言让 AI 通过工具读写当前工作簿。",
    detail: "顶栏机器人按钮打开右侧侧边栏。首次填入 DeepSeek API Key 后可勾选“记住此设备”：密钥以 AES-GCM 加密保存在本机（网页版：密钥在 IndexedDB、密文在 localStorage；桌面版：加密密钥和密文都保存在应用自己的数据里，不经过系统钥匙串，填一次就一直记住，直到点“清除”），下次打开自动恢复；不勾选则只保存在当前页面内存，关闭即失。AI 通过任务读写当前工作簿：读选区、写值和公式、设置格式、排序、汇总、建图、建表/切换表、删除表和保存等。删除类操作（删除工作表、图表、动画、页面，删除行列，去重后删除）和保存在任何权限模式下都会先确认；审批模式下所有写操作都先确认；自主模式下普通写操作直接执行，可撤销的任务可以在侧栏点撤销。",
    example: "“读取 A1:E20，检查异常值” → “给表头加粗并设置浅灰背景”。设置 → 智能可改模型、权限模式、回答风格和默认操作域；连接状态显示在侧栏顶部。",
    match: ["智能助手"],
    keywords: ["ai", "deepseek", "agent", "自然语言", "操作"],
  },
  {
    id: "ai-companion",
    category: "设置",
    title: "AI 伴随",
    summary: "鼠标停在图表、图片、页面、数据区域、表头或功能按钮上不动时，旁边浮出一排可点的 AI 建议。",
    detail: "鼠标停着不动达到设定时长（默认停留 2 秒，可在立即、2 秒、5 秒或关闭之间改），旁边会出现一条小浮条；鼠标移开就消失，浮条不抢焦点。只是停留不会调用模型、不产生费用；点某个建议才等于替你在侧栏发一条带引用的话，照常走权限确认。建议里的“加入对话”只把引用放进输入框，不发消息；“介绍这个功能”直接显示该功能的帮助文字；同一个对象出现过一次后，一分钟内不再自动弹出；点“不再提示”后，这个对象在本次打开期间不再浮出。对图表、图片、页面、数据区域、表头、功能按钮这六类对象分别生效，可在“设置 → 智能 → AI 伴随”里逐类开关或整体关闭；“把停留位置告诉 AI”开关控制发消息时是否把最近停留位置告诉模型，关掉后浮条照常出现，只是 AI 不知道你在看哪里。",
    match: ["AI 伴随", "伴随"],
    keywords: ["伴随", "浮条", "悬停", "停留", "建议", "companion"],
  },
  {
    id: "ai-web-search",
    category: "设置",
    title: "联网搜索",
    summary: "打开后，AI 可以联网搜索、打开链接再回答，并附上来源。",
    detail: "点聊天输入框上方的「联网」按钮，或在“设置 → 智能 → 联网搜索与阅读链接”里勾选（默认关闭）。打开后遇到新闻、价格、版本这类时效性问题、或你发了链接时，AI 会自己判断要不要搜索；搜索过程显示在回复上方：搜了哪些关键词、带回了哪些来源（可以点开），回答里的引用标出条数。搜索由 DeepSeek 服务端完成，不另收搜索费，只算模型 Token（深度搜索会多花一些）；目前只有 deepseek-flash 支持。网络上的内容可能有误，写进表格后请核对来源和日期。",
    match: ["联网", "联网搜索", "搜索"],
    keywords: ["联网", "搜索", "上网", "新闻", "web search"],
  },
  {
    id: "settings",
    category: "设置",
    title: "设置",
    summary: "控制按钮显示、外观、自动保存、极简模式和悬浮菜单。",
    detail: "「功能显示」按用途分组：文件（新建/打开/保存/另存/导出 CSV/最近打开/撤销/重做）、数据处理、格式栏（总开关加字体字号、加粗斜体下划线、格式刷、字体颜色、填充颜色、水平/垂直对齐、自动换行、合并拆分、边框、清除、数字格式等细分开关，另加行高列宽）、界面与顶栏（智能助手、工作簿结构、技能中心、页面、语音助手麦克风、帮助、极简模式、全屏 Logo、公式栏、自动保存、保存状态、底栏求和/缩放/网格线开关、滚动方向盘、工作表边导航）。细分开关受宿主总开关约束：格式栏总开关关闭时整条隐藏；「工作簿结构 / 技能中心 / 页面」同时受「智能助手按钮」控制。隐藏某个按钮只是不显示它，对应快捷键（如 ⌘S 保存、⌘Z 撤销）仍然可用；「恢复全部默认」会把所有开关恢复为默认显示。外观调整图标大小和主题；通用设置自动保存、极简模式、默认打开和菜单停留时间；快捷键页可查看常用操作。修改即时生效。",
    match: ["设置"],
    keywords: ["偏好", "主题", "图标", "功能开关", "快捷键"],
  },
  {
    id: "help-center",
    category: "设置",
    title: "帮助中心",
    summary: "按索引和关键词查看所有功能说明。",
    detail: "点击顶栏右侧的举手按钮打开。左侧按分类浏览，右侧显示说明、示例和可视化提示；帮助模式开启后，悬停或点击界面按钮会显示说明，并阻止误触执行。",
    match: ["帮助"],
    keywords: ["帮助", "教程", "说明", "索引", "文档"],
  },
  {
    id: "legend",
    category: "图表",
    title: "图表图例",
    summary: "设置图例位置、顺序、边框和显示文本。",
    detail: "上/下/右在图外，左上/右上在图内；右侧图例按可见轴内容收紧。可在标签页修改每个系列图例文本；图例位置用深色块图标选择。",
    keywords: ["图例", "legend", "标签", "内", "外"],
  },
  {
    id: "shortcuts",
    category: "快捷键",
    title: "常用快捷键",
    summary: "保存、打开、填充和取消的键盘操作。",
    detail: "⌘S 保存、⌘O 打开、⌘N 新建、⌘C/⌘V 复制粘贴、⌘X 剪切、⌘Enter 填满选区、⌘D 向下填充、Esc 取消格式刷/帮助模式。",
    shortcut: "⌘S · ⌘O · ⌘N · ⌘Enter · ⌘D · Esc",
    keywords: ["快捷键", "keyboard", "保存", "填充"],
  },
  {
    id: "formula-pivot",
    category: "公式",
    title: "PIVOT：分组透视汇总（实验性）",
    summary: "实验性函数：按一个行字段分组，可再按列字段展开。日常汇总优先用一键汇总。",
    detail: "公式：=PIVOT(data, rowField, colField, valueField, agg, asNumber)。data 必须包含表头；colField 传空字符串表示只按行分组；agg 支持 sum/count/avg/min/max；asNumber 默认 FALSE（不强制数值化），TRUE 时输出数字。公式栏回车会先弹窗确认修正；弹窗里的“保留公式”控制写入公式还是静态结果值。",
    example: '=PIVOT(A1:E1000,"部门","月份","金额","sum",FALSE)',
    keywords: ["PIVOT", "透视", "分组", "汇总", "sum", "groupby", "公式"],
  },
  {
    id: "formula-where",
    category: "公式",
    title: "WHERE：筛选数据（实验性）",
    summary: "实验性函数：按字段条件过滤数据区，返回包含表头的明细表。日常汇总优先用一键汇总。",
    detail: "公式：=WHERE(data, field, operator, value, asNumber)。operator 支持 =、<>、>、>=、<、<=、contains；也可用 3 参数简写等值筛选。asNumber 默认 FALSE，TRUE 时把数值文本转成数字。多个条件可嵌套 WHERE，例如 PIVOT(WHERE(...),...)。公式栏回车会先弹窗确认修正；弹窗里的“保留公式”控制写入公式还是静态结果值。",
    example: '=WHERE(A1:E1000,"状态","=","逾期",FALSE)',
    keywords: ["WHERE", "筛选", "过滤", "条件", "公式"],
  }
];

export const HELP_CATEGORIES: HelpCategory[] = ["开始", "文件", "数据", "格式", "工作表", "图表", "公式", "设置", "快捷键"];

export function helpById(id: string): HelpEntry {
  return HELP_ENTRIES.find((e) => e.id === id) ?? HELP_ENTRIES[0];
}

function normalize(s: string): string {
  return s.replace(/[（(].*?[）)]/g, "").replace(/[：:]/g, "").replace(/\s+/g, "").trim();
}

/** 用按钮原生 title / 文本匹配一条帮助；找不到时生成“按钮说明”兜底。 */
export function helpForElement(title: string, text = "", id?: string): HelpEntry {
  if (id) {
    const byId = HELP_ENTRIES.find((e) => e.id === id);
    if (byId) return byId;
  }
  const raw = (title || text || "界面功能").trim();
  const n = normalize(raw);
  if (n) {
    // 最长命中优先：避免“一键美化表头”被更宽泛的“加粗/格式”条目抢走
    let best: { entry: HelpEntry; len: number } | null = null;
    for (const e of HELP_ENTRIES) {
      for (const m of e.match ?? []) {
        const mm = normalize(m);
        if (mm && (n === mm || n.startsWith(mm) || n.includes(mm))) {
          if (!best || mm.length > best.len) best = { entry: e, len: mm.length };
        }
      }
    }
    if (best) return best.entry;
    const byTitle = HELP_ENTRIES.find((e) => normalize(e.title) === n || n.includes(normalize(e.title)));
    if (byTitle) return byTitle;
  }
  return {
    id: "fallback",
    category: "设置",
    title: raw || "界面功能",
    summary: "这个按钮的详细说明。",
    detail: "这是 SheetPi 的界面功能。将鼠标移到按钮上查看原生提示；帮助模式会显示该控件的用途、注意事项和相关功能。",
    keywords: [raw],
  };
}

/** 帮助中心里的“功能区按钮”对照；没有对应按钮的条目返回 null。 */
export const HELP_BUTTONS: Record<string, { icon?: string; text?: string; label: string }> = {
  new: { icon: "new", label: "新建" },
  open: { icon: "open", label: "打开" },
  save: { icon: "save", label: "保存" },
  "save-as": { icon: "saveAs", label: "另存为" },
  recents: { icon: "clock", label: "最近打开" },
  autosave: { icon: "clock", label: "自动保存" },
  filter: { icon: "filter", label: "筛选" },
  sort: { icon: "asc", label: "排序" },
  text2num: { icon: "tools", label: "文本转数值" },
  summary: { text: "Σ", label: "汇总表" },
  toc: { icon: "toc", label: "目录" },
  find: { icon: "search", label: "查找" },
  "sheet-manager": { icon: "sheets", label: "管理工作表" },
  "date-extract": { icon: "calendar", label: "日期提取" },
  "data-tools": { icon: "tools", label: "数据工具" },
  format: { icon: "minimal", label: "格式栏" },
  paint: { icon: "painter", label: "格式刷" },
  border: { icon: "border", label: "添加 / 清除边框" },
  freeze: { icon: "freeze", label: "冻结" },
  group: { icon: "group", label: "分组" },
  "data-window": { text: "SQL", label: "只读数据窗口" },
  beautify: { icon: "beautify", label: "一键美化表头" },
  merge: { icon: "merge", label: "合并 / 拆分" },
  gridline: { icon: "freeze", label: "网格线" },
  "auto-split": { text: "Σ", label: "拆分为多个汇总表" },
  "native-window": { text: "原生", label: "原生大数据窗口" },
  chart: { icon: "chart", label: "插入图表" },
  "chart-collection": { icon: "chartCollection", label: "图表集合" },
  settings: { icon: "gear", label: "设置" },
  legend: { icon: "chart", label: "图表图例" },
  intro: { text: "?", label: "快速开始" },
  "workbook-tabs": { icon: "sheets", label: "工作簿标签" },
  "help-center": { icon: "hand", label: "帮助中心" },
  shortcuts: { text: "⌘", label: "常用快捷键" },
  "formula-pivot": { text: "fx", label: "PIVOT 公式" },
  "formula-where": { text: "fx", label: "WHERE 公式" },
  "ai-agent": { text: "智能", label: "智能助手" },
};

export function helpButton(id: string): { icon?: string; text?: string; label: string } | null {
  return HELP_BUTTONS[id] ?? null;
}

const HELP_VISUALS: Record<string, string> = {
  summary: "pivot",
  chart: "chart",
  "chart-collection": "chart",
  "data-window": "sql",
  "native-window": "native",
  format: "format",
  beautify: "format",
  merge: "merge",
  gridline: "grid",
  "auto-split": "split",
  shortcuts: "keys",
  filter: "table",
  sort: "table",
  paint: "format",
};

export function helpVisual(id: string): string | null {
  return HELP_VISUALS[id] ?? null;
}
