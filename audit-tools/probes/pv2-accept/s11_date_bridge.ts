/**
 * 最终复验探针（纯函数）：Y2 日期桥 `pivotLabelMatchesItem` 对各种日期显示格式的对认。
 * 写出器按 (共享项文本, 选中/基准标签) 调用它；保存链路的日期共享项是快照里的序列数文本（如 "46027"），
 * 标签是面板读源的显示文本。期望：同一个日期的任何显示格式都应对得上序列数共享项。
 * 用法：node node_modules/tsx/dist/cli.mjs audit-tools/probes/pv2-accept/s11_date_bridge.ts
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
  ["1/5/2026", "m/d/yyyy"],
  ["5/1/2026", "d/m/yyyy"],
  ["1月5日", 'm"月"d"日"'],
  ["2026-01-05 00:00", "yyyy-mm-dd hh:mm"],
];
for (const [want, note] of sameDay) {
  const hit = pivotLabelMatchesItem(serial, want);
  check(hit, `序列数共享项 ${serial} ↔ 显示文本 ${JSON.stringify(want)}（${note}）应判为同一个日期 —— 【发现 R2】日期桥只认 ISO 显示文本`);
}
check(pivotLabelMatchesItem(serial + ".5", "2026-01-05"), "带时间的序列数（46027.5）按日粒度对上 2026-01-05");
check(!pivotLabelMatchesItem(serial, "2026-01-06"), "不同日期不应对上");
check(pivotLabelMatchesItem("Q1", "Q1") && pivotLabelMatchesItem("120", "120"), "普通文本 / 数值的精确相等不受影响");
check(!pivotLabelMatchesItem("120", "46027") && !pivotLabelMatchesItem("46027", "120"), "不同的数不应对上");
check(excelSerialToIso(Number(serial)) === "2026-01-05", "excelSerialToIso(46027) = 2026-01-05");
check(dateLabelToIso("2026-13-01") === null && dateLabelToIso("2026") === null, "非法 / 不完整的日期文本返回 null");
console.log(`\ns11 日期桥格式矩阵：${ok} 通过 / ${bad} 失败`);
if (bad) process.exit(1);
