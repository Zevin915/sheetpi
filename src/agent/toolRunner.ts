import { t as ti, tf } from "../i18n";
import { normalizeNumberFormat, expandBorder, BORDER_TYPE, borderStyleNum } from "../features/formatHelpers";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { getAPI } from "../univer";
import { executeCommand, resolveColumnIndex, resolveTarget, targetA1, type CommandCtx } from "../commands";
import { getMeta, invalidateMeta, resolveSheet, META_MAX_COLS } from "../meta";
import {
  parseColSpan, parseRowSpan, parseA1Range, inferResizeTarget,
  validateSheetName, requireColor, expandWholeRange, formulaRefHasFormat,
  runUndoGrouped, runUndoGroupedAsync, colLetter, sheetWriteBlocked,
  type Doc,
} from "../appHelpers";
import { measureText, runLayoutCheck } from "../features/layoutCheck";
import { runBatchOp } from "../features/batchOps";
import { textToNumbers } from "../text2num";
import { numbersToTextWith } from "../numToText";
import { sortSelection } from "../sort";
import { shiftFormula } from "../formula";
import { FORMULA_NAMES } from "../formulaList";
import { buildSummary } from "../summary";
import { getLang } from "../i18n";
import { createPivotTable, getPivotDefs, readPivotSourceGrid, refreshPivot, applyPivotRespec } from "../pivot/pivotStore";
import { buildPivotList, parsePivotsFromRaw, pivotListFromRaw } from "../pivot/parse";
import { judgeImportedRefreshable } from "../pivot/importedSpec";
import { defaultValueCaption } from "../pivot/model";
import { type PivotComputeResult } from "../pivot/compute";
import { renderPivotFromGrid } from "../pivot/render";
import { pivotFieldNames, pivotLabelMatchesItem, type PivotGrid, type PivotSpec } from "../pivot/model";
import { capturePageToPng } from "../PageOverlay";
import type { PageDoc } from "../pages";
import type { AiPrefs } from "../aiPrefs";
import type { UiPrefs } from "../uiPrefs";
import type { CompanionHost } from "../CompanionLayer";
import { getViewportScroll, setViewportScroll } from "../repaint";
import { rectWithinSelection } from "../tasks";
import { readRangeBlocks, displayEqualsRaw, manualHiddenRows, filterHiddenRows, packResultWithinBudget, sliceRows } from "../cellRead";
import { convertWriteValues } from "../writeValues";
import { scanMergeDiscards } from "../mergeDiscard";
import type { DateExtractResult } from "../features/ops";

/** read_range 单次读取的格数上限（A1 / 数值两条路径共用）。写入侧同为 20000（手册「限制」一节），
 * 超上限直接报错；更大的区域由结果预算截断 + nextRange 续读覆盖（cellRead.READ_RESULT_BUDGET） */
const READ_CELLS_CAP = 20000;

export type AgentToolCtx = {
  activeKey: string;
  activeKeyRef: RefObject<string>;
  activePageId: string | null;
  agentUndoRef: RefObject<(() => void) | null>;
  aiPrefs: AiPrefs;
  closeDoc: (key: string) => Promise<void>;
  cmdCtxRef: RefObject<CommandCtx | null>;
  cmdFxRef: RefObject<{
    beautifyHeader: () => void;
    textToNumbers: typeof textToNumbers;
    numbersToText: () => ReturnType<typeof numbersToTextWith>;
    sortSelection: typeof sortSelection;
    buildSummary: typeof buildSummary;
    doSave: (silent?: boolean) => Promise<void>;
    onSaveAs: () => Promise<Record<string, any> | null>;
  }>;
  companionCtlRef: RefObject<CompanionHost["ctl"]>;
  describeSelection: () => { sheetName: string; columns: number; range: string } | null;
  dirtyRef: RefObject<boolean>;
  doSave: (silent?: boolean) => Promise<void>;
  docsRef: RefObject<Doc[]>;
  extractDateColumn: (format: "year" | "ym", pos: "right" | "end") => DateExtractResult;
  markDuplicates: () => { duplicates: number } | null;
  nameRef: RefObject<string>;
  onNewRef: RefObject<() => void>;
  pagesOnlyDirtyRef: RefObject<Set<string>>;
  pagesRef: RefObject<Record<string, PageDoc[]>>;
  setDirty: Dispatch<SetStateAction<boolean>>;
  setStatus: Dispatch<SetStateAction<string>>;
  switchDoc: (key: string) => Promise<void>;
  updateUiPrefs: (patch: Partial<UiPrefs>) => void;
};

/**
 * 截图用的临时缩放：按比例缩放（或缩到刚好装下已用区域），返回“给模型的信息”和“恢复原状”的函数。
 * 缩多少由模型决定——它从上下文里知道已用范围有多大，放大看细节、缩小看布局都行；
 * 这里只负责执行、如实报告这次显示到了哪里，并在截完之后把用户的缩放和滚动位置恢复。
 * 应用支持的缩放范围是 0.4–2.5（与“视图设置”任务一致）。
 */
async function withScreenshotZoom(zoomArg: any): Promise<{ info: Record<string, any> | null; restore: () => Promise<void> }> {
  const noChange: { info: Record<string, any> | null; restore: () => Promise<void> } = { info: null, restore: async () => {} };
  if (zoomArg === undefined || zoomArg === null || zoomArg === "") return noChange;
  const sh = (getAPI() as any).getActiveWorkbook()?.getActiveSheet?.();
  if (!sh || typeof sh.zoom !== "function") return noChange;
  const prevZoom = Number(sh.getZoom?.() ?? 1) || 1;
  const prevScroll = (() => { try { return sh.getScrollState?.() ?? {}; } catch { return {}; } })();
  const prevPx = getViewportScroll(getAPI());   // 像素滚动位置（按 100% 记，不随缩放变）
  const visible = () => { try { return sh.getVisibleRange?.() ?? null; } catch { return null; } };
  const isFit = String(zoomArg).toLowerCase() === "fit";
  let ratio = isFit ? NaN : Number(zoomArg);
  let fitArea: { row: number; col: number; endRow: number; endCol: number } | null = null;
  if (isFit) {
    const ir = (() => { try { return sh.getDataRange?.()?.getRange?.() ?? null; } catch { return null; } })();
    const box = (document.querySelector(".grid-wrap") ?? document.getElementById("univer-container"))?.getBoundingClientRect();
    if (ir && box) {
      // 已用区域太大时只按前面一部分算（最多 2000 列 × 5000 行），免得为了一次截图遍历整张巨表
      const c0 = Number(ir.startColumn ?? 0), r0 = Number(ir.startRow ?? 0);
      const endCol = Math.min(Number(ir.endColumn ?? 0), c0 + 2000), endRow = Math.min(Number(ir.endRow ?? 0), r0 + 5000);
      let usedW = 50, usedH = 24;   // 列头、行头
      for (let c = c0; c <= endCol; c++) usedW += Number(sh.getColumnWidth?.(c) ?? 88) || 0;
      for (let r = r0; r <= endRow; r++) usedH += Number(sh.getRowHeight?.(r) ?? 24) || 0;
      fitArea = { row: r0, col: c0, endRow, endCol };
      ratio = Math.min(box.width / usedW, box.height / usedH);
    }
  }
  if (!Number.isFinite(ratio)) return noChange;
  const applied = Math.max(0.4, Math.min(2.5, Math.round(ratio * 20) / 20));   // 5% 一档
  try { sh.zoom(applied); } catch { return noChange; }
  if (fitArea) { try { sh.scrollToCell?.(fitArea.row, fitArea.col, 0); } catch { /* ignore */ } }
  await new Promise((r) => setTimeout(r, 500));   // 等表格按新比例重绘
  const covers = (vr: any) => !!vr && vr.startColumn <= fitArea!.col && vr.endColumn >= fitArea!.endCol && vr.startRow <= fitArea!.row && vr.endRow >= fitArea!.endRow;
  let level = applied;
  // “刚好装下”是按列宽行高估的，取整到 5% 一档后可能差几个像素没装下：看实际的可见范围，没装下就再降一档
  for (let i = 0; fitArea && i < 4 && !covers(visible()) && level - 0.05 >= 0.4 - 1e-9; i++) {
    level = Math.round((level - 0.05) * 20) / 20;
    try { sh.zoom(level); } catch { break; }
    await new Promise((r) => setTimeout(r, 400));
  }
  const vr = visible();
  const shown = vr ? `${colLetter(vr.startColumn)}${vr.startRow + 1}:${colLetter(vr.endColumn)}${vr.endRow + 1}` : null;
  const info: Record<string, any> = { ratio: level, previous: prevZoom, shown };
  if (fitArea) {
    info.fit = covers(vr) ? ti("tr.fitWholeUsed") : tf("tr.fitStillClipped", { level, shown: shown ?? "" });
  } else if (shown) {
    info.note = tf("tr.captureNote", { level, shown, prev: prevZoom });
  }
  return {
    info,
    restore: async () => {
      try {
        sh.zoom(prevZoom);
        // 滚动位置按像素恢复（原来停在格子中间也回到原处）；设不上再退到“起始格对到左上角”
        if (!(prevPx && setViewportScroll(getAPI(), prevPx.x, prevPx.y))) {
          await new Promise((r) => setTimeout(r, 60));
          sh.scrollToCell?.(Number(prevScroll.sheetViewStartRow ?? 0), Number(prevScroll.sheetViewStartColumn ?? 0), 0);
        }
      } catch { /* ignore */ }
    },
  };
}

export async function runAgentToolWith(ctx: AgentToolCtx, name: string, args: any): Promise<any> {
  const { activeKey, activeKeyRef, activePageId, agentUndoRef, aiPrefs, closeDoc, cmdCtxRef, cmdFxRef, companionCtlRef, describeSelection, dirtyRef, doSave, docsRef, extractDateColumn, markDuplicates, nameRef, onNewRef, pagesOnlyDirtyRef, pagesRef, setDirty, setStatus, switchDoc, updateUiPrefs } = ctx;
  const api = getAPI() as any;
  const wb = api.getActiveWorkbook?.();
  if (!wb) throw new Error(ti("tr.noWorkbook"));
  const sheetByName = (n?: string) => n ? wb.getSheetByName?.(n) : wb.getActiveSheet?.();
  const mark = () => { pagesOnlyDirtyRef.current.delete(activeKeyRef.current); dirtyRef.current = true; setDirty(true); setStatus(ti("common.unsaved")); };
  const cctx = () => cmdCtxRef.current as CommandCtx;
  // 整列/整行写法（C:C、A:B、3:5）先展开到已用区域内，再交给区域解析。
  // 例外：行高 / 列宽自己按写法判断该改行还是该改列（17:17 是行、A:AN 是列），要先看到原始写法
  const skipRangeExpand = (name === "view_op" && String((args as any)?.action ?? "") === "resize") || name === "range_batch_op";
  if (args && typeof args === "object" && !skipRangeExpand) {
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
      if (!hit.value) throw new Error(tf("tr.sheetNotFoundN", { name: args.name }));
      if ((wb.getSheets?.() ?? []).length <= 1) throw new Error(ti("tr.keepOneSheet"));
      const sh = wb.getSheetByName?.(hit.value.name);
      if (!sh || typeof wb.deleteSheet !== "function") throw new Error(ti("tr.noDeleteSheet"));
      wb.deleteSheet(sh); mark(); invalidateMeta();
      return { deleted: hit.value.name };
    }
    if (action === "rename") {
      const from = String(args.from ?? "").trim();
      if (!from) throw new Error(ti("tr.needFromTo"));
      const sh = wb.getSheetByName?.(from);
      if (!sh) throw new Error(tf("tr.sheetNotFoundN", { name: from }));
      const to = validateSheetName(args.to, sheetNames(), from);
      try { (sh as any).setSheetName?.(to); } catch { /* ignore */ }
      if (!wb.getSheetByName?.(to)) { try { (sh as any).setName?.(to); } catch { /* ignore */ } }
      if (!wb.getSheetByName?.(to)) throw new Error(ti("tr.noRenameSheet"));
      mark(); invalidateMeta();
      return { renamed: to, former: from };
    }
    if (action === "activate") {
      const hit = resolveSheet(getMeta(), String(args.name ?? ""));
      if (!hit.value) throw new Error(tf("tr.sheetNotFoundN", { name: args.name }));
      const sh = wb.getSheetByName?.(hit.value.name);
      if (!sh) throw new Error(ti("tr.sheetMissing"));
      wb.setActiveSheet?.(sh); invalidateMeta();
      return { active: hit.value.name };
    }
    if (action === "copy") {
      // 复制工作表（整表连同公式样式一起）：2026-12-03 第一批
      const hit = resolveSheet(getMeta(), String(args.name ?? ""));
      if (!hit.value) throw new Error(tf("tr.sheetNotFoundN", { name: args.name }));
      const src = wb.getSheetByName?.(hit.value.name);
      if (!src || typeof wb.duplicateSheet !== "function") throw new Error(ti("tr.noCopySheet"));
      const names0 = sheetNames();
      const copy = wb.duplicateSheet(src);
      const created = copy ?? (wb.getSheets?.() ?? []).find((x: any) => !names0.includes(String(x.getSheetName?.() ?? ""))) ?? null;
      if (!created) throw new Error(ti("tr.copySheetFailed"));
      const autoName = String(created.getSheetName?.() ?? "");
      const want = args.to != null ? String(args.to).trim() : "";
      if (want && want !== autoName) {
        // 和 rename 一样的两步：有的版本是 setSheetName，有的是 setName（2026-12-03 实测这张表只有 setName）
        const target = validateSheetName(want, sheetNames().filter((n: string) => n !== autoName), autoName);
        try { (created as any).setSheetName?.(target); } catch { /* ignore */ }
        if (!wb.getSheetByName?.(target)) { try { (created as any).setName?.(target); } catch { /* 名字冲突时保留自动名 */ } }
      }
      wb.setActiveSheet?.(created); mark(); invalidateMeta();
      return { copied: hit.value.name, name: String(created.getSheetName?.() ?? autoName) };
    }
    if (action === "move") {
      // 移动工作表到某个位置：position 是 0 起的下标；或给 before/after 表名
      const hit = resolveSheet(getMeta(), String(args.name ?? ""));
      if (!hit.value) throw new Error(tf("tr.sheetNotFoundN", { name: args.name }));
      const sh = wb.getSheetByName?.(hit.value.name);
      if (!sh || typeof wb.moveSheet !== "function") throw new Error(ti("tr.noMoveSheet"));
      const order = (wb.getSheets?.() ?? []).map((x: any) => String(x.getSheetName?.() ?? ""));
      let pos = Number.isFinite(Number(args.position)) ? Number(args.position) : NaN;
      if (!Number.isFinite(pos) && args.before) pos = order.indexOf(String(args.before));
      if (!Number.isFinite(pos) && args.after) pos = order.indexOf(String(args.after)) + 1;
      if (args.toFirst) pos = 0;
      if (args.toLast) pos = order.length - 1;
      if (!Number.isFinite(pos) || pos < 0) throw new Error(ti("tr.needPosition"));
      wb.moveSheet(sh, Math.min(pos, order.length - 1)); mark(); invalidateMeta();
      return { moved: hit.value.name, position: Math.min(pos, order.length - 1), order: (wb.getSheets?.() ?? []).map((x: any) => String(x.getSheetName?.() ?? "")) };
    }
    if (action === "delete-many") {
      // 批量删除：names 数组；至少留一张可见表；删前把名单回给确认卡
      const names: string[] = Array.isArray(args.names) ? args.names.map((x: any) => String(x)) : [];
      if (!names.length) throw new Error(ti("tr.needNamesArray"));
      const resolved = names.map((n) => { const h = resolveSheet(getMeta(), n); if (!h.value) throw new Error(tf("tr.sheetNotFoundN", { name: n })); return h.value.name; });
      const left = (wb.getSheets?.() ?? []).filter((x: any) => !resolved.includes(String(x.getSheetName?.() ?? "")));
      if (!left.length) throw new Error(ti("tr.keepOneSheet"));
      const done: string[] = [];
      for (const n of resolved) {
        const sh = wb.getSheetByName?.(n);
        if (!sh || typeof wb.deleteSheet !== "function") { if (!done.length) throw new Error(ti("tr.noDeleteSheet")); break; }
        wb.deleteSheet(sh); done.push(n);
      }
      mark(); invalidateMeta();
      return { deleted: done };
    }
    if (action === "hide" || action === "show") {
      const nm = String(args.name ?? "").trim();
      const sh = wb.getSheetByName?.(nm);
      if (!sh) throw new Error(tf("tr.sheetNotFoundN", { name: nm }));
      await api.executeCommand("sheet.mutation.set-worksheet-hidden", {
        unitId: wb.getId?.(), subUnitId: sh.getSheetId?.(), hidden: action === "hide" ? 1 : 0,
      });
      mark(); invalidateMeta();
      return { [action]: nm };
    }
    throw new Error(tf("tr.unsupportedSheetOp", { action: action }));
  }
  if (name === "workbook_op") {
    const action = String(args.action ?? "");
    if (action === "switch") {
      const target = String(args.name ?? "").trim();
      if (!target) throw new Error(ti("tr.needWorkbookName"));
      const norm = (x: string) => x.replace(/\.(xlsx|xls|csv)$/i, "").replace(/\s+/g, "").toLowerCase();
      const list = docsRef.current;
      const hit = list.find((d) => d.name === target)
        ?? list.find((d) => norm(d.name) === norm(target))
        ?? list.find((d) => norm(d.name).includes(norm(target)));
      if (!hit) throw new Error(tf("tr.workbookNotOpen", { name: target, list: list.map((d) => d.name).join(ti("common.listSeparator")) }));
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
    throw new Error(tf("tr.unsupportedWorkbookOp", { action: action }));
  }
  if (name === "range_op") {
    const action = String(args.action ?? "");
    if (/^(insert|delete|hide|show)-(rows|cols)$/.test(action)) {
      const sh0 = sheetByName(args.sheet);
      if (!sh0) throw new Error(ti("tr.sheetMissing"));
      const isRows = action.includes("rows");
      const rg0 = args.range ? parseA1Range(String(args.range)) : null;
      const index = Number.isFinite(Number(args.index)) ? Math.max(0, Number(args.index)) : (rg0 ? (isRows ? rg0.row : rg0.col) : NaN);
      if (!Number.isFinite(index)) throw new Error(ti("tr.needRangeOrIndex"));
      const count = Math.max(1, Math.min(2000, Number(args.count ?? (rg0 ? (isRows ? rg0.rows : rg0.cols) : 1))));
      // round 9：受保护表的行列结构操作同样被引擎静默吞掉（吞错成 false）——先如实报错。
      // round 10（复审 finding 2 口径）：hide/show-(rows|cols) 也是**变更**（改可见性），一并预查拦下；
      // 读数/列表类通道（read_range、describe、filter-info 等）不在本分支、也从不预查——只读不受影响。
      if (sheetWriteBlocked(sh0, { row: index, col: 0, rows: 1, cols: 1 })) {
        throw new Error(tf("tr.sheetProtectedWriteBlocked", { sheet: sh0.getSheetName?.() ?? "" }));
      }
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
      const sh = sheetByName(args.sheet); if (!sh) throw new Error(ti("tr.sheetMissing"));
      const values = Array.isArray(args.values) ? args.values : [];
      if (!values.length || !values[0]?.length) throw new Error(ti("tr.valuesEmpty"));
      if (values.length * values[0].length > 20000) throw new Error(ti("tr.writeRangeTooLarge"));
      // 左上角：给了 range（A1 写法，如 A10）就用它；否则用 startRow / startCol（从 0 开始：0 = 第 1 行 / A 列）。
      // 数字起点模型常按 1 基理解，数据整体错位一行一列（真实模型实测：以为写 A1 实际写到 B2，
      // 之后的公式、图表全跟着错，花了一二十步才查出来）。所以把实际写入的区域回给它，让它当场就能发现
      const a1 = args.range ? parseA1Range(String(args.range)) : null;
      if (args.range && !a1) throw new Error(tf("tr.badRangeTopLeft", { range: args.range }));
      const num = (v: any, fallback: number) => (v === undefined || v === null || v === "" ? fallback : Number(v));
      const startRow = a1 ? a1.row : Math.max(0, num(args.startRow, 0));
      const startCol = a1 ? a1.col : Math.max(0, num(args.startCol, 0));
      if (!Number.isFinite(startRow) || !Number.isFinite(startCol)) throw new Error(ti("tr.badStartRowCol"));
      // QA 06：values 每格只接受字符串/数字/布尔/null。传对象报错并指路 formula-write——
      // 不采纳「values 里写 {f:"=…"} 对象」：多一条通道就多一处要解释和测试的契约
      for (const row of values) {
        for (const v of row ?? []) {
          if (v !== null && v !== undefined && typeof v === "object") throw new Error(ti("tr.valuesObjectUseFormulaWrite"));
        }
      }
      // QA 05：编号型字符串（前导零 / ≥11 位纯整数）定向保留为文本，其余字符串照旧交给引擎自动识别；
      // asText: true 时本次所有字符串都按文本写。转换是纯函数（src/writeValues.ts），可单测
      const asText = args.asText === true;
      const conv = convertWriteValues(values, { asText });
      // round 8：保护/鉴权拦截在引擎里是「吞错成 false」的静默 no-op——先按引擎同口径查鉴权点，
      // 拒绝就如实报错。否则 facade setValues 不看返回值，下面的回执会按入参谎报 written:N
      if (sheetWriteBlocked(sh, { row: startRow, col: startCol, rows: values.length, cols: values[0].length })) {
        throw new Error(tf("tr.sheetProtectedWriteBlocked", { sheet: sh.getSheetName?.() ?? "" }));
      }
      sh.getRange(startRow, startCol, values.length, values[0].length).setValues(conv.cells);
      mark(); invalidateMeta();
      const written = `${colLetter(startCol)}${startRow + 1}:${colLetter(startCol + values[0].length - 1)}${startRow + values.length}`;
      // 回执（fixplan 2.3 B / 2.4 护栏一）：保留成文本的格和 = 开头按文本写的格最多各列 20 个，
      // 另给总数；模型据此能在下一步自己纠正。两类都没有时不加字段，省 token
      const keptCells = conv.kept.slice(0, 20).map(({ r, c }) => `${colLetter(startCol + c)}${startRow + r + 1}`);
      const likeCells = conv.formulaLike.slice(0, 20).map(({ r, c }) => `${colLetter(startCol + c)}${startRow + r + 1}`);
      const notes: string[] = [];
      if (keptCells.length) notes.push(tf("tr.textKeptNote", { cells: keptCells.join(ti("common.listSeparator")) }));
      if (likeCells.length) notes.push(tf("tr.formulaLikeNote", { cells: likeCells.join(ti("common.listSeparator")) }));
            return {
        written: values.length * values[0].length,
        range: written,
        sheet: sh.getSheetName?.(),
        ...(keptCells.length ? { textKept: keptCells, textKeptTotal: conv.kept.length } : {}),
        ...(likeCells.length ? { formulaLike: likeCells, formulaLikeTotal: conv.formulaLike.length } : {}),
        ...(notes.length ? { note: notes.join(" ") } : {}),
        ...(asText ? { asText: true } : {}),
      };
    }
    if (action === "clear") {
      const t = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
      const rows = t.bounds.r2 - t.bounds.r1 + 1;
      const cols = t.bounds.c2 - t.bounds.c1 + 1;
      // round 8：同 write——被拒时如实报错，而不是静默 no-op 后谎报 cleared
      if (sheetWriteBlocked(t.sheet, { row: t.bounds.r1, col: t.bounds.c1, rows, cols })) {
        throw new Error(tf("tr.sheetProtectedWriteBlocked", { sheet: t.sheet.getSheetName?.() ?? "" }));
      }
      t.sheet.getRange(t.bounds.r1, t.bounds.c1, rows, cols).setValues(Array.from({ length: rows }, () => Array(cols).fill(null)));
      mark(); invalidateMeta();
      return { cleared: targetA1(t) };
    }
    if (action === "expand") {
      const sh = sheetByName(args.sheet); if (!sh) throw new Error(ti("tr.sheetMissing"));
      const dr = sh.getDataRange?.();
      if (!dr) throw new Error(ti("tr.noDataInSheet"));
      sh.setActiveRange?.(dr);
      const ir = dr.getRange?.();
      return { expanded: `${colLetter(ir.startColumn)}${ir.startRow + 1}:${colLetter(ir.endColumn)}${ir.endRow + 1}` };
    }
    throw new Error(tf("tr.unsupportedRangeOp", { action: action }));
  }
  if (name === "range_batch_op") {
    // round 9：把写入预查谓词传进 batchOps（该模块刻意不静态依赖 appHelpers/univer，见其文件头）——
    // clear-range 先查保护，被拒时报保护原因而不是引擎通用拒绝文案
    const out = await runBatchOp(String(args?.action ?? ""), args, {
      api,
      mark,
      writeBlocked: (sheet, rect) => sheetWriteBlocked(sheet, rect ? { row: rect.r1, col: rect.c1, rows: rect.r2 - rect.r1 + 1, cols: rect.c2 - rect.c1 + 1 } : undefined),
    });
    if (out.changed !== false) { mark(); invalidateMeta(); } // 没有改动就不置脏，和回执保持一致
    return out;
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
      if (!src || !tgt) throw new Error(ti("tr.needSourceTarget"));
      const srg = parseA1Range(String(src));
      const trg = parseA1Range(String(tgt));
      if (!srg || !trg) throw new Error(ti("tr.rangeFormatA1C3"));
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
            // 原始样式在 _style 下：边框 bd.{t,r,b,l}.{s,cl}、删除线 st.s、下划线 ul.s（2026-12-03 探针核对的形状）
            const raw = cs._style ?? cs;
            const lineOn = (x: any) => !!(x && (x.s === 1 || x.s === true));
            before.push({
              r: t.bounds.r1 + ri, c: t.bounds.c1 + ci,
              bold: !!cs.bold, italic: !!cs.italic, underline: lineOn(raw.ul), strike: lineOn(raw.st),
              fontSize: cs.fontSize ?? null, color: hex(cs.color), bg: hex(cs.background),
              align: cell.getHorizontalAlignment?.() ?? null, valign: cell.getVerticalAlignment?.() ?? null,
              wrap: !!cs.wrap,
              fontFamily: cs.ff ?? cs.fontFamily ?? cell.getFontFamily?.() ?? null,
              numberFormat: cell.getNumberFormat?.() ?? null,
              // 四边边框样式（none / thin / medium / thick …），按 上右下左 记
              border: (() => { const b = raw.bd ?? {}; const one = (e: any) => (e && e.s && e.s !== 0 ? { s: Number(e.s), cl: e.cl?.rgb ?? null } : null); return { t: one(b.t), r: one(b.r), b: one(b.b), l: one(b.l) }; })(),
            });
          }
        }
      }
      if (typeof st.bold === "boolean") r.setFontWeight?.(st.bold ? "bold" : "normal");
      if (typeof st.italic === "boolean") r.setFontStyle?.(st.italic ? "italic" : "normal");
      // 删除线。setFontLine 只接受 'underline' | 'line-through' | 'none' | null，一次只能有一种线：
      // 下划线和删除线同时要时，后给的那个生效；只给一个时另一个关掉
      if (typeof st.strike === "boolean" || typeof st.underline === "boolean") {
        const wantStrike = typeof st.strike === "boolean" ? st.strike : false;
        const wantUl = typeof st.underline === "boolean" ? st.underline : false;
        r.setFontLine?.(wantStrike ? "line-through" : wantUl ? "underline" : "none");
      }
      if (st.fontFamily) r.setFontFamily?.(String(st.fontFamily));
      if (st.fontSize) r.setFontSize?.(Number(st.fontSize));
      // 数字格式：百分比 / 千分位 / 日期 这类口语 → Excel 格式码；直接给格式码也认
      if (st.numberFormat) r.setNumberFormat?.(normalizeNumberFormat(String(st.numberFormat)));
      // 边框：border=true 四边细线 / false 清除；{all|t|r|b|l: true|false|样式} 逐边；style 给线型，color 给颜色
      if (st.border != null) applyBorder(r, st.border, st.borderStyle, st.borderColor);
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
            cell.setFontLine?.(b.strike ? "line-through" : b.underline ? "underline" : "none");
            if (b.fontSize) cell.setFontSize?.(b.fontSize);
            cell.setFontColor?.(b.color);
            cell.setBackgroundColor?.(b.bg);
            if (b.align === "left" || b.align === "center" || b.align === "right") cell.setHorizontalAlignment?.(b.align);
            if (b.valign === "top" || b.valign === "middle" || b.valign === "bottom") cell.setVerticalAlignment?.(b.valign);
            cell.setWrap?.(!!b.wrap);
            cell.setFontFamily?.(b.fontFamily ?? null);
            cell.setNumberFormat?.(b.numberFormat ?? "");
            restoreBorder(cell, b.border);
          }
          mark();
        };
      }
      mark(); invalidateMeta();
      return { ok: true, action, range: targetA1(t), undoable: !!before };
    } else if (action === "numfmt") {
      const pattern = String(args.numfmt ?? "");
      if (!pattern) throw new Error(ti("tr.needNumfmt"));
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
      // QA 03：合并只保留左上角，其余非空格会被引擎静默丢掉。回执如实列出丢弃清单；
      // 合并是引擎命令，撤销时被丢弃的值一起恢复（Mac 报告确认），如实标 undoable
      const discarded = scanMergeDiscards(t.sheet, t.bounds.r1, t.bounds.c1, rows, cols);
      r.merge?.({ isForceMerge: true });
      const list = discarded.slice(0, 20).map((d) => ({ cell: d.cell, value: d.value }));
      return {
        ok: true, action, range: targetA1(t), sheet: t.sheet.getSheetName?.(), undoable: true,
        ...(list.length ? { discarded: list, discardedTotal: discarded.length } : {}),
      };
    } else if (action === "unmerge") {
      api.executeCommand("sheet.command.remove-worksheet-merge", {
        unitId: wb.getId(), subUnitId: t.sheet.getSheetId(), ranges: [r.getRange()],
      });
    } else {
      throw new Error(tf("tr.unsupportedFormatOp", { action: action }));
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
      // QA 07：hasHeader 显式指定时跳过自动表头判定；排序在引擎内写回，一步可撤销（A9）
      const res = await cmdFxRef.current.sortSelection(args.direction === "desc" ? "desc" : "asc", { hasHeader: args.hasHeader });
      if (res.sorted) { mark(); invalidateMeta(); }
      return {
        sorted: !!res.sorted,
        rows: res.rows,
        headerRow: res.headerRow ?? (res.skippedHeader ? "skipped" : "included"),
        ...(res.sortedRange ? { sortedRange: res.sortedRange } : {}),
        ...(res.keyColumn ? { keyColumn: res.keyColumn } : {}),
        ...(res.sorted ? { undoable: true } : {}),
        ...(res.note ? { note: res.note } : {}),
        ...(res.message ? { message: res.message } : {}),
      };
    }
    if (action === "dedup") {
      if (args.sheet || args.range) {
        const t = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
        const r = t.sheet.getRange(t.bounds.r1, t.bounds.c1, t.bounds.r2 - t.bounds.r1 + 1, t.bounds.c2 - t.bounds.c1 + 1);
        t.sheet.setActiveRange?.(r);
      }
      if (args.remove === true) {
        const sh0 = sheetByName(args.sheet);
        if (!sh0) throw new Error(ti("tr.sheetMissing"));
        const r0 = sh0.getSelection?.()?.getActiveRange?.();
        if (!r0) throw new Error(ti("tr.selectRangeToDedup"));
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
        const delRows = () => {
          for (const i of dupRows.sort((a, b) => b - a)) sh0.deleteRows?.(ir0.startRow + i, 1);
        };
        if (dupRows.length) runUndoGrouped(delRows);
        mark(); invalidateMeta();
        return { removed: dupRows.length, rows: vals0.length, undoable: dupRows.length > 0 };
      }
      const res = runUndoGrouped(markDuplicates);
      if (!res) throw new Error(ti("tr.dedupNeedsRange"));
      mark(); invalidateMeta();
      return res;
    }
    if (action === "date-extract") {
      const mode = args.mode === "ym" ? "ym" : "year";
      const pos = args.position === "end" ? "end" : "right";
      const sh = sheetByName(args.sheet);
      if (!sh) throw new Error(ti("tr.sheetMissing"));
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
        if (!r) throw new Error(ti("tr.needRangeOrColumn"));
        r0 = Number(r.getRow?.() ?? 0); c0 = Number(r.getColumn?.() ?? 0); rows = Math.max(1, Number(r.getHeight?.() ?? 1));
      }
      sh.setActiveRange?.(sh.getRange(r0, c0, rows, 1));
      const res = extractDateColumn(mode, pos);
      // QA 15：失败原因透传给模型——第几行、哪个格、什么值；不再只抛笼统的「可能不是有效日期」
      if (!res.ok) {
        if (res.reason === "rowNotDate") throw new Error(tf("tr.dateRowNotDate", { row: res.row ?? "?", cell: res.cell ?? "?", value: res.value ?? "" }));
        if (res.reason === "mostlyNumbers") throw new Error(tf("tr.dateMostlyNumbers", { plain: res.plain ?? 0, date: res.date ?? 0 }));
        throw new Error(ti("tr.dateExtractFailed"));
      }
      mark(); invalidateMeta();
      return { ok: true, written: res.written, targetCol: res.targetCol, mode, position: pos };
    }
    if (action === "find") {
      const q = String(args.query ?? "").trim();
      if (!q) throw new Error(ti("tr.needQuery"));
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
      if (!res) throw new Error(ti("tr.describeNeedsRange"));
      return { sheet: res.sheetName, columns: res.columns, range: res.range };
    }
    if (action === "text2num") {
      // QA 16（随 05 修）：原来忽略 sheet/range 直接对当前选区跑，回执却看不出作用范围。
      // 照 dedup 的写法先定位选区，回执带上实际作用的表和区域
      let scope: { sheet: string; range: string } | null = null;
      if (args.sheet || args.range) {
        const t2 = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
        const r2 = t2.sheet.getRange(t2.bounds.r1, t2.bounds.c1, t2.bounds.r2 - t2.bounds.r1 + 1, t2.bounds.c2 - t2.bounds.c1 + 1);
        t2.sheet.setActiveRange?.(r2);
        scope = { sheet: t2.sheet.getSheetName?.() ?? "", range: targetA1(t2) };
      }
      const { changed } = runUndoGrouped(() => cmdFxRef.current.textToNumbers());
      if (changed > 0) { mark(); invalidateMeta(); }
      return {
        changed,
        ...(scope ?? {}),
        undoable: changed > 0,
        message: changed > 0 ? tf("tr.convertedN", { n: changed }) : ti("tr.nothingToConvert"),
      };
    }
    if (action === "num2text") {
      // 「字符转文字」（QA 字符转文字 2026-12-15）：把数字格批量转成文本存储（Excel 绿三角语义）。
      // 此前没有专门通道，模型只能 read 后用 write-range 回写字符串，字符串过引擎自动识别又被
      // 转回数字（≥17 位有效数字的浮点长尾串例外留成文本）——「部分格转不成功、成败无规律」的
      // 根因。专门通道直接写 FORCE_STRING，不过自动识别；公式格 / 日期格式格跳过并在回执说明。
      // 选区解析与 text2num 相同
      let scope: { sheet: string; range: string } | null = null;
      if (args.sheet || args.range) {
        const t2 = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
        const r2 = t2.sheet.getRange(t2.bounds.r1, t2.bounds.c1, t2.bounds.r2 - t2.bounds.r1 + 1, t2.bounds.c2 - t2.bounds.c1 + 1);
        t2.sheet.setActiveRange?.(r2);
        scope = { sheet: t2.sheet.getSheetName?.() ?? "", range: targetA1(t2) };
      }
      const res = runUndoGrouped(() => cmdFxRef.current.numbersToText());
      if (res.changed > 0) { mark(); invalidateMeta(); }
      return {
        converted: res.changed,
        ...(res.skippedFormulas ? { skippedFormulas: res.skippedFormulas } : {}),
        ...(res.skippedDates ? { skippedDates: res.skippedDates } : {}),
        ...(scope ?? {}),
        undoable: res.changed > 0,
        message: res.changed > 0 ? tf("tr.numToTextDone", { n: res.changed }) : ti("tr.numToTextNothing"),
      };
    }
    if (action.startsWith("filter-")) {
      const sub = action.slice("filter-".length);
      const sh = sheetByName(args.sheet); if (!sh) throw new Error(ti("tr.sheetMissing"));
      const current = (() => { try { return sh.getFilter?.() ?? null; } catch { return null; } })();
      if (sub === "off") {
        if (!current) return { filter: false, note: ti("tr.noFilterNow") };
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
      if (!current) throw new Error(ti("tr.noFilterYet2"));
      if (sub === "clear") {
        current.removeFilterCriteria?.(); mark();
        return { cleared: true };
      }
      if (sub === "set") {
        const colRef = String(args.column ?? "").trim();
        if (!colRef) throw new Error(ti("tr.needColumn"));
        let meta = getMeta();
        const sid = String(sh.getSheetId?.() ?? "");
        const pick = (m: any) => m?.sheets?.find((x: any) => x.id === sid)
          ?? m?.sheets?.find((x: any) => x.name === sh.getSheetName?.()) ?? null;
        let sm = pick(meta);
        if (!sm?.primary?.columns?.length) { meta = getMeta(true); sm = pick(meta); }
        // 列按名字找时只在筛选范围内找（2026-12-04 修）：一张表两块数据都叫“城市”时，原来静默选第一个，
        // 筛选范围在 D:E 却把条件设到了 B 列——界面上筛选按钮在、数据却一行没筛。范围内有重名就报歧义。
        const rg: any = current.getRange?.();
        const c1 = Number(rg?.getColumn?.());
        const c2 = Number.isInteger(c1) ? c1 + Number(rg.getLastColumn?.()) - c1 : NaN;
        const colsAll: any[] = sm?.primary?.columns ?? [];
        const letterOf = (c: any) => String(c.letter ?? colLetter(Number(c.index))).toUpperCase();
        const isLetter = /^[A-Z]{1,3}$/.test(colRef.toUpperCase());
        const isNum = /^\d+$/.test(colRef);
        const matches = colsAll.filter((c: any) => isLetter ? letterOf(c) === colRef.toUpperCase() : isNum ? false : String(c.name ?? "").trim().toLowerCase() === colRef.trim().toLowerCase());
        const inRange = Number.isInteger(c1) ? matches.filter((c: any) => Number(c.index) >= c1 && Number(c.index) <= c2) : matches;
        let abs: number;
        if (/^[A-Z]{1,3}$/.test(colRef.toUpperCase()) || /^\d+$/.test(colRef)) abs = resolveColumnIndex(sm, colRef);
        else if (!matches.length) throw new Error(tf("tr.noSuchColumn", { col: colRef }));
        else if (!inRange.length) throw new Error(tf("tr.colNotInFilter", { col: colRef, start: Number.isInteger(c1) ? colLetter(c1) : "?" }));
        else if (inRange.length > 1) throw new Error(tf("tr.colAmbiguousInFilter", { n: inRange.length, col: colRef, list: inRange.map((c: any) => letterOf(c)).join(ti("common.listSeparator")) }));
        else abs = Number(inRange[0].index);
        if (Number.isInteger(c1) && (abs < c1 || abs > c2)) throw new Error(tf("tr.colOutsideFilter", { col: colRef, letter: colLetter(abs), from: colLetter(c1), to: colLetter(c2) }));
        // setColumnFilterCriteria 的 colId 是工作表绝对列号（2026-12-04 实测：范围 D1:E5 传 3 生效、传相对偏移 0 无效）。
        // 一度改成相对偏移是错的，已改回。真正的问题是重名列：一张表两块数据都叫“城市”时，原来静默选第一个。
        const colId = abs;
        const values = Array.isArray(args.values) ? args.values.map(String) : [];
        current.setColumnFilterCriteria?.(colId, { colId, filters: { filters: values, blank: !!args.blank } });
        mark();
        await new Promise((res) => setTimeout(res, 150));
        const f2 = (() => { try { return sh.getFilter?.() ?? current; } catch { return current; } })();
        let filteredOut: number | null = null;
        try { filteredOut = f2?.getFilteredOutRows?.().length ?? null; } catch { /* ignore */ }
        return { column: colRef, colId, values, filteredOut };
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
    throw new Error(tf("tr.unsupportedDataOp", { action: action }));
  }
  if (name === "summary_op") {
    if (!Array.isArray(args.rowFields) || !args.rowFields.length) throw new Error(ti("tr.needRowField"));
    if (!Array.isArray(args.values) || !args.values.length) throw new Error(ti("tr.needValueField"));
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
      if (!hit) throw new Error(tf("tr.fieldNotFoundList", { field: text, list: colsSum.filter((c) => c.name).slice(0, 20).map((c) => c.name).join(ti("common.listSeparator")) }));
      const rel = hit.index - baseCol;
      if (rel < 0 || rel >= baseWidth) throw new Error(tf("tr.fieldNotInSelection", { field: text }));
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
  if (name === "pivot_op") {
    // 透视表三件事（PB-5）：执行逻辑调 pivotStore 的 createPivotTable / refreshPivot，
    // pivot-list 的数据来源是 getPivotDefs（会话内创建）+ pivotListFromRaw（导入）。字段解析照 summary_op
    // 的做法用 getMeta() 的列信息（列名 / 字母 / 数字都能认）。
    const action = String(args.action ?? "");
    const unitIdP = String(wb.getId?.() ?? "");
    const docP = docsRef.current.find((d) => d.key === activeKeyRef.current) ?? null;
    const rawP = docP?.pivotRaw ?? docP?.snapshot?.__pivotRaw ?? null;
    if (action === "create") {
      const lang = getLang();
      if (docP?.sparse) throw new Error(ti("pivot.task.sparseBlocked"));
      // 源区域：给了 range 用它；没给用该表（默认活动表）的已用区域
      const tP = resolveTarget({ sheet: args.sheet, range: args.range, useSelection: false, useDataRange: true }, cctx());
      const srcName = String(tP.sheet.getSheetName?.() ?? "");
      const source = { sheet: srcName, ref: `${colLetter(tP.bounds.c1)}${tP.bounds.r1 + 1}:${colLetter(tP.bounds.c2)}${tP.bounds.r2 + 1}` };
      const gridP = readPivotSourceGrid(wb, source, lang).grid;
      if (!Array.isArray(gridP) || gridP.length < 2) throw new Error(ti("pivot.task.needTwoRows"));
      // 字段 → 源区域表头里的字段名（照 summary_op：getMeta 的列信息按列名/字母/数字找，落不到源区域里就报错）
      const metaP = getMeta();
      const smP = metaP?.sheets.find((x) => x.name === srcName) ?? null;
      const colsP = smP?.primary?.columns ?? [];
      const headerAt = (absIdx: number): string => {
        const cell = (gridP[0] as any[])[absIdx - tP.bounds.c1];
        const text = cell === null || cell === undefined ? "" : (cell && typeof cell === "object" && "error" in (cell as any) ? String((cell as any).error) : String(cell));
        if (!text.trim()) throw new Error(tf("pivot.task.blankHeader", { col: colLetter(absIdx) }));
        return text;
      };
      const resolvePivotField = (v: any): string => {
        const text = String(v ?? "").trim();
        if (!text) throw new Error(ti("pivot.task.blankField"));
        const norm = text.replace(/\s+/g, "");
        const hit = colsP.find((c) => c.name && c.name === text)
          ?? colsP.find((c) => c.name && c.name.replace(/\s+/g, "") === norm)
          ?? colsP.find((c) => c.letter && String(c.letter).toUpperCase() === text.toUpperCase());
        if (!hit) throw new Error(tf("tr.fieldNotFoundList", { field: text, list: colsP.filter((c) => c.name).slice(0, 20).map((c) => c.name).join(ti("common.listSeparator")) }));
        const abs = Number(hit.index);
        if (abs < tP.bounds.c1 || abs > tP.bounds.c2) throw new Error(tf("pivot.task.fieldOutsideRange", { field: text, range: source.ref }));
        return headerAt(abs);
      };
      const rowsP = (Array.isArray(args.rows) ? args.rows : []).map(resolvePivotField);
      const colsP2 = (Array.isArray(args.cols) ? args.cols : []).map(resolvePivotField);
      const filtersP = (Array.isArray(args.filters) ? args.filters : []).map(resolvePivotField);
      if (!rowsP.length && !colsP2.length) throw new Error(ti("pivot.task.needRowOrColField"));
      const valuesIn = Array.isArray(args.values) ? args.values : [];
      if (!valuesIn.length) throw new Error(ti("tr.needValueField"));
      if (valuesIn.length > 10) throw new Error(ti("pivot.err.tooManyValues"));
      const valuesP = valuesIn.map((v: any) => {
        const field = resolvePivotField(v && typeof v === "object" ? v.field : v);
        const agg = String((v && typeof v === "object" ? v.agg : "") || "sum");
        return { field, agg, caption: defaultValueCaption(field, agg as any, lang) };
      });
      // 名称：没给按 PivotTable1/2… 顺延；给了但和已有（会话内 + 导入）重名时加后缀——
      // createPivotTable 只对会话内记录去重，导入表的占用在这里避开
      const usedP = new Set<string>(getPivotDefs(unitIdP).map((d) => d.spec?.name ?? ""));
      for (const nm of rawP ? pivotListFromRaw(rawP).map((p) => p.name) : []) if (nm) usedP.add(nm);
      let pivotName = typeof args.name === "string" && args.name.trim() ? args.name.trim() : "";
      if (!pivotName) { for (let i = 1; ; i++) { if (!usedP.has(`PivotTable${i}`)) { pivotName = `PivotTable${i}`; break; } } }
      else if (usedP.has(pivotName)) { const base = pivotName; for (let i = 2; ; i++) { if (!usedP.has(`${base}_${i}`)) { pivotName = `${base}_${i}`; break; } } }
      const specP: PivotSpec = {
        name: pivotName,
        source,
        host: { sheet: "", cell: "A1" },   // createPivotTable 会替换成新表名
        filters: filtersP,
        rows: rowsP,
        cols: colsP2,
        values: valuesP as any,
        layout: "compact",
        rowSubtotals: true,
        rowGrandTotals: true,
        colGrandTotals: true,
      };
      const created = await createPivotTable(specP, gridP, { lang });
      mark(); invalidateMeta();
      return {
        created: created.spec.name,
        sheet: created.sheetName,
        source: `${srcName}!${source.ref}`,
        rows: rowsP, cols: colsP2, filters: filtersP,
        values: created.spec.values.map((v) => ({ field: v.field, agg: v.agg, caption: v.caption })),
        tableRows: created.render.rows,
        tableCols: created.render.cols,
        undoable: true,
        note: ti("pivot.task.createNote"),
      };
    }
    if (action === "list") {
      // 会话内创建的 + 导入的；origin 标出来源，导入的带 recalc（是否支持应用内刷新）。
      // PV2-2（蓝本 R23）：导入表的 recalc 改用转换器判定（12 条），与界面刷新入口同口径——
      // 否则 AI 说「可重算」而界面说只读。
      const sessionP = getPivotDefs(unitIdP).map((d) => ({
        origin: "session",
        name: d.spec?.name ?? "",
        hostSheet: d.spec?.host?.sheet ?? "",
        hostCell: d.spec?.host?.cell ?? "A1",
        sourceSheet: d.spec?.source?.sheet ?? "",
        sourceRef: d.spec?.source?.ref ?? "",
        filters: d.spec?.filters ?? [],
        cols: d.spec?.cols ?? [],
        rows: d.spec?.rows ?? [],
        values: (d.spec?.values ?? []).map((v) => ({ field: v.field, agg: v.agg, caption: v.caption })),
        recalc: { supported: true, reasons: [] },
      }));
      // PV2-4（蓝本 §7.4）：导入表改档后「过户」成会话表——已在会话 defs 里的名字不再按导入表列出，
      // 避免同一张表出现两行（会话行是改档后的新结构，导入行还是改档前的旧结构）。
      const sessionNamesP = new Set(sessionP.map((s) => s.name).filter(Boolean));
      const parsedImportedP = rawP ? parsePivotsFromRaw(rawP).filter((p) => !sessionNamesP.has(p.name)) : [];
      const importedP = buildPivotList(parsedImportedP).map((item, i) => {
        const judge = judgeImportedRefreshable(parsedImportedP[i]);
        return {
          origin: "imported" as const,
          ...item,
          recalc: {
            supported: judge.refreshable,
            reasons: judge.issues.map((iss) => ({
              kind: iss.kind,
              ...(iss.field !== undefined ? { field: iss.field } : {}),
              ...(iss.detail !== undefined ? { detail: iss.detail } : {}),
            })),
          },
        };
      });
      const items = [...sessionP, ...importedP];
      return { count: items.length, pivots: items, ...(items.length ? {} : { note: ti("pivot.list.empty") }) };
    }
    if (action === "refresh") {
      const importedNamesP = rawP ? pivotListFromRaw(rawP).map((p) => p.name).filter(Boolean) : [];
      const res = await refreshPivot({
        name: args.name != null && String(args.name).trim() ? String(args.name).trim() : undefined,
        unitId: unitIdP,
        importedNames: importedNamesP,
        importedRaw: rawP,
      });
      if (res.refreshed.length > 0) { mark(); invalidateMeta(); }
      return { ...res, undoable: res.refreshed.length > 0 };
    }
    if (action === "fields") {
      // ⑤2（2026-12-18）：task(pivot-fields)——改既有会话透视表的行/列/值/筛选区（意图级任务，
      // 宿主组装透视操作；助手不直接写公式拼透视）。只换给明的区，没给的区沿用原 spec；
      // 走 applyPivotRespec 同一管线（与②动态刷新/③实时面板/④画布操作共用，一个撤销批次）。
      const langF = getLang();
      const nameF = String(args.name ?? "").trim();
      if (!nameF) throw new Error(ti("pivot.task.needName"));
      if (docP?.sparse) throw new Error(ti("pivot.task.sparseBlocked"));
      const defF = getPivotDefs(unitIdP).find((d) => d.spec?.name === nameF);
      if (!defF) throw new Error(tf("pivot.refresh.notFound", { name: nameF }));
      const next: PivotSpec = { ...defF.spec, filters: [...defF.spec.filters], rows: [...defF.spec.rows], cols: [...defF.spec.cols], values: defF.spec.values.map((v) => ({ ...v })) };
      const gridF = readPivotSourceGrid(wb, next.source, langF).grid;
      const headersF = pivotFieldNames(gridF);
      const resolveF = (v: unknown): string => {
        const text = String(v ?? "").trim();
        if (!text) throw new Error(ti("pivot.task.blankField"));
        const norm = text.replace(/\s+/g, "").toLowerCase();
        const hit = headersF.find((h) => h === text) ?? headersF.find((h) => h.replace(/\s+/g, "").toLowerCase() === norm);
        if (!hit) throw new Error(tf("tr.fieldNotFoundList", { field: text, list: headersF.slice(0, 20).join(ti("common.listSeparator")) }));
        return hit;
      };
      if (Array.isArray(args.rows)) next.rows = args.rows.map(resolveF);
      if (Array.isArray(args.cols)) next.cols = args.cols.map(resolveF);
      if (Array.isArray(args.filters)) {
        next.filters = args.filters.map(resolveF);
        // 换筛选区：不在新筛选区的旧页字段选中作废
        const selsF = { ...(next.filterSelections ?? {}) };
        for (const f of Object.keys(selsF)) if (!next.filters.includes(f)) delete selsF[f];
        if (Object.keys(selsF).length) next.filterSelections = selsF;
        else delete next.filterSelections;
      }
      if (Array.isArray(args.values)) {
        if (!args.values.length) throw new Error(ti("tr.needValueField"));
        if (args.values.length > 10) throw new Error(ti("pivot.err.tooManyValues"));
        next.values = args.values.map((v: unknown) => {
          const obj = v && typeof v === "object" ? (v as Record<string, unknown>) : { field: v };
          const field = resolveF(obj.field);
          const agg = String(obj.agg || "sum");
          return { field, agg, caption: defaultValueCaption(field, agg as never, langF) } as { field: string; agg: never; caption: string };
        });
      }
      if (args.pageSelections && typeof args.pageSelections === "object" && !Array.isArray(args.pageSelections)) {
        const selsP = { ...(next.filterSelections ?? {}) };
        for (const [k, v] of Object.entries(args.pageSelections as Record<string, unknown>)) {
          const field = resolveF(k);
          if (v === null) delete selsP[field];
          else selsP[field] = v as never;
        }
        if (Object.keys(selsP).length) next.filterSelections = selsP;
        else delete next.filterSelections;
      }
      // ④：sorts/fieldFilters 引用的字段退出轴时随之失效（与面板改档同口径）
      const axisF = new Set([...next.rows, ...next.cols]);
      const sortsF = (next.sorts ?? []).filter((s) => axisF.has(s.field));
      if (sortsF.length) next.sorts = sortsF;
      else delete next.sorts;
      const ffF = Object.fromEntries(Object.entries(next.fieldFilters ?? {}).filter(([f, sel]) => axisF.has(f) && Array.isArray(sel) && sel.length > 0));
      if (Object.keys(ffF).length) next.fieldFilters = ffF as Record<string, string[]>;
      else delete next.fieldFilters;
      const rF = await applyPivotRespec({ unitId: unitIdP, name: nameF, nextSpec: next, lang: langF });
      if (!rF.ok) throw new Error(rF.reason ?? ti("pivot.modal.errSpec"));
      mark(); invalidateMeta();
      return {
        name: nameF,
        sheet: rF.sheet,
        tableRows: rF.rows,
        tableCols: rF.cols,
        filterFields: next.filters,
        rowFields: next.rows,
        colFields: next.cols,
        values: next.values.map((v) => ({ field: v.field, agg: v.agg, caption: v.caption })),
        undoable: true,
      };
    }
    if (action === "data") {
      // ⑤2：task(pivot-data)——按标签取透视结果（GETPIVOTDATA 同源语义；读的是按当前源重算后的值，
      // 与②动态刷新一致）。dataField 用值字段标题或源字段名；rowItems/colItems 沿行/列字段顺序给
      // 标签，缺省（不给）= 总计。字段面板、画布排序筛选改档后的结构在这里即时生效。
      const langD = getLang();
      const nameD = String(args.name ?? "").trim();
      if (!nameD) throw new Error(ti("pivot.task.needName"));
      const defD = getPivotDefs(unitIdP).find((d) => d.spec?.name === nameD);
      if (!defD) throw new Error(tf("pivot.refresh.notFound", { name: nameD }));
      const specD = defD.spec;
      const gridD: PivotGrid = readPivotSourceGrid(wb, specD.source, langD).grid;
      const computedD: PivotComputeResult = renderPivotFromGrid(specD, gridD, { lang: langD }).computed;
      const dataFieldD = String(args.dataField ?? args.field ?? "").trim();
      let valueIndexD = 0;
      if (dataFieldD) {
        valueIndexD = specD.values.findIndex((v) => v.field === dataFieldD || v.caption === dataFieldD);
        if (valueIndexD < 0) {
          throw new Error(tf("pivot.task.dataFieldNotFound", { field: dataFieldD, list: specD.values.map((v) => v.caption).join(ti("common.listSeparator")) }));
        }
      }
      const rowItems = Array.isArray(args.rowItems) ? args.rowItems.map((s: unknown) => String(s).trim()).filter(Boolean) : [];
      const colItems = Array.isArray(args.colItems) ? args.colItems.map((s: unknown) => String(s).trim()).filter(Boolean) : [];
      const rowMatch = (path: string[]): boolean => {
        if (rowItems.length === 0) return path.length === 0;
        if (path.length !== rowItems.length) return false;
        return rowItems.every((it: string, i: number) => path[i] === it || pivotLabelMatchesItem(path[i], it));
      };
      const colMatch = (labels: string[]): boolean => {
        if (colItems.length === 0) return labels.length === 0;
        if (labels.length !== colItems.length) return false;
        return colItems.every((it: string, i: number) => labels[i] === it || pivotLabelMatchesItem(labels[i], it));
      };
      const colIdxD = computedD.columns.findIndex((c) => c.valueIndex === valueIndexD && colMatch(c.colLabels));
      if (colIdxD < 0) throw new Error(tf("pivot.task.colItemNotFound", { items: colItems.join("/") || "总计", list: computedD.columns.map((c) => c.colLabels.join("/")).filter(Boolean).slice(0, 20).join(ti("common.listSeparator")) }));
      let rowD: { path: string[]; values: (string | number | boolean | null)[]; kind: string } | null = null;
      if (rowItems.length === 0) {
        rowD = { path: [], values: computedD.grandTotal.values, kind: "grandTotal" };
      } else {
        const hit = computedD.rows.find((r) => (r.kind === "leaf" || r.kind === "subtotal") && rowMatch(r.path));
        if (!hit) throw new Error(tf("pivot.task.rowItemNotFound", { items: rowItems.join("/"), list: computedD.rows.filter((r) => r.kind === "leaf").map((r) => r.path.join("/")).slice(0, 20).join(ti("common.listSeparator")) }));
        rowD = { path: hit.path, values: hit.values, kind: hit.kind };
      }
      const value = rowD.values[colIdxD] ?? null;
      return {
        name: nameD,
        dataField: specD.values[valueIndexD]?.caption ?? "",
        rowPath: rowD.path,
        colLabels: computedD.columns[colIdxD]?.colLabels ?? [],
        value,
        text: value === null ? "" : String(value),
      };
    }
    throw new Error(tf("pivot.task.unknownAction", { action }));
  }
  if (name === "view_op") {
    const action = String(args.action ?? "");
    const sh = sheetByName(args.sheet);
    if (action === "freeze") {
      if (!sh) throw new Error(ti("tr.sheetMissing"));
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
      if (!sh) throw new Error(ti("tr.sheetMissing"));
      // round 13（polish e2e #1x）：受保护表的行高列宽此前会弹引擎保护模态、静默吞掉改动、回执谎报
      // 成功（after 停留原值）——先如实拒，模态不再出现
      if (sheetWriteBlocked(sh, { row: 0, col: 0, rows: 1, cols: 1 })) {
        throw new Error(tf("tr.sheetProtectedWriteBlocked", { sheet: sh.getSheetName?.() ?? "" }));
      }
      const rangeText = String(args.range ?? "").trim();
      // 改行高还是改列宽：明说了按明说的，没说按 range 的写法判断（17:17 是行、A:AN 是列）。
      // 不再“没说就按列”：那会把整行写法 17:17 当成 A17:C17，结果改了列宽还回“成功”
      const target = inferResizeTarget(rangeText, args.target);
      if (!target) {
        const got = rangeText.toLowerCase() === "all" ? "range=all"
          : rangeText ? `range=${rangeText}`
          : (args.index !== undefined && args.index !== null && args.index !== "" ? `index=${args.index}` : ti("tr.noRangeNoIndex"));
        throw new Error(tf("tr.resizeUnknownTarget", { got, target: args.target !== undefined ? tf("tr.resizeTargetGiven", { target: args.target }) : ti("tr.resizeNoTarget") }));
      }
      let from: number | null = null;
      let to: number | null = null;
      const span = target === "row" ? parseRowSpan(rangeText) : parseColSpan(rangeText);
      if (span) [from, to] = span;
      else if (rangeText && rangeText.toLowerCase() !== "all") {
        const a1 = parseA1Range(rangeText);
        if (a1) {
          if (target === "row") { from = a1.row; to = a1.row + a1.rows - 1; }
          else { from = a1.col; to = a1.col + a1.cols - 1; }
        }
      }
      const hasIndex = args.index !== undefined && args.index !== null && args.index !== "" && Number.isFinite(Number(args.index));
      if (from === null && hasIndex) from = to = Math.max(0, Math.round(Number(args.index)));
      if (rangeText.toLowerCase() === "all") {
        from = 0;
        to = target === "col" ? Math.max(0, Number(sh.getMaxColumns?.() ?? 26) - 1) : Math.max(0, Number(sh.getMaxRows?.() ?? 1000) - 1);
      }
      if (from === null || to === null) throw new Error(tf("tr.badRangeResize", { range: rangeText }));
      const count = to - from + 1;
      if (count > 2000) throw new Error(ti("tr.rangeTooLarge"));
      let size = Number(args.size ?? 0);
      const t0 = performance.now();
      // 执行后各行的行高 / 各列的列宽（最多列前 12 个），回给模型当事实
      const sample = () => {
        const out: Record<string, number> = {};
        for (let i = from!; i <= Math.min(to!, from! + 11); i++) out[String(i + 1)] = Number(target === "row" ? sh.getRowHeight?.(i) : sh.getColumnWidth?.(i)) || 0;
        return out;
      };
      if (args.auto) {
        if (target === "row") {
          // 引擎的自适应行高：按每个格子的实际内容和列宽算，对整行生效
          // （以前是按第一列的字数粗估，长文本在第二列就估不到）
          const usedEnd = (() => { try { return Number(sh.getDataRange?.()?.getRange?.()?.endColumn ?? 0); } catch { return 0; } })();
          const endColumn = Math.max(usedEnd, Number(sh.getMaxColumns?.() ?? 100) - 1, 25);
          (getAPI() as any).executeCommand("sheet.command.set-row-is-auto-height", {
            unitId: wb.getId(), subUnitId: sh.getSheetId(),
            ranges: [{ startRow: from, endRow: to, startColumn: 0, endColumn }],
          });
        } else {
          // 列宽自适应：实际量文字宽度（汉字约比数字宽一倍，按字数 ×8 估不准）；只加宽不收窄，开了自动换行的格子不算
          const lastRow = Math.min(Number(sh.getLastRow?.() ?? 30), 300);
          for (let c = from; c <= to; c++) {
            let maxW = 0;
            const cur = Number(sh.getColumnWidth?.(c)) || 0;
            for (let r = 0; r <= lastRow; r++) {
              const text = String(sh.getRange(r, c, 1, 1).getDisplayValue?.() ?? "");
              if (!text.trim()) continue;
              const w = measureText(text, 11, false);
              if (w <= cur - 4) continue;
              let wrap = false;
              try { wrap = !!sh.getRange(r, c, 1, 1).getWrap?.(); } catch { /* 查不到当没换行 */ }
              if (!wrap) maxW = Math.max(maxW, w);
            }
            if (maxW) sh.setColumnWidth?.(c, Math.min(400, Math.max(cur, Math.ceil(maxW + 16))));
          }
        }
        mark();
        return { target, from, to, count, auto: true, after: sample(), ms: Math.round(performance.now() - t0) };
      }
      if (!Number.isFinite(size) || size <= 0) throw new Error(ti("tr.needSizeOrAuto"));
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
      const result: Record<string, any> = { target, from, to, count, size, after: sample(), ms: Math.round(performance.now() - t0) };
      if (target === "row") result.note = ti("tr.rowHeightFixedNote");
      return result;
    }
    if (action === "zoom") {
      const ratio = Math.max(0.4, Math.min(2.5, Number(args.ratio ?? 1)));
      try { (sh as any).zoom?.(ratio); } catch { /* ignore */ }
      const got = (() => { try { return (sh as any).getZoom?.() ?? ratio; } catch { return ratio; } })();
      mark();
      return { zoom: got };
    }
    if (action === "theme") {
      // 2026-12-24：主题枚举扩到全部 6 个（与设置页/外观工具一致）
      const allowed = ["light", "dark", "spring", "summer", "autumn", "winter"] as const;
      const t = String(args.theme ?? "").toLowerCase();
      const theme = (allowed as readonly string[]).includes(t) ? t : "light";
      updateUiPrefs({ theme: theme as UiPrefs["theme"] });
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
    throw new Error(tf("tr.unsupportedViewOp", { action: action }));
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
    throw new Error(tf("tr.unsupportedFileOp", { action: action }));
  }
  if (name === "capture_page") {
    const iframe = document.querySelector(".page-overlay iframe") as HTMLIFrameElement | null;
    if (!iframe?.contentWindow) throw new Error(ti("tr.noPageOpen"));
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
      im.onerror = () => reject(new Error(ti("tr.pageShotDecodeFailed")));
      im.src = raw;
    });
    const list = pagesRef.current[activeKey] ?? [];
    const page = activePageId ? list.find((p) => p.id === activePageId) : null;
    return { image, pageTitle: page?.title ?? null };
  }
  if (name === "read_page_image") {
    const list = pagesRef.current[activeKey] ?? [];
    const page = activePageId ? list.find((p) => p.id === activePageId) : null;
    if (!page) throw new Error(ti("tr.noPageOpenFirst"));
    const m = page.html.match(/<img[^>]+src="(data:image\/[^"]+)"/i);
    if (!m) throw new Error(ti("tr.noImageOnPage"));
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
      im.onerror = () => reject(new Error(ti("tr.imageDecodeFailed")));
      im.src = src;
    });
    return { image, pageTitle: page.title, purpose: String(args.purpose ?? "").slice(0, 200) };
  }
  if (name === "layout_check") {
    // 版面自检（只读）：range 省略看已用区域；整行 / 整列写法已被入口展开成 A1 区域
    const shLc = sheetByName(args.sheet);
    if (!shLc) throw new Error(ti("tr.sheetMissing"));
    const a1 = args.range ? parseA1Range(String(args.range)) : null;
    if (args.range && !a1) throw new Error(tf("tr.badRangeForms", { range: args.range }));
    return runLayoutCheck(shLc, a1 ? { row: a1.row, col: a1.col, rows: a1.rows, cols: a1.cols } : null);
  }
  if (name === "screenshot") {
    const wantId = String(args.id ?? "").trim();
    const target = wantId ? "chart" : String(args.target ?? "viewport");   // 给了 id 就只看这张图
    const container = document.getElementById("univer-container");
    if (!container) throw new Error(ti("tr.nothingToCapture"));
    if (wantId && !document.querySelector(`.chart-box[data-chart-id="${wantId.replace(/"/g, "")}"]`)) {
      throw new Error(tf("tr.noChartOnPage", { wantId: wantId }));
    }
    const visible = (r: DOMRect) => r.width > 2 && r.height > 2;
    // Univer 把网格、文字、选区分层画在多张透明画布上；必须按叠放顺序合成到白底，
    // 只取面积最大的一张再直接导出 JPEG 会得到一张几乎全黑的图（透明变黑）。
    const layersOf = (root: ParentNode) => Array.from(root.querySelectorAll("canvas"))
      .map((cv) => ({ cv: cv as HTMLCanvasElement, r: cv.getBoundingClientRect() }))
      .filter((x) => visible(x.r));
    const chartBoxes = () => Array.from(document.querySelectorAll(".chart-layer .chart-box"))
      .filter((el) => visible(el.getBoundingClientRect()))
      .filter((el) => !wantId || (el as HTMLElement).dataset.chartId === wantId) as HTMLElement[];
    const compose = (region: { left: number; top: number; width: number; height: number }, boxes: HTMLElement[]) => {
      const scale = Math.max(0.5, Math.min(2, window.devicePixelRatio || 1, 1280 / Math.max(1, region.width)));
      const w = Math.max(1, Math.round(region.width * scale));
      const h = Math.max(1, Math.round(region.height * scale));
      const off = document.createElement("canvas");
      off.width = w; off.height = h;
      const g = off.getContext("2d");
      if (!g) throw new Error(ti("tr.noCanvas"));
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
        if (wantId) throw new Error(tf("tr.chartZeroSize", { wantId: wantId }));
        actual = "viewport";
        // 回退到视口时提醒一句：视口截图里没有图，不等于图不存在（它可能在别的表上、或落在屏幕范围外）
        note = ti("tr.noVisibleChartNote");
      }
    }
    // 截图区域要在缩放之后算：图的大小和位置跟着比例变（先算区域再缩放，截到的还是缩放前的那一块）
    const regionOf = (chartBoxesNow: HTMLElement[]) => {
      if (actual !== "chart") {
        const cr = container.getBoundingClientRect();
        return { left: cr.left, top: cr.top, width: Math.max(1, cr.width), height: Math.max(1, cr.height) };
      }
      const rects = chartBoxesNow.map((b) => b.getBoundingClientRect());
      const left = Math.min(...rects.map((r) => r.left)) - 12;
      const top = Math.min(...rects.map((r) => r.top)) - 12;
      const right = Math.max(...rects.map((r) => r.right)) + 12;
      const bottom = Math.max(...rects.map((r) => r.bottom)) + 12;
      // 图表框 + 它下方的表格区域（图表在画布上单独一层，只截图表会丢掉上下文）
      return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
    };
    // 缩放：zoom 可以是比例（0.4–2.5，放大看细节、缩小看布局，由模型判断），或 "fit"（刚好装下已用区域）。
    // 只影响这一次截图：截完恢复用户原来的缩放和滚动位置，不动用户的视图
    const zoom = await withScreenshotZoom(args.zoom);
    try {
      const shotBoxes = chartBoxes();
      if (actual === "chart" && !shotBoxes.length) actual = "viewport";   // 缩放后图框不可见：退回视口，别算出一个空区域
      if (actual === "chart") note = note || ti("tr.chartCapturedNote");
      const region = regionOf(shotBoxes);
      const off = compose(region, shotBoxes);
      const image = off.toDataURL("image/jpeg", 0.72);
      return { image, width: off.width, height: off.height, target: actual, ...(note ? { note } : {}), ...(zoom.info ? { zoom: zoom.info } : {}), purpose: String(args.purpose ?? "").slice(0, 200) };
    } finally {
      await zoom.restore();
    }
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
      if (!formula.startsWith("=")) throw new Error(ti("tr.formulaNeedsEquals"));
      const sh = sheetByName(args.sheet); if (!sh) throw new Error(ti("tr.sheetMissing"));
      const unitId = String(wb.getId?.() ?? "");
      const sheetId = String(sh.getSheetId?.() ?? "");
      const used = (() => { try { return sh.getDataRange?.()?.getRange?.() ?? null; } catch { return null; } })();
      // 临时位置放在已用区域右下方；不能落在公式可能引用的整列/整行里（原来的 A 列数据下方会被 A:A 引用到自己）
      const maxRow = Math.max(0, Number(sh.getMaxRows?.() ?? 0) - 1);
      const maxCol = Math.max(0, Number(sh.getMaxColumns?.() ?? 0) - 1);
      const row = Math.min(maxRow, Math.max(0, Number(used?.endRow ?? 0) + 5));
      const col = Math.min(maxCol, Math.max(0, Number(used?.endColumn ?? 0) + 5));
      // 兜底求值（2026-12-24 可选修 1 改版）：优先用**隐藏 scratch 表**上的临时格——不再落在用户表的
      // 已用区域右下（消除"数据贴着表底被覆盖"的边角），也不再依赖 20×60ms 轮询之外的清理风险；
      // scratch 表建不出来时才退回旧的临时格路径（旧行为原样保留，链路不会断）。
      const legacyTempCellEval = async () => {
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
          if (!wasDirty) { dirtyRef.current = false; setDirty(false); setStatus(ti("app.status.ready")); }
        }
      };
      const scratchEval = async () => {
        try {
          const wasDirty = dirtyRef.current;
          try {
            return await runUndoGroupedAsync(async () => {
              let cell: any = null;
              let scratch: any = null;
              let created = false;
              try {
                const SCRATCH = "__sheetpi_calc";
                scratch = (wb.getSheets?.() ?? []).find((x: any) => x.getName?.() === SCRATCH);
                if (!scratch) {
                  scratch = wb.insertSheet?.(SCRATCH);
                  if (!scratch) throw new Error("scratch sheet 创建失败");
                  created = true;
                  // 建完立刻隐藏（与 rows-cols 隐藏同一 command id）：标签里不可见
                  try {
                    await (getAPI() as any).executeCommand?.("sheet.command.set-worksheet-hidden", {
                      unitId, subUnitId: String(scratch.getSheetId?.()), hidden: 1,
                    });
                  } catch { /* 隐藏失败不影响求值 */ }
                }
                cell = scratch.getRange(0, 0, 1, 1);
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
                return { formula, cell: null, value, display };
              } finally {
                // 读完清掉公式；本次新建的 scratch 表用完即删（I4：不再驻留工作簿/保存文件）
                try { cell?.setValues?.([[null]]); } catch { /* ignore */ }
                if (created) {
                  try {
                    await (getAPI() as any).executeCommand?.("sheet.command.remove-worksheet", {
                      unitId, subUnitId: String(scratch?.getSheetId?.()),
                    });
                  } catch { /* 删除失败时至少它仍是隐藏表 */ }
                }
              }
            });
          } finally {
            if (!wasDirty) { dirtyRef.current = false; setDirty(false); setStatus(ti("app.status.ready")); }
          }
        } catch {
          // scratch 不可用（创建失败等）：退回旧临时格路径
          return legacyTempCellEval();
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
      if (!formula.startsWith("=")) throw new Error(ti("tr.formulaNeedsEquals"));
      const t = resolveTarget({ sheet: args.sheet, range: args.range }, cctx());
      const rows = t.bounds.r2 - t.bounds.r1 + 1;
      const cols = t.bounds.c2 - t.bounds.c1 + 1;
      // 往多格区域写同一条公式时按位置逐格平移相对引用（与 Excel 拖拽填充一致）
      const vals = Array.isArray(args.values) && args.values.length
        ? args.values
        : Array.from({ length: rows }, (_, ri) =>
            Array.from({ length: cols }, (_, ci) => shiftFormula(formula, ri, ci)));
      // round 8：同 write——被拒时如实报错，而不是静默 no-op 后谎报 written
      if (sheetWriteBlocked(t.sheet, { row: t.bounds.r1, col: t.bounds.c1, rows, cols })) {
        throw new Error(tf("tr.sheetProtectedWriteBlocked", { sheet: t.sheet.getSheetName?.() ?? "" }));
      }
      t.sheet.getRange(t.bounds.r1, t.bounds.c1, rows, cols).setFormulas?.(vals);
      mark(); invalidateMeta();
      // 可选修 2（2026-12-24 计算批次本意，e2e #8 修正错位）：写完立即用引擎离格求值左上角公式，
      // 让模型当场看到引擎算出的值（失败如实缺失，不阻塞回执）
      let engineEval: { formula: string; value: any } | null = null;
      try {
        const unitId = String(wb.getId?.() ?? "");
        const sheetId = String(t.sheet.getSheetId?.() ?? "");
        const engine = (getAPI() as any).getFormula?.();
        // 引擎不可用时不挂 engineEval 字段（value:null 与真实求值 null 无法区分——缺失即"不可用"）
        if (engine?.executeFormulas) {
          const res = await engine.executeFormulas({ [unitId]: { [sheetId]: { [t.bounds.r1]: { [t.bounds.c1]: [vals[0]?.[0] ?? formula] } } } }, 15000);
          const item = res?.[unitId]?.[sheetId]?.[t.bounds.r1]?.[t.bounds.c1]?.[0];
          engineEval = { formula: vals[0]?.[0] ?? formula, value: item ? (item.value ?? null) : null };
        }
      } catch { /* 引擎求值不可用就不带字段，如实缺失 */ }
      return { written: rows * cols, formula, range: targetA1(t), ...(engineEval ? { engineEval } : {}) };
    }
    throw new Error(tf("tr.unsupportedFormulaOp", { action: action }));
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
        ? ti("tr.fieldsHintOk")
        : ti("tr.fieldsHintNone"),
    };
  }
  if (name === "describe_sheet") {
    const meta = getMeta();
    const wanted = String(args.sheet ?? "").trim();
    const sm = wanted
      ? (resolveSheet(meta, wanted).value ?? null)
      : (meta?.sheets.find((x) => x.id === meta?.activeSheetId) ?? null);
    if (!sm) throw new Error(wanted ? tf("tr.sheetNotFoundWanted", { name: wanted }) : ti("tr.noActiveSheet"));
    const allCols = sm.primary?.columns ?? [];
    const offset = Number.isFinite(Number(args.columnOffset))
      ? Math.max(0, Math.min(allCols.length, Math.floor(Number(args.columnOffset))))
      : 0;
    const limit = Number.isFinite(Number(args.columnLimit))
      ? Math.max(1, Math.min(META_MAX_COLS, Math.floor(Number(args.columnLimit))))
      : 100;
    const page = allCols.slice(offset, offset + limit);
    return {
      sheet: sm.name,
      rows: sm.rows,
      cols: sm.cols,
      range: sm.primary?.range ?? null,
      headerRow: sm.primary?.headerRow ?? null,
      totalColumns: allCols.length,
      columnOffset: offset,
      columnLimit: limit,
      hasMoreColumns: offset + page.length < allCols.length,
      columns: page.map((c) => ({ letter: c.letter, name: c.name, type: c.type, samples: c.samples.slice(0, 2) })),
    };
  }
  if (name === "select_range") {
    const sh = sheetByName(args.sheet); if (!sh) throw new Error(ti("tr.sheetMissing"));
    const r = sh.getRange(Number(args.startRow ?? 0), Number(args.startCol ?? 0), Math.max(1, Number(args.rows ?? 1)), Math.max(1, Number(args.cols ?? 1)));
    sh.setActiveRange(r);
    return { selected: { row: r.getRow?.(), col: r.getColumn?.(), rows: r.getHeight?.(), cols: r.getWidth?.() } };
  }
  if (name === "read_range") {
    const sh = sheetByName(args.sheet); if (!sh) throw new Error(ti("tr.sheetMissing"));
    let startRow = Math.max(0, Number(args.startRow ?? 0));
    let startCol = Math.max(0, Number(args.startCol ?? 0));
    let rows = Math.max(1, Math.min(5000, Number(args.rows ?? 1)));
    let cols = Math.max(1, Math.min(500, Number(args.cols ?? 1)));
    // range（A1 写法）直接给出要读的区域；整行 / 整列写法在入口已被展开到已用区域内
    const a1 = args.range ? parseA1Range(String(args.range)) : null;
    if (args.range) {
      if (!a1) throw new Error(tf("tr.badRangeA1", { range: args.range }));
      startRow = a1.row; startCol = a1.col; rows = a1.rows; cols = a1.cols;
      if (rows * cols > READ_CELLS_CAP) throw new Error(tf("tr.readTooManyCells", { range: args.range, n: rows * cols }));
    } else if (rows * cols > READ_CELLS_CAP) {
      // 数值路径同样设上限（原来只有 A1 路径有检查）：单次读取的引擎开销和结果大小都要有界
      throw new Error(tf("tr.readTooManyCells", { range: `${colLetter(startCol)}${startRow + 1}`, n: rows * cols }));
    }
    // 设置里“允许读取整表”默认关闭：关闭时只允许读当前选区，请求越界直接报错，不移动选区也不截回
    if (!aiPrefs.allowWholeSheet) {
      const sel = sh.getSelection?.()?.getActiveRangeList?.()?.getRanges?.() ?? [];
      const ir = (sel.length ? sel[0] : sh.getSelection?.()?.getActiveRange?.())?.getRange?.();
      const box = ir ? {
        startRow: Number(ir.startRow), startCol: Number(ir.startColumn),
        endRow: Number(ir.endRow), endColumn: Number(ir.endColumn),
      } : null;
      const inside = rectWithinSelection(box, {
        startRow, startCol, endRow: startRow + rows - 1, endColumn: startCol + cols - 1,
      });
      if (inside !== true) {
        // 这条当初双语抽取漏掉了（守卫基线重建后查语言包时发现）：补进语言包，中文逐字不变
        if (!box) throw new Error(ti("tr.selectionOnlyNoBox"));
        throw new Error(tf("tr.wholeSheetOffError", { range: `${colLetter(box.startCol)}${box.startRow + 1}:${colLetter(box.endColumn)}${box.endRow + 1}` }));
      }
    }
    const rng = sh.getRange(startRow, startCol, rows, cols);
    const blocks = readRangeBlocks(rng);
    // QA 19：可见性 = 筛选隐藏 ∪ 手动隐藏/分组折叠（hd===1）。默认不剔除行（矩阵和请求区域一一
    // 对应，防「读 A1:A10 改第 3 行」在筛掉两行后写错行），只把隐藏行号标注出来
    const filterAbs = filterHiddenRows(sh);
    const manualAbs = manualHiddenRows(sh);
    const hiddenAbs = new Set<number>();
    let filterCount = 0;
    let manualCount = 0;
    const keepRows: number[] = [];
    for (let r = 0; r < rows; r++) {
      const abs = startRow + r;
      const byFilter = filterAbs.has(abs);
      const byManual = !byFilter && manualAbs.has(abs);
      if (byFilter || byManual) {
        hiddenAbs.add(r);
        if (byFilter) filterCount++;
        else manualCount++;
      }
      if (args.visibleOnly !== true || !(byFilter || byManual)) keepRows.push(r);
    }
    const rangeA1 = `${colLetter(startCol)}${startRow + 1}:${colLetter(startCol + cols - 1)}${startRow + rows}`;
    // 大区域按预算返回（QA 2026-12-15）：结果写回模型历史前有 8000 字符截断，超限会变成
    // 半截 JSON 预览——助手拿不到数据也不知道怎么续读。这里自己按 READ_RESULT_BUDGET 截：
    // 永远返回完整 JSON，截断时带 totalRows/shownRows/nextStartRow/nextRange，助手按 nextRange 续读
    const buildResult = (n: number) => {
      const kept = keepRows.slice(0, n);
      const vals = sliceRows(blocks.raws, kept);
      const disp = sliceRows(blocks.displays, kept);
      const fs = sliceRows(blocks.formulas, kept);
      const keptHidden = kept.filter((r) => hiddenAbs.has(r));
      // display / formulas 按需返回（17/18）：完全相同时不带，省 token
      const needDisplay = disp.some((row, ri) => row.some((d, ci) => !displayEqualsRaw(vals[ri][ci], d)));
      const hasFormula = fs.some((row) => row.some((f) => f !== null));
      const out: any = {
        values: vals,
        ...(needDisplay ? { display: disp } : {}),
        ...(hasFormula ? { formulas: fs } : {}),
        hiddenRows: keptHidden,
        sheet: sh.getSheetName?.(),
        range: rangeA1,
      };
      if (args.visibleOnly === true) out.rowNumbers = kept.map((r) => startRow + r + 1);
      if (n < keepRows.length) {
        const nextRow = startRow + keepRows[n]; // 下一个未返回行的绝对 0 基行号
        out.truncated = true;
        out.totalRows = keepRows.length;
        out.shownRows = n;
        out.nextStartRow = nextRow;
        out.nextRange = `${colLetter(startCol)}${nextRow + 1}:${colLetter(startCol + cols - 1)}${startRow + rows}`;
      }
      return out;
    };
    const packed = packResultWithinBudget(buildResult, keepRows.length);
    const out = packed.result as any;
    // note（原有隐藏行说明 + 新增截断续读指引）：只在实际有内容要说明时才带
    const noteParts: string[] = [];
    if (filterCount) noteParts.push(tf("tr.readFilterHidden", { n: filterCount }));
    if (manualCount) noteParts.push(tf("tr.readManualHidden", { n: manualCount }));
    if (packed.truncated) noteParts.push(tf("tr.readTruncated", { total: keepRows.length, shown: packed.shown, next: out.nextRange }));
    if (noteParts.length) out.note = noteParts.join(" ");
    return out;
  }
  if (name === "list_formulas") {
    const q = String(args.query ?? "").trim().toUpperCase();
    const limit = Math.max(1, Math.min(FORMULA_NAMES.length, Number(args.limit ?? 80)));
    const hit = q ? FORMULA_NAMES.filter((n) => n.includes(q)) : FORMULA_NAMES;
    return { total: FORMULA_NAMES.length, query: q || null, count: hit.length, names: hit.slice(0, limit) };
  }
  if (name === "evaluate_formula") {
    const formula = String(args.formula ?? "").trim();
    if (!formula.startsWith("=")) throw new Error(ti("tr.formulaNeedsEquals"));
    const sh = sheetByName(args.sheet);
    if (!sh) throw new Error(ti("tr.sheetMissing"));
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
      if (!wasDirty) { dirtyRef.current = false; setDirty(false); setStatus(ti("app.status.ready")); }
    }
  }
  if (name === "freeze_op") {
    const sh = sheetByName(args.sheet); if (!sh) throw new Error(ti("tr.sheetMissing"));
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
      note: ti("tr.freezeNote"),
    };
  }
  if (name === "switch_workbook") {
    const target = String(args.name ?? "").trim();
    if (!target) throw new Error(ti("tr.needWorkbookName"));
    const norm = (s: string) => s.replace(/\.(xlsx|xls|csv)$/i, "").replace(/\s+/g, "").toLowerCase();
    const list = docsRef.current;
    const hit = list.find((d) => d.name === target)
      ?? list.find((d) => norm(d.name) === norm(target))
      ?? list.find((d) => norm(d.name).includes(norm(target)));
    if (!hit) throw new Error(tf("tr.workbookNotOpen", { name: target, list: list.map((d) => d.name).join(ti("common.listSeparator")) }));
    if (hit.key !== activeKeyRef.current) await switchDoc(hit.key);
    return { switched: hit.name, active: nameRef.current };
  }
  if (name === "rename_sheet") {
    const from = String(args.from ?? "").trim();
    if (!from) throw new Error(ti("tr.needFromTo"));
    const sh = wb.getSheetByName?.(from);
    if (!sh) throw new Error(tf("tr.sheetNotFoundWithList", { name: from, list: (wb.getSheets?.() ?? []).map((x: any) => x.getSheetName?.()).join(ti("common.listSeparator")) }));
    const to = validateSheetName(args.to, (wb.getSheets?.() ?? []).map((x: any) => String(x.getSheetName?.() ?? "")), from);
    try { (sh as any).setSheetName?.(to); } catch { /* ignore */ }
    if (!wb.getSheetByName?.(to)) {
      try { (sh as any).setName?.(to); } catch { /* ignore */ }
    }
    if (!wb.getSheetByName?.(to)) throw new Error(ti("tr.noRenameSheet"));
    mark(); invalidateMeta();
    return { renamed: to, former: from };
  }
  if (name === "run_command") {
    const id = String(args.id ?? "");
    if (!id) throw new Error(ti("tr.needCommandId"));
    const res = await executeCommand(id, args.params ?? {}, cmdCtxRef.current as CommandCtx, "ai");
    if (!res.ok) throw new Error(res.message ?? tf("tr.commandFailed", { id }));
    return { ok: true, message: res.message, data: res.data };
  }
  if (name === "filter_op") {
    const sh = sheetByName(args.sheet); if (!sh) throw new Error(ti("tr.sheetMissing"));
    const action = String(args.action ?? "on");
    const current = (() => { try { return sh.getFilter?.() ?? null; } catch { return null; } })();
    if (action === "off") {
      if (!current) return { filter: false, note: ti("tr.noFilterNow") };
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
    if (!current) throw new Error(ti("tr.noFilterYet"));
    if (action === "clear") {
      current.removeFilterCriteria?.(); mark();
      return { cleared: true };
    }
    if (action === "set") {
      const colRef = String(args.column ?? "").trim();
      if (!colRef) throw new Error(ti("tr.needColumnNameOrLetter"));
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
    throw new Error(tf("tr.unknownFilterAction", { action: action }));
  }
  if (name === "create_summary") {
    if (!Array.isArray(args.rowFields) || !args.rowFields.length) throw new Error(ti("tr.needRowField"));
    if (!Array.isArray(args.values) || !args.values.length) throw new Error(ti("tr.needValueField"));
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
      if (!hit) throw new Error(tf("tr.fieldNotFoundList", { field: text, list: colsSum.filter((c) => c.name).slice(0, 20).map((c) => c.name).join(ti("common.listSeparator")) }));
      const rel = hit.index - baseCol;
      if (rel < 0 || rel >= baseWidth) throw new Error(tf("tr.fieldNotInSelection", { field: text }));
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
    const sh = sheetByName(args.sheet); if (!sh) throw new Error(ti("tr.sheetMissing"));
    const values = Array.isArray(args.values) ? args.values : [];
    if (!values.length || values.length * (values[0]?.length ?? 0) > 20000) throw new Error(ti("tr.writeRangeBad"));
    const rows = values.length, cols = values[0].length;
    sh.getRange(Number(args.startRow ?? 0), Number(args.startCol ?? 0), rows, cols).setValues(values);
    mark();
    return { written: rows * cols, rows, cols };
  }
  if (name === "clear_range") {
    const sh = sheetByName(args.sheet); if (!sh) throw new Error(ti("tr.sheetMissing"));
    const rows = Math.max(1, Number(args.rows ?? 1)), cols = Math.max(1, Number(args.cols ?? 1));
    const empty = Array.from({ length: rows }, () => Array(cols).fill(null));
    sh.getRange(Number(args.startRow ?? 0), Number(args.startCol ?? 0), rows, cols).setValues(empty);
    mark();
    return { cleared: rows * cols };
  }
  if (name === "format_range") {
    const sh = sheetByName(args.sheet); if (!sh) throw new Error(ti("tr.sheetMissing"));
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
        dirtyRef.current = true; setDirty(true); setStatus(ti("common.unsaved"));
      };
    }
    mark();
    return { formatted: true, undoable: !!before };
  }
  if (name === "sort_range") {
    const sh = sheetByName(args.sheet); if (!sh) throw new Error(ti("tr.sheetMissing"));
    const r = sh.getRange(Number(args.startRow ?? 0), Number(args.startCol ?? 0), Math.max(1, Number(args.rows ?? 1)), Math.max(1, Number(args.cols ?? 1)));
    sh.setActiveRange(r);
    const res = await sortSelection(String(args.direction) === "desc" ? "desc" : "asc");
    if (res.sorted) mark();
    return res;
  }
  if (name === "create_sheet") {
    const sh = wb.create(String(args.name || ti("tr.newSheetName")), Math.max(20, Number(args.rows ?? 200)), Math.max(2, Number(args.cols ?? 26)));
    wb.setActiveSheet?.(sh);
    mark();
    return { created: sh.getSheetName?.() };
  }
  if (name === "switch_sheet") {
    const sh = wb.getSheetByName?.(String(args.name ?? ""));
    if (!sh) throw new Error(ti("tr.sheetMissing"));
    wb.setActiveSheet?.(sh);
    return { active: sh.getSheetName?.() };
  }
  if (name === "delete_sheet") {
    const sh = wb.getSheetByName?.(String(args.name ?? ""));
    if (!sh) throw new Error(ti("tr.sheetMissing"));
    if ((wb.getSheets?.() ?? []).length <= 1) throw new Error(ti("tr.keepOneSheet"));
    if (typeof wb.deleteSheet !== "function") throw new Error(ti("tr.univerNoDeleteApi"));
    wb.deleteSheet(sh);
    mark();
    return { deleted: sh.getSheetName?.() };
  }
  if (name === "save") {
    await doSave();
    return { saved: true };
  }
  throw new Error(ti("tr.unknownTool") + name);
}


/** 给区域设边框（AI 设格式的 border 参数）。逐边调 setBorder；线型为 none 的边清除 */
function applyBorder(r: any, spec: any, style: any, color: any) {
  const edges = expandBorder(spec, style);
  const col = color ? requireColor(color, "borderColor") : "#000000";
  for (const k of ["t", "r", "b", "l"] as const) {
    const st = edges[k];
    if (st === null) r.setBorder?.(BORDER_TYPE[k], 0 as any, col as any);
    else r.setBorder?.(BORDER_TYPE[k], borderStyleNum(st) as any, col as any);
  }
}

/** 撤销：按快照里的四边 {s, cl} 恢复（null = 无边框） */
function restoreBorder(cell: any, b: any) {
  if (!b) return;
  for (const k of ["t", "r", "b", "l"] as const) {
    const e = b[k];
    cell.setBorder?.(BORDER_TYPE[k], (e ? Number(e.s) : 0) as any, (e?.cl ?? "#000000") as any);
  }
}
