// 工具栏悬停自动滚动（2026-12-23 主人定稿，替代折叠/滚动两模式）：纯逻辑 + 状态机 + 接线回归
// 运行：pnpm exec tsx scripts/test-toolbar-overflow.ts
import { readFileSync } from "node:fs";
import {
  TB_HOVER_ZONE, TB_DWELL_MS, TB_ANIM_MS,
  inRightZone, easeOutCubic, targetScroll, isOverflowing, reduceTbHover,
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
assert(TB_HOVER_ZONE === 0.25, "热区 = 可见宽度的 25%");
assert(TB_DWELL_MS === 130, "停留 130ms（快速扫过不误触）");
assert(TB_ANIM_MS === 220, "动画 220ms ease-out");
{
  const rect = { left: 100, width: 400 };   // 热区从 x=400 起（左缘 + 75%）
  assert(!inRightZone(399, rect) && inRightZone(400, rect) && inRightZone(500, rect), "右缘热区判定（75% 分界）");
}
assert(easeOutCubic(0) === 0 && easeOutCubic(1) === 1 && easeOutCubic(0.5) > 0.5, "ease-out 插值：起点 0、终点 1、前快后慢");
assert(targetScroll("end", 900, 500) === 400, "滚到最右 = scrollWidth - clientWidth");
assert(targetScroll("end", 300, 500) === 0, "内容放得下时目标为 0");
assert(targetScroll("start", 900, 500) === 0, "回到最左 = 0");
assert(isOverflowing(502, 500) && !isOverflowing(501, 500) && !isOverflowing(500, 500), "溢出判定留 1px 容差");

/* ---------- 2) 状态机 ---------- */
const IDLE: TbHoverState = { phase: "idle", overflowing: false, popoverOpen: false, inside: false };
const RECT = { left: 0, width: 400 };       // 热区 x>=300
const run = (s: TbHoverState, e: TbHoverEvent) => reduceTbHover(s, e);
const zone = { type: "move", x: 350, rect: RECT } as const;
const out = { type: "move", x: 100, rect: RECT } as const;

{
  // 不溢出：全程惰性
  const r = run(IDLE, zone);
  assert(r.state.phase === "idle" && Object.keys(r.action).length === 0, "不溢出：悬停热区无任何行为");
  const r2 = run({ ...IDLE, overflowing: true, popoverOpen: true, inside: true }, zone);
  assert(r2.state.phase === "idle" && Object.keys(r2.action).length === 0, "弹层开着：热区悬停被冻结");
}
{
  // 进入热区 -> 停留 -> 滚到最右
  let s = { ...IDLE, overflowing: true };
  let r = run(s, zone);
  s = r.state;
  assert(s.phase === "dwelling" && r.action.dwell === "start", "进热区：启动停留计时");
  r = run(s, { type: "move", x: 380, rect: RECT });
  assert(r.state.phase === "dwelling" && !r.action.dwell, "热区内继续移动：计时保持");
  r = run(s, { type: "dwellDone" });
  assert(r.state.phase === "right" && r.action.anim === "end", "停留期满：滚到最右");
  s = r.state;
  r = run(s, out);
  assert(r.state.phase === "right" && Object.keys(r.action).length === 0, "右对齐后移出热区但未离开：保持右对齐");
  r = run(r.state, { type: "leave" });
  assert(r.state.phase === "idle" && r.state.inside === false && r.action.anim === "start", "离开整条工具栏：滚回最左");
}
{
  // 热区里没停够就离开 -> 取消停留，不滚
  let s = { ...IDLE, overflowing: true };
  let r = run(s, zone);
  r = run(r.state, { type: "leave" });
  assert(r.state.phase === "idle" && r.action.dwell === "cancel" && !r.action.anim, "停留期内离开：只取消计时，无动画");
}
{
  // 快速扫过（进热区又立刻出去再进来）：重新计时
  let s = { ...IDLE, overflowing: true };
  s = run(s, zone).state;
  s = run(s, out).state;
  const r = run(s, zone);
  assert(r.state.phase === "dwelling" && r.action.dwell === "start", "扫过再回来：重新计时");
}
{
  // 弹层打开打断一切；关掉后按指针位置补课
  let s: TbHoverState = { ...IDLE, overflowing: true };
  s = run(s, zone).state;                       // dwelling
  let r = run(s, { type: "popover", open: true });
  assert(r.state.phase === "idle" && r.state.popoverOpen && r.action.dwell === "cancel", "弹层打开：取消停留计时");
  s = r.state;
  r = run(s, { type: "dwellDone" });
  assert(r.state.phase === "idle" && Object.keys(r.action).length === 0, "弹层开着时 dwellDone 不触发滚动");
  s = run(s, { type: "popover", open: false }).state;
  r = run(s, { type: "dwellDone" });
  assert(r.state.phase === "dwelling" || r.state.phase === "idle", "弹层关掉后恢复常规迁移");
}
{
  // 右对齐 + 弹层打开（点开的是被显示出来的按钮）：保持右对齐；期间离开不滚；关掉后补回位
  let s: TbHoverState = { ...IDLE, overflowing: true };
  s = run(s, zone).state;
  s = run(s, { type: "dwellDone" }).state;      // right
  let r = run(s, { type: "popover", open: true });
  assert(r.state.phase === "right" && r.action.anim === "cancel", "右对齐时开弹层：取消动画、保持位置");
  s = r.state;
  r = run(s, { type: "leave" });
  assert(r.state.phase === "right" && r.state.inside === false && Object.keys(r.action).length === 0, "弹层开着时离开工具栏：不滚（欠着回位）");
  r = run(r.state, { type: "popover", open: false });
  assert(r.action.anim === "start" && r.state.phase === "right", "弹层关掉：补一次回位动画");
  s = r.state;
  // 指针还在条上时关掉弹层：保持右对齐不回位
  let s2: TbHoverState = { ...IDLE, overflowing: true, inside: true };
  s2 = run(s2, zone).state;
  s2 = run(s2, { type: "dwellDone" }).state;
  const r2 = run(s2, { type: "popover", open: false });
  assert(r2.state.phase === "right" && Object.keys(r2.action).length === 0, "指针仍在条上时关弹层：保持右对齐");
}
{
  // 滚轮手动滚动：取消动画
  let s: TbHoverState = { ...IDLE, overflowing: true };
  s = run(s, zone).state;
  s = run(s, { type: "dwellDone" }).state;      // right（动画进行中）
  const r = run(s, { type: "wheel" });
  assert(r.action.anim === "cancel" && r.state.phase === "idle", "滚轮手动滚动：取消动画、解除右对齐");
}
{
  // 溢出消失（窗口变宽/功能减少）：全部取消归位
  let s: TbHoverState = { ...IDLE, overflowing: true };
  s = run(s, zone).state;
  s = run(s, { type: "dwellDone" }).state;
  const r = run(s, { type: "overflow", value: false });
  assert(r.state.phase === "idle" && r.action.dwell === "cancel" && r.action.anim === "cancel", "不再溢出：取消一切、回 idle");
}

/* ---------- 3) 接线断言（源码级） ---------- */
const app = src("../src/App.tsx");
const css = src("../src/App.css");
const uiPrefs = src("../src/uiPrefs.ts");
const settings = src("../src/modals/SettingsModal.tsx");
assert(app.includes("reduceTbHover(tbHoverRef.current, e)") && app.includes("TB_DWELL_MS") && app.includes("TB_ANIM_MS"), "App.tsx 接入悬停滚动状态机与常量");
assert(app.includes('onPointerEnter={tbOnPointerEnter}') && app.includes('onPointerMove={tbOnPointerMove}') && app.includes('onPointerLeave={tbOnPointerLeave}'), "actionbar 挂指针三事件");
assert(app.includes('addEventListener("wheel", onWheel, { passive: false })'), "滚轮转横向滚动（非 passive 才能 preventDefault）");
assert(app.includes("tbDispatch({ type: \"popover\", open: !!pop })"), "弹层开/关喂给状态机（冻结自动滚动）");
assert(app.includes('setProperty("--agent-top"'), "保留 --agent-top 动态侧栏顶（603839a7）");
assert(!app.includes("toolbarChildren") && !app.includes("tb-more") && !app.includes("tb-wrap") && !app.includes('kind === "more"'), "折叠/更多模式已整体移除");
assert(!uiPrefs.includes("toolbarOverflow") && !settings.includes("toolbarOverflow"), "uiPrefs 与设置页已无 toolbarOverflow 字段/档位");
assert(/\.actionbar \{[^}]*flex-wrap: nowrap/.test(css) && /\.actionbar \{[^}]*overflow: hidden/.test(css), "actionbar 单行 nowrap + overflow hidden（无滚动条）");
assert(css.includes(".actionbar::-webkit-scrollbar { display: none"), "webkit 滚动条隐藏兜底");
assert(css.includes("top: var(--agent-top, calc("), "侧栏/元数据面板 top 仍走 --agent-top（保留公式兜底）");
assert(!css.includes(".tb-more-grid") && !css.includes(".tb-fade") && !css.includes(".tb-wrap"), "旧折叠/滚动模式样式已清除");
assert(tIn("zh-CN", "settings.toolbarOverflow") === "settings.toolbarOverflow" && tIn("en-US", "settings.toolbarOverflow") === "settings.toolbarOverflow", "设置档位文案已移除（取不到回退键名）");
assert(tIn("zh-CN", "app.toolbar.more") === "app.toolbar.more" && tIn("zh-CN", "app.toolbar.scrollLeft") === "app.toolbar.scrollLeft", "更多/滚动按钮文案已移除");

console.log(`\n===== ${ok} 项通过，${fail} 项失败 =====`);
process.exit(fail ? 1 : 0);
