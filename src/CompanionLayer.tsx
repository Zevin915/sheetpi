/**
 * AI 伴随浮条：鼠标在图表 / 图片 / 页面 / 数据区域 / 功能按钮上停留（默认 2 秒）后，
 * 在指针旁出现一条小浮条，给几个可点的建议。点一下等于替用户在侧栏发一条带引用的话
 * （权限确认、撤销、历史都走现有流程）；“加入对话”只把引用塞进输入框，不发消息。
 *
 * 设计约束：
 * - 浮条是独立的浮动层（position:fixed，z-index 1400，弹窗 .modal-mask 1500 在它之上），
 *   不改动任何现有布局，不抢焦点（建议按钮 onMouseDown preventDefault，不 .focus()）。
 * - 建议是静态文字：停留与显示不调用模型；只有点击才发请求。
 * - 图表框（.chart-box）和工作表图片（.sheet-image）都是 pointer-events:none，
 *   悬停主体时命中的是下层画布，所以除了 closest 还要做几何包含判定。
 * - 页面正文是 iframe，父页面收不到它内部的鼠标事件：用一个 300ms 的轻量轮询
 *   （只在 .page-overlay iframe 存在时跑），靠 iframe.matches(":hover") 判断指针停在页面上。
 * - 单元格命中的坐标模型见 companion.ts 顶部注释（对 Univer 1.4 实测校准）。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IRenderManagerService } from "@univerjs/engine-render";
import { helpForElement, type HelpEntry } from "./help";
import { t as tr, tf as trf, useT } from "./i18n";
import { getAPI } from "./univer";
import type { WorkbookMeta } from "./meta";
import type { CompanionPrefs } from "./aiPrefs";
import {
  a1Of,
  cellAtPoint,
  companionDelayMs,
  createCooldown,
  detectHeaderRow,
  focusDesc,
  inferBlock,
  insertTokenFor,
  rangeRef,
  suggestionsFor,
  titleRef,
  followupPrompt,
  type CompanionAction,
  type CompanionBlock,
  type CompanionLayout,
  type CompanionTarget,
  type CompanionCooldown,
} from "./companion";

/** App 传进来的稳定宿主对象（引用不变，内容每次渲染更新） */
export interface CompanionHost {
  prefs: CompanionPrefs;
  /** 有弹窗/菜单/帮助模式/AI 忙时返回 true */
  blocked(): boolean;
  /** 当前文档 key（切换/关闭文档时清掉停留记忆） */
  docKey(): string;
  charts(): { id: string; title: string }[];
  pages(): { id: string; title: string; html: string }[];
  activePageId(): string | null;
  meta(force?: boolean): WorkbookMeta | null;
  dispatch(action: CompanionAction): void;
  /** CompanionLayer 装填，供 App 的 getContext / dev 调试钩子读取 */
  ctl: {
    state?: () => { visible: boolean; kind?: string; key?: string; label?: string } | null;
    focusText?: () => string | null;
    cooldownKeys?: () => string[];
    reset?: () => void;
  };
}

/* ------------------------------------------------------------------ */
/* 布局读取（浏览器侧）                                                */
/* ------------------------------------------------------------------ */

/** 读当前表格画布布局；内部对象经 _injector 取，失败退回公开接口，再失败返回 null（不出浮条） */
export function companionLayout(api?: any): CompanionLayout | null {
  try {
    const a = api ?? (window as any).__SHEETPI__?.api;
    const wb = a?.getActiveWorkbook?.();
    const sheet = wb?.getActiveSheet?.();
    if (!wb || !sheet) return null;
    const canvasRect = [...((document.getElementById("univer-container")?.querySelectorAll("canvas") ?? []) as HTMLCanvasElement[])]
      .map((c) => c.getBoundingClientRect())
      .filter((r) => r.width > 100 && r.height > 100)
      .sort((p, q) => q.width * q.height - p.width * p.height)[0];
    if (!canvasRect) return null;
    let rowHeaderW = 46;
    let colHeaderH = 20;
    let zoom = 1;
    let rowAcc: number[] | null = null;
    let colAcc: number[] | null = null;
    try {
      const rm = a._injector?.get?.(IRenderManagerService);
      const render = rm?.getRenderUnitById?.(String(wb.getId?.() ?? ""));
      const sk = render?.mainComponent?.getSkeleton?.();
      if (sk) {
        rowHeaderW = Number(sk.rowHeaderWidth ?? rowHeaderW) || rowHeaderW;
        colHeaderH = Number(sk.columnHeaderHeight ?? colHeaderH) || colHeaderH;
        zoom = Number(sk.scaleX ?? 1) || 1;
        rowAcc = Array.isArray(sk.rowHeightAccumulation) ? sk.rowHeightAccumulation : null;
        colAcc = Array.isArray(sk.columnWidthAccumulation) ? sk.columnWidthAccumulation : null;
      }
    } catch { /* 公开数据兜底 */ }
    const scroll = sheet.getScrollState?.() ?? {};
    const rowStart = Math.max(0, Number(scroll.sheetViewStartRow ?? 0) || 0);
    const colStart = Math.max(0, Number(scroll.sheetViewStartColumn ?? 0) || 0);
    const offX = Number(scroll.offsetX ?? 0) || 0;
    const offY = Number(scroll.offsetY ?? 0) || 0;
    const freeze = sheet.getFreeze?.() ?? {};
    const freezeRows = Math.max(0, Number(freeze.ySplit ?? 0) || 0);
    const freezeCols = Math.max(0, Number(freeze.xSplit ?? 0) || 0);
    const maxRows = Math.max(0, Number(sheet.getMaxRows?.() ?? 0));
    const maxCols = Math.max(0, Number(sheet.getMaxColumns?.() ?? 0));
    if (!maxRows || !maxCols) return null;
    // 覆盖冻结区 + 当前滚动窗口（多留 400 行 / 200 列余量），数组之外视为出界
    const nRows = Math.min(maxRows, Math.max(freezeRows, rowStart) + 400);
    const nCols = Math.min(maxCols, Math.max(freezeCols, colStart) + 200);
    const rowHeights: number[] = new Array(nRows);
    const colWidths: number[] = new Array(nCols);
    for (let r = 0; r < nRows; r++) {
      let h = 24;
      if (rowAcc && r < rowAcc.length) h = r === 0 ? Number(rowAcc[0] ?? 24) : Number(rowAcc[r] ?? 0) - Number(rowAcc[r - 1] ?? 0);
      else { try { h = Number(sheet.getRowHeight(r) ?? 24) || 24; } catch { /* 默认行高 */ } }
      rowHeights[r] = Math.max(0, h) * zoom;
    }
    for (let c = 0; c < nCols; c++) {
      let w = 88;
      if (colAcc && c < colAcc.length) w = c === 0 ? Number(colAcc[0] ?? 88) : Number(colAcc[c] ?? 0) - Number(colAcc[c - 1] ?? 0);
      else { try { w = Number(sheet.getColumnWidth(c) ?? 88) || 88; } catch { /* 默认列宽 */ } }
      colWidths[c] = Math.max(0, w) * zoom;
    }
    return {
      left: canvasRect.left,
      top: canvasRect.top,
      rowHeaderW: rowHeaderW * zoom,
      colHeaderH: colHeaderH * zoom,
      rowHeights,
      colWidths,
      rowStart,
      colStart,
      offsetX: offX * zoom,
      offsetY: offY * zoom,
      freezeRows,
      freezeCols,
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* 识别                                                                */
/* ------------------------------------------------------------------ */

/** 图片缩到最宽 1280（照 App.tsx read_page_image 的办法），失败返回 null */
async function shrinkImage(src: string): Promise<string | null> {
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error("图片解码失败"));
      im.src = src;
    });
    const maxW = 1280;
    const w0 = image.naturalWidth || image.width || 1;
    const h0 = image.naturalHeight || image.height || 1;
    const scale = Math.min(1, maxW / Math.max(1, w0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    off.getContext("2d")?.drawImage(image, 0, 0, w, h);
    return off.toDataURL("image/jpeg", 0.8);
  } catch {
    return null;
  }
}

function chartBoxAt(x: number, y: number): HTMLElement | null {
  let found: HTMLElement | null = null;
  for (const box of document.querySelectorAll<HTMLElement>(".chart-box[data-chart-id]")) {
    const r = box.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) found = box; // 取 DOM 序最后（最上层）
  }
  return found;
}

function sheetImageAt(x: number, y: number): HTMLElement | null {
  let found: HTMLElement | null = null;
  for (const im of document.querySelectorAll<HTMLElement>(".sheet-image[data-image-key]")) {
    const r = im.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) found = im;
  }
  return found;
}

/** 按钮上可读的名字：title || aria-label || 文字（≤20 字）|| data-help-id 对应的名字 */
function readableName(el: HTMLElement): string {
  const title = (el.getAttribute("title") ?? "").trim();
  if (title) return title;
  const aria = (el.getAttribute("aria-label") ?? "").trim();
  if (aria) return aria;
  const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
  if (text && text.length <= 20) return text;
  const helpId = (el.getAttribute("data-help-id") ?? "").trim();
  if (helpId) return helpForElement("", "", helpId).title;
  return "";
}

const EXCLUDE_AREAS = ".agent-sidebar, .voice-assistant, .siri-orb, .doc-tabs, .companion-strip, .capture-overlay, .skill-overlay, .page-list-overlay";
const EXCLUDE_SELF = ".settings-close, [class*='scrollbar'], [class*='scroll-bar'], [class*='sheet-bar'], [class*='sheet-tab']";

function isExcludedButton(el: HTMLElement): boolean {
  if (el.closest(EXCLUDE_AREAS)) return true;
  if (el.matches(EXCLUDE_SELF)) return true;
  // 没有任何可读名字的元素、各种“关闭 ×”
  const name = readableName(el);
  if (!name) return true;
  if (/^(关闭|close|×|✕|x)$/i.test(name)) return true;
  return false;
}

function makeButtonTarget(el: HTMLElement): CompanionTarget {
  const title = (el.getAttribute("title") ?? "").trim();
  const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 20);
  const helpId = (el.getAttribute("data-help-id") ?? "").trim();
  const help = helpForElement(title, text, helpId || undefined);
  const name = readableName(el);
  const entry: HelpEntry | null = help.id === "fallback" ? null : help;
  return {
    kind: "button",
    key: `button:${helpId || name}`,
    label: name,
    ref: null,
    help: entry,
    hint: entry ? entry.summary : undefined,
  };
}

/** 功能按钮：从指针下元素向上找，被排除的按钮继续向上找（落到外层对象或无目标） */
function buttonTargetFrom(el: HTMLElement): CompanionTarget | null {
  let cur: HTMLElement | null = el;
  for (;;) {
    const hit: HTMLElement | null = (cur?.closest<HTMLElement>("button,[role=button],[data-help-id]") ?? null);
    if (!hit) return null;
    const r = hit.getBoundingClientRect();
    const tiny = r.width < 20 || r.height < 20;
    if (!tiny && !isExcludedButton(hit)) return makeButtonTarget(hit);
    cur = hit.parentElement;
  }
}

function cellRaw(d: any): unknown {
  if (d == null) return null;
  if (typeof d !== "object") return d;
  return d.v ?? null;
}

function cellNonEmpty(d: any): boolean {
  if (d == null) return false;
  if (typeof d !== "object") return String(d).trim() !== "";
  if (d.f != null && String(d.f).trim() !== "") return true;
  const v = d.v;
  return v !== null && v !== undefined && String(v).trim() !== "";
}

/** 读数据块的原始值矩阵（getCellDatas，不是 getValues 的显示文本） */
function readCells(sheet: any, block: CompanionBlock): unknown[][] | null {
  try {
    const rows = block.r1 - block.r0 + 1;
    const cols = block.c1 - block.c0 + 1;
    if (rows <= 0 || cols <= 0 || rows * cols > 5000) return null;
    const datas = sheet.getRange(block.r0, block.c0, rows, cols).getCellDatas?.();
    if (!datas) return null;
    return datas.map((rw: any[]) => (rw ?? []).map((d) => cellRaw(d)));
  } catch {
    return null;
  }
}

/** 读指针周围一个小窗口的原始值，返回“是否非空”的判断；块顶到窗口边时扩一轮再试 */
function readWindow(sheet: any, row: number, col: number): { isNonEmpty: (r: number, c: number) => boolean; halfR: number; halfC: number } | null {
  try {
    const maxRows = Number(sheet.getMaxRows?.() ?? 0);
    const maxCols = Number(sheet.getMaxColumns?.() ?? 0);
    if (!maxRows || !maxCols) return null;
    let halfR = 40;
    let halfC = 20;
    for (;;) {
      const r0 = Math.max(0, row - halfR);
      const r1 = Math.min(maxRows - 1, row + halfR);
      const c0 = Math.max(0, col - halfC);
      const c1 = Math.min(maxCols - 1, col + halfC);
      const datas = sheet.getRange(r0, c0, r1 - r0 + 1, c1 - c0 + 1).getCellDatas?.();
      if (!datas) return null;
      const m: boolean[][] = datas.map((rw: any[]) => (rw ?? []).map((d) => cellNonEmpty(d)));
      const offR = r0;
      const offC = c0;
      const isNonEmpty = (r: number, c: number) => {
        const ri = r - offR;
        const ci = c - offC;
        if (ri < 0 || ci < 0 || ri >= m.length) return false;
        const row2 = m[ri];
        if (ci < 0 || ci >= row2.length) return false;
        return row2[ci];
      };
      const blk = inferBlock(isNonEmpty, row, col, { rowWindow: halfR, colWindow: halfC });
      if (!blk) return null; // 周围也空，不出浮条
      const touched = blk.r0 <= r0 || blk.r1 >= r1 || blk.c0 <= c0 || blk.c1 >= c1;
      if (!touched || blk.capped || (halfR >= 200 && halfC >= 50)) return { isNonEmpty, halfR, halfC };
      halfR = Math.min(200, halfR * 5);
      halfC = Math.min(50, halfC * 5);
    }
  } catch {
    return null;
  }
}

/**
 * 数据区域/表头识别：先看结构识别的结果（primary.range 包含指针格 → 用它，表头行用 primary.headerRow），
 * 否则按“连续非空区域”扩展。空单元格（周围也空）→ null；孤立的非空单元格 → single。
 */
async function rangeTarget(host: CompanionHost, x: number, y: number): Promise<CompanionTarget | null> {
  const api = (() => { try { return getAPI() as any; } catch { return null; } })();
  if (!api) return null;
  const wb = api.getActiveWorkbook?.();
  const sheet = wb?.getActiveSheet?.();
  if (!sheet) return null;
  const layout = companionLayout(api);
  if (!layout) return null;
  const hit = cellAtPoint(layout, x, y);
  if (!hit) return null;
  const sheetName = String(sheet.getSheetName?.() ?? "");
  const meta = host.meta(true);
  const sheetMeta = meta?.sheets.find((s) => s.id === String(sheet.getSheetId?.() ?? "")) ?? null;
  // 先按“连续非空区域”扩展：指针指着的数据到哪里为止，块就到哪里为止（右下角另有一个零散的值时不该被框进来）
  const win = readWindow(sheet, hit.row, hit.col);
  const contig = win ? inferBlock(win.isNonEmpty, hit.row, hit.col, { rowWindow: win.halfR, colWindow: win.halfC }) : null;
  let block: CompanionBlock | null = null;
  let headerRow: number | null = null;
  const pr = sheetMeta?.primary ?? null;
  const b = pr?.bounds;
  if (b && contig && hit.row >= b.r1 && hit.row <= b.r2 && hit.col >= b.c1 && hit.col <= b.c2) {
    // 结构识别给的是整块内容的外接框，可能比指针所在的那张表大很多。
    // 只有它和连续区域基本是同一块（连续区域占它六成以上，或它本来就只有几个格子）时才采用——它知道表头行
    const recogCells = (b.r2 - b.r1 + 1) * (b.c2 - b.c1 + 1);
    const contigCells = contig.single ? 0 : (contig.r1 - contig.r0 + 1) * (contig.c1 - contig.c0 + 1);
    if (contig.single ? recogCells <= 4 : contigCells >= recogCells * 0.6) {
      block = { r0: b.r1, c0: b.c1, r1: b.r2, c1: b.c2 };
      headerRow = pr?.headerRow ?? null;
    }
  }
  if (!block) block = contig;
  if (!block) return null;
  if (headerRow == null && !block.single) {
    const vals = readCells(sheet, block);
    if (vals && detectHeaderRow((r, c) => cellRaw(vals[r - block!.r0]?.[c - block!.c0]), block.r0, block.c0, block.c1, block.r1)) {
      headerRow = block.r0;
    }
  }
  const isHeader = headerRow != null && hit.row === headerRow;
  const a1 = isHeader && headerRow != null
    ? `${a1Of(headerRow, block.c0)}:${a1Of(headerRow, block.c1)}`
    : block.single
      ? a1Of(block.r0, block.c0)
      : `${a1Of(block.r0, block.c0)}:${a1Of(block.r1, block.c1)}`;
  const kind = isHeader ? "header" : "range";
  return {
    kind,
    key: `${kind}:${sheetName}!${a1}`,
    label: `${sheetName}!${a1}`,
    ref: rangeRef(sheetName, a1),
    single: !isHeader && !!block.single,
    loc: { sheet: sheetName, a1, rows: block.r1 - block.r0 + 1, cols: block.c1 - block.c0 + 1 },
  };
}

function pageTargetOf(host: CompanionHost, id: string | null): CompanionTarget | null {
  if (!id) return null;
  const p = host.pages().find((x) => x.id === id);
  if (!p) return null;
  const title = String(p.title ?? "");
  const html = String(p.html ?? "");
  return { kind: "page", key: `page:${p.id}`, label: title || tr("companionPrompts.pageFallback"), ref: titleRef(title), hasImage: /<img/i.test(html), image: null };
}

/** 页面带图时把第一张 <img 的 data URL 取出来缩好（“解读这张图片”要随消息附图） */
async function pageImage(pageHtml: string): Promise<string | null> {
  const m = pageHtml.match(/<img[^>]+src="(data:image\/[^"]+)"/i);
  if (!m) return null;
  return shrinkImage(m[1]);
}

async function withPageImage(t: CompanionTarget, host: CompanionHost): Promise<CompanionTarget> {
  if (!t.hasImage) return t;
  const id = t.key.slice("page:".length);
  const p = host.pages().find((x) => x.id === id);
  if (!p) return t;
  const image = await pageImage(String(p.html ?? ""));
  return image ? { ...t, image } : t;
}

/** 只识别不显示（dev 调试钩子 probe 用）；CompanionLayer 的自动识别也走这里 */
export async function probeTarget(host: CompanionHost, x: number, y: number): Promise<CompanionTarget | null> {
  const el = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!el) return null;
  if (el.closest(".companion-strip")) return null;
  const overlay = document.querySelector(".page-overlay");
  if (overlay) {
    const tab = el.closest<HTMLElement>(".page-tab[data-page-id]");
    if (tab) {
      const t = pageTargetOf(host, tab.dataset.pageId ?? null);
      return t ? withPageImage(t, host) : null;
    }
    const inOverlay = !!el.closest(".page-overlay");
    const isButton = !!el.closest("button,[role=button]");
    if (inOverlay && !isButton) {
      const t = pageTargetOf(host, host.activePageId());
      return t ? withPageImage(t, host) : null;
    }
    if (inOverlay) return buttonTargetFrom(el); // 页面头部按钮；页面盖住网格，不再识别图表/区域
    return null;
  }
  // 1. 图表：角落的编辑/删除/移动小按钮 pointer-events:auto 用 closest；主体是 none，几何判定
  const box = el.closest<HTMLElement>(".chart-box[data-chart-id]") ?? chartBoxAt(x, y);
  if (box) {
    const id = String(box.dataset.chartId ?? "");
    const model = host.charts().find((c) => String(c.id) === id);
    const title = String(model?.title ?? "") || tr("companion.chartFallback");
    return { kind: "chart", key: `chart:${id}`, label: title, ref: titleRef(title) };
  }
  // 2. 图片：同上
  const img = (el.closest<HTMLElement>(".sheet-image[data-image-key]") ?? sheetImageAt(x, y)) as HTMLImageElement | null;
  if (img) {
    const key = String(img.dataset.imageKey ?? "");
    const image = await shrinkImage(img.src);
    return { kind: "image", key: `image:${key}`, label: tr("companionPrompts.imageFallback"), ref: null, image };
  }
  // 4. 功能按钮
  const btn = buttonTargetFrom(el);
  if (btn) return btn;
  // 5. 数据区域/表头：只认表格主画布（单元格编辑时指针下是编辑器 div，不是画布，自然不命中）
  if (el.tagName === "CANVAS" && el.closest("#univer-container")) return rangeTarget(host, x, y);
  return null;
}

/* ------------------------------------------------------------------ */
/* 浮条组件                                                            */
/* ------------------------------------------------------------------ */

export function CompanionLayer({ host, pageOpen }: { host: CompanionHost; pageOpen: boolean }) {
  useT(); // subscribe to language changes
  const [vis, setVis] = useState<null | { target: CompanionTarget; x: number; y: number; px: number; py: number; fromIframe: boolean }>(null);
  const [expanded, setExpanded] = useState(false);
  const stripRef = useRef<HTMLDivElement | null>(null);
  const cooldownRef = useRef<CompanionCooldown>(createCooldown());
  const seqRef = useRef(0);
  const focusRef = useRef<{ target: CompanionTarget; at: number; docKey: string } | null>(null);
  const anchorRef = useRef<{ x: number; y: number } | null>(null);
  const settleTimer = useRef<number | undefined>(undefined);
  const dwellTimer = useRef<number | undefined>(undefined);
  const graceTimer = useRef<number | undefined>(undefined);
  const visRef = useRef(vis);
  visRef.current = vis;
  const hostRef = useRef(host);
  hostRef.current = host;
  const iframeRef = useRef<{ since: number; fired: boolean } | null>(null);
  const busyRef = useRef(false);

  const cancelDwell = () => {
    window.clearTimeout(settleTimer.current);
    window.clearTimeout(dwellTimer.current);
    settleTimer.current = undefined;
    dwellTimer.current = undefined;
  };

  const hideStrip = () => {
    setVis((v) => (v ? null : v));
    setExpanded(false);
    iframeRef.current = null;
  };

  /** 停稳（150ms 没再动）后开始计时；任务书口径是“从停住那一刻算起满 delay”，150ms 已经过去了 */
  const scheduleSettle = () => {
    cancelDwell();
    settleTimer.current = window.setTimeout(() => {
      const delay = companionDelayMs(hostRef.current.prefs.trigger);
      if (delay < 0) return;
      dwellTimer.current = window.setTimeout(() => { void tryShow(); }, Math.max(0, delay - 150));
    }, 150);
  };

  const overStrip = (x: number, y: number) => {
    const r = stripRef.current?.getBoundingClientRect();
    return !!r && x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2;
  };

  const rememberFocus = (t: CompanionTarget) => {
    if (!hostRef.current.prefs.tellAi) return;
    focusRef.current = { target: t, at: Date.now(), docKey: hostRef.current.docKey() };
  };

  async function tryShow() {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const h = hostRef.current;
      const anchor = anchorRef.current;
      if (!anchor) return;
      if (companionDelayMs(h.prefs.trigger) < 0) return;
      if (document.hidden || h.blocked()) { hideStrip(); return; }
      if (h.docKey() !== (focusRef.current?.docKey ?? h.docKey())) focusRef.current = null;
      const t = await probeTarget(h, anchor.x, anchor.y);
      // 识别期间指针可能又动了：锚点换了就放弃（新的 settle 流程会重新识别），避免浮条出现在旧位置
      if (anchorRef.current !== anchor) return;
      if (!t) return;
      if (!h.prefs.objects[t.kind]) return;
      const cd = cooldownRef.current;
      if (cd.isMuted(t.key) || cd.shownRecently(t.key)) return;
      if (overStrip(anchor.x, anchor.y)) return;
      cd.markShown(t.key);
      rememberFocus(t);
      iframeRef.current = null;
      setExpanded(false);
      setVis({ target: t, x: anchor.x + 14, y: anchor.y + 20, px: anchor.x, py: anchor.y, fromIframe: false });
    } catch {
      /* 识别失败不出浮条 */
    } finally {
      busyRef.current = false;
    }
  }

  /** 宽限到点：重新识别当前位置，还是同一个对象就保持显示，换了对象或没有对象才隐藏 */
  async function recheckOnGrace() {
    try {
      const anchor = anchorRef.current;
      const cur = visRef.current;
      if (!anchor || !cur) return;
      if (overStrip(anchor.x, anchor.y)) return;
      const t = await probeTarget(hostRef.current, anchor.x, anchor.y);
      if (anchorRef.current !== anchor) return;
      if (t && t.key === cur.target.key && hostRef.current.prefs.objects[t.kind]) return; // 同一对象保持
      hideStrip();
    } catch {
      /* ignore */
    }
  }

  /* 页面 iframe 轮询：只在页面打开时存在（页面正文收不到指针事件），关闭页面立即清掉 */
  useEffect(() => {
    if (!pageOpen) {
      if (iframeRef.current) {
        iframeRef.current = null;
        if (visRef.current?.fromIframe) hideStrip();
      }
      return;
    }
    let stopped = false;
    let timer: number | undefined;
    const tick = async () => {
      if (stopped) return;
      timer = window.setTimeout(() => { void tick(); }, 300);
      const h = hostRef.current;
      const frame = document.querySelector(".page-overlay iframe");
      if (!frame) {
        if (iframeRef.current) {
          iframeRef.current = null;
          if (visRef.current?.fromIframe) hideStrip();
        }
        return;
      }
      let hover = false;
      try { hover = frame.matches(":hover"); } catch { /* ignore */ }
      // Chrome 实测不会把 ：hover 传到父文档的 iframe 元素上，改用几何判断：
      // 指针最后一次已知位置（anchorRef）落在这个 iframe 上就认为停在页面里；
      // 指针真离开 iframe 时父页面会恢复收到 pointermove，anchor 随之更新，判断自动失效。
      const a = anchorRef.current;
      const hoverGeo = (() => {
        if (!a) return false;
        const fr = frame.getBoundingClientRect();
        // 4px 容差：指针跨进 iframe 的最后一个父页面事件落在边界外侧 1px 左右
        return a.x >= fr.left - 4 && a.x <= fr.right + 4 && a.y >= fr.top - 4 && a.y <= fr.bottom + 4;
      })();
      if (!hover && hoverGeo) hover = true;
      const delay = companionDelayMs(h.prefs.trigger);
      if (!hover || delay < 0 || document.hidden || h.blocked()) {
        if (!hover && iframeRef.current) {
          iframeRef.current = null;
          if (visRef.current?.fromIframe) hideStrip();
        }
        return;
      }
      if (!iframeRef.current) { iframeRef.current = { since: Date.now(), fired: false }; return; }
      const st = iframeRef.current;
      if (st.fired || visRef.current) return;
      if (Date.now() - st.since < 150 + Math.max(0, delay)) return;
      const base = pageTargetOf(h, h.activePageId());
      if (!base || !h.prefs.objects.page) return;
      const page = await withPageImage(base, h);
      if (!page || !h.prefs.objects.page) return;
      const cd = cooldownRef.current;
      if (cd.isMuted(page.key) || cd.shownRecently(page.key)) return;
      // 浮条固定出现在页面头部右下方，不跟着指针
      const head = document.querySelector(".page-overlay .page-head")?.getBoundingClientRect();
      const px = head ? head.right - 8 : window.innerWidth - 320;
      const py = head ? head.bottom : window.innerHeight - 80;
      st.fired = true;
      cd.markShown(page.key);
      rememberFocus(page);
      setExpanded(false);
      setVis({ target: page, x: px + 12, y: py + 20, px, py, fromIframe: true });
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [pageOpen]);

  /* 文档级事件（一律 passive；不 preventDefault / stopPropagation） */
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
      if (e.buttons !== 0) { cancelDwell(); hideStrip(); return; }
      if (hostRef.current.blocked()) { cancelDwell(); hideStrip(); return; }
      const x = e.clientX;
      const y = e.clientY;
      if (visRef.current && overStrip(x, y)) {
        cancelDwell();
        window.clearTimeout(graceTimer.current);
        graceTimer.current = undefined;
        return;
      }
      const anchor = anchorRef.current;
      const moved = anchor ? Math.hypot(x - anchor.x, y - anchor.y) : Infinity;
      if (moved > 4) {
        if (visRef.current && !graceTimer.current) {
          // 离开目标：给 200ms 宽限；到点时重新识别，还是同一个对象就保持显示
          graceTimer.current = window.setTimeout(() => {
            graceTimer.current = undefined;
            void recheckOnGrace();
          }, 200);
        }
        anchorRef.current = { x, y };
        scheduleSettle();
      }
    };
    const onDown = (e: PointerEvent) => {
      // 浮条自己的按钮（建议/不再提示/关闭）要能收到 click：来自浮条内部的按下不隐藏
      if ((e.target as HTMLElement | null)?.closest?.(".companion-strip")) return;
      cancelDwell();
      hideStrip();
    };
    const onWheel = () => { cancelDwell(); hideStrip(); };
    const onKey = (e: KeyboardEvent) => {
      // 任意按键都取消计时并隐藏；纯修饰键除外（用户常按住 ⌘ 再去点）
      if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return;
      cancelDwell();
      if (visRef.current) hideStrip();
    };
    const onBlur = () => { cancelDwell(); hideStrip(); };
    const onResize = () => { cancelDwell(); hideStrip(); };
    const onVisibility = () => { if (document.hidden) { cancelDwell(); hideStrip(); } };
    document.addEventListener("pointermove", onMove, { passive: true, capture: true });
    document.addEventListener("pointerdown", onDown, { passive: true, capture: true });
    document.addEventListener("wheel", onWheel, { passive: true, capture: true });
    document.addEventListener("keydown", onKey, { passive: true, capture: true });
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("pointermove", onMove, { capture: true } as EventListenerOptions);
      document.removeEventListener("pointerdown", onDown, { capture: true } as EventListenerOptions);
      document.removeEventListener("wheel", onWheel, { capture: true } as EventListenerOptions);
      document.removeEventListener("keydown", onKey, { capture: true } as EventListenerOptions);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibility);
      cancelDwell();
      window.clearTimeout(graceTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* 出界翻转 / 收回窗口内（渲染后量实际尺寸，留 8px 边距） */
  const visTargetKey = vis ? vis.target.key : "";
  useLayoutEffect(() => {
    const el = stripRef.current;
    if (!el || !vis) return;
    const r = el.getBoundingClientRect();
    const margin = 8;
    let x = vis.fromIframe ? vis.px - r.width - 12 : vis.px + 14;
    let y = vis.py + 20;
    if (x + r.width > window.innerWidth - margin) x = vis.px - r.width - 14;
    if (y + r.height > window.innerHeight - margin) y = vis.py - r.height - 20;
    x = Math.min(Math.max(margin, x), Math.max(margin, window.innerWidth - r.width - margin));
    y = Math.min(Math.max(margin, y), Math.max(margin, window.innerHeight - r.height - margin));
    if (Math.abs(x - vis.x) > 1 || Math.abs(y - vis.y) > 1) setVis((v) => (v ? { ...v, x, y } : v));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visTargetKey, expanded, vis?.fromIframe]);

  const fire = (s: { id: string; label: string; prompt: string | null }) => {
    const t = visRef.current?.target;
    if (!t) return;
    const h = hostRef.current;
    cooldownRef.current.markClicked(t.key); // 点了建议：5 分钟冷却
    if (s.id === "insert") {
      const token = insertTokenFor(t) ?? "";
      const images = t.image ? [t.image] : undefined;
      seqRef.current += 1;
      h.dispatch({ seq: seqRef.current, type: "insert", text: token, ...(images ? { images } : {}) });
    } else if (s.prompt != null) {
      const images = t.image && (t.kind === "image" || t.kind === "page") ? [t.image] : undefined;
      seqRef.current += 1;
      h.dispatch({ seq: seqRef.current, type: "send", text: s.prompt, ...(images ? { images } : {}) });
    }
    hideStrip();
  };

  /* ctl：App 的 getContext 与 dev 调试钩子从这里读 */
  const ctl = host.ctl;
  useEffect(() => {
    ctl.state = () => {
      const v = visRef.current;
      return v ? { visible: true, kind: v.target.kind, key: v.target.key, label: v.target.label } : { visible: false };
    };
    ctl.focusText = () => {
      const f = focusRef.current;
      if (!f) return null;
      if (hostRef.current.docKey() !== f.docKey) return null; // 切换/关闭文档
      const t = f.target;
      // 对象已不存在（图表/页面被删）就不算
      if (t.kind === "chart" && !hostRef.current.charts().some((c) => `chart:${c.id}` === t.key)) return null;
      if (t.kind === "page" && !hostRef.current.pages().some((p) => `page:${p.id}` === t.key)) return null;
      const secs = Math.max(0, Math.floor((Date.now() - f.at) / 1000));
      const ago = secs < 60 ? tr("companion.justNow") : trf("companion.minutesAgo", { n: Math.floor(secs / 60) });
      return `${focusDesc(t)}${ago}`;
    };
    ctl.cooldownKeys = () => cooldownRef.current.keys();
    ctl.reset = () => { cooldownRef.current.reset(); focusRef.current = null; };
    return () => {
      ctl.state = undefined;
      ctl.focusText = undefined;
      ctl.cooldownKeys = undefined;
      ctl.reset = undefined;
    };
  }, [ctl]);

  if (!vis) return null;
  const t = vis.target;
  const chips = suggestionsFor(t);
  const help = t.kind === "button" && t.help && t.help.id !== "fallback" ? t.help : null;
  return createPortal(
    <div
      ref={stripRef}
      className={"companion-strip" + (expanded ? " companion-expanded" : "")}
      data-kind={t.kind}
      role="toolbar"
      aria-label={tr("companion.stripAria")}
      style={{ left: vis.x, top: vis.y }}
    >
      {/* 建议永远横着排一行；展开后帮助正文接在这一行下面 */}
      <div className="companion-row">
        {chips.filter((s) => !(expanded && s.id === "explain" && help)).map((s) => (
          <button
            key={s.id}
            className="companion-chip"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => (s.id === "explain" && help ? setExpanded(true) : fire(s))}
          >
            {s.label}
          </button>
        ))}
        <button className="companion-mute" onMouseDown={(e) => e.preventDefault()} onClick={() => { cooldownRef.current.mute(t.key); hideStrip(); }}>
          {tr("companion.mute")}
        </button>
        <button
          className="companion-close"
          aria-label={tr("companion.close")}
          title={tr("companion.close")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { cooldownRef.current.markClicked(t.key); hideStrip(); }}
        >
          ×
        </button>
      </div>
      {expanded && help && (
        <div className="companion-help">
          <div className="companion-help-title">{help.title}</div>
          <p className="companion-help-summary">{help.summary}</p>
          <p className="companion-help-detail">{help.detail}</p>
          <div className="companion-help-actions">
            <button
              className="companion-chip"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const h = hostRef.current;
                seqRef.current += 1;
                h.dispatch({ seq: seqRef.current, type: "send", text: followupPrompt(t) });
                hideStrip();
              }}
            >
              {tr("companion.followup")}
            </button>
            <button className="companion-chip" onMouseDown={(e) => e.preventDefault()} onClick={() => setExpanded(false)}>{tr("companion.collapse")}</button>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
