// 语音选项匹配的双语回归：英文序号（the second one / option two / number 3）与中文序号都选中对应项。
// 运行：pnpm exec tsx scripts/test-voice-lang.ts
import { matchVoiceOption } from "../src/agent";
const opts = ["按区域汇总金额", "按月份汇总", "插入柱状图", "描述统计"];
let ok = 0; const bad: string[] = [];
const ck = (c: boolean, m: string) => { if (c) { ok++; console.log("ok:   " + m); } else { bad.push(m); console.log("FAIL: " + m); } };
// 英文序号
for (const [say, want] of [
  ["the second one", 1], ["second", 1], ["option two", 1], ["number 3", 2], ["2", 1],
  ["the third one", 2], ["first", 0], ["I want the second one", 1], ["choose option 4", 3],
] as [string, number][]) {
  const got = matchVoiceOption(say, opts);
  ck(got === opts[want], `"${say}" → ${want + 1}（实际 ${got ? opts.indexOf(got) + 1 : "未命中"}）`);
}
// 中文序号（原有能力不能被破坏）
for (const [say, want] of [["第二个", 1], ["选 2", 1], ["我要第二个吧", 1], ["第一个", 0]] as [string, number][]) {
  const got = matchVoiceOption(say, opts);
  ck(got === opts[want], `中文"${say}" → ${want + 1}（实际 ${got ? opts.indexOf(got) + 1 : "未命中"}）`);
}
// 整句 / 子串仍可用
ck(matchVoiceOption("按月份汇总", opts) === opts[1], "中文整句匹配仍可用");
ck(matchVoiceOption("随便聊聊", opts) === null, "无关内容不误命中");
console.log(`\n===== 语音选项匹配：${ok} 通过，${bad.length} 失败 =====`);
if (bad.length) process.exit(1);
