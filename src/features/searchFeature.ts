import type { Dispatch, RefObject, SetStateAction } from "react";
import { getAPI } from "../univer";
import { compileQuery, matchCell, computeReplacement, cellValueText, cellDisplayText, SEARCH_HIT_LIMIT, type SearchOptions, type ReplacementPlan } from "../search";
import { loadCachedSnapshot } from "../files";
import { logEvent } from "../logger";
import { t, tf } from "../i18n";
import { colLetter, runUndoGrouped, type SearchHit, type Doc } from "../appHelpers";

type GroupInfo = { id: string; kind: "row" | "col"; start: number; count: number; label: string; collapsed: boolean; sheetId?: string; level?: number };
type SearchLinkRow = { docKey: string; docName: string; sheetId: string; row: number; col: number };

export type SearchFeatureCtx = {
  activeKeyRef: RefObject<string>;
  applySnapshotReplacement: (snap: any, hit: SearchHit, next: ReplacementPlan) => void;
  armReplaceUndo: (restore: () => Promise<number>, armKey: string) => boolean;
  captureActive: () => Promise<void>;
  collectSearchHits: () => Promise<SearchHit[]>;
  docsRef: RefObject<Doc[]>;
  groupsRef: RefObject<Record<string, GroupInfo[]>>;
  jumpToHit: (hit: SearchHit) => Promise<void>;
  jumpToHitLight: (hit: SearchHit) => Promise<void>;
  loadingRef: RefObject<boolean>;
  markUserEdited: () => void;
  nextHitIndex: (fresh: SearchHit[], replaced: SearchHit) => number;
  patchDoc: (key: string, patch: Partial<Doc>) => void;
  readLiveCell: (sheetId: string, row: number, col: number) => any;
  replaceUndoRef: RefObject<{ restore: () => Promise<number> } | null>;
  runSearch: (all: boolean) => Promise<void>;
  searchFormula: boolean;
  searchLinkRef: RefObject<Record<string, Record<string, { sheetId: string; rows: Record<number, SearchLinkRow> }>>>;
  searchOpts: SearchOptions;
  searchPos: number;
  searchQ: string;
  searchReplace: string;
  searchRestoreRef: RefObject<Record<string, { groups: Record<string, boolean>; sheets: Record<string, number> }>>;
  searchResults: SearchHit[];
  searchScope: "sheet" | "book" | "all";
  setGroupVersion: Dispatch<SetStateAction<number>>;
  setSearchActive: Dispatch<SetStateAction<boolean>>;
  setSearchPos: Dispatch<SetStateAction<number>>;
  setSearchResults: Dispatch<SetStateAction<SearchHit[]>>;
  setShowSearch: Dispatch<SetStateAction<boolean>>;
  setStatus: Dispatch<SetStateAction<string>>;
  showToast: (msg: string) => void;
  snapshotCellOf: (snap: any, sheetId: string, row: number, col: number) => any;
  snapshotCellWrite: (snap: any, sheetId: string, row: number, col: number, cell: any) => void;
  switchDoc: (key: string) => Promise<void>;
  writeLiveReplacement: (sheetId: string, row: number, col: number, next: ReplacementPlan) => boolean;
};

export async function collectSearchHitsWith(ctx: SearchFeatureCtx, ): Promise<SearchHit[]> {
  const { activeKeyRef, captureActive, docsRef, searchFormula, searchOpts, searchQ, searchScope } = ctx;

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
}

export async function runSearchWith(ctx: SearchFeatureCtx, all: boolean) {
  const { collectSearchHits, jumpToHit, searchQ, setSearchActive, setSearchPos, setSearchResults, showToast } = ctx;

    const hits = await collectSearchHits();
    setSearchResults(hits);
    setSearchPos(hits.length ? 0 : -1);
    if (!hits.length) { showToast(tf("search.notFound", { q: searchQ.trim() })); return; }
    if (!all) { setSearchActive(true); void jumpToHit(hits[0]); }
    else showToast(tf("search.foundCount", { n: hits.length }));
}

export async function nextSearchWith(ctx: SearchFeatureCtx, ) {
  const { jumpToHit, runSearch, searchPos, searchResults, setSearchPos } = ctx;

    if (!searchResults.length) { await runSearch(false); return; }
    const next = (searchPos + 1) % searchResults.length;
    setSearchPos(next);
    void jumpToHit(searchResults[next]);
}

export async function jumpToHitWith(ctx: SearchFeatureCtx, hit: SearchHit) {
  const { activeKeyRef, docsRef, groupsRef, searchRestoreRef, setGroupVersion, setSearchActive, setShowSearch, setStatus, showToast, switchDoc } = ctx;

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
      if (!sh) { showToast(t("search.targetSheetMissing")); return; }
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
      setStatus(tf("search.located", { sheet: sh.getSheetName(), cell: `${colLetter(hit.col)}${hit.row + 1}` }));
    } catch { showToast(t("search.jumpFailed")); }
  }

  /** 替换后的轻量定位：不展开隐藏行列/分组（完整的 jumpToHit 会调 showRows 等命令，
   *  即使无所改动也会在撤销栈顶压入无关条目，破坏「替换后 ⌘Z 一次恢复」）。
   *  目标真被隐藏时提示手动取消隐藏。 */
export async function jumpToHitLightWith(ctx: SearchFeatureCtx, hit: SearchHit) {
  const { activeKeyRef, docsRef, setSearchActive, setShowSearch, setStatus, showToast, switchDoc } = ctx;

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
      if (!sh) { showToast(t("search.targetSheetMissing")); return; }
      if (Number(sh.getHiddenState?.() ?? 0) > 0) {
        showToast(t("search.targetSheetHidden"));
        return;
      }
      await wb.setActiveSheet(sh);
      await new Promise((r) => setTimeout(r, 120));
      const rng = sh.getRange(hit.row, hit.col);
      sh.setActiveRange(rng);
      await new Promise((r) => setTimeout(r, 150));
      try { sh.scrollToCell?.(Math.max(0, hit.row - 3), Math.max(0, hit.col - 2), 0); } catch { /* ignore */ }
      setSearchActive(true);
      setStatus(tf("search.located", { sheet: sh.getSheetName(), cell: `${colLetter(hit.col)}${hit.row + 1}` }));
    } catch { showToast(t("search.jumpFailed")); }
  }

  /** 读活动工作簿里一个位置的活单元格（替换前读取、替换后写回都用它；不是只改快照） */
export function readLiveCellWith(_ctx: SearchFeatureCtx, sheetId: string, row: number, col: number): any {

    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const sh = wb?.getSheetBySheetId?.(sheetId);
      if (!sh) return null;
      return sh.getRange(row, col)?.getCellData?.() ?? null;
    } catch { return null; }
}

  /** 快照里的单元格（后台文档的替换目标） */
export function snapshotCellOfWith(_ctx: SearchFeatureCtx, snap: any, sheetId: string, row: number, col: number): any {

    const sheetArr: any[] = Array.isArray(snap?.sheets) ? snap.sheets : Object.values(snap?.sheets ?? {});
    const sd = sheetArr.find((x: any) => x?.id === sheetId);
    return sd?.cellData?.[row]?.[col] ?? null;
}

export function snapshotCellWriteWith(_ctx: SearchFeatureCtx, snap: any, sheetId: string, row: number, col: number, cell: any) {

    const sheetArr: any[] = Array.isArray(snap?.sheets) ? snap.sheets : Object.values(snap?.sheets ?? {});
    const sd = sheetArr.find((x: any) => x?.id === sheetId);
    if (!sd) return;
    const cellData = sd.cellData ?? (sd.cellData = {});
    const rowObj = cellData[row] ?? (cellData[row] = {});
    if (cell === null) delete rowObj[col];
    else rowObj[col] = cell;
}

  /** 把替换结果写进快照单元格：公式写回 f（丢掉缓存结果值，加载时重算），普通值写回 v；样式/数字格式（s）不动 */
export function applySnapshotReplacementWith(ctx: SearchFeatureCtx, snap: any, hit: SearchHit, next: ReplacementPlan) {
  const { snapshotCellOf, snapshotCellWrite } = ctx;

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
}

  /** 把一个活单元格替换掉（写回类型：数值→仍是合法数字时写数字；公式命中→写公式文本；其余写文本）。
   *  返回是否成功。调用方负责撤销分组与标脏。 */
export function writeLiveReplacementWith(_ctx: SearchFeatureCtx, sheetId: string, row: number, col: number, next: ReplacementPlan): boolean {

    try {
      const wb = (getAPI() as any).getActiveWorkbook();
      const sh = wb?.getSheetBySheetId?.(sheetId);
      const r = sh?.getRange(row, col);
      if (!r) return false;
      if (next.formula !== undefined) r.setValueForCell({ f: next.formula });
      else r.setValueForCell(next.value);
      return true;
    } catch { return false; }
}

  /** fresh（重新收集的命中列表）里被替换单元格之后的第一处下标；没有则回到第一处，列表空返回 -1 */
export function nextHitIndexWith(ctx: SearchFeatureCtx, fresh: SearchHit[], replaced: SearchHit): number {
  const { docsRef } = ctx;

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
}

  /** 替换当前定位的这一处，然后跳到下一处 */
export async function replaceOneWith(ctx: SearchFeatureCtx, ) {
  const { activeKeyRef, collectSearchHits, jumpToHitLight, markUserEdited, nextHitIndex, readLiveCell, searchFormula, searchOpts, searchPos, searchQ, searchReplace, searchResults, setSearchPos, setSearchResults, showToast, switchDoc, writeLiveReplacement } = ctx;

    let hits = searchResults;
    let pos = searchPos;
    if (!hits.length) {
      hits = await collectSearchHits();
      pos = hits.length ? 0 : -1;
      setSearchResults(hits);
      setSearchPos(pos);
      if (!hits.length) { showToast(tf("search.notFound", { q: searchQ.trim() })); return; }
    }
    if (pos < 0 || pos >= hits.length) pos = 0;
    const hit = hits[pos];
    // 单个替换写的是活单元格；目标在别的文档时先切过去
    if (hit.docKey !== activeKeyRef.current) await switchDoc(hit.docKey);
    const cq = compileQuery(searchQ.trim(), searchOpts);
    const cell = readLiveCell(hit.sheetId, hit.row, hit.col);
    const next = cell ? computeReplacement(cell, cq, searchReplace, searchFormula) : null;
    if (!next) {
      showToast(t("search.cannotReplaceOne"));
      return;
    }
    runUndoGrouped(() => { writeLiveReplacement(hit.sheetId, hit.row, hit.col, next); });
    markUserEdited();
    logEvent({ type: "search.replace", actor: "user", action: "替换 1 处", detail: searchQ.trim() });
    showToast(t("search.replacedOne"));
    // 重新收集命中，跳到被替换位置之后的下一处（没有就回到第一处）
    const fresh = await collectSearchHits();
    setSearchResults(fresh);
    const nextIdx = nextHitIndex(fresh, hit);
    setSearchPos(nextIdx);
    if (nextIdx >= 0) void jumpToHitLight(fresh[nextIdx]);
}

  /** 「全部替换」跨文档时的撤销联动：Univer 的撤销只覆盖活动工作簿，其余文档的快照改动
   *  在下一次撤销（univer.command.undo，⌘Z 或 api.undo 都会走它）时一并恢复。
   *  联动只在「替换后一直停在替换时的那份文档、期间没有别的文档修改」时提供：
   *  · 切换过工作簿（activeKeyRef 与 armKey 不同）→ 解除联动，撤销时既不恢复也不提示；
   *  · 期间出现新的文档修改 → 同样解除（那时撤销栈顶已不是这次替换）。
   *  注意撤销本身会先执行一批恢复用的 mutation，要用 beforeCommandExecuted 标记“撤销进行中”，
   *  否则联动会被自己这次撤销的 mutation 提前解除。
   *  返回是否成功挂上联动（拿不到 _commandService 时返回 false，确认框要如实改说法）。 */
export function armReplaceUndoWith(ctx: SearchFeatureCtx, restore: () => Promise<number>, armKey: string): boolean {
  const { activeKeyRef, loadingRef, replaceUndoRef, showToast } = ctx;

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
              if (restored > 0) showToast(t("search.undoAllReplaced"));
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
}

  /** 全部替换：按当前查找范围。活动文档写活单元格（一个撤销分组，⌘Z 一次撤销）；
   *  后台文档改快照并标脏。跨文档时撤销联动只在「替换后一直停在替换时的文档、期间没有其他修改」
   *  时提供（见 armReplaceUndo），确认框里按实际情况写明撤销能力；命中达到上限时如实提示。 */
export async function replaceAllHitsWith(ctx: SearchFeatureCtx, ) {
  const { activeKeyRef, applySnapshotReplacement, armReplaceUndo, collectSearchHits, docsRef, markUserEdited, patchDoc, readLiveCell, searchFormula, searchOpts, searchQ, searchReplace, searchScope, setSearchPos, setSearchResults, showToast, snapshotCellOf, snapshotCellWrite, writeLiveReplacement } = ctx;

    const scopeLabel = searchScope === "all" ? t("search.scope.all") : searchScope === "book" ? t("search.scope.book") : t("search.scope.sheet");
    const hits = await collectSearchHits();
    if (!hits.length) { showToast(tf("search.notFound", { q: searchQ.trim() })); return; }
    const capped = hits.length >= SEARCH_HIT_LIMIT;
    const cq = compileQuery(searchQ.trim(), searchOpts);
    if (!cq.ok) { showToast(t("search.enterKeywordFirst")); return; }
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
      showToast(t("search.noAutoReplaceableHits"));
      return;
    }
    const skippedNote = skipped > 0 ? tf("search.replaceAll.skippedNote", { n: skipped }) : "";
    const capNote = capped ? tf("search.replaceAll.capNote", { n: SEARCH_HIT_LIMIT }) : "";
    // 撤销能力按实际情况说明：跨文档联动依赖 _commandService，且只在停留原文档期间提供
    const crossDoc = snapEntries.size > 0;
    const cmdServiceOk = !!((getAPI() as any)?._commandService?.onCommandExecuted);
    const undoNote = !crossDoc
      ? t("search.replaceAll.undoSingle")
      : cmdServiceOk
        ? t("search.replaceAll.undoCrossDoc")
        : t("search.replaceAll.undoCrossDocUnsupported");
    const target = searchReplace === "" ? t("search.replaceAll.emptyTarget") : searchReplace;
    if (!window.confirm(tf("search.replaceAll.confirm", { scope: scopeLabel, n: total, q: searchQ.trim(), target, skippedNote, capNote, undoNote }))) return;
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
    showToast(capped ? tf("search.replaceAll.doneCapped", { n: total, cap: SEARCH_HIT_LIMIT }) : tf("search.replaceAll.done", { n: total }));
    // 刷新命中列表（被替换的单元格一般不再命中）
    const fresh = await collectSearchHits();
    setSearchResults(fresh);
    setSearchPos(fresh.length ? 0 : -1);
}

export async function makeSearchSheetWith(ctx: SearchFeatureCtx, ) {
  const { activeKeyRef, captureActive, searchLinkRef, searchQ, searchResults, setShowSearch, showToast } = ctx;

    if (!searchResults.length) { showToast(t("search.searchFirst")); return; }
    await captureActive();
    const wb = (getAPI() as any).getActiveWorkbook();
    if (!wb) return;
    let name = t("search.sheetName");
    let n = 1;
    while (wb.getSheetByName?.(name)) { name = tf("search.sheetNameN", { n }); n++; }
    const shown = searchResults.slice(0, 900);
    const target = wb.create(name, Math.max(shown.length + 10, 200), 26);
    target.getRange(0, 0, 1, 5).setValues([[t("search.sheet.colWorkbook"), t("search.sheet.colSheet"), t("search.sheet.colCell"), t("search.sheet.colContent"), t("search.sheet.open")]]);
    const rows = shown.map((h) => [h.docName, h.sheetName, h.addr, h.value.slice(0, 300), t("search.sheet.open")]);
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
      const note = tf("search.sheet.note", { q: searchQ.trim(), n: searchResults.length }) + (searchResults.length > shown.length ? tf("search.sheet.noteTruncated", { n: shown.length }) : "");
      target.getRange(Math.max(rows.length, 1) + 1, 0).setValue(note).setFontColor("#6b7280");
    } catch { /* ignore */ }
    await wb.setActiveSheet(target);
    setShowSearch(false);
    showToast(tf("search.sheet.created", { n: searchResults.length }));
}

export function searchLinkJumpWith(ctx: SearchFeatureCtx, ) {
  const { activeKeyRef, jumpToHit, searchLinkRef } = ctx;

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
}
