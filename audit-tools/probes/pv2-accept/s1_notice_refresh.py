#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""主路径①：提示条「刷新」——改源 → 刷新 → 值变 → 撤销 / 重做。
数据自造：先在文档 A 里建两张会话表并保存（产物即「导入透视表」文件），再把它当文档 B 打开——
提示条只对导入透视表出现（检测到 N 个）；文档 B 里再建一张会话表，于是「全部刷新」要同时走
导入分支（PV2-2 转换）与会话分支（PV2-1）。期望值来自独立 oracle。
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s1_notice_refresh.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import pvlib as L  # noqa: E402

OUT = "temp/verify-pv2/out/browser"
R = L.RAW
COL = ("Q1", "Q2", "Q3", "Q4")
REG = ("东区", "南区", "西区")
PROD = ("乙", "丙", "甲")


def matrix(rows):
    return {f"{g}|{q}": sum(r[3] for r in rows if r[1] == g and r[0] == q) for g in REG for q in COL} | {
        f"总计|{q}": sum(r[3] for r in rows if r[0] == q) for q in COL
    }


def by_product(rows):
    return {p: sum(r[3] for r in rows if r[2] == p) for p in PROD}


def cnt_by_region(rows):
    return {g: sum(1 for r in rows if r[1] == g) for g in REG} | {"总计": len(rows)}


def dict_p1(g):
    cols = [str(x) for x in g[1][1:]]
    return {f"{row[0]}|{c}": "" if row[1 + ci] is None else str(row[1 + ci]) for row in g[2:] if row and row[0] not in (None, "") for ci, c in enumerate(cols)}


def dict_flat(g):
    return {str(r[0]): "" if r[1] is None else str(r[1]) for r in g[1:] if r and r[0] not in (None, "")}


def diff(d, exp):
    return {k: (v, exp[k]) for k, v in d.items() if k in exp and v != str(exp[k])}


def json_und(s):
    try:
        return int(s.split('"undos":')[1].split(",")[0])
    except Exception:
        return -99


rig = L.Rig()
try:
    r = rig.run(r"""
      const names = () => wb().getSheets().map(s => s.getSheetName()).join(',');
      // ---- 文档 A：建两张会话表 → 保存（产物 = 自造的导入透视表文件）----
      const ws = await freshDoc('验收-刷新A.xlsx');
      const ref = await fillData(ws);
      const srcName = ws.getSheetName();
      const a1 = await S.runTask('pivot-create', { sheet: srcName, range: ref, rows: ['区域'], cols: ['季度'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc Imported1' });
      await sleep(500);
      const a2 = await S.runTask('pivot-create', { sheet: srcName, range: ref, rows: ['产品'], values: [{ field: '销售额', agg: 'sum' }], name: 'Acc Imported2' });
      await sleep(500);
      const savedA = await saveB64();
      // ---- 文档 B：打开保存产物（两张都是导入透视表）+ 再建一张会话表 ----
      const bin = atob(savedA.bytes); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const snapB = await S.xlsxToSnapshot(u8.buffer);
      await S.loadSnapshot(snapB, '验收-刷新B.xlsx', null);
      await sleep(1800);
      const notice = document.querySelector('.pivot-notice');
      const noticeText = notice?.textContent ?? '';
      const noticeBtns = [...(notice?.querySelectorAll('button') ?? [])].map(b => (b.getAttribute('class') || '') + ':' + b.textContent);
      const s3 = await S.runTask('pivot-create', { sheet: srcName, range: ref, rows: ['区域'], values: [{ field: '销售额', agg: 'count' }], name: 'Acc Session3' });
      await sleep(600);
      const imp1 = wb().getSheetByName('数据透视表'), imp2 = wb().getSheetByName('数据透视表_1'), ses3 = wb().getSheetByName(s3.sheet);
      wb().setActiveSheet(sh(srcName)); await sleep(400);
      const before = { p1: gridOf(imp1, 0, 0, 6, 6), p2: gridOf(imp2, 0, 0, 5, 2), p3: gridOf(ses3, 0, 0, 5, 2) };
      // 改源：D2 120→220、D11 205→305（两次编辑 = 两个撤销步）
      const src = sh(srcName);
      src.getRange('D2').setValue(220); await sleep(250);
      src.getRange('D11').setValue(305); await sleep(350);
      const st0 = JSON.stringify(window.__SHEETPI_DAILY__.undoRedoStatus());
      // 点提示条「刷新」（全部刷新）
      document.querySelector('.pivot-notice .pivot-refresh-btn')?.click();
      const toast = await waitToast('已按当前数据刷新', 40);
      await sleep(500);
      const st1 = JSON.stringify(window.__SHEETPI_DAILY__.undoRedoStatus());
      const after = { p1: gridOf(imp1, 0, 0, 6, 6), p2: gridOf(imp2, 0, 0, 5, 2), p3: gridOf(ses3, 0, 0, 5, 2) };
      const dirty = S.docs().find(d => d.name === '验收-刷新B.xlsx')?.dirty ?? null;
      await undo();
      const st2 = JSON.stringify(window.__SHEETPI_DAILY__.undoRedoStatus());
      const undone = { p1: gridOf(imp1, 0, 0, 6, 6), p2: gridOf(imp2, 0, 0, 5, 2), p3: gridOf(ses3, 0, 0, 5, 2), d2: sh(srcName).getRange('D2').getValue(), d11: sh(srcName).getRange('D11').getValue() };
      await redo();
      const redone = { p1: gridOf(imp1, 0, 0, 6, 6), p2: gridOf(imp2, 0, 0, 5, 2), p3: gridOf(ses3, 0, 0, 5, 2) };
      return out({ names: names(), savedDialogs: savedA.dialogs, savedToasts: savedA.toasts, noticeText, noticeBtns, toast, st0, st1, st2, dirty,
                   before, after, undone, redone, sheets: [imp1.getSheetName(), imp2.getSheetName(), ses3.getSheetName()], fileB64: savedA.bytes });
    """)
    # 改源：第 1 行销售额 120→220、第 10 行 205→305（只动销售额列）
    R2 = [r[:3] + ((220 if i == 0 else 305 if i == 9 else r[3]),) + r[4:] for i, r in enumerate(R)]
    e_old1, e_new1 = matrix(R), matrix(R2)
    e_old2, e_new2 = by_product(R), by_product(R2)
    e_old3, e_new3 = cnt_by_region(R), cnt_by_region(R2)
    L.check("2 个数据透视表" in r["noticeText"] and "刷新" in r["noticeText"], f"文档 B：提示条出现并带刷新指引（{r['noticeText'][:90]!r}）")
    L.check(any("pivot-refresh-btn" in b for b in r["noticeBtns"]), f"提示条带「刷新」按钮（按钮：{r['noticeBtns']}）")
    b = r["before"]
    L.check(not diff(dict_p1(b["p1"]), e_old1) and not diff(dict_flat(b["p2"]), e_old2) and not diff(dict_flat(b["p3"]), e_old3), f"刷新前三张表静态区 = oracle（表1 {dict_p1(b['p1'])} / 表3 {dict_flat(b['p3'])}）")
    L.check("已按当前数据刷新 3 张透视表" in r["toast"], f"toast：{r['toast'][:120]!r}")
    a = r["after"]
    L.check(not diff(dict_p1(a["p1"]), e_new1), f"导入表1 刷新后 = 改源 oracle（不符：{diff(dict_p1(a['p1']), e_new1)}）")
    L.check(not diff(dict_flat(a["p2"]), e_new2), f"导入表2 刷新后 = 改源 oracle（不符：{diff(dict_flat(a['p2']), e_new2)}）")
    L.check(not diff(dict_flat(a["p3"]), e_new3), f"会话表3 刷新后计数不变（不符：{diff(dict_flat(a['p3']), e_new3)}）")
    L.check(json_und(r["st1"]) == json_und(r["st0"]) + 1, f"一次刷新 = 一个撤销步（undos {r['st0']} → {r['st1']}）")
    L.check(r["dirty"] is True, f"刷新后文档标脏（dirty={r['dirty']}）")
    u = r["undone"]
    L.check(not diff(dict_p1(u["p1"]), e_old1) and not diff(dict_flat(u["p2"]), e_old2), f"撤销一步：两张导入表回旧静态区（不符：{diff(dict_p1(u['p1']), e_old1)} {diff(dict_flat(u['p2']), e_old2)}）")
    L.check(u["d2"] == 220 and u["d11"] == 305, f"撤销只撤刷新：源数据的两处改动仍在（D2={u['d2']} D11={u['d11']}）")
    rd = r["redone"]
    L.check(not diff(dict_p1(rd["p1"]), e_new1) and not diff(dict_flat(rd["p2"]), e_new2), "重做：两张导入表回到刷新后的值")
    print("导入表1 刷新后：", dict_p1(a["p1"]))
    path, n = L.save_bytes(os.path.join(OUT, "s1-imported-source.xlsx"), r["fileB64"])
    L.check(n > 5000, f"自造的导入透视表源文件留存 {n} 字节 → {path}（保存对话框 {r['savedDialogs']} / toast {r['savedToasts']}）")
    okc, fails = L.summary("s1 提示条刷新")
    sys.exit(1 if fails else 0)
finally:
    rig.close()
