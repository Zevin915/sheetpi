// 区域批量操作（docs/plan-20261215-batch-ops.md）纯函数、登记项、i18n 对称、接线守卫。
// 运行：pnpm tsx scripts/test-batch-ops.ts
import { readFileSync } from "node:fs";
import {
  splitSheetA1, rectOf, a1Of, cellsOf, classifyMerges, fillDirection,
  moveFinalStart, shiftBand, hasContent, cellList, copyTargetRect, sameRect, collisionCellsFrom,
  remapGroupForLineMove, type Rect,
} from "../src/features/batchOps";
import { TASKS, TASKS_EN, BATCH_OP_IDS, taskRisk, taskUndoable, taskCatalog } from "../src/tasks";
import { zhCN } from "../src/i18n/zh-CN";
import { enUS } from "../src/i18n/en-US";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}
const eq = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const count = (s: string, sub: string) => s.split(sub).length - 1;

function testPureFunctions() {
  // rectOf
  assert(eq(rectOf("B2"), { r1: 1, c1: 1, r2: 1, c2: 1 }), "rectOf：单格 B2");
  assert(eq(rectOf("B2:D5"), { r1: 1, c1: 1, r2: 4, c2: 3 }), "rectOf：区间 B2:D5");
  assert(eq(rectOf("D5:B2"), { r1: 1, c1: 1, r2: 4, c2: 3 }), "rectOf：倒序区间 D5:B2 按小的在前");
  assert(eq(rectOf(" $b$2 : $d$5 "), { r1: 1, c1: 1, r2: 4, c2: 3 }), "rectOf：去 $、空白、大小写");
  assert(rectOf("C:C") === null, "rectOf：整列写法不在这里解析（先按已用区域展开）");
  assert(rectOf("3:5") === null, "rectOf：整行写法不在这里解析（先按已用区域展开）");
  assert(rectOf("") === null && rectOf("C") === null && rectOf("B0") === null, "rectOf：非法写法返回 null");
  assert(rectOf("A1:B2:C3") === null && rectOf("Sheet1!A1") === null, "rectOf：多段 / 带表名前缀返回 null");

  // a1Of / cellsOf
  assert(a1Of({ r1: 1, c1: 1, r2: 1, c2: 1 }) === "B2", "a1Of：单格不带冒号");
  assert(a1Of({ r1: 1, c1: 1, r2: 4, c2: 3 }) === "B2:D5", "a1Of：区间 B2:D5");
  assert(a1Of({ r1: 0, c1: 26, r2: 0, c2: 26 }) === "AA1", "a1Of：双字母列 AA1");
  assert(cellsOf({ r1: 1, c1: 1, r2: 1, c2: 1 }) === 1, "cellsOf：单格 = 1");
  assert(cellsOf({ r1: 1, c1: 0, r2: 4, c2: 3 }) === 16, "cellsOf：4 行 × 4 列 = 16");
  assert(cellsOf({ r1: 3, c1: 1, r2: 2, c2: 1 }) === 0, "cellsOf：空矩形 = 0");

  // splitSheetA1
  assert(eq(splitSheetA1("A1"), { a1: "A1" }), "splitSheetA1：无表名前缀");
  assert(eq(splitSheetA1("明细!B2:B4"), { sheet: "明细", a1: "B2:B4" }), "splitSheetA1：普通表名前缀");
  assert(eq(splitSheetA1("'销售 明细'!A1"), { sheet: "销售 明细", a1: "A1" }), "splitSheetA1：带引号、带空格的表名");
  assert(eq(splitSheetA1("'a!b'!C3:D4"), { sheet: "a!b", a1: "C3:D4" }), "splitSheetA1：表名里有 !（按最后一个 ! 拆）");
  assert(eq(splitSheetA1("\"q\"!A1"), { sheet: "q", a1: "A1" }), "splitSheetA1：双引号表名");
  assert(eq(splitSheetA1("'it''s'!A1"), { sheet: "it's", a1: "A1" }), "splitSheetA1：单引号转义");
  assert(splitSheetA1("") === null && splitSheetA1("明细!") === null && splitSheetA1("!A1") === null, "splitSheetA1：空 / 缺表名 / 缺区域返回 null");

  // classifyMerges
  const merges: Rect[] = [
    { r1: 0, c1: 0, r2: 0, c2: 1 },
    { r1: 1, c1: 0, r2: 2, c2: 1 },
    { r1: 1, c1: 1, r2: 1, c2: 2 },
    { r1: 0, c1: 1, r2: 1, c2: 2 },
    { r1: 3, c1: 0, r2: 4, c2: 1 },
    { r1: 2, c1: 2, r2: 3, c2: 3 },
  ];
  const cls = classifyMerges(merges, { r1: 1, c1: 0, r2: 2, c2: 2 });
  assert(eq(cls.inside, [merges[1], merges[2]]), "classifyMerges：完整在内的合并");
  assert(eq(cls.straddle, [merges[3], merges[5]]), "classifyMerges：被切开的合并（含只压一角）");

  // fillDirection
  const s: Rect = { r1: 1, c1: 1, r2: 2, c2: 1 };
  assert(fillDirection(s, { r1: 1, c1: 1, r2: 4, c2: 1 }) === "down", "fillDirection：向下");
  assert(fillDirection(s, { r1: 0, c1: 1, r2: 2, c2: 1 }) === "up", "fillDirection：向上");
  assert(fillDirection(s, { r1: 1, c1: 1, r2: 2, c2: 3 }) === "right", "fillDirection：向右");
  assert(fillDirection(s, { r1: 1, c1: 0, r2: 2, c2: 1 }) === "left", "fillDirection：向左");
  assert(fillDirection(s, { r1: 1, c1: 1, r2: 2, c2: 1 }) === null, "fillDirection：同位置 → null");
  assert(fillDirection(s, { r1: 4, c1: 1, r2: 5, c2: 1 }) === null, "fillDirection：不相交 → null");
  assert(fillDirection(s, { r1: 1, c1: 2, r2: 4, c2: 2 }) === null, "fillDirection：斜向 → null");
  assert(fillDirection(s, { r1: 0, c1: 1, r2: 4, c2: 1 }) === null, "fillDirection：双向延伸 → null");
  assert(fillDirection(s, { r1: 1, c1: 1, r2: 4, c2: 2 }) === null, "fillDirection：同时向下向右 → null");
  assert(fillDirection(s, { r1: 1, c1: 1, r2: 1, c2: 1 }) === null, "fillDirection：目标在源里面 → null");

  // moveFinalStart
  assert(moveFinalStart(2, 2, 0) === 0, "moveFinalStart：往上移，t <= s → t");
  assert(moveFinalStart(2, 2, 2) === 2, "moveFinalStart：同位置 t <= s → t");
  assert(moveFinalStart(2, 2, 5) === 3, "moveFinalStart：往下移，t > s → t - n");
  assert(moveFinalStart(2, 2, 3) === 1, "moveFinalStart：紧邻下方 t - n");
  assert(moveFinalStart(0, 3, 4) === 1, "moveFinalStart：从顶部往下移");

  // remapGroupForLineMove（Y1：整行/整列移动后分组跟随）
  const rg = (kind: "row" | "col", start: number, count: number, s: number, n: number, t: number) =>
    remapGroupForLineMove(kind, start, count, s, n, t);
  // 报告 Y1 复现：分组 [4,8) 折叠，第 2 行（0 基 1）移到第 10 行前（t=9）→ 组跟到 [3,7)
  assert(eq(rg("row", 4, 4, 1, 1, 9), { start: 3, count: 4 }), "remapGroup：Y1 复现——移行后分组 [4,8)→[3,7)");
  // 报告 Y3 复现：列分组 [2,5)，A 列移到 F 列前（t=5）→ 组跟到 [1,4)
  assert(eq(rg("col", 2, 3, 0, 1, 5), { start: 1, count: 3 }), "remapGroup：Y3 复现——移列后分组 [2,5)→[1,4)");
  // 整组在被挪带里：跟着数据走到落点
  assert(eq(rg("row", 2, 2, 1, 4, 10), { start: 7, count: 2 }), "remapGroup：整组在被挪带里跟着走");
  // 往上移：夹在落点和源之间的组整体 + n（组整段都在带 [t, s) 里）
  assert(eq(rg("row", 3, 2, 6, 2, 2), { start: 5, count: 2 }), "remapGroup：上移时带内组整体 +n");
  // 往上移：落点之前 / 被挪带之后的组不动
  assert(eq(rg("row", 0, 1, 6, 2, 2), { start: 0, count: 1 }), "remapGroup：上移时落点前的组不动");
  assert(eq(rg("row", 9, 2, 6, 2, 2), { start: 9, count: 2 }), "remapGroup：上移时被挪带后的组不动");
  // 往下移：夹在被挪带和落点之间的组整体 - n；落点之后的组不动
  assert(eq(rg("row", 4, 4, 1, 1, 9), { start: 3, count: 4 }), "remapGroup：下移时带内组整体 -n");
  assert(eq(rg("row", 11, 2, 1, 1, 9), { start: 11, count: 2 }), "remapGroup：下移时落点后的组不动");
  // 撤销（反向 move）：[3,7) 随反向移动回到 [4,8)
  assert(eq(rg("row", 3, 4, 8, 1, 1), { start: 4, count: 4 }), "remapGroup：撤销反向移动把组移回原位");
  // 跨边界（glm-5.4 复验后按参照语义 + N9 最长段）：带原位置在组内且映射不连续时留最长段
  assert(eq(rg("row", 3, 4, 4, 2, 8), { start: 3, count: 2 }), "remapGroup：部分重叠长度并列取含原首行映射的段");
  // N9 复验样本：组 0 基 [9,16)（10-16 行），第 15 行（0 基 14）移到第 3 行前——
  // 被带走的小段 [2,3) 不再顶掉原处大头，留住 [10,16)
  assert(eq(rg("row", 9, 7, 14, 1, 2), { start: 10, count: 6 }), "remapGroup：N9 上挪小段不顶掉原处大头（复验样本）");
  assert(eq(rg("row", 4, 2, 4, 2, 0), { start: 0, count: 2 }), "remapGroup：整组正好是被挪带时跟着落点走");
  // 复验记错的 C1（组包住整条带、落点在组内 = 组内挪行）：映射连续，count 不变
  assert(eq(rg("row", 0, 3, 1, 1, 0), { start: 0, count: 3 }), "remapGroup：C1 组内挪行整组保留（复验样本 0/3/1/1/0）");
  // C2（组包住带、落点在组外）：取最长的一段 [5,9)（N9 前「留最小映射段」会把大头丢掉）
  assert(eq(rg("row", 3, 6, 5, 2, 2), { start: 5, count: 4 }), "remapGroup：C2 组包住带落点在组外留最长段");
  // D（部分重叠）：长度并列 → 取含组原首行映射位置（map(3)=7）的那段
  assert(eq(rg("row", 3, 4, 5, 4, 2), { start: 7, count: 2 }), "remapGroup：D 部分重叠并列取含原首行映射的段");
  // 带原位置不在组内、映射不连续（落点插进组里）：按插行语义撑大 count+n
  assert(eq(rg("row", 4, 4, 0, 2, 6), { start: 2, count: 6 }), "remapGroup：落点插进组里撑大 count+n");
  // 行 / 列同一套映射
  assert(eq(rg("col", 0, 3, 1, 1, 0), rg("row", 0, 3, 1, 1, 0)), "remapGroup：行 / 列同一套映射");
  // 同位 / 落点在被挪带内部：原样返回
  assert(eq(rg("row", 4, 4, 1, 1, 1), { start: 4, count: 4 }), "remapGroup：t = s 同位不动");
  assert(eq(rg("row", 4, 4, 1, 1, 2), { start: 4, count: 4 }), "remapGroup：t = s+n 同位不动");
  assert(eq(rg("row", 4, 4, 1, 4, 3), { start: 4, count: 4 }), "remapGroup：落点在被挪带内部原样返回");
  // 无效参数兜底
  assert(eq(rg("row", 4, 4, 1, 0, 5), { start: 4, count: 4 }), "remapGroup：n=0 原样返回");

  // shiftBand
  const used: Rect = { r1: 0, c1: 0, r2: 9, c2: 5 };
  const r: Rect = { r1: 1, c1: 1, r2: 2, c2: 3 };
  const insDown = shiftBand(r, used, "insert", "down");
  assert(eq(insDown.band, { r1: 3, c1: 1, r2: 9, c2: 3 }) && !insDown.dropped, "shiftBand：insert down 取 range 下方的带");
  const insRight = shiftBand(r, used, "insert", "right");
  assert(eq(insRight.band, { r1: 1, c1: 4, r2: 2, c2: 5 }) && !insRight.dropped, "shiftBand：insert right 取 range 右方的带");
  const delUp = shiftBand(r, used, "delete", "up");
  assert(eq(delUp.band, { r1: 1, c1: 1, r2: 9, c2: 3 }) && eq(delUp.dropped, r), "shiftBand：delete up 从 range 首行到已用末行，dropped = range");
  const delLeft = shiftBand(r, used, "delete", "left");
  assert(eq(delLeft.band, { r1: 1, c1: 1, r2: 2, c2: 5 }) && eq(delLeft.dropped, r), "shiftBand：delete left 从 range 首列到已用末列，dropped = range");
  const emptyDown = shiftBand({ r1: 1, c1: 1, r2: 2, c2: 3 }, { r1: 0, c1: 0, r2: 2, c2: 5 }, "insert", "down");
  assert(emptyDown.band.r1 > emptyDown.band.r2 && cellsOf(emptyDown.band) === 0, "shiftBand：range 已到已用区域底部时 insert down 的带为空");
  const emptyRight = shiftBand({ r1: 1, c1: 1, r2: 2, c2: 5 }, { r1: 0, c1: 0, r2: 9, c2: 5 }, "insert", "right");
  assert(emptyRight.band.c1 > emptyRight.band.c2 && cellsOf(emptyRight.band) === 0, "shiftBand：range 已到已用区域右边时 insert right 的带为空");
  const edgeDelUp = shiftBand({ r1: 5, c1: 1, r2: 6, c2: 1 }, { r1: 0, c1: 0, r2: 3, c2: 5 }, "delete", "up");
  assert(eq(edgeDelUp.band, { r1: 5, c1: 1, r2: 6, c2: 1 }) && eq(edgeDelUp.dropped, { r1: 5, c1: 1, r2: 6, c2: 1 }), "shiftBand：range 在已用区域之外时 delete up 的带就是 range 本身（越界预估）");

  // hasContent
  assert(hasContent({ v: "甲" }) && hasContent({ v: 0 }) && hasContent({ v: false }), "hasContent：非空值（含 0 / false）算有内容");
  assert(hasContent({ f: "=A1+1", v: null }), "hasContent：有公式算有内容");
  assert(!hasContent(null) && !hasContent({ v: null }) && !hasContent({ v: "" }) && !hasContent({ v: "  " }), "hasContent：null / 空串 / 纯空白不算");

  // cellList
  const many = Array.from({ length: 25 }, (_, i) => `A${i + 1}=${i}`);
  const l20 = cellList(many, 20);
  assert(l20.total === 25 && l20.shown.length === 20 && l20.shown[0] === "A1=0" && l20.shown[19] === "A20=19", "cellList：截断到 20，total 正确");
  const l5 = cellList(["a", "b"], 5);
  assert(l5.total === 2 && l5.shown.length === 2, "cellList：不足 limit 时全部保留");
  assert(eq(cellList([], 20), { total: 0, shown: [] }), "cellList：空列表");

  // copyTargetRect / sameRect（copy-range 目标形状）
  const src: Rect = { r1: 1, c1: 1, r2: 3, c2: 2 };
  assert(eq(copyTargetRect(src, { r1: 5, c1: 7, r2: 5, c2: 7 }), { r1: 5, c1: 7, r2: 7, c2: 8 }), "copyTargetRect：单格 target 按 source 形状向右下展开");
  assert(eq(copyTargetRect(src, { r1: 5, c1: 7, r2: 7, c2: 8 }), { r1: 5, c1: 7, r2: 7, c2: 8 }), "copyTargetRect：同尺寸区间原样使用");
  assert(copyTargetRect(src, { r1: 5, c1: 7, r2: 6, c2: 8 }) === null, "copyTargetRect：尺寸不一致 → null");
  assert(copyTargetRect(src, { r1: 5, c1: 7, r2: 7, c2: 9 }) === null, "copyTargetRect：多一列 → null");
  assert(sameRect(src, { r1: 1, c1: 1, r2: 3, c2: 2 }), "sameRect：同矩形");
  assert(!sameRect(src, { r1: 1, c1: 1, r2: 2, c2: 2 }), "sameRect：行数不同 → false");

  // collisionCellsFrom（move-region 碰撞格子的集合）
  const dst: Rect = { r1: 4, c1: 4, r2: 5, c2: 5 }; // E5:F6
  const matrix = [
    [{ v: "old1", t: 1 }, null],
    [null, { v: 9, t: 2 }],
  ];
  assert(eq(collisionCellsFrom(matrix, dst, null), ["E5=old1", "F6=9"]), "collisionCellsFrom：有内容的格子按 格子=值 列出");
  const overlap: Rect = { r1: 4, c1: 4, r2: 4, c2: 4 }; // 源和目标重叠的 E5
  assert(eq(collisionCellsFrom(matrix, dst, overlap), ["F6=9"]), "collisionCellsFrom：重叠部分不算碰撞");
  assert(eq(collisionCellsFrom([[{ v: "", t: 1 }, { f: "=1+2", v: null }]], { r1: 0, c1: 0, r2: 0, c2: 1 }, null), ["B1==1+2"]), "collisionCellsFrom：空串不算、公式算内容");
}

function testRemapExhaustive() {
  // glm-5.4 复验（2026-12-16）的穷举口径做成属性测试：14 行、组 1-5 行、带 1-3 行、全落点，
  // 行 / 列两类各穷举一遍。断言三条性质：
  //   ① 映射后仍连续的情形（组内换位 / 落点在组内 / 整段平移）必须得到唯一正确答案；
  //   ② 连续情形正向再反向（带从落点挪回原插入位置）必须回到原区间；
  //   ③ N9：映射后拆成多段的情形，留下的那段不得短于其它任何一段。
  const ROWS = 14;
  const mapOf = (s: number, n: number, t: number) => {
    const f = t <= s ? t : t - n;
    return (r: number): number =>
      r >= s && r < s + n ? r - s + f
        : t <= s ? (r >= t && r < s ? r + n : r)
        : (r >= s + n && r < t ? r - n : r);
  };
  let sweepTotal = 0, contiguousCases = 0, contiguousCol = 0, nonContiguous = 0, bad = 0;
  const badSamples: string[] = [];
  for (const kind of ["row", "col"] as const) {
    for (let g0 = 0; g0 < ROWS; g0++) for (let gc = 1; gc <= 5 && g0 + gc <= ROWS; gc++)
      for (let s = 0; s < ROWS; s++) for (let n = 1; n <= 3 && s + n <= ROWS; n++) for (let t = 0; t <= ROWS; t++) {
        if (t === s || (s < t && t < s + n)) continue;
        sweepTotal++;
        const map = mapOf(s, n, t);
        const ms: number[] = [];
        for (let r = g0; r < g0 + gc; r++) ms.push(map(r));
        ms.sort((a, b) => a - b);
        const contiguous = ms.every((x, i) => i === 0 || x === ms[i - 1] + 1);
        const ng = remapGroupForLineMove(kind, g0, gc, s, n, t);
        if (contiguous) {
          contiguousCases++;
          if (kind === "col") contiguousCol++;
          // ① 唯一正确答案
          if (!ng || ng.start !== ms[0] || ng.count !== ms.length) {
            bad++;
            if (badSamples.length < 3) badSamples.push(`${kind} 组[${g0},${g0 + gc}) 带[${s},${s + n}) t=${t}`);
          }
          // ② 对合：带从落点 f 挪回原插入位置（up 的反向插入位是 s+n，down 是 s），区间应复原
          const f = t <= s ? t : t - n;
          const t2 = t <= s ? s + n : s;
          const ng2 = ng ? remapGroupForLineMove(kind, ng.start, ng.count, f, n, t2) : null;
          if (!ng2 || ng2.start !== g0 || ng2.count !== gc) {
            bad++;
            if (badSamples.length < 3) badSamples.push(`对合 ${kind} 组[${g0},${g0 + gc}) 带[${s},${s + n}) t=${t}`);
          }
        } else {
          // ③ N9：多段情形留下的段不得短于其它任何一段（撑大分支 count+n 也天然满足）
          nonContiguous++;
          let runMax = 1, run = 1;
          for (let i = 1; i < ms.length; i++) { run = ms[i] === ms[i - 1] + 1 ? run + 1 : 1; runMax = Math.max(runMax, run); }
          if (!ng || ng.count < runMax) {
            bad++;
            if (badSamples.length < 3) badSamples.push(`N9 ${kind} 组[${g0},${g0 + gc}) 带[${s},${s + n}) t=${t} 留 ${ng ? ng.count : "∅"} < 最长段 ${runMax}`);
          }
        }
      }
  }
  assert(bad === 0, `remapGroup 穷举属性测试全对（参数组合 ${sweepTotal}，映射连续 ${contiguousCases} 例断言「唯一答案 + 正反复原」、不连续 ${nonContiguous} 例断言 N9 最长段，共 ${contiguousCases * 2 + nonContiguous} 条性质全过）${bad ? " 反例: " + badSamples.join("；") : ""}`);
}

function testRegistration() {
  // 目录里恰好一条（B1 起逐批把新指令加进来，这里对本批已落地的 id 断言）
  const zhTasks = TASKS.filter((t) => t.id === "clear-range");
  assert(zhTasks.length === 1, "登记：TASKS 里 clear-range 恰好 1 条");
  assert(!!TASKS_EN["clear-range"], "登记：TASKS_EN 里有 clear-range");
  assert(Object.keys(TASKS_EN).length === TASKS.length, "登记：TASKS 与 TASKS_EN 条数一致");
  assert(TASKS.every((t) => !!TASKS_EN[t.id]), "登记：TASKS 每条都有英文版");
  assert(zhTasks[0]?.risk === "danger", "登记：clear-range risk = danger");
  assert(taskRisk("clear-range") === "danger", "登记：taskRisk(clear-range) = danger");
  assert(taskUndoable("clear-range") === true, "登记：taskUndoable(clear-range) = true");
  assert(BATCH_OP_IDS.has("clear-range"), "登记：BATCH_OP_IDS 含 clear-range");
  const zhCat = taskCatalog("zh-CN"), enCat = taskCatalog("en-US");
  assert(zhCat.includes("clear-range（清除区域·danger）"), "登记：中文目录含 clear-range 风险标注");
  assert(enCat.includes("clear-range (Clear range · danger)"), "登记：英文目录含 clear-range 风险标注");
  // 目录里每条新任务 id 只出现一次（在它自己的那一行）
  assert(count(zhCat, "- clear-range（") === 1, "登记：中文目录里 clear-range 行恰好 1 次");
  assert(count(enCat, "- clear-range (") === 1, "登记：英文目录里 clear-range 行恰好 1 次");

  const copyZh = TASKS.filter((t) => t.id === "copy-range");
  assert(copyZh.length === 1, "登记：TASKS 里 copy-range 恰好 1 条");
  assert(!!TASKS_EN["copy-range"], "登记：TASKS_EN 里有 copy-range");
  assert(copyZh[0]?.risk === "write" && taskRisk("copy-range") === "write", "登记：copy-range risk = write");
  assert(taskUndoable("copy-range") === true, "登记：taskUndoable(copy-range) = true");
  assert(BATCH_OP_IDS.has("copy-range"), "登记：BATCH_OP_IDS 含 copy-range");
  assert(zhCat.includes("copy-range（复制区域·write）") && enCat.includes("copy-range (Copy range · write)"), "登记：目录含 copy-range 风险标注");
  assert(count(zhCat, "- copy-range（") === 1 && count(enCat, "- copy-range (") === 1, "登记：中英目录里 copy-range 行各恰好 1 次");
  assert(zhCat.includes("贴到别的位置不继承源列的数字格式") && enCat.includes("does not inherit the source column's number formats"), "登记：目录讲清 values 贴到别处不继承数字格式（Y5）");

  const moveZh = TASKS.filter((t) => t.id === "move-region");
  assert(moveZh.length === 1 && !!TASKS_EN["move-region"], "登记：TASKS / TASKS_EN 里 move-region 各恰好 1 条");
  assert(moveZh[0]?.risk === "write" && taskRisk("move-region") === "write", "登记：move-region 默认 risk = write");
  assert(taskRisk("move-region", { by: "cells", overwrite: true }) === "danger", "登记：move-region by=cells + overwrite=true 升 danger");
  assert(taskRisk("move-region", { overwrite: true }) === "danger", "登记：move-region 省略 by（默认 cells）+ overwrite=true 升 danger");
  assert(taskRisk("move-region", { by: "rows", overwrite: true }) === "write", "登记：move-region by=rows + overwrite=true 仍 write");
  assert(taskRisk("move-region", { by: "cols", overwrite: "true" }) === "write", "登记：move-region overwrite 只认严格 true");
  assert(taskUndoable("move-region") === true, "登记：taskUndoable(move-region) = true");
  assert(BATCH_OP_IDS.has("move-region"), "登记：BATCH_OP_IDS 含 move-region");
  assert(zhCat.includes("move-region（移动区域·write；by=cells 且 overwrite=true 时 danger）"), "登记：中文目录 move-region 风险标注");
  assert(enCat.includes("move-region (Move region · write; danger when by=cells with overwrite=true)"), "登记：英文目录 move-region 风险标注");

  const shiftZh = TASKS.filter((t) => t.id === "shift-range");
  assert(shiftZh.length === 1 && !!TASKS_EN["shift-range"], "登记：TASKS / TASKS_EN 里 shift-range 各恰好 1 条");
  assert(shiftZh[0]?.risk === "write" && taskRisk("shift-range") === "write", "登记：shift-range 默认 risk = write");
  assert(taskRisk("shift-range", { op: "insert" }) === "write", "登记：shift-range op=insert = write");
  assert(taskRisk("shift-range", { op: "delete" }) === "danger", "登记：shift-range op=delete = danger");
  assert(taskUndoable("shift-range") === true, "登记：taskUndoable(shift-range) = true");
  assert(BATCH_OP_IDS.has("shift-range"), "登记：BATCH_OP_IDS 含 shift-range");
  assert(zhCat.includes("shift-range（插入/删除单元格·write；op=delete 时 danger）"), "登记：中文目录 shift-range 风险标注");
  assert(enCat.includes("shift-range (Insert / delete cells · write; danger when op=delete)"), "登记：英文目录 shift-range 风险标注");

  const autoZh = TASKS.filter((t) => t.id === "autofill-range");
  assert(autoZh.length === 1 && !!TASKS_EN["autofill-range"], "登记：TASKS / TASKS_EN 里 autofill-range 各恰好 1 条");
  assert(autoZh[0]?.risk === "write" && taskRisk("autofill-range") === "write", "登记：autofill-range risk = write");
  assert(taskUndoable("autofill-range") === true, "登记：taskUndoable(autofill-range) = true");
  assert(BATCH_OP_IDS.has("autofill-range"), "登记：BATCH_OP_IDS 含 autofill-range");
  assert(zhCat.includes("autofill-range（智能填充·write）") && enCat.includes("autofill-range (AutoFill · write)"), "登记：目录含 autofill-range 风险标注");
  // 五条批量指令都在 TASKS / TASKS_EN / BATCH_OP_IDS 里各恰好一份
  const allBatchIds = ["clear-range", "copy-range", "move-region", "shift-range", "autofill-range"];
  assert(allBatchIds.every((id) => TASKS.filter((t) => t.id === id).length === 1), "登记：五条批量指令在 TASKS 各恰好 1 条");
  assert(allBatchIds.every((id) => !!TASKS_EN[id]), "登记：五条批量指令在 TASKS_EN 都有");
  assert(eq([...BATCH_OP_IDS].sort(), [...allBatchIds].sort()), "登记：BATCH_OP_IDS 和目录里的 5 条对得上");
}

function flatKeys(obj: any, prefix = ""): string[] {
  const out: string[] = [];
  for (const k of Object.keys(obj ?? {})) {
    const p = prefix ? `${prefix}.${k}` : k;
    const v = obj[k];
    if (v && typeof v === "object" && !Array.isArray(v)) out.push(...flatKeys(v, p));
    else out.push(p);
  }
  return out.sort();
}

function placeholders(s: string): string[] {
  return [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

function testI18n() {
  const zhBo = flatKeys((zhCN as any).bo);
  const enBo = flatKeys((enUS as any).bo);
  assert(zhBo.length > 0 && eq(zhBo, enBo), `i18n：bo.* 中英键集合一致（zh ${zhBo.length} / en ${enBo.length}）`);
  const zhSb = (zhCN as any).sb, enSb = (enUS as any).sb;
  for (const k of ["clearNote", "clearMergeNote", "clearMergeOnlyNote"]) {
    assert(typeof zhSb[k] === "string" && typeof enSb[k] === "string", `i18n：sb.${k} 中英都有`);
    assert(eq(placeholders(zhSb[k]), placeholders(enSb[k])), `i18n：sb.${k} 占位符一致`);
  }
  const bo = (zhCN as any).bo, ebo = (enUS as any).bo;
  for (const k of zhBo) {
    const z = k.split(".").reduce((o, x) => o?.[x], bo);
    const e = k.split(".").reduce((o, x) => o?.[x], ebo);
    assert(eq(placeholders(z), placeholders(e)), `i18n：bo.${k} 占位符一致`);
  }
}

function testWiring() {
  const toolRunner = src("../src/agent/toolRunner.ts");
  assert(toolRunner.includes('name === "range_batch_op"'), "接线：toolRunner 有 range_batch_op 分支");
  assert(toolRunner.includes('|| name === "range_batch_op"'), "接线：skipRangeExpand 跳过 range_batch_op");
  assert(toolRunner.includes('runBatchOp(String(args?.action ?? ""), args, {') && toolRunner.includes("writeBlocked: (sheet, rect) => sheetWriteBlocked(sheet"), "接线：toolRunner 把参数转发给 runBatchOp（env 带 writeBlocked 预查谓词，round 9 保护拦截如实报错）");
  const taskRunner = src("../src/features/taskRunner.ts");
  assert(taskRunner.includes('case "clear-range": return runAgentTool("range_batch_op", { action: "clear", ...p });'), "接线：taskRunner 有 clear-range case");
  assert(taskRunner.includes('case "copy-range": return runAgentTool("range_batch_op", { action: "copy", ...p });'), "接线：taskRunner 有 copy-range case");
  assert(taskRunner.includes('case "move-region": return runAgentTool("range_batch_op", { action: "move", ...p });'), "接线：taskRunner 有 move-region case");
  assert(taskRunner.includes('case "shift-range": return runAgentTool("range_batch_op", { action: "shift", ...p });'), "接线：taskRunner 有 shift-range case");
  assert(taskRunner.includes('case "autofill-range": return runAgentTool("range_batch_op", { action: "autofill", ...p });'), "接线：taskRunner 有 autofill-range case");
  const sidebar = src("../src/AgentSidebar.tsx");
  assert(sidebar.includes('taskConfirmNote(String(args?.task ?? ""), args?.params)'), "接线：AgentSidebar 确认卡附注走 taskConfirmNote");
  assert(sidebar.includes("function taskConfirmNote(task: string, params: any)"), "接线：AgentSidebar 定义了 taskConfirmNote");
  assert(sidebar.includes('if (task === "merge") return mergeDiscardNote(params);'), "接线：merge 仍走 mergeDiscardNote");
  assert(sidebar.includes("batchOpConfirmNote(task, params"), "接线：taskConfirmNote 调用 batchOpConfirmNote");
  const ops = src("../src/features/batchOps.ts");
  assert(!ops.includes("__SHEETPI__"), "接线：batchOps.ts 不依赖 window.__SHEETPI__");
  assert(!ops.includes('from "../univer"'), "接线：batchOps.ts 不静态 import univer（Node 可测）");
}

testPureFunctions();
testRemapExhaustive();
testRegistration();
testI18n();
testWiring();

console.log(`\n结果: ${ok} ok, ${fail} FAIL`);
if (fail) process.exit(1);
