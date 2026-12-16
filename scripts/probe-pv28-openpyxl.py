# -*- coding: utf-8 -*-
"""PV2-8a 探针（对拍侧）：openpyxl 基准生成 + 逐元素比对 + 「另一套实现读取」往返无损验证。

用法（先跑 scripts/probe-pv28-group-xml.ts 产出 temp/pv28a/sheetpi-group-*.xlsx）：
    python3 scripts/probe-pv28-openpyxl.py [注入产物目录，缺省 temp/pv28a]

步骤（蓝本 §7.8 8a 闸门「另一套实现读取下语义不丢」）：
  1. 基准生成：openpyxl 手工组装同字段布局的分组透视工作簿（数值/月/季各一份），落盘；
  2. 逐元素比对：两边的 <fieldGroup>（含 rangePr / groupItems 全部子元素与属性集）解析成元素树后
     深度比对——属性顺序与自闭合斜杠不参与（序列化习惯），其余任何差异记 FAIL；
  3. 往返无损：openpyxl 读入 SheetPi 注入产物 → 检查解析出的 FieldGroup 对象属性 → 原样重存 →
     再解包比对 fieldGroup 元素树与注入时一致（读到的语义在另一套实现里写回去不丢）。

依赖：openpyxl >= 3.1（仓内环境 3.1.5 已验证）。数据全部为脚本自造通用假数据。
"""
import datetime as dt
import os
import re
import shutil
import sys
import tempfile
import zipfile
import xml.etree.ElementTree as ET

from openpyxl import Workbook, load_workbook
from openpyxl.pivot.cache import (
    CacheDefinition, CacheField, FieldGroup, GroupItems, RangePr, SharedItems,
    CacheSource, WorksheetSource,
)
from openpyxl.pivot.fields import Text, Number, DateTimeField, Index
from openpyxl.pivot.table import (
    TableDefinition, Location, PivotField, FieldItem, RowColField, RowColItem,
    DataField, PivotTableStyle,
)

NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
NUM_VALUES = [250, 1300, 2700, 4100, 5600, 7000, 8500, 9900, -150, 10500]
DATE_DATA = [
    (dt.datetime(2026, 1, 5), 100), (dt.datetime(2026, 1, 20), 200),
    (dt.datetime(2026, 2, 11), 300), (dt.datetime(2026, 3, 2), 400),
    (dt.datetime(2026, 3, 31), 500), (dt.datetime(2026, 4, 18), 600),
]

failures = []


def check(cond, msg):
    print(("ok:   " if cond else "FAIL: ") + msg)
    if not cond:
        failures.append(msg)


# ---------- 元素树规范化与比对 ----------

def norm_tree(elem):
    """{ns}tag -> tag；子元素与属性排序后递归成可比较结构。"""
    tag = elem.tag[len(NS):] if elem.tag.startswith(NS) else elem.tag
    return (tag, sorted(elem.attrib.items()), [norm_tree(c) for c in elem])


def trees_equal(a, b, path="", diffs=None):
    if diffs is None:
        diffs = []
    ta, aa, ca = a
    tb, ab, cb = b
    if ta != tb:
        diffs.append(f"{path}: 标签 {ta} != {tb}")
        return diffs
    if aa != ab:
        sa = dict(aa)
        sb = dict(ab)
        keys = sorted(set(sa) | set(sb))
        for k in keys:
            if sa.get(k) != sb.get(k):
                diffs.append(f"{path}@{k}: {sa.get(k)!r} != {sb.get(k)!r}")
    if len(ca) != len(cb):
        diffs.append(f"{path}: 子元素数 {len(ca)} != {len(cb)}")
        return diffs
    for i, (x, y) in enumerate(zip(ca, cb)):
        trees_equal(x, y, f"{path}/{x[0]}[{i}]", diffs)
    return diffs


def extract_fieldgroup(path, cache_part):
    """从 xlsx 包里取追加 cacheField 的 <fieldGroup> 元素树。"""
    with zipfile.ZipFile(path) as z:
        xml = z.read(cache_part).decode("utf-8")
    m = re.search(r"<fieldGroup\b[^>]*>[\s\S]*?</fieldGroup>|<fieldGroup\b[^>]*/>", xml)
    if not m:
        raise AssertionError(f"{path}: 没有 <fieldGroup>")
    return norm_tree(ET.fromstring(m.group(0))), xml


# ---------- openpyxl 基准生成（与 SheetPi 注入产物同字段布局） ----------

def build_reference(path, kind):
    """kind: numeric / months / quarters。字段布局与 probe-pv28-group-xml.ts 一致：
    数值场景源字段 区域|销售额|数量（base=1，追加下标 3）；日期场景源字段 日期|数量（base=0，追加下标 2）。"""
    wb = Workbook()
    ws = wb.active
    ws.title = "明细"
    extra = kind == "numeric"
    if extra:
        ws.append(["区域", "销售额", "数量"])
        for i, v in enumerate(NUM_VALUES):
            ws.append(["东区" if i % 2 == 0 else "西区", v, (i + 1) * 10])
        ws_src = SharedItems(containsSemiMixedTypes=False, containsString=False,
                             containsNumber=True, containsInteger=True)
        f_base = CacheField(name="销售额", numFmtId=0, sharedItems=ws_src)
        src_ref = "A1:C11"
        par, base = 3, 1
        bins = ["<0"] + [f"{k * 1000}-{(k + 1) * 1000}" for k in range(10)] + [">10000"]
        gi = GroupItems()
        gi.s = [Text(v=b) for b in bins]
        rp = RangePr(autoStart=True, autoEnd=True, groupBy="range",
                     startNum=0, endNum=10000, groupInterval=1000)
        grouped_name = "销售额2"
        grouped_shared = SharedItems(containsSemiMixedTypes=False, containsString=False,
                                     containsNumber=True, containsInteger=True)
    else:
        ws.append(["日期", "数量"])
        for d, q in DATE_DATA:
            ws.append([d, q])
        ws_src = SharedItems(containsSemiMixedTypes=False, containsString=False,
                             containsNumber=True)
        f_base = CacheField(name="日期", numFmtId=0, sharedItems=ws_src)
        src_ref = "A1:B7"
        par, base = 2, 0
        if kind == "months":
            items = [dt.datetime(2026, m, 1) for m in (1, 2, 3, 4)]
            group_by = "months"
        else:
            items = [dt.datetime(2026, q, 1) for q in (1, 4)]
            group_by = "quarters"
        gi = GroupItems()
        gi.d = [DateTimeField(v=x) for x in items]
        rp = RangePr(autoStart=True, autoEnd=True, groupBy=group_by,
                     startDate=dt.datetime(2026, 1, 1), endDate=dt.datetime(2026, 4, 18),
                     groupInterval=1)
        grouped_name = "日期2"
        grouped_shared = SharedItems(containsSemiMixedTypes=False, containsString=False,
                                     containsNumber=True)
    f_qty = CacheField(name="数量", numFmtId=0,
                       sharedItems=SharedItems(containsSemiMixedTypes=False, containsString=False,
                                               containsNumber=True))
    f_group = CacheField(name=grouped_name, numFmtId=0, sharedItems=grouped_shared)
    fg = FieldGroup(par=par, base=base)
    fg.rangePr = rp
    fg.groupItems = gi
    f_group.fieldGroup = fg
    cache_fields = [f_base, f_qty, f_group] if not extra else [CacheField(name="区域", numFmtId=0,
                                                                          sharedItems=SharedItems()),
                                                                f_base, f_qty, f_group]
    cache = CacheDefinition(
        cacheSource=CacheSource(type="worksheet", worksheetSource=WorksheetSource(ref=src_ref, sheet="明细")),
        cacheFields=cache_fields,
        refreshOnLoad=True,
        saveData=False,
        recordCount=0,
    )
    n_bins = len(gi.s) if extra else len(gi.d)
    item_count = n_bins + 1
    if extra:
        pfs = [PivotField(showAll=False), PivotField(dataField=True, showAll=False),
               PivotField(showAll=False),
               PivotField(axis="axisRow", showAll=False,
                          items=[FieldItem(x=i) for i in range(n_bins)] + [FieldItem(t="default")])]
    else:
        pfs = [PivotField(dataField=False, showAll=False), PivotField(dataField=True, showAll=False),
               PivotField(axis="axisRow", showAll=False,
                          items=[FieldItem(x=i) for i in range(n_bins)] + [FieldItem(t="default")])]
    table = TableDefinition(
        name="PivotTable1", cacheId=1, dataCaption="值",
        location=Location(ref=f"A3:B{2 + n_bins + 2}", firstHeaderRow=1, firstDataRow=1, firstDataCol=1),
        pivotFields=pfs,
        rowFields=[RowColField(x=par)],
        rowItems=[RowColItem(x=[Index(v=0)]), RowColItem(t="grand", x=[Index(v=0)])],
        colItems=[RowColItem()],
        dataFields=[DataField(name="计数项:分组列", fld=base, subtotal="count", baseField=0, baseItem=0)],
        pivotTableStyleInfo=PivotTableStyle(name="PivotStyleLight16", showRowHeaders=True,
                                            showColHeaders=True, showRowStripes=False,
                                            showColStripes=False, showLastColumn=True),
        updatedVersion=8, minRefreshableVersion=3, createdVersion=8,
    )
    table.cache = cache
    ws2 = wb.create_sheet("透视表")
    ws2["A1"] = "占位"
    ws2._pivots.append(table)
    wb.save(path)


# ---------- 往返无损 ----------

def roundtrip(src, dst):
    wb = load_workbook(src)
    ws = wb["透视表"]
    pivots = getattr(ws, "_pivots", [])
    info = []
    for p in pivots:
        cache = p.cache
        for f in cache.cacheFields:
            fg = f.fieldGroup
            if fg is not None:
                rp = fg.rangePr
                g = fg.groupItems
                info.append({
                    "field": f.name, "par": fg.par, "base": fg.base,
                    "groupBy": rp.groupBy,
                    "startNum": rp.startNum, "endNum": rp.endNum,
                    "groupInterval": rp.groupInterval,
                    "startDate": rp.startDate, "endDate": rp.endDate,
                    "s": [i.v for i in (g.s or [])],
                    "d": [i.v.strftime("%Y-%m-%dT%H:%M:%S") for i in (g.d or [])],
                })
    wb.save(dst)
    return info


def main():
    inject_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "temp", "pv28a")
    ref_dir = tempfile.mkdtemp(prefix="pv28a-openpyxl-")
    scenarios = [
        ("numeric", "sheetpi-group-numeric.xlsx", "openpyxl-group-numeric.xlsx",
         "xl/pivotCache/pivotCacheDefinition1.xml"),
        ("months", "sheetpi-group-months.xlsx", "openpyxl-group-months.xlsx",
         "xl/pivotCache/pivotCacheDefinition1.xml"),
        ("quarters", "sheetpi-group-quarters.xlsx", "openpyxl-group-quarters.xlsx",
         "xl/pivotCache/pivotCacheDefinition1.xml"),
    ]
    for kind, inj_name, ref_name, cache_part in scenarios:
        print(f"\n===== {kind} =====")
        ref_path = os.path.join(ref_dir, ref_name)
        build_reference(ref_path, kind)
        inj_path = os.path.join(inject_dir, inj_name)
        if not os.path.exists(inj_path):
            check(False, f"{inj_path} 不存在（先跑 probe-pv28-group-xml.ts）")
            continue

        # 1) 逐元素比对：fieldGroup（含 rangePr / groupItems 全部子元素与属性）
        tree_inj, _ = extract_fieldgroup(inj_path, cache_part)
        tree_ref, _ = extract_fieldgroup(ref_path, cache_part)
        diffs = trees_equal(tree_inj, tree_ref, "fieldGroup")
        check(not diffs, f"{kind}: fieldGroup 与 openpyxl 基准逐元素一致" + ("".join("\n      " + d for d in diffs)))

        # 2) 往返无损：openpyxl 读入 → 对象属性抽查 → 原样重存 → 元素树一致
        rt_path = os.path.join(ref_dir, "rt-" + inj_name)
        info = roundtrip(inj_path, rt_path)
        check(len(info) == 1, f"{kind}: openpyxl 读到 1 个 fieldGroup（实际 {len(info)}）")
        g = info[0] if info else {}
        if kind == "numeric":
            check(g.get("par") == 3 and g.get("base") == 1, f"{kind}: par/base = 3/1（实际 {g.get('par')}/{g.get('base')}）")
            check(g.get("groupBy") == "range" and g.get("startNum") == 0 and g.get("endNum") == 10000
                  and g.get("groupInterval") == 1000,
                  f"{kind}: rangePr 属性正确（{g.get('groupBy')}, {g.get('startNum')}-{g.get('endNum')}/{g.get('groupInterval')}）")
            check(g.get("s") == ["<0"] + [f"{k * 1000}-{(k + 1) * 1000}" for k in range(10)] + [">10000"],
                  f"{kind}: groupItems 12 个文本桶含边界（{g.get('s', [])[:2]}…{g.get('s', [])[-1:]}）")
        else:
            check(g.get("par") == 2 and g.get("base") == 0, f"{kind}: par/base = 2/0（实际 {g.get('par')}/{g.get('base')}）")
            expect_d = ["2026-01-01T00:00:00", "2026-02-01T00:00:00", "2026-03-01T00:00:00", "2026-04-01T00:00:00"] \
                if kind == "months" else ["2026-01-01T00:00:00", "2026-04-01T00:00:00"]
            check(g.get("groupBy") == kind and g.get("d") == expect_d,
                  f"{kind}: groupBy={g.get('groupBy')} + groupItems <d> {g.get('d')}")
            check(str(g.get("startDate", ""))[:10] == "2026-01-01" and str(g.get("endDate", ""))[:10] == "2026-04-18",
                  f"{kind}: startDate/endDate 解析正确（{g.get('startDate')} / {g.get('endDate')}）")

        tree_rt, _ = extract_fieldgroup(rt_path, cache_part)
        diffs_rt = trees_equal(tree_inj, tree_rt, "fieldGroup")
        check(not diffs_rt, f"{kind}: openpyxl 读入→重存后 fieldGroup 与注入时逐元素一致" +
              ("".join("\n      " + d for d in diffs_rt)))

    print(f"\n基准产物目录（临时）：{ref_dir}")
    if failures:
        print(f"\n结论：FAIL（{len(failures)} 项）")
        return 1
    print("\n结论：PASS——手写最小分组 XML 与 openpyxl「另一套实现」写法逐元素一致，读取/重存往返无损。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
