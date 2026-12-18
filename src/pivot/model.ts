// 透视表创建（B-b / PB-0）：对象模型与纯辅助函数。
// 规划：docs/plan-20261215-pivot.md §5.2.1。v1 只支持工作表内连续区域源、紧凑布局、
// 新工作表宿主；模型里留 layout 字段，表格 / 大纲布局留作后续选项。
// 本文件只依赖类型，不引浏览器接口，Node 测试与浏览器都能直接使用。

import type { Agg } from "../summary";
import type { Lang } from "../i18n";
import { checkCalcFields } from "./calcField";

/** 聚合方式：复用 src/summary.ts 导出的 Agg（不改 summary.ts） */
export type PivotAgg = Agg;

/** 布局：v1 只写紧凑布局（Excel 新版新建透视表的默认样式） */
export type PivotLayout = "compact";

export interface PivotSourceRef {
  /** 源区域所在工作表名（必须与工作簿内表名逐字一致） */
  sheet: string;
  /** 源区域 A1 引用，含表头行，例如 "A1:D121" */
  ref: string;
}

export interface PivotHostRef {
  /** 宿主工作表名 */
  sheet: string;
  /** 透视表左上角单元格，例如 "A3" */
  cell: string;
}

export interface PivotValueSpec {
  /** 源字段名（源区域首行表头） */
  field: string;
  agg: PivotAgg;
  /** 值字段标题，例如「求和项:销售额」/ "Sum of 销售额" */
  caption: string;
  /**
   * 值显示方式（透视 v2 PV2-6，蓝本 §4/§7.6 常用五档）：缺省 / "normal" = 无计算。
   * compute 在聚合结果矩阵上二次计算显示值（聚合值保留、displayValues 另出）；
   * XML 侧写 dataField@showDataAs + 百分比档的 numFmtId（终审 R11）。
   */
  showDataAs?: PivotShowDataAs;
  /** difference 档的基准字段名（必须是行/列字段） */
  baseField?: string;
  /** difference 档的基准项标签（源字段值；写出时按 sharedItems 首现序解析成下标） */
  baseItem?: string;
}

/**
 * 页字段选中项（透视 v2 PV2-5，蓝本 §7.5）：键 = spec.filters 里的字段名。
 *  - undefined / null = （全部），不过滤；
 *  - string = 单选（选中项的显示标签；写回 XML 时落 pageField@item）；
 *  - string[] = 多选（选中项标签清单；写回 multipleItemSelectionAllowed="1" + 隐藏其余项）。
 * 旧 spec 无该字段 = 全部，向后兼容。匹配规则与 compute 的轴单元标签一致
 * （数值 String(v)、布尔 TRUE/FALSE、空白取 pivot.blankLabel 文案）。
 */
export type PivotFilterSelection = string | string[] | null;

/** 计算字段定义（透视 v2 PV2-7，蓝本 §7.7）：名称 + 受限公式（写进 cacheField@name / @formula） */
export interface PivotCalcFieldSpec {
  /** 计算字段名（不得与源字段或其他计算字段重名；公式引用字段名用它） */
  name: string;
  /** 公式（不含前导 =；语法与白名单见 src/pivot/calcField.ts） */
  formula: string;
}

/**
 * 值显示方式常用档（PV2-6 圈定，蓝本 §7.6）：token 与 OOXML ST_ShowDataAs 一致
 * （% of 列的 XML token 是 percentOfCol）。percentDiff / runTotal / index /
 * parent 系等冷门档不在常用档内——不支持的原因在 UI 下拉里明示（不静默错算），
 * 导入侧也只对这五个 token 放宽判定表第 1 条。
 */
export type PivotShowDataAs = "normal" | "percentOfTotal" | "percentOfRow" | "percentOfCol" | "difference";

export const PIVOT_SHOW_DATA_AS: readonly PivotShowDataAs[] = [
  "normal",
  "percentOfTotal",
  "percentOfRow",
  "percentOfCol",
  "difference",
];

/** OOXML dataField@showDataAs 原值 → 支持档的规范 token；不支持 / 非法返回 null */
export function normalizeShowDataAs(raw: string | undefined): PivotShowDataAs | null {
  if (raw === undefined) return "normal";
  const s = String(raw).trim();
  if (s === "") return "normal";
  const hit = PIVOT_SHOW_DATA_AS.find((m) => m.toLowerCase() === s.toLowerCase());
  return hit ?? null;
}

/** 百分比档（总计/行/列）显示用的数字格式；render 与 XML numFmtId=10（内置 0.00%）共用口径 */
export const PIVOT_PERCENT_NUMFMT = "0.00%";

/**
 * 字段分组（透视 v2 PV2-8，蓝本 §7.8；8a 探针闸门 PASS 后落地）：
 * 会话创建的透视表可以把行/列轴上的数值字段按起点/步长/上限分桶、日期字段按年/季/月分档。
 * spec.rows/cols 仍引用源字段名；写出时按 Excel 惯例追加 cacheField（名 = 原名+"2"），
 * 轴下标改指追加字段（grouping.ts 是分桶的唯一口径）。
 */
export interface PivotGroupSpec {
  field: string;
  kind: "numeric" | "date";
  /** numeric：起点下限（含） */
  start?: number;
  /** numeric：终点上限（含） */
  end?: number;
  /** numeric：步长（> 0） */
  interval?: number;
  /** date：分档（days/months/quarters/years；UI 提供 年/季/月） */
  by?: "days" | "months" | "quarters" | "years";
}

export interface PivotSpec {
  /** 工作簿内唯一的透视表名，写进 pivotTableDefinition@name */
  name: string;
  source: PivotSourceRef;
  host: PivotHostRef;
  filters: string[];
  rows: string[];
  cols: string[];
  values: PivotValueSpec[];
  /** 页字段选中项（PV2-5）；缺省 = 全部。只对 filters 里出现的字段生效 */
  filterSelections?: Record<string, PivotFilterSelection>;
  /**
   * 行/列字段的项筛选（④2，2026-12-18）：键 = 行/列轴上的字段名，值 = 选中项标签清单
   * （勾选语义，与页字段同一套标签匹配口径）。缺省 / 空数组 = 不过滤；过滤在聚合前对
   * 数据行生效（等价于 Excel 的手动筛选：筛掉的项不再出现在轴上）。写出时给轴字段的
   * <items> 未选中项打 h="1"（Excel 同款编码）。
   */
  fieldFilters?: Record<string, string[]>;
  /**
   * 标签排序（④1，2026-12-18）：行/列字段按标签升/降序（缺省升序，即不写 sorts）。
   * Excel 口径：pivotField@sortType="descending"；空白/错误值两种方向都排最后。
   */
  sorts?: PivotSortSpec[];
  /**
   * 计算字段（PV2-7）：只做值字段（不能进行/列/筛选区）；compute 内部逐行求值成虚拟列再走
   * 既有聚合——虚拟列不进源网格，「网格列数 = 源区域列数」的硬不变量不受影响（终审 R12，
   * 写出器按「源字段 + 计算字段」追加 cacheField@formula）。
   */
  calcFields?: PivotCalcFieldSpec[];
  layout: PivotLayout;
  rowSubtotals: boolean;
  rowGrandTotals: boolean;
  colGrandTotals: boolean;
  /** 字段分组（PV2-8；只对行/列轴上的字段生效，写出时追加 cacheField） */
  grouping?: PivotGroupSpec[];
}

/** 标签排序档（④1）：行/列字段 + 方向 */
export interface PivotSortSpec {
  field: string;
  dir: "asc" | "desc";
}

/** 可写入 pivotCacheDefinition 的单元格值：文本 / 数值 / 布尔 / 空白 / 错误值 */
export interface PivotErrorCell {
  /** Excel 错误码，例如 "#DIV/0!" */
  readonly error: string;
}

export function pivotError(error: string): PivotErrorCell {
  return { error };
}

export function isPivotErrorCell(v: unknown): v is PivotErrorCell {
  return typeof v === "object" && v !== null && typeof (v as { error?: unknown }).error === "string";
}

/**
 * 源区域单元格原始值。日期列由调用方转成显示文本后再传入（规划 §5.1：
 * 「日期列按显示文本当标签处理」）。空串按空白处理（与 excelize addSharedItems 一致）。
 */
export type PivotCellValue = string | number | boolean | null | undefined | PivotErrorCell;

/** 源区域网格：第 0 行是表头，后续是数据行；行列数与 spec.source.ref 对应 */
export type PivotGrid = PivotCellValue[][];

// ---------- 共享项（sharedItems）模型 ----------

export type PivotSharedItemKind = "s" | "n" | "b" | "e" | "m" | "d";

export interface PivotSharedItem {
  kind: PivotSharedItemKind;
  /** m（空白）没有 value；d 为规范 ISO 日期（YYYY-MM-DD）；其余为规范化后的字符串值 */
  value?: string;
}

export interface PivotSharedItems {
  /** 对应源字段名（顺序与源表头列序一致） */
  field: string;
  /** 去重后的共享项，按首次出现顺序排列 */
  items: PivotSharedItem[];
  /** 以下标志省略 undefined，写出时统一用 0/1 布尔风格 */
  containsSemiMixedTypes?: boolean;
  containsString?: boolean;
  containsBlank?: boolean;
  containsMixedTypes?: boolean;
  containsNumber?: boolean;
  containsInteger?: boolean;
  /** 补修②（方案乙）：日期列——items 全为 <d> 规范 ISO，cacheField 写 numFmtId=14 */
  isDate?: boolean;
  containsDate?: boolean;
  containsNonDate?: boolean;
  /** <d> 语义的 min/max（ISO 日期；写出时补 T00:00:00） */
  minDate?: string;
  maxDate?: string;
  count: number;
  /** true：按源列扫描（行/列/筛选字段）；false：excelize 同款的空白占位（<m/>） */
  scanned: boolean;
}

/**
 * 共享项的显示标签（PV2-5）：页字段下拉选项、filterSelections 匹配、pageField@item
 * 写回/解析共用同一套归一——与 compute 的轴单元标签一致（布尔大写 TRUE/FALSE，
 * XML 里的小写 true/false 在这里归一；空白取 pivot.blankLabel 文案）。
 * kind "d"（补修②）= 日期共享项：规范 ISO 日期就是标签（文件里带 T00:00:00 的剥成日期）。
 */
export function pivotSharedItemText(item: { kind: PivotSharedItemKind | "d"; value?: string }, blankLabel: string): string {
  switch (item.kind) {
    case "m":
      return blankLabel;
    case "b":
      return (item.value ?? "").toLowerCase() === "true" ? "TRUE" : "FALSE";
    case "d":
      return (item.value ?? "").replace(/T00:00:00$/, "");
    default:
      return item.value ?? "";
  }
}

/** spec 是否带着生效中的页字段选中项（PV2-5：compute 过滤 / area 指纹 / @item 写回的判据） */
export function pivotFilterSelectionActive(spec: Pick<PivotSpec, "filters" | "filterSelections">): boolean {
  return (spec.filters ?? []).some((f) => {
    const s = spec.filterSelections?.[f];
    if (s === undefined || s === null) return false;
    return !Array.isArray(s) || s.length > 0;
  });
}

// ---------- 日期列规范化（补修②方案乙，2026-12-17）----------
// 同一个日期格在三条链路里各说各话是 R1/R2 的根因：面板与刷新读源取显示文本（2026-01-05、
// 2026/1/5、1/5/2026…），保存的共享项曾是序列数（46027）。方案乙定死一套规范形：
//   写出 <d v="ISO T00:00:00"/> + cacheField numFmtId=14（Excel 日期语义，WPS 同认）；
//   内部匹配键 = ISO 日期（YYYY-MM-DD，日粒度）；任何链路的标签先过 dateLabelCandidates
//   归一到日期部件再比，显示格式变体不再各认各的。

/**
 * 日期部件（补修③起含时刻）：y 缺省 = 标签里没写年，按「月日相同即同日」对认（m月d日 式短标签）；
 * hh/mm/ss 缺省 = 标签没写时刻，按 0 点参与比较（日期 ≡ 当日 00:00，12:00 ≠ 无时刻的日期）。
 */
export interface PivotDateParts {
  y?: number;
  m: number;
  d: number;
  hh?: number;
  mm?: number;
  ss?: number;
}

/** 月/日在前的列读序（补修③：按列口径解析，不再双候选任对——1/5/2026 在 md 列是 1 月 5 日、在 dm 列是 5 月 1 日） */
export type PivotDateOrder = "md" | "dm";

/** 尾部时刻（空格/T + hh:mm[:ss]，可带 AM/PM；AM/PM 信息不参与比较，与补修②一致） */
const TIME_TAIL_RX = /[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(?:AM|PM))?$/;

/** 校验月日合法（1..12 / 1..31；不做真实日历回查，2 月 30 按部件可比即可），时刻合法（0..23 / 0..59） */
function plausibleParts(p: PivotDateParts): boolean {
  const dateOk = p.m >= 1 && p.m <= 12 && p.d >= 1 && p.d <= 31 && (p.y === undefined || (p.y >= 1900 && p.y <= 9999));
  const timeOk =
    (p.hh === undefined || (p.hh >= 0 && p.hh <= 23)) &&
    (p.mm === undefined || (p.mm >= 0 && p.mm <= 59)) &&
    (p.ss === undefined || (p.ss >= 0 && p.ss <= 59));
  return dateOk && timeOk;
}

/**
 * 显示文本日期 → 日期部件候选（补修③：歧义不再给双候选）。认：YYYY-M-D、YYYY-M（日补 1，分隔符 - / . 年月日）、
 * M/D/YYYY 与 D/M/YYYY（两位都在 1..12 时按 order 读——缺省月在前，dm 按日在先；某位 > 12 时唯一读法）、
 * M月D日（无年）；尾部时刻（空格/T + hh:mm[:ss]）进部件参与比较。不认识返回空数组。
 * 无年数字短标签（1/5、3-4）不再认——那是数值 / 规格列的标签形状，不是日期（Z2）。
 */
export function dateLabelCandidates(label: string, order: PivotDateOrder = "md"): PivotDateParts[] {
  let t = String(label).trim();
  if (!t) return [];
  let hh: number | undefined;
  let mi: number | undefined;
  let ss: number | undefined;
  const tm = TIME_TAIL_RX.exec(t);
  if (tm) {
    const candHh = Number(tm[1]);
    const candMi = Number(tm[2]);
    const candSs = tm[3] !== undefined ? Number(tm[3]) : 0;
    if (candHh <= 23 && candMi <= 59 && candSs <= 59) {
      hh = candHh;
      mi = candMi;
      ss = candSs;
    }
    // 时刻非法时不剥尾巴：整串交给日期解析（多半解析不出，候选为空）
    t = t.slice(0, tm.index).trim();
    if (!t) return [];
  }
  const time = hh === undefined ? {} : { hh, mm: mi, ss };
  const out: PivotDateParts[] = [];
  const push = (p: PivotDateParts): void => {
    const full = { ...p, ...time };
    if (plausibleParts(full) && !out.some((q) => q.y === full.y && q.m === full.m && q.d === full.d)) out.push(full);
  };
  // 年在前：YYYY-M-D / YYYY-M（分隔符 - / . 或 年…月…日）
  let m = /^(\d{4})\s*[-/.年]\s*(\d{1,2})(?:\s*[-/.月]\s*(\d{1,2}))?\s*日?$/.exec(t);
  if (m) {
    push({ y: Number(m[1]), m: Number(m[2]), d: m[3] ? Number(m[3]) : 1 });
    return out;
  }
  // 月/日/年 与 日/月/年：两位都 ≤12 时歧义，按列口径（order）读唯一解——同列内显示口径一致，
  // 双候选「任一对上即同日」会把镜像日期并成一天（Z1，终验 §12.4）；某位 > 12 时读法唯一不受口径影响
  m = /^(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{4})$/.exec(t);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = Number(m[3]);
    if (a > 12 && b <= 12) push({ y, m: b, d: a });
    else if (b > 12 && a <= 12) push({ y, m: a, d: b });
    else if (order === "dm") push({ y, m: b, d: a });
    else push({ y, m: a, d: b });
    return out;
  }
  // 无年短标签：只认 M月D日（数字短标签 1/5 属于数值/规格列，不做日期化——Z2）
  m = /^(\d{1,2})\s*月\s*(\d{1,2})\s*日?$/.exec(t);
  if (m) {
    push({ m: Number(m[1]), d: Number(m[2]) });
    return out;
  }
  return out;
}

/** 同一个日期：月日相等，年一侧没写或相等；时刻按「没写 = 0 点」参与相等（12:00 ≠ 无时刻的日期） */
export function sameDateParts(a: PivotDateParts, b: PivotDateParts): boolean {
  return (
    a.m === b.m &&
    a.d === b.d &&
    (a.y === undefined || b.y === undefined || a.y === b.y) &&
    (a.hh ?? 0) === (b.hh ?? 0) &&
    (a.mm ?? 0) === (b.mm ?? 0) &&
    (a.ss ?? 0) === (b.ss ?? 0)
  );
}

/** 标签 → 日期部件候选；纯数字按 Excel 序列数（带时刻精度）再试一轮 */
function labelToDateParts(text: string, order: PivotDateOrder): PivotDateParts[] {
  const direct = dateLabelCandidates(text, order);
  if (direct.length > 0) return direct;
  const n = Number(text);
  if (text.trim() !== "" && Number.isFinite(n)) {
    const iso = excelSerialToIsoStamp(n);
    if (iso) return dateLabelCandidates(iso, order);
  }
  return [];
}

/**
 * 形状门（补修③，终验 §12.6-4）：一侧是规范形（纯数字序列数 / ISO 日期时间 / 年在前的不歧义格式）
 * 才允许在「未标注为日期列」的字段上开日期桥——这是 Y2「无格式序列数保底」路径的依据；
 * 月/日在前的歧义显示文本不是规范形，不因它把非日期列日期化（Z2）。
 */
export function isCanonicalDateKey(text: string): boolean {
  const t = String(text).trim();
  if (!t) return false;
  const n = Number(t);
  if (Number.isFinite(n)) return true;
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2})?$/.test(t)) return true;
  return dateLabelToIso(t) !== null;
}

/** 显示文本日期 → ISO（YYYY-MM-DD）；认 YYYY-M-D 与 YYYY-M（日补 1），分隔符 - / . 年月日。不认识返回 null */
export function dateLabelToIso(label: string): string | null {
  const m = /^\s*(\d{4})\s*[-/.年]\s*(\d{1,2})(?:\s*[-/.月]\s*(\d{1,2}))?\s*日?\s*$/.exec(label);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = m[3] ? Number(m[3]) : 1;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const utc = Date.UTC(y, mo - 1, d);
  if (Number.isNaN(utc)) return null;
  const dt = new Date(utc);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

/** Excel 1900 日期系统的序列数 → ISO（YYYY-MM-DD，截到日）；越界 / 非有限返回 null */
export function excelSerialToIso(serial: number): string | null {
  const stamp = excelSerialToIsoStamp(serial);
  return stamp ? stamp.slice(0, 10) : null;
}

/**
 * Excel 1900 日期系统的序列数 → ISO 日期时间戳（补修③）：整数序列数 = YYYY-MM-DD（日期格），
 * 带小数 = YYYY-MM-DDThh:mm:ss（日期时间格，时刻保留——按日截断会把同一天的两个时刻并成一个值，Z3）。
 * 秒级取整抵消小数序列数的浮点噪声（0.583333 → 14:00:00）。越界 / 非有限返回 null。
 */
export function excelSerialToIsoStamp(serial: number): string | null {
  if (!Number.isFinite(serial)) return null;
  const ms = Math.round(serial * 86400000);
  const day = Math.floor(ms / 86400000);
  const d = new Date(Date.UTC(1899, 11, 30) + day * 86400000);
  const y = d.getUTCFullYear();
  if (y < 1900 || y > 9999) return null;
  const pad = (n: number): string => String(n).padStart(2, "0");
  const base = `${y}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const secOfDay = Math.round((ms - day * 86400000) / 1000);
  if (secOfDay === 0) return base;
  const hh = Math.floor(secOfDay / 3600);
  const mi = Math.floor((secOfDay % 3600) / 60);
  const ss = secOfDay % 60;
  return `${base}T${pad(hh)}:${pad(mi)}:${pad(ss)}`;
}

/**
 * 选中 / 基准项标签与共享项文本的对认（补修③口径）：
 * ① 先精确相等；② 歧义格式只按 order 给出的列口径解析唯一解（md 缺省月在前 / dm 日在前），
 * 镜像日期不再互认（Z1）；③ 时刻按「没写 = 0 点」参与相等（Z3：10:30 ≠ 14:00，12:00 ≠ 无时刻的日期）；
 * ④ 无年数字短标签（1.5 / 3-4）不是日期，只认精确相等（Z2）。
 */
export function pivotLabelMatchesItem(label: string, want: string, order: PivotDateOrder = "md"): boolean {
  if (label === want) return true;
  const a = labelToDateParts(label, order);
  if (a.length === 0) return false;
  const b = labelToDateParts(want, order);
  return a.some((pa) => b.some((pb) => sameDateParts(pa, pb)));
}

/**
 * 日期列单元格值 → 规范标签（写出器/记录的共享项归一入口，补修③起保留时刻）：
 * 数值 = Excel 序列数（整数 → YYYY-MM-DD，带小数 → YYYY-MM-DDThh:mm:ss）；
 * 文本认 ISO（可带 T 时刻尾巴）与年在前的不歧义格式；
 * 月/日在前的歧义格式（m/d/yyyy）返回 null（不猜）——这类值只应出现在匹配侧，不应进共享项。
 */
export function canonicalDateLabel(v: unknown): string | null {
  if (typeof v === "number") return excelSerialToIsoStamp(v);
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t) return null;
  // 零点尾巴剥成纯日期（≡ 补修②口径）；带非零时刻的 ISO 时间戳原样保留（Z3：时刻不丢）
  const isoish = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}:\d{2}))?$/.exec(t);
  if (isoish) return isoish[2] && isoish[2] !== "00:00:00" ? `${isoish[1]}T${isoish[2]}` : isoish[1];
  return dateLabelToIso(t);
}

// ---------- 写出结果模型 ----------

export interface PivotLocationOffsets {
  firstHeaderRow: number;
  firstDataRow: number;
  firstDataCol: number;
}

export interface PivotLocation extends PivotLocationOffsets {
  /** 透视表占用的 A1 区域，例如 "A3:K21" */
  ref: string;
}

export interface PivotBuiltParts {
  cacheDefinitionXml: string;
  /** 仅 saveData=1 时存在；默认 SaveData=0 不写 records 部件 */
  cacheRecordsXml?: string;
  pivotTableXml: string;
  sharedItems: PivotSharedItems[];
  fields: string[];
  location: PivotLocation;
  headerRows: number;
}

// ---------- A1 引用工具 ----------

export interface A1Cell {
  /** 1 起的列号 */
  col: number;
  /** 1 起的行号 */
  row: number;
}

export interface A1Range {
  start: A1Cell;
  end: A1Cell;
  /** 去掉 $ 的规范引用，例如 "A1:D121" */
  ref: string;
}

const MAX_COL = 16384;
const MAX_ROW = 1048576;

function colToNumber(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n;
}

/** 1 起的列号 → 列字母（1→A，27→AA） */
export function columnName(col: number): string {
  if (!Number.isInteger(col) || col < 1 || col > MAX_COL) {
    throw new Error(`列号越界：${col}`);
  }
  let s = "";
  let n = col;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** (col, row) → A1 引用 */
export function cellRef(col: number, row: number): string {
  if (!Number.isInteger(row) || row < 1 || row > MAX_ROW) {
    throw new Error(`行号越界：${row}`);
  }
  return `${columnName(col)}${row}`;
}

/** 解析单个 A1 单元格引用（允许 $ 绝对标记） */
export function parseCellRef(ref: string): A1Cell {
  if (typeof ref !== "string") throw new Error("A1 引用必须是字符串");
  const m = ref.trim().match(/^\$?([A-Za-z]{1,3})\$?([1-9][0-9]{0,6})$/);
  if (!m) throw new Error(`不是合法的 A1 单元格引用：${ref}`);
  const col = colToNumber(m[1]);
  const row = parseInt(m[2], 10);
  if (col < 1 || col > MAX_COL) throw new Error(`列号越界：${ref}`);
  if (row < 1 || row > MAX_ROW) throw new Error(`行号越界：${ref}`);
  return { col, row };
}

/** 解析 A1 区域引用（单格或 "A1:D121"，允许 $ 绝对标记） */
export function parseRangeRef(ref: string): A1Range {
  if (typeof ref !== "string" || !ref.trim()) throw new Error("A1 区域引用不能为空");
  const parts = ref.trim().split(":");
  if (parts.length > 2) throw new Error(`不是合法的 A1 区域引用：${ref}`);
  const start = parseCellRef(parts[0]);
  const end = parts.length === 2 ? parseCellRef(parts[1]) : start;
  if (end.row < start.row || end.col < start.col) {
    throw new Error(`A1 区域起止顺序不对：${ref}`);
  }
  return { start, end, ref: formatRangeRef(start, end) };
}

export function formatRangeRef(start: A1Cell, end: A1Cell): string {
  const a = cellRef(start.col, start.row);
  const b = cellRef(end.col, end.row);
  return a === b ? a : `${a}:${b}`;
}

/** 给定起点和行列跨度（含 1）生成区域 ref */
export function rangeRefFromSize(start: A1Cell, width: number, height: number): string {
  if (!Number.isInteger(width) || width < 1) throw new Error(`区域列数不合法：${width}`);
  if (!Number.isInteger(height) || height < 1) throw new Error(`区域行数不合法：${height}`);
  const end = { col: start.col + width - 1, row: start.row + height - 1 };
  if (end.col > MAX_COL) throw new Error(`区域超出最大列：${width}`);
  if (end.row > MAX_ROW) throw new Error(`区域超出最大行：${height}`);
  return formatRangeRef(start, end);
}

// ---------- 模型校验与布局描述 ----------

export const PIVOT_AGGS: readonly PivotAgg[] = ["sum", "count", "avg", "max", "min"];

const DEFAULT_CAPTION_PREFIX: Record<Lang, Record<PivotAgg, string>> = {
  "zh-CN": {
    sum: "求和项:",
    count: "计数项:",
    avg: "平均值项:",
    max: "最大值项:",
    min: "最小值项:",
  },
  "en-US": {
    sum: "Sum of ",
    count: "Count of ",
    avg: "Average of ",
    max: "Max of ",
    min: "Min of ",
  },
};

/**
 * 按界面语言生成默认值字段标题（规划 §3.2 / §5.2.2）。
 * PB-3/PB-4 新建透视表时必须用它填充 PivotValueSpec.caption，
 * 保证 dataField 始终带非空 name（WPS 在 refreshOnLoad 下会清空无名值字段标题）。
 */
export function defaultValueCaption(field: string, agg: PivotAgg, locale: Lang = "zh-CN"): string {
  if (typeof field !== "string" || !field.trim()) throw new Error("值字段字段名不能为空");
  const prefixes = DEFAULT_CAPTION_PREFIX[locale];
  if (!prefixes) throw new Error(`不支持的值字段标题语言：${String(locale)}`);
  const prefix = prefixes[agg];
  if (!prefix) throw new Error(`不支持的聚合方式：${String(agg)}`);
  return `${prefix}${field}`;
}

type PivotZone = "filters" | "rows" | "cols";

function cellHeaderText(v: PivotCellValue): string {
  if (v === null || v === undefined || v === "") return "";
  if (isPivotErrorCell(v)) return v.error;
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return String(v);
}

/** 从网格首行读字段名；空表头或重名直接报错 */
export function pivotFieldNames(grid: PivotGrid): string[] {
  if (!Array.isArray(grid) || grid.length === 0) throw new Error("源网格为空（至少要有表头行）");
  const header = grid[0];
  if (!Array.isArray(header) || header.length === 0) throw new Error("源网格首行没有表头");
  const names: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < header.length; i++) {
    const name = cellHeaderText(header[i]);
    if (name.trim() === "") throw new Error(`第 ${i + 1} 列表头为空`);
    if (seen.has(name)) throw new Error(`表头字段名重复：${name}`);
    seen.add(name);
    names.push(name);
  }
  return names;
}

/**
 * 紧凑布局的表头行数（location.firstDataRow）：
 * - 始终有 1 行行标签 / 列标签表头（F1、F2 样本 firstDataRow=1）；
 * - 有列字段时多 1 行列项（POI 样本行+列+1 值 firstDataRow=2）；
 * - 多个值字段时再多 1 行值字段标题（V 的 F3 夹具 firstDataRow=3）。
 */
export function pivotHeaderRowCount(spec: Pick<PivotSpec, "cols" | "values">): number {
  return 1 + (spec.cols.length > 0 ? 1 : 0) + (spec.values.length > 1 ? 1 : 0);
}

export function pivotLocationOffsets(spec: Pick<PivotSpec, "cols" | "values">): PivotLocationOffsets {
  return { firstHeaderRow: 1, firstDataRow: pivotHeaderRowCount(spec), firstDataCol: 1 };
}

export interface ValidatedPivot {
  fields: string[];
  /** 源字段名 → 列下标（0 起，对应源区域首行） */
  fieldIndex: Map<string, number>;
  sourceRange: A1Range;
  hostCell: A1Cell;
  headerRows: number;
}

/**
 * 校验创建描述与源网格是否自洽。抛出中文 Error，返回规范化后的字段顺序与引用。
 * 网格约定：grid[0] 为表头，grid.length / grid[0].length 必须与 source.ref 一致。
 */
export function validatePivotSpec(spec: PivotSpec, grid: PivotGrid): ValidatedPivot {
  if (!spec || typeof spec !== "object") throw new Error("透视表描述不能为空");
  if (spec.layout !== "compact") throw new Error(`v1 只支持紧凑布局（layout="compact"），收到：${String(spec.layout)}`);
  if (typeof spec.name !== "string" || !spec.name.trim()) throw new Error("透视表名称不能为空");
  if (spec.name.length > 255) throw new Error("透视表名称超过 255 个字符");

  if (!spec.source || typeof spec.source.sheet !== "string" || spec.source.sheet === "") {
    throw new Error("源工作表名不能为空");
  }
  if (!spec.host || typeof spec.host.sheet !== "string" || spec.host.sheet === "") {
    throw new Error("宿主工作表名不能为空");
  }
  const sourceRange = parseRangeRef(spec.source.ref);
  const hostCell = parseCellRef(spec.host.cell);

  const fields = pivotFieldNames(grid);
  const fieldIndex = new Map<string, number>();
  fields.forEach((name, i) => fieldIndex.set(name, i));

  const rangeWidth = sourceRange.end.col - sourceRange.start.col + 1;
  const rangeHeight = sourceRange.end.row - sourceRange.start.row + 1;
  if (grid.length !== rangeHeight) {
    throw new Error(`源网格行数（${grid.length}，含表头）与源区域 ${sourceRange.ref} 的 ${rangeHeight} 行不一致`);
  }
  if (fields.length !== rangeWidth) {
    throw new Error(`源网格列数（${fields.length}）与源区域 ${sourceRange.ref} 的 ${rangeWidth} 列不一致`);
  }
  if (grid.length < 2) throw new Error("源区域至少要有表头行和一行数据");
  for (let r = 1; r < grid.length; r++) {
    const row = grid[r];
    if (!Array.isArray(row)) throw new Error(`源网格第 ${r + 1} 行不是数组`);
    if (row.length > fields.length) {
      throw new Error(`源网格第 ${r + 1} 行有 ${row.length} 列，超过表头的 ${fields.length} 列`);
    }
  }

  const zones: PivotZone[] = ["filters", "rows", "cols"];
  const zoneOf = new Map<string, PivotZone>();
  // 计算字段（PV2-7）：名称唯一且不撞源字段、公式过受限求值器（白名单/引用/循环）；
  // 校验文案走 checkCalcFields 的 i18n（面板即时校验与这里同一份口径）
  const rawCalcFields = (spec as { calcFields?: unknown }).calcFields;
  if (rawCalcFields !== undefined && !Array.isArray(rawCalcFields)) {
    throw new Error("calcFields 必须是数组");
  }
  const calcFields = (rawCalcFields as PivotCalcFieldSpec[] | undefined) ?? [];
  // 文案固定 zh-CN：与 validatePivotSpec 其余错误文案同一族（面板即时校验走自己的 lang 调 checkCalcFields）
  const calcErr = calcFields.length ? checkCalcFields(calcFields, fields, "zh-CN") : null;
  if (calcErr) throw new Error(calcErr);
  const calcNames = new Set<string>(calcFields.map((c) => c.name));
  const checkZone = (zone: PivotZone, list: unknown): void => {
    if (!Array.isArray(list)) throw new Error(`${zone} 必须是字段名数组`);
    const seen = new Set<string>();
    for (const item of list) {
      if (typeof item !== "string") throw new Error(`${zone} 里的字段名必须是字符串`);
      // 计算字段先判（它不在源表头 fieldIndex 里；报「只能放值区」而不是「字段不存在」）
      if (calcNames.has(item)) throw new Error(`计算字段「${item}」只能放在值区（不支持行 / 列 / 筛选）`);
      if (!fieldIndex.has(item)) throw new Error(`${zone} 引用了不存在的字段：${item}`);
      if (seen.has(item)) throw new Error(`${zone} 里的字段重复：${item}`);
      seen.add(item);
      const prev = zoneOf.get(item);
      if (prev && prev !== zone) throw new Error(`字段 ${item} 同时出现在 ${prev} 和 ${zone}`);
      zoneOf.set(item, zone);
    }
  };
  for (const zone of zones) checkZone(zone, spec[zone]);

  if (!Array.isArray(spec.values) || spec.values.length < 1) {
    throw new Error("值字段至少要有 1 个");
  }
  if (spec.values.length > 3) throw new Error("v1 最多支持 3 个值字段");
  for (const v of spec.values) {
    if (!v || typeof v.field !== "string" || (!fieldIndex.has(v.field) && !calcNames.has(v.field))) {
      throw new Error(`值字段引用了不存在的字段：${v?.field}`);
    }
    if (!PIVOT_AGGS.includes(v.agg)) throw new Error(`不支持的聚合方式：${String(v.agg)}`);
    if (typeof v.caption !== "string" || !v.caption.trim()) {
      throw new Error(`值字段 ${v.field} 的标题不能为空`);
    }
    if (v.showDataAs !== undefined && !PIVOT_SHOW_DATA_AS.includes(v.showDataAs)) {
      throw new Error(`不支持的值显示方式：${String(v.showDataAs)}`);
    }
    if (v.showDataAs === "difference") {
      // 「差异」档必须有基准字段与基准项，且基准字段在行/列轴上（差异沿轴找基准格）
      if (typeof v.baseField !== "string" || !fieldIndex.has(v.baseField) || (!spec.rows.includes(v.baseField) && !spec.cols.includes(v.baseField))) {
        throw new Error(`值字段 ${v.field} 的差异档基准字段必须是行/列字段（收到：${String(v.baseField)}）`);
      }
      if (typeof v.baseItem !== "string" || v.baseItem.trim() === "") {
        throw new Error(`值字段 ${v.field} 的差异档缺少基准项`);
      }
    }
  }

  for (const key of ["rowSubtotals", "rowGrandTotals", "colGrandTotals"] as const) {
    if (typeof spec[key] !== "boolean") throw new Error(`${key} 必须是布尔值`);
  }

  // PV2-8 字段分组：只在行/列轴上的字段、参数自洽、不重复
  if (spec.grouping !== undefined) {
    if (!Array.isArray(spec.grouping)) throw new Error("grouping 必须是数组");
    const groupedSeen = new Set<string>();
    for (const g of spec.grouping) {
      if (!g || typeof g !== "object") throw new Error("grouping 条目必须是对象");
      if (typeof g.field !== "string" || !fieldIndex.has(g.field)) {
        throw new Error(`分组引用了不存在的字段：${g?.field}`);
      }
      if (groupedSeen.has(g.field)) throw new Error(`字段重复分组：${g.field}`);
      groupedSeen.add(g.field);
      if (!spec.rows.includes(g.field) && !spec.cols.includes(g.field)) {
        throw new Error(`分组字段必须在行或列轴上：${g.field}`);
      }
      if (spec.filters.includes(g.field)) throw new Error(`分组字段不能同时在筛选区：${g.field}`);
      if (g.kind !== "numeric" && g.kind !== "date") throw new Error(`分组类型必须是 numeric 或 date：${String(g.kind)}`);
      if (g.kind === "numeric") {
        if (typeof g.start !== "number" || !Number.isFinite(g.start)) throw new Error(`字段 ${g.field} 的数值分组起点必须是有限数`);
        if (typeof g.end !== "number" || !Number.isFinite(g.end)) throw new Error(`字段 ${g.field} 的数值分组上限必须是有限数`);
        if (typeof g.interval !== "number" || !Number.isFinite(g.interval) || g.interval <= 0) {
          throw new Error(`字段 ${g.field} 的数值分组步长必须大于 0`);
        }
        if (g.end < g.start) throw new Error(`字段 ${g.field} 的数值分组上限（${g.end}）不能小于起点（${g.start}）`);
      } else if (!g.by || !["days", "months", "quarters", "years"].includes(g.by)) {
        throw new Error(`字段 ${g.field} 的日期分组档位不合法：${String(g.by)}`);
      }
    }
  }

  // ④1 标签排序：行/列轴上的字段、方向合法、不重复
  if (spec.sorts !== undefined) {
    if (!Array.isArray(spec.sorts)) throw new Error("sorts 必须是数组");
    const sortSeen = new Set<string>();
    for (const s of spec.sorts) {
      if (!s || typeof s !== "object") throw new Error("sorts 条目必须是对象");
      if (typeof s.field !== "string" || !fieldIndex.has(s.field)) {
        throw new Error(`排序引用了不存在的字段：${s?.field}`);
      }
      if (!spec.rows.includes(s.field) && !spec.cols.includes(s.field)) {
        throw new Error(`排序字段必须在行或列轴上：${s.field}`);
      }
      if (s.dir !== "asc" && s.dir !== "desc") throw new Error(`字段 ${s.field} 的排序方向必须是 asc 或 desc：${String(s.dir)}`);
      if (sortSeen.has(s.field)) throw new Error(`字段重复排序：${s.field}`);
      sortSeen.add(s.field);
    }
  }

  // ④2 行/列项筛选：键都在行/列轴上、值是字符串数组
  if (spec.fieldFilters !== undefined) {
    if (!spec.fieldFilters || typeof spec.fieldFilters !== "object" || Array.isArray(spec.fieldFilters)) {
      throw new Error("fieldFilters 必须是对象（字段名 → 选中项标签数组）");
    }
    for (const [field, sel] of Object.entries(spec.fieldFilters)) {
      if (!fieldIndex.has(field)) throw new Error(`项筛选引用了不存在的字段：${field}`);
      if (!spec.rows.includes(field) && !spec.cols.includes(field)) {
        throw new Error(`项筛选字段必须在行或列轴上：${field}`);
      }
      if (!Array.isArray(sel) || sel.some((s) => typeof s !== "string")) {
        throw new Error(`字段 ${field} 的项筛选必须是字符串数组`);
      }
    }
  }

  return { fields, fieldIndex, sourceRange, hostCell, headerRows: pivotHeaderRowCount(spec) };
}
