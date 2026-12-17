#!/usr/bin/env python3
"""终验复核变异抽查（补修④）：六条老变异 + 补修④新线的调用点变异：git archive 导出副本，各回退一处修复，跑 test-pivot-create 看是否变红。
用法（worktree 根目录）：/usr/bin/python3 audit-tools/probes/pv2-accept/mutate_fix4.py
注意：public/test-assets/ 不入库，副本里要先拷夹具，否则套件一上来就报「夹具目录存在」并提前抛错；
套件的 assert 一抛就中止，所以 FAIL 行数是下界。结果写 temp/verify-pv2/logs/mut-fix4/summary.txt。
"""
import os, re, shutil, subprocess, sys, tempfile, time
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
BASE = os.path.join(tempfile.gettempdir(), "pv2-accept-mut4")
OUT = os.path.join(ROOT, "temp/verify-pv2/logs/mut-fix4")
os.makedirs(OUT, exist_ok=True)
MUTS = [
    # ---- 补修④新线：三处调用点的接线（读源 → computeRefreshedPivot / renderPivotFromGrid 的 dateOrders）与探测 ----
    ("M4a-imported-refresh-no-orders", "src/pivot/pivotStore.ts",
     '        const { render } = renderPivotFromGrid(spec, grid, { lang, ...(Object.keys(dateOrders).length ? { dateOrders } : {}) });',
     '        const { render } = renderPivotFromGrid(spec, grid, { lang });',
     "refreshPivot 导入分支不带口径（Z5 的主现场）"),
    ("M4b-session-refresh-no-orders", "src/pivot/pivotStore.ts",
     '        const next = computeRefreshedPivot(def, grid, { lang, ...(Object.keys(dateOrders).length ? { dateOrders } : {}) });',
     '        const next = computeRefreshedPivot(def, grid, { lang });',
     "refreshPivot 会话分支不带口径"),
    ("M4c-respec-no-orders", "src/pivot/pivotStore.ts",
     '      grid,\n      { lang, ...(Object.keys(dateOrders).length ? { dateOrders } : {}) },\n    );',
     '      grid,\n      { lang },\n    );',
     "applyPivotRespec 不带口径"),
    ("M4d-probe-returns-empty", "src/pivot/pivotStore.ts",
     '  const out: Record<number, PivotDateOrder> = {};\n  const scanRows = Math.min(height - 1, 40);',
     '  const out: Record<number, PivotDateOrder> = {};\n  if (out) return out;\n  const scanRows = Math.min(height - 1, 40);',
     "读源探测（probeColumnDateOrders）恒回报空"),
    ("M4e-filter-ignores-orders", "src/pivot/compute.ts",
     'const order = options.dateOrders?.[col] ?? columnDateOrder(',
     'const order = columnDateOrder(',
     "页字段过滤不读 options.dateOrders"),
    ("M4f-base-ignores-orders", "src/pivot/compute.ts",
     'plan.baseOrder = options.dateOrders?.[bfCol] ?? columnDateOrder(',
     'plan.baseOrder = columnDateOrder(',
     "差异档基准不读 options.dateOrders"),
    ("M4g-sanitize-ignores-orders", "src/pivot/pivotStore.ts",
     'const order = dateOrders?.[colIdx] ?? columnDateOrder(labels);',
     'const order = columnDateOrder(labels);',
     "选中清洗不读 dateOrders"),
    ("M4h-refreshed-render-no-orders", "src/pivot/pivotStore.ts",
     'renderPivotFromGrid(spec, grid, { lang, ...(options.dateOrders ? { dateOrders: options.dateOrders } : {}) })',
     'renderPivotFromGrid(spec, grid, { lang })',
     "computeRefreshedPivot 不把口径转交给 render / compute"),
    ("M4i-fallback-back-to-40-strict", "src/pivot/compute.ts",
     '(\\d{4})(?:[ T]\\d{1,2}:\\d{2}.*)?$/;\n  for (let i = 0; i < values.length; i++) {',
     '(\\d{4})\\s*$/;\n  for (let i = 0; i < Math.min(values.length, 40); i++) {',
     "兜底扫描退回「只看前 40 个、年份后即结尾」"),

    ("M3a-ambiguous-double", "src/pivot/model.ts",
     '    else if (order === "dm") push({ y, m: b, d: a });\n    else push({ y, m: a, d: b });',
     '    else { push({ y, m: a, d: b }); push({ y, m: b, d: a }); }',
     "歧义分支改回双候选（补修方报告里的那条变异）"),
    ("M3b-noyear-numeric", "src/pivot/model.ts",
     '  m = /^(\\d{1,2})\\s*月\\s*(\\d{1,2})\\s*日?$/.exec(t);',
     '  m = /^(\\d{1,2})\\s*月\\s*(\\d{1,2})\\s*日?$/.exec(t) || /^(\\d{1,2})\\s*[-/.]\\s*(\\d{1,2})$/.exec(t);',
     "无年数字短标签（1.5 / 3-4）重新日期化（Z2 的修法回退）"),
    ("M3c-time-ignored", "src/pivot/model.ts",
     '    (a.hh ?? 0) === (b.hh ?? 0) &&\n    (a.mm ?? 0) === (b.mm ?? 0) &&\n    (a.ss ?? 0) === (b.ss ?? 0)\n',
     '    true\n',
     "时刻不参与相等（Z3 匹配侧的修法回退）"),
    ("M3d-no-column-order", "src/pivot/compute.ts",
     'export function columnDateOrder(values: PivotCellValue[]): PivotDateOrder | undefined {\n',
     'export function columnDateOrder(values: PivotCellValue[]): PivotDateOrder | undefined {\n  return undefined;\n',
     "整列定口径（columnDateOrder）失效，compute 恒按缺省 m/d 读"),
    ("M3e-writer-ignore-orders", "src/pivot/xml.ts",
     '    sharedItems[fieldIdx]?.isDate ? options.dateOrders?.[fieldIdx] : undefined;',
     '    sharedItems[fieldIdx]?.isDate ? undefined : undefined;',
     "写出器不理会 dateOrders（d/m/yyyy 列的选中标签按缺省 m/d 取共享项）"),
    ("M3f-datetime-truncated", "src/pivot/pivotStore.ts",
     '        row[c] = excelSerialToIsoStamp(v) ?? v;',
     '        row[c] = ((excelSerialToIsoStamp(v) ?? "") .slice(0, 10) || v) as PivotCellValue;',
     "typed 快照网格的日期时间列重新按日截断（Z3 写出侧的修法回退）"),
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
