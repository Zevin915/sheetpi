// 工具栏溢出（折叠 / 滚动 / 侧栏 top 跟随）纯逻辑 + 接线回归（2026-12-23）
// 运行：pnpm exec tsx scripts/test-toolbar-overflow.ts
import { createElement, Fragment } from "react";
import { readFileSync } from "node:fs";
import {
  computeCollapseLayout, scrollStep, hasScrollLeft, hasScrollRight,
  flattenToolbar, toolbarSignature, shortLabel,
} from "../src/toolbarOverflow";
import { DEFAULT_UI, loadUiPrefs } from "../src/uiPrefs";
import { tIn } from "../src/i18n";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const J = (x: any) => JSON.stringify(x);
const items = (spec: [number, boolean?][]) => spec.map(([width, sep]) => ({ width, sep: !!sep }));

/* ---------- 1) computeCollapseLayout：折叠排布 ---------- */
assert(J(computeCollapseLayout(items([[30], [9, true], [30]]), 100, 34)) === J({ visibleCount: 3, more: false }), "all-fit: show all, no more");
assert(J(computeCollapseLayout(items([[30], [9, true], [30]]), 100, 34)) === J({ visibleCount: 3, more: false }), "边界：总和<=容器宽 不出「更多」");
assert(J(computeCollapseLayout(items([[30], [9, true], [30]]), 100, 34, 0)) === J({ visibleCount: 3, more: false }), "gap=0 时同上");
{
  // container 80, reserve 34 -> usable 46: 30+9=39 fits, +30=69 over -> cut at sep, trailing sep hidden -> 1
  const r = computeCollapseLayout(items([[30], [9, true], [30], [30]]), 80, 34);
  assert(r.visibleCount === 1 && r.more === true, `放不下：截断并隐藏悬空分隔线（实际 ${J(r)}）`);
}
{
  // 放得下 2 个按钮（30+30=60<=66），后面跟不上的条目 → 2 显
  const r = computeCollapseLayout(items([[30], [30], [30], [30]]), 100, 34);
  assert(r.visibleCount === 2 && r.more === true, `按顺序取前缀：能放 2 个（实际 ${J(r)}）`);
}
{
  const r = computeCollapseLayout(items([[30], [30]]), 20, 34);
  assert(r.visibleCount === 0 && r.more === true, `容器过窄：一个都放不下，只剩「更多」（实际 ${J(r)}）`);
}
{
  // gap 计入：30 + gap10 + 30 = 70；容器 65、预留 30 → 可用 35 → 只能放 1 个
  const r = computeCollapseLayout(items([[30], [30]]), 65, 30, 10);
  assert(r.visibleCount === 1 && r.more === true, `gap 计入总宽（实际 ${J(r)}）`);
}
{
  // 连续分隔线 + 末尾分隔线：截断后都收掉
  const r = computeCollapseLayout(items([[20], [9, true], [9, true], [20], [20]]), 50, 30);
  assert(r.visibleCount === 1 && r.more === true, `悬空多级分隔线全部隐藏（实际 ${J(r)}）`);
}
assert(J(computeCollapseLayout([], 100, 34)) === J({ visibleCount: 0, more: false }), "空条目表：不崩、不出「更多」");

/* ---------- 2) 滚动模式辅助 ---------- */
assert(scrollStep(500) === 350, "滚动步长 = 可见宽 70%（500 → 350）");
assert(scrollStep(100) === 120, "滚动步长下限 120px");
assert(hasScrollRight(0, 500, 800) === true, "右边还有内容 → 显示 »");
assert(hasScrollRight(300, 500, 800) === false, "已滚到最右 → 隐藏 »");
assert(hasScrollRight(200, 500, 800) === true, "滚到一半 → 仍显示 »");
assert(hasScrollLeft(0) === false, "最左 → 不显示 «");
assert(hasScrollLeft(3) === true, "向右滚过 → 显示 «");

/* ---------- 3) flattenToolbar：JSX 拍平、分隔线、标签、同一份元素 ---------- */
{
  const B = (title: string) => createElement("button", { title });
  const SAVED = "\u4fdd\u5b58\uff08\u2318S\uff09";   // 保存（⌘S）
  const tree = createElement(Fragment, null,
    B("\u65b0\u5efa\uff08\u2318N\uff09"),          // 新建（⌘N）
    false, null,
    createElement(Fragment, null,
      B(SAVED),
      createElement("span", { className: "sep" }),
      createElement(Fragment, null, B("\u52a0\u7c97"), B("\u659c\u4f53"))),
    createElement("span", { className: "fb-sep" }),
    createElement("select", { title: "\u5b57\u4f53" }),
  );
  const list = flattenToolbar(tree);
  assert(list.length === 7, `Fragment 递归拍平 + 忽略 false/null：7 项（实际 ${list.length}）`);
  assert(list.map((x) => x.sep).join(",") === "false,false,true,false,false,true,false", "分隔线（.sep/.fb-sep）识别正确");
  assert(list.map((x) => x.key).join(",") === "tb0,tb1,tb2,tb3,tb4,tb5,tb6", "key 按顺序稳定生成");
  assert(list[0].short.startsWith("\u65b0\u5efa") && !list[0].short.includes("\u2318"), `短标签截到全角括号前（实际「${list[0].short}」）`);
  assert(list[1].label === SAVED && list[1].short === "\u4fdd\u5b58", "label 存完整 title，short 存短名");
  assert(list[6].label === "\u5b57\u4f53" && list[6].short === "\u5b57\u4f53", "select 同样取 title");
  assert(list[1].el === tree.props.children[3].props.children[0] && list[3].el === tree.props.children[3].props.children[2].props.children[0], "元素原样保留（同一份 React 元素，非重建）");
  assert(shortLabel("\u683c\u5f0f\u5237\uff1a\u5148\u9009\u6e90\u5355\u5143\u683c") === "\u683c\u5f0f\u5237", "shortLabel 截到全角冒号前");
  assert(shortLabel("\u6ca1\u6709\u6807\u70b9") === "\u6ca1\u6709\u6807\u70b9", "shortLabel 无标点原样");
}

/* ---------- 4) toolbarSignature ---------- */
{
  const list = flattenToolbar(createElement(Fragment, null,
    createElement("button", { title: "\u4fdd\u5b58" }),
    createElement("span", { className: "sep" })));
  const a = toolbarSignature(list, "zh-CN", "normal", "collapse");
  assert(a === toolbarSignature(list, "zh-CN", "normal", "collapse"), "签名稳定");
  assert(a !== toolbarSignature(list, "en-US", "normal", "collapse"), "语言变 → 签名变");
  assert(a !== toolbarSignature(list, "zh-CN", "large", "collapse"), "图标大小变 → 签名变");
  assert(a !== toolbarSignature(list, "zh-CN", "normal", "scroll"), "溢出模式变 → 签名变");
  const list2 = flattenToolbar(createElement(Fragment, null, createElement("button", { title: "\u4fdd\u5b58" })));
  assert(a !== toolbarSignature(list2, "zh-CN", "normal", "collapse"), "条目集合变 → 签名变");
}

/* ---------- 5) uiPrefs：默认折叠、旧存档/非法值回落 ---------- */
assert(DEFAULT_UI.toolbarOverflow === "collapse", "\u9ed8\u8ba4\u5c31\u662f\u300c\u6298\u53e0\u300d");
{
  const store: Record<string, string> = {};
  (globalThis as any).localStorage = {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => { store[k] = v; },
    removeItem: (k: string) => { delete store[k]; },
  };
  store["sheetpi.ui"] = "{}";
  assert(loadUiPrefs().toolbarOverflow === "collapse", "旧存档（无此字段）→ collapse");
  store["sheetpi.ui"] = JSON.stringify({ toolbarOverflow: "scroll" });
  assert(loadUiPrefs().toolbarOverflow === "scroll", "合法值 scroll 原样保留");
  store["sheetpi.ui"] = JSON.stringify({ toolbarOverflow: "wrap" });
  assert(loadUiPrefs().toolbarOverflow === "collapse", "非法值 → collapse");
}

/* ---------- 6) 接线断言（源码级） ---------- */
const app = src("../src/App.tsx");
const settings = src("../src/modals/SettingsModal.tsx");
const css = src("../src/App.css");
assert(app.includes("computeCollapseLayout(") && app.includes("flattenToolbar(toolbarChildren)"), "App.tsx 接入纯逻辑模块");
assert(app.includes("data-tb-key") && app.includes("tb-more-btn") && app.includes('pop.kind === "more"'), "App.tsx 有折叠模式：data-tb-key / 更多按钮 / 更多弹层");
assert(app.includes("tb-fade") && app.includes("tb-scroll-btn") && app.includes('" tb-scroll"'), "App.tsx 有滚动模式：渐隐 / «» 按钮 / tb-scroll 类");
assert(app.includes("addEventListener(\"wheel\", onWheel, { passive: false })"), "滚轮转横向滚动（非 passive 才能 preventDefault）");
assert(app.includes('setProperty("--agent-top"') && app.includes("titlebarRef") && app.includes("actionbarRef"), "App.tsx 量顶栏写入 --agent-top");
assert(settings.includes("toolbarOverflow") && settings.includes('updateUiPrefs({ toolbarOverflow: "collapse" })') && settings.includes('updateUiPrefs({ toolbarOverflow: "scroll" })'), "设置 → 功能显示 有 折叠/滚动 档位");
assert(css.includes(".actionbar > * { flex: none; }") && /\.actionbar \{[^}]*flex-wrap: nowrap/.test(css), "actionbar 永不换行 + 子项不压缩");
assert(css.includes(".actionbar.tb-scroll::-webkit-scrollbar { display: none"), "滚动条完全隐藏");
assert(css.includes(".tb-fade-r.on") && css.includes(".tb-more-grid"), "滚动渐隐 / 更多网格样式在位");
assert(css.includes("top: var(--agent-top, calc("), "侧栏/元数据面板 top 优先走 --agent-top（保留公式兜底）");
assert(css.includes(".app.minimal .agent-sidebar { top: var(--agent-top, calc("), "极简模式也走 --agent-top（无工具栏时落到标题栏底）");
assert(tIn("zh-CN", "settings.toolbarOverflow") !== "settings.toolbarOverflow" && tIn("en-US", "settings.toolbarOverflow") !== "settings.toolbarOverflow", "设置文案双语齐");
assert(tIn("zh-CN", "app.toolbar.more") !== "app.toolbar.more" && tIn("en-US", "app.toolbar.more") !== "app.toolbar.more", "更多/滚动按钮文案双语齐");
assert(tIn("zh-CN", "app.toolbar.scrollLeft") !== "app.toolbar.scrollLeft" && tIn("zh-CN", "app.toolbar.scrollRight") !== "app.toolbar.scrollRight", "滚动按钮 aria 文案在位");

console.log(`\n===== ${ok} 项通过，${fail} 项失败 =====`);
process.exit(fail ? 1 : 0);
