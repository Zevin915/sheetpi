import { t, tArr } from "./i18n";

/** 取某个键下按语言区分的数组（搜索关键词 / 按钮匹配串）：中文界面用中文词，英文界面用英文词。 */
function L(key: string): string[] {
  return tArr(key as never);
}

/** 分类 id。**与语言无关**：原先是中文联合类型，双语后中文只是其中一种显示，
 *  所以类型保持稳定的英文 id，显示时再 t("helpCat.<id>")。 */
export type HelpCategory = "start" | "files" | "data" | "format" | "sheets" | "charts" | "formulas" | "settings" | "shortcuts";

export interface HelpEntry {
  id: string;
  category: HelpCategory;
  title: string;
  summary: string;
  detail: string;
  example?: string;
  shortcut?: string;
  keywords?: string[];
  match?: string[];
  docs?: string;
  visual?: string;
}

/** 分类 id → 当前语言下的分类名（界面显示用） */
export function categoryLabel(c: HelpCategory): string {
  return t(`helpCat.${c}` as never);
}

/** 帮助中心的功能索引。title 匹配优先用 match（按钮原生 title 的前缀/片段）。 */
/** 按当前语言现算全部帮助条目。**不要缓存**：切语言后必须重新算。 */
function buildHelpEntries(): HelpEntry[] {
  return [
  {
    id: "intro",
    category: "start",
    title: t("help.intro.title"),
    summary: t("help.intro.summary"),
    detail: t("help.intro.detail"),
    example: t("help.intro.example"),
    keywords: L("help.intro.keywords"),
    docs: t("help.intro.docs"),
  },
  {
    id: "workbook-tabs",
    category: "start",
    title: t("help.workbook-tabs.title"),
    summary: t("help.workbook-tabs.summary"),
    detail: t("help.workbook-tabs.detail"),
    example: t("help.workbook-tabs.example"),
    keywords: L("help.workbook-tabs.keywords"),
  },
  {
    id: "new",
    category: "files",
    title: t("help.new.title"),
    summary: t("help.new.summary"),
    detail: t("help.new.detail"),
    shortcut: "⌘N / Ctrl+N",
    match: L("help.new.match"),
    keywords: L("help.new.keywords"),
  },
  {
    id: "open",
    category: "files",
    title: t("help.open.title"),
    summary: t("help.open.summary"),
    detail: t("help.open.detail"),
    shortcut: "⌘O / Ctrl+O",
    match: L("help.open.match"),
    keywords: L("help.open.keywords"),
  },
  {
    id: "save",
    category: "files",
    title: t("help.save.title"),
    summary: t("help.save.summary"),
    detail: t("help.save.detail"),
    shortcut: "⌘S / Ctrl+S",
    match: L("help.save.match"),
    keywords: L("help.save.keywords"),
  },
  {
    id: "save-as",
    category: "files",
    title: t("help.save-as.title"),
    summary: t("help.save-as.summary"),
    detail: t("help.save-as.detail"),
    match: L("help.save-as.match"),
    keywords: L("help.save-as.keywords"),
  },
  {
    id: "export-csv",
    category: "files",
    title: t("help.export-csv.title"),
    summary: t("help.export-csv.summary"),
    detail: t("help.export-csv.detail"),
    match: L("help.export-csv.match"),
    keywords: L("help.export-csv.keywords"),
  },
  {
    id: "recents",
    category: "files",
    title: t("help.recents.title"),
    summary: t("help.recents.summary"),
    detail: t("help.recents.detail"),
    match: L("help.recents.match"),
    keywords: L("help.recents.keywords"),
  },
  {
    id: "autosave",
    category: "files",
    title: t("help.autosave.title"),
    summary: t("help.autosave.summary"),
    detail: t("help.autosave.detail"),
    keywords: L("help.autosave.keywords"),
  },
  {
    id: "filter",
    category: "data",
    title: t("help.filter.title"),
    summary: t("help.filter.summary"),
    detail: t("help.filter.detail"),
    match: L("help.filter.match"),
    keywords: L("help.filter.keywords"),
  },
  {
    id: "sort",
    category: "data",
    title: t("help.sort.title"),
    summary: t("help.sort.summary"),
    detail: t("help.sort.detail"),
    match: L("help.sort.match"),
    keywords: L("help.sort.keywords"),
  },
  {
    id: "text2num",
    category: "data",
    title: t("help.text2num.title"),
    summary: t("help.text2num.summary"),
    detail: t("help.text2num.detail"),
    match: L("help.text2num.match"),
    keywords: L("help.text2num.keywords"),
  },
  {
    id: "summary",
    category: "data",
    title: t("help.summary.title"),
    summary: t("help.summary.summary"),
    detail: t("help.summary.detail"),
    example: t("help.summary.example"),
    match: L("help.summary.match"),
    keywords: L("help.summary.keywords"),
  },
  {
    id: "pivot",
    category: "data",
    title: t("help.pivot.title"),
    summary: t("help.pivot.summary"),
    detail: t("help.pivot.detail"),
    example: t("help.pivot.example"),
    match: L("help.pivot.match"),
    keywords: L("help.pivot.keywords"),
  },
  {
    id: "toc",
    category: "data",
    title: t("help.toc.title"),
    summary: t("help.toc.summary"),
    detail: t("help.toc.detail"),
    match: L("help.toc.match"),
    keywords: L("help.toc.keywords"),
  },
  {
    id: "find",
    category: "data",
    title: t("help.find.title"),
    summary: t("help.find.summary"),
    detail: t("help.find.detail"),
    match: L("help.find.match"),
    keywords: L("help.find.keywords"),
  },
  {
    id: "undo-redo",
    category: "start",
    title: t("help.undo-redo.title"),
    summary: t("help.undo-redo.summary"),
    detail: t("help.undo-redo.detail"),
    match: L("help.undo-redo.match"),
    keywords: L("help.undo-redo.keywords"),
  },
  {
    id: "autosum",
    category: "data",
    title: t("help.autosum.title"),
    summary: t("help.autosum.summary"),
    detail: t("help.autosum.detail"),
    match: L("help.autosum.match"),
    keywords: L("help.autosum.keywords"),
  },
  {
    id: "row-col-size",
    category: "format",
    title: t("help.row-col-size.title"),
    summary: t("help.row-col-size.summary"),
    detail: t("help.row-col-size.detail"),
    match: L("help.row-col-size.match"),
    keywords: L("help.row-col-size.keywords"),
  },
  {
    id: "sheet-manager",
    category: "sheets",
    title: t("help.sheet-manager.title"),
    summary: t("help.sheet-manager.summary"),
    detail: t("help.sheet-manager.detail"),
    match: L("help.sheet-manager.match"),
    keywords: L("help.sheet-manager.keywords"),
  },
  {
    id: "date-extract",
    category: "data",
    title: t("help.date-extract.title"),
    summary: t("help.date-extract.summary"),
    detail: t("help.date-extract.detail"),
    match: L("help.date-extract.match"),
    keywords: L("help.date-extract.keywords"),
  },
  {
    id: "data-tools",
    category: "data",
    title: t("help.data-tools.title"),
    summary: t("help.data-tools.summary"),
    detail: t("help.data-tools.detail"),
    match: L("help.data-tools.match"),
    keywords: L("help.data-tools.keywords"),
  },
  {
    id: "beautify",
    category: "format",
    title: t("help.beautify.title"),
    summary: t("help.beautify.summary"),
    detail: t("help.beautify.detail"),
    match: L("help.beautify.match"),
    keywords: L("help.beautify.keywords"),
    visual: "format",
  },
  {
    id: "merge",
    category: "format",
    title: t("help.merge.title"),
    summary: t("help.merge.summary"),
    detail: t("help.merge.detail"),
    match: L("help.merge.match"),
    keywords: L("help.merge.keywords"),
    visual: "merge",
  },
  {
    id: "gridline",
    category: "format",
    title: t("help.gridline.title"),
    summary: t("help.gridline.summary"),
    detail: t("help.gridline.detail"),
    match: L("help.gridline.match"),
    keywords: L("help.gridline.keywords"),
    visual: "grid",
  },
  {
    id: "auto-split",
    category: "data",
    title: t("help.auto-split.title"),
    summary: t("help.auto-split.summary"),
    detail: t("help.auto-split.detail"),
    match: L("help.auto-split.match"),
    keywords: L("help.auto-split.keywords"),
    visual: "split",
  },
  {
    id: "native-window",
    category: "data",
    title: t("help.native-window.title"),
    summary: t("help.native-window.summary"),
    detail: t("help.native-window.detail"),
    match: L("help.native-window.match"),
    keywords: L("help.native-window.keywords"),
    visual: "native",
  },
  {
    id: "border",
    category: "format",
    title: t("help.border.title"),
    summary: t("help.border.summary"),
    detail: t("help.border.detail"),
    match: L("help.border.match"),
    keywords: L("help.border.keywords"),
    visual: "format",
  },
  {
    id: "format",
    category: "format",
    title: t("help.format.title"),
    summary: t("help.format.summary"),
    detail: t("help.format.detail"),
    match: L("help.format.match"),
    keywords: L("help.format.keywords"),
  },
  {
    id: "paint",
    category: "format",
    title: t("help.paint.title"),
    summary: t("help.paint.summary"),
    detail: t("help.paint.detail"),
    match: L("help.paint.match"),
    keywords: L("help.paint.keywords"),
  },
  {
    id: "freeze",
    category: "sheets",
    title: t("help.freeze.title"),
    summary: t("help.freeze.summary"),
    detail: t("help.freeze.detail"),
    match: L("help.freeze.match"),
    keywords: L("help.freeze.keywords"),
  },
  {
    id: "group",
    category: "sheets",
    title: t("help.group.title"),
    summary: t("help.group.summary"),
    detail: t("help.group.detail"),
    match: L("help.group.match"),
    keywords: L("help.group.keywords"),
  },
  {
    id: "data-window",
    category: "data",
    title: t("help.data-window.title"),
    summary: t("help.data-window.summary"),
    detail: t("help.data-window.detail"),
    example: t("help.data-window.example"),
    match: L("help.data-window.match"),
    keywords: L("help.data-window.keywords"),
  },
  {
    id: "chart",
    category: "charts",
    title: t("help.chart.title"),
    summary: t("help.chart.summary"),
    detail: t("help.chart.detail"),
    example: t("help.chart.example"),
    match: L("help.chart.match"),
    keywords: L("help.chart.keywords"),
  },
  {
    id: "chart-move",
    category: "charts",
    title: t("help.chart-move.title"),
    summary: t("help.chart-move.summary"),
    detail: t("help.chart-move.detail"),
    example: t("help.chart-move.example"),
    match: L("help.chart-move.match"),
    keywords: L("help.chart-move.keywords"),
  },
  {
    id: "chart-collection",
    category: "charts",
    title: t("help.chart-collection.title"),
    summary: t("help.chart-collection.summary"),
    detail: t("help.chart-collection.detail"),
    match: L("help.chart-collection.match"),
    keywords: L("help.chart-collection.keywords"),
  },
  {
    id: "ai-agent",
    category: "settings",
    title: t("help.ai-agent.title"),
    summary: t("help.ai-agent.summary"),
    detail: t("help.ai-agent.detail"),
    example: t("help.ai-agent.example"),
    match: L("help.ai-agent.match"),
    keywords: L("help.ai-agent.keywords"),
  },
  {
    id: "ai-companion",
    category: "settings",
    title: t("help.ai-companion.title"),
    summary: t("help.ai-companion.summary"),
    detail: t("help.ai-companion.detail"),
    match: L("help.ai-companion.match"),
    keywords: L("help.ai-companion.keywords"),
  },
  {
    id: "ai-web-search",
    category: "settings",
    title: t("help.ai-web-search.title"),
    summary: t("help.ai-web-search.summary"),
    detail: t("help.ai-web-search.detail"),
    match: L("help.ai-web-search.match"),
    keywords: L("help.ai-web-search.keywords"),
  },
  {
    id: "settings",
    category: "settings",
    title: t("help.settings.title"),
    summary: t("help.settings.summary"),
    detail: t("help.settings.detail"),
    match: L("help.settings.match"),
    keywords: L("help.settings.keywords"),
  },
  {
    id: "help-center",
    category: "settings",
    title: t("help.help-center.title"),
    summary: t("help.help-center.summary"),
    detail: t("help.help-center.detail"),
    match: L("help.help-center.match"),
    keywords: L("help.help-center.keywords"),
  },
  {
    id: "legend",
    category: "charts",
    title: t("help.legend.title"),
    summary: t("help.legend.summary"),
    detail: t("help.legend.detail"),
    keywords: L("help.legend.keywords"),
  },
  {
    id: "shortcuts",
    category: "shortcuts",
    title: t("help.shortcuts.title"),
    summary: t("help.shortcuts.summary"),
    detail: t("help.shortcuts.detail"),
    shortcut: "⌘S · ⌘O · ⌘N · ⌘Enter · ⌘D · Esc",
    keywords: L("help.shortcuts.keywords"),
  },
  {
    id: "formula-pivot",
    category: "formulas",
    title: t("help.formula-pivot.title"),
    summary: t("help.formula-pivot.summary"),
    detail: t("help.formula-pivot.detail"),
    keywords: L("help.formula-pivot.keywords"),
  },
  {
    id: "formula-where",
    category: "formulas",
    title: t("help.formula-where.title"),
    summary: t("help.formula-where.summary"),
    detail: t("help.formula-where.detail"),
    example: t("help.formula-where.example"),
    keywords: L("help.formula-where.keywords"),
  },
  ];
}

/**
 * 帮助条目：**每次调用时按当前语言现算**。
 *
 * 不能写成模块级常量数组：数组里的 t() 在模块加载那一刻就求值了，之后切换语言读到的永远是加载时
 * 那个语言（2026-12-04 自测抓到：切到中文读到的还是英文）。包成函数，由下面的 HELP_ENTRIES 每次读时调用。
 */
/** 帮助中心的功能索引（每次读时按当前语言组装，切换语言立刻生效）。 */
export const HELP_ENTRIES: HelpEntry[] = new Proxy([] as HelpEntry[], {
  get(_t, prop) {
    const live = buildHelpEntries();
    if (prop === "length") return live.length;
    if (prop === Symbol.iterator) return live[Symbol.iterator].bind(live);
    if (typeof prop === "string" && /^\d+$/.test(prop)) return live[Number(prop)];
    const v = (live as any)[prop];
    return typeof v === "function" ? v.bind(live) : v;
  },
});export const HELP_CATEGORIES: HelpCategory[] = ["start", "files", "data", "format", "sheets", "charts", "formulas", "settings", "shortcuts"];

export function helpById(id: string): HelpEntry {
  return HELP_ENTRIES.find((e) => e.id === id) ?? HELP_ENTRIES[0];
}

function normalize(s: string): string {
  return s.replace(/[（(].*?[）)]/g, "").replace(/[：:]/g, "").replace(/\s+/g, "").trim();
}

/** 用按钮原生 title / 文本匹配一条帮助；找不到时生成“按钮说明”兜底。 */
export function helpForElement(title: string, text = "", id?: string): HelpEntry {
  if (id) {
    const byId = HELP_ENTRIES.find((e) => e.id === id);
    if (byId) return byId;
  }
  const raw = (title || text || "").trim();
  const n = normalize(raw);
  if (n) {
    // 最长命中优先：避免“一键美化表头”被更宽泛的“加粗/格式”条目抢走
    let best: { entry: HelpEntry; len: number } | null = null;
    for (const e of HELP_ENTRIES) {
      for (const m of e.match ?? []) {
        const mm = normalize(m);
        if (mm && (n === mm || n.startsWith(mm) || n.includes(mm))) {
          if (!best || mm.length > best.len) best = { entry: e, len: mm.length };
        }
      }
    }
    if (best) return best.entry;
    const byTitle = HELP_ENTRIES.find((e) => normalize(e.title) === n || n.includes(normalize(e.title)));
    if (byTitle) return byTitle;
  }
  return {
    id: "fallback",
    category: "settings",
    title: raw || t("helpFallback.title"),
    summary: t("helpFallback.summary"),
    detail: t("helpFallback.detail"),
    keywords: [raw],
  };
}

/** 帮助中心里的“功能区按钮”对照；没有对应按钮的条目返回 null。 */
export const HELP_BUTTONS: Record<string, { icon?: string; text?: string; textKey?: string; labelKey: string }> = {
  new: { icon: "new", labelKey: "helpBtn.new.label" },
  open: { icon: "open", labelKey: "helpBtn.open.label" },
  save: { icon: "save", labelKey: "helpBtn.save.label" },
  "save-as": { icon: "saveAs", labelKey: "helpBtn.save-as.label" },
  recents: { icon: "clock", labelKey: "helpBtn.recents.label" },
  autosave: { icon: "clock", labelKey: "helpBtn.autosave.label" },
  filter: { icon: "filter", labelKey: "helpBtn.filter.label" },
  sort: { icon: "asc", labelKey: "helpBtn.sort.label" },
  text2num: { icon: "tools", labelKey: "helpBtn.text2num.label" },
  summary: { text: "Σ", labelKey: "helpBtn.summary.label" },
  pivot: { icon: "pivotGrid", labelKey: "helpBtn.pivot.label" },
  toc: { icon: "toc", labelKey: "helpBtn.toc.label" },
  find: { icon: "search", labelKey: "helpBtn.find.label" },
  "sheet-manager": { icon: "sheets", labelKey: "helpBtn.sheet-manager.label" },
  "date-extract": { icon: "calendar", labelKey: "helpBtn.date-extract.label" },
  "data-tools": { icon: "tools", labelKey: "helpBtn.data-tools.label" },
  format: { icon: "minimal", labelKey: "helpBtn.format.label" },
  paint: { icon: "painter", labelKey: "helpBtn.paint.label" },
  border: { icon: "border", labelKey: "helpBtn.border.label" },
  freeze: { icon: "freeze", labelKey: "helpBtn.freeze.label" },
  group: { icon: "group", labelKey: "helpBtn.group.label" },
  "data-window": { text: "SQL", labelKey: "helpBtn.data-window.label" },
  beautify: { icon: "beautify", labelKey: "helpBtn.beautify.label" },
  merge: { icon: "merge", labelKey: "helpBtn.merge.label" },
  gridline: { icon: "freeze", labelKey: "helpBtn.gridline.label" },
  "auto-split": { text: "Σ", labelKey: "helpBtn.auto-split.label" },
  "native-window": { textKey: "helpBtn.native-window.text", labelKey: "helpBtn.native-window.label" },
  chart: { icon: "chart", labelKey: "helpBtn.chart.label" },
  "chart-collection": { icon: "chartCollection", labelKey: "helpBtn.chart-collection.label" },
  settings: { icon: "gear", labelKey: "helpBtn.settings.label" },
  legend: { icon: "chart", labelKey: "helpBtn.legend.label" },
  intro: { text: "?", labelKey: "helpBtn.intro.label" },
  "workbook-tabs": { icon: "sheets", labelKey: "helpBtn.workbook-tabs.label" },
  "help-center": { icon: "hand", labelKey: "helpBtn.help-center.label" },
  shortcuts: { text: "⌘", labelKey: "helpBtn.shortcuts.label" },
  "formula-pivot": { text: "fx", labelKey: "helpBtn.formula-pivot.label" },
  "formula-where": { text: "fx", labelKey: "helpBtn.formula-where.label" },
  "ai-agent": { textKey: "helpBtn.ai-agent.text", labelKey: "helpBtn.ai-agent.label" },
};

/** 取某个按钮的帮助条目（label / text 已按当前语言翻译） */
export function helpButton(id: string): { icon?: string; text?: string; label: string } | null {
  const b = HELP_BUTTONS[id];
  if (!b) return null;
  return {
    icon: b.icon,
    text: b.textKey ? t(b.textKey as never) : b.text,
    label: t(b.labelKey as never),
  };
}

const HELP_VISUALS: Record<string, string> = {
  summary: "pivot",
  chart: "chart",
  "chart-collection": "chart",
  "data-window": "sql",
  "native-window": "native",
  format: "format",
  beautify: "format",
  merge: "merge",
  gridline: "grid",
  "auto-split": "split",
  shortcuts: "keys",
  filter: "table",
  sort: "table",
  paint: "format",
};

export function helpVisual(id: string): string | null {
  return HELP_VISUALS[id] ?? null;
}
