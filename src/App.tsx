import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { initUniver, getAPI } from "./univer";
import { IUndoRedoService } from "@univerjs/presets";
import { darkBlueTheme, defaultTheme } from "@univerjs/themes";
import {
  openFile, openRecent, writeFileRef, saveAsNew, openDroppedFilesAll, canWriteBack,
  listRecents, addRecent, removeRecent, type RecentEntry, type FileRef,
  saveBackup, getBackup, clearBackup, saveSession, loadSession, isCsvRef, isTauri, type SessionDoc,
  cacheSnapshot, loadCachedSnapshot, dropCachedSnapshot, SESSION_MAX_DOCS, FILE_CHANGED_CODE,
  sheetToCsv, exportCsvFile, autoSumTargets,
} from "./files";
import {
  compileQuery, matchCell, computeReplacement, cellValueText, cellDisplayText,
  loadSearchOptions, saveSearchOptions, SEARCH_HIT_LIMIT,
  type SearchOptions, type ReplacementPlan,
} from "./search";
import { textToNumbers } from "./text2num";
import { sortSelection } from "./sort";
import { shiftFormula } from "./formula";
import { normalizeFormulaWithIssues } from "./formulaNormalize";
import { evaluateCustomFormula } from "./customFormulas";
import { ChartOverlay } from "./ChartOverlay";
import { AnimationOverlay } from "./AnimationOverlay";
import { createAnim, type AnimSpec } from "./animations";
import { PageOverlay, capturePageToPng } from "./PageOverlay";
import { createPage, BLANK_PAGE_HTML, type PageDoc } from "./pages";
import { loadPagesForDoc, savePagesForDoc, loadPagesForIdentity, deletePagesByIdentity } from "./pageStore";
import { DataStore } from "./dataStore";
import { SkillCenter } from "./SkillCenter";
import { loadSkills, saveSkills, type Skill } from "./skillStore";
import { ImageOverlay } from "./ImageOverlay";
import { buildChartModel, columnNumberFormat, detectTitleRow, isDateNumberFormat, rangeRawValues } from "./charts";
import { IconArrowsUpDown, IconDatabase, IconRobot, IconHandStop, IconSettings, IconArrowBarUp, IconChevronUp, IconChevronDown, IconSparkles, IconLayoutDashboard, IconMicrophone } from "@tabler/icons-react";
import { forceUniverRepaint, viewportScrollDebug, getViewportScroll } from "./repaint";
import { IRenderManagerService } from "@univerjs/engine-render";
import { CHART_PALETTES } from "./chartView";
import type { ChartStyle, ChartValueFormat } from "./charts";
import { ChartPreview } from "./ChartPreview";
import { DataQueryModal, type InsertOptions } from "./DataQueryModal";
import { NativeDataModal } from "./NativeDataModal";
import { NativeSummaryModal } from "./NativeSummaryModal";
import { AgentSidebar, type AgentContextInfo } from "./AgentSidebar";
import { MetaPanel } from "./MetaPanel";
import { loadApiKey, saveApiKey, clearApiKey } from "./keystore";
import { loadAiPrefs, saveAiPrefs, prefsPrompt, DEFAULT_AI_PREFS, type AiPrefs } from "./aiPrefs";
import { logEvent, logFeature, setLogEnabled, pruneLogs, downloadLogs, clearAllLogs, getRingCount, getRecentLogs } from "./logger";
import { FORMULA_NAMES } from "./formulaList";
import { AiSettings } from "./AiSettings";
import { getMeta, invalidateMeta, resolveSheet, resolveColumn, sheetMetaByName, describeSheet } from "./meta";
import {
  registerCommand, executeCommand, resolveTarget, resolveColumnIndex, targetA1, targetCells, getAudit,
  type CommandCtx,
} from "./commands";
import { HELP_ENTRIES, HELP_CATEGORIES, helpById, helpForElement, helpButton, helpVisual, type HelpEntry } from "./help";
import { buildSummary, summaryFields, AGG_LABEL, type Agg, type SummaryResult } from "./summary";
import { LIMITS } from "./limits";
import { CompanionLayer, probeTarget, companionLayout, type CompanionHost } from "./CompanionLayer";
import { cellAtPoint, type CompanionAction } from "./companion";
import "./App.css";

function blankName(existing: string[] = []) {
  let n = 1;
  while (existing.includes(`工作簿${n}.xlsx`)) n++;
  return `工作簿${n}.xlsx`;
}

function parseColSpan(text: string): [number, number] | null {
  const m = text.replace(/\$/g, "").match(/^([A-Za-z]+)(?::([A-Za-z]+))?$/);
  if (!m) return null;
  const idx = (t: string) => { let n = 0; for (const ch of t.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  const a = idx(m[1]);
  const b = m[2] ? idx(m[2]) : a;
  return [Math.min(a, b), Math.max(a, b)];
}

function parseRowSpan(text: string): [number, number] | null {
  const m = text.replace(/\$/g, "").match(/^(\d+)(?::(\d+))?$/);
  if (!m) return null;
  const a = Number(m[1]) - 1;
  const b = m[2] ? Number(m[2]) - 1 : a;
  return [Math.min(a, b), Math.max(a, b)];
}

function parseA1Range(text: string): { row: number; col: number; rows: number; cols: number } | null {
  const m = text.trim().replace(/\$/g, "").replace(/^[^!]*!/, "").match(/^([A-Za-z]+)(\d+)(?::([A-Za-z]+)(\d+))?$/);
  if (!m) return null;
  const cv = (s: string) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const c0 = cv(m[1]), r0 = Number(m[2]) - 1;
  const c1 = m[3] ? cv(m[3]) : c0, r1 = m[4] ? Number(m[4]) - 1 : r0;
  if (c1 < c0 || r1 < r0) return null;
  return { row: r0, col: c0, rows: r1 - r0 + 1, cols: c1 - c0 + 1 };
}

type ChartField = { name: string; numeric: boolean };

const SHEET_NAME_MAX = 31;

/** 工作表名校验：空名、超长、非法字符、重名都给中文提示（AI 与命令层共用） */
function validateSheetName(name: any, existing: string[], self?: string): string {
  const nm = String(name ?? "").trim();
  if (!nm) throw new Error("工作表名不能为空");
  if (nm.length > SHEET_NAME_MAX) throw new Error(`工作表名「${nm}」超过 ${SHEET_NAME_MAX} 个字符（当前 ${nm.length} 个）`);
  const bad = Array.from(new Set(nm.match(/[\[\]:*?/\\]/g) ?? []));
  if (bad.length) throw new Error(`工作表名不能包含这些字符：${bad.join(" ")}（Excel 不允许 [ ] : * ? / \\）`);
  const norm = nm.toLowerCase();
  const dup = existing.find((x) => String(x).toLowerCase() === norm && String(x) !== String(self ?? ""));
  if (dup) throw new Error(`工作表「${dup}」已存在`);
  return nm;
}

/** 常见中英文颜色名 → #RRGGBB（键去掉空格、下划线、末尾的“色”） */
const COLOR_NAMES: Record<string, string> = {
  red: "#FF0000", 红: "#FF0000", 大红: "#FF0000", darkred: "#C00000", 深红: "#C00000",
  orange: "#FFA500", 橙: "#FFA500", 橘: "#FFA500", 橘黄: "#FFA500",
  yellow: "#FFFF00", 黄: "#FFFF00", lightyellow: "#FFF2CC", 浅黄: "#FFF2CC", 淡黄: "#FFF2CC",
  green: "#00B050", 绿: "#00B050", lightgreen: "#E2EFDA", 浅绿: "#E2EFDA", 淡绿: "#E2EFDA", darkgreen: "#1E7145", 深绿: "#1E7145",
  blue: "#0070C0", 蓝: "#0070C0", lightblue: "#DDEBF7", 浅蓝: "#DDEBF7", 淡蓝: "#DDEBF7", darkblue: "#1F4E79", 深蓝: "#1F4E79",
  cyan: "#00B0F0", 青: "#00B0F0", teal: "#008080", 蓝绿: "#008080",
  purple: "#7030A0", 紫: "#7030A0", violet: "#7030A0", 深紫: "#5B2C6F",
  pink: "#FFC0CB", 粉: "#FFC0CB", 粉红: "#FFC0CB", rose: "#FFC0CB",
  brown: "#A52A2A", 棕: "#A52A2A", 褐: "#A52A2A",
  gray: "#808080", grey: "#808080", 灰: "#808080", lightgray: "#D9D9D9", lightgrey: "#D9D9D9", 浅灰: "#D9D9D9", darkgray: "#595959", darkgrey: "#595959", 深灰: "#595959",
  black: "#000000", 黑: "#000000", white: "#FFFFFF", 白: "#FFFFFF",
  gold: "#FFD700", 金: "#FFD700", silver: "#C0C0C0", 银: "#C0C0C0",
};

/** 颜色归一化：#RGB / #RRGGBB / #AARRGGBB / 常见颜色名 → #RRGGBB 或 #AARRGGBB；无法识别返回 null */
function normalizeColor(value: any): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const hex = raw.replace(/^#/, "");
  if (/^[0-9A-Fa-f]{3}$/.test(hex)) return "#" + hex.split("").map((c) => c + c).join("").toUpperCase();
  if (/^[0-9A-Fa-f]{6}$/.test(hex)) return "#" + hex.toUpperCase();
  if (/^[0-9A-Fa-f]{8}$/.test(hex)) return "#" + hex.toUpperCase();
  const key = raw.toLowerCase().replace(/[\s_\-]+/g, "").replace(/色$/, "");
  return COLOR_NAMES[key] ?? null;
}

function requireColor(value: any, label: string): string {
  const c = normalizeColor(value);
  if (!c) throw new Error(`${label === "bg" ? "背景色" : "字体颜色"}「${String(value ?? "")}」无法识别：请用 #RRGGBB、#RGB、#AARRGGBB 或常见颜色名（红/蓝/浅蓝/绿/黄/橙/灰/黑/白 等）`);
  return c;
}

/** 整列/整行写法（C:C、A:B、3:5）→ 已用区域内的 A1 区域；其它写法原样返回 */
function expandWholeRange(text: string, sheet: any): string {
  const raw = String(text ?? "").replace(/\$/g, "").replace(/\s+/g, "").trim();
  if (!raw) return raw;
  const used = (() => {
    try {
      const r = sheet?.getDataRange?.()?.getRange?.();
      if (!r) return null;
      return { r1: Number(r.startRow ?? 0), c1: Number(r.startColumn ?? 0), r2: Number(r.endRow ?? 0), c2: Number(r.endColumn ?? 0) };
    } catch { return null; }
  })();
  const maxRow = Math.max(0, Number(sheet?.getMaxRows?.() ?? 0) - 1);
  const maxCol = Math.max(0, Number(sheet?.getMaxColumns?.() ?? 0) - 1);
  const r1 = used ? Math.max(0, used.r1) : 0;
  const r2 = used ? Math.max(r1, used.r2) : Math.min(maxRow || 999, 999);
  const c1 = used ? Math.max(0, used.c1) : 0;
  const c2 = used ? Math.max(c1, used.c2) : Math.min(maxCol || 25, 25);
  const colSpan = raw.match(/^([A-Z]+):([A-Z]+)$/i);
  if (colSpan) {
    const span = parseColSpan(raw);
    if (!span) return raw;
    return `${colLetter(span[0])}${r1 + 1}:${colLetter(span[1])}${r2 + 1}`;
  }
  const rowSpan = parseRowSpan(raw);
  if (rowSpan) return `${colLetter(c1)}${rowSpan[0] + 1}:${colLetter(c2)}${rowSpan[1] + 1}`;
  return raw;
}

/** 公式里第一个单元格引用（优先带表名的）所在单元格是否带非 General 的数字格式（日期/百分比/千分位等） */
function formulaRefHasFormat(formulaText: string, currentSheet: any, wb: any): boolean {
  try {
    const text = String(formulaText ?? "").replace(/"(?:[^"]|"")*"/g, '""');
    const colOf = (letters: string) => [...letters.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    let sheet: any = currentSheet;
    let row = -1, col = -1;
    // 1) 带表名的引用：'销售数据'!B2 / Sheet1!$B$2（表名里的单引号写成 ''）
    const qualified = text.match(/(?:'((?:[^']|'')+)'|([A-Za-z0-9_.\u4e00-\u9fa5]+))!\$?([A-Za-z]{1,3})\$?(\d+)/);
    if (qualified) {
      const name = String(qualified[1] ?? qualified[2] ?? "").replace(/''/g, "'").trim();
      const c = colOf(qualified[3]);
      const sheets: any[] = wb?.getSheets?.() ?? [];
      const target = (c >= 0 && c <= 16383)
        ? (wb?.getSheetByName?.(name)
          ?? sheets.find((s: any) => String(s.getSheetName?.() ?? "") === name)
          ?? sheets.find((s: any) => String(s.getSheetName?.() ?? "").toLowerCase() === name.toLowerCase()))
        : null;
      if (target) { sheet = target; col = c; row = Number(qualified[4]) - 1; }
    }
    // 2) 没有可用的带表名引用时：取不带表名的第一个引用（跳过函数名/字符串字面量）
    if (row < 0 || col < 0) {
      const re = /\$?([A-Za-z]{1,3})\$?(\d+)(?![A-Za-z0-9_(!])/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        const c = colOf(m[1]);
        if (c < 0 || c > 16383) continue;
        col = c; row = Number(m[2]) - 1;
        break;
      }
    }
    if (!sheet || row < 0 || col < 0) return false;
    const st = sheet.getRange?.(row, col, 1, 1)?.getCellStyle?.() ?? {};
    const fmt = st.numberFormat?.pattern ?? st.n?.pattern ?? null;
    if (!fmt) return false;
    const f = String(fmt).trim();
    return !!f && !/^general$/i.test(f);
  } catch { return false; }
}

/** 把一段连续的下发操作合并成一步撤销（Univer 撤销分组）；不支持时照常执行 */
function beginSheetxUndoGroup(): { dispose: () => void } {
  try {
    const unitId = String(((getAPI() as any)?.getActiveWorkbook?.()?.getId?.()) ?? "");
    const svc = (getAPI() as any)?._injector?.get?.(IUndoRedoService);
    if (unitId && svc?.beginUndoRedoGroup) {
      return svc.beginUndoRedoGroup(unitId, `sheetx-op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, "append");
    }
  } catch { /* ignore */ }
  return { dispose: () => { /* noop */ } };
}

function runUndoGrouped<T>(fn: () => T): T {
  const token = beginSheetxUndoGroup();
  try {
    return fn();
  } finally {
    try { token.dispose(); } catch { /* ignore */ }
  }
}

async function runUndoGroupedAsync<T>(fn: () => Promise<T>): Promise<T> {
  const token = beginSheetxUndoGroup();
  try {
    return await fn();
  } finally {
    try { token.dispose(); } catch { /* ignore */ }
  }
}

/** 从导入图表的原始 drawing 里删掉一个图表（chart 部件 + 锚点 + 关系），保存时才不会又写回去 */
function dropImportedChartRaw(raws: any[], rawPath: string): any[] {
  if (!rawPath) return raws;
  const normTarget = (t: string) => (t.startsWith("/") ? t.slice(1) : t.startsWith("xl/") ? t : t.startsWith("../") ? `xl/${t.slice(3)}` : `xl/${t}`);
  return raws.map((raw) => {
    const charts = Array.isArray(raw?.charts) ? raw.charts : [];
    if (!charts.some((c: any) => c.path === rawPath)) return raw;
    const relsXml = String(raw.drawingRelsXml ?? "");
    const hit = (relsXml.match(/<Relationship\b[^>]*\/?>/g) ?? []).find((tag) => {
      if (!/\/chart"/.test(tag)) return false;
      return normTarget(tag.match(/\bTarget="([^"]+)"/)?.[1] ?? "") === rawPath;
    });
    const rid = hit?.match(/\bId="([^"]+)"/)?.[1] ?? "";
    let drawingXml = String(raw.drawingXml ?? "");
    if (rid) {
      for (const anchor of ["oneCellAnchor", "twoCellAnchor", "absoluteAnchor"]) {
        const re = new RegExp(`<(?:xdr:)?${anchor}\\b[\\s\\S]*?<\\/(?:xdr:)?${anchor}>`, "g");
        drawingXml = drawingXml.replace(re, (block) => (new RegExp(`<(?:c:)?chart\\b[^>]*r:id="${rid}"`).test(block) ? "" : block));
      }
    }
    const drawingRelsXml = rid
      ? relsXml.replace(new RegExp(`<Relationship\\b[^>]*\\bId="${rid}"[^>]*\\/>`), "")
      : relsXml;
    return { ...raw, drawingXml, drawingRelsXml, charts: charts.filter((c: any) => c.path !== rawPath) };
  });
}

function rangeText(r: any): string {
  return `${colLetter(r.startCol)}${r.startRow + 1}:${colLetter(r.endCol)}${r.endRow + 1}`;
}

function colLetter(n: number): string {
  let s = "";
  n += 1;
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

/** 空白工作簿快照：真实的多行多列空 sheet（不是只有一个单元格） */
function blankSnapshot(sheetName = "Sheet1") {
  const uid = "sx" + Math.random().toString(36).slice(2, 8);
  const sid = "sheet1";
  return {
    id: uid,
    name: uid,
    sheetOrder: [sid],
    styles: {},
    sheets: {
      [sid]: {
        id: sid,
        name: sheetName,
        rowCount: 1000,
        columnCount: 26,
        defaultRowHeight: 24,
        defaultColumnWidth: 88,
        cellData: {},
        freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 },
      },
    },
  };
}

function snapshotHasContent(snap: any): boolean {
  if (!snap) return false;
  if (snap.__charts?.length || snap.__images?.length || snap.__pivots?.count || snap.__toc) return true;
  const sheets = Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets ?? {});
  for (const sheet of sheets as any[]) {
    if (!sheet) continue;
    if (sheet.mergeData?.length) return true;
    const cellData = sheet.cellData ?? {};
    for (const row of Object.values(cellData) as any[]) {
      if (!row) continue;
      for (const cell of Object.values(row) as any[]) {
        if (cell === null || cell === undefined) continue;
        if (typeof cell === "object" && (cell.v === undefined || cell.v === null || cell.v === "")) continue;
        return true;
      }
    }
  }
  return false;
}

const FONT_OPTIONS = ["Arial", "PingFang SC", "微软雅黑", "宋体", "黑体", "Helvetica", "Times New Roman", "Georgia", "Courier New"];
const SIZE_OPTIONS = [9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36];
const NUMFMT_OPTIONS: { label: string; pattern: string }[] = [
  { label: "常规", pattern: "" },
  { label: "数值", pattern: "0.00" },
  { label: "千分位", pattern: "#,##0.00" },
  { label: "百分比", pattern: "0.00%" },
  { label: "日期", pattern: "yyyy-mm-dd" },
  { label: "货币", pattern: "¥#,##0.00" },
];

/** 通用弹层：固定定位 + Portal，避免被 overflow 容器裁切 */
type HoverSpeed = "slow" | "normal" | "fast";
const HOVER_DELAYS: Record<HoverSpeed, number> = { slow: 1200, normal: 760, fast: 320 };
let hoverCloseDelay = HOVER_DELAYS.normal;

function Popover({ anchor, onClose, width = 260, children, align = "left", hoverClose = true, anchorLeaveClose = true, closeOutside = false }: {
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

/** 行分组的 Excel 式 ± 覆盖层（Univer 无开源大纲 UI，自行叠加） */
function RowOutlineOverlay({ groups, onToggle }: {
  groups: { id: string; kind: "row" | "col"; start: number; count: number; label: string; collapsed: boolean }[];
  onToggle: (id: string) => void;
}) {
  const [items, setItems] = useState<{ id: string; y: number; h: number; collapsed: boolean; label: string }[]>([]);
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => {
      try {
        const api = getAPI() as any;
        const sheet = api.getActiveWorkbook()?.getActiveSheet?.();
        if (!sheet || !groups.length) { setItems([]); }
        else {
          const scroll = sheet.getScrollState?.() ?? { sheetViewStartRow: 0, offsetY: 0 };
          const from = scroll.sheetViewStartRow ?? 0;
          const heights = (a: number, b: number) => {
            let sum = 0;
            for (let r = a; r < b; r++) sum += Number(sheet.getRowHeight(r) ?? 24) || 0;
            return sum;
          };
          const scrollTop = heights(0, from) + (scroll.offsetY ?? 0);
          const headerH = 24;
          const out: any[] = [];
          for (const g of groups) {
            if (g.kind !== "row") continue;
            const y = headerH + heights(0, g.start) - scrollTop;
            const h = g.collapsed ? 0 : heights(g.start, g.start + g.count);
            if (y < headerH - 6) continue;
            out.push({ id: g.id, y, h, collapsed: g.collapsed, label: g.label });
          }
          setItems(out);
        }
      } catch { /* ignore */ }
      timer = window.setTimeout(tick, 300);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [groups]);
  if (!items.length) return null;
  return (
    <div className="row-outline">
      {items.map((it) => (
        <div key={it.id} className="outline-group" style={{ top: it.y, height: Math.max(it.h, 0) }}>
          <button
            className={"outline-btn" + (it.collapsed ? " collapsed" : "")}
            title={it.label}
            onClick={(e) => { e.stopPropagation(); onToggle(it.id); }}
          >{it.collapsed ? "+" : "−"}</button>
          {!it.collapsed && <span className="outline-line" />}
        </div>
      ))}
    </div>
  );
}

/** 列分组的 Excel 式 ± 覆盖层（横向连线） */
function ColOutlineOverlay({ groups, onToggle }: {
  groups: { id: string; kind: "row" | "col"; start: number; count: number; label: string; collapsed: boolean }[];
  onToggle: (id: string) => void;
}) {
  const [items, setItems] = useState<{ id: string; x: number; w: number; collapsed: boolean; label: string }[]>([]);
  useEffect(() => {
    let timer: number | undefined;
    const tick = () => {
      try {
        const api = getAPI() as any;
        const sheet = api.getActiveWorkbook()?.getActiveSheet?.();
        if (!sheet || !groups.length) { setItems([]); }
        else {
          const scroll = sheet.getScrollState?.() ?? { sheetViewStartColumn: 0, offsetX: 0 };
          const from = scroll.sheetViewStartColumn ?? 0;
          const widths = (a: number, b: number) => {
            let sum = 0;
            for (let c = a; c < b; c++) sum += Number(sheet.getColumnWidth(c) ?? 88) || 0;
            return sum;
          };
          const scrollLeft = widths(0, from) + (scroll.offsetX ?? 0);
          const headerW = 46;
          const out: any[] = [];
          for (const g of groups) {
            if (g.kind !== "col") continue;
            const x = headerW + widths(0, g.start) - scrollLeft;
            const w = g.collapsed ? 0 : widths(g.start, g.start + g.count);
            if (x < headerW - 6) continue;
            out.push({ id: g.id, x, w, collapsed: g.collapsed, label: g.label });
          }
          setItems(out);
        }
      } catch { /* ignore */ }
      timer = window.setTimeout(tick, 300);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [groups]);
  if (!items.length) return null;
  return (
    <div className="col-outline">
      {items.map((it) => (
        <div key={it.id} className="col-outline-group" style={{ left: it.x, width: Math.max(it.w, 0) }}>
          <button
            className={"outline-btn col-outline-btn" + (it.collapsed ? " collapsed" : "")}
            title={it.label}
            onClick={(e) => { e.stopPropagation(); onToggle(it.id); }}
          >{it.collapsed ? "+" : "−"}</button>
          {!it.collapsed && <span className="col-outline-line" />}
        </div>
      ))}
    </div>
  );
}

/** 底部状态栏求和（注入 Univer footer，自动 元/万元/亿元）；onAutoSum 传入时旁边带一个「求和」写入按钮 */
function FooterSum({ info, onAutoSum }: { info: { sum: number; count: number } | null; onAutoSum?: () => void }) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [hostKind, setHostKind] = useState<"stat" | "zoom">("stat");
  useEffect(() => {
    let timer: number | undefined;
    const locate = () => {
      const footer = document.querySelector('.univer-container footer') as HTMLElement | null;
      const sec = footer?.querySelector('section') as HTMLElement | null;
      if (!sec) return false;
      const spans = [...footer!.querySelectorAll('span')].filter((sp) =>
        sp.children.length === 0 && /^(求和|计数|平均值|平均|最大值|最小值)[:：]/.test(sp.textContent.trim()));
      const stat = spans[spans.length - 1];
      const statBox = stat?.closest('div') as HTMLElement | null;
      if (statBox) { setHostKind("stat"); setHost(statBox); return true; }
      // 单格选区原生统计不渲染：放进底栏右侧缩放区，保持“状态栏内”显示
      const zoom = sec.lastElementChild as HTMLElement | null;
      if (zoom) { setHostKind("zoom"); setHost(zoom); return true; }
      setHost(null);
      return false;
    };
    if (!locate()) {
      const retry = () => { if (!locate()) timer = window.setTimeout(retry, 500); };
      retry();
    }
    // 原生统计区会随选区出现/消失（首次 locate 时还没有），要持续重新定位，否则会一直挂在缩放区、原生“求和”也不会被隐藏
    const keep = window.setInterval(() => { locate(); }, 800);
    return () => { window.clearTimeout(timer); window.clearInterval(keep); };
  }, [host]);

  // 原生统计区存在时只隐藏它自己的“求和: xxx”，保留计数/平均等其他原生统计
  useEffect(() => {
    if (!host || !info || hostKind !== "stat") return;
    const hide = () => {
      // Univer 会重建 footer 内的 span；不能只查缓存的 host，要查当前 footer
      const footer = document.querySelector('.univer-container footer');
      [...(footer?.querySelectorAll('span') ?? [])].forEach((sp) => {
        if (sp.children.length === 0 && /^求和[:：]/.test(sp.textContent.trim())) {
          sp.style.display = 'none';
          sp.setAttribute('data-sheetx-sum', '1');
        }
      });
    };
    hide();
    const t = window.setInterval(hide, 700);
    const mo = new MutationObserver(hide);
    try { mo.observe(host, { childList: true, subtree: true, characterData: true }); } catch { /* ignore */ }
    return () => {
      window.clearInterval(t);
      mo.disconnect();
      [...(document.querySelectorAll('.univer-container footer span[data-sheetx-sum="1"]'))].forEach((sp) => {
        (sp as HTMLElement).style.display = '';
        sp.removeAttribute('data-sheetx-sum');
      });
    };
  }, [host, info, hostKind]);

  if (!info) return null;
  const abs = Math.abs(info.sum);
  const unit = abs >= 1e8 ? "亿元" : abs >= 1e4 ? "万元" : "元";
  const scaled = abs >= 1e8 ? info.sum / 1e8 : abs >= 1e4 ? info.sum / 1e4 : info.sum;
  const text = `${scaled.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${unit}`;
  const pill = (
    <>
      <div className={"footer-sum" + (hostKind === "zoom" ? " in-zoom" : "")} title={`选中 ${info.count} 个数值；原始合计 ${info.sum.toLocaleString("zh-CN", { maximumFractionDigits: 2 })} 元`}>
        Σ {text}
      </div>
      {onAutoSum && (
        <button className="footer-sum-btn" title="自动求和：在选区下方（放不下时右侧）写入 =SUM 公式" onClick={onAutoSum}>
          求和
        </button>
      )}
    </>
  );
  if (!host) return null;
  return createPortal(pill, host);
}

/** 右下角悬浮方向球：小球点开变大球，鼠标距中心越远滚动越快，移出即停 */
function DirectionBall({ showEdge, showBall, hidden }: { showEdge: boolean; showBall: boolean; hidden?: boolean }) {
  const [open, setOpen] = useState(false);
  const vec = useRef({ x: 0, y: 0 });
  const rafRef = useRef<number | undefined>(undefined);
  const lastStepRef = useRef(0);
  const visibleSheets = () => {
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      return { wb, list: (wb?.getSheets?.() ?? []).filter((s: any) => Number(s.getHiddenState?.() ?? 0) === 0) };
    } catch { return { wb: null, list: [] as any[] }; }
  };
  const jumpSheet = (dir: -1 | 1) => {
    const { wb, list } = visibleSheets();
    if (!wb || !list.length) return;
    wb.setActiveSheet(dir < 0 ? list[0] : list[list.length - 1]);
  };
  const stepSheet = (dir: -1 | 1) => {
    const { wb, list } = visibleSheets();
    if (!wb || !list.length) return;
    const active = wb.getActiveSheet?.()?.getSheetId?.();
    const idx = Math.max(0, list.findIndex((s: any) => s.getSheetId?.() === active));
    const next = Math.max(0, Math.min(list.length - 1, idx + dir));
    wb.setActiveSheet(list[next]);
  };

  const jumpEdge = (dir: "up" | "down" | "left" | "right") => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      if (!sheet) return;
      const st = sheet.getScrollState?.() ?? { sheetViewStartRow: 0, sheetViewStartColumn: 0 };
      const r = st.sheetViewStartRow ?? 0;
      const c = st.sheetViewStartColumn ?? 0;
      const lastRow = Math.max(0, Number(sheet.getLastRow?.() ?? 0));
      const lastCol = Math.max(0, Number(sheet.getLastColumn?.() ?? 0));
      const nr = dir === "up" ? 0 : dir === "down" ? lastRow : r;
      const nc = dir === "left" ? 0 : dir === "right" ? lastCol : c;
      sheet.scrollToCell(nr, nc, 0);
    } catch { /* ignore */ }
  };

  useEffect(() => {
    if (!open) return;
    let sheet: any;
    try { sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.(); } catch { /* ignore */ }
    if (!sheet) return;
    const lastRow = Math.max(0, Number(sheet.getLastRow?.() ?? 0));
    const lastCol = Math.max(0, Number(sheet.getLastColumn?.() ?? 0));
    const tick = (t: number) => {
      rafRef.current = window.requestAnimationFrame(tick);
      if (t - lastStepRef.current < 45) return;
      lastStepRef.current = t;
      const { x, y } = vec.current;
      const mag = Math.min(1, Math.hypot(x, y));
      if (mag < 0.06) return;
      const speed = Math.min(1, (mag - 0.06) / 0.94);
      const stepY = Math.round((1 + speed * 16) * (y < 0 ? -1 : 1));
      const stepX = Math.round((1 + speed * 10) * (x < 0 ? -1 : 1));
      let st: any;
      try { st = sheet.getScrollState?.(); } catch { /* ignore */ }
      if (!st) return;
      const r = st.sheetViewStartRow ?? 0;
      const c = st.sheetViewStartColumn ?? 0;
      const nr = Math.max(0, Math.min(lastRow, r + stepY));
      const nc = Math.max(0, Math.min(lastCol, c + stepX));
      if (nr === r && nc === c) return;
      try { sheet.scrollToCell(nr, nc, 0); } catch { /* ignore */ }
    };
    rafRef.current = window.requestAnimationFrame(tick);
    return () => { if (rafRef.current) window.cancelAnimationFrame(rafRef.current); };
  }, [open]);

  const collapse = () => {
    setOpen(false);
    vec.current = { x: 0, y: 0 };
    if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
  };

  const onMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const nx = ((e.clientX - (r.left + r.width / 2)) / (r.width / 2)) * 0.98;
    const ny = ((e.clientY - (r.top + r.height / 2)) / (r.height / 2)) * 0.98;
    vec.current = { x: Math.max(-1, Math.min(1, nx)), y: Math.max(-1, Math.min(1, ny)) };
  };

  // 打开右侧面板时自动隐藏方向舵（设置可关）；隐藏前先收起展开态，避免残留
  useEffect(() => { if (hidden) setOpen(false); }, [hidden]);

  return (
    <>
      {showEdge && createPortal(
        <div className="edge-nav">
          <button className="edge-nav-btn" title="跳到第一个工作表" onClick={() => jumpSheet(-1)}>
            <svg viewBox="0 0 24 24"><polyline points="14 5 6 12 14 19" /><polyline points="21 5 13 12 21 19" /></svg>
          </button>
          <button className="edge-nav-btn" title="前一个工作表" onClick={() => stepSheet(-1)}>
            <svg viewBox="0 0 24 24"><polyline points="15 5 7 12 15 19" /></svg>
          </button>
          <button className="edge-nav-btn" title="后一个工作表" onClick={() => stepSheet(1)}>
            <svg viewBox="0 0 24 24"><polyline points="9 5 17 12 9 19" /></svg>
          </button>
          <button className="edge-nav-btn" title="跳到最后一个工作表" onClick={() => jumpSheet(1)}>
            <svg viewBox="0 0 24 24"><polyline points="3 5 11 12 3 19" /><polyline points="10 5 18 12 10 19" /></svg>
          </button>
        </div>,
        document.body,
      )}
      {showBall && !hidden && createPortal(
        open ? (
          <div className="nav-ball big" onMouseMove={onMove} onMouseLeave={collapse} title="移动鼠标控制方向与速度，移出圆圈即停止">
            <div className="nav-ball-center" />
            <div className="nav-ball-hint">移出圆圈停止</div>
          </div>
        ) : (
          <div className="nav-dock">
            <button className="nav-tri up" title="跳到已用区域顶部" onClick={() => jumpEdge("up")}>▲</button>
            <button className="nav-tri down" title="跳到已用区域底部" onClick={() => jumpEdge("down")}>▼</button>
            <button className="nav-tri left" title="跳到已用区域最左" onClick={() => jumpEdge("left")}>◀</button>
            <button className="nav-tri right" title="跳到已用区域最右" onClick={() => jumpEdge("right")}>▶</button>
            <button className="nav-ball" title="方向舵：鼠标移入自动展开，控制快速滚动"
              onMouseEnter={() => setOpen(true)}
              onClick={(e) => { e.stopPropagation(); setOpen(true); }}>◎</button>
          </div>
        ),
        document.body,
      )}
    </>
  );
}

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
};

function Icon({ name }: { name: string }) {
  return <span className="icon-svg">{ICONS[name] ?? null}</span>;
}

function HelpVisual({ kind }: { kind: string }) {
  if (kind === "pivot" || kind === "table") {
    return (
      <div className="help-visual hv-table">
        <div className="hv-table-row hv-head"><span>部门</span><span>一月</span><span>二月</span></div>
        <div className="hv-table-row"><span>A</span><span className="num">1,200</span><span className="num">980</span></div>
        <div className="hv-table-row"><span>B</span><span className="num">760</span><span className="num">1,050</span></div>
        <div className="hv-caption">{kind === "pivot" ? "行 × 列分组，值自动汇总" : "首行表头，下面逐行数据"}</div>
      </div>
    );
  }
  if (kind === "chart") {
    return (
      <div className="help-visual hv-chart">
        <svg viewBox="0 0 220 110" aria-hidden="true">
          <line x1="16" y1="94" x2="210" y2="94" />
          <rect x="34" y="58" width="22" height="36" rx="3" />
          <rect x="72" y="36" width="22" height="58" rx="3" />
          <rect x="110" y="48" width="22" height="46" rx="3" />
          <rect x="148" y="22" width="22" height="72" rx="3" />
          <polyline points="45,55 83,33 121,45 159,19" />
        </svg>
        <div className="hv-caption">柱状 / 折线 / 组合图都来自选区数据</div>
      </div>
    );
  }
  if (kind === "format") {
    return (
      <div className="help-visual hv-format">
        <span className="hv-chip strong">B</span><span className="hv-chip italic">I</span><span className="hv-chip underline">U</span>
        <span className="hv-swatch" style={{ background: "#1f2937" }} /><span className="hv-swatch" style={{ background: "#2f6bff" }} /><span className="hv-swatch" style={{ background: "#f59e0b" }} />
        <div className="hv-caption">加粗、斜体、颜色、对齐、边框、数字格式</div>
      </div>
    );
  }
  if (kind === "merge") {
    return (
      <div className="help-visual hv-grid">
        <div className="hv-merge-box">合并区域</div><div className="hv-grid-side">普通单元格</div>
        <div className="hv-caption">合并只保留左上角内容；拆分恢复普通单元格</div>
      </div>
    );
  }
  if (kind === "grid") {
    return (
      <div className="help-visual hv-gridline">
        <div className="hv-lines"><span /><span /><span /><span /><span /><span /><span /><span /><span /></div>
        <div className="hv-caption">网格线是视图辅助线，不是边框</div>
      </div>
    );
  }
  if (kind === "split") {
    return (
      <div className="help-visual hv-split">
        <div className="hv-mini"><b>减免本金</b><span /><span /></div>
        <div className="hv-mini"><b>逾期本金</b><span /><span /></div>
        <div className="hv-mini"><b>剩余本金</b><span /><span /></div>
        <div className="hv-caption">一个值字段一张汇总表</div>
      </div>
    );
  }
  if (kind === "keys") {
    return (
      <div className="help-visual hv-keys">
        <kbd>⌘</kbd><kbd>S</kbd><span>保存</span><kbd>⌘</kbd><kbd>O</kbd><span>打开</span><kbd>⌘</kbd><kbd>Enter</kbd><span>填满选区</span>
        <div className="hv-caption">Mac 用 ⌘，Windows 用 Ctrl</div>
      </div>
    );
  }
  if (kind === "sql") {
    return (
      <div className="help-visual hv-sql">
        <code>SELECT 部门, SUM(金额)<br />FROM data<br />GROUP BY 部门</code>
        <div className="hv-caption">表名固定为 data；字段可用原列名或 c0/c1</div>
      </div>
    );
  }
  if (kind === "native") {
    return (
      <div className="help-visual hv-native">
        <span className="hv-chip strong">Rust</span><span className="hv-arrow">→</span><span className="hv-chip">DuckDB</span><span className="hv-arrow">→</span><span className="hv-chip">只读分页</span>
        <div className="hv-caption">数据不进入 WebView，适合超大文件</div>
      </div>
    );
  }
  return null;
}

function ChartTypeGlyph({ kind }: { kind: string; horizontal: boolean }) {
  const axis = <path d="M7 4V34H58" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />;
  if (kind === "bar") return (
    <svg viewBox="0 0 64 40">{axis}
      <rect x="14" y="23" width="7" height="11" rx="1" fill="#4472C4" />
      <rect x="25" y="14" width="7" height="20" rx="1" fill="#5B9BD5" />
      <rect x="36" y="19" width="7" height="15" rx="1" fill="#4472C4" />
      <rect x="47" y="9" width="7" height="25" rx="1" fill="#5B9BD5" />
    </svg>
  );
  if (kind === "line") return (
    <svg viewBox="0 0 64 40">{axis}
      <polyline points="11,26 22,18 33,22 44,10 54,14" fill="none" stroke="#4472C4" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="11" cy="26" r="2.2" fill="#4472C4" /><circle cx="22" cy="18" r="2.2" fill="#4472C4" />
      <circle cx="33" cy="22" r="2.2" fill="#4472C4" /><circle cx="44" cy="10" r="2.2" fill="#4472C4" />
      <circle cx="54" cy="14" r="2.2" fill="#4472C4" />
    </svg>
  );
  if (kind === "pie") return (
    <svg viewBox="0 0 64 40">
      <circle cx="32" cy="20" r="14" fill="#E5E7EB" />
      <path d="M32 20 L32 6 A14 14 0 0 1 44.1 27.9 Z" fill="#4472C4" />
      <path d="M32 20 L44.1 27.9 A14 14 0 0 1 19.9 27.9 Z" fill="#ED7D31" />
    </svg>
  );
  if (kind === "area") return (
    <svg viewBox="0 0 64 40">{axis}
      <path d="M11 26 L22 18 L33 22 L44 10 L54 14 L54 34 L11 34 Z" fill="#4472C4" opacity=".28" />
      <polyline points="11,26 22,18 33,22 44,10 54,14" fill="none" stroke="#4472C4" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  if (kind === "doughnut") return (
    <svg viewBox="0 0 64 40">
      <circle cx="32" cy="20" r="13" fill="none" stroke="#E5E7EB" strokeWidth="7" />
      <circle cx="32" cy="20" r="13" fill="none" stroke="#4472C4" strokeWidth="7" strokeDasharray="52 100" transform="rotate(-90 32 20)" />
      <circle cx="32" cy="20" r="13" fill="none" stroke="#ED7D31" strokeWidth="7" strokeDasharray="27 100" strokeDashoffset="-52" transform="rotate(-90 32 20)" />
    </svg>
  );
  if (kind === "heatmap") {
    const fills = ["#DCE6F7", "#8FB3E8", "#4472C4", "#EDD3BF", "#ED7D31", "#F4B183", "#A5A5A5", "#C9C9C9", "#7F7F7F"];
    return <svg viewBox="0 0 64 40">{fills.map((f, i) => <rect key={i} x={10 + (i % 3) * 15} y={4 + Math.floor(i / 3) * 11} width="13" height="9" rx="1.5" fill={f} />)}</svg>;
  }
  if (kind === "bubble") return (
    <svg viewBox="0 0 64 40">{axis}
      <circle cx="21" cy="22" r="7" fill="#4472C4" opacity=".72" />
      <circle cx="38" cy="13" r="5" fill="#ED7D31" opacity=".72" />
      <circle cx="50" cy="25" r="9" fill="#5B9BD5" opacity=".72" />
    </svg>
  );
  return (
    <svg viewBox="0 0 64 40">{axis}
      <rect x="13" y="23" width="7" height="11" rx="1" fill="#4472C4" />
      <rect x="23" y="16" width="7" height="18" rx="1" fill="#5B9BD5" />
      <rect x="33" y="21" width="7" height="13" rx="1" fill="#4472C4" />
      <polyline points="12,25 25,14 37,19 51,8" fill="none" stroke="#ED7D31" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="25" cy="14" r="2.2" fill="#ED7D31" /><circle cx="37" cy="19" r="2.2" fill="#ED7D31" /><circle cx="51" cy="8" r="2.2" fill="#ED7D31" />
    </svg>
  );
}

function LegendPosGlyph({ pos }: { pos: string }) {
  const frame = <rect x="5" y="6" width="54" height="28" rx="2" fill="none" stroke="currentColor" strokeWidth="1.3" opacity=".55" />;
  const block = (x: number, y: number, w: number, h: number) =>
    <rect x={x} y={y} width={w} height={h} rx="1.5" fill="#1f2937" />;
  return (
    <svg viewBox="0 0 64 40" aria-hidden="true">
      {frame}
      {pos === "top" && block(16, 1, 32, 5)}
      {pos === "bottom" && block(16, 34, 32, 5)}
      {pos === "right" && block(54, 12, 7, 16)}
      {pos === "leftTop" && block(9, 9, 20, 6)}
      {pos === "rightTop" && block(35, 9, 20, 6)}
      {pos === "none" && <path d="M12 10 L52 34" stroke="#b42318" strokeWidth="2" strokeLinecap="round" />}
    </svg>
  );
}

/* 可自定义显示的功能项（按用途分组，在设置弹窗里勾选） */
const FEATURE_GROUPS = [
  {
    title: "文件",
    items: [
      { key: "new", label: "新建" },
      { key: "open", label: "打开" },
      { key: "save", label: "保存" },
      { key: "saveAs", label: "另存为" },
      { key: "recents", label: "最近打开" },
    ],
  },
  {
    title: "数据处理",
    items: [
      { key: "beautify", label: "一键美化表头" },
      { key: "filter", label: "筛选" },
      { key: "freeze", label: "冻结窗格" },
      { key: "group", label: "数据分组（折叠/展开）" },
      { key: "text2num", label: "文本转数值" },
      { key: "sort", label: "升序 / 降序" },
      { key: "dateTools", label: "日期提取（年 / 年月）" },
      { key: "summary", label: "一键汇总（汇总表）" },
      { key: "toc", label: "一键生成目录" },
      { key: "search", label: "查找（内容/公式）" },
      { key: "sheets", label: "工作表管理（隐藏/删除）" },
      { key: "dataTools", label: "数据工具（条件格式/重复/统计）" },
      { key: "chart", label: "插入图表" },
      { key: "chartCollection", label: "图表集合（全部图表整理）" },
      { key: "sql", label: "SQL 只读窗口" },
      { key: "native", label: "原生大数据窗口（桌面版）" },
    ],
  },
  {
    title: "界面",
    items: [
      { key: "formatbar", label: "格式工具栏（字体/颜色/对齐等）" },
      { key: "autosave", label: "显示自动保存开关" },
      { key: "status", label: "显示保存状态" },
      { key: "navBall", label: "右下角滚动方向盘" },
      { key: "edgeNav", label: "右侧上一张/下一张工作表" },
      { key: "ai", label: "智能助手按钮" },
    ],
  },
] as const;
const FEATURE_DEFS: { key: string; label: string }[] = FEATURE_GROUPS.flatMap((g) => [...g.items] as { key: string; label: string }[]);
const DEFAULT_OFF = new Set<string>([]);
type FeatureKey = string;
const ALL_ON: Record<string, boolean> = Object.fromEntries(
  FEATURE_DEFS.map((f) => [f.key, !DEFAULT_OFF.has(f.key)]),
);

function loadFeatures(): Record<string, boolean> {
  try {
    return { ...ALL_ON, ...JSON.parse(localStorage.getItem("sheetx.features") ?? "{}") };
  } catch {
    return { ...ALL_ON };
  }
}

/* ---------- 界面偏好：图标大小 / 风格 ---------- */
type IconSizeKey = "small" | "normal" | "large" | "xlarge";
const ICON_SIZES: { key: IconSizeKey; label: string; icon: number; btn: number }[] = [
  { key: "small", label: "小", icon: 14, btn: 26 },
  { key: "normal", label: "标准", icon: 16, btn: 30 },
  { key: "large", label: "大", icon: 19, btn: 34 },
  { key: "xlarge", label: "特大", icon: 22, btn: 38 },
];
type ThemeKey = "light" | "dark" | "spring" | "summer" | "autumn" | "winter";
const THEMES: { key: ThemeKey; label: string; color: string }[] = [
  { key: "light", label: "浅色", color: "#f5f6f8" },
  { key: "dark", label: "深色", color: "#1e2126" },
  { key: "spring", label: "春·青芽", color: "#4f9d69" },
  { key: "summer", label: "夏·碧波", color: "#1f8a9e" },
  { key: "autumn", label: "秋·琥珀", color: "#b7791f" },
  { key: "winter", label: "冬·雪松", color: "#4a7bd1" },
];
const THEME_KEYS = THEMES.map((t) => t.key);
interface SearchHit {
  docKey: string; docName: string; sheetId: string; sheetName: string;
  row: number; col: number; addr: string; value: string; formula?: string;
}
function parseDateCell(v: any): Date | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === "number") {
    // Excel 序列日期（约 1900-2099）
    if (v >= 20000 && v < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
      return isNaN(d.getTime()) ? null : d;
    }
    const s = String(v);
    if (/^\d{8}$/.test(s)) {
      const y = Number(s.slice(0, 4)), m = Number(s.slice(4, 6)), d = Number(s.slice(6, 8));
      if (y >= 1900 && y <= 2999 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        const dt = new Date(y, m - 1, d);
        if (dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d) return dt;
      }
    }
    if (/^\d{6}$/.test(s)) {
      const y = Number(s.slice(0, 4)), m = Number(s.slice(4, 6));
      if (y >= 1900 && y <= 2999 && m >= 1 && m <= 12) return new Date(y, m - 1, 1);
    }
    if (/^\d{4}$/.test(s)) {
      const y = Number(s);
      if (y >= 1900 && y <= 2999) return new Date(y, 0, 1);
    }
    return null;
  }
  if (typeof v === "string") {
    const t = v.trim();
    if (!t) return null;
    let m = t.match(/^(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2})日?)?$/);
    if (!m) m = t.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) {
      const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3] ?? 1);
      if (y >= 1900 && y <= 2999 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        const dt = new Date(y, mo - 1, d);
        if (dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d) return dt;
      }
      return null;
    }
    if (/^\d{6}$/.test(t)) {
      const y = Number(t.slice(0, 4)), mo = Number(t.slice(4, 6));
      if (y >= 1900 && y <= 2999 && mo >= 1 && mo <= 12) return new Date(y, mo - 1, 1);
      return null;
    }
    if (/^\d{4}$/.test(t)) {
      const y = Number(t);
      return y >= 1900 && y <= 2999 ? new Date(y, 0, 1) : null;
    }
    const ts = Date.parse(t);
    if (!isNaN(ts)) return new Date(ts);
    return null;
  }
  return null;
}

/** 多列重复值判定时拼接各列的分隔符：用不可见的控制字符，避免 "ab"+"c" 与 "a"+"bc" 撞成同一个键 */
const DUP_KEY_SEP = "\u0001";

/** 文件内容指纹：文件名/大小相同但内容不同的两个文件要区分开。
 *  只按“非空单元格的值”做稳定采样（忽略行列数、样式、__stats 等 xlsx 往返会变化的字段），
 *  这样“在 SheetX 里保存后重新打开”仍能认出是同一份文件。 */
function snapshotFingerprint(snap: any): string {
  let h = 0x811c9dc5;
  const push = (s: string) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } };
  const sheets = Array.isArray(snap?.sheets) ? snap.sheets : Object.values(snap?.sheets ?? {});
  push(`s${sheets.length};`);
  let budget = 3000;
  for (const sd of sheets as any[]) {
    push(`n:${sd?.name ?? ""};`);
    const cd = sd?.cellData ?? {};
    const rows = Object.keys(cd).map(Number).sort((a, b) => a - b);
    for (const r of rows) {
      const row = cd[r] ?? {};
      const cols = Object.keys(row).map(Number).sort((a, b) => a - b);
      for (const c of cols) {
        const cell = row[c];
        const v = cell && typeof cell === "object" ? cell.v : cell;
        if (v === null || v === undefined || v === "") continue;
        push(`${r},${c}=${typeof v}:${String(v)};`);
        if (--budget <= 0) break;
      }
      if (budget <= 0) break;
    }
    if (budget <= 0) break;
  }
  return (h >>> 0).toString(36);
}

interface UiPrefs { iconSize: IconSizeKey; theme: ThemeKey; defaultOpen: boolean; minimal: boolean; hoverSpeed: HoverSpeed; hideNavWhenAgent: boolean; logEnabled: boolean }
const HOVER_SPEEDS: { key: HoverSpeed; label: string }[] = [
  { key: "slow", label: "慢" },
  { key: "normal", label: "正常" },
  { key: "fast", label: "快" },
];
const DEFAULT_UI: UiPrefs = { iconSize: "normal", theme: "light", defaultOpen: false, minimal: false, hoverSpeed: "normal", hideNavWhenAgent: true, logEnabled: true };
function loadUiPrefs(): UiPrefs {
  try {
    const prefs = { ...DEFAULT_UI, ...JSON.parse(localStorage.getItem("sheetx.ui") ?? "{}") };
    if (!THEME_KEYS.includes(prefs.theme)) prefs.theme = "light";
    if (!["slow", "normal", "fast"].includes(prefs.hoverSpeed)) prefs.hoverSpeed = "normal";
    return prefs;
  }
  catch { return { ...DEFAULT_UI }; }
}

/* ---------- 打开的文档（每个标签一个） ---------- */
interface Doc {
  key: string;
  name: string;
  ref: FileRef | null;
  snapshot: any;
  dirty: boolean;
  pivotCount?: number;
  pivotSheets?: string[];
  pivotRaw?: any;
  evicted?: boolean;
  sparse?: { path: string; sheet: string; rows: number; cols: number };
}

/** 大文档不做频繁全量快照/会话/备份，避免切标签和点按钮时卡死 */

function isLargeDoc(doc: Doc | undefined | null): boolean {
  if (!doc?.snapshot) return false;
  const stats = doc.snapshot.__stats;
  if (stats && Number.isFinite(Number(stats.cells))) return Number(stats.cells) >= LIMITS.tauriNormalMaxCells;
  const sheets = Array.isArray(doc.snapshot.sheets) ? doc.snapshot.sheets : Object.values(doc.snapshot.sheets ?? {});
  let cells = 0;
  for (const sd of sheets as any[]) {
    cells += Math.max(0, Number(sd?.rowCount ?? 0)) * Math.max(1, Number(sd?.columnCount ?? 1));
    if (cells >= LIMITS.tauriNormalMaxCells) return true;
  }
  return cells >= LIMITS.tauriNormalMaxCells;
}

function docKeyFor(ref: FileRef | null) {
  return ref?.path || (ref?.handle ? `${ref.handle.name}-${Math.random().toString(36).slice(2, 6)}` : "doc-" + Math.random().toString(36).slice(2, 8));
}

export default function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const initedRef = useRef(false);

  const firstNameRef = useRef(blankName());
  const firstName = firstNameRef.current;
  const firstDoc: Doc = { key: docKeyFor(null), name: firstName, ref: null, snapshot: blankSnapshot(), dirty: false };

  const docsRef = useRef<Doc[]>([firstDoc]);
  const activeKeyRef = useRef(firstDoc.key);
  const dirtyRef = useRef(false);
  const loadingRef = useRef(false); // 加载/切换文档期间的初始化 mutation 不算用户编辑
  const userEditRef = useRef(false); // 加载窗口内是否发生了真实用户输入
  const guardTimerRef = useRef<number | undefined>(undefined);
  /** 只改了“页面”的标签：页面已单独存进 IndexedDB（pageStore），关闭标签不需要再弹“未保存”确认 */
  const pagesOnlyDirtyRef = useRef<Set<string>>(new Set());
  /** 标记当前文档有未保存的修改。
   *  加载窗口内的真实用户输入靠 userEditRef 保住 dirty（见 markLoading），
   *  加载窗口外的调用（建图表/动画、改图表等）也必须置脏，否则切标签时会沿用旧快照而丢掉这些改动。 */
  const markUserEdited = () => {
    pagesOnlyDirtyRef.current.delete(activeKeyRef.current);
    userEditRef.current = true;
    dirtyRef.current = true;
    setDirty(true);
    setStatus("未保存");
    const key = activeKeyRef.current;
    docsRef.current = docsRef.current.map((d) => (d.key === key ? { ...d, dirty: true } : d));
    setDocs(docsRef.current);
  };
  /** 页面改动：照样置脏（会话/备份会带上页面），但页面已经单独落盘，关闭标签时不必因此弹确认。
   *  如果文档本来就有别的未保存修改，仍按普通修改处理。
   *  “本来就有”指的是页面之外的修改：连续建第二张页面、或建完再改名时，文档只是因为上一次页面改动才带脏，
   *  这时仍然算“只改了页面”，否则关闭标签会多弹一次确认。 */
  const markPagesEdited = () => {
    const key = activeKeyRef.current;
    const wasDirty = dirtyRef.current || !!docsRef.current.find((d) => d.key === key)?.dirty;
    const hadOtherEdits = wasDirty && !pagesOnlyDirtyRef.current.has(key);
    markUserEdited();
    if (!hadOtherEdits) pagesOnlyDirtyRef.current.add(key);
  };
  /** 进入加载态：加载引发的 mutation 会不断续期，静默 600ms 后自动结束。
   *  reset=true 表示开始一次新加载；加载窗口内的真实键盘/粘贴输入不能被清 dirty。 */
  const markLoading = (reset = false) => {
    if (reset) userEditRef.current = false;
    loadingRef.current = true;
    window.clearTimeout(guardTimerRef.current);
    guardTimerRef.current = window.setTimeout(() => {
      loadingRef.current = false;
      const key = activeKeyRef.current;
      const hadUserEdit = userEditRef.current || dirtyRef.current;
      if (hadUserEdit) {
        dirtyRef.current = true;
        setDirty(true);
        setStatus("未保存");
        docsRef.current = docsRef.current.map((d) => (d.key === key ? { ...d, dirty: true } : d));
        setDocs(docsRef.current);
        return;
      }
      // 加载态的 mutation 不算修改：把激活标签恢复为“未修改”
      dirtyRef.current = false;
      setDirty(false);
      setStatus("就绪");
      docsRef.current = docsRef.current.map((d) => (d.key === key ? { ...d, dirty: false } : d));
      setDocs(docsRef.current);
    }, 600);
  };
  const nameRef = useRef(firstName);
  const autoSaveRef = useRef(true);
  const saveLocksRef = useRef<Set<string>>(new Set());
  /** 写回时发现文件被外部改过、用户还没决定是否覆盖的文档：暂停它的自动保存，避免每 15 秒静默重试失败 */
  const saveBlockedRef = useRef<Set<string>>(new Set());
  const sessionWarnedRef = useRef(false);
  const sessionSizeWarnedRef = useRef(false);
  /** 恢复点写入失败（配额、内容无法序列化等）只提示一次 */
  const sessionSaveFailWarnedRef = useRef(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!loadingRef.current) return;
      if (e.key === "Backspace" || e.key === "Delete" || e.key === "Enter" ||
          (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey)) markUserEdited();
    };
    const onPaste = () => { if (loadingRef.current) markUserEdited(); };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("paste", onPaste, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("paste", onPaste, true);
    };
  }, []);

  const [docs, setDocs] = useState<Doc[]>([firstDoc]);
  const [chartVersion, setChartVersion] = useState(0);
  const [showChart, setShowChart] = useState(false);
  const [chartKind, setChartKind] = useState<"bar" | "line" | "pie" | "doughnut" | "area" | "combo" | "heatmap" | "bubble">("bar");
  const [chartGrouping, setChartGrouping] = useState<"clustered" | "stacked" | "percentStacked" | "standard">("clustered");
  const [chartHorizontal, setChartHorizontal] = useState(false);
  const [chartTitle, setChartTitle] = useState("");
  const [chartSubtitle, setChartSubtitle] = useState("");
  const [chartSeriesLabels, setChartSeriesLabels] = useState<string[]>([]);
  const [editingChartId, setEditingChartId] = useState<string | null>(null);
  const [chartPalette, setChartPalette] = useState<keyof typeof CHART_PALETTES>("office");
  const [chartLegend, setChartLegend] = useState<"top" | "bottom" | "right" | "leftTop" | "rightTop" | "none">("right");
  const [chartDataLabels, setChartDataLabels] = useState(false);
  const [chartDataLabelPos, setChartDataLabelPos] = useState<"center" | "top">("top");
  const [chartLabelDecimals, setChartLabelDecimals] = useState(2);
  const [chartLabelFormat, setChartLabelFormat] = useState<ChartValueFormat>("raw");
  const [chartBarDataLabels, setChartBarDataLabels] = useState(false);
  const [chartBarLabelPos, setChartBarLabelPos] = useState<"center" | "top">("top");
  const [chartBarLabelDecimals, setChartBarLabelDecimals] = useState(2);
  const [chartBarLabelFormat, setChartBarLabelFormat] = useState<ChartValueFormat>("raw");
  const [chartLineDataLabels, setChartLineDataLabels] = useState(false);
  const [chartLineLabelPos, setChartLineLabelPos] = useState<"center" | "top">("top");
  const [chartLineLabelDecimals, setChartLineLabelDecimals] = useState(2);
  const [chartLineLabelFormat, setChartLineLabelFormat] = useState<ChartValueFormat>("raw");
  const [chartAxisFormat, setChartAxisFormat] = useState<ChartValueFormat>("raw");
  const [chartAxisDecimals, setChartAxisDecimals] = useState(2);
  const [chartAxis2Format, setChartAxis2Format] = useState<ChartValueFormat>("raw");
  const [chartAxis2Decimals, setChartAxis2Decimals] = useState(2);
  const [chartShowAxisX, setChartShowAxisX] = useState(true);
  const [chartShowAxisY, setChartShowAxisY] = useState(true);
  const [chartShowAxisY2, setChartShowAxisY2] = useState(true);
  const [chartShowAxisTitles, setChartShowAxisTitles] = useState(true);
  const [chartLinkFormat, setChartLinkFormat] = useState(true);
  const [chartShowAxisXTitle, setChartShowAxisXTitle] = useState(true);
  const [chartShowAxisYTitle, setChartShowAxisYTitle] = useState(true);
  const [chartShowAxisY2Title, setChartShowAxisY2Title] = useState(true);
  const [chartLegendBorder, setChartLegendBorder] = useState(false);
  const [chartComboSwap, setChartComboSwap] = useState(false);
  const [chartTab, setChartTab] = useState<"data" | "labels" | "axes" | "legend">("data");
  const [chartAxisX, setChartAxisX] = useState("");
  const [chartAxisY, setChartAxisY] = useState("");
  const [chartAxisY2, setChartAxisY2] = useState("");
  const [chartRangeText, setChartRangeText] = useState("");
  const [chartRangeObj, setChartRangeObj] = useState<{ row: number; col: number; rows: number; cols: number } | null>(null);
  const [chartFields, setChartFields] = useState<ChartField[]>([]);
  const [chartCategoryCol, setChartCategoryCol] = useState<number | null>(null);
  const [chartValueCols, setChartValueCols] = useState<number[]>([]);
  const [chartAggregate, setChartAggregate] = useState(true);
  const [chartSeparateSheet, setChartSeparateSheet] = useState(false);
  const [chartSourceSheetName, setChartSourceSheetName] = useState("");
  const [activeKey, setActiveKey] = useState(firstDoc.key);
  const [status, setStatus] = useState("就绪");
  const [dirty, setDirty] = useState(false);
  /* 标签多到溢出时，把当前激活的标签滚进标签栏可视区（切换/新建标签后都会触发） */
  useEffect(() => {
    const bar = document.querySelector(".doc-tabs") as HTMLElement | null;
    const tab = bar?.querySelector(".doc-tab.active") as HTMLElement | null;
    if (!bar || !tab) return;
    const br = bar.getBoundingClientRect(), tr = tab.getBoundingClientRect();
    if (tr.right > br.right) bar.scrollLeft += tr.right - br.right + 8;
    else if (tr.left < br.left) bar.scrollLeft -= br.left - tr.left + 8;
  }, [activeKey, docs.length]);
  const [autoSave, setAutoSave] = useState(() => {
    try { const v = localStorage.getItem("sheetx.autosave"); return v === null ? canWriteBack : v === "1"; }
    catch { return canWriteBack; }
  });
  const [recents, setRecents] = useState<RecentEntry[]>([]);
  type PopKind = "recents" | "color" | "bg" | "freeze" | "clear" | "dataTools" | "valign" | "numfmt" | "align" | "group" | "sheets" | "dateTools";
  const [pop, setPop] = useState<{ kind: PopKind; anchor: HTMLElement } | null>(null);
  const openPop = (kind: PopKind, anchor: HTMLElement) => setPop({ kind, anchor });
  const closePop = () => { setPop(null); setSheetSel([]); };

  const sheetMgr = () => {
    const api = getAPI() as any;
    const wb = api.getActiveWorkbook();
    const all: any[] = wb?.getSheets?.() ?? [];
    const activeId = wb?.getActiveSheet?.()?.getSheetId?.();
    const hiddenOf = (s: any) => Number(s?.getHiddenState?.() ?? 0) > 0;
    const idOf = (s: any) => s?.getSheetId?.() ?? "";
    const nameOf = (s: any) => s?.getSheetName?.() ?? "";
    const run = async (action: "hide" | "unhide" | "delete" | "rename" | "copy" | "up" | "down") => {
      const sel = all.filter((s) => sheetSel.includes(idOf(s)));
      if (!sel.length) return showToast("请先勾选工作表");
      // 重命名 / 复制 / 上移 / 下移 只针对单个选中的表
      const single = action === "rename" || action === "copy" || action === "up" || action === "down";
      if (single && sel.length !== 1) return showToast("请只勾选一个工作表");
      if (!single) logEvent({ type: `sheet.${action}`, actor: "user", action: action === "delete" ? "删除工作表" : action === "hide" ? "隐藏工作表" : "取消隐藏", detail: sel.map(nameOf).join("、") });
      if (single) {
        const target = sel[0];
        const tid = idOf(target);
        const unitId = wb.getId();
        if (action === "rename") {
          const oldName = nameOf(target);
          const input = window.prompt(`把工作表「${oldName}」重命名为：`, oldName);
          if (input === null) return; // 用户取消
          let name: string;
          try {
            // 与 AI 的 sheet_op.rename 用同一套校验（唯一、不含 []:*?/\、长度上限），规则见 validateSheetName
            name = validateSheetName(input, all.map(nameOf), oldName);
          } catch (e: any) {
            return showToast(e?.message ?? "名称不合法");
          }
          if (!(await api.executeCommand("sheet.command.set-worksheet-name", { unitId, subUnitId: tid, name }))) return showToast("重命名失败");
          logEvent({ type: "sheet.rename", actor: "user", action: "重命名工作表", detail: `${oldName} → ${name}` });
          showToast(`已重命名为「${name}」`);
        } else if (action === "copy") {
          // 引擎命令：完整复制数据/样式/合并/冻结，副本名自动生成「原名 （副本）」，排在原表后面；
          // 图表/图片/页面按 sheetId 记账，留在原表（副本是新 sheetId），见探针核对
          if (!(await api.executeCommand("sheet.command.copy-sheet", { unitId, subUnitId: tid }))) return showToast("复制失败");
          logEvent({ type: "sheet.copy", actor: "user", action: "复制工作表", detail: nameOf(target) });
          showToast(`已复制「${nameOf(target)}」，副本排在原表后面`);
        } else {
          // 顺序 = 引擎 sheetOrder（wb.getSheets() 即按此顺序返回），上移/下移=与前/后一张交换
          const order = all.indexOf(target);
          const to = action === "up" ? order - 1 : order + 1;
          if (to < 0) return showToast(`「${nameOf(target)}」已经在最前面`);
          if (to >= all.length) return showToast(`「${nameOf(target)}」已经在最后面`);
          if (!(await api.executeCommand("sheet.command.set-worksheet-order", { unitId, subUnitId: tid, order: to }))) return showToast("移动失败");
          logEvent({ type: `sheet.${action}`, actor: "user", action: action === "up" ? "工作表上移" : "工作表下移", detail: nameOf(target) });
          showToast(action === "up" ? `已上移「${nameOf(target)}」` : `已下移「${nameOf(target)}」`);
        }
        setSheetSel([]);
        setSheetTick((v) => v + 1);
        invalidateMeta(); // 改名/排序后让 AI 上下文和大纲立即拿到新表名/新顺序
        return activeId;
      }
      if (action === "delete") {
        if (!window.confirm(`确定删除选中的 ${sel.length} 个工作表吗？此操作不可撤销。`)) return;
        if (all.length - sel.length < 1) return showToast("至少保留一个工作表");
        const visibleSel = sel.filter((s) => !hiddenOf(s));
        const visibleAll = all.filter((s) => !hiddenOf(s));
        if (visibleAll.length - visibleSel.length < 1) return showToast("至少保留一个可见工作表");
        for (const s of sel) await api.executeCommand("sheet.command.remove-sheet", { subUnitId: idOf(s) });
        showToast(`已删除 ${sel.length} 个工作表`);
      } else if (action === "hide") {
        const visibleSel = sel.filter((s) => !hiddenOf(s));
        if (!visibleSel.length) return showToast("选中的工作表已经隐藏");
        const visibleAll = all.filter((s) => !hiddenOf(s));
        if (visibleAll.length - visibleSel.length < 1) return showToast("至少保留一个可见工作表");
        for (const s of visibleSel) await api.executeCommand("sheet.command.set-worksheet-hidden", { unitId: wb.getId(), subUnitId: idOf(s), hidden: 1 });
        showToast(`已隐藏 ${visibleSel.length} 个工作表`);
      } else {
        const hiddenSel = sel.filter((s) => hiddenOf(s));
        if (!hiddenSel.length) return showToast("选中的工作表没有隐藏");
        // Univer 的 hide 命令只接受隐藏；取消隐藏走底层 mutation
        for (const s of hiddenSel) await api.executeCommand("sheet.mutation.set-worksheet-hidden", { unitId: wb.getId(), subUnitId: idOf(s), hidden: 0 });
        showToast(`已取消隐藏 ${hiddenSel.length} 个工作表`);
      }
      setSheetSel([]);
      setSheetTick((v) => v + 1);
      return activeId;
    };
    return { wb, all, activeId, hiddenOf, idOf, nameOf, run };
  };
  const painterRef = useRef<any>(null);
  const suspendFmtRef = useRef(false);
  const groupsRef = useRef<Record<string, { id: string; kind: "row" | "col"; start: number; count: number; label: string; collapsed: boolean; sheetId?: string; level?: number }[]>>({});
  const [groupVersion, setGroupVersion] = useState(0);
  const [sheetSel, setSheetSel] = useState<string[]>([]);
  const [sheetTick, setSheetTick] = useState(0);
  // 目录 / 查找结果表按“表自己的 sheetId”记录，每个文档可以有多张，互不覆盖
  type TocLink = { sheetId: string; rows: Record<number, string> };
  type SearchLinkRow = { docKey: string; docName: string; sheetId: string; row: number; col: number };
  const tocRef = useRef<Record<string, Record<string, TocLink>>>({});
  const searchLinkRef = useRef<Record<string, Record<string, { sheetId: string; rows: Record<number, SearchLinkRow> }>>>({});
  const searchRestoreRef = useRef<Record<string, { groups: Record<string, boolean>; sheets: Record<string, number> }>>({});
  const chartsRef = useRef<Record<string, any[]>>({});
  const animationsRef = useRef<Record<string, AnimSpec[]>>({});
  const [animVersion, setAnimVersion] = useState(0);
  const pagesRef = useRef<Record<string, PageDoc[]>>({});
  const [pagesVersion, setPagesVersion] = useState(0);
  const [showPages, setShowPages] = useState(false);
  const [activePageId, setActivePageId] = useState<string | null>(null);
  const prevMinimalRef = useRef<boolean | null>(null);
  const chartRawRef = useRef<Record<string, any[]>>({});
  const imagesRef = useRef<Record<string, any[]>>({});
  const chartSheetsRef = useRef<Record<string, any[]>>({});
  const [showSearch, setShowSearch] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [searchScope, setSearchScope] = useState<"sheet" | "book" | "all">("book");
  const [searchFormula, setSearchFormula] = useState(false);
  const [searchReplace, setSearchReplace] = useState("");
  const [searchOpts, setSearchOpts] = useState<SearchOptions>(() => loadSearchOptions());
  /** 「全部替换」跨文档时的撤销联动入口：Univer 的撤销只覆盖活动工作簿，其余文档的快照改动
   *  要在下一次撤销（univer.command.undo）时由这里联动恢复（见 armReplaceUndo）。
   *  restore 返回实际恢复的文档份数。 */
  const replaceUndoRef = useRef<{ restore: () => Promise<number> } | null>(null);
  const [searchResults, setSearchResults] = useState<SearchHit[]>([]);
  const [searchPos, setSearchPos] = useState(-1);
  const [searchActive, setSearchActive] = useState(false);
  const [sumInfo, setSumInfo] = useState<{ sum: number; count: number } | null>(null);
  /* 撤销/重做按钮状态（跟随引擎 UndoRedoService 的状态流，见下方订阅） */
  const [undoRedoCount, setUndoRedoCount] = useState({ undos: 0, redos: 0 });
  /* 行高 / 列宽对话框（target: 作用于选中的行还是列；value 单位像素；range: 交给 resize 任务的区间文本） */
  const [sizeDlg, setSizeDlg] = useState<null | { target: "row" | "col"; value: number; range: string }>(null);
  const editBufferRef = useRef("");
  const [painterOn, setPainterOn] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showSkills, setShowSkills] = useState(false);
  const [showVoice, setShowVoice] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<"idle" | "working" | "asking" | "speaking">("idle");

  useEffect(() => {
    document.body.classList.toggle("voice-open", showVoice);
    return () => { document.body.classList.remove("voice-open"); };
  }, [showVoice]);
  const [skills, setSkills] = useState<Skill[]>(() => loadSkills());
  const [showHelp, setShowHelp] = useState(false);
  const [showAgent, setShowAgent] = useState(false);
  const [showMeta, setShowMeta] = useState(false);
  const agentUndoRef = useRef<(() => void) | null>(null);
  const [agentKey, setAgentKey] = useState("");
  const [aiPrefs, setAiPrefs] = useState<AiPrefs>(() => loadAiPrefs());
  const updateAiPrefs = useCallback((patch: Partial<AiPrefs>) => {
    setAiPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveAiPrefs(next);
      return next;
    });
  }, []);
  // AI 伴随：浮条点了建议后替用户投递到侧栏的动作（按 seq 去重）
  const [companionAction, setCompanionAction] = useState<CompanionAction | null>(null);
  const companionCtlRef = useRef<CompanionHost["ctl"]>({});
  const companionHostRef = useRef<CompanionHost | null>(null);
  const [opening, setOpening] = useState<{ title: string } | null>(null);
  const [helpEntryId, setHelpEntryId] = useState("intro");
  const [helpQuery, setHelpQuery] = useState("");
  const [helpMode, setHelpMode] = useState(false);
  const [helpHover, setHelpHover] = useState<HelpEntry | null>(null);
  const [helpRing, setHelpRing] = useState<null | { left: number; top: number; width: number; height: number }>(null);
  const [helpFloatPos, setHelpFloatPos] = useState<null | { left: number; top: number }>(null);
  const helpTargetRef = useRef<HTMLElement | null>(null);
  const helpFloatRef = useRef<HTMLElement | null>(null);
  const lastUsedRef = useRef<Record<string, number>>({});
  const sparseRef = useRef<Record<string, {
    path: string; sheet: string; rows: number; cols: number; loading: boolean;
    loaded?: { row: number; col: number; rows: number; cols: number };
    original?: (string | null)[][];
    journal: Map<string, string | null>;
    headers?: (string | null)[];
    wheelRow?: number; wheelCol?: number; wheelMoved?: boolean;
  }>>({});
  const [pivotNotice, setPivotNotice] = useState<{ name: string; count: number; sheets: string[] } | null>(null);
  const [largeFileNotice, setLargeFileNotice] = useState<{ name: string; cells: number; rows: number; cols: number; sparse?: boolean } | null>(null);
  const [dataQuery, setDataQuery] = useState<null | {
    headers: any[]; totalRows: number; getChunk: (start: number, count: number) => Promise<any[][]>;
    sourceSheetName: string;
    sheets: { id: string; name: string; active?: boolean }[];
    getSheetPreview: (id: string, name: string) => Promise<{ rows: any[][]; totalRows: number; totalCols: number }>;
    onInsert: (columns: string[], rows: any[][], opts: InsertOptions) => Promise<string | void>;
  }>(null);
  const [nativePath, setNativePath] = useState<string | null>(null);
  const [nativeSummary, setNativeSummary] = useState<null | { headers: (string | null)[]; path: string; sheet: string; sourceName: string }>(null);
  const [settingsTab, setSettingsTab] = useState<"features" | "appearance" | "general" | "ai" | "shortcuts">("features");
  const [features, setFeatures] = useState<Record<string, boolean>>(loadFeatures);
  const [toast, setToast] = useState("");
  const toastTimerRef = useRef<number | undefined>(undefined);
  const [uiPrefs, setUiPrefs] = useState<UiPrefs>(loadUiPrefs);
  const helpFiltered = useMemo(() => {
    const q = helpQuery.trim().toLowerCase();
    if (!q) return HELP_ENTRIES;
    return HELP_ENTRIES.filter((e) =>
      [e.title, e.summary, e.detail, e.category, ...(e.keywords ?? [])].join(" ").toLowerCase().includes(q)
    );
  }, [helpQuery]);
  const helpSelected = helpById(helpEntryId);

  const updateUiPrefs = (patch: Partial<UiPrefs>) => {
    const next = { ...uiPrefs, ...patch };
    setUiPrefs(next);
    try { localStorage.setItem("sheetx.ui", JSON.stringify(next)); }
    catch { /* 配额/隐私模式失败不影响当前界面状态 */ }
  };
  const [dragOver, setDragOver] = useState(false);
  const [backupOffer, setBackupOffer] = useState<{ name: string; ts: number } | null>(null);
  const [showSummary, setShowSummary] = useState(false);
  const [summarySourceData, setSummarySourceData] = useState<any[][]>([]);
  const [addr, setAddr] = useState("A1");
  const [formulaText, setFormulaText] = useState("");
  const [formulaConfirm, setFormulaConfirm] = useState<null | {
    original: string; corrected: string; warnings: string[];
    apply: (value: string, writeValues: boolean) => void;
  }>(null);
  const [formulaWriteValues, setFormulaWriteValues] = useState(false);
  const [formulaFocus, setFormulaFocus] = useState(false);
  const [formulaExpanded, setFormulaExpanded] = useState(false);
  const [fmt, setFmt] = useState({
    bold: false, italic: false, underline: false,
    fontFamily: "Arial", fontSize: 11,
    color: "#1a1d21", bg: "#ffffff",
    hAlign: "general", vAlign: "bottom", wrap: false,
  });
  const [summaryFieldsState, setSummaryFieldsState] = useState<string[] | null>(null);
  const [summaryHeaderLooksData, setSummaryHeaderLooksData] = useState(false);
  const [summaryFieldTypes, setSummaryFieldTypes] = useState<boolean[]>([]);
  const [fieldMenu, setFieldMenu] = useState<{ anchor: HTMLElement; index: number } | null>(null);
  const [typeOverrides, setTypeOverrides] = useState<Record<number, boolean>>({});
  const [sumCfg, setSumCfg] = useState<{
    rowFields: number[]; colFields: number[];
    values: { field: number; agg: Agg }[];
    unit: "yuan" | "wan" | "yi"; decimals: number; split: boolean;
  }>({ rowFields: [0], colFields: [], values: [], unit: "yuan", decimals: 2, split: false });

  const summaryColEstimate = useMemo(() => {
    if (!showSummary || !summarySourceData.length || !sumCfg.colFields.length) return 0;
    const body = summarySourceData.slice(1);
    const fields = sumCfg.colFields;
    const seen = new Set<string>();
    const val = (cell: any) => cell && typeof cell === "object" ? (cell.v ?? cell.text ?? "") : cell;
    for (const row of body) {
      seen.add(fields.map((f) => String(val(row[f]) ?? "")).join("\u0001"));
      if (seen.size > 50) break;
    }
    return seen.size;
  }, [showSummary, summarySourceData, sumCfg.colFields]);

  const has = (k: FeatureKey) => features[k] !== false;
  const toggleFeature = (k: FeatureKey) => {
    const next = { ...features, [k]: !features[k] };
    setFeatures(next);
    try { localStorage.setItem("sheetx.features", JSON.stringify(next)); }
    catch { /* 配额/隐私模式失败不影响当前界面状态 */ }
  };
  const updateAutoSave = (next: boolean) => {
    setAutoSave(next);
    try { localStorage.setItem("sheetx.autosave", next ? "1" : "0"); } catch { /* ignore */ }
  };
  const resetFeatures = () => {
    setFeatures({ ...ALL_ON });
    localStorage.removeItem("sheetx.features");
  };
  const resetAllSettings = () => {
    resetFeatures();
    setUiPrefs({ ...DEFAULT_UI });
    try { localStorage.removeItem("sheetx.ui"); localStorage.removeItem("sheetx.autosave"); } catch { /* ignore */ }
    updateAutoSave(canWriteBack);
    setAiPrefs({ ...DEFAULT_AI_PREFS });
    saveAiPrefs({ ...DEFAULT_AI_PREFS });
  };

  const extractDateColumn = (format: "year" | "ym", pos: "right" | "end"): { written: number; targetCol: number } | null => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      if (!sheet) return null;
      const rng = sheet.getSelection?.()?.getActiveRange?.();
      if (!rng) { showToast("请先选中日期列"); return null; }
      const values: any[][] = rng.getValues?.() ?? [];
      if (!values.length) { showToast("请先选中日期列"); return null; }
      const startRow = rng.getRow();
      const startCol = rng.getColumn();
      const rawOf = (cell: any) => (cell && typeof cell === "object" ? cell.v : cell);
      const raws = values.map((row) => rawOf(row[0]));
      const showns: any[][] = rng.getDisplayValues?.() ?? [];
      const parsed = raws.map(parseDateCell);
      const hasHeader = parsed[0] === null && String(raws[0] ?? "").trim() !== "" && parsed.slice(1).some(Boolean);
      const dataStart = hasHeader ? 1 : 0;
      let dateCount = 0;
      // 普通数字（没有日期格式的金额/序号）也会被解析成日期：45000 → 2023 年。这类值占多数时拒绝执行。
      let plainNumbers = 0;
      for (let i = dataStart; i < raws.length; i++) {
        const raw = raws[i];
        const empty = raw === null || raw === undefined || String(raw).trim() === "";
        if (empty) continue;
        if (!parsed[i]) {
          showToast(`第 ${startRow + i + 1} 行不是有效日期`);
          return null;
        }
        if (typeof raw === "number") {
          const shown = String(showns[i]?.[0] ?? "").trim();
          // 日期格式的显示值带 - / 年 月 日；纯数字显示（45000、-45000）说明单元格只是普通数值
          if (!/[年月日]|\d[-/]\d/.test(shown)) plainNumbers++;
        }
        dateCount++;
      }
      if (!dateCount) { showToast("所选列不是有效日期"); return null; }
      if (plainNumbers >= dateCount && plainNumbers > 0) {
        showToast(`这一列大多是普通数字（如金额），不是日期（${plainNumbers}/${dateCount} 个没有日期格式）；请先设置日期格式或只选日期列`);
        return null;
      }
      // 插入/定位目标列
      let targetCol: number;
      if (pos === "right") {
        try { sheet.insertColumnAfter?.(startCol); } catch { /* ignore */ }
        targetCol = startCol + 1;
      } else {
        let last = Math.max(0, Number(sheet.getLastColumn?.() ?? 0));
        // getLastColumn 可能把预创建的空列也算进去；回扫真实非空列，避免日期列写到很远的空白区
        try {
          const scanRows = Math.min(5000, Math.max(1, Number(sheet.getLastRow?.() ?? 0) + 1));
          const scan = sheet.getRange(0, 0, scanRows, last + 1).getValues?.() ?? [];
          for (let c = last; c >= 0; c--) {
            if (scan.some((row: any[]) => {
              const v = row?.[c] && typeof row[c] === "object" ? row[c].v : row?.[c];
              return v !== null && v !== undefined && String(v).trim() !== "";
            })) { last = c; break; }
          }
        } catch { /* ignore */ }
        targetCol = last + 1;
        if (targetCol >= Number(sheet.getMaxColumns?.() ?? 26)) {
          try { sheet.insertColumnAfter?.(last); } catch { /* ignore */ }
          targetCol = last + 1;
        }
      }
      const label = format === "year" ? "（年）" : "（年月）";
      const outRows: any[][] = [];
      if (hasHeader) outRows.push([`${String(raws[0] ?? "日期").trim() || "日期"}${label}`]);
      for (let i = dataStart; i < raws.length; i++) {
        const d = parsed[i];
        const raw = raws[i];
        if (!d) { outRows.push([""]); continue; }
        if (raw === null || raw === undefined || String(raw).trim() === "") { outRows.push([""]); continue; }
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, "0");
        outRows.push([format === "year" ? y : Number(`${y}${m}`)]);
      }
      const target = sheet.getRange(startRow, targetCol, outRows.length, 1);
      target.setValues(outRows);
      try { target.setNumberFormat?.("0"); } catch { /* ignore */ }
      showToast(`已生成 ${dateCount} 个${format === "year" ? "年份" : "年月"}${pos === "right" ? "（右侧新列）" : "（最后一列）"}`);
      return { written: dateCount, targetCol };
    } catch (e) {
      showToast("日期提取失败：" + String(e));
      return null;
    }
  };

  const buildToc = async (): Promise<{ sheet: string; count: number } | null> => {
    try {
      const api = getAPI() as any;
      const wb = api.getActiveWorkbook();
      if (!wb) return null;
      const sheets = (wb.getSheets?.() ?? []).filter((s: any) => !/^目录(_\d+)?$/.test(String(s.getSheetName?.() ?? "")));
      let name = "目录";
      let n = 1;
      while (wb.getSheetByName?.(name)) { name = `目录_${n}`; n++; }
      const target = wb.create(name, Math.max(sheets.length + 20, 200), 26);
      const header = ["序号", "工作表", "链接", "状态", "数据行数", "数据列"];
      target.getRange(0, 0, 1, 6).setValues([header]);
      const rows: any[][] = sheets.map((s: any, i: number) => [
        i + 1,
        s.getSheetName(),
        "打开",
        Number(s.getHiddenState?.() ?? 0) > 0 ? "隐藏" : "可见",
        (() => {
          const lr = Number(s.getLastRow?.() ?? 0);
          const first = String(s.getRange?.(0, 0)?.getDisplayValue?.() ?? "");
          return lr === 0 && !first ? 0 : lr + 1;
        })(),
        (() => {
          const lc = Number(s.getLastColumn?.() ?? 0);
          const first = String(s.getRange?.(0, 0)?.getDisplayValue?.() ?? "");
          return lc === 0 && !first ? 0 : lc + 1;
        })(),
      ]);
      if (rows.length) target.getRange(1, 0, rows.length, 6).setValues(rows);
      try {
        const head = target.getRange(0, 0, 1, 6);
        head.setFontWeight("bold").setBackgroundColor("#1f2937").setFontColor("#ffffff");
        target.setFrozenRows?.(1);
        target.setColumnWidth?.(0, 60);
        target.setColumnWidth?.(1, 220);
        target.setColumnWidth?.(2, 80);
        target.setColumnWidth?.(3, 80);
        target.setColumnWidth?.(4, 100);
        target.setColumnWidth?.(5, 90);
        target.getRange(1, 2, Math.max(rows.length, 1), 1).setFontColor("#1f57e8");
        target.getRange(1, 0, Math.max(rows.length, 1), 1).setHorizontalAlignment?.("center");
        target.getRange(1, 2, Math.max(rows.length, 1), 1).setHorizontalAlignment?.("center");
      } catch { /* ignore */ }
      const map: Record<number, string> = {};
      sheets.forEach((s: any, i: number) => { map[i + 1] = s.getSheetId(); });
      const docTocs = tocRef.current[activeKeyRef.current] ?? {};
      docTocs[String(target.getSheetId())] = { sheetId: target.getSheetId(), rows: map };
      tocRef.current[activeKeyRef.current] = docTocs;
      try {
        await api.executeCommand("sheet.command.set-worksheet-order", {
          unitId: wb.getId(), subUnitId: target.getSheetId(), order: 0,
        });
      } catch { /* ignore */ }
      await wb.setActiveSheet(target);
      showToast(`已生成目录：${sheets.length} 个工作表`);
      return { sheet: name, count: sheets.length };
    } catch (e) {
      showToast("生成目录失败：" + String(e));
      return null;
    }
  };

  const tocJump = () => {
    try {
      const api = getAPI() as any;
      const wb = api.getActiveWorkbook();
      const sheet = wb?.getActiveSheet?.();
      if (!sheet || !String(sheet.getSheetName?.() ?? "").startsWith("目录")) return;
      const toc = tocRef.current[activeKeyRef.current]?.[String(sheet.getSheetId?.() ?? "")];
      if (!toc) return;
      const sel = sheet.getSelection?.();
      const range = sel?.getActiveRange?.();
      if (!range) return;
      const row = range.getRow();
      const col = range.getColumn();
      if (col !== 2) return;
      const targetId = toc.rows[row];
      if (!targetId) return;
      const target = wb.getSheetBySheetId?.(targetId);
      if (target) { wb.setActiveSheet(target); showToast(`已跳转到「${target.getSheetName()}」`); }
    } catch { /* ignore */ }
  };

  const collectSearchHits = async (): Promise<SearchHit[]> => {
    const q = searchQ.trim();
    if (!q) return [];
    await captureActive();
    const cq = compileQuery(q, searchOpts);
    if (!cq.ok) return [];
    const docs = docsRef.current;
    const targetDocs = searchScope === "all" ? docs : docs.filter((d) => d.key === activeKeyRef.current);
    const activeSheetId = (() => {
      try { return (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.()?.getSheetId?.(); } catch { return null; }
    })();
    const out: SearchHit[] = [];
    for (const d of targetDocs) {
      const snap: any = d.snapshot ?? {};
      const sheetArr: any[] = Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets ?? {});
      const order: string[] = snap.sheetOrder ?? sheetArr.map((s: any) => s.id);
      for (const sid of order) {
        if (searchScope === "sheet" && sid !== activeSheetId) continue;
        const sd = sheetArr.find((x: any) => x.id === sid);
        if (!sd) continue;
        const cellData = sd.cellData ?? {};
        const styles = snap.styles ?? sd.styles ?? {};
        for (const rk of Object.keys(cellData)) {
          const row = cellData[rk] ?? {};
          for (const ck of Object.keys(row)) {
            const cell = row[ck];
            if (!cell) continue;
            // 匹配逻辑统一走 search.ts（查找和替换共用，默认行为与旧版一致）
            if (!matchCell(cell, cq, styles, { includeFormula: searchFormula, displayTextOf: cellDisplayText }).hit) continue;
            const val = cellValueText(cell.v);
            const f = typeof cell.f === "string" ? cell.f : "";
            const rowNum = Number(rk), colNum = Number(ck);
            out.push({
              docKey: d.key, docName: d.name, sheetId: sid, sheetName: sd.name ?? "",
              row: rowNum, col: colNum, addr: `${colLetter(colNum)}${rowNum + 1}`,
              value: val || f, formula: f || undefined,
            });
            if (out.length >= SEARCH_HIT_LIMIT) return out;
          }
        }
      }
    }
    return out;
  };

  const jumpToHit = async (hit: SearchHit) => {
    setShowSearch(false);
    // 刷新后空白工作簿的 key 可能变化，按名称兜底解析
    let targetKey = hit.docKey;
    if (!docsRef.current.some((d) => d.key === targetKey) && hit.docName) {
      const byName = docsRef.current.find((d) => d.name === hit.docName);
      if (byName) targetKey = byName.key;
    }
    if (targetKey !== activeKeyRef.current) await switchDoc(targetKey);
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const sh = wb?.getSheetBySheetId?.(hit.sheetId);
      if (!sh) { showToast("找不到目标工作表"); return; }
      const restore = (searchRestoreRef.current[targetKey] ??= { groups: {}, sheets: {} });
      // 目标工作表/行列被隐藏时先临时显示，否则定位过去也看不到
      if (Number(sh.getHiddenState?.() ?? 0) > 0) {
        if (!(hit.sheetId in restore.sheets)) restore.sheets[hit.sheetId] = Number(sh.getHiddenState?.() ?? 1);
        await (getAPI() as any).executeCommand("sheet.mutation.set-worksheet-hidden", { unitId: wb.getId(), subUnitId: hit.sheetId, hidden: 0 });
      }
      await wb.setActiveSheet(sh);
      await new Promise((r) => setTimeout(r, 120));
      // 目标在折叠分组里：先展开该分组（同时显示其中的行列）
      const docGroups = groupsRef.current[targetKey] ?? [];
      let groupsChanged = false;
      for (const g of docGroups) {
        const inside = g.kind === "row"
          ? hit.row >= g.start && hit.row < g.start + g.count
          : hit.col >= g.start && hit.col < g.start + g.count;
        if (!inside || !g.collapsed) continue;
        if (!(g.id in restore.groups)) restore.groups[g.id] = true;
        g.collapsed = false;
        groupsChanged = true;
        try {
          if (g.kind === "row") sh.showRows?.(g.start, g.count);
          else sh.showColumns?.(g.start, g.count);
        } catch { /* ignore */ }
      }
      if (groupsChanged) {
        groupsRef.current[targetKey] = [...docGroups];
        setGroupVersion((v) => v + 1);
      }
      try { sh.showRows?.(hit.row, 1); } catch { /* ignore */ }
      try { sh.showColumns?.(hit.col, 1); } catch { /* ignore */ }
      // 上下文行/列如果也被隐藏，一并展开，否则滚动不过去
      try {
        const ctxRow = Math.max(0, hit.row - 3);
        if (ctxRow < hit.row) sh.showRows?.(ctxRow, hit.row - ctxRow);
        const ctxCol = Math.max(0, hit.col - 2);
        if (ctxCol < hit.col) sh.showColumns?.(ctxCol, hit.col - ctxCol);
      } catch { /* ignore */ }
      const rng = sh.getRange(hit.row, hit.col);
      sh.setActiveRange(rng);
      // 等选区自身的自动滚动完成后，再留出上方 3 行、左侧 2 列的上下文
      await new Promise((r) => setTimeout(r, 180));
      try { sh.scrollToCell?.(Math.max(0, hit.row - 3), Math.max(0, hit.col - 2), 0); } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 160));
      try { sh.scrollToCell?.(Math.max(0, hit.row - 3), Math.max(0, hit.col - 2), 0); } catch { /* ignore */ }
      // 展开隐藏行后 Univer 可能再次自动滚动到选区，延迟补一次上下文滚动
      window.setTimeout(() => {
        try { sh.scrollToCell?.(Math.max(0, hit.row - 3), Math.max(0, hit.col - 2), 0); } catch { /* ignore */ }
      }, 650);
      setSearchActive(true);
      setStatus(`已定位 ${sh.getSheetName()}!${colLetter(hit.col)}${hit.row + 1}`);
    } catch { showToast("跳转失败"); }
  };

  const runSearch = async (all: boolean) => {
    const hits = await collectSearchHits();
    setSearchResults(hits);
    setSearchPos(hits.length ? 0 : -1);
    if (!hits.length) { showToast(`未找到「${searchQ.trim()}」`); return; }
    if (!all) { setSearchActive(true); void jumpToHit(hits[0]); }
    else showToast(`共找到 ${hits.length} 处`);
  };

  const nextSearch = async () => {
    if (!searchResults.length) { await runSearch(false); return; }
    const next = (searchPos + 1) % searchResults.length;
    setSearchPos(next);
    void jumpToHit(searchResults[next]);
  };

  const prevSearch = async () => {
    if (!searchResults.length) { await runSearch(false); return; }
    const next = (searchPos - 1 + searchResults.length) % searchResults.length;
    setSearchPos(next);
    void jumpToHit(searchResults[next]);
  };

  /* ---------- 查找替换 ---------- */

  /** 读活动工作簿里一个位置的活单元格（替换前读取、替换后写回都用它；不是只改快照） */
  const readLiveCell = (sheetId: string, row: number, col: number): any => {
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const sh = wb?.getSheetBySheetId?.(sheetId);
      if (!sh) return null;
      return sh.getRange(row, col)?.getCellData?.() ?? null;
    } catch { return null; }
  };

  /** 快照里的单元格（后台文档的替换目标） */
  const snapshotCellOf = (snap: any, sheetId: string, row: number, col: number): any => {
    const sheetArr: any[] = Array.isArray(snap?.sheets) ? snap.sheets : Object.values(snap?.sheets ?? {});
    const sd = sheetArr.find((x: any) => x?.id === sheetId);
    return sd?.cellData?.[row]?.[col] ?? null;
  };

  const snapshotCellWrite = (snap: any, sheetId: string, row: number, col: number, cell: any) => {
    const sheetArr: any[] = Array.isArray(snap?.sheets) ? snap.sheets : Object.values(snap?.sheets ?? {});
    const sd = sheetArr.find((x: any) => x?.id === sheetId);
    if (!sd) return;
    const cellData = sd.cellData ?? (sd.cellData = {});
    const rowObj = cellData[row] ?? (cellData[row] = {});
    if (cell === null) delete rowObj[col];
    else rowObj[col] = cell;
  };

  /** 把替换结果写进快照单元格：公式写回 f（丢掉缓存结果值，加载时重算），普通值写回 v；样式/数字格式（s）不动 */
  const applySnapshotReplacement = (snap: any, hit: SearchHit, next: ReplacementPlan) => {
    const prev = snapshotCellOf(snap, hit.sheetId, hit.row, hit.col);
    if (!prev) return;
    const cell: any = { ...prev };
    if (next.formula !== undefined) {
      cell.f = next.formula;
      delete cell.v;
    } else {
      cell.v = next.value;
    }
    snapshotCellWrite(snap, hit.sheetId, hit.row, hit.col, cell);
  };

  /** 把一个活单元格替换掉（写回类型：数值→仍是合法数字时写数字；公式命中→写公式文本；其余写文本）。
   *  返回是否成功。调用方负责撤销分组与标脏。 */
  const writeLiveReplacement = (sheetId: string, row: number, col: number, next: ReplacementPlan): boolean => {
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const sh = wb?.getSheetBySheetId?.(sheetId);
      const r = sh?.getRange(row, col);
      if (!r) return false;
      if (next.formula !== undefined) r.setValueForCell({ f: next.formula });
      else r.setValueForCell(next.value);
      return true;
    } catch { return false; }
  };

  /** fresh（重新收集的命中列表）里被替换单元格之后的第一处下标；没有则回到第一处，列表空返回 -1 */
  const nextHitIndex = (fresh: SearchHit[], replaced: SearchHit): number => {
    if (!fresh.length) return -1;
    const docs = docsRef.current;
    const orderKey = (h: SearchHit): number[] => {
      const di = Math.max(0, docs.findIndex((d) => d.key === h.docKey));
      const snap: any = docs[di]?.snapshot ?? {};
      const sheetArr: any[] = Array.isArray(snap.sheets) ? snap.sheets : Object.values(snap.sheets ?? {});
      const sheetOrder: string[] = snap.sheetOrder ?? sheetArr.map((s: any) => s.id);
      return [di, Math.max(0, sheetOrder.indexOf(h.sheetId)), h.row, h.col];
    };
    const base = orderKey(replaced);
    for (let i = 0; i < fresh.length; i++) {
      const k = orderKey(fresh[i]);
      if (k[0] !== base[0] || k[1] !== base[1]) { if (k[0] > base[0] || (k[0] === base[0] && k[1] > base[1])) return i; continue; }
      if (k[2] > base[2] || (k[2] === base[2] && k[3] > base[3])) return i;
    }
    return 0;
  };

  /** 替换后的轻量定位：不展开隐藏行列/分组（完整的 jumpToHit 会调 showRows 等命令，
   *  即使无所改动也会在撤销栈顶压入无关条目，破坏「替换后 ⌘Z 一次恢复」）。
   *  目标真被隐藏时提示手动取消隐藏。 */
  const jumpToHitLight = async (hit: SearchHit) => {
    setShowSearch(false);
    let targetKey = hit.docKey;
    if (!docsRef.current.some((d) => d.key === targetKey) && hit.docName) {
      const byName = docsRef.current.find((d) => d.name === hit.docName);
      if (byName) targetKey = byName.key;
    }
    if (targetKey !== activeKeyRef.current) await switchDoc(targetKey);
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const sh = wb?.getSheetBySheetId?.(hit.sheetId);
      if (!sh) { showToast("找不到目标工作表"); return; }
      if (Number(sh.getHiddenState?.() ?? 0) > 0) {
        showToast("目标所在工作表被隐藏，取消隐藏后可见");
        return;
      }
      await wb.setActiveSheet(sh);
      await new Promise((r) => setTimeout(r, 120));
      const rng = sh.getRange(hit.row, hit.col);
      sh.setActiveRange(rng);
      await new Promise((r) => setTimeout(r, 150));
      try { sh.scrollToCell?.(Math.max(0, hit.row - 3), Math.max(0, hit.col - 2), 0); } catch { /* ignore */ }
      setSearchActive(true);
      setStatus(`已定位 ${sh.getSheetName()}!${colLetter(hit.col)}${hit.row + 1}`);
    } catch { showToast("跳转失败"); }
  };

  /** 替换当前定位的这一处，然后跳到下一处 */
  const replaceOne = async () => {
    let hits = searchResults;
    let pos = searchPos;
    if (!hits.length) {
      hits = await collectSearchHits();
      pos = hits.length ? 0 : -1;
      setSearchResults(hits);
      setSearchPos(pos);
      if (!hits.length) { showToast(`未找到「${searchQ.trim()}」`); return; }
    }
    if (pos < 0 || pos >= hits.length) pos = 0;
    const hit = hits[pos];
    // 单个替换写的是活单元格；目标在别的文档时先切过去
    if (hit.docKey !== activeKeyRef.current) await switchDoc(hit.docKey);
    const cq = compileQuery(searchQ.trim(), searchOpts);
    const cell = readLiveCell(hit.sheetId, hit.row, hit.col);
    const next = cell ? computeReplacement(cell, cq, searchReplace, searchFormula) : null;
    if (!next) {
      showToast("这一处无法替换：命中来自公式结果或数字格式的显示值，单元格原文里没有关键词");
      return;
    }
    runUndoGrouped(() => { writeLiveReplacement(hit.sheetId, hit.row, hit.col, next); });
    markUserEdited();
    logEvent({ type: "search.replace", actor: "user", action: "替换 1 处", detail: searchQ.trim() });
    showToast("已替换 1 处");
    // 重新收集命中，跳到被替换位置之后的下一处（没有就回到第一处）
    const fresh = await collectSearchHits();
    setSearchResults(fresh);
    const nextIdx = nextHitIndex(fresh, hit);
    setSearchPos(nextIdx);
    if (nextIdx >= 0) void jumpToHitLight(fresh[nextIdx]);
  };

  /** 「全部替换」跨文档时的撤销联动：Univer 的撤销只覆盖活动工作簿，其余文档的快照改动
   *  在下一次撤销（univer.command.undo，⌘Z 或 api.undo 都会走它）时一并恢复。
   *  联动只在「替换后一直停在替换时的那份文档、期间没有别的文档修改」时提供：
   *  · 切换过工作簿（activeKeyRef 与 armKey 不同）→ 解除联动，撤销时既不恢复也不提示；
   *  · 期间出现新的文档修改 → 同样解除（那时撤销栈顶已不是这次替换）。
   *  注意撤销本身会先执行一批恢复用的 mutation，要用 beforeCommandExecuted 标记“撤销进行中”，
   *  否则联动会被自己这次撤销的 mutation 提前解除。
   *  返回是否成功挂上联动（拿不到 _commandService 时返回 false，确认框要如实改说法）。 */
  const armReplaceUndo = (restore: () => Promise<number>, armKey: string): boolean => {
    try {
      const cmdService = (getAPI() as any)?._commandService;
      if (!cmdService?.onCommandExecuted) return false;
      let undoing = false;
      const disposeAll = () => {
        try { disp.dispose(); } catch { /* ignore */ }
        try { beforeDisp?.dispose(); } catch { /* ignore */ }
      };
      const beforeDisp = cmdService.beforeCommandExecuted?.((info: any) => {
        if (String(info?.id ?? "") === "univer.command.undo") undoing = true;
      });
      const disp = cmdService.onCommandExecuted((info: any) => {
        const id = String(info?.id ?? "");
        if (id === "univer.command.undo") {
          undoing = false;
          const entry = replaceUndoRef.current;
          replaceUndoRef.current = null;
          disposeAll();
          if (entry && activeKeyRef.current === armKey) {
            // 逐份恢复，一份失败不中断；确实恢复了至少一份才提示
            void (async () => {
              let restored = 0;
              try { restored = (await entry.restore()) ?? 0; } catch { restored = 0; }
              if (restored > 0) showToast("已撤销全部替换（含其他工作簿）");
            })();
          }
          return;
        }
        if (!replaceUndoRef.current) { disposeAll(); return; }
        // 切换过工作簿：解除联动、不再恢复（切文档必然伴随命令事件；这一检查要在 loading 豁免之前）
        if (activeKeyRef.current !== armKey) { replaceUndoRef.current = null; disposeAll(); return; }
        // 与上方标脏监听同一口径：富文本编辑同步、公式重算通知不算对文档的修改
        if (id === "doc.mutation.rich-text-editing" || id.startsWith("formula.mutation.set-formula-calculation-")) return;
        if (info?.type === 2 /* MUTATION */ && !loadingRef.current && !undoing) {
          replaceUndoRef.current = null;
          disposeAll();
        }
      });
      replaceUndoRef.current = { restore };
      return true;
    } catch { return false; }
  };

  /** 全部替换：按当前查找范围。活动文档写活单元格（一个撤销分组，⌘Z 一次撤销）；
   *  后台文档改快照并标脏。跨文档时撤销联动只在「替换后一直停在替换时的文档、期间没有其他修改」
   *  时提供（见 armReplaceUndo），确认框里按实际情况写明撤销能力；命中达到上限时如实提示。 */
  const replaceAllHits = async () => {
    const scopeLabel = searchScope === "all" ? "所有工作簿" : searchScope === "book" ? "当前工作簿" : "当前工作表";
    const hits = await collectSearchHits();
    if (!hits.length) { showToast(`未找到「${searchQ.trim()}」`); return; }
    const capped = hits.length >= SEARCH_HIT_LIMIT;
    const cq = compileQuery(searchQ.trim(), searchOpts);
    if (!cq.ok) { showToast("请先输入查找关键词"); return; }
    const armKey = activeKeyRef.current;
    const activePlans: { hit: SearchHit; next: ReplacementPlan }[] = [];
    type SnapEntry = { snap: any; edits: { hit: SearchHit; next: ReplacementPlan }[]; wasDirty: boolean };
    const snapEntries = new Map<string, SnapEntry>();
    let skipped = 0;
    for (const hit of hits) {
      if (hit.docKey === armKey) {
        const cell = readLiveCell(hit.sheetId, hit.row, hit.col);
        const next = cell ? computeReplacement(cell, cq, searchReplace, searchFormula) : null;
        if (next) activePlans.push({ hit, next }); else skipped++;
        continue;
      }
      const doc = docsRef.current.find((d) => d.key === hit.docKey);
      if (!doc) { skipped++; continue; }
      let entry = snapEntries.get(hit.docKey);
      if (!entry) {
        let snap: any = doc.snapshot ?? null;
        if (!snap) { try { snap = await loadCachedSnapshot(hit.docKey); } catch { snap = null; } }
        if (!snap) { skipped++; continue; }
        entry = { snap, edits: [], wasDirty: !!doc.dirty };
        snapEntries.set(hit.docKey, entry);
      }
      const cell = snapshotCellOf(entry.snap, hit.sheetId, hit.row, hit.col);
      const next = cell ? computeReplacement(cell, cq, searchReplace, searchFormula) : null;
      if (next) entry.edits.push({ hit, next });
      else skipped++;
    }
    const total = activePlans.length + [...snapEntries.values()].reduce((a, e) => a + e.edits.length, 0);
    if (!total) {
      showToast("没有可自动替换的命中：命中都在公式结果或显示值里，单元格原文没有关键词");
      return;
    }
    const skippedNote = skipped > 0 ? `\n另有 ${skipped} 处命中来自公式结果或数字格式的显示值，无法自动改写，将跳过。` : "";
    const capNote = capped ? `命中已达 ${SEARCH_HIT_LIMIT} 条上限，可能还有没替换到的，可以再执行一次。` : "";
    // 撤销能力按实际情况说明：跨文档联动依赖 _commandService，且只在停留原文档期间提供
    const crossDoc = snapEntries.size > 0;
    const cmdServiceOk = !!((getAPI() as any)?._commandService?.onCommandExecuted);
    const undoNote = !crossDoc
      ? "完成后可 ⌘Z 一次整体撤销。"
      : cmdServiceOk
        ? "替换后停在本工作簿、且期间没有其他修改时，⌘Z 可一次撤销全部（含其他工作簿）；切换工作簿后撤销不再联动。"
        : "注意：撤销仅对当前工作簿生效，其他工作簿的替换无法用 ⌘Z 撤销。";
    const target = searchReplace === "" ? "空（删除内容）" : searchReplace;
    if (!window.confirm(`全部替换：在「${scopeLabel}」里把 ${total} 处「${searchQ.trim()}」替换为「${target}」。${skippedNote}\n${capNote}${undoNote}是否继续？`)) return;
    // 1) 活动文档：写活单元格，整段一个撤销分组
    runUndoGrouped(() => {
      for (const p of activePlans) writeLiveReplacement(p.hit.sheetId, p.hit.row, p.hit.col, p.next);
    });
    if (activePlans.length) markUserEdited();
    // 2) 后台文档：直接改快照并标脏；记录原文，撤销时联动逐份恢复
    const restores: (() => Promise<boolean>)[] = [];
    for (const [key, entry] of snapEntries) {
      const doc = docsRef.current.find((d) => d.key === key);
      if (!doc) continue;
      const backups: { sheetId: string; row: number; col: number; cell: any }[] = [];
      for (const e of entry.edits) {
        const cell = snapshotCellOf(entry.snap, e.hit.sheetId, e.hit.row, e.hit.col);
        backups.push({ sheetId: e.hit.sheetId, row: e.hit.row, col: e.hit.col, cell: cell ? { ...cell } : null });
        applySnapshotReplacement(entry.snap, e.hit, e.next);
      }
      patchDoc(key, { snapshot: entry.snap, dirty: true, evicted: false });
      restores.push(async () => {
        const cur = docsRef.current.find((d) => d.key === key);
        if (!cur) return false;
        // 已切到该文档：活引擎里的状态不强行回写（此时撤销由 Univer 自己处理不了快照外的改动）
        if (cur.key === activeKeyRef.current) return false;
        const snap = cur.snapshot ?? entry.snap;
        let restoredAny = false;
        for (const b of backups) {
          if (b.cell === null || snapshotCellOf(snap, b.sheetId, b.row, b.col) === null) continue;
          snapshotCellWrite(snap, b.sheetId, b.row, b.col, b.cell);
          restoredAny = true;
        }
        patchDoc(key, { snapshot: snap, dirty: entry.wasDirty });
        return restoredAny;
      });
    }
    if (restores.length) {
      armReplaceUndo(async () => {
        let restored = 0;
        for (const f of restores) {
          try { if (await f()) restored++; } catch { /* 单份失败不中断其余文档的恢复 */ }
        }
        return restored;
      }, armKey);
    }
    logEvent({ type: "search.replaceAll", actor: "user", action: `替换 ${total} 处`, detail: `${scopeLabel} ${searchQ.trim()}` });
    showToast(capped ? `已替换 ${total} 处（命中已达 ${SEARCH_HIT_LIMIT} 条上限，可能还有没替换到的，可以再执行一次）` : `已替换 ${total} 处`);
    // 刷新命中列表（被替换的单元格一般不再命中）
    const fresh = await collectSearchHits();
    setSearchResults(fresh);
    setSearchPos(fresh.length ? 0 : -1);
  };

  const cancelSearch = () => {
    setSearchActive(false);
    setSearchResults([]);
    setSearchPos(-1);
    // 恢复本次查找跳转临时展开的隐藏工作表/折叠分组
    const key = activeKeyRef.current;
    const restore = searchRestoreRef.current[key];
    if (!restore) return;
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const list = groupsRef.current[key] ?? [];
      let changed = false;
      for (const g of list) {
        if (!restore.groups[g.id] || g.collapsed) continue;
        g.collapsed = true;
        const gs = g.sheetId ? wb?.getSheetBySheetId?.(g.sheetId) : wb?.getActiveSheet?.();
        try {
          if (g.kind === "row") gs?.hideRows?.(g.start, g.count);
          else gs?.hideColumns?.(g.start, g.count);
        } catch { /* ignore */ }
        changed = true;
      }
      if (changed) {
        groupsRef.current[key] = [...list];
        setGroupVersion((v) => v + 1);
      }
      for (const [sid, hidden] of Object.entries(restore.sheets)) {
        void wb?.executeCommand?.("sheet.mutation.set-worksheet-hidden", { unitId: wb.getId(), subUnitId: sid, hidden });
      }
    } catch { /* ignore */ }
    delete searchRestoreRef.current[key];
  };

  const makeSearchSheet = async () => {
    if (!searchResults.length) { showToast("请先查找"); return; }
    await captureActive();
    const wb = (getAPI() as any).getActiveWorkbook();
    if (!wb) return;
    let name = "查找";
    let n = 1;
    while (wb.getSheetByName?.(name)) { name = `查找_${n}`; n++; }
    const shown = searchResults.slice(0, 900);
    const target = wb.create(name, Math.max(shown.length + 10, 200), 26);
    target.getRange(0, 0, 1, 5).setValues([["工作簿", "工作表", "单元格", "内容", "打开"]]);
    const rows = shown.map((h) => [h.docName, h.sheetName, h.addr, h.value.slice(0, 300), "打开"]);
    if (rows.length) target.getRange(1, 0, rows.length, 5).setValues(rows);
    const map: Record<number, { docKey: string; docName: string; sheetId: string; row: number; col: number }> = {};
    shown.forEach((h, i) => { map[i + 1] = { docKey: h.docKey, docName: h.docName, sheetId: h.sheetId, row: h.row, col: h.col }; });
    const docLinks = searchLinkRef.current[activeKeyRef.current] ?? {};
    docLinks[String(target.getSheetId())] = { sheetId: target.getSheetId(), rows: map };
    searchLinkRef.current[activeKeyRef.current] = docLinks;
    try {
      const head = target.getRange(0, 0, 1, 5);
      head.setFontWeight("bold").setBackgroundColor("#1f2937").setFontColor("#ffffff");
      target.setFrozenRows?.(1);
      target.setColumnWidth?.(0, 170);
      target.setColumnWidth?.(1, 150);
      target.setColumnWidth?.(2, 90);
      target.setColumnWidth?.(3, 300);
      target.setColumnWidth?.(4, 70);
      target.getRange(1, 4, Math.max(rows.length, 1), 1).setFontColor("#1f57e8");
      target.getRange(1, 2, Math.max(rows.length, 1), 2).setHorizontalAlignment?.("center");
      target.getRange(1, 4, Math.max(rows.length, 1), 1).setHorizontalAlignment?.("center");
      const note = `查找：${searchQ.trim()}　共 ${searchResults.length} 处` + (searchResults.length > shown.length ? `（本表列出前 ${shown.length} 处）` : "");
      target.getRange(Math.max(rows.length, 1) + 1, 0).setValue(note).setFontColor("#6b7280");
    } catch { /* ignore */ }
    await wb.setActiveSheet(target);
    setShowSearch(false);
    showToast(`已生成查找结果表：${searchResults.length} 处`);
  };

  useEffect(() => {
    if (!searchActive) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") cancelSearch(); };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [searchActive]);

  /* 模态统一 Esc 关闭（Popover 已有自己的 Esc） */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showSettings) { e.preventDefault(); setShowSettings(false); }
      else if (showSummary) { e.preventDefault(); setShowSummary(false); }
      else if (showSearch) { e.preventDefault(); setShowSearch(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showSettings, showSummary, showSearch]);

  /* 查找选项持久化（sheetx.search.opts.v1，刷新后保持）；选项变了旧结果不再可靠，清空 */
  useEffect(() => {
    saveSearchOptions(searchOpts);
    setSearchResults([]);
    setSearchPos(-1);
  }, [searchOpts]);

  const searchLinkJump = () => {
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const sheet = wb?.getActiveSheet?.();
      if (!sheet || !String(sheet.getSheetName?.() ?? "").startsWith("查找")) return;
      const link = searchLinkRef.current[activeKeyRef.current]?.[String(sheet.getSheetId?.() ?? "")];
      if (!link) return;
      const rng = sheet.getSelection?.()?.getActiveRange?.();
      if (!rng || rng.getColumn() !== 4) return;
      const hit = link.rows[rng.getRow()];
      if (hit) void jumpToHit({ ...hit, sheetName: "", addr: "", value: "", formula: undefined } as SearchHit);
    } catch { /* ignore */ }
  };

  // 启动时恢复加密保存的 API Key（只在这台设备；失败静默）
  useEffect(() => {
    let alive = true;
    loadApiKey().then((k) => { if (alive && k) setAgentKey(k); }).catch(() => { /* ignore */ });
    return () => { alive = false; };
  }, []);

  // 记住此设备：加密保存（debounce），取消勾选立即清除
  useEffect(() => {
    if (!aiPrefs.rememberKey) return;
    const text = agentKey.trim();
    if (!text) return;
    const t = window.setTimeout(() => { void saveApiKey(text); }, 500);
    return () => window.clearTimeout(t);
  }, [agentKey, aiPrefs.rememberKey]);



  // 使用日志：启动/关闭 + 开关同步
  useEffect(() => {
    setLogEnabled(uiPrefs.logEnabled);
    void pruneLogs();
    logEvent({ type: "app.start", actor: "system", action: "启动", detail: `${isTauri ? "tauri" : "web"} ${navigator.language}` });
    const onUnload = () => logEvent({ type: "app.close", actor: "system", action: "关闭" });
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { setLogEnabled(uiPrefs.logEnabled); }, [uiPrefs.logEnabled]);

  useEffect(() => {
    document.body.classList.toggle("agent-open", showAgent);
    document.body.classList.toggle("meta-open", showMeta);
    return () => { document.body.classList.remove("agent-open"); document.body.classList.remove("meta-open"); };
  }, [showAgent, showMeta]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(""), 2500);
  }, []);

  const forgetAgentKey = useCallback(() => {
    void clearApiKey();
    setAgentKey("");
    showToast("已清除保存的 API Key");
  }, [showToast]);

  const syncDocs = (next: Doc[]) => {
    docsRef.current = next;
    setDocs(next);
  };

  const patchDoc = (key: string, patch: Partial<Doc>) => {
    syncDocs(docsRef.current.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  };

  const snapshotSheetCount = (snap: any) =>
    Array.isArray(snap?.sheets) ? snap.sheets.length : Object.keys(snap?.sheets ?? {}).length;

  /** 当前选中区域（多选时取第一个） */
  const activeRange = useCallback((): any => {
    try {
      const api = getAPI() as any;
      const wb = api.getActiveWorkbook?.();
      const sheet = wb?.getActiveSheet?.();
      const sel = sheet?.getSelection?.();
      const list = sel?.getActiveRangeList?.();
      const ranges = list?.getRanges?.() ?? [];
      return ranges[0] ?? sel?.getActiveRange?.() ?? null;
    } catch {
      return null; // Univer 尚未初始化
    }
  }, []);

  /** AI 侧边栏的上下文胶囊：焦点工作表 + 当前选区 */
  const agentContextInfo = useCallback((): AgentContextInfo => {
    const meta = getMeta();
    const r = activeRange();
    const ir = r?.getRange?.();
    const sheetMeta = meta?.sheets.find((s) => s.id === meta?.activeSheetId) ?? null;
    const sheetName = meta?.activeSheetName || sheetMeta?.name || "—";
    const range = ir
      ? `${colLetter(ir.startColumn)}${ir.startRow + 1}:${colLetter(ir.endColumn)}${ir.endRow + 1}`
      : sheetMeta?.primary?.range ?? "—";
    const rows = ir ? ir.endRow - ir.startRow + 1 : sheetMeta?.rows ?? 0;
    const cols = ir ? ir.endColumn - ir.startColumn + 1 : sheetMeta?.cols ?? 0;
    const fields = (sheetMeta?.primary?.columns ?? []).filter((c) => c.name).slice(0, 12).map((c) => c.name as string);
    const pages = pagesRef.current[activeKey] ?? [];
    const page = activePageId ? pages.find((p) => p.id === activePageId) ?? null : null;
    const docName = docsRef.current.find((d) => d.key === activeKey)?.name ?? "—";
    const sheetNames = (meta?.sheets ?? []).map((x) => x.name);
    // AI 伴随的“鼠标最近停留”：tellAi 开且有停留记录时带进环境上下文
    const focus = aiPrefs.companion.tellAi ? companionCtlRef.current.focusText?.() ?? null : null;
    return {
      workbookName: docName,
      sheetCount: sheetNames.length,
      sheetNames,
      sheetName, range, rows, cols, metaVersion: meta?.version ?? 0, fields,
      pageTitle: page?.title ?? null, pageCount: pages.length,
      focus,
    };
  }, [activeRange, activeKey, activePageId, pagesVersion, aiPrefs.companion.tellAi]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "a") return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (document.querySelector(".modal-mask")) return;
      try {
        const r = activeRange();
        const ir = r?.getRange?.();
        if (!ir || (ir.endRow - ir.startRow + 1) * (ir.endColumn - ir.startColumn + 1) !== 1) return;
        const sheet = (getAPI() as any).getActiveWorkbook?.()?.getActiveSheet?.();
        const data = sheet?.getDataRange?.();
        const dr = data?.getRange?.();
        if (!dr) return;
        const rows = dr.endRow - dr.startRow + 1;
        const cols = dr.endColumn - dr.startColumn + 1;
        if (rows * cols <= 1) return;
        e.preventDefault();
        e.stopPropagation();
        sheet.setActiveRange(data);
        showToast(`已扩展数据区域：${rows} 行 × ${cols} 列`);
      } catch { /* ignore */ }
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [activeRange]);

  /** 读取当前选区样式，更新格式栏状态 */
  const refreshFmt = useCallback(() => {
    if (suspendFmtRef.current) return;
    const r = activeRange();
    if (!r) return;
    try {
      // 只读取活动区域左上角单元格；大选区（如全选）跳过，避免遍历十几万单元格卡死
      const ir = r.getRange?.();
      const rows = ir ? (ir.endRow - ir.startRow + 1) : 1;
      const cols = ir ? (ir.endColumn - ir.startColumn + 1) : 1;
      // 大选区不轮询整块样式/公式；只更新名称框和左上角单元格的内容，
      // 避免 20k 选区下每 1.2s 重渲染卡死（公式栏要显示活动单元格，不能留着上一个单元格的旧内容）
      if (rows * cols > 500) {
        try {
          if (ir) {
            setAddr(`${colLetter(ir.startColumn)}${ir.startRow + 1}`);
            if (!formulaFocus) {
              const sh = (getAPI() as any).getActiveWorkbook?.()?.getActiveSheet?.();
              const cell = sh?.getRange?.(ir.startRow, ir.startColumn);
              setFormulaText(cell?.getFormula?.() || String(cell?.getDisplayValue?.() ?? ""));
            }
          }
        } catch { /* ignore */ }
        return;
      }
      const st = r.getCellStyle?.();
      if (!st) return;
      try {
        if (ir) setAddr(`${colLetter(ir.startColumn)}${ir.startRow + 1}`);
        if (!formulaFocus) setFormulaText(r.getFormula?.() || String(r.getDisplayValue?.() ?? ""));
      } catch { /* ignore */ }
      setFmt((prev) => ({
        ...prev,
        bold: !!st.bold,
        italic: !!st.italic,
        underline: !!st.underline,
        fontFamily: st.fontFamily || prev.fontFamily,
        fontSize: st.fontSize || prev.fontSize,
        color: st.color?.rgb ? "#" + st.color.rgb.replace(/^#/, "").slice(-6) : prev.color,
        bg: st.background?.rgb ? "#" + st.background.rgb.replace(/^#/, "").slice(-6) : prev.bg,
        hAlign: r.getHorizontalAlignment?.() ?? prev.hAlign,
        vAlign: r.getVerticalAlignment?.() ?? prev.vAlign,
        wrap: st.wrap === true || st.wrap === 3 || st.wrapStrategy === "wrap",
      }));
    } catch { /* 忽略读取失败 */ }
  }, [activeRange, formulaFocus]);

  /** 对选中区域应用样式；无选区时提示 */
  const withRange = (fn: (r: any) => void) => {
    const r = activeRange();
    if (!r) { showToast("请先选择单元格或区域"); return; }
    try { fn(r); } catch (e: any) { showToast("操作失败：" + (e?.message ?? e)); }
  };


  const applyBold = () => withRange((r) => r.setFontWeight(fmt.bold ? "normal" : "bold"));
  const applyItalic = () => withRange((r) => r.setFontStyle(fmt.italic ? "normal" : "italic"));
  const applyUnderline = () => withRange((r) => r.setFontLine(fmt.underline ? "none" : "underline"));
  const applyFont = (ff: string) => withRange((r) => r.setFontFamily(ff));
  const applySize = (fs: number) => withRange((r) => r.setFontSize(fs));
  const applyColor = (c: string) => withRange((r) => r.setFontColor(c || null));
  const applyBg = (c: string) => withRange((r) => r.setBackgroundColor(c || null));
  const applyHAlign = (a: "left" | "center" | "right") => withRange((r) => r.setHorizontalAlignment(a));
  const applyVAlign = (a: string) => withRange((r) => r.setVerticalAlignment(a));
  const applyWrap = () => withRange((r) => r.setWrap(!fmt.wrap));
  /** 合并 / 拆分 切换 */
  const toggleMerge = () => withRange((r) => {
    const api = getAPI() as any;
    suspendFmtRef.current = true;
    window.setTimeout(() => { suspendFmtRef.current = false; }, 800);
    const sheet = api.getActiveWorkbook().getActiveSheet();
    const ir = r.getRange();
    const sheetId = sheet.getSheetId();
    const wbId = api.getActiveWorkbook().getId();
    const merged = sheet.getCellMergeData?.(ir.startRow, ir.startColumn);
    if (merged) {
      api.executeCommand("sheet.command.remove-worksheet-merge", {
        unitId: wbId, subUnitId: sheetId, ranges: [ir],
      });
      showToast("已拆分单元格");
    } else {
      let lost = 0;
      try {
        const vals = r.getValues?.() ?? [];
        vals.forEach((row: any[], ri: number) => row.forEach((c: any, ci: number) => {
          if (ri === 0 && ci === 0) return;
          const v = c && typeof c === "object" ? c.v : c;
          if (v !== null && v !== undefined && String(v).trim() !== "") lost++;
        }));
      } catch { /* ignore */ }
      if (lost > 0 && !window.confirm(`合并后将只保留左上角单元格内容，其余 ${lost} 个非空单元格会被丢弃。继续？`)) return;
      r.merge({ isForceMerge: true });
      showToast(lost > 0 ? `已合并单元格（丢弃 ${lost} 个非空单元格）` : "已合并单元格");
    }
  });

  /** 边框：有边框 → 清除；无边框 → 加全边框 */
  const hasBorder = (r: any) => {
    try {
      const st = r.getCellStyle?.();
      const bd = st?.border ?? {};
      return Object.keys(bd).length > 0;
    } catch { return false; }
  };
  const toggleBorder = () => withRange((r) => {
    const api = getAPI() as any;
    if (hasBorder(r)) {
      api.executeCommand("sheet.command.set-border-basic", {
        unitId: api.getActiveWorkbook().getId(),
        subUnitId: api.getActiveWorkbook().getActiveSheet().getSheetId(),
        ranges: [r.getRange()],
        value: { type: "none", style: "none", color: "#000000" },
      });
      showToast("已清除边框");
    } else {
      r.setBorder(api.Enum.BorderType.ALL, api.Enum.BorderStyleTypes.THIN, "#333333");
      showToast("已添加全边框");
    }
  });

  /** 冻结：首行/首列/到当前行/取消 */
  const freeze = (kind: "row" | "col" | "here" | "colHere" | "bothHere" | "none") => {
    closePop();
    const api = getAPI() as any;
    const sheet = api.getActiveWorkbook()?.getActiveSheet?.();
    if (!sheet) return;
    try {
      if (kind === "row") { sheet.setFrozenRows?.(1); showToast("已冻结首行"); }
      else if (kind === "col") { sheet.setFrozenColumns?.(1); showToast("已冻结首列"); }
      else if (kind === "here") {
        const ir = activeRange()?.getRange?.();
        const row = ir?.startRow ?? 0;
        sheet.setFrozenRows?.(row);
        showToast(row > 0 ? `已冻结前 ${row} 行` : "当前在第 1 行，无冻结效果");
      } else if (kind === "colHere") {
        const ir = activeRange()?.getRange?.();
        const col = ir?.startColumn ?? 0;
        sheet.setFrozenColumns?.(col);
        showToast(col > 0 ? `已冻结前 ${col} 列` : "当前在第 1 列，无冻结效果");
      } else if (kind === "bothHere") {
        const ir = activeRange()?.getRange?.();
        const row = ir?.startRow ?? 0;
        const col = ir?.startColumn ?? 0;
        sheet.setFrozenRows?.(row);
        sheet.setFrozenColumns?.(col);
        showToast(`已冻结前 ${row} 行 / 前 ${col} 列`);
      } else {
        sheet.setFrozenRows?.(0);
        sheet.setFrozenColumns?.(0);
        showToast("已取消冻结");
      }
    } catch (e: any) { showToast("冻结失败：" + (e?.message ?? e)); }
  };

  const headerPrevRef = useRef<null | {
    docKey: string; sheetId: string;
    startRow: number; startCol: number; endCol: number;
    bg: string | null; color: string | null; bold: boolean; frozenRows: number;
  }>(null);

  /** 一键美化表头：再点一次还原 */
  const beautifyHeader = () => {
    const api = getAPI() as any;
    const sheet = api.getActiveWorkbook()?.getActiveSheet?.();
    if (!sheet) return;
    try {
      const ir = activeRange()?.getRange?.();
      const startCol = ir?.startColumn ?? 0;
      const endCol = ir?.endColumn ?? Math.max(0, (sheet.getMaxColumns?.() ?? 12) - 1);
      const headerRow = ir?.startRow ?? 0;
      const header = sheet.getRange(headerRow, startCol, 1, endCol - startCol + 1);

      const prev = headerPrevRef.current;
      const sheetId = sheet.getSheetId();
      const isOurs = prev && prev.docKey === activeKeyRef.current && prev.sheetId === sheetId
        && prev.startRow === headerRow && prev.startCol === startCol;
      if (prev && isOurs) {
        // 还原
        header.setBackgroundColor(prev.bg ?? null);
        header.setFontColor(prev.color ?? null);
        header.setFontWeight(prev.bold ? "bold" : "normal");
        sheet.setFrozenRows?.(prev.frozenRows ?? 0);
        headerPrevRef.current = null;
        dirtyRef.current = true; setDirty(true); setStatus("未保存");
        showToast("已还原表头");
        return;
      }

      const st = header.getCellStyle?.() ?? {};
      headerPrevRef.current = {
        docKey: activeKeyRef.current, sheetId,
        startRow: headerRow, startCol: startCol, endCol: endCol,
        bg: st.background?.rgb ?? null,
        color: st.color?.rgb ?? null,
        bold: !!st.bold,
        frozenRows: sheet.getFrozenRowRange?.()?.endRow != null ? (sheet.getFrozenRowRange()?.endRow ?? -1) + 1 : 0,
      };
      header.setBackgroundColor("#1f2937");
      header.setFontColor("#ffffff");
      header.setFontWeight("bold");
      sheet.setFrozenRows?.(headerRow + 1);
      dirtyRef.current = true; setDirty(true); setStatus("未保存");
      showToast("已美化表头并冻结首行（再点一次还原）");
    } catch (e: any) {
      showToast("美化表头失败：" + (e?.message ?? e));
    }
  };

  /** 清除：内容 / 格式 / 全部 */
  const clearSelection = async (kind: "content" | "format" | "all") => {
    closePop();
    const api = getAPI() as any;
    const cmd = kind === "content"
      ? "sheet.command.clear-selection-content"
      : kind === "format"
        ? "sheet.command.clear-selection-format"
        : "sheet.command.clear-selection-all";
    try {
      await api.executeCommand(cmd);
      dirtyRef.current = true; setDirty(true); setStatus("未保存");
      showToast(kind === "content" ? "已清除内容" : kind === "format" ? "已清除格式" : "已全部清除");
    } catch (e: any) { showToast("清除失败：" + (e?.message ?? e)); }
  };

  /** 选区数值矩阵（返回每列数值数组 + 每格数值） */
  const selectionNumeric = () => {
    const r = activeRange();
    if (!r) return null;
    const vals = r.getValues?.() ?? [];
    const nums = vals.map((row: any[]) => row.map((c) => {
      const v = c && typeof c === "object" ? c.v : c;
      return typeof v === "number" ? v : (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v)) ? Number(v) : null);
    }));
    return { r, nums };
  };

  /** 色阶涂过的单元格：docKey → "sheetId|row:col" → 当时实际写入的底色；清除时只清这些，保留手工底色 */
  const colorScaleMarkRef = useRef<Map<string, Map<string, string>>>(new Map());
  const colorScale = (dir: "highRed" | "highGreen") => {
    closePop();
    const info = selectionNumeric();
    if (!info) return showToast("请先选择数据区域");
    const { r, nums } = info;
    const flat = nums.flat().filter((n: any): n is number => typeof n === "number");
    if (!flat.length) return showToast("选区里没有数值");
    const min = flat.reduce((a: number, b: number) => Math.min(a, b), Infinity), max = flat.reduce((a: number, b: number) => Math.max(a, b), -Infinity);
    const span = max - min || 1;
    const api = getAPI() as any;
    const sheet = api.getActiveWorkbook().getActiveSheet();
    const ir = r.getRange();
    const key = activeKeyRef.current;
    const sid = String(sheet.getSheetId?.() ?? "");
    const marks = colorScaleMarkRef.current.get(key) ?? new Map<string, string>();
    // 同一张表重新上色时，先清掉这张表旧的记录
    for (const mk of [...marks.keys()]) { if (mk.startsWith(`${sid}|`)) marks.delete(mk); }
    nums.forEach((row: (number | null)[], ri: number) => {
      row.forEach((v: number | null, ci: number) => {
        if (typeof v !== "number") return;
        let t = (v - min) / span; // 0 最小, 1 最大
        if (dir === "highGreen") t = 1 - t;
        // 绿 → 黄 → 红
        let color: string;
        if (t < 0.5) {
          const k = t / 0.5;
          color = `rgb(${Math.round(180 + 75 * k)},${Math.round(230 - 30 * k)},${Math.round(120 - 70 * k)})`;
        } else {
          const k = (t - 0.5) / 0.5;
          color = `rgb(255,${Math.round(200 - 130 * k)},${Math.round(50 + 20 * k)})`;
        }
        const cell = sheet.getRange(ir.startRow + ri, ir.startColumn + ci);
        cell.setBackgroundColor(color);
        // 记录引擎实际存下来的颜色值，清除时用它区分“色阶上的色”和用户手工填的色
        const actual = String(cell.getBackground?.() ?? color);
        marks.set(`${sid}|${ir.startRow + ri}:${ir.startColumn + ci}`, actual);
      });
    });
    colorScaleMarkRef.current.set(key, marks);
    dirtyRef.current = true; setDirty(true); setStatus("未保存");
    showToast(dir === "highRed" ? "已应用：越大越红" : "已应用：越小越红");
  };

  const clearColorScale = () => {
    closePop();
    const r = activeRange();
    if (!r) return;
    const api = getAPI() as any;
    const sheet = api.getActiveWorkbook()?.getActiveSheet?.();
    if (!sheet) return;
    const key = activeKeyRef.current;
    const sid = String(sheet.getSheetId?.() ?? "");
    const ir = r.getRange?.() ?? null;
    const marks = colorScaleMarkRef.current.get(key);
    let cleared = 0;
    if (marks) {
      for (const [mk, color] of [...marks.entries()]) {
        if (!mk.startsWith(`${sid}|`)) continue;
        const m = /^(\d+):(\d+)$/.exec(mk.slice(sid.length + 1));
        if (!m) continue;
        const row = Number(m[1]), col = Number(m[2]);
        if (ir && (row < ir.startRow || row > ir.endRow || col < ir.startColumn || col > ir.endColumn)) continue;
        const cell = sheet.getRange(row, col);
        // 只清还是色阶那个颜色的格子；手工改过颜色的保留
        if (String(cell.getBackground?.() ?? "") !== color) { marks.delete(mk); continue; }
        cell.setBackgroundColor(null);
        marks.delete(mk);
        cleared++;
      }
    }
    if (cleared) {
      dirtyRef.current = true; setDirty(true); setStatus("未保存");
      showToast(`已清除 ${cleared} 个色阶底色（手工填的底色保留）`);
    } else {
      showToast("选区里没有色阶底色");
    }
  };

  const markDuplicates = (): { duplicates: number } | null => {
    closePop();
    const r = activeRange();
    if (!r) { showToast("请先选择要检查的区域"); return null; }
    const api = getAPI() as any;
    const sheet = api.getActiveWorkbook().getActiveSheet();
    const ir = r.getRange();
    const vals = r.getValues?.() ?? [];
    const cols = ir.endColumn - ir.startColumn + 1;
    let dupCount = 0;
    if (cols === 1) {
      // 单列按值判断重复
      const seen = new Map<string, number[]>();
      vals.forEach((row: any[], i: number) => {
        const v = row[0] && typeof row[0] === "object" ? row[0].v : row[0];
        if (v === null || v === undefined || v === "") return;
        const k = String(v);
        (seen.get(k) ?? seen.set(k, []).get(k)!).push(i);
      });
      seen.forEach((idx) => {
        if (idx.length > 1) {
          dupCount += idx.length;
          idx.forEach((i) => sheet.getRange(ir.startRow + i, ir.startColumn).setBackgroundColor("rgb(255, 214, 102)"));
        }
      });
    } else {
      // 多列：整行相同视为重复；整行都是空值的行不参与判重
      const seen = new Map<string, number[]>();
      vals.forEach((row: any[], i: number) => {
        const cells = row.map((c) => String(c && typeof c === "object" ? (c.v ?? "") : (c ?? "")));
        if (cells.every((v) => v.trim() === "")) return;
        const key = cells.join(DUP_KEY_SEP);
        (seen.get(key) ?? seen.set(key, []).get(key)!).push(i);
      });
      seen.forEach((idx) => {
        if (idx.length > 1) {
          dupCount += idx.length;
          idx.forEach((i) => sheet.getRange(ir.startRow + i, ir.startColumn, 1, cols).setBackgroundColor("rgb(255, 214, 102)"));
        }
      });
    }
    dirtyRef.current = true; setDirty(true); setStatus("未保存");
    showToast(dupCount > 0 ? `已标记 ${dupCount} 个重复项` : "未发现重复值");
    return { duplicates: dupCount };
  };

  const describeSelection = (): { sheetName: string; columns: number; range: string } | null => {
    closePop();
    const r = activeRange();
    if (!r) { showToast("请先选择数据区域"); return null; }
    const api = getAPI() as any;
    const wb = api.getActiveWorkbook();
    const ir = r.getRange();
    const vals = r.getValues?.() ?? [];
    if (!vals.length) return null;
    const cols = ir.endColumn - ir.startColumn + 1;
    const headers: string[] = [];
    // 第一行若全为文本，当作表头
    const first = vals[0].map((c: any) => c && typeof c === "object" ? c.v : c);
    const firstIsText = first.every((v: any) => typeof v === "string" && v.trim() !== "");
    for (let c = 0; c < cols; c++) {
      headers.push(firstIsText ? String(first[c] ?? `列${c + 1}`) : `列${c + 1}`);
    }
    const body = (firstIsText ? vals.slice(1) : vals) as any[][];
    const stats = headers.map((h, c) => {
      const raw = body.map((row) => row[c] && typeof row[c] === "object" ? row[c].v : row[c]);
      const nonEmpty = raw.filter((v) => v !== null && v !== undefined && String(v).trim() !== "");
      const nums = nonEmpty.map((v) => Number(v)).filter((n) => !isNaN(n));
      const sorted = [...nums].sort((a, b) => a - b);
      const median = sorted.length ? (sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : "";
      const uniq = new Set(nonEmpty.map((v) => String(v)));
      const missing = raw.length - nonEmpty.length;
      // 众数：出现次数最多的值（并列取第一个）
      const freq = new Map<string, number>();
      nonEmpty.forEach((v) => freq.set(String(v), (freq.get(String(v)) ?? 0) + 1));
      let mode: any = "";
      let modeCount = 0;
      freq.forEach((count, value) => { if (count > modeCount) { modeCount = count; mode = value; } });
      const modeDisplay = modeCount > 1 ? mode : "";
      return [h, nonEmpty.length, nums.length, nonEmpty.length - nums.length, missing, uniq.size,
        nums.length ? nums.reduce((a, b) => Math.min(a, b), Infinity) : "", nums.length ? nums.reduce((a, b) => Math.max(a, b), -Infinity) : "",
        nums.length ? nums.reduce((a, b) => a + b, 0) : "",
        nums.length ? +(nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(4) : "", median, modeDisplay];
    });
    const head = ["列", "非空计数", "数值计数", "文本计数", "缺失值", "去重计数", "最小值", "最大值", "求和", "均值", "中位数", "众数"];
    const data = [head, ...stats];
    let sumName = "描述统计";
    if (wb.getSheetByName?.(sumName)) {
      let i = 1;
      while (wb.getSheetByName?.(`描述统计_${i}`)) i++;
      sumName = `描述统计_${i}`;
    }
    const target = wb.insertSheet?.(sumName);
    if (!target) { showToast("创建描述统计表失败"); return null; }
    target.getRange(0, 0, data.length, head.length).setValues(data);
    target.getRange(0, 0, 1, head.length).setFontWeight("bold").setBackgroundColor("#1f2937").setFontColor("#ffffff");
    dirtyRef.current = true; setDirty(true); setStatus("未保存");
    wb.setActiveSheet?.(target);
    showToast(`已在「${sumName}」生成 ${headers.length} 列统计`);
    return { sheetName: sumName, columns: headers.length, range: `A1:${colLetter(head.length - 1)}${data.length}` };
  };

  /** 格式刷 */
  const copyFormat = () => {
    const r = activeRange();
    if (!r) return showToast("请先选择要复制格式的单元格");
    try {
      painterRef.current = r.getCellStyle?.() ?? null;
      setPainterOn(true);
      showToast("格式刷已启用：点击目标区域应用（Esc 取消）");
    } catch { showToast("读取格式失败"); }
  };
  const applyPainter = () => {
    if (!painterOn || !painterRef.current) return false;
    const r = activeRange();
    if (!r) return false;
    const st = painterRef.current;
    try {
      if (st.fontFamily) r.setFontFamily(st.fontFamily);
      if (st.fontSize) r.setFontSize(st.fontSize);
      r.setFontWeight(st.bold ? "bold" : "normal");
      r.setFontStyle(st.italic ? "italic" : "normal");
      r.setFontLine(st.underline ? "underline" : "none");
      if (st.color?.rgb) r.setFontColor(st.color.rgb);
      if (st.background?.rgb) r.setBackgroundColor(st.background.rgb);
      if (st.horizontalAlignment && st.horizontalAlignment !== "general") r.setHorizontalAlignment(st.horizontalAlignment);
      if (st.verticalAlignment && st.verticalAlignment !== "general") r.setVerticalAlignment(st.verticalAlignment);
      const numfmt = st.numberFormat?.pattern ?? st.n?.pattern;
      if (numfmt) r.setNumberFormat(numfmt);
      if (st.wrap === true || st.wrap === 3 || st.wrapStrategy === "wrap") r.setWrap(true);
      // 四边边框样式/颜色完全一致时用 ALL 复制；混合边框不强行覆盖
      const bd: any = st.border ?? st.bd;
      if (bd?.t && bd.t.s) {
        const sides = ["t", "b", "l", "r"].map((k) => bd[k]).filter(Boolean);
        const same = sides.length === 4 && sides.every((x: any) =>
          x?.s === bd.t.s && String(x?.cl?.rgb ?? "").toLowerCase() === String(bd.t.cl?.rgb ?? "").toLowerCase());
        if (same) r.setBorder((getAPI() as any).Enum.BorderType.ALL, bd.t.s, bd.t.cl?.rgb ?? "#000000");
      }
      dirtyRef.current = true; setDirty(true); setStatus("未保存");
      showToast("已应用格式");
    } catch (e: any) { showToast("格式刷失败：" + (e?.message ?? e)); }
    setPainterOn(false); painterRef.current = null;
    return true;
  };

  /** 数据分组：分组定义持久保存，可反复折叠/展开（折叠期间该组行/列不显示） */
  type Group = { id: string; kind: "row" | "col"; start: number; count: number; label: string; collapsed: boolean; sheetId?: string; level?: number };
  const groupsOf = (): Group[] => groupsRef.current[activeKeyRef.current] ?? [];
  const groupsForActiveSheet = (): Group[] => {
    const sid = activeSheetId();
    return groupsOf().filter((g) => !g.sheetId || g.sheetId === sid);
  };
  const saveGroups = (list: Group[]) => {
    groupsRef.current[activeKeyRef.current] = list;
    setGroupVersion((v) => v + 1);
    pagesOnlyDirtyRef.current.delete(activeKeyRef.current);
    dirtyRef.current = true; setDirty(true); setStatus("未保存");
  };
  const applyGroupVisibility = (g: Group, collapsed: boolean) => {
    const api = getAPI() as any;
    const wb = api.getActiveWorkbook();
    // 必须操作分组所属工作表；用当前活动表会把别的表的分组折叠到错表
    const sheet = (g.sheetId && wb?.getSheetBySheetId?.(g.sheetId)) || wb?.getActiveSheet?.();
    if (!sheet) return;
    if (g.kind === "row") {
      if (collapsed) sheet.hideRows(g.start, g.count); else sheet.showRows(g.start, g.count);
    } else {
      if (collapsed) sheet.hideColumns(g.start, g.count); else sheet.showColumns(g.start, g.count);
    }
  };
  const createGroup = (kind: "row" | "col") => {
    closePop();
    const api = getAPI() as any;
    const sheet = api.getActiveWorkbook()?.getActiveSheet?.();
    const ir = activeRange()?.getRange?.();
    if (!sheet || !ir) return showToast("请先选择行或列");
    try {
      const list = [...groupsOf()];
      if (kind === "row") {
        const count = ir.endRow - ir.startRow + 1;
        const g: Group = { id: `r${Date.now()}`, kind, start: ir.startRow, count,
          label: `第 ${ir.startRow + 1}-${ir.endRow + 1} 行`, collapsed: true, sheetId: sheet.getSheetId(), level: 1 };
        sheet.hideRows(g.start, g.count);
        list.push(g);
        showToast(`已建立分组 ${g.label} 并折叠`);
      } else {
        const count = ir.endColumn - ir.startColumn + 1;
        const g: Group = { id: `c${Date.now()}`, kind, start: ir.startColumn, count,
          label: `${colLetter(ir.startColumn)}-${colLetter(ir.endColumn)} 列`, collapsed: true, sheetId: sheet.getSheetId(), level: 1 };
        sheet.hideColumns(g.start, g.count);
        list.push(g);
        showToast(`已建立分组 ${g.label} 并折叠`);
      }
      saveGroups(list);
    } catch (e: any) { showToast("分组失败：" + (e?.message ?? e)); }
  };
  const toggleGroup = (id: string) => {
    closePop();
    const list = groupsOf();
    const g = list.find((x) => x.id === id);
    if (!g) return;
    try {
      applyGroupVisibility(g, !g.collapsed);
      g.collapsed = !g.collapsed;
      saveGroups([...list]);
      showToast(g.collapsed ? `已折叠 ${g.label}` : `已展开 ${g.label}`);
    } catch (e: any) { showToast("操作失败：" + (e?.message ?? e)); }
  };
  const removeGroup = (id: string) => {
    closePop();
    const list = groupsOf();
    const g = list.find((x) => x.id === id);
    if (!g) return;
    try {
      if (g.collapsed) applyGroupVisibility(g, false);
      saveGroups(list.filter((x) => x.id !== id));
      showToast(`已删除分组 ${g.label}`);
    } catch (e: any) { showToast("删除失败：" + (e?.message ?? e)); }
  };
  const expandAllGroups = () => {
    closePop();
    try {
      // 按钮写的是“展开当前表分组”，只展开当前活动工作表上的分组
      groupsForActiveSheet().forEach((g) => { if (g.collapsed) { applyGroupVisibility(g, false); g.collapsed = false; } });
      saveGroups([...groupsOf()]);
      showToast("已展开当前工作表的分组");
    } catch (e: any) { showToast("展开失败：" + (e?.message ?? e)); }
  };
  /** 分组的范围显示文本（插入/删除行后跟着更新） */
  const groupRangeLabel = (g: Group, start: number, count: number) =>
    g.kind === "row" ? `第 ${start + 1}-${start + count} 行` : `${colLetter(start)}-${colLetter(start + count - 1)} 列`;
  /* 工作表改名后，把附属数据里缓存的表名按 sheetId 对齐到当前名字。覆盖三类按 id 存的记录：
   *  · 图表 chartsRef（sheetName；sourceSheetName 优先按 sourceSheetId，老记录没有 id 时按“旧名字等于被改名的表”兜底）
   *  · 导入图表原始部件 chartRawRef（__chartRaw）
   *  · 图片 imagesRef（__images）
   * 动画/目录/查找链接/分组都只存 sheetId（或文档级），不用对齐；__unsupportedCharts 只有名字没有 id，对齐不了、只影响展示。
   * 只改“sheetId 还在当前工作簿”的记录；已被删除的表的记录不动，复制出来的新表没有记录也不会凭空造。
   * change 传本次改名 { sheetId, from, to }（来自 set-worksheet-name mutation 的参数），供无 id 记录兜底。 */
  const alignAttachedSheetNames = (change?: { sheetId?: string; from?: string; to?: string }) => {
    const key = activeKeyRef.current;
    let currentNames: Map<string, string> | null = null;
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      if (wb) {
        currentNames = new Map();
        for (const sh of wb.getSheets?.() ?? []) {
          const id = sh?.getSheetId?.();
          if (id) currentNames!.set(String(id), String(sh.getSheetName?.() ?? ""));
        }
      }
    } catch { /* ignore */ }
    if (!currentNames) return;
    let touched = false;
    const fix = (rec: any) => {
      if (!rec || typeof rec !== "object") return;
      const byId = rec.sheetId ? currentNames!.get(String(rec.sheetId)) : undefined;
      if (byId !== undefined && rec.sheetName !== byId) { rec.sheetName = byId; touched = true; }
      if (rec.sourceSheetName !== undefined) {
        const bySrcId = rec.sourceSheetId ? currentNames!.get(String(rec.sourceSheetId)) : undefined;
        if (bySrcId !== undefined) {
          if (rec.sourceSheetName !== bySrcId) { rec.sourceSheetName = bySrcId; touched = true; }
        } else if (change?.from && rec.sourceSheetName === change.from) {
          // 老记录：来源表只存了名字；旧名字等于这次被改的表 → 跟着改成新名字
          rec.sourceSheetName = change.to ?? change.from;
          touched = true;
        }
      }
    };
    for (const c of chartsRef.current[key] ?? []) fix(c);
    for (const r of chartRawRef.current[key] ?? []) fix(r);
    for (const im of imagesRef.current[key] ?? []) fix(im);
    if (touched) setChartVersion((v) => v + 1);
  };
  /** 插入/删除行列后，把同一张工作表上的分组范围跟着平移/收缩；整组被删掉时移除该分组 */
  const shiftGroupsForMutation = (commandInfo: any) => {
    const id = String(commandInfo?.id ?? "");
    const kind: "row" | "col" | null =
      /mutation\.(insert-row|remove-rows)$/.test(id) ? "row" :
      /mutation\.(insert-col|remove-col)$/.test(id) ? "col" : null;
    if (!kind) return;
    const params = commandInfo?.params ?? {};
    const range = params.range;
    if (!range) return;
    const start = Number(kind === "row" ? range.startRow : range.startColumn);
    const end = Number(kind === "row" ? range.endRow : range.endColumn);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return;
    const count = end - start + 1;
    const deleting = /remove/.test(id);
    const sid = String(params.subUnitId ?? "");
    const key = activeKeyRef.current;
    const list = groupsRef.current[key];
    if (!list?.length) return;
    let changed = false;
    const next: Group[] = [];
    for (const g of list) {
      if (g.kind !== kind || (g.sheetId && sid && g.sheetId !== sid)) { next.push(g); continue; }
      const gStart = g.start, gEnd = g.start + g.count;
      if (!deleting) {
        if (start <= gStart) {
          changed = true;
          next.push({ ...g, start: gStart + count, label: groupRangeLabel(g, gStart + count, g.count) });
        } else if (start < gEnd) {
          changed = true;
          next.push({ ...g, count: g.count + count, label: groupRangeLabel(g, gStart, g.count + count) });
        } else next.push(g);
        continue;
      }
      if (start + count <= gStart) {
        changed = true;
        next.push({ ...g, start: gStart - count, label: groupRangeLabel(g, gStart - count, g.count) });
      } else if (start >= gEnd) {
        next.push(g);
      } else {
        // 删除区间和分组有重叠：缩掉重叠部分；整组落在删除区里就不要了
        const removed = Math.min(gEnd, start + count) - Math.max(gStart, start);
        const newStart = gStart < start ? gStart : start;
        const newCount = g.count - removed;
        changed = true;
        if (newCount > 0) next.push({ ...g, start: newStart, count: newCount, label: groupRangeLabel(g, newStart, newCount) });
      }
    }
    if (!changed) return;
    groupsRef.current[key] = next;
    setGroupVersion((v) => v + 1);
  };

  /** 预设色板 */
  const PALETTE = [
    "#000000", "#434343", "#666666", "#999999", "#cccccc", "#ffffff",
    "#e5484d", "#f76b15", "#f5a524", "#f7d154", "#7fd962", "#22c55e",
    "#0ea5e9", "#2f6bff", "#6366f1", "#a855f7", "#ec4899", "#f43f5e",
    "#fff1f0", "#fff7e6", "#f6ffed", "#e6f4ff", "#f9f0ff", "#f5f5f5",
  ];
  const applyPalette = (c: string) => {
    if (!pop || (pop.kind !== "color" && pop.kind !== "bg")) return;
    if (pop.kind === "color") applyColor(c || "#000000");
    else applyBg(c || "");
    closePop();
  };
  const applyNumFmt = (pattern: string) => withRange((r) => {
    const api = getAPI() as any;
    const ranges = [r];
    const values: any[] = [];
    for (const rg of ranges) {
      const a1 = rg.getRange?.();
      const sr = a1?.startRow ?? 0, sc = a1?.startColumn ?? 0;
      const er = a1?.endRow ?? sr, ec = a1?.endColumn ?? sc;
      for (let row = sr; row <= er; row++) for (let col = sc; col <= ec; col++) {
        values.push(pattern ? { row, col, pattern } : { row, col });
      }
    }
    api.executeCommand("sheet.command.numfmt.set.numfmt", { values });
  });
  /** 选区变化时同步格式栏状态（轻量轮询，兼容切换文档） */
  useEffect(() => {
    refreshFmt();
    const t = setInterval(refreshFmt, 1200);
    return () => clearInterval(t);
  }, [refreshFmt, activeKey]);

  const applyFormulaText = (r: any, text: string, fillAll: boolean, writeValues = false) => {
    if (!r) return;
    try {
      const ir = r.getRange?.();
      if (!fillAll && writeValues && text.startsWith("=")) {
        const wb = (getAPI() as any).getActiveWorkbook?.();
        const resolveRange = (ref: string): any[][] | null => {
          try {
            const sm = /^(?:(?:'([^']+)'|([^!]+))!)?(.+)$/.exec(ref.trim());
            const sheetName = sm?.[1] ?? sm?.[2] ?? "";
            const pos = parseA1Range(sm?.[3] ?? ref);
            if (!pos) return null;
            const sh = sheetName ? wb?.getSheetByName?.(sheetName) : wb?.getActiveSheet?.();
            if (!sh) return null;
            return sh.getRange(pos.row, pos.col, pos.rows, pos.cols).getValues();
          } catch { return null; }
        };
        const values = evaluateCustomFormula(text, resolveRange);
        if (values) {
          const start = ir ?? { startRow: 0, startColumn: 0 };
          const sh = wb?.getSheetBySheetId?.(r.getSheetId?.()) ?? wb?.getSheetByName?.(r.getSheetName?.()) ?? wb?.getActiveSheet?.();
          sh?.getRange(start.startRow, start.startColumn, values.length, Math.max(1, ...values.map((row) => row.length))).setValues(values);
          setFormulaText(text);
          return;
        }
        showToast("无法直接生成结果值，已保留公式");
      }
      if (fillAll && ir) {
        const isFormula = text.startsWith("=");
        const values = Array.from({ length: ir.endRow - ir.startRow + 1 }, (_, ri) =>
          Array.from({ length: ir.endColumn - ir.startColumn + 1 }, (_, ci) => {
            if (text === "") return null;
            // 多选填充时按目标位置平移相对引用（与 Excel 的 Ctrl+Enter 一致）
            return isFormula ? shiftFormula(text, ri, ci) : text;
          }));
        if (isFormula) r.setFormulas?.(values); else r.setValues(values);
      } else if (text.startsWith("=")) {
        // 只写活动单元格（选区左上角）；多选区的整块填充走 fillAll 分支
        r.setValueForCell ? r.setValueForCell({ f: text }) : r.setFormula(text);
      } else {
        r.setValueForCell ? r.setValueForCell(text === "" ? null : text) : r.setValue(text === "" ? null : text);
      }
      setFormulaText(text);
    } catch (e: any) {
      showToast("写入失败：" + (e?.message ?? e));
    }
  };

  const commitFormula = (fillAll = false) => {
    const r = activeRange();
    if (!r) return;
    const raw = formulaText;
    if (!raw.trim().startsWith("=")) {
      applyFormulaText(r, raw, fillAll);
      return;
    }
    const fix = normalizeFormulaWithIssues(raw);
    const apply = (value: string, writeValues: boolean) => applyFormulaText(r, value, fillAll, writeValues);
    const custom = /^=\s*(PIVOT|WHERE)\s*\(/i.test(raw.trim());
    if (fix.formula !== raw || fix.warnings.length || custom) {
      setFormulaWriteValues(false);
      setFormulaConfirm({ original: raw, corrected: fix.formula, warnings: fix.warnings, apply });
      return;
    }
    apply(raw, false);
  };

  /* ---------- 页面归属：标签 key + 文件身份两层查找 ---------- */
  /** 标签当前对应的文件身份（保存后内容变了要清旧身份、记新身份） */
  const pagesIdentityRef = useRef<Map<string, string>>(new Map());
  const docIdentityRef = useRef<Map<string, string>>(new Map());

  /** 句柄打开的文件从 File 上取大小/时间（拖入/input 路径在打开时已带 stamp） */
  const ensureFileStamp = async (ref: FileRef | null | undefined): Promise<{ mtime: number; size: number } | null> => {
    if (!ref) return null;
    if (ref.stamp) return ref.stamp;
    try {
      if (ref.handle) {
        const f = await ref.handle.getFile();
        ref.stamp = { mtime: f.lastModified, size: f.size };
        return ref.stamp;
      }
    } catch { /* 读不到身份就不认领 */ }
    return null;
  };
  const identityOfSnapshot = (ref: FileRef | null | undefined, snap: any): string | null => {
    // 必须有真实身份戳（文件大小）：读不到就不认领，关闭时照常提示，不能把“没有身份”当成能找回
    if (!ref?.stamp || !snap) return null;
    const size = Number(ref.stamp.size ?? 0);
    return `file:${JSON.stringify([ref.name, size, snapshotFingerprint(snap)])}`;
  };
  /** 文档的文件身份：句柄/拖入/input 打开的标签 key 每次都变，靠它找回页面；没有 ref 的内存文档返回 null。
   *  快照被 LRU 释放后 snapshot 为空，这时用之前算好缓存的身份（关闭标签时还要靠它判断“重开能不能找回”） */
  const identityForDoc = async (doc: Doc | undefined | null): Promise<string | null> => {
    if (!doc?.ref) return null;
    const cached = docIdentityRef.current.get(doc.key);
    if (cached) return cached;
    if (!doc.snapshot) return null;
    await ensureFileStamp(doc.ref);
    const id = identityOfSnapshot(doc.ref, doc.snapshot);
    if (id) docIdentityRef.current.set(doc.key, id);
    return id;
  };
  /** 页面落盘：按 key 写，同时按文件身份建索引；返回是否真的写成功 */
  const persistPages = async (key: string, pages: PageDoc[]): Promise<boolean> => {
    const doc = docsRef.current.find((d) => d.key === key);
    const identity = await identityForDoc(doc);
    const ok = await savePagesForDoc(key, pages, identity);
    if (ok && identity) pagesIdentityRef.current.set(key, identity);
    return ok;
  };
  /** 文件在 SheetX 里保存后大小/内容变了：把页面索引换到新身份上，并清掉旧身份 */
  const indexPagesForSavedFile = async (key: string, snap: any, oldIdentity: string | null) => {
    try {
      const doc = docsRef.current.find((d) => d.key === key);
      if (!doc?.ref || !snap) return;
      await ensureFileStamp(doc.ref);
      const identity = identityOfSnapshot(doc.ref, snap);
      if (!identity) return;
      const prev = oldIdentity ?? pagesIdentityRef.current.get(key) ?? null;
      if (prev && prev !== identity) await deletePagesByIdentity(prev);
      docIdentityRef.current.set(key, identity);
      pagesIdentityRef.current.set(key, identity);
      await savePagesForDoc(key, pagesRef.current[key] ?? [], identity);
    } catch { /* ignore */ }
  };

  const savePagesNow = () => {
    // 按标签 key + 文件身份归属：同名的新文档不会看到旧文档的页面，重开同一个文件又能找回
    const key = activeKeyRef.current;
    if (key) void persistPages(key, pagesRef.current[key] ?? []);
    void persistSession();
  };

  /** 打开页面：自动极简 + 打开智能侧栏；返回表格时恢复之前的极简状态 */
  // 在表格区域粘贴截图：Univer 精简版不支持单元格内嵌图片，保存为“图片页面”并打开
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (t && t.closest?.(".agent-sidebar")) return;
      const items = Array.from(e.clipboardData?.items ?? []);
      const img = items.find((it) => it.type.startsWith("image/"));
      const file = img?.getAsFile?.();
      if (!file) return;
      e.preventDefault();
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result);
        const title = `截图 ${new Date().toLocaleString("zh-CN", { hour12: false })}`;
        const html = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;height:100%;background:#0f172a}body{display:flex;align-items:center;justify-content:center}img{max-width:96vw;max-height:96vh;border-radius:8px;box-shadow:0 10px 40px rgba(0,0,0,.45)}</style></head><body><img src="${dataUrl}" alt="截图"></body></html>`;
        const pg = createPage(title, html);
        pagesRef.current[activeKey] = [...(pagesRef.current[activeKey] ?? []), pg];
        setPagesVersion((v) => v + 1);
        markPagesEdited();
        savePagesNow();
        setActivePageId(pg.id);
        showToast("截图已保存为页面（表格暂不支持内嵌图片，可在此查看/导出）");
        logEvent({ type: "page.create", actor: "user", action: "粘贴截图", detail: title });
      };
      reader.readAsDataURL(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);

  const openPage = (id: string | null) => {
    if (id) {
      if (prevMinimalRef.current === null) prevMinimalRef.current = uiPrefs.minimal;
      updateUiPrefs({ minimal: true });
      setShowAgent(true);
      setActivePageId(id);
    } else {
      setActivePageId(null);
      if (prevMinimalRef.current !== null) {
        updateUiPrefs({ minimal: prevMinimalRef.current });
        prevMinimalRef.current = null;
      }
    }
  };

  const activeSheetId = () => {
    try { return getAPI().getActiveWorkbook()?.getActiveSheet()?.getSheetId?.() ?? ""; } catch { return ""; }
  };

  const getSnapshot = useCallback(async () => {
    const api = getAPI() as any;
    const wb = api.getActiveWorkbook();
    if (!wb) return null;
    // 先捕获 key：wb.save() 期间用户可能切换标签，附件必须归属发起时的文档
    const key = activeKeyRef.current;
    try {
      const snap = await wb.save();
      // 把应用内的分组写进快照，保存时由转换层写入 Excel outline
      snap.__groups = groupsRef.current[key] ?? [];
      // 目录 / 查找结果表的跳转映射也随会话快照保存，刷新后可继续点击
      // __tocs / __searchLinksAll 保存全部表（多张互不覆盖）；__toc / __searchLinks 保留最新一张，兼容导出层
      const tocs = tocRef.current[key] ?? {};
      const links = searchLinkRef.current[key] ?? {};
      snap.__tocs = Object.keys(tocs).length ? tocs : null;
      snap.__toc = Object.values(tocs).pop() ?? null;
      snap.__searchLinksAll = Object.keys(links).length ? links : null;
      snap.__searchLinks = Object.values(links).pop() ?? null;
      snap.__charts = chartsRef.current[key] ?? [];
      snap.__animations = animationsRef.current[key] ?? [];
      snap.__pages = pagesRef.current[key] ?? [];
      snap.__chartRaw = chartRawRef.current[key] ?? [];
      snap.__images = imagesRef.current[key] ?? [];
      snap.__chartsheets = chartSheetsRef.current[key] ?? [];
      return snap;
    } catch { return null; }
  }, []);

  /** 把当前 Univer 里的内容存回发起时的标签快照（不跟随 await 后的活动标签） */
  const captureActive = async () => {
    const key = activeKeyRef.current;
    const dirty = dirtyRef.current;
    const prev = docsRef.current.find((d) => d.key === key);
    if (!prev?.sparse) captureScrollPos(key);
    // 稀疏文档只有视口窗口；离开前把当前窗口的编辑收进 journal
    if (prev?.sparse) {
      const ctx = sparseRef.current[key];
      if (ctx) captureSparseWindow(ctx);
      return prev.snapshot;
    }
    // 无修改时不需要重建整本快照；大文件切标签的主要卡顿来源之一
    if (!dirty && prev?.snapshot) return prev.snapshot;
    const snap = await getSnapshot();
    if (snap) {
      if (prev?.pivotRaw) snap.__pivotRaw = prev.pivotRaw;
      if (prev?.snapshot?.__stats && !snap.__stats) snap.__stats = prev.snapshot.__stats;
      patchDoc(key, { snapshot: snap, dirty });
    }
    return snap;
  };

  /** 每个标签上次离开时的滚动位置（像素，含所在工作表名）；切回来时恢复，未修改的文档也一样 */
  const scrollPosRef = useRef<Map<string, { sheet: string; x: number; y: number }>>(new Map());
  const captureScrollPos = (key: string) => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook?.()?.getActiveSheet?.();
      const p = getViewportScroll(getAPI() as any);
      if (!sheet || !p) return;
      scrollPosRef.current.set(key, { sheet: String(sheet.getSheetName?.() ?? ""), x: p.x, y: p.y });
    } catch { /* ignore */ }
  };
  const restoreScrollPos = (key: string) => {
    const p = scrollPosRef.current.get(key);
    if (!p || (!p.x && !p.y)) return;
    const tryScroll = () => {
      try {
        const api = getAPI() as any;
        const wb = api.getActiveWorkbook?.();
        const sheet = wb?.getActiveSheet?.();
        if (!sheet || String(sheet.getSheetName?.() ?? "") !== p.sheet) return; // 活动工作表变了就不强求原位
        const rm = api._injector?.get?.(IRenderManagerService);
        const render = rm?.getRenderUnitById?.(wb.getId?.());
        const vp = render?.scene?.getViewport?.("viewMain");
        if (!vp?.scrollToViewportPos) return;
        vp.scrollToViewportPos({ viewportScrollX: p.x, viewportScrollY: p.y });
        forceUniverRepaint(api);
      } catch { /* ignore */ }
    };
    // 等内核完成建表/布局、滚动条可用之后再恢复
    window.requestAnimationFrame(() => window.setTimeout(tryScroll, 60));
  };

  /** 深色主题下画布里“没有设置字色”的单元格用的文字颜色（验收脚本按截图取样，对比度约 8:1） */
  const DARK_CANVAS_TEXT = "#E6E8EB";
  const themeRef = useRef(uiPrefs.theme);
  themeRef.current = uiPrefs.theme;
  /** 正在写“主题默认字色”时置位：内核会发 MUTATION，但这不算用户的文档修改 */
  const themeStyleApplyingRef = useRef(false);
  /** 每张表进入深色前的默认样式（按 unitId → sheetId 记录），切回浅色时还原 */
  const canvasTextOriginalsRef = useRef<Map<string, Map<string, any>>>(new Map());

  const isDarkCanvasText = (style: any) =>
    !!style && typeof style === "object" && String(style?.cl?.rgb ?? "").toUpperCase() === DARK_CANVAS_TEXT;

  /** 把当前工作簿每张表的默认字色切到深色/浅色。
   *  默认样式是单元格样式组合的基底：只影响没设字色的单元格，用户显式设的字色/底色仍然优先。
   *  用 Facade 的 setDefaultStyle（只执行 mutation，不进撤销栈），期间抑制“未保存”标记。 */
  const applyCanvasTextTone = (dark: boolean) => {
    try {
      const wb = (getAPI() as any).getActiveWorkbook?.();
      const sheets = wb?.getSheets?.() ?? [];
      const unitId = String(wb?.getId?.() ?? "");
      if (!unitId || !sheets.length) return;
      const originals = canvasTextOriginalsRef.current.get(unitId) ?? new Map<string, any>();
      canvasTextOriginalsRef.current.set(unitId, originals);
      themeStyleApplyingRef.current = true;
      try {
        for (const s of sheets) {
          const sid = String(s.getSheetId?.() ?? "");
          let cur = s.getDefaultStyle?.();
          if (dark) {
            // 第二次进入深色（例如刷新恢复来的快照已经是深色字）时不把深色字当成“原样”
            if (isDarkCanvasText(cur)) {
              if (!originals.has(sid)) originals.set(sid, null);
              continue;
            }
            if (!originals.has(sid)) originals.set(sid, cur ?? null);
            const base = cur && typeof cur === "object" ? cur : {};
            s.setDefaultStyle({ ...base, cl: { rgb: DARK_CANVAS_TEXT } });
          } else if (isDarkCanvasText(cur)) {
            const orig = originals.get(sid);
            s.setDefaultStyle(orig && typeof orig === "object" ? orig : null);
            originals.delete(sid);
          }
        }
      } finally {
        themeStyleApplyingRef.current = false;
      }
    } catch { /* Univer 尚未初始化或接口变化：保持原样 */ }
  };

  /** 把某个标签的快照装载进 Univer */
  const applyDoc = (doc: Doc) => {
    const api = getAPI() as any;
    const cur = api.getActiveWorkbook();
    if (cur) api.disposeUnit(cur.getId());
    const normalized = Array.isArray(doc.snapshot.sheets)
      ? { ...doc.snapshot, sheets: Object.fromEntries(doc.snapshot.sheets.map((s: any) => [s.id, s])) }
      : doc.snapshot;
    // 从快照恢复分组（xlsx outline 或上次会话保存的 __groups）
    const incoming = (doc.snapshot?.__groups ?? []).filter((g: any) => g && g.kind && typeof g.start === "number");
    groupsRef.current[doc.key] = incoming;
    chartsRef.current[doc.key] = doc.snapshot?.__charts ?? [];
    animationsRef.current[doc.key] = doc.snapshot?.__animations ?? [];
    pagesRef.current[doc.key] = doc.snapshot?.__pages ?? [];
    void (async () => {
      const identity = await identityForDoc(doc);
      let pages = await loadPagesForDoc(doc.key);
      // 标签 key 会变的文件（句柄/拖入打开，或桌面端另存为后路径变了）：按文件身份找回同一个文件的页面。
      // 内容完全相同的副本会看到同样的页面；认领之后各按自己的 key 保存，互不影响。
      if (!pages.length && identity) pages = await loadPagesForIdentity(identity);
      if (!pages.length) return;
      if (!(pagesRef.current[doc.key]?.length)) {
        pagesRef.current[doc.key] = pages;
        setPagesVersion((v) => v + 1);
      }
      if (identity) pagesIdentityRef.current.set(doc.key, identity);
      // 认领到新 key：本次会话按 key 也能找到，同时保持身份索引最新
      await savePagesForDoc(doc.key, pagesRef.current[doc.key] ?? pages, identity);
    })();
    chartRawRef.current[doc.key] = doc.snapshot?.__chartRaw ?? [];
    imagesRef.current[doc.key] = doc.snapshot?.__images ?? [];
    chartSheetsRef.current[doc.key] = doc.snapshot?.__chartsheets ?? [];
    if (doc.snapshot?.__chartsheets?.length) {
      window.setTimeout(() => showToast(`检测到 ${doc.snapshot.__chartsheets.length} 个图表工作表；应用内暂不显示，保存会保留`), 900);
    }
    // 散点/雷达等暂不支持解析的图表：导入时给提示，而不是悄悄不显示（清单由 convert/charts 解析时给出）
    const unsupportedCharts = (doc.snapshot?.__unsupportedCharts ?? []) as { sheetName?: string; type?: string }[];
    if (unsupportedCharts.length) {
      const typeLabel: Record<string, string> = {
        scatterChart: "散点图", radarChart: "雷达图", bubbleChart: "气泡图", surfaceChart: "曲面图",
        stockChart: "股价图", ofPieChart: "复合饼图", bar3DChart: "三维柱形图", pie3DChart: "三维饼图", line3DChart: "三维折线图",
      };
      const types = [...new Set(unsupportedCharts.map((u) => typeLabel[String(u?.type ?? "")] ?? String(u?.type ?? "")))].filter(Boolean).join("、");
      window.setTimeout(() => showToast(`检测到 ${unsupportedCharts.length} 个暂不支持的图表${types ? `（${types}）` : ""}；应用内不显示，保存时会保留原图表`), 1400);
    }
    const piv = doc.snapshot?.__pivots;
    const pcount = Number(doc.pivotCount ?? piv?.count ?? 0);
    setPivotNotice(pcount ? { name: doc.name, count: pcount, sheets: doc.pivotSheets ?? piv?.sheets ?? [] } : null);
    if (pcount) {
      window.setTimeout(() => showToast(`检测到 ${pcount} 个数据透视表；保存会丢失 pivot 功能`), 1100);
    }
    const stats = doc.snapshot?.__stats;
    const cells = Number(stats?.cells ?? 0);
    setLargeFileNotice(cells >= LIMITS.noticeCells ? { name: doc.name, cells, rows: Number(stats.rows ?? 0), cols: Number(stats.cols ?? 0), sparse: !!doc.snapshot?.__sparse } : null);
    if (doc.snapshot?.__sparse) {
      sparseRef.current[doc.key] = { ...doc.snapshot.__sparse, loading: false, journal: new Map() };
      window.setTimeout(() => { void loadSparseWindow(doc.key, 0, 0, true); }, 120);
    } else {
      delete sparseRef.current[doc.key];
    }
    setChartVersion((v) => v + 1);
    {
      // __tocs / __searchLinksAll 是新格式（多张表）；旧会话里只有单张的 __toc / __searchLinks，按表 id 包一层
      const snap: any = doc.snapshot;
      const tocs: Record<string, TocLink> = snap?.__tocs && typeof snap.__tocs === "object"
        ? snap.__tocs
        : (snap?.__toc?.sheetId ? { [String(snap.__toc.sheetId)]: snap.__toc } : {});
      if (Object.keys(tocs).length) tocRef.current[doc.key] = tocs;
      const linksAll = snap?.__searchLinksAll && typeof snap.__searchLinksAll === "object"
        ? snap.__searchLinksAll
        : (snap?.__searchLinks?.sheetId ? { [String(snap.__searchLinks.sheetId)]: snap.__searchLinks } : {});
      if (Object.keys(linksAll).length) {
        for (const link of Object.values(linksAll) as { sheetId: string; rows: Record<number, SearchLinkRow> }[]) {
          Object.values(link.rows ?? {}).forEach((h: any) => {
            if (!h.docKey) h.docKey = doc.key;
            if (!h.docName) h.docName = doc.name;
          });
        }
        searchLinkRef.current[doc.key] = linksAll;
      }
    }
    setGroupVersion((v) => v + 1);
    markLoading(true);
    api.createWorkbook(normalized);
    // 深色主题下新建/导入/恢复的文档也要用浅色字（浅色主题下会清掉快照里残留的深色默认字）
    applyCanvasTextTone(themeRef.current === "dark");
    restoreScrollPos(doc.key);
    invalidateMeta();
    agentUndoRef.current = null;
    activeKeyRef.current = doc.key;
    setActiveKey(doc.key);
    nameRef.current = doc.name;
    dirtyRef.current = doc.dirty;
    setDirty(doc.dirty);
    setStatus(doc.dirty ? "未保存" : "就绪");
    lastUsedRef.current[doc.key] = Date.now();
    if (doc.snapshot) window.setTimeout(() => { void evictInactive(doc.key); }, 0);
  };

  const ensureDocLoaded = async (key: string): Promise<Doc | null> => {
    let fresh = docsRef.current.find((d) => d.key === key) ?? null;
    if (!fresh) return null;
    if (!fresh.snapshot) {
      try {
        const snap = await loadCachedSnapshot(key);
        if (!snap) { showToast("该标签的快照缓存已失效，请重新打开文件"); return null; }
        fresh = { ...fresh, snapshot: snap, evicted: false };
        patchDoc(key, { snapshot: snap, evicted: false });
      } catch {
        showToast("恢复标签快照失败");
        return null;
      }
    }
    return fresh;
  };

  const evictInactive = async (activeKey: string) => {
    const candidates = docsRef.current
      .filter((d) => d.key !== activeKey && !!d.snapshot && !d.evicted && !isLargeDoc(d))
      .sort((a, b) => (lastUsedRef.current[a.key] ?? 0) - (lastUsedRef.current[b.key] ?? 0));
    let loadedInactive = candidates.length;
    for (const d of candidates) {
      if (loadedInactive < LIMITS.maxLoadedSnapshots) break;
      try {
        await cacheSnapshot(d.key, d.snapshot);
        patchDoc(d.key, { snapshot: null, evicted: true });
        loadedInactive--;
      } catch { /* 缓存失败时保留内存，不丢文档 */ }
    }
  };

  const switchDoc = async (key: string) => {
    if (key === activeKeyRef.current) return;
    await captureActive();
    const fresh = await ensureDocLoaded(key);
    if (!fresh) return;
    applyDoc(fresh);
    logEvent({ type: "file.switch", actor: "user", action: "切换工作簿", doc: fresh.name });
  };

  const closeDoc = async (key: string) => {
    const list = docsRef.current;
    const idx = list.findIndex((d) => d.key === key);
    if (idx < 0) return;
    const isActive = key === activeKeyRef.current;
    // 是否提示只看这个文档有没有未保存的修改：活动标签看实时状态，后台标签看文档自己的标记。
    // 不再用“快照是不是空白”来豁免——首个标签的快照和表格引擎里的对象不是同一个，会把真实修改也免掉。
    const docDirty = (isActive && dirtyRef.current) || !!list[idx]?.dirty;
    // 只是页面改动时，只有“已成功落盘 + 重开时能找回”才跳过确认：
    // 句柄/拖入打开的文件 key 每次都会变，必须有文件身份才能真正找回；读不到身份就照常提示，避免静默丢页面。
    let skipConfirm = !docDirty;
    if (docDirty && pagesOnlyDirtyRef.current.has(key)) {
      const docRef = list[idx]?.ref ?? null;
      if (!docRef) {
        // 内存文档没有可重开的物理文件；页面保存在会话快照里，保持原有“不提示”行为（3.7/Q13 依赖）
        skipConfirm = true;
      } else {
        // 后台标签（例如刷新恢复后还没被打开过）的页面只在自己的快照里；快照被内存回收了就先取回来。
        // 拿不到页面列表时不要写：写一个空列表会把已经存好的页面盖掉。这时页面在上次改动时已经落盘，直接认为已保存。
        if (!pagesRef.current[key] && !list[idx]?.snapshot) await ensureDocLoaded(key);
        const doc = docsRef.current.find((d) => d.key === key) ?? list[idx];
        const pages = pagesRef.current[key] ?? doc?.snapshot?.__pages ?? null;
        const ok = pages ? await persistPages(key, pages) : true;
        const identity = ok ? await identityForDoc(doc) : null;
        skipConfirm = ok && (!!docRef.path || !!identity);
      }
    }
    if (!skipConfirm && !window.confirm("该文件有未保存的修改，关闭并放弃？")) return;
    pagesOnlyDirtyRef.current.delete(key);
    docIdentityRef.current.delete(key);
    pagesIdentityRef.current.delete(key);
    saveBlockedRef.current.delete(key); // 关闭后重新打开同一文件时恢复自动保存
    logEvent({ type: "file.close", actor: "user", action: "关闭工作簿", doc: list[idx]?.name });
    const nextList = list.filter((d) => d.key !== key);
    void dropCachedSnapshot(key);
    if (nextList.length === 0) {
      // 关闭最后一个标签：新空白工作簿从 工作簿1 开始，避免在 1/2 之间来回跳
      const n = blankName([]);
      const doc: Doc = { key: docKeyFor(null), name: n, ref: null, snapshot: blankSnapshot(), dirty: false, pivotCount: 0, pivotSheets: [] };
      syncDocs([doc]);
      applyDoc(doc);
      return;
    }
    syncDocs(nextList);
    if (isActive) {
      const neighborKey = nextList[Math.min(idx, nextList.length - 1)]?.key;
      const neighbor = neighborKey ? await ensureDocLoaded(neighborKey) : null;
      if (neighbor) applyDoc(neighbor);
    }
  };

  const dedupeName = (fileName: string, ref: FileRef | null) => {
    const same = docsRef.current.find((d) => {
      if (ref?.path && d.ref?.path === ref.path) return true;
      return d.name === fileName;
    });
    if (!same) return fileName;
    // 同一文件（同一路径）直接复用；不同来源同名则编号区分
    if (ref?.path && same.ref?.path === ref.path) return fileName;
    if (ref?.handle && same.ref?.handle === ref.handle) return fileName;
    const base = fileName.replace(/\.(xlsx|csv)$/i, "");
    let n = 2;
    while (docsRef.current.some((d) => d.name === `${base} (${n}).xlsx`)) n++;
    return `${base} (${n}).xlsx`;
  };

  const openSparseFile = async (r: any) => {
    try {
      await beginOpening("正在建立稀疏视口索引…");
      const { sparseOpen } = await import("./native");
      const info = await sparseOpen(r.ref.path);
      const first = info.sheets[0];
      if (!first) throw new Error("工作簿没有工作表");
      const sid = "sparse";
      const snap: any = {
        id: sid, name: sid, sheetOrder: [sid],
        sheets: [{
          id: sid, name: first.name, rowCount: first.rows, columnCount: first.cols,
          cellData: {}, freeze: { xSplit: 0, ySplit: 0, startRow: 0, startColumn: 0 },
          defaultColumnWidth: 88, defaultRowHeight: 24,
        }],
        styles: {},
        __stats: { cells: first.rows * first.cols, rows: first.rows, cols: first.cols },
        __sparse: { path: r.ref.path, sheet: first.name, rows: first.rows, cols: first.cols },
      };
      await addDoc(snap, r.name, r.ref);
      showToast(`已用稀疏只读模式打开：${first.rows.toLocaleString()} 行 × ${first.cols} 列`);
    } catch (e: any) {
      showToast("稀疏打开失败：" + (e?.message ?? e));
    } finally {
      setOpening(null);
    }
  };

  const captureSparseWindow = (ctx: any) => {
    const old = ctx.loaded;
    if (!old) return;
    const wb = (getAPI() as any).getActiveWorkbook?.();
    const sheet = wb?.getSheetByName?.(ctx.sheet);
    if (!sheet) return;
    try {
      const values = sheet.getRange(old.row, old.col, old.rows, old.cols).getValues?.() ?? [];
      for (let i = 0; i < values.length; i++) {
        for (let j = 0; j < (values[i]?.length ?? 0); j++) {
          const cell = values[i][j];
          const raw = cell && typeof cell === "object" ? cell.v ?? null : cell ?? null;
          const orig = ctx.original?.[i]?.[j] ?? null;
          if (String(raw ?? "") !== String(orig ?? "")) {
            ctx.journal.set(`${old.row + i},${old.col + j}`, raw === null || raw === undefined ? null : String(raw));
          }
        }
      }
    } catch { /* ignore */ }
  };

  const saveSparseDoc = async (doc: Doc, silent = false): Promise<void> => {
    const ctx = sparseRef.current[doc.key];
    if (!ctx) return;
    captureSparseWindow(ctx);
    const edits = [...ctx.journal.entries()].map(([k, value]) => {
      const [row, col] = k.split(",").map(Number);
      return { row: row + 1, col, value };
    });
    if (!edits.length) {
      if (!silent) showToast("没有需要保存的修改");
      return;
    }
    if (!doc.ref?.path) { showToast("稀疏模式只能保存到本地路径"); return; }
    const output = doc.ref.path;
    try {
      const { sparseSave } = await import("./native");
      await sparseSave(output, ctx.sheet, edits, output);
      ctx.journal.clear();
      patchDoc(doc.key, { dirty: false, snapshot: { ...doc.snapshot, __sparseDirty: false } });
      if (doc.key === activeKeyRef.current) { dirtyRef.current = false; setDirty(false); setStatus("已保存"); }
      showToast(`已写回 ${edits.length} 个单元格`);
    } catch (e: any) {
      showToast("稀疏保存失败：" + (e?.message ?? e));
    }
  };

  const loadSparseWindow = async (key: string, requestedRow: number, _requestedCol: number, force = false) => {
    const ctx = sparseRef.current[key];
    if (!ctx || ctx.loading) return;
    if (key !== activeKeyRef.current) return;
    const wb = (getAPI() as any).getActiveWorkbook?.();
    const sheet = wb?.getSheetByName?.(ctx.sheet);
    if (!sheet) return;
    // 横向一次装下整行，纵向用较大窗口；避免左右窗口造成的横向跳变
    const startRow = Math.max(0, Math.min(ctx.rows - 1, Math.floor(requestedRow)));
    const startCol = 0;
    const rows = Math.min(400, ctx.rows - startRow);
    const cols = ctx.cols;
    const old = ctx.loaded;
    if (!force && old && startRow >= old.row && startRow + rows <= old.row + old.rows) return;
    ctx.loading = true;
    try {
      const { sparseRange } = await import("./native");
      const r = await sparseRange(ctx.path, ctx.sheet, startRow, startCol, rows, cols);
      if (key !== activeKeyRef.current) return;
      captureSparseWindow(ctx);
      const vals = (r.values ?? []).map((row) => row.map((v) => (v === null || v === undefined || v === "" ? null : v)));
      const padded = Array.from({ length: rows }, (_, i) => {
        const row = vals[i] ?? [];
        return Array.from({ length: cols }, (_, j) => row[j] ?? null);
      });
      // 先写新窗口，再清旧窗口的非重叠部分，避免滚动时短暂空白
      sheet.getRange(startRow, startCol, rows, cols).setValues(padded);
      if (old) {
        const oldEnd = old.row + old.rows;
        const newEnd = startRow + rows;
        if (old.row < startRow) {
          const n = Math.min(oldEnd, startRow) - old.row;
          if (n > 0) {
            const blank = Array.from({ length: n }, () => Array(old.cols).fill(null));
            try { sheet.getRange(old.row, 0, n, old.cols).setValues(blank); } catch { /* ignore */ }
          }
        }
        if (oldEnd > newEnd) {
          const from = Math.max(old.row, newEnd);
          const n = oldEnd - from;
          if (n > 0) {
            const blank = Array.from({ length: n }, () => Array(old.cols).fill(null));
            try { sheet.getRange(from, 0, n, old.cols).setValues(blank); } catch { /* ignore */ }
          }
        }
      }
      if (startRow === 0) ctx.headers = (r.values?.[0] ?? []).map((v) => (v === null || v === undefined ? null : String(v)));
      ctx.original = padded;
      ctx.loaded = { row: startRow, col: startCol, rows, cols };
      forceUniverRepaint(getAPI() as any);
    } catch (e: any) {
      showToast("加载视口失败：" + (e?.message ?? e));
    } finally {
      ctx.loading = false;
    }
  };

  const handleLargeOpen = (r: any): boolean => {
    if (!r?.large) return false;
    const { cells, rows, cols } = r.large;
    const canSparse = isTauri && !!r.ref?.path;
    const msg = `检测到大文件：${rows.toLocaleString()} 行 × ${cols} 列（约 ${cells.toLocaleString()} 格）。

普通模式会把全部数据装入内存（实测约 10GB）并卡死。

是否用稀疏只读窗口打开？只加载当前视口，内存几十 MB。`;
    if (canSparse && window.confirm(msg)) { void openSparseFile(r); return true; }
    showToast(canSparse ? "已取消大文件加载" : "浏览器普通模式不适合这个规模，请拆分文件或减少列");
    return true;
  };

  const pivotCountOf = (doc: Doc) => Number(doc.pivotCount ?? doc.snapshot?.__pivots?.count ?? 0);
  const confirmPivotLoss = (doc: Doc, silent = false, preserve = false): boolean => {
    const count = pivotCountOf(doc);
    if (!count || preserve) return true;
    if (silent) return false;
    return window.confirm(
      `当前文件包含 ${count} 个数据透视表。\n\nSheetX 不支持刷新/编辑透视表；保存或导出后 pivot 定义与缓存会丢失，只保留静态结果。\n\n仍要继续保存吗？`
    );
  };
  const addDoc = async (snap: any, fileName: string, ref: FileRef | null) => {
    logEvent({ type: "file.open", actor: "user", action: "打开工作簿", doc: fileName, detail: ref?.path ? "path" : ref ? "handle" : "memory" });
    let existing: Doc | undefined;
    for (const d of docsRef.current) {
      if (ref?.path && d.ref?.path === ref.path) { existing = d; break; }
      if (ref?.handle && d.ref?.handle) {
        try {
          const same = await (ref.handle as any).isSameEntry?.(d.ref.handle);
          if (same) { existing = d; break; }
        } catch { /* 某些句柄不支持比较，继续 */ }
      }
    }
    if (existing) { await captureActive(); await switchDoc(existing.key); return; }
    await captureActive();
    const uniqueName = dedupeName(fileName, ref);
    const pivotCount = Number(snap?.__pivots?.count ?? 0);
    const doc: Doc = { key: docKeyFor(ref), name: uniqueName, ref, snapshot: snap, dirty: false, pivotCount, pivotSheets: snap?.__pivots?.sheets ?? [], pivotRaw: snap?.__pivotRaw, sparse: snap?.__sparse };
    syncDocs([...docsRef.current, doc]);
    applyDoc(doc);
  };

  /** 写回时发现文件被别的程序改过：暂停该文档的自动保存，醒目提示一次，并询问是否覆盖。
   *  返回 "written" 表示用户确认后已强制写入（调用方继续把它当成保存成功）；"cancelled" 表示不覆盖。 */
  const resolveFileChanged = async (key: string, ref: FileRef, snap: any, err: any): Promise<"written" | "cancelled"> => {
    saveBlockedRef.current.add(key);
    const reason = err?.message ?? "文件已被其它程序修改。";
    showToast(`保存已取消：${reason}`);
    if (!window.confirm(`${reason}\n\n是否仍用 SheetX 里的内容覆盖文件？`)) {
      setStatus("未保存");
      return "cancelled";
    }
    await writeFileRef(ref, snap, { force: true });
    saveBlockedRef.current.delete(key);
    return "written";
  };

  const doSave = useCallback(async (silent = false) => {
    logEvent({ type: "file.save", actor: "system", action: silent ? "自动保存" : "保存" });
    const key = activeKeyRef.current;
    const doc = docsRef.current.find((d) => d.key === key);
    if (!doc) return;
    const oldIdentity = docIdentityRef.current.get(key) ?? null;
    if (doc.sparse) { await saveSparseDoc(doc, silent); return; }
    // 文件被外部改过且用户还没决定：先停掉自动保存；手动保存允许再试一次
    if (silent && saveBlockedRef.current.has(key)) return;
    if (!silent) saveBlockedRef.current.delete(key);
    if (saveLocksRef.current.has(key)) return; // 同一文档不并发写
    saveLocksRef.current.add(key);
    try {
      const snap = await getSnapshot();
      if (!snap) {
        setStatus("保存失败");
        if (!silent) showToast("保存失败：无法读取当前工作簿");
        return;
      }
      const preservePivot = !!doc.pivotRaw && !doc.dirty && pivotCountOf(doc) > 0;
      if (!confirmPivotLoss(doc, silent, preservePivot)) {
        if (!silent) setStatus("未保存");
        return;
      }
      const { __pivotRaw: _ignoredPivotRaw, ...snapWithoutPivot } = snap;
      const snapForSave = preservePivot ? { ...snapWithoutPivot, __pivotRaw: doc.pivotRaw } : snapWithoutPivot;
      const ref = doc.ref;
      // CSV 只能承载一张表；多表时静默自动保存会每 15s 报错，直接跳过
      if (ref && isCsvRef(ref) && snapshotSheetCount(snap) > 1) {
        if (!silent) showToast("CSV 只能保存一张工作表，请用「另存为」保存为 xlsx");
        return;
      }
      if (ref && (ref.path || ref.handle)) {
        try {
          await writeFileRef(ref, snapForSave);
        } catch (e: any) {
          if (e?.code !== FILE_CHANGED_CODE) throw e;
          if (await resolveFileChanged(key, ref, snapForSave, e) === "cancelled") return;
        }
        patchDoc(key, preservePivot
          ? { snapshot: snapForSave, dirty: false }
          : { snapshot: snap, dirty: false, pivotCount: 0, pivotSheets: [], pivotRaw: undefined });
        void indexPagesForSavedFile(key, snap, oldIdentity);
        if (key === activeKeyRef.current) {
          if (!preservePivot) setPivotNotice(null);
          dirtyRef.current = false; setDirty(false);
          clearBackup().catch(() => {});
          setStatus(`已保存 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`);
          if (!silent) showToast(preservePivot ? "已保存（透视表部件已保留）" : "已保存");
        }
      } else {
        const r = await saveAsNew(snapForSave, doc.name);
        if (r?.kind === "saved") {
          patchDoc(key, preservePivot
            ? { name: r.name, ref: r.ref, dirty: false, snapshot: snapForSave }
            : { name: r.name, ref: r.ref, dirty: false, pivotCount: 0, pivotSheets: [], pivotRaw: undefined });
          void indexPagesForSavedFile(key, snap, oldIdentity);
          if (key === activeKeyRef.current) {
            if (!preservePivot) setPivotNotice(null);
            nameRef.current = r.name;
            dirtyRef.current = false; setDirty(false);
            setStatus("已另存为");
            clearBackup().catch(() => {});
          }
          await addRecent(r.name, r.ref);
          refreshRecents();
        } else if (r?.kind === "downloaded") {
          if (!silent) showToast(`已下载 ${r.name}（当前环境不支持选择保存位置）`);
        }
      }
    } catch (e: any) {
      setStatus("保存失败");
      if (!silent) showToast("保存失败：" + (e?.message ?? e));
    } finally {
      saveLocksRef.current.delete(key);
    }
  }, [getSnapshot, showToast]);

  const refreshRecents = useCallback(() => { listRecents().then(setRecents).catch(() => {}); }, []);

  /** 把当前打开的标签保存到 IndexedDB，刷新后恢复 */
  const persistSession = useCallback(async () => {
    try {
      if (!sessionReadyRef.current) return;
      if (!docsRef.current.length) return;
      const activeKey = activeKeyRef.current;
      const activeDoc = docsRef.current.find((d) => d.key === activeKey);
      // 大文档 / 稀疏文档本身不写进会话恢复点（快照太大），但不再因此丢掉其它标签的会话；
      // 它们也不会被 LRU 释放，直接跳过即可，同时避免为它重建整本快照。
      const activeSnap = activeDoc && !activeDoc.sparse && !isLargeDoc(activeDoc) ? await getSnapshot() : null;
      const list: SessionDoc[] = [];
      for (let i = 0; i < docsRef.current.length; i++) {
        const d = docsRef.current[i];
        let raw = d.key === activeKey && activeSnap ? activeSnap : d.snapshot;
        // 被 LRU 释放的快照从缓存取回；上限与会话恢复保留的标签数一致
        if (!raw && d.evicted && i < SESSION_MAX_DOCS) raw = await loadCachedSnapshot(d.key);
        const pcount = d.pivotCount ?? d.snapshot?.__pivots?.count ?? 0;
        const snap = raw && (pcount || d.pivotRaw)
          ? { ...raw, ...(pcount ? { __pivots: d.snapshot?.__pivots ?? { count: pcount, sheets: d.pivotSheets ?? [] } } : {}), ...(d.pivotRaw ? { __pivotRaw: d.pivotRaw } : {}) }
          : raw;
        // 大文档/稀疏文档也交给 saveSession 规划：它只跳过放不下的那一个，并通过 skippedKeys 告诉我们
        const docDirty = d.key === activeKey ? dirtyRef.current : d.dirty;
        // 只改了页面这件事也记进恢复点：刷新后 pagesOnlyDirtyRef 是空的，不记的话关闭标签会多弹一次确认
        list.push({ name: d.name, ref: d.ref, snapshot: snap, dirty: docDirty, key: d.key, pagesOnly: !!docDirty && pagesOnlyDirtyRef.current.has(d.key) });
      }
      const activeName = docsRef.current.find((d) => d.key === activeKey)?.name;
      // 快照过大时跳过（避免拖慢 IndexedDB）
      try {
        const saved = await saveSession(list, activeName);
        const skippedKeys = Array.isArray(saved.skippedKeys) ? saved.skippedKeys : [];
        if (saved.skipped && !sessionSizeWarnedRef.current) {
          sessionSizeWarnedRef.current = true;
          showToast(`当前标签快照过大，刷新恢复点这次没有保存它${saved.saved > 0 ? `；其余 ${saved.saved} 个已保存` : ""}。请先另存为 xlsx`);
        } else if (skippedKeys.length) {
          if (!sessionSizeWarnedRef.current) {
            sessionSizeWarnedRef.current = true;
            const names = skippedKeys.map((k) => docsRef.current.find((d) => d.key === k)?.name).filter(Boolean) as string[];
            const label = names.length ? `（${names.slice(0, 3).join("、")}${names.length > 3 ? " 等" : ""}）` : "";
            showToast(`有 ${skippedKeys.length} 个标签${label}快照过大，刷新恢复点这次没有保存，其余 ${saved.saved} 个标签已保存`);
          }
        } else if (saved.total > saved.saved && !sessionWarnedRef.current) {
          sessionWarnedRef.current = true;
          showToast(`会话最多恢复 ${saved.saved} 个标签，其余 ${saved.total - saved.saved} 个不会保存`);
        }
      } catch {
        // 恢复点没写进去：上一次的恢复点还在，但刷新后恢复的不是现在的标签，要让人知道
        if (!sessionSaveFailWarnedRef.current) {
          sessionSaveFailWarnedRef.current = true;
          showToast("刷新恢复点保存失败，刷新或关闭后可能无法恢复当前打开的标签；请先另存为 xlsx");
        }
      }
    } catch { /* ignore */ }
  }, [getSnapshot, showToast]);

  const sessionReadyRef = useRef(false);
  useEffect(() => {
    if (!initedRef.current) return;
    // 防抖落盘；不做长节流，避免关闭/新开标签后最后一次变更丢失
    const t = window.setTimeout(() => { void persistSession(); }, 1200);
    return () => window.clearTimeout(t);
  }, [docs, activeKey, groupVersion, persistSession]);

  /* 初始化 Univer */
  useEffect(() => {
    if (initedRef.current || !containerRef.current) return;
    initedRef.current = true;
    const api = initUniver(containerRef.current);
    markLoading(true);
    api.createWorkbook(blankSnapshot());

    // 刷新后恢复上次打开的标签
    loadSession().then((sess) => {
      sessionReadyRef.current = true;
      if (!sess?.docs?.length) return;
      const restored: Doc[] = sess.docs
        .filter((x) => x?.snapshot)
        .map((x) => {
          const key = docKeyFor(x.ref);
          // 上次刷新前只改了页面：页面已经单独落盘，恢复后仍然算“只改了页面”
          if (x.dirty && x.pagesOnly) pagesOnlyDirtyRef.current.add(key);
          return {
            key,
            name: x.name,
            ref: x.ref ?? null,
            snapshot: x.snapshot,
            dirty: !!x.dirty,
            pivotCount: Number(x.snapshot?.__pivots?.count ?? 0),
            pivotSheets: x.snapshot?.__pivots?.sheets ?? [],
            pivotRaw: x.snapshot?.__pivotRaw,
          };
        });
      if (!restored.length) return;
      syncDocs(restored);
      const target = restored.find((d) => d.name === sess.activeName) ?? restored[0];
      applyDoc(target);
      showToast(`已恢复上次打开的 ${restored.length} 个文件`);
    }).catch(() => { sessionReadyRef.current = true; });
    refreshRecents();
    getBackup().then((b) => {
      if (!b) return;
      // 旧版本可能在空白工作簿上留下备份；空白备份不再打扰用户
      if (!snapshotHasContent(b.snapshot)) { void clearBackup().catch(() => {}); return; }
      setBackupOffer({ name: b.name, ts: b.ts });
    }).catch(() => {});

    const cmdService = (api as any)._commandService;
    if (cmdService?.onCommandExecuted) {
      cmdService.onCommandExecuted((commandInfo: any) => {
        // 主题切换时给每张表写的默认字色不是用户的文档修改
        if (themeStyleApplyingRef.current) return;
        // 下面两种变更不是对文档内容的修改：
        //  · doc.mutation.rich-text-editing 是单元格编辑器同步内容，点选单元格、切换工作表都会触发；
        //  · formula.mutation.set-formula-calculation-* 是重算通知，可能晚于真正的修改单独出现。
        // 真正的修改（设值、改样式、插删行列、改列宽、隐藏工作表等）各有自己的 sheet.mutation.*，不受影响。
        const commandId = String(commandInfo?.id ?? "");
        if (commandId === "doc.mutation.rich-text-editing" || commandId.startsWith("formula.mutation.set-formula-calculation-")) return;
        if (themeStyleApplyingRef.current) return;
        if (commandInfo?.type === 2 /* MUTATION */ && loadingRef.current) {
          if (userEditRef.current) markUserEdited();
          markLoading();
          return;
        }
        if (commandInfo?.type === 2 /* MUTATION */) {
          pagesOnlyDirtyRef.current.delete(activeKeyRef.current);
          dirtyRef.current = true; setDirty(true);
          setStatus("未保存");
          const key = activeKeyRef.current;
          docsRef.current = docsRef.current.map((d) => (d.key === key ? { ...d, dirty: true } : d));
          setDocs(docsRef.current);
          // 插入/删除行列后，分组范围跟着平移/收缩
          shiftGroupsForMutation(commandInfo);
          // 工作表改名/复制/删除/排序后，图表等附属数据里缓存的表名按 sheetId 对齐
          // （右键菜单、管理面板、AI 改名最终都走 sheet.mutation.set-worksheet-name，在这里统一接管）
          if (commandId === "sheet.mutation.set-worksheet-name") {
            const p: any = commandInfo?.params ?? {};
            alignAttachedSheetNames({ sheetId: p?.subUnitId, from: p?.oldName, to: p?.name });
          } else if (commandId === "sheet.mutation.insert-sheet" || commandId === "sheet.mutation.remove-sheet" || commandId === "sheet.mutation.set-worksheet-order") {
            alignAttachedSheetNames();
          }
          // 深色主题下新增的工作表也要有浅色默认字
          if (themeRef.current === "dark") applyCanvasTextTone(true);
        }
      });
    }

    // dev-only 调试钩子（自动化集成测试用）
    if (import.meta.env.DEV) {
      (window as any).__SHEETX__ = {
        api, getSnapshot, textToNumbers: () => runUndoGrouped(() => textToNumbers()), saveBackup, getBackup, clearBackup, listRecents, forceRepaint: () => forceUniverRepaint(getAPI() as any), vp: () => viewportScrollDebug(getAPI() as any),
        loadSnapshot: (snap: any, name: string, ref: FileRef | null) => addDoc(snap, name, ref),
        docs: () => docsRef.current.map((d) => ({ key: d.key, name: d.name, dirty: d.dirty, loaded: !!d.snapshot, evicted: !!d.evicted })),
        charts: () => (chartsRef.current[activeKeyRef.current] ?? []).map((c: any) => ({ id: c.id, title: c.title })),
        pages: () => (pagesRef.current[activeKeyRef.current] ?? []).map((p: any) => ({ title: p.title })),
        agentRun: (name: string, args: any) => runAgentToolRef.current ? runAgentToolRef.current(name, args) : Promise.reject(new Error("工具层未就绪")),
        runTask: (id: string, params: any) => runTaskRef.current ? runTaskRef.current(id, params) : Promise.reject(new Error("任务层未就绪")),
        meta: (force?: boolean) => {
          const m = getMeta(!!force);
          return m ? { ...m, sheets: m.sheets.map((s) => ({ ...s, desc: describeSheet(s) })) } : null;
        },
        metaInvalidate: () => invalidateMeta(),
        resolveSheet: (q: string) => resolveSheet(getMeta(), q),
        resolveColumn: (sheetName: string, q: string) => resolveColumn(sheetMetaByName(getMeta(), sheetName), q),
        runCommand: (id: string, params: any) => executeCommand(id, params ?? {}, cmdCtxRef.current as CommandCtx),
        agentUndo: () => agentUndo(),
        logs: (n?: number) => getRecentLogs(n ?? 100),
        audit: () => getAudit(),
        switchDoc,
        closeDoc,
        // AI 伴随调试：探针用（只识别不显示 / 命中校准 / 冷却状态）
        companion: {
          state: () => companionCtlRef.current.state?.() ?? null,
          focus: () => companionCtlRef.current.focusText?.() ?? null,
          cellAt: (x: number, y: number) => {
            const layout = companionLayout(getAPI() as any);
            return layout ? cellAtPoint(layout, x, y) : null;
          },
          probe: (x: number, y: number) =>
            companionHostRef.current ? probeTarget(companionHostRef.current, x, y) : Promise.resolve(null),
          cooldown: () => companionCtlRef.current.cooldownKeys?.() ?? [],
          reset: () => companionCtlRef.current.reset?.(),
        },
      };
      import("./convert").then((m) => { (window as any).__SHEETX__.xlsxToSnapshot = m.xlsxToSnapshot; });
      import("./sort").then((m) => { (window as any).__SHEETX__.sortSelection = m.sortSelection; });
      import("./summary").then((m) => { (window as any).__SHEETX__.buildSummary = m.buildSummary; });
    }

    // daily 功能调试钩子（自动化探针用；独立对象，不动现有 __SHEETX__）
    if (import.meta.env.DEV) {
      (window as any).__SHEETX_DAILY__ = {
        /** 当前工作簿的撤销/重做步数（引擎 UndoRedoService，与工具栏按钮同源） */
        undoRedoStatus: () => {
          try {
            const api2 = getAPI() as any;
            const svc = api2?._injector?.get?.(IUndoRedoService);
            const unitId = api2.getActiveWorkbook()?.getId?.() ?? "";
            return svc?.getUndoRedoStatus?.(unitId) ?? null;
          } catch { return null; }
        },
      };
    }
    // 图表 / 汇总向导的探针调试钩子（独立于 __SHEETX__，浏览器探针 audit-tools/probes/chart_wizards_probe.py 用）
    if (import.meta.env.DEV) {
      (window as any).__SHEETX_CHART__ = {
        // 汇总向导弹层里显示的字段名（summaryFields 的实时结果）
        summaryFields: () => summaryFields(),
        // 当前工作表所有图表的完整模型数据（标题 / 分类 / 系列），供探针读模型核对
        chartsDetail: () => (chartsRef.current[activeKeyRef.current] ?? []).map((c: any) => ({
          id: c.id, title: c.title, kind: c.kind,
          categories: c.series?.[0]?.categories ?? [],
          series: (c.series ?? []).map((s: any) => ({ name: s.name, type: s.type, values: s.values })),
        })),
      };
    }
  }, [refreshRecents, addDoc]);

  /* 自动保存：活动标签有可写文件 → 写回；否则本地快照备份 */
  useEffect(() => { autoSaveRef.current = autoSave; }, [autoSave]);
  useEffect(() => {
    const t = setInterval(() => {
      if (!dirtyRef.current) return;
      const activeDoc = docsRef.current.find((d) => d.key === activeKeyRef.current);
      if (activeDoc?.sparse || isLargeDoc(activeDoc)) return; // 稀疏/大文档不在后台反复 getSnapshot 备份
      const ref = activeDoc?.ref ?? null;
      const pcount = activeDoc ? Number(activeDoc.pivotCount ?? activeDoc.snapshot?.__pivots?.count ?? 0) : 0;
      if (autoSaveRef.current && ref && (ref.path || ref.handle) && !pcount) {
        doSave(true);
      } else {
        getSnapshot().then((snap) => {
          if (snap && snapshotHasContent(snap)) return saveBackup(snap, nameRef.current);
          return undefined;
        }).catch(() => {});
      }
    }, 15000);
    return () => clearInterval(t);
  }, [doSave, getSnapshot]);

  /* 桌面端：关闭窗口 / 退出应用前处理未保存内容（Rust 侧拦截后发 sheetx://close-requested） */
  useEffect(() => {
    if (!isTauri) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const [{ listen }, { invoke }] = await Promise.all([
          import("@tauri-apps/api/event"),
          import("@tauri-apps/api/core"),
        ]);
        unlisten = await listen("sheetx://close-requested", async () => {
          // 先把表格引擎里的当前内容存回文档快照，避免只留在内存里
          await captureActive();
          const dirtyDocs = docsRef.current.filter((d) => !!d.dirty);
          if (dirtyDocs.length) {
            const save = window.confirm(
              `有 ${dirtyDocs.length} 个文件有未保存的修改。\n\n点「确定」先保存再关闭；点「取消」选择是否直接放弃。`
            );
            if (save) {
              for (const d of dirtyDocs) {
                if (d.key !== activeKeyRef.current) {
                  const fresh = await ensureDocLoaded(d.key);
                  if (!fresh) return; // 快照取不回来：保持窗口打开，避免丢数据
                  applyDoc(fresh);
                }
                await doSave(false);
                if (docsRef.current.find((x) => x.key === d.key)?.dirty) return; // 保存取消/失败：不关窗
              }
            } else if (!window.confirm(`不保存直接关闭？${dirtyDocs.length} 个文件里未保存的修改将丢失。`)) {
              return; // 用户取消：窗口保持打开
            }
          }
          // 已保存或用户确认放弃：让 Rust 真正销毁窗口 / 退出应用（窗口会在命令执行中销毁，吞掉错误）
          await invoke("sheetx_confirm_close").catch(() => {});
        });
        if (disposed) { unlisten?.(); return; }
        // 监听成功后才注册关闭前检查；注册失败时保持旧行为
        await invoke("sheetx_close_guard", { armed: true });
      } catch { /* 非桌面环境或接口不可用时保持旧行为 */ }
    })();
    return () => { disposed = true; unlisten?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* 剪贴板兜底：Univer 在 iframe/无权限环境下 navigator.clipboard 不可用，
     这里用 copy/cut/paste 事件里的 clipboardData 直接读写（用户手势内一定可用） */
  useEffect(() => {
    const isTextInput = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
    const toTSV = (rows: any[][]) =>
      rows.map((row) => row.map((c) => {
        const v = c && typeof c === "object" ? (c.f !== undefined ? c.f : c.v) : c;
        return v === null || v === undefined ? "" : String(v);
      }).join("\t")).join("\n");

    const onCopy = (e: ClipboardEvent) => {
      if (isTextInput(e.target) || e.defaultPrevented) return;
      const r = activeRange();
      if (!r) return;
      try {
        // 兜底只输出显示值；公式复制交给 Univer 原生路径（如果它已处理则 defaultPrevented）
        const vals = r.getDisplayValues?.() ?? r.getValues?.() ?? [];
        const text = toTSV(vals || []);
        if (!text) return;
        e.clipboardData?.setData("text/plain", text);
        e.preventDefault();
      } catch { /* 交给 Univer 原生处理 */ }
    };
    const onCut = (e: ClipboardEvent) => {
      if (isTextInput(e.target) || e.defaultPrevented) return;
      const r = activeRange();
      if (!r) return;
      try {
        const vals = r.getDisplayValues?.() ?? r.getValues?.() ?? [];
        const text = toTSV(vals);
        if (!text) return;
        e.clipboardData?.setData("text/plain", text);
        r.setValues(vals.map((row: any[]) => row.map(() => null)));
        e.preventDefault();
        dirtyRef.current = true; setDirty(true); setStatus("未保存");
      } catch { /* ignore */ }
    };
    const parseTSV = (text: string): string[][] => {
      const out: string[][] = [];
      let row: string[] = [], cur = "", q = false;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (q) {
          if (ch === '"') {
            if (text[i + 1] === '"') { cur += '"'; i++; } else q = false;
          } else cur += ch;
        } else if (ch === '"') q = true;
        else if (ch === "\t") { row.push(cur); cur = ""; }
        else if (ch === "\n") { row.push(cur); out.push(row); row = []; cur = ""; }
        else if (ch !== "\r") cur += ch;
      }
      if (cur !== "" || row.length) { row.push(cur); out.push(row); }
      return out;
    };
    const onPaste = (e: ClipboardEvent) => {
      if (isTextInput(e.target) || e.defaultPrevented) return;
      const text = e.clipboardData?.getData("text/plain");
      if (!text) return;
      const r = activeRange();
      if (!r) return;
      const grid = parseTSV(text);
      if (!grid.length) return;
      try {
        const api = getAPI() as any;
        const sheet = api.getActiveWorkbook().getActiveSheet();
        const ir = r.getRange();
        const numCols = Math.max(...grid.map((g) => g.length));
        const target = sheet.getRange(ir.startRow, ir.startColumn, grid.length, numCols);
        target.setValues(grid.map((row) => row.map((v) => {
          if (v === "") return null;
          if (v.startsWith("=")) return v; // setValues 会按公式处理
          const n = Number(v);
          return v.trim() !== "" && !isNaN(n) && /^-?\d+(\.\d+)?$/.test(v.trim()) ? n : v;
        })));
        e.preventDefault();
        dirtyRef.current = true; setDirty(true); setStatus("未保存");
      } catch { /* 交给 Univer 原生处理 */ }
    };
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
    };
  }, [activeRange]);

  /* 单元格编辑缓冲：Univer 编辑器的文本不在 DOM 里，按键阶段自行累积，
     供 ⌘Enter 一次填满选区使用（支持中文 composition） */
  useEffect(() => {
    const isEditing = () => {
      const ae = document.activeElement as HTMLElement | null;
      return !!ae && (ae.isContentEditable || ae.getAttribute?.("contenteditable") === "true");
    };
    const onKey = (e: KeyboardEvent) => {
      if (!isEditing()) { editBufferRef.current = ""; return; }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") return;
      if (e.key === "Backspace") { editBufferRef.current = editBufferRef.current.slice(0, -1); return; }
      if (e.key === "Enter" || e.key === "Tab") { editBufferRef.current = ""; return; }
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) editBufferRef.current += e.key;
    };
    const onCompositionEnd = (e: CompositionEvent) => {
      if (isEditing() && e.data) editBufferRef.current += e.data;
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("compositionend", onCompositionEnd, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("compositionend", onCompositionEnd, true);
    };
  }, []);

  /* 选区填充快捷键：Cmd/Ctrl+Enter 用输入值填满选区；Cmd/Ctrl+D 向下复制填充 */
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      const target = e.target as HTMLElement | null;
      const inInput = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");
      if (meta && e.key === "Enter") {
        if (inInput) return;
        const r = activeRange();
        if (!r) return;
        e.preventDefault();
        try {
          const api = getAPI() as any;
          const sheet = api.getActiveWorkbook().getActiveSheet();
          const ir = r.getRange();
          const topLeft = sheet.getRange(ir.startRow, ir.startColumn);
          let raw = topLeft.getFormula?.() || topLeft.getValue?.();
          // 编辑态：Univer 编辑器内容不在 DOM 里，用按键缓冲；没缓冲才退回已提交值
          try {
            const ae = document.activeElement as HTMLElement | null;
            if (ae && (ae.isContentEditable || ae.getAttribute?.("contenteditable") === "true") && editBufferRef.current) {
              raw = editBufferRef.current;
            }
          } catch { /* ignore */ }
          const values = Array.from({ length: ir.endRow - ir.startRow + 1 }, (_, ri) =>
            Array.from({ length: ir.endColumn - ir.startColumn + 1 }, (_, ci) =>
              typeof raw === "string" && raw.startsWith("=") ? shiftFormula(raw, ri, ci) : raw));
          if (typeof raw === "string" && raw.startsWith("=")) {
            r.setFormulas?.(values);
          } else {
            r.setValues(values);
          }
          dirtyRef.current = true; setDirty(true); setStatus("未保存");
          showToast("已填充整个选区");
        } catch { /* ignore */ }
      }
      // 多选区域直接敲字：把输入接到公式栏，回车/Cmd+Enter 填满选区
      if (!meta && !e.altKey && !inInput) {
        const printable = e.key.length === 1 && !e.ctrlKey;
        const decimal = e.key === "Backspace";
        if (printable || decimal) {
          const r = activeRange();
          const ir = r?.getRange?.();
          const area = ir ? (ir.endRow - ir.startRow + 1) * (ir.endColumn - ir.startColumn + 1) : 1;
          if (area > 1) {
            e.preventDefault();
            const input = document.querySelector(".fb-formula-input") as HTMLTextAreaElement | null;
            if (input) {
              // 公式栏未聚焦时，第一次按键直接覆盖（不拼接单元格原值）
              const base = formulaFocus ? formulaText : "";
              const next = decimal ? base.slice(0, -1) : base + e.key;
              setFormulaText(next);
              setFormulaFocus(true);
              input.focus();
            }
            return;
          }
        }
      }
      if (meta && !e.shiftKey && (e.key === "d" || e.key === "D")) {
        if (inInput) return;
        const r = activeRange();
        if (!r) return;
        try {
          const api = getAPI() as any;
          const sheet = api.getActiveWorkbook().getActiveSheet();
          const ir = r.getRange();
          if (ir.endRow <= ir.startRow) return;
          e.preventDefault();
          const width = ir.endColumn - ir.startColumn + 1;
          const topVals = sheet.getRange(ir.startRow, ir.startColumn, 1, width).getValues()[0];
          const topFormulas = sheet.getRange(ir.startRow, ir.startColumn, 1, width).getFormulas?.()[0] ?? [];
          runUndoGrouped(() => {
            for (let i = 1; i <= ir.endRow - ir.startRow; i++) {
              for (let ci = 0; ci < width; ci++) {
                const target = sheet.getRange(ir.startRow + i, ir.startColumn + ci);
                const f = topFormulas[ci];
                if (typeof f === "string" && f.startsWith("=")) target.setFormula(shiftFormula(f, i, 0));
                else target.setValue(topVals[ci] ?? null);
              }
            }
          });
          dirtyRef.current = true; setDirty(true); setStatus("未保存");
          showToast("已向下填充（公式按相对引用平移）");
        } catch { /* ignore */ }
      }
    };
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, [activeRange, showToast, formulaText, formulaFocus]);

  /* 应用界面偏好：图标尺寸 / 主题 */
  useEffect(() => {
    const size = ICON_SIZES.find((x) => x.key === uiPrefs.iconSize) ?? ICON_SIZES[1];
    document.documentElement.style.setProperty("--icon-size", `${size.icon}px`);
    document.documentElement.style.setProperty("--btn-size", `${size.btn}px`);
    document.documentElement.dataset.theme = uiPrefs.theme;
  }, [uiPrefs.iconSize, uiPrefs.theme]);

  useEffect(() => { hoverCloseDelay = HOVER_DELAYS[uiPrefs.hoverSpeed]; }, [uiPrefs.hoverSpeed]);

  /* 深色主题同步 Univer 画布；其他主题保持默认画布 */
  useEffect(() => {
    try {
      const api = getAPI() as any;
      api.setTheme?.(uiPrefs.theme === "dark" ? darkBlueTheme : defaultTheme);
      applyCanvasTextTone(uiPrefs.theme === "dark");
    } catch { /* Univer 尚未初始化 */ }
  }, [uiPrefs.theme]);

  /* 选区求和（自动 元/万元/亿元，2 位小数 + 千分位） */
  useEffect(() => {
    const calc = () => {
      try {
        const r = activeRange();
        const ir = r?.getRange?.();
        const area = ir ? (ir.endRow - ir.startRow + 1) * (ir.endColumn - ir.startColumn + 1) : 1;
        if (area > 5000) { setSumInfo(null); return; } // 大选区不轮询求和，避免每 800ms 全量遍历
        // 公式格用 getValues 拿不到结果，改用显示值（与界面/Excel 一致）
        let vals: any = [];
        try { vals = r?.getDisplayValues?.() ?? []; } catch { vals = []; }
        if (!Array.isArray(vals) || !vals.length) { vals = r?.getValues?.() ?? []; }
        let sum = 0, count = 0;
        for (const row of vals) for (const cell of row) {
          const v = cell && typeof cell === "object" ? (cell.v ?? cell.text ?? cell) : cell;
          let n: number | null = null;
          if (typeof v === "number") n = v;
          else if (typeof v === "string") {
            const pct = /%\s*$/.test(v.trim());
            const t = v.trim().replace(/[,\s¥￥$€£]/g, "").replace(/%$/, "");
            if (t !== "" && !isNaN(Number(t))) n = Number(t) / (pct ? 100 : 1);
          }
          if (n !== null && isFinite(n)) { sum += n; count++; }
        }
        setSumInfo((prev) => {
          if (count < 2) return null; // 单格不显示求和
          return prev && prev.sum === sum && prev.count === count ? prev : { sum, count };
        });
      } catch { setSumInfo(null); }
    };
    calc();
    const t = setInterval(calc, 800);
    return () => clearInterval(t);
  }, [activeRange, activeKey]);

  /* 撤销/重做按钮：订阅引擎 UndoRedoService.undoRedoStatus$（push/pop/切换焦点都会推新值），
     不轮询；Univer 初始化前拿不到服务，600ms 重试直到订阅成功。 */
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let sub: { unsubscribe: () => void } | null = null;
    const trySub = () => {
      if (stopped || sub) return;
      try {
        const svc = (getAPI() as any)?._injector?.get?.(IUndoRedoService);
        if (svc?.undoRedoStatus$?.subscribe) {
          sub = svc.undoRedoStatus$.subscribe((s: any) => {
            const undos = Math.max(0, Number(s?.undos ?? 0));
            const redos = Math.max(0, Number(s?.redos ?? 0));
            setUndoRedoCount((prev) => (prev.undos === undos && prev.redos === redos ? prev : { undos, redos }));
          });
          return;
        }
      } catch { /* Univer 尚未初始化 */ }
      timer = window.setTimeout(trySub, 600);
    };
    trySub();
    return () => { stopped = true; window.clearTimeout(timer); sub?.unsubscribe?.(); };
  }, []);

  /* 滚动停止后强制重绘，清掉 Univer 画布残留的横线/竖线 */
  useEffect(() => {
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => forceUniverRepaint(getAPI() as any), 140);
    };
    const onKey = (e: KeyboardEvent) => {
      if (["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "].includes(e.key)) schedule();
    };
    window.addEventListener("wheel", schedule, { passive: true, capture: true });
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("wheel", schedule, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  /* 切换配置标签时左栏回到顶部，避免沿用上一种布局的滚动位置 */
  useEffect(() => {
    const el = document.querySelector(".chart-scroll-body");
    if (el) el.scrollTop = 0;
  }, [chartTab, showChart]);

  /* 图标按钮 title 同步为 aria-label，改善读屏可达性（仅挂载时补一次） */
  useEffect(() => {
    document.querySelectorAll<HTMLElement>("button[title]").forEach((b) => {
      if (!b.getAttribute("aria-label") && b.title) b.setAttribute("aria-label", b.title);
    });
  }, []);

  /* 离开提醒 */
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (dirtyRef.current) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, []);

  /* 快捷键 */
  const onNewRef = useRef<() => void>(() => {});
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") { e.preventDefault(); doSave(); }
      if ((e.metaKey || e.ctrlKey) && e.key === "o") { e.preventDefault(); onOpenRef.current?.(); }
      if ((e.metaKey || e.ctrlKey) && (e.key === "n" || e.key === "N")) { e.preventDefault(); onNewRef.current?.(); }
      if ((e.metaKey || e.ctrlKey) && (e.key === "f" || e.key === "F")) {
        // 拦掉浏览器自带的查找，打开应用内查找
        e.preventDefault();
        setSearchActive(false);
        setShowSearch(true);
      }
      if ((e.metaKey || e.ctrlKey) && (e.key === "j" || e.key === "J")) {
        // 打开智能侧栏（不进入语音模式）
        e.preventDefault();
        setShowVoice(false);
        logFeature(showAgent ? "ai.close" : "ai.open");
        setShowAgent((v) => !v);
        setShowMeta(false);
      }
      if (e.key === "Escape" && painterOn) { setPainterOn(false); painterRef.current = null; showToast("已取消格式刷"); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [doSave, painterOn, showAgent]);

  useEffect(() => {
    document.title = `${dirty ? "● " : ""}${docs.find((d) => d.key === activeKey)?.name ?? ""} · 简表 SheetX`;
  }, [docs, activeKey, dirty]);

  const beginOpening = async (title: string) => {
    setOpening({ title });
    // 先让 spinner 完成一帧绘制，再进入同步较重的解析
    await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 30)));
  };

  const onOpen = async () => {
    logEvent({ type: "file.open", actor: "user", action: "打开" });
    await beginOpening("正在打开文件…");
    try {
      const r = await openFile();
      if (!r) return;
      if (handleLargeOpen(r)) return;
      await addDoc(r.snapshot, r.name, r.ref);
      // 无论是否拿到可写句柄都记录最近打开（input 兜底打开的也能在列表里看到）
      await addRecent(r.name, r.ref);
      refreshRecents();
      if (!canWriteBack || (!r.ref.path && !r.ref.handle)) {
        showToast("已打开（该方式无写回权限，首次保存请选择位置）");
      }
    } catch (e: any) {
      if (e?.name !== "AbortError") showToast("打开失败：" + (e?.message ?? e));
    } finally {
      setOpening(null);
    }
  };
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  /* 拖拽打开 */
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault();
      setDragOver(true);
    };
    const onDragLeave = (e: DragEvent) => { if (!e.relatedTarget) setDragOver(false); };
    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const files = e.dataTransfer?.files;
      if (!files?.length) return;
      await beginOpening("正在读取拖入的文件…");
      try {
        const list = await openDroppedFilesAll(files);
        if (!list.length) { showToast("只支持 .xlsx / .csv 文件"); return; }
        let opened = 0;
        for (const r of list) {
          if (r.error) { showToast(`打开失败：${r.name}：${r.error}`); continue; }
          // 拖入的文件没有路径/句柄：用 File 的大小和修改时间给页面归属一个身份，重开同一文件才能找回页面
          if (!r.ref.stamp) {
            const f = Array.from(files).find((x) => x.name === r.name);
            if (f) r.ref.stamp = { mtime: f.lastModified, size: f.size };
          }
          await addDoc(r.snapshot, r.name, r.ref);
          await addRecent(r.name, r.ref);
          opened += 1;
        }
        refreshRecents();
        if (list.length === 1 && opened === 1) showToast(`已打开 ${list[0].name}（首次保存需选择位置）`);
        else if (opened > 0) showToast(`已打开 ${opened} 个文件（首次保存需选择位置）`);
      } catch (e: any) {
        showToast("打开失败：" + (e?.message ?? e));
      } finally {
        setOpening(null);
      }
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [addDoc, showToast, refreshRecents]);

  const onRecent = async (entry: RecentEntry) => {
    closePop();
    const r = await openRecent(entry);
    if (r) {
      if (handleLargeOpen(r)) return;
      await addDoc(r.snapshot, r.name, r.ref);
      await addRecent(r.name, r.ref);
      refreshRecents();
    } else {
      showToast("无法直接访问该文件，请重新选择（浏览器未保留授权）");
      await onOpen();
    }
  };

  const onSaveAs = async () => {
    logEvent({ type: "file.saveAs", actor: "user", action: "另存为" });
    const key = activeKeyRef.current;
    const doc = docsRef.current.find((d) => d.key === key);
    if (!doc || saveLocksRef.current.has(key)) return;
    if (doc.sparse) { showToast("稀疏模式暂不支持另存为，请用 ⌘S 写回原文件"); return; }
    const oldIdentity = docIdentityRef.current.get(key) ?? null;
    saveLocksRef.current.add(key);
    try {
      const snap = await getSnapshot();
      if (!snap) { showToast("另存为失败：无法读取当前工作簿"); return; }
      const preservePivot = !!doc.pivotRaw && !doc.dirty && pivotCountOf(doc) > 0;
      if (!confirmPivotLoss(doc, false, preservePivot)) return;
      const { __pivotRaw: _ignoredPivotRaw, ...snapWithoutPivot } = snap;
      const snapForSave = preservePivot ? { ...snapWithoutPivot, __pivotRaw: doc.pivotRaw } : snapWithoutPivot;
      const r = await saveAsNew(snapForSave, doc.name);
      if (r?.kind === "saved") {
        patchDoc(key, preservePivot
          ? { name: r.name, ref: r.ref, dirty: false, snapshot: snapForSave }
          : { name: r.name, ref: r.ref, dirty: false, pivotCount: 0, pivotSheets: [], pivotRaw: undefined });
        // 文件换成了另一个：页面要跟着走到新文件的身份上，否则以后打开另存为的文件找不到页面
        void indexPagesForSavedFile(key, snap, oldIdentity);
        if (key === activeKeyRef.current) {
          if (!preservePivot) setPivotNotice(null);
          nameRef.current = r.name;
          dirtyRef.current = false; setDirty(false); setStatus("已另存为");
        }
        await addRecent(r.name, r.ref); refreshRecents();
        clearBackup().catch(() => {});
      } else if (r?.kind === "downloaded") {
        setStatus("已下载");
        showToast(`已下载 ${r.name}（浏览器不支持选择位置，去下载列表找）`);
      }
    } catch (e: any) {
      showToast("另存为失败：" + (e?.message ?? e));
    } finally {
      saveLocksRef.current.delete(key);
    }
  };

  /* 导出 CSV：先 getSnapshot 把当前内容收进快照（编辑中的也一样），再按当前工作表摘取导出 */
  const onExportCsv = async () => {
    logEvent({ type: "file.exportCsv", actor: "user", action: "导出 CSV" });
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      const sheetName = String(sheet?.getSheetName?.() ?? "");
      const snap = await getSnapshot();
      if (!snap) { showToast("导出失败：无法读取当前工作簿"); return; }
      const sheetCount = snapshotSheetCount(snap);
      const csv = sheetToCsv(snap, sheetName || undefined);
      const base = (docsRef.current.find((d) => d.key === activeKeyRef.current)?.name ?? "工作表").replace(/\.(csv|xlsx)$/i, "");
      const suggested = sheetCount > 1 ? `${base}-${sheetName || "当前表"}.csv` : `${base}.csv`;
      const r = await exportCsvFile(csv, suggested);
      if (!r) return; // 用户取消
      const done = r.kind === "saved" ? `已导出 ${r.name}` : `已下载 ${r.name}（去下载列表找）`;
      showToast(sheetCount > 1 ? `多表工作簿只导出了当前表「${sheetName}」·${done}` : done);
    } catch (e: any) {
      showToast("导出 CSV 失败：" + (e?.message ?? e));
    }
  };

  /* 底栏 Σ：把选区求和写成 =SUM 公式（位置推断见 files.autoSumTargets），一步撤销 */
  const autoSumFromSelection = useCallback(() => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      const ir = activeRange()?.getRange?.();
      if (!sheet || !ir) { showToast("先选中要求和的区域"); return; }
      const occupied = (row: number, col: number) => {
        try {
          const v = sheet.getRange(row, col)?.getValue?.();
          return v !== null && v !== undefined && v !== "";
        } catch { return true; }
      };
      const targets = autoSumTargets(ir, occupied);
      if (!targets || !targets.length) { showToast("选区周围没有空位放求和公式，未写入"); return; }
      runUndoGrouped(() => {
        for (const t of targets) sheet.getRange(t.row, t.col)?.setFormula?.(t.formula);
      });
      dirtyRef.current = true; setDirty(true); setStatus("未保存");
      showToast(targets.length > 1 ? `已写入 ${targets.length} 个求和公式（⌘Z 可撤销）` : "已写入求和公式（⌘Z 可撤销）");
    } catch (e: any) {
      showToast("自动求和失败：" + (e?.message ?? e));
    }
  }, [activeRange, showToast]);

  /* ---------- 行高 / 列宽对话框（走 resize 任务的同一条实现，见 runTask 的 "resize"） ---------- */

  /** 从当前选区推断行/列模式、区间文本和当前尺寸。
   *  target 省略时按选区形态自动判断：整列选中 → 列模式，其余 → 行模式；对话框里切 行/列 时传入显式值。 */
  const sizeDialogFor = useCallback((target?: "row" | "col"): { target: "row" | "col"; value: number; range: string } | null => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      const ir = activeRange()?.getRange?.();
      if (!sheet || !ir) return null;
      const maxRows = Number(sheet.getMaxRows?.() ?? 0);
      const maxCols = Number(sheet.getMaxColumns?.() ?? 0);
      // 整行选中（列向铺满）→ 行模式；整列选中（行向铺满）→ 列模式；普通区域默认行模式，对话框里可切
      const fullRows = ir.startColumn === 0 && ir.endColumn >= maxCols - 1;
      const fullCols = ir.startRow === 0 && ir.endRow >= maxRows - 1;
      const mode: "row" | "col" = target ?? (fullCols && !fullRows ? "col" : "row");
      const t = mode === "row"
        ? { value: Math.round(Number(sheet.getRowHeight?.(ir.startRow) ?? 24)), range: `${ir.startRow + 1}:${ir.endRow + 1}` }
        : { value: Math.round(Number(sheet.getColumnWidth?.(ir.startColumn) ?? 88)), range: `${colLetter(ir.startColumn)}:${colLetter(ir.endColumn)}` };
      return { target: mode, value: t.value, range: t.range };
    } catch { return null; }
  }, [activeRange]);

  const openSizeDialog = useCallback(() => {
    const dlg = sizeDialogFor();
    if (!dlg) { showToast("先选中要调整的行或列"); return; }
    setSizeDlg(dlg);
  }, [sizeDialogFor, showToast]);

  const applySizeDialog = async () => {
    if (!sizeDlg) return;
    const { target, value, range } = sizeDlg;
    if (!Number.isFinite(value) || value <= 0) { showToast("请输入正数（像素）"); return; }
    const min = target === "row" ? 10 : 20;
    const max = target === "row" ? 400 : 800;
    const clamped = Math.max(min, Math.min(max, Math.round(value)));
    try {
      if (!runTaskRef.current) { showToast("应用尚未就绪，请稍后再试"); return; }
      await runTaskRef.current("resize", { target, range, size: clamped });
      showToast(`${target === "row" ? "行高" : "列宽"}已设为 ${clamped} 像素（${range}）`);
      setSizeDlg(null);
    } catch (e: any) {
      showToast("设置失败：" + (e?.message ?? e));
    }
  };

  /* ---------- 命令层：UI 与 AI 共用的操作入口（AI能力设计.md §8） ---------- */
  const cmdCtxRef = useRef<CommandCtx | null>(null);
  cmdCtxRef.current = {
    getAPI: () => getAPI() as any,
    activeRange,
    markDirty: () => { dirtyRef.current = true; setDirty(true); setStatus("未保存"); },
    toast: showToast,
  };
  const cmdFxRef = useRef({ beautifyHeader, textToNumbers, sortSelection, buildSummary, doSave, onSaveAs });
  cmdFxRef.current = { beautifyHeader, textToNumbers, sortSelection, buildSummary, doSave, onSaveAs };
  const cmdCtx = () => cmdCtxRef.current as CommandCtx;

  useEffect(() => {
    const ctx = () => cmdCtx();
    const metaCtx = () => {
      invalidateMeta();
      return getMeta();
    };

    registerCommand({
      id: "range.select", title: "选中区域", category: "range", risk: "read",
      params: { sheet: { type: "string", description: "工作表名，省略=活动表" }, range: { type: "string", description: "A1 区域", required: true } },
      run: (p) => {
        const t = resolveTarget(p, ctx());
        const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1);
        t.sheet.setActiveRange?.(r);
        return { ok: true, message: `已选中 ${t.sheetMeta?.name ?? ""}!${targetA1(t)}` };
      },
    });

    registerCommand({
      id: "range.expandToData", title: "扩展到数据区域", category: "range", risk: "read",
      run: () => {
        const t = resolveTarget({ useSelection: false }, ctx());
        const dr = t.sheet.getDataRange?.();
        if (!dr) throw new Error("当前工作表没有数据");
        t.sheet.setActiveRange?.(dr);
        const ir = dr.getRange?.();
        return { ok: true, message: `已扩展到 ${colLetter(ir.startColumn)}${ir.startRow + 1}:${colLetter(ir.endColumn)}${ir.endRow + 1}` };
      },
    });

    registerCommand({
      id: "range.write", title: "写入区域", category: "range", risk: "write",
      params: {
        sheet: { type: "string", description: "工作表名" },
        startRow: { type: "number", description: "0 基起始行", required: true },
        startCol: { type: "number", description: "0 基起始列", required: true },
        values: { type: "array", description: "二维数组", required: true },
      },
      preview: (p, c) => {
        const t = resolveTarget({ sheet: p.sheet, range: `${colLetter(Number(p.startCol ?? 0))}${Number(p.startRow ?? 0) + 1}` }, c);
        const rows = Array.isArray(p.values) ? p.values.length : 0;
        const cols = rows ? (p.values[0]?.length ?? 0) : 0;
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: `写入 ${rows}×${cols} 数据`, affectedCells: rows * cols };
      },
      run: (p) => {
        const t = resolveTarget({ sheet: p.sheet, range: `${colLetter(Number(p.startCol ?? 0))}${Number(p.startRow ?? 0) + 1}` }, ctx());
        const values = Array.isArray(p.values) ? p.values : [];
        if (!values.length || !values[0]?.length) throw new Error("values 为空");
        if (values.length * values[0].length > 20000) throw new Error("写入区域过大（最多 20000 格）");
        t.sheet.getRange(t.bounds.r1, t.bounds.c1, values.length, values[0].length).setValues(values);
        ctx().markDirty(); metaCtx();
        return { ok: true, message: `已写入 ${values.length}×${values[0].length}` };
      },
    });

    registerCommand({
      id: "range.clear", title: "清空区域内容", category: "range", risk: "destructive",
      params: { sheet: { type: "string", description: "工作表名" }, range: { type: "string", description: "A1 区域，省略=当前选区" } },
      preview: (p, c) => {
        const t = resolveTarget(p, c);
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: `清空 ${targetA1(t)} 的内容（保留格式）`, affectedCells: targetCells(t) };
      },
      run: (p) => {
        const t = resolveTarget(p, ctx());
        const rows = t.bounds.r2 - t.bounds.r1 + 1;
        const cols = t.bounds.c2 - t.bounds.c1 + 1;
        t.sheet.getRange(t.bounds.r1, t.bounds.c1, rows, cols).setValues(Array.from({ length: rows }, () => Array(cols).fill(null)));
        ctx().markDirty(); metaCtx();
        return { ok: true, message: `已清空 ${targetA1(t)}` };
      },
    });

    registerCommand({
      id: "format.set", title: "设置格式", category: "format", risk: "write",
      params: {
        sheet: { type: "string", description: "工作表名" },
        range: { type: "string", description: "A1 区域，省略=当前选区" },
        style: { type: "object", description: "bold/italic/underline/fontSize/color/bg/align/valign/wrap" },
      },
      preview: (p, c) => {
        const wbPv = c.getAPI()?.getActiveWorkbook?.();
        const shPv = p.sheet ? wbPv?.getSheetByName?.(String(p.sheet)) : wbPv?.getActiveSheet?.();
        const t = resolveTarget({ ...p, range: p.range ? expandWholeRange(String(p.range), shPv) : p.range }, c);
        const names = Object.keys(p.style ?? {}).join("、");
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: `设置 ${targetA1(t)}：${names}`, affectedCells: targetCells(t) };
      },
      run: (p) => {
        const wbFmt = ctx().getAPI()?.getActiveWorkbook?.();
        const shFmt = p.sheet ? wbFmt?.getSheetByName?.(String(p.sheet)) : wbFmt?.getActiveSheet?.();
        const t = resolveTarget({ ...p, range: p.range ? expandWholeRange(String(p.range), shFmt) : p.range }, ctx());
        const rows = t.bounds.r2 - t.bounds.r1 + 1;
        const cols = t.bounds.c2 - t.bounds.c1 + 1;
        const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, rows, cols);
        const s = p.style ?? {};
        if (typeof s.bold === "boolean") r.setFontWeight?.(s.bold ? "bold" : "normal");
        if (typeof s.italic === "boolean") r.setFontStyle?.(s.italic ? "italic" : "normal");
        if (typeof s.underline === "boolean") r.setFontLine?.(s.underline ? "underline" : "none");
        if (s.fontSize) r.setFontSize?.(Number(s.fontSize));
        if (s.color) r.setFontColor?.(requireColor(s.color, "color"));
        if (s.bg) r.setBackgroundColor?.(requireColor(s.bg, "bg"));
        if (s.align) r.setHorizontalAlignment?.(String(s.align));
        if (s.valign) r.setVerticalAlignment?.(String(s.valign));
        if (typeof s.wrap === "boolean") r.setWrap?.(s.wrap);
        ctx().markDirty(); metaCtx();
        return { ok: true, message: `已设置 ${targetA1(t)}` };
      },
    });

    registerCommand({
      id: "format.merge", title: "合并/拆分单元格", category: "format", risk: "write",
      params: { sheet: { type: "string", description: "工作表名" }, range: { type: "string", description: "A1 区域" }, merge: { type: "boolean", description: "true 合并，false 拆分；省略=切换" } },
      preview: (p, c) => {
        const t = resolveTarget(p, c);
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: `${p.merge === false ? "拆分" : "合并"} ${targetA1(t)}`, affectedCells: targetCells(t) };
      },
      run: (p) => {
        const t = resolveTarget(p, ctx());
        const api = ctx().getAPI() as any;
        const ir = { startRow: t.bounds.r1, startColumn: t.bounds.c1, endRow: t.bounds.r2, endColumn: t.bounds.c2 };
        const merged = t.sheet.getCellMergeData?.(t.bounds.r1, t.bounds.c1);
        const wantMerge = typeof p.merge === "boolean" ? p.merge : !merged;
        if (wantMerge) {
          if (merged) throw new Error("该区域已合并");
          const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1);
          r.merge?.({ isForceMerge: true });
        } else {
          api.executeCommand("sheet.command.remove-worksheet-merge", { unitId: api.getActiveWorkbook().getId(), subUnitId: t.sheet.getSheetId(), ranges: [ir] });
        }
        ctx().markDirty(); metaCtx();
        return { ok: true, message: wantMerge ? "已合并" : "已拆分" };
      },
    });

    registerCommand({
      id: "format.beautifyHeader", title: "一键美化表头", category: "format", risk: "write",
      params: { sheet: { type: "string", description: "工作表名" } },
      preview: (p, c) => {
        const t = resolveTarget({ sheet: p.sheet }, c);
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: "表头深色白字加粗 + 冻结首行（可再次点击还原）", affectedCells: targetCells(t) };
      },
      run: (p) => {
        if (p.sheet) {
          const t = resolveTarget({ sheet: p.sheet }, ctx());
          t.sheet.setActiveRange?.(t.sheet.getRange(t.bounds.r1, t.bounds.c1, 1, t.bounds.c2 - t.bounds.c1 + 1));
        }
        cmdFxRef.current.beautifyHeader();
        metaCtx();
        return { ok: true, message: "已美化表头" };
      },
    });

    registerCommand({
      id: "data.sort", title: "排序", category: "data", risk: "write",
      params: { sheet: { type: "string", description: "工作表名" }, range: { type: "string", description: "A1 区域，省略=当前选区" }, direction: { type: "string", description: "asc / desc", required: true, enum: ["asc", "desc"] } },
      preview: (p, c) => {
        const t = resolveTarget(p, c);
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: `按首列${p.direction === "desc" ? "降序" : "升序"}排列`, affectedCells: targetCells(t) };
      },
      run: async (p) => {
        const t = resolveTarget(p, ctx());
        const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1);
        t.sheet.setActiveRange?.(r);
        const res = await cmdFxRef.current.sortSelection(p.direction === "desc" ? "desc" : "asc");
        if (res.sorted) { ctx().markDirty(); metaCtx(); }
        return { ok: !!res.sorted, message: res.message ?? (res.sorted ? `已排序 ${res.rows} 行` : "未排序"), data: res };
      },
    });

    registerCommand({
      id: "data.text2num", title: "文本转数值", category: "data", risk: "write",
      run: () => {
        const { changed } = runUndoGrouped(() => cmdFxRef.current.textToNumbers());
        if (changed > 0) { ctx().markDirty(); metaCtx(); }
        return { ok: changed > 0, message: changed > 0 ? `已转换 ${changed} 个文本为数值` : "没有可转换的文本数字" };
      },
    });

    registerCommand({
      id: "sheet.activate", title: "切换工作表", category: "sheet", risk: "read",
      params: { name: { type: "string", description: "工作表名", required: true } },
      run: (p) => {
        const wb = ctx().getAPI().getActiveWorkbook?.();
        if (!wb) throw new Error("没有打开的工作簿");
        const hit = resolveSheet(getMeta(), String(p.name ?? ""));
        if (!hit.value) {
          if (hit.candidates.length) throw new Error(`工作表「${p.name}」不唯一：${hit.candidates.map((c) => c.name).join("、")}`);
          throw new Error(`找不到工作表「${p.name}」`);
        }
        const sh = wb.getSheetByName?.(hit.value.name);
        if (!sh) throw new Error("工作表不存在");
        wb.setActiveSheet?.(sh);
        invalidateMeta();
        return { ok: true, message: `已切换到「${hit.value.name}」` };
      },
    });

    registerCommand({
      id: "sheet.create", title: "新建工作表", category: "sheet", risk: "write",
      params: { name: { type: "string", description: "工作表名", required: true }, rows: { type: "number", description: "行数" }, cols: { type: "number", description: "列数" } },
      run: (p) => {
        const wb = ctx().getAPI().getActiveWorkbook?.();
        if (!wb) throw new Error("没有打开的工作簿");
        const name = validateSheetName(p.name, (wb.getSheets?.() ?? []).map((s: any) => String(s.getSheetName?.() ?? "")));
        const sh = wb.create(name, Math.max(20, Number(p.rows ?? 200)), Math.max(2, Number(p.cols ?? 26)));
        wb.setActiveSheet?.(sh);
        ctx().markDirty(); metaCtx();
        return { ok: true, message: `已新建「${name}」` };
      },
    });

    registerCommand({
      id: "sheet.delete", title: "删除工作表", category: "sheet", risk: "irreversible",
      params: { name: { type: "string", description: "工作表名", required: true } },
      preview: (p, c) => {
        const t = resolveTarget({ sheet: p.name }, c);
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: `删除工作表「${t.sheetMeta?.name}」（不可撤销）`, affectedCells: targetCells(t) };
      },
      run: (p) => {
        const wb = ctx().getAPI().getActiveWorkbook?.();
        if (!wb) throw new Error("没有打开的工作簿");
        const hit = resolveSheet(getMeta(), String(p.name ?? ""));
        if (!hit.value) throw new Error(`找不到工作表「${p.name}」`);
        const sheets = wb.getSheets?.() ?? [];
        if (sheets.length <= 1) throw new Error("至少保留一个工作表");
        const sh = wb.getSheetByName?.(hit.value.name);
        if (!sh || typeof wb.deleteSheet !== "function") throw new Error("当前版本不支持删除工作表");
        wb.deleteSheet(sh);
        ctx().markDirty(); metaCtx();
        return { ok: true, message: `已删除「${hit.value.name}」` };
      },
    });

    registerCommand({
      id: "summary.create", title: "生成汇总表", category: "summary", risk: "write",
      params: {
        sheet: { type: "string", description: "源工作表名" },
        range: { type: "string", description: "源数据区域（含表头），省略=当前选区" },
        rowFields: { type: "array", description: "行字段（列名或字母）", required: true },
        colFields: { type: "array", description: "列字段（可选）" },
        values: { type: "array", description: "[{field, agg}]，field 为列名/字母", required: true },
        unit: { type: "string", description: "元/万元/亿元" },
        decimals: { type: "number", description: "小数位" },
      },
      preview: (p, c) => {
        const t = resolveTarget(p, c);
        return { sheetName: t.sheetMeta?.name, ranges: [targetA1(t)], summary: `按 ${(p.rowFields ?? []).join("、")} 汇总，值 ${(p.values ?? []).map((v: any) => v.field).join("、")}`, affectedCells: targetCells(t) };
      },
      run: (p) => {
        const t = resolveTarget(p, ctx());
        t.sheet.setActiveRange?.(t.sheet.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1));
        const baseCol = t.bounds.c1;
        const sheetMeta = t.sheetMeta;
        const toRel = (ref: any): number => {
          if (typeof ref === "number") return ref;
          const abs = resolveColumnIndex(sheetMeta, String(ref));
          return abs - baseCol;
        };
        const rowFields = (Array.isArray(p.rowFields) ? p.rowFields : []).map(toRel);
        const colFields = (Array.isArray(p.colFields) ? p.colFields : []).map(toRel);
        const values = (Array.isArray(p.values) ? p.values : []).map((v: any) => ({ field: toRel(v.field), agg: String(v.agg ?? "sum") }));
        if (!rowFields.length) throw new Error("至少需要一个行字段");
        if (!values.length) throw new Error("至少需要一个值字段");
        const result = cmdFxRef.current.buildSummary({
          rowFields,
          colFields,
          values,
          unit: p.unit === "万元" ? "wan" : p.unit === "亿元" ? "yi" : "yuan",
          decimals: Number.isFinite(Number(p.decimals)) ? Number(p.decimals) : 2,
          split: !!p.split,
        });
        ctx().markDirty(); metaCtx();
        return { ok: true, message: `已生成「${result.sheetName}」`, data: result };
      },
    });

    registerCommand({
      id: "file.save", title: "保存", category: "file", risk: "irreversible",
      run: async () => {
        await cmdFxRef.current.doSave();
        return { ok: true, message: "已保存" };
      },
    });

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runAgentTool = async (name: string, args: any): Promise<any> => {
    const api = getAPI() as any;
    const wb = api.getActiveWorkbook?.();
    if (!wb) throw new Error("没有打开的工作簿");
    const sheetByName = (n?: string) => n ? wb.getSheetByName?.(n) : wb.getActiveSheet?.();
    const raw = (c: any) => c && typeof c === "object" ? (c.v ?? null) : (c ?? null);
    const mark = () => { pagesOnlyDirtyRef.current.delete(activeKeyRef.current); dirtyRef.current = true; setDirty(true); setStatus("未保存"); };
    const cctx = () => cmdCtxRef.current as CommandCtx;
    // 整列/整行写法（C:C、A:B、3:5）先展开到已用区域内，再交给区域解析
    if (args && typeof args === "object") {
      const targetSheet = sheetByName(args.sheet);
      if (targetSheet) {
        if (typeof args.range === "string") args = { ...args, range: expandWholeRange(args.range, targetSheet) };
        if (typeof args.source === "string") args = { ...args, source: expandWholeRange(args.source, targetSheet) };
        if (typeof args.target === "string") args = { ...args, target: expandWholeRange(args.target, targetSheet) };
      }
    }
    // 旧工具名 → 新域工具（保持兼容，模型只看到新工具）
    const a1Of = (a: any) => {
      const r0 = Number(a.startRow ?? 0), c0 = Number(a.startCol ?? 0);
      const rows = Math.max(1, Number(a.rows ?? 1)), cols = Math.max(1, Number(a.cols ?? 1));
      return `${colLetter(c0)}${r0 + 1}:${colLetter(c0 + cols - 1)}${r0 + rows}`;
    };
    if (name === "format_range") {
      name = "format_op";
      args = {
        action: "style", sheet: args.sheet, range: a1Of(args),
        style: { bold: args.bold, fontSize: args.fontSize, color: args.color, bg: args.bg, align: args.align },
      };
    } else if (name === "write_range") {
      name = "range_op";
      args = { action: "write", sheet: args.sheet, startRow: args.startRow, startCol: args.startCol, values: args.values };
    } else if (name === "clear_range") {
      name = "range_op";
      args = { action: "clear", sheet: args.sheet, range: a1Of(args) };
    } else if (name === "sort_range") {
      name = "data_op";
      args = { action: "sort", sheet: args.sheet, range: a1Of(args), direction: args.direction };
    } else if (name === "create_summary") {
      name = "summary_op";
      args = { action: "create", ...args };
    } else if (name === "create_sheet") {
      name = "sheet_op";
      args = { action: "create", name: args.name, rows: args.rows, cols: args.cols };
    } else if (name === "switch_sheet") {
      name = "sheet_op";
      args = { action: "activate", name: args.name };
    } else if (name === "delete_sheet") {
      name = "sheet_op";
      args = { action: "delete", name: args.name };
    } else if (name === "rename_sheet") {
      name = "sheet_op";
      args = { action: "rename", from: args.from, to: args.to };
    } else if (name === "freeze_op") {
      name = "view_op";
      args = { action: "freeze", sheet: args.sheet, rows: args.rows, cols: args.cols, mode: args.mode };
    } else if (name === "resize") {
      name = "view_op";
      args = { action: "resize", ...args };
    } else if (name === "switch_workbook") {
      name = "workbook_op";
      args = { action: "switch", name: args.name };
    } else if (name === "save") {
      name = "file_op";
      args = { action: "save" };
    } else if (name === "filter_op") {
      name = "data_op";
      args = { ...args, action: `filter-${String(args.action ?? "on")}` };
    } else if (name === "list_formulas") {
      name = "formula_op";
      args = { action: "list", query: args.query, limit: args.limit };
    } else if (name === "evaluate_formula") {
      name = "formula_op";
      args = { action: "evaluate", formula: args.formula, sheet: args.sheet };
    }
    if (name === "sheet_op") {
      const action = String(args.action ?? "");
      const sheetNames = () => (wb.getSheets?.() ?? []).map((s: any) => String(s.getSheetName?.() ?? ""));
      if (action === "create") {
        const nm = validateSheetName(args.name, sheetNames());
        const sh = wb.create(nm, Math.max(20, Number(args.rows ?? 200)), Math.max(2, Number(args.cols ?? 26)));
        wb.setActiveSheet?.(sh); mark(); invalidateMeta();
        return { created: nm };
      }
      if (action === "delete") {
        const hit = resolveSheet(getMeta(), String(args.name ?? ""));
        if (!hit.value) throw new Error(`找不到工作表「${args.name}」`);
        if ((wb.getSheets?.() ?? []).length <= 1) throw new Error("至少保留一个工作表");
        const sh = wb.getSheetByName?.(hit.value.name);
        if (!sh || typeof wb.deleteSheet !== "function") throw new Error("当前版本不支持删除工作表");
        wb.deleteSheet(sh); mark(); invalidateMeta();
        return { deleted: hit.value.name };
      }
      if (action === "rename") {
        const from = String(args.from ?? "").trim();
        if (!from) throw new Error("需要 from 和 to");
        const sh = wb.getSheetByName?.(from);
        if (!sh) throw new Error(`找不到工作表「${from}」`);
        const to = validateSheetName(args.to, sheetNames(), from);
        try { (sh as any).setSheetName?.(to); } catch { /* ignore */ }
        if (!wb.getSheetByName?.(to)) { try { (sh as any).setName?.(to); } catch { /* ignore */ } }
        if (!wb.getSheetByName?.(to)) throw new Error("当前版本不支持重命名工作表");
        mark(); invalidateMeta();
        return { renamed: to, former: from };
      }
      if (action === "activate") {
        const hit = resolveSheet(getMeta(), String(args.name ?? ""));
        if (!hit.value) throw new Error(`找不到工作表「${args.name}」`);
        const sh = wb.getSheetByName?.(hit.value.name);
        if (!sh) throw new Error("工作表不存在");
        wb.setActiveSheet?.(sh); invalidateMeta();
        return { active: hit.value.name };
      }
      if (action === "hide" || action === "show") {
        const nm = String(args.name ?? "").trim();
        const sh = wb.getSheetByName?.(nm);
        if (!sh) throw new Error(`找不到工作表「${nm}」`);
        await api.executeCommand("sheet.mutation.set-worksheet-hidden", {
          unitId: wb.getId?.(), subUnitId: sh.getSheetId?.(), hidden: action === "hide" ? 1 : 0,
        });
        mark(); invalidateMeta();
        return { [action]: nm };
      }
      throw new Error(`暂不支持工作表操作：${action}`);
    }
    if (name === "workbook_op") {
      const action = String(args.action ?? "");
      if (action === "switch") {
        const target = String(args.name ?? "").trim();
        if (!target) throw new Error("请提供工作簿名");
        const norm = (x: string) => x.replace(/\.(xlsx|xls|csv)$/i, "").replace(/\s+/g, "").toLowerCase();
        const list = docsRef.current;
        const hit = list.find((d) => d.name === target)
          ?? list.find((d) => norm(d.name) === norm(target))
          ?? list.find((d) => norm(d.name).includes(norm(target)));
        if (!hit) throw new Error(`没有打开的工作簿「${target}」，当前：${list.map((d) => d.name).join("、")}`);
        if (hit.key !== activeKeyRef.current) await switchDoc(hit.key);
        return { switched: hit.name };
      }
      if (action === "new") {
        onNewRef.current?.();
        return { created: true };
      }
      if (action === "close") {
        const key = activeKeyRef.current;
        const nm = docsRef.current.find((d) => d.key === key)?.name ?? "";
        await closeDoc(key);
        return { closed: nm };
      }
      throw new Error(`暂不支持工作簿操作：${action}`);
    }
    if (name === "range_op") {
      const action = String(args.action ?? "");
      if (/^(insert|delete|hide|show)-(rows|cols)$/.test(action)) {
        const sh0 = sheetByName(args.sheet);
        if (!sh0) throw new Error("工作表不存在");
        const isRows = action.includes("rows");
        const rg0 = args.range ? parseA1Range(String(args.range)) : null;
        const index = Number.isFinite(Number(args.index)) ? Math.max(0, Number(args.index)) : (rg0 ? (isRows ? rg0.row : rg0.col) : NaN);
        if (!Number.isFinite(index)) throw new Error("需要 range（如 A5:C5 / A1:C10）或 index");
        const count = Math.max(1, Math.min(2000, Number(args.count ?? (rg0 ? (isRows ? rg0.rows : rg0.cols) : 1))));
        if (action === "insert-rows") sh0.insertRows?.(index, count);
        else if (action === "delete-rows") sh0.deleteRows?.(index, count);
        else if (action === "insert-cols") sh0.insertColumns?.(index, count);
        else if (action === "delete-cols") sh0.deleteColumns?.(index, count);
        else if (action === "hide-rows") sh0.hideRows?.(index, count);
        else if (action === "show-rows") sh0.showRows?.(index, count);
        else if (action === "hide-cols") sh0.hideColumns?.(index, count);
        else sh0.showColumns?.(index, count);
        mark(); invalidateMeta();
        // 删行/删列是单条命令，一步撤销；把它标出来，工具消息上才有撤销按钮
        const undoable = action === "delete-rows" || action === "delete-cols";
        return { action, index, count, ...(undoable ? { undoable: true } : {}) };
      }
      if (action === "write") {
        const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
        const values = Array.isArray(args.values) ? args.values : [];
        if (!values.length || !values[0]?.length) throw new Error("values 为空");
        if (values.length * values[0].length > 20000) throw new Error("写入区域过大（最多 20000 格）");
        sh.getRange(Number(args.startRow ?? 0), Number(args.startCol ?? 0), values.length, values[0].length).setValues(values);
        mark(); invalidateMeta();
        return { written: values.length * values[0].length };
      }
      if (action === "clear") {
        const t = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
        const rows = t.bounds.r2 - t.bounds.r1 + 1;
        const cols = t.bounds.c2 - t.bounds.c1 + 1;
        t.sheet.getRange(t.bounds.r1, t.bounds.c1, rows, cols).setValues(Array.from({ length: rows }, () => Array(cols).fill(null)));
        mark(); invalidateMeta();
        return { cleared: targetA1(t) };
      }
      if (action === "expand") {
        const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
        const dr = sh.getDataRange?.();
        if (!dr) throw new Error("当前工作表没有数据");
        sh.setActiveRange?.(dr);
        const ir = dr.getRange?.();
        return { expanded: `${colLetter(ir.startColumn)}${ir.startRow + 1}:${colLetter(ir.endColumn)}${ir.endRow + 1}` };
      }
      throw new Error(`暂不支持区域操作：${action}（请用界面操作）`);
    }
    if (name === "format_op") {
      const action = String(args.action ?? "style");
      const t = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
      const rows = t.bounds.r2 - t.bounds.r1 + 1;
      const cols = t.bounds.c2 - t.bounds.c1 + 1;
      const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, rows, cols);
      if (action === "paint") {
        const src = args.source ?? args.range;
        const tgt = args.target;
        if (!src || !tgt) throw new Error("需要 source 和 target 区域");
        const srg = parseA1Range(String(src));
        const trg = parseA1Range(String(tgt));
        if (!srg || !trg) throw new Error("区域格式应为 A1:C3");
        const from = t.sheet.getRange(srg.row, srg.col, 1, 1);
        const cs = from.getCellStyle?.() ?? {};
        const hAlign = from.getHorizontalAlignment?.();
        const vAlign = from.getVerticalAlignment?.();
        const hex = (c: any) => (c?.rgb ? "#" + String(c.rgb).replace(/^#/, "").slice(-6) : null);
        runUndoGrouped(() => {
          for (let r = trg.row; r < trg.row + trg.rows; r++) {
            for (let c = trg.col; c < trg.col + trg.cols; c++) {
              const cell = t.sheet.getRange(r, c, 1, 1);
              cell.setFontWeight?.(cs.bold ? "bold" : "normal");
              cell.setFontStyle?.(cs.italic ? "italic" : "normal");
              cell.setFontLine?.(cs.underline ? "underline" : "none");
              if (cs.fontSize) cell.setFontSize?.(cs.fontSize);
              cell.setFontColor?.(hex(cs.color));
              cell.setBackgroundColor?.(hex(cs.background));
              if (hAlign === "left" || hAlign === "center" || hAlign === "right") cell.setHorizontalAlignment?.(hAlign);
              if (vAlign === "top" || vAlign === "middle" || vAlign === "bottom") cell.setVerticalAlignment?.(vAlign);
              cell.setWrap?.(!!cs.wrap);
            }
          }
        });
        mark(); invalidateMeta();
        return { painted: true, source: String(src), target: String(tgt), undoable: true };
      }
      if (action === "beautify") {
        t.sheet.setActiveRange?.(t.sheet.getRange(t.bounds.r1, t.bounds.c1, 1, cols));
        cmdFxRef.current.beautifyHeader();
        invalidateMeta();
        return { ok: true, action };
      }
      if (action === "style") {
        const st = args.style ?? {};
        const hex = (c: any) => (c?.rgb ? "#" + String(c.rgb).replace(/^#/, "").slice(-6) : null);
        let before: any[] | null = null;
        if (rows * cols <= 2000) {
          before = [];
          for (let ri = 0; ri < rows; ri++) {
            for (let ci = 0; ci < cols; ci++) {
              const cell = t.sheet.getRange(t.bounds.r1 + ri, t.bounds.c1 + ci, 1, 1);
              const cs = cell.getCellStyle?.() ?? {};
              before.push({
                r: t.bounds.r1 + ri, c: t.bounds.c1 + ci,
                bold: !!cs.bold, italic: !!cs.italic, underline: !!cs.underline,
                fontSize: cs.fontSize ?? null, color: hex(cs.color), bg: hex(cs.background),
                align: cell.getHorizontalAlignment?.() ?? null, valign: cell.getVerticalAlignment?.() ?? null,
                wrap: !!cs.wrap,
              });
            }
          }
        }
        if (typeof st.bold === "boolean") r.setFontWeight?.(st.bold ? "bold" : "normal");
        if (typeof st.italic === "boolean") r.setFontStyle?.(st.italic ? "italic" : "normal");
        if (typeof st.underline === "boolean") r.setFontLine?.(st.underline ? "underline" : "none");
        if (st.fontSize) r.setFontSize?.(Number(st.fontSize));
        // 颜色先归一化：模型常给 "red"、"light blue" 这类名字，直接写会得到非法色值
        if (st.color) r.setFontColor?.(requireColor(st.color, "color"));
        if (st.bg) r.setBackgroundColor?.(requireColor(st.bg, "bg"));
        if (st.align) r.setHorizontalAlignment?.(String(st.align));
        if (st.valign) r.setVerticalAlignment?.(String(st.valign));
        if (typeof st.wrap === "boolean") r.setWrap?.(st.wrap);
        if (before) {
          agentUndoRef.current = () => {
            for (const b of before as any[]) {
              const cell = t.sheet.getRange(b.r, b.c, 1, 1);
              cell.setFontWeight?.(b.bold ? "bold" : "normal");
              cell.setFontStyle?.(b.italic ? "italic" : "normal");
              cell.setFontLine?.(b.underline ? "underline" : "none");
              if (b.fontSize) cell.setFontSize?.(b.fontSize);
              cell.setFontColor?.(b.color);
              cell.setBackgroundColor?.(b.bg);
              if (b.align === "left" || b.align === "center" || b.align === "right") cell.setHorizontalAlignment?.(b.align);
              if (b.valign === "top" || b.valign === "middle" || b.valign === "bottom") cell.setVerticalAlignment?.(b.valign);
              cell.setWrap?.(!!b.wrap);
            }
            mark();
          };
        }
        mark(); invalidateMeta();
        return { ok: true, action, range: targetA1(t), undoable: !!before };
      } else if (action === "numfmt") {
        const pattern = String(args.numfmt ?? "");
        if (!pattern) throw new Error("需要 numfmt，例如 #,##0.00");
        const values: any[] = [];
        for (let row = t.bounds.r1; row <= t.bounds.r2; row++) {
          for (let col = t.bounds.c1; col <= t.bounds.c2; col++) values.push({ row, col, pattern });
        }
        api.executeCommand("sheet.command.numfmt.set.numfmt", { values });
      } else if (action === "border") {
        if (args.border === "none") {
          api.executeCommand("sheet.command.set-border-basic", {
            unitId: wb.getId(), subUnitId: t.sheet.getSheetId(), ranges: [r.getRange()],
            value: { type: "none", style: "none", color: "#000000" },
          });
        } else {
          r.setBorder(api.Enum.BorderType.ALL, api.Enum.BorderStyleTypes.THIN, "#333333");
        }
      } else if (action === "merge") {
        r.merge?.({ isForceMerge: true });
      } else if (action === "unmerge") {
        api.executeCommand("sheet.command.remove-worksheet-merge", {
          unitId: wb.getId(), subUnitId: t.sheet.getSheetId(), ranges: [r.getRange()],
        });
      } else {
        throw new Error(`暂不支持格式操作：${action}`);
      }
      mark(); invalidateMeta();
      return { ok: true, action, range: targetA1(t) };
    }
    if (name === "data_op") {
      const action = String(args.action ?? "");
      if (action === "sort") {
        const t = resolveTarget({ sheet: args.sheet, range: args.range, useSelection: false }, cctx());
        const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1);
        t.sheet.setActiveRange?.(r);
        const res = await cmdFxRef.current.sortSelection(args.direction === "desc" ? "desc" : "asc");
        if (res.sorted) { mark(); invalidateMeta(); }
        return { sorted: !!res.sorted, rows: res.rows, message: res.message };
      }
      if (action === "dedup") {
        if (args.sheet || args.range) {
          const t = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
          const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1);
          t.sheet.setActiveRange?.(r);
        }
        if (args.remove) {
          const sh0 = sheetByName(args.sheet);
          if (!sh0) throw new Error("工作表不存在");
          const r0 = sh0.getSelection?.()?.getActiveRange?.();
          if (!r0) throw new Error("请先选中要删除重复行的区域");
          const ir0 = r0.getRange?.();
          const vals0 = r0.getValues?.() ?? [];
          const cols0 = ir0.endColumn - ir0.startColumn + 1;
          const seen0 = new Map<string, number>();
          const dupRows: number[] = [];
          vals0.forEach((row: any[], i: number) => {
            const key = cols0 === 1
              ? String(row[0] && typeof row[0] === "object" ? (row[0] as any).v ?? "" : row[0] ?? "")
              : row.map((c: any) => String(c && typeof c === "object" ? (c as any).v ?? "" : c ?? "")).join("\u0001");
            if (seen0.has(key)) dupRows.push(i);
            else seen0.set(key, i);
          });
          // 多个重复行合并成一个撤销步：否则删 2 行要按 2 次 ⌘Z，中途还是半删状态
          // （上千行时不合并：合并本身要让撤销栈反复搬数组，反而拖慢删除）
          const delRows = () => {
            for (const i of dupRows.sort((a, b) => b - a)) sh0.deleteRows?.(ir0.startRow + i, 1);
          };
          if (dupRows.length <= 1000) runUndoGrouped(delRows);
          else delRows();
          mark(); invalidateMeta();
          return { removed: dupRows.length, rows: vals0.length, undoable: dupRows.length > 0 && dupRows.length <= 1000 };
        }
        const res = runUndoGrouped(markDuplicates);
        if (!res) throw new Error("标记重复失败：请先选中区域");
        mark(); invalidateMeta();
        return res;
      }
      if (action === "date-extract") {
        const mode = args.mode === "ym" ? "ym" : "year";
        const pos = args.position === "end" ? "end" : "right";
        const sh = sheetByName(args.sheet);
        if (!sh) throw new Error("工作表不存在");
        let r0 = 0, c0 = 0, rows = 0;
        if (args.range) {
          const t = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
          r0 = t.bounds.r1; c0 = t.bounds.c1; rows = t.bounds.r2 - t.bounds.r1 + 1;
        } else if (args.column) {
          const meta = getMeta(true);
          const sid = String(sh.getSheetId?.() ?? "");
          const sm = meta?.sheets.find((x) => x.id === sid) ?? meta?.sheets.find((x) => x.name === sh.getSheetName?.()) ?? null;
          const abs = resolveColumnIndex(sm, String(args.column));
          const last = Number(sh.getLastRow?.() ?? 0);
          r0 = 0; c0 = abs; rows = Math.max(1, last + 1);
        } else {
          const r = sh.getSelection?.()?.getActiveRange?.();
          if (!r) throw new Error("需要 range 或 column，或先选中日期列");
          r0 = Number(r.getRow?.() ?? 0); c0 = Number(r.getColumn?.() ?? 0); rows = Math.max(1, Number(r.getHeight?.() ?? 1));
        }
        sh.setActiveRange?.(sh.getRange(r0, c0, rows, 1));
        const res = extractDateColumn(mode, pos);
        if (!res) throw new Error("日期提取失败：该列可能不是有效日期");
        mark(); invalidateMeta();
        return { ...res, mode, position: pos };
      }
      if (action === "find") {
        const q = String(args.query ?? "").trim();
        if (!q) throw new Error("需要 query（要查找的内容）");
        const t = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
        const rows = Math.min(t.bounds.r2 - t.bounds.r1 + 1, 200);
        const cols = Math.min(t.bounds.c2 - t.bounds.c1 + 1, 100);
        const area = t.sheet.getRange(t.bounds.r1, t.bounds.c1, rows, cols);
        const vals = area.getValues?.() ?? [];
        const shown = area.getDisplayValues?.() ?? [];
        const hits: any[] = [];
        for (let ri = 0; ri < vals.length; ri++) {
          for (let ci = 0; ci < (vals[ri]?.length ?? 0); ci++) {
            const cell = vals[ri][ci];
            const v = cell && typeof cell === "object" ? (cell as any).v : cell;
            if (v === null || v === undefined || String(v).trim() === "") continue;
            const disp = shown[ri]?.[ci];
            // 原始值与显示值都匹配（12.50%、2024-01-01、1,234,567.50）
            if (String(v).includes(q) || (disp !== undefined && disp !== null && String(disp).includes(q))) {
              hits.push({ cell: `${colLetter(t.bounds.c1 + ci)}${t.bounds.r1 + ri + 1}`, value: String(v).slice(0, 60) });
              if (hits.length >= 50) break;
            }
          }
          if (hits.length >= 50) break;
        }
        return { query: q, range: targetA1(t), scanned: rows * cols, hits, truncated: hits.length >= 50 };
      }
      if (action === "describe") {
        if (args.sheet || args.range) {
          const t = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
          const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1);
          t.sheet.setActiveRange?.(r);
        }
        const res = describeSelection();
        if (!res) throw new Error("描述统计失败：请先选中包含表头的数据区");
        return { sheet: res.sheetName, columns: res.columns, range: res.range };
      }
      if (action === "text2num") {
        const { changed } = runUndoGrouped(() => cmdFxRef.current.textToNumbers());
        if (changed > 0) { mark(); invalidateMeta(); }
        return { changed, message: changed > 0 ? `已转换 ${changed} 个` : "没有可转换的文本数字" };
      }
      if (action.startsWith("filter-")) {
        const sub = action.slice("filter-".length);
        const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
        const current = (() => { try { return sh.getFilter?.() ?? null; } catch { return null; } })();
        if (sub === "off") {
          if (!current) return { filter: false, note: "当前没有筛选" };
          current.remove?.(); mark();
          return { filter: false };
        }
        if (sub === "on") {
          const t = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
          const rng = sh.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1);
          const f = rng.createFilter?.() ?? rng.getFilter?.() ?? sh.getFilter?.();
          mark();
          return { filter: !!f, range: targetA1(t) };
        }
        if (!current) throw new Error("当前工作表没有筛选，请先 filter-on");
        if (sub === "clear") {
          current.removeFilterCriteria?.(); mark();
          return { cleared: true };
        }
        if (sub === "set") {
          const colRef = String(args.column ?? "").trim();
          if (!colRef) throw new Error("需要 column");
          let meta = getMeta();
          const sid = String(sh.getSheetId?.() ?? "");
          const pick = (m: any) => m?.sheets?.find((x: any) => x.id === sid)
            ?? m?.sheets?.find((x: any) => x.name === sh.getSheetName?.()) ?? null;
          let sm = pick(meta);
          if (!sm?.primary?.columns?.length) { meta = getMeta(true); sm = pick(meta); }
          const abs = resolveColumnIndex(sm, colRef);
          const values = Array.isArray(args.values) ? args.values.map(String) : [];
          current.setColumnFilterCriteria?.(abs, { colId: abs, filters: { filters: values, blank: !!args.blank } });
          mark();
          await new Promise((res) => setTimeout(res, 150));
          const f2 = (() => { try { return sh.getFilter?.() ?? current; } catch { return current; } })();
          let filteredOut: number | null = null;
          try { filteredOut = f2?.getFilteredOutRows?.().length ?? null; } catch { /* ignore */ }
          return { column: colRef, colId: abs, values, filteredOut };
        }
        if (sub === "info") {
          const f = current;
          const rng = (() => { try { return f.getRange?.()?.getRange?.(); } catch { return null; } })();
          let filteredOut: number | null = null;
          try { filteredOut = f.getFilteredOutRows?.().length ?? null; } catch { /* ignore */ }
          return {
            filter: !!f,
            range: rng ? `${colLetter(rng.startColumn)}${rng.startRow + 1}:${colLetter(rng.endColumn)}${rng.endRow + 1}` : null,
            filteredOut,
          };
        }
      }
      throw new Error(`暂不支持数据操作：${action}（请用界面操作）`);
    }
    if (name === "summary_op") {
      if (!Array.isArray(args.rowFields) || !args.rowFields.length) throw new Error("至少需要一个行字段");
      if (!Array.isArray(args.values) || !args.values.length) throw new Error("至少需要一个值字段");
      const shSum = sheetByName(args.sheet);
      if (args.range && shSum) {
        const t0 = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
        shSum.setActiveRange?.(shSum.getRange(t0.bounds.r1, t0.bounds.c1, t0.bounds.r2 - t0.bounds.r1 + 1, t0.bounds.c2 - t0.bounds.c1 + 1));
      }
      const metaSum = getMeta();
      const smSum = metaSum?.sheets.find((x) => x.name === shSum?.getSheetName?.()) ?? null;
      const colsSum = smSum?.primary?.columns ?? [];
      const rngSum = shSum?.getSelection?.()?.getActiveRangeList?.()?.getRanges?.()?.[0] ?? shSum?.getSelection?.()?.getActiveRange?.();
      const baseCol = Number(rngSum?.getColumn?.() ?? 0);
      const baseWidth = Number(rngSum?.getWidth?.() ?? 1);
      const resolveField = (v: any): number => {
        if (typeof v === "number" && Number.isFinite(v)) return v;
        const text = String(v ?? "").trim();
        if (/^\d+$/.test(text)) return Number(text);
        const norm = text.replace(/\s+/g, "");
        const hit = colsSum.find((c) => c.name && c.name === text)
          ?? colsSum.find((c) => c.name && c.name.replace(/\s+/g, "") === norm)
          ?? colsSum.find((c) => c.letter.toUpperCase() === text.toUpperCase());
        if (!hit) throw new Error(`找不到字段「${text}」，可用：${colsSum.filter((c) => c.name).slice(0, 20).map((c) => c.name).join("、")}`);
        const rel = hit.index - baseCol;
        if (rel < 0 || rel >= baseWidth) throw new Error(`字段「${text}」不在当前选区内，请先选中包含它的区域`);
        return rel;
      };
      const result = buildSummary({
        rowFields: args.rowFields.map(resolveField),
        colFields: Array.isArray(args.colFields) ? args.colFields.map(resolveField) : [],
        values: args.values.map((v: any) => ({ field: resolveField(v.field), agg: String(v.agg || "sum") as any })),
        unit: args.unit === "万元" ? "wan" : args.unit === "亿元" ? "yi" : "yuan",
        decimals: Number.isFinite(Number(args.decimals)) ? Number(args.decimals) : 2,
        split: !!args.split,
      });
      mark(); invalidateMeta();
      return { sheet: result.sheetName, rows: result.rows, rowKeys: result.rowKeys, colKeys: result.colKeys };
    }
    if (name === "view_op") {
      const action = String(args.action ?? "");
      const sh = sheetByName(args.sheet);
      if (action === "freeze") {
        if (!sh) throw new Error("工作表不存在");
        if (args.mode === "none") {
          sh.setFrozenRows?.(0); sh.setFrozenColumns?.(0);
        } else {
          if (Number.isFinite(Number(args.rows))) sh.setFrozenRows?.(Math.max(0, Math.min(200, Number(args.rows))));
          if (Number.isFinite(Number(args.cols))) sh.setFrozenColumns?.(Math.max(0, Math.min(100, Number(args.cols))));
        }
        mark();
        const fr = (() => { try { return sh.getFrozenRowRange?.(); } catch { return null; } })();
        const fc = (() => { try { return sh.getFrozenColumnRange?.(); } catch { return null; } })();
        return {
          frozenRows: fr && typeof fr.endRow === "number" ? Math.max(0, fr.endRow + 1) : 0,
          frozenCols: fc && typeof fc.endColumn === "number" ? Math.max(0, fc.endColumn + 1) : 0,
        };
      }
      if (action === "resize") {
        if (!sh) throw new Error("工作表不存在");
        const target = args.target === "row" ? "row" : "col";
        const rangeText = String(args.range ?? "").trim();
        let from: number | null = null;
        let to: number | null = null;
        if (rangeText && rangeText.toLowerCase() !== "all") {
          if (target === "col") {
            const span = parseColSpan(rangeText);
            if (span) [from, to] = span;
            else {
              const a1 = parseA1Range(rangeText);
              if (a1) { from = a1.col; to = a1.col + a1.cols - 1; }
            }
          } else {
            const span = parseRowSpan(rangeText);
            if (span) [from, to] = span;
            else {
              const a1 = parseA1Range(rangeText);
              if (a1) { from = a1.row; to = a1.row + a1.rows - 1; }
            }
          }
        }
        if (from === null && Number.isFinite(Number(args.index))) {
          from = to = Math.max(0, Number(args.index));
        }
        if (rangeText.toLowerCase() === "all") {
          from = 0;
          to = target === "col" ? Math.max(0, Number(sh.getMaxColumns?.() ?? 26) - 1) : Math.max(0, Number(sh.getMaxRows?.() ?? 1000) - 1);
        }
        if (from === null || to === null) throw new Error("需要 range（列 A:AN / 行 49:200 / all）或 index");
        const count = to - from + 1;
        if (count > 2000) throw new Error("范围过大（最多 2000 行/列）");
        let size = Number(args.size ?? 0);
        const t0 = performance.now();
        if (args.auto) {
          if (count > 200) throw new Error("auto 最多 200 行/列，请显式传 size");
          for (let i = from; i <= to; i++) {
            const lastRow = Math.min(Number(sh.getLastRow?.() ?? 30), 200);
            let maxLen = 8;
            const rows = target === "col" ? lastRow : 1;
            const col = target === "col" ? i : 0;
            for (let r = 0; r <= rows; r++) {
              const v = sh.getRange(r, col, 1, 1).getDisplayValue?.() ?? "";
              maxLen = Math.max(maxLen, String(v).length);
            }
            const w = target === "col" ? Math.min(400, Math.max(60, maxLen * 8 + 20)) : Math.min(200, Math.max(18, maxLen * 1.4 + 8));
            if (target === "col") sh.setColumnWidth?.(i, w);
            else sh.setRowHeight?.(i, w);
            await Promise.resolve();
          }
          mark();
          return { target, from, to, count, auto: true, ms: Math.round(performance.now() - t0) };
        }
        if (!Number.isFinite(size) || size <= 0) throw new Error("需要 size（像素）或 auto=true");
        // 列宽用批量接口；行高用命令层（facade 的 setRowHeights 对 < 默认行高会转成“自动行高”，设不进去）
        if (target === "col") {
          const w = Math.max(20, Math.min(800, size));
          if (typeof sh.setColumnWidths === "function") sh.setColumnWidths(from, count, w);
          else for (let i = from; i <= to; i++) sh.setColumnWidth?.(i, w);
        } else {
          const h = Math.max(10, Math.min(400, size));
          const ranges = [{ startRow: from, endRow: to, startColumn: 0, endColumn: Math.max(0, Number(sh.getMaxColumns?.() ?? 100) - 1) }];
          (getAPI() as any).executeCommand("sheet.command.set-row-height", {
            unitId: wb.getId(), subUnitId: sh.getSheetId(), ranges, value: h,
          });
        }
        mark();
        return { target, from, to, count, size, ms: Math.round(performance.now() - t0) };
      }
      if (action === "zoom") {
        const ratio = Math.max(0.4, Math.min(2.5, Number(args.ratio ?? 1)));
        try { (sh as any).zoom?.(ratio); } catch { /* ignore */ }
        const got = (() => { try { return (sh as any).getZoom?.() ?? ratio; } catch { return ratio; } })();
        mark();
        return { zoom: got };
      }
      if (action === "theme") {
        const theme = args.theme === "dark" ? "dark" : "light";
        updateUiPrefs({ theme });
        return { theme };
      }
      if (action === "minimal") {
        updateUiPrefs({ minimal: !!args.minimal });
        return { minimal: !!args.minimal };
      }
      if (action === "gridlines") {
        const on = args.on !== false;
        sh?.setHiddenGridlines?.(!on);
        mark();
        return { gridlines: on };
      }
      throw new Error(`暂不支持视图操作：${action}（请用界面操作）`);
    }
    if (name === "file_op") {
      const action = String(args.action ?? "");
      if (action === "new") { onNewRef.current?.(); return { ok: true, action }; }
      if (action === "save") { await cmdFxRef.current.doSave(); return { saved: true }; }
      if (action === "save-as") { await cmdFxRef.current.onSaveAs(); return { ok: true, action }; }
      if (action === "new") {
        onNewRef.current?.();
        return { created: true };
      }
      if (action === "close") {
        const key = activeKeyRef.current;
        await closeDoc(key);
        return { closed: true };
      }
      throw new Error(`暂不支持文件操作：${action}（打开/最近需文件选择器，请用界面）`);
    }
    if (name === "capture_page") {
      const iframe = document.querySelector(".page-overlay iframe") as HTMLIFrameElement | null;
      if (!iframe?.contentWindow) throw new Error("当前没有打开的页面");
      // 页面在沙箱里不能自己截图：PageOverlay 先让页面把 DOM 序列化，再在宿主里用禁用脚本的隐藏同源 iframe 截图，
      // 并且只接受来源为这个页面 iframe 的消息回复。
      const raw = await capturePageToPng(iframe);
      const image = await new Promise<string>((resolve, reject) => {
        const im = new Image();
        im.onload = () => {
          const maxW = 1280;
          const scale = Math.min(1, maxW / Math.max(1, im.width));
          const w = Math.max(1, Math.round(im.width * scale));
          const h = Math.max(1, Math.round(im.height * scale));
          const off = document.createElement("canvas");
          off.width = w;
          off.height = h;
          off.getContext("2d")?.drawImage(im, 0, 0, w, h);
          resolve(off.toDataURL("image/jpeg", 0.8));
        };
        im.onerror = () => reject(new Error("页面截图解码失败"));
        im.src = raw;
      });
      const list = pagesRef.current[activeKey] ?? [];
      const page = activePageId ? list.find((p) => p.id === activePageId) : null;
      return { image, pageTitle: page?.title ?? null };
    }
    if (name === "read_page_image") {
      const list = pagesRef.current[activeKey] ?? [];
      const page = activePageId ? list.find((p) => p.id === activePageId) : null;
      if (!page) throw new Error("当前没有打开的页面；先打开截图页面");
      const m = page.html.match(/<img[^>]+src="(data:image\/[^"]+)"/i);
      if (!m) throw new Error("页面里没有图片");
      const src = m[1];
      const image = await new Promise<string>((resolve, reject) => {
        const im = new Image();
        im.onload = () => {
          const maxW = 1280;
          const scale = Math.min(1, maxW / Math.max(1, im.width));
          const w = Math.max(1, Math.round(im.width * scale));
          const h = Math.max(1, Math.round(im.height * scale));
          const off = document.createElement("canvas");
          off.width = w;
          off.height = h;
          off.getContext("2d")?.drawImage(im, 0, 0, w, h);
          resolve(off.toDataURL("image/jpeg", 0.8));
        };
        im.onerror = () => reject(new Error("图片解码失败"));
        im.src = src;
      });
      return { image, pageTitle: page.title, purpose: String(args.purpose ?? "").slice(0, 200) };
    }
    if (name === "screenshot") {
      const target = String(args.target ?? "viewport");
      const container = document.getElementById("univer-container");
      if (!container) throw new Error("没有可截图的内容");
      const visible = (r: DOMRect) => r.width > 2 && r.height > 2;
      // Univer 把网格、文字、选区分层画在多张透明画布上；必须按叠放顺序合成到白底，
      // 只取面积最大的一张再直接导出 JPEG 会得到一张几乎全黑的图（透明变黑）。
      const layersOf = (root: ParentNode) => Array.from(root.querySelectorAll("canvas"))
        .map((cv) => ({ cv: cv as HTMLCanvasElement, r: cv.getBoundingClientRect() }))
        .filter((x) => visible(x.r));
      const chartBoxes = () => Array.from(document.querySelectorAll(".chart-layer .chart-box"))
        .filter((el) => visible(el.getBoundingClientRect())) as HTMLElement[];
      const compose = (region: { left: number; top: number; width: number; height: number }, boxes: HTMLElement[]) => {
        const scale = Math.max(0.5, Math.min(2, window.devicePixelRatio || 1, 1280 / Math.max(1, region.width)));
        const w = Math.max(1, Math.round(region.width * scale));
        const h = Math.max(1, Math.round(region.height * scale));
        const off = document.createElement("canvas");
        off.width = w; off.height = h;
        const g = off.getContext("2d");
        if (!g) throw new Error("无法创建截图画布");
        g.fillStyle = "#ffffff";
        g.fillRect(0, 0, w, h);
        g.setTransform(scale, 0, 0, scale, -region.left * scale, -region.top * scale);
        for (const { cv, r } of layersOf(container)) g.drawImage(cv, r.left, r.top, r.width, r.height);
        const dark = document.documentElement.dataset.theme === "dark";
        for (const box of boxes) {
          const br = box.getBoundingClientRect();
          g.fillStyle = dark ? "#1f2329" : "#ffffff";
          g.fillRect(br.left, br.top, br.width, br.height);
        }
        for (const box of boxes) {
          for (const { cv, r } of layersOf(box)) g.drawImage(cv, r.left, r.top, r.width, r.height);
        }
        return off;
      };
      let actual = target;
      let note = "";
      let boxes = chartBoxes();
      if (target === "chart") {
        if (!boxes.length) {
          await new Promise((r) => setTimeout(r, 600));
          boxes = chartBoxes();
        }
        if (!boxes.length) {
          actual = "viewport";
          note = "当前没有图表，已改截表格视口；需要看图表请先创建。";
        }
      }
      const cr = container.getBoundingClientRect();
      let region = { left: cr.left, top: cr.top, width: Math.max(1, cr.width), height: Math.max(1, cr.height) };
      if (actual === "chart") {
        const rects = boxes.map((b) => b.getBoundingClientRect());
        const left = Math.min(...rects.map((r) => r.left)) - 12;
        const top = Math.min(...rects.map((r) => r.top)) - 12;
        const right = Math.max(...rects.map((r) => r.right)) + 12;
        const bottom = Math.max(...rects.map((r) => r.bottom)) + 12;
        // 图表框 + 它下方的表格区域（图表在画布上单独一层，只截图表会丢掉上下文）
        region = { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
        note = note || "已截取图表（含表格背景）";
      }
      const off = compose(region, actual === "chart" ? boxes : chartBoxes());
      const image = off.toDataURL("image/jpeg", 0.72);
      return { image, width: off.width, height: off.height, target: actual, ...(note ? { note } : {}), purpose: String(args.purpose ?? "").slice(0, 200) };
    }
    if (name === "formula_op") {
      const action = String(args.action ?? "");
      if (action === "list") {
        const q = String(args.query ?? "").trim().toUpperCase();
        const limit = Math.max(1, Math.min(FORMULA_NAMES.length, Number(args.limit ?? 80)));
        const hit = q ? FORMULA_NAMES.filter((n) => n.includes(q)) : FORMULA_NAMES;
        return { total: FORMULA_NAMES.length, query: q || null, count: hit.length, names: hit.slice(0, limit) };
      }
      if (action === "evaluate") {
        const formula = String(args.formula ?? "").trim();
        if (!formula.startsWith("=")) throw new Error("公式必须以 = 开头");
        const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
        const unitId = String(wb.getId?.() ?? "");
        const sheetId = String(sh.getSheetId?.() ?? "");
        const used = (() => { try { return sh.getDataRange?.()?.getRange?.() ?? null; } catch { return null; } })();
        // 临时位置放在已用区域右下方；不能落在公式可能引用的整列/整行里（原来的 A 列数据下方会被 A:A 引用到自己）
        const maxRow = Math.max(0, Number(sh.getMaxRows?.() ?? 0) - 1);
        const maxCol = Math.max(0, Number(sh.getMaxColumns?.() ?? 0) - 1);
        const row = Math.min(maxRow, Math.max(0, Number(used?.endRow ?? 0) + 5));
        const col = Math.min(maxCol, Math.max(0, Number(used?.endColumn ?? 0) + 5));
        // 临时格求值（写在撤销分组里，读完立刻清掉）：用于取“写进单元格后看到的显示值”
        const scratchEval = async () => {
          const cell = sh.getRange(row, col, 1, 1);
          const wasDirty = dirtyRef.current;
          try {
            return await runUndoGroupedAsync(async () => {
              try {
                cell.setFormula(formula);
                let value: any = null;
                let display: any = null;
                for (let i = 0; i < 20; i++) {
                  await new Promise((res) => setTimeout(res, 60));
                  const raw = cell.getValue?.();
                  const disp = cell.getDisplayValue?.();
                  const text = disp === null || disp === undefined ? "" : String(disp).trim();
                  if (text !== "" && text !== "#VALUE!" && text !== "#NAME?") { value = raw; display = disp; break; }
                  if (text.startsWith("#")) { value = text; display = text; break; }
                }
                return { formula, cell: `${colLetter(col)}${row + 1}`, value, display };
              } finally {
                // 清理必须和写入同在一个撤销分组里，否则会多出一步撤销
                try { cell.setValues([[null]]); } catch { /* ignore */ }
              }
            });
          } finally {
            if (!wasDirty) { dirtyRef.current = false; setDirty(false); setStatus("就绪"); }
          }
        };
        // 首选不落单元格的批量求值：不写临时格，也就不占撤销步
        const engine = (getAPI() as any).getFormula?.();
        if (engine?.executeFormulas && unitId && sheetId) {
          try {
            const res = await engine.executeFormulas({ [unitId]: { [sheetId]: { [row]: { [col]: [formula] } } } }, 15000);
            const item = res?.[unitId]?.[sheetId]?.[row]?.[col]?.[0];
            const value = item ? (item.value ?? null) : null;
            // 引用了带日期/百分比/千分位等格式的单元格时，单元格里的显示值和原始数字不同：
            // 用临时格取一次显示值（引擎的数值仍然作为 value 返回）
            if (typeof value === "number" && formulaRefHasFormat(formula, sh, wb)) {
              try {
                const scr = await scratchEval();
                return { formula, cell: null, value, display: scr.display };
              } catch { /* 取显示值失败就退回数字 */ }
            }
            return { formula, cell: null, value, display: value };
          } catch { /* 求值引擎不可用时退回临时格 */ }
        }
        const scr = await scratchEval();
        return { formula, cell: scr.cell, value: scr.value, display: scr.display };
      }
      if (action === "write") {
        const formula = String(args.formula ?? "").trim();
        if (!formula.startsWith("=")) throw new Error("公式必须以 = 开头");
        const t = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
        const rows = t.bounds.r2 - t.bounds.r1 + 1;
        const cols = t.bounds.c2 - t.bounds.c1 + 1;
        // 往多格区域写同一条公式时按位置逐格平移相对引用（与 Excel 拖拽填充一致）
        const vals = Array.isArray(args.values) && args.values.length
          ? args.values
          : Array.from({ length: rows }, (_, ri) =>
              Array.from({ length: cols }, (_, ci) => shiftFormula(formula, ri, ci)));
        t.sheet.getRange(t.bounds.r1, t.bounds.c1, rows, cols).setFormulas?.(vals);
        mark(); invalidateMeta();
        return { written: rows * cols, formula, range: targetA1(t) };
      }
      throw new Error(`暂不支持公式操作：${action}`);
    }
    if (name === "get_context") {
      const sh = wb.getActiveSheet?.();
      const rng = sh?.getSelection?.()?.getActiveRangeList?.()?.getRanges?.()?.[0] ?? sh?.getSelection?.()?.getActiveRange?.();
      const meta = getMeta(true);
      const activeId = String(sh?.getSheetId?.() ?? meta?.activeSheetId ?? "");
      const sm = meta?.sheets.find((x) => x.id === activeId)
        ?? meta?.sheets.find((x) => x.name === sh?.getSheetName?.())
        ?? null;
      const sheetList = (meta?.sheets ?? []).map((x) => ({
        name: x.name,
        rows: x.rows,
        cols: x.cols,
        headerRow: x.primary?.headerRow ?? null,
        fields: (x.primary?.columns ?? []).filter((c) => c.name).length,
        empty: x.rows === 0 || x.cols === 0,
      }));
      const hasFields = (sm?.primary?.columns ?? []).some((c) => c.name);
      return {
        workbook: wb.getName?.(),
        sheets: sheetList,
        activeSheet: sh?.getSheetName?.(),
        selection: rng ? { row: rng.getRow?.(), col: rng.getColumn?.(), rows: rng.getHeight?.(), cols: rng.getWidth?.() } : null,
        usedRange: sm?.primary?.range ?? null,
        headerRow: sm?.primary?.headerRow ?? null,
        columns: (sm?.primary?.columns ?? []).filter((c) => c.name).slice(0, 80).map((c) => ({ letter: c.letter, name: c.name, type: c.type })),
        pages: (pagesRef.current[activeKey] ?? []).map((p) => ({ id: p.id, title: p.title })),
        activePage: activePageId ? ((pagesRef.current[activeKey] ?? []).find((p) => p.id === activePageId)?.title ?? null) : null,
        // 鼠标最近停留（同环境块里的描述，不含给模型的提示句）；tellAi 关或没有停留记录时为 null
        focus: aiPrefs.companion.tellAi ? companionCtlRef.current.focusText?.() ?? null : null,
        note: hasFields
          ? "当前表字段见 columns；rowFields/values.field 可直接用列名或字母，不用先数第几列；需要样本再用 read_range 读小范围。"
          : "当前表没有可识别字段（空表或无表头）。列出 sheets 里有数据的表（fields>0），请用户指定要操作哪一张；不要自动切表，也不要手工建表搬运数据。",
      };
    }
    if (name === "describe_sheet") {
      const meta = getMeta();
      const wanted = String(args.sheet ?? "").trim();
      const sm = wanted
        ? (resolveSheet(meta, wanted).value ?? null)
        : (meta?.sheets.find((x) => x.id === meta?.activeSheetId) ?? null);
      if (!sm) throw new Error(wanted ? `找不到工作表「${wanted}」` : "没有活动工作表");
      return {
        sheet: sm.name,
        rows: sm.rows,
        cols: sm.cols,
        range: sm.primary?.range ?? null,
        headerRow: sm.primary?.headerRow ?? null,
        columns: (sm.primary?.columns ?? []).slice(0, 200).map((c) => ({ letter: c.letter, name: c.name, type: c.type, samples: c.samples.slice(0, 2) })),
      };
    }
    if (name === "select_range") {
      const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
      const r = sh.getRange(Number(args.startRow ?? 0), Number(args.startCol ?? 0), Math.max(1, Number(args.rows ?? 1)), Math.max(1, Number(args.cols ?? 1)));
      sh.setActiveRange(r);
      return { selected: { row: r.getRow?.(), col: r.getColumn?.(), rows: r.getHeight?.(), cols: r.getWidth?.() } };
    }
    if (name === "read_range") {
      const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
      let startRow = Math.max(0, Number(args.startRow ?? 0));
      let startCol = Math.max(0, Number(args.startCol ?? 0));
      let rows = Math.max(1, Math.min(5000, Number(args.rows ?? 1)));
      let cols = Math.max(1, Math.min(500, Number(args.cols ?? 1)));
      let note: string | undefined;
      // 设置里“允许读取整表”默认关闭：关闭时读取不越过当前选区（与设置页说明一致）
      if (!aiPrefs.allowWholeSheet) {
        const sel = sh.getSelection?.()?.getActiveRangeList?.()?.getRanges?.() ?? [];
        const active = sel.length ? sel[0] : sh.getSelection?.()?.getActiveRange?.();
        const ir = active?.getRange?.();
        if (ir) {
          const r1 = Number(ir.startRow), c1 = Number(ir.startColumn), r2 = Number(ir.endRow), c2 = Number(ir.endColumn);
          const il = Math.max(startRow, r1), it = Math.max(startCol, c1);
          const irr = Math.min(startRow + rows - 1, r2), ic = Math.min(startCol + cols - 1, c2);
          const selText = irr >= il && ic >= it ? `${colLetter(il)}${il + 1}:${colLetter(ic)}${irr + 1}` : `${colLetter(r1)}${r1 + 1}:${colLetter(c2)}${r2 + 1}`;
          if (il > irr || it > ic) {
            throw new Error(`设置「允许读取整表」已关闭，只能读取当前选区 ${colLetter(r1)}${r1 + 1}:${colLetter(c2)}${r2 + 1}；要读其它区域请先选中它，或在 设置→智能 里打开该开关`);
          }
          const changed = il !== startRow || it !== startCol || irr !== startRow + rows - 1 || ic !== startCol + cols - 1;
          startRow = il; startCol = it; rows = irr - il + 1; cols = ic - it + 1;
          if (changed) note = `设置「允许读取整表」已关闭，读取范围限制在当前选区 ${selText}`;
        }
      }
      const vals = sh.getRange(startRow, startCol, rows, cols).getValues?.() ?? [];
      return {
        values: vals.map((r: any[]) => r.map(raw)),
        formulas: vals.map((r: any[]) => r.map((c: any) => c && typeof c === "object" ? c.f ?? null : null)),
        range: `${colLetter(startCol)}${startRow + 1}:${colLetter(startCol + cols - 1)}${startRow + rows}`,
        ...(note ? { clamped: true, note } : {}),
      };
    }
    if (name === "list_formulas") {
      const q = String(args.query ?? "").trim().toUpperCase();
      const limit = Math.max(1, Math.min(FORMULA_NAMES.length, Number(args.limit ?? 80)));
      const hit = q ? FORMULA_NAMES.filter((n) => n.includes(q)) : FORMULA_NAMES;
      return { total: FORMULA_NAMES.length, query: q || null, count: hit.length, names: hit.slice(0, limit) };
    }
    if (name === "evaluate_formula") {
      const formula = String(args.formula ?? "").trim();
      if (!formula.startsWith("=")) throw new Error("公式必须以 = 开头");
      const sh = sheetByName(args.sheet);
      if (!sh) throw new Error("工作表不存在");
      const lastRow = Number(sh.getLastRow?.() ?? 0);
      let r = Math.max(0, lastRow + 2);
      let c = 0;
      for (let i = 0; i < 20; i++) {
        const v = sh.getRange(r, c, 1, 1).getValue?.();
        if (v === null || v === undefined || String(v).trim() === "") break;
        c += 1;
      }
      const cell = sh.getRange(r, c, 1, 1);
      const wasDirty = dirtyRef.current;
      try {
        cell.setFormula(formula);
        let value: any = null;
        let display: any = null;
        for (let i = 0; i < 20; i++) {
          await new Promise((res) => setTimeout(res, 60));
          const raw = cell.getValue?.();
          const disp = cell.getDisplayValue?.();
          const text = disp === null || disp === undefined ? "" : String(disp).trim();
          if (text !== "" && text !== "#VALUE!" && text !== "#NAME?") { value = raw; display = disp; break; }
          if (text.startsWith("#")) { value = text; display = text; break; }
        }
        return { formula, sheet: sh.getSheetName?.(), cell: `${colLetter(c)}${r + 1}`, value, display };
      } finally {
        try { cell.setValues([[null]]); } catch { /* ignore */ }
        if (!wasDirty) { dirtyRef.current = false; setDirty(false); setStatus("就绪"); }
      }
    }
    if (name === "freeze_op") {
      const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
      if (args.mode === "none") {
        sh.setFrozenRows?.(0); sh.setFrozenColumns?.(0);
      } else {
        if (Number.isFinite(Number(args.rows))) sh.setFrozenRows?.(Math.max(0, Math.min(200, Number(args.rows))));
        if (Number.isFinite(Number(args.cols))) sh.setFrozenColumns?.(Math.max(0, Math.min(100, Number(args.cols))));
      }
      mark();
      const fr = (() => { try { return sh.getFrozenRowRange?.(); } catch { return null; } })();
      const fc = (() => { try { return sh.getFrozenColumnRange?.(); } catch { return null; } })();
      return {
        frozenRows: fr && typeof fr.endRow === "number" ? Math.max(0, fr.endRow + 1) : 0,
        frozenCols: fc && typeof fc.endColumn === "number" ? Math.max(0, fc.endColumn + 1) : 0,
        note: "已读回实际冻结状态；frozenRows/frozenCols 为前 N 行/N 列",
      };
    }
    if (name === "switch_workbook") {
      const target = String(args.name ?? "").trim();
      if (!target) throw new Error("请提供工作簿名");
      const norm = (s: string) => s.replace(/\.(xlsx|xls|csv)$/i, "").replace(/\s+/g, "").toLowerCase();
      const list = docsRef.current;
      const hit = list.find((d) => d.name === target)
        ?? list.find((d) => norm(d.name) === norm(target))
        ?? list.find((d) => norm(d.name).includes(norm(target)));
      if (!hit) throw new Error(`没有打开的工作簿「${target}」，当前：${list.map((d) => d.name).join("、")}`);
      if (hit.key !== activeKeyRef.current) await switchDoc(hit.key);
      return { switched: hit.name, active: nameRef.current };
    }
    if (name === "rename_sheet") {
      const from = String(args.from ?? "").trim();
      if (!from) throw new Error("需要 from 和 to");
      const sh = wb.getSheetByName?.(from);
      if (!sh) throw new Error(`找不到工作表「${from}」，现有：${(wb.getSheets?.() ?? []).map((x: any) => x.getSheetName?.()).join("、")}`);
      const to = validateSheetName(args.to, (wb.getSheets?.() ?? []).map((x: any) => String(x.getSheetName?.() ?? "")), from);
      try { (sh as any).setSheetName?.(to); } catch { /* ignore */ }
      if (!wb.getSheetByName?.(to)) {
        try { (sh as any).setName?.(to); } catch { /* ignore */ }
      }
      if (!wb.getSheetByName?.(to)) throw new Error("当前版本不支持重命名工作表");
      mark(); invalidateMeta();
      return { renamed: to, former: from };
    }
    if (name === "resize") {
      const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
      const target = args.target === "row" ? "row" : "col";
      const index = Math.max(0, Number(args.index ?? 0));
      let size = Number(args.size ?? 0);
      if (args.auto) {
        const lastRow = Math.min(Number(sh.getLastRow?.() ?? 30), 200);
        let maxLen = 8;
        const col = target === "col" ? index : 0;
        const rows = target === "col" ? lastRow : 1;
        for (let r = 0; r <= rows; r++) {
          const v = sh.getRange(r, col, 1, 1).getDisplayValue?.() ?? "";
          maxLen = Math.max(maxLen, String(v).length);
        }
        size = target === "col" ? Math.min(400, Math.max(60, maxLen * 8 + 20)) : Math.min(200, Math.max(18, maxLen * 1.4 + 8));
      }
      if (!Number.isFinite(size) || size <= 0) throw new Error("需要 size（像素）或 auto=true");
      if (target === "col") sh.setColumnWidth?.(index, Math.max(20, Math.min(800, size)));
      else sh.setRowHeight?.(index, Math.max(10, Math.min(400, size)));
      mark();
      return { target, index, size };
    }
    if (name === "run_command") {
      const id = String(args.id ?? "");
      if (!id) throw new Error("需要命令 id");
      const res = await executeCommand(id, args.params ?? {}, cmdCtxRef.current as CommandCtx, "ai");
      if (!res.ok) throw new Error(res.message ?? `命令 ${id} 失败`);
      return { ok: true, message: res.message, data: res.data };
    }
    if (name === "filter_op") {
      const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
      const action = String(args.action ?? "on");
      const current = (() => { try { return sh.getFilter?.() ?? null; } catch { return null; } })();
      if (action === "off") {
        if (!current) return { filter: false, note: "当前没有筛选" };
        current.remove?.(); mark();
        return { filter: false };
      }
      if (action === "on") {
        const t = resolveTarget({ sheet: args.sheet, range: args.range }, cmdCtxRef.current as CommandCtx);
        const rng = sh.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1);
        const f = rng.createFilter?.() ?? rng.getFilter?.() ?? sh.getFilter?.();
        mark();
        return { filter: !!f, range: targetA1(t) };
      }
      if (!current) throw new Error("当前工作表没有筛选，请先 action=on");
      if (action === "clear") {
        current.removeFilterCriteria?.(); mark();
        return { cleared: true };
      }
      if (action === "set") {
        const colRef = String(args.column ?? "").trim();
        if (!colRef) throw new Error("需要 column（列名或字母）");
        const meta = getMeta();
        const sm = meta?.sheets.find((x) => x.name === sh.getSheetName?.()) ?? null;
        const abs = resolveColumnIndex(sm, colRef);
        const values = Array.isArray(args.values) ? args.values.map(String) : [];
        current.setColumnFilterCriteria?.(abs, { colId: abs, filters: { filters: values, blank: !!args.blank } });
        mark();
        await new Promise((res) => setTimeout(res, 150));
        const f2 = (() => { try { return sh.getFilter?.() ?? current; } catch { return current; } })();
        let filteredOut: number | null = null;
        try { filteredOut = f2?.getFilteredOutRows?.().length ?? null; } catch { /* ignore */ }
        return { column: colRef, colId: abs, values, blank: !!args.blank, filteredOut };
      }
      if (action === "info") {
        const f = current;
        const rng = (() => { try { return f.getRange?.()?.getRange?.(); } catch { return null; } })();
        let filteredOut: number | null = null;
        try { filteredOut = f.getFilteredOutRows?.().length ?? null; } catch { /* ignore */ }
        return {
          filter: !!f,
          range: rng ? `${colLetter(rng.startColumn)}${rng.startRow + 1}:${colLetter(rng.endColumn)}${rng.endRow + 1}` : null,
          filteredOut,
        };
      }
      throw new Error(`未知筛选动作：${action}`);
    }
    if (name === "create_summary") {
      if (!Array.isArray(args.rowFields) || !args.rowFields.length) throw new Error("至少需要一个行字段");
      if (!Array.isArray(args.values) || !args.values.length) throw new Error("至少需要一个值字段");
      // 字段解析：列名/列字母 → 绝对列号 → 相对选区列号；数字兼容 0 基相对
      const shSum = sheetByName(args.sheet);
      if (args.range && shSum) {
        const t0 = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
        shSum.setActiveRange?.(shSum.getRange(t0.bounds.r1, t0.bounds.c1, t0.bounds.r2 - t0.bounds.r1 + 1, t0.bounds.c2 - t0.bounds.c1 + 1));
      }
      const metaSum = getMeta();
      const smSum = metaSum?.sheets.find((x) => x.name === shSum?.getSheetName?.()) ?? null;
      const colsSum = smSum?.primary?.columns ?? [];
      const rngSum = shSum?.getSelection?.()?.getActiveRangeList?.()?.getRanges?.()?.[0] ?? shSum?.getSelection?.()?.getActiveRange?.();
      const baseCol = Number(rngSum?.getColumn?.() ?? 0);
      const baseWidth = Number(rngSum?.getWidth?.() ?? 1);
      const resolveField = (v: any): number => {
        if (typeof v === "number" && Number.isFinite(v)) return v;
        const text = String(v ?? "").trim();
        if (/^\d+$/.test(text)) return Number(text);
        const norm = text.replace(/\s+/g, "");
        const hit = colsSum.find((c) => c.name && c.name === text)
          ?? colsSum.find((c) => c.name && c.name.replace(/\s+/g, "") === norm)
          ?? colsSum.find((c) => c.letter.toUpperCase() === text.toUpperCase());
        if (!hit) throw new Error(`找不到字段「${text}」，可用：${colsSum.filter((c) => c.name).slice(0, 20).map((c) => c.name).join("、")}`);
        const rel = hit.index - baseCol;
        if (rel < 0 || rel >= baseWidth) throw new Error(`字段「${text}」不在当前选区内，请先选中包含它的区域`);
        return rel;
      };
      const result = buildSummary({
        rowFields: args.rowFields.map(resolveField),
        colFields: Array.isArray(args.colFields) ? args.colFields.map(resolveField) : [],
        values: args.values.map((v: any) => ({ field: resolveField(v.field), agg: String(v.agg || "sum") as any })),
        unit: (args.unit === "万元" || args.unit === "亿元") ? args.unit : "元",
        decimals: Number.isFinite(Number(args.decimals)) ? Number(args.decimals) : 2,
        split: !!args.split,
      });
      mark();
      return { sheet: result.sheetName, rows: result.rows, rowKeys: result.rowKeys, colKeys: result.colKeys };
    }
    if (name === "write_range") {
      const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
      const values = Array.isArray(args.values) ? args.values : [];
      if (!values.length || values.length * (values[0]?.length ?? 0) > 20000) throw new Error("写入区域过大或为空（最多 20000 格）");
      const rows = values.length, cols = values[0].length;
      sh.getRange(Number(args.startRow ?? 0), Number(args.startCol ?? 0), rows, cols).setValues(values);
      mark();
      return { written: rows * cols, rows, cols };
    }
    if (name === "clear_range") {
      const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
      const rows = Math.max(1, Number(args.rows ?? 1)), cols = Math.max(1, Number(args.cols ?? 1));
      const empty = Array.from({ length: rows }, () => Array(cols).fill(null));
      sh.getRange(Number(args.startRow ?? 0), Number(args.startCol ?? 0), rows, cols).setValues(empty);
      mark();
      return { cleared: rows * cols };
    }
    if (name === "format_range") {
      const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
      const startRow = Number(args.startRow ?? 0), startCol = Number(args.startCol ?? 0);
      const rows = Math.max(1, Number(args.rows ?? 1)), cols = Math.max(1, Number(args.cols ?? 1));
      const r = sh.getRange(startRow, startCol, rows, cols);
      // 记录每格原样式（≤2000 格），用于撤销这次 AI 操作
      const hex = (c: any) => (c?.rgb ? "#" + String(c.rgb).replace(/^#/, "").slice(-6) : null);
      let before: any[] | null = null;
      if (rows * cols <= 2000) {
        before = [];
        for (let ri = 0; ri < rows; ri++) {
          for (let ci = 0; ci < cols; ci++) {
            const cell = sh.getRange(startRow + ri, startCol + ci, 1, 1);
            const st = cell.getCellStyle?.() ?? {};
            before.push({
              r: startRow + ri, c: startCol + ci,
              bold: !!st.bold, italic: !!st.italic, underline: !!st.underline,
              fontSize: st.fontSize ?? null, color: hex(st.color), bg: hex(st.background),
              align: cell.getHorizontalAlignment?.() ?? null, valign: cell.getVerticalAlignment?.() ?? null,
              wrap: !!st.wrap,
            });
          }
        }
      }
      if (typeof args.bold === "boolean") r.setFontWeight?.(args.bold ? "bold" : "normal");
      if (Number.isFinite(Number(args.fontSize))) r.setFontSize?.(Number(args.fontSize));
      if (args.color) r.setFontColor?.(String(args.color));
      if (args.bg) r.setBackgroundColor?.(String(args.bg));
      if (args.align) r.setHorizontalAlignment?.(String(args.align));
      if (before) {
        agentUndoRef.current = () => {
          for (const b of before as any[]) {
            const cell = sh.getRange(b.r, b.c, 1, 1);
            cell.setFontWeight?.(b.bold ? "bold" : "normal");
            cell.setFontStyle?.(b.italic ? "italic" : "normal");
            cell.setFontLine?.(b.underline ? "underline" : "none");
            if (b.fontSize) cell.setFontSize?.(b.fontSize);
            cell.setFontColor?.(b.color);
            cell.setBackgroundColor?.(b.bg);
            if (b.align === "left" || b.align === "center" || b.align === "right") cell.setHorizontalAlignment?.(b.align);
            if (b.valign === "top" || b.valign === "middle" || b.valign === "bottom") cell.setVerticalAlignment?.(b.valign);
            cell.setWrap?.(!!b.wrap);
          }
          dirtyRef.current = true; setDirty(true); setStatus("未保存");
        };
      }
      mark();
      return { formatted: true, undoable: !!before };
    }
    if (name === "sort_range") {
      const sh = sheetByName(args.sheet); if (!sh) throw new Error("工作表不存在");
      const r = sh.getRange(Number(args.startRow ?? 0), Number(args.startCol ?? 0), Math.max(1, Number(args.rows ?? 1)), Math.max(1, Number(args.cols ?? 1)));
      sh.setActiveRange(r);
      const res = await sortSelection(String(args.direction) === "desc" ? "desc" : "asc");
      if (res.sorted) mark();
      return res;
    }
    if (name === "create_sheet") {
      const sh = wb.create(String(args.name || "新表"), Math.max(20, Number(args.rows ?? 200)), Math.max(2, Number(args.cols ?? 26)));
      wb.setActiveSheet?.(sh);
      mark();
      return { created: sh.getSheetName?.() };
    }
    if (name === "switch_sheet") {
      const sh = wb.getSheetByName?.(String(args.name ?? ""));
      if (!sh) throw new Error("工作表不存在");
      wb.setActiveSheet?.(sh);
      return { active: sh.getSheetName?.() };
    }
    if (name === "delete_sheet") {
      const sh = wb.getSheetByName?.(String(args.name ?? ""));
      if (!sh) throw new Error("工作表不存在");
      if ((wb.getSheets?.() ?? []).length <= 1) throw new Error("至少保留一个工作表");
      if (typeof wb.deleteSheet !== "function") throw new Error("当前 Univer 版本不支持此删除接口");
      wb.deleteSheet(sh);
      mark();
      return { deleted: sh.getSheetName?.() };
    }
    if (name === "save") {
      await doSave();
      return { saved: true };
    }
    throw new Error("未知工具：" + name);
  };

  /** 撤销最近一次 AI 写操作：优先命令级 before 快照，其次 Univer undo */
  const agentUndo = useCallback(() => {
    if (agentUndoRef.current) {
      agentUndoRef.current();
      agentUndoRef.current = null;
      showToast("已撤销这次智能操作");
      invalidateMeta();
      return;
    }
    const api = getAPI() as any;
    void api.undo?.();
    showToast("已撤销上一步");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showToast]);

  const runTaskRef = useRef<((id: string, p: any) => Promise<any>) | null>(null);
  const runAgentToolRef = useRef<((name: string, args: any) => Promise<any>) | null>(null);

  /** 新图表的锚点：先放数据区右侧；和同一张表上已有图表（含用户拖过的位置）相交时，
   *  优先往下排，下方放不下再整体往右。避免连续建图时后一张盖住前一张。 */
  const placeChartAnchor = (sheet: any, base: { col: number; row: number }, width: number, height: number) => {
    const sid = String(sheet?.getSheetId?.() ?? "");
    const spanRows = (startRow: number, h: number) => {
      let rows = 1, acc = 0;
      while (acc < h && rows < 500) {
        try { acc += Number(sheet.getRowHeight(startRow + rows - 1) ?? 24); } catch { acc += 24; }
        rows++;
      }
      return Math.max(1, rows - 1);
    };
    const spanCols = (startCol: number, w: number) => {
      let cols = 1, acc = 0;
      while (acc < w && cols < 200) {
        try { acc += Number(sheet.getColumnWidth(startCol + cols - 1) ?? 88); } catch { acc += 88; }
        cols++;
      }
      return Math.max(1, cols - 1);
    };
    const rects = (chartsRef.current[activeKeyRef.current] ?? [])
      .filter((c: any) => !c?.sheetId || c.sheetId === sid)
      .map((c: any) => {
        const a = c?.anchor;
        if (!a || !Number.isFinite(Number(a.col)) || !Number.isFinite(Number(a.row))) return null;
        const c0 = Math.max(0, Number(a.col)), r0 = Math.max(0, Number(a.row));
        const w = Math.max(120, Number(a.width ?? 420)), h = Math.max(80, Number(a.height ?? 260));
        return { c0, r0, c1: c0 + spanCols(c0, w) - 1, r1: r0 + spanRows(r0, h) - 1 };
      })
      .filter(Boolean) as { c0: number; r0: number; c1: number; r1: number }[];
    const hitOf = (c0: number, r0: number, c1: number, r1: number) =>
      rects.find((r) => c0 <= r.c1 && r.c0 <= c1 && r0 <= r.r1 && r.r0 <= r1) ?? null;
    let col = Math.max(0, base.col), row = Math.max(0, base.row);
    const maxBottom = Math.max(row + 400, Number(sheet?.getLastRow?.() ?? 0) + 50);
    for (let i = 0; i < 200; i++) {
      const c1 = col + spanCols(col, width) - 1;
      const r1 = row + spanRows(row, height) - 1;
      const hit = hitOf(col, row, c1, r1);
      if (!hit) return { col, row, width, height };
      const below = hit.r1 + 1;
      if (below + spanRows(below, height) - 1 <= maxBottom) { row = Math.max(row, below); continue; }
      col = Math.max(col, hit.c1 + 1); // 下方放不下：往右挪
      row = Math.max(0, base.row);
    }
    return { col, row, width, height };
  };

  /** 图表任务：直接构建图表模型并加入当前工作簿（不经过 UI 弹窗） */
  const aiCreateChart = (params: any) => {
    const wb = (getAPI() as any).getActiveWorkbook();
    if (!wb) throw new Error("没有打开的工作簿");
    const sheet = params.sheet ? wb.getSheetByName?.(String(params.sheet)) : wb.getActiveSheet?.();
    if (!sheet) throw new Error(`找不到工作表「${params.sheet ?? ""}」`);
    const rg = params.range
      ? parseA1Range(expandWholeRange(String(params.range), sheet))
      : (() => {
          const dr = sheet.getDataRange?.();
          const ir = dr?.getRange?.();
          if (!ir) return null;
          return { row: ir.startRow, col: ir.startColumn, rows: ir.endRow - ir.startRow + 1, cols: ir.endColumn - ir.startColumn + 1 };
        })();
    if (!rg) throw new Error("需要 range，例如 A1:C10；或让工作表有数据区");
    if (rg.rows < 2 || rg.cols < 2) throw new Error("图表区域至少 2 行 2 列（第一行表头、第一列分类）");
    const requestedKind = ["bar", "line", "area", "pie", "doughnut", "scatter", "combo", "heatmap", "bubble"].includes(String(params.kind)) ? String(params.kind) : "bar";
    // 散点图用气泡样式绘制（chartView 里 scatter 会落到柱状图分支）
    const kind = requestedKind === "scatter" ? "bubble" : requestedKind;
    const grouping = params.stack ? "stacked" : (kind === "line" && params.grouping === "clustered" ? "standard" : (params.grouping ?? "clustered"));
    // 列引用统一解析：列名、列字母、1 基序号、0 基序号都接受（相对图表区域的第一列）
    const table = sheet.getRange(rg.row, rg.col, rg.rows, rg.cols).getValues?.() ?? [];
    const headerCells = table[0] ?? [];
    const dataCells = table.slice(1);
    const cellRaw = (v: any) => (v && typeof v === "object" ? v.v : v);
    const colTitle = (rel: number) => String(cellRaw(headerCells[rel]) ?? "").trim();
    const colLetters = Array.from({ length: rg.cols }, (_, i) => colLetter(rg.col + i));
    const colHasNumber = (rel: number) => dataCells.some((row: any[]) => {
      const v = cellRaw(row?.[rel]);
      if (typeof v === "number") return Number.isFinite(v);
      return typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v.replace(/,/g, "")));
    });
    const colCandidates = (ref: any): number[] => {
      if (typeof ref === "number" && Number.isFinite(ref)) {
        const n = Math.round(ref);
        // 0 基相对（原有约定）→ 1 基相对 → 0 基绝对列号 → 1 基绝对列号
        return [n, n - 1, n - rg.col, n - rg.col - 1];
      }
      const text = String(ref ?? "").trim();
      if (!text) return [];
      const out: number[] = [];
      const letters = text.match(/^([A-Za-z]{1,3})列?$/);
      if (letters) {
        const span = parseColSpan(letters[1]);
        if (span) out.push(span[0] - rg.col);
      }
      const low = text.toLowerCase();
      for (let i = 0; i < rg.cols; i++) if (colTitle(i).toLowerCase() === low) out.push(i);
      return out;
    };
    const availableCols = () => Array.from({ length: rg.cols }, (_, i) => `${colLetters[i]}${colTitle(i) ? `（${colTitle(i)}）` : ""}`).join("、");
    const resolveRel = (ref: any, preferNumeric: boolean): number | null => {
      const inRange = [...new Set(colCandidates(ref))].filter((n) => n >= 0 && n < rg.cols);
      if (!inRange.length) return null;
      if (preferNumeric) {
        const numeric = inRange.find((n) => colHasNumber(n));
        if (numeric !== undefined) return numeric;
      }
      return inRange[0];
    };
    const catRaw = params.categoryCol;
    let categoryCol: number | undefined;
    if (catRaw !== undefined && catRaw !== null && String(catRaw).trim() !== "") {
      const rel = resolveRel(catRaw, false);
      if (rel === null) throw new Error(`无法识别分类列「${catRaw}」：可用列名、列字母或序号；当前区域有 ${availableCols()}`);
      categoryCol = rel;
    }
    const rawVals = params.valueCols === undefined || params.valueCols === null || params.valueCols === ""
      ? []
      : (Array.isArray(params.valueCols) ? params.valueCols : [params.valueCols]);
    let valueCols: number[] | undefined;
    if (rawVals.length) {
      const rels = rawVals.map((x: any) => {
        const rel = resolveRel(x, true);
        if (rel === null) throw new Error(`无法识别数值列「${x}」：可用列名、列字母或序号；当前区域有 ${availableCols()}`);
        return rel;
      }).filter((rel: number) => rel !== categoryCol);
      if (!rels.length) throw new Error(`指定的数值列就是分类列（${categoryCol !== undefined ? colLetters[categoryCol] : "?"}）：请另选一列，或省略 valueCols 自动选数值列`);
      valueCols = rels;
    }
    const model = buildChartModel(sheet, {
      kind: kind as any,
      grouping,
      horizontal: kind === "bar" ? !!params.horizontal : false,
      // 标题留空 = 用户没给标题：默认名（“图表”或标题行文字）由 buildChartModel 决定
      title: params.title ? String(params.title) : undefined,
      range: rg,
      categoryCol,
      valueCols,
      aggregate: params.aggregate ?? "sum",
      secondaryAxis: !!params.secondaryAxis,
    } as any);
    if (!model) throw new Error(`没有可用的数值系列：当前区域有 ${availableCols()}；可以指定 valueCols（列名/列字母/序号），或省略让它自动选数值列`);
    model.style = {
      palette: String(params.palette || "office"),
      legend: (params.legend as any) ?? "right",
      dataLabels: !!params.dataLabels,
      subtitle: params.subtitle ? String(params.subtitle) : undefined,
    };
    if (params.smooth || params.dashed || params.area) {
      for (const s of model.series) {
        if (params.smooth) s.smooth = true;
        if (params.dashed) s.dashed = true;
        if (params.area) s.area = true;
      }
    }
    if (params.secondaryAxis) model.secondaryAxis = true;
    model.sheetId = sheet.getSheetId?.() ?? model.sheetId;
    model.sheetName = sheet.getSheetName?.() ?? model.sheetName;
    model.anchor = placeChartAnchor(sheet, { col: Math.max(0, rg.col + rg.cols + 1), row: rg.row }, 720, 420);
    chartsRef.current[activeKey] = [...(chartsRef.current[activeKey] ?? []), model];
    setChartVersion((v) => v + 1);
    markUserEdited();
    return {
      id: model.id,
      title: model.title,
      kind: requestedKind,
      ...(requestedKind === "scatter" ? { note: "散点图按气泡图样式绘制（点大小随数值大小）" } : {}),
      sheet: model.sheetName,
      range: `${colLetter(rg.col)}${rg.row + 1}:${colLetter(rg.col + rg.cols - 1)}${rg.row + rg.rows}`,
      anchor: `${colLetter(model.anchor.col)}${model.anchor.row + 1}`,
    };
  };

  /** 滚动视野到区域/单元格（不改数据） */
  const aiScrollTo = async (params: any) => {
    const wb = (getAPI() as any).getActiveWorkbook();
    if (!wb) throw new Error("没有打开的工作簿");
    const sh = params.sheet ? wb.getSheetByName?.(String(params.sheet)) : wb.getActiveSheet?.();
    if (!sh) throw new Error(`找不到工作表「${params.sheet ?? ""}」`);
    if (params.sheet) wb.setActiveSheet?.(sh);
    let row = Number(params.row ?? NaN);
    let col = Number(params.col ?? NaN);
    if (params.range) {
      const rg = parseA1Range(expandWholeRange(String(params.range), sh));
      if (!rg) throw new Error("range 格式应为 A1:H20（也支持整列 C:C / 整行 3:5）");
      row = rg.row; col = rg.col;
      try { sh.setActiveRange?.(sh.getRange(rg.row, rg.col, rg.rows, rg.cols)); } catch { /* ignore */ }
    }
    if (!Number.isFinite(row)) row = 0;
    if (!Number.isFinite(col)) col = 0;
    sh.scrollToCell?.(row, col);
    await new Promise((r) => setTimeout(r, 300));
    const vr = sh.getVisibleRange?.();
    return {
      sheet: sh.getSheetName?.(),
      row, col,
      visible: vr ? `${colLetter(vr.startColumn)}${vr.startRow + 1}:${colLetter(vr.endColumn)}${vr.endRow + 1}` : null,
    };
  };

  const aiUpdateChart = (params: any) => {
    const list = chartsRef.current[activeKey] ?? [];
    const id = String(params.id ?? "");
    const hit = id ? list.find((c: any) => c.id === id) : list[list.length - 1];
    if (!hit) throw new Error(id ? `找不到图表「${id}」` : "当前没有图表");
    if (params.title) hit.title = String(params.title);
    const style = { ...(hit.style ?? {}) };
    if (params.legend) style.legend = String(params.legend);
    if (params.palette) style.palette = String(params.palette);
    if (typeof params.dataLabels === "boolean") style.dataLabels = params.dataLabels;
    if (params.subtitle) style.subtitle = String(params.subtitle);
    hit.style = style;
    setChartVersion((v) => v + 1);
    markUserEdited();
    return { id: hit.id, title: hit.title, style };
  };

  const aiListCharts = () => (chartsRef.current[activeKey] ?? []).map((c: any) => ({
    id: c.id, title: c.title, kind: c.kind, sheet: c.sheetName,
    range: c.range ? `${colLetter(c.range.startCol)}${c.range.startRow + 1}:${colLetter(c.range.endCol)}${c.range.endRow + 1}` : null,
  }));

  const aiDeleteChart = (id: string) => {
    const list = chartsRef.current[activeKey] ?? [];
    const doomed = list.find((c: any) => c.id === id);
    if (!doomed) throw new Error(`找不到图表「${id}」`);
    if (doomed.source === "imported" && doomed.rawPath) {
      chartRawRef.current[activeKey] = dropImportedChartRaw(chartRawRef.current[activeKey] ?? [], String(doomed.rawPath));
    }
    chartsRef.current[activeKey] = list.filter((c: any) => c.id !== id);
    setChartVersion((v) => v + 1);
    markUserEdited();
    return { deleted: id, remaining: chartsRef.current[activeKey].length };
  };

  /** 任务层：模型选任务，宿主组装已有函数执行（AI能力设计 §26） */
  const runTask = async (taskId: string, params: any): Promise<any> => {
    const p = params ?? {};
    switch (taskId) {
      case "find": return runAgentTool("data_op", { action: "find", sheet: p.sheet, range: p.range, query: p.query });
      case "switch-sheet": return runAgentTool("sheet_op", { action: "activate", name: p.name });
      case "new-workbook": { onNewRef.current?.(); return { created: true }; }
      case "switch-workbook": return runAgentTool("workbook_op", { action: "switch", name: p.name });
      case "formula-evaluate": return runAgentTool("formula_op", { action: "evaluate", formula: p.formula, sheet: p.sheet });
      case "screenshot": return runAgentTool("screenshot", { target: p.target ?? "viewport", purpose: p.purpose });
      case "describe": return runAgentTool("data_op", { action: "describe", sheet: p.sheet, range: p.range });
      case "summary": return runAgentTool("summary_op", { ...p });
      case "filter-on": return runAgentTool("data_op", { action: "filter-on", sheet: p.sheet, range: p.range });
      case "filter-off": return runAgentTool("data_op", { action: "filter-off", sheet: p.sheet });
      case "filter-set": return runAgentTool("data_op", { action: "filter-set", sheet: p.sheet, column: p.column, values: p.values, blank: p.blank });
      case "filter-clear": return runAgentTool("data_op", { action: "filter-clear", sheet: p.sheet });
      case "dedup": return runAgentTool("data_op", { action: "dedup", sheet: p.sheet, range: p.range, remove: p.remove });
      case "date-extract": return runAgentTool("data_op", { action: "date-extract", sheet: p.sheet, column: p.column, range: p.range, mode: p.mode, position: p.position });
      case "beautify": return runAgentTool("format_op", { action: "beautify", sheet: p.sheet, range: p.range });
      case "freeze": return runAgentTool("view_op", { action: "freeze", sheet: p.sheet, rows: p.rows, cols: p.cols, mode: p.mode });
      case "sort": return runAgentTool("data_op", { action: "sort", sheet: p.sheet, range: p.range, direction: p.direction });
      case "text2num": return runAgentTool("data_op", { action: "text2num", sheet: p.sheet, range: p.range });
      case "format-style": return runAgentTool("format_op", { action: "style", sheet: p.sheet, range: p.range, style: p.style ?? {} });
      case "merge": return runAgentTool("format_op", { action: "merge", sheet: p.sheet, range: p.range });
      case "resize": return runAgentTool("view_op", { action: "resize", sheet: p.sheet, target: p.target, range: p.range, index: p.index, size: p.size, auto: p.auto });
      case "write-range": return runAgentTool("range_op", { action: "write", sheet: p.sheet, startRow: p.startRow, startCol: p.startCol, values: p.values });
      case "formula-write": return runAgentTool("formula_op", { action: "write", sheet: p.sheet, range: p.range, formula: p.formula });
      case "new-sheet": return runAgentTool("sheet_op", { action: "create", name: p.name, rows: p.rows, cols: p.cols });
      case "rename-sheet": return runAgentTool("sheet_op", { action: "rename", from: p.from, to: p.to });
      case "delete-sheet": return runAgentTool("sheet_op", { action: "delete", name: p.name });
      case "save": return runAgentTool("file_op", { action: "save" });
      case "chart-create": return aiCreateChart(p);
      case "chart-list": return { charts: aiListCharts() };
      case "chart-update": return aiUpdateChart(p);
      case "conditional-format": {
        const action = String(p.action ?? "highRed");
        const api2 = getAPI() as any;
        const wb2 = api2.getActiveWorkbook();
        if (p.sheet || p.range) {
          const sh2 = p.sheet ? wb2.getSheetByName?.(String(p.sheet)) : wb2.getActiveSheet?.();
          if (!sh2) throw new Error("工作表不存在");
          wb2.setActiveSheet?.(sh2);
          if (p.range) {
            const rg2 = parseA1Range(String(p.range));
            if (!rg2) throw new Error("range 格式应为 A1:C10");
            sh2.setActiveRange?.(sh2.getRange(rg2.row, rg2.col, rg2.rows, rg2.cols));
          }
        }
        if (action === "clear") { clearColorScale(); return { cleared: true }; }
        // 只有选区里确实有数值时才会真的改格子；没有就不报 undoable，免得撤销按钮撤掉用户上一步
        const hasNums = !!(selectionNumeric()?.nums ?? []).some((row: any[]) => (row ?? []).some((v) => typeof v === "number"));
        runUndoGrouped(() => colorScale(action === "highGreen" ? "highGreen" : "highRed"));
        return { applied: action === "highGreen" ? "highGreen" : "highRed", ...(hasNums ? { undoable: true } : {}) };
      }
      case "view": return runAgentTool("view_op", { ...p });
      case "rows-cols": return runAgentTool("range_op", { ...p });
      case "format-paint": return runAgentTool("format_op", { action: "paint", ...p });
      case "sql-query": {
        const api3 = getAPI() as any;
        const wb3 = api3.getActiveWorkbook();
        const sh3 = p.sheet ? wb3.getSheetByName?.(String(p.sheet)) : wb3.getActiveSheet?.();
        if (!sh3) throw new Error("工作表不存在");
        let rg3 = p.range ? parseA1Range(String(p.range)) : (() => {
          const dr = sh3.getDataRange?.();
          const ir = dr?.getRange?.();
          return ir ? { row: ir.startRow, col: ir.startColumn, rows: ir.endRow - ir.startRow + 1, cols: ir.endColumn - ir.startColumn + 1 } : null;
        })();
        if (!rg3) throw new Error("当前工作表没有数据区");
        // 读整个已用区域（分块，避免一次卡住主线程）；确实有上限时明确告诉模型
        const SQL_ROW_CAP = 100000;
        const SQL_CELL_CAP = 2000000;
        const totalDataRows = Math.max(0, rg3.rows - 1);
        const capRows = Math.max(2, Math.min(SQL_ROW_CAP + 1, Math.floor(SQL_CELL_CAP / Math.max(1, rg3.cols))));
        const wanted = Math.min(rg3.rows, capRows);
        const vals3: any[][] = [];
        for (let off = 0; off < wanted; off += 2000) {
          const n = Math.min(2000, wanted - off);
          const chunk = sh3.getRange(rg3.row + off, rg3.col, n, rg3.cols).getValues?.() ?? [];
          vals3.push(...chunk);
          if (off + 2000 < wanted) await new Promise((r) => setTimeout(r, 0));
        }
        if (vals3.length < 2) throw new Error("至少需要表头 + 一行数据");
        const headers3 = vals3[0].map((c: any, i: number) => String(c && typeof c === "object" ? c.v ?? "" : c ?? "").trim() || `列${i + 1}`);
        const rows3 = vals3.slice(1).map((r: any[]) => r.map((c: any) => (c && typeof c === "object" ? c.v ?? null : c ?? null)));
        const store = new DataStore();
        try {
          await store.start(headers3);
          for (let i = 0; i < rows3.length; i += 2000) await store.append(rows3.slice(i, i + 2000));
          await store.finish();
          const res = await store.query(String(p.sql ?? ""), 0, Math.min(200, Math.max(1, Number(p.limit ?? 50))));
          const truncated = totalDataRows > rows3.length;
          return {
            columns: res.columns, rows: res.rows, hasMore: res.hasMore, totalRows: rows3.length,
            ...(truncated
              ? { truncated: true, rowsAvailable: totalDataRows, note: `表里共 ${totalDataRows} 行数据，本次只载入前 ${rows3.length} 行（上限 ${SQL_ROW_CAP} 行 / ${SQL_CELL_CAP} 格）；统计结果不含其余 ${totalDataRows - rows3.length} 行` }
              : {}),
          };
        } finally {
          void store.close();
        }
      }
      case "group": {
        const action = String(p.action ?? "create");
        const list = groupsOf();
        if (action === "create") {
          const kind: "row" | "col" = p.kind === "col" ? "col" : "row";
          const rg = p.range ? parseA1Range(String(p.range)) : null;
          const start = Number.isFinite(Number(p.start)) ? Math.max(0, Number(p.start)) : (rg ? (kind === "row" ? rg.row : rg.col) : NaN);
          const count = Math.max(1, Math.min(2000, Number(p.count ?? (rg ? (kind === "row" ? rg.rows : rg.cols) : 1))));
          if (!Number.isFinite(start)) throw new Error("需要 range 或 start");
          const id = `g-${Date.now().toString(36)}`;
          const label = kind === "row" ? `第 ${start + 1}-${start + count} 行` : `第 ${colLetter(start)}-${colLetter(start + count - 1)} 列`;
          const g = { id, kind, start, count, label, collapsed: false, sheetId: activeSheetId() };
          saveGroups([...list, g]);
          return { id, kind, start, count, label };
        }
        if (action === "toggle" || action === "remove") {
          const id = String(p.id ?? "");
          if (!list.some((x) => x.id === id)) throw new Error(`找不到分组「${id}」`);
          if (action === "toggle") toggleGroup(id); else removeGroup(id);
          return { [action]: id };
        }
        throw new Error(`未知分组操作：${action}`);
      }
      case "toc-create": {
        const r = await buildToc();
        if (!r) throw new Error("生成目录失败");
        return r;
      }
      case "chart-delete": return aiDeleteChart(String(p.id ?? ""));
      case "animate-create": {
        const spec = createAnim(
          String(p.kind ?? "sine") as any,
          String(p.title ?? "动画"),
          p.params ?? {},
          { col: p.col ?? 8, row: p.row ?? 2, width: p.width ?? 520, height: p.height ?? 320 },
          activeSheetId(),
        );
        animationsRef.current[activeKey] = [...(animationsRef.current[activeKey] ?? []), spec];
        setAnimVersion((v) => v + 1);
        markUserEdited();
        return { id: spec.id, title: spec.title, kind: spec.kind };
      }
      case "animate-list": return { animations: (animationsRef.current[activeKey] ?? []).map((a) => ({ id: a.id, title: a.title, kind: a.kind })) };
      case "page-create": {
        const pg = createPage(String(p.title ?? "页面"), String(p.html ?? "").trim() || BLANK_PAGE_HTML);
        pagesRef.current[activeKey] = [...(pagesRef.current[activeKey] ?? []), pg];
        setPagesVersion((v) => v + 1);
        markPagesEdited();
        savePagesNow();
        return { id: pg.id, title: pg.title };
      }
      case "page-list": return { pages: (pagesRef.current[activeKey] ?? []).map((p) => ({ id: p.id, title: p.title })) };
      case "page-update": {
        const id = String(p.id ?? "");
        const list = pagesRef.current[activeKey] ?? [];
        const hit = list.find((x) => x.id === id);
        if (!hit) throw new Error(`找不到页面「${id}」`);
        if (p.title) hit.title = String(p.title);
        if (p.html) hit.html = String(p.html);
        hit.updatedAt = Date.now();
        setPagesVersion((v) => v + 1);
        markPagesEdited();
        savePagesNow();
        return { id: hit.id, title: hit.title, updated: true };
      }
      case "page-open": {
        const id = String(p.id ?? "");
        const hit = (pagesRef.current[activeKey] ?? []).find((x) => x.id === id);
        if (!hit) throw new Error(`找不到页面「${id}」`);
        openPage(id);
        return { opened: hit.title };
      }
      case "page-delete": {
        const id = String(p.id ?? "");
        const list = pagesRef.current[activeKey] ?? [];
        if (!list.some((x) => x.id === id)) throw new Error(`找不到页面「${id}」`);
        pagesRef.current[activeKey] = list.filter((x) => x.id !== id);
        if (activePageId === id) openPage(null);
        setPagesVersion((v) => v + 1);
        markPagesEdited();
        savePagesNow();
        return { deleted: id };
      }
      case "animate-delete": {
        const id = String(p.id ?? "");
        const list = animationsRef.current[activeKey] ?? [];
        if (!list.some((a) => a.id === id)) throw new Error(`找不到动画「${id}」`);
        animationsRef.current[activeKey] = list.filter((a) => a.id !== id);
        setAnimVersion((v) => v + 1);
        markUserEdited();
        return { deleted: id };
      }
      case "scroll-to": return aiScrollTo(p);
      default: throw new Error(`未知任务「${taskId}」；可用任务见任务目录。`);
    }
  };

  runTaskRef.current = runTask;
  runAgentToolRef.current = runAgentTool;

  const onNew = async () => {
    await captureActive();
    const n = blankName(docsRef.current.map((d) => d.name));
    const doc: Doc = { key: docKeyFor(null), name: n, ref: null, snapshot: blankSnapshot(), dirty: false, pivotCount: 0, pivotSheets: [] };
    syncDocs([...docsRef.current, doc]);
    applyDoc(doc);
    logEvent({ type: "file.new", actor: "user", action: "新建工作簿", doc: n });
  };
  onNewRef.current = onNew;

  const onText2Num = () => {
    const { changed } = runUndoGrouped(() => textToNumbers());
    if (changed > 0) { dirtyRef.current = true; setDirty(true); setStatus("未保存"); showToast(`已转换 ${changed} 个文本为数值`); }
    else showToast("选中区域没有可转换的文本数字");
  };

  const onToggleFilter = async () => {
    const api = getAPI() as any;
    try {
      const ok = await api.executeCommand("sheet.command.smart-toggle-filter");
      if (!ok) showToast("请先选中数据区域（含表头行）");
    } catch {
      showToast("筛选不可用");
    }
  };

  const onSort = async (dir: "asc" | "desc") => {
    const r = await sortSelection(dir);
    if (r.message) showToast(r.message);
    else if (r.sorted) {
      dirtyRef.current = true; setDirty(true); setStatus("未保存");
      showToast(`已按活动列${dir === "asc" ? "升" : "降"}序排列 ${r.rows} 行${r.skippedHeader ? "（表头未动）" : ""}`);
    }
  };

  const chartStyle = (): ChartStyle => ({
    palette: chartPalette, colors: CHART_PALETTES[chartPalette],
    legend: chartLegend, legendInside: chartLegend === "leftTop" || chartLegend === "rightTop",
    legendBorder: chartLegendBorder,
    dataLabels: chartDataLabels, dataLabelPosition: chartDataLabelPos,
    dataLabelDecimals: chartLabelDecimals, dataLabelFormat: chartLabelFormat,
    barDataLabels: chartBarDataLabels, barDataLabelPosition: chartBarLabelPos,
    barDataLabelDecimals: chartBarLabelDecimals, barDataLabelFormat: chartBarLabelFormat,
    lineDataLabels: chartLineDataLabels, lineDataLabelPosition: chartLineLabelPos,
    lineDataLabelDecimals: chartLineLabelDecimals, lineDataLabelFormat: chartLineLabelFormat,
    axisFormat: chartAxisFormat, axisDecimals: chartAxisDecimals,
    axis2Format: chartAxis2Format, axis2Decimals: chartAxis2Decimals,
    showAxisXValues: chartShowAxisX, showAxisYValues: chartShowAxisY, showAxisY2Values: chartShowAxisY2,
    showAxisTitles: chartShowAxisTitles, linkLabelAxisFormat: chartLinkFormat,
    showAxisXTitle: chartShowAxisXTitle, showAxisYTitle: chartShowAxisYTitle, showAxisY2Title: chartShowAxisY2Title,
    axisX: chartAxisX.trim() || undefined, axisY: chartAxisY.trim() || undefined,
    axisY2: chartAxisY2.trim() || undefined,
    seriesNames: chartSeriesLabels.length ? chartSeriesLabels : undefined,
    subtitle: chartSubtitle.trim() || undefined,
  });



  const toggleComboAxes = () => {
    // 左右轴连同标题/数值格式/小数位一起交换，切换后配置跟着系列走
    const y = chartAxisY, y2 = chartAxisY2;
    const f = chartAxisFormat, f2 = chartAxis2Format;
    const d = chartAxisDecimals, d2 = chartAxis2Decimals;
    const showY = chartShowAxisY, showY2 = chartShowAxisY2;
    const titleY = chartShowAxisYTitle, titleY2 = chartShowAxisY2Title;
    setChartComboSwap((v) => !v);
    setChartAxisY(y2);
    setChartAxisY2(y);
    setChartAxisFormat(f2);
    setChartAxis2Format(f);
    setChartAxisDecimals(d2);
    setChartAxis2Decimals(d);
    setChartShowAxisY(showY2);
    setChartShowAxisY2(showY);
    setChartShowAxisYTitle(titleY2);
    setChartShowAxisY2Title(titleY);
  };

  const readChartFields = (text: string, sourceName?: string, autoSelect = true) => {
    const rg = parseA1Range(text);
    if (!rg) { showToast("数据范围格式应为 A1:C5"); return false; }
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const sheet = (sourceName ? wb?.getSheetByName?.(sourceName) : null) ?? wb?.getActiveSheet?.();
      const rng = sheet.getRange(rg.row, rg.col, rg.rows, rg.cols);
      // 用原始数值判断字段类型：带百分比 / 日期 / 时长格式的列也是数值列（显示文本判断不了）
      const values = rangeRawValues(rng);
      const display = rng.getDisplayValues?.() ?? values;
      const rows = values.length, cols = values[0]?.length ?? 0;
      // 和 buildChartModel 同一套标题行判定：选区上方是合并大标题时，字段名取真正的表头行
      const title = detectTitleRow(values);
      const titleStart = title.titleRow ? 1 : 0;
      const body = titleStart ? values.slice(1) : values;
      const bodyDisplay = titleStart ? display.slice(1) : display;
      const isText = (v: any) => v !== null && v !== undefined && v !== "" && !Number.isFinite(Number(v));
      const headerRow = body.length > 1 && body[0].some((v: any) => v !== null && v !== "") && body[0].every(isText);
      const dataStart = titleStart + (headerRow ? 1 : 0);
      const fields: ChartField[] = Array.from({ length: cols }, (_, c) => {
        const name = headerRow ? String(bodyDisplay[0]?.[c] ?? `第${colLetter(rg.col + c)}列`) : `第${colLetter(rg.col + c)}列`;
        const hasNumbers = Array.from({ length: rows - dataStart }, (_, r) => values[r + dataStart]?.[c]).some((v) => {
          if (typeof v === "number") return Number.isFinite(v);
          if (typeof v === "string" && v.trim() !== "") return Number.isFinite(Number(v.replace(/,/g, "")));
          return false;
        });
        // 日期格式的列能取到数值，但默认不当数值系列（画出来是序列号），和建图时的自动选列保持一致
        const numeric = hasNumbers && !isDateNumberFormat(columnNumberFormat(sheet, rg.row, rg.col, dataStart, rows, c));
        return { name, numeric };
      });
      const cat = fields.findIndex((f) => !f.numeric);
      const catIndex = cat >= 0 ? cat : null;
      const vals = fields.map((f, i) => f.numeric && i !== catIndex ? i : -1).filter((i) => i >= 0);
      setChartRangeObj(rg);
      setChartRangeText(text);
      setChartFields(fields);
      if (autoSelect) {
        const selected = vals.length ? vals : fields.map((_, i) => i).filter((i) => i !== catIndex);
        setChartCategoryCol(catIndex);
        setChartValueCols(selected);
        // 全是文本/分类值时聚合会自动降级为计数，直接开启聚合更符合预期
        if (catIndex != null && selected.length && selected.every((i) => !fields[i]?.numeric)) setChartAggregate(true);
      } else {
        setChartCategoryCol(null);
        setChartValueCols([]);
      }
      return true;
    } catch {
      showToast("读取数据区失败");
      return false;
    }
  };

  const computeExpandedChartRange = (): string | null => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      const sel = sheet?.getSelection?.()?.getActiveRange?.();
      const data = sheet?.getDataRange?.();
      if (!sel || !data) return null;
      const values: any[][] = data.getValues?.() ?? [];
      const rows = values.length, cols = values[0]?.length ?? 0;
      if (!rows || !cols) return null;
      const dr = data.getRow?.() ?? 0, dc = data.getColumn?.() ?? 0;
      const empty = (v: any) => v === null || v === undefined || String(v).trim() === "";
      const anyInRow = (r: number, c0: number, c1: number) => {
        for (let c = Math.max(0, c0); c <= Math.min(cols - 1, c1); c++) if (!empty(values[r]?.[c])) return true;
        return false;
      };
      const anyInCol = (c: number, r0: number, r1: number) => {
        for (let r = Math.max(0, r0); r <= Math.min(rows - 1, r1); r++) if (!empty(values[r]?.[c])) return true;
        return false;
      };
      let r0 = Math.max(0, sel.getRow() - dr);
      let c0 = Math.max(0, sel.getColumn() - dc);
      let r1 = Math.min(rows - 1, r0 + Math.max(1, sel.getHeight?.() ?? 1) - 1);
      let c1 = Math.min(cols - 1, c0 + Math.max(1, sel.getWidth?.() ?? 1) - 1);
      if (!anyInRow(r0, c0, c1) && !anyInCol(c0, r0, r1)) { r0 = 0; c0 = 0; r1 = rows - 1; c1 = cols - 1; }
      let changed = true;
      while (changed) {
        changed = false;
        if (r0 > 0 && anyInRow(r0 - 1, c0, c1)) { r0--; changed = true; }
        if (r1 < rows - 1 && anyInRow(r1 + 1, c0, c1)) { r1++; changed = true; }
        if (c0 > 0 && anyInCol(c0 - 1, r0, r1)) { c0--; changed = true; }
        if (c1 < cols - 1 && anyInCol(c1 + 1, r0, r1)) { c1++; changed = true; }
      }
      return `${colLetter(dc + c0)}${dr + r0 + 1}:${colLetter(dc + c1)}${dr + r1 + 1}`;
    } catch { return null; }
  };

  const expandChartRange = () => {
    const text = computeExpandedChartRange();
    if (!text) { showToast("当前没有可扩展的数据"); return; }
    readChartFields(text, undefined, false);
    setChartCategoryCol(null);
    setChartValueCols([]);
    setChartComboSwap(false);
    showToast(`数据范围已扩展为 ${text}，请选择分类轴和数值系列`);
  };


  const insertChart = () => {
    try {
      const rg = parseA1Range(chartRangeText);
      if (!rg) { showToast("数据范围格式应为 A1:C5"); return; }
      if (!chartRangeObj || rg.row !== chartRangeObj.row || rg.col !== chartRangeObj.col || rg.rows !== chartRangeObj.rows || rg.cols !== chartRangeObj.cols) {
        showToast("数据范围已修改，请先点「读取」");
        return;
      }
      const wb = (getAPI() as any).getActiveWorkbook();
      const sheet = (chartSourceSheetName ? wb?.getSheetByName?.(chartSourceSheetName) : null) ?? wb?.getActiveSheet?.();
      const model = buildChartModel(sheet, {
        kind: chartKind,
        grouping: chartKind === "line" && chartGrouping === "clustered" ? "standard" : chartGrouping,
        horizontal: chartKind === "bar" ? chartHorizontal : false,
        // 标题留空 = 用户没给标题：默认名（“图表”或标题行文字）由 buildChartModel 决定
        title: chartTitle.trim() || undefined,
        range: rg,
        categoryCol: chartCategoryCol,
        valueCols: chartKind === "combo" ? chartValueCols.slice(0, 2) : chartValueCols,
        aggregate: chartAggregate,
        secondaryAxis: chartKind === "combo" && chartValueCols.length > 1,
        comboSwap: chartKind === "combo" ? chartComboSwap : undefined,
      });
      if (!model) { showToast("请至少选择一个数值系列"); return; }
      model.series = model.series.map((s, i) => chartSeriesLabels[i]?.trim() ? { ...s, name: chartSeriesLabels[i].trim() } : s);
      model.style = chartStyle();
      // 新建（非编辑、非单独 Sheet）：避让同一张表上已有的图表；编辑时保留用户拖动的位置
      if (!editingChartId && !chartSeparateSheet) {
        const base = model.anchor ?? { col: rg.col + rg.cols + 1, row: rg.row, width: 480, height: 300 };
        model.anchor = placeChartAnchor(sheet, { col: Number(base.col), row: Number(base.row) }, Number(base.width ?? 480), Number(base.height ?? 300));
      }
      if (editingChartId) {
        const list = chartsRef.current[activeKey] ?? [];
        const old = list.find((c) => c.id === editingChartId);
        if (!old) { showToast("图表已不存在"); setShowChart(false); return; }
        let hostInfo = "";
        let targetSheet: any = null;
        if (chartSeparateSheet) {
          let name = "图表";
          if (wb.getSheetByName?.(name)) { let i = 1; while (wb.getSheetByName?.(`图表_${i}`)) i++; name = `图表_${i}`; }
          targetSheet = wb.insertSheet?.(name);
          if (!targetSheet) { showToast("创建图表 Sheet 失败"); return; }
          hostInfo = `「${name}」`;
        }
        const updated = {
          ...old, title: model.title, kind: model.kind, horizontal: model.horizontal,
          grouping: model.grouping, series: model.series, range: model.range, style: model.style,
          secondaryAxis: model.secondaryAxis,
          aggregateFunc: model.aggregateFunc,
          sourceSheetName: model.sourceSheetName,
          sourceSheetId: model.sourceSheetId ?? old.sourceSheetId,
          sheetId: targetSheet ? targetSheet.getSheetId?.() ?? old.sheetId : old.sheetId,
          sheetName: targetSheet ? targetSheet.getSheetName?.() ?? old.sheetName : old.sheetName,
          anchor: targetSheet ? { col: 0, row: 0, width: 720, height: 420 } : old.anchor,
          edited: old.source === "imported" ? true : old.edited,
        };
        chartsRef.current[activeKey] = list.map((c) => c.id === editingChartId ? updated : c);
        if (targetSheet) {
          try { targetSheet.setActiveRange?.(targetSheet.getRange(0, 0)); } catch { /* ignore */ }
          wb.setActiveSheet?.(targetSheet);
        }
        setChartVersion((v) => v + 1);
        setShowChart(false);
        setEditingChartId(null);
        markUserEdited();
        showToast(hostInfo ? `图表已移到${hostInfo}` : "已更新图表");
        return;
      }
      let hostInfo = "";
      if (chartSeparateSheet && !editingChartId) {
        let name = "图表";
        if (wb.getSheetByName?.(name)) { let i = 1; while (wb.getSheetByName?.(`图表_${i}`)) i++; name = `图表_${i}`; }
        const target = wb.insertSheet?.(name);
        if (!target) { showToast("创建图表 Sheet 失败"); return; }
        model.sheetId = target.getSheetId?.() ?? model.sheetId;
        model.sheetName = name;
        model.anchor = { col: 0, row: 0, width: 720, height: 420 };
        try { target.setActiveRange?.(target.getRange(0, 0)); } catch { /* ignore */ }
        wb.setActiveSheet?.(target);
        hostInfo = `「${name}」`;
      }
      chartsRef.current[activeKey] = [...(chartsRef.current[activeKey] ?? []), model];
      setChartVersion((v) => v + 1);
      setShowChart(false);
      markUserEdited();
      showToast(hostInfo ? `已在${hostInfo}插入图表` : `已插入图表（${colLetter(model.anchor.col)}${model.anchor.row + 1}）`);
    } catch {
      showToast("插入图表失败");
    }
  };

  const openChartModal = () => {
    if (activeDocIsSparse()) {
      showToast("稀疏模式暂不支持图表：图表需要完整数据范围；大文件图表应走原生计算");
      return;
    }
    const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
    const rng = sheet?.getSelection?.()?.getActiveRange?.();
    if (!rng) { showToast("请先选中数据区"); return; }
    setEditingChartId(null);
    setChartKind("bar");
    setChartGrouping("clustered");
    setChartHorizontal(false);
    // 标题留空 = 用户没给标题（输入框有 placeholder 兜底）；默认名“图表”由 buildChartModel 决定
    setChartTitle("");
    setChartSubtitle("");
    setChartSeriesLabels([]);
    setChartPalette("office");
    setChartLegend("right");
    setChartDataLabels(false);
    setChartDataLabelPos("top");
    setChartLabelDecimals(2);
    setChartLabelFormat("raw");
    setChartBarDataLabels(false);
    setChartBarLabelPos("top");
    setChartBarLabelDecimals(2);
    setChartBarLabelFormat("raw");
    setChartLineDataLabels(false);
    setChartLineLabelPos("top");
    setChartLineLabelDecimals(2);
    setChartLineLabelFormat("raw");
    setChartAxisFormat("raw");
    setChartAxisDecimals(2);
    setChartAxis2Format("raw");
    setChartAxis2Decimals(2);
    setChartShowAxisX(true);
    setChartShowAxisY(true);
    setChartShowAxisY2(true);
    setChartShowAxisTitles(true);
    setChartLinkFormat(true);
    setChartShowAxisXTitle(true);
    setChartShowAxisYTitle(true);
    setChartShowAxisY2Title(true);
    setChartLegendBorder(false);
    setChartTab("data");
    setChartAxisX("");
    setChartAxisY("");
    setChartAxisY2("");
    setChartComboSwap(false);
    setChartRangeText("");
    setChartRangeObj(null);
    setChartFields([]);
    setChartCategoryCol(null);
    setChartValueCols([]);
    setChartAggregate(true);
    setChartSeparateSheet(false);
    try {
      setChartSourceSheetName(sheet.getSheetName?.() ?? "");
      const vals = rng.getValues?.() ?? [];
      const rows = vals.length, cols = vals[0]?.length ?? 1;
      let text = `${colLetter(rng.getColumn())}${rng.getRow() + 1}:${colLetter(rng.getColumn() + cols - 1)}${rng.getRow() + rows}`;
      if ((rng.getHeight?.() ?? rows) === 1 && (rng.getWidth?.() ?? cols) === 1) {
        text = computeExpandedChartRange() ?? text;
      }
      readChartFields(text);
    } catch { /* ignore */ }
    setShowChart(true);
  };

  const openEditChart = (chart: any) => {
    setEditingChartId(chart.id);
    setChartKind(chart.kind);
    setChartGrouping(chart.grouping === "standard" ? "clustered" : chart.grouping || "clustered");
    setChartHorizontal(!!chart.horizontal);
    setChartTitle(chart.title || "");
    setChartSubtitle(chart.style?.subtitle ?? "");
    setChartSeriesLabels(chart.style?.seriesNames?.length ? [...chart.style.seriesNames] : (chart.series ?? []).map((x: any) => x.name || ""));
    setChartPalette((chart.style?.palette as any) ?? "office");
    setChartLegend((chart.style?.legend as any) ?? "right");
    setChartDataLabels(!!chart.style?.dataLabels);
    setChartDataLabelPos(chart.style?.dataLabelPosition ?? "top");
    setChartLabelDecimals(Number(chart.style?.dataLabelDecimals ?? 2));
    setChartLabelFormat(chart.style?.dataLabelFormat ?? "raw");
    setChartBarDataLabels(!!(chart.style?.barDataLabels ?? chart.style?.dataLabels));
    setChartBarLabelPos(chart.style?.barDataLabelPosition ?? chart.style?.dataLabelPosition ?? "top");
    setChartBarLabelDecimals(Number(chart.style?.barDataLabelDecimals ?? chart.style?.dataLabelDecimals ?? 2));
    setChartBarLabelFormat(chart.style?.barDataLabelFormat ?? chart.style?.dataLabelFormat ?? "raw");
    setChartLineDataLabels(!!(chart.style?.lineDataLabels ?? chart.style?.dataLabels));
    setChartLineLabelPos(chart.style?.lineDataLabelPosition ?? chart.style?.dataLabelPosition ?? "top");
    setChartLineLabelDecimals(Number(chart.style?.lineDataLabelDecimals ?? chart.style?.dataLabelDecimals ?? 2));
    setChartLineLabelFormat(chart.style?.lineDataLabelFormat ?? chart.style?.dataLabelFormat ?? "raw");
    setChartAxisFormat(chart.style?.axisFormat ?? "raw");
    setChartAxisDecimals(Number(chart.style?.axisDecimals ?? 2));
    setChartAxis2Format(chart.style?.axis2Format ?? "raw");
    setChartAxis2Decimals(Number(chart.style?.axis2Decimals ?? 2));
    setChartShowAxisX(chart.style?.showAxisXValues !== false);
    setChartShowAxisY(chart.style?.showAxisYValues !== false);
    setChartShowAxisY2(chart.style?.showAxisY2Values !== false);
    setChartShowAxisTitles(chart.style?.showAxisTitles !== false);
    setChartLinkFormat(chart.style?.linkLabelAxisFormat !== false);
    setChartShowAxisXTitle(chart.style?.showAxisXTitle !== false);
    setChartShowAxisYTitle(chart.style?.showAxisYTitle !== false);
    setChartShowAxisY2Title(chart.style?.showAxisY2Title !== false);
    setChartLegendBorder(!!chart.style?.legendBorder);
    setChartComboSwap(chart.kind === "combo" && (
      chart.series?.[0]?.axis === "secondary" || (chart.series?.[0]?.type === "line" && chart.series?.[1]?.type === "bar")
    ));
    setChartTab("data");
    setChartAggregate(!!chart.aggregate);
    setChartAxisX(chart.style?.axisX ?? "");
    setChartAxisY(chart.style?.axisY ?? "");
    setChartAxisY2(chart.style?.axisY2 ?? "");
    // 数据来源表：优先按 sourceSheetId 解析当前名字（记录万一过期也不至于读错表），没有 id 再用缓存的名字
    let srcName = chart.sourceSheetName || "";
    if (chart.sourceSheetId) {
      try {
        const srcSheet = (getAPI() as any).getActiveWorkbook()?.getSheetBySheetId?.(chart.sourceSheetId);
        if (srcSheet) srcName = String(srcSheet.getSheetName?.() ?? srcName);
      } catch { /* ignore */ }
    }
    setChartSourceSheetName(srcName);
    setChartSeparateSheet(false);
    const text = chart.range ? rangeText(chart.range) : "";
    if (text) readChartFields(text, srcName);
    else setChartRangeText("");
    if (chart.range) {
      setChartCategoryCol(chart.range.categoriesCol != null ? chart.range.categoriesCol - chart.range.startCol : null);
      const relCols = chart.range.valueCols.map((c: number) => c - chart.range.startCol);
      setChartValueCols(chart.kind === "combo" ? relCols.slice(0, 2) : relCols);
    }
    setShowChart(true);
  };

  /** 把所有图表复制到「图表集合」：按来源表从上到下，同表图表从左到右 */
  const collectCharts = () => {
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      if (!wb) return;
      const collectionName = "图表集合";
      const existing = wb.getSheetByName?.(collectionName);
      const existingId = existing?.getSheetId?.();
      const all = chartsRef.current[activeKey] ?? [];
      const sourceCharts = all.filter((c) => c.sheetId !== existingId);
      const sheets = (wb.getSheets?.() ?? []).filter((s: any) => s.getSheetId?.() !== existingId);

      const clones: any[] = [];
      let cursor = 1, section = 0;
      for (const sh of sheets) {
        const sid = sh.getSheetId?.();
        const list = sourceCharts
          .filter((c) => c.sheetId === sid)
          .sort((a, b) => (a.anchor.col - b.anchor.col) || (a.anchor.row - b.anchor.row));
        if (!list.length) continue;
        section++;
        const chartRow = cursor + 2;
        const rows = Math.ceil(list.length / 2);
        list.forEach((c, i) => {
          const clone = JSON.parse(JSON.stringify(c));
          clone.id = `collection-${Date.now().toString(36)}-${section}-${i}-${Math.random().toString(36).slice(2, 5)}`;
          clone.sheetId = "";
          clone.sheetName = collectionName;
          clone.sourceSheetName = c.sourceSheetName || sh.getSheetName?.() || "";
          clone.source = "created";
          clone.rawPath = undefined;
          clone.edited = undefined;
          clone.anchorMoved = undefined;
          clone.anchor = {
            col: 1 + (i % 2) * 5,
            row: chartRow + Math.floor(i / 2) * 14,
            width: 480, height: 300,
          };
          if (!clone.range) clone.aggregate = true;
          clones.push(clone);
        });
        cursor = chartRow + rows * 14;
      }
      if (!clones.length) { showToast("当前工作簿没有可整理的图表"); return; }
      if (existing && !wb.deleteSheet(existing)) { showToast("替换「图表集合」失败"); return; }
      const target = wb.insertSheet?.(collectionName);
      if (!target) { showToast("创建「图表集合」失败"); return; }
      target.setHiddenGridlines?.(true);
      target.setColumnWidth?.(0, 40);
      target.setColumnWidth?.(1, 200);
      target.setRowHeight?.(0, 20);
      let titleRow = 1, no = 0;
      for (const sh of sheets) {
        const sid = sh.getSheetId?.();
        const list = sourceCharts
          .filter((c) => c.sheetId === sid)
          .sort((a, b) => (a.anchor.col - b.anchor.col) || (a.anchor.row - b.anchor.row));
        if (!list.length) continue;
        no++;
        target.getRange(titleRow, 1).setValue?.(`${no}. ${sh.getSheetName?.() ?? "Sheet"}`)
          .setFontWeight?.("bold").setFontSize?.(12).setBackgroundColor?.("#1f2937").setFontColor?.("#ffffff");
        target.setRowHeight?.(titleRow, 28);
        titleRow += 2 + Math.ceil(list.length / 2) * 14;
      }
      const tid = target.getSheetId?.() ?? "";
      for (const c of clones) c.sheetId = tid;
      chartsRef.current[activeKey] = [...sourceCharts, ...clones];
      setChartVersion((v) => v + 1);
      wb.setActiveSheet?.(target);
      markUserEdited();
      showToast(`已整理 ${clones.length} 个图表到「${collectionName}」`);
    } catch {
      showToast("整理图表失败");
    }
  };

  /** 汇总表入口：单格/单行选区自动扩到连续数据区；已有 2 行以上选区则原样使用 */
  const ensureSummarySelection = () => {
    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      if (!sheet) return false;
      const sel = sheet.getSelection?.();
      let rng = sel?.getActiveRangeList?.()?.getRanges?.()?.[0] ?? sel?.getActiveRange?.();
      if (!rng) {
        const data = sheet.getDataRange?.();
        if (data && data.getHeight?.() >= 2) {
          sheet.setActiveRange(data);
          return true;
        }
        return false;
      }
      if ((rng.getHeight?.() ?? 1) >= 2) return true;
      const text = computeExpandedChartRange();
      const rg = text ? parseA1Range(text) : null;
      if (!rg) return false;
      sheet.setActiveRange(sheet.getRange(rg.row, rg.col, rg.rows, rg.cols));
      return true;
    } catch { return false; }
  };

  const activeDocIsSparse = () => {
    const d = docsRef.current.find((x) => x.key === activeKeyRef.current);
    return !!d?.sparse;
  };

  const onOpenSummary = () => {
    if (activeDocIsSparse()) {
      const doc = docsRef.current.find((x) => x.key === activeKeyRef.current);
      const ctx = doc ? sparseRef.current[doc.key] : null;
      if (!doc?.sparse || !ctx?.headers) { showToast("请先滚动加载表头，再打开汇总"); return; }
      setNativeSummary({ headers: ctx.headers, path: ctx.path, sheet: ctx.sheet, sourceName: doc.name });
      return;
    }
    if (!ensureSummarySelection()) { showToast("当前没有可汇总的数据区域"); return; }
    const info = summaryFields();
    if (!info) { showToast("请先选中数据区域（第一行是表头）"); return; }
    setSummaryFieldsState(info.headers);
    setSummarySourceData([]);
    let typeFlags: boolean[] = [];
    let firstRowLooksLikeData = false;
    try {
      const api = getAPI() as any;
      const sheet = api.getActiveWorkbook().getActiveSheet();
      const sel = sheet.getSelection();
      const range = sel?.getActiveRangeList?.()?.getRanges?.()?.[0] ?? sel?.getActiveRange?.();
      const values = range?.getValues?.();
      if (Array.isArray(values)) setSummarySourceData(values);
      // 和 summaryFields() 同一套标题行判定：合并大标题行不算表头
      const titleSkip = Array.isArray(values) && detectTitleRow(values).titleRow ? 1 : 0;
      // 表头行不像表头时（大多是数字/日期）提示用户，避免把数据行当字段名
      if (Array.isArray(values) && values.length > 1) {
        const rawOf = (c: any) => (c && typeof c === "object" ? c.v : c);
        const first = (values[titleSkip] ?? []).map(rawOf).filter((v: any) => v !== null && v !== undefined && String(v).trim() !== "");
        if (first.length) {
          const numericLike = first.filter((v: any) => {
            if (typeof v === "number") return true;
            const t = String(v).trim();
            return !!t && !isNaN(Number(t.replace(/[,%¥$€£\s]/g, "")));
          }).length;
          firstRowLooksLikeData = numericLike >= Math.max(1, Math.ceil(first.length / 2));
        }
      }
      if (Array.isArray(values) && values.length > 1) {
        const body = values.slice(1 + titleSkip);
        const isNumericCell = (v: any): boolean => {
          if (typeof v === "number") {
            // 年月（YYYYMM）/日期（YYYYMMDD）整数视为分类/期间，不是数值
            if (Number.isInteger(v)) {
              const s6 = String(v);
              if (/^(19|20|21)\d{2}(0[1-9]|1[0-2])$/.test(s6)) return false;
              if (/^(19|20|21)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(s6)) return false;
            }
            return true;
          }
          if (typeof v !== "string") return false;
          const t = v.trim();
          if (!t) return false;
          // 纯整数编号（如 202601、订单号）视为文本
          if (/^-?\d+$/.test(t)) return false;
          // 带小数点 / 千分位 / 百分号 / 货币符号的数字字符串视为数值
          if (/^-?[\d,]+(\.\d+)?%?$/.test(t)) return true;
          if (/^[-+]?[¥$€£]?\s*-?[\d,]+(\.\d+)?%?$/.test(t)) return true;
          return false;
        };
        typeFlags = info.headers.map((_, c) => {
          let nums = 0, nonEmpty = 0;
          for (const row of body) {
            const v = row[c]?.v ?? row[c];
            if (v === null || v === undefined || v === "") continue;
            nonEmpty++;
            if (isNumericCell(v)) nums++;
          }
          return nonEmpty > 0 && nums / nonEmpty >= 0.8;
        });
      }
    } catch { /* ignore */ }
    setSummaryFieldTypes(typeFlags);
    setSummaryHeaderLooksData(firstRowLooksLikeData);
    setTypeOverrides({});
    setSumCfg((prev) => ({
      ...prev,
      rowFields: [],
      colFields: [],
      values: [],
      unit: "yuan", decimals: 2, split: false,
    }));
    setShowSummary(true);
  };

  const moveField = (kind: "row" | "col" | "value", index: number, dir: -1 | 1) => {
    setSumCfg((p) => {
      if (kind === "value") {
        const arr = [...p.values];
        const j = index + dir;
        if (j < 0 || j >= arr.length) return p;
        [arr[index], arr[j]] = [arr[j], arr[index]];
        return { ...p, values: arr };
      }
      const key = kind === "row" ? "rowFields" : "colFields";
      const arr = [...p[key]];
      const j = index + dir;
      if (j < 0 || j >= arr.length) return p;
      [arr[index], arr[j]] = [arr[j], arr[index]];
      return { ...p, [key]: arr };
    });
  };

  const openNativeData = async () => {
    if (!isTauri) { showToast("原生大数据窗口仅桌面版可用"); return; }
    try {
      const dialog = await import("@tauri-apps/plugin-dialog");
      const path = await dialog.open({ multiple: false, filters: [{ name: "表格文件", extensions: ["xlsx"] }] });
      if (path) setNativePath(String(path));
    } catch (e: any) { showToast("选择文件失败：" + (e?.message ?? e)); }
  };

  const createNativeSummaryDoc = async (title: string, table: (string | number | null)[][]) => {
    const rows = table.length;
    const cols = Math.max(1, ...table.map((r) => r.length));
    const cellData: Record<number, Record<number, any>> = {};
    table.forEach((row, r) => row.forEach((v, c) => {
      if (v === null || v === undefined || v === "") return;
      cellData[r] ??= {};
      cellData[r][c] = { v };
    }));
    const sid = "summary";
    const snap: any = {
      id: sid, name: sid, sheetOrder: [sid],
      sheets: [{ id: sid, name: "汇总", rowCount: Math.max(rows + 20, 200), columnCount: Math.max(cols + 2, 12), cellData, freeze: { xSplit: 0, ySplit: 1, startRow: 0, startColumn: 0 } }],
      styles: {}, __stats: { cells: rows * cols, rows, cols },
    };
    setNativeSummary(null);
    await addDoc(snap, title, null);
    showToast(`已生成原生汇总：${rows} 行 × ${cols} 列`);
  };

  const insertQueryResult = async (columns: string[], rows: any[][], opts: InsertOptions): Promise<string> => {
    const wb = (getAPI() as any).getActiveWorkbook?.();
    if (!wb) throw new Error("没有活动工作簿");
    let target: any = null;
    let row = 0;
    let col = 0;
    let name = "";
    if (opts.mode === "newSheet") {
      name = "查询";
      if (wb.getSheetByName?.(name)) {
        let i = 1;
        while (wb.getSheetByName?.(`查询_${i}`)) i++;
        name = `查询_${i}`;
      }
      target = wb.insertSheet?.(name);
      if (!target) throw new Error("创建查询工作表失败");
    } else {
      const pos = parseA1Range(opts.cell);
      if (!pos) throw new Error("单元格格式无效，请使用 A1 形式");
      target = wb.getActiveSheet?.();
      if (!target) throw new Error("没有活动工作表");
      row = pos.row;
      col = pos.col;
      name = target.getSheetName?.() ?? "当前工作表";
    }
    const table = opts.includeHeader ? [columns, ...rows] : rows;
    const width = Math.max(columns.length, ...table.map((r) => r.length));
    if (!table.length || width < 1) throw new Error("没有可写入的数据");
    const padded = table.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? null));
    target.getRange(row, col, padded.length, width).setValues(padded);
    if (opts.includeHeader) {
      const head = target.getRange(row, col, 1, width);
      head.setFontWeight("bold").setBackgroundColor("#1f2937").setFontColor("#ffffff");
      if (opts.mode === "newSheet") target.setFrozenRows?.(1);
    }
    // 简单格式化：按前 200 行内容估算列宽，数字列右对齐
    for (let c = 0; c < width; c++) {
      let maxLen = String(columns[c] ?? "").length;
      let allNumeric = rows.length > 0;
      for (let r = 0; r < Math.min(rows.length, 200); r++) {
        const v = rows[r]?.[c];
        if (v === null || v === undefined || v === "") continue;
        const s = String(v);
        maxLen = Math.max(maxLen, s.length);
        if (!/^-?\d+(\.\d+)?$/.test(s.trim())) allNumeric = false;
      }
      target.setColumnWidth?.(col + c, Math.min(260, Math.max(72, maxLen * 7 + 18)));
      if (allNumeric && rows.length) {
        try { target.getRange(row + (opts.includeHeader ? 1 : 0), col + c, rows.length, 1).setNumberFormat("#,##0.00"); } catch { /* ignore */ }
      }
    }
    if (opts.mode === "newSheet") target.setFrozenRows?.(1);
    wb.setActiveSheet?.(target);
    try { target.setActiveRange?.(target.getRange(row, col, Math.min(padded.length, 200), width)); } catch { /* ignore */ }
    dirtyRef.current = true; setDirty(true); setStatus("未保存");
    showToast(opts.mode === "newSheet" ? `已保存到「${name}」` : `已写入 ${name}!${opts.cell}`);
    return name;
  };

  const openDataQuery = () => {
    try {
      const wb = (getAPI() as any).getActiveWorkbook?.();
      const sheet = wb?.getActiveSheet?.();
      if (!sheet || !wb) { showToast("没有活动工作表"); return; }
      const sel = sheet.getSelection?.();
      let rng = sel?.getActiveRangeList?.()?.getRanges?.()?.[0] ?? sel?.getActiveRange?.();
      if (!rng || (rng.getHeight?.() ?? 1) < 2) {
        // 大表不要 getDataRange（可能构造百万行 Range）；用 lastRow/lastColumn 的轻量边界
        const lastRow = Number(sheet.getLastRow?.() ?? -1);
        const lastCol = Number(sheet.getLastColumn?.() ?? -1);
        if (lastRow >= 1 && lastCol >= 0) rng = sheet.getRange(0, 0, lastRow + 1, lastCol + 1);
      }
      if (!rng) { showToast("请先选中包含表头的数据区"); return; }
      const row0 = Number(rng.getRow?.() ?? 0);
      const col0 = Number(rng.getColumn?.() ?? 0);
      const rows = Number(rng.getHeight?.() ?? 0);
      const cols = Number(rng.getWidth?.() ?? 0);
      if (rows < 2 || cols < 1) { showToast("选区太小：至少需要表头和一行数据"); return; }
      const headers = sheet.getRange(row0, col0, 1, cols).getValues()[0] ?? [];
      const totalRows = rows - 1;
      const getChunk = async (start: number, count: number) => {
        const values = sheet.getRange(row0 + 1 + start, col0, count, cols).getValues();
        return Array.isArray(values) ? values : [];
      };
      const activeSheetId = String(sheet.getSheetId?.() ?? "");
      const sheets = (wb.getSheets?.() ?? []).filter((s: any) => Number(s.getHiddenState?.() ?? 0) === 0).map((s: any) => ({
        // 用 name 作为稳定 key：不同 Univer 版本 getSheetId 可能返回空/数字，空 id 会让点击全部失效
        id: String(s.getSheetName?.() ?? s.getSheetId?.() ?? ""),
        name: String(s.getSheetName?.() ?? ""),
        active: String(s.getSheetId?.() ?? "") === activeSheetId || s.getSheetName?.() === sheet.getSheetName?.(),
      }));
      const getSheetPreview = async (id: string, name: string) => {
        const sh = wb.getSheetByName?.(id) ?? wb.getSheetByName?.(name) ?? wb.getSheetBySheetId?.(id);
        if (!sh) return { rows: [], totalRows: 0, totalCols: 0 };
        const lastRow = Number(sh.getLastRow?.() ?? -1);
        const lastCol = Number(sh.getLastColumn?.() ?? -1);
        const totalRows = Math.max(0, lastRow + 1);
        const totalCols = Math.max(0, lastCol + 1);
        if (!totalRows || !totalCols) return { rows: [], totalRows, totalCols };
        const rows = sh.getRange(0, 0, Math.min(10, totalRows), Math.min(14, totalCols)).getValues();
        return { rows: Array.isArray(rows) ? rows : [], totalRows, totalCols };
      };
      setDataQuery({
        headers, totalRows, getChunk, sheets, getSheetPreview, onInsert: insertQueryResult,
        sourceSheetName: String(sheet.getSheetName?.() ?? "当前选区"),
      });
    } catch (e: any) {
      showToast("打开数据窗口失败：" + (e?.message ?? e));
    }
  };

  const onBuildSummary = () => {
    try {
      if (!sumCfg.rowFields.length) { showToast("请先选择行字段"); return; }
      if (!sumCfg.values.length) { showToast("请至少选择一个值字段"); return; }
      if (summaryColEstimate > 50) {
        showToast("预计输出超过 50 列，生成会中止；请减少列字段");
        return;
      }
      if (summaryColEstimate > 20) {
        if (!window.confirm(`预计输出 ${summaryColEstimate} 列，可能选错了列字段。仍要生成吗？`)) return;
      }
      const r: SummaryResult = buildSummary({
        rowFields: sumCfg.rowFields,
        colFields: sumCfg.colFields,
        values: sumCfg.values,
        unit: sumCfg.unit,
        decimals: sumCfg.decimals,
        split: sumCfg.split,
      });
      dirtyRef.current = true; setDirty(true); setStatus("未保存");
      setShowSummary(false);
      showToast(`已生成 ${r.sheets.length > 1 ? `${r.sheets.length} 张汇总表` : "汇总表"}：${r.rowKeys} 行 × ${r.colKeys || 1} 列分组（${r.rows} 条数据）`);
    } catch (e: any) {
      showToast(e?.message ?? String(e));
    }
  };

  useEffect(() => {
    if (!helpMode) {
      helpTargetRef.current?.classList.remove("help-target");
      helpTargetRef.current = null;
      setHelpHover(null);
      return;
    }
    const isHelpUi = (el: Element | null) => !!el?.closest(".help-modal,.help-mode-bar,.help-float,.help-btn");
    const markTarget = (target: HTMLElement) => {
      helpTargetRef.current = target;
      const r = target.getBoundingClientRect();
      setHelpRing({ left: r.left - 4, top: r.top - 4, width: r.width + 8, height: r.height + 8 });
    };
    const onOver = (e: PointerEvent) => {
      const target = (e.target as HTMLElement | null)?.closest("button,[role=button],label,input,select,textarea") as HTMLElement | null;
      if (!target || isHelpUi(target)) return;
      if (helpTargetRef.current !== target) {
        helpTargetRef.current?.classList.remove("help-target");
        target.classList.add("help-target");
        markTarget(target);
      }
      const title = target.getAttribute("title") || target.getAttribute("aria-label") || target.textContent?.trim() || "";
      setHelpHover(helpForElement(title, target.textContent?.trim() || "", target.dataset.helpId));
    };
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (isHelpUi(target)) return;
      e.preventDefault();
      e.stopPropagation();
      if (target) {
        const btn = target.closest("button,[role=button],label,input,select,textarea") as HTMLElement | null;
        if (btn) {
          const title = btn.getAttribute("title") || btn.getAttribute("aria-label") || btn.textContent?.trim() || "";
          btn.classList.add("help-target");
          markTarget(btn);
          setHelpHover(helpForElement(title, btn.textContent?.trim() || "", btn.dataset.helpId));
        }
      }
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setHelpMode(false); } };
    window.addEventListener("pointerover", onOver, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerover", onOver, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("keydown", onKey);
      helpTargetRef.current?.classList.remove("help-target");
      helpTargetRef.current = null;
      setHelpRing(null);
    };
  }, [helpMode]);

  // 帮助选中框用 fixed 覆盖层，避免被工具栏 overflow 裁掉
  useEffect(() => {
    if (!helpMode) return;
    const sync = () => {
      const el = helpTargetRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setHelpRing({ left: r.left - 4, top: r.top - 4, width: r.width + 8, height: r.height + 8 });
    };
    window.addEventListener("scroll", sync, true);
    window.addEventListener("resize", sync);
    return () => { window.removeEventListener("scroll", sync, true); window.removeEventListener("resize", sync); };
  }, [helpMode]);

  // 帮助浮层居中；若与已打开的菜单/弹窗重叠，自动换到其左/右/上/下
  useLayoutEffect(() => {
    if (!helpMode || !helpHover) { setHelpFloatPos(null); return; }
    const place = () => {
      const el = helpFloatRef.current;
      if (!el) return;
      const w = el.offsetWidth || 440;
      const h = el.offsetHeight || 420;
      const margin = 16;
      const vw = window.innerWidth, vh = window.innerHeight;
      const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
      let left = (vw - w) / 2;
      let top = (vh - h) / 2;
      const blockers = Array.from(document.querySelectorAll(".popover,.modal,.help-mode-bar"))
        .filter((node) => node !== el && !el.contains(node))
        .map((node) => ({ node, r: (node as HTMLElement).getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && r.height > 0);
      const overlaps = (a: any, b: any) => a.left < b.right + 8 && a.right + 8 > b.left && a.top < b.bottom + 8 && a.bottom + 8 > b.top;
      for (const { r } of blockers) {
        const panel = { left, top, right: left + w, bottom: top + h };
        if (!overlaps(panel, r)) continue;
        const candidates = [
          { left: r.right + margin, top: clamp(r.top, 80, vh - h - 20) },
          { left: r.left - w - margin, top: clamp(r.top, 80, vh - h - 20) },
          { left: clamp((vw - w) / 2, margin, vw - w - margin), top: r.bottom + margin },
          { left: clamp((vw - w) / 2, margin, vw - w - margin), top: r.top - h - margin },
        ].filter((p) => p.left >= margin && p.left + w <= vw - margin && p.top >= 70 && p.top + h <= vh - margin);
        if (candidates.length) { left = candidates[0].left; top = candidates[0].top; break; }
        left = margin; top = Math.max(80, vh - h - margin);
      }
      setHelpFloatPos({ left, top });
    };
    place();
    const ro = new ResizeObserver(place);
    if (helpFloatRef.current) ro.observe(helpFloatRef.current);
    window.addEventListener("resize", place);
    return () => { ro.disconnect(); window.removeEventListener("resize", place); };
  }, [helpMode, helpHover]);

  useEffect(() => {
    if (!showHelp) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setShowHelp(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showHelp]);

  useEffect(() => {
    const t = window.setInterval(() => {
      const key = activeKeyRef.current;
      const ctx = sparseRef.current[key];
      if (!ctx || ctx.loading) return;
      const sc = getViewportScroll(getAPI() as any);
      if (!sc) return;
      const row = Math.max(0, Math.floor(sc.y / 24) - 12);
      const loaded = ctx.loaded;
      // 在窗口尾部前 40 行预取下一段，避免滚到边界才加载造成空白
      const need = !loaded || row < loaded.row + 4 || row + 32 > loaded.row + loaded.rows - 40;
      if (need) void loadSparseWindow(key, Math.max(0, row - 20), 0);
    }, 300);
    return () => window.clearInterval(t);
  }, []);

  let chartPreviewModel: any = null;
  if (showChart && chartRangeObj && chartValueCols.length) {
    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const sh = (chartSourceSheetName ? wb?.getSheetByName?.(chartSourceSheetName) : null) ?? wb?.getActiveSheet?.();
      const m = buildChartModel(sh, {
        kind: chartKind,
        grouping: chartKind === "line" && chartGrouping === "clustered" ? "standard" : chartGrouping,
        horizontal: chartKind === "bar" ? chartHorizontal : false,
        // 标题留空 = 用户没给标题：默认名（“图表”或标题行文字）由 buildChartModel 决定
        title: chartTitle.trim() || undefined,
        range: chartRangeObj,
        categoryCol: chartCategoryCol,
        valueCols: chartKind === "combo" ? chartValueCols.slice(0, 2) : chartValueCols,
        aggregate: chartAggregate,
        secondaryAxis: chartKind === "combo" && chartValueCols.length > 1,
        comboSwap: chartKind === "combo" ? chartComboSwap : undefined,
      });
      if (m) {
        m.style = chartStyle();
        chartPreviewModel = m;
      }
    } catch { /* ignore */ }
  }

  /* ---------- AI 伴随（鼠标停留浮条）宿主：引用稳定，内容每次渲染更新 ---------- */
  companionHostRef.current = {
    prefs: aiPrefs.companion,
    blocked: () => {
      // 帮助模式 / 各类弹窗与下拉 / AI 正在工作或等待确认时不出浮条
      const why = (r: string) => { (window as any).__companionBlockedWhy = r; return true; };
      if (helpMode || showHelp || showSettings || showSkills || showSummary || dataQuery || showVoice) return why(`state:${helpMode},${showHelp},${showSettings},${showSkills},${showSummary},${dataQuery},${showVoice}`);
      if (voiceStatus !== "idle") return why(`voice:${voiceStatus}`);
      if (typeof document === "undefined") return why("nodoc");
      // .modal-mask 一查即中；Univer 的 .univer-popup 常驻 DOM（闲置时定位在 -9997），
      // 只有真的出现在视口内且有尺寸才算“菜单/下拉打开”（右键菜单也是它）
      if (document.querySelector(".modal-mask, .popover, .capture-overlay, .skill-overlay, .page-list-overlay, .help-float")) return why("mask");
      for (const el of document.querySelectorAll(".univer-popup")) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.left < window.innerWidth && r.right > 0 && r.top < window.innerHeight && r.bottom > 0) return why("popup");
      }
      (window as any).__companionBlockedWhy = "no";
      return false;
    },
    docKey: () => activeKey,
    charts: () => (chartsRef.current[activeKey] ?? []).map((c: any) => ({ id: String(c.id ?? ""), title: String(c.title ?? "") })),
    pages: () => pagesRef.current[activeKey] ?? [],
    activePageId: () => activePageId,
    meta: (force?: boolean) => getMeta(force),
    dispatch: (action: CompanionAction) => {
      // 侧栏只有 showAgent || showVoice 时才挂载：先把它打开再投递动作
      setShowVoice(false);
      setShowAgent(true);
      setCompanionAction(action);
    },
    ctl: companionCtlRef.current,
  };

  return (
    <div className={"app" + (uiPrefs.minimal ? " minimal" : "") + (showAgent ? " agent-open" : "") + (showMeta ? " meta-open" : "")}>
      {/* ---------- 第一行：标题（Logo + 工作簿标签 + 状态） ---------- */}
      <div className="topbar titlebar">
        <button
          className="logo"
          title="点击全屏 / 再次点击还原"
          onClick={() => {
            if (document.fullscreenElement) document.exitFullscreen?.();
            else document.documentElement.requestFullscreen?.().catch(() => showToast("当前环境不支持全屏"));
          }}
        >
          <span className="logo-badge">X</span>
          <span className="logo-name">SheetX</span>
        </button>
        <div className="doc-tabs">
          {docs.map((d) => (
            <div key={d.key} className={"doc-tab" + (d.key === activeKey ? " active" : "")} title={d.name}>
              <button className="doc-tab-name" onClick={() => switchDoc(d.key)}>
                {(d.key === activeKey ? dirty : d.dirty) && <span className="doc-dot">●</span>}
                <span className="doc-name">{d.name}</span>
              </button>
              <button className="doc-close" title="关闭" onClick={(e) => { e.stopPropagation(); closeDoc(d.key); }}>×</button>
            </div>
          ))}
          <button className="tab-add" title="新建表格" onClick={onNew}>＋</button>
        </div>
        <span className="grow" />
        {has("autosave") && (
          <label className="autosave" title="自动保存（定时写回原文件）">
            <input type="checkbox" checked={autoSave} onChange={(e) => updateAutoSave(e.target.checked)} />
            <span className="switch" />
          </label>
        )}
        {has("status") && <span className={"status" + (dirty ? " dirty" : "")}>{status}</span>}
        <button className="icon-btn minimal-btn"
          title={uiPrefs.minimal ? "退出极简模式" : "极简模式：只保留工作簿标题，隐藏工具栏与公式栏"}
          onClick={() => updateUiPrefs({ minimal: !uiPrefs.minimal })}>
          <IconArrowBarUp size={18} stroke={1.7} />
        </button>
        {isTauri && has("native") && (
          <button className="icon-btn native-btn" title="原生只读窗口（大文件）" onClick={() => void openNativeData()}>原生</button>
        )}
        {has("ai") && (
          <button className={"icon-btn meta-btn" + (showMeta ? " on" : "")} title="工作簿结构（元数据）"
            aria-label="打开工作簿结构" onClick={() => { logFeature(showMeta ? "meta.close" : "meta.open"); setShowMeta((v) => !v); setShowAgent(false); }}>
            <IconDatabase size={17} stroke={1.7} />
          </button>
        )}
        {has("ai") && (
          <button className={"icon-btn" + (showAgent ? " on" : "")} title="智能助手（⌘J）"
            aria-label="打开智能侧边栏" onClick={() => { logFeature(showAgent ? "ai.close" : "ai.open"); setShowVoice(false); setShowAgent((v) => !v); setShowMeta(false); }}>
            <IconRobot size={18} stroke={1.7} />
          </button>
        )}
        {has("ai") && (
          <button className="icon-btn" title="技能中心" aria-label="打开技能中心"
            onClick={() => { logFeature("skills.open"); setShowSkills(true); }}>
            <IconSparkles size={17} stroke={1.7} />
          </button>
        )}
        {has("ai") && (
          <button className="icon-btn" title="页面（HTML 演示）" aria-label="打开页面列表"
            onClick={() => { logFeature("pages.open"); setShowPages(true); }}>
            <IconLayoutDashboard size={17} stroke={1.7} />
          </button>
        )}
        <button className={"icon-btn help-btn" + (helpMode ? " on" : "")}
          title={helpMode ? "退出帮助模式" : "帮助中心"}
          aria-label={helpMode ? "退出帮助模式" : "打开帮助中心"}
          onClick={() => {
            logFeature(helpMode ? "help.mode.close" : "help.open");
            if (helpMode) { setHelpMode(false); setHelpHover(null); }
            else setShowHelp(true);
          }}><IconHandStop size={17} stroke={1.7} /></button>
        <button className="icon-btn settings-gear" title="设置" onClick={() => { logFeature("settings.open"); setShowSettings(true); }}>
          <IconSettings size={18} stroke={1.7} />
        </button>
      </div>

      {largeFileNotice && (
        <div className="large-file-notice">
          <span>{largeFileNotice.sparse ? `稀疏模式：${largeFileNotice.rows.toLocaleString()} 行 × ${largeFileNotice.cols} 列。只加载当前视口；可编辑单元格值并保存，公式/样式/合并暂不写回。` : `大文件：${largeFileNotice.cells.toLocaleString()} 个单元格（${largeFileNotice.rows.toLocaleString()} 行 × ${largeFileNotice.cols} 列）。当前为内存模式，全表排序/汇总/图表可能变慢；可打开 SQLite 只读窗口分页查看。`}</span>
          {!largeFileNotice.sparse && <button className="large-file-open" onClick={openDataQuery}>SQL 只读窗口</button>}
          <button onClick={() => setLargeFileNotice(null)} title="关闭提示">×</button>
        </div>
      )}
      {pivotNotice && (
        <div className="pivot-notice">
          <span>⚠ 检测到 {pivotNotice.count} 个数据透视表{pivotNotice.sheets.length ? `（${pivotNotice.sheets.join("、")}）` : ""}：SheetX 只能显示静态结果；未编辑时保存会保留 pivot 部件，编辑后保存/导出会丢失 pivot 定义与缓存。</span>
          <button onClick={() => setPivotNotice(null)} title="关闭提示">×</button>
        </div>
      )}

      {/* ---------- 第二行：全部功能按钮 ---------- */}
      <div className="formatbar actionbar">
        {has("new") && <button className="icon-btn" title="新建（⌘N）" onClick={onNew}><Icon name="new" /></button>}
        {has("open") && <button className="icon-btn" title="打开 xlsx / csv（⌘O）" onClick={onOpen}><Icon name="open" /></button>}
        {has("save") && <button className="icon-btn" title="保存（⌘S）" onClick={() => doSave()}><Icon name="save" /></button>}
        {has("saveAs") && <button className="icon-btn" title="另存为" onClick={onSaveAs}><Icon name="saveAs" /></button>}
        {has("saveAs") && (
          <button className="icon-btn txt-btn" title="导出 CSV（当前工作表）" aria-label="导出 CSV" onClick={() => void onExportCsv()}>
            <span className="txt-icon">CSV</span>
          </button>
        )}
        <button className="icon-btn daily-undo" title="撤销（⌘Z）" aria-label="撤销"
          disabled={undoRedoCount.undos <= 0}
          onClick={() => { try { void getAPI().undo(); } catch { /* 引擎未就绪 */ } }}><Icon name="undo" /></button>
        <button className="icon-btn daily-redo" title="重做（⌘⇧Z）" aria-label="重做"
          disabled={undoRedoCount.redos <= 0}
          onClick={() => { try { void getAPI().redo(); } catch { /* 引擎未就绪 */ } }}><Icon name="redo" /></button>
        {has("recents") && (
          <button className="icon-btn" title="最近打开"
            onMouseEnter={(e) => openPop("recents", e.currentTarget)}
            onClick={(e) => (pop?.kind === "recents" ? closePop() : openPop("recents", e.currentTarget))}>
            <Icon name="clock" />
          </button>
        )}
        <span className="sep" />
        {has("beautify") && (
          <button className="icon-btn" title="一键美化表头（再点还原）" onClick={beautifyHeader}><Icon name="beautify" /></button>
        )}
        {has("filter") && (
          <button className="icon-btn" title="筛选：选中数据区（首行表头）后点击" onClick={onToggleFilter}><Icon name="filter" /></button>
        )}
        {has("text2num") && (
          <button className="icon-btn txt-btn" title="文本转数值：'123 / 全角 / 千分位 / ￥99 / 12% → 数值" onClick={onText2Num}>
            <span className="txt-icon">123</span>
          </button>
        )}
        {has("sort") && (
          <>
            <button className="icon-btn" title="按活动列升序排序" onClick={() => void onSort("asc")}><Icon name="asc" /></button>
            <button className="icon-btn" title="按活动列降序排序" onClick={() => void onSort("desc")}><Icon name="desc" /></button>
          </>
        )}
        {has("summary") && (
          <button className="icon-btn txt-btn" title="汇总表：选中数据区后按字段分组汇总" onClick={onOpenSummary}>
            <span className="txt-icon">Σ</span>
          </button>
        )}
        {has("sql") && (
          <button className="icon-btn txt-btn" title="只读数据窗口：SQL 查询当前选区（只读）" onClick={openDataQuery}>
            <span className="txt-icon">SQL</span>
          </button>
        )}
        {has("chart") && (
          <button className="icon-btn" title="插入图表：先选中数据区" onClick={openChartModal}>
            <Icon name="chart" />
          </button>
        )}
        {has("chartCollection") && (
          <button className="icon-btn" title="整理全部图表到「图表集合」" onClick={collectCharts}>
            <Icon name="chartCollection" />
          </button>
        )}
        {has("dataTools") && (
          <button className="icon-btn" title="数据工具：条件格式 / 标记重复 / 描述统计"
            onMouseEnter={(e) => openPop("dataTools", e.currentTarget)}
            onClick={(e) => (pop?.kind === "dataTools" ? closePop() : openPop("dataTools", e.currentTarget))}><Icon name="tools" /></button>
        )}
        {has("dateTools") && (
          <button className="icon-btn" title="日期提取：选中日期列，生成年份 / 年月新列"
            onMouseEnter={(e) => openPop("dateTools", e.currentTarget)}
            onClick={(e) => (pop?.kind === "dateTools" ? closePop() : openPop("dateTools", e.currentTarget))}><Icon name="calendar" /></button>
        )}
        {has("formatbar") && (<>
        <span className="sep" />
        <select className="fb-select fb-font" title="字体" value={fmt.fontFamily}
          onChange={(e) => { applyFont(e.target.value); setFmt((p) => ({ ...p, fontFamily: e.target.value })); }}>
          {FONT_OPTIONS.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <select className="fb-select fb-size" title="字号" value={fmt.fontSize}
          onChange={(e) => { const n = Number(e.target.value); applySize(n); setFmt((p) => ({ ...p, fontSize: n })); }}>
          {SIZE_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        <span className="fb-sep" />
        <button className={"fb-btn" + (fmt.bold ? " on" : "")} title="加粗" onClick={() => { applyBold(); setFmt((p) => ({ ...p, bold: !p.bold })); }}><span className="glyph glyph-b">B</span></button>
        <button className={"fb-btn" + (fmt.italic ? " on" : "")} title="斜体" onClick={() => { applyItalic(); setFmt((p) => ({ ...p, italic: !p.italic })); }}><span className="glyph glyph-i">I</span></button>
        <button className={"fb-btn" + (fmt.underline ? " on" : "")} title="下划线" onClick={() => { applyUnderline(); setFmt((p) => ({ ...p, underline: !p.underline })); }}><span className="glyph glyph-u">U</span></button>
        <button className={"fb-btn" + (painterOn ? " on" : "")} title="格式刷：先选源单元格点此，再选目标区域" onClick={copyFormat}><Icon name="painter" /></button>
        <button className="fb-color" title="字体颜色"
          onMouseEnter={(e) => openPop("color", e.currentTarget)}
          onClick={(e) => (pop?.kind === "color" ? closePop() : openPop("color", e.currentTarget))}>
          <span className="fb-color-a">A</span>
          <span className="fb-color-bar" style={{ background: fmt.color }} />
        </button>
        <button className="fb-color" title="背景色"
          onMouseEnter={(e) => openPop("bg", e.currentTarget)}
          onClick={(e) => (pop?.kind === "bg" ? closePop() : openPop("bg", e.currentTarget))}>
          <Icon name="bgfill" />
          <span className="fb-color-bar" style={{ background: fmt.bg }} />
        </button>
        <span className="fb-sep" />
        <button className="fb-btn"
          title={`水平对齐（当前：${fmt.hAlign === "center" ? "居中" : fmt.hAlign === "right" ? "右对齐" : "左对齐"}）`}
          onMouseEnter={(e) => openPop("align", e.currentTarget)}
          onClick={(e) => (pop?.kind === "align" ? closePop() : openPop("align", e.currentTarget))}>
          <Icon name={fmt.hAlign === "center" ? "alignCenter" : fmt.hAlign === "right" ? "alignRight" : "alignLeft"} />
        </button>
        <button className="fb-btn" title={`垂直对齐（当前：${fmt.vAlign === "top" ? "顶端" : fmt.vAlign === "middle" ? "居中" : "底端"}）`}
          onMouseEnter={(e) => openPop("valign", e.currentTarget)}
          onClick={(e) => (pop?.kind === "valign" ? closePop() : openPop("valign", e.currentTarget))}>
          <Icon name={fmt.vAlign === "top" ? "valignTop" : fmt.vAlign === "middle" ? "valignMiddle" : "valignBottom"} />
        </button>
        <button className={"fb-btn" + (fmt.wrap ? " on" : "")} title="自动换行" onClick={() => { applyWrap(); setFmt((p) => ({ ...p, wrap: !p.wrap })); }}><Icon name="wrap" /></button>
        <button className="fb-btn" title="合并 / 拆分（已合并时点击可拆分）" onClick={toggleMerge}><Icon name="merge" /></button>
        <button className="fb-btn" title="边框：有边框时点击清除，无边框时添加" onClick={toggleBorder}><Icon name="border" /></button>
        <button className="fb-btn" title="清除：内容 / 格式 / 全部"
          onMouseEnter={(e) => openPop("clear", e.currentTarget)}
          onClick={(e) => (pop?.kind === "clear" ? closePop() : openPop("clear", e.currentTarget))}><Icon name="eraser" /></button>
        <button className="fb-btn" title="数字格式"
          onMouseEnter={(e) => openPop("numfmt", e.currentTarget)}
          onClick={(e) => (pop?.kind === "numfmt" ? closePop() : openPop("numfmt", e.currentTarget))}>
          <span className="fb-numfmt-icon">0.0</span>
        </button>
        </>)}
        {has("freeze") && (
          <button className="fb-btn" title="冻结行/列"
            onMouseEnter={(e) => openPop("freeze", e.currentTarget)}
            onClick={(e) => (pop?.kind === "freeze" ? closePop() : openPop("freeze", e.currentTarget))}><Icon name="freeze" /></button>
        )}
        {has("group") && (
          <button className="fb-btn" title="分组：折叠/展开选中行列"
            onMouseEnter={(e) => openPop("group", e.currentTarget)}
            onClick={(e) => (pop?.kind === "group" ? closePop() : openPop("group", e.currentTarget))}><Icon name="group" /></button>
        )}
        <button className="fb-btn daily-size-btn" title="行高 / 列宽：批量设置选中的行或列" onClick={openSizeDialog}><Icon name="rowcolsize" /></button>
        {has("sheets") && (
          <button className="fb-btn" title="管理工作表：重命名 / 复制 / 排序 / 隐藏 / 删除"
            onMouseEnter={(e) => openPop("sheets", e.currentTarget)}
            onClick={(e) => (pop?.kind === "sheets" ? closePop() : openPop("sheets", e.currentTarget))}><Icon name="sheets" /></button>
        )}
        {has("toc") && (
          <button className="fb-btn" title="一键生成目录：列出所有工作表，点击“打开”跳转" onClick={() => void buildToc()}><Icon name="toc" /></button>
        )}
        {has("search") && (
          <button className="fb-btn" title="查找：按内容或公式查找，可生成结果表" onClick={() => { setSearchActive(false); setShowSearch(true); }}><Icon name="search" /></button>
        )}
      </div>

      {/* ---------- 第三行：公式栏（可展开） ---------- */}
      <div className={"formulabar" + (formulaExpanded ? " expanded" : "")}>
        <span className="fb-addr" title="当前单元格">{addr}</span>
        <span className="fb-fx">fx</span>
        <textarea
          className="fb-formula-input"
          rows={formulaExpanded ? Math.min(12, Math.max(2, formulaText.split("\n").length + 1)) : 1}
          value={formulaText}
          placeholder="输入内容或 =公式；⌘Enter 填满整个选区"
          onFocus={() => setFormulaFocus(true)}
          onBlur={() => setFormulaFocus(false)}
          onChange={(e) => setFormulaText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !(e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              // 回车只提交到活动单元格（选区左上角），并让内核移动选区；填满整个选区只留给 ⌘Enter
              commitFormula(false);
              (e.target as HTMLTextAreaElement).blur(); return;
            }
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              commitFormula(true);
              showToast("正在填充整个选区");
              return;
            }
            if (e.key === "Escape") { setFormulaFocus(false); refreshFmt(); }
          }}
        />
        <button className="fb-expand" title={formulaExpanded ? "收起公式栏" : "展开公式栏（查看完整公式）"}
          onClick={() => setFormulaExpanded((v) => !v)}>
          {formulaExpanded ? <IconChevronUp size={14} stroke={1.9} /> : <IconChevronDown size={14} stroke={1.9} />}
        </button>
      </div>

      {backupOffer && (
        <div className="backup-banner">
          检测到未保存的备份「{backupOffer.name}」（{new Date(backupOffer.ts).toLocaleString("zh-CN", { hour12: false })}）
          <button className="primary" onClick={async () => {
            const b = await getBackup();
            if (b?.snapshot) {
              await addDoc(b.snapshot, b.name, null);
              dirtyRef.current = true; setDirty(true); setStatus("已恢复备份");
            }
            setBackupOffer(null);
          }}>恢复</button>
          <button onClick={async () => { await clearBackup(); setBackupOffer(null); }}>放弃</button>
        </div>
      )}

      <div className="grid-wrap">
        <div
          ref={containerRef}
          className="univer-container"
          id="univer-container"
          onMouseUp={(e) => {
            if (painterOn) { applyPainter(); return; }
            // 只有点在表格画布上才触发“打开”跳转；sheet 标签栏也在容器内，不能误触发
            const target = e.target as HTMLElement;
            if (!target.closest("canvas")) return;
            tocJump();
            searchLinkJump();
          }}
        />
        <ImageOverlay images={imagesRef.current[activeKey] ?? []} version={chartVersion} />
        <ChartOverlay charts={chartsRef.current[activeKey] ?? []} version={chartVersion} onEdit={openEditChart} onMove={(id, dc, dr) => {
          const list = chartsRef.current[activeKey] ?? [];
          const old = list.find((c) => c.id === id);
          if (!old || (!dc && !dr)) return;
          const col = Math.max(0, old.anchor.col + dc);
          const row = Math.max(0, old.anchor.row + dr);
          if (col === old.anchor.col && row === old.anchor.row) return;
          chartsRef.current[activeKey] = list.map((c) => c.id === id
            ? { ...c, anchor: { ...c.anchor, col, row }, anchorMoved: true }
            : c);
          setChartVersion((v) => v + 1);
          markUserEdited();
        }} onDelete={(id) => {
          if (!window.confirm("确定删除这个图表吗？此操作不可撤销。")) return;
          const doomed = (chartsRef.current[activeKey] ?? []).find((c: any) => c.id === id);
          if (doomed?.source === "imported" && doomed.rawPath) {
            chartRawRef.current[activeKey] = dropImportedChartRaw(chartRawRef.current[activeKey] ?? [], String(doomed.rawPath));
          }
          chartsRef.current[activeKey] = (chartsRef.current[activeKey] ?? []).filter((c) => c.id !== id);
          setChartVersion((v) => v + 1);
          markUserEdited();
          showToast("已删除图表");
        }} />
        <AnimationOverlay animations={animationsRef.current[activeKey] ?? []} version={animVersion} onDelete={(id) => {
          animationsRef.current[activeKey] = (animationsRef.current[activeKey] ?? []).filter((a) => a.id !== id);
          setAnimVersion((v) => v + 1);
          markUserEdited();
        }} />
        {(() => {
          const list = pagesRef.current[activeKey] ?? [];
          const page = activePageId ? list.find((p) => p.id === activePageId) : null;
          return page ? (
            <PageOverlay
              page={page}
              pages={list}
              onSwitch={(id) => openPage(id)}
              getSelection={() => {
                try {
                  const sh = getAPI().getActiveWorkbook()?.getActiveSheet?.();
                  if (!sh) return null;
                  const rng = sh.getSelection?.()?.getActiveRange?.();
                  if (!rng) return null;
                  const ir = rng.getRange?.();
                  return {
                    sheet: sh.getSheetName?.(),
                    range: `${colLetter(ir.startColumn)}${ir.startRow + 1}:${colLetter(ir.endColumn)}${ir.endRow + 1}`,
                    values: rng.getValues?.() ?? [],
                  };
                } catch { return null; }
              }}
              setRange={(a1, values) => {
                try {
                  const rg = parseA1Range(String(a1));
                  if (!rg || !values.length) return null;
                  const sh = getAPI().getActiveWorkbook()?.getActiveSheet?.();
                  if (!sh) return null;
                  sh.getRange(rg.row, rg.col, values.length, values[0]?.length ?? 0).setValues(values);
                  markUserEdited();
                  return { written: values.length };
                } catch { return null; }
              }}
              getRange={(a1) => {
                try {
                  const rg = parseA1Range(String(a1));
                  if (!rg) return null;
                  const sh = getAPI().getActiveWorkbook()?.getActiveSheet?.();
                  if (!sh) return null;
                  return { sheet: sh.getSheetName?.(), range: a1, values: sh.getRange(rg.row, rg.col, rg.rows, rg.cols).getValues?.() ?? [] };
                } catch { return null; }
              }}
              onClose={() => openPage(null)}
              onDelete={() => {
                pagesRef.current[activeKey] = list.filter((p) => p.id !== page.id);
                openPage(null);
                setPagesVersion((v) => v + 1);
                markPagesEdited();
                savePagesNow();
              }}
            />
          ) : null;
        })()}
        <RowOutlineOverlay
          key={`row-${activeKey}-${groupVersion}`}
          groups={(groupsRef.current[activeKey] ?? []).filter((g) => g.kind === "row" && (!g.sheetId || g.sheetId === activeSheetId()))}
          onToggle={toggleGroup}
        />
        <FooterSum info={sumInfo} onAutoSum={autoSumFromSelection} />
        {!uiPrefs.minimal && (
          <DirectionBall
            showEdge={has("edgeNav")}
            showBall={has("navBall")}
            hidden={uiPrefs.hideNavWhenAgent && (showAgent || showMeta)}
          />
        )}
        <ColOutlineOverlay
          key={`col-${activeKey}-${groupVersion}`}
          groups={(groupsRef.current[activeKey] ?? []).filter((g) => g.kind === "col" && (!g.sheetId || g.sheetId === activeSheetId()))}
          onToggle={toggleGroup}
        />
      </div>

      {dragOver && (
        <div className="drop-overlay">
          <div className="drop-card">
            <div className="drop-icon">📄</div>
            <div>松开以打开 xlsx / csv 文件</div>
          </div>
        </div>
      )}

      {showSummary && summaryFieldsState && (
        <div className="modal-mask" onClick={() => setShowSummary(false)}>
          <div className="modal summary-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">生成汇总表</div>
            <div className="modal-hint">对当前选中的数据区（含表头行）按字段分组汇总，结果写入「汇总表」sheet，公式随数据联动。</div>
            {summaryHeaderLooksData && (
              <div className="summary-count-warning">
                <strong>第一行看起来不是表头</strong>（大多是数字/日期）。现在会把这一行数据当成字段名；如果选错了，请取消后从表头行开始重新选择。
              </div>
            )}
            {summaryColEstimate > 20 && (
              <div className={"summary-count-warning" + (summaryColEstimate > 50 ? " danger" : "")}>
                <strong>预计输出 {summaryColEstimate > 50 ? "超过 50" : summaryColEstimate} 列</strong>，列数较多，可能选错了列字段（例如把唯一编号、随机序列当成了分类字段）。
                {summaryColEstimate > 50 ? " 超过 50 列会中止生成，请减少列字段。" : " 请确认是否继续。"}
              </div>
            )}
            <div className="pivot-preview">
              <div className="pv-corner">透视布局</div>
              <div className="pv-cell pv-col">
                <span className="pv-label">列</span>
                <div className="assign-tags">
                  {sumCfg.colFields.length === 0 && <span className="assign-empty">未选择</span>}
                  {sumCfg.colFields.map((i, idx) => (
                    <span key={i} className="assign-tag">
                      {summaryFieldsState[i] || `第${i + 1}列`}
                      <button className="tag-move" title="上移" onClick={() => moveField("col", idx, -1)}>↑</button>
                      <button className="tag-move" title="下移" onClick={() => moveField("col", idx, 1)}>↓</button>
                      <button className="tag-x" title="移除"
                        onClick={() => setSumCfg((p) => ({ ...p, colFields: p.colFields.filter((x) => x !== i) }))}>×</button>
                    </span>
                  ))}
                </div>
              </div>
              <div className="pv-cell pv-row">
                <span className="pv-label">行</span>
                <div className="assign-tags">
                  {sumCfg.rowFields.length === 0 && <span className="assign-empty">未选择</span>}
                  {sumCfg.rowFields.map((i, idx) => (
                    <span key={i} className="assign-tag">
                      {summaryFieldsState[i] || `第${i + 1}列`}
                      <button className="tag-move" title="上移" onClick={() => moveField("row", idx, -1)}>↑</button>
                      <button className="tag-move" title="下移" onClick={() => moveField("row", idx, 1)}>↓</button>
                      <button className="tag-x" title="移除"
                        onClick={() => setSumCfg((p) => ({ ...p, rowFields: p.rowFields.filter((x) => x !== i) }))}>×</button>
                    </span>
                  ))}
                </div>
              </div>
              <div className="pv-cell pv-value">
                <span className="pv-label">值</span>
                <div className="assign-tags">
                  {sumCfg.values.length === 0 && <span className="assign-empty">未选择</span>}
                  {sumCfg.values.map((v, idx) => (
                    <span key={v.field} className="assign-tag value-tag">
                      {summaryFieldsState[v.field] || `第${v.field + 1}列`}
                      <span className="tag-agg">{AGG_LABEL[v.agg]}</span>
                      <button className="tag-move" title="上移" onClick={() => moveField("value", idx, -1)}>↑</button>
                      <button className="tag-move" title="下移" onClick={() => moveField("value", idx, 1)}>↓</button>
                      <button className="tag-x" title="移除"
                        onClick={() => setSumCfg((p) => ({ ...p, values: p.values.filter((x) => x.field !== v.field) }))}>×</button>
                    </span>
                  ))}
                </div>
              </div>
            </div>

            <div className="field-cloud">
              <div className="field-cloud-title">字段（点击选择角色）</div>
              <div className="field-cloud-chips"
                onPointerMove={(e) => {
                  const el = (e.target as HTMLElement)?.closest?.(".field-chip-btn") as HTMLElement | null;
                  const idx = Number(el?.dataset.fieldIndex);
                  if (!el || !Number.isInteger(idx)) return;
                  if (fieldMenu?.index !== idx) setFieldMenu({ anchor: el, index: idx });
                }}>
                {summaryFieldsState.map((h, i) => {
                  const isNum = typeOverrides[i] ?? !!summaryFieldTypes[i];
                  const v = sumCfg.values.find((x) => x.field === i);
                  const badges = [
                    sumCfg.rowFields.includes(i) ? "行" : "",
                    sumCfg.colFields.includes(i) ? "列" : "",
                    v ? `值·${AGG_LABEL[v.agg]}` : "",
                  ].filter(Boolean);
                  return (
                    <button key={i} data-field-index={i}
                      className={"field-chip-btn" + (isNum ? " num" : " txt") + (badges.length ? " used" : "")}
                      title={h || `第${i + 1}列`}
                      onMouseEnter={(e) => setFieldMenu({ anchor: e.currentTarget, index: i })}
                      onClick={(e) => setFieldMenu({ anchor: e.currentTarget, index: i })}>
                      {h || `第${i + 1}列`}
                      {badges.length > 0 && <span className="chip-badges">{badges.join("·")}</span>}
                    </button>
                  );
                })}
              </div>
              <div className="field-cloud-hint">
                <span className="type-dot txt" /> 文本型（默认计数）　<span className="type-dot num" /> 数值型（默认求和）
              </div>
            </div>
            <div className="modal-row">
              <label>金额单位</label>
              <select className="unit-select" value={sumCfg.unit} onChange={(e) => setSumCfg((p) => ({ ...p, unit: e.target.value as "yuan" | "wan" | "yi" }))}>
                <option value="yuan">元</option>
                <option value="wan">万元</option>
                <option value="yi">亿元</option>
              </select>
              <span className="inline-label">小数位</span>
              <select className="decimal-select" value={sumCfg.decimals} onChange={(e) => setSumCfg((p) => ({ ...p, decimals: Number(e.target.value) }))}>
                {[0, 1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
            {sumCfg.values.length > 1 && (
              <div className="modal-row split-row">
                <label>多值</label>
                <label className="pref-check split-check">
                  <input type="checkbox" checked={sumCfg.split}
                    onChange={(e) => setSumCfg((p) => ({ ...p, split: e.target.checked }))} />
                  <span>拆分为多个汇总表（每个值字段一张）</span>
                </label>
              </div>
            )}
            <div className="modal-actions">
              <button onClick={() => setShowSummary(false)}>取消</button>
              <button className="primary" onClick={onBuildSummary}>生成</button>
            </div>
          </div>
        </div>
      )}

      {fieldMenu && (
        <Popover anchor={fieldMenu.anchor} onClose={() => setFieldMenu(null)} width={230} anchorLeaveClose={false} closeOutside>
          <div className="field-menu-head">{summaryFieldsState?.[fieldMenu.index] || "字段"}</div>

          <div className="field-menu-section">
            <div className="field-menu-label">角色</div>
            <div className="field-menu-grid">
              <button className={"field-menu-btn" + (sumCfg.rowFields.includes(fieldMenu.index) ? " on" : "")}
                onClick={() => {
                  const i = fieldMenu.index;
                  setSumCfg((p) => ({ ...p, rowFields: p.rowFields.includes(i) ? p.rowFields.filter((x) => x !== i) : [...p.rowFields, i].sort((a, b) => a - b) }));
                  setFieldMenu(null);
                }}>行字段</button>
              <button className={"field-menu-btn" + (sumCfg.colFields.includes(fieldMenu.index) ? " on" : "")}
                onClick={() => {
                  const i = fieldMenu.index;
                  setSumCfg((p) => ({ ...p, colFields: p.colFields.includes(i) ? p.colFields.filter((x) => x !== i) : [...p.colFields, i].sort((a, b) => a - b) }));
                  setFieldMenu(null);
                }}>列字段</button>
            </div>
          </div>

          <div className="field-menu-section">
            <div className="field-menu-label">作为值</div>
            <div className="field-menu-grid">
              {(Object.keys(AGG_LABEL) as Agg[]).map((a) => {
                const active = sumCfg.values.find((x) => x.field === fieldMenu.index)?.agg === a;
                return (
                  <button key={a} className={"field-menu-btn" + (active ? " on" : "")}
                    onClick={() => {
                      const i = fieldMenu.index;
                      setSumCfg((p) => ({ ...p, values: [...p.values.filter((x) => x.field !== i), { field: i, agg: a }] }));
                      setFieldMenu(null);
                    }}>{AGG_LABEL[a]}</button>
                );
              })}
            </div>
          </div>

          <div className="field-menu-section">
            <div className="field-menu-label">字段类型</div>
            <div className="field-menu-grid cols2">
              <button className={"field-menu-btn" + ((typeOverrides[fieldMenu.index] ?? summaryFieldTypes[fieldMenu.index]) === true ? " on" : "")}
                onClick={() => {
                  setTypeOverrides((o) => ({ ...o, [fieldMenu.index]: true }));
                  setFieldMenu(null);
                }}>视为数值</button>
              <button className={"field-menu-btn" + ((typeOverrides[fieldMenu.index] ?? summaryFieldTypes[fieldMenu.index]) === false ? " on" : "")}
                onClick={() => {
                  setTypeOverrides((o) => ({ ...o, [fieldMenu.index]: false }));
                  setFieldMenu(null);
                }}>视为文本</button>
              <button className={"field-menu-btn" + (typeOverrides[fieldMenu.index] === undefined ? " on" : "")}
                onClick={() => {
                  setTypeOverrides((o) => { const n = { ...o }; delete n[fieldMenu.index]; return n; });
                  setFieldMenu(null);
                }}>恢复自动识别</button>
              <button className="field-menu-btn danger"
                onClick={() => {
                  const i = fieldMenu.index;
                  setSumCfg((p) => ({ ...p, rowFields: p.rowFields.filter((x) => x !== i), colFields: p.colFields.filter((x) => x !== i), values: p.values.filter((x) => x.field !== i) }));
                  setFieldMenu(null);
                }}>清除该字段</button>
            </div>
          </div>
        </Popover>
      )}

      {searchActive && !showSearch && (
        <div className="search-nav">
          <span className="search-nav-query">查找「{searchQ.trim()}」</span>
          <span className="search-nav-count">{searchPos + 1}/{searchResults.length}</span>
          <button onClick={() => void prevSearch()} title="上一个结果">上一个</button>
          <button onClick={() => void nextSearch()} title="下一个结果">下一个</button>
          <button className="search-nav-cancel" onClick={cancelSearch} title="退出查找（Esc）">取消</button>
        </div>
      )}

      {showSearch && (
        <div className="modal-mask" onClick={() => setShowSearch(false)}>
          <div className="modal search-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">查找</div>
            <div className="modal-hint">按单元格内容或公式查找；「下一个」逐条定位，「查找全部」列出结果，可生成带跳转链接的结果表。替换写回单元格原文，公式结果、显示值命中的会跳过。</div>
            <input className="search-input" autoFocus placeholder="输入关键词后回车查找下一个"
              value={searchQ}
              onChange={(e) => { setSearchQ(e.target.value); setSearchResults([]); setSearchPos(-1); }}
              onKeyDown={(e) => { if (e.key === "Enter") void nextSearch(); }} />
            <div className="search-replace-row">
              <input className="search-input" placeholder="替换为（留空则删除命中内容）"
                value={searchReplace}
                onChange={(e) => setSearchReplace(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void replaceOne(); }} />
              <button onClick={() => void replaceOne()} disabled={!searchResults.length}
                title={searchResults.length ? "替换当前定位的这一处，然后跳到下一处" : "没有可替换的命中：先输入关键词并查找"}>替换</button>
              <button onClick={() => void replaceAllHits()} disabled={!searchResults.length}
                title={searchResults.length ? "按当前查找范围一次替换全部命中，可 ⌘Z 一次整体撤销" : "没有可替换的命中：先输入关键词并查找"}>全部替换</button>
            </div>
            <div className="search-opts">
              <select value={searchScope} onChange={(e) => { setSearchScope(e.target.value as any); setSearchResults([]); setSearchPos(-1); }}>
                <option value="sheet">当前工作表</option>
                <option value="book">当前工作簿</option>
                <option value="all">所有工作簿</option>
              </select>
              <label className="pref-check">
                <input type="checkbox" checked={searchFormula}
                  onChange={(e) => { setSearchFormula(e.target.checked); setSearchResults([]); setSearchPos(-1); }} />
                同时搜索公式文本
              </label>
            </div>
            <div className="search-opts search-opts-more">
              <label className="pref-check" title="默认忽略大小写">
                <input type="checkbox" checked={searchOpts.caseSensitive}
                  onChange={(e) => setSearchOpts((p) => ({ ...p, caseSensitive: e.target.checked }))} />
                区分大小写
              </label>
              <label className="pref-check" title="单元格完整内容等于关键词才算命中（默认包含即命中）">
                <input type="checkbox" checked={searchOpts.wholeCell}
                  onChange={(e) => setSearchOpts((p) => ({ ...p, wholeCell: e.target.checked }))} />
                整个单元格匹配
              </label>
              <label className="pref-check" title="* 代表任意多个字符，? 代表单个字符；关闭时 * ? 按普通字符处理">
                <input type="checkbox" checked={searchOpts.wildcard}
                  onChange={(e) => setSearchOpts((p) => ({ ...p, wildcard: e.target.checked }))} />
                通配符 * ?
              </label>
            </div>
            <div className="search-actions">
              <button onClick={() => void nextSearch()}>下一个</button>
              <button onClick={() => void runSearch(true)}>查找全部</button>
              <button className="primary" onClick={() => void makeSearchSheet()} disabled={!searchResults.length}>生成结果表</button>
            </div>
            <div className="search-meta">
              {searchResults.length ? `共 ${searchResults.length} 条结果` : "尚未查找"}
            </div>
            {searchResults.length > 0 && (
              <div className="search-list">
                {searchResults.slice(0, 100).map((h, i) => (
                  <button key={`${h.docKey}-${h.sheetId}-${h.row}-${h.col}`}
                    className={"search-item" + (i === searchPos ? " on" : "")}
                    onClick={() => { setSearchPos(i); void jumpToHit(h); }}>
                    <span className="si-loc">{h.docName} / {h.sheetName}!{h.addr}</span>
                    <span className="si-val">{h.value}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="modal-actions">
              <button onClick={() => setShowSearch(false)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {showChart && (
        <div className="modal-mask" onClick={() => { setShowChart(false); setEditingChartId(null); }}>
          <div className="modal chart-modal chart-modal-wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">{editingChartId ? "编辑图表" : "插入图表"}</div>
            <div className="modal-hint">先确认数据范围，再手动选择分类轴（单选）和数值系列（可多选）；右侧实时预览。首行文本自动作为系列名。</div>
            <div className="chart-config-layout">
              <div className="chart-config-left">
                <input id="chart-title-input" className="input chart-title-input" value={chartTitle}
                  onChange={(e) => setChartTitle(e.target.value)} placeholder="图表标题" />
                <input className="input chart-title-input chart-subtitle-input" value={chartSubtitle}
                  onChange={(e) => setChartSubtitle(e.target.value)} placeholder="副标题（可选，默认空白）" />

                <div className="chart-kind-grid compact">
                  {([
                    ["bar", "柱状图", false],
                    ["line", "折线图", false],
                    ["pie", "饼图", false],
                    ["doughnut", "圆环图", false],
                    ["area", "面积图", false],
                    ["heatmap", "热力图", false],
                    ["bubble", "气泡图", false],
                    ["combo", "组合图", false],
                  ] as const).map(([k, label, h]) => (
                    <button key={label}
                      className={"chart-kind-btn" + (chartKind === k ? " on" : "")}
                      title={label} aria-label={label}
                      onClick={() => {
                        setChartKind(k);
                        if (k !== "bar") setChartHorizontal(false);
                        if (k === "combo") {
                          if (chartValueCols.length > 2) {
                            setChartValueCols(chartValueCols.slice(0, 2));
                            showToast("组合图最多选择 2 个数值系列，已保留前两个");
                          }
                          setChartComboSwap(false);
                        }
                        setChartGrouping(k === "line" ? "standard" : "clustered");
                      }}><ChartTypeGlyph kind={k} horizontal={h} /></button>
                  ))}
                </div>
                <div className="chart-option-row chart-grouping-row">
                  {chartKind === "bar" || chartKind === "line" || chartKind === "area" || chartKind === "combo" ? (
                    <>
                      <span className="chart-option-label">排列方式：</span>
                      {([["clustered", "分组"], ["stacked", "堆积"], ["percentStacked", "百分比"]] as const).map(([g, label]) => (
                        <button key={g} className={"seg-btn" + (chartGrouping === g ? " on" : "")}
                          onClick={() => setChartGrouping(g)}>{label}</button>
                      ))}
                      {chartKind === "bar" && (
                        <label className="chart-check inline">
                          <input type="checkbox" checked={chartHorizontal} onChange={(e) => setChartHorizontal(e.target.checked)} />
                          横向
                        </label>
                      )}
                    </>
                  ) : <span className="chart-field-hint">圆环图 / 热力图 / 气泡图无分组排列</span>}
                </div>

                <div className="chart-tabs">
                  {([["data", "数据"], ["labels", "标签"], ["axes", "坐标轴"], ["legend", "图例"]] as const).map(([k, label]) => (
                    <button key={k} role="tab" aria-selected={chartTab === k}
                      className={"chart-tab" + (chartTab === k ? " on" : "")} onClick={() => setChartTab(k)}>{label}</button>
                  ))}
                </div>

                <div className="chart-scroll-body">
                {chartTab === "data" && (
                  <div className="chart-tab-panel">
                    <div className="chart-option-card">
                      <div className="chart-card-title">数据范围</div>
                      <div className="chart-range-row">
                        <input className="input" value={chartRangeText} onChange={(e) => setChartRangeText(e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") readChartFields(chartRangeText); }} placeholder="A1:C10" />
                        <button className="seg-btn" onClick={() => readChartFields(chartRangeText)}>读取</button>
                        <button className="seg-btn" title="扩展为当前连续数据区（类似 Ctrl+A）" onClick={expandChartRange}>扩展</button>
                      </div>
                      <div className="chart-option-row">
                        <label className="chart-check inline">
                          <input type="checkbox" checked={chartAggregate} disabled={chartCategoryCol == null}
                            onChange={(e) => setChartAggregate(e.target.checked)} />
                          重复分类聚合
                        </label>
                        <label className="chart-check inline">
                          <input type="checkbox" checked={chartSeparateSheet} onChange={(e) => setChartSeparateSheet(e.target.checked)} />
                          放入单独 Sheet
                        </label>
                      </div>
                    </div>
                    <div className="chart-option-card">
                      <div className="chart-card-title">分类轴（单选）</div>
                      <div className="chart-field-chips">
                        {chartFields.length === 0 && <span className="assign-empty">先读取数据范围</span>}
                        {chartFields.map((f, i) => (
                          <button key={i} className={"chart-field-chip" + (f.numeric ? " num" : " txt") + (chartCategoryCol === i ? " on" : "")}
                            title={f.name}
                            onClick={() => { setChartCategoryCol(i); setChartValueCols((p) => p.filter((x) => x !== i)); }}>
                            {f.name}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="chart-option-card">
                      <div className="chart-card-title">数值系列（可多选）</div>
                      <div className="chart-field-chips">
                        {chartFields.map((f, i) => (
                          <button key={i} className={"chart-field-chip" + (f.numeric ? " num" : " txt") + (chartValueCols.includes(i) ? " on" : "")}
                            title={f.name}
                            onClick={() => {
                              if (chartKind === "combo" && !chartValueCols.includes(i) && chartValueCols.length >= 2) {
                                showToast("组合图最多选择 2 个数值系列");
                                return;
                              }
                              if (!chartFields[i]?.numeric) setChartAggregate(true);
                              setChartValueCols(chartValueCols.includes(i)
                                ? chartValueCols.filter((x) => x !== i)
                                : [...chartValueCols, i].sort((a, b) => a - b));
                            }}>
                            {f.name}
                          </button>
                        ))}
                      </div>
                      <div className="chart-field-hint">虚线框为数值字段；圆环图只取第一个系列。</div>
                      {chartKind === "bubble" && <div className="chart-field-hint">气泡图：第一个数值字段作 Y 轴，第二个数值字段作气泡大小。</div>}
                      <div className="chart-field-type-legend">
                        <span className="type-dot txt" /> 文本型（默认计数）
                        <span className="type-dot num" /> 数值型（默认求和）
                      </div>
                    </div>
                    {chartKind === "combo" && (
                      <div className="chart-option-card">
                        <div className="chart-card-title">组合图主次轴</div>
                        {chartValueCols.length < 2 ? (
                          <span className="assign-empty">请选择 2 个数值系列：主轴柱状，次轴折线</span>
                        ) : (
                          <div className="chart-combo-summary">
                            <div className="chart-combo-lines">
                              <span className="chart-combo-label">主轴：</span>
                              <span className="chart-combo-value">{chartFields[chartComboSwap ? chartValueCols[1] : chartValueCols[0]]?.name ?? "系列1"}（柱状）</span>
                              <span className="chart-combo-label">次轴：</span>
                              <span className="chart-combo-value">{chartFields[chartComboSwap ? chartValueCols[0] : chartValueCols[1]]?.name ?? "系列2"}（折线）</span>
                            </div>
                            <button className="chart-swap-btn" title="切换主次轴" aria-label="切换主次轴"
                              onClick={toggleComboAxes}>
                              <IconArrowsUpDown size={16} />
                            </button>
                          </div>
                        )}
                        <div className="chart-field-hint">组合图最多 2 个数值系列；主轴固定柱状，次轴固定折线。</div>
                      </div>
                    )}
                  </div>
                )}

                {chartTab === "labels" && (
                  <div className="chart-tab-panel">
                    {chartKind === "combo" ? (
                      <>
                        <div className="chart-option-card">
                          <div className="chart-card-title">柱状系列标签</div>
                          <label className="chart-check">
                            <input type="checkbox" checked={chartBarDataLabels} onChange={(e) => setChartBarDataLabels(e.target.checked)} />
                            显示柱状数据标签
                          </label>
                          <div className="chart-compact-row">
                            <span className="chart-option-label">位置</span>
                            {([["center", "居中"], ["top", "最上面"]] as const).map(([k, label]) => (
                              <button key={k} className={"seg-btn" + (chartBarLabelPos === k ? " on" : "")} onClick={() => setChartBarLabelPos(k)}>{label}</button>
                            ))}
                          </div>
                          <div className="chart-compact-row">
                            <span className="chart-option-label">格式</span>
                            <select className="unit-select" value={chartBarLabelFormat} onChange={(e) => setChartBarLabelFormat(e.target.value as ChartValueFormat)}>
                              <option value="raw">原值</option><option value="wan">万</option><option value="yi">亿</option><option value="percent">百分比</option>
                            </select>
                            <span className="chart-option-label">小数</span>
                            <input className="input chart-num-input" type="number" min={0} max={4} value={chartBarLabelDecimals}
                              onChange={(e) => setChartBarLabelDecimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                          </div>
                        </div>
                        <div className="chart-option-card">
                          <div className="chart-card-title">折线系列标签</div>
                          <label className="chart-check">
                            <input type="checkbox" checked={chartLineDataLabels} onChange={(e) => setChartLineDataLabels(e.target.checked)} />
                            显示折线数据标签
                          </label>
                          <div className="chart-compact-row">
                            <span className="chart-option-label">位置</span>
                            {([["center", "居中"], ["top", "最上面"]] as const).map(([k, label]) => (
                              <button key={k} className={"seg-btn" + (chartLineLabelPos === k ? " on" : "")} onClick={() => setChartLineLabelPos(k)}>{label}</button>
                            ))}
                          </div>
                          <div className="chart-compact-row">
                            <span className="chart-option-label">格式</span>
                            <select className="unit-select" value={chartLineLabelFormat} onChange={(e) => setChartLineLabelFormat(e.target.value as ChartValueFormat)}>
                              <option value="raw">原值</option><option value="wan">万</option><option value="yi">亿</option><option value="percent">百分比</option>
                            </select>
                            <span className="chart-option-label">小数</span>
                            <input className="input chart-num-input" type="number" min={0} max={4} value={chartLineLabelDecimals}
                              onChange={(e) => setChartLineLabelDecimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                          </div>
                        </div>
                        <div className="chart-field-hint" style={{ marginTop: 0 }}>组合图的柱状与折线标签分别生效。</div>
                      </>
                    ) : (
                    <div className="chart-option-card">
                      <div className="chart-card-title">数据标签</div>
                    <label className="chart-check">
                      <input type="checkbox" checked={chartDataLabels} onChange={(e) => setChartDataLabels(e.target.checked)} />
                      显示数据标签
                    </label>
                    <div className="chart-compact-row">
                      <span className="chart-option-label">位置</span>
                      {([["center", "居中"], ["top", "最上面"]] as const).map(([k, label]) => (
                        <button key={k} className={"seg-btn" + (chartDataLabelPos === k ? " on" : "")} onClick={() => setChartDataLabelPos(k)}>{label}</button>
                      ))}
                    </div>
                    <div className="chart-compact-row">
                      <span className="chart-option-label">格式</span>
                      <select className="unit-select" value={chartLabelFormat} onChange={(e) => setChartLabelFormat(e.target.value as ChartValueFormat)}>
                        <option value="raw">原值</option><option value="wan">万</option><option value="yi">亿</option><option value="percent">百分比</option>
                      </select>
                      <span className="chart-option-label">小数</span>
                      <input className="input chart-num-input" type="number" min={0} max={4} value={chartLabelDecimals}
                        onChange={(e) => setChartLabelDecimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                    </div>
                    </div>
                    )}
                    {chartPreviewModel?.series?.length > 0 && (
                      <div className="chart-option-card">
                        <div className="chart-card-title">图例标签</div>
                        {chartPreviewModel.series.map((s: any, i: number) => (
                          <div className="chart-labeled-row" key={i}>
                            <span title={s.name || `系列${i + 1}`}>{s.name || `系列${i + 1}`}</span>
                            <input className="input" value={chartSeriesLabels[i] ?? s.name ?? ""}
                              placeholder={s.name ?? `系列${i + 1}`}
                              onChange={(e) => setChartSeriesLabels((prev) => {
                                const next = [...prev];
                                next[i] = e.target.value;
                                return next;
                              })} />
                          </div>
                        ))}
                        <div className="chart-field-hint">修改后图例和悬停提示同步显示。</div>
                      </div>
                    )}
                  </div>
                )}

                {chartTab === "axes" && (
                  <div className="chart-tab-panel">
                    <div className="chart-option-card">
                      <div className="chart-card-title">轴标题</div>
                      <label className="chart-check">
                        <input type="checkbox" checked={chartShowAxisTitles} onChange={(e) => setChartShowAxisTitles(e.target.checked)} />
                        显示轴标题
                      </label>
                    <div className="chart-labeled-row">
                      <span>横轴标题</span>
                      <input className="input" value={chartAxisX} onChange={(e) => setChartAxisX(e.target.value)} placeholder="可选" />
                      <label className="chart-axis-title-check" title="显示横轴标题">
                        <input type="checkbox" checked={chartShowAxisXTitle} onChange={(e) => setChartShowAxisXTitle(e.target.checked)} />
                      </label>
                    </div>
                    <div className="chart-labeled-row">
                      <span>纵轴（左）标题</span>
                      <input className="input" value={chartAxisY} onChange={(e) => setChartAxisY(e.target.value)} placeholder="可选" />
                      <label className="chart-axis-title-check" title="显示纵轴（左）标题">
                        <input type="checkbox" checked={chartShowAxisYTitle} onChange={(e) => setChartShowAxisYTitle(e.target.checked)} />
                      </label>
                    </div>
                    {chartKind === "combo" && (
                      <div className="chart-labeled-row">
                        <span>纵轴（右）标题</span>
                        <input className="input" value={chartAxisY2} onChange={(e) => setChartAxisY2(e.target.value)} placeholder="可选，次坐标轴" />
                        <label className="chart-axis-title-check" title="显示纵轴（右）标题">
                          <input type="checkbox" checked={chartShowAxisY2Title} onChange={(e) => setChartShowAxisY2Title(e.target.checked)} />
                        </label>
                      </div>
                    )}
                    </div>
                    <div className="chart-option-card">
                      <div className="chart-card-title">刻度与数值</div>
                    <label className="chart-check">
                      <input type="checkbox" checked={chartLinkFormat} onChange={(e) => setChartLinkFormat(e.target.checked)} />
                      刻度单位与标签单位一致
                    </label>
                    <div className="chart-format-row">
                      <span>纵轴</span>
                      <select className="unit-select" disabled={chartLinkFormat}
                        value={chartLinkFormat ? (chartKind === "combo" ? chartBarLabelFormat : chartLabelFormat) : chartAxisFormat}
                        onChange={(e) => setChartAxisFormat(e.target.value as ChartValueFormat)}>
                        <option value="raw">原值</option><option value="wan">万</option><option value="yi">亿</option><option value="percent">百分比</option>
                      </select>
                      <span className="chart-format-unit">小数</span>
                      <input className="input chart-num-input" type="number" min={0} max={4} value={chartAxisDecimals}
                        onChange={(e) => setChartAxisDecimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                    </div>
                    {chartKind === "combo" && (
                      <div className="chart-field-hint" style={{ marginTop: 0 }}>主轴/次轴在「数据 → 组合图主次轴」中切换。</div>
                    )}
                    {chartKind === "combo" && chartValueCols.length > 1 && (
                      <div className="chart-format-row">
                        <span>右轴</span>
                        <select className="unit-select" disabled={chartLinkFormat}
                          value={chartLinkFormat ? (chartKind === "combo" ? chartLineLabelFormat : chartLabelFormat) : chartAxis2Format}
                          onChange={(e) => setChartAxis2Format(e.target.value as ChartValueFormat)}>
                          <option value="raw">原值</option><option value="wan">万</option><option value="yi">亿</option><option value="percent">百分比</option>
                        </select>
                        <span className="chart-format-unit">小数</span>
                        <input className="input chart-num-input" type="number" min={0} max={4} value={chartAxis2Decimals}
                          onChange={(e) => setChartAxis2Decimals(Math.max(0, Math.min(4, Number(e.target.value) || 0)))} />
                      </div>
                    )}
                    <div className="chart-compact-row chart-scale-row">
                      <span className="chart-option-label">显示刻度</span>
                      <label className="chart-check inline">
                        <input type="checkbox" checked={chartShowAxisX} onChange={(e) => setChartShowAxisX(e.target.checked)} />
                        横轴
                      </label>
                      <label className="chart-check inline">
                        <input type="checkbox" checked={chartShowAxisY} onChange={(e) => setChartShowAxisY(e.target.checked)} />
                        纵轴
                      </label>
                      {chartKind === "combo" && chartValueCols.length > 1 && (
                        <label className="chart-check inline">
                          <input type="checkbox" checked={chartShowAxisY2} onChange={(e) => setChartShowAxisY2(e.target.checked)} />
                          右轴
                        </label>
                      )}
                    </div>
                    <div className="chart-field-hint">轴标题居中，坐标轴默认加粗。{chartLinkFormat ? " 刻度单位跟随标签单位。" : ""}</div>
                    </div>
                  </div>
                )}

                {chartTab === "legend" && (
                  <div className="chart-tab-panel">
                    {chartKind === "heatmap" && <div className="chart-field-hint" style={{ marginTop: 0 }}>热力图用底部色阶表示数值，图例位置不适用。</div>}
                    {chartKind === "bubble" && <div className="chart-field-hint" style={{ marginTop: 0 }}>气泡图为单系列，图例自动隐藏。</div>}
                    <div className="chart-option-card">
                      <div className="chart-card-title">图例位置</div>
                    <div className="legend-pos-grid">
                      {([["top", "上（图表外）"], ["bottom", "下（图表外）"], ["right", "右（图表外）"], ["leftTop", "左上（图表内）"], ["rightTop", "右上（图表内）"], ["none", "不显示"]] as const).map(([k, label]) => (
                        <button key={k} className={"legend-pos-btn" + (chartLegend === k ? " on" : "")}
                          title={label} aria-label={label} onClick={() => setChartLegend(k)}>
                          <LegendPosGlyph pos={k} />
                        </button>
                      ))}
                    </div>
                    <div className="chart-field-hint">上/下/右在图表外；左上/右上在图表内。</div>
                    <label className="chart-check">
                      <input type="checkbox" checked={chartLegendBorder} onChange={(e) => setChartLegendBorder(e.target.checked)} />
                      显示图例边框
                    </label>
                    </div>
                    <div className="chart-option-card">
                      <div className="chart-card-title">配色</div>
                      <div className="chart-palette-grid">
                        {Object.entries(CHART_PALETTES).map(([k, colors]) => (
                          <button key={k} className={"chart-palette-item" + (chartPalette === k ? " on" : "")}
                            onClick={() => setChartPalette(k as any)}>
                            <span className="chart-palette-swatch" style={{ background: `linear-gradient(90deg, ${colors[0]} 0 34%, ${colors[1] ?? colors[0]} 34% 67%, ${colors[2] ?? colors[0]} 67%)` }} />
                            <span>{({ office: "办公", warm: "暖色", cool: "冷色", mono: "黑白" } as any)[k]}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                </div>
              </div>
              <div className="chart-config-right">
                <div className="field-cloud-title">实时预览</div>
                <ChartPreview model={chartPreviewModel} />
                <div className="chart-field-hint">保存时写入 Excel 原生图表；导入图表也可按此修改。</div>
              </div>
            </div>
            <div className="modal-actions">
              <button onClick={() => { setShowChart(false); setEditingChartId(null); }}>取消</button>
              <button className="primary" onClick={insertChart}>{editingChartId ? "保存图表" : "插入图表"}</button>
            </div>
          </div>
        </div>
      )}

      {helpMode && (
        <div className="help-mode-bar">
          <span>帮助模式 · 悬停或点击界面控件查看说明</span>
          <button onClick={() => setHelpMode(false)}>退出 Esc</button>
        </div>
      )}
      {helpMode && helpRing && (
        <div className="help-target-ring" style={{ left: helpRing.left, top: helpRing.top, width: helpRing.width, height: helpRing.height }} />
      )}
      {helpMode && helpHover && (
        <aside ref={helpFloatRef} className="help-float"
          style={helpFloatPos ? ({ left: helpFloatPos.left, top: helpFloatPos.top, transform: "none" } as CSSProperties) : undefined}>
          <div className="help-float-cat">{helpHover.category}</div>
          <div className="help-float-title">{helpHover.title}</div>
          {(() => { const b = helpButton(helpHover.id); return b ? (
            <div className="help-button-preview float">
              <span className="help-button-icon">{b.text ? <b className="help-button-text">{b.text}</b> : b.icon ? <Icon name={b.icon} /> : "?"}</span>
              <span className="help-button-label">{b.label}</span>
              <span className="help-button-tag">功能区按钮</span>
            </div>
          ) : null; })()}
          <div className="help-float-summary">{helpHover.summary}</div>
          <div className="help-float-detail">{helpHover.detail}</div>
          {helpHover.example && <div className="help-float-note">示例：{helpHover.example}</div>}
          {helpHover.shortcut && <div className="help-float-note">快捷键：{helpHover.shortcut}</div>}
          {helpHover.docs && <div className="help-float-note">文档：{helpHover.docs}</div>}
        </aside>
      )}

      {opening && (
        <div className="opening-overlay" role="status" aria-live="polite">
          <div className="opening-card">
            <div className="opening-spinner" />
            <div className="opening-title">{opening.title}</div>
            <div className="opening-hint">大文件解析需要一些时间，期间窗口可能暂时无响应</div>
          </div>
        </div>
      )}

      {nativeSummary && (
        <NativeSummaryModal {...nativeSummary} onClose={() => setNativeSummary(null)}
          onCreate={(title, table) => void createNativeSummaryDoc(title, table)} />
      )}

      {nativePath && <NativeDataModal path={nativePath} onClose={() => setNativePath(null)} />}

      {showMeta && (
        <MetaPanel
          onClose={() => setShowMeta(false)}
          onSelectSheet={(sheetId: string) => {
            const wb = (getAPI() as any).getActiveWorkbook?.();
            const sh = (wb?.getSheets?.() ?? []).find((x: any) => String(x.getSheetId?.()) === sheetId);
            if (sh) { wb.setActiveSheet?.(sh); }
          }}
        />
      )}
      {(showAgent || showVoice) && (
        <AgentSidebar
          apiKey={agentKey}
          prefsSummary={prefsPrompt(aiPrefs)}
          customInstructions={aiPrefs.customInstructions}
          connected={!!agentKey}
          voiceMode={!showAgent && showVoice}
          onSwitchMode={(voice: boolean) => { setShowVoice(voice); setShowAgent(!voice); }}
          onStatus={setVoiceStatus}
          wakeWord={aiPrefs.wakeWord}
          voiceName={aiPrefs.voiceName}
          voiceRate={aiPrefs.voiceRate}
          voicePitch={aiPrefs.voicePitch}
          ttsVoice={aiPrefs.ttsVoice}
          voiceSensitivity={aiPrefs.voiceSensitivity}
          onOpenSettings={() => { setShowAgent(false); setShowVoice(false); setShowSettings(true); setSettingsTab("ai"); }}
          model={aiPrefs.model}
          mode={aiPrefs.permissionMode}
          onMode={(m) => updateAiPrefs({ permissionMode: m })}
          autoCompact={aiPrefs.autoCompact}
          compactPercent={aiPrefs.compactPercent}
          summaryMaxChars={aiPrefs.summaryMaxChars}
          maxToolRounds={aiPrefs.maxToolRounds}
          compactKeep={aiPrefs.compactKeep}
          // 引用/补全用的名字目录：直接读应用状态，生产包（没有 __SHEETX__ 调试钩子）也能用
          catalog={{
            sheets: (() => {
              try {
                return ((getAPI() as any).getActiveWorkbook?.()?.getSheets?.() ?? []).map((s: any) => String(s.getSheetName?.() ?? "")).filter(Boolean);
              } catch { return []; }
            })(),
            workbooks: (docsRef.current ?? []).map((d) => String(d.name ?? "")).filter(Boolean),
            charts: (chartsRef.current[activeKey] ?? []).map((c: any) => String(c.title ?? "")).filter(Boolean),
            pages: (pagesRef.current[activeKey] ?? []).map((p: any) => String(p.title ?? "")).filter(Boolean),
          }}
          showToolCalls={aiPrefs.showToolCalls}
          keepHistory={aiPrefs.keepHistory}
          allowWholeSheet={aiPrefs.allowWholeSheet}
          runTool={runAgentTool}
          runTask={runTask}
          locateTool={(name: string, args: any) => {
            const isTask = name === "task";
            const task = isTask ? String(args?.task ?? "") : name;
            const p = isTask ? (args?.params ?? {}) : (args ?? {});
            // 旧工具名（历史调用）：直接按行列选中
            const legacyBox = !isTask && ["format_range", "write_range", "clear_range", "sort_range"].includes(name)
              && Number.isFinite(Number(p?.startRow)) && Number.isFinite(Number(p?.startCol));
            if (legacyBox) {
              void runAgentTool("select_range", {
                sheet: p.sheet,
                startRow: Number(p.startRow),
                startCol: Number(p.startCol),
                rows: Math.max(1, Number(p.rows ?? 1)),
                cols: Math.max(1, Number(p.cols ?? 1)),
              });
              return;
            }
            if (!isTask && (name === "switch_sheet" || name === "delete_sheet")) {
              void runAgentTool("switch_sheet", { name: p.name });
              return;
            }
            // 现在模型发的都是 task：用任务的参数（以及名称类任务的表名）去选中并滚动
            const sheetName = typeof p.sheet === "string" && p.sheet.trim()
              ? p.sheet.trim()
              : (["switch-sheet", "new-sheet", "delete-sheet"].includes(task) ? String(p.name ?? "").trim()
                : task === "rename-sheet" ? String(p.from ?? p.to ?? "").trim() : "");
            let range = typeof p.range === "string" ? p.range.trim() : "";
            if (!range && Number.isFinite(Number(p.startRow)) && Number.isFinite(Number(p.startCol))) {
              const r0 = Number(p.startRow), c0 = Number(p.startCol);
              const nRows = Math.max(1, Number(p.rows ?? 1)), nCols = Math.max(1, Number(p.cols ?? 1));
              range = `${colLetter(c0)}${r0 + 1}:${colLetter(c0 + nCols - 1)}${r0 + nRows}`;
            }
            const target: any = {};
            if (sheetName) target.sheet = sheetName;
            if (range) target.range = range;
            else if (/-(rows|cols)$/.test(task) && Number.isFinite(Number(p.index))) {
              target.row = Math.max(0, Number(p.index));
              target.col = 0;
            }
            if (!target.sheet && !target.range && !Number.isFinite(target.row)) return;
            void runTask("scroll-to", target)
              .then((r: any) => showToast(`已定位到「${r?.sheet ?? (sheetName || "当前表")}」${r?.visible ? " " + r.visible : ""}`))
              .catch((e: any) => showToast(`定位失败：${e?.message ?? e}`));
          }}
          getContext={agentContextInfo}
          companionAction={companionAction}
          onUndo={agentUndo}
          onClose={() => { setShowAgent(false); setShowVoice(false); }}
        />
      )}

      {/* AI 伴随浮条：独立浮动层，不改动现有布局；pageOpen 控制页面 iframe 的 300ms 轮询只在页面打开时存在 */}
      <CompanionLayer host={companionHostRef.current!} pageOpen={activePageId != null} />

      {!showVoice && !showAgent && (
        <button className={"siri-orb " + voiceStatus} title="语音助手" aria-label="打开语音助手"
          onClick={() => { setShowAgent(false); setShowVoice(true); }}>
          <span className="siri-orb-ring" />
          <IconMicrophone size={20} stroke={1.8} />
        </button>
      )}

      {dataQuery && (
        <DataQueryModal headers={dataQuery.headers} totalRows={dataQuery.totalRows}
          getChunk={dataQuery.getChunk} onClose={() => setDataQuery(null)}
          sourceSheetName={dataQuery.sourceSheetName} sheets={dataQuery.sheets}
          getSheetPreview={dataQuery.getSheetPreview} onInsert={dataQuery.onInsert} />
      )}

      {sizeDlg && (
        <div className="modal-mask" onClick={() => setSizeDlg(null)}>
          <div className="modal daily-size-modal" onClick={(e) => e.stopPropagation()}>
            <div className="dq-head">
              <div>
                <div className="dq-title">行高 / 列宽</div>
                <div className="dq-sub">对选中的{sizeDlg.target === "row" ? "行" : "列"}批量设置 · 单位：像素</div>
              </div>
              <button className="settings-close" title="关闭" onClick={() => setSizeDlg(null)}>×</button>
            </div>
            <div className="daily-size-body">
              <div className="daily-size-tabs" role="tablist">
                <button type="button" className={"daily-size-tab" + (sizeDlg.target === "row" ? " on" : "")}
                  onClick={() => setSizeDlg(sizeDialogFor("row") ?? sizeDlg)}>行高</button>
                <button type="button" className={"daily-size-tab" + (sizeDlg.target === "col" ? " on" : "")}
                  onClick={() => setSizeDlg(sizeDialogFor("col") ?? sizeDlg)}>列宽</button>
              </div>
              <label className="daily-size-row">
                <span>{sizeDlg.target === "row" ? `行高（${sizeDlg.range}）` : `列宽（${sizeDlg.range}）`}</span>
                <input type="number" className="input daily-size-input" autoFocus
                  min={sizeDlg.target === "row" ? 10 : 20} max={sizeDlg.target === "row" ? 400 : 800}
                  value={sizeDlg.value}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setSizeDlg((p) => (p ? { ...p, value: Number.isFinite(n) ? n : 0 } : p));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { e.preventDefault(); void applySizeDialog(); }
                    if (e.key === "Escape") setSizeDlg(null);
                  }}
                />
                <span className="daily-size-unit">像素</span>
              </label>
              <div className="daily-size-note">范围：{sizeDlg.target === "row" ? "行高 10–400" : "列宽 20–800"}；确定后对选中的每一{sizeDlg.target === "row" ? "行" : "列"}生效，⌘Z 可撤销。</div>
            </div>
            <div className="formula-fix-foot">
              <button onClick={() => setSizeDlg(null)}>取消</button>
              <button className="primary" onClick={() => void applySizeDialog()}>确定</button>
            </div>
          </div>
        </div>
      )}

      {formulaConfirm && (
        <div className="modal-mask" onClick={() => setFormulaConfirm(null)}>
          <div className="modal formula-fix-modal" onClick={(e) => e.stopPropagation()}>
            <div className="dq-head">
              <div>
                <div className="dq-title">公式修正确认</div>
                <div className="dq-sub">检测到可自动修正的格式问题，确认后才会写入单元格。</div>
              </div>
              <button className="settings-close" title="关闭" onClick={() => setFormulaConfirm(null)}>×</button>
            </div>
            <div className="formula-fix-body">
              <div className="formula-fix-label">原公式</div>
              <pre className="formula-fix-code old">{formulaConfirm.original}</pre>
              <div className="formula-fix-label">修正后</div>
              <pre className="formula-fix-code new">{formulaConfirm.corrected}</pre>
              {!!formulaConfirm.warnings.length && (
                <ul className="formula-fix-warnings">{formulaConfirm.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
              )}
              <label className="formula-fix-keep">
                <input type="checkbox" checked={!formulaWriteValues} onChange={(e) => setFormulaWriteValues(!e.target.checked)} />
                保留公式（取消勾选则只写入计算结果值）
              </label>
              <div className="formula-fix-note">说明：PIVOT/WHERE 的第 6 个参数是“数值化”，不是“保留公式”。是否保留公式由这里控制。</div>
            </div>
            <div className="formula-fix-foot">
              <button onClick={() => setFormulaConfirm(null)}>取消</button>
              <button onClick={() => {
                const original = formulaConfirm.original;
                formulaConfirm.apply(original, formulaWriteValues);
                setFormulaConfirm(null);
              }}>仍用原公式</button>
              <button className="primary" onClick={() => {
                const corrected = formulaConfirm.corrected;
                formulaConfirm.apply(corrected, formulaWriteValues);
                setFormulaConfirm(null);
                showToast("已应用修正公式");
              }}>使用修正公式</button>
            </div>
          </div>
        </div>
      )}

      {showHelp && (
        <div className="modal-mask" onClick={() => setShowHelp(false)}>
          <div className="modal help-modal" onClick={(e) => e.stopPropagation()}>
            <div className="help-head">
              <div>
                <div className="help-title"><span className="help-title-icon"><Icon name="hand" /></span>帮助中心</div>
                <div className="help-sub">按索引浏览，或搜索功能名/关键词</div>
              </div>
              <button className="settings-close" title="关闭" onClick={() => setShowHelp(false)}>×</button>
            </div>
            <div className="help-search">
              <input className="input" autoFocus value={helpQuery}
                onChange={(e) => { setHelpQuery(e.target.value); }}
                placeholder="搜索：汇总、图表、保存、快捷键…" />
              <span>{helpFiltered.length} 条</span>
            </div>
            <div className="help-body">
              <nav className="help-nav">
                {HELP_CATEGORIES.map((cat) => {
                  const items = helpFiltered.filter((e) => e.category === cat);
                  if (!items.length) return null;
                  return (
                    <div className="help-nav-group" key={cat}>
                      <div className="help-nav-title">{cat}</div>
                      {items.map((e) => {
                        const b = helpButton(e.id);
                        return (
                          <button key={e.id} className={"help-nav-item" + (helpSelected.id === e.id ? " on" : "")}
                            onClick={() => setHelpEntryId(e.id)}>
                            <span className="help-nav-icon">{b?.text ? <b>{b.text}</b> : b?.icon ? <Icon name={b.icon} /> : <i />}</span>
                            <span className="help-nav-label">{e.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
                {!helpFiltered.length && <div className="help-empty">没有匹配的帮助条目</div>}
              </nav>
              <article className="help-content">
                <div className="help-content-cat">{helpSelected.category}</div>
                <h2>{helpSelected.title}</h2>
                {(() => { const b = helpButton(helpSelected.id); return b ? (
                  <div className="help-button-preview">
                    <span className="help-button-icon">{b.text ? <b className="help-button-text">{b.text}</b> : b.icon ? <Icon name={b.icon} /> : "?"}</span>
                    <span className="help-button-label">{b.label}</span>
                    <span className="help-button-tag">功能区按钮</span>
                  </div>
                ) : null; })()}
                {helpVisual(helpSelected.id) && <HelpVisual kind={helpVisual(helpSelected.id)!} />}
                <p className="help-content-summary">{helpSelected.summary}</p>
                <p>{helpSelected.detail}</p>
                {helpSelected.example && <div className="help-example"><b>示例</b><br />{helpSelected.example}</div>}
                {helpSelected.shortcut && <div className="help-meta">快捷键：{helpSelected.shortcut}</div>}
                {helpSelected.docs && <div className="help-meta">相关文档：{helpSelected.docs}</div>}
                {helpSelected.keywords?.length ? <div className="help-meta">关键词：{helpSelected.keywords.join(" / ")}</div> : null}
              </article>
            </div>
            <div className="help-actions">
              <button onClick={() => { setShowHelp(false); setHelpMode(true); }}>进入帮助模式</button>
              <button className="primary" onClick={() => setShowHelp(false)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {showPages && (
        <div className="page-list-overlay" onClick={() => setShowPages(false)}>
          <div className="page-list-modal page-gallery-modal" onClick={(e) => e.stopPropagation()}>
            <div className="page-list-head">
              <span>我的页面</span>
              <div className="page-list-actions">
                <button className="page-btn" onClick={() => {
                  const pg = createPage("新页面", BLANK_PAGE_HTML);
                  pagesRef.current[activeKey] = [...(pagesRef.current[activeKey] ?? []), pg];
                  setPagesVersion((v) => v + 1);
                  markPagesEdited();
                  savePagesNow();
                  openPage(pg.id);
                  setShowPages(false);
                }}>新建页面</button>
                <button className="page-btn" onClick={() => setShowPages(false)}>关闭</button>
              </div>
            </div>
            <div className="page-list-body" key={pagesVersion}>
              {(() => {
                const list = pagesRef.current[activeKey] ?? [];
                return (
                  <div className="page-gallery">
                    {list.map((p) => (
                      <div key={p.id} className="page-card">
                        <div className="page-card-preview" onClick={() => { openPage(p.id); setShowPages(false); }}>
                          {String(p.html ?? "").trim()
                            ? <iframe className="page-card-frame" title={p.title} sandbox="allow-scripts" srcDoc={p.html} tabIndex={-1} />
                            : <div className="page-card-empty">空页面</div>}
                        </div>
                        <div className="page-card-foot">
                          <span className="page-card-title" title={p.title}>{p.title}</span>
                          <span className="page-card-time">{new Date(p.updatedAt).toLocaleDateString("zh-CN")}</span>
                        </div>
                        <div className="page-card-actions">
                          <button className="page-card-btn" onClick={() => { openPage(p.id); setShowPages(false); }}>打开</button>
                          <button className="page-card-btn" onClick={() => {
                            const t = window.prompt("页面标题", p.title);
                            if (!t || !t.trim()) return;
                            p.title = t.trim().slice(0, 60);
                            p.updatedAt = Date.now();
                            setPagesVersion((v) => v + 1);
                            markPagesEdited();
                            savePagesNow();
                          }}>改名</button>
                          <button className="page-card-btn danger" onClick={() => {
                            if (!window.confirm(`删除页面「${p.title}」？`)) return;
                            pagesRef.current[activeKey] = list.filter((x) => x.id !== p.id);
                            if (activePageId === p.id) setActivePageId(null);
                            setPagesVersion((v) => v + 1);
                            markPagesEdited();
                            savePagesNow();
                          }}>删除</button>
                        </div>
                      </div>
                    ))}
                    <div className="page-card page-card-new" onClick={() => {
                      const pg = createPage("新页面", BLANK_PAGE_HTML);
                      pagesRef.current[activeKey] = [...(pagesRef.current[activeKey] ?? []), pg];
                      setPagesVersion((v) => v + 1);
                      markPagesEdited();
                      savePagesNow();
                      openPage(pg.id);
                      setShowPages(false);
                    }}>
                      <div className="page-card-new-inner"><span>＋</span><span>新建页面</span></div>
                    </div>
                    {!list.length && <div className="page-gallery-empty">还没有页面。新建一个，或让助手“做一个太阳系演示页”。</div>}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}
      {showSkills && (
        <SkillCenter
          skills={skills}
          apiKey={agentKey}
          model={aiPrefs.model}
          onChange={(list) => { setSkills(list); saveSkills(list); }}
          onClose={() => setShowSkills(false)}
        />
      )}
      {showSettings && (
        <div className="modal-mask" onClick={() => setShowSettings(false)}>
          <div className="modal settings-modal" onClick={(e) => e.stopPropagation()}>
            <div className="settings-head">
              <span>设置</span>
              <button className="settings-close" title="关闭" onClick={() => setShowSettings(false)}>×</button>
            </div>
            <div className="settings-body">
              <nav className="settings-nav">
                {([
                  ["features", "功能显示"],
                  ["appearance", "外观"],
                  ["general", "通用"],
                  ["ai", "智能"],
                  ["shortcuts", "快捷键"],
                ] as const).map(([k, label]) => (
                  <button key={k} className={"settings-tab" + (settingsTab === k ? " on" : "")}
                    onClick={() => setSettingsTab(k)}>{label}</button>
                ))}
              </nav>
              <div className="settings-pane">
                {settingsTab === "features" && (
                  <>
                    <div className="pane-hint">勾选的功能会显示在第二行工具栏；选择保存在本机。</div>
                    {FEATURE_GROUPS.map((g) => (
                      <div className="settings-group" key={g.title}>
                        <div className="settings-group-title">{g.title}</div>
                        <div className="settings-grid">
                          {g.items.map((f) => (
                            <label key={f.key} className="settings-item">
                              <input type="checkbox" checked={has(f.key)} onChange={() => toggleFeature(f.key)} />
                              <span>{f.label}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    ))}
                  </>
                )}

                {settingsTab === "appearance" && (
                  <>
                    <div className="pane-hint">调整界面密度与配色，立即生效。</div>
                    <div className="pref-row">
                      <span className="pref-label">图标大小</span>
                      <div className="seg">
                        {ICON_SIZES.map((x) => (
                          <button key={x.key}
                            className={"seg-btn" + (uiPrefs.iconSize === x.key ? " on" : "")}
                            onClick={() => updateUiPrefs({ iconSize: x.key })}>{x.label}</button>
                        ))}
                      </div>
                    </div>
                    <div className="pref-row">
                      <span className="pref-label">风格</span>
                      <div className="seg">
                        {THEMES.map((t) => (
                          <button key={t.key}
                            className={"seg-btn theme-opt" + (uiPrefs.theme === t.key ? " on" : "")}
                            onClick={() => updateUiPrefs({ theme: t.key })}>
                            <span className="theme-swatch" style={{ background: t.color }} />{t.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                {settingsTab === "ai" && (
                  <AiSettings
                    prefs={aiPrefs}
                    onChange={updateAiPrefs}
                    apiKey={agentKey}
                    onApiKey={setAgentKey}
                    hasKey={!!agentKey}
                    onForgetKey={forgetAgentKey}
                  />
                )}

                {settingsTab === "general" && (
                  <>
                    <div className="pane-hint">默认行为、自动保存和启动选项。</div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={autoSave} onChange={(e) => updateAutoSave(e.target.checked)} />
                        自动保存（有写回权限时定时保存）
                      </label>
                      <span className="pref-note">无写回权限时只保存本地恢复点，不触发下载。</span>
                    </div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={uiPrefs.minimal} onChange={(e) => updateUiPrefs({ minimal: e.target.checked })} />
                        极简模式（隐藏工具栏和公式栏）
                      </label>
                      <span className="pref-note">适合只看表格/演示；顶栏按钮也可以快速切换。</span>
                    </div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={uiPrefs.hideNavWhenAgent} onChange={(e) => updateUiPrefs({ hideNavWhenAgent: e.target.checked })} />
                        打开右侧面板时自动隐藏方向舵
                      </label>
                      <span className="pref-note">默认开启；关闭后方向舵会停在面板左侧，不遮挡内容。</span>
                    </div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={uiPrefs.logEnabled} onChange={(e) => updateUiPrefs({ logEnabled: e.target.checked })} />
                        记录使用日志（启动/关闭/功能/AI/错误）
                      </label>
                      <span className="pref-note">只记录操作类型、区域与耗时，不记录单元格内容、输入原文或 API Key；本机保留 7 天。</span>
                    </div>
                    <div className="pref-row">
                      <span className="pref-label">日志</span>
                      <button className="btn" onClick={() => { void downloadLogs().then((n) => showToast(`已导出 ${n} 条日志`)); }}>导出 JSON</button>
                      <button className="btn" onClick={() => { void clearAllLogs().then(() => showToast("日志已清空")); }}>清空</button>
                      <span className="pref-note">{getRingCount()} 条（本次会话）</span>
                    </div>
                    <div className="pref-row">
                      <label className="pref-check">
                        <input type="checkbox" checked={uiPrefs.defaultOpen} disabled={!isTauri}
                          onChange={(e) => updateUiPrefs({ defaultOpen: e.target.checked })} />
                        设为 xlsx / csv 默认打开方式（桌面版）
                      </label>
                      <span className="pref-note">Web 版受浏览器限制暂不可用，桌面版（Tauri 文件关联）可用；当前可通过拖拽文件进窗口打开。</span>
                    </div>
                    <div className="pref-row">
                      <span className="pref-label">鼠标移开后菜单收起</span>
                      <div className="seg">
                        {HOVER_SPEEDS.map((x) => (
                          <button key={x.key}
                            className={"seg-btn" + (uiPrefs.hoverSpeed === x.key ? " on" : "")}
                            onClick={() => updateUiPrefs({ hoverSpeed: x.key })}>{x.label}</button>
                        ))}
                      </div>
                      <span className="pref-note">悬停即显示；鼠标移开后保留多久再收起，慢更不容易误关。</span>
                    </div>
                  </>
                )}

                {settingsTab === "shortcuts" && (
                  <>
                    <div className="pane-hint">常用操作快捷键。</div>
                    <div className="shortcut-grid">
                      <span><kbd>⌘S</kbd> 保存</span>
                      <span><kbd>⌘O</kbd> 打开</span>
                      <span><kbd>⌘C / ⌘V</kbd> 复制 / 粘贴</span>
                      <span><kbd>⌘X</kbd> 剪切</span>
                      <span><kbd>⌘Enter</kbd> 填满选区</span>
                      <span><kbd>⌘D</kbd> 向下填充</span>
                      <span><kbd>Enter</kbd>（多选时输入后）填满选区</span>
                      <span><kbd>Esc</kbd> 取消格式刷</span>
                    </div>
                  </>
                )}
              </div>
            </div>
            <div className="settings-foot">
              <button onClick={resetAllSettings}>恢复全部默认</button>
              <button className="primary" onClick={() => setShowSettings(false)}>完成</button>
            </div>
          </div>
        </div>
      )}

      {pop && pop.kind === "recents" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={320}>
          <div className="popover-title">最近打开</div>
          {recents.length === 0 && <div className="recents-empty">还没有记录。<br />打开或拖入一个 xlsx / csv 后会出现在这里。</div>}
          {recents.map((r) => (
            <div key={r.name} className="recents-item">
              <button className="recents-open" title={r.name} onClick={() => { closePop(); onRecent(r); }}>
                <span className="recents-name">{r.name}</span>
                <span className="recents-time">{new Date(r.ts).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })}</span>
              </button>
              <button className="recents-del" title="移除"
                onClick={async () => { await removeRecent(r.name); refreshRecents(); }}>✕</button>
            </div>
          ))}
          {recents.length > 0 && (
            <button className="popover-item recents-clear" onClick={async () => {
              for (const r of recents) await removeRecent(r.name);
              refreshRecents();
            }}>清空记录</button>
          )}
        </Popover>
      )}

      {pop && (pop.kind === "color" || pop.kind === "bg") && (
        <Popover anchor={pop.anchor} onClose={closePop} width={236}>
          <div className="popover-title">{pop.kind === "color" ? "字体颜色" : "背景颜色"}</div>
          <div className="palette-grid">
            <button key="none" className="palette-swatch palette-none" title="无（清除）"
              onClick={() => applyPalette("")}>无</button>
            {PALETTE.map((c) => (
              <button key={c} className="palette-swatch" title={c} style={{ background: c }} onClick={() => applyPalette(c)} />
            ))}
          </div>
          <div className="palette-foot">
            <label className="palette-custom">
              自定义
              <input type="color" value={pop.kind === "color" ? fmt.color : fmt.bg}
                onChange={(e) => applyPalette(e.target.value)} />
            </label>
          </div>
        </Popover>
      )}

      {pop && pop.kind === "align" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={150}>
          <div className="popover-title">水平对齐</div>
          {([["left", "左对齐"], ["center", "居中"], ["right", "右对齐"]] as const).map(([k, label]) => (
            <button key={k} className={"popover-item" + (fmt.hAlign === k ? " active" : "")}
              onClick={() => { applyHAlign(k); setFmt((p) => ({ ...p, hAlign: k })); closePop(); }}>
              {label}{fmt.hAlign === k ? " ✓" : ""}
            </button>
          ))}
        </Popover>
      )}

      {pop && pop.kind === "valign" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={140}>
          <div className="popover-title">垂直对齐</div>
          {([["top", "顶端"], ["middle", "居中"], ["bottom", "底端"]] as const).map(([k, label]) => (
            <button key={k} className={"popover-item" + (fmt.vAlign === k ? " active" : "")}
              onClick={() => { applyVAlign(k); setFmt((p) => ({ ...p, vAlign: k })); closePop(); }}>
              {label}{fmt.vAlign === k ? " ✓" : ""}
            </button>
          ))}
        </Popover>
      )}

      {pop && pop.kind === "numfmt" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={150}>
          <div className="popover-title">数字格式</div>
          {NUMFMT_OPTIONS.map((o) => (
            <button key={o.label} className="popover-item" onClick={() => { applyNumFmt(o.pattern); closePop(); }}>{o.label}</button>
          ))}
        </Popover>
      )}

      {pop && pop.kind === "freeze" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={200}>
          <div className="popover-title">冻结窗格</div>
          <button className="popover-item" onClick={() => freeze("row")}>冻结首行</button>
          <button className="popover-item" onClick={() => freeze("col")}>冻结首列</button>
          <button className="popover-item" onClick={() => freeze("here")}>冻结到当前行</button>
          <button className="popover-item" onClick={() => freeze("colHere")}>冻结到当前列</button>
          <button className="popover-item" onClick={() => freeze("bothHere")}>冻结到当前行和列</button>
          <button className="popover-item" onClick={() => freeze("none")}>取消冻结</button>
        </Popover>
      )}

      {pop && pop.kind === "dateTools" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={240}>
          <div className="popover-title">日期列提取</div>
          <button className="popover-item" onClick={() => { extractDateColumn("year", "right"); closePop(); }}>年（YYYY）· 右侧新列</button>
          <button className="popover-item" onClick={() => { extractDateColumn("year", "end"); closePop(); }}>年（YYYY）· 最后一列</button>
          <button className="popover-item" onClick={() => { extractDateColumn("ym", "right"); closePop(); }}>年月（yyyyMM）· 右侧新列</button>
          <button className="popover-item" onClick={() => { extractDateColumn("ym", "end"); closePop(); }}>年月（yyyyMM）· 最后一列</button>
          <div className="popover-hint">先选中整列日期（可含表头）；非日期会提示无效。</div>
        </Popover>
      )}

      {pop && pop.kind === "sheets" && (() => {
        const mgr = sheetMgr();
        void sheetTick;
        return (
          <Popover anchor={pop.anchor} onClose={closePop} width={300} hoverClose={false}>
            <div className="popover-title">工作表</div>
            <div className="sheet-mgr-list">
              {mgr.all.map((s: any) => {
                const id = mgr.idOf(s);
                const hidden = mgr.hiddenOf(s);
                const active = id === mgr.activeId;
                return (
                  <div className={"sheet-mgr-row" + (active ? " active" : "")} key={id}>
                    <input type="checkbox" checked={sheetSel.includes(id)}
                      onChange={() => setSheetSel((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])} />
                    <button className="sheet-mgr-name" title={hidden ? "点击取消隐藏并切换" : "切换到该工作表"}
                      onClick={async () => {
                        if (hidden) await (getAPI() as any).executeCommand("sheet.mutation.set-worksheet-hidden", { unitId: mgr.wb.getId(), subUnitId: id, hidden: 0 });
                        await mgr.wb.setActiveSheet(s);
                        setSheetTick((v) => v + 1);
                      }}>{mgr.nameOf(s)}</button>
                    {hidden && <span className="sheet-mgr-tag">隐藏</span>}
                    {active && !hidden && <span className="sheet-mgr-tag active-tag">当前</span>}
                  </div>
                );
              })}
            </div>
            <div className="sheet-mgr-actions">
              <button onClick={() => mgr.run("hide")}>隐藏选中</button>
              <button onClick={() => mgr.run("unhide")}>取消隐藏</button>
              <button className="danger" onClick={() => mgr.run("delete")}>删除选中</button>
            </div>
            <div className="sheet-mgr-actions">
              <button title="给勾选的工作表改名" onClick={() => mgr.run("rename")}>重命名</button>
              <button title="复制勾选的工作表（含数据、样式、公式；图表/图片/页面留在原表）" onClick={() => mgr.run("copy")}>复制</button>
              <button title="让勾选的工作表往前一位" onClick={() => mgr.run("up")}>上移</button>
              <button title="让勾选的工作表往后一位" onClick={() => mgr.run("down")}>下移</button>
            </div>
            <div className="sheet-mgr-hint">隐藏/删除支持多选；重命名、复制、上移、下移只针对勾选的单个表，至少保留一个可见工作表。在底部的工作表标签上右键，还有改颜色、保护等更多操作。</div>
          </Popover>
        );
      })()}

      {pop && pop.kind === "clear" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={180}>
          <div className="popover-title">清除</div>
          <button className="popover-item" onClick={() => clearSelection("content")}>清除内容</button>
          <button className="popover-item" onClick={() => clearSelection("format")}>清除格式</button>
          <button className="popover-item" onClick={() => clearSelection("all")}>全部清除</button>
        </Popover>
      )}

      {pop && pop.kind === "group" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={230}>
          <div className="popover-title">数据分组</div>
          <button className="popover-item" onClick={() => createGroup("row")}>新建行分组（选中行）</button>
          <button className="popover-item" onClick={() => createGroup("col")}>新建列分组（选中列）</button>
          {groupsForActiveSheet().length > 0 && <button className="popover-item" onClick={expandAllGroups}>展开当前表分组</button>}
          {groupsForActiveSheet().length > 0 && <div className="popover-title">分组列表</div>}
          {groupsForActiveSheet().map((g) => (
            <div key={g.id} className="group-row">
              <button className="popover-item group-toggle" onClick={() => toggleGroup(g.id)}>
                {g.collapsed ? "▸" : "▾"} {g.label}{g.collapsed ? "（已折叠）" : ""}
              </button>
              <button className="group-del" title="删除分组" onClick={() => removeGroup(g.id)}>×</button>
            </div>
          ))}
        </Popover>
      )}

      {pop && pop.kind === "dataTools" && (
        <Popover anchor={pop.anchor} onClose={closePop} width={230}>
          <div className="popover-title">数据工具</div>
          <button className="popover-item" onClick={() => runUndoGrouped(() => colorScale("highRed"))}>条件格式：越大越红</button>
          <button className="popover-item" onClick={() => runUndoGrouped(() => colorScale("highGreen"))}>条件格式：越小越红</button>
          <button className="popover-item" onClick={clearColorScale}>清除条件格式底色</button>
          <button className="popover-item" onClick={markDuplicates}>标记重复值</button>
          <button className="popover-item" onClick={describeSelection}>数据描述统计</button>
        </Popover>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
