import type { Dispatch, RefObject, SetStateAction } from "react";
import { getAPI } from "../univer";
import { resolvePage } from "../pages";
import { IUndoRedoService } from "@univerjs/presets";
import { BLANK_PAGE_HTML, createPage, type PageDoc } from "../pages";
import { createAnim, type AnimSpec } from "../animations";
import { DataStore } from "../dataStore";
import { colLetter, parseA1Range, runUndoGrouped, sheetWriteBlocked } from "../appHelpers";
import { readRangeBlocks } from "../cellRead";
import { t, tf } from "../i18n";
import type { CollectChartsResult } from "./chartWizard";

type Group = { id: string; kind: "row" | "col"; start: number; count: number; label: string; collapsed: boolean; sheetId?: string; level?: number };

export type TaskRunnerCtx = {
  activeKey: string;
  activePageId: string | null;
  activeSheetId: () => string;
  /** 建图后会切到图所在的表并滚动到位（返回值里带位置和可见性），所以是异步的 */
  aiCreateChart: (params: any) => Promise<any>;
  aiDeleteChart: (id: string) => { deleted: string; remaining: number };
  /** { activeSheet, charts[]（每张带所在表 / 锚点 / 是否在当前表且可见 / 页面上画出来没有）, notVisible?, note } */
  aiListCharts: () => any;
  aiScrollTo: (params: any) => Promise<any>;
  aiUpdateChart: (params: any) => any;
  animationsRef: RefObject<Record<string, AnimSpec[]>>;
  buildToc: () => Promise<{ sheet: string; count: number } | null>;
  clearColorScale: () => void;
  colorScale: (dir: "highRed" | "highGreen") => void;
  groupsOf: () => Group[];
  markPagesEdited: () => void;
  markUserEdited: () => void;
  onNewRef: RefObject<() => void | Promise<void>>;
  openPage: (id: string | null) => void;
  setShowPages: (v: boolean) => void;
  pagesRef: RefObject<Record<string, PageDoc[]>>;
  removeGroup: (id: string) => void;
  runAgentTool: (name: string, args: any) => Promise<any>;
  saveGroups: (list: Group[]) => void;
  savePagesNow: () => void;
  selectionNumeric: () => { r: any; nums: (number | null)[][] } | null;
  setAnimVersion: Dispatch<SetStateAction<number>>;
  setPagesVersion: Dispatch<SetStateAction<number>>;
  toggleGroup: (id: string) => void;
  /** 2026-12-03 第一批：把界面已有的能力接给 AI */
  /** 导出当前工作表为 CSV：会弹系统保存对话框，用户选位置；取消返回 null */
  exportCsv: () => Promise<{ name: string } | null>;
  /** 导出一个页面为独立 .html 文件：弹系统保存对话框；取消返回 null */
  exportPage: (page: PageDoc) => Promise<{ name: string } | null>;
  /** 2026-12-24 R3：查找替换（任务参数直连管线，不走搜索栏 state） */
  findReplace: (params: { find: string; replace?: string; all?: boolean; scope?: string; case?: boolean; wholeCell?: boolean; wildcard?: boolean }) => Promise<Record<string, any>>;
  /** 打开最近工作簿（按名字模糊或 1 起序号） */
  openRecent: (ref: string | number) => Promise<Record<string, any>>;
  /** 另存为 xlsx：弹系统对话框 */
  saveAs: () => Promise<Record<string, any>>;
  /** 关闭当前工作簿：走 closeGate 三选 */
  closeActiveWorkbook: () => Promise<Record<string, any>>;
  /** 把所有图表整理到「图表集合」表（每行两张、480×300）；每个分支都返回结构化结果（QA 01） */
  collectCharts: () => Promise<CollectChartsResult>;
  /** 自动求和：在选区下方（放不下时右侧）写入 =SUM()，返回写了几个 */
  autoSum: () => { written: number; cells: string[] } | { written: 0 };
  /** 缩放到选区：把选区放大到刚好装满可视区域并滚到位 */
  zoomToSelection: () => { ratio: number } | null;
};

  /** 任务层：模型选任务，宿主组装已有函数执行（AI能力设计 §26） */
export async function runTaskWith(ctx: TaskRunnerCtx, taskId: string, params: any): Promise<any> {
  const { activeKey, activePageId, activeSheetId, aiCreateChart, aiDeleteChart, aiListCharts, aiScrollTo, aiUpdateChart, animationsRef, buildToc, clearColorScale, colorScale, groupsOf, markPagesEdited, markUserEdited, onNewRef, openPage, setShowPages, pagesRef, removeGroup, runAgentTool, saveGroups, savePagesNow, selectionNumeric, setAnimVersion, setPagesVersion, toggleGroup, exportCsv, exportPage, findReplace, openRecent, saveAs, closeActiveWorkbook, collectCharts, autoSum, zoomToSelection } = ctx;

    const p = params ?? {};
    switch (taskId) {
      case "find": return runAgentTool("data_op", { action: "find", sheet: p.sheet, range: p.range, query: p.query });
      case "switch-sheet": return runAgentTool("sheet_op", { action: "activate", name: p.name });
      case "new-workbook": {
        // 等新工作簿真正建好、界面重渲染之后再返回。以前立刻返回“已创建”，而新工作簿是异步建的：
        // 紧接着的写入可能落进旧文档，或记到旧文档名下
        await onNewRef.current?.();
        await new Promise((r) => setTimeout(r, 0));
        return { created: true };
      }
      case "switch-workbook": return runAgentTool("workbook_op", { action: "switch", name: p.name });
      case "formula-evaluate": return runAgentTool("formula_op", { action: "evaluate", formula: p.formula, sheet: p.sheet });
      case "screenshot": return runAgentTool("screenshot", { target: p.target ?? "viewport", id: p.id, zoom: p.zoom, purpose: p.purpose });
      case "layout-check": return runAgentTool("layout_check", { sheet: p.sheet, range: p.range });
      case "describe": return runAgentTool("data_op", { action: "describe", sheet: p.sheet, range: p.range });
      case "summary": return runAgentTool("summary_op", { ...p });
      case "pivot-create": return runAgentTool("pivot_op", { action: "create", ...p });
      case "pivot-list": return runAgentTool("pivot_op", { action: "list", ...p });
      case "pivot-refresh": return runAgentTool("pivot_op", { action: "refresh", ...p });
      case "pivot-fields": return runAgentTool("pivot_op", { action: "fields", ...p });
      case "pivot-data": return runAgentTool("pivot_op", { action: "data", ...p });
      case "filter-on": return runAgentTool("data_op", { action: "filter-on", sheet: p.sheet, range: p.range });
      case "filter-off": return runAgentTool("data_op", { action: "filter-off", sheet: p.sheet });
      case "filter-set": return runAgentTool("data_op", { action: "filter-set", sheet: p.sheet, column: p.column, values: p.values, blank: p.blank });
      case "filter-clear": return runAgentTool("data_op", { action: "filter-clear", sheet: p.sheet });
      case "dedup": return runAgentTool("data_op", { action: "dedup", sheet: p.sheet, range: p.range, remove: p.remove });
      case "date-extract": return runAgentTool("data_op", { action: "date-extract", sheet: p.sheet, column: p.column, range: p.range, mode: p.mode, position: p.position });
      case "beautify": return runAgentTool("format_op", { action: "beautify", sheet: p.sheet, range: p.range });
      case "freeze": return runAgentTool("view_op", { action: "freeze", sheet: p.sheet, rows: p.rows, cols: p.cols, mode: p.mode });
      case "sort": return runAgentTool("data_op", { action: "sort", sheet: p.sheet, range: p.range, direction: p.direction, hasHeader: p.hasHeader });
      case "text2num": return runAgentTool("data_op", { action: "text2num", sheet: p.sheet, range: p.range });
      case "num2text": return runAgentTool("data_op", { action: "num2text", sheet: p.sheet, range: p.range });
      case "format-style": return runAgentTool("format_op", { action: "style", sheet: p.sheet, range: p.range, style: p.style ?? {} });
      case "merge": return runAgentTool("format_op", { action: "merge", sheet: p.sheet, range: p.range });
      case "resize": return runAgentTool("view_op", { action: "resize", sheet: p.sheet, target: p.target, range: p.range, index: p.index, size: p.size, auto: p.auto });
      case "write-range": return runAgentTool("range_op", { action: "write", sheet: p.sheet, range: p.range ?? p.cell, startRow: p.startRow, startCol: p.startCol, values: p.values, asText: p.asText });
      case "read-range": return runAgentTool("read_range", { sheet: p.sheet, range: p.range, visibleOnly: p.visibleOnly });
      case "formula-write": return runAgentTool("formula_op", { action: "write", sheet: p.sheet, range: p.range, formula: p.formula });
      case "new-sheet": return runAgentTool("sheet_op", { action: "create", name: p.name, rows: p.rows, cols: p.cols });
      case "rename-sheet": return runAgentTool("sheet_op", { action: "rename", from: p.from, to: p.to });
      case "delete-sheet": return runAgentTool("sheet_op", { action: "delete", name: p.name });
      case "save": return runAgentTool("file_op", { action: "save" });
      case "chart-create": return aiCreateChart(p);
      case "chart-list": return aiListCharts();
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
          // QA 17/18 同源：sql-query 也改读原始值（原来 getValues() 读显示值，同一列里
          // 数字/文本混杂，SUM 聚合算不对），走和 read_range 共用的读取函数
          const chunk = readRangeBlocks(sh3.getRange(rg3.row + off, rg3.col, n, rg3.cols)).raws;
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
        // 2026-12-24：目标支持 id 或 index（都给时 id 优先；index 按 page-list 顺序 1 起）——“打开第 2 个页面”一次就能打开
        const hit = resolvePage(pagesRef.current[activeKey] ?? [], p.id, p.index);
        if (!hit) throw new Error(p.id ? `找不到页面「${p.id}」` : "找不到指定序号的页面（可先 page-list 看看有哪些）");
        openPage(hit.id);
        return { opened: hit.title, id: hit.id };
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
      // ---- 2026-12-24：页面操作补齐（返回表格 / 画廊面板 / 导出页面）----
      case "page-close": {
        if (!activePageId) return { changed: false, note: "当前没有打开的页面" };
        openPage(null);
        return { changed: true };
      }
      case "pages-panel": {
        const action = String(p.action ?? "open");
        if (action === "close") { setShowPages(false); return { panel: "closed" }; }
        setShowPages(true);
        return { panel: "open", pages: (pagesRef.current[activeKey] ?? []).length };
      }
      case "page-export": {
        const hit = resolvePage(pagesRef.current[activeKey] ?? [], p.id, p.index);
        if (!hit) throw new Error(p.id ? `找不到页面「${p.id}」` : "找不到指定序号的页面（可先 page-list 看看有哪些）");
        try {
          const r = await exportPage(hit);
          if (!r) return { exported: false, page: hit.title, note: "用户取消了保存对话框" };
          return { exported: true, name: r.name, page: hit.title };
        } catch (e: any) {
          // ⑦：区分「选择器被拒」（NotAllowedError）与「用户取消」——错误如实进回执
          if (e?.name === "SheetPiPermissionError" || /需要文件系统授权/.test(String(e?.message ?? e))) {
            return { exported: false, error: String(e?.message ?? e) };
          }
          throw e;
        }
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
      // ---- 2026-12-03 第一批：接上界面已有、AI 之前调不到的能力 ----
      case "undo": {
        // 和工具栏撤销按钮同一条路（Univer 撤销栈）。只能撤一步，且撤的是最近一步——不一定是 AI 的操作。
        // QA 07 D：回执以「计数确实减了 1」为准（50 号的一部分：undo 说成功、数据没回去需要一个诚实的信号）
        const api = getAPI() as any;
        const svc = api._injector?.get?.(IUndoRedoService);
        const unitId = api.getActiveWorkbook?.()?.getId?.() ?? "";
        const readUndos = () => {
          const st = svc?.getUndoRedoStatus?.(unitId) ?? svc?.undoRedoStatus$?.value;
          return Number(st?.undos ?? 0);
        };
        const before = readUndos();
        if (before <= 0) return { undone: false, remaining: 0, note: "没有可撤销的操作" };
        api.undo?.();
        const after = readUndos();
        const undone = after === before - 1;
        return { undone, remaining: after, ...(undone ? {} : { note: "撤销未生效（撤销栈可能已切换工作簿），请用界面上的撤销按钮核对" }) };
      }
      case "redo": { (getAPI() as any).redo?.(); return { redone: true }; }
      case "export-csv": {
        const r = await exportCsv();
        if (!r) return { exported: false, note: "用户取消了保存对话框" };
        return { exported: true, name: r.name };
      }
      case "chart-collection": return collectCharts();
      case "auto-sum": {
        const r = autoSum();
        if (!r.written) return { written: 0, note: "选区里没有可求和的数值列，或下方 / 右侧没有空位" };
        return r;
      }
      case "zoom-to-selection": {
        const r = zoomToSelection();
        if (!r) return { zoomed: false, note: "没有选区" };
        return { zoomed: true, ratio: r.ratio };
      }
      // ---- 2026-12-24 R3：功能任务补齐 ----
      case "find-replace": return await findReplace(p);
      case "open-recent": return await openRecent(p.ref ?? p.name ?? p.index);
      case "save-as": return await saveAs();
      case "close-workbook": return await closeActiveWorkbook();
      case "fullscreen": {
        try {
          if (document.fullscreenElement) { await document.exitFullscreen(); return { fullscreen: false }; }
          await document.documentElement.requestFullscreen();
          return { fullscreen: true };
        } catch (e: any) { return { error: String(e?.message ?? e), note: "全屏 API 需要用户手势或被浏览器拒绝" }; }
      }
      case "sheet-tab-color": {
        // R3：标签颜色——通过 getAPI 活工作簿解析工作表（taskRunner 作用域没有 sheetByName/wb）
        const name = String(p.name ?? "");
        const api = getAPI() as any;
        const wbk = api.getActiveWorkbook?.();
        const sh = (wbk?.getSheets?.() ?? []).find((x: any) => x.getSheetName?.() === name);
        if (!sh) throw new Error(`找不到工作表「${name}」`);
        // round 9：受保护表的写通道先如实拒（同 write/clear——引擎吞错成 false，不预查就谎报成功）
        if (sheetWriteBlocked(sh, { row: 0, col: 0, rows: 1, cols: 1 })) {
          throw new Error(tf("tr.sheetProtectedWriteBlocked", { sheet: sh.getSheetName?.() ?? "" }));
        }
        const COLOR_WORDS: Record<string, string> = { "红": "#e5484d", "橙": "#f76b15", "黄": "#f5a524", "绿": "#22c55e", "蓝": "#2f6bff", "紫": "#a855f7", "灰": "#8a8f98", "无颜色": "", "none": "", "red": "#e5484d", "orange": "#f76b15", "yellow": "#f5a524", "green": "#22c55e", "blue": "#2f6bff", "purple": "#a855f7", "gray": "#8a8f98", "grey": "#8a8f98" };
        const raw = String(p.color ?? "").trim();
        const color = /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : (COLOR_WORDS[raw] ?? COLOR_WORDS[raw.toLowerCase()] ?? undefined);
        if (color === undefined) throw new Error(tf("settingsTools.unknownColorWord", { word: raw }));
        // ①（2026-12-25）：id 改为 1.4.0 已注册的 sheet.command.set-tab-color（SetTabColorCommand，参数 { value }）——原 set-worksheet-tab-color 未注册，e2e #6 每次抛 not registered
        await api.executeCommand("sheet.command.set-tab-color", { unitId: String(wbk.getId()), subUnitId: String(sh.getSheetId()), value: color || null });
        return { sheet: sh.getSheetName?.(), color: color || null };
      }
      case "sheet-protect": {
        // round 7/8（执行不一致根因链，均已实测证实）：
        // ① AddWorksheetProtectionMutation 的 addRule 只发 "add" 事件，WorksheetPermissionService._initRuleChange
        //    对 "add" 是 no-op（只有 "set"/"delete" 刷新工作表权限点）——刚加的保护不拦写入；
        // ② 会话里「第一个簿拦、后面不拦」的假象其实是两层：引擎对被保护的簿**一律**拦截，但拦截是
        //    「吞错成 false」的静默 no-op（CustomCommandExecutionError → syncExecuteCommand 返回 false，
        //    facade setValues 不看返回值），写入工具按入参计数谎报 written:N——A 簿是模型先问后写
        //    （没实际写），B 簿是模型直接写（被静默吞掉却报成功）；
        // ③ 切簿 disposeUnit+createWorkbook（同一 unitId）后：disposeUnit 清掉规则与权限点模型，
        //    规则靠保存链路的快照资源（snapshot.resources）在重建时回灌，而权限点在 unit 重加时用
        //    默认值（放行）重建 → 重载后「规则在、点已放行」（applyDoc 里 retightenProtectedSheets 已补）。
        // 修法：走 Univer facade 公开面 FWorksheetPermission.protect()（先在鉴权层注册拿真 permissionId
        // 再加规则；注意本应用 UI 没有保护入口，之前「UI 同款」的说法不准确）+ setReadOnly()（权限点
        // 全部置 false、View 保留）；enforced 不再无条件 true——用 sheetWriteBlocked（规则 + 引擎同口径
        // 鉴权点）实测后回填。facade 不可用/失败回退 round 6 裸命令（规则仍写入），回执 note 按主人口径
        // 如实说明（鉴权注册情况决定本机是否拦截）。附带事实：保护突变会触发引擎清空撤销栈（note 已写）。
        const name = String(p.name ?? "");
        const api = getAPI() as any;
        const wbk = api.getActiveWorkbook?.();
        const sh = (wbk?.getSheets?.() ?? []).find((x: any) => x.getSheetName?.() === name);
        if (!sh) throw new Error(`找不到工作表「${name}」`);
        const unitId = String(wbk.getId());
        const subUnitId = String(sh.getSheetId?.());
        const probeRange = { row: 0, col: 0, rows: 1, cols: 1 };
        const perm = typeof sh.getWorksheetPermission === "function" ? sh.getWorksheetPermission() : null;
        if (perm?.isProtected?.()) {
          // 已保护：不重复加规则（facade protect() 对已保护表会 throw），如实回执
          return { protected: true, sheet: sh.getSheetName?.(), alreadyProtected: true, enforced: sheetWriteBlocked(sh, probeRange) === true, note: t("tr.protectNote") };
        }
        let enforced = false;
        if (perm?.protect) {
          try {
            await perm.protect({ name: "助手开启的工作表保护" });
            await perm.setReadOnly?.();
            // nit c：enforced 必须实测——规则注册成功且写入确实会被拒（引擎同口径鉴权点查证）。
            // round 10：sheetWriteBlocked 三态后只在实测为「拒」时宣称 enforced（null=不可读不冒领）
            enforced = sheetWriteBlocked(sh, probeRange) === true;
          } catch { /* facade 路径失败 → 裸命令兜底，规则仍写入 */ }
        }
        if (!enforced && !perm?.isProtected?.()) {
          await api.executeCommand("sheet.command.add-worksheet-protection", {
            unitId,
            rule: {
              permissionId: "sheetPermission-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8),
              description: "助手开启的工作表保护",
              unitType: 2,
              unitId,
              subUnitId,
              viewState: "othersCanView", // ViewStateEnum.OthersCanView——facade protect() 默认
              editState: "onlyMe",        // EditStateEnum.OnlyMe——facade protect() 默认
            },
          });
          enforced = sheetWriteBlocked(sh, probeRange) === true;
        }
        return { protected: true, sheet: sh.getSheetName?.(), enforced, note: t("tr.protectNote") };
      }
      case "sheet-unprotect": {
        // ①（2026-12-25 R6）：delete-worksheet-protection 的 payload 顶层必须带 subUnitId——
        // DeleteWorksheetProtectionCommand 读 { rule, unitId, subUnitId }，把顶层 unitId/subUnitId 原样
        // 转给读 { unitId, subUnitId } 的 DeleteWorksheetProtectionMutation（deleteRule(unitId, subUnitId)）；
        // 顶层漏了 subUnitId 就成了 deleteRule(unitId, undefined) 的 no-op。rule 只用于撤销回灌
        // （AddWorksheetProtectionMutation）；这里拿不到现有规则的 permissionId，撤销后该占位规则
        // permissionId 为空、面板视同未保护。
        const name = String(p.name ?? "");
        const api = getAPI() as any;
        const wbk = api.getActiveWorkbook?.();
        const sh = (wbk?.getSheets?.() ?? []).find((x: any) => x.getSheetName?.() === name);
        if (!sh) throw new Error(`找不到工作表「${name}」`);
        const unitId = String(wbk.getId());
        const subUnitId = String(sh.getSheetId?.());
        await api.executeCommand("sheet.command.delete-worksheet-protection", {
          unitId,
          subUnitId,
          rule: { permissionId: "", description: "助手开启的工作表保护", unitType: 2, unitId, subUnitId, viewState: "othersCanView", editState: "onlyMe" },
        });
        // round 8/10：回执带实测的可写状态（删除只动本 unitId+subUnitId 的规则与权限点，其它簿不受影响；
        // 实测口径与写入路径同一把尺子 sheetWriteBlocked；null=不可读按未实测处理，不宣称 writable）
        const wState = sheetWriteBlocked(sh, { row: 0, col: 0, rows: 1, cols: 1 });
        return { protected: false, sheet: sh.getSheetName?.(), ...(wState === false ? { writable: true } : wState === true ? { writable: false } : {}) };
      }
      case "sheet-copy": return runAgentTool("sheet_op", { action: "copy", name: p.name, to: p.to });
      case "sheet-move": return runAgentTool("sheet_op", { action: "move", name: p.name, position: p.position, before: p.before, after: p.after, toFirst: p.toFirst, toLast: p.toLast });
      case "sheet-hide": return runAgentTool("sheet_op", { action: p.show ? "show" : "hide", name: p.name });
      case "delete-sheets": return runAgentTool("sheet_op", { action: "delete-many", names: p.names });
      case "unmerge": return runAgentTool("format_op", { action: "unmerge", sheet: p.sheet, range: p.range });
      case "clear-range": return runAgentTool("range_batch_op", { action: "clear", ...p });
      case "copy-range": return runAgentTool("range_batch_op", { action: "copy", ...p });
      case "move-region": return runAgentTool("range_batch_op", { action: "move", ...p });
      case "shift-range": return runAgentTool("range_batch_op", { action: "shift", ...p });
      case "autofill-range": return runAgentTool("range_batch_op", { action: "autofill", ...p });
      default: throw new Error(`未知任务「${taskId}」；可用任务见任务目录。`);
    }
}
