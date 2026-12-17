#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""对抗 A-1：虚拟列 × 页字段筛选 × 数值分组（PV2-7 × PV2-5 × PV2-8 三包叠加）。
行=销售额(分组 0/100/300) 筛选=季度(Q1) 值=求和(提成=销售额*0.1) + 计数(销售额)；期望值来自独立 oracle；
保存产物用 ElementTree + openpyxl 另起一套判读。
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s6a_stack3.py
"""
import base64
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import pvlib as L  # noqa: E402
import xlsxutil as X  # noqa: E402

OUT = "temp/verify-pv2/out/browser"
H = L.HEADER
R = L.RAW


def pad(g, n=4):
    return [[("" if v is None else str(v)) for v in row[:n]] + [""] * (n - len(row[:n])) for row in g]


def trim(g):
    g = [list(row) for row in g]
    while g and all(v == "" for v in g[-1]):
        g.pop()
    last = max((i for row in g for i, v in enumerate(row) if v != ""), default=-1)
    return [row[: last + 1] for row in g]


def num(s):
    try:
        return round(float(str(s).replace(",", "")), 4)
    except Exception:
        return str(s)


def eq(a, b):
    a2 = [list(x) for x in a if any(v != "" for v in x)]
    b2 = [list(x) for x in b if any(v != "" for v in x)]
    return len(a2) == len(b2) and all([num(v) for v in x] == [num(v) for v in y] + [""] * (len(x) - len(y)) for x, y in zip(a2, b2))


def a1_oracle():
    """Q1 行 → 按 floor 归桶（0/100/300）→ 提成求和 / 销售额计数"""
    rows = [r for r in R if r[0] == "Q1"]
    keys = ["0-100", "100-200", "200-300"]
    # 值序 = [计数项:销售额, 求和项:提成]；桶定义取自全量源（>300 桶在 Q1 过滤下是空桶行，Excel 同款）
    out = [["季度", "Q1"], ["", ""], ["计数项:销售额", "列标签"], ["行标签", "计数项:销售额", "求和项:提成"]]
    tot_c = tot_n = 0
    for i, k in enumerate(keys + [">300"]):
        sel = [r for r in rows if (i * 100 <= r[3] < (300 if i == 2 else (i + 1) * 100) if i < 3 else r[3] > 300)]
        c = round(sum(r[3] * 0.1 for r in sel), 4)
        out.append([k, str(len(sel)), f"{c:g}"])
        tot_c += c
        tot_n += len(sel)
    out.append(["总计", str(tot_n), f"{round(tot_c, 4):g}"])
    return out


rig = L.Rig()
try:
    r = rig.run(r"""
      const ws = await freshDoc('验收-叠加.xlsx');
      const ref = await fillData(ws);
      const srcName = ws.getSheetName();
      const c1 = await S.runTask('pivot-create', { sheet: srcName, range: ref, rows: ['销售额'], filters: ['季度'], values: [{ field: '销售额', agg: 'count' }], name: 'Acc Stack1' });
      await sleep(600);
      const ps = sh(c1.sheet);
      const top1 = [D(ps, 'A1'), D(ps, 'B1')];
      await reselect(ps, 2, 0);
      await openPanel();
      chipEl('销售额').click(); await sleep(300);
      popBtn('数值分组…')?.click(); await sleep(300);
      setInput(document.querySelector('[data-testid="pivot-group-start"]'), '0');
      setInput(document.querySelector('[data-testid="pivot-group-step"]'), '100');
      setInput(document.querySelector('[data-testid="pivot-group-end"]'), '300');
      document.querySelector('[data-testid="pivot-group-apply"]')?.click(); await sleep(400);
      setSelect(panel().querySelector('select.pivot-filter-select'), 'Q1'); await sleep(300);
      [...(panel()?.querySelectorAll('.pivot-calc-block button') ?? [])].find(b => b.textContent === '+ 计算字段')?.click(); await sleep(150);
      setInput(panel().querySelector('[data-calc-input="name"]'), '提成');
      setInput(panel().querySelector('[data-calc-input="formula"]'), '销售额*0.1'); await sleep(150);
      panel().querySelector('.pivot-calc-editor-actions button.primary')?.click(); await sleep(250);
      await pickOn(panel().querySelector('[data-calc-field="提成"]'), '求和'); await sleep(500);
      const pv1 = previewText();
      const a1 = await applyPanel();
      await sleep(400);
      const g1 = gridOf(ps, 0, 0, 12, 4);
      await undo(); const g1u = gridOf(ps, 0, 0, 12, 4);
      await redo(); const g1r = gridOf(ps, 0, 0, 12, 4);
      // 改源后单表刷新：Q1 的第一条 120→220（落到 200-300 桶）
      sh(srcName).getRange('D2').setValue(220); await sleep(300);
      ps.setActiveRange(ps.getRange(3, 0, 1, 1)); await waitBar();
      barBtn('刷新')?.click();
      const tRefresh = await waitToast('刷新', 40);
      await sleep(500);
      const g1f = gridOf(ps, 0, 0, 12, 4);
      const s1 = await saveB64();
      return out({ top1, pv1: pv1.slice(0, 90), a1, g1, g1u, g1r, tRefresh, g1f, bytes1: s1.bytes });
    """)
    exp1 = a1_oracle()
    L.check(r["top1"] == ["季度", "(全部)"], f"建表：页行（{r['top1']}）")
    L.check(r["a1"]["applied"], f"一次应用同时带上 分组 + 页字段选中 + 计算字段（{r['a1']['toast'][:60]!r}）")
    got1 = trim(pad(r["g1"]))
    L.check(eq(got1, exp1), f"静态区 = 独立 oracle（Q1 过滤 → 分桶 → 虚拟列逐行求值再聚合；>300 是全量源定义的空桶行）\n      实际 {got1[4:]}\n      期望 {exp1[4:]}")
    L.check(r["g1"][0][1] == "Q1", f"页值格 = Q1（{r['g1'][0][:2]}）")
    L.check(trim(pad(r["g1r"])) == got1, "重做：回叠加态")
    R2 = [(r_[0], r_[1], r_[2], 220 if i == 0 else r_[3], r_[4], r_[5]) for i, r_ in enumerate(R)]
    rows_q1 = [x for x in R2 if x[0] == "Q1"]
    exp_f = []
    for i, k in enumerate(["0-100", "100-200", "200-300", ">300"]):
        sel = [x for x in rows_q1 if (i * 100 <= x[3] < (300 if i == 2 else (i + 1) * 100) if i < 3 else x[3] > 300)]
        exp_f.append([k, str(len(sel)), str(round(sum(x[3] * 0.1 for x in sel), 4))])
    got_f = [[x[0], str(num(x[1])), str(num(x[2]))] for x in trim(pad(r["g1f"]))[4:8]]
    L.check(got_f == [[x[0], str(num(x[1])), str(num(x[2]))] for x in exp_f], f"改源后工具条单表刷新仍按 叠加态 重算（{got_f}；期望 {exp_f}；toast {r['tRefresh'][:40]!r}）")
    okb = base64.b64decode(r["bytes1"])
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, "a1-stack.xlsx"), "wb").write(okb)
    po = X.parts_of(okb)
    pv = X.pivots_of(po)
    L.check(len(pv) == 1, f"保存：恰 1 个透视部件（{len(okb)} 字节）")
    if pv:
        fails = X.check_pivot(po, pv[0], H, calc=["提成"], groups=[("销售额", "row")], rows=["销售额"], cols=[], values=["销售额", "提成"], page="季度", page_item="Q1", static_host="数据透视表")
        L.check(not fails, f"独立判读：字段空间 源6 + 计算1 + 分组1、pageField@item、dataField@fld、rowFields 指追加字段（{fails}）")
        cx = pv[0]["cxml"]
        L.check('cacheFields count="8"' in cx and '<cacheField name="提成" numFmtId="0" formula="销售额*0.1" databaseField="0"/>' in cx and '<cacheField name="销售额2" numFmtId="0">' in cx and '<fieldGroup par="7" base="3">' in cx, "缓存字段三段式顺序：源 → 提成(formula) → 销售额2(fieldGroup par=7 base=3)")
        ov = X.openpyxl_view(okb)
        L.check(bool(ov) and ov[0]["rowFields"] == [7] and ov[0]["pageFields"] == [(0, 0)] and [d[1] for d in ov[0]["dataFields"]] == [3, 6] and ov[0]["fieldGroups"] == [("销售额2", 7, 3, "range")], f"openpyxl 读回（{ov[0] if ov else None}）")
finally:
    rig.close()
okc, fails = L.summary("s6a 虚拟列×筛选×分组")
sys.exit(1 if fails else 0)
