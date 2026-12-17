# -*- coding: utf-8 -*-
"""独立验收探针 B（判读侧）：用 ElementTree 另起一套解析 + openpyxl 对象模型，核对
audit-tools/probes/pv2-accept/probe-b-fieldspace.ts 的产件——不认产品解析器 / 自检器的结论。

判据（每条都是「Excel/WPS 打开时按下标找字段」的真实约束）：
  I1 cacheFields / pivotFields 个数与 @count 三者相等
  I2 字段空间三段式：源字段（表头序）→ 计算字段（spec 序）→ 分组追加字段（spec 序，名 = 原名+"2"）
  I3 计算字段：带 formula、databaseField="0"
  I4 分组字段：fieldGroup@par = 自身下标、base = 源字段下标且名字对得上、groupItems 数与 @count 一致
  I5 分组轴：追加 pivotField 带对应 axis、items = 桶数 + default；基字段 pivotField 退轴
  I6 rowFields / colFields 的 x 必须指到带对应 axis 的 pivotField（多值的 -2 占位除外）
  I7 pageFields@fld 指到 axisPage 字段；@item 落在该字段 sharedItems 范围内
  I8 dataFields@fld 指到源字段或计算字段，且该 pivotField 带 dataField="1"
  I9 cacheField 名字不得重复
  I10 差异档：baseField 必须是**轴上**字段，baseItem 落在该轴字段的项数范围内
  I11 接线：Content_Types Override ×2、workbook rels、宿主表 rels、宿主表 pivotTableParts
用法：python3 audit-tools/probes/pv2-accept/probe-b-check.py [产件目录]
"""
import json
import sys
import zipfile
import xml.etree.ElementTree as ET

from openpyxl import load_workbook

NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
RNS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
PK = "{http://schemas.openxmlformats.org/package/2006/relationships}"


def local(tag):
    return tag.split("}", 1)[1] if "}" in tag else tag


def kids(el, name):
    return [c for c in list(el) if local(c.tag) == name]


def kid(el, name):
    ks = kids(el, name)
    return ks[0] if ks else None


def rels_path(part):
    d, _, f = part.rpartition("/")
    return f"{d}/_rels/{f}.rels"


def resolve(from_part, target):
    if target.startswith("/"):
        return target[1:]
    base = from_part.split("/")[:-1]
    for seg in target.split("/"):
        if seg in ("", "."):
            continue
        if seg == "..":
            base.pop()
        else:
            base.append(seg)
    return "/".join(base)


ok = bad = 0
HEADERS = ["季度", "区域", "销售额", "数量", "日期"]


def check(cond, msg):
    global ok, bad
    if cond:
        ok += 1
    else:
        bad += 1
        print(f"   FAIL: {msg}")


def check_file(path, man):
    z = zipfile.ZipFile(path)
    names = set(z.namelist())
    wb = ET.fromstring(z.read("xl/workbook.xml"))
    wb_rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
    rel_by_id = {r.get("Id"): r.get("Target") for r in wb_rels}
    caches = kid(wb, "pivotCaches")
    check(caches is not None and len(list(caches)) == 1, "workbook.xml 恰有 1 个 pivotCache")
    pc = list(caches)[0]
    cache_def_part = resolve("xl/workbook.xml", rel_by_id[pc.get(RNS + "id")])
    cache_id = int(pc.get("cacheId"))
    tables = sorted(n for n in names if n.startswith("xl/pivotTables/pivotTable") and n.endswith(".xml"))
    check(len(tables) == 1, f"恰有 1 个 pivotTable 部件（{tables}）")
    tp = tables[0]
    cd = ET.fromstring(z.read(cache_def_part))
    pt = ET.fromstring(z.read(tp))
    check(int(pt.get("cacheId")) == cache_id, "pivotTable@cacheId 与 workbook pivotCaches 对上")
    # 表部件 rels → 缓存定义
    t_rels = ET.fromstring(z.read(rels_path(tp)))
    t_targets = [resolve(tp, r.get("Target")) for r in t_rels]
    check(cache_def_part in t_targets, "pivotTable rels 指向该缓存定义")
    # 缓存源
    ws_src = kid(kid(cd, "cacheSource"), "worksheetSource")
    check(ws_src.get("sheet") == "明细" and ws_src.get("ref") == f"A1:{chr(64 + man["nSource"])}10", f"worksheetSource（{dict(ws_src.attrib)}）")

    cfs = kid(cd, "cacheFields")
    cf = list(cfs)
    pfs = kid(pt, "pivotFields")
    pf = list(pfs)
    check(len(cf) == int(cfs.get("count")) == len(pf) == int(pfs.get("count")), "I1 cacheFields / pivotFields 个数与 @count")
    cnames = [c.get("name") for c in cf]
    calc = man["calcNames"]
    groups = man["groups"]
    expect_names = HEADERS + ([ "销售额2"] if man["nSource"] == 6 else []) + calc + [g["appendedName"] for g in groups]
    check(cnames == expect_names, f"I2 字段空间 = {expect_names}（实际 {cnames}）")
    ns = man["nSource"]
    check(len(set(cnames)) == len(cnames), f"I9 cacheField 名字不重复（实际 {cnames}）")
    for i, name in enumerate(calc, start=ns):
        c = cf[i]
        check(c.get("formula") is not None and c.get("databaseField") == "0", f"I3 计算字段 {name} formula/databaseField（{dict(c.attrib)}）")
        check(kid(c, "sharedItems") is None, f"I3 计算字段 {name} 不带 sharedItems")
    src_names = HEADERS + (["销售额2"] if ns == 6 else [])

    def cat_index(name):
        """按类别定下标（重名时名字映射有歧义）：计算字段 = 源数 + calc 序；否则源字段首现下标"""
        if name in calc:
            return ns + calc.index(name)
        return src_names.index(name)

    idx_of = {n: i for i, n in enumerate(cnames)}
    for gi, g in enumerate(groups):
        i = ns + len(calc) + gi
        fg = kid(cf[i], "fieldGroup")
        check(fg is not None, f"I4 分组字段 {g['appendedName']} 带 fieldGroup")
        if fg is None:
            continue
        check(fg.get("par") == str(i), f"I4 fieldGroup@par = 自身下标 {i}（实际 {fg.get('par')}）")
        b = int(fg.get("base"))
        check(0 <= b < ns and cnames[b] == g["field"], f"I4 fieldGroup@base = 源字段 {g['field']} 的下标（实际 base={fg.get('base')} → {cnames[int(fg.get('base'))] if int(fg.get('base')) < len(cnames) else '越界'}）")
        gi_el = kid(fg, "groupItems")
        nb = len(list(gi_el)) if gi_el is not None else -1
        check(gi_el is not None and nb == int(gi_el.get("count")) and nb > 0, f"I4 groupItems 数与 @count（{nb}）")
        check(kid(fg, "rangePr") is not None, "I4 带 rangePr")
        axis = "axisRow" if g["axis"] == "row" else "axisCol"
        check(pf[i].get("axis") == axis, f"I5 追加 pivotField[{i}] axis={axis}（实际 {pf[i].get('axis')}）")
        items = kid(pf[i], "items")
        n_items = len(list(items)) if items is not None else -1
        has_default = items is not None and any(it.get("t") == "default" for it in items)
        check(n_items == nb + 1 and has_default, f"I5 追加 pivotField items = 桶数 + default（{n_items}/{nb}）")
        check(pf[b].get("axis") is None, f"I5 基字段 pivotField[{b}] 退轴（实际 axis={pf[b].get('axis')}）")
    # 轴下标
    def axis_index(name):
        for g in groups:
            if g["field"] == name:
                return idx_of[g["appendedName"]]
        return idx_of[name]

    for tag, expect, axis in (("rowFields", man["rows"], "axisRow"), ("colFields", man["cols"], "axisCol")):
        el = kid(pt, tag)
        xs = [int(f.get("x")) for f in (list(el) if el is not None else [])]
        want = [axis_index(n) for n in expect]
        check(xs[: len(want)] == want, f"I6 {tag} = {want}（实际 {xs}）")
        if tag == "colFields" and len(man["values"]) > 1:
            check(xs[-1] == -2, f"I6 多值字段的 colFields -2 占位（实际 {xs}）")
        for x in xs:
            if x == -2:
                continue
            check(0 <= x < len(pf) and pf[x].get("axis") == axis, f"I6 {tag} x={x} 指到带 {axis} 的 pivotField（实际 {pf[x].get('axis') if 0 <= x < len(pf) else '越界'}）")
    # 页字段
    pgs = kid(pt, "pageFields")
    if man["page"]:
        pg = list(pgs)[0] if pgs is not None else None
        fld = int(pg.get("fld"))
        check(cnames[fld] == man["page"], f"I7 pageFields@fld → {man['page']}（实际 {cnames[fld]}）")
        check(pf[fld].get("axis") == "axisPage", "I7 页字段 pivotField axis=axisPage")
        si = kid(cf[fld], "sharedItems")
        n_shared = len(list(si)) if si is not None else 0
        if pg.get("item") is not None:
            check(0 <= int(pg.get("item")) < n_shared, f"I7 pageFields@item={pg.get('item')} 在 sharedItems 范围内（{n_shared} 项）")
    else:
        check(pgs is None, "无页字段时不写 pageFields")
    # 值字段
    dfs = list(kid(pt, "dataFields"))
    check(len(dfs) == len(man["values"]), "I8 dataFields 个数")
    diffs = []
    for k, d in enumerate(dfs):
        fld = int(d.get("fld"))
        want = cat_index(man["values"][k])
        check(fld == want, f"I8 dataFields[{k}]@fld = {want}（{man['values'][k]}；实际 {fld}→{cnames[fld] if fld < len(cnames) else '越界'}）")
        check(pf[fld].get("dataField") == "1", f"I8 pivotField[{fld}] dataField=1")
        if d.get("showDataAs") == "difference":
            diffs.append(d)
    for d in diffs:
        bf = int(d.get("baseField"))
        bi = int(d.get("baseItem"))
        on_axis = 0 <= bf < len(pf) and pf[bf].get("axis") in ("axisRow", "axisCol")
        check(on_axis, f"I10 差异档 baseField={bf}（{cnames[bf] if bf < len(cnames) else '越界'}）必须是轴上字段（实际 axis={pf[bf].get('axis') if bf < len(pf) else '越界'}）")
        it = kid(pf[bf], "items") if 0 <= bf < len(pf) else None
        n_it = len(list(it)) if it is not None else 0
        check(0 <= bi < max(n_it, 1), f"I10 差异档 baseItem={bi} 落在基准字段项数内（{n_it}）")
    # 接线
    ct = z.read("[Content_Types].xml").decode()
    check(f'PartName="/{tp}"' in ct and f'PartName="/{cache_def_part}"' in ct, "I11 Content_Types 两条 Override")
    sheets = kid(kid(wb, "sheets"), None)
    host_rid = None
    for s in kid(wb, "sheets"):
        if s.get("name") == "透视表":
            host_rid = s.get(RNS + "id")
    host_part = resolve("xl/workbook.xml", rel_by_id[host_rid])
    hs_rels = ET.fromstring(z.read(rels_path(host_part)))
    check(any(r.get("Type").endswith("/pivotTable") and resolve(host_part, r.get("Target")) == tp for r in hs_rels), "I11 宿主表 rels 有 pivotTable 关系")
    hs = ET.fromstring(z.read(host_part))
    ptp = kid(hs, "pivotTableParts")
    check(ptp is not None and int(ptp.get("count")) == 1, "I11 宿主表 pivotTableParts count=1")
    # openpyxl（另一套实现）读入
    wb2 = load_workbook(path)
    pivs = [p for ws in wb2.worksheets for p in getattr(ws, "_pivots", [])]
    check(len(pivs) == 1, f"openpyxl 读到 1 张透视表（{len(pivs)}）")
    if pivs:
        p = pivs[0]
        onames = [f.name for f in p.cache.cacheFields]
        check(onames == expect_names, f"openpyxl cacheField 名 = {expect_names}（实际 {onames}）")
        orow = [x.x if hasattr(x, "x") else x for x in (p.rowFields or [])]
        ocol = [x.x if hasattr(x, "x") else x for x in (p.colFields or [])]
        check(orow == [axis_index(n) for n in man["rows"]], f"openpyxl rowFields（{orow}）")
        check(ocol[: len(man["cols"])] == [axis_index(n) for n in man["cols"]], f"openpyxl colFields（{ocol}）")
        odf = [d.fld for d in p.dataFields]
        check(odf == [cat_index(n) for n in man["values"]], f"openpyxl dataFields.fld（{odf}）")
        ofg = [(f.name, f.fieldGroup.par, f.fieldGroup.base) for f in p.cache.cacheFields if f.fieldGroup is not None]
        check(len(ofg) == len(groups), f"openpyxl 读到 {len(groups)} 个 fieldGroup（{ofg}）")
        for gi, g in enumerate(groups):
            if gi < len(ofg):
                nm, par, base = ofg[gi]
                check(nm == g["appendedName"] and par == ns + len(calc) + gi and base == idx_of[g["field"]], f"openpyxl fieldGroup {nm} par/base（{par}/{base}）")


def main():
    d = sys.argv[1] if len(sys.argv) > 1 else "temp/verify-pv2/out/b"
    man = json.load(open(f"{d}/manifest.json", encoding="utf-8"))
    import os

    for m in man:
        g = bad
        print(f"[{m['label']}]" + (f"  备注：{'；'.join(m['notes'])}" if m["notes"] else ""))
        check_file(os.path.join(d, m["file"]), m)
        if bad == g:
            print("   全部判据通过")
    print(f"\n探针 B（独立判读）：{ok} 通过 / {bad} 失败；产件 {len(man)} 个")
    sys.exit(1 if bad else 0)


main()
