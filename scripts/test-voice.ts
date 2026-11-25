// 语音助手纯函数测试：确认判定（classifyVoiceConfirm，审计 5.1）+ 自动对话最低限度过滤（isVoiceNoise，审计 5.7/O3）
// 运行：pnpm tsx scripts/test-voice.ts
import { classifyVoiceConfirm } from "../src/agent";
import { isVoiceNoise } from "../src/voiceGateway";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}

// ---- 5.1：确认/取消/无法判断（与探针 V5 的六句话一致）----
assert(classifyVoiceConfirm("确定") === "confirm", "确认：确定 → confirm");
assert(classifyVoiceConfirm("可以") === "confirm", "确认：可以 → confirm");
assert(classifyVoiceConfirm("不确定") === "cancel", "取消：不确定 → cancel（否定优先）");
assert(classifyVoiceConfirm("不可以") === "cancel", "取消：不可以 → cancel");
assert(classifyVoiceConfirm("好像不对") === "cancel", "取消：好像不对 → cancel");
assert(classifyVoiceConfirm("再想想，不好说") === "cancel", "取消：再想想，不好说 → cancel");
assert(classifyVoiceConfirm("今天中午吃什么") === "unclear", "无法判断：无关句子 → unclear");
assert(classifyVoiceConfirm("") === "unclear", "无法判断：空 → unclear");

// ---- O3：自动对话最低限度过滤 ----
// 空白 / 纯标点
assert(isVoiceNoise("") === true, "过滤：空白 → 不发送");
assert(isVoiceNoise("   ") === true, "过滤：空格 → 不发送");
assert(isVoiceNoise("。。。！？") === true, "过滤：纯标点 → 不发送");
// 只有语气词
for (const t of ["嗯", "啊", "哦", "呃", "那个", "就是", "嗯嗯啊啊", "那个…就是……", "哦。嗯，那个"]) {
  assert(isVoiceNoise(t) === true, `过滤：纯语气词「${t}」→ 不发送`);
}
// 只有唤醒词
for (const t of ["呱呱", "呱呱。", " 呱呱 "] as string[]) {
  assert(isVoiceNoise(t, "呱呱") === true, `过滤：只有唤醒词「${t.trim()}」→ 不发送`);
}
assert(isVoiceNoise("哇哇。", "哇哇") === true, "过滤：只有自定义唤醒词 → 不发送");
// 正常指令不受影响
for (const t of ["帮我冻结表头", "描述统计当前表", "就是，帮我冻结表头", "给表头换个样式", "1"]) {
  assert(isVoiceNoise(t, "呱呱") === false, `放行：正常指令「${t}」→ 发送`);
}
// 唤醒词 + 指令放行
assert(isVoiceNoise("呱呱，帮我冻结表头", "呱呱") === false, "放行：唤醒词+指令 → 发送");

console.log(`\n===== 结果：${ok} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
