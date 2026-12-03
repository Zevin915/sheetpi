#!/usr/bin/env python3
"""AI 任务 × 大表：把常见任务逐个在 6000 行的表上直接执行（不经过模型），量耗时、找出会卡死页面的任务。

背景：2026-11-24 用真实模型在 6000 行的表上提问时，页面卡死 14 分钟以上；同一问题换个会话重跑却 9 秒完成。
模型走哪条路有随机性，所以这里不依赖模型：用 S.runTask（与侧栏调用的是同一个函数）把任务目录里
可能落在一张大表上的任务逐个执行并计时。哪个任务让探针“连接超时”，问题就在它的实现里。

运行（在 sheetpi 目录下；需要 dev server 已启动；不调用模型、不消耗额度）：
    PROBE_WS_TIMEOUT=90 .venv/bin/python3 audit-tools/probes/probe_big_table_tasks.py            # 全部
    PROBE_WS_TIMEOUT=90 .venv/bin/python3 audit-tools/probe_big_table_tasks.py T03_summary        # 单个
每个任务应当单独在一个浏览器会话里跑（循环调用本脚本、每次传一个任务名）：页面一旦卡死，
同一会话里后面的探针都会跟着超时。PROBE_WS_TIMEOUT 是单次浏览器调用的超时秒数。
"""
import json, sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run, WORK

ROWS = int(os.environ.get("BIG_ROWS", "6000"))

# (探针名, 任务 id, 参数)
TASKS = [
    ("T01_describe", "describe", {"sheet": "Sheet1", "range": "A1:B6001"}),
    ("T02_sql_query", "sql-query", {"sheet": "Sheet1", "range": "A1:B6001", "sql": "SELECT 类别, COUNT(*) AS n, SUM(金额) AS s FROM data GROUP BY 类别"}),
    ("T03_summary", "summary", {"sheet": "Sheet1", "range": "A1:B6001", "rowFields": ["类别"], "values": [{"field": "金额", "agg": "sum"}]}),
    ("T04_sort", "sort", {"sheet": "Sheet1", "range": "A1:B6001", "direction": "desc"}),
    ("T05_conditional_format", "conditional-format", {"sheet": "Sheet1", "range": "B2:B6001", "action": "highRed"}),
    ("T06_filter_on", "filter-on", {"sheet": "Sheet1", "range": "A1:B6001"}),
    ("T07_freeze", "freeze", {"sheet": "Sheet1", "rows": 1}),
    ("T08_format_style", "format-style", {"sheet": "Sheet1", "range": "A1:B6001", "style": {"bold": True}}),
    ("T09_dedup_mark", "dedup", {"sheet": "Sheet1", "range": "A1:B6001"}),
    ("T10_dedup_remove", "dedup", {"sheet": "Sheet1", "range": "A1:B6001", "remove": True}),
    ("T11_group", "group", {"action": "create", "kind": "row", "start": 1, "count": 6000}),
    ("T12_chart", "chart-create", {"sheet": "Sheet1", "range": "A1:B6001", "kind": "bar", "title": "t"}),
    ("T13_scroll_to", "scroll-to", {"sheet": "Sheet1", "range": "A1:B6001"}),
    ("T14_find", "find", {"sheet": "Sheet1", "range": "A1:B6001", "query": "k1"}),
    ("T15_formula_evaluate", "formula-evaluate", {"sheet": "Sheet1", "formula": "=SUM(B2:B6001)"}),
    ("T16_text2num", "text2num", {"sheet": "Sheet1", "range": "B2:B6001"}),
    ("T17_beautify", "beautify", {"sheet": "Sheet1", "range": "A1:B6001"}),
    ("T18_formula_write", "formula-write", {"sheet": "Sheet1", "range": "C2:C6001", "formula": "=B2*2"}),
    # 整列引用的公式（A:A / B:B）：模型自查时容易写出这种形式
    ("T19_fe_sum_whole_column", "formula-evaluate", {"sheet": "Sheet1", "formula": "=SUM(B:B)"}),
    ("T20_fe_counta_whole_column", "formula-evaluate", {"sheet": "Sheet1", "formula": "=COUNTA(A:A)"}),
    ("T21_fe_countif_whole_column", "formula-evaluate", {"sheet": "Sheet1", "formula": "=COUNTIF(A:A,\"k1\")"}),
    ("T22_fe_sumif_whole_column", "formula-evaluate", {"sheet": "Sheet1", "formula": "=SUMIF(A:A,\"k0\",B:B)"}),
    ("T23_fw_sumif_whole_column", "formula-write", {"sheet": "Sheet1", "range": "D1", "formula": "=SUMIF(A:A,\"k0\",B:B)"}),
    ("T24_fe_sumif_bounded", "formula-evaluate", {"sheet": "Sheet1", "formula": "=SUMIF(A2:A6001,\"k0\",B2:B6001)"}),
    ("T27_format_style_whole_columns", "format-style", {"sheet": "Sheet1", "range": "A:B", "style": {"bold": True}}),
    ("T28_resize_all_columns", "resize", {"target": "col", "range": "all", "size": 8}),
    ("T29_insert_rows", "rows-cols", {"action": "insert-rows", "index": 1, "count": 6000}),
]

# 不走任务目录、由模型直接调用的工具（S.agentRun）
TOOLS = [
    ("T25_screenshot_viewport", "screenshot", {"target": "viewport", "purpose": "探针"}),
    ("T26_screenshot_chart", "screenshot", {"target": "chart", "purpose": "探针"}),
]


def _make(name, entry, call_id, params):
    def _():
        last = ROWS + 1
        p = json.dumps(params, ensure_ascii=False).replace("6001", str(last)).replace("6000", str(ROWS))
        return r"""
const cells = { 0: { 0: C('类别'), 1: C('金额') } }; for (let r = 1; r <= %d; r++) cells[r] = { 0: C('k' + (r %% 3)), 1: C(1) };
const sh = await load(cells, 'BigTask', { rows: %d }); await sleep(800);
const params = %s;
const t0 = performance.now();
const r = await S.%s('%s', params);
const ms = Math.round(performance.now() - t0);
// 任务返回之后，页面可能才开始做重活（渲染等）：量之后 3 秒内主线程的最长停顿
let maxStall = 0; let lastT = performance.now(); const until = lastT + 3000;
while (performance.now() < until) { await sleep(50); const now = performance.now(); maxStall = Math.max(maxStall, now - lastT - 50); lastT = now; }
const s = JSON.stringify(r);
return { task: '%s', rows: %d, ms, maxStallAfterMs: Math.round(maxStall), result: s.length > 500 ? s.slice(0, 500) + '…（共 ' + s.length + ' 字符）' : r, after: { lastRow: sh.getLastRow() } };
""" % (ROWS, ROWS + 1000, p, entry, call_id, name, ROWS)
    PROBES[name] = _


for _name, _task, _params in TASKS:
    _make(_name, "runTask", _task, _params)
for _name, _tool, _params in TOOLS:
    _make(_name, "agentRun", _tool, _params)

if __name__ == "__main__":
    run(PROBES)
