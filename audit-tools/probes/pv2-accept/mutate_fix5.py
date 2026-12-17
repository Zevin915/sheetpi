#!/usr/bin/env python3
"""终验复核变异抽查（补修⑤）：补修⑤新线的变异：git archive 导出副本，各回退一处修复，跑 test-pivot-create 看是否变红。
用法（worktree 根目录）：/usr/bin/python3 audit-tools/probes/pv2-accept/mutate_fix5.py
注意：public/test-assets/ 不入库，副本里要先拷夹具，否则套件一上来就报「夹具目录存在」并提前抛错；
套件的 assert 一抛就中止，所以 FAIL 行数是下界。结果写 temp/verify-pv2/logs/mut-fix5/summary.txt。
"""
import os, re, shutil, subprocess, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
BASE = os.path.join(tempfile.gettempdir(), "pv2-accept-mut5")
OUT = os.path.join(ROOT, "temp/verify-pv2/logs/mut-fix5")
os.makedirs(OUT, exist_ok=True)
MUTS = [
    ("M5a-attach-render-no-orders", "src/pivot/pivotStore.ts",
     '        specForAttach,\n        typedGrid.grid,\n        { ...(Object.keys(typedGrid.dateOrders).length ? { dateOrders: typedGrid.dateOrders } : {}) },',
     '        specForAttach,\n        typedGrid.grid,\n        {},',
     "保存链路 attachCreatedPivots 重算不带口径（Z7 的主修）"),
    ("M5b-dropcheck-render-no-orders", "src/pivot/pivotStore.ts",
     '        { ...spec, host: { ...spec.host, sheet: String(hostSheet.name) } },\n        typedGrid.grid,\n        { ...(Object.keys(typedGrid.dateOrders).length ? { dateOrders: typedGrid.dateOrders } : {}) },',
     '        { ...spec, host: { ...spec.host, sheet: String(hostSheet.name) } },\n        typedGrid.grid,\n        {},',
     "摘旧预检 dropReplacedImportedTables 重算不带口径"),
    ("M5c-normalize-drops-orders", "src/pivot/pivotStore.ts",
     '  : { grid: read.grid, dateOrders: read.dateOrders ?? {} };',
     '  : { grid: read.grid, dateOrders: {} };',
     "normalizeGridRead 把注入口带的口径丢掉"),
    ("M5d-draft-preview-no-orders", "src/modals/PivotZoneEditor.tsx",
     'return renderPivotFromGrid(spec, grid, { lang, ...(dateOrders && Object.keys(dateOrders).length ? { dateOrders } : {}) });',
     'return renderPivotFromGrid(spec, grid, { lang });',
     "预览（usePivotDraftState）不带口径（Z8 的主修）"),
    ("M5e-imported-panel-no-orders", "src/App.tsx",
     '        dateOrders: importedDateOrders,\n',
     '        ...({} as Record<string, never>),\n',
     "导入表字段面板数据不带口径"),
    ("M5f-session-panel-no-orders", "src/App.tsx",
     '        dateOrders: sessionDateOrders,\n',
     '        ...({} as Record<string, never>),\n',
     "会话表字段面板数据不带口径"),
    ("M5g-typed-snapshot-drops-orders", "src/pivot/pivotStore.ts",
     '        row[c] = excelSerialToIsoStamp(v) ?? v;\n      }\n    }\n  }\n  return { grid, dateCols, dateOrders };',
     '        row[c] = excelSerialToIsoStamp(v) ?? v;\n      }\n    }\n  }\n  return { grid, dateCols, dateOrders: {} };',
     "typedSnapshotGrid 不回报列口径（保存侧口径的来源）"),
    ("M5h-wizard-source-no-orders", "src/features/pivotWizard.ts",
     '    setPivotSource({ sheet: sheetName, ref, grid, ...(Object.keys(src.dateOrders).length ? { dateOrders: src.dateOrders } : {}) });',
     '    setPivotSource({ sheet: sheetName, ref, grid });',
     "创建弹窗的源状态不带口径"),
]
summary = []
for name, rel, old, new, note in MUTS:
    d = os.path.join(BASE, name)
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    subprocess.run(f"git -C {ROOT.replace(chr(92), '/')} archive HEAD | tar -x -C {d.replace(chr(92), '/')}", shell=True, check=True)
    try:
        os.symlink(os.path.join(ROOT, "node_modules"), os.path.join(d, "node_modules"))
    except OSError:
        # Windows without symlink privilege: directory junction
        subprocess.run(["cmd", "/c", "mklink", "/J", os.path.join(d, "node_modules"), os.path.join(ROOT, "node_modules")], check=True, capture_output=True)
    # 夹具不入库（public/test-assets/ 整个目录）：从 worktree 拷过来，否则套件一上来就报「夹具目录存在」并中途抛错
    shutil.copytree(os.path.join(ROOT, "public/test-assets"), os.path.join(d, "public/test-assets"))
    p = os.path.join(d, rel)
    s = open(p, encoding="utf-8").read()
    n = s.count(old)
    if n != 1:
        summary.append(f"{name}: 变异点出现 {n} 次（应 1）—— 未执行")
        continue
    open(p, "w", encoding="utf-8").write(s.replace(old, new))
    t0 = time.time()
    r = subprocess.run(["node", "node_modules/tsx/dist/cli.mjs", "scripts/test-pivot-create.ts"], cwd=d, capture_output=True, text=True)
    log = r.stdout + r.stderr
    open(os.path.join(OUT, name + ".log"), "w").write(log)
    last = [l for l in log.splitlines() if l.strip()][-1]
    fails = [l for l in log.splitlines() if l.startswith("FAIL")]
    state = "变异存活（套件全绿）" if r.returncode == 0 else "套件变红（assert 一抛就中止，FAIL 行数是下界）"
    summary.append(f"{name}（{note}）exit={r.returncode} | {last[:110]} | {len(fails)} 条 FAIL 行 | {state} | {time.time() - t0:.0f}s")
    for l in fails[:12]:
        summary.append(f"    {l[:170]}")
open(os.path.join(OUT, "summary.txt"), "w").write("\n".join(summary) + "\n")
print("\n".join(summary))
