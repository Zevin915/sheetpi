#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""对抗 A-4：导入表改档后再次改档（四条路径）。
数据自造：temp/verify-pv2/out/browser/s1-imported-source.xlsx（两张导入表；这里改的是 Acc Imported1：行=区域 列=季度 @数据透视表!A1）。
  (a) 同一会话连续两次改档（季度→行；再加计算字段提成）→ 保存 = 第二次改档的结构（摘旧接新）
  (b) 两次改档后撤销两步 → 保存 → 改档作废透出、文件保留原表（原部件逐字节不变）
  (c) 改档 → 保存（过户写盘、会话 def 清空）→ 再改档 → 保存 = 第二次改档的结构
  (d) 导入表「首次改档就加页字段」（直接来 / 保存之后再来）→ 取证 Y1
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s7b_imported_twice.py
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
SRC_PARTS = X.parts_of(open(SRC, "rb").read())
_SRC_BY = {X.table_name(p["txml"]): p for p in X.pivots_of(SRC_PARTS)}
SRC_PV1, SRC_PV2 = _SRC_BY["Acc Imported1"], _SRC_BY["Acc Imported2"]
SRC_TABLE_BYTES = SRC_PARTS[SRC_PV1["table"]]

EXP_BEFORE = [["求和项:销售额", "列标签"], ["行标签", "Q1", "Q2", "Q3", "Q4", "总计"],
              ["东区", "165", "80", "95", "205", "545"], ["南区", "0", "310", "20", "75", "405"], ["西区", "230", "45", "160", "130", "565"],
              ["总计", "395", "435", "275", "410", "1515"]]
EXP_STEP1 = [["行标签", "求和项:销售额"], ["Q1", "395"], ["东区", "165"], ["西区", "230"], ["Q2", "435"], ["东区", "80"], ["南区", "310"], ["西区", "45"],
             ["Q3", "275"], ["东区", "95"], ["南区", "20"], ["西区", "160"], ["Q4", "410"], ["东区", "205"], ["南区", "75"], ["西区", "130"], ["总计", "1515"]]
EXP_STEP2 = [["求和项:销售额", "列标签"], ["行标签", "求和项:销售额", "求和项:提成"], ["Q1", "395", "39.5"], ["东区", "165", "16.5"], ["西区", "230", "23"], ["Q2", "435", "43.5"],
             ["东区", "80", "8"], ["南区", "310", "31"], ["西区", "45", "4.5"], ["Q3", "275", "27.5"], ["东区", "95", "9.5"], ["南区", "20", "2"],
             ["西区", "160", "16"], ["Q4", "410", "41"], ["东区", "205", "20.5"], ["南区", "75", "7.5"], ["西区", "130", "13"], ["总计", "1515", "151.5"]]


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
    return len(a) == len(b) and all([num(v) for v in x] == [num(v) for v in y] + [""] * (len(x) - len(y)) for x, y in zip(a, b))


JS = r"""
      const i1 = sh('数据透视表');
      wb().setActiveSheet(i1); await sleep(400);
      const respec1 = async () => {   // 季度 列 → 行
        await reselect(i1, 2, 1); await openPanel();
        await pickOn(chipEl('季度'), '行字段'); await sleep(300);
        const a = await applyPanel(); await sleep(500); return a;
      };
      const respecCalc = async () => {   // 加计算字段 提成 进值区
        await reselect(i1, 2, 0); await openPanel();
        [...(panel()?.querySelectorAll('.pivot-calc-block button') ?? [])].find(b => b.textContent === '+ 计算字段')?.click(); await sleep(150);
        setInput(panel().querySelector('[data-calc-input="name"]'), '提成');
        setInput(panel().querySelector('[data-calc-input="formula"]'), '销售额*0.1'); await sleep(150);
        panel().querySelector('.pivot-calc-editor-actions button.primary')?.click(); await sleep(250);
        await pickOn(panel().querySelector('[data-calc-field="提成"]'), '求和'); await sleep(400);
        const a = await applyPanel(); await sleep(500); return a;
      };
      const respecPage = async () => {   // 加页字段 产品=甲
        await reselect(i1, 2, 0); await openPanel();
        await pickOn(chipEl('产品'), '筛选'); await sleep(300);
        setSelect(panel().querySelector('select.pivot-filter-select'), '甲'); await sleep(250);
        const a = await applyPanel(); await sleep(500);
        if (panel()) closePanel();
        const g = gridOf(i1, 0, 0, 3, 3);
        return { ...a, g };
      };
      const before = gridOf(i1, 0, 0, 8, 6);
"""


def load(rig, name):
    rig.load_file(SRC, name)


def table_by(po):
    return {X.table_name(p["txml"]): p for p in X.pivots_of(po)}


# ---------------- (a) 同一会话两次改档 → 保存 ----------------
rig = L.Rig()
try:
    load(rig, "验收-导入二次改档a.xlsx")
    r = rig.run(JS + r"""
      const a1 = await respec1();
      const g1 = gridOf(i1, 0, 0, 18, 6);
      const a2 = await respecCalc();
      const g2 = gridOf(i1, 0, 0, 18, 4);
      const saved = await saveB64();
      return out({ a1, a2, g1, g2, before, bytes: saved.bytes, toasts: saved.toasts });
    """)
    L.check(eq(trim(pad(r["before"])), EXP_BEFORE), "加载：导入表静态区 = 源文件原值")
    L.check(r["a1"]["applied"] and eq(trim(pad(r["g1"]), 2), EXP_STEP1), f"(a) 第一次改档（季度→行）静态区 = oracle（{r['a1']['toast'][:50]!r}）")
    L.check(r["a2"]["applied"] and eq(trim(pad(r["g2"]), 3), EXP_STEP2), f"(a) 第二次改档（加计算字段提成）静态区 = oracle（{r['a2']['toast'][:50]!r}）")
    okb = base64.b64decode(r["bytes"])
    open(os.path.join(OUT, "a4-imported-twice.xlsx"), "wb").write(okb)
    po = X.parts_of(okb)
    by = table_by(po)
    L.check(sorted(by) == ["Acc Imported1", "Acc Imported2"], f"(a) 保存：两张表都在（{sorted(by)}；{len(okb)} 字节）")
    if "Acc Imported1" in by and "Acc Imported2" in by:
        p1, p2 = by["Acc Imported1"], by["Acc Imported2"]
        L.check(po[p2["table"]] == SRC_PARTS[SRC_PV2["table"]], "(a) 未改档的 Acc Imported2 部件逐字节不变")
        L.check(p1["table"] != SRC_PV1["table"], f"(a) 被改档表的旧部件已摘除、新部件另起编号（{SRC_PV1['table']} → {p1['table']}）")
        fails = X.check_pivot(po, p1, H, calc=["提成"], rows=["季度", "区域"], cols=[], values=["销售额", "提成"], static_host="数据透视表")
        L.check(not fails, f"(a) 独立判读：第二次改档的结构（{fails}）")
        loc = (re.search(r'location ref="[^"]*"', p1["txml"]) or [""])[0]
        L.check('location ref="A1:C18"' in p1["txml"] and 'refreshOnLoad="1"' in p1["cxml"], f"(a) location 与缓存（{loc}）")
        L.check(eq(trim(X.sheet_values(okb, "数据透视表", 18, 4), 3), EXP_STEP2), "(a) 产物静态区（openpyxl 读）= 第二次改档后的静态区")
finally:
    rig.close()

# ---------------- (b) 两次改档后撤销两步 → 保存 ----------------
rig = L.Rig()
try:
    load(rig, "验收-导入二次改档b.xlsx")
    r = rig.run(JS + r"""
      const a1 = await respec1();
      const a2 = await respecCalc();
      await undo();
      const u1 = gridOf(i1, 0, 0, 18, 6);
      await undo();
      const u2 = gridOf(i1, 0, 0, 18, 6);
      const saved = await saveB64();
      return out({ a1, a2, u1, u2, before, bytes: saved.bytes, toasts: saved.toasts, seenLive: saved.seenLive });
    """)
    L.check(r["a1"]["applied"] and r["a2"]["applied"], "(b) 两次改档都应用成功")
    L.check(eq(trim(pad(r["u1"]), 2), EXP_STEP1), "(b) 撤销一步：回第一次改档的布局")
    L.check(eq(trim(pad(r["u2"])), EXP_BEFORE), "(b) 再撤销一步：回原始布局（逐格 = 加载时）")
    okb = base64.b64decode(r["bytes"])
    po = X.parts_of(okb)
    by = table_by(po)
    p1 = by.get("Acc Imported1")
    L.check(sorted(by) == ["Acc Imported1", "Acc Imported2"], f"(b) 保存后文件里两张表都在（{sorted(by)}）")
    if p1:
        L.check(po[p1["table"]] == SRC_TABLE_BYTES and p1["table"] == SRC_PV1["table"], f"(b) 原表部件逐字节不变、未被摘除（{p1['table']}）")
        L.check(eq(trim(X.sheet_values(okb, "数据透视表", 8, 6)), EXP_BEFORE), "(b) 产物静态区 = 原始布局")
    allt = " | ".join(list(r["toasts"]) + list(r["seenLive"]))
    L.check("改档已失效" in allt, f"(b) toast 透出「改档已失效」（观察到的 toast：{allt[:200]!r}）")
finally:
    rig.close()

# ---------------- (c) 改档 → 保存 → 再改档 → 保存 ----------------
rig = L.Rig()
try:
    load(rig, "验收-导入二次改档c.xlsx")
    r = rig.run(JS + r"""
      const a1 = await respec1();
      const s1 = await saveB64();
      await sleep(3200);
      // 保存后会话 def 清空：表以「导入表」身份回到工作簿，仍可转换 → 再改档
      const list = await S.runTask('pivot-list', {});
      await reselect(i1, 2, 0);
      const barBtns = [...(bar()?.querySelectorAll('button') ?? [])].map(b => b.textContent);
      const a2 = await respecCalc();
      const g2 = gridOf(i1, 0, 0, 18, 4);
      const s2 = await saveB64();
      return out({ a1, a2, g2, barBtns, list, bytes1: s1.bytes, bytes2: s2.bytes, toasts2: s2.toasts });
    """)
    L.check(r["a1"]["applied"], f"(c) 第一次改档应用（{r['a1']['toast'][:50]!r}）")
    li = str(r["list"])
    L.check("'origin': 'imported'" in li and li.count("Acc Imported1") == 1, f"(c) 保存后 pivot-list：这张表回到 imported、只列一次")
    L.check("字段面板" in r["barBtns"], f"(c) 保存后仍给「字段面板」入口（{r['barBtns']}）")
    L.check(r["a2"]["applied"] and eq(trim(pad(r["g2"]), 3), EXP_STEP2), f"(c) 第二次改档（跨保存，加计算字段）静态区 = oracle（{r['a2']['toast'][:50]!r}）")
    for tag, b64 in (("1", r["bytes1"]), ("2", r["bytes2"])):
        okb = base64.b64decode(b64)
        po = X.parts_of(okb)
        by = table_by(po)
        p1 = by.get("Acc Imported1")
        exp = dict(rows=["季度", "区域"], cols=[], values=["销售额"]) if tag == "1" else dict(calc=["提成"], rows=["季度", "区域"], cols=[], values=["销售额", "提成"])
        fails = X.check_pivot(po, p1, H, static_host="数据透视表", **exp) if p1 else [f"缺 Acc Imported1（{sorted(by)}）"]
        L.check(not fails, f"(c) 第 {tag} 次保存产物独立判读（{fails}）")
        if tag == "2" and p1:
            open(os.path.join(OUT, "a4-imported-twice-c.xlsx"), "wb").write(okb)
            L.check(eq(trim(X.sheet_values(okb, "数据透视表", 18, 4), 3), EXP_STEP2), "(c) 第 2 次保存产物静态区 = 第二次改档后的静态区")
finally:
    rig.close()

# ---------------- (d) 导入表首次改档就加页字段：取证 Y1 ----------------
rig = L.Rig()
try:
    load(rig, "验收-导入二次改档d.xlsx")
    r = rig.run(JS + r"""
      const d1 = await respecPage();
      const gAfter = gridOf(i1, 0, 0, 8, 6);
      return out({ d1, gAfter, before });
    """)
    L.check(eq(trim(pad(r["gAfter"])), EXP_BEFORE), f"(d) 失败后表未被改动（静态区 = 原值）")
    L.check(r["d1"]["applied"], f"【发现 Y1】导入表首次改档就加页字段 → 应用失败：{r['d1']['toast'][:150]!r}")
finally:
    rig.close()
rig = L.Rig()
try:
    load(rig, "验收-导入二次改档e.xlsx")
    r = rig.run(JS + r"""
      const a1 = await respec1();
      const s1 = await saveB64();
      await sleep(3200);
      const d2 = await respecPage();
      return out({ a1, d2 });
    """)
    L.check(r["a1"]["applied"] and r["d2"]["applied"], f"【发现 Y1】改档保存后（表回到导入身份）再加页字段 → 同样失败：{r['d2']['toast'][:150]!r}")
finally:
    rig.close()
okc, fails = L.summary("s7b 导入表改档后再改档")
sys.exit(1 if fails else 0)
