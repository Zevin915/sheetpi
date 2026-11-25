#!/usr/bin/env python3
"""准备 ECMA-376（Office Open XML）架构文件，供 validate_xlsx.py 使用。

为什么要“准备”：libxml2（xmllint）对同一命名空间只会加载它遇到的第一个 schema 文件，而官方架构把
DrawingML 主命名空间拆在几十个文件里，直接用会编译失败（对照组都过不了）。这里做两件事：
  1. 下载架构文件（来源：docx4j 仓库镜像的 ECMA-376 核心 XSD，179 个文件，约 6MB）；
  2. 生成 libxml2 可用的三份入口：电子表格主架构 sml、图表 dml-chart、绘图 dml-spreadsheetDrawing
     （把主命名空间的分散 import 换成单一合并入口 merged-main.xsd，其余指向下载好的文件）。

运行（sheetx 目录下）：
    python3 audit-tools/schema/prepare_schemas.py                # 需要能访问 GitHub；要走代理时设 AUDIT_PROXY=http://127.0.0.1:7897
    （只重建入口、不重新下载：python3 audit-tools/schema/prepare_schemas.py --offline）
产物：audit-tools/.work/schema/{xsd/, merged-main.xsd, *.libxml.xsd}（不进版本库）。
"""
import argparse, concurrent.futures, json, os, re, sys, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / ".work" / "schema"
XSD = WORK / "xsd"
MAIN_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
REPO, REF = "plutext/docx4j", "VERSION_17_3_7"      # 上游分支会变：拉不到时到 github.com/plutext/docx4j 看默认分支名
TARGETS = {      # 输出名: (源文件, 用途)
    "sml.libxml.xsd": ("sml/sml_root.xsd", "工作表 / 工作簿 / 样式 / 共享字符串"),
    "dml-chart.libxml.xsd": ("dml/dml-chart.xsd", "图表部件 xl/charts/*.xml"),
    "dml-spreadsheetDrawing.libxml.xsd": ("dml/dml-spreadsheetDrawing.xsd", "绘图部件 xl/drawings/*.xml"),
}


def fetch(force=False):
    done = XSD / ".complete"
    if done.exists() and not force:
        print(f"已存在 {XSD}（{sum(1 for _ in XSD.rglob('*.xsd'))} 个文件），跳过下载")
        return True
    proxy = os.environ.get("AUDIT_PROXY") or os.environ.get("HTTPS_PROXY")
    # 不设 AUDIT_PROXY 时用默认 opener（会跟随 macOS 系统代理）；设了就走指定代理
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({"http": proxy, "https": proxy})) if proxy else urllib.request.build_opener()

    def fetch_url(url, timeout=120):
        last = None
        for _ in range(4):                                # GitHub 偶发 IncompleteRead，重试几次
            try:
                with opener.open(url, timeout=timeout) as r:
                    return r.read()
            except Exception as e:
                last = e
        raise last

    try:
        tree = json.loads(fetch_url(f"https://api.github.com/repos/{REPO}/git/trees/{REF}?recursive=1"))
    except Exception as e:
        print(f"下载架构清单失败：{e}\n  检查网络/代理（可设 AUDIT_PROXY=http://127.0.0.1:7897），或上游分支名是否变了（{REPO}@{REF}）")
        return False
    paths = [x["path"] for x in tree.get("tree", []) if x["path"].startswith("xsd/") and x["path"].endswith(".xsd")]
    paths = [p for p in paths if " " not in p]          # 上游有一个文件名带空格（office_drawing_2010_slicer .xsd），与表格无关，跳过

    def get(p):
        dst = WORK / p          # p 形如 xsd/dml/dml-chart.xsd → .work/schema/xsd/…
        dst.parent.mkdir(parents=True, exist_ok=True)
        for _ in range(3):
            try:
                dst.write_bytes(fetch_url(f"https://raw.githubusercontent.com/{REPO}/{REF}/{p}", timeout=60))
                return None
            except Exception as e:
                err = f"{p}: {e}"
        return err
    with concurrent.futures.ThreadPoolExecutor(8) as ex:
        errs = [e for e in ex.map(get, paths) if e]
    if errs:
        print("以下文件下载失败：", *errs[:10], sep="\n  ")
        return False
    done.write_text("ok")
    print(f"已下载 {len(paths)} 个架构文件 → {XSD}")
    return True


def build_merged_main():
    """把 dml__ROOT.xsd 里【主命名空间】的 include 合成一个入口（排除 chart 等其它命名空间的循环 import）。"""
    root = (XSD / "dml/dml__ROOT.xsd").read_text(encoding="utf-8")
    inc = [l for l in re.findall(r'<xsd:include[^>]*schemaLocation="([^"]+)"', root) if not l.startswith("../")]
    core = [l for l in inc if f'targetNamespace="{MAIN_NS}"' in (XSD / "dml" / l).read_text(encoding="utf-8")]
    body = "\n".join(f'  <xsd:include schemaLocation="{(XSD / "dml" / l).resolve().as_posix()}" />' for l in core)
    (WORK / "merged-main.xsd").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        f'<xsd:schema xmlns:xsd="http://www.w3.org/2001/XMLSchema" targetNamespace="{MAIN_NS}"\n'
        '  elementFormDefault="qualified" attributeFormDefault="unqualified" blockDefault="#all">\n' + body + "\n</xsd:schema>\n",
        encoding="utf-8")
    return len(core)


def make_variant(src: Path, out: Path):
    """生成 libxml2 可用的入口：主命名空间的多个 import 换成一个，并排到最前；其余 schemaLocation 改成绝对路径。"""
    text = src.read_text(encoding="utf-8")

    def fix(m):
        tag = m.group(0)
        loc = re.search(r'schemaLocation="([^"]+)"', tag)
        if not loc:
            return tag
        if f'namespace="{MAIN_NS}"' in tag:
            return f'<xsd:import namespace="{MAIN_NS}" schemaLocation="{(WORK / "merged-main.xsd").as_posix()}" />'
        return tag.replace(loc.group(1), (src.parent / loc.group(1)).resolve().as_posix())

    text = re.sub(r"<xsd:(?:import|include)\b[^>]*?/>", fix, text)
    mm = re.search(r'  <xsd:import namespace="' + re.escape(MAIN_NS) + r'" schemaLocation="[^"]*merged-main\.xsd" />\n', text)
    if mm:
        text = text.replace(mm.group(0), "", 1)
        first = re.search(r"<xsd:(?:import|include)\b", text).start()
        text = text[:first] + mm.group(0) + text[first:]
    out.write_text(text, encoding="utf-8")


def build():
    WORK.mkdir(parents=True, exist_ok=True)
    n = build_merged_main()
    for name, (rel, _) in TARGETS.items():
        make_variant(XSD / rel, WORK / name)
    print(f"已生成入口：merged-main.xsd（合并 {n} 个主命名空间文件）+ " + "、".join(TARGETS))


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--offline", action="store_true", help="不下载，只用已有的 .work/schema/xsd 重建入口")
    ap.add_argument("--force", action="store_true", help="重新下载")
    a = ap.parse_args()
    if a.offline and not (XSD / ".complete").exists():
        sys.exit(f"没有已下载的架构文件（{XSD}）；去掉 --offline 先下载一次")
    if a.offline or fetch(force=a.force):
        build()
        print(f"自检：python3 audit-tools/schema/validate_xlsx.py --self-check")
