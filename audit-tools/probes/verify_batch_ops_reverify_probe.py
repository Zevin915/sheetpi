"""批量区域操作 · 复验探针（2026-12-16，flash 修复后的确认轮）——给 docs/verify-20261215-batch-ops.md §7 的证据做复现用。

**不是门禁**：每条只打印一行 `PROBE <编号> <json>`，不做断言。文件名不是 test_ 开头，
`pytest audit-tools/probes/` 不会把它收进 `test_batch_ops.py` 那套里。

跑法（dev server 已起且预热过；端口不是 5188 时带 SHEETPI_URL）：

    .venv/bin/python3 -m pytest -s -q -p no:cacheprovider audit-tools/probes/verify_batch_ops_reverify_probe.py
    ... -k "groups"          # R-G*：整行/整列移动后大纲分组的边界矩阵（含随机 60 组）
    ... -k "ref_errors"      # R-R*：shift delete 的 refErrors / refErrorCells
    ... -k "noop_edges"      # R-N*：空区域三条路径的边角
    ... -k "cards or prompt or growth"

分组记录直接从大纲条的 title（「第 5-8 行」）读，不靠折叠 / 展开去试——那样会把 hideRows / showRows
压进撤销栈，撤销 / 重做就测不准。折叠 / 展开只用来验证隐藏行和记录对不对得上。

数据全部自造（1…30 的行号当值、old1、v2 这类占位），不含任何真实业务数据。
"""
import json
import random

from test_batch_ops import chrome, page  # noqa: F401


def show(name, out):
    print("\nPROBE %s %s" % (name, json.dumps(out, ensure_ascii=False)))


# ===========================================================================
# R-G：整行 / 整列移动后大纲分组跟着数据走（Y1 的修复质量）
# ===========================================================================

ROWS = r'''
const N = 30;
const visRows = () => { const rd = sh._worksheet.getRowManager().getRowData() || {}; return [...Array(N)].map((_, i) => (rd[i] && rd[i].hd ? 0 : 1)).join(''); };
const rowVals = () => fml(sh, 0, 0, N, 1).map(r => Number(r[0]));
const rec = () => { const b = document.querySelector('.row-outline .outline-btn'); if (!b) return null; const mm = /第 (\d+)(?:-(\d+))? 行/.exec(b.title || ''); if (!mm) return { title: b.title }; const a = Number(mm[1]), z = mm[2] ? Number(mm[2]) : a; return { title: b.title, start: a - 1, count: z - a + 1, collapsed: b.classList.contains('collapsed') }; };
const hiddenVals = () => [...visRows()].map((c, i) => c === '0' ? rowVals()[i] : null).filter(x => x !== null);
sh.getRange(0, 0, N, 1).setValues(Array.from({ length: N }, (_, i) => [i + 1]));
await sleep(150);
const grp = await run("group", { action: "create", kind: "row", start: P.g0, count: P.gc });
if (P.collapsed) { await run("group", { action: "toggle", id: grp.ok.id }); await sleep(300); }
const before = { rec: rec(), hidden: hiddenVals() };
const m = await run("move-region", { by: "rows", source: (P.s + 1) + ':' + (P.s + P.n), target: (P.t + 1) + ':' + (P.t + 1) });
await sleep(600);
const out = { before, m: m.ok ?? m.err };
const snap = () => { const rv = rowVals(); const r = rec(); const f = P.t <= P.s ? P.t : P.t - P.n;
  const perm = (x) => (x >= P.s && x < P.s + P.n) ? x - P.s + f : (P.t <= P.s ? ((x >= P.t && x < P.s) ? x + P.n : x) : ((x >= P.s + P.n && x < P.t) ? x - P.n : x));
  const mapped = []; for (let x = P.g0; x < P.g0 + P.gc; x++) mapped.push(perm(x)); const ms = [...mapped].sort((a, b) => a - b);
  const exact = ms.every((x, i) => i === 0 || x === ms[i - 1] + 1);
  const set = new Set(ms); let k = 0; while (set.has(ms[0] + k)) k++;
  const headRun = []; for (let x = ms[0]; x < ms[0] + k; x++) headRun.push(rv[x]);
  const recRows = r && r.start != null ? Array.from({ length: r.count }, (_, i) => r.start + i) : [];
  return { vals: rv, rec: r, mappedSorted: ms, exact,
           exactCorrect: exact && !!r && r.start === ms[0] && r.count === ms.length,
           pure: recRows.length > 0 && recRows.every(x => set.has(x)),
           cover: recRows.length ? Math.round(recRows.filter(x => set.has(x)).length / ms.length * 100) / 100 : 0 }; };
out.forward = snap();
if (P.mode === 'undo' || P.mode === 'redo') { api.undo(); await sleep(500); out.afterUndo = snap(); }
if (P.mode === 'redo') { api.redo(); await sleep(500); out.afterRedo = snap(); }
const cur = rec();
if (cur && cur.collapsed) { await run("group", { action: "toggle", id: grp.ok.id }); await sleep(300); }
out.stillHiddenAfterExpand = hiddenVals();
await run("group", { action: "toggle", id: grp.ok.id }); await sleep(300);
out.hiddenWhenCollapsed = hiddenVals();
return out;
'''

# 名称, 组起点, 组行数, 被挪带起点 s, 带行数 n, 落点 t（都是 0 基；t = 「移到它前面」）, 是否先折叠, undo / redo
ROW_CASES = [
    ("ck1_collapsed",             4, 4,  1, 1,  9, True,  ""),
    ("inside_band",              10, 2,  9, 3,  2, False, ""),
    ("between_up",                5, 3, 14, 2,  2, False, ""),
    ("between_down",              5, 3,  1, 1, 10, False, ""),
    ("untouched_above",           0, 2, 10, 1, 15, False, ""),
    ("untouched_below",          15, 2,  1, 1,  8, False, ""),
    ("S1_down_head_stays",        2, 4,  4, 2, 11, False, ""),
    ("S1_up_head_shifts",         9, 7, 14, 1,  2, False, ""),
    ("S2_down_tail_stays",        5, 5,  4, 3, 12, False, ""),
    ("S2_up_tail_stays",          5, 5,  4, 3,  1, False, ""),
    ("S3_down_tail_before_t",     3, 4,  4, 2,  8, False, ""),
    ("S3_down_dest_inside_group", 3, 9,  4, 2,  8, False, ""),
    ("S3_up_group_holds_band",    3, 9,  6, 2,  1, False, ""),
    ("N1_up_insert_into_group",   2, 8, 11, 1,  5, False, ""),
    ("N1_down_insert_into_group", 9, 8,  1, 1, 13, False, ""),
    ("within_group_up",           3, 9,  6, 2,  4, False, ""),
    ("within_group_down",         3, 9,  4, 2, 10, False, ""),
    ("group_equals_band_plus_1",  3, 3,  4, 1, 20, False, ""),
    ("ck1_undo",                  4, 4,  1, 1,  9, False, "undo"),
    ("ck1_redo",                  4, 4,  1, 1,  9, False, "redo"),
    ("S1_down_undo",              2, 4,  4, 2, 11, False, "undo"),
    ("S3_up_undo",                3, 9,  6, 2,  1, False, "undo"),
    ("within_group_undo",         3, 9,  6, 2,  4, False, "undo"),
    ("straddle_collapsed_S1up",   9, 7, 14, 1,  2, True,  ""),
    ("straddle_collapsed_N1up",   2, 8, 11, 1,  5, True,  ""),
]


def test_groups_rows_matrix(page):
    """逐条跑 ROW_CASES，每条一行输出。写成一条用例是为了不被参数化 id 的顺序绑住。"""
    for name, g0, gc, s, n, t, collapsed, mode in ROW_CASES:
        out = page(ROWS, rows=40, cols=8, cells=[["h"]], params={"g0": g0, "gc": gc, "s": s, "n": n, "t": t, "collapsed": collapsed, "mode": mode})
        fw = out.get("forward") or {}
        line = {"m": out.get("m"), "rec": fw.get("rec"), "mapped": fw.get("mappedSorted"), "exact": fw.get("exact"),
                "exactCorrect": fw.get("exactCorrect"), "pure": fw.get("pure"), "cover": fw.get("cover"),
                "hiddenWhenCollapsed": out.get("hiddenWhenCollapsed"), "stillHiddenAfterExpand": out.get("stillHiddenAfterExpand")}
        if out.get("before", {}).get("rec"):
            line["before"] = out["before"]["rec"]
        if out.get("afterUndo"):
            line["undo"] = {"vals": out["afterUndo"]["vals"], "rec": out["afterUndo"]["rec"]}
        if out.get("afterRedo"):
            line["redo"] = {"rec": out["afterRedo"]["rec"]}
        show("R-G " + name, line)


COLS = r'''
const N = 30;
const visCols = () => { const cd = sh._worksheet.getColumnManager().getColumnData() || {}; return [...Array(N)].map((_, i) => (cd[i] && cd[i].hd ? 0 : 1)).join(''); };
const colName = (n) => { let x = n + 1, s2 = ''; while (x > 0) { s2 = String.fromCharCode(65 + (x - 1) % 26) + s2; x = Math.floor((x - 1) / 26); } return s2; };
sh.getRange(0, 0, 1, N).setValues([Array.from({ length: N }, (_, i) => i + 1)]);
await sleep(150);
const grp = await run("group", { action: "create", kind: "col", start: P.g0, count: P.gc });
const m = await run("move-region", { by: "cols", source: colName(P.s) + ':' + colName(P.s + P.n - 1), target: colName(P.t) + ':' + colName(P.t) });
await sleep(600);
const cv = fml(sh, 0, 0, 1, N)[0].map(x => Number(x));
const btn = [...document.querySelectorAll('.outline-btn')].find(b => /列/.test(b.title || ''));
await run("group", { action: "toggle", id: grp.ok.id }); await sleep(300);
const vc = visCols();
await run("group", { action: "toggle", id: grp.ok.id }); await sleep(300);
const hidden = [...vc].map((c, i) => c === '0' ? cv[i] : null).filter(x => x !== null);
const f = P.t <= P.s ? P.t : P.t - P.n;
const perm = (x) => (x >= P.s && x < P.s + P.n) ? x - P.s + f : (P.t <= P.s ? ((x >= P.t && x < P.s) ? x + P.n : x) : ((x >= P.s + P.n && x < P.t) ? x - P.n : x));
const mapped = []; for (let x = P.g0; x < P.g0 + P.gc; x++) mapped.push(perm(x)); const ms = [...mapped].sort((a, b) => a - b);
return { m: m.ok ?? m.err, title: btn ? btn.title : null, vis: vc, hidden, mappedSorted: ms, exact: ms.every((x, i) => i === 0 || x === ms[i - 1] + 1) };
'''

COL_CASES = [
    ("ck_cols",                      2, 3,  0, 1,  5),
    ("cols_between_up",              5, 3, 14, 2,  2),
    ("cols_S1_up_head_shifts",       9, 7, 14, 1,  2),
    ("cols_S2_down_tail_stays",      5, 5,  4, 3, 12),
    ("cols_N1_up_insert_into_group", 2, 8, 11, 1,  5),
    ("cols_within_group_up",         3, 9,  6, 2,  4),
]


def test_groups_cols_matrix(page):
    for name, g0, gc, s, n, t in COL_CASES:
        out = page(COLS, rows=8, cols=40, cells=[["h"]], params={"g0": g0, "gc": gc, "s": s, "n": n, "t": t})
        show("R-G " + name, out)


def test_groups_random60(page):
    """随机 60 组 (组区间, 被挪带, 落点)，走真实监听器。判读口径：分组的行映射后仍连续（有唯一正确答案）时，记录必须等于它。"""
    rnd = random.Random(20261216)
    cases = []
    while len(cases) < 60:
        g0 = rnd.randrange(0, 26); gc = rnd.randrange(1, 9)
        s = rnd.randrange(0, 28); n = rnd.randrange(1, 4)
        t = rnd.randrange(0, 29)
        if t == s or (s < t < s + n):
            continue
        cases.append([g0, gc, s, n, t])
    body = r'''
const N = 30;
sh.getRange(0, 0, N, 1).setValues(Array.from({ length: N }, (_, i) => [i + 1]));
await sleep(150);
const res = [];
for (let i = 0; i < P.cases.length; i++) {
  const c = P.cases[i]; const g0 = c[0], gc = c[1], s = c[2], n = c[3], t = c[4];
  // 每组一张新表（表名唯一），分组建在当时的活动表上
  const nm = 'R' + i;
  const w = wb.create(nm, 40, 8); wb.setActiveSheet(w); await sleep(350);
  w.getRange(0, 0, N, 1).setValues(Array.from({ length: N }, (_, k) => [k + 1]));
  await sleep(120);
  await run("group", { action: "create", kind: "row", start: g0, count: gc, sheet: nm });
  const m = await run("move-region", { by: "rows", sheet: nm, source: (s + 1) + ':' + (s + n), target: (t + 1) + ':' + (t + 1) });
  await sleep(500);
  const btns = [...document.querySelectorAll('.row-outline .outline-btn')].map(b => b.title);
  const rv = fml(w, 0, 0, N, 1).map(r => Number(r[0]));
  const f = t <= s ? t : t - n;
  const perm = (x) => (x >= s && x < s + n) ? x - s + f : (t <= s ? ((x >= t && x < s) ? x + n : x) : ((x >= s + n && x < t) ? x - n : x));
  const ms = []; for (let x = g0; x < g0 + gc; x++) ms.push(perm(x)); ms.sort((a, b) => a - b);
  const exact = ms.every((x, k) => k === 0 || x === ms[k - 1] + 1);
  const mm = btns.length ? /第 (\d+)(?:-(\d+))? 行/.exec(btns[btns.length - 1]) : null;
  const recStart = mm ? Number(mm[1]) - 1 : null, recCount = mm ? ((mm[2] ? Number(mm[2]) : Number(mm[1])) - Number(mm[1]) + 1) : null;
  let cat;
  if (g0 >= s && g0 + gc <= s + n) cat = 'inside';
  else if (t <= s ? (g0 >= t && g0 + gc <= s) : (g0 >= s + n && g0 + gc <= t)) cat = 'between';
  else if (g0 + gc <= Math.min(s, t) || g0 >= Math.max(s + n, t)) cat = 'untouched';
  else if (g0 < s && g0 + gc > s + n && f > g0 && f < g0 + gc) cat = 'within-group';
  else if (g0 < s + n && g0 + gc > s) cat = 'band-straddle';
  else cat = 'insert-into';
  const set = new Set(ms);
  const recRows = recStart != null ? Array.from({ length: recCount }, (_, k) => recStart + k) : [];
  res.push({ c: c.join('/'), cat, exact, ok: exact && recStart === ms[0] && recCount === ms.length, pure: recRows.every(x => set.has(x)),
             cover: recRows.length ? Math.round(recRows.filter(x => set.has(x)).length / ms.length * 100) / 100 : 0, title: btns[btns.length - 1] || null,
             rec: [recStart, recCount], exp: [ms[0], ms.length], m: m.ok ? undefined : m.err });
}
return res;
'''
    out = page(body, rows=40, cols=8, cells=[["h"]], params={"cases": cases})
    show("R-G random60", out)


def test_groups_within_group_collapsed(page):
    """组 4-12 行先折叠，再在组内把第 7-8 行挪到第 5 行前：数据全在组里，展开 / 再折叠都应当和原来一样。"""
    body = r'''
const N = 16;
const visRows = () => { const rd = sh._worksheet.getRowManager().getRowData() || {}; return [...Array(N)].map((_, i) => (rd[i] && rd[i].hd ? 0 : 1)).join(''); };
const rowVals = () => fml(sh, 0, 0, N, 1).map(r => Number(r[0]));
sh.getRange(0, 0, N, 1).setValues(Array.from({ length: N }, (_, i) => [i + 1])); await sleep(150);
const grp = await run("group", { action: "create", kind: "row", start: 3, count: 9 });
await run("group", { action: "toggle", id: grp.ok.id }); await sleep(300);
const title0 = document.querySelector('.row-outline .outline-btn')?.title;
const vis0 = visRows();
const m = await run("move-region", { by: "rows", source: "7:8", target: "5:5" });
await sleep(600);
const title1 = document.querySelector('.row-outline .outline-btn')?.title;
await run("group", { action: "toggle", id: grp.ok.id }); await sleep(300);
const visExpanded = visRows();
await run("group", { action: "toggle", id: grp.ok.id }); await sleep(300);
const visRe = visRows();
const hiddenRe = [...visRe].map((c, i) => c === '0' ? rowVals()[i] : null).filter(x => x !== null);
return { title0, vis0, m: m.ok ?? m.err, title1, visExpanded, visRe, hiddenWhenRecollapsed: hiddenRe, vals: rowVals() };
'''
    out = page(body, rows=30, cols=8, cells=[["h"]])
    show("R-G within_group_collapsed", out)


def test_groups_move_mutation_params(page):
    """正向 / 撤销 / 重做各发一次 move-rows mutation，参数长什么样（监听器就是靠它重映射的）。"""
    body = r'''
    const svc = api._commandService; const seen = [];
    const fn = (info) => { const id = String(info?.id || ''); if (/mutation\.move-(rows|columns)$/.test(id)) seen.push({ id, trigger: info.params?.trigger, sourceRange: info.params?.sourceRange, targetRange: info.params?.targetRange }); };
    svc.onCommandExecuted(fn);
    sh.getRange("A1:A12").setValues(Array.from({ length: 12 }, (_, i) => [i + 1])); await sleep(150);
    const a = await run("move-region", { by: "rows", source: "5:7", target: "2:2" });
    api.undo(); await sleep(300);
    api.redo(); await sleep(300);
    return { a: a.ok ?? a.err, seen: seen.map(x => ({ id: x.id, trigger: x.trigger, src: x.sourceRange && [x.sourceRange.startRow, x.sourceRange.endRow], tgt: x.targetRange && [x.targetRange.startRow, x.targetRange.endRow] })) };
    '''
    out = page(body, rows=30, cols=8, cells=[["h"]])
    show("R-G move_mutation_params", out)


# ===========================================================================
# R-R：shift delete 的 refErrors / refErrorCells（Y2 的修复质量）
# ===========================================================================

class TestRefErrors:
    def test_ref_errors_same_text_collision(self, page):
        """原有 =#REF!*10 一处；这次新断的公式断完也是 =#REF!*10（同文本）。总数应 1，列表会列出几格？"""
        body = r'''
        const r = await run("shift-range", { range: "B2:B3", op: "delete" });
        await sleep(400);
        return { r, d1: gm(sh, "D1"), e1: gm(sh, "E1") };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "h3", "=#REF!*10", "=B2*10"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
        ])
        show("R-R1 同文本的新旧断链", out)

    def test_ref_errors_more_than_20_cells(self, page):
        body = r'''
        const r = await run("shift-range", { range: "B2", op: "delete" });
        await sleep(600);
        return { r, listLen: (r.ok && r.ok.refErrorCells || []).length };
        '''
        out = page(body, rows=30, cols=40, cells=[["h", "x"], [None, "v", None] + ["=B2*10"] * 25])
        show("R-R2 一次断 25 个公式", out)

    def test_ref_errors_perf_two_big_sheets(self, page):
        body = r'''
        const t0 = performance.now(); const r = await run("shift-range", { range: "C2", op: "delete" }); const ms = Math.round(performance.now() - t0);
        return { ms, r: r.ok ?? r.err };
        '''
        rows = [[i, i + 1, "c%d" % i, i * 2, i * 3, i * 4, i * 5, i + 1] for i in range(1, 20001)]
        out = page(body, rows=20000, cols=8, cells=rows, extra_sheets=[{"name": "大表2", "rows": 20000, "cols": 8, "cells": rows}])
        show("R-R3 两张 2 万行 × 8 列的表：一次 shift delete 的耗时", out)

    def test_ref_errors_perf_sparse_far_cell(self, page):
        """10 万行 × 26 列的表，只有 A1 / B1 和 Z100000 有值：已用区域被拉到整张表。"""
        body = r'''
        sh.getRange(99999, 25).setValues([[1]]);
        await sleep(200);
        const used = sh.getDataRange().getRange();
        const t0 = performance.now(); const r = await run("shift-range", { range: "B1", op: "delete", direction: "left" }); const ms = Math.round(performance.now() - t0);
        return { used, ms, r: r.ok ?? r.err };
        '''
        out = page(body, rows=100000, cols=26, cells=[["h", "x"]])
        show("R-R4 已用区域被角落一个格子拉满整表时的 shift delete 耗时", out)

    def test_ref_errors_never_rendered_left(self, page):
        body = r'''
        const o = wb.getSheetByName("汇总");
        const r = await run("shift-range", { range: "B2:C3", op: "delete", direction: "left" });
        await sleep(400);
        return { r, a1: gm(o, "A1"), a2: gm(o, "A2") };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "h3", "k"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
        ], extra_sheets=[{"name": "汇总", "cells": [["=明细!B1", "=明细!C2"]]}])
        show("R-R5 delete left：别表断链计入", out)


# ===========================================================================
# R-N：空区域三条路径的边角（Y3 的修复质量）
# ===========================================================================

COMMON = r'''
const dirty = () => { const d = S.docs(); const x = d[d.length - 1]; return x ? !!x.dirty : null; };
'''


class TestNoopEdges:
    def test_noop_edges_copy_styled_only_source(self, page):
        body = r'''
        sh.getRange("C1:C2").setFontWeight("bold"); await sleep(250);
        const st0 = S.undoProbe().status;
        const a = await run("copy-range", { source: "C1:C2", target: "D1", what: "values" });
        const b = await run("copy-range", { source: "C1:C2", target: "E1", what: "formulas" });
        const c = await run("copy-range", { source: "C1:C2", target: "F1", what: "all" });
        await sleep(250);
        return { st0, a, b, c, dBold: bold(sh, "D1"), eBold: bold(sh, "E1"), fBold: bold(sh, "F1"), st: S.undoProbe().status };
        '''
        out = page(body, rows=30, cols=20, cells=[["hdr", None, None, None, None, None, None]])
        show("R-N1 copy：源只有样式（加粗的空格）", out)

    def test_noop_edges_copy_empty_source_onto_content(self, page):
        body = r'''
        const a = await run("copy-range", { source: "AA10:AA11", target: "C2:C3", what: "all" });
        await sleep(250);
        const after = fml(sh, 1, 2, 2, 1);
        api.undo(); await sleep(300);
        return { a, after, undo: fml(sh, 1, 2, 2, 1), st: S.undoProbe().status };
        '''
        out = page(body, rows=30, cols=40, cells=[["h"], [None, None, "old1"], [None, None, "old2"]])
        show("R-N2 copy：空源贴到有内容的目标（引擎清空目标，属真实改动）", out)

    def test_noop_edges_copy_colwidths(self, page):
        body = COMMON + r'''
        const d0 = dirty(); const st0 = S.undoProbe().status;
        const a = await run("copy-range", { source: "B:B", target: "F:F", what: "colWidths" });
        const b = await run("copy-range", { source: "AA10", target: "AB20", what: "colWidths" });
        await sleep(250);
        return { d0, a, b, w: [sh.getColumnWidth(1), sh.getColumnWidth(5), sh.getColumnWidth(26), sh.getColumnWidth(27)], st0, st: S.undoProbe().status, dirty: dirty() };
        '''
        out = page(body, rows=30, cols=40, cells=[["h", "x"]])
        show("R-N3 copy colWidths：列宽相同 / 两列都空时是否仍算改动", out)

    def test_noop_edges_copy_empty_source_onto_unstyled_merge(self, page):
        body = r'''
        const a = await run("copy-range", { source: "AA10:AB10", target: "B2:C2", what: "all" });
        const b = await run("copy-range", { source: "AA10:AB10", target: "B5:C5", what: "formats" });
        await sleep(250);
        return { a, b, merges: merges(sh), st: S.undoProbe().status };
        '''
        out = page(body, rows=30, cols=40, cells=[["h"]], merges=("B2:C2", "B5:C5"))
        show("R-N4 copy：空源贴到「只有无样式合并」的目标", out)

    def test_noop_edges_move_paths(self, page):
        body = r'''
        const out = {};
        out.crossEmpty = await run("move-region", { sheet: "旧表", source: "A1:A2", target: "D4" });
        sh.getRange("E1:E2").setFontWeight("bold"); sh.getRange("A3").setValues([["old"]]); await sleep(200);
        out.styledOnlyNoOverwrite = await run("move-region", { source: "E1:E2", target: "A3:A4" });
        out.styledOnlyOverwrite = await run("move-region", { source: "E1:E2", target: "A3:A4", overwrite: true });
        await sleep(250);
        out.a3 = g(sh, "A3"); out.aBold = bold(sh, "A1"); out.eBold = bold(sh, "E1");
        api.undo(); await sleep(300); out.a3_undo = g(sh, "A3");
        sh.getRange("H5:I6").merge(); await sleep(200);
        out.emptyMerge = await run("move-region", { source: "H5:I6", target: "K8" });
        await sleep(250); out.merges = merges(sh);
        out.emptyRows = await run("move-region", { by: "rows", source: "20:21", target: "10:10" });
        return out;
        '''
        out = page(body, rows=30, cols=40, cells=[["h"]], extra_sheets=[{"name": "旧表"}])
        show("R-N5 move：跨表空对空 / 源只有样式 / 空源 + overwrite / 源只有空合并 / 空行整行移动", out)

    def test_noop_edges_autofill_empty_source_onto_content(self, page):
        """源是空的、延伸区里有内容：填了之后延伸区还在吗？"""
        body = r'''
        const before = fml(sh, 0, 1, 6, 1);
        const a = await run("autofill-range", { source: "B1", target: "B1:B6", applyType: "series" });
        await sleep(250); const afterSeries = fml(sh, 0, 1, 6, 1);
        api.undo(); await sleep(300); const afterUndo1 = fml(sh, 0, 1, 6, 1);
        const b = await run("autofill-range", { source: "B1", target: "B1:B6", applyType: "copy" });
        await sleep(250); const afterCopy = fml(sh, 0, 1, 6, 1);
        api.undo(); await sleep(300); const afterUndo2 = fml(sh, 0, 1, 6, 1);
        const c = await run("autofill-range", { source: "B1", target: "B1:B6", applyType: "formats" });
        await sleep(250); const afterFormats = fml(sh, 0, 1, 6, 1);
        return { before, a, afterSeries, afterUndo1, b, afterCopy, afterUndo2, c, afterFormats };
        '''
        out = page(body, rows=30, cols=12, cells=[["h", None, "k"], [None, "v2"], [None, "v3"], [None, "v4"], [None, "v5"], [None, "v6"]])
        show("R-N6 autofill：源是空格、延伸区 B2:B6 有内容", out)

    def test_noop_edges_autofill_styled_and_merge_sources(self, page):
        body = r'''
        sh.getRange("D1:D2").setFontWeight("bold"); sh.getRange("F1:F2").merge(); await sleep(250);
        const a = await run("autofill-range", { source: "D1:D2", target: "D1:D6", applyType: "formats" });
        const b = await run("autofill-range", { source: "D1:D2", target: "D1:D6", applyType: "series" });
        const c = await run("autofill-range", { source: "F1:F2", target: "F1:F6" });
        await sleep(250);
        return { a, b, c, d5Bold: bold(sh, "D5"), merges: merges(sh), st: S.undoProbe().status };
        '''
        out = page(body, rows=30, cols=12, cells=[["hdr", None, None]])
        show("R-N7 autofill：源只有样式 / 源只有空合并", out)


# ===========================================================================
# R-C / R-P / R-X1：确认卡文案、目录与提示词实量、insert 的增长规则
# ===========================================================================

class TestCardsPromptGrowth:
    def test_cards_clear_notes(self, page):
        body = r'''
        const m = await import('/src/features/batchOps.ts');
        const note = (task, params) => m.batchOpConfirmNote(task, params, api);
        sh.getRange("A1:C2").setValues([["v1", "v2", "v3"], ["v4", "v5", "v6"]]);
        sh.getRange("B4:E13").merge();          // 10 行 × 4 列的无样式合并
        sh.getRange("G1:G2").setFontWeight("bold");
        await sleep(250);
        const out = {};
        out.note_content = note("clear-range", { range: "A1:C2", what: "all" });
        out.note_big_merge_formats = note("clear-range", { range: "B4:E13", what: "formats" });
        out.receipt_big_merge_formats = await run("clear-range", { range: "B4:E13", what: "formats" });
        out.note_styled_only = note("clear-range", { range: "G1:G2", what: "formats" });
        out.receipt_styled_only = await run("clear-range", { range: "G1:G2", what: "formats" });
        return out;
        '''
        out = page(body, rows=30, cols=12, cells=[["h", None, None]])
        show("R-C1 clear 确认卡附注与回执", out)

    def test_cards_agent_card_for_merge_only_formats(self, page):
        body = r'''
        const openSidebar = async () => {
          if (!document.querySelector('.agent-sidebar')) { document.querySelector('button[aria-label="打开智能侧边栏"]')?.click(); await sleep(400); }
          const mb = document.querySelector('.agent-status-mode');
          for (let i = 0; i < 3 && mb && mb.textContent !== '自主'; i++) { mb.click(); await sleep(100); }
        };
        const sendMsg = async (text) => {
          const ta = document.querySelector('.agent-inputbox textarea');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
          setter.call(ta, text); ta.dispatchEvent(new Event('input', { bubbles: true }));
          await sleep(120);
          document.querySelector('.agent-composer .agent-btn.primary')?.click();
        };
        const calls = [];
        S.agentMock = async (opts) => {
          const msgs = opts.messages || []; let lastUser = -1;
          for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { lastUser = i; break; }
          const tools = msgs.slice(lastUser + 1).filter(m => m.role === 'tool');
          calls.push(tools.map(m => String(m.content || '')));
          if (tools.length === 0) return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'task', arguments: JSON.stringify({ task: 'clear-range', params: { sheet: '明细', range: 'B5:C5', what: 'formats' } }) } }] } }] };
          return { choices: [{ message: { role: 'assistant', content: '好了' } }] };
        };
        sh.getRange("B5:C5").merge(); await sleep(250);
        await openSidebar();
        await sendMsg('清掉 B5:C5 的格式');
        let card = false; for (let i = 0; i < 70 && !document.querySelector('.agent-confirm'); i++) await sleep(100); card = !!document.querySelector('.agent-confirm');
        const note = document.querySelector('.agent-confirm-note')?.textContent || '';
        document.querySelector('.agent-confirm .agent-btn.primary')?.click();
        for (let i = 0; i < 100 && calls.length < 2; i++) await sleep(100);
        await sleep(300);
        document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click(); await sleep(200);
        delete S.agentMock;
        return { card, note, tool: calls[1] ? calls[1][0] : null };
        '''
        out = page(body, rows=30, cols=12, cells=[["h", None, None]])
        show("R-C2 助手链路：只有无样式合并的区域 clear formats", out)

    def test_prompt_catalog_and_size(self, page):
        body = r'''
        const M = await import('/src/aiManual.ts');
        const T = await import('/src/tasks.ts');
        const A = await import('/src/agent.ts');
        const copyZh = T.TASKS.find(t => t.id === 'copy-range').description, copyEn = T.TASKS_EN['copy-range'].description;
        return { tasksLen: T.TASKS.length, enumLen: (A.agentTools().find(t => t.function && t.function.name === 'task').function.parameters.properties.task.enum || []).length,
                 manualZh: M.buildAiManual('', '', 30).length, catalogZh: T.taskCatalog().length, system: A.agentSystemPrompt().length,
                 zhHas: copyZh.includes('贴到别的位置不继承源列的数字格式'), enHas: copyEn.includes("does not inherit the source column's number formats") };
        '''
        out = page(body, rows=10, cols=6, cells=[["h"]])
        show("R-P1 目录文案与提示词实量", out)

    def test_growth_right_insert_rule(self, page):
        body = r'''
        const cols = () => sh.getMaxColumns();
        const out = { c0: cols() };
        // 行 2 只有 A2 / B2 有内容（都在 D2 左边），D2 右边是空的
        out.a = await run("shift-range", { range: "D2", op: "insert", direction: "right" }); out.c1 = cols();
        // 行 5 完全是空的
        out.b = await run("shift-range", { range: "E5", op: "insert", direction: "right" }); out.c2 = cols();
        return out;
        '''
        out = page(body, rows=30, cols=12, cells=[["h1", "h2"], ["a1", "b1"]])
        show("R-X1 右插：该行只有 range 左边有内容时会不会加列", out)
