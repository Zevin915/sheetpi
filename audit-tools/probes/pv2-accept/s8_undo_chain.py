#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""对抗 A-5：撤销链深混合——同一张会话表连续 6 步异构操作（面板换区 / 加页字段 / 改源 / 单表刷新 /
加计算字段 / 加数值分组），逐步撤销 7 步核对每一步回到的操作后状态，再逐步重做；末态保存后独立判读。
另：发现 F-B——「应用分组 → 应用清除 → 撤销 → 保存」写出的是无分组的定义 + 有分组的静态区。
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s8_undo_chain.py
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

rig = L.Rig()
try:
    r = rig.run(r"""
      const ws = await freshDoc('验收-撤销链.xlsx');
      const ref = await fillData(ws);
      const srcName = ws.getSheetName();
      const c = await S.runTask('pivot-create', { sheet: srcName, range: ref, rows: ['区域'], cols: ['季度'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc Undo' });
      await sleep(600);
      const ps = sh(c.sheet);
      const snap = () => gridOf(ps, 0, 0, 24, 5);
      const addCalc = async () => {
        [...(panel()?.querySelectorAll('.pivot-calc-block button') ?? [])].find(b => b.textContent === '+ 计算字段')?.click(); await sleep(150);
        setInput(panel().querySelector('[data-calc-input="name"]'), '提成');
        setInput(panel().querySelector('[data-calc-input="formula"]'), '销售额*0.1'); await sleep(150);
        panel().querySelector('.pivot-calc-editor-actions button.primary')?.click(); await sleep(250);
        return pickOn(panel().querySelector('[data-calc-field="提成"]'), '求和');
      };
      const g = [];  // 每步操作后的静态区快照
      const st = [];
      const undoN = () => window.__SHEETPI_DAILY__.undoRedoStatus();
      g.push(snap()); st.push(JSON.stringify(undoN()));
      // s1 面板换区：季度 → 行
      ps.setActiveRange(ps.getRange(2, 1, 1, 1)); await waitBar(); await openPanel();
      await pickOn(chipEl('季度'), '行字段'); await sleep(300);
      const a1 = await applyPanel(); await sleep(500); g.push(snap()); st.push(JSON.stringify(undoN()));
      // s2 加页字段 产品=甲（触发锚点迁移 A1 → A3）
      await reselect(ps, 2, 0); await openPanel();
      await pickOn(chipEl('产品'), '筛选'); await sleep(300);
      setSelect(panel().querySelector('select.pivot-filter-select'), '甲'); await sleep(250);
      const a2 = await applyPanel(); await sleep(500); g.push(snap()); st.push(JSON.stringify(undoN()));
      // s3 改源
      sh(srcName).getRange('D2').setValue(220); await sleep(350); g.push(snap()); st.push(JSON.stringify(undoN()));
      // s4 工具条单表刷新
      await sleep(2600);   // 等上一步的「已更新透视表」toast 消失，再点刷新抓 toast
      await reselect(ps, 3, 0); barBtn('刷新')?.click();
      const t4 = await waitToast('已按当前数据刷新', 40); await sleep(400);
      g.push(snap()); st.push(JSON.stringify(undoN()));
      // s5 加计算字段
      await reselect(ps, 3, 0); await openPanel();
      await addCalc(); await sleep(400);
      const a5 = await applyPanel(); await sleep(500); g.push(snap()); st.push(JSON.stringify(undoN()));
      // s6 加数值分组（数量 进行区并分组 0/3/6）
      await reselect(ps, 3, 0); await openPanel();
      await pickOn(chipEl('数量'), '行字段'); await sleep(300);
      chipEl('数量').click(); await sleep(300);
      popBtn('数值分组…')?.click(); await sleep(300);
      setInput(document.querySelector('[data-testid="pivot-group-start"]'), '0');
      setInput(document.querySelector('[data-testid="pivot-group-step"]'), '3');
      setInput(document.querySelector('[data-testid="pivot-group-end"]'), '6');
      document.querySelector('[data-testid="pivot-group-apply"]')?.click(); await sleep(400);
      const a6 = await applyPanel(); await sleep(500); g.push(snap()); st.push(JSON.stringify(undoN()));
      // 逐步撤销 7 步
      const u = [];
      for (let i = 0; i < 7; i++) { await undo(); u.push(snap()); }
      const sheetsAfter = wb().getSheets().map(s => s.getSheetName()).join(',');
      // 逐步重做 7 步
      const rd = [];
      let ps2 = ps;
      for (let i = 0; i < 7; i++) {
        await redo();
        ps2 = wb().getSheetByName('数据透视表') ?? ps;   // 撤销到建表那步后工作表被移除，重做后要重新取
        rd.push(gridOf(ps2, 0, 0, 24, 5));
      }
      const srcD2 = sh(srcName).getRange('D2').getValue();
      const saved = await saveB64();
      return out({ created: c.created, a1, a2, t4, a5, a6, g, st, u, sheetsAfter, rd, srcD2, bytes: saved.bytes, toasts: saved.toasts });
    """)
    g, u, rd = r["g"], r["u"], r["rd"]
    same = lambda a, b: a == b  # noqa: E731
    L.check(all(x["applied"] for x in (r["a1"], r["a2"], r["a5"], r["a6"])) and "已按当前数据刷新 1 张" in r["t4"] and r["g"][4] != r["g"][3], f"6 步操作都成功（刷新后静态区确有变化）（{[x['toast'][:26] for x in (r['a1'], r['a2'], r['a5'], r['a6'])]} / {r['t4'][:20]}）")
    undos = [int(s.split('"undos":')[1].split(",")[0]) for s in r["st"]]
    L.check(undos == [undos[0] + i for i in range(7)], f"每步操作 = 恰好一个撤销步（undos 序列 {undos}）")
    # 撤销第 k 步后的静态区 = 第 (7-k) 步操作后（s3 改源不动静态区，所以 u3==g2==g3）
    exp = [g[5], g[4], g[3], g[2], g[1], g[0]]
    names = ["u1=s5 后", "u2=s4 后", "u3=s3 后（刷新撤销，静态区=刷新前）", "u4=s2 后（源编辑撤销，静态区不变）", "u5=s1 后", "u6=初始"]
    for k in range(6):
        L.check(same(u[k], exp[k]), f"撤销 {names[k]}：静态区逐格 = 该步操作后的快照")
    L.check(r["sheetsAfter"] == "Sheet1", f"撤销第 7 步：透视表工作表被移除（剩余 {r['sheetsAfter']}）")
    opnames = ["建表", "s1 面板换区", "s2 加页字段（锚点迁移）", "s3 改源", "s4 单表刷新", "s5 加计算字段", "s6 加数值分组"]
    for k in range(6):
        L.check(same(rd[k], g[k]), f"重做第 {k + 1} 步（{opnames[k]}）：静态区 = 该步操作后的快照")
    L.check(same(rd[6], g[6]) and r["srcD2"] == 220, "重做第 7 步（s6 加数值分组）：回到末态（源 D2=220）")
    okb = base64.b64decode(r["bytes"])
    open(os.path.join(OUT, "a5-undo-chain.xlsx"), "wb").write(okb)
    po = X.parts_of(okb)
    pvs = X.pivots_of(po)
    L.check(len(pvs) == 1, f"末态保存：恰 1 个透视部件（{len(okb)} 字节）")
    if pvs:
        fails = X.check_pivot(po, pvs[0], H, calc=["提成"], groups=[("数量", "row")], rows=["季度", "区域", "数量"], cols=[], values=["销售额", "提成"], page="产品", page_item="甲", static_host="数据透视表")
        L.check(not fails, f"末态独立判读（筛选 + 计算字段 + 数值分组 + 三级行 全叠加；{fails}）")
        sv = X.sheet_values(okb, "数据透视表", 24, 5)
        L.check([row[:5] for row in sv] == [[("" if v is None else str(v)) for v in row] for row in r["g"][6]], "产物静态区（openpyxl 读）= 应用内末态")
finally:
    rig.close()

# ---------------- 发现 F-B：应用分组 → 应用清除 → 撤销 → 保存 ----------------
rig = L.Rig()
try:
    r = rig.run(r"""
      const ws = await freshDoc('验收-撤销后保存.xlsx');
      const ref = await fillData(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['销售额'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc Mismatch' });
      await sleep(600);
      const ps = sh(c.sheet);
      const groupOnce = async () => {
        chipEl('销售额').click(); await sleep(300);
        popBtn('数值分组…')?.click(); await sleep(300);
        setInput(document.querySelector('[data-testid="pivot-group-start"]'), '0');
        setInput(document.querySelector('[data-testid="pivot-group-step"]'), '100');
        setInput(document.querySelector('[data-testid="pivot-group-end"]'), '300');
        document.querySelector('[data-testid="pivot-group-apply"]')?.click(); await sleep(400);
        return applyPanel();
      };
      ps.setActiveRange(ps.getRange(2, 0, 1, 1)); await waitBar(); await openPanel();
      const a1 = await groupOnce(); await sleep(500);
      const gGrouped = gridOf(ps, 0, 0, 16, 2);
      await reselect(ps, 2, 0); await openPanel();
      chipEl('销售额').click(); await sleep(300);
      popBtn('清除分组')?.click(); await sleep(400);
      const a2 = await applyPanel(); await sleep(500);
      const gLeaf = gridOf(ps, 0, 0, 16, 2);
      await undo();
      const gUndo = gridOf(ps, 0, 0, 16, 2);
      const saved = await saveB64();
      return out({ a1, a2, gGrouped, gLeaf, gUndo, bytes: saved.bytes, toasts: saved.toasts, seenLive: saved.seenLive });
    """)
    L.check(r["a1"]["applied"] and r["a2"]["applied"] and r["gUndo"] == r["gGrouped"] and r["gLeaf"] != r["gGrouped"], "分组 → 清除分组 → 撤销：静态区回到分组态")
    okb = base64.b64decode(r["bytes"])
    open(os.path.join(OUT, "f-b-undo-then-save.xlsx"), "wb").write(okb)
    po = X.parts_of(okb)
    pvs = X.pivots_of(po)
    n_pt = len(pvs)
    has_group = bool(pvs) and "<fieldGroup" in pvs[0]["cxml"]
    sv = X.sheet_values(okb, "数据透视表", 16, 2)
    static_grouped = any("0-100" in row for row in sv)
    L.check(not (n_pt == 1 and static_grouped and not has_group), f"【发现 Y3】撤销后保存：文件静态区是分组态（{static_grouped}）、透视部件 {n_pt} 个、部件{'不' if not has_group else ''}带 fieldGroup —— 表头指纹相同拦不住，写出与静态区不一致的定义（toast {[t[:40] for t in r['toasts']][:3]}）")
    print("   F-B 现场 memo：静态区前 6 行", [x for x in sv[:6]])
finally:
    rig.close()
okc, fails = L.summary("s8 撤销链深混合")
sys.exit(1 if fails else 0)
