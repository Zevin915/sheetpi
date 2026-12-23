// 工具栏悬停自动滚动（2026-12-23 主人定稿，替代 603839a7 的折叠/滚动两模式）。
// 纯逻辑 + 小状态机，Node 可单测：
//  - 常量：右缘热区比例 / 停留时长 / 动画时长
//  - inRightZone / easeOutCubic / targetScroll / isOverflowing：几何与插值
//  - reduceTbHover：指针进出热区、停留完成、离开工具栏、弹层开关、滚轮、溢出变化的状态迁移
// 组件侧（App.tsx）只负责把 action 落到 DOM：启停 dwell 计时器、rAF 动画写 scrollLeft。

/** 右缘热区占工具栏可见宽度的比例 */
export const TB_HOVER_ZONE = 0.25;
/** 指针在热区停留多久才触发滚动（快速扫过不误触） */
export const TB_DWELL_MS = 130;
/** 滚动动画时长（ease-out，绝不瞬移） */
export const TB_ANIM_MS = 220;

export function inRightZone(clientX: number, rect: { left: number; width: number }): boolean {
  return clientX >= rect.left + rect.width * (1 - TB_HOVER_ZONE);
}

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

export type TbPhase = "idle" | "dwelling" | "right";
export interface TbHoverState {
  phase: TbPhase;
  overflowing: boolean;
  popoverOpen: boolean;
  /** 指针当前是否在整条工具栏上（弹层关掉后要据此决定是否补回位动画） */
  inside: boolean;
}
/** 组件要落到 DOM 的动作：启停停留计时 / 启动回最左或到最右的动画 / 取消动画 */
export interface TbHoverAction {
  dwell?: "start" | "cancel";
  anim?: "end" | "start" | "cancel";
}
export type TbHoverEvent =
  | { type: "move"; x: number; rect: { left: number; width: number } }
  | { type: "leave" }
  | { type: "dwellDone" }
  | { type: "wheel" }
  | { type: "popover"; open: boolean }
  | { type: "overflow"; value: boolean };

/**
 * 状态迁移（纯函数）：
 *  - move 进入右缘热区且溢出 → dwelling（启动停留计时）；快速扫过（没停够就离开热区）→ 取消
 *  - dwelling 停留期满（dwellDone）→ right（滚到最右）
 *  - right 期间指针在条上任何位置都保持右对齐；离开整条工具栏 → 回最左
 *  - 弹层开着：冻结一切自动滚动（滚动事件会关掉弹层）；离开时的回位欠着，等弹层关掉再补
 *  - 滚轮手动滚动：取消进行中的动画（手动优先）
 *  - 不溢出：全程惰性（无任何悬停行为）
 */
export function reduceTbHover(s: TbHoverState, e: TbHoverEvent): { state: TbHoverState; action: TbHoverAction } {
  switch (e.type) {
    case "overflow": {
      const state = { ...s, overflowing: e.value };
      if (!e.value) return { state: { ...state, phase: "idle" }, action: { dwell: "cancel", anim: "cancel" } };
      return { state, action: {} };
    }
    case "popover": {
      if (e.open) {
        const phase: TbPhase = s.phase === "dwelling" ? "idle" : s.phase;
        return { state: { ...s, popoverOpen: true, phase }, action: { dwell: "cancel", anim: "cancel" } };
      }
      // 弹层关掉：若右对齐期间指针已离开工具栏（回位被冻结欠下），补一次回位
      if (!s.inside && s.phase === "right") return { state: { ...s, popoverOpen: false }, action: { anim: "start" } };
      return { state: { ...s, popoverOpen: false }, action: {} };
    }
    case "move": {
      const state = { ...s, inside: true };
      if (!s.overflowing) return { state: { ...state, phase: "idle" }, action: {} };
      if (s.popoverOpen) return { state, action: {} };
      if (inRightZone(e.x, e.rect)) {
        if (s.phase === "idle") return { state: { ...state, phase: "dwelling" }, action: { dwell: "start" } };
        return { state, action: {} };   // dwelling 继续等；right 保持
      }
      if (s.phase === "dwelling") return { state: { ...state, phase: "idle" }, action: { dwell: "cancel" } };
      return { state, action: {} };     // right：指针仍在条上就保持右对齐
    }
    case "dwellDone": {
      if (s.phase === "dwelling" && s.overflowing && !s.popoverOpen)
        return { state: { ...s, phase: "right" }, action: { anim: "end" } };
      return { state: s, action: {} };
    }
    case "leave": {
      const state = { ...s, inside: false };
      if (s.phase === "dwelling") return { state: { ...state, phase: "idle" }, action: { dwell: "cancel" } };
      if (s.phase === "right") {
        if (s.popoverOpen) return { state, action: {} };   // 弹层开着：不能滚，欠着回位
        return { state: { ...state, phase: "idle" }, action: { anim: "start" } };
      }
      return { state: { ...state, phase: "idle" }, action: {} };
    }
    case "wheel": {
      // 手动滚动接管：取消进行中的动画；dwelling 保留（停下后仍会触发），right 解除
      return { state: { ...s, phase: s.phase === "dwelling" ? "dwelling" : "idle" }, action: { anim: "cancel" } };
    }
  }
}
