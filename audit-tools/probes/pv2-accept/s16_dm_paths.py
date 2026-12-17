#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""复核探针 s16（补修④，浏览器端到端）：d/m 无证据列 + 读回的 ISO 选中项，走完「面板预览 → 改档应用 → 会话分支刷新 → 再保存」。
输入是 s15 E1a 的产物 s15-dm-mirror.xlsx（d/m/yyyy 列：5/1、5/2、5/3 月的 5 日各一行 + 镜像行 1/5/2026 = 5 月 1 日，南区 999；
页字段选中 1 月 5 日，定义里存的是 2026-01-05）。依赖 s15 先跑；要跑在 run-all 的 s15 之后。

  P 面板预览：读源显示东区 100，面板里的实时预览应与之一致
  A 改档应用（applyPivotRespec）：区域 行→列，筛选仍是 1 月 5 日 → 只有东区一列、总计 100
  R 会话分支刷新：改源 100→150 后点工具条「刷新」→ 总计 150，仍只有东区
  P2 改档过户后再开字段面板（会话表、ISO 选中项）：预览应与画布一致（150）
  S 再保存：location 覆盖静态区

用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s16_dm_paths.py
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
SRC = os.path.join(OUT, "s15-dm-mirror.xlsx")
Z5 = "【发现 Z5】应用内刷新这条路上拿不到列口径"
Z7 = "【发现 Z7】保存时重算 location 没带列口径"
Z8 = "【建议 Z8】字段面板预览不带列口径（预览与应用结果不一致）"
_check0 = L.check


def check(cond, msg):
    if " —— " in msg:
        head, tail = msg.split(" —— ", 1)
        msg = head if cond else head + " —— " + tail
    _check0(cond, msg)


def pad(g, n):
    return [[("" if v is None else str(v)) for v in row[:n]] + [""] * (n - len(row[:n])) for row in g]


def nonempty(g, n):
    return [x[:n] for x in pad(g, n) if any(x)]


JS_HELPERS = r"""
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
"""


def total_of(g, label):
    """从画布网格里找「总计」行 / 列：列布局时总计在最后一个数据行的「总计」列；行布局时在「总计」行"""
    rows = [x for x in g if any(v != "" for v in x)]
    for r in rows:
        if r[0] == label:
            vals = [v for v in r[1:] if v != ""]
            return vals[-1] if vals else None
    return None


rig = L.Rig()
try:
    rig.load_file(SRC, "复核-s16-面板与改档.xlsx")
    r = rig.run(JS_HELPERS + r"""
      await sleep(900);
      const ps = sh('数据透视表');
      wb().setActiveSheet(ps); await sleep(400);
      const before = gridOf(ps, 0, 0, 8, 3);
      await reselect(ps, 2, 0);
      const came = !!bar();
      await openPanel();
      const pv = previewText();
      await pickOn(chipEl('区域'), '列字段'); await sleep(300);
      const a = await applyPanel(); await sleep(600);
      const gRespec = gridOf(ps, 0, 0, 8, 5);
      sh('Sheet1').getRange('C2').setValue(150); await sleep(300);
      await reselect(ps, 2, 0);
      const names = [...(bar()?.querySelectorAll('button') ?? [])].map(b => b.textContent);
      barBtn('刷新')?.click();
      const t = await waitToast('已按当前数据刷新', 40);
      await sleep(500);
      const gRefresh = gridOf(ps, 0, 0, 8, 5);
      await sleep(2600);
      // P2：改档过户后这张表是会话表了（选中项是 ISO 2026-01-05），再开一次面板看预览
      await reselect(ps, 2, 0);
      await openPanel();
      const pv2 = previewText();
      closePanel(); await sleep(400);
      const panelClosed = !panel();
      await sleep(2600);
      return out({ before, came, pv, a, gRespec, names, t: t.slice(0, 30), gRefresh, pv2, panelClosed, b64: await saveAny() });
    """)
    L.check(nonempty(r["before"], 2)[2:] == [["东区", "100"], ["总计", "100"]], f"前置：重载后画布 = 东区 100 / 总计 100（{nonempty(r['before'], 2)}）")
    pv = r["pv"]
    L.check("999" not in pv and "100" in pv, f"P 字段面板预览：应与读源一致（总计 100，不含镜像行 999），实际预览文本 {pv[:90]!r} —— {Z8}：面板预览这条路不带列口径，ISO 选中项按缺省 m/d 读到镜像行上，应用后才回到正确值")
    g = nonempty(r["gRespec"], 5)
    hdr = [x for x in g if x[0] == "行标签"]
    cols_ok = bool(hdr) and "东区" in hdr[0] and "南区" not in hdr[0]
    L.check(r["a"]["applied"] and cols_ok and total_of(g, "总计") == "100", f"A 改档应用（区域 行→列，筛选仍是 1 月 5 日）：应只有东区一列、总计 100，实际 {g}（toast {r['a']['toast'][:40]!r}） —— {Z5}：applyPivotRespec 这条调用点没带口径")
    g2 = nonempty(r["gRefresh"], 5)
    hdr2 = [x for x in g2 if x[0] == "行标签"]
    cols_ok2 = bool(hdr2) and "东区" in hdr2[0] and "南区" not in hdr2[0]
    L.check("已按当前数据刷新" in r["t"] and cols_ok2 and total_of(g2, "总计") == "150", f"R 改源（1 月 5 日东区 100→150）→ 工具条「刷新」：应只有东区一列、总计 150，实际 {g2}（toast {r['t']!r}） —— {Z5}：refreshPivot 会话分支这条调用点没带口径")
    L.check(r["panelClosed"] and "999" not in r["pv2"] and "150" in r["pv2"], f"P2 改档过户后再开字段面板（会话表，选中项 ISO 2026-01-05）：预览应与画布一致（总计 150、不含镜像行 999），实际预览文本 {r['pv2'][:90]!r}（面板已关={r['panelClosed']}） —— {Z8}：会话表的面板数据没带口径")
    okb = base64.b64decode(r["b64"]) if r["b64"] else b""
    pvs = X.pivots_of(X.parts_of(okb)) if okb else []
    L.check(len(pvs) == 1, f"S 再保存：透视部件 {len(pvs)} 个（应为 1）")
    if len(pvs) == 1:
        loc = (re.search(r'<location ref="([^"]*)"', pvs[0]["txml"]) or ["", None])[1]
        nrow = len([x for x in X.sheet_values(okb, "数据透视表", 8, 5) if any(x)])
        m = re.match(r"A3:C(\d+)$", loc or "")
        L.check(bool(m) and int(m.group(1)) == nrow + 1, f"S 再保存：location 应覆盖静态区 A3:C{nrow + 1}（结果区从第 3 行起共 {nrow - 1} 行），实际 {loc} —— {Z7}")
finally:
    rig.close()
okc, fails = L.summary("s16 d/m 面板预览 / 改档 / 会话刷新 / 再保存")
sys.exit(1 if fails else 0)
