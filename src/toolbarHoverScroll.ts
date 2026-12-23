// 工具栏溢出：钉住式「更多按钮」+ 平滑滚动（2026-12-24 主人定稿，替代 34b8208c 的右缘热区悬停）。
// 布局：[可滚内行（overflow hidden，无滚动条）] + [钉在最右的更多按钮（在滚动内容之外，永不被裁）]。
// 按钮只在内容溢出时出现；悬停按钮（短停留防误触）平滑滚到最右；点击在 最右/最左 间切换；
// 指针离开整条工具栏无条件平滑回 0（滚轮手动滚过的也一样）；工具栏弹窗开着时冻结自动滚动（关掉后补回位）。
// 纯逻辑 + 小状态机，Node 可单测；组件侧（App.tsx）只把 action 落到 DOM（启停 dwell 计时器、rAF 动画写 scrollLeft）。

/** 悬停「更多按钮」的停留时长（防误触） */
export const TB_BTN_DWELL_MS = 110;
/** 滚动动画时长（ease-out，绝不瞬移） */
export const TB_ANIM_MS = 220;

export function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/** 动画目标像素：end = 滚到最右，start = 回到最左 */
export function targetScroll(to: "end" | "start", scrollWidth: number, clientWidth: number): number {
  return to === "end" ? Math.max(0, scrollWidth - clientWidth) : 0;
}

export function isOverflowing(scrollWidth: number, clientWidth: number): boolean {
  return scrollWidth > clientWidth + 1;
}

export interface TbHoverState {
  /** 内行是否溢出（决定钉住按钮显隐） */
  overflowing: boolean;
  /** 工具栏弹窗是否打开（打开期间冻结自动滚动/自动回位） */
  popoverOpen: boolean;
  /** 指针当前是否在整条工具栏（含按钮列）上 */
  inside: boolean;
  /** 当前是否右对齐（点击切换方向 / 按钮图标 »↔« 的依据） */
  right: boolean;
}
/** 组件要落到 DOM 的动作：启停按钮悬停计时 / 启动回最左或到最右的动画 / 取消动画 */
export interface TbHoverAction {
  dwell?: "start" | "cancel";
  anim?: "end" | "start" | "cancel";
}
export type TbHoverEvent =
  | { type: "enter" }
  | { type: "leave" }
  | { type: "btnHover" }
  | { type: "btnLeave" }
  | { type: "btnClick" }
  | { type: "dwellDone" }
  | { type: "wheel" }
  | { type: "popover"; open: boolean }
  | { type: "overflow"; value: boolean };

/**
 * 状态迁移（纯函数）：
 *  - 不溢出：按钮不出现，一切惰性；溢出消失时取消全部并解除右对齐
 *  - 悬停按钮 dwellDone（且溢出、无弹窗、未右对齐）→ 滚到最右
 *  - 点击按钮：未右对齐 → 滚到最右；已右对齐 → 滚回最左（显式点击不受弹窗冻结限制）
 *  - 离开整条工具栏：无条件回 0（滚轮滚过的也一样）；弹窗开着时冻结，回位欠到关弹窗再补
 *  - 弹窗关掉：指针已不在工具栏上 → 补回位；还在 → 保持当前位置
 *  - 滚轮：手动接管，取消进行中的动画并解除右对齐（离开时反正无条件回 0）
 */
export function reduceTbHover(s: TbHoverState, e: TbHoverEvent): { state: TbHoverState; action: TbHoverAction } {
  switch (e.type) {
    case "enter":
      return { state: { ...s, inside: true }, action: {} };
    case "overflow": {
      const state = { ...s, overflowing: e.value };
      if (!e.value) return { state: { ...state, right: false }, action: { dwell: "cancel", anim: "cancel" } };
      return { state, action: {} };
    }
    case "btnHover": {
      if (!s.overflowing || s.popoverOpen || s.right) return { state: s, action: {} };
      return { state: s, action: { dwell: "start" } };
    }
    case "btnLeave":
      return { state: s, action: { dwell: "cancel" } };
    case "btnClick": {
      if (!s.overflowing) return { state: s, action: {} };
      if (s.right) return { state: { ...s, right: false }, action: { dwell: "cancel", anim: "start" } };
      return { state: { ...s, right: true }, action: { dwell: "cancel", anim: "end" } };
    }
    case "dwellDone": {
      if (s.overflowing && !s.popoverOpen && !s.right) return { state: { ...s, right: true }, action: { anim: "end" } };
      return { state: s, action: {} };
    }
    case "leave": {
      const state = { ...s, inside: false };
      if (s.popoverOpen) return { state, action: { dwell: "cancel" } };   // 冻结：回位欠到弹窗关闭
      return { state: { ...state, right: false }, action: { dwell: "cancel", anim: "start" } };
    }
    case "popover": {
      if (e.open) return { state: { ...s, popoverOpen: true }, action: { dwell: "cancel", anim: "cancel" } };
      if (!s.inside) return { state: { ...s, popoverOpen: false, right: false }, action: { anim: "start" } };  // 补欠下的回位（已在 0 位时动画自动跳过）
      return { state: { ...s, popoverOpen: false }, action: {} };
    }
    case "wheel":
      return { state: { ...s, right: false }, action: { anim: "cancel" } };
  }
}
