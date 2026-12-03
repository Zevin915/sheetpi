/**
 * AI 设格式时的口语 → Univer 格式（2026-12-03 第一批：把“数字格式 / 边框 / 字体族 / 删除线”接进 AI 任务）。
 * 纯函数，有单测。
 */

/** 常见口语 / 别名 → Excel 数字格式码。直接给格式码（含 0 # . % , y m d 之类）也认 */
const NUM_FORMATS: Record<string, string> = {
  "百分比": "0%", "百分数": "0%", "percent": "0%", "percentage": "0%", "%": "0%",
  "百分比2位": "0.00%", "百分比两位": "0.00%", "精确百分比": "0.00%",
  "千分位": "#,##0", "千分位2位": "#,##0.00", "千分位两位": "#,##0.00", "千位分隔": "#,##0",
  "thousands": "#,##0", "comma": "#,##0", "number": "#,##0.00", "数值": "#,##0.00", "两位小数": "0.00",
  "整数": "0", "万元": '#,##0,"万"', "亿": '#,##0.00,,"亿"', "元": '"¥"#,##0.00', "人民币": '"¥"#,##0.00', "货币": '"¥"#,##0.00',
  "日期": "yyyy-mm-dd", "年月日": "yyyy-mm-dd", "date": "yyyy-mm-dd", "年月": "yyyy-mm", "yyyy-mm-dd": "yyyy-mm-dd", "yyyy/mm/dd": "yyyy/mm/dd",
  "文本": "@", "text": "@", "常规": "General", "general": "General", "通用": "General",
};

/** 把“百分比 / 千分位 / 万元 …”或格式码归一成 Excel 格式码；认不出返回 null */
export function normalizeNumberFormat(input: string): string | null {
  const raw = String(input ?? "").trim();
  if (!raw) return null;
  const key = raw.toLowerCase().replace(/\s+/g, "");
  if (NUM_FORMATS[key]) return NUM_FORMATS[key];
  // 带数字的“百分比 1 位”“千分位 1 位”这类：按位数生成
  let m = key.match(/^(?:百分比|percent|百分数)(\d)位?$/) ?? key.match(/^(\d)位(?:小数)?百分比$/);
  if (m) return "0" + (Number(m[1]) > 0 ? "." + "0".repeat(Number(m[1])) : "") + "%";
  m = key.match(/^(?:千分位|千位分隔|thousands|comma)(\d)位?$/);
  if (m) return "#,##0" + (Number(m[1]) > 0 ? "." + "0".repeat(Number(m[1])) : "");
  // 本身就像格式码（只含格式码字符且含占位符）
  if (/^[0#.,%yy_mmdd\/"¥@ ;\-]+$/.test(raw) && /[0#]/.test(raw) && !/^general$/i.test(raw)) return raw;
  if (/^general$/i.test(raw)) return "General";
  if (raw === "@" ) return "@";
  return null;
}

export type BorderSpec = boolean | { all?: boolean | string; t?: boolean | string; top?: boolean | string; r?: boolean | string; right?: boolean | string; b?: boolean | string; bottom?: boolean | string; l?: boolean | string; left?: boolean | string };

/** 边框线型：口语 → Univer 的 BorderStyleTypes 值 */
const BORDER_STYLES: Record<string, string> = { thin: "thin", 细: "thin", 细线: "thin", medium: "medium", 中: "medium", 中等: "medium", thick: "thick", 粗: "thick", 粗线: "thick", double: "double", 双线: "double", dashed: "dashed", 虚线: "dashed", dotted: "dotted", 点线: "dotted", none: "none", 无: "none" };
export function normalizeBorderStyle(s: any): string {
  const k = String(s ?? "thin").trim().toLowerCase();
  return BORDER_STYLES[k] ?? (Object.values(BORDER_STYLES).includes(k) ? k : "thin");
}

/** 把 border 参数拆成 { 边: 线型|无 }。边用 t/r/b/l */
export function expandBorder(spec: BorderSpec, style: any): { t: string | null; r: string | null; b: string | null; l: string | null } {
  const st = normalizeBorderStyle(style);
  const none = (v: any) => (v === false || v === "none" || v === "无" || v == null ? null : typeof v === "string" ? normalizeBorderStyle(v) : st);
  if (typeof spec === "boolean") { const v = spec ? st : null; return { t: v, r: v, b: v, l: v }; }
  const o = spec as any;
  const all = o.all != null ? none(o.all) : undefined;
  const pick = (...keys: string[]) => { for (const k of keys) if (o[k] != null) return none(o[k]); return all; };
  const r = (x: any) => (x === undefined ? null : x);
  return { t: r(pick("t", "top")), r: r(pick("r", "right")), b: r(pick("b", "bottom")), l: r(pick("l", "left")) };
}

/** Univer 的 BorderType 是字符串（2026-12-03 从运行中的 api.Enum.BorderType 核对） */
export const BORDER_TYPE: Record<string, string> = { t: "top", r: "right", b: "bottom", l: "left", all: "all" };
/** 线型 → Univer BorderStyleTypes 数值（从运行中的 api.Enum.BorderStyleTypes 核对：dotted=3、dashed=4、double=7、medium=8、thick=13） */
export const BORDER_STYLE_NUM: Record<string, number> = { none: 0, thin: 1, hair: 2, dotted: 3, dashed: 4, "dash_dot": 5, "dash_dot_dot": 6, double: 7, medium: 8, medium_dashed: 9, medium_dash_dot: 10, medium_dash_dot_dot: 11, slant_dash_dot: 12, thick: 13 };
export function borderStyleNum(s: string | null): number {
  if (!s) return 0;
  return BORDER_STYLE_NUM[s] ?? 1;
}
