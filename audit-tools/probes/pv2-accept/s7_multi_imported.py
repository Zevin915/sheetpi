#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""对抗 A-3：多表共存（导入 2 张 + 会话 2 张；过户 + 会话改档 + 全部刷新 + 保存）。A-4 见 s7b。
数据自造：temp/verify-pv2/out/browser/s1-imported-source.xlsx（两张导入透视表 + 同一源表）。
A-3 导入 2 张 + 会话新建 2 张 → 改档 1 张导入（过户）+ 改档 1 张会话 → 全部刷新 → 保存：
    4 张都在、未动的导入表部件逐字节不变、摘旧接新只摘被改的那张。
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s7_multi_imported.py
"""
import base64
import os
import re
import sys

sys.path.insert(0, os.path.dirname(__file__))
import pvlib as L  # noqa: E402
import xlsxutil as X  # noqa: E402

OUT = "temp/verify-pv2/out/browser"
SRC = os.path.join(OUT, "s1-imported-source.xlsx")
H = L.HEADER
R = L.RAW
srcb = open(SRC, "rb").read()
SRC_PARTS = X.parts_of(srcb)
SRC_PV = {X.table_name(p["txml"]): p for p in X.pivots_of(SRC_PARTS)}


def pad(g, n=6):
    return [[("" if v is None else str(v)) for v in row[:n]] + [""] * (n - len(row[:n])) for row in g]


def trim(g, n=6):
    g = [list(row[:n]) + [""] * (n - len(row[:n])) for row in g]
    while g and all(v == "" for v in g[-1]):
        g.pop()
    last = max((i for row in g for i, v in enumerate(row) if v != ""), default=-1)
    return [row[: last + 1] for row in g]


def num(s):
    try:
        return round(float(str(s).replace(",", "")), 6)
    except Exception:
        return str(s)


def eq(a, b):
    a2 = [list(x) for x in a if any(v != "" for v in x)]
    b2 = [list(x) for x in b if any(v != "" for v in x)]
    return len(a2) == len(b2) and all([num(v) for v in x] == [num(v) for v in y] + [""] * (len(x) - len(y)) for x, y in zip(a2, b2))


def two_level(outer_idx, outer_vals, inner_idx, inner_vals, mult=1.0, data=None):
    data = data or R
    rows = [["行标签", "求和项:销售额"]]
    for o in outer_vals:
        sub = [r for r in data if r[outer_idx] == o]
        if not sub:
            continue
        rows.append([o, str(round(sum(r[3] for r in sub) * mult, 6))])
        for i in inner_vals:
            cell = [r for r in sub if r[inner_idx] == i]
            if cell:
                rows.append([i, str(round(sum(r[3] for r in cell) * mult, 6))])
    rows.append(["总计", str(round(sum(r[3] for r in data) * mult, 6))])
    return rows


# ======================= A-3 多表共存 =======================
rig = L.Rig()
try:
    rig.load_file(SRC, "验收-多表.xlsx")
    r = rig.run(r"""
      await sleep(900);
      const notice = document.querySelector('.pivot-notice')?.textContent ?? '';
      const srcName = 'Sheet1';
      const s3 = await S.runTask('pivot-create', { sheet: srcName, range: 'A1:F13', rows: ['产品'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc SessionA' });
      await sleep(500);
      const s4 = await S.runTask('pivot-create', { sheet: srcName, range: 'A1:F13', rows: ['季度'], values: [{ field: '数量', agg: 'sum' }], name: 'Acc SessionB' });
      await sleep(500);
      // 改档导入表 Acc Imported2（行=产品 → 行=产品+区域）
      const i2 = sh('数据透视表_1');
      wb().setActiveSheet(i2); await sleep(400);
      await reselect(i2, 2, 0);
      const barName2 = bar()?.getAttribute('data-pivot') ?? '';
      const barBtns2 = [...(bar()?.querySelectorAll('button') ?? [])].map(b => b.textContent);
      await openPanel();
      await pickOn(chipEl('区域'), '行字段'); await sleep(300);
      const a2 = await applyPanel();
      const g2 = gridOf(i2, 0, 0, 14, 2);
      const list = await S.runTask('pivot-list', {});
      // 改档会话表 Acc SessionA（行=产品 → 行=区域 列=产品）
      const sa = sh(s3.sheet);
      wb().setActiveSheet(sa); await sleep(400);
      await reselect(sa, 2, 0);
      await openPanel();
      await pickOn(chipEl('区域'), '行字段'); await sleep(250);
      await pickOn(chipEl('产品'), '列字段'); await sleep(300);
      const a3 = await applyPanel();
      const g3 = gridOf(sa, 0, 0, 8, 6);
      // 改源 → 提示条全部刷新（1 张未动的导入 + 1 张过户 + 2 张会话）
      sh(srcName).getRange('D2').setValue(220); await sleep(300);
      wb().setActiveSheet(sh('数据透视表')); await sleep(300);
      document.querySelector('.pivot-notice .pivot-refresh-btn')?.click();
      const t = await waitToast('已按当前数据刷新', 40);
      await sleep(500);
      const g1 = gridOf(sh('数据透视表'), 0, 0, 6, 6);
      const g2f = gridOf(i2, 0, 0, 14, 2);
      const g3f = gridOf(sa, 0, 0, 8, 6);
      const g4 = gridOf(sh(s4.sheet), 0, 0, 6, 2);
      const saved = await saveB64();
      return out({ notice: notice.slice(0, 40), barName2, barBtns2, a2, a3, g2, g3, t, g1, g2f, g3f, g4, list, bytes: saved.bytes, toasts: saved.toasts, sheets: wb().getSheets().map(s => s.getSheetName()) });
    """)
    R2 = [("Q1", "东区", "甲", 220, 2, "2026-01-05")] + list(R[1:])
    L.check("2 个数据透视表" in r["notice"], f"导入文件：提示条报 2 张（{r['notice']!r}）")
    L.check(r["barName2"] == "Acc Imported2" and set(r["barBtns2"]) >= {"刷新", "字段面板", "查看"}, f"可转换导入表工具条（表名 {r['barName2']} / 按钮 {r['barBtns2']}）")
    L.check(r["a2"]["applied"] and "数据透视表_1" in r["a2"]["toast"], f"导入表改档应用（{r['a2']['toast'][:60]!r}）")
    li = str(r["list"])
    L.check(li.count("Acc Imported2") == 1 and "session" in li and li.count("Acc Imported1") == 1, f"pivot-list：过户表只列一次（origin=session）、未动导入表仍为 imported（{li[:300]}）")
    L.check(r["a3"]["applied"], f"会话表改档应用（{r['a3']['toast'][:60]!r}）")
    L.check("已按当前数据刷新 4 张透视表" in r["t"], f"全部刷新覆盖 4 张（{r['t'].splitlines()[0]}）")
    L.check(not re.search(r"Acc Imported2：不支持应用内刷新", r["t"]), f"【发现 Y6】过户表已按会话表刷新，toast 仍多报一条「不支持应用内刷新」（全文 {r['t']!r}）")
    exp1 = [["求和项:销售额", "列标签"], ["行标签", "Q1", "Q2", "Q3", "Q4", "总计"]]
    for g in ("东区", "南区", "西区"):
        exp1.append([g, *[str(sum(x[3] for x in R2 if x[1] == g and x[0] == q)) for q in ("Q1", "Q2", "Q3", "Q4")], str(sum(x[3] for x in R2 if x[1] == g))])
    exp1.append(["总计", *[str(sum(x[3] for x in R2 if x[0] == q)) for q in ("Q1", "Q2", "Q3", "Q4")], str(sum(x[3] for x in R2))])
    L.check(eq(trim(pad(r["g1"])), exp1), f"未动的导入表 Acc Imported1 刷新后 = 改源 oracle（总计 {trim(pad(r['g1']))[-1]}）")
    prods = ("丙", "甲", "乙")   # 应用按 localeCompare(zh) 排：丙 < 甲 < 乙
    regs = ("东区", "南区", "西区")
    L.check(eq(trim(pad(r["g2"])), two_level(1, regs, 2, prods)), f"过户表 Acc Imported2（行=区域+产品，面板按源列序排）改档后静态区 = oracle")
    L.check(eq(trim(pad(r["g2f"])), two_level(1, regs, 2, prods, 1.0, R2)) and trim(pad(r["g2f"])) != trim(pad(r["g2"])), "过户表刷新后按新源重算")
    exp3 = [["求和项:销售额", "列标签"], ["行标签", *prods, "总计"]]
    for g in regs:
        exp3.append([g, *[str(sum(x[3] for x in R2 if x[1] == g and x[2] == p)) for p in prods], str(sum(x[3] for x in R2 if x[1] == g))])
    exp3.append(["总计", *[str(sum(x[3] for x in R2 if x[2] == p)) for p in prods], str(sum(x[3] for x in R2))])
    L.check(eq(trim(pad(r["g3f"]), 5), exp3), f"会话表 Acc SessionA（行=区域 列=产品）改档 + 刷新后 = oracle（{trim(pad(r['g3f'], 5))[:2]}）")
    okb = base64.b64decode(r["bytes"])
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, "a3-multi.xlsx"), "wb").write(okb)
    po = X.parts_of(okb)
    pvs = X.pivots_of(po)
    names = {X.table_name(p["txml"]): p for p in pvs}
    L.check(sorted(names) == ["Acc Imported1", "Acc Imported2", "Acc SessionA", "Acc SessionB"], f"保存产物 4 张透视表齐全（{sorted(names)}；{len(okb)} 字节；toast {[t[:30] for t in r['toasts']][:3]}）")
    if len(names) == 4:
        p1 = names["Acc Imported1"]
        L.check(po[p1["table"]] == SRC_PARTS[SRC_PV["Acc Imported1"]["table"]] and po[p1["cache"]] == SRC_PARTS[SRC_PV["Acc Imported1"]["cache"]], f"未动的导入表：表部件与缓存部件逐字节不变（{p1['table']} / {p1['cache']}）")
        exp_struct = {
            "Acc Imported1": dict(rows=["区域"], cols=["季度"], values=["销售额"]),
            "Acc Imported2": dict(rows=["区域", "产品"], cols=[], values=["销售额"]),
            "Acc SessionA": dict(rows=["区域"], cols=["产品"], values=["销售额"]),
            "Acc SessionB": dict(rows=["季度"], cols=[], values=["数量"]),
        }
        for n, st in exp_struct.items():
            fails = X.check_pivot(po, names[n], H, **st)
            L.check(not fails, f"独立判读 {n}（{st}）：{fails}")
        hosts = {v["name"]: v["host"] for v in X.openpyxl_view(okb)}
        L.check(hosts == {"Acc Imported1": "数据透视表", "Acc Imported2": "数据透视表_1", "Acc SessionA": "数据透视表_2", "Acc SessionB": "数据透视表_3"}, f"openpyxl：4 张各在各的宿主表（{hosts}）")
        caches = sorted({p["cache"] for p in pvs})
        L.check(len(caches) == 4, f"每张表各一个缓存（原文件 2 个缓存 + 会话 2 个；被替换表的旧缓存不回注）：{caches}")
        wb_xml = po["xl/workbook.xml"].decode()
        L.check(wb_xml.count("<pivotCache ") == 4, f"workbook.xml pivotCache 条目 4 个（{wb_xml.count('<pivotCache ')}）")
finally:
    rig.close()

okc, fails = L.summary("s7a 多表共存")
sys.exit(1 if fails else 0)
