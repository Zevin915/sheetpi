/**
 * 合并丢弃扫描（QA 03）：合并 = 只保留左上角，其余非空格的值会被引擎静默丢掉。
 * 界面合并按钮、AI 合并任务、侧栏确认卡三处共用这一个扫描，口径一致：
 *  - 界面（App.tsx toggleMerge）：丢 >0 个非空格时弹应用内确认；
 *  - AI 聊天入口（AgentSidebar）：确认卡列出将丢弃的格（note）；
 *  - 执行层（toolRunner format_op merge）：回执带 discarded / discardedTotal / undoable。
 * 纯函数部分（矩阵 → 丢弃清单）不依赖 DOM，Node 可单测。
 */
export interface DiscardedCell { cell: string; value: any }

/** 0 基列号 → 字母（0 → A）。与 appHelpers.colLetter 同一实现；这里内联一份是因为
 *  appHelpers 顶层拖着 Univer（CSS），本模块要能在 Node 里单测 */
function colLetter(c: number): string {
  let s = ""; c += 1;
  while (c > 0) { s = String.fromCharCode(65 + ((c - 1) % 26)) + s; c = Math.floor((c - 1) / 26); }
  return s;
}

/** 矩阵 → 除左上角外的非空格清单（纯函数，单测入口）。左上角（ri=0,ci=0）是合并后保留的格 */
export function mergeDiscardsFromMatrix(vals: any[][], r0 = 0, c0 = 0): DiscardedCell[] {
  const out: DiscardedCell[] = [];
  vals.forEach((row: any[], ri: number) => (row ?? []).forEach((c: any, ci: number) => {
    if (ri === 0 && ci === 0) return;
    const v = c && typeof c === "object" ? c.v : c;
    if (v !== null && v !== undefined && String(v).trim() !== "") {
      out.push({ cell: `${colLetter(c0 + ci)}${r0 + ri + 1}`, value: v });
    }
  }));
  return out;
}

/**
 * 扫描一个区域的丢弃清单。原始值优先（getCellDatas，带格式格报真实数据不报显示串），
 * 读不到时退回 getValues。扫描失败返回空数组（调用方照常合并，不能因为扫描挂掉而不合并）。
 */
export function scanMergeDiscards(sheet: any, r0: number, c0: number, rows: number, cols: number): DiscardedCell[] {
  try {
    const rng = sheet.getRange(r0, c0, rows, cols);
    let cells: any[][] | null = null;
    try { cells = rng.getCellDatas?.() ?? null; } catch { cells = null; }
    if (Array.isArray(cells) && cells.length) return mergeDiscardsFromMatrix(cells, r0, c0);
    const vals = rng.getValues?.() ?? [];
    return mergeDiscardsFromMatrix(vals, r0, c0);
  } catch {
    return [];
  }
}
