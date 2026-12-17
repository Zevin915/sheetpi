#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""复核探针 s15（补修③，浏览器端到端）：「按列口径单解」拿不到口径的两类列——应用内 → 保存 → 重载 → 应用内再刷新。
数据自造；期望值来自独立 oracle（d/m/yyyy 口径：5/1/2026 = 1 月 5 日；12 小时制：9:00 PM / 下午 = 21:00）。

  E1 d/m/yyyy 列、日都不超过 12（整列没有 >12 的位，compute 的 columnDateOrder 拿不到口径）
     （a）带镜像行 1/5/2026（d/m = 5 月 1 日）  （b）不带镜像行
  E2 12 小时制日期时间列（m/d/yyyy h:mm AM/PM → 显示成 上午/下午）：应用内与保存
  E3 重载后选中日期在源里消失 → 刷新（导入分支的失效选中项处理，观察项）

用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s15_dm_reseed.py
"""
import base64
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pvlib as L  # noqa: E402
import xlsxutil as X  # noqa: E402

OUT = "temp/verify-pv2/out/browser"
EPOCH = L.EPOCH
Z5 = "【发现 Z5】无证据的 d/m 列在应用内刷新这条路上没有口径（缺省按 m/d 读）"
J8 = "【建议 J8】导入分支刷新不清洗失效的页字段选中项（会话分支按 J6 回 (全部)）"
Z7 = "【发现 Z7】保存时重算 location 没带列口径"
Z4 = "【建议 Z4】候选集还没收的显示格式（12 小时制的 上午/下午）"
_check0 = L.check


def check(cond, msg):
    if " —— " in msg:
        head, tail = msg.split(" —— ", 1)
        msg = head if cond else head + " —— " + tail
    _check0(cond, msg)


def serial(iso):
    y, m, d = (int(x) for x in iso.split("-"))
    return (L.dt.date(y, m, d) - EPOCH).days


def stamp(iso, hhmm):
    h, mi = (int(x) for x in hhmm.split(":"))
    return round(serial(iso) + (h * 3600 + mi * 60) / 86400, 6)


def pad(g, n=2):
    return [[("" if v is None else str(v)) for v in row[:n]] + [""] * (n - len(row[:n])) for row in g]


def trim(g, n=2):
    g = [list(row[:n]) + [""] * (n - len(row[:n])) for row in g]
    while g and all(v == "" for v in g[-1]):
        g.pop()
    last = max((i for row in g for i, v in enumerate(row) if v != ""), default=-1)
    return [row[: last + 1] for row in g]


def eq(a, b):
    return [x[:2] for x in a] == [x[:2] for x in b]


JS_HELPERS = r"""
  // 语言无关的保存（英文界面按钮 title 不是「保存」）与「画布稳定」等待（不靠 toast 文案）
  const saveAny = async () => {
    try { Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }); } catch (e) {}
    let captured = null;
    const orig = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => { captured = b; return 'blob:sheetpi-captured'; };
    const saveBtn = [...document.querySelectorAll('button.icon-btn')].find(b => /^(保存|Save)/i.test(b.getAttribute('title') || ''));
    saveBtn?.click(); await sleep(700);
    for (let i = 0; i < 6 && !captured; i++) {
      const mask = document.querySelector('.modal-mask');
      if (mask) { const btns = [...(mask.querySelectorAll('.modal-actions button') ?? [])]; (mask.querySelector('.modal-actions button.primary') || btns[btns.length - 1])?.click(); }
      for (let j = 0; j < 20 && !captured; j++) await sleep(150);
    }
    for (let j = 0; j < 4; j++) await sleep(150);
    URL.createObjectURL = orig;
    if (!captured) return null;
    const ab = await captured.arrayBuffer(); const u8 = new Uint8Array(ab); let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const settle = async (ps) => { let prev = '@'; for (let i = 0; i < 50; i++) { const cur = JSON.stringify(gridOf(ps, 0, 0, 8, 2)); if (cur === prev && i > 4) return; prev = cur; await sleep(200); } };
  const pivotSheet = () => wb().getSheets().find(s => /^(数据透视表|Pivot)/.test(s.getSheetName())) ?? wb().getSheets().find(s => s.getSheetName() !== 'Sheet1');
"""


def case(body, rig=None, lang=None):
    rig = rig or L.Rig()
    try:
        if lang == "en-US":
            rig.ev("localStorage.setItem('sheetpi.ui.lang', 'en-US'); location.reload(); true")
            for _ in range(60):
                import time
                time.sleep(0.5)
                try:
                    if rig.ev("typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api && !!window.__SHEETPI__.runTask && !!window.__SHEETPI__.JSZip", raw=True):
                        break
                except Exception:
                    pass
            rig.ev("new Promise(r => setTimeout(r, 1500))")
        return rig.run(JS_HELPERS + body)
    finally:
        rig.close()


def loaded(path, name, lang=None):
    rg = L.Rig()
    rg.load_file(path, name)
    if lang == "en-US":
        rg.ev("localStorage.setItem('sheetpi.ui.lang', 'en-US'); location.reload(); true")
        import time
        for _ in range(60):
            time.sleep(0.5)
            try:
                if rg.ev("typeof window.__SHEETPI__ === 'object' && !!window.__SHEETPI__.api && !!window.__SHEETPI__.JSZip", raw=True):
                    break
            except Exception:
                pass
        with open(path, "rb") as f:
            rg.load_file(path, name)
    return rg


def shared_dates(parts, p, field):
    cf = [c for c in X.kid(X.ET.fromstring(p["cxml"]), "cacheFields") if c.get("name") == field][0]
    si = X.kid(cf, "sharedItems")
    return [(X.local(it.tag), it.get("v")) for it in (list(si) if si is not None else [])]


def page_item_date(okb, field):
    pvs = X.pivots_of(X.parts_of(okb))
    if len(pvs) != 1:
        return None, len(pvs)
    items = shared_dates(X.parts_of(okb), pvs[0], field)
    pg = (re.search(r'<pageField [^>]*/>', pvs[0]["txml"]) or [""])[0]
    it = int((re.search(r'item="(\d+)"', pg) or ["", "-1"])[1])
    return ((items[it][1] or "").replace("T00:00:00", "") if 0 <= it < len(items) else f"{pg} / {items}"), len(pvs)


def location_ref(okb):
    pvs = X.pivots_of(X.parts_of(okb))
    if len(pvs) != 1:
        return None
    return (re.search(r'<location ref="([^"]*)"', pvs[0]["txml"]) or ["", None])[1]


def static_rows(okb, sheet="数据透视表"):
    return len([x for x in X.sheet_values(okb, sheet, 8, 2) if any(x)])


def reloaded_refresh(rig, src_edit_js):
    """（已加载文件的浏览器）读画布下拉选中项 → 改源 → 提示条刷新"""
    return rig.run(JS_HELPERS + r"""
      await sleep(600);
      const ps = pivotSheet();
      const before = gridOf(ps, 0, 0, 8, 2);
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      const sel = await waitPageSel();
      const opts = [...(sel?.querySelectorAll('option') ?? [])].map(o => ({ v: o.value, s: o.selected }));
      __EDIT__;
      await sleep(300);
      document.querySelector('.pivot-notice .pivot-refresh-btn')?.click();
      await sleep(900);
      const after = gridOf(ps, 0, 0, 8, 2);
      return out({ before, after, opts, sheet: ps.getSheetName() });
    """.replace("__EDIT__", src_edit_js))


# ---------------- E1 d/m/yyyy 列（日都不超过 12） ----------------
DM_ROWS = [("2026-01-05", "东区", 100), ("2026-02-05", "东区", 200), ("2026-03-05", "西区", 300), ("2026-05-01", "南区", 999)]
H15 = ["日期", "区域", "销售额"]
SEL = "5/1/2026"  # d/m/yyyy 口径的 1 月 5 日


def js_fill(var, rows, fmt):
    data = [[serial(iso), region, amount] for iso, region, amount in rows]
    return "const fill%s = async (ws) => { ws.getRange(0, 0, 1, 3).setValues([__H15__]); ws.getRange(1, 0, %d, 3).setValues(%s); ws.getRange(1, 0, %d, 1).setNumberFormat(%s); await sleep(400); return 'A1:C%d'; };" % (
        var, len(rows), json.dumps(data), len(rows), json.dumps(fmt), 1 + len(rows))


def dm_run(rows, name, pivot_name):
    pre = "const __H15__ = %s;" % json.dumps(H15) + js_fill("Dm", rows, "d/m/yyyy")
    return case(pre + r"""
      const ws = await freshDoc(__NAME__);
      const ref = await fillDm(ws);
      const disp = gridOf(ws, 1, 0, __N__, 1).map(r => r[0]);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], filters: ['日期'], values: [{ field: '销售额', agg: 'sum' }], name: __PNAME__ });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      setSelect(await waitPageSel(), __SEL__);
      await settle(ps);
      const g = gridOf(ps, 0, 0, 8, 2);
      await sleep(2600);
      return out({ disp, g, b64: await saveAny() });
    """.replace("__NAME__", json.dumps(name)).replace("__PNAME__", json.dumps(pivot_name)).replace("__SEL__", json.dumps(SEL)).replace("__N__", str(len(rows))))


for tag, rows, exp_reload, note in (
    ("E1a", DM_ROWS, [["日期", SEL], ["", ""], ["行标签", "求和项:销售额"], ["东区", "150"], ["总计", "150"]], "带镜像行 1/5/2026（= 5 月 1 日，南区 999）"),
    ("E1b", DM_ROWS[:3], [["日期", SEL], ["", ""], ["行标签", "求和项:销售额"], ["东区", "150"], ["总计", "150"]], "不带镜像行"),
):
    r = dm_run(rows, "复核-dm无证据.xlsx", "Acc DmNoEvidence")
    want_disp = ["5/1/2026", "5/2/2026", "5/3/2026"] + (["1/5/2026"] if tag == "E1a" else [])
    L.check(r["disp"] == want_disp, f"{tag} 前置：源格显示文本（d/m/yyyy，日都不超过 12）= {want_disp}（实际 {r['disp']}）")
    check(eq(trim(pad(r["g"]))[3:], [["东区", "100"], ["总计", "100"]]), f"{tag} 应用内选 {SEL}（1 月 5 日）：东区 100 / 总计 100（实际 {trim(pad(r['g']))[3:]}）")
    okb = base64.b64decode(r["b64"])
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, "s15-dm-%s.xlsx" % ("mirror" if tag == "E1a" else "nomirror"))
    open(path, "wb").write(okb)
    got, n = page_item_date(okb, "日期")
    check(n == 1 and got == "2026-01-05", f"{tag} 保存：透视部件 {n} 个，pageField@item 应指向 2026-01-05（写出侧按列格式 d/m/yyyy 定口径）；实际 {got}")
    loc, nrow = location_ref(okb), static_rows(okb)
    why = "对到镜像行上" if tag == "E1a" else "一行都对不上"
    check(loc == "A3:B%d" % (nrow + 1), f"{tag} 保存：location 应覆盖静态区 A3:B{nrow + 1}（页行在 ref 上方，结果区从第 3 行起共 {nrow - 1} 行），实际 {loc} —— {Z7}：保存链路用 ISO 时间戳网格重算时没带列口径，显示文本的选中标签按缺省 m/d 读，{why}，location 按错的行数算")
    # 补修⑤第 16 条：location 精确值。上一条按「静态区实测行数」自洽比对——静态区与 location
    # 同时算错（同一处口径错）时它会放过；这条钉住绝对值 A3:B5（结果区 3 行：表头 + 东区 100 + 总计 100）
    check(loc == "A3:B5", f"{tag} 保存：location 精确值应为 A3:B5（结果区固定 3 行），实际 {loc} —— 静态区与 location 同时算错的自洽场景上一条查不到，这条红")
    if n == 1 and got == "2026-01-05":
        rg = loaded(path, "复核-dm重载.xlsx")
        try:
            r2 = reloaded_refresh(rg, "sh('Sheet1').getRange('C2').setValue(150);")
        finally:
            rg.close()
        chosen = [o["v"] for o in r2["opts"] if o["s"]]
        check(chosen == ["2026-01-05"], f"{tag} 重载后画布下拉：选中项 2026-01-05（实际 {chosen}；选项 {[o['v'] for o in r2['opts']][:4]}）")
        check(eq(trim(pad(r2["after"])), exp_reload), f"{tag} 重载 → 改源（1 月 5 日东区 100→150）→ 刷新：应 东区 150 / 总计 150，实际 {trim(pad(r2['after']))} —— {Z5}：{note}；ISO 选中项按缺省 m/d 读，{('对到了镜像行上（静默算错）' if tag == 'E1a' else '没有行可对 → 筛选后无行、旧总计行残留（R1b 的老症状）')}")

# ---------------- E2 12 小时制日期时间列（观察：标签带 上午/下午） ----------------
# SheetPi 把 m/d/yyyy h:mm AM/PM 渲染成「1/5/2026 9:00 上午」（界面语言设成 en-US 也一样，实测）；
# 时刻尾巴的正则只认 AM|PM，这类标签不进日期解析。
DT_ROWS = [("2026-01-05", "09:00", "东区", 120), ("2026-01-05", "21:00", "东区", 200), ("2026-01-06", "08:00", "西区", 50)]
H15DT = ["时间", "区域", "销售额"]
DT_FMT = "m/d/yyyy h:mm AM/PM"
DT_DATA = [[stamp(iso, hm), region, amount] for iso, hm, region, amount in DT_ROWS]
pre = "const __H15DT__ = %s; const __DTDATA__ = %s; const __DTFMT__ = %s;" % (json.dumps(H15DT), json.dumps(DT_DATA), json.dumps(DT_FMT))
r = case(pre + r"""
      const ws = await freshDoc('复核-12小时制.xlsx');
      ws.getRange(0, 0, 1, 3).setValues([__H15DT__]);
      ws.getRange(1, 0, __DTDATA__.length, 3).setValues(__DTDATA__);
      ws.getRange(1, 0, __DTDATA__.length, 1).setNumberFormat(__DTFMT__);
      await sleep(400);
      const disp = gridOf(ws, 1, 0, 3, 1).map(r => r[0]);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: 'A1:C4', rows: ['区域'], filters: ['时间'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc AmPm' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      setSelect(await waitPageSel(), disp[0]);
      await settle(ps);
      const gAm = gridOf(ps, 0, 0, 8, 2);
      setSelect(await waitPageSel(), disp[1]);
      await settle(ps);
      const gPm = gridOf(ps, 0, 0, 8, 2);
      const seen = new Set(); const mo = new MutationObserver(() => { for (const t of toasts()) seen.add(t); });
      mo.observe(document.body, { childList: true, subtree: true, characterData: true });
      await sleep(2600);
      const b64 = await saveAny();
      mo.disconnect();
      return out({ disp, gAm, gPm, b64, toasts: [...seen] });
    """)
AM, PM = "1/5/2026 9:00 上午", "1/5/2026 9:00 下午"
L.check(r["disp"] == [AM, PM, "1/6/2026 8:00 上午"], f"E2 前置：12 小时制格式的显示文本 = {[AM, PM, '1/6/2026 8:00 上午']}（实际 {r['disp']}）")
L.check(eq(trim(pad(r["gAm"]))[3:], [["东区", "120"], ["总计", "120"]]) and eq(trim(pad(r["gPm"]))[3:], [["东区", "200"], ["总计", "200"]]), f"E2 应用内选 {AM} / {PM}：各筛各的（120 / 200；实际 {trim(pad(r['gAm']))[3:]} / {trim(pad(r['gPm']))[3:]}）")
okb = base64.b64decode(r["b64"])
path = os.path.join(OUT, "s15-ampm.xlsx")
open(path, "wb").write(okb)
got, n = page_item_date(okb, "时间")
allt = " | ".join(r["toasts"])
check(n == 1 and got == "2026-01-05T21:00:00", f"E2 保存（选中的是 {PM}）：定义应写入且 pageField@item 指向 2026-01-05T21:00:00；实际透视部件 {n} 个，toast {allt[-110:]!r} —— {Z4}：时刻尾巴只认 AM/PM，带 上午/下午 的标签对不上共享项，定义被丢弃（应用内可用，重开后筛选丢失）")

# ---------------- E3（观察）导入分支刷新：选中项在源里消失后，会话分支按 J6 回 (全部)，导入分支呢 ----------------
E3_ROWS = [("2026-01-05", "东区", 120), ("2026-05-01", "西区", 50)]
pre = "const __H15__ = %s;" % json.dumps(H15) + js_fill("Dm", E3_ROWS, "m/d/yyyy")
r = case(pre + r"""
      const ws = await freshDoc('复核-页值格清洗.xlsx');
      const ref = await fillDm(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], filters: ['日期'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc PageReset' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      setSelect(await waitPageSel(), '1/5/2026');
      await settle(ps);
      const g = gridOf(ps, 0, 0, 8, 2);
      await sleep(2600);
      return out({ g, b64: await saveAny() });
    """)
L.check(eq(trim(pad(r["g"]))[3:], [["东区", "120"], ["总计", "120"]]), f"E3 前置：m/d 列应用内选 1/5/2026 → 东区 120 / 总计 120（实际 {trim(pad(r['g']))[3:]}）")
okb = base64.b64decode(r["b64"])
path = os.path.join(OUT, "s15-page-reset.xlsx")
open(path, "wb").write(okb)
got, n = page_item_date(okb, "日期")
L.check(n == 1 and got == "2026-01-05", f"E3 保存：pageField@item 指向 2026-01-05（实际 {got}）")
if n == 1 and got == "2026-01-05":
    rg = loaded(path, "复核-页值格清洗-重载.xlsx")
    try:
        # 源里 1 月 5 日那行改成 2 月 5 日（序列数 46058，格式不变）→ 选中项失效；按 J6 / s10 E6 的口径应回 (全部) 并显示全部行
        r2 = reloaded_refresh(rg, "sh('Sheet1').getRange('A2').setValue(46058);")
    finally:
        rg.close()
    page_cell = [x[:2] for x in pad(r2["after"]) if any(x)][0]
    chosen = [o["v"] for o in r2["opts"] if o["s"]]
    check(page_cell[1] == "(全部)" and eq(trim(pad(r2["after"]))[4:], [["东区", "120"], ["西区", "50"], ["总计", "170"]]), f"E3 重载 → 源里选中日期消失（1/5 改成 2/5）→ 刷新：按 J6 的口径应回 (全部)、显示全部 东区 120 / 西区 50 / 总计 170；实际页值格 {page_cell[1]!r}、下拉选中 {chosen}、结果区 {trim(pad(r2['after']))[4:]} —— {J8}：表变成 总计 0（9-fix / fix2 同样不对，不是补修③引入的）")

okc, fails = L.summary("s15 列口径来源、12 小时制与页值格")
sys.exit(1 if fails else 0)
