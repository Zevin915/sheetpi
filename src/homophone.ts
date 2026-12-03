/**
 * 近音匹配（2026-12-03 第二批 V2）：语音识别把“账龄段”写成“藏林段 / 降临段”，字不对但读音对。
 * 用表头（字段名）当词典，把用户说的话按拼音比一遍；命中就把“我理解为 X”告诉用户。
 * 纯函数，有单测。
 */
import { pinyin } from "pinyin-pro";

type Syl = { full: string; sm: string; ym: string };

/** 一句话 → 每个汉字的音节（忽略非汉字）；英文 / 数字原样保留成单字符音节 */
export function toSyllables(text: string): Syl[] {
  const out: Syl[] = [];
  const t = String(text ?? "").replace(/\s+/g, "");
  for (const ch of t) {
    if (/[\u4e00-\u9fff]/.test(ch)) {
      const py = pinyin(ch, { toneType: "none", type: "array" })[0] ?? "";
      // 声母表（zh/ch/sh 在前，避免被 z/c/s 抢）
      const m = py.match(/^(zh|ch|sh|b|p|m|f|d|t|n|l|g|k|h|j|q|x|r|z|c|s|y|w)(.*)$/);
      out.push({ full: py, sm: m ? m[1] : "", ym: m ? m[2] : py });
    } else if (/[a-z0-9]/i.test(ch)) {
      out.push({ full: ch.toLowerCase(), sm: ch.toLowerCase(), ym: "" });
    }
  }
  return out;
}

/** 两个音节像不像（0–1）。全同 = 1；只差一处（声母或韵母）按相近程度给分 */
function syllableSim(a: Syl, b: Syl): number {
  if (a.full === b.full) return 1;
  if (a.sm === b.sm && a.ym === b.ym) return 1;
  const sameSm = a.sm === b.sm, sameYm = a.ym === b.ym;
  if (sameSm && !sameYm) return nearYm(a.ym, b.ym) ? 0.9 : 0.4;
  if (!sameSm && sameYm) return nearSm(a.sm, b.sm) ? 0.9 : 0.4;
  // 声母韵母都不同：两组都相近才算（语音识别最常见的错就是两处都偏一点）
  return nearSm(a.sm, b.sm) && nearYm(a.ym, b.ym) ? 0.8 : 0;
}

/** 韵母相近：前后鼻音（an/ang、en/eng、in/ing）、带不带介音（a/ia/ua、ang/iang/uang）、相近元音 */
function nearYm(x: string, y: string): boolean {
  if (x === y) return true;
  const nose = (v: string) => v.replace(/ng$/, "n");          // ang→an、eng→en、ing→in
  const medial = (v: string) => v.replace(/^[iu]/, "");        // iang→ang、uan→an、ia→a
  return nose(x) === nose(y) || medial(x) === medial(y) || (medial(nose(x)) === medial(nose(y)) && medial(x).length > 0);
}
/** 声母相近：卷舌 / 平舌 / 腭化是一组（zh-z-j、ch-c-q、sh-s-x），n-l、f-h 各一组 */
function nearSm(x: string, y: string): boolean {
  if (x === y) return true;
  const grp = (v: string) => (/^(zh|z|j)$/.test(v) ? "A" : /^(ch|c|q)$/.test(v) ? "B" : /^(sh|x|s)$/.test(v) ? "C" : /^(n|l)$/.test(v) ? "D" : /^(f|h)$/.test(v) ? "E" : v);
  return grp(x) === grp(y);
}

export type HomophoneHit = { name: string; score: number };

/**
 * 在候选名里找和 query 读音最像的。返回按分数排序的命中（只保留 ≥ minScore 的）。
 * 规则：字数必须相同（语音识别不会多字少字，只会换同音字）；整体平均分 ≥ minScore。
 * 用户说的是某个字段名的一部分（“账龄”对“账龄段”）时，也按前缀 / 包含比一次，分数打八折。
 */
export function matchByPinyin(query: string, names: string[], minScore = 0.75): HomophoneHit[] {
  const q = toSyllables(query);
  if (q.length < 2) return [];
  const hits: HomophoneHit[] = [];
  for (const raw of names) {
    const name = String(raw ?? "").trim();
    if (!name) continue;
    const n = toSyllables(name);
    if (!n.length) continue;
    let best = 0;
    // 整词（字数相同）
    if (n.length === q.length) best = avg(q.map((s, i) => syllableSim(s, n[i])));
    // 用户说的更长（识别多带了字）：拿 name 在 q 里滑窗
    if (best < minScore && q.length > n.length && n.length >= 2) {
      for (let off = 0; off + n.length <= q.length; off++) best = Math.max(best, avg(n.map((s, i) => syllableSim(s, q[off + i]))) * 0.9);
    }
    // 用户说的更短（“账龄”对“账龄段”）：拿 q 在 name 里滑窗
    if (best < minScore && n.length > q.length) {
      for (let off = 0; off + q.length <= n.length; off++) best = Math.max(best, avg(q.map((s, i) => syllableSim(s, n[off + i]))) * 0.8);
    }
    if (best >= minScore) hits.push({ name, score: Math.round(best * 100) / 100 });
  }
  return hits.sort((a, b) => b.score - a.score);
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** 整句里把近音片段替换成正确字段名：返回 { text, fixes:[{from,to}] }。只替换有把握（唯一命中、分数够高）的 */
export function correctByPinyin(text: string, names: string[], minScore = 0.75): { text: string; fixes: { from: string; to: string }[] } {
  const fixes: { from: string; to: string }[] = [];
  let out = String(text ?? "");
  // 按字段名长度从长到短试，避免短名先吃掉长名的一部分
  const sorted = [...names].map((n) => String(n ?? "").trim()).filter((n) => n.length >= 2).sort((a, b) => b.length - a.length);
  for (const name of sorted) {
    if (out.includes(name)) continue;   // 字本来就是对的不动
    // 在 out 里找长度和 name 相同（或 name 长度 ±1）的片段，近音就换
    const n = toSyllables(name).length;
    const chars = [...out.replace(/\s+/g, "")];
    for (let i = 0; i + n <= chars.length; i++) {
      const seg = chars.slice(i, i + n).join("");
      if (!/[\u4e00-\u9fff]/.test(seg)) continue;
      const s = matchByPinyin(seg, [name], minScore);
      if (s.length === 1 && s[0].score >= minScore) { fixes.push({ from: seg, to: name }); out = out.replace(seg, name); break; }
    }
  }
  return { text: out, fixes };
}
