"""批量区域操作 API：无头剪贴板 spike + Univer 引擎行为钉死 + 任务层测试。

B0（本阶段只含 TestClipboardSpike + TestEngineFacts）：
  - 需要 dev server 已运行（SHEETPI_URL，默认 harness.py 的 5188；本分支开发用 5189）。
  - 断言值都是在本机真实 Chrome + SheetPi dev 构建上跑探针确认过的引擎实际行为。
  - 与规划文档不一致之处按协调者裁定「钉实际行为」，并在测试注释里标明；B6 汇总入报告。

测试数据全部为自造示例（甲/乙/丙、item/amount/note、12345 等），不含任何真实业务数据。
"""
import itertools
import json

import pytest

from harness import launch_chrome, dispose, js


# ---------------------------------------------------------------------------
# 快照构造（与规划附录 A 一致：cellData 嵌套 {行: {列: cell}}；公式保留前导 '='）
# ---------------------------------------------------------------------------

def _rect(a1):
    refs = a1.split(":")
    if len(refs) == 1:
        refs = refs * 2

    def cell(ref):
        letters = "".join(ch for ch in ref if ch.isalpha()).upper()
        row = int("".join(ch for ch in ref if ch.isdigit())) - 1
        col = 0
        for ch in letters:
            col = col * 26 + ord(ch) - 64
        return row, col - 1

    (r1, c1), (r2, c2) = cell(refs[0]), cell(refs[1])
    return {
        "startRow": min(r1, r2),
        "startColumn": min(c1, c2),
        "endRow": max(r1, r2),
        "endColumn": max(c1, c2),
    }


def _cell(v):
    if isinstance(v, dict):
        return v
    if isinstance(v, bool):
        return {"v": v, "t": 1}
    if isinstance(v, (int, float)):
        return {"v": v, "t": 2}
    if isinstance(v, str) and v.startswith("="):
        # 快照里的公式文本保留前导 '='（Univer 的 f 字段惯例）
        return {"f": v, "v": None}
    return {"v": v, "t": 1}


def _cell_data(cells):
    out = {}
    for r, row in enumerate(cells or ()):
        for c, v in enumerate(row or ()):
            if v is None:
                continue
            out.setdefault(str(r), {})[str(c)] = _cell(v)
    return out


def _sheet(sid, name, rows, cols, cells, merges=()):
    return {
        "id": sid,
        "name": name,
        "rowCount": rows,
        "columnCount": cols,
        "cellData": _cell_data(cells),
        "mergeData": [_rect(m) for m in merges],
    }


_SNAP_SEQ = itertools.count(1)


def _snap(sheets, styles=None, name="批量操作"):
    smap = {s["id"]: s for s in sheets}
    return {
        "id": "batch%d" % next(_SNAP_SEQ),
        "name": name,
        "sheetOrder": list(smap),
        "sheets": smap,
        "styles": styles or {},
    }


def _col(rows):
    """把单列二维数组压成列表，便于断言。"""
    return [r[0] for r in rows]


# ---------------------------------------------------------------------------
# 页面内辅助函数（PRELUDE 已有 S/sleep/api/C/mk/load/lastDoc，这里不重复声明）
# ---------------------------------------------------------------------------

HELPERS = r'''
const R = (r1, c1, r2, c2) => ({ startRow: r1, endRow: r2, startColumn: c1, endColumn: c2 });
const a1 = (s) => { try { return String(s.getSelection()?.getActiveRange?.()?.getA1Notation?.()); } catch (e) { return 'n/a'; } };
const activeName = () => api.getActiveWorkbook().getActiveSheet().getSheetName();
const merges = (s) => { try { return (s.getMergeData ? s.getMergeData() : []).map(m => { let r = null; try { r = m.getRange ? m.getRange() : (m.range || m); } catch (e) {} return r && typeof r === 'object' ? `${r.startRow},${r.startColumn}:${r.endRow},${r.endColumn}` : String(m); }); } catch (e) { return "ERR:" + e.message; } };
const g = (s, ref) => { try { const c = s.getRange(ref).getCellDatas()[0][0]; return c ? { v: c.v ?? null, f: c.f ?? null, t: c.t ?? null, s: c.s ?? null } : null; } catch (e) { return 'ERR:' + e.message; } };
const gm = (s, ref) => { const c = g(s, ref); return c ? (c.f ? '=' + String(c.f).replace(/^=/, '') : JSON.stringify(c.v)) : '∅'; };
const fml = (s, r, c, h, w) => s.getRange(r, c, h, w).getCellDatas().map(row => row.map(x => x ? (x.f ? '=' + String(x.f).replace(/^=/, '') : JSON.stringify(x.v ?? null)) : '∅'));
const dump = (s, r, c, h, w) => s.getRange(r, c, h, w).getCellDatas().map(row => row.map(x => x ? { v: x.v ?? null, f: x.f ?? null, t: x.t ?? null, s: x.s ?? null } : null));
const bold = (s, ref) => { try { return !!s.getRange(ref).getCellStyle()?.bold; } catch (e) { return 'ERR:' + e.message; } };
const contentGrid = (s, r, c, h, w) => s.getRange(r, c, h, w).getCellDatas().map(row => row.map(x => !!x && ((x.v !== null && x.v !== undefined && String(x.v).trim() !== "") || (x.f !== null && x.f !== undefined && String(x.f).trim() !== ""))));
const boldGrid = (s, r, c, h, w) => s.getRange(r, c, h, w).getCellDatas().map((row, ri) => row.map((x, ci) => { if (!x) return false; try { return !!s.getRange(r + ri, c + ci, 1, 1).getCellStyle()?.bold; } catch (e) { return false; } }));
const vals = (s, r, c, h, w) => s.getRange(r, c, h, w).getCellDatas().map(row => row.map(x => x ? `${JSON.stringify(x.v ?? null)}${x.f ? ' f=' + x.f : ''}` : '∅').join(' | '));
const run = async (task, params) => { try { return { ok: await S.runTask(task, params) }; } catch (e) { return { err: String(e.message || e) }; } };
const mkFilter = async (sh, rangeA1, col, keep) => { const f = sh.getRange(rangeA1).createFilter(); await sleep(100); f.setColumnFilterCriteria(col, { colId: col, filters: { filters: keep, blank: false } }); await sleep(150); return sh.getFilter().getFilteredOutRows(); };
const tabColor = (name) => { const e = [...document.querySelectorAll('span.univer-truncate')].find(x => String(x.textContent || '').trim() === name); return e ? getComputedStyle(e).color : null; };
const uiActive = (...names) => { const cs = names.map(tabColor); const i = cs.findIndex(c => c && cs.filter(x => x === c).length === 1); return i >= 0 ? names[i] : null; };
const clipSvc = async () => { const m = await import('/node_modules/.vite/deps/@univerjs_preset-sheets-core.js'); return api._injector.get(m.ISheetClipboardService); };
const PT = { all: 'default-paste', values: 'special-paste-value', formulas: 'special-paste-formula', formats: 'special-paste-format', colWidths: 'special-paste-col-width' };
const doPaste = async (clip, from, src, what, to, dst) => {
  const cc = clip.generateCopyContent(from.unitId, from.subUnitId, src, { copyType: 'COPY' });
  clip.copyContentCache().set(cc.copyId, { unitId: to.unitId, subUnitId: from.subUnitId, range: cc.discreteRange, matrix: cc.matrixFragment, copyType: 'COPY', skipCellCopy: false });
  try { return await clip.pasteByCopyId(cc.copyId, PT[what], { unitId: to.unitId, subUnitId: to.subUnitId, range: dst }); }
  finally { clip.setShowMenu(false); clip.copyContentCache().del(cc.copyId); }
};
const moveRange = (fromSub, toSub, fromRange, toRange) => api.executeCommand("sheet.command.move-range", {
  unitId, subUnitId: fromSub, fromUnitId: unitId, fromSubUnitId: fromSub, toUnitId: unitId, toSubUnitId: toSub, fromRange, toRange,
});
'''


@pytest.fixture(scope="module")
def chrome():
    proc, sess = launch_chrome("batch_ops")
    try:
        if not sess.open_app():
            pytest.fail("SheetPi 未就绪：请确认 dev server 在 SHEETPI_URL 上运行（并已 warm up）")
        yield sess
    finally:
        dispose(sess)


@pytest.fixture
def page(chrome):
    """载入一份自造快照并返回 page(body, ...) -> JSON。"""

    def go(body, *, cells=None, name="批量操作", sheet_name="明细", rows=60, cols=24,
           extra_sheets=(), params=None, merges=(), styles=None):
        sheets = [_sheet("s1", sheet_name, rows, cols, cells if cells is not None else [], merges=merges)]
        next_id = 2
        for ex in extra_sheets:
            sid = ex.get("id", "s%d" % next_id)
            next_id += 1
            sheets.append(_sheet(
                sid, ex["name"], ex.get("rows", 60), ex.get("cols", 24),
                ex.get("cells", []), ex.get("merges", ()),
            ))
        snap = _snap(sheets, styles=styles, name=name)
        setup = (
            "const P = %s;\n" % json.dumps(params or {}, ensure_ascii=False)
            + "const SNAP = %s;\n" % json.dumps(snap, ensure_ascii=False)
            + "await S.loadSnapshot(SNAP, SNAP.name + '.xlsx', null);\n"
            + "await sleep(700);\n"
            + "const sh = api.getActiveWorkbook().getActiveSheet();\n"
            + "const wb = api.getActiveWorkbook();\n"
            + "const unitId = wb.getId();\n"
            + "const sid = sh.getSheetId();\n"
        )
        return chrome.ev(js(HELPERS + setup + body))

    return go


CLIP_STUB = r'''
let writeTextCalls = 0;
try { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { writeTextCalls++; } }, configurable: true }); } catch (e) {}
'''


# ===========================================================================
# TestClipboardSpike（12 条）— 钉死无头剪贴板通道（copyContentCache + pasteByCopyId）
# ===========================================================================

class TestClipboardSpike:
    def test_s1_no_selection_no_system_clipboard(self, page):
        body = CLIP_STUB + r'''
        const clip = await clipSvc();
        const sel0 = a1(sh);
        const cc = clip.generateCopyContent(unitId, sid, R(0,0,1,1), { copyType: 'COPY' });
        const selAfterGen = a1(sh);
        const st0 = S.undoProbe();
        const okPaste = await doPaste(clip, { unitId, subUnitId: sid }, R(0,0,1,1), 'all', { unitId, subUnitId: sid }, R(0,2,1,3));
        await sleep(150);
        const selAfterPaste = a1(sh);
        const st1 = S.undoProbe();
        const valsAfter = fml(sh,0,2,2,2);
        api.undo(); await sleep(150);
        const valsUndo = fml(sh,0,2,2,2);
        const st2 = S.undoProbe();
        return { sel0, selAfterGen, st0: st0.status, okPaste, selAfterPaste, st1: st1.status, undoIds: st1.topUndo?.undoIds, valsAfter, valsUndo, st2: st2.status, wc: writeTextCalls };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "old1", "old2"],
            ["a1", "b1", None, None],
        ])
        assert out["sel0"] == "A1"
        assert out["selAfterGen"] == "A1"
        assert out["st0"] == {"undos": 0, "redos": 0}
        assert out["okPaste"] is True
        assert out["selAfterPaste"] == "C1:D2"
        assert out["st1"]["undos"] == 1
        assert "sheet.mutation.set-range-values" in out["undoIds"]
        assert out["valsAfter"] == [['"h1"', '"h2"'], ['"a1"', '"b1"']]
        assert out["valsUndo"] == [['"old1"', '"old2"'], ["∅", "∅"]]
        assert out["st2"] == {"undos": 0, "redos": 1}
        assert out["wc"] == 0  # 全程不走系统剪贴板

    @pytest.mark.parametrize("what", ["all", "formulas", "values", "formats", "colWidths"])
    def test_s2_paste_types(self, page, what):
        body = CLIP_STUB + r'''
        const clip = await clipSvc();
        sh.getRange("A1").setFontWeight("bold");
        sh.getRange("B2").setFontWeight("bold");
        sh.setColumnWidth(0, 200);
        sh.setColumnWidth(3, 150);
        await sleep(350);
        const ok = await doPaste(clip, { unitId, subUnitId: sid }, R(0,0,1,1), P.what, { unitId, subUnitId: sid }, R(0,3,1,4));
        await sleep(250);
        return {
          ok, wc: writeTextCalls,
          f: [gm(sh,"D1"), gm(sh,"D2"), gm(sh,"E1"), gm(sh,"E2")],
          bold: [bold(sh,"D1"), bold(sh,"D2"), bold(sh,"E1"), bold(sh,"E2")],
          merges: merges(sh),
          widths: [sh.getColumnWidth(0), sh.getColumnWidth(1), sh.getColumnWidth(3), sh.getColumnWidth(4)],
          sel: a1(sh),
        };
        '''
        out = page(body, rows=30, cols=12, params={"what": what}, cells=[
            ["hdr", None, None, "old1", "old2"],
            [2, "=A2*10", None, "old3", "old4"],
        ], merges=("A1:B1",))
        assert out["wc"] == 0
        assert out["ok"] is True
        assert out["sel"] == "D1:E2"
        if what == "all":
            assert out["f"] == ['"hdr"', "2", "∅", "=D2*10"]
            assert out["bold"] == [True, False, False, True]
            assert sorted(out["merges"]) == ["0,0:0,1", "0,3:0,4"]
            assert out["widths"] == [200, 88, 150, 88]
        elif what == "values":
            assert out["f"] == ['"hdr"', "2", "∅", "20"]
            assert out["bold"] == [False, False, False, False]
            assert out["merges"] == ["0,0:0,1"]
            assert out["widths"] == [200, 88, 150, 88]
        elif what == "formulas":
            assert out["f"] == ['"hdr"', "2", "∅", "=D2*10"]
            assert out["bold"] == [False, False, False, False]
            assert out["merges"] == ["0,0:0,1"]
            assert out["widths"] == [200, 88, 150, 88]
        elif what == "formats":
            assert out["f"] == ['"old1"', '"old3"', '"old2"', '"old4"']
            assert out["bold"] == [True, False, False, True]
            assert sorted(out["merges"]) == ["0,0:0,1", "0,3:0,4"]
            assert out["widths"] == [200, 88, 150, 88]
        else:  # colWidths
            assert out["f"] == ['"old1"', '"old3"', '"old2"', '"old4"']
            assert out["bold"] == [False, False, False, False]
            assert out["merges"] == ["0,0:0,1"]
            assert out["widths"] == [200, 88, 200, 88]
            assert out["widths"][3] == out["widths"][1]

    def test_s3_values_use_cached_value(self, page):
        body = r'''
        const clip = await clipSvc();
        const okReady = await doPaste(clip, { unitId, subUnitId: "s2" }, R(1,0,1,0), "values", { unitId, subUnitId: sid }, R(0,2,0,2));
        await sleep(150);
        const ready = { c1: g(sh, "C1"), active: activeName() };
        sh.getRange("A8").setFormula("=1+2");
        const immOk = await doPaste(clip, { unitId, subUnitId: sid }, R(7,0,7,0), "values", { unitId, subUnitId: sid }, R(7,2,7,2));
        const immVal = g(sh, "C8");
        await sleep(200);
        const afterWait = { a8: g(sh, "A8"), c8: g(sh, "C8") };
        const secondOk = await doPaste(clip, { unitId, subUnitId: sid }, R(7,0,7,0), "values", { unitId, subUnitId: sid }, R(7,2,7,2));
        await sleep(150);
        const c8b = g(sh, "C8");
        return { okReady, ready, immOk, immVal, afterWait, secondOk, c8b };
        '''
        out = page(body, rows=30, cols=12, cells=[["h"]], extra_sheets=[
            {"name": "汇总", "cells": [[None], ["=1+2"]]},
        ])
        assert out["okReady"] is True
        assert out["ready"]["c1"]["v"] == 3
        assert out["ready"]["c1"]["f"] is None
        assert out["ready"]["active"] == "明细"
        assert out["immOk"] is True
        assert out["immVal"] is None  # 刚写入公式未结算，values 粘贴拿不到缓存值
        assert out["afterWait"]["a8"]["v"] == 3
        assert out["afterWait"]["a8"]["f"] == "=1+2"
        assert out["afterWait"]["c8"] is None
        assert out["secondOk"] is True
        assert out["c8b"]["v"] == 3
        assert out["c8b"]["f"] is None

    def test_s4_single_undo_and_noop(self, page):
        # (a) 同位置粘贴：引擎实际仍压入撤销栈（规划 K5 原以为 no-op；协调者裁定钉实际）
        body_a = r'''
        const clip = await clipSvc();
        const cc = clip.generateCopyContent(unitId, sid, R(0,0,1,1), { copyType: 'COPY' });
        clip.copyContentCache().set(cc.copyId, { unitId, subUnitId: sid, range: cc.discreteRange, matrix: cc.matrixFragment, copyType: 'COPY', skipCellCopy: false });
        const st0 = S.undoProbe();
        let res = null;
        try { res = await clip.pasteByCopyId(cc.copyId, PT.all, { unitId, subUnitId: sid, range: R(0,0,1,1) }); }
        finally { clip.setShowMenu(false); clip.copyContentCache().del(cc.copyId); }
        await sleep(150);
        const st1 = S.undoProbe();
        const d1 = fml(sh,0,0,2,2);
        api.undo(); await sleep(150);
        const d2 = fml(sh,0,0,2,2);
        const st2 = S.undoProbe();
        return { res, st0: st0.status, st1: st1.status, undoIds: st1.topUndo?.undoIds, d1, d2, st2: st2.status };
        '''
        a = page(body_a, rows=30, cols=10, cells=[["h1", "h2"], ["a1", "b1"]])
        assert a["res"] is True
        assert a["st0"] == {"undos": 0, "redos": 0}
        assert a["st1"]["undos"] == 1
        assert "sheet.mutation.set-range-values" in a["undoIds"]
        assert a["d1"] == [['"h1"', '"h2"'], ['"a1"', '"b1"']]
        assert a["d2"] == a["d1"]
        assert a["st2"] == {"undos": 0, "redos": 1}

        # (b) 同位置 values 粘贴：公式被缓存值替换，撤销恢复公式（协调者裁定钉实际）
        body_b = r'''
        const clip = await clipSvc();
        const cc = clip.generateCopyContent(unitId, sid, R(0,0,1,1), { copyType: 'COPY' });
        clip.copyContentCache().set(cc.copyId, { unitId, subUnitId: sid, range: cc.discreteRange, matrix: cc.matrixFragment, copyType: 'COPY', skipCellCopy: false });
        let res = null;
        try { res = await clip.pasteByCopyId(cc.copyId, PT.values, { unitId, subUnitId: sid, range: R(0,0,1,1) }); }
        finally { clip.setShowMenu(false); clip.copyContentCache().del(cc.copyId); }
        await sleep(150);
        const st1 = S.undoProbe();
        const d1 = fml(sh,0,0,2,2);
        api.undo(); await sleep(150);
        const d2 = fml(sh,0,0,2,2);
        const st2 = S.undoProbe();
        return { res, st1: st1.status, d1, d2, st2: st2.status };
        '''
        b = page(body_b, rows=30, cols=10, cells=[["h1", "=1+2"], ["a1", 5]])
        assert b["res"] is True
        assert b["st1"]["undos"] == 1
        assert b["d1"] == [['"h1"', "3"], ['"a1"', "5"]]
        assert b["d2"] == [['"h1"', "=1+2"], ['"a1"', "5"]]
        assert b["st2"] == {"undos": 0, "redos": 1}

        # (c) 正常异位置粘贴：一次撤销回到原值
        body_c = r'''
        const clip = await clipSvc();
        const st0 = S.undoProbe();
        const ok = await doPaste(clip, { unitId, subUnitId: sid }, R(0,0,1,1), 'all', { unitId, subUnitId: sid }, R(0,2,1,3));
        await sleep(150);
        const st1 = S.undoProbe();
        const d1 = fml(sh,0,2,2,2);
        api.undo(); await sleep(150);
        const d2 = fml(sh,0,2,2,2);
        const st2 = S.undoProbe();
        return { ok, st0: st0.status, st1: st1.status, d1, d2, st2: st2.status };
        '''
        c = page(body_c, rows=30, cols=10, cells=[
            ["h1", "h2", "old1", "old2"],
            ["a1", "b1", None, None],
        ])
        assert c["ok"] is True
        assert c["st0"] == {"undos": 0, "redos": 0}
        assert c["st1"]["undos"] == 1
        assert c["d1"] == [['"h1"', '"h2"'], ['"a1"', '"b1"']]
        assert c["d2"] == [['"old1"', '"old2"'], ["∅", "∅"]]
        assert c["st2"] == {"undos": 0, "redos": 1}

    def test_s5_cross_sheet_undo(self, page):
        body = r'''
        const active0 = activeName();
        const clip = await clipSvc();
        const ok = await doPaste(clip, { unitId, subUnitId: "s2" }, R(0,0,1,1), 'all', { unitId, subUnitId: "s3" }, R(2,1,3,2));
        await sleep(200);
        const active1 = activeName();
        const oldSh = wb.getSheetByName("旧表");
        const srcSh = wb.getSheetByName("汇总");
        const destVals = fml(oldSh,2,1,2,2);
        const srcVals = fml(srcSh,0,0,2,2);
        const st1 = S.undoProbe();
        api.undo(); await sleep(200);
        const active2 = activeName();
        const s3vals = fml(oldSh,2,1,2,2);
        const st2 = S.undoProbe();
        return { active0, ok, active1, destVals, srcVals, st1: st1.status, active2, s3vals, st2: st2.status };
        '''
        out = page(body, rows=30, cols=12, cells=[["main"]], extra_sheets=[
            {"name": "汇总", "cells": [["src1", "src2"], ["s3", "s4"]]},
            {"name": "旧表", "cells": [["old"]]},
        ])
        assert out["active0"] == "明细"
        assert out["ok"] is True
        assert out["active1"] == "旧表"
        assert out["destVals"] == [['"src1"', '"src2"'], ['"s3"', '"s4"']]
        assert out["srcVals"] == [['"src1"', '"src2"'], ['"s3"', '"s4"']]
        assert out["st1"]["undos"] == 1
        assert out["active2"] == "旧表"
        assert out["s3vals"] == [["∅", "∅"], ["∅", "∅"]]
        assert out["st2"] == {"undos": 0, "redos": 1}

    def test_s6_refused_leaves_data(self, page):
        body = r'''
        const clip = await clipSvc();
        const st0 = S.undoProbe();
        const beforeMerges = merges(sh);
        const okHalf = await doPaste(clip, { unitId, subUnitId: sid }, R(0,0,0,0), 'values', { unitId, subUnitId: sid }, R(0,5,0,5));
        await sleep(150);
        const afterMerges = merges(sh);
        const row0 = fml(sh,0,0,1,10);
        const cells = [g(sh,"F1"), g(sh,"G1"), g(sh,"H1")];
        const st1 = S.undoProbe();
        return { st0: st0.status, beforeMerges, okHalf, afterMerges, row0, cells, st1: st1.status, topUndo: st1.topUndo };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["keep", None, None, None, None, "x1", "x2", "x3"],
            ["a2"],
        ], merges=("F1:H1", "A2:A3"))
        assert out["st0"] == {"undos": 0, "redos": 0}
        assert out["beforeMerges"] == ["0,5:0,7", "1,0:2,0"]
        assert out["okHalf"] is False  # 半覆盖合并格：拒绝
        assert out["afterMerges"] == ["0,5:0,7", "1,0:2,0"]
        assert out["row0"] == [['"keep"', "∅", "∅", "∅", "∅", '"x1"', '"x2"', '"x3"', "∅", "∅"]]
        assert [c["v"] for c in out["cells"]] == ["x1", "x2", "x3"]
        assert out["st1"] == {"undos": 0, "redos": 0}
        assert out["topUndo"] is None

    def test_s7_filter_hidden_rows_skipped(self, page):
        body = r'''
        const clip = await clipSvc();
        const fout = await mkFilter(sh, "A1:C4", 0, ["h1", "keep", "keep2"]);
        const cc = clip.generateCopyContent(unitId, sid, R(0,0,3,2), { copyType: 'COPY' });
        const plain = String(cc.plain || "");
        const ccHiddenOnly = clip.generateCopyContent(unitId, sid, R(2,0,2,2), { copyType: 'COPY' });
        const hiddenPlain = String(ccHiddenOnly.plain || "");
        sh.hideRows(1, 1); // 手动隐藏 keep 这一行
        await sleep(80);
        const ccManual = clip.generateCopyContent(unitId, sid, R(0,0,3,2), { copyType: 'COPY' });
        const manualPlain = String(ccManual.plain || "");
        const ccRowHidden = clip.generateCopyContent(unitId, sid, R(1,0,1,2), { copyType: 'COPY' });
        return {
          fout,
          range: cc.discreteRange,
          plain,
          hiddenRange: ccHiddenOnly.discreteRange,
          hiddenPlain,
          manualRange: ccManual.discreteRange,
          manualPlain,
          rowHiddenPlain: String(ccRowHidden.plain || ""),
        };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "h3"],
            ["keep", "k1", "x1"],
            ["hide", "h2", "x2"],
            ["keep2", "k2", "x3"],
        ])
        assert out["fout"] == [2]
        assert out["range"] == {"rows": [0, 1, 3], "cols": [0, 1, 2]}
        assert out["plain"] == "h1\th2\th3\nkeep\tk1\tx1\nkeep2\tk2\tx3"
        assert out["hiddenRange"] == {"rows": [], "cols": [0, 1, 2]}
        assert out["hiddenPlain"] == ""
        # 手动隐藏的行仍会被复制（只有筛选隐藏的行被跳过）
        assert out["manualRange"] == {"rows": [0, 1, 3], "cols": [0, 1, 2]}
        assert out["manualPlain"] == "h1\th2\th3\nkeep\tk1\tx1\nkeep2\tk2\tx3"
        assert out["rowHiddenPlain"] == "keep\tk1\tx1"

    def test_s8_side_effects_cleaned(self, page):
        body = CLIP_STUB + r'''
        const clip = await clipSvc();
        const menu0 = !!clip.getPasteMenuVisible();
        const cc2 = clip.generateCopyContent(unitId, sid, R(0,0,1,1), { copyType: 'COPY' });
        clip.copyContentCache().set(cc2.copyId, { unitId, subUnitId: sid, range: cc2.discreteRange, matrix: cc2.matrixFragment, copyType: 'COPY', skipCellCopy: false });
        const lastId = clip.copyContentCache().getLastCopyId();
        const cachedBefore = !!clip.copyContentCache().get(cc2.copyId);
        const okPaste2 = await clip.pasteByCopyId(cc2.copyId, PT.all, { unitId, subUnitId: sid, range: R(0,4,1,5) });
        await sleep(150);
        const selAfterPaste = a1(sh);
        const menu1 = !!clip.getPasteMenuVisible();
        const cachedAfterPaste = !!clip.copyContentCache().get(cc2.copyId);
        clip.setShowMenu(false);
        const menu2 = !!clip.getPasteMenuVisible();
        clip.copyContentCache().del(cc2.copyId);
        const cachedAfterDel = !!clip.copyContentCache().get(cc2.copyId);
        return { menu0, lastId, sameId: lastId === cc2.copyId, cachedBefore, okPaste2, selAfterPaste, menu1, cachedAfterPaste, menu2, cachedAfterDel, wc: writeTextCalls };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "old1", "old2"],
            ["a1", "b1", None, None],
        ])
        assert out["menu0"] is False
        assert out["sameId"] is True
        assert out["cachedBefore"] is True
        assert out["okPaste2"] is True
        assert out["selAfterPaste"] == "E1:F2"
        assert out["menu1"] is True
        assert out["cachedAfterPaste"] is True
        assert out["menu2"] is False
        assert out["cachedAfterDel"] is False
        assert out["wc"] == 0


# ===========================================================================
# TestEngineFacts（21 条）— 钉死 Univer 引擎实际行为（规划 §1.2 / 附录 A.3）
#
# 协调者裁定（2026-12-15）：以下与规划预期不一致处一律「钉实际行为」并在注释标明，
# 任务层设计不变；B6 报告统一列「与规划出入」：
#   ① 同位置粘贴仍进撤销栈（含公式被缓存值替换、可撤销恢复）
#   ② 单数字种子 SERIES 照抄（5,5,5,5），不是按步长 1
#   ③ autofill 目标在源内清源尾、斜向/双向矩形等怪行为照实钉
#   ④ 合并格移动出负行 → getMergeData 抛 Range is out of bounds（记录引擎事实）
#   ⑤ withActiveSheet 必须无条件 activate（快照 mergeData 未注册到 RefRangeService）
#   ⑥ 快照 cellData 用嵌套结构、公式保留前导 '='
# ===========================================================================

class TestEngineFacts:
    def test_paste_target_shape(self, page):
        # 任务层先用形状校验拦住；这里只钉引擎自己的铺排行为（目标大于源时平铺重复）
        body = r'''
        const clip = await clipSvc();
        const ok1 = await doPaste(clip, { unitId, subUnitId: sid }, R(0,0,0,1), "all", { unitId, subUnitId: sid }, R(0,3,0,3));
        await sleep(120);
        const a = fml(sh,0,3,1,2);
        const ok2 = await doPaste(clip, { unitId, subUnitId: sid }, R(2,0,3,1), "all", { unitId, subUnitId: sid }, R(4,5,4,5));
        await sleep(120);
        const b = fml(sh,4,5,2,2);
        const ok3 = await doPaste(clip, { unitId, subUnitId: sid }, R(0,0,0,1), "all", { unitId, subUnitId: sid }, R(0,7,0,12));
        await sleep(120);
        const c = fml(sh,0,7,1,6);
        return { ok1, a, ok2, b, ok3, c };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["p", "q"],
            [],
            ["a", "b"],
            ["c", "d"],
        ])
        assert out["ok1"] is True
        assert out["a"] == [['"p"', '"q"']]
        assert out["ok2"] is True
        assert out["b"] == [['"a"', '"b"'], ['"c"', '"d"']]
        assert out["ok3"] is True
        assert out["c"] == [['"p"', '"q"', '"p"', '"q"', '"p"', '"q"']]

    def test_paste_empty_and_values(self, page):
        body = r'''
        const clip = await clipSvc();
        const beforeDisp = sh.getRange(1,0,2,1).getDisplayValues();
        const okEmpty = await doPaste(clip, { unitId, subUnitId: sid }, R(0,0,0,1), "all", { unitId, subUnitId: sid }, R(0,2,0,3));
        await sleep(120);
        const afterEmpty = {
          cells: dump(sh,0,2,1,2)[0],
          disp: sh.getRange(0,2,1,2).getDisplayValues()[0],
        };
        const okValues = await doPaste(clip, { unitId, subUnitId: sid }, R(1,0,2,0), "values", { unitId, subUnitId: sid }, R(1,5,2,5));
        await sleep(150);
        const elsewhere = {
          dump: dump(sh,1,5,2,1),
          disp: sh.getRange(1,5,2,1).getDisplayValues(),
        };
        const okInPlace = await doPaste(clip, { unitId, subUnitId: sid }, R(1,0,2,0), "values", { unitId, subUnitId: sid }, R(1,0,2,0));
        await sleep(150);
        const inplace = {
          dump: dump(sh,1,0,2,1),
          disp: sh.getRange(1,0,2,1).getDisplayValues(),
        };
        return { beforeDisp, okEmpty, afterEmpty, okValues, elsewhere, okInPlace, inplace };
        '''
        styles = {
            "d": {"n": {"pattern": "yyyy-mm-dd"}},
            "p": {"n": {"pattern": "0.0%"}},
        }
        out = page(body, rows=30, cols=12, styles=styles, cells=[
            ["x", None, "old", "old"],
            [{"v": 46023, "t": 2, "s": "d"}],
            [{"v": 0.256, "t": 2, "s": "p"}],
        ])
        assert out["beforeDisp"] == [["2026-01-01"], ["25.6%"]]
        assert out["okEmpty"] is True
        assert out["afterEmpty"]["cells"] == [
            {"v": "x", "f": None, "t": 1, "s": None},
            None,
        ]
        assert out["afterEmpty"]["disp"] == ["x", ""]
        assert out["okValues"] is True
        assert out["elsewhere"]["dump"] == [
            [{"v": 46023, "f": None, "t": 2, "s": None}],
            [{"v": 0.256, "f": None, "t": 2, "s": None}],
        ]
        assert out["elsewhere"]["disp"] == [["46023"], ["0.256"]]
        assert out["okInPlace"] is True
        assert out["inplace"]["dump"] == [
            [{"v": 46023, "f": None, "t": 2, "s": "d"}],
            [{"v": 0.256, "f": None, "t": 2, "s": "p"}],
        ]
        assert out["inplace"]["disp"] == [["2026-01-01"], ["25.6%"]]

    def test_paste_merges_and_refusal(self, page):
        # (a) 源裁切合并格：合并只带走源命中的部分，目标生成 1x2 合并（不是整块合并搬过去）
        body_a = r'''
        const clip = await clipSvc();
        const m0 = merges(sh);
        const st0 = S.undoProbe();
        const ok = await doPaste(clip, { unitId, subUnitId: sid }, R(1,0,1,0), "all", { unitId, subUnitId: sid }, R(1,6,1,6));
        await sleep(150);
        const after = { ok, merges: merges(sh), row1: fml(sh,1,5,1,3), st: S.undoProbe().status };
        api.undo(); await sleep(150);
        const undo = { merges: merges(sh) };
        return { m0, st0: st0.status, after, undo };
        '''
        a = page(body_a, rows=20, cols=12, cells=[
            [],
            ["src1", None, "c", None, None, None, "keep"],
        ], merges=("A2:B2",))
        assert a["m0"] == ["1,0:1,1"]
        assert a["st0"] == {"undos": 0, "redos": 0}
        assert a["after"]["ok"] is True
        assert a["after"]["merges"] == ["1,0:1,1", "1,6:1,7"]
        assert a["after"]["row1"] == [["∅", '"src1"', "∅"]]
        assert a["undo"]["merges"] == ["1,0:1,1"]

        # (b) all 粘贴整块覆盖目标合并格：目标合并被拆掉，撤销恢复合并与左上值
        body_b = r'''
        const clip = await clipSvc();
        const m0 = merges(sh);
        const ok = await doPaste(clip, { unitId, subUnitId: sid }, R(0,0,0,1), "all", { unitId, subUnitId: sid }, R(0,6,0,7));
        await sleep(150);
        const after = { ok, merges: merges(sh), row0: fml(sh,0,5,1,3), cells: [g(sh,"G1"), g(sh,"H1")] };
        api.undo(); await sleep(150);
        const undo = { merges: merges(sh), row0: fml(sh,0,5,1,3) };
        return { m0, after, undo };
        '''
        b = page(body_b, rows=20, cols=12, cells=[
            ["s1", "s2", None, None, None, None, "tm", None],
        ], merges=("G1:H1",))
        assert b["m0"] == ["0,6:0,7"]
        assert b["after"]["ok"] is True
        assert b["after"]["merges"] == []
        assert b["after"]["row0"] == [["∅", '"s1"', '"s2"']]
        assert [c["v"] for c in b["after"]["cells"]] == ["s1", "s2"]
        assert b["undo"]["merges"] == ["0,6:0,7"]
        assert b["undo"]["row0"] == [["∅", '"tm"', "∅"]]

        # (c) values 粘贴整块覆盖形状匹配的合并格：合并保留
        body_c = r'''
        const clip = await clipSvc();
        const m0 = merges(sh);
        const ok = await doPaste(clip, { unitId, subUnitId: sid }, R(0,0,0,1), "values", { unitId, subUnitId: sid }, R(0,6,0,7));
        await sleep(150);
        const after = { ok, merges: merges(sh), row0: fml(sh,0,0,1,9), g1: g(sh,"G1"), h1: g(sh,"H1") };
        api.undo(); await sleep(150);
        const undo = { merges: merges(sh), row0: fml(sh,0,0,1,9) };
        return { m0, after, undo };
        '''
        c = page(body_c, rows=20, cols=12, cells=[
            ["n1", "n2", None, None, None, None, "tm", None],
            ["a2", "b2"],
        ], merges=("G1:H1",))
        assert c["m0"] == ["0,6:0,7"]
        assert c["after"]["ok"] is True
        assert c["after"]["merges"] == ["0,6:0,7"]
        assert c["after"]["row0"] == [['"n1"', '"n2"', "∅", "∅", "∅", "∅", '"n1"', '"n2"', "∅"]]
        assert c["after"]["g1"]["v"] == "n1"
        assert c["after"]["h1"]["v"] == "n2"
        assert c["undo"]["merges"] == ["0,6:0,7"]
        assert c["undo"]["row0"] == [['"n1"', '"n2"', "∅", "∅", "∅", "∅", '"tm"', "∅", "∅"]]

        # (d) formats 把源合并格搬到目标（样式也随行）
        body_d = r'''
        const clip = await clipSvc();
        sh.getRange("C2").setFontWeight("bold");
        await sleep(80);
        const ok = await doPaste(clip, { unitId, subUnitId: sid }, R(1,2,1,3), "formats", { unitId, subUnitId: sid }, R(2,6,2,7));
        await sleep(150);
        return { ok, merges: merges(sh), g3Bold: bold(sh,"G3"), h3Bold: bold(sh,"H3") };
        '''
        d = page(body_d, rows=20, cols=12, cells=[
            [],
            [None, None, "n1"],
        ], merges=("C2:D2",))
        assert d["ok"] is True
        assert d["merges"] == ["1,2:1,3", "2,6:2,7"]
        assert d["g3Bold"] is True
        assert d["h3Bold"] is False

        # (e) 半覆盖合并格：拒绝，且不产生撤销记录
        body_e = r'''
        const clip = await clipSvc();
        const st0 = S.undoProbe();
        const beforeMerges = merges(sh);
        const okHalf = await doPaste(clip, { unitId, subUnitId: sid }, R(0,0,0,0), "values", { unitId, subUnitId: sid }, R(0,5,0,5));
        await sleep(150);
        const st1 = S.undoProbe();
        return { st0: st0.status, beforeMerges, okHalf, merges: merges(sh), row0: fml(sh,0,0,1,10), st1: st1.status, topUndo: st1.topUndo };
        '''
        e = page(body_e, rows=30, cols=12, cells=[
            ["keep", None, None, None, None, "x1", "x2", "x3"],
            ["a2"],
        ], merges=("F1:H1", "A2:A3"))
        assert e["okHalf"] is False
        assert e["merges"] == e["beforeMerges"] == ["0,5:0,7", "1,0:2,0"]
        assert e["row0"] == [['"keep"', "∅", "∅", "∅", "∅", '"x1"', '"x2"', '"x3"', "∅", "∅"]]
        assert e["st1"] == {"undos": 0, "redos": 0}
        assert e["topUndo"] is None

    def test_paste_skips_filter_hidden_rows(self, page):
        body = r'''
        const clip = await clipSvc();
        const fout = await mkFilter(sh, "A1:C5", 0, ["h1", "keep", "keep2"]);
        const cc = clip.generateCopyContent(unitId, sid, R(0,0,4,2), { copyType: 'COPY' });
        const lines = String(cc.plain || "").split("\n");
        const autoRange = cc.discreteRange;
        sh.hideRows(1, 1); // 手动隐藏 keep 行
        await sleep(80);
        const ccManual = clip.generateCopyContent(unitId, sid, R(0,0,4,2), { copyType: 'COPY' });
        const manualLines = String(ccManual.plain || "").split("\n");
        return { fout, autoRange, lines, manualRange: ccManual.discreteRange, manualLines };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "h3"],
            ["keep", "k1", "x"],
            ["hide", "k2", "y"],
            ["keep2", "k4", "w"],
            ["hide2", "k5", "z"],
        ])
        assert out["fout"] == [2, 4]
        assert out["autoRange"] == {"rows": [0, 1, 3], "cols": [0, 1, 2]}
        assert out["lines"] == ["h1\th2\th3", "keep\tk1\tx", "keep2\tk4\tw"]
        # 手动隐藏的行仍会被复制（只有筛选隐藏的被跳过）
        assert out["manualRange"] == {"rows": [0, 1, 3], "cols": [0, 1, 2]}
        assert out["manualLines"] == ["h1\th2\th3", "keep\tk1\tx", "keep2\tk4\tw"]

    def test_move_range_overwrites_and_adjusts_formulas(self, page):
        body = r'''
        const m0 = merges(sh);
        const r1 = await moveRange(sid, sid, R(1,0,1,1), R(1,3,1,4));
        await sleep(200);
        const after1 = { r1, row1: fml(sh,1,0,1,5), active: activeName(), sel: a1(sh) };
        api.undo(); await sleep(150);
        const undo1 = { row1: fml(sh,1,0,1,5) };
        const r2 = await moveRange(sid, sid, R(2,0,3,0), R(2,4,3,5));
        await sleep(200);
        const after2 = { r2, merges: merges(sh), colA: fml(sh,2,0,2,1), block: fml(sh,2,4,2,3) };
        api.undo(); await sleep(150);
        const undo2 = { merges: merges(sh), colA: fml(sh,2,0,2,1) };
        const r3 = await moveRange(sid, sid, R(1,0,1,1), R(2,1,2,2));
        await sleep(150);
        const after3 = { r3, row1: fml(sh,1,0,1,5), merges: merges(sh) };
        const sh2 = wb.getSheetByName("汇总");
        sh2.activate(); await sleep(100);
        const actBefore = activeName();
        const r4 = await moveRange(sid, sid, R(1,1,1,1), R(1,8,1,8));
        const actSync = activeName();
        await sleep(200);
        const actLate = activeName();
        const m3 = { i2: g(sh,"I2"), b2: g(sh,"B2"), sumI2: g(sh2,"I2") };
        api.undo(); await sleep(200);
        const m3undo = { active: activeName(), i2: g(sh,"I2"), b2: g(sh,"B2") };
        return { m0, after1, undo1, after2, undo2, after3, actBefore, r4, actSync, actLate, m3, m3undo };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "h3", "h4", "h5"],
            [10, 20, "=A2+B2", "oldD", "oldE"],
            ["mA"],
            ["mB"],
        ], merges=("A3:B3",), extra_sheets=[
            {"name": "汇总", "cells": [["=明细!A2+1", "=明细!C2+1"]]},
        ])
        assert out["m0"] == ["2,0:2,1"]
        assert out["after1"]["r1"] is True
        assert out["after1"]["row1"] == [["∅", "∅", "=D2+E2", "10", "20"]]
        assert out["after1"]["active"] == "明细"
        assert out["after1"]["sel"] == "D2:E2"
        assert out["undo1"]["row1"] == [["10", "20", "=A2+B2", '"oldD"', '"oldE"']]
        # 源裁切合并格：合并跟随到目标
        assert out["after2"]["r2"] is True
        assert out["after2"]["merges"] == ["2,4:2,5"]
        assert out["after2"]["colA"] == [["∅"], ["∅"]]
        assert out["after2"]["block"] == [['"mA"', "∅", "∅"], ['"mB"', "∅", "∅"]]
        assert out["undo2"]["merges"] == ["2,0:2,1"]
        assert out["undo2"]["colA"] == [['"mA"'], ['"mB"']]
        # 目标与合并格部分重叠：拒绝，状态不变
        assert out["after3"]["r3"] is False
        assert out["after3"]["row1"] == [["10", "20", "=A2+B2", '"oldD"', '"oldE"']]
        assert out["after3"]["merges"] == ["2,0:2,1"]
        # M3：非当前表 move-range 会同步激活目标表；撤销后留在该表
        assert out["actBefore"] == "汇总"
        assert out["r4"] is True
        assert out["actSync"] == "明细"
        assert out["actLate"] == "明细"
        assert out["m3"]["i2"]["v"] == 20  # 本夹具 B2=20；probe_b0e2 夹具 B2=10
        assert out["m3"]["b2"] is None
        assert out["m3"]["sumI2"] is None
        assert out["m3undo"]["active"] == "明细"
        assert out["m3undo"]["i2"] is None
        assert out["m3undo"]["b2"]["v"] == 20

    def test_move_range_cross_sheet(self, page):
        body = r'''
        const sumSh = wb.getSheetByName("汇总");
        const before = {
          active: activeName(),
          sum: fml(sumSh,0,0,1,2),
          det: fml(sh,1,0,1,3),
        };
        const r = await moveRange(sid, "s2", R(1,0,1,1), R(1,3,1,4));
        await sleep(250);
        const after = {
          r, active: activeName(),
          sum: fml(sumSh,0,0,2,5),
          det: fml(sh,1,0,1,5),
        };
        api.undo(); await sleep(200);
        const undo = {
          active: activeName(),
          sum: fml(sumSh,0,0,1,2),
          det: fml(sh,1,0,1,3),
        };
        return { before, after, undo };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "h3"],
            [10, 20, "=A2+B2"],
            ["x"],
        ], extra_sheets=[
            {"name": "汇总", "cells": [["=明细!A2+1", "=明细!C2+1"]]},
        ])
        assert out["before"]["active"] == "明细"
        assert out["before"]["sum"] == [["=明细!A2+1", "=明细!C2+1"]]
        assert out["before"]["det"] == [["10", "20", "=A2+B2"]]
        assert out["after"]["r"] is True
        assert out["after"]["active"] == "汇总"
        assert out["after"]["sum"] == [
            ["=D2+1", "=明细!C2+1", "∅", "∅", "∅"],
            ["∅", "∅", "∅", "10", "20"],
        ]
        assert out["after"]["det"] == [["∅", "∅", "=汇总!D2+汇总!E2", "∅", "∅"]]
        assert out["undo"]["active"] == "明细"
        assert out["undo"]["sum"] == [["=明细!A2+1", "=明细!C2+1"]]
        assert out["undo"]["det"] == [["10", "20", "=A2+B2"]]

    def test_move_range_hidden_rows(self, page):
        body = r'''
        const fout = await mkFilter(sh, "A1:C6", 0, ["h1", "a", "d", "e"]);
        sh.setRowHeight(1, 80);
        sh.setRowHeight(4, 50);
        await sleep(100);
        const heightsBefore = [1,2,3,4,5].map(i => sh.getRowHeight(i));
        const r = await moveRange(sid, sid, R(1,0,3,2), R(5,0,7,2));
        await sleep(200);
        const after = {
          r,
          colA: fml(sh,0,0,9,1),
          colB: fml(sh,0,1,9,1),
          heights: [1,2,3,4,5,6,7].map(i => sh.getRowHeight(i)),
          filtered: sh.getFilter().getFilteredOutRows(),
          active: activeName(),
        };
        api.undo(); await sleep(150);
        const undo = { colA: fml(sh,0,0,6,1), heights: [1,2,3,4,5].map(i => sh.getRowHeight(i)) };
        return { fout, heightsBefore, after, undo };
        '''
        out = page(body, rows=30, cols=8, cells=[
            ["h1", "h2", "h3"],
            ["a", "p", "x"],
            ["b", "q", "y"],
            ["c", "r", "z"],
            ["d", "s", "w"],
            ["e", "t", "v"],
        ])
        assert out["fout"] == [2, 3]
        assert out["heightsBefore"] == [80, 0, 0, 50, 24]
        assert out["after"]["r"] is True
        assert _col(out["after"]["colA"]) == ['"h1"', "∅", "∅", "∅", '"d"', '"a"', '"b"', '"c"', "∅"]
        assert _col(out["after"]["colB"]) == ['"h2"', "∅", "∅", "∅", '"s"', '"p"', '"q"', '"r"', "∅"]
        assert out["after"]["heights"] == [80, 0, 0, 50, 24, 24, 24]
        assert out["after"]["filtered"] == [2, 3]
        assert out["after"]["active"] == "明细"
        assert _col(out["undo"]["colA"]) == ['"h1"', '"a"', '"b"', '"c"', '"d"', '"e"']
        assert out["undo"]["heights"] == [80, 0, 0, 50, 24]

    def test_move_rows_cols_and_overlap(self, page):
        # (a) move-rows：rangeType=1 必填；行高跟行、列宽不动、公式调整；选中不变
        body_a = r'''
        sh.setRowHeight(2, 80);
        sh.setColumnWidth(1, 150);
        await sleep(100);
        const sel0 = a1(sh);
        const range = { startRow: 2, endRow: 3, startColumn: 0, endColumn: 7, rangeType: 1 };
        const res = await api.executeCommand("sheet.command.move-rows", { unitId, subUnitId: sid, range, fromRange: range, toRange: { startRow: 5, endRow: 5, startColumn: 0, endColumn: 7, rangeType: 1 } });
        await sleep(200);
        const after = {
          res, sel0, sel1: a1(sh), active: activeName(),
          colA: fml(sh,0,0,7,1), b1: gm(sh,"B1"), c1: gm(sh,"C1"), d1: gm(sh,"D1"),
          h2: sh.getRowHeight(2), h3: sh.getRowHeight(3), h4: sh.getRowHeight(4), h5: sh.getRowHeight(5),
          wB: sh.getColumnWidth(1),
          stStatus: S.undoProbe().status, undoIds: S.undoProbe().topUndo?.undoIds,
        };
        api.undo(); await sleep(150);
        const undo = {
          colA: fml(sh,0,0,7,1), b1: gm(sh,"B1"), c1: gm(sh,"C1"), d1: gm(sh,"D1"),
          h2: sh.getRowHeight(2), h3: sh.getRowHeight(3), h4: sh.getRowHeight(4), h5: sh.getRowHeight(5),
          wB: sh.getColumnWidth(1),
        };
        const resBad = await api.executeCommand("sheet.command.move-rows", { unitId, subUnitId: sid, fromRange: { startRow: 2, endRow: 3, startColumn: 0, endColumn: 7 }, toRange: { startRow: 5, endRow: 5, startColumn: 0, endColumn: 7 } });
        const resBad2 = await api.executeCommand("sheet.command.move-rows", { unitId, subUnitId: sid, range: { startRow: 2, endRow: 3, startColumn: 0, endColumn: 7 }, fromRange: { startRow: 2, endRow: 3, startColumn: 0, endColumn: 7 }, toRange: { startRow: 5, endRow: 5, startColumn: 0, endColumn: 7 } });
        await sleep(100);
        return { after, undo, resBad, resBad2, colA_afterBad: fml(sh,0,0,7,1) };
        '''
        a = page(body_a, rows=30, cols=8, cells=[
            ["r1", "=A3*10", "=A5*10", "=A1*10", "e1"],
            ["r2", "b2"],
            ["r3", "b3"],
            ["r4", "b4"],
            ["r5", "b5"],
            ["r6", "b6"],
        ])
        assert a["after"]["res"] is True
        assert a["after"]["sel0"] == "A1"
        assert a["after"]["sel1"] == "A1"
        assert a["after"]["active"] == "明细"
        assert _col(a["after"]["colA"]) == ['"r1"', '"r2"', '"r5"', '"r3"', '"r4"', '"r6"', "∅"]
        assert a["after"]["b1"] == "=A4*10"
        assert a["after"]["c1"] == "=A3*10"
        assert a["after"]["d1"] == "=A1*10"
        assert [a["after"]["h2"], a["after"]["h3"], a["after"]["h4"], a["after"]["h5"]] == [24, 80, 24, 24]
        assert a["after"]["wB"] == 150
        assert "sheet.mutation.move-rows" in a["after"]["undoIds"]
        assert _col(a["undo"]["colA"]) == ['"r1"', '"r2"', '"r3"', '"r4"', '"r5"', '"r6"', "∅"]
        assert a["undo"]["b1"] == "=A3*10"
        assert a["undo"]["c1"] == "=A5*10"
        assert a["undo"]["d1"] == "=A1*10"
        assert [a["undo"]["h2"], a["undo"]["h3"], a["undo"]["h4"], a["undo"]["h5"]] == [80, 24, 24, 24]
        assert a["undo"]["wB"] == 150
        assert a["resBad"] is False
        assert a["resBad2"] is False
        assert _col(a["colA_afterBad"]) == ['"r1"', '"r2"', '"r3"', '"r4"', '"r5"', '"r6"', "∅"]

        # (b) move-cols：rangeType=2 必填；列宽跟列、公式文本不变（钉实际）、选中不变
        body_b = r'''
        sh.setColumnWidth(2, 200);
        await sleep(100);
        const rc = { startRow: 0, endRow: 1, startColumn: 2, endColumn: 3, rangeType: 2 };
        const res = await api.executeCommand("sheet.command.move-cols", { unitId, subUnitId: sid, range: rc, fromRange: rc, toRange: { startRow: 0, endRow: 1, startColumn: 0, endColumn: 0, rangeType: 2 } });
        await sleep(200);
        const after = {
          res, row1: fml(sh,0,0,1,5), row2: fml(sh,1,0,1,5),
          widths: [0,1,2,3,4].map(i => sh.getColumnWidth(i)),
          active: activeName(), sel: a1(sh),
        };
        api.undo(); await sleep(150);
        const undo = {
          row1: fml(sh,0,0,1,5), row2: fml(sh,1,0,1,5),
          widths: [0,1,2,3,4].map(i => sh.getColumnWidth(i)),
        };
        const resBad = await api.executeCommand("sheet.command.move-cols", { unitId, subUnitId: sid, fromRange: { startRow: 0, endRow: 1, startColumn: 2, endColumn: 3 }, toRange: { startRow: 0, endRow: 1, startColumn: 0, endColumn: 0 } });
        return { after, undo, resBad };
        '''
        b = page(body_b, rows=30, cols=8, cells=[
            ["a", "b", "c", "d", "e"],
            ["=C1", "=B1", "=A1", "=D1", "=E1"],
        ])
        assert b["after"]["res"] is True
        assert b["after"]["row1"] == [['"c"', '"d"', '"a"', '"b"', '"e"']]
        assert b["after"]["row2"] == [["=C1", "=B1", "=A1", "=D1", "=E1"]]
        assert b["after"]["widths"] == [200, 88, 88, 88, 88]
        assert b["after"]["active"] == "明细"
        assert b["after"]["sel"] == "A1"
        assert b["undo"]["row1"] == [['"a"', '"b"', '"c"', '"d"', '"e"']]
        assert b["undo"]["widths"] == [88, 88, 200, 88, 88]
        assert b["resBad"] is False

        # (c) move-range 重叠与单格：源移到自身下方重叠区；单格覆盖目标并保留撤销位置
        body_c1 = r'''
        const r1 = await moveRange(sid, sid, R(1,2,2,3), R(2,2,3,3));
        await sleep(200);
        const after1 = { r1, sel: a1(sh), block: fml(sh,1,2,3,2), row2: fml(sh,1,0,1,5) };
        api.undo(); await sleep(150);
        const undo1 = { block: fml(sh,1,2,3,2), row2: fml(sh,1,0,1,5) };
        const r2 = await moveRange(sid, sid, R(1,0,1,1), R(1,3,1,4));
        await sleep(200);
        const after2 = { r2, row2: fml(sh,1,0,1,5), sel: a1(sh) };
        return { after1, undo1, after2 };
        '''
        c1 = page(body_c1, rows=20, cols=8, cells=[
            ["h1", "h2", "h3", "h4", "h5"],
            ["a2", "b2", "c2", "d2", "e2"],
            ["a3", "b3", "c3", "d3", "e3"],
            ["a4", "b4", "c4", "d4", "e4"],
        ])
        assert c1["after1"]["r1"] is True
        assert c1["after1"]["sel"] == "C3:D4"
        assert c1["after1"]["block"] == [["∅", "∅"], ['"c2"', '"d2"'], ['"c3"', '"d3"']]
        assert c1["after1"]["row2"] == [['"a2"', '"b2"', "∅", "∅", '"e2"']]
        assert c1["undo1"]["block"] == [['"c2"', '"d2"'], ['"c3"', '"d3"'], ['"c4"', '"d4"']]
        assert c1["undo1"]["row2"] == [['"a2"', '"b2"', '"c2"', '"d2"', '"e2"']]
        assert c1["after2"]["r2"] is True
        assert c1["after2"]["row2"] == [["∅", "∅", '"c2"', '"a2"', '"b2"']]
        assert c1["after2"]["sel"] == "D2:E2"

        body_c2 = r'''
        sh.getRange("C2").setValues([[77]]);
        sh.getRange("C3").setValues([[88]]);
        await sleep(100);
        const r2 = await moveRange(sid, sid, R(1,2,1,2), R(2,2,2,2));
        await sleep(150);
        const single = { r2, c2: g(sh,"C2"), c3: g(sh,"C3"), sel: a1(sh) };
        api.undo(); await sleep(150);
        const singleUndo = { c2: g(sh,"C2"), c3: g(sh,"C3"), sel: a1(sh) };
        const r3 = await moveRange(sid, sid, R(1,2,1,2), R(2,3,2,3));
        await sleep(150);
        const single2 = { r3, c2: g(sh,"C2"), d3: g(sh,"D3"), sel: a1(sh) };
        return { single, singleUndo, single2 };
        '''
        c2 = page(body_c2, rows=30, cols=12, cells=[
            ["h1", "h2", "h3", "h4", "h5", "h6"],
            ["a2", 10, 20, "oldD", "oldE"],
        ])
        assert c2["single"]["r2"] is True
        assert c2["single"]["c2"] is None
        assert c2["single"]["c3"]["v"] == 77
        assert c2["single"]["sel"] == "C3"
        assert c2["singleUndo"]["c2"]["v"] == 77
        assert c2["singleUndo"]["c3"]["v"] == 88
        assert c2["singleUndo"]["sel"] == "C2"
        assert c2["single2"]["r3"] is True
        assert c2["single2"]["c2"] is None
        assert c2["single2"]["d3"]["v"] == 77
        assert c2["single2"]["sel"] == "D3"

    def test_shift_only_active_sheet(self, page):
        body = r'''
        const sh2 = wb.getSheetByName("汇总");
        const active0 = activeName();
        const rWrong = await api.executeCommand("sheet.command.insert-range-move-down", { unitId, subUnitId: "s2", range: R(1,1,1,1) });
        await sleep(150);
        const afterWrong = { rWrong, active: activeName(), mainB: fml(sh,0,1,6,1), sumB: fml(sh2,0,1,5,1) };
        api.undo(); await sleep(150);
        const afterUndoWrong = { mainB: fml(sh,0,1,5,1), sumB: fml(sh2,0,1,5,1) };
        sh2.activate();
        const rAct = await api.executeCommand("sheet.command.delete-range-move-up", { unitId, subUnitId: sid, range: R(3,1,3,1) });
        sh.activate();
        const actNow = activeName();
        await sleep(150);
        const afterAct = { rAct, activeNow: actNow, activeLater: activeName(), sumB: fml(sh2,0,1,5,1), mainB: fml(sh,0,1,6,1) };
        api.undo(); await sleep(150);
        const undoAct = { active: activeName(), sumB: fml(sh2,0,1,5,1), mainB: fml(sh,0,1,5,1) };
        const rRight = await api.executeCommand("sheet.command.insert-range-move-right", { unitId, subUnitId: "s2", range: R(1,0,1,0) });
        await sleep(150);
        const afterRight = { rRight, active: activeName(), mainRow: fml(sh,1,0,1,4), sum: fml(sh2,0,0,4,2) };
        api.undo(); await sleep(150);
        const undoRight = { mainRow: fml(sh,1,0,1,4), sum: fml(sh2,0,0,4,2) };
        const rLeft = await api.executeCommand("sheet.command.delete-range-move-left", { unitId, subUnitId: "s2", range: R(1,0,1,0) });
        await sleep(150);
        const afterLeft = { rLeft, active: activeName(), mainRow: fml(sh,1,0,1,4), sum: fml(sh2,0,0,4,2) };
        api.undo(); await sleep(150);
        return { active0, afterWrong, afterUndoWrong, afterAct, undoAct, afterRight, undoRight, afterLeft, undoRightBack: { mainRow: fml(sh,1,0,1,4) } };
        '''
        out = page(body, rows=20, cols=6, cells=[
            ["h1", "h2"],
            ["a1", "b1"],
            ["a2", "b2"],
            ["a3", "b3"],
            ["a4", "b4"],
        ], extra_sheets=[
            {"name": "汇总", "cells": [["s1", "s2"], [None, None], [None, None], ["x1", "x4"]]},
        ])
        assert out["active0"] == "明细"
        # subUnitId 参数被忽略：永远只作用于当前活动表
        assert out["afterWrong"]["rWrong"] is True
        assert out["afterWrong"]["active"] == "明细"
        assert _col(out["afterWrong"]["mainB"]) == ['"h2"', "∅", '"b1"', '"b2"', '"b3"', '"b4"']
        assert _col(out["afterWrong"]["sumB"]) == ['"s2"', "∅", "∅", '"x4"', "∅"]
        assert _col(out["afterUndoWrong"]["mainB"]) == ['"h2"', '"b1"', '"b2"', '"b3"', '"b4"']
        assert _col(out["afterUndoWrong"]["sumB"]) == ['"s2"', "∅", "∅", '"x4"', "∅"]
        # 同步切表再切回：命令和撤销仍落在当时的活动表
        assert out["afterAct"]["activeNow"] == "明细"
        assert out["afterAct"]["activeLater"] == "明细"
        assert _col(out["afterAct"]["sumB"]) == ['"s2"', "∅", "∅", "∅", "∅"]
        assert _col(out["afterAct"]["mainB"]) == ['"h2"', '"b1"', '"b2"', '"b3"', '"b4"', "∅"]
        assert out["undoAct"]["active"] == "明细"
        assert _col(out["undoAct"]["sumB"]) == ['"s2"', "∅", "∅", '"x4"', "∅"]
        assert _col(out["undoAct"]["mainB"]) == ['"h2"', '"b1"', '"b2"', '"b3"', '"b4"']
        # 左右插入/删除同样只作用于当前活动表
        assert out["afterRight"]["rRight"] is True
        assert out["afterRight"]["active"] == "明细"
        assert out["afterRight"]["mainRow"] == [["∅", '"a1"', '"b1"', "∅"]]
        assert out["afterRight"]["sum"] == [['"s1"', '"s2"'], ["∅", "∅"], ["∅", "∅"], ['"x1"', '"x4"']]
        assert out["undoRight"]["mainRow"] == [['"a1"', '"b1"', "∅", "∅"]]
        assert out["undoRight"]["sum"] == [['"s1"', '"s2"'], ["∅", "∅"], ["∅", "∅"], ['"x1"', '"x4"']]
        assert out["afterLeft"]["rLeft"] is True
        assert out["afterLeft"]["active"] == "明细"
        assert out["afterLeft"]["mainRow"] == [['"b1"', "∅", "∅", "∅"]]
        assert out["afterLeft"]["sum"] == [['"s1"', '"s2"'], ["∅", "∅"], ["∅", "∅"], ['"x1"', '"x4"']]
        assert out["undoRightBack"]["mainRow"] == [['"a1"', '"b1"', "∅", "∅"]]

    def test_shift_insert_grows_and_merges(self, page):
        # (a) 插入跨表底/右边：表长大，撤销还原
        body_a = r'''
        const rBefore = sh.getMaxRows();
        const cBefore = sh.getMaxColumns();
        const r = await api.executeCommand("sheet.command.insert-range-move-down", { range: R(1,1,2,1) });
        await sleep(150);
        const after = { r, rows: sh.getMaxRows(), colB: fml(sh,0,1,14,1) };
        api.undo(); await sleep(150);
        const undo = { rows: sh.getMaxRows(), colB: fml(sh,0,1,10,1) };
        const rr = await api.executeCommand("sheet.command.insert-range-move-right", { range: R(1,1,2,1) });
        await sleep(150);
        const afterRight = { rr, rows: sh.getMaxRows(), cols: sh.getMaxColumns(), row2: fml(sh,1,0,1,7) };
        return { rBefore, cBefore, after, undo, afterRight };
        '''
        cells_full = [[f"r{ri+1}c{ci+1}" for ci in range(6)] for ri in range(10)]
        a = page(body_a, rows=12, cols=6, cells=cells_full)
        assert a["rBefore"] == 12
        assert a["cBefore"] == 6
        assert a["after"]["r"] is True
        assert a["after"]["rows"] == 14
        assert _col(a["after"]["colB"]) == [
            '"r1c2"', "∅", "∅", '"r2c2"', '"r3c2"', '"r4c2"', '"r5c2"',
            '"r6c2"', '"r7c2"', '"r8c2"', '"r9c2"', '"r10c2"', "∅", "∅",
        ]
        assert a["undo"]["rows"] == 12
        assert _col(a["undo"]["colB"]) == [f'"r{i}c2"' for i in range(1, 11)]
        assert a["afterRight"]["rr"] is True
        assert a["afterRight"]["rows"] == 12
        assert a["afterRight"]["cols"] == 7
        assert a["afterRight"]["row2"] == [[
            '"r2c1"', "∅", '"r2c2"', '"r2c3"', '"r2c4"', '"r2c5"', '"r2c6"',
        ]]

        # (b) 5200 行性能：插入底部附近操作在 2s 内完成
        body_b = r'''
        const t0 = performance.now();
        const r = await api.executeCommand("sheet.command.insert-range-move-down", { range: R(1,0,2,0) });
        const dt = performance.now() - t0;
        await sleep(100);
        return { r, dt: Math.round(dt), rows: sh.getMaxRows(), b5200: g(sh,"B5200"), b5201: g(sh,"B5201"), b5202: g(sh,"B5202") };
        '''
        cells_big = [[f"r{ri+1}c{ci+1}" for ci in range(4)] for ri in range(5200)]
        b = page(body_b, rows=5200, cols=4, cells=cells_big)
        assert b["r"] is True
        assert b["dt"] < 2000
        assert b["rows"] == 5202
        assert b["b5200"]["v"] == "r5200c2"
        assert b["b5201"] is None
        assert b["b5202"] is None

        # (c) API 合并格：包含 → 跟随下移；切到 → 被拆
        body_c = r'''
        sh.getRange("B3:C4").merge();
        await sleep(150);
        const m0 = merges(sh);
        const r1 = await api.executeCommand("sheet.command.insert-range-move-down", { range: R(1,1,1,2) });
        await sleep(200);
        const afterContained = { r1, merges: merges(sh), colB: fml(sh,0,1,7,1), cellB4: g(sh,"B4") };
        api.undo(); await sleep(200);
        const undoContained = { merges: merges(sh), colB: fml(sh,0,1,5,1) };
        const r2 = await api.executeCommand("sheet.command.insert-range-move-down", { range: R(1,1,1,1) });
        await sleep(200);
        const afterCut = { r2, merges: merges(sh), colB: fml(sh,0,1,7,1) };
        return { m0, afterContained, undoContained, afterCut };
        '''
        c = page(body_c, rows=20, cols=8, cells=[
            ["h1", "h2", "h3"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
            ["a3", "b3", "c3"],
            ["a4", "b4", "c4"],
        ])
        assert c["m0"] == ["2,1:3,2"]
        assert c["afterContained"]["r1"] is True
        assert c["afterContained"]["merges"] == ["3,1:4,2"]
        assert _col(c["afterContained"]["colB"]) == ['"h2"', "∅", '"b1"', '"b2"', "∅", '"b4"', "∅"]
        assert c["afterContained"]["cellB4"]["v"] == "b2"
        assert c["undoContained"]["merges"] == ["2,1:3,2"]
        assert _col(c["undoContained"]["colB"]) == ['"h2"', '"b1"', '"b2"', "∅", '"b4"']
        assert c["afterCut"]["r2"] is True
        assert c["afterCut"]["merges"] == []
        assert _col(c["afterCut"]["colB"]) == ['"h2"', "∅", '"b1"', '"b2"', "∅", '"b4"', "∅"]

        # (d) 快照 mergeData 未注册到 RefRangeService：未 activate 过时插入不会带走合并；
        #     activate（即使本来就在活动表）后才生效 —— 所以 withActiveSheet 必须无条件 activate()
        body_d = r'''
        const m0 = merges(sh);
        const r1 = await api.executeCommand("sheet.command.insert-range-move-down", { unitId, subUnitId: sid, range: R(1,1,1,2) });
        await sleep(150);
        const raw = { r1, merges: merges(sh), colB: fml(sh,0,1,6,1) };
        api.undo(); await sleep(150);
        const rawUndoMerges = merges(sh);
        sh.activate(); await sleep(50);
        const r2 = await api.executeCommand("sheet.command.insert-range-move-down", { range: R(1,1,1,2) });
        await sleep(150);
        const activated = { r2, merges: merges(sh), colB: fml(sh,0,1,6,1) };
        api.undo(); await sleep(150);
        const activatedUndo = { merges: merges(sh), colB: fml(sh,0,1,5,1) };
        return { m0, raw, rawUndoMerges, activated, activatedUndo };
        '''
        d = page(body_d, rows=30, cols=8, cells=[
            ["h1", "h2", "h3"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
            [None, None, None],
            ["a4", "b4", "c4"],
        ], merges=("B3:C4",))
        assert d["m0"] == ["2,1:3,2"]
        assert d["raw"]["r1"] is True
        assert d["raw"]["merges"] == ["2,1:3,2"]  # 未注册：合并没跟着下移
        assert _col(d["raw"]["colB"]) == ['"h2"', "∅", '"b1"', '"b2"', "∅", '"b4"']
        assert d["rawUndoMerges"] == ["2,1:3,2"]
        assert d["activated"]["r2"] is True
        assert d["activated"]["merges"] == ["3,1:4,2"]
        assert _col(d["activated"]["colB"]) == ['"h2"', "∅", '"b1"', '"b2"', "∅", '"b4"']
        assert d["activatedUndo"]["merges"] == ["2,1:3,2"]
        assert _col(d["activatedUndo"]["colB"]) == ['"h2"', '"b1"', '"b2"', "∅", '"b4"']


    def test_shift_delete_breaks_references_and_undo_restores(self, page):
        # (a) 插入/删除引用调整 + 撤销恢复：写公式后立刻插/清/删，操作不吞公式
        body_a = r'''
        sh.getRange("E5:F6").merge();
        await sleep(120);
        sh.getRange("F2").setFormula("=B2*10");
        const rIns = await api.executeCommand("sheet.command.insert-range-move-down", { range: R(1,1,1,1) });
        await sleep(150);
        const afterIns = { rIns, merges: merges(sh), f2: gm(sh,"F2"), d2: gm(sh,"D2"), d3: gm(sh,"D3") };
        sh.getRange("G2").setFormula("=B2*10");
        const rClr = await api.executeCommand("sheet.command.clear-selection-content", { unitId, subUnitId: sid, ranges: [R(1,6,1,6)] });
        await sleep(150);
        const afterClr = { rClr, g2: g(sh,"G2") };
        const rDel = await api.executeCommand("sheet.command.delete-range-move-up", { range: R(1,1,2,1) });
        await sleep(200);
        const afterDel = { rDel, colB: fml(sh,0,1,5,1), d2: gm(sh,"D2"), d3: gm(sh,"D3"), f2: gm(sh,"F2"), merges: merges(sh) };
        api.undo(); await sleep(200);
        const undoDel = { colB: fml(sh,0,1,6,1), d2: gm(sh,"D2"), f2: gm(sh,"F2"), merges: merges(sh) };
        return { afterIns, afterClr, afterDel, undoDel };
        '''
        a = page(body_a, rows=20, cols=8, cells=[
            ["h1", "h2", "h3", "h4"],
            ["a1", "b1", "c1", "=B2*10"],
            ["a2", "b2", "c2", "=B3*10"],
            ["a3", "b3", "c3", "d3"],
            ["a4", "b4", "c4", "d4"],
        ])
        assert a["afterIns"]["rIns"] is True
        assert a["afterIns"]["merges"] == ["4,4:5,5"]
        assert a["afterIns"]["f2"] == "=B3*10"
        assert a["afterIns"]["d2"] == "=B3*10"
        assert a["afterIns"]["d3"] == "=B4*10"
        assert a["afterClr"]["rClr"] is True
        assert a["afterClr"]["g2"] is None
        assert a["afterDel"]["rDel"] is True
        assert _col(a["afterDel"]["colB"]) == ['"h2"', '"b2"', '"b3"', '"b4"', "∅"]
        assert a["afterDel"]["d2"] == "=#REF!*10"
        assert a["afterDel"]["d3"] == "=B2*10"
        assert a["afterDel"]["f2"] == "=#REF!*10"
        assert a["afterDel"]["merges"] == ["4,4:5,5"]
        assert _col(a["undoDel"]["colB"]) == ['"h2"', "∅", '"b1"', '"b2"', '"b3"', '"b4"']
        assert a["undoDel"]["d2"] == "=B3*10"
        assert a["undoDel"]["f2"] == "=B3*10"
        assert a["undoDel"]["merges"] == ["4,4:5,5"]

        # (b) 5000 行插入性能
        body_b = r'''
        const t0 = performance.now();
        const r = await api.executeCommand("sheet.command.insert-range-move-down", { range: R(100,0,100,3) });
        const dt = performance.now() - t0;
        await sleep(100);
        const p1 = { rows: sh.getMaxRows(), top: g(sh,"A1"), r101: g(sh,"A101") };
        api.undo(); await sleep(150);
        const rowsUndo = sh.getMaxRows();
        const r101undo = g(sh,"A101"), r102undo = g(sh,"A102");
        return { r, dt: Math.round(dt), p1, rowsUndo, r101undo, r102undo };
        '''
        cells_big = [[f"r{ri+1}c{ci+1}" for ci in range(4)] for ri in range(5000)]
        b = page(body_b, rows=5000, cols=4, cells=cells_big)
        assert b["r"] is True
        assert b["dt"] < 2000
        assert b["p1"]["rows"] == 5001
        assert b["p1"]["top"]["v"] == "r1c1"
        assert b["p1"]["r101"] is None
        assert b["rowsUndo"] == 5000
        assert b["r101undo"]["v"] == "r101c1"
        assert b["r102undo"]["v"] == "r102c1"

    def test_shift_delete_discards_the_range_itself(self, page):
        # 撤销删除含合并格后，合并区内的非左上单元格数据是空的（引擎实际行为，钉住）
        body = r'''
        sh.getRange("B3:C4").merge();
        await sleep(150);
        const m0 = merges(sh);
        const r3 = await api.executeCommand("sheet.command.delete-range-move-up", { range: R(1,1,2,1) });
        await sleep(200);
        const afterDelCut = { r3, merges: merges(sh), colB: fml(sh,0,1,5,1) };
        api.undo(); await sleep(200);
        const undoDelCut = { merges: merges(sh) };
        const r4 = await api.executeCommand("sheet.command.delete-range-move-up", { range: R(1,1,2,2) });
        await sleep(200);
        const afterDelContained = { r4, merges: merges(sh), data: fml(sh,0,0,4,3) };
        api.undo(); await sleep(200);
        const undoDelContained = { merges: merges(sh), data: fml(sh,0,0,4,3) };
        // 合并格整体被移出负行：getMergeData 抛 Range is out of bounds（记录引擎事实；
        // 任务层对合并格一律拒绝，不会走到这里）
        const r5 = await api.executeCommand("sheet.command.delete-range-move-up", { range: R(1,1,3,2) });
        await sleep(200);
        let mergeErr = null;
        try { sh.getMergeData(); } catch (e) { mergeErr = String(e.message || e); }
        api.undo(); await sleep(200);
        const afterNegativeUndo = { merges: merges(sh) };
        return { m0, afterDelCut, undoDelCut, afterDelContained, undoDelContained, r5, mergeErr, afterNegativeUndo };
        '''
        out = page(body, rows=20, cols=8, cells=[
            ["h1", "h2", "h3"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
            ["a3", "b3", "c3"],
            ["a4", "b4", "c4"],
        ])
        assert out["m0"] == ["2,1:3,2"]
        assert out["afterDelCut"]["r3"] is True
        assert out["afterDelCut"]["merges"] == []
        assert _col(out["afterDelCut"]["colB"]) == ['"h2"', "∅", '"b4"', "∅", "∅"]
        assert out["undoDelCut"]["merges"] == ["2,1:3,2"]
        assert out["afterDelContained"]["r4"] is True
        # 规划预期 B1:C3，实际 B1:C2（合并大小保留 2x2 平移后裁剪？钉实际：0,1:1,2）
        assert out["afterDelContained"]["merges"] == ["0,1:1,2"]
        assert out["afterDelContained"]["data"] == [
            ['"h1"', '"h2"', '"h3"'],
            ['"a1"', "∅", "∅"],
            ['"a2"', '"b4"', '"c4"'],
            ['"a3"', "∅", "∅"],
        ]
        assert out["undoDelContained"]["merges"] == ["2,1:3,2"]
        assert out["undoDelContained"]["data"] == [
            ['"h1"', '"h2"', '"h3"'],
            ['"a1"', '"b1"', '"c1"'],
            ['"a2"', '"b2"', "∅"],
            ['"a3"', "∅", "∅"],
        ]
        assert out["r5"] is True
        assert out["mergeErr"] is not None
        assert out["mergeErr"].startswith("Range is out of bounds")
        assert '"startRow":-1' in out["mergeErr"]
        assert '"endRow":0' in out["mergeErr"]
        assert out["afterNegativeUndo"]["merges"] == ["2,1:3,2"]

    def test_shift_delete_at_the_sheet_bottom_vacates_rows(self, page):
        body = r'''
        const r = await api.executeCommand("sheet.command.delete-range-move-up", { range: R(3,1,4,1) });
        await sleep(150);
        const after = {
          r, rows: sh.getMaxRows(),
          colA: fml(sh,0,0,5,1), colB: fml(sh,0,1,5,1), colC: fml(sh,0,2,5,1), colD: fml(sh,0,3,5,1),
        };
        api.undo(); await sleep(150);
        const undo = { rows: sh.getMaxRows(), colB: fml(sh,0,1,5,1) };
        return { after, undo };
        '''
        cells = [[f"r{ri+1}c{ci+1}" for ci in range(4)] for ri in range(5)]
        out = page(body, rows=5, cols=5, cells=cells)
        assert out["after"]["r"] is True
        assert out["after"]["rows"] == 5
        assert _col(out["after"]["colA"]) == [f'"r{i}c1"' for i in range(1, 6)]
        assert _col(out["after"]["colB"]) == ['"r1c2"', '"r2c2"', '"r3c2"', "∅", "∅"]
        assert _col(out["after"]["colC"]) == [f'"r{i}c3"' for i in range(1, 6)]
        assert _col(out["after"]["colD"]) == [f'"r{i}c4"' for i in range(1, 6)]
        assert out["undo"]["rows"] == 5
        assert _col(out["undo"]["colB"]) == [f'"r{i}c2"' for i in range(1, 6)]

    def test_commands_right_after_formula_write_keep_the_formulas(self, page):
        body = r'''
        sh.getRange("F2").setFormula("=B2*10");
        const rIns = await api.executeCommand("sheet.command.insert-range-move-down", { range: R(1,1,1,1) });
        await sleep(200);
        const afterIns = { rIns, f2: gm(sh,"F2"), d2: gm(sh,"D2"), d3: gm(sh,"D3"), colB: fml(sh,0,1,6,1) };
        sh.getRange("G2").setFormula("=B2*10");
        const rClr = await api.executeCommand("sheet.command.clear-selection-content", { unitId, subUnitId: sid, ranges: [R(1,6,1,6)] });
        await sleep(150);
        const afterClr = { rClr, g2: g(sh,"G2") };
        const rDel = await api.executeCommand("sheet.command.delete-range-move-up", { range: R(1,1,2,1) });
        await sleep(200);
        const afterDel = { rDel, colB: fml(sh,0,1,5,1), d2: gm(sh,"D2"), d3: gm(sh,"D3"), f2: gm(sh,"F2") };
        api.undo(); await sleep(200);
        const undoDel = { colB: fml(sh,0,1,6,1), d2: gm(sh,"D2"), f2: gm(sh,"F2") };
        return { afterIns, afterClr, afterDel, undoDel };
        '''
        out = page(body, rows=20, cols=8, cells=[
            ["h1", "h2", "h3", "h4"],
            ["a1", "b1", "c1", "=B2*10"],
            ["a2", "b2", "c2", "=B3*10"],
            ["a3", "b3", "c3", "d3"],
            ["a4", "b4", "c4", "d4"],
        ])
        assert out["afterIns"]["rIns"] is True
        assert out["afterIns"]["f2"] == "=B3*10"
        assert out["afterIns"]["d2"] == "=B3*10"
        assert out["afterIns"]["d3"] == "=B4*10"
        assert _col(out["afterIns"]["colB"]) == ['"h2"', "∅", '"b1"', '"b2"', '"b3"', '"b4"']
        assert out["afterClr"]["rClr"] is True
        assert out["afterClr"]["g2"] is None
        assert out["afterDel"]["rDel"] is True
        assert _col(out["afterDel"]["colB"]) == ['"h2"', '"b2"', '"b3"', '"b4"', "∅"]
        assert out["afterDel"]["d2"] == "=#REF!*10"
        assert out["afterDel"]["d3"] == "=B2*10"
        assert out["afterDel"]["f2"] == "=#REF!*10"
        assert _col(out["undoDel"]["colB"]) == ['"h2"', "∅", '"b1"', '"b2"', '"b3"', '"b4"']
        assert out["undoDel"]["d2"] == "=B3*10"
        assert out["undoDel"]["f2"] == "=B3*10"

    def test_clear_commands_by_sheet_id(self, page):
        # (a) 非活动表按 subUnitId 清除；-content 保留样式与合并、-format 清样式+拆触边合并、-all 全清；
        #     -content 跳过筛选隐藏行，不清手动隐藏行（手动隐藏在 (b) 单独验证）
        body_a = r'''
        const old = wb.getSheetByName("旧表");
        old.getRange("A1").setFontWeight("bold");
        old.getRange("A2").setBackgroundColor("#ff0000");
        await sleep(150);
        const active0 = activeName();
        const om0 = merges(old);
        const rContent = await api.executeCommand("sheet.command.clear-selection-content", { unitId, subUnitId: "s2", ranges: [R(0,0,0,0)] });
        await sleep(120);
        const afterContent = { rContent, active: activeName(), a1: g(old,"A1"), boldA1: bold(old,"A1"), merges: merges(old), a2: g(old,"A2"), y1: g(old,"B2") };
        const rFormat = await api.executeCommand("sheet.command.clear-selection-format", { unitId, subUnitId: "s2", ranges: [R(0,0,1,0)] });
        await sleep(120);
        const afterFormat = { rFormat, merges: merges(old), a1: g(old,"A1"), a2: g(old,"A2"), boldA1: bold(old,"A1"), active: activeName() };
        const rAll = await api.executeCommand("sheet.command.clear-selection-all", { unitId, subUnitId: "s2", ranges: [R(1,0,2,2)] });
        await sleep(120);
        const afterAll = { rAll, merges: merges(old), a2: g(old,"A2"), b2: g(old,"B2"), a3: g(old,"A3"), active: activeName() };
        sh.getRange("A1").setFontWeight("bold");
        await sleep(100);
        const cMain = await api.executeCommand("sheet.command.clear-selection-content", { unitId, subUnitId: sid, ranges: [R(0,6,0,6)] });
        await sleep(120);
        const mainContent = { cMain, g1: g(sh,"G1"), h1: g(sh,"H1"), merges: merges(sh) };
        const fMain = await api.executeCommand("sheet.command.clear-selection-format", { unitId, subUnitId: sid, ranges: [R(0,7,0,7)] });
        await sleep(120);
        const mainFormat = { fMain, merges: merges(sh) };
        const fout = await mkFilter(sh, "A1:E5", 0, ["k1", "a1", "a3", "a4"]);
        const cHid = await api.executeCommand("sheet.command.clear-selection-content", { unitId, subUnitId: sid, ranges: [R(1,0,3,2)] });
        await sleep(150);
        const afterHid = { fout, cHid, colA: fml(sh,0,0,5,1) };
        return { active0, om0, afterContent, afterFormat, afterAll, mainContent, mainFormat, afterHid };
        '''
        a = page(body_a, rows=30, cols=10, cells=[
            ["k1", "k2", "k3", "k4", "k5", "", "m1"],
            ["a1", "b1", "c1", "d1", "e1"],
            ["a2", "b2", "c2", "d2", "e2"],
            ["a3", "b3", "c3", "d3", "e3"],
            ["a4", "b4", "c4", "d4", "e4", "v"],
        ], merges=("G1:H1",), extra_sheets=[
            {"name": "旧表", "cells": [["x1", "x2", "x3"], ["y1", "y2", "y3"], ["z1", "z2", "z3"]], "merges": ("A3:B3",)},
        ])
        assert a["active0"] == "明细"
        assert a["om0"] == ["2,0:2,1"]
        assert a["afterContent"]["rContent"] is True
        assert a["afterContent"]["active"] == "明细"
        assert a["afterContent"]["a1"]["v"] is None
        assert a["afterContent"]["a1"]["s"] is not None  # 样式保留
        assert a["afterContent"]["boldA1"] is True
        assert a["afterContent"]["merges"] == ["2,0:2,1"]
        assert a["afterContent"]["a2"]["v"] == "y1"
        assert a["afterContent"]["y1"]["v"] == "y2"
        assert a["afterFormat"]["rFormat"] is True
        assert a["afterFormat"]["merges"] == ["2,0:2,1"]
        assert a["afterFormat"]["a1"] is None
        assert a["afterFormat"]["a2"]["v"] == "y1"
        assert a["afterFormat"]["a2"]["s"] is None
        assert a["afterFormat"]["boldA1"] is False
        assert a["afterFormat"]["active"] == "明细"
        assert a["afterAll"]["rAll"] is True
        assert a["afterAll"]["merges"] == []
        assert a["afterAll"]["a2"] is None
        assert a["afterAll"]["b2"] is None
        assert a["afterAll"]["a3"] is None
        assert a["afterAll"]["active"] == "明细"
        assert a["mainContent"]["cMain"] is True
        assert a["mainContent"]["g1"] is None
        assert a["mainContent"]["h1"] is None
        assert a["mainContent"]["merges"] == ["0,6:0,7"]  # 值清掉、合并保留
        assert a["mainFormat"]["fMain"] is True
        assert a["mainFormat"]["merges"] == []  # -format 触及合并半边即拆合并
        assert a["afterHid"]["fout"] == [2]
        assert a["afterHid"]["cHid"] is True
        assert _col(a["afterHid"]["colA"]) == ['"k1"', "∅", '"a2"', "∅", '"a4"']

        # (b) 手动隐藏行：-content 会清它；筛选隐藏行保留
        body_b = r'''
        const fout = await mkFilter(sh, "A1:B5", 0, ["h1", "r2", "r4", "r5"]);
        sh.hideRows(3, 1);
        await sleep(120);
        const r = await api.executeCommand("sheet.command.clear-selection-content", { unitId, subUnitId: sid, ranges: [R(1,0,4,1)] });
        await sleep(150);
        return { fout, r, colA: fml(sh,0,0,5,1), colB: fml(sh,0,1,5,1), filtered: sh.getFilter().getFilteredOutRows() };
        '''
        b = page(body_b, rows=20, cols=6, cells=[
            ["h1", "k1"],
            ["r2", "a"],
            ["r3", "b"],
            ["r4", "c"],
            ["r5", "d"],
        ])
        assert b["fout"] == [2]
        assert b["r"] is True
        assert _col(b["colA"]) == ['"h1"', "∅", '"r3"', "∅", "∅"]
        assert _col(b["colB"]) == ['"k1"', "∅", '"b"', "∅", "∅"]
        assert b["filtered"] == [2]

        # (c) 5200 行性能
        body_c = r'''
        const t0 = performance.now();
        const r1 = await api.executeCommand("sheet.command.clear-selection-content", { unitId, subUnitId: sid, ranges: [R(0,0,5199,0)] });
        const dtCol = performance.now() - t0;
        await sleep(100);
        const t1 = performance.now();
        const r2 = await api.executeCommand("sheet.command.clear-selection-all", { unitId, subUnitId: sid, ranges: [R(0,0,1999,9)] });
        const dtBlock = performance.now() - t1;
        return { r1, dtCol: Math.round(dtCol), r2, dtBlock: Math.round(dtBlock), a1: g(sh,"A1"), b1: g(sh,"B1") };
        '''
        cells_big = [[f"c{ci+1}" for ci in range(4)] for _ in range(5200)]
        c = page(body_c, rows=5200, cols=4, cells=cells_big)
        assert c["r1"] is True
        assert c["dtCol"] < 2000
        assert c["r2"] is True
        assert c["dtBlock"] < 2000
        assert c["a1"] is None
        assert c["b1"] is None

        # (d) -format 保值的独立钉死
        body_d = r'''
        sh.getRange("A1").setFontWeight("bold");
        await sleep(100);
        const r = await api.executeCommand("sheet.command.clear-selection-format", { unitId, subUnitId: sid, ranges: [R(0,0,0,1)] });
        await sleep(120);
        return { r, a1: g(sh,"A1"), b1: g(sh,"B1"), a1bold: bold(sh,"A1") };
        '''
        d = page(body_d, rows=20, cols=8, cells=[["keep", "v2"]])
        assert d["r"] is True
        assert d["a1"] == {"v": "keep", "f": None, "t": 1, "s": None}
        assert d["b1"] == {"v": "v2", "f": None, "t": 1, "s": None}
        assert d["a1bold"] is False

    def test_clear_by_sheet_id_makes_cross_sheet_formulas_recalculate(self, page):
        body = r'''
        const sumSh = wb.getSheetByName("汇总");
        const before = { g: g(sumSh,"A1"), d: sumSh.getRange("A1").getDisplayValues() };
        const r = await api.executeCommand("sheet.command.clear-selection-content", { unitId, subUnitId: "s1", ranges: [R(0,0,0,0)] });
        await sleep(250);
        const after = { r, g: g(sumSh,"A1"), d: sumSh.getRange("A1").getDisplayValues(), active: activeName() };
        return { before, after };
        '''
        out = page(body, rows=30, cols=8, cells=[["7"]], extra_sheets=[
            {"name": "汇总", "cells": [["=明细!A1*2"]]},
        ])
        assert out["before"]["g"]["v"] == 14
        assert out["before"]["g"]["f"] == "=明细!A1*2"
        assert out["before"]["d"] == [["14"]]
        assert out["after"]["r"] is True
        assert out["after"]["g"]["v"] == 0
        assert out["after"]["g"]["f"] == "=明细!A1*2"
        assert out["after"]["d"] == [["0"]]
        assert out["after"]["active"] == "明细"

    def test_autofill_apply_types(self, page):
        # (a) applyType 默认 SERIES / COPY / ONLY_FORMAT / NO_FORMAT；跨表自动作用于指定表；单数字种子
        body_a = r'''
        const sh2 = wb.getSheetByName("汇总");
        const out = {};
        const cmd = async (sourceRange, targetRange, applyType, sub = sid) => {
          const p = { unitId, subUnitId: sub, sourceRange, targetRange };
          if (applyType !== undefined) p.applyType = applyType;
          try { return await api.executeCommand("sheet.command.auto-fill", p); } catch (e) { return "ERR:" + String(e.name) + ":" + String(e.message); }
        };
        sh.getRange("A2").setValues([[1]]); sh.getRange("A3").setValues([[2]]);
        sh.getRange("A2:A3").setFontWeight("bold");
        await sleep(120);
        out.seriesDefault = await cmd(R(1,0,2,0), R(1,0,5,0));
        await sleep(150);
        out.seriesVals = fml(sh,1,0,5,1);
        out.seriesBold = [bold(sh,"A2"), bold(sh,"A5")];
        api.undo(); await sleep(120);
        out.copy = await cmd(R(1,0,2,0), R(1,0,5,0), "COPY");
        await sleep(150);
        out.copyVals = fml(sh,1,0,5,1); out.copyBold = [bold(sh,"A4"), bold(sh,"A5")];
        api.undo(); await sleep(120);
        out.onlyFmt = await cmd(R(1,0,2,0), R(1,0,5,0), "ONLY_FORMAT");
        await sleep(150);
        out.onlyFmtVals = fml(sh,1,0,5,1); out.onlyFmtBold = [bold(sh,"A2"), bold(sh,"A4"), bold(sh,"A5")];
        api.undo(); await sleep(120);
        out.noFmt = await cmd(R(1,0,2,0), R(1,0,5,0), "NO_FORMAT");
        await sleep(150);
        out.noFmtVals = fml(sh,1,0,5,1); out.noFmtBold = [bold(sh,"A2"), bold(sh,"A3"), bold(sh,"A4"), bold(sh,"A5")];
        api.undo(); await sleep(120);
        out.passive = await cmd(R(0,0,0,1), R(0,0,3,1), undefined, "s2");
        await sleep(150);
        out.passiveSum = fml(sh2,0,0,4,2);
        out.active = activeName();
        sh.getRange("C2").setValues([[5]]);
        await sleep(100);
        out.single = await cmd(R(1,2,1,2), R(1,2,4,2), undefined);
        await sleep(150);
        out.singleVals = fml(sh,1,2,4,1);
        return out;
        '''
        a = page(body_a, rows=30, cols=12, cells=[["h1", "h2"]], extra_sheets=[
            {"name": "汇总", "cells": [["p1", "p2"]]},
        ])
        assert a["seriesDefault"] is True
        assert a["seriesVals"] == [["1"], ["2"], ["3"], ["4"], ["5"]]
        assert a["seriesBold"] == [True, True]
        assert a["copy"] is True
        assert a["copyVals"] == [["1"], ["2"], ["1"], ["2"], ["1"]]
        assert a["copyBold"] == [True, True]
        assert a["onlyFmt"] is True
        assert a["onlyFmtVals"] == [["1"], ["2"], ["null"], ["null"], ["null"]]
        assert a["onlyFmtBold"] == [True, True, True]
        assert a["noFmt"] is True
        assert a["noFmtVals"] == [["1"], ["2"], ["3"], ["4"], ["5"]]
        assert a["noFmtBold"] == [True, True, False, False]
        assert a["passive"] is True
        assert a["passiveSum"] == [['"p1"', '"p2"'], ['"p2"', '"p3"'], ['"p3"', '"p4"'], ['"p4"', '"p5"']]
        assert a["active"] == "明细"
        # 规划（§2.6/附录）原以为单数字种子按步长 1 递增；引擎实际 SERIES 照抄单值（5,5,5,5）
        # ——协调者裁定钉实际；B6 核对目录文案
        assert a["single"] is True
        assert a["singleVals"] == [["5"], ["5"], ["5"], ["5"]]

        # (b) SERIES 识别：数字等差、字母数字后缀、中文序列、日期、纯文本照抄
        body_b = r'''
        const cmd = async (sourceRange, targetRange, applyType) => {
          const p = { unitId, subUnitId: sid, sourceRange, targetRange };
          if (applyType !== undefined) p.applyType = applyType;
          try { return await api.executeCommand("sheet.command.auto-fill", p); } catch (e) { return "ERR:" + String(e.name) + ":" + String(e.message); }
        };
        const out = {};
        out.nums = await cmd(R(0,0,1,0), R(0,0,3,0));
        out.a1 = await cmd(R(0,2,1,2), R(0,2,3,2));
        out.week = await cmd(R(0,4,1,4), R(0,4,3,4));
        out.item = await cmd(R(0,6,0,6), R(0,6,2,6));
        out.date = await cmd(R(0,8,1,8), R(0,8,3,8));
        out.text = await cmd(R(0,10,0,10), R(0,10,2,10));
        await sleep(200);
        return {
          out,
          nums: fml(sh,0,0,4,1),
          a1: fml(sh,0,2,4,1),
          week: fml(sh,0,4,4,1),
          item: fml(sh,0,6,3,1),
          date: fml(sh,0,8,4,1),
          text: fml(sh,0,10,3,1),
          active: activeName(),
        };
        '''
        b = page(body_b, rows=30, cols=12, cells=[
            [10, None, "A1", None, "周一", None, "第1项", None, "2026-01-01", None, "apple", None],
            [20, None, "A2", None, "周二", None, None, None, "2026-01-02", None, None, None],
        ])
        assert all(b["out"][k] is True for k in ["nums", "a1", "week", "item", "date", "text"])
        assert b["nums"] == [["10"], ["20"], ["30"], ["40"]]
        assert b["a1"] == [['"A1"'], ['"A2"'], ['"A3"'], ['"A4"']]
        assert b["week"] == [['"周一"'], ['"周二"'], ['"周三"'], ['"周四"']]
        assert b["item"] == [['"第1项"'], ['"第2项"'], ['"第3项"']]
        assert b["date"] == [['"2026-01-01"'], ['"2026-01-02"'], ['"2026-01-03"'], ['"2026-01-04"']]
        assert b["text"] == [['"apple"'], ['"apple"'], ['"apple"']]
        assert b["active"] == "明细"

        # (c) 公式外推：向下按相对引用平移；向上越界生成 #REF!
        body_c = r'''
        const cmd = async (sourceRange, targetRange) => { try { return await api.executeCommand("sheet.command.auto-fill", { unitId, subUnitId: sid, sourceRange, targetRange }); } catch (e) { return "ERR:" + String(e.name) + ":" + String(e.message); } };
        const rDn = await cmd(R(1,1,2,1), R(1,1,4,1));
        await sleep(200);
        const down = { rDn, cells: [g(sh,"B2"), g(sh,"B3"), g(sh,"B4"), g(sh,"B5")] };
        sh.getRange("B3").setFormula("=A1*10");
        await sleep(100);
        const rUp = await cmd(R(2,1,2,1), R(1,1,2,1));
        await sleep(200);
        const up = { rUp, cells: [g(sh,"B2"), g(sh,"B3")] };
        return { down, up };
        '''
        c = page(body_c, rows=30, cols=12, cells=[
            ["h1", "h2"],
            ["x", "=A2*10"],
            ["y", "=A3*10"],
        ])
        assert c["down"]["rDn"] is True
        assert [x["f"] for x in c["down"]["cells"]] == ["=A2*10", "=A3*10", "=A4*10", "=A5*10"]
        assert c["up"]["rUp"] is True
        assert c["up"]["cells"][0]["f"] == "=#REF!*10"
        assert c["up"]["cells"][1]["f"] == "=A1*10"

    def test_autofill_shape_and_merges(self, page):
        # (a) 形状：同范围拒绝；目标含源/双向重叠照实钉（引擎会清源尾/写怪值）；斜向矩形抛 TypeError
        body_a = r'''
        const cmd = async (sourceRange, targetRange) => { try { return await api.executeCommand("sheet.command.auto-fill", { unitId, subUnitId: sid, sourceRange, targetRange }); } catch (e) { return "ERR:" + String(e.name) + ":" + String(e.message); } };
        const out = {};
        out.same = await cmd(R(1,0,2,0), R(1,0,2,0));
        await sleep(100); out.afterSame = fml(sh,1,0,5,1);
        out.inside = await cmd(R(1,0,4,0), R(2,0,3,0));
        await sleep(100); out.afterInside = fml(sh,1,0,5,1);
        out.both = await cmd(R(1,0,2,0), R(0,0,3,0));
        await sleep(100); out.afterBoth = fml(sh,0,0,5,1);
        out.diagRect = await cmd(R(1,1,2,1), R(1,1,3,2));
        out.diagCol = await cmd(R(1,1,2,1), R(1,2,3,2));
        out.diagColDown = await cmd(R(1,1,2,1), R(2,2,4,2));
        await sleep(100); out.afterDiag = fml(sh,0,1,5,2);
        out.gap = await cmd(R(1,1,2,1), R(4,1,5,1));
        await sleep(150); out.afterGap = fml(sh,0,1,6,1);
        return out;
        '''
        a = page(body_a, rows=30, cols=12, cells=[
            ["h1", "h2", "h3"],
            [1, "p1"],
            [2, "p2"],
            [3, "p3"],
            [4, "p4"],
            [5, "p5"],
        ])
        assert a["same"] is False
        assert a["afterSame"] == [["1"], ["2"], ["3"], ["4"], ["5"]]
        # 目标在源内：规划原以为无变化；引擎实际返回 true 且把源尾（行 4）清空 —— 钉实际
        assert a["inside"] is True
        assert a["afterInside"] == [["1"], ["2"], ["3"], ["∅"], ["5"]]
        # 双向交叉：引擎写出从 0 开始的怪序列 —— 钉实际
        assert a["both"] is True
        assert a["afterBoth"] == [["0"], ["1"], ["2"], ["3"], ["∅"]]
        assert a["diagRect"].startswith("ERR:TypeError:")
        assert "reading 'date'" in a["diagRect"]
        assert a["diagCol"] is True
        assert a["diagColDown"] is True
        assert a["afterDiag"] == [
            ['"h2"', '"h3"'],
            ['"p1"', "∅"],
            ['"p2"', "∅"],
            ['"p3"', '"p3"'],
            ['"p4"', '"p4"'],
        ]
        assert a["gap"] is True
        assert _col(a["afterGap"]) == ['"h2"', '"p1"', '"p2"', '"p3"', '"p4"', '"p5"']

        # (b) 合并格：COPY 按块复制合并；目标区里的合并会被拆；撤销还原
        body_b = r'''
        const cmd = async (sourceRange, targetRange, applyType) => { try { return await api.executeCommand("sheet.command.auto-fill", { unitId, subUnitId: sid, sourceRange, targetRange, applyType }); } catch (e) { return "ERR:" + String(e.name) + ":" + String(e.message); } };
        const m = await cmd(R(1,0,2,0), R(1,0,6,0), "COPY");
        await sleep(200);
        const after = { m, merges: merges(sh), colA: fml(sh,0,0,8,1) };
        api.undo(); await sleep(150);
        const undo = { merges: merges(sh), colA: fml(sh,0,0,8,1) };
        const mt = await cmd(R(1,1,2,1), R(1,1,6,1), "COPY");
        await sleep(200);
        const targetMerge = { mt, merges: merges(sh), colB: fml(sh,0,1,8,1) };
        return { after, undo, targetMerge };
        '''
        b = page(body_b, rows=30, cols=12, cells=[
            ["h1", "h2"],
            ["m1", "b1"],
            [None, "b2"],
            [],
            [],
            [],
            [],
        ], merges=("A2:A3", "B5:B6"))
        assert b["after"]["m"] is True
        assert sorted(b["after"]["merges"]) == ["1,0:2,0", "3,0:4,0", "4,1:5,1", "5,0:6,0"]
        assert _col(b["after"]["colA"]) == ['"h1"', '"m1"', "∅", '"m1"', "∅", '"m1"', "∅", "∅"]
        assert sorted(b["undo"]["merges"]) == ["1,0:2,0", "4,1:5,1"]
        assert _col(b["undo"]["colA"]) == ['"h1"', '"m1"', "∅", "∅", "∅", "∅", "∅", "∅"]
        assert b["targetMerge"]["mt"] is True
        assert b["targetMerge"]["merges"] == ["1,0:2,0"]
        assert _col(b["targetMerge"]["colB"]) == ['"h2"', '"b1"', '"b2"', '"b1"', '"b2"', '"b1"', '"b2"', "∅"]

    def test_autofill_hidden_rows_and_undo(self, page):
        # (a) 筛选隐藏行被跳过，手动隐藏行照填；撤销恢复
        body_a = r'''
        const fout = await mkFilter(sh, "A1:B6", 0, ["h1", "keep", "keep2", "tail"]);
        sh.hideRows(5, 1);
        await sleep(100);
        const r = await api.executeCommand("sheet.command.auto-fill", { unitId, subUnitId: sid, sourceRange: R(1,1,2,1), targetRange: R(1,1,5,1), applyType: "COPY" });
        await sleep(200);
        const after = { r, colB: fml(sh,0,1,7,1), fout: sh.getFilter().getFilteredOutRows() };
        api.undo(); await sleep(150);
        return { fout, after, undo: fml(sh,0,1,7,1) };
        '''
        a = page(body_a, rows=30, cols=8, cells=[
            ["h1", "h2"],
            ["keep", "p"],
            ["hide", "q"],
            ["keep2", "r"],
            ["hide2", "s"],
            ["tail", "t"],
        ])
        assert a["fout"] == [2, 4]
        assert a["after"]["r"] is True
        assert _col(a["after"]["colB"]) == ['"h2"', '"p"', '"q"', '"p"', '"s"', '"p"', "∅"]
        assert a["after"]["fout"] == [2, 4]
        assert _col(a["undo"]) == ['"h2"', '"p"', '"q"', '"r"', '"s"', '"t"', "∅"]

        # (b) 5000 行 SERIES 填充性能 + 撤销栈
        body_b = r'''
        const t0 = performance.now();
        const r = await api.executeCommand("sheet.command.auto-fill", { unitId, subUnitId: sid, sourceRange: R(1,0,2,0), targetRange: R(1,0,4999,0), applyType: "SERIES" });
        const dt = performance.now() - t0;
        await sleep(100);
        const tail = fml(sh,4997,0,3,1);
        const p0 = S.undoProbe().status;
        api.undo(); await sleep(200);
        const p1 = S.undoProbe().status;
        const a5000 = g(sh,"A5000");
        return { r, dt: Math.round(dt), tail, p0, p1, a5000 };
        '''
        b = page(body_b, rows=5010, cols=8, cells=[["h"], [1], [2]])
        assert b["r"] is True
        assert b["dt"] < 2000
        assert b["tail"] == [["4997"], ["4998"], ["4999"]]
        assert b["p0"] == {"undos": 1, "redos": 0}
        assert b["p1"] == {"undos": 0, "redos": 1}
        assert b["a5000"] is None

    def test_noop_commands_still_enter_the_undo_stack(self, page):
        body = r'''
        const p0 = S.undoProbe();
        const r = await api.executeCommand("sheet.command.insert-range-move-down", { range: R(5,5,5,5) });
        await sleep(100);
        const p1 = S.undoProbe();
        api.undo(); await sleep(100);
        const p2 = S.undoProbe();
        return { p0: p0.status, r, p1: p1.status, p2: p2.status };
        '''
        out = page(body, rows=10, cols=8, cells=[["h1", "h2"]])
        assert out["p0"] == {"undos": 0, "redos": 0}
        assert out["r"] is True
        assert out["p1"] == {"undos": 1, "redos": 0}
        assert out["p2"] == {"undos": 0, "redos": 1}

    def test_general_sheet_and_selection_behaviors(self, page):
        body = r'''
        const clip = await clipSvc();
        const sh2 = wb.getSheetByName("汇总");
        const out = {};
        // G1 隐藏列
        sh.hideColumns(1, 1);
        await sleep(80);
        const cc = clip.generateCopyContent(unitId, sid, R(0,0,3,2), { copyType: "COPY" });
        const cHidCol = await api.executeCommand("sheet.command.clear-selection-content", { unitId, subUnitId: sid, ranges: [R(1,1,1,1)] });
        await sleep(100);
        out.g1 = { discreteRange: cc.discreteRange, plainLines: String(cc.plain || "").split("\n").length, cHidCol, b2: g(sh, "B2") };
        api.undo(); await sleep(100);
        // G2 非活动表上的各种操作是否改活动表
        const act0 = activeName();
        sh2.getRange("A1").setValues([["changed"]]);
        const act1 = activeName();
        sh2.getRange("A1").setBackgroundColor("#ff0000");
        const act2 = activeName();
        sh2.setColumnWidth(0, 150);
        const act3 = activeName();
        sh2.getRange("B1:C1").merge();
        const act4 = activeName();
        out.g2 = { act0, act1, act2, act3, act4 };
        // G7 插入后同步切回：活动表/标签颜色/meta 稳定；撤销留在原表
        sh.activate(); await sleep(100);
        const a0 = activeName();
        const tabs0 = { main: tabColor("明细"), sum: tabColor("汇总") };
        const meta0 = S.meta(true)?.activeSheetName;
        const rShift = await api.executeCommand("sheet.command.insert-range-move-down", { range: R(1,1,1,1) });
        wb.getSheetByName("明细").activate();
        const actA = activeName(), metaA = S.meta(true)?.activeSheetName;
        const tabsA = { main: tabColor("明细"), sum: tabColor("汇总") };
        await sleep(400);
        const actLate = activeName(), metaLate = S.meta(true)?.activeSheetName;
        const tabsLate = { main: tabColor("明细"), sum: tabColor("汇总") };
        api.undo(); await sleep(200);
        const afterUndoG7 = { active: activeName(), meta: S.meta(true)?.activeSheetName, colB: fml(sh,0,1,4,1) };
        out.g7 = { a0, tabs0, meta0, rShift, actA, metaA, tabsA, actLate, metaLate, tabsLate, afterUndoG7 };
        // G8 跨表粘贴：活动表切到目标表；切回原表选中格仍在；撤销后留在目标表
        sh.activate(); await sleep(100);
        sh.getRange("F6").activate(); await sleep(100);
        const selBefore = a1(sh);
        const okPaste = await doPaste(clip, { unitId, subUnitId: sid }, R(0,0,1,1), "all", { unitId, subUnitId: "s2" }, R(0,3,1,4));
        await sleep(150);
        const afterPaste = { okPaste, active: activeName(), sum: fml(sh2,0,3,2,2) };
        sh.activate(); await sleep(100);
        const selBeforeUndo = a1(sh);
        api.undo(); await sleep(150);
        const afterUndo = { active: activeName(), sum: fml(sh2,0,3,2,2), meta: S.meta(true)?.activeSheetName };
        sh.activate(); await sleep(100);
        const selAfterSwitchBack = a1(sh);
        out.g8 = { selBefore, afterPaste, selBeforeUndo, afterUndo, selAfterSwitchBack };
        return out;
        '''
        out = page(body, rows=30, cols=8, cells=[
            ["h1", "h2", "h3"],
            ["a", "b", "c"],
            ["d", "e", "f"],
            ["g", "h", "i"],
        ], extra_sheets=[
            {"name": "汇总", "cells": [[None]]},
        ])
        assert out["g1"]["discreteRange"] == {"rows": [0, 1, 2, 3], "cols": [0, 1, 2]}
        assert out["g1"]["plainLines"] == 4
        assert out["g1"]["cHidCol"] is True
        assert out["g1"]["b2"] is None
        assert out["g2"] == {"act0": "明细", "act1": "明细", "act2": "明细", "act3": "明细", "act4": "汇总"}
        g7 = out["g7"]
        assert g7["a0"] == "明细"
        assert g7["tabs0"]["main"] != g7["tabs0"]["sum"]
        assert g7["tabsA"] == g7["tabs0"]
        assert g7["tabsLate"] == g7["tabs0"]
        assert g7["meta0"] == "明细"
        assert g7["rShift"] is True
        assert g7["actA"] == "明细"
        assert g7["metaA"] == "明细"
        assert g7["actLate"] == "明细"
        assert g7["metaLate"] == "明细"
        assert g7["afterUndoG7"]["active"] == "明细"
        assert g7["afterUndoG7"]["meta"] == "明细"
        assert _col(g7["afterUndoG7"]["colB"]) == ['"h2"', '"b"', '"e"', '"h"']
        g8 = out["g8"]
        assert g8["selBefore"] == "F6"
        assert g8["afterPaste"]["okPaste"] is True
        assert g8["afterPaste"]["active"] == "汇总"
        assert g8["afterPaste"]["sum"] == [['"h1"', '"h2"'], ['"a"', '"b"']]
        assert g8["selBeforeUndo"] == "F6"
        assert g8["afterUndo"]["active"] == "汇总"
        assert g8["afterUndo"]["sum"] == [["∅", "∅"], ["∅", "∅"]]
        assert g8["afterUndo"]["meta"] == "汇总"
        assert g8["selAfterSwitchBack"] == "F6"


# ===========================================================================
# TestClearRange（15 条：12 形状×what + 合并 / 整列与旧表 / 筛选隐藏行）
# ===========================================================================

CLEAR_STYLES = {"h": {"bl": 1}}
CLEAR_SHAPES = ["B2", "B2:B5", "B2:E2", "B2:D5"]
CLEAR_WHATS = ["content", "formats", "all"]


def _clear_grid_cells():
    """GRID（A1:E4）叠上 BASE_V（B2:F5 占位数字），再加几处加粗与一个纯样式空格。
    样式：B2 / E4 / B5 内容+加粗，D3 纯样式空格，G2 范围外纯样式空格；B6:D6 合并放快照里。"""
    style = lambda **kw: {"t": 2, "s": "h", **kw}  # noqa: E731
    return [
        ["item", "amount", "note", None, "tgt", None, None, None],
        ["甲", {"v": 11, "t": 2, "s": "h"}, 12, 13, 14, 15, {"s": "h"}, None],
        ["乙", 21, 22, {"s": "h"}, 24, 25, None, None],
        ["丙", 31, 32, 33, {"v": 34, "t": 2, "s": "h"}, 35, None, None],
        [None, {"v": 41, "t": 2, "s": "h"}, 42, 43, 44, 45, None, None],
        [None, "m6", None, None, None, None, None, None],
        [None, None, None, None, None, None, None, None],
        [None, None, None, None, None, None, None, None],
    ]


class TestClearRange:
    @pytest.mark.parametrize("what", CLEAR_WHATS)
    @pytest.mark.parametrize("shape", CLEAR_SHAPES)
    def test_shapes(self, page, shape, what):
        body = r'''
        const before = {
          cells: fml(sh,0,0,8,8), content: contentGrid(sh,0,0,8,8), bold: boldGrid(sh,0,0,8,8), merges: merges(sh),
        };
        const res = await run("clear-range", { sheet: "明细", range: P.shape, what: P.what });
        await sleep(150);
        const after = {
          cells: fml(sh,0,0,8,8), content: contentGrid(sh,0,0,8,8), bold: boldGrid(sh,0,0,8,8),
          merges: merges(sh), active: activeName(), st: S.undoProbe().status,
        };
        api.undo(); await sleep(200);
        const undone = {
          cells: fml(sh,0,0,8,8), content: contentGrid(sh,0,0,8,8), bold: boldGrid(sh,0,0,8,8), merges: merges(sh),
        };
        return { before, res, after, undone };
        '''
        out = page(body, rows=20, cols=10, styles=CLEAR_STYLES,
                   cells=_clear_grid_cells(), merges=("B6:D6",),
                   params={"shape": shape, "what": what})
        assert "err" not in out["res"], out["res"]
        r = out["res"]["ok"]
        rect = _rect(shape)
        r1, c1, r2, c2 = rect["startRow"], rect["startColumn"], rect["endRow"], rect["endColumn"]
        before_c = out["before"]["content"]
        before_b = out["before"]["bold"]
        inside = lambda i, j: r1 <= i <= r2 and c1 <= j <= c2  # noqa: E731
        if what == "content":
            expected = sum(1 for i in range(8) for j in range(8) if inside(i, j) and before_c[i][j])
        elif what == "formats":
            expected = sum(1 for i in range(8) for j in range(8) if inside(i, j) and before_b[i][j])
        else:
            expected = sum(1 for i in range(8) for j in range(8) if inside(i, j) and (before_c[i][j] or before_b[i][j]))
        assert r == {
            "sheet": "明细", "range": shape, "what": what,
            "clearedCells": expected, "undoable": True,
        }
        assert out["after"]["active"] == "明细"
        assert out["after"]["st"] == {"undos": 1, "redos": 0}
        assert out["after"]["merges"] == out["before"]["merges"] == ["5,1:5,3"]
        for i in range(8):
            for j in range(8):
                ac, ab = out["after"]["content"][i][j], out["after"]["bold"][i][j]
                bc, bb = before_c[i][j], before_b[i][j]
                if inside(i, j):
                    if what == "content":
                        assert ac is False and ab == bb, (shape, what, i, j)
                    elif what == "formats":
                        assert ac == bc and ab is False, (shape, what, i, j)
                    else:
                        assert ac is False and ab is False, (shape, what, i, j)
                else:
                    assert ac == bc and ab == bb, (shape, what, i, j)
        assert out["undone"]["cells"] == out["before"]["cells"]
        assert out["undone"]["content"] == out["before"]["content"]
        assert out["undone"]["bold"] == out["before"]["bold"]
        assert out["undone"]["merges"] == out["before"]["merges"]

    def test_merged_cells(self, page):
        body = r'''
        const p0 = S.undoProbe().status;
        const m0 = merges(sh);
        const rContent = await run("clear-range", { sheet: "明细", range: "B6:D6", what: "content" });
        await sleep(150);
        const content = { res: rContent, merges: merges(sh), b6: g(sh,"B6"), e6: g(sh,"E6"), st: S.undoProbe().status };
        api.undo(); await sleep(150);
        const afterContentUndo = { merges: merges(sh), b6: g(sh,"B6"), st: S.undoProbe().status };
        const stBeforeReject = S.undoProbe().status;
        const badRange = await run("clear-range", { sheet: "明细", range: "B6:C6", what: "formats" });
        await sleep(100);
        const rejected = { res: badRange, merges: merges(sh), b6: g(sh,"B6"), stBefore: stBeforeReject, stAfter: S.undoProbe().status };
        const rAll = await run("clear-range", { sheet: "明细", range: "B6:D6", what: "all" });
        await sleep(150);
        const all = { res: rAll, merges: merges(sh), b6: g(sh,"B6"), e6: g(sh,"E6") };
        api.undo(); await sleep(200);
        const afterAllUndo = { merges: merges(sh), b6: g(sh,"B6"), e6: g(sh,"E6") };
        return { p0, m0, content, afterContentUndo, rejected, all, afterAllUndo };
        '''
        out = page(body, rows=30, cols=12, cells=[
            [],
            [],
            [],
            [],
            [],
            [None, "top", None, None, "keep"],
        ], merges=("B6:D6",))
        assert out["p0"] == {"undos": 0, "redos": 0}
        assert out["m0"] == ["5,1:5,3"]
        assert out["content"]["res"] == {"ok": {
            "sheet": "明细", "range": "B6:D6", "what": "content",
            "clearedCells": 1, "undoable": True,
        }}
        assert out["content"]["merges"] == ["5,1:5,3"]
        assert (out["content"]["b6"] or {}).get("v") is None
        assert out["content"]["e6"]["v"] == "keep"
        assert out["content"]["st"] == {"undos": 1, "redos": 0}
        assert out["afterContentUndo"]["merges"] == ["5,1:5,3"]
        assert out["afterContentUndo"]["b6"]["v"] == "top"
        assert out["afterContentUndo"]["st"] == {"undos": 0, "redos": 1}
        # B6:C6 把合并 B6:D6 切开：拒绝，数据不动，不进撤销栈
        assert out["rejected"]["res"] == {"err": "区域 B6:C6 把合并单元格 B6:D6 切开了。请把区域改成正好包住整个合并单元格，或者先 task(unmerge)。"}
        assert out["rejected"]["merges"] == ["5,1:5,3"]
        assert out["rejected"]["b6"]["v"] == "top"
        assert out["rejected"]["stBefore"] == out["rejected"]["stAfter"] == {"undos": 0, "redos": 1}
        assert out["all"]["res"] == {"ok": {
            "sheet": "明细", "range": "B6:D6", "what": "all",
            # Y4(b) 起 all 的 clearedCells 把完整在内的合并格算进去（B6 有内容，C6/D6 只有合并覆盖，去重后 3）
            "clearedCells": 3, "mergesRemoved": 1, "undoable": True,
        }}
        assert out["all"]["merges"] == []
        assert (out["all"]["b6"] or {}).get("v") is None
        assert out["all"]["e6"]["v"] == "keep"
        assert out["afterAllUndo"]["merges"] == ["5,1:5,3"]
        assert out["afterAllUndo"]["b6"]["v"] == "top"
        assert out["afterAllUndo"]["e6"]["v"] == "keep"

    def test_whole_column_form_and_other_sheet(self, page):
        body = r'''
        const old = wb.getSheetByName("旧表");
        const beforeMain = fml(sh,0,0,4,4);
        const beforeOld = fml(old,0,0,3,3);
        const beforeOldMerges = merges(old);
        const rCol = await run("clear-range", { range: "C:C", what: "content" });
        await sleep(150);
        const afterCol = {
          res: rCol, main: fml(sh,0,0,4,4), active: activeName(), ui: uiActive("明细", "旧表"),
          st: S.undoProbe().status,
        };
        api.undo(); await sleep(200);
        const undoCol = { main: fml(sh,0,0,4,4), old: fml(old,0,0,3,3) };
        const rOld = await run("clear-range", { sheet: "旧表", range: "A1:C2", what: "all" });
        await sleep(150);
        const afterOld = {
          res: rOld, old: fml(old,0,0,3,3), merges: merges(old),
          active: activeName(), ui: uiActive("明细", "旧表"), st: S.undoProbe().status,
        };
        api.undo(); await sleep(200);
        const undoOld = { old: fml(old,0,0,3,3), merges: merges(old), active: activeName() };
        return { beforeMain, beforeOld, beforeOldMerges, afterCol, undoCol, afterOld, undoOld };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["甲", "x", "c1", "d1"],
            ["乙", "y", "c2", "d2"],
            ["丙", "z", "c3", "d3"],
            ["丁", "w", "c4", "d4"],
        ], extra_sheets=[
            {"name": "旧表", "cells": [["x1", None, "x3"], ["y1", None, None], ["z1", None, None]], "merges": ("A1:B1",)},
        ])
        assert out["afterCol"]["res"] == {"ok": {
            "sheet": "明细", "range": "C1:C4", "what": "content",
            "clearedCells": 4, "undoable": True,
        }}
        assert out["afterCol"]["main"] == [
            ['"甲"', '"x"', "∅", '"d1"'],
            ['"乙"', '"y"', "∅", '"d2"'],
            ['"丙"', '"z"', "∅", '"d3"'],
            ['"丁"', '"w"', "∅", '"d4"'],
        ]
        assert out["afterCol"]["active"] == "明细"
        assert out["afterCol"]["ui"] == "明细"
        assert out["afterCol"]["st"] == {"undos": 1, "redos": 0}
        assert out["undoCol"]["main"] == out["beforeMain"]
        assert out["undoCol"]["old"] == out["beforeOld"]
        assert out["beforeOldMerges"] == ["0,0:0,1"]
        # 从没渲染过的旧表：按 sheet id 直接清，活动表不变
        assert out["afterOld"]["res"] == {"ok": {
            "sheet": "旧表", "range": "A1:C2", "what": "all",
            # Y4(b) 起 all 的 clearedCells 把完整在内的合并格算进去（A1:B1 合并里多算 1 个无样式格）
            "clearedCells": 4, "mergesRemoved": 1, "undoable": True,
        }}
        assert out["afterOld"]["old"] == [
            ["∅", "∅", "∅"],
            ["∅", "∅", "∅"],
            ['"z1"', "∅", "∅"],
        ]
        assert out["afterOld"]["merges"] == []
        assert out["afterOld"]["active"] == "明细"
        assert out["afterOld"]["ui"] == "明细"
        assert out["afterOld"]["st"] == {"undos": 1, "redos": 0}
        assert out["undoOld"]["old"] == out["beforeOld"]
        assert out["undoOld"]["merges"] == ["0,0:0,1"]
        assert out["undoOld"]["active"] == "明细"

    def test_filter_hidden_rows_are_refused(self, page):
        body = r'''
        const fout = await mkFilter(sh, "A1:B4", 0, ["h1", "a2", "a3"]);
        const before = { cells: fml(sh,0,0,4,2), st: S.undoProbe().status };
        const res = await run("clear-range", { range: "B2:B3", what: "content" });
        await sleep(100);
        const after = { cells: fml(sh,0,0,4,2), st: S.undoProbe().status, fout: sh.getFilter().getFilteredOutRows() };
        return { fout, before, res, after };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2"],
            ["a1", "b1"],
            ["a2", "b2"],
            ["a3", "b3"],
        ])
        assert out["fout"] == [1]
        assert out["res"] == {"err": "区域 B2:B3 里有 1 行被筛选隐藏了（第 2 行），引擎会跳过它们。请先 task(filter-off) 取消筛选，或者把范围缩小到可见行。"}
        assert out["after"]["cells"] == out["before"]["cells"]
        assert out["after"]["st"] == out["before"]["st"]
        assert out["after"]["fout"] == [1]


# ===========================================================================
# TestCopyRange（12 条：4 形状 + what / 跨表 / 合并 / 同位置 / 覆盖 / 空格清目标 / 筛选隐藏 / 主人场景）
# ===========================================================================

COPY_GRID = [
    ["item", "amount", "note", "extra", "tgt"],
    ["甲", 12345, "n1", "x1", "old1"],
    ["乙", 250000, "n2", "x2", "old2"],
    ["丙", 8000, "n3", "x3", None],
]

OWNER_ROWS = [["item", "amount"], ["甲", 12345], ["乙", 250000], ["丙", 8000]]


def _pad_rows(rows, cols=12):
    return [list(r) + [None] * (cols - len(r)) for r in rows]


class TestCopyRange:
    @pytest.mark.parametrize("shape,expected_range,expected_cells", [
        ("C2", "H2", 1),
        ("B2:B4", "H2:H4", 3),
        ("B2:D2", "H2:J2", 3),
        ("B2:C4", "H2:I4", 6),
    ])
    def test_shapes(self, page, shape, expected_range, expected_cells):
        body = r'''
        const before = { grid: fml(sh,0,0,6,10), merges: merges(sh) };
        const res = await run("copy-range", { sheet: "明细", source: P.shape, target: "H2", what: "all" });
        await sleep(150);
        const after = { grid: fml(sh,0,0,6,10), sel: a1(sh), active: activeName(), merges: merges(sh), st: S.undoProbe().status };
        api.undo(); await sleep(200);
        const undone = { grid: fml(sh,0,0,6,10), merges: merges(sh) };
        return { before, res, after, undone };
        '''
        out = page(body, rows=30, cols=12, cells=COPY_GRID,
                   params={"shape": shape})
        assert out["res"] == {"ok": {
            "sheet": "明细", "source": shape, "range": expected_range, "what": "all",
            "cells": expected_cells, "overwrittenCells": 0, "undoable": True,
        }}
        src = _rect(shape)
        dst = _rect(expected_range)
        sr, sc = src["startRow"], src["startColumn"]
        dr, dc = dst["startRow"], dst["startColumn"]
        dh = dst["endRow"] - dr + 1
        dw = dst["endColumn"] - dc + 1
        for i in range(6):
            for j in range(10):
                in_dst = dr <= i <= dst["endRow"] and dc <= j <= dst["endColumn"]
                if in_dst:
                    expected = out["before"]["grid"][sr + (i - dr)][sc + (j - dc)]
                    assert out["after"]["grid"][i][j] == expected, (shape, i, j)
                else:
                    assert out["after"]["grid"][i][j] == out["before"]["grid"][i][j], (shape, i, j)
        assert out["after"]["sel"] == expected_range
        assert out["after"]["active"] == "明细"
        assert out["after"]["st"] == {"undos": 1, "redos": 0}
        assert out["after"]["merges"] == out["before"]["merges"]
        assert out["undone"]["grid"] == out["before"]["grid"]
        assert out["undone"]["merges"] == out["before"]["merges"]

    def test_what(self, page):
        body = r'''
        sh.getRange("G2:G4").setFontWeight("bold");
        sh.setColumnWidth(2, 200);
        await sleep(200);
        const snapState = () => ({
          cells: fml(sh,0,0,10,10),
          widths: [0,1,2,3,4,5,6,7,8,9].map(i => sh.getColumnWidth(i)),
          bold: boldGrid(sh,0,0,10,10),
        });
        const initial = snapState();
        const out = {};
        out.values = await run("copy-range", { sheet: "明细", source: "C2:C4", target: "D6", what: "values" });
        await sleep(250);
        out.afterValues = { d6: g(sh,"D6"), d7: g(sh,"D7"), d8: g(sh,"D8") };
        api.undo(); await sleep(200);
        out.undoValues = snapState();
        out.formulas = await run("copy-range", { sheet: "明细", source: "C2:C4", target: "F6", what: "formulas" });
        await sleep(200);
        out.afterFormulas = { f6: gm(sh,"F6"), f7: gm(sh,"F7"), f8: gm(sh,"F8") };
        api.undo(); await sleep(200);
        out.undoFormulas = snapState();
        out.formats = await run("copy-range", { sheet: "明细", source: "G2:G4", target: "H2", what: "formats" });
        await sleep(200);
        out.afterFormats = { h2: bold(sh,"H2"), h3: bold(sh,"H3"), h4: bold(sh,"H4"), g2: bold(sh,"G2") };
        api.undo(); await sleep(200);
        out.undoFormats = snapState();
        out.colWidths = await run("copy-range", { sheet: "明细", source: "C:C", target: "F:F", what: "colWidths" });
        await sleep(200);
        out.afterWidths = { widths: [0,1,2,3,4,5,6,7,8,9].map(i => sh.getColumnWidth(i)) };
        api.undo(); await sleep(200);
        out.undoWidths = { widths: [0,1,2,3,4,5,6,7,8,9].map(i => sh.getColumnWidth(i)) };
        out.final = snapState();
        return { initial, out };
        '''
        cells = _pad_rows([
            ["item", "amount", "note"],
            ["甲", 12345, "=B2*10", None, None, None, "p"],
            ["乙", 250000, "=B3*10", None, None, None, "q"],
            ["丙", 8000, "=B4*10", None, None, None, "r"],
        ])
        out = page(body, rows=30, cols=12, cells=cells)
        o = out["out"]
        assert o["values"] == {"ok": {
            "sheet": "明细", "source": "C2:C4", "range": "D6:D8", "what": "values",
            "cells": 3, "formulasReplaced": 3, "overwrittenCells": 0, "undoable": True,
        }}
        assert o["afterValues"]["d6"] == {"v": 123450, "f": None, "t": 2, "s": None}
        assert o["afterValues"]["d7"] == {"v": 2500000, "f": None, "t": 2, "s": None}
        assert o["afterValues"]["d8"] == {"v": 80000, "f": None, "t": 2, "s": None}
        assert o["undoValues"] == out["initial"]
        assert o["formulas"] == {"ok": {
            "sheet": "明细", "source": "C2:C4", "range": "F6:F8", "what": "formulas",
            "cells": 3, "overwrittenCells": 0, "undoable": True,
        }}
        assert o["afterFormulas"]["f6"] == "=E6*10"
        assert o["afterFormulas"]["f7"] == "=E7*10"
        assert o["afterFormulas"]["f8"] == "=E8*10"
        assert o["undoFormulas"] == out["initial"]
        assert o["formats"] == {"ok": {
            "sheet": "明细", "source": "G2:G4", "range": "H2:H4", "what": "formats",
            "cells": 3, "overwrittenCells": 0, "undoable": True,
        }}
        assert o["afterFormats"] == {"h2": True, "h3": True, "h4": True, "g2": True}
        assert o["undoFormats"] == out["initial"]
        assert o["colWidths"] == {"ok": {
            "sheet": "明细", "source": "C:C", "range": "F:F", "what": "colWidths",
            "colWidths": 1, "undoable": True,
        }}
        assert o["afterWidths"]["widths"][2] == 200
        assert o["afterWidths"]["widths"][5] == 200
        assert o["undoWidths"]["widths"][5] == out["initial"]["widths"][5]
        assert o["final"] == out["initial"]

    def test_cross_sheet(self, page):
        body = r'''
        const sumSh = wb.getSheetByName("汇总");
        sh.getRange("F6").activate();
        await sleep(100);
        const beforeSel = a1(sh);
        const beforeDet = fml(sh,0,1,4,2);
        const beforeSum = fml(sumSh,0,0,4,2);
        const res = await run("copy-range", { sheet: "汇总", sourceSheet: "明细", source: "B1:C4", target: "A1", what: "all" });
        await sleep(250);
        const after = { res, active: activeName(), sel: a1(sh), det: fml(sh,0,1,4,2), sum: fml(sumSh,0,0,4,2) };
        api.undo(); await sleep(200);
        const undo = { sum: fml(sumSh,0,0,4,2), det: fml(sh,0,1,4,2), active: activeName() };
        return { beforeSel, beforeDet, beforeSum, after, undo };
        '''
        out = page(body, rows=30, cols=12, cells=_pad_rows([
            ["hdr", "b1", "c1"],
            [None, "b2", "c2"],
            [None, "b3", "c3"],
            [None, "b4", "c4"],
        ]), extra_sheets=[{"name": "汇总", "cells": []}])
        assert out["beforeSel"] == "F6"
        assert out["beforeSum"] == [["∅", "∅"], ["∅", "∅"], ["∅", "∅"], ["∅", "∅"]]
        assert out["after"]["res"] == {"ok": {
            "sheet": "汇总", "source": "B1:C4", "range": "A1:B4", "what": "all",
            "cells": 8, "overwrittenCells": 0, "sourceSheet": "明细", "undoable": True,
        }}
        assert out["after"]["active"] == "明细"
        assert out["after"]["sel"] == "F6"
        assert out["after"]["det"] == out["beforeDet"]
        assert out["after"]["sum"] == out["beforeDet"]
        assert out["undo"]["sum"] == out["beforeSum"]
        assert out["undo"]["det"] == out["beforeDet"]

    def test_merged_cells(self, page):
        body = r'''
        const beforeData = fml(sh,0,0,14,12);
        const m0 = merges(sh);
        const refSource = await run("copy-range", { sheet: "明细", source: "B2:C3", target: "A10", what: "values" });
        const refTarget = await run("copy-range", { sheet: "明细", source: "E2:F3", target: "H2", what: "values" });
        const refStraddle = await run("copy-range", { sheet: "明细", source: "K2:K3", target: "A12", what: "all" });
        await sleep(100);
        const afterRefuse = { m0, refSource, refTarget, refStraddle, merges: merges(sh), data: fml(sh,0,0,14,12) };
        const ok = await run("copy-range", { sheet: "明细", source: "B2:C3", target: "A6", what: "all" });
        await sleep(200);
        const after = { ok, merges: merges(sh), block: fml(sh,5,0,2,2) };
        api.undo(); await sleep(200);
        const undo = { merges: merges(sh) };
        return { beforeData, afterRefuse, after, undo };
        '''
        r0 = [None] * 12
        r1 = [None] * 12
        r1[1] = "s1"; r1[4] = "e1"; r1[5] = "f1"; r1[7] = "h1"; r1[10] = "k1"
        r2 = [None] * 12
        r2[1] = "s2"; r2[4] = "e2"; r2[5] = "f2"; r2[7] = "h3"; r2[8] = "i3"; r2[10] = "k3"
        out = page(body, rows=30, cols=12, cells=[r0, r1, r2], merges=("B2:C2", "H2:I2", "K2:L2"))
        assert out["beforeData"] == out["afterRefuse"]["data"]
        assert out["afterRefuse"]["refSource"] == {"err": "源区域 B2:C3 里有合并单元格：B2:C2。只贴值或公式会把合并丢掉；要连合并一起带过去用 what=all 或 formats，或者先 task(unmerge)。"}
        assert out["afterRefuse"]["refTarget"] == {"err": "目标位置 H2:I3 里有合并单元格：H2:I2。请先 task(unmerge)，或者换个位置。"}
        assert out["afterRefuse"]["refStraddle"] == {"err": "区域 K2:K3 把合并单元格 K2:L2 切开了。请把区域改成正好包住整个合并单元格，或者先 task(unmerge)。"}
        assert out["afterRefuse"]["m0"] == out["afterRefuse"]["merges"]
        assert out["after"]["ok"] == {"ok": {
            "sheet": "明细", "source": "B2:C3", "range": "A6:B7", "what": "all",
            "cells": 2, "overwrittenCells": 0, "mergesSet": 1, "undoable": True,
        }}
        assert set(out["after"]["merges"]) == {"1,1:1,2", "1,7:1,8", "1,10:1,11", "5,0:5,1"}
        assert out["after"]["block"] == [['"s1"', "∅"], ['"s2"', "∅"]]
        assert set(out["undo"]["merges"]) == {"1,1:1,2", "1,7:1,8", "1,10:1,11"}

    def test_same_position(self, page):
        body = r'''
        const before = fml(sh,0,0,4,3);
        const w = await run("write-range", { sheet: "明细", range: "A1", values: [["mark"]] });
        await sleep(150);
        const st0 = S.undoProbe().status;
        const rAll = await run("copy-range", { sheet: "明细", source: "B2:B4", target: "B2:B4", what: "all" });
        const st1 = S.undoProbe().status;
        const afterAll = fml(sh,0,0,4,3);
        const rVals = await run("copy-range", { sheet: "明细", source: "B2:B4", target: "B2:B4", what: "values" });
        const st2 = S.undoProbe().status;
        const afterVals = fml(sh,0,0,4,3);
        api.undo(); await sleep(200);
        const st3 = S.undoProbe().status;
        const afterUndo = fml(sh,0,0,4,3);
        return { before, w, st0, rAll, st1, afterAll, rVals, st2, afterVals, st3, afterUndo };
        '''
        out = page(body, rows=30, cols=12, cells=_pad_rows([
            ["h1", "h2", "h3"],
            [None, 1, None],
            [None, 2, None],
            [None, 3, None],
        ]))
        assert "err" not in out["w"], out["w"]
        assert out["st0"] == {"undos": 1, "redos": 0}
        assert out["rAll"] == {"ok": {
            "sheet": "明细", "source": "B2:B4", "range": "B2:B4", "what": "all",
            "changed": False, "note": "source 和 target 是同一个位置，没有改动。",
        }}
        assert out["st1"] == out["st0"]
        assert out["rVals"] == {"ok": {
            "sheet": "明细", "source": "B2:B4", "range": "B2:B4", "what": "values",
            "changed": False, "note": "源区域里没有公式，不需要贴值。",
        }}
        assert out["st2"] == out["st0"]
        assert out["afterAll"] == out["afterVals"]
        assert out["st3"] == {"undos": 0, "redos": 1}
        assert out["afterUndo"] == out["before"]

    def test_reports_overwritten_cells(self, page):
        body = r'''
        const before = fml(sh,0,0,4,5);
        const res = await run("copy-range", { sheet: "明细", source: "A2:B2", target: "D2" });
        await sleep(200);
        const after = { res, d2: g(sh,"D2"), e2: g(sh,"E2"), a2: g(sh,"A2"), grid: fml(sh,0,0,4,5) };
        api.undo(); await sleep(200);
        const undo = { grid: fml(sh,0,0,4,5) };
        return { before, after, undo };
        '''
        out = page(body, rows=30, cols=12, cells=_pad_rows([
            ["h1", "h2", "h3", "h4", "h5"],
            ["a1", "b1", None, "old1", "old2"],
            ["a2", "b2", None, None, None],
        ]))
        assert out["after"]["res"] == {"ok": {
            "sheet": "明细", "source": "A2:B2", "range": "D2:E2", "what": "all",
            "cells": 2, "overwrittenCells": 2, "undoable": True,
        }}
        assert out["after"]["d2"]["v"] == "a1"
        assert out["after"]["e2"]["v"] == "b1"
        assert out["after"]["a2"]["v"] == "a1"
        assert out["undo"]["grid"] == out["before"]

    def test_empty_cells_in_source_clear_the_target(self, page):
        body = r'''
        const before = fml(sh,0,0,4,8);
        const res = await run("copy-range", { sheet: "明细", source: "D1:E2", target: "G1", what: "all" });
        await sleep(200);
        const after = { res, g1: g(sh,"G1"), h1: g(sh,"H1"), g2: g(sh,"G2"), h2: g(sh,"H2"), grid: fml(sh,0,0,4,8) };
        api.undo(); await sleep(200);
        const undo = { grid: fml(sh,0,0,4,8) };
        return { before, after, undo };
        '''
        r0 = [None] * 12
        r0[4] = "srcE"; r0[6] = "oldG1"; r0[7] = "oldH1"
        r1 = [None] * 12
        r1[3] = "srcD"; r1[6] = "oldG2"; r1[7] = "oldH2"
        out = page(body, rows=30, cols=12, cells=[r0, r1])
        assert out["after"]["res"] == {"ok": {
            "sheet": "明细", "source": "D1:E2", "range": "G1:H2", "what": "all",
            "cells": 2, "overwrittenCells": 4, "undoable": True,
        }}
        assert (out["after"]["g1"] or {}).get("v") is None
        assert out["after"]["h1"]["v"] == "srcE"
        assert out["after"]["g2"]["v"] == "srcD"
        assert (out["after"]["h2"] or {}).get("v") is None
        assert out["undo"]["grid"] == out["before"]

    def test_filter_hidden_rows_are_refused(self, page):
        # 源里有筛选隐藏行
        body_src = r'''
        const fout = await mkFilter(sh, "A1:B4", 0, ["h1", "a2", "a3"]);
        const before = { grid: fml(sh,0,0,4,4), st: S.undoProbe().status };
        const res = await run("copy-range", { sheet: "明细", source: "B2:B3", target: "F2", what: "all" });
        await sleep(100);
        const after = { grid: fml(sh,0,0,4,4), st: S.undoProbe().status, fout: sh.getFilter().getFilteredOutRows() };
        return { fout, before, res, after };
        '''
        s = page(body_src, rows=30, cols=12, cells=_pad_rows([
            ["h1", "h2"],
            ["a1", "b1"],
            ["a2", "b2"],
            ["a3", "b3"],
        ]))
        assert s["fout"] == [1]
        assert s["res"] == {"err": "区域 B2:B3 里有 1 行被筛选隐藏了（第 2 行），引擎会跳过它们。请先 task(filter-off) 取消筛选，或者把范围缩小到可见行。"}
        assert s["after"]["grid"] == s["before"]["grid"]
        assert s["after"]["st"] == s["before"]["st"]
        assert s["after"]["fout"] == [1]

        # 目标落点的行里有筛选隐藏行（源行可见）
        body_tgt = r'''
        const fout = await mkFilter(sh, "A1:B4", 0, ["h1", "a2", "a3"]);
        const before = { grid: fml(sh,0,0,4,8), st: S.undoProbe().status };
        const res = await run("copy-range", { sheet: "明细", source: "B3", target: "F2", what: "all" });
        await sleep(100);
        const after = { grid: fml(sh,0,0,4,8), st: S.undoProbe().status, fout: sh.getFilter().getFilteredOutRows() };
        return { fout, before, res, after };
        '''
        t = page(body_tgt, rows=30, cols=12, cells=_pad_rows([
            ["h1", "h2"],
            ["a1", "b1"],
            ["a2", "b2"],
            ["a3", "b3"],
        ]))
        assert t["fout"] == [1]
        assert t["res"] == {"err": "区域 F2 里有 1 行被筛选隐藏了（第 2 行），引擎会跳过它们。请先 task(filter-off) 取消筛选，或者把范围缩小到可见行。"}
        assert t["after"]["grid"] == t["before"]["grid"]
        assert t["after"]["st"] == t["before"]["st"]

    def test_owner_scenario(self, page):
        body = r'''
        const grid = (h, w) => fml(sh,0,0,h,w);
        const before = grid(4, 3);
        const r1 = await run("write-range", { sheet: "万元验收", range: "C1", values: [["amount_wan"]] });
        await sleep(150);
        const r2 = await run("formula-write", { sheet: "万元验收", range: "C2:C4", formula: "=B2/10000" });
        await sleep(250);
        const afterFormula = grid(4, 3);
        const r3 = await run("copy-range", { sheet: "万元验收", source: "C2:C4", target: "C2:C4", what: "values" });
        await sleep(250);
        const afterCopy = { c: [g(sh,"C2"), g(sh,"C3"), g(sh,"C4")], grid: grid(4, 3) };
        const r4 = await run("rows-cols", { sheet: "万元验收", action: "delete-cols", range: "B:B" });
        await sleep(300);
        const afterDelete = { grid: grid(4, 2), b2: g(sh,"B2"), b3: g(sh,"B3"), b4: g(sh,"B4") };
        api.undo(); await sleep(250);
        const undo1 = { grid: grid(4, 3), c: [g(sh,"C2"), g(sh,"C3"), g(sh,"C4")] };
        api.undo(); await sleep(250);
        const undo2 = { grid: grid(4, 3) };
        api.undo(); await sleep(250);
        const undo3 = { grid: grid(4, 3) };
        api.undo(); await sleep(250);
        const undo4 = { grid: grid(4, 3), st: S.undoProbe().status };
        return { before, r1, r2, afterFormula, r3, afterCopy, r4, afterDelete, undo1, undo2, undo3, undo4 };
        '''
        out = page(body, rows=30, cols=12, cells=OWNER_ROWS, sheet_name="万元验收", name="万元验收")
        assert out["before"] == [
            ['"item"', '"amount"', "∅"],
            ['"甲"', "12345", "∅"],
            ['"乙"', "250000", "∅"],
            ['"丙"', "8000", "∅"],
        ]
        assert "err" not in out["r1"], out["r1"]
        assert out["r1"]["ok"]["written"] == 1
        assert out["r1"]["ok"]["range"] == "C1:C1"
        assert out["r1"]["ok"]["sheet"] == "万元验收"
        assert out["r2"] == {"ok": {"written": 3, "formula": "=B2/10000", "range": "C2:C4"}}
        assert out["afterFormula"][0][2] == '"amount_wan"'
        assert out["afterFormula"][1][2] == "=B2/10000"
        assert out["afterFormula"][2][2] == "=B3/10000"
        assert out["afterFormula"][3][2] == "=B4/10000"
        assert out["r3"] == {"ok": {
            "sheet": "万元验收", "source": "C2:C4", "range": "C2:C4", "what": "values",
            "cells": 3, "formulasReplaced": 3, "undoable": True,
        }}
        assert out["afterCopy"]["c"] == [
            {"v": 1.2345, "f": None, "t": 2, "s": None},
            {"v": 25, "f": None, "t": 2, "s": None},
            {"v": 0.8, "f": None, "t": 2, "s": None},
        ]
        assert out["afterCopy"]["grid"] == [
            ['"item"', '"amount"', '"amount_wan"'],
            ['"甲"', "12345", "1.2345"],
            ['"乙"', "250000", "25"],
            ['"丙"', "8000", "0.8"],
        ]
        assert out["r4"] == {"ok": {"action": "delete-cols", "index": 1, "count": 1, "undoable": True}}
        assert out["afterDelete"]["grid"] == [
            ['"item"', '"amount_wan"'],
            ['"甲"', "1.2345"],
            ['"乙"', "25"],
            ['"丙"', "0.8"],
        ]
        assert not any("#REF!" in c for row in out["afterDelete"]["grid"] for c in row)
        assert all(out["afterDelete"][k]["t"] == 2 and out["afterDelete"][k]["f"] is None for k in ("b2", "b3", "b4"))
        # 撤销链四步可退；amount 列回来后 amount_wan 仍是纯数值、没有 #REF!
        assert out["undo1"]["grid"] == [
            ['"item"', '"amount"', '"amount_wan"'],
            ['"甲"', "12345", "1.2345"],
            ['"乙"', "250000", "25"],
            ['"丙"', "8000", "0.8"],
        ]
        assert out["undo1"]["c"] == out["afterCopy"]["c"]
        assert out["undo2"]["grid"] == [
            ['"item"', '"amount"', '"amount_wan"'],
            ['"甲"', "12345", "=B2/10000"],
            ['"乙"', "250000", "=B3/10000"],
            ['"丙"', "8000", "=B4/10000"],
        ]
        assert out["undo3"]["grid"] == [
            ['"item"', '"amount"', '"amount_wan"'],
            ['"甲"', "12345", "∅"],
            ['"乙"', "250000", "∅"],
            ['"丙"', "8000", "∅"],
        ]
        assert out["undo4"]["grid"] == out["before"]
        assert out["undo4"]["st"] == {"undos": 0, "redos": 4}


# ===========================================================================
# TestMoveRegion（10 条：4 形状 + 重叠 / 碰撞与覆盖 / 整行整列 / 跨表 / 合并 / 隐藏行）
# ===========================================================================

class TestMoveRegion:
    @pytest.mark.parametrize("shape,expected_range,expected_cells", [
        ("C2", "H2", 1),
        ("C2:C4", "H2:H4", 3),
        ("B2:D2", "H2:J2", 3),
        ("C2:D3", "H2:I3", 4),
    ])
    def test_cells_shapes(self, page, shape, expected_range, expected_cells):
        body = r'''
        const before = { grid: fml(sh,0,0,6,10), merges: merges(sh) };
        const res = await run("move-region", { sheet: "明细", source: P.shape, target: "H2" });
        await sleep(200);
        const after = { grid: fml(sh,0,0,6,10), sel: a1(sh), active: activeName(), merges: merges(sh), st: S.undoProbe().status };
        api.undo(); await sleep(200);
        const undone = { grid: fml(sh,0,0,6,10), merges: merges(sh) };
        return { before, res, after, undone };
        '''
        out = page(body, rows=30, cols=12, cells=COPY_GRID, params={"shape": shape})
        assert out["res"] == {"ok": {
            "sheet": "明细", "source": shape, "range": expected_range, "by": "cells",
            "movedCells": expected_cells, "undoable": True,
        }}
        src = _rect(shape)
        dst = _rect(expected_range)
        sr, sc = src["startRow"], src["startColumn"]
        dr, dc = dst["startRow"], dst["startColumn"]
        for i in range(6):
            for j in range(10):
                in_src = src["startRow"] <= i <= src["endRow"] and sc <= j <= src["endColumn"]
                in_dst = dr <= i <= dst["endRow"] and dc <= j <= dst["endColumn"]
                if in_dst:
                    expected = out["before"]["grid"][sr + (i - dr)][sc + (j - dc)]
                    assert out["after"]["grid"][i][j] == expected, (shape, i, j)
                elif in_src:
                    assert out["after"]["grid"][i][j] == "∅", (shape, i, j)
                else:
                    assert out["after"]["grid"][i][j] == out["before"]["grid"][i][j], (shape, i, j)
        assert out["after"]["sel"] == expected_range
        assert out["after"]["active"] == "明细"
        assert out["after"]["st"] == {"undos": 1, "redos": 0}
        assert out["after"]["merges"] == out["before"]["merges"]
        # R9：撤销后落点必须清空、源还原
        assert out["undone"]["grid"] == out["before"]["grid"]

    def test_cells_source_and_target_overlap_is_not_a_collision(self, page):
        body = r'''
        const before = fml(sh,0,2,5,1);
        const res = await run("move-region", { sheet: "明细", source: "C3:C4", target: "C2" });
        await sleep(200);
        const after = { res, colC: fml(sh,0,2,5,1), sel: a1(sh) };
        api.undo(); await sleep(200);
        const undo = { colC: fml(sh,0,2,5,1) };
        return { before, after, undo };
        '''
        rows = [[None, None, "note"], [None, None, None], [None, None, "n2"], [None, None, "n3"], [None, None, None]]
        out = page(body, rows=30, cols=12, cells=rows)
        assert out["before"] == [['"note"'], ["∅"], ['"n2"'], ['"n3"'], ["∅"]]
        assert out["after"]["res"] == {"ok": {
            "sheet": "明细", "source": "C3:C4", "range": "C2:C3", "by": "cells",
            "movedCells": 2, "undoable": True,
        }}
        assert out["after"]["colC"] == [['"note"'], ['"n2"'], ['"n3"'], ["∅"], ["∅"]]
        assert out["after"]["sel"] == "C2:C3"
        assert out["undo"]["colC"] == out["before"]

    def test_cells_collision_is_refused_unless_overwrite(self, page):
        body = r'''
        const before = fml(sh,0,0,4,6);
        const st0 = S.undoProbe().status;
        const refused = await run("move-region", { sheet: "明细", source: "C2:C3", target: "E2" });
        await sleep(100);
        const refusedStr = await run("move-region", { sheet: "明细", source: "C2:C3", target: "E2", overwrite: "true" });
        await sleep(100);
        const afterRefused = { grid: fml(sh,0,0,4,6), st: S.undoProbe().status };
        const ok = await run("move-region", { sheet: "明细", source: "C2:C3", target: "E2", overwrite: true });
        await sleep(200);
        const after = { ok, grid: fml(sh,0,0,4,6), e2: g(sh,"E2"), e3: g(sh,"E3"), c2: g(sh,"C2"), c3: g(sh,"C3"), sel: a1(sh) };
        api.undo(); await sleep(200);
        const undo = { grid: fml(sh,0,0,4,6) };
        return { before, st0, refused, refusedStr, afterRefused, after, undo };
        '''
        out = page(body, rows=30, cols=12, cells=COPY_GRID)
        collision_err = "目标位置上已有 2 个有内容的格子：E2=old1、E3=old2。确认要覆盖就加 overwrite: true，或者换个位置。"
        assert out["refused"] == {"err": collision_err}
        assert out["refusedStr"] == {"err": collision_err}
        assert out["afterRefused"]["grid"] == out["before"]
        assert out["afterRefused"]["st"] == out["st0"]
        assert out["after"]["ok"] == {"ok": {
            "sheet": "明细", "source": "C2:C3", "range": "E2:E3", "by": "cells",
            "movedCells": 2, "overwrittenTotal": 2, "overwritten": ["E2=old1", "E3=old2"], "undoable": True,
        }}
        assert out["after"]["e2"]["v"] == "n1"
        assert out["after"]["e3"]["v"] == "n2"
        assert (out["after"]["c2"] or {}).get("v") is None
        assert (out["after"]["c3"] or {}).get("v") is None
        assert out["after"]["sel"] == "E2:E3"
        assert out["undo"]["grid"] == out["before"]

    def test_rows_and_cols(self, page):
        # rows：2:3 → 6:6；最终位置 4:5；movedCells 6；同位置 / 紧邻后面不执行
        body_r = r'''
        const before = fml(sh,0,0,6,3);
        const res = await run("move-region", { sheet: "明细", source: "2:3", target: "6:6", by: "rows" });
        await sleep(200);
        const after = { res, colA: fml(sh,0,0,6,1), grid: fml(sh,0,0,6,3), active: activeName(), st: S.undoProbe().status };
        api.undo(); await sleep(200);
        const undo = { grid: fml(sh,0,0,6,3) };
        const same = await run("move-region", { sheet: "明细", source: "2:3", target: "2:2", by: "rows" });
        const afterSelf = await run("move-region", { sheet: "明细", source: "2:3", target: "4:4", by: "rows" });
        const badForm = await run("move-region", { sheet: "明细", source: "B2:C3", target: "6:6", by: "rows" });
        const inside = await run("move-region", { sheet: "明细", source: "2:4", target: "3:3", by: "rows" });
        return { before, res, after, undo, same, afterSelf, badForm, inside };
        '''
        rows_fixture = _pad_rows([
            ["h1", "h2", "h3"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
            ["a3", "b3", "c3"],
            ["a4", "b4", "c4"],
            ["a5", "b5", "c5"],
        ])
        r = page(body_r, rows=30, cols=6, cells=rows_fixture)
        assert r["res"] == {"ok": {
            "sheet": "明细", "source": "2:3", "range": "4:5", "by": "rows",
            "movedCells": 6, "undoable": True,
        }}
        assert _col(r["after"]["colA"]) == ['"h1"', '"a3"', '"a4"', '"a1"', '"a2"', '"a5"']
        assert r["after"]["grid"][1] == ['"a3"', '"b3"', '"c3"']
        assert r["after"]["grid"][2] == ['"a4"', '"b4"', '"c4"']
        assert r["after"]["grid"][3] == ['"a1"', '"b1"', '"c1"']
        assert r["after"]["grid"][4] == ['"a2"', '"b2"', '"c2"']
        assert r["after"]["active"] == "明细"
        assert r["after"]["st"] == {"undos": 1, "redos": 0}
        assert r["undo"]["grid"] == r["before"]
        assert r["same"] == {"ok": {
            "sheet": "明细", "source": "2:3", "range": "2:3", "by": "rows",
            "changed": False, "note": "source 和 target 是同一个位置，没有改动。",
        }}
        assert r["afterSelf"] == {"ok": {
            "sheet": "明细", "source": "2:3", "range": "2:3", "by": "rows",
            "changed": False, "note": "source 和 target 是同一个位置，没有改动。",
        }}
        assert r["badForm"] == {"err": "by=rows 时 source 和 target 要写整行或整列（如 3:5、C:C）。"}
        assert r["inside"] == {"err": "target 落在 source 自己的范围里（2:4）。移动整行整列时 target 的意思是「移到它前面」。"}

        # cols：B:B → A:A；最终位置 A:A；movedCells 4；列顺序 B、A、C；同位置不执行
        body_c = r'''
        const before = fml(sh,0,0,4,3);
        const res = await run("move-region", { sheet: "明细", source: "B:B", target: "A:A", by: "cols" });
        await sleep(200);
        const after = { res, grid: fml(sh,0,0,4,3), active: activeName(), st: S.undoProbe().status };
        api.undo(); await sleep(200);
        const undo = { grid: fml(sh,0,0,4,3) };
        const same = await run("move-region", { sheet: "明细", source: "B:B", target: "B:B", by: "cols" });
        return { before, res, after, undo, same };
        '''
        c = page(body_c, rows=30, cols=6, cells=_pad_rows([
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
            ["a3", "b3", "c3"],
            ["a4", "b4", "c4"],
        ]))
        assert c["res"] == {"ok": {
            "sheet": "明细", "source": "B:B", "range": "A:A", "by": "cols",
            "movedCells": 4, "undoable": True,
        }}
        assert c["after"]["grid"] == [
            ['"b1"', '"a1"', '"c1"'],
            ['"b2"', '"a2"', '"c2"'],
            ['"b3"', '"a3"', '"c3"'],
            ['"b4"', '"a4"', '"c4"'],
        ]
        assert c["after"]["active"] == "明细"
        assert c["after"]["st"] == {"undos": 1, "redos": 0}
        assert c["undo"]["grid"] == c["before"]
        assert c["same"] == {"ok": {
            "sheet": "明细", "source": "B:B", "range": "B:B", "by": "cols",
            "changed": False, "note": "source 和 target 是同一个位置，没有改动。",
        }}

    def test_cells_cross_sheet(self, page):
        body = r'''
        const sumSh = wb.getSheetByName("汇总");
        sh.getRange("F6").activate();
        await sleep(100);
        const before = { sel: a1(sh), det: fml(sh,1,1,3,2), sum: fml(sumSh,0,0,3,2) };
        const res = await run("move-region", { sheet: "明细", targetSheet: "汇总", source: "B2:C4", target: "A1" });
        await sleep(250);
        const after = { res, active: activeName(), sel: a1(sh), det: fml(sh,1,1,3,2), sum: fml(sumSh,0,0,3,2) };
        api.undo(); await sleep(200);
        const undo = { det: fml(sh,1,1,3,2), sum: fml(sumSh,0,0,3,2) };
        return { before, after, undo };
        '''
        out = page(body, rows=30, cols=12, cells=_pad_rows([
            ["hdr"],
            [None, "p1", "q1"],
            [None, "p2", "q2"],
            [None, "p3", "q3"],
        ]), extra_sheets=[{"name": "汇总", "cells": []}])
        assert out["before"]["sel"] == "F6"
        assert out["before"]["det"] == [['"p1"', '"q1"'], ['"p2"', '"q2"'], ['"p3"', '"q3"']]
        assert out["after"]["res"] == {"ok": {
            "sheet": "汇总", "source": "B2:C4", "range": "A1:B3", "by": "cells",
            "movedCells": 6, "sourceSheet": "明细", "undoable": True,
        }}
        assert out["after"]["active"] == "明细"
        assert out["after"]["sel"] == "F6"
        assert out["after"]["det"] == [["∅", "∅"], ["∅", "∅"], ["∅", "∅"]]
        assert out["after"]["sum"] == [['"p1"', '"q1"'], ['"p2"', '"q2"'], ['"p3"', '"q3"']]
        assert out["undo"]["det"] == out["before"]["det"]
        assert out["undo"]["sum"] == out["before"]["sum"]

    def test_cells_with_merged_cells(self, page):
        body = r'''
        const before = fml(sh,0,0,8,12);
        const m0 = merges(sh);
        const st0 = S.undoProbe().status;
        const refStraddle = await run("move-region", { sheet: "明细", source: "K2:K3", target: "A12" });
        const refTarget = await run("move-region", { sheet: "明细", source: "E2:F3", target: "H2" });
        await sleep(100);
        const afterRefuse = { m0, st: S.undoProbe().status, merges: merges(sh), grid: fml(sh,0,0,8,12) };
        const ok = await run("move-region", { sheet: "明细", source: "B2:C3", target: "A6" });
        await sleep(200);
        const after = { ok, merges: merges(sh), block: fml(sh,5,0,2,2), srcBlock: fml(sh,1,1,2,2) };
        api.undo(); await sleep(200);
        const undo = { merges: merges(sh), grid: fml(sh,0,0,8,12) };
        return { before, st0, refStraddle, refTarget, afterRefuse, after, undo };
        '''
        r0 = [None] * 12
        r1 = [None] * 12
        r1[1] = "s1"; r1[4] = "e1"; r1[5] = "f1"; r1[7] = "h1"; r1[10] = "k1"
        r2 = [None] * 12
        r2[1] = "s2"; r2[4] = "e2"; r2[5] = "f2"; r2[7] = "h3"; r2[8] = "i3"; r2[10] = "k3"
        out = page(body, rows=30, cols=12, cells=[r0, r1, r2], merges=("B2:C2", "H2:I2", "K2:L2"))
        assert out["refStraddle"] == {"err": "区域 K2:K3 把合并单元格 K2:L2 切开了。请把区域改成正好包住整个合并单元格，或者先 task(unmerge)。"}
        assert out["refTarget"] == {"err": "目标位置 H2:I3 里有合并单元格：H2:I2。请先 task(unmerge)，或者换个位置。"}
        assert out["afterRefuse"]["merges"] == out["afterRefuse"]["m0"]
        assert out["afterRefuse"]["grid"] == out["before"]
        assert out["afterRefuse"]["st"] == out["st0"]
        assert out["after"]["ok"] == {"ok": {
            "sheet": "明细", "source": "B2:C3", "range": "A6:B7", "by": "cells",
            "movedCells": 2, "mergesMoved": 1, "undoable": True,
        }}
        assert set(out["after"]["merges"]) == {"1,7:1,8", "1,10:1,11", "5,0:5,1"}
        assert out["after"]["block"] == [['"s1"', "∅"], ['"s2"', "∅"]]
        assert out["after"]["srcBlock"] == [["∅", "∅"], ["∅", "∅"]]
        assert set(out["undo"]["merges"]) == {"1,1:1,2", "1,7:1,8", "1,10:1,11"}
        assert out["undo"]["grid"] == out["before"]

    def test_filter_hidden_rows_move_along(self, page):
        body = r'''
        const fout = await mkFilter(sh, "A1:C5", 0, ["h1", "a1", "a3", "a4"]);
        const st0 = S.undoProbe().status;
        const before = { grid: fml(sh,0,0,5,8) };
        const res = await run("move-region", { sheet: "明细", source: "A2:C3", target: "F2" });
        await sleep(250);
        const after = {
          res, grid: fml(sh,0,0,5,8), block: fml(sh,1,5,2,3), srcBlock: fml(sh,1,0,2,3),
          filtered: sh.getFilter().getFilteredOutRows(), active: activeName(), st: S.undoProbe().status,
        };
        api.undo(); await sleep(200);
        const undo = { grid: fml(sh,0,0,5,8) };
        return { fout, st0, before, after, undo };
        '''
        out = page(body, rows=30, cols=8, cells=_pad_rows([
            ["h1", "h2", "h3"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
            ["a3", "b3", "c3"],
            ["a4", "b4", "c4"],
        ], cols=8))
        assert out["fout"] == [2]
        assert out["after"]["res"] == {"ok": {
            "sheet": "明细", "source": "A2:C3", "range": "F2:H3", "by": "cells",
            "movedCells": 6, "hiddenRows": 1, "undoable": True,
        }}
        assert out["after"]["block"] == [['"a1"', '"b1"', '"c1"'], ['"a2"', '"b2"', '"c2"']]
        assert out["after"]["srcBlock"] == [["∅", "∅", "∅"], ["∅", "∅", "∅"]]
        assert out["after"]["filtered"] == [2]
        assert out["after"]["active"] == "明细"
        assert out["after"]["st"] == {"undos": out["st0"]["undos"] + 1, "redos": 0}
        assert out["undo"]["grid"] == out["before"]["grid"]


# ===========================================================================
# TestShiftRange（13 条：8 形状×op + 长表 / 删除回执与引用 / 合并 / 整列与跨表 / 空口袋）
# ===========================================================================

SHIFT_GRID = [
    ["h1", "h2", "h3", "h4", "h5"],
    ["a1", "b1", "c1", "d1", "e1"],
    ["a2", "b2", "c2", "d2", "e2"],
    ["a3", "b3", "c3", "d3", "e3"],
    ["a4", "b4", "c4", "d4", "e4"],
]


def _col_letter(n):
    s = ""
    n += 1
    while n > 0:
        s = chr(65 + (n - 1) % 26) + s
        n = (n - 1) // 26
    return s


def _shift_expected_grid(before, shape, op, direction):
    r = _rect(shape)
    r1, c1, r2, c2 = r["startRow"], r["startColumn"], r["endRow"], r["endColumn"]
    h = r2 - r1 + 1
    w = c2 - c1 + 1
    rows, cols = len(before), len(before[0])
    out = [row[:] for row in before]
    if op == "insert" and direction == "down":
        for c in range(c1, c2 + 1):
            old = [before[i][c] for i in range(rows)]
            for i in range(r1, rows):
                out[i][c] = "∅" if i < r1 + h else old[i - h]
    elif op == "insert" and direction == "right":
        for i in range(r1, r2 + 1):
            old = before[i]
            for c in range(c1, cols):
                out[i][c] = "∅" if c < c1 + w else old[c - w]
    elif op == "delete" and direction == "up":
        for c in range(c1, c2 + 1):
            old = [before[i][c] for i in range(rows)]
            for i in range(r1, rows):
                out[i][c] = old[i + h] if i + h < rows else "∅"
    elif op == "delete" and direction == "left":
        for i in range(r1, r2 + 1):
            old = before[i]
            for c in range(c1, cols):
                out[i][c] = old[c + w] if c + w < cols else "∅"
    return out


class TestShiftRange:
    @pytest.mark.parametrize("op", ["insert", "delete"])
    @pytest.mark.parametrize("shape", ["B3", "B2:B3", "B2:C2", "B2:C3"])
    def test_shapes(self, page, shape, op):
        body = r'''
        const before = { grid: fml(sh,0,0,7,8), rows: sh.getMaxRows(), cols: sh.getMaxColumns(), active: activeName() };
        const res = await run("shift-range", { sheet: "明细", range: P.shape, op: P.op });
        await sleep(200);
        const after = {
          grid: fml(sh,0,0,7,8), rows: sh.getMaxRows(), cols: sh.getMaxColumns(),
          active: activeName(), st: S.undoProbe().status,
        };
        api.undo(); await sleep(200);
        const undo = { grid: fml(sh,0,0,7,8), rows: sh.getMaxRows(), cols: sh.getMaxColumns() };
        return { before, res, after, undo };
        '''
        out = page(body, rows=30, cols=8, cells=SHIFT_GRID, params={"shape": shape, "op": op})
        direction = "down" if op == "insert" else "up"
        rect = _rect(shape)
        r1, c1, r2, c2 = rect["startRow"], rect["startColumn"], rect["endRow"], rect["endColumn"]
        h = r2 - r1 + 1
        used_r2, used_c2 = 4, 4
        if op == "insert":
            # 带 = range 末行+1 .. 已用末行（同列）
            shifted = sum(1 for i in range(r2 + 1, used_r2 + 1) for j in range(c1, c2 + 1) if SHIFT_GRID[i][j] not in (None, ""))
            expected_res = {"ok": {
                "sheet": "明细", "range": shape, "op": "insert", "direction": direction,
                "shiftedCells": shifted, "rowsAdded": h, "undoable": True,
            }}
            expected_rows_after = 30 + h
        else:
            discarded = [f"{_col_letter(j)}{i+1}={SHIFT_GRID[i][j]}"
                         for i in range(r1, r2 + 1) for j in range(c1, c2 + 1)
                         if SHIFT_GRID[i][j] not in (None, "")]
            shifted = sum(1 for i in range(r2 + 1, used_r2 + 1) for j in range(c1, c2 + 1) if SHIFT_GRID[i][j] not in (None, ""))
            expected_res = {"ok": {
                "sheet": "明细", "range": shape, "op": "delete", "direction": direction,
                "discardedTotal": len(discarded), "discarded": discarded,
                "shiftedCells": shifted, "undoable": True,
            }}
            expected_rows_after = 30
        assert out["res"] == expected_res
        assert out["after"]["grid"] == _shift_expected_grid(out["before"]["grid"], shape, op, direction)
        assert out["after"]["rows"] == expected_rows_after
        assert out["after"]["cols"] == 8
        assert out["after"]["active"] == "明细"
        assert out["after"]["st"] == {"undos": 1, "redos": 0}
        assert out["undo"]["grid"] == out["before"]["grid"]
        assert out["undo"]["rows"] == 30
        assert out["undo"]["cols"] == 8

    def test_insert_grows_the_sheet_when_needed(self, page):
        body = r'''
        const before = { rows: sh.getMaxRows(), colB: fml(sh,0,1,5,1) };
        const res = await run("shift-range", { sheet: "明细", range: "B2:B3", op: "insert" });
        await sleep(200);
        const after = { res, rows: sh.getMaxRows(), colB: fml(sh,0,1,7,1) };
        api.undo(); await sleep(200);
        const undo = { rows: sh.getMaxRows(), colB: fml(sh,0,1,5,1) };
        return { before, after, undo };
        '''
        out = page(body, rows=5, cols=4, cells=[row[:4] for row in SHIFT_GRID[:5]])
        assert out["before"]["rows"] == 5
        assert out["after"]["res"] == {"ok": {
            "sheet": "明细", "range": "B2:B3", "op": "insert", "direction": "down",
            "shiftedCells": 2, "rowsAdded": 2, "undoable": True,
        }}
        assert out["after"]["rows"] == 7
        assert _col(out["after"]["colB"])[:7] == ['"h2"', "∅", "∅", '"b1"', '"b2"', '"b3"', '"b4"']
        assert out["undo"]["rows"] == 5
        assert out["undo"]["colB"] == out["before"]["colB"]

    def test_delete_reports_discarded_and_broken_references(self, page):
        body = r'''
        const before = { grid: fml(sh,0,0,6,4) };
        const res = await run("shift-range", { sheet: "明细", range: "B2:B3", op: "delete" });
        await sleep(250);
        const after = { res, grid: fml(sh,0,0,6,4), b2: g(sh,"B2"), b3: g(sh,"B3"), d2: gm(sh,"D2"), st: S.undoProbe().status };
        api.undo(); await sleep(250);
        const undo = { grid: fml(sh,0,0,6,4), d2: gm(sh,"D2"), b5: gm(sh,"B5") };
        return { before, res, after, undo };
        '''
        cells = _pad_rows([
            [None, "h2", None, "h4"],
            ["a2", "b1", None, "=B2*10"],
            [None, "b2"],
            [None, "b3"],
            [None, "=B4*10"],
        ], cols=4)
        out = page(body, rows=30, cols=8, cells=cells)
        assert out["res"] == {"ok": {
            "sheet": "明细", "range": "B2:B3", "op": "delete", "direction": "up",
            "discardedTotal": 2, "discarded": ["B2=b1", "B3=b2"], "shiftedCells": 2,
            "refErrors": 1, "refErrorCells": ["明细!D2"], "undoable": True,
        }}
        assert out["after"]["d2"] == "=#REF!*10"
        assert out["after"]["grid"][2][1] == "=B2*10"
        assert out["after"]["b2"]["v"] == "b3"
        assert out["after"]["st"] == {"undos": 1, "redos": 0}
        assert out["undo"]["grid"] == out["before"]["grid"]
        assert out["undo"]["d2"] == "=B2*10"
        assert out["undo"]["b5"] == "=B4*10"

    def test_merged_cells(self, page):
        body = r'''
        sh.getRange("B3:C4").merge();
        await sleep(150);
        const m0 = merges(sh);
        const st0 = S.undoProbe().status;
        const ok = await run("shift-range", { sheet: "明细", range: "B2:C2", op: "insert" });
        await sleep(200);
        const after = { ok, merges: merges(sh), st: S.undoProbe().status };
        api.undo(); await sleep(200);
        const undo = { merges: merges(sh) };
        const beforeRefuse = { merges: merges(sh), grid: fml(sh,0,0,6,4), st: S.undoProbe().status };
        const straddle = await run("shift-range", { sheet: "明细", range: "B2", op: "insert" });
        const delInside = await run("shift-range", { sheet: "明细", range: "B3:C4", op: "delete" });
        const delCut = await run("shift-range", { sheet: "明细", range: "B3:B4", op: "delete" });
        await sleep(100);
        const afterRefuse = { merges: merges(sh), grid: fml(sh,0,0,6,4), st: S.undoProbe().status };
        return { m0, st0, ok, after, undo, beforeRefuse, straddle, delInside, delCut, afterRefuse };
        '''
        cells = _pad_rows([
            ["h1", "h2", "h3"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
            ["a3", "b3", "c3"],
            ["a4", "b4", "c4"],
        ], cols=4)
        out = page(body, rows=20, cols=8, cells=cells)
        assert out["m0"] == ["2,1:3,2"]
        assert out["ok"] == {"ok": {
            "sheet": "明细", "range": "B2:C2", "op": "insert", "direction": "down",
            "shiftedCells": 3, "rowsAdded": 1, "mergesMoved": 1, "undoable": True,
        }}
        assert out["after"]["merges"] == ["3,1:4,2"]
        assert out["after"]["st"] == {"undos": out["st0"]["undos"] + 1, "redos": 0}
        assert out["undo"]["merges"] == ["2,1:3,2"]
        assert out["straddle"] == {"err": "区域 B2 把合并单元格 B3:C4 切开了。请把区域改成正好包住整个合并单元格，或者先 task(unmerge)。"}
        assert out["delInside"] == {"err": "要删除的范围 B3:C4 里有合并单元格：B3:C4，删除后合并会错位。请先 task(unmerge)。"}
        assert out["delCut"] == {"err": "要删除的范围 B3:B4 里有合并单元格：B3:C4，删除后合并会错位。请先 task(unmerge)。"}
        assert out["afterRefuse"]["merges"] == out["beforeRefuse"]["merges"]
        assert out["afterRefuse"]["grid"] == out["beforeRefuse"]["grid"]
        assert out["afterRefuse"]["st"] == out["beforeRefuse"]["st"]

    def test_forms_directions_and_other_sheet(self, page):
        body = r'''
        const old = wb.getSheetByName("旧表");
        const beforeOld = fml(old,0,0,4,2);
        const st0 = S.undoProbe().status;
        const useRows = await run("shift-range", { sheet: "旧表", range: "A:A", op: "insert" });
        const badDir1 = await run("shift-range", { sheet: "旧表", range: "A1:A2", op: "insert", direction: "up" });
        const badDir2 = await run("shift-range", { sheet: "旧表", range: "A1:A2", op: "delete", direction: "down" });
        const delOld = await run("shift-range", { sheet: "旧表", range: "A1:A2", op: "delete" });
        await sleep(200);
        const afterOld = { res: delOld, active: activeName(), ui: uiActive("明细", "旧表"), old: fml(old,0,0,4,2), st: S.undoProbe().status };
        api.undo(); await sleep(200);
        const undoOld = { old: fml(old,0,0,4,2), active: activeName(), ui: uiActive("明细", "旧表") };
        // 主表上测 right / left 方向
        const insRight = await run("shift-range", { sheet: "明细", range: "B3", op: "insert", direction: "right" });
        await sleep(200);
        const afterRight = { res: insRight, active: activeName(), ui: uiActive("明细", "旧表"), grid: fml(sh,0,0,6,8), cols: sh.getMaxColumns() };
        api.undo(); await sleep(200);
        const delLeft = await run("shift-range", { sheet: "明细", range: "B3", op: "delete", direction: "left" });
        await sleep(200);
        const afterLeft = { res: delLeft, active: activeName(), ui: uiActive("明细", "旧表"), grid: fml(sh,0,0,6,8) };
        api.undo(); await sleep(200);
        return { beforeOld, st0, useRows, badDir1, badDir2, afterOld, undoOld, afterRight, afterLeft, undoGrid: fml(sh,0,0,6,8) };
        '''
        out = page(body, rows=30, cols=8, cells=SHIFT_GRID, extra_sheets=[
            {"name": "旧表", "cells": [["x", "k1"], ["y", "k2"], ["z1", "k3"], ["z2", "k4"]]},
        ])
        assert out["useRows"] == {"err": "shift-range 只接受普通区域（如 B3:C4）。整行整列的插入删除请用 task(rows-cols)。"}
        assert out["badDir1"] == {"err": "op=insert 时 direction 只能是 down、right。"}
        assert out["badDir2"] == {"err": "op=delete 时 direction 只能是 up、left。"}
        assert out["afterOld"]["res"] == {"ok": {
            "sheet": "旧表", "range": "A1:A2", "op": "delete", "direction": "up",
            "discardedTotal": 2, "discarded": ["A1=x", "A2=y"], "shiftedCells": 2, "undoable": True,
        }}
        assert out["afterOld"]["old"] == [['"z1"', '"k1"'], ['"z2"', '"k2"'], ["∅", '"k3"'], ["∅", '"k4"']]
        assert out["afterOld"]["active"] == "明细"
        assert out["afterOld"]["ui"] == "明细"
        assert out["afterOld"]["st"] == {"undos": out["st0"]["undos"] + 1, "redos": 0}
        assert out["undoOld"]["old"] == out["beforeOld"]
        assert out["undoOld"]["active"] == "明细"
        assert out["undoOld"]["ui"] == "明细"
        # right：B3 行右移，右侧 c2,d2,e2 三个格子被推；表宽 +1
        assert out["afterRight"]["res"] == {"ok": {
            "sheet": "明细", "range": "B3", "op": "insert", "direction": "right",
            "shiftedCells": 3, "colsAdded": 1, "undoable": True,
        }}
        assert out["afterRight"]["cols"] == 9
        assert out["afterRight"]["grid"][2][:6] == ['"a2"', "∅", '"b2"', '"c2"', '"d2"', '"e2"']
        assert out["afterRight"]["active"] == "明细"
        assert out["afterRight"]["ui"] == "明细"
        # left：删除 B3，右侧 c2,d2,e2 左补
        assert out["afterLeft"]["res"] == {"ok": {
            "sheet": "明细", "range": "B3", "op": "delete", "direction": "left",
            "discardedTotal": 1, "discarded": ["B3=b2"], "shiftedCells": 3, "undoable": True,
        }}
        assert out["afterLeft"]["grid"][2][:5] == ['"a2"', '"c2"', '"d2"', '"e2"', "∅"]
        assert out["afterLeft"]["active"] == "明细"
        assert out["afterLeft"]["ui"] == "明细"
        assert out["undoGrid"][0] == ['"h1"', '"h2"', '"h3"', '"h4"', '"h5"', "∅", "∅", "∅"]

    def test_delete_on_an_empty_pocket_does_nothing(self, page):
        body = r'''
        const before = fml(sh,0,0,5,5);
        const st0 = S.undoProbe().status;
        const res = await run("shift-range", { sheet: "明细", range: "C3:C4", op: "delete" });
        await sleep(100);
        const after = fml(sh,0,0,5,5);
        const st1 = S.undoProbe().status;
        return { before, st0, res, after, st1 };
        '''
        out = page(body, rows=30, cols=8, cells=_pad_rows([["a", "b"]], cols=5))
        assert out["res"] == {"ok": {
            "sheet": "明细", "range": "C3:C4", "op": "delete", "direction": "up",
            "changed": False, "note": "要删除的范围外面没有会被挤出去或有内容的格子，没有改动。",
        }}
        assert out["after"] == out["before"]
        assert out["st1"] == out["st0"]


# ===========================================================================
# TestAutofillRange（6 条：四方向 / applyType / 坏目标 / 合并 / 覆盖披露 / 隐藏行）
# ===========================================================================

class TestAutofillRange:
    def test_four_directions(self, page):
        body = r'''
        const out = {};
        out.down = await run("autofill-range", { sheet: "明细", source: "B2:B3", target: "B2:B6" });
        await sleep(200);
        out.downVals = fml(sh,1,1,5,1);
        out.right = await run("autofill-range", { sheet: "明细", source: "B8:C8", target: "B8:F8" });
        await sleep(200);
        out.rightVals = fml(sh,7,1,1,5);
        out.up = await run("autofill-range", { sheet: "明细", source: "B12:B13", target: "B10:B13" });
        await sleep(200);
        out.upVals = fml(sh,9,1,4,1);
        out.left = await run("autofill-range", { sheet: "明细", source: "E15:F15", target: "B15:F15" });
        await sleep(200);
        out.leftVals = fml(sh,14,1,1,5);
        out.active = activeName();
        return out;
        '''
        cells = [[None] * 12 for _ in range(16)]
        cells[1][1] = 1; cells[2][1] = 2
        cells[7][1] = 1; cells[7][2] = 2
        cells[11][1] = 1; cells[12][1] = 2
        cells[14][4] = 1; cells[14][5] = 2
        out = page(body, rows=30, cols=12, cells=cells)
        assert out["down"] == {"ok": {
            "sheet": "明细", "source": "B2:B3", "range": "B2:B6", "applyType": "series",
            "filledCells": 3, "undoable": True,
        }}
        assert out["downVals"] == [["1"], ["2"], ["3"], ["4"], ["5"]]
        assert out["right"] == {"ok": {
            "sheet": "明细", "source": "B8:C8", "range": "B8:F8", "applyType": "series",
            "filledCells": 3, "undoable": True,
        }}
        assert out["rightVals"] == [["1", "2", "3", "4", "5"]]
        assert out["up"] == {"ok": {
            "sheet": "明细", "source": "B12:B13", "range": "B10:B13", "applyType": "series",
            "filledCells": 2, "undoable": True,
        }}
        assert out["upVals"] == [["-1"], ["0"], ["1"], ["2"]]
        assert out["left"] == {"ok": {
            "sheet": "明细", "source": "E15:F15", "range": "B15:F15", "applyType": "series",
            "filledCells": 3, "undoable": True,
        }}
        assert out["leftVals"] == [["-2", "-1", "0", "1", "2"]]
        assert out["active"] == "明细"

    def test_apply_types(self, page):
        body = r'''
        const snapState = () => ({ cells: fml(sh,0,0,6,4), bold: boldGrid(sh,0,0,6,4) });
        const initial = snapState();
        const out = {};
        out.copy = await run("autofill-range", { sheet: "明细", source: "B2:B3", target: "B2:B6", applyType: "copy" });
        await sleep(200);
        out.copyVals = fml(sh,1,1,5,1);
        api.undo(); await sleep(200);
        out.afterCopyUndo = snapState();
        out.formats = await run("autofill-range", { sheet: "明细", source: "B2:B3", target: "B2:B6", applyType: "formats" });
        await sleep(200);
        out.formatsVals = fml(sh,1,1,5,1);
        out.formatsBold = [bold(sh,"B2"), bold(sh,"B4"), bold(sh,"B5"), bold(sh,"B6")];
        api.undo(); await sleep(200);
        out.afterFormatsUndo = snapState();
        out.values = await run("autofill-range", { sheet: "明细", source: "B2:B3", target: "B2:B6", applyType: "values" });
        await sleep(200);
        out.valuesVals = fml(sh,1,1,5,1);
        out.valuesBold = [bold(sh,"B2"), bold(sh,"B4"), bold(sh,"B5"), bold(sh,"B6")];
        api.undo(); await sleep(200);
        out.final = snapState();
        return { initial, out };
        '''
        out = page(body, rows=30, cols=12, cells=[
            [None, None, None, None],
            [None, {"v": 1, "t": 2, "s": "h"}, None, None],
            [None, {"v": 2, "t": 2, "s": "h"}, None, None],
        ], styles={"h": {"bl": 1}})
        o = out["out"]
        assert o["copy"] == {"ok": {
            "sheet": "明细", "source": "B2:B3", "range": "B2:B6", "applyType": "copy",
            "filledCells": 3, "undoable": True,
        }}
        assert o["copyVals"] == [["1"], ["2"], ["1"], ["2"], ["1"]]
        assert o["afterCopyUndo"] == out["initial"]
        assert o["formats"] == {"ok": {
            "sheet": "明细", "source": "B2:B3", "range": "B2:B6", "applyType": "formats",
            "filledCells": 3, "undoable": True,
        }}
        assert o["formatsVals"] == [["1"], ["2"], ["null"], ["null"], ["null"]]
        assert o["formatsBold"] == [True, True, True, True]
        assert o["afterFormatsUndo"] == out["initial"]
        assert o["values"] == {"ok": {
            "sheet": "明细", "source": "B2:B3", "range": "B2:B6", "applyType": "values",
            "filledCells": 3, "undoable": True,
        }}
        assert o["valuesVals"] == [["1"], ["2"], ["3"], ["4"], ["5"]]
        assert o["valuesBold"] == [True, False, False, False]
        assert o["final"] == out["initial"]

    def test_bad_targets_are_refused(self, page):
        body = r'''
        const before = fml(sh,0,0,6,6);
        const st0 = S.undoProbe().status;
        const disjoint = await run("autofill-range", { sheet: "明细", source: "B2:B3", target: "D5:D6" });
        const diag = await run("autofill-range", { sheet: "明细", source: "B2:B3", target: "B2:C4" });
        const inside = await run("autofill-range", { sheet: "明细", source: "B2:B5", target: "B3:B4" });
        const typo = await run("autofill-range", { sheet: "明细", source: "B2:B3", target: "B2:B5", applyType: "seriesX" });
        const same = await run("autofill-range", { sheet: "明细", source: "B2:B3", target: "B2:B3" });
        await sleep(150);
        const after = { grid: fml(sh,0,0,6,6), st: S.undoProbe().status, active: activeName() };
        return { before, st0, disjoint, diag, inside, typo, same, after };
        '''
        cells = [[None] * 6 for _ in range(6)]
        cells[1][1] = 1; cells[2][1] = 2; cells[3][1] = 3; cells[4][1] = 4
        out = page(body, rows=30, cols=12, cells=cells)
        assert out["disjoint"] == {"err": "target 必须包含 source，并且只朝一个方向延伸（向下 / 向上 / 向右 / 向左）。现在是 source=B2:B3、target=D5:D6。"}
        assert out["diag"] == {"err": "target 必须包含 source，并且只朝一个方向延伸（向下 / 向上 / 向右 / 向左）。现在是 source=B2:B3、target=B2:C4。"}
        assert out["inside"] == {"err": "target 必须包含 source，并且只朝一个方向延伸（向下 / 向上 / 向右 / 向左）。现在是 source=B2:B5、target=B3:B4。"}
        assert out["typo"] == {"err": "applyType 只能是 series / copy / formats / values。"}
        assert out["same"] == {"ok": {
            "sheet": "明细", "source": "B2:B3", "range": "B2:B3", "applyType": "series",
            "changed": False, "note": "source 和 target 是同一个位置，没有改动。",
        }}
        assert out["after"]["grid"] == out["before"]
        assert out["after"]["st"] == out["st0"]
        assert out["after"]["active"] == "明细"

    def test_merged_cells(self, page):
        body = r'''
        sh.getRange("B2:B3").merge();
        sh.getRange("E4:E5").merge();
        await sleep(200);
        const before = { grid: fml(sh,0,0,8,6), merges: merges(sh), st: S.undoProbe().status };
        const refTarget = await run("autofill-range", { sheet: "明细", source: "E2:E3", target: "E2:E5" });
        await sleep(100);
        const afterRefuse = { grid: fml(sh,0,0,8,6), merges: merges(sh), st: S.undoProbe().status };
        const ok = await run("autofill-range", { sheet: "明细", source: "B2:B3", target: "B2:B7" });
        await sleep(200);
        const after = { ok, merges: merges(sh), colB: fml(sh,0,1,8,1) };
        api.undo(); await sleep(200);
        const undo = { merges: merges(sh), colB: fml(sh,0,1,5,1) };
        return { before, refTarget, afterRefuse, after, undo };
        '''
        cells = [[None] * 6 for _ in range(8)]
        cells[1][1] = "m1"
        cells[1][4] = "e1"
        cells[2][4] = "e2"
        out = page(body, rows=30, cols=12, cells=cells)
        assert out["refTarget"] == {"err": "要填充的范围 E2:E5 里有合并单元格：E4:E5，填充会把它们盖掉。请先 task(unmerge)，或者缩小 target。"}
        assert out["afterRefuse"]["grid"] == out["before"]["grid"]
        assert out["afterRefuse"]["merges"] == out["before"]["merges"]
        assert out["afterRefuse"]["st"] == out["before"]["st"]
        assert out["after"]["ok"] == {"ok": {
            "sheet": "明细", "source": "B2:B3", "range": "B2:B7", "applyType": "series",
            "filledCells": 2, "mergesSet": 2, "undoable": True,
        }}
        assert set(out["after"]["merges"]) == {"1,1:2,1", "3,1:4,1", "5,1:6,1", "3,4:4,4"}
        assert out["after"]["colB"][:7] == [["∅"], ['"m1"'], ["∅"], ['"m2"'], ["∅"], ['"m3"'], ["∅"]]
        assert set(out["undo"]["merges"]) == {"1,1:2,1", "3,4:4,4"}
        assert out["undo"]["colB"] == [[row[1]] for row in out["before"]["grid"][:5]]

    def test_reports_overwritten_cells(self, page):
        body = r'''
        const before = fml(sh,0,1,5,1);
        const res = await run("autofill-range", { sheet: "明细", source: "B2:B3", target: "B2:B5" });
        await sleep(200);
        const after = { res, colB: fml(sh,0,1,5,1) };
        api.undo(); await sleep(200);
        const undo = { colB: fml(sh,0,1,5,1) };
        return { before, after, undo };
        '''
        out = page(body, rows=30, cols=12, cells=[[None], [None, 1], [None, 2], [None], [None, 99]])
        assert out["before"] == [["∅"], ["1"], ["2"], ["∅"], ["99"]]
        assert out["after"]["res"] == {"ok": {
            "sheet": "明细", "source": "B2:B3", "range": "B2:B5", "applyType": "series",
            "filledCells": 2, "overwrittenCells": 1, "undoable": True,
        }}
        assert out["after"]["colB"] == [["∅"], ["1"], ["2"], ["3"], ["4"]]
        assert out["undo"]["colB"] == out["before"]

    def test_filter_hidden_rows_are_refused(self, page):
        body = r'''
        const fout = await mkFilter(sh, "A1:B5", 0, ["h", "r3", "r5"]);
        const before = { grid: fml(sh,0,0,5,2), st: S.undoProbe().status };
        const res = await run("autofill-range", { sheet: "明细", source: "B2:B3", target: "B2:B5" });
        await sleep(100);
        const after = { grid: fml(sh,0,0,5,2), st: S.undoProbe().status, fout: sh.getFilter().getFilteredOutRows() };
        return { fout, before, res, after };
        '''
        out = page(body, rows=30, cols=12, cells=_pad_rows([
            ["h", "x"],
            ["r2", 1],
            ["r3", 2],
            ["r4", 3],
            ["r5", 4],
        ], cols=6))
        assert out["fout"] == [1, 3]
        assert out["res"] == {"err": "区域 B2:B5 里有 2 行被筛选隐藏了（第 2、4 行），引擎会跳过它们。请先 task(filter-off) 取消筛选，或者把范围缩小到可见行。"}
        assert out["after"]["grid"] == out["before"]["grid"]
        assert out["after"]["st"] == out["before"]["st"]
        assert out["after"]["fout"] == [1, 3]


# ===========================================================================
# TestGroupsFollowMove（Y1，docs/verify-20261215-batch-ops.md）—
# move-region by=rows/cols 之后大纲分组跟着数据走（折叠/展开都对得上行）
# ===========================================================================

VIS_ROWS12 = r'''
const visRows = () => { const rd = sh._worksheet.getRowManager().getRowData() || {}; return [...Array(12)].map((_, i) => (rd[i] && rd[i].hd ? 0 : 1)).join(''); };
'''
VIS_COLS6 = r'''
const visCols = () => { const cd = sh._worksheet.getColumnManager().getColumnData() || {}; return [...Array(6)].map((_, i) => (cd[i] && cd[i].hd ? 0 : 1)).join(''); };
'''


class TestGroupsFollowMove:
    def test_rows_collapsed_then_move_then_expand(self, page):
        """报告 Y1 复现：分组 [4,8) 折叠后把第 2 行移到第 10 行前，展开必须一行都不藏死。"""
        body = VIS_ROWS12 + r'''
        sh.getRange("A1:A12").setValues(Array.from({ length: 12 }, (_, i) => [i + 1]));
        await sleep(150);
        const grp = await run("group", { action: "create", kind: "row", start: 4, count: 4 });  // 第 5-8 行（0 基 [4,8)）
        const t1 = await run("group", { action: "toggle", id: grp.ok.id });                     // 折叠
        await sleep(250);
        const before = { grp: grp.ok, vis: visRows() };
        const m = await run("move-region", { by: "rows", source: "2:2", target: "10:10" });
        await sleep(300);
        const after = { m: m.ok, vals: fml(sh, 0, 0, 12, 1).map(r => r[0]), vis: visRows() };
        const t2 = await run("group", { action: "toggle", id: grp.ok.id });                     // 展开
        await sleep(300);
        const expanded = { vis: visRows() };
        const t3 = await run("group", { action: "toggle", id: grp.ok.id });                     // 再折叠
        await sleep(300);
        const recollapsed = { vis: visRows() };
        return { before, after, expanded, recollapsed };
        '''
        out = page(body, rows=30, cols=8, cells=[["h"]])
        assert out["before"]["grp"]["start"] == 4 and out["before"]["grp"]["count"] == 4
        assert out["before"]["vis"] == "111100001111"  # 折叠藏 0 基 4-7（数据 5 6 7 8）
        # 第 2 行移到第 10 行前：数据 3..9 上移一格，2 落到 0 基 8；隐藏标记跟着行走 → 0 基 3-6
        assert out["after"]["vals"] == ["1", "3", "4", "5", "6", "7", "8", "9", "2", "10", "11", "12"]
        assert out["after"]["vis"] == "111000011111"
        assert out["after"]["m"]["by"] == "rows" and out["after"]["m"]["undoable"] is True
        # 修前缺陷：展开后 111011111111（0 基 3 藏死）；修后展开必须全部可见
        assert out["expanded"]["vis"] == "111111111111"
        # 再折叠藏回分组的真实行（0 基 3-6 = 数据 5 6 7 8）
        assert out["recollapsed"]["vis"] == "111000011111"

    def test_rows_move_then_collapse_hides_right_rows(self, page):
        """报告 Y2 复现：先移行再折叠，藏的必须正好是搬走的数据（5 6 7 8）。"""
        body = VIS_ROWS12 + r'''
        sh.getRange("A1:A12").setValues(Array.from({ length: 12 }, (_, i) => [i + 1]));
        await sleep(150);
        const grp = await run("group", { action: "create", kind: "row", start: 4, count: 4 });
        const m = await run("move-region", { by: "rows", source: "2:2", target: "10:10" });
        await sleep(300);
        const afterMove = { vis: visRows() };
        const t1 = await run("group", { action: "toggle", id: grp.ok.id });                     // 折叠
        await sleep(300);
        const collapsed = { vis: visRows(), vals: fml(sh, 0, 0, 12, 1).map(r => r[0]) };
        return { afterMove, collapsed };
        '''
        out = page(body, rows=30, cols=8, cells=[["h"]])
        # 组没折叠过、没有隐藏标记，移行后全部可见；重映射要到第一次折叠才看得见
        assert out["afterMove"]["vis"] == "111111111111"
        assert out["collapsed"]["vis"] == "111000011111"
        assert [out["collapsed"]["vals"][i] for i in (3, 4, 5, 6)] == ["5", "6", "7", "8"]

    def test_cols_move_then_collapse_hides_right_cols(self, page):
        """报告 Y3 复现：列分组 C-E，把 A 列移到 F 列前，折叠必须藏 B-D（c d e）。"""
        body = VIS_COLS6 + r'''
        sh.getRange("A1:F1").setValues([["a", "b", "c", "d", "e", "f"]]);
        await sleep(150);
        const grp = await run("group", { action: "create", kind: "col", start: 2, count: 3 });  // C-E 列（0 基 [2,5)）
        const m = await run("move-region", { by: "cols", source: "A:A", target: "F:F" });
        await sleep(300);
        const afterMove = { row1: fml(sh, 0, 0, 1, 6)[0], vis: visCols() };
        const t1 = await run("group", { action: "toggle", id: grp.ok.id });                     // 折叠
        await sleep(300);
        const collapsed = { vis: visCols() };
        return { afterMove, collapsed };
        '''
        out = page(body, rows=30, cols=8, cells=[["h"]])
        # A 列移到 F 前：b c d e 上移一格，a 落到 0 基 4
        assert out["afterMove"]["row1"] == ['"b"', '"c"', '"d"', '"e"', '"a"', '"f"']
        assert out["afterMove"]["vis"] == "111111"   # 没折叠过就没有隐藏标记
        assert out["collapsed"]["vis"] == "100011"   # 修前是 110001（藏 d e a）


# ===========================================================================
# TestShiftRefErrors（Y2，docs/verify-20261215-batch-ops.md）—
# shift delete 的 refErrors = 全簿真正新产生的断引用（区分原有 #REF!，跨表也数）
# ===========================================================================


class TestShiftRefErrors:
    def test_counts_cross_sheet_breaks(self, page):
        """报告 C1 复现：删 明细!B2:B3，本表 D1 与别表 汇总!A1/B1 共 3 个公式新断，全都要数。"""
        body = r'''
        const o = wb.getSheetByName("汇总");
        const before = { a1: gm(o, "A1"), b1: gm(o, "B1"), d1: gm(sh, "D1") };
        const r = await run("shift-range", { sheet: "明细", range: "B2:B3", op: "delete" });
        await sleep(400);
        const after = { r: r.ok, a1: gm(o, "A1"), b1: gm(o, "B1"), d1: gm(sh, "D1") };
        api.undo(); await sleep(400);
        const undo = { a1: gm(o, "A1"), b1: gm(o, "B1"), d1: gm(sh, "D1") };
        return { before, after, undo };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "h3", "=B2*10"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
            ["a3", "b3", "c3"],
            ["a4", "b4", "c4"],
        ], extra_sheets=[{"name": "汇总", "cells": [["=明细!B2", "=SUM(明细!B2:B3)"]]}])
        assert out["before"] == {"a1": "=明细!B2", "b1": "=SUM(明细!B2:B3)", "d1": "=B2*10"}
        # 修前只报 1（只扫本表已用区域）；修后 3 个新断链全报，并列出格子
        assert out["after"]["r"]["refErrors"] == 3
        assert sorted(out["after"]["r"]["refErrorCells"]) == ["明细!D1", "汇总!A1", "汇总!B1"]
        assert out["after"]["a1"] == "=#REF!" and out["after"]["b1"] == "=SUM(#REF!)"
        # 撤销后公式全部还原
        assert out["undo"] == out["before"]

    def test_ignores_preexisting_ref_errors(self, page):
        """报告 E4 复现：表里原有的 =#REF!*2 不算进 refErrors（修前误报 2，修后只报新断的 1）。"""
        body = r'''
        const r = await run("shift-range", { range: "B2:B3", op: "delete" });
        await sleep(400);
        return { r: r.ok, d1: gm(sh, "D1"), e1: gm(sh, "E1") };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "h3", "=B2*10", "=#REF!*2"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
        ])
        assert out["r"]["refErrors"] == 1
        assert out["r"]["refErrorCells"] == ["明细!D1"]
        assert out["e1"] == "=#REF!*2"  # 原有的 #REF! 原样保留，不计入

    def test_moved_preexisting_break_not_recounted(self, page):
        """断链公式随格子被挤上去（挪位不算新断）：被删带下方原有的 #REF! 上移后不重复计数。"""
        body = r'''
        // B2:B5 全是原有 #REF!；删除 B2 后 B3:B5 上移，3 个原有断链挪位，不应报成新断
        const r = await run("shift-range", { range: "B2", op: "delete" });
        await sleep(400);
        return { r, colB: fml(sh, 0, 1, 6, 1).map(x => x[0]) };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "=#REF!*1"],
            ["a2", "=#REF!*2"],
            ["a3", "=#REF!*3"],
            ["a4", "=#REF!*4"],
            ["a5", "=#REF!*5"],
            ["a6", "tail"],
        ])
        assert out["r"]["ok"]["op"] == "delete" and out["r"]["ok"]["undoable"] is True
        assert out["r"]["ok"]["op"] == "delete" and out["r"]["ok"]["undoable"] is True
        assert "refErrors" not in out["r"]["ok"]  # 原有断链只是挪位，不算新断
        # B2 被删（=REF!*1 随格子删除消失），B3:B5 上移、tail 上移——都是挪位不是新断
        assert out["colB"] == ["=#REF!*1", "=#REF!*3", "=#REF!*4", "=#REF!*5", '"tail"', "∅"]


# ===========================================================================
# TestNoopEmptyRegions（Y3，docs/verify-20261215-batch-ops.md）—
# 空区域上的 copy / move(cells) / autofill 不再假成功：changed:false、不置脏、不进撤销栈
# ===========================================================================


class TestNoopEmptyRegions:
    @staticmethod
    def _noop_body(task, params_js):
        return r'''
        const st0 = S.undoProbe().status;
        const d0 = S.docs().slice(-1)[0]?.dirty;
        const r = await run("TASK", PARAMS);
        await sleep(250);
        const st1 = S.undoProbe().status;
        const d1 = S.docs().slice(-1)[0]?.dirty;
        // 再做一步真实改动，验证撤销退掉的是它而不是空操作
        sh.getRange("T1").setValues([[1]]);
        await sleep(150);
        const st2 = S.undoProbe().status;
        api.undo(); await sleep(300);
        return { d0, r: r.ok ?? r.err, d1, st0, st1, t1: gm(sh, "T1"), st3: S.undoProbe().status };
        '''.replace("TASK", task).replace("PARAMS", params_js)

    def _assert_noop(self, out, note):
        r = out["r"]
        assert r.get("changed") is False, r
        assert r.get("note") == note, r
        assert "undoable" not in r, r  # 没有可撤销的一步
        assert out["d0"] is False and out["d1"] is False  # 干净文档没有被置脏（U3）
        assert out["st0"] == out["st1"] == {"undos": 0, "redos": 0}  # 撤销栈没有空条目（B1/B2/B3）
        # 空操作之后做真实改动再撤销，T1 退掉——撤销按钮那条链路是通的（F4）；撤销条目退到 redo 栈
        assert out["t1"] == "∅"
        assert out["st3"] == {"undos": 0, "redos": 1}

    def test_copy_empty_to_empty(self, page):
        """报告 B1/U3 复现：copy-range 空源→空目标，changed:false、不置脏、无撤销条目。"""
        out = page(self._noop_body("copy-range", '{ sheet: "明细", source: "AA10", target: "AB20" }'),
                   rows=30, cols=40, cells=[["h"]])
        self._assert_noop(out, "source 和 target 都没有内容、样式或合并，贴了也是空对空，没有改动。")
        assert out["r"]["what"] == "all" and out["r"]["source"] == "AA10" and out["r"]["range"] == "AB20"

    def test_move_empty_to_empty(self, page):
        """报告 B2 复现：move-region 空源→空落点，changed:false。"""
        out = page(self._noop_body("move-region", '{ sheet: "明细", source: "AA10", target: "AB20" }'),
                   rows=30, cols=40, cells=[["h"]])
        self._assert_noop(out, "source 和 target 都没有内容或样式，挪了也是空对空，没有改动。")
        assert out["r"]["by"] == "cells"

    def test_autofill_empty_source(self, page):
        """报告 B3 复现：autofill-range 空源，changed:false。"""
        out = page(self._noop_body("autofill-range", '{ sheet: "明细", source: "AA10:AA11", target: "AA10:AA20" }'),
                   rows=30, cols=40, cells=[["h"]])
        self._assert_noop(out, "source 和要填充的位置都没有内容或样式，填了也是空对空，没有改动。")
        assert out["r"]["applyType"] == "series"


# ===========================================================================
# TestClearUnstyledMerge（Y4b，docs/verify-20261215-batch-ops.md）—
# formats/all 清「只有无样式合并」的区域：照常执行拆掉合并，不再是 changed:false
# ===========================================================================


class TestClearUnstyledMerge:
    def test_formats_on_unstyled_merge_executes(self, page):
        """报告 X6/Y4b 复现：B5:C5 是无样式合并，clear what=formats 必须真的拆掉它。"""
        body = r'''
        const before = { merges: merges(sh), st0: S.undoProbe().status };
        const r = await run("clear-range", { range: "B5:C5", what: "formats" });
        await sleep(300);
        const after = { r: r.ok ?? r.err, merges: merges(sh), st: S.undoProbe().status };
        api.undo(); await sleep(300);
        const undo = { merges: merges(sh) };
        return { before, after, undo };
        '''
        out = page(body, rows=12, cols=8, cells=[["h"]], merges=["B5:C5"])
        # 修前回 changed:false「没有可清除的内容」，合并还在；修后照常执行
        assert out["after"]["r"]["undoable"] is True and out["after"]["r"].get("changed") is None
        assert out["after"]["r"]["what"] == "formats"
        assert out["after"]["r"]["clearedCells"] == 2   # 合并的两个格都算被清
        assert out["after"]["r"]["mergesRemoved"] == 1
        assert out["after"]["merges"] == []             # 合并被拆掉
        assert out["undo"]["merges"] == ["4,1:4,2"]     # 撤销还原

    def test_all_on_styled_and_merge_combo_counts_union(self, page):
        """all 的 clearedCells = 有内容 ∪ 有样式 ∪ 合并格（去重）：样式格不因合并覆盖双计。"""
        body = r'''
        const r = await run("clear-range", { range: "B2:D3", what: "all" });
        await sleep(300);
        return { r: r.ok ?? r.err, merges: merges(sh), grid: contentGrid(sh, 1, 1, 2, 3) };
        '''
        # B2 有内容、C2 有样式（百分比数字格式），D2 是无样式合并的锚（D2:D3 在 B2:D3 内），B3/C3 空
        styles = {"p": {"n": {"pattern": "0.0%"}}}
        out = page(body, rows=12, cols=8, styles=styles, cells=[
            ["h"],
            [None, "keep", {"v": 0.5, "t": 2, "s": "p"}, None],
            [None, None, None, None],
        ], merges=["D2:D3"])
        assert out["r"]["what"] == "all" and out["r"]["undoable"] is True
        # B2(内容) + C2(样式) + D2/D3(合并 2 格) = 4；无重复计数
        assert out["r"]["clearedCells"] == 4
        assert out["merges"] == []
        assert out["grid"] == [[False, False, False], [False, False, False]]


# ===========================================================================
# TestEnumGuard（J1，docs/verify-20261215-batch-ops.md 建议项）—
# 枚举校验不再放行原型链上的名字（"constructor" / "toString"）
# ===========================================================================


class TestEnumGuard:
    def test_copy_what_rejects_prototype_names(self, page):
        """报告 X2 复现：what="constructor" 修前被放行（实际什么都没贴），修后干净拒绝。"""
        body = r'''
        const r = await run("copy-range", { sheet: "明细", source: "A1", target: "C1", what: "constructor" });
        return { r: r.ok ?? r.err };
        '''
        out = page(body, rows=10, cols=8, cells=[["h1", None, None]])
        assert out["r"] == "what 只能是 all / values / formulas / formats / colWidths。"

    def test_autofill_applytype_rejects_prototype_names(self, page):
        """applyType="toString" 修前被放行，修后干净拒绝。"""
        body = r'''
        const r = await run("autofill-range", { sheet: "明细", source: "B2:B3", target: "B2:B5", applyType: "toString" });
        return { r: r.ok ?? r.err };
        '''
        out = page(body, rows=10, cols=8, cells=[[None], [None, 1], [None, 2]])
        assert out["r"] == "applyType 只能是 series / copy / formats / values。"
