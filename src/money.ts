/**
 * 数值单位：把金额按数量级换成“万/亿”（中文）或 K/M/B（英文）显示。
 *
 * 为什么单独成一个模块：单位后缀和缩放倍数是**一对**，必须同源。2026-12-04 差点犯的错——
 * 只把后缀「万」改成 "K" 而保留 ÷10000，显示就会写成 `1.2K` 但实际是 12000÷10000=1.2，
 * 数字差一个数量级，看上去对、实际全错。所以后缀和倍数在这里绑在一起给。
 *
 * 中文：元 / 万元 / 亿元（万的 10^4、亿的 10^8，是中文习惯）
 * 英文：K / M / B（10^3 / 10^6 / 10^9，是英文习惯）
 *
 * 注意区分**显示**和**协议**：
 *  - 这里是显示用的档位。写入 Excel 的数字格式码（如 '#,##0,"万"'）、AI 参数里的 "万元"/"亿元"
 *    **不经过这里**，那些是协议，保持不动（见 features/formatHelpers.ts、features/chartWizard.ts）。
 */
import { getLang } from "./i18n";

export interface UnitScale {
  /** 缩放倍数 */
  div: number;
  /** 接在数字后面的后缀（元 / 万 / 亿 / K / M / B；基础档为空串） */
  suffix: string;
  /** 给底栏这类地方用的带基数词（元 / 万元 / 亿元 / K / M / B） */
  label: string;
}

/** 中文档位：元 / 万 / 亿 */
const ZH_STEPS: { min: number; scale: UnitScale }[] = [
  { min: 1e8, scale: { div: 1e8, suffix: "亿", label: "亿元" } },
  { min: 1e4, scale: { div: 1e4, suffix: "万", label: "万元" } },
  { min: 0, scale: { div: 1, suffix: "", label: "元" } },
];

/** 英文档位：K / M / B */
const EN_STEPS: { min: number; scale: UnitScale }[] = [
  { min: 1e9, scale: { div: 1e9, suffix: "B", label: "B" } },
  { min: 1e6, scale: { div: 1e6, suffix: "M", label: "M" } },
  { min: 1e3, scale: { div: 1e3, suffix: "K", label: "K" } },
  { min: 0, scale: { div: 1, suffix: "", label: "" } },
];

/** 按当前界面语言和数值大小，挑最合适的档位。value 取绝对值判断量级，符号不影响选择。 */
export function pickUnit(value: number): UnitScale {
  const abs = Math.abs(Number(value) || 0);
  const steps = getLang() === "en-US" ? EN_STEPS : ZH_STEPS;
  return steps.find((s) => abs >= s.min)!.scale;
}

/** 图表轴单位的固定档位：中文 wan=万 / yi=亿；英文 wan=K / yi=B（图表只有这两档，沿用原枚举） */
export function fixedUnit(format: "raw" | "wan" | "yi" | "percent"): UnitScale {
  const en = getLang() === "en-US";
  if (format === "wan") return en ? { div: 1e3, suffix: "K", label: "K" } : { div: 1e4, suffix: "万", label: "万元" };
  if (format === "yi") return en ? { div: 1e9, suffix: "B", label: "B" } : { div: 1e8, suffix: "亿", label: "亿元" };
  return { div: 1, suffix: "", label: en ? "" : "元" };
}

/** 金额按当前语言格式化（带千分位、固定小数位）：用于底栏、汇总表等直接给用户看的地方 */
export function formatMoney(value: number, decimals = 2): string {
  const u = pickUnit(value);
  const v = Number(value) / u.div;
  const s = v.toLocaleString(getLang(), { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return u.suffix ? `${s} ${u.suffix}` : s;
}
