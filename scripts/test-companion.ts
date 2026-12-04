// AI 伴随纯逻辑回归：延迟映射、各对象的建议（标签 + 发出去的话）、标题带空格的引用回退、
// focusDesc、cellAtPoint（滚动/非整像素/隐藏行列/冻结/标题条/出界）、inferBlock（当前区域/封顶/
// 孤立单元格）、表头判定、冷却与静音。全部是 src/companion.ts 的纯函数，不需要浏览器。
// 运行：pnpm exec tsx scripts/test-companion.ts
import {
  a1Of,
  cellAtPoint,
  colName,
  companionDelayMs,
  createCooldown,
  detectHeaderRow,
  focusDesc,
  inferBlock,
  insertTokenFor,
  rangeRef,
  suggestionsFor,
  titleRef,
  type CompanionLayout,
  type CompanionTarget,
} from "../src/companion";
import { setLangPref, getLang } from "../src/i18n";

// 本套件断言的是**中文界面下**的按钮文字和发出去的话。Node 的 navigator.language 是 en-US，
// 不显式指定语言就会拿到英文译文。这里固定中文；末尾另加一组英文断言，确认英文模式也完整。
setLangPref("zh-CN");

let ok = 0, fail = 0;
function assert(cond: any, msg: string, extra?: any) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg, extra === undefined ? "" : JSON.stringify(extra)); }
}
function eq(actual: unknown, want: unknown, msg: string) {
  const a = JSON.stringify(actual), w = JSON.stringify(want);
  if (a === w) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg, `期望 ${w}，实际 ${a}`); }
}

function testDelay() {
  assert(companionDelayMs("off") === -1, "延迟：关 = -1");
  assert(companionDelayMs("instant") === 0, "延迟：立即 = 0");
  assert(companionDelayMs("2s") === 2000, "延迟：停留 2 秒 = 2000");
  assert(companionDelayMs("5s") === 5000, "延迟：停留 5 秒 = 5000");
}

function testColName() {
  assert(colName(0) === "A", "列名 0 → A");
  assert(colName(25) === "Z", "列名 25 → Z");
  assert(colName(26) === "AA", "列名 26 → AA");
  assert(colName(27) === "AB", "列名 27 → AB");
  assert(colName(700) === "ZY", "列名 700 → ZY");
  assert(colName(701) === "ZZ", "列名 701 → ZZ");
  assert(colName(702) === "AAA", "列名 702 → AAA");
  assert(a1Of(6, 1) === "B7", "A1 记法 row6 col1 → B7");
}

function testSuggestions() {
  // 图表（引用可解析）
  const chart: CompanionTarget = { kind: "chart", key: "chart:c1", label: "销售趋势", ref: "@销售趋势" };
  const cs = suggestionsFor(chart);
  eq(cs.map((s) => s.label), ["解读这张图", "改标题或样式", "加入对话"], "图表建议标签");
  eq(cs[0].prompt, "解读 @销售趋势：这张图说明了什么？有什么值得注意的地方？", "图表·解读这张图的话");
  eq(cs[1].prompt, "我想调整 @销售趋势 的标题或样式，先说说可以怎么改。", "图表·改标题或样式的话");
  assert(cs[2].prompt === null, "图表·加入对话不发消息");

  // 图表（标题带空格：@ 解析不了，回退改写）
  const chart2: CompanionTarget = { kind: "chart", key: "chart:c2", label: "月度 销售", ref: null };
  const cs2 = suggestionsFor(chart2);
  assert(cs2[0].prompt === "解读标题为「月度 销售」的图表：这张图说明了什么？有什么值得注意的地方？", "图表·标题带空格的解读回退", cs2[0].prompt);
  assert(cs2[1].prompt === "我想调整标题为「月度 销售」的图表的标题或样式，先说说可以怎么改。", "图表·标题带空格的改样式回退", cs2[1].prompt);
  assert(titleRef("月度 销售") === null, "标题带空格 @ 引用为 null");
  assert(titleRef("销售趋势") === "@销售趋势", "普通标题 @ 引用");
  assert(titleRef("A，B") === null && titleRef("A@B") === null && titleRef("A。B") === null, "标题含 ，。@ 引用为 null");

  // 图片
  const img: CompanionTarget = { kind: "image", key: "image:i1", label: "图片", ref: null, image: "data:image/jpeg;base64,xx" };
  const is = suggestionsFor(img);
  eq(is.map((s) => s.label), ["解读这张图片", "加入对话"], "图片建议标签");
  eq(is[0].prompt, "解读这张图片：图里有什么？要点是什么？", "图片·解读的话");
  assert(insertTokenFor(img) === null, "图片加入对话只附图不插文字");

  // 页面
  const page: CompanionTarget = { kind: "page", key: "page:p1", label: "报告", ref: "@报告" };
  const ps = suggestionsFor(page);
  eq(ps.map((s) => s.label), ["总结这个页面", "修改页面", "加入对话"], "页面建议标签");
  eq(ps[0].prompt, "总结 @报告 这个页面的内容。", "页面·总结的话");
  eq(ps[1].prompt, "我想修改 @报告，先说说可以怎么改。", "页面·修改的话");
  // 页面带图
  const pageImg: CompanionTarget = { kind: "page", key: "page:p2", label: "截图页", ref: null, hasImage: true };
  eq(suggestionsFor(pageImg).map((s) => s.label), ["解读这张图片", "加入对话"], "带图页面建议换成解读图片");
  eq(suggestionsFor(pageImg)[0].prompt, "解读这张图片：图里有什么？要点是什么？", "带图页面·解读的话");

  // 数据区域
  const range: CompanionTarget = {
    kind: "range", key: "range:Sheet1!A1:D20", label: "Sheet1!A1:D20", ref: "#Sheet1!A1:D20",
    loc: { sheet: "Sheet1", a1: "A1:D20", rows: 20, cols: 4 },
  };
  const rs = suggestionsFor(range);
  eq(rs.map((s) => s.label), ["总结这块数据", "生成图表", "查找异常", "加入对话"], "数据区域建议标签");
  eq(rs[0].prompt, "总结 #Sheet1!A1:D20 这块数据。", "区域·总结的话");
  eq(rs[1].prompt, "根据 #Sheet1!A1:D20 生成一张图表。", "区域·生成图表的话");
  eq(rs[2].prompt, "在 #Sheet1!A1:D20 里查找异常值和值得注意的地方。", "区域·查找异常的话");
  eq(insertTokenFor(range), "#Sheet1!A1:D20", "区域加入对话插引用");
  // 图表/页面标题解析不了时插「图表「X」/页面「X」」，不能插坏 token（AI 起的标题经常带空格）
  const chart2b: CompanionTarget = { kind: "chart", key: "chart:c2", label: "月度 销售", ref: null };
  eq(insertTokenFor(chart2b), "图表「月度 销售」", "图表加入对话：标题带空格插图表「X」");
  const page2b: CompanionTarget = { kind: "page", key: "page:p9", label: "Q1 报告,初稿", ref: null };
  eq(insertTokenFor(page2b), "页面「Q1 报告,初稿」", "页面加入对话：标题解析不了插页面「X」");
  const chartRefOk: CompanionTarget = { kind: "chart", key: "chart:c3", label: "销售趋势", ref: "@销售趋势" };
  eq(insertTokenFor(chartRefOk), "@销售趋势", "图表加入对话：引用可解析时插 @标题");

  // 孤立单元格
  const single: CompanionTarget = {
    kind: "range", key: "range:Sheet1!B7", label: "Sheet1!B7", ref: "#Sheet1!B7", single: true,
    loc: { sheet: "Sheet1", a1: "B7", rows: 1, cols: 1 },
  };
  const ss = suggestionsFor(single);
  eq(ss.map((s) => s.label), ["解释这个单元格", "加入对话"], "孤立单元格建议标签");
  eq(ss[0].prompt, "解释 #Sheet1!B7 这个单元格（值或公式的含义）。", "孤立单元格·解释的话");

  // 表头
  const header: CompanionTarget = {
    kind: "header", key: "header:Sheet1!A1:D1", label: "Sheet1!A1:D1", ref: "#Sheet1!A1:D1",
    loc: { sheet: "Sheet1", a1: "A1:D1", rows: 1, cols: 4 },
  };
  const hs = suggestionsFor(header);
  eq(hs.map((s) => s.label), ["换个样式", "加入对话"], "表头建议标签");
  eq(hs[0].prompt, "把 #Sheet1!A1:D1 这一行表头换个好看的样式。", "表头·换个样式的话");

  // 功能按钮（有帮助条目 / 没有帮助条目）
  const btn: CompanionTarget = {
    kind: "button", key: "button:插入图表", label: "插入图表", ref: null, help: { id: "chart", category: "图表", title: "插入图表", summary: "s", detail: "d" },
  };
  const bs = suggestionsFor(btn);
  eq(bs.map((s) => s.label), ["介绍这个功能", "帮我做这一步", "加入对话"], "功能按钮建议标签（有帮助）");
  assert(bs[0].prompt === null, "介绍这个功能就地展开，不发消息");
  eq(bs[1].prompt, "我想用「插入图表」这个功能，请帮我完成这一步。", "功能按钮·帮我做这一步的话");
  eq(insertTokenFor(btn), "「插入图表」功能", "按钮加入对话插「X」功能");
  const btn2: CompanionTarget = { kind: "button", key: "button:未知", label: "未知按钮", ref: null, help: { id: "fallback", category: "设置", title: "未知按钮", summary: "", detail: "" } };
  eq(suggestionsFor(btn2).map((s) => s.label), ["帮我做这一步", "加入对话"], "无帮助条目不出现介绍这个功能");
  assert(btn2.help != null && suggestionsFor(btn2)[0].prompt !== null, "无帮助条目的第一条直接发消息");
}

function testFocusDesc() {
  assert(focusDesc(null) === "", "focusDesc(null) 为空");
  const t = (p: Partial<CompanionTarget>): CompanionTarget => ({ kind: "chart", key: "k", label: "x", ref: null, ...p });
  assert(focusDesc(t({ kind: "chart", label: "销售趋势" })) === "图表「销售趋势」", "focusDesc 图表");
  assert(focusDesc(t({ kind: "page", label: "报告" })) === "页面「报告」", "focusDesc 页面");
  assert(focusDesc(t({ kind: "image" })) === "工作表里的一张图片", "focusDesc 图片");
  assert(focusDesc(t({ kind: "button", label: "插入图表" })) === "按钮「插入图表」", "focusDesc 按钮");
  assert(focusDesc(t({ kind: "range", label: "Sheet1!A1:D20", loc: { sheet: "Sheet1", a1: "A1:D20", rows: 20, cols: 4 } }))
    === "数据区域 Sheet1!A1:D20（20 行×4 列）", "focusDesc 数据区域");
  assert(focusDesc(t({ kind: "range", single: true, label: "Sheet1!B7", loc: { sheet: "Sheet1", a1: "B7", rows: 1, cols: 1 } }))
    === "单元格 Sheet1!B7", "focusDesc 孤立单元格");
  assert(focusDesc(t({ kind: "header", label: "Sheet1!A1:D1", loc: { sheet: "Sheet1", a1: "A1:D1", rows: 1, cols: 4 } }))
    === "表头行 Sheet1!A1:D1", "focusDesc 表头");
  assert(rangeRef("Sheet1", "A1:D20") === "#Sheet1!A1:D20", "rangeRef 普通表名");
  assert(rangeRef("My Sheet", "A1") === "#A1", "rangeRef 表名带空格退回当前表");
  assert(rangeRef("数据一", "B2") === "#数据一!B2", "rangeRef 中文表名");
}

/* ---------------- cellAtPoint ---------------- */

function baseLayout(over: Partial<CompanionLayout>): CompanionLayout {
  return {
    left: 100, top: 50, rowHeaderW: 46, colHeaderH: 20,
    rowHeights: Array.from({ length: 60 }, () => 24),
    colWidths: Array.from({ length: 20 }, () => 88),
    rowStart: 0, colStart: 0, offsetX: 0, offsetY: 0,
    freezeRows: 0, freezeCols: 0,
    ...over,
  };
}

function testCellAtPoint() {
  const L = baseLayout({});
  eq(cellAtPoint(L, L.left + 10, L.top + 10), null, "命中：行标题条上返回 null");
  eq(cellAtPoint(L, L.left + 100, L.top + 5), null, "命中：列标题条上返回 null");
  eq(cellAtPoint(L, L.left - 1, L.top + 30), null, "命中：画布外返回 null");
  eq(cellAtPoint(L, L.left + 46 + 5, L.top + 20 + 5), { row: 0, col: 0 }, "命中：滚动 0 时第一格");
  eq(cellAtPoint(L, L.left + 46 + 88 + 10, L.top + 20 + 24 + 12), { row: 1, col: 1 }, "命中：第二行第二列");
  eq(cellAtPoint(L, L.left + 46 + 88 * 20 + 5, L.top + 20 + 5), null, "命中：超出列范围返回 null");
  eq(cellAtPoint(L, L.left + 46 + 5, L.top + 20 + 24 * 60 + 5), null, "命中：超出行范围返回 null");

  // 整行/整列滚动
  const S = baseLayout({ rowStart: 3, colStart: 1 });
  eq(cellAtPoint(S, S.left + 46 + 5, S.top + 20 + 5), { row: 3, col: 1 }, "命中：滚动后左上角是 startRow/startCol");

  // 非整数像素滚动：rowStart=2/offsetY=13.5 → 总滚动 61.5；colStart=1/offsetX=37 → 总滚动 125
  const P = baseLayout({ rowStart: 2, colStart: 1, offsetX: 37, offsetY: 13.5 });
  eq(cellAtPoint(P, P.left + 46 + 5, P.top + 20 + 5), { row: 2, col: 1 }, "命中：非整像素滚动后视口左上是 startRow/startCol");
  eq(cellAtPoint(P, P.left + 97, P.top + 20 + 5), { row: 2, col: 2 }, "命中：非整像素滚动（列边界 176.0 归后一列）");
  eq(cellAtPoint(P, P.left + 96.9, P.top + 20 + 5), { row: 2, col: 1 }, "命中：非整像素滚动（差 0.1px 落上一列）");

  // 隐藏行列：大小为 0，命中时跳过
  const H = baseLayout({ rowHeights: [24, 0, 24, 24], colWidths: [88, 0, 88] });
  eq(cellAtPoint(H, H.left + 46 + 100, H.top + 20 + 30), { row: 2, col: 2 }, "命中：隐藏行/列被跳过");
  eq(cellAtPoint(H, H.left + 46 + 90, H.top + 20 + 26), { row: 2, col: 2 }, "命中：隐藏行列边界归后一项");

  // 冻结首行首列（刚冻结，未滚动）
  const F = baseLayout({ freezeRows: 1, freezeCols: 1 });
  eq(cellAtPoint(F, F.left + 46 + 44, F.top + 20 + 12), { row: 0, col: 0 }, "命中：冻结角");
  eq(cellAtPoint(F, F.left + 46 + 88 + 5, F.top + 20 + 24 + 5), { row: 1, col: 1 }, "命中：冻结后主区第一格");
  eq(cellAtPoint(F, F.left + 46 + 44, F.top + 20 + 24 + 5), { row: 1, col: 0 }, "命中：冻结列 + 主区行");

  // 冻结 + 滚动（Univer 真实行为：主区从冻结宽 + 滚动量之后开始）
  const FS = baseLayout({ freezeRows: 1, freezeCols: 1, rowStart: 4, colStart: 1 });
  eq(cellAtPoint(FS, FS.left + 46 + 44, FS.top + 20 + 12), { row: 0, col: 0 }, "命中：冻结角不受滚动影响");
  eq(cellAtPoint(FS, FS.left + 46 + 88 + 5, FS.top + 20 + 24 + 5), { row: 5, col: 2 }, "命中：冻结 1x1 + 滚动 4/1 后主区坐标");
  // 主区第一格（被冻结带盖住的列不算）
  eq(cellAtPoint(FS, FS.left + 46 + 88 + 2, FS.top + 20 + 24 + 1), { row: 5, col: 2 }, "命中：冻结+滚动主区左缘");
}

/* ---------------- inferBlock / 表头判定 ---------------- */

function grid(rows: number, cols: number, fill: (r: number, c: number) => boolean) {
  return (r: number, c: number) => r >= 0 && c >= 0 && r < rows && c < cols && fill(r, c);
}

function testInferBlock() {
  // 当前区域：一块 9x4 的数据，指针在中间
  const g = grid(50, 20, (r, c) => r >= 2 && r <= 10 && c >= 1 && c <= 4);
  eq(inferBlock(g, 5, 2), { r0: 2, c0: 1, r1: 10, c1: 4, single: false }, "推断：指针在块中间得到整块");
  eq(inferBlock(g, 2, 1), { r0: 2, c0: 1, r1: 10, c1: 4, single: false }, "推断：指针在块角上");
  eq(inferBlock(g, 7, 3), { r0: 2, c0: 1, r1: 10, c1: 4, single: false }, "推断：块内空洞以邻居为种子");
  eq(inferBlock(g, 15, 8), null, "推断：空单元格（周围也空）返回 null");
  // 对角贴着块的空位：Excel 的当前区域把对角邻居也算相邻，以对角为种子找到整块
  eq(inferBlock(g, 11, 5), { r0: 2, c0: 1, r1: 10, c1: 4, single: false }, "推断：对角贴着块的空位以对角为种子");
  eq(inferBlock(g, 12, 6), null, "推断：离块一格以上的空位返回 null");

  // 孤立单元格
  const g2 = grid(20, 10, (r, c) => r === 5 && c === 5);
  const b2 = inferBlock(g2, 5, 5);
  eq(b2, { r0: 5, c0: 5, r1: 5, c1: 5, single: true }, "推断：孤立单元格 single");

  // 封顶：300 行 × 50 列 = 15000 格，超过 5000 → 收缩到指针附近
  const g3 = grid(400, 60, (r, c) => r < 300 && c < 50);
  const b3 = inferBlock(g3, 150, 25);
  assert(!!b3?.capped, "推断：超过 5000 格标记 capped", b3);
  assert((b3!.r1 - b3!.r0 + 1) * (b3!.c1 - b3!.c0 + 1) <= 5000, "推断：封顶后不超过 5000 格", b3);
  assert(b3!.r0 <= 150 && 150 <= b3!.r1, "推断：封顶窗口覆盖指针行", b3);

  // 窗口限制：±200 行
  const g4 = grid(1000, 5, (r) => r >= 100 && r < 700); // 600 行 × 5 列
  const b4 = inferBlock(g4, 400, 2);
  assert(b4 != null && b4.r1 - b4.r0 + 1 <= 401, "推断：搜索窗口 ±200 行", b4);
}

function testHeaderDetect() {
  const vals = (data: Record<string, unknown>) => (r: number, c: number) => data[`${r},${c}`] ?? null;
  // 第一行全文本 + 下面有数字 → 表头
  const d1 = vals({ "0,0": "编号", "0,1": "金额", "1,0": 1, "1,1": 9.5, "2,0": 2, "2,1": 8 });
  assert(detectHeaderRow(d1, 0, 0, 1, 2) === true, "表头：文本行 + 下面有数字");
  // 第一行有数字 → 不是表头
  const d2 = vals({ "0,0": "编号", "0,1": 5, "1,0": 1, "1,1": 6 });
  assert(detectHeaderRow(d2, 0, 0, 1, 1) === false, "表头：第一行含数字不是表头");
  // 下面没有数字 → 不是表头
  const d3 = vals({ "0,0": "编号", "0,1": "名称", "1,0": "a", "1,1": "b" });
  assert(detectHeaderRow(d3, 0, 0, 1, 1) === false, "表头：下面没有数字不算表头");
  // 空表头行 → 不是表头
  const d4 = vals({ "1,0": 1 });
  assert(detectHeaderRow(d4, 0, 0, 1, 1) === false, "表头：第一行全空不算");
}

function testCooldown() {
  const cd = createCooldown();
  // 指针离开（没点任何东西）：60 秒冷却
  cd.markShown("k1", 1000);
  assert(cd.shownRecently("k1", 1000 + 59_999) === true, "冷却：离开后 60 秒内不自动出现");
  assert(cd.shownRecently("k1", 1000 + 60_001) === false, "冷却：离开后 60 秒过期");
  // 点了建议/关闭：5 分钟
  cd.markClicked("k3", 1000);
  assert(cd.shownRecently("k3", 1000 + 299_999) === true, "冷却：点击后 5 分钟内不再出现");
  assert(cd.shownRecently("k3", 1000 + 300_001) === false, "冷却：点击后 5 分钟过期");
  assert(!cd.isMuted("k1"), "冷却：没有静音过的键");
  cd.mute("k2");
  assert(cd.isMuted("k2") === true, "静音：本次打开期间不再出现");
  assert(cd.shownRecently("k2") === false, "静音键不算冷却");
  assert(cd.keys().includes("k2"), "keys() 包含静音键");
  cd.reset();
  assert(cd.shownRecently("k1", 2000) === false && !cd.isMuted("k2"), "reset 清空冷却和静音");
  for (let i = 0; i < 510; i++) cd.markShown(`key-${i}`, 1000 + i);
  assert(cd.keys().length <= 500, "冷却最多记 500 个键", cd.keys().length);
}

async function main() {
  testDelay();
  testColName();
  testSuggestions();
  testFocusDesc();
  testCellAtPoint();
  testInferBlock();
  testHeaderDetect();
  testCooldown();
  // 英文模式的冒烟：不逐句核译文，只确认英文下拿到的是英文、且没有漏成键名（键名会带点，一眼能看出来）
  setLangPref("en-US");
  const enChart = suggestionsFor({ kind: "chart", label: "月度 销售", ref: "@c1" } as any) as any[];
  const enLabels = enChart.map((x: any) => x.label).join("|");
  assert(/^[\x20-\x7e|]+$/.test(enLabels), `英文模式：建议标签全是英文（实际 ${enLabels}）`);
  assert(enChart.every((x: any) => !String(x.label).includes(".")), "英文模式：标签不是键名");
  const enPrompt = String(enChart.find((x: any) => x.id === "interpret")?.prompt ?? "");
  assert(/Explain/.test(enPrompt) && !/[\u4e00-\u9fff]/.test(enPrompt.replace(/月度 销售/g, "")), `英文模式：发给 AI 的话是英文且不带中文（实际 ${enPrompt}）`);
  setLangPref("zh-CN");

  console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
  if (fail) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
