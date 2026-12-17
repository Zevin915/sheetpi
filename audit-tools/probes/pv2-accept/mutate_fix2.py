#!/usr/bin/env python3
"""终验变异抽查（补修②）：git archive 导出副本，各回退一处修复，跑 test-pivot-create 看是否变红。
用法（worktree 根目录）：/usr/bin/python3 audit-tools/probes/pv2-accept/mutate_fix2.py
注意：public/test-assets/ 不入库，副本里要先拷夹具，否则套件一上来就报「夹具目录存在」并提前抛错；
套件的 assert 一抛就中止，所以 FAIL 行数是下界。结果写 temp/verify-pv2/logs/mut/summary.txt。
"""
import os, re, shutil, subprocess, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
BASE = os.path.join(tempfile.gettempdir(), "pv2-accept-mut")
OUT = os.path.join(ROOT, "temp/verify-pv2/logs/mut")
os.makedirs(OUT, exist_ok=True)
MUTS = [
    ("M2a-bridge-exact", "src/pivot/model.ts",
     'export function pivotLabelMatchesItem(label: string, want: string): boolean {\n  if (label === want) return true;\n  const a = labelToDateParts(label);\n  if (a.length === 0) return false;\n  const b = labelToDateParts(want);\n  return a.some((pa) => b.some((pb) => sameDateParts(pa, pb)));\n}',
     'export function pivotLabelMatchesItem(label: string, want: string): boolean {\n  return label === want;\n}',
     "日期桥整体退回「只认精确相等」"),
    ("M2b-writer-no-datecols", "src/pivot/xml.ts",
     '  return options.dateCols && options.dateCols.length ? new Set(options.dateCols) : undefined;',
     '  return undefined;',
     "写出器日期分支短路（dateCols 永远为空）"),
    ("M2c-parse-no-normalize", "src/pivot/parse.ts",
     '      for (const it of sharedItems) {\n        if (it.kind === "d" && it.value !== undefined) {',
     '      for (const it of []) {\n        if (it.kind === "d" && it.value !== undefined) {',
     "解析日期归一短路（<d> 剥尾与 legacy <n>+14 换算都不做）"),
    ("M2d-compute-filter-exact", "src/pivot/compute.ts",
     '  if (Array.isArray(sel)) return sel.some((s) => pivotLabelMatchesItem(cell.label, s));\n  return pivotLabelMatchesItem(cell.label, sel);',
     '  if (Array.isArray(sel)) return sel.includes(cell.label);\n  return sel === cell.label;',
     "compute 页字段过滤退回全等"),
    ("MY3-keeparea-no-respeced", "src/pivot/pivotStore.ts",
     'const keepArea = def.origin === "imported" || def.respeced === true || pivotFilterSelectionActive(spec);',
     'const keepArea = def.origin === "imported" || pivotFilterSelectionActive(spec);',
     "keepArea 去掉 respeced（Y3 真牙）"),
]
summary = []
for name, rel, old, new, note in MUTS:
    d = os.path.join(BASE, name)
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    subprocess.run(f"git -C {ROOT} archive HEAD | tar -x -C {d}", shell=True, check=True)
    os.symlink(os.path.join(ROOT, "node_modules"), os.path.join(d, "node_modules"))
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
    aborted = not re.search(r"\d+ 通过 / \d+ 失败", last)  # 基线套件收尾是「N 通过 / 0 失败」；变异后 assert 抛错即中止
    summary.append(f"{name}（{note}）exit={r.returncode} | {last[:110]} | {len(fails)} 条 FAIL 行 | {'套件在首个抛错处中止' if aborted else '套件跑完'} | {time.time() - t0:.0f}s")
    for l in fails[:12]:
        summary.append(f"    {l[:170]}")
open(os.path.join(OUT, "summary.txt"), "w").write("\n".join(summary) + "\n")
print("\n".join(summary))
