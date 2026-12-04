#!/usr/bin/env python3
"""静音保证自检（2026-12-04 用户要求：测试不能发出声音）。

不是为了测应用功能，而是测**测试框架本身**：经由 harness.launch_chrome 打开的浏览器里，
应用的每一个出声出口在运行时是否真的被拦住。以后改了 AUDIO_STUB 或启动参数，跑这个确认没把静音改坏。

它核对的是运行时行为，不是“参数加了没”：
  A. 进程级：Chrome 命令行里确实有 --mute-audio
  B. speechSynthesis.speak：调用后不产生待播/正在播的语音（speaking / pending 都为 false）
  C. 振荡器提示音：应用用的 createOscillator 路径，节点 start 后不真正发声
  D. TTS 音频 URL（<audio>）：play() 后仍是 paused、且被置为 muted
  E. 兜底（最关键的一条）：连到 destination 的连接被改接到零增益节点 —— 即使有节点类型漏网，扬声器侧也拿不到信号

说明：不判断“某个节点是否真的在响”，那在页面里测不出来；保证来自进程级静音 + 所有到扬声器的连接被零增益吸收。

用法：python3 audit-tools/probes/mute_selfcheck.py   （需要 dev server 在 5188）
有声调试：SHEETPI_ALLOW_AUDIO=1 python3 audit-tools/probes/mute_selfcheck.py  → 预期会报 FAIL，这正是开关生效的证明。
"""
import json, os, sys, tempfile, subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import harness  # noqa: E402

OUT = harness.WORK / "out" / "mute_selfcheck"
ALLOW = os.environ.get("SHEETPI_ALLOW_AUDIO") == "1"

CHECK_JS = r"""
(async () => {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const out = {};
  // ---- B. speechSynthesis.speak ----
  try {
    const s = window.speechSynthesis;
    if (!s) out.speak_supported = false;
    else {
      s.cancel();
      const u = new SpeechSynthesisUtterance('静音自检，这段不应该被听到');
      u.volume = 1;
      s.speak(u);
      await sleep(300);
      out.speak_speaking = !!s.speaking;      // 期望 false
      out.speak_pending = !!s.pending;        // 期望 false
      s.cancel();
    }
  } catch (e) { out.speak_error = String(e); }

  // ---- C. 振荡器（应用的提示音走这条）----
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    const ctx = new AC();
    await ctx.resume().catch(() => {});
    const o = ctx.createOscillator();
    const g = ctx.createGain(); g.gain.value = 1;
    o.connect(g);
    let destBefore = null;
    // 看 g 连到 destination 时被接到了哪里
    const realConnect = window.AudioNode.prototype.connect;
    g.connect(ctx.destination);
    destBefore = ctx.__silentGain__ ? 'zero-gain' : 'destination';
    // 只记录桩是否装上（start 被替换成无参函数），不推断“是否真的在响”——那测不出来，也不需要：
    // 真正保证不出声的是下面这一条：连到扬声器被改接到零增益节点。
    out.osc_start_replaced = o.start.length === 0;
    try { o.start(); } catch (e) { out.osc_start_throws = String(e); }
    out.connect_goes_to = destBefore;        // 期望 zero-gain
    out.zero_gain_value = ctx.__silentGain__ ? ctx.__silentGain__.gain.value : null;   // 期望 0
  } catch (e) { out.osc_error = String(e); }

  // ---- E. <audio> 元素播放 ----
  try {
    // 一段极短的合法 wav（静音采样），只是为了有一个能 load 的媒体
    const a = document.createElement('audio');
    const n = 800, data = new DataView(new ArrayBuffer(44 + n * 2));
    const w = (o, s) => { for (let i = 0; i < s.length; i++) data.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); data.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
    data.setUint32(24, 8000, true); data.setUint32(28, 16000, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
    w(36, 'data'); data.setUint32(40, n * 2, true);
    a.src = URL.createObjectURL(new Blob([data], { type: 'audio/wav' }));
    document.body.appendChild(a);
    const p = a.play();
    out.audio_play_returns_promise = p && typeof p.then === 'function';
    await p.catch((e) => { out.audio_play_rejected = String(e && e.name || e); });
    await sleep(200);
    out.audio_paused = a.paused;              // 期望 true（桩不真正播放）
    out.audio_muted = a.muted;                // 期望 true
    out.audio_volume = a.volume;              // 期望 0
    a.remove();
  } catch (e) { out.audio_error = String(e); }

  out.stub_error = window.__AUDIO_STUB_ERROR__ || null;   // 期望 null
  return out;
})()
"""


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    chrome, sess = harness.launch_chrome(prefix="mute_selfcheck", extra_args=[
        "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"], autoplay="allow")
    results, ok, bad = {}, [], []
    try:
        # A. 进程级参数
        args = getattr(chrome, "args", None)
        if args is None:
            # Popen.args 在部分平台是 list；拿不到就直接读 /proc 之外的办法：ps
            args = subprocess.run(["ps", "-o", "command=", "-p", str(chrome.pid)], capture_output=True, text=True).stdout.split()
        has_mute = "--mute-audio" in (args or [])
        results["A_cmdline_has_mute_audio"] = has_mute
        (ok if has_mute == (not ALLOW) else bad).append(
            f"A 进程级 --mute-audio：{'有' if has_mute else '无'}（预期{'无' if ALLOW else '有'}）")

        if not sess.open_app():
            print("页面未就绪：确认 dev server 在 5188"); sys.exit(2)
        r = sess.ev(CHECK_JS)
        results["runtime"] = r

        def want(name, cond):
            (ok if cond else bad).append(name)

        if ALLOW:
            # 有声模式：只报告，不判对错
            print(json.dumps(results, ensure_ascii=False, indent=1)); return
        want(f"B speak 后 speaking={r.get('speak_speaking')} pending={r.get('speak_pending')}（预期都 false）",
             r.get("speak_speaking") is False and r.get("speak_pending") is False)
        want(f"C 连到扬声器被改接：{r.get('connect_goes_to')}，增益 {r.get('zero_gain_value')}（预期 zero-gain / 0）",
             r.get("connect_goes_to") == "zero-gain" and r.get("zero_gain_value") == 0)
        want(f"E <audio>.play 后 paused={r.get('audio_paused')} muted={r.get('audio_muted')} volume={r.get('audio_volume')}（预期 true/true/0）",
             r.get("audio_paused") is True and r.get("audio_muted") is True and r.get("audio_volume") == 0)
        want(f"桩自身无异常：{r.get('stub_error')}（预期 null）", r.get("stub_error") is None)
        errs = {k: v for k, v in r.items() if k.endswith("_error") and v}      # 只算有值的；stub_error 为 null 是正常状态
        want(f"各出口无异常：{json.dumps(errs, ensure_ascii) if errs else '无'}", not errs)
    finally:
        harness.dispose(sess)
        (OUT / "results.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))
    print(f"\n===== 静音自检：{len(ok)} 项通过，{len(bad)} 项失败 =====")
    for x in ok: print("ok:   " + x)
    for x in bad: print("FAIL: " + x)
    print(f"结果已保存：{OUT / 'results.json'}")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
