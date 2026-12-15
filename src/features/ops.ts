import type { Dispatch, RefObject, SetStateAction } from "react";
import { getAPI } from "../univer";
import { appConfirm } from "../appConfirm";
import { appPrompt } from "../appPrompt";
import { getMeta, invalidateMeta } from "../meta";
import { logEvent } from "../logger";
import { evaluateCustomFormula } from "../customFormulas";
import { shiftFormula } from "../formula";
import { t, tf } from "../i18n";
import { colLetter, validateSheetName, parseA1Range, parseDateCell, DUP_KEY_SEP, type Doc } from "../appHelpers";
import { readRangeBlocks } from "../cellRead";
import { remapGroupForLineMove } from "./batchOps";
import { analyzeDateColumn } from "../dateExtract";
import type { UiPrefs } from "../uiPrefs";
import type { AiPrefs } from "../aiPrefs";
import type { PageDoc } from "../pages";
import type { CompanionHost } from "../CompanionLayer";
import type { AgentContextInfo } from "../AgentSidebar";

type Group = { id: string; kind: "row" | "col"; start: number; count: number; label: string; collapsed: boolean; sheetId?: string; level?: number };
type TocLink = { sheetId: string; rows: Record<number, string> };
type FmtState = { bold: boolean; italic: boolean; underline: boolean; fontFamily: string; fontSize: number; color: string; bg: string; hAlign: string; vAlign: string; wrap: boolean };

export type OpsCtx = {
  DARK_CANVAS_TEXT: string;
  activeKey: string;
  activeKeyRef: RefObject<string>;
  activePageId: string | null;
  activeRange: () => any;
  aiPrefs: AiPrefs;
  canvasTextOriginalsRef: RefObject<Map<string, Map<string, any>>>;
  closePop: () => void;
  colorScaleMarkRef: RefObject<Map<string, Map<string, string>>>;
  companionCtlRef: RefObject<CompanionHost["ctl"]>;
  dirtyRef: RefObject<boolean>;
  docsRef: RefObject<Doc[]>;
  formulaFocus: boolean;
  groupRangeLabel: (g: Group, start: number, count: number) => string;
  groupsRef: RefObject<Record<string, Group[]>>;
  headerPrevRef: RefObject<null | { docKey: string; sheetId: string; startRow: number; startCol: number; endCol: number; bg: string | null; color: string | null; bold: boolean; frozenRows: number }>;
  isDarkCanvasText: (style: any) => boolean;
  pagesRef: RefObject<Record<string, PageDoc[]>>;
  painterOn: boolean;
  painterRef: RefObject<any>;
  persistPages: (key: string, pages: PageDoc[]) => Promise<boolean>;
  persistSession: () => Promise<void>;
  selectionNumeric: () => { r: any; nums: (number | null)[][] } | null;
  setAddr: Dispatch<SetStateAction<string>>;
  setDirty: Dispatch<SetStateAction<boolean>>;
  setFmt: Dispatch<SetStateAction<FmtState>>;
  setFormulaText: Dispatch<SetStateAction<string>>;
  setGroupVersion: Dispatch<SetStateAction<number>>;
  setPainterOn: Dispatch<SetStateAction<boolean>>;
  setSheetSel: Dispatch<SetStateAction<string[]>>;
  setSheetTick: Dispatch<SetStateAction<number>>;
  setStatus: Dispatch<SetStateAction<string>>;
  setUiPrefs: Dispatch<SetStateAction<UiPrefs>>;
  sheetSel: string[];
  showToast: (msg: string) => void;
  suspendFmtRef: RefObject<boolean>;
  themeStyleApplyingRef: RefObject<boolean>;
  tocRef: RefObject<Record<string, Record<string, TocLink>>>;
  uiPrefs: UiPrefs;
};

  /** 一键美化表头：再点一次还原 */
export function beautifyHeaderWith(ctx: OpsCtx, ) {
  const { activeKeyRef, activeRange, dirtyRef, headerPrevRef, setDirty, setStatus, showToast } = ctx;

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
        dirtyRef.current = true; setDirty(true); setStatus(t("common.unsaved"));
        showToast(t("ops.headerRestored"));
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
      dirtyRef.current = true; setDirty(true); setStatus(t("common.unsaved"));
      showToast(t("ops.headerBeautified"));
    } catch (e: any) {
      showToast(tf("ops.headerBeautifyFailed", { msg: e?.message ?? String(e) }));
    }
}

export function colorScaleWith(ctx: OpsCtx, dir: "highRed" | "highGreen") {
  const { activeKeyRef, closePop, colorScaleMarkRef, dirtyRef, selectionNumeric, setDirty, setStatus, showToast } = ctx;

    closePop();
    const info = selectionNumeric();
    if (!info) return showToast(t("ops.selectDataFirst"));
    const { r, nums } = info;
    const flat = nums.flat().filter((n: any): n is number => typeof n === "number");
    if (!flat.length) return showToast(t("ops.noNumbersInRange"));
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
    dirtyRef.current = true; setDirty(true); setStatus(t("common.unsaved"));
    showToast(dir === "highRed" ? t("ops.colorScale.highRed") : t("ops.colorScale.highGreen"));
}

export function clearColorScaleWith(ctx: OpsCtx, ) {
  const { activeKeyRef, activeRange, closePop, colorScaleMarkRef, dirtyRef, setDirty, setStatus, showToast } = ctx;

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
      dirtyRef.current = true; setDirty(true); setStatus(t("common.unsaved"));
      showToast(tf("ops.colorScale.cleared", { n: cleared }));
    } else {
      showToast(t("ops.colorScale.noneInRange"));
    }
}

export function markDuplicatesWith(ctx: OpsCtx, ): { duplicates: number } | null {
  const { activeRange, closePop, dirtyRef, setDirty, setStatus, showToast } = ctx;

    closePop();
    const r = activeRange();
    if (!r) { showToast(t("ops.selectRangeToCheck")); return null; }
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
    dirtyRef.current = true; setDirty(true); setStatus(t("common.unsaved"));
    showToast(dupCount > 0 ? tf("ops.duplicatesMarked", { n: dupCount }) : t("ops.noDuplicates"));
    return { duplicates: dupCount };
}

export function describeSelectionWith(ctx: OpsCtx, ): { sheetName: string; columns: number; range: string } | null {
  const { activeRange, closePop, dirtyRef, setDirty, setStatus, showToast } = ctx;

    closePop();
    const r = activeRange();
    if (!r) { showToast(t("ops.selectDataFirst")); return null; }
    const api = getAPI() as any;
    const wb = api.getActiveWorkbook();
    const ir = r.getRange();
    const vals = r.getValues?.() ?? [];
    if (!vals.length) return null;
    const cols = ir.endColumn - ir.startColumn + 1;
    // getValues 给的是应用了数字格式的显示值（"1,500.00"、"12.5%"），统计要用原始值：
    // 普通格取 getCellDatas 的 .v；公式格的 .v 是旧缓存，改用 getValues 的结果
    let cellDatas: any[][] | null = null;
    try { cellDatas = r.getCellDatas?.() ?? null; } catch { cellDatas = null; }
    const rawVals: any[][] = vals.map((row: any[], ri: number) => row.map((c: any, ci: number) => {
      const cd = cellDatas?.[ri]?.[ci];
      if (cd && typeof cd === "object" && !cd.f) return cd.v;
      return c && typeof c === "object" ? c.v : c;
    }));
    const headers: string[] = [];
    // 第一行若全为文本，当作表头（用原始值判断，格式化后的数字不会被误判成文本）
    const first = rawVals[0];
    const firstIsText = first.every((v: any) => typeof v === "string" && v.trim() !== "");
    for (let c = 0; c < cols; c++) {
      headers.push(firstIsText ? String(first[c] ?? tf("common.colN", { n: c + 1 })) : tf("common.colN", { n: c + 1 }));
    }
    const body = (firstIsText ? rawVals.slice(1) : rawVals) as any[][];
    const stats = headers.map((h, c) => {
      const raw = body.map((row) => row[c]);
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
    const head = [
      t("describe.col"), t("describe.nonEmptyCount"), t("describe.numericCount"), t("describe.textCount"), t("describe.missing"),
      t("describe.distinctCount"), t("describe.min"), t("describe.max"), t("describe.sum"), t("describe.mean"),
      t("describe.median"), t("describe.mode"),
    ];
    const data = [head, ...stats];
    let sumName = t("describe.sheetName");
    if (wb.getSheetByName?.(sumName)) {
      let i = 1;
      while (wb.getSheetByName?.(tf("describe.sheetNameN", { n: i }))) i++;
      sumName = tf("describe.sheetNameN", { n: i });
    }
    const target = wb.insertSheet?.(sumName);
    if (!target) { showToast(t("describe.createFailed")); return null; }
    target.getRange(0, 0, data.length, head.length).setValues(data);
    target.getRange(0, 0, 1, head.length).setFontWeight("bold").setBackgroundColor("#1f2937").setFontColor("#ffffff");
    dirtyRef.current = true; setDirty(true); setStatus(t("common.unsaved"));
    wb.setActiveSheet?.(target);
    showToast(tf("describe.created", { sheet: sumName, n: headers.length }));
    return { sheetName: sumName, columns: headers.length, range: `A1:${colLetter(head.length - 1)}${data.length}` };
}

export function applyPainterWith(ctx: OpsCtx, ) {
  const { activeRange, dirtyRef, painterOn, painterRef, setDirty, setPainterOn, setStatus, showToast } = ctx;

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
      dirtyRef.current = true; setDirty(true); setStatus(t("common.unsaved"));
      showToast(t("ops.painterApplied"));
    } catch (e: any) { showToast(tf("ops.painterFailed", { msg: e?.message ?? String(e) })); }
    setPainterOn(false); painterRef.current = null;
    return true;
}

export function applyFormulaTextWith(ctx: OpsCtx, r: any, text: string, fillAll: boolean, writeValues = false) {
  const { setFormulaText, showToast } = ctx;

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
        showToast(t("ops.formulaKept"));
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
      showToast(tf("ops.writeFailed", { msg: e?.message ?? e }));
    }
}

/** QA 15：date-extract 的返回值判别联合——每个失败分支都带原因，任务层据此给模型可行动的报错 */
export type DateExtractResult =
  | { ok: true; written: number; targetCol: number }
  | { ok: false; reason: "noSelection" | "noDate" | "rowNotDate" | "mostlyNumbers" | "error"; row?: number; cell?: string; value?: string; plain?: number; date?: number; message?: string };

export function extractDateColumnWith(ctx: OpsCtx, format: "year" | "ym", pos: "right" | "end"): DateExtractResult {
  const { showToast } = ctx;

    try {
      const sheet = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
      if (!sheet) return { ok: false, reason: "noSelection" };
      const rng = sheet.getSelection?.()?.getActiveRange?.();
      if (!rng) { showToast(t("ops.selectDateCol")); return { ok: false, reason: "noSelection" }; }
      // QA 15：改读原始值（和 read-range 共用的读取函数）。原来 getValues() 拿到的是显示串，
      // 真日期列设了 2024.03.10 / 英文月份这类显示格式时 parseDateCell 解析不了，整列报「不是日期」
      const blocks = readRangeBlocks(rng);
      const raws = blocks.raws.map((row) => row[0]);
      const showns = blocks.displays;
      if (!raws.length) { showToast(t("ops.selectDateCol")); return { ok: false, reason: "noSelection" }; }
      const startRow = rng.getRow();
      const startCol = rng.getColumn();
      const analysis = analyzeDateColumn(raws, showns, startRow);
      const { dataStart, dateCount, failure } = analysis;
      if (failure?.reason === "rowNotDate") {
        showToast(tf("ops.rowNotDate", { row: failure.row ?? startRow + 1 }));
        return { ok: false, reason: "rowNotDate", row: failure.row, cell: `${colLetter(startCol)}${failure.row ?? startRow + 1}`, value: failure.value ? failure.value.slice(0, 60) : undefined };
      }
      if (failure?.reason === "noDate") { showToast(t("ops.colNotDate")); return { ok: false, reason: "noDate" }; }
      if (failure?.reason === "mostlyNumbers") {
        showToast(tf("ops.mostlyNumbers", { plain: failure.plain ?? 0, date: failure.date ?? 0 }));
        return { ok: false, reason: "mostlyNumbers", plain: failure.plain, date: failure.date };
      }
      const parsed = raws.map(parseDateCell);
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
      const label = format === "year" ? t("ops.yearSuffix") : t("ops.ymSuffix");
      const outRows: any[][] = [];
      if (dataStart === 1) outRows.push([`${String(raws[0] ?? t("ops.dateFallback")).trim() || t("ops.dateFallback")}${label}`]);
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
      showToast(tf("ops.extractDone", { n: dateCount, kind: format === "year" ? t("ops.yearWord") : t("ops.ymWord"), where: pos === "right" ? t("ops.rightCol") : t("ops.lastCol") }));
      return { ok: true, written: dateCount, targetCol };
    } catch (e) {
      showToast(tf("ops.extractFailed", { msg: String(e) }));
      return { ok: false, reason: "error", message: String(e).slice(0, 120) };
    }
}

export async function buildTocWith(ctx: OpsCtx, ): Promise<{ sheet: string; count: number } | null> {
  const { activeKeyRef, showToast, tocRef } = ctx;

    try {
      const api = getAPI() as any;
      const wb = api.getActiveWorkbook();
      if (!wb) return null;
      const tocName = t("ops.tocName");
      const sheets = (wb.getSheets?.() ?? []).filter((s: any) => { const nm = String(s.getSheetName?.() ?? ""); return nm !== tocName && !nm.startsWith(`${tocName}_`); });
      let name = tocName;
      let n = 1;
      while (wb.getSheetByName?.(name)) { name = tf("ops.tocNameN", { n }); n++; }
      const target = wb.create(name, Math.max(sheets.length + 20, 200), 26);
      const header = [t("ops.tocSeq"), t("ops.tocSheet"), t("ops.tocLink"), t("ops.tocStatus"), t("ops.tocRows"), t("ops.tocCols")];
      target.getRange(0, 0, 1, 6).setValues([header]);
      const rows: any[][] = sheets.map((s: any, i: number) => [
        i + 1,
        s.getSheetName(),
        t("ops.tocOpen"),
        Number(s.getHiddenState?.() ?? 0) > 0 ? t("ops.tocHidden") : t("ops.tocVisible"),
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
      showToast(tf("ops.tocDone", { n: sheets.length }));
      return { sheet: name, count: sheets.length };
    } catch (e) {
      showToast(tf("ops.tocFailed", { msg: String(e) }));
      return null;
    }
}

  /** 插入/删除行列后，把同一张工作表上的分组范围跟着平移/收缩；整组被删掉时移除该分组 */
export function shiftGroupsForMutationWith(ctx: OpsCtx, commandInfo: any) {
  const { activeKeyRef, groupRangeLabel, groupsRef, setGroupVersion } = ctx;

    const id = String(commandInfo?.id ?? "");
    const params = commandInfo?.params ?? {};
    const sid = String(params.subUnitId ?? "");
    const key = activeKeyRef.current;
    const list = groupsRef.current[key];
    // Y1（验证报告 docs/verify-20261215-batch-ops.md）：整行/整列移动之后分组跟着数据走。
    // AI 的 move-region by=rows/cols、手动拖动行/列、撤销/重做，引擎都发同一对 mutation
    // （sheet.mutation.move-rows / move-columns，参数 sourceRange / targetRange，target 是「移到它前面」的插入位置），
    // 在监听器里统一重映射，三条路一次覆盖。
    if (/mutation\.move-(rows|columns)$/.test(id)) {
      const kind: "row" | "col" = /rows$/.test(id) ? "row" : "col";
      const src = params.sourceRange, tgt = params.targetRange;
      const s = Number(kind === "row" ? src?.startRow : src?.startColumn);
      const e = Number(kind === "row" ? src?.endRow : src?.endColumn);
      const t = Number(kind === "row" ? tgt?.startRow : tgt?.startColumn);
      if (!list?.length || !Number.isFinite(s) || !Number.isFinite(e) || e < s || !Number.isFinite(t)) return;
      const n = e - s + 1;
      let changed = false;
      const next: Group[] = [];
      for (const g of list) {
        if (g.kind !== kind || (g.sheetId && sid && g.sheetId !== sid)) { next.push(g); continue; }
        const ng = remapGroupForLineMove(kind, g.start, g.count, s, n, t);
        if (ng === null) { changed = true; continue; } // 整组被裁没了
        if (ng.start !== g.start || ng.count !== g.count) {
          changed = true;
          next.push({ ...g, start: ng.start, count: ng.count, label: groupRangeLabel(g, ng.start, ng.count) });
        } else next.push(g);
      }
      if (!changed) return;
      groupsRef.current[key] = next;
      setGroupVersion((v) => v + 1);
      return;
    }
    const kind: "row" | "col" | null =
      /mutation\.(insert-row|remove-rows)$/.test(id) ? "row" :
      /mutation\.(insert-col|remove-col)$/.test(id) ? "col" : null;
    if (!kind) return;
    const range = params.range;
    if (!range) return;
    const start = Number(kind === "row" ? range.startRow : range.startColumn);
    const end = Number(kind === "row" ? range.endRow : range.endColumn);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return;
    const count = end - start + 1;
    const deleting = /remove/.test(id);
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
}

export function sheetMgrWith(ctx: OpsCtx, ) {
  const { setSheetSel, setSheetTick, sheetSel, showToast } = ctx;

    const api = getAPI() as any;
    const wb = api.getActiveWorkbook();
    const all: any[] = wb?.getSheets?.() ?? [];
    const activeId = wb?.getActiveSheet?.()?.getSheetId?.();
    const hiddenOf = (s: any) => Number(s?.getHiddenState?.() ?? 0) > 0;
    const idOf = (s: any) => s?.getSheetId?.() ?? "";
    const nameOf = (s: any) => s?.getSheetName?.() ?? "";
    const run = async (action: "hide" | "unhide" | "delete" | "rename" | "copy" | "up" | "down") => {
      const sel = all.filter((s) => sheetSel.includes(idOf(s)));
      if (!sel.length) return showToast(t("ops.selectSheetFirst"));
      // 重命名 / 复制 / 上移 / 下移 只针对单个选中的表
      const single = action === "rename" || action === "copy" || action === "up" || action === "down";
      if (single && sel.length !== 1) return showToast(t("ops.selectSheetOne"));
      if (!single) logEvent({ type: `sheet.${action}`, actor: "user", action: action === "delete" ? "删除工作表" : action === "hide" ? "隐藏工作表" : "取消隐藏", detail: sel.map(nameOf).join("、") });
      if (single) {
        const target = sel[0];
        const tid = idOf(target);
        const unitId = wb.getId();
        if (action === "rename") {
          const oldName = nameOf(target);
          // Windows 第二批 ③：WebView2 不支持 window.prompt（直接返回 null 且无界面），
          // 改走应用内输入弹窗 appPrompt（null = 用户取消，语义不变）
          const input = await appPrompt(tf("ops.renamePrompt", { name: oldName }), { defaultValue: oldName });
          if (input === null) return; // 用户取消
          let name: string;
          try {
            // 与 AI 的 sheet_op.rename 用同一套校验（唯一、不含 []:*?/\、长度上限），规则见 validateSheetName
            name = validateSheetName(input, all.map(nameOf), oldName);
          } catch (e: any) {
            return showToast(e?.message ?? t("ops.invalidName"));
          }
          if (!(await api.executeCommand("sheet.command.set-worksheet-name", { unitId, subUnitId: tid, name }))) return showToast(t("ops.renameFailed"));
          logEvent({ type: "sheet.rename", actor: "user", action: "重命名工作表", detail: `${oldName} → ${name}` });
          showToast(tf("ops.renamed", { name }));
        } else if (action === "copy") {
          // 引擎命令：完整复制数据/样式/合并/冻结，副本名自动生成「原名 （副本）」，排在原表后面；
          // 图表/图片/页面按 sheetId 记账，留在原表（副本是新 sheetId），见探针核对
          if (!(await api.executeCommand("sheet.command.copy-sheet", { unitId, subUnitId: tid }))) return showToast(t("ops.copyFailed"));
          logEvent({ type: "sheet.copy", actor: "user", action: "复制工作表", detail: nameOf(target) });
          showToast(tf("ops.copied", { name: nameOf(target) }));
        } else {
          // 顺序 = 引擎 sheetOrder（wb.getSheets() 即按此顺序返回），上移/下移=与前/后一张交换
          const order = all.indexOf(target);
          const to = action === "up" ? order - 1 : order + 1;
          if (to < 0) return showToast(tf("ops.alreadyFirst", { name: nameOf(target) }));
          if (to >= all.length) return showToast(tf("ops.alreadyLast", { name: nameOf(target) }));
          if (!(await api.executeCommand("sheet.command.set-worksheet-order", { unitId, subUnitId: tid, order: to }))) return showToast(t("ops.moveFailed"));
          logEvent({ type: `sheet.${action}`, actor: "user", action: action === "up" ? "工作表上移" : "工作表下移", detail: nameOf(target) });
          showToast(tf(action === "up" ? "ops.movedUp" : "ops.movedDown", { name: nameOf(target) }));
        }
        setSheetSel([]);
        setSheetTick((v) => v + 1);
        invalidateMeta(); // 改名/排序后让 AI 上下文和大纲立即拿到新表名/新顺序
        return activeId;
      }
      if (action === "delete") {
        if (!(await appConfirm(tf("ops.deleteConfirm", { n: sel.length }), { danger: true }))) return;
        if (all.length - sel.length < 1) return showToast(t("ops.keepOne"));
        const visibleSel = sel.filter((s) => !hiddenOf(s));
        const visibleAll = all.filter((s) => !hiddenOf(s));
        if (visibleAll.length - visibleSel.length < 1) return showToast(t("ops.keepOneVisible"));
        for (const s of sel) await api.executeCommand("sheet.command.remove-sheet", { subUnitId: idOf(s) });
        showToast(tf("ops.deleted", { n: sel.length }));
      } else if (action === "hide") {
        const visibleSel = sel.filter((s) => !hiddenOf(s));
        if (!visibleSel.length) return showToast(t("ops.alreadyHidden"));
        const visibleAll = all.filter((s) => !hiddenOf(s));
        if (visibleAll.length - visibleSel.length < 1) return showToast(t("ops.keepOneVisible"));
        for (const s of visibleSel) await api.executeCommand("sheet.command.set-worksheet-hidden", { unitId: wb.getId(), subUnitId: idOf(s), hidden: 1 });
        showToast(tf("ops.hiddenN", { n: visibleSel.length }));
      } else {
        const hiddenSel = sel.filter((s) => hiddenOf(s));
        if (!hiddenSel.length) return showToast(t("ops.notHidden"));
        // Univer 的 hide 命令只接受隐藏；取消隐藏走底层 mutation
        for (const s of hiddenSel) await api.executeCommand("sheet.mutation.set-worksheet-hidden", { unitId: wb.getId(), subUnitId: idOf(s), hidden: 0 });
        showToast(tf("ops.unhiddenN", { n: hiddenSel.length }));
      }
      setSheetSel([]);
      setSheetTick((v) => v + 1);
      return activeId;
    };
    return { wb, all, activeId, hiddenOf, idOf, nameOf, run };
}

export function updateUiPrefsWith(ctx: OpsCtx, patch: Partial<UiPrefs>) {
  const { setUiPrefs, uiPrefs } = ctx;

    const next = { ...uiPrefs, ...patch };
    setUiPrefs(next);
    try { localStorage.setItem("sheetpi.ui", JSON.stringify(next)); }
    catch { /* 配额/隐私模式失败不影响当前界面状态 */ }
}

  /** 读取当前选区样式，更新格式栏状态 */
export function refreshFmtWith(ctx: OpsCtx, ) {
  const { activeRange, formulaFocus, setAddr, setFmt, setFormulaText, suspendFmtRef } = ctx;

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
            // 只对左上角活动单元格建单格 Facade Range：样式/对齐 O(1) 读取，不遍历整块选区
            const sh = (getAPI() as any).getActiveWorkbook?.()?.getActiveSheet?.();
            const cell = sh?.getRange?.(ir.startRow, ir.startColumn);
            if (!formulaFocus) {
              setFormulaText(cell?.getFormula?.() || String(cell?.getDisplayValue?.() ?? ""));
            }
            // 格式栏跟随活动单元格的样式，避免显示上一个单元格的旧状态
            const st = cell?.getCellStyle?.();
            if (st) {
              setFmt((prev) => ({
                ...prev,
                bold: !!st.bold,
                italic: !!st.italic,
                underline: !!st.underline,
                fontFamily: st.fontFamily || prev.fontFamily,
                fontSize: st.fontSize || prev.fontSize,
                color: st.color?.rgb ? "#" + st.color.rgb.replace(/^#/, "").slice(-6) : prev.color,
                bg: st.background?.rgb ? "#" + st.background.rgb.replace(/^#/, "").slice(-6) : prev.bg,
                hAlign: cell?.getHorizontalAlignment?.() ?? prev.hAlign,
                vAlign: cell?.getVerticalAlignment?.() ?? prev.vAlign,
                wrap: st.wrap === true || st.wrap === 3 || st.wrapStrategy === "wrap",
              }));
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
}

  /** AI 侧边栏的上下文胶囊：焦点工作表 + 当前选区 */
export function agentContextInfoWith(ctx: OpsCtx, ): AgentContextInfo {
  const { activeKey, activePageId, activeRange, aiPrefs, companionCtlRef, docsRef, pagesRef } = ctx;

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
}

export function savePagesNowWith(ctx: OpsCtx, ) {
  const { activeKeyRef, pagesRef, persistPages, persistSession } = ctx;

    // 按标签 key + 文件身份归属：同名的新文档不会看到旧文档的页面，重开同一个文件又能找回
    const key = activeKeyRef.current;
    if (key) void persistPages(key, pagesRef.current[key] ?? []);
    void persistSession();
}

  /** 把当前工作簿每张表的默认字色切到深色/浅色。
   *  默认样式是单元格样式组合的基底：只影响没设字色的单元格，用户显式设的字色/底色仍然优先。
   *  用 Facade 的 setDefaultStyle（只执行 mutation，不进撤销栈），期间抑制“未保存”标记。 */
export function applyCanvasTextToneWith(ctx: OpsCtx, dark: boolean) {
  const { DARK_CANVAS_TEXT, canvasTextOriginalsRef, isDarkCanvasText, themeStyleApplyingRef } = ctx;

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
}
