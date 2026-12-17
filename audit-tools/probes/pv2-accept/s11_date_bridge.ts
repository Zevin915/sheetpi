/**
 * 最终复验探针（纯函数）：Y2 日期桥 `pivotLabelMatchesItem` 对各种日期显示格式的对认。
 * 写出器按 (共享项文本, 选中/基准标签) 调用它；保存链路的日期共享项是快照里的序列数文本（如 "46027"），
 * 标签是面板读源的显示文本。期望：同一个日期的任何显示格式都应对得上序列数共享项。
 * 用法：node node_modules/tsx/dist/cli.mjs audit-tools/probes/pv2-accept/s11_date_bridge.ts
 *
 * 终验注（补修②，2026-12-17）：矩阵里 "1/5/2026"（m/d/yyyy）与 "5/1/2026"（d/m/yyyy）两行曾要求「都 ↔ 46027 对认」，
 * 只能靠「两位都 ≤12 就给两个候选、任一对上即同日」满足；代价是同一列里互为镜像的两个日期被判成同一天——
 * 页字段筛选 / 差异档基准因此串线（终验 Z1），见 s12_date_pairing.ts 与 s13_date_pairing.py。
 *
 * 补修③注（2026-12-17，本文件按终验 §12.6-5 同步调整）：歧义双候选废除，改「按列口径单解」——
 * 缺省 m/d（月在先），dm 由调用方传列口径；镜像两行改成一正一反（仍 15 条检查，15/0 口径不变）；
 * 「46027.5 按日粒度对上日期」改为时刻语义（12:00 ≠ 无时刻的日期 ≡ 0 点，同时刻才对认）。
 */
import { dateLabelToIso, excelSerialToIso, pivotLabelMatchesItem } from "../../../src/pivot/model";

let ok = 0;
let bad = 0;
function check(cond: boolean, msg: string): void {
  if (cond) ok++;
  else {
    bad++;
    console.log("FAIL: " + msg);
  }
}

const serial = String(Math.round((Date.UTC(2026, 0, 5) - Date.UTC(1899, 11, 30)) / 86400000)); // 2026-01-05 = 46027
const sameDay = [
  ["2026-01-05", "yyyy-mm-dd（ISO）"],
  ["2026/1/5", "yyyy/m/d（中文环境默认短日期）"],
  ["2026/01/05", "yyyy/mm/dd"],
  ["2026.1.5", "yyyy.m.d"],
  ["2026年1月5日", 'yyyy"年"m"月"d"日"'],
  ["1/5/2026", "m/d/yyyy（缺省月在前口径 = 1 月 5 日）"],
  ["1月5日", 'm"月"d"日"（无年）'],
  ["2026-01-05 00:00", "yyyy-mm-dd hh:mm（零点 ≡ 日期）"],
];
for (const [want, note] of sameDay) {
  const hit = pivotLabelMatchesItem(serial, want);
  check(hit, `序列数共享项 ${serial} ↔ 显示文本 ${JSON.stringify(want)}（${note}）应判为同一个日期 —— 【发现 R2】日期桥只认 ISO 显示文本`);
}
check(!pivotLabelMatchesItem("5/1/2026", serial) && !pivotLabelMatchesItem(serial, "5/1/2026"), "补修③：m/d 口径下 5/1/2026 = 5 月 1 日，与 46027（1 月 5 日）不互认（镜像日期串线 = 终验 Z1，已收口）");
check(!pivotLabelMatchesItem(serial + ".5", "2026-01-05") && pivotLabelMatchesItem(serial + ".5", "2026-01-05 12:00"), "补修③：带时间的序列数（46027.5 = 12:00）只对同时刻，不按日粒度对上日期（终验 Z3 口径）");
check(!pivotLabelMatchesItem(serial, "2026-01-06"), "不同日期不应对上");
check(pivotLabelMatchesItem("Q1", "Q1") && pivotLabelMatchesItem("120", "120"), "普通文本 / 数值的精确相等不受影响");
check(!pivotLabelMatchesItem("120", "46027") && !pivotLabelMatchesItem("46027", "120"), "不同的数不应对上");
check(excelSerialToIso(Number(serial)) === "2026-01-05", "excelSerialToIso(46027) = 2026-01-05");
check(dateLabelToIso("2026-13-01") === null && dateLabelToIso("2026") === null, "非法 / 不完整的日期文本返回 null");
console.log(`\ns11 日期桥格式矩阵：${ok} 通过 / ${bad} 失败`);
if (bad) process.exit(1);
