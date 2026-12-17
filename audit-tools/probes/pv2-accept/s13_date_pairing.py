#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""终验探针 s13（补修②，浏览器端到端）：月/日在前显示口径的日期列做页字段 / 差异档基准——镜像日期串线。
数据自造（日期列格式 m/d/yyyy：1/5/2026 = 1 月 5 日、5/1/2026 = 5 月 1 日，另有 2/11/2026 一行做对照），
期望值来自独立 oracle：选中哪个显示标签，就只筛进显示为它的行。全程真实点 UI、保存抓字节、ElementTree 另起一套判读。

  P1 应用内：页字段选 1/5/2026 / 5/1/2026 / 2/11/2026 → 静态区
  P2 保存：pageField@item 应指向用户选中的那个日期的 <d> 共享项
  P3 重载 → 改源 → 应用内刷新：选中项应还是 5/1/2026，静态区只含 5 月 1 日的行
  D1 差异档基准 = 5/1/2026：应用内静态区；保存 dataField@baseItem 应指向 5 月 1 日；重载刷新后的差异列
  T1 日期时间列（yyyy-mm-dd hh:mm）：同一天两个时刻是两个标签——页字段只筛选中的时刻；写出 <d> 应保留三个不同的值
  T2 日期时间列做行字段（不带页字段，两条分支都能写出定义）：三个时刻应是三个共享项、location 覆盖静态区

用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s13_date_pairing.py
      S13_SKIP_SAVE=1 只跑应用内段（对照跑旧分支用）
"""
import base64
import os
import re
import sys

PROBE_DIR = os.environ.get("PV_PROBE_DIR") or os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, PROBE_DIR)
import pvlib as L  # noqa: E402
import xlsxutil as X  # noqa: E402

OUT = "temp/verify-pv2/out/browser"
SKIP_SAVE = os.environ.get("S13_SKIP_SAVE") == "1"
EPOCH = L.EPOCH
# (ISO 日期, 区域, 销售额)：两对镜像日期 + 一行没有镜像的日期
ROWS = [("2026-01-05", "东区", 120), ("2026-01-05", "西区", 100), ("2026-05-01", "东区", 200), ("2026-05-01", "西区", 50), ("2026-02-11", "南区", 310)]
H13 = ["日期", "区域", "销售额"]
D13 = [[(L.dt.date(*(int(x) for x in iso.split("-"))) - EPOCH).days, region, amount] for iso, region, amount in ROWS]
FMT = "m/d/yyyy"
Z1 = "【发现 Z1】歧义双候选把镜像日期当成同一天"
Z3 = "【发现 Z3】日期时间列按日截断，丢了时刻"
# 日期时间列：(序列数, 区域, 销售额)——1 月 5 日两个时刻、1 月 6 日一个时刻
DT = [("2026-01-05 10:30", "东区", 120), ("2026-01-05 10:30", "西区", 100), ("2026-01-05 14:00", "东区", 200), ("2026-01-06 09:00", "西区", 50)]
HDT = ["时间", "区域", "销售额"]
DDT = [[round((L.dt.datetime.strptime(iso, "%Y-%m-%d %H:%M") - L.dt.datetime(1899, 12, 30)).total_seconds() / 86400, 6), region, amount] for iso, region, amount in DT]
DT_FMT = "yyyy-mm-dd hh:mm"


def label_of(iso):
    y, m, d = (int(x) for x in iso.split("-"))
    return "%d/%d/%d" % (m, d, y)


def oracle(keep_iso):
    rows = [r for r in ROWS if keep_iso is None or r[0] == keep_iso]
    out = []
    for g in ("东区", "南区", "西区"):
        sub = [r for r in rows if r[1] == g]
        if sub:
            out.append([g, str(sum(x[2] for x in sub))])
    out.append(["总计", str(sum(x[2] for x in rows))])
    return out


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


JS_FILL = r"""
  const fill13 = async (ws, fmt) => {
    ws.getRange(0, 0, 1, 3).setValues([__H13__]);
    ws.getRange(1, 0, __D13__.length, 3).setValues(__D13__);
    ws.getRange(1, 0, __D13__.length, 1).setNumberFormat(fmt);
    await sleep(400);
    return 'A1:C' + (1 + __D13__.length);
  };
  const fillDt = async (ws) => {
    ws.getRange(0, 0, 1, 3).setValues([__HDT__]);
    ws.getRange(1, 0, __DDT__.length, 3).setValues(__DDT__);
    ws.getRange(1, 0, __DDT__.length, 1).setNumberFormat(__DTFMT__);
    await sleep(400);
    return 'A1:C' + (1 + __DDT__.length);
  };
"""
JS_DATA13 = "const __H13__ = %s; const __D13__ = %s; const __HDT__ = %s; const __DDT__ = %s;" % (L.json.dumps(H13), L.json.dumps(D13), L.json.dumps(HDT), L.json.dumps(DDT))


def case(body, rig=None):
    rig = rig or L.Rig()
    try:
        return rig.run("const __DTFMT__ = %s;\n" % L.json.dumps(DT_FMT) + JS_DATA13 + JS_FILL + body)
    finally:
        rig.close()


def loaded(path, name):
    rg = L.Rig()
    rg.load_file(path, name)
    return rg


def shared_dates(parts, p, field):
    """独立判读：某 cacheField 的共享项 (kind, value) 清单"""
    cf = [c for c in X.kid(X.ET.fromstring(p["cxml"]), "cacheFields") if c.get("name") == field][0]
    si = X.kid(cf, "sharedItems")
    return [(X.local(it.tag), it.get("v")) for it in (list(si) if si is not None else [])]


_check0 = L.check


def check(cond, msg):
    """通过只打印断言本体；不通过时追加「—— 【发现 Zx】…」尾注（s12 同一约定）"""
    if " —— " in msg:
        head, tail = msg.split(" —— ", 1)
        msg = head if cond else head + " —— " + tail
    _check0(cond, msg)


L.JS_DATA  # noqa: B018（pvlib 自带的数据前导照常注入，本探针另加一份 13 行数据）
JAN5, MAY1, FEB11 = label_of("2026-01-05"), label_of("2026-05-01"), label_of("2026-02-11")

# ---------------- P1 应用内：页字段 ----------------
r = case(r"""
      const ws = await freshDoc('终验-日期镜像-页字段.xlsx');
      const ref = await fill13(ws, __FMT__);
      const disp = [D(ws, 'A2'), D(ws, 'A4'), D(ws, 'A6')];
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], filters: ['日期'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc Mirror Page' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      const sel = await waitPageSel();
      const opts = [...(sel?.querySelectorAll('option') ?? [])].map(o => o.value);
      const pick = async (v) => { setSelect(await waitPageSel(), v); const t = await waitToast('已更新透视表', 40); await sleep(2700); return { t: t.slice(0, 20), g: gridOf(ps, 0, 0, 8, 2), page: [D(ps, 'A1'), D(ps, 'B1')] }; };
      const all = gridOf(ps, 0, 0, 8, 2);
      const p1 = await pick(__JAN5__);
      const p2 = await pick(__MAY1__);
      const p3 = await pick(__FEB11__);
      const p4 = await pick(__MAY1__);
      let saved = { bytes: null, toasts: [] };
      if (!__SKIP__) { await sleep(2600); saved = await saveB64(); }
      return out({ disp, opts, all, p1, p2, p3, p4, bytes: saved.bytes, toasts: saved.toasts });
    """.replace("__FMT__", L.json.dumps(FMT)).replace("__JAN5__", L.json.dumps(JAN5)).replace("__MAY1__", L.json.dumps(MAY1)).replace("__FEB11__", L.json.dumps(FEB11)).replace("__SKIP__", "true" if SKIP_SAVE else "false"))
check(r["disp"] == [JAN5, MAY1, FEB11], f"P1 前置：源格显示文本 = {[JAN5, MAY1, FEB11]}（格式 {FMT}；实际 {r['disp']}）")
check(r["opts"] == ["", JAN5, FEB11, MAY1], f"P1 页字段下拉选项 = (全部)（value 为空串）+ 三个日期的显示文本（{r['opts']}）")
check(eq(trim(pad(r["all"]))[3:], oracle(None)), f"P1 (全部)：静态区 = oracle（{trim(pad(r['all']))[3:]}）")
check(r["p1"]["page"] == ["日期", JAN5] and eq(trim(pad(r["p1"]["g"]))[3:], oracle("2026-01-05")), f"P1 选 {JAN5}（1 月 5 日）：应 东区 120 / 西区 100 / 总计 220，实际 {trim(pad(r['p1']['g']))[3:]} —— {Z1}：把 {MAY1}（5 月 1 日）的行也筛进来了")
check(r["p2"]["page"] == ["日期", MAY1] and eq(trim(pad(r["p2"]["g"]))[3:], oracle("2026-05-01")), f"P1 选 {MAY1}（5 月 1 日）：应 东区 200 / 西区 50 / 总计 250，实际 {trim(pad(r['p2']['g']))[3:]} —— {Z1}：把 {JAN5}（1 月 5 日）的行也筛进来了")
check(r["p3"]["page"] == ["日期", FEB11] and eq(trim(pad(r["p3"]["g"]))[3:], oracle("2026-02-11")), f"P1 对照：选 {FEB11}（没有镜像日期）：南区 310 / 总计 310（实际 {trim(pad(r['p3']['g']))[3:]}）")

if not SKIP_SAVE:
    okb = base64.b64decode(r["bytes"])
    os.makedirs(OUT, exist_ok=True)
    page_path = os.path.join(OUT, "s13-mirror-page.xlsx")
    open(page_path, "wb").write(okb)
    po = X.parts_of(okb)
    pvs = X.pivots_of(po)
    check(len(pvs) == 1, f"P2 保存：透视部件数 = {len(pvs)}（应为 1；toast {[t[:40] for t in r['toasts']][:2]}）")
    if pvs:
        p = pvs[0]
        items = shared_dates(po, p, "日期")
        pg = (re.search(r'<pageField [^>]*/>', p["txml"]) or [""])[0]
        item = int((re.search(r'item="(\d+)"', pg) or ["", "-1"])[1])
        got_date = (items[item][1] or "")[:10] if 0 <= item < len(items) else None
        check(all(k == "d" for k, _ in items), f"P2 写侧：日期列共享项是 <d> 规范 ISO（方案乙）—— {items}")
        check(got_date == "2026-05-01", f"P2 保存：用户选的是 {MAY1}（5 月 1 日），pageField@item 应指向 2026-05-01 的 <d> 项；实际 {pg} → {got_date}（共享项序 {items}）—— {Z1}：写出器按首个对上的共享项取下标，存成了镜像日期，WPS/Excel 打开即按 1 月 5 日筛")
        sv = trim(X.sheet_values(okb, "数据透视表", 8, 2))
        check(sv[0][:2] == ["日期", MAY1] and eq(sv[3:], oracle("2026-05-01")), f"P2 保存产物静态区：页值格 = {MAY1}、结果区 = oracle（5 月 1 日：东区 200 / 西区 50 / 总计 250）；实际 {sv} —— {Z1}")
    # ---------------- P3 重载 → 改源 → 应用内刷新 ----------------
    if pvs:
        r2 = case(r"""
          await sleep(900);
          const ps = sh('数据透视表');
          const before = gridOf(ps, 0, 0, 8, 2);
          ps.setActiveRange(ps.getRange(0, 1, 1, 1));
          const sel = await waitPageSel();
          const opts = [...(sel?.querySelectorAll('option') ?? [])].map(o => ({ v: o.value, s: o.selected }));
          sh('Sheet1').getRange('C4').setValue(260); await sleep(300);
          document.querySelector('.pivot-notice .pivot-refresh-btn')?.click();
          let t = ''; for (let i = 0; i < 50; i++) { await sleep(120); const x = toasts()[0]; if (x) { t = x; break; } }
          await sleep(500);
          const after = gridOf(ps, 0, 0, 8, 2);
          return out({ before, after, t, opts });
        """, rig=loaded(page_path, "终验-日期镜像-页字段-重载.xlsx"))
        check(eq(trim(pad(r2["before"])), trim(pad(r["p4"]["g"]))), f"P3 重载：磁盘静态区原样显示（保存前画布 {trim(pad(r['p4']['g']))[3:]} → 重载后 {trim(pad(r2['before']))[3:]}；数值本身的对错见 P2/P3 后两条）")
        chosen = [o["v"] for o in r2["opts"] if o["s"]]
        check(chosen == ["2026-05-01"], f"P3 重载后画布下拉：选中项应是 5 月 1 日（2026-05-01），实际选中 {chosen}（选项 {[o['v'] for o in r2['opts']]}）—— {Z1}：存成了镜像日期，重开后选中项变成 1 月 5 日")
        # 补修③注（2026-12-17）：导入分支的应用内刷新不重写页行条带（refreshPivot 的 writePivotRenderToSheet
        # 不传 pageCells，显示格式保真），B1 保持磁盘上的显示标签 5/1/2026。终验原稿把 B1 钉成 ISO 是推导误差
        # ——fix2 终验日志同一条的实际值也是 5/1/2026（当时数值 380/150/530 错），这条期望从未绿过。
        # Z1 的信号在后三格数值：镜像行不许被筛进来（380/150/530 = 串线）。
        exp3 = [["日期", MAY1], ["", ""], ["行标签", "求和项:销售额"], ["东区", "260"], ["西区", "50"], ["总计", "310"]]
        check(eq(trim(pad(r2["after"])), exp3), f"P3 重载 → 改源（5 月 1 日东区 200→260）→ 提示条刷新：页值格保持显示标签 {MAY1}，应 东区 260 / 西区 50 / 总计 310，实际 {trim(pad(r2['after']))}（toast {r2['t'][:30]!r}）—— {Z1}：ISO 选中项对镜像日期的显示文本也对得上")

    # ---------------- D1 差异档基准 ----------------
    r3 = case(r"""
      const ws = await freshDoc('终验-日期镜像-差异档.xlsx');
      const ref = await fill13(ws, __FMT__);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['日期'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc Mirror Diff' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(2, 0, 1, 1)); await waitBar(); await openPanel();
      const tag = panel().querySelector('.value-tag');
      setSelect(tag.querySelector('.pivot-sda-select'), 'difference'); await sleep(300);
      const baseOpts = [...(tag.querySelector('.pivot-sda-baseitem')?.querySelectorAll('option') ?? [])].map(o => o.value);
      setSelect(tag.querySelector('.pivot-sda-baseitem'), __MAY1__); await sleep(300);
      const a = await applyPanel(); await sleep(600);
      const g = gridOf(ps, 0, 0, 10, 2);
      await sleep(2400);
      const saved = await saveB64();
      return out({ a, baseOpts, g, bytes: saved.bytes, toasts: saved.toasts });
    """.replace("__FMT__", L.json.dumps(FMT)).replace("__MAY1__", L.json.dumps(MAY1)))
    EXP_D = [["行标签", "求和项:销售额"], [JAN5, "-30"], [FEB11, "60"], [MAY1, "0"], ["总计", ""]]
    check(r3["a"]["applied"] and MAY1 in r3["baseOpts"], f"D1 前置：差异档基准下拉含 {MAY1}（{r3['baseOpts']}）")
    check(eq(trim(pad(r3["g"])), EXP_D), f"D1 应用内：基准 = {MAY1}（5 月 1 日 = 250）：差异应 1/5 −30、2/11 60、5/1 0（实际 {trim(pad(r3['g']))}）")
    okd = base64.b64decode(r3["bytes"])
    diff_path = os.path.join(OUT, "s13-mirror-diff.xlsx")
    open(diff_path, "wb").write(okd)
    pd = X.pivots_of(X.parts_of(okd))
    check(len(pd) == 1, f"D1 保存：透视部件数 = {len(pd)}（应为 1）")
    if pd:
        df = (re.search(r'<dataField [^>]*showDataAs="difference"[^>]*/>', pd[0]["txml"]) or [""])[0]
        bi = int((re.search(r'baseItem="(\d+)"', df) or ["", "-1"])[1])
        itemsd = shared_dates(X.parts_of(okd), pd[0], "日期")
        gotd = (itemsd[bi][1] or "")[:10] if 0 <= bi < len(itemsd) else None
        check(gotd == "2026-05-01", f"D1 保存：基准项是 {MAY1}（5 月 1 日），dataField@baseItem 应指向 2026-05-01 的 <d> 项；实际 {df} → {gotd}（共享项序 {itemsd}）—— {Z1}")
        r4 = case(r"""
          await sleep(900);
          const ps = sh('数据透视表');
          const before = gridOf(ps, 0, 0, 10, 2);
          sh('Sheet1').getRange('C4').setValue(260); await sleep(300);
          document.querySelector('.pivot-notice .pivot-refresh-btn')?.click();
          let t = ''; for (let i = 0; i < 50; i++) { await sleep(120); const x = toasts()[0]; if (x) { t = x; break; } }
          await sleep(500);
          const after = gridOf(ps, 0, 0, 10, 2);
          return out({ before, after, t });
        """, rig=loaded(diff_path, "终验-日期镜像-差异档-重载.xlsx"))
        EXP_D_RT = [["行标签", "求和项:销售额"], [JAN5, "-90"], [FEB11, "0"], [MAY1, "0"], ["总计", ""]]
        check(eq(trim(pad(r4["before"])), EXP_D), f"D1 重载：磁盘静态区原样显示（{trim(pad(r4['before']))}）")
        check(eq(trim(pad(r4["after"])), EXP_D_RT), f"D1 重载 → 改源（5 月 1 日东区 200→260，基准合计 310）→ 刷新：差异应 1/5 −90、2/11 0、5/1 0，实际 {trim(pad(r4['after']))}（toast {r4['t'][:30]!r}）—— {Z1}：基准项取到了镜像日期")

# ---------------- T1 日期时间列：页字段 + 写出 ----------------
if not SKIP_SAVE:
    r5 = case(r"""
      const ws = await freshDoc('终验-日期时间列.xlsx');
      const ref = await fillDt(ws);
      const disp = [D(ws, 'A2'), D(ws, 'A4'), D(ws, 'A5')];
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], filters: ['时间'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc DateTime Page' });
      await sleep(600);
      const ps = sh(c.sheet);
      ps.setActiveRange(ps.getRange(0, 1, 1, 1));
      const sel = await waitPageSel();
      const opts = [...(sel?.querySelectorAll('option') ?? [])].map(o => o.value);
      setSelect(sel, __T1030__);
      const t = await waitToast('已更新透视表', 40); await sleep(2700);
      const g = gridOf(ps, 0, 0, 8, 2);
      await sleep(2600);
      const saved = await saveB64();
      return out({ disp, opts, t: t.slice(0, 20), g, bytes: saved.bytes, toasts: saved.toasts });
    """.replace("__T1030__", L.json.dumps(DT[0][0])))
    check(r5["disp"] == [DT[0][0], DT[2][0], DT[3][0]], f"T1 前置：源格显示文本 = 三个时刻（{r5['disp']}）")
    check(r5["opts"] == [""] + [DT[0][0], DT[2][0], DT[3][0]], f"T1 页字段下拉选项 = (全部) + 三个时刻各一项（{r5['opts']}）")
    check(r5["t"] != "" and eq(trim(pad(r5["g"]))[3:], [["东区", "120"], ["西区", "100"], ["总计", "220"]]), f"T1 选 {DT[0][0]}：应 东区 120 / 西区 100 / 总计 220，实际 {trim(pad(r5['g']))[3:]} —— {Z3}：把同一天 14:00 的行也筛进来了")
    okt = base64.b64decode(r5["bytes"])
    dt_path = os.path.join(OUT, "s13-datetime-page.xlsx")
    open(dt_path, "wb").write(okt)
    pt_ = X.pivots_of(X.parts_of(okt))
    check(len(pt_) == 1, f"T1 保存：透视部件数 = {len(pt_)}（应为 1；toast {[t[:40] for t in r5['toasts']][:2]}）")
    if pt_:
        itemst = shared_dates(X.parts_of(okt), pt_[0], "时间")
        pgt = (re.search(r'<pageField [^>]*/>', pt_[0]["txml"]) or [""])[0]
        check(len(itemst) == 3 and [v for _, v in itemst] == ["2026-01-05T10:30:00", "2026-01-05T14:00:00", "2026-01-06T09:00:00"], f"T1 写出：源里是三个不同的日期时间，<d> 共享项应保留三个值（含时刻）；实际 {itemst} —— {Z3}：同一天的两个时刻写成了同一个 <d>，WPS/Excel 刷新后两行并成一行")
        itt = int((re.search(r'item="(\d+)"', pgt) or ["", "-1"])[1])
        gott = itemst[itt][1] if 0 <= itt < len(itemst) else None
        check(gott == "2026-01-05T10:30:00", f"T1 写出：用户选的是 {DT[0][0]}，pageField 应指向它的 <d> 项（2026-01-05T10:30:00）；实际 {pgt} → {gott}（共享项 {itemst}）—— {Z3}")

    # ---------------- T2 日期时间列做行字段：写出 ----------------
    r6 = case(r"""
      const ws = await freshDoc('终验-日期时间列-行字段.xlsx');
      const ref = await fillDt(ws);
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['时间'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc DateTime Rows' });
      await sleep(600);
      const ps = sh(c.sheet);
      const g = gridOf(ps, 0, 0, 8, 2);
      await sleep(2400);
      const saved = await saveB64();
      return out({ g, bytes: saved.bytes, toasts: saved.toasts });
    """)
    EXP_T2 = [["行标签", "求和项:销售额"], [DT[0][0], "220"], [DT[2][0], "200"], [DT[3][0], "50"], ["总计", "470"]]
    check(eq(trim(pad(r6["g"])), EXP_T2), f"T2 应用内：日期时间做行字段 = 三个时刻各一行（{trim(pad(r6['g']))}）")
    ok6 = base64.b64decode(r6["bytes"])
    dt2_path = os.path.join(OUT, "s13-datetime-rows.xlsx")
    open(dt2_path, "wb").write(ok6)
    p6 = X.pivots_of(X.parts_of(ok6))
    check(len(p6) == 1, f"T2 保存：透视部件数 = {len(p6)}（应为 1；toast {[t[:40] for t in r6['toasts']][:2]}）")
    if p6:
        it6 = shared_dates(X.parts_of(ok6), p6[0], "时间")
        vals6 = [v for _, v in it6]
        loc6 = (re.search(r'<location ref="([^"]*)"', p6[0]["txml"]) or ["", ""])[1]
        sv6 = [x for x in X.sheet_values(ok6, "数据透视表", 8, 2) if any(x)]
        check(len(vals6) == 3 and len(set(vals6)) == 3, f"T2 写出：源里是三个不同的日期时间，共享项应是三个互不相同的值（时刻不丢）；实际 {it6} —— {Z3}：按日截断，同一天的两个时刻共用一个 <d>，WPS/Excel 刷新后两行并成一行")
        check(loc6 == "A1:B%d" % len(sv6), f"T2 写出：location 应覆盖静态区 A1:B{len(sv6)}（静态区 {len(sv6)} 行），实际 {loc6} —— {Z3}：location 按截断后的网格重算，比静态区小")

okc, fails = L.summary("s13 日期镜像串线")
sys.exit(1 if fails else 0)
