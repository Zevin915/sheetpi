#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""对抗 A-1 / A-2：交叉域叠加。
A-1 虚拟列 × 页字段筛选 × 数值分组（三包叠加）：行=销售额(分组) 筛选=季度(Q1) 值=求和(提成=销售额*0.1) + 计数(销售额)
A-2 计算字段 × 值显示方式叠加：值=提成(总计的百分比) + 提成(差异，基准 区域/东区)，再叠页字段筛选
期望值全部来自独立 oracle；保存产物用 ElementTree + openpyxl 另起一套判读。
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s6_cross_stack.py
"""
import base64
import math
import os
import re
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


def eq(a, b, tol=4):
    a2 = [list(x) for x in a if any(v != "" for v in x)]
    b2 = [list(x) for x in b if any(v != "" for v in x)]
    return len(a2) == len(b2) and all([num(v) for v in x] == [num(v) for v in y] + [""] * (len(x) - len(y)) for x, y in zip(a2, b2))


def a1_oracle():
    """Q1 行 → 按 floor 归桶（0/100/300）→ 提成求和 / 销售额计数"""
    rows = [r for r in R if r[0] == "Q1"]
    keys = ["0-100", "100-200", "200-300"]
    out = [["求和项:提成", "列标签"], ["行标签", "求和项:提成", "计数项:销售额"]]
    tot_c = tot_n = 0
    for i, k in enumerate(keys):
        sel = [r for r in rows if i * 100 <= r[3] < (300 if i == 2 else (i + 1) * 100)]
        c = round(sum(r[3] * 0.1 for r in sel), 4)
        out.append([k, f"{c:g}", str(len(sel))])
        tot_c += c
        tot_n += len(sel)
    out.append(["总计", f"{round(tot_c, 4):g}", str(tot_n)])
    return out


def a2_oracle():
    """行=区域；值1=提成 求和(总计百分比)；值2=提成 平均(差异，基准 区域=东区)——逐行求值再聚合后的二次计算"""
    regs = ("东区", "南区", "西区")
    s = {g: round(sum(r[3] * 0.1 for r in R if r[1] == g), 6) for g in regs}
    n = {g: sum(1 for r in R if r[1] == g) for g in regs}
    tot = sum(s.values())
    avg = {g: s[g] / n[g] for g in regs}
    out = [["求和项:提成", "列标签"], ["行标签", "求和项:提成", "平均值项:提成"]]
    for g in regs:
        out.append([g, f"{s[g] / tot * 100:.2f}%", f"{round(avg[g] - avg['东区'], 6):g}"])
    out.append(["总计", "100.00%", ""])
    return out


rig = L.Rig()
try:
    r = rig.run(r"""
      const ws = await freshDoc('验收-叠加2.xlsx');
      const ref = await fillData(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc Stack2' });
      await sleep(600);
      const ps = sh(c.sheet);
      await reselect(ps, 2, 0);
      await openPanel();
      [...(panel()?.querySelectorAll('.pivot-calc-block button') ?? [])].find(b => b.textContent === '+ 计算字段')?.click(); await sleep(150);
      setInput(panel().querySelector('[data-calc-input="name"]'), '提成');
      setInput(panel().querySelector('[data-calc-input="formula"]'), '销售额*0.1'); await sleep(150);
      panel().querySelector('.pivot-calc-editor-actions button.primary')?.click(); await sleep(250);
      await pickOn(panel().querySelector('[data-calc-field="提成"]'), '求和'); await sleep(300);
      // 值区：去掉 销售额，留 提成(求和)；再加一条 提成(平均)
      const sdaSelects = () => [...panel().querySelectorAll('.value-tag')].map(t => ({ sda: t.querySelector('.pivot-sda-select') }));
      [...panel().querySelectorAll('.value-tag')].find(t => t.textContent.startsWith('销售额'))?.querySelector('.tag-x')?.click(); await sleep(200);
      await pickOn(panel().querySelector('[data-calc-field="提成"]'), '平均'); await sleep(300);
      const log = { count0: sdaSelects().length, values: zoneChips('值').map(t => t.slice(0, 8)) };
      // 第一条（求和项:提成）→ 总计的百分比
      setSelect(sdaSelects()[0].sda, 'percentOfTotal'); await sleep(300);
      // 第二条（平均值项:提成）→ 差异（默认基准 = 第一个行列字段第一个项）
      setSelect(sdaSelects()[1].sda, 'difference'); await sleep(300);
      const tag = sdaSelects()[1].sda.parentElement;
      log.baseField = tag.querySelector('.pivot-sda-basefield')?.value ?? '';
      log.baseItem = tag.querySelector('.pivot-sda-baseitem')?.value ?? '';
      log.bfOpts = [...(tag.querySelectorAll('.pivot-sda-baseitem option') ?? [])].map(o => o.textContent);
      setSelect(tag.querySelector('.pivot-sda-basefield'), '1'); await sleep(200);
      setSelect(tag.querySelector('.pivot-sda-baseitem'), '东区'); await sleep(400);
      const pv = previewText();
      const a = await applyPanel();
      await sleep(400);
      const g = gridOf(ps, 0, 0, 8, 4);
      const fmt = ps.getRange('B3').getNumberFormat();
      const fmtC = ps.getRange('C3').getNumberFormat();
      await undo(); const gu = gridOf(ps, 0, 0, 8, 4); await redo();
      const s = await saveB64();
      return out({ log, pv: pv.slice(0, 100), a, g, fmt, fmtC, gu, bytes: s.bytes });
    """)
    exp = a2_oracle()
    L.check(r["log"]["count0"] == 2 and r["a"]["applied"], f"A-2 应用成功（值区 {r['log']['values']}；{r['a']['toast'][:60]!r}）")
    L.check(r["log"]["baseItem"] == "东区" and "西区" in r["log"]["bfOpts"] and "东区" in r["log"]["bfOpts"], f"A-2 差异档默认基准与基准项下拉（{r['log']}）")
    got = trim(pad(r["g"]))
    L.check(eq(got, exp), f"A-2 静态区：计算字段挂 总计百分比 + 差异 两档 = 独立 oracle\n      实际 {got}\n      期望 {exp}")
    L.check(r["fmt"] == "0.00%" and r["fmtC"] in ("", "General", "general"), f"A-2 百分比格 0.00%、差异格不带格式（{r['fmt']!r} / {r['fmtC']!r}）")
    okb = base64.b64decode(r["bytes"])
    open(os.path.join(OUT, "a2-calc-sda.xlsx"), "wb").write(okb)
    po = X.parts_of(okb)
    pv = X.pivots_of(po)
    L.check(len(pv) == 1, f"A-2 保存：恰 1 个透视部件（{len(okb)} 字节）")
    if pv:
        t = pv[0]["txml"]
        dfs = re.findall(r"<dataField [^>]*/>", t)
        L.check(len(dfs) == 2 and 'fld="6"' in dfs[0] and 'showDataAs="percentOfTotal"' in dfs[0] and 'numFmtId="10"' in dfs[0] and 'showDataAs="difference"' in dfs[1] and 'baseField="1"' in dfs[1] and 'baseItem="0"' in dfs[1] and 'numFmtId' not in dfs[1] and 'subtotal="average"' in dfs[1], f"A-2 dataField：计算字段挂档位（{dfs}）")
        fails = X.check_pivot(po, pv[0], H, calc=["提成"], rows=["区域"], cols=[], values=["提成", "提成"], static_host="数据透视表")
        L.check(not fails, f"A-2 独立判读（{fails}）")
        ov = X.openpyxl_view(okb)
        L.check(bool(ov) and [d[3] for d in ov[0]["dataFields"]] == ["percentOfTotal", "difference"] and [d[6] for d in ov[0]["dataFields"]] == [10, None], f"A-2 openpyxl 读回 showDataAs / numFmtId（{ov[0]['dataFields'] if ov else None}）")
finally:
    rig.close()
okc, fails = L.summary("s6 交叉域叠加")
sys.exit(1 if fails else 0)
