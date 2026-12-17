#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""主路径④：分组（数值 / 日期）——面板分组 → 应用 → 静态区 = 独立 oracle → 撤销 / 重做 → 清除分组
→ 重新分组 → 保存 → 解包 fieldGroup / rangePr / groupItems / 轴下标（独立判读 + openpyxl）。
产物留给 WPS 对拍：temp/verify-pv2/out/browser/s4-group-numeric.xlsx / s4-group-date.xlsx
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s4_grouping.py
"""
import base64
import math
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


def eq(a, b):
    a2 = [list(x) for x in a if any(v != "" for v in x)]
    b2 = [list(x) for x in b if any(v != "" for v in x)]
    return len(a2) == len(b2) and all([num(v) for v in x] == [num(v) for v in y] + [""] * (len(x) - len(y)) for x, y in zip(a2, b2))


def numeric_oracle(start, step, end):
    """floor 归桶（文档口径）：[s, s+i) … 末桶并入 end；越界给 <start / >end"""
    k = max(1, math.ceil((end - start) / step))
    rows = {}
    under = over = False
    for r in R:
        v = r[3]
        if v < start:
            under, key = True, f"<{start}"
        elif v > end:
            over, key = True, f">{end}"
        else:
            i = min(max(math.floor((v - start) / step), 0), k - 1)
            lo = start + i * step
            hi = end if i == k - 1 else start + (i + 1) * step
            key = f"{lo:g}-{hi:g}"
        c, sm = rows.get(key, (0, 0))
        rows[key] = (c + 1, sm + v)
    keys = ([f"<{start}"] if under else []) + [f"{start + i * step:g}-{(end if i == k - 1 else start + (i + 1) * step):g}" for i in range(k)] + ([f">{end}"] if over else [])
    out = [["计数项:销售额", "列标签"], ["行标签", "计数项:销售额", "求和项:销售额"]]
    for key in keys:
        c, sm = rows.get(key, (0, 0))
        out.append([key, str(c), str(sm)])
    out.append(["总计", str(len(R)), str(sum(r[3] for r in R))])
    return out, keys


def date_oracle():
    out = [["行标签", "求和项:销售额"]]
    months = sorted({r[5][:7] for r in R})
    for m in months:
        out.append([m, str(sum(r[3] for r in R if r[5][:7] == m))])
    out.append(["总计", str(sum(r[3] for r in R))])
    return out, months


JS_CASE = r"""
      const KIND = "__KIND__";
      const ws = await freshDoc('验收-分组-' + KIND + '.xlsx');
      const ref = await fillData(ws);
      const vals = KIND === 'numeric' ? [{ field: '销售额', agg: 'count' }, { field: '销售额', agg: 'sum' }] : [{ field: '销售额', agg: 'sum' }];
      const fld = KIND === 'numeric' ? '销售额' : '日期';
      const c = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: [fld], values: vals, name: 'Acc Group ' + KIND });
      await sleep(600);
      const ps = sh(c.sheet);
      const snap = () => gridOf(ps, 0, 0, 20, 4);
      const before = snap();
      ps.setActiveRange(ps.getRange(2, 0, 1, 1)); await waitBar();
      await openPanel();
      const openGroupMenu = async () => { chipEl(fld).click(); await sleep(300); };
      const applyGroup = async () => {
        if (KIND === 'numeric') {
          await openGroupMenu();
          const openBtn = popBtn('数值分组…');
          openBtn?.click(); await sleep(300);
          setInput(document.querySelector('[data-testid="pivot-group-start"]'), '0');
          setInput(document.querySelector('[data-testid="pivot-group-step"]'), '100');
          setInput(document.querySelector('[data-testid="pivot-group-end"]'), '300');
          await sleep(200);
          document.querySelector('[data-testid="pivot-group-apply"]')?.click(); await sleep(500);
          return !!openBtn;
        }
        await openGroupMenu();
        document.querySelector('[data-testid="pivot-group-months"]')?.click(); await sleep(500);
        return true;
      };
      const log = {};
      if (KIND === 'numeric') {
        log.hasNumericEntry = await applyGroup();
      } else {
        await openGroupMenu();
        log.dateBtns = [...document.querySelectorAll('[data-testid^="pivot-group-"]')].map(b => b.getAttribute('data-testid'));
        document.querySelector('[data-testid="pivot-group-quarters"]')?.click(); await sleep(500);
        log.draftQ = previewText().slice(0, 80);
        await openGroupMenu();
        log.hasClear = !!document.querySelector('[data-testid="pivot-group-clear"]');
        log.summary = document.querySelector('.pivot-group-summary')?.textContent ?? '';
        document.querySelector('[data-testid="pivot-group-clear"]')?.click(); await sleep(300);
        await applyGroup();
      }
      const draftSame = JSON.stringify(snap()) === JSON.stringify(before);
      const pv = previewText();
      const a = await applyPanel();
      await sleep(400);
      const after = snap();
      await undo();
      const undone = snap();
      await redo();
      const redone = snap();
      // 清除分组 → 应用 → 回叶行
      await reselect(ps, 2, 0);
      await openPanel();
      await openGroupMenu();
      const summary2 = document.querySelector('.pivot-group-summary')?.textContent ?? '';
      const clearBtn = popBtn('清除分组');
      const okClear = !!clearBtn;
      clearBtn?.click();
      await sleep(400);
      const a2 = await applyPanel();
      await sleep(400);
      const afterClear = snap();
      // 再经面板重新分组（应用后 def 与静态区一致）→ 保存
      await reselect(ps, 2, 0);
      await openPanel();
      const reagrouped = await applyGroup();
      const a3 = await applyPanel();
      await sleep(400);
      const after3 = snap();
      const saved = await saveB64();
      return out({ created: c.created, log, draftSame, pv: pv.slice(0, 90), a, after, undone, redone, summary2, okClear, a2, afterClear,
                   reagrouped, a3, after3, bytes: saved.bytes, toasts: saved.toasts, before });
"""


def run_case(kind):
    rig = L.Rig()
    try:
        return rig.run(JS_CASE.replace("__KIND__", kind))
    finally:
        rig.close()


# ---------------- 数值分组 ----------------
r = run_case("numeric")
exp, keys = numeric_oracle(0, 100, 300)
L.check(r["log"].get("hasNumericEntry"), "数值列在行轴：菜单出现「数值分组…」入口")
L.check(r["draftSame"], "草稿期画布不动")
L.check(r["a"]["applied"], f"应用成功（{r['a']['toast'][:60]!r}）")
got = trim(pad(r["after"]))
L.check(eq(got, exp), f"数值分组静态区 = 独立 oracle（桶 {keys}）\n      实际 {got[2:]}\n      期望 {exp[2:]}")
L.check(eq(trim(pad(r["undone"])), trim(pad(r["before"]))), "撤销一步：回 12 个叶行")
L.check(eq(trim(pad(r["redone"])), got), "重做：回分组")
L.check("数值分组：0 ~ 300，步长 100" in r["summary2"], f"重开面板：已分组显示摘要（{r['summary2']!r}）")
L.check(r["okClear"] and r["a2"]["applied"] and eq(trim(pad(r["afterClear"])), trim(pad(r["before"]))), "清除分组 → 应用 → 回叶行（清除生效，不被旧分组带回）")
L.check(r["reagrouped"] and r["a3"]["applied"] and eq(trim(pad(r["after3"])), got), "重新分组 → 应用 → 静态区回分组（保存前 def 与静态区一致）")
okb = base64.b64decode(r["bytes"])
os.makedirs(OUT, exist_ok=True)
path = os.path.join(OUT, "s4-group-numeric.xlsx")
open(path, "wb").write(okb)
po = X.parts_of(okb)
pv = X.pivots_of(po)
L.check(len(pv) == 1, f"保存：恰 1 个透视部件（{len(okb)} 字节 → {path}）")
if pv:
    t, cx = pv[0]["txml"], pv[0]["cxml"]
    fails = X.check_pivot(po, pv[0], H, groups=[("销售额", "row")], rows=["销售额"], cols=[], values=["销售额", "销售额"], static_host="数据透视表")
    L.check(not fails, f"独立判读：追加 cacheField / fieldGroup par=6 base=3 / 轴下标 x=6（{fails}）")
    L.check('groupBy="range" startNum="0" endNum="300" groupInterval="100"' in cx and '<groupItems count="4">' in cx and '<s v="0-100"/><s v="100-200"/><s v="200-300"/><s v="&gt;300"/>' in cx, f"rangePr 与 groupItems（{(re.search(r'<rangePr[^>]*>', cx) or [''])[0]}；{(re.search(r'<groupItems[^>]*>.*?</groupItems>', cx) or [''])[0][:160]}）")
    L.check('<colFields count="1"><field x="-2"/></colFields>' in t, "两个值字段：colFields = [-2]")
    ov = X.openpyxl_view(okb)
    L.check(bool(ov) and ov[0]["fieldGroups"] == [("销售额2", 6, 3, "range")] and ov[0]["rowFields"] == [6] and [d[1] for d in ov[0]["dataFields"]] == [3, 3], f"openpyxl 读回 fieldGroup（{ov[0]['fieldGroups'] if ov else None} / rowFields {ov[0]['rowFields'] if ov else None}）")
    L.check(eq(trim(X.sheet_values(okb, "数据透视表", 20, 4)), exp), "产物静态区（openpyxl 读）= 分组后的静态区")
    loc = re.search(r'location ref="([^"]*)"', t).group(1)
    L.check(loc == "A1:C7", f"location ref（{loc}）")

# ---------------- 日期分组 ----------------
r = run_case("date")
exp, months = date_oracle()
L.check(bool(r["log"].get("dateBtns")) and any("months" in b for b in r["log"]["dateBtns"]) and any("quarters" in b for b in r["log"]["dateBtns"]), f"日期列在行轴：菜单给 按年/按季/按月（{r['log'].get('dateBtns')}）")
L.check("Q" in r["log"].get("draftQ", ""), f"草稿：按季预览出季桶（{r['log'].get('draftQ', '')[:70]!r}）")
L.check(r["log"].get("hasClear") and "季" in r["log"].get("summary", ""), f"已分组显示摘要与清除（{r['log'].get('summary')!r}）")
L.check(r["draftSame"] and r["a"]["applied"], f"草稿画布不动；应用成功（{r['a']['toast'][:60]!r}）")
got = trim(pad(r["after"]))
L.check(eq(got, exp), f"日期分组（按月）静态区 = 独立 oracle（月 {months}）\n      实际 {got}\n      期望 {exp}")
L.check(eq(trim(pad(r["undone"])), trim(pad(r["before"]))), "撤销一步：回叶行")
L.check(eq(trim(pad(r["redone"])), got), "重做：回月桶")
L.check(r["okClear"] and r["a2"]["applied"] and eq(trim(pad(r["afterClear"])), trim(pad(r["before"]))), "清除分组 → 应用 → 回叶行")
L.check(r["reagrouped"] and r["a3"]["applied"] and eq(trim(pad(r["after3"])), got), "重新分组（按月）→ 应用 → 静态区回月桶")
okb = base64.b64decode(r["bytes"])
path = os.path.join(OUT, "s4-group-date.xlsx")
open(path, "wb").write(okb)
po = X.parts_of(okb)
pv = X.pivots_of(po)
L.check(len(pv) == 1, f"保存：恰 1 个透视部件（{len(okb)} 字节 → {path}）")
if pv:
    t, cx = pv[0]["txml"], pv[0]["cxml"]
    fails = X.check_pivot(po, pv[0], H, groups=[("日期", "row")], rows=["日期"], cols=[], values=["销售额"], static_host="数据透视表")
    L.check(not fails, f"独立判读：追加 cacheField「日期2」/ fieldGroup par=6 base=5 / 轴下标 x=6（{fails}）")
    L.check('groupBy="months" startDate="2026-01-01T00:00:00" endDate="2026-06-28T00:00:00" groupInterval="1"' in cx and '<groupItems count="6">' in cx and '<d v="2026-01-01T00:00:00"/>' in cx and '<d v="2026-06-01T00:00:00"/>' in cx, f"rangePr 与 groupItems（{(re.search(r'<rangePr[^>]*>', cx) or [''])[0]}）")
    ov = X.openpyxl_view(okb)
    L.check(bool(ov) and ov[0]["fieldGroups"] == [("日期2", 6, 5, "months")] and ov[0]["rowFields"] == [6], f"openpyxl 读回 fieldGroup（{ov[0]['fieldGroups'] if ov else None}）")
    L.check(eq(trim(X.sheet_values(okb, "数据透视表", 20, 4)), exp), "产物静态区（openpyxl 读）= 月桶静态区")
    loc = re.search(r'location ref="([^"]*)"', t).group(1)
    L.check(loc == "A1:B8", f"location ref（{loc}）")
okc, fails = L.summary("s4 分组")
sys.exit(1 if fails else 0)
