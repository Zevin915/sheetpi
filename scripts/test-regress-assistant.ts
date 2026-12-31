// 回归：智能侧栏的纯逻辑与关键实现约束（审计报告 1.6 / 1.7 / 1.8 / 2.8 / 2.13 / 2.14 / 3.22 / 语音 5.1–5.6）
//
// 说明：AgentSidebar.tsx 会（经 aiManual → commands → meta → univer）加载 Univer 的样式与 DOM 依赖，
//      不能在 Node 里直接 import。纯逻辑放在轻量模块里直接调用；侧栏/配置/手册的具体写法用源码断言把关。
// 运行：pnpm tsx scripts/test-regress-assistant.ts
import { setLangPref } from "../src/i18n";
import { readFileSync } from "node:fs";
import { classifyVoiceConfirm } from "../src/agent";
import { AGENT_DESTRUCTIVE, isAgentToolName } from "../src/agent";
import { taskRisk, taskUndoable, taskCatalog } from "../src/tasks";
import { resolvePage } from "../src/pages";
import { DEEPSEEK_SERVER_TOOLS, modelSupportsWebSearch, summarizeServerTools, withCitations, withServerTools, type ServerToolEvent } from "../src/webSearch";
import { inferResizeTarget } from "../src/cellRef";
import { CHART_UPDATE_KEYS } from "../src/chartGeometry";
import { findLayoutIssues, rowSpans, wrappedLines, lineHeight, type LayoutCellInfo } from "../src/features/layoutCheck";

// 本套件断言的是中文任务目录 / 中文提示词。Node 的 navigator.language 是 en-US，
// 不显式指定语言就会拿到英文。这里固定中文。
setLangPref("zh-CN");

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
// 中文语言包：双语改造后，用户可见文案都在这里（源码里只剩键）
const zhPack = src("../src/i18n/zh-CN.ts");

function testTaskRisk() {
  assert(taskRisk("delete-sheet") === "danger", "任务风险：delete-sheet = danger");
  assert(taskRisk("save") === "danger", "任务风险：save = danger");
  assert(taskRisk("find") === "read", "任务风险：find = read");
  assert(taskRisk("formula-evaluate") === "read", "任务风险：formula-evaluate = read");

  assert(taskRisk("dedup") === "write", "任务风险：dedup 默认（只标记）= write");
  assert(taskRisk("dedup", { remove: true }) === "danger", "任务风险：dedup remove=true = danger");
  assert(taskRisk("dedup", { remove: "true" }) === "write", "任务风险：dedup remove 只认严格 true，字符串 \"true\" 不按删除处理");
  assert(taskRisk("dedup", { remove: false }) === "write", "任务风险：dedup remove=false = write");

  assert(taskRisk("rows-cols", { action: "delete-rows" }) === "danger", "任务风险：rows-cols delete-rows = danger");
  assert(taskRisk("rows-cols", { action: "delete-cols" }) === "danger", "任务风险：rows-cols delete-cols = danger");
  assert(taskRisk("rows-cols", { action: "insert-rows" }) === "write", "任务风险：rows-cols insert-rows = write");
  assert(taskRisk("rows-cols", { action: "hide-cols" }) === "write", "任务风险：rows-cols hide-cols = write");

  assert(taskRisk("no-such-task") === "write", "任务风险：未知任务保守按 write");
  assert(taskRisk("clear-range") === "danger", "任务风险：clear-range = danger");
  // round 9（re-pass #3a）：模型曾自行取消保护来完成任务——unprotect 必须 danger（自主模式也每次确认）
  assert(taskRisk("sheet-unprotect") === "danger", "任务风险：sheet-unprotect = danger（不得自行取消保护，每次确认）");
  const cat = taskCatalog();
  assert(cat.includes("dedup（标记/删除重复·write；remove=true 时 danger）"), "任务目录：dedup 标出 remove=true 时 danger");
  assert(cat.includes("rows-cols（行列操作·write；delete-rows/delete-cols 时 danger）"), "任务目录：rows-cols 标出 delete 时 danger");
}

function testUndoable() {
  assert(taskUndoable("format-style", { range: "A1:B10" }), "可撤销：format-style A1:B10");
  assert(taskUndoable("format-style", { range: "A1:B1000" }), "可撤销：format-style A1:B1000（2000 格）");
  assert(!taskUndoable("format-style", { range: "A1:B1001" }), "不可撤销：format-style 超过 2000 格");
  assert(!taskUndoable("format-style", {}), "不可撤销：format-style 没给区域（由选区决定，不承诺）");
  assert(!taskUndoable("delete-sheet"), "不可撤销：delete-sheet");
  assert(!taskUndoable("dedup", { remove: true }), "不可撤销：dedup remove=true 没给区域（由选区决定，不承诺）");
  assert(taskUndoable("dedup", { remove: true, range: "Sheet1!A1:B6" }), "可撤销：dedup remove=true，1000 行以内");
  assert(!taskUndoable("dedup", { remove: true, range: "A1:B1002" }), "不可撤销：dedup remove=true 超过 1000 行");
  assert(!taskUndoable("dedup", { range: "A1:B6" }), "不可撤销：dedup 只标记不删除（执行层不返回 undoable）");
  assert(taskUndoable("rows-cols", { action: "delete-rows", index: 2, count: 2 }), "可撤销：rows-cols delete-rows");
  assert(taskUndoable("rows-cols", { action: "delete-cols", range: "C:D" }), "可撤销：rows-cols delete-cols");
  assert(!taskUndoable("rows-cols", { action: "insert-rows", index: 2, count: 2 }), "不可撤销：rows-cols insert-rows");
  assert(taskUndoable("format-paint", { source: "A1", target: "A2:C10" }), "可撤销：format-paint");
  assert(taskUndoable("clear-range") === true, "可撤销：clear-range");
  assert(taskUndoable("pivot-create") === true, "可撤销：pivot-create（建表 + 写静态区在同一个撤销批次）");
  assert(!taskUndoable("beautify"), "不可撤销：beautify（走自己的“再点还原”，不是工具撤销）");
}

function testToolWhitelist() {
  for (const name of ["task", "get_context", "describe_sheet", "ask_user", "skill_op", "screenshot", "capture_page", "read_page_image"]) {
    assert(isAgentToolName(name), `白名单：${name} 允许执行`);
  }
  for (const name of ["delete_sheet", "save", "format_range", "write_range", "clear_range", "sort_range", "create_summary", "read_range"]) {
    assert(!isAgentToolName(name), `白名单：旧工具名 ${name} 不允许执行`);
  }
  for (const name of ["delete_sheet", "save", "format_range", "write_range", "clear_range", "sort_range", "create_summary"]) {
    assert(AGENT_DESTRUCTIVE.has(name), `危险名单：${name} 标为危险`);
  }
}

function testVoiceConfirm() {
  const confirms = ["确认", "确定", "执行", "同意", "可以", "好的", "好", "是的", "继续", "开始", "没问题", "干吧", "确认执行", "好的，执行吧", "确定吧"];
  for (const t of confirms) assert(classifyVoiceConfirm(t) === "confirm", `语音确认：${t} → confirm`);
  const cancels = ["不确定", "不可以", "不好", "好像不对", "再想想，不好说", "不要", "别执行", "取消", "拒绝", "停止", "算了", "不行", "不太好", "等等"];
  for (const t of cancels) assert(classifyVoiceConfirm(t) === "cancel", `语音取消：${t} → cancel`);
  const unclear = ["", "什么", "这个多少", "好的吗", "帮我看看"];
  for (const t of unclear) assert(classifyVoiceConfirm(t) === "unclear", `语音无法判断：${JSON.stringify(t)} → unclear`);
}

function testSidebarSource() {
  const s = src("../src/AgentSidebar.tsx");
  // 1.7 执行层白名单
  assert(s.includes("if (!isAgentToolName(name))"), "侧栏：执行层拒绝清单外的工具名");
  assert(s.includes("AGENT_DESTRUCTIVE.has(name)"), "侧栏：AGENT_DESTRUCTIVE 用于旧工具名的危险判定");
  assert(s.includes("taskRisk(String(args?.task ?? \"\"), args?.params ?? {})"), "侧栏：任务风险带上参数判定");
  assert(s.includes("taskConfirmNote(String(args?.task ?? \"\"), args?.params)"), "侧栏：确认卡附注统一走 taskConfirmNote（merge + 区域批量操作）");
  assert(s.includes("taskUndoable(String(pending.args?.task") && s.includes("sb.undoableHint") && zhPack.includes("执行后可撤销"), "确认框：只有可撤销任务才显示“执行后可撤销”");
  // 1.8 catalog
  assert(s.includes("catalog?: AgentCatalog;"), "侧栏：catalog 是可选的 AgentCatalog");
  assert(s.includes("sheets: string[]") && s.includes("workbooks: string[]") && s.includes("charts: string[]") && s.includes("pages: string[]"), "侧栏：catalog 字段与约定一致");
  assert(s.includes("nameSources(catalog, ctx?.sheetName)") && s.includes("nameSources(catalog, activeSheet)"), "侧栏：补全与引用解析优先用 catalog，缺省才退回调试钩子");
  // 2.13 整句锚定
  assert(s.includes("re: /^美化(表头|标题)[。！!]?$/"), "快速指令：美化表头整句锚定");
  assert(!s.includes("re: /美化(表头|标题)/"), "快速指令：不再有未锚定的美化规则");
  // 2.14 设置项
  assert(s.includes("props.showToolCalls ?? storedPrefs?.showToolCalls") && s.includes("if (!showToolCalls)"), "设置：showToolCalls 关闭时折叠工具消息");
  assert(s.includes("if (keepHistory) {") && s.includes("if (!keepHistory || !convId"), "设置：keepHistory 关闭时不恢复、不持久化对话");
  assert(s.includes("recent = pickConversationForDoc(list as any, docId) as StoredConversation | undefined"), "会话恢复只认当前文档自己的会话（Y2 按 docId 真归位）");
  assert(/} else \{\s*recent = list\.find\(\(c\) => !c\.archived\);/.test(s), "引擎给不出 docId 才退回旧行为（最近未归档）");
  assert(s.includes("const switchDocConvRef = useRef<(docId: string) => Promise<void>>"), "文档切换时换到该文档名下的会话（Y2）");
  assert(s.includes("if (busyRef.current || confirmRef.current || askRef.current) return;"), "管线忙/卡挂着时切换顺延到下一个 tick（不与进行中的一轮互踩）");
  assert(s.includes("docId: convDocRef.current || activeDocId() || undefined"), "保存时盖的是会话绑定的文档章（不是存盘时刻的活动文档）");
  assert(s.includes("读表=只读元数据/选区"), "设置：allowWholeSheet 关闭时在环境说明里写明限制");
  // 语音 5.1–5.6
  assert(!s.includes("const noRe") && !s.includes("const yesRe"), "语音：旧的宽松确认词正则已移除");
  assert(s.includes("const verdict = classifyVoiceConfirm(t)"), "语音：确认判定走纯函数");
  assert(s.includes("beepCtxRef.current") && s.includes("beepCtxRef.current?.close?.()"), "语音：提示音复用 AudioContext 并在卸载时关闭");
  assert(!s.includes("const ctx = new Ctx();"), "语音：提示音不再每次新建 AudioContext");
  assert(!s.includes("proc.connect(ctx.destination)") && s.includes("sink.gain.value = 0"), "语音：录音节点不再直接连扬声器（零增益输出）");
  assert(s.includes("export const MAX_RECORD_MS = 120_000") && s.includes("recTimerRef.current = window.setTimeout"), "语音：录音 120 秒上限并自动停止");
}

function testManualSource() {
  const m = src("../src/aiManual.ts");
  assert(m.includes("工具循环 ≤${toolRounds} 轮"), "手册：工具循环跟设置（不再写死 12 轮）");
  assert(!m.includes("≤12 轮"), "手册：不再写 ≤12 轮");
  assert(m.includes("数字列号（按 1 基，1 = 第一列）"), "手册：数字列号按 1 基表述");
  assert(!m.includes("0 基列号"), "手册：不再声称 0 基列号可用");
  for (const oldName of ["create_summary", "format_range", "sort_range", "evaluate_formula", "read_range", "list_formulas"]) {
    assert(!m.includes(oldName), `手册：不再出现旧工具名 ${oldName}`);
  }
  assert(m.includes("task(formula-evaluate)"), "手册：公式验证指向 task(formula-evaluate)");
  assert(m.includes("审批=写前确认"), "手册：确认说明与权限模式一致");
  assert(m.includes("最多 screenshot 1 次"), "手册：自查要求收紧（样式类截图最多一次）");
}

function testOtherSources() {
  const page = src("../src/PageOverlay.tsx");
  // 页面 iframe（JSX 上的 sandbox 属性）必须恰好是 allow-scripts：不能有同源权限，否则页面脚本能读写主应用。
  // 整页截图用的隐藏框架是另一回事：它需要同源权限让主应用读取布局，但绝对不能启用脚本。
  const jsxSandboxes = [...page.matchAll(/^[ \t]*sandbox="([^"]*)"[ \t]*$/gm)].map((m) => m[1]);
  const setSandboxes = [...page.matchAll(/setAttribute\("sandbox",\s*"([^"]*)"\)/g)].map((m) => m[1]);
  assert(jsxSandboxes.length === 1 && jsxSandboxes[0] === "allow-scripts", "页面沙箱：页面 iframe 只保留 allow-scripts（不能有同源权限）");
  assert(setSandboxes.length >= 1 && setSandboxes.every((v) => !v.includes("allow-scripts")), "截图用的隐藏框架：有同源权限但不得启用脚本");
  assert(page.includes("e.source !== frameWin"), "页面通信：只接受当前页面 iframe 的消息");

  const cap = JSON.parse(src("../src-tauri/capabilities/default.json"));
  const perms = cap.permissions as any[];
  const flat = JSON.stringify(perms);
  assert(!flat.includes('"path": "**"'), "桌面权限：不再放开整个磁盘");
  // 保存临时文件由应用自己生成（sparse.rs 的 `${output}.sheetpi.tmp`），扩展名恒为小写，不需要大小写通配
  assert(flat.includes("**/*.[xX][lL][sS][xX]") && flat.includes("**/*.[cC][sS][vV]") && flat.includes("**/*.sheetpi.tmp"), "桌面权限：文件范围收窄到表格文件与保存临时文件（表格扩展名大小写都覆盖）");
  assert(perms.includes("dialog:allow-open") && perms.includes("dialog:allow-save"), "桌面权限：只保留用到的打开/保存对话框");
  assert(!perms.includes("dialog:default"), "桌面权限：不再整包启用 dialog");

  const tauri = JSON.parse(src("../src-tauri/tauri.conf.json"));
  assert(typeof tauri.app.security.csp === "string" && tauri.app.security.csp.includes("default-src 'self'"), "桌面配置：补充了内容安全策略");

  const ai = src("../src/AiSettings.tsx");
  // 双语改造后这些文案在中文语言包里（AiSettings 里只剩键）
  assert(zhPack.includes("IndexedDB") && !zhPack.includes("不存单元格内容"), "设置页：隐私说明与 IndexedDB 事实一致");
  assert(zhPack.includes("关闭此项后不保存、也不恢复上次对话"), "设置页：keepHistory 说明与实现一致");
}

/**
 * 行高 / 列宽工具与版面自检（2026-11-26 用户实测暴露的两个问题）：
 *  - 模型写 range=17:17 想调第 17 行，工具没说就默认按列，结果把列宽改了还回“成功”；
 *  - AI 先把行设成固定高度、再写入长文本，文字被裁，没有任何一步发现。
 */
function testResizeAndLayout() {
  // 该改行还是该改列
  assert(inferResizeTarget("17:17") === "row", "行高列宽：纯数字写法 17:17 是行");
  assert(inferResizeTarget("3") === "row", "行高列宽：单个数字是行");
  assert(inferResizeTarget("49:200") === "row", "行高列宽：49:200 是行");
  assert(inferResizeTarget("A:AN") === "col", "行高列宽：纯字母写法是列");
  assert(inferResizeTarget("C") === "col", "行高列宽：单个字母是列");
  assert(inferResizeTarget("17:17", "col") === "col", "行高列宽：明说了按明说的（列）");
  assert(inferResizeTarget("A:AN", "row") === "row", "行高列宽：明说了按明说的（行）");
  assert(inferResizeTarget("17:17", "height") === "row" && inferResizeTarget("17:17", "Width") === "col", "行高列宽：接受 height / width 这类同义写法");
  assert(inferResizeTarget("17:17", "banana") === null, "行高列宽：不认识的 target 不当成没传（免得悄悄改错对象）");
  assert(inferResizeTarget("A5:C5") === null, "行高列宽：A1 写法两种都说得通 → 要求说清楚");
  assert(inferResizeTarget("all") === null, "行高列宽：all 判断不了");
  assert(inferResizeTarget("") === null, "行高列宽：什么都没给");

  // 版面估算。量宽函数换成“每个字符 10 像素”，方便手算
  const m = (t: string) => t.length * 10;
  const c = (text: string, wrap = false, size = 11, bold = false): LayoutCellInfo => ({ text, wrap, size, bold });
  const base = { r0: 37, c0: 1, colWidths: [88] as number[], rowHeights: [24] as number[] };
  assert(lineHeight(11) === 18, "版面自检：11 号字一行 18 像素（与引擎的自动行高一致）");
  assert(wrappedLines("abcdefghij", 11, false, 80, m) === 2, "版面自检：100 像素的文字在 80 像素宽里折成 2 行");
  assert(wrappedLines("a\nb", 11, false, 80, m) === 2, "版面自检：显式换行符各算一行");

  let issues = findLayoutIssues({ ...base, cells: [[c("abcdefghij", true)]] }, m);
  assert(issues.length === 1 && issues[0].kind === "row" && issues[0].row === 37 && issues[0].cell === "B38", "版面自检：开了换行、行高只够 1 行 → 报“行被裁”");
  assert(issues[0].kind === "row" && issues[0].height === 24 && issues[0].needed === 40 && issues[0].lines === 2, "版面自检：带上现有行高、需要的高度和行数");
  assert(findLayoutIssues({ ...base, rowHeights: [40], cells: [[c("abcdefghij", true)]] }, m).length === 0, "版面自检：行高够就不报");
  assert(findLayoutIssues({ ...base, rowHeights: [0], cells: [[c("abcdefghij", true)]] }, m).length === 0, "版面自检：隐藏行不报");
  assert(findLayoutIssues({ ...base, colWidths: [0], cells: [[c("abcdefghij", true)]] }, m).length === 0, "版面自检：隐藏列不报");

  issues = findLayoutIssues({ ...base, colWidths: [88, 88], cells: [[c("abcdefghijk"), c("x")]] }, m);
  assert(issues.length === 1 && issues[0].kind === "col" && issues[0].col === 1 && issues[0].cell === "B38" && issues[0].needed === 118, "版面自检：不换行、文字比格子宽、右边有内容 → 报“列被截”");
  assert(findLayoutIssues({ ...base, colWidths: [88, 88], cells: [[c("abcdefghijk"), null]] }, m).length === 0, "版面自检：右边是空的，文字溢出去也看得见 → 不报");
  assert(findLayoutIssues({ ...base, colWidths: [88, 88], cells: [[c("abcdefgh"), c("x")]] }, m).length === 0, "版面自检：文字放得下（80 像素 < 84）→ 不报");

  issues = findLayoutIssues({ ...base, colWidths: [88, 88], cells: [[c("abcdefghijklmnopqrst", true), c("x")]], merges: [{ row: 0, col: 0, rows: 1, cols: 2 }] }, m);
  assert(issues.length === 1 && issues[0].kind === "row" && issues[0].cell === "B38" && issues[0].lines === 2, "版面自检：合并单元格按合并后的总宽度算，只看左上角那格");

  assert(JSON.stringify(rowSpans([38, 39, 45])) === JSON.stringify(["38:39", "45:45"]) && rowSpans([]).length === 0, "版面自检：行号合并成紧凑区间，直接给 resize 用");

  // 任务目录与执行层：layout-check 是只读；行高工具不再“没说就按列”
  assert(taskRisk("layout-check") === "read", "任务风险：layout-check 是只读");
  assert(taskRisk("read-range") === "read", "任务风险：read-range 是只读");
  assert(taskCatalog().includes("read-range（读取区域·read）"), "任务目录：有 read-range");
  assert(taskCatalog().includes("startRow / startCol 时注意是从 0 开始") && taskCatalog().includes("返回值里的 range 是实际写入的区域"), "任务目录：write-range 说清起点是 0 基、并回实际写入区域");
  assert(taskCatalog().includes("layout-check（版面自检·read）"), "任务目录：有 layout-check");

// ---- 页面操作补齐（2026-12-24）：page-open 支持 index / page-close / pages-panel / page-export ----
assert(taskCatalog().includes("page-open（打开页面·read）") && taskCatalog().includes("打开第 2 个页面"), "任务目录：page-open 支持 index（打开第 2 个页面）");
assert(taskCatalog().includes("page-close（返回表格·read）") && taskCatalog().includes("例：返回表格"), "任务目录：page-close（返回表格/关闭页面）");
assert(taskCatalog().includes("pages-panel（打开页面画廊·read）") && taskCatalog().includes("打开画廊"), "任务目录：pages-panel（打开页面画廊）");
assert(taskCatalog().includes("page-export（保存页面·write）") && taskCatalog().includes("把页面保存到桌面"), "任务目录：page-export（保存页面/下载页面）");
{
  const list = [
    { id: "p1", title: "太阳系" },
    { id: "p2", title: "火星轨道" },
  ];
  assert(resolvePage(list, "p2")?.title === "火星轨道", "页面目标解析：id 命中");
  assert(resolvePage(list, undefined, 1)?.id === "p1" && resolvePage(list, undefined, 2)?.id === "p2", "页面目标解析：index 1 起按顺序");
  assert(resolvePage(list, "不存在", 2)?.id === "p2", "页面目标解析：id 不命中回落 index");
  assert(resolvePage(list, undefined, 9) === null && resolvePage(list) === null, "页面目标解析：越界/都缺 → null");
}
  const runner = src("../src/agent/toolRunner.ts");
  assert(!runner.includes('const target = args.target === "row" ? "row" : "col";'), "行高列宽：不再默认按列");
  assert(runner.includes("inferResizeTarget(rangeText, args.target)"), "行高列宽：按写法判断行 / 列");
  assert(runner.includes('"sheet.command.set-row-is-auto-height"'), "行高列宽：auto 用引擎的自适应行高");
  assert(runner.includes("written: values.length * values[0].length") && runner.includes("range: written,"), "写入：返回实际写入的区域");
  assert(runner.includes("rectWithinSelection(box") && !runner.includes("selectionMoved: true"), "读取：读取整表关闭时越界直接报错，不移动选区");
  const manual = src("../src/aiManual.ts");
  assert(manual.includes("十一、交付前自检"), "手册：有交付前自检一节");
  assert(manual.includes("截不到不等于没建成"), "手册：告诉模型视口截图里没有图 ≠ 图不存在");
  assert(manual.includes("不要拿 task(formula-evaluate) 拼公式去读单元格"), "手册：读格子用 read-range，不拿公式去凑");
  assert(manual.includes("startRow / startCol 时是从 0 开始"), "手册：写入选清起点是 0 基");
}

/**
 * 联网搜索（DeepSeek 服务端工具）：声明、流式事件整理、历史回传。样本取自真实接口录下来的结构（2026-11-26）。
 * agent.ts 会加载引擎依赖，不能在这里导入，流式解析用源码断言把关；纯逻辑在 webSearch.ts 里直接调用。
 */
function testWebSearch() {
  assert(JSON.stringify(DEEPSEEK_SERVER_TOOLS) === JSON.stringify([{ type: "deepseek_web_search" }, { type: "deepseek_read_url" }]), "联网：声明两项服务端工具");
  assert(modelSupportsWebSearch("deepseek-flash") && !modelSupportsWebSearch("deepseek-v4-pro") && !modelSupportsWebSearch(""), "联网：只有 deepseek-flash 声明（别的模型不声明，免得整条请求被拒）");

  const src1 = { type: "url", url: "https://a.com/1", title: "新闻一", snippet: "摘要", site_name: "A 站", published_at: "2026-11-12T00:00:00+00:00" };
  const src2 = { type: "url", url: "https://b.com/2", title: "新闻二", site_name: "B 站" };
  const calls = [
    { index: 0, reasoning_content: "", calls: [{ index: 0, id: "s0", type: "deepseek_web_search", kind: "deep_search", action: { type: "search", queries: ["AI 新闻", "AI news", "AI 新闻"] }, status: "completed", sources: [src1, src2, { url: "javascript:alert(1)", title: "坏协议" }, { url: "https://a.com/1", title: "重复的" }] }] },
    { index: 1, reasoning_content: "", calls: [{ index: 0, id: "s1", type: "deepseek_web_search", kind: "deep_search", action: { type: "open_page", url: "https://a.com/1" }, status: "completed", page: { url: "https://a.com/1", title: "新闻一", published_at: null } }] },
  ];
  let sum = summarizeServerTools(calls);
  assert(JSON.stringify(sum.queries) === JSON.stringify(["AI 新闻", "AI news"]), "联网：关键词按出现顺序去重");
  assert(sum.sources.length === 2 && sum.sources[0].site === "A 站" && sum.sources[1].url === "https://b.com/2", "联网：来源按网址去重，只留 http(s)");
  assert(sum.searches === 1 && sum.opens === 1 && sum.pages.length === 1 && sum.pages[0].url === "https://a.com/1", "联网：搜索次数、打开的网页");
  sum = withCitations(sum, [{ type: "url_citation", url_citation: { url: "https://a.com/1" } }, { type: "url_citation" }]);
  assert(sum.citations === 2, "联网：引用条数");

  // 流式进行中只有事件：“开始”带关键词，“完成”带来源，按调用 id 合成一条
  const events: ServerToolEvent[] = [
    { type: "step_reasoning_done", step: 0 },
    { type: "call_started", step: 0, call: { index: 0, id: "x1", type: "deepseek_web_search", action: { type: "search", queries: ["最新模型"] } } },
    { type: "call_completed", step: 0, call: { index: 0, id: "x1", status: "completed", sources: [src1] } },
  ];
  sum = summarizeServerTools(undefined, events);
  assert(sum.searches === 1 && sum.queries[0] === "最新模型" && sum.sources.length === 1, "联网：只有事件时也能整理出关键词和来源");
  assert(summarizeServerTools(null, []).searches === 0 && summarizeServerTools(undefined, []).searches === 0, "联网：没有记录、没有事件就没有搜索");
  assert(summarizeServerTools([], events).searches === 1, "联网：记录是空数组时按流式事件算（界面上看到过搜索过程）");

  const plain = { role: "assistant" as const, content: "好的" };
  assert(withServerTools(plain, {}) === plain, "联网：没有搜索记录时不往历史里加字段");
  const kept = withServerTools(plain, { server_tool_calls: calls, annotations: [{}] });
  assert(kept.server_tool_calls === calls && Array.isArray(kept.annotations) && kept.annotations.length === 1, "联网：搜索记录和引用跟着回复进历史");

  // aiManual 会加载引擎依赖，不能在这里导入：按源码断言（开关两种状态各有一句说明，默认关闭）
  const manualSrc = src("../src/aiManual.ts");
  assert(manualSrc.includes("webSearch: boolean | \"client\" = false") && manualSrc.includes("联网：${webSearch === true"), "手册：联网按三态说明（off / server / client，I7）");
  assert(manualSrc.includes("已开启（DeepSeek 服务端工具）。遇到时效性信息") && manualSrc.includes("不要说“连不上网”"), "手册：开着时告诉模型可以直接搜");
  assert(manualSrc.includes("已开启（应用内置搜索 web_search / read_url，桌面版可用）"), "手册：client 模式告诉模型用应用内置搜索（I7）");
  assert(manualSrc.includes("未开启，你拿不到实时信息") && manualSrc.includes("不要凭记忆编造"), "手册：关着时告诉模型拿不到实时信息、不要编造");

  const agent = src("../src/agent.ts"), sidebar = src("../src/AgentSidebar.tsx"), prefs = src("../src/aiPrefs.ts");
  // B1：R2 工具必须在 AGENT_TOOLS 里声明（否则白名单 gate 全拒）
  assert(agent.includes(`name: "conversation_settings"`) && agent.includes(`name: "feature_toggles"`), "B1：conversation_settings / feature_toggles 已声明");
  assert(sidebar.includes(`name === "conversation_settings"`) && sidebar.includes(`name === "feature_toggles"`) && sidebar.includes(`name === "conversation_settings" || name === "feature_toggles"`), "B1：isWriteCall 放行（问答模式可用）");
  assert(agent.includes("choice?.server_tool_event") && agent.includes("delta.server_tool_calls") && agent.includes("delta.annotations"), "联网：流式解析搜索事件、完整记录和引用");
  assert(agent.includes('...(opts.webSearch && kind === "deepseek" ? DEEPSEEK_SERVER_TOOLS : [])'), "联网：开关打开时才声明服务端工具（仅 deepseek，kind 门控）");
  assert((sidebar.match(/withServerTools\(\{ role: "assistant" as const/g) ?? []).length === 2, "联网：两条进入历史的回复（带工具调用的、最终回答）都带上搜索记录");
  assert(sidebar.includes("maxToolRounds, webMode === \"server\" ? true : webMode === \"client\""), "联网：手册按 webMode 三态说明（I7）");
  const runner = src("../src/features/taskRunner.ts"), appSrc = src("../src/App.tsx");
  assert(runner.includes("resolvePage(pagesRef.current[activeKey]") && runner.includes('case "page-close"') && runner.includes('case "pages-panel"') && runner.includes('case "page-export"'), "页面操作：taskRunner 有 page-open(index)/page-close/pages-panel/page-export");
  assert(runner.includes("setShowPages: (v: boolean) => void") && runner.includes("exportPage: (page: PageDoc) => Promise<{ name: string } | null>"), "TaskRunnerCtx 带画廊开关与页面导出回调");
  assert(appSrc.includes("exportPageForAI") && appSrc.includes("exportHtmlFile(page.html"), "App 侧：页面导出走系统保存对话框（files.exportHtmlFile）");
  // I5（第二轮）：closeWorkbookForAI 单一 gate——不再调 askCloseGate（closeDoc 自带三选），回执按 closeDoc 后状态
  assert(appSrc.includes("await guarded(closeDoc(key));") && appSrc.includes("const stillThere = docsRef.current.some((d) => d.key === key);"), "I5：close-workbook 用 closeDoc 的 gate（45s 超时兜底），回执按关闭后状态判断");
  // 第三轮（cc49c7ba 复审）：单处替换注入新鲜命中（搜索面板残留列表不再决定替换目标）
  assert(appSrc.includes("await replaceOneWith({ ...countingCtx, searchResults: replaceable, searchPos: 0 })"), "单处替换：把刚收集的新鲜命中注入 ctx（round 10：只注入可写表的命中，searchResults/searchPos:0），面板残留列表不决定替换目标");
  // 第三轮：sheet-fallback 标注进所有分支（选区不可读 + 有命中时也标注，不再只在无命中分支）
  // round 7：notes 合并（capNote 永不覆盖 fallback note）+ 选区读取改应用统一姿势；
  // round 8 nit a：多段选区只处理第一段时回执如实标注
  assert(appSrc.includes("activeSelectionInfo()") && appSrc.includes("if (params.scope === \"selection\" && !selBounds) notes.push(tr(\"search.selectionFallback\"))") && appSrc.includes("notes.join(\" \")") && appSrc.includes("notes.push(tr(\"search.selectionMultiRangeNote\"))"), "sheet-fallback 标注：选区不可读按整表执行如实标注；notes 合并（capNote 不覆盖 fallback）；选区读取走 activeSelectionInfo（getActiveRangeList/getActiveRange）；多段选区只处理第一段时如实标注");
  // round 8 nit b：禁止直取选区的死模式回潮（该版本 FSelection 无 getRange；旧写法恒 undefined → 永远按整表）
  assert(!appSrc.includes(".getSelection().getRange") && !appSrc.includes(".getSelection?.()?.getRange?.()") && !appSrc.includes(".getRows?.() ?? 0"), "选区读取：getSelection 上直调 getRange/getRows 的死模式不得回潮（1.4.0 无这些方法，恒 undefined）");
  assert(!(appSrc.split("closeWorkbookForAI = useCallback")[1] ?? "").includes("askCloseGate"), "I5：closeWorkbookForAI 内无预弹 askCloseGate（双 gate 消除）");
  assert(appSrc.includes('setShowPages, pagesRef') || appSrc.includes("setShowPages,"), "App 把画廊开关接进 taskCtx");
  assert(sidebar.includes("webSearchMode(webSearch, provider.kind, model)") && sidebar.includes("props.onWebSearchChange(next)"), "联网：按钮开关；可用性走 webSearchMode 纯函数（不支持的模型不声明服务端工具、走应用内置搜索）");
  // 曾经用“本地覆盖值”记住按钮状态：点过一次之后就一直压过设置页的值，设置页勾选后按钮不跟着变
  assert(!sidebar.includes("webOverride") && sidebar.includes("props.onWebSearchChange ? !!props.webSearch"), "联网：开关以 App 传来的偏好为准，设置页的改动会同步");
  assert(prefs.includes("prefs.webSearch = prefs.webSearch === true;") && zhPack.includes("联网搜索与阅读链接"), "联网：旧存档按关闭处理；设置页有开关");
}

/**
 * 图表三件事（2026-11-26 用户实测）：第二张图压在第一张上、拖动不会自动对齐、助手改图只会删除重建；外加截图时按需缩放。
 * 摆放 / 吸附的纯逻辑在 scripts/test-chart-wizards.ts 里测，这里查“几处用的是同一套”和任务 / 工具的写法。
 */
function testChartTools() {
  const cat = taskCatalog();
  assert(taskRisk("chart-update") === "write" && cat.includes("chart-update（更新图表·write）"), "图表：有原地更新的任务 chart-update（write）");
  assert(cat.includes("改图表一律先用它") && cat.includes("没给的项沿用原图的设置"), "图表：目录里写明改图先用 chart-update、没给的沿用原图");
  assert(taskRisk("chart-delete") === "danger" && cat.includes("要修改图表用 chart-update，不要删除重建"), "图表：chart-delete 仍是 danger，并指明不要删除重建");

  // 渲染图层和摆放避让必须用同一个函数算大小（以前各算一套，导入的图被新图压住）
  const layout = src("../src/chartLayout.ts"), overlay = src("../src/ChartOverlay.tsx"), wizard = src("../src/features/chartWizard.ts");
  assert(layout.includes("export const CHART_GAP_PX = 24;"), "图表：挨着放时的间距是 24 像素（摆放和吸附共用）");
  assert(overlay.includes('from "./chartLayout"') && overlay.includes("return chartRect(chart.anchor, sizeOfSheet(sheet));"), "图表：渲染按 chartLayout.chartRect 算大小");
  assert(wizard.includes('from "../chartLayout"') && wizard.includes(".map((a: any) => chartRect(") && wizard.includes("const spot = findFreeSpot({"), "图表：摆放避让用同一个 chartRect 算已有图表，用 findFreeSpot 找位置");
  assert(overlay.includes("snapRect(rect, peersRef.current, SNAP_PX, gridLinesRef.current(rect.left, rect.top))"), "图表：拖动时按别的图表和网格线吸附");
  assert(overlay.includes("offX: Math.max(0, Math.round(x - accX)), offY: Math.max(0, Math.round(y - accY))") && (src("../src/charts.ts").match(/off[XY]\?: number;/g) ?? []).length === 2, "图表：放下时记下格子里的偏移，锚点模型里有这两个字段");

  const app = src("../src/App.tsx");
  assert(app.includes("const updated = aiUpdateChartWith(chartWizardCtx, params);") && wizard.includes("export function aiUpdateChartWith("), "图表：助手改图走原地更新，不经过删除 + 新建");
  assert(runnerSrc().includes("case \"chart-update\": return aiUpdateChart(p);"), "图表：任务执行层接了 chart-update");

  // 截图缩放：比例由模型定（可以放大），只影响这一次，截完恢复
  const runner = src("../src/agent/toolRunner.ts"), agent = src("../src/agent.ts");
  assert(src("../src/features/taskRunner.ts").includes('zoom: p.zoom'), "截图：任务参数 zoom 传到截图工具");
  assert(agent.includes('anyOf: [{ type: "number" }, { type: "string", enum: ["fit"] }]'), "截图：zoom 收比例数字或 fit，不限方向");
  assert(!agent.includes("最小不低于") && !src("../src/tasks.ts").includes("不低于"), "截图：没有“只能缩小 / 不低于多少”的死规矩");
  assert(runner.includes("const zoom = await withScreenshotZoom(args.zoom);") && runner.includes("finally {") && runner.includes("zoom.restore();"), "截图：截完一定恢复原来的缩放和滚动（finally）");
  const manual = src("../src/aiManual.ts");
  assert(manual.includes("看清细节可以放大") && manual.includes("只影响这一次截图"), "手册：缩放比例由模型判断，可以放大");
  assert(manual.includes("改图表：一律用 task(chart-update)") && manual.includes("不要为了修改而 chart-delete + chart-create"), "手册：改图表不删除重建");

  // 位置 / 大小（2026-12 QA 13）：chart-update 以前把 anchor / width / height 回成“已改”，其实从没生效。
  // 纯逻辑在 src/chartGeometry.ts，单测在 scripts/test-chart-wizards.ts；这里守接线和任务目录。
  const geo = src("../src/chartGeometry.ts");
  assert(geo.includes("export function applyChartGeometry(") && geo.includes("export function chartSheetBox("), "图表位置：位置 / 大小的算法在不依赖引擎的 src/chartGeometry.ts 里");
  assert(wizard.includes('from "../chartGeometry"') && wizard.includes("applyChartGeometry(old.anchor ?? {}, p, box)"), "图表位置：aiUpdateChartWith 把位置 / 大小交给 applyChartGeometry");
  assert(wizard.includes("splitChartUpdateKeys(given, structural)") && wizard.includes("changed: applied,") && !wizard.includes("changed: given,"), "图表位置：回执的 changed 只列真正生效的参数，不再回显传进来的键");
  assert(wizard.includes('edited: old.source === "imported" && contentTouched ? true : old.edited'), "图表位置：只挪位置 / 改大小不把导入的图标成已编辑（否则存盘会重写它的图表 XML）");
  assert(wizard.includes("if (geo?.changed) next = { ...next, anchor: geo.anchor, anchorMoved: true };"), "图表位置：位置 / 大小真的变了才置 anchorMoved");
  assert(wizard.includes("if (!GEOMETRY_KEYS.includes(k)) merged[k] = p[k];"), "图表位置：位置 / 大小的参数不塞进重画");
  assert(!wizard.includes("位置和 id 不变"), "图表位置：源码里不再写“位置和 id 不变”");
  assert(wizard.includes("geometryChanged: !!geo?.changed,") && app.includes("if (updated.geometryChanged) await"), "图表位置：改完位置 / 大小，App 先等图层重画再滚动、量可见占比（否则按旧位置报可见）");
  // 任务目录里 chart-update 声明的每个参数，实现都必须认识（再出现“声明了却不生效”这里会红）。
  // 括号里是解释，不算声明；认识但没写进目录的只有 anchorRow / anchorCol 这类别名，允许
  const taskLine = (id: string, lang?: string) => (taskCatalog(lang).split("\n").find((l) => l.startsWith(lang ? `- ${id} (` : `- ${id}（`)) ?? "").replace(/[（(][^）)]*[）)]/g, " ");
  const catalogParams = (id: string, lang?: string) => [...new Set((taskLine(id, lang).match(lang ? /Params: (.*?) e\.g\. / : /参数：(.*?) 例：/)?.[1] ?? "").match(/[A-Za-z][A-Za-z0-9]*/g) ?? [])];
  for (const lang of [undefined, "en-US"] as const) {
    const declared = catalogParams("chart-update", lang), unknown = declared.filter((k) => k !== "id" && !CHART_UPDATE_KEYS.includes(k));   // id 是找图用的，不算改动
    assert(declared.length > 10 && unknown.length === 0, `图表位置：${lang ?? "zh-CN"} 目录里 chart-update 声明的参数实现都认识（不认识的：${unknown.join("、") || "无"}）`);
  }

  // 目录和手册说清楚位置大小能改（批 3）
  for (const lang of [undefined, "en-US"] as const) {
    const name = lang ?? "zh-CN";
    assert(["anchor", "width", "height"].every((k) => catalogParams("chart-update", lang).includes(k)), `图表位置：${name} 目录里 chart-update 声明了 anchor / width / height`);
    assert(!taskLine("chart-update", lang).includes(lang ? "same position" : "位置和 id 不变"), `图表位置：${name} 目录里 chart-update 不再说位置不变`);
    assert(["width", "height"].every((k) => taskLine("chart-list", lang).includes(k)), `图表位置：${name} 目录里 chart-list 写了 width / height`);
  }
  assert(manual.includes("位置和大小也能改") && !manual.includes("位置和 id 不变"), "图表位置：手册说位置和大小也能改");

  // 建图时的尺寸：width / height 以前被悄悄忽略
  assert(wizard.includes("chartCreateSize(params, defaultChartSize("), "图表尺寸：chart-create 用 chartCreateSize 取 width / height（没给才是默认大小）");
  for (const lang of [undefined, "en-US"] as const) {
    assert(["width", "height"].every((k) => catalogParams("chart-create", lang).includes(k)), `图表尺寸：${lang ?? "zh-CN"} 目录里 chart-create 声明了 width / height`);
  }
}

function runnerSrc() { return src("../src/features/taskRunner.ts"); }

/**
 * 图表 / 图片图层跟随滚动和缩放（2026-11-27 正式构建缺陷）：repaint 的读取函数在没传 api 时退回
 * window.__SHEETPI__ 调试钩子，而正式包没有它——两个图层必须显式传 api（getAPI() 包一层不抛错的 safeAPI）。
 */
function testOverlayFollowSource() {
  for (const [label, s] of [["图表图层", src("../src/ChartOverlay.tsx")], ["图片图层", src("../src/ImageOverlay.tsx")]] as const) {
    assert(!s.includes("getSheetZoom()") && !s.includes("getViewportScroll()"), `${label}：不允许不带 api 调 getSheetZoom / getViewportScroll（正式包没有 __SHEETPI__ 调试钩子，会永远读到 null / 1）`);
    assert(s.includes("getSheetZoom(safeAPI())") && s.includes("getSheetZoom(a)") && s.includes("getViewportScroll(a)"), `${label}：初始缩放和每帧的滚动 / 缩放读取都显式传 api`);
    assert(s.includes("function safeAPI()") && s.includes("try { return getAPI() as any; } catch { return null; }"), `${label}：safeAPI 包住 getAPI，引擎未初始化时返回 null，不在渲染期抛错`);
  }
  // repaint 的读取函数保留调试钩子退路（开发工具用）；App / toolRunner 的调用点本来就显式传 getAPI()
  assert(src("../src/repaint.ts").includes("api ?? (window as any).__SHEETPI__?.api"), "repaint：保留调试钩子退路给开发工具");
}

/**
 * DeepSeek Key 的本地保存（2026-11-27 用户在桌面版遇到钥匙串提示）：桌面版不把 CryptoKey 存进 IndexedDB——
 * WKWebView 会用系统钥匙串里的主密钥包住它，应用没有正式签名时每次启动读取都弹提示。纯逻辑很少，按源码断言把关；
 * 行为由探针 audit-tools/probes/key_store_probe.py 验证。
 */
function testKeyStoreSource() {
  const ks = src("../src/keystore.ts");
  const count = (t: string) => ks.split(t).length - 1;
  assert(ks.includes('"__TAURI_INTERNALS__" in window') && ks.includes("if (keyStoreIsDesktop()) return getLocalKey();"), "Key 保存：桌面版走不经过钥匙串的入口");
  assert(count("idbGet<CryptoKey>(KEY_ID)") === 1 && count("generateKey(") === 1, "Key 保存：读持久化 CryptoKey、生成 CryptoKey 的代码各只剩一处，都在网页分支里");
  const load = ks.slice(ks.indexOf("export async function loadApiKey"), ks.indexOf("export async function clearApiKey"));
  assert(load.includes("await dropKeychainArchive()") && load.includes("const ck = await getCryptoKey();") && !load.includes("idbGet<CryptoKey>"), "Key 保存：读取时先丢掉旧的钥匙串版存档，再从同一个入口取密钥（探针曾抓到这里直接读了 CryptoKey 记录）");
  assert(ks.includes('const LS_KEY_LOCAL = "sheetpi.agent.key.v2"') && ks.includes('const SECRET_ID = "agent-key-secret"') && ks.includes("crypto.subtle.importKey(\"raw\", fromB64(b64)"), "Key 保存：桌面版的密钥是存在应用数据里的随机字节，用时才在内存里导入");
  assert(ks.includes("await idbDelete(KEY_ID);") && ks.includes("await idbDelete(SECRET_ID);") && ks.includes("localStorage.removeItem(LS_KEY_LOCAL)"), "Key 保存：清除时两种存档都删干净");
  // 双语改造后，用户可见文字在语言包里（help.ts 里只剩键）：查中文语言包
  assert(zhPack.includes("不经过系统钥匙串") && zhPack.includes("桌面版：加密密钥和密文都保存在应用自己的数据里"), "Key 保存：设置页和帮助里说明了桌面版的做法");
}

testWebSearch();
testKeyStoreSource();
testResizeAndLayout();
testChartTools();
testOverlayFollowSource();

/** 透视 PB-5：三条 AI 任务的接线、风险分级与目录分工文案 */
function testPivotTasks() {
  assert(taskRisk("pivot-create") === "write", "透视：pivot-create = write");
  assert(taskRisk("pivot-list") === "read", "透视：pivot-list = read");
  assert(taskRisk("pivot-refresh") === "write", "透视：pivot-refresh = write");
  const cat = taskCatalog();
  const catEn = taskCatalog("en-US");
  assert(cat.includes("pivot-create（创建透视表·write）") && cat.includes("summary 出静态汇总表、PIVOT 公式随数据实时重算、pivot-create 出真透视表"), "透视：目录里有 pivot-create，写明与 summary / PIVOT 公式的分工");
  assert(cat.includes("pivot-list（列出透视表·read）") && cat.includes("筛选/列/行/值四个区的字段"), "透视：目录里有 pivot-list（read），说明返回名称/宿主表/源区域/四区字段");
  assert(cat.includes("pivot-refresh（刷新透视表·write）") && cat.includes("unsupported-imported"), "透视：目录里有 pivot-refresh，写明不支持重算时说明原因");
  assert(catEn.includes("pivot-create (Create pivot table · write)") && catEn.includes("pivot-list (List pivot tables · read)") && catEn.includes("pivot-refresh (Refresh pivot table · write)"), "透视：英文目录三条都有，风险分级一致");
  const agentSrc = src("../src/agent.ts");
  assert(!agentSrc.includes("pivot-"), "透视：AGENT_DESTRUCTIVE 不收 pivot 任务（与 summary 同级的 write）");
  const runner = src("../src/features/taskRunner.ts");
  assert(runner.includes('case "pivot-create": return runAgentTool("pivot_op", { action: "create", ...p });')
    && runner.includes('case "pivot-list": return runAgentTool("pivot_op", { action: "list", ...p });')
    && runner.includes('case "pivot-refresh": return runAgentTool("pivot_op", { action: "refresh", ...p });'), "透视：任务执行层三个 case 都接到 pivot_op");
  const tr = src("../src/agent/toolRunner.ts");
  assert(tr.includes('if (name === "pivot_op")') && tr.includes("createPivotTable(specP, gridP") && tr.includes("refreshPivot({") && tr.includes("pivotListFromRaw(rawP)"), "透视：pivot_op 执行器调 pivotStore / parse，不重复造轮子");
  const zhPackP = src("../src/i18n/zh-CN.ts"), enPackP = src("../src/i18n/en-US.ts");
  for (const [label, pack] of [["zh", zhPackP], ["en", enPackP]] as const) {
    for (const key of ["task: {", "create: {", "list: {", "refresh: {", "blankField", "sparseBlocked", "unknownAction"]) {
      assert(pack.includes(key), `透视：${label} 语言包 pivot 块里有 ${key}`);
    }
  }
}

/**
 * R6（2026-12-25）：工作表保护走 Univer 1.4.0 UI 同款命令与真实载荷；conversation_settings 的 set 立即读回。
 * 对照 node_modules 里 @univerjs/sheets 1.4.0 的命令/突变定义：
 *  - AddWorksheetProtectionCommand 读 { unitId, rule }，转发 { unitId, rule, subUnitId: rule.subUnitId } 给读 { unitId, rule } 的突变；
 *  - DeleteWorksheetProtectionCommand 读 { rule, unitId, subUnitId }，顶层 unitId/subUnitId 原样转给读 { unitId, subUnitId } 的突变；
 *  - UnitObject.Worksheet = 2（@univerjs/protocol：Workbook = 1）。
 */
function testProtectionAndConvWiring() {
  const runner = runnerSrc();
  // 保护：add-worksheet-protection（UI 新增保护用的命令）+ rule 全字段（IWorksheetProtectionRule）
  assert(runner.includes('"sheet.command.add-worksheet-protection"'), "保护：走 add-worksheet-protection（1.4.0 UI 新增保护同款命令；set-worksheet-protection 只改已有规则且参数错位）");
  assert(!runner.includes('"sheet.command.set-worksheet-protection"'), "保护：不再发 set-worksheet-protection（命令发 newRule、突变读 rule，对全新规则是静默 no-op）");
  const protectBlock = runner.slice(runner.indexOf('case "sheet-protect"'), runner.indexOf('case "sheet-unprotect"'));
  assert(protectBlock.includes("unitType: 2"), "保护：rule.unitType = 2（UnitObject.Worksheet；1 是 Workbook）");
  assert(["permissionId", "unitId", "subUnitId", "viewState", "editState"].every((k) => protectBlock.includes(k)), "保护：rule 带 permissionId/unitId/subUnitId/viewState/editState（IWorksheetProtectionRule 全字段）");
  assert(/add-worksheet-protection",\s*\{\s*unitId,\s*rule: \{/.test(protectBlock), "保护：载荷是命令实际读取的 { unitId, rule }");
  // round 7/8：会话内执行一致化——facade protect()（鉴权层注册真 permissionId，手搓 id 从未被注册、
  // AuthzIoLocalService 对未注册 objectID 本地放行）+ setReadOnly()（权限点置 false）；enforced 必须
  // 用 sheetWriteBlocked 实测（round 8 nit c，不再无条件 true——引擎拦截是吞错成 false 的静默 no-op，
  // 只有回执层实测才算数）；App.applyDoc 调 retightenProtectedSheets 补切簿重建后的点重置；
  // 回执按主人口径如实标注
  assert(protectBlock.includes("getWorksheetPermission") && protectBlock.includes(".setReadOnly?.()") && protectBlock.includes("tr.protectNote"), "保护：facade protect()+setReadOnly 注册鉴权并收紧权限点，回执带 tr.protectNote 如实标注");
  assert(protectBlock.includes("sheetWriteBlocked(sh") && protectBlock.includes("enforced = sheetWriteBlocked(sh, probeRange)"), "保护：enforced 用 sheetWriteBlocked 实测回填（规则 + 引擎同口径鉴权点），不再无条件 true");
  assert(src("../src/App.tsx").includes("retightenProtectedSheets(api)"), "切簿重建（disposeUnit+createWorkbook 同 unitId）后权限点被重置为放行——applyDoc 里 retightenProtectedSheets 恢复「规则在⇒拒绝」");
  // 取消保护：delete-worksheet-protection 顶层 subUnitId（突变直接读顶层，缺了是 no-op）
  const unprotectBlock = runner.slice(runner.indexOf('case "sheet-unprotect"'), runner.indexOf('case "sheet-copy"'));
  assert(unprotectBlock.includes('"sheet.command.delete-worksheet-protection"'), "取消保护：走 delete-worksheet-protection");
  assert(/delete-worksheet-protection",\s*\{\s*unitId,\s*subUnitId,/.test(unprotectBlock), "取消保护：payload 顶层带 subUnitId（缺了 deleteRule(unitId, undefined) 是 no-op）");
  assert(unprotectBlock.includes("unitType: 2"), "取消保护：rule.unitType = 2");
  assert(unprotectBlock.includes("const wState = sheetWriteBlocked(sh") && unprotectBlock.includes("wState === false ? { writable: true }"), "取消保护：回执带实测 writable（三态后只在实测可写时宣称；null=不可读不冒领；只动本 unitId+subUnitId，其它簿不受影响）");
  // round 9（re-pass #3 观察）：剩余写通道 + 确认卡跨簿残留 + 提示词护栏
  const tabColorBlock = runner.slice(runner.indexOf('case "sheet-tab-color"'), runner.indexOf('case "sheet-protect"'));
  assert(tabColorBlock.includes("sheetWriteBlocked(sh") && tabColorBlock.includes("tr.sheetProtectedWriteBlocked"), "标签颜色：受保护表先如实拒（引擎对样式命令吞错成 false，不预查就谎报成功）");
  assert(src("../src/tasks.ts").includes('examples: ["取消这张表的保护"], risk: "danger"'), "取消保护：目录风险 = danger（确认卡每次都弹）");
  const sidebar2 = src("../src/AgentSidebar.tsx");
  assert(sidebar2.includes("confirmDocIdRef.current = activeDocId()") && sidebar2.includes("confirmDiscardedWorkbookSwitched"), "确认卡：诞生时记工作簿，切走后自动作废（跨簿残留不再吞掉下一次发送）");
  assert(src("../src/agent.ts").includes("受保护的工作表不得自行取消保护来完成任务；确需取消保护必须先向用户确认"), "提示词：不得自行取消保护来完成任务的规则在（3a）");
  // round 9：写入路径的回执诚实——引擎对被保护表的写命令抛 CustomCommandExecutionError 后被
  // CommandService 吞成 false（静默 no-op），facade setValues 不看返回值；写入工具必须先用
  // sheetWriteBlocked（引擎同口径）预查并如实报错，否则 written:N 是谎报
  const toolRunnerSrc = src("../src/agent/toolRunner.ts");
  assert((toolRunnerSrc.match(/sheetWriteBlocked\(/g) ?? []).length >= 4 && toolRunnerSrc.includes("tr.sheetProtectedWriteBlocked") && toolRunnerSrc.includes("writeBlocked: (sheet, rect) => sheetWriteBlocked(sheet"), "写入：write/clear/formula-write/rows-cols 四通道先查 sheetWriteBlocked 并向 batchOps 注入预查谓词，被拒时如实报错（不再谎报 written:N / cleared）");
  const batchOpsSrc = src("../src/features/batchOps.ts");
  assert(batchOpsSrc.includes("env.writeBlocked?.(sheet, rect)") && batchOpsSrc.includes("tr.sheetProtectedWriteBlocked"), "clear-range：清除前先查保护，被拒报保护原因（不再是引擎通用拒绝文案）");
  const appSrcR9 = src("../src/App.tsx");
  assert(appSrcR9.includes("sheetWriteBlocked(shHit") && appSrcR9.includes("tr.sheetProtectedWriteBlocked"), "find-replace：命中所在表逐表预查（不再谎报 replaced:N）");
  // round 10（复审 finding 1）：find-replace 按命中所在表部分执行——可写表照常替换、受保护/不可读表
  // 跳过并如实回执（blockedSheets + 保护消息），只有全部命中表都不可写才整单中止（allBlocked）；
  // round 9 的「第一张受保护表整单抛错」必须消失
  const findReplaceBlockR10 = appSrcR9.slice(appSrcR9.indexOf("const findReplaceForAI = useCallback"), appSrcR9.indexOf("const openRecentFromAI = useCallback"));
  assert(findReplaceBlockR10.includes("writableSids") && findReplaceBlockR10.includes("allBlocked: true") && findReplaceBlockR10.includes("blockedSheets") && findReplaceBlockR10.includes("tr.sheetUnreadableBlocked"), "find-replace：按命中表部分执行（可写表照常替换、受保护表回执 blockedSheets、全拦才中止 allBlocked、不可读表保守拦下并如实标注）");
  assert(!findReplaceBlockR10.includes('throw new Error(trf("tr.sheetProtectedWriteBlocked"'), "find-replace：不再在第一张受保护表上整单抛错（round 9 的 over-block 消失）");
  assert(src("../src/appHelpers.ts").includes("): boolean | null {") && src("../src/appHelpers.ts").includes("return hasRule;"), "sheetWriteBlocked：三态（true/false/null=状态不可读），真值判断调用方口径不变");
  // round 10（复审 residual）：batchOps 其余四条写通道补预查——copy 只拦目标，move/shift/autofill 源或目标都拦
  assert(batchOpsSrc.includes("env.writeBlocked?.(tgtArea.sheet, tgtArea.rect) === true"), "copy-range：目标表受保护即如实拒（源表只读不拦）");
  assert(batchOpsSrc.includes("env.writeBlocked?.(srcArea.sheet, srcArea.rect) === true || env.writeBlocked?.(tgtArea.sheet, tgtArea.rect) === true"), "move/autofill：源或目标受保护即如实拒");
  assert(batchOpsSrc.includes("env.writeBlocked?.(sheet) === true") && batchOpsSrc.includes("env.writeBlocked?.(sheet, rect) === true"), "move 整行整列路径与 shift：所在表受保护即如实拒");
  // round 10 nits：取消原因如实区分 + 批末切簿检查
  assert(sidebar2.includes("confirmDiscardSwitchRef.current = true") && sidebar2.includes('confirmDiscardSwitchRef.current') && sidebar2.includes('sb.stoppedWorkbookSwitched') && sidebar2.includes('confirmTimeoutRef.current ?? "用户取消"'), "确认卡：跨簿自动作废的取消原因如实回执（round 13 起区分 跨簿作废/超时/用户取消，不再一律「用户取消」）");
  assert(sidebar2.includes("if (!!runDocId && activeDocId() !== runDocId) {\n            add(") || sidebar2.includes("批末补一道检查"), "工具批末：切簿后不再多跑一轮模型调用（最后一个调用被作废的边界）");
  // round 11（0b3305ea 复审四条 minor）
  assert(batchOpsSrc.includes("blockedMoveArea") && batchOpsSrc.includes('{ sheet: blockedMoveArea.sheetName }'), "move：报错点名实际受保护的那张表（跨表移动源被拦不再误报目标名）");
  assert(appSrcR9.includes("else if (replaced === 0) receipt.cancelled = true;"), "find-replace：混合 blocked/writable 下用户取消保留 cancelled 标记（不再被 blockedSheets 吞掉）");
  assert(appSrcR9.includes("const freshAll = (await collectSearchHitsWith(tmpCtx)).filter(inSelection);") && appSrcR9.includes("tmpCtx.setSearchResults?.(freshAll)"), "find-replace：面板列表刷新直调 collectSearchHitsWith（round 12：绕过 writable 过滤覆盖版才真正生效）——受保护表的命中不再从面板悄悄消失");
  assert(src("../src/tasks.ts").includes('"blockedSheets", "perSheet"'), "工具回执截断：blockedSheets/perSheet 进可裁键（大工作簿回执不再退化成半截 JSON 预览）");
  // round 13（polish e2e #1x + 严重观察）：resize 护栏 + 确认卡挂死看门狗
  const toolRunnerSrc13 = src("../src/agent/toolRunner.ts");
  assert(toolRunnerSrc13.includes("行高列宽此前会弹引擎保护模态") && (toolRunnerSrc13.match(/sheetWriteBlocked\(/g) ?? []).length >= 5, "resize：受保护表行高列宽先如实拒（不再弹引擎保护模态+谎报成功）");
  const appConfirmSrc = src("../src/appConfirm.ts");
  assert(appConfirmSrc.includes("export function gateWatchdog") && appConfirmSrc.includes("onNeverRendered") && appConfirmSrc.includes("renderedCapMs ?? 600_000"), "gateWatchdog：共享看门狗（45s 未渲染如实超时 / 渲染后 10 分钟封顶）");
  assert(appConfirmSrc.includes("APP_CONFIRM_SELECTOR") && src("../src/App.tsx").includes('data-app-confirm="1"'), "appConfirm：弹窗挂看门狗（DOM 标记探测渲染）");
  assert(sidebar2.includes("gateWatchdog({") && sidebar2.includes("confirmNeverRenderedTimeout") && sidebar2.includes("confirmWaitTimeout") && sidebar2.includes("confirmTimeoutRef.current ?? \"用户取消\""), "确认卡：挂双档看门狗，超时原因如实进工具回执（不再无限挂死）");
  const zhPack13 = src("../src/i18n/zh-CN.ts"), enPack13 = src("../src/i18n/en-US.ts");
  assert(zhPack13.includes("确认卡未能弹出（45 秒无渲染），已超时取消") && enPack13.includes("no render within 45s"), "i18n：确认卡未渲染超时文案 zh+en");
  assert(zhPack13.includes("确认等待超时（10 分钟无操作），已自动取消") && enPack13.includes("10 minutes of inactivity"), "i18n：确认等待超时文案 zh+en");
  assert(src("../src/App.tsx").includes("withDialogTimeout(exportCsvFile") && src("../src/App.tsx").includes("withDialogTimeout(exportHtmlFile"), "导出对话框：CSV/页面导出挂 45s 守卫（saveAs 同款）");
  // conversation_settings：set 后立即写 lastSetRef.current.conversation（set-then-get 当回合生效）
  const sidebar = src("../src/AgentSidebar.tsx");
  const convBlock = sidebar.slice(sidebar.indexOf('else if (name === "conversation_settings") {'), sidebar.indexOf('else if (name === "feature_toggles") {'));
  assert(convBlock.includes("lastSetRef.current.conversation = { ...lastSetRef.current.conversation, ...patch };"), "⑥：conversation_settings set 分支写 lastSetRef.current.conversation（set-then-get 立即读回）");
}

testPivotTasks();
testProtectionAndConvWiring();
testTaskRisk();
testUndoable();
testToolWhitelist();
testVoiceConfirm();
testSidebarSource();
testManualSource();
testOtherSources();

console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
if (fail) process.exit(1);
