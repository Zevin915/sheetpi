#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""S9 补充取证：
  M1b 草稿只有 页字段选中 + 分组（无计算字段）时「清除该字段」→ 应用是否静默丢掉它们
  M7 会话表（多列）改档加页字段 → 旧表头残留（锚点迁移只覆盖页行的两列）
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s9b_misc_extra.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import pvlib as L  # noqa: E402


def case(body):
    rig = L.Rig()
    try:
        return rig.run(body)
    finally:
        rig.close()


# ---------- M1b ----------
r = case(r"""
  const ws = await freshDoc('验收-M1b.xlsx');
  const ref = await fillData(ws);
  const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc M1b' });
  await sleep(600);
  const ps = sh(c.sheet);
  ps.setActiveRange(ps.getRange(2, 0, 1, 1)); await waitBar(); await openPanel();
  await pickOn(chipEl('产品'), '筛选'); await sleep(300);
  setSelect(panel().querySelector('select.pivot-filter-select'), '甲'); await sleep(200);
  chipEl('销售额').click(); await sleep(300);
  popBtn('数值分组…')?.click(); await sleep(300);
  setInput(document.querySelector('[data-testid="pivot-group-start"]'), '0');
  setInput(document.querySelector('[data-testid="pivot-group-step"]'), '100');
  setInput(document.querySelector('[data-testid="pivot-group-end"]'), '300');
  document.querySelector('[data-testid="pivot-group-apply"]')?.click(); await sleep(400);
  const before = { filterSel: [...panel().querySelectorAll('select.pivot-filter-select')].map(s => s.value), pv: previewText().slice(0, 60) };
  const ok = await pickOn(chipEl('日期'), '清除该字段');
  await sleep(400);
  const after = { filterSel: [...panel().querySelectorAll('select.pivot-filter-select')].map(s => s.value), pv: previewText().slice(0, 60) };
  const applyDisabled = !![...panel().querySelectorAll('.pivot-panel-actions button')].find(b => b.textContent === '应用')?.disabled;
  const a = await applyPanel();
  await sleep(500);
  const g = gridOf(ps, 0, 0, 9, 2);
  return out({ before, ok, after, applyDisabled, a, g });
""")
L.check(r["before"]["filterSel"] == ["甲"], f"M1b 前置：草稿带 页字段选中=甲（预览 {r['before']['pv']!r}）")
L.check(r["after"]["filterSel"] == ["甲"] and "620" in r["after"]["pv"], f"【发现 Y4】对不在任何区的「日期」点「清除该字段」→ 页字段选中 {r['before']['filterSel']}→{r['after']['filterSel']}；应用未拦截（置灰={r['applyDisabled']}）并应用成功 → 表的页字段筛选被静默丢掉（应用后 {[x[:2] for x in r['g'][:5]]}）")

# ---------- M7 多列会话表改档加页字段：旧表头残留 ----------
r = case(r"""
  const ws = await freshDoc('验收-M7.xlsx');
  const ref = await fillData(ws);
  const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], cols: ['季度'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc M7' });
  await sleep(600);
  const ps = sh(c.sheet);
  const g0 = gridOf(ps, 0, 0, 8, 6);
  ps.setActiveRange(ps.getRange(2, 1, 1, 1)); await waitBar(); await openPanel();
  await pickOn(chipEl('产品'), '筛选'); await sleep(300);
  const a = await applyPanel();
  await sleep(600);
  const g1 = gridOf(ps, 0, 0, 10, 6);
  const saved = await saveB64();
  return out({ g0, a, g1, bytes: saved.bytes });
""")
L.check(r["a"]["applied"] and r["g1"][0][:2] == ["产品", "(全部)"] and r["g1"][2][:2] == ["求和项:销售额", "列标签"], f"M7 多列会话表改档加页字段：锚点 A1→A3、页行在上方（{[x[:3] for x in r['g1'][:4]]}）")
L.check(all(v == "" for v in r["g1"][1]), f"【发现 Y7】迁移后第 2 行（原表头第 2 行）应清空——实际残留 {r['g1'][1]}")
okc, fails = L.summary("s9b 补充取证")
sys.exit(1 if fails else 0)
