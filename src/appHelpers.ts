import { t, tf } from "./i18n";
import { getAPI } from "./univer";
import { IUndoRedoService, IPermissionService } from "@univerjs/presets";
import {
  SheetPermissionCheckController,
  WorkbookEditablePermission,
  WorksheetSetCellValuePermission,
  WorksheetEditPermission,
  RangeProtectionPermissionEditPoint,
  getAllWorksheetPermissionPoint,
  getAllWorksheetPermissionPointByPointPanel,
} from "@univerjs/preset-sheets-core";
import { LIMITS } from "./limits";
import type { FileRef } from "./files";
import { colLetter, inferResizeTarget, parseA1Range, parseColSpan, parseRowSpan, parseDateCell } from "./cellRef";
// 这几个函数已原样搬到 cellRef.ts（不依赖引擎，可在 Node 里测）；这里转发，保持原有导入不变
export { colLetter, inferResizeTarget, parseA1Range, parseColSpan, parseRowSpan, parseDateCell };

export function blankName(existing: string[] = []) {
  let n = 1;
  while (existing.includes(tf("sheet.defaultName", { n }))) n++;
  return tf("sheet.defaultName", { n });
}

export type ChartField = { name: string; numeric: boolean };

const SHEET_NAME_MAX = 31;

/** 工作表名校验：空名、超长、非法字符、重名都给中文提示（AI 与命令层共用） */
export function validateSheetName(name: any, existing: string[], self?: string): string {
  const nm = String(name ?? "").trim();
  if (!nm) throw new Error(t("err.sheetNameEmpty"));
  if (nm.length > SHEET_NAME_MAX) throw new Error(tf("err.sheetNameTooLong", { name: nm, max: SHEET_NAME_MAX, len: nm.length }));
  const bad = Array.from(new Set(nm.match(/[\[\]:*?/\\]/g) ?? []));
  if (bad.length) throw new Error(tf("err.sheetNameBadChars", { chars: bad.join(" ") }));
  const norm = nm.toLowerCase();
  const dup = existing.find((x) => String(x).toLowerCase() === norm && String(x) !== String(self ?? ""));
  if (dup) throw new Error(tf("err.sheetExists", { name: dup }));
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
export function normalizeColor(value: any): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const hex = raw.replace(/^#/, "");
  if (/^[0-9A-Fa-f]{3}$/.test(hex)) return "#" + hex.split("").map((c) => c + c).join("").toUpperCase();
  if (/^[0-9A-Fa-f]{6}$/.test(hex)) return "#" + hex.toUpperCase();
  if (/^[0-9A-Fa-f]{8}$/.test(hex)) return "#" + hex.toUpperCase();
  const key = raw.toLowerCase().replace(/[\s_\-]+/g, "").replace(/色$/, "");
  return COLOR_NAMES[key] ?? null;
}

export function requireColor(value: any, label: string): string {
  const c = normalizeColor(value);
  if (!c) throw new Error(tf("err.colorUnknown", { kind: label === "bg" ? t("err.kindBg") : t("err.kindFont"), value: String(value ?? "") }));
  return c;
}

/** 整列/整行写法（C:C、A:B、3:5）→ 已用区域内的 A1 区域；其它写法原样返回 */
export function expandWholeRange(text: string, sheet: any): string {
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
export function formulaRefHasFormat(formulaText: string, currentSheet: any, wb: any): boolean {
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
export function beginSheetpiUndoGroup(): { dispose: () => void } {
  try {
    const unitId = String(((getAPI() as any)?.getActiveWorkbook?.()?.getId?.()) ?? "");
    const svc = (getAPI() as any)?._injector?.get?.(IUndoRedoService);
    if (unitId && svc?.beginUndoRedoGroup) {
      return svc.beginUndoRedoGroup(unitId, `sheetpi-op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, "append");
    }
  } catch { /* ignore */ }
  return { dispose: () => { /* noop */ } };
}

export function runUndoGrouped<T>(fn: () => T): T {
  const token = beginSheetpiUndoGroup();
  try {
    return fn();
  } finally {
    try { token.dispose(); } catch { /* ignore */ }
  }
}

export async function runUndoGroupedAsync<T>(fn: () => Promise<T>): Promise<T> {
  const token = beginSheetpiUndoGroup();
  try {
    return await fn();
  } finally {
    try { token.dispose(); } catch { /* ignore */ }
  }
}

/** 从导入图表的原始 drawing 里删掉一个图表（chart 部件 + 锚点 + 关系），保存时才不会又写回去 */
export function dropImportedChartRaw(raws: any[], rawPath: string): any[] {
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

export function rangeText(r: any): string {
  return `${colLetter(r.startCol)}${r.startRow + 1}:${colLetter(r.endCol)}${r.endRow + 1}`;
}

/**
 * 读当前活动选区——应用统一姿势（summary.ts / sort.ts / get_context 同款）。
 * 1.4.0 的 FSelection 公开面是 getActiveRangeList()（FRange[]）/ getActiveRange()（含主格的那段选区），
 * FRange 上才有 getRow/getColumn/getWidth/getHeight；直取选区的旧写法（getSelection 上调 getRange）
 * 在该版本**不存在**（e2e R2 实测：find-replace 旧写法恒 undefined → selBounds 恒 null → scope=selection 永远按整表）。
 * 返回 range（第一段选区）与 count（选区段数；多段时调用方自行决定如何标注）。取不到返回 null。
 */
export function activeSelectionInfo(): { range: any; count: number } | null {
  try {
    const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
    const sel = sheet?.getSelection?.();
    let range: any = null;
    let count = 0;
    try {
      const list = sel?.getActiveRangeList?.();
      if (Array.isArray(list)) count = list.length;
      if (count > 0) range = list[0];
    } catch { /* ignore */ }
    if (!range) range = sel?.getActiveRange?.() ?? null;
    if (!range) return null;
    return { range, count: Math.max(count, 1) };
  } catch { return null; }
}

/**
 * 该工作表当前是否拒绝写入（工作表保护 / 工作簿只读等鉴权点）。
 * 引擎对写命令的鉴权检查（SheetPermissionCheckController）抛 CustomCommandExecutionError 后
 * 会被 CommandService.syncExecuteCommand 吞成 false——facade setValues 不看返回值，
 * 于是「被拒」表现为**静默 no-op**，上层回执若按入参计数就会谎报 written:N（round 8 根因）。
 * 这里按引擎同口径（workbook editable + worksheet SetCellValue/Edit，范围规则 Edit 点）预查。
 *
 * 返回三态（round 10）：true=拒；false=可写；**null=保护状态不可读**（规则判定本身抛错且探针也没跑成）。
 * 现有调用方都用真值判断（null 按 falsy 放行，F3 口径不变）；find-replace 按 null 保守拦下该表并如实标注。
 */
export function sheetWriteBlocked(sheet: any, range?: { row: number; col: number; rows: number; cols: number }): boolean | null {
  // 规则优先，且独立于探针（F3 确定性）：规则在 ⇒ 拒，探针抛错也改变不了这个判定；
  // 规则判定本身抛错 ⇒ 状态不可读（null 候选）；探针抛错且规则确实不在 ⇒ 按可写处理
  // （引擎本就不拦无规则表的写入；宁可少报不可误拦）。
  let hasRule: boolean | null = false;
  try { hasRule = sheet?.getWorksheetPermission?.()?.isProtected?.() === true; } catch { hasRule = null; }
  if (hasRule === true) return true;
  // F4：这支探针只覆盖「表级（单元格级）保护」语义——写入被拒的原因若在目标区域之外
  //（如公式引用了别的受保护区域、将来若引入区域级保护语义），探针不会报拒，回执仍可能漏报。
  try {
    const api = getAPI() as any;
    const wb = api.getActiveWorkbook?.();
    const injector = api._injector;
    if (!wb || !injector) return false;
    const cc = injector.get?.(SheetPermissionCheckController);
    if (!cc?.permissionCheckWithRanges) {
      // 拿不到检查控制器：退回 facade 的 Edit 点（保守口径，宁误拒不误放）
      return sheet?.getWorksheetPermission?.()?.canEdit?.() === false;
    }
    const r0 = range ?? { row: 0, col: 0, rows: 1, cols: 1 };
    const sel = [{ startRow: r0.row, endRow: r0.row + Math.max(1, r0.rows) - 1, startColumn: r0.col, endColumn: r0.col + Math.max(1, r0.cols) - 1 }];
    return cc.permissionCheckWithRanges(
      {
        workbookTypes: [WorkbookEditablePermission],
        worksheetTypes: [WorksheetSetCellValuePermission, WorksheetEditPermission],
        rangeTypes: [RangeProtectionPermissionEditPoint],
      },
      sel,
      String(wb.getId?.() ?? ""),
      String(sheet?.getSheetId?.() ?? ""),
    ) === false;
  } catch {
    // 探针抛错：规则已知不在 ⇒ 放行（F3）；规则状态不可读 ⇒ 返回 null（round 10），
    // 真值判断的调用方维持 F3 放行口径，需要区分的调用方（find-replace）自行保守拦下。
    return hasRule;
  }
}

/**
 * 重新收紧当前工作簿里所有「有保护规则的表」的工作表权限点（全部置 false，与引擎快照重载路径同款）。
 * 为什么需要：应用切簿会 disposeUnit + createWorkbook（同一 unitId）。disposeUnit 会**清掉**该簿的
 * 保护规则与权限点模型；规则靠应用保存链路的快照资源（wb.save() 的 snapshot.resources）在重建时
 * 回灌，而权限点在 unit 重加时用默认值（true，放行）重建 → 重载后「规则在（资源回灌）、点已放行」，
 * 写入真的能穿过（round 8 实测）。在 applyDoc 建簿后调用一次即可恢复「规则在 ⇒ 点拒绝」的会话内一致状态。
 */
export function retightenProtectedSheets(api?: any): void {
  try {
    const a = api ?? (getAPI() as any);
    const wb = a.getActiveWorkbook?.();
    const ps = a._injector?.get?.(IPermissionService);
    if (!wb || !ps) return;
    const unitId = String(wb.getId?.() ?? "");
    if (!unitId) return;
    for (const sh of wb.getSheets?.() ?? []) {
      if (sh?.getWorksheetPermission?.()?.isProtected?.() !== true) continue;
      const subUnitId = String(sh.getSheetId?.() ?? "");
      for (const F of [...getAllWorksheetPermissionPoint(), ...getAllWorksheetPermissionPointByPointPanel()]) {
        const inst = new F(unitId, subUnitId);
        inst.value = false;
        if (ps.getPermissionPoint(inst.id)) ps.updatePermissionPoint(inst.id, false);
        else ps.addPermissionPoint(inst);
      }
    }
  } catch { /* 鉴权层不可用就保持现状；写入路径另有 sheetWriteBlocked 规则优先的兜底 */ }
}

/**
 * 助手通路的弹窗守卫（round 5 saveAs 同款推广为共享助手，round 13）：系统保存/导出对话框
 * 45 秒无结果即如实超时（错误消息带 label），不再永久挂死。确认/门卡的挂死治理走 appConfirm 的
 * gateWatchdog（分「未渲染 45s」与「渲染后 10 分钟」两档），不走这里。
 */
export async function withDialogTimeout<T>(p: Promise<T>, label: string, ms = 45_000): Promise<T> {
  let timer: number | undefined;
  const timeout = new Promise<never>((_, rej) => {
    timer = window.setTimeout(() => rej(new Error(`${label}（${Math.round(ms / 1000)} 秒无响应）`)), ms);
  });
  try {
    return await Promise.race([p, timeout]);
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}

/** 空白工作簿快照：真实的多行多列空 sheet（不是只有一个单元格） */
export function blankSnapshot(sheetName = "Sheet1") {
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

export function snapshotHasContent(snap: any): boolean {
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

export const FONT_OPTIONS = ["Arial", "PingFang SC", "微软雅黑", "宋体", "黑体", "Helvetica", "Times New Roman", "Georgia", "Courier New"];
export const SIZE_OPTIONS = [9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36];
export const NUMFMT_OPTIONS: { readonly label: string; pattern: string }[] = [
  { get label() { return t("numfmt.general"); }, pattern: "" },
  { get label() { return t("numfmt.number"); }, pattern: "0.00" },
  { get label() { return t("numfmt.thousands"); }, pattern: "#,##0.00" },
  { get label() { return t("numfmt.percent"); }, pattern: "0.00%" },
  { get label() { return t("numfmt.date"); }, pattern: "yyyy-mm-dd" },
  { get label() { return t("numfmt.currency"); }, pattern: "¥#,##0.00" },
];

/* 可自定义显示的功能项（按用途分组，在设置弹窗里勾选）。
 * 约定：已有 key 永不改名/删除（用户偏好按 key 存在 localStorage，改名即失效）；
 *       新 key 一律默认显示。带 subOf 的项是细分开关，宿主总开关（如 formatbar）关掉时它们整组不显示。 */
export interface FeatureDef { key: string; label: string; subOf?: string }
export interface FeatureGroup { readonly title: string; readonly note?: string; items: FeatureDef[] }
export const FEATURE_GROUPS: FeatureGroup[] = [
  {
    get title() { return t("featureGroup.files"); },
    items: [
      { key: "new", get label() { return t("feature.new"); } },
      { key: "open", get label() { return t("feature.open"); } },
      { key: "save", get label() { return t("feature.save"); } },
      { key: "saveAs", get label() { return t("feature.saveAs"); } },
      { key: "exportCsv", get label() { return t("feature.exportCsv"); } },
      { key: "recents", get label() { return t("feature.recents"); } },
      { key: "undo", get label() { return t("feature.undo"); } },
      { key: "redo", get label() { return t("feature.redo"); } },
    ],
  },
  {
    get title() { return t("featureGroup.data"); },
    items: [
      { key: "beautify", get label() { return t("feature.beautify"); } },
      { key: "filter", get label() { return t("feature.filter"); } },
      { key: "freeze", get label() { return t("feature.freeze"); } },
      { key: "group", get label() { return t("feature.group"); } },
      { key: "text2num", get label() { return t("feature.text2num"); } },
      { key: "sort", get label() { return t("feature.sort"); } },
      { key: "dateTools", get label() { return t("feature.dateTools"); } },
      { key: "summary", get label() { return t("feature.summary"); } },
      { key: "toc", get label() { return t("feature.toc"); } },
      { key: "search", get label() { return t("feature.search"); } },
      { key: "sheets", get label() { return t("feature.sheets"); } },
      { key: "dataTools", get label() { return t("feature.dataTools"); } },
      { key: "chart", get label() { return t("feature.chart"); } },
      { key: "chartCollection", get label() { return t("feature.chartCollection"); } },
      { key: "sql", get label() { return t("feature.sql"); } },
      { key: "native", get label() { return t("feature.native"); } },
    ],
  },
  {
    get title() { return t("featureGroup.format"); },
    get note() { return t("featureGroup.formatNote"); },
    items: [
      // formatbar 是整条格式栏的总开关；下面的 fb* 细分开关只在它开启时生效（App.tsx 里按组接线）
      { key: "formatbar", get label() { return t("feature.formatbar"); } },
      { key: "fbFont", get label() { return t("feature.fbFont"); }, subOf: "formatbar" },
      { key: "fbStyles", get label() { return t("feature.fbStyles"); }, subOf: "formatbar" },
      { key: "fbPainter", get label() { return t("feature.fbPainter"); }, subOf: "formatbar" },
      { key: "fbTextColor", get label() { return t("feature.fbTextColor"); }, subOf: "formatbar" },
      { key: "fbBgColor", get label() { return t("feature.fbBgColor"); }, subOf: "formatbar" },
      { key: "fbHAlign", get label() { return t("feature.fbHAlign"); }, subOf: "formatbar" },
      { key: "fbVAlign", get label() { return t("feature.fbVAlign"); }, subOf: "formatbar" },
      { key: "fbWrap", get label() { return t("feature.fbWrap"); }, subOf: "formatbar" },
      { key: "fbMerge", get label() { return t("feature.fbMerge"); }, subOf: "formatbar" },
      { key: "fbBorder", get label() { return t("feature.fbBorder"); }, subOf: "formatbar" },
      { key: "fbClear", get label() { return t("feature.fbClear"); }, subOf: "formatbar" },
      { key: "fbNumFmt", get label() { return t("feature.fbNumFmt"); }, subOf: "formatbar" },
      // 行高/列宽在工具栏上位于格式按钮旁边，但不属于格式栏总开关管的一段（App.tsx 里它在 formatbar 包裹之外）
      { key: "rowColSize", get label() { return t("feature.rowColSize"); } },
    ],
  },
  {
    get title() { return t("featureGroup.ui"); },
    get note() { return t("featureGroup.uiNote"); },
    items: [
      // meta/skills/pages 三个按钮与「智能助手按钮」同属一排：为兼容老偏好（关掉 ai 时整排消失），
      // 它们各自的新开关与 ai 取与（App.tsx 里 has("ai") && has(key)），即 ai 仍是这排的总开关
      { key: "ai", get label() { return t("feature.ai"); } },
      { key: "meta", get label() { return t("feature.meta"); }, subOf: "ai" },
      { key: "skills", get label() { return t("feature.skills"); }, subOf: "ai" },
      { key: "pages", get label() { return t("feature.pages"); }, subOf: "ai" },
      // 语音助手是右下角独立的麦克风悬浮球（和滚动方向盘 navBall 是两个东西），有自己的开关
      { key: "voice", get label() { return t("feature.voice"); } },
      { key: "helpBtn", get label() { return t("feature.helpBtn"); } },
      { key: "minimalBtn", get label() { return t("feature.minimalBtn"); } },
      { key: "fullscreenBtn", get label() { return t("feature.fullscreenBtn"); } },
      { key: "formulaBar", get label() { return t("feature.formulaBar"); } },
      { key: "autosave", get label() { return t("feature.autosave"); } },
      { key: "status", get label() { return t("feature.status"); } },
      { key: "footerSum", get label() { return t("feature.footerSum"); } },
      { key: "zoomCtl", get label() { return t("feature.zoomCtl"); } },
      { key: "gridlineBtn", get label() { return t("feature.gridlineBtn"); } },
      { key: "navBall", get label() { return t("feature.navBall"); } },
      { key: "edgeNav", get label() { return t("feature.edgeNav"); } },
    ],
  },
];
export const FEATURE_DEFS: FeatureDef[] = FEATURE_GROUPS.flatMap((g) => [...g.items]);
export const DEFAULT_OFF = new Set<string>([]);
export type FeatureKey = string;
export const ALL_ON: Record<string, boolean> = Object.fromEntries(
  FEATURE_DEFS.map((f) => [f.key, !DEFAULT_OFF.has(f.key)]),
);

export function loadFeatures(): Record<string, boolean> {
  try {
    return { ...ALL_ON, ...JSON.parse(localStorage.getItem("sheetpi.features") ?? "{}") };
  } catch {
    return { ...ALL_ON };
  }
}

export interface SearchHit {
  docKey: string; docName: string; sheetId: string; sheetName: string;
  row: number; col: number; addr: string; value: string; formula?: string;
}
/** 多列重复值判定时拼接各列的分隔符：用不可见的控制字符，避免 "ab"+"c" 与 "a"+"bc" 撞成同一个键 */
export const DUP_KEY_SEP = "\u0001";

/** 文件内容指纹：文件名/大小相同但内容不同的两个文件要区分开。
 *  只按“非空单元格的值”做稳定采样（忽略行列数、样式、__stats 等 xlsx 往返会变化的字段），
 *  这样“在 SheetPi 里保存后重新打开”仍能认出是同一份文件。 */
export function snapshotFingerprint(snap: any): string {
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

/* ---------- 打开的文档（每个标签一个） ---------- */
export interface Doc {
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

export function isLargeDoc(doc: Doc | undefined | null): boolean {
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

export function docKeyFor(ref: FileRef | null) {
  return ref?.path || (ref?.handle ? `${ref.handle.name}-${Math.random().toString(36).slice(2, 6)}` : "doc-" + Math.random().toString(36).slice(2, 8));
}
