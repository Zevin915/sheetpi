#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""冒烟：验证探针库本身可用（新文档 → 自造数据 → runTask 建会话透视表 → 读静态区 → 保存抓字节）。
用法：/usr/bin/python3 audit-tools/probes/pv2-accept/s0_smoke.py
"""
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import pvlib as L  # noqa: E402

OUT = "temp/verify-pv2/out/browser"
rig = L.Rig()
try:
    r = rig.run(r"""
      const ws = await freshDoc('冒烟.xlsx');
      const ref = await fillData(ws);
      const created = await S.runTask('pivot-create', { sheet: ws.getSheetName(), range: ref, rows: ['区域'], cols: ['季度'], values: [{ field: '销售额', agg: 'sum' }], name: 'PV Smoke' });
      await sleep(600);
      const ps = wb().getActiveSheet();
      const g = gridOf(ps, 0, 0, 8, 6);
      const saved = await saveB64();
      return out({ created, ref, sheet: ps.getSheetName(), grid: g, dialogs: saved.dialogs, toasts: saved.toasts, bytes: saved.bytes });
    """)
    L.check(r["created"].get("created") == "PV Smoke" or "PV" in str(r["created"]), f"runTask 建表返回：{str(r['created'])[:160]}")
    print("静态区：")
    for row in r["grid"]:
        print("   ", row)
    path, n = L.save_bytes(os.path.join(OUT, "smoke"), r["bytes"])
    L.check(n > 5000, f"保存抓到下载 {n} 字节 → {path}；对话框={r['dialogs']} toast={r['toasts']}")
finally:
    rig.close()
okc, fails = L.summary("s0 冒烟")
sys.exit(1 if fails else 0)
