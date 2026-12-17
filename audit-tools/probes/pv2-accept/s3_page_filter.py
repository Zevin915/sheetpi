#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""主路径③：页字段筛选——选 Q1 → 总计变 → 撤销 / 重做；面板筛选区下拉 → 应用；保存解包 pageField@item。
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s3_page_filter.py
"""
import base64
import os
import re
import sys

sys.path.insert(0, os.path.dirname(__file__))
import pvlib as L  # noqa: E402
import xlsxutil as X  # noqa: E402

OUT = "temp/verify-pv2/out/browser"
R = L.RAW
H = L.HEADER
REG = ("东区", "南区", "西区")


def rows_of(sel=None):
    rows = [r for r in R if (sel is None or r[0] in (sel if isinstance(sel, (list, tuple)) else [sel]))]
    out = []
    for g in REG:
        sub = [r for r in rows if r[1] == g]
        if sub:
            out.append([g, str(sum(x[3] for x in sub))])
    out.append(["总计", str(sum(x[3] for x in rows))])
    return out


def pad(g, n=4):
    return [[("" if v is None else str(v)) for v in row[:n]] + [""] * (n - len(row[:n])) for row in g]


def trim(g):
    """去尾部的全空行；页字段表第 2 行本来就是空的，不能一并去掉"""
    g = [row[:2] for row in g]
    while g and all(v == "" for v in g[-1]):
        g.pop()
    return g


rig = L.Rig()
try:
    r = rig.run(r"""
      const ws = await freshDoc('验收-页字段.xlsx');
      const ref = await fillData(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], filters: ['季度'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc Page' });
      await sleep(600);
      const ps = sh(c.sheet);
      const snap = () => gridOf(ps, 0, 0, 8, 3);
      const created = c.created;
      const top = [D(ps, 'A1'), D(ps, 'B1'), D(ps, 'C1'), D(ps, 'A2'), D(ps, 'B2'), D(ps, 'A3'), D(ps, 'B3')];
      const all1 = snap();
      // 画布下拉：选页字段值格 B1
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      const came = await waitBar();
      const selEl = await waitPageSel();
      const hasSel = !!selEl;
      const opts = [...(selEl?.querySelectorAll('option') ?? [])].map(o => o.textContent);
      setSelect(selEl, 'Q1');
      const t1 = await waitToast('已更新透视表', 40);
      const q1 = snap();
      const pageQ1 = [D(ps, 'A1'), D(ps, 'B1')];
      await undo();
      const u1 = snap(); const pageU = [D(ps, 'B1')];
      await redo();
      const r1 = snap(); const pageR = [D(ps, 'B1')];
      // 面板筛选区下拉 → Q2 → 应用
      ps.setActiveRange(ps.getRange(2, 0, 1, 1)); await waitBar();
      await openPanel();
      const fsel = panel()?.querySelector('select.pivot-filter-select');
      const fopts = [...(fsel?.querySelectorAll('option') ?? [])].map(o => o.textContent);
      setSelect(fsel, 'Q2'); await sleep(400);
      const draftSame = JSON.stringify(snap()) === JSON.stringify(r1);
      const pv = previewText();
      const a = await applyPanel();
      const q2 = snap();
      const pageQ2 = [D(ps, 'A1'), D(ps, 'B1')];
      // 画布下拉回 (全部)
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      setSelect(await waitPageSel(), '');
      await sleep(600);
      const all2 = snap(); const pageAll = [D(ps, 'B1')];
      // 再选 Q1 后保存
      setSelect(await waitPageSel(), 'Q1');
      await sleep(700);
      await waitToast('已更新透视表', 40); await sleep(300);
      const saved = await saveB64();
      return out({ created, top, all1, came, hasSel, opts, t1, q1, pageQ1, u1, pageU, r1, pageR, fopts, draftSame, pv: pv.slice(0, 60), a, q2, pageQ2, all2, pageAll, bytes: saved.bytes, toasts: saved.toasts });
    """)
    L.check(r["top"][:2] == ["季度", "(全部)"] and r["top"][2:5] == ["", "", ""] and r["top"][5] == "行标签", f"带页字段建表：页行 A1/B1 = 季度 / (全部)，C1 与第 2 行空，结果区从 A3 起（{r['top']}；回执 name={r['created']!r}）")
    L.check(trim(pad(r["all1"]))[3:] == rows_of(None), f"初始 (全部) 静态区 = oracle（{trim(pad(r['all1']))}）")
    L.check(r["came"] and r["hasSel"], "选页字段值格 B1：工具条带页字段下拉")
    L.check(r["opts"] == ["(全部)", "Q1", "Q2", "Q3", "Q4"], f"下拉选项 = (全部) + 源列去重标签（{r['opts']}）")
    L.check("已更新透视表" in r["t1"], f"画布下拉选 Q1 即应用（{r['t1'][:60]!r}）")
    L.check(trim(pad(r["q1"]))[3:] == rows_of("Q1") and r["pageQ1"] == ["季度", "Q1"], f"选 Q1：总计 395、页值格 = Q1（{trim(pad(r['q1']))} / {r['pageQ1']}）")
    L.check(trim(pad(r["u1"]))[3:] == rows_of(None) and r["pageU"] == ["(全部)"], f"撤销一步：回 (全部) 与 1515（{trim(pad(r['u1']))} / {r['pageU']}）")
    L.check(trim(pad(r["r1"]))[3:] == rows_of("Q1") and r["pageR"] == ["Q1"], "重做：回 Q1")
    L.check(r["fopts"] == ["(全部)", "Q1", "Q2", "Q3", "Q4"], f"面板筛选区芯片下拉选项（{r['fopts']}）")
    L.check(r["draftSame"] and "80" in r["pv"], f"面板草稿：画布不动、预览按 Q2 重算（预览 {r['pv']!r}）")
    L.check(r["a"]["applied"], f"应用成功（{r['a']['toast'][:60]!r}）")
    L.check(trim(pad(r["q2"]))[3:] == rows_of("Q2") and r["pageQ2"] == ["季度", "Q2"], f"面板选 Q2 应用：总计 435、页值格 = Q2（{trim(pad(r['q2']))}）")
    L.check(trim(pad(r["all2"]))[3:] == rows_of(None) and r["pageAll"] == ["(全部)"], f"下拉回 (全部)：总计 1515（{trim(pad(r['all2']))} / {r['pageAll']}）")
    okb = base64.b64decode(r["bytes"])
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, "s3-page-Q1.xlsx"), "wb").write(okb)
    po = X.parts_of(okb)
    pv = X.pivots_of(po)
    L.check(len(pv) == 1, f"保存：恰 1 个透视部件（{len(okb)} 字节；toast {r['toasts'][:1]}）")
    if pv:
        t = pv[0]["txml"]
        fails = X.check_pivot(po, pv[0], H, rows=["区域"], cols=[], values=["销售额"], page="季度", page_item="Q1", static_host="数据透视表")
        L.check(not fails, f"独立判读：pageField@fld=季度、@item→Q1、轴下标与静态区（{fails}）")
        loc = re.search(r'location ref="([^"]*)"', t).group(1)
        L.check(loc == "A3:B6", f"location ref 不含页行（{loc}）")
        sv = trim(X.sheet_values(okb, "数据透视表", 8, 4))
        L.check(sv[0][:2] == ["季度", "Q1"] and sv[1][:2] == ["", ""] and sv[3:] == rows_of("Q1"), f"产物静态区：页行在 ref 上方两行横排、第 2 行空、结果区与 oracle 一致（{sv[:4]}）")
        ov = X.openpyxl_view(okb)
        L.check(bool(ov) and ov[0]["pageFields"] == [(0, 0)] and ov[0]["rowFields"] == [1] and ov[0]["location"] == "A3:B6", f"openpyxl 读回 pageFields/rowFields/location（{ov}）")
finally:
    rig.close()
okc, fails = L.summary("s3 页字段筛选")
sys.exit(1 if fails else 0)
