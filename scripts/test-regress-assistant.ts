// 回归：智能侧栏的纯逻辑与关键实现约束（审计报告 1.6 / 1.7 / 1.8 / 2.8 / 2.13 / 2.14 / 3.22 / 语音 5.1–5.6）
//
// 说明：AgentSidebar.tsx 会（经 aiManual → commands → meta → univer）加载 Univer 的样式与 DOM 依赖，
//      不能在 Node 里直接 import。纯逻辑放在轻量模块里直接调用；侧栏/配置/手册的具体写法用源码断言把关。
// 运行：pnpm tsx scripts/test-regress-assistant.ts
import { readFileSync } from "node:fs";
import { classifyVoiceConfirm } from "../src/agent";
import { AGENT_DESTRUCTIVE, isAgentToolName } from "../src/agent";
import { taskRisk, taskUndoable, taskCatalog } from "../src/tasks";
import { inferResizeTarget } from "../src/cellRef";
import { findLayoutIssues, rowSpans, wrappedLines, lineHeight, type LayoutCellInfo } from "../src/features/layoutCheck";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

function testTaskRisk() {
  assert(taskRisk("delete-sheet") === "danger", "任务风险：delete-sheet = danger");
  assert(taskRisk("save") === "danger", "任务风险：save = danger");
  assert(taskRisk("find") === "read", "任务风险：find = read");
  assert(taskRisk("formula-evaluate") === "read", "任务风险：formula-evaluate = read");

  assert(taskRisk("dedup") === "write", "任务风险：dedup 默认（只标记）= write");
  assert(taskRisk("dedup", { remove: true }) === "danger", "任务风险：dedup remove=true = danger");
  assert(taskRisk("dedup", { remove: "true" }) === "danger", "任务风险：dedup remove=\"true\" = danger（模型可能传字符串）");
  assert(taskRisk("dedup", { remove: false }) === "write", "任务风险：dedup remove=false = write");

  assert(taskRisk("rows-cols", { action: "delete-rows" }) === "danger", "任务风险：rows-cols delete-rows = danger");
  assert(taskRisk("rows-cols", { action: "delete-cols" }) === "danger", "任务风险：rows-cols delete-cols = danger");
  assert(taskRisk("rows-cols", { action: "insert-rows" }) === "write", "任务风险：rows-cols insert-rows = write");
  assert(taskRisk("rows-cols", { action: "hide-cols" }) === "write", "任务风险：rows-cols hide-cols = write");

  assert(taskRisk("no-such-task") === "write", "任务风险：未知任务保守按 write");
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
  assert(s.includes("taskUndoable(String(pending.args?.task") && s.includes("agent-confirm-hint\">执行后可撤销"), "确认框：只有可撤销任务才显示“执行后可撤销”");
  // 1.8 catalog
  assert(s.includes("catalog?: AgentCatalog;"), "侧栏：catalog 是可选的 AgentCatalog");
  assert(s.includes("sheets: string[]") && s.includes("workbooks: string[]") && s.includes("charts: string[]") && s.includes("pages: string[]"), "侧栏：catalog 字段与约定一致");
  assert(s.includes("nameSources(catalog, ctx?.sheetName)") && s.includes("nameSources(catalog, activeSheet)"), "侧栏：补全与引用解析优先用 catalog，缺省才退回调试钩子");
  // 2.13 整句锚定
  assert(s.includes("re: /^美化(表头|标题)[。！!]?$/"), "快速指令：美化表头整句锚定");
  assert(!s.includes("re: /美化(表头|标题)/"), "快速指令：不再有未锚定的美化规则");
  // 2.14 设置项
  assert(s.includes("props.showToolCalls ?? storedPrefs?.showToolCalls") && s.includes("if (!showToolCalls)"), "设置：showToolCalls 关闭时折叠工具消息");
  assert(s.includes("keepHistory ? list.find") && s.includes("if (!keepHistory || !convId"), "设置：keepHistory 关闭时不恢复、不持久化对话");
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
  assert(flat.includes("**/*.[xX][lL][sS][xX]") && flat.includes("**/*.[cC][sS][vV]") && flat.includes("[sS][hH][eE][eE][tT][xX].[tT][mM][pP]"), "桌面权限：文件范围收窄到表格文件与保存临时文件（大小写都覆盖）");
  assert(perms.includes("dialog:allow-open") && perms.includes("dialog:allow-save"), "桌面权限：只保留用到的打开/保存对话框");
  assert(!perms.includes("dialog:default"), "桌面权限：不再整包启用 dialog");

  const tauri = JSON.parse(src("../src-tauri/tauri.conf.json"));
  assert(typeof tauri.app.security.csp === "string" && tauri.app.security.csp.includes("default-src 'self'"), "桌面配置：补充了内容安全策略");

  const ai = src("../src/AiSettings.tsx");
  assert(ai.includes("IndexedDB") && !ai.includes("不存单元格内容"), "设置页：隐私说明与 IndexedDB 事实一致");
  assert(ai.includes("关闭此项后不保存、也不恢复上次对话"), "设置页：keepHistory 说明与实现一致");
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
  const runner = src("../src/agent/toolRunner.ts");
  assert(!runner.includes('const target = args.target === "row" ? "row" : "col";'), "行高列宽：不再默认按列");
  assert(runner.includes("inferResizeTarget(rangeText, args.target)"), "行高列宽：按写法判断行 / 列");
  assert(runner.includes('"sheet.command.set-row-is-auto-height"'), "行高列宽：auto 用引擎的自适应行高");
  assert(runner.includes("return { written: values.length * values[0].length, range: written"), "写入：返回实际写入的区域");
  assert(runner.includes("selectionMoved: true"), "读取：读取整表关闭时，读之前先把选区移过去并说明");
  const manual = src("../src/aiManual.ts");
  assert(manual.includes("十一、交付前自检"), "手册：有交付前自检一节");
  assert(manual.includes("截不到不等于没建成"), "手册：告诉模型视口截图里没有图 ≠ 图不存在");
  assert(manual.includes("不要拿 task(formula-evaluate) 拼公式去读单元格"), "手册：读格子用 read-range，不拿公式去凑");
  assert(manual.includes("startRow / startCol 时是从 0 开始"), "手册：写入选清起点是 0 基");
}

testResizeAndLayout();
testTaskRisk();
testUndoable();
testToolWhitelist();
testVoiceConfirm();
testSidebarSource();
testManualSource();
testOtherSources();

console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
if (fail) process.exit(1);
