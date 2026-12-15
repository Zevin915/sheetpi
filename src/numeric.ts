// 纯函数：文本数字规范化（无 DOM 依赖，便于单测）
const FULL_WIDTH: Record<string, string> = {
  "０": "0", "１": "1", "２": "2", "３": "3", "４": "4",
  "５": "5", "６": "6", "７": "7", "８": "8", "９": "9",
  "．": ".", "－": "-", "＋": "+", "，": "", "。": ".",
  "（": "(", "）": ")",
};

export function normalizeNumericText(raw: string): { value: number; percent?: boolean } | null {
  if (typeof raw !== "string" || raw === "") return null;
  let s = "";
  for (const ch of raw) {
    if (ch in FULL_WIDTH) s += FULL_WIDTH[ch];
    else s += ch;
  }
  s = s.replace(/[\s\u00A0\u3000]/g, "");
  // 会计负数括号：(1,234.56)、(12%)、（123）——括号里必须还是能规范成数字的串，否则保持文本
  const wrap = /^\((.*)\)$/.exec(s);
  let inner = wrap ? wrap[1] : s;
  inner = inner.replace(/^[￥¥$€£]/, "");
  // 元后缀（中文财务常见「4567.89元」「3元」）：只在串尾去一次，去掉后得是数字才转
  inner = inner.replace(/元$/, "");
  let percent = false;
  if (inner.endsWith("%")) { percent = true; inner = inner.slice(0, -1); }
  // 千分位：仅当格式符合 1,234,567 时去掉逗号
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(inner)) inner = inner.replace(/,/g, "");
  if (!/^-?\d*\.?\d+([eE][+-]?\d+)?$/.test(inner)) return null;
  // 编号保护（与 files.ts 的 csvCellToNumber 对齐）：身份证/手机号/卡号/前导零编号保留文本，
  // 否则 "110101199001011234"→…1230 精度丢失、"00123"→123 丢前导零
  const body = inner.replace(/^[+-]/, "").replace(/[eE][+-]?\d+$/, "");
  const intPart = body.split(".")[0];
  if (intPart.startsWith("0") && intPart.length > 1) return null;
  if (!body.includes(".") && intPart.length >= 11) return null;
  if (body.replace(".", "").length >= 16) return null;
  const n = Number(inner);
  if (!isFinite(n)) return null;
  const value = (wrap ? -n : n) / (percent ? 100 : 1);
  return { value, percent: percent || undefined };
}

/**
 * 编号型数字串（纯函数，单测入口）：去掉首尾空白后是纯整数（允许正负号），且满足其一：
 * 位数 ≥ 11；或位数 ≥ 2 且以 0 开头（前导零）。手机号 / 身份证 / 卡号 / 前导零编号都落在这两条里。
 * text2num 的 normalizeNumericText（上面）和 write-range 的文本保留通道共用同一套判定（QA 05），
 * 不许写两份——两处口径不一致时，写入保留为文本的格会被 text2num 又转回数字。
 */
export function isIdLikeNumberText(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const s = raw.trim();
  if (!/^[+-]?\d+$/.test(s)) return false;
  const digits = s.replace(/^[+-]/, "");
  if (digits.length >= 11) return true;
  return digits.length >= 2 && digits.startsWith("0");
}

/** 日期 / 年月 / 日期时间格式（yyyy-mm-dd、yyyy"年"m"月"、m/d/yyyy hh:mm 这类）。
 *  这种列的原始值是一串四万多的序列号，当数值系列画出来没有意义，所以默认不自动选进数值系列，
 *  而是当成分类（横轴是日期、纵轴是金额，是最常见的图）；手动指定它时照常取值。
 *  （原在 charts.ts；2026-12-15 字符转文字也要用它跳过日期格——charts 拖着 Univer UI 包，
 *  Node 里跑不起来，纯判定统一放本模块，charts 原地转出。） */
export function isDateNumberFormat(pattern: string | undefined): boolean {
  if (!pattern) return false;
  // 去掉 [$-804]、[Red]、[>=100] 这类修饰 / 条件段和引号里的文字；[h]、[m]、[s] 是累计时长，要留着
  const plain = String(pattern).split(";")[0].replace(/\[(?![hms]\])[^\]]*\]/gi, "").replace(/"[^"]*"/g, "");
  return /[yd]/i.test(plain) || (/m/i.test(plain) && !/h/i.test(plain));
}
