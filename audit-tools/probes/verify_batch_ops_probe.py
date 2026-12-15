"""批量区域操作 API · 独立验证探针（2026-12-15）——给 docs/verify-20261215-batch-ops.md 里的发现做复现用。

**不是门禁**：每条探针只打印一行 `PROBE <编号> <json>`，不做断言，判读方法见报告对应条目。
文件名不是 test_ 开头，`pytest audit-tools/probes/` 不会把它收进 `test_batch_ops.py` 的 89 条里。

跑法（dev server 已起且预热过；端口不是 5188 时带 SHEETPI_URL）：

    .venv/bin/python3 -m pytest -s -q -p no:cacheprovider audit-tools/probes/verify_batch_ops_probe.py
    .venv/bin/python3 -m pytest -s -q -p no:cacheprovider audit-tools/probes/verify_batch_ops_probe.py -k "groups or ref_errors"

夹具（chrome / page）和页面辅助（run / fml / merges / g / …）借自 test_batch_ops.py，含义见那里的 HELPERS。
数据全部自造（h1 / a1 / old1 / 甲乙丙 这类占位），不含任何真实业务数据。
"""
import json

from test_batch_ops import chrome, page  # noqa: F401


def show(name, out):
    print("\nPROBE %s %s" % (name, json.dumps(out, ensure_ascii=False)))


COMMON = r'''
const dirty = () => { const d = S.docs(); const x = d[d.length - 1]; return x ? !!x.dirty : null; };
const disp = (s, ref) => { try { return String(s.getRange(ref).getDisplayValue()); } catch (e) { return 'ERR:' + e.message; } };
'''

GRID5 = [
    ["h1", "h2", "h3"],
    ["a1", "b1", "c1"],
    ["a2", "b2", "c2"],
    ["a3", "b3", "c3"],
    ["a4", "b4", "c4"],
]

AGENT = r'''
const openSidebar = async () => {
  if (!document.querySelector('.agent-sidebar')) { document.querySelector('button[aria-label="打开智能侧边栏"]')?.click(); await sleep(400); }
  const mb = document.querySelector('.agent-status-mode');
  for (let i = 0; i < 3 && mb && mb.textContent !== '自主'; i++) { mb.click(); await sleep(100); }
  return mb ? mb.textContent : '';
};
const sendMsg = async (text) => {
  const ta = document.querySelector('.agent-inputbox textarea');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  setter.call(ta, text); ta.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(120);
  document.querySelector('.agent-composer .agent-btn.primary')?.click();
};
const mkMock = (calls, tasks) => {
  S.agentMock = async (opts) => {
    const msgs = opts.messages || []; let lastUser = -1;
    for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].role === 'user') { lastUser = i; break; }
    const tools = msgs.slice(lastUser + 1).filter(m => m.role === 'tool');
    calls.push(tools.map(m => String(m.content || '')));
    const n = tools.length;
    if (n < tasks.length) return { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'c' + n, type: 'function', function: { name: 'task', arguments: JSON.stringify(tasks[n]) } }] } }] };
    return { choices: [{ message: { role: 'assistant', content: '好了' } }] };
  };
};
const waitCard = async () => { for (let i = 0; i < 70 && !document.querySelector('.agent-confirm'); i++) await sleep(100); return !!document.querySelector('.agent-confirm'); };
const cardInfo = () => ({ note: document.querySelector('.agent-confirm-note')?.textContent || '', hint: document.querySelector('.agent-confirm-hint')?.textContent || '' });
const waitCalls = async (calls, n) => { for (let i = 0; i < 120 && calls.length < n; i++) await sleep(100); return calls.length >= n ? calls[calls.length - 1] : null; };
const closeSidebar = async () => { document.querySelector('.agent-head-actions .agent-icon-btn[title="关闭"]')?.click(); await sleep(200); };
'''


# ===========================================================================
# 应修 · refErrors 口径（报告 Y2）
# ===========================================================================

class TestRefErrors:
    def test_ref_errors_miss_cross_sheet(self, page):
        """删 明细!B2:B3：本表 D1、别表 汇总!A1 / B1 共 3 个公式断掉，回执 refErrors 只数本表。"""
        body = COMMON + r'''
        const o = wb.getSheetByName("汇总");
        const before = { a1: g(o, "A1"), b1: g(o, "B1"), d1: g(sh, "D1") };
        const r = await run("shift-range", { sheet: "明细", range: "B2:B3", op: "delete" });
        await sleep(400);
        const after = { r, a1: g(o, "A1"), b1: g(o, "B1"), d1: g(sh, "D1") };
        api.undo(); await sleep(400);
        const undo = { a1: g(o, "A1"), b1: g(o, "B1"), d1: g(sh, "D1") };
        return { before, after, undo };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "h3", "=B2*10"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
            ["a3", "b3", "c3"],
            ["a4", "b4", "c4"],
        ], extra_sheets=[{"name": "汇总", "cells": [["=明细!B2", "=SUM(明细!B2:B3)"]]}])
        show("C1 shift delete：跨表引用变 #REF!，refErrors 是否计入", out)

    def test_ref_errors_count_preexisting(self, page):
        """表里原本就有一个 =#REF!*2；这次删除只新断 1 个公式，回执 refErrors 报 2。"""
        body = COMMON + r'''
        const before = { d1: g(sh, "D1"), e1: g(sh, "E1") };
        const r = await run("shift-range", { range: "B2:B3", op: "delete" });
        await sleep(400);
        return { before, r, after: { d1: g(sh, "D1"), e1: g(sh, "E1") } };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "h3", "=B2*10", "=#REF!*2"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
        ])
        show("E4 shift delete：refErrors 把表里原有的 #REF! 也数进去", out)


# ===========================================================================
# 应修 · move by=rows/cols 之后大纲分组不跟随（报告 Y1）
# ===========================================================================

class TestGroups:
    def test_groups_rows_collapsed_then_move(self, page):
        body = COMMON + r'''
        const visRows = () => { const rd = sh._worksheet.getRowManager().getRowData() || {}; return [...Array(12)].map((_, i) => (rd[i] && rd[i].hd ? 0 : 1)).join(''); };
        sh.getRange("A1:A12").setValues(Array.from({ length: 12 }, (_, i) => [i + 1]));
        await sleep(150);
        const grp = await run("group", { action: "create", kind: "row", start: 4, count: 4 });   // 第 5-8 行
        const t1 = await run("group", { action: "toggle", id: grp.ok.id });                        // 折叠
        await sleep(250);
        const before = { grp, vals: fml(sh, 0, 0, 12, 1).map(r => r[0]), vis: visRows() };
        const m = await run("move-region", { by: "rows", source: "2:2", target: "10:10" });      // 第 2 行移到第 10 行前
        await sleep(300);
        const after = { m, vals: fml(sh, 0, 0, 12, 1).map(r => r[0]), vis: visRows() };
        const t2 = await run("group", { action: "toggle", id: grp.ok.id });                        // 展开
        await sleep(300);
        const expanded = { t2, vals: fml(sh, 0, 0, 12, 1).map(r => r[0]), vis: visRows() };
        return { before, after, expanded };
        '''
        out = page(body, rows=30, cols=8, cells=[["h"]])
        show("Y1 行分组 5-8 折叠后移行：展开后哪一行还藏着", out)

    def test_groups_rows_move_then_collapse(self, page):
        body = COMMON + r'''
        const visRows = () => { const rd = sh._worksheet.getRowManager().getRowData() || {}; return [...Array(12)].map((_, i) => (rd[i] && rd[i].hd ? 0 : 1)).join(''); };
        sh.getRange("A1:A12").setValues(Array.from({ length: 12 }, (_, i) => [i + 1]));
        await sleep(150);
        const grp = await run("group", { action: "create", kind: "row", start: 4, count: 4 });
        const m = await run("move-region", { by: "rows", source: "2:2", target: "10:10" });
        await sleep(300);
        const afterMove = { m, vals: fml(sh, 0, 0, 12, 1).map(r => r[0]), vis: visRows() };
        const t1 = await run("group", { action: "toggle", id: grp.ok.id });
        await sleep(300);
        const collapsed = { t1, vis: visRows() };
        return { afterMove, collapsed };
        '''
        out = page(body, rows=30, cols=8, cells=[["h"]])
        show("Y2 行分组 5-8 移行后再折叠：藏起来的是哪几行", out)

    def test_groups_cols_move_then_collapse(self, page):
        body = COMMON + r'''
        const visCols = () => { const cd = sh._worksheet.getColumnManager().getColumnData() || {}; return [...Array(6)].map((_, i) => (cd[i] && cd[i].hd ? 0 : 1)).join(''); };
        sh.getRange("A1:F1").setValues([["a", "b", "c", "d", "e", "f"]]);
        await sleep(150);
        const grp = await run("group", { action: "create", kind: "col", start: 2, count: 3 });     // C-E 列
        const m = await run("move-region", { by: "cols", source: "A:A", target: "F:F" });
        await sleep(300);
        const afterMove = { m, row1: fml(sh, 0, 0, 1, 6)[0] };
        const t1 = await run("group", { action: "toggle", id: grp.ok.id });
        await sleep(300);
        const collapsed = { t1, vis: visCols() };
        return { afterMove, collapsed };
        '''
        out = page(body, rows=30, cols=8, cells=[["h"]])
        show("Y3 列分组 C-E 移列后再折叠：藏起来的是哪几列", out)


# ===========================================================================
# 应修 · 空区域上的 copy / move(cells) / autofill（报告 Y3）
# ===========================================================================

NOOP_BODY = COMMON + r'''
sh.getRange("T1").setValues([[1]]);          // 先做一步真实改动，用来看「撤销」会不会退掉它
await sleep(150);
const st1 = S.undoProbe().status;
const r = await run(P.task, P.params);
await sleep(250);
const st2 = S.undoProbe().status;
api.undo(); await sleep(300);
return { undos_before: st1.undos, r, undos_after: st2.undos, T1_after_undo: gm(sh, "T1"), undos_final: S.undoProbe().status.undos };
'''


class TestNoop:
    def test_noop_copy_empty_to_empty(self, page):
        out = page(NOOP_BODY, rows=30, cols=40, cells=[["h"]], params={"task": "copy-range", "params": {"sheet": "明细", "source": "AA10", "target": "AB20"}})
        show("B1 copy-range 空源 → 空目标", out)

    def test_noop_move_empty_to_empty(self, page):
        out = page(NOOP_BODY, rows=30, cols=40, cells=[["h"]], params={"task": "move-region", "params": {"sheet": "明细", "source": "AA10", "target": "AB20"}})
        show("B2 move-region 空源 → 空落点", out)

    def test_noop_autofill_empty_source(self, page):
        out = page(NOOP_BODY, rows=30, cols=40, cells=[["h"]], params={"task": "autofill-range", "params": {"sheet": "明细", "source": "AA10:AA11", "target": "AA10:AA20"}})
        show("B3 autofill-range 空源", out)

    def test_noop_marks_clean_doc_dirty(self, page):
        body = COMMON + r'''
        const d0 = dirty();
        const a = await run("copy-range", { source: "AA10", target: "AB20" });
        const d1 = dirty();
        return { dirty_before: d0, a, dirty_after: d1 };
        '''
        out = page(body, rows=30, cols=40, cells=[["h"]])
        show("U3 干净文档上的一次空操作 copy-range 之后是否置脏", out)


# ===========================================================================
# 应修 · 确认卡与 changed:false（报告 Y4）
# ===========================================================================

class TestConfirmCard:
    def test_card_for_noop_clear(self, page):
        body = COMMON + AGENT + r'''
        const calls = [];
        mkMock(calls, [{ task: 'clear-range', params: { sheet: '明细', range: 'D2:D5', what: 'content' } }]);
        const mode = await openSidebar();
        const d0 = dirty();
        await sendMsg('清空 D2:D5');
        const card = await waitCard();
        const info = card ? cardInfo() : null;
        if (card) document.querySelector('.agent-confirm .agent-btn.primary')?.click();
        const last = await waitCalls(calls, 2);
        await sleep(400);
        const undoBtns = document.querySelectorAll('.agent-undo').length;
        await closeSidebar();
        delete S.agentMock;
        return { mode, dirty_before: d0, card, info, tool: last ? last[last.length - 1] : null, undo_buttons: undoBtns, dirty_after: dirty() };
        '''
        out = page(body, rows=30, cols=12, cells=[["h", "x"]])
        show("F1 自主档：clear-range 空区域是否弹卡", out)

    def test_card_for_noop_shift_delete(self, page):
        body = COMMON + AGENT + r'''
        const calls = [];
        mkMock(calls, [{ task: 'shift-range', params: { sheet: '明细', range: 'D2:D3', op: 'delete' } }]);
        await openSidebar();
        await sendMsg('删除 D2:D3');
        const card = await waitCard();
        const info = card ? cardInfo() : null;
        if (card) document.querySelector('.agent-confirm .agent-btn.primary')?.click();
        const last = await waitCalls(calls, 2);
        await sleep(300);
        await closeSidebar();
        delete S.agentMock;
        return { card, info, tool: last ? last[last.length - 1] : null, undo_buttons: document.querySelectorAll('.agent-undo').length };
        '''
        out = page(body, rows=30, cols=12, cells=[["h", "x"]])
        show("F2 自主档：shift-range delete 无可丢是否弹卡", out)

    def test_undo_button_on_noop_copy(self, page):
        body = COMMON + AGENT + r'''
        const calls = [];
        mkMock(calls, [
          { task: 'write-range', params: { sheet: '明细', range: 'Z1', values: [[1]] } },
          { task: 'copy-range', params: { sheet: '明细', source: 'AA10', target: 'AB20', what: 'all' } },
        ]);
        await openSidebar();
        await sendMsg('先写 Z1，再把 AA10 复制到 AB20');
        const card = await waitCard();
        const last = await waitCalls(calls, 3);
        await sleep(500);
        const undoBtns = document.querySelectorAll('.agent-undo').length;
        const st1 = S.undoProbe().status;
        document.querySelectorAll('.agent-undo')[undoBtns - 1]?.click();
        await sleep(500);
        const z1 = gm(sh, 'Z1');
        await closeSidebar();
        delete S.agentMock;
        return { card, tools: last, undo_buttons: undoBtns, undos: st1.undos, Z1_after_undo_click: z1, undos_final: S.undoProbe().status.undos };
        '''
        out = page(body, rows=30, cols=40, cells=[["h"]])
        show("F4 空操作 copy-range 的消息上有没有撤销按钮", out)

    def test_note_vs_receipt_unstyled_merge(self, page):
        body = COMMON + r'''
        const m = await import('/src/features/batchOps.ts');
        const note = (task, params) => m.batchOpConfirmNote(task, params, api);
        sh.getRange("B5:C5").merge();
        sh.getRange("B2:C2").merge(); sh.getRange("B2:C2").setFontWeight("bold");
        await sleep(250);
        const out = { merges_before: merges(sh) };
        out.note_unstyled_merge_formats = note("clear-range", { range: "B5:C5", what: "formats" });
        out.receipt_unstyled_merge_formats = await run("clear-range", { range: "B5:C5", what: "formats" });
        out.merges_after = merges(sh);
        out.note_styled_empty_merge_formats = note("clear-range", { range: "B2:C2", what: "formats" });
        out.receipt_styled_empty_merge_formats = await run("clear-range", { range: "B2:C2", what: "formats" });
        return out;
        '''
        out = page(body, rows=30, cols=12, cells=[["h"]])
        show("X6 clear-range formats：确认卡附注 vs 实际回执", out)


# ===========================================================================
# 应修 · copy values 贴到别处不带数字格式（报告 Y5）
# ===========================================================================

class TestValuesFormat:
    def test_values_lose_number_format_elsewhere(self, page):
        body = COMMON + r'''
        const before = { dispA: [disp(sh, "A1"), disp(sh, "A2"), disp(sh, "A3")] };
        const r1 = await run("copy-range", { sheet: "明细", source: "A1:A3", target: "C1", what: "values" });
        await sleep(250);
        const elsewhere = { dispC: [disp(sh, "C1"), disp(sh, "C2"), disp(sh, "C3")] };
        const r2 = await run("copy-range", { sheet: "明细", source: "A3", target: "A3", what: "values" });
        await sleep(250);
        return { before, r1, elsewhere, inplace: { r2, dispA3: disp(sh, "A3") } };
        '''
        styles = {"d": {"n": {"pattern": "yyyy-mm-dd"}}, "p": {"n": {"pattern": "0.00%"}}}
        out = page(body, rows=30, cols=12, styles=styles, cells=[
            [{"v": 46023, "t": 2, "s": "d"}],
            [{"v": 0.256, "t": 2, "s": "p"}],
            [{"f": "=1/4", "v": 0.25, "t": 2, "s": "p"}],
        ])
        show("B8 copy values：贴到别处显示成 46023 / 0.256，回执无提示", out)


# ===========================================================================
# 建议 · 回执与参数细节
# ===========================================================================

class TestReceiptDetails:
    def test_formats_paste_reports_overwritten(self, page):
        body = COMMON + r'''
        sh.getRange("A1:B2").setFontWeight("bold");
        await sleep(200);
        const before = fml(sh, 4, 3, 2, 2);
        const r = await run("copy-range", { source: "A1:B2", target: "D5", what: "formats" });
        await sleep(250);
        return { before, r, after: fml(sh, 4, 3, 2, 2) };
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["t1", "t2", None, None, None],
            ["x", "y", None, None, None],
            [None, None, None, None, None],
            [None, None, None, None, None],
            [None, None, None, "old1", "old2"],
            [None, None, None, "old3", "old4"],
        ])
        show("E1 copy formats 贴到有内容的落点", out)

    def test_whitespace_only_cells(self, page):
        body = COMMON + r'''
        sh.getRange("C5:C6").setValues([["   "], ["\t"]]);
        await sleep(150);
        const r = await run("clear-range", { range: "C5:C6", what: "content" });
        await sleep(150);
        return { r, after: { c5: g(sh, "C5"), c6: g(sh, "C6") } };
        '''
        out = page(body, rows=30, cols=12, cells=[["h"]])
        show("B5 clear-range：只含空白的格子", out)

    def test_enum_values_from_prototype(self, page):
        body = COMMON + r'''
        const a = await run("copy-range", { source: "A1", target: "E1", what: "constructor" });
        const b = await run("copy-range", { source: "A1", target: "F1", what: "toString" });
        const c = await run("autofill-range", { source: "A1:A2", target: "A1:A6", applyType: "toString" });
        const d = await run("shift-range", { range: "C2:C3" });
        return { what_constructor: a, what_toString: b, applyType_toString: c, missing_op: d,
                 e1: gm(sh, "E1"), f1: gm(sh, "F1"), a3_a6: fml(sh, 2, 0, 4, 1) };
        '''
        out = page(body, rows=30, cols=12, cells=[["t1", "t2"], ["x", "y", "q"]])
        show("X2 枚举校验：原型链上的名字被放行；needArg 文案", out)

    def test_shift_insert_growth_rule(self, page):
        body = COMMON + r'''
        const rows = () => sh.getMaxRows(), cols = () => sh.getMaxColumns();
        const out = {};
        out.a0 = rows(); out.a = await run("shift-range", { range: "B2:B2", op: "insert" }); out.a1 = rows();
        out.b = await run("shift-range", { range: "E5:E5", op: "insert" }); out.b1 = rows();
        out.c0 = cols(); out.c = await run("shift-range", { range: "E5:E5", op: "insert", direction: "right" }); out.c1 = cols();
        out.d = await run("shift-range", { range: "A2:A2", op: "insert", direction: "right" }); out.d1 = cols();
        out.e = await run("shift-range", { range: "B2:B2", op: "insert" }); out.e1 = rows();
        const st = S.undoProbe().status;
        for (let i = 0; i < 5; i++) { api.undo(); await sleep(120); }
        return Object.assign(out, { undos: st.undos, rows_end: rows(), cols_end: cols(), undos_end: S.undoProbe().status.undos });
        '''
        out = page(body, rows=30, cols=12, cells=[
            ["h1", "h2", "h3"],
            ["a1", "b1", "c1"],
            ["a2", "b2", "c2"],
            [None, "b3"],
            [None, "b4"],
        ])
        show("X4 shift insert：表高 / 表宽什么时候长、是否累计", out)

    def test_undo_after_move_on_other_sheet(self, page):
        body = COMMON + r'''
        const o = wb.getSheetByName("旧表");
        const r = await run("move-region", { sheet: "旧表", source: "A1:B2", target: "D4" });
        await sleep(300);
        const after = { r, active: activeName() };
        api.undo();
        await sleep(1500);
        const tabs = [...document.querySelectorAll('span.univer-truncate')].map(x => ({ t: String(x.textContent || '').trim(), c: getComputedStyle(x).color }));
        return { after, undo: { active: activeName(), tabs }, restored: fml(o, 0, 0, 2, 2) };
        '''
        out = page(body, rows=30, cols=12, cells=[["h"]], extra_sheets=[{"name": "旧表", "cells": [["t1", "t2"], ["x", "y"]]}])
        show("U1 非活动表上 move 后撤销：引擎活动表与页签高亮", out)


# ===========================================================================
# 正面证据（这些场景实测是对的，修上面的问题时别弄坏）
# ===========================================================================

class TestPositive:
    def test_never_rendered_sheet_with_merges(self, page):
        """从没渲染过的非活动表上：move（同表 / 跨表进 / 出）、copy all、autofill、shift 带合并都对，撤销能还原。"""
        body = COMMON + r'''
        const o = wb.getSheetByName("旧表");
        const out = {};
        out.a1 = await run("move-region", { sheet: "旧表", source: "A1:B2", target: "D4" }); await sleep(250);
        out.a1_merges = merges(o); out.a1_active = activeName();
        api.undo(); await sleep(300); out.a1_undo_merges = merges(o);
        out.a2 = await run("move-region", { sheet: "明细", targetSheet: "旧表", source: "A1:B2", target: "D4" }); await sleep(250);
        out.a2_old = fml(o, 3, 3, 3, 3); out.a2_old_merges = merges(o); out.a2_main_merges = merges(sh);
        api.undo(); await sleep(300); out.a2_undo_old = fml(o, 3, 3, 3, 3); out.a2_undo_main_merges = merges(sh);
        out.a3 = await run("copy-range", { sheet: "旧表", sourceSheet: "明细", source: "A1:B2", target: "D4", what: "all" }); await sleep(250);
        out.a3_old_merges = merges(o);
        api.undo(); await sleep(300); out.a3_undo_old_merges = merges(o);
        out.a4 = await run("copy-range", { sheet: "明细", sourceSheet: "旧表", source: "A1:B2", target: "D4", what: "all" }); await sleep(250);
        out.a4_main_merges = merges(sh);
        api.undo(); await sleep(300); out.a4_undo_main_merges = merges(sh);
        return out;
        '''
        out = page(body, rows=30, cols=12, cells=[["t1", "t2"], ["x", "y"]], merges=("A1:B1",), extra_sheets=[
            {"name": "旧表", "cells": [["u1", "u2"], ["p", "q"]], "merges": ["A1:B1"]}])
        show("A1-A4 非活动表 + 合并：move / copy all 与撤销", out)

    def test_never_rendered_autofill_and_shift_with_merges(self, page):
        body = COMMON + r'''
        const o = wb.getSheetByName("旧表");
        const out = {};
        out.fill = await run("autofill-range", { sheet: "旧表", source: "A1:A2", target: "A1:A6" }); await sleep(250);
        out.fill_merges = merges(o); out.fill_vals = fml(o, 0, 0, 6, 1); out.fill_active = activeName();
        const s = wb.getSheetByName("汇总");
        out.shift = await run("shift-range", { sheet: "汇总", range: "A2:B2", op: "insert" }); await sleep(250);
        out.shift_merges = merges(s); out.shift_vals = fml(s, 0, 0, 8, 2); out.shift_active = activeName();
        api.undo(); api.undo(); await sleep(300);
        out.undo_fill_merges = merges(o); out.undo_fill_vals = fml(o, 0, 0, 6, 1); out.undo_shift_merges = merges(s);
        return out;
        '''
        out = page(body, rows=30, cols=12, cells=[["h"]], extra_sheets=[
            {"name": "旧表", "cells": [["a"], ["a"], ["b"], ["b"]], "merges": ["A1:A2"]},
            {"name": "汇总", "cells": [["h1", "h2"], ["a1", "b1"], ["a2", "b2"], ["a3", "b3"], ["a4", "b4"], ["a5", "b5"]], "merges": ["A5:B5"]}])
        show("A5/A6 非活动表 + 合并：autofill / shift insert 与撤销", out)

    def test_undo_chain_mix(self, page):
        """原地贴值（公式与常量混合、带样式）→ 撤销 → 重做；覆盖式 move → 撤销；copy(带合并)→move(覆盖) → 撤销两步。"""
        body = COMMON + r'''
        const out = {};
        sh.getRange("C1:C5").setValues([["amt"], [10], ["=C2*2"], ["=C3*2"], [0.5]]);
        sh.getRange("C3").setFontWeight("bold"); sh.getRange("C4").setNumberFormat("#,##0.00");
        sh.getRange("E1:E3").setValues([["h"], ["old1"], ["old2"]]);
        sh.getRange("J1:J2").setValues([["t1"], ["t2"]]);
        sh.getRange("H8").setValues([["old"]]);
        await sleep(400);
        out.g1 = await run("copy-range", { source: "C2:C5", target: "C2:C5", what: "values" }); await sleep(250);
        out.g1_after = { f: fml(sh, 1, 2, 4, 1), disp: [disp(sh, "C3"), disp(sh, "C4")], boldC3: bold(sh, "C3") };
        api.undo(); await sleep(400);
        out.g1_undo = { f: fml(sh, 1, 2, 4, 1), disp: [disp(sh, "C3"), disp(sh, "C4")], boldC3: bold(sh, "C3") };
        api.redo(); await sleep(400);
        out.g1_redo = fml(sh, 1, 2, 4, 1);
        api.undo(); await sleep(400);
        out.g3 = await run("move-region", { source: "J1:J2", target: "E2:E3", overwrite: true }); await sleep(250);
        out.g3_after = { e: fml(sh, 1, 4, 2, 1), j: fml(sh, 0, 9, 2, 1) };
        api.undo(); await sleep(400);
        out.g3_undo = { e: fml(sh, 1, 4, 2, 1), j: fml(sh, 0, 9, 2, 1) };
        out.g11a = await run("copy-range", { source: "A1:B2", target: "F7", what: "all" }); await sleep(200);
        out.g11b = await run("move-region", { source: "F7:G8", target: "H7", overwrite: true }); await sleep(200);
        out.g11_merges = merges(sh); out.g11_grid = fml(sh, 0, 0, 9, 9);
        api.undo(); await sleep(300); api.undo(); await sleep(300);
        out.g11_undo_merges = merges(sh); out.g11_undo_grid = fml(sh, 0, 0, 9, 9);
        return out;
        '''
        out = page(body, rows=30, cols=12, cells=[["t1", "t2"], ["x", "y"]], merges=("A1:B1",))
        show("G1/G3/G11 撤销链路", out)

    def test_move_rows_cols_undo_keeps_sizes(self, page):
        body = COMMON + r'''
        sh.setColumnWidth(0, 200); sh.setColumnWidth(2, 160); sh.setRowHeight(1, 40);
        await sleep(250);
        const before = { d: fml(sh, 0, 0, 5, 4), w: [sh.getColumnWidth(0), sh.getColumnWidth(2)], h: [sh.getRowHeight(0), sh.getRowHeight(1)] };
        const r1 = await run("move-region", { by: "rows", source: "2:2", target: "5:5" }); await sleep(250);
        const afterRows = { r1, d: fml(sh, 0, 0, 5, 4), h: [sh.getRowHeight(0), sh.getRowHeight(1), sh.getRowHeight(2), sh.getRowHeight(3)] };
        api.undo(); await sleep(300);
        const undoRows = { d: fml(sh, 0, 0, 5, 4), h: [sh.getRowHeight(0), sh.getRowHeight(1)] };
        const r2 = await run("move-region", { by: "cols", source: "C:C", target: "A:A" }); await sleep(250);
        const afterCols = { r2, d: fml(sh, 0, 0, 3, 4), w: [sh.getColumnWidth(0), sh.getColumnWidth(2)] };
        api.undo(); await sleep(300);
        const undoCols = { d: fml(sh, 0, 0, 3, 4), w: [sh.getColumnWidth(0), sh.getColumnWidth(2)] };
        return { before, afterRows, undoRows, afterCols, undoCols };
        '''
        out = page(body, rows=30, cols=12, cells=GRID5)
        show("X3 move rows/cols 后撤销：行高列宽一起还原", out)

    def test_values_ready_at_scale_and_perf(self, page):
        body = COMMON + r'''
        const timed = async (task, params) => { const t0 = performance.now(); const r = await run(task, params); return { r, ms: Math.round(performance.now() - t0) }; };
        const out = {};
        out.clear20000 = await timed("clear-range", { range: "B2:U1001", what: "all" }); api.undo(); await sleep(300);
        out.copy20000 = await timed("copy-range", { source: "B2:U1001", target: "B1010", what: "all" }); api.undo(); await sleep(300);
        out.formulaWrite = await timed("formula-write", { range: "W2:W5000", formula: "=B2*2" });
        out.copyValues = await timed("copy-range", { source: "W2:W5000", target: "W2:W5000", what: "values" });
        await sleep(200);
        const w = sh.getRange(1, 22, 4999, 1).getCellDatas();
        let empty = 0, stillFormula = 0; for (const row of w) { const c = row[0]; if (!c || c.v === null || c.v === undefined) empty++; if (c && c.f) stillFormula++; }
        out.valuesCheck = { empty, stillFormula };
        out.shiftBand = await timed("shift-range", { range: "D2:G2", op: "insert" });
        out.rowsAfterShift = sh.getMaxRows();
        const t0 = performance.now(); api.undo(); await sleep(100); out.undoShiftMs = Math.round(performance.now() - t0);
        out.autofill2to5000 = await timed("autofill-range", { source: "Y1:Y2", target: "Y1:Y5000" });
        out.moveRows2000 = await timed("move-region", { by: "rows", source: "2:2000", target: "4001:4001" });
        return out;
        '''

        def _row(i):
            if i == 0:
                return ["h%d" % j for j in range(21)] + [None, None, None] + [1]
            r = [i] * 21 + [None, None, None]
            return r + [2] if i == 1 else r
        out = page(body, rows=5200, cols=30, cells=[_row(i) for i in range(0, 5001)])
        show("D6 大区域性能 + 刚写完的 4999 个公式立刻原地贴值", out)

    def test_ops_on_pivot_fixture_then_undo_all(self, page):
        body = r'''
        const colName = (n) => { let x = n + 1, s2 = ''; while (x > 0) { s2 = String.fromCharCode(65 + (x - 1) % 26) + s2; x = Math.floor((x - 1) / 26); } return s2; };
        const a1Cell = (r, c) => colName(c) + (r + 1);
        const bytes = new Uint8Array(await (await fetch('/test-assets/pivot/current/F1-current.xlsx')).arrayBuffer());
        const snap = await S.xlsxToSnapshot(bytes);
        await S.loadSnapshot(snap, 'F1-current.xlsx', null);
        await sleep(1800);
        const wb2 = api.getActiveWorkbook();
        const hash = (s) => { const d = s.getDataRange?.()?.getRange?.(); if (!d) return ''; return fml(s, d.startRow, d.startColumn, d.endRow - d.startRow + 1, d.endColumn - d.startColumn + 1).join('|'); };
        const sheets = wb2.getSheets();
        const before = {}; for (const s of sheets) before[s.getSheetName()] = hash(s);
        const out = { sheets: sheets.map(s => s.getSheetName()), ops: {} };
        for (const s of sheets) {
          const nm = s.getSheetName(); const d = s.getDataRange()?.getRange?.(); if (!d) continue;
          const R0 = d.startRow, C0 = d.startColumn;
          out.ops[nm] = {};
          out.ops[nm].clearContent = await run("clear-range", { sheet: nm, range: a1Cell(R0 + 1, C0), what: "content" });
          out.ops[nm].copy = await run("copy-range", { sheet: nm, source: a1Cell(R0, C0), target: a1Cell(R0 + 2, C0 + 1), what: "all" });
          out.ops[nm].autofill = await run("autofill-range", { sheet: nm, source: a1Cell(R0, C0), target: a1Cell(R0, C0) + ':' + a1Cell(R0 + 1, C0), applyType: "copy" });
          out.ops[nm].shiftInsert = await run("shift-range", { sheet: nm, range: a1Cell(R0 + 1, C0), op: "insert" });
          out.ops[nm].moveCells = await run("move-region", { sheet: nm, source: a1Cell(R0 + 1, C0 + 1), target: a1Cell(R0 + 3, C0 + 2) });
          out.ops[nm].moveRows = await run("move-region", { sheet: nm, by: "rows", source: (R0 + 3) + ':' + (R0 + 3), target: (R0 + 1) + ':' + (R0 + 1) });
        }
        out.undos = S.undoProbe().status.undos;
        let n = 0; while (S.undoProbe().status.undos > 0 && n < 40) { api.undo(); await sleep(80); n++; }
        const after = {}; for (const s of wb2.getSheets()) after[s.getSheetName()] = hash(s);
        out.undos_done = n; out.restored = Object.keys(before).every(k => before[k] === after[k]);
        return out;
        '''
        out = page(body, rows=10, cols=6, cells=[["h"]])
        show("H1 透视夹具工作簿上五条指令 + 全部撤销", out)
