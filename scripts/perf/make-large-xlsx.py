#!/usr/bin/env python3
"""生成压测用 xlsx：固定列结构，constant_memory 流式写入。

用法：
  python3 scripts/perf/make-large-xlsx.py --rows 100000 --cols 8
默认写 public/test-assets/perf-<rows>x<cols>.xlsx（该目录被 gitignore）。
"""
import argparse, os, time
import xlsxwriter

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--rows", type=int, default=100_000)
    ap.add_argument("--cols", type=int, default=8)
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    cols = max(2, args.cols)
    out = args.out or f"public/test-assets/perf-{args.rows}x{cols}.xlsx"
    os.makedirs(os.path.dirname(out), exist_ok=True)
    t0 = time.time()
    wb = xlsxwriter.Workbook(out, {"constant_memory": True, "strings_to_numbers": False})
    ws = wb.add_worksheet("数据")
    header = ["编号", "日期", "地区", "类别", "数量", "金额", "状态", "备注"][:cols]
    if cols > 8:
        header += [f"指标{i + 1}" for i in range(cols - 8)]
    ws.write_row(0, 0, header)
    fmt = wb.add_format({"num_format": "#,##0.00"})
    regions = ["北京", "上海", "广州", "深圳", "杭州", "成都"]
    cats = ["A", "B", "C", "D", "E"]
    for r in range(1, args.rows + 1):
        vals = [
            f"R{r:07d}", f"2026-{(r % 12) + 1:02d}-{(r % 28) + 1:02d}",
            regions[r % len(regions)], cats[r % len(cats)],
            r % 1000, round((r % 10000) * 1.25, 2),
            "完成" if r % 3 else "待处理", f"备注-{r % 50}",
        ]
        if cols > 8:
            vals += [round((r * (i + 1)) % 100000 / 7, 2) for i in range(cols - 8)]
        ws.write_row(r, 0, vals[:cols])
    wb.close()
    ms = int((time.time() - t0) * 1000)
    print(f"wrote {out} rows={args.rows} cols={cols} size={os.path.getsize(out)} time_ms={ms}")

if __name__ == "__main__":
    main()
