#!/usr/bin/env python3
"""公式正确性：整列引用（A:A / B:B）的条件公式是否算错。

背景：2026-11-24 在 6000 行的表上发现 =COUNTIF(A:A,"k1")、=SUMIF(A:A,"k0",B:B)、=COUNTA(A:A) 都返回 0 且不报错，
同样条件写成有边界的区域（A2:A6001）则正确。这里在一张 6 行的小表上把常见写法逐个算一遍。

每条公式都走两条路径，看结果是否一致：
  1. formula-evaluate 任务（AI 自查用的就是它，在空白格临时计算）；
  2. 用 formula-write 任务写进单元格后读取计算值（用户自己输入公式后的表现）。

运行（在 sheetpi 目录下；需要 dev server 已启动；不调用模型、不消耗额度）：
    .venv/bin/python3 audit-tools/probes/probe_formulas.py
"""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from harness import probe, PROBES, run

FORMULAS = [
    # (公式, 正确结果)
    ("=COUNTA(A:A)", 6), ("=COUNTA(A2:A6)", 5),
    ("=COUNTIF(A:A,\"k0\")", 3), ("=COUNTIF(A2:A6,\"k0\")", 3),
    ("=COUNTIF(A:A,\"k9\")", 0),
    ("=SUMIF(A:A,\"k0\",B:B)", 9), ("=SUMIF(A2:A6,\"k0\",B2:B6)", 9),
    ("=AVERAGEIF(A:A,\"k0\",B:B)", 3),
    ("=COUNTIFS(A:A,\"k0\",B:B,\">1\")", 2),
    ("=SUMIFS(B:B,A:A,\"k1\")", 6),
    ("=SUM(B:B)", 15), ("=COUNT(B:B)", 5), ("=AVERAGE(B:B)", 3), ("=MAX(B:B)", 5), ("=MIN(B:B)", 1),
    ("=SUM(A:A)", 0), ("=COUNT(A:A)", 0),
    ("=SUMPRODUCT((A2:A6=\"k0\")*(B2:B6))", 9),
    ("=MATCH(\"k1\",A:A,0)", 3), ("=VLOOKUP(\"k1\",A:B,2,FALSE)", 2), ("=INDEX(B:B,3)", 2),
    ("=SUMIF($A:$A,\"k0\",$B:$B)", 9),
    ("=SUMIF(A1:A6,\"k0\",B1:B6)", 9),
]


@probe("F01_whole_column_formulas")
def _():
    rows = [("k0", 1), ("k1", 2), ("k0", 3), ("k1", 4), ("k0", 5)]
    cells = {0: {0: {"v": "类别", "t": 1}, 1: {"v": "金额", "t": 1}}}
    for i, (k, v) in enumerate(rows):
        cells[i + 1] = {0: {"v": k, "t": 1}, 1: {"v": v, "t": 2}}
    body = json.dumps(cells, ensure_ascii=False)
    fs = json.dumps([f for f, _ in FORMULAS], ensure_ascii=False)
    return r"""
const sh = await load(%s, 'Formula');
const formulas = %s;
const out = [];
for (const f of formulas) {                                     // 每条公式：先临时求值，再写进 D1 读计算值（读完清空）
  let evaluated = null, evalErr = null;
  try { const r = await S.runTask('formula-evaluate', { formula: f, sheet: 'Sheet1' }); evaluated = r && r.error ? 'error: ' + r.error : (r ? r.value : null); } catch (e) { evalErr = String(e && e.message || e).slice(0, 120); }
  let written = null, writtenDisplay = null, writeErr = null;
  try { const w = await S.runTask('formula-write', { formula: f, range: 'D1', sheet: 'Sheet1' }); if (w && w.error) writeErr = w.error; else { await sleep(250); written = sh.getRange('D1').getValue(); writtenDisplay = sh.getRange('D1').getDisplayValue(); sh.getRange('D1').setValues([[null]]); } } catch (e) { writeErr = String(e && e.message || e).slice(0, 120); }
  out.push({ f, evaluated, evalErr, written, writtenDisplay, writeErr });
}
return { data: { A: ['类别', 'k0', 'k1', 'k0', 'k1', 'k0'], B: ['金额', 1, 2, 3, 4, 5] }, results: out };
""" % (body, fs)


@probe("F02_whole_column_formula_settling")
def _():
    """同一条公式写进单元格后，值是不是先出一个中间结果、稍后才变成正确结果。"""
    return r"""
const cells = { 0: { 0: C('类别'), 1: C('金额') } };
[['k0', 1], ['k1', 2], ['k0', 3], ['k1', 4], ['k0', 5]].forEach((r, i) => { cells[i + 1] = { 0: C(r[0]), 1: C(r[1]) }; });
const sh = await load(cells, 'Settle');
const samples = [];
for (const f of ['=COUNTIF(A:A,"k0")', '=SUMIF(A:A,"k0",B:B)', '=COUNTIF(A2:A6,"k0")', '=SUM(B:B)']) {
  sh.getRange('D1').setFormula(f);
  const t0 = performance.now(); const seq = [];
  for (let i = 0; i < 40; i++) {
    const d = sh.getRange('D1').getDisplayValue(); const v = sh.getRange('D1').getValue();
    const last = seq[seq.length - 1];
    if (!last || last.d !== d || last.v !== v) seq.push({ t: Math.round(performance.now() - t0), d, v });
    await sleep(25);
  }
  samples.push({ f, valueTimeline: seq, settledAtMs: seq.length > 1 ? seq[seq.length - 1].t : 0 });
  sh.getRange('D1').setValues([[null]]); await sleep(200);
}
// 再按“公式验证”任务同样的做法走一遍：写入后每 60ms 看一次，第一个非空值就当结果
const mimic = [];
for (const f of ['=COUNTIF(A:A,"k0")', '=SUMIF(A:A,"k0",B:B)']) {
  sh.getRange('D1').setFormula(f); let got = null; let at = null;
  for (let i = 0; i < 20; i++) { await sleep(60); const d = String(sh.getRange('D1').getDisplayValue() ?? '').trim(); if (d !== '' && d !== '#VALUE!' && d !== '#NAME?') { got = d; at = (i + 1) * 60; break; } }
  await sleep(1500); const final = sh.getRange('D1').getDisplayValue();
  mimic.push({ f, firstNonEmptyValue: got, atMs: at, valueAfter1500ms: final });
  sh.getRange('D1').setValues([[null]]); await sleep(200);
}
return { samples, formulaEvaluateMimic: mimic, expected: { countif: 3, sumif: 9 } };
"""


@probe("F03_scratch_cell_in_column_a")
def _():
    """“公式验证”任务把公式放在 A 列数据下方的空白格里：引用整个 A 列的公式因此引用到自己。"""
    return r"""
const cells = { 0: { 0: C('类别'), 1: C('金额') } };
[['k0', 1], ['k1', 2], ['k0', 3], ['k1', 4], ['k0', 5]].forEach((r, i) => { cells[i + 1] = { 0: C(r[0]), 1: C(r[1]) }; });
const sh = await load(cells, 'ScratchA');
const last = sh.getLastRow(); const scratch = 'A' + (last + 3);                 // 与 formula-evaluate 相同的定位：A 列、数据下方隔一行
const out = [];
for (const f of ['=COUNTIF(A:A,"k0")', '=SUMIF(A:A,"k0",B:B)', '=VLOOKUP("k1",A:B,2,FALSE)', '=SUMIF(A2:A6,"k0",B2:B6)', '=SUM(B:B)']) {
  const row = { f };
  for (const [label, addr] of [['D1（数据区右侧）', 'D1'], [scratch + '（任务用的临时格位置）', scratch], ['C' + (last + 3) + '（同一行、C 列）', 'C' + (last + 3)]]) {
    sh.getRange(addr).setFormula(f); await sleep(350);
    row[label] = { value: sh.getRange(addr).getValue(), display: sh.getRange(addr).getDisplayValue() };
    sh.getRange(addr).setValues([[null]]); await sleep(150);
  }
  out.push(row);
}
return { scratchCell: scratch, results: out, expected: { 'COUNTIF(A:A,"k0")': 3, 'SUMIF(A:A,"k0",B:B)': 9, 'VLOOKUP': 2, 'SUMIF(A2:A6…)': 9, 'SUM(B:B)': 15 } };
"""


if __name__ == "__main__":
    run(PROBES)
