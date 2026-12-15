import type { ReactElement } from "react";

/* ---------- 图标（16px 线性 SVG，按钮统一尺寸） ---------- */
const ICONS: Record<string, ReactElement> = {
  new: (
    <svg viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><polyline points="14 3 14 9 20 9" /><line x1="12" y1="12" x2="12" y2="18" /><line x1="9" y1="15" x2="15" y2="15" /></svg>
  ),
  open: (
    <svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></svg>
  ),
  save: (
    <svg viewBox="0 0 24 24"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" /><polyline points="17 21 17 13 7 13 7 21" /><polyline points="7 3 7 8 15 8" /></svg>
  ),
  saveAs: (
    <svg viewBox="0 0 24 24"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><polyline points="14 3 14 9 20 9" /><line x1="12" y1="12" x2="12" y2="18" /><polyline points="9 15 12 18 15 15" /></svg>
  ),
  clock: (
    <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 16 14" /></svg>
  ),
  filter: (
    <svg viewBox="0 0 24 24"><path d="M22 3H2l8 9.5V19l4 2v-8.5z" /></svg>
  ),
  asc: (
    <svg viewBox="0 0 24 24"><line x1="4" y1="6" x2="14" y2="6" /><line x1="4" y1="12" x2="11" y2="12" /><line x1="4" y1="18" x2="8" y2="18" /><line x1="18" y1="18" x2="18" y2="6" /><polyline points="14 10 18 6 22 10" /></svg>
  ),
  beautify: (
    <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" /><rect x="3" y="4" width="18" height="5" fill="currentColor" stroke="none" opacity=".35" /><line x1="3" y1="9" x2="21" y2="9" /></svg>
  ),
  merge: (
    <svg viewBox="0 0 24 24"><rect x="3" y="4" width="7" height="16" rx="1" /><rect x="14" y="4" width="7" height="16" rx="1" /><line x1="10" y1="12" x2="14" y2="12" /></svg>
  ),
  border: (
    <svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="1" /><line x1="4" y1="9" x2="20" y2="9" /><line x1="4" y1="15" x2="20" y2="15" /><line x1="9" y1="4" x2="9" y2="20" /><line x1="15" y1="4" x2="15" y2="20" /></svg>
  ),
  bgfill: (
    <svg viewBox="0 0 24 24"><path d="M18.5 10.5 11 3 3.6 10.4a1.6 1.6 0 0 0 0 2.3l4.8 4.8a1.6 1.6 0 0 0 2.3 0z" /><path d="M8 3.6 12.4 8" /><path d="M2.5 12.5h13" /><path d="M20.5 15.5c0 1.6-1.4 1.6-1.4 3.2a1.4 1.4 0 0 0 2.8 0c0-1.6-1.4-1.6-1.4-3.2z" /></svg>
  ),
  valignTop: (
    <svg viewBox="0 0 24 24"><line x1="4" y1="4" x2="20" y2="4" /><line x1="7" y1="10" x2="17" y2="10" /><line x1="7" y1="15" x2="17" y2="15" /></svg>
  ),
  valignMiddle: (
    <svg viewBox="0 0 24 24"><line x1="7" y1="6" x2="17" y2="6" /><line x1="4" y1="12" x2="20" y2="12" /><line x1="7" y1="18" x2="17" y2="18" /></svg>
  ),
  valignBottom: (
    <svg viewBox="0 0 24 24"><line x1="7" y1="9" x2="17" y2="9" /><line x1="7" y1="14" x2="17" y2="14" /><line x1="4" y1="20" x2="20" y2="20" /></svg>
  ),
  wrap: (
    <svg viewBox="0 0 24 24"><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="15" y2="12" /><path d="M15 12a3 3 0 0 1 0 6h-3" /><polyline points="14 16 12 18 14 20" /><line x1="3" y1="18" x2="8" y2="18" /></svg>
  ),
  painter: (
    <svg viewBox="0 0 24 24"><path d="M14.5 3.5 20.5 9.5 12 18H6v-6z" /><path d="M13 5 19 11" /><path d="M4 21c2-2 2-4 0-6" /></svg>
  ),
  group: (
    <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" /><line x1="3" y1="9" x2="21" y2="9" /><line x1="7" y1="4" x2="7" y2="20" /><polyline points="12 12 15 12 15 15" /><polyline points="18 12 15 12 15 9" /></svg>
  ),
  toc: (
    <svg viewBox="0 0 24 24"><line x1="8" y1="6" x2="20" y2="6" /><line x1="8" y1="12" x2="20" y2="12" /><line x1="8" y1="18" x2="20" y2="18" /><circle cx="4" cy="6" r="1" /><circle cx="4" cy="12" r="1" /><circle cx="4" cy="18" r="1" /></svg>
  ),
  chart: (
    <svg viewBox="0 0 24 24"><path d="M4 4v16h16" /><rect x="7" y="11" width="3" height="6" rx=".6" fill="currentColor" stroke="none" /><rect x="12" y="7" width="3" height="10" rx=".6" fill="currentColor" stroke="none" /><rect x="17" y="13" width="3" height="4" rx=".6" fill="currentColor" stroke="none" /></svg>
  ),
  chartCollection: (
    <svg viewBox="0 0 24 24">
      <rect x="8" y="2.5" width="13" height="12" rx="2" opacity=".35" />
      <rect x="5" y="5.5" width="13" height="13" rx="2" opacity=".6" />
      <rect x="2" y="8.5" width="15" height="13" rx="2" fill="var(--surface)" />
      <line x1="5" y1="18.5" x2="14" y2="18.5" />
      <line x1="6.4" y1="18.5" x2="6.4" y2="15.8" stroke-width="1.6" />
      <line x1="9.3" y1="18.5" x2="9.3" y2="12.5" stroke-width="1.6" />
      <line x1="12.2" y1="18.5" x2="12.2" y2="14.2" stroke-width="1.6" />
    </svg>
  ),
  search: (
    <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7" /><line x1="16.5" y1="16.5" x2="21" y2="21" /></svg>
  ),
  sheets: (
    <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" /><line x1="3" y1="9" x2="21" y2="9" /><rect x="6" y="12" width="5" height="5" rx="1" /><rect x="13" y="12" width="5" height="5" rx="1" /></svg>
  ),
  calendar: (
    <svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2" /><line x1="3" y1="10" x2="21" y2="10" /><line x1="8" y1="3" x2="8" y2="7" /><line x1="16" y1="3" x2="16" y2="7" /><line x1="8" y1="14" x2="10" y2="14" /></svg>
  ),
  minimal: (
    <svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="5" rx="1" /><line x1="4" y1="14" x2="20" y2="14" /><line x1="4" y1="18" x2="14" y2="18" /></svg>
  ),
  gear: (
    <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>
  ),
  tools: (
    <svg viewBox="0 0 24 24"><line x1="4" y1="6" x2="20" y2="6" /><circle cx="9" cy="6" r="2" /><line x1="4" y1="12" x2="20" y2="12" /><circle cx="15" cy="12" r="2" /><line x1="4" y1="18" x2="20" y2="18" /><circle cx="11" cy="18" r="2" /></svg>
  ),
  eraser: (
    <svg viewBox="0 0 24 24"><path d="M7 21h13" /><path d="M4.6 14.6 13 6.2a2 2 0 0 1 2.8 0l3 3a2 2 0 0 1 0 2.8L11 19.8H7.6z" /><line x1="9" y1="20" x2="9" y2="20" /></svg>
  ),
  freeze: (
    <svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2" /><line x1="3" y1="8" x2="21" y2="8" /><line x1="3" y1="13" x2="21" y2="13" /><line x1="9" y1="3" x2="9" y2="21" /></svg>
  ),
  alignLeft: (
    <svg viewBox="0 0 24 24"><line x1="4" y1="6" x2="20" y2="6" /><line x1="4" y1="12" x2="14" y2="12" /><line x1="4" y1="18" x2="18" y2="18" /></svg>
  ),
  alignCenter: (
    <svg viewBox="0 0 24 24"><line x1="4" y1="6" x2="20" y2="6" /><line x1="7" y1="12" x2="17" y2="12" /><line x1="5" y1="18" x2="19" y2="18" /></svg>
  ),
  alignRight: (
    <svg viewBox="0 0 24 24"><line x1="4" y1="6" x2="20" y2="6" /><line x1="10" y1="12" x2="20" y2="12" /><line x1="6" y1="18" x2="20" y2="18" /></svg>
  ),
  desc: (
    <svg viewBox="0 0 24 24"><line x1="4" y1="6" x2="8" y2="6" /><line x1="4" y1="12" x2="11" y2="12" /><line x1="4" y1="18" x2="14" y2="18" /><line x1="18" y1="6" x2="18" y2="18" /><polyline points="14 14 18 18 22 14" /></svg>
  ),
  hand: (
    <svg viewBox="0 0 24 24"><path d="M8 11V5.5a1.5 1.5 0 0 1 3 0V10" /><path d="M11 10V4.5a1.5 1.5 0 0 1 3 0V10" /><path d="M14 10V6a1.5 1.5 0 0 1 3 0v6" /><path d="M17 9.5a1.5 1.5 0 0 1 3 0v4.2c0 4-2.6 6.8-6.7 6.8-2.2 0-3.7-.8-5-2.4l-3.8-4.6a1.7 1.7 0 0 1 2.5-2.3L9 13" /><path d="M8 13V9.5a1.5 1.5 0 0 1 3 0V12" /></svg>
  ),
  undo: (
    <svg viewBox="0 0 24 24"><polyline points="9 14 4 9 9 4" /><path d="M20 20v-7a4 4 0 0 0-4-4H4" /></svg>
  ),
  redo: (
    <svg viewBox="0 0 24 24"><polyline points="15 14 20 9 15 4" /><path d="M4 20v-7a4 4 0 0 1 4-4h12" /></svg>
  ),
  rowcolsize: (
    <svg viewBox="0 0 24 24"><line x1="4" y1="4" x2="20" y2="4" /><line x1="4" y1="20" x2="20" y2="20" /><line x1="12" y1="8" x2="12" y2="16" /><polyline points="9.5 10.5 12 8 14.5 10.5" /><polyline points="9.5 13.5 12 16 14.5 13.5" /></svg>
  ),
  // 数据透视表（PB-4）：表格 + 左上角分组格
  pivotGrid: (
    <svg viewBox="0 0 24 24"><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><line x1="3.5" y1="9.5" x2="20.5" y2="9.5" /><line x1="9.5" y1="4.5" x2="9.5" y2="19.5" /><line x1="9.5" y1="14.5" x2="20.5" y2="14.5" /></svg>
  ),
};

export function Icon({ name }: { name: string }) {
  return <span className="icon-svg">{ICONS[name] ?? null}</span>;
}
