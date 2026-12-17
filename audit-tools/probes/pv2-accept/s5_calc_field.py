#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""主路径⑤：计算字段——面板新建公式 → 进值区 → 结果正确 → 保存写回 → 重载后仍可刷新。
附带：不支持的公式即时校验明示、重名拦截、fx 芯片菜单不给轴角色、删除连带删值条目、链式引用。
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s5_calc_field.py
"""
import base64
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
        return round(float(str(s).replace(",", "")), 6)
    except Exception:
        return str(s)


rig = L.Rig()
try:
    r = rig.run(r"""
      const ws = await freshDoc('验收-计算字段.xlsx');
      const ref = await fillData(ws);
      const srcName = ws.getSheetName();
      const c = await S.runTask('pivot-create', { sheet: srcName, range: ref, rows: ['区域'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc Calc' });
      await sleep(600);
      const ps = sh(c.sheet);
      const snap = () => gridOf(ps, 0, 0, 6, 4);
      const before = snap();
      ps.setActiveRange(ps.getRange(2, 0, 1, 1)); await waitBar();
      await openPanel();
      const addBtn = () => [...(panel()?.querySelectorAll('.pivot-calc-block button') ?? [])].find(b => b.textContent === '+ 计算字段');
      const nameIn = () => panel()?.querySelector('[data-calc-input="name"]');
      const formulaIn = () => panel()?.querySelector('[data-calc-input="formula"]');
      const saveCalc = () => panel()?.querySelector('.pivot-calc-editor-actions button.primary');
      const calcErr = () => panel()?.querySelector('.pivot-calc-error')?.textContent ?? '';
      const errs = {};
      // ① 不支持的公式（聚合函数）→ 即时校验明示
      addBtn()?.click(); await sleep(200);
      setInput(nameIn(), '坏字段'); setInput(formulaIn(), '=SUM(销售额)'); await sleep(200);
      errs.sum = calcErr(); errs.sumDisabled = !!saveCalc()?.disabled;
      // ② 语法错 / 未知字段 / 重名 / 循环
      setInput(formulaIn(), '=销售额*'); await sleep(200); errs.syntax = calcErr();
      setInput(formulaIn(), '=不存在的字段*2'); await sleep(200); errs.unknown = calcErr();
      setInput(nameIn(), '销售额'); setInput(formulaIn(), '=数量*2'); await sleep(200); errs.dup = calcErr();
      setInput(nameIn(), ''); setInput(formulaIn(), '=数量*2'); await sleep(200); errs.blank = calcErr();
      setInput(nameIn(), '提成'); setInput(formulaIn(), '=销售额*0.1'); await sleep(200); errs.ok = calcErr();
      saveCalc()?.click(); await sleep(300);
      const calcChip = panel()?.querySelector('[data-calc-field="提成"]');
      const chipText = calcChip?.textContent ?? '';
      const rowsCalc = [...(panel()?.querySelectorAll('.pivot-calc-row') ?? [])].map(x => x.getAttribute('data-calc-row'));
      // ③ fx 芯片菜单：只给值区角色，不给行/列/筛选
      calcChip?.click(); await sleep(300);
      const pops = [...document.querySelectorAll('.popover')]; const pop = pops[pops.length - 1];
      const menuBtns = pop ? [...pop.querySelectorAll('button')].map(b => b.textContent + (b.disabled ? '(禁)' : '')) : [];
      const roleLabels = pop ? [...pop.querySelectorAll('.field-menu-label')].map(x => x.textContent) : [];
      // ④ 计算字段进值区（求和）：在同一个菜单里点「求和」
      const sumBtn = pop ? [...pop.querySelectorAll('button')].find(e => e.textContent === '求和') : null;
      const sumDisabled = !!sumBtn?.disabled;
      sumBtn?.click();
      await sleep(450);
      await sleep(450);
      const valuesZone = zoneChips('值').map(t => t.slice(0, 10));
      const calcChipStill = !!panel()?.querySelector('[data-calc-field="提成"]');
      const draftSame = JSON.stringify(snap()) === JSON.stringify(before);
      const pv = previewText();
      const a = await applyPanel();
      await sleep(400);
      const after = snap();
      await undo();
      const undone = snap();
      await redo();
      const redone = snap();
      // ⑤ 链式引用：再加「提成2 = 提成 + 数量」
      await reselect(ps, 2, 0);
      await openPanel();
      addBtn()?.click(); await sleep(150);
      setInput(nameIn(), '提成2'); setInput(formulaIn(), '提成+数量'); await sleep(150);
      const chainErr = calcErr();
      saveCalc()?.click(); await sleep(250);
      const okPick2 = await pickOn(panel()?.querySelector('[data-calc-field="提成2"]'), '平均'); await sleep(450);
      const a2 = await applyPanel();
      await sleep(400);
      const after2 = snap();
      // ⑥ 删除计算字段：连带删值条目
      await reselect(ps, 2, 0);
      await openPanel();
      [...(panel()?.querySelectorAll('.pivot-calc-row') ?? [])].find(x => x.getAttribute('data-calc-row') === '提成')?.querySelector('.pivot-calc-btn.danger')?.click();
      await sleep(300);
      const calcErrAfterDel = calcErr();
      const warning = [...(panel()?.querySelectorAll('.pivot-warning') ?? [])].map(x => x.textContent).join(' / ');
      const valuesAfterDel = zoneChips('值').map(t => t.slice(0, 10));
      const applyDisabled = !![...panel().querySelectorAll('.pivot-panel-actions button')].find(b => b.textContent === '应用')?.disabled;
      const a3 = await applyPanel();
      await sleep(400);
      const after3 = snap();
      // 删除只是草稿：关面板丢弃草稿（表仍是「提成 + 提成2」两次应用后的状态）后保存
      closePanel(); await sleep(300);
      const panelGone = !panel();
      const saved = await saveB64();
      return out({ created: c.created, before, errs, chipText, rowsCalc, menuBtns, roleLabels, okPick: !!sumBtn, sumDisabled, calcChipStill, valuesZone, draftSame, pv: pv.slice(0, 70), a, after, undone, redone,
                   chainErr, okPick2, a2, after2, calcErrAfterDel, warning, valuesAfterDel, applyDisabled, a3, after3, panelGone, bytes: saved.bytes, toasts: saved.toasts });
    """)
    e = r["errs"]
    L.check("SUM" in e["sum"] and "不在支持范围" in e["sum"] and e["sumDisabled"], f"聚合函数被拒并明示（{e['sum'][:60]!r}，保存按钮置灰={e['sumDisabled']}）")
    L.check(bool(e["syntax"]), f"语法错误有提示（{e['syntax'][:50]!r}）")
    L.check("不存在的字段" in e["unknown"], f"未知字段有提示（{e['unknown'][:50]!r}）")
    L.check("重复" in e["dup"], f"与源字段重名被拦（{e['dup'][:50]!r}）")
    L.check(bool(e["blank"]), f"空名称被拦（{e['blank'][:50]!r}）")
    L.check(e["ok"] == "" and r["chipText"].startswith("提成") and "fx" in r["chipText"] and r["rowsCalc"] == ["提成"], f"合法公式保存：字段云出现 fx 芯片、清单一行（前导 = 被接受；{r['chipText']!r} / {r['rowsCalc']}）")
    L.check(not any(x in r["menuBtns"] for x in ("行字段", "列字段", "筛选")) and r["roleLabels"] == ["作为值"], f"fx 芯片菜单只给值区角色（标签 {r['roleLabels']} / 按钮 {r['menuBtns']}）")
    L.check(r["calcChipStill"], "加入值区后 fx 芯片仍在")
    L.check(r["okPick"] and any(x.startswith("提成") for x in r["valuesZone"]) and any(x.startswith("销售额") for x in r["valuesZone"]), f"计算字段进值区（值区 {r['valuesZone']}）")
    L.check(r["draftSame"] and "54.5" in r["pv"], f"草稿期画布不动、预览给出提成（{r['pv']!r}）")
    L.check(r["a"]["applied"], f"应用成功（{r['a']['toast'][:60]!r}）")
    exp = [["求和项:销售额", "列标签"], ["行标签", "求和项:销售额", "求和项:提成"], ["东区", "545", "54.5"], ["南区", "405", "40.5"], ["西区", "565", "56.5"], ["总计", "1515", "151.5"]]
    def eq(a, b):
        a2 = [list(x) for x in a if any(v != "" for v in x)]
        b2 = [list(x) for x in b if any(v != "" for v in x)]
        return len(a2) == len(b2) and all([num(v) for v in x] == [num(v) for v in y] + [""] * (len(x) - len(y)) for x, y in zip(a2, b2))
    got = trim(pad(r["after"], 5))
    L.check(eq(got, exp), f"应用后静态区 = 逐行求值再聚合的 oracle（{got}）")
    L.check(trim(pad(r["undone"])) == trim(pad(r["before"])), "撤销一步：回单值布局")
    L.check(trim(pad(r["redone"])) == got, "重做：恢复")
    L.check(r["chainErr"] == "" and r["okPick2"] and r["a2"]["applied"], f"链式引用（提成2 = 提成 + 数量）可保存并应用（{r['chainErr'][:40]!r} / {r['a2']['toast'][:50]!r}）")
    g2 = trim(pad(r["after2"], 5))
    # 提成2 逐行 = 销售额*0.1 + 数量；东区 5 行: 12+2, 4.5+3, 8+1, 9.5+2, 20.5+4 → 平均 = 66.5/5 = 13.3（非线性：≠ 对聚合值求值）
    L.check(g2[1] == ["行标签", "求和项:销售额", "求和项:提成", "平均值项:提成2"] and [num(v) for v in g2[2]] == ["东区", 545, 54.5, 13.3], f"链式计算字段逐行求值（东区行 {g2[2] if len(g2) > 2 else g2}）")
    L.check(r["applyDisabled"] and not r["a3"]["applied"] and r["panelGone"], f"删除被引用的计算字段：连带删值条目、应用置灰、关面板丢弃草稿（警示条 {r['warning'][:60]!r}；编辑器里的具体原因 {r['calcErrAfterDel'][:50]!r}；值区 {r['valuesAfterDel']}）")
    okb = base64.b64decode(r["bytes"])
    os.makedirs(OUT, exist_ok=True)
    open(os.path.join(OUT, "s5-calc.xlsx"), "wb").write(okb)
    po = X.parts_of(okb)
    pv = X.pivots_of(po)
    L.check(len(pv) == 1, f"保存：恰 1 个透视部件（{len(okb)} 字节）")
    if pv:
        t = pv[0]["txml"]
        fails = X.check_pivot(po, pv[0], H, calc=["提成", "提成2"], rows=["区域"], cols=[], values=["销售额", "提成", "提成2"], static_host="数据透视表")
        L.check(not fails, f"独立判读：两个计算字段的 cacheField@formula + dataField@fld（{fails}）")
        L.check('formula="销售额*0.1" databaseField="0"' in pv[0]["cxml"] and 'formula="提成+数量" databaseField="0"' in pv[0]["cxml"] and 'formula="="' not in pv[0]["cxml"], "写出 formula 不带前导 =、databaseField=0")
        ov = X.openpyxl_view(okb)
        L.check(bool(ov) and ov[0]["formulas"] == [("提成", "销售额*0.1"), ("提成2", "提成+数量")] and [d[1] for d in ov[0]["dataFields"]] == [3, 6, 7] and len(ov[0]["cacheFields"]) == 8, f"openpyxl 读回 formula / fld（{ov[0] if ov else None}）")
        sv = trim(X.sheet_values(okb, "数据透视表", 8, 4))
        L.check([[x[0]] + [num(v) for v in x[1:]] for x in sv] == [[x[0]] + [num(v) for v in x[1:]] for x in g2], "产物静态区（openpyxl 读）= 应用后的静态区")
finally:
    rig.close()

# ---- 重载：保存产物当导入文件打开 → 白名单内计算字段应可刷新 ----
rig = L.Rig()
try:
    v = rig.load_file(os.path.join(OUT, "s5-calc.xlsx"), "验收-计算字段-重载.xlsx")
    r = rig.run(r"""
      await sleep(900);
      const list = await S.runTask('pivot-list', {});
      const src = sh('Sheet1');
      src.getRange('D2').setValue(220); await sleep(300);
      wb().setActiveSheet(sh('数据透视表')); await sleep(300);
      document.querySelector('.pivot-notice .pivot-refresh-btn')?.click();
      const toast = await waitToast('已按当前数据刷新', 40);
      await sleep(400);
      const ps = sh('数据透视表');
      const g = gridOf(ps, 0, 0, 6, 3);
      return out({ list, toast, g });
    """)
    li = str(r["list"])
    L.check("Acc Calc" in li and "recalc" in li and "False" not in li.replace("False", "False"), f"重载后 pivot-list（{li[:260]}）")
    g = trim(pad(r["g"], 4))
    L.check([x[0] for x in g[1:]] == ["行标签", "东区", "南区", "西区", "总计"] and num(g[-1][2]) == 161.5 and num(g[-1][1]) == 1615, f"重载后改源 → 提示条刷新：提成列按新源重算（总计 {g[-1]}，期望 1615 / 161.5）")
    L.check([x[0] for x in g[1:]] == ["行标签", "东区", "南区", "西区", "总计"] and num(g[-1][2]) == 161.5 and num(g[-1][1]) == 1615, f"重载后改源 → 提示条刷新：提成列按新源重算（总计 {g[-1]}，期望 1615 / 161.5）")
finally:
    rig.close()
okc, fails = L.summary("s5 计算字段")
sys.exit(1 if fails else 0)
