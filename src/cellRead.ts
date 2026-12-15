/**
 * 共用单元格读取（QA 17/18/19：「AI 的眼睛」）：一个区域 → 原始值 / 显示值 / 公式 三块。
 *
 * 为什么需要它：FRange.getValues() 读的是 numfmt 拦截器替换过的显示值（`"2,680.00"`、`"12%"`），
 * 且只有原始类型，`.f` 恒取不到——read_range 返回显示值混类型、formulas 全 null 都是这一个根因。
 * sort.ts / ops.ts 已经各自用 getCellDatas() 读原始值；这里抽成一个入口，read_range、sql-query、
 * date-extract 都走它，不再各自维护一套读法。
 *
 * 不依赖 DOM：读 FRange 在 readRangeBlocks；矩阵整理在 organizeCellRead（纯函数，Node 可单测）。
 */

export interface RangeReadBlocks {
  /** 原始值矩阵：getCellDatas 的 v（数字就是数字）；富文本格取显示文本；公式格缓存值缺失时回退 getValues 的计算结果 */
  raws: any[][];
  /** 显示值矩阵（getDisplayValues，空串/缺失归一 null） */
  displays: any[][];
  /** 公式矩阵（getFormulas，空串归一 null） */
  formulas: (string | null)[][];
}

/** 矩阵整理（纯函数，单测入口）：输入引擎的四种矩阵，输出原始值 / 显示值 / 公式三块 */
export function organizeCellRead(
  cells: any[][],
  vals: any[][],
  disp: any[][],
  fs: string[][],
  rows: number,
  cols: number,
): RangeReadBlocks {
  const raws: any[][] = [];
  const displays: any[][] = [];
  const formulas: (string | null)[][] = [];
  for (let r = 0; r < rows; r++) {
    const rawRow: any[] = [];
    const dispRow: any[] = [];
    const fRow: (string | null)[] = [];
    for (let c = 0; c < cols; c++) {
      const cell = cells?.[r]?.[c] ?? null;
      // 公式以 getFormulas() 为准：共享公式（si）成员在 cellData 里只有 si，getFormulas
      // 才给出按位置平移后的公式串（R3）；getFormulas 读不到时退回 cellData.f（锚点格）
      const gf = fs?.[r]?.[c];
      const f = (typeof gf === "string" && gf) ? gf
        : (cell && typeof cell === "object" && typeof cell.f === "string" && cell.f ? cell.f : null);
      let v = cell == null ? null : typeof cell === "object" ? (cell.v === undefined ? null : cell.v) : cell;
      const dispRaw = disp?.[r]?.[c];
      if (cell && typeof cell === "object" && cell.p) {
        // 富文本格的正文在富文本对象里，v 不一定有：取显示文本
        v = dispRaw == null || dispRaw === "" ? null : dispRaw;
      } else if (f && (v === null || v === "")) {
        // 公式格缓存值可能还没算出来（formula-write 之后立刻读）：回退 getValues 对应位置的值
        const fb = vals?.[r]?.[c];
        v = fb == null ? null : typeof fb === "object" ? fb.v ?? null : fb;
      }
      rawRow.push(v === undefined ? null : v);
      dispRow.push(dispRaw == null || dispRaw === "" ? null : dispRaw);
      fRow.push(f);
    }
    raws.push(rawRow);
    displays.push(dispRow);
    formulas.push(fRow);
  }
  return { raws, displays, formulas };
}

/** 读一个 range 的三块。引擎读不到的块按空矩阵处理，不抛错（读取是别的任务的自检仪器，不能自己先炸） */
export function readRangeBlocks(rng: any): RangeReadBlocks {
  const rows = Math.max(0, Number(rng?.getHeight?.() ?? 0));
  const cols = Math.max(0, Number(rng?.getWidth?.() ?? 0));
  const safe = (fn: () => any): any[] => { try { return fn() ?? []; } catch { return []; } };
  return organizeCellRead(
    safe(() => rng.getCellDatas?.()),
    safe(() => rng.getValues?.()),
    safe(() => rng.getDisplayValues?.()),
    safe(() => rng.getFormulas?.()),
    rows,
    cols,
  );
}

/** 显示值与原始值是否一致（决定 read_range 要不要带 display：完全相同时不带，省 token） */
export function displayEqualsRaw(raw: any, disp: any): boolean {
  if (disp === null) return raw === null || raw === undefined || raw === "";
  return String(disp) === String(raw);
}

/** read_range 的可见性：手动隐藏 / 分组折叠的行号（hd === 1）。读不到行数据时返回空集（只报筛选那一路） */
export function manualHiddenRows(sh: any): Set<number> {
  const out = new Set<number>();
  try {
    const rd = (sh as any)?._worksheet?.getRowManager?.()?.getRowData?.() ?? {};
    for (const k of Object.keys(rd)) {
      if (rd[k]?.hd === 1) out.add(Number(k));
    }
  } catch { /* ignore */ }
  return out;
}

/** 筛选隐藏的绝对行号。引擎里没有筛选或读不到时返回空集 */
export function filterHiddenRows(sh: any): Set<number> {
  const out = new Set<number>();
  try {
    for (const r of sh.getFilter?.()?.getFilteredOutRows?.() ?? []) out.add(Number(r));
  } catch { /* ignore */ }
  return out;
}

/* ---------- read_range 大区域返回（QA 2026-12-15） ----------
 * 为什么在这里：助手通道的工具结果写回模型历史前有一道 8000 字符截断（tasks.ts 的
 * truncateToolResult），超限的内容会被兜底成「半截 JSON 预览」——4000+ 行的表读回来
 * 助手既拿不到数据也不知道从哪继续。所以 read_range 自己按预算返回：结果永远是完整
 * 可解析的 JSON，截断时带 totalRows/shownRows/nextStartRow/nextRange，助手按 nextRange
 * 循环续读。预算压在 8000 之下（侧栏还会追加 _hint 提示），留足余量。
 * packResultWithinBudget / sliceRows 是纯函数，Node 可单测（scripts/test-regress-readrange.ts）。
 */

/** read_range 单次返回的字符预算（JSON.stringify 后长度） */
export const READ_RESULT_BUDGET = 6000;

/**
 * 按 JSON 序列化预算找最大完整行数。build(n) 返回「前 n 行」的完整结果对象；
 * 全量不超预算就原样返回；超了就二分找最大 n（结果永远 ≥1 行，助手不能空手而归）。
 */
export function packResultWithinBudget<T>(
  build: (n: number) => T,
  total: number,
  budget: number = READ_RESULT_BUDGET,
): { result: T; shown: number; truncated: boolean } {
  const buildJson = (n: number) => JSON.stringify(build(n));
  if (buildJson(total).length <= budget) return { result: build(total), shown: total, truncated: false };
  let lo = 1, hi = Math.max(1, total), best = 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (buildJson(mid).length <= budget) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return { result: build(best), shown: best, truncated: true };
}

/** 按行号列表取行（read_range 的 values/display/formulas/rowNumbers 同步裁齐共用） */
export function sliceRows<T>(m: T[][], rows: number[]): T[][] {
  const out: T[][] = [];
  for (const r of rows) {
    const row = m[r];
    if (row === undefined) continue;
    out.push(row);
  }
  return out;
}
