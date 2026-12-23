// 工具栏溢出布局（2026-12-23 主人设计）：纯逻辑 + 把工具栏 JSX 拍平成元素表。
//  - computeCollapseLayout：折叠模式下按容器宽度与各条目（含分隔线）宽度，算从左侧起能放下多少条；
//    放不下的尾部落进「更多」；可见前缀末尾的悬空分隔线一并隐藏。
//  - scrollStep / hasScrollLeft / hasScrollRight：滚动模式的步长与两侧可滚判定。
//  - flattenToolbar：把工具栏 JSX 拍平（递归 Fragment），每条对应一个 DOM 元素；
//    折叠后隐藏的条目在「更多」弹层里复用同一份 React 元素，onClick/disabled 等状态天然同步。
import { Fragment, isValidElement, type ReactElement, type ReactNode } from "react";

export interface ToolbarItem {
  key: string;
  sep: boolean;
  /** 完整 title / aria-label（弹层里做 tooltip） */
  label: string;
  /** 给弹层网格用的短标签：取 title 第一个 ： / : / （ 之前 */
  short: string;
  el: ReactElement<any>;
}

export function shortLabel(title: string): string {
  const i = title.search(/[：:（(]/);
  return (i > 0 ? title.slice(0, i) : title).trim();
}

export function flattenToolbar(children: ReactNode): ToolbarItem[] {
  const out: ToolbarItem[] = [];
  const walk = (c: ReactNode) => {
    if (c == null || typeof c === "boolean" || typeof c === "string" || typeof c === "number") return;
    if (Array.isArray(c)) { for (const k of c) walk(k); return; }
    if (!isValidElement(c)) return;
    if (c.type === Fragment) { walk((c.props as any).children); return; }
    const props = c.props as any;
    const cls = typeof props.className === "string" ? props.className : "";
    const sep = c.type === "span" && /(^|\s)(sep|fb-sep)(\s|$)/.test(cls);
    const raw = typeof props.title === "string" && props.title
      ? props.title
      : typeof props["aria-label"] === "string" && props["aria-label"]
        ? props["aria-label"]
        : "";
    out.push({
      key: `tb${out.length}`, sep, label: sep ? "" : raw,
      short: sep ? "" : (shortLabel(raw) || raw), el: c as ReactElement<any>,
    });
  };
  walk(children);
  return out;
}

/** 布局签名：语言 / 图标大小 / 溢出模式 / 条目序列（标签与顺序）任一变化都要重新量宽 */
export function toolbarSignature(items: ToolbarItem[], lang: string, iconSize: string, mode: string): string {
  return [lang, iconSize, mode, ...items.map((i) => i.label)].join("|");
}

export interface OverflowItem { width: number; sep: boolean; }
export interface CollapseLayout { visibleCount: number; more: boolean; }

/**
 * 折叠模式排布：
 *  - 全部放得下 → 全显、不出「更多」
 *  - 放不下 → 预留「更多」按钮宽度 reserve，从左侧按顺序累加直到再加一个就超宽
 *  - 收尾：可见前缀末尾的分隔线（后面紧跟被隐藏条目，悬空）一并隐藏
 *  - 只要还有非分隔线条目被隐藏 → more = true
 */
export function computeCollapseLayout(items: OverflowItem[], containerWidth: number, reserve: number, gap = 0): CollapseLayout {
  let total = 0;
  for (let i = 0; i < items.length; i++) total += items[i].width + (i ? gap : 0);
  if (total <= containerWidth) return { visibleCount: items.length, more: false };
  const usable = Math.max(0, containerWidth - reserve);
  let used = 0;
  let n = 0;
  for (let i = 0; i < items.length; i++) {
    const w = items[i].width + (i ? gap : 0);
    if (used + w > usable) break;
    used += w;
    n = i + 1;
  }
  while (n > 0 && items[n - 1].sep) n--;
  const more = items.slice(n).some((it) => !it.sep);
  return { visibleCount: n, more };
}

/** 滚动模式一次点击滚多远：可见宽度的 70%，下限 120px */
export function scrollStep(visibleWidth: number): number {
  return Math.max(120, Math.round(visibleWidth * 0.7));
}

export function hasScrollRight(scrollLeft: number, clientWidth: number, scrollWidth: number): boolean {
  return scrollLeft + clientWidth < scrollWidth - 1;
}

export function hasScrollLeft(scrollLeft: number): boolean {
  return scrollLeft > 1;
}
