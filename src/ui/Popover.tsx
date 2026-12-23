import { useEffect, useLayoutEffect, useState, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { HoverSpeed } from "../uiPrefs";

/** 通用弹层：固定定位 + Portal，避免被 overflow 容器裁切 */
export const HOVER_DELAYS: Record<HoverSpeed, number> = { slow: 1200, normal: 760, fast: 320 };
let hoverCloseDelay = HOVER_DELAYS.normal;

export function Popover({ anchor, onClose, width = 260, children, align = "left", hoverClose = true, anchorLeaveClose = true, closeOutside = false }: {
  anchor: HTMLElement | null; onClose: () => void; width?: number; children: ReactNode; align?: "left" | "right";
  hoverClose?: boolean; anchorLeaveClose?: boolean; closeOutside?: boolean;
}) {
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: -9999, left: -9999 });
  const menuRef = useRef<HTMLDivElement>(null);
  const leaveTimer = useRef<number | undefined>(undefined);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCloseRef.current(); };
    const onScroll = (e: Event) => {
      // F4：助手宽度变化触发的程序化 resize（detail.agentWidth 标记）不是窗口缩放，不关弹层
      if (e.type === "resize" && (e as CustomEvent).detail?.agentWidth) return;
      // 弹层内部列表滚动不关闭弹层，只有外部页面滚动才关闭
      const t = e.target as Node | null;
      if (menuRef.current && t && menuRef.current.contains(t)) return;
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      window.clearTimeout(leaveTimer.current);
    };
  }, []);
  useEffect(() => {
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const left = align === "right"
      ? Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8))
      : Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    setPos({ top: r.bottom + 6, left });
    const onDocDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest(".popover") || anchor.contains(t)) return;
      onCloseRef.current();
    };
    const onAnchorLeave = () => {
      // 给鼠标留出从字段移动到浮层的时间，避免还没点就消失
      window.clearTimeout(leaveTimer.current);
      leaveTimer.current = window.setTimeout(() => onCloseRef.current(), hoverCloseDelay);
    };
    const t = window.setTimeout(() => document.addEventListener("mousedown", onDocDown), 0);
    if (hoverClose && anchorLeaveClose) anchor.addEventListener("mouseleave", onAnchorLeave);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("mousedown", onDocDown);
      if (hoverClose && anchorLeaveClose) anchor.removeEventListener("mouseleave", onAnchorLeave);
    };
  }, [anchor, width, align, hoverClose, anchorLeaveClose]);

  useEffect(() => {
    if (!closeOutside || !anchor) return;
    let timer = 0;
    const onMove = (e: PointerEvent) => {
      const t = e.target as Node | null;
      const inside = !!t && (menuRef.current?.contains(t) || anchor.contains(t));
      window.clearTimeout(timer);
      if (!inside) timer = window.setTimeout(() => onCloseRef.current(), 520);
    };
    document.addEventListener("pointermove", onMove);
    return () => {
      document.removeEventListener("pointermove", onMove);
      window.clearTimeout(timer);
    };
  }, [closeOutside, anchor]);

  // 渲染后、绘制前测量并翻转；同时限制高度，底部锚点菜单不能溢出视口
  useLayoutEffect(() => {
    if (!anchor || !menuRef.current) return;
    const el = menuRef.current;
    let raf = 0;
    const place = () => {
      if (!menuRef.current) return;
      const r = anchor.getBoundingClientRect();
      const spaceBelow = Math.max(0, window.innerHeight - (r.bottom + 6) - 8);
      const spaceAbove = Math.max(0, r.top - 8);
      const maxH = Math.max(120, Math.max(spaceBelow, spaceAbove));
      el.style.maxHeight = `${maxH}px`;
      // offsetHeight 会强制一次布局；首帧内容未就绪时下一帧重试
      const contentH = el.scrollHeight || el.offsetHeight;
      if (!contentH) { raf = requestAnimationFrame(place); return; }
      const h = Math.min(contentH, maxH);
      const top = (h <= spaceBelow || spaceBelow >= spaceAbove)
        ? r.bottom + 6
        : Math.max(8, r.top - h - 6);
      setPos((p) => (p.top === top ? p : { ...p, top }));
    };
    place();
    raf = requestAnimationFrame(place);
    return () => cancelAnimationFrame(raf);
  }, [anchor, width, align, children]);
  return createPortal(
    <div
      ref={menuRef}
      className="popover"
      onWheel={(e) => e.stopPropagation()}
      style={{ top: pos.top, left: pos.left, width }}
      onMouseEnter={() => window.clearTimeout(leaveTimer.current)}
      onMouseLeave={() => {
        if (!hoverClose) return;
        window.clearTimeout(leaveTimer.current);
        leaveTimer.current = window.setTimeout(() => onCloseRef.current(), Math.round(hoverCloseDelay / 2));
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

export function setHoverCloseDelay(v: number) { hoverCloseDelay = v; }
