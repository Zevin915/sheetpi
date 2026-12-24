// 语音助手纯函数测试：确认判定（classifyVoiceConfirm，审计 5.1）+ 自动对话最低限度过滤（isVoiceNoise，审计 5.7/O3）
// 运行：pnpm tsx scripts/test-voice.ts
import { classifyVoiceConfirm, matchVoiceOption } from "../src/agent";
import { gateRealtimeHeard, isVoiceNoise, collapseRepeat, matchWakeWord, parseWakeVariants, matchVoiceUiCommand } from "../src/voiceGateway";
import { listMemoryEntries, addMemoryEntry, removeMemoryEntry, voiceSettingsPatch, MEMORY_MAX_CHARS } from "../src/memoryTool";
import { matchByPinyin, correctByPinyin } from "../src/homophone";
import { cleanForSpeech, nextSpokenSentence, spokenSummary, SPEAK_MAX_CHARS, SPEAK_MAX_SENTENCES } from "../src/voiceSpeech";
import { readFileSync } from "node:fs";
import { VadSegmenter, BargeDetector, encodeWav, resampleLinear, vadThreshold, VAD_SILENCE_MS, VAD_MAX_SEGMENT_MS, VAD_MIN_SPEECH_MS, BARGE_SUSTAIN_MS, BARGE_THRESHOLD_GAIN } from "../src/voiceListener";

let ok = 0, fail = 0;
function assert(cond: any, msg: string) {
  if (cond) { ok++; console.log("ok:", msg); }
  else { fail++; console.error("FAIL:", msg); }
}

// ---- Ask3：语音面板口令（matchVoiceUiCommand，2026-12-24）----
assert(matchVoiceUiCommand("隐藏面板") === "hide", "面板口令：隐藏面板 → hide");
assert(matchVoiceUiCommand("收起面板") === "hide", "面板口令：收起面板 → hide");
assert(matchVoiceUiCommand("最小化面板吧") === "hide", "面板口令：最小化面板吧（口语尾缀）→ hide");
assert(matchVoiceUiCommand("展开面板") === "show", "面板口令：展开面板 → show");
assert(matchVoiceUiCommand("显示面板") === "show", "面板口令：显示面板 → show");
assert(matchVoiceUiCommand("打开面板。") === "show", "面板口令：打开面板。（标点剥离）→ show");
assert(matchVoiceUiCommand("Hide the panel") === "hide", "面板口令：hide the panel → hide");
assert(matchVoiceUiCommand("show panel") === "show", "面板口令：show panel → show");
assert(matchVoiceUiCommand("Hide voice panel, please") === "hide", "面板口令：please 尾缀 → hide");
assert(matchVoiceUiCommand("收起这个分组") === null, "非口令：真指令不误触发");
assert(matchVoiceUiCommand("隐藏 B 列") === null, "非口令：隐藏列不是面板口令");
assert(matchVoiceUiCommand("面板") === null, "非口令：只有「面板」两个字不算");
assert(matchVoiceUiCommand("") === null, "面板口令：空 → null");

// ---- Ask：实时对话唤醒门控（gateRealtimeHeard，2026-12-24）----
assert(gateRealtimeHeard("把 B 列求和", false, "呱呱", []).send && gateRealtimeHeard("把 B 列求和", false, "呱呱", []).text === "把 B 列求和", "门控关：原样放行");
assert(gateRealtimeHeard("呱呱，把 B 列求和", true, "呱呱", []).send && gateRealtimeHeard("呱呱，把 B 列求和", true, "呱呱", []).text === "把 B 列求和", "门控开+句首唤醒词：剥词发余下");
assert(gateRealtimeHeard("好的呱呱帮我排序", true, "呱呱", []).send && gateRealtimeHeard("好的呱呱帮我排序", true, "呱呱", []).text === "好的 帮我排序", "门控开+句中唤醒词：去掉出现、其余照发");
assert(gateRealtimeHeard("今天天气真好", true, "呱呱", []).send === false, "门控开+没叫唤醒词：丢弃（旁人闲聊）");
assert(gateRealtimeHeard("呱呱", true, "呱呱", []).send === false, "门控开+只叫名字：剥完为空 → 丢弃");
assert(gateRealtimeHeard("卦卦把 C 列求和", true, "呱呱", ["卦卦"]).send && gateRealtimeHeard("卦卦把 C 列求和", true, "呱呱", ["卦卦"]).text === "把 C 列求和", "门控开+同音变体：句首剥词放行");
assert(gateRealtimeHeard("呱把 D 列求和", true, "呱呱", []).send && gateRealtimeHeard("呱把 D 列求和", true, "呱呱", []).text === "把 D 列求和", "门控开+叠字塌缩单字：与唤醒模式同口径，单字也算（matchWakeWord 既有行为）");
assert(gateRealtimeHeard("呱呱帮我排序", true, "", []).send === true, "门控开但没设唤醒词：放行（无从门控）");

// ---- Ask：memory 工具纯逻辑（customInstructions 条目）----
assert(JSON.stringify(listMemoryEntries("第一条\n第二条\n")) === JSON.stringify(["第一条", "第二条"]), "memory：list 按行拆、去空行");
{
  const r = addMemoryEntry("已有条目", "以后汇报用万元");
  assert(r.ok && r.text === "已有条目\n以后汇报用万元", "memory：add 追加一条");
  const dup = addMemoryEntry("以后汇报用万元", "以后汇报用万元");
  assert(!dup.ok && dup.note, "memory：add 重复条目拒绝");
  const long = addMemoryEntry("".padEnd(MEMORY_MAX_CHARS, "记"), "超了");
  assert(!long.ok && long.note, "memory：add 超 500 字上限拒绝");
  const r2 = addMemoryEntry("第一条\n第二条", "第三条");
  const rm = removeMemoryEntry(r2.text, 2);
  assert(rm.ok && rm.removed === "第二条" && rm.text === "第一条\n第三条", "memory：remove 按编号删除");
  assert(!removeMemoryEntry(r2.text, 9).ok, "memory：remove 序号越界拒绝");
  assert(!removeMemoryEntry("", 1).ok, "memory：空列表 remove 拒绝");
}

// ---- Ask：voice_settings set 参数 → patch（纯函数）----
assert(voiceSettingsPatch({ realtimeRequireWake: true }).realtimeRequireWake === true, "voice_settings：boolean on");
assert(voiceSettingsPatch({ realtimeRequireWake: "off" }).realtimeRequireWake === false, "voice_settings：字符串 off → false");
assert(voiceSettingsPatch({ realtimeRequireWake: "开" }).realtimeRequireWake === true, "voice_settings：中文 开 → true");
{
  const p = voiceSettingsPatch({ wakeWord: "  小简  " });
  assert(p?.wakeWord === "小简", "voice_settings：wakeWord 去空白");
}
assert(voiceSettingsPatch({}) === null, "voice_settings：没有合法字段 → null");
assert(voiceSettingsPatch({ realtimeRequireWake: "maybe" }) === null, "voice_settings：非法值忽略 → null");


// ---- 5.1：确认/取消/无法判断（与探针 V5 的六句话一致）----
assert(classifyVoiceConfirm("确定") === "confirm", "确认：确定 → confirm");
assert(classifyVoiceConfirm("可以") === "confirm", "确认：可以 → confirm");
assert(classifyVoiceConfirm("不确定") === "cancel", "取消：不确定 → cancel（否定优先）");
assert(classifyVoiceConfirm("不可以") === "cancel", "取消：不可以 → cancel");
assert(classifyVoiceConfirm("好像不对") === "cancel", "取消：好像不对 → cancel");
assert(classifyVoiceConfirm("再想想，不好说") === "cancel", "取消：再想想，不好说 → cancel");
assert(classifyVoiceConfirm("今天中午吃什么") === "unclear", "无法判断：无关句子 → unclear");
assert(classifyVoiceConfirm("") === "unclear", "无法判断：空 → unclear");

// ---- 5.1b：英文确认词（Y5，2026-12-16 补）：英文界面用嘴确认 / 外部代理发「OK」过卡 ----
assert(classifyVoiceConfirm("OK") === "confirm", "英文确认：OK → confirm");
assert(classifyVoiceConfirm("okay!") === "confirm", "英文确认：okay! → confirm");
assert(classifyVoiceConfirm("yes") === "confirm", "英文确认：yes → confirm");
assert(classifyVoiceConfirm("Yes, please") === "confirm", "英文确认：Yes, please（归一化后整句）→ confirm");
assert(classifyVoiceConfirm("confirm") === "confirm", "英文确认：confirm → confirm");
assert(classifyVoiceConfirm("approve") === "confirm", "英文确认：approve → confirm");
assert(classifyVoiceConfirm("go ahead") === "confirm", "英文确认：go ahead → confirm");
assert(classifyVoiceConfirm("y") === "confirm", "英文确认：单字母 y → confirm");
assert(classifyVoiceConfirm("no") === "cancel", "英文取消：no → cancel");
assert(classifyVoiceConfirm("nope") === "cancel", "英文取消：nope → cancel");
assert(classifyVoiceConfirm("cancel it") === "cancel", "英文取消：cancel it（子串兜住）→ cancel");
assert(classifyVoiceConfirm("stop") === "cancel", "英文取消：stop → cancel");
assert(classifyVoiceConfirm("not sure") === "cancel", "英文取消：not sure → cancel");
assert(classifyVoiceConfirm("maybe") === "unclear", "英文无法判断：maybe → unclear");
assert(classifyVoiceConfirm("please write it") === "unclear", "英文无法判断：普通请求句 → unclear（确认词要整句）");

// ---- 语音选择判定（matchVoiceOption，2026-11-30 用户实测“一直等待我选择”）----
// 真人不会一字不差念整句选项：序号前后带口语（选 / 我要 / 就 / 吧），或者说选项里的关键片段。
// 之前只认“2”“第二个”“第2个”这种裸序号，其他说法被静默吞掉（busy 期间 send 直接 return），界面一直停在“等待确认”。
{
  const opts = ["在这张 aging_831 表里补充列（如合计、占比等），我先说明口径", "按资产大类/账龄段汇总算好金额，填到新汇总表", "我手上有数据，要粘贴/导入到这张表", "检查表里哪些格子是空的，补上空值"];
  const pick = (i: number | null) => (i == null ? null : opts[i - 1]);
  const say = (t: string, want: number | null, why: string) => assert(matchVoiceOption(t, opts) === pick(want), `语音选择：${JSON.stringify(t)} → ${want == null ? "判断不了" : "第 " + want + " 项"}（${why}）`);
  say("2", 2, "裸数字"); say("第二个", 2, "中文序号"); say("选第二个", 2, "带“选”"); say("我要第二个", 2, "带“我要”");
  say("第二个吧", 2, "带语气词"); say("就第二个", 2, "带“就”"); say("选2", 2, "选+数字"); say("第2个", 2, "第+数字+个");
  say("就选第一个", 1, "就选+第一"); say("用第二个", 2, "用+序号"); say("走第四个", 4, "走+序号"); say("四", 4, "单个中文数字");
  say("第四个", 4, "第四项"); say("第一个", 1, "第一项"); say("两", 2, "“两”= 第二");
  say("按资产大类", 2, "选项关键片段"); say("按资产大类汇总", 2, "片段+虚词"); say("资产大类账龄段汇总", 2, "去掉斜杠的片段");
  say("按资产大类/账龄段汇总算好金额，填到新汇总表", 2, "整句");
  say("我手上有数据", 3, "第三项开头"); say("导入数据", 3, "第三项片段"); say("我手上有数据要导入", 3, "第三项片段拼接");
  say("检查空值", 4, "第四项片段"); say("哪些格子是空的", 4, "第四项片段"); say("补上空值", 4, "第四项结尾");
  say("补充列", 1, "第一项片段"); say("合计占比", 1, "第一项括号里的词"); say("说明口径", 1, "第一项结尾");
  say("最后一个", null, "没有这个说法 → 判断不了"); say("取消", null, "取消不是选项"); say("等一下", null, "犹豫不是选项");
  say("嗯", null, "语气词"); say("你好", null, "无关的话");
  assert(matchVoiceOption("1", []) === null, "语音选择：没有选项时返回 null");
}

// ---- 近音纠正（matchByPinyin / correctByPinyin，2026-12-03 用户实测：语音把“账龄段”写成“藏林段 / 降临段”）----
{
  const cols = ["账龄段", "资产大类", "本金", "余额", "利率", "逾期天数", "客户名称"];
  const top = (q: string) => matchByPinyin(q, cols)[0]?.name ?? null;
  assert(top("藏林段") === "账龄段", "近音：藏林段 → 账龄段（声母 zh/c、韵母 ang/ang…）");
  assert(top("降临段") === "账龄段", "近音：降临段 → 账龄段（zh↔j、ang↔iang、in↔ing）");
  assert(top("账零段") === "账龄段", "近音：账零段 → 账龄段（ling↔ling 同音不同字）");
  assert(top("资重大类") === "资产大类", "近音：资重大类 → 资产大类（chan↔zha）");
  assert(top("本金") === "本金" && matchByPinyin("本金", cols)[0].score === 1, "近音：本来就对的也命中，满分");
  assert(top("客户") === "客户名称", "近音：说短了（客户）也能对上客户名称");
  assert(matchByPinyin("你好", cols).length === 0, "近音：无关词不乱命中");
  assert(matchByPinyin("北京", cols).length === 0, "近音：北京 不命中任何字段");
  assert(matchByPinyin("逾期天书", cols)[0]?.name === "逾期天数", "近音：逾期天书 → 逾期天数（shu 同音）");
  const c1 = correctByPinyin("把藏林段按余额汇总", cols);
  assert(c1.text === "把账龄段按余额汇总" && c1.fixes.length === 1, "近音：整句纠正 藏林段→账龄段，其余不动");
  const c2 = correctByPinyin("按账龄段汇总", cols);
  assert(c2.text === "按账龄段汇总" && c2.fixes.length === 0, "近音：本来就对的不改");
  const c3 = correctByPinyin("降临段的余额", cols);
  assert(c3.text === "账龄段的余额", "近音：整句纠正 降临段→账龄段");
}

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


// ---- 页面内的语音监听（取代浏览器自带识别）：断句器是纯逻辑，这里把边界情况测全 ----
const RATE = 16000;
const pcm = (ms: number, amp: number) => { const n = Math.round(RATE * ms / 1000); const a = new Int16Array(n); for (let i = 0; i < n; i++) a[i] = ((i * 7919) % 2 ? 1 : -1) * amp; return a; };
const silence = (ms: number) => pcm(ms, 0);
const speech = (ms: number) => pcm(ms, 6000);
/** 把若干段音频按指定帧长喂给断句器，收集交出来的段 */
const run = (seg: VadSegmenter, parts: Int16Array[], frameMs = 40) => {
  const out: Int16Array[] = [];
  let hold: Int16Array[] = [];
  const frame = Math.round(RATE * frameMs / 1000);
  for (const part of parts) {
    hold.push(part);
    for (;;) {
      const total = hold.reduce((n, x) => n + x.length, 0);
      if (total < frame) break;
      const buf = new Int16Array(total); let off = 0;
      for (const x of hold) { buf.set(x, off); off += x.length; }
      const head = buf.subarray(0, frame);
      hold = total > frame ? [buf.slice(frame)] : [];
      const r = seg.feed(head);
      if (r) out.push(r);
    }
  }
  for (const x of hold) { const r = seg.feed(x); if (r) out.push(r); }
  return out;
};
const mk = (opts: any = {}) => new VadSegmenter({ threshold: 500, ...opts });

assert(vadThreshold("high") === 300 && vadThreshold("standard") === 500 && vadThreshold("low") === 900, "阈值：高 300 / 标准 500 / 低 900");
assert(VAD_SILENCE_MS === 700 && VAD_MIN_SPEECH_MS === 240 && VAD_MAX_SEGMENT_MS === 15000, "断句参数：静音 700ms、最短 240ms、单段最长 15s");

// 重采样
{ const x = new Float32Array(96); for (let i = 0; i < 96; i++) x[i] = i / 96;
  const y = resampleLinear(x, 48000, 16000);
  assert(y.length === 32, "重采样：48k → 16k 长度是 1/3");
  assert(resampleLinear(x, 16000, 16000) === x, "重采样：采样率相同直接返回原数组");
  assert(Math.abs(y[10] - x[30]) < 1e-6, "重采样：对应位置的值正确"); }

// WAV 头
{ const blob = encodeWav(pcm(10, 1000), 16000);
  const buf = Buffer.from(await blob.arrayBuffer());
  const ascii = (o: number, n: number) => buf.subarray(o, o + n).toString("latin1");
  assert(ascii(0, 4) === "RIFF" && ascii(8, 4) === "WAVE" && ascii(12, 4) === "fmt " && ascii(36, 4) === "data", "WAV：RIFF / WAVE / fmt / data 标记齐全");
  assert(buf.readUInt32LE(4) === 36 + buf.length - 44 && buf.readUInt32LE(40) === buf.length - 44, "WAV：长度字段正确");
  assert(buf.readUInt16LE(20) === 1 && buf.readUInt16LE(22) === 1 && buf.readUInt32LE(24) === 16000 && buf.readUInt32LE(28) === 32000 && buf.readUInt16LE(32) === 2 && buf.readUInt16LE(34) === 16, "WAV：PCM、单声道、16k、16 位");
  assert(blob.type === "audio/wav", "WAV：类型是 audio/wav"); }

// 一直安静：不出段
{ const seg = mk(); const out = run(seg, [silence(3000)]);
  assert(out.length === 0 && !seg.speaking, "安静 3 秒：没有段，也不处于“在说话”状态"); }

// 说 1 秒 + 静音：静音满 700ms 才结束，只出一段
{ const seg = mk(); const before = run(seg, [speech(1000), silence(VAD_SILENCE_MS - 60)]);
  assert(before.length === 0 && seg.speaking, "说完 1 秒后静音 640ms：还没结束（差 60ms）");
  const after = run(seg, [silence(120)]);
  assert(after.length === 1, "静音满 700ms：交出一段");
  const ms = after[0].length / RATE * 1000;
  assert(ms >= 1000 + VAD_SILENCE_MS && ms <= 1000 + VAD_SILENCE_MS + 200, `段长 ${Math.round(ms)}ms = 语音 + 静音（外加一点预录）`);
  assert(!seg.speaking, "交出后回到安静状态"); }

// 预录不超过 120ms，且不会把第一个字削掉
{ const seg = mk(); const out = run(seg, [silence(1000), speech(300), silence(800)]);
  const ms = out.length === 1 ? out[0].length / RATE * 1000 : 0;
  assert(out.length === 1 && ms >= 300 + VAD_SILENCE_MS && ms <= 300 + VAD_SILENCE_MS + 160, `预录：段长 ${Math.round(ms)}ms，只多出不超过 160ms`); }

// 很短的响声当噪声丢掉
{ const seg = mk(); const out = run(seg, [silence(300), speech(100), silence(900), silence(300)]);
  assert(out.length === 0, "100ms 的响声：低于最短时长，丢弃"); }
{ const seg = mk(); const out = run(seg, [silence(300), speech(VAD_MIN_SPEECH_MS + 40), silence(900)]);
  assert(out.length === 1, "280ms 的语音：超过最短时长，保留"); }

// 两句：出两段，先后有序
{ const seg = mk(); const out = run(seg, [speech(500), silence(900), speech(800), silence(900)]);
  assert(out.length === 2 && out[0].length < out[1].length, "两句：先短后长各一段，顺序正确"); }

// 句中停顿不到 700ms：算一句
{ const seg = mk(); const out = run(seg, [speech(400), silence(400), speech(400), silence(900)]);
  assert(out.length === 1, "句中停顿 400ms：不断开，算一句"); }

// 一直说：到 15 秒强制结束一段
{ const seg = mk(); const out = run(seg, [speech(15500)]);
  assert(out.length === 1 && Math.abs(out[0].length / RATE * 1000 - VAD_MAX_SEGMENT_MS) < 200, `连续说 15.5 秒：在 15 秒处强制结束一段（实际 ${Math.round(out[0].length / RATE * 1000)}ms）`); }

// 帧长不是小块的整数倍：结果一样
{ const a = run(mk(), [speech(500), silence(900)], 40); const b = run(mk(), [speech(500), silence(900)], 13); const c = run(mk(), [speech(500), silence(900)], 150);
  assert(a.length === 1 && b.length === 1 && c.length === 1 && a[0].length === b[0].length && a[0].length === c[0].length, "帧长 40 / 13 / 150ms：出的段一样长"); }

// 暂停时丢掉半句
{ const seg = mk(); const out1 = run(seg, [speech(500)]); seg.reset(); const out2 = run(seg, [silence(900)]);
  assert(out1.length === 0 && out2.length === 0 && !seg.speaking, "reset：正在攒的半句被丢掉，不送去识别"); }

// 停止时把够长的那段交出来
{ const seg = mk(); run(seg, [speech(600)]); const tail = seg.flush();
  assert(!!tail && tail.length / RATE * 1000 >= 600, "flush：停止时把正在说的那句交出来");
  const seg2 = mk(); run(seg2, [speech(80)]); assert(seg2.flush() === null, "flush：不够长的半句不交"); }

// 敏感度：同样的音量，标准档不理会，高档会响应
{ const quiet = pcm(600, 400);
  assert(run(new VadSegmenter({ threshold: vadThreshold("standard") }), [quiet, silence(900)]).length === 0, "标准档：平均幅度 400 的声音不算说话");
  assert(run(new VadSegmenter({ threshold: vadThreshold("high") }), [quiet, silence(900)]).length === 1, "高档：平均幅度 400 的声音算说话");
  assert(run(new VadSegmenter({ threshold: vadThreshold("low") }), [speech(600), silence(900)]).length === 1, "低档：正常说话仍然能识别为说话"); }


// ---- 打断检测（BargeDetector）：播报期间不闭麦，用户开口就停播（barge-in）----
assert(BARGE_SUSTAIN_MS === 300 && BARGE_THRESHOLD_GAIN === 2, "打断参数：连续 300ms 才算开口、阈值是普通断句的 2 倍");

// 静音帧从不报
{ const d = new BargeDetector(500); d.arm();
  const fired = Array.from({ length: 25 }, () => d.feed(silence(40))).some(Boolean);
  assert(!fired && d.active, "静音帧：怎么喂都不报，布防保持"); }

// 短促响声（不到 300ms）不报；中间来一帧安静，累计清零
{ const d = new BargeDetector(500); d.arm();
  assert(!Array.from({ length: 7 }, () => d.feed(speech(40))).some(Boolean), "短促响声 280ms（不到 300ms）：不报");
  d.feed(silence(40));
  assert(!Array.from({ length: 7 }, () => d.feed(speech(40))).some(Boolean), "安静一帧把累计清零：再来 280ms 还是不到 300ms，不报");
  assert(d.feed(speech(40)) === true, "之后不中断地继续响（累计满 300ms）：报"); }

// 连续响满 300ms 报一次；之后不再报，重新 arm 之后才能再报
{ const d = new BargeDetector(500); d.arm();
  let firedAt = -1;
  for (let i = 0; i < 10; i++) if (d.feed(speech(40))) { firedAt = i; break; }
  assert(firedAt === 7, `连续响：第 8 帧报（累计 320ms，实际第 ${firedAt + 1} 帧）`);
  assert(!Array.from({ length: 10 }, () => d.feed(speech(400))).some(Boolean) && !d.active, "报过之后继续响不再报，active 变 false");
  d.feed(silence(1000));
  assert(d.feed(speech(1000)) === false, "报过之后即使隔了静音也不报（要重新 arm）");
  d.arm();
  assert(d.active, "重新 arm：恢复布防");
  assert(Array.from({ length: 8 }, () => d.feed(speech(40))).filter(Boolean).length === 1, "重新 arm 后响满 300ms：恰好再报一次"); }

// disarm 之后不报
{ const d = new BargeDetector(500); d.arm();
  for (let i = 0; i < 5; i++) d.feed(speech(40));
  d.disarm();
  assert(!d.active && !Array.from({ length: 10 }, () => d.feed(speech(40))).some(Boolean), "disarm：不布防，响多久都不报"); }

// 阈值：响度在普通阈值和打断阈值之间时，打断检测不理会（扬声器漏音就是这个量级）
{ const mid = pcm(40, 700); // 平均幅度 700：超过普通断句阈值 500，低于打断阈值 1000
  const barge = new BargeDetector(vadThreshold("standard") * BARGE_THRESHOLD_GAIN); barge.arm();
  const normal = new BargeDetector(500); normal.arm();
  assert(!Array.from({ length: 15 }, () => barge.feed(mid)).some(Boolean), "响度 700 < 打断阈值 1000：喂 600ms 也不报");
  assert(Array.from({ length: 8 }, () => normal.feed(mid)).filter(Boolean).length === 1, "同样的声音按普通阈值 500 照样报：差别只在阈值"); }

// 空 PCM / 采样率不合法：不报
{ const d = new BargeDetector(500); d.arm();
  assert(d.feed(new Int16Array(0)) === false && d.active, "空 PCM：不报");
  assert(d.feed(speech(40), 0) === false && d.feed(speech(40), -16000) === false, "采样率不是正数：不报"); }


// ---- 唤醒词匹配（语音走 DeepSeek 识别后，唤醒词偶尔会被写错：同音字、叠字变一个字、多出语气词）----
assert(collapseRepeat("呱呱") === "呱" && collapseRepeat("哇哇") === "哇", "叠字：呱呱 → 呱");
assert(collapseRepeat("小简") === "" && collapseRepeat("A") === "", "叠字：不是叠字的词不收缩");

assert(matchWakeWord("呱呱，帮我冻结表头", "呱呱") === "帮我冻结表头", "唤醒：标准写法 + 逗号");
assert(matchWakeWord("呱呱 帮我冻结表头", "呱呱") === "帮我冻结表头", "唤醒：空格分隔");
assert(matchWakeWord("呱呱帮我冻结表头", "呱呱") === "帮我冻结表头", "唤醒：没有分隔也能取到后面的指令");
assert(matchWakeWord("呱呱。", "呱呱") === "", "唤醒：只说了唤醒词 → 空串（不发指令）");
assert(matchWakeWord("今天天气不错", "呱呱") === null, "唤醒：不含唤醒词 → null");
assert(matchWakeWord("帮我冻结表头，呱呱", "呱呱") === null, "唤醒：唤醒词不在开头 → null");
assert(matchWakeWord("呱描述统计当前表", "呱呱") === "描述统计当前表", "唤醒：叠字被识别成一个字（呱）");
assert(matchWakeWord("呱呱啊！描述统计当前表", "呱呱") === "描述统计当前表", "唤醒：后面多出语气词和标点");
assert(matchWakeWord("呱呱，呀，描述统计当前表", "呱呱") === "描述统计当前表", "唤醒：语气词后面还有标点");
assert(matchWakeWord("卦描述统计当前表", "呱呱", ["卦卦", "卦"]) === "描述统计当前表", "唤醒：同音写法在候选里 → 对上");
assert(matchWakeWord("卦描述统计当前表", "呱呱") === null, "唤醒：没有候选时，同音写法对不上");
assert(matchWakeWord("瓜瓜，帮我冻结表头", "呱呱", ["瓜瓜"]) === "帮我冻结表头", "唤醒：两个字的同音候选");
assert(matchWakeWord("呱呱，描述统计当前表", "呱呱", ["呱", "卦"]) === "描述统计当前表", "唤醒：长候选优先，不会被单字候选抢先");
assert(matchWakeWord("卦象显示今天不错", "呱呱", ["卦卦"]) === null, "唤醒：候选里的两字同音词不会匹配到别的字开头");
assert(matchWakeWord("小简，描述统计当前表", "小简") === "描述统计当前表", "唤醒：自定义唤醒词");
assert(matchWakeWord("", "呱呱") === null && matchWakeWord("呱呱", "") === null, "唤醒：空的识别结果或空的唤醒词 → null");

{
  const raw = "好的，结果如下：\n[\"卦卦\", \"瓜瓜\", \"刮刮\", \"呱呱\", \"卦象显示今天不错呀这个太长了\", \" 娃娃 \", \"卦卦\", 42, null, \"GUA\"]";
  const v = parseWakeVariants(raw, "呱呱");
  assert(JSON.stringify(v) === JSON.stringify(["卦卦", "卦", "瓜瓜", "瓜", "刮刮", "刮", "呱", "娃娃", "娃", "GUA"]), `候选解析：取 JSON 数组，去掉原词、过长和重复的，非字符串跳过；叠字候选各补一个单字版本 → ${JSON.stringify(v)}`);
  assert(parseWakeVariants("", "呱呱").length === 0, "候选解析：空文本 → 空");
  assert(parseWakeVariants("抱歉，我不知道有哪些写法", "呱呱").length === 0, "候选解析：自由文本的回复 → 空（解释不能被当成候选）");
  assert(parseWakeVariatsBroken(), "候选解析：不是合法 JSON → 空");
  const many = parseWakeVariants(JSON.stringify("甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉".split("").map((c) => c + "瓜")), "呱呱");
  assert(many.length === 12, `候选解析：最多 12 个（实际 ${many.length}）`);

  // 实测：DeepSeek 识别把“呱呱，描述统计当前表”写成了“卦描述统计当前表”。模型不一定会单独列出“卦”，
  // 但会列出“卦卦”——解析时确定性地补上塌成单字的版本
  const derived = parseWakeVariants('["瓜瓜", "刮刮", "卦卦", "瓜瓜啊", "卦卦嗯"]', "呱呱");
  assert(JSON.stringify(derived) === JSON.stringify(["瓜瓜", "瓜", "刮刮", "刮", "卦卦", "卦", "瓜瓜啊", "卦卦嗯"]), `候选解析：叠字候选补单字版本，不带语气词的排前面 → ${JSON.stringify(derived)}`);
  assert(matchWakeWord("卦描述统计当前表", "呱呱", derived) === "描述统计当前表", "候选解析：补出来的单字版本能对上（卦描述…）");
  assert(matchWakeWord("刮描述统计当前表", "呱呱", derived) === "描述统计当前表", "候选解析：补出来的单字版本能对上（刮描述…）");
  assert(matchWakeWord("卦象显示今天不错", "呱呱", derived) !== null, "候选解析（代价）：单字候选会把以这个字开头的话也算成唤醒——已知并接受");

  // 原词不是叠字：单字候选面太宽，不要
  const pair = parseWakeVariants('["小件", "小剪", "件", "剪", "晓", "见", "小件啊", "晓简"]', "小简");
  assert(JSON.stringify(pair) === JSON.stringify(["小件", "小剪", "晓简", "小件啊"]), `候选解析：不是叠字的唤醒词不要单字候选 → ${JSON.stringify(pair)}`);
  assert(matchWakeWord("见过这个吗", "小简", pair) === null, "候选解析：不是叠字的唤醒词，“见”开头的话不算唤醒");
  assert(matchWakeWord("小件，描述统计当前表", "小简", pair) === "描述统计当前表", "候选解析：不是叠字的唤醒词，两字候选照常对上");

  // 名额：不带语气词的先占，带语气词的排后面
  const lots = parseWakeVariants(JSON.stringify([
    ..."甲乙丙丁戊己庚辛壬癸子丑".split("").map((c) => c + c + c),      // 12 个三叠字 → 各补一个单字，共 24 个不带语气词的
    "呱呱呱啊", "呱呱呱呀",
  ]), "呱呱");
  assert(lots.length === 12 && lots.every((s) => !/[啊呀嗯]$/.test(s)), `候选解析：超过 12 个时名额先给不带语气词的 → ${JSON.stringify(lots)}`);
}
function parseWakeVariatsBroken() { return parseWakeVariants("[\"卦卦\", \"瓜瓜\"", "呱呱").length === 0; }


// ---- 朗读文本：整段念（回复写完之后）与按句先播（实时对话）共用“最多两句、120 字”----
assert(SPEAK_MAX_SENTENCES === 2 && SPEAK_MAX_CHARS === 120, "朗读上限：一条消息最多两句、120 字");
assert(cleanForSpeech("**加粗** 和 `代码`") === "加粗 和 代码", "朗读文本：去掉 Markdown 符号");
assert(cleanForSpeech("```\nlet a = 1;\n```") === "代码块", "朗读文本：代码块只念“代码块”");
assert(cleanForSpeech("见 [文档](https://x.y/z)") === "见 文档", "朗读文本：链接只念文字");
assert(spokenSummary("第一句。第二句。第三句。") === "第一句。第二句。", "整段念：只念前两句");
assert(spokenSummary("没有句号的回复") === "没有句号的回复", "整段念：没有句末标点也照念");
assert(spokenSummary("```js\ncode\n```") === "代码块", "整段念：代码块");
assert(spokenSummary("   ") === "", "整段念：没有可念的内容返回空串");
assert(spokenSummary("字".repeat(200)) === "字".repeat(SPEAK_MAX_CHARS) + "。", "整段念：超过 120 字截断并补句号");
assert(nextSpokenSentence("还没写完", 0) === null, "按句先播：句末标点还没出现，先不念");
const first = nextSpokenSentence("我先看看。然后", 0);
assert(first?.text === "我先看看。" && first.end === 5, `按句先播：第一句一出来就能念 → ${JSON.stringify(first)}`);
assert(nextSpokenSentence("我先看看。然后", first!.end) === null, "按句先播：第二句还没写完");
const second = nextSpokenSentence("我先看看。结果是这样！", first!.end);
assert(second?.text === "结果是这样！" && second.end === 11, `按句先播：从上一句的末尾接着找 → ${JSON.stringify(second)}`);
assert(nextSpokenSentence("第一行\n第二行", 0)?.text === "第一行", "按句先播：换行也算一句写完");
const onlyMarks = nextSpokenSentence("**\n**好了。", 0);
assert(onlyMarks?.text === "好了。" && onlyMarks.end === 8, `按句先播：洗完什么都不剩的一句跳过 → ${JSON.stringify(onlyMarks)}`);


// ---- 语音模块不依赖调试钩子：正式包里没有 window.__SHEETPI__，桌面测试包里却有，所以在这里守住 ----
for (const f of ["voiceListener.ts", "voiceGateway.ts", "voiceSpeech.ts"]) {
  const n = (readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8").match(/__SHEETPI__/g) ?? []).length;
  assert(n === 0, `调试钩子：${f} 不依赖 window.__SHEETPI__（出现 ${n} 次）`);
}

console.log(`\n===== 结果：${ok} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
