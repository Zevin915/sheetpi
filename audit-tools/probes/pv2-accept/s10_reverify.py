#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""最终复验探针（补修后，2026-12-17）：修复成功路径的正向核对 + Y2 残留的取证。
数据自造（与 pvlib 同一份 12 行 × 6 列），日期列的数字格式可指定；期望值来自独立 oracle。

  E1 日期列做页字段 × 显示格式（ISO / yyyy/m/d / yyyy年m月d日 / yyyy.m.d / m/d/yyyy / 带时间）
  E2 日期页字段（ISO）保存 → 重载 → 应用内再刷新（读回链路）
  E3 日期做差异档基准（ISO）保存 → 重载 → 应用内再刷新
  E4 Y1 修后的成功路径：导入多列表首次改档就加页字段（含 Y7 无残留、撤销 / 重做、画布改选、保存解包）
  E5 Y4 清除语义：清无关字段保留扩展键；清页字段本身 / 清已分组字段再加回
  E6 J6 选中项在源里消失 → 刷新 → 回 (全部) → 再保存
  E7 Y3 数据区改档（差异档换基准项）→ 撤销 → 保存（Y5 toast 可见）

用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s10_reverify.py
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


def case(body, rig=None):
    """跑一段页面脚本；rig 给定时用它（已加载文件的文档），否则新开一个浏览器"""
    rig = rig or L.Rig()
    try:
        return rig.run(body)
    finally:
        rig.close()


def loaded(path, name):
    rg = L.Rig()
    rg.load_file(path, name)
    return rg


JS_FILL = r"""
  // 与 pvlib 同一份自造数据，日期列数字格式可指定
  const fillFmt = async (ws, fmt) => {
    ws.getRange(0, 0, 1, 6).setValues([__HEADER__]);
    ws.getRange(1, 0, __DATA__.length, 6).setValues(__DATA__);
    ws.getRange(1, 5, __DATA__.length, 1).setNumberFormat(fmt);
    await sleep(400);
    return 'A1:F' + (1 + __DATA__.length);
  };
"""

# ---------------- E1 日期列做页字段 × 显示格式 ----------------
EXP_PAGE = [["日期", "2026-01-05"], ["", ""], ["行标签", "求和项:销售额"], ["东区", "120"], ["总计", "120"]]
FMTS = [
    ("yyyy-mm-dd", "2026-01-05"),
    ("yyyy/m/d", "2026/1/5"),
    ('yyyy"年"m"月"d"日"', "2026年1月5日"),
    ("yyyy.m.d", "2026.1.5"),
    ("m/d/yyyy", "1/5/2026"),
    ("yyyy-mm-dd hh:mm", "2026-01-05 00:00"),
]
e1_files = {}
for fmt, label in FMTS:
    r = case(JS_FILL + r"""
      const ws = await freshDoc('复验-日期格式.xlsx');
      const ref = await fillFmt(ws, __FMT__);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], filters: ['日期'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc DateFmt' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      const sel = await waitPageSel();
      const opts = [...(sel?.querySelectorAll('option') ?? [])].map(o => o.value);
      setSelect(sel, opts[1]);
      await waitToast('已更新透视表', 40); await sleep(2700);
      const g = gridOf(ps, 0, 0, 6, 2);
      const saved = await saveB64();
      return out({ first: opts[1], g, bytes: saved.bytes, toasts: saved.toasts });
    """.replace("__FMT__", '"%s"' % fmt.replace('"', '\\"')))
    got = trim(pad(r["g"]), 2)
    exp = [[x[0], label if i == 0 else x[1]] for i, x in enumerate(EXP_PAGE)]
    L.check(r["first"] == label and eq(got, exp), f"E1 {fmt!r}：应用内选中日期 → 静态区 = oracle（东区 120 / 总计 120；页值格 {r['first']!r}）")
    okb = base64.b64decode(r["bytes"])
    pvs = X.pivots_of(X.parts_of(okb))
    allt = " | ".join(r["toasts"])
    if fmt == "yyyy-mm-dd":
        e1_files["iso"] = okb
    L.check(len(pvs) == 1, f"E1 {fmt!r}：保存后透视部件数 = {len(pvs)}（应为 1）—— 【发现 R2】非 ISO 显示格式的日期列，定义仍被丢弃" if len(pvs) != 1 else f"E1 {fmt!r}：保存后透视部件数 = 1")
    if len(pvs) != 1:
        L.check("定义未写入" in allt and "不在共享项里" in allt, f"E1 {fmt!r}：丢弃原因并进了收尾 toast（Y5 生效）：{allt[-120:]!r}")

# ---------------- E2 日期页字段（ISO）保存 → 重载 → 应用内再刷新 ----------------
iso_path = os.path.join(OUT, "rv-date-page-iso.xlsx")
open(iso_path, "wb").write(e1_files["iso"])
po = X.parts_of(e1_files["iso"])
p1 = X.pivots_of(po)[0]
loc = (re.search(r'location ref="([^"]*)"', p1["txml"]) or ["", ""])[1]
static_rows = [x for x in X.sheet_values(e1_files["iso"], "数据透视表", 8, 2) if any(x)]
L.check(loc == "A3:B5", f"E2 磁盘文件：location ref 应覆盖静态区（A3:B5，{len(static_rows)} 行），实际 {loc} —— 【发现 R1c】写出时用快照网格重算，筛选标签对不上序列数 → 按空表算了 location")
L.check((re.search(r'<pageField [^>]*/>', p1["txml"]) or [""])[0] == '<pageField fld="5" item="0"/>', f"E2 磁盘文件：pageField@item 指向首个日期共享项（{(re.search(r'<pageField [^>]*/>', p1['txml']) or [''])[0]}；共享项是 <n v=\"46027\"/> 型序列数）")
r = case(r"""
      await sleep(900);
      const ps = sh('数据透视表');
      const before = gridOf(ps, 0, 0, 7, 2);
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      const sel = await waitPageSel();
      const opts = [...(sel?.querySelectorAll('option') ?? [])].map(o => ({ v: o.value, s: o.selected }));
      sh('Sheet1').getRange('D2').setValue(220); await sleep(300);
      document.querySelector('.pivot-notice .pivot-refresh-btn')?.click();
      let t = ''; for (let i = 0; i < 50; i++) { await sleep(120); const x = toasts()[0]; if (x) { t = x; break; } }
      await sleep(500);
      const after = gridOf(ps, 0, 0, 7, 2);
      return out({ before, after, t, opts: opts.slice(0, 3) });
    """, rig=loaded(iso_path, "复验-日期页字段-重载.xlsx"))
L.check(eq(trim(pad(r["before"]), 2), EXP_PAGE), "E2 重载：磁盘静态区原样显示（东区 120 / 总计 120）")
sel_opt = [o for o in r["opts"] if o["s"]]
L.check(bool(sel_opt) and sel_opt[0]["v"] == "2026-01-05", f"E2 重载后画布下拉：选中项应显示日期（实际选中 {sel_opt[0]['v'] if sel_opt else None!r}，选项 {[o['v'] for o in r['opts']]}）—— 【发现 R1a】读回后选中标签变成序列数文本")
EXP_RT = [["日期", "2026-01-05"], ["", ""], ["行标签", "求和项:销售额"], ["东区", "220"], ["总计", "220"]]
got_rt = trim(pad(r["after"]), 2)
L.check(eq(got_rt, EXP_RT), f"E2 重载 → 改源（D2 120→220）→ 提示条刷新：静态区应为 东区 220 / 总计 220（实际 {got_rt}；toast {r['t']!r}）—— 【发现 R1b】选中项「46027」对不上显示标签 → 过滤后无行、旧总计行残留")

# ---------------- E3 日期做差异档基准（ISO）保存 → 重载 → 再刷新 ----------------
r = case(r"""
      const ws = await freshDoc('复验-日期差异基准.xlsx');
      const ref = await fillData(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['日期'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc DiffRT' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(2, 0, 1, 1)); await waitBar(); await openPanel();
      const tag = panel().querySelector('.value-tag');
      setSelect(tag.querySelector('.pivot-sda-select'), 'difference'); await sleep(300);
      const baseItem = tag.querySelector('.pivot-sda-baseitem')?.value ?? '';
      const a = await applyPanel(); await sleep(600);
      const g = gridOf(ps, 0, 0, 14, 2);
      await sleep(2400);
      const saved = await saveB64();
      return out({ a, baseItem, g, bytes: saved.bytes });
    """)
EXP_DIFF = [["行标签", "求和项:销售额"], ["2026-01-05", "0"], ["2026-01-20", "-75"], ["2026-02-11", "110"], ["2026-02-25", "-40"], ["2026-03-02", "-75"],
            ["2026-03-18", "190"], ["2026-04-07", "-25"], ["2026-04-22", "40"], ["2026-05-09", "-100"], ["2026-05-25", "85"], ["2026-06-12", "10"], ["2026-06-28", "-45"], ["总计", ""]]
L.check(r["a"]["applied"] and eq(trim(pad(r["g"]), 2), EXP_DIFF), f"E3 应用内：日期做差异档基准（基准项 {r['baseItem']!r}）静态区 = oracle")
diff_path = os.path.join(OUT, "rv-date-diff-iso.xlsx")
open(diff_path, "wb").write(base64.b64decode(r["bytes"]))
p2 = X.pivots_of(X.parts_of(base64.b64decode(r["bytes"])))
L.check(len(p2) == 1 and 'showDataAs="difference" baseField="5" baseItem="0"' in p2[0]["txml"], "E3 保存：定义写入（差异档 baseField=日期 baseItem=首项）")


r = case(r"""
      await sleep(900);
      const ps = sh('数据透视表');
      const before = gridOf(ps, 0, 0, 14, 2);
      sh('Sheet1').getRange('D2').setValue(220); await sleep(300);
      document.querySelector('.pivot-notice .pivot-refresh-btn')?.click();
      let t = ''; for ( let i = 0; i < 50; i++) { await sleep(120); const x = toasts()[0]; if (x) { t = x; break; } }
      await sleep(500);
      const after = gridOf(ps, 0, 0, 14, 2);
      return out({ before, after, t });
    """, rig=loaded(diff_path, "复验-日期差异基准-重载.xlsx"))
EXP_DIFF_RT = [["行标签", "求和项:销售额"], ["2026-01-05", "0"], ["2026-01-20", "-175"], ["2026-02-11", "10"], ["2026-02-25", "-140"], ["2026-03-02", "-175"],
               ["2026-03-18", "90"], ["2026-04-07", "-125"], ["2026-04-22", "-60"], ["2026-05-09", "-200"], ["2026-05-25", "-15"], ["2026-06-12", "-90"], ["2026-06-28", "-145"], ["总计", ""]]
L.check(eq(trim(pad(r["before"]), 2), EXP_DIFF), "E3 重载：磁盘静态区原样显示")
got3 = trim(pad(r["after"]), 2)
L.check(eq(got3, EXP_DIFF_RT), f"E3 重载 → 改源 → 刷新：差异列应按新源重算（首行 0、次行 -175…；实际 {[x[:2] for x in got3[:4]]}；toast {r['t']!r}）—— 【发现 R1d】基准项「46027」对不上行标签 → 差异列整列空白")

# ---------------- E4 Y1 成功路径：导入多列表首次改档就加页字段 ----------------
r = case(r"""
      await sleep(900);
      const i1 = sh('数据透视表');
      wb().setActiveSheet(i1); await sleep(400);
      const before = gridOf(i1, 0, 0, 7, 6);
      await reselect(i1, 2, 1); await openPanel();
      await pickOn(chipEl('产品'), '筛选'); await sleep(300);
      setSelect(panel().querySelector('select.pivot-filter-select'), '甲'); await sleep(250);
      const a = await applyPanel(); await sleep(600);
      const after = gridOf(i1, 0, 0, 10, 6);
      await undo(); const u1 = gridOf(i1, 0, 0, 7, 6);
      await redo(); const r1 = gridOf(i1, 0, 0, 10, 6);
      i1.setActiveRange(i1.getRange(0, 1, 1, 1));
      const sel = await waitPageSel();
      const opts = [...(sel?.querySelectorAll('option') ?? [])].map(o => o.textContent);
      const saved = await saveB64();
      return out({ a, before, after, u1, r1, opts, bytes: saved.bytes, toasts: saved.toasts });
    """, rig=loaded(SRC, "复验-Y1-导入表加页字段.xlsx"))
EXP4 = [["产品", "甲"], ["", "", "", "", "", ""], ["求和项:销售额", "列标签"], ["行标签", "Q1", "Q2", "Q3", "Q4", "总计"],
        ["东区", "120", "0", "95", "0", "215"], ["西区", "230", "45", "0", "130", "405"], ["总计", "350", "45", "95", "130", "620"]]
got4 = trim(pad(r["after"]))
L.check(r["a"]["applied"] and eq(got4, EXP4), f"E4 导入多列表首次改档就加页字段（产品=甲）：应用成功、锚点 A1→A3、静态区 = oracle、第 2 行无残留（{got4[:3]}）")
L.check(r["u1"] == r["before"] and r["r1"] == got4 + [[""] * 6] * (len(r["r1"]) - len(got4)), "E4 撤销一步回原表、重做恢复")
L.check(r["opts"] == ["(全部)", "丙", "甲", "乙"], f"E4 过户后画布下拉可用（{r['opts']}）")
okb = base64.b64decode(r["bytes"])
po = X.parts_of(okb)
by = {X.table_name(p["txml"]): p for p in X.pivots_of(po)}
pa = by.get("Acc Imported1")
L.check(pa is not None, f"E4 保存：Acc Imported1 部件在（{sorted(by)}；toast {[t[:50] for t in r['toasts']][:2]}）")
if pa:
    fails = X.check_pivot(po, pa, H, rows=["区域"], cols=["季度"], values=["销售额"], page="产品", page_item="甲", static_host="数据透视表")
    L.check(not fails, f"E4 保存产物独立判读：pageField@fld=产品 @item→甲、轴下标、接线（{fails}）")
    loc4 = (re.search(r'location ref="[^"]*"', pa["txml"]) or [""])[0]
    L.check('location ref="A3:F7"' in pa["txml"], f"E4 保存产物 location 从 A3 起、覆盖 5 行静态区（{loc4}）")
    L.check(eq(trim(X.sheet_values(okb, "数据透视表", 10, 6)), EXP4), "E4 保存产物静态区（openpyxl 读）= oracle，第 2 行干净")

# ---------------- E5 Y4 清除语义 ----------------
r = case(r"""
      const ws = await freshDoc('复验-Y4语义.xlsx');
      const ref = await fillData(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc Y4' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(2, 0, 1, 1)); await waitBar(); await openPanel();
      await pickOn(chipEl('产品'), '筛选'); await sleep(300);
      setSelect(panel().querySelector('select.pivot-filter-select'), '甲'); await sleep(200);
      [...(panel()?.querySelectorAll('.pivot-calc-block button') ?? [])].find(b => b.textContent === '+ 计算字段')?.click(); await sleep(150);
      setInput(panel().querySelector('[data-calc-input="name"]'), '提成');
      setInput(panel().querySelector('[data-calc-input="formula"]'), '销售额*0.1'); await sleep(150);
      panel().querySelector('.pivot-calc-editor-actions button.primary')?.click(); await sleep(250);
      await pickOn(panel().querySelector('[data-calc-field="提成"]'), '求和'); await sleep(300);
      await pickOn(chipEl('数量'), '行字段'); await sleep(300);
      chipEl('数量').click(); await sleep(300);
      popBtn('数值分组…')?.click(); await sleep(300);
      setInput(document.querySelector('[data-testid="pivot-group-start"]'), '0');
      setInput(document.querySelector('[data-testid="pivot-group-step"]'), '3');
      setInput(document.querySelector('[data-testid="pivot-group-end"]'), '6');
      document.querySelector('[data-testid="pivot-group-apply"]')?.click(); await sleep(400);
      const read = () => ({ fs: [...panel().querySelectorAll('select.pivot-filter-select')].map(s => s.value), calc: [...panel().querySelectorAll('.pivot-calc-row')].map(x => x.getAttribute('data-calc-row')), rows: zoneChips('行').map(t => t.slice(0, 4)), vals: zoneChips('值').map(t => t.slice(0, 5)) });
      const groupSummaryOf = async (name) => { chipEl(name)?.click(); await sleep(300); return document.querySelector('.pivot-group-summary')?.textContent ?? ''; };
      const b = read(); const gb = await groupSummaryOf('数量');
      await pickOn(chipEl('日期'), '清除该字段'); await sleep(400);
      const a1 = read(); const ga1 = await groupSummaryOf('数量');
      await pickOn(chipEl('数量'), '清除该字段'); await sleep(400);
      const a2 = read();
      await pickOn(chipEl('数量'), '行字段'); await sleep(400);
      const ga3 = await groupSummaryOf('数量');
      await pickOn(chipEl('产品'), '清除该字段'); await sleep(400);
      const a4 = read();
      return out({ b, gb, a1, ga1, a2, ga3, a4 });
    """)
L.check(r["b"]["fs"] == ["甲"] and r["b"]["calc"] == ["提成"] and "步长 3" in r["gb"], f"E5 前置：草稿带 页字段=甲、计算字段提成、数量分组（{r['b']['fs']} / {r['b']['calc']} / {r['gb']!r}）")
L.check(r["a1"] == r["b"] and r["ga1"] == r["gb"], "E5 对不在任何区的字段「清除该字段」：页字段选中、计算字段、分组都保留（Y4）")
L.check(r["a2"]["rows"] == ["区域↑↓"] and r["a2"]["fs"] == ["甲"] and r["a2"]["calc"] == ["提成"], f"E5 清除已分组的字段本身：只把它从行区拿掉，其余不动（{r['a2']}）")
L.check("步长 3" in r["ga3"], f"E5 观察：清掉的分组字段再加回行区，旧分组自动恢复（菜单摘要 {r['ga3']!r}）——可从菜单清除，不算缺陷")
L.check(r["a4"]["fs"] == [] and r["a4"]["calc"] == ["提成"], f"E5 清除页字段本身：筛选芯片与选中一并移除，计算字段不受影响（{r['a4']}）")

# ---------------- E6 J6 选中项在源里消失 → 刷新 ----------------
r = case(r"""
      const ws = await freshDoc('复验-J6.xlsx');
      const ref = await fillData(ws);
      const srcName = ws.getSheetName();
      const c = await S.runTask('pivot-create', { sheet: srcName, range: ref, rows: ['区域'], filters: ['季度'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc J6' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      setSelect(await waitPageSel(), 'Q2');
      await waitToast('已更新透视表', 40); await sleep(2700);
      const src = sh(srcName);
      for (let i = 0; i < 12; i++) { if (src.getRange(i + 1, 0).getValue() === 'Q2') src.getRange(i + 1, 0).setValue('Q9'); }
      await sleep(300);
      await reselect(ps, 3, 0); barBtn('刷新')?.click();
      let t = ''; for ( let i = 0; i < 50; i++) { await sleep(120); const x = toasts()[0]; if (x) { t = x; break; } }
      await sleep(500);
      const g = gridOf(ps, 0, 0, 8, 2);
      await sleep(2600);
      const saved = await saveB64();
      return out({ t, g, bytes: saved.bytes, toasts: saved.toasts });
    """)
EXP6 = [["季度", "(全部)"], ["", ""], ["行标签", "求和项:销售额"], ["东区", "545"], ["南区", "405"], ["西区", "565"], ["总计", "1515"]]
L.check(eq(trim(pad(r["g"]), 2), EXP6), f"E6 选中项在源里消失后刷新：页值格回 (全部)、静态区 = 未筛选 oracle（toast {r['t']!r}，未提选中被重置）")
p6 = X.pivots_of(X.parts_of(base64.b64decode(r["bytes"])))
L.check(len(p6) == 1 and '<pageField fld="0"/>' in p6[0]["txml"], "E6 再保存：定义写入、pageField 不带 item（全部）")

# ---------------- E7 Y3 数据区改档 → 撤销 → 保存 ----------------
r = case(r"""
      const ws = await freshDoc('复验-Y3b.xlsx');
      const ref = await fillData(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc Y3b' });
      await sleep(600);
      const ps = sh(c.sheet);
      const setDiff = async (item) => {
        await reselect(ps, 2, 0); await openPanel();
        const tag = panel().querySelector('.value-tag');
        if (tag.querySelector('.pivot-sda-select').value !== 'difference') { setSelect(tag.querySelector('.pivot-sda-select'), 'difference'); await sleep(300); }
        setSelect(tag.querySelector('.pivot-sda-baseitem'), item); await sleep(300);
        const a = await applyPanel(); await sleep(500); return a;
      };
      const a1 = await setDiff('东区');
      const g1 = gridOf(ps, 0, 0, 6, 2);
      const a2 = await setDiff('西区');
      const g2 = gridOf(ps, 0, 0, 6, 2);
      await undo();
      const g3 = gridOf(ps, 0, 0, 6, 2);
      await sleep(2500);
      const saved = await saveB64();
      return out({ a1, a2, g1, g2, g3, bytes: saved.bytes, toasts: saved.toasts, seenLive: saved.seenLive });
    """)


def nonempty(g):
    return [x[:2] for x in g if any(x)]


L.check(r["a1"]["applied"] and r["a2"]["applied"] and nonempty(r["g1"])[1:] == [["东区", "0"], ["南区", "-140"], ["西区", "20"], ["总计", ""]] and nonempty(r["g2"])[1:] == [["东区", "-20"], ["南区", "-160"], ["西区", "0"], ["总计", ""]], "E7 差异档换基准项（只动数据区的改档）：两次应用静态区 = oracle")
L.check(nonempty(r["g3"]) == nonempty(r["g1"]), "E7 撤销一步：静态区回「基准=东区」态（def 仍是「基准=西区」）")
p7 = X.pivots_of(X.parts_of(base64.b64decode(r["bytes"])))
allt = " | ".join(list(r["toasts"]) + list(r["seenLive"]))
L.check(len(p7) == 0 and "定义未写入" in allt, f"E7 撤销后保存：定义被整区指纹拦下（部件数 {len(p7)}）、原因并进收尾 toast（Y3+Y5）：{allt[-70:]!r}")
okc, fails = L.summary("s10 最终复验")
sys.exit(1 if fails else 0)
