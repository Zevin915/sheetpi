// 纯函数：文本数字规范化（无 DOM 依赖，便于单测）
const FULL_WIDTH: Record<string, string> = {
  "０": "0", "１": "1", "２": "2", "３": "3", "４": "4",
  "５": "5", "６": "6", "７": "7", "８": "8", "９": "9",
  "．": ".", "－": "-", "＋": "+", "，": "", "。": ".",
};

export function normalizeNumericText(raw: string): { value: number; percent?: boolean } | null {
  if (typeof raw !== "string" || raw === "") return null;
  let s = "";
  for (const ch of raw) {
    if (ch in FULL_WIDTH) s += FULL_WIDTH[ch];
    else s += ch;
  }
  s = s.replace(/[\s\u00A0\u3000]/g, "");
  s = s.replace(/^[￥¥$€£]/, "");
  let percent = false;
  if (s.endsWith("%")) { percent = true; s = s.slice(0, -1); }
  // 千分位：仅当格式符合 1,234,567 时去掉逗号
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, "");
  if (!/^-?\d*\.?\d+([eE][+-]?\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!isFinite(n)) return null;
  return { value: percent ? n / 100 : n, percent };
}
