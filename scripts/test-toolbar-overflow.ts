// 工具栏钉住式「更多按钮」+ 平滑滚动（2026-12-24 主人定稿，替代右缘热区悬停）：纯逻辑 + 状态机 + 接线回归
// 运行：pnpm exec tsx scripts/test-toolbar-overflow.ts
import { readFileSync } from "node:fs";
import {
  TB_BTN_DWELL_MS, TB_ANIM_MS,
  easeOutCubic, targetScroll, isOverflowing, reduceTbHover,
  type TbHoverState, type TbHoverEvent,
} from "../src/toolbarHoverScroll";
import { tIn } from "../src/i18n";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

/* ---------- 1) 常量与几何 ---------- */
assert(TB_BTN_DWELL_MS === 110, "按钮悬停停留 110ms（防误触）");
assert(TB_ANIM_MS === 220, "动画 220ms ease-out");
assert(easeOutCubic(0) === 0 && easeOutCubic(1) === 1 && easeOutCubic(0.5) > 0.5, "ease-out 插值：起点 0、终点 1、前快后慢");
assert(targetScroll("end", 900, 500) === 400, "滚到最右 = scrollWidth - clientWidth");
assert(targetScroll("end", 300, 500) === 0, "内容放得下时目标为 0");
assert(targetScroll("start", 900, 500) === 0, "回到最左 = 0");
assert(isOverflowing(502, 500) && !isOverflowing(501, 500) && !isOverflowing(500, 500), "溢出判定留 1px 容差");

/* ---------- 2) 状态机 ---------- */
const IDLE: TbHoverState = { overflowing: false, popoverOpen: false, inside: false, right: false };
const run = (s: TbHoverState, e: TbHoverEvent) => reduceTbHover(s, e);
const ON: TbHoverState = { ...IDLE, overflowing: true, inside: true };

{
  // 不溢出：按钮不存在，一切惰性
  const r1 = run(IDLE, { type: "btnHover" });
  const r2 = run(IDLE, { type: "btnClick" });
  const r3 = run(IDLE, { type: "dwellDone" });
  assert(Object.keys(r1.action).length === 0 && Object.keys(r2.action).length === 0 && Object.keys(r3.action).length === 0, "不溢出：悬停/点击/停留全部惰性");
  const r4 = run(ON, { type: "overflow", value: false });
  assert(r4.state.overflowing === false && r4.state.right === false && r4.action.dwell === "cancel" && r4.action.anim === "cancel", "溢出消失：取消全部并解除右对齐");
}
{
  // 悬停按钮 -> 停留 -> 滚到最右
  let r = run(ON, { type: "btnHover" });
  assert(r.action.dwell === "start", "悬停按钮：启动停留计时");
  r = run(r.state, { type: "dwellDone" });
  assert(r.state.right === true && r.action.anim === "end", "停留期满：平滑滚到最右");
  r = run(r.state, { type: "btnHover" });
  assert(Object.keys(r.action).length === 0, "已右对齐再悬停：无事可做");
}
{
  // 停留期内移开按钮：只取消计时，不滚
  let r = run(ON, { type: "btnHover" });
  r = run(r.state, { type: "btnLeave" });
  assert(r.action.dwell === "cancel" && !r.action.anim && r.state.right === false, "停留期内离开按钮：取消计时、无动画");
}
{
  // 点击切换：左 -> 右 -> 左
  let r = run(ON, { type: "btnClick" });
  assert(r.state.right === true && r.action.anim === "end", "点击（未右对齐）：滚到最右");
  r = run(r.state, { type: "btnClick" });
  assert(r.state.right === false && r.action.anim === "start", "再点（已右对齐）：滚回最左");
}
{
  // 离开整条工具栏：无条件回 0（右对齐状态与滚轮滚过的都一样）
  let r = run({ ...ON, right: true }, { type: "leave" });
  assert(r.state.right === false && r.state.inside === false && r.action.anim === "start", "右对齐状态离开：回最左");
  let s = run(ON, { type: "wheel" }).state;          // 手动滚过（right 解除）
  r = run(s, { type: "leave" });
  assert(r.action.anim === "start" && r.state.right === false, "滚轮滚过后离开：同样回最左");
}
{
  // 滚轮：手动接管，取消动画
  let s = run(ON, { type: "btnHover" }).state;
  s = run(s, { type: "dwellDone" }).state;           // right，动画进行中
  const r = run(s, { type: "wheel" });
  assert(r.action.anim === "cancel" && r.state.right === false, "滚轮手动滚动：取消动画、解除右对齐");
}
{
  // 弹窗冻结：打开取消一切；期间 dwellDone/leave 都不动；关掉后按指针位置处理
  let s = run(ON, { type: "btnHover" }).state;       // dwelling
  let r = run(s, { type: "popover", open: true });
  assert(r.state.popoverOpen && r.action.dwell === "cancel" && r.action.anim === "cancel", "弹窗打开：取消停留计时与动画");
  s = r.state;
  r = run(s, { type: "dwellDone" });
  assert(Object.keys(r.action).length === 0 && r.state.right === false, "弹窗开着 dwellDone 不触发滚动");
  r = run(s, { type: "leave" });
  assert(r.state.inside === false && r.action.dwell === "cancel" && !r.action.anim, "弹窗开着离开工具栏：不滚（欠着回位）");
  r = run(r.state, { type: "popover", open: false });
  assert(r.action.anim === "start" && r.state.right === false, "弹窗关掉（指针已离开）：补一次回位");
  // 指针还在工具栏上时关掉弹窗：保持当前位置
  let s2 = run(ON, { type: "btnClick" }).state;      // right
  s2 = run(s2, { type: "popover", open: true }).state;
  const r2 = run(s2, { type: "popover", open: false });
  assert(r2.state.right === true && Object.keys(r2.action).length === 0, "指针仍在工具栏上时关弹窗：保持右对齐");
}

/* ---------- 3) 接线断言（源码级） ---------- */
const app = src("../src/App.tsx");
const css = src("../src/App.css");
const uiPrefs = src("../src/uiPrefs.ts");
const settings = src("../src/modals/SettingsModal.tsx");
assert(app.includes("reduceTbHover(prev, e)") && app.includes("TB_BTN_DWELL_MS") && app.includes("TB_ANIM_MS"), "App.tsx 接入状态机与常量");
assert(app.includes('className="tb-wrap" ref={tbWrapRef}') && app.includes("tb-more-btn") && app.includes('title={tr("app.toolbar.more")}'), "钉住式更多按钮在滚动内容之外（.tb-wrap 内）");
assert(app.includes('onClick={tbOnBtnClick}') && app.includes('onPointerEnter={tbOnBtnEnter}') && app.includes("{tbRight ? \"\u00ab\" : \"\u00bb\"}"), "按钮：点击切换 + 悬停计时 + 图标随方向翻转");
assert(app.includes('onPointerEnter={tbOnEnter}') && app.includes('onPointerLeave={tbOnLeave}'), "整条工具栏挂进出事件（离开无条件回 0）");
assert(app.includes('addEventListener("wheel", onWheel, { passive: false })'), "滚轮转横向滚动（非 passive 才能 preventDefault）");
assert(app.includes('tbDispatch({ type: "popover", open: !!pop })'), "弹窗开/关喂给状态机（冻结自动滚动）");
assert(app.includes("const barEl = tbWrapRef.current;") && app.includes('setProperty("--agent-top"'), "--agent-top 量外层 .tb-wrap 底边（含按钮列）");
assert(app.includes("Object.keys(ALL_ON).map((k) => (features[k] !== false"), "溢出标记跟随功能开关/语言/图标大小签名");
assert(!app.includes("TB_HOVER_ZONE") && !app.includes("inRightZone") && !app.includes('type: "move"'), "右缘热区悬停逻辑已整体移除");
assert(!uiPrefs.includes("toolbarOverflow") && !settings.includes("toolbarOverflow"), "uiPrefs 与设置页无 toolbarOverflow 残留");
assert(/\.tb-wrap \{[^}]*border-bottom: 1px solid var\(--border\)/.test(css), "底边框在外层 .tb-wrap（按钮列与内行同一条线）");
assert(/\.tb-wrap > \.actionbar \{[^}]*overflow: hidden/.test(css) && css.includes(".tb-wrap > .actionbar::-webkit-scrollbar { display: none"), "内行 overflow hidden 无滚动条");
assert(/\.tb-wrap > \.actionbar \{[^}]*flex: 1 1 auto/.test(css), "内行 flex:1 占满、按钮列钉在最右");
assert(css.includes(".app.minimal .tb-wrap { display: none; }"), "极简模式整行（含外层）隐藏");
assert(css.includes(".tb-more-btn:hover { background: var(--surface-2); }"), "按钮悬停态与 icon-btn 一致");
assert(tIn("zh-CN", "app.toolbar.more") === "\u66f4\u591a\u6309\u94ae" && tIn("en-US", "app.toolbar.more") === "More buttons", "按钮文案双语：更多按钮 / More buttons");

console.log(`\n===== ${ok} 项通过，${fail} 项失败 =====`);
process.exit(fail ? 1 : 0);
