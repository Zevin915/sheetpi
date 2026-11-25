#!/bin/bash
# 用 LibreOffice（无头模式，不弹窗口）把 xlsx 转成 CSV，查看一个真实表格软件读出的“显示值”。
# 典型用途：核对日期有没有被移动、数字格式显示成什么。只导出第一张工作表。
# 用法（任意目录）：bash audit-tools/office/lo_csv.sh a.xlsx [b.xlsx ...]
# 输出：audit-tools/.work/office/lo-out/<同名>.csv（转完会直接打印出来）
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$HERE/../.work/office"
OUT="$WORK/lo-out"
mkdir -p "$OUT"
SOFFICE="${SHEETX_SOFFICE:-/Applications/LibreOffice.app/Contents/MacOS/soffice}"
[ -x "$SOFFICE" ] || { echo "未找到 LibreOffice：$SOFFICE（可用环境变量 SHEETX_SOFFICE 指定 soffice 路径）"; exit 1; }
[ $# -gt 0 ] || { echo "用法：bash audit-tools/office/lo_csv.sh a.xlsx [b.xlsx ...]"; exit 1; }
"$SOFFICE" --headless "-env:UserInstallation=file://$WORK/lo-profile" --convert-to csv --outdir "$OUT" "$@" 2>&1 | grep -v "Task policy" || true
for f in "$@"; do
  n="$(basename "${f%.*}").csv"
  if [ -f "$OUT/$n" ]; then echo "--- $n ---"; cat "$OUT/$n"; echo; else echo "--- $n：转换失败 ---"; fi
done
