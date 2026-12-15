// 批量区域操作 · 分组重映射的穷举核对（docs/verify-20261215-batch-ops.md §7 的证据与复核工具）。
// 运行：pnpm tsx scripts/verify-batch-ops-remap.ts        （默认 14 行、组 1-5 行、被挪带 1-3 行、所有落点，共约 3 万种）
//       REMAP_ROWS=20 REMAP_MAX_GC=8 REMAP_MAX_N=4 pnpm tsx scripts/verify-batch-ops-remap.ts   （想跑更大就调这三个环境变量）
//
// 判据（与实现无关，直接由「行置换」推出来）：
//   ① 分组的每一行按行置换映射之后仍然连续（有唯一正确答案）时，remapGroupForLineMove 必须原样返回这段区间；
//   ② 这种情形下「正向再反向」（撤销发的就是反向的 move mutation）要回到原区间；
//   ③ 分组被带走一部分（映射后不连续、没有唯一正确答案）时，留下的那段不短于其它段
//      （§7.7 的 N9：按「最靠上的一段」选，会在往上挪时只剩被带走的小段）。
// 任何一条不满足 → exit 1。
//
// 行置换的口径和引擎一致：把 [s, s+n) 挪到插入位置 t（「移到它前面」），落点 f = t <= s ? t : t - n；
// 夹在源和落点之间的行整体 ± n。
import { remapGroupForLineMove } from "../src/features/batchOps";

type RC = { start: number; count: number };

const ROWS = Number(process.env.REMAP_ROWS ?? 14);
const MAX_GC = Number(process.env.REMAP_MAX_GC ?? 5);
const MAX_N = Number(process.env.REMAP_MAX_N ?? 3);

/** 行置换：r → 新行号。 */
function permOf(s: number, n: number, t: number) {
  const f = t <= s ? t : t - n;
  return (r: number): number =>
    r >= s && r < s + n ? r - s + f
      : t <= s ? (r >= t && r < s ? r + n : r)
        : (r >= s + n && r < t ? r - n : r);
}

/** 分组的行映射后的升序结果。 */
function mappedRows(start: number, count: number, s: number, n: number, t: number): number[] {
  const perm = permOf(s, n, t);
  const out: number[] = [];
  for (let r = start; r < start + count; r++) out.push(perm(r));
  return out.sort((a, b) => a - b);
}

/** 升序映射结果里的各段连续区间。 */
function runsOf(mapped: number[]): RC[] {
  const out: RC[] = [];
  let i = 0;
  while (i < mapped.length) {
    let j = i;
    while (j + 1 < mapped.length && mapped[j + 1] === mapped[j] + 1) j++;
    out.push({ start: mapped[i], count: j - i + 1 });
    i = j + 1;
  }
  return out;
}

/**
 * 参照实现：只用来给「映射后不连续」的情形做对照（那类情形没有唯一正确答案）。
 * 分组有一部分被带走时留最长的一段（并列取含分组原首行映射位置的那段，再并列取最靠上的）——
 * 2026-12-16 协调者裁定的口径；在此之前参照实现写的是「留最靠上的一段」，就是 N9 的来源。
 */
export function remapRef(start: number, count: number, s: number, n: number, t: number): RC {
  const f = t <= s ? t : t - n;
  const mapped = mappedRows(start, count, s, n, t);
  if (mapped.every((x, i) => i === 0 || x === mapped[i - 1] + 1)) return { start: mapped[0], count };
  // 被挪带的原位置不在分组里 → 落点插进了分组内部：按插行语义把组撑大 n
  const bandWasInGroup = start < s + n && start + count > s;
  if (!bandWasInGroup) return { start: Math.min(mapped[0], f), count: count + n };
  const runs = runsOf(mapped);
  const maxLen = Math.max(...runs.map(r => r.count));
  let cands = runs.filter(r => r.count === maxLen);
  if (cands.length > 1) {
    const topPos = permOf(s, n, t)(start);
    const withTop = cands.filter(r => topPos >= r.start && topPos < r.start + r.count);
    if (withTop.length) cands = withTop;
  }
  return cands[0];
}

interface CatStat { total: number; wrong: number; sample: string }
const cats: Record<string, CatStat> = {};
function bump(cat: string, wrong: boolean, sample: string) {
  cats[cat] = cats[cat] || { total: 0, wrong: 0, sample: "" };
  cats[cat].total++;
  if (wrong) {
    cats[cat].wrong++;
    if (!cats[cat].sample) cats[cat].sample = sample;
  }
}

let total = 0, exact = 0, exactWrong = 0, nonExact = 0, implPure = 0, refPure = 0;
let invCases = 0, invFail = 0, refInvFail = 0;
let withKindMismatch = 0;
// 「组被带走一部分」的留存统计（见循环里的说明）
let straddleCases = 0, straddleGc = 0, straddleImpl = 0, straddleLongest = 0, straddleUnchanged = 0;
let implBelowUnchanged = 0, unchangedBelowLongest = 0, longestAboveImpl = 0, longestBelowImpl = 0, longestBelowUnchanged = 0;
let keptShorter = 0; // 判据 ③：留下的那段比别的段短

for (let g0 = 0; g0 < ROWS; g0++) {
  for (let gc = 1; gc <= MAX_GC && g0 + gc <= ROWS; gc++) {
    for (let s = 0; s < ROWS; s++) {
      for (let n = 1; n <= MAX_N && s + n <= ROWS; n++) {
        for (let t = 0; t <= ROWS; t++) {
          if (t === s || (s < t && t < s + n)) continue; // 同位 / 落点在带内：引擎不会发
          total++;
          const f = t <= s ? t : t - n;
          const ms = mappedRows(g0, gc, s, n, t);
          const contiguous = ms.every((x, i) => i === 0 || x === ms[i - 1] + 1);
          const got = remapGroupForLineMove("row", g0, gc, s, n, t) as RC | null;
          const gotCol = remapGroupForLineMove("col", g0, gc, s, n, t) as RC | null;
          if (!got || !gotCol || got.start !== gotCol.start || got.count !== gotCol.count) withKindMismatch++;
          const set = new Set(ms);
          const rowsOf = (ng: RC | null) => (ng ? Array.from({ length: ng.count }, (_, i) => ng.start + i) : []);
          if (contiguous) {
            exact++;
            const ok = !!got && got.start === ms[0] && got.count === ms.length;
            if (!ok) exactWrong++;
            const g1 = g0, g2 = g0 + gc;
            let cat: string;
            if (g1 >= s && g2 <= s + n) cat = "A 组整段在被挪带里";
            else if (g2 <= s || g1 >= s + n) cat = "B 组整段在带外（中间 / 不动）";
            else if (g1 < s && g2 > s + n) cat = f >= g1 && f < g2 ? "C1 组包住整条带、落点也在组内（组内挪行）" : "C2 组包住整条带、落点在组外";
            else cat = "D 组与带部分重叠";
            bump(cat, !ok, `组[${g0},${g0 + gc}) 带[${s},${s + n}) t=${t} → 现得 ${got ? `[${got.start},${got.start + got.count})` : "null"}，应为 [${ms[0]},${ms[0] + ms.length})`);
            // 对合：正向的结果再按反向 move 映射一次，应回到原区间
            invCases++;
            if (got) {
              const back = remapGroupForLineMove("row", got.start, got.count, f, n, t <= s ? s + n : s) as RC | null;
              if (!back || back.start !== g0 || back.count !== gc) invFail++;
            } else invFail++;
            const rb = remapRef(g0, gc, s, n, t);
            const rback = remapRef(rb.start, rb.count, f, n, t <= s ? s + n : s);
            if (rback.start !== g0 || rback.count !== gc) refInvFail++;
          } else {
            nonExact++;
            // 不连续：至少不能把「既不是本组的行、也不是刚落下来的被挪带」算进组里
            const pure = (ng: RC | null) => rowsOf(ng).length > 0 && rowsOf(ng).every(x => set.has(x) || (x >= f && x < f + n));
            if (pure(got)) implPure++;
            if (pure(remapRef(g0, gc, s, n, t))) refPure++;
            // 「组被带走一部分」的形态没有唯一正确答案，但留下的那段有多长是可以比的：
            // 判据 ③ 管下限（不短于最长的一段）；另出「区间不变」（= 没有重映射时的效果）的数字做对照。
            const bandWasInGroup = g0 < s + n && g0 + gc > s;
            if (bandWasInGroup) {
              straddleCases++; straddleGc += gc;
              const keptImpl = got ? got.count : 0;
              straddleImpl += keptImpl;
              let longest = 1, cur = 1;
              for (let i = 1; i < ms.length; i++) { cur = ms[i] === ms[i - 1] + 1 ? cur + 1 : 1; if (cur > longest) longest = cur; }
              straddleLongest += longest;
              const keptUnchanged = ms.filter(x => x >= g0 && x < g0 + gc).length;
              straddleUnchanged += keptUnchanged;
              if (keptImpl < keptUnchanged) implBelowUnchanged++;
              if (keptUnchanged < longest) unchangedBelowLongest++;
              if (longest < keptUnchanged) longestBelowUnchanged++;
              if (longest > keptImpl) { longestAboveImpl++; keptShorter++; }
              if (longest < keptImpl) longestBelowImpl++;
            }
          }
        }
      }
    }
  }
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : 100);
console.log(`分组重映射穷举：${ROWS} 行 × 组 1-${MAX_GC} 行 × 带 1-${MAX_N} 行 × 所有落点`);
console.log(`  共 ${total} 种；映射后连续（有唯一正确答案）${exact} 种，其中现实现正确 ${exact - exactWrong} 种（${pct(exact - exactWrong, exact)}%），错 ${exactWrong} 种`);
for (const k of Object.keys(cats).sort()) console.log(`    ${k}：${cats[k].total} 种，错 ${cats[k].wrong}${cats[k].sample ? `，例 ${cats[k].sample}` : ""}`);
console.log(`  对合（正向再反向回到原区间）：${invCases} 种，失败 ${invFail}（参照实现失败 ${refInvFail}）`);
console.log(`  映射后不连续（没有唯一正确答案）${nonExact} 种：现实现的记录只含本组行 / 刚落下的被挪带 ${implPure} 种（${pct(implPure, nonExact)}%），参照实现 ${refPure} 种`);
if (straddleCases) {
  console.log(`  其中「组被带走一部分」${straddleCases} 种，平均留住的本组行：现实现 ${pct(straddleImpl, straddleGc)}% / 留最长的一段 ${pct(straddleLongest, straddleGc)}% / 区间不变（不重映射）${pct(straddleUnchanged, straddleGc)}%`);
  console.log(`    留下的那段比最长的一段短的（判据 ③）${keptShorter} 种`);
  console.log(`    现实现留得比「区间不变」还少的 ${implBelowUnchanged} 种；「区间不变」比「留最长的一段」少的 ${unchangedBelowLongest} 种、多的 ${longestBelowUnchanged} 种；最长的一段比现实现多留的 ${longestAboveImpl} 种、少留的 ${longestBelowImpl} 种`);
}
if (withKindMismatch) console.log(`  row / col 两个方向结果不一致：${withKindMismatch} 种`);
if (exactWrong > 0 || invFail > 0 || withKindMismatch > 0 || keptShorter > 0) {
  console.log("结果: FAIL（映射连续的情形必须全部正确，正向再反向要回到原区间，分组被带走一部分时留下的那段不能短于其它段）");
  process.exit(1);
}
console.log("结果: PASS");
