/**
 * 单元格地址的几个纯函数：列字母、A1 区域、整行 / 整列写法、行高列宽该改哪个。
 * 单独放一个不依赖表格引擎的模块——Node 测试可以直接导入（appHelpers 会把引擎和 DOM 依赖带进来）。
 * appHelpers 原样转发这几个函数，别处的导入不用改。函数体是从 appHelpers 原样搬过来的。
 */

export function parseColSpan(text: string): [number, number] | null {
  const m = text.replace(/\$/g, "").match(/^([A-Za-z]+)(?::([A-Za-z]+))?$/);
  if (!m) return null;
  const idx = (t: string) => { let n = 0; for (const ch of t.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  const a = idx(m[1]);
  const b = m[2] ? idx(m[2]) : a;
  return [Math.min(a, b), Math.max(a, b)];
}

export function parseRowSpan(text: string): [number, number] | null {
  const m = text.replace(/\$/g, "").match(/^(\d+)(?::(\d+))?$/);
  if (!m) return null;
  const a = Number(m[1]) - 1;
  const b = m[2] ? Number(m[2]) - 1 : a;
  return [Math.min(a, b), Math.max(a, b)];
}

/**
 * 调行高还是调列宽：明说了就按明说的（接受 height / width 这类同义写法）；
 * 没说就按 range 的写法判断——纯数字（17:17、3）是行，纯字母（A:AN、C）是列。
 * A1 写法（A5:C5）和 all 两种都说得通，判断不了返回 null，由调用方要求说清楚。
 *
 * 以前的做法是没说就默认按列：整行写法 17:17 先被入口的预处理展开成 A17:C17，
 * 再按列解析，结果把 A–C 三列的列宽改了，还回“成功”。
 */
export function inferResizeTarget(rangeText: string, target?: any): "row" | "col" | null {
  const t = String(target ?? "").trim().toLowerCase();
  if (["row", "rows", "height", "行", "行高"].includes(t)) return "row";
  if (["col", "cols", "column", "columns", "width", "列", "列宽"].includes(t)) return "col";
  if (t) return null; // 传了但不认识的值：不能当成没传，免得悄悄改错对象
  const raw = String(rangeText ?? "").replace(/\$/g, "").replace(/\s+/g, "");
  if (raw.toLowerCase() === "all") return null; // 全部行还是全部列：必须明说
  if (parseRowSpan(raw)) return "row";
  // 列字母最多 3 个（XFD 是最后一列）：再长的“字母”其实是 all、auto 这类词，不能当成列名
  if (/^[A-Za-z]{1,3}(?::[A-Za-z]{1,3})?$/.test(raw) && parseColSpan(raw)) return "col";
  return null;
}

export function parseA1Range(text: string): { row: number; col: number; rows: number; cols: number } | null {
  const m = text.trim().replace(/\$/g, "").replace(/^[^!]*!/, "").match(/^([A-Za-z]+)(\d+)(?::([A-Za-z]+)(\d+))?$/);
  if (!m) return null;
  const cv = (s: string) => [...s.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const c0 = cv(m[1]), r0 = Number(m[2]) - 1;
  const c1 = m[3] ? cv(m[3]) : c0, r1 = m[4] ? Number(m[4]) - 1 : r0;
  if (c1 < c0 || r1 < r0) return null;
  return { row: r0, col: c0, rows: r1 - r0 + 1, cols: c1 - c0 + 1 };
}

export function colLetter(n: number): string {
  let s = "";
  n += 1;
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}

// —— 从 appHelpers 原样搬来（2026-12-14 QA 15：date-extract 的纯函数分析器要用它，
// appHelpers 顶层拖着引擎进不了 Node 测试）——
export function parseDateCell(v: any): Date | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (typeof v === "number") {
    // Excel 序列日期（约 1900-2099）
    if (v >= 20000 && v < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
      return isNaN(d.getTime()) ? null : d;
    }
    const s = String(v);
    if (/^\d{8}$/.test(s)) {
      const y = Number(s.slice(0, 4)), m = Number(s.slice(4, 6)), d = Number(s.slice(6, 8));
      if (y >= 1900 && y <= 2999 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        const dt = new Date(y, m - 1, d);
        if (dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d) return dt;
      }
    }
    if (/^\d{6}$/.test(s)) {
      const y = Number(s.slice(0, 4)), m = Number(s.slice(4, 6));
      if (y >= 1900 && y <= 2999 && m >= 1 && m <= 12) return new Date(y, m - 1, 1);
    }
    if (/^\d{4}$/.test(s)) {
      const y = Number(s);
      if (y >= 1900 && y <= 2999) return new Date(y, 0, 1);
    }
    return null;
  }
  if (typeof v === "string") {
    const t = v.trim();
    if (!t) return null;
    let m = t.match(/^(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2})日?)?$/);
    if (!m) m = t.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) {
      const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3] ?? 1);
      if (y >= 1900 && y <= 2999 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        const dt = new Date(y, mo - 1, d);
        if (dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d) return dt;
      }
      return null;
    }
    if (/^\d{6}$/.test(t)) {
      const y = Number(t.slice(0, 4)), mo = Number(t.slice(4, 6));
      if (y >= 1900 && y <= 2999 && mo >= 1 && mo <= 12) return new Date(y, mo - 1, 1);
      return null;
    }
    if (/^\d{4}$/.test(t)) {
      const y = Number(t);
      return y >= 1900 && y <= 2999 ? new Date(y, 0, 1) : null;
    }
    const ts = Date.parse(t);
    if (!isNaN(ts)) return new Date(ts);
    return null;
  }
  return null;
}
