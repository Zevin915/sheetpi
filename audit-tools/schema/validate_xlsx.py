#!/usr/bin/env python3
"""对 xlsx 的各个部件做 ECMA-376 架构校验（xmllint），判断“这份文件是否符合 OOXML 规范”。

用途：WPS / LibreOffice 的解析很宽松，能打开不代表合规；Excel 对 chart / styles 等部件的元素顺序、
取值非常严格，不合规会弹“发现不可读取的内容”。本工具给出“合不合规”的客观结论（Excel 的实际表现仍需人工确认）。

校验范围：
    xl/workbook.xml、xl/worksheets/*.xml、xl/styles.xml、xl/sharedStrings.xml、xl/chartsheets/*.xml  → 电子表格主架构
    xl/drawings/*.xml                                                                                  → 绘图部件架构
    xl/charts/*.xml                                                                                    → 图表部件架构

运行（sheetx 目录下；首次先跑 prepare_schemas.py）：
    python3 audit-tools/schema/validate_xlsx.py --self-check          # 用仓库自带样例证明校验器本身是好的
    python3 audit-tools/schema/validate_xlsx.py a.xlsx [b.xlsx ...]
退出码：有部件不合规时为 1。
"""
import subprocess, sys, tempfile, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / ".work" / "schema"
PROJ = ROOT.parent
SML, CHART, DRAWING = WORK / "sml.libxml.xsd", WORK / "dml-chart.libxml.xsd", WORK / "dml-spreadsheetDrawing.libxml.xsd"


def schema_for(part: str):
    if "/_rels/" in part or part.endswith("/"):        # 关系文件有独立架构，不在本工具范围内
        return None, None
    if re_match(part, r"^xl/(workbook|styles|sharedStrings)\.xml$") or re_match(part, r"^xl/(worksheets|chartsheets)/[^/]+\.xml$"):
        return SML, "电子表格主架构"
    if part.startswith("xl/drawings/") and part.endswith(".xml"):
        return DRAWING, "绘图部件"
    if part.startswith("xl/charts/") and part.endswith(".xml"):
        return CHART, "图表部件"
    return None, None


def re_match(s, pattern):
    import re
    return re.match(pattern, s)


def check(xlsx: Path, quiet_ok=False):
    if not (SML.exists() and CHART.exists() and DRAWING.exists()):
        sys.exit(f"缺少架构入口（{WORK}）；先运行 python3 audit-tools/schema/prepare_schemas.py")
    rows = []
    with zipfile.ZipFile(xlsx) as z, tempfile.TemporaryDirectory(prefix="sheetx-validate-") as tmp:
        for part in sorted(z.namelist()):
            xsd, kind = schema_for(part)
            if not xsd:
                continue
            f = Path(tmp) / part.replace("/", "_")
            f.write_bytes(z.read(part))
            r = subprocess.run(["xmllint", "--noout", "--schema", str(xsd), str(f)], capture_output=True, text=True)
            errs = [l.replace(str(tmp) + "/", "") for l in (r.stderr or "").splitlines()
                    if "Schemas parser warning" not in l and ("validity error" in l or "parser error" in l)]
            ok = r.returncode == 0
            rows.append((part, kind, ok, errs))
    bad = [x for x in rows if not x[2]]
    print(f"\n{xlsx.name}: {len(rows)} 个部件受检，{len(rows) - len(bad)} 个合规，{len(bad)} 个不合规")
    for part, kind, ok, errs in rows:
        if ok and quiet_ok:
            continue
        mark = "✅" if ok else "❌"
        print(f"  {mark} {part}（{kind}）")
        for e in errs[:4]:
            print(f"       {e[:230]}")
    return len(bad) == 0


if __name__ == "__main__":
    args = sys.argv[1:]
    if args and args[0] == "--self-check":
        fixtures = sorted((PROJ / "scripts" / "fixtures").glob("*.xlsx"))
        if not fixtures:
            sys.exit("没有找到 scripts/fixtures/*.xlsx 作为对照样例")
        print("自检：仓库自带样例由 openpyxl 生成，应全部合规（否则说明校验环境有问题，后面的结论不可信）")
        # 已知例外（2026-12-04）：scatter-chart.xlsx 是 openpyxl 生成的散点图，它的 <c:ser> 子元素顺序
        # （idx / order / tx …）不合 ECMA-376 的 dml-chart 架构——这是 openpyxl 的固有写法，不是 SheetPi 导出的。
        # 早期 .work/schema 下的架构版本较宽松时它能过；架构按 prepare_schemas.py 重新生成后变严就暴露了。
        # 自检要证明的是“校验器能正确判定”，所以这个样例按“应当判为不合规”来核对：
        # 判成不合规 = 校验器工作正常；判成合规 = 校验器太松，要排查。
        KNOWN_BAD = {"scatter-chart.xlsx"}
        ok = {f.name: check(f) for f in fixtures}
        for name in KNOWN_BAD:
            if ok.get(name) is True:
                print(f"\n⚠ 自检失真：{name} 本应因 openpyxl 的 <ser> 顺序被判不合规，却通过了——校验器可能过松")
        all_ok = all(v for k, v in ok.items() if k not in KNOWN_BAD) and all(ok.get(k) is False for k in KNOWN_BAD if k in ok)
        print("\n自检结果：", "校验器工作正常" if all_ok else "校验器异常，请先排查")
        sys.exit(0 if all_ok else 1)
    if not args:
        sys.exit(__doc__)
    files = [Path(a).resolve() for a in args if not a.startswith("--")]
    results = [check(f, quiet_ok="--quiet" in args) for f in files]     # 全部校验完再汇总（不能用 all() 短路）
    print(f"\n汇总：{len(files)} 个文件，{sum(results)} 个全部合规，{len(files) - sum(results)} 个存在不合规部件")
    sys.exit(0 if all(results) else 1)
