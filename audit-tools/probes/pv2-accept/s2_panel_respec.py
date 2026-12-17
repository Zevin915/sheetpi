#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""主路径②：字段面板改档——会话表点选换区 → 应用 → 静态区重排 → 保存 → 解包透视 XML 已更新。
附带：草稿期画布不动、取消丢弃草稿、第二次改档、撤销两步回原布局；另一个文档验「撤销后保存的定义丢弃透出」。
数据自造；期望值来自独立 oracle（注意：面板把字段加进区时按源列序排列，季度=第 0 列 → 行区外层）。
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s2_panel_respec.py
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
COL = ("Q1", "Q2", "Q3", "Q4")
REG = ("东区", "南区", "西区")
H = L.HEADER


def s(rows):
    return sum(r[3] for r in rows)


def exp_matrix():
    """行=区域 列=季度"""
    rows = [["求和项:销售额", "列标签"], ["行标签", *COL, "总计"]]
    for g in REG:
        rows.append([g, *[str(s([r for r in R if r[1] == g and r[0] == q])) for q in COL], str(s([r for r in R if r[1] == g]))])
    rows.append(["总计", *[str(s([r for r in R if r[0] == q])) for q in COL], str(s(R))])
    return rows


def exp_two_level(outer_idx, outer_vals, inner_idx, inner_vals):
    """两级行（外层小计开）：外层 → [外层, 小计]，内层只列该外层下出现的项"""
    rows = [["行标签", "求和项:销售额"]]
    for o in outer_vals:
        sub = [r for r in R if r[outer_idx] == o]
        if not sub:
            continue
        rows.append([o, str(s(sub))])
        for i in inner_vals:
            cell = [r for r in sub if r[inner_idx] == i]
            if cell:
                rows.append([i, str(s(cell))])
    rows.append(["总计", str(s(R))])
    return rows


def norm(g, ncols=6):
    return [[("" if v is None else str(v)) for v in row[:ncols]] + [""] * (ncols - len(row[:ncols])) for row in g]


def pad(g, n=6):
    return [list(row) + [""] * (n - len(row)) for row in g]


def trim(g):
    """去掉全空行与右侧全空列"""
    g = [row for row in g if any(v != "" for v in row)]
    if not g:
        return g
    last = max(i for row in g for i, v in enumerate(row) if v != "")
    return [row[: last + 1] for row in g]


rig = L.Rig()
try:
    r = rig.run(r"""
      const ws = await freshDoc('验收-面板.xlsx');
      const ref = await fillData(ws);
      const srcName = ws.getSheetName();
      const c = await S.runTask('pivot-create', { sheet: srcName, range: ref, rows: ['区域'], cols: ['季度'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc Panel' });
      await sleep(600);
      const ps = sh(c.sheet);
      const snapGrid = () => gridOf(ps, 0, 0, 22, 8);
      const before = snapGrid();
      ps.setActiveRange(ps.getRange(25, 8, 1, 1)); await sleep(1200);
      const barOutside = !!bar();
      ps.setActiveRange(ps.getRange(2, 1, 1, 1));
      const barCame = await waitBar();
      const barName = bar()?.getAttribute('data-pivot') ?? '';
      const barBtns = [...(bar()?.querySelectorAll('button') ?? [])].map(b => b.textContent);
      const p = await openPanel();
      const panelName = p?.getAttribute('data-pivot') ?? '';
      const chips = [...(p?.querySelectorAll('.field-chip-btn') ?? [])].map(b => b.getAttribute('data-calc-field') || [...b.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(''));
      const zones0 = { 筛选: zoneChips('筛选'), 列: zoneChips('列'), 行: zoneChips('行'), 值: zoneChips('值').map(t => t.slice(0, 8)) };
      const moved = await pickOn(chipEl('季度'), '行字段');
      await sleep(450);
      const draftCanvasSame = JSON.stringify(snapGrid()) === JSON.stringify(before);
      const zones1 = { 列: zoneChips('列'), 行: zoneChips('行') };
      const pv1 = previewText();
      const applyBtn1 = [...(panel()?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '应用');
      const applyEnabled = !!applyBtn1 && !applyBtn1.disabled;
      const a1 = await applyPanel();
      await sleep(400);
      const after1 = snapGrid();
      ps.setActiveRange(ps.getRange(2, 0, 1, 1)); await waitBar();
      await openPanel();
      const zones2 = { 列: zoneChips('列'), 行: zoneChips('行') };
      await pickOn(chipEl('产品'), '行字段'); await sleep(300);
      const draftCancelPreview = previewText().includes('甲');
      [...(panel()?.querySelectorAll('.pivot-panel-actions button') ?? [])].find(b => b.textContent === '取消')?.click();
      await sleep(300);
      const cancelClosed = !panel();
      const cancelCanvasSame = JSON.stringify(snapGrid()) === JSON.stringify(after1);
      await openPanel();
      await pickOn(chipEl('季度'), '列字段'); await sleep(300);
      const a2 = await applyPanel();
      await sleep(400);
      const after2 = snapGrid();
      await undo(); await undo();
      const undone2 = snapGrid();
      await redo(); await redo();
      const redone2 = snapGrid();
      const savedOk = await saveB64();
      await sleep(300);
      const toastOk = toasts().join(' | ');
      return out({ created: c.created, barOutside, barCame, barName, barBtns, panelName, chips, zones0, moved, draftCanvasSame, zones1, pv1: pv1.slice(0, 80), applyEnabled, a1,
                   after1, zones2, draftCancelPreview, cancelClosed, cancelCanvasSame, a2, after2, undone2, redone2,
                   okBytes: savedOk.bytes, okDialogs: savedOk.dialogs, toastOk, before });
    """)
    L.check(not r["barOutside"] and r["barCame"], "选区在表外无工具条、表内出现工具条")
    L.check(r["barName"] == "Acc Panel" and "字段面板" in r["barBtns"] and "刷新" in r["barBtns"], f"工具条带表名与按钮（{r['barName']} / {r['barBtns']}）")
    L.check(r["panelName"] == "Acc Panel", f"面板打开（data-pivot={r['panelName']}）")
    L.check(r["chips"] == H, f"字段云 = 源表头（{r['chips']}）")
    z0 = r["zones0"]
    L.check(any(x.startswith("季度") for x in z0["列"]) and any(x.startswith("区域") for x in z0["行"]) and any("销售额" in x for x in z0["值"]), f"面板四区回填当前 spec（{z0}）")
    L.check(r["moved"] and r["draftCanvasSame"], "草稿：菜单把季度挪到行区，画布不动")
    z1 = r["zones1"]
    L.check(any(x.startswith("季度") for x in z1["行"]) and not any(x.startswith("季度") for x in z1["列"]), f"草稿四区：季度已从列区换到行区（{z1}）")
    L.check(r["applyEnabled"], "「应用」按钮可点")
    L.check(r["a1"]["applied"] and "已更新透视表「数据透视表」（17 行 × 2 列）" in r["a1"]["toast"], f"应用成功：面板关闭 + toast（{r['a1']['toast'][:70]!r}）")
    got1 = trim(norm(r["after1"], 8))
    exp1 = exp_two_level(0, COL, 1, REG)
    L.check(got1 == exp1, f"应用后静态区 = 独立 oracle 的两级行布局（季度外层 / 区域内层，17 行 × 2 列，旧列区 C~F 清干净）\n      实际 {got1[:5]}…\n      期望 {exp1[:5]}…")
    z2 = r["zones2"]
    L.check(any(x.startswith("季度") for x in z2["行"]) and not any(x.startswith("季度") for x in z2["列"]), f"重开面板回填改档后的四区（{z2}）")
    L.check(r["draftCancelPreview"] and r["cancelClosed"] and r["cancelCanvasSame"], "取消：草稿丢弃、画布不动")
    L.check(r["a2"]["applied"], f"第二次改档应用成功（{r['a2']['toast'][:60]!r}）")
    got2 = trim(norm(r["after2"], 8))
    L.check(got2 == pad(exp_matrix()), "第二次改档：静态区回到 行=区域 × 列=季度（两级行多出来的行被清掉）")
    u2 = trim(norm(r["undone2"], 8))
    L.check(u2 == pad(exp_matrix()) and trim(norm(r["before"], 8)) == pad(exp_matrix()), "撤销两步：回到最初布局（与改档前逐格相同）")
    L.check(trim(norm(r["redone2"], 8)) == pad(exp_matrix()), "重做两步：回到第二次改档后的布局")
    okb = base64.b64decode(r["okBytes"])
    os.makedirs(OUT, exist_ok=True)
    path, n = os.path.join(OUT, "s2-respec.xlsx"), len(okb)
    open(path, "wb").write(okb)
    po = X.parts_of(okb)
    pv = X.pivots_of(po)
    L.check(len(pv) == 1, f"保存：恰 1 个透视部件（{[p['table'] for p in pv]}；{n} 字节 → {path}；对话框 {r['okDialogs']}）")
    if pv:
        t = pv[0]["txml"]
        fails = X.check_pivot(po, pv[0], H, rows=["区域"], cols=["季度"], values=["销售额"], static_host="数据透视表")
        L.check(not fails, f"独立判读：部件字段空间与轴下标（{fails}）")
        loc = re.search(r'location ref="([^"]*)"', t).group(1)
        L.check("透视表已保留" in r["toastOk"], f"保存 toast（{r['toastOk'][:90]!r}）")
        sv = X.sheet_values(okb, "数据透视表", 22, 8)
        L.check(trim(sv) == pad(exp_matrix()), "产物里的静态区（openpyxl 读）= oracle 的 行=区域 × 列=季度")
        L.check(loc == "A1:F6", f"location ref 与静态区尺寸一致（{loc}）")
        ov = X.openpyxl_view(okb)
        L.check(bool(ov) and ov[0]["name"] == "Acc Panel" and ov[0]["rowFields"] == [1] and ov[0]["colFields"] == [0] and ov[0]["dataFields"][0][1] == 3 and ov[0]["location"] == "A1:F6", f"openpyxl 对象模型读回（{ov}）")
        L.check('refreshOnLoad="1"' in pv[0]["cxml"] and 'saveData="0"' in pv[0]["cxml"], "缓存 saveData=0 + refreshOnLoad=1")
finally:
    rig.close()

# ---- 第二个文档：改档 → 撤销一步 → 保存（静态区回到旧布局、def 是新布局）→ 定义丢弃并透出 ----
rig = L.Rig()
try:
    r = rig.run(r"""
      const ws = await freshDoc('验收-面板-撤销保存.xlsx');
      const ref = await fillData(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], cols: ['季度'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc PanelDrop' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(2, 1, 1, 1)); await waitBar();
      await openPanel();
      await pickOn(chipEl('季度'), '行字段'); await sleep(300);
      const a = await applyPanel();
      await sleep(400);
      const applied = gridOf(ps, 0, 0, 3, 2);
      await undo();
      const undone = gridOf(ps, 0, 0, 3, 6);
      const saved = await saveB64();
      await sleep(300);
      await sleep(1500);
      return out({ applied: a.applied, afterApply: applied, undone, bytes: saved.bytes, toast: [...saved.toasts, ...saved.seenLive].join(' | ') });
    """)
    L.check(r["applied"] and r["afterApply"][0][0] == "行标签" and r["undone"][0][0] == "求和项:销售额", f"改档后撤销一步：静态区回旧布局（{r['afterApply'][0][:2]} → {r['undone'][0][:3]}）")
    pb = base64.b64decode(r["bytes"])
    pdrop = X.parts_of(pb)
    n_pt = len([n for n in pdrop if n.startswith("xl/pivotTables/pivotTable") and n.endswith(".xml")])
    sv = trim(X.sheet_values(pb, "数据透视表", 8, 8))
    L.check(n_pt == 0 and "定义未写入" in r["toast"], f"撤销后保存：文件不含透视部件（{n_pt} 个），且「定义未写入」toast 实际渲染过（【发现 Y5】下载保存路径该 toast 被同批次的「已下载」顶掉，从未显示；观察到的 toast：{r['toast'][:150]!r}）")
    L.check(sv == pad(exp_matrix()), "撤销后保存：文件里静态区 = 旧布局原值（数据无损）")
finally:
    rig.close()
okc, fails = L.summary("s2 字段面板改档")
sys.exit(1 if fails else 0)
