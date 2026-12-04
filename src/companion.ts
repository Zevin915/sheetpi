/**
 * AI 伴随 · 纯逻辑（识别对象后的建议文案、单元格命中、数据块推断、冷却）。
 *
 * 这个模块不依赖 React / DOM，能在 Node 里用 tsx 直接单测（scripts/test-companion.ts）。
 * 依赖 DOM / Univer 的部分（指针事件、布局读取、浮条渲染）在 CompanionLayer.tsx。
 *
 * 单元格命中的坐标模型（2026-11-25 用真实点击 + 截图对着 Univer 1.4 校准过）：
 *   sheetX = 画布内x + 视口横向滚动量 − 行标题条宽
 *   sheetY = 画布内y + 视口纵向滚动量 − 列标题条高
 * 其中“视口滚动量”按指针落在哪个视口取：冻结列左侧为 0，其余为 prefix(0..startCol)+offsetX
 * （getScrollState 的 sheetViewStartColumn/offsetX 就是这两个量；纵向同理）。
 * 冻结区显示的列和主视口不连续（冻结 1 列后从第 2 列滚动，主区左缘直接显示第 3 列），
 * 这是 Univer 的真实渲染行为，上面的公式对它同样成立。
 */
import type { CompanionKind, CompanionTrigger } from "./aiPrefs";
import type { HelpEntry } from "./help";
import { t as tr, tf } from "./i18n";

/** 识别出的停留对象 */
export type CompanionTarget = {
  kind: CompanionKind;
  /** 稳定键，用于冷却，如 "chart:<id>"、"range:Sheet1!A1:D20" */
  key: string;
  /** 给人看：「销售趋势」「Sheet1!A1:D20」「插入图表」 */
  label: string;
  /** 能被 parseRefs 解析的引用，如 "@销售趋势" / "@报告" / "#Sheet1!A1:D20"；解析不了为 null */
  ref: string | null;
  /** 给 AI 的补充说明 */
  hint?: string;
  /** 图片类目标：随消息附带的 data URL（已缩到最宽 1280） */
  image?: string | null;
  /** button 类：help.ts 的 helpForElement 结果（id === "fallback" 视为没有条目） */
  help?: HelpEntry | null;
  /** range 类：孤立的单个单元格 */
  single?: boolean;
  /** 页面内容里带 <img（建议换成图片解读） */
  hasImage?: boolean;
  /** 区域类目标的落点信息，focusDesc 用 */
  loc?: { sheet: string; a1: string; rows: number; cols: number };
};

/** 浮条上的一条建议；prompt = null 表示“就地展开，不发消息” */
export type CompanionSuggestion = { id: string; label: string; prompt: string | null };

/** 点了建议之后交给侧栏的动作 */
export interface CompanionAction {
  seq: number;
  type: "send" | "insert";
  text: string;
  images?: string[];
}

/** 表格画布布局（全部为“屏幕像素”，已含缩放；数组从第 0 行/列开始，隐藏行为 0 高） */
export interface CompanionLayout {
  /** 画布元素左上角的屏幕坐标 */
  left: number;
  top: number;
  /** 行/列标题条宽高（屏幕像素） */
  rowHeaderW: number;
  colHeaderH: number;
  /** 每行高/每列宽（屏幕像素；隐藏的行列为 0） */
  rowHeights: number[];
  colWidths: number[];
  /** 滚动起始行列（getScrollState().sheetViewStartRow/Column） */
  rowStart: number;
  colStart: number;
  /** 起始行列上的像素偏移（getScrollState().offsetX/Y，屏幕像素） */
  offsetX: number;
  offsetY: number;
  /** 冻结的行列数 */
  freezeRows: number;
  freezeCols: number;
}

/** 数据块（闭区间） */
export interface CompanionBlock {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
  /** 超过 5000 格被收缩封顶 */
  capped?: boolean;
  /** 孤立的单个非空单元格 */
  single?: boolean;
}

export const COMPANION_KINDS: CompanionKind[] = ["chart", "image", "page", "range", "header", "button"];

/** 触发时机 → 停留毫秒数；off = -1（永不出现） */
export function companionDelayMs(t: CompanionTrigger): number {
  switch (t) {
    case "off": return -1;
    case "instant": return 0;
    case "2s": return 2000;
    case "5s": return 5000;
    default: return 2000;
  }
}

/** 列号 → 字母名（0 → A，25 → Z，26 → AA） */
export function colName(c: number): string {
  let n = Math.max(0, Math.floor(c));
  let s = "";
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

/** 行列号 → A1 记法（0 基 → 1 基） */
export function a1Of(row: number, col: number): string {
  return `${colName(col)}${row + 1}`;
}

/** @ 引用能否被 parseRefs 解析：名字里不能有空格、逗号句号和 @ */
export function atRefParseable(name: string): boolean {
  return /^[^\s@，。#]+$/.test(name);
}

/** #表!区域 引用；表名带空格等会破坏解析时退回当前表的裸区域 */
export function rangeRef(sheetName: string, a1: string): string {
  return /^[\w\u4e00-\u9fff]+$/.test(sheetName) && sheetName ? `#${sheetName}!${a1}` : `#${a1}`;
}

/** 图表/页面标题的 @ 引用；标题带空格或 ，。@ 时解析不了，返回 null */
export function titleRef(title: string): string | null {
  const t = String(title ?? "").trim();
  return t && atRefParseable(t) ? `@${t}` : null;
}

/** 无引用时改用的说法：「X」（标题带空格等，@ / # 引用解析不了时用） */
function quoted(title: string): string {
  return tf("companionPrompts.quotedName", { name: String(title ?? "").trim() });
}

/** 各对象上浮条的建议。label 是按钮上的文字（界面文字）；prompt 是点下去发给 AI 的话（companionPrompts） */
export function suggestionsFor(t: CompanionTarget): CompanionSuggestion[] {
  const insert: CompanionSuggestion = { id: "insert", label: tr("companion.insert"), prompt: null };
  switch (t.kind) {
    case "chart": {
      // 引用解析不了时改写成“标题为「X」的图表”，靠环境里的停留描述让 AI 对上
      const r = t.ref;
      const subj = r ?? tf("companionPrompts.chartTitled", { title: t.label });
      return [
        { id: "interpret", label: tr("companion.interpretChart"), prompt: r ? tf("companionPrompts.interpretChart", { ref: r }) : tf("companionPrompts.interpretChartTitled", { subj }) },
        { id: "restyle", label: tr("companion.restyleChart"), prompt: r ? tf("companionPrompts.restyleChart", { ref: r }) : tf("companionPrompts.restyleChartTitled", { subj }) },
        insert,
      ];
    }
    case "image":
      return [
        { id: "interpret", label: tr("companion.interpretImage"), prompt: tr("companionPrompts.interpretImage") },
        insert,
      ];
    case "page": {
      if (t.hasImage) return [{ id: "interpret", label: tr("companion.interpretImage"), prompt: tr("companionPrompts.interpretImage") }, insert];
      const r = t.ref;
      const subj = r ?? tf("companionPrompts.pageTitled", { title: t.label });
      return [
        { id: "interpret", label: tr("companion.summarizePage"), prompt: r ? tf("companionPrompts.summarizePage", { ref: r }) : tf("companionPrompts.summarizePageTitled", { subj }) },
        { id: "restyle", label: tr("companion.editPage"), prompt: r ? tf("companionPrompts.editPage", { ref: r }) : tf("companionPrompts.editPageTitled", { subj }) },
        insert,
      ];
    }
    case "range": {
      if (t.single) {
        const ref = t.ref ?? `#${a1Of(0, 0)}`;
        return [
          { id: "explain", label: tr("companion.explainCell"), prompt: tf("companionPrompts.explainCell", { ref }) },
          insert,
        ];
      }
      const ref = t.ref ?? "#A1";
      return [
        { id: "summarize", label: tr("companion.summarizeData"), prompt: tf("companionPrompts.summarizeData", { ref }) },
        { id: "chart", label: tr("companion.makeChart"), prompt: tf("companionPrompts.makeChart", { ref }) },
        { id: "anomaly", label: tr("companion.findAnomalies"), prompt: tf("companionPrompts.findAnomalies", { ref }) },
        insert,
      ];
    }
    case "header": {
      const ref = t.ref ?? "#A1";
      return [
        { id: "restyle", label: tr("companion.restyleHeader"), prompt: tf("companionPrompts.restyleHeader", { ref }) },
        insert,
      ];
    }
    case "button": {
      const name = t.label;
      const out: CompanionSuggestion[] = [];
      if (t.help && t.help.id !== "fallback") out.push({ id: "explain", label: tr("companion.introFeature"), prompt: null });
      out.push({ id: "ask", label: tr("companion.doThisStep"), prompt: tf("companionPrompts.useFeature", { name }) });
      out.push(insert);
      return out;
    }
    default:
      return [insert];
  }
}

/** 「到对话里追问」按钮发的话（button 展开后才出现） */
export function followupPrompt(t: CompanionTarget): string {
  return tf("companionPrompts.followupFeature", { name: t.label });
}

/** 「加入对话」插到输入框里的引用 token；图片类只附图不插文字。引用解析不了时插“图表「X」”这类文字，靠环境里的停留描述让 AI 对上 */
export function insertTokenFor(t: CompanionTarget): string | null {
  switch (t.kind) {
    case "chart":
      return t.ref ?? tf("companionPrompts.chartQuoted", { title: t.label });
    case "page":
      return t.ref ?? tf("companionPrompts.pageQuoted", { title: t.label });
    case "range":
    case "header":
      return t.ref ?? "#A1";
    case "button":
      return tf("companionPrompts.featureToken", { name: t.label });
    default:
      return null;
  }
}

/** 环境上下文里对停留对象的描述（拼进每轮发给 AI 的 [环境]） */
export function focusDesc(t: CompanionTarget | null | undefined): string {
  if (!t) return "";
  switch (t.kind) {
    case "chart": return tf("companionPrompts.chartQuoted", { title: t.label });
    case "page": return tf("companionPrompts.pageQuoted", { title: t.label });
    case "image": return tr("companionPrompts.imageDesc");
    case "button": return tf("companionPrompts.buttonQuoted", { name: t.label });
    case "header": return tf("companionPrompts.headerRowDesc", { loc: t.loc ? t.loc.sheet + "!" + t.loc.a1 : quoted(t.label) });
    case "range":
      if (t.single) return tf("companionPrompts.cellDesc", { loc: t.loc ? t.loc.sheet + "!" + t.loc.a1 : quoted(t.label) });
      return t.loc ? tf("companionPrompts.rangeDesc", { loc: `${t.loc.sheet}!${t.loc.a1}`, rows: t.loc.rows, cols: t.loc.cols }) : tf("companionPrompts.rangeQuoted", { title: t.label });
    default: return quoted(t.label);
  }
}


/* ------------------------------------------------------------------ */
/* 单元格命中                                                          */
/* ------------------------------------------------------------------ */

/** 前若干项的部分和（sum(0..n-1)） */
function prefixSum(arr: number[], n: number): number {
  let s = 0;
  const m = Math.min(n, arr.length);
  for (let i = 0; i < m; i++) s += arr[i];
  return s;
}

/**
 * 在“每项大小”数组里找落点：返回最小的 i 使 prefix(i+1) > px（即 px 落在第 i 项内）。
 * 语义与 Univer skeleton 的 searchArray（searchInOrderedArray，跳过等于值的重复项）一致：
 * 隐藏行列为 0 大小，自然被跳过；px 精确落在边界时归后一项。
 * 超出末尾返回 -1（出界）。
 */
function indexAt(arr: number[], px: number): number {
  let acc = 0;
  for (let i = 0; i < arr.length; i++) {
    acc += arr[i];
    if (acc > px) return i;
  }
  return -1;
}

/**
 * 屏幕坐标 → 单元格。落在行/列标题条上或超出网格窗口返回 null。
 * layout 见 CompanionLayout；x/y 为屏幕坐标（与 layout.left/top 同基准）。
 */
export function cellAtPoint(layout: CompanionLayout, x: number, y: number): { row: number; col: number } | null {
  const lx = x - layout.left;
  const ly = y - layout.top;
  if (!(lx >= 0) || !(ly >= 0)) return null;
  if (lx < layout.rowHeaderW || ly < layout.colHeaderH) return null;
  const frozenW = prefixSum(layout.colWidths, layout.freezeCols);
  const frozenH = prefixSum(layout.rowHeights, layout.freezeRows);
  const scrollX = prefixSum(layout.colWidths, layout.colStart) + layout.offsetX;
  const scrollY = prefixSum(layout.rowHeights, layout.rowStart) + layout.offsetY;
  const inFrozenX = layout.freezeCols > 0 && lx - layout.rowHeaderW < frozenW;
  const inFrozenY = layout.freezeRows > 0 && ly - layout.colHeaderH < frozenH;
  const sheetX = lx - layout.rowHeaderW + (inFrozenX ? 0 : scrollX);
  const sheetY = ly - layout.colHeaderH + (inFrozenY ? 0 : scrollY);
  const col = indexAt(layout.colWidths, sheetX);
  const row = indexAt(layout.rowHeights, sheetY);
  if (col < 0 || row < 0) return null;
  return { row, col };
}

/* ------------------------------------------------------------------ */
/* 数据块推断                                                          */
/* ------------------------------------------------------------------ */

export interface InferBlockOpts {
  /** 搜索窗口：上下各 200 行、左右各 50 列 */
  rowWindow?: number;
  colWindow?: number;
  /** 结果格数上限，超过收缩到指针附近 */
  maxCells?: number;
}

const NEIGHBORS: [number, number][] = [
  [0, -1], [-1, 0], [0, 1], [1, 0], [-1, -1], [-1, 1], [1, -1], [1, 1],
];

/**
 * 指针所在单元格所在的“连续非空数据块”（类似 Excel 的当前区域）。
 * isNonEmpty：读单元格是否非空（原始值）。指针为空单元格时，先在 8 邻居里找种子，找不到返回 null。
 */
export function inferBlock(
  isNonEmpty: (row: number, col: number) => boolean,
  row: number,
  col: number,
  opts?: InferBlockOpts,
): CompanionBlock | null {
  const rowWindow = Math.max(1, opts?.rowWindow ?? 200);
  const colWindow = Math.max(1, opts?.colWindow ?? 50);
  const maxCells = Math.max(1, opts?.maxCells ?? 5000);
  let seedR = row, seedC = col;
  if (!isNonEmpty(seedR, seedC)) {
    const hit = NEIGHBORS.find(([dr, dc]) => isNonEmpty(row + dr, col + dc));
    if (!hit) return null;
    seedR = row + hit[0];
    seedC = col + hit[1];
  }
  const rMin = seedR - rowWindow, rMax = seedR + rowWindow;
  const cMin = seedC - colWindow, cMax = seedC + colWindow;
  let r0 = seedR, r1 = seedR, c0 = seedC, c1 = seedC;
  const rowHasData = (r: number, a: number, b: number) => {
    for (let c = a; c <= b; c++) if (isNonEmpty(r, c)) return true;
    return false;
  };
  const colHasData = (c: number, a: number, b: number) => {
    for (let r = a; r <= b; r++) if (isNonEmpty(r, c)) return true;
    return false;
  };
  for (;;) {
    let grew = false;
    if (r1 < rMax && rowHasData(r1 + 1, c0, c1)) { r1++; grew = true; }
    if (r0 > rMin && rowHasData(r0 - 1, c0, c1)) { r0--; grew = true; }
    if (c1 < cMax && colHasData(c1 + 1, r0, r1)) { c1++; grew = true; }
    if (c0 > cMin && colHasData(c0 - 1, r0, r1)) { c0--; grew = true; }
    if (!grew) break;
  }
  let capped = false;
  const cols = c1 - c0 + 1;
  const cells = (r1 - r0 + 1) * cols;
  if (cells > maxCells) {
    capped = true;
    const maxRows = Math.max(1, Math.floor(maxCells / cols));
    const center = Math.min(Math.max(row, r0), r1);
    let nr0 = Math.max(r0, center - Math.floor(maxRows / 2));
    const nr1 = Math.min(r1, nr0 + maxRows - 1);
    nr0 = Math.max(r0, nr1 - maxRows + 1);
    const rows2 = nr1 - nr0 + 1;
    const maxCols = Math.max(1, Math.floor(maxCells / rows2));
    const cCenter = Math.min(Math.max(col, c0), c1);
    let nc0 = Math.max(c0, cCenter - Math.floor(maxCols / 2));
    const nc1 = Math.min(c1, nc0 + maxCols - 1);
    nc0 = Math.max(c0, nc1 - maxCols + 1);
    r0 = nr0; r1 = nr1; c0 = nc0; c1 = nc1;
  }
  const single = r0 === r1 && c0 === c1;
  return { r0, c0, r1, c1, ...(capped ? { capped: true } : {}), single };
}

/**
 * 表头判定：数据块第一行里的非空单元格都是文本（非数字），且下面至少一行有数字 → 第一行是表头。
 * getCell 返回原始值（number / string / null…）。
 */
export function detectHeaderRow(
  getCell: (row: number, col: number) => unknown,
  r0: number,
  c0: number,
  c1: number,
  r1: number,
): boolean {
  if (r1 <= r0) return false;
  let headerCells = 0;
  for (let c = c0; c <= c1; c++) {
    const v = getCell(r0, c);
    if (v === null || v === undefined || String(v).trim() === "") continue;
    if (typeof v === "number" && Number.isFinite(v)) return false;
    headerCells++;
  }
  if (!headerCells) return false;
  for (let r = r0 + 1; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const v = getCell(r, c);
      if (typeof v === "number" && Number.isFinite(v)) return true;
    }
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* 冷却与静音                                                          */
/* ------------------------------------------------------------------ */

export interface CompanionCooldown {
  /** 该对象还在“离开冷却”（60 秒）或“点击冷却”（5 分钟）内 */
  shownRecently(key: string, now?: number): boolean;
  /** 指针离开、没点任何东西：60 秒内同一对象不再自动出现 */
  markShown(key: string, now?: number): void;
  /** 点了建议或“关闭 ×”：5 分钟内不再出现 */
  markClicked(key: string, now?: number): void;
  /** 用户点了“不再提示”，本次打开期间不再出现 */
  isMuted(key: string): boolean;
  mute(key: string): void;
  /** 被冷却或已静音的键（调试钩子用） */
  keys(): string[];
  reset(): void;
}

/** 指针离开（没点任何东西）后的冷却 */
const SHOW_COOLDOWN_MS = 60 * 1000;
/** 点了建议 / 关闭后的冷却 */
const CLICK_COOLDOWN_MS = 5 * 60 * 1000;
const COOLDOWN_MAX_KEYS = 500;

export function createCooldown(): CompanionCooldown {
  const shown = new Map<string, { at: number; ms: number }>();
  const muted = new Set<string>();
  const evict = () => {
    while (shown.size > COOLDOWN_MAX_KEYS) {
      const first = shown.keys().next().value;
      if (first === undefined) break;
      shown.delete(first);
    }
  };
  return {
    shownRecently(key, at) {
      const t = shown.get(key);
      return t !== undefined && (at ?? Date.now()) - t.at < t.ms;
    },
    markShown(key, at) {
      shown.set(key, { at: at ?? Date.now(), ms: SHOW_COOLDOWN_MS });
      evict();
    },
    markClicked(key, at) {
      shown.set(key, { at: at ?? Date.now(), ms: CLICK_COOLDOWN_MS });
      evict();
    },
    isMuted(key) {
      return muted.has(key);
    },
    mute(key) {
      muted.add(key);
    },
    keys() {
      const out: string[] = [];
      for (const k of shown.keys()) if (this.shownRecently(k)) out.push(k);
      for (const k of muted) if (!out.includes(k)) out.push(k);
      return out;
    },
    reset() {
      shown.clear();
      muted.clear();
    },
  };
}
