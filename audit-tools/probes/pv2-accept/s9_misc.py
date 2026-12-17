#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""对抗杂项（S9）：读码得出的 6 个可疑交叉点逐个取证（每例一个独立浏览器）。
  M1 字段菜单「清除该字段」是否连带清掉 计算字段 / 页字段选中 / 分组（PivotZoneEditor.pivotCfgOps.clearField）
  M2 日期列做页字段并选中 → 保存：定义是否写入（面板用显示文本、保存用快照序列数）
  M3 日期列做差异档基准字段 → 保存
  M4 已分组字段做差异档基准字段：应用内显示与写出的 baseField
  M5 分组表保存后，同一会话内是否还能刷新 / 改档（判定表第 1 条 groupedField）
  M6 页字段选中项在源里消失 → 刷新 → 保存
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s9_misc.py [m1 m2 ...]
"""
import base64
import os
import re
import sys

sys.path.insert(0, os.path.dirname(__file__))
import pvlib as L  # noqa: E402)
import xlsxutil as X  # noqa: E402

OUT = "temp/verify-pv2/out/browser"
H = L.HEADER
WANT = [a for a in sys.argv[1:] if a.startswith("m")] or ["m1", "m2", "m3", "m4", "m5", "m6"]


def case(name, body):
    rig = L.Rig()
    try:
        return rig.run(body)
    finally:
        rig.close()


def parts_summary(b64):
    okb = base64.b64decode(b64)
    po = X.parts_of(okb)
    pvs = X.pivots_of(po)
    return po, pvs


def save_file(name, b64):
    p = os.path.join(OUT, name + ".xlsx")
    os.makedirs(OUT, exist_ok=True)
    open(p, "wb").write(base64.b64decode(b64))
    return p


# ---------- M1 ----------
if "m1" in WANT:
    r = case("m1", r"""
      const ws = await freshDoc('验收-M1.xlsx');
      const ref = await fillData(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], cols: ['季度'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc M1' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(2, 1, 1, 1)); await waitBar(); await openPanel();
      // 草稿里带上：页字段选中 + 计算字段（进值区）+ 数值分组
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
      const read = () => ({
        filterSel: [...panel().querySelectorAll('select.pivot-filter-select')].map(s => s.value),
        calcRows: [...panel().querySelectorAll('.pivot-calc-row')].map(x => x.getAttribute('data-calc-row')),
        calcChips: [...panel().querySelectorAll('[data-calc-field]')].map(x => x.getAttribute('data-calc-field')),
        zones: { 筛: zoneChips('筛选').map(t => t.slice(0, 4)), 行: zoneChips('行').map(t => t.slice(0, 4)), 值: zoneChips('值').map(t => t.slice(0, 5)) },
      });
      const before = read();
      // 对一个「不在任何区」的字段（日期）点「清除该字段」
      const ok = await pickOn(chipEl('日期'), '清除该字段');
      await sleep(400);
      const after = read();
      // 再看数量字段的菜单里分组摘要是否还在
      chipEl('数量').click(); await sleep(300);
      const groupSummary = document.querySelector('.pivot-group-summary')?.textContent ?? '';
      const groupEntry = !!popBtn('数值分组…');
      closePanel();
      return out({ before, after, ok, groupSummary, groupEntry });
    """)
    b, a = r["before"], r["after"]
    L.check(b["filterSel"] == ["甲"] and b["calcRows"] == ["提成"], f"M1 前置：草稿带 页字段选中{b['filterSel']} / 计算字段{b['calcRows']}（数量分组在清除后菜单里只剩「数值分组…」入口={r['groupEntry']}、无摘要={r['groupSummary']!r}，即分组也已被清）")
    L.check(a["filterSel"] == b["filterSel"] and a["calcRows"] == b["calcRows"] and a["zones"] == b["zones"], f"【发现 Y4】对不在任何区的「日期」点「清除该字段」后：页字段选中 {b['filterSel']}→{a['filterSel']}、计算字段清单 {b['calcRows']}→{a['calcRows']}、四区 行{b['zones']['行']}→{a['zones']['行']} 值{b['zones']['值']}→{a['zones']['值']}")

# ---------- M2 / M3：日期列做页字段 / 差异档基准 ----------
if "m2" in WANT:
    r = case("m2", r"""
      const ws = await freshDoc('验收-M2.xlsx');
      const ref = await fillData(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], filters: ['日期'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc M2' });
      await sleep(600);
      const ps = sh(c.sheet);
      const top = [D(ps, 'A1'), D(ps, 'B1')];
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      const sel = await waitPageSel();
      const opts = [...(sel?.querySelectorAll('option') ?? [])].map(o => o.textContent);
      setSelect(sel, '2026-01-05');
      const t = await waitToast('已更新透视表', 40);
      await sleep(400);
      const g = gridOf(ps, 0, 0, 7, 2);
      const raw = sh(ws.getSheetName()).getRange('F2').getValue();
      const disp = D(sh(ws.getSheetName()), 'F2');
      const saved = await saveB64();
      return out({ top, opts, t, g, raw, disp, bytes: saved.bytes, toasts: saved.toasts, seenLive: saved.seenLive });
    """)
    L.check(r["opts"][:3] == ["(全部)", "2026-01-05", "2026-01-20"], f"M2 日期列页字段下拉选项 = ISO 日期文本（{r['opts']}）")
    tot = [x[:2] for x in r["g"] if x[0] == "总计"]
    L.check(r["g"][0][1] == "2026-01-05" and r["g"][3][:2] == ["东区", "120"] and tot == [["总计", "120"]], f"M2 应用内选中 2026-01-05：静态区 东区 120 / 总计 120（{[x[:2] for x in r['g'][:5]]}）")
    po, pvs = parts_summary(r["bytes"])
    allt = " | ".join(list(r["toasts"]) + list(r["seenLive"]))
    L.check(len(pvs) == 1, f"M2 日期列做页字段并选中 → 保存后透视部件数 = {len(pvs)}（应为 1）；toast 全程只有：{allt[:200]!r} —— 【发现 Y2】应用内可用、保存即丢定义且无提示")
    save_file("m2-date-page", r["bytes"])

if "m3" in WANT:
    r = case("m3", r"""
      const ws = await freshDoc('验收-M3.xlsx');
      const ref = await fillData(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['日期'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc M3' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(2, 0, 1, 1)); await waitBar(); await openPanel();
      const tag = panel().querySelector('.value-tag');
      const bfOpts0 = [...(tag.querySelector('.pivot-agg-select:not(.pivot-sda-select)')?.querySelectorAll('option') ?? [])].length;
      setSelect(tag.querySelector('.pivot-sda-select'), 'difference'); await sleep(300);
      const baseItem = tag.querySelector('.pivot-sda-baseitem')?.value ?? '';
      const baseItems = [...(tag.querySelectorAll('.pivot-sda-baseitem option') ?? [])].map(o => o.textContent);
      const a = await applyPanel();
      await sleep(500);
      const g = gridOf(ps, 0, 0, 14, 2);
      const saved = await saveB64();
      return out({ a, baseItem, baseItems: baseItems.slice(0, 3), g, bytes: saved.bytes, toasts: saved.toasts, seenLive: saved.seenLive });
    """)
    L.check(r["a"]["applied"] and r["g"][1][:2] == ["2026-01-05", "0"], f"M3 应用内：日期做差异档基准（默认基准项 {r['baseItem']!r}；基准行显示 0）")
    po, pvs = parts_summary(r["bytes"])
    allt = " | ".join(list(r["toasts"]) + list(r["seenLive"]))
    L.check(len(pvs) == 1, f"M3 日期列做差异档基准 → 保存后透视部件数 = {len(pvs)}（应为 1）；toast 全程只有：{allt[:200]!r} —— 【发现 Y2】同上")
    save_file("m3-date-diff", r["bytes"])

# ---------- M4 已分组字段做差异档基准 ----------
if "m4" in WANT:
    r = case("m4", r"""
      const ws = await freshDoc('验收-M4.xlsx');
      const ref = await fillData(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['销售额'], values: [{ field: '销售额', agg: 'sum' }, { field: '销售额', agg: 'count' }], name: 'Acc M4' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(2, 0, 1, 1)); await waitBar(); await openPanel();
      chipEl('销售额').click(); await sleep(300);
      popBtn('数值分组…')?.click(); await sleep(300);
      setInput(document.querySelector('[data-testid="pivot-group-start"]'), '0');
      setInput(document.querySelector('[data-testid="pivot-group-step"]'), '100');
      setInput(document.querySelector('[data-testid="pivot-group-end"]'), '300');
      document.querySelector('[data-testid="pivot-group-apply"]')?.click(); await sleep(400);
      // 第二条值（计数）切「差异」，基准字段 = 销售额（已分组），基准项下拉给的是什么
      const tag = [...panel().querySelectorAll('.value-tag')][1];
      setSelect(tag.querySelector('.pivot-sda-select'), 'difference'); await sleep(300);
      const baseItem = tag.querySelector('.pivot-sda-baseitem')?.value ?? '';
      const baseItems = [...(tag.querySelectorAll('.pivot-sda-baseitem option') ?? [])].map(o => o.textContent);
      const pv = previewText();
      const a = await applyPanel();
      await sleep(500);
      const g = gridOf(ps, 0, 0, 10, 3);
      const saved = await saveB64();
      return out({ a, baseItem, baseItems, pv: pv.slice(0, 90), g, bytes: saved.bytes });
    """)
    L.check(bool(r["baseItems"]) and not any("-" in x for x in r["baseItems"]), f"M4 已分组字段做差异基准：基准项下拉给的是源列原值而不是桶标签（{r['baseItems'][:6]}）")
    L.check(r["a"]["applied"] and all(x[2] == "" for x in r["g"][2:-1]), f"M4 应用后差异列全部空白（预览 {r['pv']!r}；静态区 {[x[:3] for x in r['g'][:5]]}）")
    po, pvs = parts_summary(r["bytes"])
    if pvs:
        d = re.findall(r"<dataField [^>]*/>", pvs[0]["txml"])
        L.check('baseField="6"' in d[1], f"M4 写出的差异档 {d[1]} —— baseField 指向已退轴的源字段（应为追加的分组字段 6、baseItem 应是桶序）—— 【发现 J1】")
    save_file("m4-grouped-diff", r["bytes"])

# ---------- M5 分组表保存后同一会话内的可操作性 ----------
if "m5" in WANT:
    r = case("m5", r"""
      const ws = await freshDoc('验收-M5.xlsx');
      const ref = await fillData(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['销售额'], values: [{ field: '销售额', agg: 'count' }], name: 'Acc M5' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(2, 0, 1, 1)); await waitBar(); await openPanel();
      chipEl('销售额').click(); await sleep(300);
      popBtn('数值分组…')?.click(); await sleep(300);
      setInput(document.querySelector('[data-testid="pivot-group-start"]'), '0');
      setInput(document.querySelector('[data-testid="pivot-group-step"]'), '100');
      setInput(document.querySelector('[data-testid="pivot-group-end"]'), '300');
      document.querySelector('[data-testid="pivot-group-apply"]')?.click(); await sleep(400);
      const a = await applyPanel(); await sleep(500);
      const barBefore = [...(bar()?.querySelectorAll('button') ?? [])].map(b => b.textContent);
      const s1 = await saveB64();
      await sleep(2600);
      const notice = document.querySelector('.pivot-notice')?.textContent ?? '';
      const defs = ((await S.getSnapshot()).__pivotDefs || []).map(d => d.spec.name);
      const list = await S.runTask('pivot-list', {});
      sh(ws.getSheetName()).getRange('D2').setValue(220); await sleep(300);
      wb().setActiveSheet(ps); await sleep(300);
      await reselect(ps, 2, 0);
      const barAfter = [...(bar()?.querySelectorAll('button') ?? [])].map(b => b.textContent);
      barBtn('刷新')?.click();
      let t = '';
      for (let i = 0; i < 40; i++) { await sleep(120); const x = toasts()[0]; if (x) { t = x; break; } }
      await sleep(300);
      const g = gridOf(ps, 0, 0, 8, 2);
      return out({ a, barBefore, notice: notice.slice(0, 50), defs, list, t, barAfter, g });
    """)
    li = r["list"]["pivots"][0]
    L.check(r["a"]["applied"] and "字段面板" in r["barBefore"], f"M5 前置：分组应用成功、保存前工具条带字段面板（{r['barBefore']}）")
    L.check(r["defs"] == [] and li["origin"] == "imported" and li["recalc"]["supported"] is False, f"M5 保存后：会话 def 清空、表回到 imported 且 recalc=false（{li['recalc']}）")
    L.check("数值分组" in r["t"] and "字段面板" not in r["barAfter"], f"M5（已知边界）分组表保存后同一会话即只读：工具条 {r['barAfter']}，改源再点刷新 → {r['t'][:90]!r}")
    L.check(r["g"][1][:2] == ["0-100", "6"], f"M5 保存后静态区保持分组态（{[x[:2] for x in r['g'][1:4]]}）")

# ---------- M6 页字段选中项在源里消失 ----------
if "m6" in WANT:
    r = case("m6", r"""
      const ws = await freshDoc('验收-M6.xlsx');
      const ref = await fillData(ws);
      const srcName = ws.getSheetName();
      const c = await S.runTask('pivot-create', { sheet: srcName, range: ref, rows: ['区域'], filters: ['季度'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc M6' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      setSelect(await waitPageSel(), 'Q2');
      await waitToast('已更新透视表', 40); await sleep(2600);
      const g0 = gridOf(ps, 0, 0, 8, 2);
      // 源里的 Q2 全部改名 Q9
      const src = sh(srcName);
      for (let i = 0; i < 12; i++) { if (src.getRange(i + 1, 0).getValue() === 'Q2') src.getRange(i + 1, 0).setValue('Q9'); }
      await sleep(300);
      await reselect(ps, 3, 0);
      barBtn('刷新')?.click();
      const t = await waitToast('刷新', 40);
      await sleep(500);
      const g1 = gridOf(ps, 0, 0, 8, 2);
      const selVal = (await waitPageSel())?.value ?? '';
      const saved = await saveB64();
      return out({ g0, t, g1, selVal, bytes: saved.bytes, toasts: saved.toasts, seenLive: saved.seenLive });
    """)
    L.check(r["g0"][0][1] == "Q2" and [x[:2] for x in r["g0"] if x[0] == "总计"] == [["总计", "435"]], f"M6 前置：选中 Q2，总计 435（{[x[:2] for x in r['g0'][:5]]}）")
    L.check(r["g1"][0][1] == "(全部)" or r["g1"][0][1] != "Q2", f"【发现 J6】选中项在源里消失后刷新：页值格仍显示旧标签 {r['g1'][0][1]!r}、下拉当前值 {r['selVal']!r}、表只剩总计 {r['g1'][3][:2]}（toast {r['t'][:30]!r}）")
    po, pvs = parts_summary(r["bytes"])
    allt = " | ".join(list(r["toasts"]) + list(r["seenLive"]))
    L.check(len(pvs) == 1, f"M6 页字段选中项在源里消失 → 刷新后保存：透视部件数 = {len(pvs)}（应为 1，或至少透出丢弃原因）；toast 全程只有：{allt[:200]!r} —— 【发现 Y2/Y5】")
okc, fails = L.summary("s9 杂项取证")
sys.exit(1 if fails else 0)
