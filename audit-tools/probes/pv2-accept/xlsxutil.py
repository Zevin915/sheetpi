# -*- coding: utf-8 -*-
"""独立判读工具：从保存产物（字节）里用 ElementTree 另起一套解析核对透视部件——
不认产品解析器 / 自检器的结论。判据与 probe-b-check.py 同一套（I1~I11）。"""
import io
import re
import zipfile
import xml.etree.ElementTree as ET

NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
RNS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"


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


def parts_of(data):
    z = zipfile.ZipFile(io.BytesIO(data))
    return {n: z.read(n) for n in z.namelist()}


def pivots_of(parts):
    """→ [{table, txml, cache, cxml, cache_id}]（按部件路径排序）"""
    out = []
    for name in sorted(n for n in parts if re.match(r"xl/pivotTables/pivotTable\d+\.xml$", n)):
        rels = ET.fromstring(parts[rels_path(name)])
        tgt = None
        for r in rels:
            if (r.get("Type") or "").endswith("/pivotCacheDefinition"):
                tgt = resolve(name, r.get("Target"))
        out.append({
            "table": name,
            "txml": parts[name].decode("utf-8"),
            "cache": tgt,
            "cxml": parts[tgt].decode("utf-8") if tgt in parts else "",
            "cache_id": re.search(r'cacheId="(\d+)"', parts[name].decode("utf-8")).group(1),
        })
    return out


def cache_field_names(cxml):
    cd = ET.fromstring(cxml)
    return [c.get("name") for c in kid(cd, "cacheFields")]


def table_name(txml):
    return re.search(r'<pivotTableDefinition[^>]*\bname="([^"]*)"', txml).group(1)


def check_pivot(parts, p, header, calc=(), groups=(), rows=(), cols=(), values=(), page=None, page_item=None, static_host=None):
    """对一张透视表部件做字段空间核对；返回失败说明清单（空 = 全部通过）。
    header: 源表头（列序）；calc: 计算字段名（spec 序）；groups: [(源字段名, 'row'|'col')]；
    rows/cols: 轴字段名（源字段名；分组字段写源字段名）；values: 值字段引用的 cacheField 名；
    page: 页字段名或 None；page_item: 期望选中的标签（None = 不查）。"""
    fails = []
    c = lambda cond, msg: None if cond else fails.append(msg)  # noqa: E731
    txml, cxml = p["txml"], p["cxml"]
    pt = ET.fromstring(txml)
    cd = ET.fromstring(cxml)
    cfs = kid(cd, "cacheFields")
    cf = list(cfs)
    pfs = kid(pt, "pivotFields")
    pf = list(pfs)
    cnames = [x.get("name") for x in cf]
    c(len(cf) == int(cfs.get("count")) == len(pf) == int(pfs.get("count")), f"I1 个数 cache={len(cf)}/{cfs.get('count')} pivotFields={len(pf)}/{pfs.get('count')}")
    ns = len(header)
    expect = list(header) + list(calc) + [f"{g}2" for g, _ in groups]
    c(cnames == expect, f"I2 字段空间 期望 {expect} 实际 {cnames}")
    c(len(set(cnames)) == len(cnames), f"I9 cacheField 名重复 {cnames}")
    for i, name in enumerate(calc, start=ns):
        c(cf[i].get("formula") is not None and cf[i].get("databaseField") == "0", f"I3 计算字段 {name} {dict(cf[i].attrib)}")
        c(kid(cf[i], "sharedItems") is None, f"I3 计算字段 {name} 带 sharedItems")
    appended = {g: ns + len(calc) + i for i, (g, _) in enumerate(groups)}
    for gi, (gname, axis) in enumerate(groups):
        i = ns + len(calc) + gi
        fg = kid(cf[i], "fieldGroup")
        if not fg:
            fails.append(f"I4 {gname}2 缺 fieldGroup")
            continue
        c(fg.get("par") == str(i), f"I4 fieldGroup@par={fg.get('par')} 应为 {i}")
        b = int(fg.get("base"))
        c(0 <= b < ns and cnames[b] == gname, f"I4 fieldGroup@base={b}（{cnames[b] if b < len(cnames) else '越界'}）应为 {gname}")
        gi_el = kid(fg, "groupItems")
        nb = len(list(gi_el)) if gi_el is not None else -1
        c(nb == int(gi_el.get("count")) and nb > 0, f"I4 groupItems {nb}/{gi_el.get('count') if gi_el is not None else None}")
        ax = "axisRow" if axis == "row" else "axisCol"
        c(pf[i].get("axis") == ax, f"I5 追加 pivotField[{i}] axis={pf[i].get('axis')} 应为 {ax}")
        items = kid(pf[i], "items")
        n_items = len(list(items)) if items is not None else -1
        c(n_items == nb + 1 and any(it.get("t") == "default" for it in items), f"I5 items {n_items} 应为 {nb + 1}（含 default）")
        c(pf[b].get("axis") is None, f"I5 基字段 pivotField[{b}] 未退轴（axis={pf[b].get('axis')}）")
    grouped = dict(groups)

    def axis_index(name):
        return appended[name] if name in grouped else cnames.index(name)

    for tag, expect_names, ax in (("rowFields", rows, "axisRow"), ("colFields", cols, "axisCol")):
        el = kid(pt, tag)
        xs = [int(f.get("x")) for f in (list(el) if el is not None else [])]
        want = [axis_index(n) for n in expect_names]
        c(xs[: len(want)] == want, f"I6 {tag}={xs} 应为 {want}")
        if tag == "colFields":
            c(((xs[-1] if xs else None) == -2) == (len(values) > 1), f"I6 colFields 的 -2 占位 {xs}（值 {len(values)} 个）")
        for x in xs:
            if x != -2:
                c(0 <= x < len(pf) and pf[x].get("axis") == ax, f"I6 {tag} x={x} 的 pivotField axis={pf[x].get('axis') if 0 <= x < len(pf) else '越界'} 应为 {ax}")
    pgs = kid(pt, "pageFields")
    if page:
        pg = list(pgs)[0] if pgs is not None else None
        if pg is None:
            fails.append("I7 缺 pageFields")
        else:
            fld = int(pg.get("fld"))
            c(cnames[fld] == page, f"I7 pageField@fld={fld}→{cnames[fld]} 应为 {page}")
            c(pf[fld].get("axis") == "axisPage", "I7 页字段 pivotField axis")
            si = kid(cf[fld], "sharedItems")
            shared = list(si) if si is not None else []
            if page_item is not None:
                labels = ["(空白)" if it.tag == NS + "m" else it.get("v") for it in shared]
                it_attr = pg.get("item")
                c(it_attr is not None and labels[int(it_attr)] == page_item, f"I7 pageField@item={it_attr} → {labels[int(it_attr)] if it_attr is not None and int(it_attr) < len(labels) else None} 应为 {page_item}（共享项 {labels}）")
    else:
        c(pgs is None, "无页字段却写了 pageFields")
    dfs = list(kid(pt, "dataFields"))
    c(len(dfs) == len(values), f"I8 dataFields 个数 {len(dfs)} 应为 {len(values)}")
    for k, d in enumerate(dfs):
        fld = int(d.get("fld"))
        want = ns + list(calc).index(values[k]) if values[k] in calc else header.index(values[k])
        c(fld == want, f"I8 dataFields[{k}]@fld={fld} 应为 {want}（{values[k]}）")
        c(pf[fld].get("dataField") == "1", f"I8 pivotField[{fld}] dataField=1")
        if d.get("showDataAs") == "difference":
            bf = int(d.get("baseField"))
            bi = int(d.get("baseItem"))
            c(0 <= bf < len(pf) and pf[bf].get("axis") in ("axisRow", "axisCol"), f"I10 差异档 baseField={bf}（{cnames[bf] if bf < len(cnames) else '越界'}）不是轴上字段")
            it = kid(pf[bf], "items") if 0 <= bf < len(pf) else None
            n_it = len(list(it)) if it is not None else 0
            c(0 <= bi < max(n_it, 1), f"I10 差异档 baseItem={bi} 越界（项数 {n_it}）")
    # 接线
    ct = parts["[Content_Types].xml"].decode()
    c(f'PartName="/{p["table"]}"' in ct and f'PartName="/{p["cache"]}"' in ct, "I11 Content_Types Override")
    wb = ET.fromstring(parts["xl/workbook.xml"])
    rel_by_id = {r.get("Id"): r.get("Target") for r in ET.fromstring(parts["xl/_rels/workbook.xml.rels"])}
    pcs = [pc for pc in kid(wb, "pivotCaches") if resolve("xl/workbook.xml", rel_by_id[pc.get(RNS + "id")]) == p["cache"]]
    c(len(pcs) == 1 and pcs[0].get("cacheId") == p["cache_id"], f"I11 workbook pivotCache ↔ cacheId={p['cache_id']}")
    if static_host:
        hosts = [s for s in kids(kid(wb, "sheets"), "sheet") if s.get("name") == static_host]
        if not hosts:
            fails.append(f"I11 找不到宿主表 {static_host}")
            return fails
        hp = resolve("xl/workbook.xml", rel_by_id[hosts[0].get(RNS + "id")])
        hr = ET.fromstring(parts[rels_path(hp)])
        c(any((r.get("Type") or "").endswith("/pivotTable") and resolve(hp, r.get("Target")) == p["table"] for r in hr), f"I11 宿主表 {static_host} rels")
        c(kid(ET.fromstring(parts[hp]), "pivotTableParts") is not None, f"I11 宿主表 {static_host} pivotTableParts")
    return fails


def openpyxl_view(data):
    """另一套实现（openpyxl 对象模型）读出的结构摘要"""
    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(data))
    out = []
    for ws in wb.worksheets:
        for piv in getattr(ws, "_pivots", []):
            out.append({
                "host": ws.title,
                "name": piv.name,
                "cacheFields": [f.name for f in piv.cache.cacheFields],
                "formulas": [(f.name, f.formula) for f in piv.cache.cacheFields if f.formula],
                "rowFields": [x.x for x in (piv.rowFields or [])],
                "colFields": [x.x for x in (piv.colFields or [])],
                "dataFields": [(d.name, d.fld, d.subtotal, d.showDataAs, d.baseField, d.baseItem, d.numFmtId) for d in piv.dataFields],
                "pageFields": [(pf.fld, pf.item) for pf in (piv.pageFields or [])],
                "fieldGroups": [(f.name, f.fieldGroup.par, f.fieldGroup.base, f.fieldGroup.rangePr.groupBy if f.fieldGroup.rangePr is not None else None) for f in piv.cache.cacheFields if f.fieldGroup is not None],
                "location": piv.location.ref,
            })
    return out


def sheet_values(data, sheet_name, max_row=60, max_col=12):
    """保存产物里某张表的显示值矩阵（openpyxl，另一套实现读）"""
    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(data))
    ws = wb[sheet_name]
    rows = []
    for r in range(1, max_row + 1):
        row = []
        for c in range(1, max_col + 1):
            v = ws.cell(r, c).value
            row.append("" if v is None else str(v))
        rows.append(row)
    return rows
