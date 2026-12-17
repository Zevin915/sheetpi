#!/bin/zsh
# 透视 v2 独立验收探针全量跑（在 worktree 根目录执行；先起 dev server 并导出 SHEETPI_URL）。
# 顺序有依赖：s1 产出 s1-imported-source.xlsx 供 s7 / s7b 使用。
# 约定：标着【发现 Yx / R1 / R2】的 FAIL 行是验收发现——修复后应翻绿；其余 FAIL 是环境问题（端口 / 夹具 / dev server 未预热）。
# s7b 的「(d) 失败后表未被改动」是按 Y1 修复前的 bug 行为写的前提断言，Y1 修好后必然 FAIL（与【发现 Y1】那条互斥）。
cd "${0:a:h:h:h:h}" || exit 1
OUT=temp/verify-pv2/logs
mkdir -p $OUT
TSX=(node node_modules/tsx/dist/cli.mjs)
P=audit-tools/probes/pv2-accept
run() { name=$1; shift; "$@" > $OUT/$name.log 2>&1; echo "$name exit=$? | $(grep -c '^ok' $OUT/$name.log) ok / $(grep -c '^FAIL' $OUT/$name.log) FAIL"; }
run probe-a "${TSX[@]}" $P/probe-a-filter-calc.ts
run probe-b-gen "${TSX[@]}" $P/probe-b-fieldspace.ts
run probe-b-check python3 $P/probe-b-check.py
run s11_date_bridge node node_modules/tsx/dist/cli.mjs $P/s11_date_bridge.ts
# 终验（补修②）：日期标签互认的边界——纯函数 + 浏览器端到端（s13 自带数据，不依赖 s1 产物）
run s12_date_pairing "${TSX[@]}" $P/s12_date_pairing.ts
# 终验复核（补修③）：列口径来源 / 12 小时制 / 导入分支失效选中项（s15 自带数据；s16 用 s15 的产物，必须排在 s15 后面）
run s14_dm_order "${TSX[@]}" $P/s14_dm_order.ts
for s in s0_smoke s1_notice_refresh s2_panel_respec s3_page_filter s4_grouping s5_calc_field s6_cross_stack s6a_stack3 s7_multi_imported s7b_imported_twice s8_undo_chain s9_misc s9b_misc_extra s10_reverify s13_date_pairing s15_dm_reseed s16_dm_paths; do
  run $s /usr/bin/python3 $P/$s.py
done
echo DONE
